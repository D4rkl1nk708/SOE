/**
 * Dose de revisão por tipo de conhecimento (P11: F1, F2, F3, F4).
 *
 * Mecanismos:
 * - F1: fato se revisa por recuperação (flashcard/pergunta direta);
 *   transferência se prova com questão nova e discursiva — reler não prova
 *   transferência.
 * - F2: poucas reexposições bem espaçadas de alto valor, em vez de tentar
 *   zerar backlog: a dose é um punhado de encontros com espaçamento
 *   crescente, não uma fila infinita do mesmo item.
 * - F3: retenção medida no próprio aluno, por matéria, ajusta a dose
 *   (retenção baixa encurta o espaçamento e soma uma reexposição; retenção
 *   alta alonga e tira). Amostra pequena não ajusta nada e a incerteza é
 *   declarada. Espaçamento nunca é vendido como garantia: o texto/export da
 *   dose diz isso explicitamente.
 * - F4: dose por tipo — factual/jurídico pede recuperação espaçada;
 *   procedural (TI, raciocínio lógico, contabilidade) pede questão variada
 *   + explicação do erro; transferência pede questão nova/discursiva.
 *
 * A fila de sessão intercala matérias para nenhuma dominar, mesmo com
 * backlog gigante de uma matéria só: o que não entra na sessão continua
 * contabilizado como backlog restante — nada é descartado nem fingido como
 * feito. O tamanho da sessão é parâmetro de quem monta a fila (tempo que o
 * aluno separou), não freio sobre o Mentor.
 */

