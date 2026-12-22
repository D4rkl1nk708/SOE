/**
 * Evidência da conversa, proxies de carga, questão-primeiro e discursiva
 * acionável (P9: D3, A7, E5, E6).
 *
 * Mecanismos:
 * - D3 (menor versão honesta): só turno que é RESPOSTA a pergunta do Mentor
 *   vira evidência estruturada {tópico, acerto/erro, tipo de erro} — e como
 *   HIPÓTESE revisável, nunca fato: o aluno confirma, contesta ou descarta, e
 *   o histórico da revisão fica. O custo (1 chamada de LLM por turno-resposta
 *   classificado) é declarado no próprio registro e no export agregado.
 * - A7: proxies de carga (matérias recentes, trocas, erros consecutivos,
 *   tempo na questão) ORDENAM os sinais pondo o compatível com o momento na
 *   frente. Ordenar não é suprimir: todos os sinais voltam, com o motivo do
 *   ranqueamento. Nenhuma falsa precisão de estado mental: o proxy é
 *   declarado como proxy, com os componentes visíveis.
 * - E5: questão-primeiro conforme a base medida do tópico; tópico zerado
 *   (sem base) ganha mini-explicação antes da questão, em vez de chute cego.
 * - E6: feedback de discursiva em itens acionáveis que o aluno aprova ou
 *   contesta um a um; a reescrita do trecho é MEDIDA (o que mudou, se os
 *   termos do item apareceram), sem nota inventada.
 *
 * Sem freio/cooldown/cap/supressão em nenhum caminho.
 */

