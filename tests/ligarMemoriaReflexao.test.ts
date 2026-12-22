/** @vitest-environment node */
/**
 * Integração sintética da reflexão ligada (A10, C2, C3, C4, C5, C6, C7,
 * C10): dados reais na forma das coleções do app entram pela ingestão
 * idempotente, viram nota/insight/pensamento, persistem em
 * `extraCollections` e sobrevivem ao backup/restauração de verdade
 * (`localImportExportBackup`/`localImportImportBackup`).
 */
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import {
  activeReflectionInsights,
  buildReflectionContext,
  emptyReflectionState,
  ingestReflectionEvents,
  parseReflectionState,
  recordReflectionNoteAccess,
  reflectionEventsFromRealData,
  reflectionInsightHistory,
  reflectionInsightsValidAt,
  reflectionNotesValidAt,
  refreshReflectionDigest,
  serializeReflectionState,
  supersedeInsight,
  type ReflectionRealData,
} from "@shared/mentorMemory";
import {
  addCandidateThought,
  evolveEpisodeNote,
  isInsightUsable,
} from "@shared/mentorReflection";
import {
  MENTOR_REFLECTION_EXTRA_KEY,
  createMemoryReflectionAdapter,
  loadMentorReflectionState,
  markReflectionThoughtsDelivered,
  recordReflectionContextAccess,
  syncMentorReflection,
} from "@/lib/mentorReflectionStore";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 11, 1, 10, 0, 0).getTime();
const NOW = T0 + 21 * DAY;
const iso = (at: number) => new Date(at).toISOString();

function errorRow(
  id: number,
  at: number,
  cause: string,
  topicId = 10,
): NonNullable<ReflectionRealData["questionErrors"]>[number] {
  return {
    id,
    topicId,
    disciplineId: 1,
    questionId: `#${9000 + id}`,
    cause,
    statement: `enunciado sintético ${id} sobre atos administrativos`,
    createdAt: iso(at),
  };
}

function baseData(): ReflectionRealData {
  return {
    disciplines: [{ id: 1, name: "Direito Administrativo" }],
    topics: [
      { id: 10, name: "Atos Administrativos", disciplineId: 1 },
      { id: 11, name: "Licitações", disciplineId: 1 },
    ],
    questionErrors: [
      errorRow(1, T0, "leitura"),
      errorRow(2, T0 + 2 * DAY, "leitura"),
      errorRow(3, T0 + 4 * DAY, "leitura"),
      errorRow(4, T0 + 6 * DAY, "leitura"),
      errorRow(5, T0 + 8 * DAY, "leitura"),
    ],
    questionAttempts: [
      {
        id: "acerto-1",
        topicId: 10,
        disciplineId: 1,
        correct: true,
        answered: true,
        createdAt: iso(T0 + 10 * DAY),
      },
      // Tentativa errada da mesma questão do erro 1: não duplica episódio.
      {
        id: "dup-1",
        topicId: 10,
        disciplineId: 1,
        questionId: "#9001",
        correct: false,
        answered: true,
        createdAt: iso(T0),
      },
    ],
    revisions: [
      {
        id: 20,
        topicId: 11,
        scheduledDate: "2026-12-10",
        completed: false,
        ignored: false,
        createdAt: iso(T0),
      },
      {
        id: 21,
        topicId: 10,
        scheduledDate: "2026-12-28",
        completed: false,
        ignored: false,
        createdAt: iso(T0),
      },
    ],
    mockExams: [
      {
        id: 30,
        name: "Simulado sintético",
        date: iso(T0 + 19 * DAY),
        correct: 40,
        totalQuestions: 100,
        createdAt: iso(T0 + 19 * DAY),
      },
    ],
  };
}

