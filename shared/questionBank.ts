// Banco de questões próprio do SOE — núcleo compartilhado (desktop + Android).
//
// O banco é um artefato somente-leitura, versionado e totalmente separado do
// banco de dados do usuário: um pacote .zip com manifest.json +
// questoes.ndjson + imagens/*.png, gerado por scripts/build-question-package.mjs
// a partir da base canônica. Este módulo define o contrato do pacote e a
// camada de consulta determinística (filtrar, facetas, sortear) usada pela aba
// Questões e pelo Mentor — zero LLM no caminho padrão.
//
// Convenções:
// - `banca` é o slug minúsculo da base ("fgv", "cebraspe"); comparações de
//   filtro são normalizadas (sem acento/caixa), então "FGV" também casa.
// - `alternativas` é [] em certo/errado (gabarito "Certo"/"Errado"); em
//   múltipla escolha traz {letra, texto} e o gabarito é a letra.
// - `imagem` é o caminho dentro do pacote ("imagens/<arquivo>.png") ou null.
// - ids do estado do usuário são os ids da base, sem namespace (o namespace
//   "base:<id>" vive nos registros do banco do usuário, não aqui).

import { statementSignatures } from "./officialExamImport";
import type { BankRef } from "./types";

export type BankFormato = "certo_errado" | "multipla_escolha";

export interface BankAlternativa {
  letra: string;
  texto: string;
}

export interface BankQuestion {
  id: string;
  banca: string;
  ano: number;
  orgao: string;
  cargo: string;
  concurso: string;
  numeroNaProva: number;
  disciplina: string;
  assunto: string;
  formato: BankFormato;
  enunciado: string;
  textoApoio?: string | null;
  alternativas: BankAlternativa[];
  gabarito: string;
  imagem?: string | null;
  /** "ok" = atualizada; qualquer outro valor (ex.: "revisar") sai do filtro padrão. */
  atualidade: string;
  hashTexto: string;
  fonteProvaUrl?: string | null;
  fonteGabaritoUrl?: string | null;
  fonteTipo?: string | null;
}

export interface BankTombstone {
  id: string;
  status: "expurgada" | "anulada";
  /** Versão do pacote em que a questão saiu. */
  retiredIn: string;
  motivo?: string;
  supersededBy?: string;
}

export interface BankManifestPart {
  name: string;
  sha256: string;
  size: number;
}

export interface BankManifest {
  formatVersion: 1;
  packageVersion: string;
  schemaVersion: number;
  minAppVersion: string;
  publishedAt: string;
  total: number;
  counts: {
    disciplina: Record<string, number>;
    banca: Record<string, number>;
    ano: Record<string, number>;
    /**
     * Contagem por assunto (taxonomia real da base, p.ex. para o Mentor
     * reconhecer "manda 10 de crase"). Opcional: pacote antigo sem o campo
     * continua válido e o cliente deriva os assuntos das questões.
     */
    assunto?: Record<string, number>;
  };
  parts: BankManifestPart[];
  changelog?: string;
  audit?: { quebrada: number; disciplina: number; gabaritoErro: number };
  tombstones?: BankTombstone[];
  /**
   * Diff contra a versão anterior, quando o pacote foi gerado com
   * `--previous`: contagens de questões novas/removidas/alteradas (ids
   * removidos também viram tombstones). Ausente em pacote sem anterior.
   */
  diff?: {
    previousVersion: string;
    added: number;
    removed: number;
    changed: number;
  };
  /**
   * Digest curto do conteúdo de cada questão ativa (id → hex), gravado
   * só em pacote gerado com `--previous`: é o que permite o próximo
   * diff usar só este manifesto, sem o zip/pasta da versão anterior.
   */
  questionDigests?: Record<string, string>;
}

export type BankStatusFilter =
  | "todas"
  | "nao_respondidas"
  | "respondidas"
  | "erradas"
  | "favoritas";

export interface BankFilter {
  disciplinas?: string[];
  assuntos?: string[];
  /** Sem seleção de temas em uma disciplina, entram todos os temas dela. */
  assuntosPorDisciplina?: Record<string, string[]>;
  bancas?: string[];
  anoMin?: number;
  anoMax?: number;
  formatos?: string[];
  /** Substring normalizada (sem acento/caixa). */
  orgao?: string;
  cargo?: string;
  concurso?: string;
  /** Padrão true: exclui questões com atualidade != "ok". */
  somenteAtualizadas?: boolean;
  /** Só true filtra (toggle ligado); false/ausente = sem filtro. */
  comImagem?: boolean;
  /** Só true filtra (toggle ligado); false/ausente = sem filtro. */
  comApoio?: boolean;
  /** Busca textual normalizada; todos os termos precisam aparecer. */
  busca?: string;
  status?: BankStatusFilter;
  excludeIds?: string[];
  onlyIds?: string[];
  /**
   * Assinaturas de enunciado já respondidas em outra fonte (Browser):
   * questão da base cuja assinatura (inteira ou prefixo) casa sai do
   * resultado — é o "só inéditas" entre fontes, sem varredura extra
   * (assinatura da questão é calculada uma vez e cacheada por objeto).
   */
  excludeSignatures?: Set<string> | string[];
}

export interface BankUserState {
  answeredIds?: Set<string> | string[];
  wrongIds?: Set<string> | string[];
  favoriteIds?: Set<string> | string[];
  /**
   * Assinaturas respondidas (qualquer fonte): `nao_respondidas` exclui
   * também a questão respondida via Browser quando a assinatura casa.
   */
  answeredSignatures?: Set<string> | string[];
}

