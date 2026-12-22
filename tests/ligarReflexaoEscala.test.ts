/** @vitest-environment node */
/**
 * Escala da reflexão: backlog sintético do tamanho do real medido
 * (9.376 revisões vencidas / 62 tópicos travava a ingestão >60s com nota
 * por revisão e ligação tudo-com-tudo). Revisão vencida agrega por tópico,
 * ligações têm janela e a ingestão usa índices: ~10k revisões entram em
 * dezenas de episódios, rápido, e o contexto sai gerado.
 */
import { describe, expect, it } from "vitest";
import {
  REFLECTION_AGGREGATE_SNAPSHOTS_KEPT_PER_TOPIC,
  REFLECTION_MAX_LINKED_EPISODES,
  buildReflectionContext,
  emptyReflectionState,
  ingestReflectionEvents,
  parseReflectionState,
  parseRevisionAggregateEpisodeId,
  reflectionEventsFromRealData,
  reflectionThoughtKey,
  serializeReflectionState,
  type MentorReflectionState,
  type ReflectionRealData,
  type ReflectionSourceEvent,
} from "@shared/mentorMemory";
import {
  MENTOR_REFLECTION_EXTRA_KEY,
  createMemoryReflectionAdapter,
  syncMentorReflection,
  type ReflectionExtraAdapter,
} from "@/lib/mentorReflectionStore";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 22, 10, 0, 0).getTime();
const TOPICS = 62;
const REVISIONS = 10_000;

