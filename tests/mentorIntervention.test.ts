import { describe, it, expect } from "vitest";
import {
  assessReadiness,
  assessWhen,
  boundaryOrderingHint,
  chooseDeliveryForm,
  choosePedagogicalAction,
  classifyNeed,
  compareOutcomes,
  decideIntervention,
  intensityBand,
  marginalGain,
  missedOpportunityRecall,
  outcomeTier,
  rankCandidates,
  scoreOutcome,
  selectSignal,
  summarizeOutcomes,
  summarizeResponseMemory,
  sustainedEffect,
  timeToResumeMs,
  timingStatsByType,
  timingStatsOverall,
  type MentorInterventionCandidate,
  type MentorInterventionRecord,
  type MentorOutcomeObservation,
  type MentorResponseRecord,
} from "../shared/mentorIntervention";

// Fixtures 100% sintéticas. Nenhum dado do banco pessoal.

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 12, 0, 0);

function candidate(
  overrides: Partial<MentorInterventionCandidate> = {},
): MentorInterventionCandidate {
  return {
    id: "cand-1",
    signalType: "revisao_vencida",
    needSignals: { daysOverdue: 10, lossRisk: 0.7, mastery: 0.4 },
    readiness: { evidenceStrength: 0.8, daysSinceSignal: 2 },
    boundary: "fronteira",
    gain: { expectedGain: 0.8, baselineGain: 0.2, attentionMinutes: 5 },
    ...overrides,
  };
}

function record(
  overrides: Partial<MentorInterventionRecord> = {},
): MentorInterventionRecord {
  return {
    id: "rec-1",
    signalType: "revisao_vencida",
    need: "risco",
    intensityBand: "media",
    deliveredAt: T0,
    ...overrides,
  };
}

describe("B2 — taxonomia necessidade × intensidade", () => {
  it("dependência quando o próximo passo depende do conteúdo", () => {
    const a = classifyNeed({ blocksNextStep: true, mastery: 0.2 });
    expect(a.need).toBe("dependencia");
    expect(a.intensityBand).toBe("forte");
    expect(a.scores.dependencia).toBeGreaterThan(a.scores.oportunidade);
  });

  it("bloqueio com tentativas e erros seguidos", () => {
    const a = classifyNeed({ stuckAttempts: 4, errorStreak: 3 });
    expect(a.need).toBe("bloqueio");
    expect(a.reasons.join(" ")).toContain("tentativas");
  });

  it("risco com esquecimento, atraso e prazo", () => {
    const a = classifyNeed({
      lossRisk: 0.9,
      daysOverdue: 21,
      daysToDeadline: 5,
      mastery: 0.3,
    });
    expect(a.need).toBe("risco");
    expect(a.intensity).toBeGreaterThan(0.66);
  });

  it("oportunidade com ganho alto e sem urgência", () => {
    const a = classifyNeed({ opportunityGain: 0.9, mastery: 0.8 });
    expect(a.need).toBe("oportunidade");
  });

  it("sem sinal medido: oportunidade leve, nunca ausência de fala", () => {
    const a = classifyNeed({});
    expect(a.need).toBe("oportunidade");
    expect(a.intensity).toBeGreaterThan(0);
    expect(a.intensityBand).toBe("leve");
  });

  it("bandas de intensidade saturam fora da faixa", () => {
    expect(intensityBand(-1)).toBe("leve");
    expect(intensityBand(0.5)).toBe("media");
    expect(intensityBand(2)).toBe("forte");
    expect(classifyNeed({ lossRisk: 99 }).intensity).toBeLessThanOrEqual(1);
  });
});

describe("B1 — rotulagem e taxa de prematuridade por tipo", () => {
  const records = [
    record({ id: "1", timingLabel: "cedo" }),
    record({ id: "2", timingLabel: "cedo" }),
    record({ id: "3", timingLabel: "na_janela" }),
    record({ id: "4", timingLabel: "nao_precisava", intensityBand: "forte" }),
    record({ id: "5" }), // sem rótulo: não entra no denominador
    record({
      id: "6",
      signalType: "erro_repetido",
      timingLabel: "tarde",
    }),
  ];

  it("prematuridade por tipo usa só os rotulados", () => {
    const stats = timingStatsByType(records);
    const revisao = stats.find((s) => s.signalType === "revisao_vencida")!;
    expect(revisao.delivered).toBe(5);
    expect(revisao.labeled).toBe(4);
    expect(revisao.prematurityRate).toBeCloseTo(0.5);
    expect(revisao.unnecessaryRate).toBeCloseTo(0.25);
    expect(revisao.strongShare).toBeCloseTo(0.2);
    const erro = stats.find((s) => s.signalType === "erro_repetido")!;
    expect(erro.latenessRate).toBe(1);
    expect(erro.prematurityRate).toBe(0);
  });

  it("sem rótulo nenhum: taxa null (sem dado ≠ zero)", () => {
    const stats = timingStatsOverall([record({}), record({ id: "x" })]);
    expect(stats.prematurityRate).toBeNull();
    expect(stats.labeled).toBe(0);
  });
});

