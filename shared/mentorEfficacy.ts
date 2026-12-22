/**
 * Painel de eficácia dos recados: o recado virou ação, conclusão e
 * aprendizagem — ou só abertura?
 *
 * Abertura é métrica fraca (proximal): aparece rotulada como tal e nunca
 * como aprendizagem. O que manda é ação em 60min, conclusão em 24h,
 * descarte/ignore/opt-out por intenção, estudo em dia sem notificação,
 * retorno pós-falta, retenção 7/30 dias em questão variante e acerto sem
 * IA quando o marcador existe. Shadow mode entra como contrafactual:
 * oportunidade elegível não enviada, com o estudo que aconteceu mesmo sem
 * recado. Onde o evento não existe, o painel declara a lacuna em vez de
 * inventar número.
 *
 * Fontes reais já registradas: agenda entregue + turnos proativos entregues
 * (universo), `mentorProactiveFeedback`, timestamps de estudo e de
 * conclusão, tentativas de questão e oportunidades não enviadas. Correlação
 * temporal honesta, não prova de causa; a tela diz as janelas.
 */
import type { MentorFeedbackEvent } from "./mentorProactiveV2";
import {
  sanitizeMentorShadowOpportunities,
  shadowOpportunitiesFromRecords,
  summarizeMentorShadow,
  type MentorOpportunityShadowSource,
  type MentorShadowOpportunity,
  type MentorShadowSummary,
} from "./mentorMeasurement";
import {
  MENTOR_N1_EXPERIMENTS,
  mentorExperimentEnabled,
  sanitizeMentorExperimentConfigs,
  type MentorExperimentSpec,
} from "./experiment";
import { collectStudyActivity } from "./studyStreak";
import { localDayISO } from "./localDay";
import {
  classifyNeed,
  intensityBand,
  summarizeOutcomes,
  type MentorIntensityBand,
  type MentorNeedKind,
  type MentorOutcomeObservation,
  type MentorOutcomeSummary,
} from "./mentorIntervention";

export const MENTOR_EFFICACY_WINDOW_DAYS = 30;
export const MENTOR_EFFICACY_STUDY_WINDOW_MS = 2 * 60 * 60 * 1000;
export const MENTOR_EFFICACY_ACTION_WINDOW_MS = 60 * 60 * 1000;
export const MENTOR_EFFICACY_COMPLETION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Habituação precisa de mais horizonte que a janela principal. */
export const MENTOR_HABITUATION_WINDOW_DAYS = 84;
/** Abaixo disso a semana de exposição é ruído, não sinal de aposentar. */
export const MENTOR_HABITUATION_MIN_SAMPLE = 3;
/** Retenção/sem IA com amostra menor que isso não vira percentual. */
export const MENTOR_LEARNING_MIN_SAMPLE = 10;

export interface MentorEfficacyDelivered {
  messageId?: number | null;
  intent?: string | null;
  /** Epoch ms ou ISO da entrega. */
  at: number | string;
}

/** Opt-out/pausa de uma intenção, quando o evento passar a existir. */
export interface MentorEfficacyOptOut {
  intent?: string | null;
  at: number | string;
}

/** Tentativa mínima para retenção variante e acerto sem IA. */
export interface MentorEfficacyAttempt {
  at: number | string;
  correct?: boolean;
  answered?: boolean;
  /** Questão nunca vista antes (variante/inédita). */
  fresh?: boolean;
  topicId?: number | null;
  /**
   * true = houve ajuda de IA nesta tentativa; false = sem IA.
   * Ausente/null = marcador inexistente; nunca presumir "sem IA".
   */
  assisted?: boolean | null;
}

export interface MentorEfficacyRow {
  key: string;
  delivered: number;
  opened: number;
  ignored: number;
  snoozed: number;
  dismissed: number;
  /** Pausas/opt-outs da intenção na janela (0 sem evento registrado). */
  optOut: number;
  rated: number;
  thumbsUp: number;
  thumbsDown: number;
  /** Abertos com estudo registrado na janela pós-abertura. */
  converted: number;
  /** Estudo registrado em até 60min da entrega (ação, não abertura). */
  action60: number;
  /** Conclusão registrada em até 24h da entrega. */
  completed24: number;
  /** opened / delivered. Métrica fraca: abertura não é aprendizagem. */
  openRate: number;
  /** converted / opened (0 quando nada foi aberto). */
  conversionRate: number;
  action60Rate: number;
  completed24Rate: number;
  ignoredRate: number;
  dismissedRate: number;
}

export interface MentorHabituationWeek {
  /** Semana de exposição da intenção (1 = primeiros 7 dias dela). */
  week: number;
  delivered: number;
  action60: number;
  action60Rate: number;
  /** Ignorados + dispensados na semana. */
  discarded: number;
  discardRate: number;
}

