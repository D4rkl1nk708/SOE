/** @vitest-environment node */
import { describe, expect, it } from "vitest";
import {
  calculateRevisionDates,
  estimateStabilityDays,
  getScheduleParams,
  intervalForRetentionTarget,
  nextReviewInterval,
  planRetentionAdjustments,
  predictedRetention,
  retentionLoadEstimate,
  sanitizeRetentionTarget,
} from "../shared/scheduling";
import {
  editalWeightFactor,
  examProximityFactor,
  prioritizeReviews,
} from "../shared/reviewQueue";
import {
  interleaveBlockReason,
  planSelectiveInterleave,
} from "../shared/confusable";
import {
  computeEditalCoverage,
  editalLearningRisk,
} from "../shared/editalCoverage";
import { buildMentorFullContext } from "../shared/mentorContext";

describe("M2 scheduler com retenção-alvo", () => {
  it("sanitiza alvo em fração ou percentual e rejeita fora da faixa", () => {
    expect(sanitizeRetentionTarget(0.85)).toBe(0.85);
    expect(sanitizeRetentionTarget(90)).toBe(0.9);
    expect(sanitizeRetentionTarget(0.5)).toBeNull();
    expect(sanitizeRetentionTarget(99)).toBeNull();
    expect(sanitizeRetentionTarget("x")).toBeNull();
    expect(sanitizeRetentionTarget(undefined)).toBeNull();
  });

  it("settings antigos sem a chave caem no padrão sem mudar a geração clássica", () => {
    const legacy = getScheduleParams({ revisionIntervalDays: 25 });
    expect(legacy.retentionTarget).toBe(0.9);
    const withTarget = getScheduleParams({ retentionTarget: 85 });
    expect(withTarget.retentionTarget).toBe(0.85);
    const study = new Date(2026, 0, 1, 12);
    expect(calculateRevisionDates(study, legacy)).toEqual(
      calculateRevisionDates(study, withTarget),
    );
  });

  it("alvo maior encurta o intervalo e a curva prevista cruza o alvo", () => {
    const at85 = intervalForRetentionTarget(30, 0.85);
    const at90 = intervalForRetentionTarget(30, 0.9);
    expect(at90).toBeLessThan(at85);
    expect(predictedRetention(at90, 30)).toBeCloseTo(0.9, 1);
    expect(predictedRetention(0, 30)).toBe(1);
    expect(intervalForRetentionTarget(1, 0.97)).toBeGreaterThanOrEqual(3);
  });

  it("prova próxima encurta o intervalo para caber antes dela", () => {
    const far = nextReviewInterval({
      stabilityDays: 60,
      retentionTarget: 0.85,
    });
    const near = nextReviewInterval({
      stabilityDays: 60,
      retentionTarget: 0.85,
      daysUntilExam: 10,
    });
    expect(near.intervalDays).toBeLessThan(far.intervalDays);
    expect(near.intervalDays).toBeLessThanOrEqual(9);
    expect(near.cappedByExam).toBe(true);
    expect(near.explanation).toContain("antes da prova");
  });

  it("estabilidade sem histórico é declarada não medida", () => {
    const empty = estimateStabilityDays({});
    expect(empty.measured).toBe(false);
    const measured = estimateStabilityDays({
      correctRecallDays: ["2026-01-01", "2026-01-20", "2026-02-25"],
      accuracy: 0.8,
    });
    expect(measured.measured).toBe(true);
    expect(measured.spacedRecalls).toBe(3);
    expect(measured.stabilityDays).toBeGreaterThan(empty.stabilityDays);
    const lapsed = estimateStabilityDays({
      correctRecallDays: ["2026-01-01", "2026-01-20", "2026-02-25"],
      accuracy: 0.8,
      lapses: 3,
    });
    expect(lapsed.stabilityDays).toBeLessThan(measured.stabilityDays);
  });

  it("custo carga x retenção: 90% pede mais revisões/dia que 85% e estoura teto baixo", () => {
    const stabilities = Array.from({ length: 60 }, () => 20);
    const at85 = retentionLoadEstimate({
      stabilityDaysList: stabilities,
      retentionTarget: 0.85,
      dailyCap: 25,
      backlog: 100,
    });
    const at90 = retentionLoadEstimate({
      stabilityDaysList: stabilities,
      retentionTarget: 0.9,
      dailyCap: 2,
      backlog: 100,
    });
    expect(at90.reviewsPerDay).toBeGreaterThan(at85.reviewsPerDay);
    expect(at90.minutesPerDay).toBeGreaterThan(at85.minutesPerDay);
    expect(at90.overCap).toBe(true);
    expect(at85.overCap).toBe(false);
    expect(at85.backlogDays).toBe(4);
    expect(at90.explanation).toContain("acima do teto");
  });

  it("migração só propõe mover pendente futura: nada apagado, passado intacto, idempotente", () => {
    const revisions = [
      { id: 1, topicId: 10, scheduledDate: "2026-03-01", completed: false },
      { id: 2, topicId: 10, scheduledDate: "2026-04-01", completed: false },
      { id: 3, topicId: 11, scheduledDate: "2026-01-01", completed: true },
      { id: 4, topicId: 12, scheduledDate: "2026-01-05", completed: false },
      { id: 5, topicId: 13, scheduledDate: "2026-03-10", ignored: true },
      { id: 6, topicId: 14, scheduledDate: "2026-03-10", completed: false },
    ];
    const proposals = planRetentionAdjustments({
      revisions,
      stabilityByTopic: new Map([
        [10, 30],
        [11, 30],
        [12, 30],
        [13, 30],
      ]),
      retentionTarget: 0.9,
      today: "2026-02-01",
    });
    // Só a próxima pendente futura do tópico 10; 11 concluída, 12 vencida,
    // 13 ignorada e 14 sem estabilidade ficam como estão.
    expect(proposals.map((p) => p.id)).toEqual([1]);
    expect(proposals[0].from).toBe("2026-03-01");
    expect(proposals[0].to).toBe("2026-03-03");

    const applied = revisions.map((revision) => {
      const proposal = proposals.find((p) => p.id === revision.id);
      return proposal ? { ...revision, scheduledDate: proposal.to } : revision;
    });
    expect(applied).toHaveLength(revisions.length);
    expect(
      planRetentionAdjustments({
        revisions: applied,
        stabilityByTopic: new Map([[10, 30]]),
        retentionTarget: 0.9,
        today: "2026-02-01",
      }),
    ).toEqual([]);
  });
});

