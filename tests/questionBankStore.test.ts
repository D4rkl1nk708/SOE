/** @vitest-environment node */
/**
 * Store do banco de questões (Dexie `SOE_Questoes`, separado do banco do
 * usuário). A camada pura de `@shared/questionBank` é mockada aqui pelo
 * contrato (tipos/funções), então estes testes provam o store — staging por
 * `_v`, ponteiro por último, rollback, limpeza além de 2 versões, falha sem
 * tocar a ativa — sem depender do parser de pacote real. O Dexie roda sobre
 * fake-indexeddb (mesmo padrão de mentorDexieMigration.test.ts).
 */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@shared/questionBank", () => {
  const compareVersions = (a: string, b: string): number => {
    const pa = a.split(".").map((n) => Number(n) || 0);
    const pb = b.split(".").map((n) => Number(n) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  };
  const matches = (value: unknown, wanted: unknown): boolean => {
    if (wanted === undefined || wanted === null) return true;
    const list = Array.isArray(wanted) ? wanted : [wanted];
    return list.length === 0 || list.includes(value);
  };
  const filterQuestions = (
    questions: Array<Record<string, unknown>>,
    filter: Record<string, unknown> = {},
  ) =>
    questions.filter(
      (q) =>
        matches(q.disciplina, filter.disciplinas) &&
        matches(q.banca, filter.bancas) &&
        matches(q.formato, filter.formatos),
    );
  return {
    BANK_SUPPORTED_SCHEMA_VERSION: 1,
    compareVersions,
    filterQuestions,
    facetCounts: (questions: unknown[]) => ({
      total: questions.length,
      disciplina: {},
      assunto: {},
      banca: {},
      ano: {},
      formato: {},
    }),
    drawQuestions: (
      questions: Array<Record<string, unknown>>,
      filter: Record<string, unknown>,
      n: number,
    ) => filterQuestions(questions, filter).slice(0, n),
    validateManifest: (manifest: unknown) =>
      manifest &&
      typeof manifest === "object" &&
      typeof (manifest as { packageVersion?: unknown }).packageVersion ===
        "string"
        ? { ok: true as const, manifest }
        : { ok: false as const, error: "packageVersion ausente" },
    // Pacote sintético: JSON com manifest/questions/tombstones e imagens
    // como texto. O parser real (zip + hash) é da frente A.
    parseQuestionPackage: async (data: ArrayBuffer) => {
      const parsed = JSON.parse(new TextDecoder().decode(data)) as {
        manifest: Record<string, unknown>;
        questions: unknown[];
        images?: Record<string, string>;
        tombstones?: unknown[];
      };
      return {
        manifest: parsed.manifest,
        questions: parsed.questions,
        images: new Map(
          Object.entries(parsed.images ?? {}).map(([name, text]) => [
            name,
            new Blob([text], { type: "image/png" }),
          ]),
        ),
        tombstones: parsed.tombstones ?? [],
      };
    },
  };
});

type Store = typeof import("../client/src/lib/questionBankStore");

async function freshStore(): Promise<Store> {
  vi.resetModules();
  await Dexie.delete("SOE_Questoes");
  return import("../client/src/lib/questionBankStore");
}

function question(id: string, disciplina = "TI", banca = "FGV") {
  return {
    id,
    disciplina,
    assunto: "geral",
    banca,
    ano: 2024,
    formato: "multipla_escolha",
    enunciado: `Enunciado ${id}`,
    alternativas: ["a", "b", "c", "d", "e"],
    gabarito: "A",
  };
}

function makePackage(
  version: string,
  questions: ReturnType<typeof question>[],
  extra: Record<string, unknown> = {},
): Blob {
  const payload = {
    manifest: {
      formatVersion: 1,
      packageVersion: version,
      schemaVersion: 1,
      minAppVersion: "6.0.0",
      publishedAt: "2026-12-20T00:00:00.000Z",
      total: questions.length,
      counts: { disciplina: {}, banca: {}, ano: {} },
      parts: [],
      audit: { quebrada: 0.015, disciplina: 0.995, gabaritoErro: 0 },
      ...(extra.manifest as Record<string, unknown> | undefined),
    },
    questions,
    images: extra.images ?? {},
    tombstones: extra.tombstones ?? [],
  };
  return new Blob([JSON.stringify(payload)], { type: "application/zip" });
}

