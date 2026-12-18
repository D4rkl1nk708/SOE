/** @vitest-environment node */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as sqliteEngine from "../server/storage/sqliteEngine";

const DIR = path.join(process.cwd(), "test-data-sqlite-migration");
const available = sqliteEngine.isSqliteAvailable();

const attempts = [
  {
    id: "a1",
    topicId: 1,
    answered: true,
    correct: true,
    confidence: null,
    confidencePhase: null,
    createdAt: "2026-01-01T10:00:00.000Z",
  },
  {
    id: "a2",
    topicId: 1,
    answered: true,
    correct: false,
    confidence: null,
    confidencePhase: null,
    createdAt: "2026-01-01T10:05:00.000Z",
  },
];

/** Cria um SQLite no formato da 6.9.3: tentativas dentro de users.settings. */
async function createLegacySqlite(
  settingsOverride: Record<string, unknown> = {},
) {
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path.join(DIR, "soe.sqlite"));
  raw.exec(
    `CREATE TABLE records (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id));
     CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  );
  const insert = raw.prepare(
    "INSERT INTO records (collection, id, data) VALUES (?, ?, ?)",
  );
  insert.run(
    "users",
    "1",
    JSON.stringify({
      id: 1,
      openId: "u1",
      name: "Aluno",
      email: null,
      loginMethod: null,
      role: "user",
      settings: {
        theme: "light",
        questionAttempts: attempts,
        exams: [{ id: "exam-1", name: "Prova", date: "2027-01-10" }],
        editalRows: [
          { id: "r1", discipline: "D", topic: "T", completed: false },
        ],
        ...settingsOverride,
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastSignedIn: "2026-01-01T00:00:00.000Z",
    }),
  );
  raw
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
    .run("counters", JSON.stringify({ users: 1, disciplines: 0 }));
  raw.close();
}

beforeEach(() => {
  if (fs.existsSync(DIR)) fs.rmSync(DIR, { recursive: true });
  fs.mkdirSync(DIR, { recursive: true });
});

afterEach(() => {
  sqliteEngine.closeDatabase();
  if (fs.existsSync(DIR)) fs.rmSync(DIR, { recursive: true });
});

describe.skipIf(!available)("SQLite existente — migrações persistem", () => {
  it("REGRESSÃO 6.9.4: tentativas migradas chegam ao disco depois de uma escrita qualquer", async () => {
    await createLegacySqlite();
    sqliteEngine.setDataDir(DIR);

    const db = sqliteEngine.readDatabase();
    expect(db.questionAttempts).toHaveLength(2);

    // o app grava qualquer coisa depois (ex.: trocar tema)
    db.users[0].settings.theme = "dark";
    sqliteEngine.writeDatabase(db);

    // reabre do disco
    sqliteEngine.closeDatabase();
    sqliteEngine.setDataDir(DIR);
    const reread = sqliteEngine.readDatabase();

    expect(reread.questionAttempts).toHaveLength(2);
    expect(reread.users[0].settings.questionAttempts).toBeUndefined();
    // edital também migrou e continua lá
    const exam = (reread.users[0].settings.exams as any[])[0];
    expect(exam.editalRows).toHaveLength(1);
  });

  it("edital legado vai para o concurso citado nas linhas, não para o primeiro", async () => {
    await createLegacySqlite({
      exams: [
        { id: "exam-a", name: "Transpetro", date: "2026-12-06" },
        { id: "exam-b", name: "CGU - Dev", date: "2026-12-13" },
      ],
      editalRows: [
        {
          id: "r1",
          discipline: "Auditoria Governamental e Atuação Integrada da CGU",
          topic: "Controle interno",
          completed: false,
        },
      ],
    });
    sqliteEngine.setDataDir(DIR);
    const db = sqliteEngine.readDatabase();
    const exams = db.users[0].settings.exams as any[];
    expect(exams.find((e) => e.id === "exam-b").editalRows).toHaveLength(1);
    expect(exams.find((e) => e.id === "exam-a").editalRows ?? []).toHaveLength(
      0,
    );
    expect(db.users[0].settings.activeExamId).toBe("exam-b");
  });

  it("migração roda uma vez e o backup do .sqlite é criado", async () => {
    await createLegacySqlite();
    sqliteEngine.setDataDir(DIR);
    sqliteEngine.readDatabase();
    const backups = fs.readdirSync(path.join(DIR, "backups"));
    expect(backups.some((name) => name.endsWith(".sqlite"))).toBe(true);
  });
});

describe.skipIf(!available)(
  "SQLite existente — campos novos da captura do Browser (v6.9.5)",
  () => {
    it("tentativa pendente, assinatura e rótulos sobrevivem a uma escrita e reabertura", async () => {
      await createLegacySqlite();
      sqliteEngine.setDataDir(DIR);

      const db = sqliteEngine.readDatabase();
      const user = db.users[0];
      // Settings novos (alias de rótulo, cache de IA e limite do calendário).
      (user.settings as any).browserTopicAliases = { blog: 99 };
      (user.settings as any).browserLabelAiCache = {
        blog: { topicId: 99, confidence: 0.9, reason: "teste" },
      };
      (user.settings as any).autoCompleteTestAfter = 5;

      // Tentativa pendente: topicId null e o rótulo do Browser guardado.
      (db.questionAttempts as any[]).push({
        id: "att-pending-695",
        userId: user.id,
        topicId: null,
        answered: true,
        correct: false,
        confidence: null,
        confidencePhase: null,
        source: "browser",
        questionId: "qid:777",
        questionSignature: "qid:777",
        browserLabel: "Blog",
        browserDiscipline: "Desenvolvimento",
        statementSnippet: "Enunciado capturado do Browser",
        seconds: 33,
        pendingClassification: {
          browserLabel: "Blog",
          browserDiscipline: "Desenvolvimento",
          suggestion: null,
          reason: "rótulo genérico",
          since: "2026-11-19T15:00:00.000Z",
        },
        createdAt: "2026-11-19T15:00:00.000Z",
      });
      sqliteEngine.writeDatabase(db);

      // Outra escrita qualquer (o bug da 6.9.4 era o snapshot não gravar).
      const again = sqliteEngine.readDatabase();
      again.users[0].settings.theme = "dark";
      sqliteEngine.writeDatabase(again);

      sqliteEngine.closeDatabase();
      sqliteEngine.setDataDir(DIR);
      const reread = sqliteEngine.readDatabase();
      const pending = (reread.questionAttempts as any[]).find(
        (attempt) => attempt.id === "att-pending-695",
      );

      expect(pending).toBeTruthy();
      expect(pending.topicId).toBeNull();
      expect(pending.questionSignature).toBe("qid:777");
      expect(pending.browserLabel).toBe("Blog");
      expect(pending.seconds).toBe(33);
      expect(pending.pendingClassification?.browserLabel).toBe("Blog");
      expect((reread.users[0].settings as any).browserTopicAliases).toEqual({
        blog: 99,
      });
      expect((reread.users[0].settings as any).autoCompleteTestAfter).toBe(5);
      // As tentativas legadas continuam onde estavam.
      expect((reread.questionAttempts as any[]).length).toBeGreaterThanOrEqual(
        2,
      );
    });
  },
);
