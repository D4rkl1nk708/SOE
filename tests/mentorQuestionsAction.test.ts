/** @vitest-environment node */
/**
 * A ação de questões já existia, mas só lia o caderno de erros. Estes casos
 * provam a queda para as tentativas quando não há linha de caderno no assunto,
 * sem soltar o comportamento antigo quando há.
 */
import { describe, expect, it } from "vitest";
import type {
  Discipline,
  QuestionAttempt,
  QuestionError,
  Topic,
  UserSettings,
} from "@shared/types";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { buildStudentFacts } from "@shared/mentorFacts";
import { buildCatalogCandidates } from "@shared/mentorCatalog";

const NOW = new Date(2026, 11, 8, 21, 30, 0).getTime();
const DAY = 86_400_000;

const disciplines: Discipline[] = [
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
];

const topic = (id: number, disciplineId: number, name: string): Topic => ({
  id,
  userId: 1,
  disciplineId,
  name,
  order: id,
  studyDate: "2026-11-01",
  notes: null,
  studyTimeSeconds: 0,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  performance: {
    questionsResolved: 5,
    accuracy: 40,
    incidencia: 0.6,
    correctCount: 2,
    errorCount: 3,
    history: [
      { date: "2026-11-20", accuracy: 40, questionsResolved: 5 },
      { date: "2026-12-07", accuracy: 40, questionsResolved: 5 },
    ],
  },
});

const topics: Topic[] = [
  topic(7, 1, "Análise Combinatória"),
  topic(8, 2, "Crase"),
];
const settings = { theme: "dark", mentorDailyCap: 3 } as UserSettings;

function attempt(
  id: string,
  overrides: Partial<QuestionAttempt> = {},
): QuestionAttempt {
  return {
    id,
    topicId: 7,
    questionId: `q-${id}`,
    answered: true,
    correct: false,
    confidence: "certeza",
    confidencePhase: "after_result",
    context: "practice",
    createdAt: new Date(NOW - DAY).toISOString(),
    ...overrides,
  };
}

function build(input: {
  attempts?: QuestionAttempt[];
  errors?: QuestionError[];
}) {
  const attempts = input.attempts ?? [];
  const errors = input.errors ?? [];
  const model = buildMentorStudentModel({
    topics,
    disciplines,
    revisions: [],
    errors,
    settings,
    facts: [],
    now: NOW,
  });
  const facts = buildStudentFacts({
    topics,
    disciplines,
    revisions: [],
    errors,
    settings,
    declaredFacts: [],
    attempts,
    model,
    now: NOW,
  });
  return buildCatalogCandidates({
    facts,
    model,
    revisions: [],
    errors,
    attempts,
    topics,
    now: NOW,
  });
}

function questionActions(candidates: ReturnType<typeof build>) {
  return candidates.filter(
    (candidate) => candidate.prepared?.type === "questoes",
  );
}

function cadernoError(id: number, topicId = 7): QuestionError {
  return {
    id,
    userId: 1,
    topicId,
    disciplineId: topicId === 7 ? 1 : 2,
    statement: `erro ${id}`,
    alternatives: [],
    createdAt: new Date(NOW - DAY).toISOString(),
  };
}

