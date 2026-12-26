/** @vitest-environment node */
/**
 * Espelho do celular (Dexie) da F1: sem thread nova, poda 30/500, contratos
 * do localLink e teto de push consumido no ciclo.
 */
import "fake-indexeddb/auto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import Dexie from "dexie";
import { createTRPCClient } from "@trpc/client";
import type { AppRouter } from "../server/routers";
import { addLocalDays, localDayISO } from "@shared/localDay";
import { mentorPauseEnd } from "@shared/mentorPolicy";
import type { UserSettings } from "@shared/types";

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
let link: typeof import("../client/src/lib/localLink");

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

const today = localDayISO();

function settings(extra: Partial<UserSettings> = {}): UserSettings {
  return {
    theme: "dark",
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
    mentorDailyCap: 2,
    studySessionLog: Array.from({ length: 6 }, (_, index) => ({
      date: addLocalDays(today, -(index + 1)),
      hourStart: 21,
      durationMin: 20 + index,
      accuracy: 0.7,
      questions: 10,
      correct: 7,
    })),
    ...extra,
  };
}

async function seedUser(db: Dexie, extra: Partial<UserSettings> = {}) {
  await db.table("users").put({
    id: 1,
    openId: "aluno-local",
    name: "Aluno Local",
    email: null,
    settings: settings(extra),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

async function seedMaterial(db: Dexie) {
  const iso = new Date().toISOString();
  for (const [index, name] of [
    "Raciocínio Lógico",
    "Português",
    "Direito Constitucional",
  ].entries()) {
    await db.table("disciplines").put({
      id: index + 1,
      userId: 1,
      name,
      color: "#111111",
      weight: 1,
      createdAt: iso,
      updatedAt: iso,
    });
  }
  const accuracies = [32, 55, 60];
  for (let index = 0; index < 3; index += 1) {
    const topicId = index + 1;
    await db.table("topics").put({
      id: topicId,
      userId: 1,
      disciplineId: topicId,
      name: index === 1 ? "Crase" : `Tópico ${topicId}`,
      order: topicId,
      studyDate: addLocalDays(today, -10),
      notes: null,
      studyTimeSeconds: 0,
      performance: {
        questionsResolved: 12,
        accuracy: accuracies[index],
        correctCount: 4,
        errorCount: 8,
        history: [
          {
            date: addLocalDays(today, -10),
            accuracy: accuracies[index],
            questionsResolved: 12,
          },
        ],
      },
      createdAt: iso,
      updatedAt: iso,
    });
    const rows = [
      {
        id: 100 + topicId,
        scheduledDate: addLocalDays(today, -3),
        revisionNumber: 1,
      },
      {
        id: 200 + topicId,
        scheduledDate: today,
        revisionNumber: 2,
      },
    ];
    for (const row of rows) {
      await db.table("revisions").put({
        ...row,
        userId: 1,
        topicId,
        type: "revision",
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: `${row.scheduledDate}T08:00:00.000Z`,
        updatedAt: `${row.scheduledDate}T08:00:00.000Z`,
      });
    }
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
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    });
  }
  await db.table("counters").bulkPut([
    { key: "disciplines", value: 3 },
    { key: "topics", value: 3 },
    { key: "revisions", value: 203 },
    { key: "questionErrors", value: 507 },
    { key: "mentorOpportunity", value: 0 },
  ]);
}

async function reset() {
  await withDb(async (db) => {
    await Promise.all(
      Object.keys(STORES).map((table) => db.table(table).clear()),
    );
  });
}

function noon(): number {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

async function count(table: string): Promise<number> {
  return withDb((db) => db.table(table).count());
}

beforeAll(async () => {
  await Dexie.delete(DB_NAME);
  local = await import("../client/src/lib/localDb");
  cycle = await import("../client/src/lib/mentorProactiveLocal");
  link = await import("../client/src/lib/localLink");
});

beforeEach(async () => {
  await reset();
});

afterAll(async () => {
  await Dexie.delete(DB_NAME);
});

describe("ciclo local: escrita zero e thread", () => {
  it("banco sem thread continua sem thread, com e sem item preparado", async () => {
    await withDb((db) => seedUser(db, { mentorOpportunityDelivery: false }));
    const empty = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(empty.prepared).toBe(0);
    expect(await count("mentorThread")).toBe(0);
    expect(await count("mentorMessage")).toBe(0);

    await withDb(seedMaterial);
    const withItems = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(withItems.prepared).toBeGreaterThanOrEqual(3);
    expect(await count("mentorThread")).toBe(0);
    expect(await count("mentorMessage")).toBe(0);
    expect(await count("mentorAgenda")).toBe(0);
    // P0 audita o silêncio sem mensagem e sem thread. 6.10.25: um turno
    // por grupo decidido (2 grupos no segundo ciclo).
    expect(await count("mentorTurn")).toBe(4);
  });
});

describe("poda local", () => {
  it("poda turnos mais velhos que 14 dias e mantém a borda exata", async () => {
    const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
    const day = 86_400_000;
    await withDb(async (db) => {
      await db.table("mentorTurn").bulkPut(
        [
          ["antigo", now - 15 * day],
          ["borda-14", now - 14 * day],
          ["borda-14-menos-1ms", now - 14 * day - 1],
          ["recente", now - 13 * day],
          ["hoje", now],
        ].map(([contextHash, at], index) => ({
          id: index + 1,
          userId: 1,
          kind: "proactive",
          at: new Date(Number(at)).toISOString(),
          contextHash,
          skipReason: "sem_oportunidade",
          breakerTripped: false,
          measurements: null,
          delivered: false,
          messageId: null,
        })),
      );
    });

    expect(await local.localMentorTurnPrune(now)).toBe(2);
    const rows = await withDb((db) => db.table("mentorTurn").toArray());
    expect(rows.map((row) => row.contextHash).sort()).toEqual([
      "borda-14",
      "hoje",
      "recente",
    ]);
  });

  it("aplica 30 dias e corta em 500 lendo todas as linhas", async () => {
    await withDb(seedUser);
    await withDb(async (db) => {
      const now = Date.now();
      const rows = [];
      // Ordem natural: id cresce junto com createdAt, como no banco real.
      // ids 1-5 têm 40 dias; ids 6-510 são recentes, o 510 é o mais novo.
      for (let id = 1; id <= 510; id += 1) {
        const old = id <= 5;
        rows.push({
          id,
          userId: 1,
          key: `k-${id - 1}`,
          kind: "revisao_vencendo",
          state: "prepared",
          createdAt: new Date(
            old
              ? now - 40 * 86_400_000 - (5 - id) * 1_000
              : now - (510 - id) * 1_000,
          ).toISOString(),
          validUntil: new Date(now + 86_400_000).toISOString(),
          urgency: 0.5,
          evidence: [
            { field: "a", label: "A", value: "1" },
            { field: "b", label: "B", value: "2" },
          ],
          prepared: {
            type: "revisao",
            revisionIds: [1],
            count: 1,
            route: "/revisions",
          },
        });
      }
      await db.table("mentorOpportunity").bulkPut(rows);
    });

    const removed = await local.localMentorOpportunityPrune(Date.now());
    const rows = await withDb((db) => db.table("mentorOpportunity").toArray());
    expect(removed).toBe(10);
    expect(rows).toHaveLength(500);
    const ids = new Set(rows.map((row: { id: number }) => row.id));
    // As 500 mais novas: 510 até 11. A borda das mais novas fica dentro.
    expect(ids.has(510)).toBe(true);
    expect(ids.has(506)).toBe(true);
    expect(ids.has(505)).toBe(true);
    expect(ids.has(11)).toBe(true);
    // O corte cai nas 5 recentes mais velhas (6 a 10) e nas 5 de 40 dias (1 a 5).
    for (let id = 1; id <= 10; id += 1) expect(ids.has(id)).toBe(false);
  });
});

describe("janela de erros", () => {
  it("inclui também os cinco erros mais antigos para a decisão local", async () => {
    await withDb(seedUser);
    await withDb(async (db) => {
      const now = Date.now();
      const rows = Array.from({ length: 205 }, (_, index) => ({
        id: index + 1,
        userId: 1,
        topicId: 1,
        disciplineId: 1,
        statement: `Questão ${index + 1}`,
        alternatives: [],
        createdAt: new Date(now - (205 - index) * 1_000).toISOString(),
      }));
      await db.table("questionErrors").bulkPut(rows);
    });
    const inputs = await local.localMentorProactiveInputs();
    expect(inputs.errors).toHaveLength(205);
    const ids = new Set(inputs.errors.map((row) => row.id));
    expect(ids.has(205)).toBe(true);
    expect(ids.has(1)).toBe(true);
  });
});

describe("sem ritmo/disjuntor no ciclo local", () => {
  it("com muitos candidatos, entrega todos os grupos com fato", async () => {
    // 6.10.25: 1 campeão/ciclo e ritmo/disjuntor eram freio disfarçado.
    await withDb(seedUser);
    await withDb(seedMaterial);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(2);
    expect(result.prepared).toBeGreaterThanOrEqual(4);
    expect(
      result.skipped.some((row) =>
        ["disjuntor", "sem_persistencia"].includes(row.reason),
      ),
    ).toBe(false);
    expect(await count("mentorMessage")).toBe(2);
    const rows = await withDb((db) => db.table("mentorOpportunity").toArray());
    expect(rows).toHaveLength(2);
    expect(rows[0].decision?.action).toBe("send");
    expect(rows[0].pushDecision).toBeNull();
  });
});

describe("card local (F2)", () => {
  it("entrega os grupos sem duplicar o mesmo texto no ciclo seguinte", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    const first = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(first.delivered).toBe(2);
    expect(await count("mentorMessage")).toBe(2);
    const message = await withDb((db) => db.table("mentorMessage").toArray());
    expect(message[0].kind).toBe("oportunidade");
    expect(message[0].opportunity).toMatchObject({
      id: expect.any(Number),
      state: "offered",
      label: expect.any(String),
      route: expect.any(String),
    });
    expect(message[0].citations.length).toBeGreaterThanOrEqual(2);

    const second = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    // Mesmo texto já oferecido não duplica; nada cala por repetição de
    // assunto quando o fato muda.
    expect(second.delivered).toBe(0);
    expect(await count("mentorMessage")).toBe(2);
  });

  it("interruptor gravado no settings local desliga e religa o card", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    await local.localUpdateSettings({ mentorOpportunityDelivery: false });

    const off = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(off.delivered).toBe(0);
    expect(await count("mentorMessage")).toBe(0);
    expect(off.decided).toBeGreaterThan(0);
    const rows = await withDb((db) => db.table("mentorOpportunity").toArray());
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.every(
        (row: { text?: string; messageId?: number }) =>
          row.text == null && row.messageId == null,
      ),
    ).toBe(true);

    await local.localUpdateSettings({ mentorOpportunityDelivery: true });
    const on = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(on.delivered).toBe(2);
    expect(await count("mentorMessage")).toBe(2);
  });

  it("flag desligada mantém o mudo e não cria thread", async () => {
    await withDb((db) => seedUser(db, { mentorOpportunityDelivery: false }));
    await withDb(seedMaterial);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(0);
    expect(await count("mentorMessage")).toBe(0);
    expect(await count("mentorThread")).toBe(0);
    const rows = await withDb((db) => db.table("mentorOpportunity").toArray());
    expect(rows.every((row: { text?: string }) => row.text == null)).toBe(true);
  });

  it("reagir pelo localLink grava o estado no item e na mensagem", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    await cycle.runMentorProactiveLocalCycle({ now: noon() });
    const rows = await withDb((db) => db.table("mentorOpportunity").toArray());
    const offered = rows.find(
      (row: { state: string }) => row.state === "offered",
    );
    const client = createTRPCClient<AppRouter>({
      links: [link.createLocalLink()],
    });
    const result = await client.mentor.reactOpportunity.mutate({
      opportunityId: offered.id,
      reaction: "accepted",
    });
    expect(result.updated).toBe(true);
    expect(result.opportunity?.state).toBe("accepted");
    const message = await withDb((db) => db.table("mentorMessage").toArray());
    expect(message[0].opportunity.state).toBe("accepted");
  });

  it("revalida o recorte e associa conclusões reais à ação no Dexie", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    await cycle.runMentorProactiveLocalCycle({ now: Date.now() });
    const client = createTRPCClient<AppRouter>({
      links: [link.createLocalLink()],
    });
    const before = await client.mentor.decisionList.query({ limit: 50 });
    const row = before.items.find(
      (item) => item.state === "offered" && item.prepared.type === "revisao",
    )!;
    expect(row).toBeDefined();
    if (!("revisionIds" in row.prepared))
      throw new Error("Sugestão sem revisões");
    const first = await client.mentor.reactOpportunity.mutate({
      opportunityId: row.id,
      reaction: "accepted",
    });
    expect(first.opportunity?.prepared.route).toContain("revisoes=");
    for (const id of row.prepared.revisionIds)
      await client.revision.markCompleted.mutate({ id, completed: true });
    await cycle.runMentorProactiveLocalCycle({ now: Date.now() + 1000 });
    const after = await client.mentor.decisionList.query({ limit: 50 });
    expect(
      after.items.find((item) => item.id === row.id)?.progress?.completedCount,
    ).toBe(row.prepared.revisionIds.length);
  });

  it("zero rede no ciclo local: fetch armadilhado não é chamado", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    const trap = vi.fn(() => {
      throw new Error("rede proibida na F2");
    });
    vi.stubGlobal("fetch", trap);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(2);
    expect(trap).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("contrato servidor e celular", () => {
  it("decisionList e clearOpportunities têm a mesma forma nos dois caminhos", async () => {
    await withDb(seedUser);
    await local.localMentorOpportunityUpsert({
      key: "contrato|1|2026-12-08",
      kind: "revisao_vencendo",
      state: "prepared",
      createdAt: new Date().toISOString(),
      validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      urgency: 0.5,
      evidence: [
        { field: "a", label: "A", value: "1" },
        { field: "b", label: "B", value: "2" },
      ],
      prepared: {
        type: "revisao",
        revisionIds: [1],
        count: 1,
        route: "/revisions",
      },
    });

    const storage = await import("../server/jsonStorage");
    const fs = await import("fs");
    const os = await import("os");
    const path = await import("path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-contract-"));
    storage.setDataDir(dir);
    storage.resetCache();
    await storage.upsertUser({ openId: "contrato", name: "Contrato" });
    const serverUser = (await storage.getUserByOpenId("contrato"))!;
    await storage.upsertMentorOpportunity(serverUser.id, {
      key: "contrato|1|2026-12-08",
      kind: "revisao_vencendo",
      state: "prepared",
      createdAt: new Date().toISOString(),
      validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      urgency: 0.5,
      evidence: [
        { field: "a", label: "A", value: "1" },
        { field: "b", label: "B", value: "2" },
      ],
      prepared: {
        type: "revisao",
        revisionIds: [1],
        count: 1,
        route: "/revisions",
      },
    });
    const { appRouter } = await import("../server/routers");
    const server = appRouter.createCaller({
      user: { id: serverUser.id },
    } as never);
    const client = createTRPCClient<AppRouter>({
      links: [link.createLocalLink()],
    });

    const serverList = await server.mentor.decisionList({ limit: 10 });
    const localList = await client.mentor.decisionList.query({ limit: 10 });
    expect(Object.keys(localList).sort()).toEqual(
      Object.keys(serverList).sort(),
    );
    expect(Array.isArray(localList.items)).toBe(true);
    expect(typeof localList.total).toBe("number");
    expect(localList.total).toBe(localList.items.length);

    const serverClear = await server.mentor.clearOpportunities();
    const localClear = await client.mentor.clearOpportunities.mutate();
    expect(Object.keys(localClear).sort()).toEqual(
      Object.keys(serverClear).sort(),
    );
    expect(typeof localClear.removed).toBe("number");
    expect(localClear.removed).toBe(1);
    expect(serverClear.removed).toBe(1);
    await fs.promises.rm(dir, { recursive: true, force: true });
  });
});

