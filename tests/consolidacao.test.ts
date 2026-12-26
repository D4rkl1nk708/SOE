/** @vitest-environment node */
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { notebookPage, summarizeCauses } from "../shared/notebookQueries";
import { attemptEvolution } from "../shared/attemptEvolution";
import { summarizeCalibration } from "../shared/calibration";
import { validPractice, consecutiveWrong } from "../shared/mentorCycle";
import {
  availableMentorAction,
  reconcileMentorProgress,
} from "../shared/mentorEpisode";
import { attemptEffects, attemptOrder } from "../shared/attemptEffects";
import { buildMentorStudentModel } from "../shared/mentorModel";
import { localDayFrom } from "../shared/localDay";
import type {
  MentorOpportunityRecord,
  QuestionAttempt,
  QuestionError,
  Topic,
  UserSettings,
} from "../shared/types";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async () => ({ value: null }),
    set: async () => undefined,
    remove: async () => undefined,
  },
}));

const start = Date.parse("2026-12-05T15:00:00.000Z");
const date = (i: number) => new Date(start + i * 1000).toISOString();
const row = (i: number, correct = false): QuestionAttempt => ({
  id: "base-questao-" + String(i).padStart(6, "0"),
  userId: 1,
  topicId: 1,
  disciplineId: 1,
  questionId: "base:q" + i,
  answered: true,
  correct,
  confidence: null,
  confidencePhase: null,
  createdAt: date(i),
  bankDisciplina: "TI",
  bankAssunto: "Redes",
  source: "base",
  fresh: true,
});
const error = (i: number): QuestionError => ({
  id: i,
  userId: 1,
  topicId: 0,
  disciplineId: 0,
  bankDisciplina: "TI",
  bankAssunto: "Redes",
  questionId: "base:q" + i,
  statement: "Item " + i,
  alternatives: [],
  source: "base",
  cause: "conceito",
  createdAt: date(i),
  retestDueAt: i <= 5 ? "2000-01-01" : "2099-01-01",
  reviewState: "pendente",
});

describe("Consolidação do caderno por recorte", () => {
  it.each([0, 1, 200, 201, 205, 1001])(
    "não corta a fila ou muda a causa ao paginar %i entradas",
    (n) => {
      const input = Array.from({ length: n }, (_, i) => error(i + 1));
      const first = notebookPage(input, {
        includeSummary: true,
        cause: "conceito",
        limit: 200,
      });
      const next = notebookPage(input, {
        includeSummary: true,
        cause: "conceito",
        limit: 200,
        offset: 200,
      });
      expect(first.total).toBe(n);
      expect(first.items.length).toBe(Math.min(n, 200));
      expect(first.summary?.due).toBe(Math.min(5, n));
      expect(first.summary).toEqual(next.summary);
      for (const item of first.summary!.queue) {
        expect(
          notebookPage(input, { limit: 200, offset: item.offset }).items.some(
            (e) => e.id === item.id,
          ),
        ).toBe(true);
      }
      if (n > 0) expect(first.summary?.scopes).toEqual(["ti/redes"]);
    },
  );
  it("preserva homônimos, une equivalências seguras e recalcula só a causa escolhida", () => {
    const rows = [
      error(1),
      { ...error(2), disciplineId: 1, topicId: 10 },
      { ...error(3), bankDisciplina: "Direito", cause: "leitura" as const },
    ];
    const disciplines = [{ id: 1, name: "Tecnologia da Informação" }];
    const topics = [{ id: 10, name: "Redes", disciplineId: 1 }];
    const summary = summarizeCauses(rows, disciplines);
    expect(summary.rows.map((e) => e.total)).toEqual([2, 1]);
    expect(
      notebookPage(
        rows,
        { disciplineKey: "1", topicKey: "10" },
        disciplines,
        topics,
      ).total,
    ).toBe(2);
    const selected = notebookPage(
      rows,
      { includeSummary: true, cause: "leitura" },
      disciplines,
      topics,
    );
    expect(selected.summary?.scopes).toEqual(["direito/redes"]);
    expect(selected.summary?.queue.map((item) => item.id)).toEqual([3]);
  });
  it("ordena empates sem repetir itens na virada de página", () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      ...error(i + 1),
      createdAt: date(0),
    }));
    expect(
      notebookPage(rows, { limit: 200, offset: 200 }).items.map((e) => e.id),
    ).toEqual([1]);
    expect(localDayFrom("2026-12-05T23:59:59")).toBe("2026-12-05");
    expect(localDayFrom("2026-12-06T00:00:01")).toBe("2026-12-06");
  });
});

