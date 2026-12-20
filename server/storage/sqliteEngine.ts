import * as fs from "fs";
import * as path from "path";
import type { Database } from "../../shared/types";
import {
  DatabaseCorruptError,
  getEmptyCounters,
  normalizeDatabase,
} from "./normalize";
import { backupBeforeMigration } from "./backup";

/**
 * Motor SQLite (node:sqlite) para o SOE.
 *
 * Estratégia: "document store" em duas tabelas (records/meta) com escrita
 * INCREMENTAL — só as linhas que mudaram são gravadas, dentro de uma transação.
 *
 * Antes: cada mutação fazia JSON.stringify do banco inteiro e reescrevia um
 * arquivo único. Agora: transação + WAL + diff por registro.
 */

const COLLECTIONS = [
  "users",
  "disciplines",
  "topics",
  "revisions",
  "mockExams",
  "notes",
  "flashcards",
  "questionErrors",
  "essays",
  "subjectiveAnswers",
  "browserSnapshots",
  "questionAttempts",
  "mentorThread",
  "mentorMessage",
  "mentorFact",
  "mentorAgenda",
  "mentorTurn",
  "mentorOpportunity",
  "studentFact",
  "mentorFinding",
  "aiKeyStat",
] as const;

type Collection = (typeof COLLECTIONS)[number];

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (filename: string) => SqliteDatabase;
}

let sqliteModule: SqliteModule | null | undefined;

/** `node:sqlite` existe? (Node >= 22.5 com --experimental-sqlite, Electron 22.21+). */
export function isSqliteAvailable(): boolean {
  return getSqliteModule() !== null;
}

