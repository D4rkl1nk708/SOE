/**
 * Fila de revisões — camada de EXIBIÇÃO/PRIORIZAÇÃO.
 *
 * Este módulo NÃO cria, apaga nem reagenda revisões: a geração 25/50 continua
 * em `shared/scheduling.ts` (buildSchedule) e nada aqui a altera. Ele apenas
 * ordena o que já venceu e corta o topo em N, para a fila não virar ruído
 * (o usuário real tinha 8.316 revisões vencidas e 688 feitas na vida).
 *
 * Score = fraqueza do tópico × peso da disciplina × fator de atraso
 * (saturado) × peso no edital × proximidade da prova. Os dois últimos só
 * entram quando o chamador informa; sem eles o comportamento é o de antes.
 *
 * A fila do dia é INTERCALADA entre disciplinas (P11/F1–F4, reviewDose):
 * `buildReviewSession` faz round-robin entre matérias para o backlog gigante
 * de uma disciplina só não monopolizar o cap do dia. Intercalar muda ordem e
 * seleção dentro do cap — nunca remove ninguém: quem não entra na sessão
 * continua em `waiting`, e `dueTotal`/`cap` seguem os mesmos.
 */

import {
  buildReviewSession,
  doseForType,
  type KnowledgeType,
  type ReviewDose,
} from "./reviewDose";

export type { KnowledgeType, ReviewDose };

export interface ReviewLike {
  id: number;
  topicId: number;
  type: "revision" | "test";
  scheduledDate: string;
  revisionNumber?: number;
  completed: boolean;
  ignored: boolean;
}

export interface QueueTopicLike {
  id: number;
  disciplineId: number;
  performance?: {
    accuracy?: number;
    correctCount?: number;
    errorCount?: number;
    questionsResolved?: number;
  } | null;
}

export interface QueueDisciplineLike {
  id: number;
  /** Nome da disciplina, quando o chamador tem: infere o tipo de conhecimento. */
  name?: string | null;
  weight?: number;
  performance?: { accuracy?: number } | null;
}

export interface PrioritizedReview<T extends ReviewLike = ReviewLike> {
  revision: T;
  score: number;
  weakness: number;
  disciplineWeight: number;
  lateness: number;
  daysLate: number;
  /** Peso do tópico no edital (incidência 0..1), quando conhecido. */
  editalWeight?: number;
  /** Fator de proximidade da prova aplicado (1 = sem efeito). */
  examProximity?: number;
  /** Por que este item está nesta posição, em linguagem do aluno. */
  priorityReason?: string;
  /** Outras revisões pendentes do MESMO tópico (o tópico é um cartão só). */
  sameTopicPending?: number;
  /** Tipo de conhecimento inferido da disciplina (F4); padrão factual. */
  knowledgeType?: KnowledgeType;
  /** Dose de revisão do tipo (F1/F2/F4): atividades e espaçamento. */
  dose?: ReviewDose;
}

export interface ReviewQueueResult<T extends ReviewLike = ReviewLike> {
  /** Top N da fila (priorizado), pronto para exibir. */
  queue: PrioritizedReview<T>[];
  /** O restante do que venceu, recolhido em "Em espera". Nada é apagado. */
  waiting: PrioritizedReview<T>[];
  /** Total de revisões pendentes vencendo hoje ou antes. */
  dueTotal: number;
  /** Limite efetivo aplicado (0 = sem limite). */
  cap: number;
  /**
   * Resumo da sessão intercalada (anti-dominância): distribuição da fila do
   * dia por disciplina e a maior fatia de uma disciplina só. O restante do
   * backlog segue contabilizado em `waiting` — nada é descartado.
   */
  session: {
    distributionBySubject: Record<string, number>;
    maxSubjectShare: number;
    remainingBacklog: number;
    totalBacklog: number;
  };
}

/** Minúsculas sem acento, para casar nome de disciplina de forma geral. */
function normalizeDisciplineName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * F4 — tipo de conhecimento a partir do nome da disciplina, por regra geral
 * sobre o nome normalizado (nunca lista de nomes exatos de um edital):
 * cálculo/TI/contabilidade/raciocínio lógico são procedurais (questão
 * variada + explicação do erro); o resto é factual (recuperação espaçada).
 * Sem nome, factual — o padrão seguro, sem inventar tipo.
 */
