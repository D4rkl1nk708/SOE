/**
 * Intervenção do Mentor: taxonomia, timing, desfecho e decisão em duas etapas
 * (big release 2026-12-22, pacotes P2 + P3 + P4).
 *
 * Papers e o que entra de cada um:
 * - B2 (HALO): taxonomia necessidade × intensidade de cada intervenção.
 * - B1 (PITCH): rotulagem cedo / na_janela / tarde / nao_precisava e taxa de
 *   prematuridade por tipo de sinal. Veto respeitado: nenhuma espera
 *   obrigatória nasce do rótulo.
 * - B3 (ProAgentBench): When e How avaliados e medidos SEPARADOS, mais recall
 *   de oportunidade perdida (o aluno pediu algo que o Mentor não antecipou).
 * - B6 (ProActor): estados de prontidão e janela aceitável SÓ como métrica.
 *   Veto respeitado: nada de RL/treino de política de timing.
 * - B7/B8: desfecho hierárquico — acerto posterior SEM ajuda manda sobre
 *   engajamento; efeito medido em vários dias; tempo até retomar. Veto: RL.
 * - A6 (Sensible Agent) / A8 (LlamaPIE): seleção do sinal separada da forma
 *   de entrega; decisão em duas etapas auditáveis, sem segundo modelo.
 *   Vetos: modo silencioso e classificador que cala.
 * - B5 (DICE, mínimo): ação pedagógica explícita antes do texto e ganho
 *   marginal ordenando sinais concorrentes. Vetos: limiar de custo que
 *   suprime e treino de política.
 * - A3 (fronteira de fluxo): fronteira de tarefa é característica de
 *   ORDENAÇÃO, nunca portão.
 * - A9 (preferências individuais): memória de resposta
 *   aceitou/negociou/ignorou/resistiu/corrigiu por tipo e contexto,
 *   alimentando ordem e formato. Preferência explícita do aluno vence
 *   qualquer prior. Veto: personas sintéticas.
 *
 * REGRA INVIOLÁVEL (anti-supressão): nada neste módulo cala o Mentor. Não há
 * cooldown, teto diário, janela de silêncio nem limiar que remova/zere uma
 * fala. Rótulo "cedo", preferência negativa, fronteira desfavorável e
 * prontidão baixa só REORDENAM e REFORMATAM — com ajuste limitado
 * (bounded), para que nenhum sinal seja zerado ou removido da lista. Toda
 * função de ranking devolve TODOS os candidatos, todos `speakable: true`.
 *
 * Módulo puro: sem storage, sem rede, sem IA, sem relógio implícito (tempo
 * sempre entra por parâmetro). Fixtures de teste são sintéticas.
 */

// ---------------------------------------------------------------------------
// Utilidades numéricas (mesmo estilo de shared/expectedGain.ts)
// ---------------------------------------------------------------------------

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, finite(value, min)));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

// ---------------------------------------------------------------------------
// B2 — Taxonomia necessidade × intensidade
// ---------------------------------------------------------------------------

/** Por que intervir agora (B2/HALO). */
export type MentorNeedKind =
  | "dependencia" // o próximo passo depende deste conteúdo/ação
  | "bloqueio" // o aluno está travado (erros repetidos, sem avanço)
  | "risco" // algo vai se perder (esquecimento, prazo, revisão vencendo)
  | "oportunidade"; // ganho disponível sem urgência (consolidar, avançar)

export const MENTOR_NEED_KINDS: readonly MentorNeedKind[] = [
  "dependencia",
  "bloqueio",
  "risco",
  "oportunidade",
];

/** Com que força intervir (B2): banda derivada de um escore 0..1. */
export type MentorIntensityBand = "leve" | "media" | "forte";

export interface MentorNeedSignals {
  /** O passo seguinte do plano depende deste tópico/ação. */
  blocksNextStep?: boolean;
  /** Tentativas seguidas sem avanço no mesmo ponto (≥0). */
  stuckAttempts?: number;
  /** Erros seguidos recentes no tópico (≥0). */
  errorStreak?: number;
  /** Dias de atraso (revisão vencida, tópico parado). */
  daysOverdue?: number;
  /** Probabilidade estimada de esquecimento/perda, 0..1. */
  lossRisk?: number;
  /** Dias até um prazo relevante (prova, fechamento); null = sem prazo. */
  daysToDeadline?: number | null;
  /** Ganho esperado de agir agora, 0..1 (ex.: expectedGain normalizado). */
  opportunityGain?: number;
  /** Domínio atual estimado do tópico, 0..1. */
  mastery?: number;
}

export interface MentorNeedAssessment {
  need: MentorNeedKind;
  /** Escore 0..1 de cada necessidade — a taxonomia é auditável, não um rótulo opaco. */
  scores: Record<MentorNeedKind, number>;
  /** Intensidade 0..1: magnitude da necessidade vencedora. */
  intensity: number;
  intensityBand: MentorIntensityBand;
  /** Motivos legíveis, derivados das regras que pontuaram. */
  reasons: string[];
}

export function intensityBand(intensity: number): MentorIntensityBand {
  const value = clamp01(intensity);
  if (value >= 0.66) return "forte";
  if (value >= 0.33) return "media";
  return "leve";
}

/**
 * Classifica a intervenção na taxonomia B2. Regra determinística e auditável:
 * cada necessidade recebe um escore a partir dos sinais medidos; a maior
 * vence (empate resolvido pela ordem dependencia > bloqueio > risco >
 * oportunidade, da mais estrutural para a mais discricionária). A intensidade
 * é a magnitude da necessidade vencedora — descreve a fala, nunca a autoriza
 * ou a veta.
 */