export interface MentorHabituationRow {
  intent: string;
  weeks: MentorHabituationWeek[];
  /**
   * aposentar_ou_redesenhar: ação caiu pela metade ou mais da primeira para
   * a última semana com amostra e o descarte subiu. amostra_pequena: ainda
   * não dá para ler. estavel: sem esse padrão.
   */
  signal: "aposentar_ou_redesenhar" | "estavel" | "amostra_pequena";
}

export interface MentorAutonomyMetrics {
  /** Dias locais da janela com estudo registrado. */
  studyDays: number;
  /** Dias com estudo e nenhum recado entregue: rotina sem empurrão. */
  studyDaysWithoutNotification: number;
  studyWithoutNotificationRate: number;
  /** Faltas de 2+ dias encerradas por um retorno ao estudo na janela. */
  gapReturns: number;
  /** Retornos em que houve recado no dia da volta ou na véspera. */
  returnsWithNotification: number;
  returnsWithoutNotification: number;
  /** Dias desde o último estudo (0 = estudou hoje; null = sem estudo). */
  currentGapDays: number | null;
}

export interface MentorLearningHorizon {
  days: 7 | 30;
  /** Questões variantes/inéditas do tópico após o horizonte. */
  sample: number;
  correct: number;
  accuracy: number;
  available: boolean;
}

export interface MentorLearningMetrics {
  retention: MentorLearningHorizon[];
  unaided: {
    sample: number;
    correct: number;
    accuracy: number;
    available: boolean;
  };
}

/** Lacuna de evento: o painel mostra o que falta medir, sem número falso. */
export type MentorEfficacyGap =
  | "opt_out_sem_evento"
  | "conclusao_sem_evento"
  | "acerto_sem_ia_sem_marcador"
  | "shadow_sem_registro";

export const MENTOR_EFFICACY_GAP_LABELS: Record<MentorEfficacyGap, string> = {
  opt_out_sem_evento:
    "Opt-out por intenção ainda não tem evento registrado; pausar uma intenção não entra nesta conta.",
  conclusao_sem_evento:
    "Conclusão em 24h sem registro de sessão/revisão concluída na janela.",
  acerto_sem_ia_sem_marcador:
    "Acerto sem IA ainda não é medido: as tentativas não marcam se houve ajuda de IA.",
  shadow_sem_registro:
    "Nenhuma oportunidade shadow registrada na janela; sem contrafactual para comparar.",
};

/** Taxonomia necessidade × intensidade (B2) de uma intenção, com desfecho. */
export interface MentorInterventionIntentSummary {
  intent: string;
  delivered: number;
  ignored: number;
  dismissed: number;
  opened: number;
  action60: number;
  completed24: number;
  need: MentorNeedKind;
  /** Escores auditáveis de cada necessidade (classifyNeed). */
  needScores: Record<MentorNeedKind, number>;
  intensity: number;
  intensityBand: MentorIntensityBand;
  needReasons: string[];
  /** Desfecho hierárquico B7/B8 dos recados desta intenção. */
  outcome: MentorOutcomeSummary;
}

/**
 * Resumo de intervenção (big release): taxonomia necessidade × intensidade
 * por intenção a partir da entrega/ignorado/dispensado reais, e desfecho
 * hierárquico onde acerto posterior sem ajuda manda sobre engajamento.
 * Acerto sem IA só entra com marcador `assisted === false`; sem marcador,
 * nada é presumido.
 */
export interface MentorInterventionSummary {
  /** Como os sinais reais viraram taxonomia/desfecho (correlação temporal). */
  basis: string;
  byIntent: MentorInterventionIntentSummary[];
  /** Células necessidade × intensidade com recados entregues na janela. */
  taxonomy: Array<{
    need: MentorNeedKind;
    intensityBand: MentorIntensityBand;
    delivered: number;
    ignored: number;
    dismissed: number;
  }>;
  /** Desfecho hierárquico de todos os recados da janela. */
  outcome: MentorOutcomeSummary;
  /** Marcador de ajuda nas tentativas: sem ele, sem IA não é medido. */
  unaidedMarker: { sample: number; correct: number; available: boolean };
}

export interface MentorEfficacy {
  windowDays: number;
  studyWindowMs: number;
  totals: MentorEfficacyRow;
  byIntent: MentorEfficacyRow[];
  byHourBand: MentorEfficacyRow[];
  shadow: MentorShadowSummary;
  habituation: MentorHabituationRow[];
  autonomy: MentorAutonomyMetrics;
  learning: MentorLearningMetrics;
  gaps: MentorEfficacyGap[];
  /**
   * Campo aditivo do big release (opcional para painel antigo/serializado
   * continuar válido; `aggregateMentorEfficacy` sempre preenche).
   */
  intervention?: MentorInterventionSummary;
}

