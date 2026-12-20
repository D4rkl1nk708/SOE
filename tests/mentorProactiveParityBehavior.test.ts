/** @vitest-environment node */
/**
 * Paridade executada: o mesmo fixture entra no servidor (JSON temporário) e no
 * celular (Dexie em memória), e os dois ciclos têm de entregar o mesmo texto,
 * a mesma rota e o mesmo estado. Sem rede e sem banco real.
 */
import "fake-indexeddb/auto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Dexie from "dexie";
import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";
import { addLocalDays, localDayISO } from "@shared/localDay";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

const DB_NAME = "SOE_Local";
const STORES = {
  users: "id, openId",
  disciplines: "id, userId",
  topics: "id, userId, disciplineId, [userId+disciplineId]",
  revisions: "id, userId, topicId, scheduledDate",
  mockExams: "id, userId",
  notes: "id, userId, disciplineId, topicId",
  questionErrors: "id, userId, topicId, disciplineId",
  flashcards: "id, userId, disciplineId, topicId",
  tecSnapshots: "id, userId, importedAt",
  extraCollections: "key",
  counters: "key",
  subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
  conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
  essays: "++id, userId, disciplineId, topicId, status, createdAt",
  learningDocs: "id, userId",
  mentorThread: "id, userId",
  mentorMessage: "id, userId, threadId",
  mentorFact: "id, userId, kind, key",
  mentorAgenda: "id, userId, messageId, at",
  mentorTurn: "id, userId, at",
  aiKeyStat: "id, userId, provider, model",
  mentorOpportunity: "id, userId, key, state, validUntil",
  studentFact: "id, userId, scope, subjectId, window, key",
  mentorFinding: "id, userId, shapeKey, instanceKey, state, relation",
} as const;

let local: typeof import("../client/src/lib/localDb");
let cycle: typeof import("../client/src/lib/mentorProactiveLocal");
let dir = "";
let userId = 0;

const today = localDayISO();
const now = (() => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  return date.getTime();
})();

const fixture = {
  disciplines: ["Raciocínio Lógico", "Português", "Direito Constitucional"],
  topics: [
    { name: "Análise Combinatória", correct: 4, error: 8 },
    { name: "Crase", correct: 5, error: 4 },
    { name: "Controle de Constitucionalidade", correct: 14, error: 6 },
  ],
  settings: {
    mentorDailyCap: 3,
    mentorOpportunityDelivery: true,
    studyStreak: {
      current: 5,
      best: 9,
      lastStudyDate: addLocalDays(today, -3),
    },
    dailyGoalMinutes: 60,
    exams: [
      {
        id: "pf",
        name: "PF Agente",
        date: addLocalDays(today, 5),
        targetScore: 70,
      },
    ],
    activeExamId: "pf",
    studySessionLog: Array.from({ length: 6 }, (_, index) => ({
      date: addLocalDays(today, -(index + 1)),
      hourStart: 21,
      durationMin: 20 + index,
      accuracy: 0.7,
      questions: 10,
      correct: 7,
    })),
  },
};

async function withDb<T>(fn: (db: Dexie) => Promise<T>): Promise<T> {
  const db = new Dexie(DB_NAME);
  db.version(13).stores(STORES);
  await db.open();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

async function seedServer() {
  await storage.upsertUser({
    openId: "aluno-paridade",
    name: "Aluno Paridade",
  });
  userId = (await storage.getUserByOpenId("aluno-paridade"))!.id;
  await storage.updateUserSettings(userId, fixture.settings as any);

  const topicIds: number[] = [];
  for (const [index, name] of fixture.disciplines.entries()) {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name,
      color: "#111111",
      weight: 1,
    });
    const topic = fixture.topics[index];
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: topic.name,
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    topicIds.push(topicId);
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: topic.correct,
      errorCount: topic.error,
    });
    await storage.createRevisions([
      {
        userId,
        topicId,
        revisionNumber: 1,
        scheduledDate: addLocalDays(today, -1),
        type: "revision",
      } as any,
    ]);
  }

  for (let index = 0; index < 7; index += 1) {
    await storage.saveQuestionError({
      userId,
      topicId: topicIds[1],
      disciplineId: 2,
      statement: `Questão de crase ${index + 1}`,
      alternatives: [
        { letter: "A", text: "a" },
        { letter: "B", text: "à" },
      ],
      correctAnswer: "B",
      cause: "conceito",
    } as any);
  }
}