export function classifyNeed(signals: MentorNeedSignals): MentorNeedAssessment {
  const stuck = Math.max(0, finite(signals.stuckAttempts ?? 0));
  const errors = Math.max(0, finite(signals.errorStreak ?? 0));
  const overdue = Math.max(0, finite(signals.daysOverdue ?? 0));
  const lossRisk = clamp01(signals.lossRisk ?? 0);
  const gain = clamp01(signals.opportunityGain ?? 0);
  const mastery = clamp01(signals.mastery ?? 0.5);
  const deadline =
    signals.daysToDeadline === null || signals.daysToDeadline === undefined
      ? null
      : Math.max(0, finite(signals.daysToDeadline));

  const reasons: string[] = [];

  let dependencia = 0;
  if (signals.blocksNextStep) {
    dependencia = 0.55 + 0.45 * (1 - mastery);
    reasons.push("o próximo passo depende deste conteúdo");
  }

  const bloqueio = clamp01(
    0.18 * Math.min(stuck, 4) + 0.14 * Math.min(errors, 4),
  );
  if (stuck >= 2) reasons.push(`${stuck} tentativas sem avanço`);
  if (errors >= 2) reasons.push(`${errors} erros seguidos no tópico`);

  const deadlinePressure = deadline === null ? 0 : clamp01(1 - deadline / 30);
  const risco = clamp01(
    0.55 * lossRisk +
      0.25 * clamp01(overdue / 21) +
      0.35 * deadlinePressure * (1 - mastery),
  );
  if (lossRisk >= 0.5) reasons.push("risco alto de esquecimento");
  if (overdue >= 7) reasons.push(`${Math.round(overdue)} dias de atraso`);
  if (deadline !== null && deadline <= 14) {
    reasons.push(`prazo em ${Math.round(deadline)} dias`);
  }

  const oportunidade = clamp01(gain * (0.6 + 0.4 * mastery));
  if (gain >= 0.5) reasons.push("ganho esperado alto de agir agora");

  const scores: Record<MentorNeedKind, number> = {
    dependencia: clamp01(dependencia),
    bloqueio,
    risco,
    oportunidade,
  };

  let need: MentorNeedKind = "oportunidade";
  let best = 0;
  for (const kind of MENTOR_NEED_KINDS) {
    if (scores[kind] > best) {
      best = scores[kind];
      need = kind;
    }
  }
  // Sem nenhum sinal medido, a fala continua existindo como oportunidade leve:
  // ausência de evidência não é veto, é intensidade mínima.
  const intensity = Math.max(best, 0.05);
  if (reasons.length === 0) reasons.push("sem sinal forte medido; fala leve");

  return {
    need,
    scores,
    intensity,
    intensityBand: intensityBand(intensity),
    reasons,
  };
}

// ---------------------------------------------------------------------------
// B1 — Rotulagem de timing e taxa de prematuridade
// ---------------------------------------------------------------------------

/** Rótulo ocasional e leve que o aluno pode dar no próprio recado (B1). */
export type MentorTimingLabel =
  | "cedo"
  | "na_janela"
  | "tarde"
  | "nao_precisava";

export const MENTOR_TIMING_LABELS: readonly MentorTimingLabel[] = [
  "cedo",
  "na_janela",
  "tarde",
  "nao_precisava",
];

/** Registro mínimo de uma intervenção entregue (sem texto do aluno). */
export interface MentorInterventionRecord {
  id: string;
  signalType: string;
  need: MentorNeedKind;
  intensityBand: MentorIntensityBand;
  /** Epoch ms da entrega. */
  deliveredAt: number;
  /** Rótulo B1, quando o aluno rotulou. Ausência não é reprovação. */
  timingLabel?: MentorTimingLabel | null;
  /** Contexto livre e curto (ex.: "manha", "pos_sessao"); chave de A9. */
  contextKey?: string | null;
}

export interface MentorTimingStats {
  signalType: string;
  delivered: number;
  labeled: number;
  counts: Record<MentorTimingLabel, number>;
  /** cedo / rotuladas. null quando nada foi rotulado (sem dado ≠ zero). */
  prematurityRate: number | null;
  /** nao_precisava / rotuladas. */
  unnecessaryRate: number | null;
  /** tarde / rotuladas. */
  latenessRate: number | null;
  /** Fração das entregas com intensidade forte (intensidade excessiva, B2). */
  strongShare: number | null;
}

function emptyLabelCounts(): Record<MentorTimingLabel, number> {
  return { cedo: 0, na_janela: 0, tarde: 0, nao_precisava: 0 };
}

function timingStatsFor(
  signalType: string,
  records: MentorInterventionRecord[],
): MentorTimingStats {
  const counts = emptyLabelCounts();
  let labeled = 0;
  let strong = 0;
  for (const record of records) {
    if (record.intensityBand === "forte") strong += 1;
    if (record.timingLabel) {
      counts[record.timingLabel] += 1;
      labeled += 1;
    }
  }
  const rate = (n: number) => (labeled === 0 ? null : n / labeled);
  return {
    signalType,
    delivered: records.length,
    labeled,
    counts,
    prematurityRate: rate(counts.cedo),
    unnecessaryRate: rate(counts.nao_precisava),
    latenessRate: rate(counts.tarde),
    strongShare: records.length === 0 ? null : strong / records.length,
  };
}