describe("decisões baseadas em tentativas", () => {
  it("distingue repetição de eco e para no acerto sem contar brancos e pré-testes", () => {
    const last = { ...row(3), questionId: row(1).questionId };
    const streak = (list: QuestionAttempt[]) =>
      consecutiveWrong(
        validPractice(list, start + 6000000).sort((a, b) => attemptOrder(b, a)),
      );
    expect(
      streak([
        row(1),
        row(2, true),
        last,
        last,
        { ...row(4), answered: false },
        { ...row(5), context: "pretest" },
      ]),
    ).toBe(1);
    expect(streak([row(1), last])).toBe(2);
    expect(streak([row(1), { ...last, correct: true }])).toBe(0);
    expect(streak(Array.from({ length: 510 }, (_, i) => row(i)))).toBe(510);
  });
  it("compara taxa e volume, conserva contagens e modalidade de simulado", () => {
    const list = [
      ...Array.from({ length: 500 }, (_, i) => row(i, i >= 20)),
      ...Array.from({ length: 15 }, (_, i) => ({
        ...row(500 + i, i >= 10),
        bankAssunto: "Banco de dados",
      })),
      {
        ...row(516),
        studyMode: "simulado" as const,
        bankAssunto: "Amostra única",
      },
    ];
    expect(
      attemptEvolution(list, { source: "all", days: 28 }, "2026-12-06").focus,
    ).toMatchObject({ topic: "Banco de dados", total: 15, misses: 10 });
    expect(
      attemptEvolution(list, { source: "simulado", days: 28 }, "2026-12-06")
        .rows[0].total,
    ).toBe(1);
  });
  it("certeza declarada depois ou sem fase não entra na calibração", () => {
    const sure = { ...row(1), confidence: "certeza" as const };
    expect(
      summarizeCalibration([
        sure,
        { ...sure, confidencePhase: "after_result" },
        { ...sure, confidencePhase: "before_result" },
      ]).declared,
    ).toBe(1);
  });
  it("reabre uma ocorrência de 60 dias, sem criar outra questão ou confundir edição com recaída", () => {
    const old = {
      ...error(1),
      topicId: 1,
      disciplineId: 1,
      createdAt: new Date(start - 60 * 86400000).toISOString(),
      reviewState: "superado" as const,
    };
    const model = (entry: QuestionError) =>
      buildMentorStudentModel({
        settings: {} as UserSettings,
        topics: [{ id: 1, name: "Redes", disciplineId: 1 } as Topic],
        disciplines: [],
        facts: [],
        revisions: [],
        errors: [entry],
        now: start + 5000,
      }).topics[0];
    expect(model({ ...old, createdAt: date(0) }).errorsLast30).toBe(0);
    expect(
      model({ ...old, reviewState: "pendente", causeUpdatedAt: date(3) })
        .errorsLast30,
    ).toBe(0);
    const next = attemptEffects(row(1), [row(1)], [old], undefined, 1, {
      statement: "Item 1",
      alternatives: [],
      correctAnswer: "A",
    }).error!;
    expect(next).toMatchObject({
      id: 1,
      reviewState: "pendente",
      retestCount: 1,
      createdAt: old.createdAt,
    });
    expect(model(next)).toMatchObject({
      errorsLast30: 1,
      lastErrorAt: date(1),
    });
  });
  it("compara apenas a oferta e o tema aceitos na janela de sete dias", () => {
    const offer = {
      id: 7,
      topicId: 1,
      createdAt: date(0),
      state: "accepted",
      reactionAt: date(0),
      prepared: {
        type: "questoes",
        questionErrorIds: [],
        route: "/questoes?auto=1&oferta=mentor-7",
        count: 5,
      },
    } as unknown as MentorOpportunityRecord;
    const before = Array.from({ length: 5 }, (_, i) => row(i - 6));
    const after = Array.from({ length: 5 }, (_, i) => ({
      ...row(i + 1, true),
      bankSessionId: "mentor-7",
      fresh: false,
    }));
    const unrelated = [
      { ...row(6), bankSessionId: "outra" },
      { ...after[1], id: "outra", topicId: 2 },
      { ...after[1], id: "ajuda", assisted: true },
      { ...after[1], id: "tarde", createdAt: date(8 * 86400) },
    ];
    const check = (list: QuestionAttempt[]) =>
      reconcileMentorProgress(
        offer,
        [],
        [...list, ...unrelated],
        start + 9 * 86400000,
      );
    expect(check(before)).toBeNull();
    expect(check([...before.slice(1), ...after])?.comparison).toBeUndefined();
    expect(check([...before, ...after])?.comparison?.repeated?.after).toEqual({
      correct: 5,
      total: 5,
    });
    expect(check([...before, ...after])?.comparison?.fresh?.after.total).toBe(
      0,
    );
    expect(
      check([
        ...before,
        ...after.map((a) => ({ ...a, fresh: true, correct: false })),
      ])?.comparison?.fresh?.after,
    ).toEqual({ correct: 0, total: 5 });
    expect(
      availableMentorAction(
        { ...offer, state: "offered", validUntil: date(10) },
        { errors: [], revisions: [], settings: {}, now: start },
      ),
    ).toBeNull();
  });
});