/** Versão de schema do pacote que este app sabe ler. */
export const BANK_SUPPORTED_SCHEMA_VERSION = 1;
export const BANK_FORMAT_VERSION = 1;

/** Disciplinas da base (nome de exibição, como gravado em `disciplina`). */
export const BANK_DISCIPLINES: string[] = [
  "TI",
  "Português",
  "Matemática",
  "Raciocínio Lógico",
  "Direito Administrativo",
  "Direito Constitucional",
  "Inglês",
];

/** Bancas da base (nome de exibição; o slug gravado é a forma minúscula). */
export const BANK_BANCAS: string[] = [
  "Cebraspe",
  "Cesgranrio",
  "FCC",
  "FGV",
  "IBFC",
  "Quadrix",
  "Vunesp",
];

/** Normaliza para comparação: minúsculas, sem acentos, espaços colapsados. */
export function normalizeBankText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function toIdSet(ids: Set<string> | string[] | undefined): Set<string> {
  if (!ids) return new Set();
  return ids instanceof Set ? ids : new Set(ids);
}

function normalizedSet(values: string[] | undefined): Set<string> | null {
  if (!values || values.length === 0) return null;
  return new Set(values.map(normalizeBankText));
}

interface PreparedFilter {
  disciplinas: Set<string> | null;
  assuntos: Set<string> | null;
  temas: Map<string, Set<string> | null>;
  bancas: Set<string> | null;
  formatos: Set<string> | null;
  anoMin?: number;
  anoMax?: number;
  orgao?: string;
  cargo?: string;
  concurso?: string;
  somenteAtualizadas: boolean;
  comImagem: boolean;
  comApoio: boolean;
  buscaTermos: string[];
  status: BankStatusFilter;
  excludeIds: Set<string>;
  excludeSignatures: Set<string>;
  onlyIds: Set<string> | null;
  answered: Set<string>;
  answeredSignatures: Set<string>;
  wrong: Set<string>;
  favorites: Set<string>;
}

function prepareFilter(
  filter: BankFilter,
  userState?: BankUserState,
  omit?: "disciplina" | "assunto" | "banca" | "ano" | "formato",
): PreparedFilter {
  return {
    disciplinas:
      omit === "disciplina" ? null : normalizedSet(filter.disciplinas),
    assuntos: omit === "assunto" ? null : normalizedSet(filter.assuntos),
    temas: new Map(
      omit === "disciplina" || omit === "assunto"
        ? []
        : Object.entries(filter.assuntosPorDisciplina ?? {}).map(
            ([disciplina, temas]) =>
              [normalizeBankText(disciplina), normalizedSet(temas)] as const,
          ),
    ),
    bancas: omit === "banca" ? null : normalizedSet(filter.bancas),
    formatos: omit === "formato" ? null : normalizedSet(filter.formatos),
    anoMin: omit === "ano" ? undefined : filter.anoMin,
    anoMax: omit === "ano" ? undefined : filter.anoMax,
    orgao: filter.orgao ? normalizeBankText(filter.orgao) : undefined,
    cargo: filter.cargo ? normalizeBankText(filter.cargo) : undefined,
    concurso: filter.concurso ? normalizeBankText(filter.concurso) : undefined,
    somenteAtualizadas: filter.somenteAtualizadas !== false,
    comImagem: filter.comImagem === true,
    comApoio: filter.comApoio === true,
    buscaTermos: filter.busca
      ? normalizeBankText(filter.busca).split(" ").filter(Boolean)
      : [],
    status: filter.status ?? "todas",
    excludeIds: toIdSet(filter.excludeIds),
    excludeSignatures: toIdSet(filter.excludeSignatures),
    onlyIds: filter.onlyIds ? toIdSet(filter.onlyIds) : null,
    answered: toIdSet(userState?.answeredIds),
    answeredSignatures: toIdSet(userState?.answeredSignatures),
    wrong: toIdSet(userState?.wrongIds),
    favorites: toIdSet(userState?.favoriteIds),
  };
}

interface NormalizedFields {
  disciplina: string;
  assunto: string;
  banca: string;
  formato: string;
  orgao: string;
  cargo: string;
  concurso: string;
  haystack?: string;
  /** Assinaturas do enunciado, calculadas só quando o filtro pede. */
  signatures?: string[];
}

// Cache por objeto: facetas fazem várias passadas sobre a base inteira e a
// normalização (NFD + regex) dominava o custo. Questões são imutáveis.
const normalizedCache = new WeakMap<BankQuestion, NormalizedFields>();

function normalizedFields(q: BankQuestion): NormalizedFields {
  let fields = normalizedCache.get(q);
  if (!fields) {
    fields = {
      disciplina: normalizeBankText(q.disciplina),
      assunto: normalizeBankText(q.assunto),
      banca: normalizeBankText(q.banca),
      formato: normalizeBankText(q.formato),
      orgao: normalizeBankText(q.orgao),
      cargo: normalizeBankText(q.cargo),
      concurso: normalizeBankText(q.concurso),
    };
    normalizedCache.set(q, fields);
  }
  return fields;
}

/** Assinatura da questão casa com o conjunto (inteira ou prefixo). */
function signatureMatches(
  q: BankQuestion,
  fields: NormalizedFields,
  signatures: Set<string>,
): boolean {
  if (signatures.size === 0) return false;
  if (fields.signatures === undefined) {
    fields.signatures = statementSignatures(q.enunciado || "");
  }
  return fields.signatures.some((signature) => signatures.has(signature));
}

