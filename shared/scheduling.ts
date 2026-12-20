/**
 * Lógica de agendamento de revisões e testes.
 * Baseado no método do Dr. José Mário Chaves (25/50 dias + testes aleatórios).
 *
 * Este módulo é compartilhado entre server (routers.ts) e client (localDb.ts)
 * para eliminar duplicação de código.
 */

export interface ScheduleParams {
  testIntervalDays: number;
  revisionIntervalDays: number;
  revisionSecondPhaseDays: number;
  revisionsEnabled: boolean;
  /**
   * Retenção-alvo (0..1) da camada de retenção abaixo. Aditivo: a geração
   * clássica 25/50 não muda com ele, e agendamento existente nunca é
   * reescrito por trocar o alvo (ver planRetentionAdjustments).
   */
  retentionTarget?: number;
}

export interface ScheduledActivity {
  date: Date;
  revisionNumber: number;
  type: "revision" | "test";
}

export const DEFAULT_RETENTION_TARGET = 0.9;
export const MIN_RETENTION_TARGET = 0.7;
export const MAX_RETENTION_TARGET = 0.97;

const DEFAULT_PARAMS: ScheduleParams = {
  testIntervalDays: 3,
  revisionIntervalDays: 25,
  revisionSecondPhaseDays: 50,
  revisionsEnabled: true,
  retentionTarget: DEFAULT_RETENTION_TARGET,
};

/**
 * Aceita fração (0.85) ou percentual (85). Fora da faixa suportada devolve
 * null em vez de fingir precisão: alvo acima de 97% explodiria a carga e
 * abaixo de 70% deixa de ser revisão espaçada útil para prova.
 */
export function sanitizeRetentionTarget(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const fraction = numeric > 1 ? numeric / 100 : numeric;
  if (fraction < MIN_RETENTION_TARGET || fraction > MAX_RETENTION_TARGET) {
    return null;
  }
  return Math.round(fraction * 1000) / 1000;
}

export function isValidRetentionTarget(value: unknown): boolean {
  return sanitizeRetentionTarget(value) !== null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Faixa aceita para o intervalo da 2ª fase, a mesma do zod do servidor
 * (auth.updateSettings). O caminho local (Dexie) não passa pelo zod, então a
 * regra mora aqui e os dois caminhos a consultam: sem ela, 0 ou negativo
 * gravado no aparelho gerava as 10 revisões da fase 2 no mesmo dia ou para
 * trás, em silêncio.
 */
export function isValidRevisionSecondPhaseDays(
  value: unknown,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 1 &&
    value <= 365
  );
}

