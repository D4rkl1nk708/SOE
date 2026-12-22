/**
 * Reflexão offline votada por evidência (P5: C5, C6, C7, C2, C4, A10).
 *
 * Regras puras, sem I/O e sem IA: insight só nasce vinculado a episódio-
 * fonte, voto exige episódio, evidência contrária derruba confiança e pode
 * refutar, insight novo só vale depois de passar por episódios retidos
 * (fora das fontes), nota de episódio tem bruto imutável com só o atributo
 * derivado evoluindo, heat apenas ordena a recuperação e pensamento
 * candidato persiste ordenado por motivação.
 *
 * Nada aqui deleta, cala ou suprime: refutado, frio ou pouco motivado
 * continua na lista, só muda de posição/confiança. Não existe limiar de
 * silêncio neste módulo.
 */

const DAY = 86_400_000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/* ------------------------------------------------------------------ */
/* C5 — insights ADD/UPVOTE/DOWNVOTE/EDIT vinculados a episódios      */
/* ------------------------------------------------------------------ */

export type InsightStatus = "candidate" | "validated" | "refuted";

export interface InsightEvent {
  op: "ADD" | "UPVOTE" | "DOWNVOTE" | "EDIT" | "VALIDATE" | "REFUTE";
  at: number;
  episodeIds: string[];
  previousText?: string;
}

export interface InsightValidation {
  at: number;
  heldOutEpisodeIds: string[];
  supports: number;
  contradicts: number;
}

export interface Insight {
  id: string;
  text: string;
  topic: string | null;
  /** Episódios que sustentam o insight. Nunca vazio num insight nascido. */
  sourceEpisodeIds: string[];
  upvotes: number;
  downvotes: number;
  /** (up+1)/(up+down+2): sobe com evidência a favor, cai com contrária. */
  confidence: number;
  status: InsightStatus;
  validation: InsightValidation | null;
  createdAt: number;
  updatedAt: number;
  history: InsightEvent[];
}

export type InsightOp =
  | {
      type: "ADD";
      id: string;
      text: string;
      topic?: string | null;
      sourceEpisodeIds: string[];
    }
  | { type: "UPVOTE"; id: string; episodeId: string }
  | { type: "DOWNVOTE"; id: string; episodeId: string }
  | { type: "EDIT"; id: string; text: string; episodeId: string };

export interface InsightOpResult {
  insights: Insight[];
  insight: Insight | null;
  applied: boolean;
  /** Motivo quando `applied` é falso (ex.: "missing_source"). */
  reason: string | null;
}

function insightConfidence(upvotes: number, downvotes: number): number {
  return (upvotes + 1) / (upvotes + downvotes + 2);
}

function rejected(insights: Insight[], reason: string): InsightOpResult {
  return { insights, insight: null, applied: false, reason };
}

/**
 * Aplica uma operação de insight (estilo ExpeL). Sem episódio-fonte o
 * insight não nasce, voto sem episódio não conta e edição sem episódio não
 * entra. `knownEpisodeIds`, quando passado, exige fonte existente.
 */
