import { z } from "zod";
import {
  findDuplicateQuestionError,
  initialQuestionErrorReview,
  lastWrongAt,
} from "./errorNotebook";
import { nextQuestionReviewFields } from "./questionReview";
import type {
  QuestionAttempt,
  QuestionError,
  QuestionReviewState,
} from "./types";

// O material acompanha a fila até a confirmação. No banco só o caderno
// guarda uma cópia completa, mesmo após várias tentativas.
export const bankAnswerSchema = z.object({
  statement: z.string().min(1),
  alternatives: z.array(z.object({ letter: z.string(), text: z.string() })),
  correctAnswer: z.string(),
  supportText: z.string().optional(),
  imageName: z.string().optional(),
  contest: z.string().optional(),
  year: z.number().optional(),
});
export type BankAnswer = z.infer<typeof bankAnswerSchema>;

export function attemptOrder(a: QuestionAttempt, b: QuestionAttempt) {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export function reviewFromAttempts(
  prior: QuestionReviewState | undefined,
  attempts: QuestionAttempt[],
  userId: number,
  questionId: string,
): QuestionReviewState | undefined {
  const rows = attempts
    .filter(
      (a) =>
        a.questionId === questionId &&
        a.source === "base" &&
        a.answered &&
        a.context !== "pretest",
    )
    .sort(attemptOrder);
  if (!rows.length) return prior;
  const baseline = prior?.baseline;
  let fields = baseline;
  let result: QuestionReviewState | undefined;
  for (const row of rows) {
    const next = nextQuestionReviewFields(
      fields,
      { correct: row.correct },
      row.createdAt,
    );
    fields = next;
    result = {
      ...next,
      id: questionId,
      questionId,
      userId,
      baseline,
      bankRef: row.bankRef ?? result?.bankRef ?? prior?.bankRef,
    };
  }
  if (result) result.appliedAttemptIds = rows.map((row) => row.id);
  return result;
}

function linkedError(
  errors: QuestionError[],
  attempt: QuestionAttempt,
  recording: boolean,
) {
  const direct = errors.find((e) => e.attemptIds?.includes(attempt.id));
  if (direct) return direct;
  if (recording) return findDuplicateQuestionError(errors, attempt);
  const matches = errors.filter(
    (e) =>
      (attempt.questionId && e.questionId === attempt.questionId) ||
      (attempt.statementSignature?.startsWith("full:") &&
        e.statementSignature === attempt.statementSignature),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export interface AttemptEffects {
  error?: QuestionError;
  removeId?: number;
  review?: QuestionReviewState;
}

/** Recebe apenas registros do perfil. Recalcula a partir da ordem real das
 * respostas para que reenvio, correção antiga e merge produzam o mesmo prazo. */
export function attemptEffects(
  attempt: QuestionAttempt,
  attempts: QuestionAttempt[],
  errors: QuestionError[],
  review: QuestionReviewState | undefined,
  userId: number,
  material?: BankAnswer,
): AttemptEffects {
  if (!attempt.answered || attempt.context === "pretest") return {};
  const effects: AttemptEffects = {};
  const qid = attempt.questionId;
  if (attempt.source === "base" && qid) {
    if (
      material &&
      review &&
      !review.appliedAttemptIds?.length &&
      !review.baseline
    ) {
      const { easeFactor, intervalDays, repetitions } = review;
      review = {
        ...review,
        baseline: { easeFactor, intervalDays, repetitions },
      };
    }
    const tracked = new Set(review?.appliedAttemptIds ?? []);
    tracked.add(attempt.id);
    effects.review = reviewFromAttempts(
      review,
      attempts.filter((a) => tracked.has(a.id)),
      userId,
      qid,
    );
  }
  if (material && attempt.correct) return effects;
  const found = linkedError(errors, attempt, !!material);
  const saved = found ?? attempt.correction?.archivedError;
  const ids = new Set(saved?.attemptIds ?? []);
  ids.add(attempt.id);
  const related = attempts.filter(
    (a) =>
      a.answered &&
      a.context !== "pretest" &&
      (ids.has(a.id) ||
        (qid && a.questionId === qid && a.source === attempt.source)),
  );
  const wrong = related.filter((a) => !a.correct).sort(attemptOrder);
  const latest = wrong.at(-1);
  if (!latest) {
    if (
      found &&
      !found.independentError &&
      attempt.correction &&
      (found.attemptIds?.includes(attempt.id) ||
        (related.length === 1 &&
          found.questionId === qid &&
          !!qid &&
          found.source === attempt.source))
    ) {
      attempt.correction.archivedError = found;
      effects.removeId = found.id;
    }
    return effects;
  }
  if (!saved && !material && !qid && !attempt.statementSnippet) return effects;
  const at = latest.createdAt;
  const isNewest =
    latest.id === attempt.id && (!saved || at >= lastWrongAt(saved));
  const snapshot = isNewest ? material : undefined;
  const error: QuestionError = {
    ...initialQuestionErrorReview(at),
    ...saved,
    ...snapshot,
    id: found?.id ?? 0,
    userId,
    createdAt: saved?.createdAt ?? wrong[0].createdAt,
    attemptIds: [...new Set([...ids, ...wrong.map((row) => row.id)])],
    independentError:
      saved?.independentError ?? (!!saved && !saved.attemptIds && !!material),
    lastWrongAt:
      saved && (saved.independentError || saved.lastRetestResult === "errei")
        ? [at, lastWrongAt(saved)].sort().at(-1)
        : at,
    topicId: latest.topicId ?? (material ? saved?.topicId : undefined) ?? 0,
    disciplineId:
      latest.disciplineId ?? (material ? saved?.disciplineId : undefined) ?? 0,
    questionId: latest.questionId ?? saved?.questionId,
    banca: latest.banca ?? saved?.banca,
    bankDisciplina:
      latest.bankDisciplina ??
      latest.browserDiscipline ??
      saved?.bankDisciplina,
    bankAssunto:
      latest.bankAssunto ?? latest.browserLabel ?? saved?.bankAssunto,
    statement:
      snapshot?.statement ?? saved?.statement ?? latest.statementSnippet ?? "",
    statementPending: snapshot
      ? false
      : (saved?.statementPending ?? !latest.statementSnippet),
    alternatives: snapshot?.alternatives ?? saved?.alternatives ?? [],
    userAnswer: latest.chosenAnswer ?? saved?.userAnswer,
    chosenDistractor: latest.chosenAnswer ?? saved?.chosenDistractor,
    confidence: latest.confidence,
    confidencePhase: latest.confidencePhase,
    source:
      latest.source === "simulado"
        ? "manual"
        : (latest.source ?? saved?.source),
    bankRef: latest.bankRef ?? saved?.bankRef,
    statementSignature: latest.statementSignature ?? saved?.statementSignature,
  };
  if (
    saved &&
    isNewest &&
    !saved.attemptIds?.includes(latest.id) &&
    at >= (saved.reviewStateUpdatedAt ?? saved.createdAt)
  ) {
    Object.assign(error, initialQuestionErrorReview(at), {
      retestCount: (saved.retestCount ?? 0) + 1,
    });
  }
  effects.error = error;
  return effects;
}
