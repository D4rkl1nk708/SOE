import { describe, expect, test } from "vitest";
import {
  AI_COOLDOWN_MS,
  aiIsCooling,
  aiKeyFingerprint,
  aiRetryAfterMs,
  aiRetryMessage,
  classifyAiError,
  normalizeAiRotationState,
  parseRetryDelayMs,
  recordAiFailure,
  recordAiSuccess,
  recordAiUse,
  rotateAiKeys,
  sanitizeAiError,
  type AiRotationState,
} from "../shared/aiRotation";

/**
 * 6.10.2: rodízio com muitas chaves.
 *
 * O dono tem várias chaves e delegou a gestão ao sistema. A regra precisa ser
 * previsível: menor uso no dia, cooldown respeitado, retryDelay do provedor
 * obedecido, ninguém em paralelo na mesma chave, e a chave nunca aparece em
 * texto (só fingerprint).
 */

const keys = ["K1", "K2", "K3"];
const now = new Date(2026, 11, 8, 10, 0, 0).getTime();
const empty: AiRotationState = { offset: 0, stats: [] };

function pick(state: AiRotationState, options: { inFlight?: string[] } = {}) {
  return rotateAiKeys({
    keys,
    provider: "gemini",
    model: "m",
    state,
    now,
    inFlight: options.inFlight,
  }).order;
}

describe("rotízio de chaves de IA", () => {
  test("fingerprint identifica sem revelar (hash djb2, 8 hex)", () => {
    const fingerprint = aiKeyFingerprint("AIzaSyChaveSecreta123456");
    expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(fingerprint).not.toContain("AIza");
    expect(aiKeyFingerprint("K1")).not.toBe(aiKeyFingerprint("K2"));
    // Estável entre chamadas e entre processos (mesmo hash).
    expect(aiKeyFingerprint("K1")).toBe(aiKeyFingerprint("K1"));
  });

  test("escolhe a de menor uso no dia local", () => {
    let state = empty;
    // Usa K2 duas vezes e K1 uma.
    state = recordAiUse(state, {
      key: "K2",
      provider: "gemini",
      model: "m",
      now,
    });
    state = recordAiUse(state, {
      key: "K2",
      provider: "gemini",
      model: "m",
      now,
    });
    state = recordAiUse(state, {
      key: "K1",
      provider: "gemini",
      model: "m",
      now,
    });

    const order = pick(state);
    expect(order[0]).toBe("K3");
    expect(order).toHaveLength(3);
    expect(order.indexOf("K2")).toBeGreaterThan(order.indexOf("K1"));
  });

  test("pula chave em cooldown e volta quando o tempo passa", () => {
    const state = recordAiFailure(empty, {
      key: "K1",
      provider: "gemini",
      model: "m",
      reason: "quota",
      now,
    });

    const stat = state.stats[0];
    expect(aiIsCooling(stat, now)).toBe(true);
    expect(pick(state)).toEqual(["K2", "K3"]);

    // Depois do cooldown ela volta para a fila.
    const later = now + AI_COOLDOWN_MS.quota + 1;
    const after = rotateAiKeys({
      keys,
      provider: "gemini",
      model: "m",
      state,
      now: later,
    }).order;
    expect(after).toContain("K1");
  });

  test("respeita o retryDelay que o provedor manda", () => {
    const retryMs = parseRetryDelayMs('{"retryDelay":"42s"}');
    expect(retryMs).toBe(42_000);

    const state = recordAiFailure(empty, {
      key: "K1",
      provider: "gemini",
      model: "m",
      reason: "quota",
      retryDelayMs: retryMs,
      now,
    });
    expect(state.stats[0].cooldownUntil).toBe(now + 42_000);
    // Antes do prazo continua fora; depois volta.
    expect(pick(state)).toEqual(["K2", "K3"]);
    const after = rotateAiKeys({
      keys,
      provider: "gemini",
      model: "m",
      state,
      now: now + 42_001,
    }).order;
    expect(after).toContain("K1");
  });

  test("não repete a mesma chave em paralelo (single-flight)", () => {
    const inFlight = [aiKeyFingerprint("K1")];
    expect(pick(empty, { inFlight })).toEqual(["K2", "K3"]);

    const all = keys.map((key) => aiKeyFingerprint(key));
    const busy = pick(empty, { inFlight: all });
    expect(busy).toEqual([]);
  });

  test("deslocamento persistido: chamadas seguidas não começam na mesma chave", () => {
    let state = empty;
    const firsts: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const order = pick(state);
      firsts.push(order[0]);
      state = recordAiUse(state, {
        key: order[0],
        provider: "gemini",
        model: "m",
        now,
        keyCount: keys.length,
      });
    }
    expect(firsts).toEqual(["K1", "K2", "K3"]);
    expect(state.offset).toBe(0);
  });

  test("uso conta por dia local e zera na virada", () => {
    let state = recordAiUse(empty, {
      key: "K1",
      provider: "gemini",
      model: "m",
      now,
    });
    expect(state.stats[0].uses).toBe(1);

    const tomorrow = now + 24 * 60 * 60 * 1000;
    state = recordAiUse(state, {
      key: "K1",
      provider: "gemini",
      model: "m",
      now: tomorrow,
    });
    expect(state.stats[0].uses).toBe(1);
  });

  test("sucesso limpa cooldown e falhas seguidas", () => {
    let state = recordAiFailure(empty, {
      key: "K1",
      provider: "gemini",
      model: "m",
      reason: "overload",
      now,
    });
    state = recordAiFailure(state, {
      key: "K1",
      provider: "gemini",
      model: "m",
      reason: "overload",
      now,
    });
    expect(state.stats[0].failures).toBe(2);

    state = recordAiSuccess(state, {
      key: "K1",
      provider: "gemini",
      model: "m",
      now,
    });
    expect(state.stats[0].failures).toBe(0);
    expect(state.stats[0].cooldownUntil).toBeNull();
  });

  test("todas em cooldown: informa quanto falta e a frase honesta", () => {
    let state = empty;
    for (const key of keys) {
      state = recordAiFailure(state, {
        key,
        provider: "gemini",
        model: "m",
        reason: "quota",
        now,
      });
    }

    expect(pick(state)).toEqual([]);
    const wait = aiRetryAfterMs({
      keys,
      provider: "gemini",
      model: "m",
      state,
      now,
    });
    expect(wait).toBe(AI_COOLDOWN_MS.quota);
    expect(aiRetryMessage(wait)).toContain("5 minutos");
    expect(aiRetryMessage(30_000)).toContain("1 minuto");
  });

  test("estado normalizado descarta lixo e mantém offset", () => {
    const normalized = normalizeAiRotationState({
      offset: "3",
      stats: [
        { fingerprint: "abc", provider: "gemini", model: "m" },
        { provider: "gemini" },
        null,
      ],
    });
    expect(normalized.offset).toBe(3);
    expect(normalized.stats).toHaveLength(1);
  });

  test("erro classificado e mensagem sem pedaço de chave", () => {
    expect(classifyAiError("429 quota exceeded")).toBe("quota");
    expect(classifyAiError("503 unavailable")).toBe("overload");
    expect(classifyAiError("401 invalid api key")).toBe("invalid");
    expect(classifyAiError("algo estranho")).toBe("unknown");

    const dirty =
      "falhou com AIzaSyABCDEFGHIJKLMNOP12345 e sk-abcdefghijklmnop1234 em ?key=SEGREDO";
    const clean = sanitizeAiError(dirty);
    expect(clean).not.toContain("AIzaSy");
    expect(clean).not.toContain("sk-abcdef");
    expect(clean).not.toContain("SEGREDO");
  });
});
