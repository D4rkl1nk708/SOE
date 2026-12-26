import { applyWeekDates, weekReplanSchema } from "@shared/weekReplan";
import { attemptEvolution, evolutionFilters } from "@shared/attemptEvolution";
import { notebookPage, summarizeCauses } from "@shared/notebookQueries";
import { attemptEffects, type BankAnswer } from "@shared/attemptEffects";
import { applyAttemptEdit, attemptEditSchema, type AttemptEdit } from "@shared/attemptCorrections";
import { applyContinuityUpdate, continuityUpdateSchema, type ContinuityUpdate, type StudyContinuity } from "@shared/studyContinuity";
import type { MentorActivityData } from "@shared/mentorActivities";
import { declaredStudyPreference } from "@shared/mentorMemory";
import {
  availableMentorAction,
  mentorResumeAt,
  nextMentorOpportunity,
  selectMentorMission,
} from "@shared/mentorEpisode";
import { bankOutsideTopics, recentSessionsWithBank } from "@shared/bankActivity";
import type { QuestionAttempt } from "@shared/types";
import {
  buildRevisionScreen,
  type RevisionPages,
} from "@shared/revisionScreen";
import {
  buildScheduleExport,
  buildStudyHistory,
  type HistoryFilters,
} from "@shared/studyHistory";
import { studyMinutesOn } from "@shared/studyMinutes";
import { smartMergeDatabases, normalizeString } from "@shared/merge";
import {
  applyReviewCoalesce,
  planReviewCoalesce,
  undoReviewCoalesce,
} from "@shared/reviewCoalesce";
import { recoverAttemptsFromStudyEvents } from "@shared/attemptRecovery";
import { countDuePendingRevisions } from "@shared/pendingCounts";
import {
  DATABASE_ARRAY_COLLECTION_SET,
  MAX_QUESTION_ATTEMPTS,
  counterFloor,
  maxNumericId,
} from "@shared/databaseCollections";
import {
  applyBrowserAbsolute,
  applyManualTotal,
  applyPerformanceDelta,
  ensureBySource,
  sumBySource,
  totalsFromBySource,
} from "@shared/questionPerformance";
import {
  initialQuestionReviewFields,
  isQuestionReviewDue,
  nextQuestionReviewFields,
} from "@shared/questionReview";
import { migrateLegacyBrowserData } from "@shared/legacyBrowserData";
/**
 * Camada de armazenamento local (IndexedDB) para o app rodar standalone no Android.
 * Replica a lógica do backend jsonStorage.
 */
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import Dexie, { type Table } from "dexie";
import {
  buildSchedule,
  formatDateForDb,
  getScheduleParams,
  isValidRevisionSecondPhaseDays,
} from "@shared/scheduling";
import {
  addLocalDays,
  isSameLocalDay,
  localDayFrom,
  localDayISO,
} from "@shared/localDay";
import {
  limitConsecutiveRevisions,
  normalizeLocalDay,
  overdueDaysFor,
  overdueReason,
  planRevisionScore,
  topicsCompletedOnLocalDay,
} from "@shared/planRules";
import { callAiProvider, extractJSON, AiProvider } from "./aiHelpers";
import {
  createExtraCollectionsReflectionAdapter,
  markReflectionThoughtsDelivered,
  recordReflectionContextAccess,
  syncMentorReflection,
  type MentorReflectionSyncResult,
} from "./mentorReflectionStore";
import { computeDisciplineTrends } from "@shared/attemptTrends";
import { buildMentorSignals } from "@shared/mentorSignals";
import {
  mentorClockLine,
  mentorHistoryLine,
  mentorLocalDay,
  mentorTimeZone,
} from "@shared/mentorClock";
import {
  MENTOR_AGENDA_EVENT,
  MENTOR_FOLLOWUP_ACK_KIND,
  decideMentorFollowUpChat,
  mentorFollowUpUserText,
} from "@shared/mentorFollowUp";
import {
  computeEditalCoverage,
  suggestTopicLinks,
} from "@shared/editalCoverage";
import {
  MAX_LESSONS,
  MAX_TOPIC_LESSON_VERSIONS,
  deleteLessonFrom,
  lessonsForTopic,
  upsertLesson,
  type SavedLesson,
} from "@shared/topicLessons";
import {
  calibrationAdvice,
  summarizeCalibration,
  summarizeCalibrationByDiscipline,
} from "@shared/calibration";
import {
  buildLeiSecaCards,
  resolveDailyCap,
  selectLeiSecaToday,
  summarizeLeiSecaDeck,
} from "@shared/leiSeca";
import { summarizeDuplicates } from "@shared/disciplineDuplicates";
import {
  buildOfficialExamPreview,
  existingSignaturesFrom,
  matchDisciplineLabel,
  parseAnswerKey,
  parseExamQuestions,
  recordStatementSignatures,
  statementSignatureOf,
  statementSignatures,
  titleCaseLabel,
  validateAiQuestions,
  type DisciplineAssignment,
  type OfficialExamPreview,
} from "@shared/officialExamImport";
import { bancaPaceSeconds } from "@shared/examPace";
import { masteryFromRecalls, type Recall } from "@shared/mastery";
import { MIN_RECALL_GAP_DAYS, planSpacingFixes } from "@shared/spacingGuard";
import {
  calibrationCurve,
  shouldHypercorrect,
  summarizeMockExamPredictions,
  summarizePredictions,
  summarizeThreeWayCalibration,
} from "@shared/prediction";
import { summarizeExperiment } from "@shared/experiment";
import { classifyTutorIntent, decideTutorMove } from "@shared/tutorPolicy";
import { computeRetentionMetrics } from "@shared/retention";
import { buildContrastPairs } from "@shared/confusable";
import { expectedGainPerMinute } from "@shared/expectedGain";
import {
  extractDerivedFacts,
  factFromAddressRequest,
  factFromRecadoReply,
  factsToPromptLines,
  mentorAddressAck,
  mentorAddressFromFacts,
  mentorAddressPromptBlock,
  parseMentorAddressRequest,
  parseModelFacts,
  stripInventedVocative,
  upsertFact,
  type ReflectionRealData,
} from "@shared/mentorMemory";
import {
  aiKeyFingerprint,
  aiRetryMessage,
  sanitizeAiError,
} from "@shared/aiRotation";
import { keepLocalSecrets, withoutSecrets } from "@shared/backupSecrets";
import {
  buildDeclaredAbsenceFact,
  isDeclaredAbsenceSignal,
} from "@shared/mentorDeclaredAbsence";
import {
  computeContextHash,
  decideMentorDelivery,
  extractNumbers,
  factsToPolicyFacts,
  mentorPauseSkipReason,
  mentorPausedUntil,
  type MentorPolicyContext,
  type MentorPolicyData,
  type MentorRecadoFormato,
} from "@shared/mentorPolicy";
import {
  MENTOR_WEEK_DAYS,
  mentorFormatInstruction,
  mentorHistoryBlock,
  mentorIntentFallback,
  mentorIntentPrompt,
  mentorIntentsWithData,
  planMentorWeek,
  type MentorIntent,
} from "@shared/mentorWeek";
import { mentorNotificationBody } from "@shared/mentorRecado";
import {
  buildMentorFullContext,
  isBankMetaFresh,
  mentorContextPolicyFragment,
  type MentorFullContext,
} from "@shared/mentorContext";
import {
  sanitizeMentorBankMeta,
  type MentorBankMeta,
} from "@shared/mentorQuestionBank";
import {
  MENTOR_IGNORE_AFTER_MS,
  MENTOR_RECADO_VALIDITY_MS,
  buildMentorErrorPattern,
  buildMentorRevisionBatch,
  buildMentorRevisionQueue,
  buildMentorSignalsV2,
  learnMentorPreferences,
  mentorFactIsNovel,
  mentorWhyNow,
  sanitizeMentorFeedbackEvents,
  type MentorFeedbackEvent,
  type MentorFeedbackType,
  type MentorLearnedPreferences,
} from "@shared/mentorProactiveV2";
import { mentorCapabilitiesPromptBlock } from "@shared/mentorCapabilities";
import { mockExamScore } from "@shared/mockExamStats";
import {
  dueQuestionErrorRetests,
  findDuplicateQuestionError,
  initialQuestionErrorReview,
  normalizeQuestionErrorReview,
  recordErrorInterventionUse,
  transitionQuestionErrorReview,
  type ErrorInterventionUse,
  type QuestionErrorReviewAction,
  type QuestionErrorListFilters,
} from "@shared/errorNotebook";
import {
  collectStudyActivity,
  deriveStudyStreakFromData,
} from "@shared/studyStreak";
import { buildMentorEfficacyPanel } from "@shared/mentorEfficacy";
import { buildMentorNativeGuard } from "@shared/mentorNativeGuard";
import {
  mentorIntentControlAllows,
  sanitizeMentorDeliveryWindows,
  type MentorDeliveryWindow,
  type MentorNativeQuietWindow,
} from "@shared/mentorQuiet";
import {
  buildMentorExtraSignals,
  buildPersistentMentorPlan,
  isMentorExtraIntent,
  mentorSlotFits,
  sanitizeMentorPersistedPlan,
  type MentorDayLoad,
  type MentorProgressData,
} from "@shared/mentorBeatV21";
import {
  MENTOR_NATIVE_LEDGER_JS_KEY,
  buildMentorNativeSnapshotBase,
  buildMentorProactiveConfig,
  finalizeMentorNativeSnapshot,
  mentorNativeLedgerDeliveredOn,
  mentorNativeLedgerHistory,
  parseMentorNativeLedger,
  type MentorNativeLedger,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";
import {
  applyMentorReaction,
  mentorReactionsPromptBlock,
  mergeMentorReactions,
  parseMentorReactBlocks,
  type MentorReactionActor,
} from "@shared/mentorReactions";
import type {
  AiKeyStatRecord,
  BankRef,
  PerformanceBySource,
  QuestionBookmark,
  QuestionReviewState,
  QuestionSet,
  MentorAgendaItem,
  MentorFactRecord,
  MentorMessage,
  MentorThread,
  MentorTurnRecord,
  MentorOpportunityRecord,
  MentorOpportunityState,
  MentorFindingRecord,
  StudentFactRecord,
  MentorOpportunityDecision,
  UserSettings,
} from "@shared/types";

const now = () => new Date().toISOString();

interface User {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  role: string;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  lastSignedIn: string;
}

interface Discipline {
  id: number;
  userId: number;
  name: string;
  color: string;
  weight: number;
  order: number;
  studyTimeSeconds: number;
  performance?: {
    questionsResolved: number;
    accuracy: number;
    correctCount: number;
    errorCount: number;
  };
  createdAt: string;
  updatedAt: string;
}

interface Topic {
  id: number;
  userId: number;
  disciplineId: number;
  name: string;
  order: number;
  studyDate: string;
  notes: string | null;
  studyTimeSeconds: number;
  performance?: {
    questionsResolved: number;
    accuracy: number;
    correctCount: number;
    errorCount: number;
    errorByAttention?: number;
    errorByForgetting?: number;
    errorByTheory?: number;
    errorByTrap?: number;
    fastErrors?: number;
    slowErrors?: number;
    history?: { date: string; accuracy: number; questionsResolved: number }[];
    /** Contador por fonte; total acima é derivado (questionPerformance). */
    bySource?: PerformanceBySource;
    browserAbsolute?: {
      correctCount: number;
      errorCount: number;
      importedAt?: string;
    };
    incidencia?: number;
    totalQuestoesBanca?: number;
    bancaDominante?: string;
    bancaStats?: Record<string, { correct: number; wrong: number }>;
    dificuldade?: number;
    lastImportedAt?: string;
    [key: string]: any;
  };
  topicNotes?: string[];
  createdAt: string;
  updatedAt: string;
}

interface Revision {
  id: number;
  userId: number;
  topicId: number;
  scheduledDate: string;
  type: "revision" | "test";
  revisionNumber: number;
  completed: boolean;
  ignored: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  link?: string;
}

interface MockExam {
  id: number;
  bankScoring?: { negativeMarking: boolean; wrongCertoErrado: number };
  submissionId?: string;
  userId: number;
  name: string;
  date: string;
  correct: number;
  wrong: number;
  blank: number;
  totalQuestions: number;
  score: number;
  createdAt: string;
  questions?: any[];
  answers?: Record<string, string>;
  blueprint?: any[];
  status?: "in_progress" | "completed";
  mode?: "cebraspe" | "multiple";
  durationMinutes?: number;
  completedAt?: string;
}

interface Note {
  id: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

interface Counters {
  [key: string]: number;
  users: number;
  disciplines: number;
  topics: number;
  revisions: number;
  mockExams: number;
  notes: number;
  questionErrors: number;
  flashcards: number;
  browserSnapshots: number;
  conceptConfusions: number;
  essays: number;
}

interface Flashcard {
  id: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  noteId?: number;
  front: string;
  back: string;
  interval: number;
  easeFactor: number;
  repetitions: number;
  nextReviewDate: string;
  createdAt: string;
  updatedAt: string;
}

interface BrowserTopicSnapshot {
  topicName: string;
  disciplineName: string;
  questionsResolved: number;
  correctCount: number;
  errorCount: number;
  accuracy: number;
}

interface BrowserSnapshot {
  id: number;
  userId: number;
  importedAt: string;
  totalQuestions: number;
  totalCorrect: number;
  totalErrors: number;
  overallAccuracy: number;
  topics: BrowserTopicSnapshot[];
}

interface QuestionError {
  attemptIds?: string[];
  independentError?: boolean;
  lastWrongAt?: string;
  id: number;
  userId: number;
  topicId: number;
  disciplineId: number;
  questionId?: string;
  banca?: string;
  year?: number;
  contest?: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  userAnswer?: string;
  correctAnswer?: string;
  errorOrigin?: "attention" | "forgetting" | "theory" | "trap";
  /** v6.9.11 (B3/B6): explicação do aluno e causa em 1 toque. */
  explanation?: string;
  cause?: "conceito" | "literalidade" | "leitura" | "desatencao" | "banca" | "tempo" | "chute";
  causeUpdatedAt?: string;
  reviewState?: "pendente" | "revisado" | "superado";
  reviewStateUpdatedAt?: string | null;
  retestDueAt?: string | null;
  retestCount?: number;
  lastRetestAt?: string | null;
  lastRetestResult?: "acertei" | "errei" | null;
  confidence?: "chute" | "acho" | "certeza" | null;
  confidencePhase?: "before_result" | "after_result" | null;
  chosenDistractor?: string | null;
  errorInterventions?: ErrorInterventionUse[];
  statementPending?: boolean;
  /** E3: resolução/comentário da fonte, importado na captura/paste. */
  resolution?: string;
  /** E3: racional do distrator da fonte; ausente = lacuna declarada. */
  distractorRationale?: string;
  source?: "manual" | "browser" | "mined" | "base";
  bankRef?: BankRef;
  supportText?: string;
  imageName?: string;
  statementSignature?: string;
  /** Disciplina/assunto da base (fallback sem mapeamento no edital). */
  bankDisciplina?: string;
  bankAssunto?: string;
  bankFormato?: string;
  aiAnalysis?: string;
  aiRevisionTip?: string;
  aiSimilarQuestions?: string;
  aiFlashcardGenerated?: boolean;
  createdAt: string;
}

export interface SubjectiveAnswer {
  id?: number;
  userId: number;
  revisionId: number;
  topicId: number;
  topicName: string;
  disciplineName: string;
  banca: string;
  imageDataUrl: string;
  transcription: string;
  correction: string;
  score?: number;
  createdAt: string;
}

export interface ConceptConfusion {
  id: number;
  userId: number;
  disciplineId?: number;
  discipline?: string;
  conceptA: string;
  conceptB: string;
  explanation: string;
  count: number;
  lastDetectedAt: string;
}

export interface Essay {
  id?: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  title: string;
  banca: string;
  originalImage?: string;
  transcription: string;
  correction?: {
    score: number;
    feedback: string;
    errors: Array<{
      type: string;
      description: string;
      suggestion?: string;
      line?: number;
    }>;
    gradeBreakdown: Record<string, number>;
  };
  status: "draft" | "pending" | "corrected";
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

class LocalDb extends Dexie {
  users!: Table<User & { id: number }>;
  disciplines!: Table<Discipline & { id: number }>;
  topics!: Table<Topic & { id: number }>;
  revisions!: Table<Revision & { id: number }>;
  mockExams!: Table<MockExam & { id: number }>;
  notes!: Table<Note & { id: number }>;
  questionErrors!: Table<QuestionError & { id: number }>;
  flashcards!: Table<Flashcard & { id: number }>;
  browserSnapshots!: Table<BrowserSnapshot & { id: number }>;
  extraCollections!: Table<{ key: string; data: unknown }>;
  counters!: Table<{ key: string; value: number }>;
  subjectiveAnswers!: Table<SubjectiveAnswer & { id: number }>;
  conceptConfusions!: Table<ConceptConfusion & { id: number }>;
  essays!: Table<Essay & { id: number }>;
  mentorThread!: Table<MentorThread & { id: number }>;
  mentorMessage!: Table<MentorMessage & { id: number }>;
  mentorFact!: Table<MentorFactRecord & { id: number }>;
  mentorAgenda!: Table<MentorAgendaItem & { id: number }>;
  mentorTurn!: Table<MentorTurnRecord & { id: number }>;
  /** Motor de proatividade (F1): auditoria silenciosa, sem texto. */
  mentorOpportunity!: Table<MentorOpportunityRecord>;
  /** P0: fatos observados, cache derivado e reconstruível. */
  studentFact!: Table<StudentFactRecord>;
  /** P4: funil da descoberta; vazia e sem escrita no P0. */
  mentorFinding!: Table<MentorFindingRecord>;
  /** 6.10.2: estatística do rodízio de chaves (só fingerprint, nunca a chave). */
  aiKeyStat!: Table<AiKeyStatRecord & { id: string }>;
  /** Base própria: favoritos/revisão por qid string, cadernos próprios. */
  questionBookmarks!: Table<QuestionBookmark & { id: string }>;
  questionReviewState!: Table<QuestionReviewState & { id: string }>;
  questionSets!: Table<QuestionSet & { id: number }>;
  learningDocs!: Table<{
    id: string;
    userId: number;
    title: string;
    pages: number;
    sections: number;
    createdAt: string;
    lastOpenedAt?: string;
    sectionsData: any[];
  }>;

  constructor() {
    super("SOE_Local");
    this.version(1).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      counters: "key",
    });
    this.version(2).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      questionErrors: "id, userId, topicId, disciplineId",
      counters: "key",
    });
    this.version(3).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      questionErrors: "id, userId, topicId, disciplineId",
      extraCollections: "key",
      counters: "key",
    });
    this.version(4).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      questionErrors: "id, userId, topicId, disciplineId",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
    });
    this.version(5).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
    });
    this.version(6).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
    });
    this.version(7).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
    });
    this.version(8).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
    });
    this.version(9).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
      learningDocs: "id, userId",
    });
    // v6.10.0: memória durável do Mentor (fim do histórico em localStorage).
    this.version(10).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
      learningDocs: "id, userId",
      mentorThread: "id, userId",
      mentorMessage: "id, userId, threadId",
      mentorFact: "id, userId, kind, key",
      mentorAgenda: "id, userId, messageId, at",
      mentorTurn: "id, userId, at",
    });

    // v11 (6.10.2): estatística do rodízio de chaves de IA. Só fingerprint.
    this.version(11).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
      learningDocs: "id, userId",
      mentorThread: "id, userId",
      mentorMessage: "id, userId, threadId",
      mentorFact: "id, userId, kind, key",
      mentorAgenda: "id, userId, messageId, at",
      mentorTurn: "id, userId, at",
      aiKeyStat: "id, userId, provider, model",
    });

    // v12 (motor F1): item + decisão auditável, sem texto e sem tela.
    this.version(12).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
      learningDocs: "id, userId",
      mentorThread: "id, userId",
      mentorMessage: "id, userId, threadId",
      mentorFact: "id, userId, kind, key",
      mentorAgenda: "id, userId, messageId, at",
      mentorTurn: "id, userId, at",
      aiKeyStat: "id, userId, provider, model",
      mentorOpportunity: "id, userId, key, state, validUntil",
    });

    // v13 (P0): tabela de fatos observados. Sem backfill: nasce vazia e o
    // primeiro ciclo recalcula tudo a partir das coleções que já existem.
    this.version(13).stores({
      users: "id, openId",
      disciplines: "id, userId",
      topics: "id, userId, disciplineId, [userId+disciplineId]",
      revisions: "id, userId, topicId, scheduledDate",
      mockExams: "id, userId",
      notes: "id, userId, disciplineId, topicId",
      questionErrors: "id, userId, topicId, disciplineId",
      flashcards: "id, userId, disciplineId, topicId",
      tecSnapshots: "id, userId, importedAt",
      extraCollections: "key",
      counters: "key",
      subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
      conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
      essays: "++id, userId, disciplineId, topicId, status, createdAt",
      learningDocs: "id, userId",
      mentorThread: "id, userId",
      mentorMessage: "id, userId, threadId",
      mentorFact: "id, userId, kind, key",
      mentorAgenda: "id, userId, messageId, at",
      mentorTurn: "id, userId, at",
      aiKeyStat: "id, userId, provider, model",
      mentorOpportunity: "id, userId, key, state, validUntil",
      studentFact: "id, userId, scope, subjectId, window, key",
      mentorFinding: "id, userId, shapeKey, instanceKey, state, relation",
    });

    // v14/v15: renomeação da tabela de snapshots para "Browser". A v14 cria a
    // tabela nova e copia a antiga (contador e cadernos idem); a v15 apaga a
    // antiga. Histórico acima fica como foi publicado, senão o Dexie recusa
    // abrir bancos existentes.
    this.version(14)
      .stores({
        browserSnapshots: "id, userId, importedAt",
      })
      .upgrade(async (tx) => {
        const legacy = await tx.table("tecSnapshots").toArray();
        if (legacy.length > 0) {
          await tx.table("browserSnapshots").bulkPut(legacy);
        }
        const counter = await tx.table("counters").get("tecSnapshots");
        if (counter) {
          await tx
            .table("counters")
            .put({ key: "browserSnapshots", value: counter.value });
          await tx.table("counters").delete("tecSnapshots");
        }
        const cadernos = await tx.table("extraCollections").get("cadernosTec");
        if (cadernos) {
          await tx
            .table("extraCollections")
            .put({ key: "cadernosBrowser", data: cadernos.data });
          await tx.table("extraCollections").delete("cadernosTec");
        }
      });
    this.version(15).stores({
      tecSnapshots: null,
    });
    // v16 (banco de questões): estado do usuário na base própria.
    // Favorito/revisão chaveados pelo qid namespaced (`base:<id>`);
    // caderno próprio com id numérico. Tentativas CONTINUAM em
    // settings.questionAttempts nesta versão: há dezenas de leitores
    // desse caminho e mover para tabela própria agora arriscaria o
    // histórico; o teto de 3000 saiu (MAX_QUESTION_ATTEMPTS) e a
    // migração para tabela fica para quando os leitores forem unificados.
    this.version(16).stores({
      questionBookmarks: "id, userId, questionId, disciplina, banca, ano",
      questionReviewState: "id, userId, questionId, dueAt",
      questionSets: "id, userId, name",
    });
  }
}

const db = new LocalDb();

// Snapshot do worker nativo: qualquer escrita relevante (revisão, erro,
// tópico, settings/pausa/limite/feedback, agenda, turno) reagenda
// do retrato no Android, para a decisão com o app fechado enxergar o dado
// novo. Debounce de 2s; só no nativo; leitura do snapshot não escreve nas
// tabelas observadas além de garantir o usuário, e a flag evita laço.
let mentorSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
let mentorSnapshotBuilding = false;
function scheduleMentorNativeSnapshotSync(): void {
  if (mentorSnapshotBuilding) return;
  try {
    if (!Capacitor.isNativePlatform()) return;
  } catch {
    return;
  }
  if (mentorSnapshotTimer) clearTimeout(mentorSnapshotTimer);
  mentorSnapshotTimer = setTimeout(() => {
    mentorSnapshotTimer = null;
    void (async () => {
      if (mentorSnapshotBuilding) return;
      mentorSnapshotBuilding = true;
      try {
        const snapshot = await localMentorNativeSnapshot();
        const { syncMentorNativeSnapshot } = await import("./mentorBeat");
        await syncMentorNativeSnapshot(snapshot);
      } catch {
        // Snapshot é aproximação do background; falha não quebra a escrita.
      } finally {
        mentorSnapshotBuilding = false;
      }
    })();
  }, 2000);
}
for (const table of [
  db.revisions,
  db.questionErrors,
  db.topics,
  db.users,
  db.mentorAgenda,
  db.mentorTurn,
] as Array<any>) {
  try {
    table.hook("creating", () => scheduleMentorNativeSnapshotSync());
    table.hook("updating", () => scheduleMentorNativeSnapshotSync());
    table.hook("deleting", () => scheduleMentorNativeSnapshotSync());
  } catch {
    // Tabela sem hook não bloqueia o app; beatPlan continua sincronizando.
  }
}

async function getCounters(): Promise<Counters> {
  const rows = await db.counters.toArray();
  const m: Record<string, number> = {};
  for (const r of rows) m[r.key] = r.value;
  return {
    users: m.users ?? 0,
    disciplines: m.disciplines ?? 0,
    topics: m.topics ?? 0,
    revisions: m.revisions ?? 0,
    mockExams: m.mockExams ?? 0,
    notes: m.notes ?? 0,
    questionErrors: m.questionErrors ?? 0,
    flashcards: m.flashcards ?? 0,
    browserSnapshots: m.browserSnapshots ?? m.tecSnapshots ?? 0,
    conceptConfusions: m.conceptConfusions ?? 0,
    essays: m.essays ?? 0,
    // 6.10.0: qualquer contador gravado volta na leitura. Sem este spread, o
    // incCounter da memória do Mentor (thread/mensagem/fato/agenda/turno)
    // relia 0 e devolvia sempre 1, sobrescrevendo a linha anterior.
    ...m,
  };
}

async function incCounter(key: keyof Counters | string): Promise<number> {
  const c = await getCounters();
  const name = String(key);
  const v = (c[name] ?? 0) + 1;
  await db.counters.put({ key: name, value: v });
  return v;
}

const LOCAL_USER_ID = 1;

async function ensureLocalUser(): Promise<User> {
  let u = await db.users.get(LOCAL_USER_ID);

  if (!u && Capacitor.isNativePlatform()) {
    try {
      const { value } = await Preferences.get({ key: "soe_user_backup" });
      if (value) {
        const backup = JSON.parse(value);
        if (backup.id === LOCAL_USER_ID) {
          u = await db.transaction("rw", db.users, async () => {
            const existing = await db.users.get(LOCAL_USER_ID);
            if (existing) return existing;
            await db.users.add(backup);
            return backup;
          });
        }
      }
    } catch (e) {
      console.warn("[LocalDb] Falha ao recuperar backup:", e);
    }
  }

  if (!u) {
    const settings = {
      theme: "light",
      studyStreak: { current: 0, best: 0, lastStudyDate: null },
      exams: [] as { id: string; name: string; date: string }[],
      editalCycle: [] as {
        id: string;
        title: string;
        durationMinutes: number;
        done: boolean;
      }[],
      editalRows: [] as {
        id: string;
        discipline: string;
        topic: string;
        completed: boolean;
        notes?: string;
      }[],
    };
    u = {
      id: LOCAL_USER_ID,
      openId: "local-user",
      name: "Usuário Local",
      email: "local@estudos.local",
      loginMethod: "local",
      role: "admin",
      settings,
      createdAt: now(),
      updatedAt: now(),
      lastSignedIn: now(),
    };
    const candidate = u;
    // Várias consultas da primeira tela podem iniciar antes da criação.
    u = await db.transaction("rw", db.users, db.counters, async () => {
      const existing = await db.users.get(LOCAL_USER_ID);
      if (existing) return existing;
      await db.users.add(candidate);
      await db.counters.put({ key: "users", value: 1 });
      return candidate;
    });
  }
  await recoverLocalAttemptsFromStudyEvents(u as User);
  return u as User;
}

let localAttemptRecoveryChecked = false;

/**
 * Migração segura (uma vez por sessão + marcador persistido): tentativas
 * que só existem como evento `answer` em settings.studyEvents voltam para
 * settings.questionAttempts, senão a calibração fica morta com o
 * histórico presente. O marcador impede ressuscitar tentativa desfeita
 * depois da recuperação; sem evento `answer`, nada é marcado nem gravado
 * (um sync futuro ainda pode trazer os eventos).
 */
async function recoverLocalAttemptsFromStudyEvents(user: User): Promise<void> {
  if (localAttemptRecoveryChecked) return;
  localAttemptRecoveryChecked = true;
  try {
    const settings = (user.settings || {}) as Record<string, any>;
    if (settings.attemptsStudyEventRecoveryV1) return;
    const events = Array.isArray(settings.studyEvents)
      ? settings.studyEvents
      : [];
    if (!events.some((event: any) => event?.type === "answer")) return;
    const attempts: any[] = Array.isArray(settings.questionAttempts)
      ? settings.questionAttempts
      : [];
    const recovered = recoverAttemptsFromStudyEvents({
      events,
      existingIds: new Set(attempts.map((attempt) => String(attempt?.id))),
      userId: LOCAL_USER_ID,
    });
    const nextSettings = {
      ...settings,
      questionAttempts: [...attempts, ...recovered]
        .sort((a, b) =>
          String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
        )
        .slice(-MAX_QUESTION_ATTEMPTS),
      attemptsStudyEventRecoveryV1: now(),
    };
    await db.users.update(LOCAL_USER_ID, { settings: nextSettings } as any);
    (user as any).settings = nextSettings;
  } catch {
    // Recuperação é reparo, nunca pode derrubar a abertura do app.
  }
}

export async function localAuthMe(): Promise<User | null> {
  return ensureLocalUser();
}

export async function localApplyWeekReplan(input: unknown) {
  const changes = weekReplanSchema.parse(input);
  return db.transaction("rw", db.revisions, async () => {
    const revisions = await db.revisions.where("userId").equals(LOCAL_USER_ID).toArray();
    const updated = applyWeekDates(revisions, changes);
    for (const row of updated) await db.revisions.update(row.id, { scheduledDate: row.scheduledDate, updatedAt: now() });
    return { moved: updated.length };
  });
}

export async function localSetStudyContinuity(input: ContinuityUpdate) {
  const update = continuityUpdateSchema.parse(input);
  return db.transaction("rw", db.users, async () => {
    const user = await db.users.get(LOCAL_USER_ID);
    if (!user) throw new Error("Usuário local não encontrado.");
    const current = user.settings.studyContinuity as StudyContinuity | undefined;
    const studyContinuity = applyContinuityUpdate(current, update);
    await db.users.update(LOCAL_USER_ID, { settings: { ...user.settings, studyContinuity } });
    return studyContinuity;
  });
}

export async function localUpdateSettings(
  input: Record<string, unknown>,
): Promise<{ success: boolean }> {
  // Paridade com o zod do servidor: o Dexie não valida nada sozinho, e um
  // intervalo de 2ª fase <= 0 gravado aqui agendava revisões para trás.
  if (
    "revisionSecondPhaseDays" in input &&
    input.revisionSecondPhaseDays !== undefined &&
    !isValidRevisionSecondPhaseDays(input.revisionSecondPhaseDays)
  ) {
    throw new Error(
      "Intervalo da segunda fase de revisões deve ficar entre 1 e 365 dias.",
    );
  }
  await ensureLocalUser();
  // Ler e atualizar na mesma transação evita que uma preferência gravada
  // em paralelo restaure uma cópia antiga de settings.questionAttempts.
  await db.transaction("rw", db.users, async () => {
    const u = await db.users.get(LOCAL_USER_ID);
    if (!u) throw new Error("Usuário local não encontrado.");
    const settings = { ...(u.settings as Record<string, unknown>), ...input };
    await db.users.update(LOCAL_USER_ID, { settings, updatedAt: now() });
  });

  if (Capacitor.isNativePlatform()) {
    try {
      const updatedUser = await db.users.get(LOCAL_USER_ID);
      if (updatedUser) {
        await Preferences.set({
          key: "soe_user_backup",
          value: JSON.stringify(updatedUser),
        });
      }
    } catch (e) {}
  }

  return { success: true };
}

export async function localExamList(): Promise<
  { id: string; name: string; date: string }[]
> {
  const u = await ensureLocalUser();
  return (
    ((u.settings as Record<string, unknown>).exams as {
      id: string;
      name: string;
      date: string;
    }[]) ?? []
  );
}

export async function localExamUpsert(input: {
  id?: string;
  name: string;
  date: string;
  targetScore?: number | null;
}): Promise<{ success: boolean; id: string }> {
  const u = await ensureLocalUser();
  const exams =
    ((u.settings as Record<string, unknown>).exams as {
      id: string;
      name: string;
      date: string;
      targetScore?: number;
    }[]) ?? [];
  const nextId =
    input.id ?? `exam-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const exists = exams.some((e) => e.id === nextId);
  const updated = exists
    ? exams.map((e) =>
        e.id === nextId
          ? {
              ...e,
              name: input.name,
              date: input.date,
              targetScore:
                input.targetScore === undefined
                  ? e.targetScore
                  : input.targetScore,
            }
          : e,
      )
    : [
        ...exams,
        {
          id: nextId,
          name: input.name,
          date: input.date,
          ...(input.targetScore != null
            ? { targetScore: input.targetScore }
            : {}),
        },
      ];
  await db.users.update(LOCAL_USER_ID, {
    settings: { ...(u.settings as Record<string, unknown>), exams: updated },
    updatedAt: now(),
  });
  return { success: true, id: nextId };
}

export async function localExamRemove(input: {
  id: string;
}): Promise<{ success: boolean }> {
  const u = await ensureLocalUser();
  const exams =
    ((u.settings as Record<string, unknown>).exams as {
      id: string;
      name: string;
      date: string;
    }[]) ?? [];
  const updated = exams.filter((e) => e.id !== input.id);
  await db.users.update(LOCAL_USER_ID, {
    settings: { ...(u.settings as Record<string, unknown>), exams: updated },
    updatedAt: now(),
  });
  return { success: true };
}

export async function localDisciplineList(): Promise<Discipline[]> {
  const list = await db.disciplines
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const allTopics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();

  const enriched = list.map((d) => {
    const discTopics = allTopics.filter((t) => t.disciplineId === d.id);
    const resolved = discTopics.reduce(
      (s, t) => s + (t.performance?.questionsResolved || 0),
      0,
    );
    const correct = discTopics.reduce(
      (s, t) => s + (t.performance?.correctCount || 0),
      0,
    );
    const error = discTopics.reduce(
      (s, t) => s + (t.performance?.errorCount || 0),
      0,
    );
    const totalDerived = Math.max(resolved, correct + error);
    const accuracy =
      totalDerived > 0 ? Math.round((correct / totalDerived) * 100) : 0;
    const studySecs = Math.max(
      d.studyTimeSeconds || 0,
      discTopics.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0),
    );

    const perf =
      d.performance && (d.performance.questionsResolved || 0) > totalDerived
        ? d.performance
        : {
            questionsResolved: totalDerived,
            accuracy,
            correctCount: correct,
            errorCount: error,
          };

    return {
      ...d,
      studyTimeSeconds: studySecs,
      performance: perf,
    };
  });

  return enriched.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

export async function localDisciplineCreate(input: {
  name: string;
  color: string;
  weight: number;
}): Promise<{ id: number }> {
  const list = await db.disciplines
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const normName = normalizeString(input.name);
  const existing = list.find((d) => normalizeString(d.name) === normName);
  if (existing) {
    return { id: existing.id };
  }
  const nextOrder = list.length
    ? Math.max(...list.map((d) => d.order ?? 0)) + 1
    : 1;
  const id = await incCounter("disciplines");
  await db.disciplines.add({
    id,
    userId: LOCAL_USER_ID,
    name: input.name.trim(),
    color: input.color,
    weight: input.weight,
    order: nextOrder,
    studyTimeSeconds: 0,
    createdAt: now(),
    updatedAt: now(),
  });
  return { id };
}

export async function localDisciplineUpdate(input: {
  id: number;
  name?: string;
  color?: string;
  weight?: number;
  order?: number;
}): Promise<{ success: boolean }> {
  const { id, ...data } = input;
  const d = await db.disciplines.get(id);
  if (d && d.userId === LOCAL_USER_ID) {
    await db.disciplines.update(id, { ...data, updatedAt: now() });
  }
  return { success: true };
}

export async function localDisciplineDelete(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const topics = await db.topics
    .where("[userId+disciplineId]")
    .equals([LOCAL_USER_ID, input.id])
    .toArray();
  for (const t of topics) {
    await db.revisions.where("topicId").equals(t.id).delete();
  }
  await db.topics.where("disciplineId").equals(input.id).delete();
  await db.notes.where("disciplineId").equals(input.id).delete();
  await db.disciplines.delete(input.id);
  return { success: true };
}

export async function localDisciplineReorder(input: {
  orderedIds: number[];
}): Promise<{ success: boolean }> {
  for (let i = 0; i < input.orderedIds.length; i++) {
    await db.disciplines.update(input.orderedIds[i], {
      order: i + 1,
      updatedAt: now(),
    });
  }
  return { success: true };
}

export async function localTopicList(input?: {
  disciplineId?: number;
  search?: string;
}): Promise<{ topics: Topic[]; disciplines: Discipline[] }> {
  let topics = await db.topics.where("userId").equals(LOCAL_USER_ID).toArray();
  if (input?.disciplineId)
    topics = topics.filter((t) => t.disciplineId === input.disciplineId);
  if (input?.search) {
    const s = input.search.toLowerCase();
    topics = topics.filter((t) => t.name.toLowerCase().includes(s));
  }
  topics.sort((a, b) => {
    if (a.disciplineId !== b.disciplineId)
      return a.disciplineId - b.disciplineId;
    return (a.order ?? 999) - (b.order ?? 999);
  });
  const disciplines = await localDisciplineList();
  return { topics, disciplines };
}

export async function localTopicCreate(input: {
  name: string;
  disciplineId: number;
  studyDate?: string;
  notes?: string;
}): Promise<{ id: number; revisionsCreated: number }> {
  const studyDate = input.studyDate ?? formatDateForDb(new Date());
  const u = await ensureLocalUser();
  const settings = u.settings as Record<string, unknown>;
  const params = getScheduleParams(settings);
  const list = await db.topics
    .where("[userId+disciplineId]")
    .equals([LOCAL_USER_ID, input.disciplineId])
    .toArray();
  const nextOrder = list.length
    ? Math.max(...list.map((t) => t.order ?? 0)) + 1
    : 1;
  const id = await incCounter("topics");
  await db.topics.add({
    id,
    userId: LOCAL_USER_ID,
    disciplineId: input.disciplineId,
    name: input.name,
    order: nextOrder,
    studyDate,
    notes: input.notes ?? null,
    studyTimeSeconds: 0,
    createdAt: now(),
    updatedAt: now(),
  });
  const activities = buildSchedule(new Date(studyDate), params);
  await db.transaction("rw", db.revisions, db.counters, async () => {
    for (const act of activities) {
      const rid = await incCounter("revisions");
      await db.revisions.add({
        id: rid,
        userId: LOCAL_USER_ID,
        topicId: id,
        scheduledDate: formatDateForDb(act.date),
        type: act.type,
        revisionNumber: act.revisionNumber,
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: now(),
        updatedAt: now(),
      });
    }
  });
  return { id, revisionsCreated: activities.length };
}

export async function localTopicDelete(input: {
  id: number;
}): Promise<{ success: true }> {
  await db.revisions.where("topicId").equals(input.id).delete();
  await db.notes.where("topicId").equals(input.id).delete();
  await db.topics.delete(input.id);
  return { success: true };
}

export async function localTopicUpdate(input: {
  id: number;
  name?: string;
  disciplineId?: number;
  notes?: string;
}): Promise<{ success: boolean }> {
  const { id, ...data } = input;
  const t = await db.topics.get(id);
  if (t && t.userId === LOCAL_USER_ID) {
    await db.topics.update(id, { ...data, updatedAt: now() });
  }
  return { success: true };
}

export async function localTopicSetPerformance(input: {
  topicId: number;
  correctCount: number;
  errorCount: number;
  errorByAttention?: number;
  errorByForgetting?: number;
  errorByTheory?: number;
  errorByTrap?: number;
  fastErrors?: number;
  slowErrors?: number;
  /** Baldes já calculados (incremento base/undo): total é o derivado. */
  bySource?: PerformanceBySource;
  browserAbsolute?: {
    correctCount: number;
    errorCount: number;
    importedAt?: string;
  };
  /** "browser" = total absoluto do caderno: max só no balde browser. */
  absoluteSource?: "browser";
  incidencia?: number;
  totalQuestoesBanca?: number;
  bancaDominante?: string;
  bancaStats?: Record<string, { correct: number; wrong: number }>;
  dificuldade?: number;
}): Promise<{ success: boolean }> {
  const t = await db.topics.get(input.topicId);
  if (t && t.userId === LOCAL_USER_ID) {
    const prev = t.performance;
    // Mesma resolução do servidor (shared/questionPerformance).
    const applied = input.bySource
      ? {
          bySource: input.bySource,
          browserAbsolute: input.browserAbsolute ?? prev?.browserAbsolute,
          ...totalsFromBySource(ensureBySource({ bySource: input.bySource })),
        }
      : input.absoluteSource === "browser"
        ? applyBrowserAbsolute(
            prev,
            input.correctCount,
            input.errorCount,
            now(),
          )
        : applyManualTotal(prev, input.correctCount, input.errorCount);
    const total = applied.questionsResolved;
    const accuracy = applied.accuracy;
    const today = formatDateForDb(new Date());

    const prevHistory = (prev?.history ?? []).filter((h) => h.date !== today);
    const history = [
      ...prevHistory,
      {
        date: today,
        accuracy: prev?.accuracy ?? 0,
        questionsResolved: prev?.questionsResolved ?? 0,
      },
    ].slice(-30);

    await db.topics.update(input.topicId, {
      performance: {
        ...(prev ?? {}),
        questionsResolved: total,
        accuracy,
        correctCount: applied.correctCount,
        errorCount: applied.errorCount,
        bySource: applied.bySource,
        browserAbsolute: applied.browserAbsolute,
        incidencia: input.incidencia ?? prev?.incidencia,
        totalQuestoesBanca:
          input.totalQuestoesBanca ?? prev?.totalQuestoesBanca,
        bancaDominante: input.bancaDominante ?? prev?.bancaDominante,
        bancaStats: input.bancaStats ?? prev?.bancaStats,
        dificuldade: input.dificuldade ?? prev?.dificuldade,
        errorByAttention: input.errorByAttention ?? prev?.errorByAttention ?? 0,
        errorByForgetting:
          input.errorByForgetting ?? prev?.errorByForgetting ?? 0,
        errorByTheory: input.errorByTheory ?? prev?.errorByTheory ?? 0,
        errorByTrap: input.errorByTrap ?? prev?.errorByTrap ?? 0,
        fastErrors: input.fastErrors ?? prev?.fastErrors ?? 0,
        slowErrors: input.slowErrors ?? prev?.slowErrors ?? 0,
        history,
      },
      updatedAt: now(),
    });

    // Also update parent discipline performance in IndexedDB for instant UI reactivity
    try {
      const discTopics = await db.topics
        .where("disciplineId")
        .equals(t.disciplineId)
        .toArray();
      const resolved = discTopics.reduce(
        (s, item) => s + (item.performance?.questionsResolved || 0),
        0,
      );
      const correct = discTopics.reduce(
        (s, item) => s + (item.performance?.correctCount || 0),
        0,
      );
      const error = discTopics.reduce(
        (s, item) => s + (item.performance?.errorCount || 0),
        0,
      );
      const totalDerived = Math.max(resolved, correct + error);
      const accuracyDisc =
        totalDerived > 0 ? Math.round((correct / totalDerived) * 100) : 0;

      await db.disciplines.update(t.disciplineId, {
        performance: {
          questionsResolved: totalDerived,
          accuracy: accuracyDisc,
          correctCount: correct,
          errorCount: error,
          bySource: sumBySource(discTopics.map((item) => item.performance)),
        } as any,
        updatedAt: now(),
      });
    } catch {}
  }
  return { success: true };
}

export async function localTopicAddStudyTime(input: {
  topicId: number;
  seconds: number;
}): Promise<{ success: boolean }> {
  const t = await db.topics.get(input.topicId);
  if (t && t.userId === LOCAL_USER_ID) {
    await db.topics.update(input.topicId, {
      studyTimeSeconds: (t.studyTimeSeconds || 0) + input.seconds,
      updatedAt: now(),
    });
  }
  return { success: true };
}

export async function localTopicReorder(input: {
  disciplineId: number;
  orderedIds: number[];
}): Promise<{ success: boolean }> {
  await db.transaction("rw", db.topics, async () => {
    await Promise.all(
      input.orderedIds.map((id, i) =>
        db.topics.update(id, { order: i + 1, updatedAt: now() }),
      ),
    );
  });
  return { success: true };
}

export async function localTopicResetAllStats(): Promise<{ success: boolean }> {
  const topics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  await Promise.all(
    topics.map((t) =>
      db.topics.update(t.id, {
        performance: undefined,
        updatedAt: now(),
      }),
    ),
  );
  return { success: true };
}

const DAY_MS = 86_400_000;

/** Revisão semanal no modo offline (equivalente a getWeeklyReview do servidor). */
export async function localStudyWeeklyReview(): Promise<{
  from: string;
  to: string;
  answered: number;
  correct: number;
  accuracy: number;
  sessions: number;
  minutes: number;
  revisionsCompleted: number;
  revisionsDueNext7: number;
  touchedTopics: number;
  wins: string[];
  risks: string[];
}> {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const nowMs = Date.now();
  const from = nowMs - 7 * DAY_MS;

  const attempts = (settings.questionAttempts || []).filter((attempt: any) => {
    const time = Date.parse(attempt?.createdAt || "");
    return Number.isFinite(time) && time >= from;
  });
  const answeredAttempts = attempts.filter((attempt: any) => attempt.answered);
  const correct = answeredAttempts.filter(
    (attempt: any) => attempt.correct,
  ).length;
  const sessionsLog = (settings.studySessionLog || []).filter(
    (session: any) => Date.parse(session?.date || "") >= from,
  );
  const minutes = sessionsLog.reduce(
    (sum: number, session: any) => sum + (Number(session.durationMin) || 0),
    0,
  );

  const revisions = (await db.revisions.toArray()).filter(
    (revision) => revision.userId === LOCAL_USER_ID,
  );
  const today = formatDateForDb(new Date());
  // Janela de 7 dias [hoje, hoje+6] — +7 cobria 8 dias (paridade servidor).
  const in7 = addLocalDays(today, 6);

  const revisionsCompleted = revisions.filter(
    (revision) =>
      revision.completed &&
      revision.completedAt &&
      Date.parse(revision.completedAt) >= from,
  ).length;
  const revisionsDueNext7 = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate >= today &&
      revision.scheduledDate <= in7,
  ).length;

  const touchedTopics = new Set(
    answeredAttempts.map((attempt: any) => attempt.topicId).filter(Boolean),
  ).size;
  const accuracy =
    answeredAttempts.length > 0
      ? Math.round((correct / answeredAttempts.length) * 100)
      : 0;

  const wins: string[] = [];
  const risks: string[] = [];
  if (answeredAttempts.length > 0) {
    wins.push(`${answeredAttempts.length} questões respondidas`);
  }
  if (revisionsCompleted > 0) {
    wins.push(`${revisionsCompleted} revisões concluídas`);
  }
  if (answeredAttempts.length === 0) {
    risks.push("Nenhuma questão respondida nos últimos 7 dias");
  }
  if (revisionsDueNext7 > 20) {
    risks.push(`${revisionsDueNext7} revisões vencem nos próximos 7 dias`);
  }

  return {
    from: new Date(from).toISOString(),
    to: new Date(nowMs).toISOString(),
    answered: answeredAttempts.length,
    correct,
    accuracy,
    sessions: sessionsLog.length,
    minutes,
    revisionsCompleted,
    revisionsDueNext7,
    touchedTopics,
    wins,
    risks,
  };
}

/** Usa a mesma transação Dexie que grava a tentativa e os contadores. */
async function syncLocalAttemptEffects(
  attempt: QuestionAttempt,
  attempts: QuestionAttempt[],
  material?: BankAnswer,
) {
  const prior = attempt.questionId
    ? await db.questionReviewState.get(attempt.questionId)
    : undefined;
  const errors =
    material && attempt.correct
      ? []
      : await db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray();
  const effects = attemptEffects(
    attempt,
    attempts.filter(localAttemptOwner),
    errors,
    prior?.userId === LOCAL_USER_ID ? prior : undefined,
    LOCAL_USER_ID,
    material,
  );
  if (effects.review) await db.questionReviewState.put(effects.review);
  if (effects.removeId) await db.questionErrors.delete(effects.removeId);
  if (effects.error) {
    if (!effects.error.id)
      effects.error.id = await incCounter("questionErrors");
    await db.questionErrors.put(effects.error);
  }
}

/** Grava uma tentativa no histórico local (ledger de respostas). */
export async function localRecordQuestionAttempt(input: {
  bankAnswer?: BankAnswer;
  browserLabel?: string;
  browserDiscipline?: string;
  topicId: number | null;
  attemptId?: string;
  answeredAt?: string;
  bankDisciplina?: string;
  bankAssunto?: string;
  bankFormato?: string;
  bankSessionId?: string;
  disciplineId?: number;
  questionId?: string;
  banca?: string;
  answered: boolean;
  correct: boolean;
  confidence?: "chute" | "acho" | "certeza" | null;
  confidencePhase?: "before_result" | "after_result" | null;
  seconds?: number;
  source?: "manual" | "browser" | "simulado" | "base";
  bankRef?: BankRef;
  statementSignature?: string;
  /** v6.9.11: `pretest` é linha de base, nunca acurácia/domínio. */
  context?: "practice" | "pretest" | "simulado" | "browser" | "base" | null;
  /** v6.9.11 (B3): por que a alternativa marcada está errada (≥15 chars). */
  errorExplanation?: string;
  statementSnippet?: string;
  correctAnswerLetter?: string;
  assisted?: boolean | null;
  tutorInterventions?: string[];
  studyMode?: "diagnostico" | "aprendizagem" | "revisao" | "simulado" | null;
  assistanceLevel?: "exemplo" | "lacunas" | "sozinho" | null;
  chosenAnswer?: string | null;
  variantAfterHelp?: boolean;
  /** v6.9.15 (B): experimento interno que decidiu o padrão desta tentativa. */
  experiment?: { key: string; variant: "A" | "B"; override: boolean } | null;
}): Promise<Record<string, unknown>> {
  return db.transaction(
    "rw",
    [
      db.users,
      db.topics,
      db.flashcards,
      db.counters,
      db.disciplines,
      db.questionErrors,
      db.questionReviewState,
    ],
    async () => {
      const { attemptId, answeredAt, bankAnswer, ...fields } = input;
      const user = await db.users.get(LOCAL_USER_ID);
      if (!user) throw new Error("Usuário local não encontrado.");
      const settings = (user.settings || {}) as Record<string, any>;
      const attempts: any[] = Array.isArray(settings.questionAttempts)
        ? settings.questionAttempts
        : [];

      if (
        (input.source === "base" ||
          input.source === "simulado" ||
          input.source === "browser") &&
        attemptId
      ) {
        const recorded = attempts.find(
          (attempt) => localAttemptOwner(attempt) && attempt.id === attemptId,
        );
        if (recorded)
          return input.source === "browser"
            ? { ...recorded, duplicate: true }
            : recorded;
      }
      const seenBefore = input.questionId
        ? attempts.some(
            (attempt) =>
              attempt.questionId === input.questionId &&
              attempt.topicId === input.topicId,
          )
        : false;

      const record = {
        ...fields,
        userId: LOCAL_USER_ID,
        // Assinatura normalizada (dedupe entre fontes): base traz a sua;
        // captura do Browser deriva do snippet (prefixo casa com a base).
        statementSignature:
          input.statementSignature ||
          (input.statementSnippet
            ? statementSignatureOf(input.statementSnippet)
            : undefined),
        confidence: input.confidence ?? null,
        confidencePhase: input.confidence
          ? (input.confidencePhase ?? "before_result")
          : null,
        fresh: input.context === "pretest" ? false : !seenBefore,
        id:
          (input.source === "base" ||
          input.source === "simulado" ||
          input.source === "browser"
            ? attemptId
            : undefined) ??
          `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt:
          (input.source === "base" || input.source === "simulado"
            ? answeredAt
            : undefined) ?? now(),
      };

      const nextSettings: Record<string, any> = {
        ...settings,
        questionAttempts: [...attempts, record].slice(-MAX_QUESTION_ATTEMPTS),
      };

      if (input.context === "pretest" && input.topicId !== null) {
        const baseline = { ...(nextSettings.pretestBaseline || {}) };
        const key = String(input.topicId);
        const previous = baseline[key] || {
          sample: 0,
          correct: 0,
          accuracy: 0,
        };
        const sample = previous.sample + (input.answered ? 1 : 0);
        const correct = previous.correct + (input.correct ? 1 : 0);
        baseline[key] = {
          sample,
          correct,
          accuracy: sample > 0 ? Math.round((correct / sample) * 100) : 0,
          updatedAt: now(),
        };
        nextSettings.pretestBaseline = baseline;
      } else if (input.topicId !== null) {
        // v6.9.11 (A2/4.9): domínio offline pela mesma regra do servidor.
        const recalls: Recall[] = [...attempts, record]
          .filter(
            (attempt) =>
              attempt.topicId === input.topicId &&
              attempt.context !== "pretest" &&
              attempt.correct === true,
          )
          .map((attempt) => ({
            // Dia local do aparelho (não recorte de UTC): 22:30 em São Paulo
            // pertence ao dia de hoje, não ao de amanhã.
            day: localDayFrom(attempt.createdAt ?? null),
            correct: true as const,
            fresh: Boolean(attempt.fresh),
          }))
          .filter(
            (
              recall,
            ): recall is { day: string; correct: true; fresh: boolean } =>
              Boolean(recall.day),
          )
          .map((recall) => ({ ...recall, day: recall.day as string }));
        const result = masteryFromRecalls(recalls);
        nextSettings.topicMastery = {
          ...(nextSettings.topicMastery || {}),
          [String(input.topicId)]: {
            recalls,
            level: result.level,
            reason: result.reason,
            updatedAt: now(),
          },
        };

        // v6.9.11 (B4/4.7): certeza + erro cria cartão corretivo no aparelho.
        if (
          shouldHypercorrect({
            confidence: input.confidence ?? null,
            correct: input.correct,
          })
        ) {
          const existing = await db.flashcards
            .where("userId")
            .equals(LOCAL_USER_ID)
            .filter(
              (card: any) => card.hypercorrectionFromAttemptId === record.id,
            )
            .count();
          if (existing === 0) {
            const topic = await db.topics.get(input.topicId);
            const id = await incCounter("flashcards");
            await db.flashcards.add({
              id,
              userId: LOCAL_USER_ID,
              disciplineId: input.disciplineId ?? topic?.disciplineId ?? 0,
              topicId: input.topicId,
              front: `Corrigir agora: ${input.statementSnippet || topic?.name || "questão"}`,
              back: [
                input.correctAnswerLetter
                  ? `Gabarito: ${input.correctAnswerLetter}`
                  : null,
                input.errorExplanation
                  ? `Sua explicação: ${input.errorExplanation}`
                  : null,
                "Você marcou com CERTEZA e errou: revise agora.",
              ]
                .filter(Boolean)
                .join("\n"),
              interval: 1,
              easeFactor: 2.5,
              repetitions: 0,
              nextReviewDate: addLocalDays(localDayISO(), 1),
              archived: false,
              hypercorrection: true,
              hypercorrectionFromAttemptId: record.id,
              sourceTopicId: input.topicId,
              createdAt: now(),
              updatedAt: now(),
            } as any);
          }
        }
      }

      if (input.source === "base" && attemptId && bankAnswer) {
        await syncLocalAttemptEffects(
          record,
          nextSettings.questionAttempts,
          bankAnswer,
        );
      }
      await db.users.update(LOCAL_USER_ID, { settings: nextSettings } as any);

      // Base própria: a tentativa é o incremento do balde `base` (mesmo
      // contrato do servidor; runner não chama setPerformance depois).
      if (
        (input.source === "base" ||
          (input.source === "browser" && attemptId)) &&
        input.answered &&
        input.context !== "pretest" &&
        input.topicId !== null
      ) {
        const topic = await db.topics.get(input.topicId);
        if (topic && topic.userId === LOCAL_USER_ID) {
          const applied = applyPerformanceDelta(
            topic.performance,
            input.source,
            input.correct ? 1 : 0,
            input.correct ? 0 : 1,
          );
          await localTopicSetPerformance({
            topicId: input.topicId,
            correctCount: applied.correctCount,
            errorCount: applied.errorCount,
            bySource: applied.bySource,
            browserAbsolute: applied.browserAbsolute,
          });
        }
      }
      return record;
    },
  );
}

/**
 * v6.9.7 (item 1.3, offline): anota a confiança na resposta do Browser mais recente
 * que ainda está sem confiança, quando o rótulo não casa com tópico nenhum.
 */
async function attachLocalConfidence(input: {
  questionId?: string;
  topicId?: number;
  correct: boolean;
  confidence?: "chute" | "acho" | "certeza" | null;
  seconds?: number;
}): Promise<{
  ok: boolean;
  reason?: string;
  attached?: boolean;
  attemptId?: string;
  topicId?: number;
  topicName?: string;
} | null> {
  if (!input.confidence) return null;
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const attempts: any[] = Array.isArray(settings.questionAttempts)
    ? [...settings.questionAttempts]
    : [];
  const nowMs = Date.parse(now());
  let index = -1;
  for (let i = attempts.length - 1; i >= 0; i--) {
    const attempt = attempts[i];
    if (!attempt || attempt.confidence || !localAttemptOwner(attempt)) continue;
    if (input.questionId && attempt.questionId !== input.questionId) continue;
    if (input.topicId && attempt.topicId !== input.topicId) continue;
    if (attempt.source !== "browser") continue;
    if (Boolean(attempt.correct) !== Boolean(input.correct)) continue;
    const createdMs = Date.parse(String(attempt.createdAt || ""));
    if (!Number.isFinite(createdMs)) continue;
    if (nowMs - createdMs > 30 * 60 * 1000) continue;
    index = i;
    break;
  }
  if (index < 0) return null;
  const target = attempts[index];
  attempts[index] = {
    ...target,
    confidence: input.confidence,
    confidencePhase: "after_result",
    seconds:
      typeof input.seconds === "number" &&
      !Number.isFinite(Number(target.seconds))
        ? input.seconds
        : target.seconds,
  };
  await db.users.update(LOCAL_USER_ID, {
    settings: { ...settings, questionAttempts: attempts },
  } as any);
  return {
    ok: true,
    attached: true,
    attemptId: String(target.id),
    topicId: target.topicId ?? undefined,
  };
}

/** Resposta vinda do Browser + grau de confiança (modo offline). */
export async function localRecordBrowserAnswer(input: {
  disciplina: string;
  assunto: string;
  correct: boolean;
  confidence?: "chute" | "acho" | "certeza" | null;
  seconds?: number;
  questionId?: string;
  banca?: string;
}): Promise<{
  ok: boolean;
  reason?: string;
  topicId?: number;
  topicName?: string;
}> {
  const disciplines = await localDisciplineList();
  const discipline = disciplines.find(
    (item) => normalizeString(item.name) === normalizeString(input.disciplina),
  );
  if (!discipline)
    return (
      (await attachLocalConfidence(input)) || {
        ok: false,
        reason: "discipline_not_found",
      }
    );

  const { topics } = await localTopicList({ disciplineId: discipline.id });
  const topic = topics.find(
    (item) => normalizeString(item.name) === normalizeString(input.assunto),
  );
  if (!topic)
    return (
      (await attachLocalConfidence(input)) || {
        ok: false,
        reason: "topic_not_found",
      }
    );

  const attached = await attachLocalConfidence({ ...input, topicId: topic.id });
  if (attached) return attached;
  await localRecordQuestionAttempt({
    topicId: topic.id,
    disciplineId: discipline.id,
    answered: true,
    correct: input.correct,
    confidence: input.confidence ?? null,
    confidencePhase: "after_result",
    seconds: input.seconds,
    questionId: input.questionId,
    banca: input.banca,
    source: "browser",
  });

  return { ok: true, topicId: topic.id, topicName: topic.name };
}

export async function localRevisionList(input?: {
  completed?: boolean;
  ignored?: boolean;
}): Promise<Revision[]> {
  let list = await db.revisions.where("userId").equals(LOCAL_USER_ID).toArray();
  if (input?.completed !== undefined)
    list = list.filter((r) => r.completed === input.completed);
  if (input?.ignored !== undefined)
    list = list.filter((r) => r.ignored === input.ignored);
  return list.sort((a, b) =>
    (a.scheduledDate || "").localeCompare(b.scheduledDate || ""),
  );
}

export async function localRevisionMarkCompleted(input: {
  id: number;
  completed: boolean;
}): Promise<{ success: boolean }> {
  const r = await db.revisions.get(input.id);
  if (r && r.userId === LOCAL_USER_ID) {
    await db.revisions.update(input.id, {
      completed: input.completed,
      completedAt: input.completed ? now() : null,
      updatedAt: now(),
    });
    // v6.9.11 (A2/4.1): concluir revisão é uma recuperação (nunca "questão nova").
    if (input.completed) {
      await addLocalMasteryRecall(r.topicId, localDayISO(), false);
    }
  }
  return { success: true };
}

/** Appenda uma recuperação ao selo de domínio local e recalcula o nível. */
async function addLocalMasteryRecall(
  topicId: number,
  day: string,
  fresh: boolean,
): Promise<void> {
  const user = await db.users.get(LOCAL_USER_ID);
  if (!user) return;
  const settings = (user.settings || {}) as Record<string, any>;
  const key = String(topicId);
  const mastery = { ...(settings.topicMastery || {}) };
  const previous = mastery[key]?.recalls || [];
  const recalls: Recall[] = [
    ...previous.filter(
      (recall: Recall) =>
        !(recall.day === day && Boolean(recall.fresh) === fresh),
    ),
    { day, correct: true, fresh },
  ];
  const result = masteryFromRecalls(recalls);
  mastery[key] = {
    recalls,
    level: result.level,
    reason: result.reason,
    updatedAt: now(),
  };
  await db.users.update(LOCAL_USER_ID, {
    settings: { ...settings, topicMastery: mastery },
  } as any);
}

/** Paridade offline do checkbox de lote (item 1.3). */
export async function localRevisionTopicBacklog(input: {
  topicId: number;
}): Promise<{ duePending: number; previous: number }> {
  const today = localDayISO();
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const due = revisions.filter(
    (revision) =>
      revision.topicId === input.topicId &&
      !revision.completed &&
      !revision.ignored &&
      String(revision.scheduledDate || "") <= today,
  );
  return { duePending: due.length, previous: Math.max(0, due.length - 1) };
}

/**
 * Paridade offline de `revision.completeTopicBacklog` (item 1.3): conclui só as
 * pendentes até hoje local daquele tópico. Futuras intactas, nada criado.
 */
export async function localRevisionCompleteTopicBacklog(input: {
  topicId: number;
  today?: string;
}): Promise<{ completed: number; revisionIds: number[] }> {
  const today = normalizeLocalDay(input.today) || localDayISO();
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const due = revisions.filter(
    (revision) =>
      revision.topicId === input.topicId &&
      !revision.completed &&
      !revision.ignored &&
      String(revision.scheduledDate || "") <= today,
  );
  const stamp = now();
  for (const revision of due) {
    await db.revisions.update(revision.id, {
      completed: true,
      completedAt: stamp,
      updatedAt: stamp,
    });
  }
  return {
    completed: due.length,
    revisionIds: due.map((revision) => revision.id),
  };
}

/**
 * Coalescer dívida antiga no aparelho (paridade do servidor): prévia,
 * backup local antes, UMA transação, desfazer por lote.
 */
export async function localCoalesceReviewDebtPreview(input?: {
  today?: string;
  minOverdueDays?: number;
}) {
  const today = normalizeLocalDay(input?.today) || localDayISO();
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return {
    ...planReviewCoalesce(revisions as any, today, {
      minOverdueDays: input?.minOverdueDays,
    }),
    today,
  };
}

async function localCoalesceBackup(label: string): Promise<void> {
  try {
    const json = await localImportExportBackup();
    if (typeof window !== "undefined") {
      window.localStorage.setItem(`soe_backup_${label}_${Date.now()}`, json);
    }
  } catch {
    // Backup local é rede de segurança; o Desfazer do lote é a reversão.
  }
}

export async function localCoalesceReviewDebt(input?: {
  today?: string;
  minOverdueDays?: number;
}): Promise<{
  batchId: string | null;
  coalesced: number;
  topics: number;
  duePendingAfter: number;
}> {
  const today = normalizeLocalDay(input?.today) || localDayISO();
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const plan = planReviewCoalesce(revisions as any, today, {
    minOverdueDays: input?.minOverdueDays,
  });
  if (plan.coalesceIds.length === 0) {
    return {
      batchId: null,
      coalesced: 0,
      topics: 0,
      duePendingAfter: plan.duePendingAfter,
    };
  }
  await localCoalesceBackup("coalesce-revisoes");
  const batchId = `coalesce-${today}-${Date.now().toString(36)}`;
  const applied = applyReviewCoalesce(revisions as any, plan, batchId, now());
  const ids = new Set(plan.coalesceIds);
  const changed = applied.revisions.filter((revision: any) =>
    ids.has(revision.id),
  );
  await db.transaction("rw", db.revisions, async () => {
    await db.revisions.bulkPut(changed as any);
  });
  return {
    batchId,
    coalesced: applied.changed,
    topics: plan.topicIds.length,
    duePendingAfter: plan.duePendingAfter,
  };
}

export async function localUndoCoalesceReviewDebt(input: {
  batchId: string;
}): Promise<{ restored: number }> {
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  if (
    !revisions.some(
      (revision: any) => revision.coalescedBatchId === input.batchId,
    )
  ) {
    return { restored: 0 };
  }
  await localCoalesceBackup("coalesce-revisoes-desfazer");
  const undone = undoReviewCoalesce(revisions as any, input.batchId, now());
  const changed = undone.revisions.filter(
    (revision: any, index: number) => revision !== (revisions as any)[index],
  );
  await db.transaction("rw", db.revisions, async () => {
    await db.revisions.bulkPut(changed as any);
  });
  return { restored: undone.restored };
}

export async function localRevisionMarkIgnored(input: {
  id: number;
  ignored: boolean;
}): Promise<{ success: boolean }> {
  const r = await db.revisions.get(input.id);
  if (r && r.userId === LOCAL_USER_ID) {
    await db.revisions.update(input.id, {
      ignored: input.ignored,
      updatedAt: now(),
    });
  }
  return { success: true };
}

export async function localCalendarGetActivities(input: {
  startDate: string;
  endDate: string;
  limit?: number;
  offset?: number;
}): Promise<{ activities: any[]; total: number; hasMore: boolean }> {
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();

  const topics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();

  const disciplines = await db.disciplines
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();

  // Filter by date range
  const filteredRevisions = revisions.filter(
    (r) =>
      r.scheduledDate >= input.startDate &&
      r.scheduledDate <= input.endDate &&
      !r.ignored,
  );

  const activities = filteredRevisions.map((r) => {
    const topic = topics.find((t) => t.id === r.topicId);
    const discipline = topic
      ? disciplines.find((d) => d.id === topic.disciplineId)
      : null;

    return {
      id: r.id,
      date: r.scheduledDate,
      topicName: topic?.name || "Assunto Removido",
      disciplineName: discipline?.name || "Desconhecida",
      disciplineColor: discipline?.color || "#3b82f6",
      topicId: topic?.id || 0,
      disciplineId: discipline?.id || 0,
      type: r.type,
      completed: r.completed,
      link: r.link,
      accuracy: topic?.performance?.accuracy,
      questionsResolved: topic?.performance?.questionsResolved || 0,
    };
  });

  // Sort same as backend: 1. Not completed first, 2. Revisions before Tests
  activities.sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.type !== b.type) return a.type === "revision" ? -1 : 1;
    return 0;
  });

  // Apply pagination - if limit is very high (10000), return all activities
  const total = activities.length;
  const limit = input.limit || 10000;
  const offset = input.offset || 0;

  // If limit is very high, return all activities without pagination
  if (limit >= 10000) {
    return {
      activities,
      total,
      hasMore: false,
    };
  }

  const paginatedActivities = activities.slice(offset, offset + limit);
  const hasMore = offset + limit < total;

  return {
    activities: paginatedActivities,
    total,
    hasMore,
  };
}

/**
 * Backup local: TODAS as coleções de `Database` (shared/databaseCollections)
 * saem e voltam. Antes mentorOpportunity/studentFact/mentorFinding/
 * questionAttempts/aiKeyStat ficavam fora do export e o import nem limpava
 * essas tabelas: trocar de aparelho perdia o motor de proatividade, os
 * fatos observados, o funil de descoberta, o histórico por questão e a
 * estatística de chaves (só fingerprint, nunca a chave).
 */
export async function localImportExportBackup(): Promise<string> {
  // 6.10.2 (QA, ressalva alta): backup de dados do aluno não carrega
  // credencial. Mesma regra do desktop, uma função só (`shared/backupSecrets`).
  const rawUsers = await db.users.where("id").equals(LOCAL_USER_ID).toArray();
  const users = rawUsers.map(user => {
    const safe = withoutSecrets(user);
    const attempts = safe.settings?.questionAttempts;
    if (Array.isArray(attempts)) {
      safe.settings = { ...safe.settings, questionAttempts: attempts.filter(localAttemptOwner) };
    }
    return safe;
  });
  const disciplines = await localDisciplineList();
  const topics = await db.topics.toArray();
  const revisions = await db.revisions.toArray();
  const mockExams = await db.mockExams.toArray();
  const notes = await db.notes.toArray();
  const questionErrors = await db.questionErrors.toArray();
  const flashcards = await db.flashcards.toArray();
  const browserSnapshots = await db.browserSnapshots.toArray();
  const subjectiveAnswers = await db.subjectiveAnswers.toArray();
  const essays = await db.essays.toArray();
  const conceptConfusions = await db.conceptConfusions.toArray();
  const rawExtras = (await db.extraCollections.toArray()).map(extra => {
    if (Array.isArray(extra.data))
      return { ...extra, data: extra.data.filter(row => !row || localAttemptOwner(row)) };
    return extra;
  });
  const extras: Record<string, any> = {};
  for (const ext of rawExtras) extras[ext.key] = ext.data;

  // Memória durável + motor de proatividade: tudo do storage (Dexie).
  const mentorThread = await db.mentorThread.toArray();
  const mentorMessage = await db.mentorMessage.toArray();
  const mentorFact = await db.mentorFact.toArray();
  const mentorAgenda = await db.mentorAgenda.toArray();
  const mentorTurn = await db.mentorTurn.toArray();
  const questionBookmarks = await db.questionBookmarks.toArray();
  const questionReviewState = await db.questionReviewState.toArray();
  const questionSets = await db.questionSets.toArray();
  const mentorOpportunity = await db.mentorOpportunity.toArray();
  const studentFact = await db.studentFact.toArray();
  const mentorFinding = await db.mentorFinding.toArray();
  const aiKeyStat = await db.aiKeyStat.toArray();

  // No celular as tentativas moram em settings.questionAttempts; no
  // servidor são coleção própria. O backup emite a coleção (união com um
  // eventual extra legado), dedupe por id/conteúdo.
  const attemptByKey = new Map<string, any>();
  const collectAttempts = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const attempt of list) {
      if (!attempt || typeof attempt !== "object" || !localAttemptOwner(attempt)) continue;
      const key = attempt.id
        ? `id:${attempt.id}`
        : `raw:${JSON.stringify(attempt)}`;
      if (!attemptByKey.has(key)) {
        attemptByKey.set(key, {
          ...attempt,
          userId: attempt.userId ?? LOCAL_USER_ID,
        });
      }
    }
  };
  for (const user of rawUsers) {
    collectAttempts((user.settings as Record<string, any>)?.questionAttempts);
  }
  collectAttempts(extras.questionAttempts);
  const questionAttempts = Array.from(attemptByKey.values());

  // Sessões legadas e cadernos moram em extraCollections no celular; no
  // backup são coleções/campos próprios de Database.
  const mentorSessions = Array.isArray(extras.mentorSessions)
    ? extras.mentorSessions
    : [];
  const cadernosBrowser =
    extras.cadernosBrowser && typeof extras.cadernosBrowser === "object"
      ? extras.cadernosBrowser
      : {};

  const collections: Record<string, any[]> = {
    users,
    disciplines,
    topics,
    revisions,
    mockExams,
    notes,
    questionErrors,
    flashcards,
    browserSnapshots,
    subjectiveAnswers,
    essays,
    conceptConfusions,
    mentorThread,
    mentorMessage,
    mentorFact,
    mentorAgenda,
    mentorTurn,
    mentorOpportunity,
    studentFact,
    mentorFinding,
    aiKeyStat,
    questionAttempts,
    questionBookmarks,
    questionReviewState,
    questionSets,
    mentorSessions,
    extraCollections: rawExtras,
  };

  // Contador exportado nunca abaixo de max(contador gravado, maior id,
  // quantidade): id esparso (ex. mentorMessage 500 com 2 linhas) não pode
  // voltar como 2 e colidir no próximo insert do outro aparelho.
  const storedCounters = await getCounters();
  const counters: Record<string, number> = { ...storedCounters };
  for (const [name, rows] of Object.entries(collections)) {
    // Um arquivo antigo pode conter mais de um aluno. Exporte apenas
    // as linhas deste perfil e mantenha coleções legadas sem userId.
    const own = rows.filter(row => row && localAttemptOwner(row));
    collections[name] = own;
    counters[name] = counterFloor(own, storedCounters[name]);
  }

  // Extras desconhecidos continuam saindo no topo (compat), mas nunca
  // sobrescrevem uma coleção conhecida nem os contadores.
  const unknownExtras: Record<string, any> = {};
  for (const [key, value] of Object.entries(extras)) {
    if (
      !DATABASE_ARRAY_COLLECTION_SET.has(key) &&
      key !== "cadernosBrowser" &&
      key !== "counters"
    ) {
      unknownExtras[key] = value;
    }
  }

  return JSON.stringify(
    {
      ...unknownExtras,
      ...collections,
      cadernosBrowser,
      counters,
    },
    null,
    2,
  );
}

/**
 * Prepara linhas para bulkPut sem perder nenhuma em silêncio: id ausente
 * ganha id novo acima do maior existente; id repetido com conteúdo
 * distinto é remapeado (a segunda linha não sobrescreve a primeira).
 * Tabelas `++id` (subjectiveAnswers/essays) aceitam linha sem id.
 */
function prepareRowsForBulkPut(
  rows: unknown,
  options: {
    autoId?: boolean;
    stringId?: (row: any, index: number) => string;
  } = {},
): any[] {
  if (!Array.isArray(rows)) return [];
  const list = rows.filter((row) => row && typeof row === "object");
  let nextNumericId = maxNumericId(list) + 1;
  const used = new Set<string>();
  return list.map((raw, index) => {
    const row = { ...raw };
    if (options.stringId) {
      if (row.id == null || row.id === "")
        row.id = options.stringId(row, index);
      let candidate = String(row.id);
      let suffix = 2;
      while (used.has(candidate)) {
        candidate = `${row.id}#import${suffix}`;
        suffix += 1;
      }
      row.id = candidate;
      used.add(candidate);
      return row;
    }
    if (row.id == null || row.id === "") {
      if (!options.autoId) row.id = nextNumericId++;
      return row;
    }
    const key = String(row.id);
    if (used.has(key) && typeof row.id === "number") {
      row.id = nextNumericId++;
      used.add(String(row.id));
      return row;
    }
    if (used.has(key)) {
      let candidate = `${key}#import2`;
      let suffix = 3;
      while (used.has(candidate)) {
        candidate = `${key}#import${suffix}`;
        suffix += 1;
      }
      row.id = candidate;
      used.add(candidate);
      return row;
    }
    used.add(key);
    return row;
  });
}

export async function localImportImportBackup(input: {
  json: string;
  forceOverwrite?: boolean;
}): Promise<{ success: boolean; report?: any }> {
  const incoming = JSON.parse(input.json);
  // Backup anterior à renomeação para "Browser": chaves antigas viram novas.
  migrateLegacyBrowserData(incoming);
  if (!incoming.disciplines && !incoming.topics)
    throw new Error("Invalid database format");

  // A chave que já está no aparelho sobrevive ao import (o arquivo nunca manda
  // credencial). Lido antes do clear, porque a transação limpa `users`.
  const localUsersBefore = await db.users.toArray();

  let data = incoming;
  if (!input.forceOverwrite) {
    try {
      const localCurrentJson = await localImportExportBackup();
      const localCurrent = JSON.parse(localCurrentJson);
      data = smartMergeDatabases(localCurrent, incoming, LOCAL_USER_ID);
    } catch (e) {
      console.warn("Smart merge fallback to incoming data:", e);
      data = incoming;
    }
  }

  // Coleção pode vir no topo ou dentro de extraCollections (export antigo
  // do celular): une os dois lugares, dedupe por id/conteúdo.
  const extraRows: Array<{ key: string; data: unknown }> = (
    Array.isArray(data.extraCollections) ? data.extraCollections : []
  ).filter(
    (extra: any) =>
      extra && typeof extra === "object" && typeof extra.key === "string",
  );
  const extraByKey = new Map(extraRows.map((extra) => [extra.key, extra.data]));
  const effectiveRows = (name: string): any[] => {
    const byKey = new Map<string, any>();
    for (const list of [data[name], extraByKey.get(name)]) {
      if (!Array.isArray(list)) continue;
      for (const row of list) {
        if (!row || typeof row !== "object") continue;
        // Dedupe só de cópia idêntica (topo × extra): id repetido com
        // conteúdo distinto é preservado e remapeado no bulkPut.
        const key = `raw:${JSON.stringify(row)}`;
        if (!byKey.has(key)) byKey.set(key, row);
      }
    }
    return Array.from(byKey.values());
  };

  // Não copie respostas de outros usuários para o primeiro perfil do arquivo.
  const importedUsers = Array.isArray(data.users) ? data.users : [];
  const attemptByKey = new Map<string, any>();
  const collectAttempts = (list: unknown, owner?: number) => {
    if (!Array.isArray(list)) return;
    for (const attempt of list) {
      if (!attempt || typeof attempt !== "object") continue;
      const userId = attempt.userId ?? owner;
      const key = JSON.stringify([userId, attempt.id ?? attempt]);
      if (!attemptByKey.has(key)) attemptByKey.set(key, { ...attempt, userId });
    }
  };
  collectAttempts(effectiveRows("questionAttempts"), importedUsers.length === 1 ? importedUsers[0].id : undefined);
  for (const user of importedUsers)
    collectAttempts(user?.settings?.questionAttempts, user.id);
  const questionAttempts = Array.from(attemptByKey.values());

  // Confusões: coleção do arquivo + settings.conceptConfusions (servidor).
  const confusionByPair = new Map<string, any>();
  const collectConfusions = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const key =
        row.conceptA && row.conceptB
          ? [normalizeString(row.conceptA), normalizeString(row.conceptB)]
              .sort()
              .join("::")
          : `raw:${JSON.stringify(row)}`;
      if (!confusionByPair.has(key)) confusionByPair.set(key, row);
    }
  };
  collectConfusions(effectiveRows("conceptConfusions"));
  for (const user of Array.isArray(data.users) ? data.users : []) {
    collectConfusions(user?.settings?.conceptConfusions);
  }
  const conceptConfusions = Array.from(confusionByPair.values());

  // Usuários restaurados carregam tentativas/confusões também em settings
  // (é onde o celular lê tentativas e o servidor lê confusões).
  const usersToRestore = keepLocalSecrets(
    Array.isArray(data.users) ? data.users : [],
    localUsersBefore,
  ).map((user: any, index: number) => {
    const own = questionAttempts.filter(a => a.userId === user.id);
    return {
      ...user,
      settings: {
        ...(user.settings ?? {}),
        questionAttempts: own,
        ...(index === 0 && conceptConfusions.length > 0 ? { conceptConfusions } : {}),
      },
    };
  });

  const mentorSessions = effectiveRows("mentorSessions");
  const cadernosBrowser =
    data.cadernosBrowser && typeof data.cadernosBrowser === "object"
      ? data.cadernosBrowser
      : extraByKey.get("cadernosBrowser");

  // Extras restaurados: os do arquivo + cadernos/sessões promovidos +
  // qualquer campo desconhecido do topo (volta no próximo export).
  const extrasToRestore = new Map<string, unknown>(
    extraRows.map((extra) => [extra.key, extra.data]),
  );
  if (cadernosBrowser) extrasToRestore.set("cadernosBrowser", cadernosBrowser);
  if (mentorSessions.length > 0) {
    extrasToRestore.set("mentorSessions", mentorSessions);
  }
  const owners = new Set(usersToRestore.map(u => u.id));
  const unassigned = questionAttempts.filter(a => !owners.has(a.userId));
  if (unassigned.length > 0) {
    // Sem usuário para pendurar settings: as tentativas ficam no extra e
    // o export as recolhe de lá.
    extrasToRestore.set("questionAttempts", unassigned);
  }
  for (const [key, value] of Object.entries(data)) {
    if (
      !DATABASE_ARRAY_COLLECTION_SET.has(key) &&
      key !== "cadernosBrowser" &&
      key !== "counters" &&
      key !== "_mergeReport" &&
      value !== undefined &&
      !extrasToRestore.has(key)
    ) {
      extrasToRestore.set(key, value);
    }
  }

  // Favorito/revisão: chave natural é o qid — duplicata resolve pela
  // linha mais recente ANTES do bulkPut, sem sufixo de importação.
  const dedupeByQid = (rows: any[], stamp: string): any[] => {
    const byQid = new Map<string, any>();
    for (const row of rows) {
      const qid = String(row.id ?? row.questionId ?? "");
      if (!qid) continue;
      const prev = byQid.get(qid);
      if (!prev || String(row[stamp] ?? "") >= String(prev[stamp] ?? "")) {
        byQid.set(qid, { ...row, id: qid, questionId: row.questionId ?? qid });
      }
    }
    return Array.from(byQid.values());
  };

  const tableRows: Array<[any, any[]]> = [
    [db.users, prepareRowsForBulkPut(usersToRestore)],
    [db.disciplines, prepareRowsForBulkPut(effectiveRows("disciplines"))],
    [db.topics, prepareRowsForBulkPut(effectiveRows("topics"))],
    [db.revisions, prepareRowsForBulkPut(effectiveRows("revisions"))],
    [db.mockExams, prepareRowsForBulkPut(effectiveRows("mockExams"))],
    [db.notes, prepareRowsForBulkPut(effectiveRows("notes"))],
    [db.questionErrors, prepareRowsForBulkPut(effectiveRows("questionErrors"))],
    [db.flashcards, prepareRowsForBulkPut(effectiveRows("flashcards"))],
    [
      db.browserSnapshots,
      prepareRowsForBulkPut(effectiveRows("browserSnapshots")),
    ],
    [
      db.subjectiveAnswers,
      prepareRowsForBulkPut(effectiveRows("subjectiveAnswers"), {
        autoId: true,
      }),
    ],
    [db.conceptConfusions, prepareRowsForBulkPut(conceptConfusions)],
    [
      db.essays,
      prepareRowsForBulkPut(effectiveRows("essays"), { autoId: true }),
    ],
    [db.mentorThread, prepareRowsForBulkPut(effectiveRows("mentorThread"))],
    [db.mentorMessage, prepareRowsForBulkPut(effectiveRows("mentorMessage"))],
    [db.mentorFact, prepareRowsForBulkPut(effectiveRows("mentorFact"))],
    [db.mentorAgenda, prepareRowsForBulkPut(effectiveRows("mentorAgenda"))],
    [db.mentorTurn, prepareRowsForBulkPut(effectiveRows("mentorTurn"))],
    [
      db.mentorOpportunity,
      prepareRowsForBulkPut(effectiveRows("mentorOpportunity")),
    ],
    [db.studentFact, prepareRowsForBulkPut(effectiveRows("studentFact"))],
    [db.mentorFinding, prepareRowsForBulkPut(effectiveRows("mentorFinding"))],
    [
      db.aiKeyStat,
      prepareRowsForBulkPut(effectiveRows("aiKeyStat"), {
        stringId: (row, index) =>
          row.fingerprint
            ? `${row.fingerprint}|${row.provider ?? ""}|${row.model ?? ""}`
            : `imported-${index + 1}`,
      }),
    ],
    [
      db.questionBookmarks,
      dedupeByQid(effectiveRows("questionBookmarks"), "createdAt"),
    ],
    [
      db.questionReviewState,
      dedupeByQid(effectiveRows("questionReviewState"), "updatedAt"),
    ],
    [db.questionSets, prepareRowsForBulkPut(effectiveRows("questionSets"))],
  ];

  // Contadores restaurados com piso max(contador, maior id, quantidade)
  // para TODAS as coleções, não só as da memória do Mentor.
  const incomingCounters =
    data.counters && typeof data.counters === "object" ? data.counters : {};
  const counterRows = new Map<string, number>();
  for (const [key, value] of Object.entries(incomingCounters)) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) counterRows.set(key, numeric);
  }
  // Linhas já preparadas (ids remapeados/sintetizados) são a base do
  // piso: contador tem que cobrir também o id novo criado no import.
  const preparedNames = [
    "users",
    "disciplines",
    "topics",
    "revisions",
    "mockExams",
    "notes",
    "questionErrors",
    "flashcards",
    "browserSnapshots",
    "subjectiveAnswers",
    "conceptConfusions",
    "essays",
    "mentorThread",
    "mentorMessage",
    "mentorFact",
    "mentorAgenda",
    "mentorTurn",
    "mentorOpportunity",
    "studentFact",
    "mentorFinding",
    "aiKeyStat",
    "questionBookmarks",
    "questionReviewState",
    "questionSets",
  ];
  const rowsByCollection: Record<string, any[]> = {
    questionAttempts,
    mentorSessions,
    extraCollections: Array.from(extrasToRestore.entries()).map(
      ([key, value]) => ({ key, data: value }),
    ),
  };
  tableRows.forEach(([, rows], index) => {
    rowsByCollection[preparedNames[index]] = rows;
  });
  for (const [name, rows] of Object.entries(rowsByCollection)) {
    counterRows.set(name, counterFloor(rows, counterRows.get(name)));
  }

  const tables = [
    ...tableRows.map(([table]) => table),
    db.extraCollections,
    db.counters,
  ];
  await db.transaction("rw", tables, async () => {
    // Limpa e regrava em lote (bulkPut por tabela, não put por linha:
    // banco real tem dezenas de milhares de linhas).
    for (const table of tables) await table.clear();
    for (const [table, rows] of tableRows) {
      if (rows.length > 0) await table.bulkPut(rows);
    }
    const extraBulk = Array.from(extrasToRestore.entries()).map(
      ([key, value]) => ({ key, data: value }),
    );
    if (extraBulk.length > 0) await db.extraCollections.bulkPut(extraBulk);
    const counterBulk = Array.from(counterRows.entries()).map(
      ([key, value]) => ({ key, value }),
    );
    if (counterBulk.length > 0) await db.counters.bulkPut(counterBulk);
  });

  // Backup do usuário no Preferences para persistência entre updates
  if (Capacitor.isNativePlatform()) {
    try {
      const u = await db.users.get(LOCAL_USER_ID);
      if (u) {
        await Preferences.set({
          key: "soe_user_backup",
          value: JSON.stringify(u),
        });
      }
    } catch (e) {}
  }

  return { success: true };
}

export async function localCalendarGetData(input: {
  startDate: string;
  endDate: string;
}): Promise<{
  revisions: Revision[];
  topics: Topic[];
  disciplines: Discipline[];
}> {
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .filter(
      (r) =>
        !r.ignored &&
        r.scheduledDate >= input.startDate &&
        r.scheduledDate <= input.endDate,
    )
    .toArray();
  const topics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const disciplines = await db.disciplines
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return { revisions, topics, disciplines };
}

export async function localCalendarSaveLink(input: {
  revisionId: number;
  link: string;
}) {
  const revision = await db.revisions.get(input.revisionId);
  if (revision) {
    await db.revisions.update(input.revisionId, { link: input.link });
  }
  return { success: true };
}

export async function localRevisionScreen(options: {
  topicId?: number;
  revisionIds?: number[];
  pages: RevisionPages;
}) {
  const [revisions, { topics }, disciplines, user] = await Promise.all([
    localRevisionList(),
    localTopicList(),
    localDisciplineList(),
    ensureLocalUser(),
  ]);
  return buildRevisionScreen(
    revisions,
    topics,
    disciplines,
    user.settings ?? {},
    options,
  );
}

export async function localHistory(input?: HistoryFilters) {
  const [revisions, { topics }, disciplines] = await Promise.all([
    localRevisionList(),
    localTopicList(),
    localDisciplineList(),
  ]);
  return buildStudyHistory(revisions, topics, disciplines, input);
}

export async function localExportSchedule(input?: HistoryFilters) {
  const [revisions, { topics }, disciplines] = await Promise.all([
    localRevisionList(),
    localTopicList(),
    localDisciplineList(),
  ]);
  return buildScheduleExport(revisions, topics, disciplines, input);
}

export async function localTodayStudyMinutes() {
  const user = await ensureLocalUser();
  return {
    minutes: studyMinutesOn(
      user.settings?.studySessionLog as Parameters<typeof studyMinutesOn>[0],
    ),
  };
}

export async function localDashboardGetStats(): Promise<
  Record<string, unknown>
> {
  const u = await ensureLocalUser();
  const disciplines = await localDisciplineList();
  const topics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const today = formatDateForDb(new Date());
  // Pendente = vencida ou de hoje (definição única, igual ao servidor).
  const pendingRevisions = countDuePendingRevisions(revisions, today);
  const completedRevisions = revisions.filter((r) => r.completed).length;
  const disciplineStats = disciplines.map((d) => {
    const discTopics = topics
      .filter((t) => t.disciplineId === d.id)
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    const totalResolved = discTopics.reduce(
      (s, t) => s + (t.performance?.questionsResolved ?? 0),
      0,
    );
    const totalCorrect = discTopics.reduce(
      (s, t) => s + (t.performance?.correctCount ?? 0),
      0,
    );
    const totalError = discTopics.reduce(
      (s, t) => s + (t.performance?.errorCount ?? 0),
      0,
    );
    const agg =
      totalResolved > 0
        ? {
            questionsResolved: totalResolved,
            accuracy: Math.round((totalCorrect / totalResolved) * 100),
            correctCount: totalCorrect,
            errorCount: totalError,
          }
        : (d as any).performance;
    const studyTime = discTopics.reduce(
      (s, t) => s + (t.studyTimeSeconds ?? 0),
      0,
    );
    return {
      disciplineId: d.id,
      name: d.name,
      color: d.color,
      // Peso real: a fila de revisões do dashboard ordena por ele, igual
      // à tela de Revisões; sem este campo caía sempre no fator 1.
      weight: d.weight,
      topicCount: discTopics.length,
      performance: agg,
      studyTimeSeconds: studyTime,
      topics: discTopics.map((t) => {
        const topicRevs = revisions.filter((r) => r.topicId === t.id);
        return {
          id: t.id,
          name: t.name,
          studyDate: t.studyDate,
          studyTimeSeconds: t.studyTimeSeconds ?? 0,
          completedRevisions: topicRevs.filter((r) => r.completed).length,
          performance: t.performance,
        };
      }),
    };
  });
  // 6.10.0: os mesmos sinais que o servidor entrega ao extrator de memória.
  // Sem isso o celular nunca via "erra sempre este tópico" nem "dias parado".
  const mentorErrors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const mentorSignals = buildMentorSignals(
    {
      errors: mentorErrors.map((error) => ({
        topicId: error.topicId ?? null,
        disciplineId: error.disciplineId ?? null,
        createdAt: error.createdAt ?? null,
      })),
      topics: topics.map((topic) => ({
        id: topic.id,
        name: topic.name,
        disciplineId: topic.disciplineId ?? null,
      })),
      disciplines: disciplineStats.map((row) => ({
        id: row.disciplineId,
        name: row.name,
        accuracy: row.performance?.accuracy ?? 0,
        questionsResolved: row.performance?.questionsResolved ?? 0,
        studyMinutes: Math.round((row.studyTimeSeconds ?? 0) / 60),
      })),
      studyDays: collectStudyActivity({
        settings: u.settings as any,
        revisions,
        errors: mentorErrors,
        topics,
      }),
      exams: (u.settings as any)?.exams,
    },
    Date.now(),
    {
      // Rótulos de timing do aluno voltam para a ordenação (nunca suprimem).
      timingHistory: (() => {
        try {
          const raw =
            typeof localStorage !== "undefined"
              ? localStorage.getItem("soe_mentor_timing_labels_v1")
              : null;
          const parsed = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })(),
    },
  );

  return {
    totalTopics: topics.length,
    totalDisciplines: disciplines.length,
    pendingRevisions,
    completedRevisions,
    settings: {
      ...u.settings,
      // Sequência derivada da atividade real na leitura (paridade servidor).
      studyStreak: (() => {
        const derived = deriveStudyStreakFromData({
          settings: u.settings as any,
          revisions,
          errors: mentorErrors,
          topics,
        });
        return {
          current: derived.current,
          best: derived.best,
          lastStudyDate: derived.lastStudyDate,
          totalActiveDays: derived.totalActiveDays,
          activeDaysLast7: derived.activeDaysLast7,
          weeklyGoalDays: derived.weeklyGoalDays,
          weeklyGoalMet: derived.weeklyGoalMet,
          weeklyGoalRemaining: derived.weeklyGoalRemaining,
          state: derived.state,
          displayStreak: derived.displayStreak,
          repairedCurrent: derived.repairedCurrent,
          repairsUsed: derived.repairsUsed,
          canRepairToday: derived.canRepairToday,
          message: derived.message,
        };
      })(),
    },
    disciplineStats,
    bankOutsideTopics: bankOutsideTopics(settingsList<QuestionAttempt>(u, "questionAttempts").filter(localAttemptOwner)),
    // Extras do 6.10.0 (usados pela extração de fatos e pelo link local).
    signals: mentorSignals,
    recentErrors: mentorSignals.recentErrors,
    daysWithoutStudy: mentorSignals.daysWithoutStudy,
    minutesByDiscipline: mentorSignals.minutesByDiscipline,
    daysToExam: mentorSignals.daysToExam,
  };
}

export async function localGenerateAdaptiveQuestion(input: {
  disciplineId: number;
  topicId?: number;
  difficulty?: "easy" | "medium" | "hard";
  sessionHistory?: {
    questionId: string;
    correct: boolean;
    errorOrigin?: string;
  }[];
  apiKey: string;
  provider: AiProvider;
  excludeQuestionIds?: string[];
  excludeStatements?: string[];
  format?: "multiple" | "cebraspe";
}): Promise<any> {
  const [disciplines, topics, errorsPage] = await Promise.all([
    localDisciplineList(),
    localTopicList(),
    localGetQuestionErrors({
      disciplineId: input.disciplineId,
      allForAnalysis: true,
    }),
  ]);
  const topicList = topics.topics;
  const discipline = disciplines.find((item) => item.id === input.disciplineId);
  const topic = topicList.find((item) => item.id === input.topicId);
  const alreadyUsed = [
    ...(input.sessionHistory || []).map((item) => item.questionId),
    ...(input.excludeQuestionIds || []),
  ];
  const excludedStatements = new Set(
    (input.excludeStatements || []).map((statement) =>
      normalizeString(statement).slice(0, 120),
    ),
  );
  const availableFromBank =
    input.format === "multiple"
      ? errorsPage.items.filter(
          (item: any) =>
            item.correctAnswer &&
            item.statement &&
            Array.isArray(item.alternatives) &&
            item.alternatives.length >= 4 &&
            !alreadyUsed.includes(String(item.id)) &&
            !excludedStatements.has(
              normalizeString(item.statement).slice(0, 120),
            ),
        )
      : [];

  if (availableFromBank.length > 0) {
    const pick =
      availableFromBank[
        Math.floor(Math.random() * Math.min(availableFromBank.length, 5))
      ];
    return {
      source: "bank" as const,
      questionId: String(pick.id),
      statement: pick.statement,
      alternatives: pick.alternatives,
      correctAnswer: pick.correctAnswer ?? "",
      banca: pick.banca ?? "",
      year: pick.year,
      topicName: topic?.name ?? "",
      disciplineName: discipline?.name ?? "",
      hint: null,
    };
  }

  const diffLabel =
    input.difficulty === "easy"
      ? "básica (conceito direto)"
      : input.difficulty === "hard"
        ? "difícil (pegadinha ou exceção legal)"
        : "intermediária (aplicação prática)";
  const exclusion =
    input.excludeStatements && input.excludeStatements.length > 0
      ? `NÃO REPITA: ${input.excludeStatements
          .slice(0, 20)
          .map((statement) => `"${String(statement).slice(0, 100)}"`)
          .join("; ")}`
      : "";
  const base = `Você é professor de concursos públicos. Crie UMA questão inédita de dificuldade ${diffLabel}.

Disciplina: ${discipline?.name ?? "Direito"}
Tópico: ${topic?.name ?? "geral"}
DIVERSIDADE: varie comando, contexto, tipo de raciocínio e dificuldade. Não use sempre o mesmo cenário.
PESQUISA OPCIONAL: se houver ferramenta de pesquisa web, consulte apenas fontes públicas. Nunca acesse, cite ou copie tecconcursos.com.br.
${exclusion}`;

  const prompt =
    input.format === "cebraspe"
      ? `${base}

Crie UM item assertivo no estilo CEBRASPE, com comando "Julgue o item a seguir".
Retorne EXATAMENTE JSON:
{"statement":"item completo","alternatives":[{"letter":"C","text":"Certo"},{"letter":"E","text":"Errado"}],"correctAnswer":"C ou E","banca":"CEBRASPE","hint":"explicação objetiva"}`
      : `${base}

Retorne EXATAMENTE JSON:
{"statement":"enunciado","alternatives":[{"letter":"A","text":"..."},{"letter":"B","text":"..."},{"letter":"C","text":"..."},{"letter":"D","text":"..."},{"letter":"E","text":"..."}],"correctAnswer":"A/B/C/D/E","banca":"CEBRASPE","hint":"dica curta"}`;

  const raw = await callAiProvider(input.provider, input.apiKey, prompt, 8000);
  const parsed: any = extractJSON(raw);
  if (!parsed?.statement || !Array.isArray(parsed?.alternatives)) {
    throw new Error("A IA retornou uma questão inválida.");
  }
  return {
    source: "ai" as const,
    questionId: `ai_${Date.now()}`,
    statement: parsed.statement,
    alternatives: parsed.alternatives,
    correctAnswer: parsed.correctAnswer,
    banca: parsed.banca ?? "IA",
    year: new Date().getFullYear(),
    topicName: topic?.name ?? "",
    disciplineName: discipline?.name ?? "",
    hint: parsed.hint ?? null,
  };
}

export async function localTestAiKey(input: {
  apiKey: string;
  provider: "gemini" | "openai" | "claude";
}): Promise<{
  success: boolean;
  details: {
    /** Fingerprint (hash). Nunca a chave nem pedaço dela. */
    keyFingerprint: string;
    status: "ok" | "error";
    models: string[];
    error?: string;
  }[];
}> {
  const keys = String(input.apiKey || "")
    .split(/[\s,;]+/)
    .map((key) => key.trim())
    .filter(Boolean);
  const details: any[] = [];
  let success = false;
  for (const key of keys) {
    try {
      await callAiProvider(input.provider, key, "health check", 8);
      details.push({
        // 6.10.2: só fingerprint (hash). Nada de pedaço de chave na tela.
        keyFingerprint: aiKeyFingerprint(key),
        status: "ok",
        models: ["gemini"],
      });
      success = true;
    } catch (error: any) {
      details.push({
        keyFingerprint: aiKeyFingerprint(key),
        status: "error",
        models: [],
        error: sanitizeAiError(error?.message || String(error)),
      });
    }
  }
  return { success, details };
}

export async function localReviewSimulado(input: {
  questions: Array<{
    number: number;
    disciplineName?: string;
    topicName?: string;
    statement: string;
    correctAnswer?: string;
  }>;
  apiKey: string;
  provider: AiProvider;
}): Promise<any> {
  const prompt = `Você é a chave coordenadora de um simulado. Analise a prova e encontre questões quase idênticas, repetição excessiva de tópico e questões genéricas.

${input.questions
  .map(
    (question) =>
      `[${question.number}] ${question.disciplineName || ""} · ${question.topicName || "geral"}: ${question.statement.slice(0, 700)}`,
  )
  .join("\n\n")}

Retorne EXATAMENTE JSON:
{"duplicateIndices":[números a substituir],"quality":0,"verdict":"frase curta","recommendations":["até 3"]}`;
  const raw = await callAiProvider(input.provider, input.apiKey, prompt, 8000);
  const parsed: any = extractJSON(raw);
  return {
    duplicateIndices: Array.isArray(parsed?.duplicateIndices)
      ? parsed.duplicateIndices
          .map((value: any) => Number(value))
          .filter(
            (value: number) =>
              Number.isInteger(value) &&
              value >= 1 &&
              value <= input.questions.length,
          )
      : [],
    quality: Math.max(0, Math.min(100, Number(parsed?.quality) || 0)),
    verdict: String(parsed?.verdict || ""),
    recommendations: Array.isArray(parsed?.recommendations)
      ? parsed.recommendations.slice(0, 3).map(String)
      : [],
  };
}

export async function localStudyOverview(input?: { minutes?: number }) {
  const [disciplines, topicsResult, revisions, user] = await Promise.all([
    localDisciplineList(),
    localTopicList(),
    db.revisions.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.users.get(LOCAL_USER_ID),
  ]);
  const topics = topicsResult.topics;
  const settings = (user?.settings || {}) as Record<string, any>;
  const today = localDayISO();
  const dailyMinutes =
    Number(settings.dailyGoalMinutes) || input?.minutes || 240;

  const accuracyOf = (topic: any) => {
    const perf = topic.performance;
    const resolved = Number(perf?.questionsResolved) || 0;
    const correct = Number(perf?.correctCount) || 0;
    return resolved > 0 ? Math.round((correct / resolved) * 100) : 0;
  };
  const resolvedOf = (topic: any) =>
    Number(topic.performance?.questionsResolved) || 0;

  const disciplineRows = disciplines.map((discipline) => {
    const own = topics.filter((topic) => topic.disciplineId === discipline.id);
    const studied = own.filter((topic) => resolvedOf(topic) > 0);
    const mastered = own.filter(
      (topic) => resolvedOf(topic) >= 5 && accuracyOf(topic) >= 80,
    );
    const totalResolved = own.reduce(
      (sum, topic) => sum + resolvedOf(topic),
      0,
    );
    const totalCorrect = own.reduce(
      (sum, topic) => sum + (Number(topic.performance?.correctCount) || 0),
      0,
    );
    const coverage = own.length
      ? Math.round((studied.length / own.length) * 100)
      : 0;
    const weight = Number(discipline.weight) || 1;
    return {
      name: discipline.name,
      color: discipline.color,
      disciplineId: discipline.id,
      rows: own.length,
      mapped: own.length,
      studied: studied.length,
      mastered: mastered.length,
      weight,
      coverage,
      weightedCoverage: coverage,
      avgReadiness: totalResolved
        ? Math.round((totalCorrect / totalResolved) * 100)
        : 0,
      priority: weight * (100 - coverage),
    };
  });

  const totalRows = disciplineRows.reduce((sum, row) => sum + row.rows, 0);
  const studiedRows = disciplineRows.reduce((sum, row) => sum + row.studied, 0);
  const masteredRows = disciplineRows.reduce(
    (sum, row) => sum + row.mastered,
    0,
  );
  const weightSum =
    disciplineRows.reduce((sum, row) => sum + row.weight, 0) || 1;
  const weightedCoverage = Math.round(
    disciplineRows.reduce((sum, row) => sum + row.weight * row.coverage, 0) /
      weightSum,
  );

  const masteryTopics = topics.map((topic) => {
    const discipline = disciplines.find(
      (item) => item.id === topic.disciplineId,
    );
    const resolved = resolvedOf(topic);
    const accuracy = accuracyOf(topic);
    const readiness = Math.min(
      100,
      Math.round(accuracy * 0.7 + Math.min(100, (resolved / 20) * 100) * 0.3),
    );
    return {
      topicId: topic.id,
      topicName: topic.name,
      disciplineId: topic.disciplineId,
      disciplineName: discipline?.name || "Disciplina",
      color: discipline?.color || "#0066CC",
      resolved,
      correct: Number(topic.performance?.correctCount) || 0,
      errors: Number(topic.performance?.errorCount) || 0,
      accuracy,
      smoothedAccuracy: accuracy,
      confidence: Math.min(100, resolved * 5),
      retention: accuracy,
      revisionCompletion: 0,
      recallAvg: null,
      mastery: readiness,
      readiness,
      status:
        resolved === 0
          ? "not_started"
          : readiness >= 75
            ? "strong"
            : readiness >= 45
              ? "developing"
              : "weak",
      lastStudyAt: topic.studyDate || null,
      daysSinceStudy: topic.studyDate
        ? Math.max(
            0,
            Math.round((Date.now() - Date.parse(topic.studyDate)) / 86_400_000),
          )
        : 0,
      topicsEditalWeight: 0,
    };
  });

  const topWeak = masteryTopics
    .filter((topic) => topic.resolved > 0)
    .sort((a, b) => a.readiness - b.readiness)
    .slice(0, 8);

  // v6.9.8 (item 1.1): a MESMA regra do servidor (shared/planRules) — tópico
  // com revisão concluída hoje não volta para o plano do dia.
  const completedToday = topicsCompletedOnLocalDay(revisions as any, today);
  const pendingDueAll = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate <= today,
  );
  const dueDoneToday =
    pendingDueAll.length === 0 &&
    revisions.some(
      (revision) =>
        revision.completed &&
        !revision.ignored &&
        String(revision.scheduledDate || "") <= today &&
        isSameLocalDay(revision.completedAt, today),
    );
  const overdue = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate < today &&
      !completedToday.has(revision.topicId),
  );
  const dueToday = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate === today &&
      !completedToday.has(revision.topicId),
  );

  const blocks: Array<Record<string, unknown>> = [];
  for (const revision of [...dueToday, ...overdue].slice(0, 3)) {
    const topic = topics.find((item) => item.id === revision.topicId);
    if (!topic) continue;
    const discipline = disciplines.find(
      (item) => item.id === topic.disciplineId,
    );
    const overdueDays = overdueDaysFor(revision.scheduledDate, today);
    blocks.push({
      id: `block-${revision.id}`,
      kind: "revision",
      lens: "revisao",
      title: topic.name,
      subtitle: discipline?.name || "Revisão",
      reason: overdueReason(overdueDays),
      minutes: 25,
      topicId: topic.id,
      topicName: topic.name,
      disciplineId: topic.disciplineId,
      disciplineName: discipline?.name || "Disciplina",
      color: discipline?.color || "#0066CC",
      score: overdueDays > 0 ? planRevisionScore(overdueDays) : 800,
      route: "/revisions",
    });
  }

  // v6.9.8 (item 1.1): dia de revisão em dia avisa e aponta a próxima ação
  // (conteúdo novo/ponto fraco) em vez de repetir o tema do dia.
  if (dueDoneToday) {
    blocks.push({
      id: "plan-due-done",
      kind: "study",
      lens: "revisao",
      title: "Revisões do dia em dia",
      subtitle: "Backlog do dia concluído",
      reason:
        "Você já concluiu o que estava vencido hoje — agora é conteúdo novo.",
      minutes: 5,
      topicId: null,
      topicName: "Revisões do dia em dia",
      disciplineId: null,
      disciplineName: "Plano",
      color: "#0066CC",
      score: 900,
      route: "/plan",
    });
    const nextWeak = [...masteryTopics]
      .filter((topic) => !completedToday.has(topic.topicId))
      .sort((a, b) => a.readiness - b.readiness)[0];
    if (nextWeak) {
      blocks.push({
        id: `weak-${nextWeak.topicId}`,
        kind: "study",
        lens: "edital",
        title: nextWeak.topicName,
        subtitle: nextWeak.disciplineName,
        reason: `Ponto fraco: ${nextWeak.readiness}% de prontidão`,
        minutes: 25,
        topicId: nextWeak.topicId,
        topicName: nextWeak.topicName,
        disciplineId: nextWeak.disciplineId,
        disciplineName: nextWeak.disciplineName,
        color: nextWeak.color,
        score: 700,
        route: "/question-session",
      });
    }
  }

  // v6.9.11 (C1/4.3): contraste entre tópicos confundíveis já estudados.
  const studiedTopics = masteryTopics
    .filter((topic) => topic.resolved > 0)
    .map((topic) => ({
      id: topic.topicId,
      name: topic.topicName,
      disciplineId: topic.disciplineId,
    }));
  const usedContrast = new Set<number>();
  for (const pair of buildContrastPairs(studiedTopics)) {
    if (usedContrast.has(pair.a) || usedContrast.has(pair.b)) continue;
    const first = masteryTopics.find((topic) => topic.topicId === pair.a);
    const second = masteryTopics.find((topic) => topic.topicId === pair.b);
    if (!first || !second) continue;
    blocks.push({
      id: `contrast-${pair.a}-${pair.b}`,
      kind: "contraste",
      lens: "edital",
      title: `${first.topicName} × ${second.topicName}`,
      subtitle: first.disciplineName,
      reason: `Confundíveis (${Math.round(pair.score * 100)}% de sobreposição): treine a discriminação`,
      minutes: 20,
      topicId: first.topicId,
      topicName: first.topicName,
      disciplineId: first.disciplineId,
      disciplineName: first.disciplineName,
      color: first.color,
      contrastTopicIds: [pair.a, pair.b],
      score: 300 + Math.round(pair.score * 100),
      route: "/question-session",
      gainPerMinute: expectedGainPerMinute({
        weight: Number(
          disciplineRows.find((row) => row.disciplineId === first.disciplineId)
            ?.weight ?? 1,
        ),
        proficiency: Math.round((first.readiness + second.readiness) / 2),
        daysSinceStudy: Math.min(first.daysSinceStudy, second.daysSinceStudy),
        accuracyTrend: 0,
        bancaShare: 0.5,
        minutes: 20,
      }),
    });
    usedContrast.add(pair.a);
    usedContrast.add(pair.b);
  }

  const advice: string[] = [];

  // v6.9.11 (C2/4.13): conteúdo novo difícil não entra depois das 21h30.
  const hourOfDay = new Date().getHours() + new Date().getMinutes() / 60;
  if (hourOfDay >= 21.5) {
    const weightByDiscipline = new Map<number, number>(
      disciplineRows
        .filter((row) => row.disciplineId != null)
        .map((row) => [row.disciplineId as number, row.weight]),
    );
    const removed: Array<Record<string, unknown>> = [];
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const block = blocks[index];
      if (block.kind !== "study" || block.topicId == null) continue;
      const weight = weightByDiscipline.get(Number(block.disciplineId)) ?? 0;
      const level = Number(
        settings.topicMastery?.[String(block.topicId)]?.level ?? 0,
      );
      if (level === 0 && weight >= 4) {
        blocks.splice(index, 1);
        removed.push(block);
      }
    }
    if (removed.length > 0) {
      advice.push(
        `Conteúdo novo difícil (${removed
          .map((block) => String(block.topicName))
          .slice(0, 2)
          .join(", ")}) não entra depois das 21h30: consolidação pede sono.`,
      );
      blocks.unshift({
        id: "sleep-recall",
        kind: "revisao_rapida",
        lens: "revisao",
        title: "Recall antes de dormir",
        subtitle: "10 minutos",
        reason:
          "Recuperação curta do que já foi estudado — sem conteúdo novo difícil à noite.",
        minutes: 10,
        topicId: null,
        topicName: "Recall antes de dormir",
        disciplineId: null,
        disciplineName: "Plano",
        color: "#0066CC",
        score: 990,
        route: "/revisions",
      });
      for (const block of removed) {
        blocks.push({
          ...block,
          id: `sleep-morning-${block.topicId}`,
          kind: "revisao_rapida",
          title: `Manhã: ${block.topicName}`,
          reason: "Revisão da manhã depois da noite de consolidação",
          minutes: 10,
          score: 985,
          morning: true,
          route: "/revisions",
        });
      }
    }
  }

  // v6.9.11 (C3/4.1): gate SUAVE de domínio (aviso, nunca bloqueio).
  const lowMasteryToday = masteryTopics.filter(
    (topic) =>
      Number(settings.topicMastery?.[String(topic.topicId)]?.level ?? 0) <= 1 &&
      isSameLocalDay(topic.lastStudyAt, today),
  );
  if (lowMasteryToday.length > 0) {
    advice.push(
      `Nível 0–1 hoje em ${lowMasteryToday
        .map((topic) => topic.topicName)
        .slice(0, 2)
        .join(
          ", ",
        )}: consolide antes de abrir tópico novo da mesma disciplina.`,
    );
  }

  const orderedBlocks = limitConsecutiveRevisions(
    blocks,
    (block) => block.kind === "revision",
  );

  const baseIds: number[] = Array.isArray(settings.baseDisciplineIds)
    ? settings.baseDisciplineIds
    : [];
  const baseRows = disciplineRows.filter(
    (row) => row.disciplineId && baseIds.includes(row.disciplineId),
  );
  const baseWeight = baseRows.reduce((sum, row) => sum + row.weight, 0) || 1;

  const attempts = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const calibrated = attempts.filter(
    (attempt: any) => attempt.answered && attempt.confidence,
  );

  return {
    generatedAt: new Date().toISOString(),
    coverage: {
      totalRows,
      mappedRows: totalRows,
      studiedRows,
      masteredRows,
      coveragePct: totalRows ? Math.round((studiedRows / totalRows) * 100) : 0,
      weightedCoveragePct: weightedCoverage,
      readiness: weightedCoverage,
      weakTopics: topWeak.length,
      strongTopics: masteryTopics.filter((topic) => topic.readiness >= 75)
        .length,
      disciplines: disciplineRows,
      priorities: [...disciplineRows]
        .sort((a, b) => b.priority - a.priority)
        .slice(0, 10) // sweep-ok: lista (top 10 disciplinas), não é data.
        .map((row) => ({
          id: `disc-${row.disciplineId}`,
          discipline: row.name,
          topic: `${row.studied}/${row.rows} tópicos estudados`,
          disciplineId: row.disciplineId,
          topicId: null,
          weight: row.weight,
          status: row.coverage >= 70 ? "ok" : "pending",
          studied: row.studied > 0,
          mastered: row.mastered > 0,
          readiness: row.avgReadiness,
          mastery: row.coverage,
        })),
      unmapped: [],
    },
    plan: {
      date: today,
      dailyMinutes,
      plannedMinutes: orderedBlocks.reduce(
        (sum, block) => sum + Number(block.minutes || 0),
        0,
      ),
      overdueRevisions: pendingDueAll.length,
      dueDoneToday,
      notice: dueDoneToday
        ? "Revisões do dia em dia: você já concluiu o que estava vencido hoje. O próximo passo é conteúdo novo ou ponto fraco."
        : null,
      advice,
      blocks: orderedBlocks,
    },
    base: {
      configured: baseIds.length > 0,
      disciplines: baseRows.length,
      topics: baseRows.reduce((sum, row) => sum + row.rows, 0),
      studied: baseRows.reduce((sum, row) => sum + row.studied, 0),
      mastered: baseRows.reduce((sum, row) => sum + row.mastered, 0),
      coveragePct: baseRows.length
        ? Math.round(
            baseRows.reduce((sum, row) => sum + row.coverage * row.weight, 0) /
              baseWeight,
          )
        : 0,
      readiness: baseRows.length
        ? Math.round(
            baseRows.reduce(
              (sum, row) => sum + row.avgReadiness * row.weight,
              0,
            ) / baseWeight,
          )
        : 0,
    },
    calibration: {
      total: attempts.length,
      calibrated: calibrated.length,
      answered: attempts.filter((attempt: any) => attempt.answered).length,
      skipped: attempts.filter((attempt: any) => !attempt.answered).length,
      accuracy: attempts.length
        ? Math.round(
            (attempts.filter((attempt: any) => attempt.correct).length /
              Math.max(
                attempts.filter((attempt: any) => attempt.answered).length,
                1,
              )) *
              100,
          )
        : 0,
      brier: 0,
      overconfidence: 0,
      underconfidence: 0,
    },
    mastery: {
      topics: masteryTopics.length,
      avgReadiness: masteryTopics.length
        ? Math.round(
            masteryTopics.reduce((sum, topic) => sum + topic.readiness, 0) /
              masteryTopics.length,
          )
        : 0,
      distribution: {
        strong: masteryTopics.filter((topic) => topic.status === "strong")
          .length,
        developing: masteryTopics.filter(
          (topic) => topic.status === "developing",
        ).length,
        weak: masteryTopics.filter((topic) => topic.status === "weak").length,
        not_started: masteryTopics.filter(
          (topic) => topic.status === "not_started",
        ).length,
      },
      topWeak,
    },
  };
}

export async function localStudyErrorPatterns() {
  const [errors, topicsResult, disciplines] = await Promise.all([
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
    localTopicList(),
    localDisciplineList(),
  ]);
  const topics = topicsResult.topics;
  const counts = new Map<number, number>();
  for (const error of errors) {
    counts.set(error.topicId, (counts.get(error.topicId) || 0) + 1);
  }
  const topTopics = [...counts.entries()]
    .map(([topicId, count]) => {
      const topic = topics.find((item) => item.id === topicId);
      const discipline = disciplines.find(
        (item) => item.id === topic?.disciplineId,
      );
      return {
        topicId,
        topicName: topic?.name || "Tópico",
        disciplineName: discipline?.name || "Disciplina",
        count,
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 10); // sweep-ok: lista (top 10 tópicos), não é data.
  return { total: errors.length, topTopics };
}

/** Importação explícita de caderno (modo offline): só aumenta os totais. */
export async function localImportCaderno(input: {
  rows: Array<{
    disciplina: string;
    assunto: string;
    acertos: number;
    erros: number;
  }>;
}): Promise<{ ok: boolean; imported: number; skipped: number; total: number }> {
  let imported = 0;
  let skipped = 0;

  for (const row of input.rows) {
    // resolve tópico para aplicar os totais absolutos
    const disciplines = await localDisciplineList();
    const discipline = disciplines.find(
      (item) => normalizeString(item.name) === normalizeString(row.disciplina),
    );
    if (!discipline) {
      skipped += 1;
      continue;
    }
    const { topics } = await localTopicList({ disciplineId: discipline.id });
    const topic = topics.find(
      (item) => normalizeString(item.name) === normalizeString(row.assunto),
    );
    if (!topic) {
      skipped += 1;
      continue;
    }

    // Absoluto do Browser: max só no balde browser (base soma por cima).
    const bySource = ensureBySource(topic.performance);
    const prevBrowser = bySource.browser ?? {
      correct: 0,
      error: 0,
      resolved: 0,
    };
    const nextCorrect = Math.max(prevBrowser.correct, row.acertos);
    const nextErrors = Math.max(prevBrowser.error, row.erros);
    if (
      nextCorrect === prevBrowser.correct &&
      nextErrors === prevBrowser.error
    ) {
      skipped += 1;
      continue;
    }
    await localTopicSetPerformance({
      topicId: topic.id,
      correctCount: row.acertos,
      errorCount: row.erros,
      absoluteSource: "browser",
    });
    imported += 1;
  }

  return { ok: true, imported, skipped, total: input.rows.length };
}

export async function localMockExamList(): Promise<MockExam[]> {
  return db.mockExams
    .where("userId")
    .equals(LOCAL_USER_ID)
    .sortBy("date")
    .then((a) => a.reverse());
}

export async function localMockExamCreate(input: {
  name: string;
  bankScoring?: MockExam["bankScoring"];
  submissionId?: string;
  date: string;
  correct: number;
  wrong: number;
  blank: number;
  totalQuestions: number;
  questions?: any[];
  answers?: Record<string, string>;
  blueprint?: any[];
  status?: "in_progress" | "completed";
  mode?: "cebraspe" | "multiple";
  durationMinutes?: number;
  completedAt?: string;
}): Promise<MockExam> {
  return db.transaction("rw", [db.mockExams, db.counters], async () => {
    if (input.submissionId) {
      const saved = await db.mockExams
        .where("userId")
        .equals(LOCAL_USER_ID)
        .filter((exam) => exam.submissionId === input.submissionId)
        .first();
      if (saved) return saved;
    }
    const id = await incCounter("mockExams");
    const score = mockExamScore(input);
    const exam: MockExam = {
      id,
      userId: LOCAL_USER_ID,
      ...input,
      score,
      createdAt: now(),
    };
    await db.mockExams.add(exam);
    return exam;
  });
}

export async function localNoteList(): Promise<Note[]> {
  return db.notes
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray()
    .then((a) =>
      a.sort((x, y) => (y.updatedAt || "").localeCompare(x.updatedAt || "")),
    );
}

export async function localNoteUpsert(input: {
  id?: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  title: string;
  content: string;
}): Promise<{ success: boolean; id: number }> {
  if (input.id) {
    const n = await db.notes.get(input.id);
    if (!n || n.userId !== LOCAL_USER_ID)
      throw new Error("Anotação não encontrada.");
    await db.notes.update(input.id, { ...input, updatedAt: now() });
    return { success: true, id: input.id };
  } else {
    const id = await incCounter("notes");
    await db.notes.add({
      id,
      userId: LOCAL_USER_ID,
      disciplineId: input.disciplineId,
      topicId: input.topicId,
      title: input.title,
      content: input.content,
      createdAt: now(),
      updatedAt: now(),
    });
    return { success: true, id };
  }
}

export async function localMockExamUpdate(input: {
  id: number;
  bankScoring?: MockExam["bankScoring"];
  name?: string;
  date?: string;
  correct?: number;
  wrong?: number;
  blank?: number;
  totalQuestions?: number;
  questions?: any[];
  answers?: Record<string, string>;
  blueprint?: any[];
  status?: "in_progress" | "completed";
  mode?: "cebraspe" | "multiple";
  durationMinutes?: number;
  completedAt?: string;
}): Promise<{ success: boolean }> {
  const exam = await db.mockExams.get(input.id);
  if (!exam || exam.userId !== LOCAL_USER_ID) return { success: false };
  const { id, ...data } = input;
  const correct = data.correct ?? exam.correct;
  const wrong = data.wrong ?? exam.wrong;
  await db.mockExams.update(id, {
    ...data,
    score: mockExamScore({
      correct,
      wrong,
      mode: data.mode ?? exam.mode,
      bankScoring: data.bankScoring ?? exam.bankScoring,
    }),
  });
  return { success: true };
}

export async function localMockExamDelete(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const exam = await db.mockExams.get(input.id);
  if (!exam || exam.userId !== LOCAL_USER_ID) return { success: false };
  await db.mockExams.delete(input.id);
  return { success: true };
}

// Mesmo núcleo compartilhado do servidor (`@shared/officialExamImport`);
// no aparelho a extração do PDF roda no WebView e a classificação de
// disciplina usa o matcher local, sem IA.
interface LocalOfficialExamSource {
  examText?: string;
  examPdfBase64?: string;
  answerKeyText?: string;
  answerKeyPdfBase64?: string;
  useAi?: boolean;
}

async function localOfficialSourceText(
  text: string | undefined,
  pdfBase64: string | undefined,
  label: string,
): Promise<string> {
  if (pdfBase64) {
    const { extractPagesFromBase64 } = await import("./pdfText");
    const pages = await extractPagesFromBase64(pdfBase64);
    const extracted = pages.join("\n\n");
    if (extracted.trim().length < 20) {
      throw new Error(
        `O PDF ${label} não tem texto selecionável (parece digitalizado). Cole o texto ou use outro arquivo.`,
      );
    }
    return extracted;
  }
  return text || "";
}

async function localExistingStatements(): Promise<string[]> {
  const [exams, errors] = await Promise.all([
    db.mockExams.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);
  const statements: string[] = [];
  for (const exam of exams) {
    for (const question of exam.questions || []) {
      if (question?.statement) statements.push(question.statement);
    }
  }
  for (const error of errors) {
    if (error.statement) statements.push(error.statement);
  }
  return statements;
}

async function localClassifyLabels(
  questions: Array<{ disciplineLabel?: string }>,
): Promise<Map<string, DisciplineAssignment>> {
  const assignments = new Map<string, DisciplineAssignment>();
  const disciplines = await localDisciplineList();
  for (const question of questions) {
    const label = question.disciplineLabel;
    if (!label || assignments.has(label)) continue;
    const matched = matchDisciplineLabel(label, disciplines);
    if (matched) {
      assignments.set(label, {
        disciplineId: matched.discipline.id,
        disciplineName: matched.discipline.name,
        confidence: matched.confidence,
      });
    }
  }
  return assignments;
}

export async function localOfficialExamPreview(
  input: LocalOfficialExamSource,
): Promise<OfficialExamPreview & { usedAiExtraction: boolean }> {
  const [examText, answerKeyText] = await Promise.all([
    localOfficialSourceText(input.examText, input.examPdfBase64, "do caderno"),
    localOfficialSourceText(
      input.answerKeyText,
      input.answerKeyPdfBase64,
      "do gabarito",
    ),
  ]);
  if (examText.trim().length < 50) {
    throw new Error(
      "Envie o PDF do caderno de questões ou cole o texto da prova.",
    );
  }
  if (answerKeyText.trim().length < 3) {
    throw new Error("Envie o PDF do gabarito ou cole o gabarito definitivo.");
  }
  const parsedKey = parseAnswerKey(answerKeyText);
  const parsed = parseExamQuestions(examText);
  const warnings = [...parsed.warnings];
  if (input.useAi) {
    warnings.push(
      "No aparelho a extração é só determinística; o fallback por IA roda na versão desktop/servidor.",
    );
  }
  if (parsedKey.format === "empty") {
    warnings.push(
      "Não reconheci o formato do gabarito. Cole como pares numerados (1 A 2 B 3 C...) ou sequência de letras.",
    );
  }
  if (parsedKey.conflicts.length > 0) {
    warnings.push(
      `O gabarito traz respostas conflitantes para a(s) questão(ões) ${parsedKey.conflicts.join(", ")}; valeu a primeira ocorrência.`,
    );
  }
  const [assignments, statements] = await Promise.all([
    localClassifyLabels(parsed.questions),
    localExistingStatements(),
  ]);
  const preview = buildOfficialExamPreview({
    questions: parsed.questions,
    answerKey: parsedKey.key,
    existingSignatures: existingSignaturesFrom(statements),
    disciplineByLabel: assignments,
    warnings,
  });
  return { ...preview, usedAiExtraction: false };
}

export async function localOfficialExamImport(
  input: LocalOfficialExamSource & {
    name: string;
    banca?: string;
    date?: string;
    questions: unknown[];
  },
): Promise<{
  examId: number;
  imported: number;
  skipped: number;
  createdDisciplines: string[];
  mode: "cebraspe" | "multiple";
}> {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Dê um nome à prova importada.");
  const answerKeyText = await localOfficialSourceText(
    input.answerKeyText,
    input.answerKeyPdfBase64,
    "do gabarito",
  );
  const parsedKey = parseAnswerKey(answerKeyText);
  const validated = validateAiQuestions(input.questions || []);
  if (validated.length === 0) {
    throw new Error("Nenhuma questão válida para importar.");
  }
  const [assignments, statements] = await Promise.all([
    localClassifyLabels(validated),
    localExistingStatements(),
  ]);
  const preview = buildOfficialExamPreview({
    questions: validated,
    answerKey: parsedKey.key,
    existingSignatures: existingSignaturesFrom(statements),
    disciplineByLabel: assignments,
  });
  const importable = preview.questions.filter(
    (question) => question.importable,
  );
  if (importable.length === 0) {
    throw new Error(
      "Nada para importar: confira o gabarito e as duplicadas na prévia.",
    );
  }

  const createdDisciplines: string[] = [];
  const disciplineIdByName = new Map<string, number>();
  const questions = [];
  for (const question of importable) {
    let disciplineId = question.disciplineId ?? 0;
    if (!disciplineId && question.disciplineLabel) {
      const displayName = titleCaseLabel(question.disciplineLabel);
      const cached = disciplineIdByName.get(displayName);
      if (cached) {
        disciplineId = cached;
      } else {
        const before = await localDisciplineList();
        const created = await localDisciplineCreate({
          name: displayName,
          color: "#3B82F6",
          weight: 1,
        });
        disciplineId = created.id;
        disciplineIdByName.set(displayName, disciplineId);
        if (!before.some((item) => item.id === disciplineId)) {
          createdDisciplines.push(displayName);
        }
      }
    }
    const signature = statementSignatures(question.statement)[0] || "";
    questions.push({
      id: `oficial-${question.number}-${signature.replace(/[^a-z0-9]/gi, "")}`,
      number: question.number,
      disciplineId,
      disciplineName: question.disciplineName,
      topicName: question.topicName,
      banca: input.banca?.trim() || undefined,
      statement: question.supportText
        ? `${question.supportText}\n\n${question.statement}`
        : question.statement,
      alternatives: question.alternatives,
      correctAnswer: question.correctAnswer as string,
      source: "bank" as const,
    });
  }

  const date =
    input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date)
      ? input.date
      : localDayISO();
  const pace = bancaPaceSeconds(input.banca);
  const exam = await localMockExamCreate({
    name,
    date,
    correct: 0,
    wrong: 0,
    blank: questions.length,
    totalQuestions: questions.length,
    questions,
    answers: {},
    status: "in_progress",
    mode: preview.mode,
    durationMinutes: Math.max(1, Math.ceil((questions.length * pace) / 60)),
  });
  return {
    examId: exam.id,
    imported: questions.length,
    skipped: preview.questions.length - questions.length,
    createdDisciplines,
    mode: preview.mode,
  };
}

export async function localNoteDelete(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const note = await db.notes.get(input.id);
  if (!note || note.userId !== LOCAL_USER_ID) return { success: false };
  await db.notes.delete(input.id);
  return { success: true };
}

export async function localDashboardGetWeeklyStats(): Promise<
  Record<string, unknown>
> {
  const disciplines = await localDisciplineList();
  const topics = await db.topics
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();

  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - 6);
  weekStart.setHours(0, 0, 0, 0);
  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(weekStart.getDate() - 7);
  const lastWeekEnd = new Date(weekStart);
  lastWeekEnd.setMilliseconds(-1);

  function inRange(dateStr: string, from: Date, to: Date): boolean {
    const d = new Date(dateStr);
    return d >= from && d <= to;
  }

  const thisWeekTopics = topics.filter((t) =>
    inRange(t.createdAt || t.studyDate, weekStart, today),
  );
  const lastWeekTopics = topics.filter((t) =>
    inRange(t.createdAt || t.studyDate, lastWeekStart, lastWeekEnd),
  );

  const sumPerf = (ts: typeof topics) => ({
    topics: ts.length,
    questions: ts.reduce(
      (s, t) => s + (t.performance?.questionsResolved ?? 0),
      0,
    ),
    correct: ts.reduce((s, t) => s + (t.performance?.correctCount ?? 0), 0),
    studySeconds: ts.reduce((s, t) => s + (t.studyTimeSeconds ?? 0), 0),
  });

  const byDiscipline = disciplines
    .map((d) => {
      const discTopics = topics.filter((t) => t.disciplineId === d.id);
      const totalQ = discTopics.reduce(
        (s, t) => s + (t.performance?.questionsResolved ?? 0),
        0,
      );
      const totalC = discTopics.reduce(
        (s, t) => s + (t.performance?.correctCount ?? 0),
        0,
      );
      const secs = discTopics.reduce(
        (s, t) => s + (t.studyTimeSeconds ?? 0),
        0,
      );
      return {
        name: d.name,
        color: d.color,
        studySeconds: secs,
        accuracy: totalQ > 0 ? Math.round((totalC / totalQ) * 100) : 0,
        questionsResolved: totalQ,
      };
    })
    .filter((d) => d.studySeconds > 0 || d.questionsResolved > 0);

  return {
    thisWeek: sumPerf(thisWeekTopics),
    lastWeek: sumPerf(lastWeekTopics),
    byDiscipline,
  };
}

export async function localSaveQuestionError(input: {
  attemptIds?: string[];
  /** Ausente/0 = sem mapeamento no edital (erro da base entra mesmo assim). */
  topicId?: number;
  disciplineId?: number;
  questionId?: string;
  banca?: string;
  year?: number;
  contest?: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  userAnswer?: string;
  correctAnswer?: string;
  errorOrigin?: "attention" | "forgetting" | "theory" | "trap";
  explanation?: string;
  cause?: "conceito" | "literalidade" | "leitura" | "desatencao" | "banca" | "tempo" | "chute";
  confidence?: "chute" | "acho" | "certeza" | null;
  confidencePhase?: "before_result" | "after_result" | null;
  chosenDistractor?: string | null;
  errorInterventions?: ErrorInterventionUse[];
  /** E3: resolução da fonte (captura Browser/paste) guardada no caderno. */
  resolution?: string;
  /** E3: racional do distrator da fonte, quando ela o traz. */
  distractorRationale?: string;
  source?: "manual" | "browser" | "mined" | "base";
  bankRef?: BankRef;
  supportText?: string;
  imageName?: string;
  statementSignature?: string;
  /** Disciplina/assunto da base (fallback sem mapeamento). */
  bankDisciplina?: string;
  bankAssunto?: string;
}): Promise<QuestionError> {
  // Assinatura normalizada recalculada do enunciado (legado com
  // hashTexto da coleta não casa com outra fonte) e gabarito C/E em
  // letra, como no sanitize do servidor.
  const asLetter = (value?: string) => {
    const token = String(value || "")
      .trim()
      .toLowerCase();
    if (token === "certo") return "C";
    if (token === "errado") return "E";
    return value;
  };
  const normalized = {
    ...input,
    topicId: input.topicId ?? 0,
    disciplineId: input.disciplineId ?? 0,
    userAnswer: asLetter(input.userAnswer),
    correctAnswer: asLetter(input.correctAnswer),
    statementSignature:
      statementSignatureOf(input.statement) ?? input.statementSignature,
  };
  // Mesma questão (questionId OU assinatura de outra fonte): atualiza o
  // snapshot em vez de duplicar (paridade com o servidor).
  const existingErrors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const existing = findDuplicateQuestionError(existingErrors, normalized);
  if (existing) {
    if (input.attemptIds?.some((id) => existing.attemptIds?.includes(id)))
      return existing;
    if (input.attemptIds)
      normalized.attemptIds = [
        ...(existing.attemptIds ?? []),
        ...input.attemptIds,
      ];
    const updatedAt = now();
    const updated: QuestionError = {
      ...existing,
      ...normalized,
      id: existing.id,
      userId: LOCAL_USER_ID,
      createdAt: existing.createdAt,
      topicId: normalized.topicId || existing.topicId || 0,
      disciplineId: normalized.disciplineId || existing.disciplineId || 0,
      questionId: normalized.questionId || existing.questionId,
      source: normalized.source || existing.source,
      bankRef: normalized.bankRef || existing.bankRef,
      supportText: normalized.supportText || existing.supportText,
      imageName: normalized.imageName || existing.imageName,
      bankDisciplina: normalized.bankDisciplina || existing.bankDisciplina,
      bankAssunto: normalized.bankAssunto || existing.bankAssunto,
      resolution: normalized.resolution || existing.resolution,
      distractorRationale:
        normalized.distractorRationale || existing.distractorRationale,
      aiAnalysis: existing.aiAnalysis,
      aiRevisionTip: existing.aiRevisionTip,
      aiSimilarQuestions: existing.aiSimilarQuestions,
      aiFlashcardGenerated: existing.aiFlashcardGenerated,
      independentError:
        existing.independentError ||
        !input.attemptIds?.length ||
        !existing.attemptIds?.length,
      lastWrongAt: updatedAt,
      ...initialQuestionErrorReview(updatedAt),
      retestCount: (existing.retestCount ?? 0) + 1,
      lastRetestAt: updatedAt,
      lastRetestResult: "errei",
    };
    await db.questionErrors.put(updated);
    return updated;
  }
  const id = await incCounter("questionErrors");
  const createdAt = now();
  const record: QuestionError = {
    ...normalized,
    ...initialQuestionErrorReview(createdAt),
    id,
    userId: LOCAL_USER_ID,
    createdAt,
  };
  await db.questionErrors.add(record);
  return record;
}

export interface LocalPaginatedResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  nextOffset: number;
}

export async function localGetQuestionErrors(opts?: QuestionErrorListFilters) {
  const catalogue =
    opts?.includeSummary || opts?.disciplineKey || opts?.topicKey;
  const [errors, disciplines, topics] = await Promise.all([
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
    catalogue
      ? db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray()
      : [],
    catalogue ? db.topics.where("userId").equals(LOCAL_USER_ID).toArray() : [],
  ]);
  const page = notebookPage(errors, opts, disciplines, topics);
  return {
    ...page,
    items: page.items.map((error) => ({
      ...error,
      ...normalizeQuestionErrorReview(error),
    })),
  };
}

export async function localDeleteQuestionError(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const err = await db.questionErrors.get(input.id);
  if (!err || err.userId !== LOCAL_USER_ID) return { success: false };
  await db.questionErrors.delete(input.id);
  return { success: true };
}

export async function localSaveSubjectiveAnswer(input: {
  revisionId: number;
  topicId: number;
  topicName: string;
  disciplineName: string;
  banca: string;
  imageDataUrl: string;
  transcription: string;
  correction: string;
  score?: number;
}): Promise<SubjectiveAnswer & { id: number }> {
  const record: SubjectiveAnswer = {
    ...input,
    userId: LOCAL_USER_ID,
    createdAt: now(),
  };
  // Dexie requires cast because id is auto-generated
  const id = await db.subjectiveAnswers.add(record as any);
  return { ...record, id: id as number };
}

export async function localGetSubjectiveAnswers(opts?: {
  topicId?: number;
  banca?: string;
  limit?: number;
}): Promise<(SubjectiveAnswer & { id: number })[]> {
  let results = await db.subjectiveAnswers
    .where("userId")
    .equals(LOCAL_USER_ID)
    .reverse()
    .sortBy("createdAt");
  if (opts?.topicId)
    results = results.filter((e) => e.topicId === opts.topicId);
  if (opts?.banca) results = results.filter((e) => e.banca === opts.banca);
  if (opts?.limit) results = results.slice(0, opts.limit);
  return results as (SubjectiveAnswer & { id: number })[];
}

export async function localDeleteSubjectiveAnswer(id: number): Promise<void> {
  await db.subjectiveAnswers.delete(id);
}

export async function localFlashcardList(): Promise<Flashcard[]> {
  return db.flashcards.where("userId").equals(LOCAL_USER_ID).toArray();
}

export async function localFlashcardCreate(input: {
  disciplineId: number;
  topicId?: number;
  noteId?: number;
  front: string;
  back: string;
}): Promise<Flashcard> {
  const id = await incCounter("flashcards");
  const card: Flashcard = {
    id,
    userId: LOCAL_USER_ID,
    ...input,
    interval: 0,
    easeFactor: 2.5,
    repetitions: 0,
    nextReviewDate: formatDateForDb(new Date()),
    createdAt: now(),
    updatedAt: now(),
  };
  await db.flashcards.add(card);
  return card;
}

export async function localFlashcardUpdate(input: {
  id: number;
  front?: string;
  back?: string;
}): Promise<{ success: boolean }> {
  const card = await db.flashcards.get(input.id);
  if (!card || card.userId !== LOCAL_USER_ID) return { success: false };
  await db.flashcards.update(input.id, { ...input, updatedAt: now() });
  return { success: true };
}

export async function localFlashcardDelete(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const card = await db.flashcards.get(input.id);
  if (!card || card.userId !== LOCAL_USER_ID) return { success: false };
  await db.flashcards.delete(input.id);
  return { success: true };
}

export async function localFlashcardReview(input: {
  id: number;
  quality: number;
}): Promise<Flashcard> {
  const card = await db.flashcards.get(input.id);
  if (!card || card.userId !== LOCAL_USER_ID)
    throw new Error("Flashcard not found");

  // Simple SM-2 implementation
  let { interval, easeFactor, repetitions } = card;

  // v6.9.11-b: rechecagem em D+7 da hipercorreção (mesma regra do servidor).
  const todayIso = localDayISO();
  const recheckFailed =
    Boolean((card as any).hypercorrection) &&
    Boolean((card as any).hypercorrectionRecheckAt) &&
    todayIso >= String((card as any).hypercorrectionRecheckAt) &&
    input.quality < 3;

  if (input.quality >= 3) {
    if (repetitions === 0) interval = 1;
    else if (repetitions === 1) interval = 6;
    else interval = Math.round(interval * easeFactor);
    repetitions++;
  } else {
    repetitions = 0;
    interval = 1;
  }

  if (recheckFailed) {
    repetitions = 0;
    interval = 1;
  }
  easeFactor = Math.max(
    1.3,
    easeFactor +
      (0.1 - (5 - input.quality) * (0.08 + (5 - input.quality) * 0.02)),
  );

  const nextDate = new Date();
  nextDate.setDate(nextDate.getDate() + interval);
  const nextReviewDate = formatDateForDb(nextDate);

  const updated = {
    ...card,
    interval,
    easeFactor,
    repetitions,
    nextReviewDate,
    updatedAt: now(),
    lastReviewedAt: now(),
    lastReviewQuality: input.quality,
    ...(recheckFailed
      ? { hypercorrectionRecheckAt: addLocalDays(todayIso, 7) }
      : {}),
  };
  await db.flashcards.update(input.id, updated);
  return updated;
}

export async function localGetBrowserRegressions(input: {
  thresholdPp: number;
}): Promise<{
  regressions: any[];
  weakTopics: any[];
  latestSnapshot: any;
  previousSnapshot: any;
  deltaAccuracy: number | null;
  deltaQuestions: number | null;
}> {
  const snaps = await db.browserSnapshots
    .where("userId")
    .equals(LOCAL_USER_ID)
    .reverse()
    .sortBy("importedAt");
  const latest = snaps[0] || null;
  const previous = snaps[1] || null;

  const regressions: any[] = [];
  if (latest && previous) {
    for (const t of latest.topics) {
      const prevT = previous.topics.find(
        (p) =>
          p.topicName === t.topicName && p.disciplineName === t.disciplineName,
      );
      if (prevT && prevT.accuracy - t.accuracy >= (input.thresholdPp || 5)) {
        regressions.push({
          topicName: t.topicName,
          disciplineName: t.disciplineName,
          previousAccuracy: prevT.accuracy,
          currentAccuracy: t.accuracy,
          delta: t.accuracy - prevT.accuracy,
        });
      }
    }
  }

  const weakTopics = latest
    ? latest.topics.filter((t) => t.accuracy < 65 && t.questionsResolved >= 5)
    : [];

  return {
    regressions,
    weakTopics,
    latestSnapshot: latest
      ? {
          importedAt: latest.importedAt,
          totalQuestions: latest.totalQuestions,
          overallAccuracy: latest.overallAccuracy,
        }
      : null,
    previousSnapshot: previous
      ? {
          importedAt: previous.importedAt,
          totalQuestions: previous.totalQuestions,
          overallAccuracy: previous.overallAccuracy,
        }
      : null,
    deltaAccuracy:
      latest && previous
        ? latest.overallAccuracy - previous.overallAccuracy
        : null,
    deltaQuestions:
      latest && previous
        ? latest.totalQuestions - previous.totalQuestions
        : null,
  };
}

/**
 * Freshness do meta da base: função única `isBankMetaFresh`
 * (@shared/mentorContext) — o resumo persistido em settings ganha
 * `readAt` (quando foi lido do aparelho); meta com mais de 24h — ou sem
 * readAt, idade desconhecida — não confirma a base e o contexto declara
 * ausência/não confirmado em vez de afirmar a versão antiga.
 */
type MentorBankMetaWithReadAt = MentorBankMeta & { readAt?: string | null };

function prepareQuestionBankMeta(
  raw: unknown,
): MentorBankMetaWithReadAt | null | undefined {
  if (raw === undefined) return undefined;
  const sanitized = sanitizeMentorBankMeta(raw);
  if (!sanitized) return null;
  const readAt =
    raw && typeof raw === "object"
      ? (raw as { readAt?: unknown }).readAt
      : undefined;
  return {
    ...sanitized,
    ...(typeof readAt === "string" && readAt ? { readAt } : {}),
  };
}

function effectiveQuestionBankMeta(
  meta: MentorBankMetaWithReadAt | null | undefined,
): MentorBankMeta | null | undefined {
  if (meta === undefined || meta === null) return meta;
  if (meta.readAt && !isBankMetaFresh(meta)) return null;
  return meta;
}

function settingsWithFreshBankMeta<T>(settings: T): T {
  if (!settings || typeof settings !== "object") return settings;
  const meta = (settings as Record<string, unknown>).questionBankMeta;
  if (meta == null || isBankMetaFresh(meta)) return settings;
  return {
    ...(settings as Record<string, unknown>),
    questionBankMeta: null,
  } as T;
}

/** Meta pronto para persistir em settings, com readAt carimbado. */
function persistedQuestionBankMeta(
  meta: MentorBankMetaWithReadAt | null,
): Record<string, unknown> {
  const sanitized = sanitizeMentorBankMeta(meta);
  return {
    ...(sanitized ?? { installed: false }),
    readAt: meta?.readAt || new Date().toISOString(),
  };
}

export async function localMentorChat(input: {
  message: string;
  threadId?: number;
  history: { role: "user" | "assistant"; content: string }[];
  /**
   * Resumo da base de questões lido neste aparelho (MentorTab injeta).
   * `null` = sem base importada; ausente = não informado.
   */
  questionBankMeta?: MentorBankMetaWithReadAt | null;
  apiKey: string;
  provider: AiProvider;
}): Promise<{
  reply: string;
  threadId: number;
  messageId: number;
  userMessageId: number;
  /** Emoji que o Mentor deixou na mensagem do aluno, se deixou. */
  mentorReaction: string | null;
}> {
  const preparedBankMeta = prepareQuestionBankMeta(input.questionBankMeta);
  const questionBankMeta = effectiveQuestionBankMeta(preparedBankMeta);
  // Persiste o último resumo em settings, com readAt: o ciclo proativo
  // local monta candidatos do Dexie (planMentorCycle lê settings) e
  // precisa enxergar a base sem um request novo. Meta já velho ao
  // chegar não sobrescreve o persistido. Falha não derruba o chat.
  if (
    preparedBankMeta !== undefined &&
    !(preparedBankMeta?.readAt && !isBankMetaFresh(preparedBankMeta))
  ) {
    try {
      await localUpdateSettings({
        questionBankMeta: persistedQuestionBankMeta(preparedBankMeta),
      } as any);
    } catch {}
  }
  const [
    stats,
    snaps,
    errors,
    disciplines,
    revisions,
    notes,
    flashcards,
    { topics },
  ] = await Promise.all([
    localDashboardGetStats(),
    db.browserSnapshots
      .where("userId")
      .equals(LOCAL_USER_ID)
      .reverse()
      .sortBy("importedAt"),
    localGetQuestionErrors({ limit: 10 }),
    localDisciplineList(),
    localRevisionList(),
    localNoteList(),
    localFlashcardList(),
    localTopicList(),
  ]);

  const latestSnap = snaps[0];
  const weak = latestSnap
    ? latestSnap.topics.filter(
        (t) => t.accuracy < 65 && t.questionsResolved >= 5,
      )
    : [];

  const totalResolved = ((stats.disciplineStats as any[]) ?? []).reduce(
    (sum, d) => sum + (d.performance?.questionsResolved ?? 0),
    0,
  );
  const weakStr =
    weak.length > 0
      ? weak
          .slice(0, 5)
          .map((t) => `${t.disciplineName} > ${t.topicName} (${t.accuracy}%)`)
          .join(", ")
      : "Nenhum tópico crítico.";
  const errorsStr = errors.items
    .slice(0, 10) // sweep-ok: lista, não é data.
    .map((e) => {
      const d = disciplines.find((d) => d.id === e.disciplineId);
      return `[${d?.name ?? "Desconhecida"}] Questão: "${e.statement.slice(0, 100)}..." | Erro: ${e.errorOrigin ?? "desconhecido"}`;
    })
    .join("\n");

  const revisionsStr = revisions
    .filter((r) => !r.completed && !r.ignored)
    .slice(0, 10) // sweep-ok: lista, não é data.
    .map((r) => {
      const t = topics.find((t) => t.id === r.topicId);
      return `Data: ${r.scheduledDate} | Tema: ${t?.name ?? "Desconhecido"}`;
    })
    .join("\n");

  const notesStr = notes
    .slice(0, 5)
    .map(
      (n) =>
        `- ${n.title}: ${n.content.replace(/<[^>]+>/g, "").substring(0, 80)}...`,
    )
    .join("\n");
  const topicsStr = topics
    .slice(0, 10) // sweep-ok: lista, não é data.
    .map((t) => `ID: ${t.id} | ${t.name}`)
    .join("\n");

  // 6.10.0: a conversa mora no IndexedDB, não no cliente.
  const thread = await localMentorThreadEnsure({ threadId: input.threadId });
  const savedUser = await localMentorMessageAppend({
    threadId: thread.id,
    role: "user",
    content: input.message,
    read: true,
  });
  // Forma de tratamento: pedido explícito vira fato durável antes de
  // qualquer resposta; pedido isolado é confirmado sem chamar a IA.
  const addressRequest = parseMentorAddressRequest(input.message);
  if (addressRequest) {
    try {
      await localMentorFactUpsert({
        facts: [factFromAddressRequest(addressRequest) as any],
      });
    } catch {}
    if (addressRequest.standalone) {
      const ack = mentorAddressAck(addressRequest);
      const savedAck = await localMentorMessageAppend({
        threadId: thread.id,
        role: "assistant",
        content: ack,
        kind: "briefing",
      });
      return {
        reply: ack,
        threadId: thread.id,
        messageId: savedAck.id,
        userMessageId: savedUser.id,
        mentorReaction: null,
      };
    }
  }
  // Leva A: relógio do aparelho no prompt (data, hora e fuso). No celular a
  // data deixa de ser chutada.
  const chatNow = Date.now();
  const chatTz = mentorTimeZone();
  // Follow-up decidido por REGRA determinística, ANTES do gate de chave:
  // agendar/cancelar/corrigir não depende de IA. Os pendentes entram na
  // decisão para cancelamento e correção mirarem o alvo certo.
  const pendingAgenda = await localMentorAgendaList({ state: "pending" });
  const followUpItems = pendingAgenda.filter(
    (item) => item.kind === "follow_up",
  );
  const followUpToday = followUpItems.filter(
    (item) => localDayFrom(item.at) === mentorLocalDay(chatNow, chatTz),
  ).length;
  // Anáfora ("essa frase novamente") resolve da conversa visível, o mesmo
  // recorte da tela e do prompt: recado pendente não é antecedente.
  const previousMessages = await localMentorVisibleMessages({
    threadId: thread.id,
    limit: 20,
  });
  const followUpDecision = decideMentorFollowUpChat({
    message: input.message,
    now: chatNow,
    pendingToday: followUpToday,
    timeZone: chatTz,
    topicNames: topics.map((t: any) => String(t?.name ?? "")),
    disciplineNames: disciplines.map((d: any) => String(d?.name ?? "")),
    previousMessages,
    pendingItems: followUpItems,
  });
  // Tratamento registrado junto com outro pedido é confirmado na mesma
  // resposta, sem sequestrar o pedido.
  let deterministicPrefix =
    addressRequest && !addressRequest.standalone
      ? mentorAddressAck(addressRequest)
      : "";
  const hasApiKey = Boolean(String(input.apiKey ?? "").trim());
  if (followUpDecision.action !== "none") {
    const cancelIds =
      followUpDecision.action === "cancel"
        ? (followUpDecision.cancelTargetIds ??
          followUpItems.map((item) => item.id))
        : followUpDecision.action === "schedule"
          ? followUpDecision.cancelTargetIds
          : [];
    for (const id of cancelIds) {
      await localMentorAgendaSetState({
        id,
        state: "cancelled",
        reason: "cancelado_pelo_aluno",
      });
    }
    if (followUpDecision.action === "schedule") {
      await localMentorAgendaSchedule({
        items: followUpDecision.schedules.map((item) => ({
          at: new Date(item.at).toISOString(),
          kind: "follow_up" as const,
          question: input.message,
          ...(item.literalText ? { literalText: item.literalText } : {}),
          ...(item.reminderText ? { reminderText: item.reminderText } : {}),
          // Texto final já nasce com o item quando é do aluno (literal/
          // lembrete): a fila nativa entrega com o app fechado mesmo se o
          // app morrer antes da sincronização. Genérico é preenchido na
          // sincronização nativa (mentorFollowUpNative).
          ...(mentorFollowUpUserText(item)
            ? { body: mentorFollowUpUserText(item)! }
            : {}),
          threadId: thread.id,
          title: "Mentor SOE",
        })),
      });
    }
    // Rearma o timer exato já: sem isto o disparo esperava o tick de 5 min.
    try {
      window.dispatchEvent(new CustomEvent(MENTOR_AGENDA_EVENT));
    } catch {}
    const deterministicReply = deterministicPrefix
      ? `${deterministicPrefix} ${followUpDecision.reply}`
      : followUpDecision.reply;
    // Pedido composto com pergunta: a parte determinística já foi executada
    // e confirmada; a pergunta segue para a IA com o ack como prefixo, em
    // vez de ser sequestrada pelo agendamento.
    if (!followUpDecision.pendingQuestion || !hasApiKey) {
      const reply = followUpDecision.pendingQuestion
        ? `${deterministicReply} Para responder o restante do pedido, cadastre sua chave de IA no Perfil.`
        : deterministicReply;
      const saved = await localMentorMessageAppend({
        threadId: thread.id,
        role: "assistant",
        content: reply,
        kind: MENTOR_FOLLOWUP_ACK_KIND,
      });
      return {
        reply,
        threadId: thread.id,
        messageId: saved.id,
        userMessageId: savedUser.id,
        mentorReaction: null,
      };
    }
    deterministicPrefix = deterministicReply;
  } else if (!hasApiKey || declaredStudyPreference(input.message)) {
    const preference = declaredStudyPreference(input.message);
    if (preference) await localMentorFactUpsert({ facts: [preference] });
    const honest = preference
      ? `Guardei sua preferência: ${preference.value}. Você pode corrigir na memória do Mentor.`
      : deterministicPrefix
      ? `${deterministicPrefix} Cadastre sua chave de IA no Perfil para eu conseguir responder o restante. Sua mensagem ficou guardada aqui.`
      : "Cadastre sua chave de IA no Perfil para eu conseguir responder. Sua mensagem ficou guardada aqui.";
    const saved = await localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: honest,
      kind: "briefing",
    });
    return {
      reply: honest,
      threadId: thread.id,
      messageId: saved.id,
      userMessageId: savedUser.id,
      mentorReaction: null,
    };
  }
  // Leva A, item 2: só o que foi entregue entra no histórico do chat.
  const threadMessages = await localMentorVisibleMessages({
    threadId: thread.id,
    limit: 20,
  });
  // Toda resposta a um recado vira fato durável de 7 dias (sem IA).
  // Recado é a mensagem do mentor com `kind` de recado; chat normal não tem.
  try {
    const previousRecado = [...threadMessages]
      .reverse()
      .find(
        (message) =>
          message.role === "assistant" &&
          message.kind !== MENTOR_FOLLOWUP_ACK_KIND,
      ) as any;
    if (previousRecado && (previousRecado.kind || previousRecado.recadoId)) {
      await localMentorFactUpsert({
        facts: [
          factFromRecadoReply({
            reply: input.message,
            recadoMessageId: previousRecado.id,
          }) as any,
        ],
      });
    }
  } catch {}
  const memoryLines = await localMentorFactsForPrompt();
  const durableFacts = await localMentorFactList();
  // A fala atual entra uma vez só, no fim: o transcript não a repete.
  const historyMessages = threadMessages.filter(
    (m) => Number(m.id) !== Number(savedUser?.id),
  );
  const transcriptSource =
    threadMessages.length > 1 ? historyMessages : input.history;
  const transcript = transcriptSource
    .map((m: any) =>
      mentorHistoryLine(m.role, m.content, m.createdAt, chatTz, m.reactions),
    )
    .join("\n\n");

  const mentorContext = await localMentorFullContext({ questionBankMeta });
  const prompt = `Você é o Mentor SOE — professor particular de concursos. Responda ao aluno baseado no contexto:
${mentorContext.promptBlock}
RELÓGIO DO ALUNO (use para responder a hora e quanto tempo passou):
- ${mentorClockLine(chatNow, chatTz)}
MEMÓRIA DURÁVEL (fatos confirmados sobre o aluno, use sem inventar):
${memoryLines.length > 0 ? memoryLines.join("\n") : "Nenhum fato confirmado ainda."}
${mentorAddressPromptBlock(mentorAddressFromFacts(durableFacts))}
COMO VOCÊ FUNCIONA DE VERDADE (não contradiga isto): ${mentorCapabilitiesPromptBlock("android")}
DADOS:
- Resolvidas: ${totalResolved}
- Pontos fracos: ${weakStr}
- Últimos erros:
${errorsStr}
- Calendário:
${revisionsStr || "Vazio"}
- Anotações:
${notesStr || "Vazio"}
- Editais:
${topicsStr || "Vazio"}

Poderes:
[FLASHCARD]{"front": "...", "back": "...", "disciplineId": 123}[/FLASHCARD]
[RESCHEDULE]{"topicId": 123, "newDate": "YYYY-MM-DD"}[/RESCHEDULE]

${mentorReactionsPromptBlock()}

REGRA DE TEMPO E COMPROMISSO (obrigatória):
- O relógio acima é a hora do aluno agora, e cada linha do histórico começa com a data e a hora dela entre colchetes.
- Você não agenda resposta para depois por conta própria e nunca promete responder depois sem hora reconhecida. O app só cria um compromisso de follow-up quando o aluno pede com hora reconhecida por regra (por exemplo: "daqui a 10 minutos", "hoje às 21h30", "amanhã às 8h"); sem hora reconhecível, peça a hora em vez de prometer.

Histórico:
${transcript}

${deterministicPrefix ? "A parte de agendamento/cancelamento/tratamento da mensagem já foi executada pelo app e confirmada ao aluno; responda só o restante do pedido, sem prometer agendar de novo.\n" : ""}Aluno: ${input.message}
Mentor:`;

  let reply: string;
  try {
    reply = await callAiProvider(input.provider, input.apiKey, prompt, 1500);
  } catch (err: any) {
    // 6.10.2: chaves em descanso viram resposta honesta, não erro na tela.
    if (
      err?.code === "AI_ALL_KEYS_COOLING" ||
      typeof err?.retryAfterMs === "number"
    ) {
      const honest =
        aiRetryMessage(err?.retryAfterMs ?? null) ||
        "As chaves de IA estão em descanso. Tento de novo em instantes.";
      const saved = await localMentorMessageAppend({
        threadId: thread.id,
        role: "assistant",
        content: honest,
        kind: "briefing",
      });
      return {
        reply: honest,
        threadId: thread.id,
        messageId: saved.id,
        userMessageId: savedUser.id,
        mentorReaction: null,
      };
    }
    throw err;
  }
  let finalReply = reply.trim();

  // Process Flashcards
  const flashRegex = /\[FLASHCARD\]([\s\S]*?)\[\/FLASHCARD\]/g;
  let match;
  let createdCount = 0;
  while ((match = flashRegex.exec(finalReply)) !== null) {
    try {
      const data = JSON.parse(match[1]);
      if (data.front && data.back && data.disciplineId) {
        await localFlashcardCreate({
          disciplineId: Number(data.disciplineId),
          topicId: data.topicId ? Number(data.topicId) : undefined,
          front: data.front,
          back: data.back,
        });
        createdCount++;
      }
    } catch {}
  }

  // Process Reschedules
  const reschedRegex = /\[RESCHEDULE\]([\s\S]*?)\[\/RESCHEDULE\]/g;
  while ((match = reschedRegex.exec(finalReply)) !== null) {
    try {
      const data = JSON.parse(match[1]);
      if (data.topicId && data.newDate) {
        const rev = revisions.find(
          (r) =>
            r.topicId === Number(data.topicId) && !r.completed && !r.ignored,
        );
        if (rev)
          await db.revisions.update(rev.id, { scheduledDate: data.newDate });
      }
    } catch {}
  }

  // [REACT]emoji[/REACT]: reação do Mentor à fala recém-salva do aluno.
  // O bloco nunca aparece no texto visível; emoji fora da allowlist é
  // descartado em silêncio.
  const reactParsed = parseMentorReactBlocks(finalReply);
  finalReply = stripInventedVocative(
    reactParsed.text,
    mentorAddressFromFacts(durableFacts),
  )
    .replace(/\[FLASHCARD\][\s\S]*?\[\/FLASHCARD\]/g, "")
    .replace(/\[RESCHEDULE\][\s\S]*?\[\/RESCHEDULE\]/g, "")
    .trim();
  if (createdCount > 0)
    finalReply += `\n\n✨ *(Criei ${createdCount} flashcard${createdCount > 1 ? "s" : ""} para você!)*`;

  if (deterministicPrefix)
    finalReply = `${deterministicPrefix}\n\n${finalReply}`;
  const savedReply = await localMentorMessageAppend({
    threadId: thread.id,
    role: "assistant",
    content: finalReply,
  });

  if (reactParsed.emoji) {
    try {
      await setLocalMentorMessageReaction({
        messageId: savedUser.id,
        emoji: reactParsed.emoji,
        actor: "mentor",
      });
    } catch {}
  }

  // 6.10.0: no celular o mentor também aprende conversando. Mesmo caminho do
  // servidor: determinístico + 1 extração curta, com falha silenciosa.
  try {
    await localMentorMemoryExtract({
      apiKey: input.apiKey,
      provider: input.provider,
    });
  } catch {}

  return {
    reply: finalReply,
    threadId: thread.id,
    messageId: savedReply.id,
    userMessageId: savedUser.id,
    mentorReaction: reactParsed.emoji,
  };
}

export async function localGetWeakProfile(): Promise<{
  weakTopics: any[];
  weakDisciplines: any[];
}> {
  const [disciplines, topics, revisions, errors] = await Promise.all([
    localDisciplineList(),
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.revisions.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);

  const completedRevisions = revisions.filter((r) => r.completed);

  const weakTopics = topics
    .map((t) => {
      const perf = t.performance;
      const topicRevs = completedRevisions.filter((r) => r.topicId === t.id);
      const accuracy =
        perf && perf.questionsResolved > 0
          ? perf.correctCount / perf.questionsResolved
          : null;
      const topicErrors = errors.filter((e) => e.topicId === t.id);

      let score = 0;
      if (accuracy !== null) score += (1 - accuracy) * 50;
      score += Math.min(topicErrors.length * 5, 50);

      const disc = disciplines.find((d) => d.id === t.disciplineId);
      return {
        topicId: t.id,
        topicName: t.name,
        disciplineId: t.disciplineId,
        disciplineName: disc?.name ?? "—",
        disciplineColor: disc?.color ?? "#888",
        accuracy: accuracy !== null ? Math.round(accuracy * 100) : null,
        questionsResolved: perf?.questionsResolved ?? 0,
        errorCount: topicErrors.length,
        vulnerabilityScore: Math.round(score),
      };
    })
    .filter((t) => t.questionsResolved > 0 || t.errorCount > 0)
    .sort((a, b) => b.vulnerabilityScore - a.vulnerabilityScore);

  const weakDisciplines = disciplines
    .map((d) => {
      const dTopics = weakTopics.filter((t) => t.disciplineId === d.id);
      const avgScore =
        dTopics.length > 0
          ? dTopics.reduce((s, t) => s + t.vulnerabilityScore, 0) /
            dTopics.length
          : 0;
      return {
        disciplineId: d.id,
        name: d.name,
        color: d.color,
        avgVulnerabilityScore: Math.round(avgScore),
        topicCount: dTopics.length,
        topWorstTopics: dTopics.slice(0, 3),
      };
    })
    .sort((a, b) => b.avgVulnerabilityScore - a.avgVulnerabilityScore);

  return { weakTopics: weakTopics.slice(0, 20), weakDisciplines };
}

export async function localGetDailyBriefing(): Promise<{ briefing: string }> {
  const today = formatDateForDb(new Date());
  const [revisions, topics, stats, settings] = await Promise.all([
    db.revisions.where("scheduledDate").equals(today).toArray(),
    localTopicList(),
    localDashboardGetStats(),
    localAuthMe().then((u) => u?.settings as any),
  ]);

  const pending = revisions.filter((r) => !r.completed && !r.ignored);
  if (pending.length === 0)
    return {
      briefing:
        "Nenhuma revisão agendada para hoje. Aproveite para avançar na teoria ou resolver questões!",
    };

  const prompt = `Você é o Mentor SOE. Gere um briefing curto (máximo 4 parágrafos) e motivador para o aluno baseado nas revisões de hoje (${today}):
- Total de revisões: ${pending.length}
- Tópicos: ${pending
    .map((p) => topics.topics.find((t) => t.id === p.topicId)?.name)
    .slice(0, 5)
    .join(", ")}
- Performance geral: ${stats.overallAccuracy}%
Fale sobre a importância de manter a consistência e dê uma dica prática de estudo.`;

  const provider = settings?.aiProvider || "gemini";
  const apiKey = settings?.aiApiKey || "";

  if (!apiKey)
    return {
      briefing:
        "Configure sua API Key no Perfil para receber briefings personalizados via IA!",
    };

  const reply = await callAiProvider(provider as any, apiKey, prompt, 800);
  return { briefing: reply.trim() };
}

export async function localDiagnoseError(input: {
  statement: string;
  alternatives: { letter: string; text: string }[];
  userAnswer: string;
  correctAnswer: string;
  errorOrigin?: string;
  disciplineName: string;
  topicName: string;
  apiKey: string;
  provider: AiProvider;
}): Promise<any> {
  const chosenText =
    input.alternatives.find((a) => a.letter === input.userAnswer)?.text ?? "";
  const correctText =
    input.alternatives.find((a) => a.letter === input.correctAnswer)?.text ??
    "";

  const prompt = `Você é o Mentor SOE. O aluno acabou de errar uma questão. Dê um diagnóstico CIRÚRGICO.
Disciplina: ${input.disciplineName} | Tópico: ${input.topicName}
Questão: ${input.statement}
${input.alternatives.map((a) => `${a.letter}) ${a.text}`).join("\n")}
Aluno marcou: ${input.userAnswer}) ${chosenText}
Gabarito: ${input.correctAnswer}) ${correctText}
Tipo de erro: ${input.errorOrigin ?? "não classificado"}

Responda em JSON exato (sem markdown):
{
  "diagnosis": "2-3 linhas explicativas",
  "concept": "Conceito-chave em 1 linha",
  "rule": "Regra ou macete",
  "fixationQuestions": [
    {
      "statement": "pergunta 1",
      "alternatives": [{"letter": "A", "text": "..."}, {"letter": "B", "text": "..."}, {"letter": "C", "text": "..."}, {"letter": "D", "text": "..."}],
      "correctAnswer": "letra"
    }
  ]
}`;

  const reply = await callAiProvider(
    input.provider,
    input.apiKey,
    prompt,
    1200,
  );
  try {
    return extractJSON(reply);
  } catch {
    return { diagnosis: reply, concept: "", rule: "", fixationQuestions: [] };
  }
}

export async function localProcessText(input: {
  text: string;
  action: string;
  apiKey: string;
  provider: AiProvider;
}): Promise<{ result: string }> {
  const prompts: Record<string, string> = {
    summarize:
      "Resuma o seguinte texto de estudo de forma concisa e estruturada:",
    improve:
      "Melhore a escrita e clareza técnica deste resumo de estudos, mantendo o tom profissional:",
    explain: "Explique de forma didática e simples o seguinte conceito:",
    autocomplete:
      "Continue o raciocínio deste texto de forma lógica e informativa:",
  };
  const prompt = `${prompts[input.action] || "Analise o texto:"}\n\n${input.text}`;
  const result = await callAiProvider(input.provider, input.apiKey, prompt);
  return { result };
}

export async function localGenerateFlashcardsFromText(input: {
  text: string;
  disciplineId: number;
  topicId?: number;
  noteId?: number;
  apiKey: string;
  provider: AiProvider;
}): Promise<{ success: boolean; count: number }> {
  const prompt = `Gere flashcards (frente e verso) para o Anki baseado no texto de estudos abaixo.
Foque em conceitos-chave, definições e mnemônicos.
Responda APENAS em JSON no formato: [{"front": "...", "back": "..."}]

TEXTO:
${input.text}`;

  const reply = await callAiProvider(
    input.provider,
    input.apiKey,
    prompt,
    1500,
  );
  const cards = extractJSON(reply);
  if (!Array.isArray(cards))
    throw new Error("IA não gerou uma lista de cards.");

  for (const c of cards) {
    await localFlashcardCreate({
      disciplineId: input.disciplineId,
      topicId: input.topicId,
      noteId: input.noteId,
      front: c.front,
      back: c.back,
    });
  }
  return { success: true, count: cards.length };
}

export async function localGetConceptConfusions(): Promise<ConceptConfusion[]> {
  return db.conceptConfusions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .reverse()
    .sortBy("lastDetectedAt");
}

export async function localSaveConceptConfusion(
  input: Partial<ConceptConfusion>,
): Promise<{ success: boolean }> {
  const existing = await db.conceptConfusions
    .where({
      userId: LOCAL_USER_ID,
      conceptA: input.conceptA,
      conceptB: input.conceptB,
    })
    .first();

  if (existing) {
    await db.conceptConfusions.update(existing.id, {
      count: (existing.count || 0) + 1,
      lastDetectedAt: now(),
      explanation: input.explanation || existing.explanation,
    });
  } else {
    const c = await getCounters();
    const id = c.conceptConfusions + 1;
    await db.conceptConfusions.add({
      id,
      userId: LOCAL_USER_ID,
      disciplineId: input.disciplineId,
      discipline: input.discipline,
      conceptA: input.conceptA!,
      conceptB: input.conceptB!,
      explanation: input.explanation || "",
      count: 1,
      lastDetectedAt: now(),
    });
    await db.counters.put({ key: "conceptConfusions", value: id });
  }
  return { success: true };
}

export async function localEssayList(
  disciplineId?: number,
): Promise<(Essay & { id: number })[]> {
  let list = await db.essays.where("userId").equals(LOCAL_USER_ID).toArray();
  if (disciplineId) {
    list = list.filter((e) => e.disciplineId === disciplineId);
  }
  return list.sort((a, b) =>
    (b.createdAt || "").localeCompare(a.createdAt || ""),
  ) as (Essay & { id: number })[];
}

export async function localEssaySave(input: {
  disciplineId: number;
  topicId?: number;
  title: string;
  banca: string;
  transcription?: string;
  originalImage?: string;
  correction?: any;
  status?: "draft" | "pending" | "corrected";
}): Promise<{ id: number }> {
  const id = await incCounter("essays");
  const record: Essay & { id: number } = {
    id,
    userId: LOCAL_USER_ID,
    disciplineId: input.disciplineId,
    topicId: input.topicId,
    title: input.title,
    banca: input.banca,
    transcription: input.transcription || "",
    originalImage: input.originalImage,
    correction: input.correction,
    status: input.status || "draft",
    submittedAt:
      input.status && input.status !== "draft" && input.transcription?.trim()
        ? now()
        : undefined,
    createdAt: now(),
    updatedAt: now(),
  };
  await db.essays.put(record);
  return { id };
}

export async function localEssayUpdate(
  id: number,
  data: Partial<Essay>,
): Promise<Essay | null> {
  return db.transaction("rw", db.essays, async () => {
    const current = await db.essays.get(id);
    if (current?.userId !== LOCAL_USER_ID) return null;
    const next = { ...current, ...data, updatedAt: now() };
    if (
      current.status === "draft" &&
      next.status !== "draft" &&
      next.transcription?.trim()
    )
      next.submittedAt = next.updatedAt;
    await db.essays.put(next);
    return next;
  });
}

export async function localEssayDelete(
  id: number,
): Promise<{ success: boolean }> {
  await db.essays.delete(id);
  return { success: true };
}

/** Tendência por disciplina (últimos 7 dias vs 30 dias anteriores). */
export async function localStudyAttemptTrends(): Promise<{
  trends: ReturnType<typeof computeDisciplineTrends>;
  totalAttempts: number;
  windowDays: number;
  baselineDays: number;
}> {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const attempts = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const disciplines = await localDisciplineList();
  const { topics } = await localTopicList({});
  return {
    trends: computeDisciplineTrends(
      attempts,
      disciplines.map((d) => ({ id: d.id, name: d.name })),
      topics.map((t: any) => ({ id: t.id, disciplineId: t.disciplineId })),
    ),
    totalAttempts: attempts.length,
    windowDays: 7,
    baselineDays: 30,
  };
}

/** Flashcards de lei seca a partir dos erros (um por erro, sem duplicar). */
export async function localGenerateFlashcardsFromErrors(input?: {
  errorIds?: number[];
}): Promise<{ created: number; skipped: number; total: number }> {
  const errors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const selected = errors.filter(
    (error: any) =>
      !input?.errorIds ||
      input.errorIds.length === 0 ||
      input.errorIds.includes(error.id),
  );
  const cards = await db.flashcards
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const already = new Set(
    cards
      .map((card: any) => card.sourceErrorId)
      .filter((value: any) => typeof value === "number"),
  );
  let created = 0;
  let skipped = 0;
  for (const error of selected as any[]) {
    if (already.has(error.id)) {
      skipped += 1;
      continue;
    }
    const front = String(error.statement || "")
      .replace(/\s+/g, " ")
      .slice(0, 400);
    const parts: string[] = [];
    if (error.correctAnswer)
      parts.push(`Resposta correta: ${error.correctAnswer}`);
    if (error.userAnswer) parts.push(`Você marcou: ${error.userAnswer}`);
    const explanation =
      error.resolution || error.supportText || error.aiAnalysis;
    if (explanation) parts.push(String(explanation).slice(0, 900));
    const back = parts.join("\n\n") || "Reveja o enunciado e a resolução.";
    await localFlashcardCreate({
      disciplineId: error.disciplineId,
      topicId: error.topicId,
      front: front || `Erro #${error.id}`,
      back,
    });
    const last = await db.flashcards.orderBy("id").last();
    if (last) {
      await db.flashcards.update(last.id, { sourceErrorId: error.id } as any);
    }
    already.add(error.id);
    created += 1;
  }
  return { created, skipped, total: selected.length };
}

async function localEditalState(): Promise<{
  settings: Record<string, any>;
  exams: any[];
  activeExamId: string | null;
  rows: any[];
}> {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const exams = Array.isArray(settings.exams) ? settings.exams : [];
  const activeExamId =
    exams.find((exam: any) => exam.id === settings.activeExamId)?.id ??
    exams[0]?.id ??
    null;
  const active = exams.find((exam: any) => exam.id === activeExamId);
  const rows =
    active && Array.isArray(active.editalRows)
      ? active.editalRows
      : Array.isArray(settings.editalRows)
        ? settings.editalRows
        : [];
  return { settings, exams, activeExamId, rows };
}

export async function localEditalOverview() {
  const state = await localEditalState();
  return {
    activeExamId: state.activeExamId,
    rows: state.rows,
    exams: state.exams.map((exam: any) => {
      const rows = Array.isArray(exam.editalRows) ? exam.editalRows : [];
      return {
        id: exam.id,
        name: exam.name,
        date: exam.date,
        rows: rows.length,
        linkedRows: rows.filter(
          (row: any) => Array.isArray(row.topicIds) && row.topicIds.length > 0,
        ).length,
        active: exam.id === state.activeExamId,
      };
    }),
    cadernos: [] as any[],
  };
}

export async function localEditalSetActiveExam(input: { examId: string }) {
  await localUpdateSettings({ activeExamId: input.examId });
  return { success: true, activeExamId: input.examId };
}

async function localPatchEditalRows(
  patch: (rows: any[]) => any[],
): Promise<number> {
  const state = await localEditalState();
  const nextRows = patch(state.rows);
  const exams = [...state.exams];
  if (state.activeExamId && exams.length > 0) {
    const index = exams.findIndex(
      (exam: any) => exam.id === state.activeExamId,
    );
    if (index >= 0) exams[index] = { ...exams[index], editalRows: nextRows };
    await localUpdateSettings({ exams });
  } else {
    await localUpdateSettings({ editalRows: nextRows });
  }
  return nextRows.length;
}

export async function localEditalCoverage() {
  const state = await localEditalState();
  const disciplines = await localDisciplineList();
  const { topics } = await localTopicList({});
  const coverage = computeEditalCoverage(
    state.rows as any,
    topics as any,
    disciplines.map((discipline) => ({
      id: discipline.id,
      name: discipline.name,
    })),
  );
  return {
    ...coverage,
    activeExamId: state.activeExamId,
    exams: (await localEditalOverview()).exams,
    cadernos: [] as any[],
    rows: state.rows,
  };
}

export async function localEditalSuggestLinks(input?: {
  apply?: boolean;
  threshold?: number;
}) {
  const state = await localEditalState();
  const disciplines = await localDisciplineList();
  const { topics } = await localTopicList({});
  const suggestions = suggestTopicLinks(
    state.rows as any,
    topics as any,
    disciplines.map((discipline) => ({
      id: discipline.id,
      name: discipline.name,
    })),
    { threshold: input?.threshold ?? 0.45 },
  );
  const linked = suggestions.filter((item) => item.topicIds.length > 0);
  let applied = 0;
  if (input?.apply && linked.length > 0) {
    const byId = new Map(
      linked.map((item) => [item.rowId, item.topicIds] as const),
    );
    await localPatchEditalRows((rows) =>
      rows.map((row) =>
        byId.has(row.id) ? { ...row, topicIds: byId.get(row.id) } : row,
      ),
    );
    applied = linked.length;
  }
  return {
    suggestions: suggestions.slice(0, 300),
    matched: linked.length,
    total: suggestions.length,
    applied,
  };
}

export async function localEditalLinkRow(input: {
  rowId: string;
  topicIds: number[];
}) {
  let changed = 0;
  await localPatchEditalRows((rows) =>
    rows.map((row) => {
      if (row.id !== input.rowId) return row;
      changed += 1;
      return { ...row, topicIds: input.topicIds };
    }),
  );
  return { success: true, changed };
}

// O Android grava as tentativas em `settings.questionAttempts` do IndexedDB.
// Estas funções espelham o formato do servidor (browser.liveActivity,
// browser.addManualAnswer, browser.undoLastAnswer) para a Sessão Guiada funcionar sem
// rede. O que depende de IA (classificação pendente) fica desabilitado com
// mensagem clara — nunca quebra a tela.

type LocalAttempt = {
  id: string;
  topicId?: number | null;
  disciplineId?: number;
  correct?: boolean;
  answered?: boolean;
  createdAt?: string;
  source?: string;
  questionId?: string;
  pendingClassification?: unknown;
  context?: QuestionAttempt["context"];
};

async function localAttempts(): Promise<LocalAttempt[]> {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  return Array.isArray(settings.questionAttempts)
    ? (settings.questionAttempts as LocalAttempt[])
    : [];
}

export async function localBrowserLiveActivity(input: {
  since: string;
  until?: string;
  limit?: number;
}): Promise<{
  since: string;
  until: string;
  count: number;
  correct: number;
  errors: number;
  pending: number;
  items: Array<Record<string, unknown>>;
  attempts: Array<{
    id: string;
    at: string;
    topicId: number | null;
    correct: boolean;
    source: string;
    answered?: boolean;
  }>;
  lastCaptureAt: string | null;
  autoCompleted: never[];
  theorySuggestion: null;
  autoCompleteThreshold: number;
  offline: true;
}> {
  const sinceMs = Date.parse(input.since);
  const untilMs = input.until ? Date.parse(input.until) : Date.now();
  const safeSince = Number.isFinite(sinceMs) ? sinceMs : 0;
  const safeUntil = Number.isFinite(untilMs) ? untilMs : Date.now();
  const all = await localAttempts();
  const inWindow = all.filter((attempt) => {
    if (attempt.source === "base") return false;
    const at = Date.parse(String(attempt.createdAt || ""));
    return Number.isFinite(at) && at >= safeSince && at <= safeUntil;
  });

  const { topics } = await localTopicList();
  const topicById = new Map(topics.map((topic: any) => [topic.id, topic]));
  const limit = Math.max(1, input.limit || 8);

  return {
    since: new Date(safeSince).toISOString(),
    until: new Date(safeUntil).toISOString(),
    count: inWindow.length,
    correct: inWindow.filter((attempt) => !!attempt.correct).length,
    errors: inWindow.filter((attempt) => !attempt.correct).length,
    pending: inWindow.filter((attempt) => !!attempt.pendingClassification)
      .length,
    items: inWindow.slice(-limit).map((attempt) => ({
      id: String(attempt.id),
      at: String(attempt.createdAt || ""),
      questionId: attempt.questionId,
      correct: !!attempt.correct,
      source: attempt.source || "manual",
      topicId: attempt.topicId ?? null,
      topicName: attempt.topicId
        ? topicById.get(attempt.topicId)?.name
        : undefined,
      pending: !!attempt.pendingClassification,
    })),
    attempts: inWindow.map((attempt) => ({
      answered: attempt.answered !== false,
      id: String(attempt.id),
      at: String(attempt.createdAt || ""),
      topicId: attempt.topicId ?? null,
      correct: !!attempt.correct,
      source: attempt.source || "manual",
    })),
    lastCaptureAt:
      inWindow.length > 0
        ? String(inWindow[inWindow.length - 1].createdAt || "")
        : null,
    autoCompleted: [],
    theorySuggestion: null,
    autoCompleteThreshold: 0,
    offline: true,
  };
}

export async function localBrowserAddManualAnswer(input: {
  correct: boolean;
  topicId?: number | null;
}): Promise<{
  ok: boolean;
  attemptId?: string;
  topicId?: number;
  message?: string;
}> {
  const { topics } = await localTopicList();
  const topic = topics.find(
    (item: any) => item.id === Number(input.topicId),
  ) as any | undefined;
  if (!topic) {
    return { ok: false, message: "Escolha o tópico da sessão para registrar." };
  }
  const attempt = await localRecordQuestionAttempt({
    topicId: topic.id,
    disciplineId: topic.disciplineId,
    answered: true,
    correct: !!input.correct,
    confidence: null,
    confidencePhase: null,
    source: "manual",
  });
  const prevCorrect = topic.performance?.correctCount ?? 0;
  const prevErrors = topic.performance?.errorCount ?? 0;
  await localTopicSetPerformance({
    topicId: topic.id,
    correctCount: prevCorrect + (input.correct ? 1 : 0),
    errorCount: prevErrors + (input.correct ? 0 : 1),
  });
  return {
    ok: true,
    attemptId: String((attempt as any)?.id || ""),
    topicId: topic.id,
  };
}

export async function localBrowserUndoLastAnswer(input: {
  since: string;
}): Promise<{
  ok: boolean;
  undone?: { id: string; topicId: number | null; correct: boolean };
  message?: string;
}> {
  const user = await db.users.get(LOCAL_USER_ID);
  if (!user) return { ok: false, message: "Usuário local não encontrado." };
  const settings = (user.settings || {}) as Record<string, any>;
  const attempts: LocalAttempt[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const sinceMs = Date.parse(input.since);
  const candidates = attempts.filter((attempt) => {
    const at = Date.parse(String(attempt.createdAt || ""));
    if (!Number.isFinite(at)) return false;
    if (Number.isFinite(sinceMs) && at < sinceMs) return false;
    return attempt.source !== "simulado" && attempt.source !== "base";
  });
  const last = candidates[candidates.length - 1];
  if (!last) return { ok: false, message: "Nenhuma resposta para desfazer." };

  await db.users.update(LOCAL_USER_ID, {
    settings: {
      ...settings,
      questionAttempts: attempts.filter((attempt) => attempt.id !== last.id),
    },
  } as any);

  if (last.topicId) {
    const { topics } = await localTopicList();
    const topic = topics.find((item: any) => item.id === last.topicId) as any;
    if (topic) {
      const source =
        last.source === "base" ||
        last.source === "manual" ||
        last.source === "simulado"
          ? last.source
          : "browser";
      const applied = applyPerformanceDelta(
        topic.performance,
        source,
        last.correct ? -1 : 0,
        last.correct ? 0 : -1,
      );
      await localTopicSetPerformance({
        topicId: topic.id,
        correctCount: applied.correctCount,
        errorCount: applied.errorCount,
        bySource: applied.bySource,
        browserAbsolute: applied.browserAbsolute,
      });
    }
  }

  return {
    ok: true,
    undone: {
      id: String(last.id),
      topicId: last.topicId ?? null,
      correct: !!last.correct,
    },
  };
}

/** Offline não classifica rótulo do Browser: a decisão exige o servidor/IA. */
export async function localBrowserPendingClassifications(): Promise<{
  groups: never[];
  total: number;
  offlineMessage: string;
}> {
  return {
    groups: [],
    total: 0,
    offlineMessage:
      "Classificação pendente do Browser exige o SOE online (IA e disciplinas do servidor).",
  };
}

export async function localBrowserResolvePending(_input?: unknown): Promise<{
  ok: false;
  updated: 0;
  topicId: null;
  message: string;
}> {
  return {
    ok: false,
    updated: 0,
    topicId: null,
    message:
      "Classificar rótulo do Browser exige o SOE online. No celular, use +Acertei/+Errei para o tópico da sessão.",
  };
}

/**
 * Paridade offline do Caderno Vivo.
 *
 * O que dá para fazer sem servidor: ler e apagar documentos já indexados, e
 * ler/criar o que é dado do aluno (analogias, micro-mundos, aulas). O que NÃO
 * dá: extrair texto de PDF e gerar com IA — os dois dependem do servidor e
 * respondem com uma frase clara em vez de "procedimento não implementado".
 */

type LocalLearningDocMeta = {
  id: string;
  title: string;
  pages: number;
  sections: number;
  createdAt: string;
  lastOpenedAt?: string;
};

function settingsList<T>(u: User, key: string): T[] {
  const raw = (u.settings as Record<string, unknown>)[key];
  return Array.isArray(raw) ? (raw as T[]) : [];
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  const u = await ensureLocalUser();
  const settings = { ...(u.settings as Record<string, unknown>), [key]: value };
  await db.users.update(LOCAL_USER_ID, { settings, updatedAt: now() });
}

export async function localLearningList(): Promise<LocalLearningDocMeta[]> {
  const u = await ensureLocalUser();
  const legacy = settingsList<LocalLearningDocMeta>(u, "learningDocs");
  // v6.9.10: o PDF importado no celular fica na tabela `learningDocs` (com o
  // texto das seções). Os metadados antigos, que apontavam para o servidor,
  // continuam listados para não sumirem da tela.
  const rows = await db.learningDocs
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const fromDevice: LocalLearningDocMeta[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    pages: row.pages,
    sections: row.sections,
    createdAt: row.createdAt,
  }));
  const seen = new Set(fromDevice.map((doc) => doc.id));
  return [...fromDevice, ...legacy.filter((doc) => !seen.has(doc.id))];
}

/**
 * Abre o documento no aparelho (v6.9.10). Antes isto lançava erro: o texto do
 * PDF só existia no servidor, então o modo leitura não funcionava no APK.
 */
export async function localLearningGet(input?: { docId?: string }): Promise<{
  id: string;
  title: string;
  pages: number;
  sections: number;
  createdAt: string;
  sectionsData: any[];
}> {
  const docId = String(input?.docId || "");
  const row = docId ? await db.learningDocs.get(docId) : undefined;
  if (!row) {
    throw new Error("Documento não encontrado neste aparelho.");
  }
  await db.learningDocs.update(docId, { lastOpenedAt: now() });
  return {
    id: row.id,
    title: row.title,
    pages: row.pages,
    sections: row.sections,
    createdAt: row.createdAt,
    sectionsData: row.sectionsData || [],
  };
}

export async function localLearningRemove(input: {
  docId: string;
}): Promise<{ success: boolean }> {
  const u = await ensureLocalUser();
  const docs = settingsList<LocalLearningDocMeta>(u, "learningDocs").filter(
    (doc) => doc.id !== input.docId,
  );
  await writeSetting("learningDocs", docs);
  await db.learningDocs.delete(input.docId);
  return { success: true };
}

/**
 * Importa o PDF no próprio aparelho (v6.9.10).
 *
 * Antes lançava erro e o botão de upload não fazia nada no APK. A extração roda
 * no WebView com o pdf.js e a divisão em seções é a mesma do servidor
 * (`shared/pdfSections`), então o texto fica no celular e o modo leitura abre
 * sem internet.
 */
export async function localLearningImportPdf(input: {
  base64: string;
  fileName?: string;
}): Promise<LocalLearningDocMeta> {
  if (!input?.base64 || input.base64.length < 20) {
    throw new Error("Arquivo vazio.");
  }
  const { extractPdfOnDevice } = await import("./pdfText");
  const parsed = await extractPdfOnDevice(input.base64, input.fileName);
  if (!parsed.sections.length) {
    throw new Error("Não encontrei texto para dividir em seções neste PDF.");
  }
  const stamp = now();
  const id = `doc-${stamp.replace(/[^0-9]/g, "").slice(0, 14)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  const title =
    parsed.title || (input.fileName || "Documento").replace(/\.pdf$/i, "");
  const meta: LocalLearningDocMeta = {
    id,
    title,
    pages: parsed.pages,
    sections: parsed.sections.length,
    createdAt: stamp,
  };
  await db.learningDocs.put({
    ...meta,
    userId: LOCAL_USER_ID,
    sectionsData: parsed.sections,
  });
  return meta;
}

/**
 * Registra a sessão do SOE no aparelho.
 *
 * Faltava no APK: `study.recordSession` não tinha versão offline, então o
 * fechamento da sessão dava erro e NENHUMA sessão entrava no histórico — o app
 * "não contabilizava" as questões resolvidas no próprio SOE.
 */
export async function localStudyRecordSession(input: {
  startedAt: string;
  endedAt: string;
  minutes: number;
  accuracy: number;
  questions: number;
  correct: number;
  topicId?: number;
  topicName?: string;
  disciplineId?: number;
  blockId?: string;
  revisionCompleted?: boolean;
}): Promise<{ success: true }> {
  await ensureLocalUser();
  await db.transaction("rw", db.users, async () => {
    const u = (await db.users.get(LOCAL_USER_ID))!;
    const existing = settingsList<
      NonNullable<UserSettings["studySessionLog"]>[number]
    >(u, "studySessionLog");
    if (
      input.startedAt &&
      existing.some(
        (row) =>
          row.startedAt === input.startedAt &&
          row.topicId === input.topicId &&
          row.blockId === input.blockId,
      )
    )
      return;
    const started = new Date(input.startedAt);
    const validStart = !Number.isNaN(started.getTime());
    const log = settingsList<Record<string, unknown>>(u, "studySessionLog");
    const entry = {
      date: validStart ? localDayISO(started) : localDayISO(),
      hourStart: validStart ? started.getHours() : 0,
      durationMin: Math.max(0, Math.round(Number(input.minutes) || 0)),
      accuracy: Math.max(0, Math.min(1, (Number(input.accuracy) || 0) / 100)),
      disciplineId: input.disciplineId,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      topicId: input.topicId,
      topicName: input.topicName,
      blockId: input.blockId,
      questions: Math.max(0, Math.round(Number(input.questions) || 0)),
      correct: Math.max(0, Math.round(Number(input.correct) || 0)),
      revisionCompleted: input.revisionCompleted,
    };

    const events = settingsList<Record<string, unknown>>(u, "studyEvents");
    const id = `guided-${input.startedAt}-${input.topicId ?? "geral"}`;
    const event = {
      id,
      type: "session",
      occurredAt: input.endedAt,
      title: input.topicName ? `Sessão: ${input.topicName}` : "Sessão guiada",
      detail: `${entry.durationMin} min · ${entry.correct}/${entry.questions} acertos`,
      topicId: input.topicId,
      disciplineId: input.disciplineId,
      topicName: input.topicName,
      minutes: entry.durationMin,
      source: "guided",
    };
    await db.users.update(LOCAL_USER_ID, {
      settings: {
        ...u.settings,
        studySessionLog: [...log, entry].slice(-500),
        studyEvents: events.some((row) => row.id === id)
          ? events
          : [...events, event].slice(-5000),
      },
    });
  });
  return { success: true };
}

/** Histórico de sessões no perfil local do Android. */
export async function localStudyRecentSessions(input?: { limit?: number; since?: string; until?: string }) {
  const user = await ensureLocalUser();
  const limit = Math.max(1, Math.min(500, Math.floor(input?.limit ?? 20)));
  return recentSessionsWithBank(
    settingsList(user, "studySessionLog"),
    settingsList<QuestionAttempt>(user, "questionAttempts").filter(localAttemptOwner),
    limit,
    input,
  );
}

/**
 * Retrato do domínio por tópico, igual ao do servidor (`getMasterySnapshot`).
 * O relatório da sessão compara o antes e o depois; sem isto o APK mostrava
 * "nenhuma questão nova" mesmo tendo respondido.
 */
export async function localStudyMasterySnapshot(): Promise<
  Array<{
    topicId: number;
    topicName: string;
    disciplineName: string;
    resolved: number;
    correct: number;
    readiness: number;
  }>
> {
  const [disciplines, topicsResult] = await Promise.all([
    localDisciplineList(),
    localTopicList(),
  ]);
  return topicsResult.topics.map((topic: any) => {
    const discipline = disciplines.find(
      (item) => item.id === topic.disciplineId,
    );
    const resolved = Number(topic.performance?.questionsResolved) || 0;
    const correct = Number(topic.performance?.correctCount) || 0;
    const accuracy = resolved > 0 ? Math.round((correct / resolved) * 100) : 0;
    return {
      topicId: topic.id,
      topicName: topic.name,
      disciplineName: discipline?.name || "Disciplina",
      resolved,
      correct,
      readiness: Math.min(
        100,
        Math.round(accuracy * 0.7 + Math.min(100, (resolved / 20) * 100) * 0.3),
      ),
    };
  });
}

export async function localLearningAnalogies(input?: {
  topicName?: string;
}): Promise<Array<Record<string, unknown>>> {
  const u = await ensureLocalUser();
  const key = String(input?.topicName ?? "")
    .trim()
    .toLowerCase();
  return settingsList<Record<string, unknown>>(u, "topicAnalogies")
    .filter(
      (item) =>
        !key ||
        String(item.topicName ?? "")
          .trim()
          .toLowerCase() === key,
    )
    .reverse();
}

export async function localLearningSaveAnalogy(
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const u = await ensureLocalUser();
  const list = settingsList<Record<string, unknown>>(u, "topicAnalogies");
  const record = {
    ...input,
    id:
      input.id || `ana-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    chosenAt: input.chosenAt || now(),
  };
  await writeSetting("topicAnalogies", [...list, record].slice(-200));
  return record;
}

export async function localLearningMicroWorlds(input?: {
  topicName?: string;
}): Promise<Array<Record<string, unknown>>> {
  const u = await ensureLocalUser();
  const key = String(input?.topicName ?? "")
    .trim()
    .toLowerCase();
  return settingsList<Record<string, unknown>>(u, "microWorlds")
    .filter(
      (item) =>
        !key ||
        String(item.topicName ?? "")
          .trim()
          .toLowerCase() === key,
    )
    .reverse();
}

export async function localLearningSaveMicroWorld(
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const u = await ensureLocalUser();
  const key = String(input.topicName ?? "")
    .trim()
    .toLowerCase();
  const list = settingsList<Record<string, unknown>>(u, "microWorlds").filter(
    (item) =>
      String(item.topicName ?? "")
        .trim()
        .toLowerCase() !== key,
  );
  const record = {
    ...input,
    id: `mw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now(),
  };
  await writeSetting("microWorlds", [...list, record].slice(-50));
  return record;
}

export async function localLearningLessons(input?: {
  topicName?: string;
}): Promise<SavedLesson[]> {
  const u = await ensureLocalUser();
  return lessonsForTopic(
    settingsList<SavedLesson>(u, "topicLessons"),
    input?.topicName,
  );
}

export async function localLearningSaveLesson(
  input: Omit<SavedLesson, "id" | "createdAt">,
): Promise<SavedLesson> {
  const u = await ensureLocalUser();
  const record: SavedLesson = {
    ...input,
    id: `aula-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now(),
  };
  const next = upsertLesson(
    settingsList<SavedLesson>(u, "topicLessons"),
    record,
    { perTopic: MAX_TOPIC_LESSON_VERSIONS, total: MAX_LESSONS },
  );
  await writeSetting("topicLessons", next);
  return record;
}

export async function localLearningDeleteLesson(input: {
  lessonId: string;
}): Promise<{ success: boolean }> {
  const u = await ensureLocalUser();
  const current = settingsList<SavedLesson>(u, "topicLessons");
  const next = deleteLessonFrom(current, input.lessonId);
  if (next.length === current.length) {
    throw new Error("Aula não encontrada (ela já foi apagada?).");
  }
  await writeSetting("topicLessons", next);
  return { success: true };
}

/** Mesmo id de evento do servidor: um por (tópico, dia). */
function lessonEventId(topicName: string, day: string): string {
  const slug = String(topicName || "topico")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `lesson-${slug || "topico"}-${day}`;
}

export async function localLessonStudiedToday(input: {
  topicName: string;
}): Promise<{ date: string; studied: boolean }> {
  const u = await ensureLocalUser();
  // v6.9.12 (B): "hoje" é o dia local, não o UTC do timestamp.
  const day = localDayFrom(now()) || localDayISO();
  const id = lessonEventId(input.topicName, day);
  const events = settingsList<{ id?: string }>(u, "studyEvents");
  return { date: day, studied: events.some((event) => event.id === id) };
}

export async function localMarkLessonStudied(input: {
  topicName: string;
  topicId?: number;
}): Promise<{ date: string; recorded: boolean }> {
  const u = await ensureLocalUser();
  const occurredAt = now();
  const day = localDayFrom(occurredAt) || localDayISO();
  const id = lessonEventId(input.topicName, day);
  const events = settingsList<Record<string, unknown>>(u, "studyEvents");
  if (events.some((event) => event.id === id)) {
    return { date: day, recorded: false };
  }
  const event = {
    id,
    type: "lesson",
    occurredAt,
    title: `Aula interativa estudada: ${input.topicName}`,
    detail: "Animação concluída e pergunta de verificação respondida",
    topicId: input.topicId,
    topicName: input.topicName,
    source: "lesson",
  };
  await writeSetting("studyEvents", [...events, event].slice(-5000));
  return { date: day, recorded: true };
}

/** Gerar com IA depende do servidor: no APK a resposta diz isso, sem mentir. */
export function localStartGeneration(): never {
  throw new Error(
    "Gerar com IA precisa do SOE no computador (ou do servidor na rede). As aulas e micro-mundos já salvos abrem no celular.",
  );
}

export function localGenerationStatus(): never {
  throw new Error(
    "Geração em andamento só existe com o servidor ligado. Abra o SOE no computador para gerar.",
  );
}

export function localCancelGeneration(): never {
  throw new Error(
    "Não há geração para cancelar no celular: a geração roda no servidor.",
  );
}

// As mesmas funções puras de `shared/` rodam sobre o IndexedDB: o APK não pode
// mostrar um número diferente do desktop para o mesmo dado.

export async function localStudyCalibration() {
  const attempts = await localAttempts();
  const disciplines = await localDisciplineList();
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const graded = (attempts as any[]).filter(
    (attempt) => attempt.context !== "pretest",
  );
  const summary = summarizeCalibration(graded as any);
  const judged = (
    Array.isArray(settings.accuracyPredictions)
      ? settings.accuracyPredictions
      : []
  ).filter((item: any) => typeof item?.actualPct === "number");
  const forecastRecords = judged.filter(
    (item: any) => (item.kind ?? "forecast") === "forecast",
  );
  const predictionRecords = forecastRecords.map((item: any) => ({
    predictedPct: item.predictedPct,
    actualPct: item.actualPct as number,
  }));
  return {
    ...summary,
    advice: calibrationAdvice(summary),
    byDiscipline: summarizeCalibrationByDiscipline(
      graded as any,
      disciplines.map((discipline) => ({
        id: discipline.id,
        name: discipline.name,
      })),
      5,
    ),
    predictions: summarizePredictions(predictionRecords),
    predictionCurve: calibrationCurve(predictionRecords),
    brier:
      predictionRecords.length > 0
        ? Number(
            (
              predictionRecords.reduce(
                (sum: number, item: any) =>
                  sum + (item.predictedPct / 100 - item.actualPct / 100) ** 2,
                0,
              ) / predictionRecords.length
            ).toFixed(3),
          )
        : null,
    threeWay: summarizeThreeWayCalibration(
      judged.map((item: any) => ({
        kind: item.kind,
        predictedPct: item.predictedPct,
        actualPct: item.actualPct,
      })),
    ),
    mockPredictions: summarizeMockExamPredictions(
      Array.isArray(settings.accuracyPredictions)
        ? settings.accuracyPredictions
        : [],
    ),
    generatedAt: now(),
  };
}

/** Monta o deck Lei seca no APK (mesmas regras e mesmas origens). */
export async function localBuildLeiSeca(input?: {
  topicIds?: number[];
}): Promise<{
  created: number;
  skipped: number;
  total: number;
  candidates: any[];
}> {
  const [disciplines, topics, errors, notes, cards] = await Promise.all([
    db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.notes.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.flashcards.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);

  const built = buildLeiSecaCards({
    disciplines: disciplines as any,
    topics: topics as any,
    errors: errors as any,
    notes: notes as any,
    topicIds: input?.topicIds,
  });

  const existing = new Set<string>();
  for (const card of cards as any[]) {
    if (card.sourceErrorId) existing.add(`err:${card.sourceErrorId}`);
    if (card.noteId) existing.add(`note:${card.noteId}`);
    if (card.sourceNoteKey) existing.add(`key:${card.sourceNoteKey}`);
  }

  let created = 0;
  let skipped = 0;
  const today = formatDateForDb(new Date());
  for (const draft of built.cards) {
    const key = draft.sourceErrorId
      ? `err:${draft.sourceErrorId}`
      : draft.noteId
        ? `note:${draft.noteId}`
        : draft.sourceNoteKey
          ? `key:${draft.sourceNoteKey}`
          : "";
    if (!key || existing.has(key)) {
      skipped += 1;
      continue;
    }
    const id = await incCounter("flashcards");
    const card: Flashcard & {
      deck?: string;
      sourceErrorId?: number;
      sourceNoteKey?: string;
    } = {
      id,
      userId: LOCAL_USER_ID,
      disciplineId: draft.disciplineId,
      topicId: draft.topicId,
      noteId: draft.noteId,
      front: draft.front,
      back: draft.back,
      interval: 1,
      easeFactor: 2.5,
      repetitions: 0,
      nextReviewDate: today,
      deck: draft.deck,
      sourceErrorId: draft.sourceErrorId,
      sourceNoteKey: draft.sourceNoteKey,
      createdAt: now(),
      updatedAt: now(),
    };
    await db.flashcards.add(card as any);
    existing.add(key);
    created += 1;
  }

  return {
    created,
    skipped,
    total: built.cards.length,
    candidates: built.candidates.slice(0, 20),
  };
}

export async function localLeiSecaToday() {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const cards = await db.flashcards
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const today = formatDateForDb(new Date());
  const cap = resolveDailyCap(settings.leiSecaDailyCap);
  const summary = summarizeLeiSecaDeck(cards as any, today, cap);
  const batch = selectLeiSecaToday(cards as any, today, cap);
  return {
    cards: batch,
    total: summary.total,
    dueToday: summary.dueToday,
    cap,
    candidates: [] as any[],
  };
}

/** Prévia da consolidação no APK: só leitura. */
export async function localDisciplineConsolidationPreview() {
  const [disciplines, topics] = await Promise.all([
    db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);
  const overview = summarizeDuplicates(disciplines as any);
  const topicCount = (disciplineId: number) =>
    topics.filter((topic) => topic.disciplineId === disciplineId).length;
  const groups = overview.groups.map((group) => {
    const sources = group.sources.map((source) => ({
      ...source,
      topics: topicCount(source.id),
    }));
    return {
      key: group.key,
      targetId: group.suggestedTarget.id,
      targetName: group.suggestedTarget.name,
      targetQuestions: group.suggestedTarget.questions,
      sources,
      topics: sources.reduce((sum, source) => sum + source.topics, 0),
      questions: sources.reduce((sum, source) => sum + source.questions, 0),
    };
  });
  return {
    groups,
    disciplinesBefore: overview.disciplinesBefore,
    disciplinesAfter: overview.disciplinesAfter,
    totalTopics: groups.reduce((sum, group) => sum + group.topics, 0),
    questionsMoved: groups.reduce((sum, group) => sum + group.questions, 0),
  };
}

/**
 * Consolidação no modo offline. A mescla completa (backup em arquivo) vive no
 * servidor; aqui o IndexedDB é local e o backup é o export do próprio app, por
 * isso a operação é recusada com a explicação em vez de mesclar sem rede.
 */
export function localConsolidateDisciplines(): never {
  throw new Error(
    "Consolidar duplicadas move tópicos, revisões, erros e flashcards com backup automático: faça no SOE do computador. A prévia e o alerta de duplicadas aparecem aqui no celular.",
  );
}

// v6.9.11 — paridade offline (A1, A2, B1, B4, B6, B7, C4)

/** Paridade offline do guard de espaçamento (backup = export local do usuário). */
export async function localApplySpacingGuard(input?: {
  today?: string;
  minGapDays?: number;
}): Promise<{
  moved: number;
  minGapDays: number;
  backup: string | null;
  fixes: Array<{
    id: number;
    topicId: number;
    from: string;
    to: string;
    reason: string;
  }>;
}> {
  const today = normalizeLocalDay(input?.today) || localDayISO();
  const minGapDays = Math.max(
    1,
    Math.trunc(Number(input?.minGapDays) || MIN_RECALL_GAP_DAYS),
  );
  const revisions = await db.revisions
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const fixes = planSpacingFixes({
    revisions: revisions as any,
    today,
    minGapDays,
  });
  if (fixes.length === 0) {
    return { moved: 0, minGapDays, backup: null, fixes: [] };
  }
  const stamp = now();
  for (const fix of fixes) {
    await db.revisions.update(fix.id, {
      scheduledDate: fix.to,
      updatedAt: stamp,
    });
  }
  const events = settingsList<Record<string, unknown>>(
    (await ensureLocalUser()) as User,
    "studyEvents",
  );
  await writeSetting(
    "studyEvents",
    [
      ...events,
      {
        id: `spacing-guard-${LOCAL_USER_ID}-${today}`,
        type: "spacing",
        occurredAt: stamp,
        title: `Espaçamento corrigido: ${fixes.length} revisão(ões)`,
        detail: `${fixes.length} movida(s) para respeitar ${minGapDays} dia(s).`,
        source: "spacing-guard",
      },
    ].slice(-5000),
  );
  return { moved: fixes.length, minGapDays, backup: null, fixes };
}

/** Paridade offline do pré-teste: banco de erros do tópico (sem IA). */
export async function localStartPretest(input: { topicId: number }): Promise<{
  available: number;
  questions: Array<{
    id: string;
    questionId?: string;
    statement: string;
    alternatives: Array<{ letter: string; text: string }>;
    correctAnswer?: string;
    banca?: string;
    topicId: number;
    disciplineId: number;
    source: "bank" | "ai";
  }>;
  source: "bank" | "ai" | "none";
  topicName: string | null;
}> {
  const topic = await db.topics.get(input.topicId);
  const errors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .filter(
      (error) =>
        error.topicId === input.topicId &&
        String(error.statement || "").trim().length > 0 &&
        Array.isArray(error.alternatives) &&
        error.alternatives.length >= 2,
    )
    .toArray();
  const questions = errors.slice(-5).map((error) => ({
    id: `pretest-${error.id}`,
    questionId: error.questionId,
    statement: error.statement,
    alternatives: error.alternatives,
    correctAnswer: error.correctAnswer,
    banca: error.banca,
    topicId: input.topicId,
    disciplineId: error.disciplineId || topic?.disciplineId || 0,
    source: "bank" as const,
  }));
  return {
    available: questions.length,
    questions,
    source: questions.length > 0 ? "bank" : "none",
    topicName: topic?.name ?? null,
  };
}

/** Paridade offline da previsão antes do bloco (B4/4.7) e do JOL (6.9.15). */
export async function localSavePrediction(input: {
  id?: string;
  /** v6.9.15 (A): forecast (antes) | jol (depois de corrigir). */
  kind?: "forecast" | "jol";
  predictedPct: number;
  actualPct?: number;
  questions?: number;
  topicId?: number | null;
  disciplineId?: number | null;
  source?: string;
}): Promise<Record<string, unknown>> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const list: any[] = Array.isArray(settings.accuracyPredictions)
    ? [...settings.accuracyPredictions]
    : [];
  const predictedPct = Math.max(
    0,
    Math.min(100, Math.round(Number(input.predictedPct) || 0)),
  );
  const actualPct =
    input.actualPct === undefined
      ? undefined
      : Math.max(0, Math.min(100, Math.round(Number(input.actualPct))));
  const index = input.id ? list.findIndex((item) => item.id === input.id) : -1;
  if (index >= 0) {
    list[index] = {
      ...list[index],
      kind: list[index].kind ?? input.kind,
      predictedPct,
      actualPct: actualPct ?? list[index].actualPct,
      finishedAt: actualPct !== undefined ? now() : list[index].finishedAt,
    };
    await writeSetting("accuracyPredictions", list);
    return list[index];
  }
  const record = {
    id:
      input.id ||
      `pred-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    day: localDayISO(),
    kind: input.kind,
    predictedPct,
    actualPct,
    questions: Math.max(0, Math.trunc(Number(input.questions) || 0)),
    topicId: input.topicId ?? null,
    disciplineId: input.disciplineId ?? null,
    source: input.source || "manual",
    createdAt: now(),
    finishedAt: actualPct !== undefined ? now() : undefined,
  };
  await writeSetting("accuracyPredictions", [...list, record].slice(-300));
  return record;
}

/**
 * v6.9.15 (B): relatório offline do A/B interno (paridade com
 * `study.experimentReport`). Sem amostra devolve "amostra insuficiente".
 */
export async function localStudyExperimentReport(
  input?: { key?: string } | null,
): Promise<Record<string, unknown>> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const attempts: any[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  return summarizeExperiment(
    attempts
      .filter((attempt) => attempt?.experiment?.key)
      .map((attempt) => ({
        key: attempt.experiment.key,
        variant: attempt.experiment.variant,
        override: attempt.experiment.override === true,
        correct: attempt.correct === true,
        fresh: attempt.fresh === true,
        at: attempt.createdAt,
      })),
    input?.key ? { key: input.key } : undefined,
  ) as unknown as Record<string, unknown>;
}

/** Paridade offline das três pernas da calibração (v6.9.15, item A). */
export async function localThreeWayCalibration(): Promise<
  Record<string, unknown>
> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const judged = (
    Array.isArray(settings.accuracyPredictions)
      ? settings.accuracyPredictions
      : []
  ).filter((item: any) => typeof item?.actualPct === "number");
  return summarizeThreeWayCalibration(
    judged.map((item: any) => ({
      kind: item.kind,
      predictedPct: item.predictedPct,
      actualPct: item.actualPct,
    })),
  ) as unknown as Record<string, unknown>;
}

/** Mesma pergunta padrão de `server/tutorGuard.ts` (offline não tem IA). */
export function localTutorFallbackReply(kind: string): string {
  switch (kind) {
    case "refuse_and_hint":
      return "Não vou entregar a resposta antes de você tentar: qual é o primeiro passo que o enunciado pede? Escreva sua tentativa (mesmo errada) e eu devolvo uma dica do próximo passo.";
    case "hint":
      return "Antes da dica: com suas palavras, o que o enunciado está pedindo? Escreva o que você já sabe que não fecha e eu aponto o próximo passo.";
    case "socratic_question":
      return "Explique com as próprias palavras, sem jargão: como você definiria esse conceito para um colega que nunca estudou o tema?";
    case "principle":
      return "Você já tentou duas vezes; vamos pelo princípio. Qual regra da matéria rege esse caso? Aplique-a na opção que você marcou e me diga onde ela quebra.";
    case "full_explanation":
    default:
      return "Você já tentou três vezes, então a explicação completa está liberada. Antes de eu detalhar: qual foi o raciocínio que te travou na última tentativa?";
  }
}

/**
 * v6.9.15 (C1): `mentor.tutorTurn` no APK.
 *
 * Offline não existe chamada de IA: o movimento vem da MESMA política
 * (`shared/tutorPolicy`) e a resposta é a pergunta padrão — igual ao servidor
 * sem chave. O turno é registrado em `settings.tutorTurns` como no servidor,
 * então a métrica de retenção continua honesta.
 */
export async function localTutorTurn(input: {
  text: string;
  studentAttempts?: number;
  alreadyExplained?: boolean;
  hasRegisteredAttempt?: boolean;
  attemptOutcome?: "correct" | "wrong" | null;
  studyMode?: string | null;
  assistanceLevel?: "exemplo" | "lacunas" | "sozinho" | null;
  intervention?: "dica" | "exemplo" | "por_que_errei" | null;
  questionId?: string | number;
  question?: Record<string, unknown>;
  /** D2: mesmo campo do servidor; offline ele é registrado, não usado em IA. */
  explicitContext?: Record<string, unknown> | null;
}): Promise<Record<string, unknown>> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const intent = classifyTutorIntent(String(input?.text || ""));
  const move = decideTutorMove({
    intent,
    studentAttempts: Math.max(
      0,
      Math.trunc(Number(input?.studentAttempts) || 0),
    ),
    alreadyExplained: Boolean(input?.alreadyExplained),
    hasRegisteredAttempt: input?.hasRegisteredAttempt,
    attemptOutcome: input?.attemptOutcome ?? null,
    studyMode: input?.studyMode ?? null,
    assistanceLevel: input?.assistanceLevel ?? null,
    intervention: input?.intervention ?? null,
  });
  const questionId =
    input?.questionId != null ? String(input.questionId) : null;
  const turns = Array.isArray(settings.tutorTurns) ? settings.tutorTurns : [];
  await writeSetting(
    "tutorTurns",
    [
      ...turns,
      {
        intent,
        kind: move.kind,
        hintLevel: move.hintLevel,
        mayRevealAnswer: move.mayRevealAnswer,
        questionId,
        intervention: input?.intervention ?? null,
        explicitContextTopic:
          typeof input?.explicitContext?.topic === "string"
            ? input.explicitContext.topic
            : null,
        createdAt: now(),
      },
    ].slice(-200),
  );
  return {
    move,
    reply: localTutorFallbackReply(move.kind),
    questionId,
    explicitContextAudit: input?.explicitContext
      ? { received: true, offline: true }
      : null,
  };
}

/** Paridade offline das métricas de retenção (C4). */
export async function localStudyRetentionMetrics(): Promise<
  Record<string, unknown>
> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const attempts: any[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const sessions: any[] = Array.isArray(settings.studySessionLog)
    ? settings.studySessionLog
    : [];
  const studySeconds = sessions.reduce(
    (sum, session) => sum + Math.max(0, Number(session.durationMin) || 0) * 60,
    0,
  );
  return computeRetentionMetrics({
    attempts: attempts.filter((attempt) => attempt.context !== "pretest"),
    studySeconds,
    predictions: (Array.isArray(settings.accuracyPredictions)
      ? settings.accuracyPredictions
      : []
    )
      .filter((item: any) => typeof item.actualPct === "number")
      .map((item: any) => ({
        predictedPct: item.predictedPct,
        actualPct: item.actualPct,
      })),
    // v6.9.12 (A3): mesma métrica no modo offline.
    tutorTurns: Array.isArray(settings.tutorTurns) ? settings.tutorTurns : [],
  }) as unknown as Record<string, unknown>;
}

/** Paridade offline da micro-recuperação do leitor (B7/4.11). */
export async function localSaveSectionRecall(input: {
  docId: string;
  sectionIndex: number;
  sectionTitle?: string;
  question: string;
  answer?: string;
  selfRated?: "acertei" | "nao_soube";
}): Promise<Record<string, unknown>> {
  const user = await ensureLocalUser();
  const settings = (user.settings || {}) as Record<string, any>;
  const list: any[] = Array.isArray(settings.sectionRecalls)
    ? [...settings.sectionRecalls]
    : [];
  const record = {
    docId: String(input.docId),
    sectionIndex: Math.max(0, Math.trunc(input.sectionIndex)),
    sectionTitle: input.sectionTitle,
    question: String(input.question).slice(0, 500),
    answer: input.answer,
    selfRated: input.selfRated,
    createdAt: now(),
  };
  const index = list.findIndex(
    (item) =>
      item.docId === record.docId && item.sectionIndex === record.sectionIndex,
  );
  if (index >= 0) list[index] = record;
  else list.push(record);
  await writeSetting("sectionRecalls", list.slice(-500));
  return record;
}

export async function localGetSectionRecalls(input: {
  docId: string;
}): Promise<any[]> {
  const user = await ensureLocalUser();
  return settingsList<any>(user as User, "sectionRecalls").filter(
    (item) => item.docId === String(input.docId),
  );
}

/** Paridade offline da causa do erro (B6/4.10). */
export async function localSetQuestionErrorCause(input: {
  id: number;
  cause: "conceito" | "literalidade" | "leitura" | "desatencao" | "banca" | "tempo" | "chute";
}): Promise<{ success: boolean; changed: boolean }> {
  const error = await db.questionErrors.get(input.id);
  if (!error || error.userId !== LOCAL_USER_ID) {
    return { success: false, changed: false };
  }
  if (error.cause === input.cause) {
    return { success: true, changed: false };
  }
  await db.questionErrors.update(input.id, {
    cause: input.cause,
    causeUpdatedAt: now(),
  } as any);
  return { success: true, changed: true };
}

/** Paridade offline do caderno vivo (estado/re-teste). */
export async function localSetQuestionErrorReviewState(input: {
  id: number;
  action: QuestionErrorReviewAction;
}): Promise<{ success: boolean; error: QuestionError | null }> {
  const error = await db.questionErrors.get(input.id);
  if (!error || error.userId !== LOCAL_USER_ID) {
    return { success: false, error: null };
  }
  const next = transitionQuestionErrorReview(error, input.action);
  await db.questionErrors.update(input.id, {
    ...next,
    ...(input.action === "errei"
      ? { lastWrongAt: next.lastRetestAt ?? now() }
      : {}),
  });
  return { success: true, error: { ...error, ...next } };
}

/** Paridade offline do uso de intervenção de 1 toque no erro. */
export async function localRecordQuestionErrorIntervention(input: {
  id: number;
  kind: ErrorInterventionUse["kind"];
}): Promise<{ success: boolean; error: QuestionError | null }> {
  const error = await db.questionErrors.get(input.id);
  if (!error || error.userId !== LOCAL_USER_ID) {
    return { success: false, error: null };
  }
  const next = recordErrorInterventionUse(error, input.kind);
  await db.questionErrors.update(input.id, next as any);
  return { success: true, error: { ...error, ...next } };
}

export async function localGetErrorCauses(): Promise<{ rows: any[] }> {
  const errors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const disciplines = await localDisciplineList();
  const { rows } = summarizeCauses(errors, disciplines);
  return { rows };
}

// Mesma forma do servidor: thread, mensagem, fato, agenda e turno. O celular
// não tem Node, então esta é a camada de storage dele (nunca localStorage).

export async function localMentorThreadEnsure(input?: {
  threadId?: number;
  title?: string;
}): Promise<MentorThread> {
  const wanted = input?.threadId;
  const found = wanted
    ? await db.mentorThread.get(wanted)
    : await db.mentorThread.where("userId").equals(LOCAL_USER_ID).first();
  if (found && found.userId === LOCAL_USER_ID) return found;

  const iso = new Date().toISOString();
  const id = await incCounter("mentorThread");
  const thread: MentorThread = {
    id,
    userId: LOCAL_USER_ID,
    title: input?.title || "Mentor",
    createdAt: iso,
    updatedAt: iso,
    source: "main",
  };
  await db.mentorThread.put(thread);
  return thread;
}

export async function localMentorMessageList(input: {
  threadId?: number;
  limit?: number;
}): Promise<MentorMessage[]> {
  const thread = await localMentorThreadEnsure({ threadId: input?.threadId });
  const limit = Math.max(1, Math.min(200, input?.limit ?? 40));
  const rows = await db.mentorMessage
    .where("threadId")
    .equals(thread.id)
    .sortBy("id");
  return rows.slice(-limit);
}

/**
 * Leitura pura das mensagens do aluno, sem criar thread.
 * O motor usa esta função: abrir o app não pode nascer conversa vazia.
 */
export async function localMentorMessagesForUser(input?: {
  limit?: number;
}): Promise<MentorMessage[]> {
  const limit = Math.max(1, Math.min(200, input?.limit ?? 200));
  const rows = await db.mentorMessage
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows.sort((a, b) => a.id - b.id).slice(-limit);
}

/**
 * Mensagens visíveis na conversa: todo recado que ainda está em agenda
 * pendente é invisível na tela e no chat, qualquer que seja o horário marcado.
 * Só depois do despacho bem-sucedido (que apaga o rascunho e regrava no fim)
 * é que aparece. A agenda continua dona do horário e do envio; isto é leitura.
 */
export async function localMentorVisibleMessages(input: {
  threadId?: number;
  limit?: number;
}): Promise<MentorMessage[]> {
  const messages = await localMentorMessageList(input);
  const agenda = await localMentorAgendaList({ state: "pending" });
  const pendingIds = new Set<number>();
  for (const item of agenda) {
    // Follow-up não tem mensagem escondida: nasce só no disparo.
    if (item.kind === "follow_up") continue;
    if (!item.messageId) continue;
    pendingIds.add(Number(item.messageId));
  }
  return messages.filter((message) => !pendingIds.has(Number(message.id)));
}

/** Total real de mensagens da thread (sem paginação), para a migração. */
export async function localMentorMessageForNotice(identity: string) {
  const native = identity.startsWith("n-");
  const id = Number(native ? identity.slice(2) : identity);
  const row = native
    ? await db.mentorMessage
        .where("userId")
        .equals(LOCAL_USER_ID)
        .filter((message) => message.notificationId === id)
        .first()
    : await db.mentorMessage.get(id);
  return row?.userId === LOCAL_USER_ID ? row : null;
}

export async function localMentorMessageCount(input: {
  threadId?: number;
}): Promise<{ threadId: number; total: number }> {
  const thread = await localMentorThreadEnsure({ threadId: input?.threadId });
  const total = await db.mentorMessage
    .where("threadId")
    .equals(thread.id)
    .count();
  return { threadId: thread.id, total };
}

export async function localMentorMessageAppend(input: {
  threadId?: number;
  role: "assistant" | "user";
  content: string;
  recadoId?: number;
  notificationId?: number;
  workerKey?: string;
  kind?: string;
  citations?: Array<{ field: string; label: string; value: string }>;
  opportunityId?: number;
  opportunity?: MentorMessage["opportunity"];
  proactive?: MentorMessage["proactive"];
  read?: boolean;
  createdAt?: string;
}): Promise<MentorMessage> {
  const thread = await localMentorThreadEnsure({ threadId: input.threadId });
  const message: MentorMessage = {
    id: await incCounter("mentorMessage"),
    userId: LOCAL_USER_ID,
    threadId: thread.id,
    role: input.role,
    content: String(input.content ?? "").trim(),
    createdAt: input.createdAt || new Date().toISOString(),
    read: input.read ?? input.role === "user",
  };
  if (input.recadoId) message.recadoId = input.recadoId;
  if (input.notificationId) message.notificationId = input.notificationId;
  if (input.workerKey) message.workerKey = input.workerKey;
  if (input.kind) message.kind = input.kind;
  if (input.citations?.length) message.citations = input.citations;
  if (input.opportunityId) message.opportunityId = input.opportunityId;
  if (input.opportunity) message.opportunity = input.opportunity;
  if (input.proactive) message.proactive = input.proactive;
  await db.mentorMessage.put(message);
  await db.mentorThread.update(thread.id, { updatedAt: message.createdAt });
  return message;
}

/** Apaga rascunhos do recado do dia (o card ocupou o slot). */
export async function localMentorMessagesDelete(
  ids: number[],
): Promise<number> {
  const wanted = (ids ?? []).filter((id) => Number.isFinite(id));
  if (wanted.length === 0) return 0;
  await db.mentorMessage.bulkDelete(wanted);
  return wanted.length;
}

export async function localMentorMessageMarkRead(input: {
  messageIds: number[];
}): Promise<number> {
  let changed = 0;
  for (const id of input?.messageIds ?? []) {
    const message = await db.mentorMessage.get(id);
    if (!message || message.userId !== LOCAL_USER_ID || message.read) continue;
    await db.mentorMessage.update(id, { read: true });
    changed++;
  }
  return changed;
}

/**
 * Grava/remove a reação de emoji de um ator numa mensagem (espelho do
 * setMentorMessageReaction do servidor). `emoji: null` remove (tombstone
 * com data). Emoji fora da allowlist e mensagem inexistente são erro
 * claro; reagir nunca dispara resposta automática.
 */
async function setLocalMentorMessageReaction(input: {
  messageId: number;
  emoji: string | null;
  actor: MentorReactionActor;
}): Promise<MentorMessage> {
  // Valida o emoji antes de tocar no banco (erro claro, nada gravado).
  const entry = applyMentorReaction(undefined, input.actor, input.emoji);
  const message = await db.mentorMessage.get(input.messageId);
  if (!message || message.userId !== LOCAL_USER_ID) {
    throw new Error(`Mensagem do Mentor não encontrada: ${input.messageId}.`);
  }
  // A escrita direta vence sempre (é a ação de agora); o LWW é do merge.
  const reactions = {
    ...(mergeMentorReactions(undefined, message.reactions) ?? {}),
    ...entry,
  };
  await db.mentorMessage.update(input.messageId, { reactions });
  return { ...message, reactions };
}

/** Reação do aluno (mentor.messageReact no celular): { message } atualizado. */
export async function localMentorMessageReact(input: {
  messageId: number;
  emoji: string | null;
}): Promise<{ message: MentorMessage }> {
  const message = await setLocalMentorMessageReaction({
    messageId: input.messageId,
    emoji: input.emoji,
    actor: "user",
  });
  if (message.proactive && (input.emoji === "👍" || input.emoji === "👎")) {
    await localMentorFeedbackRecord({
      type: input.emoji === "👍" ? "thumbs_up" : "thumbs_down",
      messageId: message.id,
      intent: message.proactive.intent,
    });
  }
  return { message };
}

/** Feedback v2 no celular: mesmo settings, mesmo aprendizado do servidor. */
export async function localMentorFeedbackEvents(): Promise<
  MentorFeedbackEvent[]
> {
  const user = await ensureLocalUser();
  return sanitizeMentorFeedbackEvents(
    (user.settings as any)?.mentorProactiveFeedback,
  );
}

export async function localMentorFeedbackRecord(input: {
  type: MentorFeedbackType;
  messageId?: number | null;
  intent?: string | null;
  at?: number;
  hour?: number;
}): Promise<{ feedback: MentorLearnedPreferences }> {
  const events = await localMentorFeedbackEvents();
  const at = input.at ?? Date.now();
  const duplicate =
    (input.messageId != null &&
      (input.type === "ignored" || input.type === "opened") &&
      events.some(
        (row) => row.type === input.type && row.messageId === input.messageId,
      )) ||
    (input.messageId == null &&
      input.at != null &&
      events.some(
        (row) =>
          row.type === input.type &&
          (row.intent ?? null) === (input.intent ?? null) &&
          Date.parse(row.at) === at,
      ));
  const next = duplicate
    ? events
    : [
        ...events,
        {
          type: input.type,
          at: new Date(at).toISOString(),
          messageId: input.messageId ?? null,
          intent: input.intent ?? null,
          hour: input.hour ?? new Date(at).getHours(),
        },
      ].slice(-100);
  if (!duplicate) await localUpdateSettings({ mentorProactiveFeedback: next });
  return { feedback: neutralMentorFeedback(learnMentorPreferences(next)) };
}

async function localDetectIgnoredRecados(): Promise<void> {
  const [agenda, events] = await Promise.all([
    localMentorAgendaList({ state: "delivered" }),
    localMentorFeedbackEvents(),
  ]);
  const now = Date.now();
  for (const item of agenda) {
    if (item.kind === "follow_up" || !item.messageId) continue;
    const deliveredAt = Date.parse(item.deliveredAt ?? item.at);
    if (
      !Number.isFinite(deliveredAt) ||
      now - deliveredAt < MENTOR_IGNORE_AFTER_MS
    )
      continue;
    const seen = events.some(
      (row) =>
        row.messageId === item.messageId &&
        ["opened", "ignored", "accepted", "thumbs_up", "thumbs_down"].includes(
          row.type,
        ),
    );
    if (!seen)
      await localMentorFeedbackRecord({
        type: "ignored",
        messageId: item.messageId,
        intent: item.intent ?? null,
      });
  }
}

export async function localMentorFactList(): Promise<MentorFactRecord[]> {
  const rows = await db.mentorFact
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
}

export async function localMentorFactUpsert(input: {
  facts: Array<
    Partial<MentorFactRecord> & {
      kind: MentorFactRecord["kind"];
      key: string;
      value: string;
    }
  >;
}): Promise<{ facts: MentorFactRecord[]; changed: number }> {
  return db.transaction("rw", [db.mentorFact, db.counters], async () => {
    const existing = await localMentorFactList();
    let state = existing.map((fact) => ({ ...fact }));
    let nextId = Math.max(
      await currentCounter("mentorFact"),
      ...state.map((fact) => fact.id),
    );
    let changed = 0;

    for (const fact of input?.facts ?? []) {
      if (!fact?.kind || !fact.key || !fact.value) continue;
      const result = upsertFact(
        state as any,
        { ...fact, userId: LOCAL_USER_ID } as any,
      );
      state = result.facts as MentorFactRecord[];
      (result.fact as MentorFactRecord).userId = LOCAL_USER_ID;
      if (result.action === "created") {
        nextId += 1;
        result.fact.id = nextId;
        changed++;
      } else if (
        result.action === "confirmed" ||
        result.action === "contradicted"
      ) {
        changed++;
      }
    }

    if (changed > 0) {
      await db.mentorFact.bulkPut(state);
      await db.counters.put({ key: "mentorFact", value: nextId });
    }
    return { facts: state, changed };
  });
}

/** "Já fiz por fora" no aparelho: grava o fato declarado, não a medição. */
export async function localMentorDeclareStudyOutside(input: {
  signalId: string;
  topicId?: number;
  now?: number;
}): Promise<{
  saved: boolean;
  reason?: string;
  fact?: MentorFactRecord;
  expiresAt?: string | null;
}> {
  if (!isDeclaredAbsenceSignal(input?.signalId)) {
    return { saved: false, reason: "sinal_nao_declaravel" };
  }
  let subject: {
    kind: "topic" | "student";
    id: number | string;
    name?: string;
  } | null = { kind: "student", id: "student" };
  if (input.topicId != null) {
    const { topics } = await localTopicList();
    const topic = topics.find((row) => row.id === input.topicId);
    if (!topic) return { saved: false, reason: "assunto_inexistente" };
    subject = { kind: "topic", id: topic.id, name: topic.name };
  }
  const nowMs = input.now ?? Date.now();
  const factInput = buildDeclaredAbsenceFact({
    signalId: input.signalId,
    subject,
    now: nowMs,
  });
  const { facts } = await localMentorFactUpsert({ facts: [factInput] });
  const fact =
    facts.find(
      (row) =>
        row.declaredAbsence?.signalId === input.signalId &&
        row.declaredAbsence?.subject.kind === subject.kind &&
        String(row.declaredAbsence?.subject.id) === String(subject.id),
    ) ?? undefined;
  return {
    saved: fact != null,
    fact,
    expiresAt: fact?.expiresAt ?? null,
  };
}

export async function localMentorFactDelete(input: {
  id: number;
}): Promise<boolean> {
  const fact = await db.mentorFact.get(input?.id);
  if (!fact || fact.userId !== LOCAL_USER_ID) return false;
  await db.mentorFact.delete(input.id);
  return true;
}

export interface LocalStudentFactFilter {
  scope?: StudentFactRecord["scope"];
  subjectId?: number | null;
  attribute?: string[];
  window?: StudentFactRecord["window"];
  minConfidence?: number;
}

export async function localStudentFactList(
  filter: LocalStudentFactFilter = {},
): Promise<StudentFactRecord[]> {
  const rows = await db.studentFact
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows
    .filter(
      (fact) =>
        (filter.scope ? fact.scope === filter.scope : true) &&
        (filter.subjectId !== undefined
          ? fact.subjectId === filter.subjectId
          : true) &&
        (filter.window ? fact.window === filter.window : true) &&
        (filter.attribute?.length
          ? filter.attribute.includes(fact.attribute)
          : true) &&
        (filter.minConfidence != null
          ? fact.confidence >= filter.minConfidence
          : true),
    )
    .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
}

function mergeLocalFactHistory(
  previous: StudentFactRecord | undefined,
  next: Omit<StudentFactRecord, "id" | "userId">,
): Array<{ day: string; value: number }> {
  const byDay = new Map<string, number>();
  for (const point of [...(previous?.history ?? []), ...(next.history ?? [])]) {
    if (!point?.day || !Number.isFinite(Number(point.value))) continue;
    byDay.set(point.day, Number(point.value));
  }
  const current = Number(next.value);
  if (Number.isFinite(current) && next.value != null) {
    byDay.set(localDayISO(new Date(next.computedAt)), current);
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-90)
    .map(([day, value]) => ({ day, value }));
}

/** Mesmo contrato do servidor: grava só a linha que mudou. */
export async function localStudentFactUpsert(
  incoming: Array<Omit<StudentFactRecord, "id" | "userId">>,
): Promise<number> {
  const rows = await db.studentFact
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  let nextId = Math.max(
    await currentCounter("studentFact"),
    ...rows.map((row) => row.id),
  );
  let changed = 0;
  for (const draft of incoming ?? []) {
    if (!draft?.key || !draft.source) continue;
    const previous = rows.find((row) => row.key === draft.key);
    if (!previous) {
      nextId += 1;
      const record: StudentFactRecord = {
        ...draft,
        id: nextId,
        userId: LOCAL_USER_ID,
        history: mergeLocalFactHistory(undefined, draft),
        previous: null,
      };
      rows.push(record);
      await db.studentFact.put(record);
      changed += 1;
      continue;
    }
    if (
      previous.value === draft.value &&
      previous.samples === draft.samples &&
      previous.confidence === draft.confidence
    ) {
      continue;
    }
    const numericPrevious = Number(previous.value);
    const record: StudentFactRecord = {
      ...previous,
      ...draft,
      id: previous.id,
      userId: LOCAL_USER_ID,
      previous: Number.isFinite(numericPrevious) ? numericPrevious : null,
      history: mergeLocalFactHistory(previous, draft),
    };
    await db.studentFact.put(record);
    changed += 1;
  }
  if (changed > 0) {
    await db.counters.put({
      key: "studentFact",
      value: Math.max(nextId, rows.length),
    });
  }
  return changed;
}

export async function localStudentFactDelete(
  filter: LocalStudentFactFilter = {},
): Promise<number> {
  const rows = await db.studentFact
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const remove = rows
    .filter(
      (fact) =>
        (filter.scope ? fact.scope === filter.scope : true) &&
        (filter.subjectId !== undefined
          ? fact.subjectId === filter.subjectId
          : true) &&
        (filter.window ? fact.window === filter.window : true) &&
        (filter.attribute?.length
          ? filter.attribute.includes(fact.attribute)
          : true),
    )
    .map((fact) => fact.id);
  if (remove.length > 0) await db.studentFact.bulkDelete(remove);
  return remove.length;
}

export async function localMentorAgendaList(input?: {
  state?: MentorAgendaItem["state"];
}): Promise<MentorAgendaItem[]> {
  const rows = await db.mentorAgenda
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows
    .filter((item) => (input?.state ? item.state === input.state : true))
    .sort((a, b) => (a.at < b.at ? -1 : 1));
}

export async function localMentorAgendaSchedule(input: {
  items: Array<{
    at: string;
    messageId?: number;
    notificationId?: number;
    title?: string;
    body?: string;
    kind?: "recado" | "follow_up";
    question?: string;
    literalText?: string;
    reminderText?: string;
    threadId?: number;
    intent?: string;
    fingerprint?: string;
    actionRoute?: string;
    actionLabel?: string;
    validUntil?: string;
  }>;
}): Promise<MentorAgendaItem[]> {
  const created: MentorAgendaItem[] = [];
  for (const item of input?.items ?? []) {
    const kind = item?.kind === "follow_up" ? "follow_up" : "recado";
    if (!item?.at) continue;
    if (kind === "recado" && !item?.messageId) continue;
    if (kind === "follow_up" && !item?.question) continue;
    const id = await incCounter("mentorAgenda");
    const row: MentorAgendaItem = {
      id,
      userId: LOCAL_USER_ID,
      at: item.at,
      messageId: item.messageId ?? 0,
      notificationId: item.notificationId ?? 7000 + id,
      state: "pending",
      title: item.title || "Mentor SOE",
      body: item.body,
      createdAt: new Date().toISOString(),
      deliveredAt: null,
      kind,
      ...(item.question ? { question: item.question } : {}),
      ...(item.literalText ? { literalText: item.literalText } : {}),
      ...(item.reminderText ? { reminderText: item.reminderText } : {}),
      ...(item.threadId ? { threadId: item.threadId } : {}),
      ...(item.intent ? { intent: item.intent } : {}),
      ...(item.fingerprint ? { fingerprint: item.fingerprint } : {}),
      ...(item.actionRoute ? { actionRoute: item.actionRoute } : {}),
      ...(item.actionLabel ? { actionLabel: item.actionLabel } : {}),
      ...(item.validUntil ? { validUntil: item.validUntil } : {}),
    };
    await db.mentorAgenda.put(row);
    created.push(row);
  }
  return created;
}

export async function localMentorAgendaSetState(input: {
  id: number;
  state: MentorAgendaItem["state"];
  reason?: string | null;
  deliveredAt?: string | null;
  messageId?: number;
  /** Texto final pré-gerado do follow-up (fila nativa + conversa). */
  body?: string;
}): Promise<boolean> {
  const item = await db.mentorAgenda.get(input?.id);
  if (!item || item.userId !== LOCAL_USER_ID) return false;
  await db.mentorAgenda.update(input.id, {
    state: input.state,
    ...(input.state === "delivered"
      ? { deliveredAt: input.deliveredAt ?? new Date().toISOString() }
      : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
    ...(input.body !== undefined ? { body: input.body } : {}),
  });
  return true;
}

/**
 * Entregas proativas do dia (status/limite explícito). Follow-up pedido
 * no chat é compromisso do aluno, não recado do Mentor: fica fora.
 */
export function mentorProactiveDeliveredCount(
  turns: Array<{ delivered: boolean; contextHash?: string }>,
): number {
  return (turns ?? []).filter(
    (turn) =>
      turn.delivered &&
      !String(turn.contextHash ?? "").startsWith("follow_up:") &&
      !String(turn.contextHash ?? "").startsWith("agenda:"),
  ).length;
}

export async function localMentorTurnRecord(input: {
  kind: "reactive" | "proactive";
  contextHash: string;
  skipReason?: string | null;
  breakerTripped?: boolean;
  /** P1 "medir a seguir": descartes do ciclo, mínimos e sem texto. */
  measurements?: MentorTurnRecord["measurements"];
  delivered: boolean;
  messageId?: number | null;
  at?: string;
}): Promise<MentorTurnRecord> {
  const row: MentorTurnRecord = {
    id: await incCounter("mentorTurn"),
    userId: LOCAL_USER_ID,
    kind: input.kind,
    at: input.at || new Date().toISOString(),
    contextHash: input.contextHash,
    skipReason: input.skipReason ?? null,
    breakerTripped: input.breakerTripped ?? false,
    measurements: input.measurements ?? null,
    delivered: input.delivered,
    messageId: input.messageId ?? null,
  };
  await db.mentorTurn.put(row);
  return row;
}

/** Fatos ativos já formatados para o prompt (o celular monta o prompt). */
export async function localMentorFactsForPrompt(): Promise<string[]> {
  return factsToPromptLines(await localMentorFactList(), 12);
}

async function currentCounter(key: string): Promise<number> {
  const row = await db.counters.get(key);
  return row?.value ?? 0;
}

/** Abre a conversa e devolve o que está gravado (mesmo contrato do servidor). */
export async function localMentorThreadOpen(input?: {
  threadId?: number;
  limit?: number;
}): Promise<{ thread: MentorThread; messages: MentorMessage[] }> {
  const thread = await localMentorThreadEnsure({ threadId: input?.threadId });
  const messages = await localMentorVisibleMessages({
    threadId: thread.id,
    limit: input?.limit ?? 60,
  });
  return { thread, messages };
}

export async function localMentorMemoryList(): Promise<{
  facts: MentorFactRecord[];
  cards: Array<{
    id: number;
    kind: string;
    key: string;
    label: string;
    value: string;
    since: string;
    lastSeen: string;
    timesSeen: number;
    confidence: number;
    source: string;
  }>;
}> {
  const labels: Record<string, string> = {
    goal: "Objetivo",
    preference: "Preferência",
    pattern: "Padrão de estudo",
    constraint: "Restrição",
    event: "Acontecimento",
  };
  const facts = await localMentorFactList();
  return {
    facts,
    cards: facts.map((fact) => ({
      id: fact.id,
      kind: fact.kind,
      key: fact.key,
      label: labels[fact.kind] ?? fact.kind,
      value: fact.value,
      since: fact.firstSeen,
      lastSeen: fact.lastSeen,
      timesSeen: fact.timesSeen,
      confidence: fact.confidence,
      source: fact.source,
    })),
  };
}

/** Extrai fatos dos dados locais (sem token) e complementa com a IA se houver chave. */
export async function localMentorMemoryExtract(input?: {
  apiKey?: string;
  provider?: AiProvider;
}): Promise<{
  facts: MentorFactRecord[];
  saved: number;
  complemented: number;
  /** Números que geraram os fatos (paridade com o caminho do servidor). */
  signals: ReturnType<typeof buildMentorSignals>;
}> {
  // Os sinais vêm do dashboard local, que já calcula erros por tópico, dias
  // sem estudar, tempo por matéria e prova próxima com dia local correto.
  const stats = await localDashboardGetStats();
  const signals =
    ((stats as any)?.signals as ReturnType<typeof buildMentorSignals>) ??
    buildMentorSignals({});

  const derived = extractDerivedFacts(signals as any);

  const saved = await localMentorFactUpsert({ facts: derived as any });
  let complemented = 0;

  if (input?.apiKey) {
    try {
      const messages = await localMentorMessageList({ limit: 8 });
      const prompt = `Você extrai fatos duráveis de um aluno de concurso.
Liste SÓ o que o aluno afirmou sobre si (objetivo, preferência, restrição, acontecimento). Não invente desempenho.
Responda JSON: {"facts":[{"kind":"goal|preference|constraint|event","key":"curto","value":"frase curta","confidence":0.0-1.0}]}
Se não houver nada, responda {"facts":[]}.

MENSAGENS:
${messages
  .map((m) => `${m.role}: ${m.content}`)
  .join("\n")
  .slice(0, 4000)}`;
      const raw = await callAiProvider(
        input.provider ?? "gemini",
        input.apiKey,
        prompt,
        400,
      );
      const facts = parseModelFacts(raw, Date.now(), "chat");
      if (facts.length > 0) {
        const merged = await localMentorFactUpsert({ facts: facts as any });
        complemented = merged.changed;
      }
    } catch {
      // extração por modelo é opcional
    }
  }

  return {
    facts: await localMentorFactList(),
    saved: saved.changed,
    complemented,
    signals,
  };
}

/**
 * Turno proativo no celular: mesma ordem do servidor (guard -> mensagem ->
 * agenda -> turno). Sem chave ou com IA fora, cai no template com dado real.
 */
/**
 * Fotografia local dos dados que viram recado (6.10.2). Mesma derivação do
 * servidor: o plano da semana e o turno proativo têm que contar os mesmos
 * sinais, senão o celular agenda um assunto e escreve outro.
 */

/** Leitura que falhou vira fonte indisponível, nunca lista vazia fingida. */
async function readContextSource<T>(
  unavailable: string[],
  id: string,
  read: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await read();
  } catch {
    unavailable.push(id);
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* Reflexão do Mentor ligada ao contexto real (A10, C2–C7, C10)        */
/* ------------------------------------------------------------------ */

/**
 * Tabela existente onde o estado da reflexão mora (`mentorReflectionV1`),
 * exportada para quem liga boot/backfill sem reabrir o Dexie.
 */
export const localExtraCollections = db.extraCollections;

/**
 * Estado da última sincronização da reflexão, lido pela tela de status
 * (`MentorProactivityStatus`): sucesso com contagens ou o erro registrado.
 * Falha aqui nunca derruba boot/contexto — mas também nunca some em
 * silêncio: fica gravada nesta chave e na fonte "reflexao" do contexto.
 */
export const MENTOR_REFLECTION_STATUS_KEY = "soe_mentor_reflection_status_v1";

export interface MentorReflectionSyncStatus {
  at: number;
  ok: boolean;
  error: string | null;
  ingested: number;
  notes: number;
  activeInsights: number;
  pendingThoughts: number;
  cacheHit: boolean;
}

export function readMentorReflectionSyncStatus(
  storage?: { getItem(key: string): string | null } | null,
): MentorReflectionSyncStatus | null {
  try {
    const store =
      storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    const raw = store?.getItem(MENTOR_REFLECTION_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MentorReflectionSyncStatus;
    return parsed && typeof parsed.at === "number" ? parsed : null;
  } catch {
    return null;
  }
}

function writeMentorReflectionSyncStatus(
  status: MentorReflectionSyncStatus,
): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(
        MENTOR_REFLECTION_STATUS_KEY,
        JSON.stringify(status),
      );
    }
  } catch {
    // Sem storage, o erro continua na fonte do contexto e no retorno.
  }
}

export function localMentorReflectionAdapter() {
  return createExtraCollectionsReflectionAdapter(db.extraCollections);
}

/**
 * Coleções reais completas que alimentam a reflexão: caderno de erros,
 * tentativas (settings + extraCollections, deduplicadas por id), revisões
 * (com a nota de evocação real), simulados, tópicos e disciplinas.
 */
export async function localMentorReflectionRealData(): Promise<ReflectionRealData> {
  const [
    questionErrors,
    revisions,
    mockExams,
    topics,
    disciplines,
    user,
    extraAttempts,
  ] = await Promise.all([
    db.questionErrors.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.revisions.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.mockExams.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.users.get(LOCAL_USER_ID),
    db.extraCollections.get("questionAttempts"),
  ]);
  const attemptById = new Map<string, any>();
  const collectAttempts = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const attempt = row as any;
      const key = String(
        attempt.id ?? `${attempt.questionId ?? ""}:${attempt.createdAt ?? ""}`,
      );
      if (!attemptById.has(key)) attemptById.set(key, attempt);
    }
  };
  collectAttempts((user?.settings as any)?.questionAttempts);
  collectAttempts(extraAttempts?.data);
  return {
    questionErrors: questionErrors.map((row) => ({
      id: row.id,
      topicId: row.topicId,
      disciplineId: row.disciplineId,
      questionId: row.questionId ?? null,
      cause: row.cause ?? null,
      errorOrigin: row.errorOrigin ?? null,
      statement: row.statement ?? null,
      reviewState: row.reviewState ?? null,
      lastRetestAt: row.lastRetestAt ?? null,
      lastRetestResult: row.lastRetestResult ?? null,
      createdAt: row.createdAt,
    })),
    questionAttempts: [...attemptById.values()].map((row) => ({
      id: row.id ?? `${row.questionId ?? "tentativa"}:${row.createdAt ?? ""}`,
      topicId: row.topicId ?? null,
      disciplineId: row.disciplineId ?? null,
      questionId: row.questionId ?? null,
      correct: typeof row.correct === "boolean" ? row.correct : null,
      answered: typeof row.answered === "boolean" ? row.answered : null,
      browserLabel: row.browserLabel ?? null,
      browserDiscipline: row.browserDiscipline ?? null,
      createdAt: row.createdAt ?? null,
    })),
    revisions: revisions.map((row) => ({
      id: row.id,
      topicId: row.topicId,
      scheduledDate: row.scheduledDate,
      completed: row.completed,
      ignored: row.ignored,
      recallRating: (row as any).recallRating ?? null,
      completedAt: row.completedAt,
      createdAt: row.createdAt,
    })),
    mockExams: mockExams.map((row) => ({
      id: row.id,
      name: row.name,
      date: row.date,
      correct: row.correct,
      wrong: row.wrong,
      totalQuestions: row.totalQuestions,
      createdAt: row.createdAt,
    })),
    topics: topics.map((row) => ({
      id: row.id,
      name: row.name,
      disciplineId: row.disciplineId,
    })),
    disciplines: disciplines.map((row) => ({ id: row.id, name: row.name })),
  };
}

let mentorReflectionSyncInFlight: Promise<MentorReflectionSyncResult> | null =
  null;

/**
 * Sincronização real da reflexão neste aparelho: ingere os dados atuais
 * (idempotente por id de evento), persiste em `extraCollections` e grava
 * o estado no status. Chamadas concorrentes compartilham a mesma rodada.
 * Lança em falha (quem chama no caminho de contexto trata e registra);
 * o erro também fica gravado no status antes de lançar.
 */
export async function localMentorReflectionSync(
  now: number = Date.now(),
): Promise<MentorReflectionSyncResult> {
  if (mentorReflectionSyncInFlight) return mentorReflectionSyncInFlight;
  mentorReflectionSyncInFlight = (async () => {
    try {
      const result = await syncMentorReflection(
        localMentorReflectionAdapter(),
        await localMentorReflectionRealData(),
        now,
      );
      writeMentorReflectionSyncStatus({
        at: now,
        ok: true,
        error: null,
        ingested: result.ingested,
        notes: result.context.digest.counts.notes,
        activeInsights: result.context.digest.counts.activeInsights,
        pendingThoughts: result.context.digest.counts.thoughtsPending,
        cacheHit: result.cacheHit,
      });
      return result;
    } catch (error) {
      writeMentorReflectionSyncStatus({
        at: now,
        ok: false,
        error: error instanceof Error ? error.message : String(error ?? "erro"),
        ingested: 0,
        notes: 0,
        activeInsights: 0,
        pendingThoughts: 0,
        cacheHit: false,
      });
      throw error;
    } finally {
      mentorReflectionSyncInFlight = null;
    }
  })();
  return mentorReflectionSyncInFlight;
}

export interface LocalMentorReflectionContext {
  /** Linhas que entram no bloco de contexto/prompt do Mentor. */
  lines: string[];
  topNoteIds: string[];
  topThoughtIds: string[];
  rankedThoughts: MentorReflectionSyncResult["context"]["rankedThoughts"];
  counts: MentorReflectionSyncResult["context"]["digest"]["counts"];
  ingested: number;
  cacheHit: boolean;
  /** Erro da sincronização, quando houve (contexto segue sem as linhas). */
  error: string | null;
}

/**
 * Reflexão para o caminho de contexto/recado: sincroniza e devolve as
 * linhas; falha vira `error` registrado (status + retorno), nunca trava
 * quem chamou nem finge ausência de dado.
 */
export async function localMentorReflectionContext(
  now: number = Date.now(),
): Promise<LocalMentorReflectionContext> {
  try {
    const result = await localMentorReflectionSync(now);
    return {
      lines: result.context.lines,
      topNoteIds: result.context.digest.topNoteIds,
      topThoughtIds: result.context.digest.topThoughtIds,
      rankedThoughts: result.context.rankedThoughts,
      counts: result.context.digest.counts,
      ingested: result.ingested,
      cacheHit: result.cacheHit,
      error: null,
    };
  } catch (error) {
    return {
      lines: [],
      topNoteIds: [],
      topThoughtIds: [],
      rankedThoughts: [],
      counts: { notes: 0, insights: 0, activeInsights: 0, thoughtsPending: 0 },
      ingested: 0,
      cacheHit: false,
      error: error instanceof Error ? error.message : String(error ?? "erro"),
    };
  }
}

/**
 * Pensamentos pendentes que um recado de fato usou: os que estavam nas
 * linhas do contexto (topo da fila) e cujo tópico é o assunto do recado
 * (sinal ou texto entregue). Só esses são marcados entregues — o resto
 * continua pendente, sem expiração nem freio.
 */
export function reflectionThoughtsUsedInRecado(
  rankedThoughts: LocalMentorReflectionContext["rankedThoughts"],
  topThoughtIds: string[],
  recado: {
    topic?: string | null;
    discipline?: string | null;
    text?: string | null;
  },
): string[] {
  const inContext = new Set(topThoughtIds);
  const subjects = [recado.topic, recado.discipline].filter(
    (value): value is string => Boolean(value?.trim()),
  );
  return rankedThoughts
    .map((row) => row.thought)
    .filter((thought) => inContext.has(thought.id) && thought.topic)
    .filter(
      (thought) =>
        subjects.includes(thought.topic!) ||
        Boolean(recado.text?.includes(thought.topic!)),
    )
    .map((thought) => thought.id);
}

/** Contexto completo do Mentor a partir do Dexie (mesma conta do servidor). */
export async function localMentorFullContext(options?: {
  /**
   * Registrar acesso às notas que entraram nas linhas (C4/heat). O painel
   * "o que o Mentor vê" passa false: olhar o painel não é o Mentor ler.
   */
  recordReflectionAccess?: boolean;
  /**
   * Resumo da base injetado pelo cliente neste turno; undefined cai para
   * o último resumo persistido em settings pelo chat.
   */
  questionBankMeta?: MentorBankMetaWithReadAt | null;
}): Promise<MentorFullContext> {
  const unavailableSources: string[] = [];
  const read = <T>(id: string, fn: () => Promise<T>, fallback: T) =>
    readContextSource(unavailableSources, id, fn, fallback);
  const [
    user,
    catalog,
    revisions,
    errorPage,
    mockExams,
    essays,
    subjectiveAnswers,
    flashcards,
    notes,
  ] = await Promise.all([
    db.users.get(LOCAL_USER_ID),
    read("questoes", () => localTopicList(), {
      topics: [],
      disciplines: [],
    } as any),
    read("revisoes", () => localRevisionList(), [] as any[]),
    read(
      "caderno_erros",
      () => localGetQuestionErrors({ allForAnalysis: true }),
      {
        items: [] as any[],
        total: 0,
      } as any,
    ),
    read("simulados", () => localMockExamList(), [] as any[]),
    read("discursivas", () => localEssayList(), [] as any[]),
    read("discursivas", () => localGetSubjectiveAnswers(), [] as any[]),
    read("flashcards", () => localFlashcardList(), [] as any[]),
    read("anotacoes", () => localNoteList(), [] as any[]),
  ]);
  const context = buildMentorFullContext({
    // Meta persistido velho/sem readAt não confirma a base (ausência
    // declarada, não versão antiga afirmada).
    settings: settingsWithFreshBankMeta((user?.settings as any) ?? {}),
    disciplines: catalog.disciplines ?? [],
    topics: catalog.topics ?? [],
    revisions,
    errors: errorPage.items,
    errorsTotal: errorPage.total,
    mockExams,
    essays,
    subjectiveAnswers,
    flashcards,
    notes,
    unavailableSources,
    questionBank: effectiveQuestionBankMeta(options?.questionBankMeta),
  });
  // Reflexão (A10/C2–C10) no mesmo contexto que o Mentor lê: sincroniza
  // dos dados reais completos e as linhas entram no promptBlock. Falha
  // não derruba o contexto: vira fonte com status de erro + status
  // gravado, nunca silêncio nem ausência fingida.
  const reflection = await localMentorReflectionContext();
  if (reflection.error) {
    context.sources.push({
      id: "reflexao",
      label: "Reflexão (episódios e padrões)",
      count: 0,
      detail: `sincronização falhou: ${reflection.error}`,
      updatedAt: null,
      status: "error",
    });
  } else {
    context.sources.push({
      id: "reflexao",
      label: "Reflexão (episódios e padrões)",
      count: reflection.counts.notes,
      detail:
        `${reflection.counts.notes} episódio(s), ` +
        `${reflection.counts.activeInsights} padrão(ões) ativo(s), ` +
        `${reflection.counts.thoughtsPending} pensamento(s) pendente(s)`,
      updatedAt: new Date().toISOString(),
      status: "ok",
    });
    if (reflection.lines.length > 0) {
      context.promptBlock =
        `${context.promptBlock}\n` +
        `REFLEXÃO DO MENTOR (episódios, padrões e pensamentos derivados ` +
        `dos seus registros; hipótese não validada não é fato):\n` +
        reflection.lines.join("\n");
      // As notas entraram de fato no contexto entregue: registra o
      // acesso (heat C4). Falha do registro não derruba o contexto,
      // mas fica no status em vez de sumir.
      if (
        options?.recordReflectionAccess !== false &&
        reflection.topNoteIds.length > 0
      ) {
        try {
          await recordReflectionContextAccess(
            localMentorReflectionAdapter(),
            reflection.topNoteIds,
          );
        } catch (error) {
          writeMentorReflectionSyncStatus({
            at: Date.now(),
            ok: false,
            error: `registro de acesso à reflexão falhou: ${
              error instanceof Error ? error.message : String(error ?? "erro")
            }`,
            ingested: reflection.ingested,
            notes: reflection.counts.notes,
            activeInsights: reflection.counts.activeInsights,
            pendingThoughts: reflection.counts.thoughtsPending,
            cacheHit: reflection.cacheHit,
          });
        }
      }
    }
  }
  (context as any).reflection = {
    lines: reflection.lines,
    counts: reflection.counts,
    ingested: reflection.ingested,
    cacheHit: reflection.cacheHit,
    error: reflection.error,
  };
  return context;
}

/** Painel "O que o Mentor vê" no celular. */
export async function localMentorContextOverview() {
  const context = await localMentorFullContext({
    recordReflectionAccess: false,
  });
  const { promptBlock: _promptBlock, ...overview } = context;
  return overview;
}

/**
 * Sem cooldown, sem silêncio noturno e sem teto por padrão (espelho do
 * servidor): limite só se o aluno definiu explicitamente em settings.
 * Pausa explícita e controle por tipo continuam valendo. Nas APIs do
 * núcleo compartilhado, 0 = sem limite.
 */

function explicitMentorDailyCap(choice: unknown): number | null {
  const parsed = typeof choice === "number" ? choice : Number(choice);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.max(1, Math.round(parsed));
}

function mentorCapForShared(explicitCap: number | null): number {
  return explicitCap ?? 0;
}

function explicitMentorQuietWindow(
  value: unknown,
): MentorNativeQuietWindow | null {
  if (!value || typeof value !== "object") return null;
  const { startHour, endHour } = value as {
    startHour?: unknown;
    endHour?: unknown;
  };
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour)) return null;
  const start = Math.round(startHour as number) % 24;
  const end = Math.round(endHour as number) % 24;
  if (start === end) return null;
  return { startHour: start, endHour: end };
}

function explicitMentorDeliveryWindows(
  settings: any,
): MentorDeliveryWindow[] | undefined {
  const raw = settings?.mentorDeliveryWindows;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const clean = sanitizeMentorDeliveryWindows(raw, null);
  return clean.length > 0 ? clean : undefined;
}

function neutralMentorFeedback(learned: MentorLearnedPreferences) {
  return {
    ...learned,
    capDelta: 0,
    preferredHour: null,
    intentCooldownMs: {},
    intentCooldowns: {} as Record<
      string,
      { until: number; count: number; cooldownDays: number }
    >,
    explanations: (learned.explanations ?? []).filter(
      (line) =>
        !/teto|cooldown|horário|hora|empurrad|espaç|quantidade/i.test(line),
    ),
  };
}

export async function localMentorPolicyDataFor(
  questionBankMeta?: MentorBankMetaWithReadAt | null,
): Promise<{
  policyData: MentorPolicyData;
  facts: MentorFactRecord[];
  agenda: MentorAgendaItem[];
  capChoice: unknown;
  snapshotBase: ReturnType<typeof buildMentorNativeSnapshotBase>;
  progress: MentorProgressData;
  quietWindow: MentorNativeQuietWindow | null;
  address: string | null;
  proactiveConfig: ReturnType<typeof buildMentorProactiveConfig>;
}> {
  const unavailableSources: string[] = [];
  const read = <T>(id: string, fn: () => Promise<T>, fallback: T) =>
    readContextSource(unavailableSources, id, fn, fallback);
  const [
    stats,
    revisions,
    errors,
    facts,
    agenda,
    deliveredAgenda,
    essays,
    user,
    catalog,
    mockExams,
    subjectiveAnswers,
  ] = await Promise.all([
    localDashboardGetStats(),
    localRevisionList(),
    localGetQuestionErrors({ allForAnalysis: true }),
    localMentorFactList(),
    localMentorAgendaList({ state: "pending" }),
    localMentorAgendaList({ state: "delivered" }),
    read("discursivas", () => localEssayList(), [] as any[]),
    db.users.get(LOCAL_USER_ID),
    read("questoes", () => localTopicList(), {
      topics: [],
      disciplines: [],
    } as any),
    read("simulados", () => localMockExamList(), [] as any[]),
    read("discursivas", () => localGetSubjectiveAnswers(), [] as any[]),
  ]);

  const today = localDayISO();
  const pending = revisions.filter(
    (revision) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate <= today,
  );
  // Paridade com o servidor: sem `todayRevisions`, fila acima de 100 nunca
  // tinha recorte do dia no celular — o guardião barrava o recado de revisão
  // vencida (total_sem_recorte) e o fallback determinístico devolvia null.
  const todayRevisions = pending.slice(0, 8).map((revision: any) => {
    const topic = (catalog.topics ?? []).find(
      (row: any) => row.id === revision.topicId,
    );
    const discipline = (catalog.disciplines ?? []).find(
      (row: any) => row.id === topic?.disciplineId,
    );
    return {
      discipline: discipline?.name,
      topic: topic?.name,
      revisionNumber: revision.revisionNumber,
    };
  });
  const disciplineStats = ((stats as any)?.disciplineStats ?? []) as Array<{
    disciplineId?: number;
    name?: string;
    studyTimeSeconds?: number;
    performance?: { questionsResolved?: number; accuracy?: number };
  }>;
  const signals = ((stats as any)?.signals ?? {}) as {
    daysWithoutStudy?: number;
    daysToExam?: number;
    minutesByDiscipline?: Array<{ name: string; minutes: number }>;
  };

  const weakDisciplines = disciplineStats
    .filter(
      (row) =>
        (row.performance?.questionsResolved ?? 0) > 0 &&
        (row.performance?.accuracy ?? 100) < 65,
    )
    .map((row) => ({
      name: row.name ?? "Disciplina",
      accuracy: Math.round(row.performance?.accuracy ?? 0),
      questionsResolved: row.performance?.questionsResolved ?? 0,
    }));

  const resolvedRows = disciplineStats.filter(
    (row) => (row.performance?.questionsResolved ?? 0) > 0,
  );
  const totalResolved = resolvedRows.reduce(
    (sum, row) => sum + (row.performance?.questionsResolved ?? 0),
    0,
  );
  const accuracy =
    totalResolved > 0
      ? Math.round(
          resolvedRows.reduce(
            (sum, row) =>
              sum +
              (row.performance?.accuracy ?? 0) *
                (row.performance?.questionsResolved ?? 0),
            0,
          ) / totalResolved,
        )
      : undefined;

  const minutesByDiscipline =
    Array.isArray(signals.minutesByDiscipline) &&
    signals.minutesByDiscipline.length > 0
      ? signals.minutesByDiscipline
      : disciplineStats
          .map((row) => ({
            name: row.name ?? "Disciplina",
            minutes: Math.round((row.studyTimeSeconds ?? 0) / 60),
          }))
          .filter((row) => row.minutes > 0);

  const errorPattern = buildMentorErrorPattern({
    errors: errors.items,
    topics: catalog.topics ?? [],
    disciplines: catalog.disciplines ?? [],
  });
  const revisionQueue = buildMentorRevisionQueue({
    revisions,
    topics: catalog.topics ?? [],
    disciplines: catalog.disciplines ?? [],
    today,
  });
  const derivedStreak = deriveStudyStreakFromData({
    settings: user?.settings as any,
    revisions,
    errors: errors.items,
    topics: catalog.topics ?? [],
  });
  const dueRetests = dueQuestionErrorRetests(errors.items, today);
  const topRetest = dueRetests[0];
  const retestTopic = topRetest
    ? (catalog.topics ?? []).find(
        (row: any) => row.id === topRetest.error.topicId,
      )
    : undefined;
  const retestDiscipline = topRetest
    ? (catalog.disciplines ?? []).find(
        (row: any) =>
          row.id ===
          (retestTopic?.disciplineId ?? topRetest.error.disciplineId),
      )
    : undefined;
  const fullContext = buildMentorFullContext({
    settings: settingsWithFreshBankMeta((user?.settings as any) ?? {}),
    disciplines: catalog.disciplines ?? [],
    topics: catalog.topics ?? [],
    revisions,
    errors: errors.items,
    errorsTotal: errors.total,
    mockExams,
    essays,
    subjectiveAnswers,
    unavailableSources,
    questionBank: effectiveQuestionBankMeta(questionBankMeta),
  });
  const revisionDailyCap = Number((user?.settings as any)?.dailyReviewCap);
  const policyData: MentorPolicyData = {
    pendingRevisions: pending.length,
    revisionDailyCap:
      Number.isFinite(revisionDailyCap) && revisionDailyCap > 0
        ? Math.round(revisionDailyCap)
        : undefined,
    revisionBatch: buildMentorRevisionBatch({
      revisions,
      topics: catalog.topics ?? [],
      disciplines: catalog.disciplines ?? [],
      today,
      cap:
        Number.isFinite(revisionDailyCap) && revisionDailyCap > 0
          ? Math.round(revisionDailyCap)
          : undefined,
    }),
    // Total real do amanhã: a fila é cortada por cota e subcontaria.
    revisionDueTomorrow: revisions.filter(
      (revision: any) =>
        !revision.completed &&
        !revision.ignored &&
        String(revision.scheduledDate ?? "").slice(0, 10) === // sweep-ok: scheduledDate já é dia local YYYY-MM-DD gravado
          addLocalDays(today, 1),
    ).length,
    todayRevisions,
    weakDisciplines,
    recentErrors: errorPattern.slice(0, 5).map((row) => ({
      discipline: row.discipline,
      topic: row.topic,
      count: row.count,
      total: row.total,
    })),
    revisionQueue,
    errorPattern,
    streak: {
      current: derivedStreak.current,
      studiedToday: derivedStreak.studiedToday,
    },
    lastStudyDay: derivedStreak.lastStudyDate,
    errorRetests: {
      due: dueRetests.length,
      topic: retestTopic?.name,
      discipline: retestDiscipline?.name,
      topicId: topRetest?.error.topicId,
      errorId: topRetest?.error.id,
      overdueDays: topRetest?.overdueDays,
    },
    daysWithoutStudy:
      signals.daysWithoutStudy ?? (stats as any)?.daysWithoutStudy,
    accuracy,
    questionsResolved: totalResolved || undefined,
    daysToExam: signals.daysToExam ?? (stats as any)?.daysToExam,
    minutesByDiscipline: minutesByDiscipline.slice(0, 5),
    essays: Array.isArray(essays) ? essays.length : 0,
    ...mentorContextPolicyFragment(fullContext),
  };

  const studyDays = [
    ...new Set(
      collectStudyActivity({
        settings: user?.settings as any,
        revisions,
        errors: errors.items,
        topics: catalog.topics ?? [],
      })
        .map((value) => localDayFrom(value))
        .filter((value): value is string => Boolean(value)),
    ),
  ].sort();
  const explicitQuietWindow = explicitMentorQuietWindow(
    (user?.settings as any)?.mentorQuietWindow,
  );
  const explicitWindows = explicitMentorDeliveryWindows(user?.settings);
  const proactiveConfig = buildMentorProactiveConfig({
    settings: {
      ...((user?.settings as any) ?? {}),
      mentorDeliveryWindows: explicitWindows ?? [],
    },
    studyDays,
    notificationDays: deliveredAgenda
      .filter((item) => item.kind !== "follow_up" && item.deliveredAt)
      .map((item) => localDayFrom(item.deliveredAt))
      .filter((value): value is string => Boolean(value)),
    today,
    quietWindow: explicitQuietWindow,
  });
  (proactiveConfig as any).deliveryWindows = explicitWindows;
  (proactiveConfig as any).intentFade = {};
  return {
    policyData,
    facts,
    agenda,
    proactiveConfig,
    capChoice: ((user?.settings as any) ?? {}).mentorDailyCap,
    progress: {
      weeklyMinutes: fullContext.plan.minutes7d.reduce(
        (sum, row) => sum + row.minutes,
        0,
      ),
      studyDaysLast7: proactiveConfig.studyDaysLast7,
      weeklyPlan: proactiveConfig.weeklyPlan,
      dailyGoalMinutes: fullContext.plan.dailyGoalMinutes,
      returnGapDays:
        studyDays.length >= 2 && studyDays[studyDays.length - 1] === today
          ? Math.max(
              0,
              Math.round(
                (Date.parse(`${today}T12:00:00`) -
                  Date.parse(`${studyDays[studyDays.length - 2]}T12:00:00`)) /
                  86_400_000,
              ) - 1,
            )
          : null,
      today,
    },
    quietWindow: explicitQuietWindow,
    address: mentorAddressFromFacts(facts as any),
    snapshotBase: buildMentorNativeSnapshotBase({
      data: policyData,
      revisions,
      errors: errors.items,
      topics: catalog.topics ?? [],
      disciplines: catalog.disciplines ?? [],
    }),
  };
}

/**
 * Ledger JS importado do worker (merge na abertura, mentorBeat.ts): é a
 * conta compartilhada do que saiu com o app fechado.
 * Fora do WebView (teste) não há localStorage: ledger vazio.
 */
function localMentorJsLedger(): MentorNativeLedger {
  try {
    return parseMentorNativeLedger(
      typeof window !== "undefined"
        ? window.localStorage.getItem(MENTOR_NATIVE_LEDGER_JS_KEY)
        : null,
    );
  } catch {
    return parseMentorNativeLedger(null);
  }
}

/**
 * Snapshot fresco para o worker nativo decidir com o app fechado.
 * Chamado a cada escrita relevante (hooks do Dexie) e no beatPlan.
 */
export async function localMentorNativeSnapshot(): Promise<MentorNativeSnapshot> {
  const {
    policyData,
    agenda,
    capChoice,
    snapshotBase,
    quietWindow,
    address,
    proactiveConfig,
  } = await localMentorPolicyDataFor();
  const user = await ensureLocalUser();
  const pausedUntil = mentorPausedUntil(
    {
      mentorPausedUntil: user.settings?.mentorPausedUntil as string | null,
    },
    Date.now(),
  );
  const feedbackEvents = await localMentorFeedbackEvents();
  const learned = learnMentorPreferences(feedbackEvents);
  const jsLedger = localMentorJsLedger();
  const dailyCap =
    pausedUntil != null
      ? 0
      : mentorCapForShared(explicitMentorDailyCap(capChoice));
  const turns = await localMentorTurnList({ limit: 100 });
  const deliveredAgenda = await localMentorAgendaList({ state: "delivered" });
  return finalizeMentorNativeSnapshot(snapshotBase, {
    pausedUntil,
    dailyCap,
    deliveredToday: Math.max(
      mentorProactiveDeliveredCount(turns.turns),
      mentorNativeLedgerDeliveredOn(jsLedger, localDayISO()),
    ),
    quietWindow,
    preferredHour: null,
    tone: learned.tone,
    address,
    ledger: jsLedger,
    intentCooldownUntil: {},
    intentCooldownMs: {},
    history: [
      ...deliveredAgenda
        .filter((item) => item.fingerprint)
        .map((item) => ({
          fingerprint: item.fingerprint!,
          at: Date.parse(item.deliveredAt ?? item.at),
        })),
      ...mentorNativeLedgerHistory(jsLedger),
    ],
    scheduled: agenda
      .filter((item) => item.kind !== "follow_up" && item.intent)
      .map((item) => ({
        intent: item.intent!,
        fingerprint: item.fingerprint ?? null,
        at: Date.parse(item.at),
      })),
    deliveryWindows: proactiveConfig.deliveryWindows,
    intentControls: proactiveConfig.intentControls,
    intentFade: {},
    weeklyPlan: proactiveConfig.weeklyPlan,
    studyWithoutNotification: proactiveConfig.studyWithoutNotification,
  });
}

/**
 * 6.10.2: plano da semana no celular, com a mesma conta do servidor.
 * Não chama IA.
 */
export async function localMentorBeatPlan(): Promise<{
  today: string;
  window: string;
  /** Limite explícito do aluno; null = sem limite. */
  dailyCap: number | null;
  deliveredToday: number;
  pendingToday: number;
  remaining: number | null;
  at: string | null;
  intents: string[];
  slots: Array<{
    dayOffset: number;
    day: string;
    at: string;
    intent: string;
    formato: MentorRecadoFormato;
  }>;
  items: Array<{
    id: number;
    messageId: number;
    at: string;
    title: string;
    body: string;
    kind?: string;
    route?: string | null;
    intent?: string | null;
    fingerprint?: string | null;
    validUntil?: string | null;
  }>;
  pausedUntil: string | null;
  guard: ReturnType<typeof buildMentorNativeGuard>;
  snapshot: MentorNativeSnapshot;
  proactiveConfig?: ReturnType<typeof buildMentorProactiveConfig>;
  feedback: MentorLearnedPreferences & {
    intentCooldowns?: Record<
      string,
      { until: number; count: number; cooldownDays: number }
    >;
  };
}> {
  const {
    policyData,
    agenda,
    capChoice,
    snapshotBase,
    progress,
    quietWindow,
    address,
    proactiveConfig,
  } = await localMentorPolicyDataFor();
  const today = localDayISO();
  // Fase 0: pausa do dono cala o push também no aparelho.
  const planUser = await ensureLocalUser();
  const pausedUntil = mentorPausedUntil(
    {
      mentorPausedUntil: planUser.settings?.mentorPausedUntil as string | null,
    },
    Date.now(),
  );
  if (pausedUntil != null) {
    const pausedFeedback = await localMentorFeedbackEvents();
    const pausedLearned = learnMentorPreferences(pausedFeedback);
    return {
      today,
      window: `${today}:${MENTOR_WEEK_DAYS}`,
      dailyCap: explicitMentorDailyCap(capChoice),
      deliveredToday: 0,
      pendingToday: 0,
      remaining: 0,
      at: null,
      intents: [],
      slots: [],
      items: [],
      pausedUntil: new Date(pausedUntil).toISOString(),
      guard: buildMentorNativeGuard(
        policyData,
        pausedUntil,
        Date.now(),
        quietWindow,
      ),
      snapshot: finalizeMentorNativeSnapshot(snapshotBase, {
        pausedUntil,
        dailyCap: 0,
        deliveredToday: 0,
        quietWindow,
        preferredHour: null,
        tone: pausedLearned.tone,
        address,
        ledger: localMentorJsLedger(),
        intentCooldownUntil: {},
        intentCooldownMs: {},
        scheduled: agenda
          .filter((item) => item.kind !== "follow_up" && item.intent)
          .map((item) => ({
            intent: item.intent!,
            fingerprint: item.fingerprint ?? null,
            at: Date.parse(item.at),
          })),
        deliveryWindows: proactiveConfig.deliveryWindows,
        intentControls: proactiveConfig.intentControls,
        intentFade: {},
        weeklyPlan: proactiveConfig.weeklyPlan,
        studyWithoutNotification: proactiveConfig.studyWithoutNotification,
      }),
      proactiveConfig,
      feedback: neutralMentorFeedback(pausedLearned),
    };
  }
  await localDetectIgnoredRecados();
  const feedbackEvents = await localMentorFeedbackEvents();
  const learned = learnMentorPreferences(feedbackEvents);
  const turns = await localMentorTurnList({ limit: 100 });
  // Follow-up não entra na conta proativa do dia.
  const jsLedger = localMentorJsLedger();
  // Entrega do worker com o app fechado entra na conta do dia (status e
  // limite explícito, quando existe).
  const deliveredToday = Math.max(
    mentorProactiveDeliveredCount(turns.turns),
    mentorNativeLedgerDeliveredOn(jsLedger, today),
  );
  const pendingToday = agenda.filter(
    (item) => item.kind !== "follow_up" && localDayFrom(item.at) === today,
  );
  const now = Date.now();
  const deliveredForAging = await localMentorAgendaList({
    state: "delivered",
  });
  const agingHistory = [
    ...deliveredForAging
      .filter((item) => item.fingerprint)
      .map((item) => ({
        fingerprint: item.fingerprint!,
        at: Date.parse(item.deliveredAt ?? item.at),
      })),
    ...mentorNativeLedgerHistory(jsLedger),
  ];
  const extraSignals = buildMentorExtraSignals(policyData, progress);
  const allIntents = mentorIntentsWithData(policyData, agingHistory, now);
  const lastDeliveredByIntent = new Map<string, number>();
  for (const row of agingHistory) {
    const intent = row.fingerprint.split("|")[0];
    lastDeliveredByIntent.set(
      intent,
      Math.max(lastDeliveredByIntent.get(intent) ?? 0, row.at),
    );
  }
  const intentAllowed = (intent: string) =>
    mentorIntentControlAllows(
      proactiveConfig.intentControls[intent],
      now,
      lastDeliveredByIntent.get(intent) ?? null,
    );
  const intents = allIntents.filter((intent) => intentAllowed(intent));
  const liveExtras = extraSignals.filter((signal) =>
    intentAllowed(signal.intent),
  );
  const dailyCap = explicitMentorDailyCap(capChoice);
  const sharedCap = mentorCapForShared(dailyCap);
  const candidates = planMentorWeek({
    now,
    days: MENTOR_WEEK_DAYS,
    dailyCapChoice: sharedCap,
    deliveredToday,
    pendingToday: pendingToday.length,
    intents,
    preferredHour: null,
    quietWindow,
    deliveryWindows: proactiveConfig.deliveryWindows,
    occupiedAts: agenda
      .filter((item) => item.kind !== "follow_up")
      .map((item) => Date.parse(item.at)),
    signals: buildMentorSignalsV2(policyData),
    history: agingHistory,
  });
  // Plano persistente igual ao servidor: abrir amanhã não refaz a semana.
  const persistedPlan = sanitizeMentorPersistedPlan(
    (planUser.settings as any)?.mentorBeatPlanV21,
  );
  // Dedupe de transição: a agenda pendente pré-existente e o que já
  // saiu hoje alimentam intents/times por dia, para o plano novo (sem
  // teto) completar só os intents que faltam em vez de duplicar os que
  // já estão agendados/entregues no mesmo ciclo. Não é cooldown: no
  // dia seguinte o intent volta.
  const existingByDay = new Map<string, MentorDayLoad>();
  for (const item of agenda) {
    if (item.kind === "follow_up") continue;
    const at = Date.parse(item.at);
    const day = localDayFrom(item.at);
    if (!day || !Number.isFinite(at) || day < today) continue;
    const load = existingByDay.get(day) ?? {
      delivered: 0,
      times: [],
      intents: [],
    };
    load.times.push(at);
    if (item.intent) load.intents!.push(item.intent);
    existingByDay.set(day, load);
  }
  const todayLoad = existingByDay.get(today) ?? {
    delivered: 0,
    times: [],
    intents: [],
  };
  todayLoad.delivered = deliveredToday;
  todayLoad.intents ??= [];
  for (const item of deliveredForAging) {
    if (item.kind === "follow_up") continue;
    const deliveredAt = item.deliveredAt ?? item.at;
    if (localDayFrom(deliveredAt) !== today) continue;
    if (item.intent) todayLoad.intents.push(item.intent);
    const at = Date.parse(deliveredAt);
    if (Number.isFinite(at) && !todayLoad.times.includes(at))
      todayLoad.times.push(at);
  }
  existingByDay.set(today, todayLoad);
  const builtPlan = buildPersistentMentorPlan({
    now,
    today,
    days: MENTOR_WEEK_DAYS,
    cap: sharedCap,
    intents,
    candidates: candidates.map((slot) => ({
      day: slot.day,
      dayOffset: slot.dayOffset,
      at: slot.at,
      intent: slot.intent,
      formato: slot.formato,
    })),
    persisted: persistedPlan,
    liveIntents: new Set<string>([
      ...allIntents,
      ...extraSignals.map((signal) => signal.intent),
    ]),
    generatedAts: new Set(
      agenda
        .filter((item) => item.kind !== "follow_up")
        .map((item) => Date.parse(item.at)),
    ),
    existingByDay,
    extras: liveExtras.map((signal) => ({
      intent: signal.intent,
      targetDayOffset: signal.targetDayOffset,
    })),
    deliveryWindows: proactiveConfig.deliveryWindows,
  });
  const slots = builtPlan.slots;
  if (
    JSON.stringify(builtPlan.persisted.slots) !==
      JSON.stringify(persistedPlan?.slots ?? null) ||
    builtPlan.persisted.anchorDay !== persistedPlan?.anchorDay
  ) {
    await localUpdateSettings({
      mentorBeatPlanV21: builtPlan.persisted,
    } as any);
  }
  // Fila fresca: motivo morto sai da agenda e a ignição ressincroniza o nativo.
  const liveIntents = new Set<string>([
    ...buildMentorSignalsV2(policyData).map((row) => row.intent),
    ...allIntents,
    ...extraSignals.map((signal) => signal.intent),
  ]);
  for (const item of agenda) {
    if (item.kind === "follow_up" || !item.intent) continue;
    const atMs = Date.parse(item.at);
    const expired =
      atMs + 45 * 60 * 1000 <= now ||
      (item.validUntil != null && Date.parse(item.validUntil) <= now);
    const blocked = !intentAllowed(item.intent);
    if (!expired && (atMs <= now || (liveIntents.has(item.intent) && !blocked)))
      continue;
    const cancelReason = expired
      ? "expirado_suprimido"
      : blocked
        ? "intencao_pausada"
        : "motivo_morto";
    await localMentorAgendaSetState({
      id: item.id,
      state: "cancelled",
      reason: cancelReason,
    });
    if (item.messageId) await db.mentorMessage.bulkDelete([item.messageId]);
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: `agenda:${item.id}`,
      skipReason: cancelReason,
      delivered: false,
    });
    item.state = "cancelled";
  }

  const deliveredAgenda = deliveredForAging;
  return {
    today,
    window: `v21:${builtPlan.persisted.anchorDay}:${MENTOR_WEEK_DAYS}`,
    dailyCap,
    deliveredToday,
    pendingToday: pendingToday.length,
    remaining:
      dailyCap == null
        ? null
        : Math.max(0, dailyCap - deliveredToday - pendingToday.length),
    at: slots[0] ? new Date(slots[0].at).toISOString() : null,
    intents: [...intents, ...liveExtras.map((signal) => signal.intent)],
    slots: slots.map((slot) => ({
      dayOffset: slot.dayOffset,
      day: slot.day,
      at: new Date(slot.at).toISOString(),
      intent: slot.intent,
      formato: slot.formato,
    })),
    // Fila proativa futura completa para preservar/reparar sem duplicar.
    // Follow-up tem fila nativa própria (mentorFollowUpNative): não entra
    // aqui para a semana nunca apagar o lembrete do aluno, nem o contrário.
    items: agenda
      .filter(
        (item) =>
          item.kind !== "follow_up" &&
          item.state === "pending" &&
          Date.parse(item.at) > now,
      )
      .map((item) => ({
        id: item.notificationId,
        messageId: item.messageId,
        at: item.at,
        title: item.title || "Mentor SOE",
        body: item.body ?? "",
        kind: item.kind ?? "recado",
        route: item.actionRoute ?? null,
        intent: item.intent ?? null,
        fingerprint: item.fingerprint ?? null,
        validUntil: item.validUntil ?? null,
      })),
    pausedUntil: null,
    guard: buildMentorNativeGuard(policyData, null, Date.now(), quietWindow),
    snapshot: finalizeMentorNativeSnapshot(snapshotBase, {
      pausedUntil: null,
      dailyCap: sharedCap,
      deliveredToday,
      quietWindow,
      preferredHour: null,
      tone: learned.tone,
      address,
      ledger: jsLedger,
      intentCooldownUntil: {},
      intentCooldownMs: {},
      history: [
        ...deliveredAgenda
          .filter((item) => item.fingerprint)
          .map((item) => ({
            fingerprint: item.fingerprint!,
            at: Date.parse(item.deliveredAt ?? item.at),
          })),
        ...mentorNativeLedgerHistory(jsLedger),
      ],
      scheduled: agenda
        .filter(
          (item) =>
            item.kind !== "follow_up" &&
            item.state === "pending" &&
            item.intent,
        )
        .map((item) => ({
          intent: item.intent!,
          fingerprint: item.fingerprint ?? null,
          at: Date.parse(item.at),
        })),
      deliveryWindows: proactiveConfig.deliveryWindows,
      intentControls: proactiveConfig.intentControls,
      intentFade: {},
      weeklyPlan: proactiveConfig.weeklyPlan,
      studyWithoutNotification: proactiveConfig.studyWithoutNotification,
    }),
    proactiveConfig,
    feedback: neutralMentorFeedback(learned),
  };
}

/** Painel de eficácia no celular: mesma agregação do servidor. */
export async function localMentorEfficacy() {
  const [agenda, turns, feedback, user, revisions, errors, opportunities] =
    await Promise.all([
      localMentorAgendaList({ state: "delivered" }),
      localMentorTurnHistory({ limit: 400 }),
      localMentorFeedbackEvents(),
      ensureLocalUser(),
      localRevisionList(),
      localGetQuestionErrors({ allForAnalysis: true }).then(
        (rows) => rows.items,
      ),
      localMentorOpportunityList({ limit: 500 }),
    ]);
  const settings = user.settings as any;
  const deliveredCount =
    agenda.filter((item) => item.kind !== "follow_up").length +
    turns.filter(
      (turn) =>
        turn.delivered &&
        turn.messageId != null &&
        !String(turn.contextHash ?? "").startsWith("follow_up:") &&
        !String(turn.contextHash ?? "").startsWith("agenda:"),
    ).length;
  const efficacy = buildMentorEfficacyPanel({
    agenda,
    turns,
    feedback,
    settings,
    revisions,
    errors,
    opportunities,
    attempts: Array.isArray(settings?.questionAttempts)
      ? settings.questionAttempts
      : [],
  });
  return {
    ...efficacy,
    coverage: {
      agendaDelivered: agenda.filter((item) => item.kind !== "follow_up")
        .length,
      turnDelivered:
        deliveredCount -
        agenda.filter((item) => item.kind !== "follow_up").length,
      nativeWorker: "sem_registro_no_servidor" as const,
      note: "Eficácia conta recados com entrega registrada no aparelho (agenda e turnos); notificações do worker sem esse registro ficam fora.",
    },
  };
}

/** 6.10.2: cancela só o futuro ainda não entregue e apaga os rascunhos. */
export async function localMentorClearFutureAgenda(input?: {
  keepNotificationIds?: number[];
}): Promise<{
  cancelled: number;
  messages: number;
}> {
  const today = localDayISO();
  const agenda = await localMentorAgendaList({ state: "pending" });
  const keep = new Set(input?.keepNotificationIds ?? []);
  // Follow-up é compromisso do aluno: o plano da semana não mexe nele.
  // keepNotificationIds preserva substituto confirmado e antigo sem substituto.
  const future = agenda.filter(
    (item) =>
      localDayFrom(item.at) !== today &&
      item.kind !== "follow_up" &&
      !keep.has(item.notificationId),
  );
  for (const item of future) {
    await localMentorAgendaSetState({ id: item.id, state: "cancelled" });
  }
  const ids = future.map((item) => item.messageId).filter(Boolean);
  if (ids.length > 0) await db.mentorMessage.bulkDelete(ids);
  return { cancelled: future.length, messages: ids.length };
}

export async function localMentorProactiveTurn(input: {
  apiKey?: string;
  provider?: AiProvider;
  dailyCap?: number;
  at?: number;
  intent?: string;
  planDay?: number;
  formato?: MentorRecadoFormato;
  replaceAt?: boolean;
}): Promise<{
  delivered: boolean;
  skipReason: string | null;
  messageId: number | null;
  notificationId: number | null;
  at: string | null;
  text: string | null;
  notificationBody: string | null;
  citations: Array<{ field: string; label: string; value: string }>;
  usedTemplate: boolean;
  contextHash: string | null;
  intent: string | null;
  planDay: number;
  formato: MentorRecadoFormato | null;
  pendingAgenda: number;
  actionRoute: string | null;
  actionLabel: string | null;
  fingerprint: string | null;
}> {
  const { policyData, facts, agenda, capChoice, progress } =
    await localMentorPolicyDataFor();
  const today = localDayISO();
  const emptyTurn = {
    messageId: null,
    notificationId: null,
    at: null,
    text: null,
    notificationBody: null,
    citations: [] as Array<{ field: string; label: string; value: string }>,
    usedTemplate: false,
    contextHash: null as string | null,
    formato: null,
    pendingAgenda: agenda.length,
    actionRoute: null,
    actionLabel: null,
    fingerprint: null,
  };
  // Fase 0: pausa do dono cala o recado antes de qualquer IA ou agenda.
  const localPauseSettings = (await ensureLocalUser()).settings;
  const pauseReason = mentorPauseSkipReason(
    {
      mentorPausedUntil: localPauseSettings?.mentorPausedUntil as string | null,
    },
    Date.now(),
  );
  if (pauseReason) {
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: `pausado_ate:${today}`,
      skipReason: pauseReason,
      delivered: false,
    });
    return {
      ...emptyTurn,
      delivered: false,
      skipReason: pauseReason,
      contextHash: `pausado_ate:${today}`,
      intent: input.intent ?? null,
      planDay: Math.max(0, Math.round(input.planDay ?? 0)),
    };
  }
  const planDay = Math.max(0, Math.round(input.planDay ?? 0));
  const futureDay = planDay > 0;
  const intent = input.intent;
  const at = new Date(input.at ?? Date.now() + 60_000);

  const turns = (
    await db.mentorTurn.where("userId").equals(LOCAL_USER_ID).toArray()
  ).filter((turn) => localDayFrom(turn.at) === today);
  const deliveredToday = mentorProactiveDeliveredCount(turns);
  const allTurns = await db.mentorTurn
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const lastDelivered = [...allTurns]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .find((turn) => turn.delivered);

  const recentMessages = await localMentorMessageList({ limit: 120 });
  const fourteenDaysAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const feedbackEvents = await localMentorFeedbackEvents();
  const learned = learnMentorPreferences(feedbackEvents);
  const extraSignals = buildMentorExtraSignals(policyData, progress);
  const extraSignal = isMentorExtraIntent(intent)
    ? extraSignals.find((row) => row.intent === intent)
    : undefined;
  const dailyCap = explicitMentorDailyCap(capChoice);
  const sharedCap = mentorCapForShared(dailyCap);
  const skipTurn = async (skipReason: string) => {
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: `beat:${intent ?? "sem_intent"}|${planDay}`,
      skipReason,
      delivered: false,
      at: futureDay ? at.toISOString() : undefined,
    });
    return {
      ...emptyTurn,
      delivered: false,
      skipReason,
      intent: intent ?? null,
      planDay,
    };
  };
  if (isMentorExtraIntent(intent)) {
    if (!extraSignal || extraSignal.targetDayOffset !== planDay)
      return skipTurn("motivo_morto");
  }
  const signalsV2 = buildMentorSignalsV2(policyData);
  const signal = extraSignal
    ? {
        intent: extraSignal.intent,
        fingerprint: extraSignal.fingerprint,
        action: extraSignal.action,
      }
    : intent
      ? signalsV2.find((row) => row.intent === intent)
      : undefined;
  if (signal) {
    // Sem cooldown de fato: janela 0 desliga o padrão de 72h (igual servidor).
    const deliveredAgenda = await localMentorAgendaList({
      state: "delivered",
    });
    const history = deliveredAgenda
      .filter((item) => item.fingerprint)
      .map((item) => ({
        fingerprint: item.fingerprint!,
        at: Date.parse(item.deliveredAt ?? item.at),
      }));
    if (
      !mentorFactIsNovel(
        signal.fingerprint,
        history,
        Math.max(Date.now(), at.getTime()),
        0,
      )
    ) {
      await localMentorTurnRecord({
        kind: "proactive",
        contextHash: `novidade:${signal.fingerprint}`,
        skipReason: "sem_novidade_fato",
        delivered: false,
        at: futureDay ? at.toISOString() : undefined,
      });
      return {
        ...emptyTurn,
        delivered: false,
        skipReason: "sem_novidade_fato",
        intent: intent ?? null,
        planDay,
      };
    }
  }

  // Sem cadência de conversa nem teto de perguntas: formato pedido sai.
  const requestedFormato: MentorRecadoFormato = input.formato ?? "relatorio";
  const formato: MentorRecadoFormato = requestedFormato;

  // Plano B determinístico do assunto, ANTES do template genérico: primeiro o
  // formato pedido, depois o outro.
  const fallbacks: Array<{ text: string; formato: MentorRecadoFormato }> = [];
  if (extraSignal) {
    fallbacks.push({
      text: extraSignal.fact,
      formato:
        extraSignal.intent === "checkin_semanal" ? "conversa" : "relatorio",
    });
  } else if (intent) {
    const requestedFallback = mentorIntentFallback(
      intent as MentorIntent,
      policyData,
      formato,
    );
    if (requestedFallback) fallbacks.push({ text: requestedFallback, formato });
    // Slot de relatório nunca vira conversa por fallback.
    if (requestedFormato === "conversa" && formato === "conversa") {
      const relatorioFallback = mentorIntentFallback(
        intent as MentorIntent,
        policyData,
        "relatorio",
      );
      if (relatorioFallback && relatorioFallback !== requestedFallback)
        fallbacks.push({ text: relatorioFallback, formato: "relatorio" });
    }
  }

  // Carga do dia-alvo: só importa com limite explícito do aluno.
  const targetDay = localDayFrom(at) ?? today;
  const deliveredAgendaAll = await localMentorAgendaList({
    state: "delivered",
  });
  const targetTimes: number[] = [];
  for (const item of agenda) {
    if (item.kind === "follow_up" || localDayFrom(item.at) !== targetDay)
      continue;
    const parsed = Date.parse(item.at);
    if (Number.isFinite(parsed)) targetTimes.push(parsed);
  }
  let targetDelivered = 0;
  for (const item of deliveredAgendaAll) {
    if (item.kind === "follow_up") continue;
    const deliveredAt = Date.parse(item.deliveredAt ?? item.at);
    if (!Number.isFinite(deliveredAt)) continue;
    if (localDayFrom(new Date(deliveredAt)) !== targetDay) continue;
    targetDelivered += 1;
    targetTimes.push(deliveredAt);
  }
  if (targetDay === today) {
    targetDelivered = Math.max(targetDelivered, deliveredToday);
    for (const turn of turns) {
      if (!turn.delivered) continue;
      if (String(turn.contextHash ?? "").startsWith("follow_up:")) continue;
      const parsed = Date.parse(turn.at);
      if (Number.isFinite(parsed) && !targetTimes.includes(parsed))
        targetTimes.push(parsed);
    }
  }
  // Fallback final é o fato do próprio sinal, nunca template genérico.
  if (!extraSignal && signal && "fact" in signal && signal.fact) {
    fallbacks.push({ text: signal.fact, formato: "relatorio" });
  }
  const policyContext: MentorPolicyContext = {
    now: Date.now(),
    data: policyData,
    facts: factsToPolicyFacts(
      facts.map((fact) => ({
        kind: fact.kind,
        key: fact.key,
        value: fact.value,
        confidence: fact.confidence,
      })),
    ),
    dailyCap: sharedCap,
    deliveredToday: targetDelivered,
    allowedNumbers: extraSignal?.numbers ?? [],
    intent: intent ?? undefined,
    factNumbers:
      extraSignal?.numbers ??
      (signal && "fact" in signal && signal.fact
        ? extractNumbers(signal.fact)
        : []),
    lastDeliveredContextHash: futureDay
      ? null
      : ((lastDelivered as any)?.contextHash ?? null),
    recentTexts: recentMessages
      .filter(
        (message) =>
          message.role === "assistant" &&
          Date.parse(message.createdAt) >= fourteenDaysAgo,
      )
      .map((message) => message.content),
    contextSalt: intent
      ? `${intent}|${planDay}`
      : planDay > 0
        ? `plano|${planDay}`
        : undefined,
    formato,
    fallbacks,
  };

  // Plano retomado não duplica. Com replaceAt, o antigo do mesmo horário só
  // sai depois que o guard aprovar o novo; se calar, ele continua valendo.
  const replaceableAt = agenda.filter(
    (item) =>
      item.state === "pending" &&
      item.at === at.toISOString() &&
      item.kind !== "follow_up",
  );
  if (
    agenda.some(
      (item) =>
        item.state === "pending" &&
        item.at === at.toISOString() &&
        // Follow-up no mesmo horário não bloqueia o recado: são filas e
        // canais diferentes, os dois entregam.
        item.kind !== "follow_up" &&
        !input.replaceAt,
    )
  ) {
    return {
      ...emptyTurn,
      delivered: false,
      skipReason: "ja_agendado",
      contextHash: computeContextHash(policyContext),
      intent: intent ?? null,
      planDay,
    };
  }
  const sameContext =
    !futureDay &&
    (lastDelivered as any)?.contextHash ===
      computeContextHash({ ...policyContext, deliveredToday: 0 } as any);
  if (!sameContext && dailyCap != null) {
    const slotFits = mentorSlotFits({
      at: at.getTime(),
      cap: dailyCap,
      load: { delivered: targetDelivered, times: targetTimes },
      replaceAt: input.replaceAt ? at.getTime() : null,
      gapMs: 0,
    });
    if (!slotFits.ok) return skipTurn(slotFits.reason);
  }

  // Reflexão no recado: sincroniza dos dados reais e as linhas entram no
  // prompt; na entrega, o pensamento do assunto é marcado entregue e o
  // acesso às notas é registrado. Falha aqui não cala o recado: o erro
  // já ficou gravado no status pela sincronização.
  const reflection = await localMentorReflectionContext();
  const reflectionBlock =
    reflection.lines.length > 0
      ? `\nREFLEXÃO DO MENTOR (episódios, padrões e pensamentos dos registros do aluno; hipótese não validada não é fato):\n${reflection.lines.join("\n")}`
      : "";
  let candidate: string | null = null;
  if (input.apiKey && !extraSignal) {
    const historico = mentorHistoryBlock(recentMessages);
    try {
      const prompt = intent
        ? mentorIntentPrompt({
            intent: intent as MentorIntent,
            dayOffset: planDay,
            data: policyData,
            facts: factsToPromptLines(facts, 6),
            historico,
            formato,
            address: mentorAddressFromFacts(facts),
          })
        : `Você é o Mentor SOE. Escreva UM recado proativo de no máximo 2 frases.
Use pelo menos um dado real abaixo, não invente, não use clichê, não repita.
${mentorAddressPromptBlock(mentorAddressFromFacts(facts))}
${mentorFormatInstruction(formato, Boolean(intent && historico?.trim()))}
Responda só o texto.

DADOS:
- Revisões pendentes hoje: ${policyData.pendingRevisions ?? 0}
- Disciplinas com acerto baixo: ${(policyData.weakDisciplines ?? []).map((d) => `${d.name} ${d.accuracy}%`).join("; ") || "nenhuma"}
- Fatos do aluno: ${factsToPromptLines(facts, 8).join(" | ") || "nenhum"}`;
      const toneLine =
        learned.tone === "direto"
          ? "\nTom: direto e curto, sem rodeio (feedback do aluno)."
          : learned.tone === "acolhedor"
            ? "\nTom: acolhedor, reconheça o esforço sem clichê."
            : "";
      candidate = (
        await callAiProvider(
          input.provider ?? "gemini",
          input.apiKey,
          prompt + reflectionBlock + toneLine,
          400,
        )
      )
        .trim()
        .slice(0, 400);
    } catch {
      candidate = null;
    }
  }

  const verdict = decideMentorDelivery(
    candidate ? { text: candidate, kind: "briefing" } : null,
    policyContext,
  );

  if (verdict.action === "silence") {
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: verdict.contextHash,
      skipReason: verdict.skipReason ?? "sem_dado_verificavel",
      delivered: false,
      at: futureDay ? at.toISOString() : undefined,
    });
    return {
      ...emptyTurn,
      delivered: false,
      skipReason: verdict.skipReason ?? null,
      contextHash: verdict.contextHash,
      intent: intent ?? null,
      planDay,
    };
  }

  if (input.replaceAt && replaceableAt.length > 0) {
    for (const item of replaceableAt) {
      await localMentorAgendaSetState({
        id: item.id,
        state: "cancelled",
        reason: "substituido_por_plano_novo",
      });
    }
    const oldIds = replaceableAt.map((item) => item.messageId).filter(Boolean);
    if (oldIds.length > 0) await db.mentorMessage.bulkDelete(oldIds);
  }

  const message = await localMentorMessageAppend({
    role: "assistant",
    content: verdict.text!,
    kind: verdict.kind ?? "briefing",
    citations: verdict.citations,
    proactive: signal
      ? {
          intent: signal.intent,
          fingerprint: signal.fingerprint,
          actionRoute: signal.action.route,
          actionLabel: signal.action.label,
          ...mentorWhyNow({
            intent: signal.intent,
            fact: (signal as any).fact,
          }),
        }
      : null,
  });
  // Corpo curto na notificação; o chat guarda o texto inteiro.
  const notificationBody = mentorNotificationBody(verdict.text!);
  const [agendaItem] = await localMentorAgendaSchedule({
    items: [
      {
        at: at.toISOString(),
        messageId: message.id,
        title: "Mentor SOE",
        body: notificationBody,
        intent: intent ?? signal?.intent,
        fingerprint: signal?.fingerprint,
        actionRoute: signal?.action.route,
        actionLabel: signal?.action.label,
        validUntil: new Date(
          at.getTime() + MENTOR_RECADO_VALIDITY_MS,
        ).toISOString(),
      },
    ],
  });
  await localMentorTurnRecord({
    kind: "proactive",
    contextHash: verdict.contextHash,
    delivered: !futureDay,
    messageId: message.id,
    at: futureDay ? at.toISOString() : undefined,
  });

  // Recado entregue usando pensamento da reflexão: marca só o(s)
  // pensamento(s) do assunto que estavam nas linhas do contexto e
  // registra o acesso às notas que entraram. Recado futuro (agenda)
  // ainda não foi entregue ao aluno: nada é marcado agora. Falha do
  // registro não desfaz a entrega, mas fica gravada no status.
  if (!futureDay && reflection.lines.length > 0) {
    try {
      const usedThoughtIds = reflectionThoughtsUsedInRecado(
        reflection.rankedThoughts,
        reflection.topThoughtIds,
        {
          topic: (signal as any)?.topic ?? null,
          discipline: (signal as any)?.discipline ?? null,
          text: verdict.text ?? null,
        },
      );
      if (usedThoughtIds.length > 0) {
        await markReflectionThoughtsDelivered(
          localMentorReflectionAdapter(),
          usedThoughtIds,
        );
      }
      if (reflection.topNoteIds.length > 0) {
        await recordReflectionContextAccess(
          localMentorReflectionAdapter(),
          reflection.topNoteIds,
        );
      }
    } catch (error) {
      writeMentorReflectionSyncStatus({
        at: Date.now(),
        ok: false,
        error: `registro da entrega da reflexão falhou: ${
          error instanceof Error ? error.message : String(error ?? "erro")
        }`,
        ingested: reflection.ingested,
        notes: reflection.counts.notes,
        activeInsights: reflection.counts.activeInsights,
        pendingThoughts: reflection.counts.thoughtsPending,
        cacheHit: reflection.cacheHit,
      });
    }
  }

  return {
    delivered: true,
    skipReason: null,
    messageId: message.id,
    notificationId: agendaItem?.notificationId ?? null,
    at: at.toISOString(),
    text: verdict.text ?? null,
    notificationBody,
    citations: verdict.citations ?? [],
    usedTemplate: verdict.usedTemplate ?? false,
    contextHash: verdict.contextHash,
    intent: intent ?? null,
    planDay,
    formato: verdict.formato ?? "relatorio",
    pendingAgenda: agenda.length,
    actionRoute: signal?.action.route ?? null,
    actionLabel: signal?.action.label ?? null,
    fingerprint: signal?.fingerprint ?? null,
  };
}

/**
 * 6.10.2: estatística do rodízio de chaves (só fingerprint). Fora do
 * export/import de propósito: hash de chave não serve em outro aparelho.
 */
export async function localAiKeyStatsList(): Promise<AiKeyStatRecord[]> {
  return db.aiKeyStat.toArray();
}

export async function localAiKeyStatsSave(
  stats: AiKeyStatRecord[],
): Promise<number> {
  const rows = (stats ?? []).map((row) => ({ ...row }));
  if (rows.length > 0) await db.aiKeyStat.bulkPut(rows);
  return rows.length;
}

/** Deslocamento persistido do rodízio (não é estatística, é cursor). */
export async function localAiRotationOffset(): Promise<number> {
  const row = await db.counters.get("aiRotationOffset");
  const value = Number(row?.value ?? 0);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

export async function localSaveAiRotationOffset(offset: number): Promise<void> {
  await db.counters.put({
    key: "aiRotationOffset",
    value: Math.max(0, Math.round(offset) || 0),
  });
}

export async function localMentorTurnList(input?: { limit?: number }): Promise<{
  today: string;
  deliveredToday: number;
  turns: MentorTurnRecord[];
}> {
  const today = localDayISO();
  const turns = (
    await db.mentorTurn.where("userId").equals(LOCAL_USER_ID).toArray()
  )
    .filter((turn) => localDayFrom(turn.at) === today)
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  return {
    today,
    deliveredToday: turns.filter((turn) => turn.delivered).length,
    turns: turns.slice(-(input?.limit ?? 20)),
  };
}

/** Histórico de turnos do aluno, mais novos por último (paridade com servidor). */
export async function localMentorTurnHistory(input?: {
  limit?: number;
}): Promise<MentorTurnRecord[]> {
  const rows = await db.mentorTurn
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .slice(-(input?.limit ?? 400));
}

export async function localMentorThreadList(): Promise<
  Array<MentorThread & { messageCount: number; lastMessageAt: string | null }>
> {
  const threads = await db.mentorThread
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const result: Array<
    MentorThread & { messageCount: number; lastMessageAt: string | null }
  > = [];
  for (const thread of threads) {
    const messages = await db.mentorMessage
      .where("threadId")
      .equals(thread.id)
      .toArray();
    result.push({
      ...thread,
      messageCount: messages.length,
      lastMessageAt:
        messages.sort((a, b) => a.id - b.id)[messages.length - 1]?.createdAt ??
        null,
    });
  }
  return result.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function localMentorThreadCreate(input?: {
  title?: string;
}): Promise<{ thread: MentorThread }> {
  const iso = new Date().toISOString();
  const thread: MentorThread = {
    id: await incCounter("mentorThread"),
    userId: LOCAL_USER_ID,
    title: (input?.title || "Nova Conversa").slice(0, 80),
    createdAt: iso,
    updatedAt: iso,
    source: "main",
  };
  await db.mentorThread.put(thread);
  return { thread };
}

export async function localMentorThreadDelete(input: {
  threadId: number;
}): Promise<{ deleted: boolean }> {
  const thread = await db.mentorThread.get(input?.threadId);
  if (!thread || thread.userId !== LOCAL_USER_ID) return { deleted: false };
  await db.mentorMessage.where("threadId").equals(thread.id).delete();
  await db.mentorThread.delete(thread.id);
  return { deleted: true };
}

export async function localMentorMessageAppendProc(input: {
  threadId?: number;
  role: "assistant" | "user";
  content: string;
  createdAt?: string;
  kind?: string;
  notificationId?: number;
  workerKey?: string;
}): Promise<{ message: MentorMessage }> {
  if (!input.workerKey)
    return { message: await localMentorMessageAppend(input) };
  return db.transaction(
    "rw",
    [db.mentorMessage, db.mentorThread, db.counters],
    async () => {
      const existing = await db.mentorMessage
        .where("userId")
        .equals(LOCAL_USER_ID)
        .filter((item) => item.workerKey === input.workerKey)
        .first();
      return { message: existing ?? (await localMentorMessageAppend(input)) };
    },
  );
}

//
// Auditoria silenciosa no aparelho: item, evidência e decisão. Sem texto de
// mensagem, sem enunciado, sem chamada de IA ou rede no ciclo.

export type MentorOpportunityDraft = Omit<
  MentorOpportunityRecord,
  "id" | "userId"
>;

export async function localMentorOpportunityList(input?: {
  state?: MentorOpportunityState;
  limit?: number;
}): Promise<MentorOpportunityRecord[]> {
  const rows = await db.mentorOpportunity
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows
    .filter((row) => (input?.state ? row.state === input.state : true))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, Math.max(1, Math.min(1000, input?.limit ?? 500)));
}

export async function localMentorCurrentMission() {
  return selectMentorMission(
    await localMentorOpportunityList({ state: "offered" }),
  );
}

export async function localMentorOpportunityUpsert(
  draft: MentorOpportunityDraft,
): Promise<MentorOpportunityRecord> {
  const existing = await db.mentorOpportunity
    .where("key")
    .equals(draft.key)
    .first();
  if (existing && existing.state === "prepared") {
    const next: MentorOpportunityRecord = {
      ...existing,
      kind: draft.kind,
      topicId: draft.topicId ?? null,
      disciplineId: draft.disciplineId ?? null,
      topicName: draft.topicName ?? null,
      disciplineName: draft.disciplineName ?? null,
      signalCount: draft.signalCount ?? null,
      validUntil: draft.validUntil,
      urgency: draft.urgency,
      evidence: draft.evidence,
      prepared: draft.prepared,
    };
    await db.mentorOpportunity.put(next);
    return next;
  }
  if (existing) return existing;
  const row: MentorOpportunityRecord = {
    ...draft,
    id: await incCounter("mentorOpportunity"),
    userId: LOCAL_USER_ID,
    state: draft.state ?? "prepared",
  };
  await db.mentorOpportunity.put(row);
  return row;
}

export async function localMentorOpportunitySetState(
  id: number,
  state: MentorOpportunityState,
  patch: {
    decision?: MentorOpportunityDecision | null;
    pushDecision?: MentorOpportunityDecision | null;
    reactionAt?: string | null;
    text?: string | null;
    format?: "relatorio" | "conversa" | null;
    messageId?: number | null;
    offeredAt?: string | null;
  } = {},
): Promise<MentorOpportunityRecord | null> {
  const row = await db.mentorOpportunity.get(id);
  if (
    !row ||
    row.userId !== LOCAL_USER_ID ||
    (patch.decision && row.state !== "prepared")
  )
    return null;
  const next: MentorOpportunityRecord = {
    ...row,
    state,
    ...("decision" in patch ? { decision: patch.decision ?? null } : {}),
    ...("pushDecision" in patch
      ? { pushDecision: patch.pushDecision ?? null }
      : {}),
    ...("reactionAt" in patch ? { reactionAt: patch.reactionAt ?? null } : {}),
    ...("text" in patch ? { text: patch.text ?? null } : {}),
    ...("format" in patch ? { format: patch.format ?? null } : {}),
    ...("messageId" in patch ? { messageId: patch.messageId ?? null } : {}),
    ...("offeredAt" in patch ? { offeredAt: patch.offeredAt ?? null } : {}),
  };
  await db.mentorOpportunity.put(next);
  return next;
}

/** F2: um único put grava offered + texto + formato + mensagem. */
export async function localMentorOpportunityMarkOffered(
  id: number,
  input: {
    text: string;
    format: "relatorio" | "conversa";
    messageId: number;
    offeredAt: string;
    signalCount?: number | null;
  },
): Promise<MentorOpportunityRecord | null> {
  const row = await db.mentorOpportunity.get(id);
  if (!row || row.userId !== LOCAL_USER_ID) return null;
  const next: MentorOpportunityRecord = {
    ...row,
    state: "offered",
    text: input.text,
    format: input.format,
    messageId: input.messageId,
    offeredAt: input.offeredAt,
    signalCount: input.signalCount ?? null,
    reactionAt: null,
  };
  await db.mentorOpportunity.put(next);
  return next;
}

/** Reação do aluno: item e mensagem, num put só para cada tabela. */

export async function localDeliverMentorOpportunity(
  id: number,
  input: Parameters<typeof localMentorMessageAppend>[0],
  format: "relatorio" | "conversa",
) {
  return db.transaction(
    "rw",
    [db.mentorOpportunity, db.mentorMessage, db.mentorThread, db.counters],
    async () => {
      const row = await db.mentorOpportunity.get(id);
      if (
        !row ||
        row.state !== "prepared" ||
        row.userId !== LOCAL_USER_ID ||
        row.messageId != null
      )
        return null;
      const message = await localMentorMessageAppend(input);
      await localMentorOpportunityMarkOffered(id, {
        text: message.content,
        format,
        messageId: message.id,
        offeredAt: message.createdAt,
        signalCount: row.signalCount,
      });
      return message;
    },
  );
}

export async function localMentorOpportunityReact(input: {
  id: number;
  reaction: "accepted" | "snoozed" | "dismissed";
  at?: string;
  hours?: number;
}): Promise<MentorOpportunityRecord | null> {
  const result = await db.transaction(
    "rw",
    [
      db.mentorOpportunity,
      db.mentorMessage,
      db.revisions,
      db.questionErrors,
      db.users,
      db.topics,
      db.flashcards,
      db.essays,
      db.learningDocs,
    ],
    async () => {
      const row = await db.mentorOpportunity.get(input.id);
      if (!row || row.userId !== LOCAL_USER_ID) return null;
      if (row.state !== "offered") return null;
      const at = input.at ?? new Date().toISOString();
      const prepared =
        input.reaction === "accepted"
          ? availableMentorAction(row, {
              now: Date.parse(at),
              revisions: await db.revisions
                .where("userId")
                .equals(LOCAL_USER_ID)
                .toArray(),
              errors: await db.questionErrors
                .where("userId")
                .equals(LOCAL_USER_ID)
                .toArray(),
              settings: (await db.users.get(LOCAL_USER_ID))?.settings ?? {},
              activities:
                row.prepared.type === "atividade"
                  ? await localMentorActivityInputs()
                  : undefined,
            })
          : row.prepared;
      if (!prepared) return null;
      const next: MentorOpportunityRecord = {
        ...row,
        state: input.reaction,
        reactionAt: at,
        prepared,
        ...(input.reaction === "accepted"
          ? { progress: { acceptedAt: at } }
          : {}),
        ...(input.reaction === "snoozed"
          ? { snoozedUntil: mentorResumeAt(Date.parse(at), input.hours) }
          : {}),
      };
      await db.mentorOpportunity.put(next);
      const messages = await db.mentorMessage
        .where("userId")
        .equals(LOCAL_USER_ID)
        .toArray();
      for (const message of messages) {
        if (message.opportunityId !== input.id || !message.opportunity)
          continue;
        await db.mentorMessage.put({
          ...message,
          opportunity: {
            ...message.opportunity,
            state: input.reaction,
            route: prepared.route,
            progress: next.progress,
            snoozedUntil: next.snoozedUntil,
          },
        });
      }
      return next;
    },
  );
  if (result)
    await localMentorFeedbackRecord({
      type: input.reaction,
      intent: result.kind,
    }).catch(() => undefined);
  return result;
}

export async function localObserveMentorOpportunityProgress(
  revisions: Revision[],
  attempts: QuestionAttempt[],
  now: number,
  errors: QuestionError[],
  settings: UserSettings,
  activities: MentorActivityData,
) {
  return db.transaction(
    "rw",
    [db.mentorOpportunity, db.mentorMessage],
    async () => {
      const rows = await db.mentorOpportunity
        .where("userId")
        .equals(LOCAL_USER_ID)
        .toArray();
      let updated = 0;
      for (const row of rows) {
        const patch = nextMentorOpportunity(row, {
          revisions,
          attempts,
          errors,
          settings,
          now,
          activities,
        });
        if (!patch) continue;
        Object.assign(row, patch);
        updated++;
        await db.mentorOpportunity.put(row);
        if (row.messageId == null) continue;
        const message = await db.mentorMessage.get(row.messageId);
        if (
          message?.userId === LOCAL_USER_ID &&
          message.opportunity?.id === row.id
        ) {
          await db.mentorMessage.update(message.id, {
            opportunity: {
              ...message.opportunity,
              state: row.state,
              progress: row.progress,
              route: row.prepared.route,
            },
          });
        }
      }
      return updated;
    },
  );
}

export async function localMentorOpportunityPrune(
  at: number = Date.now(),
): Promise<number> {
  // Todas as linhas do aluno: se ler só as 500 primeiras, o que está fora do
  // topo nunca é podado e o teto do CTO não vale no celular.
  const rows = await db.mentorOpportunity
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const cutoff = new Date(at - 30 * 86_400_000).toISOString();
  const keep = new Set(
    rows
      .filter((row) => String(row.createdAt) >= cutoff)
      // Ordena antes de cortar: as 500 que ficam são as mais novas. O Dexie
      // devolve por id, que no banco real cresce junto com o tempo, mas a
      // garantia tem que ser pelo createdAt (id como desempate).
      .sort((a, b) => {
        const byDate = String(b.createdAt).localeCompare(String(a.createdAt));
        return byDate !== 0 ? byDate : b.id - a.id;
      })
      .slice(0, 500)
      .map((row) => row.id),
  );
  const remove = rows.filter((row) => !keep.has(row.id)).map((row) => row.id);
  if (remove.length > 0) await db.mentorOpportunity.bulkDelete(remove);
  return remove.length;
}

/** Poda local dos turnos: 14 dias, mesma regra do servidor. */
export async function localMentorTurnPrune(
  at: number = Date.now(),
): Promise<number> {
  const rows = await db.mentorTurn
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  const cutoff = at - 14 * 86_400_000;
  const remove = rows
    .filter((row) => {
      const turnAt = Date.parse(String(row.at));
      return !Number.isFinite(turnAt) || turnAt < cutoff;
    })
    .map((row) => row.id);
  if (remove.length > 0) await db.mentorTurn.bulkDelete(remove);
  return remove.length;
}

export async function localMentorClearOpportunities(): Promise<number> {
  const rows = await db.mentorOpportunity
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  await db.mentorOpportunity.bulkDelete(rows.map((row) => row.id));
  return rows.length;
}

/** Entrada crua do modelo/ciclo local: o mesmo que o servidor lê do storage. */
export async function localMentorActivityInputs(): Promise<MentorActivityData> {
  const [topics, flashcards, essays, documents, user] = await Promise.all([
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.flashcards.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.essays.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.learningDocs.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.users.get(LOCAL_USER_ID),
  ]);
  return {
    topics,
    flashcards,
    essays,
    documents,
    settings: user?.settings ?? {},
  };
}

export async function localMentorProactiveInputs(): Promise<{
  topics: Topic[];
  disciplines: Discipline[];
  revisions: Revision[];
  errors: QuestionError[];
  settings: UserSettings;
  facts: MentorFactRecord[];
  flashcards: Flashcard[];
  essays: Essay[];
}> {
  const [
    topics,
    disciplines,
    revisions,
    errors,
    user,
    facts,
    flashcards,
    essays,
  ] = await Promise.all([
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.revisions.where("userId").equals(LOCAL_USER_ID).toArray(),
    localGetQuestionErrors({ allForAnalysis: true }).then((page) => page.items),
    db.users.get(LOCAL_USER_ID),
    localMentorFactList(),
    db.flashcards.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.essays.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);
  return {
    topics,
    disciplines,
    revisions,
    errors,
    // Ciclo local: meta da base velho/sem readAt não confirma a base —
    // o catálogo declara ausência em vez de afirmar a versão antiga.
    settings: settingsWithFreshBankMeta(
      (user?.settings ?? {}) as unknown as UserSettings,
    ),
    facts,
    flashcards,
    essays,
  };
}

export async function localMentorDecisionList(input?: {
  limit?: number;
}): Promise<MentorOpportunityRecord[]> {
  return localMentorOpportunityList({ limit: input?.limit ?? 50 });
}

// ---------------------------------------------------------------------------
// Estado do usuário na base própria (espelho dos procedimentos study.* do
// servidor): favoritos, revisão SM-2 por questão, cadernos próprios e
// histórico por questão. Tabelas Dexie v16; chave natural = qid
// namespaced (`base:<id>`).
// ---------------------------------------------------------------------------

export async function localToggleQuestionBookmark(input: {
  questionId: string;
  snippet?: string;
  banca?: string;
  ano?: number;
  disciplina?: string;
  assunto?: string;
  bankRef?: BankRef;
}): Promise<{ bookmarked: boolean; bookmark: QuestionBookmark | null }> {
  await ensureLocalUser();
  const questionId = String(input.questionId || "").trim();
  if (!questionId) throw new Error("questionId é obrigatório.");
  const existing = await db.questionBookmarks.get(questionId);
  if (existing && existing.userId === LOCAL_USER_ID) {
    await db.questionBookmarks.delete(questionId);
    return { bookmarked: false, bookmark: null };
  }
  const bookmark: QuestionBookmark = {
    id: questionId,
    userId: LOCAL_USER_ID,
    questionId,
    snippet: input.snippet?.slice(0, 600),
    banca: input.banca,
    ano: input.ano,
    disciplina: input.disciplina,
    assunto: input.assunto,
    bankRef: input.bankRef,
    createdAt: now(),
  };
  await db.questionBookmarks.put(bookmark);
  return { bookmarked: true, bookmark };
}

export async function localListQuestionBookmarks(): Promise<
  QuestionBookmark[]
> {
  const rows = await db.questionBookmarks
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows.sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)),
  );
}

export async function localUpsertQuestionReview(input: {
  questionId: string;
  attemptId?: string;
  correct?: boolean;
  quality?: number;
  easeFactor?: number;
  intervalDays?: number;
  repetitions?: number;
  dueAt?: string;
  lastResult?: "correct" | "wrong" | null;
  bankRef?: BankRef;
}): Promise<QuestionReviewState> {
  await ensureLocalUser();
  const questionId = String(input.questionId || "").trim();
  if (!questionId) throw new Error("questionId é obrigatório.");
  return db.transaction("rw", db.questionReviewState, async () => {
    const existing = await db.questionReviewState.get(questionId);
    if (
      input.attemptId &&
      existing?.appliedAttemptIds?.includes(input.attemptId)
    )
      return existing;
    const at = now();
    const fields =
      typeof input.correct === "boolean" || typeof input.quality === "number"
        ? nextQuestionReviewFields(
            existing,
            {
              correct: input.correct ?? (input.quality ?? 0) >= 3,
              quality: input.quality,
            },
            at,
          )
        : {
            ...initialQuestionReviewFields(at),
            ...(existing
              ? {
                  easeFactor: existing.easeFactor,
                  intervalDays: existing.intervalDays,
                  repetitions: existing.repetitions,
                  dueAt: existing.dueAt,
                  lastResult: existing.lastResult ?? null,
                }
              : {}),
            ...(typeof input.easeFactor === "number"
              ? { easeFactor: Math.max(1.3, input.easeFactor) }
              : {}),
            ...(typeof input.intervalDays === "number"
              ? { intervalDays: Math.max(0, input.intervalDays) }
              : {}),
            ...(typeof input.repetitions === "number"
              ? { repetitions: Math.max(0, Math.floor(input.repetitions)) }
              : {}),
            ...(input.dueAt ? { dueAt: input.dueAt } : {}),
            ...(input.lastResult !== undefined
              ? { lastResult: input.lastResult }
              : {}),
            updatedAt: at,
          };
    const record: QuestionReviewState = {
      id: questionId,
      userId: LOCAL_USER_ID,
      questionId,
      ...fields,
      bankRef: input.bankRef ?? existing?.bankRef,
      appliedAttemptIds: input.attemptId
        ? [...(existing?.appliedAttemptIds ?? []), input.attemptId].slice(-50)
        : existing?.appliedAttemptIds,
    };
    await db.questionReviewState.put(record);
    return record;
  });
}

export async function localListQuestionReviewDue(input?: {
  nowIso?: string;
  limit?: number;
}): Promise<QuestionReviewState[]> {
  const at = input?.nowIso || now();
  const rows = await db.questionReviewState
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows
    .filter((state) => isQuestionReviewDue(state, at))
    .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)))
    .slice(0, Math.min(Math.max(input?.limit ?? 100, 1), 1000));
}

function localAttemptOwner(a: { userId?: number }) {
  return a.userId == null || a.userId === LOCAL_USER_ID;
}

export async function localQuestionHistory(input: { questionId: string }) {
  const qid = String(input.questionId || "").trim();
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const allAttempts: any[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const attempts = allAttempts
    .filter(
      (attempt) =>
        localAttemptOwner(attempt) && (attempt.questionId === qid || attempt.questionSignature === qid),
    )
    .sort((a, b) =>
      String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
    );
  const error =
    (await db.questionErrors
      .where("userId")
      .equals(LOCAL_USER_ID)
      .filter((item) => item.questionId === qid)
      .first()) ?? null;
  const bookmark = (await db.questionBookmarks.get(qid)) ?? null;
  const review = (await db.questionReviewState.get(qid)) ?? null;
  const answered = attempts.filter((attempt) => attempt.answered);
  const correct = answered.filter((attempt) => attempt.correct).length;
  return {
    questionId: qid,
    attempts,
    error,
    bookmark: bookmark && bookmark.userId === LOCAL_USER_ID ? bookmark : null,
    review: review && review.userId === LOCAL_USER_ID ? review : null,
    totals: {
      attempts: attempts.length,
      answered: answered.length,
      correct,
      errors: answered.length - correct,
      accuracy:
        answered.length > 0 ? Math.round((correct / answered.length) * 100) : 0,
      lastAttemptAt: attempts[attempts.length - 1]?.createdAt ?? null,
    },
  };
}

/**
 * Espelho de study.listBaseAttempts: tentativas source="base" do usuário
 * local, em ordem cronológica (acima do limite, as mais recentes), para a
 * aba montar status/histórico/estatísticas no aparelho.
 */
export async function localExplainBankError(input: {
  attemptId: string;
  explanation: string;
}) {
  await db.transaction("rw", db.users, async () => {
    const user = await db.users.get(LOCAL_USER_ID);
    if (!user) throw new Error("Usuário local não encontrado.");
    const settings = user.settings as { questionAttempts?: QuestionAttempt[] };
    const attempts = settings.questionAttempts ?? [];
    const attempt = attempts.find(
      (item) =>
        localAttemptOwner(item) && item.id === input.attemptId && item.source === "base" && !item.correct,
    );
    if (!attempt) throw new Error("A tentativa ainda não está no histórico.");
    attempt.errorExplanation = input.explanation;
    await db.users.update(LOCAL_USER_ID, {
      settings: { ...user.settings, questionAttempts: attempts },
    });
  });
  return { success: true };
}

export async function localAttemptEvolution(input: unknown) {
  return attemptEvolution((await localAttempts() as QuestionAttempt[]).filter(localAttemptOwner), evolutionFilters.parse(input));
}

export async function localAttemptsForHistory(input?: { offset?: number; limit?: number }) {
  const attempts = (await localAttempts() as QuestionAttempt[]).filter(a => localAttemptOwner(a) && a.answered && a.context !== "pretest");
  const offset = input?.offset ?? 0;
  return { items: attempts.reverse().slice(offset, offset + (input?.limit ?? 20)), total: attempts.length };
}

export async function localEditQuestionAttempt(input: AttemptEdit) {
  const edit = attemptEditSchema.parse(input);
  return db.transaction(
    "rw",
    [
      db.users,
      db.topics,
      db.questionErrors,
      db.questionReviewState,
      db.counters,
    ],
    async () => {
      const user = await db.users.get(LOCAL_USER_ID);
      if (!user) throw new Error("Usuário não encontrado.");
      const settings =
        user.settings as unknown as import("@shared/types").UserSettings;
      const attempts = settings.questionAttempts ?? [];
      const index = attempts.findIndex(
        (a) => a.id === edit.id && localAttemptOwner(a),
      );
      if (index < 0) throw new Error("Tentativa não encontrada.");
      const topics = await db.topics
        .where("userId")
        .equals(LOCAL_USER_ID)
        .toArray();
      const before = attempts[index];
      const next = applyAttemptEdit(
        before,
        edit,
        topics as unknown as import("@shared/types").Topic[],
        settings,
        now(),
      );
      if (next === before) return before;
      attempts[index] = next;
      await syncLocalAttemptEffects(next, attempts);
      for (const topic of topics.filter(
        (t) => t.id === before.topicId || t.id === next.topicId,
      )) {
        await db.topics.update(topic.id, {
          performance: topic.performance,
          updatedAt: now(),
        });
        const recalls = attempts
          .filter(
            (a) =>
              localAttemptOwner(a) &&
              a.topicId === topic.id &&
              a.answered &&
              a.context !== "pretest" &&
              a.correct,
          )
          .map((a) => ({
            day: localDayFrom(a.createdAt) ?? "",
            correct: true as const,
            fresh: !!a.fresh,
          }))
          .filter((r) => r.day);
        const { level, reason } = masteryFromRecalls(recalls);
        settings.topicMastery = {
          ...settings.topicMastery,
          [topic.id]: {
            recalls,
            level,
            reason,
            updatedAt: now(),
            masteredAt:
              level === 4
                ? (settings.topicMastery?.[topic.id]?.masteredAt ?? now())
                : level === 3
                  ? settings.topicMastery?.[topic.id]?.masteredAt
                  : undefined,
          },
        };
      }
      await db.users.update(LOCAL_USER_ID, { settings: { ...settings } });
      return next;
    },
  );
}

export async function localListBaseAttempts(input?: {
  limit?: number;
  source?: "base";
  bankSessionId?: string;
}) {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const allAttempts: any[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const [disciplines, topics] = await Promise.all([
    db.disciplines.where("userId").equals(LOCAL_USER_ID).toArray(),
    db.topics.where("userId").equals(LOCAL_USER_ID).toArray(),
  ]);
  const disciplineName = new Map(
    disciplines.map((discipline) => [discipline.id, discipline.name]),
  );
  const topicDiscipline = new Map(
    topics.map((topic) => [topic.id, topic.disciplineId]),
  );
  const limit = Math.min(Math.max(input?.limit ?? 20000, 1), 20000);
  return allAttempts
    .filter(
      (attempt) =>
        attempt?.source === "base" &&
        attempt.context !== "pretest" &&
        attempt?.questionId &&
        (!input?.bankSessionId || attempt.bankSessionId === input.bankSessionId) &&
        localAttemptOwner(attempt),
    )
    .sort((a, b) =>
      String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
    )
    .slice(-limit)
    .map((attempt) => {
      const disciplineId =
        attempt.disciplineId ??
        (attempt.topicId != null
          ? topicDiscipline.get(attempt.topicId)
          : undefined);
      return {
        id: attempt.id,
        questionId: String(attempt.questionId),
        source: "base" as const,
        studyMode: attempt.studyMode as QuestionAttempt["studyMode"],
        answered: attempt.answered,
        correct: attempt.correct === true,
        chosenAnswer: attempt.chosenAnswer ?? null,
        createdAt: attempt.createdAt,
        answeredAt: attempt.createdAt,
        banca: attempt.banca ?? "",
        disciplina:
          attempt.bankDisciplina ??
          (disciplineId != null
            ? (disciplineName.get(disciplineId) ?? "")
            : ""),
        assunto: attempt.bankAssunto,
        formato: attempt.bankFormato,
        errorExplanation: attempt.errorExplanation,
        disciplineId: disciplineId ?? null,
        topicId: attempt.topicId ?? null,
        confidence: attempt.confidence ?? null,
            confidencePhase: attempt.confidencePhase ?? null,
        seconds: attempt.seconds ?? null,
        bankRef: attempt.bankRef ?? null,
        statementSignature: attempt.statementSignature ?? null,
      };
    });
}

/**
 * Espelho de study.listAnsweredSignatures: assinaturas respondidas em
 * qualquer fonte + caderno, para o "só inéditas" entre fontes.
 */
export async function localListAnsweredSignatures(): Promise<{
  signatures: string[];
}> {
  const user = await db.users.get(LOCAL_USER_ID);
  const settings = (user?.settings || {}) as Record<string, any>;
  const attempts: any[] = Array.isArray(settings.questionAttempts)
    ? settings.questionAttempts
    : [];
  const signatures = new Set<string>();
  for (const attempt of attempts) {
    if (!attempt?.answered || !localAttemptOwner(attempt)) continue;
    for (const signature of recordStatementSignatures(attempt)) {
      signatures.add(signature);
    }
  }
  const errors = await db.questionErrors
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  for (const error of errors) {
    for (const signature of recordStatementSignatures(error)) {
      signatures.add(signature);
    }
  }
  return { signatures: [...signatures] };
}

export async function localSaveQuestionSet(input: {
  id?: number;
  name: string;
  questionIds: string[];
  filterJson?: string;
}): Promise<QuestionSet> {
  await ensureLocalUser();
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Nome do caderno é obrigatório.");
  const questionIds = Array.from(
    new Set(
      (input.questionIds || [])
        .map((qid) => String(qid || "").trim())
        .filter(Boolean),
    ),
  );
  const at = now();
  if (typeof input.id === "number") {
    const existing = await db.questionSets.get(input.id);
    if (existing && existing.userId === LOCAL_USER_ID) {
      const updated: QuestionSet = {
        ...existing,
        name,
        questionIds,
        filterJson: input.filterJson,
        updatedAt: at,
      };
      await db.questionSets.put(updated);
      return updated;
    }
  }
  const counters = await getCounters();
  const existingSets = await db.questionSets.toArray();
  const floor = counterFloor(existingSets, counters.questionSets);
  const id = floor + 1;
  await db.counters.put({ key: "questionSets", value: id });
  const record: QuestionSet = {
    id,
    userId: LOCAL_USER_ID,
    name,
    questionIds,
    filterJson: input.filterJson,
    createdAt: at,
    updatedAt: at,
  };
  await db.questionSets.put(record);
  return record;
}

export async function localListQuestionSets(): Promise<QuestionSet[]> {
  const rows = await db.questionSets
    .where("userId")
    .equals(LOCAL_USER_ID)
    .toArray();
  return rows.sort((a, b) =>
    String(b.updatedAt || b.createdAt).localeCompare(
      String(a.updatedAt || a.createdAt),
    ),
  );
}

export async function localDeleteQuestionSet(input: {
  id: number;
}): Promise<{ success: boolean }> {
  const existing = await db.questionSets.get(input.id);
  if (!existing || existing.userId !== LOCAL_USER_ID) {
    return { success: false };
  }
  await db.questionSets.delete(input.id);
  return { success: true };
}
