/**
 * Presença, preview acionável e fronteira (P7: A1, A2, A3).
 *
 * Mecanismos, sem freio:
 * - A1: antes de executar qualquer ação proposta, o aluno vê um preview com
 *   sinal concreto + ação + custo (minutos) + benefício esperado. O preview
 *   nunca executa sozinho: `executesAutomatically` é sempre false e a
 *   confirmação é do aluno. A profundidade do preview muda com o modo —
 *   executando questão/simulado ele é curto (não compete com o raciocínio em
 *   curso); explorando/revisando ele é profundo (contexto, alternativas).
 *   Profundidade menor não é supressão: o preview existe em todo modo.
 * - A2: o status de presença diz em que o Mentor está prestando atenção e por
 *   que falou, sempre amarrado ao sinal concreto (rótulo + motivo do sinal).
 *   Sem sinal concreto, o status declara isso em vez de inventar um motivo.
 * - A3: fronteira (fim de questão/bloco/simulado, troca de matéria) apenas
 *   ORDENA o que vem primeiro. Nada é removido, adiado ou calado por causa da
 *   fronteira: a saída contém todos os itens de entrada, com o motivo do
 *   ranqueamento de cada um.
 *
 * Tudo determinístico e composto a partir dos dados do sinal — nenhuma frase
 * pronta, nenhum texto motivacional fixo.
 */

/** Modo de atividade do aluno no momento em que o Mentor se apresenta. */
export type PresenceMode =
  | "executando_questao"
  | "simulado"
  | "discursiva"
  | "explorando"
  | "revisando"
  | "livre";

/** Profundidade do preview conforme o modo (A1). */
export type PreviewDepth = "curta" | "media" | "profunda";

/** Sinal concreto que sustenta uma fala/ação do Mentor. */
export interface PresenceSignal {
  id: string;
  /** Rótulo concreto do que foi observado (ex.: matéria/tópico + fato). */
  label: string;
  /** Por que esse sinal importa agora, em termos do dado observado. */
  reason: string;
  /** Matéria do sinal, quando houver (usada na ordenação por fronteira). */
  subject?: string;
  /** Força do sinal 0..1 (desempate de ordenação, nunca corte). */
  strength?: number;
  /** Ação proposta a partir do sinal. */
  actionLabel?: string;
  /** Custo estimado da ação, em minutos do aluno. */
  estimatedMinutes?: number;
  /** Benefício esperado 0..1 (estimativa declarada, não promessa). */
  expectedBenefit?: number;
  /** Base do benefício (ex.: "12 questões do tópico, 33% de acerto"). */
  benefitBasis?: string;
  /** Alternativas à ação proposta, mostradas só no preview profundo. */
  alternatives?: string[];
}

