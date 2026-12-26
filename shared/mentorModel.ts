import { selectMentorExam } from "./mentorExam";
import { examPriorityFromSettings } from "./reviewQueue";
import { lastWrongAt } from "./errorNotebook";
/**
 * Retrato do aluno para o motor de proatividade (F1, modo silencioso).
 *
 * Regra pura: sem I/O, sem rede, sem IA. Cada campo abaixo diz de qual tabela
 * ou campo do storage ele sai. Nada é inventado; sem dado, o campo fica nulo.
 */
import type {
  Discipline,
  QuestionError,
  Revision,
  Topic,
  UserSettings,
} from "./types";
import type { MentorFactLite } from "./mentorPolicy";
import {
  buildMentorSignals,
  daysSinceLocalDay,
  latestStudyDay,
  type MentorSignals,
} from "./mentorSignals";
import { addLocalDays, localDayISO } from "./localDay";
import { collectStudyActivity, deriveStudyStreakFromData } from "./studyStreak";

export interface MentorTopicState {
  topicId: number;
  topicName: string;
  disciplineId: number;
  disciplineName: string;
  /** topics.performance.accuracy (0..100). */
  accuracy: number;
  questionsResolved: number;
  /** Primeira e última amostra de topics.performance.history[]. */
  trend: "subindo" | "estavel" | "caindo" | "sem_dado";
  /** revisions.completedAt mais recente do tópico. */
  lastRevisionAt?: string;
  /** revisions !completed !ignored com scheduledDate <= hoje. */
  overdueRevisions: number;
  /** Maior atraso em dias entre as revisões vencidas do tópico. */
  maxOverdueDays: number;
  /** questionErrors do tópico na janela de 30 (MENTOR_RECENT_ERROR_WINDOW). */
  errorsLast30: number;
  examWeight?: number;
  /** Ocorrência de erro ativa mais recente do tópico. */
  lastErrorAt?: string;
}

export interface MentorStudentModel {
  topics: MentorTopicState[];
  /** Dias desde a evidência de estudo mais recente (dia local). */
  daysWithoutStudy?: number;
  /** Concurso ativo ou próxima prova válida. */
  daysToExam?: number;
  /** Nome da prova mais próxima. */
  examName?: string;
  /** settings.studySessionLog: hora com mais sessões em 21 dias. */
  studyWindow: { fromHour: number; toHour: number; sessions: number } | null;
  /** Mediana de durationMin das últimas 30 sessões. */
  medianSessionMinutes: number | null;
  /** settings.dailyGoalMinutes (padrão do app quando ausente). */
  dailyGoalMinutes: number;
  /** Sequência derivada de dias reais de atividade. */
  streak: number;
  /** mentorFact já filtrado pelo chamador. */
  facts: MentorFactLite[];
  /** shared/mentorSignals.ts, mesma fonte do painel do Mentor. */
  signals: MentorSignals;
}

const ERROR_WINDOW_DAYS = 30;
const WINDOW_DAYS = 21;
const SESSION_SAMPLE = 30;

function dayDiff(fromDay: string, now: number): number {
  const today = localDayISO(new Date(now));
  const diff =
    (Date.parse(`${today}T12:00:00`) - Date.parse(`${fromDay}T12:00:00`)) /
    86_400_000;
  return Number.isFinite(diff) ? Math.max(0, Math.round(diff)) : 0;
}

function topicTrend(topic: Topic): MentorTopicState["trend"] {
  const history = (topic.performance?.history ?? [])
    .filter((row) => row && Number.isFinite(Number(row.accuracy)))
    .slice(-8);
  if (history.length < 2) return "sem_dado";
  const first = Number(history[0].accuracy);
  const last = Number(history[history.length - 1].accuracy);
  if (last - first > 2) return "subindo";
  if (last - first < -2) return "caindo";
  return "estavel";
}

function median(values: number[]): number | null {
  const clean = values
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const middle = Math.floor(clean.length / 2);
  return clean.length % 2 === 0
    ? Math.round((clean[middle - 1] + clean[middle]) / 2)
    : Math.round(clean[middle]);
}

