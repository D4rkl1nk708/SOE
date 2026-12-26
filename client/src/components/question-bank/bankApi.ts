import { isCorrectAnswer } from "@shared/questionBank";
import { bankKey } from "@/lib/bankOwner";
import { nanoid } from "nanoid";
/**
 * Ponte da UI (frente F) com o banco de questões das outras frentes.
 *
 * Contratos consumidos (não definidos aqui):
 * - shared/questionBank.ts ......... BankQuestion/BankFilter/bankQuestionLabel
 * - client/src/lib/questionBankStore.ts
 *     getBankStatus, importBankPackageFile(file,{onProgress}),
 *     importBankPackageFromUrl(url,{onProgress}), checkBankUpdate(manifestUrl),
 *     queryBank(filter,userState,{limit,offset}) -> {total,items},
 *     facetsBank(filter,userState), drawBank(filter,n,opts),
 *     getBankQuestion(id), imageObjectUrl(name), rollbackBank()
 *
 * O import é dinâmico e tolerante a ausência: enquanto o store não pousa
 * (frentes paralelas) a aba mostra o estado "sem base" em vez de quebrar o
 * app inteiro; quando o módulo existe, o caminho real é usado. Os retornos
 * são normalizados porque os nomes exatos de alguns campos ainda estavam
 * sendo fechados entre as frentes — normalizar aqui concentra essa
 * tolerância num lugar só, sem espalhar `any` pela UI.
 */

export type BankQuestion = {
  id: string;
  banca: string;
  ano: number;
  orgao?: string;
  cargo?: string;
  concurso?: string;
  numeroNaProva?: number | null;
  disciplina: string;
  assunto?: string;
  formato: string; // "certo_errado" | "multipla_escolha" (tolerante)
  enunciado: string;
  textoApoio?: string | null;
  alternativas: { letra: string; texto: string }[];
  gabarito: string;
  imagem?: string | null;
  atualidade?: string; // "ok" | "revisar"
  hashTexto?: string;
  fonteProvaUrl?: string | null;
  fonteGabaritoUrl?: string | null;
};

export type BankStatus = {
  installed: boolean;
  version?: string;
  total?: number;
  importedAt?: string;
  ageDays?: number | null;
  hasRollback: boolean;
  previousVersion?: string;
  /**
   * `false` = navegador recusou armazenamento persistente: a base pode
   * ser evictada sob pressão de espaço. `undefined` = desconhecido.
   */
  storagePersisted?: boolean;
  bundledInstallError?: string;
  raw?: any;
};

export type FacetValue = { value: string; count: number };
export type BankFacets = Record<string, FacetValue[]>;

export type BankFilterState = {
  disciplinas: string[];
  assuntos: string[];
  assuntosPorDisciplina?: Record<string, string[]>;
  bancas: string[];
  anoMin: number | null;
  anoMax: number | null;
  formatos: string[]; // "certo_errado" | "multipla_escolha"
  somenteAtualizadas: boolean;
  status: "todas" | "nao_respondidas" | "respondidas" | "erradas" | "favoritas";
  orgao: string;
  cargo: string;
  concurso: string;
  comImagem: boolean;
  comApoio: boolean;
  busca: string;
  /** Snapshot de ids (caderno próprio): só essas questões, sem prefixo. */
  onlyIds?: string[];
};

export const emptyFilter = (): BankFilterState => ({
  disciplinas: [],
  assuntos: [],
  assuntosPorDisciplina: {},
  bancas: [],
  anoMin: null,
  anoMax: null,
  formatos: [],
  somenteAtualizadas: true,
  status: "todas",
  orgao: "",
  cargo: "",
  concurso: "",
  comImagem: false,
  comApoio: false,
  busca: "",
});

export type BankUserState = {
  answeredIds: string[];
  wrongIds: string[];
  favoriteIds: string[];
  /** Assinaturas respondidas em qualquer fonte ("só inéditas"). */
  answeredSignatures?: string[];
};

/**
 * Monta o BankFilter do contrato a partir do estado da UI. Inclui chaves
 * sinônimas (singular/plural) porque o nome final de alguns campos estava
 * em fechamento entre as frentes; implementações típicas ignoram chaves
 * extras, e a que casar com o contrato é a que vale.
 */
