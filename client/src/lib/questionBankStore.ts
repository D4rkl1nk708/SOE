/**
 * Store do banco de questões próprio (base SOE) no cliente.
 *
 * Banco Dexie SEPARADO (`SOE_Questoes`), nas duas plataformas (renderer do
 * Electron e Android/WebView): nunca o `SOE_Local`, nunca o `Database` do
 * usuário. O pacote de questões é artefato somente-leitura, versionado e
 * substituível inteiro; não entra em backup/merge/export do aluno e pode ser
 * apagado e reimportado sem tocar em tentativa, favorito ou revisão.
 *
 * Troca de versão (staging lógico por `_v`):
 * 1. o pacote novo é gravado com `_v = packageVersion` sem mexer no ativo;
 * 2. contagens gravadas são conferidas contra o pacote parseado;
 * 3. só então o ponteiro `meta.activeVersion` é gravado (por último, numa
 *    transação só com `previousVersion`);
 * 4. a versão anterior fica para `rollbackBank()`; versões além de 2 são
 *    apagadas. Falha em qualquer etapa apaga o staging e a versão ativa
 *    continua intacta e consultável.
 *
 * Leitura: as 12.863 questões da versão ativa são carregadas inteiras para a
 * memória uma vez (cache invalidado em importação/rollback) e filtradas pela
 * camada pura de `@shared/questionBank`. Medição de referência (desktop,
 * IndexedDB quente): structured-clone de ~13k registros pequenos fica na
 * casa de dezenas de ms; o tempo real é logado em `console.debug` a cada
 * carga fria para conferir no aparelho. Filtrar/facetar em memória sobre
 * 12,8k itens é sub-ms a poucos ms, então não há query indexada por fatia —
 * os índices Dexie existem para limpeza por versão e busca pontual por id.
 */
import { Capacitor } from "@capacitor/core";
import Dexie, { type Table } from "dexie";
import {
  BANK_SUPPORTED_SCHEMA_VERSION,
  compareVersions,
  drawQuestions,
  facetCounts,
  filterQuestions,
  parseQuestionPackage,
  validateManifest,
  type BankFilter,
  type BankManifest,
  type BankQuestion,
  type BankTombstone,
  type BankUserState,
} from "@shared/questionBank";

// __APP_VERSION__ é injetado pelo Vite a partir do package.json
// (vite.config.ts `define`), mesmo padrão de hooks/useAutoUpdate.ts. Fora do
// bundler (vitest) fica indefinido e a checagem de minAppVersion é pulada.
declare const __APP_VERSION__: string;
declare const __QUESTION_BANK_PACKAGE_URL__: string;

export const QUESTION_BANK_DB_NAME = "SOE_Questoes";

const BULK_CHUNK = 1000;

export interface BankStatus {
  installed: boolean;
  version?: string;
  total: number;
  publishedAt?: string;
  importedAt?: string;
  counts?: BankManifest["counts"];
  audit?: BankManifest["audit"];
  previousVersion?: string;
  /** Dias desde a publicação do pacote (ou da importação, se sem data). */
  ageDays?: number;
  /**
   * O origin foi marcado persistente (`navigator.storage.persist()` após a
   * importação)? `undefined` = API ausente ou ainda não pedido neste
   * aparelho; `false` = o navegador recusou (risco de evicção do Dexie).
   */
  storagePersisted?: boolean;
  bundledInstallError?: string;
}

export interface BankUpdateCheck {
  available: boolean;
  manifest?: BankManifest;
  currentVersion?: string;
}

export interface BankStorageEstimate {
  usage?: number;
  quota?: number;
  /** quota - usage, quando os dois são conhecidos. */
  available?: number;
}

export interface BankMetaForMentor {
  installed: true;
  version: string;
  total: number;
  counts?: BankManifest["counts"];
  /** Taxonomia real de assuntos da base instalada (chaves de counts.assunto). */
  assuntos?: string[];
  ageDays?: number;
  /** Quando este resumo foi lido do Dexie neste aparelho (ISO). */
  readAt: string;
}

/** Meta persistido vale por 24h; depois é "não confirmado", não fato. */
export const BANK_META_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * O meta ainda confirma a base? Sem `readAt` válido, ou lido há mais de
 * 24h, não confirma — ciclo/contexto devem declarar ausência/não
 * confirmado em vez de afirmar a versão antiga.
 */
