/**
 * Caderno de erros vivo: estado de revisão e re-teste do mesmo erro.
 *
 * Determinístico e sem I/O, para servidor, Dexie e merge decidirem igual:
 * - erro novo nasce `pendente`, re-teste em 1 dia;
 * - `revisado` agenda o re-teste em 3 dias;
 * - re-teste acertado sobe um degrau (pendente -> revisado -> superado);
 * - re-teste errado volta para `pendente`, re-teste em 1 dia;
 * - `superado` não tem re-teste agendado.
 * Erro antigo sem os campos é lido como pendente com re-teste vencido
 * (criação + 1 dia): nada some do caderno por ser legado.
 */
import { addLocalDays, localDayFrom, localDayISO } from "./localDay";
import { recordStatementSignatures } from "./officialExamImport";
import { normalizeString } from "./utils";
import { normalizeDisciplineKey } from "./disciplineDuplicates";

export interface QuestionErrorListFilters {
  topicId?: number;
  disciplineId?: number;
  disciplineName?: string;
  disciplineKey?: string;
  topicKey?: string;
  includeSummary?: boolean;
  includeBankIds?: boolean;
  /** Uso interno por leitores que agregam o perfil antes de selecionar exemplos. */
  allForAnalysis?: boolean;
  cause?: string;
  errorOrigin?: string;
  ids?: readonly number[];
  limit?: number;
  offset?: number;
}

export function filterQuestionErrorRecords<
  T extends {
    id?: number;
    topicId?: number;
    disciplineId?: number;
    bankDisciplina?: string;
    cause?: string;
    errorOrigin?: string;
  },
>(errors: T[], filters?: QuestionErrorListFilters): T[] {
  if (!filters) return errors;
  const ids = filters.ids ? new Set(filters.ids) : undefined;
  const disciplineKey = normalizeDisciplineKey(filters.disciplineName);
  return errors.filter((error) => {
    const matchesDiscipline =
      error.disciplineId === filters.disciplineId ||
      (!error.disciplineId &&
        disciplineKey &&
        normalizeDisciplineKey(error.bankDisciplina) === disciplineKey);

    return (
      (!ids || (error.id != null && ids.has(error.id))) &&
      (!filters.topicId || error.topicId === filters.topicId) &&
      (!filters.disciplineId || matchesDiscipline) &&
      (!filters.cause || error.cause === filters.cause) &&
      (!filters.errorOrigin || error.errorOrigin === filters.errorOrigin)
    );
  });
}

/** Uma reclassificação, edição ou sincronização não constitui recaída. */
export function lastWrongAt(error: {
  createdAt?: string | null;
  lastWrongAt?: string;
  lastRetestAt?: string | null;
  lastRetestResult?: string | null;
}) {
  const saved = error.lastWrongAt || error.createdAt || "";
  return error.lastRetestResult === "errei" &&
    error.lastRetestAt &&
    error.lastRetestAt > saved
    ? error.lastRetestAt
    : saved;
}

export type QuestionErrorReviewState = "pendente" | "revisado" | "superado";
export type QuestionErrorReviewAction =
  | "pendente"
  | "revisado"
  | "superado"
  | "acertei"
  | "errei";

export const ERROR_RETEST_INTERVAL_DAYS = {
  pendente: 1,
  revisado: 3,
} as const;

/** Confiança declarada antes do gabarito (valores históricos da calibração). */
export type ErrorConfidence = "chute" | "acho" | "certeza";

export interface ErrorInterventionUse {
  kind: "dica" | "exemplo" | "por_que_errei";
  at: string;
}

export interface QuestionErrorReviewFields {
  reviewState?: QuestionErrorReviewState;
  reviewStateUpdatedAt?: string;
  /** Dia local `YYYY-MM-DD` do próximo re-teste; null = sem re-teste. */
  retestDueAt?: string | null;
  retestCount?: number;
  lastRetestAt?: string;
  lastRetestResult?: "acertei" | "errei" | null;
  /** Confiança pré-gabarito do erro (chute/parcial/seguro na tela). */
  confidence?: ErrorConfidence | null;
  confidencePhase?: "before_result" | "after_result" | null;
  /** Letra do distrator escolhido pelo aluno. */
  chosenDistractor?: string | null;
  /** Intervenções de 1 toque usadas neste erro. */
  errorInterventions?: ErrorInterventionUse[];
}