function dayString(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function backlogData(): ReflectionRealData {
  return {
    disciplines: Array.from({ length: 6 }, (_, i) => ({
      id: i + 1,
      name: `Disciplina ${i + 1}`,
    })),
    topics: Array.from({ length: TOPICS }, (_, i) => ({
      id: i + 1,
      name: `Tópico ${i + 1}`,
      disciplineId: (i % 6) + 1,
    })),
    revisions: Array.from({ length: REVISIONS }, (_, i) => ({
      id: i + 1,
      topicId: (i % TOPICS) + 1,
      // Vencidas espalhadas pelos últimos ~180 dias.
      scheduledDate: dayString(NOW - ((i % 180) + 1) * DAY),
      completed: false,
      ignored: false,
      createdAt: new Date(NOW - 200 * DAY).toISOString(),
    })),
  };
}

/** Adaptador em memória contando gravações, para provar sync sem escrita. */
function countingAdapter(
  inner = createMemoryReflectionAdapter(),
): ReflectionExtraAdapter & {
  rows: typeof inner.rows;
  puts: () => number;
} {
  let puts = 0;
  return {
    rows: inner.rows,
    puts: () => puts,
    get: (key) => inner.get(key),
    put: async (row) => {
      puts += 1;
      await inner.put(row);
    },
  };
}

describe("ligarReflexaoEscala: backlog de ~10k revisões vencidas", () => {
  it("sync completo (dados reais -> estado persistido -> contexto) é rápido e agregado", async () => {
    const adapter = createMemoryReflectionAdapter();
    const started = performance.now();
    const result = await syncMentorReflection(adapter, backlogData(), NOW);
    const elapsedMs = performance.now() - started;

    // Generoso de propósito (CI lento): o defeito era >60s; o caminho
    // agregado roda em dezenas de ms.
    expect(elapsedMs).toBeLessThan(5_000);
    expect(result.ingested).toBe(TOPICS);
    expect(result.state.notes).toHaveLength(TOPICS);
    expect(result.state.thoughts).toHaveLength(TOPICS);
    for (const note of result.state.notes) {
      expect(note.derived.linkedEpisodeIds.length).toBeLessThanOrEqual(
        REFLECTION_MAX_LINKED_EPISODES,
      );
      expect(note.raw.text).toMatch(/revisão\(ões\) vencida\(s\)/);
      expect(note.raw.text).toContain("atraso máximo de");
    }
    const totalAggregated = result.state.notes.reduce((sum, note) => {
      const match = note.raw.text.match(/^(\d+) revisão/);
      return sum + Number(match?.[1] ?? 0);
    }, 0);
    expect(totalAggregated).toBe(REVISIONS);

    // Contexto gerado a partir do backlog agregado.
    expect(result.context.lines.length).toBeGreaterThan(0);
    expect(result.context.lines.join("\n")).toContain("revisões vencidas");
    expect(result.context.rankedThoughts).toHaveLength(TOPICS);
    expect(result.context.digest.counts.notes).toBe(TOPICS);
    expect(result.context.digest.counts.thoughtsPending).toBe(TOPICS);

    // Segunda leitura do mesmo backlog: nada novo, cache reaproveitado.
    const secondStarted = performance.now();
    const second = await syncMentorReflection(adapter, backlogData(), NOW);
    expect(performance.now() - secondStarted).toBeLessThan(5_000);
    expect(second.ingested).toBe(0);
    expect(second.cacheHit).toBe(true);
    expect(second.persisted).toBe(false);
    expect(second.state.notes).toHaveLength(TOPICS);

    // Estado persistido continua enxuto (sem ligação tudo-com-tudo).
    const serialized = serializeReflectionState(second.state);
    expect(serialized.length).toBeLessThan(200_000);
  });

  it("ingestão direta de eventos individuais também agrega e não é quadrática", () => {
    const events: ReflectionSourceEvent[] = Array.from(
      { length: 9_376 },
      (_, i) => ({
        id: `revision-overdue:${i + 1}`,
        kind: "revision_overdue" as const,
        at: NOW - ((i % 180) + 1) * DAY,
        topic: `Tópico ${(i % TOPICS) + 1}`,
        discipline: `Disciplina ${((i % TOPICS) % 6) + 1}`,
        errorKind: null,
        correct: null,
        overdueDays: (i % 180) + 1,
        scorePct: null,
        text: `revisão vencida ${i + 1}`,
      }),
    );
    const started = performance.now();
    const result = ingestReflectionEvents(
      emptyReflectionState(NOW),
      events,
      NOW,
    );
    const context = buildReflectionContext(result.state, NOW);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result.ingested).toBe(TOPICS);
    expect(result.state.notes).toHaveLength(TOPICS);
    expect(context.lines.join("\n")).toContain("revisões vencidas");

    const again = ingestReflectionEvents(result.state, events, NOW);
    expect(again.ingested).toBe(0);
    expect(again.state.notes).toHaveLength(TOPICS);
  });

  it("muitos episódios do mesmo tópico mantêm ligação em janela, sem crescer quadrático", () => {
    const events: ReflectionSourceEvent[] = Array.from(
      { length: 3_000 },
      (_, i) => ({
        id: `question-attempt:${i + 1}`,
        kind: "question_attempt" as const,
        at: NOW - (3_000 - i) * 60_000,
        topic: "Tópico único",
        discipline: "Disciplina 1",
        errorKind: null,
        correct: i % 2 === 0,
        overdueDays: null,
        scorePct: null,
        text: `tentativa ${i + 1} em Tópico único`,
      }),
    );
    const started = performance.now();
    const result = ingestReflectionEvents(
      emptyReflectionState(NOW),
      events,
      NOW,
    );
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result.state.notes).toHaveLength(3_000);
    for (const note of result.state.notes) {
      expect(note.derived.linkedEpisodeIds.length).toBeLessThanOrEqual(
        REFLECTION_MAX_LINKED_EPISODES,
      );
    }
    // A nota mais recente liga à janela anterior; a primeira continua
    // ligada (heat/ordem), sem lista de milhares.
    const last = result.state.notes[result.state.notes.length - 1];
    expect(last.derived.linkedEpisodeIds).toHaveLength(
      REFLECTION_MAX_LINKED_EPISODES,
    );
    expect(
      result.state.notes[0].derived.linkedEpisodeIds.length,
    ).toBeGreaterThan(0);
  });

  it("estado antigo com ligação tudo-com-tudo encolhe no parse", () => {
    const bloated = emptyReflectionState(NOW);
    bloated.notes.push({
      id: "note:legado",
      raw: Object.freeze({
        episodeId: "legado",
        text: "episódio legado",
        at: NOW - DAY,
      }),
      derived: {
        topic: "Tópico 1",
        errorKind: null,
        tags: [],
        linkedEpisodeIds: Array.from({ length: 5_000 }, (_, i) => `ep-${i}`),
        accessCount: 0,
        lastAccessedAt: null,
        revision: 0,
        updatedAt: NOW - DAY,
      },
      validFrom: NOW - DAY,
      validTo: null,
      recordedAt: NOW - DAY,
    });
    const parsed = parseReflectionState(serializeReflectionState(bloated), NOW);
    expect(parsed.notes[0].derived.linkedEpisodeIds).toHaveLength(
      REFLECTION_MAX_LINKED_EPISODES,
    );
    expect(parsed.notes[0].raw.text).toBe("episódio legado");
  });

  it("eventos de dados reais já saem agregados por tópico", () => {
    const events = reflectionEventsFromRealData(backlogData(), NOW);
    expect(events).toHaveLength(TOPICS);
    expect(
      events.every(
        (event) =>
          event.kind === "revision_overdue" &&
          (event.aggregateCount ?? 0) > 100,
      ),
    ).toBe(true);
  });

  it("30 dias do mesmo backlog: teto de notas/bytes, resumo da série e sync quente sem escrita", async () => {
    const adapter = countingAdapter();
    // Mesmo formato do backlog real (62 tópicos), menor por tópico: o
    // defeito temporal é por tópico/dia, não por revisão.
    const full = backlogData();
    const data: ReflectionRealData = {
      disciplines: full.disciplines,
      topics: full.topics,
      revisions: Array.from({ length: TOPICS * 20 }, (_, i) => ({
        id: i + 1,
        topicId: (i % TOPICS) + 1,
        scheduledDate: dayString(NOW - ((i % 180) + 1) * DAY),
        completed: false,
        ignored: false,
        createdAt: new Date(NOW - 200 * DAY).toISOString(),
      })),
    };
    let firstBytes = 0;
    let last = await syncMentorReflection(adapter, data, NOW);
    firstBytes = serializeReflectionState(last.state).length;
    expect(last.ingested).toBe(TOPICS);
    expect(last.compactedSnapshots).toBe(0);
    expect(last.persisted).toBe(true);

    // O atraso máximo sobe 1/dia: antes era +62 notas/dia para sempre
    // (2,53 MB em 32 dias). Agora cada retrato novo compacta o anterior.
    for (let day = 1; day < 30; day += 1) {
      last = await syncMentorReflection(adapter, data, NOW + day * DAY);
      expect(last.ingested).toBe(TOPICS);
      expect(last.compactedSnapshots).toBe(TOPICS);
      expect(last.persisted).toBe(true);
      expect(last.state.notes).toHaveLength(
        TOPICS * REFLECTION_AGGREGATE_SNAPSHOTS_KEPT_PER_TOPIC,
      );
      expect(last.state.thoughts).toHaveLength(TOPICS);
      expect(last.state.ingestedEventIds).toHaveLength(TOPICS);
    }
    // Uma gravação por dia de mudança real, nenhuma a mais.
    expect(adapter.puts()).toBe(30);

    const finalBytes = serializeReflectionState(last.state).length;
    expect(finalBytes).toBeLessThan(200_000);
    // Só o resumo por tópico a mais que o dia 1: sem crescimento temporal.
    expect(finalBytes).toBeLessThan(firstBytes * 1.35);

    for (const note of last.state.notes) {
      const parsed = parseRevisionAggregateEpisodeId(note.raw.episodeId)!;
      const summary = note.aggregateSummary!;
      expect(summary.snapshots).toBe(30);
      expect(summary.firstSeenAt).toBe(NOW);
      expect(summary.lastSeenAt).toBe(NOW + 29 * DAY);
      expect(summary.firstCount).toBe(parsed.count);
      expect(summary.previousCount).toBe(parsed.count);
      expect(summary.peakCount).toBe(parsed.count);
      expect(summary.peakOverdueDays).toBe(parsed.overdueDays);
      expect(note.derived.linkedEpisodeIds).not.toContain(note.raw.episodeId);
    }
    // Evidência do pensamento é o retrato atual, não 30 ids da série.
    for (const thought of last.state.thoughts) {
      expect(thought.evidenceIds).toHaveLength(1);
      expect(
        last.state.notes.some(
          (note) => note.raw.episodeId === thought.evidenceIds[0],
        ),
      ).toBe(true);
    }
    expect(last.context.lines.join("\n")).toContain(
      "histórico resumido: 30 retratos",
    );
    expect(last.context.lines.join("\n")).not.toContain("TEC");
    expect(last.context.digest.counts.notes).toBe(TOPICS);

    // Sync quente a cada mensagem, mesmos dados: ingested 0, cache
    // reaproveitado e NENHUMA regravação do estado inteiro.
    const rowBefore = adapter.rows.get(MENTOR_REFLECTION_EXTRA_KEY);
    for (let message = 0; message < 5; message += 1) {
      const hot = await syncMentorReflection(adapter, data, NOW + 29 * DAY);
      expect(hot.ingested).toBe(0);
      expect(hot.compactedSnapshots).toBe(0);
      expect(hot.cacheHit).toBe(true);
      expect(hot.persisted).toBe(false);
      expect(hot.state.notes).toHaveLength(TOPICS);
    }
    expect(adapter.puts()).toBe(30);
    expect(adapter.rows.get(MENTOR_REFLECTION_EXTRA_KEY)).toBe(rowBefore);
  });

  it("estado legado com 32 retratos por tópico encolhe uma vez e depois não regrava", async () => {
    const data = backlogData();
    const currentEvents = reflectionEventsFromRealData(data, NOW);
    // Estado como o defeito gravava: um retrato por tópico por dia, com o
    // retrato atual idêntico ao backlog de hoje (nada novo para ingerir).
    const legacy: MentorReflectionState = emptyReflectionState(NOW);
    for (const event of currentEvents) {
      const parsed = parseRevisionAggregateEpisodeId(event.id)!;
      const seriesIds: string[] = [];
      for (let daysAgo = 31; daysAgo >= 0; daysAgo -= 1) {
        const episodeId =
          daysAgo === 0
            ? event.id
            : `revision-overdue-agg:${parsed.seriesKey}:${parsed.count}:${
                parsed.overdueDays - daysAgo
              }`;
        seriesIds.push(episodeId);
        legacy.notes.push({
          id: `note:${episodeId}`,
          raw: Object.freeze({
            episodeId,
            text: event.text,
            at: NOW - daysAgo * DAY,
          }),
          derived: {
            topic: event.topic,
            errorKind: null,
            tags: ["kind:revision_overdue"],
            linkedEpisodeIds: seriesIds.slice(0, -1).slice(-12),
            accessCount: 0,
            lastAccessedAt: null,
            revision: 0,
            updatedAt: NOW - daysAgo * DAY,
          },
          validFrom: NOW - daysAgo * DAY,
          validTo: null,
          recordedAt: NOW - daysAgo * DAY,
        });
      }
      legacy.thoughts.push({
        id: `thought:${reflectionThoughtKey(event)}`,
        topic: event.topic,
        text: `${parsed.count} revisões vencidas`,
        evidenceIds: seriesIds,
        motivation: 0.9,
        createdAt: NOW - 31 * DAY,
        status: "pending",
      });
      legacy.ingestedEventIds.push(...seriesIds);
    }
    const legacyBytes = serializeReflectionState(legacy).length;
    expect(legacy.notes).toHaveLength(TOPICS * 32);

    const inner = createMemoryReflectionAdapter([
      {
        key: MENTOR_REFLECTION_EXTRA_KEY,
        data: JSON.parse(serializeReflectionState(legacy)) as unknown,
      },
    ]);
    const adapter = countingAdapter(inner);

    const first = await syncMentorReflection(adapter, data, NOW);
    expect(first.ingested).toBe(0);
    expect(first.persisted).toBe(true);
    expect(first.state.notes).toHaveLength(TOPICS);
    expect(first.state.ingestedEventIds).toHaveLength(TOPICS);
    for (const note of first.state.notes) {
      expect(note.aggregateSummary?.snapshots).toBe(32);
      expect(note.aggregateSummary?.firstSeenAt).toBe(NOW - 31 * DAY);
    }
    for (const thought of first.state.thoughts) {
      expect(thought.evidenceIds).toHaveLength(1);
    }
    const shrunkBytes = serializeReflectionState(first.state).length;
    expect(shrunkBytes).toBeLessThan(200_000);
    expect(shrunkBytes).toBeLessThan(legacyBytes / 5);

    // Encolheu e gravou uma vez; o sync quente seguinte não regrava.
    const hot = await syncMentorReflection(adapter, data, NOW);
    expect(hot.ingested).toBe(0);
    expect(hot.cacheHit).toBe(true);
    expect(hot.persisted).toBe(false);
    expect(adapter.puts()).toBe(1);
  });
});
