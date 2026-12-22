/**
 * E3 captura local: resolução e racional do distrator presentes na fonte
 * (captura Browser ou paste) atravessam payload → caderno local →
 * correção. Sem seção na fonte, lacuna declarada — nada inventado,
 * zero LLM, comunidade/fórum nunca são fonte.
 */
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  extractDistractorRationale,
  extractResolutionText,
  scrapeWrongQuestion,
} from "../shared/browserCaptureCore";
import { handleBrowserEvent } from "@/lib/browser";
import * as localDb from "../client/src/lib/localDb";
import {
  buildSessionFeedbackBundle,
  parseBrowser,
} from "@/pages/QuestionSession";

const RESOLUCAO =
  "o prazo do recurso é de quinze dias úteis porque a contagem exclui fins de semana e feriados";
const RACIONAL_A =
  "trinta dias corridos é o prazo de outro recurso, e a semelhança dos números confunde";

const BODY_CAPTURA = [
  "Matéria: Direito Processual E3",
  "Assunto: Prazos E3 captura",
  "#987654 CEBRASPE - 2024 - Analista",
  "Considerando o regime de contagem de prazos previsto na legislação processual vigente, assinale a alternativa que indica corretamente o prazo para interposição do recurso cabível na hipótese descrita.",
  "A) prazo de trinta dias corridos",
  "B) prazo de quinze dias úteis",
  "Você selecionou: A",
  "Gabarito: B",
  "Resolução do Professor",
  RESOLUCAO,
  "Por que as outras estão erradas",
  `A) ${RACIONAL_A}`,
  "Comentários da Comunidade",
  "achei essa questão difícil, marquei A também",
].join("\n");

describe("E3: parser da captura Browser", () => {
  it("captura resolução + racional do distrator da fonte, sem comunidade", () => {
    const payload = scrapeWrongQuestion({
      bodyText: BODY_CAPTURA,
      questionId: "987654",
      disciplina: "Direito Processual E3",
      assunto: "Prazos E3 captura",
    });
    expect(payload.resolution).toBe(RESOLUCAO);
    expect(payload.distractorRationale).toContain(RACIONAL_A);
    expect(payload.distractorRationale).not.toContain("achei essa questão");
    // O comentário por alternativa não polui as alternativas capturadas.
    expect(payload.alternatives).toEqual([
      { letter: "A", text: "prazo de trinta dias corridos" },
      { letter: "B", text: "prazo de quinze dias úteis" },
    ]);
    expect(payload.correctAnswer).toBe("B");
    expect(payload.userAnswer).toBe("A");
  });

  it("variantes de cabeçalho e comentário por alternativa", () => {
    const variantes = [
      `Por que as demais alternativas estão erradas:\n${RACIONAL_A}`,
      `Análise das alternativas\nA) incorreta, pois ${RACIONAL_A}\nB) correta, pois é o prazo legal`,
      `Comentário por alternativa\nAlternativa A: errada porque ${RACIONAL_A}\nAlternativa B: correta`,
      `Resolução do Professor\n${RESOLUCAO}\nAlternativa A está errada porque ${RACIONAL_A}`,
    ];
    for (const texto of variantes) {
      const racional = extractDistractorRationale(texto, {
        userAnswer: "A",
        correctAnswer: "B",
      });
      expect(racional).toContain(RACIONAL_A);
      // O comentário da correta não vira racional do distrator.
      expect(racional).not.toContain("prazo legal");
    }
    expect(extractResolutionText(`Resolução do Professor\n${RESOLUCAO}`)).toBe(
      RESOLUCAO,
    );
  });

  it("sem fonte: vazio, e frase do enunciado/comunidade não vira fonte", () => {
    expect(
      extractDistractorRationale(
        "O enunciado pergunta por que as outras estão erradas no caso concreto e pede a análise do candidato.",
        { userAnswer: "A", correctAnswer: "B" },
      ),
    ).toBe("");
    expect(
      extractDistractorRationale(
        `Comentários da Comunidade\nPor que as outras estão erradas\n${RACIONAL_A}`,
        { userAnswer: "A", correctAnswer: "B" },
      ),
    ).toBe("");
    const payload = scrapeWrongQuestion({
      bodyText: BODY_CAPTURA.split("Resolução do Professor")[0],
      questionId: "987655",
      disciplina: "Direito Processual E3",
      assunto: "Prazos E3 captura",
    });
    expect(payload.resolution).toBe("");
    expect(payload.distractorRationale).toBe("");
  });
});