describe("persistência do aparelho", () => {
  it.each(["questionReviewState", "questionErrors", "users"])(
    "falha em %s desfaz a transação, reenvio duplo converge e edição pode ser desfeita",
    async (table) => {
      const db = await import("../client/src/lib/localDb");
      await db.localAuthMe();
      const input = {
        attemptId: "base-simulado-" + table,
        topicId: null,
        questionId: "base:" + table,
        answered: true,
        correct: false,
        answeredAt: date(0),
        source: "base" as const,
        bankDisciplina: "TI",
        bankAnswer: {
          statement: "Enunciado " + table,
          alternatives: [],
          correctAnswer: "B",
        },
      };
      const original = IDBObjectStore.prototype.put;
      const spy = vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementation(function (this: IDBObjectStore, value, key) {
          if (this.name === table)
            throw new DOMException("Teste de falha", "QuotaExceededError");
          return original.call(this, value, key);
        });
      try {
        await expect(db.localRecordQuestionAttempt(input)).rejects.toThrow();
      } finally {
        spy.mockRestore();
      }
      const history = () => db.localQuestionHistory(input);
      expect(await history()).toMatchObject({
        attempts: [],
        review: null,
        error: null,
      });
      for (let i = 0; i < 3; i++) await db.localRecordQuestionAttempt(input);
      expect(await history()).toMatchObject({
        totals: { attempts: 1 },
        review: { appliedAttemptIds: [input.attemptId] },
        error: { attemptIds: [input.attemptId] },
      });
      const edit = { id: input.attemptId, topicId: null, correct: true };
      await db.localEditQuestionAttempt(edit);
      expect(await history()).toMatchObject({
        error: null,
        review: { lastResult: "correct" },
      });
      await db.localEditQuestionAttempt({ ...edit, undo: true });
      expect(await history()).toMatchObject({
        totals: { errors: 1 },
        review: { lastResult: "wrong" },
        error: { questionId: input.questionId },
      });
    },
  );
});