function matches(q: BankQuestion, f: PreparedFilter): boolean {
  if (f.onlyIds && !f.onlyIds.has(q.id)) return false;
  if (f.excludeIds.has(q.id)) return false;
  if (f.somenteAtualizadas && q.atualidade !== "ok") return false;
  const fields = normalizedFields(q);
  if (f.disciplinas && !f.disciplinas.has(fields.disciplina)) return false;
  if (f.assuntos && !f.assuntos.has(fields.assunto)) return false;
  const temas = f.temas.get(fields.disciplina);
  if (temas && !temas.has(fields.assunto)) return false;
  if (f.bancas && !f.bancas.has(fields.banca)) return false;
  if (f.formatos && !f.formatos.has(fields.formato)) return false;
  if (f.anoMin !== undefined && q.ano < f.anoMin) return false;
  if (f.anoMax !== undefined && q.ano > f.anoMax) return false;
  if (f.orgao && !fields.orgao.includes(f.orgao)) return false;
  if (f.cargo && !fields.cargo.includes(f.cargo)) return false;
  if (f.concurso && !fields.concurso.includes(f.concurso)) return false;
  if (f.comImagem && !q.imagem) return false;
  if (f.comApoio && !(q.textoApoio && q.textoApoio.trim())) return false;
  // "Só inéditas" entre fontes: respondida via Browser com a mesma
  // assinatura de enunciado sai mesmo com id diferente.
  if (signatureMatches(q, fields, f.excludeSignatures)) return false;
  switch (f.status) {
    case "nao_respondidas":
      if (f.answered.has(q.id)) return false;
      if (signatureMatches(q, fields, f.answeredSignatures)) return false;
      break;
    case "respondidas":
      if (
        !f.answered.has(q.id) &&
        !signatureMatches(q, fields, f.answeredSignatures)
      )
        return false;
      break;
    case "erradas":
      if (!f.wrong.has(q.id)) return false;
      break;
    case "favoritas":
      if (!f.favorites.has(q.id)) return false;
      break;
    default:
      break;
  }
  if (f.buscaTermos.length > 0) {
    if (fields.haystack === undefined) {
      fields.haystack = normalizeBankText(
        [
          q.enunciado,
          q.textoApoio ?? "",
          q.alternativas.map((a) => a.texto).join(" "),
          q.orgao,
          q.cargo,
          q.concurso,
          q.disciplina,
          q.assunto,
          q.banca,
        ].join(" "),
      );
    }
    for (const term of f.buscaTermos) {
      if (!fields.haystack.includes(term)) return false;
    }
  }
  return true;
}

/** Filtra questões em memória (a base inteira tem ~13k; varredura é barata). */
export function filterQuestions(
  questions: BankQuestion[],
  filter: BankFilter,
  userState?: BankUserState,
): BankQuestion[] {
  const prepared = prepareFilter(filter, userState);
  return questions.filter((q) => matches(q, prepared));
}

export interface BankFacetCounts {
  total: number;
  disciplina: Record<string, number>;
  assunto: Record<string, number>;
  assuntosPorDisciplina: Record<string, Record<string, number>>;
  banca: Record<string, number>;
  ano: Record<string, number>;
  formato: Record<string, number>;
}

/**
 * Contagens por faceta no padrão dos sites de questões: cada faceta é contada
 * ignorando o próprio filtro dela (mas respeitando todos os outros), para a UI
 * mostrar quanto cada opção adicionaria. Chaves são os valores como gravados
 * (banca em slug minúsculo, ano como string).
 */