function finite(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ------------------------------------------------------------ F1/F2/F4 ---

export type KnowledgeType = "factual" | "procedural" | "transferencia";

export type ReviewActivity =
  | "recuperacao"
  | "questao_variada"
  | "explicacao_do_erro"
  | "questao_nova"
  | "discursiva";

export interface ReviewDose {
  type: KnowledgeType;
  /** Atividades da dose, na ordem em que fazem sentido. */
  activities: ReviewActivity[];
  /** Número de reexposições planejadas (poucas, F2). */
  reexposures: number;
  /** Espaçamento em dias entre reexposições, crescente. */
  spacingDays: number[];
  /** Minutos estimados por reexposição. */
  minutesPerReexposure: number;
}

const BASE_DOSES: Record<KnowledgeType, ReviewDose> = {
  // F1+F4: fato (incl. jurídico/lei seca) → recuperação espaçada.
  factual: {
    type: "factual",
    activities: ["recuperacao"],
    reexposures: 4,
    spacingDays: [1, 3, 7, 16],
    minutesPerReexposure: 3,
  },
  // F4: procedural → questão variada + explicação do erro, menos encontros
  // e mais longos (resolver de novo, não reler).
  procedural: {
    type: "procedural",
    activities: ["questao_variada", "explicacao_do_erro"],
    reexposures: 3,
    spacingDays: [2, 5, 12],
    minutesPerReexposure: 10,
  },
  // F1: transferência → questão nova e discursiva, encontros raros.
  transferencia: {
    type: "transferencia",
    activities: ["questao_nova", "discursiva"],
    reexposures: 2,
    spacingDays: [4, 14],
    minutesPerReexposure: 20,
  },
};

/** Dose base por tipo de conhecimento (F1/F2/F4). Cópia, nunca a constante. */
export function doseForType(type: KnowledgeType): ReviewDose {
  const base = BASE_DOSES[type];
  return {
    ...base,
    activities: [...base.activities],
    spacingDays: [...base.spacingDays],
  };
}

// ---------------------------------------------------------------- F3 -----

export interface MeasuredRetention {
  subject: string;
  /** Retenção medida no aluno (%) nas revisões da matéria. */
  retentionPct: number;
  /** Quantas revisões sustentam a medida. */
  sampleSize: number;
}

export interface AdjustedDose {
  dose: ReviewDose;
  adjusted: boolean;
  /** Por que ajustou (ou por que não), composto dos números. */
  reason: string;
}

/** Abaixo disto a retenção medida não move a dose — é ruído, não medida. */
export const RETENTION_MIN_SAMPLE = 15;

/**
 * F3 — retenção medida por matéria ajusta a dose: baixa (<60%) soma uma
 * reexposição e encurta espaçamentos; alta (>85%) tira uma (mínimo 1) e
 * alonga. Amostra pequena: dose intacta e incerteza declarada.
 */
export function adjustDoseByRetention(
  dose: ReviewDose,
  retention: MeasuredRetention,
): AdjustedDose {
  const sample = Math.max(0, Math.floor(finite(retention.sampleSize)));
  const pct = clamp(finite(retention.retentionPct), 0, 100);
  if (sample < RETENTION_MIN_SAMPLE) {
    return {
      dose: { ...dose, spacingDays: [...dose.spacingDays] },
      adjusted: false,
      reason: `retenção de ${retention.subject} tem amostra de ${sample} revisões (< ${RETENTION_MIN_SAMPLE}): dose mantida, medida ainda incerta`,
    };
  }
  if (pct < 60) {
    const spacingDays = dose.spacingDays.map((days) =>
      Math.max(1, Math.round(days * 0.6)),
    );
    spacingDays.push(
      Math.max(1, Math.round((spacingDays[spacingDays.length - 1] ?? 1) * 1.8)),
    );
    return {
      adjusted: true,
      reason: `retenção medida de ${pct.toFixed(0)}% em ${retention.subject} (${sample} revisões): +1 reexposição e espaçamento encurtado`,
      dose: {
        ...dose,
        activities: [...dose.activities],
        reexposures: dose.reexposures + 1,
        spacingDays,
      },
    };
  }
  if (pct > 85 && dose.reexposures > 1) {
    return {
      adjusted: true,
      reason: `retenção medida de ${pct.toFixed(0)}% em ${retention.subject} (${sample} revisões): −1 reexposição e espaçamento alongado`,
      dose: {
        ...dose,
        activities: [...dose.activities],
        reexposures: dose.reexposures - 1,
        spacingDays: dose.spacingDays
          .slice(0, dose.reexposures - 1)
          .map((days) => Math.round(days * 1.4)),
      },
    };
  }
  return {
    dose: { ...dose, spacingDays: [...dose.spacingDays] },
    adjusted: false,
    reason: `retenção medida de ${pct.toFixed(0)}% em ${retention.subject} (${sample} revisões) está na faixa em que a dose atual já serve`,
  };
}

/**
 * F3 (honestidade) — texto/export da dose: declara atividades, espaçamento e
 * a base, e diz explicitamente que espaçamento é estimativa de dose, não
 * garantia de retenção. Nenhuma promessa de resultado sai daqui.
 */
export function exportDoseRationale(
  dose: ReviewDose,
  retention?: MeasuredRetention | null,
): string {
  const activityText = dose.activities.join(" + ");
  const baseText = retention
    ? ` Retenção medida em ${retention.subject}: ${clamp(finite(retention.retentionPct), 0, 100).toFixed(0)}% em ${Math.max(0, Math.floor(finite(retention.sampleSize)))} revisões.`
    : " Sem retenção medida ainda para esta matéria: dose é o ponto de partida por tipo.";
  return (
    `Dose ${dose.type}: ${activityText}, ${dose.reexposures} reexposições ` +
    `espaçadas em ${dose.spacingDays.join(", ")} dias, ~${dose.minutesPerReexposure} min cada.` +
    baseText +
    " Espaçamento é estimativa de dose a partir do seu histórico, não garantia de retenção."
  );
}

// ------------------------------------------------------- fila da sessão ---

export interface ReviewQueueItem {
  id: string;
  subject: string;
  type: KnowledgeType;
  /** Dias de atraso da revisão. */
  overdueDays: number;
  /** Prioridade relativa (peso × lacuna); desempate dentro da matéria. */
  priority?: number;
}

export interface ReviewSession {
  /** Itens da sessão, intercalados entre matérias. */
  queue: ReviewQueueItem[];
  /** Distribuição da sessão por matéria. */
  distributionBySubject: Record<string, number>;
  /** Maior fatia de uma matéria na sessão (0..1). */
  maxSubjectShare: number;
  /** Backlog que ficou fora da sessão — contabilizado, nunca descartado. */
  remainingBacklog: number;
  totalBacklog: number;
}

/**
 * Fila de sessão sem dominância: round-robin entre matérias (a de maior
 * atraso acumulado primeiro em cada rodada), de modo que um backlog gigante
 * de uma matéria só não monopoliza a sessão. Dentro da matéria, mais
 * atrasado/prioritário primeiro. `sessionSize` é o tamanho que quem chama
 * separou; o restante continua existindo em `remainingBacklog`.
 */
export function buildReviewSession(
  items: ReviewQueueItem[],
  sessionSize: number,
): ReviewSession {
  const size = Math.max(0, Math.floor(finite(sessionSize)));
  const bySubject = new Map<string, ReviewQueueItem[]>();
  for (const item of items) {
    const list = bySubject.get(item.subject) ?? [];
    list.push(item);
    bySubject.set(item.subject, list);
  }
  for (const list of bySubject.values()) {
    list.sort((a, b) => {
      const overdueDiff = finite(b.overdueDays) - finite(a.overdueDays);
      if (overdueDiff !== 0) return overdueDiff;
      return finite(b.priority) - finite(a.priority);
    });
  }
  // Ordem das matérias em cada rodada: maior atraso do item da frente.
  const subjects = [...bySubject.keys()].sort((a, b) => {
    const headA = bySubject.get(a)?.[0];
    const headB = bySubject.get(b)?.[0];
    return finite(headB?.overdueDays) - finite(headA?.overdueDays);
  });

  const queue: ReviewQueueItem[] = [];
  let progressed = true;
  while (queue.length < size && progressed) {
    progressed = false;
    for (const subject of subjects) {
      if (queue.length >= size) break;
      const next = bySubject.get(subject)?.shift();
      if (next) {
        queue.push(next);
        progressed = true;
      }
    }
  }

  const distributionBySubject: Record<string, number> = {};
  for (const item of queue) {
    distributionBySubject[item.subject] =
      (distributionBySubject[item.subject] ?? 0) + 1;
  }
  const maxCount = Math.max(0, ...Object.values(distributionBySubject));
  return {
    queue,
    distributionBySubject,
    maxSubjectShare: queue.length === 0 ? 0 : maxCount / queue.length,
    remainingBacklog: items.length - queue.length,
    totalBacklog: items.length,
  };
}
