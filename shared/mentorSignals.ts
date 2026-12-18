/**
 * Sinais que alimentam a memória durável do Mentor (6.10.0).
 *
 * Existe para o caminho local (Dexie, Android) e o do servidor (node:sqlite)
 * calcularem os MESMOS fatos derivados a partir dos mesmos dados. Nada aqui lê
 * arquivo, rede ou IA: só transforma registros em números.
 *
 * Dia é sempre dia local (`localDayFrom`/`localDayISO`), nunca recorte de UTC.
 */
import { localDayFrom, localDayISO } from "./localDay";

/** Janela de "erros recentes": as N últimas questões erradas. */
export const MENTOR_RECENT_ERROR_WINDOW = 30;

export interface MentorSignalError {
  topicId?: number | null;
  disciplineId?: number | null;
  createdAt?: string | null;
}

export interface MentorSignalTopic {
  id: number;
  name?: string | null;
  disciplineId?: number | null;
}

export interface MentorSignalDiscipline {
  id?: number;
  name?: string | null;
  accuracy?: number | null;
  questionsResolved?: number | null;
  studyMinutes?: number | null;
}

export interface MentorSignalsInput {
  /** Erros registrados (o que vier; a janela é aplicada aqui). */
  errors?: MentorSignalError[];
  topics?: MentorSignalTopic[];
  disciplines?: MentorSignalDiscipline[];
  /** Candidatos a "último dia de estudo" (data de estudo, revisão feita, erro). */
  studyDays?: Array<string | null | undefined>;
  exams?: Array<{ date?: string | null }>;
}

export interface MentorSignals {
  weakDisciplines: Array<{
    name: string;
    accuracy: number;
    questionsResolved: number;
  }>;
  recentErrors: Array<{ topic: string; count: number; total: number }>;
  daysWithoutStudy?: number;
  minutesByDiscipline: Array<{ name: string; minutes: number }>;
  daysToExam?: number;
}

/** Normaliza um dia qualquer para o dia local do app. */
export function normalizeSignalDay(
  day: string | null | undefined,
): string | null {
  if (!day) return null;
  return localDayFrom(String(day)) ?? null;
}

/**
 * O dia de estudo mais recente entre as evidências (em dia local).
 * Evidência futura não conta como estudo de hoje — mesma regra da
 * sequência derivada (`deriveStudyStreak`): sem isso, um evento datado
 * à frente zerava "dias sem estudar".
 */
export function latestStudyDay(
  candidates: Array<string | null | undefined>,
  now: number = Date.now(),
): string | null {
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const days = (candidates ?? [])
    .map((candidate) => normalizeSignalDay(candidate))
    .filter((day): day is string => Boolean(day) && (day as string) <= today)
    .sort();
  return days.length > 0 ? days[days.length - 1] : null;
}

/** Dias inteiros entre o último estudo e hoje, no fuso local. */
export function daysSinceLocalDay(
  day: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const normalized = normalizeSignalDay(day);
  if (!normalized) return undefined;
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const diff =
    (Date.parse(`${today}T12:00:00`) - Date.parse(`${normalized}T12:00:00`)) /
    86_400_000;
  if (!Number.isFinite(diff)) return undefined;
  return Math.max(0, Math.round(diff));
}

/** Dias até a prova mais próxima que ainda não passou. */
export function nextExamInDays(
  exams: Array<{ date?: string | null }> | undefined,
  now: number = Date.now(),
): number | undefined {
  if (!Array.isArray(exams) || exams.length === 0) return undefined;
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const upcoming = exams
    .map((exam) => exam?.date)
    .filter((date): date is string => Boolean(date) && String(date) >= today)
    .map((date) => normalizeSignalDay(date))
    .filter((date): date is string => Boolean(date))
    .sort();
  if (upcoming.length === 0) return undefined;
  return Math.max(
    0,
    Math.round(
      (Date.parse(`${upcoming[0]}T12:00:00`) -
        Date.parse(`${today}T12:00:00`)) /
        86_400_000,
    ),
  );
}

/**
 * Monta os sinais do extrator determinístico.
 *
 * - `recentErrors`: as últimas N questões erradas, agrupadas por tópico (ou
 *   disciplina quando o tópico não existe mais), com contagem.
 * - `daysWithoutStudy`: dias desde a evidência de estudo mais recente.
 * - `minutesByDiscipline`: minutos estudados por matéria.
 * - `daysToExam`: dias até a próxima prova.
 */
export function buildMentorSignals(
  input: MentorSignalsInput,
  now: number = Date.now(),
): MentorSignals {
  const topics = input?.topics ?? [];
  const disciplines = input?.disciplines ?? [];

  const recent = (input?.errors ?? [])
    .slice()
    .sort((a, b) =>
      String(b?.createdAt ?? "").localeCompare(String(a?.createdAt ?? "")),
    )
    .slice(0, MENTOR_RECENT_ERROR_WINDOW);

  const byTopic = new Map<string, number>();
  for (const error of recent) {
    const topic = topics.find((item) => item.id === error?.topicId);
    const discipline = disciplines.find(
      (item) =>
        item.id != null &&
        item.id === (topic?.disciplineId ?? error?.disciplineId),
    );
    const label =
      (topic?.name && String(topic.name).trim()) ||
      (discipline?.name && String(discipline.name).trim()) ||
      (error?.topicId != null ? `Tópico ${error.topicId}` : "") ||
      "";
    if (!label) continue;
    byTopic.set(label, (byTopic.get(label) ?? 0) + 1);
  }

  const recentErrors = Array.from(byTopic.entries())
    .map(([topic, count]) => ({ topic, count, total: count }))
    .sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));

  const weakDisciplines = disciplines
    .filter(
      (discipline) =>
        Boolean(discipline?.name) &&
        discipline.accuracy != null &&
        (discipline.questionsResolved ?? 0) > 0,
    )
    .map((discipline) => ({
      name: String(discipline.name),
      accuracy: Math.round(Number(discipline.accuracy)),
      questionsResolved: Math.round(Number(discipline.questionsResolved)),
    }));

  const minutesByDiscipline = disciplines
    .filter(
      (discipline) =>
        Boolean(discipline?.name) && (discipline.studyMinutes ?? 0) > 0,
    )
    .map((discipline) => ({
      name: String(discipline.name),
      minutes: Math.round(Number(discipline.studyMinutes)),
    }));

  const lastStudy = latestStudyDay(input?.studyDays ?? [], now);

  return {
    weakDisciplines,
    recentErrors,
    daysWithoutStudy: daysSinceLocalDay(lastStudy, now),
    minutesByDiscipline,
    daysToExam: nextExamInDays(input?.exams, now),
  };
}
