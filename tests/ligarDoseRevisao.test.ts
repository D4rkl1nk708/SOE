/** @vitest-environment node */
/**
 * Ligar F1/F3/F4 (dose de revisão) no caminho real de prioritizeReviews:
 * tipo derivado de disciplina/formato/histórico, retenção medida nas
 * revisões concluídas com nota de evocação ajustando a dose e a ordem da
 * sessão, e composição da sessão por tipo/atividade. Dados sintéticos.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  inferTopicKnowledgeType,
  measureRetention,
  prioritizeReviews,
  type ReviewLike,
} from "../shared/reviewQueue";
import { RETENTION_MIN_SAMPLE } from "../shared/reviewDose";

const today = new Date(2026, 10, 18); // 18/11/2026

let nextId = 1;
function rev(overrides: Partial<ReviewLike> & { topicId: number }): ReviewLike {
  return {
    id: nextId++,
    type: "revision",
    scheduledDate: "2026-11-18",
    completed: false,
    ignored: false,
    ...overrides,
  };
}

/** Revisões concluídas com nota de evocação (dado real do F3). */
function rated(topicId: number, ratings: number[]): ReviewLike[] {
  return ratings.map((recallRating) =>
    rev({
      topicId,
      completed: true,
      scheduledDate: "2026-10-01",
      recallRating,
    }),
  );
}

describe("F1 — tipo de conhecimento de dado real do tópico", () => {
  it("formato de transferência (redação/discursiva/caso) vira questão nova + discursiva", () => {
    for (const input of [
      { disciplineName: "Redação", topicName: "Estrutura dissertativa" },
      {
        disciplineName: "Direito Administrativo",
        topicName: "Estudo de caso: licitação",
      },
      { disciplineName: "Português", topicName: "Interpretação de texto" },
      { disciplineName: "Peça Prática", topicName: "Contestação" },
    ]) {
      expect(inferTopicKnowledgeType(input).type, JSON.stringify(input)).toBe(
        "transferencia",
      );
    }
  });

  it("histórico consolidado prova transferência; sem consolidação, não", () => {
    const consolidated = inferTopicKnowledgeType({
      disciplineName: "Direito Constitucional",
      topicName: "Direitos fundamentais",
      performance: { correctCount: 45, errorCount: 5 },
      completedReviews: 4,
    });
    expect(consolidated.type).toBe("transferencia");
    expect(consolidated.source).toContain("4 revisões concluídas");
    expect(consolidated.source).toContain("90%");

    // Acerto alto mas amostra curta / poucas revisões: segue factual.
    expect(
      inferTopicKnowledgeType({
        disciplineName: "Direito Constitucional",
        performance: { correctCount: 9, errorCount: 1 },
        completedReviews: 4,
      }).type,
    ).toBe("factual");
    expect(
      inferTopicKnowledgeType({
        disciplineName: "Direito Constitucional",
        performance: { correctCount: 45, errorCount: 5 },
        completedReviews: 1,
      }).type,
    ).toBe("factual");
    // Muitas revisões mas acerto baixo: recuperação continua sendo a dose.
    expect(
      inferTopicKnowledgeType({
        disciplineName: "Direito Constitucional",
        performance: { correctCount: 20, errorCount: 30 },
        completedReviews: 6,
      }).type,
    ).toBe("factual");
  });

  it("procedural pelo tópico mesmo com disciplina genérica; factual é o padrão", () => {
    expect(
      inferTopicKnowledgeType({
        disciplineName: "Conhecimentos Específicos",
        topicName: "Banco de Dados",
      }).type,
    ).toBe("procedural");
    expect(
      inferTopicKnowledgeType({ disciplineName: "Direito Penal" }).type,
    ).toBe("factual");
    expect(inferTopicKnowledgeType({}).type).toBe("factual");
  });

  it("lane disciplina+tipo: transferência entra na sessão em vez de ficar atrás do backlog factual da mesma disciplina", () => {
    const disciplines = [{ id: 1, name: "Direito Constitucional", weight: 1 }];
    const factualTopics = Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i,
      disciplineId: 1,
      name: `Artigo ${i + 1}`,
      performance: { correctCount: 2, errorCount: 8 },
    }));
    const transferTopics = [
      {
        id: 200,
        disciplineId: 1,
        name: "Estudo de caso: controle de constitucionalidade",
        performance: { correctCount: 2, errorCount: 8 },
      },
      {
        id: 201,
        disciplineId: 1,
        name: "Discursiva: direitos fundamentais",
        performance: { correctCount: 2, errorCount: 8 },
      },
    ];
    const revisions = [
      // Factual muito mais atrasado: sem lane própria, o cap era só dele.
      ...factualTopics.map((t) =>
        rev({ topicId: t.id, scheduledDate: "2026-10-19" }),
      ),
      ...transferTopics.map((t) =>
        rev({ topicId: t.id, scheduledDate: "2026-11-17" }),
      ),
    ];
    const result = prioritizeReviews(
      revisions,
      [...factualTopics, ...transferTopics],
      disciplines,
      today,
      6,
    );
    const types = result.queue.map((item) => item.knowledgeType);
    expect(result.queue).toHaveLength(6);
    expect(types.filter((t) => t === "transferencia")).toHaveLength(2);
    const transferItem = result.queue.find(
      (item) => item.knowledgeType === "transferencia",
    );
    expect(transferItem?.dose?.activities).toEqual([
      "questao_nova",
      "discursiva",
    ]);
    // Ninguém some: fila + espera = tudo que venceu.
    expect(result.queue.length + result.waiting.length).toBe(22);
    expect(result.dueTotal).toBe(22);
  });
});

