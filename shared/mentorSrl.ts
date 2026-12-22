/**
 * Fechar o ciclo SRL, calibração, plano semanal viável, agenda negociável e
 * provocação honesta (P8: E1, E2, C8, A4, A5).
 *
 * Mecanismos:
 * - E1: estimativa do aluno × resultado × previsão do modelo, com a previsão
 *   sempre como FAIXA + BASE (quantas observações a sustentam). Número seco
 *   de previsão nunca é emitido; base pequena é declarada como incerteza.
 * - E2: fechar o ciclo propondo ajuste concreto do plano e REGISTRANDO a
 *   decisão do aluno (aceito/recusado/ajustado). Recusar mantém o plano
 *   original intacto — a proposta não se impõe.
 * - C8: plano semanal estruturado com viabilidade de carga determinística:
 *   o total alocado nunca passa da capacidade declarada; backlog gigante
 *   não vira plano inviável — o que não cabe fica listado fora da semana,
 *   com motivo, sem ser apagado nem fingido como agendado. Replanejar por
 *   contradição (simulado/erro contradiz o esperado) move minutos dentro da
 *   mesma capacidade.
 * - A4: agenda explícita e negociável: premissas são dados nomeados;
 *   corrigir uma premissa muda o estado derivado (capacidade, itens) e fica
 *   no histórico.
 * - A5: provocação de reflexão expõe a tensão entre observações e a
 *   incerteza, em forma de pergunta — sem veredito confiante e sem promessa
 *   que o dado não sustenta.
 *
 * Sem freio/cooldown/cap sobre o Mentor: capacidade aqui é a carga de estudo
 * declarada pelo aluno para o plano, não limite de fala.
 */