export function toBankFilter(f: BankFilterState): Record<string, any> {
  const atualidade = f.somenteAtualizadas ? ["ok"] : undefined;
  return {
    disciplinas: f.disciplinas.length ? f.disciplinas : undefined,
    disciplina: f.disciplinas.length ? f.disciplinas : undefined,
    assuntosPorDisciplina: f.assuntosPorDisciplina,
    assuntos: f.assuntos.length ? f.assuntos : undefined,
    assunto: f.assuntos.length ? f.assuntos : undefined,
    bancas: f.bancas.length ? f.bancas : undefined,
    banca: f.bancas.length ? f.bancas : undefined,
    anoMin: f.anoMin ?? undefined,
    anoMax: f.anoMax ?? undefined,
    anos:
      f.anoMin != null || f.anoMax != null
        ? { min: f.anoMin ?? undefined, max: f.anoMax ?? undefined }
        : undefined,
    formatos: f.formatos.length ? f.formatos : undefined,
    formato: f.formatos.length ? f.formatos : undefined,
    atualidade,
    somenteAtualizadas: f.somenteAtualizadas,
    status: f.status,
    orgao: f.orgao.trim() || undefined,
    cargo: f.cargo.trim() || undefined,
    concurso: f.concurso.trim() || undefined,
    comImagem: f.comImagem || undefined,
    temImagem: f.comImagem || undefined,
    comApoio: f.comApoio || undefined,
    temTextoApoio: f.comApoio || undefined,
    busca: f.busca.trim() || undefined,
    texto: f.busca.trim() || undefined,
    query: f.busca.trim() || undefined,
    onlyIds: f.onlyIds?.length
      ? f.onlyIds.map((id) => id.replace(/^base:/, ""))
      : undefined,
  };
}

let storePromise: Promise<any | null> | null = null;
let labelFn: ((q: BankQuestion) => string) | null = null;

export function loadBankStore(): Promise<any | null> {
  if (!storePromise) {
    storePromise = (async () => {
      try {
        // @ts-ignore - módulo da frente do store; pode ainda não existir.
        const mod = await import("@/lib/questionBankStore");
        return mod;
      } catch {
        return null;
      }
    })();
    // Rótulo oficial, se a frente shared expuser bankQuestionLabel.
    (async () => {
      try {
        // @ts-ignore - módulo da frente shared; pode ainda não existir.
        const shared = await import("@shared/questionBank");
        if (typeof shared?.bankQuestionLabel === "function") {
          labelFn = shared.bankQuestionLabel;
        }
      } catch {
        /* rótulo local abaixo cobre */
      }
    })();
  }
  return storePromise;
}

/** "Base SOE · BANCA ANO" (rótulo oficial do shared quando existir). */
export function bankLabel(q: Pick<BankQuestion, "banca" | "ano">): string {
  if (labelFn) {
    try {
      const label = labelFn(q as BankQuestion);
      if (label) return label;
    } catch {
      /* cai no rótulo local */
    }
  }
  return `Base SOE · ${q.banca || "—"} ${q.ano || ""}`.trim();
}

function pickFn(store: any, names: string[]): ((...a: any[]) => any) | null {
  for (const name of names) {
    if (store && typeof store[name] === "function") return store[name];
  }
  return null;
}

export async function bankStatus(options?: {
  retryBundledInstall?: boolean;
}): Promise<BankStatus> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["getBankStatus", "bankStatus", "getStatus"]);
  if (!fn) return { installed: false, hasRollback: false };
  const raw = await fn(options);
  if (!raw) return { installed: false, hasRollback: false };
  const total = raw.total ?? raw.count ?? raw.totalQuestoes ?? raw.questions;
  const importedAt =
    raw.importedAt ?? raw.installedAt ?? raw.importadoEm ?? raw.updatedAt;
  let ageDays: number | null =
    typeof raw.ageDays === "number" ? raw.ageDays : null;
  if (ageDays == null && importedAt) {
    const t = new Date(importedAt).getTime();
    if (!Number.isNaN(t))
      ageDays = Math.max(0, Math.floor((Date.now() - t) / 86400000));
  }
  return {
    installed: Boolean(
      raw.installed ??
      raw.ativo ??
      raw.version ??
      raw.versao ??
      (total != null && total > 0),
    ),
    version: raw.version ?? raw.versao ?? raw.bankVersion,
    total: typeof total === "number" ? total : undefined,
    importedAt,
    ageDays,
    hasRollback: Boolean(
      raw.hasRollback ??
      raw.rollbackDisponivel ??
      raw.previousVersion ??
      raw.versaoAnterior,
    ),
    previousVersion: raw.previousVersion ?? raw.versaoAnterior,
    storagePersisted:
      typeof raw.storagePersisted === "boolean"
        ? raw.storagePersisted
        : undefined,
    bundledInstallError: raw.bundledInstallError,
    raw,
  };
}