describe("ligarMemoria: ingestão de dados reais (A10/C2/C5/C6)", () => {
  it("erro, acerto, revisão vencida e simulado viram episódio, pensamento e insight votado/validado", () => {
    const events = reflectionEventsFromRealData(baseData(), NOW);
    // 5 erros + 1 acerto + 1 revisão vencida + 1 simulado; duplicata fora,
    // revisão futura fora.
    expect(events).toHaveLength(8);
    expect(events.map((event) => event.kind)).toContain("revision_overdue");
    expect(events.map((event) => event.kind)).toContain("mock_exam");

    const result = ingestReflectionEvents(
      emptyReflectionState(NOW),
      events,
      NOW,
    );
    expect(result.ingested).toBe(8);
    const state = result.state;

    // C2: nota por episódio, bruto imutável, derivado ligado ao tópico.
    expect(state.notes).toHaveLength(8);
    const firstNote = state.notes[0];
    expect(Object.isFrozen(firstNote.raw)).toBe(true);
    expect(firstNote.raw.text).toContain("Atos Administrativos");
    expect(firstNote.derived.linkedEpisodeIds.length).toBeGreaterThan(0);
    const rawPatch = evolveEpisodeNote(
      firstNote,
      { raw: { text: "reescrito" } } as never,
      NOW,
    );
    expect(rawPatch.applied).toBe(false);
    expect(rawPatch.reason).toBe("raw_immutable");
    expect(firstNote.raw.text).not.toContain("reescrito");

    // C5: insight do padrão com fonte registrada e votos dos episódios.
    expect(state.insights).toHaveLength(1);
    const insight = state.insights[0];
    expect(insight.topic).toBe("Atos Administrativos");
    expect(insight.text).toContain("leitura");
    expect(insight.sourceEpisodeIds).toEqual([
      "question-error:1",
      "question-error:2",
      "question-error:4",
    ]);
    expect(insight.upvotes).toBe(3);
    expect(insight.downvotes).toBe(1); // acerto posterior votou contra
    expect(insight.history.map((event) => event.op)).toContain("ADD");
    expect(insight.history.map((event) => event.op)).toContain("UPVOTE");
    expect(insight.history.map((event) => event.op)).toContain("DOWNVOTE");

    // C6: validado em episódios retidos (3º e 5º erros, fora das fontes),
    // mesmo com 1 evidência contrária retida.
    expect(insight.status).toBe("validated");
    expect(isInsightUsable(insight)).toBe(true);
    expect(insight.validation?.supports).toBe(2);
    expect(insight.validation?.contradicts).toBe(1);
    expect(insight.validation?.heldOutEpisodeIds).not.toContain(
      "question-error:1",
    );

    // A10: pensamento por tipo de evento, todos pendentes e ordenados.
    const context = buildReflectionContext(state, NOW);
    expect(context.rankedThoughts.length).toBeGreaterThanOrEqual(4);
    expect(
      context.rankedThoughts.every(
        ({ thought }) => thought.evidenceIds.length > 0,
      ),
    ).toBe(true);
    expect(context.usableInsights.map((entry) => entry.id)).toEqual([
      insight.id,
    ]);
    expect(context.lines.join("\n")).toContain("padrão validado");
    expect(context.lines.join("\n")).not.toContain("TEC");
  });

  it("reingerir os mesmos dados não duplica nada (idempotente)", () => {
    const events = reflectionEventsFromRealData(baseData(), NOW);
    const first = ingestReflectionEvents(
      emptyReflectionState(NOW),
      events,
      NOW,
    );
    const second = ingestReflectionEvents(first.state, events, NOW + DAY);
    expect(second.ingested).toBe(0);
    expect(second.state.notes).toHaveLength(first.state.notes.length);
    expect(second.state.insights[0].upvotes).toBe(
      first.state.insights[0].upvotes,
    );
    expect(second.state.thoughts).toHaveLength(first.state.thoughts.length);
  });

  it("A10 sem limiar: pensamento de motivação zero continua na fila, por último", () => {
    const events = reflectionEventsFromRealData(baseData(), NOW);
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      events,
      NOW,
    );
    const added = addCandidateThought(
      state.thoughts,
      {
        id: "thought:zero",
        text: "observação fraca sintética",
        evidenceIds: ["question-error:1"],
        motivation: 0,
      },
      NOW,
    );
    expect(added.applied).toBe(true);
    const context = buildReflectionContext(
      { ...state, thoughts: added.thoughts },
      NOW,
    );
    const ids = context.rankedThoughts.map(({ thought }) => thought.id);
    expect(ids).toContain("thought:zero");
    expect(ids[ids.length - 1]).toBe("thought:zero");
  });

  it("C6 refuta com evidência contrária retida e o insight fica no histórico", () => {
    const data: ReflectionRealData = {
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [{ id: 10, name: "Atos Administrativos", disciplineId: 1 }],
      questionErrors: [errorRow(1, T0, "conceito")],
      questionAttempts: [1, 2].map((n) => ({
        id: `acerto-${n}`,
        topicId: 10,
        disciplineId: 1,
        correct: true,
        answered: true,
        createdAt: iso(T0 + n * DAY),
      })),
    };
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(data, NOW),
      NOW,
    );
    const insight = state.insights[0];
    expect(insight.status).toBe("refuted");
    expect(isInsightUsable(insight)).toBe(false);
    expect(insight.validTo).toBe(NOW);
    expect(activeReflectionInsights(state, NOW)).toHaveLength(0);
    expect(reflectionInsightHistory(state)).toHaveLength(1);
    const context = buildReflectionContext(state, NOW);
    expect(context.refutedInsights).toHaveLength(1);
    expect(context.lines.join("\n")).not.toContain("padrão validado");
  });
});

