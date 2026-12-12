/** @vitest-environment node */
/**
 * Regressão da subida Dexie v11 -> v12 (motor F1).
 *
 * Abre um banco na versão 11 com dado do aluno, deixa o app migrar e confere
 * campo por campo que nada se perdeu; a tabela nova nasce vazia, sem backfill,
 * e aceita escrita depois.
 */
import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Dexie from "dexie";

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

const V11_STORES = {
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
} as const;

const V12_STORES = {
  ...V11_STORES,
  mentorOpportunity: "id, userId, key, state, validUntil",
} as const;

const V13_STORES = {
  ...V12_STORES,
  studentFact: "id, userId, scope, subjectId, window, key",
  mentorFinding: "id, userId, shapeKey, instanceKey, state, relation",
} as const;

const iso = "2026-12-01T10:00:00.000Z";
const seed: Record<string, Array<Record<string, unknown>>> = {
  users: [
    {
      id: 1,
      openId: "aluno-v11",
      name: "Aluno V11",
      email: "aluno@v11.local",
      loginMethod: "local",
      role: "admin",
      settings: {
        theme: "dark",
        uiMode: "focused",
        studyStreak: { current: 7, best: 12, lastStudyDate: "2026-11-30" },
        dailyGoalMinutes: 60,
        exams: [{ id: "pf", name: "PF", date: "2026-12-13" }],
        mentorDailyCap: 2,
      },
      createdAt: iso,
      updatedAt: iso,
      lastSignedIn: iso,
    },
  ],
  disciplines: [
    {
      id: 1,
      userId: 1,
      name: "Português",
      color: "#f00",
      weight: 1,
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 2,
      userId: 1,
      name: "Raciocínio Lógico",
      color: "#0f0",
      weight: 1,
      createdAt: iso,
      updatedAt: iso,
    },
  ],
  topics: [
    {
      id: 1,
      userId: 1,
      disciplineId: 1,
      name: "Crase",
      order: 1,
      studyDate: "2026-11-01",
      notes: "revisar",
      studyTimeSeconds: 300,
      performance: {
        questionsResolved: 9,
        accuracy: 55,
        correctCount: 5,
        errorCount: 4,
        history: [],
      },
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 2,
      userId: 1,
      disciplineId: 2,
      name: "Análise Combinatória",
      order: 1,
      studyDate: "2026-11-02",
      notes: null,
      studyTimeSeconds: 120,
      performance: {
        questionsResolved: 12,
        accuracy: 32,
        correctCount: 4,
        errorCount: 8,
        history: [],
      },
      createdAt: iso,
      updatedAt: iso,
    },
  ],
  revisions: [
    {
      id: 1,
      userId: 1,
      topicId: 1,
      scheduledDate: "2026-11-20",
      type: "revision",
      revisionNumber: 1,
      completed: true,
      ignored: false,
      completedAt: iso,
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 2,
      userId: 1,
      topicId: 1,
      scheduledDate: "2026-12-08",
      type: "revision",
      revisionNumber: 2,
      completed: false,
      ignored: false,
      completedAt: null,
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 3,
      userId: 1,
      topicId: 2,
      scheduledDate: "2026-12-08",
      type: "revision",
      revisionNumber: 1,
      completed: false,
      ignored: false,
      completedAt: null,
      createdAt: iso,
      updatedAt: iso,
    },
  ],
  questionErrors: [
    {
      id: 1,
      userId: 1,
      topicId: 1,
      disciplineId: 1,
      statement: "Questão de crase",
      alternatives: [],
      correctAnswer: "B",
      cause: "conceito",
      createdAt: iso,
    },
    {
      id: 2,
      userId: 1,
      topicId: 2,
      disciplineId: 2,
      statement: "Questão de combinatória",
      alternatives: [],
      correctAnswer: "A",
      cause: "leitura",
      createdAt: iso,
    },
  ],
  mentorThread: [
    {
      id: 1,
      userId: 1,
      title: "Mentor",
      createdAt: iso,
      updatedAt: iso,
      source: "main",
    },
  ],
  mentorMessage: [
    {
      id: 1,
      userId: 1,
      threadId: 1,
      role: "assistant",
      content: "Recado antigo",
      createdAt: iso,
    },
    {
      id: 2,
      userId: 1,
      threadId: 1,
      role: "user",
      content: "Resposta antiga",
      createdAt: iso,
    },
  ],
  mentorFact: [
    {
      id: 1,
      userId: 1,
      kind: "goal",
      key: "objetivo",
      value: "PF",
      confidence: 0.9,
      firstSeen: iso,
      lastSeen: iso,
      source: "chat",
    },
  ],
  mentorAgenda: [
    {
      id: 1,
      userId: 1,
      messageId: 1,
      at: "2026-12-02T11:00:00.000Z",
      delivered: true,
    },
  ],
  mentorTurn: [
    {
      id: 1,
      userId: 1,
      at: "2026-12-02T11:00:00.000Z",
      delivered: true,
      kind: "proactive",
    },
  ],
  aiKeyStat: [
    {
      id: 1,
      userId: 1,
      provider: "gemini",
      model: "flash",
      fingerprint: "abc123",
      calls: 4,
    },
  ],
  counters: [
    { key: "users", value: 1 },
    { key: "disciplines", value: 2 },
    { key: "topics", value: 2 },
    { key: "revisions", value: 3 },
    { key: "questionErrors", value: 2 },
    { key: "mentorThread", value: 1 },
    { key: "mentorMessage", value: 2 },
  ],
};