function sanitizeRevisionSecondPhaseDays(value: unknown): number {
  return isValidRevisionSecondPhaseDays(value)
    ? value
    : DEFAULT_PARAMS.revisionSecondPhaseDays;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function getScheduleParams(
  settings?: {
    testIntervalDays?: number;
    revisionIntervalDays?: number;
    revisionSecondPhaseDays?: number;
    retentionTarget?: number;
    desiredRetention?: number;
  } | null,
): ScheduleParams {
  const revisionIntervalDays =
    settings?.revisionIntervalDays ?? DEFAULT_PARAMS.revisionIntervalDays;
  return {
    testIntervalDays:
      settings?.testIntervalDays ?? DEFAULT_PARAMS.testIntervalDays,
    revisionIntervalDays,
    revisionSecondPhaseDays: sanitizeRevisionSecondPhaseDays(
      settings?.revisionSecondPhaseDays,
    ),
    revisionsEnabled: revisionIntervalDays > 0,
    // Settings antigos não têm a chave: cai no padrão sem tocar em nada
    // que já existe. É a migração inteira desta camada.
    retentionTarget:
      sanitizeRetentionTarget(
        settings?.retentionTarget ?? settings?.desiredRetention,
      ) ?? DEFAULT_RETENTION_TARGET,
  };
}

export function calculateRevisionDates(
  studyDate: Date,
  params: ScheduleParams,
): ScheduledActivity[] {
  if (!params.revisionsEnabled) return [];

  const revisions: ScheduledActivity[] = [];
  let currentDate = new Date(studyDate);

  // Fase 1: 5 revisões com intervalo de phase1 dias
  for (let i = 1; i <= 5; i++) {
    currentDate = addDays(currentDate, params.revisionIntervalDays);
    revisions.push({
      date: new Date(currentDate),
      revisionNumber: i,
      type: "revision",
    });
  }

  // Fase 2: 10 revisões com intervalo de phase2 dias. Params montados fora
  // de getScheduleParams também passam pela mesma faixa: intervalo inválido
  // cai no padrão em vez de agendar para trás.
  const secondPhaseDays = sanitizeRevisionSecondPhaseDays(
    params.revisionSecondPhaseDays,
  );
  for (let i = 6; i <= 15; i++) {
    currentDate = addDays(currentDate, secondPhaseDays);
    revisions.push({
      date: new Date(currentDate),
      revisionNumber: i,
      type: "revision",
    });
  }

  return revisions;
}

export function generateRandomTests(
  studyDate: Date,
  revisions: Pick<ScheduledActivity, "date" | "revisionNumber">[],
  testIntervalDays: number,
): ScheduledActivity[] {
  // 0 = simulados desativados (ScheduleDialog); sem esta guarda o while
  // abaixo nunca avança a data e trava a aba/servidor em loop infinito.
  if (!Number.isFinite(testIntervalDays) || testIntervalDays <= 0) return [];
  const tests: ScheduledActivity[] = [];
  let previousDate = new Date(studyDate);
  let testNumber = 1;

  for (const revision of revisions) {
    let currentTestDate = addDays(previousDate, testIntervalDays);

    // Gera testes enquanto couber antes da próxima revisão (com margem de 2 dias)
    while (
      currentTestDate.getTime() <
      revision.date.getTime() - 2 * MS_PER_DAY
    ) {
      tests.push({
        date: new Date(currentTestDate),
        revisionNumber: testNumber++,
        type: "test",
      });
      const daysToNext =
        testIntervalDays +
        Math.floor(Math.random() * Math.max(1, testIntervalDays));
      currentTestDate = addDays(currentTestDate, daysToNext);
    }

    previousDate = revision.date;
  }

  return tests;
}

/**
 * Gera todas as atividades (revisões + testes) para um tópico estudado em `studyDate`,
 * já ordenadas por data crescente.
 */
export function buildSchedule(
  studyDate: Date,
  params: ScheduleParams,
): ScheduledActivity[] {
  const revisions = calculateRevisionDates(studyDate, params);
  const tests = generateRandomTests(
    studyDate,
    revisions,
    params.testIntervalDays,
  );
  return [...revisions, ...tests].sort(
    (a, b) => a.date.getTime() - b.date.getTime(),
  );
}

/** Formata uma Date como string YYYY-MM-DD usando o calendário local.
 *  Não usar toISOString aqui: à noite no Brasil o UTC já é o dia seguinte,
 *  o que deslocava revisões e fazia datas "sumirem" do calendário. */
export function formatDateForDb(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Camada de retenção-alvo (M2 da pesquisa de 20/12/2026).
 *
 * O que isto é: uma aproximação transparente e segura de scheduler com
 * retenção-alvo configurável. Cada tópico tem uma estabilidade estimada
 * (dias até a recordação prevista cair a ~90%) derivada do histórico real
 * de recuperações; o intervalo seguinte é o dia em que a curva prevista
 * cruza o alvo escolhido (85%, 90%...). Alvo maior = intervalo menor =
 * mais revisões por dia. Esse custo é calculado e mostrado, não escondido.
 *
 * O que isto NÃO é: FSRS completo. Um FSRS de verdade exigiria, e ficou
 * de fora de propósito:
 *  - estado DSR (dificuldade, estabilidade, recuperabilidade) persistido
 *    por item, atualizado a cada revisão com nota (errei/difícil/bom/fácil);
 *  - pesos do modelo ajustados aos logs do próprio aluno (otimizador),
 *    não constantes genéricas como as daqui;
 *  - validação de calibração previsto x observado nos dados do SOE antes
 *    de vender qualquer número como probabilidade real;
 *  - migração do histórico para esse estado, com backup e reversão.
 * Sem isso, chamar de FSRS seria rótulo. A curva fixa 25/50 também não é
 * lei: ela segue como geração clássica existente, intacta; esta camada só
 * estima, prioriza e propõe ajustes — nunca apaga nem reescreve o passado.
 */

/** Piso de intervalo: recuperar com o conteúdo fresco rende pouco. */
export const MIN_RETENTION_INTERVAL_DAYS = 3;
export const MAX_RETENTION_INTERVAL_DAYS = 180;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Recordação prevista após `days` para uma estabilidade dada.
 * Forma de lei de potência R = 1 / (1 + t/(9S)): em t = S, R = 90%.
 * É aproximação genérica, não modelo ajustado ao aluno.
 */
export function predictedRetention(
  daysSinceRecall: number,
  stabilityDays: number,
): number {
  const stability = Number(stabilityDays);
  if (!Number.isFinite(stability) || stability <= 0) return 0;
  const days = Math.max(0, Number(daysSinceRecall) || 0);
  return round2(1 / (1 + days / (9 * stability)));
}

/** Dias até a recordação prevista cruzar o alvo, para a estabilidade dada. */
export function intervalForRetentionTarget(
  stabilityDays: number,
  retentionTarget: number,
): number {
  const stability = Number(stabilityDays);
  const target =
    sanitizeRetentionTarget(retentionTarget) ?? DEFAULT_RETENTION_TARGET;
  if (!Number.isFinite(stability) || stability <= 0) {
    return MIN_RETENTION_INTERVAL_DAYS;
  }
  const raw = 9 * stability * (1 / target - 1);
  return clamp(
    Math.round(raw),
    MIN_RETENTION_INTERVAL_DAYS,
    MAX_RETENTION_INTERVAL_DAYS,
  );
}

export interface TopicMemoryHistory {
  /** Dias (YYYY-MM-DD) com recuperação correta registrada. */
  correctRecallDays?: string[];
  /** Erros/lapsos registrados no tópico. */
  lapses?: number;
  /** Acerto histórico 0..1 (ou 0..100), quando conhecido. */
  accuracy?: number | null;
  questionsResolved?: number;
}

export interface TopicMemoryEstimate {
  stabilityDays: number;
  spacedRecalls: number;
  /** false = estimativa é chute inicial, sem histórico que a sustente. */
  measured: boolean;
  reason: string;
}

/**
 * Estabilidade estimada a partir do histórico, sem inventar precisão:
 * sem recuperação registrada vale o piso e `measured` é false. Cada
 * recuperação espaçada (gap >= 3 dias) bem-sucedida alonga a estabilidade
 * na proporção do maior gap já vencido; lapso encurta. É heurística
 * declarada, não parâmetro ajustado.
 */
export function estimateStabilityDays(
  history: TopicMemoryHistory,
): TopicMemoryEstimate {
  const days = [
    ...new Set(
      (history.correctRecallDays || []).filter(
        (day) => typeof day === "string" && /^\d{4}-\d{2}-\d{2}/.test(day),
      ),
    ),
  ].sort();
  const lapses = Math.max(0, Math.trunc(Number(history.lapses) || 0));
  let accuracy: number | null = null;
  if (
    typeof history.accuracy === "number" &&
    Number.isFinite(history.accuracy)
  ) {
    accuracy = history.accuracy > 1 ? history.accuracy / 100 : history.accuracy;
    accuracy = clamp(accuracy, 0, 1);
  }

  if (days.length === 0) {
    const resolved = Math.max(0, Number(history.questionsResolved) || 0);
    if (resolved > 0 && accuracy !== null) {
      const stability = clamp(Math.round(3 + accuracy * 14), 3, 30);
      return {
        stabilityDays: stability,
        spacedRecalls: 0,
        measured: false,
        reason: `Sem recuperação espaçada registrada; estimativa inicial pelo acerto em ${resolved} questões.`,
      };
    }
    return {
      stabilityDays: MIN_RETENTION_INTERVAL_DAYS,
      spacedRecalls: 0,
      measured: false,
      reason: "Sem histórico de recuperação; estabilidade inicial mínima.",
    };
  }

  let spacedRecalls = 1;
  let longestGap = 0;
  let anchor = days[0];
  for (const day of days.slice(1)) {
    const gap = Math.round(
      (Date.parse(`${day.slice(0, 10)}T12:00:00`) - // sweep-ok: dia local ISO já normalizado
        Date.parse(`${anchor.slice(0, 10)}T12:00:00`)) / // sweep-ok: dia local ISO já normalizado
        MS_PER_DAY,
    );
    if (gap >= MIN_RETENTION_INTERVAL_DAYS) {
      spacedRecalls += 1;
      longestGap = Math.max(longestGap, gap);
      anchor = day;
    }
  }

  let stability = Math.max(
    MIN_RETENTION_INTERVAL_DAYS,
    longestGap > 0 ? longestGap * 1.4 : 7,
  );
  stability *= 1 + Math.min(4, spacedRecalls - 1) * 0.25;
  if (accuracy !== null) stability *= 0.7 + accuracy * 0.6;
  stability /= 1 + lapses * 0.35;

  return {
    stabilityDays: clamp(Math.round(stability), 3, MAX_RETENTION_INTERVAL_DAYS),
    spacedRecalls,
    measured: spacedRecalls >= 2,
    reason:
      spacedRecalls >= 2
        ? `${spacedRecalls} recuperações espaçadas registradas; maior intervalo vencido de ${longestGap} dias.`
        : "Uma recuperação registrada; estimativa ainda fraca.",
  };
}

export interface NextReviewInterval {
  intervalDays: number;
  retentionTarget: number;
  predictedRetentionAtInterval: number;
  cappedByExam: boolean;
  explanation: string;
}

/**
 * Intervalo seguinte para o alvo, com teto pela prova: revisão marcada
 * para depois da prova não serve; perto dela o intervalo encurta para
 * caber antes, mesmo abaixo do piso de espaçamento (mínimo 1 dia).
 */
export function nextReviewInterval(input: {
  stabilityDays: number;
  retentionTarget?: number;
  daysUntilExam?: number | null;
  maxIntervalDays?: number;
}): NextReviewInterval {
  const target =
    sanitizeRetentionTarget(input.retentionTarget) ?? DEFAULT_RETENTION_TARGET;
  const maxInterval = clamp(
    Math.trunc(Number(input.maxIntervalDays) || MAX_RETENTION_INTERVAL_DAYS),
    MIN_RETENTION_INTERVAL_DAYS,
    MAX_RETENTION_INTERVAL_DAYS,
  );
  let interval = Math.min(
    intervalForRetentionTarget(input.stabilityDays, target),
    maxInterval,
  );
  let cappedByExam = false;
  const daysUntilExam =
    input.daysUntilExam == null ? Number.NaN : Number(input.daysUntilExam);
  if (Number.isFinite(daysUntilExam) && daysUntilExam >= 0) {
    const lastUseful = Math.max(1, Math.floor(daysUntilExam) - 1);
    if (interval > lastUseful) {
      interval = lastUseful;
      cappedByExam = true;
    }
  }
  const targetPct = Math.round(target * 100);
  return {
    intervalDays: interval,
    retentionTarget: target,
    predictedRetentionAtInterval: predictedRetention(
      interval,
      input.stabilityDays,
    ),
    cappedByExam,
    explanation: cappedByExam
      ? `Intervalo de ${interval} dias para caber antes da prova; o alvo de ${targetPct}% pediria mais espaçamento.`
      : `Intervalo de ${interval} dias para revisar quando a recordação prevista cair a cerca de ${targetPct}%. Estimativa, não garantia.`,
  };
}

export interface RetentionLoadEstimate {
  retentionTarget: number;
  topics: number;
  /** Revisões por dia em regime, somando 1/intervalo de cada tópico. */
  reviewsPerDay: number;
  minutesPerDay: number;
  dailyCap: number;
  /** true quando a carga do alvo não cabe no teto diário. */
  overCap: boolean;
  /** Dias para drenar o backlog no teto, sem contar o que vence no caminho. */
  backlogDays: number | null;
  explanation: string;
}

/**
 * Custo carga x retenção de um alvo, para o aluno escolher sabendo o preço:
 * subir o alvo encurta intervalos e aumenta revisões/dia; se passar do
 * teto diário, a fila atrasa e a retenção real cai abaixo do alvo.
 */
export function retentionLoadEstimate(input: {
  stabilityDaysList: number[];
  retentionTarget?: number;
  dailyCap?: number;
  minutesPerReview?: number;
  backlog?: number;
}): RetentionLoadEstimate {
  const target =
    sanitizeRetentionTarget(input.retentionTarget) ?? DEFAULT_RETENTION_TARGET;
  const list = (input.stabilityDaysList || []).filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const reviewsPerDay = list.reduce(
    (sum, stability) => sum + 1 / intervalForRetentionTarget(stability, target),
    0,
  );
  const minutesPerReview = clamp(Number(input.minutesPerReview) || 5, 1, 60);
  const dailyCap = Math.max(0, Math.trunc(Number(input.dailyCap) || 0));
  const backlog = Math.max(0, Math.trunc(Number(input.backlog) || 0));
  const overCap = dailyCap > 0 && reviewsPerDay > dailyCap;
  const targetPct = Math.round(target * 100);
  return {
    retentionTarget: target,
    topics: list.length,
    reviewsPerDay: round2(reviewsPerDay),
    minutesPerDay: Math.round(reviewsPerDay * minutesPerReview),
    dailyCap,
    overCap,
    backlogDays:
      backlog > 0 && dailyCap > 0 ? Math.ceil(backlog / dailyCap) : null,
    explanation:
      list.length === 0
        ? "Sem tópicos com histórico para estimar a carga."
        : overCap
          ? `Alvo de ${targetPct}% pede cerca de ${round2(reviewsPerDay)} revisões/dia em ${list.length} tópicos, acima do teto de ${dailyCap}/dia: a fila atrasaria e a retenção real ficaria abaixo do alvo.`
          : `Alvo de ${targetPct}% pede cerca de ${round2(reviewsPerDay)} revisões/dia em ${list.length} tópicos (estimativa pelo histórico atual).`,
  };
}

export interface RetentionAdjustmentProposal {
  id: number;
  topicId: number;
  from: string;
  to: string;
  intervalDays: number;
  reason: string;
}

export interface RetentionRevisionLike {
  id: number;
  topicId: number;
  scheduledDate: string;
  completed?: boolean;
  ignored?: boolean;
}

function addDaysToDayKey(dayKey: string, days: number): string {
  const date = new Date(`${dayKey.slice(0, 10)}T12:00:00`); // sweep-ok: chave de dia local
  date.setDate(date.getDate() + days);
  return formatDateForDb(date);
}

/**
 * Migração segura para o alvo de retenção: só PROPÕE mover revisões
 * pendentes futuras, uma por tópico (a mais próxima), para a data que o
 * alvo sugere a partir de hoje. Não apaga, não toca concluída/ignorada/
 * vencida, não encurta para antes de hoje e rodar de novo sobre o
 * resultado não propõe nada (idempotente). Quem aplica grava com backup,
 * como no spacingGuard; sem aplicar, o agendamento existente fica intacto.
 */
export function planRetentionAdjustments(input: {
  revisions: RetentionRevisionLike[];
  stabilityByTopic: Map<number, number> | Record<number, number>;
  retentionTarget?: number;
  today: string;
  daysUntilExam?: number | null;
}): RetentionAdjustmentProposal[] {
  const today = String(input.today || "").slice(0, 10); // sweep-ok: dia local ISO de entrada
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return [];
  const stabilityOf = (topicId: number): number | null => {
    const value =
      input.stabilityByTopic instanceof Map
        ? input.stabilityByTopic.get(topicId)
        : input.stabilityByTopic[topicId];
    return Number.isFinite(value) && Number(value) > 0 ? Number(value) : null;
  };

  const nextByTopic = new Map<number, RetentionRevisionLike>();
  for (const revision of input.revisions || []) {
    if (!revision || revision.completed || revision.ignored) continue;
    const day = String(revision.scheduledDate || "").slice(0, 10); // sweep-ok: data local agendada
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < today) continue;
    const current = nextByTopic.get(revision.topicId);
    if (!current || day < String(current.scheduledDate).slice(0, 10)) { // sweep-ok: data local agendada
      nextByTopic.set(revision.topicId, revision);
    }
  }

  const proposals: RetentionAdjustmentProposal[] = [];
  for (const revision of nextByTopic.values()) {
    const stability = stabilityOf(revision.topicId);
    if (stability === null) continue;
    const next = nextReviewInterval({
      stabilityDays: stability,
      retentionTarget: input.retentionTarget,
      daysUntilExam: input.daysUntilExam,
    });
    const to = addDaysToDayKey(today, next.intervalDays);
    const from = String(revision.scheduledDate).slice(0, 10); // sweep-ok: data local agendada
    if (to === from) continue;
    proposals.push({
      id: revision.id,
      topicId: revision.topicId,
      from,
      to,
      intervalDays: next.intervalDays,
      reason: next.explanation,
    });
  }
  return proposals.sort((a, b) => a.id - b.id);
}
