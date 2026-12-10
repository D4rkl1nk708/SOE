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
