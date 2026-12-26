import { localDayISO } from "./localDay";
import type { QuestionAttempt, UserSettings } from "./types";

type StudySession = NonNullable<UserSettings["studySessionLog"]>[number];

export function guidedBankSessionId(startedAt: number) {
  return "guided-" + startedAt;
}

function answeredBankQuestion(a: QuestionAttempt) {
  return a.source === "base" && a.answered && a.context !== "pretest";
}

// As tentativas vinculadas já incrementam performance.bySource.base.
// Para as demais, derive os totais na leitura, inclusive em backups antigos.
// Nunca atribua o acerto a um tópico arbitrário do edital.
export function bankOutsideTopics(attempts: QuestionAttempt[] = []) {
  let questionsResolved = 0;
  let correctCount = 0;
  for (const a of attempts) {
    if (!answeredBankQuestion(a) || (a.topicId ?? 0) > 0) continue;
    questionsResolved++;
    if (a.correct) correctCount++;
  }
  return { questionsResolved, correctCount };
}

// Sessões é uma projeção das respostas. Reabrir um treino, sincronizar ou
// reenviar uma tentativa não cria outra entrada no diário nem soma tempo ao plano.
export function recentSessionsWithBank(
  log: StudySession[],
  attempts: QuestionAttempt[],
  limit: number,
  range?: { since?: string; until?: string },
): StudySession[] {
  const inRange = (date: string) =>
    (!range?.since || date >= range.since) &&
    (!range?.until || date <= range.until);
  const completedGuided = new Set(
    log
      .filter(
        (session) =>
          session.startedAt && session.endedAt && (session.questions ?? 0) > 0,
      )
      .map((session) => guidedBankSessionId(Date.parse(session.startedAt!))),
  );
  const groups = new Map<
    string,
    {
      date: string;
      first: number;
      last: number;
      seconds: number;
      disciplines: Set<string>;
      questions: number;
      correct: number;
      label: string;
    }
  >();
  for (const a of attempts) {
    if (
      !answeredBankQuestion(a) ||
      !a.questionId ||
      (a.bankSessionId && completedGuided.has(a.bankSessionId))
    )
      continue;
    const time = Date.parse(a.createdAt);
    if (!Number.isFinite(time)) continue;
    const date = localDayISO(new Date(time));
    if (!inRange(date)) continue;
    const label =
      a.studyMode === "simulado"
        ? "Simulado"
        : a.studyMode === "revisao"
          ? "Revisão"
          : "Treino";
    const key = JSON.stringify([date, a.bankSessionId ?? null, label]);
    const group = groups.get(key) ?? {
      date,
      first: time,
      last: time,
      seconds: 0,
      disciplines: new Set<string>(),
      questions: 0,
      correct: 0,
      label: a.bankSessionId ? label : label + " do dia",
    };
    group.questions++;
    if (a.correct) group.correct++;
    if (a.bankDisciplina) group.disciplines.add(a.bankDisciplina);
    group.first = Math.min(group.first, time);
    group.last = Math.max(group.last, time);
    group.seconds += a.seconds ?? 0;
    groups.set(key, group);
  }
  const sessions = log.filter((s) => inRange(s.date)).reverse();
  for (const g of groups.values()) {
    sessions.push({
      date: g.date,
      hourStart: new Date(g.first).getHours(),
      startedAt: new Date(g.first).toISOString(),
      endedAt: new Date(g.last).toISOString(),
      topicName: ["Base SOE", g.label, ...g.disciplines].join(" · "),
      questions: g.questions,
      correct: g.correct,
      accuracy: g.correct / g.questions,
      durationMin: Math.round(g.seconds / 60),
    });
  }
  return sessions
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        b.hourStart - a.hourStart ||
        (b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
    )
    .slice(0, limit);
}