describe("M2 prioridade peso no edital x proximidade da prova", () => {
  const today = new Date(2026, 1, 1);
  const topics = [
    {
      id: 10,
      disciplineId: 1,
      performance: { correctCount: 5, errorCount: 5 },
    },
    {
      id: 11,
      disciplineId: 1,
      performance: { correctCount: 5, errorCount: 5 },
    },
  ];
  const disciplines = [{ id: 1, weight: 1 }];
  const revisions = [
    {
      id: 1,
      topicId: 10,
      type: "revision" as const,
      scheduledDate: "2026-02-01",
      completed: false,
      ignored: false,
    },
    {
      id: 2,
      topicId: 11,
      type: "revision" as const,
      scheduledDate: "2026-02-01",
      completed: false,
      ignored: false,
    },
  ];

  it("sem edital nem prova, fatores valem 1 e a ordem é a de antes", () => {
    expect(examProximityFactor(null)).toBe(1);
    expect(examProximityFactor(120)).toBe(1);
    expect(editalWeightFactor(null)).toBe(1);
    const result = prioritizeReviews(revisions, topics, disciplines, today, 25);
    expect(result.queue.map((item) => item.revision.id)).toEqual([1, 2]);
    expect(result.queue[0].examProximity).toBe(1);
  });

  it("tópico de maior peso no edital sobe, com motivo legível", () => {
    const result = prioritizeReviews(
      revisions,
      topics,
      disciplines,
      today,
      25,
      {
        editalWeightByTopic: new Map([[11, 0.4]]),
        daysUntilExam: 14,
      },
    );
    expect(result.queue[0].revision.id).toBe(2);
    expect(result.queue[0].priorityReason).toContain("peso de 40% no edital");
    expect(result.queue[0].priorityReason).toContain("prova em 14 dias");
    expect(examProximityFactor(7)).toBeGreaterThan(examProximityFactor(60));
    expect(examProximityFactor(0)).toBeLessThanOrEqual(2.2);
  });
});

