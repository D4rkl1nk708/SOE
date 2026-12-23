#!/usr/bin/env node
// Gera o pacote de questões do SOE (.zip) a partir de uma versão da base.
//
// Uso:
//   node scripts/build-question-package.mjs <dirBase> <saida.zip>
//     [--version X] [--min-app Y] [--changelog texto] [--tombstones arquivo.json]
//     [--previous <dir|zip|manifest>]
//
// <dirBase> é a pasta da versão da base (ex.: base/v1.5.5) contendo
// questoes.sqlite (preferido, lido somente-leitura via node:sqlite) ou os
// JSONs por disciplina, mais imagens/ e stats.json opcionais.
//
// O pacote contém manifest.json + questoes.ndjson + imagens/* referenciadas —
// nunca os JSONs duplicados nem o SQLite. A saída é exatamente o caminho
// dado; por padrão nada é gravado dentro do repositório do app.
//
// Questões anuladas na base não entram no pacote: viram tombstones
// (status "anulada"), somados aos de --tombstones (expurgadas de versões
// anteriores), para referências antigas do usuário sempre resolverem.
//
// Com --previous (pacote anterior: pasta da base, pasta do pacote
// extraído, .zip do pacote ou manifest.json), o manifesto ganha o diff
// contra essa versão — contagens de novas/removidas/alteradas em
// `diff` + linha de changelog —, ids removidos viram tombstones
// "expurgada", tombstones anteriores são carregados e o manifesto
// grava `questionDigests` para o próximo diff poder usar só o
// manifesto. Manifesto anterior sem questionDigests e sem
// questoes.ndjson ao lado não traz ids: nesse caso o gerador recusa e
// pede o zip ou a pasta. Sem --previous, nada disso é gerado.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const startedAt = Date.now();

