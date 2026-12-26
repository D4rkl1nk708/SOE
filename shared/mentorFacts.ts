import { lastWrongAt } from "./errorNotebook";
/**
 * Tabela de fatos observados (`studentFacts`), v1 do P0.
 *
 * É cache derivado e reconstruível: cada linha aponta para a coleção e o campo
 * de onde saiu. Nada aqui lê disco, rede ou IA. A mesma entrada produz as
 * mesmas linhas no servidor e no celular, e é isso que o teste de paridade
 * compara.
 */
import type {
  Discipline,
  Essay,
  Flashcard,
  QuestionAttempt,
  QuestionError,
  Revision,
  StudentFactRecord,
  Topic,
  UserSettings,
  MentorFactRecord,
} from "./types";
import type { MentorStudentModel } from "./mentorModel";
import { localDayISO } from "./localDay";
import { isFlashcardDue } from "./pendingCounts";

export type StudentFactDraft = Omit<StudentFactRecord, "id" | "userId">;

/** Os 22 atributos da v1. `revisions_count` e `studied` são apoio do catálogo. */
export const STUDENT_FACT_ATTRIBUTES = [
  "accuracy",
  "questions_resolved",
  "accuracy_delta",
  "trend",
  "overdue_revisions",
  "max_overdue_days",
  "errors_30d",
  "error_cause_dominant",
  "error_origin_dominant",
  "distractor_dominant",
  "incidencia",
  "recall_rating_recent",
  "days_without_study",
  "days_to_exam",
  "minutes_by_discipline_7d",
  "session_median_minutes",
  "streak",
  "daily_goal_minutes",
  "flashcards_due",
  "essay_errors_repeated",
  "confidence_errors",
  "declared_fact",
] as const;

export type StudentFactAttribute = (typeof STUDENT_FACT_ATTRIBUTES)[number];

export interface MentorFactsInput {
  topics: Topic[];
  disciplines: Discipline[];
  revisions: Revision[];
  errors: QuestionError[];
  settings: UserSettings;
  declaredFacts?: MentorFactRecord[];
  attempts?: QuestionAttempt[];
  flashcards?: Flashcard[];
  essays?: Essay[];
  model: MentorStudentModel;
  now: number;
}

const DAY = 86_400_000;
const THIRTY_DAYS = 30 * DAY;

export function studentFactKey(
  scope: StudentFactRecord["scope"],
  subjectId: number | null,
  attribute: string,
  window: StudentFactRecord["window"],
): string {
  return `${scope}:${subjectId ?? ""}|${attribute}|${window}`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function confidence(samples: number, minSamples: number): number {
  return clamp01(samples / Math.max(1, minSamples));
}

function row(input: {
  scope: StudentFactRecord["scope"];
  subjectId: number | null;
  subjectName: string | null;
  attribute: string;
  window: StudentFactRecord["window"];
  value: StudentFactRecord["value"];
  unit: StudentFactRecord["unit"];
  samples: number;
  minSamples?: number;
  source: string;
  provenanceIds?: number[];
  kind?: StudentFactRecord["kind"];
  history?: Array<{ day: string; value: number }>;
  previous?: number | null;
  now: number;
  keyOverride?: string;
}): StudentFactDraft {
  const samples = Math.max(0, Math.round(input.samples));
  return {
    key:
      input.keyOverride ??
      studentFactKey(
        input.scope,
        input.subjectId,
        input.attribute,
        input.window,
      ),
    scope: input.scope,
    subjectId: input.subjectId,
    subjectName: input.subjectName,
    attribute: input.attribute,
    window: input.window,
    value: input.value,
    unit: input.unit,
    samples,
    confidence: confidence(samples, input.minSamples ?? 3),
    observedAt: new Date(input.now).toISOString(),
    computedAt: new Date(input.now).toISOString(),
    source: input.source,
    provenanceIds: (input.provenanceIds ?? []).slice(0, 20),
    kind: input.kind ?? "aggregate",
    history: (input.history ?? []).slice(-90),
    previous: input.previous ?? null,
  };
}

function dominant<T extends string>(
  values: Array<T | null | undefined>,
): { value: T; count: number } | null {
  const counts = new Map<T, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best: { value: T; count: number } | null = null;
  for (const [value, count] of counts) {
    if (!best || count > best.count) best = { value, count };
  }
  return best;
}

function historyOf(topic: Topic): Array<{ day: string; value: number }> {
  return (topic.performance?.history ?? [])
    .map((entry) => ({
      day: localDayISO(new Date(entry.date)),
      value: Math.round(Number(entry.accuracy) || 0),
    }))
    .filter((entry) => Number.isFinite(entry.value))
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-90);
}