export function facetCounts(
  questions: BankQuestion[],
  filter: BankFilter,
  userState?: BankUserState,
): BankFacetCounts {
  const countBy = (
    omit: "disciplina" | "assunto" | "banca" | "ano" | "formato" | undefined,
    keyOf: (q: BankQuestion) => string,
  ): Record<string, number> => {
    const prepared = prepareFilter(filter, userState, omit);
    const counts: Record<string, number> = {};
    for (const q of questions) {
      if (!matches(q, prepared)) continue;
      const key = keyOf(q);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };
  const prepared = prepareFilter(filter, userState);
  // A árvore ignora a própria seleção. Mantenha inclusive temas com zero
  // resultados para que trocar de banca não impeça desfazer um filtro.
  const tree = prepareFilter(
    { ...filter, assuntos: undefined },
    userState,
    "disciplina",
  );
  const assuntosPorDisciplina: BankFacetCounts["assuntosPorDisciplina"] =
    Object.create(null);
  let total = 0;
  for (const q of questions) {
    if (matches(q, prepared)) total++;
    const group = (assuntosPorDisciplina[q.disciplina] ??= Object.create(null));
    group[q.assunto] = (group[q.assunto] ?? 0) + Number(matches(q, tree));
  }
  return {
    total,
    disciplina: countBy("disciplina", (q) => q.disciplina),
    assunto: countBy("assunto", (q) => q.assunto),
    assuntosPorDisciplina,
    banca: countBy("banca", (q) => q.banca),
    ano: countBy("ano", (q) => String(q.ano)),
    formato: countBy("formato", (q) => q.formato),
  };
}

/** PRNG determinístico (mulberry32) para sorteio reproduzível com semente. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Ordena embaralhando por grupo de texto de apoio: questões que compartilham o
 * mesmo apoio ficam juntas (o apoio é lido uma vez), grupos em ordem sorteada.
 */
function shuffleKeepingSupportGroups(
  pool: BankQuestion[],
  rand: () => number,
): BankQuestion[] {
  const groups = new Map<string, BankQuestion[]>();
  const singles: BankQuestion[][] = [];
  for (const q of pool) {
    const apoio = q.textoApoio?.trim();
    if (apoio) {
      const key = normalizeBankText(apoio);
      const group = groups.get(key);
      if (group) group.push(q);
      else groups.set(key, [q]);
    } else {
      singles.push([q]);
    }
  }
  const allGroups = shuffled([...groups.values(), ...singles], rand);
  const out: BankQuestion[] = [];
  for (const group of allGroups) out.push(...shuffled(group, rand));
  return out;
}

export interface DrawOptions {
  /** Semente do sorteio; sem semente, sorteia uma aleatória. */
  seed?: number;
  excludeIds?: string[];
  /** Assinaturas já respondidas em outra fonte ("só inéditas"). */
  excludeSignatures?: Set<string> | string[];
  userState?: BankUserState;
  /** Não respondidas primeiro (respondidas só completam se faltar). */
  preferFresh?: boolean;
}

/**
 * Sorteia até `n` questões da fatia filtrada, sem repetição. Com semente, o
 * resultado é determinístico para a mesma entrada. Questões do mesmo texto de
 * apoio vêm agrupadas quando possível.
 */
export function drawQuestions(
  questions: BankQuestion[],
  filter: BankFilter,
  n: number,
  opts?: DrawOptions,
): BankQuestion[] {
  if (n <= 0) return [];
  const merged: BankFilter = {
    ...filter,
    excludeIds: [...(filter.excludeIds ?? []), ...(opts?.excludeIds ?? [])],
    excludeSignatures: [
      ...toIdSet(filter.excludeSignatures),
      ...toIdSet(opts?.excludeSignatures),
    ],
  };
  const pool = filterQuestions(questions, merged, opts?.userState);
  const seed = opts?.seed ?? Math.floor(Math.random() * 0xffffffff);
  const rand = mulberry32(seed);
  if (opts?.preferFresh && opts.userState) {
    const answered = toIdSet(opts.userState.answeredIds);
    const answeredSignatures = toIdSet(opts.userState.answeredSignatures);
    const isSeen = (q: BankQuestion) =>
      answered.has(q.id) ||
      signatureMatches(q, normalizedFields(q), answeredSignatures);
    const fresh = pool.filter((q) => !isSeen(q));
    const seen = pool.filter((q) => isSeen(q));
    return [
      ...shuffleKeepingSupportGroups(fresh, rand),
      ...shuffleKeepingSupportGroups(seen, rand),
    ].slice(0, n);
  }
  return shuffleKeepingSupportGroups(pool, rand).slice(0, n);
}

/**
 * Correção única de uma resposta da base (B1).
 *
 * O gabarito de certo/errado na base é "Certo"/"Errado", mas a UI marca a
 * letra "C"/"E"; comparar os dois crus marcava TODA questão C/E como errada.
 * Normaliza os dois lados: "Certo"↔"C", "Errado"↔"E" (caixa/acento livres) e,
 * em múltipla escolha, a letra do gabarito. Aceita a questão da base
 * (`gabarito`), uma questão de simulado (`correctAnswer`) ou o gabarito cru.
 * Resposta vazia ou gabarito vazio nunca é acerto.
 */
export function isCorrectAnswer(
  question:
    | { gabarito?: string | null; correctAnswer?: string | null }
    | string
    | null
    | undefined,
  chosen: string | null | undefined,
): boolean {
  const normalizeToken = (value: string | null | undefined): string => {
    const token = normalizeBankText(value ?? "");
    if (token === "certo" || token === "c") return "C";
    if (token === "errado" || token === "e") return "E";
    return token.toUpperCase();
  };
  const gabarito =
    typeof question === "string"
      ? question
      : (question?.gabarito ?? question?.correctAnswer);
  const expected = normalizeToken(gabarito);
  const picked = normalizeToken(chosen);
  return Boolean(expected) && Boolean(picked) && picked === expected;
}

/**
 * Hash do gabarito vigente, gravado no `bankRef` de tentativa/erro para
 * detectar correção posterior sob o mesmo id (A3): se o pacote novo muda
 * o gabarito, o hash atual difere do gravado e a UI mostra o selo
 * "gabarito corrigido desde sua resposta" — o histórico não é reescrito.
 * Normaliza "Certo"↔"C"/"Errado"↔"E" para troca de representação não
 * virar falso positivo. Determinístico (FNV-1a), sem depender do pacote
 * trazer o campo.
 */
export function gabaritoHashOf(
  question: { gabarito?: string | null } | string | null | undefined,
): string | undefined {
  const raw =
    typeof question === "string" ? question : (question?.gabarito ?? "");
  const token = normalizeBankText(raw ?? "");
  if (!token) return undefined;
  const normalized = token === "certo" ? "c" : token === "errado" ? "e" : token;
  let hash = 0x811c9dc5;
  const value = `gabarito:${normalized}`;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `gab:${hash.toString(16).padStart(8, "0")}`;
}

/** O gabarito atual difere do gravado na resposta? (selo A3) */
export function gabaritoChangedSince(
  storedGabaritoHash: string | null | undefined,
  question: { gabarito?: string | null } | string | null | undefined,
): boolean {
  if (!storedGabaritoHash) return false;
  const current = gabaritoHashOf(question);
  return Boolean(current) && current !== storedGabaritoHash;
}

/**
 * `bankRef` completo (versão + hash do texto + hash do gabarito) ou
 * `undefined` quando falta versão/hash — o schema exige os dois e um
 * bankRef parcial derrubaria a tentativa inteira no zod.
 */
export function makeBankRef(
  bankVersion: string | null | undefined,
  question: { hashTexto?: string | null; gabarito?: string | null },
): BankRef | undefined {
  if (!bankVersion || !question?.hashTexto) return undefined;
  const gabaritoHash = gabaritoHashOf(question);
  return {
    bankVersion,
    contentHash: question.hashTexto,
    ...(gabaritoHash ? { gabaritoHash } : {}),
  };
}

/** Rótulo de origem exibido na UI: "Base SOE · FGV 2024". */
export function bankQuestionLabel(
  q: Pick<BankQuestion, "banca" | "ano">,
): string {
  return `Base SOE · ${q.banca.toUpperCase()} ${q.ano}`;
}

/** Compara versões "x.y.z" numericamente; retorna -1, 0 ou 1. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((part) => {
        const n = parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCountRecord(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
    )
  );
}

/** Valida o manifesto de um pacote; não confere hashes (isso é do parser). */
export function validateManifest(
  m: unknown,
): { ok: true; manifest: BankManifest } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!isRecord(m)) return fail("manifesto não é um objeto JSON");
  if (m.formatVersion !== BANK_FORMAT_VERSION) {
    return fail(
      `formatVersion ${JSON.stringify(m.formatVersion)} não suportado (esperado ${BANK_FORMAT_VERSION})`,
    );
  }
  if (typeof m.packageVersion !== "string" || !m.packageVersion.trim()) {
    return fail("packageVersion ausente ou inválido");
  }
  if (
    typeof m.schemaVersion !== "number" ||
    !Number.isInteger(m.schemaVersion)
  ) {
    return fail("schemaVersion ausente ou inválido");
  }
  if (m.schemaVersion > BANK_SUPPORTED_SCHEMA_VERSION) {
    return fail(
      `schemaVersion ${m.schemaVersion} é mais novo que o suportado (${BANK_SUPPORTED_SCHEMA_VERSION}); atualize o app`,
    );
  }
  if (m.schemaVersion < 1) return fail("schemaVersion inválido");
  if (
    typeof m.minAppVersion !== "string" ||
    !/^\d+(\.\d+)*/.test(m.minAppVersion.trim())
  ) {
    return fail("minAppVersion ausente ou inválido");
  }
  if (typeof m.publishedAt !== "string" || !m.publishedAt.trim()) {
    return fail("publishedAt ausente ou inválido");
  }
  if (
    typeof m.total !== "number" ||
    !Number.isInteger(m.total) ||
    m.total < 0
  ) {
    return fail("total ausente ou inválido");
  }
  if (!isRecord(m.counts)) return fail("counts ausente ou inválido");
  for (const facet of ["disciplina", "banca", "ano"] as const) {
    if (!isCountRecord(m.counts[facet])) {
      return fail(`counts.${facet} ausente ou inválido`);
    }
  }
  // counts.assunto é opcional (pacote antigo), mas se vier tem de ser válido.
  if (m.counts.assunto !== undefined && !isCountRecord(m.counts.assunto)) {
    return fail("counts.assunto inválido");
  }
  if (!Array.isArray(m.parts) || m.parts.length === 0) {
    return fail("parts ausente ou vazio");
  }
  for (const part of m.parts) {
    if (!isRecord(part)) return fail("part inválida no manifesto");
    if (typeof part.name !== "string" || !part.name)
      return fail("part sem nome");
    if (
      typeof part.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(part.sha256)
    ) {
      return fail(`part ${part.name} sem sha256 válido`);
    }
    if (
      typeof part.size !== "number" ||
      !Number.isInteger(part.size) ||
      part.size < 0
    ) {
      return fail(`part ${part.name} com tamanho inválido`);
    }
  }
  if (m.changelog !== undefined && typeof m.changelog !== "string") {
    return fail("changelog inválido");
  }
  if (m.audit !== undefined) {
    if (!isRecord(m.audit)) return fail("audit inválido");
    for (const key of ["quebrada", "disciplina", "gabaritoErro"] as const) {
      if (typeof m.audit[key] !== "number" || !Number.isFinite(m.audit[key])) {
        return fail(`audit.${key} inválido`);
      }
    }
  }
  if (m.tombstones !== undefined) {
    if (!Array.isArray(m.tombstones)) return fail("tombstones inválido");
    for (const t of m.tombstones) {
      if (!isRecord(t)) return fail("tombstone inválido");
      if (typeof t.id !== "string" || !t.id) return fail("tombstone sem id");
      if (t.status !== "expurgada" && t.status !== "anulada") {
        return fail(`tombstone ${t.id} com status inválido`);
      }
      if (typeof t.retiredIn !== "string" || !t.retiredIn) {
        return fail(`tombstone ${t.id} sem retiredIn`);
      }
    }
  }
  if (m.diff !== undefined) {
    if (!isRecord(m.diff)) return fail("diff inválido");
    if (typeof m.diff.previousVersion !== "string" || !m.diff.previousVersion) {
      return fail("diff sem previousVersion");
    }
    for (const key of ["added", "removed", "changed"] as const) {
      const value = m.diff[key];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        return fail(`diff.${key} inválido`);
      }
    }
  }
  if (m.questionDigests !== undefined) {
    if (!isRecord(m.questionDigests)) return fail("questionDigests inválido");
    for (const [id, digest] of Object.entries(m.questionDigests)) {
      if (!id || typeof digest !== "string" || !digest) {
        return fail("questionDigests com entrada inválida");
      }
    }
  }
  return { ok: true, manifest: m as unknown as BankManifest };
}

