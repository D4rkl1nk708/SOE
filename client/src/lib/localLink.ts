/**
 * Link tRPC que executa procedimentos localmente (IndexedDB) quando em Capacitor/Android.
 * Permite o app rodar 100% offline no celular.
 */
import { observable } from "@trpc/server/observable";
import { transformResult } from "@trpc/server/unstable-core-do-not-import";
import { TRPCClientError } from "@trpc/client";
import superjson from "superjson";
import type { TRPCLink } from "@trpc/client";
import type { AppRouter } from "../../../server/routers";
// localDb carrega sob demanda: mantém ~150 KB de código + dexie (95 KB) fora do
// caminho de entrada. As telas que usam IndexedDB baixam esse chunk ao abrir.
type LocalDbModule = typeof import("./localDb");
let localDbPromise: Promise<LocalDbModule> | null = null;
function loadDb(): Promise<LocalDbModule> {
  // `??=` sozinho memorizaria também a falha: se o primeiro carregamento
  // rejeitar (offline, cache velho no APK), tudo falharia até recarregar.
  localDbPromise ??= import("./localDb").catch((error: unknown) => {
    localDbPromise = null;
    throw error;
  });
  return localDbPromise;
}

const PROCEDURES: Record<string, (input: unknown) => Promise<unknown>> = {
  "auth.me": () => loadDb().then((db) => db.localAuthMe()),
  "auth.updateSettings": (i) =>
    loadDb().then((db) => db.localUpdateSettings(i as Record<string, unknown>)),
  "auth.logout": () => Promise.resolve({ success: true }),
  "exam.list": () => loadDb().then((db) => db.localExamList()),
  "exam.upsert": (i) =>
    loadDb().then((db) =>
      db.localExamUpsert(
        i as {
          id?: string;
          name: string;
          date: string;
          targetScore?: number | null;
        },
      ),
    ),
  "exam.delete": (i) =>
    loadDb().then((db) => db.localExamRemove(i as { id: string })),
  "exam.remove": (i) =>
    loadDb().then((db) => db.localExamRemove(i as { id: string })),
  "discipline.list": () => loadDb().then((db) => db.localDisciplineList()),
  "discipline.create": (i) =>
    loadDb().then((db) =>
      db.localDisciplineCreate(
        i as { name: string; color: string; weight: number },
      ),
    ),
  "discipline.update": (i) =>
    loadDb().then((db) =>
      db.localDisciplineUpdate(
        i as { id: number; name?: string; color?: string; weight?: number },
      ),
    ),
  "discipline.delete": (i) =>
    loadDb().then((db) => db.localDisciplineDelete(i as { id: number })),
  "discipline.reorder": (i) =>
    loadDb().then((db) =>
      db.localDisciplineReorder(i as { orderedIds: number[] }),
    ),
  "topic.list": (i) =>
    loadDb().then((db) =>
      db.localTopicList(i as { disciplineId?: number; search?: string }),
    ),
  "topic.create": (i) =>
    loadDb().then((db) =>
      db.localTopicCreate(
        i as {
          name: string;
          disciplineId: number;
          studyDate?: string;
          notes?: string;
        },
      ),
    ),
  "topic.delete": (i) =>
    loadDb().then((db) => db.localTopicDelete(i as { id: number })),
  "topic.update": (i) =>
    loadDb().then((db) =>
      db.localTopicUpdate(
        i as {
          id: number;
          name?: string;
          disciplineId?: number;
          notes?: string;
        },
      ),
    ),
  "topic.setPerformance": (i) =>
    loadDb().then((db) => db.localTopicSetPerformance(i as any)),
  "topic.addStudyTime": (i) =>
    loadDb().then((db) => db.localTopicAddStudyTime(i as any)),
  "topic.reorder": (i) =>
    loadDb().then((db) =>
      db.localTopicReorder(i as { disciplineId: number; orderedIds: number[] }),
    ),
  "topic.resetAllStats": () =>
    loadDb().then((db) => db.localTopicResetAllStats()),
  "revision.list": (i) =>
    loadDb().then((db) =>
      db.localRevisionList(i as { completed?: boolean; ignored?: boolean }),
    ),
  "revision.markCompleted": (i) =>
    loadDb().then((db) =>
      db.localRevisionMarkCompleted(i as { id: number; completed: boolean }),
    ),
  // v6.9.11: espaçamento e pré-teste também no aparelho.
  "revision.applySpacingGuard": (i) =>
    loadDb().then((db) =>
      db.localApplySpacingGuard(
        i as { today?: string; minGapDays?: number } | undefined,
      ),
    ),
  "revision.markIgnored": (i) =>
    loadDb().then((db) =>
      db.localRevisionMarkIgnored(i as { id: number; ignored: boolean }),
    ),
  "revision.topicBacklog": (i) =>
    loadDb().then((db) =>
      db.localRevisionTopicBacklog(i as { topicId: number }),
    ),
  "revision.completeTopicBacklog": (i) =>
    loadDb().then((db) =>
      db.localRevisionCompleteTopicBacklog(
        i as { topicId: number; today?: string },
      ),
    ),
  "import.exportBackup": () =>
    loadDb().then((db) => db.localImportExportBackup()),
  "import.importBackup": (i) =>
    loadDb().then((db) => db.localImportImportBackup(i as { json: string })),
  "import.browser": () =>
    Promise.reject(
      new Error(
        "Importação Browser disponível apenas na versão web. Use Exportar/Importar Banco para backup.",
      ),
    ),
  "import.browserScrape": () =>
    Promise.reject(
      new Error(
        "Importação Browser via URL disponível apenas na versão web. Use a importação XLSX para o modo offline.",
      ),
    ),
  "import.generatePushToken": () =>
    Promise.reject(new Error("Token de Push disponível apenas na versão web.")),
  "import.listCadernos": () => Promise.resolve([]),
  "import.deleteCaderno": () =>
    Promise.reject(new Error("Disponível apenas na versão web.")),
  "import.getPushToken": () => Promise.resolve({ token: null }),
  "calendar.getData": (i) =>
    loadDb().then((db) =>
      db.localCalendarGetData(i as { startDate: string; endDate: string }),
    ),
  "calendar.getActivities": (i) =>
    loadDb().then((db) => db.localCalendarGetActivities(i as any)),
  "calendar.saveLink": (i) =>
    loadDb().then((db) => db.localCalendarSaveLink(i as any)),
  "calendar.markCompleted": (i) =>
    loadDb().then((db) => {
      const input = i as { revisionId: number; completed: boolean };
      return db.localRevisionMarkCompleted({
        id: input.revisionId,
        completed: input.completed,
      });
    }),
  "dashboard.getTodayMinutes": () =>
    loadDb().then((db) => db.localTodayStudyMinutes()),
  "study.revisionScreen": (input) =>
    loadDb().then((db) =>
      db.localRevisionScreen(
        input as Parameters<typeof db.localRevisionScreen>[0],
      ),
    ),
  "history.get": (input) =>
    loadDb().then((db) =>
      db.localHistory(input as Parameters<typeof db.localHistory>[0]),
    ),
  "export.getSchedule": (input) =>
    loadDb().then((db) =>
      db.localExportSchedule(
        input as Parameters<typeof db.localExportSchedule>[0],
      ),
    ),
  "dashboard.getStats": () =>
    loadDb().then((db) => db.localDashboardGetStats()),
  "dashboard.getWeeklyStats": () =>
    loadDb().then((db) => db.localDashboardGetWeeklyStats()),
  "mockExam.list": () => loadDb().then((db) => db.localMockExamList()),
  "mockExam.create": (i) =>
    loadDb().then((db) =>
      db.localMockExamCreate(
        i as {
          name: string;
          date: string;
          correct: number;
          wrong: number;
          blank: number;
          totalQuestions: number;
        },
      ),
    ),
  "note.list": () => loadDb().then((db) => db.localNoteList()),
  "note.upsert": (i) =>
    loadDb().then((db) =>
      db.localNoteUpsert(
        i as {
          id?: number;
          userId: number;
          disciplineId: number;
          topicId?: number;
          title: string;
          content: string;
        },
      ),
    ),
  "note.delete": (i) =>
    loadDb().then((db) => db.localNoteDelete(i as { id: number })),
  "mockExam.update": (i) =>
    loadDb().then((db) =>
      db.localMockExamUpdate(
        i as {
          id: number;
          name?: string;
          date?: string;
          correct?: number;
          wrong?: number;
          blank?: number;
          totalQuestions?: number;
        },
      ),
    ),
  "mockExam.delete": (i) =>
    loadDb().then((db) => db.localMockExamDelete(i as { id: number })),
  "officialExam.preview": (i) =>
    loadDb().then((db) => db.localOfficialExamPreview(i as any)),
  "officialExam.import": (i) =>
    loadDb().then((db) => db.localOfficialExamImport(i as any)),
  "questionError.save": (i) =>
    loadDb().then((db) =>
      db.localSaveQuestionError(
        i as Parameters<typeof db.localSaveQuestionError>[0],
      ),
    ),
  "questionError.list": (i) =>
    loadDb().then(db => db.localGetQuestionErrors(i as Parameters<typeof db.localGetQuestionErrors>[0])),
  "questionError.delete": (i) =>
    loadDb().then((db) => db.localDeleteQuestionError(i as { id: number })),
  "questionError.setCause": (i) =>
    loadDb().then((db) => db.localSetQuestionErrorCause(i as any)),
  "questionError.causes": () => loadDb().then((db) => db.localGetErrorCauses()),
  "questionError.setReviewState": (i) =>
    loadDb().then((db) => db.localSetQuestionErrorReviewState(i as any)),
  "questionError.recordIntervention": (i) =>
    loadDb().then((db) => db.localRecordQuestionErrorIntervention(i as any)),
  // Mentor / Flashcards (v10 Standalone)
  "mentor.chat": (i) => loadDb().then((db) => db.localMentorChat(i as any)),
  // 6.10.0: memória durável do Mentor (IndexedDB, nunca localStorage).
  "mentor.threadOpen": (i) =>
    loadDb().then((db) => db.localMentorThreadOpen(i as any)),
  "mentor.messageForNotice": (i) =>
    loadDb().then((db) =>
      db.localMentorMessageForNotice((i as { id: string }).id),
    ),
  "mentor.threadMessages": (i) =>
    loadDb()
      .then((db) => db.localMentorThreadOpen(i as any))
      .then((result) => result.messages),
  "mentor.threadMessageCount": (i) =>
    loadDb().then((db) => db.localMentorMessageCount(i as any)),
  "mentor.messageMarkRead": (i) =>
    loadDb().then((db) => db.localMentorMessageMarkRead(i as any)),
  "mentor.threadList": () => loadDb().then((db) => db.localMentorThreadList()),
  "mentor.threadCreate": (i) =>
    loadDb().then((db) => db.localMentorThreadCreate(i as any)),
  "mentor.threadDelete": (i) =>
    loadDb().then((db) => db.localMentorThreadDelete(i as any)),
  "mentor.messageAppend": (i) =>
    loadDb().then((db) => db.localMentorMessageAppendProc(i as any)),
  "mentor.contextOverview": () =>
    loadDb().then((db) => db.localMentorContextOverview()),
  "mentor.memoryList": () => loadDb().then((db) => db.localMentorMemoryList()),
  "mentor.memoryUpsert": (i) =>
    loadDb().then((db) => db.localMentorFactUpsert(i as any)),
  "mentor.memoryDelete": (i) =>
    loadDb().then((db) => db.localMentorFactDelete(i as any)),
  "mentor.memoryExtract": (i) =>
    loadDb().then((db) => db.localMentorMemoryExtract(i as any)),
  "mentor.beatPlan": () => loadDb().then((db) => db.localMentorBeatPlan()),
  "mentor.efficacy": () => loadDb().then((db) => db.localMentorEfficacy()),
  "mentor.clearFutureAgenda": (i) =>
    loadDb().then((db) => db.localMentorClearFutureAgenda(i as any)),
  "mentor.proactiveTurn": (i) =>
    loadDb().then((db) => db.localMentorProactiveTurn(i as any)),
  "mentor.turnList": (i) =>
    loadDb().then((db) => db.localMentorTurnList(i as any)),
  "mentor.proactiveCycle": (i) =>
    import("./mentorProactiveLocal").then((m) =>
      m.runMentorProactiveLocalCycle(i as any),
    ),
  "mentor.followUpDispatch": (i) =>
    import("./mentorFollowUpLocal").then((m) =>
      m.dispatchMentorAgendaLocal(i as any),
    ),
  "mentor.currentMission": () =>
    loadDb().then((db) => db.localMentorCurrentMission()),
  "mentor.decisionList": (i) =>
    loadDb().then(async (db) => {
      const items = await db.localMentorDecisionList(i as any);
      return { items, total: items.length };
    }),
  "mentor.clearOpportunities": () =>
    loadDb().then(async (db) => ({
      removed: await db.localMentorClearOpportunities(),
    })),
  "mentor.reactOpportunity": (i) =>
    loadDb().then(async (db) => {
      const input = i as {
        opportunityId: number;
        reaction: "accepted" | "snoozed" | "dismissed";
        hours?: number;
      };
      const opportunity = await db.localMentorOpportunityReact({
        id: input.opportunityId,
        reaction: input.reaction,
        hours: input.hours,
      });
      return { updated: Boolean(opportunity), opportunity };
    }),
  // Reação de emoji do aluno à mensagem (não é o react do card acima).
  "mentor.proactiveFeedback": (i) =>
    loadDb().then((db) => db.localMentorFeedbackRecord(i as any)),
  "mentor.messageReact": (i) =>
    loadDb().then((db) =>
      db.localMentorMessageReact(
        i as { messageId: number; emoji: string | null },
      ),
    ),
  "mentor.generateAdaptiveQuestion": (i) =>
    loadDb().then((db) => db.localGenerateAdaptiveQuestion(i as any)),
  // v6.9.15 (C1): ajuda do tutor tambem no APK (mesma politica, sem IA).
  "mentor.tutorTurn": (i) => loadDb().then((db) => db.localTutorTurn(i as any)),
  "mentor.testKey": (i) => loadDb().then((db) => db.localTestAiKey(i as any)),
  "mentor.reviewSimulado": (i) =>
    loadDb().then((db) => db.localReviewSimulado(i as any)),
  "study.coalesceReviewDebtPreview": (i) =>
    loadDb().then((db) => db.localCoalesceReviewDebtPreview(i as any)),
  "study.coalesceReviewDebt": (i) =>
    loadDb().then((db) => db.localCoalesceReviewDebt(i as any)),
  "study.undoCoalesceReviewDebt": (i) =>
    loadDb().then((db) =>
      db.localUndoCoalesceReviewDebt(i as { batchId: string }),
    ),
  "study.overview": (i) =>
    loadDb().then((db) => db.localStudyOverview(i as any)),
  "study.startPretest": (i) =>
    loadDb().then((db) => db.localStartPretest(i as { topicId: number })),
  "study.savePrediction": (i) =>
    loadDb().then((db) => db.localSavePrediction(i as any)),
  "study.experimentReport": (i) =>
    loadDb().then((db) =>
      db.localStudyExperimentReport(i as { key?: string } | undefined),
    ),
  "study.retentionMetrics": () =>
    loadDb().then((db) => db.localStudyRetentionMetrics()),
  "study.weeklyReview": () =>
    loadDb().then((db) => db.localStudyWeeklyReview()),
  "study.recentSessions": (i) =>
    loadDb().then((db) =>
      db.localStudyRecentSessions(
        i as Parameters<typeof db.localStudyRecentSessions>[0],
      ),
    ),
  "study.recordSession": (i) =>
    loadDb().then((db) =>
      db.localStudyRecordSession(
        i as Parameters<typeof db.localStudyRecordSession>[0],
      ),
    ),
  "study.masterySnapshot": () =>
    loadDb().then((db) =>
      db.localStudyMasterySnapshot().then((topics) => ({ topics })),
    ),
  "study.explainBankError": (i) =>
    loadDb().then((db) =>
      db.localExplainBankError(
        i as Parameters<typeof db.localExplainBankError>[0],
      ),
    ),
  "study.recordAttempt": (i) =>
    loadDb().then((db) =>
      db.localRecordQuestionAttempt(
        i as Parameters<typeof db.localRecordQuestionAttempt>[0],
      ),
    ),
  "study.recordBrowserAnswer": (i) =>
    loadDb().then((db) =>
      db.localRecordBrowserAnswer(
        i as Parameters<typeof db.localRecordBrowserAnswer>[0],
      ),
    ),
  "study.importCaderno": (i) =>
    loadDb().then((db) =>
      db.localImportCaderno(i as Parameters<typeof db.localImportCaderno>[0]),
    ),
  // Estado do usuário na base própria (paridade Android obrigatória).
  "study.toggleQuestionBookmark": (i) =>
    loadDb().then((db) =>
      db.localToggleQuestionBookmark(
        i as Parameters<typeof db.localToggleQuestionBookmark>[0],
      ),
    ),
  "study.listQuestionBookmarks": () =>
    loadDb().then((db) => db.localListQuestionBookmarks()),
  "study.upsertQuestionReview": (i) =>
    loadDb().then((db) =>
      db.localUpsertQuestionReview(
        i as Parameters<typeof db.localUpsertQuestionReview>[0],
      ),
    ),
  "study.listQuestionReviewDue": (i) =>
    loadDb().then((db) =>
      db.localListQuestionReviewDue(
        i as Parameters<typeof db.localListQuestionReviewDue>[0],
      ),
    ),
  "study.questionHistory": (i) =>
    loadDb().then((db) =>
      db.localQuestionHistory(
        i as Parameters<typeof db.localQuestionHistory>[0],
      ),
    ),
  "study.applyWeekReplan": (i) => loadDb().then(db => db.localApplyWeekReplan(i)),
  "study.attemptEvolution": (i) => loadDb().then(db => db.localAttemptEvolution(i)),
  "study.editAttempt": (i) => loadDb().then(db => db.localEditQuestionAttempt(i as Parameters<typeof db.localEditQuestionAttempt>[0])),
  "study.attemptsForHistory": (i) => loadDb().then(db => db.localAttemptsForHistory(i as Parameters<typeof db.localAttemptsForHistory>[0])),
  "study.updateContinuity": (i) =>
    loadDb().then(db => db.localSetStudyContinuity(i as Parameters<typeof db.localSetStudyContinuity>[0])),
  "study.listBaseAttempts": (i) =>
    loadDb().then((db) =>
      db.localListBaseAttempts(
        i as Parameters<typeof db.localListBaseAttempts>[0],
      ),
    ),
  "study.listAnsweredSignatures": () =>
    loadDb().then((db) => db.localListAnsweredSignatures()),
  "study.saveQuestionSet": (i) =>
    loadDb().then((db) =>
      db.localSaveQuestionSet(
        i as Parameters<typeof db.localSaveQuestionSet>[0],
      ),
    ),
  "study.listQuestionSets": () =>
    loadDb().then((db) => db.localListQuestionSets()),
  "study.deleteQuestionSet": (i) =>
    loadDb().then((db) =>
      db.localDeleteQuestionSet(
        i as Parameters<typeof db.localDeleteQuestionSet>[0],
      ),
    ),
  "study.errorPatterns": () =>
    loadDb().then((db) => db.localStudyErrorPatterns()),
  "mentor.getBrowserRegressions": (i) =>
    loadDb().then((db) => db.localGetBrowserRegressions(i as any)),
  "flashcard.list": () => loadDb().then((db) => db.localFlashcardList()),
  "flashcard.create": (i) =>
    loadDb().then((db) => db.localFlashcardCreate(i as any)),
  "flashcard.update": (i) =>
    loadDb().then((db) => db.localFlashcardUpdate(i as any)),
  "flashcard.delete": (i) =>
    loadDb().then((db) => db.localFlashcardDelete(i as any)),
  "flashcard.review": (i) =>
    loadDb().then((db) => db.localFlashcardReview(i as any)),
  "essay.list": (i) =>
    loadDb().then((db) => db.localEssayList((i as any)?.disciplineId)),
  "essay.save": (i) => loadDb().then((db) => db.localEssaySave(i as any)),
  "essay.update": (i) =>
    loadDb().then((db) => {
      const { id, ...data } = i as {
        id: number;
        title?: string;
        transcription?: string;
        status?: "draft" | "pending" | "corrected";
      };
      return db.localEssayUpdate(id, data);
    }),
  "essay.delete": (i) =>
    loadDb().then((db) => db.localEssayDelete((i as any).id)),
  "subjectiveAnswer.save": (i) =>
    loadDb().then((db) => db.localSaveSubjectiveAnswer(i as any)),
  "subjectiveAnswer.list": (i) =>
    loadDb().then((db) => db.localGetSubjectiveAnswers(i as any)),
  "subjectiveAnswer.delete": (i) =>
    loadDb().then((db) => db.localDeleteSubjectiveAnswer(i as any)),
  "mentor.getWeakProfile": () =>
    loadDb().then((db) => db.localGetWeakProfile()),
  "mentor.getDailyBriefing": () =>
    loadDb().then((db) => db.localGetDailyBriefing()),
  "mentor.diagnoseError": (i) =>
    loadDb().then((db) => db.localDiagnoseError(i as any)),
  "ai.processText": (i) => loadDb().then((db) => db.localProcessText(i as any)),
  "ai.generateFlashcardsFromText": (i) =>
    loadDb().then((db) => db.localGenerateFlashcardsFromText(i as any)),
  "mentor.getConceptConfusions": () =>
    loadDb().then((db) => db.localGetConceptConfusions()),
  "mentor.saveConceptConfusion": (i) =>
    loadDb().then((db) => db.localSaveConceptConfusion(i as any)),
  "study.attemptTrends": () =>
    loadDb().then((db) => db.localStudyAttemptTrends()),
  // v6.9.7: calibração, lei seca e consolidação no APK (mesmas funções puras).
  "study.calibration": () => loadDb().then((db) => db.localStudyCalibration()),
  "flashcard.buildLeiSeca": (i) =>
    loadDb().then((db) =>
      db.localBuildLeiSeca(i as { topicIds?: number[] } | undefined),
    ),
  "flashcard.leiSecaToday": () => loadDb().then((db) => db.localLeiSecaToday()),
  "discipline.consolidationPreview": () =>
    loadDb().then((db) => db.localDisciplineConsolidationPreview()),
  "discipline.consolidate": () =>
    loadDb().then((db) => db.localConsolidateDisciplines()),
  "mockExam.paceReport": () => Promise.resolve(null),
  "flashcard.generateFromErrors": (i) =>
    loadDb().then((db) =>
      db.localGenerateFlashcardsFromErrors(
        i as { errorIds?: number[] } | undefined,
      ),
    ),
  "edital.overview": () => loadDb().then((db) => db.localEditalOverview()),
  "edital.setActiveExam": (i) =>
    loadDb().then((db) => db.localEditalSetActiveExam(i as { examId: string })),
  "edital.coverage": () => loadDb().then((db) => db.localEditalCoverage()),
  "edital.suggestLinks": (i) =>
    loadDb().then((db) =>
      db.localEditalSuggestLinks(i as { apply?: boolean; threshold?: number }),
    ),
  "edital.linkRow": (i) =>
    loadDb().then((db) => db.localEditalLinkRow(i as any)),
  "v10.updateV10Settings": (i) =>
    loadDb().then((db) => db.localUpdateSettings(i as Record<string, unknown>)),
  "v10.saveRecallRating": (i) => Promise.resolve({ success: true }),
  // v6.9.5: paridade offline da captura do Browser na Sessão Guiada.
  "browser.liveActivity": (i) =>
    loadDb().then((db) =>
      db.localBrowserLiveActivity(
        i as { since: string; until?: string; limit?: number },
      ),
    ),
  "browser.addManualAnswer": (i) =>
    loadDb().then((db) =>
      db.localBrowserAddManualAnswer(
        i as { correct: boolean; topicId?: number | null },
      ),
    ),
  "browser.undoLastAnswer": (i) =>
    loadDb().then((db) =>
      db.localBrowserUndoLastAnswer(i as { since: string }),
    ),
  "browser.pendingClassifications": () =>
    loadDb().then((db) => db.localBrowserPendingClassifications()),
  "browser.resolvePending": (i) =>
    loadDb().then((db) => db.localBrowserResolvePending(i)),
  "browser.setAutoCompleteAfter": () => Promise.resolve({ ok: true, value: 0 }),
  // v6.9.6: Caderno Vivo no APK — lê/cria o que é dado do aluno; o que depende
  // do servidor (PDF e IA) responde com uma explicação clara.
  "learning.list": () => loadDb().then((db) => db.localLearningList()),
  "learning.get": (i) =>
    loadDb().then((db) => db.localLearningGet(i as { docId?: string })),
  "learning.remove": (i) =>
    loadDb().then((db) => db.localLearningRemove(i as { docId: string })),
  // Mensagem honesta em vez de "Procedimento local não implementado".
  "learning.sectionQuestions": async () => {
    throw new Error(
      "Gerar perguntas de uma seção usa a sua chave de IA e precisa de internet.",
    );
  },
  "learning.analogies": async () => {
    throw new Error(
      "Criar analogias usa a sua chave de IA e precisa de internet.",
    );
  },
  "learning.microWorld": async () => {
    throw new Error(
      "Criar micro-mundo usa a sua chave de IA e precisa de internet.",
    );
  },
  "learning.importPdf": (i) =>
    loadDb().then((db) =>
      db.localLearningImportPdf(i as { base64: string; fileName?: string }),
    ),
  "learning.analogiesFor": (i) =>
    loadDb().then((db) =>
      db.localLearningAnalogies(i as { topicName?: string } | undefined),
    ),
  "learning.saveAnalogy": (i) =>
    loadDb().then((db) =>
      db.localLearningSaveAnalogy(i as Record<string, unknown>),
    ),
  "learning.microWorldsFor": (i) =>
    loadDb().then((db) =>
      db.localLearningMicroWorlds(i as { topicName?: string } | undefined),
    ),
  "learning.saveMicroWorld": (i) =>
    loadDb().then((db) =>
      db.localLearningSaveMicroWorld(i as Record<string, unknown>),
    ),
  "learning.lessonsFor": (i) =>
    loadDb().then((db) =>
      db.localLearningLessons(i as { topicName?: string } | undefined),
    ),
  "learning.saveLesson": (i) =>
    loadDb().then((db) => db.localLearningSaveLesson(i as any)),
  "learning.deleteLesson": (i) =>
    loadDb().then((db) =>
      db.localLearningDeleteLesson(i as { lessonId: string }),
    ),
  "learning.lessonStudiedToday": (i) =>
    loadDb().then((db) =>
      db.localLessonStudiedToday(i as { topicName: string }),
    ),
  "learning.markLessonStudied": (i) =>
    loadDb().then((db) =>
      db.localMarkLessonStudied(i as { topicName: string; topicId?: number }),
    ),
  "learning.startGeneration": () =>
    loadDb().then((db) => db.localStartGeneration()),
  "learning.generationStatus": () =>
    loadDb().then((db) => db.localGenerationStatus()),
  "learning.cancelGeneration": () =>
    loadDb().then((db) => db.localCancelGeneration()),
  // v6.9.11 (B7): micro-recuperação da seção também no aparelho.
  "learning.saveSectionRecall": (i) =>
    loadDb().then((db) => db.localSaveSectionRecall(i as any)),
  "learning.sectionRecalls": (i) =>
    loadDb().then((db) => db.localGetSectionRecalls(i as { docId: string })),
};

export function createLocalLink(): TRPCLink<AppRouter> {
  return () =>
    ({ op, next }) => {
      const handler = PROCEDURES[op.path];
      if (!handler) {
        return observable((observer) => {
          observer.error(
            TRPCClientError.from(
              new Error(`Procedimento local não implementado: ${op.path}`),
            ),
          );
        });
      }
      return observable((observer) => {
        handler(op.input)
          .then((data) => {
            try {
              const serialized = superjson.serialize(data);
              const json = { result: { data: serialized } };
              const transformed = transformResult(json, superjson);
              if (!transformed.ok) {
                observer.error(TRPCClientError.from(transformed.error));
                return;
              }
              observer.next({ result: transformed.result });
              observer.complete();
            } catch {
              observer.next({ result: { type: "data", data } } as any);
              observer.complete();
            }
          })
          .catch((err) => {
            observer.error(
              err instanceof TRPCClientError ? err : TRPCClientError.from(err),
            );
          });
      });
    };
}
