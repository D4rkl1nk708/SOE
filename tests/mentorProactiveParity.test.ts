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
      expect(source).toContain("planMentorCycle(");
      expect(source).toContain("catalogPolicyData(");
      expect(source).toContain("candidateFactLites(");
      expect(source).toContain("candidateNumbers(");
      expect(source).toContain("assertRecado(");
      expect(source).toContain("decideMentorDelivery(");
      expect(source).toContain("mentorDeliverySkipReason(");
    }
  });

  it("os dois calculam o mesmo ritmo, silêncio e janela de 15 min", () => {
    for (const source of [server, local]) {
      expect(source).toContain("cycleDelivered");
      expect(source).toContain("15 * 60_000");
      // Fase 0: a pausa do dono vale nos dois, e o horário não vale em nenhum.
      expect(source).toContain("mentorPauseSkipReason(");
      expect(source).not.toContain("mentorQuietHoursEnabled");
      expect(source).not.toMatch(/quietHours|quiet_hours/);
      // Teto/gap/cooldown valem nos dois caminhos (diagnóstico v2.1: o card
      // furava o teto aprendido e o espaçamento que o plano respeitava).
      expect(source).toContain("mentorDailyCapForDay(");
      expect(source).toContain("mentorEffectiveDailyCap(");
      expect(source).toContain("MENTOR_BEAT_MIN_GAP_MS");
      expect(source).toContain("mentorIntentCooldowns(");
      expect(source).toContain("capOrGapReason");
      expect(source).not.toContain("pushDecision: push");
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

  it("os dois entregam pela mesma regra e guardam o mesmo estado", () => {
    for (const source of [server, local]) {
      expect(source).toContain("candidate.evidence");
      expect(source).toContain("mentorDeliverySkipReason(");
      expect(source).toContain("mentorOfferedToIgnore(");
      expect(source).toContain("assertRecado(");
      expect(source).toContain("decideMentorDelivery(");
      expect(source).toContain("catalogActionKind(");
      expect(source).toContain('state: "offered"');
      expect(source).toContain("skipReason: String(reason)");
    }
    expect(server).toContain("markMentorOpportunityOffered(");
    expect(local).toContain("localMentorOpportunityMarkOffered(");
    expect(server).toContain("appendMentorMessage(");
    expect(local).toContain("localMentorMessageAppend(");
    expect(server).toContain("recordMentorTurn(");
    expect(local).toContain("localMentorTurnRecord(");
  });

  it("nada do motor aparece em componente ou página", () => {
    const forbidden = ["decisionList", "mentorOpportunity"];
    // Exceção única e nomeada: o aluno precisa conseguir DESLIGAR o card de
    // sugestão (chave `mentorOpportunityDelivery` do settings), e essa chave é
    // lida/gravada na tela do Perfil. O que a regra protege continua proibido:
    // ler registro, decisão ou fila do motor dentro de componente ou página.
    const allowedSettingsKey = "mentorOpportunityDelivery";
    const stripAllowed = (source: string) =>
      source.split(allowedSettingsKey).join("chaveDeSettingsDoAluno");
    const roots = ["client/src/components", "client/src/pages"];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx|ts)$/.test(entry.name)) {
          const source = stripAllowed(readFileSync(full, "utf8"));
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
