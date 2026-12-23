import { localDayISO } from "./localDay";

export interface HistoryFilters {
  disciplineId?: number;
  search?: string;
  type?: "revision" | "test";
  completed?: boolean;
  startDate?: string;
  endDate?: string;
  offset?: number;
  limit?: number;
}

type Topic = { id: number; name: string; disciplineId: number };
type Discipline = { id: number; name: string };
type Revision = {
  topicId: number;
  type: string;
  revisionNumber: number;
  scheduledDate: string;
  completed: boolean;
  ignored?: boolean;
};

export function buildStudyHistory<
  T extends Revision,
  U extends Topic,
  V extends Discipline,
>(revisions: T[], topics: U[], disciplines: V[], filters?: HistoryFilters) {
  const search = filters?.search?.trim().toLowerCase();
  const eligibleTopics = new Set(
    topics
      .filter(
        (topic) =>
          (filters?.disciplineId === undefined ||
            topic.disciplineId === filters.disciplineId) &&
          (!search || topic.name.toLowerCase().includes(search)),
      )
      .map((topic) => topic.id),
  );
  const filtered = revisions.filter(
    (item) =>
      (filters?.completed === undefined ||
        item.completed === filters.completed) &&
      (!filters?.type || item.type === filters.type) &&
      (!filters?.startDate || item.scheduledDate >= filters.startDate) &&
      (!filters?.endDate || item.scheduledDate <= filters.endDate) &&
      ((!filters?.disciplineId && !search) || eligibleTopics.has(item.topicId)),
  );
  const completed = filtered.filter((item) => item.completed).length;
  const today = localDayISO();
  const overdue = filtered.filter(
    (item) => !item.completed && item.scheduledDate < today,
  ).length;
  const offset = filters?.offset ?? 0;
  const page = filters?.limit
    ? filtered.slice(offset, offset + filters.limit)
    : filtered;
  const topicIds = new Set(page.map((item) => item.topicId));
  const pageTopics = filters?.limit
    ? topics.filter((topic) => topicIds.has(topic.id))
    : topics;
  return {
    revisions: page,
    topics: pageTopics,
    disciplines,
    totals: {
      total: filtered.length,
      completed,
      pending: filtered.length - completed,
      overdue,
    },
    hasMore: offset + page.length < filtered.length,
  };
}

export function buildScheduleExport<T extends Revision>(
  revisions: T[],
  topics: Topic[],
  disciplines: Discipline[],
  filters?: HistoryFilters,
) {
  const selected = buildStudyHistory(
    revisions,
    topics,
    disciplines,
    filters,
  ).revisions;
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const disciplineById = new Map(
    disciplines.map((discipline) => [discipline.id, discipline]),
  );
  return {
    schedule: selected
      .map((item) => {
        const topic = topicById.get(item.topicId);
        const discipline = topic
          ? disciplineById.get(topic.disciplineId)
          : undefined;
        return {
          date: item.scheduledDate,
          type: item.type,
          revisionNumber: item.revisionNumber,
          topicName: topic?.name ?? "—",
          disciplineName: discipline?.name ?? "—",
          completed: item.completed,
          ignored: item.ignored,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}