export const MENTOR_HOUR_BANDS = [
  { key: "madrugada", label: "0h-5h", from: 0, to: 5 },
  { key: "manha", label: "6h-11h", from: 6, to: 11 },
  { key: "tarde", label: "12h-17h", from: 12, to: 17 },
  { key: "noite", label: "18h-23h", from: 18, to: 23 },
] as const;

function emptyRow(key: string): MentorEfficacyRow {
  return {
    key,
    delivered: 0,
    opened: 0,
    ignored: 0,
    snoozed: 0,
    dismissed: 0,
    optOut: 0,
    rated: 0,
    thumbsUp: 0,
    thumbsDown: 0,
    converted: 0,
    action60: 0,
    completed24: 0,
    openRate: 0,
    conversionRate: 0,
    action60Rate: 0,
    completed24Rate: 0,
    ignoredRate: 0,
    dismissedRate: 0,
  };
}

function finishRow(row: MentorEfficacyRow): MentorEfficacyRow {
  const rate = (part: number, total: number) => (total > 0 ? part / total : 0);
  row.openRate = rate(row.opened, row.delivered);
  row.conversionRate = rate(row.converted, row.opened);
  row.action60Rate = rate(row.action60, row.delivered);
  row.completed24Rate = rate(row.completed24, row.delivered);
  row.ignoredRate = rate(row.ignored, row.delivered);
  row.dismissedRate = rate(row.dismissed, row.delivered);
  return row;
}

function parseAt(value: number | string | null | undefined): number {
  if (typeof value === "number") return value;
  return Date.parse(String(value ?? ""));
}

function sortedTimes(
  values: Array<number | string | null | undefined> | undefined,
): number[] {
  return (values ?? [])
    .map((value) => parseAt(value))
    .filter((at) => Number.isFinite(at))
    .sort((a, b) => a - b);
}

/** Primeiro instante depois de `from` dentro da janela, via busca binária. */
function withinAfter(times: number[], from: number, windowMs: number): boolean {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (times[middle] <= from) low = middle + 1;
    else high = middle;
  }
  const first = times[low];
  return first != null && first - from <= windowMs;
}

interface DeliveredMessage {
  messageId: number | null;
  intent: string;
  at: number;
}

function dedupeDelivered(
  delivered: MentorEfficacyDelivered[] | undefined,
  cutoff: number,
  now: number,
): DeliveredMessage[] {
  const byMessage = new Map<string, DeliveredMessage>();
  for (const item of delivered ?? []) {
    const at = parseAt(item?.at);
    if (!Number.isFinite(at) || at < cutoff || at > now) continue;
    const key = item?.messageId != null ? `m:${item.messageId}` : `at:${at}`;
    const previous = byMessage.get(key);
    if (!previous) {
      byMessage.set(key, {
        messageId: item?.messageId ?? null,
        intent: item?.intent || "sem_intent",
        at,
      });
    } else {
      if (previous.intent === "sem_intent" && item?.intent)
        previous.intent = item.intent;
      previous.at = Math.min(previous.at, at);
    }
  }
  return [...byMessage.values()].sort((a, b) => a.at - b.at);
}

