import { describe, expect, it } from "vitest";
import type { BankQuestion } from "../client/src/components/question-bank/bankApi";
import {
  bankScopeFromUrl,
  bankScopeKey,
  bankScopeUrl,
  buildBankRecovery,
  indexBankStudyScopes,
} from "../client/src/components/question-bank/bankStudyScope";
import { statementSignatureOf } from "../shared/officialExamImport";

function question(
  id: string,
  properties: Partial<BankQuestion> = {},
): BankQuestion {
  return {
    id,
    disciplina: "TI",
    assunto: "orientação a objetos",
    banca: "FGV",
    ano: 2025,
    formato: "multipla_escolha",
    enunciado: "Enunciado sintético sobre " + id,
    alternativas: [
      { letra: "A", texto: "Correta" },
      { letra: "B", texto: "Incorreta" },
    ],
    gabarito: "A",
    ...properties,
  };
}

describe("recortes por tema", () => {
  it("reconhece a taxonomia e os vínculos revisados, respeitando disciplina, banca, ano e atualidade", () => {
    const scope = {
      discipline: "Desenvolvimento de Sistemas",
      topic: "Programação Orientada a Objetos",
      banca: "FGV",
      since: 2024,
      until: 2026,
    };
    const url = new URL(bankScopeUrl(scope), "https://example.test");
    expect(bankScopeFromUrl(url.searchParams)).toEqual(scope);
    const sample = [
      question("exata"),
      question("fgv-2026-tjsc-2026-analista-de-sistemas-tipo2-q35", {
        assunto: "engenharia de software",
      }),
      question("outra", { disciplina: "Direito Administrativo" }),
      question("antiga", { ano: 2023 }),
      question("banca", { banca: "CEBRASPE" }),
      question("revisar", { atualidade: "revisar" }),
      question("menção", {
        assunto: "engenharia de software",
        enunciado: "Orientação a objetos",
      }),
    ];
    const index = indexBankStudyScopes(sample, scope);
    expect(
      index.get(bankScopeKey(scope.discipline, scope.topic))?.map((q) => q.id),
    ).toEqual(["exata", "fgv-2026-tjsc-2026-analista-de-sistemas-tipo2-q35"]);
    expect(
      index.get(
        bankScopeKey("Direito Administrativo", "Administração Indireta"),
      ),
    ).toBeUndefined();
  });

  it("seleciona inéditas por assunto fraco, exclui repetidas por ID ou enunciado, e identifica as refeitas", () => {
    const wrong = question("erro da prova");
    const blank = question("em branco");
    const correct = question("acerto", { assunto: "redes" });
    const browser = question("vista no Browser");
    const available = [
      wrong,
      blank,
      correct,
      question("duplicata da prova", { enunciado: blank.enunciado }),
      question("vista na base"),
      browser,
      question("inédita"),
      question("fora do assunto", { assunto: "redes" }),
      question("desatualizada", { atualidade: "revisar" }),
    ];
    const result = buildBankRecovery(
      [wrong, blank, correct],
      { [wrong.id]: "B", [correct.id]: "A" },
      available,
      {
        answeredIds: ["vista na base"],
        wrongIds: [],
        favoriteIds: [],
        answeredSignatures: [statementSignatureOf(browser.enunciado)!],
      },
    );
    expect(result.questions.map((q) => q.id)).toEqual([
      "inédita",
      "erro da prova",
    ]);
    expect(result.retryIds).toEqual(["erro da prova"]);
  });
});
