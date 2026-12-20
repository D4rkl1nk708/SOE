/**
 * Definições únicas de "pendente/vencido" para todas as telas e motores.
 *
 * Antes cada lugar contava de um jeito: o dashboard excluía as revisões de
 * hoje (`scheduledDate < hoje`), o Mentor incluía (`<= hoje`), o contexto
 * contava até as futuras, e `useNotifications` filtrava um `r.status` que
 * não existe (a revisão tem os booleanos `completed`/`ignored`). O aluno
 * via três números diferentes para a mesma fila.
 *
 * Regra única:
 *  - revisão PENDENTE (a que cobra ação) = aberta e vencida ou de hoje;
 *  - revisão EM ABERTO = aberta, incluindo as futuras (rótulo próprio);
 *  - flashcard VENCIDO = não arquivado e com data de revisão até hoje;
 *    cartão sem data válida conta como vencido (é legado/corrompido e
 *    precisa aparecer para ser revisado e ganhar data — era o
 *    comportamento do deck de lei seca, agora vale para todos).
 */

export interface RevisionLike {
  completed?: boolean | null;
  ignored?: boolean | null;
  scheduledDate?: string | null;
}

export interface FlashcardLike {
  archived?: boolean | null;
  nextReviewDate?: string | null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;

/** Revisão aberta: nem concluída nem ignorada (não existe campo `status`). */
export function isRevisionOpen(
  revision: RevisionLike | null | undefined,
): boolean {
  return Boolean(revision) && !revision!.completed && !revision!.ignored;
}

/** Pendente que cobra ação hoje: aberta e com vencimento até hoje. */
export function isRevisionDuePending(
  revision: RevisionLike | null | undefined,
  today: string,
): boolean {
  if (!isRevisionOpen(revision)) return false;
  const day = String(revision!.scheduledDate ?? "").slice(0, 10); // sweep-ok: scheduledDate já é dia local YYYY-MM-DD gravado, sem instante UTC
  return DAY_RE.test(day) && day <= today;
}

export function countDuePendingRevisions(
  revisions: RevisionLike[] | null | undefined,
  today: string,
): number {
  return (revisions ?? []).filter((revision) =>
    isRevisionDuePending(revision, today),
  ).length;
}

/** Flashcard vencido para revisar (definição única: contexto, lei seca, tela). */
export function isFlashcardDue(
  card: FlashcardLike | null | undefined,
  today: string,
): boolean {
  if (!card || card.archived) return false;
  const day = String(card.nextReviewDate ?? "").slice(0, 10); // sweep-ok: nextReviewDate já é dia local YYYY-MM-DD gravado
  // Sem data válida o cartão não pode ficar invisível para sempre.
  if (!DAY_RE.test(day)) return true;
  return day <= today;
}

export function countDueFlashcards(
  cards: FlashcardLike[] | null | undefined,
  today: string,
): number {
  return (cards ?? []).filter((card) => isFlashcardDue(card, today)).length;
}