function finite(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Profundidade por modo: executando questão ou simulado, preview curto;
 * discursiva, média; explorando/revisando/livre, profunda. O modo muda o
 * quanto de contexto acompanha o preview — nunca se ele aparece.
 */
export function previewDepthForMode(mode: PresenceMode): PreviewDepth {
  switch (mode) {
    case "executando_questao":
    case "simulado":
      return "curta";
    case "discursiva":
      return "media";
    case "explorando":
    case "revisando":
    case "livre":
      return "profunda";
  }
}

export interface ActionPreview {
  signalId: string;
  depth: PreviewDepth;
  /** Sinal concreto que originou a proposta. */
  signalLabel: string;
  signalReason: string;
  /** Ação proposta (null quando o sinal ainda não tem ação associada). */
  actionLabel: string | null;
  /** Custo estimado em minutos (null quando não estimado — declarado). */
  costMinutes: number | null;
  /** Benefício esperado 0..1 (null quando não estimado — declarado). */
  expectedBenefit: number | null;
  /** Benefício por minuto, quando custo e benefício são conhecidos. */
  benefitPerMinute: number | null;
  /** Linhas do preview, compostas dos dados; profundidade decide o conjunto. */
  lines: string[];
  /** Preview nunca executa: quem decide executar é o aluno. */
  executesAutomatically: false;
  requiresStudentConfirmation: true;
}

/**
 * A1 — preview acionável: sinal + ação + custo/benefício visíveis ANTES de
 * qualquer execução. Custo ou benefício desconhecidos são declarados como
 * desconhecidos, nunca preenchidos com número inventado.
 */
export function buildActionPreview(
  signal: PresenceSignal,
  mode: PresenceMode,
): ActionPreview {
  const depth = previewDepthForMode(mode);
  const costMinutes =
    signal.estimatedMinutes === undefined
      ? null
      : Math.max(0, finite(signal.estimatedMinutes));
  const expectedBenefit =
    signal.expectedBenefit === undefined
      ? null
      : clamp(finite(signal.expectedBenefit), 0, 1);
  const benefitPerMinute =
    costMinutes !== null && costMinutes > 0 && expectedBenefit !== null
      ? expectedBenefit / costMinutes
      : null;

  const lines: string[] = [`Sinal: ${signal.label} — ${signal.reason}`];
  if (signal.actionLabel) {
    lines.push(`Ação proposta: ${signal.actionLabel}`);
  } else {
    lines.push("Ação proposta: nenhuma ainda — só o sinal, por enquanto.");
  }
  const costText =
    costMinutes === null
      ? "custo não estimado"
      : `custo estimado de ${costMinutes} min`;
  const benefitText =
    expectedBenefit === null
      ? "benefício não estimado"
      : `benefício esperado ${Math.round(expectedBenefit * 100)}%` +
        (signal.benefitBasis ? ` (base: ${signal.benefitBasis})` : "");
  lines.push(`Custo/benefício: ${costText}; ${benefitText}.`);

  if (depth !== "curta" && signal.subject) {
    lines.push(`Matéria: ${signal.subject}.`);
  }
  if (depth === "profunda") {
    if (benefitPerMinute !== null) {
      lines.push(
        `Retorno por minuto: ${(benefitPerMinute * 100).toFixed(1)} pontos percentuais de benefício por minuto estimado.`,
      );
    }
    for (const alternative of signal.alternatives ?? []) {
      lines.push(`Alternativa: ${alternative}`);
    }
    lines.push(
      "Nada é executado sem a sua confirmação; recusar não apaga o sinal.",
    );
  }

  return {
    signalId: signal.id,
    depth,
    signalLabel: signal.label,
    signalReason: signal.reason,
    actionLabel: signal.actionLabel ?? null,
    costMinutes,
    expectedBenefit,
    benefitPerMinute,
    lines,
    executesAutomatically: false,
    requiresStudentConfirmation: true,
  };
}

export interface PresenceStatus {
  mode: PresenceMode;
  /** Em que o Mentor está prestando atenção (null = nenhum sinal concreto). */
  watchingLabel: string | null;
  /** Por que falou por último, amarrado ao sinal (null = não falou por sinal). */
  spokeBecause: string | null;
  /** Texto composto: "prestando atenção em X" + "falei porque Y". */
  text: string;
}

/**
 * A2 — status de presença ligado ao sinal concreto. Se não há sinal, o
 * status diz exatamente isso; motivo de fala nunca é fabricado.
 */
export function buildPresenceStatus(input: {
  mode: PresenceMode;
  watching?: PresenceSignal | null;
  lastSpokeSignal?: PresenceSignal | null;
}): PresenceStatus {
  const watching = input.watching ?? null;
  const spoke = input.lastSpokeSignal ?? null;
  const parts: string[] = [];
  if (watching) {
    parts.push(
      `Prestando atenção em ${watching.label} (${watching.reason}).`,
    );
  } else {
    parts.push("Sem sinal concreto sob atenção neste momento.");
  }
  if (spoke) {
    parts.push(`Falei porque ${spoke.label}: ${spoke.reason}.`);
  }
  return {
    mode: input.mode,
    watchingLabel: watching ? watching.label : null,
    spokeBecause: spoke ? `${spoke.label}: ${spoke.reason}` : null,
    text: parts.join(" "),
  };
}

/** Fronteira de atividade: só ordena, nunca suprime (A3). */
export type PresenceBoundary =
  | "fim_questao"
  | "fim_bloco"
  | "fim_simulado"
  | "troca_materia"
  | "nenhuma";

export interface BoundaryContext {
  boundary: PresenceBoundary;
  /** Matéria que acabou de terminar / para a qual o aluno trocou. */
  subject?: string;
}

export interface RankedSignal {
  signal: PresenceSignal;
  /** Posição final (0-based) após a ordenação. */
  rank: number;
  /** Por que ficou nessa posição (composto dos dados). */
  rankReason: string;
}

/**
 * A3 — a fronteira ordena o que vem primeiro: sinais da matéria da fronteira
 * sobem (é o contexto fresco do aluno), depois força do sinal. Todos os
 * sinais de entrada aparecem na saída — fronteira não é freio, não adia e
 * não descarta nada.
 */
export function orderAtBoundary(
  signals: PresenceSignal[],
  context: BoundaryContext,
): RankedSignal[] {
  const boundarySubject = context.subject?.trim().toLowerCase();
  const matchesBoundary = (signal: PresenceSignal): boolean =>
    context.boundary !== "nenhuma" &&
    boundarySubject !== undefined &&
    boundarySubject !== "" &&
    (signal.subject ?? "").trim().toLowerCase() === boundarySubject;

  const decorated = signals.map((signal, index) => ({
    signal,
    index,
    onBoundary: matchesBoundary(signal),
    strength: clamp(finite(signal.strength), 0, 1),
  }));
  decorated.sort((a, b) => {
    if (a.onBoundary !== b.onBoundary) return a.onBoundary ? -1 : 1;
    if (b.strength !== a.strength) return b.strength - a.strength;
    return a.index - b.index;
  });

  return decorated.map((entry, rank) => ({
    signal: entry.signal,
    rank,
    rankReason: entry.onBoundary
      ? `matéria da fronteira (${context.boundary}: ${context.subject}) vem primeiro; força ${entry.strength.toFixed(2)}`
      : `ordenado por força do sinal (${entry.strength.toFixed(2)}); fronteira não suprime nenhum sinal`,
  }));
}
