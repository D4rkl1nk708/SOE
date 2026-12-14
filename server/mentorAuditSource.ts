/**
 * Leitor somente-leitura da base para a auditoria do Mentor.
 *
 * A auditoria não pode criar `uploads/`, abrir o banco em modo de escrita nem
 * migrar base antiga. Este módulo lê o arquivo direto: JSON com
 * `normalizeDatabase` puro (recusa se precisaria gravar) ou SQLite com
 * `readOnly: true`.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Database } from "../shared/types";
import { normalizeDatabase } from "./storage/normalize";

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  close(): void;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (
    filename: string,
    options?: { readOnly?: boolean },
  ) => SqliteDatabase;
}

function getSqliteModule(): SqliteModule | null {
  const getBuiltin = (
    process as unknown as { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule;
  if (typeof getBuiltin !== "function") return null;
  try {
    return (getBuiltin("node:sqlite") as SqliteModule | undefined) ?? null;
  } catch {
    return null;
  }
}

function readJson(dir: string): Database {
  const file = path.join(dir, "database.json");
  if (!fs.existsSync(file)) {
    throw new Error(
      `Base JSON não encontrada em ${file}. Aponte o DATA_DIR para a base do aluno.`,
    );
  }
  const raw = fs.readFileSync(file, "utf-8").replace(/^\uFEFF/, "");
  const parsed = JSON.parse(raw);
  const { db, migrations } = normalizeDatabase(parsed);
  // `changed` é reparo em memória (o motor gravaria na próxima escrita); aqui
  // devolvemos o banco normalizado sem tocar no arquivo. Migração de dados,
  // que mudaria o significado das linhas, é recusada.
  if (migrations && migrations.length > 0) {
    throw new Error(
      "A base precisa de migração/normalização. Abra o app uma vez ou use uma cópia já migrada; " +
        "a auditoria não escreve no banco.",
    );
  }
  return db;
}

function readSqlite(dir: string): Database {
  const mod = getSqliteModule();
  if (!mod) {
    throw new Error(
      "node:sqlite indisponível. Rode com --experimental-sqlite ou use SOE_STORAGE=json.",
    );
  }
  const file = path.join(dir, "soe.sqlite");
  if (!fs.existsSync(file)) {
    throw new Error(
      `Base SQLite não encontrada em ${file}. Aponte o DATA_DIR para a base do aluno.`,
    );
  }
  // WAL: abrir o arquivo original em modo leitura ainda pode criar `-shm`.
  // Copiamos o banco e os sidecars para uma pasta temporária e lemos a cópia;
  // a base do aluno não recebe nem um byte.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "soe-audit-"));
  for (const suffix of ["", "-wal", "-shm"]) {
    if (fs.existsSync(`${file}${suffix}`)) {
      fs.copyFileSync(
        `${file}${suffix}`,
        path.join(temp, `soe.sqlite${suffix}`),
      );
    }
  }
  const handle = new mod.DatabaseSync(path.join(temp, "soe.sqlite"), {
    readOnly: true,
  });
  try {
    const table = handle
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'records'",
      )
      .get() as { name?: string } | undefined;
    if (!table?.name) {
      throw new Error(
        "Base SQLite sem a tabela records: não é uma base do SOE.",
      );
    }
    const db = {} as Database;
    for (const collection of ["users", "mentorTurn"] as const) {
      const rows = handle
        .prepare("SELECT data FROM records WHERE collection = ?")
        .all(collection) as Array<{ data: string }>;
      (db as unknown as Record<string, unknown>)[collection] = rows.map((row) =>
        JSON.parse(row.data),
      );
    }
    return db;
  } finally {
    handle.close();
    // Windows pode segurar a cópia recém-fechada (antivírus/indexador). A
    // pasta é temporária do sistema: falhar na limpeza não pode derrubar a
    // auditoria nem tocar na base do aluno.
    try {
      fs.rmSync(temp, { recursive: true, force: true });
    } catch {
      // Cópia órfã em %TEMP%; o arquivo do aluno continua intacto.
    }
  }
}

export function loadMentorAuditBase(
  dir: string,
  driver: "json" | "sqlite" | "auto" = "auto",
): { db: Database; driver: "json" | "sqlite" } {
  const chosen =
    driver === "auto"
      ? fs.existsSync(path.join(dir, "soe.sqlite"))
        ? "sqlite"
        : "json"
      : driver;
  return {
    db: chosen === "sqlite" ? readSqlite(dir) : readJson(dir),
    driver: chosen,
  };
}