/** SHA-256 hex via WebCrypto (renderer Electron e Android WebView). */
export async function sha256Hex(
  data: ArrayBuffer | Uint8Array,
): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Leitor ZIP próprio (store + deflate), sem dependência nova.
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** CRC32 (IEEE) usado pelo formato ZIP. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc: number;
  localHeaderOffset: number;
}

function assertSafeZipName(name: string): void {
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[a-zA-Z]:/.test(name)
  ) {
    throw new Error(`pacote inválido: caminho absoluto no zip (${name})`);
  }
  const segments = name.split(/[\\/]/);
  if (segments.some((s) => s === "..")) {
    throw new Error(`pacote inválido: zip-slip detectado (${name})`);
  }
}

function readZipDirectory(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: procura a assinatura de trás para frente.
  const minPos = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("pacote inválido: não é um arquivo zip");
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) {
    throw new Error("pacote inválido: zip64 não suportado");
  }
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  const decoder = new TextDecoder("utf-8");
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("pacote corrompido: diretório central do zip inválido");
    }
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    assertSafeZipName(name);
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      crc,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer
    .write(data as unknown as BufferSource)
    .then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function extractEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  opts?: { verifyCrc?: boolean },
): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pos = entry.localHeaderOffset;
  if (pos + 30 > bytes.length || view.getUint32(pos, true) !== 0x04034b50) {
    throw new Error(
      `pacote corrompido: cabeçalho local inválido (${entry.name})`,
    );
  }
  const nameLen = view.getUint16(pos + 26, true);
  const extraLen = view.getUint16(pos + 28, true);
  const dataStart = pos + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    throw new Error(`pacote corrompido: dados truncados (${entry.name})`);
  }
  const compressed = bytes.subarray(dataStart, dataEnd);
  let out: Uint8Array;
  if (entry.method === 0) {
    out = new Uint8Array(compressed);
  } else if (entry.method === 8) {
    try {
      out = await inflateRaw(compressed);
    } catch {
      throw new Error(`pacote corrompido: falha ao descomprimir ${entry.name}`);
    }
  } else {
    throw new Error(
      `pacote inválido: método de compressão ${entry.method} não suportado (${entry.name})`,
    );
  }
  if (out.length !== entry.uncompressedSize) {
    throw new Error(`pacote corrompido: tamanho divergente em ${entry.name}`);
  }
  // Parts do manifesto são conferidas por sha256 logo em seguida (mais forte
  // que o CRC); o CRC protege o manifest.json, que não está em parts.
  if (opts?.verifyCrc !== false && crc32(out) !== entry.crc) {
    throw new Error(`pacote corrompido: CRC divergente em ${entry.name}`);
  }
  return out;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export interface ParsedQuestionPackage {
  manifest: BankManifest;
  questions: BankQuestion[];
  /** Caminho no pacote ("imagens/x.png") → Blob da imagem. */
  images: Map<string, Blob>;
  tombstones: BankTombstone[];
}

