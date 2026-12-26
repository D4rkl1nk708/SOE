import { z } from "zod";
import type {
  QuestionAttempt,
  QuestionError,
  Topic,
  UserSettings,
} from "./types";
import { applyPerformanceDelta } from "./questionPerformance";
import { guidedBankSessionId } from "./bankActivity";

export const attemptEditSchema = z.object({
  id: z.string().min(1).max(300),
  topicId: z.number().int().positive().nullable(),
  correct: z.boolean(),
  undo: z.boolean().optional(),
});

export type AttemptEdit = z.infer<typeof attemptEditSchema>;
export type AttemptCorrection = {
  at: string;
  originalTopicId: number | null;
  originalCorrect: boolean;
  originalDisciplineId?: number;
  undone?: boolean;
  archivedError?: QuestionError;
};

export function changeAttemptCounters(
  topic: Topic | undefined,
  attempt: QuestionAttempt,
  sign: number,
) {
  if (!topic || !attempt.answered || attempt.context === "pretest") return;
  const source = attempt.source ?? "manual";
  topic.performance = {
    ...topic.performance,
    ...applyPerformanceDelta(
      topic.performance,
      source,
      attempt.correct ? sign : 0,
      attempt.correct ? 0 : sign,
    ),
  } as Topic["performance"];
}

export function applyAttemptEdit(
  before: QuestionAttempt,
  input: AttemptEdit,
  topics: Topic[],
  settings: UserSettings,
  at: string,
): QuestionAttempt {
  if (!before.answered || before.context === "pretest")
    throw new Error("Essa tentativa não tem resultado de treino editável.");
  const original = before.correction ?? {
    originalTopicId: before.topicId,
    originalDisciplineId: before.disciplineId,
    originalCorrect: before.correct,
  };
  const topicId = input.undo ? original.originalTopicId : input.topicId;
  const afterCorrect = input.undo ? original.originalCorrect : input.correct;
  const afterTopic = topics.find((topic) => topic.id === topicId);
  if (topicId != null && !afterTopic)
    throw new Error("O tópico não está disponível no perfil.");
  if (
    topicId === before.topicId &&
    afterCorrect === before.correct &&
    !input.undo
  )
    return before;
  const next: QuestionAttempt = {
    ...before,
    correct: afterCorrect,
    topicId,
    disciplineId:
      afterTopic?.disciplineId ??
      (input.undo ? original.originalDisciplineId : undefined),
    pendingClassification:
      topicId == null ? before.pendingClassification : undefined,
    correction: { ...original, at, undone: input.undo || undefined },
  };
  changeAttemptCounters(
    topics.find((topic) => topic.id === before.topicId),
    before,
    -1,
  );
  changeAttemptCounters(afterTopic, next, 1);
  const time = Date.parse(before.createdAt);
  for (const session of settings.studySessionLog ?? []) {
    const started = Date.parse(session.startedAt ?? "");
    if (
      !Number.isFinite(started) ||
      time < started ||
      time > Date.parse(session.endedAt ?? "")
    )
      continue;
    if (
      before.source === "base" &&
      before.bankSessionId !== guidedBankSessionId(started)
    )
      continue;
    if (before.source === "simulado") continue;
    const countedBefore =
      session.topicId == null || session.topicId === before.topicId;
    const countedAfter =
      session.topicId == null || session.topicId === next.topicId;
    if (
      session.questions == null ||
      session.correct == null ||
      (!countedBefore && !countedAfter)
    )
      continue;
    session.questions = Math.max(
      0,
      session.questions - Number(countedBefore) + Number(countedAfter),
    );
    session.correct = Math.max(
      0,
      session.correct -
        Number(countedBefore && before.correct) +
        Number(countedAfter && next.correct),
    );
    session.accuracy = session.questions
      ? Math.min(1, session.correct / session.questions)
      : 0;
    session.attemptsEditedAt = at;
  }
  const event = settings.studyEvents?.find(
    (item) => item.id === "att-" + before.id,
  );
  if (event) {
    event.correct = next.correct;
    event.title = `${next.correct ? "Acertou" : "Errou"}: ${afterTopic?.name ?? next.bankAssunto ?? "questão"}`;
    if (before.disciplineId !== next.disciplineId)
      event.disciplineName = undefined;
    event.topicId = next.topicId ?? undefined;
    event.topicName = afterTopic?.name;
    event.disciplineId = afterTopic?.disciplineId;
  }
  return next;
}
