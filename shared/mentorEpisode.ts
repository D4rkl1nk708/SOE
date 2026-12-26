import {
  mentorActivityReceipt,
  resolveMentorActivity,
  type MentorActivityData,
} from "./mentorActivities";
import { mentorOpportunityLabel } from "./mentorOpportunity";
import type { MentorCatalogCandidate } from "./mentorCatalog";
import { isBankMetaFresh } from "./mentorContext";
import { addLocalDays, localDayISO } from "./localDay";
import type {
  MentorOpportunityRecord,
  MentorPreparedAction,
  QuestionAttempt,
  QuestionError,
  Revision,
  UserSettings,
} from "./types";

export function mentorEpisodeKey(candidate: MentorCatalogCandidate): string {
  const action = candidate.prepared;
  const ids =
    action &&
    ("revisionIds" in action
      ? action.revisionIds
      : action.type === "questoes"
        ? action.questionErrorIds
        : []);
  const subjects = (candidate.subjects ?? [])
    .map(({ kind, id }) => `${kind}:${id}`)
    .sort();
  return JSON.stringify([
    candidate.key,
    subjects,
    ids?.slice().sort((a, b) => a - b),
    candidate.materialityValue,
    candidate.numberValue,
    action?.route,
  ]);
}

export function mentorResumeAt(now: number, hours?: number): string {
  if (hours != null) return new Date(now + hours * 3_600_000).toISOString();
  const tomorrow = addLocalDays(localDayISO(new Date(now)), 1);
  return new Date(`${tomorrow}T00:00:00`).toISOString();
}

export function availableMentorAction(
  row: MentorOpportunityRecord,
  data: {
    revisions: Revision[];
    errors: QuestionError[];
    settings: Pick<UserSettings, "questionBankMeta">;
    now: number;
    activities?: MentorActivityData;
  },
): MentorPreparedAction | null {
  if (row.state !== "offered" || Date.parse(row.validUntil) <= data.now)
    return null;
  const action = row.prepared;
  if (action.type === "atividade") {
    if (
      !data.activities ||
      !resolveMentorActivity(action, data.activities, data.now)
    )
      return null;
    if (action.target.kind !== "guiada") return action;
    const blockId =
      action.target.blockId ??
      `mentor-atividade-${row.id}-${Date.parse(row.createdAt)}`;
    return {
      ...action,
      target: { ...action.target, blockId },
      route: `/guided?${new URLSearchParams({ topicId: String(action.target.topicId), blocoMentor: blockId })}`,
    };
  }
  if ("revisionIds" in action) {
    const today = localDayISO(new Date(data.now));
    const pending = data.revisions.filter(
      (revision) =>
        action.revisionIds.includes(revision.id) &&
        !revision.completed &&
        !revision.ignored &&
        revision.scheduledDate <= today,
    );
    if (!pending.length) return null;
    const params = new URLSearchParams({
      revisoes: pending.map(({ id }) => id).join(","),
    });
    if (
      row.topicId != null &&
      pending.every(({ topicId }) => topicId === row.topicId)
    )
      params.set("topicId", String(row.topicId));
    return {
      ...action,
      route: `/revisions?${params}`,
      revisionIds: pending.map(({ id }) => id),
      count: pending.length,
    };
  }
  if (action.route.startsWith("/questoes?")) {
    if (!isBankMetaFresh(data.settings.questionBankMeta, data.now)) return null;
    const params = new URLSearchParams(action.route.split("?")[1]);
    params.set("oferta", `mentor-${row.id}-${Date.parse(row.createdAt)}`);
    return { ...action, route: "/questoes?" + params.toString() };
  }
  if (action.questionErrorIds.length) {
    const ids = data.errors
      .filter(
        (row) =>
          action.questionErrorIds.includes(row.id) &&
          row.reviewState !== "superado",
      )
      .map(({ id }) => id);
    return ids.length
      ? {
          ...action,
          questionErrorIds: ids,
          count: ids.length,
          route: `/question-errors?erros=${ids.join(",")}&errorId=${ids[0]}`,
        }
      : null;
  }
  if (!/^\/question-session(?:\?|$)/.test(action.route)) return null;
  return action;
}

type EpisodeProgress = NonNullable<MentorOpportunityRecord["progress"]>;