async function seedLocal() {
  const iso = new Date(now).toISOString();
  await withDb(async (db) => {
    await db.table("users").put({
      id: 1,
      openId: "aluno-paridade",
      name: "Aluno Paridade",
      email: null,
      settings: fixture.settings,
      createdAt: iso,
      updatedAt: iso,
    });
    for (const [index, name] of fixture.disciplines.entries()) {
      const id = index + 1;
      await db.table("disciplines").put({
        id,
        userId: 1,
        name,
        color: "#111111",
        weight: 1,
        order: id,
        studyTimeSeconds: 0,
        createdAt: iso,
        updatedAt: iso,
      });
      const topic = fixture.topics[index];
      await db.table("topics").put({
        id,
        userId: 1,
        disciplineId: id,
        name: topic.name,
        order: id,
        studyDate: addLocalDays(today, -10),
        notes: null,
        studyTimeSeconds: 0,
        performance: {
          questionsResolved: topic.correct + topic.error,
          accuracy: Math.round(
            (topic.correct / (topic.correct + topic.error)) * 100,
          ),
          correctCount: topic.correct,
          errorCount: topic.error,
          history: [],
        },
        createdAt: iso,
        updatedAt: iso,
      });
      await db.table("revisions").put({
        id: 100 + id,
        userId: 1,
        topicId: id,
        scheduledDate: addLocalDays(today, -1),
        type: "revision",
        revisionNumber: 1,
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: `${today}T08:00:00.000Z`,
        updatedAt: `${today}T08:00:00.000Z`,
      });
    }
    for (let index = 0; index < 7; index += 1) {
      await db.table("questionErrors").put({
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
        cause: "conceito",
        createdAt: new Date(now - index * 60_000).toISOString(),
      });
    }
    await db.table("counters").bulkPut([
      { key: "disciplines", value: 3 },
      { key: "topics", value: 3 },
      { key: "revisions", value: 103 },
      { key: "questionErrors", value: 507 },
      { key: "mentorOpportunity", value: 0 },
    ]);
  });
}

async function resetLocal() {
  await withDb(async (db) => {
    await Promise.all(
      Object.keys(STORES).map((table) => db.table(table).clear()),
    );
  });
}

async function serverCard() {
  const thread = await storage.getOrCreateMentorThread(userId);
  const messages = await storage.listMentorMessages(userId, thread.id, 200);
  return messages.find((message) => message.kind === "oportunidade");
}

async function localCard() {
  const messages = await local.localMentorMessagesForUser({ limit: 200 });
  return messages.find((message) => message.kind === "oportunidade");
}

beforeAll(async () => {
  await Dexie.delete(DB_NAME);
  local = await import("../client/src/lib/localDb");
  cycle = await import("../client/src/lib/mentorProactiveLocal");
});

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-paridade-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await seedServer();
  await resetLocal();
  await seedLocal();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  await Dexie.delete(DB_NAME);
});

describe("paridade executada do card", () => {
  it("servidor e celular entregam o mesmo texto, rota e estado", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const serverResult = await caller.mentor.proactiveCycle({ now });
    const localResult = await cycle.runMentorProactiveLocalCycle({ now });

    const serverMessage = await serverCard();
    const localMessage = await localCard();
    // 6.10.25: todos os grupos com fato; paridade é entregarem o mesmo.
    expect(serverResult.delivered).toBeGreaterThanOrEqual(1);
    expect(localResult.delivered).toBe(serverResult.delivered);
    expect(serverMessage).toBeTruthy();
    expect(localMessage).toBeTruthy();

    expect(localMessage!.content).toBe(serverMessage!.content);
    expect(localMessage!.opportunity?.route).toBe(
      serverMessage!.opportunity?.route,
    );
    expect(localMessage!.opportunity?.state).toBe(
      serverMessage!.opportunity?.state,
    );
    expect(localMessage!.opportunity?.label).toBe(
      serverMessage!.opportunity?.label,
    );
    expect(localResult.deliveredKeys).toEqual(serverResult.deliveredKeys);

    const project = (rows: any[]) =>
      rows
        .map((row) => ({
          key: row.key,
          scope: row.scope,
          subjectId: row.subjectId,
          attribute: row.attribute,
          window: row.window,
          value: row.value,
          samples: row.samples,
          confidence: row.confidence,
          source: row.source,
        }))
        .sort((a, b) => a.key.localeCompare(b.key));
    const serverFacts = project(await storage.listStudentFacts(userId));
    const localFacts = project(await local.localStudentFactList());
    expect(serverFacts.length).toBeGreaterThan(20);
    expect(localFacts).toEqual(serverFacts);

    // Apagar o cache e deixar o ciclo reconstruir tem de devolver as mesmas
    // linhas: studentFacts não é fonte de verdade.
    const removed = await storage.deleteStudentFacts(userId);
    expect(removed).toBe(serverFacts.length);
    await caller.mentor.proactiveCycle({ now });
    const rebuilt = project(await storage.listStudentFacts(userId));
    expect(rebuilt).toEqual(serverFacts);
  });
});