function getSqliteModule(): SqliteModule | null {
  if (sqliteModule !== undefined) return sqliteModule;

  const getBuiltin = (
    process as unknown as { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule;
  if (typeof getBuiltin === "function") {
    try {
      const mod = getBuiltin("node:sqlite") as SqliteModule | undefined;
      if (mod?.DatabaseSync) {
        sqliteModule = mod;
        return mod;
      }
    } catch {
      /* cai para o require abaixo */
    }
  }

  try {
    const { createRequire } = require("node:module") as {
      createRequire: (filename: string) => (id: string) => unknown;
    };
    const req = createRequire(import.meta.url);
    const mod = req("node:sqlite") as SqliteModule;
    if (mod?.DatabaseSync) {
      sqliteModule = mod;
      return mod;
    }
  } catch {
    /* indisponível */
  }

  sqliteModule = null;
  return null;
}

let DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
let DB_FILE = path.join(DATA_DIR, "soe.sqlite");

let _handle: SqliteDatabase | null = null;
let _dbCache: Database | null = null;
let _cacheVersion = 0;
let _persisted = new Map<Collection, Map<string, string>>();
let _persistedMeta = new Map<string, string>();
let _lastWriteError: Error | null = null;
let _writeLock: Promise<any> = Promise.resolve();

export function getLastWriteError(): Error | null {
  return _lastWriteError;
}

export function getDataDir(): string {
  return DATA_DIR;
}

export function getDbFile(): string {
  return DB_FILE;
}

export function setDataDir(newDir: string) {
  closeHandle();
  DATA_DIR = newDir;
  DB_FILE = path.join(DATA_DIR, "soe.sqlite");
  resetCache();
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function resetCache() {
  _dbCache = null;
  _persisted = new Map();
  _persistedMeta = new Map();
}

/** Fecha o handle (libera o arquivo). Usado em testes e no shutdown. */
export function closeDatabase() {
  closeHandle();
  resetCache();
}

function closeHandle() {
  if (_handle) {
    try {
      // Encolhe o WAL no fechamento: o arquivo não fica com sobra de páginas
      // antigas e a próxima abertura não precisa varrê-las.
      _handle.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      /* checkpoint é otimização; se falhar, fecha mesmo assim */
    }
    try {
      _handle.close();
    } catch {
      /* já fechado */
    }
    _handle = null;
  }
}

export function acquireWriteLock(fn: () => any) {
  _writeLock = _writeLock.then(async () => {
    try {
      await fn();
    } catch (err) {
      console.error("[sqliteEngine] Lock execution error:", err);
    }
  });
}

export async function runInTransaction<T>(
  fn: (db: Database) => T | Promise<T>,
): Promise<T> {
  const run = _writeLock.then(async () => {
    const db = readDatabase();
    return await fn(db);
  });

  _writeLock = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

export function getEmptyDatabase(): Database {
  return {
    users: [],
    disciplines: [],
    topics: [],
    revisions: [],
    mockExams: [],
    notes: [],
    flashcards: [],
    questionErrors: [],
    essays: [],
    subjectiveAnswers: [],
    browserSnapshots: [],
    cadernosBrowser: {},
    questionAttempts: [],
    mentorThread: [],
    mentorMessage: [],
    mentorFact: [],
    mentorAgenda: [],
    mentorTurn: [],
    aiKeyStat: [],
    counters: getEmptyCounters(),
  };
}

function preserveCorruptCopy(): string {
  const corruptFile = `${DB_FILE}.corrupt-${Date.now()}`;
  try {
    fs.copyFileSync(DB_FILE, corruptFile);
  } catch {
    /* melhor esforço */
  }
  return corruptFile;
}

function ensureOpen(): SqliteDatabase {
  if (_handle) return _handle;

  const mod = getSqliteModule();
  if (!mod) {
    throw new Error(
      "node:sqlite indisponível. Rode com --experimental-sqlite ou use SOE_STORAGE=json.",
    );
  }

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  let handle: SqliteDatabase | null = null;
  try {
    handle = new mod.DatabaseSync(DB_FILE);
    handle.exec("PRAGMA journal_mode = WAL;");
    handle.exec("PRAGMA synchronous = NORMAL;");
    handle.exec("PRAGMA busy_timeout = 5000;");
    // WAL não cresce sem limite: checkpoint a cada ~4 MB escritos e o arquivo
    // volta a 16 MiB depois do checkpoint. Sem isso o WAL fica em dezenas de MB
    // em uso longo e a abertura seguinte relê tudo.
    handle.exec("PRAGMA wal_autocheckpoint = 1000;");
    handle.exec("PRAGMA journal_size_limit = 16777216;");
    handle.exec(
      `CREATE TABLE IF NOT EXISTS records (
         collection TEXT NOT NULL,
         id TEXT NOT NULL,
         data TEXT NOT NULL,
         PRIMARY KEY (collection, id)
       );`,
    );
    handle.exec(
      `CREATE TABLE IF NOT EXISTS meta (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL
       );`,
    );
  } catch (error) {
    console.error("[sqliteEngine] Falha ao abrir o banco:", error);
    if (handle) {
      try {
        handle.close();
      } catch {
        /* ignore */
      }
    }
    const corruptFile = fs.existsSync(DB_FILE)
      ? preserveCorruptCopy()
      : corruptFilePlaceholder();
    throw new DatabaseCorruptError(
      `O banco SQLite (${DB_FILE}) não pôde ser aberto e foi preservado em ${corruptFile}. ` +
        `Restaure um backup ou remova o arquivo para começar do zero.`,
      corruptFile,
    );
  }

  _handle = handle;
  migrateFromJsonIfNeeded(handle);
  return handle;
}

function corruptFilePlaceholder(): string {
  return "(arquivo não existia)";
}

/** Primeira execução: importa o database.json legado uma única vez. */
function migrateFromJsonIfNeeded(handle: SqliteDatabase) {
  const jsonPath = path.join(DATA_DIR, "database.json");
  if (!fs.existsSync(jsonPath)) return;

  const count = handle
    .prepare("SELECT COUNT(*) as total FROM records")
    .get() as { total: number };
  if (Number(count?.total ?? 0) > 0) return;

  let parsed: unknown;
  try {
    // BOM no começo do arquivo quebra o JSON.parse (arquivos gerados no Windows).
    const raw = fs.readFileSync(jsonPath, "utf-8").replace(/^\uFEFF/, "");
    parsed = JSON.parse(raw);
  } catch (error) {
    const corruptFile = `${jsonPath}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(jsonPath, corruptFile);
    } catch {
      /* melhor esforço */
    }
    throw new DatabaseCorruptError(
      `O database.json (${jsonPath}) está inválido e foi preservado em ${corruptFile}. ` +
        `Restaure um backup ou remova o arquivo para começar do zero.`,
      corruptFile,
    );
  }

  const { db } = normalizeDatabase(parsed);
  // force = grava tudo
  _persisted = new Map();
  _persistedMeta = new Map();
  persist(handle, db);

  const migratedPath = `${jsonPath}.migrated-${Date.now()}`;
  try {
    fs.renameSync(jsonPath, migratedPath);
  } catch (error) {
    console.warn(
      "[sqliteEngine] Não foi possível renomear o JSON migrado:",
      error,
    );
  }
  console.log(
    `[sqliteEngine] Banco migrado de database.json para soe.sqlite (backup: ${migratedPath}).`,
  );
}

function rowsOf(db: Database): Map<Collection, Map<string, string>> {
  const target = new Map<Collection, Map<string, string>>();
  for (const collection of COLLECTIONS) {
    const records = ((db as unknown as Record<string, unknown>)[collection] ??
      []) as Array<{ id: number | string }>;
    const map = new Map<string, string>();
    for (const record of records) {
      if (record == null) continue;
      map.set(String(record.id), JSON.stringify(record));
    }
    target.set(collection, map);
  }
  return target;
}

function metaOf(db: Database): Map<string, string> {
  return new Map<string, string>([
    ["counters", JSON.stringify(db.counters ?? getEmptyCounters())],
    ["cadernosBrowser", JSON.stringify(db.cadernosBrowser ?? {})],
    [
      "encodingFixed",
      String(
        (db as unknown as { _encodingFixed?: boolean })._encodingFixed ?? true,
      ),
    ],
  ]);
}

/** Grava somente o que mudou, em uma transação. */
function persist(handle: SqliteDatabase, db: Database): void {
  const target = rowsOf(db);
  const meta = metaOf(db);

  const upsertRecord = handle.prepare(
    `INSERT INTO records (collection, id, data) VALUES (?, ?, ?)
     ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data`,
  );
  const deleteRecord = handle.prepare(
    "DELETE FROM records WHERE collection = ? AND id = ?",
  );
  const upsertMeta = handle.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );

  handle.exec("BEGIN IMMEDIATE");
  try {
    for (const collection of COLLECTIONS) {
      const previous = _persisted.get(collection) ?? new Map<string, string>();
      const next = target.get(collection)!;

      for (const [id, json] of next) {
        if (previous.get(id) !== json) upsertRecord.run(collection, id, json);
      }
      for (const id of previous.keys()) {
        if (!next.has(id)) deleteRecord.run(collection, id);
      }
    }

    for (const [key, value] of meta) {
      if (_persistedMeta.get(key) !== value) upsertMeta.run(key, value);
    }
    // Limpeza das chaves anteriores à renomeação para "Browser" (já lidas e
    // migradas em readDatabase): não sobra nome antigo gravado.
    handle
      .prepare("DELETE FROM records WHERE collection = ?")
      .run("tecSnapshots");
    handle.prepare("DELETE FROM meta WHERE key = ?").run("cadernosTec");

    handle.exec("COMMIT");
  } catch (error) {
    try {
      handle.exec("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw error;
  }

  _persisted = target;
  _persistedMeta = meta;
}

/** Versão do cache: muda a cada escrita (para memoização segura). */
export function databaseVersion(): number {
  return _cacheVersion;
}

export function readDatabase(): Database {
  if (_dbCache !== null) return _dbCache;

  const handle = ensureOpen();

  const db = getEmptyDatabase();
  for (const collection of COLLECTIONS) {
    const rows = handle
      .prepare("SELECT data FROM records WHERE collection = ?")
      .all(collection) as Array<{ data: string }>;
    (db as unknown as Record<string, unknown>)[collection] = rows.map((row) =>
      JSON.parse(row.data),
    );
  }

  // Coleção anterior à renomeação para "Browser": entra na coleção nova.
  const legacySnapshotRows = handle
    .prepare("SELECT data FROM records WHERE collection = ?")
    .all("tecSnapshots") as Array<{ data: string }>;
  if (legacySnapshotRows.length > 0) {
    const byId = new Map(
      (db.browserSnapshots || []).map((s: any) => [String(s.id), s]),
    );
    for (const row of legacySnapshotRows) {
      const parsed = JSON.parse(row.data);
      if (!byId.has(String(parsed.id))) byId.set(String(parsed.id), parsed);
    }
    db.browserSnapshots = Array.from(byId.values()) as typeof db.browserSnapshots;
  }

  const metaRows = handle
    .prepare("SELECT key, value FROM meta")
    .all() as Array<{
    key: string;
    value: string;
  }>;
  for (const { key, value } of metaRows) {
    try {
      if (key === "counters") db.counters = JSON.parse(value);
      else if (key === "cadernosBrowser") db.cadernosBrowser = JSON.parse(value);
      else if (key === "cadernosTec" && !db.cadernosBrowser)
        db.cadernosBrowser = JSON.parse(value);
      else if (key === "encodingFixed") {
        (db as unknown as { _encodingFixed?: boolean })._encodingFixed =
          value === "true";
      }
    } catch (error) {
      console.error(`[sqliteEngine] meta inválida (${key}):`, error);
    }
  }

  // O que está de fato no disco, ANTES da normalização (que muda `db` no lugar).
  // Se o snapshot fosse tirado depois, os registros criados por migrações
  // (ex.: questionAttempts) pareceriam já gravados e nunca iriam para o disco,
  // enquanto o campo antigo era apagado de settings -> perda de dados.
  const diskRows = rowsOf(db);
  const diskMeta = metaOf(db);

  const { db: normalized, migrations } = normalizeDatabase(db);

  // Migração de dados: guarda o .sqlite antes de a próxima escrita aplicar
  // a mudança (a leitura em si não grava).
  if (migrations && migrations.length > 0) {
    backupBeforeMigration(DB_FILE, DATA_DIR, migrations.join("-"));
  }

  // A próxima escrita compara com o disco real e grava também o que a
  // normalização/migração alterou.
  _persisted = diskRows;
  _persistedMeta = diskMeta;
  _dbCache = normalized;
  return normalized;
}

export function writeDatabase(db: Database): void {
  _cacheVersion += 1;
  try {
    const handle = ensureOpen();
    persist(handle, db);
  } catch (error) {
    _dbCache = null;
    _lastWriteError = error instanceof Error ? error : new Error(String(error));
    console.error("[sqliteEngine] Error writing database:", error);
    throw _lastWriteError;
  }

  _dbCache = db;
  _lastWriteError = null;
}

export function now(): string {
  return new Date().toISOString();
}
