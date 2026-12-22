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
 * A fila do dia é INTERCALADA entre lanes disciplina+tipo (P11/F1–F4,
 * reviewDose): `buildReviewSession` faz round-robin para o backlog gigante
 * de uma disciplina só — nem o backlog factual dela — monopolizar o cap do
 * dia. O tipo de conhecimento vem de disciplina/formato/histórico do tópico
 * (F1/F4) e a dose de cada item é ajustada pela retenção medida nas
 * revisões concluídas com nota de evocação (F3); dose ajustada ordena a
 * sessão (retenção baixa puxa para a frente), nunca suprime: quem não entra
 * continua em `waiting`, e `dueTotal`/`cap` seguem os mesmos.
 */

import {
  adjustDoseByRetention,
  buildReviewSession,
  doseForType,
  exportDoseRationale,
  RETENTION_MIN_SAMPLE,
  type KnowledgeType,
  type MeasuredRetention,
  type ReviewActivity,
  type ReviewDose,
} from "./reviewDose";
import { localDayFrom } from "./localDay";

export type { KnowledgeType, MeasuredRetention, ReviewActivity, ReviewDose };

export interface ReviewLike {
  id: number;
  topicId: number;
  type: "revision" | "test";
  scheduledDate: string;
  revisionNumber?: number;
  completed: boolean;
  ignored: boolean;
  /** 1=não lembrei nada … 5=lembrei fácil, nas revisões concluídas (F3). */
  recallRating?: number | null;
}