function habituationCurve(input: {
  delivered: DeliveredMessage[];
  feedbackByMessage: Map<number, MentorFeedbackEvent[]>;
  studyTimes: number[];
}): MentorHabituationRow[] {
  const byIntent = new Map<string, DeliveredMessage[]>();
  for (const message of input.delivered) {
    const list = byIntent.get(message.intent) ?? [];
    list.push(message);
    byIntent.set(message.intent, list);
  }
  const rows: MentorHabituationRow[] = [];
  for (const [intent, messages] of byIntent) {
    const firstAt = Math.min(...messages.map((message) => message.at));
    const weeks = new Map<number, MentorHabituationWeek>();
    for (const message of messages) {
      const week = Math.floor((message.at - firstAt) / (7 * 86_400_000)) + 1;
      const row =
        weeks.get(week) ??
        ({
          week,
          delivered: 0,
          action60: 0,
          action60Rate: 0,
          discarded: 0,
          discardRate: 0,
        } satisfies MentorHabituationWeek);
      row.delivered += 1;
      if (
        withinAfter(
          input.studyTimes,
          message.at,
          MENTOR_EFFICACY_ACTION_WINDOW_MS,
        )
      ) {
        row.action60 += 1;
      }
      const types = new Set(
        (message.messageId != null
          ? (input.feedbackByMessage.get(message.messageId) ?? [])
          : []
        ).map((event) => event.type),
      );
      if (types.has("ignored") || types.has("dismissed")) row.discarded += 1;
      weeks.set(week, row);
    }
    const sorted = [...weeks.values()].sort((a, b) => a.week - b.week);
    for (const row of sorted) {
      row.action60Rate = row.delivered > 0 ? row.action60 / row.delivered : 0;
      row.discardRate = row.delivered > 0 ? row.discarded / row.delivered : 0;
    }
    const readable = sorted.filter(
      (row) => row.delivered >= MENTOR_HABITUATION_MIN_SAMPLE,
    );
    let signal: MentorHabituationRow["signal"] = "amostra_pequena";
    if (readable.length >= 2) {
      const first = readable[0];
      const last = readable[readable.length - 1];
      const actionCollapsed =
        first.action60Rate > 0 && last.action60Rate <= first.action60Rate / 2;
      const discardRose = last.discardRate > first.discardRate;
      signal =
        actionCollapsed && discardRose ? "aposentar_ou_redesenhar" : "estavel";
    }
    rows.push({ intent, weeks: sorted, signal });
  }
  return rows.sort(
    (a, b) =>
      b.weeks.reduce((sum, week) => sum + week.delivered, 0) -
        a.weeks.reduce((sum, week) => sum + week.delivered, 0) ||
      a.intent.localeCompare(b.intent),
  );
}

function autonomyMetrics(input: {
  delivered: DeliveredMessage[];
  studyTimes: number[];
  cutoff: number;
  now: number;
}): MentorAutonomyMetrics {
  const studyDays = new Set<string>();
  for (const at of input.studyTimes) {
    if (at >= input.cutoff && at <= input.now)
      studyDays.add(localDayISO(new Date(at)));
  }
  const notifiedDays = new Set(
    input.delivered.map((message) => localDayISO(new Date(message.at))),
  );
  const sortedDays = [...studyDays].sort();
  const withoutNotification = sortedDays.filter(
    (day) => !notifiedDays.has(day),
  ).length;

  const dayMs = (day: string) => Date.parse(`${day}T12:00:00`);
  let gapReturns = 0;
  let returnsWithNotification = 0;
  for (let index = 1; index < sortedDays.length; index += 1) {
    const gapDays = Math.round(
      (dayMs(sortedDays[index]) - dayMs(sortedDays[index - 1])) / 86_400_000,
    );
    // Falta = 2+ dias corridos sem estudo entre dois dias de estudo.
    if (gapDays < 3) continue;
    gapReturns += 1;
    const returnDay = sortedDays[index];
    const eve = localDayISO(new Date(dayMs(returnDay) - 86_400_000));
    if (notifiedDays.has(returnDay) || notifiedDays.has(eve))
      returnsWithNotification += 1;
  }
  const lastStudy =
    input.studyTimes.length > 0
      ? input.studyTimes[input.studyTimes.length - 1]
      : null;
  const currentGapDays =
    lastStudy == null
      ? null
      : Math.max(
          0,
          Math.round(
            (dayMs(localDayISO(new Date(input.now))) -
              dayMs(localDayISO(new Date(lastStudy)))) /
              86_400_000,
          ),
        );
  return {
    studyDays: sortedDays.length,
    studyDaysWithoutNotification: withoutNotification,
    studyWithoutNotificationRate:
      sortedDays.length > 0 ? withoutNotification / sortedDays.length : 0,
    gapReturns,
    returnsWithNotification,
    returnsWithoutNotification: gapReturns - returnsWithNotification,
    currentGapDays,
  };
}

function learningMetrics(
  attempts: MentorEfficacyAttempt[] | undefined,
): MentorLearningMetrics {
  const rows = (attempts ?? [])
    .map((attempt) => ({ ...attempt, atMs: parseAt(attempt?.at) }))
    .filter(
      (attempt) =>
        Number.isFinite(attempt.atMs) &&
        attempt.answered !== false &&
        typeof attempt.correct === "boolean",
    )
    .sort((a, b) => a.atMs - b.atMs);

  const firstByTopic = new Map<number, number>();
  for (const row of rows) {
    if (row.topicId == null) continue;
    if (!firstByTopic.has(row.topicId)) firstByTopic.set(row.topicId, row.atMs);
  }
  const retention = ([7, 30] as const).map((days) => {
    const sample = rows.filter((row) => {
      if (row.fresh !== true || row.topicId == null) return false;
      const first = firstByTopic.get(row.topicId);
      return first != null && row.atMs - first >= days * 86_400_000;
    });
    const correct = sample.filter((row) => row.correct === true).length;
    return {
      days,
      sample: sample.length,
      correct,
      accuracy: sample.length > 0 ? correct / sample.length : 0,
      available: sample.length >= MENTOR_LEARNING_MIN_SAMPLE,
    };
  });

  const unaidedRows = rows.filter((row) => row.assisted === false);
  const unaidedCorrect = unaidedRows.filter(
    (row) => row.correct === true,
  ).length;
  return {
    retention,
    unaided: {
      sample: unaidedRows.length,
      correct: unaidedCorrect,
      accuracy:
        unaidedRows.length > 0 ? unaidedCorrect / unaidedRows.length : 0,
      available: unaidedRows.length >= MENTOR_LEARNING_MIN_SAMPLE,
    },
  };
}

