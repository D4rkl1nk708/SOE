/** @vitest-environment node */
/**
 * Sem teto/disjuntor (ordem do dono): nenhum texto que o aluno lê promete
 * trava de quantidade, e a constante legada vale infinito. O prompt nasce
 * do registro de capacidades, no servidor e no celular.
 */
import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { MENTOR_DAILY_CAP_HARD } from "../shared/mentorPolicy";

const root = path.resolve(import.meta.dirname, "..");
const FILES = [
  "client/src/lib/localDb.ts", // prompt do chat no celular
  "server/mentorRouter.ts", // prompt do chat no servidor
  "client/src/pages/Profile.tsx", // texto que o aluno lê no perfil
];

describe("sem disjuntor nem teto no texto do aluno", () => {
  it("a constante legada é infinita: não há disjuntor", () => {
    expect(MENTOR_DAILY_CAP_HARD).toBe(Number.POSITIVE_INFINITY);
  });

  it("nenhum texto fixa o disjuntor em número (trava/disjuntor de N)", () => {
    const offenders: string[] = [];
    for (const relative of FILES) {
      const source = fs.readFileSync(path.join(root, relative), "utf8");
      const lines = source.split("\n");
      lines.forEach((line, index) => {
        // "trava de 8", "trava técnica de 8", "disjuntor de 12"...
        // Com a interpolação o texto tem `${`, e isso não casa aqui.
        if (/\b(?:trava|disjuntor)\b[^\n]{0,40}?\bde\s+\d/i.test(line)) {
          offenders.push(`${relative}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("o texto do prompt nasce do registro de capacidades, sem teto de produto", () => {
    const localDb = fs.readFileSync(
      path.join(root, "client/src/lib/localDb.ts"),
      "utf8",
    );
    const server = fs.readFileSync(
      path.join(root, "server/mentorRouter.ts"),
      "utf8",
    );
    const profile = fs.readFileSync(
      path.join(root, "client/src/pages/Profile.tsx"),
      "utf8",
    );

    expect(localDb).toContain('mentorCapabilitiesPromptBlock("android")');
    expect(server).toContain("mentorCapabilitiesPromptBlock(");
    expect(profile).not.toContain("Recados do Mentor por dia");
    expect(profile).not.toContain("mentorDailyCap");
    for (const source of [localDb, server]) {
      expect(source).not.toContain("1 a 12");
      expect(source).not.toContain("1 a 3 recados");
    }
  });

  it("não há log de disjuntor: quantidade não cala", () => {
    for (const relative of [
      "client/src/lib/localDb.ts",
      "server/mentorRouter.ts",
    ]) {
      const source = fs.readFileSync(path.join(root, relative), "utf8");
      expect(source).not.toContain("MENTOR_DAILY_CAP_HARD");
      expect(source).not.toContain("recados no dia local atingido");
      expect(source).not.toContain("recados em 24h atingido");
    }
  });
});