type BankProgressCallback = (pct: number | null, label?: string) => void;

/** Adapta o onProgress do store (stage: string) para (pct, label) da UI. */
function adaptBankProgress(onProgress?: BankProgressCallback) {
  return (p: any) => {
    if (!onProgress) return;
    // Contrato real do store: onProgress(stage: string).
    if (typeof p === "string") onProgress(null, p);
    else if (typeof p === "number") onProgress(p <= 1 ? p * 100 : p);
    else if (p && typeof p === "object") {
      const pct =
        p.percent ?? p.pct ?? (p.total ? (p.done / p.total) * 100 : undefined);
      if (typeof pct === "number")
        onProgress(pct, p.label ?? p.etapa ?? p.phase);
    }
  };
}

export async function importBankFile(
  file: File,
  onProgress?: BankProgressCallback,
): Promise<any> {
  const store = await loadBankStore();
  const fn = pickFn(store, [
    "importBankPackageFile",
    "importPackageFile",
    "importBankFile",
  ]);
  if (!fn)
    throw new Error(
      "Importação da base ainda não está disponível neste build.",
    );
  return fn(file, { onProgress: adaptBankProgress(onProgress) });
}

/**
 * Importa por URL repassando o progresso ao caller: as etapas do store
 * ("Baixando o pacote…", "Gravando N questões…", "Ativando…") chegam à
 * UI em vez de a importação parecer travada até terminar.
 */
export async function importBankUrl(
  url: string,
  onProgress?: BankProgressCallback,
): Promise<any> {
  const store = await loadBankStore();
  const fn = pickFn(store, [
    "importBankPackageFromUrl",
    "importPackageFromUrl",
    "importBankFromUrl",
  ]);
  if (!fn)
    throw new Error(
      "Importação por URL ainda não está disponível neste build.",
    );
  return fn(url, { onProgress: adaptBankProgress(onProgress) });
}

export type BankUpdateInfo = {
  available: boolean;
  version?: string;
  /**
   * Soma de manifest.parts[].size. ATENÇÃO: é o tamanho DESCOMPRIMIDO das
   * partes (parseQuestionPackage confere content.length === part.size após
   * descomprimir), não o tamanho do download do .zip. A UI rotula como
   * "tamanho do pacote (descomprimido)" e só fala em download quando o
   * content-length do pacote é conhecido (fetchDownloadSize).
   */
  packageSizeBytes?: number;
  changelog?: string;
  packageUrl?: string;
  raw?: any;
};

export async function checkBankUpdate(
  manifestUrl: string,
): Promise<BankUpdateInfo> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["checkBankUpdate", "checkUpdate"]);
  if (!fn)
    throw new Error(
      "Verificação de atualização ainda não está disponível neste build.",
    );
  const raw = await fn(manifestUrl);
  if (!raw) return { available: false };
  const manifest = raw.manifest ?? raw;
  const partsSize = Array.isArray(manifest?.parts)
    ? manifest.parts.reduce(
        (sum: number, part: any) => sum + (Number(part?.size) || 0),
        0,
      )
    : undefined;
  return {
    available: Boolean(
      raw.available ?? raw.hasUpdate ?? raw.atualizacaoDisponivel,
    ),
    version: manifest?.packageVersion ?? manifest?.version ?? manifest?.versao,
    packageSizeBytes:
      manifest?.sizeBytes ??
      manifest?.tamanhoBytes ??
      manifest?.size ??
      manifest?.bytes ??
      (partsSize || undefined),
    changelog: Array.isArray(manifest?.changelog)
      ? manifest.changelog.join("\n")
      : manifest?.changelog,
    packageUrl:
      raw.packageUrl ??
      manifest?.packageUrl ??
      manifest?.url ??
      manifest?.pacoteUrl,
    raw,
  };
}

export async function rollbackBank(): Promise<any> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["rollbackBank", "rollback"]);
  if (!fn) throw new Error("Rollback ainda não está disponível neste build.");
  return fn();
}

