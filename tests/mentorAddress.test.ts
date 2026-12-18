import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decayFacts,
  factFromAddressRequest,
  findInventedVocatives,
  mentorAddressAck,
  mentorAddressFromFacts,
  mentorAddressPromptBlock,
  mergeFacts,
  parseMentorAddressRequest,
  stripInventedVocative,
  type MentorFact,
} from "@shared/mentorMemory";
import { findCliches } from "@shared/mentorPolicy";
import { mentorIntentFallback, mentorIntentPrompt } from "@shared/mentorWeek";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");

function factFrom(message: string, now = NOW) {
  const request = parseMentorAddressRequest(message);
  if (!request) throw new Error(`sem pedido em: ${message}`);
  return factFromAddressRequest(request, now);
}

describe("forma de tratamento: pedido explícito no chat", () => {
  it("reconhece as formas de pedir, com variantes que o aluno nunca escreveu aqui", () => {
    expect(parseMentorAddressRequest("me chama de Patrick")).toEqual({
      type: "set",
      name: "Patrick",
      standalone: true,
    });
    expect(
      parseMentorAddressRequest("pode me chamar de Pat, por favor"),
    ).toEqual({ type: "set", name: "Pat", standalone: true });
    expect(
      parseMentorAddressRequest("quero que você me chame de Maria Clara"),
    ).toMatchObject({ type: "set", name: "Maria Clara" });
    expect(
      parseMentorAddressRequest("mentor, me trata por senhor"),
    ).toMatchObject({ type: "set", name: "senhor" });
    expect(
      parseMentorAddressRequest("prefiro ser chamado de Rafa"),
    ).toMatchObject({ type: "set", name: "Rafa" });
    expect(
      parseMentorAddressRequest("me chama de Bia e me ajuda com crase depois"),
    ).toMatchObject({ type: "set", standalone: false });
  });

  it("reconhece remoção e troca, com o pedido mais recente vencendo", () => {
    expect(
      parseMentorAddressRequest("não me chama de Arquiteto"),
    ).toMatchObject({
      type: "clear",
      rejected: "Arquiteto",
      standalone: true,
    });
    expect(
      parseMentorAddressRequest("para de me chamar de campeão"),
    ).toMatchObject({ type: "clear", rejected: "campeão" });
    expect(parseMentorAddressRequest("sem apelido, por favor")).toMatchObject({
      type: "clear",
      standalone: true,
    });
    expect(
      parseMentorAddressRequest(
        "não me chama de Arquiteto, me chama de Patrick",
      ),
    ).toMatchObject({ type: "set", name: "Patrick", standalone: true });
    expect(
      parseMentorAddressRequest("me chama de Patrick. Não, sem vocativo."),
    ).toMatchObject({ type: "clear" });
  });

  it("não confunde conteúdo de estudo nem pedido de retorno com vocativo", () => {
    expect(
      parseMentorAddressRequest("me chama de volta quando terminar"),
    ).toBeNull();
    expect(parseMentorAddressRequest("não me chama de madrugada")).toBeNull();
    expect(
      parseMentorAddressRequest("me chama quando acabar o simulado"),
    ).toBeNull();
    expect(
      parseMentorAddressRequest(
        "o arquiteto de software projeta sistemas distribuídos",
      ),
    ).toBeNull();
    expect(parseMentorAddressRequest("meu nome é Patrick")).toBeNull();
  });
});

describe("forma de tratamento: persistência como fato durável", () => {
  it("pedido vira fato e é lido de volta; remoção volta ao sem-vocativo", () => {
    let facts = mergeFacts([], [factFrom("me chama de Patrick")], NOW);
    expect(mentorAddressFromFacts(facts as MentorFact[])).toBe("Patrick");

    facts = mergeFacts(
      facts,
      [factFrom("não me chama de Patrick", NOW + 1000)],
      NOW + 1000,
    );
    expect(mentorAddressFromFacts(facts as MentorFact[])).toBeNull();
    // A remoção fica gravada como sentinela, não como ausência do fato.
    expect(facts).toHaveLength(1);
    expect(facts[0].value).toBe("sem vocativo");
  });

  it("fato antigo de outro aparelho não ressuscita a forma recusada", () => {
    const cleared = mergeFacts(
      [],
      [factFrom("sem apelido", NOW + 60_000)],
      NOW + 60_000,
    );
    const merged = mergeFacts(
      cleared,
      [factFrom("me chama de Chefe", NOW)],
      NOW,
    );
    expect(mentorAddressFromFacts(merged as MentorFact[])).toBeNull();
  });

  it("a preferência não decai com o tempo", () => {
    const facts = mergeFacts(
      [],
      [factFrom("me chama de Patrick")],
      NOW,
    ) as MentorFact[];
    const later = decayFacts(facts, NOW + 365 * 24 * 60 * 60 * 1000);
    expect(mentorAddressFromFacts(later)).toBe("Patrick");
  });

  it("confirmação determinística usa a forma pedida ou o sem-vocativo", () => {
    expect(
      mentorAddressAck(parseMentorAddressRequest("me chama de Pat")!),
    ).toBe("Certo, chamo você de Pat.");
    expect(
      mentorAddressAck(parseMentorAddressRequest("não me chama de Arquiteto")!),
    ).toBe("Certo, falo com você sem vocativo.");
  });
});