function parseQuestionLine(line: string, lineNumber: number): BankQuestion {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new Error(
      `pacote corrompido: questoes.ndjson linha ${lineNumber} não é JSON válido`,
    );
  }
  if (!isRecord(raw)) {
    throw new Error(
      `pacote corrompido: questoes.ndjson linha ${lineNumber} inválida`,
    );
  }
  const required = [
    "id",
    "banca",
    "disciplina",
    "assunto",
    "enunciado",
    "gabarito",
    "hashTexto",
  ];
  for (const key of required) {
    if (typeof raw[key] !== "string" || !(raw[key] as string)) {
      throw new Error(
        `pacote corrompido: questão da linha ${lineNumber} sem campo ${key}`,
      );
    }
  }
  if (typeof raw.ano !== "number") {
    throw new Error(`pacote corrompido: questão ${raw.id} sem ano válido`);
  }
  if (raw.formato !== "certo_errado" && raw.formato !== "multipla_escolha") {
    throw new Error(
      `pacote corrompido: questão ${raw.id} com formato inválido`,
    );
  }
  if (!Array.isArray(raw.alternativas)) {
    throw new Error(`pacote corrompido: questão ${raw.id} sem alternativas`);
  }
  return raw as unknown as BankQuestion;
}

function assertCountsMatch(
  label: string,
  expected: Record<string, number>,
  actual: Record<string, number>,
): void {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of keys) {
    if ((expected[key] ?? 0) !== (actual[key] ?? 0)) {
      throw new Error(
        `pacote corrompido: contagem de ${label} diverge do manifesto (${key}: manifesto ${expected[key] ?? 0}, pacote ${actual[key] ?? 0})`,
      );
    }
  }
}

/**
 * Lê e valida um pacote de questões (.zip): estrutura, zip-slip, manifesto,
 * sha256/tamanho de cada part, total e contagens por disciplina/banca/ano,
 * imagens referenciadas. Qualquer divergência lança Error com mensagem clara
 * e nada é ativado pela metade (quem chama mantém a versão anterior).
 */