export function isBankMetaFresh(
  meta: { readAt?: unknown } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!meta || typeof meta.readAt !== "string") return false;
  const readAt = Date.parse(meta.readAt);
  if (Number.isNaN(readAt)) return false;
  const age = now - readAt;
  return age >= -5 * 60_000 && age <= BANK_META_MAX_AGE_MS;
}

type StoredQuestion = BankQuestion & { _v: string };
type StoredImage = { name: string; _v: string; blob: Blob };
type StoredTombstone = BankTombstone & { _v: string };
type MetaRecord = { key: string; value: unknown };

interface VersionMeta {
  manifest: BankManifest;
  importedAt: string;
  total: number;
}

class QuestionBankDb extends Dexie {
  meta!: Table<MetaRecord, string>;
  questions!: Table<StoredQuestion, [string, string]>;
  images!: Table<StoredImage, [string, string]>;
  tombstones!: Table<StoredTombstone, [string, string]>;

  constructor() {
    super(QUESTION_BANK_DB_NAME);
    // PK composta [id+_v]: o mesmo id existe na versão ativa e na anterior
    // (rollback), então `id` sozinho colidiria entre versões.
    this.version(1).stores({
      meta: "key",
      questions:
        "[id+_v], _v, disciplina, assunto, banca, ano, formato, [_v+disciplina], [_v+banca], [_v+ano]",
      images: "[name+_v], _v",
      tombstones: "[id+_v], _v",
    });
  }
}

let dbInstance: QuestionBankDb | null = null;

function db(): QuestionBankDb {
  if (!dbInstance) dbInstance = new QuestionBankDb();
  return dbInstance;
}

/* ------------------------------------------------------------------ */
/* Lógica pura (testável sem IndexedDB)                                */
/* ------------------------------------------------------------------ */

/** Idade em dias inteiros desde `iso` até `now`; undefined se inválida. */
export function bankAgeDays(
  iso: string | undefined | null,
  now: Date = new Date(),
): number | undefined {
  if (!iso) return undefined;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return undefined;
  const diff = now.getTime() - then;
  if (diff < 0) return 0;
  return Math.floor(diff / 86_400_000);
}

/**
 * O app atende ao `minAppVersion` do pacote? Sem versão do app conhecida
 * (fora do bundler) ou sem mínimo declarado, não bloqueia.
 */
export function satisfiesMinAppVersion(
  appVersion: string | undefined | null,
  minAppVersion: string | undefined | null,
): boolean {
  if (!appVersion || !minAppVersion) return true;
  return compareVersions(appVersion, minAppVersion) >= 0;
}

/** Há atualização? Sem base instalada, qualquer manifesto válido serve. */
export function isBankUpdateAvailable(
  currentVersion: string | undefined | null,
  remoteVersion: string,
): boolean {
  if (!currentVersion) return true;
  return compareVersions(remoteVersion, currentVersion) > 0;
}

/**
 * Quais versões apagar para manter no máximo ativa + anterior.
 * Nunca inclui ativa/anterior, mesmo que apareçam duplicadas na lista.
 */
export function bankVersionsToDelete(
  presentVersions: Iterable<string>,
  activeVersion: string | undefined | null,
  previousVersion: string | undefined | null,
): string[] {
  const keep = new Set(
    [activeVersion, previousVersion].filter(
      (v): v is string => typeof v === "string" && v.length > 0,
    ),
  );
  return [...new Set(presentVersions)].filter((v) => !keep.has(v));
}

/** Erro de cota do IndexedDB (nome varia por motor; Dexie preserva o nome). */
export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    (err as { code?: unknown }).code === 22
  );
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** Monta o BankStatus a partir dos metadados persistidos (puro). */
export function buildBankStatus(args: {
  activeVersion?: string | null;
  previousVersion?: string | null;
  versionMeta?: VersionMeta | null;
  storagePersisted?: boolean;
  now?: Date;
}): BankStatus {
  const { activeVersion, previousVersion, versionMeta } = args;
  if (!activeVersion || !versionMeta) {
    return { installed: false, total: 0 };
  }
  const publishedAt = versionMeta.manifest.publishedAt;
  return {
    installed: true,
    version: activeVersion,
    total: versionMeta.total,
    publishedAt,
    importedAt: versionMeta.importedAt,
    counts: versionMeta.manifest.counts,
    audit: versionMeta.manifest.audit,
    previousVersion: previousVersion ?? undefined,
    ageDays: bankAgeDays(publishedAt ?? versionMeta.importedAt, args.now),
    storagePersisted: args.storagePersisted,
  };
}

