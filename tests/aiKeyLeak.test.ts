/** @vitest-environment node */
/**
 * 6.10.2: nenhum caminho leva chave de IA (nem pedaço dela) para log, tela,
 * erro ou banco.
 *
 * A estatística do rodízio guarda só o fingerprint. Este teste chama o caminho
 * real de rotação do servidor e depois varre o que saiu: mensagem de log,
 * mensagem de erro e linha gravada na camada de storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const KEY_ONE = "AIzaSyFAKE_CHAVE_UM_0123456789abcdef";
const KEY_TWO = "sk-fake-chave-dois-0123456789abcdef";

let dir = "";

async function loadProviders() {
  const providers = await import("../server/aiProviders");
  const storage = await import("../server/jsonStorage");
  return { providers, storage };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-keyleak-"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("nenhuma chave vaza", () => {
  it("log e erro não carregam a chave nem os 6 primeiros caracteres", async () => {
    const { providers, storage } = await loadProviders();
    storage.setDataDir(dir);
    storage.resetCache();
    providers.__resetAiCooldownsForTests();

    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((message: any) => {
      warnings.push(String(message));
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 429,
        json: async () => ({
          error: {
            message: `Quota exceeded for key ${KEY_ONE} (sk-fake-chave-dois-0123456789abcdef)`,
          },
        }),
      })) as any,
    );

    let thrown = "";
    try {
      await providers.callAiProvider(
        "gemini",
        `${KEY_ONE},${KEY_TWO}`,
        "oi",
        64,
      );
    } catch (error: any) {
      thrown = String(error?.message ?? "");
    }

    const joined = `${warnings.join("\n")}||${thrown}`;
    expect(joined).not.toContain(KEY_ONE);
    expect(joined).not.toContain(KEY_TWO);
    expect(joined).not.toContain(KEY_ONE.substring(0, 6));
    expect(joined).not.toContain(KEY_TWO.substring(0, 6));
    expect(warnings.length).toBeGreaterThan(0);
    // O que aparece é o fingerprint (8 hex).
    expect(warnings.join("\n")).toMatch(/chave [0-9a-f]{8}/);

    // A mensagem honesta de todas em descanso continua clara.
    expect(thrown).toContain("Todas as 2 chaves falharam");
  });

  it("a tabela de estatística só guarda fingerprint", async () => {
    const { providers, storage } = await loadProviders();
    storage.setDataDir(dir);
    storage.resetCache();
    providers.__resetAiCooldownsForTests();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "ok" }] } }],
        }),
      })) as any,
    );

    await providers.callAiProvider("gemini", KEY_ONE, "oi", 32);

    const rows = await storage.listAiKeyStats(0);
    expect(rows.length).toBeGreaterThan(0);
    const json = JSON.stringify(rows);
    expect(json).not.toContain(KEY_ONE);
    expect(json).not.toContain(KEY_ONE.substring(0, 6));
    for (const row of rows) {
      expect(row.fingerprint).toMatch(/^[0-9a-f]{8}$/);
      expect(Object.keys(row)).not.toContain("key");
      expect(Object.keys(row)).not.toContain("apiKey");
    }
  });

  it("o código não imprime pedaço de chave em lugar nenhum", async () => {
    const root = path.resolve(import.meta.dirname, "..");
    const roots = ["client/src", "server", "shared"];
    const offenders: string[] = [];

    const walk = (target: string) => {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const full = path.join(target, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const source = fs.readFileSync(full, "utf8");
        // Só interessa recorte de variável de chave ("key.substring(0, 6)").
        // `slice(0, 6)` em array/tempo é outra coisa e não vaza nada.
        if (
          /\b(?:apiKey|key|chave|token)\.(?:substring|slice)\(\s*0\s*,\s*[1-9]\d?\)/i.test(
            source,
          )
        ) {
          offenders.push(full);
        }
        if (/\bkeyPrefix\b/.test(source)) offenders.push(full);
      }
    };
    for (const relative of roots) walk(path.join(root, relative));

    expect(offenders).toEqual([]);
  });
});