export async function parseQuestionPackage(
  data: ArrayBuffer,
): Promise<ParsedQuestionPackage> {
  const bytes = new Uint8Array(data);
  const entries = readZipDirectory(bytes);
  const byName = new Map<string, ZipEntry>();
  for (const entry of entries) {
    if (entry.name.endsWith("/")) continue; // entrada de diretório
    if (byName.has(entry.name)) {
      throw new Error(
        `pacote inválido: arquivo duplicado no zip (${entry.name})`,
      );
    }
    byName.set(entry.name, entry);
  }
  const manifestEntry = byName.get("manifest.json");
  if (!manifestEntry) throw new Error("pacote inválido: manifest.json ausente");
  const questionsEntry = byName.get("questoes.ndjson");
  if (!questionsEntry)
    throw new Error("pacote inválido: questoes.ndjson ausente");

  const manifestBytes = await extractEntry(bytes, manifestEntry);
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(new TextDecoder("utf-8").decode(manifestBytes));
  } catch {
    throw new Error("pacote corrompido: manifest.json não é JSON válido");
  }
  const validated = validateManifest(manifestRaw);
  if (!validated.ok) throw new Error(`pacote inválido: ${validated.error}`);
  const manifest = validated.manifest;

  // Integridade: toda part do manifesto existe e confere; nenhum arquivo do
  // zip (fora o manifesto) fica fora do manifesto.
  const partNames = new Set(manifest.parts.map((p) => p.name));
  for (const name of byName.keys()) {
    if (name !== "manifest.json" && !partNames.has(name)) {
      throw new Error(`pacote inválido: arquivo fora do manifesto (${name})`);
    }
  }
  const extracted = new Map<string, Uint8Array>();
  for (const part of manifest.parts) {
    assertSafeZipName(part.name);
    const entry = byName.get(part.name);
    if (!entry)
      throw new Error(`pacote corrompido: part ausente no zip (${part.name})`);
    const content = await extractEntry(bytes, entry, { verifyCrc: false });
    if (content.length !== part.size) {
      throw new Error(
        `pacote corrompido: tamanho de ${part.name} diverge do manifesto`,
      );
    }
    const hash = await sha256Hex(content);
    if (hash !== part.sha256.toLowerCase()) {
      throw new Error(`pacote corrompido: sha256 de ${part.name} não confere`);
    }
    extracted.set(part.name, content);
  }

  const ndjson = new TextDecoder("utf-8").decode(
    extracted.get("questoes.ndjson")!,
  );
  const questions: BankQuestion[] = [];
  const seenIds = new Set<string>();
  const lines = ndjson.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const question = parseQuestionLine(line, i + 1);
    if (seenIds.has(question.id)) {
      throw new Error(`pacote corrompido: id duplicado (${question.id})`);
    }
    seenIds.add(question.id);
    questions.push(question);
  }
  if (questions.length !== manifest.total) {
    throw new Error(
      `pacote corrompido: total diverge do manifesto (manifesto ${manifest.total}, pacote ${questions.length})`,
    );
  }
  const countOf = (keyOf: (q: BankQuestion) => string) => {
    const counts: Record<string, number> = {};
    for (const q of questions) counts[keyOf(q)] = (counts[keyOf(q)] ?? 0) + 1;
    return counts;
  };
  assertCountsMatch(
    "disciplina",
    manifest.counts.disciplina,
    countOf((q) => q.disciplina),
  );
  assertCountsMatch(
    "banca",
    manifest.counts.banca,
    countOf((q) => q.banca),
  );
  assertCountsMatch(
    "ano",
    manifest.counts.ano,
    countOf((q) => String(q.ano)),
  );
  if (manifest.counts.assunto) {
    assertCountsMatch(
      "assunto",
      manifest.counts.assunto,
      countOf((q) => q.assunto),
    );
  }

  const images = new Map<string, Blob>();
  for (const [name, content] of extracted) {
    if (!name.startsWith("imagens/")) continue;
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    const mime = IMAGE_MIME[ext];
    if (!mime) {
      throw new Error(
        `pacote inválido: imagem com formato não permitido (${name})`,
      );
    }
    images.set(
      name,
      new Blob([content as unknown as BlobPart], { type: mime }),
    );
  }
  for (const q of questions) {
    if (q.imagem && !images.has(q.imagem)) {
      throw new Error(
        `pacote corrompido: imagem referenciada ausente (${q.imagem}, questão ${q.id})`,
      );
    }
  }

  return {
    manifest,
    questions,
    images,
    tombstones: manifest.tombstones ?? [],
  };
}

// ---------------------------------------------------------------------------
// Extração determinística de filtro a partir de texto livre (Mentor).
// Compreensão geral por vocabulário/taxonomia — sem frases prontas.
// ---------------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  quatorze: 14,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  oitenta: 80,
  cem: 100,
};

/** Apelidos gerais de disciplina/banca → nome canônico normalizado. */
const TAXONOMY_ALIASES: Record<string, string> = {
  "tecnologia da informacao": "ti",
  informatica: "ti",
  rl: "raciocinio logico",
  "d adm": "direito administrativo",
  dadm: "direito administrativo",
  administrativo: "direito administrativo",
  "d const": "direito constitucional",
  dconst: "direito constitucional",
  constitucional: "direito constitucional",
  cespe: "cebraspe",
  "cespe cebraspe": "cebraspe",
};

function containsPhrase(
  normalizedText: string,
  normalizedPhrase: string,
): boolean {
  if (!normalizedPhrase) return false;
  const escaped = normalizedPhrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(
    normalizedText,
  );
}

/** Variantes casáveis de um nome da taxonomia ("porcentagem/juros" → partes). */
function nameVariants(name: string): string[] {
  const normalized = normalizeBankText(name);
  const variants = new Set<string>([normalized]);
  for (const part of normalized.split(/[/()]/)) {
    const trimmed = part.trim();
    if (trimmed.length >= 3) variants.add(trimmed);
  }
  return [...variants];
}

function matchTaxonomy(
  normalizedText: string,
  taxonomyNames: string[],
  opts?: { skipGeneric?: boolean },
): string[] {
  // Mais longos primeiro: "direito administrativo" antes de "administrativo".
  const candidates = [...taxonomyNames].sort(
    (a, b) => normalizeBankText(b).length - normalizeBankText(a).length,
  );
  const matched: string[] = [];
  for (const name of candidates) {
    const normalizedName = normalizeBankText(name);
    if (
      opts?.skipGeneric &&
      (normalizedName === "geral" || normalizedName.length < 4)
    ) {
      continue;
    }
    const variants = nameVariants(name);
    // Apelidos que apontam para este nome.
    for (const [alias, canonical] of Object.entries(TAXONOMY_ALIASES)) {
      if (canonical === normalizedName) variants.push(alias);
    }
    if (variants.some((v) => containsPhrase(normalizedText, v))) {
      matched.push(name);
    }
  }
  // Um nome mais específico engole o genérico contido nele ("organização do
  // Estado" não deve arrastar também o assunto "organização").
  return matched.filter(
    (name) =>
      !matched.some(
        (other) =>
          other !== name &&
          normalizeBankText(other).includes(normalizeBankText(name)),
      ),
  );
}