/* ------------------------------------------------------------------ */
/* Metadados / status                                                  */
/* ------------------------------------------------------------------ */

async function readMeta<T>(key: string): Promise<T | undefined> {
  const record = await db().meta.get(key);
  return record?.value as T | undefined;
}

async function readPointers(): Promise<{
  activeVersion?: string;
  previousVersion?: string;
}> {
  const [activeVersion, previousVersion] = await Promise.all([
    readMeta<string>("activeVersion"),
    readMeta<string>("previousVersion"),
  ]);
  return { activeVersion, previousVersion };
}

async function readBankStatus(): Promise<BankStatus> {
  const { activeVersion, previousVersion } = await readPointers();
  if (!activeVersion) return { installed: false, total: 0 };
  const [versionMeta, storagePersisted] = await Promise.all([
    readMeta<VersionMeta>(`version:${activeVersion}`),
    readMeta<boolean>("storagePersisted"),
  ]);
  return buildBankStatus({
    activeVersion,
    previousVersion,
    versionMeta,
    storagePersisted:
      typeof storagePersisted === "boolean" ? storagePersisted : undefined,
  });
}

let bundledInstall: Promise<BankStatus> | undefined;
let bundledInstallFailed = false;

export async function getBankStatus({
  retryBundledInstall = false,
}: { retryBundledInstall?: boolean } = {}): Promise<BankStatus> {
  const status = await readBankStatus();
  const packageUrl =
    typeof __QUESTION_BANK_PACKAGE_URL__ === "string"
      ? __QUESTION_BANK_PACKAGE_URL__
      : "";
  if (status.installed || !packageUrl) return status;

  if (!bundledInstall || (retryBundledInstall && bundledInstallFailed)) {
    bundledInstallFailed = false;
    bundledInstall = importBankPackageFromUrl(packageUrl, {
      onlyIfMissing: true,
    }).catch((error: unknown) => {
      bundledInstallFailed = true;
      return {
        ...status,
        bundledInstallError:
          error instanceof Error
            ? error.message
            : "Falha ao preparar o pacote.",
      };
    });
  }
  return bundledInstall;
}

/**
 * Pede armazenamento persistente ao navegador/WebView (best-effort): sem
 * isso o IndexedDB da base pode ser evictado sob pressão de espaço. Grava
 * o resultado em `meta.storagePersisted` para o status mostrar a flag em
 * qualquer abertura. Retorna o resultado, ou `undefined` sem a API.
 * Nunca lança — persistência é proteção extra, não trava a importação.
 */
export async function requestBankStoragePersistence(
  storage: Pick<StorageManager, "persist"> | undefined = globalThis.navigator
    ?.storage,
): Promise<boolean | undefined> {
  try {
    if (!storage?.persist) return undefined;
    const persisted = await storage.persist();
    try {
      await db().meta.put({ key: "storagePersisted", value: persisted });
    } catch {
      // Flag é diagnóstico; o pedido em si já valeu.
    }
    return persisted;
  } catch {
    return undefined;
  }
}

/** Resumo enxuto para o bloco de contexto do Mentor; null sem base. */
export async function getBankMetaForMentor(): Promise<BankMetaForMentor | null> {
  const status = await getBankStatus();
  if (!status.installed || !status.version) return null;
  // Assuntos reais da base: do manifesto (counts.assunto) quando o pacote
  // os traz; pacote antigo sem o campo deriva das questões carregadas
  // (cache em memória, mesma carga da aba Questões), para o Mentor
  // reconhecer pedido só de assunto também com pacote antigo.
  let counts = status.counts;
  let assuntoCounts = counts?.assunto;
  if (!assuntoCounts || Object.keys(assuntoCounts).length === 0) {
    try {
      const questions = await loadAllBankQuestions();
      if (questions.length > 0) {
        assuntoCounts = {};
        for (const question of questions) {
          assuntoCounts[question.assunto] =
            (assuntoCounts[question.assunto] ?? 0) + 1;
        }
        counts = counts
          ? { ...counts, assunto: assuntoCounts }
          : {
              disciplina: {},
              banca: {},
              ano: {},
              assunto: assuntoCounts,
            };
      }
    } catch {
      // Sem derivação o meta continua válido; assuntos fica vazio e o
      // Mentor não inventa fatia de assunto que não conhece.
      assuntoCounts = undefined;
    }
  }
  return {
    installed: true,
    version: status.version,
    total: status.total,
    counts,
    assuntos: Object.keys(assuntoCounts ?? {}),
    ageDays: status.ageDays,
    // Carimbo da leitura: quem persiste (servidor/local) guarda junto e
    // quem lê do persistido ignora meta com mais de 24h.
    readAt: new Date().toISOString(),
  };
}

