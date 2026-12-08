/** @vitest-environment node */
/**
 * Paridade dos sinais de memória: dias parado (6.10.0).
 *
 * O mesmo dia de estudo antigo tem que virar o mesmo fato "N dias sem estudar"
 * no servidor e no celular, com o dia local do app (nada de recorte em UTC).
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { appRouter } from "../server/routers";
import * as storage from "../server/jsonStorage";
import { addLocalDays, localDayISO } from "@shared/localDay";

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
const FIVE_DAYS_AGO = addLocalDays(TODAY, -5);

let dir = "";
let userId = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-parity-idle-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-parado", name: "Aluno" });
  const user = (await storage.getUserByOpenId("aluno-parado"))!;
  userId = user.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe("dias parado: celular e servidor geram o mesmo fato", () => {
  it("último estudo há 5 dias vira '5 dias sem estudar' nos dois caminhos", async () => {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name: DISCIPLINE,
      color: "#202020",
      weight: 1,
    });
    await storage.createTopic({
      userId,
      disciplineId,
      name: TOPIC,
      studyDate: FIVE_DAYS_AGO,
      notes: null,
    });

    // Tempo por matéria: 600 s em cada lado vira "10 min" nos dois.
    const serverTopic = (await storage.getTopicsByUser(userId))[0];
    await storage.addTopicStudyTime(serverTopic.id, userId, 600);

    const serverFacts = await appRouter
      .createCaller({ user: { id: userId } } as any)
      .mentor.memoryExtract({});

    const localDb = await import("../client/src/lib/localDb");
    const localDiscipline = await localDb.localDisciplineCreate({
      name: DISCIPLINE,
      color: "#202020",
      weight: 1,
    });
    await localDb.localTopicCreate({
      name: TOPIC,
      disciplineId: localDiscipline.id,
      studyDate: FIVE_DAYS_AGO,
    });

    const localTopic = (await localDb.localTopicList()).topics[0];
    await localDb.localTopicAddStudyTime({
      topicId: localTopic.id,
      seconds: 600,
    });

    const local = await localDb.localMentorMemoryExtract({});
    expect(local.signals.daysWithoutStudy).toBe(5);
    expect(local.signals.minutesByDiscipline).toEqual([
      { name: DISCIPLINE, minutes: 10 },
    ]);

    const serverValues = serverFacts.facts
      .map((fact: any) => fact.value)
      .sort();
    const localValues = local.facts.map((fact: any) => fact.value).sort();
    expect(localValues).toEqual(serverValues);
    expect(localValues).toContain("5 dias sem estudar");
    expect(localValues).toContain(
      `${DISCIPLINE} é onde você passa mais tempo (10 min)`,
    );

    // E o painel do celular mostra o mesmo fato que o servidor guardaria.
    const memory = await localDb.localMentorMemoryList();
    expect(memory.cards.map((card) => card.value)).toContain(
      "5 dias sem estudar",
    );
  });
});