describe("ligarMemoria: bi-temporal e substituição (C3/C10)", () => {
  it("explicação nova validada substitui a antiga: sai da ativa, fica no histórico e no passado", () => {
    const data: ReflectionRealData = {
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [{ id: 10, name: "Atos Administrativos", disciplineId: 1 }],
      questionErrors: [
        errorRow(1, T0, "leitura"),
        errorRow(2, T0 + DAY, "leitura"),
        errorRow(3, T0 + 2 * DAY, "leitura"),
        errorRow(4, T0 + 5 * DAY, "conceito"),
        errorRow(5, T0 + 6 * DAY, "conceito"),
        errorRow(6, T0 + 7 * DAY, "conceito"),
      ],
    };
    const { state, supersededInsightIds } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(data, NOW),
      NOW,
    );
    expect(state.insights).toHaveLength(2);
    const oldInsight = state.insights.find((entry) =>
      entry.text.includes("leitura"),
    )!;
    const newInsight = state.insights.find((entry) =>
      entry.text.includes("conceito"),
    )!;
    expect(supersededInsightIds).toEqual([oldInsight.id]);
    expect(oldInsight.supersededBy).toBe(newInsight.id);
    expect(newInsight.supersedes).toBe(oldInsight.id);
    expect(oldInsight.validTo).toBe(NOW);

    // Ativa só a nova; histórico tem as duas.
    expect(
      activeReflectionInsights(state, NOW).map((entry) => entry.id),
    ).toEqual([newInsight.id]);
    expect(reflectionInsightHistory(state)).toHaveLength(2);
    const context = buildReflectionContext(state, NOW);
    expect(context.supersededInsights.map((entry) => entry.id)).toEqual([
      oldInsight.id,
    ]);
    // Linhas de insight não afirmam mais a explicação substituída (os
    // episódios brutos de leitura continuam no contexto, são história).
    const insightLines = context.lines.filter(
      (line) => line.includes("padrão validado") || line.includes("hipótese"),
    );
    expect(insightLines.join("\n")).toContain("conceito");
    expect(insightLines.join("\n")).not.toContain("leitura");

    // C3: no passado (antes da substituição) a antiga valia; e o tempo de
    // registro separa "valia" de "já se sabia" (backfill registrado em NOW).
    const past = T0 + 3 * DAY;
    expect(
      reflectionInsightsValidAt(state, past).map((entry) => entry.id),
    ).toContain(oldInsight.id);
    expect(reflectionInsightsValidAt(state, past, past)).toHaveLength(0);
    expect(
      reflectionInsightsValidAt(state, past, NOW).map((entry) => entry.id),
    ).toContain(oldInsight.id);
    expect(reflectionNotesValidAt(state, past, NOW).length).toBeGreaterThan(0);
    expect(reflectionNotesValidAt(state, past, past)).toHaveLength(0);
  });

  it("supersedeInsight explícito fecha validade sem apagar", () => {
    const data: ReflectionRealData = {
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [
        { id: 10, name: "Atos Administrativos", disciplineId: 1 },
        { id: 11, name: "Licitações", disciplineId: 1 },
      ],
      questionErrors: [
        errorRow(1, T0, "leitura", 10),
        errorRow(2, T0 + DAY, "leitura", 11),
      ],
    };
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(data, NOW),
      NOW,
    );
    const [a, b] = state.insights;
    const result = supersedeInsight(state, a.id, b.id, NOW);
    expect(result.applied).toBe(true);
    expect(
      activeReflectionInsights(result.state, NOW).map((entry) => entry.id),
    ).toEqual([b.id]);
    expect(reflectionInsightHistory(result.state)).toHaveLength(2);
    // Repetir não reaplica nem apaga.
    expect(supersedeInsight(result.state, a.id, b.id, NOW).applied).toBe(false);
  });
});

