/**
 * Helpers para chamadas a provedores de IA no modo Standalone.
 */

import {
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
} from "@shared/aiRotation";

export type AiProvider = "gemini" | "openai" | "claude";

/**
 * D8 (veto a modelo alto no SOE): "claude" mapeia só para o modelo
 * barato da Anthropic, inclusive settings antigos salvos com esse
 * provedor. Espelho de server/aiProviders.CLAUDE_CHEAP_MODEL.
 */
export const CLAUDE_CHEAP_MODEL = "claude-3-5-haiku-20241022";

/**
 * Mesmo veto para a OpenAI: só o modelo barato, inclusive com imagem
 * (ele enxerga imagem; nada de subir de tier por causa de foto).
 * Espelho de server/aiProviders.
 */
export const OPENAI_CHEAP_MODEL = "gpt-4o-mini";

/**
 * Estado do rodízio no celular (6.10.2): mesma regra do servidor, persistida na
 * camada de storage (só fingerprint). O import do localDb é dinâmico porque o
 * localDb importa este arquivo.
 */
let rotationState: AiRotationState | null = null;
let rotationPersistAt = 0;
const rotationInFlight = new Set<string>();

async function loadRotationState(): Promise<AiRotationState> {
  if (rotationState) return rotationState;
  try {
    const localDb = await import("./localDb");
    const [stats, offset] = await Promise.all([
      localDb.localAiKeyStatsList(),
      localDb.localAiRotationOffset(),
    ]);
    rotationState = normalizeAiRotationState({ offset, stats });
  } catch {
    rotationState = { offset: 0, stats: [] };
  }
  return rotationState;
}

function persistRotationState(state: AiRotationState) {
  rotationState = state;
  const now = Date.now();
  if (now - rotationPersistAt < 1500) return;
  rotationPersistAt = now;
  void (async () => {
    try {
      const localDb = await import("./localDb");
      await localDb.localAiKeyStatsSave(
        state.stats.map((stat) => ({
          ...stat,
          id: `${stat.fingerprint}|${stat.provider}|${stat.model}`,
        })),
      );
      await localDb.localSaveAiRotationOffset(state.offset);
    } catch {
      // Estatística de cota não pode derrubar a chamada de IA.
    }
  })();
}

/** Só para testes: esquece o estado em memória. */
export function __resetAiRotationForTests() {
  rotationState = { offset: 0, stats: [] };
  rotationInFlight.clear();
  rotationPersistAt = 0;
}

function rotationModelFor(provider: AiProvider): string {
  if (provider === "gemini") return GEMINI_MODELS[0];
  if (provider === "openai") return OPENAI_CHEAP_MODEL;
  return CLAUDE_CHEAP_MODEL;
}

const GEMINI_MODELS = [
  "gemini-2.5-flash",
  "gemini-3.5-flash",
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-flash-latest",
];

async function callGemini(
  apiKey: string,
  prompt: string,
  maxTokens = 1200,
  imageBase64?: string,
): Promise<string> {
  let lastError = "";
  for (const model of GEMINI_MODELS) {
    try {
      const parts: any[] = [{ text: prompt }];
      if (imageBase64) {
        const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, "");
        parts.push({
          inlineData: {
            data: base64Data,
            mimeType: "image/jpeg",
          },
        });
      }

      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 },
          }),
        },
      );
      const d = await r.json();
      if (d.error) {
        const msg = d.error.message || "Erro Gemini";
        if (
          msg.toLowerCase().includes("quota") ||
          msg.toLowerCase().includes("not found") ||
          msg.toLowerCase().includes("high demand") ||
          msg.toLowerCase().includes("unavailable") ||
          r.status === 429 ||
          r.status === 404 ||
          r.status >= 500
        ) {
          lastError = msg;
          continue;
        }
        throw new Error(msg);
      }
      return d.candidates?.[0]?.content?.parts?.[0]?.text || "";
    } catch (err: any) {
      // Erros de rede/5xx também devem tentar o próximo modelo.
      lastError = err.message || String(err);
    }
  }
  throw new Error(
    `Nenhum modelo Gemini disponível ou cota esgotada. Último erro: ${lastError}`,
  );
}

async function callOpenAI(
  apiKey: string,
  prompt: string,
  maxTokens = 1200,
  imageBase64?: string,
): Promise<string> {
  const messages: any[] = [];
  if (imageBase64) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageBase64 } },
      ],
    });
  } else {
    messages.push({ role: "user", content: prompt });
  }

  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      // Com ou sem imagem: modelo barato (veto a modelo alto no SOE).
      model: OPENAI_CHEAP_MODEL,
      messages,
      max_tokens: maxTokens,
    }),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || "Erro OpenAI");
  return d.choices?.[0]?.message?.content || "";
}

async function callClaude(
  apiKey: string,
  prompt: string,
  maxTokens = 1200,
  imageBase64?: string,
): Promise<string> {
  const content: any[] = [];
  if (imageBase64) {
    const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, "");
    const mimeType =
      imageBase64.match(/^data:(image\/\w+);base64,/)?.[1] || "image/jpeg";
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: mimeType,
        data: base64Data,
      },
    });
  }
  content.push({ type: "text", text: prompt });

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: CLAUDE_CHEAP_MODEL,
      max_tokens: maxTokens,
      messages: [{ role: "user", content }],
    }),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || "Erro Claude");
  return d.content?.[0]?.text || "";
}

