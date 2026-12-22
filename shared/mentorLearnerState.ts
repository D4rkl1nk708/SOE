/**
 * Estado do aluno fora do LLM (P1: D1, D2, C1, C3, C10).
 *
 * Regras puras e auditáveis: nenhuma função aqui lê disco, rede ou IA, e
 * nenhuma estima domínio "na cabeça do modelo". O estado por tópico sai de
 * tentativas datadas com fórmula explícita e trilha de contribuições, o
 * contexto entregue ao LLM é um objeto completo (campo ausente é `null`
 * declarado, nunca omitido), as três camadas de memória do CoALA ficam
 * separadas por tipo e fato substituído sai do ativo sem apagar o histórico
 * (validade bi-temporal em tabela local, sem graph DB nem serviço).
 *
 * Nada aqui cala o Mentor: ordenação e validade organizam o que ele enxerga;
 * não existe limiar que suprima fala.
 */

const DAY = 86_400_000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function toMillis(at: number | string): number {
  const value = typeof at === "number" ? at : Date.parse(at);
  return Number.isFinite(value) ? value : NaN;
}

/** Dificuldade aceita 0..1 ou escala 1..5; devolve sempre 0..1. */
export function normalizeDifficulty(difficulty: number | undefined): number {
  if (difficulty == null || !Number.isFinite(difficulty)) return 0.5;
  if (difficulty > 1) return clamp01((difficulty - 1) / 4);
  return clamp01(difficulty);
}

/* ------------------------------------------------------------------ */
/* D1 — estado por tópico a partir de tentativas, com EMA e recência  */
/* ------------------------------------------------------------------ */

export interface AttemptEvidence {
  id?: string;
  topic: string;
  correct: boolean;
  /** Epoch ms ou ISO. */
  at: number | string;
  /** 0..1 ou 1..5; ausente = média (0,5). */
  difficulty?: number;
  /** Confiança declarada pelo aluno, 0..1. */
  confidence?: number;
}

export interface AttemptContribution {
  id: string | null;
  at: number;
  correct: boolean;
  difficulty: number;
  confidence: number | null;
  /** Peso de recência × dificuldade usado na média ponderada. */
  weight: number;
  /** Alpha da EMA aplicado nesta tentativa. */
  alpha: number;
  /** EMA imediatamente depois desta tentativa. */
  emaAfter: number;
}

export interface TopicLearnerState {
  topic: string;
  attempts: number;
  correct: number;
  /** Acerto bruto 0..1; `null` sem tentativa (não afirma nada). */
  accuracy: number | null;
  /** EMA sequencial do acerto, alpha maior em questão difícil. */
  emaAccuracy: number | null;
  /** Acerto ponderado por recência (meia-vida) e dificuldade. */
  recencyWeightedAccuracy: number | null;
  /**
   * Domínio auditável 0..1 = 0,65·EMA + 0,35·ponderado por recência.
   * `null` sem evidência — ausência de dado não vira zero disfarçado.
   */
  mastery: number | null;
  /** 0..1 — quanto a evidência ainda é fresca (meia-vida desde a última). */
  freshness: number;
  difficultyMean: number | null;
  confidenceMean: number | null;
  /** Confiança média − acerto: positivo = superconfiante. */
  calibrationGap: number | null;
  /** Erros com confiança declarada ≥ 0,8. */
  confidentErrors: number;
  lastAttemptAt: number | null;
  daysSinceLastAttempt: number | null;
  /** Trilha completa: dá para refazer a conta tentativa a tentativa. */
  audit: AttemptContribution[];
}

export interface LearnerStateOptions {
  now?: number;
  /** Meia-vida da recência em dias (padrão 14). */
  halfLifeDays?: number;
}

export interface LearnerState {
  generatedAt: number;
  halfLifeDays: number;
  /** Ordenado do menor domínio para o maior; sem evidência vai ao fim. */
  topics: TopicLearnerState[];
}