/**
 * Payload gravado em `settings.questionBankMeta`: o resumo da base com
 * `readAt` fresco, ou a ausência declarada (`installed: false`) também
 * carimbada. É o canal pelo qual o ciclo proativo (servidor e aparelho)
 * enxerga a base sem ler o Dexie; meta com mais de 24h não confirma a
 * base (`isBankMetaFresh`), então importação, rollback e abertura do app
 * regravam este resumo em vez de depender de o aluno abrir o Mentor.
 */
export type BankMetaSettingsPayload =
  | BankMetaForMentor
  | { installed: false; readAt: string };

export function bankMetaSettingsPayload(
  meta: BankMetaForMentor | null,
  now: Date = new Date(),
): BankMetaSettingsPayload {
  return meta ?? { installed: false, readAt: now.toISOString() };
}

/** Quem grava o payload em settings (injetável nos testes). */
export type BankMetaSettingsWriter = (
  payload: BankMetaSettingsPayload,
) => Promise<void>;

/**
 * Caminho existente de settings, o mesmo do resto do app: no aparelho
 * (Capacitor) `localUpdateSettings` do Dexie do usuário; no desktop/web
 * a mutation tRPC `auth.updateSettings` do servidor (mesma URL e
 * transformer de `main.tsx`). Import dinâmico nos dois lados para não
 * puxar localDb/tRPC para quem só lê questões.
 */
async function writeBankMetaToSettings(
  payload: BankMetaSettingsPayload,
): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const { localUpdateSettings } = await import("./localDb");
    await localUpdateSettings({ questionBankMeta: payload });
    return;
  }
  if (typeof window === "undefined") return;
  const [{ createTRPCClient, httpBatchLink }, { default: superjson }] =
    await Promise.all([import("@trpc/client"), import("superjson")]);
  const apiBase = (import.meta.env?.VITE_API_URL as string) || "";
  const client = createTRPCClient<import("../../../server/routers").AppRouter>({
    links: [
      httpBatchLink({
        url: apiBase ? `${apiBase.replace(/\/$/, "")}/api/trpc` : "/api/trpc",
        transformer: superjson,
        fetch(input, init) {
          return globalThis.fetch(input, {
            ...(init ?? {}),
            credentials: "include",
          });
        },
      }),
    ],
  });
  await client.auth.updateSettings.mutate({ questionBankMeta: payload });
}

/**
 * Regrava `settings.questionBankMeta` a partir do Dexie agora
 * (best-effort, nunca lança): chamado após importação/rollback e na
 * abertura do app, para o ciclo proativo não declarar ausência só
 * porque o meta anterior passou de 24h sem o Mentor abrir. Retorna
 * `true` se gravou.
 */
export async function refreshBankMetaInSettings(
  writer: BankMetaSettingsWriter = writeBankMetaToSettings,
): Promise<boolean> {
  try {
    const meta = await getBankMetaForMentor();
    await writer(bankMetaSettingsPayload(meta));
    return true;
  } catch {
    return false;
  }
}

