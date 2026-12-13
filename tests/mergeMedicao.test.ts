/** @vitest-environment node */
/**
 * Prova do merge da trilha de medição sobre a base do próximo pacote.
 *
 * Escrito antes de resolver os conflitos, com dia fixo. Se um campo for
 * perdido em silêncio na resolução, estes casos caem.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type {
  Discipline,
  QuestionAttempt,
  QuestionError,
  Topic,
  UserSettings,
} from "@shared/types";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { planMentorCycle } from "@shared/mentorCycle";
import * as storage from "../server/jsonStorage";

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
];

const topics: Topic[] = [
  {
    id: 7,
    userId: 1,
    disciplineId: 1,
    name: "Análise Combinatória",
    order: 7,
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
  },
];

const settings = { theme: "dark", mentorDailyCap: 3 } as UserSettings;

function attempt(id: string): QuestionAttempt {
  return {
    id,
    userId: 1,
    questionId: `q-${id}`,
    topicId: 7,
    disciplineId: 1,
    context: "practice",
    answered: true,
    correct: false,
    confidence: null,
    confidencePhase: null,
    createdAt: new Date(NOW - DAY).toISOString(),
  };
}

function cycle(input: {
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
  return planMentorCycle({
    topics,
    disciplines,
    revisions: [],
    errors,
    settings,
    declaredFacts: [],
    attempts,
    model,
    history: [],
    now: NOW,
    hour: 21,
    quietHours: { enabled: false, fromHour: 22, toHour: 7 },
    deliveriesToday: 0,
  });
}

describe("merge da medição: turno com os dois campos", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-merge-medir-"));
    storage.setDataDir(dir);
    storage.resetCache();
  });

  afterEach(() => {
    if (dir && fs.existsSync(dir))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  it("breakerTripped e measurements voltam juntos do turno gravado", async () => {
    await storage.upsertUser({ openId: "aluno-merge", name: "Aluno" });
    const user = (await storage.getUserByOpenId("aluno-merge"))!;
    const measurements = [
      {
        list: "sem_fato" as const,
        signalId: "limiar.accuracy.topic.7d",
        family: "D" as const,
        relation: null,
        subjectKey: "topic:7",
        subjectName: "Análise Combinatória",
        missingField: "overdue_revisions",
        benefit: "Com o campo medido, dá para avisar sobre revisão vencida.",
        day: "2026-12-08",
      },
    ];

    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "merge",
      skipReason: "disjuntor",
      breakerTripped: true,
      measurements,
      delivered: false,
      at: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
    });

    storage.resetCache();
    const turns = await storage.listMentorTurns(user.id);
    expect(turns).toHaveLength(1);
    expect(turns[0].breakerTripped).toBe(true);
    expect(turns[0].measurements?.[0].signalId).toBe(
      "limiar.accuracy.topic.7d",
    );
  });
});

describe("merge da medição: sem_acao respeita a ação de questões", () => {
  it("com tentativas e caderno vazio o sinal de acerto não vira sem_acao", () => {
    const plan = cycle({
      attempts: [attempt("a"), attempt("b"), attempt("c")],
    });
    expect(
      plan.measurements.some(
        (row) =>
          row.list === "sem_acao" &&
          row.signalId === "limiar.accuracy.topic.7d",
      ),
    ).toBe(false);
    expect(
      plan.candidates.some(
        (row) =>
          row.signalId === "limiar.accuracy.topic.7d" &&
          row.prepared?.type === "questoes",
      ),
    ).toBe(true);
  });

  it("sem tentativas e sem caderno o mesmo sinal vira sem_acao", () => {
    const plan = cycle({});
    const row = plan.measurements.find(
      (item) =>
        item.list === "sem_acao" &&
        item.signalId === "limiar.accuracy.topic.7d",
    );
    expect(row).toBeDefined();
    expect(row?.missingField).toBe("acao:questoes");
  });
});