/**
 * Taxa de prematuridade (e afins) por tipo de sinal — métrica B1/B2 para o
 * painel de eficácia. Só mede: nenhum tipo some da lista por ter taxa alta,
 * e a taxa nunca vira limiar de supressão neste módulo.
 */
export function timingStatsByType(
  records: readonly MentorInterventionRecord[],
): MentorTimingStats[] {
  const byType = new Map<string, MentorInterventionRecord[]>();
  for (const record of records) {
    const rows = byType.get(record.signalType) ?? [];
    rows.push(record);
    byType.set(record.signalType, rows);
  }
  return [...byType.entries()]
    .map(([signalType, rows]) => timingStatsFor(signalType, rows))
    .sort((a, b) => a.signalType.localeCompare(b.signalType));
}

/** Estatística agregada de todos os tipos (linha "geral" do painel). */
export function timingStatsOverall(
  records: readonly MentorInterventionRecord[],
): MentorTimingStats {
  return timingStatsFor("*", [...records]);
}

// ---------------------------------------------------------------------------
// B6 — Prontidão e janela aceitável (só métrica)
// ---------------------------------------------------------------------------

/**
 * Estado de prontidão do sinal (B6/ProActor), como MÉTRICA registrada junto
 * da intervenção. Não é portão: sinal "nao_pronto" continua podendo falar;
 * o estado serve para medir depois se falar nesse estado rendeu desfecho.
 */
export type MentorReadinessState =
  | "nao_pronto" // evidência ainda fraca
  | "emergindo" // evidência crescendo, janela se abrindo
  | "pronto" // evidência suficiente, dentro da janela
  | "janela_aceitavel" // já passou do ponto ideal, ainda útil falar
  | "passou_da_janela"; // ponto ideal ficou para trás (falar vira registro/recuperação)

export interface MentorReadinessInput {
  /** Força da evidência do sinal, 0..1. */
  evidenceStrength: number;
  /** Dias desde que o sinal apareceu pela primeira vez. */
  daysSinceSignal: number;
  /** Dias até o prazo que fecha a janela; null = janela sem prazo duro. */
  daysToDeadline?: number | null;
}

export interface MentorReadinessAssessment {
  state: MentorReadinessState;
  /** Dentro da janela aceitável de fala (métrica, não permissão). */
  withinAcceptableWindow: boolean;
  /** Sempre true: este estado nunca autoriza nem veta uma fala. */
  metricOnly: true;
  /** Ajuste de ordenação limitado, em [-0.05, +0.05]. Nunca zera ninguém. */
  orderingHint: number;
}

const READINESS_HINT: Record<MentorReadinessState, number> = {
  nao_pronto: -0.05,
  emergindo: 0,
  pronto: 0.05,
  janela_aceitavel: 0.02,
  passou_da_janela: -0.02,
};

export function assessReadiness(
  input: MentorReadinessInput,
): MentorReadinessAssessment {
  const evidence = clamp01(input.evidenceStrength);
  const age = Math.max(0, finite(input.daysSinceSignal));
  const deadline =
    input.daysToDeadline === null || input.daysToDeadline === undefined
      ? null
      : finite(input.daysToDeadline);

  let state: MentorReadinessState;
  if (deadline !== null && deadline < 0) {
    state = "passou_da_janela";
  } else if (evidence < 0.3) {
    state = "nao_pronto";
  } else if (evidence < 0.6) {
    state = "emergindo";
  } else if (age <= 7 || (deadline !== null && deadline >= 3)) {
    state = "pronto";
  } else {
    state = "janela_aceitavel";
  }

  return {
    state,
    withinAcceptableWindow:
      state === "pronto" ||
      state === "janela_aceitavel" ||
      state === "emergindo",
    metricOnly: true,
    orderingHint: READINESS_HINT[state],
  };
}

// ---------------------------------------------------------------------------
// B3 — When e How separados + recall de oportunidade perdida
// ---------------------------------------------------------------------------

/** Forma de entrega (o How), separada da seleção do sinal (A6). */
export type MentorDeliveryForm =
  | "pergunta_curta"
  | "lote_viavel"
  | "explicacao"
  | "status"
  | "chamada";

export const MENTOR_DELIVERY_FORMS: readonly MentorDeliveryForm[] = [
  "pergunta_curta",
  "lote_viavel",
  "explicacao",
  "status",
  "chamada",
];

/** Avaliação do QUANDO (B3): timing e prontidão, sem olhar a forma. */
export interface MentorWhenAssessment {
  /** 0..1: quão bem o momento combina com o sinal. Só ordena. */
  timingScore: number;
  readiness: MentorReadinessAssessment;
  /** Fronteira de tarefa observada no momento (A3), como característica. */
  boundary: MentorTaskBoundary;
  reasons: string[];
}

/** Avaliação do COMO (B3): forma de entrega, sem reabrir a seleção. */
export interface MentorHowAssessment {
  form: MentorDeliveryForm;
  /** Ação pedagógica explícita escolhida antes do texto (B5). */
  action: MentorPedagogicalAction;
  reasons: string[];
}

/**
 * Fronteira de tarefa (A3): onde o aluno está no fluxo quando o sinal surge.
 * Característica de ordenação com ajuste limitado — meio de tarefa NUNCA
 * veta a fala, só a coloca atrás de um sinal comparável em fronteira.
 */
export type MentorTaskBoundary =
  | "inicio"
  | "meio"
  | "fronteira" // entre blocos/questões: ponto natural de troca
  | "fim"
  | "fora_de_sessao";

