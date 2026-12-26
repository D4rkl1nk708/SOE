/** @vitest-environment node */
/**
 * Frente D da integração do banco de questões: estado do usuário
 * (favoritos/revisão SM-2/cadernos), correções de histórico (teto de
 * tentativas, contador por fonte, source="base" sobrevivendo ao merge)
 * e Sonnet fora de qualquer caminho. Fixtures sintéticas.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { smartMergeDatabases } from "../shared/merge";
import {
  DATABASE_ARRAY_COLLECTIONS,
  MAX_QUESTION_ATTEMPTS,
} from "../shared/databaseCollections";
import {
  applyBrowserAbsolute,
  applyManualTotal,
  applyPerformanceDelta,
} from "../shared/questionPerformance";
import {
  isQuestionReviewDue,
  nextQuestionReviewFields,
} from "../shared/questionReview";
import { recoverAttemptsFromStudyEvents } from "../shared/attemptRecovery";
import { CLAUDE_CHEAP_MODEL } from "../server/aiProviders";
import * as storage from "../server/jsonStorage";
import { studyRouter } from "../server/studyRouter";

const ISO = "2026-01-01T00:00:00.000Z";
const QID = "base:fgv-2024-sintetico-q1";

function syntheticDb(overrides: Record<string, any> = {}): any {
  return {
    users: [
      {
        id: 1,
        openId: "aluno-sintetico",
        name: "Aluno Sintético",
        email: "sintetico@example.invalid",
        loginMethod: "local",
        role: "admin",
        settings: { theme: "light", exams: [] },
        createdAt: ISO,
        updatedAt: ISO,
        lastSignedIn: ISO,
      },
    ],
    disciplines: [
      {
        id: 1,
        userId: 1,
        name: "Disciplina Sintética",
        color: "#111111",
        weight: 1,
        order: 1,
        studyTimeSeconds: 0,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    topics: [
      {
        id: 10,
        userId: 1,
        disciplineId: 1,
        name: "Tópico Sintético",
        order: 1,
        studyDate: ISO,
        notes: null,
        studyTimeSeconds: 0,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    revisions: [],
    mockExams: [],
    notes: [],
    flashcards: [],
    questionErrors: [],
    essays: [],
    browserSnapshots: [],
    questionAttempts: [],
    questionBookmarks: [],
    questionReviewState: [],
    questionSets: [],
    cadernosBrowser: {},
    counters: {},
    ...overrides,
  };
}

describe("contador por fonte (plano §2.3)", () => {
  it("importação absoluta do Browser não engole incrementos da base", () => {
    // Browser 100 (80/20), base +10 (7/3) => total 110.
    let perf: any = applyBrowserAbsolute(undefined, 80, 20, ISO);
    for (let i = 0; i < 7; i++)
      perf = { ...perf, ...applyPerformanceDelta(perf, "base", 1, 0) };
    for (let i = 0; i < 3; i++)
      perf = { ...perf, ...applyPerformanceDelta(perf, "base", 0, 1) };
    expect(perf.questionsResolved).toBe(110);
    expect(perf.correctCount).toBe(87);

    // Caderno importado depois com absoluto 105 (84/21): o desenho antigo
    // fazia max(110, 105) e perdia 5; por fonte o total é 105 + 10 = 115.
    const after = applyBrowserAbsolute(perf, 84, 21, ISO);
    expect(after.bySource.browser).toEqual({
      correct: 84,
      error: 21,
      resolved: 105,
    });
    expect(after.bySource.base).toEqual({
      correct: 7,
      error: 3,
      resolved: 10,
    });
    expect(after.questionsResolved).toBe(115);
    expect(after.correctCount).toBe(91);
    expect(after.browserAbsolute).toMatchObject({
      correctCount: 84,
      errorCount: 21,
    });
  });

  it("legado sem bySource semeia no balde browser sem dobrar", () => {
    const legacy = { correctCount: 80, errorCount: 20, questionsResolved: 100 };
    const after = applyBrowserAbsolute(legacy, 84, 21, ISO);
    expect(after.questionsResolved).toBe(105);
    const withBase = applyPerformanceDelta(legacy, "base", 1, 0);
    expect(withBase.questionsResolved).toBe(101);
    expect(withBase.bySource.browser?.resolved).toBe(100);
    expect(withBase.bySource.base?.resolved).toBe(1);
  });

  it("edição manual do total preserva o balde da base", () => {
    const perf: any = {
      ...applyPerformanceDelta(
        applyBrowserAbsolute(undefined, 80, 20, ISO),
        "base",
        7,
        3,
      ),
    };
    const edited = applyManualTotal(perf, 90, 25);
    expect(edited.questionsResolved).toBe(115);
    expect(edited.bySource.base?.resolved).toBe(10);
    expect(edited.bySource.manual).toEqual({
      correct: 3,
      error: 2,
      resolved: 5,
    });

    // Manual pós-importação é extra conhecido: próximo absoluto soma
    // por cima dele (84 browser + 7 base + 3 manual), não o absorve.
    const reimported = applyBrowserAbsolute(edited, 84, 21, ISO);
    expect(reimported.correctCount).toBe(94);
    expect(reimported.errorCount).toBe(26);
    expect(reimported.bySource.manual?.resolved).toBe(5);
  });

  it("total manual antes da primeira importação não dobra com o absoluto", () => {
    // Regressão localOffline: total declarado 2/1, caderno absoluto
    // 10/3 => total 10/3, não 12/4 (absoluto somando sobre a base).
    const declared = applyManualTotal(undefined, 2, 1);
    expect(declared.bySource.browser).toEqual({
      correct: 2,
      error: 1,
      resolved: 3,
    });
    expect(declared.bySource.manual).toBeUndefined();
    const imported = applyBrowserAbsolute(declared, 10, 3, ISO);
    expect(imported.correctCount).toBe(10);
    expect(imported.errorCount).toBe(3);
    expect(imported.questionsResolved).toBe(13);
  });

  it("primeiro absoluto reconcilia resíduo manual prévio sem engolir a base", () => {
    // Forma gravada antes da regra: manual 2/1 + base 7/3, sem
    // browserAbsolute. O absoluto 84/21 absorve o manual (histórico não
    // atribuído) mas a base continua somando: 91/24, não 93/25 nem 84/21.
    const stored: any = {
      correctCount: 9,
      errorCount: 4,
      questionsResolved: 13,
      bySource: {
        manual: { correct: 2, error: 1, resolved: 3 },
        base: { correct: 7, error: 3, resolved: 10 },
      },
    };
    const imported = applyBrowserAbsolute(stored, 84, 21, ISO);
    expect(imported.correctCount).toBe(91);
    expect(imported.errorCount).toBe(24);
    expect(imported.bySource.manual).toBeUndefined();
    expect(imported.bySource.base?.resolved).toBe(10);
    expect(imported.bySource.browser?.resolved).toBe(105);
  });
});

describe("SM-2 por questão", () => {
  it("acerto progride 1d -> 6d -> intervalo×ease; erro zera", () => {
    const first = nextQuestionReviewFields(null, { correct: true }, ISO);
    expect(first).toMatchObject({ intervalDays: 1, repetitions: 1 });
    expect(first.dueAt).toBe("2026-01-02T00:00:00.000Z");

    const second = nextQuestionReviewFields(first, { correct: true }, ISO);
    expect(second).toMatchObject({ intervalDays: 6, repetitions: 2 });

    const third = nextQuestionReviewFields(second, { correct: true }, ISO);
    expect(third.intervalDays).toBe(15); // round(6 × 2.5)
    expect(third.repetitions).toBe(3);

    const failed = nextQuestionReviewFields(third, { correct: false }, ISO);
    expect(failed).toMatchObject({
      intervalDays: 1,
      repetitions: 0,
      lastResult: "wrong",
    });
    expect(failed.easeFactor).toBeLessThan(third.easeFactor);
    expect(failed.easeFactor).toBeGreaterThanOrEqual(1.3);
  });

  it("vencimento aceita ISO e dia legado", () => {
    expect(isQuestionReviewDue({ dueAt: ISO }, ISO)).toBe(true);
    expect(
      isQuestionReviewDue({ dueAt: "2026-01-02T00:00:00.000Z" }, ISO),
    ).toBe(false);
    const noon = new Date(2026, 0, 1, 12).toISOString();
    expect(isQuestionReviewDue({ dueAt: "2026-01-01" }, noon)).toBe(true);
    expect(isQuestionReviewDue({ dueAt: "2026-01-02" }, noon)).toBe(false);
  });
});

describe("merge com source=base e coleções novas", () => {
  it("tentativa/erro/favorito/revisão/caderno sobrevivem sem remapear qid", () => {
    const attempt = {
      id: "att-base-1",
      userId: 1,
      topicId: 10,
      disciplineId: 1,
      questionId: QID,
      answered: true,
      correct: false,
      confidence: "acho",
      confidencePhase: "before_result",
      source: "base",
      bankRef: { bankVersion: "1.5.5", contentHash: "hash-sintetico" },
      statementSignature: "sig-sintetica",
      chosenAnswer: "B",
      createdAt: ISO,
    };
    const a = syntheticDb({
      questionAttempts: [attempt],
      questionErrors: [
        {
          id: 5,
          userId: 1,
          topicId: 10,
          disciplineId: 1,
          questionId: QID,
          statement: "Enunciado sintético",
          alternatives: [
            { letter: "A", text: "um" },
            { letter: "B", text: "dois" },
          ],
          userAnswer: "B",
          correctAnswer: "A",
          source: "base",
          bankRef: { bankVersion: "1.5.5", contentHash: "hash-sintetico" },
          supportText: "Texto de apoio sintético",
          imageName: "sintetica.png",
          createdAt: ISO,
        },
      ],
      questionBookmarks: [
        {
          id: QID,
          userId: 1,
          questionId: QID,
          snippet: "trecho",
          banca: "FGV",
          ano: 2024,
          disciplina: "Disciplina Sintética",
          assunto: "Tópico Sintético",
          createdAt: ISO,
        },
      ],
      questionReviewState: [
        {
          id: QID,
          userId: 1,
          questionId: QID,
          easeFactor: 2.5,
          intervalDays: 1,
          repetitions: 1,
          dueAt: "2026-01-02T00:00:00.000Z",
          lastResult: "correct",
          updatedAt: ISO,
        },
      ],
      questionSets: [
        {
          id: 3,
          userId: 1,
          name: "Caderno A",
          questionIds: [QID],
          createdAt: ISO,
          updatedAt: ISO,
        },
      ],
    });
    const b = syntheticDb({
      questionReviewState: [
        {
          id: QID,
          userId: 1,
          questionId: QID,
          easeFactor: 2.5,
          intervalDays: 6,
          repetitions: 2,
          dueAt: "2026-01-08T00:00:00.000Z",
          lastResult: "correct",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      questionSets: [
        {
          // Mesmo id numérico, caderno distinto: remapeia, não sobrescreve.
          id: 3,
          userId: 1,
          name: "Caderno B",
          questionIds: ["base:outra-q2"],
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
    });

    const merged: any = smartMergeDatabases(a, b, 1);

    expect(merged.questionAttempts).toHaveLength(1);
    expect(merged.questionAttempts[0]).toMatchObject({
      source: "base",
      questionId: QID,
      bankRef: { bankVersion: "1.5.5", contentHash: "hash-sintetico" },
      statementSignature: "sig-sintetica",
      chosenAnswer: "B",
    });
    expect(merged.questionErrors).toHaveLength(1);
    expect(merged.questionErrors[0]).toMatchObject({
      source: "base",
      supportText: "Texto de apoio sintético",
      imageName: "sintetica.png",
    });
    expect(merged.questionBookmarks).toHaveLength(1);
    expect(merged.questionBookmarks[0].id).toBe(QID);
    // Revisão: mais recente vence, id continua o qid.
    expect(merged.questionReviewState).toHaveLength(1);
    expect(merged.questionReviewState[0]).toMatchObject({
      id: QID,
      intervalDays: 6,
      repetitions: 2,
    });
    expect(merged.questionSets).toHaveLength(2);
    expect(new Set(merged.questionSets.map((set: any) => set.id)).size).toBe(2);
    for (const collection of [
      "questionBookmarks",
      "questionReviewState",
      "questionSets",
    ]) {
      expect(DATABASE_ARRAY_COLLECTIONS).toContain(collection);
      expect(Array.isArray(merged[collection])).toBe(true);
    }
  });

  it("merge de tópico com baldes soma fontes sem engolir a base", () => {
    const perfA = {
      ...applyPerformanceDelta(
        applyBrowserAbsolute(undefined, 80, 20, ISO),
        "base",
        7,
        3,
      ),
      lastImportedAt: ISO,
    };
    const perfB = {
      ...applyBrowserAbsolute(undefined, 84, 21, "2026-01-02T00:00:00.000Z"),
      lastImportedAt: "2026-01-02T00:00:00.000Z",
    };
    const a = syntheticDb();
    a.topics[0].performance = perfA;
    const b = syntheticDb();
    b.topics[0].performance = perfB;
    const merged: any = smartMergeDatabases(a, b, 1);
    expect(merged.topics[0].performance.questionsResolved).toBe(115);
    expect(merged.topics[0].performance.bySource.base.resolved).toBe(10);
    expect(merged.topics[0].performance.bySource.browser.resolved).toBe(105);
  });

  it("teto de tentativas é alto e merge não evicta acima de 3000", () => {
    expect(MAX_QUESTION_ATTEMPTS).toBeGreaterThanOrEqual(100_000);
    const attempts = Array.from({ length: 3500 }, (_, i) => ({
      id: `att-${i}`,
      userId: 1,
      topicId: 10,
      answered: true,
      correct: i % 2 === 0,
      confidence: null,
      confidencePhase: null,
      source: "base",
      questionId: `base:q-${i}`,
      createdAt: new Date(Date.parse(ISO) + i * 1000).toISOString(),
    }));
    const merged: any = smartMergeDatabases(
      syntheticDb({ questionAttempts: attempts }),
      syntheticDb(),
      1,
    );
    expect(merged.questionAttempts).toHaveLength(3500);
    expect(merged.users[0].settings.questionAttempts).toHaveLength(0);
  });

  it("recuperação de studyEvents preserva source=base", () => {
    const recovered = recoverAttemptsFromStudyEvents({
      events: [
        {
          id: "att-base-recuperada",
          type: "answer",
          occurredAt: ISO,
          topicId: 10,
          correct: true,
          answered: true,
          source: "base",
          detail: "FGV · confiança acho",
        },
      ],
      existingIds: new Set(),
      userId: 1,
    });
    expect(recovered).toHaveLength(1);
    expect(recovered[0].source).toBe("base");
  });
});

describe("Sonnet fora (D8)", () => {
  it("provedor claude mapeia para modelo barato", () => {
    expect(CLAUDE_CHEAP_MODEL).toContain("haiku");
    expect(CLAUDE_CHEAP_MODEL.toLowerCase()).not.toContain("sonnet");
  });

  it("nenhum modelo caro em código de runtime nem default claude no mentor", () => {
    const roots = ["shared", "server", "client/src"];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, "utf8");
          // Nome de modelo caro (comentário histórico citando o veto não conta).
          if (
            /claude-[\w.-]*(sonnet|opus)|\b(sonnet|opus)-[0-9]|gpt-4o(?!-mini)/i.test(
              text,
            )
          )
            offenders.push(full);
        }
      }
    };
    for (const root of roots) walk(path.join(process.cwd(), root));
    expect(offenders).toEqual([]);

    const mentor = fs.readFileSync(
      path.join(process.cwd(), "server/mentorRouter.ts"),
      "utf8",
    );
    expect(mentor).not.toContain('.default("claude")');
  });
});

describe("storage do servidor (sintético)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-qbank-user-state-"));
    storage.setDataDir(dir);
    storage.resetCache();
    storage.writeDatabase(syntheticDb() as any);
  });
  afterEach(() => {
    storage.closeDatabase();
    storage.resetCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("recordAttempt base incrementa só o balde base; importação não engole", async () => {
    await storage.setTopicPerformance(10, 1, {
      correctCount: 80,
      errorCount: 20,
      absoluteSource: "browser",
    });
    await storage.recordQuestionAttempt(1, {
      topicId: 10,
      disciplineId: 1,
      questionId: QID,
      answered: true,
      correct: true,
      confidence: "acho",
      confidencePhase: "before_result",
      source: "base",
      bankRef: { bankVersion: "1.5.5", contentHash: "hash-sintetico" },
      statementSignature: "sig-sintetica",
      chosenAnswer: "A",
    } as any);
    let topic = (await storage.getTopicsByUser(1)).find((t) => t.id === 10);
    expect(topic?.performance?.questionsResolved).toBe(101);
    expect(topic?.performance?.bySource?.base?.resolved).toBe(1);
    expect(topic?.performance?.bySource?.browser?.resolved).toBe(100);

    await storage.setTopicPerformance(10, 1, {
      correctCount: 84,
      errorCount: 21,
      absoluteSource: "browser",
    });
    topic = (await storage.getTopicsByUser(1)).find((t) => t.id === 10);
    expect(topic?.performance?.questionsResolved).toBe(106);
    expect(topic?.performance?.bySource?.base?.resolved).toBe(1);
  });

  it("favorito/revisão/caderno/histórico e erro da base sem duplicar", async () => {
    const toggled = await storage.toggleQuestionBookmark(1, {
      questionId: QID,
      snippet: "trecho",
      banca: "FGV",
      ano: 2024,
      disciplina: "Disciplina Sintética",
      assunto: "Tópico Sintético",
    });
    expect(toggled.bookmarked).toBe(true);
    expect(await storage.listQuestionBookmarks(1)).toHaveLength(1);

    const review = await storage.upsertQuestionReview(1, {
      questionId: QID,
      correct: true,
    });
    expect(review).toMatchObject({ id: QID, intervalDays: 1, repetitions: 1 });
    expect(
      await storage.listQuestionReviewDue(1, {
        nowIso: "2999-01-01T00:00:00.000Z",
      }),
    ).toHaveLength(1);

    const set = await storage.saveQuestionSet(1, {
      name: "Caderno sintético",
      questionIds: [QID, QID],
      filterJson: JSON.stringify({ banca: ["FGV"] }),
    });
    expect(set.questionIds).toEqual([QID]);
    expect(await storage.listQuestionSets(1)).toHaveLength(1);

    const errorInput = {
      userId: 1,
      topicId: 10,
      disciplineId: 1,
      questionId: QID,
      banca: "FGV",
      year: 2024,
      statement: "Enunciado sintético",
      alternatives: [
        { letter: "A", text: "um" },
        { letter: "B", text: "dois" },
      ],
      userAnswer: "B",
      correctAnswer: "A",
      source: "base" as const,
      bankRef: { bankVersion: "1.5.5", contentHash: "hash-sintetico" },
      supportText: "Texto de apoio sintético",
      imageName: "sintetica.png",
      statementSignature: "sig-sintetica",
    };
    const first = await storage.saveQuestionError(errorInput as any);
    const second = await storage.saveQuestionError({
      ...errorInput,
      statement: "Enunciado sintético corrigido",
    } as any);
    expect(second.id).toBe(first.id);
    expect(second.statement).toBe("Enunciado sintético corrigido");
    expect(second.source).toBe("base");
    expect(second.supportText).toBe("Texto de apoio sintético");
    const { items } = await storage.getQuestionErrorsByUser(1, {});
    expect(items).toHaveLength(1);

    await storage.recordQuestionAttempt(1, {
      topicId: 10,
      disciplineId: 1,
      questionId: QID,
      answered: true,
      correct: false,
      confidence: null,
      confidencePhase: null,
      source: "base",
      chosenAnswer: "B",
    } as any);
    const history = await storage.questionHistory(1, QID);
    expect(history.attempts).toHaveLength(1);
    expect(history.error?.id).toBe(first.id);
    expect(history.bookmark?.id).toBe(QID);
    expect(history.review?.id).toBe(QID);
    expect(history.totals).toMatchObject({
      attempts: 1,
      correct: 0,
      errors: 1,
    });

    const exported = JSON.parse(await storage.exportDatabaseForUser(1));
    expect(exported.questionBookmarks).toHaveLength(1);
    expect(exported.questionReviewState).toHaveLength(1);
    expect(exported.questionSets).toHaveLength(1);

    expect((await storage.deleteQuestionSet(1, set.id)).success).toBe(true);
    const untoggled = await storage.toggleQuestionBookmark(1, {
      questionId: QID,
    });
    expect(untoggled.bookmarked).toBe(false);
    expect(await storage.listQuestionBookmarks(1)).toHaveLength(0);
  });

  it("separa dois alunos que respondem à mesma questão, inclusive no backup", async () => {
    const data = syntheticDb();
    data.users.push({
      ...data.users[0],
      id: 2,
      openId: "aluno-2",
      settings: {},
    });
    data.questionAttempts.push({
      id: "sem-dono",
      topicId: null,
      questionId: QID,
      source: "base",
      answered: true,
      correct: true,
      createdAt: ISO,
    });
    storage.writeDatabase(data);
    storage.resetCache();
    const alice = studyRouter.createCaller({ user: { id: 1 } } as any);
    const bob = studyRouter.createCaller({ user: { id: 2 } } as any);
    const input = {
      topicId: null,
      questionId: QID,
      answered: true,
      confidence: null,
      source: "base" as const,
      correct: true,
      bankDisciplina: "TI",
      chosenAnswer: "A",
    };
    await alice.recordAttempt(input);
    await alice.toggleQuestionBookmark({ questionId: QID });
    await alice.upsertQuestionReview({ questionId: QID, correct: true });
    await alice.saveQuestionSet({ name: "Treino A", questionIds: [QID] });
    expect(await bob.listBaseAttempts()).toEqual([]);
    expect(await bob.listQuestionBookmarks()).toEqual([]);
    expect(await bob.listQuestionSets()).toEqual([]);
    expect((await bob.questionHistory({ questionId: QID })).review).toBeNull();
    await bob.recordAttempt({ ...input, chosenAnswer: "B" });
    expect((await alice.listBaseAttempts()).map((a) => a.chosenAnswer)).toEqual(
      ["A"],
    );
    expect(
      (await bob.questionHistory({ questionId: QID })).attempts.map(
        (a) => a.chosenAnswer,
      ),
    ).toEqual(["B"]);
    const backup = JSON.parse(await storage.exportDatabaseForUser(2));
    expect(backup.questionAttempts.map((a: any) => a.userId)).toEqual([2]);
    expect(backup.questionBookmarks).toEqual([]);
    expect(backup.questionReviewState).toEqual([]);
    expect(backup.questionSets).toEqual([]);
  });

  it("registra respostas sem tópico, sem duplicar reenvios nem contar pré-testes", async () => {
    const caller = studyRouter.createCaller({ user: { id: 1 } } as any);
    const input = {
      topicId: null,
      source: "base" as const,
      answered: true,
      correct: true,
      confidence: null,
      questionId: QID,
      bankDisciplina: "TI",
      bankAssunto: "redes",
      attemptId: "base-attempt-001",
      bankSessionId: "session1",
      answeredAt: ISO,
    };
    await caller.recordAttempt(input);
    await caller.recordAttempt(input);
    await caller.recordAttempt({
      ...input,
      attemptId: "base-attempt-002",
      topicId: 10,
      correct: false,
    });
    await caller.recordAttempt({
      ...input,
      attemptId: "base-attempt-003",
      context: "pretest",
    });
    const { getDashboardStats } = await import("../server/analyticsService");
    const stats = await getDashboardStats(1);
    expect(stats.bankOutsideTopics).toEqual({
      questionsResolved: 1,
      correctCount: 1,
    });
    expect(stats.disciplineStats[0].performance?.questionsResolved).toBe(1);
    const sessions = await caller.recentSessions({ limit: 20 });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      questions: 2,
      correct: 1,
      accuracy: 0.5,
      topicName: "Base SOE · Treino · TI",
    });
    expect(await caller.recentSessions({ since: "2026-02-01" })).toHaveLength(
      0,
    );
  });

  it("listBaseAttempts filtra source=base e usuário, cronológico, com limite", async () => {
    const base = {
      topicId: 10,
      disciplineId: 1,
      answered: true,
      confidence: null,
      confidencePhase: null,
      source: "base",
      banca: "FGV",
    };
    storage.writeDatabase(
      syntheticDb({
        questionAttempts: [
          {
            ...base,
            id: "att-base-2",
            userId: 1,
            questionId: "base:fgv-2024-sintetico-q2",
            correct: false,
            chosenAnswer: "B",
            createdAt: "2026-01-02T00:00:00.000Z",
          },
          {
            ...base,
            id: "att-browser",
            userId: 1,
            questionId: QID,
            correct: true,
            source: "browser",
            createdAt: ISO,
          },
          {
            ...base,
            id: "att-base-outro-usuario",
            userId: 2,
            questionId: QID,
            correct: true,
            chosenAnswer: "A",
            createdAt: ISO,
          },
          {
            ...base,
            id: "att-base-1",
            userId: 1,
            questionId: QID,
            correct: true,
            chosenAnswer: "A",
            createdAt: ISO,
          },
          {
            ...base,
            id: "att-base-sem-qid",
            userId: 1,
            correct: true,
            createdAt: ISO,
          },
        ],
      }) as any,
    );
    storage.resetCache();

    const caller = studyRouter.createCaller({ user: { id: 1 } } as any);
    const rows = await caller.listBaseAttempts({ source: "base" });
    expect(rows.map((row) => row.id)).toEqual(["att-base-1", "att-base-2"]);
    expect(rows[0]).toMatchObject({
      questionId: QID,
      source: "base",
      correct: true,
      chosenAnswer: "A",
      createdAt: ISO,
      answeredAt: ISO,
      banca: "FGV",
      disciplina: "Disciplina Sintética",
    });
    expect(rows[1]).toMatchObject({ correct: false, chosenAnswer: "B" });

    // Limite corta mantendo as mais recentes.
    const limited = await caller.listBaseAttempts({ limit: 1 });
    expect(limited.map((row) => row.id)).toEqual(["att-base-2"]);

    // Outro usuário só vê as próprias.
    const other = studyRouter.createCaller({ user: { id: 2 } } as any);
    const otherRows = await other.listBaseAttempts();
    expect(otherRows.map((row) => row.id)).toEqual(["att-base-outro-usuario"]);
  });
});

describe("listBaseAttempts no aparelho (paridade Android)", () => {
  it("localListBaseAttempts filtra source=base e resolve disciplina", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await Promise.all(Array.from({ length: 5 }, () => localDb.localAuthMe()));
    const discipline = await localDb.localDisciplineCreate({
      name: "Disciplina Sintética",
      color: "#111111",
      weight: 1,
    });
    const topic = await localDb.localTopicCreate({
      name: "Tópico Sintético",
      disciplineId: discipline.id,
    });
    await localDb.localRecordQuestionAttempt({
      topicId: topic.id,
      questionId: QID,
      banca: "FGV",
      answered: true,
      correct: true,
      confidence: null,
      source: "base",
      bankSessionId: "guided-local-a",
      chosenAnswer: "A",
    });
    await localDb.localRecordQuestionAttempt({
      topicId: topic.id,
      questionId: QID,
      answered: true,
      correct: false,
      confidence: null,
      source: "browser",
      chosenAnswer: "B",
    });

    const rows = await localDb.localListBaseAttempts({ source: "base" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      questionId: QID,
      source: "base",
      correct: true,
      chosenAnswer: "A",
      banca: "FGV",
      disciplina: "Disciplina Sintética",
    });
    expect(
      await localDb.localListBaseAttempts({ bankSessionId: "guided-local-a" }),
    ).toHaveLength(1);
    expect(
      await localDb.localListBaseAttempts({ bankSessionId: "guided-local-b" }),
    ).toHaveLength(0);
    const since = new Date(Date.now() - 60000).toISOString();
    expect(
      (await localDb.localBrowserLiveActivity({ since })).attempts.map(
        (a) => a.source,
      ),
    ).toEqual(["browser"]);
    expect((await localDb.localBrowserUndoLastAnswer({ since })).ok).toBe(true);
    expect((await localDb.localBrowserUndoLastAnswer({ since })).ok).toBe(
      false,
    );
    expect(rows[0].answeredAt).toBe(rows[0].createdAt);
    expect(await localDb.localListBaseAttempts({ limit: 1 })).toHaveLength(1);
  });
  it("preserva a resposta junto de uma preferência concorrente no Android", async () => {
    const db = await import("../client/src/lib/localDb");
    await db.localAuthMe();
    const input = {
      topicId: null,
      source: "base" as const,
      bankDisciplina: "Inglês",
      answered: true,
      correct: true,
      attemptId: "base-offline-test1",
      bankSessionId: "session-local",
      questionId: "base:offline-test",
    };
    await Promise.all([
      db.localUpdateSettings({ theme: "dark" }),
      db.localRecordQuestionAttempt(input),
    ]);
    expect((await db.localQuestionHistory(input)).totals.answered).toBe(1);
    await db.localRecordQuestionAttempt(input);
    expect((await db.localDashboardGetStats()).bankOutsideTopics).toEqual({
      questionsResolved: 1,
      correctCount: 1,
    });
    expect(await db.localStudyRecentSessions()).toContainEqual(
      expect.objectContaining({
        topicName: "Base SOE · Treino · Inglês",
        questions: 1,
        correct: 1,
      }),
    );
  });
  it("restaura as respostas do backup no perfil de origem mesmo com a ordem invertida", async () => {
    const db = await import("../client/src/lib/localDb");
    const data = syntheticDb();
    data.users.unshift({
      ...data.users[0],
      id: 2,
      openId: "aluno-2",
      settings: {},
    });
    data.questionAttempts = [1, 2].map((userId) => ({
      id: "id-" + userId,
      userId,
      source: "base",
      questionId: QID,
      answered: true,
      correct: userId === 1,
      createdAt: ISO,
      topicId: null,
    }));
    await db.localImportImportBackup({
      json: JSON.stringify(data),
      forceOverwrite: true,
    });
    expect((await db.localListBaseAttempts()).map((a) => a.id)).toEqual([
      "id-1",
    ]);
    expect(
      (await db.localQuestionHistory({ questionId: QID })).totals,
    ).toMatchObject({ attempts: 1, correct: 1 });
    const backup = JSON.parse(await db.localImportExportBackup());
    expect(backup.users.map((u: any) => u.id)).toEqual([1]);
    expect(backup.questionAttempts.map((a: any) => a.id)).toEqual(["id-1"]);
  });
});
