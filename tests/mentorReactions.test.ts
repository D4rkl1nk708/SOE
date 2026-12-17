/** @vitest-environment node */
/**
 * Reações de emoji do Mentor: allowlist, [REACT], merge e histórico.
 * Regras puras de shared/mentorReactions — servidor e celular usam as
 * mesmas funções, então provar aqui prova os dois lados.
 */
import { describe, expect, it } from "vitest";
import {
  MENTOR_REACTION_EMOJIS,
  applyMentorReaction,
  isMentorReactionEmoji,
  mentorReactionsPromptBlock,
  mergeMentorReactions,
  normalizeMentorReactionEmoji,
  parseMentorReactBlocks,
} from "../shared/mentorReactions";
import { mentorHistoryLine } from "../shared/mentorClock";
import { smartMergeDatabases } from "../shared/merge";

describe("allowlist de reações", () => {
  it("é a lista curta combinada, sem string livre", () => {
    expect([...MENTOR_REACTION_EMOJIS]).toEqual([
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
    ]);
    for (const emoji of MENTOR_REACTION_EMOJIS) {
      expect(isMentorReactionEmoji(emoji)).toBe(true);
      expect(normalizeMentorReactionEmoji(emoji)).toBe(emoji);
    }
    for (const invalid of ["🦄", "👍👍", "legal", "", " 👍x", null, 42]) {
      expect(isMentorReactionEmoji(invalid)).toBe(false);
      expect(normalizeMentorReactionEmoji(invalid)).toBeNull();
    }
  });

  it("coração sem seletor de apresentação normaliza para ❤️", () => {
    expect(normalizeMentorReactionEmoji("❤")).toBe("❤️");
    expect(normalizeMentorReactionEmoji(" 🔥 ")).toBe("🔥");
  });

  it("apply grava uma por ator, remoção vira tombstone com data", () => {
    const reacted = applyMentorReaction(undefined, "user", "👍", 100);
    expect(reacted).toEqual({ user: { emoji: "👍", at: 100 } });

    const both = applyMentorReaction(reacted, "mentor", "🔥", 200);
    expect(both).toEqual({
      user: { emoji: "👍", at: 100 },
      mentor: { emoji: "🔥", at: 200 },
    });
    // Não muta o objeto anterior.
    expect(reacted).toEqual({ user: { emoji: "👍", at: 100 } });

    const removed = applyMentorReaction(both, "user", null, 300);
    expect(removed.user).toEqual({ emoji: null, at: 300 });
    expect(removed.mentor).toEqual({ emoji: "🔥", at: 200 });

    expect(() => applyMentorReaction(undefined, "user", "🦄", 1)).toThrow(
      /Emoji de reação inválido/,
    );
  });
});

describe("merge de reações (PC ↔ celular)", () => {
  it("une atores que só existem de um lado", () => {
    expect(
      mergeMentorReactions(
        { user: { emoji: "👍", at: 100 } },
        { mentor: { emoji: "🔥", at: 50 } },
      ),
    ).toEqual({
      user: { emoji: "👍", at: 100 },
      mentor: { emoji: "🔥", at: 50 },
    });
  });

  it("last-write-wins pelo at, nos dois sentidos", () => {
    expect(
      mergeMentorReactions(
        { user: { emoji: "👍", at: 100 } },
        { user: { emoji: "🎯", at: 200 } },
      )?.user,
    ).toEqual({ emoji: "🎯", at: 200 });
    expect(
      mergeMentorReactions(
        { user: { emoji: "🎯", at: 200 } },
        { user: { emoji: "👍", at: 100 } },
      )?.user,
    ).toEqual({ emoji: "🎯", at: 200 });
  });

  it("tombstone vence se mais novo e perde se mais antigo", () => {
    expect(
      mergeMentorReactions(
        { user: { emoji: "👍", at: 100 } },
        { user: { emoji: null, at: 200 } },
      )?.user,
    ).toEqual({ emoji: null, at: 200 });
    // Reagiu de novo depois de remover: o emoji novo ressuscita.
    expect(
      mergeMentorReactions(
        { user: { emoji: null, at: 100 } },
        { user: { emoji: "🔥", at: 200 } },
      )?.user,
    ).toEqual({ emoji: "🔥", at: 200 });
  });

  it("empate de at mantém o primeiro lado (idempotente)", () => {
    const a = { user: { emoji: "👍", at: 100 } };
    const b = { user: { emoji: "🎯", at: 100 } };
    expect(mergeMentorReactions(a, b)?.user).toEqual({
      emoji: "👍",
      at: 100,
    });
    expect(mergeMentorReactions(a, a)).toEqual(a);
  });

  it("descarta emoji fora da allowlist e entrada sem data", () => {
    expect(
      mergeMentorReactions(
        { user: { emoji: "👍", at: 100 } },
        { user: { emoji: "🦄", at: 999 } },
      )?.user,
    ).toEqual({ emoji: "👍", at: 100 });
    expect(mergeMentorReactions(undefined, undefined)).toBeUndefined();
    expect(
      mergeMentorReactions({ user: null }, { mentor: null }),
    ).toBeUndefined();
  });

  it("smartMerge une reações da mesma mensagem duplicada", () => {
    const thread = {
      id: 1,
      userId: 1,
      title: "Mentor",
      createdAt: "2026-12-15T12:00:00.000Z",
      updatedAt: "2026-12-15T12:00:00.000Z",
    };
    const message = {
      id: 1,
      userId: 1,
      threadId: 1,
      role: "assistant",
      content: "Boa! Você fechou o tópico.",
      createdAt: "2026-12-15T12:01:00.000Z",
    };
    const base = (reactions: unknown) =>
      ({
        users: [{ id: 1, openId: "aluno", settings: {} }],
        disciplines: [],
        topics: [],
        revisions: [],
        counters: {},
        mentorThread: [thread],
        mentorMessage: [{ ...message, reactions }],
      }) as any;

    const merged = smartMergeDatabases(
      base({ user: { emoji: "👍", at: 100 } }),
      base({
        user: { emoji: null, at: 200 },
        mentor: { emoji: "🔥", at: 150 },
      }),
      1,
    );
    expect(merged.mentorMessage).toHaveLength(1);
    expect(merged.mentorMessage[0].reactions).toEqual({
      user: { emoji: null, at: 200 },
      mentor: { emoji: "🔥", at: 150 },
    });
  });
});

