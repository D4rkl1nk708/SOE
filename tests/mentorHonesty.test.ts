/** @vitest-environment node */
/**
 * Fala honesta: o prompt nasce do registro de capacidades. Electron e web não
 * podem mencionar aviso fora do app; Android menciona a notificação com as
 * quatro condições reais.
 */
import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  MENTOR_CAPABILITIES,
  capabilityAvailable,
  capabilityClaim,
  mentorCapabilitiesPromptBlock,
  mentorCapabilitiesUiText,
} from "@shared/mentorCapabilities";

const root = path.resolve(import.meta.dirname, "..");
const FALSE_WORDS = /\b(notifica(?:ção|cao|r)|app fechado|som|badge)\b/i;

describe("fala honesta por plataforma", () => {
  it("Electron e web não geram vocabulário de aviso fora do app", () => {
    for (const platform of ["electron", "web"] as const) {
      const prompt = mentorCapabilitiesPromptBlock(platform);
      expect(FALSE_WORDS.test(prompt), `${platform}: ${prompt}`).toBe(false);
      expect(capabilityAvailable("push_outside_app", platform)).toBe(false);
      expect(capabilityClaim("push_outside_app", platform)).toBeNull();
    }
  });

  it("Android gera a notificação condicionada às quatro condições", () => {
    const prompt = mentorCapabilitiesPromptBlock("android");
    expect(prompt).toContain("notificação");
    expect(prompt).toContain("app fechado");
    expect(prompt).toContain("app nativo");
    expect(prompt).toContain("chave de IA");
    expect(prompt).toContain("permissão");
    expect(prompt).toContain("pelo menos um sinal com dado");
    // Fase 0: nenhuma promessa de horário; a válvula é a pausa do dono.
    expect(prompt).not.toContain("22h");
    expect(prompt).toContain("pausar você por 1, 7 ou 30 dias");
  });

  it("badge e limite diário estão declarados como falsos", () => {
    for (const key of ["badge", "daily_limit"] as const) {
      const row = MENTOR_CAPABILITIES.find((item) => item.key === key)!;
      expect(row.available).toBe(false);
      for (const platform of ["android", "electron", "web"] as const) {
        expect(row.platforms[platform]).toBe(false);
        expect(row.claim[platform]).toBeNull();
      }
    }
  });

  it("os textos de tela não prometem aprovação, nota ou prazo", () => {
    for (const platform of ["android", "electron", "web"] as const) {
      const text = mentorCapabilitiesUiText(platform);
      expect(text).not.toMatch(/aprova|nota|prazo de aprendiz/i);
    }
  });

  it("o prompt do servidor e o do celular usam o registro", () => {
    const server = fs.readFileSync(
      path.join(root, "server/mentorRouter.ts"),
      "utf8",
    );
    const local = fs.readFileSync(
      path.join(root, "client/src/lib/localDb.ts"),
      "utf8",
    );
    expect(server).toContain("mentorCapabilitiesPromptBlock(");
    expect(local).toContain('mentorCapabilitiesPromptBlock("android")');
    for (const source of [server, local]) {
      expect(source).not.toContain("acesso completo e irrestrito");
      expect(source).not.toContain("1 a 3 recados");
      expect(source).not.toContain("1 a 12");
    }
  });

  it("o Perfil perdeu o 1 a 12 e o changelog não afirma silêncio global", () => {
    const profile = fs.readFileSync(
      path.join(root, "client/src/pages/Profile.tsx"),
      "utf8",
    );
    expect(profile).not.toContain("Recados do Mentor por dia");
    expect(profile).not.toContain("mentorDailyCap");
    // Fase 0: o Perfil troca "silêncio entre 22h e 7h" pela pausa do dono.
    expect(profile).not.toContain("22h");
    expect(profile).toContain("Pausar o Mentor");
    expect(profile).toContain("mentorPausedUntil");
    expect(profile).toContain("mentorCapabilitiesUiText(");

    const changelog = fs.readFileSync(
      path.join(root, "client/src/constants/changelog.ts"),
      "utf8",
    );
    expect(changelog).not.toContain("Nada de notificação, som ou badge");
    expect(changelog).toContain("No computador e no navegador");
    expect(changelog).toContain("No Android, o aviso fora do app");
  });
});