describe("B6 — prontidão e janela aceitável (só métrica)", () => {
  it("estados por evidência, idade e prazo", () => {
    expect(
      assessReadiness({ evidenceStrength: 0.1, daysSinceSignal: 0 }).state,
    ).toBe("nao_pronto");
    expect(
      assessReadiness({ evidenceStrength: 0.45, daysSinceSignal: 1 }).state,
    ).toBe("emergindo");
    expect(
      assessReadiness({ evidenceStrength: 0.9, daysSinceSignal: 2 }).state,
    ).toBe("pronto");
    expect(
      assessReadiness({ evidenceStrength: 0.9, daysSinceSignal: 30 }).state,
    ).toBe("janela_aceitavel");
    expect(
      assessReadiness({
        evidenceStrength: 0.9,
        daysSinceSignal: 30,
        daysToDeadline: -1,
      }).state,
    ).toBe("passou_da_janela");
  });

  it("é métrica: metricOnly e ajuste de ordenação limitado", () => {
    for (const evidenceStrength of [0, 0.5, 1]) {
      const r = assessReadiness({ evidenceStrength, daysSinceSignal: 90 });
      expect(r.metricOnly).toBe(true);
      expect(Math.abs(r.orderingHint)).toBeLessThanOrEqual(0.05);
    }
  });
});

describe("B3 — When/How separados e recall de oportunidade perdida", () => {
  it("When não conhece forma; prematuridade histórica só rebaixa o escore", () => {
    const clean = assessWhen({
      readiness: { evidenceStrength: 0.8, daysSinceSignal: 1 },
      boundary: "fronteira",
    });
    const early = assessWhen({
      readiness: { evidenceStrength: 0.8, daysSinceSignal: 1 },
      boundary: "fronteira",
      timingHistory: [
        record({ id: "a", timingLabel: "cedo" }),
        record({ id: "b", timingLabel: "cedo" }),
      ],
    });
    expect(early.timingScore).toBeLessThan(clean.timingScore);
    expect(early.timingScore).toBeGreaterThan(0.3); // reordena, não zera
    expect("form" in early).toBe(false);
  });

  it("recall: antecipado / (antecipado + perdido)", () => {
    const recall = missedOpportunityRecall([
      { studentAsked: true, mentorAnticipated: true },
      { studentAsked: false, mentorAnticipated: true },
      { studentAsked: true, mentorAnticipated: false },
      { studentAsked: true, mentorAnticipated: false },
      { studentAsked: false, mentorAnticipated: false },
    ]);
    expect(recall.opportunities).toBe(4);
    expect(recall.missed).toBe(2);
    expect(recall.recall).toBeCloseTo(0.5);
    expect(missedOpportunityRecall([]).recall).toBeNull();
  });
});

describe("A3 — fronteira de tarefa ordena, nunca veta", () => {
  it("ajuste limitado e fronteira acima de meio", () => {
    expect(boundaryOrderingHint("fronteira")).toBeGreaterThan(
      boundaryOrderingHint("meio"),
    );
    for (const b of [
      "inicio",
      "meio",
      "fronteira",
      "fim",
      "fora_de_sessao",
    ] as const) {
      expect(Math.abs(boundaryOrderingHint(b))).toBeLessThanOrEqual(0.06);
    }
  });

  it("sinal único no meio da tarefa continua selecionado", () => {
    const decision = decideIntervention([candidate({ boundary: "meio" })]);
    expect(decision.willSpeak).toBe(true);
    expect(decision.selection.selectedId).toBe("cand-1");
  });

  it("entre comparáveis, fronteira vem antes de meio", () => {
    const ranking = rankCandidates([
      candidate({ id: "meio", boundary: "meio" }),
      candidate({ id: "fronteira", boundary: "fronteira" }),
    ]);
    expect(ranking[0].candidate.id).toBe("fronteira");
    expect(ranking).toHaveLength(2);
  });
});