describe("Fase 0 no espelho do celular", () => {
  it("pausa do dono cala o ciclo local com o motivo pausado_ate", async () => {
    const until = mentorPauseEnd(Date.now(), 7);
    await withDb((db) => seedUser(db, { mentorPausedUntil: until }));
    await withDb(seedMaterial);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(0);
    expect(result.prepared).toBe(0);
    expect(result.skipped).toContainEqual({
      key: "pausado_ate",
      reason: "pausado_ate",
    });
    expect(await count("mentorMessage")).toBe(0);
    expect(await count("mentorAgenda")).toBe(0);
    const turns = await withDb((db) => db.table("mentorTurn").toArray());
    expect(turns.at(-1)?.skipReason).toBe("pausado_ate");
  });

  it("o breakdown local reproduz o score do veredito, igual ao servidor", async () => {
    await withDb(seedUser);
    await withDb(seedMaterial);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(2);
    const rows: any[] = await withDb((db) =>
      db.table("mentorOpportunity").toArray(),
    );
    const decision = rows[0].decision;
    const b = decision.breakdown;
    expect(typeof b.materiality).toBe("number");
    expect(typeof b.reasonWeight).toBe("number");
    expect(b.confidence).toBeUndefined();
    const recomputed =
      Math.round(
        Math.max(
          0,
          Math.min(
            1,
            0.45 * b.reasonWeight +
              0.25 * b.materiality +
              0.2 * b.urgency +
              0.1 * b.novelty -
              b.penalty,
          ),
        ) * 1000,
      ) / 1000;
    expect(recomputed).toBe(decision.score);
    expect(b.value).toBe(b.materiality);
    expect(b.timing).toBe(b.reasonWeight);
  });

  it("sem pausa, o ciclo local volta a entregar", async () => {
    await withDb((db) =>
      seedUser(db, {
        mentorPausedUntil: new Date(noon() - 86_400_000).toISOString(),
      }),
    );
    await withDb(seedMaterial);
    const result = await cycle.runMentorProactiveLocalCycle({ now: noon() });
    expect(result.delivered).toBe(2);
  });
});