export interface NormalizedQuestionErrorReview {
  reviewState: QuestionErrorReviewState;
  reviewStateUpdatedAt: string | null;
  retestDueAt: string | null;
  retestCount: number;
  lastRetestAt: string | null;
  lastRetestResult: "acertei" | "errei" | null;
  confidence: ErrorConfidence | null;
  confidencePhase: "before_result" | "after_result" | null;
  chosenDistractor: string | null;
  errorInterventions: ErrorInterventionUse[];
}

const STATES: QuestionErrorReviewState[] = ["pendente", "revisado", "superado"];

export function isQuestionErrorReviewState(
  value: unknown,
): value is QuestionErrorReviewState {
  return STATES.includes(value as QuestionErrorReviewState);
}

function cleanDay(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return localDayFrom(value);
}

const CONFIDENCES: ErrorConfidence[] = ["chute", "acho", "certeza"];
const INTERVENTION_KINDS: ErrorInterventionUse["kind"][] = [
  "dica",
  "exemplo",
  "por_que_errei",
];

function cleanConfidence(value: unknown): ErrorConfidence | null {
  return CONFIDENCES.includes(value as ErrorConfidence)
    ? (value as ErrorConfidence)
    : null;
}

function cleanDistractor(value: unknown): string | null {
  const letter = String(value ?? "")
    .trim()
    .toUpperCase();
  return /^[A-E]$/.test(letter) ? letter : null;
}