function topicState(
  topic: string,
  attempts: AttemptEvidence[],
  now: number,
  halfLifeDays: number,
): TopicLearnerState {
  const sorted = attempts
    .map((attempt) => ({ attempt, at: toMillis(attempt.at) }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => a.at - b.at);

  const audit: AttemptContribution[] = [];
  let ema: number | null = null;
  let weightedCorrect = 0;
  let weightedTotal = 0;
  let difficultySum = 0;
  let confidenceSum = 0;
  let confidenceCount = 0;
  let confidentErrors = 0;
  let correct = 0;

  for (const { attempt, at } of sorted) {
    const difficulty = normalizeDifficulty(attempt.difficulty);
    const confidence =
      attempt.confidence == null || !Number.isFinite(attempt.confidence)
        ? null
        : clamp01(attempt.confidence);
    const outcome = attempt.correct ? 1 : 0;
    if (attempt.correct) correct += 1;
    if (!attempt.correct && confidence != null && confidence >= 0.8) {
      confidentErrors += 1;
    }
    difficultySum += difficulty;
    if (confidence != null) {
      confidenceSum += confidence;
      confidenceCount += 1;
    }

    const ageDays = Math.max(0, (now - at) / DAY);
    const weight = Math.pow(0.5, ageDays / halfLifeDays) * (0.5 + difficulty);
    weightedCorrect += weight * outcome;
    weightedTotal += weight;

    const alpha: number = ema == null ? 1 : 0.2 + 0.3 * difficulty;
    ema = ema == null ? outcome : ema + alpha * (outcome - ema);

    audit.push({
      id: attempt.id ?? null,
      at,
      correct: attempt.correct,
      difficulty,
      confidence,
      weight,
      alpha,
      emaAfter: ema,
    });
  }

  const count = sorted.length;
  const lastAttemptAt = count > 0 ? sorted[count - 1].at : null;
  const daysSinceLastAttempt =
    lastAttemptAt == null ? null : Math.max(0, (now - lastAttemptAt) / DAY);
  const recencyWeightedAccuracy =
    weightedTotal > 0 ? weightedCorrect / weightedTotal : null;
  const mastery =
    ema == null || recencyWeightedAccuracy == null
      ? null
      : clamp01(0.65 * ema + 0.35 * recencyWeightedAccuracy);
  const accuracy = count > 0 ? correct / count : null;
  const confidenceMean =
    confidenceCount > 0 ? confidenceSum / confidenceCount : null;

  return {
    topic,
    attempts: count,
    correct,
    accuracy,
    emaAccuracy: ema,
    recencyWeightedAccuracy,
    mastery,
    freshness:
      daysSinceLastAttempt == null
        ? 0
        : Math.pow(0.5, daysSinceLastAttempt / halfLifeDays),
    difficultyMean: count > 0 ? difficultySum / count : null,
    confidenceMean,
    calibrationGap:
      confidenceMean == null || accuracy == null
        ? null
        : confidenceMean - accuracy,
    confidentErrors,
    lastAttemptAt,
    daysSinceLastAttempt,
    audit,
  };
}

/**
 * Constrói o estado de todos os tópicos presentes nas tentativas.
 * Tópico pedido em `topics` sem tentativa entra com `mastery: null`
 * (sem dado declarado), nunca com zero inventado.
 */
export function buildLearnerState(
  attempts: AttemptEvidence[],
  options: LearnerStateOptions & { topics?: string[] } = {},
): LearnerState {
  const now = options.now ?? Date.now();
  const halfLifeDays = Math.max(1, options.halfLifeDays ?? 14);
  const byTopic = new Map<string, AttemptEvidence[]>();
  for (const topic of options.topics ?? []) {
    if (topic) byTopic.set(topic, []);
  }
  for (const attempt of attempts) {
    if (!attempt?.topic) continue;
    const list = byTopic.get(attempt.topic) ?? [];
    list.push(attempt);
    byTopic.set(attempt.topic, list);
  }
  const topics = [...byTopic.entries()]
    .map(([topic, list]) => topicState(topic, list, now, halfLifeDays))
    .sort((a, b) => {
      if (a.mastery == null && b.mastery == null) {
        return a.topic.localeCompare(b.topic);
      }
      if (a.mastery == null) return 1;
      if (b.mastery == null) return -1;
      return a.mastery - b.mastery || a.topic.localeCompare(b.topic);
    });
  return { generatedAt: now, halfLifeDays, topics };
}

export function learnerStateForTopic(
  state: LearnerState,
  topic: string,
): TopicLearnerState | null {
  return state.topics.find((entry) => entry.topic === topic) ?? null;
}

/* ------------------------------------------------------------------ */
/* D2 — contexto explícito completo + ablation por campo              */
/* ------------------------------------------------------------------ */

export const EXPLICIT_CONTEXT_FIELDS = [
  "topic",
  "editalTopic",
  "mastery",
  "accuracy",
  "attempts",
  "daysSinceLastAttempt",
  "difficultyMean",
  "confidenceMean",
  "calibrationGap",
  "confidentErrors",
  "markedAlternative",
  "correctAlternative",
  "errorCause",
  "history",
] as const;

export type ExplicitContextField = (typeof EXPLICIT_CONTEXT_FIELDS)[number];

/**
 * Tudo que o LLM pode usar, declarado campo a campo. Campo sem dado é
 * `null` explícito — o modelo não precisa (nem pode) "perceber" o resto.
 */
export interface ExplicitLearnerContext {
  topic: string | null;
  editalTopic: string | null;
  mastery: number | null;
  accuracy: number | null;
  attempts: number | null;
  daysSinceLastAttempt: number | null;
  difficultyMean: number | null;
  confidenceMean: number | null;
  calibrationGap: number | null;
  confidentErrors: number | null;
  markedAlternative: string | null;
  correctAlternative: string | null;
  errorCause: string | null;
  history: string[] | null;
}

export interface ExplicitContextInput {
  state: TopicLearnerState;
  editalTopic?: string | null;
  markedAlternative?: string | null;
  correctAlternative?: string | null;
  errorCause?: string | null;
  history?: string[] | null;
}

export function buildExplicitContext(
  input: ExplicitContextInput,
): ExplicitLearnerContext {
  const { state } = input;
  return {
    topic: state.topic,
    editalTopic: input.editalTopic ?? null,
    mastery: state.mastery,
    accuracy: state.accuracy,
    attempts: state.attempts,
    daysSinceLastAttempt: state.daysSinceLastAttempt,
    difficultyMean: state.difficultyMean,
    confidenceMean: state.confidenceMean,
    calibrationGap: state.calibrationGap,
    confidentErrors: state.confidentErrors,
    markedAlternative: input.markedAlternative ?? null,
    correctAlternative: input.correctAlternative ?? null,
    errorCause: input.errorCause ?? null,
    history: input.history ? [...input.history] : null,
  };
}

export function contextCompleteness(context: ExplicitLearnerContext): {
  present: ExplicitContextField[];
  missing: ExplicitContextField[];
} {
  const present: ExplicitContextField[] = [];
  const missing: ExplicitContextField[] = [];
  for (const field of EXPLICIT_CONTEXT_FIELDS) {
    const value = context[field];
    if (value == null || (Array.isArray(value) && value.length === 0)) {
      missing.push(field);
    } else {
      present.push(field);
    }
  }
  return { present, missing };
}

export type ContextAction =
  | "gather_evidence"
  | "repair_concept"
  | "review"
  | "advance";

export interface ContextDecision {
  topic: string | null;
  action: ContextAction;
  /** Prioridade de ordenação (maior = antes). Ordena; nunca bloqueia. */
  priority: number;
  /** Campos que de fato pesaram na decisão, para auditoria. */
  basedOn: ExplicitContextField[];
}

/**
 * Decisão determinística a partir SÓ do contexto explícito. Cada campo
 * presente contribui para a prioridade, de modo que remover um campo
 * (ablation) muda o resultado de forma detectável — é assim que se prova
 * que o campo importa, em vez de confiar que o modelo o usou.
 */
export function decideFromContext(
  context: ExplicitLearnerContext,
): ContextDecision {
  const basedOn: ExplicitContextField[] = [];
  let priority = 0;
  const add = (field: ExplicitContextField, points: number) => {
    priority += points;
    basedOn.push(field);
  };

  if (context.topic != null) add("topic", 1);
  if (context.editalTopic != null) add("editalTopic", 2);
  if (context.mastery != null) add("mastery", (1 - context.mastery) * 40);
  if (context.accuracy != null) add("accuracy", (1 - context.accuracy) * 10);
  if (context.attempts != null) {
    add("attempts", Math.min(context.attempts, 20) * 0.5);
  }
  if (context.daysSinceLastAttempt != null) {
    add(
      "daysSinceLastAttempt",
      Math.min(context.daysSinceLastAttempt, 60) * 0.3,
    );
  }
  if (context.difficultyMean != null) {
    add("difficultyMean", context.difficultyMean * 5);
  }
  if (context.confidenceMean != null) {
    add("confidenceMean", context.confidenceMean * 4);
  }
  if (context.calibrationGap != null) {
    add("calibrationGap", Math.abs(context.calibrationGap) * 12);
  }
  if (context.confidentErrors != null) {
    add("confidentErrors", context.confidentErrors * 3);
  }
  if (context.markedAlternative != null) add("markedAlternative", 3);
  if (context.correctAlternative != null) add("correctAlternative", 3);
  if (
    context.markedAlternative != null &&
    context.correctAlternative != null &&
    context.markedAlternative !== context.correctAlternative
  ) {
    priority += 6;
  }
  if (context.errorCause != null) add("errorCause", 4);
  if (context.history != null && context.history.length > 0) {
    add("history", Math.min(context.history.length, 10));
  }

  let action: ContextAction;
  if (context.mastery == null || (context.attempts ?? 0) === 0) {
    action = "gather_evidence";
  } else if (
    context.confidentErrors != null &&
    context.confidentErrors > 0 &&
    context.mastery < 0.7
  ) {
    action = "repair_concept";
  } else if (
    context.mastery < 0.6 ||
    (context.daysSinceLastAttempt ?? 0) >= 14
  ) {
    action = "review";
  } else {
    action = "advance";
  }

  return { topic: context.topic, action, priority, basedOn };
}

export interface AblationResult {
  field: ExplicitContextField;
  /** Contexto com o campo removido (`null` declarado). */
  ablated: ExplicitLearnerContext;
  before: ContextDecision;
  after: ContextDecision;
  /** `true` se ação, prioridade ou base mudaram de forma detectável. */
  changed: boolean;
  priorityDelta: number;
}

export function ablateContextField(
  context: ExplicitLearnerContext,
  field: ExplicitContextField,
): AblationResult {
  const ablated: ExplicitLearnerContext = { ...context, [field]: null };
  const before = decideFromContext(context);
  const after = decideFromContext(ablated);
  return {
    field,
    ablated,
    before,
    after,
    changed: JSON.stringify(before) !== JSON.stringify(after),
    priorityDelta: after.priority - before.priority,
  };
}

/** Ablation de todos os campos, um de cada vez, sobre o mesmo contexto. */
export function ablateAllContextFields(
  context: ExplicitLearnerContext,
): AblationResult[] {
  return EXPLICIT_CONTEXT_FIELDS.map((field) =>
    ablateContextField(context, field),
  );
}

/* ------------------------------------------------------------------ */
/* C1 — camadas CoALA: episódica, semântica e procedural separadas   */
/* ------------------------------------------------------------------ */

export type MemoryLayer = "episodic" | "semantic" | "procedural";

export interface EpisodicEntry {
  layer: "episodic";
  id: string;
  at: number;
  topic: string;
  kind: "attempt" | "error" | "session";
  correct: boolean | null;
  detail: string | null;
}

export interface SemanticEntry {
  layer: "semantic";
  id: string;
  topic: string;
  /** Fato consolidado sobre o aluno/tópico, derivado de evidência. */
  statement: string;
  mastery: number | null;
  attempts: number;
}

export interface ProceduralEntry {
  layer: "procedural";
  id: string;
  topic: string | null;
  /** Estratégia que foi tentada (ex.: "questão-primeiro", "dica-graduada"). */
  strategy: string;
  outcome: "worked" | "failed" | "unknown";
  evidenceIds: string[];
}

export interface MemoryLayers {
  episodic: EpisodicEntry[];
  semantic: SemanticEntry[];
  procedural: ProceduralEntry[];
}

export interface StrategyEvidence {
  id?: string;
  topic?: string | null;
  strategy: string;
  worked: boolean | null;
  evidenceIds?: string[];
}

/**
 * Monta as três camadas sem misturar: episódio é evento datado, semântica é
 * fato consolidado derivado do estado, procedural é estratégia com desfecho.
 * Nenhuma camada guarda o conteúdo da outra.
 */
export function buildMemoryLayers(input: {
  attempts?: AttemptEvidence[];
  state?: LearnerState;
  strategies?: StrategyEvidence[];
}): MemoryLayers {
  const episodic: EpisodicEntry[] = (input.attempts ?? [])
    .map((attempt, index) => ({
      layer: "episodic" as const,
      id: attempt.id ?? `episode-${index}`,
      at: toMillis(attempt.at),
      topic: attempt.topic,
      kind: attempt.correct ? ("attempt" as const) : ("error" as const),
      correct: attempt.correct,
      detail: null,
    }))
    .filter((entry) => Number.isFinite(entry.at) && entry.topic)
    .sort((a, b) => a.at - b.at);

  const semantic: SemanticEntry[] = (input.state?.topics ?? []).map(
    (topic) => ({
      layer: "semantic" as const,
      id: `semantic:${topic.topic}`,
      topic: topic.topic,
      statement:
        topic.mastery == null
          ? `sem evidência registrada em ${topic.topic}`
          : `domínio ${topic.mastery.toFixed(2)} em ${topic.topic} ` +
            `(${topic.correct}/${topic.attempts} acertos)`,
      mastery: topic.mastery,
      attempts: topic.attempts,
    }),
  );

  const procedural: ProceduralEntry[] = (input.strategies ?? []).map(
    (strategy, index) => ({
      layer: "procedural" as const,
      id: strategy.id ?? `strategy-${index}`,
      topic: strategy.topic ?? null,
      strategy: strategy.strategy,
      outcome:
        strategy.worked == null
          ? "unknown"
          : strategy.worked
            ? "worked"
            : "failed",
      evidenceIds: [...(strategy.evidenceIds ?? [])],
    }),
  );

  return { episodic, semantic, procedural };
}

/** Recupera só da camada pedida — episódio não vaza para semântica etc. */
export function retrieveFromLayer(
  layers: MemoryLayers,
  layer: MemoryLayer,
  topic?: string,
): Array<EpisodicEntry | SemanticEntry | ProceduralEntry> {
  const entries = layers[layer] as Array<
    EpisodicEntry | SemanticEntry | ProceduralEntry
  >;
  if (!topic) return [...entries];
  return entries.filter((entry) => entry.topic === topic);
}

/* ------------------------------------------------------------------ */
/* C3/C10 — validade temporal bi-temporal, histórico preservado       */
/* ------------------------------------------------------------------ */

/**
 * Fato com dois tempos: quando valeu no mundo (`validFrom`/`validTo`) e
 * quando o sistema soube (`recordedAt`/`supersededAt`). Substituir fecha os
 * dois intervalos do fato antigo e acrescenta o novo — nada é apagado.
 */
export interface TemporalFact {
  id: string;
  key: string;
  value: string;
  validFrom: number;
  validTo: number | null;
  recordedAt: number;
  supersededAt: number | null;
  supersededBy: string | null;
  source: string | null;
}

export interface AssertFactInput {
  id: string;
  key: string;
  value: string;
  /** Quando o fato passou a valer; padrão = agora. */
  validFrom?: number;
  source?: string | null;
}

/**
 * Registra um fato novo. O fato ativo anterior da mesma chave sai do ativo
 * (validade fechada no início do novo, registro fechado agora) mas continua
 * no histórico consultável.
 */
export function assertTemporalFact(
  facts: TemporalFact[],
  input: AssertFactInput,
  now: number,
): {
  facts: TemporalFact[];
  fact: TemporalFact;
  superseded: TemporalFact | null;
} {
  const validFrom = input.validFrom ?? now;
  const fact: TemporalFact = {
    id: input.id,
    key: input.key,
    value: input.value,
    validFrom,
    validTo: null,
    recordedAt: now,
    supersededAt: null,
    supersededBy: null,
    source: input.source ?? null,
  };
  let superseded: TemporalFact | null = null;
  const next = facts.map((existing) => {
    if (
      existing.key === input.key &&
      existing.supersededAt == null &&
      existing.validTo == null
    ) {
      superseded = {
        ...existing,
        validTo: validFrom,
        supersededAt: now,
        supersededBy: input.id,
      };
      return superseded;
    }
    return existing;
  });
  next.push(fact);
  return { facts: next, fact, superseded };
}

/** Fatos ativos agora (ou em `at`): validade aberta cobrindo o instante. */
export function activeTemporalFacts(
  facts: TemporalFact[],
  at: number,
): TemporalFact[] {
  return facts.filter(
    (fact) =>
      fact.validFrom <= at && (fact.validTo == null || at < fact.validTo),
  );
}

/** O que valia em `validAt`, com o conhecimento de hoje (histórico). */
export function temporalFactsValidAt(
  facts: TemporalFact[],
  validAt: number,
): TemporalFact[] {
  return activeTemporalFacts(facts, validAt);
}

/** O que o sistema acreditava em `recordedAt` (tempo de registro). */
export function temporalFactsKnownAt(
  facts: TemporalFact[],
  recordedAt: number,
): TemporalFact[] {
  return facts.filter(
    (fact) =>
      fact.recordedAt <= recordedAt &&
      (fact.supersededAt == null || recordedAt < fact.supersededAt),
  );
}

/**
 * Consulta bi-temporal: fato conhecido até `recordedAt` e válido em
 * `validAt`. Antes da substituição ser registrada, o fechamento de validade
 * do fato antigo ainda não era conhecido, então ele responde como ativo —
 * é exatamente a diferença entre os dois tempos.
 */
export function temporalFactsAsOf(
  facts: TemporalFact[],
  query: { validAt: number; recordedAt: number },
): TemporalFact[] {
  return facts.filter((fact) => {
    if (fact.recordedAt > query.recordedAt) return false;
    if (fact.validFrom > query.validAt) return false;
    if (fact.validTo == null || query.validAt < fact.validTo) return true;
    return fact.supersededAt != null && query.recordedAt < fact.supersededAt;
  });
}

/** Histórico completo de uma chave, do mais antigo ao mais recente. */
export function temporalFactHistory(
  facts: TemporalFact[],
  key: string,
): TemporalFact[] {
  return facts
    .filter((fact) => fact.key === key)
    .sort((a, b) => a.recordedAt - b.recordedAt);
}