describe("acompanhamento de atividades no Android", () => {
  it("abre e acompanha um cartão e a próxima atividade sem servidor", async () => {
    await withDb((db) => seedUser(db, { mentorDailyCap: 0 }));
    const api = createTRPCClient<AppRouter>({
      links: [link.createLocalLink()],
    });
    const card = await api.flashcard.create.mutate({
      disciplineId: 1,
      front: "Frente sintética",
      back: "Resposta sintética",
    });
    const essay = await api.essay.save.mutate({
      disciplineId: 1,
      title: "Rascunho de teste",
      banca: "FCC",
    });
    await cycle.runMentorProactiveLocalCycle();
    const mission = (await api.mentor.currentMission.query())!;
    expect(mission.title).toBe("Flashcard para revisar");
    const accepted = await api.mentor.reactOpportunity.mutate({
      opportunityId: mission.id,
      reaction: "accepted",
    });
    expect(accepted.opportunity?.prepared.route).toBe(
      `/flashcards?cartao=${card.id}`,
    );
    await api.flashcard.review.mutate({ id: card.id, quality: 4 });
    await cycle.runMentorProactiveLocalCycle();
    expect(
      (
        await api.mentor.messageForNotice.query({
          id: String(mission.messageId),
        })
      )?.opportunity?.progress?.completedCount,
    ).toBe(1);
    const next = (await api.mentor.currentMission.query())!;
    expect(next.title).toBe("Retomar redação");
    await api.mentor.reactOpportunity.mutate({
      opportunityId: next.id,
      reaction: "accepted",
    });
    await api.essay.update.mutate({
      id: essay.id,
      transcription: "Texto fictício entregue no Android.",
      status: "pending",
    });
    await cycle.runMentorProactiveLocalCycle();
    expect(
      (await api.mentor.messageForNotice.query({ id: String(next.messageId) }))
        ?.opportunity?.progress?.completedCount,
    ).toBe(1);
  });
});