/** Primeiro instante depois de `from` dentro da janela, ou null. */
function firstAfter(
  times: number[],
  from: number,
  windowMs: number,
): number | null {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (times[middle] <= from) low = middle + 1;
    else high = middle;
  }
  const first = times[low];
  return first != null && first - from <= windowMs ? first : null;
}

interface InterventionMessageFacts {
  intent: string;
  at: number;
  opened: boolean;
  ignored: boolean;
  dismissed: boolean;
  snoozed: boolean;
  action60: boolean;
  completed24: boolean;
}

/**
 * Taxonomia + desfecho hierárquico a partir dos fatos reais da janela.
 * Sinais de classifyNeed, declarados: erros seguidos = ignorados +
 * dispensados da intenção, tentativas sem avanço = adiados, risco de perda
 * = taxa de ignorados, ganho de oportunidade = taxa de ação em 60min e
 * domínio = taxa de conclusão em 24h. Desfecho por recado: estudou = estudo
 * em 24h, engajou = abriu, acerto sem ajuda = primeira tentativa com
 * marcador `assisted === false` em até 7 dias (com ajuda, `true`); sem
 * marcador, `laterUnaidedCorrect` fica null — nunca presumido sem IA.
 * Correlação temporal honesta: a mesma tentativa pode contar para recados
 * próximos, e nada aqui prova causa.
 */
