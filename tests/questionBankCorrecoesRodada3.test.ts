/**
 * Correções rodada 3 (menores): freshness do meta no ciclo proativo
 * (servidor lê settings: >24h ou sem readAt não afirma base instalada),
 * race da fila SM-2 (flush concorrente com nova entrada não apaga a
 * nova) e chave do recorte com órgão+banca.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildMentorFullContext,
  isBankMetaFresh,
} from "@shared/mentorContext";
import { planMentorCycle } from "@shared/mentorCycle";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  groupRecorteQuestions,
  mergePendingReviewsAfterFlush,
  queuePendingReview,
  readPendingReviews,
  writePendingReviews,
  writePendingReviewsAfterFlush,
  type BankQuestion,
  type PendingQuestionReview,
} from "@/components/question-bank/bankApi";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const FRESH_READ_AT = "2026-12-22T11:00:00.000Z";
const STALE_READ_AT = "2026-12-21T11:59:00.000Z"; // 24h01 atrás

const META = {
  installed: true,
  version: "1.5.5",
  total: 12863,
  ageDays: 12,
  counts: {
    disciplina: { "Raciocínio Lógico": 544, TI: 4970 },
    banca: { fgv: 3000 },
  },
};

describe("isBankMetaFresh (função única, shared/mentorContext)", () => {
  it("recente confirma; velho, ausente ou lixo não", () => {
    expect(isBankMetaFresh({ readAt: FRESH_READ_AT }, NOW)).toBe(true);
    expect(isBankMetaFresh({ readAt: STALE_READ_AT }, NOW)).toBe(false);
    expect(isBankMetaFresh({}, NOW)).toBe(false);
    expect(isBankMetaFresh(null, NOW)).toBe(false);
    expect(isBankMetaFresh(undefined, NOW)).toBe(false);
    expect(isBankMetaFresh({ readAt: "lixo" }, NOW)).toBe(false);
    // Tolerância de relógio: 4 min no futuro ainda confirma, 1h não.
    expect(
      isBankMetaFresh({ readAt: "2026-12-22T12:04:00.000Z" }, NOW),
    ).toBe(true);
    expect(
      isBankMetaFresh({ readAt: "2026-12-22T13:00:00.000Z" }, NOW),
    ).toBe(false);
  });
});

describe("contexto: meta persistido velho/sem readAt não afirma a base", () => {
  it("settings com readAt fresco confirma; velho ou sem readAt declara ausência", () => {
    const fresh = buildMentorFullContext({
      now: NOW,
      settings: { questionBankMeta: { ...META, readAt: FRESH_READ_AT } },
    });
    expect(fresh.questionBank?.installed).toBe(true);
    expect(fresh.promptBlock).toContain("12863 questões");

    for (const meta of [{ ...META, readAt: STALE_READ_AT }, { ...META }]) {
      const stale = buildMentorFullContext({
        now: NOW,
        settings: { questionBankMeta: meta },
      });
      expect(stale.questionBank?.installed).toBe(false);
      expect(stale.promptBlock).toContain("base de questões não importada");
      expect(stale.promptBlock).not.toContain("12863 questões");
    }
  });

  it("injetado com readAt velho não confirma; sem readAt é leitura do turno", () => {
    const stale = buildMentorFullContext({
      now: NOW,
      settings: {},
      questionBank: { ...META, readAt: STALE_READ_AT },
    });
    expect(stale.questionBank?.installed).toBe(false);

    const justRead = buildMentorFullContext({
      now: NOW,
      settings: {},
      questionBank: { ...META },
    });
    expect(justRead.questionBank?.installed).toBe(true);
  });
});

describe("ciclo proativo: meta de settings velho/sem readAt não prepara treino da base", () => {
  const disciplines = [
    {
      id: 1,
      userId: 1,
      name: "Raciocínio Lógico",
      color: "#f00",
      weight: 1,
      order: 1,
      studyTimeSeconds: 0,
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
    },
  ] as any[];
  const topics = [
    {
      id: 7,
      userId: 1,
      disciplineId: 1,
      name: "Análise Combinatória",
      order: 7,
      studyDate: "2026-11-01",
      notes: null,
      studyTimeSeconds: 0,
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
      performance: {
        questionsResolved: 12,
        accuracy: 32,
        incidencia: 0.6,
        correctCount: 4,
        errorCount: 8,
        history: [
          { date: "2026-11-20", accuracy: 32, questionsResolved: 12 },
          { date: "2026-12-07", accuracy: 32, questionsResolved: 12 },
        ],
      },
    },
  ] as any[];

  const run = (settings: any, questionBank?: any) => {
    const model = buildMentorStudentModel({
      topics,
      disciplines,
      revisions: [],
      errors: [],
      settings,
      facts: [],
      now: NOW,
    });
    return planMentorCycle({
      topics,
      disciplines,
      revisions: [],
      errors: [],
      settings,
      declaredFacts: [],
      attempts: [],
      model,
      history: [],
      now: NOW,
      deliveriesToday: 0,
      questionBank,
    }).candidates.find(
      (candidate) => candidate.signalId === "limiar.accuracy.topic.7d",
    );
  };

  it("settings fresco prepara; velho ou sem readAt, sinal sem material morre", () => {
    expect(
      run({
        theme: "dark",
        questionBankMeta: { ...META, readAt: FRESH_READ_AT },
      })?.prepared.type,
    ).toBe("questoes");
    expect(
      run({
        theme: "dark",
        questionBankMeta: { ...META, readAt: STALE_READ_AT },
      }),
    ).toBeUndefined();
    expect(
      run({ theme: "dark", questionBankMeta: { ...META } }),
    ).toBeUndefined();
  });

  it("injetado com readAt velho não confirma; sem readAt vale", () => {
    expect(
      run({ theme: "dark" }, { ...META, readAt: STALE_READ_AT }),
    ).toBeUndefined();
    expect(run({ theme: "dark" }, { ...META })?.prepared.type).toBe(
      "questoes",
    );
    expect(
      run(
        { theme: "dark" },
        { meta: { ...META, readAt: STALE_READ_AT } },
      ),
    ).toBeUndefined();
  });
});

describe("fila SM-2: flush concorrente não apaga entrada nova", () => {
  const review = (
    partial: Partial<PendingQuestionReview>,
  ): PendingQuestionReview => ({
    questionId: "base:q1",
    correct: true,
    quality: 4,
    queuedAt: "2026-12-22T10:00:00.000Z",
    ...partial,
  });

  beforeEach(() => localStorage.clear());

  it("merge preserva o que chegou durante o flush, na ordem", () => {
    const snapshot = [review({}), review({ questionId: "base:q2" })];
    const remaining = [snapshot[1]]; // q1 enviou, q2 falhou de novo
    const arrived = review({
      questionId: "base:q3",
      queuedAt: "2026-12-22T10:05:00.000Z",
    });
    const current = [...snapshot, arrived];
    expect(
      mergePendingReviewsAfterFlush(snapshot, remaining, current).map(
        (r) => r.questionId,
      ),
    ).toEqual(["base:q2", "base:q3"]);
  });

  it("duplicata idêntica enfileirada durante o flush sobrevive (multiset)", () => {
    const snapshot = [review({})];
    const current = [review({}), review({})];
    expect(
      mergePendingReviewsAfterFlush(snapshot, [], current),
    ).toHaveLength(1);
  });

  it("writePendingReviewsAfterFlush relê a fila e não apaga a nova", () => {
    const first = review({});
    queuePendingReview(first);
    const snapshot = readPendingReviews();
    // Enquanto o flush aguardava a rede, outra resposta enfileirou.
    queuePendingReview(
      review({
        questionId: "base:q9",
        queuedAt: "2026-12-22T10:06:00.000Z",
      }),
    );
    // Flush enviou tudo do snapshot: remaining vazio não limpa a nova.
    writePendingReviewsAfterFlush(snapshot, []);
    expect(readPendingReviews().map((r) => r.questionId)).toEqual([
      "base:q9",
    ]);
    // E com falha no snapshot, remaining + nova coexistem.
    const snapshot2 = readPendingReviews();
    queuePendingReview(
      review({
        questionId: "base:q10",
        queuedAt: "2026-12-22T10:07:00.000Z",
      }),
    );
    writePendingReviewsAfterFlush(snapshot2, snapshot2);
    expect(readPendingReviews().map((r) => r.questionId)).toEqual([
      "base:q9",
      "base:q10",
    ]);
    writePendingReviews([]);
    expect(readPendingReviews()).toEqual([]);
  });
});

describe("recorte: chave inclui órgão e banca", () => {
  const q = (partial: Partial<BankQuestion>): BankQuestion =>
    ({
      id: Math.random().toString(36).slice(2),
      banca: "fgv",
      ano: 2024,
      orgao: "Órgão A",
      cargo: "Analista de TI",
      concurso: "Concurso X",
      disciplina: "TI",
      formato: "multipla_escolha",
      enunciado: "...",
      alternativas: [],
      gabarito: "A",
      ...partial,
    }) as BankQuestion;

  it("mesmo concurso+cargo+ano com órgãos diferentes = grupos diferentes", () => {
    const groups = groupRecorteQuestions([
      q({ orgao: "Órgão A" }),
      q({ orgao: "Órgão B" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.orgao).sort()).toEqual([
      "Órgão A",
      "Órgão B",
    ]);
  });

  it("mesmo concurso+cargo+ano com bancas diferentes = grupos diferentes", () => {
    const groups = groupRecorteQuestions([
      q({ banca: "fgv" }),
      q({ banca: "cebraspe" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.banca).sort()).toEqual(["cebraspe", "fgv"]);
    // Labels distinguem os grupos no aviso de refino.
    expect(groups[0].label).not.toBe(groups[1].label);
  });

  it("uma só prova = um grupo, label com órgão e banca", () => {
    const groups = groupRecorteQuestions([q({}), q({}), q({})]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe(
      "Concurso X · Órgão A · Analista de TI · fgv · 2024",
    );
  });
});
