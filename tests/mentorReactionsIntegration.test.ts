/** @vitest-environment node */
/**
 * Reações de emoji do Mentor nos dois caminhos reais: servidor
 * (jsonStorage + tRPC) e celular (Dexie + localLink), com a IA mockada.
 * Prova: messageReact grava/remove sem disparar resposta, [REACT] do
 * Mentor vira reactions.mentor na fala do aluno e some do texto visível,
 * e a reação do aluno entra no prompt pelo histórico.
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
import { createTRPCClient } from "@trpc/client";
import type { AppRouter } from "../server/routers";

const { captured, aiState, callAiProviderMock } = vi.hoisted(() => {
  const captured: string[] = [];
  const aiState = { reply: "Resposta do mentor." };
  const callAiProviderMock = vi.fn(
    async (_provider: string, _key: string, prompt: string) => {
      captured.push(prompt);
      return aiState.reply;
    },
  );
  return { captured, aiState, callAiProviderMock };
});
vi.mock("../server/aiProviders", () => ({
  callAiProvider: callAiProviderMock,
}));
vi.mock("../client/src/lib/aiHelpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../client/src/lib/aiHelpers")>();
  return {
    ...actual,
    callAiProvider: (...args: any[]) =>
      (callAiProviderMock as any).apply(null, args),
  };
});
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

import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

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
let link: typeof import("../client/src/lib/localLink");
let dir = "";
let userId = 0;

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

beforeAll(async () => {
  await Dexie.delete(DB_NAME);
  local = await import("../client/src/lib/localDb");
  link = await import("../client/src/lib/localLink");
});

beforeEach(async () => {
  captured.length = 0;
  aiState.reply = "Resposta do mentor.";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-react-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-reacoes", name: "Aluna" });
  userId = (await storage.getUserByOpenId("aluno-reacoes"))!.id;

  await withDb(async (db) => {
    await Promise.all(
      Object.keys(STORES).map((table) => db.table(table).clear()),
    );
    const iso = new Date().toISOString();
    await db.table("users").put({
      id: 1,
      openId: "aluno-reacoes",
      name: "Aluna",
      email: null,
      settings: { theme: "dark", exams: [] },
      createdAt: iso,
      updatedAt: iso,
    });
  });
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  await Dexie.delete(DB_NAME);
});

const caller = () => appRouter.createCaller({ user: { id: userId } } as any);

describe("servidor: mentor.messageReact", () => {
  it("grava, troca e remove sem disparar resposta automática", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const message = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Você fechou o tópico.",
    });
    const before = await storage.countMentorMessages(userId, thread.id);

    const reacted = await caller().mentor.messageReact({
      messageId: message.id,
      emoji: "👍",
    });
    expect(reacted.message.reactions?.user?.emoji).toBe("👍");
    expect(typeof reacted.message.reactions?.user?.at).toBe("number");

    const swapped = await caller().mentor.messageReact({
      messageId: message.id,
      emoji: "🎯",
    });
    expect(swapped.message.reactions?.user?.emoji).toBe("🎯");

    const removed = await caller().mentor.messageReact({
      messageId: message.id,
      emoji: null,
    });
    expect(removed.message.reactions?.user?.emoji).toBeNull();
    expect(typeof removed.message.reactions?.user?.at).toBe("number");

    // Reagir é só registro: nenhuma mensagem nova nasceu.
    expect(await storage.countMentorMessages(userId, thread.id)).toBe(before);
    const persisted = await storage.listMentorMessages(userId, thread.id, 10);
    expect(persisted[0].reactions?.user?.emoji).toBeNull();
  });

  it("emoji inválido e mensagem inexistente são erro claro", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const message = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Oi.",
    });
    await expect(
      caller().mentor.messageReact({ messageId: message.id, emoji: "🦄" }),
    ).rejects.toThrow(/Emoji de reação inválido/);
    await expect(
      caller().mentor.messageReact({ messageId: 999999, emoji: "👍" }),
    ).rejects.toThrow(/não encontrada/);
    // Nada foi gravado nas tentativas inválidas.
    const persisted = await storage.listMentorMessages(userId, thread.id, 10);
    expect(persisted[0].reactions).toBeUndefined();
  });
});

describe("servidor: Mentor reage com [REACT] e lê a reação do aluno", () => {
  it("[REACT] vira reactions.mentor na fala do aluno e some da resposta", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const previous = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Comece por Atos Administrativos.",
    });
    await storage.setMentorMessageReaction(userId, previous.id, "👍", "user");

    aiState.reply = "Boa demais, fechou o tópico! [REACT]🔥[/REACT]";
    const result = await caller().mentor.chat({
      message: "acertei as 10 questões",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });

    expect(result.reply).toBe("Boa demais, fechou o tópico!");
    expect(result.reply).not.toContain("[REACT]");
    expect(result.mentorReaction).toBe("🔥");

    const messages = await storage.listMentorMessages(userId, thread.id, 10);
    const userMessage = messages.find((m) => m.id === result.userMessageId)!;
    expect(userMessage.reactions?.mentor?.emoji).toBe("🔥");
    const replyMessage = messages.find((m) => m.id === result.messageId)!;
    expect(replyMessage.content).not.toContain("REACT");

    // O prompt ensina a regra e o histórico mostra a reação do aluno.
    expect(captured[0]).toContain("[REACT]emoji[/REACT]");
    expect(captured[0]).toContain(
      "Comece por Atos Administrativos. [reação do aluno: 👍]",
    );
  });

  it("emoji fora da allowlist no [REACT] é descartado em silêncio", async () => {
    aiState.reply = "Entendido. [REACT]🦄[/REACT]";
    const result = await caller().mentor.chat({
      message: "ok",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toBe("Entendido.");
    expect(result.mentorReaction).toBeNull();
    const messages = await storage.listMentorMessagesForUser(userId, 10);
    const userMessage = messages.find((m) => m.id === result.userMessageId)!;
    expect(userMessage.reactions?.mentor).toBeUndefined();
  });
});

describe("celular: mentor.messageReact pelo localLink", () => {
  it("grava, remove e rejeita inválido/inexistente igual ao servidor", async () => {
    const message = await local.localMentorMessageAppend({
      role: "assistant",
      content: "Você fechou o tópico.",
    });
    const client = createTRPCClient<AppRouter>({
      links: [link.createLocalLink()],
    });

    const reacted = await client.mentor.messageReact.mutate({
      messageId: message.id,
      emoji: "👏",
    });
    expect(reacted.message.reactions?.user?.emoji).toBe("👏");

    const removed = await client.mentor.messageReact.mutate({
      messageId: message.id,
      emoji: null,
    });
    expect(removed.message.reactions?.user?.emoji).toBeNull();

    await expect(
      client.mentor.messageReact.mutate({
        messageId: message.id,
        emoji: "🦄",
      }),
    ).rejects.toThrow(/Emoji de reação inválido/);
    await expect(
      client.mentor.messageReact.mutate({ messageId: 999999, emoji: "👍" }),
    ).rejects.toThrow(/não encontrada/);

    const rows = await withDb((db) => db.table("mentorMessage").toArray());
    expect(rows).toHaveLength(1);
    expect(rows[0].reactions.user.emoji).toBeNull();
  });
});

describe("celular: Mentor reage com [REACT] e lê a reação do aluno", () => {
  it("[REACT] vira reactions.mentor na fala do aluno e some da resposta", async () => {
    const previous = await local.localMentorMessageAppend({
      role: "assistant",
      content: "Comece por Atos Administrativos.",
    });
    await local.localMentorMessageReact({
      messageId: previous.id,
      emoji: "👍",
    });

    aiState.reply = "Boa demais! [REACT]🔥[/REACT] [REACT]👍[/REACT]";
    const result = await local.localMentorChat({
      message: "acertei as 10 questões",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini" as any,
    });

    expect(result.reply).toBe("Boa demais!");
    expect(result.mentorReaction).toBe("🔥");

    const rows = await withDb((db) => db.table("mentorMessage").toArray());
    const userMessage = rows.find((m: any) => m.id === result.userMessageId);
    expect(userMessage.reactions.mentor.emoji).toBe("🔥");
    const replyMessage = rows.find((m: any) => m.id === result.messageId);
    expect(replyMessage.content).not.toContain("REACT");

    expect(captured[0]).toContain("[REACT]emoji[/REACT]");
    expect(captured[0]).toContain(
      "Comece por Atos Administrativos. [reação do aluno: 👍]",
    );
  });
});