describe("B7/B8 — desfecho hierárquico, vários dias, tempo até retomar", () => {
  const base: MentorOutcomeObservation = {
    studiedTopic: false,
    laterUnaidedCorrect: null,
    deliveredAt: T0,
  };

  it("acerto sem ajuda manda sobre qualquer engajamento", () => {
    const learned: MentorOutcomeObservation = {
      ...base,
      studiedTopic: true,
      laterUnaidedCorrect: true,
    };
    const engagedOnly: MentorOutcomeObservation = {
      ...base,
      engaged: true,
      resumedAt: T0 + 60_000,
      effectByDay: [{ dayOffset: 7, correctRate: 1 }],
    };
    expect(outcomeTier(learned)).toBe("acerto_sem_ajuda");
    expect(compareOutcomes(learned, engagedOnly)).toBeGreaterThan(0);
    // Mesmo o melhor engajamento não cruza a faixa do acerto sem ajuda.
    expect(scoreOutcome(engagedOnly).score).toBeLessThan(
      scoreOutcome({ ...base, laterUnaidedCorrect: true }).score,
    );
  });

  it("hierarquia completa de níveis", () => {
    expect(
      outcomeTier({ ...base, studiedTopic: true, aidedCorrect: true }),
    ).toBe("estudou_e_acertou_com_ajuda");
    expect(outcomeTier({ ...base, studiedTopic: true })).toBe("estudou");
    expect(outcomeTier({ ...base, engaged: true })).toBe("engajou");
    expect(outcomeTier(base)).toBe("sem_desfecho");
    expect(
      outcomeTier({ ...base, studiedTopic: true, laterUnaidedCorrect: false }),
    ).toBe("errou_sem_ajuda");
  });

  it("efeito sustentado pesa dias distantes; tempo até retomar", () => {
    const fading: MentorOutcomeObservation = {
      ...base,
      effectByDay: [
        { dayOffset: 0, correctRate: 1 },
        { dayOffset: 7, correctRate: 0 },
      ],
    };
    const sustained: MentorOutcomeObservation = {
      ...base,
      effectByDay: [
        { dayOffset: 0, correctRate: 0 },
        { dayOffset: 7, correctRate: 1 },
      ],
    };
    expect(sustainedEffect(sustained)!).toBeGreaterThan(
      sustainedEffect(fading)!,
    );
    expect(sustainedEffect(base)).toBeNull();
    expect(timeToResumeMs({ ...base, resumedAt: T0 + 2 * DAY })).toBe(2 * DAY);
    expect(timeToResumeMs(base)).toBeNull();
    expect(timeToResumeMs({ ...base, resumedAt: T0 - 1 })).toBeNull();
  });

  it("resumo: taxa sem ajuda, mediana de retomada, efeito médio", () => {
    const summary = summarizeOutcomes([
      {
        ...base,
        studiedTopic: true,
        laterUnaidedCorrect: true,
        resumedAt: T0 + DAY,
        effectByDay: [{ dayOffset: 3, correctRate: 0.8 }],
      },
      {
        ...base,
        studiedTopic: true,
        laterUnaidedCorrect: false,
        resumedAt: T0 + 3 * DAY,
      },
      { ...base, engaged: true },
    ]);
    expect(summary.unaidedCorrectRate).toBeCloseTo(0.5);
    expect(summary.medianTimeToResumeMs).toBe(2 * DAY);
    expect(summary.meanSustainedEffect).toBeCloseTo(0.8);
    expect(summary.byTier.acerto_sem_ajuda).toBe(1);
  });
});