function cleanInterventions(value: unknown): ErrorInterventionUse[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const cleaned: ErrorInterventionUse[] = [];
  for (const item of value) {
    const kind = (item as ErrorInterventionUse)?.kind;
    const at = (item as ErrorInterventionUse)?.at;
    if (!INTERVENTION_KINDS.includes(kind)) continue;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const key = `${kind}|${at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push({ kind, at });
  }
  return cleaned.sort((a, b) => a.at.localeCompare(b.at));
}

/** Leitura tolerante: legado e dado torto viram pendente com re-teste. */
export function normalizeQuestionErrorReview(error: {
  createdAt?: string | null;
  reviewState?: unknown;
  reviewStateUpdatedAt?: unknown;
  retestDueAt?: unknown;
  retestCount?: unknown;
  lastRetestAt?: unknown;
  lastRetestResult?: unknown;
  confidence?: unknown;
  confidencePhase?: unknown;
  chosenDistractor?: unknown;
  userAnswer?: unknown;
  errorInterventions?: unknown;
}): NormalizedQuestionErrorReview {
  const reviewState = isQuestionErrorReviewState(error?.reviewState)
    ? error.reviewState
    : "pendente";
  const createdDay = cleanDay(error?.createdAt);
  let retestDueAt: string | null;
  if (reviewState === "superado") {
    retestDueAt = null;
  } else if (error?.retestDueAt === null) {
    // Null explícito só faz sentido em superado; nos outros estados o
    // re-teste volta a existir a partir da criação/última transição.
    const base =
      cleanDay(error?.reviewStateUpdatedAt) ?? createdDay ?? localDayISO();
    retestDueAt = addLocalDays(base, ERROR_RETEST_INTERVAL_DAYS[reviewState]);
  } else {
    retestDueAt =
      cleanDay(error?.retestDueAt) ??
      (createdDay
        ? addLocalDays(createdDay, ERROR_RETEST_INTERVAL_DAYS[reviewState])
        : null);
  }
  const count = Number(error?.retestCount);
  return {
    reviewState,
    reviewStateUpdatedAt:
      typeof error?.reviewStateUpdatedAt === "string" &&
      Number.isFinite(Date.parse(error.reviewStateUpdatedAt))
        ? error.reviewStateUpdatedAt
        : null,
    retestDueAt,
    retestCount: Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0,
    lastRetestAt:
      typeof error?.lastRetestAt === "string" &&
      Number.isFinite(Date.parse(error.lastRetestAt))
        ? error.lastRetestAt
        : null,
    lastRetestResult:
      error?.lastRetestResult === "acertei" ||
      error?.lastRetestResult === "errei"
        ? error.lastRetestResult
        : null,
    confidence: cleanConfidence(error?.confidence),
    confidencePhase:
      error?.confidencePhase === "before_result" ||
      error?.confidencePhase === "after_result"
        ? error.confidencePhase
        : cleanConfidence(error?.confidence)
          ? "before_result"
          : null,
    // O distrator escolhido é a alternativa marcada; legado só tem userAnswer.
    chosenDistractor:
      cleanDistractor(error?.chosenDistractor) ??
      cleanDistractor(error?.userAnswer),
    errorInterventions: cleanInterventions(error?.errorInterventions),
  };
}

/** Campos iniciais de um erro recém-registrado. */
export function initialQuestionErrorReview(
  createdAt: string,
): Required<
  Pick<
    QuestionErrorReviewFields,
    "reviewState" | "reviewStateUpdatedAt" | "retestDueAt" | "retestCount"
  >
> {
  const day = cleanDay(createdAt) ?? localDayISO();
  return {
    reviewState: "pendente",
    reviewStateUpdatedAt: createdAt,
    retestDueAt: addLocalDays(day, ERROR_RETEST_INTERVAL_DAYS.pendente),
    retestCount: 0,
  };
}

/**
 * Transição de estado. Devolve só os campos de revisão, prontos para gravar
 * por cima do erro nos dois storages.
 */
export function transitionQuestionErrorReview(
  error: Parameters<typeof normalizeQuestionErrorReview>[0],
  action: QuestionErrorReviewAction,
  now: number = Date.now(),
): NormalizedQuestionErrorReview {
  const current = normalizeQuestionErrorReview(error);
  const at = new Date(now).toISOString();
  const today = localDayISO(new Date(now));

  if (action === "acertei" || action === "errei") {
    const reviewState: QuestionErrorReviewState =
      action === "errei"
        ? "pendente"
        : current.reviewState === "pendente"
          ? "revisado"
          : "superado";
    return {
      ...current,
      reviewState,
      reviewStateUpdatedAt: at,
      retestDueAt:
        reviewState === "superado"
          ? null
          : addLocalDays(today, ERROR_RETEST_INTERVAL_DAYS[reviewState]),
      retestCount: current.retestCount + 1,
      lastRetestAt: at,
      lastRetestResult: action,
    };
  }

  return {
    ...current,
    reviewState: action,
    reviewStateUpdatedAt: at,
    retestDueAt:
      action === "superado"
        ? null
        : addLocalDays(today, ERROR_RETEST_INTERVAL_DAYS[action]),
  };
}

export function questionErrorRetestDue(
  error: Parameters<typeof normalizeQuestionErrorReview>[0],
  today: string = localDayISO(),
): boolean {
  const review = normalizeQuestionErrorReview(error);
  return (
    review.reviewState !== "superado" &&
    review.retestDueAt != null &&
    review.retestDueAt <= today
  );
}

export interface DueErrorRetest<T> {
  error: T;
  review: NormalizedQuestionErrorReview;
  overdueDays: number;
}

/**
 * Erro seguro: confiança alta declarada antes do gabarito. É o erro que mais
 * corrige com feedback e o que mais volta sem reteste variante, então ele
 * fura a fila. Confiança marcada depois do resultado não conta.
 */
export function isHighConfidenceError(
  error: Parameters<typeof normalizeQuestionErrorReview>[0],
): boolean {
  const review = normalizeQuestionErrorReview(error);
  return (
    review.confidence === "certeza" && review.confidencePhase !== "after_result"
  );
}

/**
 * Re-testes vencidos: erro seguro primeiro, depois o mais atrasado
 * (desempate: criação antiga).
 */
export function dueQuestionErrorRetests<
  T extends Parameters<typeof normalizeQuestionErrorReview>[0] & {
    createdAt?: string | null;
  },
>(errors: T[], today: string = localDayISO()): DueErrorRetest<T>[] {
  return (errors ?? [])
    .map((error) => {
      const review = normalizeQuestionErrorReview(error);
      const overdueDays =
        review.retestDueAt == null
          ? -1
          : Math.round(
              (Date.parse(`${today}T12:00:00`) -
                Date.parse(`${review.retestDueAt}T12:00:00`)) /
                86_400_000,
            );
      return { error, review, overdueDays };
    })
    .filter(
      (row) =>
        row.review.reviewState !== "superado" &&
        row.review.retestDueAt != null &&
        row.overdueDays >= 0,
    )
    .sort(
      (a, b) =>
        Number(isHighConfidenceError(b.error)) -
          Number(isHighConfidenceError(a.error)) ||
        b.overdueDays - a.overdueDays ||
        String(a.error.createdAt ?? "").localeCompare(
          String(b.error.createdAt ?? ""),
        ),
    );
}

export interface VariantRetestItem<T> extends DueErrorRetest<T> {
  highConfidence: boolean;
  /** Por que este item está nesta posição da fila. */
  reason: string;
}

/**
 * Fila de reteste variante: os vencidos na ordem de prioridade, com o erro
 * seguro marcado para a tela pedir item variante (não a mesma questão).
 */
export function variantRetestQueue<
  T extends Parameters<typeof normalizeQuestionErrorReview>[0] & {
    createdAt?: string | null;
  },
>(errors: T[], today: string = localDayISO()): VariantRetestItem<T>[] {
  return dueQuestionErrorRetests(errors, today).map((row) => {
    const highConfidence = isHighConfidenceError(row.error);
    return {
      ...row,
      highConfidence,
      reason: highConfidence
        ? "Erro seguro: reteste com questão variante, sem ajuda."
        : "Re-teste vencido: refaça sem ajuda e marque o resultado.",
    };
  });
}

/** Registra o uso de uma intervenção de 1 toque neste erro. */
export function recordErrorInterventionUse(
  error: Parameters<typeof normalizeQuestionErrorReview>[0],
  kind: ErrorInterventionUse["kind"],
  now: number = Date.now(),
): NormalizedQuestionErrorReview {
  const current = normalizeQuestionErrorReview(error);
  if (!INTERVENTION_KINDS.includes(kind)) return current;
  return {
    ...current,
    errorInterventions: cleanInterventions([
      ...current.errorInterventions,
      { kind, at: new Date(now).toISOString() },
    ]),
  };
}

const STATE_RANK: Record<QuestionErrorReviewState, number> = {
  pendente: 0,
  revisado: 1,
  superado: 2,
};

/**
 * Merge de duas cópias do mesmo erro: a transição mais recente manda;
 * empate (ou legado sem carimbo) fica com o estado mais avançado, para um
 * backup velho não ressuscitar erro já superado. Contagem é o máximo.
 */
export function mergeQuestionErrorReview(
  a: Parameters<typeof normalizeQuestionErrorReview>[0],
  b: Parameters<typeof normalizeQuestionErrorReview>[0],
): NormalizedQuestionErrorReview {
  const left = normalizeQuestionErrorReview(a);
  const right = normalizeQuestionErrorReview(b);
  const leftAt = left.reviewStateUpdatedAt
    ? Date.parse(left.reviewStateUpdatedAt)
    : Number.NaN;
  const rightAt = right.reviewStateUpdatedAt
    ? Date.parse(right.reviewStateUpdatedAt)
    : Number.NaN;
  let winner: NormalizedQuestionErrorReview;
  if (
    Number.isFinite(leftAt) &&
    Number.isFinite(rightAt) &&
    leftAt !== rightAt
  ) {
    winner = leftAt > rightAt ? left : right;
  } else if (Number.isFinite(leftAt) !== Number.isFinite(rightAt)) {
    winner = Number.isFinite(leftAt) ? left : right;
  } else {
    winner =
      STATE_RANK[right.reviewState] > STATE_RANK[left.reviewState]
        ? right
        : left;
  }
  const lastRetest =
    (right.lastRetestAt ?? "") > (left.lastRetestAt ?? "") ? right : left;
  const other = winner === left ? right : left;
  return {
    ...winner,
    retestCount: Math.max(left.retestCount, right.retestCount),
    lastRetestAt: lastRetest.lastRetestAt,
    lastRetestResult: lastRetest.lastRetestResult,
    // Confiança e distrator são fato do erro original: cópia que os tem
    // vence cópia legada sem eles, em qualquer direção do merge.
    confidence: winner.confidence ?? other.confidence,
    confidencePhase: winner.confidence
      ? winner.confidencePhase
      : other.confidencePhase,
    chosenDistractor: winner.chosenDistractor ?? other.chosenDistractor,
    errorInterventions: cleanInterventions([
      ...left.errorInterventions,
      ...right.errorInterventions,
    ]),
  };
}

/* ------------------------------------------------------------------ */
/* Dedupe do caderno entre fontes (base própria × Browser × manual).   */
/* Mesmo questionId é a mesma questão; sem id comum, a assinatura do   */
/* enunciado decide: inteira igual = mesma questão. Só o prefixo igual */
/* (ex.: captura do Browser com alternativas/apoio anexados ao texto)  */
/* exige banca e gabarito compatíveis, para assertivas distintas com   */
/* o mesmo preâmbulo longo não fundirem num erro só.                   */
/* ------------------------------------------------------------------ */

export interface QuestionErrorIdentity {
  questionId?: string | null;
  statement?: string | null;
  statementPending?: boolean;
  statementSignature?: string | null;
  banca?: string | null;
  correctAnswer?: string | null;
}

function normalizedBanca(value: string | null | undefined): string {
  return normalizeString(value || "");
}

function bancasCompatible(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = normalizedBanca(a);
  const right = normalizedBanca(b);
  if (!left || !right) return true;
  // "cebraspe" (slug da base) × "CEBRASPE (CESPE)" (Browser).
  return left === right || left.includes(right) || right.includes(left);
}

function gabaritosCompatible(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const normalize = (value: string | null | undefined) => {
    const token = normalizeString(value || "");
    if (token === "certo") return "c";
    if (token === "errado") return "e";
    return token;
  };
  const left = normalize(a);
  const right = normalize(b);
  return !left || !right || left === right;
}

/** Os dois registros do caderno são a mesma questão (qualquer fonte)? */
export function sameQuestionError(
  a: QuestionErrorIdentity,
  b: QuestionErrorIdentity,
): boolean {
  const aId = String(a.questionId || "")
    .trim()
    .toLowerCase();
  const bId = String(b.questionId || "")
    .trim()
    .toLowerCase();
  if (aId && bId && aId === bId) return true;
  const aSignatures = recordStatementSignatures(a);
  if (!aSignatures.length) return false;
  const bSignatures = new Set(recordStatementSignatures(b));
  if (!bSignatures.size) return false;
  const shared = aSignatures.filter((signature) => bSignatures.has(signature));
  if (!shared.length) return false;
  if (shared.some((signature) => signature.startsWith("full:"))) return true;
  return (
    bancasCompatible(a.banca, b.banca) &&
    gabaritosCompatible(a.correctAnswer, b.correctAnswer)
  );
}

/** Erro já no caderno que é a mesma questão do candidato, se houver. */
export function findDuplicateQuestionError<T extends QuestionErrorIdentity>(
  existing: T[],
  candidate: QuestionErrorIdentity,
): T | undefined {
  return existing.find((error) => sameQuestionError(error, candidate));
}