describe("ligarMemoria: revisão vencida agregada por tópico", () => {
  it("backlog do tópico vira um episódio com contagem/atraso máximo e pensamento único", async () => {
    const adapter = createMemoryReflectionAdapter();
    const data: ReflectionRealData = {
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [
        { id: 10, name: "Atos Administrativos", disciplineId: 1 },
        { id: 11, name: "Licitações", disciplineId: 1 },
      ],
      revisions: [
        ...Array.from({ length: 30 }, (_, i) => ({
          id: 100 + i,
          topicId: 10,
          // Vencidas entre 2026-12-02 e 2026-12-20 (NOW = 2026-12-22).
          scheduledDate: `2026-12-${String(2 + (i % 19)).padStart(2, "0")}`,
          completed: false,
          ignored: false,
          createdAt: iso(T0),
        })),
        {
          id: 200,
          topicId: 11,
          scheduledDate: "2026-12-21",
          completed: false,
          ignored: false,
          createdAt: iso(T0),
        },
      ],
    };
    const events = reflectionEventsFromRealData(data, NOW);
    const overdue = events.filter((event) => event.kind === "revision_overdue");
    expect(overdue).toHaveLength(2);
    const atos = overdue.find(
      (event) => event.topic === "Atos Administrativos",
    )!;
    expect(atos.aggregateCount).toBe(30);
    expect(atos.overdueDays).toBe(19);
    expect(atos.text).toContain("30 revisão(ões) vencida(s)");
    expect(atos.text).toContain("atraso máximo de 19 dia(s)");

    const first = await syncMentorReflection(adapter, data, NOW);
    expect(first.state.notes).toHaveLength(2);
    const revisionThoughts = first.state.thoughts.filter((thought) =>
      thought.id.startsWith("thought:revision_overdue:"),
    );
    expect(revisionThoughts).toHaveLength(2);
    expect(
      revisionThoughts.find(
        (thought) => thought.topic === "Atos Administrativos",
      )?.text,
    ).toContain("30 revisões vencidas");
    expect(first.context.lines.join("\n")).toContain("30 revisões vencidas");

    // Reler o mesmo backlog: idempotente.
    const second = await syncMentorReflection(adapter, data, NOW);
    expect(second.ingested).toBe(0);
    expect(second.state.notes).toHaveLength(2);

    // Concluir parte do backlog muda o agregado (episódio novo, pensamento
    // atualizado); concluir tudo do tópico resolve o pensamento dele.
    const partial: ReflectionRealData = {
      ...data,
      revisions: (data.revisions ?? []).map((revision) =>
        Number(revision.id) < 110 ? { ...revision, completed: true } : revision,
      ),
    };
    const third = await syncMentorReflection(adapter, partial, NOW);
    expect(third.ingested).toBe(1);
    expect(third.resolvedThoughtIds).toHaveLength(0);
    expect(
      third.state.thoughts.find(
        (thought) =>
          thought.topic === "Atos Administrativos" &&
          thought.status === "pending",
      )?.text,
    ).toContain("20 revisões vencidas");

    const done: ReflectionRealData = {
      ...data,
      revisions: (data.revisions ?? []).map((revision) =>
        revision.topicId === 10 ? { ...revision, completed: true } : revision,
      ),
    };
    const fourth = await syncMentorReflection(adapter, done, NOW);
    expect(fourth.resolvedThoughtIds).toHaveLength(1);
    expect(
      fourth.context.rankedThoughts.map(({ thought }) => thought.topic),
    ).not.toContain("Atos Administrativos");
    // Licitações continua vencida e pendente.
    expect(
      fourth.context.rankedThoughts.map(({ thought }) => thought.topic),
    ).toContain("Licitações");
  });

  it("contexto bi-temporal asOf: o que valia e já se sabia em T", async () => {
    const adapter = createMemoryReflectionAdapter();
    const topics = {
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [{ id: 10, name: "Atos Administrativos", disciplineId: 1 }],
    };
    const t1 = T0 + 3 * DAY;
    const first = await syncMentorReflection(
      adapter,
      {
        ...topics,
        questionErrors: [
          errorRow(1, T0, "leitura"),
          errorRow(2, T0 + DAY, "leitura"),
          errorRow(3, T0 + 2 * DAY, "leitura"),
        ],
      },
      t1,
    );
    expect(first.context.usableInsights).toHaveLength(1);
    expect(first.context.usableInsights[0].text).toContain("leitura");

    // Depois, explicação nova valida e substitui a antiga (C10).
    const second = await syncMentorReflection(
      adapter,
      {
        ...topics,
        questionErrors: [
          errorRow(1, T0, "leitura"),
          errorRow(2, T0 + DAY, "leitura"),
          errorRow(3, T0 + 2 * DAY, "leitura"),
          errorRow(4, T0 + 5 * DAY, "conceito"),
          errorRow(5, T0 + 6 * DAY, "conceito"),
          errorRow(6, T0 + 7 * DAY, "conceito"),
        ],
      },
      NOW,
    );
    expect(second.context.usableInsights).toHaveLength(1);
    expect(second.context.usableInsights[0].text).toContain("conceito");
    expect(second.context.supersededInsights).toHaveLength(1);

    // Consulta em T=t1 sobre o estado de hoje: valia (e já se sabia) a
    // explicação antiga; a nova nem tinha sido registrada.
    const past = buildReflectionContext(second.state, NOW, {
      validAt: t1,
    });
    expect(past.asOf).toEqual({ validAt: t1, recordedAt: t1 });
    expect(past.usableInsights.map((insight) => insight.text)).toEqual([
      expect.stringContaining("leitura"),
    ]);
    expect(past.lines.join("\n")).toContain("leitura");
    expect(past.lines.join("\n")).not.toContain("conceito");
    expect(past.rankedNotes).toHaveLength(3);
    expect(past.cacheHit).toBe(false);

    // Olhar retrospectivo: o que valia em t1 sabendo tudo de hoje inclui a
    // antiga (validade cobria t1), sem fingir que já se sabia da nova.
    const retrospective = buildReflectionContext(second.state, NOW, {
      validAt: t1,
      recordedAt: Number.POSITIVE_INFINITY,
    });
    expect(retrospective.usableInsights.map((insight) => insight.text)).toEqual(
      [expect.stringContaining("leitura")],
    );

    // A consulta ao passado não polui o cache do contexto atual.
    const current = buildReflectionContext(second.state, NOW);
    expect(current.usableInsights[0].text).toContain("conceito");
  });
});

