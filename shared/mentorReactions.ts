/**
 * Reações de emoji às mensagens do Mentor (aluno e Mentor, uma por ator).
 *
 * Fonte única da allowlist e das regras puras: UI, servidor, celular e
 * merge usam estas funções, então os dois lados validam e interpretam
 * igual. Nada aqui persiste — quem grava é o storage de cada lado.
 */
import type { MentorMessageReactions, MentorReaction } from "./types";

export type { MentorMessageReactions, MentorReaction };

/** Allowlist curta: é isto que a UI oferece e o que os dois lados aceitam. */
export const MENTOR_REACTION_EMOJIS = [
  "❤️",
  "👍",
  "👎",
  "😂",
  "😮",
  "😢",
  "🔥",
  "👏",
  "🙏",
  "💪",
  "🎯",
  "👀",
] as const;

export type MentorReactionEmoji = (typeof MENTOR_REACTION_EMOJIS)[number];

export type MentorReactionActor = "user" | "mentor";

export function isMentorReactionEmoji(
  value: unknown,
): value is MentorReactionEmoji {
  return (
    typeof value === "string" &&
    (MENTOR_REACTION_EMOJIS as readonly string[]).includes(value)
  );
}

/**
 * Emoji canônico da allowlist ou null. Aceita a variante sem seletor de
 * apresentação do coração ("❤" → "❤️"), que é como o modelo costuma
 * emitir; qualquer outra string é rejeitada (nunca string livre).
 */
export function normalizeMentorReactionEmoji(
  value: unknown,
): MentorReactionEmoji | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (isMentorReactionEmoji(trimmed)) return trimmed;
  if (trimmed === "❤") return "❤️";
  return null;
}

export function mentorReactionInvalidMessage(value: unknown): string {
  return `Emoji de reação inválido: ${JSON.stringify(String(value ?? ""))}. Use um destes: ${MENTOR_REACTION_EMOJIS.join(" ")}`;
}

/**
 * Aplica a reação de um ator (emoji válido ou null = remover) e devolve o
 * novo objeto de reações, sem mutar o anterior. A remoção grava o
 * tombstone `{ emoji: null, at }` para o merge saber quando ela aconteceu.
 */
export function applyMentorReaction(
  reactions: MentorMessageReactions | null | undefined,
  actor: MentorReactionActor,
  emoji: string | null,
  at: number = Date.now(),
): MentorMessageReactions {
  const canonical = emoji === null ? null : normalizeMentorReactionEmoji(emoji);
  if (emoji !== null && !canonical) {
    throw new Error(mentorReactionInvalidMessage(emoji));
  }
  return {
    ...(reactions ?? {}),
    [actor]: { emoji: canonical, at },
  };
}

/** Entrada saneada de um ator, ou undefined se ausente/inválida. */
function sanitizeReactionEntry(value: unknown): MentorReaction | undefined {
  if (!value || typeof value !== "object") return undefined;
  const entry = value as { emoji?: unknown; at?: unknown };
  const at = Number(entry.at);
  if (!Number.isFinite(at)) return undefined;
  if (entry.emoji === null) return { emoji: null, at };
  const emoji = normalizeMentorReactionEmoji(entry.emoji);
  if (!emoji) return undefined;
  return { emoji, at };
}

/**
 * Une as reações de dois lados (merge PC ↔ celular) por ator:
 * last-write-wins pelo `at`, tombstone vence se for mais novo, ator que
 * só existe de um lado é preservado. Empate de `at` mantém o primeiro
 * lado (estável/idempotente). Entradas fora da allowlist são descartadas.
 * Devolve undefined quando nenhum ator tem entrada (mensagem limpa).
 */