describe("questionBankStore — lógica pura", () => {
  let store: Store;
  beforeEach(async () => {
    store = await freshStore();
  });

  it("bankAgeDays conta dias inteiros e tolera data inválida/futura", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    expect(store.bankAgeDays("2026-12-20T00:00:00.000Z", now)).toBe(2);
    expect(store.bankAgeDays("2026-12-22T00:00:00.000Z", now)).toBe(0);
    expect(store.bankAgeDays("2027-01-01T00:00:00.000Z", now)).toBe(0);
    expect(store.bankAgeDays("não é data", now)).toBeUndefined();
    expect(store.bankAgeDays(undefined, now)).toBeUndefined();
  });

  it("satisfiesMinAppVersion compara e não bloqueia sem dados", () => {
    expect(store.satisfiesMinAppVersion("6.12.0", "6.12.0")).toBe(true);
    expect(store.satisfiesMinAppVersion("6.13.0", "6.12.0")).toBe(true);
    expect(store.satisfiesMinAppVersion("6.11.9", "6.12.0")).toBe(false);
    expect(store.satisfiesMinAppVersion(undefined, "6.12.0")).toBe(true);
    expect(store.satisfiesMinAppVersion("6.12.0", undefined)).toBe(true);
  });

  it("isBankUpdateAvailable: sem base, qualquer versão serve", () => {
    expect(store.isBankUpdateAvailable(undefined, "1.5.5")).toBe(true);
    expect(store.isBankUpdateAvailable("1.5.5", "1.5.6")).toBe(true);
    expect(store.isBankUpdateAvailable("1.5.5", "1.5.5")).toBe(false);
    expect(store.isBankUpdateAvailable("1.5.6", "1.5.5")).toBe(false);
  });

  it("bankVersionsToDelete mantém ativa+anterior e apaga o resto", () => {
    expect(
      store.bankVersionsToDelete(
        ["1.5.3", "1.5.4", "1.5.5", "1.5.5"],
        "1.5.5",
        "1.5.4",
      ),
    ).toEqual(["1.5.3"]);
    expect(store.bankVersionsToDelete(["1.5.5"], "1.5.5", undefined)).toEqual(
      [],
    );
    expect(store.bankVersionsToDelete(["x"], undefined, undefined)).toEqual([
      "x",
    ]);
  });

  it("isQuotaError reconhece os nomes de cota dos motores", () => {
    expect(store.isQuotaError({ name: "QuotaExceededError" })).toBe(true);
    expect(store.isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(
      true,
    );
    expect(store.isQuotaError({ code: 22 })).toBe(true);
    expect(store.isQuotaError(new Error("outra coisa"))).toBe(false);
    expect(store.isQuotaError(null)).toBe(false);
  });

  it("chunkArray fatia em lotes", () => {
    expect(store.chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(store.chunkArray([], 1000)).toEqual([]);
  });

  it("buildBankStatus sem base e com base", () => {
    expect(store.buildBankStatus({})).toEqual({ installed: false, total: 0 });
    const status = store.buildBankStatus({
      activeVersion: "1.5.5",
      previousVersion: "1.5.4",
      versionMeta: {
        manifest: {
          packageVersion: "1.5.5",
          publishedAt: "2026-12-20T00:00:00.000Z",
          total: 12863,
          counts: { disciplina: {}, banca: {}, ano: {} },
        } as never,
        importedAt: "2026-12-22T00:00:00.000Z",
        total: 12863,
      },
      now: new Date("2026-12-22T12:00:00.000Z"),
    });
    expect(status).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 12863,
      previousVersion: "1.5.4",
      ageDays: 2,
    });
  });
});