function finite(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------- D3 -----

/** Tipo de turno no chat. Só `resposta_a_pergunta` gera evidência (D3). */
export type ChatTurnKind =
  | "resposta_a_pergunta"
  | "pergunta_do_aluno"
  | "comentario"
  | "comando";

export interface ChatAnswerClassification {
  topic: string;
  subject?: string;
  /** true = acertou, false = errou, null = inconclusivo. */
  correct: boolean | null;
  /** Tipo de erro quando errou (ex.: "conceito", "leitura", "cálculo"). */
  errorType?: string;
  /** Confiança do classificador 0..1. */
  confidence: number;
}

export type EvidenceStatus =
  | "hipotese"
  | "confirmada"
  | "contestada"
  | "descartada";

export interface ChatEvidence {
  id: string;
  topic: string;
  subject: string | null;
  outcome: "acerto" | "erro" | "inconclusivo";
  errorType: string | null;
  confidence: number;
  /** Nasce hipótese revisável; só o aluno confirma/contesta/descarta. */
  status: EvidenceStatus;
  /** Custo declarado: chamadas de LLM gastas para classificar o turno. */
  llmCalls: number;
  createdAtIso: string;
  reviewHistory: { status: EvidenceStatus; atIso: string; note?: string }[];
}

/**
 * D3 — turno-resposta vira evidência estruturada como hipótese revisável.
 * Qualquer outro tipo de turno devolve null com o motivo: conversa comum não
 * é minerada em silêncio, e o custo por turno fica declarado no registro.
 */
export function extractChatEvidence(input: {
  id: string;
  turnKind: ChatTurnKind;
  classification: ChatAnswerClassification;
  createdAtIso: string;
  /** Chamadas de LLM usadas na classificação (padrão honesto: 1). */
  llmCalls?: number;
}): { evidence: ChatEvidence | null; reason: string } {
  if (input.turnKind !== "resposta_a_pergunta") {
    return {
      evidence: null,
      reason: `turno do tipo ${input.turnKind} não gera evidência; só resposta a pergunta do Mentor é classificada`,
    };
  }
  const c = input.classification;
  const outcome =
    c.correct === true ? "acerto" : c.correct === false ? "erro" : "inconclusivo";
  return {
    reason: "turno-resposta classificado como hipótese revisável",
    evidence: {
      id: input.id,
      topic: c.topic,
      subject: c.subject ?? null,
      outcome,
      errorType: outcome === "erro" ? (c.errorType ?? "não classificado") : null,
      confidence: clamp(finite(c.confidence), 0, 1),
      status: "hipotese",
      llmCalls: Math.max(0, Math.floor(finite(input.llmCalls, 1))),
      createdAtIso: input.createdAtIso,
      reviewHistory: [],
    },
  };
}

/** Revisão pelo aluno: confirma, contesta ou descarta — com histórico. */
export function reviewChatEvidence(
  evidence: ChatEvidence,
  review: { status: Exclude<EvidenceStatus, "hipotese">; atIso: string; note?: string },
): ChatEvidence {
  return {
    ...evidence,
    status: review.status,
    reviewHistory: [
      ...evidence.reviewHistory,
      { status: review.status, atIso: review.atIso, note: review.note },
    ],
  };
}

/**
 * Export com custo declarado: quantas evidências, quantas chamadas de LLM no
 * total e por evidência. Custo escondido não existe neste caminho.
 */
export function exportEvidenceWithCost(evidence: ChatEvidence[]): {
  total: number;
  byStatus: Record<EvidenceStatus, number>;
  totalLlmCalls: number;
  llmCallsPerEvidence: number;
  costDeclaration: string;
} {
  const byStatus: Record<EvidenceStatus, number> = {
    hipotese: 0,
    confirmada: 0,
    contestada: 0,
    descartada: 0,
  };
  let totalLlmCalls = 0;
  for (const item of evidence) {
    byStatus[item.status] += 1;
    totalLlmCalls += item.llmCalls;
  }
  const total = evidence.length;
  return {
    total,
    byStatus,
    totalLlmCalls,
    llmCallsPerEvidence: total === 0 ? 0 : totalLlmCalls / total,
    costDeclaration:
      total === 0
        ? "nenhuma evidência de conversa; custo de classificação: 0 chamadas de LLM"
        : `${total} evidências de conversa custaram ${totalLlmCalls} chamadas de LLM ` +
          `(${(totalLlmCalls / total).toFixed(2)} por evidência, só em turno-resposta)`,
  };
}

// ---------------------------------------------------------------- A7 -----

export interface LoadProxies {
  /** Matérias distintas tocadas na janela recente. */
  recentSubjects: number;
  /** Trocas de matéria na janela recente. */
  subjectSwitches: number;
  /** Erros consecutivos mais recentes. */
  consecutiveErrors: number;
  /** Segundos na questão atual. */
  secondsOnQuestion: number;
}

export interface LoadEstimate {
  /** Proxy composto 0..1 — declarado como proxy, com componentes. */
  score: number;
  level: "baixa" | "media" | "alta";
  components: { name: string; contribution: number }[];
}

/**
 * A7 — proxy de carga a partir de sinais observáveis, com os componentes
 * expostos. Não afirma estado mental; estima demanda do momento para
 * ORDENAR sinais (nunca para calar nenhum).
 */
export function estimateLoad(proxies: LoadProxies): LoadEstimate {
  const components = [
    {
      name: "matérias recentes",
      contribution: clamp(finite(proxies.recentSubjects) / 6, 0, 1) * 0.25,
    },
    {
      name: "trocas de matéria",
      contribution: clamp(finite(proxies.subjectSwitches) / 8, 0, 1) * 0.25,
    },
    {
      name: "erros consecutivos",
      contribution: clamp(finite(proxies.consecutiveErrors) / 5, 0, 1) * 0.3,
    },
    {
      name: "tempo na questão",
      contribution: clamp(finite(proxies.secondsOnQuestion) / 600, 0, 1) * 0.2,
    },
  ];
  const score = clamp(
    components.reduce((sum, c) => sum + c.contribution, 0),
    0,
    1,
  );
  return {
    score,
    level: score >= 0.66 ? "alta" : score >= 0.33 ? "media" : "baixa",
    components,
  };
}

export interface LoadOrderableSignal {
  id: string;
  label: string;
  /** Demanda cognitiva do sinal: ler/executar algo denso vs. algo leve. */
  cognitiveDemand: "baixa" | "alta";
  strength?: number;
}

export interface LoadRankedSignal {
  signal: LoadOrderableSignal;
  rank: number;
  rankReason: string;
}

/**
 * A7 — com carga alta, sinal de baixa demanda (compatível com o momento) vem
 * primeiro; com carga baixa, sinal denso pode liderar. TODOS os sinais
 * voltam na saída: proxy de carga ordena, jamais suprime.
 */
export function orderSignalsByLoad(
  signals: LoadOrderableSignal[],
  load: LoadEstimate,
): LoadRankedSignal[] {
  const preferLowDemand = load.level === "alta";
  const decorated = signals.map((signal, index) => ({
    signal,
    index,
    compatible: preferLowDemand
      ? signal.cognitiveDemand === "baixa"
      : true,
    strength: clamp(finite(signal.strength), 0, 1),
  }));
  decorated.sort((a, b) => {
    if (a.compatible !== b.compatible) return a.compatible ? -1 : 1;
    if (b.strength !== a.strength) return b.strength - a.strength;
    return a.index - b.index;
  });
  return decorated.map((entry, rank) => ({
    signal: entry.signal,
    rank,
    rankReason: preferLowDemand
      ? entry.compatible
        ? `carga alta (proxy ${load.score.toFixed(2)}): sinal de baixa demanda primeiro`
        : `carga alta (proxy ${load.score.toFixed(2)}): sinal denso depois dos leves, sem ser suprimido`
      : `carga ${load.level} (proxy ${load.score.toFixed(2)}): ordenado por força do sinal`,
  }));
}

// ---------------------------------------------------------------- E5 -----

export interface TopicBase {
  /** Questões já respondidas do tópico. */
  attempts: number;
  /** Acerto medido (%) nessas questões. */
  accuracyPct: number;
}

export type TeachingEntry = "questao_primeiro" | "mini_explicacao_primeiro";

export interface TeachingEntryDecision {
  entry: TeachingEntry;
  topic: string;
  /** Base medida que sustentou a decisão (null = tópico zerado). */
  base: TopicBase | null;
  reason: string;
}

/**
 * E5 — questão-primeiro quando há base medida do tópico; tópico zerado (sem
 * nenhuma questão) ganha mini-explicação antes, porque questão sem base vira
 * chute e não mede nada. Base mínima com acerto muito baixo também recebe a
 * mini-explicação: o dado diz que falta o conceito, não prática.
 */
export function decideTeachingEntry(input: {
  topic: string;
  base: TopicBase | null;
}): TeachingEntryDecision {
  const base = input.base;
  if (!base || Math.floor(finite(base.attempts)) <= 0) {
    return {
      entry: "mini_explicacao_primeiro",
      topic: input.topic,
      base: null,
      reason: `${input.topic} está zerado (nenhuma questão medida): mini-explicação antes da primeira questão`,
    };
  }
  const attempts = Math.floor(finite(base.attempts));
  const accuracyPct = clamp(finite(base.accuracyPct), 0, 100);
  if (attempts < 5 && accuracyPct < 30) {
    return {
      entry: "mini_explicacao_primeiro",
      topic: input.topic,
      base: { attempts, accuracyPct },
      reason: `base medida pequena e fraca em ${input.topic} (${attempts} questões, ${accuracyPct.toFixed(0)}%): mini-explicação antes de mais questão`,
    };
  }
  return {
    entry: "questao_primeiro",
    topic: input.topic,
    base: { attempts, accuracyPct },
    reason: `base medida em ${input.topic} (${attempts} questões, ${accuracyPct.toFixed(0)}%): questão primeiro, explicação a partir do erro`,
  };
}

// ---------------------------------------------------------------- E6 -----

export type EssayItemStatus = "pendente" | "aprovado" | "contestado";

export interface EssayActionItem {
  id: string;
  /** Trecho da discursiva a que o item se refere. */
  excerpt: string;
  /** Problema apontado no trecho. */
  issue: string;
  /** Ação concreta sugerida (reescrever X incluindo Y, por exemplo). */
  suggestedAction: string;
  status: EssayItemStatus;
}

/** E6 — feedback vira itens acionáveis pendentes de decisão do aluno. */
export function buildEssayActionItems(
  items: Omit<EssayActionItem, "status">[],
): EssayActionItem[] {
  return items.map((item) => ({ ...item, status: "pendente" as const }));
}

/** O aluno aprova ou contesta item a item; contestar não apaga o item. */
export function decideEssayItem(
  item: EssayActionItem,
  decision: Exclude<EssayItemStatus, "pendente">,
): EssayActionItem {
  return { ...item, status: decision };
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4),
  );
}