describe("B5 — ação pedagógica explícita e ganho marginal", () => {
  it("ação explícita por necessidade e sinais", () => {
    expect(choosePedagogicalAction({ need: "risco" })).toBe("propor_revisao");
    expect(choosePedagogicalAction({ need: "bloqueio" })).toBe(
      "reparar_conceito",
    );
    expect(choosePedagogicalAction({ need: "oportunidade" })).toBe("avancar");
    expect(
      choosePedagogicalAction({
        need: "dependencia",
        misconceptionDetected: true,
      }),
    ).toBe("reparar_conceito");
    expect(
      choosePedagogicalAction({ need: "oportunidade", correctButUnsure: true }),
    ).toBe("pedir_justificativa");
    expect(choosePedagogicalAction({ need: "risco", offTrack: true })).toBe(
      "refocalizar",
    );
  });

  it("ganho marginal ordena concorrentes e pode ser negativo sem suprimir", () => {
    const high = marginalGain({
      expectedGain: 0.9,
      baselineGain: 0.1,
      attentionMinutes: 2,
    });
    const low = marginalGain({
      expectedGain: 0.5,
      baselineGain: 0.45,
      attentionMinutes: 10,
    });
    expect(high).toBeGreaterThan(low);
    expect(
      marginalGain({
        expectedGain: 0.2,
        baselineGain: 0.8,
        attentionMinutes: 5,
      }),
    ).toBeLessThan(0);

    const ranking = rankCandidates([
      candidate({
        id: "fraco",
        gain: { expectedGain: 0.2, baselineGain: 0.8, attentionMinutes: 30 },
      }),
      candidate({
        id: "forte",
        gain: { expectedGain: 0.95, baselineGain: 0.05, attentionMinutes: 2 },
      }),
    ]);
    expect(ranking[0].candidate.id).toBe("forte");
    expect(ranking.map((r) => r.candidate.id)).toContain("fraco");
    expect(ranking.every((r) => r.speakable)).toBe(true);
  });
});

describe("A9 — memória de resposta por tipo/contexto", () => {
  const responses: MentorResponseRecord[] = [
    {
      signalType: "revisao_vencida",
      contextKey: "manha",
      response: "aceitou",
      form: "lote_viavel",
      at: T0,
    },
    {
      signalType: "revisao_vencida",
      contextKey: "manha",
      response: "aceitou",
      form: "lote_viavel",
      at: T0 + DAY,
    },
    {
      signalType: "revisao_vencida",
      contextKey: "noite",
      response: "resistiu",
      at: T0,
    },
    { signalType: "erro_repetido", response: "ignorou", at: T0 },
  ];

  it("prior por tipo e contexto; forma preferida aprendida", () => {
    const manha = summarizeResponseMemory(
      responses,
      "revisao_vencida",
      "manha",
    );
    expect(manha.prior).toBe(1);
    expect(manha.preferredForm).toBe("lote_viavel");
    const noite = summarizeResponseMemory(
      responses,
      "revisao_vencida",
      "noite",
    );
    expect(noite.prior).toBe(-1);
    const semHistorico = summarizeResponseMemory(responses, "simulado");
    expect(semHistorico.prior).toBe(0);
    expect(semHistorico.total).toBe(0);
  });

  it("negociou/corrigiu não contam como rejeição ao tema", () => {
    const memory = summarizeResponseMemory(
      [
        { signalType: "x", response: "negociou", at: T0 },
        { signalType: "x", response: "corrigiu", at: T0 },
      ],
      "x",
    );
    expect(memory.prior).toBeGreaterThan(-0.2);
    expect(memory.counts.corrigiu).toBe(1);
  });

  it("preferência explícita vence o prior aprendido", () => {
    const ranking = rankCandidates([candidate()], {
      responseMemory: [
        { signalType: "revisao_vencida", response: "aceitou", at: T0 },
      ],
      explicitPreferences: [{ signalType: "revisao_vencida", weight: -1 }],
    });
    expect(ranking[0].adjustments.responsePrior).toBe(0);
    expect(ranking[0].adjustments.explicitPreference).toBeLessThan(0);
  });
});

describe("A6/A8 — duas etapas auditáveis, seleção separada da forma", () => {
  it("etapa 1 seleciona sem forma; etapa 2 formata sem reabrir seleção", () => {
    const candidates = [
      candidate({ id: "a" }),
      candidate({
        id: "b",
        signalType: "erro_repetido",
        needSignals: { stuckAttempts: 4, errorStreak: 4 },
      }),
    ];
    const selection = selectSignal(candidates);
    expect(selection.stage).toBe("selecao");
    expect(selection.ranking).toHaveLength(2);
    const selected = selection.ranking[0];
    const delivery = chooseDeliveryForm(selected);
    expect(delivery.stage).toBe("entrega");
    expect(delivery.candidateId).toBe(selected.candidate.id);
    expect(delivery.how.action).toBeTruthy();
    // Mudar preferência de formato não muda quem foi selecionado.
    const withFormPref = decideIntervention(candidates, {
      explicitPreferences: [
        {
          signalType: selected.candidate.signalType,
          weight: 0,
          preferredForm: "pergunta_curta",
        },
      ],
    });
    expect(withFormPref.delivery?.how.form).toBe("pergunta_curta");
    expect(withFormPref.selection.selectedId).toBe(selection.selectedId);
  });

  it("sem candidato: não fala porque não há o quê, não por supressão", () => {
    const decision = decideIntervention([]);
    expect(decision.willSpeak).toBe(false);
    expect(decision.selection.selectedId).toBeNull();
    expect(decision.delivery).toBeNull();
  });
});