const BOUNDARY_HINT: Record<MentorTaskBoundary, number> = {
  fronteira: 0.06,
  fim: 0.05,
  inicio: 0.02,
  fora_de_sessao: 0,
  meio: -0.06,
};

/** Ajuste de ordenação da fronteira, limitado a ±0.06. Nunca um portão. */
export function boundaryOrderingHint(boundary: MentorTaskBoundary): number {
  return BOUNDARY_HINT[boundary];
}

export interface MentorWhenInput {
  readiness: MentorReadinessInput;
  boundary: MentorTaskBoundary;
  /** Histórico de rótulos B1 deste tipo; só reordena (ver anti-supressão). */
  timingHistory?: readonly MentorInterventionRecord[];
}

/**
 * When (B3): escore de momento a partir de prontidão + fronteira + histórico
 * de prematuridade do tipo. O histórico entra com peso pequeno e limitado:
 * tipo rotulado "cedo" muitas vezes desce na ordem, jamais sai da lista.
 */
export function assessWhen(input: MentorWhenInput): MentorWhenAssessment {
  const readiness = assessReadiness(input.readiness);
  const reasons: string[] = [`prontidão: ${readiness.state}`];
  if (input.boundary === "fronteira" || input.boundary === "fim") {
    reasons.push("aluno em fronteira de tarefa");
  } else if (input.boundary === "meio") {
    reasons.push("aluno no meio da tarefa (só reordena, não cala)");
  }

  let prematurityPenalty = 0;
  if (input.timingHistory && input.timingHistory.length > 0) {
    const stats = timingStatsOverall(input.timingHistory);
    if (stats.prematurityRate !== null && stats.prematurityRate > 0) {
      // Limitado a -0.08: prematuridade histórica reordena, não suprime.
      prematurityPenalty = -0.08 * stats.prematurityRate;
      reasons.push(
        `prematuridade histórica ${(stats.prematurityRate * 100).toFixed(0)}% (reordena)`,
      );
    }
  }

  const timingScore = clamp01(
    0.5 +
      readiness.orderingHint +
      boundaryOrderingHint(input.boundary) +
      prematurityPenalty,
  );
  return { timingScore, readiness, boundary: input.boundary, reasons };
}

/** Um episódio em que havia oportunidade de antecipar algo (B3). */
export interface MentorOpportunityEpisode {
  /** O aluno pediu/perguntou algo que o Mentor poderia ter antecipado. */
  studentAsked: boolean;
  /** O Mentor já tinha antecipado o assunto antes do pedido. */
  mentorAnticipated: boolean;
}

export interface MentorMissedOpportunityRecall {
  episodes: number;
  /** Oportunidades reais: aluno pediu ou Mentor antecipou. */
  opportunities: number;
  anticipated: number;
  missed: number;
  /** anticipated / opportunities; null sem oportunidade observada. */
  recall: number | null;
}

/**
 * Recall de oportunidade perdida (B3): de tudo que o aluno acabou pedindo ou
 * o Mentor antecipou, quanto o Mentor antecipou. Mede o When pelo outro
 * lado — não só "falou cedo demais", também "não falou e ele precisou pedir".
 */
export function missedOpportunityRecall(
  episodes: readonly MentorOpportunityEpisode[],
): MentorMissedOpportunityRecall {
  let anticipated = 0;
  let missed = 0;
  for (const episode of episodes) {
    if (episode.mentorAnticipated) anticipated += 1;
    else if (episode.studentAsked) missed += 1;
  }
  const opportunities = anticipated + missed;
  return {
    episodes: episodes.length,
    opportunities,
    anticipated,
    missed,
    recall: opportunities === 0 ? null : anticipated / opportunities,
  };
}

// ---------------------------------------------------------------------------
// B7/B8 — Desfecho hierárquico, efeito em vários dias, tempo até retomar
// ---------------------------------------------------------------------------

export interface MentorOutcomeObservation {
  /** O aluno estudou o tópico sugerido depois da intervenção. */
  studiedTopic: boolean;
  /**
   * Acerto posterior SEM ajuda no tópico (B7): true/false quando medido,
   * null quando ainda não há medição. É a métrica que manda.
   */
  laterUnaidedCorrect: boolean | null;
  /** Acerto com ajuda/dica (vale menos que sem ajuda, sempre). */
  aidedCorrect?: boolean | null;
  /** Engajamento puro (abriu, clicou, respondeu). Vale menos que aprender. */
  engaged?: boolean;
  /** Epoch ms da entrega e da retomada do estudo, para tempo até retomar. */
  deliveredAt: number;
  resumedAt?: number | null;
  /** Efeito por dia após a intervenção (B8): taxa de acerto 0..1 por offset. */
  effectByDay?: readonly { dayOffset: number; correctRate: number }[];
}

/**
 * Nível hierárquico do desfecho (B7). A ordem é lexicográfica de propósito:
 * nenhum volume de engajamento compensa a ausência de acerto sem ajuda, e
 * acerto sem ajuda vence qualquer combinação dos níveis abaixo.
 */
export type MentorOutcomeTier =
  | "acerto_sem_ajuda" // o que manda
  | "estudou_e_acertou_com_ajuda"
  | "estudou"
  | "engajou"
  | "sem_desfecho"
  | "errou_sem_ajuda"; // mediu e não aprendeu: informação, não punição