describe("F3 — retenção medida ajusta a dose de verdade", () => {
  const disciplines = [
    { id: 1, name: "Direito Administrativo", weight: 1 },
    { id: 2, name: "Direito Penal", weight: 1 },
    { id: 3, name: "História do Brasil", weight: 1 },
  ];
  const topics = [
    { id: 10, disciplineId: 1, name: "Atos administrativos" },
    { id: 11, disciplineId: 2, name: "Crimes contra a pessoa" },
    { id: 12, disciplineId: 3, name: "República Velha" },
  ];

  it("mede retenção das notas de evocação, por disciplina+tipo e por disciplina", () => {
    const typeByTopic = new Map([
      [10, "factual" as const],
      [11, "factual" as const],
    ]);
    const disciplineIdByTopic = new Map([
      [10, 1],
      [11, 2],
    ]);
    const measured = measureRetention(
      [
        ...rated(10, [1, 2, 2, 5]), // reteve 1 de 4
        ...rated(11, [4, 5, 3, 5]), // reteve 4 de 4
        rev({ topicId: 10, completed: true }), // sem nota: não conta
        rev({ topicId: 10, completed: false, recallRating: 5 }), // não concluída
      ],
      typeByTopic,
      disciplineIdByTopic,
      (id) => `disciplina-${id}`,
    );
    expect(measured.byLane.get("1:factual")).toMatchObject({
      retentionPct: 25,
      sampleSize: 4,
    });
    expect(measured.byLane.get("2:factual")).toMatchObject({
      retentionPct: 100,
      sampleSize: 4,
    });
    expect(measured.byDiscipline.get(1)).toMatchObject({
      retentionPct: 25,
      sampleSize: 4,
    });
    expect(measured.byDiscipline.get(2)).toMatchObject({
      retentionPct: 100,
      sampleSize: 4,
    });
  });

  it("retenção baixa soma reexposição e encurta; alta tira e alonga; amostra pequena não move", () => {
    const revisions = [
      rev({ topicId: 10 }),
      rev({ topicId: 11 }),
      rev({ topicId: 12 }),
      // 20 notas baixas em Administrativo (retenção 25% < 60%)
      ...rated(10, [...Array(15).fill(1), ...Array(5).fill(4)]),
      // 20 notas altas em Penal (retenção 100% > 85%)
      ...rated(11, Array(20).fill(5)),
      // Só 5 notas em História: abaixo da amostra mínima
      ...rated(12, Array(5).fill(1)),
    ];
    const result = prioritizeReviews(revisions, topics, disciplines, today, 25);
    const byTopic = new Map(
      result.queue.map((item) => [item.revision.topicId, item]),
    );

    const low = byTopic.get(10)!;
    expect(low.retention).toMatchObject({ sampleSize: 20 });
    expect(low.retention!.retentionPct).toBeCloseTo(25);
    expect(low.doseAdjusted).toBe(true);
    expect(low.dose?.reexposures).toBe(5); // factual base 4 + 1
    expect(low.dose?.spacingDays[0]).toBeLessThan(2);
    expect(low.doseReason).toContain("25%");
    expect(low.doseRationale).toContain("não garantia de retenção");

    const high = byTopic.get(11)!;
    expect(high.doseAdjusted).toBe(true);
    expect(high.dose?.reexposures).toBe(3); // factual base 4 − 1
    expect(high.doseReason).toContain("100%");
    expect(high.doseRationale).toContain("não garantia de retenção");

    const small = byTopic.get(12)!;
    expect(small.doseAdjusted).toBe(false);
    expect(small.dose?.reexposures).toBe(4);
    expect(small.doseReason).toContain(
      `amostra de ${5} revisões (< ${RETENTION_MIN_SAMPLE})`,
    );
    expect(small.doseRationale).toContain("não garantia de retenção");

    expect(result.session.doseComposition.adjustedCount).toBe(2);
  });

  it("dose ajustada ordena a sessão: retenção baixa entra na frente de item mais atrasado sem medida", () => {
    const revisions = [
      // Administrativo: 10 dias de atraso, retenção medida baixa (fator 5/4)
      rev({ topicId: 10, scheduledDate: "2026-11-08" }),
      // Penal: 11 dias de atraso, sem retenção medida (fator 1)
      rev({ topicId: 11, scheduledDate: "2026-11-07" }),
      ...rated(10, [...Array(15).fill(1), ...Array(5).fill(4)]),
    ];
    const result = prioritizeReviews(
      revisions,
      topics.slice(0, 2),
      disciplines.slice(0, 2),
      today,
      1,
    );
    expect(result.queue).toHaveLength(1);
    expect(result.queue[0].revision.topicId).toBe(10);
    // Ordena, não suprime: o outro continua em espera, cap intacto.
    expect(result.waiting.map((item) => item.revision.topicId)).toEqual([11]);
    expect(result.cap).toBe(1);
    expect(result.dueTotal).toBe(2);
  });

  it("sem nenhuma nota de evocação, dose é a base por tipo e a razão declara a ausência", () => {
    const result = prioritizeReviews(
      [rev({ topicId: 10 })],
      topics.slice(0, 1),
      disciplines.slice(0, 1),
      today,
      25,
    );
    const item = result.queue[0];
    expect(item.retention).toBeNull();
    expect(item.doseAdjusted).toBe(false);
    expect(item.dose?.reexposures).toBe(4);
    expect(item.doseRationale).toContain("Sem retenção medida");
  });
});

