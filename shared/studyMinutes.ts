import { localDayFrom, localDayISO } from "./localDay";

export function studyMinutesOn(
  sessions:
    | ReadonlyArray<{ date: string; endedAt?: string; durationMin: number }>
    | undefined,
  day = localDayISO(),
): number {
  return Math.round(
    (sessions ?? []).reduce((total, session) => {
      const sessionDay =
        localDayFrom(session.endedAt) ?? localDayFrom(session.date);
      const minutes = Number(session.durationMin);
      return sessionDay === day && Number.isFinite(minutes) && minutes > 0
        ? total + minutes
        : total;
    }, 0),
  );
}