function finite(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pct(value: number | undefined): number {
  return clamp(finite(value), 0, 100);
}

// ---------------------------------------------------------------- E1 -----

export interface ModelForecast {
  /** Faixa prevista de acerto (%), low ≤ high. */
  lowPct: number;
  highPct: number;
  /** Quantas observações sustentam a faixa. */
  basisCount: number;
  /** O que a base é (ex.: "questões de Direito Administrativo, 30 dias"). */
  basisLabel: string;
}

export type CalibrationVerdict =
  | "estimativa_acima_do_resultado"
  | "estimativa_abaixo_do_resultado"
  | "estimativa_alinhada";

export interface EstimateConfrontation {
  estimatePct: number;
  outcomePct: number;
  /** Estimativa − resultado (pontos percentuais). */
  estimateErrorPp: number;
  verdict: CalibrationVerdict;
  forecast: ModelForecast;
  /** O resultado caiu dentro da faixa prevista? */
  outcomeInsideForecast: boolean;
  /** Base pequena demais para a faixa merecer confiança. */
  forecastUncertain: boolean;
  /** Texto composto: sempre faixa + base, nunca número seco de previsão. */
  text: string;
}

/** Abaixo disto, a faixa é declarada incerta em vez de fingir precisão. */
export const FORECAST_MIN_BASIS = 20;

export function confrontEstimateOutcomeForecast(input: {
  estimatePct: number;
  outcomePct: number;
  forecast: ModelForecast;
  /** Tolerância (pp) para chamar a estimativa de alinhada. */
  tolerancePp?: number;
}): EstimateConfrontation {
  const estimatePct = pct(input.estimatePct);
  const outcomePct = pct(input.outcomePct);
  const low = pct(Math.min(input.forecast.lowPct, input.forecast.highPct));
  const high = pct(Math.max(input.forecast.lowPct, input.forecast.highPct));
  const basisCount = Math.max(0, Math.floor(finite(input.forecast.basisCount)));
  const forecast: ModelForecast = {
    lowPct: low,
    highPct: high,
    basisCount,
    basisLabel: input.forecast.basisLabel,
  };
  const estimateErrorPp = estimatePct - outcomePct;
  const tolerance = Math.max(0, finite(input.tolerancePp, 5));
  const verdict: CalibrationVerdict =
    estimateErrorPp > tolerance
      ? "estimativa_acima_do_resultado"
      : estimateErrorPp < -tolerance
        ? "estimativa_abaixo_do_resultado"
        : "estimativa_alinhada";
  const outcomeInsideForecast = outcomePct >= low && outcomePct <= high;
  const forecastUncertain = basisCount < FORECAST_MIN_BASIS;

  const verdictText =
    verdict === "estimativa_acima_do_resultado"
      ? `sua estimativa ficou ${Math.abs(estimateErrorPp).toFixed(0)} pp acima do resultado`
      : verdict === "estimativa_abaixo_do_resultado"
        ? `sua estimativa ficou ${Math.abs(estimateErrorPp).toFixed(0)} pp abaixo do resultado`
        : "sua estimativa ficou alinhada ao resultado";
  const text =
    `Você estimou ${estimatePct.toFixed(0)}%, o resultado foi ${outcomePct.toFixed(0)}% — ${verdictText}. ` +
    `A previsão do modelo era a faixa de ${low.toFixed(0)}% a ${high.toFixed(0)}% ` +
    `(base: ${basisCount} observações de ${forecast.basisLabel}); ` +
    (outcomeInsideForecast
      ? "o resultado caiu dentro da faixa."
      : "o resultado caiu fora da faixa.") +
    (forecastUncertain
      ? ` Com só ${basisCount} observações, essa faixa é incerta — trate como ordem de grandeza, não como medida fina.`
      : "");

  return {
    estimatePct,
    outcomePct,
    estimateErrorPp,
    verdict,
    forecast,
    outcomeInsideForecast,
    forecastUncertain,
    text,
  };
}

// ---------------------------------------------------------------- C8 -----

export interface WeeklyPlanItemInput {
  subject: string;
  /** Minutos que o item pediria se coubesse tudo. */
  requestedMinutes: number;
  /** Prioridade relativa (peso no edital × lacuna, por exemplo); ≥0. */
  priority: number;
}

export interface WeeklyPlanEntry {
  subject: string;
  allocatedMinutes: number;
  requestedMinutes: number;
}

export interface WeeklyPlan {
  capacityMinutes: number;
  totalAllocatedMinutes: number;
  /** true quando o total cabe na capacidade (sempre, por construção). */
  feasible: boolean;
  entries: WeeklyPlanEntry[];
  /** O que não coube: listado com motivo, nunca fingido como agendado. */
  outsideWeek: { subject: string; requestedMinutes: number; reason: string }[];
}

/**
 * C8 — plano semanal estruturado e viável por construção: aloca por
 * prioridade até a capacidade declarada acabar. Backlog gigante não produz
 * plano inviável nem some: o excedente vai para `outsideWeek` com o motivo.
 * Nenhuma matéria recebe mais que o pedido; nenhuma é apagada da lista.
 */
export function buildWeeklyPlan(input: {
  items: WeeklyPlanItemInput[];
  capacityMinutes: number;
}): WeeklyPlan {
  const capacity = Math.max(0, finite(input.capacityMinutes));
  const sorted = [...input.items]
    .map((item, index) => ({
      subject: item.subject,
      requestedMinutes: Math.max(0, finite(item.requestedMinutes)),
      priority: Math.max(0, finite(item.priority)),
      index,
    }))
    .sort((a, b) =>
      b.priority !== a.priority
        ? b.priority - a.priority
        : a.index - b.index,
    );

  let remaining = capacity;
  const entries: WeeklyPlanEntry[] = [];
  const outsideWeek: WeeklyPlan["outsideWeek"] = [];
  for (const item of sorted) {
    const allocated = Math.min(item.requestedMinutes, remaining);
    remaining -= allocated;
    if (allocated > 0) {
      entries.push({
        subject: item.subject,
        allocatedMinutes: allocated,
        requestedMinutes: item.requestedMinutes,
      });
    }
    if (allocated < item.requestedMinutes) {
      outsideWeek.push({
        subject: item.subject,
        requestedMinutes: item.requestedMinutes - allocated,
        reason:
          allocated === 0
            ? `capacidade semanal de ${capacity} min esgotada antes desta matéria`
            : `só couberam ${allocated} de ${item.requestedMinutes} min na capacidade de ${capacity} min`,
      });
    }
  }

  const totalAllocatedMinutes = entries.reduce(
    (sum, entry) => sum + entry.allocatedMinutes,
    0,
  );
  return {
    capacityMinutes: capacity,
    totalAllocatedMinutes,
    feasible: totalAllocatedMinutes <= capacity,
    entries,
    outsideWeek,
  };
}

export interface ContradictionEvidence {
  subject: string;
  /** Acerto observado (%) que contradiz o esperado. */
  observedAccuracyPct: number;
  /** Acerto que o plano pressupunha (%). */
  expectedAccuracyPct: number;
}

/**
 * C8 — replanejar por contradição: se o observado fica abaixo do esperado
 * além da tolerância, minutos migram das matérias de menor prioridade
 * alocada para a matéria contradita, dentro da mesma capacidade total.
 * Sem contradição, o plano volta idêntico (nada de replanejar por esporte).
 */
export function replanOnContradiction(
  plan: WeeklyPlan,
  evidence: ContradictionEvidence,
  options?: { tolerancePp?: number; shiftMinutes?: number },
): { plan: WeeklyPlan; replanned: boolean; reason: string } {
  const tolerance = Math.max(0, finite(options?.tolerancePp, 10));
  const gapPp =
    pct(evidence.expectedAccuracyPct) - pct(evidence.observedAccuracyPct);
  if (gapPp <= tolerance) {
    return {
      plan,
      replanned: false,
      reason: `observado ${pct(evidence.observedAccuracyPct).toFixed(0)}% vs esperado ${pct(evidence.expectedAccuracyPct).toFixed(0)}% em ${evidence.subject}: dentro da tolerância de ${tolerance} pp, plano mantido`,
    };
  }

  const shiftWanted = Math.max(0, finite(options?.shiftMinutes, 60));
  const entries = plan.entries.map((entry) => ({ ...entry }));
  let target = entries.find((entry) => entry.subject === evidence.subject);
  if (!target) {
    target = {
      subject: evidence.subject,
      allocatedMinutes: 0,
      requestedMinutes: shiftWanted,
    };
    entries.push(target);
  }
  // Doadores: demais matérias, da menor alocação para a maior (protege quem
  // já tem pouco? não — tira proporcionalmente de quem tem mais minutos).
  const donors = entries
    .filter((entry) => entry !== target && entry.allocatedMinutes > 0)
    .sort((a, b) => b.allocatedMinutes - a.allocatedMinutes);
  let shifted = 0;
  for (const donor of donors) {
    if (shifted >= shiftWanted) break;
    const take = Math.min(donor.allocatedMinutes, shiftWanted - shifted);
    donor.allocatedMinutes -= take;
    shifted += take;
  }
  target.allocatedMinutes += shifted;
  target.requestedMinutes = Math.max(
    target.requestedMinutes,
    target.allocatedMinutes,
  );

  const kept = entries.filter((entry) => entry.allocatedMinutes > 0);
  const totalAllocatedMinutes = kept.reduce(
    (sum, entry) => sum + entry.allocatedMinutes,
    0,
  );
  return {
    plan: {
      capacityMinutes: plan.capacityMinutes,
      totalAllocatedMinutes,
      feasible: totalAllocatedMinutes <= plan.capacityMinutes,
      entries: kept,
      outsideWeek: plan.outsideWeek,
    },
    replanned: shifted > 0,
    reason:
      shifted > 0
        ? `${evidence.subject} rendeu ${pct(evidence.observedAccuracyPct).toFixed(0)}% contra ${pct(evidence.expectedAccuracyPct).toFixed(0)}% esperados (${gapPp.toFixed(0)} pp abaixo): ${shifted} min migraram para ela dentro da mesma capacidade de ${plan.capacityMinutes} min`
        : `${evidence.subject} contradiz o esperado em ${gapPp.toFixed(0)} pp, mas não há minutos alocados em outras matérias para migrar`,
  };
}

// ---------------------------------------------------------------- E2 -----

export interface SubjectGap {
  subject: string;
  plannedMinutes: number;
  actualMinutes: number;
  accuracyPct: number;
  targetAccuracyPct: number;
}

export interface PlanAdjustmentProposal {
  /** Plano proposto (viável por construção, via buildWeeklyPlan). */
  proposedPlan: WeeklyPlan;
  /** Justificativas compostas dos dados, uma por matéria ajustada. */
  rationale: string[];
}

/**
 * E2 (proposta) — a partir das lacunas observadas, propõe o próximo plano:
 * prioridade cresce com a distância até a meta e com o tempo planejado não
 * cumprido. É proposta: só vira plano com a decisão registrada do aluno.
 */
export function proposePlanAdjustment(input: {
  gaps: SubjectGap[];
  capacityMinutes: number;
}): PlanAdjustmentProposal {
  const rationale: string[] = [];
  const items: WeeklyPlanItemInput[] = input.gaps.map((gap) => {
    const accuracyGap = Math.max(
      0,
      pct(gap.targetAccuracyPct) - pct(gap.accuracyPct),
    );
    const missedMinutes = Math.max(
      0,
      finite(gap.plannedMinutes) - finite(gap.actualMinutes),
    );
    const requestedMinutes = Math.max(
      0,
      finite(gap.plannedMinutes) + missedMinutes / 2 + accuracyGap * 2,
    );
    if (accuracyGap > 0 || missedMinutes > 0) {
      rationale.push(
        `${gap.subject}: acerto ${pct(gap.accuracyPct).toFixed(0)}% vs meta ${pct(gap.targetAccuracyPct).toFixed(0)}%` +
          (missedMinutes > 0
            ? `, ${missedMinutes.toFixed(0)} min planejados não cumpridos`
            : "") +
          ` → pede ${requestedMinutes.toFixed(0)} min na proposta`,
      );
    }
    return {
      subject: gap.subject,
      requestedMinutes,
      priority: 1 + accuracyGap + missedMinutes / 30,
    };
  });
  return {
    proposedPlan: buildWeeklyPlan({
      items,
      capacityMinutes: input.capacityMinutes,
    }),
    rationale,
  };
}

export type PlanDecisionKind = "aceito" | "recusado" | "ajustado";

export interface PlanDecisionRecord {
  decision: PlanDecisionKind;
  decidedAtIso: string;
  /** Plano vigente depois da decisão. */
  effectivePlan: WeeklyPlan;
  /** Nota do aluno, quando ele ajusta em vez de só aceitar/recusar. */
  studentNote?: string;
}

/**
 * E2 (fechamento) — registra a decisão do aluno sobre a proposta. Recusado
 * mantém o plano atual byte a byte; aceito adota a proposta; ajustado adota
 * o plano que o aluno devolveu. A decisão fica registrada com data — é o
 * fechamento do ciclo SRL, não um empurrão.
 */
export function recordPlanDecision(input: {
  currentPlan: WeeklyPlan;
  proposal: PlanAdjustmentProposal;
  decision: PlanDecisionKind;
  decidedAtIso: string;
  adjustedPlan?: WeeklyPlan;
  studentNote?: string;
}): PlanDecisionRecord {
  const effectivePlan =
    input.decision === "aceito"
      ? input.proposal.proposedPlan
      : input.decision === "ajustado" && input.adjustedPlan
        ? input.adjustedPlan
        : input.currentPlan;
  return {
    decision: input.decision,
    decidedAtIso: input.decidedAtIso,
    effectivePlan,
    studentNote: input.studentNote,
  };
}

// ---------------------------------------------------------------- A4 -----

export interface AgendaAssumption {
  id: string;
  label: string;
  value: number;
  /** De onde veio a premissa (declarado pelo aluno, inferido, padrão). */
  source: string;
}

export interface NegotiableAgenda {
  assumptions: AgendaAssumption[];
  /** Capacidade semanal derivada das premissas (minutos/dia × dias). */
  derivedWeeklyCapacityMinutes: number;
  history: { assumptionId: string; from: number; to: number; atIso: string }[];
}

function deriveCapacity(assumptions: AgendaAssumption[]): number {
  const perDay =
    assumptions.find((a) => a.id === "minutos_por_dia")?.value ?? 0;
  const days = assumptions.find((a) => a.id === "dias_por_semana")?.value ?? 0;
  return Math.max(0, finite(perDay)) * Math.max(0, finite(days));
}

/** A4 — agenda explícita: premissas nomeadas, capacidade derivada visível. */
export function createNegotiableAgenda(
  assumptions: AgendaAssumption[],
): NegotiableAgenda {
  const copy = assumptions.map((a) => ({ ...a }));
  return {
    assumptions: copy,
    derivedWeeklyCapacityMinutes: deriveCapacity(copy),
    history: [],
  };
}

/**
 * A4 — corrigir uma premissa muda o estado: o valor novo entra, a capacidade
 * derivada é recalculada e a correção fica no histórico com origem e destino.
 * Premissa inexistente não é inventada: devolve a agenda intacta.
 */
export function correctAssumption(
  agenda: NegotiableAgenda,
  correction: { assumptionId: string; newValue: number; atIso: string },
): { agenda: NegotiableAgenda; changed: boolean } {
  const existing = agenda.assumptions.find(
    (a) => a.id === correction.assumptionId,
  );
  if (!existing) return { agenda, changed: false };
  const assumptions = agenda.assumptions.map((a) =>
    a.id === correction.assumptionId
      ? { ...a, value: finite(correction.newValue), source: "correção do aluno" }
      : { ...a },
  );
  return {
    changed: existing.value !== finite(correction.newValue),
    agenda: {
      assumptions,
      derivedWeeklyCapacityMinutes: deriveCapacity(assumptions),
      history: [
        ...agenda.history,
        {
          assumptionId: correction.assumptionId,
          from: existing.value,
          to: finite(correction.newValue),
          atIso: correction.atIso,
        },
      ],
    },
  };
}

// ---------------------------------------------------------------- A5 -----

export interface ReflectionObservation {
  label: string;
  observed: number;
  expected: number;
  unit: string;
  /** Quantas observações sustentam o número observado. */
  basisCount: number;
}

export interface ReflectionProvocation {
  /** A tensão exposta (maior divergência relativa), composta dos dados. */
  tension: string;
  /** Incerteza declarada a partir da base — sem veredito confiante. */
  uncertainty: string;
  /** Pergunta de reflexão; nunca afirmação nem promessa. */
  question: string;
  /** Provocação não promete resultado: campo explícito para auditoria. */
  promisesOutcome: false;
}

/**
 * A5 — provocação que expõe tensão e incerteza: escolhe a maior divergência
 * observado×esperado, declara a base e pergunta. Não conclui pelo aluno, não
 * promete cobertura/melhora que o dado não sustenta. Sem observações, devolve
 * null em vez de inventar uma tensão.
 */
export function buildReflectionProvocation(
  observations: ReflectionObservation[],
): ReflectionProvocation | null {
  if (observations.length === 0) return null;
  const ranked = [...observations]
    .map((obs) => ({
      obs,
      divergence:
        Math.abs(finite(obs.observed) - finite(obs.expected)) /
        Math.max(1, Math.abs(finite(obs.expected))),
    }))
    .sort((a, b) => b.divergence - a.divergence);
  const top = ranked[0].obs;
  const direction =
    finite(top.observed) >= finite(top.expected) ? "acima" : "abaixo";
  const basis = Math.max(0, Math.floor(finite(top.basisCount)));
  return {
    tension:
      `${top.label}: observado ${finite(top.observed).toFixed(0)}${top.unit}, ` +
      `esperado ${finite(top.expected).toFixed(0)}${top.unit} — ${direction} do esperado`,
    uncertainty:
      basis < FORECAST_MIN_BASIS
        ? `base de ${basis} observações: pouca coisa para concluir; pode ser ruído, pode ser padrão`
        : `base de ${basis} observações: divergência merece explicação, mas a causa não está nos números sozinhos`,
    question: `O que explicaria ${top.label} estar ${direction} do esperado — o plano, o material ou o momento em que você estudou?`,
    promisesOutcome: false,
  };
}
