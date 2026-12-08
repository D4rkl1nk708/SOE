import { describe, expect, it } from "vitest";
import {
  appendRecado,
  hasRecado,
  makeRecadoMessage,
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
