/**
 * Fixture do formato do dono para o motor F1.
 *
 * Fila de 8970 revisões, 40 revisões hoje em 3 matérias, Raciocínio Lógico a
 * 32% em 12 questões, prova em 5 dias, 7 erros em 9 de Crase, 3 dias parado,
 * 250 min e 6 redações. Tudo derivado de tabelas reais do app.
 */
import { buildMentorStudentModel } from "@shared/mentorModel";
import type {
  Discipline,
  QuestionError,
  Revision,
  Topic,
  UserSettings,
} from "@shared/types";
import type { MentorFactLite } from "@shared/mentorPolicy";

export const mentorProactiveNow = new Date(2026, 11, 8, 21, 30, 0).getTime();
export const mentorProactiveToday = "2026-12-08";

export const mentorProactiveDisciplines: Discipline[] = [
  {
    id: 1,
    userId: 1,
    name: "Raciocínio Lógico",
    color: "#f00",
    weight: 1,
    order: 1,
    studyTimeSeconds: 0,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: 2,
    userId: 1,
    name: "Português",
    color: "#0f0",
    weight: 1,
    order: 2,
    studyTimeSeconds: 0,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: 3,
    userId: 1,
    name: "Direito Constitucional",
    color: "#00f",
    weight: 1,
    order: 3,
    studyTimeSeconds: 0,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
];

const baseTopic = {
  userId: 1,
  order: 1,
  studyDate: "2026-11-01",
  notes: null,
  studyTimeSeconds: 0,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

export const mentorProactiveTopics: Topic[] = [
  {
    ...baseTopic,
    id: 1,
    disciplineId: 1,
    name: "Análise Combinatória",
    performance: {
      questionsResolved: 12,
      accuracy: 32,
      correctCount: 4,
      errorCount: 8,
      history: [
        { date: "2026-11-10", accuracy: 45, questionsResolved: 5 },
        { date: "2026-12-05", accuracy: 32, questionsResolved: 12 },
      ],
    },
  },
  {
    ...baseTopic,
    id: 2,
    disciplineId: 2,
    name: "Crase",
    performance: {
      questionsResolved: 9,
      accuracy: 55,
      correctCount: 5,
      errorCount: 4,
      history: [
        { date: "2026-11-12", accuracy: 50, questionsResolved: 4 },
        { date: "2026-12-06", accuracy: 55, questionsResolved: 9 },
      ],
    },
  },
  {
    ...baseTopic,
    id: 3,
    disciplineId: 3,
    name: "Controle de Constitucionalidade",
    performance: {
      questionsResolved: 20,
      accuracy: 70,
      correctCount: 14,
      errorCount: 6,
      history: [
        { date: "2026-11-15", accuracy: 65, questionsResolved: 10 },
        { date: "2026-12-04", accuracy: 70, questionsResolved: 20 },
      ],
    },
  },
];

function revision(
  id: number,
  topicId: number,
  scheduledDate: string,
  completed = false,
  completedAt: string | null = null,
): Revision {
  return {
    id,
    userId: 1,
    topicId,
    scheduledDate,
    type: "revision",
    revisionNumber: id,
    completed,
    ignored: false,
    completedAt,
    createdAt: `${scheduledDate}T08:00:00.000Z`,
    updatedAt: `${scheduledDate}T08:00:00.000Z`,
  };
}

/** 40 revisões hoje: 12 de Raciocínio Lógico, o resto entre Português e DC. */
export const mentorProactiveRevisions: Revision[] = [
  ...Array.from({ length: 6 }, (_, index) =>
    revision(100 + index, 1, `2026-12-0${1 + index}`),
  ),
  ...Array.from({ length: 2 }, (_, index) =>
    revision(200 + index, 2, `2026-12-0${6 + index}`),
  ),
  revision(300, 3, "2026-12-08"),
  // Revisão concluída 3 dias atrás: âncora do "dias sem estudar".
  revision(301, 3, "2026-12-05", true, "2026-12-05T12:00:00.000Z"),
  ...Array.from({ length: 31 }, (_, index) =>
    revision(400 + index, index < 12 ? 1 : index < 26 ? 2 : 3, "2026-12-08"),
  ),
];

export const mentorProactiveErrors: QuestionError[] = Array.from(
  { length: 7 },
  (_, index) => ({
    id: 500 + index,
    userId: 1,
    topicId: 2,
    disciplineId: 2,
    statement: `Questão de crase ${index + 1}`,
    alternatives: [
      { letter: "A", text: "a" },
      { letter: "B", text: "à" },
    ],
    correctAnswer: "B",
    cause: index < 4 ? ("conceito" as const) : ("leitura" as const),
    createdAt: `2026-12-0${3 + (index % 3)}T12:${String(index).padStart(2, "0")}:00.000Z`,
  }),
);

export const mentorProactiveFacts: MentorFactLite[] = [
  {
    kind: "preference",
    key: "ordem_estudo",
    value: "prefere resolver questões antes de teoria",
    confidence: 0.7,
  },
];

export const mentorProactiveSettings: UserSettings = {
  theme: "dark",
  // Sessões reais de 01 a 05/12 e "agora" em 08/12: a sequência derivada
  // já quebrou (current 0) e são 3 dias parado. O contador guardado só
  // vale como piso do `best`; current/lastStudyDate são derivados.
  studyStreak: {
    current: 0,
    best: 9,
    lastStudyDate: "2026-12-05",
  },
  dailyGoalMinutes: 60,
  exams: [{ id: "pf", name: "PF Agente", date: "2026-12-13", targetScore: 70 }],
  activeExamId: "pf",
  mentorDailyCap: 3,
  studySessionLog: Array.from({ length: 6 }, (_, index) => ({
    date: `2026-12-0${1 + (index % 5)}`,
    hourStart: 21,
    durationMin: 20 + index,
    accuracy: 0.7,
    disciplineId: 1,
    questions: 10,
    correct: 7,
    startedAt: `2026-12-0${1 + (index % 5)}T21:00:00.000Z`,
    endedAt: `2026-12-0${1 + (index % 5)}T21:20:00.000Z`,
  })),
};

export function mentorProactiveModel() {
  return buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
}
