import { z } from "zod";
import { addLocalDays } from "./localDay";

type ReplanRevision = {
  id: number;
  scheduledDate: string;
  topicId: number;
  type: string;
  completed?: boolean;
  ignored?: boolean;
};

export const weekReplanSchema = z
  .array(
    z.object({
      id: z.number().int().positive(),
      from: z.iso.date(),
      to: z.iso.date(),
    }),
  )
  .max(200);

export function reviewMinutes(type: string) {
  return type === "test" ? 15 : 10;
}

export function previewWeekReplan(
  revisions: ReplanRevision[],
  today: string,
  minutes: number[],
  fixed: Set<number>,
  examDate?: string,
) {
  const dates = minutes.map((budget, index) => ({
    date: addLocalDays(today, index),
    budget: Math.max(0, Math.trunc(budget) || 0),
    used: 0,
  }));
  const limit = dates[dates.length - 1]?.date ?? today;
  const work = revisions
    .filter(
      (row) => !row.completed && !row.ignored && row.scheduledDate <= limit,
    )
    .sort(
      (a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id,
    );
  const plan: {
    id: number;
    from: string;
    to: string;
    minutes: number;
    fixed: boolean;
    topicId: number;
  }[] = [];
  const missing: ReplanRevision[] = [];
  const add = (
    row: ReplanRevision,
    day: (typeof dates)[number],
    pinned: boolean,
  ) => {
    const cost = reviewMinutes(row.type);
    plan.push({
      id: row.id,
      from: row.scheduledDate,
      to: day.date,
      minutes: cost,
      fixed: pinned,
      topicId: row.topicId,
    });
    day.used += cost;
  };
  for (const row of work.filter((r) => fixed.has(r.id))) {
    const day = dates.find((d) => d.date === row.scheduledDate);
    if (day) add(row, day, true);
    else missing.push(row);
  }
  for (const row of work.filter((r) => !fixed.has(r.id))) {
    const cost = reviewMinutes(row.type);
    const day = dates.find(
      (d) =>
        d.date >= row.scheduledDate &&
        (!examDate || d.date <= examDate) &&
        d.used + cost <= d.budget,
    );
    if (day) add(row, day, false);
    else missing.push(row);
  }
  return { dates, plan, missing };
}

export function applyWeekDates<T extends ReplanRevision>(
  revisions: T[],
  changes: z.infer<typeof weekReplanSchema>,
) {
  const byId = new Map(revisions.map((row) => [row.id, row]));
  if (new Set(changes.map((change) => change.id)).size !== changes.length)
    throw new Error("Há revisões repetidas na prévia.");
  for (const change of changes) {
    const row = byId.get(change.id);
    if (
      !row ||
      row.completed ||
      row.ignored ||
      row.scheduledDate !== change.from ||
      change.to < change.from
    )
      throw new Error("A agenda mudou. Atualize a prévia antes de aplicar.");
  }
  return changes.map((change) => ({
    ...byId.get(change.id)!,
    scheduledDate: change.to,
  }));
}
