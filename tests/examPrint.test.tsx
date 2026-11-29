import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExamPrintView, examCode } from "@/components/exam/ExamPrintView";

type Fixture = {
  id: string;
  disciplineId: number;
  disciplineName: string;
  statement: string;
  correctAnswer: string;
  alternatives: { letter: string; text: string }[];
};

const LETTERS = ["A", "B", "C", "D", "E"];

const PLAN_AE = [
  { disciplineId: 1, name: "Língua Portuguesa", count: 6 },
  { disciplineId: 4, name: "Direito Administrativo", count: 8 },
  { disciplineId: 5, name: "Direito Constitucional", count: 6 },
];

const PLAN_CE = [
  { disciplineId: 1, name: "Língua Portuguesa", count: 10 },
  { disciplineId: 4, name: "Direito Administrativo", count: 15 },
  { disciplineId: 5, name: "Direito Constitucional", count: 15 },
];

/** Numeração reiniciando por disciplina de propósito: o caderno impresso
 *  precisa renumerar em sequência 1..N de qualquer jeito. */
function makeQuestions(plan: typeof PLAN_AE): Fixture[] {
  const out: Fixture[] = [];
  for (const discipline of plan) {
    for (let index = 0; index < discipline.count; index += 1) {
      out.push({
        id: `q-${discipline.disciplineId}-${index + 1}`,
        disciplineId: discipline.disciplineId,
        disciplineName: discipline.name,
        statement: `Enunciado ${index + 1} de ${discipline.name}.`,
        correctAnswer: LETTERS[index % 5],
        alternatives: LETTERS.map((letter) => ({
          letter,
          text: `Alternativa ${letter} do item ${index + 1}.`,
        })),
      });
    }
  }
  return out;
}

function blueprintOf(plan: typeof PLAN_AE) {
  return plan.map((discipline) => ({
    disciplineId: discipline.disciplineId,
    disciplineName: discipline.name,
    count: discipline.count,
  }));
}

function render(
  mode: "multiple" | "cebraspe",
  plan: typeof PLAN_AE,
  overrides: Record<string, unknown> = {},
) {
  return renderToStaticMarkup(
    <ExamPrintView
      title="Simulado Analista Judiciário"
      mode={mode}
      questions={makeQuestions(plan)}
      blueprint={blueprintOf(plan)}
      includeKey={false}
      orgao="Tribunal de Justiça de São Paulo"
      cargo="Analista Judiciário — Área Administrativa"
      banca="Cesgranrio"
      edital="Edital 2026/01"
      examId="exam-2026-01"
      year={2026}
      {...overrides}
    />,
  );
}

function numbers(html: string, attribute: string) {
  return [...html.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g"))].map(
    (match) => match[1],
  );
}