export function inferKnowledgeType(
  disciplineName?: string | null,
): KnowledgeType {
  if (!disciplineName?.trim()) return "factual";
  const name = normalizeDisciplineName(disciplineName);
  const procedural =
    /\b(calculo|matematica|estatistica|geometria|algebra|trigonometria)\b/.test(
      name,
    ) ||
    /\b(raciocinio logico|logica|argumentacao logica)\b/.test(name) ||
    /\b(contabilidade|contabil|contabeis|auditoria contabil)\b/.test(name) ||
    /\b(tecnologia da informacao|informatica|programacao|banco de dados|redes de computadores|sistemas de informacao|engenharia de software|ciencia da computacao|ti)\b/.test(
      name,
    );
  return procedural ? "procedural" : "factual";
}

export const DEFAULT_DAILY_REVIEW_CAP = 25;

/** Peso máximo aplicado ao fator de atraso (evita que uma revisão de 2024 domine tudo). */
const MAX_LATENESS_FACTOR = 6;

/** Tópico sem nenhuma questão respondida: prioridade máxima explícita. */
const UNMEASURED_WEAKNESS = 1.1;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Converte "YYYY-MM-DD" em Date local (não usar new Date(str): vira UTC). */
export function parseDbDate(value: string): Date | null {
  if (!value || typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function daysBetween(from: Date, to: Date): number {
  const fromMidnight = new Date(
    from.getFullYear(),
    from.getMonth(),
    from.getDate(),
  ).getTime();
  const toMidnight = new Date(
    to.getFullYear(),
    to.getMonth(),
    to.getDate(),
  ).getTime();
  return Math.round((toMidnight - fromMidnight) / MS_PER_DAY);
}

/**
 * Fraqueza do tópico em 0..1.1 (1 = nunca acerta, 0 = acerta tudo).
 * Sem nenhuma questão respondida vale UNMEASURED_WEAKNESS, porque é justamente
 * o tópico que precisa ser revisado primeiro.
 */
export function topicWeakness(topic?: QueueTopicLike | null): number {
  const perf = topic?.performance || {};
  const correct = Number(perf.correctCount) || 0;
  const error = Number(perf.errorCount) || 0;
  const resolved = Math.max(
    Number(perf.questionsResolved) || 0,
    correct + error,
  );

  let accuracy: number | null = null;
  if (correct + error > 0) {
    accuracy = correct / (correct + error);
  } else if (
    typeof perf.accuracy === "number" &&
    Number.isFinite(perf.accuracy)
  ) {
    accuracy = perf.accuracy > 1 ? perf.accuracy / 100 : perf.accuracy;
  }
  if (accuracy === null || !Number.isFinite(accuracy))
    return UNMEASURED_WEAKNESS;
  return Math.min(1, Math.max(0, 1 - accuracy));
}

export function disciplineWeightFactor(
  discipline?: QueueDisciplineLike | null,
): number {
  const weight = Number(discipline?.weight);
  if (!Number.isFinite(weight) || weight <= 0) return 1;
  return Math.min(3, Math.max(0.5, weight));
}

/** Fator de atraso saturado: 1 dia = 2, 7 dias ≈ 4, 31+ dias = 6. */
export function latenessFactor(daysLate: number): number {
  const safe = Math.max(0, Number(daysLate) || 0);
  return Math.min(MAX_LATENESS_FACTOR, 1 + Math.log2(1 + safe));
}

/**
 * Fator de proximidade da prova: longe ou sem data vale 1 (sem efeito);
 * conforme a prova chega, revisar o que já venceu vale mais que abrir
 * frente nova. Satura em 2,2 para a proximidade não atropelar fraqueza
 * e peso no edital.
 */
export function examProximityFactor(
  daysUntilExam: number | null | undefined,
): number {
  if (daysUntilExam == null) return 1;
  const days = Number(daysUntilExam);
  if (!Number.isFinite(days) || days < 0 || days >= 90) return 1;
  return Math.round((1 + 1.2 * (1 - days / 90) ** 2) * 1000) / 1000;
}

/** Incidência no edital (0..1 ou 0..100) vira fator 1..2; ausente vale 1. */
export function editalWeightFactor(
  editalWeight: number | null | undefined,
): number {
  const raw = Number(editalWeight);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const fraction = raw > 1 ? raw / 100 : raw;
  return 1 + Math.min(1, fraction);
}

export interface ScoreReviewOptions {
  editalWeight?: number | null;
  daysUntilExam?: number | null;
}

export function scoreReview<T extends ReviewLike>(
  revision: T,
  topic: QueueTopicLike | null | undefined,
  discipline: QueueDisciplineLike | null | undefined,
  today: Date,
  options: ScoreReviewOptions = {},
): PrioritizedReview<T> {
  const scheduled = parseDbDate(revision.scheduledDate);
  const daysLate = scheduled ? Math.max(0, daysBetween(scheduled, today)) : 0;
  const weakness = topicWeakness(topic);
  const weight = disciplineWeightFactor(discipline);
  const lateness = latenessFactor(daysLate);
  const edital = editalWeightFactor(options.editalWeight);
  const proximity = examProximityFactor(options.daysUntilExam);
  const score =
    Math.round(weakness * weight * lateness * edital * proximity * 1e6) / 1e6;

  const parts: string[] = [];
  if (weakness > 1) parts.push("tópico ainda sem questões registradas");
  else if (weakness >= 0.5) parts.push("acerto baixo no tópico");
  if (edital > 1.05) {
    const raw = Number(options.editalWeight);
    const pct = Math.round(raw > 1 ? raw : raw * 100);
    parts.push(`peso de ${pct}% no edital`);
  }
  if (
    proximity > 1.05 &&
    options.daysUntilExam != null &&
    Number.isFinite(Number(options.daysUntilExam))
  ) {
    const days = Math.max(0, Math.floor(Number(options.daysUntilExam)));
    parts.push(
      days === 0
        ? "a prova é hoje"
        : `prova em ${days} ${days === 1 ? "dia" : "dias"}`,
    );
  }
  if (daysLate > 0) {
    parts.push(`vencida há ${daysLate} ${daysLate === 1 ? "dia" : "dias"}`);
  }

  return {
    revision,
    score,
    weakness,
    disciplineWeight: weight,
    lateness,
    daysLate,
    editalWeight:
      options.editalWeight == null ? undefined : Number(options.editalWeight),
    examProximity: proximity,
    priorityReason: parts.length > 0 ? parts.join(" · ") : undefined,
  };
}

export interface PrioritizeOptions {
  /**
   * Tópicos que já tiveram revisão concluída HOJE. Eles saem da fila do dia
   * (vão para "Em espera"): antes, o aluno concluía uma revisão e a próxima da
   * fila era o mesmo tópico de novo, porque a geração 25/50 cria ~150 revisões
   * de teste por tópico.
   */
  topicsDoneToday?: Iterable<number>;
  /** Um cartão por tópico em vez de um por revisão (padrão: true). */
  onePerTopic?: boolean;
  /** Dias até a prova do concurso ativo; ausente = sem fator de proximidade. */
  daysUntilExam?: number | null;
  /** Incidência do tópico no edital por topicId (0..1 ou 0..100). */
  editalWeightByTopic?: Map<number, number> | Record<number, number>;
}

export function prioritizeReviews<T extends ReviewLike>(
  revisions: T[],
  topics: QueueTopicLike[],
  disciplines: QueueDisciplineLike[],
  today: Date | string,
  cap: number = DEFAULT_DAILY_REVIEW_CAP,
  options: PrioritizeOptions = {},
): ReviewQueueResult<T> {
  const todayDate = typeof today === "string" ? parseDbDate(today) : today;
  const reference =
    todayDate && !Number.isNaN(todayDate.getTime()) ? todayDate : new Date();

  const topicById = new Map<number, QueueTopicLike>();
  for (const topic of topics || []) topicById.set(topic.id, topic);
  const disciplineById = new Map<number, QueueDisciplineLike>();
  for (const discipline of disciplines || [])
    disciplineById.set(discipline.id, discipline);

  const due: PrioritizedReview<T>[] = [];
  for (const revision of revisions || []) {
    if (!revision) continue;
    if (revision.completed || revision.ignored) continue;
    const scheduled = parseDbDate(revision.scheduledDate);
    if (!scheduled) continue;
    if (daysBetween(scheduled, reference) < 0) continue; // ainda não venceu
    const topic = topicById.get(revision.topicId);
    const discipline = topic
      ? disciplineById.get(topic.disciplineId)
      : undefined;
    const editalWeight =
      options.editalWeightByTopic instanceof Map
        ? options.editalWeightByTopic.get(revision.topicId)
        : options.editalWeightByTopic?.[revision.topicId];
    due.push(
      scoreReview(revision, topic, discipline, reference, {
        editalWeight: editalWeight ?? null,
        daysUntilExam: options.daysUntilExam ?? null,
      }),
    );
  }

  due.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Desempate: revisão "de verdade" antes de teste aleatório.
    if (a.revision.type !== b.revision.type)
      return a.revision.type === "revision" ? -1 : 1;
    // Depois o que está atrasado há mais tempo.
    if (b.daysLate !== a.daysLate) return b.daysLate - a.daysLate;
    if (a.revision.scheduledDate !== b.revision.scheduledDate)
      return a.revision.scheduledDate < b.revision.scheduledDate ? -1 : 1;
    return a.revision.id - b.revision.id;
  });

  const doneToday = new Set<number>(options.topicsDoneToday ?? []);
  const onePerTopic = options.onePerTopic !== false;

  // Tópico já estudado hoje sai da fila do dia (segue em "Em espera":
  // nada é apagado nem ignorado, só sai da lista de hoje).
  const eligible: PrioritizedReview<T>[] = [];
  const doneTodayItems: PrioritizedReview<T>[] = [];
  for (const item of due) {
    if (doneToday.has(item.revision.topicId)) doneTodayItems.push(item);
    else eligible.push(item);
  }

  // Um cartão por tópico: o primeiro (mais prioritário) representa o tópico;
  // os demais contam em `sameTopicPending` e ficam em espera.
  const representativeByTopic = new Map<number, PrioritizedReview<T>>();
  const grouped: PrioritizedReview<T>[] = [];
  const rest: PrioritizedReview<T>[] = [];

  for (const item of eligible) {
    if (!onePerTopic) {
      grouped.push(item);
      continue;
    }
    const existing = representativeByTopic.get(item.revision.topicId);
    if (!existing) {
      const copy: PrioritizedReview<T> = { ...item, sameTopicPending: 1 };
      representativeByTopic.set(item.revision.topicId, copy);
      grouped.push(copy);
    } else {
      existing.sameTopicPending = (existing.sameTopicPending ?? 1) + 1;
      rest.push(item);
    }
  }

  const numericCap = Number.isFinite(Number(cap))
    ? Number(cap)
    : DEFAULT_DAILY_REVIEW_CAP;
  const effectiveCap = numericCap <= 0 ? 0 : Math.floor(numericCap);

  // Dose por item (F1/F2/F4): tipo inferido do nome da disciplina quando o
  // chamador o fornece; sem nome, factual. A dose viaja no item para a tela
  // mostrar atividade/espaçamento sem recalcular nada.
  const subjectOf = (item: PrioritizedReview<T>): string => {
    const topic = topicById.get(item.revision.topicId);
    const discipline = topic
      ? disciplineById.get(topic.disciplineId)
      : undefined;
    return (
      discipline?.name?.trim() ||
      (topic ? `disciplina-${topic.disciplineId}` : "sem-disciplina")
    );
  };
  for (const item of [...grouped, ...rest, ...doneTodayItems]) {
    const topic = topicById.get(item.revision.topicId);
    const discipline = topic
      ? disciplineById.get(topic.disciplineId)
      : undefined;
    item.knowledgeType = inferKnowledgeType(discipline?.name);
    item.dose = doseForType(item.knowledgeType);
  }

  // Anti-dominância no caminho real: a sessão do dia intercala disciplinas
  // (round-robin de buildReviewSession) em vez de cortar o topo do score —
  // senão o backlog de uma matéria só ocupava o cap inteiro e as outras
  // nunca apareciam. Dentro da disciplina vale atraso, depois score.
  // Quem não entra na sessão continua em espera, na ordem de prioridade.
  const session = buildReviewSession(
    grouped.map((item, index) => ({
      id: String(index),
      subject: subjectOf(item),
      type: item.knowledgeType ?? "factual",
      overdueDays: item.daysLate,
      priority: item.score,
    })),
    effectiveCap === 0 ? grouped.length : effectiveCap,
  );
  const chosenIndexes = new Set(session.queue.map((item) => Number(item.id)));
  const queue = session.queue.map((item) => grouped[Number(item.id)]);
  const notChosen = grouped.filter((_, index) => !chosenIndexes.has(index));
  const waiting = [...notChosen, ...rest, ...doneTodayItems];

  return {
    queue,
    waiting,
    dueTotal: due.length,
    cap: effectiveCap,
    session: {
      distributionBySubject: session.distributionBySubject,
      maxSubjectShare: session.maxSubjectShare,
      remainingBacklog: session.remainingBacklog,
      totalBacklog: session.totalBacklog,
    },
  };
}
