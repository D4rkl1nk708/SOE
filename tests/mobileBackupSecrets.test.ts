/** @vitest-environment node */
/**
 * 6.10.2 (QA, ressalva alta): o backup do celular não carrega credencial.
 *
 * Antes, `localImportExportBackup` exportava `users` cru e o `.json` saía com
 * `settings.aiApiKey` em texto claro, mesmo o desktop já limpando com
 * `withoutSecrets`. Agora as duas pontas usam `shared/backupSecrets`, e o
 * import nunca aceita credencial vinda de arquivo: restaurar backup antigo não
 * apaga a chave do aparelho, e arquivo adulterado não instala chave.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { keepLocalSecrets, withoutSecrets } from "../shared/backupSecrets";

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

const KEY = "AIzaSyQA_BACKUP_NAO_PODE_VAZAR_0123456789";
const TOKEN = "push-token-do-aluno-nao-vai-no-backup";

async function cleanDevice(localDb: any) {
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
}

describe("backup do celular sem credencial", () => {
  beforeEach(async () => {
    const localDb = await import("../client/src/lib/localDb");
    await cleanDevice(localDb);
    // A chave e o push token que ficam gravados no aparelho.
    await localDb.localUpdateSettings({
      aiApiKey: KEY,
      aiProvider: "gemini",
      pushToken: TOKEN,
      mentorDailyCap: 3,
    });
  });

  it("a regra compartilhada tira chave de IA e push token", () => {
    const safe = withoutSecrets({
      id: 1,
      settings: { aiApiKey: KEY, pushToken: TOKEN, mentorDailyCap: 3 },
    });
    expect(safe.settings).toEqual({ mentorDailyCap: 3 });
    expect(JSON.stringify(safe)).not.toContain(KEY);
    expect(JSON.stringify(safe)).not.toContain(TOKEN);
  });

  it("o JSON do backup não contém a chave nem aiApiKey", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const json = await localDb.localImportExportBackup();

    expect(json).not.toContain(KEY);
    expect(json).not.toContain(TOKEN);
    expect(json).not.toContain("aiApiKey");
    expect(json).not.toContain("pushToken");

    // O resto das configurações do aluno continua no backup.
    const parsed = JSON.parse(json);
    expect(parsed.users[0].settings.mentorDailyCap).toBe(3);
    expect(parsed.users[0].settings.aiProvider).toBe("gemini");
  });

  it("aparelho sem chave importa backup sem chave e continua sem chave", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const backup = await localDb.localImportExportBackup();

    // Aparelho novo: nenhuma credencial gravada.
    await localDb.localUpdateSettings({ aiApiKey: "", pushToken: "" });
    await localDb.localImportImportBackup({ json: backup });

    const me = (await localDb.localAuthMe())!;
    expect((me.settings as any).aiApiKey).toBeFalsy();
    expect((me.settings as any).mentorDailyCap).toBe(3);
  });

  it("backup antigo (sem chave) importado sobre aparelho com chave mantém a chave", async () => {
    const localDb = await import("../client/src/lib/localDb");
    // Backup antigo, como os que a 6.10.1 gerava: usuário sem credencial.
    const oldBackup = JSON.stringify({
      users: [
        {
          id: 1,
          openId: "local-user",
          name: "Aluno",
          email: "aluno@soe.local",
          settings: { mentorDailyCap: 3 },
        },
      ],
      disciplines: [{ id: 1, name: "Português", color: "#111", weight: 1 }],
      topics: [],
      revisions: [],
    });

    await localDb.localImportImportBackup({ json: oldBackup });
    const me = (await localDb.localAuthMe())!;
    expect((me.settings as any).aiApiKey).toBe(KEY);
    expect((me.settings as any).pushToken).toBe(TOKEN);
    expect((me.settings as any).mentorDailyCap).toBe(3);
  });

  it("arquivo adulterado com chave não instala chave no aparelho", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localUpdateSettings({ aiApiKey: "", pushToken: "" });

    const forged = JSON.stringify({
      users: [
        {
          id: 1,
          openId: "local-user",
          name: "Aluno",
          email: "aluno@soe.local",
          settings: {
            aiApiKey: "AIzaSyINVASORA_0123456789abcdef",
            pushToken: "x",
          },
        },
      ],
      disciplines: [],
      topics: [],
      revisions: [],
    });

    await localDb.localImportImportBackup({ json: forged });
    const me = (await localDb.localAuthMe())!;
    expect((me.settings as any).aiApiKey).toBeUndefined();
    expect((me.settings as any).pushToken).toBeUndefined();
  });

  it("keepLocalSecrets nunca copia credencial do arquivo", () => {
    const merged = keepLocalSecrets(
      [{ id: 1, settings: { aiApiKey: "do-arquivo", mentorDailyCap: 5 } }],
      [{ id: 1, settings: { aiApiKey: "do-aparelho" } }],
    );
    expect((merged[0].settings as any).aiApiKey).toBe("do-aparelho");
    expect((merged[0].settings as any).mentorDailyCap).toBe(5);
  });
});