export async function callAiProvider(
  provider: AiProvider,
  apiKeyString: string,
  prompt: string,
  maxTokens = 1200,
  imageBase64?: string,
): Promise<string> {
  const apiKeys = apiKeyString.split(/[,\s;]+/).filter(Boolean);
  if (apiKeys.length === 0)
    throw new Error("Nenhuma API Key configurada no perfil.");

  const model = rotationModelFor(provider);
  let state = await loadRotationState();
  let lastError = "";

  for (let attempt = 0; attempt < apiKeys.length; attempt += 1) {
    // 6.10.2: menor uso no dia, sem cooldown, sem chave já em voo.
    const pick = rotateAiKeys({
      keys: apiKeys,
      provider,
      model,
      state,
      inFlight: rotationInFlight,
    });
    const key = pick.order[0];
    if (!key) break;

    // Nunca logar a chave: só o fingerprint.
    const fingerprint = aiKeyFingerprint(key);
    rotationInFlight.add(fingerprint);
    state = recordAiUse(state, {
      key,
      provider,
      model,
      keyCount: apiKeys.length,
    });
    try {
      let text: string;
      if (provider === "gemini")
        text = await callGemini(key, prompt, maxTokens, imageBase64);
      else if (provider === "openai")
        text = await callOpenAI(key, prompt, maxTokens, imageBase64);
      else if (provider === "claude")
        text = await callClaude(key, prompt, maxTokens, imageBase64);
      else throw new Error(`Provider inválido: ${provider}`);

      state = recordAiSuccess(state, { key, provider, model });
      persistRotationState(state);
      return text;
    } catch (err: any) {
      const message = sanitizeAiError(err?.message ?? String(err));
      lastError = message;
      console.warn(
        `[AI Rotation] Falha na chave ${fingerprint} (${provider}/${model}): ${message}`,
      );

      const reason = classifyAiError(message);
      state = recordAiFailure(state, {
        key,
        provider,
        model,
        reason,
        retryDelayMs: parseRetryDelayMs(message),
      });
      persistRotationState(state);

      // Chave única ou erro que não é de cota/chave: propaga o erro original.
      if (apiKeys.length === 1 || reason === "unknown") {
        (err as any).fingerprint = fingerprint;
        throw err;
      }
    } finally {
      rotationInFlight.delete(fingerprint);
    }
  }

  const wait = aiRetryAfterMs({ keys: apiKeys, provider, model, state });
  const error: any = new Error(
    wait != null
      ? `Todas as ${apiKeys.length} chaves falharam. ${aiRetryMessage(wait)}`
      : `Todas as ${apiKeys.length} chaves falharam. Último erro: ${lastError}`,
  );
  error.retryAfterMs = wait;
  error.code = wait != null ? "AI_ALL_KEYS_COOLING" : "AI_ALL_KEYS_FAILED";
  throw error;
}

export function extractJSON(text: string): any {
  if (!text) throw new Error("Resposta vazia.");
  let cleaned = text
    .replace(/```json\s?([\s\S]*?)```/g, "$1")
    .replace(/```\s?([\s\S]*?)```/g, "$1")
    .trim();
  const start = cleaned.indexOf("{");
  const startArr = cleaned.indexOf("[");
  const first =
    start !== -1 && startArr !== -1
      ? Math.min(start, startArr)
      : start !== -1
        ? start
        : startArr;
  if (first === -1) throw new Error("JSON não encontrado.");
  let jsonStr = cleaned.substring(first).trim();

  // Alguns modelos devolvem texto/close tags depois do JSON. Recorta o
  // objeto/array balanceado antes de tentar o parse.
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = 0; i < jsonStr.length; i++) {
    const ch = jsonStr[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end >= 0) jsonStr = jsonStr.substring(0, end + 1);

  // Repara um erro comum do modelo: propriedade sem aspas ("Cohort").
  jsonStr = jsonStr.replace(
    /,\s*(?:Cohort|cohort)\s*:\s*"(?:[^"\\]|\\.)*"/g,
    "",
  );

  try {
    return JSON.parse(jsonStr);
  } catch (e) {}

  // Basic recovery for truncated JSON (simplified version of the server one)
  let current = jsonStr.replace(/[,:\[\{\" \n\r\t]+$/, "");
  for (let i = 0; i < 20; i++) {
    try {
      let attempt = current;
      if ((attempt.match(/"/g) || []).length % 2 !== 0) attempt += '"';
      const ob = (attempt.match(/\{/g) || []).length,
        cb = (attempt.match(/\}/g) || []).length;
      const ok = (attempt.match(/\[/g) || []).length,
        ck = (attempt.match(/\]/g) || []).length;
      if (ok > ck) attempt += "]".repeat(ok - ck);
      if (ob > cb) attempt += "}".repeat(ob - cb);
      return JSON.parse(attempt);
    } catch (e) {
      const last = Math.max(
        current.lastIndexOf(","),
        current.lastIndexOf("["),
        current.lastIndexOf("{"),
        current.lastIndexOf(":"),
      );
      if (last <= 0) break;
      current = current
        .substring(0, last)
        .trim()
        .replace(/[,:]+$/, "")
        .trim();
    }
  }
  throw new Error("Falha ao parsear JSON da IA.");
}