export function applyInsightOp(
  insights: Insight[],
  op: InsightOp,
  now: number,
  knownEpisodeIds?: ReadonlySet<string>,
): InsightOpResult {
  const sourceKnown = (episodeId: string) =>
    !knownEpisodeIds || knownEpisodeIds.has(episodeId);

  if (op.type === "ADD") {
    const sources = [...new Set(op.sourceEpisodeIds.filter(Boolean))];
    if (sources.length === 0) return rejected(insights, "missing_source");
    if (!sources.every(sourceKnown)) {
      return rejected(insights, "unknown_source");
    }
    if (insights.some((insight) => insight.id === op.id)) {
      return rejected(insights, "duplicate_id");
    }
    if (!op.text.trim()) return rejected(insights, "missing_text");
    const insight: Insight = {
      id: op.id,
      text: op.text,
      topic: op.topic ?? null,
      sourceEpisodeIds: sources,
      upvotes: 1,
      downvotes: 0,
      confidence: insightConfidence(1, 0),
      status: "candidate",
      validation: null,
      createdAt: now,
      updatedAt: now,
      history: [{ op: "ADD", at: now, episodeIds: sources }],
    };
    return {
      insights: [...insights, insight],
      insight,
      applied: true,
      reason: null,
    };
  }

  const index = insights.findIndex((insight) => insight.id === op.id);
  if (index < 0) return rejected(insights, "unknown_insight");
  if (!op.episodeId) return rejected(insights, "missing_source");
  if (!sourceKnown(op.episodeId)) {
    return rejected(insights, "unknown_source");
  }
  const current = insights[index];
  let next: Insight;

  if (op.type === "EDIT") {
    if (!op.text.trim()) return rejected(insights, "missing_text");
    next = {
      ...current,
      text: op.text,
      sourceEpisodeIds: [
        ...new Set([...current.sourceEpisodeIds, op.episodeId]),
      ],
      // Texto novo precisa passar de novo pelos episódios retidos (C6).
      status: "candidate",
      validation: null,
      updatedAt: now,
      history: [
        ...current.history,
        {
          op: "EDIT",
          at: now,
          episodeIds: [op.episodeId],
          previousText: current.text,
        },
      ],
    };
  } else {
    const upvotes = current.upvotes + (op.type === "UPVOTE" ? 1 : 0);
    const downvotes = current.downvotes + (op.type === "DOWNVOTE" ? 1 : 0);
    next = {
      ...current,
      upvotes,
      downvotes,
      confidence: insightConfidence(upvotes, downvotes),
      sourceEpisodeIds:
        op.type === "UPVOTE"
          ? [...new Set([...current.sourceEpisodeIds, op.episodeId])]
          : current.sourceEpisodeIds,
      // Evidência contrária majoritária refuta; o insight fica registrado.
      status:
        downvotes > upvotes
          ? "refuted"
          : current.status === "refuted"
            ? "candidate"
            : current.status,
      updatedAt: now,
      history: [
        ...current.history,
        { op: op.type, at: now, episodeIds: [op.episodeId] },
      ],
    };
  }

  const updated = [...insights];
  updated[index] = next;
  return { insights: updated, insight: next, applied: true, reason: null };
}

/**
 * Ordena insights por confiança (desempate: mais recente). Todos voltam,
 * inclusive refutados — ordenação não é supressão.
 */
export function rankInsights(insights: Insight[]): Insight[] {
  return [...insights].sort(
    (a, b) => b.confidence - a.confidence || b.updatedAt - a.updatedAt,
  );
}

/* ------------------------------------------------------------------ */
/* C6 — validação em episódios retidos antes de o insight valer       */
/* ------------------------------------------------------------------ */

export interface HeldOutEpisode {
  id: string;
  topic?: string | null;
  at: number;
  /** Ids de insights que este episódio sustenta / contradiz. */
  supports?: string[];
  contradicts?: string[];
}

export interface InsightValidationResult {
  insights: Insight[];
  insight: Insight | null;
  applied: boolean;
  reason: string | null;
  supports: number;
  contradicts: number;
  /** Episódios retidos de fato usados (fontes excluídas). */
  usedEpisodeIds: string[];
}

/**
 * Testa o insight em episódios retidos — episódios que NÃO são fonte dele.
 * Só vale (status "validated") se houver sustentação retida maior que a
 * contradição; contradição maior ou igual refuta. Sem episódio retido
 * relevante, continua candidato: não vale ainda, mas também não some.
 */
export function validateInsightOnHeldOut(
  insights: Insight[],
  insightId: string,
  heldOut: HeldOutEpisode[],
  now: number,
): InsightValidationResult {
  const index = insights.findIndex((insight) => insight.id === insightId);
  if (index < 0) {
    return {
      insights,
      insight: null,
      applied: false,
      reason: "unknown_insight",
      supports: 0,
      contradicts: 0,
      usedEpisodeIds: [],
    };
  }
  const current = insights[index];
  const sources = new Set(current.sourceEpisodeIds);
  const retained = heldOut.filter((episode) => !sources.has(episode.id));
  const supporting = retained.filter((episode) =>
    episode.supports?.includes(insightId),
  );
  const contradicting = retained.filter((episode) =>
    episode.contradicts?.includes(insightId),
  );
  const supports = supporting.length;
  const contradicts = contradicting.length;
  const usedEpisodeIds = [...supporting, ...contradicting].map(
    (episode) => episode.id,
  );

  if (supports === 0 && contradicts === 0) {
    return {
      insights,
      insight: current,
      applied: false,
      reason: "no_held_out_evidence",
      supports,
      contradicts,
      usedEpisodeIds,
    };
  }

  const validated = supports > contradicts;
  const next: Insight = {
    ...current,
    status: validated ? "validated" : "refuted",
    validation: {
      at: now,
      heldOutEpisodeIds: usedEpisodeIds,
      supports,
      contradicts,
    },
    updatedAt: now,
    history: [
      ...current.history,
      {
        op: validated ? "VALIDATE" : "REFUTE",
        at: now,
        episodeIds: usedEpisodeIds,
      },
    ],
  };
  const updated = [...insights];
  updated[index] = next;
  return {
    insights: updated,
    insight: next,
    applied: true,
    reason: null,
    supports,
    contradicts,
    usedEpisodeIds,
  };
}