/** Texto puro: o React quebra a frase em spans (contagem de itens, etc.). */
function toText(html: string) {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function section(html: string, name: string) {
  const marker = html.indexOf(`data-exam="${name}"`);
  expect(marker, `seção ${name} ausente`).toBeGreaterThan(-1);
  const next = html.indexOf('data-exam="', marker + 10);
  return next === -1 ? html.slice(marker) : html.slice(marker, next);
}

describe("ExamPrintView — folha de rosto", () => {
  it("traz instruções numeradas de 01 a 13 em ordem", () => {
    const html = render("multiple", PLAN_AE);
    const cover = section(html, "cover");

    expect(toText(cover)).toContain("LEIA ATENTAMENTE AS INSTRUÇÕES ABAIXO");
    expect(numbers(cover, "data-instruction")).toEqual([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
      "11",
      "12",
      "13",
    ]);
  });

  it("traz instrução específica de cada modo", () => {
    const ae = section(render("multiple", PLAN_AE), "cover");
    expect(ae).toMatch(/cinco alternativas/i);
    expect(ae).toMatch(/dupla/i);

    const ce = section(render("cebraspe", PLAN_CE), "cover");
    expect(ce).toMatch(/um erro anula um acerto/i);
    expect(ce).toMatch(/em branco/i);
  });

  it("traz a ficha técnica com todos os campos", () => {
    const cover = section(render("multiple", PLAN_AE), "cover");

    for (const label of [
      "Tipo de material",
      "Numeração do simulado",
      "Órgão",
      "Cargo",
      "Banca",
      "Edital",
      "Data",
    ]) {
      expect(cover, `campo ${label}`).toContain(label);
    }

    expect(cover).toContain("Caderno de provas objetivas");
    expect(cover).toContain("Tribunal de Justiça de São Paulo");
    expect(cover).toContain("Analista Judiciário — Área Administrativa");
    expect(cover).toContain("Cesgranrio");
    expect(cover).toContain("Edital 2026/01");
    expect(cover).toContain("2026");
  });

  it("tem cabeçalho (órgão, banca, modo, ano) e rodapé com o código do simulado", () => {
    const html = render("multiple", PLAN_AE);
    const cover = section(html, "cover");
    const code = examCode("exam-2026-01");

    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(cover).toContain("Simulado Analista Judiciário");
    expect(cover).toMatch(/A–E|A-E/);
    expect(cover).toContain(code);
    expect(html).toContain("Gerado pelo SOE");
    expect(html).toContain(code);
  });
});

describe("ExamPrintView — caderno", () => {
  it("numera as questões 1..N sem reiniciar na troca de disciplina", () => {
    const notebook = section(render("multiple", PLAN_AE), "notebook");
    const found = numbers(notebook, "data-qnum").map(Number);

    expect(found).toHaveLength(20);
    expect(found).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(new Set(found).size).toBe(20);
  });

  it("quebra o caderno em áreas com cabeçalho de disciplina e contagem", () => {
    const notebook = section(render("multiple", PLAN_AE), "notebook");

    const body = toText(notebook);

    expect(body).toContain("CONHECIMENTOS GERAIS");
    expect(body).toContain("CONHECIMENTOS ESPECÍFICOS");
    expect(body).toContain("LÍNGUA PORTUGUESA · 6 itens");
    expect(body).toContain("DIREITO ADMINISTRATIVO · 8 itens");
    expect(body).toContain("DIREITO CONSTITUCIONAL · 6 itens");
  });

  it("põe disciplina básica em Gerais e específica em Específicos", () => {
    const notebook = section(render("multiple", PLAN_AE), "notebook");
    const geral = notebook
      .split('data-area="geral"')[1]
      .split('data-area="especifico"')[0];
    const especifico = notebook.split('data-area="especifico"')[1];

    expect(toText(geral)).toContain("LÍNGUA PORTUGUESA");
    expect(toText(geral)).not.toContain("DIREITO ADMINISTRATIVO");
    expect(toText(especifico)).toContain("DIREITO ADMINISTRATIVO");
    expect(toText(especifico)).toContain("DIREITO CONSTITUCIONAL");
    expect(toText(especifico)).not.toContain("LÍNGUA PORTUGUESA");
  });

  it("imprime só a área existente quando o simulado é de uma área só", () => {
    const html = render("multiple", [PLAN_AE[1]]);
    const notebook = section(html, "notebook");

    expect(toText(notebook)).toContain("CONHECIMENTOS ESPECÍFICOS");
    expect(toText(notebook)).not.toContain("CONHECIMENTOS GERAIS");
  });

  it("modo A–E: cinco alternativas empilhadas e nenhum 'EM BRANCO'", () => {
    const html = render("multiple", PLAN_AE);
    const notebook = section(html, "notebook");

    expect(numbers(notebook, "data-alt")).toHaveLength(20 * 5);
    for (const letter of LETTERS) {
      expect(numbers(notebook, "data-alt")).toContain(letter);
      expect(notebook).toContain(`(${letter})`);
    }
    expect(html).not.toContain("EM BRANCO");
  });

  it("modo C/E: um único par (C)(E) por item", () => {
    const notebook = section(render("cebraspe", PLAN_CE), "notebook");
    const letters = numbers(notebook, "data-alt");

    expect(letters).toHaveLength(40 * 2);
    expect(letters.filter((letter) => letter === "C")).toHaveLength(40);
    expect(letters.filter((letter) => letter === "E")).toHaveLength(40);
    expect(notebook).toContain("(C)");
    expect(notebook).toContain("(E)");
    expect(notebook).not.toContain("(A)");
  });

  it("carrega o cabeçalho corrente e as regras de paginação em CSS", () => {
    const html = render("multiple", PLAN_AE);

    expect(html).toContain('class="exam-run-head"');
    expect(html).toContain('class="exam-run-foot"');
    expect(html).toContain("@page");
    expect(html).toMatch(/size:\s*A4/);
    expect(html).toMatch(/margin:\s*12mm/);
    expect(html).toMatch(/counter\(\s*page\s*\)/);
    expect(html).toMatch(/counter\(\s*pages\s*\)/);
    expect(html).toMatch(/break-inside:\s*avoid/);
    expect(html).toMatch(/page-break-before:\s*always/);
  });
});

describe("ExamPrintView — folha de respostas", () => {
  it("A–E: um círculo por item × alternativa (5 por item)", () => {
    const html = render("multiple", PLAN_AE);
    const sheet = section(html, "answer-sheet");

    expect(toText(sheet)).toContain("FOLHA DE RESPOSTAS");
    expect(numbers(sheet, "data-sheet-item")).toHaveLength(20);
    expect(numbers(sheet, "data-option")).toHaveLength(20 * 5);
    for (const letter of LETTERS) {
      expect(
        numbers(sheet, "data-option").filter((o) => o === letter),
      ).toHaveLength(20);
    }
    expect(toText(sheet)).toContain("DESTAQUE AQUI");
    expect(sheet).toMatch(/Nome/);
    expect(sheet).toMatch(/Assinatura/);
    expect(sheet).toMatch(/caneta/i);
  });

  it("C/E: três círculos por item (C, E, EM BRANCO) e aviso de anulação", () => {
    const html = render("cebraspe", PLAN_CE);
    const sheet = section(html, "answer-sheet");
    const options = numbers(sheet, "data-option");

    expect(numbers(sheet, "data-sheet-item")).toHaveLength(40);
    expect(options).toHaveLength(40 * 3);
    expect(options.filter((option) => option === "C")).toHaveLength(40);
    expect(options.filter((option) => option === "E")).toHaveLength(40);
    expect(options.filter((option) => option === "BRANCO")).toHaveLength(40);
    expect(sheet).toMatch(/EM BRANCO/);
    expect(sheet).toMatch(/uma resposta errada anula uma resposta certa/i);
  });

  it("quebra os itens em blocos de 25 por coluna", () => {
    const sheet = section(render("cebraspe", PLAN_CE), "answer-sheet");
    const blocks = numbers(sheet, "data-block");

    expect(blocks).toEqual(["1", "2"]);
    expect(numbers(sheet, "data-sheet-item").slice(0, 25)).toEqual(
      Array.from({ length: 25 }, (_, index) => String(index + 1)),
    );
    expect(numbers(sheet, "data-sheet-item").slice(25)).toEqual(
      Array.from({ length: 15 }, (_, index) => String(index + 26)),
    );
  });

  it("vem depois de todas as questões, com gabarito opcional antes dela", () => {
    const html = render("multiple", PLAN_AE, { includeKey: true });
    const sheetAt = html.lastIndexOf('data-exam="answer-sheet"');
    const keyAt = html.lastIndexOf('data-exam="key"');
    const lastQuestionAt = html.lastIndexOf("data-qnum=");

    expect(sheetAt).toBeGreaterThan(lastQuestionAt);
    expect(keyAt).toBeGreaterThan(lastQuestionAt);
    expect(sheetAt).toBeGreaterThan(keyAt);
    expect(html.slice(sheetAt)).not.toContain("data-qnum=");
  });
});