const TIER_RANK: Record<MentorOutcomeTier, number> = {
  acerto_sem_ajuda: 5,
  estudou_e_acertou_com_ajuda: 4,
  estudou: 3,
  engajou: 2,
  sem_desfecho: 1,
  errou_sem_ajuda: 0,
};

export function outcomeTier(
  outcome: MentorOutcomeObservation,
): MentorOutcomeTier {
  if (outcome.laterUnaidedCorrect === true) return "acerto_sem_ajuda";
  if (outcome.laterUnaidedCorrect === false) return "errou_sem_ajuda";
  if (outcome.studiedTopic && outcome.aidedCorrect === true) {
    return "estudou_e_acertou_com_ajuda";
  }
  if (outcome.studiedTopic) return "estudou";
  if (outcome.engaged) return "engajou";
  return "sem_desfecho";
}

/** Tempo até retomar o estudo após a intervenção; null se não retomou. */
export function timeToResumeMs(
  outcome: MentorOutcomeObservation,
): number | null {
  if (outcome.resumedAt === null || outcome.resumedAt === undefined) {
    return null;
  }
  const delta = finite(outcome.resumedAt) - finite(outcome.deliveredAt);
  return delta >= 0 ? delta : null;
}

/**
 * Efeito sustentado em vários dias (B8): média ponderada da taxa de acerto
 * nos dias seguintes, com peso maior nos dias mais distantes — efeito que
 * só aparece no dia 0 e some não é aprendizado. null sem medição diária.
 */
export function sustainedEffect(
  outcome: MentorOutcomeObservation,
): number | null {
  const rows = (outcome.effectByDay ?? []).filter(
    (row) => finite(row.dayOffset, -1) >= 0,
  );
  if (rows.length === 0) return null;
  let weighted = 0;
  let weights = 0;
  for (const row of rows) {
    const weight = 1 + Math.min(finite(row.dayOffset), 14) / 7;
    weighted += weight * clamp01(row.correctRate);
    weights += weight;
  }
  return weights === 0 ? null : weighted / weights;
}

export interface MentorOutcomeScore {
  tier: MentorOutcomeTier;
  /**
   * Escore composto com hierarquia embutida: cada nível vale uma faixa
   * inteira acima do anterior, então desfecho de nível maior SEMPRE pontua
   * mais, qualquer que seja o efeito/tempo dos demais.
   */
  score: number;
  sustainedEffect: number | null;
  timeToResumeMs: number | null;
}

export function scoreOutcome(
  outcome: MentorOutcomeObservation,
): MentorOutcomeScore {
  const tier = outcomeTier(outcome);
  const effect = sustainedEffect(outcome);
  const resume = timeToResumeMs(outcome);
  // Dentro do nível: efeito sustentado (0..0.6) + retomada rápida (0..0.4,
  // saturando em 24h). Nunca cruza para a faixa do nível acima.
  const resumeBonus =
    resume === null ? 0 : 0.4 * clamp01(1 - resume / (24 * 60 * 60 * 1000));
  const score = TIER_RANK[tier] + 0.6 * (effect ?? 0) + resumeBonus;
  return { tier, score, sustainedEffect: effect, timeToResumeMs: resume };
}

/** Comparador hierárquico: >0 se `a` é desfecho melhor que `b`. */
export function compareOutcomes(
  a: MentorOutcomeObservation,
  b: MentorOutcomeObservation,
): number {
  return scoreOutcome(a).score - scoreOutcome(b).score;
}

export interface MentorOutcomeSummary {
  total: number;
  byTier: Record<MentorOutcomeTier, number>;
  /** Fração com acerto posterior sem ajuda entre os medidos (B7). */
  unaidedCorrectRate: number | null;
  /** Mediana do tempo até retomar, entre quem retomou. */
  medianTimeToResumeMs: number | null;
  /** Média do efeito sustentado entre quem tem medição diária (B8). */
  meanSustainedEffect: number | null;
}

export function summarizeOutcomes(
  outcomes: readonly MentorOutcomeObservation[],
): MentorOutcomeSummary {
  const byTier: Record<MentorOutcomeTier, number> = {
    acerto_sem_ajuda: 0,
    estudou_e_acertou_com_ajuda: 0,
    estudou: 0,
    engajou: 0,
    sem_desfecho: 0,
    errou_sem_ajuda: 0,
  };
  let unaidedMeasured = 0;
  let unaidedCorrect = 0;
  const resumes: number[] = [];
  const effects: number[] = [];
  for (const outcome of outcomes) {
    byTier[outcomeTier(outcome)] += 1;
    if (outcome.laterUnaidedCorrect !== null) {
      unaidedMeasured += 1;
      if (outcome.laterUnaidedCorrect) unaidedCorrect += 1;
    }
    const resume = timeToResumeMs(outcome);
    if (resume !== null) resumes.push(resume);
    const effect = sustainedEffect(outcome);
    if (effect !== null) effects.push(effect);
  }
  resumes.sort((a, b) => a - b);
  const median =
    resumes.length === 0
      ? null
      : resumes.length % 2 === 1
        ? resumes[(resumes.length - 1) / 2]
        : (resumes[resumes.length / 2 - 1] + resumes[resumes.length / 2]) / 2;
  return {
    total: outcomes.length,
    byTier,
    unaidedCorrectRate:
      unaidedMeasured === 0 ? null : unaidedCorrect / unaidedMeasured,
    medianTimeToResumeMs: median,
    meanSustainedEffect:
      effects.length === 0
        ? null
        : effects.reduce((sum, value) => sum + value, 0) / effects.length,
  };
}