function normalizeQuestion(raw: any): BankQuestion {
  return {
    id: String(raw.id ?? raw.qid ?? ""),
    banca: raw.banca ?? "",
    ano: Number(raw.ano ?? raw.year ?? 0),
    orgao: raw.orgao,
    cargo: raw.cargo,
    concurso: raw.concurso,
    numeroNaProva: raw.numeroNaProva ?? raw.numero_na_prova ?? null,
    disciplina: raw.disciplina ?? "",
    assunto: raw.assunto,
    formato: raw.formato ?? "",
    enunciado: raw.enunciado ?? raw.statement ?? "",
    textoApoio: raw.textoApoio ?? raw.texto_apoio ?? null,
    alternativas: (raw.alternativas ?? []).map((a: any) => ({
      letra: String(a.letra ?? a.letter ?? ""),
      texto: String(a.texto ?? a.text ?? ""),
    })),
    gabarito: String(raw.gabarito ?? raw.correctAnswer ?? ""),
    imagem: raw.imagem ?? raw.image ?? null,
    atualidade: raw.atualidade,
    hashTexto: raw.hashTexto ?? raw.hash_texto,
    fonteProvaUrl: raw.fonteProvaUrl ?? raw.fonte_prova_url ?? null,
    fonteGabaritoUrl: raw.fonteGabaritoUrl ?? raw.fonte_gabarito_url ?? null,
  };
}

export async function queryBank(
  filter: BankFilterState,
  userState: BankUserState,
  page: { limit: number; offset: number },
): Promise<{ total: number; items: BankQuestion[] }> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["queryBank", "queryQuestions"]);
  if (!fn) return { total: 0, items: [] };
  const raw = await fn(toBankFilter(filter), userState, page);
  const items = (raw?.items ?? raw?.questions ?? raw ?? []) as any[];
  return {
    total: Number(raw?.total ?? items.length),
    items: items.map(normalizeQuestion),
  };
}

function normalizeFacetList(raw: any): FacetValue[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item: any) => {
        if (typeof item === "string") return { value: item, count: 0 };
        return {
          value: String(
            item.value ??
              item.nome ??
              item.label ??
              item.key ??
              item.name ??
              "",
          ),
          count: Number(
            item.count ?? item.total ?? item.n ?? item.quantidade ?? 0,
          ),
        };
      })
      .filter((f) => f.value !== "");
  }
  if (typeof raw === "object") {
    return Object.entries(raw).map(([value, count]) => ({
      value,
      count: Number(count as any) || 0,
    }));
  }
  return [];
}

export async function facetsBank(
  filter: BankFilterState,
  userState: BankUserState,
): Promise<BankFacets> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["facetsBank", "bankFacets", "facetCounts"]);
  if (!fn) return {};
  const raw = await fn(toBankFilter(filter), userState);
  const out: BankFacets = {};
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      if (key === "assuntosPorDisciplina" && value) {
        for (const [name, counts] of Object.entries(value))
          out["temas:" + name] = normalizeFacetList(counts).sort((a, b) =>
            a.value.localeCompare(b.value, "pt-BR"),
          );
      } else out[key] = normalizeFacetList(value);
    }
  }
  return out;
}

/** Faceta por nome tolerante (singular/plural/variações). */
export function facet(facets: BankFacets, names: string[]): FacetValue[] {
  for (const name of names) {
    if (facets[name]?.length) return facets[name];
  }
  return [];
}

export async function drawBank(
  filter: BankFilterState | Record<string, any>,
  n: number,
  opts?: Record<string, any>,
): Promise<BankQuestion[]> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["drawBank", "drawQuestions"]);
  if (!fn) return [];
  const bankFilter =
    filter && "disciplinas" in filter
      ? toBankFilter(filter as BankFilterState)
      : filter;
  const raw = await fn(bankFilter, n, opts ?? {});
  const items = (raw?.items ?? raw?.questions ?? raw ?? []) as any[];
  return items.map(normalizeQuestion);
}

export async function getBankQuestion(
  id: string,
): Promise<BankQuestion | null> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["getBankQuestion", "getQuestion"]);
  if (!fn) return null;
  const raw = await fn(id);
  return raw ? normalizeQuestion(raw) : null;
}