it("associa recuperação de seção e sessão guiada ao histórico offline", async () => {
  await withDb(async (db) => {
    await seedUser(db, { mentorDailyCap: 0, studySessionLog: [] });
    await db
      .table("topics")
      .put({
        id: 9,
        userId: 1,
        disciplineId: 1,
        name: "Pontuação",
        studyDate: today,
        order: 1,
        notes: null,
      });
    await db.table("learningDocs").put({
      id: "pdf-local",
      userId: 1,
      title: "Apostila fictícia",
      pages: 1,
      sections: 1,
      createdAt: new Date().toISOString(),
      sectionsData: [
        { title: "Seção de teste", text: "Texto sintético", page: 1 },
      ],
    });
  });
  const api = createTRPCClient<AppRouter>({ links: [link.createLocalLink()] });
  await cycle.runMentorProactiveLocalCycle();
  const reading = (await api.mentor.currentMission.query())!;
  expect(reading.title).toBe("Continuar leitura");
  await api.mentor.reactOpportunity.mutate({
    opportunityId: reading.id,
    reaction: "accepted",
  });
  await api.learning.saveSectionRecall.mutate({
    docId: "pdf-local",
    sectionIndex: 0,
    question: "O que lembrou?",
    selfRated: "acertei",
  });
  const now = Date.now();
  await api.study.recordSession.mutate({
    topicId: 9,
    startedAt: new Date(now - 90_000).toISOString(),
    endedAt: new Date(now).toISOString(),
    minutes: 2,
    accuracy: 40,
    questions: 5,
    correct: 2,
    blockId: "atividade anterior",
  });
  await cycle.runMentorProactiveLocalCycle();
  const guided = (await api.mentor.currentMission.query())!;
  const chosen = await api.mentor.reactOpportunity.mutate({
    opportunityId: guided.id,
    reaction: "accepted",
  });
  const blockId = new URLSearchParams(
    chosen.opportunity!.prepared.route.split("?")[1],
  ).get("blocoMentor")!;
  const stamp = new Date().toISOString();
  await api.study.recordSession.mutate({
    topicId: 9,
    startedAt: stamp,
    endedAt: stamp,
    minutes: 1,
    accuracy: 80,
    questions: 5,
    correct: 4,
    blockId,
  });
  await cycle.runMentorProactiveLocalCycle();
  for (const entry of [reading, guided]) {
    const message = await api.mentor.messageForNotice.query({
      id: String(entry.messageId),
    });
    expect(message?.opportunity?.progress?.completedCount).toBe(1);
  }
});
