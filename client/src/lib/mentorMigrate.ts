/**
 * Migração one-shot do histórico do Mentor que morava em localStorage
 * (`soe_mentor_sessions`) para a thread no storage (6.10.0).
 *
 * Ordem sagrada: gravar primeiro, conferir a contagem, e só então apagar a
 * chave antiga. Histórico vazio ou corrompido não derruba o boot: a chave é
 * preservada e o app segue.
 */

export const LEGACY_SESSIONS_KEY = "soe_mentor_sessions";
export const LEGACY_ACTIVE_KEY = "soe_mentor_active_session";
export const MIGRATION_MARKER = "soe_mentor_migrated_v610";

/**
 * Estado da migração em andamento: qual thread já foi criada e quantas
 * mensagens já entraram. Se o app morrer no meio, a próxima abertura continua
 * NA MESMA thread em vez de criar outra e duplicar a conversa.
 */
export const MIGRATION_STATE_KEY = "soe_mentor_migration_state";

export interface LegacyMessage {
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
}

export interface LegacySessionsAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MentorMigrationTarget {
  createThread(title: string): Promise<number>;
  appendMessage(input: {
    threadId: number;
    role: "user" | "assistant";
    content: string;
    createdAt?: string;
  }): Promise<unknown>;
  countMessages(threadId: number): Promise<number>;
}

export type MigrationStatus =
  | "already_migrated"
  | "empty"
  | "corrupt"
  | "migrated"
  | "verify_failed";

export interface MigrationResult {
  status: MigrationStatus;
  messages: number;
  threadId?: number;
  expected?: number;
  /** A chave antiga continua no lugar? (nunca apagar antes de conferir) */
  legacyKept: boolean;
}

/** Lê e valida o payload antigo sem explodir. */
export function parseLegacySessions(raw: string | null): {
  ok: boolean;
  sessions: Array<{
    id?: string;
    title?: string;
    messages: LegacyMessage[];
  }>;
} {
  if (raw == null || raw.trim() === "") return { ok: false, sessions: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, sessions: [] };
  }
  if (!Array.isArray(parsed)) return { ok: false, sessions: [] };

  const sessions: Array<{
    id?: string;
    title?: string;
    messages: LegacyMessage[];
  }> = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const session = item as Record<string, unknown>;
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const clean: LegacyMessage[] = [];
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const row = message as Record<string, unknown>;
      const role = row.role === "user" ? "user" : "assistant";
      const content = typeof row.content === "string" ? row.content.trim() : "";
      if (!content) continue;
      const createdAt =
        typeof row.createdAt === "string"
          ? row.createdAt
          : typeof row.createdAt === "number"
            ? new Date(row.createdAt).toISOString()
            : undefined;
      clean.push({ role, content, createdAt });
    }
    sessions.push({
      id: typeof session.id === "string" ? session.id : undefined,
      title: typeof session.title === "string" ? session.title : undefined,
      messages: clean,
    });
  }
  return { ok: true, sessions };
}

/** Todas as mensagens antigas, na ordem das conversas. */
export function flattenLegacyMessages(
  sessions: Array<{ messages: LegacyMessage[] }>,
): LegacyMessage[] {
  const all: LegacyMessage[] = [];
  for (const session of sessions ?? []) {
    for (const message of session?.messages ?? []) {
      if (!message?.content?.trim()) continue;
      all.push(message);
    }
  }
  return all;
}

export async function migrateLegacyMentorSessions(options: {
  storage: LegacySessionsAdapter;
  target: MentorMigrationTarget;
  now?: () => Date;
}): Promise<MigrationResult> {
  const { storage, target } = options;
  const nowIso = () => (options.now?.() ?? new Date()).toISOString();

  try {
    if (storage.getItem(MIGRATION_MARKER)) {
      return { status: "already_migrated", messages: 0, legacyKept: false };
    }

    const raw = storage.getItem(LEGACY_SESSIONS_KEY);
    const legacy = parseLegacySessions(raw);

    if (!legacy.ok) {
      if (raw == null || raw.trim() === "") {
        return { status: "empty", messages: 0, legacyKept: raw != null };
      }
      // Corrompido: preserva a chave para não perder nada que dê para recuperar.
      return { status: "corrupt", messages: 0, legacyKept: true };
    }

    const messages = flattenLegacyMessages(legacy.sessions);
    if (messages.length === 0) {
      return { status: "empty", messages: 0, legacyKept: true };
    }

    // 0) retoma de onde parou, se uma tentativa anterior caiu no meio
    const resumed = readMigrationState(storage);
    const threadId = resumed
      ? resumed.threadId
      : await target.createThread("Mentor");
    let appended = resumed
      ? Math.min(Math.max(resumed.appended, 0), messages.length)
      : 0;
    if (!resumed) {
      storage.setItem(
        MIGRATION_STATE_KEY,
        JSON.stringify({ threadId, appended: 0 }),
      );
    }

    // 1) grava o que falta, anotando o progresso a cada mensagem
    for (let index = appended; index < messages.length; index += 1) {
      const message = messages[index];
      await target.appendMessage({
        threadId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      });
      appended = index + 1;
      storage.setItem(
        MIGRATION_STATE_KEY,
        JSON.stringify({ threadId, appended }),
      );
    }

    // 2) confere o que realmente ficou gravado
    const stored = await target.countMessages(threadId);
    if (stored < messages.length) {
      return {
        status: "verify_failed",
        messages: stored,
        threadId,
        expected: messages.length,
        legacyKept: true,
      };
    }

    // 3) só agora apaga a fonte antiga
    storage.removeItem(LEGACY_SESSIONS_KEY);
    storage.removeItem(LEGACY_ACTIVE_KEY);
    storage.removeItem(MIGRATION_STATE_KEY);
    storage.setItem(MIGRATION_MARKER, nowIso());

    return {
      status: "migrated",
      messages: stored,
      threadId,
      expected: messages.length,
      legacyKept: false,
    };
  } catch {
    return { status: "verify_failed", messages: 0, legacyKept: true };
  }
}

function readMigrationState(
  storage: LegacySessionsAdapter,
): { threadId: number; appended: number } | null {
  const raw = storage.getItem(MIGRATION_STATE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      threadId?: unknown;
      appended?: unknown;
    };
    const threadId = Number(parsed?.threadId);
    const appended = Number(parsed?.appended);
    if (!Number.isInteger(threadId) || threadId <= 0) return null;
    if (!Number.isInteger(appended) || appended < 0) return null;
    return { threadId, appended };
  } catch {
    return null;
  }
}

/**
 * Alvo de migração ligado ao cliente tRPC/link local.
 *
 * A conferência usa a CONTAGEM REAL de mensagens (`threadMessageCount`), não
 * uma página: com `limit: 200`, aluno com mais de 200 mensagens nunca passava
 * na conferência e a thread era recriada a cada abertura.
 */
export function createMentorMigrationTarget(client: {
  threadCreate: { mutate: (input: { title: string }) => Promise<any> };
  messageAppend: { mutate: (input: any) => Promise<any> };
  threadMessageCount: {
    query: (input: { threadId?: number }) => Promise<{ total: number }>;
  };
}): MentorMigrationTarget {
  return {
    createThread: async (title) => {
      const created = await client.threadCreate.mutate({ title });
      return Number(created?.thread?.id);
    },
    appendMessage: (input) => client.messageAppend.mutate(input),
    countMessages: async (threadId) => {
      const result = await client.threadMessageCount.query({ threadId });
      return Number(result?.total ?? 0);
    },
  };
}
