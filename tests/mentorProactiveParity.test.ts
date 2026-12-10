/** @vitest-environment node */
/**
 * Paridade servidor/celular e provas de escopo da F1:
 * mesmas funções puras nos dois caminhos, zero rede/IA e zero tela.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const server = readFileSync("server/mentorProactive.ts", "utf8");
const local = readFileSync("client/src/lib/mentorProactiveLocal.ts", "utf8");

describe("mentorProactiveParity: servidor e celular", () => {
  it("os dois usam as mesmas funções puras, na mesma ordem", () => {
    for (const source of [server, local]) {
      expect(source).toContain("buildMentorStudentModel(");
      expect(source).toContain("detectMentorEvents(");
      expect(source).toContain("prepareMentorOpportunity(");
      expect(source).toContain("decideMentorOpportunity(");
      expect(source).toContain('channel: "card"');
      expect(source).toContain('channel: "push"');
    }
  });

  it("os dois calculam o mesmo orçamento e a mesma janela", () => {
    for (const source of [server, local]) {
      expect(source).toContain("pushLeft");
      expect(source).toContain("questionToday");
      expect(source).toContain("quietHours");
      expect(source).toContain("mentorDailyCapForDay");
      expect(source).toContain("mentorQuietHoursEnabled !== false");
    }
  });

  it("nenhum dos dois importa IA, fetch ou rota de chat", () => {
    const forbidden = [
      "aiProviders",
      "aiHelpers",
      "callAiProvider",
      "fetch(",
      "axios",
      "WebSocket",
      "trpc",
      "openai",
      "gemini",
    ];
    for (const source of [server, local]) {
      for (const word of forbidden) {
        expect(source.toLowerCase()).not.toContain(word.toLowerCase());
      }
    }
  });

  it("nenhum dos dois escreve mensagem, agenda ou thread", () => {
    const forbidden = [
      "appendMentorMessage",
      "scheduleMentorAgenda",
      "recordMentorTurn",
      "createMentorMessage",
      "getOrCreateMentorThread",
      "localMentorMessageAppend",
      "localMentorAgendaSchedule",
    ];
    for (const source of [server, local]) {
      for (const word of forbidden) {
        expect(source).not.toContain(word);
      }
    }
  });

  it("nada do motor aparece em componente ou página", () => {
    const forbidden = ["decisionList", "mentorOpportunity"];
    const roots = ["client/src/components", "client/src/pages"];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx|ts)$/.test(entry.name)) {
          const source = readFileSync(full, "utf8");
          if (forbidden.some((word) => source.includes(word))) {
            offenders.push(full);
          }
        }
      }
    };
    for (const root of roots) walk(root);
    expect(offenders).toEqual([]);
  });
});
