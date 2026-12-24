/**
 * Memória durável do Mentor — regras puras (sem I/O, sem IA, sem storage).
 *
 * Um fato é uma coisa que o mentor sabe do aluno, com origem, data e força.
 * O que fica gravado é o fato, nunca a transcrição da conversa.
 *
 * A segunda metade do arquivo liga a reflexão offline
 * (`shared/mentorReflection.ts`) aos dados reais do app: episódios de erro,
 * tentativa, revisão vencida e simulado viram nota de episódio (bruto
 * imutável), pensamento candidato sem limiar, insight votado com fonte e
 * validado em episódios retidos, com validade bi-temporal local e
 * substituição sem apagar histórico. Tudo determinístico e local: nenhuma
 * chamada de IA neste caminho, nenhum freio de fala — ordenação e confiança
 * mudam, nada é deletado nem silenciado por heat, motivação ou refutação.
 * A única poda é o retrato agregado de revisão vencida: ele é uma foto do
 * backlog (contagem + atraso máximo), não um episódio histórico, então o
 * retrato anterior do mesmo tópico é compactado num resumo (quantos
 * retratos, desde quando, pico, retrato anterior) quando um novo chega —
 * sem isso o atraso que sobe 1/dia gerava uma nota por tópico por dia,
 * para sempre. Insight, pensamento e episódio real nunca são podados.
 */
import {
  addCandidateThought,
  applyInsightOp,
  createEpisodeNote,
  evolveEpisodeNote,
  invalidateIfSnapshotChanged,
  isInsightUsable,
  makeReflectionCache,
  rankCandidateThoughts,
  rankEpisodeNotesByHeat,
  rankInsights,
  recordEpisodeNoteAccess,
  setCandidateThoughtStatus,
  type CandidateThought,
  type EpisodeNote,
  type Insight,
  type ReflectionCache,
} from "./mentorReflection";

export type MentorFactKind =
  | "goal"
  | "preference"
  | "pattern"
  | "constraint"
  | "event";

export interface MentorFact {
  id?: number | string;
  kind: MentorFactKind;
  key: string;
  value: string;
  /** 0..1 — sobe quando o fato se confirma, desce quando fica parado. */
  confidence: number;
  /** "derived" (dado do app), "chat" (o aluno contou), "manual". */
  source: string;
  firstSeen: string;
  lastSeen: string;
  timesSeen: number;
  expiresAt?: string | null;
}

export interface UpsertResult {
  facts: MentorFact[];
  fact: MentorFact;
  action: "created" | "confirmed" | "contradicted" | "refreshed";
  previousValue?: string;
}

const DAY = 24 * 60 * 60 * 1000;
export const DECAY_DAYS = 30;
export const MIN_CONFIDENCE = 0.15;
const MAX_VALUE_LENGTH = 160;
const MAX_KEY_LENGTH = 64;

export const FACT_KINDS: MentorFactKind[] = [
  "goal",
  "preference",
  "pattern",
  "constraint",
  "event",
];

export function isFactKind(value: unknown): value is MentorFactKind {
  return typeof value === "string" && (FACT_KINDS as string[]).includes(value);
}

/** Chave estável: minúscula, sem acento, sem espaço. */
export function normalizeFactKey(key: string): string {
  return (key ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_KEY_LENGTH);
}

export function normalizeFactValue(value: string): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_VALUE_LENGTH);
}

export function clampConfidence(value: unknown, fallback = 0.6): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(1, numeric));
}

function normalizeDate(value: unknown, fallbackMs: number): string {
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

/** Comparação de valor: sem acento, sem caixa, sem pontuação final. */
function sameValue(a: string, b: string): boolean {
  const norm = (value: string) => normalizeFactKey(value).replace(/_/g, "");
  return norm(a) === norm(b) && norm(a).length > 0;
}

/**
 * Grava ou confirma um fato.
 *
 * - mesmo kind+key e mesmo valor → confirma (timesSeen++, confidence sobe);
 * - mesmo kind+key e valor diferente → contradição: **o mais recente vence**,
 *   o valor antigo é descartado e devolvido em `previousValue`;
 * - kind+key novo → cria.
 */
export function upsertFact(
  facts: MentorFact[],
  incoming: Partial<MentorFact> & {
    kind: MentorFactKind;
    key: string;
    value: string;
  },
  now: number = Date.now(),
): UpsertResult {
  const nowIso = new Date(now).toISOString();
  const list = Array.isArray(facts) ? [...facts] : [];
  const kind = incoming.kind;
  const key = normalizeFactKey(incoming.key);
  const value = normalizeFactValue(incoming.value);
  const confidence = clampConfidence(incoming.confidence, 0.6);

  const base: MentorFact = {
    ...incoming,
    kind,
    key,
    value,
    confidence,
    source: incoming.source ?? "derived",
    firstSeen: normalizeDate(incoming.firstSeen, now),
    lastSeen: normalizeDate(incoming.lastSeen, now),
    timesSeen: Math.max(1, Math.round(incoming.timesSeen ?? 1)),
    expiresAt: incoming.expiresAt ?? null,
  };

  const index = list.findIndex(
    (fact) => fact.kind === kind && normalizeFactKey(fact.key) === key,
  );

  if (index === -1) {
    list.push(base);
    return { facts: list, fact: base, action: "created" };
  }

  const current = list[index];
  if (current.source === "user" && incoming.source !== "user") {
    return { facts: list, fact: current, action: "refreshed" };
  }

  if (sameValue(current.value, value)) {
    const confirmed: MentorFact = {
      ...current,
      value,
      lastSeen: nowIso,
      timesSeen: current.timesSeen + 1,
      // Confirmação recente reanima a confiança, sem estourar 1.
      confidence: clampConfidence(
        Math.max(current.confidence, confidence) + 0.05,
        0.6,
      ),
      source: incoming.source ?? current.source,
      expiresAt: incoming.expiresAt ?? null,
    };
    list[index] = confirmed;
    return { facts: list, fact: confirmed, action: "confirmed" };
  }

  const incomingLastSeen = base.lastSeen;
  const currentLastSeen = normalizeDate(current.lastSeen, 0);

  // Contradição: vence o mais recente. Se o que chegou é mais antigo, o fato
  // atual é apenas "refrescado" (não sobrescreve história com dado velho).
  if (incomingLastSeen < currentLastSeen) {
    const refreshed: MentorFact = { ...current, lastSeen: currentLastSeen };
    list[index] = refreshed;
    return {
      facts: list,
      fact: refreshed,
      action: "refreshed",
      previousValue: value,
    };
  }

  const contradicted: MentorFact = {
    ...base,
    id: current.id,
    firstSeen: current.firstSeen,
    timesSeen: 1,
    confidence: clampConfidence(confidence),
  };
  list[index] = contradicted;
  return {
    facts: list,
    fact: contradicted,
    action: "contradicted",
    previousValue: current.value,
  };
}

/**
 * Decaimento: fato não confirmado em 30 dias perde vezes visto e confiança.
 * Sem confiança suficiente, sai da memória. Roda por leitura, é idempotente
 * no mesmo dia (o `lastSeen` só muda quando há confirmação).
 */
export function decayFacts(
  facts: MentorFact[],
  now: number = Date.now(),
  options: { decayDays?: number; minConfidence?: number } = {},
): MentorFact[] {
  const decayDays = options.decayDays ?? DECAY_DAYS;
  const minConfidence = options.minConfidence ?? MIN_CONFIDENCE;
  const limit = now - decayDays * DAY;

  return (Array.isArray(facts) ? facts : [])
    .map((fact) => {
      // Forma de tratamento pedida pelo aluno não decai: só outro pedido muda.
      if (normalizeFactKey(fact.key) === "forma_de_tratamento") return fact;
      const lastSeen = new Date(fact.lastSeen).getTime();
      if (!Number.isFinite(lastSeen) || lastSeen > limit) return fact;

      const years = Math.max(
        1,
        Math.floor((limit - lastSeen) / (decayDays * DAY)) + 1,
      );
      const timesSeen = Math.max(0, Math.round(fact.timesSeen) - years);
      const confidence = clampConfidence(
        Math.round(fact.confidence * Math.pow(0.8, years) * 100) / 100,
        0,
      );
      return { ...fact, timesSeen, confidence };
    })
    .filter((fact) => fact.timesSeen > 0 && fact.confidence >= minConfidence);
}

/** Fatos válidos agora (respeita `expiresAt`). */
export function activeFacts(
  facts: MentorFact[],
  now: number = Date.now(),
): MentorFact[] {
  return (Array.isArray(facts) ? facts : []).filter((fact) => {
    if (!fact.expiresAt) return true;
    const expires = new Date(fact.expiresAt).getTime();
    return !Number.isFinite(expires) || expires > now;
  });
}

export const RECADO_REPLY_FACT_DAYS = 7;

/**
 * Resposta do aluno a um recado vira fato durável de 7 dias.
 *
 * Chave idempotente por recado: responder de novo ao mesmo recado contradiz e
 * o mais recente vence. Sem tabela, coluna ou migração nova.
 */
export function factFromRecadoReply(input: {
  reply: string;
  recadoMessageId: number | string;
  now?: number;
}): Partial<MentorFact> & { kind: "event"; key: string; value: string } {
  const now = input.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  return {
    kind: "event",
    key: `resposta_recado_${String(input.recadoMessageId ?? "").trim()}`,
    value: normalizeFactValue(input.reply ?? ""),
    confidence: 0.6,
    source: "chat",
    firstSeen: nowIso,
    lastSeen: nowIso,
    timesSeen: 1,
    expiresAt: new Date(now + RECADO_REPLY_FACT_DAYS * DAY).toISOString(),
  };
}

/** Assinatura da memória, para o contextHash do recado. */
export function factsSignature(facts: MentorFact[]): string {
  return (Array.isArray(facts) ? facts : [])
    .map((fact) => `${fact.kind}:${normalizeFactKey(fact.key)}=${fact.value}`)
    .sort()
    .join("|");
}

/** Linhas de memória para o prompt (top N por confiança e recência). */
export function factsToPromptLines(
  facts: MentorFact[],
  limit = 12,
  now: number = Date.now(),
): string[] {
  return activeFacts(facts, now)
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
    })
    .slice(0, limit)
    .map(
      (fact) =>
        `- [${fact.kind}] ${fact.key}: ${fact.value} (visto ${fact.timesSeen}x, confiança ${Math.round(
          fact.confidence * 100,
        )}%)`,
    );
}