describe("M3 intercalação seletiva", () => {
  const candidates = [
    {
      id: 1,
      name: "Anulação e revogação de atos administrativos",
      disciplineId: 1,
      attempts: 20,
    },
    {
      id: 2,
      name: "Revogação de ato administrativo",
      disciplineId: 1,
      attempts: 15,
    },
    {
      id: 3,
      name: "Vocabulário jurídico essencial",
      disciplineId: 1,
      attempts: 30,
    },
    { id: 4, name: "Competência administrativa", disciplineId: 1, attempts: 0 },
    {
      id: 5,
      name: "Definição de ato administrativo",
      disciplineId: 1,
      attempts: 10,
      kind: "definition" as const,
    },
  ];

  it("bloqueia vocabulário/definição e primeiro contato", () => {
    expect(interleaveBlockReason(candidates[2])).toContain("em bloco");
    expect(interleaveBlockReason(candidates[3])).toContain("Primeiro contato");
    expect(interleaveBlockReason(candidates[4])).toContain("em bloco");
    expect(interleaveBlockReason(candidates[0])).toBeNull();
  });

  it("mistura só o par confundível e explica a mistura", () => {
    const plan = planSelectiveInterleave(candidates);
    expect(plan.mode).toBe("mixed");
    expect(plan.pairs).toHaveLength(1);
    expect([plan.pairs[0].a, plan.pairs[0].b]).toEqual([1, 2]);
    expect(plan.blocked.map((item) => item.id).sort()).toEqual([3, 4, 5]);
    expect(plan.explanation).toContain("treinar a decisão");
    expect(plan.explanation).toContain("fora da mistura");
    expect(plan.pairs[0].reason).toContain("banca troca");
  });

  it("sem par confundível, modo bloqueado com explicação honesta", () => {
    const plan = planSelectiveInterleave([
      { id: 1, name: "Crase", disciplineId: 1, attempts: 10 },
      { id: 2, name: "Probabilidade", disciplineId: 1, attempts: 10 },
    ]);
    expect(plan.mode).toBe("blocked");
    expect(plan.pairs).toEqual([]);
    expect(plan.explanation).toContain("não ajuda");
  });

  it("contraste de tipo de questão entra para tema parecido", () => {
    const plan = planSelectiveInterleave([
      {
        id: 1,
        name: "Licitação dispensa e inexigibilidade",
        disciplineId: 1,
        attempts: 10,
        questionType: "certo/errado",
      },
      {
        id: 2,
        name: "Licitação contratos administrativos",
        disciplineId: 1,
        attempts: 10,
        questionType: "caso concreto",
      },
    ]);
    expect(plan.pairs).toHaveLength(1);
    expect(plan.pairs[0].reason).toContain("formatos diferentes");
  });
});

describe("M5 cobertura do edital como risco", () => {
  const disciplines = [{ id: 1, name: "Direito Administrativo" }];
  const topics = [
    {
      id: 10,
      name: "Atos administrativos",
      disciplineId: 1,
      performance: { correctCount: 2, errorCount: 8, questionsResolved: 10 },
    },
    {
      id: 11,
      name: "Licitações",
      disciplineId: 1,
      performance: { correctCount: 0, errorCount: 0, questionsResolved: 0 },
    },
  ];
  const rows = [
    {
      id: "r1",
      discipline: "Direito Administrativo",
      topic: "Atos administrativos",
      completed: true,
      topicIds: [10],
      incidencia: 0.1,
    },
    {
      id: "r2",
      discipline: "Direito Administrativo",
      topic: "Licitações",
      completed: false,
      topicIds: [11],
      incidencia: 0.3,
    },
    {
      id: "r3",
      discipline: "Direito Administrativo",
      topic: "Contratos",
      completed: false,
      incidencia: 20,
    },
    {
      id: "r4",
      discipline: "Direito Administrativo",
      topic: "Servidores",
      completed: false,
      quantidade: 12,
    },
  ];

  it("nunca testado é risco separado de fraco, com % testado e ponderado", () => {
    const coverage = computeEditalCoverage(rows, topics, disciplines);
    expect(coverage.totals.rowsTested).toBe(2);
    expect(coverage.totals.rowsNeverTested).toBe(2);
    expect(coverage.totals.testedPercent).toBe(50);
    // Incidência: testado 0.1 de 0.1+0.3+0.2 = 17%.
    expect(coverage.totals.weightedTestedPercent).toBe(17);
    expect(coverage.totals.riskLevel).toBe("medio");
    // Maior incidência primeiro; o fraco medido (r1) não entra na lista.
    expect(coverage.neverTestedRows.map((row) => row.rowId)).toEqual([
      "r2",
      "r3",
    ]);
    const block = coverage.blocks[0];
    expect(block.neverTestedTopics).toEqual(["Licitações", "Contratos"]);
    expect(block.accuracy).toBe(20);
  });

  it("resumo de risco explica que nunca testado não é fraqueza medida", () => {
    const risk = editalLearningRisk(rows, topics, disciplines);
    expect(risk.explanation).toContain("50% do edital já foi testado");
    expect(risk.explanation).toContain("risco, não fraqueza medida");
    expect(risk.topNeverTested[0].topic).toBe("Licitações");
    expect(editalLearningRisk([], [], []).explanation).toContain(
      "Sem edital importado",
    );
  });

  it("mentorContext expõe % testado e nunca testadas de forma aditiva", () => {
    const context = buildMentorFullContext({
      now: Date.parse("2026-12-18T12:00:00"),
      settings: {
        activeExamId: "exam-1",
        exams: [
          {
            id: "exam-1",
            name: "Concurso Analista",
            date: "2027-01-17",
            editalRows: rows,
          },
        ],
      },
      topics,
      disciplines,
    } as any);
    expect(context.edital?.testedPercent).toBe(50);
    expect(context.edital?.rowsNeverTested).toBe(2);
    expect(context.edital?.neverTestedTop[0]).toContain("Licitações");
    expect(context.promptBlock).toContain("Risco de cobertura do edital");
    expect(context.promptBlock).toContain("não afirme domínio");
    expect(context.sources.find((s) => s.id === "edital")?.detail).toContain(
      "50% do edital já testado",
    );
  });
});
