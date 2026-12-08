import { localDayISO } from "./localDay";

/**
 * Rodízio de chaves de IA (6.10.2).
 *
 * O dono tem muitas chaves e delegou a gestão ao sistema. Este módulo é a única
 * regra, usada pelo servidor e pelo celular, e não faz IO: recebe o estado,
 * devolve a ordem das chaves e o estado novo.
 *
 * Regras:
 *  - chave em cooldown sai da fila até o horário marcado (retryDelay do
 *    provedor quando ele informa);
 *  - entre as disponíveis, vence a de menor uso no dia local;
 *  - empate pelo uso mais antigo, e depois pelo deslocamento persistido (senão
 *    toda chamada começa na chave 1 e a cota dela queima primeiro);
 *  - chave em voo (single-flight) não é escolhida de novo em paralelo;
 *  - estado é por chave + modelo: a mesma chave pode estar em cooldown no
 *    gemini-3.8 e livre no 2.5;
 *  - nunca se guarda a chave, só o fingerprint (hash djb2).
 */

export type AiProviderName = "gemini" | "openai" | "claude";
export type AiCooldownReason = "quota" | "overload" | "invalid" | "unknown";

/** Espera padrão por motivo, quando o provedor não informa retryDelay. */
export const AI_COOLDOWN_MS: Record<AiCooldownReason, number> = {
  quota: 5 * 60_000,
  overload: 30_000,
  invalid: 60 * 60_000,
  unknown: 60_000,
};

export interface AiKeyStat {
  /** Só o hash: a chave nunca entra aqui, nem pedaço dela. */
  fingerprint: string;
  provider: string;
  model: string;
  /** Dia local do contador (`YYYY-MM-DD`). */
  day: string;
  uses: number;
  /** Falhas seguidas (zera no sucesso). */
  failures: number;
  cooldownUntil: number | null;
  cooldownReason: AiCooldownReason | null;
  lastUsedAt: number | null;
  updatedAt: number;
}

export interface AiRotationState {
  /** Deslocamento persistido do rodízio. */
  offset: number;
  stats: AiKeyStat[];
}

export interface AiCoolingKey {
  fingerprint: string;
  until: number;
  reason: AiCooldownReason | null;
}

export interface AiRotationPick {
  /** Chaves disponíveis, na ordem em que devem ser tentadas. */
  order: string[];
  /** Chaves fora de combate agora (para mensagem honesta e auditoria). */
  cooling: AiCoolingKey[];
}