function interventionSummary(input: {
  messages: InterventionMessageFacts[];
  studyTimes: number[];
  attempts: MentorEfficacyAttempt[] | undefined;
}): MentorInterventionSummary {
  const attemptRows = (input.attempts ?? [])
    .map((attempt) => ({ ...attempt, atMs: parseAt(attempt?.at) }))
    .filter(
      (attempt) =>
        Number.isFinite(attempt.atMs) &&
        attempt.answered !== false &&
        typeof attempt.correct === "boolean",
    )
    .sort((a, b) => a.atMs - b.atMs);
  const unaidedRows = attemptRows.filter((row) => row.assisted === false);

  const observationsByIntent = new Map<string, MentorOutcomeObservation[]>();
  const allObservations: MentorOutcomeObservation[] = [];
  for (const message of input.messages) {
    const resumedAt = firstAfter(
      input.studyTimes,
      message.at,
      MENTOR_EFFICACY_COMPLETION_WINDOW_MS,
    );
    const later = attemptRows.filter(
      (row) => row.atMs > message.at && row.atMs - message.at <= 7 * 86_400_000,
    );
    const firstUnaided = later.find((row) => row.assisted === false);
    const firstAided = later.find((row) => row.assisted === true);
    const effectByDay = new Map<number, { correct: number; total: number }>();
    for (const row of later) {
      if (row.assisted !== false) continue;
      const dayOffset = Math.floor((row.atMs - message.at) / 86_400_000);
      const bucket = effectByDay.get(dayOffset) ?? { correct: 0, total: 0 };
      bucket.total += 1;
      if (row.correct) bucket.correct += 1;
      effectByDay.set(dayOffset, bucket);
    }
    const observation: MentorOutcomeObservation = {
      studiedTopic: resumedAt != null,
      laterUnaidedCorrect: firstUnaided ? firstUnaided.correct === true : null,
      aidedCorrect: firstAided ? firstAided.correct === true : null,
      engaged: message.opened,
      deliveredAt: message.at,
      resumedAt,
      effectByDay: [...effectByDay.entries()].map(([dayOffset, bucket]) => ({
        dayOffset,
        correctRate: bucket.total > 0 ? bucket.correct / bucket.total : 0,
      })),
    };
    allObservations.push(observation);
    const list = observationsByIntent.get(message.intent) ?? [];
    list.push(observation);
    observationsByIntent.set(message.intent, list);
  }

  const factsByIntent = new Map<string, InterventionMessageFacts[]>();
  for (const message of input.messages) {
    const list = factsByIntent.get(message.intent) ?? [];
    list.push(message);
    factsByIntent.set(message.intent, list);
  }
  const byIntent: MentorInterventionIntentSummary[] = [
    ...factsByIntent.entries(),
  ]
    .map(([intent, facts]) => {
      const delivered = facts.length;
      const ignored = facts.filter((fact) => fact.ignored).length;
      const dismissed = facts.filter((fact) => fact.dismissed).length;
      const assessment = classifyNeed({
        errorStreak: ignored + dismissed,
        stuckAttempts: facts.filter((fact) => fact.snoozed).length,
        lossRisk: delivered > 0 ? ignored / delivered : 0,
        opportunityGain:
          delivered > 0
            ? facts.filter((fact) => fact.action60).length / delivered
            : 0,
        mastery:
          delivered > 0
            ? facts.filter((fact) => fact.completed24).length / delivered
            : 0,
      });
      return {
        intent,
        delivered,
        ignored,
        dismissed,
        opened: facts.filter((fact) => fact.opened).length,
        action60: facts.filter((fact) => fact.action60).length,
        completed24: facts.filter((fact) => fact.completed24).length,
        need: assessment.need,
        needScores: assessment.scores,
        intensity: assessment.intensity,
        intensityBand: intensityBand(assessment.intensity),
        needReasons: assessment.reasons,
        outcome: summarizeOutcomes(observationsByIntent.get(intent) ?? []),
      };
    })
    .sort(
      (a, b) => b.delivered - a.delivered || a.intent.localeCompare(b.intent),
    );

  const taxonomyMap = new Map<
    string,
    MentorInterventionSummary["taxonomy"][number]
  >();
  for (const row of byIntent) {
    const key = `${row.need}:${row.intensityBand}`;
    const cell =
      taxonomyMap.get(key) ??
      ({
        need: row.need,
        intensityBand: row.intensityBand,
        delivered: 0,
        ignored: 0,
        dismissed: 0,
      } satisfies MentorInterventionSummary["taxonomy"][number]);
    cell.delivered += row.delivered;
    cell.ignored += row.ignored;
    cell.dismissed += row.dismissed;
    taxonomyMap.set(key, cell);
  }

  return {
    basis:
      "taxonomia por intenção a partir de entrega/ignorado/dispensado/adiado/" +
      "ação em 60min/conclusão em 24h reais da janela; desfecho hierárquico " +
      "com acerto sem ajuda só quando há marcador assisted=false em até 7 " +
      "dias (sem marcador, não medido); correlação temporal, não prova de causa",
    byIntent,
    taxonomy: [...taxonomyMap.values()].sort(
      (a, b) =>
        b.delivered - a.delivered ||
        a.need.localeCompare(b.need) ||
        a.intensityBand.localeCompare(b.intensityBand),
    ),
    outcome: summarizeOutcomes(allObservations),
    unaidedMarker: {
      sample: unaidedRows.length,
      correct: unaidedRows.filter((row) => row.correct === true).length,
      available: unaidedRows.length > 0,
    },
  };
}