type LocalDbModule = typeof import("../client/src/lib/localDb");
let local: LocalDbModule;

async function openStore(version: number, stores: Record<string, string>) {
  const db = new Dexie(DB_NAME);
  db.version(version).stores(stores);
  await db.open();
  return db;
}

beforeAll(async () => {
  await Dexie.delete(DB_NAME);
  const legacy = await openStore(11, V11_STORES);
  expect(legacy.verno).toBe(11);
  for (const [table, rows] of Object.entries(seed)) {
    await legacy.table(table).bulkPut(rows);
  }
  legacy.close();
  local = await import("../client/src/lib/localDb");
});

afterAll(async () => {
  await Dexie.delete(DB_NAME);
});

describe("Dexie v11 -> v13", () => {
  it("preserva o dado campo por campo e cria a tabela nova vazia", async () => {
    const user = await local.localAuthMe();
    expect(user?.name).toBe("Aluno V11");
    expect(user?.settings?.theme).toBe("dark");
    expect(user?.settings?.studyStreak).toEqual({
      current: 7,
      best: 12,
      lastStudyDate: "2026-11-30",
    });
    expect(user?.settings?.exams).toEqual([
      { id: "pf", name: "PF", date: "2026-12-13" },
    ]);
    expect(user?.settings?.mentorDailyCap).toBe(2);

    const migrated = await openStore(13, V13_STORES);
    expect(migrated.verno).toBe(13);
    const byIdOrKey = (a: any, b: any) =>
      a.id !== undefined
        ? Number(a.id) - Number(b.id)
        : String(a.key).localeCompare(String(b.key));
    for (const [table, rows] of Object.entries(seed)) {
      const stored = (await migrated.table(table).toArray()).sort(byIdOrKey);
      expect(stored, table).toEqual([...rows].sort(byIdOrKey));
    }

    expect(await migrated.table("mentorOpportunity").count()).toBe(0);
    expect(await migrated.table("studentFact").count()).toBe(0);
    expect(await migrated.table("mentorFinding").count()).toBe(0);
    expect(await local.localMentorOpportunityList()).toEqual([]);
    expect(await local.localStudentFactList()).toEqual([]);
    expect((await local.localMentorMessagesForUser()).map((m) => m.id)).toEqual(
      [1, 2],
    );
    migrated.close();
  });

  it("a tabela nova aceita escrita depois da subida", async () => {
    const migrated = await openStore(13, V13_STORES);
    await migrated.table("mentorOpportunity").put({
      id: 1,
      userId: 1,
      key: "revisao_vencendo|1|2026-12-08",
      kind: "revisao_vencendo",
      state: "prepared",
      createdAt: iso,
      validUntil: "2026-12-09T00:00:00.000Z",
      urgency: 0.5,
      evidence: [],
      prepared: {
        type: "revisao",
        revisionIds: [2],
        count: 1,
        route: "/revisions",
      },
    });
    expect(await migrated.table("mentorOpportunity").count()).toBe(1);
    migrated.close();
  });

  it("v12 -> v13 preserva o dado e cria studentFact vazia", async () => {
    const name = "SOE_Local_v12";
    await Dexie.delete(name);
    const legacy = new Dexie(name);
    legacy.version(12).stores(V12_STORES);
    await legacy.open();
    await legacy.table("users").put(seed.users[0]);
    await legacy.table("mentorMessage").bulkPut(seed.mentorMessage);
    legacy.close();

    const migrated = new Dexie(name);
    migrated.version(13).stores(V13_STORES);
    await migrated.open();
    expect(migrated.verno).toBe(13);
    expect((await migrated.table("users").get(1))?.name).toBe("Aluno V11");
    expect(await migrated.table("mentorMessage").count()).toBe(2);
    expect(await migrated.table("studentFact").count()).toBe(0);
    expect(await migrated.table("mentorFinding").count()).toBe(0);
    migrated.close();
    await Dexie.delete(name);
  });

  it("recálculo funciona na base migrada, sem backfill", async () => {
    const cycle = await import("../client/src/lib/mentorProactiveLocal");
    await cycle.runMentorProactiveLocalCycle({
      now: Date.parse("2026-12-08T12:00:00.000Z"),
    });
    const facts = await local.localStudentFactList();
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.some((fact) => fact.attribute === "accuracy")).toBe(true);
  });
});