function dayCutoff(now: number, days: number): string {
  return new Date(now - days * DAY).toISOString();
}

/**
 * Constrói a tabela inteira. Linha sem origem e sem amostra não entra; valor
 * nulo só existe para dizer "não há dado", nunca para afirmar.
 */
/**
 * Acrescenta a observação do dia local à história já gravada.
 *
 * A história é a única memória da persistência: o dia em que o fato esteve
 * verdadeiro não vira tabela nova. Rodar duas vezes no mesmo dia não conta
 * duas vezes; o valor do dia é o mais recente.
 */
export function mergeObservedFactHistory(
  drafts: StudentFactDraft[],
  previous: StudentFactRecord[],
  now: number,
): StudentFactDraft[] {
  const today = localDayISO(new Date(now));
  const previousByKey = new Map(
    previous.map((fact) => [fact.key, fact] as const),
  );
  return drafts.map((draft) => {
    const byDay = new Map<string, { day: string; value: number }>();
    for (const entry of previousByKey.get(draft.key)?.history ?? []) {
      byDay.set(entry.day, entry);
    }
    for (const entry of draft.history ?? []) byDay.set(entry.day, entry);
    const numeric = Number(draft.value);
    byDay.set(today, {
      day: today,
      value: Number.isFinite(numeric) ? numeric : 0,
    });
    return {
      ...draft,
      history: [...byDay.values()]
        .sort((a, b) => a.day.localeCompare(b.day))
        .slice(-90),
    };
  });
}