export function reconcileMentorProgress(
  row: MentorOpportunityRecord,
  revisions: Revision[],
  attempts: QuestionAttempt[],
  now: number,
  errors: QuestionError[] = [],
  activities?: MentorActivityData,
): EpisodeProgress | null {
  if (row.state !== "accepted" || !row.reactionAt || row.progress?.evaluatedAt)
    return null;
  const accepted = Date.parse(row.reactionAt);
  if (!Number.isFinite(accepted)) return null;
  const until = Math.min(now, accepted + 7 * 86_400_000);
  const validTime = (date?: string | null) => {
    const at = Date.parse(date ?? "");
    return at >= accepted && at <= until;
  };
  const action = row.prepared;
  if (action.type === "atividade") {
    const receipt =
      activities && mentorActivityReceipt(action, activities, accepted, until);
    if (!receipt) return null;
    return {
      ...row.progress,
      startedAt: receipt.startedAt ?? receipt.at,
      completedAt: receipt.at,
      evaluatedAt: receipt.at,
      completedCount: 1,
      observation: receipt.needsPractice ? "precisa_praticar" : "retomada",
    };
  }
  if ("revisionIds" in action) {
    const done = revisions
      .filter(
        (revision) =>
          action.revisionIds.includes(revision.id) &&
          revision.completed &&
          validTime(revision.completedAt),
      )
      .sort((a, b) => a.completedAt!.localeCompare(b.completedAt!));
    if (!done.length) return null;
    const completedAt =
      done.length === action.revisionIds.length
        ? done.at(-1)!.completedAt!
        : undefined;
    if (row.progress?.completedCount === done.length) return null;
    return {
      ...row.progress,
      startedAt: done[0].completedAt!,
      completedAt,
      evaluatedAt: completedAt,
      completedCount: done.length,
    };
  }
  if (action.questionErrorIds.length) {
    const tried = errors
      .filter(
        (error) =>
          action.questionErrorIds.includes(error.id) &&
          validTime(error.lastRetestAt),
      )
      .sort((a, b) => a.lastRetestAt!.localeCompare(b.lastRetestAt!));
    if (!tried.length || tried.length === row.progress?.completedCount)
      return null;
    const completedAt =
      tried.length === action.questionErrorIds.length
        ? tried.at(-1)!.lastRetestAt!
        : undefined;
    return {
      ...row.progress,
      startedAt: tried[0].lastRetestAt!,
      completedAt,
      completedCount: tried.length,
      evaluatedAt: completedAt,
    };
  }
  const practice = Array.from(
    new Map(attempts.map((a) => [a.id, a])).values(),
  ).filter(
    (attempt) =>
      row.topicId != null &&
      attempt.topicId === row.topicId &&
      attempt.answered &&
      attempt.context !== "pretest" &&
      attempt.assisted !== true,
  );
  const offerId = new URLSearchParams(action.route?.split("?")[1] ?? "").get(
    "oferta",
  );
  const after = practice
    .filter(
      ({ createdAt, bankSessionId }) =>
        validTime(createdAt) && (!offerId || bankSessionId === offerId),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!after.length) return null;
  const before = practice.filter(({ createdAt }) => {
    const at = Date.parse(createdAt);
    return at >= accepted - 7 * 86_400_000 && at < accepted;
  });
  const sample = (rows: QuestionAttempt[], fresh: boolean) => {
    const group = rows.filter((a) => a.fresh === fresh);
    return {
      total: group.length,
      correct: group.filter((a) => a.correct).length,
    };
  };
  const complete = after.length >= action.count;
  const assess = complete && before.length >= 5 && after.length >= 5;
  const progress: EpisodeProgress = {
    ...row.progress,
    startedAt: after[0].createdAt,
    completedAt: complete ? after[action.count - 1].createdAt : undefined,
    evaluatedAt: assess && now >= accepted + 7 * 86_400_000 ? new Date(now).toISOString() : undefined,
    completedCount: after.length,
    comparison: assess
      ? {
          fresh: { before: sample(before, true), after: sample(after, true) },
          repeated: {
            before: sample(before, false),
            after: sample(after, false),
          },
          before: {
            total: before.length,
            correct: before.filter(({ correct }) => correct).length,
          },
          after: {
            total: after.length,
            correct: after.filter(({ correct }) => correct).length,
          },
        }
      : undefined,
  };
  return JSON.stringify(progress) === JSON.stringify(row.progress) ? null : progress;
}

export function nextMentorOpportunity(
  row: MentorOpportunityRecord,
  data: Parameters<typeof availableMentorAction>[1] & {
    attempts: QuestionAttempt[];
  },
): Partial<MentorOpportunityRecord> | null {
  const { now, revisions, attempts, errors } = data;
  const progress = reconcileMentorProgress(
    row,
    revisions,
    attempts,
    now,
    errors,
    data.activities,
  );
  if (progress) return { progress };
  if (row.state === "offered" && Date.parse(row.validUntil) <= now)
    return { state: "expired" };
  if (
    row.state !== "snoozed" ||
    !row.snoozedUntil ||
    Date.parse(row.snoozedUntil) > now
  )
    return null;
  const validUntil = new Date(now + 3 * 3_600_000).toISOString();
  const prepared = availableMentorAction(
    { ...row, validUntil, state: "offered" },
    data,
  );
  return prepared
    ? { state: "offered", validUntil, prepared }
    : { state: "expired" };
}

export function preferredMentorProgress(
  a?: EpisodeProgress,
  b?: EpisodeProgress,
) {
  if (!a) return b;
  if (!b) return a;
  if (Boolean(a.evaluatedAt) !== Boolean(b.evaluatedAt))
    return a.evaluatedAt ? a : b;
  return (b.completedCount ?? 0) > (a.completedCount ?? 0) ? b : a;
}

export function selectMentorMission(
  rows: MentorOpportunityRecord[],
  now = Date.now(),
) {
  const best = rows
    .filter(
      (row) =>
        row.state === "offered" &&
        row.messageId != null &&
        row.text &&
        Date.parse(row.validUntil) > now,
    )
    .sort((a, b) => (b.decision?.score ?? 0) - (a.decision?.score ?? 0))[0];
  if (!best) return null;
  return {
    id: best.id,
    messageId: best.messageId!,
    title: best.topicName ?? mentorOpportunityLabel(best.kind),
    reason: best.text!,
    minutes: best.prepared.minutes ?? null,
    disciplineName: best.disciplineName ?? null,
  };
}