export interface QueueTopicLike {
  id: number;
  disciplineId: number;
  /** Nome do tópico, quando o chamador tem: formato/histórico inferem o tipo. */
  name?: string | null;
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
  /** Tipo de conhecimento derivado de disciplina/formato/histórico (F1/F4). */
  knowledgeType?: KnowledgeType;
  /** De onde o tipo veio, composto do dado real que o decidiu. */
  knowledgeTypeSource?: string;
  /** Dose do tipo já ajustada pela retenção medida (F1/F2/F3/F4). */
  dose?: ReviewDose;
  /** A retenção medida moveu a dose? (F3; amostra pequena não move.) */
  doseAdjusted?: boolean;
  /** Por que a dose ajustou (ou não), composto dos números medidos. */
  doseReason?: string;
  /** Texto da dose com a base medida, sem promessa de retenção (F3). */
  doseRationale?: string;
  /** Retenção medida que sustentou a dose, quando existe alguma. */
  retention?: MeasuredRetention | null;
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
    /**
     * Composição da sessão pela dose (F1/F4): quantos itens de cada tipo e
     * de cada atividade entraram, o custo em minutos da dose e quantas
     * doses a retenção medida ajustou (F3). É leitura da fila montada —
     * quem ficou fora segue em `waiting`.
     */
    doseComposition: {
      byType: Record<KnowledgeType, number>;
      byActivity: Partial<Record<ReviewActivity, number>>;
      totalMinutes: number;
      adjustedCount: number;
    };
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

export interface TopicKnowledgeInput {
  disciplineName?: string | null;
  topicName?: string | null;
  performance?: QueueTopicLike["performance"];
  /** Revisões já concluídas deste tópico (histórico real). */
  completedReviews?: number;
}

/**
 * F1 — tipo de conhecimento do TÓPICO, de dado real, em ordem:
 * 1. formato de transferência no nome da disciplina/tópico (redação,
 *    discursiva, estudo de caso, peça prática, interpretação de texto):
 *    reler não prova transferência, a dose é questão nova + discursiva;
 * 2. histórico consolidado (≥3 revisões concluídas, ≥20 questões, ≥80% de
 *    acerto): a recuperação já foi provada, a próxima dose prova
 *    transferência em questão nova em vez de repetir recuperação;
 * 3. procedural pelo nome da disciplina ou do tópico (F4);
 * 4. factual, o padrão seguro.
 * A fonte devolvida é composta dos números/nomes que decidiram — nada de
 * rótulo inventado sem base no dado.
 */
export function inferTopicKnowledgeType(input: TopicKnowledgeInput): {
  type: KnowledgeType;
  source: string;
} {
  const discipline = input.disciplineName?.trim() || "";
  const topic = input.topicName?.trim() || "";
  const names = normalizeDisciplineName(`${discipline} ${topic}`);
  if (
    /\b(redacao|discursiva|producao textual|estudo de caso|casos? praticos?|peca pratica|interpretacao de texto|interpretacao textual|aplicacao pratica)\b/.test(
      names,
    )
  ) {
    return {
      type: "transferencia",
      source: `formato de transferência em "${topic || discipline}"`,
    };
  }
  const perf = input.performance || {};
  const correct = Number(perf.correctCount) || 0;
  const error = Number(perf.errorCount) || 0;
  const questions = Math.max(
    Number(perf.questionsResolved) || 0,
    correct + error,
  );
  const accuracy =
    correct + error > 0
      ? correct / (correct + error)
      : typeof perf.accuracy === "number" && Number.isFinite(perf.accuracy)
        ? perf.accuracy > 1
          ? perf.accuracy / 100
          : perf.accuracy
        : null;
  const completed = Math.max(
    0,
    Math.floor(Number(input.completedReviews) || 0),
  );
  if (
    completed >= 3 &&
    questions >= 20 &&
    accuracy !== null &&
    accuracy >= 0.8
  ) {
    return {
      type: "transferencia",
      source: `histórico consolidado: ${completed} revisões concluídas e ${Math.round(accuracy * 100)}% de acerto em ${questions} questões — dose prova transferência`,
    };
  }
  const byDiscipline = inferKnowledgeType(discipline || null);
  if (byDiscipline === "procedural") {
    return {
      type: "procedural",
      source: `disciplina procedural: ${discipline}`,
    };
  }
  if (topic && inferKnowledgeType(topic) === "procedural") {
    return { type: "procedural", source: `tópico procedural: ${topic}` };
  }
  return {
    type: "factual",
    source: discipline
      ? `disciplina factual: ${discipline}`
      : "sem nome de disciplina: factual por padrão",
  };
}

/**
 * F3 — retenção MEDIDA nas revisões concluídas com nota de evocação
 * (`recallRating` 1–5; reteve quem marcou ≥3), por disciplina+tipo e, como
 * reserva de amostra, pela disciplina inteira (nunca emprestando a medida
 * de outra matéria). Sem nota não há medida inventada:
 * revisão concluída sem `recallRating` não entra nem no numerador nem no
 * denominador.
 */
export function measureRetention<T extends ReviewLike>(
  revisions: T[],
  typeByTopic: Map<number, KnowledgeType>,
  disciplineIdByTopic: Map<number, number>,
  subjectOfDiscipline: (disciplineId: number) => string,
): {
  byLane: Map<string, MeasuredRetention>;
  byDiscipline: Map<number, MeasuredRetention>;
} {
  const lane = new Map<string, { retained: number; sample: number }>();
  const byDisciplineCount = new Map<
    number,
    { retained: number; sample: number }
  >();
  for (const revision of revisions || []) {
    if (!revision?.completed) continue;
    const rating = Number(revision.recallRating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) continue;
    const type = typeByTopic.get(revision.topicId) ?? "factual";
    const disciplineId = disciplineIdByTopic.get(revision.topicId);
    const retained = rating >= 3 ? 1 : 0;
    if (disciplineId == null) continue;
    const key = `${disciplineId}:${type}`;
    const acc = lane.get(key) ?? { retained: 0, sample: 0 };
    acc.retained += retained;
    acc.sample += 1;
    lane.set(key, acc);
    const accDiscipline = byDisciplineCount.get(disciplineId) ?? {
      retained: 0,
      sample: 0,
    };
    accDiscipline.retained += retained;
    accDiscipline.sample += 1;
    byDisciplineCount.set(disciplineId, accDiscipline);
  }
  const byLane = new Map<string, MeasuredRetention>();
  for (const [key, acc] of lane) {
    const disciplineId = Number(key.split(":")[0]);
    byLane.set(key, {
      subject: subjectOfDiscipline(disciplineId),
      retentionPct: acc.sample > 0 ? (acc.retained / acc.sample) * 100 : 0,
      sampleSize: acc.sample,
    });
  }
  const byDiscipline = new Map<number, MeasuredRetention>();
  for (const [disciplineId, acc] of byDisciplineCount) {
    byDiscipline.set(disciplineId, {
      subject: subjectOfDiscipline(disciplineId),
      retentionPct: acc.sample > 0 ? (acc.retained / acc.sample) * 100 : 0,
      sampleSize: acc.sample,
    });
  }
  return { byLane, byDiscipline };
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

export interface ExamPriority {
  daysUntilExam: number | null;
  editalWeightByTopic: Map<number, number>;
}

/**
 * Prioridade de prova da fila a partir das settings do concurso ativo —
 * fonte única para a tela de Revisões e o widget do dashboard (antes cada
 * superfície montava a sua e o widget simplesmente não passava nada).
 *
 * Dois formatos reais de settings: no aparelho, `exams[].editalRows` vem
 * inteiro; no servidor, o payload do dashboard tira o edital de cada
 * concurso e entrega só o do ativo em `settings.editalRows`. Ler só o
 * primeiro formato fazia o peso no edital sumir na fila via servidor.
 * Sem concurso/data/edital, os fatores valem 1 (daysUntilExam null, mapa
 * vazio) — nada é inventado.
 */
export function examPriorityFromSettings(
  settings: unknown,
  now: Date = new Date(),
): ExamPriority {
  const raw =
    settings && typeof settings === "object"
      ? (settings as Record<string, any>)
      : {};
  const exams = Array.isArray(raw.exams) ? raw.exams : [];
  const exam =
    exams.find((item: any) => item?.id === raw.activeExamId) ||
    exams[0] ||
    null;
  let daysUntilExam: number | null = null;
  if (exam?.date) {
    const examDay = localDayFrom(exam.date);
    const todayDay = localDayFrom(now);
    if (examDay && todayDay) {
      const diff = Math.round(
        (Date.parse(`${examDay}T12:00:00`) -
          Date.parse(`${todayDay}T12:00:00`)) /
          86400000,
      );
      if (Number.isFinite(diff) && diff >= 0) daysUntilExam = diff;
    }
  }
  const rows = Array.isArray(exam?.editalRows)
    ? exam.editalRows
    : Array.isArray(raw.editalRows)
      ? raw.editalRows
      : [];
  const editalWeightByTopic = new Map<number, number>();
  for (const row of rows) {
    const incidencia = Number(row?.incidencia);
    if (!Number.isFinite(incidencia) || incidencia <= 0) continue;
    for (const rawTopicId of row?.topicIds || []) {
      const topicId = Number(rawTopicId);
      if (!Number.isFinite(topicId) || topicId <= 0) continue;
      const current = editalWeightByTopic.get(topicId) || 0;
      editalWeightByTopic.set(topicId, current + incidencia);
    }
  }
  return { daysUntilExam, editalWeightByTopic };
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

  // Dose por item (F1/F2/F3/F4) no caminho real:
  // - tipo derivado de disciplina + formato do tópico + histórico
  //   consolidado (inferTopicKnowledgeType);
  // - retenção medida nas revisões concluídas com nota de evocação, por
  //   disciplina+tipo (reserva: disciplina inteira), ajustando a dose via
  //   adjustDoseByRetention — amostra < RETENTION_MIN_SAMPLE não move nada
  //   e a incerteza vai declarada no doseReason/doseRationale.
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
  const completedByTopic = new Map<number, number>();
  for (const revision of revisions || []) {
    if (revision?.completed) {
      completedByTopic.set(
        revision.topicId,
        (completedByTopic.get(revision.topicId) ?? 0) + 1,
      );
    }
  }
  const typeByTopic = new Map<number, KnowledgeType>();
  const sourceByTopic = new Map<number, string>();
  const disciplineIdByTopic = new Map<number, number>();
  for (const topic of topics || []) {
    disciplineIdByTopic.set(topic.id, topic.disciplineId);
    const discipline = disciplineById.get(topic.disciplineId);
    const inferred = inferTopicKnowledgeType({
      disciplineName: discipline?.name,
      topicName: topic.name,
      performance: topic.performance,
      completedReviews: completedByTopic.get(topic.id) ?? 0,
    });
    typeByTopic.set(topic.id, inferred.type);
    sourceByTopic.set(topic.id, inferred.source);
  }
  const retention = measureRetention(
    revisions || [],
    typeByTopic,
    disciplineIdByTopic,
    (disciplineId) =>
      disciplineById.get(disciplineId)?.name?.trim() ||
      `disciplina-${disciplineId}`,
  );
  // Fator da dose ajustada sobre a ordem: retenção baixa soma reexposição
  // (fator > 1, puxa para a frente/para dentro da sessão); retenção alta
  // tira (fator < 1, vai depois). Dose ORDENA e compõe — não suprime:
  // cap, waiting e dueTotal são os mesmos de antes.
  const doseFactorByItem = new Map<PrioritizedReview<T>, number>();
  for (const item of [...grouped, ...rest, ...doneTodayItems]) {
    const topic = topicById.get(item.revision.topicId);
    const discipline = topic
      ? disciplineById.get(topic.disciplineId)
      : undefined;
    const inferred = topic
      ? {
          type: typeByTopic.get(topic.id) ?? ("factual" as KnowledgeType),
          source: sourceByTopic.get(topic.id) ?? "",
        }
      : inferTopicKnowledgeType({ disciplineName: discipline?.name });
    item.knowledgeType = inferred.type;
    item.knowledgeTypeSource = inferred.source;
    const laneKey = topic ? `${topic.disciplineId}:${inferred.type}` : null;
    const laneRetention = laneKey ? retention.byLane.get(laneKey) : undefined;
    const disciplineRetention = topic
      ? retention.byDiscipline.get(topic.disciplineId)
      : undefined;
    const measured =
      laneRetention && laneRetention.sampleSize >= RETENTION_MIN_SAMPLE
        ? laneRetention
        : disciplineRetention &&
            disciplineRetention.sampleSize >= RETENTION_MIN_SAMPLE
          ? disciplineRetention
          : (laneRetention ?? disciplineRetention ?? null);
    item.retention = measured;
    const baseDose = doseForType(inferred.type);
    if (measured) {
      const adjusted = adjustDoseByRetention(baseDose, measured);
      item.dose = adjusted.dose;
      item.doseAdjusted = adjusted.adjusted;
      item.doseReason = adjusted.reason;
    } else {
      item.dose = baseDose;
      item.doseAdjusted = false;
      item.doseReason = undefined;
    }
    item.doseRationale = exportDoseRationale(item.dose, measured);
    doseFactorByItem.set(
      item,
      baseDose.reexposures > 0
        ? item.dose.reexposures / baseDose.reexposures
        : 1,
    );
  }

  // Anti-dominância + composição por dose no caminho real: a sessão do dia
  // intercala LANES disciplina+tipo (round-robin de buildReviewSession) em
  // vez de cortar o topo do score — senão o backlog factual de uma matéria
  // ocupava o cap inteiro e os itens procedurais/de transferência da mesma
  // matéria (dose diferente, F4) nunca apareciam. Dentro da lane vale
  // atraso ponderado pelo fator da dose ajustada, depois score ponderado.
  // Quem não entra na sessão continua em espera, na ordem de prioridade.
  const session = buildReviewSession(
    grouped.map((item, index) => {
      const factor = doseFactorByItem.get(item) ?? 1;
      return {
        id: String(index),
        subject: `${subjectOf(item)} · ${item.knowledgeType ?? "factual"}`,
        type: item.knowledgeType ?? "factual",
        overdueDays: item.daysLate * factor,
        priority: item.score * factor,
      };
    }),
    effectiveCap === 0 ? grouped.length : effectiveCap,
  );
  const chosenIndexes = new Set(session.queue.map((item) => Number(item.id)));
  const queue = session.queue.map((item) => grouped[Number(item.id)]);
  const notChosen = grouped.filter((_, index) => !chosenIndexes.has(index));
  const waiting = [...notChosen, ...rest, ...doneTodayItems];

  // Distribuição continua por DISCIPLINA (a lane é detalhe da montagem) e a
  // composição da dose descreve a sessão que de fato foi montada.
  const distributionBySubject: Record<string, number> = {};
  const doseComposition: ReviewQueueResult<T>["session"]["doseComposition"] = {
    byType: { factual: 0, procedural: 0, transferencia: 0 },
    byActivity: {},
    totalMinutes: 0,
    adjustedCount: 0,
  };
  for (const item of queue) {
    const subject = subjectOf(item);
    distributionBySubject[subject] = (distributionBySubject[subject] ?? 0) + 1;
    const type = item.knowledgeType ?? "factual";
    doseComposition.byType[type] += 1;
    for (const activity of item.dose?.activities ?? []) {
      doseComposition.byActivity[activity] =
        (doseComposition.byActivity[activity] ?? 0) + 1;
    }
    doseComposition.totalMinutes += item.dose?.minutesPerReexposure ?? 0;
    if (item.doseAdjusted) doseComposition.adjustedCount += 1;
  }
  const maxSubjectCount = Math.max(0, ...Object.values(distributionBySubject));

  return {
    queue,
    waiting,
    dueTotal: due.length,
    cap: effectiveCap,
    session: {
      distributionBySubject,
      maxSubjectShare: queue.length === 0 ? 0 : maxSubjectCount / queue.length,
      remainingBacklog: session.remainingBacklog,
      totalBacklog: session.totalBacklog,
      doseComposition,
    },
  };
}