export interface BankTaxonomy {
  disciplinas: string[];
  assuntos: string[];
  bancas: string[];
}

/**
 * Extrai um BankFilter + quantidade de um pedido em linguagem natural
 * ("10 questões de português da FGV de 2023 a 2025, múltipla escolha").
 * Reconhece disciplina/assunto/banca pela taxonomia real, anos e intervalos,
 * quantidades (número ou por extenso), formato, status e toggles.
 * Retorna null se nada for reconhecido.
 */
export function extractBankFilterFromText(
  text: string,
  taxonomy: BankTaxonomy,
): { filter: BankFilter; n: number } | null {
  const normalized = normalizeBankText(text);
  if (!normalized) return null;
  const filter: BankFilter = {};
  let recognized = false;

  const disciplinas = matchTaxonomy(normalized, taxonomy.disciplinas);
  if (disciplinas.length > 0) {
    filter.disciplinas = disciplinas;
    recognized = true;
  }
  const bancas = matchTaxonomy(normalized, taxonomy.bancas);
  if (bancas.length > 0) {
    filter.bancas = bancas;
    recognized = true;
  }
  const assuntos = matchTaxonomy(normalized, taxonomy.assuntos, {
    skipGeneric: true,
  });
  if (assuntos.length > 0) {
    filter.assuntos = assuntos;
    recognized = true;
  }

  // Anos e intervalos.
  const years = [...normalized.matchAll(/\b(20\d{2})\b/g)].map((m) =>
    parseInt(m[1], 10),
  );
  if (years.length > 0) {
    recognized = true;
    const fromMatch =
      normalized.match(/(?:a partir de|desde|depois de|apos)\s+(20\d{2})/) ??
      normalized.match(
        /\b(20\d{2})\s+(?:pra ca|para ca|em diante|pra frente|para frente|em frente)\b/,
      );
    const untilMatch = normalized.match(
      /(?:ate|antes de|anterior a)\s+(20\d{2})/,
    );
    if (fromMatch && years.length === 1) {
      filter.anoMin = parseInt(fromMatch[1], 10);
    } else if (untilMatch && years.length === 1) {
      filter.anoMax = parseInt(untilMatch[1], 10);
    } else {
      filter.anoMin = Math.min(...years);
      filter.anoMax = Math.max(...years);
    }
  }

  // Formato.
  if (
    containsPhrase(normalized, "certo ou errado") ||
    containsPhrase(normalized, "certo errado") ||
    normalized.includes("certo/errado") ||
    containsPhrase(normalized, "c e") ||
    normalized.includes("c/e")
  ) {
    filter.formatos = ["certo_errado"];
    recognized = true;
  } else if (
    containsPhrase(normalized, "multipla escolha") ||
    containsPhrase(normalized, "multiplas escolhas") ||
    containsPhrase(normalized, "de alternativas") ||
    containsPhrase(normalized, "com alternativas")
  ) {
    filter.formatos = ["multipla_escolha"];
    recognized = true;
  }

  // Status.
  if (
    containsPhrase(normalized, "nao respondidas") ||
    containsPhrase(normalized, "ineditas") ||
    containsPhrase(normalized, "nunca vistas") ||
    containsPhrase(normalized, "novas")
  ) {
    filter.status = "nao_respondidas";
    recognized = true;
  } else if (
    containsPhrase(normalized, "que eu errei") ||
    containsPhrase(normalized, "erradas") ||
    containsPhrase(normalized, "meus erros")
  ) {
    filter.status = "erradas";
    recognized = true;
  } else if (containsPhrase(normalized, "favoritas")) {
    filter.status = "favoritas";
    recognized = true;
  }

  if (
    containsPhrase(normalized, "com imagem") ||
    containsPhrase(normalized, "com imagens")
  ) {
    filter.comImagem = true;
    recognized = true;
  }
  if (
    containsPhrase(normalized, "com texto de apoio") ||
    containsPhrase(normalized, "com apoio")
  ) {
    filter.comApoio = true;
    recognized = true;
  }

  // Quantidade: número (não ano) ou por extenso, perto de "quest..." ou solto.
  let n: number | undefined;
  const digitMatch =
    normalized.match(/\b(\d{1,3})\s*(?:quest|itens|perguntas)/) ??
    normalized.match(/(?:questoes|itens|perguntas)\s*(?:de|:)?\s*(\d{1,3})\b/);
  if (digitMatch) {
    n = parseInt(digitMatch[1], 10);
  } else {
    const words = normalized.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const value = NUMBER_WORDS[words[i]];
      if (value === undefined) continue;
      const context = words.slice(Math.max(0, i - 3), i + 4).join(" ");
      if (
        /quest|itens|perguntas|manda|quero|trein|simulado|micro/.test(context)
      ) {
        n = value;
        break;
      }
    }
    if (n === undefined) {
      // Número solto que não é ano, ex.: "me manda 15 de TI".
      const loose = [...normalized.matchAll(/\b(\d{1,3})\b/g)]
        .map((m) => parseInt(m[1], 10))
        .filter((v) => v > 0 && v <= 200);
      if (loose.length === 1 && recognized) n = loose[0];
    }
  }
  if (n !== undefined && n > 0) recognized = true;

  if (!recognized) return null;
  return { filter, n: n && n > 0 ? n : 10 };
}