describe("ligarMemoria: compactação do retrato agregado sem apagar histórico", () => {
  it("retrato novo compacta o anterior no resumo; insight, episódio e pensamento ficam", async () => {
    const adapter = createMemoryReflectionAdapter();
    const revisions = (count: number, completedUpTo = 0) =>
      Array.from({ length: count }, (_, i) => ({
        id: 100 + i,
        topicId: 10,
        scheduledDate: "2026-12-02",
        completed: i < completedUpTo,
        ignored: false,
        createdAt: iso(T0),
      }));
    const data = (count: number, completedUpTo = 0): ReflectionRealData => ({
      disciplines: [{ id: 1, name: "Direito Administrativo" }],
      topics: [{ id: 10, name: "Atos Administrativos", disciplineId: 1 }],
      questionErrors: [
        errorRow(1, T0, "leitura"),
        errorRow(2, T0 + 2 * DAY, "leitura"),
        errorRow(3, T0 + 4 * DAY, "leitura"),
        errorRow(4, T0 + 6 * DAY, "leitura"),
        errorRow(5, T0 + 8 * DAY, "leitura"),
      ],
      revisions: revisions(count, completedUpTo),
    });

    const first = await syncMentorReflection(adapter, data(30), NOW);
    expect(first.state.notes).toHaveLength(6); // 5 erros + 1 retrato
    const insightBefore = first.state.insights[0];
    expect(insightBefore.status).toBe("validated");
    const revisionThought = first.state.thoughts.find((thought) =>
      thought.id.startsWith("thought:revision_overdue:"),
    )!;
    // Entregue: o próximo retrato nasce como pensamento novo (v2) e o
    // entregue continua no registro, com evidência apontando para a série.
    await markReflectionThoughtsDelivered(adapter, [revisionThought.id], NOW);
    // Heat do retrato atual: a compactação transfere para o sucessor.
    const firstSnapshot = first.state.notes.find((note) =>
      note.raw.episodeId.startsWith("revision-overdue-agg:"),
    )!;
    await recordReflectionContextAccess(adapter, [firstSnapshot.id], NOW);
    await recordReflectionContextAccess(adapter, [firstSnapshot.id], NOW);

    // Dia seguinte concluiu 10 (30 -> 20); no outro, venceram 5 novas
    // (20 -> 25). Cada retrato compacta o anterior do mesmo tópico.
    const second = await syncMentorReflection(adapter, data(30, 10), NOW + DAY);
    expect(second.ingested).toBe(1);
    expect(second.compactedSnapshots).toBe(1);
    const third = await syncMentorReflection(
      adapter,
      data(35, 10),
      NOW + 2 * DAY,
    );
    expect(third.ingested).toBe(1);
    expect(third.compactedSnapshots).toBe(1);

    // Teto: continua 5 episódios de erro + 1 retrato, nunca 3 retratos.
    expect(third.state.notes).toHaveLength(6);
    const snapshot = third.state.notes.find((note) =>
      note.raw.episodeId.startsWith("revision-overdue-agg:"),
    )!;
    expect(snapshot.raw.text).toContain("25 revisão(ões) vencida(s)");
    expect(snapshot.derived.accessCount).toBe(2);
    expect(snapshot.derived.lastAccessedAt).toBe(NOW);
    expect(snapshot.aggregateSummary).toEqual({
      snapshots: 3,
      firstSeenAt: NOW,
      lastSeenAt: NOW + 2 * DAY,
      firstCount: 30,
      previousCount: 20,
      peakCount: 30,
      peakOverdueDays: 21,
    });
    // Histórico resumido visível no contexto, sem nome proibido.
    expect(third.context.lines.join("\n")).toContain(
      "histórico resumido: 3 retratos",
    );
    expect(third.context.lines.join("\n")).not.toContain("TEC");

    // Insight validado e fontes intactos: compactação não apaga insight.
    expect(third.state.insights).toHaveLength(1);
    expect(third.state.insights[0].status).toBe("validated");
    expect(third.state.insights[0].sourceEpisodeIds).toEqual(
      insightBefore.sourceEpisodeIds,
    );
    expect(third.context.usableInsights).toHaveLength(1);

    // Pensamentos: entregue + pendente v2, evidência de ambos é o retrato
    // atual da série (nenhuma referência pendurada, nenhum registro some
    // na ida-e-volta do parse, que descarta pensamento sem evidência).
    const revisionThoughts = third.state.thoughts.filter((thought) =>
      thought.id.startsWith("thought:revision_overdue:"),
    );
    expect(revisionThoughts.map((thought) => thought.status).sort()).toEqual([
      "delivered",
      "pending",
    ]);
    for (const thought of revisionThoughts) {
      expect(thought.evidenceIds).toEqual([snapshot.raw.episodeId]);
    }
    const reloaded = await loadMentorReflectionState(adapter, NOW + 2 * DAY);
    expect(reloaded.thoughts).toHaveLength(third.state.thoughts.length);
    expect(reloaded.notes).toHaveLength(6);
    expect(
      reloaded.notes.find((note) => note.id === snapshot.id)?.aggregateSummary
        ?.snapshots,
    ).toBe(3);

    // Sync quente e operações sem mudança não regravam o estado inteiro:
    // a linha persistida é literalmente a mesma.
    const rowBefore = adapter.rows.get(MENTOR_REFLECTION_EXTRA_KEY);
    const hot = await syncMentorReflection(
      adapter,
      data(35, 10),
      NOW + 2 * DAY,
    );
    expect(hot.ingested).toBe(0);
    expect(hot.cacheHit).toBe(true);
    expect(hot.persisted).toBe(false);
    await markReflectionThoughtsDelivered(
      adapter,
      [revisionThought.id],
      NOW + 2 * DAY,
    );
    await recordReflectionContextAccess(
      adapter,
      ["note:inexistente"],
      NOW + 2 * DAY,
    );
    expect(adapter.rows.get(MENTOR_REFLECTION_EXTRA_KEY)).toBe(rowBefore);
  });
});

