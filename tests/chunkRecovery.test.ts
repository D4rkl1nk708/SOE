import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installChunkRecovery, reloadForChunkError } from "@/lib/chunkRecovery";

/**
 * Recuperação de chunk que não baixou (v6.9.20).
 * happy-dom não deixa recarregar de verdade: `location` é trocado por um stub.
 */
describe("chunkRecovery", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(window, "location");
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.sessionStorage.clear();
    reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { reload },
    });
  });

  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(window, "location", originalLocation);
    }
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("recarrega na primeira falha e respeita a guarda de 60 s", () => {
    expect(reloadForChunkError({ now: 1_000 })).toBe(true);
    expect(reloadForChunkError({ now: 2_000 })).toBe(false);
    expect(reloadForChunkError({ now: 60_999 })).toBe(false);
    expect(reloadForChunkError({ now: 61_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("clique do aluno ignora a guarda", () => {
    reloadForChunkError({ now: 1_000 });
    expect(reloadForChunkError({ respectGuard: false, now: 1_500 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("installChunkRecovery previne o erro e recarrega uma vez", () => {
    installChunkRecovery();
    const event = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    const second = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(second);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