/** Hash djb2 em hexadecimal: identifica a chave sem revelar nada dela. */
export function aiKeyFingerprint(key: string): string {
  const clean = String(key ?? "").trim();
  let hash = 5381;
  for (let index = 0; index < clean.length; index += 1) {
    hash = ((hash << 5) + hash + clean.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function aiStatKey(
  fingerprint: string,
  provider: string,
  model: string,
): string {
  return `${fingerprint}|${provider}|${model}`;
}

export function normalizeAiRotationState(raw: unknown): AiRotationState {
  const source = (raw ?? {}) as Partial<AiRotationState>;
  const offset = Number(source.offset);
  const stats = Array.isArray(source.stats) ? source.stats : [];
  return {
    offset: Number.isFinite(offset) && offset >= 0 ? Math.round(offset) : 0,
    stats: stats.filter(
      (stat): stat is AiKeyStat =>
        Boolean(stat) &&
        typeof stat.fingerprint === "string" &&
        typeof stat.provider === "string" &&
        typeof stat.model === "string",
    ),
  };
}

function statFor(
  state: AiRotationState,
  fingerprint: string,
  provider: string,
  model: string,
): AiKeyStat | undefined {
  return state.stats.find(
    (stat) =>
      stat.fingerprint === fingerprint &&
      stat.provider === provider &&
      stat.model === model,
  );
}

function statIndex(
  state: AiRotationState,
  fingerprint: string,
  provider: string,
  model: string,
): number {
  return state.stats.findIndex(
    (stat) =>
      stat.fingerprint === fingerprint &&
      stat.provider === provider &&
      stat.model === model,
  );
}

function withDayReset(stat: AiKeyStat, day: string): AiKeyStat {
  if (stat.day === day) return stat;
  return { ...stat, day, uses: 0 };
}

/** Chave em cooldown agora? */
export function aiIsCooling(
  stat: AiKeyStat | undefined,
  now = Date.now(),
): boolean {
  return Boolean(stat?.cooldownUntil && stat.cooldownUntil > now);
}

/**
 * Ordem de tentativa. `inFlight` são fingerprints com chamada em andamento
 * (single-flight): não voltam para a fila enquanto não terminarem.
 */
export function rotateAiKeys(input: {
  keys: string[];
  provider: AiProviderName | string;
  model: string;
  state: AiRotationState;
  now?: number;
  inFlight?: Iterable<string>;
}): AiRotationPick {
  const now = input.now ?? Date.now();
  const day = localDayISO(new Date(now));
  const inFlight = new Set(input.inFlight ?? []);
  const cooling: AiCoolingKey[] = [];
  const candidates: Array<{
    key: string;
    fingerprint: string;
    uses: number;
    lastUsedAt: number;
    rotated: number;
  }> = [];

  const total = input.keys.length || 1;
  input.keys.forEach((key, index) => {
    const fingerprint = aiKeyFingerprint(key);
    const raw = statFor(input.state, fingerprint, input.provider, input.model);
    const stat = raw ? withDayReset(raw, day) : undefined;
    if (aiIsCooling(stat, now)) {
      cooling.push({
        fingerprint,
        until: stat?.cooldownUntil ?? 0,
        reason: stat?.cooldownReason ?? null,
      });
      return;
    }
    if (inFlight.has(fingerprint)) {
      // Em voo não é "cooling": só não entra nesta rodada.
      return;
    }
    candidates.push({
      key,
      fingerprint,
      uses: stat?.uses ?? 0,
      lastUsedAt: stat?.lastUsedAt ?? 0,
      // Deslocamento persistido: a chave "da vez" muda a cada chamada.
      rotated: (index - (input.state.offset % total) + total) % total,
    });
  });

  candidates.sort(
    (a, b) =>
      a.uses - b.uses ||
      a.lastUsedAt - b.lastUsedAt ||
      a.rotated - b.rotated ||
      a.fingerprint.localeCompare(b.fingerprint),
  );

  return { order: candidates.map((row) => row.key), cooling };
}

/** Marca uso: conta no dia local e move o deslocamento do rodízio. */
export function recordAiUse(
  state: AiRotationState,
  input: {
    key: string;
    provider: string;
    model: string;
    now?: number;
    keyCount?: number;
  },
): AiRotationState {
  const now = input.now ?? Date.now();
  const day = localDayISO(new Date(now));
  const fingerprint = aiKeyFingerprint(input.key);
  const index = statIndex(state, fingerprint, input.provider, input.model);
  const previous =
    index >= 0
      ? state.stats[index]
      : {
          fingerprint,
          provider: input.provider,
          model: input.model,
          day,
          uses: 0,
          failures: 0,
          cooldownUntil: null,
          cooldownReason: null,
          lastUsedAt: null,
          updatedAt: now,
        };
  const next: AiKeyStat = {
    ...withDayReset(previous, day),
    uses: withDayReset(previous, day).uses + 1,
    lastUsedAt: now,
    updatedAt: now,
  };
  const stats =
    index >= 0
      ? state.stats.map((stat, position) => (position === index ? next : stat))
      : [...state.stats, next];
  const total = Math.max(1, input.keyCount ?? state.stats.length + 1);
  return { offset: (state.offset + 1) % total, stats };
}

/** Falha: soma falha seguida e marca cooldown (retryDelay manda, se vier). */
export function recordAiFailure(
  state: AiRotationState,
  input: {
    key: string;
    provider: string;
    model: string;
    reason: AiCooldownReason;
    retryDelayMs?: number | null;
    now?: number;
  },
): AiRotationState {
  const now = input.now ?? Date.now();
  const day = localDayISO(new Date(now));
  const fingerprint = aiKeyFingerprint(input.key);
  const index = statIndex(state, fingerprint, input.provider, input.model);
  const base =
    index >= 0
      ? state.stats[index]
      : {
          fingerprint,
          provider: input.provider,
          model: input.model,
          day,
          uses: 0,
          failures: 0,
          cooldownUntil: null,
          cooldownReason: null,
          lastUsedAt: null,
          updatedAt: now,
        };
  const wait = Math.max(
    1000,
    Math.round(input.retryDelayMs ?? AI_COOLDOWN_MS[input.reason]),
  );
  const next: AiKeyStat = {
    ...withDayReset(base, day),
    failures: base.failures + 1,
    cooldownUntil: now + wait,
    cooldownReason: input.reason,
    updatedAt: now,
  };
  const stats =
    index >= 0
      ? state.stats.map((stat, position) => (position === index ? next : stat))
      : [...state.stats, next];
  return { offset: state.offset, stats };
}

export function recordAiSuccess(
  state: AiRotationState,
  input: { key: string; provider: string; model: string; now?: number },
): AiRotationState {
  const now = input.now ?? Date.now();
  const day = localDayISO(new Date(now));
  const fingerprint = aiKeyFingerprint(input.key);
  const index = statIndex(state, fingerprint, input.provider, input.model);
  if (index < 0) return state;
  const current = state.stats[index];
  if (current.failures === 0 && current.cooldownUntil == null) {
    // Nada a limpar além da virada de dia.
    if (current.day === day) return state;
  }
  const next: AiKeyStat = {
    ...withDayReset(current, day),
    failures: 0,
    cooldownUntil: null,
    cooldownReason: null,
    updatedAt: now,
  };
  return {
    offset: state.offset,
    stats: state.stats.map((stat, position) =>
      position === index ? next : stat,
    ),
  };
}

/**
 * Quando dá para tentar de novo, se todas as chaves estiverem em cooldown.
 * `null` = há chave livre agora.
 */
export function aiRetryAfterMs(input: {
  keys: string[];
  provider: string;
  model: string;
  state: AiRotationState;
  now?: number;
}): number | null {
  const now = input.now ?? Date.now();
  const pick = rotateAiKeys({ ...input, now, inFlight: [] });
  if (pick.order.length > 0) return null;
  if (pick.cooling.length === 0) return null;
  const soonest = Math.min(...pick.cooling.map((row) => row.until));
  return Math.max(0, soonest - now);
}

/** Mensagem honesta ("tento de novo em X min") sem erro na cara do aluno. */
export function aiRetryMessage(retryAfterMs: number | null): string {
  if (retryAfterMs == null) return "";
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return minutes === 1
    ? "As chaves de IA estão em descanso. Tento de novo em 1 minuto."
    : `As chaves de IA estão em descanso. Tento de novo em ${minutes} minutos.`;
}

/** Classifica o erro do provedor no motivo do cooldown. */
export function classifyAiError(message: string): AiCooldownReason {
  const lower = String(message ?? "").toLowerCase();
  if (
    lower.includes("quota") ||
    lower.includes("exceeded") ||
    lower.includes("429") ||
    lower.includes("rate limit")
  )
    return "quota";
  if (
    lower.includes("overload") ||
    lower.includes("503") ||
    lower.includes("unavailable") ||
    lower.includes("timeout") ||
    lower.includes("abort")
  )
    return "overload";
  if (
    lower.includes("invalid") ||
    lower.includes("inválida") ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api key")
  )
    return "invalid";
  return "unknown";
}

/** Segundos que o Google pediu para esperar (RetryInfo), se vier. */
export function parseRetryDelayMs(raw: unknown): number | null {
  const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
  const match = /"?retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i.exec(text);
  if (!match) return null;
  const ms = Math.round(Number(match[1]) * 1000);
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), 15 * 60_000) : null;
}

/**
 * Remove qualquer token com cara de chave de IA de uma mensagem de erro.
 *
 * Provedor às vezes devolve fragmento do request na mensagem; isso não pode
 * acabar em log, toast ou banco.
 */
export function sanitizeAiError(message: string): string {
  return String(message ?? "")
    .replace(/AIza[0-9A-Za-z_\-]{10,}/g, "AIza***")
    .replace(/sk-[0-9A-Za-z_\-]{10,}/g, "sk-***")
    .replace(/([?&]key=)[^&\s]+/gi, "$1***")
    .replace(/\b[0-9A-Za-z_\-]{24,}\b/g, (token) =>
      /^[0-9a-f]{8}$/.test(token) ? token : "***",
    );
}
