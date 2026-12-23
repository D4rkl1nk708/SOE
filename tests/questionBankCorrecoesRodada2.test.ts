/**
 * Correções rodada 2 (pós-reverificação): I4 (fusão servidor+pendentes),
 * fila local SM-2, recorte concurso+cargo+ano e freshness do meta.
 * Helpers puros de bankApi/questionBankStore; localStorage do happy-dom.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  groupRecorteQuestions,
  mergeBaseAttempts,
  pendingAttemptsAsLocal,
  queuePendingReview,
  readPendingReviews,
  toBankFilter,
  writePendingReviews,
  type BankQuestion,
  type LocalBaseAttempt,
} from "@/components/question-bank/bankApi";
import { isBankMetaFresh } from "@/lib/questionBankStore";

const attempt = (
  partial: Partial<LocalBaseAttempt>,
): LocalBaseAttempt => ({
  questionId: "q1",
  disciplina: "TI",
  banca: "fgv",
  correct: true,
  chosenAnswer: "A",
  at: "2026-12-22T10:00:00.000Z",
  ...partial,
});

describe("I4: fusão servidor + pendentes locais", () => {
  it("pendente sem tópico aparece mesmo com servidor respondendo", () => {
    const server = [attempt({ questionId: "q1" })];
    const pending = pendingAttemptsAsLocal([
      {
        questionId: "base:q2",
        banca: "cebraspe",
        correct: false,
        chosenAnswer: "Errado",
        _disciplina: "Português",
        _at: "2026-12-22T11:00:00.000Z",
      },
    ]);
    const merged = mergeBaseAttempts(server, pending);
    expect(merged.map((a) => a.questionId)).toEqual(["q1", "q2"]);
    expect(merged[1]).toMatchObject({
      disciplina: "Português",
      correct: false,
    });
  });

  it("pendente já no servidor (mesma questão+resposta, timestamp próximo) não duplica", () => {
    const server = [attempt({ at: "2026-12-22T10:00:20.000Z" })];
    const pending = [attempt({ at: "2026-12-22T10:00:00.000Z" })];
    expect(mergeBaseAttempts(server, pending)).toHaveLength(1);
  });

  it("repetição legítima fora da janela conta de novo", () => {
    const server = [attempt({ at: "2026-12-20T10:00:00.000Z" })];
    const pending = [attempt({ at: "2026-12-22T10:00:00.000Z" })];
    expect(mergeBaseAttempts(server, pending)).toHaveLength(2);
  });

  it("resposta diferente na mesma questão não é absorvida", () => {
    const server = [attempt({ chosenAnswer: "A", correct: true })];
    const pending = [
      attempt({ chosenAnswer: "B", correct: false }),
    ];
    expect(mergeBaseAttempts(server, pending)).toHaveLength(2);
  });

  it("pendente legado sem _at recupera timestamp do log local", () => {
    const pending = pendingAttemptsAsLocal(
      [
        {
          questionId: "base:q9",
          banca: "fcc",
          correct: false,
          chosenAnswer: "C",
          _disciplina: "TI",
        },
      ],
      [
        attempt({
          questionId: "q9",
          chosenAnswer: "C",
          correct: false,
          at: "2026-12-21T09:00:00.000Z",
        }),
      ],
    );
    expect(pending[0].at).toBe("2026-12-21T09:00:00.000Z");
  });

  it("pendente sem timestamp conhecido casa com registro igual do servidor", () => {
    const server = [attempt({})];
    const pending = [attempt({ at: "" })];
    expect(mergeBaseAttempts(server, pending)).toHaveLength(1);
    // Sem registro igual, ele aparece (data desconhecida por último).
    const only = mergeBaseAttempts([], pending);
    expect(only).toHaveLength(1);
    expect(only[0].at).toBe("");
  });
});

describe("fila local SM-2", () => {
  beforeEach(() => localStorage.clear());

  it("enfileira, lê em ordem e limpa ao esvaziar", () => {
    queuePendingReview({
      questionId: "base:q1",
      correct: true,
      quality: 4,
      queuedAt: "2026-12-22T10:00:00.000Z",
    });
    queuePendingReview({
      questionId: "base:q2",
      correct: false,
      quality: 2,
      bankRef: { bankVersion: "1.5.5", contentHash: "abc" },
      queuedAt: "2026-12-22T10:01:00.000Z",
    });
    expect(readPendingReviews().map((r) => r.questionId)).toEqual([
      "base:q1",
      "base:q2",
    ]);
    writePendingReviews([]);
    expect(readPendingReviews()).toEqual([]);
  });
});

describe("caderno: onlyIds no filtro", () => {
  it("toBankFilter repassa onlyIds sem prefixo base:", () => {
    const filter = toBankFilter({
      disciplinas: [],
      assuntos: [],
      bancas: [],
      anoMin: null,
      anoMax: null,
      formatos: [],
      somenteAtualizadas: false,
      status: "todas",
      orgao: "",
      cargo: "",
      concurso: "",
      comImagem: false,
      comApoio: false,
      busca: "",
      onlyIds: ["base:q1", "q2"],
    });
    expect(filter.onlyIds).toEqual(["q1", "q2"]);
  });
});

describe("recorte concurso+cargo+ano", () => {
  const q = (partial: Partial<BankQuestion>): BankQuestion =>
    ({
      id: Math.random().toString(36).slice(2),
      banca: "fgv",
      ano: 2024,
      orgao: "Órgão",
      cargo: "Analista de TI",
      concurso: "Concurso X",
      disciplina: "TI",
      formato: "multipla_escolha",
      enunciado: "...",
      alternativas: [],
      gabarito: "A",
      ...partial,
    }) as BankQuestion;

  it("mesmo concurso com cargos diferentes = grupos diferentes", () => {
    const groups = groupRecorteQuestions([
      q({ cargo: "Analista de TI" }),
      q({ cargo: "Analista de TI" }),
      q({ cargo: "Técnico" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].questions).toHaveLength(2);
    expect(groups[0].label).toContain("Analista de TI");
  });

  it("mesmo concurso+cargo com anos diferentes = grupos diferentes", () => {
    const groups = groupRecorteQuestions([q({ ano: 2023 }), q({ ano: 2024 })]);
    expect(groups).toHaveLength(2);
  });

  it("uma só prova = um grupo", () => {
    const groups = groupRecorteQuestions([q({}), q({}), q({})]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe(
      "Concurso X · Órgão · Analista de TI · fgv · 2024",
    );
  });
});

describe("meta freshness (24h)", () => {
  const now = Date.parse("2026-12-22T12:00:00.000Z");
  it("readAt recente confirma; velho ou ausente não", () => {
    expect(
      isBankMetaFresh({ readAt: "2026-12-22T11:00:00.000Z" }, now),
    ).toBe(true);
    expect(
      isBankMetaFresh({ readAt: "2026-12-21T11:59:00.000Z" }, now),
    ).toBe(false);
    expect(isBankMetaFresh({}, now)).toBe(false);
    expect(isBankMetaFresh(null, now)).toBe(false);
    expect(isBankMetaFresh({ readAt: "lixo" }, now)).toBe(false);
  });
});
