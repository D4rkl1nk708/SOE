/** @vitest-environment node */
/**
 * Paridade dos sinais de memória: erro recorrente (6.10.0).
 *
 * O mesmo conjunto de dados (três erros no mesmo tópico) tem que gerar o mesmo
 * fato derivado no servidor e no Dexie do celular. Antes, o caminho local
 * mandava `recentErrors: []` e esse fato nunca nascia no aparelho.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { appRouter } from "../server/routers";
import * as storage from "../server/jsonStorage";
import { localDayISO } from "@shared/localDay";

vi.mock("../server/aiProviders", () => ({
  callAiProvider: vi.fn(),
  callGeminiWithFallback: vi.fn(),
  normalizeApiKeys: vi.fn(() => []),
  resolveLocalAiConfig: vi.fn(() => null),
  setFallbackApiKeyResolver: vi.fn(),
  testAiKey: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

const TOPIC = "Atos administrativos";
const DISCIPLINE = "Direito Administrativo";
const TODAY = localDayISO();

let dir = "";
let userId = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-parity-err-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-paridade", name: "Aluno" });
  const user = (await storage.getUserByOpenId("aluno-paridade"))!;
  userId = user.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe("erro recorrente: celular e servidor geram o mesmo fato", () => {
  it("três erros no mesmo tópico produzem a mesma frase e os mesmos números", async () => {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name: DISCIPLINE,
      color: "#101010",
      weight: 1,
    });
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: TOPIC,
      studyDate: TODAY,
      notes: null,
    });
    for (let index = 0; index < 3; index += 1) {
      await storage.saveQuestionError({
        userId,
        topicId,
        disciplineId,
        questionId: `q-paridade-${index}`,
        statement: `Questão ${index + 1} de atos administrativos`,
        alternatives: [
          { letter: "A", text: "Alternativa A" },
          { letter: "B", text: "Alternativa B" },
        ],
        userAnswer: "B",
        correctAnswer: "A",
        errorOrigin: "theory",
      } as any);
    }

    const serverFacts = await appRouter
      .createCaller({ user: { id: userId } } as any)
      .mentor.memoryExtract({});

    const localDb = await import("../client/src/lib/localDb");
    const localDiscipline = await localDb.localDisciplineCreate({
      name: DISCIPLINE,
      color: "#101010",
      weight: 1,
    });
    const localTopic = await localDb.localTopicCreate({
      name: TOPIC,
      disciplineId: localDiscipline.id,
      studyDate: TODAY,
    });
    for (let index = 0; index < 3; index += 1) {
      await localDb.localSaveQuestionError({
        topicId: localTopic.id,
        disciplineId: localDiscipline.id,
        questionId: `q-paridade-${index}`,
        statement: `Questão ${index + 1} de atos administrativos`,
        alternatives: [
          { letter: "A", text: "Alternativa A" },
          { letter: "B", text: "Alternativa B" },
        ],
        userAnswer: "B",
        correctAnswer: "A",
        errorOrigin: "theory",
      });
    }

    const local = await localDb.localMentorMemoryExtract({});

    expect(local.signals.recentErrors).toEqual([
      { topic: TOPIC, count: 3, total: 3 },
    ]);
    expect(local.signals.daysWithoutStudy).toBe(0);

    const serverValues = serverFacts.facts
      .map((fact: any) => fact.value)
      .sort();
    const localValues = local.facts.map((fact: any) => fact.value).sort();
    expect(localValues).toEqual(serverValues);
    expect(localValues).toContain(
      `${TOPIC}: 3 erros de 3 nas últimas questões`,
    );
    expect(localValues.join(" | ")).not.toMatch(/0 dias sem estudar/);
  });

  it("o dashboard local expõe os sinais usados pelo extrator", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const stats: any = await localDb.localDashboardGetStats();

    expect(stats.recentErrors.length).toBeGreaterThan(0);
    expect(stats.recentErrors[0]).toMatchObject({
      topic: TOPIC,
      count: 3,
      total: 3,
    });
    expect(Array.isArray(stats.minutesByDiscipline)).toBe(true);
    expect(stats.signals.recentErrors).toEqual(stats.recentErrors);
  });
});