describe("ligarMemoria: heat e cache (C4/C7)", () => {
  it("C4: acesso repetido sobe a nota antiga na ordem e nenhuma nota some", () => {
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(baseData(), NOW),
      NOW,
    );
    const oldest = state.notes[0];
    let accessed = state;
    for (let i = 0; i < 10; i += 1) {
      accessed = recordReflectionNoteAccess(accessed, [oldest.id], NOW);
    }
    const context = buildReflectionContext(accessed, NOW);
    expect(context.rankedNotes).toHaveLength(state.notes.length);
    expect(context.rankedNotes[0].note.id).toBe(oldest.id);
    expect(context.rankedNotes[0].note.derived.accessCount).toBe(10);
    // Bruto intacto depois de todos os acessos.
    expect(context.rankedNotes[0].note.raw.text).toBe(oldest.raw.text);
  });

  it("C7: snapshot igual reaproveita o cache; dado novo invalida e recomputa", () => {
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(baseData(), NOW),
      NOW,
    );
    const first = refreshReflectionDigest(state, NOW);
    expect(first.cacheHit).toBe(false);
    expect(first.reason).toBe("no_cache");

    const second = refreshReflectionDigest(first.state, NOW);
    expect(second.cacheHit).toBe(true);
    expect(second.digest).toEqual(first.digest);
    expect(buildReflectionContext(first.state, NOW).cacheHit).toBe(true);

    const more = ingestReflectionEvents(
      first.state,
      reflectionEventsFromRealData(
        {
          ...baseData(),
          questionErrors: [
            ...(baseData().questionErrors ?? []),
            errorRow(99, T0 + 20 * DAY, "leitura"),
          ],
        },
        NOW,
      ),
      NOW,
    );
    expect(more.ingested).toBe(1);
    const third = refreshReflectionDigest(more.state, NOW);
    expect(third.cacheHit).toBe(false);
    expect(third.reason).toBe("snapshot_changed");
    expect(third.digest.counts.notes).toBe(first.digest.counts.notes + 1);
  });
});