describe("F4 — doses diferentes por tipo compõem a fila mista", () => {
  it("factual, procedural e transferência entram com atividades/minutos próprios e a composição fecha com a fila", () => {
    const disciplines = [
      { id: 1, name: "Direito Constitucional", weight: 2 },
      { id: 2, name: "Tecnologia da Informação", weight: 2 },
      { id: 3, name: "Contabilidade Geral", weight: 1 },
      { id: 4, name: "Redação", weight: 1 },
    ];
    const topics = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: 100 + i,
        disciplineId: 1,
        name: `Garantias ${i}`,
        performance: { correctCount: 3, errorCount: 7 },
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        id: 200 + i,
        disciplineId: 2,
        name: `Redes ${i}`,
        performance: { correctCount: 3, errorCount: 7 },
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: 300 + i,
        disciplineId: 3,
        name: `Lançamentos ${i}`,
        performance: { correctCount: 3, errorCount: 7 },
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: 400 + i,
        disciplineId: 4,
        name: `Tema ${i}`,
        performance: { correctCount: 3, errorCount: 7 },
      })),
    ];
    const revisions = topics.map((t) =>
      rev({ topicId: t.id, scheduledDate: "2026-11-10" }),
    );
    const result = prioritizeReviews(revisions, topics, disciplines, today, 12);

    expect(result.queue).toHaveLength(12);
    const composition = result.session.doseComposition;
    expect(
      composition.byType.factual +
        composition.byType.procedural +
        composition.byType.transferencia,
    ).toBe(12);
    expect(composition.byType.procedural).toBeGreaterThan(0);
    expect(composition.byType.transferencia).toBeGreaterThan(0);
    expect(composition.byActivity.recuperacao).toBe(composition.byType.factual);
    expect(composition.byActivity.questao_variada).toBe(
      composition.byType.procedural,
    );
    expect(composition.byActivity.explicacao_do_erro).toBe(
      composition.byType.procedural,
    );
    expect(composition.byActivity.questao_nova).toBe(
      composition.byType.transferencia,
    );
    expect(composition.byActivity.discursiva).toBe(
      composition.byType.transferencia,
    );
    // Minutos da dose: factual 3, procedural 10, transferência 20.
    expect(composition.totalMinutes).toBe(
      composition.byType.factual * 3 +
        composition.byType.procedural * 10 +
        composition.byType.transferencia * 20,
    );

    const doseOf = (type: string) =>
      result.queue.find((item) => item.knowledgeType === type)?.dose;
    expect(doseOf("factual")).toMatchObject({
      activities: ["recuperacao"],
      reexposures: 4,
      spacingDays: [1, 3, 7, 16],
    });
    expect(doseOf("procedural")).toMatchObject({
      activities: ["questao_variada", "explicacao_do_erro"],
      reexposures: 3,
      spacingDays: [2, 5, 12],
    });
    expect(doseOf("transferencia")).toMatchObject({
      activities: ["questao_nova", "discursiva"],
      reexposures: 2,
      spacingDays: [4, 14],
    });
    // Distribuição segue por disciplina e ninguém some.
    expect(
      Object.values(result.session.distributionBySubject).reduce(
        (a, b) => a + b,
        0,
      ),
    ).toBe(12);
    expect(result.queue.length + result.waiting.length).toBe(19);
  });
});

describe("Revisions.tsx — dose visível na tela de revisões", () => {
  const source = readFileSync(
    path.join(process.cwd(), "client/src/pages/Revisions.tsx"),
    "utf8",
  );

  it("apresenta composição da dose, dose por item e razão do ajuste", () => {
    expect(source).toContain("doseComposition");
    expect(source).toContain("Composição da dose de hoje");
    expect(source).toContain("doseReason");
    expect(source).toContain("doseRationale");
    expect(source).toContain("não garantia de retenção");
    expect(source).toContain("knowledgeTypeSource");
  });

  it("nenhum nome vetado visível na tela nem na fila", () => {
    const queueSource = readFileSync(
      path.join(process.cwd(), "shared/reviewQueue.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/\bTEC\b/);
    expect(queueSource).not.toMatch(/\bTEC\b/);
  });
});