export function mergeMentorReactions(
  a: MentorMessageReactions | null | undefined,
  b: MentorMessageReactions | null | undefined,
): MentorMessageReactions | undefined {
  const merged: MentorMessageReactions = {};
  for (const actor of ["user", "mentor"] as const) {
    const fromA = sanitizeReactionEntry(a?.[actor]);
    const fromB = sanitizeReactionEntry(b?.[actor]);
    const winner =
      fromA && fromB ? (fromB.at > fromA.at ? fromB : fromA) : (fromA ?? fromB);
    if (winner) merged[actor] = winner;
  }
  return merged.user || merged.mentor ? merged : undefined;
}

/**
 * Extrai o bloco de comando [REACT]emoji[/REACT] da resposta do Mentor.
 *
 * Devolve o texto visível SEM nenhum bloco (fechado, múltiplo, caixa
 * baixa, com espaços, `[REACT:emoji]`, sem fechamento no fim ou só o
 * fechamento solto) e o primeiro emoji válido da allowlist, ou null.
 * Emoji fora da allowlist é descartado em silêncio, mas o bloco sai do
 * texto do mesmo jeito. No máximo uma reação por resposta.
 */
export function parseMentorReactBlocks(text: string): {
  text: string;
  emoji: MentorReactionEmoji | null;
} {
  const source = String(text ?? "");
  if (!/react/i.test(source)) return { text: source, emoji: null };

  let emoji: MentorReactionEmoji | null = null;
  let stripped = false;
  const consider = (inner: string) => {
    stripped = true;
    if (emoji) return;
    const direct = normalizeMentorReactionEmoji(inner);
    if (direct) {
      emoji = direct;
      return;
    }
    // Bloco com texto junto ("🔥 parabéns"): vale o primeiro emoji válido.
    for (const candidate of MENTOR_REACTION_EMOJIS) {
      if (inner.includes(candidate)) {
        emoji = candidate;
        return;
      }
    }
    if (inner.includes("❤")) emoji = "❤️";
  };

  let visible = source
    .replace(
      /\[\s*REACT\s*\]([\s\S]*?)\[\s*\/\s*REACT\s*\]/gi,
      (_block, inner: string) => {
        consider(inner);
        return "";
      },
    )
    .replace(/\[\s*REACT\s*[:=]\s*([^\]]*)\]/gi, (_block, inner: string) => {
      consider(inner);
      return "";
    })
    .replace(/\[\s*\/\s*REACT\s*\]/gi, () => {
      stripped = true;
      return "";
    })
    .replace(/\[\s*REACT\s*\]\s*([^\s\[]+)?/gi, (_block, inner?: string) => {
      // Sem fechamento: só consome o token se ele for emoji; palavra
      // comum depois do marcador continua sendo texto visível.
      if (inner && /\p{Extended_Pictographic}|❤/u.test(inner)) {
        consider(inner);
        return "";
      }
      stripped = true;
      return inner ?? "";
    });

  if (!stripped) return { text: source, emoji: null };
  visible = visible
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/(?<=\S) {2,}(?=\S)/g, " ")
    .trim();
  return { text: visible, emoji };
}

/**
 * Bloco de prompt das reações, idêntico no servidor e no celular
 * (paridade por construção: os dois interpolam esta mesma string).
 */
export function mentorReactionsPromptBlock(): string {
  return [
    "REAÇÕES DE EMOJI (nas mensagens da conversa):",
    '- No histórico, "[reação do aluno: 👍]" depois de uma fala é o sinal do aluno sobre aquela fala; "[reação sua: 🔥]" é uma reação que você já deixou. A reação diz como ele recebeu aquilo: responda naturalmente ao sentimento, sem narrar mecanicamente a reação, salvo se ela for o assunto.',
    "- Você pode reagir à mensagem atual do aluno incluindo no máximo 1 bloco [REACT]emoji[/REACT] na sua resposta, só com motivo genuíno (acerto, esforço, humor, alívio). Nem toda mensagem merece reação. Nunca reaja em crise ou erro grave, salvo ❤️ de acolhimento.",
    `- Emojis permitidos: ${MENTOR_REACTION_EMOJIS.join(" ")}. O bloco é removido do texto visível; não o mencione nem o explique.`,
  ].join("\n");
}
