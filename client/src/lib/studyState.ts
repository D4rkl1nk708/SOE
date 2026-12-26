/**
 * Uma única fonte de verdade para invalidar o estado de estudo (v6.9.8, item 2.1).
 *
 * O bug que o aluno viu nasceu aqui: cada tela invalidava um pedacinho do cache.
 * Revisions invalidava `dashboard` e `calendar`, History invalidava `history` e
 * `dashboard`, GuidedSession não invalidava NADA — e o plano (`study.overview`)
 * continuava mostrando o tópico que ele tinha acabado de concluir.
 *
 * Regra: quem muda revisão, tentativa ou sessão chama `invalidateStudyState`.
 * O conjunto é sempre o completo; `scope` existe só para incluir os caches
 * extras daquele tipo de ação (nunca para reduzir o conjunto base).
 */
import type { trpc } from "./trpc";

type TrpcUtils = ReturnType<typeof trpc.useUtils>;

export const MENTOR_STUDY_CHANGED = "soe:mentor-study-changed";

export type StudyStateScope = "revision" | "attempt" | "session" | "all";

/** Caches que SEMPRE precisam ser invalidados quando o estado de estudo muda. */
export const STUDY_STATE_QUERIES = [
  "study.overview",
  "dashboard.getStats",
  "revision.list",
  "calendar.getActivities",
  "calendar.getData",
  "history.get",
  "browser.liveActivity",
] as const;

export function invalidateStudyState(
  utils: TrpcUtils,
  scope: StudyStateScope = "all",
): Promise<void> {
  const jobs: Array<Promise<unknown>> = [
    utils.study.overview.invalidate(),
    utils.study.attemptEvolution?.invalidate(),
    utils.dashboard.getStats.invalidate(),
    utils.revision.list.invalidate(),
    utils.calendar.getActivities.invalidate(),
    utils.calendar.getData.invalidate(),
    utils.history.get.invalidate(),
    utils.study.revisionScreen?.invalidate(),
    utils.browser.liveActivity.invalidate(),
    // O relatório da sessão sai do delta de domínio por tópico.
    utils.study.masterySnapshot.invalidate(),
  ];

  if (scope === "all" || scope === "attempt") {
    jobs.push(utils.study.calibration.invalidate());
    jobs.push(utils.study.attemptTrends.invalidate());
    jobs.push(
      utils.questionError?.list?.invalidate(),
      utils.questionError?.causes?.invalidate(),
      utils.study.listQuestionReviewDue?.invalidate(),
      utils.study.listBaseAttempts?.invalidate(),
      utils.study.questionHistory?.invalidate(),
      utils.study.ledger?.invalidate(),
      utils.study.attemptsForHistory?.invalidate(),
      utils.study.recentSessions?.invalidate(),
      utils.mentor?.contextOverview?.invalidate(),
      utils.topic?.list?.invalidate(),
    );
  }
  if (scope === "all" || scope === "session") {
    jobs.push(utils.study.recentSessions.invalidate());
  }

  return Promise.all(jobs).then(() => {
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event(MENTOR_STUDY_CHANGED));
  });
}