/**
 * Insight só pode ser afirmado como fato depois da validação retida.
 * Candidato/refutado continua visível e ordenável — isto governa o que se
 * afirma, nunca se o Mentor fala.
 */
export function isInsightUsable(insight: Insight): boolean {
  return insight.status === "validated" && insight.validation != null;
}

/* ------------------------------------------------------------------ */
/* C7 — pré-computação versionada por hash do snapshot                */
/* ------------------------------------------------------------------ */

/** JSON estável: chaves ordenadas em qualquer profundidade. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

/** Hash determinístico (cyrb53) do snapshot; `relevantKeys` projeta o topo. */
export function hashSnapshot(
  snapshot: unknown,
  relevantKeys?: string[],
): string {
  let projected: unknown = snapshot;
  if (
    relevantKeys &&
    snapshot !== null &&
    typeof snapshot === "object" &&
    !Array.isArray(snapshot)
  ) {
    const record = snapshot as Record<string, unknown>;
    const picked: Record<string, unknown> = {};
    for (const key of relevantKeys) picked[key] = record[key] ?? null;
    projected = picked;
  }
  const text = stableStringify(projected);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return combined.toString(16).padStart(14, "0");
}

export interface ReflectionCache<T> {
  snapshotHash: string;
  computedAt: number;
  value: T;
}

export function makeReflectionCache<T>(
  snapshot: unknown,
  value: T,
  now: number,
  relevantKeys?: string[],
): ReflectionCache<T> {
  return {
    snapshotHash: hashSnapshot(snapshot, relevantKeys),
    computedAt: now,
    value,
  };
}

export function isReflectionCacheValid<T>(
  cache: ReflectionCache<T> | null,
  snapshot: unknown,
  relevantKeys?: string[],
): boolean {
  return (
    cache != null && cache.snapshotHash === hashSnapshot(snapshot, relevantKeys)
  );
}

/**
 * Devolve o cache se o snapshot relevante não mudou; se mudou, invalida
 * (cache `null` + motivo) para a pré-computação ser refeita no wake.
 */
export function invalidateIfSnapshotChanged<T>(
  cache: ReflectionCache<T> | null,
  snapshot: unknown,
  relevantKeys?: string[],
): { valid: boolean; cache: ReflectionCache<T> | null; reason: string | null } {
  if (cache == null) {
    return { valid: false, cache: null, reason: "no_cache" };
  }
  if (isReflectionCacheValid(cache, snapshot, relevantKeys)) {
    return { valid: true, cache, reason: null };
  }
  return { valid: false, cache: null, reason: "snapshot_changed" };
}

/* ------------------------------------------------------------------ */
/* C2 — nota de episódio: bruto imutável, só derivado evolui          */
/* ------------------------------------------------------------------ */

export interface EpisodeNoteRaw {
  episodeId: string;
  text: string;
  at: number;
}

export interface EpisodeNoteDerived {
  topic: string | null;
  errorKind: string | null;
  tags: string[];
  linkedEpisodeIds: string[];
  accessCount: number;
  lastAccessedAt: number | null;
  revision: number;
  updatedAt: number;
}

export interface EpisodeNote {
  id: string;
  /** Episódio bruto, congelado: nunca muda depois de criado. */
  raw: Readonly<EpisodeNoteRaw>;
  /** Atributos derivados, os únicos que evoluem (ligação, tags, heat). */
  derived: EpisodeNoteDerived;
}