describe("questionBankStore — Dexie SOE_Questoes (fake-indexeddb)", () => {
  let store: Store;
  beforeEach(async () => {
    store = await freshStore();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sem base: status vazio, consultas vazias, mentor null", async () => {
    expect(await store.getBankStatus()).toEqual({ installed: false, total: 0 });
    expect(await store.loadAllBankQuestions()).toEqual([]);
    expect(await store.queryBank({})).toEqual({ total: 0, items: [] });
    expect(await store.countBank({})).toBe(0);
    expect(await store.getBankQuestion("fgv-2024-x-q1")).toBeNull();
    expect(await store.getTombstone("fgv-2024-x-q1")).toBeNull();
    expect(await store.getBankMetaForMentor()).toBeNull();
    await expect(store.rollbackBank()).rejects.toThrow(/versão anterior/);
  });

  it("usa o pacote incluído na instalação uma vez mesmo com consultas simultâneas", async () => {
    vi.stubGlobal("__QUESTION_BANK_PACKAGE_URL__", "/soe-question-bank.zip");
    const fetchPackage = vi.fn(
      async () => new Response(makePackage("1.5.5", [question("incluida-q1")])),
    );
    vi.stubGlobal("fetch", fetchPackage);

    const [status, questions] = await Promise.all([
      store.getBankStatus(),
      store.loadAllBankQuestions(),
    ]);

    expect(status).toMatchObject({
      installed: true,
      total: 1,
      version: "1.5.5",
    });
    expect(questions.map((item) => item.id)).toEqual(["incluida-q1"]);
    expect(fetchPackage).toHaveBeenCalledExactlyOnceWith(
      "/soe-question-bank.zip",
    );
    expect(await store.getBankStatus()).toMatchObject({ version: "1.5.5" });
    expect(fetchPackage).toHaveBeenCalledTimes(1);
  });

  it("mantém a base e a versão anterior que já estavam instaladas", async () => {
    await store.importBankPackageFile(makePackage("1.5.5", [question("q1")]));
    await store.importBankPackageFile(makePackage("1.5.6", [question("q2")]));
    vi.stubGlobal("__QUESTION_BANK_PACKAGE_URL__", "/soe-question-bank.zip");
    const fetchPackage = vi.fn();
    vi.stubGlobal("fetch", fetchPackage);

    expect(await store.getBankStatus()).toMatchObject({
      installed: true,
      version: "1.5.6",
      previousVersion: "1.5.5",
    });
    expect(fetchPackage).not.toHaveBeenCalled();
  });

  it("permite tentar de novo se o pacote incluído falhar sem repetir a falha a cada consulta", async () => {
    vi.stubGlobal("__QUESTION_BANK_PACKAGE_URL__", "/soe-question-bank.zip");
    const fetchPackage = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(makePackage("1.5.5", [question("incluida-q1")])),
      );
    vi.stubGlobal("fetch", fetchPackage);

    expect(await store.getBankStatus()).toMatchObject({
      installed: false,
      bundledInstallError: expect.stringContaining("404"),
    });
    expect(await store.loadAllBankQuestions()).toEqual([]);
    expect(fetchPackage).toHaveBeenCalledTimes(1);
    expect(
      await store.getBankStatus({ retryBundledInstall: true }),
    ).toMatchObject({ installed: true, total: 1 });
    expect(fetchPackage).toHaveBeenCalledTimes(2);
  });

  it("importa, ativa e consulta (filtro, página, sorteio, imagem, tombstone)", async () => {
    const questions = [
      question("fgv-2024-a-q1", "TI", "FGV"),
      question("fgv-2024-a-q2", "TI", "FGV"),
      question("cebraspe-2024-b-q1", "Português", "Cebraspe"),
    ];
    const stages: string[] = [];
    const status = await store.importBankPackageFile(
      makePackage("1.5.5", questions, {
        images: { "q1.png": "png-falso" },
        tombstones: [{ id: "fgv-2023-z-q9", retiredIn: "1.5.5" }],
      }),
      { onProgress: (stage) => stages.push(stage) },
    );
    expect(status).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 3,
      publishedAt: "2026-12-20T00:00:00.000Z",
    });
    expect(status.previousVersion).toBeUndefined();
    expect(stages.length).toBeGreaterThan(2);

    const all = await store.loadAllBankQuestions();
    expect(all).toHaveLength(3);
    expect(all[0]).not.toHaveProperty("_v");

    const page = await store.queryBank({ disciplinas: ["TI"] }, undefined, {
      limit: 1,
      offset: 1,
    });
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);

    expect(await store.countBank({ bancas: ["Cebraspe"] })).toBe(1);
    expect((await store.facetsBank({})).total).toBe(3);
    expect(await store.drawBank({ disciplinas: ["TI"] }, 5)).toHaveLength(2);

    expect((await store.getBankQuestion("fgv-2024-a-q2"))?.id).toBe(
      "fgv-2024-a-q2",
    );
    expect(await store.getBankQuestion("não-existe")).toBeNull();
    expect((await store.getTombstone("fgv-2023-z-q9"))?.id).toBe(
      "fgv-2023-z-q9",
    );

    const createObjectURL = vi.fn(() => "blob:fake/q1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    expect(await store.imageObjectUrl("q1.png")).toBe("blob:fake/q1");
    expect(await store.imageObjectUrl("q1.png")).toBe("blob:fake/q1");
    expect(createObjectURL).toHaveBeenCalledTimes(1); // cache
    expect(await store.imageObjectUrl("sumiu.png")).toBeNull();
    store.revokeBankImageUrls();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fake/q1");

    expect(await store.getBankMetaForMentor()).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 3,
    });
  });

  it("nova versão mantém a anterior, rollback troca e terceira limpa a mais velha", async () => {
    await store.importBankPackageFile(
      makePackage("1.5.4", [question("fgv-2024-a-q1")]),
    );
    const v2 = await store.importBankPackageFile(
      makePackage("1.5.5", [
        question("fgv-2024-a-q1"),
        question("fgv-2024-a-q2"),
      ]),
    );
    expect(v2).toMatchObject({
      version: "1.5.5",
      previousVersion: "1.5.4",
      total: 2,
    });

    const back = await store.rollbackBank();
    expect(back).toMatchObject({
      version: "1.5.4",
      previousVersion: "1.5.5",
      total: 1,
    });
    expect(await store.loadAllBankQuestions()).toHaveLength(1);

    const forward = await store.rollbackBank();
    expect(forward).toMatchObject({ version: "1.5.5", total: 2 });

    const v3 = await store.importBankPackageFile(
      makePackage("1.5.6", [question("fgv-2024-a-q3")]),
    );
    expect(v3).toMatchObject({ version: "1.5.6", previousVersion: "1.5.5" });

    // 1.5.4 foi apagada (máx. 2 versões): rollback vai para 1.5.5 e não há
    // caminho de volta para 1.5.4.
    const rolled = await store.rollbackBank();
    expect(rolled.version).toBe("1.5.5");
    const db = new Dexie("SOE_Questoes");
    db.version(1).stores({ questions: "[id+_v], _v" });
    const versions = await db.table("questions").orderBy("_v").uniqueKeys();
    expect(versions.map(String).sort()).toEqual(["1.5.5", "1.5.6"]);
    db.close();
  });

  it("reimportar a versão ativa é recusado sem tocar nos dados", async () => {
    await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    await expect(
      store.importBankPackageFile(
        makePackage("1.5.5", [question("fgv-2024-a-q9")]),
      ),
    ).rejects.toThrow(/já está instalada/);
    expect((await store.loadAllBankQuestions()).map((q) => q.id)).toEqual([
      "fgv-2024-a-q1",
    ]);
  });

  it("pacote inconsistente falha e a versão ativa continua intacta", async () => {
    await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    const broken = makePackage("1.5.6", [question("fgv-2024-a-q2")], {
      manifest: { total: 999 },
    });
    await expect(store.importBankPackageFile(broken)).rejects.toThrow(
      /inconsistente/,
    );
    const status = await store.getBankStatus();
    expect(status).toMatchObject({ version: "1.5.5", total: 1 });
    expect((await store.loadAllBankQuestions())[0]?.id).toBe("fgv-2024-a-q1");
  });

  it("sem espaço estimado, recusa com mensagem clara antes de gravar", async () => {
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({ usage: 999, quota: 1000 }),
      },
    });
    await expect(
      store.importBankPackageFile(
        makePackage("1.5.5", [question("fgv-2024-a-q1")]),
      ),
    ).rejects.toThrow(/Sem espaço suficiente/);
    expect(await store.getBankStatus()).toEqual({ installed: false, total: 0 });
    expect(await store.bankStorageEstimate()).toEqual({
      usage: 999,
      quota: 1000,
      available: 1,
    });
  });

  it("checkBankUpdate compara com a instalada e valida o manifesto", async () => {
    await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ packageVersion: "1.5.6" }),
      })),
    );
    const check = await store.checkBankUpdate(
      "https://exemplo.invalid/manifest.json",
    );
    expect(check.available).toBe(true);
    expect(check.currentVersion).toBe("1.5.5");
    expect(check.manifest?.packageVersion).toBe("1.5.6");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ packageVersion: "1.5.5" }),
      })),
    );
    expect(
      (await store.checkBankUpdate("https://exemplo.invalid/m.json")).available,
    ).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ semVersao: true }),
      })),
    );
    await expect(
      store.checkBankUpdate("https://exemplo.invalid/m.json"),
    ).rejects.toThrow(/inválido/);
  });

  it("importBankPackageFromUrl baixa e importa pelo mesmo fluxo", async () => {
    const pkg = makePackage("1.5.5", [question("fgv-2024-a-q1")]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, blob: async () => pkg })),
    );
    const status = await store.importBankPackageFromUrl(
      "https://exemplo.invalid/pacote.zip",
    );
    expect(status).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 1,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    await expect(
      store.importBankPackageFromUrl("https://exemplo.invalid/x.zip"),
    ).rejects.toThrow(/HTTP 404/);
  });
});

