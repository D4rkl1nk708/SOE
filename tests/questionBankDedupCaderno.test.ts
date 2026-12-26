/** @vitest-environment node */
/**
 * Completude dedup/caderno da base de questões (A2/A8/A3 parcial):
 * - tentativa/erro da base grava statementSignature normalizada
 *   (inteira+prefixo de statementSignatures), não o hashTexto da coleta;
 * - caderno deduplica também por assinatura entre fontes (base × Browser);
 * - "só inéditas" exclui respondida via Browser quando a assinatura casa;
 * - erro da base entra no caderno mesmo sem tópico mapeado (fallback
 *   disciplina/assunto da base) e sobrevive ao merge;
 * - gabaritoHash no bankRef + detecção de gabarito corrigido.
 * Fixtures sintéticas.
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
import {
  parseStatementSignatures,
  recordStatementSignatures,
  statementSignatureOf,
  statementSignatures,
} from "../shared/officialExamImport";
import {
  drawQuestions,
  filterQuestions,
  gabaritoChangedSince,
  gabaritoHashOf,
  makeBankRef,
  type BankQuestion,
} from "../shared/questionBank";
import { sameQuestionError } from "../shared/errorNotebook";
import { smartMergeDatabases } from "../shared/merge";
import * as storage from "../server/jsonStorage";
import { getDataHealth } from "../server/studyIntelligence";
import { handleBrowserAnswer } from "../server/browserCaptureService";
import { reconcileMentorProgress } from "../shared/mentorEpisode";
import { buildMentorStudentModel } from "../shared/mentorModel";
import type { MentorOpportunityRecord } from "../shared/types";

const ISO = "2026-01-01T00:00:00.000Z";
const ENUNCIADO =
  "Acerca dos atos administrativos, julgue o item a seguir considerando a " +
  "doutrina majoritária e a jurisprudência consolidada dos tribunais " +
  "superiores sobre o tema em questão nesta prova sintética de teste.";

function bankQuestion(overrides: Partial<BankQuestion> = {}): BankQuestion {
  return {
    id: "cebraspe-2024-sintetico-q1",
    banca: "cebraspe",
    ano: 2024,
    orgao: "Órgão Sintético",
    cargo: "Analista Sintético",
    concurso: "Concurso Sintético",
    numeroNaProva: 1,
    disciplina: "Direito Administrativo",
    assunto: "Atos Administrativos",
    formato: "certo_errado",
    enunciado: ENUNCIADO,
    textoApoio: null,
    alternativas: [],
    gabarito: "Certo",
    imagem: null,
    atualidade: "ok",
    hashTexto: "a".repeat(64),
    ...overrides,
  };
}

describe("assinatura gravável (A2)", () => {
  it("statementSignatureOf une inteira+prefixo de statementSignatures", () => {
    const signature = statementSignatureOf(ENUNCIADO);
    expect(signature).toBe(statementSignatures(ENUNCIADO).join("|"));
    expect(parseStatementSignatures(signature)).toEqual(
      statementSignatures(ENUNCIADO),
    );
  });

  it("hashTexto legado da coleta não é assinatura e é descartado", () => {
    expect(parseStatementSignatures("a".repeat(64))).toEqual([]);
    expect(parseStatementSignatures("sig-sintetica")).toEqual([]);
    // Do registro legado, a assinatura deriva do enunciado.
    expect(
      recordStatementSignatures({
        statementSignature: "a".repeat(64),
        statement: ENUNCIADO,
      }),
    ).toEqual(statementSignatures(ENUNCIADO));
  });

  it("snippet truncado do Browser casa pelo prefixo, não pela inteira", () => {
    const snippet = ENUNCIADO.slice(0, 600);
    const fromSnippet = recordStatementSignatures({
      statementSnippet: snippet,
    });
    const fromFull = statementSignatures(ENUNCIADO + " ".repeat(0));
    // Enunciado curto: snippet = enunciado inteiro aqui; o caso real é
    // enunciado longo com snippet de 600 — prefixo igual, inteira não.
    const long = ENUNCIADO + " Complemento ".repeat(80);
    const longSnippet = recordStatementSignatures({
      statementSnippet: long.slice(0, 600),
    });
    const longFull = statementSignatures(long);
    expect(longSnippet).toContain(longFull[1]);
    expect(longSnippet).not.toContain(longFull[0]);
    expect(fromSnippet.length).toBeGreaterThan(0);
    expect(fromFull.length).toBe(2);
  });

  it("enunciado pendente (só cabeçalho) não gera assinatura do texto", () => {
    expect(
      recordStatementSignatures({
        statement: "#1234567 CEBRASPE (CESPE) 2024",
        statementPending: true,
      }),
    ).toEqual([]);
  });
});

describe("só inéditas entre fontes (A2)", () => {
  const answeredViaBrowser = statementSignatures(ENUNCIADO);

  it("nao_respondidas exclui a respondida via Browser pela assinatura", () => {
    const questions = [
      bankQuestion(),
      bankQuestion({
        id: "fgv-2024-sintetico-q2",
        enunciado:
          "Questão sintética completamente diferente sobre outro tema " +
          "qualquer para fins de teste do filtro de inéditas da base.",
      }),
    ];
    const fresh = filterQuestions(
      questions,
      { status: "nao_respondidas" },
      { answeredIds: [], answeredSignatures: answeredViaBrowser },
    );
    expect(fresh.map((q) => q.id)).toEqual(["fgv-2024-sintetico-q2"]);
    const answered = filterQuestions(
      questions,
      { status: "respondidas" },
      { answeredIds: [], answeredSignatures: answeredViaBrowser },
    );
    expect(answered.map((q) => q.id)).toEqual(["cebraspe-2024-sintetico-q1"]);
  });

  it("drawQuestions com excludeSignatures não sorteia a já respondida", () => {
    const drawn = drawQuestions([bankQuestion()], {}, 1, {
      seed: 42,
      excludeSignatures: answeredViaBrowser,
    });
    expect(drawn).toEqual([]);
    const drawnFresh = drawQuestions([bankQuestion()], {}, 1, { seed: 42 });
    expect(drawnFresh).toHaveLength(1);
  });
});

describe("gabaritoHash (A3 parcial)", () => {
  it("normaliza Certo/C e detecta correção posterior", () => {
    expect(gabaritoHashOf({ gabarito: "Certo" })).toBe(
      gabaritoHashOf({ gabarito: "C" }),
    );
    expect(gabaritoHashOf({ gabarito: "Errado" })).not.toBe(
      gabaritoHashOf({ gabarito: "Certo" }),
    );
    const stored = gabaritoHashOf({ gabarito: "Certo" });
    expect(gabaritoChangedSince(stored, { gabarito: "Certo" })).toBe(false);
    expect(gabaritoChangedSince(stored, { gabarito: "Errado" })).toBe(true);
    expect(gabaritoChangedSince(undefined, { gabarito: "Errado" })).toBe(false);
  });

  it("makeBankRef preenche gabaritoHash e omite bankRef parcial", () => {
    expect(makeBankRef("1.5.5", bankQuestion())).toEqual({
      bankVersion: "1.5.5",
      contentHash: "a".repeat(64),
      gabaritoHash: gabaritoHashOf({ gabarito: "Certo" }),
    });
    expect(makeBankRef(undefined, bankQuestion())).toBeUndefined();
    expect(
      makeBankRef("1.5.5", { hashTexto: "", gabarito: "Certo" }),
    ).toBeUndefined();
  });
});

describe("sameQuestionError (dedup entre fontes)", () => {
  it("mesmo enunciado com qids de fontes diferentes é a mesma questão", () => {
    expect(
      sameQuestionError(
        {
          questionId: "#1234567",
          statement: ENUNCIADO,
          banca: "CEBRASPE (CESPE)",
        },
        {
          questionId: "base:cebraspe-2024-sintetico-q1",
          statement: ENUNCIADO,
          banca: "cebraspe",
        },
      ),
    ).toBe(true);
  });

  it("só prefixo igual exige banca e gabarito compatíveis", () => {
    const withAlternatives =
      ENUNCIADO + " a) primeira alternativa b) segunda alternativa";
    expect(
      sameQuestionError(
        {
          questionId: "#1234567",
          statement: withAlternatives,
          banca: "CEBRASPE (CESPE)",
          correctAnswer: "C",
        },
        {
          questionId: "base:x",
          statement: ENUNCIADO,
          banca: "cebraspe",
          correctAnswer: "Certo",
        },
      ),
    ).toBe(true);
    expect(
      sameQuestionError(
        {
          questionId: "#1234567",
          statement: withAlternatives,
          banca: "FGV",
          correctAnswer: "C",
        },
        {
          questionId: "base:x",
          statement: ENUNCIADO,
          banca: "cebraspe",
          correctAnswer: "C",
        },
      ),
    ).toBe(false);
    expect(
      sameQuestionError(
        {
          questionId: "#1234567",
          statement: withAlternatives,
          banca: "cebraspe",
          correctAnswer: "E",
        },
        {
          questionId: "base:x",
          statement: ENUNCIADO,
          banca: "cebraspe",
          correctAnswer: "C",
        },
      ),
    ).toBe(false);
  });

  it("enunciados diferentes não fundem", () => {
    expect(
      sameQuestionError(
        { statement: ENUNCIADO },
        {
          statement:
            "Outro enunciado sintético sem relação alguma com o primeiro " +
            "para garantir que o dedup não funde questões distintas.",
        },
      ),
    ).toBe(false);
  });
});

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
        name: "Direito Administrativo",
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
        name: "Atos Administrativos",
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

describe("caderno no servidor (A8/A2)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-dedup-caderno-"));
    storage.setDataDir(dir);
    storage.resetCache();
    storage.writeDatabase(syntheticDb() as any);
  });
  afterEach(() => {
    storage.closeDatabase();
    storage.resetCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const material = {
    statement: ENUNCIADO,
    alternatives: [
      { letter: "C", text: "Certo" },
      { letter: "E", text: "Errado" },
    ],
    correctAnswer: "C",
  };
  const base = {
    id: "base-regressao-01",
    topicId: 10,
    disciplineId: 1,
    answered: true,
    correct: false,
    source: "base" as const,
    questionId: "base:teste",
    createdAt: ISO,
    bankDisciplina: "Direito Administrativo",
    bankAssunto: "Atos Administrativos",
    confidence: null,
    confidencePhase: null,
    chosenAnswer: "E",
  };

  it("grava uma vez, conserva o reteste e reconcilia correção antiga nos dois sentidos", async () => {
    await storage.recordQuestionAttempt(1, base, material);
    storage.closeDatabase();
    storage.resetCache();
    const old = structuredClone(storage.readDatabase());
    expect(old.questionErrors).toHaveLength(1);
    expect(old.questionReviewState?.[0].appliedAttemptIds).toEqual([base.id]);
    const id = old.questionErrors[0].id;
    await storage.setQuestionErrorCause(1, id, "conceito");
    await storage.setQuestionErrorReviewState(1, id, "superado");
    for (let i = 0; i < 2; i++)
      await storage.recordQuestionAttempt(1, base, material);
    expect(storage.readDatabase().questionErrors[0].reviewState).toBe(
      "superado",
    );
    expect(
      storage.readDatabase().topics[0].performance?.questionsResolved,
    ).toBe(1);
    const edit = { id: base.id, topicId: 10, correct: true };
    storage.editQuestionAttempt(1, edit);
    const corrected = structuredClone(storage.readDatabase());
    expect(corrected.questionErrors).toHaveLength(0);
    for (const pair of [
      [old, corrected],
      [corrected, old],
    ]) {
      const a = smartMergeDatabases(
        structuredClone(pair[0]),
        structuredClone(pair[1]),
        1,
      );
      const b = smartMergeDatabases(a, structuredClone(old), 1);
      expect(b.questionErrors).toHaveLength(0);
      expect(b.topics[0].performance).toMatchObject({
        questionsResolved: 1,
        correctCount: 1,
      });
      expect(b.questionReviewState[0].dueAt).toBe(
        corrected.questionReviewState?.[0].dueAt,
      );
    }
    storage.editQuestionAttempt(1, { ...edit, undo: true });
    expect(storage.readDatabase().questionErrors[0]).toMatchObject({
      cause: "conceito",
      reviewState: "superado",
    });
    for (const i of [2, 3]) {
      await storage.recordQuestionAttempt(
        1,
        {
          ...base,
          id: base.id + i,
          correct: i === 2,
          createdAt: "2026-02-0" + i + "T10:00:00.000Z",
        },
        material,
      );
    }
    storage.editQuestionAttempt(1, edit);
    const after = storage.readDatabase();
    expect(after.questionErrors).toHaveLength(1);
    expect(after.questionErrors[0].lastWrongAt).toBe(
      "2026-02-03T10:00:00.000Z",
    );
    expect(after.questionReviewState?.[0].appliedAttemptIds).toHaveLength(3);
    expect(after.topics[0].performance).toMatchObject({
      questionsResolved: 3,
      correctCount: 2,
    });
  });

  it("Ficha 0/0 é válida, tópico positivo ausente é diagnosticado e o outro perfil fica isolado", async () => {
    await storage.recordQuestionAttempt(
      1,
      { ...base, topicId: null, disciplineId: undefined },
      material,
    );
    expect((await getDataHealth(1)).orphanErrors).toBe(0);
    const db = storage.readDatabase();
    db.questionErrors[0].topicId = 999;
    storage.writeDatabase(db);
    expect((await getDataHealth(1)).orphanErrors).toBe(1);
    expect((await storage.getQuestionErrorsByUser(2, {})).total).toBe(0);
  });

  it("jornada de Direito: 18/30 no Browser, eco, correção, desfazer, treino inédito 9/10", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const day = Date.parse("2026-12-12T15:00:00.000Z");
      vi.setSystemTime(day);
      const db = syntheticDb();
      db.users.push({ ...db.users[0], id: 2, openId: "controle" });
      db.users[0].settings.exams = [
        { id: "x", name: "Outra", date: "2026-12-15" },
        {
          id: "a",
          name: "Alvo",
          date: "2027-01-01",
          editalRows: [{ incidencia: 50, topicIds: [10] }],
        },
      ];
      db.users[0].settings.activeExamId = "a";
      db.topics[0].name = "Administração Indireta";
      db.topics.push({
        ...db.topics[0],
        id: 11,
        name: "Orientação a Objetos",
        disciplineId: 2,
      });
      db.disciplines.push({ ...db.disciplines[0], id: 2, name: "TI" });
      db.users[0].settings.studySessionLog = [
        {
          startedAt: new Date(day - 1000).toISOString(),
          endedAt: new Date(day + 10000).toISOString(),
          topicId: 11,
          questions: 0,
          correct: 0,
        },
      ];
      storage.writeDatabase(db);
      for (let i = 0; i < 30; i++) {
        const captureId = "browser-1234567890-" + i;
        const input = {
          captureId,
          assunto: "Administração Indireta",
          disciplina: "Direito Administrativo",
          questionId: "q" + i,
          correctAdd: i < 18 ? 1 : 0,
          errorAdd: i >= 18 ? 1 : 0,
        };
        await handleBrowserAnswer(1, input);
        if (i === 29) await handleBrowserAnswer(1, input);
        if (i >= 18)
          await storage.saveQuestionError({
            userId: 1,
            topicId: 10,
            disciplineId: 1,
            source: "browser",
            questionId: "q" + i,
            statement: "Item sintético " + i,
            alternatives: [],
            cause: i < 26 ? "conceito" : "leitura",
            attemptIds: [captureId],
          });
      }
      const first = storage.readDatabase();
      expect(first.topics[0].performance).toMatchObject({
        questionsResolved: 30,
        correctCount: 18,
        accuracy: 60,
      });
      expect(first.questionErrors).toHaveLength(12);
      expect(
        first.questionErrors.filter((e) => e.cause === "conceito"),
      ).toHaveLength(8);
      const edit = { id: "browser-1234567890-29", correct: true, topicId: 10 };
      storage.editQuestionAttempt(1, edit);
      expect(storage.readDatabase().questionErrors).toHaveLength(11);
      storage.closeDatabase();
      storage.resetCache();
      vi.setSystemTime(day + 2000);
      storage.editQuestionAttempt(1, { ...edit, undo: true });
      const restored = storage.readDatabase();
      expect(restored.questionErrors).toHaveLength(12);
      expect(restored.users[0].settings.studySessionLog?.[0].questions).toBe(0);
      const model = buildMentorStudentModel({
        topics: restored.topics,
        disciplines: restored.disciplines,
        errors: restored.questionErrors,
        revisions: [],
        facts: [],
        now: day + 2000,
        settings: restored.users[0].settings,
      });
      expect(model.examName).toBe("Alvo");
      expect(model.topics[0]).toMatchObject({
        errorsLast30: 12,
        examWeight: 50,
      });
      const offer = {
        state: "accepted",
        reactionAt: new Date(day + 3000).toISOString(),
        topicId: 10,
        prepared: { type: "questoes", count: 10, questionErrorIds: [] },
      } as unknown as MentorOpportunityRecord;
      for (let i = 0; i < 10; i++) {
        const row = {
          ...base,
          id: "base-treino-000" + i,
          questionId: "base:treino-" + i,
          createdAt: new Date(day + 4000 + i).toISOString(),
          correct: i < 9,
        };
        await storage.recordQuestionAttempt(1, row, material);
        if (i === 9) await storage.recordQuestionAttempt(1, row, material);
      }
      const attempts = await storage.getAllQuestionAttempts(1);
      expect(attempts).toHaveLength(40);
      const result = reconcileMentorProgress(offer, [], attempts, day + 5000);
      expect(result?.comparison?.fresh).toEqual({
        before: { correct: 18, total: 30 },
        after: { correct: 9, total: 10 },
      });
      expect(await storage.getAllQuestionAttempts(2)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  const baseError = {
    userId: 1,
    topicId: 0,
    disciplineId: 0,
    questionId: "base:cebraspe-2024-sintetico-q1",
    banca: "cebraspe",
    year: 2024,
    statement: ENUNCIADO,
    alternatives: [
      { letter: "C", text: "Certo" },
      { letter: "E", text: "Errado" },
    ],
    userAnswer: "E",
    correctAnswer: "Certo",
    source: "base" as const,
    supportText: "Texto de apoio sintético",
    imageName: "imagens/sintetica.png",
    bankDisciplina: "Direito Administrativo",
    bankAssunto: "Atos Administrativos",
    bankRef: {
      bankVersion: "1.5.5",
      contentHash: "a".repeat(64),
      gabaritoHash: gabaritoHashOf({ gabarito: "Certo" }),
    },
    statementSignature: "a".repeat(64),
  };

  it("erro da base sem tópico mapeado entra no caderno com fallback", async () => {
    const saved = await storage.saveQuestionError(baseError as any);
    expect(saved.topicId).toBe(0);
    expect(saved.disciplineId).toBe(0);
    expect(saved.bankDisciplina).toBe("Direito Administrativo");
    expect(saved.bankAssunto).toBe("Atos Administrativos");
    expect(saved.source).toBe("base");
    expect(saved.supportText).toBe("Texto de apoio sintético");
    expect(saved.imageName).toBe("imagens/sintetica.png");
    // Gabarito C/E em letra e assinatura normalizada (não o hashTexto).
    expect(saved.correctAnswer).toBe("C");
    expect(saved.statementSignature).toBe(statementSignatureOf(ENUNCIADO));
    const { items } = await storage.getQuestionErrorsByUser(1, {});
    expect(items).toHaveLength(1);
  });

  it("mesma questão via Browser e via base não duplica; mapeamento é adotado", async () => {
    const browser = await storage.saveQuestionError({
      userId: 1,
      topicId: 10,
      disciplineId: 1,
      questionId: "#1234567",
      banca: "CEBRASPE (CESPE)",
      statement: ENUNCIADO,
      alternatives: [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ],
      userAnswer: "E",
      correctAnswer: "C",
      source: "browser",
    } as any);
    const base = await storage.saveQuestionError(baseError as any);
    expect(base.id).toBe(browser.id);
    expect(base.topicId).toBe(10);
    expect(base.disciplineId).toBe(1);
    expect(base.source).toBe("base");
    expect(base.bankDisciplina).toBe("Direito Administrativo");
    const { items } = await storage.getQuestionErrorsByUser(1, {});
    expect(items).toHaveLength(1);
  });

  it("tentativa do Browser grava assinatura do snippet e alimenta inéditas", async () => {
    const attempt = await storage.recordQuestionAttempt(1, {
      topicId: 10,
      disciplineId: 1,
      questionId: "#1234567",
      answered: true,
      correct: false,
      confidence: null,
      confidencePhase: null,
      source: "browser",
      statementSnippet: ENUNCIADO.slice(0, 600),
    } as any);
    expect(attempt.statementSignature).toBe(
      statementSignatureOf(ENUNCIADO.slice(0, 600)),
    );
    const { signatures } = await storage.listAnsweredSignatures(1);
    // A assinatura da questão da base casa com a respondida via Browser.
    const fresh = filterQuestions(
      [bankQuestion()],
      { status: "nao_respondidas" },
      { answeredIds: [], answeredSignatures: signatures },
    );
    expect(fresh).toEqual([]);
  });
});

describe("merge entre aparelhos (A8/A2)", () => {
  const unmappedBaseError = {
    id: 5,
    userId: 1,
    topicId: 0,
    disciplineId: 0,
    questionId: "base:cebraspe-2024-sintetico-q1",
    banca: "cebraspe",
    statement: ENUNCIADO,
    alternatives: [
      { letter: "C", text: "Certo" },
      { letter: "E", text: "Errado" },
    ],
    userAnswer: "E",
    correctAnswer: "C",
    source: "base",
    bankDisciplina: "Direito Administrativo",
    bankAssunto: "Atos Administrativos",
    supportText: "Texto de apoio sintético",
    imageName: "imagens/sintetica.png",
    statementSignature: statementSignatureOf(ENUNCIADO),
    createdAt: ISO,
  };

  it("erro da base sem mapeamento sobrevive ao merge", () => {
    const merged = smartMergeDatabases(
      syntheticDb({ questionErrors: [unmappedBaseError] }),
      syntheticDb(),
      1,
    );
    expect(merged.questionErrors).toHaveLength(1);
    expect(merged.questionErrors[0]).toMatchObject({
      topicId: 0,
      disciplineId: 0,
      source: "base",
      bankDisciplina: "Direito Administrativo",
      bankAssunto: "Atos Administrativos",
    });
  });

  it("mesma questão base × Browser funde num erro só, com mapeamento", () => {
    const browserError = {
      id: 7,
      userId: 1,
      topicId: 10,
      disciplineId: 1,
      questionId: "#1234567",
      banca: "CEBRASPE (CESPE)",
      statement: ENUNCIADO,
      alternatives: [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ],
      userAnswer: "E",
      correctAnswer: "C",
      source: "browser",
      createdAt: ISO,
    };
    const merged = smartMergeDatabases(
      syntheticDb({ questionErrors: [unmappedBaseError] }),
      syntheticDb({ questionErrors: [browserError] }),
      1,
    );
    expect(merged.questionErrors).toHaveLength(1);
    expect(merged.questionErrors[0].topicId).toBeGreaterThan(0);
    expect(merged.questionErrors[0].disciplineId).toBeGreaterThan(0);
    expect(merged.questionErrors[0].bankDisciplina).toBe(
      "Direito Administrativo",
    );
    expect(merged.questionErrors[0].supportText).toBe(
      "Texto de apoio sintético",
    );
  });
});

describe("caderno no aparelho (paridade Android)", () => {
  it("localSaveQuestionError sem tópico entra e deduplica por assinatura", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localAuthMe();
    const first = await localDb.localSaveQuestionError({
      topicId: 0,
      disciplineId: 0,
      questionId: "base:cebraspe-2024-sintetico-q1",
      banca: "cebraspe",
      statement: ENUNCIADO,
      alternatives: [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ],
      userAnswer: "E",
      correctAnswer: "Certo",
      source: "base",
      supportText: "Texto de apoio sintético",
      imageName: "imagens/sintetica.png",
      bankDisciplina: "Direito Administrativo",
      bankAssunto: "Atos Administrativos",
    });
    expect(first.topicId).toBe(0);
    expect(first.correctAnswer).toBe("C");
    expect(first.statementSignature).toBe(statementSignatureOf(ENUNCIADO));

    const second = await localDb.localSaveQuestionError({
      topicId: 0,
      disciplineId: 0,
      questionId: "#1234567",
      banca: "CEBRASPE (CESPE)",
      statement: ENUNCIADO,
      alternatives: [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ],
      userAnswer: "E",
      correctAnswer: "C",
      source: "browser",
    });
    expect(second.id).toBe(first.id);
    const { items } = await localDb.localGetQuestionErrors({});
    expect(
      items.filter((item: any) => item.statement === ENUNCIADO),
    ).toHaveLength(1);

    const { signatures } = await localDb.localListAnsweredSignatures();
    expect(signatures).toContain(statementSignatures(ENUNCIADO)[0]);
  });
});