export function createEpisodeNote(input: {
  id: string;
  episodeId: string;
  rawText: string;
  at: number;
  topic?: string | null;
  errorKind?: string | null;
  tags?: string[];
  linkedEpisodeIds?: string[];
}): EpisodeNote {
  return {
    id: input.id,
    raw: Object.freeze({
      episodeId: input.episodeId,
      text: input.rawText,
      at: input.at,
    }),
    derived: {
      topic: input.topic ?? null,
      errorKind: input.errorKind ?? null,
      tags: [...(input.tags ?? [])],
      linkedEpisodeIds: [...(input.linkedEpisodeIds ?? [])],
      accessCount: 0,
      lastAccessedAt: null,
      revision: 0,
      updatedAt: input.at,
    },
  };
}

export interface EpisodeNotePatch {
  topic?: string | null;
  errorKind?: string | null;
  tags?: string[];
  linkedEpisodeIds?: string[];
}

/**
 * Evolui só o atributo derivado. Tentativa de mexer no bruto (via objeto
 * frouxo de runtime) é recusada e a nota volta intacta.
 */
export function evolveEpisodeNote(
  note: EpisodeNote,
  patch: EpisodeNotePatch,
  now: number,
): { note: EpisodeNote; applied: boolean; reason: string | null } {
  if (patch != null && typeof patch === "object" && "raw" in patch) {
    return { note, applied: false, reason: "raw_immutable" };
  }
  return {
    note: {
      id: note.id,
      raw: note.raw,
      derived: {
        ...note.derived,
        topic: patch.topic !== undefined ? patch.topic : note.derived.topic,
        errorKind:
          patch.errorKind !== undefined
            ? patch.errorKind
            : note.derived.errorKind,
        tags: patch.tags ? [...patch.tags] : note.derived.tags,
        linkedEpisodeIds: patch.linkedEpisodeIds
          ? [...patch.linkedEpisodeIds]
          : note.derived.linkedEpisodeIds,
        revision: note.derived.revision + 1,
        updatedAt: now,
      },
    },
    applied: true,
    reason: null,
  };
}

export function episodeNotesForTopic(
  notes: EpisodeNote[],
  topic: string,
): EpisodeNote[] {
  return notes.filter((note) => note.derived.topic === topic);
}

export function episodeNotesForError(
  notes: EpisodeNote[],
  errorKind: string,
): EpisodeNote[] {
  return notes.filter((note) => note.derived.errorKind === errorKind);
}

/* ------------------------------------------------------------------ */
/* C4 — heat ordena a recuperação, nunca deleta nem silencia          */
/* ------------------------------------------------------------------ */

export interface HeatInputs {
  accessCount: number;
  lastAccessedAt: number | null;
  linkedCount: number;
  createdAt: number;
}

/**
 * Heat estilo Memory OS: acessos + ligações + recência do último acesso.
 * É só chave de ordenação — heat zero não apaga nem esconde o item.
 */
export function heatScore(inputs: HeatInputs, now: number): number {
  const reference = inputs.lastAccessedAt ?? inputs.createdAt;
  const ageDays = Math.max(0, (now - reference) / DAY);
  const recency = Math.pow(0.5, ageDays / 7);
  return (
    Math.log1p(Math.max(0, inputs.accessCount)) * 2 +
    Math.log1p(Math.max(0, inputs.linkedCount)) +
    recency * 3
  );
}

export function episodeNoteHeat(note: EpisodeNote, now: number): number {
  return heatScore(
    {
      accessCount: note.derived.accessCount,
      lastAccessedAt: note.derived.lastAccessedAt,
      linkedCount: note.derived.linkedEpisodeIds.length,
      createdAt: note.raw.at,
    },
    now,
  );
}

/** Registra acesso no atributo derivado (o bruto não muda). */
export function recordEpisodeNoteAccess(
  note: EpisodeNote,
  now: number,
): EpisodeNote {
  return {
    id: note.id,
    raw: note.raw,
    derived: {
      ...note.derived,
      accessCount: note.derived.accessCount + 1,
      lastAccessedAt: now,
      revision: note.derived.revision + 1,
      updatedAt: now,
    },
  };
}

/**
 * Ordena notas da mais quente para a mais fria devolvendo TODAS: a mais
 * fria continua recuperável, só aparece por último.
 */