export function buildMentorStudentModel(input: {
  topics: Topic[];
  disciplines: Discipline[];
  revisions: Revision[];
  errors: QuestionError[];
  settings: UserSettings;
  facts: MentorFactLite[];
  now: number;
}): MentorStudentModel {
  const now = input.now;
  const topics = input.topics ?? [];
  const revisions = input.revisions ?? [];
  const errors = input.errors ?? [];
  const settings = input.settings ?? ({} as UserSettings);
  const today = localDayISO(new Date(now));
  const errorCutoff = new Date(
    now - ERROR_WINDOW_DAYS * 86_400_000,
  ).toISOString();

  const byTopic = new Map<
    number,
    {
      lastRevisionAt?: string;
      overdue: number;
      maxOverdueDays: number;
      errors: number;
      lastErrorAt?: string;
    }
  >();
  const rowFor = (topicId: number) => {
    const existing = byTopic.get(topicId);
    if (existing) return existing;
    const created = {
      lastRevisionAt: undefined as string | undefined,
      overdue: 0,
      maxOverdueDays: 0,
      errors: 0,
      lastErrorAt: undefined as string | undefined,
    };
    byTopic.set(topicId, created);
    return created;
  };

  for (const revision of revisions) {
    const row = rowFor(revision.topicId);
    if (revision.completed) {
      const at = revision.completedAt;
      if (at && (!row.lastRevisionAt || at > row.lastRevisionAt)) {
        row.lastRevisionAt = at;
      }
    } else if (
      !revision.ignored &&
      revision.scheduledDate &&
      revision.scheduledDate <= today
    ) {
      row.overdue += 1;
      row.maxOverdueDays = Math.max(
        row.maxOverdueDays,
        dayDiff(revision.scheduledDate, now),
      );
    }
  }

  for (const error of errors) {
    if (!error.topicId) continue;
    const at = lastWrongAt(error);
    if (error.reviewState === "superado" || (at && at < errorCutoff)) continue;
    const row = rowFor(error.topicId);
    row.errors += 1;
    if (at && (!row.lastErrorAt || at > row.lastErrorAt)) {
      row.lastErrorAt = at;
    }
  }

  const disciplineNames = new Map(
    (input.disciplines ?? []).map((row) => [row.id, row.name]),
  );
  const exam = selectMentorExam(settings, today);
  const daysToExam = exam?.daysRemaining ?? undefined;
  const { editalWeightByTopic } = examPriorityFromSettings(
    { ...settings, activeExamId: exam?.exam?.id ?? settings.activeExamId },
    new Date(now),
  );
  const topicStates: MentorTopicState[] = topics.map((topic) => {
    const row = byTopic.get(topic.id);
    return {
      topicId: topic.id,
      topicName: topic.name,
      disciplineId: topic.disciplineId,
      disciplineName:
        disciplineNames.get(topic.disciplineId) ?? "Disciplina",
      accuracy: Math.round(Number(topic.performance?.accuracy ?? 0)),
      questionsResolved: Math.max(
        0,
        Math.round(Number(topic.performance?.questionsResolved ?? 0)),
      ),
      trend: topicTrend(topic),
      lastRevisionAt: row?.lastRevisionAt,
      overdueRevisions: row?.overdue ?? 0,
      maxOverdueDays: row?.maxOverdueDays ?? 0,
      errorsLast30: row?.errors ?? 0,
      examWeight: editalWeightByTopic.get(topic.id),
      lastErrorAt: row?.lastErrorAt,
    };
  });

  const recentSessions = (settings.studySessionLog ?? [])
    .filter((session) => {
      if (!session?.date) return false;
      return dayDiff(String(session.date), now) <= WINDOW_DAYS;
    })
    .slice(-SESSION_SAMPLE);

  const hourCounts = new Map<number, number>();
  for (const session of recentSessions) {
    const hour = Math.max(0, Math.min(23, Math.round(session.hourStart ?? 0)));
    if (Number(session.accuracy ?? 0) <= 0) continue;
    hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
  }
  let peakHour: number | null = null;
  let peakSessions = 0;
  for (const [hour, count] of hourCounts) {
    if (count > peakSessions) {
      peakSessions = count;
      peakHour = hour;
    }
  }

  // Uma evidência só para dias parado, sinais e sequência: a coleta
  // central já exclui evento administrativo do ledger (agendar revisão,
  // mesclar disciplina etc. não é estudo). Listas paralelas divergiam —
  // esta contava o ledger inteiro e ignorava tópico registrado.
  const studyDays = collectStudyActivity({
    settings,
    revisions,
    errors,
    topics,
  });
  const derivedStreak = deriveStudyStreakFromData(
    { settings, revisions, errors, topics },
    now,
  );
  const lastStudy = latestStudyDay(studyDays, now);
  const daysWithoutStudy = daysSinceLocalDay(lastStudy, now);

  const signals = buildMentorSignals(
    {
      errors,
      topics,
      disciplines: input.disciplines ?? [],
      studyDays,
      exams: exam?.date ? [{ date: exam.date }] : [],
    },
    now,
  );

  return {
    topics: topicStates,
    daysWithoutStudy,
    daysToExam,
    examName: exam?.name ?? settings.examName,
    studyWindow:
      peakHour == null
        ? null
        : {
            fromHour: peakHour,
            toHour: Math.min(24, peakHour + 1),
            sessions: peakSessions,
          },
    medianSessionMinutes: median(
      recentSessions.map((session) => Number(session.durationMin ?? 0)),
    ),
    dailyGoalMinutes: Math.max(
      5,
      Math.round(Number(settings.dailyGoalMinutes ?? 60) || 60),
    ),
    streak: derivedStreak.current,
    facts: input.facts ?? [],
    signals,
  };
}

/** Soma de dias locais, usado pelos testes para montar datas relativas. */
export function mentorLocalDay(now: number, offset = 0): string {
  return addLocalDays(localDayISO(new Date(now)), offset);
}