export function aggregateMentorEfficacy(input: {
  delivered: MentorEfficacyDelivered[];
  feedback: MentorFeedbackEvent[];
  /** Timestamps de estudo registrado (epoch ms ou ISO). */
  studyAt: Array<number | string | null | undefined>;
  /** Timestamps de conclusão (sessão encerrada, revisão concluída). */
  completedAt?: Array<number | string | null | undefined>;
  /** Oportunidades elegíveis não enviadas (shadow mode). */
  shadow?: MentorShadowOpportunity[];
  /** Opt-outs por intenção, quando o evento existir. */
  optOuts?: MentorEfficacyOptOut[];
  attempts?: MentorEfficacyAttempt[];
  now?: number;
  windowDays?: number;
  studyWindowMs?: number;
}): MentorEfficacy {
  const now = input?.now ?? Date.now();
  const windowDays = input?.windowDays ?? MENTOR_EFFICACY_WINDOW_DAYS;
  const studyWindowMs = input?.studyWindowMs ?? MENTOR_EFFICACY_STUDY_WINDOW_MS;
  const cutoff = now - windowDays * 86_400_000;

  const messages = dedupeDelivered(input?.delivered, cutoff, now);
  const habituationMessages = dedupeDelivered(
    input?.delivered,
    now - MENTOR_HABITUATION_WINDOW_DAYS * 86_400_000,
    now,
  );

  const feedbackByMessage = new Map<number, MentorFeedbackEvent[]>();
  for (const event of input?.feedback ?? []) {
    if (event?.messageId == null) continue;
    const list = feedbackByMessage.get(event.messageId) ?? [];
    list.push(event);
    feedbackByMessage.set(event.messageId, list);
  }

  const studyTimes = sortedTimes(input?.studyAt);
  const completedTimes = sortedTimes(input?.completedAt);

  const totals = emptyRow("total");
  const intentRows = new Map<string, MentorEfficacyRow>();
  const bandRows = new Map<string, MentorEfficacyRow>(
    MENTOR_HOUR_BANDS.map((band) => [band.key, emptyRow(band.key)]),
  );

  const interventionFacts: InterventionMessageFacts[] = [];
  for (const delivered of messages) {
    const events =
      delivered.messageId != null
        ? (feedbackByMessage.get(delivered.messageId) ?? [])
        : [];
    const types = new Set(events.map((event) => event.type));
    const openedEvents = events
      .filter((event) => event.type === "opened" || event.type === "accepted")
      .map((event) => Date.parse(event.at))
      .filter((at) => Number.isFinite(at))
      .sort((a, b) => a - b);
    const opened = openedEvents.length > 0;
    const converted =
      opened && withinAfter(studyTimes, openedEvents[0], studyWindowMs);
    const action60 = withinAfter(
      studyTimes,
      delivered.at,
      MENTOR_EFFICACY_ACTION_WINDOW_MS,
    );
    const completed24 = withinAfter(
      completedTimes,
      delivered.at,
      MENTOR_EFFICACY_COMPLETION_WINDOW_MS,
    );

    interventionFacts.push({
      intent: delivered.intent,
      at: delivered.at,
      opened,
      ignored: types.has("ignored"),
      dismissed: types.has("dismissed"),
      snoozed: types.has("snoozed"),
      action60,
      completed24,
    });

    const hour = new Date(delivered.at).getHours();
    const band =
      MENTOR_HOUR_BANDS.find((row) => hour >= row.from && hour <= row.to) ??
      MENTOR_HOUR_BANDS[0];
    const intentRow =
      intentRows.get(delivered.intent) ?? emptyRow(delivered.intent);
    intentRows.set(delivered.intent, intentRow);

    for (const row of [totals, intentRow, bandRows.get(band.key)!]) {
      row.delivered += 1;
      if (opened) row.opened += 1;
      if (types.has("ignored")) row.ignored += 1;
      if (types.has("snoozed")) row.snoozed += 1;
      if (types.has("dismissed")) row.dismissed += 1;
      if (types.has("thumbs_up")) row.thumbsUp += 1;
      if (types.has("thumbs_down")) row.thumbsDown += 1;
      if (types.has("thumbs_up") || types.has("thumbs_down")) row.rated += 1;
      if (converted) row.converted += 1;
      if (action60) row.action60 += 1;
      if (completed24) row.completed24 += 1;
    }
  }

  for (const optOut of input?.optOuts ?? []) {
    const at = parseAt(optOut?.at);
    if (!Number.isFinite(at) || at < cutoff || at > now) continue;
    totals.optOut += 1;
    const intent = optOut?.intent || "sem_intent";
    const row = intentRows.get(intent) ?? emptyRow(intent);
    row.optOut += 1;
    intentRows.set(intent, row);
  }

  const shadow = summarizeMentorShadow(input?.shadow ?? [], {
    now,
    windowDays,
    studyAt: studyTimes,
  });
  const learning = learningMetrics(input?.attempts);

  const gaps: MentorEfficacyGap[] = [];
  if (!input?.optOuts || input.optOuts.length === 0)
    gaps.push("opt_out_sem_evento");
  if (completedTimes.length === 0) gaps.push("conclusao_sem_evento");
  if (
    !(input?.attempts ?? []).some(
      (attempt) => attempt?.assisted === true || attempt?.assisted === false,
    )
  ) {
    gaps.push("acerto_sem_ia_sem_marcador");
  }
  if (shadow.total === 0) gaps.push("shadow_sem_registro");

  return {
    windowDays,
    studyWindowMs,
    totals: finishRow(totals),
    byIntent: [...intentRows.values()]
      .map(finishRow)
      .sort((a, b) => b.delivered - a.delivered || a.key.localeCompare(b.key)),
    byHourBand: MENTOR_HOUR_BANDS.map((band) =>
      finishRow(bandRows.get(band.key)!),
    ),
    shadow,
    habituation: habituationCurve({
      delivered: habituationMessages,
      feedbackByMessage,
      studyTimes,
    }),
    autonomy: autonomyMetrics({
      delivered: messages,
      studyTimes,
      cutoff,
      now,
    }),
    learning,
    gaps,
    intervention: interventionSummary({
      messages: interventionFacts,
      studyTimes,
      attempts: input?.attempts,
    }),
  };
}

export interface MentorExperimentPanelRow extends MentorExperimentSpec {
  enabled: boolean;
  enrolledAt: string | null;
  disabledAt: string | null;
}