export function rankEpisodeNotesByHeat(
  notes: EpisodeNote[],
  now: number,
): Array<{ note: EpisodeNote; heat: number }> {
  return notes
    .map((note) => ({ note, heat: episodeNoteHeat(note, now) }))
    .sort((a, b) => b.heat - a.heat || a.note.raw.at - b.note.raw.at);
}

/* ------------------------------------------------------------------ */
/* A10 — pensamentos candidatos persistentes, ordenados por motivação */
/* ------------------------------------------------------------------ */

export type CandidateThoughtStatus =
  | "pending"
  | "delivered"
  | "dismissed_by_student";

export interface CandidateThought {
  id: string;
  topic: string | null;
  /** O que o Mentor pensou em falar, com a evidência que motivou. */
  text: string;
  evidenceIds: string[];
  /** Motivação 0..1 no nascimento. Sem limiar: 0 continua na fila. */
  motivation: number;
  createdAt: number;
  status: CandidateThoughtStatus;
}

export function addCandidateThought(
  thoughts: CandidateThought[],
  input: {
    id: string;
    text: string;
    topic?: string | null;
    evidenceIds: string[];
    motivation: number;
  },
  now: number,
): {
  thoughts: CandidateThought[];
  thought: CandidateThought | null;
  applied: boolean;
  reason: string | null;
} {
  if (input.evidenceIds.filter(Boolean).length === 0) {
    return {
      thoughts,
      thought: null,
      applied: false,
      reason: "missing_evidence",
    };
  }
  if (thoughts.some((thought) => thought.id === input.id)) {
    return { thoughts, thought: null, applied: false, reason: "duplicate_id" };
  }
  const thought: CandidateThought = {
    id: input.id,
    topic: input.topic ?? null,
    text: input.text,
    evidenceIds: [...new Set(input.evidenceIds.filter(Boolean))],
    motivation: clamp01(input.motivation),
    createdAt: now,
    status: "pending",
  };
  return {
    thoughts: [...thoughts, thought],
    thought,
    applied: true,
    reason: null,
  };
}

/**
 * Motivação efetiva = motivação + envelhecimento. Pensamento antigo sobe
 * na ordem com o tempo em vez de morrer de fome atrás dos novos.
 */
export function effectiveMotivation(
  thought: CandidateThought,
  now: number,
): number {
  const ageDays = Math.max(0, (now - thought.createdAt) / DAY);
  return thought.motivation + ageDays * 0.02;
}

/**
 * Todos os pendentes, ordenados por motivação efetiva. Nenhum limiar de
 * silêncio: motivação zero entra na lista, só fica por último.
 */
export function rankCandidateThoughts(
  thoughts: CandidateThought[],
  now: number,
): Array<{ thought: CandidateThought; effectiveMotivation: number }> {
  return thoughts
    .filter((thought) => thought.status === "pending")
    .map((thought) => ({
      thought,
      effectiveMotivation: effectiveMotivation(thought, now),
    }))
    .sort(
      (a, b) =>
        b.effectiveMotivation - a.effectiveMotivation ||
        a.thought.createdAt - b.thought.createdAt,
    );
}

export function setCandidateThoughtStatus(
  thoughts: CandidateThought[],
  id: string,
  status: CandidateThoughtStatus,
): CandidateThought[] {
  return thoughts.map((thought) =>
    thought.id === id ? { ...thought, status } : thought,
  );
}

/** Persistência: ida e volta JSON sem perder campo nem ordem. */
export function serializeCandidateThoughts(
  thoughts: CandidateThought[],
): string {
  return JSON.stringify(thoughts);
}

export function parseCandidateThoughts(text: string): CandidateThought[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const thoughts: CandidateThought[] = [];
  for (const entry of parsed) {
    if (entry == null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (
      typeof record.id !== "string" ||
      typeof record.text !== "string" ||
      !Array.isArray(record.evidenceIds) ||
      typeof record.createdAt !== "number"
    ) {
      continue;
    }
    thoughts.push({
      id: record.id,
      topic: typeof record.topic === "string" ? record.topic : null,
      text: record.text,
      evidenceIds: record.evidenceIds.filter(
        (id): id is string => typeof id === "string",
      ),
      motivation: clamp01(Number(record.motivation) || 0),
      createdAt: record.createdAt,
      status:
        record.status === "delivered" ||
        record.status === "dismissed_by_student"
          ? record.status
          : "pending",
    });
  }
  return thoughts;
}
