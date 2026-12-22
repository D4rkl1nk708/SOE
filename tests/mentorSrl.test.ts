import { describe, expect, it } from "vitest";
import {
  buildReflectionProvocation,
  buildWeeklyPlan,
  confrontEstimateOutcomeForecast,
  correctAssumption,
  createNegotiableAgenda,
  proposePlanAdjustment,
  recordPlanDecision,
  replanOnContradiction,
} from "../shared/mentorSrl";

describe("P8/E1 estimativa × resultado × previsão com faixa e base", () => {
  it("confronta os três e nunca emite previsão como número seco", () => {
    const result = confrontEstimateOutcomeForecast({
      estimatePct: 80,
      outcomePct: 55,
      forecast: {
        lowPct: 48,
        highPct: 64,
        basisCount: 120,
        basisLabel: "questões das matérias do simulado, 30 dias",
      },
    });
    expect(result.verdict).toBe("estimativa_acima_do_resultado");
    expect(result.estimateErrorPp).toBe(25);
    expect(result.outcomeInsideForecast).toBe(true);
    expect(result.forecastUncertain).toBe(false);
    expect(result.text).toMatch(/faixa de 48% a 64%/);
    expect(result.text).toMatch(/base: 120 observações/);
  });

  it("base pequena declara incerteza em vez de fingir precisão", () => {
    const result = confrontEstimateOutcomeForecast({
      estimatePct: 50,
      outcomePct: 52,
      forecast: { lowPct: 40, highPct: 70, basisCount: 6, basisLabel: "simulados" },
    });
    expect(result.verdict).toBe("estimativa_alinhada");
    expect(result.forecastUncertain).toBe(true);
    expect(result.text).toMatch(/incerta/);
  });
});

describe("P8/C8 plano semanal viável e replanejamento por contradição", () => {
  it("backlog gigante não vira plano inviável: aloca até a capacidade e lista o resto", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      subject: `Matéria ${i}`,
      requestedMinutes: 600,
      priority: 40 - i,
    }));
    const plan = buildWeeklyPlan({ items, capacityMinutes: 900 });
    expect(plan.feasible).toBe(true);
    expect(plan.totalAllocatedMinutes).toBeLessThanOrEqual(900);
    expect(plan.totalAllocatedMinutes).toBe(900);
    // Nada some: toda matéria está alocada ou listada fora da semana.
    const accounted = new Set([
      ...plan.entries.map((e) => e.subject),
      ...plan.outsideWeek.map((e) => e.subject),
    ]);
    expect(accounted.size).toBe(40);
    expect(plan.outsideWeek[0].reason).toMatch(/capacidade/);
  });

  it("contradição move minutos dentro da mesma capacidade; sem contradição, plano intacto", () => {
    const plan = buildWeeklyPlan({
      capacityMinutes: 600,
      items: [
        { subject: "Português", requestedMinutes: 300, priority: 2 },
        { subject: "Contabilidade", requestedMinutes: 300, priority: 1 },
      ],
    });
    const calm = replanOnContradiction(plan, {
      subject: "Contabilidade",
      observedAccuracyPct: 62,
      expectedAccuracyPct: 65,
    });
    expect(calm.replanned).toBe(false);
    expect(calm.plan).toBe(plan);

    const moved = replanOnContradiction(
      plan,
      { subject: "Contabilidade", observedAccuracyPct: 35, expectedAccuracyPct: 65 },
      { shiftMinutes: 90 },
    );
    expect(moved.replanned).toBe(true);
    expect(moved.plan.totalAllocatedMinutes).toBe(600);
    expect(moved.plan.feasible).toBe(true);
    const contab = moved.plan.entries.find((e) => e.subject === "Contabilidade");
    expect(contab?.allocatedMinutes).toBe(390);
    expect(moved.reason).toMatch(/35% contra 65%/);
  });
});