/**
 * Monta o painel a partir das coleções que servidor e Dexie já têm, com a
 * mesma conta dos dois lados. Só consome registro existente: agenda, turnos,
 * feedback, estudo/conclusão, tentativas, oportunidades não enviadas e a
 * configuração opt-in dos experimentos em settings.
 */
export function buildMentorEfficacyPanel(input: {
  agenda: Array<{
    kind?: string | null;
    messageId?: number | null;
    intent?: string | null;
    deliveredAt?: string | null;
    at: string;
  }>;
  turns: Array<{
    delivered?: boolean;
    messageId?: number | null;
    contextHash?: string | null;
    at: string;
  }>;
  feedback: MentorFeedbackEvent[];
  settings?: {
    studySessionLog?: Array<{ endedAt?: string | null }> | null;
    mentorShadowOpportunities?: unknown;
    mentorExperiments?: unknown;
    [key: string]: unknown;
  } | null;
  revisions?: Array<{
    completed?: boolean | null;
    completedAt?: string | null;
  }> | null;
  errors?: Array<{ createdAt?: string | null }> | null;
  opportunities?: MentorOpportunityShadowSource[] | null;
  attempts?: Array<{
    createdAt?: string | null;
    correct?: boolean;
    answered?: boolean;
    fresh?: boolean;
    topicId?: number | null;
    assisted?: boolean | null;
  }> | null;
  now?: number;
}): MentorEfficacy & { experiments: MentorExperimentPanelRow[] } {
  const agenda = (input.agenda ?? []).filter(
    (item) => item.kind !== "follow_up",
  );
  const delivered = [
    ...agenda.map((item) => ({
      messageId: item.messageId ?? null,
      intent: item.intent ?? null,
      at: item.deliveredAt ?? item.at,
    })),
    ...(input.turns ?? [])
      .filter(
        (turn) =>
          turn.delivered &&
          turn.messageId != null &&
          !String(turn.contextHash ?? "").startsWith("follow_up:") &&
          !String(turn.contextHash ?? "").startsWith("agenda:"),
      )
      .map((turn) => ({
        messageId: turn.messageId ?? null,
        intent: null,
        at: turn.at,
      })),
  ];
  const settings = input.settings ?? {};
  const studyAt = collectStudyActivity({
    settings: settings as Parameters<
      typeof collectStudyActivity
    >[0]["settings"],
    revisions: input.revisions,
    errors: input.errors,
  }).filter((value): value is string => Boolean(value));
  const completedAt = [
    ...(settings.studySessionLog ?? []).map((session) => session?.endedAt),
    ...(input.revisions ?? [])
      .filter((revision) => revision?.completed)
      .map((revision) => revision?.completedAt),
  ].filter((value): value is string => Boolean(value));
  const shadow = sanitizeMentorShadowOpportunities([
    ...sanitizeMentorShadowOpportunities(settings.mentorShadowOpportunities),
    ...shadowOpportunitiesFromRecords(input.opportunities),
  ]);
  // Opt-out por intenção: controle "pausado" registrado em settings pela
  // frente de proatividade. Ausente = lacuna declarada, nunca zero inventado.
  const intentControls =
    settings.mentorIntentControls &&
    typeof settings.mentorIntentControls === "object"
      ? (settings.mentorIntentControls as Record<
          string,
          { mode?: string; updatedAt?: number }
        >)
      : null;
  const optOuts = intentControls
    ? Object.entries(intentControls)
        .filter(
          ([, control]) =>
            control?.mode === "pausado" &&
            typeof control.updatedAt === "number" &&
            Number.isFinite(control.updatedAt),
        )
        .map(([intent, control]) => ({
          intent,
          at: control.updatedAt as number,
        }))
    : undefined;
  const efficacy = aggregateMentorEfficacy({
    delivered,
    feedback: input.feedback,
    studyAt,
    completedAt,
    shadow,
    optOuts,
    attempts: (input.attempts ?? []).map((attempt) => ({
      at: attempt.createdAt ?? "",
      correct: attempt.correct,
      answered: attempt.answered,
      fresh: attempt.fresh,
      topicId: attempt.topicId ?? null,
      assisted: attempt.assisted ?? null,
    })),
    now: input.now,
  });
  const configs = sanitizeMentorExperimentConfigs(settings.mentorExperiments);
  return {
    ...efficacy,
    experiments: MENTOR_N1_EXPERIMENTS.map((spec) => {
      const config = configs.find((row) => row.experimentId === spec.id);
      return {
        ...spec,
        enabled: mentorExperimentEnabled(configs, spec.id),
        enrolledAt: config?.enrolledAt ?? null,
        disabledAt: config?.disabledAt ?? null,
      };
    }),
  };
}
