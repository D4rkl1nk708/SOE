/** @vitest-environment node */
/**
 * Bugs encontrados no banco real (fixtures 100% sintéticas):
 *  1. useNotifications filtrava `r.status` inexistente;
 *  2. revisao_vencendo morto com backlog (fila cortava o amanhã);
 *  3. dedupe de transição agenda antiga × plano sem teto;
 *  4. attempts/calibração mortos recuperados de studyEvents;
 *  5. dataHealth cego para órfão sentinela e duplicada fuzzy;
 *  6. contagens pendentes divergentes + next7d de 8 dias;
 *  7. flashcard vencido com definição diferente por tela.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  countDuePendingRevisions,
  isFlashcardDue,
  isRevisionDuePending,
} from "../shared/pendingCounts";
import {
  buildMentorRevisionQueue,
  buildMentorSignalsV2,
} from "../shared/mentorProactiveV2";
import { buildPersistentMentorPlan } from "../shared/mentorBeatV21";
import { buildMentorFullContext } from "../shared/mentorContext";
import { recoverAttemptsFromStudyEvents } from "../shared/attemptRecovery";
import { summarizeCalibration } from "../shared/calibration";
import { normalizeDatabase } from "../server/storage/normalize";
import { getDataHealth } from "../server/studyIntelligence";
import { selectLeiSecaToday, summarizeLeiSecaDeck } from "../shared/leiSeca";

const TODAY = "2026-12-20";

describe("1+6: pendente é definição única (completed/ignored, não status)", () => {
  const revisions = [
    { scheduledDate: "2026-12-19", completed: false, ignored: false },
    { scheduledDate: TODAY, completed: false, ignored: false },
    { scheduledDate: TODAY, completed: true, ignored: false },
    { scheduledDate: "2026-12-01", completed: false, ignored: true },
    { scheduledDate: "2026-12-25", completed: false, ignored: false },
    // Linha legada com `status` e booleanos: quem manda é o booleano.
    { scheduledDate: TODAY, completed: true, status: "pending" } as any,
  ];

  it("conta vencida + de hoje, sem concluída/ignorada/futura", () => {
    expect(countDuePendingRevisions(revisions, TODAY)).toBe(2);
    expect(isRevisionDuePending(revisions[2], TODAY)).toBe(false);
    expect(isRevisionDuePending(revisions[5], TODAY)).toBe(false);
  });

  it("contexto: pending=pendente, openTotal inclui futura, next7d tem 7 dias", () => {
    const context = buildMentorFullContext({
      now: Date.parse(`${TODAY}T12:00:00`),
      revisions: [
        { id: 1, topicId: 1, scheduledDate: "2026-12-19" },
        { id: 2, topicId: 1, scheduledDate: TODAY },
        { id: 3, topicId: 1, scheduledDate: "2026-12-26" }, // hoje+6: dentro
        { id: 4, topicId: 1, scheduledDate: "2026-12-27" }, // hoje+7: fora
        { id: 5, topicId: 1, scheduledDate: TODAY, completed: true },
      ],
      topics: [{ id: 1, name: "Crase", disciplineId: 1 }],
      disciplines: [{ id: 1, name: "Português" }],
    } as any);
    expect(context.revisions.pending).toBe(2);
    expect(context.revisions.openTotal).toBe(4);
    // Hoje + hoje+6; a vencida e a de hoje+7 ficam fora da janela.
    expect(context.revisions.next7d).toBe(2);
  });
});

describe("2: revisao_vencendo sobrevive a backlog de milhares", () => {
  it("fila reserva cota do amanhã e o sinal usa a contagem real", () => {
    const revisions = [
      ...Array.from({ length: 5000 }, (_, index) => ({
        topicId: 1,
        scheduledDate: "2026-11-01",
        completed: false,
        ignored: false,
        id: index,
      })),
      ...Array.from({ length: 40 }, (_, index) => ({
        topicId: 2,
        scheduledDate: "2026-12-21",
        completed: false,
        ignored: false,
        id: 5000 + index,
      })),
    ];
    const queue = buildMentorRevisionQueue({
      revisions,
      topics: [
        { id: 1, name: "Antigo", disciplineId: 1 },
        { id: 2, name: "Vence amanhã", disciplineId: 1 },
      ],
      disciplines: [{ id: 1, name: "Português" }],
      today: TODAY,
    });
    expect(queue.filter((row) => (row.dueInDays ?? 0) <= 0)).toHaveLength(30);
    expect(queue.filter((row) => row.dueInDays === 1)).toHaveLength(30);

    const signals = buildMentorSignalsV2({
      pendingRevisions: 5000,
      revisionDueTomorrow: 40,
      revisionQueue: queue,
    });
    const vencendo = signals.find(
      (signal) => signal.intent === "revisao_vencendo",
    );
    expect(vencendo).toBeTruthy();
    expect(vencendo!.value).toBe(40);
    expect(vencendo!.fact).toContain("40 revisões");
  });
});

describe("3: dedupe de transição agenda antiga × plano sem teto", () => {
  const now = Date.parse(`${TODAY}T08:00:00`);
  const intents = ["a", "b", "c", "d", "e", "f"];
  const candidates = [0, 1].flatMap((dayOffset) => {
    const day = dayOffset === 0 ? TODAY : "2026-12-21";
    return intents.map((intent, index) => ({
      day,
      dayOffset,
      at: Date.parse(`${day}T${String(9 + index).padStart(2, "0")}:00:00`),
      intent,
      formato: "relatorio" as const,
    }));
  });

  it("completa só os intents que faltam hoje; amanhã todos voltam", () => {
    const built = buildPersistentMentorPlan({
      now,
      today: TODAY,
      days: 2,
      cap: 0, // sem teto
      intents,
      candidates,
      persisted: null,
      liveIntents: new Set(intents),
      existingByDay: new Map([
        [
          TODAY,
          {
            delivered: 1,
            // pendentes a,b + entregue c (times inclui os três)
            times: [
              Date.parse(`${TODAY}T09:00:00`),
              Date.parse(`${TODAY}T10:00:00`),
              Date.parse(`${TODAY}T07:00:00`),
            ],
            intents: ["a", "b", "c"],
          },
        ],
      ]),
    });
    const todayIntents = built.slots
      .filter((slot) => slot.day === TODAY)
      .map((slot) => slot.intent)
      .sort();
    expect(todayIntents).toEqual(["d", "e", "f"]);
    const tomorrowIntents = built.slots
      .filter((slot) => slot.day === "2026-12-21")
      .map((slot) => slot.intent)
      .sort();
    expect(tomorrowIntents).toEqual(["a", "b", "c", "d", "e", "f"]);
    // Sem duplicata intent/dia em nenhum dia.
    const identities = built.slots.map((slot) => `${slot.day}|${slot.intent}`);
    expect(new Set(identities).size).toBe(identities.length);
  });

  it("slot persistido duplicando agenda pendente não gera segundo slot", () => {
    const built = buildPersistentMentorPlan({
      now,
      today: TODAY,
      days: 1,
      cap: 0,
      intents,
      candidates: candidates.filter((slot) => slot.dayOffset === 0),
      persisted: {
        anchorDay: TODAY,
        slots: [
          {
            day: TODAY,
            at: Date.parse(`${TODAY}T18:00:00`),
            intent: "a",
            formato: "relatorio",
          },
        ],
        lastPlanned: {},
        updatedAt: now,
      },
      liveIntents: new Set(intents),
      generatedAts: new Set([Date.parse(`${TODAY}T09:00:00`)]),
      existingByDay: new Map([
        [
          TODAY,
          {
            delivered: 0,
            times: [Date.parse(`${TODAY}T09:00:00`)],
            intents: ["a"],
          },
        ],
      ]),
    });
    expect(built.slots.filter((slot) => slot.intent === "a")).toHaveLength(0);
    expect(built.slots.map((slot) => slot.intent).sort()).toEqual([
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
  });

  it("extra já pendente no dia-alvo não duplica", () => {
    const built = buildPersistentMentorPlan({
      now,
      today: TODAY,
      days: 1,
      cap: 0,
      intents: ["a"],
      candidates: candidates.filter(
        (slot) => slot.dayOffset === 0 && slot.intent === "a",
      ),
      persisted: null,
      liveIntents: new Set(["a", "vespera_prova"]),
      extras: [{ intent: "vespera_prova", targetDayOffset: 0 }],
      existingByDay: new Map([
        [
          TODAY,
          {
            delivered: 0,
            times: [Date.parse(`${TODAY}T20:00:00`)],
            intents: ["vespera_prova"],
          },
        ],
      ]),
    });
    expect(
      built.slots.filter((slot) => slot.intent === "vespera_prova"),
    ).toHaveLength(0);
  });
});

describe("4: attempts recuperados de studyEvents/settings legados", () => {
  const events = [
    {
      id: "att-1",
      type: "answer",
      occurredAt: "2026-12-10T12:00:00.000Z",
      title: "Acertou: Crase",
      detail: "FGV · confiança certeza",
      topicId: 7,
      disciplineId: 2,
      correct: true,
      answered: true,
      source: "manual",
    },
    {
      id: "att-2",
      type: "answer",
      occurredAt: "2026-12-11T12:00:00.000Z",
      title: "Errou: Crase",
      detail: "confiança chute",
      topicId: 7,
      disciplineId: 2,
      correct: false,
      answered: true,
      source: "browser",
    },
    {
      id: "lesson-x-2026-12-11",
      type: "lesson",
      occurredAt: "2026-12-11T13:00:00.000Z",
      title: "Aula",
      detail: "",
    },
    {
      id: "att-sem-data",
      type: "answer",
      occurredAt: "lixo",
      correct: true,
    },
  ];

  it("recupera o histórico sem usar confiança sem fase na calibração", () => {
    const recovered = recoverAttemptsFromStudyEvents({
      events,
      existingIds: new Set(["2"]),
      userId: 1,
    });
    expect(recovered.map((attempt) => attempt.id)).toEqual(["1"]);
    expect(recovered[0]).toMatchObject({
      topicId: 7,
      disciplineId: 2,
      banca: "FGV",
      confidence: "certeza",
      confidencePhase: null,
      correct: true,
    });
    const summary = summarizeCalibration(
      recoverAttemptsFromStudyEvents({
        events,
        existingIds: new Set(),
        userId: 1,
      }) as any,
    );
    expect(summary.declared).toBe(0);
    expect(summary.calibrated).toBe(false);
  });

  it("normalize migra legado + eventos e é idempotente", () => {
    const raw = {
      users: [
        {
          id: 1,
          settings: {
            questionAttempts: [
              {
                id: "legado-1",
                topicId: 7,
                answered: true,
                correct: false,
                confidence: "acho",
                confidencePhase: "before_result",
                createdAt: "2026-12-09T12:00:00.000Z",
              },
            ],
            studyEvents: events,
          },
        },
      ],
      disciplines: [],
      topics: [],
      revisions: [],
      questionAttempts: [],
      counters: {},
    };
    const first = normalizeDatabase(structuredClone(raw));
    const ids = (first.db.questionAttempts ?? [])
      .map((attempt) => attempt.id)
      .sort();
    expect(ids).toEqual(["1", "2", "legado-1"]);
    expect(first.migrations).toContain("questionAttempts");
    expect(
      (first.db.users[0].settings as any).questionAttempts,
    ).toBeUndefined();

    const second = normalizeDatabase(structuredClone(first.db));
    expect(second.db.questionAttempts ?? []).toHaveLength(3);
    expect(second.migrations).not.toContain("questionAttempts");
  });
});

describe("5: dataHealth acusa órfão sentinela e duplicada fuzzy", () => {
  let storage: typeof import("../server/jsonStorage");
  let dir = "";

  beforeEach(async () => {
    storage = await import("../server/jsonStorage");
    storage.closeDatabase();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-bugs-"));
    storage.setDataDir(dir);
    storage.resetCache();
    const stamp = "2026-12-20T12:00:00.000Z";
    storage.writeDatabase({
      users: [
        {
          id: 1,
          openId: "fixture",
          name: "Fixture",
          email: null,
          loginMethod: "local",
          role: "admin",
          settings: { theme: "light", exams: [], editalRows: [] },
          createdAt: stamp,
          updatedAt: stamp,
          lastSignedIn: stamp,
        },
      ],
      disciplines: [
        { id: 1, userId: 1, name: "Português", order: 1, weight: 1 },
        {
          id: 2,
          userId: 1,
          name: "Português - Gramática",
          order: 2,
          weight: 1,
        },
      ],
      topics: [
        { id: 1, userId: 1, disciplineId: 1, name: "Crase", order: 1 },
        {
          id: 2,
          userId: 1,
          disciplineId: 1,
          name: "Crase e regência",
          order: 2,
        },
      ],
      revisions: [],
      notes: [{ id: 1, userId: 1, disciplineId: 0, title: "Nota órfã" }],
      flashcards: [
        {
          id: 1,
          userId: 1,
          disciplineId: -1,
          front: "f",
          back: "b",
          nextReviewDate: "2026-12-20",
        },
      ],
      essays: [{ id: 1, userId: 1, disciplineId: 0, title: "Discursiva órfã" }],
      browserSnapshots: [
        {
          id: 1,
          userId: 1,
          importedAt: stamp,
          topics: [
            { topicName: "X", disciplineName: "Y", disciplineId: 0 },
            { topicName: "Z", disciplineName: "Português" },
          ],
        },
      ],
      mockExams: [],
      questionErrors: [],
      questionAttempts: [],
      counters: {},
    } as never);
  });

  afterEach(() => {
    storage.closeDatabase();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* handle pode estar aberto */
    }
  });

  it("conta cada órfão/fuzzy e não declara saudável", async () => {
    const health = await getDataHealth(1);
    expect(health.orphanNotes).toBe(0);
    expect(health.unassignedStudyRecords).toBe(3);
    expect(health.orphanFlashcards).toBe(0);
    expect(health.orphanEssays).toBe(0);
    expect(health.orphanSnapshotTopics).toBe(1);
    expect(health.fuzzyDuplicateDisciplines).toBe(1);
    expect(health.fuzzyDuplicateTopics).toBe(1);
    expect(health.healthy).toBe(false);
    expect(health.examples.join(" ")).not.toContain("Nota sem disciplina");
  });
});

describe("7: flashcard vencido é a mesma definição em todo lugar", () => {
  const cards = [
    { deck: "lei-seca", nextReviewDate: "2026-12-19", archived: false },
    { deck: "lei-seca", nextReviewDate: "2026-12-19", archived: true },
    { deck: "lei-seca", nextReviewDate: "", archived: false },
    { deck: "lei-seca", nextReviewDate: "2026-12-25", archived: false },
    { nextReviewDate: "2026-12-19", archived: false },
  ];

  it("arquivado nunca vence; sem data vence (não fica invisível)", () => {
    expect(cards.map((card) => isFlashcardDue(card, TODAY))).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(selectLeiSecaToday(cards, TODAY, 15)).toHaveLength(2);
    expect(summarizeLeiSecaDeck(cards, TODAY, 15).dueToday).toBe(2);
  });
});