// ---------------------------------------------------------------------------
// B5 — Ação pedagógica explícita e ganho marginal
// ---------------------------------------------------------------------------

/** O que a intervenção faz pedagogicamente, declarado antes do texto (B5). */
export type MentorPedagogicalAction =
  | "avancar" // seguir para o próximo conteúdo
  | "reparar_conceito" // corrigir a concepção errada por trás do erro
  | "pedir_justificativa" // aluno explica o porquê (autoexplicação)
  | "refocalizar" // voltar ao ponto que importa agora
  | "propor_revisao"; // revisar o que está vencendo/esquecendo

export interface MentorActionInput {
  need: MentorNeedKind;
  /** Erro conceitual identificado (distrator repetido, misconcepção). */
  misconceptionDetected?: boolean;
  /** Aluno acertou mas sem confiança declarada / chutou. */
  correctButUnsure?: boolean;
  /** Aluno disperso ou fora do plano há dias. */
  offTrack?: boolean;
}

/** Escolhe a ação pedagógica de forma explícita e auditável (B5). */
export function choosePedagogicalAction(
  input: MentorActionInput,
): MentorPedagogicalAction {
  if (input.misconceptionDetected) return "reparar_conceito";
  if (input.correctButUnsure) return "pedir_justificativa";
  if (input.offTrack) return "refocalizar";
  switch (input.need) {
    case "risco":
      return "propor_revisao";
    case "bloqueio":
      return "reparar_conceito";
    case "dependencia":
      return "refocalizar";
    case "oportunidade":
      return "avancar";
  }
}

/**
 * Ganho marginal de intervir neste sinal em vez de deixar o aluno seguir
 * (B5): ganho esperado menos o que aconteceria sem intervenção, por minuto
 * de atenção pedido. Ordena concorrentes; NÃO é limiar — ganho marginal
 * negativo só coloca o sinal atrás dos outros, nunca o apaga.
 */
export interface MentorMarginalGainInput {
  /** Ganho esperado com a intervenção, 0..1. */
  expectedGain: number;
  /** Ganho esperado sem intervir (o aluno chegaria lá sozinho), 0..1. */
  baselineGain: number;
  /** Minutos de atenção que a fala pede (≥1). */
  attentionMinutes: number;
}

export function marginalGain(input: MentorMarginalGainInput): number {
  const gain = clamp01(input.expectedGain) - clamp01(input.baselineGain);
  const minutes = Math.max(1, finite(input.attentionMinutes, 1));
  return gain / minutes;
}

// ---------------------------------------------------------------------------
// A9 — Memória de resposta e preferência
// ---------------------------------------------------------------------------

/** Como o aluno respondeu a intervenções anteriores (A9). */
export type MentorResponseKind =
  | "aceitou"
  | "negociou" // aceitou com ajuste ("depois", "menor", "outro formato")
  | "ignorou"
  | "resistiu"
  | "corrigiu"; // o Mentor estava errado e o aluno corrigiu

export const MENTOR_RESPONSE_KINDS: readonly MentorResponseKind[] = [
  "aceitou",
  "negociou",
  "ignorou",
  "resistiu",
  "corrigiu",
];

export interface MentorResponseRecord {
  signalType: string;
  contextKey?: string | null;
  response: MentorResponseKind;
  /** Forma usada naquela entrega, para aprender formato preferido. */
  form?: MentorDeliveryForm | null;
  /** Epoch ms. */
  at: number;
}

/**
 * Preferência explícita declarada pelo aluno para um tipo de sinal.
 * Vence qualquer prior aprendido (A9) — mas nem ela suprime: preferência
 * negativa reordena e reformata, o Mentor continua podendo falar do tipo.
 */
export interface MentorExplicitPreference {
  signalType: string;
  /** -1 (evitar priorizar) .. +1 (priorizar). Nunca vira veto. */
  weight: number;
  preferredForm?: MentorDeliveryForm | null;
}

export interface MentorResponseMemory {
  signalType: string;
  contextKey: string | null;
  total: number;
  counts: Record<MentorResponseKind, number>;
  /**
   * Prior aprendido em [-1, 1]: aceitou puxa para cima, resistiu/ignorou
   * para baixo, negociou/corrigiu ficam perto do meio (são sinal de formato
   * e de erro do Mentor, não de rejeição ao tema).
   */
  prior: number;
  /** Forma com mais aceitações registradas, se houver. */
  preferredForm: MentorDeliveryForm | null;
}

const RESPONSE_WEIGHT: Record<MentorResponseKind, number> = {
  aceitou: 1,
  negociou: 0.25,
  corrigiu: 0,
  ignorou: -0.5,
  resistiu: -1,
};

/**
 * Resume a memória de resposta de um tipo (e contexto, quando dado). Sem
 * registros, prior 0 — ausência de histórico não penaliza nem premia.
 */
