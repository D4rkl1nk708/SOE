/**
 * Coalescer a dívida antiga de revisões (6.10.25, item 9).
 *
 * O backlog real tinha 9376 revisões vencidas em 137 tópicos, mediana de
 * 144 dias: dezenas de cartões vencidos do MESMO tópico, que não ensinam
 * mais que um. A ação explícita do aluno mantém UM representante pendente
 * por tópico (o mais recente vencido) e arquiva o resto da dívida antiga
 * com ignored + carimbo de lote — reversível pelo Desfazer do lote, nada
 * apagado, nada automático.
 *
 * Só dívida antiga entra: vencida há mais de `minOverdueDays` (padrão 90)
 * e não-representante. Vencida recente e futura ficam intactas.
 */

import { addLocalDays } from "./localDay";

export interface CoalesceRevisionLike {
  id: number;
  topicId: number;
  scheduledDate: string;
  completed?: boolean;
  ignored?: boolean;
  coalescedBatchId?: string | null;
}

export interface ReviewCoalescePlan {
  /** Revisões que seriam arquivadas (ignored + carimbo). */
  coalesceIds: number[];
  /** Representante mantido por tópico afetado. */
  representativeIds: number[];
  /** Tópicos com dívida coalescível. */
  topicIds: number[];
  /** Total vencido pendente antes (contexto da prévia). */
  duePendingBefore: number;
  /** Total vencido pendente depois, se aplicar. */
  duePendingAfter: number;
  minOverdueDays: number;
  cutoffDay: string;
}

export const DEFAULT_COALESCE_MIN_OVERDUE_DAYS = 90;

function dayMs(day: string): number {
  const parsed = Date.parse(`${day.slice(0, 10)}T00:00:00Z`); // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function planReviewCoalesce(
  revisions: CoalesceRevisionLike[],
  today: string,
  options?: { minOverdueDays?: number },
): ReviewCoalescePlan {
  const minOverdueDays = Math.max(
    1,
    Math.floor(options?.minOverdueDays ?? DEFAULT_COALESCE_MIN_OVERDUE_DAYS),
  );
  const todayMs = dayMs(today);
  const cutoffMs = todayMs - minOverdueDays * 86_400_000;
  const cutoffDay = addLocalDays(today.slice(0, 10), -minOverdueDays); // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão

  const duePending = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      String(revision.scheduledDate || "").slice(0, 10) <= today, // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
  );

  // Representante por tópico: a vencida pendente mais recente (empate:
  // maior id). É ela que continua na fila representando o tópico.
  const representativeByTopic = new Map<number, CoalesceRevisionLike>();
  for (const revision of duePending) {
    const current = representativeByTopic.get(revision.topicId);
    const day = String(revision.scheduledDate || "").slice(0, 10); // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
    const currentDay = current
      ? String(current.scheduledDate || "").slice(0, 10) // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
      : "";
    if (
      !current ||
      day > currentDay ||
      (day === currentDay && revision.id > current.id)
    ) {
      representativeByTopic.set(revision.topicId, revision);
    }
  }

  const coalesceIds: number[] = [];
  const topicIds = new Set<number>();
  for (const revision of duePending) {
    const representative = representativeByTopic.get(revision.topicId);
    if (representative && representative.id === revision.id) continue;
    const day = String(revision.scheduledDate || "").slice(0, 10); // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
    if (!(dayMs(day) <= cutoffMs)) continue; // dívida recente fica
    coalesceIds.push(revision.id);
    topicIds.add(revision.topicId);
  }
  coalesceIds.sort((a, b) => a - b);
  const representativeIds = [...topicIds]
    .map((topicId) => representativeByTopic.get(topicId)?.id)
    .filter((id): id is number => typeof id === "number")
    .sort((a, b) => a - b);

  return {
    coalesceIds,
    representativeIds,
    topicIds: [...topicIds].sort((a, b) => a - b),
    duePendingBefore: duePending.length,
    duePendingAfter: duePending.length - coalesceIds.length,
    minOverdueDays,
    cutoffDay,
  };
}

/**
 * Aplica o plano em memória (cópias): ignored + carimbo de lote. Quem
 * persiste faz backup antes e UMA escrita com o array inteiro.
 */
export function applyReviewCoalesce<T extends CoalesceRevisionLike>(
  revisions: T[],
  plan: ReviewCoalescePlan,
  batchId: string,
  atIso: string,
): { revisions: T[]; changed: number } {
  const ids = new Set(plan.coalesceIds);
  let changed = 0;
  const next = revisions.map((revision) => {
    if (!ids.has(revision.id) || revision.completed || revision.ignored) {
      return revision;
    }
    changed += 1;
    return {
      ...revision,
      ignored: true,
      coalescedBatchId: batchId,
      coalescedAt: atIso,
      updatedAt: atIso,
    } as T;
  });
  return { revisions: next, changed };
}

/** Desfazer: só os carimbados deste lote e não concluídos voltam. */
export function undoReviewCoalesce<T extends CoalesceRevisionLike>(
  revisions: T[],
  batchId: string,
  atIso: string,
): { revisions: T[]; restored: number } {
  let restored = 0;
  const next = revisions.map((revision) => {
    if (revision.coalescedBatchId !== batchId || revision.completed) {
      return revision;
    }
    restored += 1;
    return {
      ...revision,
      ignored: false,
      coalescedBatchId: null,
      coalescedAt: null,
      updatedAt: atIso,
    } as T;
  });
  return { revisions: next, restored };
}
