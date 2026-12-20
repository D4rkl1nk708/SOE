import * as fs from "fs";
import * as path from "path";
import type { Database } from "../../shared/types";
import {
  DatabaseCorruptError,
  getEmptyCounters,
  normalizeDatabase,
} from "./normalize";
import { backupBeforeMigration } from "./backup";
import { DATABASE_ARRAY_COLLECTIONS } from "../../shared/databaseCollections";

/**
 * Motor SQLite (node:sqlite) para o SOE.
 *
 * Estratégia: "document store" em duas tabelas (records/meta) com escrita
 * INCREMENTAL — só as linhas que mudaram são gravadas, dentro de uma transação.
 *
 * Antes: cada mutação fazia JSON.stringify do banco inteiro e reescrevia um
 * arquivo único. Agora: transação + WAL + diff por registro.
 */

// Todas as coleções de Database, da lista canônica compartilhada. A lista
// local antiga não tinha conceptConfusions/mentorSessions/extraCollections:
// essas linhas existiam em memória e sumiam no restart.
const COLLECTIONS = DATABASE_ARRAY_COLLECTIONS;

type Collection = string;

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
  const db: Record<string, unknown> = {
    cadernosBrowser: {},
    counters: getEmptyCounters(),
  };
  for (const collection of COLLECTIONS) db[collection] = [];
  return db as unknown as Database;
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

const warnedRowKeys = new Set<string>();

function warnRowKeyOnce(signature: string, message: string): void {
  if (warnedRowKeys.has(signature)) return;
  warnedRowKeys.add(signature);
  console.warn(message);
}

/**
 * Linhas por coleção com chave de armazenamento estável.
 *
 * Id duplicado ou ausente NÃO colapsa mais em silêncio (o Map por
 * String(id) fazia a última linha sobrescrever as anteriores e todas as
 * sem id viravam a chave "undefined"): a primeira ocorrência mantém a
 * chave normal (compatível com bancos já gravados) e as demais ganham
 * chave sintética de armazenamento, com aviso no log. O `data` gravado é
 * a linha original, então a leitura devolve todas as linhas.
 * Coleção desconhecida (array fora da lista canônica) também persiste.
 */
function rowsOf(
  db: Database,
  warn = false,
): Map<Collection, Map<string, string>> {
  const raw = db as unknown as Record<string, unknown>;
  const collections = new Set<string>(COLLECTIONS);
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value)) collections.add(key);
  }
  const target = new Map<Collection, Map<string, string>>();
  for (const collection of collections) {
    const records = Array.isArray(raw[collection])
      ? (raw[collection] as unknown[])
      : [];
    const map = new Map<string, string>();
    records.forEach((record, index) => {
      const id =
        record && typeof record === "object"
          ? ((record as { id?: unknown }).id ??
            // extraCollections tem `key` como chave primária, não `id`.
            (collection === "extraCollections"
              ? (record as { key?: unknown }).key
              : undefined))
          : undefined;
      const base = id != null && id !== "" ? String(id) : null;
      let key = base;
      if (key === null || map.has(key)) {
        if (warn) {
          warnRowKeyOnce(
            `${collection}:${base ?? "<sem-id>"}`,
            base === null
              ? `[sqliteEngine] Coleção ${collection} tem linha sem id; ` +
                  `preservada com chave sintética de armazenamento.`
              : `[sqliteEngine] Coleção ${collection} tem id duplicado ` +
                  `(${base}); linhas preservadas com chave sintética.`,
          );
        }
        key =
          base === null
            ? `\u0000noid\u0000${index}`
            : `\u0000dup\u0000${base}\u0000${index}`;
        while (map.has(key)) key += "\u0000";
      }
      map.set(key, JSON.stringify(record ?? null));
    });
    target.set(collection, map);
  }
  return target;
}

const META_KNOWN_KEYS = new Set([
  "counters",
  "cadernosBrowser",
  "encodingFixed",
]);

function metaOf(db: Database): Map<string, string> {
  const meta = new Map<string, string>([
    ["counters", JSON.stringify(db.counters ?? getEmptyCounters())],
    ["cadernosBrowser", JSON.stringify(db.cadernosBrowser ?? {})],
    [
      "encodingFixed",
      String(
        (db as unknown as { _encodingFixed?: boolean })._encodingFixed ?? true,
      ),
    ],
  ]);
  // Campo de topo desconhecido e não-array (versão mais nova do app):
  // persiste em meta em vez de sumir no restart. _mergeReport é
  // metadado transitório e nunca é gravado.
  for (const [key, value] of Object.entries(
    db as unknown as Record<string, unknown>,
  )) {
    if (
      META_KNOWN_KEYS.has(key) ||
      key === "_encodingFixed" ||
      key === "_mergeReport" ||
      Array.isArray(value) ||
      value === undefined
    ) {
      continue;
    }
    meta.set(`extra:${key}`, JSON.stringify(value));
  }
  return meta;
}

/** Grava somente o que mudou, em uma transação. */
function persist(handle: SqliteDatabase, db: Database): void {
  const target = rowsOf(db, true);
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
    const allCollections = new Set([
      ..._persisted.keys(),
      ...target.keys(),
    ]);
    for (const collection of allCollections) {
      if (collection === "tecSnapshots") continue;
      const previous = _persisted.get(collection) ?? new Map<string, string>();
      const next = target.get(collection) ?? new Map<string, string>();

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
    const deleteMeta = handle.prepare("DELETE FROM meta WHERE key = ?");
    for (const key of _persistedMeta.keys()) {
      if (!meta.has(key)) deleteMeta.run(key);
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
  // Coleções canônicas + qualquer coleção gravada no disco (desconhecida
  // desta versão): nada que está no banco fica invisível na leitura.
  const storedCollections = handle
    .prepare("SELECT DISTINCT collection FROM records")
    .all() as Array<{ collection: string }>;
  const collectionsToRead = new Set<string>([
    ...COLLECTIONS,
    ...storedCollections.map((row) => row.collection),
  ]);
  for (const collection of collectionsToRead) {
    if (collection === "tecSnapshots") continue;
    const rows = handle
      .prepare(
        "SELECT data FROM records WHERE collection = ? ORDER BY rowid",
      )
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
    // Dedupe só de cópia idêntica: snapshot legado com id repetido e
    // conteúdo distinto é preservado, não colapsado pelo id.
    const seen = new Set(
      (db.browserSnapshots || []).map((s: any) => JSON.stringify(s)),
    );
    const merged = [...(db.browserSnapshots || [])];
    for (const row of legacySnapshotRows) {
      const parsed = JSON.parse(row.data);
      const key = JSON.stringify(parsed);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(parsed);
      }
    }
    db.browserSnapshots = merged as typeof db.browserSnapshots;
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
      } else if (key.startsWith("extra:")) {
        (db as unknown as Record<string, unknown>)[key.slice(6)] =
          JSON.parse(value);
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