describe("E3: paste (parseBrowser)", () => {
  it("guarda resolução e racional separados, sem poluir alternativas", () => {
    const parsed = parseBrowser(
      [
        "#987656 CEBRASPE - 2024 - Analista",
        "Qual é o prazo previsto para o recurso?",
        "A",
        "prazo de trinta dias corridos",
        "B",
        "prazo de quinze dias úteis",
        "Você selecionou: A",
        "Gabarito: B",
        "Resolução do Professor",
        RESOLUCAO,
        "Por que as outras estão erradas",
        RACIONAL_A,
        "Comentários da Comunidade",
        "achei essa questão difícil",
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.q.resolution).toBe(RESOLUCAO);
    expect(parsed.q.distractorRationale).toBe(RACIONAL_A);
    expect(parsed.q.alternatives).toEqual([
      { letter: "A", text: "prazo de trinta dias corridos" },
      { letter: "B", text: "prazo de quinze dias úteis" },
    ]);
  });

  it("paste sem seção da fonte: campos ausentes (lacuna declarada)", () => {
    const parsed = parseBrowser(
      [
        "#987657 CEBRASPE - 2024 - Analista",
        "Qual é o prazo previsto para o recurso?",
        "A",
        "prazo de trinta dias corridos",
        "B",
        "prazo de quinze dias úteis",
        "Você selecionou: A",
        "Gabarito: B",
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.q.resolution).toBeUndefined();
    expect(parsed.q.distractorRationale).toBeUndefined();
  });
});

describe("E3: captura → caderno local → correção", () => {
  beforeAll(async () => {
    // Sem push ao PC neste teste: só o caminho local interessa.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    );
    await localDb.localAuthMe();
  });

  it("payload da captura persiste no caderno e alimenta a correção", async () => {
    const payload = scrapeWrongQuestion({
      bodyText: BODY_CAPTURA,
      questionId: "987654",
      disciplina: "Direito Processual E3",
      assunto: "Prazos E3 captura",
    });
    await handleBrowserEvent({
      type: "SOE_BROWSER_WRONG_QUESTION",
      payload: {
        ...payload,
        disciplina: "Direito Processual E3",
        assunto: "Prazos E3 captura",
      },
    });

    const caderno = await localDb.localGetQuestionErrors({ limit: 200 });
    const saved = caderno.items.find(
      (item) => item.questionId === "987654",
    ) as any;
    expect(saved).toBeTruthy();
    expect(saved.resolution).toBe(RESOLUCAO);
    expect(saved.distractorRationale).toContain(RACIONAL_A);

    // Correção de um erro posterior na mesma questão, sem dado na sessão:
    // o caderno preenche explicação e atração, sem lacuna.
    const result = {
      index: 0,
      correct: false,
      errorOrigin: "theory" as const,
      confidence: "certeza" as const,
      correctAnswer: "B",
      userAnswer: "A",
      chosenAnswer: "A",
      alternatives: [
        { letter: "A", text: "prazo de trinta dias corridos" },
        { letter: "B", text: "prazo de quinze dias úteis" },
      ],
      statement: "Qual é o prazo previsto para o recurso?",
      assisted: false,
      tutorInterventions: [],
    } as any;
    const bundle = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos E3 captura",
      topicBase: null,
      candidateCap: 2,
      savedQuestion: saved,
    })!;
    expect(bundle.explicacaoGabarito).toBe(RESOLUCAO);
    expect(bundle.atracaoDistrator).toContain(RACIONAL_A);
    expect(bundle.feedback.lacunas).toEqual([]);

    // Sem o registro do caderno, a lacuna continua declarada.
    const semFonte = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos E3 captura",
      topicBase: null,
      candidateCap: 2,
    })!;
    expect(semFonte.explicacaoGabarito).toBeNull();
    expect(semFonte.atracaoDistrator).toBeNull();
    expect(semFonte.feedback.lacunas).toContain("explicacao_gabarito_ausente");
    expect(semFonte.feedback.lacunas).toContain("atracao_distrator_ausente");
  });
});