/** Estimativa de espaço do origin (navigator.storage.estimate), se houver. */
export async function bankStorageEstimate(): Promise<BankStorageEstimate | null> {
  try {
    const storage = globalThis.navigator?.storage;
    if (!storage?.estimate) return null;
    const { usage, quota } = await storage.estimate();
    return {
      usage,
      quota,
      available:
        typeof usage === "number" && typeof quota === "number"
          ? Math.max(0, quota - usage)
          : undefined,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Cache em memória das questões da versão ativa                       */
/* ------------------------------------------------------------------ */

let cachedQuestions: { version: string; items: BankQuestion[] } | null = null;
let loadingQuestions: Promise<BankQuestion[]> | null = null;

function invalidateQuestionCache(): void {
  cachedQuestions = null;
  loadingQuestions = null;
}

/**
 * Todas as questões da versão ativa (sem `_v`), com cache em memória
 * invalidado em importação/rollback. Sem base instalada: lista vazia.
 */
export async function loadAllBankQuestions(): Promise<BankQuestion[]> {
  let { activeVersion } = await readPointers();
  if (!activeVersion) activeVersion = (await getBankStatus()).version;
  if (!activeVersion) return [];
  if (cachedQuestions?.version === activeVersion) {
    return cachedQuestions.items;
  }
  if (!loadingQuestions) {
    const version = activeVersion;
    loadingQuestions = (async () => {
      const started = performance.now();
      const stored = await db().questions.where("_v").equals(version).toArray();
      const items = stored.map(({ _v: _ignored, ...question }) => question);
      // Medição da carga fria (12.863 registros na v1.5.5): conferir no
      // aparelho real; se passar de ~1 s, paginar por disciplina.
      console.debug(
        `[banco-questoes] ${items.length} questões (v${version}) carregadas em ${Math.round(performance.now() - started)} ms`,
      );
      cachedQuestions = { version, items };
      return items;
    })().finally(() => {
      loadingQuestions = null;
    });
  }
  return loadingQuestions;
}

/* ------------------------------------------------------------------ */
/* Consulta (camada pura de @shared/questionBank sobre o cache)        */
/* ------------------------------------------------------------------ */

export interface QueryBankOptions {
  limit?: number;
  offset?: number;
}

function splitQueryArgs(
  userStateOrOptions: BankUserState | QueryBankOptions | undefined,
  options: QueryBankOptions | undefined,
): { userState?: BankUserState; options: QueryBankOptions } {
  // Aceita queryBank(filter, {limit, offset}) além da forma canônica
  // queryBank(filter, userState, {limit, offset}).
  if (
    !options &&
    userStateOrOptions &&
    ("limit" in userStateOrOptions || "offset" in userStateOrOptions)
  ) {
    return { options: userStateOrOptions as QueryBankOptions };
  }
  return {
    userState: userStateOrOptions as BankUserState | undefined,
    options: options ?? {},
  };
}

export async function queryBank(
  filter: BankFilter,
  userState?: BankUserState | QueryBankOptions,
  options?: QueryBankOptions,
): Promise<{ total: number; items: BankQuestion[] }> {
  const { userState: state, options: opts } = splitQueryArgs(
    userState,
    options,
  );
  const all = await loadAllBankQuestions();
  const filtered = filterQuestions(all, filter, state);
  const offset = Math.max(0, opts.offset ?? 0);
  const items =
    opts.limit === undefined
      ? filtered.slice(offset)
      : filtered.slice(offset, offset + Math.max(0, opts.limit));
  return { total: filtered.length, items };
}

export async function countBank(
  filter: BankFilter,
  userState?: BankUserState,
): Promise<number> {
  const all = await loadAllBankQuestions();
  return filterQuestions(all, filter, userState).length;
}

export type BankFacets = ReturnType<typeof facetCounts>;

export async function facetsBank(
  filter: BankFilter,
  userState?: BankUserState,
): Promise<BankFacets> {
  const all = await loadAllBankQuestions();
  return facetCounts(all, filter, userState);
}

export type DrawBankOptions = Parameters<typeof drawQuestions>[3] & {
  userState?: BankUserState;
};

export async function drawBank(
  filter: BankFilter,
  n: number,
  options?: DrawBankOptions,
): Promise<BankQuestion[]> {
  const all = await loadAllBankQuestions();
  const { userState, ...drawOptions } = options ?? {};
  return drawQuestions(all, filter, n, { ...drawOptions, userState });
}

export async function getBankQuestion(
  id: string,
): Promise<BankQuestion | null> {
  const { activeVersion } = await readPointers();
  if (!activeVersion) return null;
  if (cachedQuestions?.version === activeVersion) {
    return cachedQuestions.items.find((q) => q.id === id) ?? null;
  }
  const stored = await db().questions.get([id, activeVersion]);
  if (!stored) return null;
  const { _v: _ignored, ...question } = stored;
  return question;
}

export async function getTombstone(id: string): Promise<BankTombstone | null> {
  const { activeVersion } = await readPointers();
  if (!activeVersion) return null;
  const stored = await db().tombstones.get([id, activeVersion]);
  if (!stored) return null;
  const { _v: _ignored, ...tombstone } = stored;
  return tombstone;
}

/* ------------------------------------------------------------------ */
/* Imagens (Blob no Dexie + object URL com cache)                      */
/* ------------------------------------------------------------------ */

const imageUrlCache = new Map<string, string>();

export async function imageObjectUrl(name: string): Promise<string | null> {
  const { activeVersion } = await readPointers();
  if (!activeVersion) return null;
  const cacheKey = `${activeVersion}:${name}`;
  const cached = imageUrlCache.get(cacheKey);
  if (cached) return cached;
  const stored =
    (await db().images.get([name, activeVersion])) ??
    (name.startsWith("imagens/")
      ? undefined
      : await db().images.get([`imagens/${name}`, activeVersion]));
  if (!stored) return null;
  const url = URL.createObjectURL(stored.blob);
  imageUrlCache.set(cacheKey, url);
  return url;
}

export function revokeBankImageUrls(): void {
  for (const url of imageUrlCache.values()) URL.revokeObjectURL(url);
  imageUrlCache.clear();
}

/* ------------------------------------------------------------------ */
/* Importação / atualização / rollback                                 */
/* ------------------------------------------------------------------ */

export interface ImportBankOptions {
  onProgress?: (stage: string) => void;
  onlyIfMissing?: boolean;
}

let importInFlight = false;

function appVersion(): string | undefined {
  return typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : undefined;
}

function manifestTotal(manifest: BankManifest): number | undefined {
  return typeof manifest.total === "number" ? manifest.total : undefined;
}

async function deleteVersionData(version: string): Promise<void> {
  const database = db();
  await database.transaction(
    "rw",
    database.questions,
    database.images,
    database.tombstones,
    database.meta,
    async () => {
      await database.questions.where("_v").equals(version).delete();
      await database.images.where("_v").equals(version).delete();
      await database.tombstones.where("_v").equals(version).delete();
      await database.meta.delete(`version:${version}`);
    },
  );
}

/** Apaga versões além de ativa+anterior (staging órfão de importação morta). */
async function cleanupOldVersions(
  activeVersion: string | undefined,
  previousVersion: string | undefined,
): Promise<void> {
  const database = db();
  const present = new Set<string>();
  for (const table of [
    database.questions,
    database.images,
    database.tombstones,
  ]) {
    const versions = await table.orderBy("_v").uniqueKeys();
    for (const v of versions) present.add(String(v));
  }
  for (const version of bankVersionsToDelete(
    present,
    activeVersion,
    previousVersion,
  )) {
    await deleteVersionData(version);
  }
}

function quotaMessage(): string {
  return (
    "Sem espaço suficiente no aparelho para importar o banco de questões. " +
    "Libere espaço (apague arquivos/apps ou limpe downloads) e tente de novo; " +
    "a versão atual do banco, se houver, continua intacta."
  );
}

/**
 * Importa um pacote de questões de um arquivo escolhido pelo usuário.
 * Valida hash/contagens (parseQuestionPackage), grava em staging lógico
 * (`_v` = nova versão), confere o gravado e só então troca o ponteiro.
 * Erros em português, prontos para a UI; a versão ativa nunca é tocada
 * antes da troca.
 */
export async function importBankPackageFile(
  file: File | Blob,
  options?: ImportBankOptions,
): Promise<BankStatus> {
  if (importInFlight) {
    throw new Error(
      "Já existe uma importação do banco de questões em andamento.",
    );
  }
  importInFlight = true;
  try {
    const install = () => installBankPackage(file, options);
    const locks = globalThis.navigator?.locks;
    // Duas janelas do mesmo app podem iniciar com a base vazia.
    return locks
      ? await locks.request(QUESTION_BANK_DB_NAME, install)
      : await install();
  } finally {
    importInFlight = false;
  }
}

async function installBankPackage(
  file: File | Blob,
  options?: ImportBankOptions,
): Promise<BankStatus> {
  if (options?.onlyIfMissing) {
    const status = await readBankStatus();
    if (status.installed) return status;
  }

  const progress = (stage: string) => options?.onProgress?.(stage);
  let stagingVersion: string | null = null;
  try {
    progress("Lendo o pacote…");
    const data = await file.arrayBuffer();

    progress("Validando o pacote (hash e contagens)…");
    const parsed = await parseQuestionPackage(data);
    const { manifest, questions, images, tombstones } = parsed;
    const newVersion = manifest.packageVersion;
    if (!newVersion) {
      throw new Error(
        "Pacote inválido: o manifesto não traz a versão do banco.",
      );
    }

    if (manifest.schemaVersion > BANK_SUPPORTED_SCHEMA_VERSION) {
      throw new Error(
        `Este pacote do banco de questões usa um formato mais novo (schema ${manifest.schemaVersion}) ` +
          "do que este SOE sabe ler. Atualize o app e importe de novo; " +
          "a versão atual do banco continua intacta.",
      );
    }

    const currentApp = appVersion();
    if (!satisfiesMinAppVersion(currentApp, manifest.minAppVersion)) {
      throw new Error(
        `Este pacote do banco de questões exige o SOE ${manifest.minAppVersion} ou mais novo ` +
          `(você está na ${currentApp}). Atualize o app e importe de novo; ` +
          "a versão atual do banco continua intacta.",
      );
    }

    const declaredTotal = manifestTotal(manifest);
    if (declaredTotal !== undefined && declaredTotal !== questions.length) {
      throw new Error(
        `Pacote inconsistente: o manifesto declara ${declaredTotal} questões, ` +
          `mas o pacote traz ${questions.length}. Importação cancelada.`,
      );
    }

    const { activeVersion, previousVersion } = await readPointers();
    if (newVersion === activeVersion) {
      throw new Error(
        `A versão ${newVersion} do banco de questões já está instalada e ativa.`,
      );
    }

    // Pré-checagem grosseira de espaço: no pico coexistem pacote em memória,
    // staging gravado e a versão anterior (rollback). A estimativa do
    // navegador é aproximada, então só recusa quando falta espaço de forma
    // clara (< 2× o tamanho do arquivo); o erro de cota na gravação é a
    // trava de verdade, tratada abaixo.
    const estimate = await bankStorageEstimate();
    if (
      estimate?.available !== undefined &&
      estimate.available < file.size * 2
    ) {
      throw new Error(quotaMessage());
    }

    // Staging órfão de uma importação interrompida sai antes de gravar.
    await cleanupOldVersions(activeVersion, previousVersion);
    if (newVersion === previousVersion) {
      // Reimportar a versão anterior: o staging sobrescreve a cópia de
      // rollback. A ativa segue intacta mesmo se algo falhar no meio.
      await deleteVersionData(newVersion);
    }

    stagingVersion = newVersion;
    const database = db();

    progress(`Gravando ${questions.length} questões…`);
    for (const chunk of chunkArray(questions, BULK_CHUNK)) {
      await database.questions.bulkPut(
        chunk.map((q) => ({ ...q, _v: newVersion })),
      );
    }

    progress(`Gravando ${images.size} imagens…`);
    const imageRecords: StoredImage[] = [...images.entries()].map(
      ([name, blob]) => ({ name, _v: newVersion, blob }),
    );
    for (const chunk of chunkArray(imageRecords, BULK_CHUNK)) {
      await database.images.bulkPut(chunk);
    }

    if (tombstones.length > 0) {
      progress("Gravando registros de questões removidas…");
      for (const chunk of chunkArray(tombstones, BULK_CHUNK)) {
        await database.tombstones.bulkPut(
          chunk.map((t) => ({ ...t, _v: newVersion })),
        );
      }
    }

    progress("Conferindo o que foi gravado…");
    const [storedQuestions, storedImages, storedTombstones] = await Promise.all(
      [
        database.questions.where("_v").equals(newVersion).count(),
        database.images.where("_v").equals(newVersion).count(),
        database.tombstones.where("_v").equals(newVersion).count(),
      ],
    );
    if (
      storedQuestions !== questions.length ||
      storedImages !== images.size ||
      storedTombstones !== tombstones.length
    ) {
      throw new Error(
        "A gravação do banco de questões ficou incompleta " +
          `(${storedQuestions}/${questions.length} questões, ` +
          `${storedImages}/${images.size} imagens). ` +
          "Importação cancelada; a versão atual continua intacta.",
      );
    }

    const versionMeta: VersionMeta = {
      manifest,
      importedAt: new Date().toISOString(),
      total: questions.length,
    };
    await database.meta.put({
      key: `version:${newVersion}`,
      value: versionMeta,
    });

    // Ponteiro por último: até aqui, quem lê continua vendo a versão antiga.
    progress("Ativando a nova versão…");
    await database.transaction("rw", database.meta, async () => {
      if (activeVersion) {
        await database.meta.put({
          key: "previousVersion",
          value: activeVersion,
        });
      } else {
        await database.meta.delete("previousVersion");
      }
      await database.meta.put({ key: "activeVersion", value: newVersion });
    });
    stagingVersion = null; // ativada: não é mais staging para limpar

    invalidateQuestionCache();
    revokeBankImageUrls();

    // Base nova ativa: protege o Dexie de evicção e regrava o meta em
    // settings já, para o ciclo proativo enxergar a versão nova sem
    // esperar o aluno abrir o Mentor (best-effort, não trava a importação).
    await requestBankStoragePersistence();
    await refreshBankMetaInSettings();

    progress("Limpando versões antigas…");
    await cleanupOldVersions(newVersion, activeVersion);

    return readBankStatus();
  } catch (err) {
    // Falha no meio: apaga o staging, ativa intacta.
    if (stagingVersion) {
      try {
        await deleteVersionData(stagingVersion);
      } catch {
        // Limpeza best-effort; a próxima importação remove o órfão.
      }
    }
    if (isQuotaError(err)) throw new Error(quotaMessage());
    throw err;
  }
}

/**
 * Lê o pacote incluído na instalação ou baixa de uma URL escolhida pelo
 * usuário. Ambos passam pelo mesmo importador e pelas mesmas validações.
 */
export async function importBankPackageFromUrl(
  url: string,
  options?: ImportBankOptions,
): Promise<BankStatus> {
  options?.onProgress?.("Baixando o pacote do banco de questões…");
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(
      "Não consegui baixar o pacote do banco de questões. Confira a conexão e o endereço configurado.",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Não consegui baixar o pacote do banco de questões (HTTP ${response.status}). ` +
        "Confira o endereço configurado.",
    );
  }
  const blob = await response.blob();
  return importBankPackageFile(blob, options);
}

/**
 * Consulta o manifesto remoto da fonte configurada e diz se há versão nova.
 * Não baixa nem importa nada — a confirmação (tamanho/changelog) é da UI.
 */
export async function checkBankUpdate(
  manifestUrl: string,
): Promise<BankUpdateCheck> {
  let response: Response;
  try {
    response = await fetch(manifestUrl);
  } catch {
    throw new Error(
      "Não consegui consultar a fonte de atualização do banco de questões. Confira a conexão e o endereço configurado.",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Não consegui consultar a fonte de atualização do banco de questões (HTTP ${response.status}).`,
    );
  }
  let manifest: BankManifest;
  try {
    manifest = (await response.json()) as BankManifest;
  } catch {
    throw new Error(
      "A fonte de atualização respondeu algo que não é um manifesto do banco de questões.",
    );
  }
  const validation = validateManifest(manifest);
  if (!validation.ok) {
    throw new Error(
      `O manifesto da fonte de atualização é inválido (${validation.error}); nada foi alterado.`,
    );
  }
  manifest = validation.manifest;
  const { activeVersion } = await readPointers();
  return {
    available: isBankUpdateAvailable(activeVersion, manifest.packageVersion),
    manifest,
    currentVersion: activeVersion,
  };
}

/** Volta para a versão anterior mantida (troca os ponteiros). */
export async function rollbackBank(): Promise<BankStatus> {
  const { activeVersion, previousVersion } = await readPointers();
  if (!previousVersion) {
    throw new Error("Não há versão anterior do banco de questões para voltar.");
  }
  const previousMeta = await readMeta<VersionMeta>(
    `version:${previousVersion}`,
  );
  if (!previousMeta) {
    throw new Error(
      `A versão anterior (${previousVersion}) não está mais gravada neste aparelho.`,
    );
  }
  const database = db();
  await database.transaction("rw", database.meta, async () => {
    if (activeVersion) {
      await database.meta.put({ key: "previousVersion", value: activeVersion });
    } else {
      await database.meta.delete("previousVersion");
    }
    await database.meta.put({ key: "activeVersion", value: previousVersion });
  });
  invalidateQuestionCache();
  revokeBankImageUrls();
  // Meta em settings acompanha o rollback: sem isso o ciclo proativo
  // seguiria afirmando a versão da qual o aluno acabou de voltar.
  await refreshBankMetaInSettings();
  return getBankStatus();
}
