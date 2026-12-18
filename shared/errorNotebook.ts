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

export interface QuestionErrorReviewFields {
  reviewState?: QuestionErrorReviewState;
  reviewStateUpdatedAt?: string;
  /** Dia local `YYYY-MM-DD` do próximo re-teste; null = sem re-teste. */
  retestDueAt?: string | null;
  retestCount?: number;
  lastRetestAt?: string;
  lastRetestResult?: "acertei" | "errei" | null;
}

export interface NormalizedQuestionErrorReview {
  reviewState: QuestionErrorReviewState;
  reviewStateUpdatedAt: string | null;
  retestDueAt: string | null;
  retestCount: number;
  lastRetestAt: string | null;
  lastRetestResult: "acertei" | "errei" | null;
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

/** Leitura tolerante: legado e dado torto viram pendente com re-teste. */
export function normalizeQuestionErrorReview(error: {
  createdAt?: string | null;
  reviewState?: unknown;
  reviewStateUpdatedAt?: unknown;
  retestDueAt?: unknown;
  retestCount?: unknown;
  lastRetestAt?: unknown;
  lastRetestResult?: unknown;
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
    retestDueAt = addLocalDays(
      base,
      ERROR_RETEST_INTERVAL_DAYS[reviewState],
    );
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

/** Re-testes vencidos, mais atrasado primeiro (desempate: criação antiga). */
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
        b.overdueDays - a.overdueDays ||
        String(a.error.createdAt ?? "").localeCompare(
          String(b.error.createdAt ?? ""),
        ),
    );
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
  if (Number.isFinite(leftAt) && Number.isFinite(rightAt) && leftAt !== rightAt) {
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
  return {
    ...winner,
    retestCount: Math.max(left.retestCount, right.retestCount),
    lastRetestAt: lastRetest.lastRetestAt,
    lastRetestResult: lastRetest.lastRetestResult,
  };
}
