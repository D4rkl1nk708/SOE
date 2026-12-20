/** @vitest-environment node */
/**
 * 6.10.0: export/import do celular leva a memória durável.
 *
 * Antes, o backup do Dexie exportava só a chave morta `soe_mentor_sessions` do
 * localStorage (que a migração já apagou) e não restaurava as 5 coleções: a
 * memória não saía do aparelho. Agora thread, mensagem, fato, agenda e turno
 * entram no backup e voltam com os vínculos remapeados.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

async function seedMemory(localDb: any) {
  const { id: disciplineId } = await localDb.localDisciplineCreate({
    name: "Direito Administrativo",
    color: "#123456",
    weight: 1,
  });
  const { id: topicId } = await localDb.localTopicCreate({
    name: "Atos administrativos",
    disciplineId,
    studyDate: "2026-07-01",
  });

  const thread = await localDb.localMentorThreadEnsure({ title: "Mentor" });
  const recado = await localDb.localMentorMessageAppend({
    threadId: thread.id,
    role: "assistant",
    content: "Faz 3 dias que você não estuda Atos administrativos.",
    kind: "proactive",
    citations: [
      {
        field: "pendingRevisions",
        label: "Revisões pendentes",
        value: "3",
      },
    ],
    notificationId: 7001,
  });
  await localDb.localMentorMessageAppend({
    threadId: thread.id,
    role: "user",
    content: "vou estudar hoje",
  });
  await localDb.localMentorFactUpsert({
    facts: [
      {
        kind: "goal",
        key: "concurso alvo",
        value: "vai prestar PF",
        confidence: 0.9,
      },
    ],
  });
  await localDb.localMentorAgendaSchedule({
    items: [
      {
        at: "2026-07-02T12:00:00.000Z",
        messageId: recado.id,
        notificationId: 4242,
        body: "recado",
      },
    ],
  });
  await localDb.localMentorTurnRecord({
    kind: "proactive",
    contextHash: "hash-do-recardo",
    delivered: true,
    messageId: recado.id,
  });

  return { disciplineId, topicId, threadId: thread.id, recadoId: recado.id };
}

describe("export/import da memória no celular", () => {
  // Cada caso começa de um banco limpo: o fake-indexeddb é compartilhado entre
  // os testes do mesmo arquivo.
  beforeEach(async () => {
    const localDb = await import("../client/src/lib/localDb");
    const user = await localDb.localAuthMe();
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
  });

  it("exporta as cinco coleções e não usa mais a chave antiga", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localAuthMe();
    await seedMemory(localDb);

    await localDb.localAiKeyStatsSave([
      {
        id: "deadbeef|gemini|gemini-2.5-flash",
        fingerprint: "deadbeef",
        provider: "gemini",
        model: "gemini-2.5-flash",
        day: "2026-12-08",
        uses: 1,
        failures: 0,
        cooldownUntil: null,
        cooldownReason: null,
        lastUsedAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const json = await localDb.localImportExportBackup();
    const parsed = JSON.parse(json);

    expect(parsed.mentorThread).toHaveLength(1);
    expect(parsed.mentorMessage).toHaveLength(2);
    expect(parsed.mentorFact).toHaveLength(1);
    expect(parsed.mentorAgenda).toHaveLength(1);
    expect(parsed.mentorTurn).toHaveLength(1);
    expect(parsed.mentorSessions).toEqual([]);
    // Estatística de chave (só fingerprint, nunca a chave) viaja no backup
    // como qualquer coleção de Database: restaurar não perde o rodízio.
    expect(parsed.aiKeyStat).toHaveLength(1);
    expect(parsed.aiKeyStat[0].fingerprint).toBe("deadbeef");
    expect(parsed.mentorMessage[0].citations).toHaveLength(1);
    expect(parsed.mentorAgenda[0].messageId).toBe(parsed.mentorMessage[0].id);
  });

  it("exportar, limpar e importar traz a memória de volta com os vínculos", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const user = await localDb.localAuthMe();
    await seedMemory(localDb);

    const backup = await localDb.localImportExportBackup();

    // Limpa tudo, mantendo só o usuário: a memória tem que desaparecer.
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
    expect(await localDb.localMentorFactList()).toHaveLength(0);
    expect(await localDb.localMentorTurnList({ limit: 10 })).toMatchObject({
      turns: [],
    });

    await localDb.localImportImportBackup({
      json: backup,
      forceOverwrite: true,
    });

    const thread = await localDb.localMentorThreadEnsure({});
    const messages = await localDb.localMentorMessageList({
      threadId: thread.id,
      limit: 50,
    });
    const facts = await localDb.localMentorFactList();
    const agenda = await localDb.localMentorAgendaList();
    const turns = await localDb.localMentorTurnList({ limit: 10 });

    expect(messages).toHaveLength(2);
    expect(messages[0].content).toContain("3 dias que você não estuda");
    expect(messages[0].citations?.[0]?.value).toBe("3");
    expect(facts.map((fact: any) => fact.value)).toContain("vai prestar PF");
    expect(agenda).toHaveLength(1);
    expect(turns.turns).toHaveLength(1);

    // Agenda e turno apontam para mensagem que existe de verdade (sem órfão).
    const messageIds = new Set(messages.map((message: any) => message.id));
    expect(messageIds.has(agenda[0].messageId)).toBe(true);
    expect(messageIds.has(turns.turns[0].messageId)).toBe(true);
  });

  it("importar por cima de outra memória remapeia id e não deixa órfão", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localAuthMe();
    await seedMemory(localDb);
    const backup = await localDb.localImportExportBackup();

    // Nova memória local, com ids próprios, para o merge ter o que remapear.
    await localDb.localMentorFactDelete({
      id: (await localDb.localMentorFactList())[0].id,
    });
    await localDb.localMentorFactUpsert({
      facts: [
        {
          kind: "event",
          key: "prova",
          value: "prova em 21 dias",
          confidence: 0.8,
        },
      ],
    });

    await localDb.localImportImportBackup({
      json: backup,
      forceOverwrite: false,
    });

    const threads = await localDb.localMentorThreadList();
    const facts = await localDb.localMentorFactList();
    const agenda = await localDb.localMentorAgendaList();

    // O fato que já existia continua, e o do backup também entrou.
    expect(facts.map((fact: any) => fact.value).sort()).toEqual([
      "prova em 21 dias",
      "vai prestar PF",
    ]);

    const allMessageIds = new Set<number>();
    for (const row of threads) {
      const messages = await localDb.localMentorMessageList({
        threadId: row.id,
        limit: 100,
      });
      for (const message of messages) allMessageIds.add(message.id);
    }
    expect(allMessageIds.size).toBeGreaterThanOrEqual(2);
    expect(agenda).toHaveLength(1);
    expect(allMessageIds.has(agenda[0].messageId)).toBe(true);
  });
});