export function summarizeResponseMemory(
  records: readonly MentorResponseRecord[],
  signalType: string,
  contextKey?: string | null,
): MentorResponseMemory {
  const counts: Record<MentorResponseKind, number> = {
    aceitou: 0,
    negociou: 0,
    ignorou: 0,
    resistiu: 0,
    corrigiu: 0,
  };
  const formAccepts = new Map<MentorDeliveryForm, number>();
  let total = 0;
  let weighted = 0;
  for (const record of records) {
    if (record.signalType !== signalType) continue;
    if (
      contextKey !== undefined &&
      contextKey !== null &&
      (record.contextKey ?? null) !== contextKey
    ) {
      continue;
    }
    counts[record.response] += 1;
    total += 1;
    weighted += RESPONSE_WEIGHT[record.response];
    if (record.response === "aceitou" && record.form) {
      formAccepts.set(record.form, (formAccepts.get(record.form) ?? 0) + 1);
    }
  }
  let preferredForm: MentorDeliveryForm | null = null;
  let bestAccepts = 0;
  for (const form of MENTOR_DELIVERY_FORMS) {
    const accepts = formAccepts.get(form) ?? 0;
    if (accepts > bestAccepts) {
      bestAccepts = accepts;
      preferredForm = form;
    }
  }
  return {
    signalType,
    contextKey: contextKey ?? null,
    total,
    counts,
    prior: total === 0 ? 0 : clamp(weighted / total, -1, 1),
    preferredForm,
  };
}

// ---------------------------------------------------------------------------
// A6/A8 — Decisão em duas etapas auditáveis (seleção ≠ forma)
// ---------------------------------------------------------------------------

/** Candidato a intervenção neste ciclo. */
export interface MentorInterventionCandidate {
  id: string;
  signalType: string;
  needSignals: MentorNeedSignals;
  readiness: MentorReadinessInput;
  boundary: MentorTaskBoundary;
  /** Ganho esperado com/sem intervenção e custo de atenção (B5). */
  gain: MentorMarginalGainInput;
  actionInput?: Omit<MentorActionInput, "need">;
  contextKey?: string | null;
}

export interface MentorRankingContext {
  /** Histórico B1 por tipo, para prematuridade reordenar (nunca calar). */
  timingHistory?: readonly MentorInterventionRecord[];
  /** Memória de resposta A9. */
  responseMemory?: readonly MentorResponseRecord[];
  /** Preferências explícitas do aluno; vencem o prior aprendido. */
  explicitPreferences?: readonly MentorExplicitPreference[];
}

export interface MentorRankedCandidate {
  candidate: MentorInterventionCandidate;
  need: MentorNeedAssessment;
  when: MentorWhenAssessment;
  marginalGain: number;
  /** Ajustes limitados aplicados, item a item, para auditoria. */
  adjustments: {
    boundary: number;
    readiness: number;
    prematurity: number;
    responsePrior: number;
    explicitPreference: number;
  };
  /** Escore final de ORDENAÇÃO. Sempre finito e > 0: ninguém é zerado. */
  score: number;
  /**
   * Sempre true. Este módulo não conhece supressão: ranking ordena a fila,
   * não decide quem pode falar. (Anti-supressão, regra do projeto.)
   */
  speakable: true;
  reasons: string[];
}

/** Teto de cada ajuste: nenhum histórico, sozinho, derruba um sinal. */
export const MENTOR_MAX_ORDERING_ADJUSTMENT = 0.12;

/**
 * Ordena TODOS os candidatos concorrentes (P3/P4). Composição auditável:
 * base = necessidade × intensidade + ganho marginal normalizado; ajustes
 * limitados de fronteira (A3), prontidão (B6), prematuridade histórica
 * (B1), prior de resposta (A9) e preferência explícita (A9, vence o prior).
 *
 * Garantia anti-supressão: o retorno contém exatamente os candidatos de
 * entrada, todos com `speakable: true` e escore > 0, qualquer que seja o
 * histórico de rótulos "cedo"/"nao_precisava" ou de resistência. Ordenação
 * não é portão.
 */
export function rankCandidates(
  candidates: readonly MentorInterventionCandidate[],
  context: MentorRankingContext = {},
): MentorRankedCandidate[] {
  const ranked = candidates.map((candidate) => {
    const need = classifyNeed(candidate.needSignals);
    const typeHistory = (context.timingHistory ?? []).filter(
      (record) => record.signalType === candidate.signalType,
    );
    const when = assessWhen({
      readiness: candidate.readiness,
      boundary: candidate.boundary,
      timingHistory: typeHistory,
    });
    const gain = marginalGain(candidate.gain);

    const memory = summarizeResponseMemory(
      context.responseMemory ?? [],
      candidate.signalType,
      candidate.contextKey ?? null,
    );
    const explicit = (context.explicitPreferences ?? []).find(
      (pref) => pref.signalType === candidate.signalType,
    );

    const reasons: string[] = [...need.reasons, ...when.reasons];
    // Preferência explícita vence o prior: quando existe, o prior não entra.
    const responsePrior = explicit
      ? 0
      : clamp(
          memory.prior * MENTOR_MAX_ORDERING_ADJUSTMENT,
          -MENTOR_MAX_ORDERING_ADJUSTMENT,
          MENTOR_MAX_ORDERING_ADJUSTMENT,
        );
    const explicitPreference = explicit
      ? clamp(
          clamp(explicit.weight, -1, 1) * MENTOR_MAX_ORDERING_ADJUSTMENT,
          -MENTOR_MAX_ORDERING_ADJUSTMENT,
          MENTOR_MAX_ORDERING_ADJUSTMENT,
        )
      : 0;
    if (explicit) {
      reasons.push(
        explicit.weight < 0
          ? "preferência explícita negativa: reordena/reformata, não cala"
          : "preferência explícita positiva do aluno",
      );
    } else if (memory.total > 0) {
      reasons.push(
        `memória de resposta: ${memory.counts.aceitou} aceitou, ${memory.counts.resistiu} resistiu, ${memory.counts.ignorou} ignorou`,
      );
    }

    const prematurity =
      when.timingScore -
      clamp01(
        0.5 +
          when.readiness.orderingHint +
          boundaryOrderingHint(candidate.boundary),
      );

    const adjustments = {
      boundary: boundaryOrderingHint(candidate.boundary),
      readiness: when.readiness.orderingHint,
      prematurity,
      responsePrior,
      explicitPreference,
    };

    const base = 0.35 + 0.45 * need.intensity + clamp(gain, -0.1, 0.2);
    const raw =
      base +
      adjustments.boundary +
      adjustments.readiness +
      adjustments.prematurity +
      adjustments.responsePrior +
      adjustments.explicitPreference;
    // Piso positivo: nem o pior histórico zera um sinal. É ordenação.
    const score = Math.max(raw, 0.01);

    return {
      candidate,
      need,
      when,
      marginalGain: gain,
      adjustments,
      score,
      speakable: true as const,
      reasons,
    };
  });

  // Ordenação estável e determinística: escore desc, id como desempate.
  return ranked.sort(
    (a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id),
  );
}