export interface RewriteMeasurement {
  itemId: string;
  /** Houve mudança textual de fato? */
  changed: boolean;
  beforeChars: number;
  afterChars: number;
  /** Termos da ação sugerida que apareceram na reescrita e não estavam antes. */
  adoptedTerms: string[];
  /** Fração dos termos sugeridos adotados (0..1); null sem termos úteis. */
  adoptionRatio: number | null;
  /** Medida honesta, composta dos números — sem nota inventada. */
  text: string;
}

/**
 * E6 — reescrita medida: compara antes/depois do trecho e quantos termos da
 * ação sugerida foram de fato incorporados. Reescrita idêntica é declarada
 * como sem mudança; nenhum escore de qualidade é fabricado.
 */
export function measureRewrite(input: {
  item: EssayActionItem;
  before: string;
  after: string;
}): RewriteMeasurement {
  const before = input.before ?? "";
  const after = input.after ?? "";
  const changed = before.trim() !== after.trim();
  const suggestedTerms = words(input.item.suggestedAction);
  const beforeWords = words(before);
  const afterWords = words(after);
  const adoptedTerms = [...suggestedTerms].filter(
    (term) => afterWords.has(term) && !beforeWords.has(term),
  );
  const adoptionRatio =
    suggestedTerms.size === 0
      ? null
      : adoptedTerms.length / suggestedTerms.size;
  const text = !changed
    ? `trecho reenviado sem mudança (${after.length} caracteres): nada a medir ainda`
    : `trecho foi de ${before.length} para ${after.length} caracteres; ` +
      (adoptionRatio === null
        ? "a ação sugerida não tinha termos mensuráveis para conferir adoção"
        : `incorporou ${adoptedTerms.length} de ${suggestedTerms.size} termos da ação sugerida` +
          (adoptedTerms.length > 0 ? ` (${adoptedTerms.join(", ")})` : ""));
  return {
    itemId: input.item.id,
    changed,
    beforeChars: before.length,
    afterChars: after.length,
    adoptedTerms,
    adoptionRatio,
    text,
  };
}
