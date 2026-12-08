/** @vitest-environment node */
/**
 * 6.9.21 (levado no 6.10.0): o selo de domínio usa DIA LOCAL, não recorte de UTC.
 *
 * Roda com TZ=America/Sao_Paulo (vitest.journeys.config.ts). Em UTC, 22:30 de
 * 01/07 já é 02/07, então `slice(0, 10)` jogava a tentativa para o dia seguinte
 * e o selo de domínio contava o espaçamento errado.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDaysBetween } from "../../shared/localDay";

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

async function seedTopic() {
  const localDb = await import("../../client/src/lib/localDb");
  await localDb.localAuthMe();
  const { id: disciplineId } = await localDb.localDisciplineCreate({
    name: "Direito Constitucional",
    color: "#334455",
    weight: 1,
  });
  const { id: topicId } = await localDb.localTopicCreate({
    name: "Controle de constitucionalidade",
    disciplineId,
    studyDate: "2026-07-01",
  });
  return { localDb, disciplineId, topicId };
}

async function recallsFor(localDb: any, topicId: number) {
  const user = await localDb.localAuthMe();
  const mastery = (user?.settings as any)?.topicMastery?.[String(topicId)];
  return mastery?.recalls ?? [];
}

describe("selo de domínio com TZ=America/Sao_Paulo", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("22:30 de 01/07 fica em 01/07 e 09:00 de 04/07 fica em 04/07", async () => {
    vi.setSystemTime(new Date("2026-07-02T01:30:00.000Z")); // 01/07 22:30 BRT
    const { localDb, disciplineId, topicId } = await seedTopic();

    await localDb.localRecordQuestionAttempt({
      topicId,
      disciplineId,
      questionId: "q-madrugada",
      answered: true,
      correct: true,
      context: "practice",
    });

    vi.setSystemTime(new Date("2026-07-04T12:00:00.000Z")); // 04/07 09:00 BRT
    await localDb.localRecordQuestionAttempt({
      topicId,
      disciplineId,
      questionId: "q-manha",
      answered: true,
      correct: true,
      context: "practice",
    });

    const recalls = await recallsFor(localDb, topicId);
    expect(recalls.map((recall: any) => recall.day)).toEqual([
      "2026-07-01",
      "2026-07-04",
    ]);
    // Espaçamento real entre as duas: 3 dias (em UTC dava 2).
    expect(localDaysBetween(recalls[0].day, recalls[1].day)).toBe(3);
  });

  it("não anda para frente nem para trás nos dois sentidos do fuso", async () => {
    vi.setSystemTime(new Date("2026-07-01T12:00:00.000Z")); // 01/07 09:00 BRT
    const { localDb, disciplineId, topicId } = await seedTopic();

    await localDb.localRecordQuestionAttempt({
      topicId,
      disciplineId,
      questionId: "q-1",
      answered: true,
      correct: true,
      context: "practice",
    });

    vi.setSystemTime(new Date("2026-07-05T01:30:00.000Z")); // 04/07 22:30 BRT
    await localDb.localRecordQuestionAttempt({
      topicId,
      disciplineId,
      questionId: "q-2",
      answered: true,
      correct: true,
      context: "practice",
    });

    const recalls = await recallsFor(localDb, topicId);
    // 09:00 continua no mesmo dia (não volta um dia) e 22:30 também (não avança).
    expect(recalls.map((recall: any) => recall.day)).toEqual([
      "2026-07-01",
      "2026-07-04",
    ]);
    expect(localDaysBetween(recalls[0].day, recalls[1].day)).toBe(3);
  });
});