export function buildStudentFacts(input: MentorFactsInput): StudentFactDraft[] {
  const {
    topics,
    disciplines,
    revisions,
    errors,
    settings,
    declaredFacts = [],
    attempts = [],
    flashcards = [],
    essays = [],
    model,
    now,
  } = input;
  const rows: StudentFactDraft[] = [];
  const today = localDayISO(new Date(now));
  const recentErrors = errors.filter(
    (error) =>
      error.reviewState !== "superado" &&
      (!lastWrongAt(error) || lastWrongAt(error) >= dayCutoff(now, 30)),
  );
  const recentAttempts = attempts;

  for (const topic of topics) {
    const state = model.topics.find((item) => item.topicId === topic.id);
    if (!state) continue;
    const history = historyOf(topic);
    const accuracy = Math.round(Number(topic.performance?.accuracy ?? 0));
    const resolved = Math.max(
      0,
      Math.round(Number(topic.performance?.questionsResolved ?? 0)),
    );
    const topicErrors = recentErrors.filter(
      (error) => error.topicId === topic.id,
    );
    const errorIds = topicErrors.map((error) => error.id);
    const base = {
      scope: "topic" as const,
      subjectId: topic.id,
      subjectName: topic.name,
      now,
    };

    rows.push(
      row({
        ...base,
        attribute: "accuracy",
        window: "7d",
        value: resolved > 0 ? accuracy : null,
        unit: "pct",
        samples: resolved,
        minSamples: 5,
        source: "topics.performance.accuracy",
        provenanceIds: [topic.id],
        history,
      }),
      row({
        ...base,
        attribute: "questions_resolved",
        window: "7d",
        value: resolved,
        unit: "count",
        samples: resolved,
        minSamples: 1,
        source: "topics.performance.questionsResolved",
        provenanceIds: [topic.id],
      }),
      row({
        ...base,
        attribute: "accuracy_delta",
        window: "7d",
        value:
          history.length >= 2
            ? history[history.length - 1].value - history[0].value
            : null,
        unit: "pct",
        samples: history.length,
        minSamples: 2,
        source: "topics.performance.history[].accuracy",
        provenanceIds: [topic.id],
        history,
      }),
      row({
        ...base,
        attribute: "trend",
        window: "30d",
        value: state.trend === "sem_dado" ? null : state.trend,
        unit: "text",
        samples: history.length,
        minSamples: 2,
        source: "topics.performance.history[].accuracy",
        provenanceIds: [topic.id],
        history,
      }),
      row({
        ...base,
        attribute: "overdue_revisions",
        window: "day",
        value: state.overdueRevisions,
        unit: "count",
        samples: state.overdueRevisions,
        minSamples: 1,
        source: "revisions.scheduledDate",
        provenanceIds: revisions
          .filter(
            (revision) =>
              revision.topicId === topic.id &&
              !revision.completed &&
              !revision.ignored &&
              revision.scheduledDate <= today,
          )
          .map((revision) => revision.id),
      }),
      row({
        ...base,
        attribute: "max_overdue_days",
        window: "all",
        value: state.maxOverdueDays,
        unit: "days",
        samples: state.overdueRevisions,
        minSamples: 1,
        source: "revisions.scheduledDate",
        provenanceIds: revisions
          .filter(
            (revision) =>
              revision.topicId === topic.id &&
              !revision.completed &&
              !revision.ignored &&
              revision.scheduledDate <= today,
          )
          .map((revision) => revision.id),
      }),
      row({
        ...base,
        attribute: "errors_30d",
        window: "30d",
        value: state.errorsLast30,
        unit: "count",
        samples: state.errorsLast30,
        minSamples: 1,
        source: "questionErrors.createdAt",
        provenanceIds: errorIds,
      }),
      row({
        ...base,
        attribute: "revisions_count",
        window: "all",
        value: revisions.filter((revision) => revision.topicId === topic.id)
          .length,
        unit: "count",
        samples: revisions.filter((revision) => revision.topicId === topic.id)
          .length,
        minSamples: 1,
        source: "revisions.id",
        provenanceIds: revisions
          .filter((revision) => revision.topicId === topic.id)
          .map((revision) => revision.id),
      }),
      row({
        ...base,
        attribute: "studied",
        window: "all",
        value: Boolean(topic.studyDate && topic.studyDate <= today),
        unit: "boolean",
        samples: 1,
        minSamples: 1,
        source: "topics.studyDate",
        provenanceIds: [topic.id],
        kind: "raw",
      }),
    );

    const cause = dominant(topicErrors.map((error) => error.cause));
    if (cause) {
      rows.push(
        row({
          ...base,
          attribute: "error_cause_dominant",
          window: "30d",
          value: cause.value,
          unit: "text",
          samples: cause.count,
          minSamples: 3,
          source: "questionErrors.cause",
          provenanceIds: errorIds,
        }),
      );
    }
    const origin = dominant(topicErrors.map((error) => error.errorOrigin));
    if (origin) {
      rows.push(
        row({
          ...base,
          attribute: "error_origin_dominant",
          window: "30d",
          value: origin.value,
          unit: "text",
          samples: origin.count,
          minSamples: 3,
          source: "questionErrors.errorOrigin",
          provenanceIds: errorIds,
        }),
      );
    }
    const distractor = dominant(
      topicErrors.map((error) => error.distractorPattern),
    );
    if (distractor) {
      rows.push(
        row({
          ...base,
          attribute: "distractor_dominant",
          window: "30d",
          value: distractor.value,
          unit: "text",
          samples: distractor.count,
          minSamples: 2,
          source: "questionErrors.distractorPattern",
          provenanceIds: errorIds,
        }),
      );
    }

    const incidencia = Number(topic.performance?.incidencia);
    if (Number.isFinite(incidencia)) {
      rows.push(
        row({
          ...base,
          attribute: "incidencia",
          window: "all",
          value: Math.round(incidencia * 100),
          unit: "pct",
          samples: Math.max(1, resolved),
          minSamples: 1,
          source: "topics.performance.incidencia",
          provenanceIds: [topic.id],
        }),
      );
    }

    const recalled = revisions
      .filter(
        (revision) =>
          revision.topicId === topic.id &&
          revision.completed &&
          revision.recallRating != null,
      )
      .sort((a, b) =>
        String(a.completedAt).localeCompare(String(b.completedAt)),
      )
      .at(-1);
    if (recalled?.recallRating != null) {
      rows.push(
        row({
          ...base,
          attribute: "recall_rating_recent",
          window: "all",
          value: Number(recalled.recallRating),
          unit: "count",
          samples: 1,
          minSamples: 1,
          source: "revisions.recallRating",
          provenanceIds: [recalled.id],
          kind: "raw",
        }),
      );
    }

    const confidentErrors = recentAttempts.filter(
      (attempt) =>
        attempt.topicId === topic.id &&
        attempt.answered &&
        attempt.context !== "pretest" &&
        attempt.createdAt >= dayCutoff(now, 30) &&
        attempt.confidencePhase === "before_result" &&
        attempt.confidence === "certeza" &&
        !attempt.correct,
    );
    if (confidentErrors.length > 0) {
      rows.push(
        row({
          ...base,
          attribute: "confidence_errors",
          window: "30d",
          value: confidentErrors.length,
          unit: "count",
          samples: confidentErrors.length,
          minSamples: 1,
          source: "questionAttempts.confidence",
          provenanceIds: confidentErrors
            .map((attempt) => Number(attempt.id))
            .filter(Number.isFinite),
        }),
      );
    }
  }

  const minutesByDiscipline = new Map<number, number>();
  for (const session of settings.studySessionLog ?? []) {
    if (!session?.date) continue;
    const day = localDayISO(new Date(session.date));
    const age =
      (Date.parse(`${today}T12:00:00`) - Date.parse(`${day}T12:00:00`)) / DAY;
    if (!Number.isFinite(age) || age < 0 || age > 7) continue;
    const id = Number(session.disciplineId);
    if (!Number.isFinite(id)) continue;
    minutesByDiscipline.set(
      id,
      (minutesByDiscipline.get(id) ?? 0) +
        Math.max(0, Number(session.durationMin) || 0),
    );
  }
  for (const discipline of disciplines) {
    const minutes = Math.round(minutesByDiscipline.get(discipline.id) ?? 0);
    if (minutes <= 0) continue;
    rows.push(
      row({
        scope: "discipline",
        subjectId: discipline.id,
        subjectName: discipline.name,
        attribute: "minutes_by_discipline_7d",
        window: "7d",
        value: minutes,
        unit: "minutes",
        samples: (settings.studySessionLog ?? []).filter(
          (session) => Number(session.disciplineId) === discipline.id,
        ).length,
        minSamples: 1,
        source: "settings.studySessionLog.durationMin",
        provenanceIds: [discipline.id],
        now,
      }),
    );
  }

  const dueCards = flashcards.filter((card) => isFlashcardDue(card, today));
  if (flashcards.length > 0) {
    rows.push(
      row({
        scope: "student",
        subjectId: null,
        subjectName: null,
        attribute: "flashcards_due",
        window: "day",
        value: dueCards.length,
        unit: "count",
        samples: flashcards.length,
        minSamples: 1,
        source: "flashcards.nextReviewDate",
        provenanceIds: dueCards.map((card) => card.id),
        now,
      }),
    );
  }

  const essayErrorCounts = new Map<string, number>();
  for (const essay of essays) {
    for (const error of essay.correction?.errors ?? []) {
      if (!error?.type) continue;
      essayErrorCounts.set(
        error.type,
        (essayErrorCounts.get(error.type) ?? 0) + 1,
      );
    }
  }
  const repeatedEssayError = [...essayErrorCounts.values()].sort(
    (a, b) => b - a,
  )[0];
  if (essays.length > 0) {
    rows.push(
      row({
        scope: "student",
        subjectId: null,
        subjectName: null,
        attribute: "essay_errors_repeated",
        window: "all",
        value: repeatedEssayError ?? 0,
        unit: "count",
        samples: essays.length,
        minSamples: 1,
        source: "essays.correction.errors[].type",
        provenanceIds: essays.map((essay) => essay.id),
        now,
      }),
    );
  }

  const studentBase = {
    scope: "student" as const,
    subjectId: null,
    subjectName: null,
    now,
  };
  rows.push(
    row({
      ...studentBase,
      attribute: "days_without_study",
      window: "day",
      value: model.daysWithoutStudy ?? null,
      unit: "days",
      samples: model.daysWithoutStudy == null ? 0 : 1,
      minSamples: 1,
      source: "mentorModel.daysWithoutStudy",
      provenanceIds: [],
    }),
    row({
      ...studentBase,
      attribute: "days_to_exam",
      window: "day",
      value: model.daysToExam ?? null,
      unit: "days",
      samples: model.daysToExam == null ? 0 : 1,
      minSamples: 1,
      source: "settings.exams[].date",
      provenanceIds: [],
    }),
    row({
      ...studentBase,
      attribute: "session_median_minutes",
      window: "30d",
      value: model.medianSessionMinutes,
      unit: "minutes",
      samples: (settings.studySessionLog ?? []).length,
      minSamples: 1,
      source: "settings.studySessionLog.durationMin",
      provenanceIds: [],
    }),
    row({
      ...studentBase,
      attribute: "streak",
      window: "day",
      value: model.streak,
      unit: "count",
      samples: 1,
      minSamples: 1,
      source: "atividade real (sessões/questões/revisões/erros)",
      provenanceIds: [],
    }),
    row({
      ...studentBase,
      attribute: "daily_goal_minutes",
      window: "day",
      value: model.dailyGoalMinutes,
      unit: "minutes",
      samples: 1,
      minSamples: 1,
      source: "settings.dailyGoalMinutes",
      provenanceIds: [],
    }),
    row({
      ...studentBase,
      attribute: "overdue_revisions",
      window: "day",
      value: revisions.filter(
        (revision) =>
          !revision.completed &&
          !revision.ignored &&
          revision.scheduledDate <= today,
      ).length,
      unit: "count",
      samples: revisions.filter(
        (revision) =>
          !revision.completed &&
          !revision.ignored &&
          revision.scheduledDate <= today,
      ).length,
      minSamples: 1,
      source: "revisions.scheduledDate",
      provenanceIds: revisions
        .filter(
          (revision) =>
            !revision.completed &&
            !revision.ignored &&
            revision.scheduledDate <= today,
        )
        .map((revision) => revision.id),
    }),
  );

  for (const fact of declaredFacts) {
    if (!fact?.key || !fact?.value) continue;
    rows.push(
      row({
        ...studentBase,
        attribute: "declared_fact",
        window: "all",
        value: fact.value,
        unit: "text",
        samples: Math.max(1, fact.timesSeen ?? 1),
        minSamples: 1,
        source: "mentorFact.value",
        provenanceIds: [fact.id],
        kind: "raw",
        keyOverride: `student||declared_fact:${fact.key}|all`,
      }),
    );
  }

  // Uma linha por chave, como o upsert do storage: sem duplicata no mesmo ciclo.
  const byKey = new Map<string, StudentFactDraft>();
  for (const fact of rows) byKey.set(fact.key, fact);
  return [...byKey.values()];
}