describe("ANTI-SUPRESSÃO — rótulo/preferência nunca cala o Mentor", () => {
  it("100 rótulos 'cedo' + 'nao_precisava': sinal único continua falando", () => {
    const history: MentorInterventionRecord[] = Array.from(
      { length: 100 },
      (_, i) =>
        record({
          id: `h-${i}`,
          timingLabel: i % 2 === 0 ? "cedo" : "nao_precisava",
        }),
    );
    const decision = decideIntervention([candidate()], {
      timingHistory: history,
    });
    expect(decision.willSpeak).toBe(true);
    expect(decision.selection.selectedId).toBe("cand-1");
    expect(decision.delivery).not.toBeNull();
    const ranked = decision.selection.ranking[0];
    expect(ranked.speakable).toBe(true);
    expect(ranked.score).toBeGreaterThan(0);
  });

  it("preferência negativa máxima + resistência total: reordena/reformata, não remove", () => {
    const responses: MentorResponseRecord[] = Array.from(
      { length: 50 },
      (_, i) => ({
        signalType: "revisao_vencida",
        response: i % 2 === 0 ? ("resistiu" as const) : ("ignorou" as const),
        at: T0 + i,
      }),
    );
    const context = {
      responseMemory: responses,
      explicitPreferences: [{ signalType: "revisao_vencida", weight: -1 }],
      timingHistory: Array.from({ length: 50 }, (_, i) =>
        record({ id: `t-${i}`, timingLabel: "cedo" as const }),
      ),
    };
    const decision = decideIntervention(
      [
        candidate({ id: "rejeitado", boundary: "meio" }),
        candidate({
          id: "outro",
          signalType: "simulado",
          needSignals: { opportunityGain: 0.4, mastery: 0.6 },
        }),
      ],
      context,
    );
    // Todos os candidatos permanecem na fila, todos faláveis, escore > 0.
    expect(decision.selection.ranking).toHaveLength(2);
    expect(decision.selection.ranking.every((r) => r.speakable)).toBe(true);
    expect(decision.selection.ranking.every((r) => r.score > 0)).toBe(true);
    expect(decision.willSpeak).toBe(true);

    // E sozinho, o tipo rejeitado ainda é selecionado e entregue —
    // em formato leve (reformata), nunca em silêncio.
    const alone = decideIntervention(
      [candidate({ id: "rejeitado", boundary: "meio" })],
      context,
    );
    expect(alone.willSpeak).toBe(true);
    expect(alone.delivery?.how.form).toBe("pergunta_curta");
  });

  it("nenhum ajuste passa do teto: histórico não derruba sinal forte a zero", () => {
    const ranking = rankCandidates([candidate()], {
      timingHistory: [record({ timingLabel: "cedo" })],
      explicitPreferences: [{ signalType: "revisao_vencida", weight: -5 }],
    });
    const r = ranking[0];
    expect(Math.abs(r.adjustments.explicitPreference)).toBeLessThanOrEqual(
      0.12,
    );
    expect(Math.abs(r.adjustments.responsePrior)).toBeLessThanOrEqual(0.12);
    expect(r.score).toBeGreaterThan(0.2);
  });

  it("ranking preserva exatamente os candidatos de entrada, em qualquer histórico", () => {
    const candidates = [
      candidate({ id: "1" }),
      candidate({ id: "2", signalType: "erro_repetido", boundary: "meio" }),
      candidate({
        id: "3",
        signalType: "simulado",
        readiness: { evidenceStrength: 0, daysSinceSignal: 365 },
        gain: { expectedGain: 0, baselineGain: 1, attentionMinutes: 60 },
      }),
    ];
    const ranking = rankCandidates(candidates, {
      explicitPreferences: [
        { signalType: "revisao_vencida", weight: -1 },
        { signalType: "erro_repetido", weight: -1 },
        { signalType: "simulado", weight: -1 },
      ],
    });
    expect(ranking.map((r) => r.candidate.id).sort()).toEqual(["1", "2", "3"]);
    expect(ranking.every((r) => r.speakable && r.score > 0)).toBe(true);
  });
});
