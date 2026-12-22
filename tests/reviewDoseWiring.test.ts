/** @vitest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ReviewLike } from "../shared/reviewQueue";
import { inferKnowledgeType, prioritizeReviews } from "../shared/reviewQueue";

const today = new Date(2026, 10, 18);

function rev(
  overrides: Partial<ReviewLike> & { id: number; topicId: number },
): ReviewLike {
  return {
    type: "revision",
    scheduledDate: "2026-11-18",
    completed: false,
    ignored: false,
    ...overrides,
  };
}

describe("prioritizeReviews intercala disciplinas (P11/F1–F4 no caminho real)", () => {
  // Disciplina 1 domina o backlog e o score; a 2 e a 3 são minoria.
  const disciplines = [
    { id: 1, name: "Direito Constitucional", weight: 3 },
    { id: 2, name: "Tecnologia da Informação", weight: 1 },
    { id: 3, name: "Raciocínio Lógico", weight: 1 },
  ];
  const topics = [
    ...Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i,
      disciplineId: 1,
      performance: { correctCount: 0, errorCount: 10 },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: 200 + i,
      disciplineId: 2,
      performance: { correctCount: 9, errorCount: 1 },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: 300 + i,
      disciplineId: 3,
      performance: { correctCount: 9, errorCount: 1 },
    })),
  ];
  const revisions = topics.map((topic, i) =>
    rev({ id: i + 1, topicId: topic.id }),
  );
  const disciplineOf = (topicId: number) =>
    topics.find((t) => t.id === topicId)!.disciplineId;

  it("minoria entra na fila do dia em vez de o cap ser só da dominante", () => {
    const result = prioritizeReviews(revisions, topics, disciplines, today, 9);
    expect(result.queue).toHaveLength(9);
    expect(result.cap).toBe(9);
    expect(result.dueTotal).toBe(28);
    const inQueue = result.queue.map((item) =>
      disciplineOf(item.revision.topicId),
    );
    expect(inQueue.filter((d) => d === 2).length).toBeGreaterThanOrEqual(2);
    expect(inQueue.filter((d) => d === 3).length).toBeGreaterThanOrEqual(2);
    expect(result.session.maxSubjectShare).toBeLessThanOrEqual(0.5);
    expect(
      Object.values(result.session.distributionBySubject).reduce(
        (a, b) => a + b,
        0,
      ),
    ).toBe(9);
  });

  it("ordem intercala: sem três seguidas da mesma disciplina havendo alternativa", () => {
    const result = prioritizeReviews(revisions, topics, disciplines, today, 12);
    const seq = result.queue.map((item) => disciplineOf(item.revision.topicId));
    for (let i = 2; i < seq.length; i++) {
      expect(seq[i] === seq[i - 1] && seq[i] === seq[i - 2]).toBe(false);
    }
  });

  it("ninguém some: fila + espera = tudo que venceu, sem duplicar", () => {
    const result = prioritizeReviews(revisions, topics, disciplines, today, 9);
    const ids = [...result.queue, ...result.waiting].map(
      (item) => item.revision.id,
    );
    expect(ids).toHaveLength(28);
    expect(new Set(ids).size).toBe(28);
    expect(result.session.remainingBacklog).toBe(28 - 9);
    expect(result.session.totalBacklog).toBe(28);
  });

  it("cap 0 intercala tudo, sem espera", () => {
    const result = prioritizeReviews(revisions, topics, disciplines, today, 0);
    expect(result.queue).toHaveLength(28);
    expect(result.waiting).toHaveLength(0);
    expect(result.session.remainingBacklog).toBe(0);
  });

  it("tópico feito hoje e um-cartão-por-tópico continuam valendo", () => {
    const withDup = [
      ...revisions,
      rev({ id: 99, topicId: 100, scheduledDate: "2026-11-10" }),
    ];
    const result = prioritizeReviews(withDup, topics, disciplines, today, 9, {
      topicsDoneToday: [200],
    });
    expect(result.dueTotal).toBe(29);
    expect(result.queue.some((item) => item.revision.topicId === 200)).toBe(
      false,
    );
    expect(result.waiting.some((item) => item.revision.topicId === 200)).toBe(
      true,
    );
    const ids = [...result.queue, ...result.waiting].map(
      (item) => item.revision.id,
    );
    expect(new Set(ids).size).toBe(29);
  });

  it("sem nome de disciplina, intercala pelo id e dose é factual", () => {
    const unnamed = disciplines.map(({ id, weight }) => ({ id, weight }));
    const result = prioritizeReviews(revisions, topics, unnamed, today, 9);
    const inQueue = result.queue.map((item) =>
      disciplineOf(item.revision.topicId),
    );
    expect(new Set(inQueue).size).toBe(3);
    expect(result.queue[0].knowledgeType).toBe("factual");
    expect(result.queue[0].dose?.activities).toEqual(["recuperacao"]);
  });
});

describe("inferKnowledgeType — regra geral por nome normalizado (F4)", () => {
  it("procedural: cálculo, TI, contabilidade e raciocínio lógico", () => {
    for (const name of [
      "Matemática Financeira",
      "Cálculo Diferencial",
      "Tecnologia da Informação",
      "Informática Básica",
      "Banco de Dados",
      "Contabilidade Geral",
      "Contabilidade de Custos",
      "Raciocínio Lógico",
      "TI",
      "Estatística",
    ]) {
      expect(inferKnowledgeType(name), name).toBe("procedural");
    }
  });

  it("factual: jurídico e o resto; sem nome, factual", () => {
    for (const name of [
      "Direito Constitucional",
      "Direito Administrativo",
      "Português",
      "Legislação Tributária",
      "História do Brasil",
    ]) {
      expect(inferKnowledgeType(name), name).toBe("factual");
    }
    expect(inferKnowledgeType(null)).toBe("factual");
    expect(inferKnowledgeType(undefined)).toBe("factual");
    expect(inferKnowledgeType("")).toBe("factual");
  });

  it("dose exposta no item segue o tipo (F1/F4)", () => {
    const result = prioritizeReviews(
      [rev({ id: 1, topicId: 10 }), rev({ id: 2, topicId: 11 })],
      [
        { id: 10, disciplineId: 1 },
        { id: 11, disciplineId: 2 },
      ],
      [
        { id: 1, name: "Contabilidade Geral", weight: 1 },
        { id: 2, name: "Direito Penal", weight: 1 },
      ],
      today,
      25,
    );
    const byTopic = new Map(
      result.queue.map((item) => [item.revision.topicId, item]),
    );
    expect(byTopic.get(10)?.knowledgeType).toBe("procedural");
    expect(byTopic.get(10)?.dose?.activities).toEqual([
      "questao_variada",
      "explicacao_do_erro",
    ]);
    expect(byTopic.get(11)?.knowledgeType).toBe("factual");
    expect(byTopic.get(11)?.dose?.activities).toEqual(["recuperacao"]);
    expect(byTopic.get(11)?.dose?.spacingDays.length).toBeGreaterThan(1);
  });
});

describe("QuestionSession — correção com ação pós-erro e feedback elaborado", () => {
  const source = readFileSync(
    path.join(process.cwd(), "client/src/pages/QuestionSession.tsx"),
    "utf8",
  );

  it("usa postErrorActions/buildElaboratedFeedback de tutorFeedback", () => {
    expect(source).toContain('from "@shared/tutorFeedback"');
    expect(source).toContain("postErrorActions({");
    expect(source).toContain("buildElaboratedFeedback({");
    expect(source).toContain("action.primaria");
  });

  it("nenhum botão morto: cada ação liga num handler real", () => {
    expect(source).toContain("handlePostErrorAction(result, action.id)");
    // tentar de novo = nova sessão do tópico; dica = dica graduada local;
    // caderno = salva de verdade ou abre o caderno com aviso honesto.
    expect(source).toContain("beginSession()");
    expect(source).toContain("buildGraduatedHint(");
    expect(source).toContain("saveQuestionError.mutate(");
    expect(source).toContain('setActiveTab("errors")');
  });

  it("dado real da questão alimenta o E3; sem dado, lacuna declarada", () => {
    // Resolução/comentário que a questão carrega (colado ou salvo no
    // caderno) entra via extractQuestionExplanation — nada de null fixo
    // quando há dado, e nada inventado quando não há.
    expect(source).toContain("extractQuestionExplanation(");
    expect(source).not.toContain("explicacaoGabarito: null");
    expect(source).not.toContain("atracaoDistrator: null");
    expect(source).toContain("Lacuna declarada");
  });
});
