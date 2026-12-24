import { localDayFrom, localDayISO } from "./localDay";
import { estimateStabilityDays, retentionLoadEstimate } from "./scheduling";
import {
  DEFAULT_DAILY_REVIEW_CAP,
  examPriorityFromSettings,
  prioritizeReviews,
  type PrioritizedReview,
  type QueueDisciplineLike,
  type QueueTopicLike,
  type ReviewLike,
} from "./reviewQueue";

export const REVISION_PAGE_SIZE = 15;

export type RevisionPages = {
  scheduled: number;
  overdue: number;
  ignored: number;
  completed: number;
  queue: number;
  waiting: number;
};

export function buildRevisionScreen<
  R extends ReviewLike & { completedAt?: string | null },
>(
  revisions: R[],
  topics: QueueTopicLike[],
  disciplines: (QueueDisciplineLike & { color?: string })[],
  settings: Parameters<typeof examPriorityFromSettings>[0] & {
    dailyReviewCap?: number;
  },
  options: {
    topicId?: number;
    revisionIds?: number[];
    pages: RevisionPages;
    now?: Date;
  },
) {
  const now = options.now ?? new Date();
  const today = localDayISO(now);
  const topicMap = new Map(topics.map((topic) => [topic.id, topic]));
  const disciplineMap = new Map(
    disciplines.map((discipline) => [discipline.id, discipline]),
  );
  const focused =
    options.topicId !== undefined ? topicMap.get(options.topicId) : undefined;
  const requested = options.revisionIds ? new Set(options.revisionIds) : null;
  const visible = revisions.filter(
    (revision) =>
      (!focused || revision.topicId === focused.id) &&
      (!requested || requested.has(revision.id)),
  );
  const cap = Number.isFinite(settings?.dailyReviewCap)
    ? Number(settings.dailyReviewCap)
    : DEFAULT_DAILY_REVIEW_CAP;
  const topicsDoneToday = new Set<number>();
  const completedDays = new Map<number, string[]>();

  for (const revision of visible) {
    if (!revision.completed) continue;
    const completedDay = localDayFrom(revision.completedAt);
    if (completedDay === today) topicsDoneToday.add(revision.topicId);
    const day = completedDay || localDayFrom(revision.scheduledDate);
    if (day) {
      const days = completedDays.get(revision.topicId) ?? [];
      days.push(day);
      completedDays.set(revision.topicId, days);
    }
  }

  const priority = examPriorityFromSettings(settings);
  const queue = prioritizeReviews(visible, topics, disciplines, now, cap, {
    topicsDoneToday,
    daysUntilExam: priority.daysUntilExam,
    editalWeightByTopic: priority.editalWeightByTopic,
  });
  const group = {
    scheduled: visible.filter(
      (r) => !r.completed && !r.ignored && r.scheduledDate >= today,
    ),
    overdue: visible.filter(
      (r) => !r.completed && !r.ignored && r.scheduledDate < today,
    ),
    ignored: visible.filter((r) => r.ignored),
    completed: visible.filter((r) => r.completed),
  };

  const enrich = (revision: R) => {
    const topic = topicMap.get(revision.topicId);
    const discipline = topic
      ? disciplineMap.get(topic.disciplineId)
      : undefined;
    return {
      ...revision,
      topicName: topic?.name || "Tema desconhecido",
      disciplineName: discipline?.name || "Disciplina desconhecida",
      disciplineColor: discipline?.color || "#888888",
    };
  };

  const withDose = (row: PrioritizedReview<R>) => ({
    ...enrich(row.revision),
    priorityReason: row.priorityReason,
    knowledgeType: row.knowledgeType,
    knowledgeTypeSource: row.knowledgeTypeSource,
    dose: row.dose,
    doseAdjusted: row.doseAdjusted,
    doseReason: row.doseReason,
    doseRationale: row.doseRationale,
  });

  const take = <T>(items: T[], key: keyof RevisionPages) => {
    const page = Math.min(
      options.pages[key],
      Math.max(0, Math.ceil(items.length / REVISION_PAGE_SIZE) - 1),
    );
    return items.slice(
      page * REVISION_PAGE_SIZE,
      (page + 1) * REVISION_PAGE_SIZE,
    );
  };
  const stabilities = topics
    .map((topic) =>
      estimateStabilityDays({
        correctRecallDays: completedDays.get(topic.id) ?? [],
        accuracy: topic.performance?.accuracy ?? null,
        questionsResolved: topic.performance?.questionsResolved,
      }),
    )
    .filter((estimate) => estimate.measured || estimate.spacedRecalls > 0)
    .map((estimate) => estimate.stabilityDays);
  return {
    focusedTopic: focused ? { id: focused.id, name: focused.name } : null,
    cap,
    totals: {
      today: group.scheduled.filter((r) => r.scheduledDate === today).length,
      scheduled: group.scheduled.length,
      overdue: group.overdue.length,
      ignored: group.ignored.length,
      completed: group.completed.length,
      queue: queue.queue.length,
      waiting: queue.waiting.length,
      dueTopics: new Set(
        [...queue.queue, ...queue.waiting].map((row) => row.revision.topicId),
      ).size,
    },
    groups: {
      scheduled: take(group.scheduled, "scheduled").map(enrich),
      overdue: take(group.overdue, "overdue").map(enrich),
      ignored: take(group.ignored, "ignored").map(enrich),
      completed: take(group.completed, "completed").map(enrich),
    },
    queue: {
      queue: take(queue.queue, "queue").map(withDose),
      waiting: take(queue.waiting, "waiting").map(withDose),
      dueTotal: queue.dueTotal,
      doseComposition: queue.session.doseComposition,
    },
    retentionLoad: [0.85, 0.9].map((retentionTarget) =>
      retentionLoadEstimate({
        stabilityDaysList: stabilities,
        retentionTarget,
        dailyCap: cap,
        backlog: queue.dueTotal,
      }),
    ),
  };
}