function fail(message) {
  console.error(`erro: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--version") options.version = argv[++i];
    else if (arg === "--min-app") options.minApp = argv[++i];
    else if (arg === "--changelog") options.changelog = argv[++i];
    else if (arg === "--tombstones") options.tombstones = argv[++i];
    else if (arg === "--previous") options.previous = argv[++i];
    else if (arg.startsWith("--")) fail(`opção desconhecida: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length !== 2) {
    fail(
      "uso: node scripts/build-question-package.mjs <dirBase> <saida.zip> [--version X] [--min-app Y] [--changelog texto] [--tombstones arquivo.json] [--previous <dir|zip|manifest>]",
    );
  }
  for (const key of ["version", "minApp", "tombstones", "previous"]) {
    if (key in options && !options[key]) fail(`opção --${key} sem valor`);
  }
  return {
    dirBase: resolve(positional[0]),
    outPath: resolve(positional[1]),
    options,
  };
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

// --- leitura da base -------------------------------------------------------

async function readRowsFromSqlite(sqlitePath) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT id, banca, ano, orgao, cargo, concurso, numero_na_prova,
                disciplina, assunto, formato, enunciado, texto_apoio,
                alternativas, gabarito, anulada, imagem, fonte_prova_url,
                fonte_gabarito_url, fonte_tipo, atualidade, hash_texto
           FROM questoes ORDER BY disciplina, banca, ano, id`,
      )
      .all();
  } finally {
    db.close();
  }
}

function disciplineJsonFiles(dirBase) {
  return readdirSync(dirBase).filter(
    (f) => f.endsWith(".json") && f !== "stats.json" && f !== "manifest.json",
  );
}

function readRowsFromJson(dirBase) {
  const files = disciplineJsonFiles(dirBase);
  if (files.length === 0) {
    fail(`nenhum questoes.sqlite nem JSONs por disciplina em ${dirBase}`);
  }
  const rows = [];
  for (const file of files.sort()) {
    const parsed = JSON.parse(readFileSync(join(dirBase, file), "utf8"));
    if (!Array.isArray(parsed)) fail(`${file} não é um array de questões`);
    rows.push(...parsed);
  }
  return rows;
}

function parseAlternativas(raw, id) {
  if (raw === null || raw === undefined || raw === "") return [];
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(value)) fail(`alternativas inválidas na questão ${id}`);
  return value.map((alt) => ({
    letra: String(alt.letra),
    texto: String(alt.texto),
  }));
}

function toBankQuestion(row) {
  const question = {
    id: String(row.id),
    banca: String(row.banca),
    ano: Number(row.ano),
    orgao: row.orgao ?? "",
    cargo: row.cargo ?? "",
    concurso: row.concurso ?? "",
    numeroNaProva: Number(row.numero_na_prova ?? 0),
    disciplina: String(row.disciplina),
    assunto: String(row.assunto ?? "geral"),
    formato: String(row.formato),
    enunciado: String(row.enunciado),
    textoApoio: row.texto_apoio ?? null,
    alternativas: parseAlternativas(row.alternativas, row.id),
    gabarito: String(row.gabarito),
    imagem: row.imagem ?? null,
    atualidade: String(row.atualidade ?? "ok"),
    hashTexto: String(row.hash_texto ?? ""),
    fonteProvaUrl: row.fonte_prova_url ?? null,
    fonteGabaritoUrl: row.fonte_gabarito_url ?? null,
    fonteTipo: row.fonte_tipo ?? null,
  };
  if (
    question.formato !== "certo_errado" &&
    question.formato !== "multipla_escolha"
  ) {
    fail(`formato inválido (${question.formato}) na questão ${question.id}`);
  }
  if (!question.gabarito) fail(`questão sem gabarito: ${question.id}`);
  if (!question.hashTexto) fail(`questão sem hash_texto: ${question.id}`);
  return question;
}

/** Linhas da base (SQLite preferido, JSONs como reserva) + fonte legível. */
async function readBaseRows(dirBase) {
  const sqlitePath = join(dirBase, "questoes.sqlite");
  if (existsSync(sqlitePath)) {
    try {
      return {
        rows: await readRowsFromSqlite(sqlitePath),
        source: "questoes.sqlite (node:sqlite, somente leitura)",
      };
    } catch (error) {
      console.warn(
        `aviso: node:sqlite indisponível (${error.message}); usando JSONs por disciplina`,
      );
    }
  }
  return { rows: readRowsFromJson(dirBase), source: "JSONs por disciplina" };
}

// Campos da questão no pacote (espelha toBankQuestion): o digest do diff
// projeta nesses campos para pacote antigo sem um campo opcional não
// marcar a base inteira como alterada.
const QUESTION_FIELDS = [
  "id",
  "banca",
  "ano",
  "orgao",
  "cargo",
  "concurso",
  "numeroNaProva",
  "disciplina",
  "assunto",
  "formato",
  "enunciado",
  "textoApoio",
  "alternativas",
  "gabarito",
  "imagem",
  "atualidade",
  "hashTexto",
  "fonteProvaUrl",
  "fonteGabaritoUrl",
  "fonteTipo",
];

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Digest curto do conteúdo da questão, para diff entre versões. */
function questionDigest(question) {
  const projected = {};
  for (const field of QUESTION_FIELDS) {
    projected[field] = question[field] ?? null;
  }
  return sha256Hex(Buffer.from(canonicalJson(projected), "utf8")).slice(0, 16);
}

function digestsById(questions) {
  const digests = new Map();
  for (const question of questions) {
    const id = String(question.id);
    if (digests.has(id)) fail(`id duplicado no pacote anterior: ${id}`);
    digests.set(id, questionDigest(question));
  }
  return digests;
}

function parseNdjson(text, origin) {
  const questions = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      questions.push(JSON.parse(line));
    } catch {
      fail(`questoes.ndjson inválido em ${origin}`);
    }
  }
  return questions;
}

function manifestTombstones(manifest) {
  if (!Array.isArray(manifest?.tombstones)) return [];
  return manifest.tombstones
    .filter(
      (t) =>
        t &&
        typeof t.id === "string" &&
        (t.status === "expurgada" || t.status === "anulada") &&
        typeof t.retiredIn === "string",
    )
    .map((t) => ({
      id: t.id,
      status: t.status,
      retiredIn: t.retiredIn,
      ...(t.motivo ? { motivo: String(t.motivo) } : {}),
      ...(t.supersededBy ? { supersededBy: String(t.supersededBy) } : {}),
    }));
}

/**
 * Versão anterior a partir do manifesto (+ questoes.ndjson ao lado, se
 * houver). Manifesto sozinho só serve se trouxer questionDigests —
 * sem ids não há como saber o que foi removido, e inventar tombstone
 * parcial quebraria referências do usuário em silêncio.
 */
function previousFromManifest(manifest, manifestDir, origin) {
  const ndjsonPath = join(manifestDir, "questoes.ndjson");
  let digests;
  if (existsSync(ndjsonPath)) {
    digests = digestsById(
      parseNdjson(readFileSync(ndjsonPath, "utf8"), origin),
    );
  } else if (
    manifest.questionDigests &&
    typeof manifest.questionDigests === "object"
  ) {
    digests = new Map(
      Object.entries(manifest.questionDigests).map(([id, digest]) => [
        id,
        String(digest),
      ]),
    );
  } else {
    fail(
      `manifesto anterior sem ids das questões (${origin}): ele foi gerado sem --previous e não traz questionDigests; ` +
        "passe o .zip do pacote anterior ou a pasta (da base ou do pacote extraído)",
    );
  }
  return {
    version: String(manifest.packageVersion ?? "anterior"),
    digests,
    tombstones: manifestTombstones(manifest),
  };
}

/** Extrai manifest.json + questoes.ndjson de um zip de pacote anterior. */
function previousFromZip(zipPath) {
  const zip = readFileSync(zipPath);
  // EOCD: procura a assinatura de trás para frente (comentário ≤ 64 KiB).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65536); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail(`zip anterior inválido (sem diretório central): ${zipPath}`);
  const entries = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const wanted = new Map();
  for (let n = 0; n < entries; n++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) {
      fail(`zip anterior inválido (diretório central corrompido): ${zipPath}`);
    }
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === "manifest.json" || name === "questoes.ndjson") {
      if (zip.readUInt32LE(localOffset) !== 0x04034b50) {
        fail(`zip anterior inválido (entrada ${name} corrompida): ${zipPath}`);
      }
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const stored = zip.subarray(dataStart, dataStart + compressedSize);
      wanted.set(
        name,
        method === 8
          ? inflateRawSync(stored)
          : method === 0
            ? Buffer.from(stored)
            : fail(`zip anterior com método de compressão ${method} em ${name}`),
      );
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (!wanted.has("questoes.ndjson")) {
    fail(`zip anterior sem questoes.ndjson: ${zipPath}`);
  }
  const manifest = wanted.has("manifest.json")
    ? JSON.parse(wanted.get("manifest.json").toString("utf8"))
    : {};
  return {
    version: String(manifest.packageVersion ?? basename(zipPath)),
    digests: digestsById(
      parseNdjson(wanted.get("questoes.ndjson").toString("utf8"), zipPath),
    ),
    tombstones: manifestTombstones(manifest),
  };
}

/**
 * Lê a versão anterior de --previous: pasta da base, pasta do pacote
 * extraído, .zip do pacote ou manifest.json. Retorna versão, digest por
 * id das questões ativas e tombstones já existentes.
 */
async function readPrevious(previousPath) {
  if (!existsSync(previousPath)) {
    fail(`--previous não encontrado: ${previousPath}`);
  }
  if (statSync(previousPath).isDirectory()) {
    const ndjsonPath = join(previousPath, "questoes.ndjson");
    const manifestPath = join(previousPath, "manifest.json");
    if (existsSync(ndjsonPath)) {
      const manifest = existsSync(manifestPath)
        ? JSON.parse(readFileSync(manifestPath, "utf8"))
        : {};
      return {
        version: String(
          manifest.packageVersion ?? basename(previousPath).replace(/^v/i, ""),
        ),
        digests: digestsById(
          parseNdjson(readFileSync(ndjsonPath, "utf8"), previousPath),
        ),
        tombstones: manifestTombstones(manifest),
      };
    }
    if (
      existsSync(join(previousPath, "questoes.sqlite")) ||
      disciplineJsonFiles(previousPath).length > 0
    ) {
      const { rows } = await readBaseRows(previousPath);
      const questions = [];
      const tombstones = [];
      const statsPath = join(previousPath, "stats.json");
      const stats = existsSync(statsPath)
        ? JSON.parse(readFileSync(statsPath, "utf8"))
        : null;
      const version = String(
        stats?.versao ?? basename(previousPath).replace(/^v/i, ""),
      );
      for (const row of rows) {
        if (row.anulada === 1 || row.anulada === true) {
          tombstones.push({
            id: String(row.id),
            status: "anulada",
            retiredIn: version,
          });
        } else {
          questions.push(toBankQuestion(row));
        }
      }
      return { version, digests: digestsById(questions), tombstones };
    }
    if (existsSync(manifestPath)) {
      return previousFromManifest(
        JSON.parse(readFileSync(manifestPath, "utf8")),
        previousPath,
        previousPath,
      );
    }
    fail(
      `--previous é uma pasta sem questoes.ndjson, questoes.sqlite, JSONs da base nem manifest.json: ${previousPath}`,
    );
  }
  if (previousPath.toLowerCase().endsWith(".zip")) {
    return previousFromZip(previousPath);
  }
  if (previousPath.toLowerCase().endsWith(".json")) {
    return previousFromManifest(
      JSON.parse(readFileSync(previousPath, "utf8")),
      dirname(previousPath),
      previousPath,
    );
  }
  fail(`--previous deve ser pasta, .zip do pacote ou manifest.json: ${previousPath}`);
}

// --- escritor ZIP (store/deflate, CRC32 próprio) ---------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const dosTime =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  const dosDate =
    ((Math.max(1980, date.getFullYear()) - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  return { dosTime, dosDate };
}

/** entries: [{name, data:Buffer, compress:boolean}] → Buffer do zip. */
function buildZip(entries) {
  const { dosTime, dosDate } = dosDateTime(new Date());
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const method = entry.compress ? 8 : 0;
    const stored = entry.compress
      ? deflateRawSync(entry.data, { level: 9 })
      : entry.data;
    if (entry.data.length > 0xffffffff || stored.length > 0xffffffff) {
      fail(`arquivo grande demais para zip sem zip64: ${entry.name}`);
    }
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // versão necessária
    local.writeUInt16LE(0x0800, 6); // flag UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, stored);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // versão que criou
    central.writeUInt16LE(20, 6); // versão necessária
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    // extra/comentário/disco/atributos internos = 0
    central.writeUInt32LE(0, 38); // atributos externos
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + stored.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// --- principal -------------------------------------------------------------

const { dirBase, outPath, options } = parseArgs(process.argv.slice(2));
if (!existsSync(dirBase) || !statSync(dirBase).isDirectory()) {
  fail(`diretório da base não encontrado: ${dirBase}`);
}

const statsPath = join(dirBase, "stats.json");
const stats = existsSync(statsPath)
  ? JSON.parse(readFileSync(statsPath, "utf8"))
  : null;

const packageVersion =
  options.version ?? stats?.versao ?? basename(dirBase).replace(/^v/i, "");
if (!packageVersion) fail("versão do pacote desconhecida; use --version");

let minAppVersion = options.minApp;
if (!minAppVersion) {
  try {
    const pkgPath = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "package.json",
    );
    minAppVersion = JSON.parse(readFileSync(pkgPath, "utf8")).version;
  } catch {
    minAppVersion = "0.0.0";
  }
}

const { rows, source } = await readBaseRows(dirBase);

const questions = [];
const tombstones = [];
const seenIds = new Set();
for (const row of rows) {
  const id = String(row.id);
  if (seenIds.has(id)) fail(`id duplicado na base: ${id}`);
  seenIds.add(id);
  if (row.anulada === 1 || row.anulada === true) {
    tombstones.push({ id, status: "anulada", retiredIn: packageVersion });
    continue;
  }
  questions.push(toBankQuestion(row));
}

if (options.tombstones) {
  const extra = JSON.parse(readFileSync(resolve(options.tombstones), "utf8"));
  if (!Array.isArray(extra)) fail("--tombstones deve ser um array JSON");
  const known = new Set(tombstones.map((t) => t.id));
  for (const t of extra) {
    if (!t.id || (t.status !== "expurgada" && t.status !== "anulada")) {
      fail(`tombstone inválido em --tombstones: ${JSON.stringify(t)}`);
    }
    if (seenIds.has(t.id) && questions.some((q) => q.id === t.id)) {
      fail(`tombstone ${t.id} ainda existe como questão ativa na base`);
    }
    if (!known.has(t.id)) {
      tombstones.push({
        id: String(t.id),
        status: t.status,
        retiredIn: String(t.retiredIn ?? packageVersion),
        ...(t.motivo ? { motivo: String(t.motivo) } : {}),
        ...(t.supersededBy ? { supersededBy: String(t.supersededBy) } : {}),
      });
      known.add(t.id);
    }
  }
}

// Diff contra a versão anterior (--previous): ids removidos viram
// tombstone "expurgada" (anulada na base nova já entrou como "anulada"
// e tem precedência), tombstones anteriores são carregados enquanto a
// questão seguir fora, e as contagens vão para manifesto + changelog.
let diff = null;
let questionDigests = null;
if (options.previous) {
  const previous = await readPrevious(resolve(options.previous));
  const currentDigests = digestsById(questions);
  let added = 0;
  let changed = 0;
  for (const [id, digest] of currentDigests) {
    if (!previous.digests.has(id)) added++;
    else if (previous.digests.get(id) !== digest) changed++;
  }
  const removedIds = [...previous.digests.keys()].filter(
    (id) => !currentDigests.has(id),
  );
  const knownTombstones = new Set(tombstones.map((t) => t.id));
  for (const id of removedIds) {
    if (knownTombstones.has(id)) continue;
    tombstones.push({
      id,
      status: "expurgada",
      retiredIn: packageVersion,
      motivo: `removida na v${packageVersion} (diff com a v${previous.version})`,
    });
    knownTombstones.add(id);
  }
  for (const tombstone of previous.tombstones) {
    // Questão que voltou à base não é tombstone; quem já tem registro
    // nesta versão (anulada/expurgada/--tombstones) mantém o seu.
    if (currentDigests.has(tombstone.id)) continue;
    if (knownTombstones.has(tombstone.id)) continue;
    tombstones.push(tombstone);
    knownTombstones.add(tombstone.id);
  }
  diff = {
    previousVersion: previous.version,
    added,
    removed: removedIds.length,
    changed,
  };
  questionDigests = Object.fromEntries(currentDigests);
}

const plural = (n, singular, pluralForm) =>
  `${n} ${n === 1 ? singular : pluralForm}`;
const diffChangelog = diff
  ? `Desde a v${diff.previousVersion}: ${plural(diff.added, "questão nova", "questões novas")}, ` +
    `${plural(diff.removed, "removida", "removidas")}, ` +
    `${plural(diff.changed, "alterada", "alteradas")} (total de ${questions.length}).`
  : null;
const changelog =
  [options.changelog, diffChangelog].filter(Boolean).join("\n") || undefined;

// Imagens referenciadas (deduplicadas); órfãs em imagens/ ficam fora.
const imageNames = [
  ...new Set(questions.map((q) => q.imagem).filter(Boolean)),
].sort();
const imageEntries = [];
for (const name of imageNames) {
  if (!name.startsWith("imagens/") || name.includes("..")) {
    fail(`caminho de imagem inválido na base: ${name}`);
  }
  const filePath = join(dirBase, name);
  if (!existsSync(filePath))
    fail(`imagem referenciada ausente na base: ${name}`);
  imageEntries.push({ name, data: readFileSync(filePath), compress: false });
}
const imagesDir = join(dirBase, "imagens");
const orphanImages = existsSync(imagesDir)
  ? readdirSync(imagesDir).filter((f) => !imageNames.includes(`imagens/${f}`))
      .length
  : 0;

const ndjson = Buffer.from(
  questions.map((q) => JSON.stringify(q)).join("\n") + "\n",
  "utf8",
);

const countBy = (keyOf) => {
  const counts = {};
  for (const q of questions) counts[keyOf(q)] = (counts[keyOf(q)] ?? 0) + 1;
  return counts;
};

const parts = [
  { name: "questoes.ndjson", sha256: sha256Hex(ndjson), size: ndjson.length },
  ...imageEntries.map((entry) => ({
    name: entry.name,
    sha256: sha256Hex(entry.data),
    size: entry.data.length,
  })),
];

const manifest = {
  formatVersion: 1,
  packageVersion,
  schemaVersion: 1,
  minAppVersion,
  publishedAt: new Date().toISOString(),
  total: questions.length,
  counts: {
    disciplina: countBy((q) => q.disciplina),
    banca: countBy((q) => q.banca),
    ano: countBy((q) => String(q.ano)),
    // Taxonomia real de assuntos: é o que permite ao Mentor reconhecer
    // pedido só de assunto ("manda 10 de crase") sem carregar a base.
    assunto: countBy((q) => q.assunto),
  },
  parts,
  ...(changelog ? { changelog } : {}),
  ...(diff ? { diff, questionDigests } : {}),
  ...(stats?.audit &&
  typeof stats.audit.quebrada === "number" &&
  typeof stats.audit.disciplina === "number" &&
  typeof stats.audit.gabaritoErro === "number"
    ? {
        audit: {
          quebrada: stats.audit.quebrada,
          disciplina: stats.audit.disciplina,
          gabaritoErro: stats.audit.gabaritoErro,
        },
      }
    : {}),
  ...(tombstones.length > 0 ? { tombstones } : {}),
};

const zip = buildZip([
  {
    name: "manifest.json",
    data: Buffer.from(JSON.stringify(manifest, null, 1) + "\n", "utf8"),
    compress: true,
  },
  { name: "questoes.ndjson", data: ndjson, compress: true },
  ...imageEntries,
]);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, zip);

const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
console.log(`pacote de questões v${packageVersion} gerado de ${source}`);
console.log(
  `  questões: ${questions.length} (tombstones: ${tombstones.length})`,
);
if (diffChangelog) console.log(`  diff: ${diffChangelog}`);
console.log(
  `  por disciplina: ${Object.entries(manifest.counts.disciplina)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
);
console.log(
  `  por banca: ${Object.entries(manifest.counts.banca)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
);
console.log(
  `  por ano: ${Object.entries(manifest.counts.ano)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
);
console.log(
  `  por assunto: ${Object.keys(manifest.counts.assunto).length} assuntos, ` +
    `${Object.values(manifest.counts.assunto).reduce((sum, v) => sum + v, 0)} questões`,
);
console.log(
  `  imagens: ${imageEntries.length} referenciadas${orphanImages ? ` (${orphanImages} órfãs fora do pacote)` : ""}`,
);
console.log(`  questoes.ndjson: ${mib(ndjson.length)}`);
console.log(`  saída: ${outPath}`);
console.log(`  tamanho do zip: ${zip.length} bytes (${mib(zip.length)})`);
console.log(`  sha256 do zip: ${sha256Hex(zip)}`);
console.log(`  minAppVersion: ${minAppVersion}`);
console.log(`  tempo: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