export async function bankImageUrl(name: string): Promise<string | null> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["imageObjectUrl", "bankImageUrl", "getImageUrl"]);
  if (!fn) return null;
  try {
    const url = await fn(name);
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Tamanho real do download (content-length via HEAD), quando o servidor o
 * expõe. Null = desconhecido; a UI então mostra só o tamanho descomprimido
 * do pacote, rotulado como tal — nunca como download.
 */
export async function fetchDownloadSize(url: string): Promise<number | null> {
  if (!url.trim()) return null;
  try {
    const response = await fetch(url, { method: "HEAD" });
    if (!response.ok) return null;
    const length = Number(response.headers.get("content-length"));
    return Number.isFinite(length) && length > 0 ? length : null;
  } catch {
    return null;
  }
}

/**
 * Todas as questões da versão ativa (cache do store). Usado pelo recorte de
 * prova (sem truncar: agrupa por concurso exato sobre a base inteira) e
 * pelos datalists de órgão/cargo/concurso.
 */
export async function loadAllBankQuestions(): Promise<BankQuestion[]> {
  const store = await loadBankStore();
  const fn = pickFn(store, ["loadAllBankQuestions"]);
  if (!fn) return [];
  const raw = await fn();
  return (Array.isArray(raw) ? raw : []).map(normalizeQuestion);
}

/** Valores distintos com contagem, mais frequentes primeiro (top `limit`). */
export function distinctFacetValues(
  questions: BankQuestion[],
  key: "orgao" | "cargo" | "concurso",
  limit = 200,
): FacetValue[] {
  const counts = new Map<string, number>();
  for (const q of questions) {
    const value = (q[key] ?? "").trim();
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, limit);
}

export function bankAnswerSnapshot(q: BankQuestion) {
  const binary = isCertoErrado(q);
  return {
    statement: q.enunciado,
    year: q.ano ?? undefined,
    contest: q.concurso ?? undefined,
    supportText: q.textoApoio ?? undefined,
    imageName: q.imagem ?? undefined,
    alternatives: binary
      ? [
          { letter: "C", text: "Certo" },
          { letter: "E", text: "Errado" },
        ]
      : q.alternativas.map((a) => ({ letter: a.letra, text: a.texto })),
    correctAnswer: binary ? (isCorrectAnswer(q, "C") ? "C" : "E") : q.gabarito,
  };
}

export function isCertoErrado(q: BankQuestion): boolean {
  const f = (q.formato || "").toLowerCase();
  if (f.includes("certo") || f === "ce" || f.includes("c/e")) return true;
  if (f.includes("multipla") || f.includes("múltipla") || f === "me")
    return false;
  const g = (q.gabarito || "").trim().toLowerCase();
  return (
    (g === "certo" || g === "errado" || g === "c" || g === "e") &&
    q.alternativas.length <= 2
  );
}

/* ------------------------------------------------------------------ */
/* Registro local das tentativas da base.                              */
/* Status/histórico/estatísticas = study.listBaseAttempts (servidor)   */
/* FUNDIDO com a fila pendente local (sem tópico/falha de registro):   */
/* pendente ainda não chegou ao servidor e não pode sumir da aba só    */
/* porque a consulta respondeu (I4). O log local inteiro NÃO entra na  */
/* fusão — ele contém também o que já sincronizou e duplicaria tudo;   */
/* ele é o fallback quando a consulta falha (offline/build antigo) e   */
/* a fonte do timestamp de pendentes legados (sem `_at`).              */
/* ------------------------------------------------------------------ */

export type LocalBaseAttempt = {
  attemptId?: string;
  assunto?: string;
  formato?: string;
  seconds?: number;
  questionId: string; // id da base, sem prefixo
  disciplina: string;
  banca: string;
  correct: boolean;
  chosenAnswer: string;
  at: string;
  /** Hash do gabarito na hora da resposta (selo de correção posterior). */
  gabaritoHash?: string;
};

const LOCAL_LOG_KEY = "soe-base-attempts-log-v1";
const PENDING_KEY = "soe-base-attempts-pending-v1";

export function readLocalAttempts(userId = 1): LocalBaseAttempt[] {
  try {
    const raw = localStorage.getItem(bankKey(LOCAL_LOG_KEY, userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendLocalAttempt(attempt: LocalBaseAttempt, userId = 1) {
  try {
    const log = readLocalAttempts(userId);
    if (
      attempt.attemptId &&
      log.some((entry) => entry.attemptId === attempt.attemptId)
    )
      return;
    log.push(attempt);
    localStorage.setItem(
      bankKey(LOCAL_LOG_KEY, userId),
      JSON.stringify(log.slice(-5000)),
    );
  } catch {
    /* armazenamento cheio/indisponível: o tRPC continua sendo a verdade */
  }
}

export const newBankAttemptId = () => `base-${nanoid()}`;

export const BANK_QUEUE_CHANGED = "soe-bank-save-status";
export const BANK_LAST_SAVED = "soe-bank-last-confirmation";

export function markBankSaved(userId: number) {
  try { localStorage.setItem(bankKey(BANK_LAST_SAVED, userId), new Date().toISOString()); } catch {}
  window.dispatchEvent(new Event(BANK_QUEUE_CHANGED));
}

export function queuePendingAttempt(payload: Record<string, any>, userId = 1) {
  const pending = readPendingAttempts(userId);
  if (!pending.some((item) => item.attemptId === payload.attemptId)) {
    localStorage.setItem(
      bankKey(PENDING_KEY, userId),
      JSON.stringify([...pending, payload]),
    );
    window.dispatchEvent(new Event(BANK_QUEUE_CHANGED));
  }
}

export function readPendingAttempts(userId = 1): Record<string, any>[] {
  try {
    const raw = localStorage.getItem(bankKey(PENDING_KEY, userId));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    if (parsed.every((item) => item.attemptId)) return parsed;
    const migrated = parsed.map((item) => ({
      ...item,
      attemptId: item.attemptId ?? newBankAttemptId(),
      answeredAt: item.answeredAt ?? item._at,
    }));
    localStorage.setItem(
      bankKey(PENDING_KEY, userId),
      JSON.stringify(migrated),
    );
    return migrated;
  } catch {
    return [];
  }
}

export function acknowledgePendingAttempt(attemptId: string, userId = 1) {
  const remaining = readPendingAttempts(userId).filter(
    (item) => item.attemptId !== attemptId,
  );
  localStorage.setItem(bankKey(PENDING_KEY, userId), JSON.stringify(remaining));
  markBankSaved(userId);
}

/**
 * Janela de dedup pendente×servidor: o `createdAt` do servidor nasce
 * segundos depois do `at` local no registro direto (relógio do aparelho
 * pode divergir minutos). Fora da janela, mesma questão+resposta é
 * repetição legítima em outro momento e conta de novo.
 */
export const PENDING_DEDUP_WINDOW_MS = 15 * 60_000;

function normalizeChosen(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/**
 * Fila pendente (payloads de recordAttempt) como tentativas exibíveis.
 * Timestamp: `_at` gravado ao enfileirar; pendente legado sem `_at`
 * recupera o `at` do log local casando questão+resposta+acerto em ordem
 * (consumindo cada linha do log uma vez); sem casamento, `at` fica ""
 * (data desconhecida — a UI declara, não inventa).
 */
export function pendingAttemptsAsLocal(
  pending: Record<string, any>[],
  localLog: LocalBaseAttempt[] = [],
): LocalBaseAttempt[] {
  const usedLog = new Set<number>();
  const out: LocalBaseAttempt[] = [];
  for (const payload of pending) {
    if (payload?.source === "simulado") continue;
    const questionId = String(payload?.questionId ?? "").replace(/^base:/, "");
    if (!questionId) continue;
    const chosenAnswer = String(payload?.chosenAnswer ?? "");
    const correct = Boolean(payload?.correct);
    let at = String(payload?.answeredAt ?? payload?._at ?? "");
    let disciplina = String(
      payload?.bankDisciplina ?? payload?._disciplina ?? "",
    );
    if (!at) {
      const idx = localLog.findIndex(
        (entry, i) =>
          !usedLog.has(i) &&
          entry.questionId === questionId &&
          normalizeChosen(entry.chosenAnswer) ===
            normalizeChosen(chosenAnswer) &&
          entry.correct === correct,
      );
      if (idx >= 0) {
        usedLog.add(idx);
        at = localLog[idx].at;
        if (!disciplina) disciplina = localLog[idx].disciplina;
      }
    }
    out.push({
      questionId,
      attemptId: payload.attemptId,
      assunto: payload.bankAssunto ?? payload._assunto,
      formato: payload.bankFormato,
      seconds: payload.seconds,
      disciplina,
      banca: String(payload?.banca ?? ""),
      correct,
      chosenAnswer,
      at,
      gabaritoHash: payload?.bankRef?.gabaritoHash || undefined,
    });
  }
  return out;
}

/**
 * Servidor + pendentes locais sem duplicar: pendente que já chegou ao
 * servidor (mesma questão+resposta+acerto com timestamp dentro da
 * janela — ex.: reenvio gravou mas a fila não limpou) é descartado;
 * repetição legítima fora da janela entra. Pendente sem timestamp
 * conhecido casa com qualquer registro igual do servidor (não dá para
 * distinguir de duplicata; evitar contagem dobrada tem prioridade).
 * Cada registro do servidor absorve no máximo um pendente.
 */
export function mergeBaseAttempts(
  serverAttempts: LocalBaseAttempt[],
  pendingLocal: LocalBaseAttempt[],
): LocalBaseAttempt[] {
  const absorbed = new Set<number>();
  const kept: LocalBaseAttempt[] = [];
  const seenPending = new Set<string>();
  for (const pending of pendingLocal) {
    const pendingKey =
      pending.attemptId ??
      `${pending.questionId}|${normalizeChosen(pending.chosenAnswer)}|${pending.correct}|${pending.at}`;
    if (seenPending.has(pendingKey)) continue;
    seenPending.add(pendingKey);
    const pendingTime = Date.parse(pending.at);
    const duplicateIdx = serverAttempts.findIndex((server, i) => {
      if (absorbed.has(i)) return false;
      if (pending.attemptId) return pending.attemptId === server.attemptId;
      if (server.questionId !== pending.questionId) return false;
      if (
        normalizeChosen(server.chosenAnswer) !==
        normalizeChosen(pending.chosenAnswer)
      )
        return false;
      if (server.correct !== pending.correct) return false;
      const serverTime = Date.parse(server.at);
      if (Number.isNaN(pendingTime) || Number.isNaN(serverTime)) return true;
      return Math.abs(serverTime - pendingTime) <= PENDING_DEDUP_WINDOW_MS;
    });
    if (duplicateIdx >= 0) {
      absorbed.add(duplicateIdx);
      continue;
    }
    kept.push(pending);
  }
  return [...serverAttempts, ...kept].sort((a, b) =>
    (a.at || "9999").localeCompare(b.at || "9999"),
  );
}

/* ------------------------------------------------------------------ */
/* Fila local de revisão SM-2: falha de upsertQuestionReview não é     */
/* engolida — entra aqui e é reenviada na abertura da aba e na         */
/* próxima resposta, em ordem (SM-2 é sequencial por questão).         */
/* ------------------------------------------------------------------ */

export type PendingQuestionReview = {
  attemptId?: string;
  questionId: string; // com prefixo base:, como a procedure espera
  correct: boolean;
  quality: number;
  bankRef?: {
    bankVersion: string;
    contentHash: string;
    gabaritoHash?: string;
  };
  queuedAt: string;
};

const PENDING_REVIEW_KEY = "soe-base-review-pending-v1";

export function readPendingReviews(userId = 1): PendingQuestionReview[] {
  try {
    const raw = localStorage.getItem(bankKey(PENDING_REVIEW_KEY, userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item.questionId === "string")
      : [];
  } catch {
    return [];
  }
}

export function writePendingReviews(list: PendingQuestionReview[], userId = 1) {
  try {
    if (!list.length)
      localStorage.removeItem(bankKey(PENDING_REVIEW_KEY, userId));
    else
      localStorage.setItem(
        bankKey(PENDING_REVIEW_KEY, userId),
        JSON.stringify(list.slice(-500)),
      );
    window.dispatchEvent(new Event(BANK_QUEUE_CHANGED));
  } catch {
    /* armazenamento indisponível: quem chamou já avisou o usuário */
  }
}

export function queuePendingReview(review: PendingQuestionReview, userId = 1) {
  const queue = readPendingReviews(userId);
  if (
    review.attemptId &&
    queue.some((item) => item.attemptId === review.attemptId)
  )
    return;
  writePendingReviews([...queue, review], userId);
}

function pendingReviewIdentity(review: PendingQuestionReview): string {
  return [
    review.questionId,
    review.correct ? "1" : "0",
    String(review.quality),
    review.bankRef?.bankVersion ?? "",
    review.bankRef?.contentHash ?? "",
    review.queuedAt ?? "",
  ].join("|");
}

/**
 * Merge do fim do flush da fila SM-2: `remaining` é o que do snapshot
 * lido no início falhou de novo; entradas enfileiradas DURANTE o flush
 * (outra resposta concorrente chamando `queuePendingReview` enquanto o
 * flush aguardava a rede) não estavam no snapshot e precisam sobreviver
 * — gravar só `remaining` as apagava. Identidade por valor com contagem
 * (multiset): duplicata idêntica enfileirada no meio conta como nova.
 * Ordem: falhas antigas primeiro, chegadas durante o flush depois.
 */
export function mergePendingReviewsAfterFlush(
  snapshot: PendingQuestionReview[],
  remaining: PendingQuestionReview[],
  current: PendingQuestionReview[],
): PendingQuestionReview[] {
  const inSnapshot = new Map<string, number>();
  for (const review of snapshot) {
    const key = pendingReviewIdentity(review);
    inSnapshot.set(key, (inSnapshot.get(key) ?? 0) + 1);
  }
  const arrivedDuringFlush = current.filter((review) => {
    const key = pendingReviewIdentity(review);
    const count = inSnapshot.get(key) ?? 0;
    if (count > 0) {
      inSnapshot.set(key, count - 1);
      return false;
    }
    return true;
  });
  return [...remaining, ...arrivedDuringFlush];
}

/** Grava o resultado do flush sem apagar o que chegou durante ele. */
export function writePendingReviewsAfterFlush(
  snapshot: PendingQuestionReview[],
  remaining: PendingQuestionReview[],
  userId = 1,
) {
  writePendingReviews(
    mergePendingReviewsAfterFlush(
      snapshot,
      remaining,
      readPendingReviews(userId),
    ),
    userId,
  );
}

/* ------------------------------------------------------------------ */
/* Recorte de prova: um grupo = concurso+órgão+cargo+banca+ano.        */
/* Misturar órgãos ou bancas (além de cargos/anos) do mesmo concurso   */
/* monta prova que nunca existiu; quem chama recusa pedindo refino     */
/* quando há mais de um grupo.                                         */
/* ------------------------------------------------------------------ */

export type RecorteGroup = {
  key: string;
  label: string;
  concurso: string;
  orgao: string;
  cargo: string;
  banca: string;
  ano: number;
  questions: BankQuestion[];
};

export function groupRecorteQuestions(
  questions: BankQuestion[],
): RecorteGroup[] {
  const groups = new Map<string, RecorteGroup>();
  for (const q of questions) {
    const concurso = (q.concurso ?? "").trim();
    const orgao = (q.orgao ?? "").trim();
    const cargo = (q.cargo ?? "").trim();
    const banca = (q.banca ?? "").trim();
    const ano = q.ano || 0;
    const key = [
      normalizeName(concurso),
      normalizeName(orgao),
      normalizeName(cargo),
      normalizeName(banca),
      ano,
    ].join("|");
    const group = groups.get(key);
    if (group) group.questions.push(q);
    else
      groups.set(key, {
        key,
        label: `${concurso || "(sem concurso registrado)"} · ${orgao || "(sem órgão registrado)"} · ${cargo || "(sem cargo registrado)"} · ${banca || "(sem banca registrada)"} · ${ano || "ano não registrado"}`,
        concurso,
        orgao,
        cargo,
        banca,
        ano,
        questions: [q],
      });
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.questions.length - a.questions.length || a.label.localeCompare(b.label),
  );
}

/* ------------------------------------------------------------------ */
/* Mapeamento disciplina/assunto da base -> tópico do usuário.         */
/* Sem correspondência, a tentativa é gravada com topicId nulo. */

export function normalizeName(value: string): string {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const DISCIPLINE_SYNONYMS: Record<string, string[]> = {
  ti: ["tecnologia da informacao", "informatica", "tecnologia", "computacao"],
  portugues: ["lingua portuguesa", "portugues"],
  "direito administrativo": ["direito administrativo", "administrativo"],
  "direito constitucional": ["direito constitucional", "constitucional"],
  ingles: ["lingua inglesa", "ingles"],
  matematica: ["matematica", "raciocinio logico", "matematica financeira"],
  "raciocinio logico": ["raciocinio logico", "logica", "matematica"],
};

export type TopicMapping = { topicId: number; disciplineId: number } | null;

export function mapQuestionToTopic(
  q: Pick<BankQuestion, "disciplina" | "assunto">,
  disciplines: { id: number; name: string }[],
  topics: { id: number; disciplineId: number; name: string }[],
): TopicMapping {
  if (!disciplines.length || !topics.length) return null;
  const wanted = normalizeName(q.disciplina);
  const synonyms = DISCIPLINE_SYNONYMS[wanted] ?? [wanted];
  const discipline =
    disciplines.find((d) => normalizeName(d.name) === wanted) ??
    disciplines.find((d) =>
      synonyms.some(
        (s) =>
          normalizeName(d.name).includes(s) ||
          s.includes(normalizeName(d.name)),
      ),
    );
  if (!discipline) return null;
  const own = topics.filter((t) => t.disciplineId === discipline.id);
  if (!own.length) return null;
  const assunto = normalizeName(q.assunto || "");
  if (assunto && assunto !== "geral") {
    const exact = own.find((t) => normalizeName(t.name) === assunto);
    if (exact) return { topicId: exact.id, disciplineId: discipline.id };
    const partial = own.find(
      (t) =>
        normalizeName(t.name).includes(assunto) ||
        assunto.includes(normalizeName(t.name)),
    );
    if (partial) return { topicId: partial.id, disciplineId: discipline.id };
  }
  return null;
}