describe("P8/E2 fechar o ciclo SRL com decisão registrada", () => {
  const gaps = [
    {
      subject: "Direito Constitucional",
      plannedMinutes: 240,
      actualMinutes: 120,
      accuracyPct: 45,
      targetAccuracyPct: 70,
    },
    {
      subject: "Português",
      plannedMinutes: 240,
      actualMinutes: 240,
      accuracyPct: 78,
      targetAccuracyPct: 75,
    },
  ];

  it("propõe ajuste a partir das lacunas, viável na capacidade", () => {
    const proposal = proposePlanAdjustment({ gaps, capacityMinutes: 480 });
    expect(proposal.proposedPlan.feasible).toBe(true);
    expect(proposal.rationale.join("\n")).toMatch(/Direito Constitucional/);
    const dc = proposal.proposedPlan.entries.find(
      (e) => e.subject === "Direito Constitucional",
    );
    const pt = proposal.proposedPlan.entries.find(
      (e) => e.subject === "Português",
    );
    expect((dc?.allocatedMinutes ?? 0)).toBeGreaterThan(pt?.allocatedMinutes ?? 0);
  });

  it("recusar mantém o plano atual; aceitar adota a proposta; decisão fica registrada", () => {
    const currentPlan = buildWeeklyPlan({
      capacityMinutes: 480,
      items: [{ subject: "Português", requestedMinutes: 480, priority: 1 }],
    });
    const proposal = proposePlanAdjustment({ gaps, capacityMinutes: 480 });

    const refused = recordPlanDecision({
      currentPlan,
      proposal,
      decision: "recusado",
      decidedAtIso: "2026-12-22T10:00:00-03:00",
    });
    expect(refused.effectivePlan).toBe(currentPlan);
    expect(refused.decision).toBe("recusado");
    expect(refused.decidedAtIso).toContain("2026-12-22");

    const accepted = recordPlanDecision({
      currentPlan,
      proposal,
      decision: "aceito",
      decidedAtIso: "2026-12-22T10:05:00-03:00",
    });
    expect(accepted.effectivePlan).toBe(proposal.proposedPlan);
  });
});

describe("P8/A4 agenda negociável: correção de premissa muda o estado", () => {
  it("corrigir minutos/dia recalcula a capacidade derivada e registra histórico", () => {
    const agenda = createNegotiableAgenda([
      { id: "minutos_por_dia", label: "Minutos por dia", value: 120, source: "declarado" },
      { id: "dias_por_semana", label: "Dias por semana", value: 5, source: "declarado" },
    ]);
    expect(agenda.derivedWeeklyCapacityMinutes).toBe(600);

    const { agenda: corrected, changed } = correctAssumption(agenda, {
      assumptionId: "minutos_por_dia",
      newValue: 90,
      atIso: "2026-12-22T09:00:00-03:00",
    });
    expect(changed).toBe(true);
    expect(corrected.derivedWeeklyCapacityMinutes).toBe(450);
    expect(corrected.history).toEqual([
      {
        assumptionId: "minutos_por_dia",
        from: 120,
        to: 90,
        atIso: "2026-12-22T09:00:00-03:00",
      },
    ]);
    // Original intacta (imutabilidade).
    expect(agenda.derivedWeeklyCapacityMinutes).toBe(600);
  });

  it("premissa inexistente não é inventada", () => {
    const agenda = createNegotiableAgenda([]);
    const { agenda: same, changed } = correctAssumption(agenda, {
      assumptionId: "inexistente",
      newValue: 10,
      atIso: "2026-12-22T09:00:00-03:00",
    });
    expect(changed).toBe(false);
    expect(same).toBe(agenda);
  });
});

describe("P8/A5 provocação expõe tensão e incerteza, sem veredito nem promessa", () => {
  it("escolhe a maior divergência, declara base e pergunta", () => {
    const provocation = buildReflectionProvocation([
      { label: "horas de Português", observed: 5, expected: 5, unit: "h", basisCount: 30 },
      { label: "acerto em Contabilidade", observed: 38, expected: 65, unit: "%", basisCount: 12 },
    ]);
    expect(provocation).not.toBeNull();
    expect(provocation?.tension).toMatch(/Contabilidade/);
    expect(provocation?.tension).toMatch(/abaixo do esperado/);
    expect(provocation?.uncertainty).toMatch(/base de 12/);
    expect(provocation?.question).toMatch(/\?$/);
    expect(provocation?.promisesOutcome).toBe(false);
    const all = `${provocation?.tension} ${provocation?.uncertainty} ${provocation?.question}`;
    expect(all).not.toMatch(/garant|promet|certamente vai|com certeza/i);
  });

  it("sem observações, não inventa tensão", () => {
    expect(buildReflectionProvocation([])).toBeNull();
  });
});