describe("ligarMemoria: persistência e backup (extraCollections)", () => {
  it("serialize/parse ida-e-volta preserva estado e recongela o bruto", () => {
    const { state } = ingestReflectionEvents(
      emptyReflectionState(NOW),
      reflectionEventsFromRealData(baseData(), NOW),
      NOW,
    );
    const refreshed = refreshReflectionDigest(state, NOW).state;
    const parsed = parseReflectionState(
      serializeReflectionState(refreshed),
      NOW,
    );
    expect(parsed.notes).toHaveLength(refreshed.notes.length);
    expect(parsed.insights).toEqual(refreshed.insights);
    expect(parsed.thoughts).toEqual(refreshed.thoughts);
    expect(parsed.ingestedEventIds).toEqual(refreshed.ingestedEventIds);
    expect(parsed.cache?.snapshotHash).toBe(refreshed.cache?.snapshotHash);
    expect(Object.isFrozen(parsed.notes[0].raw)).toBe(true);
    // Entrada corrompida não derruba: estado vazio, sem exceção.
    expect(parseReflectionState("{quebrado", NOW).notes).toHaveLength(0);
    expect(parseReflectionState(null, NOW).insights).toHaveLength(0);
  });

  it("store sincroniza, persiste, reaproveita cache e resolve revisão concluída", async () => {
    const adapter = createMemoryReflectionAdapter();
    const first = await syncMentorReflection(adapter, baseData(), NOW);
    expect(first.ingested).toBe(8);
    expect(first.cacheHit).toBe(false);
    expect(adapter.rows.has(MENTOR_REFLECTION_EXTRA_KEY)).toBe(true);

    const second = await syncMentorReflection(adapter, baseData(), NOW);
    expect(second.ingested).toBe(0);
    expect(second.cacheHit).toBe(true);
    expect(second.state.notes).toHaveLength(first.state.notes.length);

    // Revisão concluída: pensamento dela sai da fila, registro fica.
    const resolvedData: ReflectionRealData = {
      ...baseData(),
      revisions: (baseData().revisions ?? []).map((revision) =>
        revision.id === 20
          ? { ...revision, completed: true, completedAt: iso(NOW) }
          : revision,
      ),
    };
    const third = await syncMentorReflection(adapter, resolvedData, NOW);
    expect(third.resolvedThoughtIds.length).toBe(1);
    const resolved = third.state.thoughts.find(
      (thought) => thought.id === third.resolvedThoughtIds[0],
    );
    expect(resolved?.status).toBe("dismissed_by_student");
    expect(
      third.context.rankedThoughts.map(({ thought }) => thought.id),
    ).not.toContain(resolved?.id);

    // Entrega e acesso ao contexto persistem pelo store.
    const pendingId = third.context.rankedThoughts[0].thought.id;
    await markReflectionThoughtsDelivered(adapter, [pendingId], NOW);
    const noteId = third.context.rankedNotes[0].note.id;
    await recordReflectionContextAccess(adapter, [noteId], NOW);
    const reloaded = await loadMentorReflectionState(adapter, NOW);
    expect(
      reloaded.thoughts.find((thought) => thought.id === pendingId)?.status,
    ).toBe("delivered");
    expect(
      reloaded.notes.find((note) => note.id === noteId)?.derived.accessCount,
    ).toBe(1);
  });

  it("estado em extraCollections sobrevive a exportar, limpar e restaurar o backup", async () => {
    const adapter = createMemoryReflectionAdapter();
    const synced = await syncMentorReflection(adapter, baseData(), NOW);
    const row = adapter.rows.get(MENTOR_REFLECTION_EXTRA_KEY)!;
    expect(row.key).toBe("mentorReflectionV1");

    const localDb = await import("../client/src/lib/localDb");
    const user = (await localDb.localAuthMe())!;
    const backupWithReflection = {
      users: [user],
      disciplines: [],
      topics: [],
      revisions: [],
      extraCollections: [row],
    };
    await localDb.localImportImportBackup({
      json: JSON.stringify(backupWithReflection),
      forceOverwrite: true,
    });
    const exported = JSON.parse(await localDb.localImportExportBackup());
    const exportedRow = (exported.extraCollections as Array<any>).find(
      (extra) => extra.key === MENTOR_REFLECTION_EXTRA_KEY,
    );
    expect(exportedRow).toBeTruthy();
    const restoredState = parseReflectionState(exportedRow.data, NOW);
    expect(restoredState.notes).toHaveLength(synced.state.notes.length);
    expect(restoredState.insights).toEqual(synced.state.insights);
    expect(restoredState.thoughts).toEqual(synced.state.thoughts);

    // Limpa tudo e restaura só do backup exportado: a reflexão volta.
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
        extraCollections: [],
      }),
      forceOverwrite: true,
    });
    const cleaned = JSON.parse(await localDb.localImportExportBackup());
    expect(
      (cleaned.extraCollections as Array<any>).some(
        (extra) => extra.key === MENTOR_REFLECTION_EXTRA_KEY,
      ),
    ).toBe(false);

    await localDb.localImportImportBackup({
      json: JSON.stringify(exported),
      forceOverwrite: true,
    });
    const reExported = JSON.parse(await localDb.localImportExportBackup());
    const reExportedRow = (reExported.extraCollections as Array<any>).find(
      (extra) => extra.key === MENTOR_REFLECTION_EXTRA_KEY,
    );
    expect(reExportedRow).toBeTruthy();
    expect(parseReflectionState(reExportedRow.data, NOW).notes).toHaveLength(
      synced.state.notes.length,
    );
  });
});