describe("ação de questões com caderno vazio", () => {
  it("3 erradas com id no assunto dão count 3, ids vazios e rota da sessão", () => {
    const candidates = build({
      attempts: [
        attempt("a"),
        attempt("b"),
        attempt("c"),
        attempt("d", { correct: true, questionId: "q-d" }),
        attempt("e", { correct: true, questionId: "q-e" }),
      ],
    });
    const actions = questionActions(candidates);
    expect(actions.length).toBeGreaterThan(0);
    const accuracy = actions.find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    expect(accuracy?.prepared).toEqual({
      type: "questoes",
      questionErrorIds: [],
      count: 3,
      route: "/question-session?topicId=7",
    });
    // A contagem da ação não vira número de tela.
    expect(accuracy?.extra?.exemplos ?? "").not.toContain("3");
  });

  it("erro em outra disciplina não bloqueia a queda para as tentativas", () => {
    const candidates = build({
      attempts: [attempt("a"), attempt("b"), attempt("c")],
      errors: [cadernoError(50, 8)],
    });
    const accuracy = questionActions(candidates).find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    if (accuracy?.prepared?.type !== "questoes") {
      throw new Error("esperava ação de questões");
    }
    expect(accuracy.prepared.count).toBe(3);
    expect(accuracy.prepared.questionErrorIds).toEqual([]);
  });

  it("sem questionId não há material: continua null e silêncio", () => {
    const candidates = build({
      attempts: [
        attempt("a", { questionId: undefined }),
        attempt("b", { questionId: undefined }),
        attempt("c", { questionId: "   " }),
      ],
    });
    expect(questionActions(candidates)).toEqual([]);
  });

  it("pretest errado com id fica fora da contagem e dos ids", () => {
    const candidates = build({
      attempts: [
        attempt("a", { context: "pretest" }),
        attempt("b", { context: "pretest" }),
        attempt("c", { context: "pretest" }),
      ],
    });
    expect(questionActions(candidates)).toEqual([]);
  });

  it("simulado, tec e practice com id contam", () => {
    const candidates = build({
      attempts: [
        attempt("a", { context: "simulado" }),
        attempt("b", { context: "tec" }),
        attempt("c", { context: "practice" }),
      ],
    });
    const accuracy = questionActions(candidates).find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    expect(accuracy?.prepared?.count).toBe(3);
  });

  it("sinal de janela all não tem corte: tentativa de 40 dias conta", () => {
    const candidates = build({
      attempts: [
        attempt("velha", {
          createdAt: new Date(NOW - 40 * DAY).toISOString(),
        }),
        attempt("nova1"),
        attempt("nova2"),
      ],
    });
    const incidencia = questionActions(candidates).find((candidate) =>
      String(candidate.key).startsWith("limiar.incidencia"),
    );
    if (incidencia?.prepared?.type !== "questoes") {
      throw new Error("esperava ação de questões para incidência");
    }
    expect(incidencia.prepared.count).toBe(3);
  });

  it("sinal de 7 dias não conta tentativa de 30 dias atrás", () => {
    const candidates = build({
      attempts: [
        attempt("velha", { createdAt: new Date(NOW - 30 * DAY).toISOString() }),
        attempt("nova1"),
        attempt("nova2"),
      ],
    });
    const accuracy = questionActions(candidates).find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    expect(accuracy?.prepared?.count).toBe(2);
  });
});

describe("ação de questões com caderno no assunto", () => {
  it("mantém os ids do caderno e ignora as tentativas", () => {
    const candidates = build({
      errors: [cadernoError(41), cadernoError(42)],
      attempts: [attempt("a"), attempt("b"), attempt("c")],
    });
    const accuracy = questionActions(candidates).find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    expect(accuracy?.prepared).toEqual({
      type: "questoes",
      questionErrorIds: [41, 42],
      count: 2,
      route: "/question-session?topicId=7",
    });
  });
});

describe("ciclo com a ação destravada", () => {
  it("a proposta nasce com count 3 e não sobra recusa por falta de ação", async () => {
    const { planMentorCycle } = await import("@shared/mentorCycle");
    const attempts = [
      attempt("a"),
      attempt("b"),
      attempt("c"),
      attempt("d", { correct: true }),
      attempt("e", { correct: true }),
    ];
    const model = buildMentorStudentModel({
      topics,
      disciplines,
      revisions: [],
      errors: [],
      settings,
      facts: [],
      now: NOW,
    });
    const plan = planMentorCycle({
      topics,
      disciplines,
      revisions: [],
      errors: [],
      settings,
      declaredFacts: [],
      attempts,
      model,
      history: [],
      now: NOW,
      hour: 21,
      quietHours: { enabled: true, fromHour: 22, toHour: 7 },
      deliveriesToday: 0,
    });
    const accuracy = plan.candidates.find((candidate) =>
      String(candidate.key).startsWith("limiar.accuracy"),
    );
    expect(accuracy?.prepared?.count).toBe(3);
    expect(plan.verdict.rejected.some((row) => row.reason === "sem_acao")).toBe(
      false,
    );
    expect(plan.verdict.chosen?.candidate.prepared?.count).toBe(3);
  });
});
