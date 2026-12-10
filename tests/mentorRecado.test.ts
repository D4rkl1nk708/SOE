import { describe, expect, it } from "vitest";
import {
  appendRecado,
  hasRecado,
  makeRecadoMessage,
  MENTOR_NOTIFICATION_MAX_CHARS,
  mentorNotificationBody,
  type MentorSessionLike,
} from "@shared/mentorRecado";

const recado = {
  recadoId: 7001,
  title: "Mentor SOE",
  body: "Hoje são 4 revisões; 2 de Direito Administrativo, revisão #3 e #4.",
  at: 1767225600000,
};

function baseSession(): MentorSessionLike[] {
  return [
    {
      id: "default",
      title: "Nova Conversa",
      messages: [{ role: "user", content: "bom dia" }],
      createdAt: 1,
    },
  ];
}

describe("mentorRecado: recado da notificação entra na conversa", () => {
  it("anexa como mensagem do mentor com id rastreável", () => {
    const result = appendRecado(baseSession(), "default", recado);
    expect(result.appended).toBe(true);
    expect(result.sessions[0].messages).toHaveLength(2);
    const last = result.sessions[0].messages[1];
    expect(last.role).toBe("assistant");
    expect(last.content).toBe(recado.body);
    expect(last.recadoId).toBe(7001);
    expect(last.source).toBe("recado");
  });

  it("não duplica o mesmo recado (idempotência por recadoId)", () => {
    const first = appendRecado(baseSession(), "default", recado);
    const second = appendRecado(first.sessions, "default", recado);
    expect(second.appended).toBe(false);
    expect(second.sessions[0].messages).toHaveLength(2);
  });

  it("deduplica mesmo em outra conversa do aluno", () => {
    const sessions: MentorSessionLike[] = [
      { id: "a", title: "A", messages: [], createdAt: 1 },
      { id: "b", title: "B", messages: [], createdAt: 2 },
    ];
    const first = appendRecado(sessions, "a", recado);
    expect(hasRecado(first.sessions, 7001)).toBe(true);
    const second = appendRecado(first.sessions, "b", recado);
    expect(second.appended).toBe(false);
    expect(second.sessions[1].messages).toHaveLength(0);
  });

  it("cria a conversa quando o aluno nunca abriu o Mentor", () => {
    const result = appendRecado([], "", recado);
    expect(result.appended).toBe(true);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0].messages[0].content).toBe(recado.body);
    expect(result.activeSessionId).toBe(result.sessions[0].id);
  });

  it("recado vazio ou sem id não entra (guard contra frase sem conteúdo)", () => {
    expect(
      appendRecado(baseSession(), "default", { recadoId: 0, body: "x" })
        .appended,
    ).toBe(false);
    expect(
      appendRecado(baseSession(), "default", { recadoId: 9, body: "   " })
        .appended,
    ).toBe(false);
    expect(makeRecadoMessage(recado).content.length).toBeGreaterThan(10);
  });
});

describe("mentorRecado: corpo curto da notificação", () => {
  it("texto curto passa igual", () => {
    const text = "Faltam 5 dias para a prova. Comece por Crase.";
    expect(mentorNotificationBody(text)).toBe(text);
  });

  it("preserva o gancho e o convite, cortando o meio", () => {
    const text =
      "Você tem 8970 revisões vencidas e não cabem hoje. " +
      "O meio deste recado só existe para empurrar o texto além do limite da notificação e testar o corte do miolo. " +
      "Quer começar por Crase?";
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(MENTOR_NOTIFICATION_MAX_CHARS);
    expect(body.startsWith("Você tem 8970 revisões vencidas")).toBe(true);
    expect(body.endsWith("Quer começar por Crase?")).toBe(true);
    expect(body).not.toContain("empurrar o texto");
  });

  it("nunca parte um número pela metade", () => {
    const text = `${"a".repeat(100)}. ${"9".repeat(200)}`;
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(MENTOR_NOTIFICATION_MAX_CHARS);
    expect(body).not.toMatch(/9+…$/);
  });

  it("teto configurável nunca desce abaixo do mínimo útil", () => {
    const body = mentorNotificationBody("Faltam 5 dias. Quer começar?", 10);
    expect(body.length).toBeLessThanOrEqual(40);
  });
});

// ─── Segunda rodada: última frase intocável e número na borda (B3) ──────────

describe("mentorRecado: corpo curto não perde a pergunta (B3)", () => {
  it("preserva a última frase inteira mesmo com gancho longo", () => {
    const text = `${"g".repeat(170)}. Quer começar por Crase?`;
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(180);
    expect(body.endsWith("Quer começar por Crase?")).toBe(true);
  });

  it("não parte 8.970 colado na borda do corte", () => {
    const text = `${"a".repeat(176)}8.970 revisões depois`;
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(180);
    expect(body).not.toMatch(/8[.,]?9?…$/);
    expect(body).not.toMatch(/\d…$/);
  });

  it("não parte decimal nem percentual na borda", () => {
    for (const number of ["8.970", "32%", "250 min"]) {
      const text = `${"a".repeat(178)}${number} de hoje`;
      const body = mentorNotificationBody(text);
      expect(body.length).toBeLessThanOrEqual(180);
      expect(body).not.toMatch(/\d…$/);
      expect(body).not.toMatch(/[.,]…$/);
    }
  });
});

describe("mentorRecado: milhar não vira fim de frase (B3)", () => {
  it("8.970 inteiro no meio e pergunta preservada", () => {
    const text =
      "Você tem 8.970 revisões vencidas e não cabem hoje, então o recorte do dia precisa vir antes de qualquer total. " +
      "Quer começar por Crase?";
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(180);
    expect(body).toContain("8.970");
    expect(body.endsWith("Quer começar por Crase?")).toBe(true);
  });
});

describe("mentorRecado: frase única longa mantém a pergunta (B3f)", () => {
  it("240 caracteres em uma frase só terminam com a pergunta", () => {
    const text =
      "Quando voce olhar a fila de hoje e separar o que realmente cabe no tempo que sobrou depois do trabalho, " +
      "o melhor caminho e comecar pelo topico que mais caiu e deixar o resto para amanha, entao me diz se voce prefere comecar por Crase agora?";
    expect(text.length).toBeGreaterThan(200);
    expect((text.match(/[.!?]/g) ?? []).length).toBe(1);
    const body = mentorNotificationBody(text);
    expect(body.length).toBeLessThanOrEqual(180);
    expect(body.endsWith("comecar por Crase agora?")).toBe(true);
    expect(body).toContain("?");
  });
});
