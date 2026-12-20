/** @vitest-environment node */
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";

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

describe("localUpdateSettings valida revisionSecondPhaseDays", () => {
  it("recusa <= 0 e > 365 sem gravar, aceita a faixa do servidor", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localUpdateSettings({ revisionSecondPhaseDays: 40 });

    for (const bad of [0, -5, 366, Number.NaN]) {
      await expect(
        localDb.localUpdateSettings({ revisionSecondPhaseDays: bad }),
      ).rejects.toThrow(/entre 1 e 365/);
    }

    const user = await localDb.localAuthMe();
    expect((user?.settings as any)?.revisionSecondPhaseDays).toBe(40);

    await localDb.localUpdateSettings({ revisionSecondPhaseDays: 50 });
    const updated = await localDb.localAuthMe();
    expect((updated?.settings as any)?.revisionSecondPhaseDays).toBe(50);
  });
});