describe("parse/strip do bloco [REACT]", () => {
  it("extrai o emoji e some com o bloco do texto visível", () => {
    expect(parseMentorReactBlocks("Boa demais! [REACT]🔥[/REACT]")).toEqual({
      text: "Boa demais!",
      emoji: "🔥",
    });
    expect(
      parseMentorReactBlocks("[REACT]👏[/REACT] Você fechou o tópico."),
    ).toEqual({ text: "Você fechou o tópico.", emoji: "👏" });
    expect(
      parseMentorReactBlocks("Isso! [REACT]🎯[/REACT] Segue assim."),
    ).toEqual({ text: "Isso! Segue assim.", emoji: "🎯" });
  });

  it("sem bloco, texto intacto e sem reação", () => {
    expect(parseMentorReactBlocks("Resposta normal.")).toEqual({
      text: "Resposta normal.",
      emoji: null,
    });
    expect(parseMentorReactBlocks("O React é uma biblioteca.")).toEqual({
      text: "O React é uma biblioteca.",
      emoji: null,
    });
  });

  it("no máximo uma: vale a primeira válida, todas somem", () => {
    const parsed = parseMentorReactBlocks(
      "Boa! [REACT]🔥[/REACT] [REACT]👍[/REACT] Continua.",
    );
    expect(parsed).toEqual({ text: "Boa! Continua.", emoji: "🔥" });
  });

  it("emoji fora da allowlist é descartado, mas o bloco some", () => {
    expect(parseMentorReactBlocks("Boa! [REACT]🦄[/REACT]")).toEqual({
      text: "Boa!",
      emoji: null,
    });
    // Inválida primeiro não bloqueia uma válida depois.
    expect(
      parseMentorReactBlocks("[REACT]🦄[/REACT] Boa! [REACT]💪[/REACT]"),
    ).toEqual({ text: "Boa!", emoji: "💪" });
  });

  it("malformados razoáveis também somem do texto visível", () => {
    const cases: Array<[string, string, string | null]> = [
      ["Boa! [react]🔥[/react]", "Boa!", "🔥"],
      ["Boa! [ REACT ] 🔥 [ / REACT ]", "Boa!", "🔥"],
      ["Boa! [REACT:🔥]", "Boa!", "🔥"],
      ["Boa! [REACT]🔥", "Boa!", "🔥"],
      ["Boa! [/REACT]", "Boa!", null],
      ["Boa! [REACT]❤[/REACT]", "Boa!", "❤️"],
      ["[REACT]🔥 parabéns[/REACT] Boa!", "Boa!", "🔥"],
    ];
    for (const [input, text, emoji] of cases) {
      expect(parseMentorReactBlocks(input)).toEqual({ text, emoji });
    }
  });

  it("palavra comum depois de [REACT] sem fechamento não é engolida", () => {
    expect(parseMentorReactBlocks("[REACT] Parabéns pelo acerto!")).toEqual({
      text: "Parabéns pelo acerto!",
      emoji: null,
    });
  });
});

describe("linha de histórico com reação", () => {
  const at = "2026-12-16T00:10:00.000Z";
  const tz = "America/Sao_Paulo";

  it("sufixos do aluno e do Mentor, nessa ordem", () => {
    expect(
      mentorHistoryLine("assistant", "Boa!", at, tz, {
        user: { emoji: "👍", at: 1 },
        mentor: { emoji: "🔥", at: 2 },
      }),
    ).toBe("[15/12 21:10] Mentor: Boa! [reação do aluno: 👍] [reação sua: 🔥]");
    expect(
      mentorHistoryLine("user", "acertei", at, tz, {
        mentor: { emoji: "👏", at: 2 },
      }),
    ).toBe("[15/12 21:10] Aluno: acertei [reação sua: 👏]");
  });

  it("tombstone, inválido e ausência não aparecem", () => {
    const plain = "[15/12 21:10] Mentor: Boa!";
    expect(mentorHistoryLine("assistant", "Boa!", at, tz)).toBe(plain);
    expect(
      mentorHistoryLine("assistant", "Boa!", at, tz, {
        user: { emoji: null, at: 3 },
      }),
    ).toBe(plain);
    expect(
      mentorHistoryLine("assistant", "Boa!", at, tz, {
        user: { emoji: "🦄", at: 3 },
      }),
    ).toBe(plain);
  });
});

describe("bloco de prompt das reações", () => {
  it("ensina o sinal, o bloco, o teto e a allowlist", () => {
    const block = mentorReactionsPromptBlock();
    expect(block).toContain("[reação do aluno: 👍]");
    expect(block).toContain("[reação sua: 🔥]");
    expect(block).toContain("sem narrar mecanicamente");
    expect(block).toContain("[REACT]emoji[/REACT]");
    expect(block).toContain("no máximo 1 bloco");
    expect(block).toContain("Nem toda mensagem merece reação");
    expect(block).toContain("crise ou erro grave");
    for (const emoji of MENTOR_REACTION_EMOJIS) {
      expect(block).toContain(emoji);
    }
  });
});
