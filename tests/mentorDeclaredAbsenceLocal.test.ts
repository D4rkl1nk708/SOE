/** @vitest-environment node */
/**
 * "Já fiz por fora" no aparelho: IndexedDB grava o fato declarado e não cria
 * studentFact. A data é fixa, sem relógio da máquina.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activeDeclaredAbsences } from "@shared/mentorDeclaredAbsence";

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

const NOW = new Date(2026, 11, 8, 12, 0, 0).getTime();

describe("fato declarado no aparelho", () => {
  beforeEach(async () => {
    const localDb = await import("../client/src/lib/localDb");
    const user = await localDb.localAuthMe();
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
  });

  it("grava em mentorFact, não em studentFact, e recusa sinal medido", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const saved = await localDb.localMentorDeclareStudyOutside({
      signalId: "limiar.days_without_study.student.day",
      now: NOW,
    });
    expect(saved.saved).toBe(true);
    expect(saved.fact?.source).toBe("aluno");
    const facts = await localDb.localMentorFactList();
    expect(activeDeclaredAbsences(facts, NOW)).toHaveLength(1);
    expect(await localDb.localStudentFactList()).toHaveLength(0);
    const refused = await localDb.localMentorDeclareStudyOutside({
      signalId: "limiar.accuracy.topic.7d",
      now: NOW,
    });
    expect(refused.saved).toBe(false);
    expect(refused.reason).toBe("sinal_nao_declaravel");
  });
});
