import { beforeEach, describe, expect, it } from "vitest";
import {
  LEGACY_ACTIVE_KEY,
  LEGACY_SESSIONS_KEY,
  MIGRATION_MARKER,
  MIGRATION_STATE_KEY,
  createMentorMigrationTarget,
  migrateLegacyMentorSessions,
  parseLegacySessions,
} from "@/lib/mentorMigrate";

function makeAdapter(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

function makeTarget(opts: { failCount?: boolean } = {}) {
  const stored: Array<{ threadId: number; role: string; content: string }> = [];
  let threads = 0;
  return {
    stored,
    createThread: async () => {
      threads += 1;
      return threads;
    },
    appendMessage: async (input: {
      threadId: number;
      role: "user" | "assistant";
      content: string;
    }) => {
      stored.push(input);
      return input;
    },
    countMessages: async (_threadId?: number) =>
      opts.failCount ? 0 : stored.length,
  };
}

const legacy = JSON.stringify([
  {
    id: "default",
    title: "Nova Conversa",
    messages: [
      { role: "assistant", content: "Olá! Sou a Inteligência Central." },
      { role: "user", content: "vou prestar PF" },
      { role: "assistant", content: "   " },
      { role: "assistant", content: "Anotado." },
    ],
    createdAt: 1,
  },
]);

describe("migração de soe_mentor_sessions", () => {
  beforeEach(() => {
    /* nada global */
  });

  it("grava antes de apagar e só remove a chave depois de conferir", async () => {
    const storage = makeAdapter({
      [LEGACY_SESSIONS_KEY]: legacy,
      [LEGACY_ACTIVE_KEY]: "default",
    });
    const target = makeTarget();

    const result = await migrateLegacyMentorSessions({ storage, target });

    expect(result.status).toBe("migrated");
    expect(result.messages).toBe(3);
    expect(target.stored.map((m) => m.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
    expect(storage.data.has(LEGACY_SESSIONS_KEY)).toBe(false);
    expect(storage.data.has(LEGACY_ACTIVE_KEY)).toBe(false);
    expect(storage.data.get(MIGRATION_MARKER)).toBeTruthy();
  });

  it("se a conferência falhar, a chave antiga continua no lugar", async () => {
    const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: legacy });
    const target = makeTarget({ failCount: true });

    const result = await migrateLegacyMentorSessions({ storage, target });

    expect(result.status).toBe("verify_failed");
    expect(result.expected).toBe(3);
    expect(result.legacyKept).toBe(true);
    expect(storage.data.get(LEGACY_SESSIONS_KEY)).toBe(legacy);
    expect(storage.data.has(MIGRATION_MARKER)).toBe(false);
  });

  it("histórico vazio não derruba o boot e preserva a chave", async () => {
    const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: "" });
    const result = await migrateLegacyMentorSessions({
      storage,
      target: makeTarget(),
    });
    expect(result.status).toBe("empty");
    expect(storage.data.has(LEGACY_SESSIONS_KEY)).toBe(true);

    const noKey = makeAdapter();
    const again = await migrateLegacyMentorSessions({
      storage: noKey,
      target: makeTarget(),
    });
    expect(again.status).toBe("empty");
    expect(again.legacyKept).toBe(false);
  });

  it("JSON corrompido ou sem mensagem preserva a chave e segue", async () => {
    for (const raw of ["{isso nao é json", "null", "42", "[1,2,3]"]) {
      const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: raw });
      const result = await migrateLegacyMentorSessions({
        storage,
        target: makeTarget(),
      });
      expect(["corrupt", "empty"]).toContain(result.status);
      expect(storage.data.get(LEGACY_SESSIONS_KEY)).toBe(raw);
    }

    const emptyMessages = makeAdapter({
      [LEGACY_SESSIONS_KEY]: JSON.stringify([{ id: "a", messages: [] }]),
    });
    const result = await migrateLegacyMentorSessions({
      storage: emptyMessages,
      target: makeTarget(),
    });
    expect(result.status).toBe("empty");
    expect(emptyMessages.data.has(LEGACY_SESSIONS_KEY)).toBe(true);
  });

  it("roda uma vez só (marcador evita duplicar conversa)", async () => {
    const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: legacy });
    const target = makeTarget();
    await migrateLegacyMentorSessions({ storage, target });

    const second = await migrateLegacyMentorSessions({ storage, target });
    expect(second.status).toBe("already_migrated");
    expect(target.stored).toHaveLength(3);
  });

  it("aluno com mais de 200 mensagens migra e confere pelo total real", async () => {
    const many = JSON.stringify([
      {
        id: "longa",
        messages: Array.from({ length: 250 }, (_, index) => ({
          role: index % 2 === 0 ? "assistant" : "user",
          content: `mensagem ${index + 1}`,
        })),
      },
    ]);
    const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: many });
    const target = makeTarget();

    const result = await migrateLegacyMentorSessions({ storage, target });

    expect(result.status).toBe("migrated");
    expect(result.messages).toBe(250);
    expect(result.expected).toBe(250);
    expect(target.stored).toHaveLength(250);
    expect(storage.data.has(LEGACY_SESSIONS_KEY)).toBe(false);

    // A conferência não pode depender de uma página de 200.
    const pageSized = makeTarget();
    const realCount = pageSized.countMessages;
    pageSized.countMessages = async (threadId?: number) =>
      Math.min(200, await realCount(threadId));
    const second = await migrateLegacyMentorSessions({
      storage: makeAdapter({ [LEGACY_SESSIONS_KEY]: many }),
      target: pageSized,
    });
    expect(second.status).toBe("verify_failed");
    expect(second.expected).toBe(250);
  });

  it("o alvo do app confere pela contagem real, não pela página de 200", async () => {
    const storage = makeAdapter({
      [LEGACY_SESSIONS_KEY]: JSON.stringify([
        {
          id: "longa",
          messages: Array.from({ length: 250 }, (_, index) => ({
            role: index % 2 === 0 ? "assistant" : "user",
            content: `mensagem ${index + 1}`,
          })),
        },
      ]),
    });
    const appended: any[] = [];
    let threads = 0;
    const client = {
      threadCreate: {
        mutate: async () => {
          threads += 1;
          return { thread: { id: threads } };
        },
      },
      messageAppend: {
        mutate: async (input: any) => {
          appended.push(input);
          return input;
        },
      },
      threadMessageCount: {
        // O servidor responde o total (250); a listagem paginada daria 200.
        query: async () => ({ threadId: 1, total: appended.length }),
      },
    };

    const result = await migrateLegacyMentorSessions({
      storage,
      target: createMentorMigrationTarget(client as any),
    });

    expect(result.status).toBe("migrated");
    expect(result.messages).toBe(250);
    expect(appended).toHaveLength(250);
    expect(threads).toBe(1);
  });

  it("falha no meio retoma a MESMA thread e não duplica conversa", async () => {
    const many = JSON.stringify([
      {
        id: "longa",
        messages: Array.from({ length: 10 }, (_, index) => ({
          role: index % 2 === 0 ? "assistant" : "user",
          content: `mensagem ${index + 1}`,
        })),
      },
    ]);
    const storage = makeAdapter({ [LEGACY_SESSIONS_KEY]: many });
    const target = makeTarget();
    const append = target.appendMessage.bind(target);
    let calls = 0;
    let broken = true;
    target.appendMessage = async (input: any) => {
      calls += 1;
      if (broken && calls === 5) throw new Error("cota do IndexedDB estourou");
      return append(input);
    };

    const first = await migrateLegacyMentorSessions({ storage, target });
    expect(first.status).toBe("verify_failed");
    expect(first.legacyKept).toBe(true);
    expect(storage.data.get(LEGACY_SESSIONS_KEY)).toBe(many);
    // O progresso fica gravado, com a thread já criada.
    const state = JSON.parse(storage.data.get(MIGRATION_STATE_KEY)!);
    expect(state).toEqual({ threadId: 1, appended: 4 });

    broken = false;
    const second = await migrateLegacyMentorSessions({ storage, target });

    expect(second.status).toBe("migrated");
    expect(second.messages).toBe(10);
    // Uma thread só e nenhuma mensagem perdida (as 4 primeiras não reentram).
    expect(target.stored).toHaveLength(10);
    expect(target.stored.map((m: any) => m.content)).toEqual(
      Array.from({ length: 10 }, (_, index) => `mensagem ${index + 1}`),
    );
    expect(storage.data.has(MIGRATION_STATE_KEY)).toBe(false);
    expect(storage.data.has(LEGACY_SESSIONS_KEY)).toBe(false);
  });

  it("parser ignora lixo e mantém a ordem", () => {
    const parsed = parseLegacySessions(legacy);
    expect(parsed.ok).toBe(true);
    expect(parsed.sessions[0].messages).toHaveLength(3);
    expect(parseLegacySessions("chutar").ok).toBe(false);
  });
});
