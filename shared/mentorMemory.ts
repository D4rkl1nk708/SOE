/**
 * Memória durável do Mentor — regras puras (sem I/O, sem IA, sem storage).
 *
 * Um fato é uma coisa que o mentor sabe do aluno, com origem, data e força.
 * O que fica gravado é o fato, nunca a transcrição da conversa.
 */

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

// ─── Extrator determinístico (sem IA) ────────────────────────────────────────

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

// ─── Forma de tratamento (sem apelido/vocativo inventado) ───────────────────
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
