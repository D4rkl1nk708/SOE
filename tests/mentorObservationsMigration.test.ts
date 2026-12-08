/** @vitest-environment node */
/**
 * 6.10.0: `mentorObservations` (array antigo, teto de 20 linhas em settings)
 * vira fato durável e sai do prompt.
 *
 * Prova: migra uma vez, preserva todo texto antigo, é idempotente, aguenta
 * array vazio/sujo e o prompt passa a ler só os fatos (nada de duplicar).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { factsToPromptLines } from "../shared/mentorMemory";
import { appRouter } from "../server/routers";

vi.mock("../server/aiProviders", () => ({
  callAiProvider: vi.fn(),
  callGeminiWithFallback: vi.fn(),
  normalizeApiKeys: vi.fn(() => []),
  resolveLocalAiConfig: vi.fn(() => null),
  setFallbackApiKeyResolver: vi.fn(),
  testAiKey: vi.fn(),
}));

let dir = "";
let userId = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-obs-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({
    openId: "aluno-observacoes",
    name: "Aluno",
  });
  const user = await storage.getUserByOpenId("aluno-observacoes");
  userId = user!.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe("migração de mentorObservations para mentorFact", () => {
  it("transforma cada observação em fato, preserva o texto e limpa o array", async () => {
    await storage.updateUserSettings(userId, {
      mentorObservations: [
        "2026-06-20: Vai prestar PF e trabalha até 18h",
        "Costuma errar controle de constitucionalidade",
        "2026-06-25: prefere revisar de manhã",
      ],
    } as any);

    const result = await storage.migrateMentorObservationsToFacts(userId);
    expect(result.migrated).toBe(3);
    expect(result.cleared).toBe(true);

    const facts = await storage.listMentorFacts(userId);
    expect(facts).toHaveLength(3);
    const values = facts.map((fact) => fact.value);
    expect(values).toContain("Vai prestar PF e trabalha até 18h");
    expect(values).toContain("Costuma errar controle de constitucionalidade");
    expect(values).toContain("prefere revisar de manhã");
    expect(facts.every((fact) => fact.source === "mentor_observation")).toBe(
      true,
    );

    // "Costuma" é padrão; o resto é acontecimento.
    const pattern = facts.find((fact) => fact.value.includes("Costuma errar"));
    expect(pattern?.kind).toBe("pattern");

    // O array antigo saiu: nada fica inflando o prompt duas vezes.
    expect(await storage.getMentorObservations(userId)).toEqual([]);
  });

  it("é idempotente: rodar de novo não duplica nem mexe no que já existe", async () => {
    await storage.updateUserSettings(userId, {
      mentorObservations: ["2026-06-20: vai prestar PF"],
    } as any);

    const first = await storage.migrateMentorObservationsToFacts(userId);
    expect(first.migrated).toBe(1);

    const second = await storage.migrateMentorObservationsToFacts(userId);
    expect(second.migrated).toBe(0);
    expect(second.cleared).toBe(false);

    const facts = await storage.listMentorFacts(userId);
    expect(facts).toHaveLength(1);
    expect(facts[0].value).toBe("vai prestar PF");
  });

  it("aguenta array vazio, nulo ou só espaço em branco", async () => {
    await storage.updateUserSettings(userId, {
      mentorObservations: ["   ", ""],
    } as any);
    const empty = await storage.migrateMentorObservationsToFacts(userId);
    expect(empty).toEqual({ migrated: 0, cleared: false });
    expect(await storage.listMentorFacts(userId)).toEqual([]);

    await storage.updateUserSettings(userId, {
      mentorObservations: null,
    } as any);
    const nulled = await storage.migrateMentorObservationsToFacts(userId);
    expect(nulled).toEqual({ migrated: 0, cleared: false });
  });

  it("o prompt lê os fatos migrados e não o array antigo", async () => {
    await storage.updateUserSettings(userId, {
      mentorObservations: ["2026-06-20: vai prestar PF"],
    } as any);
    await storage.migrateMentorObservationsToFacts(userId);

    const facts = await storage.listMentorFacts(userId);
    const lines = factsToPromptLines(facts as any, 12);
    expect(lines.join("\n")).toContain("prestar PF");
    expect(await storage.getMentorObservations(userId)).toEqual([]);

    // Rodar a extração de memória de novo não reintroduz a linha antiga.
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await caller.mentor.memoryExtract({});
    const after = await storage.listMentorFacts(userId);
    const duplicated = after.filter((fact) =>
      fact.value.includes("prestar PF"),
    );
    expect(duplicated).toHaveLength(1);
  });

  it("observação nova do chat entra como fato, não no array antigo", async () => {
    await storage.upsertMentorFacts(userId, [
      {
        kind: "event",
        key: "obs:teste-chat",
        value: "trabalha até 18h",
        confidence: 0.6,
        source: "chat",
      },
    ]);
    const facts = await storage.listMentorFacts(userId);
    expect(facts.map((fact) => fact.value)).toContain("trabalha até 18h");
    expect(await storage.getMentorObservations(userId)).toEqual([]);
  });
});
