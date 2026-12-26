/** @vitest-environment node */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

// `node:sqlite` existe? (Node >= 22.5 com --experimental-sqlite, Electron 22.21+)
const hasSqlite = (() => {
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => any }
    ).getBuiltinModule;
    return Boolean(getBuiltin?.("node:sqlite")?.DatabaseSync);
  } catch {
    return false;
  }
})();

// Fora do OneDrive: a sincronização mantém handles e causa EBUSY no Windows.
const TEST_DATA_DIR = path.join(
  os.tmpdir(),
  `soe-sqlite-test-${process.pid}-${Date.now()}`,
);

let storage: typeof import("../server/jsonStorage");
let loadMentorAuditBase: typeof import("../server/mentorAuditSource").loadMentorAuditBase;
let sqliteEngine: typeof import("../server/storage/sqliteEngine");

beforeAll(async () => {
  if (!hasSqlite) return;
  process.env.SOE_STORAGE = "sqlite";
  sqliteEngine = await import("../server/storage/sqliteEngine");
  storage = await import("../server/jsonStorage");
  loadMentorAuditBase = (await import("../server/mentorAuditSource"))
    .loadMentorAuditBase;
});

describe.skipIf(!hasSqlite)("Motor SQLite (node:sqlite)", () => {
  // Diretório único por teste: no Windows o node:sqlite mantém o arquivo
  // travado mesmo após close(), então não dá para reaproveitar a pasta.
  let dataDir = "";
  let counter = 0;

  beforeEach(() => {
    storage.closeDatabase();
    dataDir = `${TEST_DATA_DIR}-${++counter}`;
    fs.mkdirSync(dataDir, { recursive: true });
    storage.setDataDir(dataDir);
    storage.resetCache();
  });

  afterEach(() => {
    storage.closeDatabase();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* arquivo ainda travado no Windows: fica no temp e o SO limpa */
    }
  });

  it("é o motor efetivamente selecionado", async () => {
    const { storageDriver } = await import("../server/storage/index");
    expect(storageDriver).toBe("sqlite");
    expect(sqliteEngine.isSqliteAvailable()).toBe(true);
  });

  it.each(["questionAttempts", "questionErrors", "questionReviewState"])(
    "reverte escrita interrompida em %s no SQLite",
    async (collection) => {
      await storage.upsertUser({
        openId: "atomic-base",
        name: "Perfil sintético",
      });
      const { id } = (await storage.getUserByOpenId("atomic-base"))!;
      const base = {
        id: "base-regressao-sqlite",
        source: "base" as const,
        questionId: "base:sqlite",
        topicId: null,
        correct: false,
        answered: true,
        confidence: null,
        confidencePhase: null,
      };
      const material = {
        statement: "Enunciado sintético",
        alternatives: [],
        correctAnswer: "B",
      };
      const { DatabaseSync } = await import("node:sqlite");
      const sqlite = new DatabaseSync(path.join(dataDir, "soe.sqlite"));
      try {
        sqlite.exec(
          `CREATE TRIGGER abort_test BEFORE INSERT ON records WHEN NEW.collection = '${collection}' BEGIN SELECT RAISE(ABORT, 'falha de teste'); END`,
        );
        await expect(
          storage.recordQuestionAttempt(id, base, material),
        ).rejects.toThrow("falha de teste");
        sqlite.exec("DROP TRIGGER abort_test");
        const interrupted = storage.readDatabase();
        expect(interrupted.questionAttempts).toHaveLength(0);
        expect(interrupted.questionErrors).toHaveLength(0);
        expect(interrupted.questionReviewState).toHaveLength(0);
        await storage.recordQuestionAttempt(id, base, material);
        await storage.recordQuestionAttempt(id, base, material);
        const recovered = storage.readDatabase();
        expect(recovered.questionAttempts).toHaveLength(1);
        expect(recovered.questionErrors).toHaveLength(1);
        expect(recovered.questionReviewState).toHaveLength(1);
      } finally {
        sqlite.close();
      }
    },
  );

  it("faz o CRUD básico e cria o arquivo soe.sqlite", async () => {
    await storage.upsertUser({ openId: "u-sql", name: "SQL User" });
    const user = (await storage.getUserByOpenId("u-sql"))!;
    expect(user.name).toBe("SQL User");

    const disc = await storage.createDiscipline({
      userId: user.id,
      name: "Direito",
      color: "#111111",
      weight: 2,
    });
    const topic = await storage.createTopic({
      userId: user.id,
      disciplineId: disc.id,
      name: "Tópico 1",
    } as never);

    expect(
      (await storage.getTopicsByUser(user.id)).map((t) => t.name),
    ).toContain("Tópico 1");

    await storage.setTopicPerformance(topic.id, user.id, {
      correctCount: 7,
      errorCount: 3,
    } as never);

    const reloaded = await storage.getTopicById(topic.id, user.id);
    expect(reloaded?.performance?.correctCount).toBe(7);

    expect(fs.existsSync(path.join(dataDir, "soe.sqlite"))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, "database.json"))).toBe(false);
  });

  it("persiste de verdade após reabrir o banco (restart simulado)", async () => {
    await storage.upsertUser({ openId: "u-persist", name: "Persistente" });
    const before = (await storage.getUserByOpenId("u-persist"))!;

    // setDataDir fecha o handle e zera o cache: próxima leitura vem do disco.
    storage.setDataDir(dataDir);

    const after = (await storage.getUserByOpenId("u-persist"))!;
    expect(after.id).toBe(before.id);
    expect(after.name).toBe("Persistente");
  });

  it("atualiza sem duplicar linhas (escrita incremental)", async () => {
    await storage.upsertUser({ openId: "u-inc", name: "Inc" });
    const user = (await storage.getUserByOpenId("u-inc"))!;
    for (let i = 0; i < 5; i++) {
      await storage.createDiscipline({
        userId: user.id,
        name: `Disc ${i}`,
        color: "#000000",
        weight: 1,
      });
    }

    await storage.updateUserSettings(user.id, { theme: "dark" } as never);

    // Conta pela API: sem duplicação de linhas após vários saves.
    const db = storage.readDatabase();
    expect(db.disciplines).toHaveLength(5);
    expect(db.users).toHaveLength(1);
  });

  it("migra o database.json existente e preserva o original", async () => {
    const legacy = {
      users: [
        {
          id: 1,
          openId: "legacy",
          name: "Legado",
          role: "admin",
          settings: { theme: "light" },
          createdAt: new Date().toISOString(),
        },
      ],
      disciplines: [
        {
          id: 1,
          userId: 1,
          name: "Matéria Legada",
          color: "#abc",
          weight: 1,
          order: 1,
          studyTimeSeconds: 0,
        },
      ],
      topics: [],
      revisions: [],
      counters: { users: 1, disciplines: 1, topics: 0, revisions: 0 },
    };
    fs.writeFileSync(
      path.join(dataDir, "database.json"),
      JSON.stringify(legacy),
      "utf-8",
    );

    storage.resetCache();
    storage.setDataDir(dataDir);

    const db = storage.readDatabase();
    expect(db.disciplines.map((d) => d.name)).toContain("Matéria Legada");

    const migrated = fs
      .readdirSync(dataDir)
      .filter((f) => f.startsWith("database.json.migrated-"));
    expect(migrated.length).toBe(1);
    expect(fs.existsSync(path.join(dataDir, "soe.sqlite"))).toBe(true);
  });

  it("não apaga dados quando o database.json legado está corrompido", () => {
    fs.writeFileSync(
      path.join(dataDir, "database.json"),
      "{ inválido",
      "utf-8",
    );
    storage.resetCache();
    storage.setDataDir(dataDir);

    expect(() => storage.readDatabase()).toThrow();
    // o arquivo original continua lá para recuperação manual
    expect(fs.existsSync(path.join(dataDir, "database.json"))).toBe(true);
  });

  it("guarda a trilha de medir a seguir e devolve igual depois de reabrir", async () => {
    await storage.upsertUser({ openId: "u-medir", name: "Medir" });
    const user = (await storage.getUserByOpenId("u-medir"))!;
    const measurements = [
      {
        list: "sem_fato" as const,
        signalId: "limiar.errors_30d.topic.30d",
        family: "B",
        relation: null,
        subjectKey: "topic:2",
        subjectName: "Crase",
        missingField: "errors_30d",
        benefit: "Com o campo medido, dá para puxar treino.",
        day: "2026-12-08",
      },
    ];
    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "medir-1",
      skipReason: "sem_fato",
      measurements,
      delivered: false,
      at: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
    });

    // Reabre o arquivo sqlite: o campo novo não depende do cache da sessão.
    storage.setDataDir(dataDir);
    const turns = await storage.listMentorTurns(user.id);
    expect(turns).toHaveLength(1);
    expect(turns[0].measurements).toEqual(measurements);
  });

  it("poda turnos mais velhos que 14 dias, mantém a borda exata e os recentes", async () => {
    await storage.upsertUser({ openId: "u-turnos", name: "Turnos" });
    const user = (await storage.getUserByOpenId("u-turnos"))!;
    const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
    const day = 86_400_000;
    for (const [hash, daysAgo] of [
      ["antigo", 15],
      ["recente", 13],
      ["hoje", 0],
    ] as const) {
      await storage.recordMentorTurn(user.id, {
        kind: "proactive",
        contextHash: hash,
        skipReason: "sem_oportunidade",
        delivered: false,
        at: new Date(now - daysAgo * day).toISOString(),
      });
    }

    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "borda-14",
      skipReason: "sem_oportunidade",
      delivered: false,
      at: new Date(now - 14 * day).toISOString(),
    });
    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "borda-14-menos-1ms",
      skipReason: "sem_oportunidade",
      delivered: false,
      at: new Date(now - 14 * day - 1).toISOString(),
    });

    expect(await storage.pruneMentorTurns(user.id, now)).toBe(2);
    const turns = await storage.listMentorTurns(user.id);
    expect(turns.map((turn) => turn.contextHash).sort()).toEqual([
      "borda-14",
      "hoje",
      "recente",
    ]);
  });

  it("auditoria lê SQLite em modo somente-leitura e não cria uploads", async () => {
    await storage.upsertUser({ openId: "u-readonly", name: "Readonly" });
    const user = (await storage.getUserByOpenId("u-readonly"))!;
    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "readonly",
      skipReason: "sem_oportunidade",
      delivered: false,
      at: new Date(2026, 11, 10, 12, 0, 0).toISOString(),
    });
    storage.closeDatabase();
    fs.rmSync(path.join(dataDir, "uploads"), { recursive: true, force: true });
    const before = fs.readdirSync(dataDir).sort();

    const { db, driver } = loadMentorAuditBase(dataDir, "sqlite");

    expect(driver).toBe("sqlite");
    expect(db.users).toHaveLength(1);
    expect(db.mentorTurn).toHaveLength(1);
    expect(fs.existsSync(path.join(dataDir, "uploads"))).toBe(false);
    expect(fs.readdirSync(dataDir).sort()).toEqual(before);
  });
});