/** Cards do painel "O que eu lembro de você". */
export function factsToCards(
  facts: MentorFact[],
  now: number = Date.now(),
): Array<{
  id?: number | string;
  kind: MentorFactKind;
  key: string;
  label: string;
  value: string;
  since: string;
  timesSeen: number;
  confidence: number;
}> {
  const labels: Record<MentorFactKind, string> = {
    goal: "Objetivo",
    preference: "Preferência",
    pattern: "Padrão de estudo",
    constraint: "Restrição",
    event: "Acontecimento",
  };
  return activeFacts(facts, now)
    .sort(
      (a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime(),
    )
    .map((fact) => ({
      id: fact.id,
      kind: fact.kind,
      key: fact.key,
      label: labels[fact.kind] ?? fact.kind,
      value: fact.value,
      since: fact.firstSeen,
      timesSeen: fact.timesSeen,
      confidence: fact.confidence,
    }));
}

export interface MentorDerivedInput {
  weakDisciplines?: Array<{
    name: string;
    accuracy?: number;
    questionsResolved?: number;
  }>;
  recentErrors?: Array<{
    discipline?: string;
    topic?: string;
    count?: number;
    total?: number;
  }>;
  daysWithoutStudy?: number;
  minutesByDiscipline?: Array<{ name: string; minutes: number }>;
  daysToExam?: number;
  examName?: string;
}

/**
 * Fatos que saem dos próprios dados do app, sem gastar token: erro repetido,
 * dias parados, tempo por matéria, disciplina fraca e prova próxima.
 */
export function extractDerivedFacts(
  input: MentorDerivedInput,
  now: number = Date.now(),
): Array<
  Partial<MentorFact> & { kind: MentorFactKind; key: string; value: string }
> {
  const derived: Array<
    Partial<MentorFact> & { kind: MentorFactKind; key: string; value: string }
  > = [];
  const data = input ?? {};

  for (const discipline of data.weakDisciplines ?? []) {
    if (!discipline.name || discipline.accuracy == null) continue;
    if (discipline.accuracy >= 65) continue;
    if ((discipline.questionsResolved ?? 0) < 10) continue;
    derived.push({
      kind: "pattern",
      key: `weak_discipline:${normalizeFactKey(discipline.name)}`,
      value: `${discipline.name}: ${discipline.accuracy}% de acerto em ${discipline.questionsResolved} questões`,
      confidence: Math.min(0.9, 0.5 + ((65 - discipline.accuracy) / 100) * 2),
      source: "derived",
    });
  }

  for (const error of data.recentErrors ?? []) {
    const where = error.topic ?? error.discipline;
    if (!where) continue;
    if ((error.count ?? 0) < 3) continue;
    const total = error.total != null ? ` de ${error.total}` : "";
    derived.push({
      kind: "pattern",
      key: `error_topic:${normalizeFactKey(where)}`,
      value: `${where}: ${error.count} erros${total} nas últimas questões`,
      confidence: 0.75,
      source: "derived",
    });
  }

  if ((data.daysWithoutStudy ?? 0) >= 3) {
    derived.push({
      kind: "pattern",
      key: "idle_days",
      value: `${data.daysWithoutStudy} dias sem estudar`,
      confidence: 0.7,
      source: "derived",
    });
  }

  const byTime = [...(data.minutesByDiscipline ?? [])].sort(
    (a, b) => b.minutes - a.minutes,
  );
  if (byTime[0] && byTime[0].minutes > 0) {
    derived.push({
      kind: "preference",
      key: "most_studied_discipline",
      value: `${byTime[0].name} é onde você passa mais tempo (${byTime[0].minutes} min)`,
      confidence: 0.6,
      source: "derived",
    });
  }

  if (
    data.daysToExam != null &&
    data.daysToExam >= 0 &&
    data.daysToExam <= 60
  ) {
    const label = data.examName ? ` (${data.examName})` : "";
    derived.push({
      kind: "event",
      key: "exam_soon",
      value: `prova em ${data.daysToExam} dias${label}`,
      confidence: 0.95,
      source: "derived",
      expiresAt: new Date(now + data.daysToExam * DAY).toISOString(),
    });
  }

  return derived;
}

/**
 * O modelo só complementa o que não dá para inferir dos dados: objetivo,
 * preferência e restrição contadas pelo aluno. Tudo é validado antes de
 * virar memória — JSON solto, texto vazio ou kind inventado não passam.
 */
export function declaredStudyPreference(message: string): Omit<MentorFact, "id"> | null {
  const text = message.trim().replace(/[.!]$/, "");
  if (text.length > 150 || /[?,;:\n]/.test(text)) return null;
  const match = /^(?:eu\s+)?(?:prefiro|gosto de|rendo melhor quando)\s+(estud[oa][r]?\s+.+)$/i.exec(text);
  if (!match) return null;
  const now = new Date().toISOString();
  return {
    kind: "preference", key: "preferencia-de-estudo", value: match[1],
    confidence: 1, source: "user", firstSeen: now, lastSeen: now, timesSeen: 1,
  };
}

export function parseModelFacts(
  raw: unknown,
  now: number = Date.now(),
  source = "chat",
): MentorFact[] {
  let parsed: unknown = raw;

  if (typeof raw === "string") {
    const clean = raw
      .replace(/```json\s?([\s\S]*?)```/g, "$1")
      .replace(/```\s?([\s\S]*?)```/g, "$1")
      .trim();
    if (!clean) return [];
    try {
      parsed = JSON.parse(clean);
    } catch {
      return [];
    }
  }

  const container = parsed as { facts?: unknown };
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(container?.facts)
      ? container.facts
      : [];

  const allowed: MentorFactKind[] = [
    "goal",
    "preference",
    "constraint",
    "event",
  ];
  const result: MentorFact[] = [];

  for (const item of list.slice(0, 8)) {
    const candidate = item as Partial<MentorFact>;
    if (!candidate || typeof candidate !== "object") continue;
    if (!isFactKind(candidate.kind)) continue;
    // Fato de desempenho é sempre derivado dos dados, nunca inventado pelo modelo.
    if (!allowed.includes(candidate.kind)) continue;
    if (
      typeof candidate.key !== "string" ||
      typeof candidate.value !== "string"
    )
      continue;
    const key = normalizeFactKey(candidate.key);
    const value = normalizeFactValue(candidate.value);
    if (key.length < 3 || value.length < 3) continue;
    const nowIso = new Date(now).toISOString();
    result.push({
      kind: candidate.kind,
      key,
      value,
      confidence: clampConfidence(candidate.confidence, 0.65),
      source,
      firstSeen: nowIso,
      lastSeen: nowIso,
      timesSeen: 1,
      expiresAt: null,
    });
  }

  return result;
}

/** Aplica uma lista de fatos na memória atual, em ordem, devolvendo o estado. */
export function mergeFacts(
  current: MentorFact[],
  incoming: Array<
    Partial<MentorFact> & { kind: MentorFactKind; key: string; value: string }
  >,
  now: number = Date.now(),
): MentorFact[] {
  let state = Array.isArray(current) ? [...current] : [];
  for (const fact of incoming ?? []) {
    if (!fact?.kind || !fact.key || !fact.value) continue;
    state = upsertFact(state, fact, now).facts;
  }
  return state;
}

// Forma de tratamento (sem apelido/vocativo inventado)
//
// Regra geral: o Mentor fala direto com o aluno, em segunda pessoa, sem
// vocativo. Apelido, título, profissão ou nome só entram como vocativo se o
// aluno pedir explicitamente ("me chama de X"). O pedido vira fato durável de
// preferência (mesma persistência servidor/Dexie e mesmo merge dos demais
// fatos); remover grava "sem vocativo" em vez de apagar, para um fato antigo
// vindo de outro aparelho não ressuscitar a forma recusada.

export const MENTOR_ADDRESS_FACT_KEY = "forma_de_tratamento";
const MENTOR_ADDRESS_NONE_VALUE = "sem vocativo";

export type MentorAddressRequest =
  | { type: "set"; name: string; standalone: boolean }
  | { type: "clear"; rejected?: string; standalone: boolean };

type MentorAddressRequestCore =
  | { type: "set"; name: string }
  | { type: "clear"; rejected?: string };

/** Vocativos que o Mentor nunca inventa; só valem se o aluno pedir essa forma. */
export const MENTOR_INVENTED_VOCATIVES: string[] = [
  "futuro aprovado",
  "futura aprovada",
  "meu amigo",
  "minha amiga",
  "caro aluno",
  "cara aluna",
  "querido aluno",
  "querida aluna",
  "arquiteto",
  "arquiteta",
  "campeão",
  "campeã",
  "guerreiro",
  "guerreira",
  "mestre",
  "chefe",
  "fera",
  "herói",
  "heroína",
  "vencedor",
  "vencedora",
  "lutador",
  "lutadora",
  "parceiro",
  "parceira",
  "concurseiro",
  "concurseira",
];

function normalizeAddressWord(value: string): string {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

const ADDRESS_STOP_WORDS = new Set([
  "volta",
  "atencao",
  "aqui",
  "depois",
  "amanha",
  "hoje",
  "agora",
  "madrugada",
  "cedo",
  "tarde",
  "noite",
  "qualquer",
  "coisa",
  "nada",
  "isso",
  "assim",
  "desse",
  "dessa",
  "jeito",
  "pelo",
  "pela",
  "nome",
  "apelido",
  "vocativo",
  "titulo",
  "quando",
  "porque",
  "pra",
  "para",
  "urgente",
  "rapido",
  "logo",
  "sempre",
  "nunca",
  "voce",
  "vc",
  "ele",
  "ela",
  "eles",
  "elas",
  "quem",
  "que",
]);

const ADDRESS_CONNECTORS = new Set(["de", "da", "do", "das", "dos", "e"]);

/** Extrai a forma pedida do trecho após "de/por", cortando a frase seguinte. */
function cleanAddressName(raw: string): string | null {
  const cut = (raw ?? "")
    .split(
      /\s+(?:por favor|obrigad[oa]|valeu|quando|porque|pra|para|tá|ta|ok|beleza|entendeu|combinado)\b|\s+e\s+(?:me|n[ãa]o|fala|responde|ajuda|explica|mostra|manda|envia|lembra|avisa|cancela|repete|conta|resume|diz|escreve|pergunta|chama)\b/i,
    )[0]
    .replace(/^["'“”‘’\s]+|["'“”‘’\s.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cut || cut.length > 40) return null;
  const tokens = cut.split(" ");
  if (tokens.length > 3) return null;
  for (const [index, token] of tokens.entries()) {
    if (!/^[\p{L}][\p{L}'-]*$/u.test(token)) return null;
    const normalized = normalizeAddressWord(token);
    const isConnector =
      index > 0 &&
      index < tokens.length - 1 &&
      ADDRESS_CONNECTORS.has(normalized);
    if (!isConnector && ADDRESS_STOP_WORDS.has(normalized)) return null;
  }
  if (ADDRESS_CONNECTORS.has(normalizeAddressWord(tokens[0]))) return null;
  return cut;
}

const ADDRESS_SET_PATTERN =
  /(?:^|[.!?;]\s*|,\s*|\s+e\s+|\s+tamb[ée]m\s+|\s+agora\s+)(?:(?:oi|olá|mentor|então|entao|aí|ai|por favor),?\s+)?(?:(?:pode|podes|consegue|quero que(?:\s+voc[êe]|\s+vc)?|prefiro que(?:\s+voc[êe]|\s+vc)?|a partir de agora,?|de agora em diante,?|doravante,?)\s+)?(?:me\s+cham(?:a|e|ar)|chama-me|me\s+trat(?:a|e|ar))\s+(?:só\s+)?(?:de|por)\s+["'“]?([^.!?;,\n]+)|\b(?:prefiro|quero)\s+ser\s+chamad[oa]\s+de\s+["'“]?([^.!?;,\n]+)/gi;

const ADDRESS_CLEAR_PATTERN =
  /(?:^|[.!?;]\s*|,\s*|\s+e\s+|\s+tamb[ée]m\s+|\s+agora\s+)(?:(?:oi|olá|mentor|então|entao|aí|ai|por favor),?\s+)?(?:(?:n[ãa]o|nunca)\s+(?:quero que(?:\s+voc[êe]|\s+vc)?\s+)?|par(?:a|e|ar)\s+de\s+)(?:me\s+cham(?:a|e|ar)|chama-me|me\s+trat(?:a|e|ar))\s+(?:só\s+)?(?:de|por)\s+["'“]?([^.!?;,\n]+)|\bn[ãa]o\s+quero\s+ser\s+chamad[oa]\s+de\s+["'“]?([^.!?;,\n]+)/gi;

const ADDRESS_CLEAR_GENERIC_PATTERN =
  /\b(?:sem|nada de|n[ãa]o\s+(?:quero|usa|use|precisa(?:\s+de)?))\s+(?:apelidos?|vocativos?|t[íi]tulos?)\b|\bfala comigo sem\s+(?:apelidos?|vocativos?)\b|\bn[ãa]o\s+me\s+cham(?:a|e)\s+de\s+nada\b/gi;

const ADDRESS_FILLER =
  /\b(?:por favor|obrigad[oa]|valeu|ok|tá|ta|beleza|entendeu|certo|combinado|e|mas|então|entao)\b/gi;

function isStandaloneAddressRequest(text: string, matched: string): boolean {
  const remainder = text
    .replace(matched, " ")
    .replace(ADDRESS_FILLER, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return remainder.length === 0;
}

/**
 * Pedido explícito de forma de tratamento na fala do aluno, ou null.
 *
 * Composicional: "pode me chamar de X", "quero que me chame de X",
 * "não me chama de Y, me chama de X" (o pedido mais recente na frase vence),
 * "para de me chamar de Y", "sem apelido". Não casa "me chama de volta",
 * "me chama de madrugada" nem nome citado como conteúdo de estudo.
 */
export function parseMentorAddressRequest(
  message: string,
): MentorAddressRequest | null {
  const text = (message ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;

  type Hit = {
    index: number;
    matched: string;
    /** Sobra da captura além da forma pedida: outra oração na mesma frase. */
    excess: string;
    request: MentorAddressRequestCore;
  };
  const hits: Hit[] = [];

  for (const match of text.matchAll(ADDRESS_SET_PATTERN)) {
    const name = cleanAddressName(match[1] ?? match[2] ?? "");
    if (!name) continue;
    hits.push({
      index: match.index ?? 0,
      matched: match[0],
      excess: (match[1] ?? match[2] ?? "").replace(name, " "),
      request: { type: "set", name },
    });
  }
  for (const match of text.matchAll(ADDRESS_CLEAR_PATTERN)) {
    const rawRejected = match[1] ?? match[2] ?? "";
    const rejected = cleanAddressName(rawRejected) ?? undefined;
    // "não me chama de madrugada" é horário, não forma de tratamento.
    if (!rejected && !/apelidos?|vocativos?/i.test(rawRejected)) continue;
    hits.push({
      index: match.index ?? 0,
      matched: match[0],
      excess: rejected ? rawRejected.replace(rejected, " ") : "",
      request: { type: "clear", rejected },
    });
  }
  for (const match of text.matchAll(ADDRESS_CLEAR_GENERIC_PATTERN)) {
    hits.push({
      index: match.index ?? 0,
      matched: match[0],
      excess: "",
      request: { type: "clear" },
    });
  }
  if (hits.length === 0) return null;

  hits.sort((a, b) => a.index - b.index);
  const last = hits[hits.length - 1];
  const rest = hits.reduce(
    (acc, hit) => `${acc.replace(hit.matched, " ")} ${hit.excess}`,
    text,
  );
  const standalone = isStandaloneAddressRequest(rest, "");
  return { ...last.request, standalone } as MentorAddressRequest;
}

/** Fato durável do pedido; remoção grava a sentinela, não apaga o fato. */
export function factFromAddressRequest(
  request: MentorAddressRequest,
  now: number = Date.now(),
): Partial<MentorFact> & { kind: "preference"; key: string; value: string } {
  const nowIso = new Date(now).toISOString();
  return {
    kind: "preference",
    key: MENTOR_ADDRESS_FACT_KEY,
    value:
      request.type === "set"
        ? `chamar de ${request.name}`
        : MENTOR_ADDRESS_NONE_VALUE,
    confidence: 1,
    source: "chat",
    firstSeen: nowIso,
    lastSeen: nowIso,
    timesSeen: 1,
    expiresAt: null,
  };
}

/** Forma pedida pelo aluno, ou null para segunda pessoa direta sem vocativo. */
export function mentorAddressFromFacts(
  facts: Array<{
    kind: string;
    key: string;
    value: string;
    lastSeen?: string;
  }>,
): string | null {
  const candidates = (Array.isArray(facts) ? facts : [])
    .filter(
      (fact) =>
        fact.kind === "preference" &&
        normalizeFactKey(fact.key) === MENTOR_ADDRESS_FACT_KEY,
    )
    .sort((a, b) =>
      String(b.lastSeen ?? "").localeCompare(String(a.lastSeen ?? "")),
    );
  const value = candidates[0]?.value ?? "";
  const match = /^chamar de\s+(.+)$/i.exec(value.trim());
  if (!match) return null;
  return cleanAddressName(match[1]);
}

/** Bloco de prompt com a regra; entra no chat e nos recados proativos. */
export function mentorAddressPromptBlock(address: string | null): string {
  if (address) {
    return `FORMA DE TRATAMENTO (obrigatória): o aluno pediu explicitamente para ser chamado de "${address}". Use essa forma como vocativo quando fizer sentido, sem inventar apelido, título, profissão ou outra forma para se dirigir a ele.`;
  }
  return "FORMA DE TRATAMENTO (obrigatória): fale direto com o aluno, em segunda pessoa, sem vocativo. Não use apelido, título, profissão, cargo ou nome para se dirigir a ele, mesmo que esses dados apareçam no contexto ou na memória; só uma forma pedida explicitamente pelo aluno pode ser usada como vocativo.";
}

/** Confirmação determinística de pedido isolado, sem gastar chamada de IA. */
export function mentorAddressAck(request: MentorAddressRequest): string {
  return request.type === "set"
    ? `Certo, chamo você de ${request.name}.`
    : "Certo, falo com você sem vocativo.";
}

function vocativeAlternation(): string {
  return [...MENTOR_INVENTED_VOCATIVES]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
}

/**
 * Vocativos inventados em posição de vocativo no texto dirigido ao aluno.
 * A forma pedida explicitamente é isenta; uso como conteúdo de estudo
 * ("o arquiteto de software projeta...") não casa, porque exige pontuação
 * de vocativo colada na palavra.
 */
export function findInventedVocatives(
  text: string,
  address: string | null = null,
): string[] {
  if (!text) return [];
  const words = vocativeAlternation();
  const patterns = [
    new RegExp(`(?:^|[.!?]\\s+)(${words})\\s*[,!]`, "gi"),
    new RegExp(`\\b(?:olá|oi|e aí)\\s*[,!]?\\s+(${words})\\s*[,!]`, "gi"),
    new RegExp(`,\\s+(${words})\\s*[.!?]?\\s*$`, "gi"),
  ];
  const preferred = address ? normalizeAddressWord(address) : null;
  const hits: string[] = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const found = match[1];
      if (preferred && normalizeAddressWord(found) === preferred) continue;
      hits.push(found);
    }
  }
  return Array.from(new Set(hits));
}

/** Remove vocativo inventado da abertura da resposta do chat, se houver. */
export function stripInventedVocative(
  text: string,
  address: string | null = null,
): string {
  const clean = text ?? "";
  const words = vocativeAlternation();
  const greeting = new RegExp(
    `^(\\s*(?:olá|oi|e aí))\\s*[,!]?\\s+(${words})\\s*[,!]\\s+`,
    "i",
  );
  const opening = new RegExp(`^\\s*(${words})\\s*[,!]\\s+`, "i");
  const preferred = address ? normalizeAddressWord(address) : null;
  const exempt = (found: string) =>
    preferred != null && normalizeAddressWord(found) === preferred;

  const greetingMatch = greeting.exec(clean);
  if (greetingMatch && !exempt(greetingMatch[2])) {
    const rest = clean.slice(greetingMatch[0].length);
    return `${greetingMatch[1].trim()}! ${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
  }
  const openingMatch = opening.exec(clean);
  if (openingMatch && !exempt(openingMatch[1])) {
    const rest = clean.slice(openingMatch[0].length);
    return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
  }
  return clean;
}

/* ================================================================== */
/* Reflexão ligada aos dados reais (A10, C2, C3, C4, C5, C6, C7, C10) */
/* ================================================================== */

/**
 * Evento real normalizado, vindo das coleções que o app já tem
 * (`questionErrors`, `questionAttempts`, `revisions`, `mockExams`).
 * É a unidade de episódio: cada evento vira uma nota de episódio (C2),
 * alimenta pensamento candidato (A10) e, quando é erro/acerto em tópico,
 * vota em insight com fonte (C5) e entra na validação retida (C6).
 */
export type ReflectionEventKind =
  | "question_error"
  | "question_attempt"
  | "revision_overdue"
  | "mock_exam";

export interface ReflectionSourceEvent {
  /** Id estável e idempotente: reingerir o mesmo evento não duplica nada. */
  id: string;
  kind: ReflectionEventKind;
  /** Quando o fato aconteceu (tempo válido), em ms. */
  at: number;
  topic: string | null;
  discipline: string | null;
  /** Causa do erro registrada pelo aluno/app, quando existe. */
  errorKind: string | null;
  /** true = acerto, false = erro, null = não se aplica (revisão/simulado). */
  correct: boolean | null;
  /** Atraso em dias; num agregado de revisões, o atraso MÁXIMO do tópico. */
  overdueDays: number | null;
  scorePct: number | null;
  /**
   * Revisões vencidas agregadas neste episódio (só `revision_overdue`):
   * backlog de milhares vira UM episódio por tópico com contagem e atraso
   * máximo, nunca uma nota por revisão. Ausente/1 = episódio individual.
   */
  aggregateCount?: number | null;
  /** Descrição composta só dos dados do episódio; vira o bruto da nota. */
  text: string;
}

/**
 * Janela de ligações entre episódios do mesmo tópico (C2): a nota nova
 * liga aos episódios mais recentes do tópico e eles ligam de volta, sempre
 * dentro desta janela. Ligação tudo-com-tudo é quadrática em armazenamento
 * e em ingestão (9.376 revisões/62 tópicos travavam >60s); a janela mantém
 * o grafo navegável e o heat (log das ligações) sem crescer sem limite.
 */
export const REFLECTION_MAX_LINKED_EPISODES = 12;

/**
 * Teto de retratos agregados de revisão vencida guardados por tópico.
 * O retrato é foto do backlog na leitura (contagem + atraso máximo): o
 * atraso máximo sobe 1 por dia mesmo sem nada mudar no estudo, então
 * guardar cada foto é crescimento linear para sempre (62 tópicos =
 * +62 notas/dia). Fica só o retrato mais recente por tópico; os anteriores
 * viram o resumo abaixo. Não é freio nem esquecimento de insight: episódio
 * real, insight e pensamento continuam inteiros, e o resumo preserva a
 * tendência do backlog (desde quando, pico, retrato anterior).
 */
export const REFLECTION_AGGREGATE_SNAPSHOTS_KEPT_PER_TOPIC = 1;

/** Histórico resumido dos retratos agregados já compactados de um tópico. */
export interface ReflectionAggregateSummary {
  /** Retratos da série já representados, incluindo o atual. */
  snapshots: number;
  /** Primeira leitura da série (ms). */
  firstSeenAt: number;
  /** Leitura do retrato atual (ms). */
  lastSeenAt: number;
  /** Revisões vencidas do tópico na primeira leitura. */
  firstCount: number;
  /** Revisões vencidas no retrato imediatamente anterior, se houve. */
  previousCount: number | null;
  /** Maior backlog já visto no tópico. */
  peakCount: number;
  /** Maior atraso máximo já visto no tópico, em dias. */
  peakOverdueDays: number;
}

/** Nota de episódio com validade bi-temporal local (C3, sem graph DB). */
export interface BitemporalEpisodeNote extends EpisodeNote {
  /** Tempo válido: quando o episódio valeu (o próprio instante do fato). */
  validFrom: number;
  /** Fim da validade; episódio histórico não expira, fica null. */
  validTo: number | null;
  /** Tempo de registro: quando a reflexão ingeriu o episódio. */
  recordedAt: number;
  /**
   * Só no retrato agregado de revisão vencida que já compactou retratos
   * anteriores do mesmo tópico: o histórico resumido da série.
   */
  aggregateSummary?: ReflectionAggregateSummary;
}

/**
 * Insight com validade bi-temporal e substituição (C3 + C10): substituído
 * ou refutado sai do conjunto ativo (`validTo` fechado), mas continua
 * consultável no histórico e na consulta "o que valia em T".
 */
export interface BitemporalInsight extends Insight {
  validFrom: number;
  validTo: number | null;
  recordedAt: number;
  /** Insight que substituiu este, quando houve substituição. */
  supersededBy: string | null;
  /** Insight que este substituiu, quando nasceu como substituto. */
  supersedes: string | null;
}

/** Pré-computação da reflexão, versionada por hash do snapshot (C7). */
export interface ReflectionDigest {
  lines: string[];
  activeInsightIds: string[];
  usableInsightIds: string[];
  topNoteIds: string[];
  topThoughtIds: string[];
  counts: {
    notes: number;
    insights: number;
    activeInsights: number;
    thoughtsPending: number;
  };
}

export interface MentorReflectionState {
  version: 1;
  notes: BitemporalEpisodeNote[];
  insights: BitemporalInsight[];
  thoughts: CandidateThought[];
  /** Ids de eventos já ingeridos: a ingestão é idempotente por construção. */
  ingestedEventIds: string[];
  cache: ReflectionCache<ReflectionDigest> | null;
  updatedAt: number;
}

export function emptyReflectionState(now: number): MentorReflectionState {
  return {
    version: 1,
    notes: [],
    insights: [],
    thoughts: [],
    ingestedEventIds: [],
    cache: null,
    updatedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* Dados reais -> eventos (formas estruturais das coleções do app)     */
/* ------------------------------------------------------------------ */

export interface ReflectionRealData {
  questionErrors?: Array<{
    id: number | string;
    topicId?: number | null;
    disciplineId?: number | null;
    questionId?: string | null;
    cause?: string | null;
    errorOrigin?: string | null;
    statement?: string | null;
    reviewState?: string | null;
    lastRetestAt?: string | null;
    lastRetestResult?: string | null;
    createdAt?: string | number | null;
  }>;
  questionAttempts?: Array<{
    id: number | string;
    topicId?: number | null;
    disciplineId?: number | null;
    questionId?: string | null;
    correct?: boolean | null;
    answered?: boolean | null;
    browserLabel?: string | null;
    browserDiscipline?: string | null;
    createdAt?: string | number | null;
  }>;
  revisions?: Array<{
    id: number | string;
    topicId?: number | null;
    scheduledDate?: string | null;
    completed?: boolean | null;
    ignored?: boolean | null;
    recallRating?: number | null;
    completedAt?: string | number | null;
    createdAt?: string | number | null;
  }>;
  mockExams?: Array<{
    id: number | string;
    name?: string | null;
    date?: string | number | null;
    correct?: number | null;
    wrong?: number | null;
    totalQuestions?: number | null;
    createdAt?: string | number | null;
  }>;
  topics?: Array<{ id: number; name: string; disciplineId?: number | null }>;
  disciplines?: Array<{ id: number; name: string }>;
}

function eventTime(
  value: string | number | null | undefined,
  fallback: number,
): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function snippet(text: string | null | undefined, limit = 140): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function reflectionWhere(
  topic: string | null,
  discipline: string | null,
): string {
  return (
    [discipline, topic].filter(Boolean).join(" / ") || "sem tópico classificado"
  );
}

/**
 * Agrega revisões vencidas por disciplina+tópico num único episódio com
 * contagem e atraso máximo. É a correção de escala da reflexão: o backlog
 * real (milhares de revisões vencidas em dezenas de tópicos) não pode virar
 * uma nota/pensamento/evidência por revisão — isso era quadrático na
 * ingestão e inchava o estado persistido.
 *
 * Identidade do agregado = tópico + contagem + atraso máximo: reler o
 * mesmo backlog no mesmo dia é idempotente (mesmo id, nada novo); backlog
 * que muda (concluiu, venceu mais, atrasou mais um dia) gera um retrato
 * novo, e a ingestão compacta o retrato anterior do mesmo tópico num
 * resumo (`compactReflectionAggregateSnapshots`) em vez de empilhar uma
 * nota por dia para sempre. O episódio é um retrato da leitura, então
 * `at` é o instante da leitura (`now`), não a data agendada mais antiga.
 * Evento já agregado entra pela contagem dele, sem duplicar: agregar de
 * novo devolve o mesmo episódio.
 */
export function aggregateRevisionOverdueEvents(
  events: ReflectionSourceEvent[],
  now: number,
): ReflectionSourceEvent[] {
  const groups = new Map<
    string,
    {
      topic: string | null;
      discipline: string | null;
      count: number;
      maxOverdueDays: number;
    }
  >();
  for (const event of events) {
    if (event.kind !== "revision_overdue") continue;
    const key = `${normalizeFactKey(event.discipline ?? "")}/${normalizeFactKey(
      event.topic ?? "",
    )}`;
    const count = Math.max(1, Math.round(event.aggregateCount ?? 1));
    const overdue = Math.max(0, Math.round(event.overdueDays ?? 0));
    const group = groups.get(key);
    if (group) {
      group.count += count;
      group.maxOverdueDays = Math.max(group.maxOverdueDays, overdue);
    } else {
      groups.set(key, {
        topic: event.topic,
        discipline: event.discipline,
        count,
        maxOverdueDays: overdue,
      });
    }
  }
  return [...groups.entries()].map(([key, group]) => ({
    id: `revision-overdue-agg:${key}:${group.count}:${group.maxOverdueDays}`,
    kind: "revision_overdue" as const,
    at: now,
    topic: group.topic,
    discipline: group.discipline,
    errorKind: null,
    correct: null,
    overdueDays: group.maxOverdueDays,
    scorePct: null,
    aggregateCount: group.count,
    text:
      `${group.count} revisão(ões) vencida(s) de ` +
      `${reflectionWhere(group.topic, group.discipline)}, ` +
      `atraso máximo de ${group.maxOverdueDays} dia(s) na leitura`,
  }));
}

/**
 * Chave do pensamento candidato de um evento (A10): tipo + tópico (+ causa
 * no erro, + acerto/erro na tentativa). É a mesma chave embutida no id do
 * pensamento (`thought:<chave>` ou `thought:<chave>:vN`), o que permite ao
 * store resolver pensamento de revisão cujo tópico saiu do backlog sem
 * depender dos ids de evidência (que mudam quando o agregado muda).
 */
export function reflectionThoughtKey(event: ReflectionSourceEvent): string {
  if (event.kind === "mock_exam") return "mock_exam:geral";
  const base = `${event.kind}:${normalizeFactKey(
    event.topic ?? event.discipline ?? "geral",
  )}`;
  if (event.kind === "question_error") {
    return `${base}:${normalizeFactKey(
      event.errorKind ?? "sem_causa_registrada",
    )}`;
  }
  if (event.kind === "question_attempt") {
    return `${base}:${event.correct ? "acerto" : "erro"}`;
  }
  return base;
}

/**
 * Normaliza as coleções reais em eventos de episódio, em ordem cronológica.
 *
 * - erro do caderno vira episódio de erro com a causa registrada; re-teste
 *   acertado do mesmo erro vira episódio de acerto (evidência de recuperação
 *   que contradiz o insight do tópico);
 * - tentativa errada cuja questão já está no caderno de erros não duplica o
 *   episódio (o erro é o registro mais rico do mesmo fato); tentativa
 *   acertada sempre entra, é a evidência contrária/recuperação;
 * - revisões abertas com data passada entram vencidas AGREGADAS por
 *   tópico (um episódio com contagem e atraso máximo, ver
 *   `aggregateRevisionOverdueEvents`) — backlog de milhares não vira
 *   milhares de episódios;
 * - simulado entra com o percentual de acerto quando há total.
 */
export function reflectionEventsFromRealData(
  data: ReflectionRealData,
  now: number,
): ReflectionSourceEvent[] {
  const topicById = new Map(
    (data.topics ?? []).map((topic) => [topic.id, topic]),
  );
  const disciplineById = new Map(
    (data.disciplines ?? []).map((discipline) => [
      discipline.id,
      discipline.name,
    ]),
  );
  const namesFor = (
    topicId: number | null | undefined,
    disciplineId: number | null | undefined,
  ): { topic: string | null; discipline: string | null } => {
    const topic = topicId != null ? topicById.get(topicId) : undefined;
    const discipline =
      (disciplineId != null ? disciplineById.get(disciplineId) : undefined) ??
      (topic?.disciplineId != null
        ? disciplineById.get(topic.disciplineId)
        : undefined) ??
      null;
    return { topic: topic?.name ?? null, discipline };
  };
  const where = (topic: string | null, discipline: string | null): string =>
    [discipline, topic].filter(Boolean).join(" / ") ||
    "sem tópico classificado";

  const events: ReflectionSourceEvent[] = [];
  const errorQuestionIds = new Set<string>();

  for (const error of data.questionErrors ?? []) {
    if (error.questionId) errorQuestionIds.add(String(error.questionId));
    const { topic, discipline } = namesFor(error.topicId, error.disciplineId);
    const errorKind = error.cause ?? error.errorOrigin ?? null;
    const at = eventTime(error.createdAt, now);
    events.push({
      id: `question-error:${error.id}`,
      kind: "question_error",
      at,
      topic,
      discipline,
      errorKind,
      correct: false,
      overdueDays: null,
      scorePct: null,
      text:
        `erro em ${where(topic, discipline)}` +
        (errorKind ? `, causa registrada: ${errorKind}` : "") +
        (snippet(error.statement) ? ` — ${snippet(error.statement)}` : ""),
    });
    if (error.lastRetestResult === "acertei" && error.lastRetestAt) {
      events.push({
        id: `question-error-retest:${error.id}:${error.lastRetestAt}`,
        kind: "question_attempt",
        at: eventTime(error.lastRetestAt, now),
        topic,
        discipline,
        errorKind: null,
        correct: true,
        overdueDays: null,
        scorePct: null,
        text: `re-teste acertado de erro anterior em ${where(topic, discipline)}`,
      });
    }
  }

  for (const attempt of data.questionAttempts ?? []) {
    if (attempt.answered === false || attempt.correct == null) continue;
    if (
      attempt.correct === false &&
      attempt.questionId &&
      errorQuestionIds.has(String(attempt.questionId))
    ) {
      continue;
    }
    const named = namesFor(attempt.topicId, attempt.disciplineId);
    const topic = named.topic ?? (attempt.browserLabel?.trim() || null);
    const discipline =
      named.discipline ?? (attempt.browserDiscipline?.trim() || null);
    events.push({
      id: `question-attempt:${attempt.id}`,
      kind: "question_attempt",
      at: eventTime(attempt.createdAt, now),
      topic,
      discipline,
      errorKind: null,
      correct: attempt.correct,
      overdueDays: null,
      scorePct: null,
      text: `${attempt.correct ? "acerto" : "erro"} em ${where(topic, discipline)}`,
    });
  }

  const overdueRevisions: ReflectionSourceEvent[] = [];
  for (const revision of data.revisions ?? []) {
    if (revision.completed || revision.ignored) continue;
    // sweep-ok: scheduledDate já é dia gravado (YYYY-MM-DD), não carimbo UTC
    const day = String(revision.scheduledDate ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const scheduledAt = new Date(`${day}T12:00:00`).getTime();
    if (!Number.isFinite(scheduledAt) || scheduledAt > now) continue;
    const { topic, discipline } = namesFor(revision.topicId, null);
    const overdueDays = Math.max(0, Math.floor((now - scheduledAt) / DAY));
    overdueRevisions.push({
      id: `revision-overdue:${revision.id}:${day}`,
      kind: "revision_overdue",
      at: scheduledAt,
      topic,
      discipline,
      errorKind: null,
      correct: null,
      overdueDays,
      scorePct: null,
      text:
        `revisão vencida de ${where(topic, discipline)}` +
        ` (agendada para ${day}, ${overdueDays} dia(s) de atraso na leitura)`,
    });
  }
  // Um episódio agregado por tópico, não um por revisão vencida.
  events.push(...aggregateRevisionOverdueEvents(overdueRevisions, now));

  for (const exam of data.mockExams ?? []) {
    const total = Number(exam.totalQuestions) || 0;
    const correct = Number(exam.correct) || 0;
    const scorePct = total > 0 ? Math.round((correct / total) * 100) : null;
    const name = exam.name?.trim() || "simulado";
    events.push({
      id: `mock-exam:${exam.id}`,
      kind: "mock_exam",
      at: eventTime(exam.date ?? exam.createdAt, now),
      topic: null,
      discipline: null,
      errorKind: null,
      correct: null,
      overdueDays: null,
      scorePct,
      text:
        `simulado ${name}` +
        (scorePct != null
          ? `: ${correct} de ${total} questões (${scorePct}%)`
          : ""),
    });
  }

  return events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/* ------------------------------------------------------------------ */
/* Compactação do retrato agregado de revisão vencida                  */
/* ------------------------------------------------------------------ */

/** Retrato agregado decomposto do id do episódio, ou null se não for um. */
export function parseRevisionAggregateEpisodeId(episodeId: string): {
  /** Série do retrato: disciplina/tópico normalizados. */
  seriesKey: string;
  count: number;
  overdueDays: number;
} | null {
  const match = /^revision-overdue-agg:(.+):(\d+):(\d+)$/.exec(episodeId ?? "");
  if (!match) return null;
  return {
    seriesKey: match[1],
    count: Number(match[2]),
    overdueDays: Number(match[3]),
  };
}

interface AggregateNoteEntry {
  note: BitemporalEpisodeNote;
  index: number;
  count: number;
  overdueDays: number;
}

/** Resumo da série a partir dos retratos dela, em ordem de leitura. */
function summarizeAggregateSeries(
  entries: AggregateNoteEntry[],
): ReflectionAggregateSummary {
  const sorted = [...entries].sort(
    (a, b) =>
      a.note.recordedAt - b.note.recordedAt ||
      a.note.validFrom - b.note.validFrom ||
      a.index - b.index,
  );
  let snapshots = 0;
  let firstSeenAt = Number.POSITIVE_INFINITY;
  let firstCount = sorted[0]?.count ?? 0;
  let lastSeenAt = 0;
  let peakCount = 0;
  let peakOverdueDays = 0;
  const countedEpisodeIds = new Set<string>();
  for (const entry of sorted) {
    const summary = entry.note.aggregateSummary;
    if (summary) {
      // O resumo já representa os retratos anteriores dele: o total da
      // série é pelo menos o que ele diz, nunca a soma com os retratos
      // que ele já compactou e que porventura ainda estejam na lista.
      snapshots = Math.max(snapshots, summary.snapshots);
      if (summary.firstSeenAt < firstSeenAt) {
        firstSeenAt = summary.firstSeenAt;
        firstCount = summary.firstCount;
      }
      peakCount = Math.max(peakCount, summary.peakCount);
      peakOverdueDays = Math.max(peakOverdueDays, summary.peakOverdueDays);
    } else if (!countedEpisodeIds.has(entry.note.raw.episodeId)) {
      snapshots += 1;
    }
    countedEpisodeIds.add(entry.note.raw.episodeId);
    if (entry.note.validFrom < firstSeenAt) {
      firstSeenAt = entry.note.validFrom;
      firstCount = entry.count;
    }
    lastSeenAt = Math.max(lastSeenAt, entry.note.validFrom);
    peakCount = Math.max(peakCount, entry.count);
    peakOverdueDays = Math.max(peakOverdueDays, entry.overdueDays);
  }
  const previous =
    sorted.length >= 2
      ? sorted[sorted.length - 2].count
      : (sorted[0]?.note.aggregateSummary?.previousCount ?? null);
  return {
    snapshots: Math.max(snapshots, 1),
    firstSeenAt: Number.isFinite(firstSeenAt)
      ? firstSeenAt
      : (sorted[0]?.note.validFrom ?? 0),
    lastSeenAt,
    firstCount,
    previousCount: previous,
    peakCount,
    peakOverdueDays,
  };
}

function remapEpisodeIds(
  ids: string[],
  successorByPrunedId: Map<string, string>,
): string[] {
  const seen = new Set<string>();
  const remapped: string[] = [];
  for (const id of ids) {
    const next = successorByPrunedId.get(id) ?? id;
    if (seen.has(next)) continue;
    seen.add(next);
    remapped.push(next);
  }
  return remapped;
}

function sameIdList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Compacta retratos agregados de revisão vencida: por tópico fica só o
 * retrato mais recente (`REFLECTION_AGGREGATE_SNAPSHOTS_KEPT_PER_TOPIC`),
 * com o histórico da série resumido em `aggregateSummary`. Os retratos
 * anteriores saem das notas, dos ids ingeridos e das referências
 * (ligações entre episódios, evidência de pensamento, fonte/validação de
 * insight apontam para o retrato sucessor da mesma série — nenhuma
 * referência fica pendurada e nenhum pensamento/insight perde a evidência
 * que o sustenta). Episódio real, insight e pensamento nunca são podados:
 * isto não é freio nem esquecimento, é não guardar a mesma foto do
 * backlog 30 vezes porque o atraso subiu 1 dia.
 *
 * Sem retrato duplicado devolve o MESMO estado (referência igual): quem
 * persiste compara e não regrava sem mudança. Estado antigo já inchado
 * (um retrato por tópico por dia) encolhe numa passada só.
 */
export function compactReflectionAggregateSnapshots(
  state: MentorReflectionState,
  now: number = state.updatedAt,
): {
  state: MentorReflectionState;
  /** Retratos anteriores podados nesta passada. */
  compactedSnapshots: number;
  prunedNoteIds: string[];
} {
  const series = new Map<string, AggregateNoteEntry[]>();
  state.notes.forEach((note, index) => {
    const parsed = parseRevisionAggregateEpisodeId(note.raw.episodeId);
    if (!parsed) return;
    const entry: AggregateNoteEntry = {
      note,
      index,
      count: parsed.count,
      overdueDays: parsed.overdueDays,
    };
    const group = series.get(parsed.seriesKey);
    if (group) group.push(entry);
    else series.set(parsed.seriesKey, [entry]);
  });

  const successorByPrunedId = new Map<string, string>();
  const summaryByKeptNoteIndex = new Map<number, ReflectionAggregateSummary>();
  // Heat da série (C4) não se perde na poda: acesso ao retrato de ontem
  // continua contando para o retrato de hoje do mesmo tópico.
  const heatByKeptNoteIndex = new Map<
    number,
    { accessCount: number; lastAccessedAt: number | null }
  >();
  const prunedNoteIndices = new Set<number>();
  const prunedNoteIds: string[] = [];
  for (const entries of series.values()) {
    if (entries.length <= REFLECTION_AGGREGATE_SNAPSHOTS_KEPT_PER_TOPIC) {
      continue;
    }
    const sorted = [...entries].sort(
      (a, b) =>
        a.note.recordedAt - b.note.recordedAt ||
        a.note.validFrom - b.note.validFrom ||
        a.index - b.index,
    );
    const kept = sorted[sorted.length - 1];
    summaryByKeptNoteIndex.set(kept.index, summarizeAggregateSeries(sorted));
    heatByKeptNoteIndex.set(kept.index, {
      accessCount: Math.max(
        ...sorted.map((entry) => entry.note.derived.accessCount),
      ),
      lastAccessedAt: sorted.reduce<number | null>(
        (latest, entry) =>
          entry.note.derived.lastAccessedAt == null
            ? latest
            : Math.max(latest ?? 0, entry.note.derived.lastAccessedAt),
        null,
      ),
    });
    for (const entry of sorted.slice(0, -1)) {
      prunedNoteIndices.add(entry.index);
      prunedNoteIds.push(entry.note.id);
      successorByPrunedId.set(
        entry.note.raw.episodeId,
        kept.note.raw.episodeId,
      );
    }
  }
  if (prunedNoteIndices.size === 0) {
    return { state, compactedSnapshots: 0, prunedNoteIds: [] };
  }

  const notes: BitemporalEpisodeNote[] = [];
  state.notes.forEach((note, index) => {
    if (prunedNoteIndices.has(index)) return;
    const summary = summaryByKeptNoteIndex.get(index);
    const linked = remapEpisodeIds(
      note.derived.linkedEpisodeIds,
      successorByPrunedId,
    )
      .filter((id) => id !== note.raw.episodeId)
      .slice(-REFLECTION_MAX_LINKED_EPISODES);
    if (!summary && sameIdList(linked, note.derived.linkedEpisodeIds)) {
      notes.push(note);
      return;
    }
    const heat = heatByKeptNoteIndex.get(index);
    notes.push({
      ...note,
      ...(summary ? { aggregateSummary: summary } : {}),
      derived: {
        ...note.derived,
        linkedEpisodeIds: linked,
        ...(heat
          ? {
              accessCount: heat.accessCount,
              lastAccessedAt: heat.lastAccessedAt,
            }
          : {}),
      },
    });
  });

  const thoughts = state.thoughts.map((thought) => {
    const evidenceIds = remapEpisodeIds(
      thought.evidenceIds,
      successorByPrunedId,
    );
    return sameIdList(evidenceIds, thought.evidenceIds)
      ? thought
      : { ...thought, evidenceIds };
  });

  const insights = state.insights.map((insight) => {
    const sourceEpisodeIds = remapEpisodeIds(
      insight.sourceEpisodeIds,
      successorByPrunedId,
    );
    const heldOut = insight.validation
      ? remapEpisodeIds(
          insight.validation.heldOutEpisodeIds,
          successorByPrunedId,
        )
      : null;
    let historyChanged = false;
    const history = insight.history.map((event) => {
      const episodeIds = remapEpisodeIds(event.episodeIds, successorByPrunedId);
      if (sameIdList(episodeIds, event.episodeIds)) return event;
      historyChanged = true;
      return { ...event, episodeIds };
    });
    const validationChanged =
      heldOut != null &&
      insight.validation != null &&
      !sameIdList(heldOut, insight.validation.heldOutEpisodeIds);
    if (
      sameIdList(sourceEpisodeIds, insight.sourceEpisodeIds) &&
      !validationChanged &&
      !historyChanged
    ) {
      return insight;
    }
    return {
      ...insight,
      sourceEpisodeIds,
      validation:
        insight.validation && heldOut
          ? { ...insight.validation, heldOutEpisodeIds: heldOut }
          : insight.validation,
      history,
    };
  });

  // Id podado sai dos ingeridos (é ele que fazia a lista crescer 62/dia);
  // se o backlog um dia voltar exatamente àquela contagem/atraso, o
  // retrato entra de novo como leitura nova e compacta o atual. O retrato
  // mantido continua ingerido, sem duplicar.
  const keptEpisodeIds = new Set(
    notes
      .map((note) => note.raw.episodeId)
      .filter((id) => parseRevisionAggregateEpisodeId(id) != null),
  );
  const ingestedEventIds = remapEpisodeIds(
    state.ingestedEventIds.filter((id) => !successorByPrunedId.has(id)),
    successorByPrunedId,
  );
  for (const id of keptEpisodeIds) {
    if (!ingestedEventIds.includes(id)) ingestedEventIds.push(id);
  }

  return {
    state: {
      ...state,
      notes,
      insights,
      thoughts,
      ingestedEventIds,
      // Contagens e linhas do digest citavam os retratos podados.
      cache: null,
      updatedAt: Math.max(state.updatedAt, now),
    },
    compactedSnapshots: prunedNoteIndices.size,
    prunedNoteIds,
  };
}

/* ------------------------------------------------------------------ */
/* Ingestão idempotente: episódio -> nota, pensamento, insight         */
/* ------------------------------------------------------------------ */

function patternKey(topic: string, errorKind: string): string {
  return `${normalizeFactKey(topic)}:${normalizeFactKey(errorKind)}`;
}

function insightIdFor(topic: string, errorKind: string): string {
  return `insight:${patternKey(topic, errorKind)}`;
}

/**
 * Motivação do pensamento candidato a partir da evidência acumulada.
 * Sem limiar (A10): todo evento gera/mantém pensamento, inclusive simulado
 * com nota alta (motivação baixa, fim da fila) — a ordem é que muda.
 */
function thoughtMotivation(
  kind: ReflectionEventKind,
  event: ReflectionSourceEvent,
  evidenceCount: number,
): number {
  const byEvidence = Math.min(0.3, Math.max(0, evidenceCount - 1) * 0.08);
  switch (kind) {
    case "question_error":
      return Math.min(1, 0.45 + byEvidence);
    case "question_attempt":
      return event.correct
        ? Math.min(1, 0.18 + byEvidence)
        : Math.min(1, 0.4 + byEvidence);
    case "revision_overdue": {
      // Atraso máximo manda; o tamanho do backlog do tópico pesa um pouco
      // (log, teto baixo) para backlog maior ordenar na frente do menor.
      const backlog = Math.min(
        0.15,
        Math.log1p(Math.max(0, (event.aggregateCount ?? 1) - 1)) * 0.03,
      );
      return Math.min(
        1,
        0.35 +
          Math.min(0.55, (event.overdueDays ?? 0) * 0.05) +
          backlog +
          byEvidence,
      );
    }
    case "mock_exam": {
      if (event.scorePct == null) return 0.3;
      return Math.max(
        0.05,
        Math.min(1, (75 - event.scorePct) / 75 + byEvidence),
      );
    }
  }
}

function thoughtText(
  kind: ReflectionEventKind,
  event: ReflectionSourceEvent,
  evidenceCount: number,
): string {
  const where =
    [event.discipline, event.topic].filter(Boolean).join(" / ") ||
    "sem tópico classificado";
  const count = evidenceCount > 1 ? ` (${evidenceCount} episódios)` : "";
  switch (kind) {
    case "question_error":
      return (
        `erros em ${where}` +
        (event.errorKind ? ` com causa ${event.errorKind}` : "") +
        count
      );
    case "question_attempt":
      return `${event.correct ? "acertos" : "erros"} recentes em ${where}${count}`;
    case "revision_overdue":
      return (event.aggregateCount ?? 1) > 1
        ? `${event.aggregateCount} revisões vencidas de ${where}, ` +
            `atraso máximo de ${event.overdueDays ?? 0} dia(s)`
        : `revisão vencida de ${where}${count}`;
    case "mock_exam":
      return (
        `resultado de simulado` +
        (event.scorePct != null ? ` em ${event.scorePct}%` : "") +
        count
      );
  }
}

export interface ReflectionIngestResult {
  state: MentorReflectionState;
  /** Eventos novos de fato ingeridos (0 numa reingestão idempotente). */
  ingested: number;
  /**
   * Retratos agregados anteriores compactados nesta rodada. Pode ser > 0
   * com `ingested` 0 (estado antigo inchado encolhendo na primeira
   * leitura): é mudança de estado e quem persiste grava uma vez.
   */
  compactedSnapshots: number;
  newNoteIds: string[];
  newInsightIds: string[];
  validatedInsightIds: string[];
  refutedInsightIds: string[];
  supersededInsightIds: string[];
}

/**
 * Ingere eventos reais no estado de reflexão. Idempotente por id de evento:
 * chamar a cada abertura/contexto com a coleção inteira só processa o que é
 * novo. Por evento novo, em ordem cronológica:
 *
 * 0. Revisão vencida é agregada por tópico antes de tudo (um episódio com
 *    contagem/atraso máximo por tópico, mesmo se vier uma por evento);
 *    `ingested` conta episódios ingeridos, não revisões individuais. Ao
 *    fim, o retrato anterior de cada tópico é compactado no resumo do
 *    retrato novo (`compactReflectionAggregateSnapshots`): o atraso que
 *    sobe 1/dia não empilha nota nova por tópico para sempre. Sem evento
 *    novo, a compactação ainda roda uma vez sobre estado antigo inchado.
 * 1. C2 — nota de episódio com bruto imutável; o derivado nasce com tópico,
 *    causa, tags e ligação à janela recente de episódios do mesmo tópico
 *    (`REFLECTION_MAX_LINKED_EPISODES`, via índice por tópico), e o
 *    derivado dos episódios ligados evolui para apontar de volta;
 * 2. A10 — pensamento candidato agregado por tipo+tópico, evidência e
 *    motivação atualizadas, nenhum limiar de entrada;
 * 3. C5/C6 — erro em tópico cria/vota insight do padrão tópico+causa com o
 *    episódio como fonte registrada. Episódios de suporte alternam voto e
 *    reserva retida: o 1º funda (ADD), o 2º vota (UPVOTE, vira fonte), o 3º
 *    fica retido fora das fontes e valida, o 4º vota, o 5º valida… Assim a
 *    validação retida sempre tem episódios que não são fonte, e o voto
 *    continua crescendo com fonte. Acerto no tópico vota contra (DOWNVOTE,
 *    que não vira fonte) e entra como evidência retida contrária;
 * 4. C10 — insight que valida substitui insight ativo validado mais antigo
 *    do mesmo tópico (explicação nova do mesmo problema): o antigo fecha
 *    `validTo`, sai da ativa e fica no histórico;
 * 5. C3 — refutado fecha `validTo`; se evidência posterior revalida, reabre
 *    (desde que não tenha sido substituído).
 */
export function ingestReflectionEvents(
  state: MentorReflectionState,
  events: ReflectionSourceEvent[],
  now: number,
): ReflectionIngestResult {
  const known = new Set(state.ingestedEventIds);
  // Revisão vencida entra agregada por tópico mesmo se o chamador passar
  // uma revisão por evento: o retrato do backlog inteiro é a unidade de
  // episódio. Agregar ANTES de filtrar o já ingerido faz a identidade do
  // agregado (tópico+contagem+atraso máximo) decidir a idempotência.
  const normalized = [
    ...events.filter((event) => event.kind !== "revision_overdue"),
    ...aggregateRevisionOverdueEvents(events, now),
  ];
  const seenInBatch = new Set<string>();
  const fresh = normalized
    .filter((event) => {
      if (!event.id || known.has(event.id) || seenInBatch.has(event.id)) {
        return false;
      }
      seenInBatch.add(event.id);
      return true;
    })
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  const result: ReflectionIngestResult = {
    state,
    ingested: 0,
    compactedSnapshots: 0,
    newNoteIds: [],
    newInsightIds: [],
    validatedInsightIds: [],
    refutedInsightIds: [],
    supersededInsightIds: [],
  };
  if (fresh.length === 0) {
    // Nada novo: o estado volta intacto (mesma referência, quem persiste
    // não regrava), salvo retrato agregado duplicado de estado antigo,
    // que encolhe aqui uma única vez.
    const compacted = compactReflectionAggregateSnapshots(state, now);
    result.state = compacted.state;
    result.compactedSnapshots = compacted.compactedSnapshots;
    return result;
  }

  // Índices da rodada, construídos uma vez em O(notas+insights+pensamentos).
  // Antes cada evento varria `notes` (filter/map/includes) e copiava a
  // evidência inteira do pensamento: quadrático no backlog do tópico.
  // Objetos compartilhados com o estado do chamador só são substituídos
  // quando mudam (copy-on-write); nada do estado de entrada é mutado.
  const notes: BitemporalEpisodeNote[] = state.notes.map((note) =>
    note.derived.linkedEpisodeIds.length > REFLECTION_MAX_LINKED_EPISODES
      ? {
          ...note,
          derived: {
            ...note.derived,
            // Estado antigo com ligação tudo-com-tudo: a janela recente
            // fica, o excesso sai do derivado (o bruto não muda).
            linkedEpisodeIds: note.derived.linkedEpisodeIds.slice(
              -REFLECTION_MAX_LINKED_EPISODES,
            ),
          },
        }
      : note,
  );
  const noteIndicesByTopic = new Map<string, number[]>();
  const knownEpisodeIds = new Set<string>();
  // Evidência por insight (C6), a partir das tags das notas: ids de
  // suporte (para a alternância voto/retido) e de contradição.
  interface InsightEvidence {
    supportIds: string[];
    contradictIds: string[];
  }
  const evidenceByInsight = new Map<string, InsightEvidence>();
  const evidenceFor = (insightId: string): InsightEvidence => {
    let entry = evidenceByInsight.get(insightId);
    if (!entry) {
      entry = { supportIds: [], contradictIds: [] };
      evidenceByInsight.set(insightId, entry);
    }
    return entry;
  };
  notes.forEach((note, index) => {
    knownEpisodeIds.add(note.raw.episodeId);
    if (note.derived.topic) {
      const indices = noteIndicesByTopic.get(note.derived.topic);
      if (indices) indices.push(index);
      else noteIndicesByTopic.set(note.derived.topic, [index]);
    }
    for (const tag of note.derived.tags) {
      if (tag.startsWith("supports:")) {
        evidenceFor(tag.slice("supports:".length)).supportIds.push(
          note.raw.episodeId,
        );
      } else if (tag.startsWith("contradicts:")) {
        evidenceFor(tag.slice("contradicts:".length)).contradictIds.push(
          note.raw.episodeId,
        );
      }
    }
  });

  // Cópia rasa dos objetos: a ingestão fecha/abre validade sem mutar o
  // estado que o chamador ainda segura; arrays internos são copy-on-write
  // na primeira alteração de cada insight nesta rodada.
  const insights: BitemporalInsight[] = state.insights.map((insight) => ({
    ...insight,
  }));
  const insightIndexById = new Map<string, number>();
  const insightIdsByTopic = new Map<string, string[]>();
  const sourceSetByInsight = new Map<string, Set<string>>();
  const ownArraysInsightIds = new Set<string>();
  // Conjunto retido incremental por insight: reconstruir a lista retida e
  // copiar o histórico a cada episódio era quadrático num tópico com
  // milhares de erros/acertos. Contagens e conjunto completo ficam em
  // `validation`; o histórico registra os retidos novos de cada validação.
  interface RetainedEvidence {
    supportIds: string[];
    contradictIds: string[];
    combinedIds: string[];
    pendingDeltaIds: string[];
  }
  const retainedByInsight = new Map<string, RetainedEvidence>();
  const retainedFor = (insightId: string): RetainedEvidence => {
    let entry = retainedByInsight.get(insightId);
    if (!entry) {
      entry = {
        supportIds: [],
        contradictIds: [],
        combinedIds: [],
        pendingDeltaIds: [],
      };
      retainedByInsight.set(insightId, entry);
    }
    return entry;
  };
  const registerInsight = (
    insight: BitemporalInsight,
    index: number,
    ownArrays = false,
  ) => {
    insightIndexById.set(insight.id, index);
    if (insight.topic) {
      const ids = insightIdsByTopic.get(insight.topic);
      if (ids) ids.push(insight.id);
      else insightIdsByTopic.set(insight.topic, [insight.id]);
    }
    sourceSetByInsight.set(insight.id, new Set(insight.sourceEpisodeIds));
    if (ownArrays) ownArraysInsightIds.add(insight.id);
    const retained = retainedFor(insight.id);
    const sources = sourceSetByInsight.get(insight.id)!;
    const evidence = evidenceByInsight.get(insight.id);
    retained.supportIds = (evidence?.supportIds ?? []).filter(
      (id) => !sources.has(id),
    );
    retained.contradictIds = (evidence?.contradictIds ?? []).filter(
      (id) => !sources.has(id),
    );
    retained.combinedIds = [...retained.supportIds, ...retained.contradictIds];
  };
  insights.forEach((insight, index) => registerInsight(insight, index));
  const insightById = (id: string): BitemporalInsight | undefined => {
    const index = insightIndexById.get(id);
    return index == null ? undefined : insights[index];
  };
  const ensureOwnInsightArrays = (insight: BitemporalInsight) => {
    if (ownArraysInsightIds.has(insight.id)) return;
    insight.history = [...insight.history];
    insight.sourceEpisodeIds = [...insight.sourceEpisodeIds];
    ownArraysInsightIds.add(insight.id);
  };
  const addRetained = (
    insightId: string,
    episodeId: string,
    supports: boolean,
  ) => {
    const retained = retainedFor(insightId);
    (supports ? retained.supportIds : retained.contradictIds).push(episodeId);
    retained.combinedIds.push(episodeId);
    retained.pendingDeltaIds.push(episodeId);
  };
  // Voto (C5) e validação retida (C6) incrementais, mesma semântica das
  // primitivas de mentorReflection (applyInsightOp/validateInsightOnHeldOut,
  // que continuam sendo a referência e o caminho do ADD): confiança
  // (up+1)/(up+down+2), contrária majoritária refuta, retido a favor maior
  // que contra valida, sem retido não valida.
  const voteInsight = (
    insight: BitemporalInsight,
    op: "UPVOTE" | "DOWNVOTE",
    episodeId: string,
  ) => {
    ensureOwnInsightArrays(insight);
    if (op === "UPVOTE") insight.upvotes += 1;
    else insight.downvotes += 1;
    insight.confidence =
      (insight.upvotes + 1) / (insight.upvotes + insight.downvotes + 2);
    insight.status =
      insight.downvotes > insight.upvotes
        ? "refuted"
        : insight.status === "refuted"
          ? "candidate"
          : insight.status;
    if (op === "UPVOTE") {
      const sources = sourceSetByInsight.get(insight.id)!;
      if (!sources.has(episodeId)) {
        sources.add(episodeId);
        insight.sourceEpisodeIds.push(episodeId);
      }
    }
    insight.updatedAt = now;
    insight.history.push({ op, at: now, episodeIds: [episodeId] });
  };
  const validateInsight = (insight: BitemporalInsight): boolean => {
    const retained = retainedFor(insight.id);
    const supports = retained.supportIds.length;
    const contradicts = retained.contradictIds.length;
    if (supports === 0 && contradicts === 0) return false;
    ensureOwnInsightArrays(insight);
    const validated = supports > contradicts;
    insight.status = validated ? "validated" : "refuted";
    insight.validation = {
      at: now,
      heldOutEpisodeIds: retained.combinedIds,
      supports,
      contradicts,
    };
    insight.updatedAt = now;
    insight.history.push({
      op: validated ? "VALIDATE" : "REFUTE",
      at: now,
      episodeIds: retained.pendingDeltaIds,
    });
    retained.pendingDeltaIds = [];
    return true;
  };

  const thoughts: CandidateThought[] = state.thoughts.map((thought) => ({
    ...thought,
  }));
  const pendingThoughtIndexByKey = new Map<string, number>();
  const thoughtCountByKey = new Map<string, number>();
  const thoughtKeyOfId = (id: string): string =>
    id.replace(/^thought:/, "").replace(/:v\d+$/, "");
  const registerThought = (thought: CandidateThought, index: number) => {
    const key = thoughtKeyOfId(thought.id);
    thoughtCountByKey.set(key, (thoughtCountByKey.get(key) ?? 0) + 1);
    const fullKey = thought.id.replace(/^thought:/, "");
    if (fullKey !== key) {
      thoughtCountByKey.set(fullKey, (thoughtCountByKey.get(fullKey) ?? 0) + 1);
    }
    if (thought.status === "pending" && !pendingThoughtIndexByKey.has(key)) {
      pendingThoughtIndexByKey.set(key, index);
    }
  };
  thoughts.forEach(registerThought);
  // Conjunto de evidência por pensamento, montado sob demanda uma vez por
  // rodada — anexar evidência não recopia a lista inteira a cada evento.
  const evidenceSetByThoughtIndex = new Map<number, Set<string>>();

  for (const event of fresh) {
    known.add(event.id);
    knownEpisodeIds.add(event.id);
    result.ingested += 1;

    const isErrorEpisode =
      (event.kind === "question_error" || event.kind === "question_attempt") &&
      event.correct === false;
    const isCorrectEpisode =
      event.kind === "question_attempt" && event.correct === true;
    const insightTopic = event.topic ?? event.discipline;
    const errorKind = event.errorKind ?? "sem_causa_registrada";
    const patternInsightId =
      isErrorEpisode && insightTopic
        ? insightIdFor(insightTopic, errorKind)
        : null;

    // C2: nota do episódio, bruto congelado, derivado ligado à janela
    // recente de episódios do mesmo tópico (índice por tópico, teto de
    // ligações); os ligados evoluem o derivado para apontar de volta.
    const sameTopicIndices = event.topic
      ? (noteIndicesByTopic.get(event.topic) ?? []).slice(
          -REFLECTION_MAX_LINKED_EPISODES,
        )
      : [];
    const tags = [`kind:${event.kind}`];
    if (event.correct != null)
      tags.push(event.correct ? "result:correct" : "result:wrong");
    if (patternInsightId) tags.push(`supports:${patternInsightId}`);
    const contradictedInsightIds: string[] = [];
    if (isCorrectEpisode && insightTopic) {
      for (const insightId of insightIdsByTopic.get(insightTopic) ?? []) {
        const insight = insightById(insightId);
        if (insight && insight.validTo == null) {
          tags.push(`contradicts:${insight.id}`);
          contradictedInsightIds.push(insight.id);
        }
      }
    }
    const note: BitemporalEpisodeNote = {
      ...createEpisodeNote({
        id: `note:${event.id}`,
        episodeId: event.id,
        rawText: event.text,
        at: event.at,
        topic: event.topic,
        errorKind: event.errorKind,
        tags,
        linkedEpisodeIds: sameTopicIndices.map(
          (index) => notes[index].raw.episodeId,
        ),
      }),
      validFrom: event.at,
      validTo: null,
      recordedAt: now,
    };
    for (const index of sameTopicIndices) {
      const existing = notes[index];
      if (existing.derived.linkedEpisodeIds.includes(event.id)) continue;
      const evolved = evolveEpisodeNote(
        existing,
        {
          linkedEpisodeIds: [
            ...existing.derived.linkedEpisodeIds.slice(
              -(REFLECTION_MAX_LINKED_EPISODES - 1),
            ),
            event.id,
          ],
        },
        now,
      );
      if (evolved.applied) notes[index] = { ...existing, ...evolved.note };
    }
    if (event.topic) {
      const indices = noteIndicesByTopic.get(event.topic);
      if (indices) indices.push(notes.length);
      else noteIndicesByTopic.set(event.topic, [notes.length]);
    }
    notes.push(note);
    result.newNoteIds.push(note.id);
    if (patternInsightId) {
      evidenceFor(patternInsightId).supportIds.push(event.id);
    }
    for (const insightId of contradictedInsightIds) {
      evidenceFor(insightId).contradictIds.push(event.id);
      // Acerto nunca vira fonte: já nasce evidência retida contrária.
      addRetained(insightId, event.id, false);
    }

    // A10: pensamento candidato agregado, sem limiar.
    const thoughtKey = reflectionThoughtKey(event);
    const pendingIndex = pendingThoughtIndexByKey.get(thoughtKey);
    if (pendingIndex != null) {
      const current = thoughts[pendingIndex];
      let evidenceSet = evidenceSetByThoughtIndex.get(pendingIndex);
      if (!evidenceSet) {
        evidenceSet = new Set(current.evidenceIds);
        evidenceSetByThoughtIndex.set(pendingIndex, evidenceSet);
      }
      if (!evidenceSet.has(event.id)) {
        evidenceSet.add(event.id);
        // Copy-on-write: a lista compartilhada com o estado de entrada só
        // é copiada na primeira evidência nova desta rodada.
        if (current.evidenceIds === state.thoughts[pendingIndex]?.evidenceIds) {
          current.evidenceIds = [...current.evidenceIds];
        }
        current.evidenceIds.push(event.id);
      }
      current.text = thoughtText(event.kind, event, current.evidenceIds.length);
      current.motivation = Math.max(
        current.motivation,
        thoughtMotivation(event.kind, event, current.evidenceIds.length),
      );
    } else {
      const priorCount = thoughtCountByKey.get(thoughtKey) ?? 0;
      const added = addCandidateThought(
        thoughts,
        {
          id:
            priorCount === 0
              ? `thought:${thoughtKey}`
              : `thought:${thoughtKey}:v${priorCount + 1}`,
          text: thoughtText(event.kind, event, 1),
          topic: event.topic,
          evidenceIds: [event.id],
          motivation: thoughtMotivation(event.kind, event, 1),
        },
        now,
      );
      if (added.applied && added.thought) {
        thoughts.push(added.thought);
        registerThought(added.thought, thoughts.length - 1);
      }
    }

    // C5/C6/C10: insight do padrão tópico+causa.
    if (patternInsightId && insightTopic) {
      const existing = insightById(patternInsightId);
      if (!existing) {
        const added = applyInsightOp(
          insights,
          {
            type: "ADD",
            id: patternInsightId,
            text: `${insightTopic} — erros associados a ${errorKind}`,
            topic: insightTopic,
            sourceEpisodeIds: [event.id],
          },
          now,
          knownEpisodeIds,
        );
        if (added.applied && added.insight) {
          const born: BitemporalInsight = {
            ...added.insight,
            validFrom: event.at,
            validTo: null,
            recordedAt: now,
            supersededBy: null,
            supersedes: null,
          };
          insights.push(born);
          registerInsight(born, insights.length - 1, true);
          result.newInsightIds.push(patternInsightId);
        }
      } else {
        const supportCount =
          evidenceByInsight.get(patternInsightId)?.supportIds.length ?? 0;
        if (supportCount % 2 === 1 && supportCount > 1) {
          // Episódio retido: fora das fontes, decide a validação (C6) com
          // todo o conjunto retido acumulado deste insight.
          const before = existing.status;
          addRetained(patternInsightId, event.id, true);
          if (validateInsight(existing)) {
            const after = existing;
            if (after.status === "validated" && before !== "validated") {
              result.validatedInsightIds.push(patternInsightId);
              if (after.supersededBy == null && after.validTo != null) {
                after.validTo = null;
              }
              // C10: explicação nova validada substitui a ativa mais antiga
              // do mesmo tópico, sem apagar a substituída.
              for (const otherId of insightIdsByTopic.get(insightTopic) ?? []) {
                if (otherId === patternInsightId) continue;
                const other = insightById(otherId);
                if (
                  other &&
                  other.status === "validated" &&
                  other.validTo == null &&
                  // validFrom (tempo do episódio), não createdAt: num
                  // backfill tudo é registrado no mesmo instante.
                  other.validFrom < after.validFrom
                ) {
                  other.validTo = now;
                  other.supersededBy = patternInsightId;
                  after.supersedes = other.id;
                  result.supersededInsightIds.push(other.id);
                }
              }
            }
            if (after.status === "refuted" && before !== "refuted") {
              result.refutedInsightIds.push(patternInsightId);
              if (after.validTo == null) after.validTo = now;
            }
          }
        } else {
          voteInsight(existing, "UPVOTE", event.id);
        }
      }
    }

    // Acerto no tópico: voto contra + evidência retida contrária (C5/C6).
    if (isCorrectEpisode && insightTopic) {
      for (const insightId of [
        ...(insightIdsByTopic.get(insightTopic) ?? []),
      ]) {
        const insight = insightById(insightId);
        if (!insight || insight.validTo != null) continue;
        const before = insight.status;
        voteInsight(insight, "DOWNVOTE", event.id);
        if (validateInsight(insight)) {
          const after = insight;
          if (after.status === "refuted" && before !== "refuted") {
            result.refutedInsightIds.push(insight.id);
            if (after.validTo == null) after.validTo = now;
          }
          if (after.status === "validated" && after.supersededBy == null) {
            after.validTo = null;
          }
        } else if (insight.status === "refuted" && insight.validTo == null) {
          insight.validTo = now;
          if (before !== "refuted") result.refutedInsightIds.push(insight.id);
        }
      }
    }
  }

  const compacted = compactReflectionAggregateSnapshots(
    {
      ...state,
      notes,
      insights,
      thoughts,
      ingestedEventIds: [...known],
      updatedAt: now,
    },
    now,
  );
  result.state = compacted.state;
  result.compactedSnapshots = compacted.compactedSnapshots;
  return result;
}

/* ------------------------------------------------------------------ */
/* C10 explícito + consultas bi-temporais (C3)                          */
/* ------------------------------------------------------------------ */

/**
 * Substitui um insight por outro já existente: o antigo fecha `validTo`,
 * sai do conjunto ativo e continua no histórico consultável. Nada é apagado.
 */
export function supersedeInsight(
  state: MentorReflectionState,
  oldInsightId: string,
  newInsightId: string,
  now: number,
): { state: MentorReflectionState; applied: boolean; reason: string | null } {
  const oldInsight = state.insights.find(
    (insight) => insight.id === oldInsightId,
  );
  const newInsight = state.insights.find(
    (insight) => insight.id === newInsightId,
  );
  if (!oldInsight || !newInsight) {
    return { state, applied: false, reason: "unknown_insight" };
  }
  if (oldInsightId === newInsightId) {
    return { state, applied: false, reason: "same_insight" };
  }
  if (oldInsight.validTo != null) {
    return { state, applied: false, reason: "already_inactive" };
  }
  return {
    state: {
      ...state,
      insights: state.insights.map((insight) => {
        if (insight.id === oldInsightId) {
          return { ...insight, validTo: now, supersededBy: newInsightId };
        }
        if (insight.id === newInsightId) {
          return { ...insight, supersedes: oldInsightId };
        }
        return insight;
      }),
      updatedAt: now,
    },
    applied: true,
    reason: null,
  };
}

/** Conjunto ativo agora: validado ou candidato, sem substituído/refutado. */
export function activeReflectionInsights(
  state: MentorReflectionState,
  now: number,
): BitemporalInsight[] {
  return state.insights.filter(
    (insight) =>
      insight.validFrom <= now &&
      (insight.validTo == null || now < insight.validTo),
  );
}

/** Histórico completo, incluindo substituídos e refutados (C10). */
export function reflectionInsightHistory(
  state: MentorReflectionState,
): BitemporalInsight[] {
  return [...state.insights].sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * "O que valia em T" (C3): insights cuja validade cobre `validAt` e que já
 * estavam registrados em `recordedAt` (padrão: agora, ou seja, tudo que se
 * sabe hoje sobre aquele instante). Separar os dois tempos distingue o que
 * valia do que já se sabia que valia.
 */
export function reflectionInsightsValidAt(
  state: MentorReflectionState,
  validAt: number,
  recordedAt: number = Number.POSITIVE_INFINITY,
): BitemporalInsight[] {
  return state.insights.filter(
    (insight) =>
      insight.validFrom <= validAt &&
      (insight.validTo == null || validAt < insight.validTo) &&
      insight.recordedAt <= recordedAt,
  );
}

export function reflectionNotesValidAt(
  state: MentorReflectionState,
  validAt: number,
  recordedAt: number = Number.POSITIVE_INFINITY,
): BitemporalEpisodeNote[] {
  return state.notes.filter(
    (note) =>
      note.validFrom <= validAt &&
      (note.validTo == null || validAt < note.validTo) &&
      note.recordedAt <= recordedAt,
  );
}

/**
 * Pensamentos cujo fato motivador se resolveu (ex.: revisão vencida que foi
 * concluída) saem da fila como dispensados pela ação do aluno, sem apagar o
 * registro. Quem entrega pensamento em recado usa o mesmo caminho com
 * status "delivered" via store.
 */
export function resolveReflectionThoughts(
  state: MentorReflectionState,
  thoughtIds: string[],
  status: "delivered" | "dismissed_by_student",
  now: number,
): MentorReflectionState {
  const wanted = new Set(thoughtIds);
  // Sem pensamento conhecido mudando de status, o estado volta intacto:
  // quem persiste compara e não regrava o estado inteiro sem mudança.
  if (
    !state.thoughts.some(
      (thought) => wanted.has(thought.id) && thought.status !== status,
    )
  ) {
    return state;
  }
  let thoughts = state.thoughts;
  for (const id of thoughtIds) {
    thoughts = setCandidateThoughtStatus(thoughts, id, status);
  }
  return { ...state, thoughts, updatedAt: now };
}

/** Registra acesso às notas que entraram no contexto: alimenta o heat (C4). */
export function recordReflectionNoteAccess(
  state: MentorReflectionState,
  noteIds: string[],
  now: number,
): MentorReflectionState {
  const wanted = new Set(noteIds);
  if (!state.notes.some((note) => wanted.has(note.id))) return state;
  return {
    ...state,
    notes: state.notes.map((note) =>
      wanted.has(note.id)
        ? { ...note, ...recordEpisodeNoteAccess(note, now) }
        : note,
    ),
    updatedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* C7 cache por hash + contexto puro para o coordenador ligar          */
/* ------------------------------------------------------------------ */

export const REFLECTION_CONTEXT_LIMITS = {
  insights: 6,
  notes: 8,
  thoughts: 8,
} as const;

/**
 * Snapshot relevante para o hash (C7): identidade e estado do que muda a
 * reflexão, mais o balde do dia (heat e motivação efetiva envelhecem com o
 * tempo; dentro do dia, snapshot igual = pré-computação reaproveitável).
 */
export function reflectionSnapshot(
  state: MentorReflectionState,
  now: number,
): Record<string, unknown> {
  return {
    day: Math.floor(now / DAY),
    notes: state.notes.map((note) => [
      note.id,
      note.derived.revision,
      note.derived.accessCount,
      note.derived.linkedEpisodeIds.length,
      note.aggregateSummary?.snapshots ?? 0,
      note.aggregateSummary?.previousCount ?? null,
    ]),
    insights: state.insights.map((insight) => [
      insight.id,
      insight.status,
      insight.upvotes,
      insight.downvotes,
      insight.validTo,
      insight.supersededBy,
    ]),
    thoughts: state.thoughts.map((thought) => [
      thought.id,
      thought.status,
      thought.evidenceIds.length,
      thought.motivation,
    ]),
  };
}

/**
 * Digest do contexto válido em `validAt` com o que já estava registrado em
 * `recordedAt` (C3): insight substituído/refutado fora da validade de T não
 * entra nas linhas de T, e nota ainda não registrada em T também não. No
 * caminho normal (agora) `recordedAt` é infinito — tudo que se sabe hoje —
 * para relógio de outro aparelho adiantado não esconder episódio do Mentor.
 */
function computeReflectionDigest(
  state: MentorReflectionState,
  validAt: number,
  recordedAt: number = Number.POSITIVE_INFINITY,
): ReflectionDigest {
  const active = reflectionInsightsValidAt(state, validAt, recordedAt);
  const rankedActive = rankInsights(active) as BitemporalInsight[];
  const usable = rankedActive.filter((insight) => isInsightUsable(insight));
  const candidates = rankedActive.filter(
    (insight) => !isInsightUsable(insight),
  );
  const rankedNotes = rankEpisodeNotesByHeat(
    reflectionNotesValidAt(state, validAt, recordedAt),
    validAt,
  ) as Array<{ note: BitemporalEpisodeNote; heat: number }>;
  const rankedThoughts = rankCandidateThoughts(
    state.thoughts.filter((thought) => thought.createdAt <= recordedAt),
    validAt,
  );

  const lines: string[] = [];
  for (const insight of usable.slice(0, REFLECTION_CONTEXT_LIMITS.insights)) {
    lines.push(
      `- padrão validado em episódios retidos: ${insight.text} ` +
        `(confiança ${Math.round(insight.confidence * 100)}%, ` +
        `${insight.sourceEpisodeIds.length} episódio(s)-fonte, ` +
        `validação ${insight.validation?.supports ?? 0} a favor / ` +
        `${insight.validation?.contradicts ?? 0} contra)`,
    );
  }
  for (const insight of candidates.slice(
    0,
    REFLECTION_CONTEXT_LIMITS.insights,
  )) {
    lines.push(
      `- hipótese ainda não validada (não afirmar como fato): ${insight.text} ` +
        `(confiança ${Math.round(insight.confidence * 100)}%, ` +
        `${insight.sourceEpisodeIds.length} episódio(s)-fonte)`,
    );
  }
  for (const { note } of rankedNotes.slice(
    0,
    REFLECTION_CONTEXT_LIMITS.notes,
  )) {
    const summary = note.aggregateSummary;
    const firstSeen = summary ? new Date(summary.firstSeenAt) : null;
    const firstSeenDay = firstSeen
      ? `${firstSeen.getFullYear()}-${String(firstSeen.getMonth() + 1).padStart(2, "0")}-${String(firstSeen.getDate()).padStart(2, "0")}`
      : "";
    // O retrato atual fala pelo backlog de hoje; o resumo compactado
    // mantém a tendência visível sem guardar cada foto diária.
    const history =
      summary && summary.snapshots > 1
        ? ` (histórico resumido: ${summary.snapshots} retratos desde ` +
          `${firstSeenDay}, ` +
          `começou com ${summary.firstCount}, pico de ${summary.peakCount} ` +
          `vencidas e ${summary.peakOverdueDays} dia(s) de atraso` +
          (summary.previousCount != null
            ? `, retrato anterior com ${summary.previousCount}`
            : "") +
          `)`
        : "";
    lines.push(`- episódio: ${note.raw.text}${history}`);
  }
  for (const { thought } of rankedThoughts.slice(
    0,
    REFLECTION_CONTEXT_LIMITS.thoughts,
  )) {
    // Evidência pode ter milhares de ids (histórico longo): a linha mostra
    // os primeiros e a contagem; a lista completa fica no pensamento.
    const shown = thought.evidenceIds.slice(0, 5);
    const rest = thought.evidenceIds.length - shown.length;
    lines.push(
      `- pensamento candidato pendente: ${thought.text} ` +
        `(evidência: ${shown.join(", ")}${rest > 0 ? `, +${rest}` : ""})`,
    );
  }

  return {
    lines,
    activeInsightIds: rankedActive.map((insight) => insight.id),
    usableInsightIds: usable.map((insight) => insight.id),
    topNoteIds: rankedNotes
      .slice(0, REFLECTION_CONTEXT_LIMITS.notes)
      .map(({ note }) => note.id),
    topThoughtIds: rankedThoughts
      .slice(0, REFLECTION_CONTEXT_LIMITS.thoughts)
      .map(({ thought }) => thought.id),
    counts: {
      notes: state.notes.length,
      insights: state.insights.length,
      activeInsights: active.length,
      thoughtsPending: rankedThoughts.length,
    },
  };
}

/**
 * Reaproveita a pré-computação se o snapshot relevante não mudou; se mudou,
 * invalida (C7) e recomputa deterministicamente, sem IA. Devolve o estado
 * com o cache novo para o chamador persistir.
 */
export function refreshReflectionDigest(
  state: MentorReflectionState,
  now: number,
): {
  state: MentorReflectionState;
  digest: ReflectionDigest;
  cacheHit: boolean;
  reason: string | null;
} {
  const snapshot = reflectionSnapshot(state, now);
  const checked = invalidateIfSnapshotChanged(state.cache, snapshot);
  if (checked.valid && checked.cache) {
    return {
      state,
      digest: checked.cache.value,
      cacheHit: true,
      reason: null,
    };
  }
  const digest = computeReflectionDigest(state, now);
  return {
    state: {
      ...state,
      cache: makeReflectionCache(snapshot, digest, now),
      updatedAt: now,
    },
    digest,
    cacheHit: false,
    reason: checked.reason,
  };
}

export interface ReflectionContext {
  /** Linhas prontas para o bloco de contexto/prompt do Mentor. */
  lines: string[];
  /** Insights ativos que já passaram na validação retida (afirmáveis). */
  usableInsights: BitemporalInsight[];
  /** Insights ativos ainda candidatos (hipótese, não fato). */
  candidateInsights: BitemporalInsight[];
  /** Substituídos: fora da ativa, dentro do histórico (C10). */
  supersededInsights: BitemporalInsight[];
  /** Refutados: fora da ativa, dentro do histórico. */
  refutedInsights: BitemporalInsight[];
  /**
   * Notas válidas no instante consultado, ordenadas por heat (C4): fria
   * aparece por último. Histórico fora da validade continua em
   * `state.notes`/`reflectionNotesValidAt` com outro T.
   */
  rankedNotes: Array<{ note: BitemporalEpisodeNote; heat: number }>;
  /** TODOS os pensamentos pendentes por motivação efetiva (A10). */
  rankedThoughts: Array<{
    thought: CandidateThought;
    effectiveMotivation: number;
  }>;
  digest: ReflectionDigest;
  cacheHit: boolean;
  /** Instante bi-temporal deste contexto (C3). */
  asOf: { validAt: number; recordedAt: number };
}

/**
 * Função pura que o coordenador liga no contexto do Mentor
 * (`shared/mentorContext.ts` / prompt): recebe o estado persistido e devolve
 * linhas + conjuntos ordenados. Não lê storage, não chama IA, não muta o
 * estado. As listas ordenadas vêm completas dentro da validade consultada
 * (heat/motivação ordenam, nunca cortam); só as linhas de prompt têm teto
 * de tamanho (`REFLECTION_CONTEXT_LIMITS`), e o excedente continua nas
 * listas.
 *
 * Sem `asOf`, o contexto é o de agora com tudo que já se sabe (cache C7).
 * Com `asOf: { validAt: T }` é a consulta bi-temporal "o que valia em T
 * com o que já estava registrado em T" (`recordedAt` padrão = T; passe
 * `recordedAt: Number.POSITIVE_INFINITY` para o olhar retrospectivo de
 * hoje sobre T): insights/notas são filtrados pela validade em T e o
 * digest é computado direto, sem reaproveitar nem poluir o cache do
 * contexto atual. Pensamento criado depois de `recordedAt` não entra na
 * consulta ao passado; no contexto atual nenhum pensamento expira (A10).
 */
export function buildReflectionContext(
  state: MentorReflectionState,
  now: number,
  asOf?: { validAt: number; recordedAt?: number },
): ReflectionContext {
  const validAt = asOf?.validAt ?? now;
  const recordedAt =
    asOf == null ? Number.POSITIVE_INFINITY : (asOf.recordedAt ?? asOf.validAt);
  const { digest, cacheHit } =
    asOf == null
      ? refreshReflectionDigest(state, now)
      : {
          digest: computeReflectionDigest(state, validAt, recordedAt),
          cacheHit: false,
        };
  const active = reflectionInsightsValidAt(state, validAt, recordedAt);
  const rankedActive = rankInsights(active) as BitemporalInsight[];
  return {
    lines: digest.lines,
    usableInsights: rankedActive.filter((insight) => isInsightUsable(insight)),
    candidateInsights: rankedActive.filter(
      (insight) => !isInsightUsable(insight),
    ),
    supersededInsights: state.insights.filter(
      (insight) => insight.supersededBy != null,
    ),
    refutedInsights: state.insights.filter(
      (insight) => insight.status === "refuted",
    ),
    rankedNotes: rankEpisodeNotesByHeat(
      reflectionNotesValidAt(state, validAt, recordedAt),
      validAt,
    ) as Array<{
      note: BitemporalEpisodeNote;
      heat: number;
    }>,
    rankedThoughts: rankCandidateThoughts(
      state.thoughts.filter((thought) => thought.createdAt <= recordedAt),
      validAt,
    ),
    digest,
    cacheHit,
    asOf: { validAt, recordedAt },
  };
}

/* ------------------------------------------------------------------ */
/* Persistência: serialize/parse com validação e bruto recongelado     */
/* ------------------------------------------------------------------ */

export function serializeReflectionState(state: MentorReflectionState): string {
  return JSON.stringify(state);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNumber(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/** Resumo de retratos lido do persistido; malformado ou trivial sai. */
function parseAggregateSummary(
  value: unknown,
  fallbackAt: number,
): ReflectionAggregateSummary | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const snapshots = Math.round(asNumber(record.snapshots, 0));
  if (snapshots <= 1) return undefined;
  return {
    snapshots,
    firstSeenAt: asNumber(record.firstSeenAt, fallbackAt),
    lastSeenAt: asNumber(record.lastSeenAt, fallbackAt),
    firstCount: Math.max(0, Math.round(asNumber(record.firstCount, 0))),
    previousCount:
      record.previousCount == null
        ? null
        : Math.max(0, Math.round(asNumber(record.previousCount, 0))),
    peakCount: Math.max(0, Math.round(asNumber(record.peakCount, 0))),
    peakOverdueDays: Math.max(
      0,
      Math.round(asNumber(record.peakOverdueDays, 0)),
    ),
  };
}

/**
 * Lê o estado persistido (string JSON ou objeto já parseado, como vem de
 * `extraCollections.data`) descartando só a entrada malformada, nunca o
 * estado inteiro. O bruto de cada nota volta congelado (C2). Estado
 * antigo com um retrato agregado por tópico por dia já volta compactado
 * (resumo no retrato mais recente), e o próximo save grava enxuto.
 */
export function parseReflectionState(
  raw: unknown,
  now: number = Date.now(),
): MentorReflectionState {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return emptyReflectionState(now);
    try {
      parsed = JSON.parse(raw);
    } catch {
      return emptyReflectionState(now);
    }
  }
  const root = asRecord(parsed);
  if (!root) return emptyReflectionState(now);

  const notes: BitemporalEpisodeNote[] = [];
  for (const entry of Array.isArray(root.notes) ? root.notes : []) {
    const record = asRecord(entry);
    const rawNote = asRecord(record?.raw);
    const derived = asRecord(record?.derived);
    if (
      !record ||
      typeof record.id !== "string" ||
      !rawNote ||
      typeof rawNote.episodeId !== "string" ||
      typeof rawNote.text !== "string" ||
      !derived
    ) {
      continue;
    }
    const at = asNumber(rawNote.at, now);
    const aggregateSummary = parseAggregateSummary(record.aggregateSummary, at);
    notes.push({
      id: record.id,
      raw: Object.freeze({
        episodeId: rawNote.episodeId,
        text: rawNote.text,
        at,
      }),
      derived: {
        topic: typeof derived.topic === "string" ? derived.topic : null,
        errorKind:
          typeof derived.errorKind === "string" ? derived.errorKind : null,
        tags: asStringArray(derived.tags),
        // Janela de ligações também na leitura: estado antigo com ligação
        // tudo-com-tudo encolhe aqui e o próximo save já grava enxuto.
        linkedEpisodeIds: asStringArray(derived.linkedEpisodeIds).slice(
          -REFLECTION_MAX_LINKED_EPISODES,
        ),
        accessCount: Math.max(0, Math.round(asNumber(derived.accessCount, 0))),
        lastAccessedAt:
          derived.lastAccessedAt == null
            ? null
            : asNumber(derived.lastAccessedAt, now),
        revision: Math.max(0, Math.round(asNumber(derived.revision, 0))),
        updatedAt: asNumber(derived.updatedAt, at),
      },
      validFrom: asNumber(record.validFrom, at),
      validTo: record.validTo == null ? null : asNumber(record.validTo, now),
      recordedAt: asNumber(record.recordedAt, at),
      ...(aggregateSummary ? { aggregateSummary } : {}),
    });
  }

  const insights: BitemporalInsight[] = [];
  for (const entry of Array.isArray(root.insights) ? root.insights : []) {
    const record = asRecord(entry);
    if (
      !record ||
      typeof record.id !== "string" ||
      typeof record.text !== "string" ||
      asStringArray(record.sourceEpisodeIds).length === 0
    ) {
      continue;
    }
    const createdAt = asNumber(record.createdAt, now);
    const validation = asRecord(record.validation);
    insights.push({
      id: record.id,
      text: record.text,
      topic: typeof record.topic === "string" ? record.topic : null,
      sourceEpisodeIds: asStringArray(record.sourceEpisodeIds),
      upvotes: Math.max(0, Math.round(asNumber(record.upvotes, 0))),
      downvotes: Math.max(0, Math.round(asNumber(record.downvotes, 0))),
      confidence: clampConfidence(record.confidence, 0.5),
      status:
        record.status === "validated" || record.status === "refuted"
          ? record.status
          : "candidate",
      validation: validation
        ? {
            at: asNumber(validation.at, createdAt),
            heldOutEpisodeIds: asStringArray(validation.heldOutEpisodeIds),
            supports: Math.max(0, Math.round(asNumber(validation.supports, 0))),
            contradicts: Math.max(
              0,
              Math.round(asNumber(validation.contradicts, 0)),
            ),
          }
        : null,
      createdAt,
      updatedAt: asNumber(record.updatedAt, createdAt),
      history: (Array.isArray(record.history) ? record.history : [])
        .map((event) => asRecord(event))
        .filter((event): event is Record<string, unknown> => event != null)
        .map((event) => ({
          op: (typeof event.op === "string"
            ? event.op
            : "ADD") as Insight["history"][number]["op"],
          at: asNumber(event.at, createdAt),
          episodeIds: asStringArray(event.episodeIds),
          ...(typeof event.previousText === "string"
            ? { previousText: event.previousText }
            : {}),
        })),
      validFrom: asNumber(record.validFrom, createdAt),
      validTo: record.validTo == null ? null : asNumber(record.validTo, now),
      recordedAt: asNumber(record.recordedAt, createdAt),
      supersededBy:
        typeof record.supersededBy === "string" ? record.supersededBy : null,
      supersedes:
        typeof record.supersedes === "string" ? record.supersedes : null,
    });
  }

  const thoughts: CandidateThought[] = [];
  for (const entry of Array.isArray(root.thoughts) ? root.thoughts : []) {
    const record = asRecord(entry);
    if (
      !record ||
      typeof record.id !== "string" ||
      typeof record.text !== "string" ||
      asStringArray(record.evidenceIds).length === 0
    ) {
      continue;
    }
    thoughts.push({
      id: record.id,
      topic: typeof record.topic === "string" ? record.topic : null,
      text: record.text,
      evidenceIds: asStringArray(record.evidenceIds),
      motivation: clampConfidence(record.motivation, 0),
      createdAt: asNumber(record.createdAt, now),
      status:
        record.status === "delivered" ||
        record.status === "dismissed_by_student"
          ? record.status
          : "pending",
    });
  }

  const cacheRecord = asRecord(root.cache);
  const cache: ReflectionCache<ReflectionDigest> | null =
    cacheRecord &&
    typeof cacheRecord.snapshotHash === "string" &&
    asRecord(cacheRecord.value)
      ? {
          snapshotHash: cacheRecord.snapshotHash,
          computedAt: asNumber(cacheRecord.computedAt, now),
          value: cacheRecord.value as unknown as ReflectionDigest,
        }
      : null;

  return compactReflectionAggregateSnapshots(
    {
      version: 1,
      notes,
      insights,
      thoughts,
      ingestedEventIds: asStringArray(root.ingestedEventIds),
      cache,
      updatedAt: asNumber(root.updatedAt, now),
    },
    now,
  ).state;
}
