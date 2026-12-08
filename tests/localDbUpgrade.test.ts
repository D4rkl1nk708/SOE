/**
 * Subida de schema do Dexie (6.10.0).
 *
 * Monta um banco na versão 9 (o schema que o app publicava antes da memória
 * durável), grava dados de aluno, fecha, e deixa o app abrir na versão 10.
 * Prova que: a subida acontece, nada do aluno se perde, e as tabelas novas do
 * Mentor existem e aceitam escrita depois da migração.
 */
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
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

/** Schema exato da v9 (anterior à memória durável). */
const V9_STORES = {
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
};

async function seedLegacyV9() {
  const legacy = new Dexie(DB_NAME);
  legacy.version(9).stores(V9_STORES);
  await legacy.open();
  expect(legacy.verno).toBe(9);

  await legacy.table("users").put({
    id: 1,
    openId: "aluno-legado",
    name: "Ana",
    email: null,
    settings: {
      uiMode: "focused",
      mentorObservations: ["2026-07-01: prefiro estudar de manhã"],
    },
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
  });
  await legacy.table("disciplines").put({
    id: 10,
    userId: 1,
    name: "Direito Administrativo",
    color: "#123456",
    weight: 1,
  });
  await legacy.table("topics").put({
    id: 100,
    userId: 1,
    disciplineId: 10,
    name: "Atos administrativos",
    performance: { correctCount: 3, questionsResolved: 10 },
    studyDate: "2026-06-30",
  });
  await legacy.table("revisions").put({
    id: 1000,
    userId: 1,
    topicId: 100,
    revisionNumber: 1,
    scheduledDate: "2026-07-02",
    completed: false,
  });
  await legacy.table("counters").bulkPut([
    { key: "users", value: 1 },
    { key: "disciplines", value: 10 },
    { key: "topics", value: 100 },
    { key: "revisions", value: 1000 },
  ]);
  legacy.close();
}

describe("Dexie: subida v9 -> v10 com memória durável", () => {
  it("mantém os dados da v9 e habilita as tabelas do Mentor", async () => {
    await seedLegacyV9();

    // O app abre agora: o LocalDb declara v10 e a subida roda no open().
    const localDb = await import("../client/src/lib/localDb");

    const me = await localDb.localAuthMe();
    expect(me?.name).toBe("Ana");
    expect(me?.id).toBe(1);

    const disciplines = await localDb.localDisciplineList();
    expect(disciplines.map((row) => row.name)).toEqual([
      "Direito Administrativo",
    ]);

    const topicsResult = await localDb.localTopicList();
    expect(topicsResult.topics.map((row) => row.name)).toEqual([
      "Atos administrativos",
    ]);
    expect(topicsResult.topics[0].performance).toEqual({
      correctCount: 3,
      questionsResolved: 10,
    });

    const revisions = await localDb.localRevisionList();
    expect(revisions.map((row) => row.scheduledDate)).toEqual(["2026-07-02"]);

    // Tabelas novas: existem e gravam depois da subida.
    const thread = await localDb.localMentorThreadEnsure({ title: "Mentor" });
    expect(thread.id).toBeGreaterThan(0);

    const message = await localDb.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "Faz 2 dias que você não estuda.",
    });
    expect(message.threadId).toBe(thread.id);

    const upsert = await localDb.localMentorFactUpsert({
      facts: [
        {
          kind: "preference",
          key: "rotina",
          value: "estuda de manhã",
          confidence: 0.8,
        },
      ],
    });
    expect(upsert.changed).toBe(1);

    const memory = await localDb.localMentorMemoryList();
    expect(memory.cards).toHaveLength(1);
    expect(memory.cards[0].value).toBe("estuda de manhã");

    // A thread do celular é a mesma tabela que a lateral lê.
    const threads = await localDb.localMentorThreadList();
    expect(threads.map((row) => row.id)).toContain(thread.id);

    // Extração do celular roda depois de um turno sem chave de IA e não quebra.
    const extracted = await localDb.localMentorMemoryExtract({});
    expect(Array.isArray(extracted.facts)).toBe(true);
    expect(extracted.saved).toBeGreaterThanOrEqual(0);
  });

  it("a v10 continua valendo ao reabrir (sem rebaixar nem perder fato)", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const facts = await localDb.localMentorFactList();
    expect(facts.map((fact) => fact.value)).toContain("estuda de manhã");

    const reopened = new Dexie(DB_NAME);
    reopened.version(11).stores({
      ...V9_STORES,
      mentorThread: "id, userId",
      mentorMessage: "id, userId, threadId",
      mentorFact: "id, userId, kind, key",
      mentorAgenda: "id, userId, messageId, at",
      mentorTurn: "id, userId, at",
      aiKeyStat: "id, userId, provider, model",
    });
    await reopened.open();
    // A 6.10.2 subiu para v11; o Dexie abre a base antiga e sobe sozinho.
    expect(reopened.verno).toBe(11);
    const rows = await reopened.table("mentorFact").toArray();
    expect(rows.map((row: any) => row.value)).toContain("estuda de manhã");
    reopened.close();
  });

  it("a v11 guarda a estatística do rodízio de chaves (e nada de chave)", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const { aiKeyFingerprint } = await import("../shared/aiRotation");

    const key = "AIzaSyTESTE_CHAVE_NAO_GRAVAR_0123456789";
    const fingerprint = aiKeyFingerprint(key);
    await localDb.localAiKeyStatsSave([
      {
        id: `${fingerprint}|gemini|gemini-2.5-flash`,
        fingerprint,
        provider: "gemini",
        model: "gemini-2.5-flash",
        day: "2026-12-08",
        uses: 2,
        failures: 0,
        cooldownUntil: null,
        cooldownReason: null,
        lastUsedAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const rows = await localDb.localAiKeyStatsList();
    const json = JSON.stringify(rows);
    expect(json).toContain(fingerprint);
    expect(json).not.toContain(key);
    expect(json).not.toContain(key.substring(0, 8));
    expect(rows[0].uses).toBe(2);
  });
});