/** Etapa 1 auditável (A8): qual sinal, com o ranking inteiro registrado. */
export interface MentorSelectionDecision {
  stage: "selecao";
  /** null apenas quando não há candidato algum — nunca por supressão. */
  selectedId: string | null;
  ranking: MentorRankedCandidate[];
  reasons: string[];
}

/**
 * Etapa 1 (A6/A8): seleciona O QUÊ falar, sem decidir a forma. Havendo
 * candidato, sempre há selecionado — histórico negativo muda quem vem
 * primeiro, nunca produz silêncio.
 */
export function selectSignal(
  candidates: readonly MentorInterventionCandidate[],
  context: MentorRankingContext = {},
): MentorSelectionDecision {
  const ranking = rankCandidates(candidates, context);
  const selected = ranking[0] ?? null;
  return {
    stage: "selecao",
    selectedId: selected ? selected.candidate.id : null,
    ranking,
    reasons: selected
      ? [
          `selecionado ${selected.candidate.signalType} (${selected.need.need}/${selected.need.intensityBand})`,
          ...selected.reasons,
        ]
      : ["nenhum candidato neste ciclo"],
  };
}

/** Etapa 2 auditável (A8): como entregar o sinal já selecionado. */
export interface MentorDeliveryDecision {
  stage: "entrega";
  candidateId: string;
  how: MentorHowAssessment;
  reasons: string[];
}

/**
 * Etapa 2 (A6/A8): escolhe a FORMA de entrega do sinal selecionado, sem
 * reabrir a seleção. Preferência explícita de formato vence a forma
 * aprendida na memória de resposta, que vence o padrão por necessidade.
 * Formato é o lugar onde preferência negativa atua: fala mais curta/leve,
 * nunca fala nenhuma.
 */
export function chooseDeliveryForm(
  selected: MentorRankedCandidate,
  context: MentorRankingContext = {},
): MentorDeliveryDecision {
  const { candidate, need } = selected;
  const action = choosePedagogicalAction({
    need: need.need,
    ...candidate.actionInput,
  });
  const reasons: string[] = [`ação pedagógica: ${action}`];

  const explicit = (context.explicitPreferences ?? []).find(
    (pref) => pref.signalType === candidate.signalType,
  );
  const memory = summarizeResponseMemory(
    context.responseMemory ?? [],
    candidate.signalType,
    candidate.contextKey ?? null,
  );

  let form: MentorDeliveryForm;
  if (explicit?.preferredForm) {
    form = explicit.preferredForm;
    reasons.push("formato da preferência explícita do aluno");
  } else if (explicit && explicit.weight < 0) {
    // Preferência negativa reformata para o mais leve — não suprime.
    form = "pergunta_curta";
    reasons.push("preferência negativa: formato leve, fala mantida");
  } else if (memory.preferredForm) {
    form = memory.preferredForm;
    reasons.push("formato com mais aceitações na memória de resposta");
  } else if (
    memory.counts.resistiu + memory.counts.ignorou > memory.counts.aceitou &&
    memory.total > 0
  ) {
    form = "pergunta_curta";
    reasons.push("histórico de resistência: formato leve, fala mantida");
  } else if (need.need === "bloqueio" || action === "reparar_conceito") {
    form = "explicacao";
    reasons.push("bloqueio/reparo pede explicação");
  } else if (need.intensityBand === "forte") {
    form = "chamada";
    reasons.push("intensidade forte pede chamada direta");
  } else if (need.need === "oportunidade") {
    form = "lote_viavel";
    reasons.push("oportunidade entra como lote viável");
  } else {
    form = "status";
    reasons.push("formato padrão de status");
  }

  return {
    stage: "entrega",
    candidateId: candidate.id,
    how: { form, action, reasons },
    reasons,
  };
}

/** Decisão completa nas duas etapas, cada uma auditável separadamente. */
export interface MentorInterventionDecision {
  selection: MentorSelectionDecision;
  /** null apenas sem candidato; com candidato, sempre há entrega. */
  delivery: MentorDeliveryDecision | null;
  /** true sempre que há candidato. Não existe caminho de supressão aqui. */
  willSpeak: boolean;
}

export function decideIntervention(
  candidates: readonly MentorInterventionCandidate[],
  context: MentorRankingContext = {},
): MentorInterventionDecision {
  const selection = selectSignal(candidates, context);
  const selected = selection.ranking[0] ?? null;
  return {
    selection,
    delivery: selected ? chooseDeliveryForm(selected, context) : null,
    willSpeak: selected !== null,
  };
}