describe("questionBankStore — meta em settings + storage persistente", () => {
  let store: Store;
  beforeEach(async () => {
    store = await freshStore();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Servidor tRPC falso: captura auth.updateSettings e responde sucesso. */
  function stubSettingsServer() {
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal("window", { location: { origin: "http://localhost" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: { body?: unknown }) => {
        calls.push({ url: String(input), body: String(init?.body ?? "") });
        return new Response(
          JSON.stringify([{ result: { data: { json: { success: true } } } }]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    return calls;
  }

  it("importação grava questionBankMeta em settings e pede storage persistente", async () => {
    const calls = stubSettingsServer();
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", {
      storage: {
        persist,
        estimate: async () => ({ usage: 0, quota: 1_000_000_000 }),
      },
    });

    const status = await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    expect(status.storagePersisted).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    // Flag sobrevive à leitura seguinte (gravada no Dexie da base).
    expect((await store.getBankStatus()).storagePersisted).toBe(true);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/api/trpc/auth.updateSettings");
    const body = JSON.parse(calls[0]?.body ?? "{}") as Record<
      string,
      { json: { questionBankMeta: Record<string, unknown> } }
    >;
    expect(body["0"]?.json.questionBankMeta).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 1,
    });
    expect(typeof body["0"]?.json.questionBankMeta.readAt).toBe("string");
  });

  it("rollback regrava o meta com a versão para a qual voltou", async () => {
    const calls = stubSettingsServer();
    await store.importBankPackageFile(
      makePackage("1.5.4", [question("fgv-2024-a-q1")]),
    );
    await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    await store.rollbackBank();

    const versions = calls.map((call) => {
      const body = JSON.parse(call.body) as Record<
        string,
        { json: { questionBankMeta: { version?: string } } }
      >;
      return body["0"]?.json.questionBankMeta.version;
    });
    expect(versions).toEqual(["1.5.4", "1.5.5", "1.5.4"]);
  });

  it("refreshBankMetaInSettings: sem base grava ausência carimbada; falha do writer não lança", async () => {
    const payloads: unknown[] = [];
    const ok = await store.refreshBankMetaInSettings(async (payload) => {
      payloads.push(payload);
    });
    expect(ok).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ installed: false });
    expect(typeof (payloads[0] as { readAt?: unknown }).readAt).toBe("string");

    const failed = await store.refreshBankMetaInSettings(async () => {
      throw new Error("servidor fora do ar");
    });
    expect(failed).toBe(false);
  });

  it("requestBankStoragePersistence: sem API ou com erro é undefined; recusa grava flag false", async () => {
    expect(
      await store.requestBankStoragePersistence(undefined),
    ).toBeUndefined();
    expect(
      await store.requestBankStoragePersistence({
        persist: async () => {
          throw new Error("negado");
        },
      }),
    ).toBeUndefined();

    await store.importBankPackageFile(
      makePackage("1.5.5", [question("fgv-2024-a-q1")]),
    );
    expect(
      await store.requestBankStoragePersistence({
        persist: async () => false,
      }),
    ).toBe(false);
    expect((await store.getBankStatus()).storagePersisted).toBe(false);
  });

  it("bankMetaSettingsPayload preserva meta e carimba ausência", () => {
    const now = new Date("2026-12-23T04:00:00.000Z");
    expect(store.bankMetaSettingsPayload(null, now)).toEqual({
      installed: false,
      readAt: "2026-12-23T04:00:00.000Z",
    });
    const meta = {
      installed: true as const,
      version: "1.5.5",
      total: 3,
      readAt: "2026-12-23T03:59:00.000Z",
    };
    expect(store.bankMetaSettingsPayload(meta, now)).toBe(meta);
  });
});