describe("forma de tratamento: prompt, recado e fallback sem apelido padrão", () => {
  it("o bloco padrão manda segunda pessoa sem vocativo, sem citar apelido", () => {
    const block = mentorAddressPromptBlock(null);
    expect(block).toContain("sem vocativo");
    expect(block).toContain("segunda pessoa");
    expect(block).not.toMatch(/arquiteto|campeão|guerreiro/i);
  });

  it("o bloco com preferência manda usar só a forma pedida", () => {
    const block = mentorAddressPromptBlock("Patrick");
    expect(block).toContain('"Patrick"');
    expect(block).toContain("sem inventar apelido");
  });

  it("o prompt do recado proativo carrega a regra nos dois casos", () => {
    const base = {
      intent: "revisao_vencida" as const,
      dayOffset: 0,
      data: { pendingRevisions: 3 },
    };
    expect(mentorIntentPrompt(base)).toContain("sem vocativo");
    expect(mentorIntentPrompt({ ...base, address: "Patrick" })).toContain(
      '"Patrick"',
    );
  });

  it("os fallbacks determinísticos não abrem com vocativo", () => {
    const data = {
      pendingRevisions: 3,
      daysToExam: 10,
      weakDisciplines: [
        { name: "Português", accuracy: 40, questionsResolved: 20 },
      ],
    };
    for (const intent of ["revisao_vencida", "prova_proxima"] as const) {
      for (const formato of ["relatorio", "conversa"] as const) {
        const text = mentorIntentFallback(intent, data, formato);
        if (text) expect(findInventedVocatives(text)).toEqual([]);
      }
    }
  });

  it("o guard do recado barra vocativo inventado e isenta a forma pedida", () => {
    const text = "Arquiteto, você tem 3 revisões vencidas. Comece por elas.";
    expect(findCliches(text, { data: { pendingRevisions: 3 } })).toContain(
      "Arquiteto",
    );
    const asked = {
      data: { pendingRevisions: 3 },
      facts: [
        {
          kind: "preference",
          key: "forma_de_tratamento",
          value: "chamar de Arquiteto",
        },
      ],
    };
    expect(findCliches(text, asked)).not.toContain("Arquiteto");
  });

  it("conteúdo de estudo com a profissão não é vocativo", () => {
    expect(
      findInventedVocatives(
        "O arquiteto de software projeta o sistema antes do código.",
      ),
    ).toEqual([]);
    expect(
      stripInventedVocative(
        "O arquiteto de software projeta o sistema antes do código.",
      ),
    ).toContain("arquiteto de software");
  });

  it("a resposta do chat perde o vocativo inventado da abertura", () => {
    expect(stripInventedVocative("Arquiteto, suas revisões venceram.")).toBe(
      "Suas revisões venceram.",
    );
    expect(stripInventedVocative("Olá, campeão! Vamos ao plano.")).toBe(
      "Olá! Vamos ao plano.",
    );
    expect(
      stripInventedVocative("Patrick, suas revisões venceram.", "Patrick"),
    ).toBe("Patrick, suas revisões venceram.");
  });
});

describe("forma de tratamento: paridade servidor e Dexie", () => {
  it("os dois caminhos de chat registram o pedido e injetam a regra", () => {
    const server = readFileSync("server/mentorRouter.ts", "utf8");
    const local = readFileSync("client/src/lib/localDb.ts", "utf8");
    for (const source of [server, local]) {
      expect(source).toContain("parseMentorAddressRequest(input.message)");
      expect(source).toContain("factFromAddressRequest(addressRequest)");
      expect(source).toContain("mentorAddressPromptBlock(");
      expect(source).toContain("stripInventedVocative(");
    }
  });

  it("nenhum prompt do Mentor se apresenta com o título que virava vocativo", () => {
    const server = readFileSync("server/mentorRouter.ts", "utf8");
    expect(server).not.toMatch(/Arquiteto (?:de Aprendizagem|Estratégico)/);
  });
});
