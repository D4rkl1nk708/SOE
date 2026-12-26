import { applyWeekDates, weekReplanSchema } from "../shared/weekReplan";
import { notebookPage, summarizeCauses } from "../shared/notebookQueries";
import { attemptEffects, type BankAnswer } from "../shared/attemptEffects";
import { applyAttemptEdit, type AttemptEdit } from "../shared/attemptCorrections";
import { applyContinuityUpdate, type ContinuityUpdate } from "../shared/studyContinuity";
import { listDocuments } from "./learningService";
import {
  availableMentorAction,
  mentorResumeAt,
  nextMentorOpportunity,
} from "../shared/mentorEpisode";
import { recentSessionsWithBank } from "../shared/bankActivity";
import { studyMinutesOn } from "../shared/studyMinutes";
import type {
  DataHealthFixId,
  Discipline,
  Topic,
  Revision,
  MockExam,
  StudyNote,
  UserSettings,
  QuestionAttempt,
  User,
  Flashcard,
  QuestionError,
  EssayCorrection,
  Essay,
  BrowserTopicSnapshot,
  BrowserSnapshot,
  CadernoBrowser,
  Database,
  StudyEventRecord,
  EditalRow,
  MentorThread,
  MentorMessage,
  MentorFactRecord,
  AiKeyStatRecord,
  MentorAgendaItem,
  MentorTurnRecord,
  MentorOpportunityRecord,
  MentorOpportunityState,
  StudentFactRecord,
  MentorOpportunityDecision,
  PerformanceBySource,
  PerformanceSource,
  QuestionBookmark,
  QuestionReviewState,
  QuestionSet,
} from "../shared/types";
import {
  applyBrowserAbsolute,
  applyManualTotal,
  applyPerformanceDelta,
  ensureBySource,
  sumBySource,
  totalsFromBySource,
} from "../shared/questionPerformance";
import {
  initialQuestionReviewFields,
  isQuestionReviewDue,
  nextQuestionReviewFields,
} from "../shared/questionReview";
import type { MentorMeasureDemand } from "../shared/mentorMeasurement";

export type {
  Discipline,
  Topic,
  Revision,
  MockExam,
  StudyNote,
  UserSettings,
  QuestionAttempt,
  User,
  Flashcard,
  QuestionError,
  EssayCorrection,
  Essay,
  BrowserTopicSnapshot,
  BrowserSnapshot,
  CadernoBrowser,
  Database,
  StudyEventRecord,
};
import { addLocalDays, localDayFrom, localDayISO } from "../shared/localDay";
import { MIN_RECALL_GAP_DAYS, planSpacingFixes } from "../shared/spacingGuard";
import { masteryFromRecalls, type Recall } from "../shared/mastery";
import { shouldHypercorrect } from "../shared/prediction";
import { normalizeLocalDay } from "../shared/planRules";
import { persistBase64Media } from "./mediaStorage";
import { backupJsonPayload } from "./storage/backup";
import { preserveRowLinks } from "../shared/editalCoverage";
import { smartMergeDatabases, normalizeString } from "../shared/merge";
import { counterFloor } from "../shared/databaseCollections";
import { upsertFact } from "../shared/mentorMemory";
import {
  applyMentorReaction,
  mergeMentorReactions,
  type MentorReactionActor,
} from "../shared/mentorReactions";
import { stableHash } from "../shared/mentorPolicy";
import {
  LEI_SECA_DECK,
  buildLeiSecaCards,
  resolveDailyCap,
  selectLeiSecaToday,
  summarizeLeiSecaDeck,
} from "./leiSeca";
import {
  groupDisciplineDuplicates,
  summarizeDuplicates,
} from "../shared/disciplineDuplicates";
import {
  findDuplicateQuestionError,
  initialQuestionErrorReview,
  normalizeQuestionErrorReview,
  recordErrorInterventionUse,
  transitionQuestionErrorReview,
  type ErrorInterventionUse,
  type QuestionErrorReviewAction,
  type QuestionErrorListFilters,
} from "../shared/errorNotebook";
import {
  recordStatementSignatures,
  statementSignatureOf,
} from "../shared/officialExamImport";
import { deriveStudyStreakFromData } from "../shared/studyStreak";
import * as fs from "fs";
import * as path from "path";

import { withoutSecrets } from "../shared/backupSecrets";
import {
  applyReviewCoalesce,
  planReviewCoalesce,
  undoReviewCoalesce,
} from "../shared/reviewCoalesce";

import {
  readDatabase,
  writeDatabase,
  databaseVersion,
  runInTransaction,
  acquireWriteLock,
  resetCache,
  setDataDir,
  getDataDir,
  getDbFile,
  getEmptyDatabase,
  getLastWriteError,
  now,
  closeDatabase,
} from "./storage/index";

export {
  readDatabase,
  writeDatabase,
  runInTransaction,
  acquireWriteLock,
  resetCache,
  setDataDir,
  getDataDir,
  getDbFile,
  getEmptyDatabase,
  getLastWriteError,
  now,
  closeDatabase,
};

/**
 * Upsert de um evento no ledger. Mantém no máximo 5.000 eventos por usuário.
 * A projeção em studyLedger.ts ainda cobre dados antigos que não passaram por aqui.
 */
function pushStudyEvent(user: User | undefined, event: StudyEventRecord): void {
  if (!user) return;
  if (!Array.isArray(user.settings.studyEvents)) {
    user.settings.studyEvents = [];
  }
  const existing = user.settings.studyEvents.findIndex(
    (item) => item.id === event.id,
  );
  if (existing >= 0) {
    user.settings.studyEvents[existing] = event;
  } else {
    user.settings.studyEvents.push(event);
  }
  if (user.settings.studyEvents.length > 1000) {
    user.settings.studyEvents = user.settings.studyEvents.slice(-1000);
  }
}

function eventContext(
  db: Database,
  topicId?: number,
  disciplineId?: number,
): { topicName?: string; disciplineName?: string; disciplineId?: number } {
  const topic = topicId
    ? db.topics.find((item) => item.id === topicId)
    : undefined;
  const resolvedDisciplineId = disciplineId ?? topic?.disciplineId;
  const discipline = resolvedDisciplineId
    ? db.disciplines.find((item) => item.id === resolvedDisciplineId)
    : undefined;
  return {
    topicName: topic?.name,
    disciplineName: discipline?.name,
    disciplineId: resolvedDisciplineId,
  };
}

export async function upsertUser(
  userData: Partial<User> & { openId: string },
): Promise<void> {
  const db = readDatabase();
  const existingIndex = db.users.findIndex((u) => u.openId === userData.openId);

  const defaultSettings: UserSettings = {
    theme: "light",
    studyStreak: { current: 0, best: 0, lastStudyDate: null },
  };

  if (existingIndex >= 0) {
    db.users[existingIndex] = {
      ...db.users[existingIndex],
      ...userData,
      settings: db.users[existingIndex].settings || defaultSettings,
      updatedAt: now(),
      lastSignedIn: now(),
    };
  } else {
    db.counters.users++;
    const newUser: User = {
      id: db.counters.users,
      openId: userData.openId,
      name: userData.name || null,
      email: userData.email || null,
      loginMethod: userData.loginMethod || null,
      role: userData.role || "user",
      settings: defaultSettings,
      createdAt: now(),
      updatedAt: now(),
      lastSignedIn: now(),
    };
    db.users.push(newUser);
  }

  writeDatabase(db);
}

export async function getUserByOpenId(
  openId: string,
): Promise<User | undefined> {
  const db = readDatabase();
  return db.users.find((u) => u.openId === openId);
}

export async function getUserById(userId: number): Promise<User | undefined> {
  const db = readDatabase();
  return db.users.find((u) => u.id === userId);
}

// Linhas antigas sem dono só podem ser atribuídas em um banco de usuário único.
function ownsAttempt(db: Database, attempt: QuestionAttempt, userId: number) {
  return attempt.userId === userId ||
    (attempt.userId == null && db.users.length === 1 && db.users[0].id === userId);
}

export async function getUserSettings(
  userId: number,
): Promise<UserSettings | undefined> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return undefined;
  // v6.9.4 (item 2): o histórico de tentativas saiu de settings e virou a
  // coleção `questionAttempts`. Esta é uma VIEW somente-leitura para os
  // consumidores antigos (ledger, analytics, calibração) continuarem lendo o
  // mesmo campo — a gravação sempre vai para a coleção.
  const attempts = (db.questionAttempts || []).filter(
    (attempt) => ownsAttempt(db, attempt, userId),
  );
  return {
    ...(user.settings || {}),
    questionAttempts: attempts,
  } as UserSettings;
}

export function setStudyContinuity(userId: number, input: ContinuityUpdate) {
  const db = readDatabase();
  const user = db.users.find(entry => entry.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  user.settings.studyContinuity = applyContinuityUpdate(user.settings.studyContinuity, input);
  writeDatabase(db);
  return user.settings.studyContinuity;
}

export async function updateUserSettings(
  userId: number,
  settings: Partial<UserSettings>,
): Promise<void> {
  const db = readDatabase();
  const index = db.users.findIndex((u) => u.id === userId);
  if (index >= 0) {
    const patch: Partial<UserSettings> = { ...settings };

    // v6.9.4 (item 2): `settings.questionAttempts` não é mais armazenado em
    // settings. Quem ainda grava por esse caminho (importação, testes, telas
    // antigas) cai na coleção, sem duplicar por id.
    if (Object.prototype.hasOwnProperty.call(settings, "questionAttempts")) {
      const incoming = Array.isArray(settings.questionAttempts)
        ? settings.questionAttempts
        : [];
      if (!Array.isArray(db.questionAttempts)) db.questionAttempts = [];
      const byId = new Map(
        db.questionAttempts.filter(a => ownsAttempt(db, a, userId)).map((attempt) => [String(attempt.id), attempt]),
      );
      for (const attempt of incoming) {
        if (!attempt || !attempt.id) continue;
        const key = String(attempt.id);
        if (byId.has(key)) continue;
        if (attempt.userId != null && attempt.userId !== userId) continue;
        const record = { ...attempt, userId };
        db.questionAttempts.push(record);
        byId.set(key, record);
      }
      db.questionAttempts.sort((a, b) =>
        String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
      );
      db.counters.questionAttempts = db.questionAttempts.length;
      delete (patch as Record<string, unknown>).questionAttempts;
    }

    // v6.9.4 (item 6): a foto de perfil sai do banco. Base64 (850 KB em
    // settings) vira arquivo em data/uploads e settings guarda só a referência.
    if (
      typeof patch.profileImage === "string" &&
      patch.profileImage.startsWith("data:")
    ) {
      const persisted = persistBase64Media(
        patch.profileImage,
        `avatar-${userId}`,
      );
      if (persisted && !persisted.startsWith("data:")) {
        patch.profileImage = persisted;
      }
    }
    // v6.9.4 (item 5): quem chama `updateSettings({ editalRows })` (tela de
    // Edital) grava no concurso ativo. settings deixa de ser dono do edital.
    if (Object.prototype.hasOwnProperty.call(settings, "editalRows")) {
      const incomingRows = Array.isArray(settings.editalRows)
        ? (settings.editalRows as EditalRow[])
        : [];
      const current = db.users[index].settings;
      const exams = Array.isArray(current?.exams) ? [...current.exams] : [];
      if (exams.length > 0) {
        const activeId = current.activeExamId || exams[0].id;
        const examIndex = exams.findIndex((exam) => exam.id === activeId);
        const targetIndex = examIndex >= 0 ? examIndex : 0;
        const previousRows = Array.isArray(exams[targetIndex]?.editalRows)
          ? (exams[targetIndex].editalRows as EditalRow[])
          : [];
        exams[targetIndex] = {
          ...exams[targetIndex],
          editalRows: preserveRowLinks(
            incomingRows,
            previousRows,
          ) as EditalRow[],
        };
        patch.exams = exams;
        patch.activeExamId = exams[targetIndex].id;
        patch.editalRows = [];
      }
    }

    db.users[index].settings = { ...db.users[index].settings, ...patch };
    writeDatabase(db);
  }
}

/**
 * Migração única da foto em base64 que já está gravada no banco.
 * Retorna true quando converteu. Idempotente: depois da primeira vez a imagem
 * já é um caminho `/uploads/...` e a função não faz nada.
 */
export async function migrateProfileImageToFile(
  userId: number,
): Promise<boolean> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const current = user?.settings?.profileImage;
  if (!current || !current.startsWith("data:")) return false;
  const persisted = persistBase64Media(current, `avatar-${userId}`);
  if (!persisted || persisted.startsWith("data:")) return false;
  user!.settings.profileImage = persisted;
  writeDatabase(db);
  return true;
}

export async function explainBankError(
  userId: number,
  attemptId: string,
  explanation: string,
) {
  await runInTransaction((db) => {
    const attempt = db.questionAttempts?.find(
      (item) =>
        item.id === attemptId &&
        item.userId === userId &&
        item.source === "base" &&
        !item.correct,
    );
    if (!attempt) throw new Error("A tentativa ainda não está no histórico.");
    attempt.errorExplanation = explanation;
    writeDatabase(db);
  });
}

function syncAttemptEffects(
  db: Database,
  userId: number,
  attempt: QuestionAttempt,
  material?: BankAnswer,
) {
  const reviews = (db.questionReviewState ??= []);
  const existing = reviews.find(
    (r) => r.userId === userId && r.questionId === attempt.questionId,
  );
  const effects = attemptEffects(
    attempt,
    (db.questionAttempts ?? []).filter((a) => ownsAttempt(db, a, userId)),
    db.questionErrors.filter((e) => e.userId === userId),
    existing,
    userId,
    material,
  );
  if (effects.review) {
    if (existing) Object.assign(existing, effects.review);
    else reviews.push(effects.review);
  }
  if (effects.removeId) {
    db.questionErrors = db.questionErrors.filter(
      (e) => e.userId !== userId || e.id !== effects.removeId,
    );
  }
  if (effects.error) {
    const row = effects.error;
    const previous = db.questionErrors.find(
      (e) => e.userId === userId && e.id === row.id,
    );
    if (previous) Object.assign(previous, row);
    else {
      db.counters.questionErrors =
        counterFloor(db.questionErrors, db.counters.questionErrors) + 1;
      row.id = db.counters.questionErrors;
      row.distractorPattern = detectDistractorPattern(
        row.userAnswer,
        row.alternatives,
      );
      db.questionErrors.push(row);
    }
  }
}

export async function recordQuestionAttempt(
  userId: number,
  attempt: Omit<QuestionAttempt, "id" | "createdAt"> & {
    id?: string;
    createdAt?: string;
  },
  material?: BankAnswer,
  onDuplicate?: () => void,
): Promise<QuestionAttempt> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  const record: QuestionAttempt = {
    ...attempt,
    userId,
    id:
      attempt.id ||
      `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: attempt.createdAt || now(),
  };
  // Assinatura normalizada do enunciado (dedupe entre fontes): quem já
  // traz a sua (base própria) mantém; captura do Browser deriva do
  // snippet — o prefixo casa com o enunciado completo da base.
  if (!record.statementSignature && record.statementSnippet) {
    record.statementSignature = statementSignatureOf(record.statementSnippet);
  }

  if (!Array.isArray(db.questionAttempts)) db.questionAttempts = [];
  const hasStableId =
    ((record.source === "base" || record.source === "simulado") &&
      Boolean(attempt.id)) ||
    (record.source === "browser" && attempt.id?.startsWith("browser-"));
  if (hasStableId) {
    const existing = db.questionAttempts.find(
      (item) => item.userId === userId && item.id === record.id,
    );
    if (existing) {
      onDuplicate?.();
      return existing;
    }
  }

  // v6.9.11 (A2/4.9): questão nova = nunca vista por este aluno antes desta
  // tentativa. É o único acerto que vale para o selo "dominado".
  const seenBefore = record.questionId
    ? db.questionAttempts.some(
        (existing) =>
          existing.questionId === record.questionId &&
          existing.topicId === record.topicId &&
          ownsAttempt(db, existing, userId),
      )
    : false;
  record.fresh = record.context === "pretest" ? false : !seenBefore;

  // Deduplicação (mesma regra da assinatura da 6.9.3): o mesmo questionId no
  // mesmo tópico, com a mesma resposta, dentro de 10 minutos é eco do mesmo
  // clique — devolve a tentativa existente em vez de contar duas vezes.
  if (record.questionId && !hasStableId) {
    const createdMs = Date.parse(record.createdAt);
    const duplicate = db.questionAttempts.find((existing) => {
      if (!ownsAttempt(db, existing, userId)) return false;
      if (
        existing.questionId !== record.questionId &&
        !(
          record.source === "browser" &&
          existing.questionId === "qid:" + record.questionId
        )
      )
        return false;
      if (existing.topicId !== record.topicId) return false;
      if ((existing.source || "manual") !== (record.source || "manual"))
        return false;
      if (existing.correct !== record.correct) return false;
      const existingMs = Date.parse(String(existing.createdAt || ""));
      if (!Number.isFinite(existingMs) || !Number.isFinite(createdMs))
        return false;
      return Math.abs(createdMs - existingMs) <= 10 * 60 * 1000;
    });
    if (duplicate) {
      onDuplicate?.();
      // v6.9.7 (item 1.3): a confiança chega DEPOIS da captura do Browser (o prompt
      // abre no evento soe-browser-answer). Antes o eco era descartado e o
      // `confidence` nunca era gravado; agora ele anota a tentativa original.
      if (record.confidence && !duplicate.confidence) {
        duplicate.confidence = record.confidence;
        duplicate.confidencePhase = record.confidencePhase ?? "after_result";
        if (
          typeof record.seconds === "number" &&
          !Number.isFinite(Number(duplicate.seconds))
        ) {
          duplicate.seconds = record.seconds;
        }
        writeDatabase(db);
        return duplicate;
      }
      return duplicate;
    }
  }

  // Sem questionId o Browser não dá como casar o eco: se o usuário está apenas
  // declarando a confiança de uma resposta recém-capturada (mesma disciplina,
  // mesmo resultado, até 10 min, ainda sem confiança), anota nela em vez de
  // criar uma tentativa fantasma que dobraria a contagem.
  if (record.confidence && !record.questionId) {
    const createdMs = Date.parse(record.createdAt);
    const recent = [...db.questionAttempts].reverse().find((existing) => {
      if (!ownsAttempt(db, existing, userId)) return false;
      if (existing.confidence) return false;
      if (existing.source !== "browser" || record.source !== "browser")
        return false;
      if (existing.correct !== record.correct) return false;
      if (existing.topicId !== record.topicId) return false;
      const existingMs = Date.parse(String(existing.createdAt || ""));
      if (!Number.isFinite(existingMs) || !Number.isFinite(createdMs))
        return false;
      return Math.abs(createdMs - existingMs) <= 10 * 60 * 1000;
    });
    if (recent) {
      recent.confidence = record.confidence;
      recent.confidencePhase = record.confidencePhase ?? "after_result";
      writeDatabase(db);
      return recent;
    }
  }

  db.questionAttempts.push(record);
  db.counters.questionAttempts = db.questionAttempts.length;
  const context = eventContext(
    db,
    record.topicId ?? undefined,
    record.disciplineId,
  );
  pushStudyEvent(user, {
    id: `att-${record.id}`,
    type: "answer",
    occurredAt: record.createdAt,
    title: record.correct
      ? `Acertou: ${context.topicName || "questão"}`
      : record.answered
        ? `Errou: ${context.topicName || "questão"}`
        : `Não respondeu: ${context.topicName || "questão"}`,
    detail: [
      record.banca,
      record.confidence ? `confiança ${record.confidence}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    topicId: record.topicId ?? undefined,
    disciplineId: context.disciplineId,
    topicName: context.topicName,
    disciplineName: context.disciplineName,
    correct: record.correct,
    answered: record.answered,
    source: record.source,
  });

  // v6.9.11 (B1/4.4): pré-teste é linha de base — não entra em acurácia,
  // proficiência nem domínio.
  if (record.context === "pretest") {
    recordPretestBaselineInDb(user, record);
  } else if (record.topicId !== null) {
    // v6.9.11 (A2/4.9): recalcula o selo a cada tentativa.
    writeTopicMastery(
      user,
      record.topicId as number,
      recallsForTopic(db, userId, record.topicId as number),
    );
    // v6.9.11 (B4/4.7): certeza + erro → cartão corretivo imediato.
    const hyper = ensureHypercorrectionCardInDb(db, userId, record);
    if (hyper) record.hypercorrected = true;
  }

  // Base própria: a tentativa É o incremento do contador por fonte.
  // Contrato para o runner da aba Questões: registrar source="base" aqui
  // e NÃO chamar setPerformance depois (dobraria). As fontes legadas não
  // incrementam aqui porque os chamadores antigos já ajustam o total por
  // fora (captura Browser via adjustTopicPerformance, sessão manual via
  // setPerformance) — incrementar aqui dobraria o histórico existente.
  if (
    record.source === "base" &&
    record.answered &&
    record.context !== "pretest" &&
    typeof record.topicId === "number"
  ) {
    const topic = db.topics.find(
      (item) => item.id === record.topicId && item.userId === userId,
    );
    if (topic) {
      const applied = applyPerformanceDelta(
        topic.performance,
        "base",
        record.correct ? 1 : 0,
        record.correct ? 0 : 1,
      );
      topic.performance = {
        ...(topic.performance ?? {}),
        questionsResolved: applied.questionsResolved,
        accuracy: applied.accuracy,
        correctCount: applied.correctCount,
        errorCount: applied.errorCount,
        bySource: applied.bySource,
        browserAbsolute: applied.browserAbsolute,
      } as Topic["performance"];
      topic.updatedAt = now();
    }
  }

  if (material && hasStableId) syncAttemptEffects(db, userId, record, material);
  writeDatabase(db);
  return record;
}

/**
 * v6.9.7 (item 1.3): anota certeza/dúvida/chute na resposta do Browser mais recente
 * que ainda está sem confiança. É o caminho de segurança para quando o rótulo
 * do prompt não casa com nenhum tópico: a confiança não pode se perder.
 */
export async function attachConfidenceToLatestBrowserAttempt(
  userId: number,
  correct: boolean,
  confidence: QuestionAttempt["confidence"],
  seconds?: number,
): Promise<QuestionAttempt | null> {
  const db = readDatabase();
  if (!Array.isArray(db.questionAttempts)) db.questionAttempts = [];
  const nowMs = Date.parse(now());
  const recent = [...db.questionAttempts].reverse().find((attempt) => {
    if (!ownsAttempt(db, attempt, userId)) return false;
    if (attempt.confidence) return false;
    if (attempt.source !== "browser") return false;
    if (Boolean(attempt.correct) !== Boolean(correct)) return false;
    const createdMs = Date.parse(String(attempt.createdAt || ""));
    if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return false;
    return nowMs - createdMs <= 30 * 60 * 1000;
  });
  if (!recent) return null;
  recent.confidence = confidence;
  recent.confidencePhase = "after_result";
  if (typeof seconds === "number" && !Number.isFinite(Number(recent.seconds))) {
    recent.seconds = seconds;
  }
  writeDatabase(db);
  return recent;
}

/** Remove uma tentativa (usado pelo "desfazer última resposta"). */
export async function deleteQuestionAttempt(
  userId: number,
  id: string,
): Promise<QuestionAttempt | null> {
  const db = readDatabase();
  if (!Array.isArray(db.questionAttempts)) db.questionAttempts = [];
  const index = db.questionAttempts.findIndex(
    (attempt) =>
      String(attempt.id) === String(id) &&
      ownsAttempt(db, attempt, userId),
  );
  if (index < 0) return null;
  const [removed] = db.questionAttempts.splice(index, 1);
  const user = db.users.find((u) => u.id === userId);
  if (user?.settings?.studyEvents) {
    user.settings.studyEvents = user.settings.studyEvents.filter(
      (event) => event.id !== `att-${removed.id}`,
    );
  }
  db.counters.questionAttempts = db.questionAttempts.length;
  writeDatabase(db);
  return removed;
}

/** Atualiza campos de uma tentativa (ex.: reatribuir tópico de pendência). */
export async function updateQuestionAttempt(
  userId: number,
  id: string,
  patch: Partial<QuestionAttempt>,
): Promise<QuestionAttempt | null> {
  const db = readDatabase();
  if (!Array.isArray(db.questionAttempts)) db.questionAttempts = [];
  const index = db.questionAttempts.findIndex(
    (attempt) =>
      String(attempt.id) === id &&
      ownsAttempt(db, attempt, userId),
  );
  if (index < 0) return null;
  db.questionAttempts[index] = { ...db.questionAttempts[index], ...patch, userId };
  writeDatabase(db);
  return db.questionAttempts[index];
}

/**
 * Soma um delta EXATO ao desempenho do tópico (negativo no desfazer).
 * Nunca deixa contadores abaixo de zero e sempre passa por
 * `setTopicPerformance`, para não duplicar a conta de acurácia/histórico.
 */
export async function adjustTopicPerformance(
  topicId: number,
  userId: number,
  delta: { correct?: number; errors?: number; source?: PerformanceSource },
): Promise<void> {
  const db = readDatabase();
  const topic = db.topics.find((t) => t.id === topicId && t.userId === userId);
  if (!topic) return;
  // Default browser: os chamadores são a captura/undo do Browser. O delta
  // entra só no balde da fonte; o total derivado soma os demais baldes.
  const applied = applyPerformanceDelta(
    topic.performance,
    delta.source ?? "browser",
    delta.correct ?? 0,
    delta.errors ?? 0,
  );
  await setTopicPerformance(topicId, userId, {
    correctCount: applied.correctCount,
    errorCount: applied.errorCount,
    bySource: applied.bySource,
    browserAbsolute: applied.browserAbsolute,
  });
}

/**
 * "Estudou hoje" no tópico. Idempotente por (tópico, dia): o calendário mostra
 * um evento por dia, não um por questão.
 */
export async function logTopicStudiedToday(
  userId: number,
  topicId: number,
  whenIso?: string,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  const occurredAt = whenIso || now();
  // v6.9.12 (B): dia local do aluno — o id do evento é por dia.
  const day = localDayFrom(occurredAt) || localDayISO();
  const context = eventContext(db, topicId);
  pushStudyEvent(user, {
    id: `browser-day-${topicId}-${day}`,
    type: "browser",
    occurredAt,
    title: `Estudou hoje: ${context.topicName || "tópico"}`,
    detail: "Questões respondidas no Browser",
    topicId,
    disciplineId: context.disciplineId,
    topicName: context.topicName,
    disciplineName: context.disciplineName,
    source: "browser",
  });
  writeDatabase(db);
}

/** Id do evento "aula estudada": um por (tópico, dia) — a chave da idempotência. */
export function lessonEventId(topicName: string, day: string): string {
  const slug = String(topicName || "topico")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `lesson-${slug || "topico"}-${day}`;
}

/** A aula deste tópico já foi marcada como estudada hoje? */
export async function isLessonStudiedToday(
  userId: number,
  topicName: string,
  whenIso?: string,
): Promise<{ date: string; studied: boolean }> {
  const day = localDayFrom(whenIso || now()) || localDayISO();
  const settings = await getUserSettings(userId);
  const events = (settings as any)?.studyEvents;
  const id = lessonEventId(topicName, day);
  const studied = Array.isArray(events)
    ? events.some((item: any) => item?.id === id)
    : false;
  return { date: day, studied };
}

/**
 * "Aula interativa estudada": um evento por (tópico, dia), como o "estudou hoje"
 * do Browser. Reabrir a aula no mesmo dia não duplica o evento — o id do evento é a
 * própria chave de idempotência (upsert no ledger).
 */
export async function logLessonStudiedToday(
  userId: number,
  topicName: string,
  topicId?: number,
  whenIso?: string,
): Promise<{ date: string; recorded: boolean }> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const occurredAt = whenIso || now();
  // v6.9.12 (B): dia local do aluno — o id do evento é por dia.
  const day = localDayFrom(occurredAt) || localDayISO();
  if (!user) return { date: day, recorded: false };

  const id = lessonEventId(topicName, day);
  const already = Array.isArray(user.settings.studyEvents)
    ? user.settings.studyEvents.some((item) => item?.id === id)
    : false;

  if (already) return { date: day, recorded: false };

  const context = eventContext(db, topicId);
  pushStudyEvent(user, {
    id,
    type: "lesson",
    occurredAt,
    title: `Aula interativa estudada: ${context.topicName || topicName || "tópico"}`,
    detail: "Animação concluída e pergunta de verificação respondida",
    topicId,
    disciplineId: context.disciplineId,
    topicName: context.topicName || topicName,
    disciplineName: context.disciplineName,
    source: "lesson",
  });
  writeDatabase(db);
  return { date: day, recorded: true };
}

/** Registro do que o SOE marcou sozinho no calendário (para desfazer). */
export async function logAutoRevisionEvent(
  userId: number,
  revisionId: number,
  topicId: number,
  detail: string,
  whenIso?: string,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  const context = eventContext(db, topicId);
  pushStudyEvent(user, {
    id: `auto-test-${revisionId}`,
    type: "revision",
    occurredAt: whenIso || now(),
    title: `Revisão concluída automaticamente: ${context.topicName || "tópico"}`,
    detail,
    topicId,
    disciplineId: context.disciplineId,
    topicName: context.topicName,
    disciplineName: context.disciplineName,
    source: "auto",
  });
  writeDatabase(db);
}

export function editQuestionAttempt(userId: number, input: AttemptEdit) {
  const db = readDatabase();
  const user = db.users.find(entry => entry.id === userId);
  const attempts = db.questionAttempts ?? [];
  const index = attempts.findIndex(a => a.id === input.id && ownsAttempt(db, a, userId));
  if (!user || index < 0) throw new Error("Tentativa não encontrada.");
  const topics = db.topics.filter(topic => topic.userId === userId);
  const before = attempts[index];
  const next = applyAttemptEdit(before, input, topics, user.settings, now());
  if (next === before) return before;
  attempts[index] = next;
  syncAttemptEffects(db, userId, next);
  for (const id of new Set([before.topicId, next.topicId])) {
    if (id != null) writeTopicMastery(user, id, recallsForTopic(db, userId, id));
  }
  writeDatabase(db);
  return next;
}

export async function getQuestionAttempts(
  userId: number,
  limit = 500,
): Promise<QuestionAttempt[]> {
  const db = readDatabase();
  const attempts = (db.questionAttempts || []).filter(
    (attempt) => ownsAttempt(db, attempt, userId),
  );
  return attempts.slice(-Math.max(1, limit));
}

/** Todas as tentativas do usuário (sem corte), para tendência e migração. */
export async function getAllQuestionAttempts(
  userId: number,
): Promise<QuestionAttempt[]> {
  const db = readDatabase();
  return (db.questionAttempts || []).filter(
    (attempt) => ownsAttempt(db, attempt, userId),
  );
}

export async function getDisciplinesByUser(
  userId: number,
): Promise<Discipline[]> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const blocked = new Set(
    (user?.settings.deletedDisciplineNames || []).map((name) =>
      normalizeString(name),
    ),
  );
  const userDisciplines = db.disciplines.filter(
    (d) => d.userId === userId && !blocked.has(normalizeString(d.name)),
  );
  const userTopics = db.topics.filter((t) => t.userId === userId);

  return userDisciplines
    .map((d) => {
      const discTopics = userTopics.filter((t) => t.disciplineId === d.id);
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
    })
    .sort((a, b) => {
      const orderA =
        typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
      const orderB =
        typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      return b.weight - a.weight;
    });
}

export interface DisciplineDuplicateSuggestion {
  sourceId: number;
  sourceName: string;
  sourceWeight: number;
  sourceQuestions: number;
  targetId: number;
  targetName: string;
  targetWeight: number;
  targetQuestions: number;
  score: number;
  reason: string;
}

const DISCIPLINE_STOPWORDS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "no",
  "na",
  "em",
  "para",
  "com",
  "ti",
  "cf",
  "1988",
  "doutrina",
]);

/**
 * Chave de comparação usada nas sugestões de mescla (item 3 da 6.9.4).
 * Ignora "Matéria:", "TI - ", parênteses e cauda de doutrina — o mesmo
 * tratamento que o matcher do Browser usa para não criar disciplina nova.
 */
function disciplineKey(name: string): string {
  let value = String(name || "");
  value = value.replace(
    /^\s*(mat[eé]ria|disciplina|assunto)\s*[:\-–—]\s*/i,
    "",
  );
  value = value.replace(/^\s*t\.?\s*i\.?\s*[-–—]\s*/i, "");
  value = value.replace(/\([^)]*\)/g, " ");
  value = value.replace(
    /\s*[-–—]\s*(doutrina|leis?|jurisprud[eê]ncia|teoria|exerc[ií]cios?|quest[oõ]es)\b.*$/i,
    " ",
  );
  return normalizeString(value);
}

function disciplineTokens(name: string): Set<string> {
  return new Set(
    disciplineKey(name)
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 1 && !DISCIPLINE_STOPWORDS.has(token)),
  );
}

function disciplineSimilarity(a: string, b: string): number {
  const an = disciplineKey(a);
  const bn = disciplineKey(b);
  if (!an || !bn) return 0;
  if (an === bn) return 1;
  if (an.includes(bn) || bn.includes(an)) return 0.92;
  const aTokens = disciplineTokens(a);
  const bTokens = disciplineTokens(b);
  if (aTokens.size === 0 || bTokens.size === 0) return 0;
  let intersection = 0;
  for (const token of aTokens) if (bTokens.has(token)) intersection++;
  const union = aTokens.size + bTokens.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export async function getDisciplineDuplicateSuggestions(
  userId: number,
): Promise<DisciplineDuplicateSuggestion[]> {
  const disciplines = await getDisciplinesByUser(userId);
  const suggestions: DisciplineDuplicateSuggestion[] = [];
  for (let i = 0; i < disciplines.length; i++) {
    for (let j = i + 1; j < disciplines.length; j++) {
      const a = disciplines[i] as any;
      const b = disciplines[j] as any;
      const score = disciplineSimilarity(a.name, b.name);
      if (score < 0.45) continue;
      const aQ = Number(a.performance?.questionsResolved) || 0;
      const bQ = Number(b.performance?.questionsResolved) || 0;
      const aWeight = Number(a.weight) || 1;
      const bWeight = Number(b.weight) || 1;
      // A origem é a disciplina menos estabelecida: menor peso e/ou menos questões.
      const aIsSource = aWeight < bWeight || (aWeight === bWeight && aQ <= bQ);
      const source = aIsSource ? a : b;
      const target = aIsSource ? b : a;
      suggestions.push({
        sourceId: source.id,
        sourceName: source.name,
        sourceWeight: source.weight,
        sourceQuestions: source.performance?.questionsResolved || 0,
        targetId: target.id,
        targetName: target.name,
        targetWeight: target.weight,
        targetQuestions: target.performance?.questionsResolved || 0,
        score: Math.round(score * 100) / 100,
        reason:
          score >= 0.9 ? "Nome praticamente igual" : "Nomes muito parecidos",
      });
    }
  }
  return suggestions.sort((a, b) => b.score - a.score).slice(0, 20);
}

export async function getDisciplineById(
  id: number,
  userId: number,
): Promise<Discipline | null> {
  const db = readDatabase();
  return db.disciplines.find((d) => d.id === id && d.userId === userId) || null;
}

export function isDisciplineNameBlocked(userId: number, name: string): boolean {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const norm = normalizeString(name);
  if (!norm) return false;
  return (user?.settings.deletedDisciplineNames || []).some(
    (blocked) => normalizeString(blocked) === norm,
  );
}

export async function createDiscipline(data: {
  userId: number;
  name: string;
  color: string;
  weight: number;
  restoreDeleted?: boolean;
}): Promise<{ id: number }> {
  const db = readDatabase();
  const normName = normalizeString(data.name);
  const existing = db.disciplines.find(
    (d) => d.userId === data.userId && normalizeString(d.name) === normName,
  );
  const user = db.users.find((u) => u.id === data.userId);
  const deletedNames = user?.settings.deletedDisciplineNames;
  if (user && deletedNames && (existing || data.restoreDeleted)) {
    const remaining = deletedNames.filter((name) => normalizeString(name) !== normName);
    if (remaining.length !== deletedNames.length) {
      user.settings.deletedDisciplineNames = remaining;
      if (existing) writeDatabase(db);
    }
  }
  if (existing) return { id: existing.id };

  db.counters.disciplines++;
  const userDisciplines = db.disciplines.filter(
    (d) => d.userId === data.userId,
  );
  const nextOrder = userDisciplines.length
    ? Math.max(...userDisciplines.map((d) => d.order || 0)) + 1
    : 1;

  const newDiscipline: Discipline = {
    id: db.counters.disciplines,
    userId: data.userId,
    name: data.name,
    color: data.color,
    weight: data.weight,
    order: nextOrder,
    studyTimeSeconds: 0,
    createdAt: now(),
    updatedAt: now(),
  };

  db.disciplines.push(newDiscipline);
  writeDatabase(db);

  return { id: newDiscipline.id };
}

export async function updateDiscipline(
  id: number,
  userId: number,
  data: Partial<
    Pick<
      Discipline,
      "name" | "color" | "weight" | "order" | "performance" | "studyTimeSeconds"
    >
  >,
): Promise<void> {
  const db = readDatabase();
  const index = db.disciplines.findIndex(
    (d) => d.id === id && d.userId === userId,
  );

  if (index >= 0) {
    db.disciplines[index] = {
      ...db.disciplines[index],
      ...data,
      updatedAt: now(),
    };
    writeDatabase(db);
  }
}

export async function deleteDiscipline(
  id: number,
  userId: number,
): Promise<void> {
  const db = readDatabase();
  const discipline = db.disciplines.find(
    (d) => d.id === id && d.userId === userId,
  );
  const topicIds = db.topics
    .filter((t) => t.disciplineId === id && t.userId === userId)
    .map((t) => t.id);
  db.revisions = db.revisions.filter((r) => !topicIds.includes(r.topicId));
  db.topics = db.topics.filter(
    (t) => t.disciplineId !== id || t.userId !== userId,
  );
  db.notes = db.notes.filter(
    (n) => n.disciplineId !== id || n.userId !== userId,
  );
  db.questionErrors = (db.questionErrors || []).filter(
    (e) =>
      e.userId !== userId ||
      (e.disciplineId !== id &&
        (e.topicId == null || !topicIds.includes(e.topicId))),
  );
  db.flashcards = (db.flashcards || []).filter(
    (f) =>
      f.userId !== userId ||
      (f.disciplineId !== id &&
        (f.topicId == null || !topicIds.includes(f.topicId))),
  );
  db.essays = (db.essays || []).filter(
    (e) => e.userId !== userId || e.disciplineId !== id,
  );
  db.disciplines = db.disciplines.filter(
    (d) => d.id !== id || d.userId !== userId,
  );
  if (discipline) {
    const user = db.users.find((u) => u.id === userId);
    if (user) {
      const norm = normalizeString(discipline.name);
      user.settings.deletedDisciplineNames = Array.from(
        new Set([...(user.settings.deletedDisciplineNames || []), norm]),
      );
      if (user.settings.questionAttempts?.length) {
        user.settings.questionAttempts = user.settings.questionAttempts.filter(
          (attempt) =>
            attempt.topicId !== null && !topicIds.includes(attempt.topicId),
        );
      }
    }
  }
  writeDatabase(db);
}

export interface TopicFilters {
  disciplineId?: number;
  search?: string;
}

export async function getTopicsByUser(
  userId: number,
  filters?: TopicFilters,
): Promise<Topic[]> {
  const db = readDatabase();
  let topics = db.topics.filter((t) => t.userId === userId);
  if (filters?.disciplineId)
    topics = topics.filter((t) => t.disciplineId === filters.disciplineId);
  if (filters?.search) {
    const searchLower = filters.search.toLowerCase();
    topics = topics.filter((t) => t.name.toLowerCase().includes(searchLower));
  }
  return topics.sort((a, b) => {
    if (a.disciplineId !== b.disciplineId)
      return a.disciplineId - b.disciplineId;
    const orderA =
      typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const orderB =
      typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    const dateA = a.studyDate || a.createdAt || "";
    const dateB = b.studyDate || b.createdAt || "";
    return dateB.localeCompare(dateA);
  });
}

export async function getTopicById(
  id: number,
  userId: number,
): Promise<Topic | null> {
  const db = readDatabase();
  return db.topics.find((t) => t.id === id && t.userId === userId) || null;
}

export async function createTopic(data: {
  userId: number;
  disciplineId: number;
  name: string;
  studyDate: string;
  notes: string | null;
  studyTimeSeconds?: number;
}): Promise<{ id: number }> {
  const db = readDatabase();
  db.counters.topics++;
  const disciplineTopics = db.topics.filter(
    (t) => t.userId === data.userId && t.disciplineId === data.disciplineId,
  );
  const nextOrder = disciplineTopics.length
    ? Math.max(...disciplineTopics.map((t) => t.order || 0)) + 1
    : 1;
  const newTopic: Topic = {
    id: db.counters.topics,
    userId: data.userId,
    disciplineId: data.disciplineId,
    name: data.name,
    order: nextOrder,
    studyDate: data.studyDate,
    notes: data.notes,
    studyTimeSeconds: data.studyTimeSeconds || 0,
    createdAt: now(),
    updatedAt: now(),
  };
  db.topics.push(newTopic);
  writeDatabase(db);
  return { id: newTopic.id };
}

export type TopicUpdateData = Partial<
  Pick<
    Topic,
    | "name"
    | "disciplineId"
    | "notes"
    | "studyDate"
    | "studyTimeSeconds"
    | "topicNotes"
  >
>;

export async function updateTopic(
  id: number,
  userId: number,
  data: TopicUpdateData,
): Promise<void> {
  const db = readDatabase();
  const index = db.topics.findIndex((t) => t.id === id && t.userId === userId);
  if (index >= 0) {
    db.topics[index] = { ...db.topics[index], ...data, updatedAt: now() };
    writeDatabase(db);
  }
}

export async function deleteTopic(id: number, userId: number): Promise<void> {
  const db = readDatabase();
  db.revisions = db.revisions.filter((r) => r.topicId !== id);
  db.notes = db.notes.filter((n) => n.topicId !== id);
  db.topics = db.topics.filter((t) => t.id !== id || t.userId !== userId);
  writeDatabase(db);
}

export async function mergeDisciplines(
  userId: number,
  sourceId: number,
  targetId: number,
): Promise<{ success: boolean; movedTopics: number; mergedTopics: number }> {
  const db = readDatabase();
  const sourceDisc = db.disciplines.find(
    (d) => d.id === sourceId && d.userId === userId,
  );
  const targetDisc = db.disciplines.find(
    (d) => d.id === targetId && d.userId === userId,
  );
  if (!sourceDisc || !targetDisc) {
    throw new Error("Disciplina de origem ou destino não encontrada");
  }

  // Backup automático antes de mexer em tópicos/revisões/erros (item 3).
  backupJsonPayload(getDataDir(), "mescla-disciplinas", {
    userId,
    source: sourceDisc,
    target: targetDisc,
    topics: db.topics.filter((t) => t.disciplineId === sourceId),
    revisions: db.revisions.filter((r) =>
      db.topics.some((t) => t.id === r.topicId && t.disciplineId === sourceId),
    ),
    questionErrors: (db.questionErrors || []).filter(
      (e) => e.disciplineId === sourceId,
    ),
    questionAttempts: (db.questionAttempts || []).filter(
      (a) => a.disciplineId === sourceId,
    ),
    flashcards: (db.flashcards || []).filter(
      (f) => f.disciplineId === sourceId,
    ),
    notes: (db.notes || []).filter((n) => n.disciplineId === sourceId),
  });

  let movedTopics = 0;
  for (const t of db.topics) {
    if (t.disciplineId === sourceId && t.userId === userId) {
      t.disciplineId = targetId;
      t.updatedAt = now();
      movedTopics++;
    }
  }

  if (db.questionErrors) {
    for (const qe of db.questionErrors) {
      if (qe.disciplineId === sourceId && qe.userId === userId) {
        qe.disciplineId = targetId;
      }
    }
  }

  for (const n of db.notes) {
    if (n.disciplineId === sourceId && n.userId === userId) {
      n.disciplineId = targetId;
      n.updatedAt = now();
    }
  }

  targetDisc.studyTimeSeconds =
    (targetDisc.studyTimeSeconds || 0) + (sourceDisc.studyTimeSeconds || 0);

  // v6.9.7 (item 7): a performance da disciplina também soma. Antes a mescla
  // movia os tópicos, mas o total de questões da origem desaparecia da lista.
  const sourcePerf = (sourceDisc.performance || {}) as Record<string, any>;
  const targetPerf = (targetDisc.performance || {}) as Record<string, any>;
  const sourceResolved = Math.max(
    Number(sourcePerf.questionsResolved) || 0,
    (Number(sourcePerf.correctCount) || 0) +
      (Number(sourcePerf.errorCount) || 0),
  );
  const sumResolved =
    (Number(targetPerf.questionsResolved) || 0) + sourceResolved;
  const sumCorrect =
    (Number(targetPerf.correctCount) || 0) +
    (Number(sourcePerf.correctCount) || 0);
  const sumErrors =
    (Number(targetPerf.errorCount) || 0) + (Number(sourcePerf.errorCount) || 0);
  if (sumResolved > 0 || sumCorrect > 0 || sumErrors > 0) {
    const lastImportedAt = [
      targetPerf.lastImportedAt,
      sourcePerf.lastImportedAt,
    ]
      .filter(Boolean)
      .sort()
      .pop();
    targetDisc.performance = {
      ...targetPerf,
      bySource: sumBySource([targetPerf, sourcePerf]),
      questionsResolved: sumResolved,
      correctCount: sumCorrect,
      errorCount: sumErrors,
      accuracy:
        sumResolved > 0 ? Math.round((sumCorrect / sumResolved) * 100) : 0,
      ...(lastImportedAt ? { lastImportedAt } : {}),
    };
  }

  // Merge também é uma exclusão: impede que sync/import recrie a origem.
  const user = db.users.find((u) => u.id === userId);
  if (user) {
    const sourceNorm = normalizeString(sourceDisc.name);
    user.settings.deletedDisciplineNames = Array.from(
      new Set([...(user.settings.deletedDisciplineNames || []), sourceNorm]),
    );
  }

  if (db.flashcards) {
    for (const f of db.flashcards) {
      if (f.disciplineId === sourceId && f.userId === userId) {
        f.disciplineId = targetId;
      }
    }
  }
  if (db.essays) {
    for (const e of db.essays) {
      if (e.disciplineId === sourceId && e.userId === userId) {
        e.disciplineId = targetId;
      }
    }
  }

  // v6.9.4 (item 3): histórico por questão acompanha a disciplina.
  for (const attempt of db.questionAttempts || []) {
    if (attempt.disciplineId === sourceId && attempt.userId === userId) {
      attempt.disciplineId = targetId;
    }
  }

  // Tópicos homônimos (mesmo nome normalizado) somam performance em vez de
  // continuarem duplicados dentro da disciplina de destino.
  const mergedTopics = mergeHomonymousTopics(db, userId, targetId);

  db.disciplines = db.disciplines.filter(
    (d) => d.id !== sourceId || d.userId !== userId,
  );

  if (user) {
    pushStudyEvent(user, {
      id: `mescla-disciplinas-${sourceId}-${targetId}-${Date.now()}`,
      type: "session",
      occurredAt: now(),
      title: `Disciplinas mescladas: ${sourceDisc.name} → ${targetDisc.name}`,
      detail: `${movedTopics} tópico(s) movido(s) · ${mergedTopics.absorbed} fundido(s) · ${sourceResolved} questão(ões) somadas · backup em data/backups/mescla-disciplinas-*.json.`,
      disciplineId: targetId,
      disciplineName: targetDisc.name,
      source: "mescla-disciplinas",
    });
  }

  writeDatabase(db);
  return {
    success: true,
    movedTopics: movedTopics - mergedTopics.absorbed,
    mergedTopics: mergedTopics.absorbed,
  };
}

/**
 * Agrupa os tópicos de uma disciplina por nome normalizado e funde os
 * duplicados no de menor id: revisões, tentativas, flashcards, erros, notas e
 * performance somada. Usado pela mescla de disciplinas (item 3).
 */
export function mergeHomonymousTopics(
  db: Database,
  userId: number,
  disciplineId: number,
): {
  absorbed: number;
  groups: Array<{ name: string; into: number; from: number[] }>;
} {
  const topics = db.topics.filter(
    (t) => t.userId === userId && t.disciplineId === disciplineId,
  );
  const groups = new Map<string, typeof topics>();
  for (const topic of topics) {
    const key = normalizeString(topic.name);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(topic);
    groups.set(key, list);
  }

  const merged: Array<{ name: string; into: number; from: number[] }> = [];
  let absorbed = 0;

  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.id - b.id);
    const canonical = sorted[0];
    const others = sorted.slice(1);
    const fromIds = others.map((t) => t.id);

    for (const other of others) {
      for (const revision of db.revisions) {
        if (revision.topicId === other.id && revision.userId === userId)
          revision.topicId = canonical.id;
      }
      for (const attempt of db.questionAttempts || []) {
        if (attempt.topicId === other.id) attempt.topicId = canonical.id;
      }
      for (const error of db.questionErrors || []) {
        if (error.topicId === other.id && error.userId === userId)
          error.topicId = canonical.id;
      }
      for (const note of db.notes || []) {
        if (note.topicId === other.id && note.userId === userId)
          note.topicId = canonical.id;
      }
      for (const flashcard of db.flashcards || []) {
        if (flashcard.topicId === other.id && flashcard.userId === userId)
          flashcard.topicId = canonical.id;
      }

      const fromPerf =
        other.performance || ({} as NonNullable<Topic["performance"]>);
      const intoPerf =
        canonical.performance || ({} as NonNullable<Topic["performance"]>);
      const resolved =
        (Number(intoPerf.questionsResolved) || 0) +
        Math.max(
          Number(fromPerf.questionsResolved) || 0,
          (Number(fromPerf.correctCount) || 0) +
            (Number(fromPerf.errorCount) || 0),
        );
      const correct =
        (Number(intoPerf.correctCount) || 0) +
        (Number(fromPerf.correctCount) || 0);
      const errors =
        (Number(intoPerf.errorCount) || 0) + (Number(fromPerf.errorCount) || 0);
      canonical.performance = {
        ...intoPerf,
        ...fromPerf,
        questionsResolved: resolved,
        correctCount: correct,
        errorCount: errors,
        bySource: sumBySource([intoPerf, fromPerf]),
        accuracy: resolved > 0 ? Math.round((correct / resolved) * 100) : 0,
      };
      canonical.studyTimeSeconds =
        (canonical.studyTimeSeconds || 0) + (other.studyTimeSeconds || 0);
      canonical.topicNotes = Array.from(
        new Set([...(canonical.topicNotes || []), ...(other.topicNotes || [])]),
      );
      canonical.updatedAt = now();
      absorbed++;
    }

    db.topics = db.topics.filter(
      (t) =>
        !(
          t.userId === userId &&
          t.disciplineId === disciplineId &&
          fromIds.includes(t.id)
        ),
    );
    merged.push({ name: key, into: canonical.id, from: fromIds });
  }

  return { absorbed, groups: merged };
}

export async function mergeTopics(
  userId: number,
  sourceId: number,
  targetId: number,
): Promise<{ success: boolean; movedRevisions: number }> {
  const db = readDatabase();
  const sourceTopic = db.topics.find(
    (t) => t.id === sourceId && t.userId === userId,
  );
  const targetTopic = db.topics.find(
    (t) => t.id === targetId && t.userId === userId,
  );
  if (!sourceTopic || !targetTopic) {
    throw new Error("Tema de origem ou destino não encontrado");
  }

  let movedRevisions = 0;
  for (const r of db.revisions) {
    if (r.topicId === sourceId && r.userId === userId) {
      r.topicId = targetId;
      r.updatedAt = now();
      movedRevisions++;
    }
  }

  if (db.questionErrors) {
    for (const qe of db.questionErrors) {
      if (qe.topicId === sourceId && qe.userId === userId) {
        qe.topicId = targetId;
      }
    }
  }

  for (const n of db.notes) {
    if (n.topicId === sourceId && n.userId === userId) {
      n.topicId = targetId;
      n.updatedAt = now();
    }
  }

  const sPerf = sourceTopic.performance || {
    questionsResolved: 0,
    correctCount: 0,
    errorCount: 0,
  };
  const tPerf = targetTopic.performance || {
    questionsResolved: 0,
    correctCount: 0,
    errorCount: 0,
  };
  const newResolved =
    (sPerf.questionsResolved || 0) + (tPerf.questionsResolved || 0);
  const newCorrect = (sPerf.correctCount || 0) + (tPerf.correctCount || 0);
  const newError = (sPerf.errorCount || 0) + (tPerf.errorCount || 0);
  targetTopic.performance = {
    questionsResolved: newResolved,
    correctCount: newCorrect,
    errorCount: newError,
    bySource: sumBySource([sPerf, tPerf]),
    accuracy:
      newResolved > 0 ? Math.round((newCorrect / newResolved) * 100) : 0,
    lastStudied:
      sourceTopic.performance?.lastStudied ||
      targetTopic.performance?.lastStudied,
  };

  targetTopic.studyTimeSeconds =
    (targetTopic.studyTimeSeconds || 0) + (sourceTopic.studyTimeSeconds || 0);
  db.topics = db.topics.filter((t) => t.id !== sourceId || t.userId !== userId);

  writeDatabase(db);
  return { success: true, movedRevisions };
}

export interface RevisionFilters {
  topicId?: number;
  completed?: boolean;
  ignored?: boolean;
}

/**
 * Memo da lista de revisões por (usuário, filtros).
 *
 * Ordenar 21 mil revisões custa ~15 ms e acontecia em TODA leitura: qualquer
 * tela que pedisse revisões pagava o preço. A chave carrega a versão do banco,
 * que muda a cada escrita, então nunca serve dado velho.
 */
let revisionListCache: {
  version: number;
  key: string;
  list: Revision[];
} | null = null;

export async function getRevisionsByUser(
  userId: number,
  filters?: RevisionFilters,
): Promise<Revision[]> {
  const db = readDatabase();
  const filterKey = [
    userId,
    filters?.topicId ?? "",
    filters?.completed ?? "",
    filters?.ignored ?? "",
  ].join("|");
  const version = databaseVersion();
  if (
    revisionListCache &&
    revisionListCache.version === version &&
    revisionListCache.key === filterKey
  ) {
    return revisionListCache.list.slice();
  }
  let revisions = db.revisions.filter((r) => r.userId === userId);
  if (filters?.topicId)
    revisions = revisions.filter((r) => r.topicId === filters.topicId);
  if (filters?.completed !== undefined)
    revisions = revisions.filter((r) => r.completed === filters.completed);
  if (filters?.ignored !== undefined)
    revisions = revisions.filter((r) => r.ignored === filters.ignored);
  // Data ISO ordena lexicograficamente; comparar direto é mais barato que
  // `localeCompare` (collation-aware). O custo real, porém, era reordenar a
  // lista a cada leitura — por isso o memo acima.
  revisions.sort((a, b) => {
    const left = a.scheduledDate || "";
    const right = b.scheduledDate || "";
    return left < right ? -1 : left > right ? 1 : 0;
  });
  revisionListCache = { version, key: filterKey, list: revisions };
  return revisions.slice();
}

export interface RevisionInput {
  userId: number;
  topicId: number;
  scheduledDate: string;
  type: "revision" | "test";
  revisionNumber: number;
  completed?: boolean;
}

export async function createRevisions(
  revisionsData: RevisionInput[],
): Promise<void> {
  if (revisionsData.length === 0) return;
  const db = readDatabase();

  // Idempotência: a mesma revisão (tópico + data + número + tipo) não pode
  // existir duas vezes. Antes, cada importação/geração empilhava uma cópia.
  const existingKeys = new Set(
    db.revisions.map((revision) =>
      [
        revision.userId,
        revision.topicId,
        revision.scheduledDate,
        revision.revisionNumber,
        revision.type,
      ].join("|"),
    ),
  );

  // Batch all inserts before a single write — avoids N disk writes
  for (const data of revisionsData) {
    const key = [
      data.userId,
      data.topicId,
      data.scheduledDate,
      data.revisionNumber,
      data.type,
    ].join("|");
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);

    db.counters.revisions++;
    const revisionId = db.counters.revisions;
    db.revisions.push({
      id: revisionId,
      userId: data.userId,
      topicId: data.topicId,
      scheduledDate: data.scheduledDate,
      type: data.type,
      revisionNumber: data.revisionNumber,
      completed: data.completed ?? false,
      ignored: false,
      completedAt: null,
      createdAt: now(),
      updatedAt: now(),
    });
    const context = eventContext(db, data.topicId);
    pushStudyEvent(
      db.users.find((user) => user.id === data.userId),
      {
        id: `rev-${revisionId}`,
        type: "revision",
        occurredAt: now(),
        title: `Revisão agendada: ${context.topicName || "tópico"}`,
        detail: `Prevista para ${data.scheduledDate}`,
        topicId: data.topicId,
        disciplineId: context.disciplineId,
        topicName: context.topicName,
        disciplineName: context.disciplineName,
      },
    );
  }
  writeDatabase(db);
}

export async function markRevisionCompleted(
  id: number,
  userId: number,
  completed: boolean,
): Promise<void> {
  const db = readDatabase();
  const index = db.revisions.findIndex(
    (r) => r.id === id && r.userId === userId,
  );
  if (index >= 0) {
    db.revisions[index].completed = completed;
    db.revisions[index].completedAt = completed ? now() : null;
    db.revisions[index].updatedAt = now();
    const revision = db.revisions[index];
    const context = eventContext(db, revision.topicId);
    pushStudyEvent(
      db.users.find((user) => user.id === userId),
      {
        id: `rev-${revision.id}`,
        type: "revision",
        occurredAt: now(),
        title: completed
          ? `Revisão concluída: ${context.topicName || "tópico"}`
          : `Revisão reaberta: ${context.topicName || "tópico"}`,
        detail: completed ? "Concluída" : "Reaberta",
        topicId: revision.topicId,
        disciplineId: context.disciplineId,
        topicName: context.topicName,
        disciplineName: context.disciplineName,
      },
    );
    // v6.9.11 (A2/4.1): concluir a revisão conta como uma recuperação espaçada
    // (nunca como questão nova). Reabrir não desconta: erro/desfazer não zera.
    if (completed) {
      const user = db.users.find((item) => item.id === userId);
      if (user) {
        addMasteryRecallInDb(db, user, revision.topicId, localDayISO(), false);
      }
    }
    writeDatabase(db);
  }
}

/**
 * v6.9.8 (item 1.3): revisões pendentes de UM tópico que já venceram
 * (`scheduledDate <= hoje local`). Futuras não entram: o calendário 25/50 é
 * intocável — nada é criado nem reagendado.
 */
export async function countTopicBacklog(
  userId: number,
  topicId: number,
  todayLocal: string,
): Promise<{ duePending: number; previous: number }> {
  const today = normalizeLocalDay(todayLocal);
  const revisions = await getRevisionsByUser(userId, {
    completed: false,
    ignored: false,
  });
  const due = revisions.filter(
    (revision) =>
      revision.topicId === topicId &&
      Boolean(today) &&
      String(revision.scheduledDate || "") <= today,
  );
  return {
    duePending: due.length,
    // "anteriores" = todas menos a revisão ativa da sessão.
    previous: Math.max(0, due.length - 1),
  };
}

/**
 * v6.9.8 (item 1.3): conclui em lote o backlog vencido de um tópico.
 * Idempotente, com backup antes de gravar. Nunca toca em revisão futura,
 * nunca cria revisão nova e não altera a regra 25/50.
 */
export async function completeTopicBacklog(
  userId: number,
  topicId: number,
  todayLocal: string,
): Promise<{ completed: number; revisionIds: number[] }> {
  const today = normalizeLocalDay(todayLocal);
  if (!today) return { completed: 0, revisionIds: [] };
  const db = readDatabase();
  const due = db.revisions.filter(
    (revision) =>
      revision.userId === userId &&
      revision.topicId === topicId &&
      !revision.completed &&
      !revision.ignored &&
      String(revision.scheduledDate || "") <= today,
  );
  if (due.length === 0) return { completed: 0, revisionIds: [] };

  // Ação em lote sobre dados do aluno: cópia de segurança antes de gravar.
  backupJsonPayload(getDataDir(), `backlog-topico-${topicId}`, db);

  const stamp = now();
  for (const revision of due) {
    revision.completed = true;
    revision.completedAt = stamp;
    revision.updatedAt = stamp;
  }
  const context = eventContext(db, topicId);
  pushStudyEvent(
    db.users.find((user) => user.id === userId),
    {
      id: `rev-batch-${topicId}-${today}`,
      type: "revision",
      occurredAt: stamp,
      title: `Revisões concluídas em lote: ${context.topicName || "tópico"}`,
      detail: `${due.length} revisão(ões) com data até ${today}`,
      topicId,
      disciplineId: context.disciplineId,
      topicName: context.topicName,
      disciplineName: context.disciplineName,
    },
  );
  writeDatabase(db);
  return {
    completed: due.length,
    revisionIds: due.map((revision) => revision.id),
  };
}

/**
 * Coalescer dívida antiga (6.10.25): prévia sem escrita; aplicar com
 * backup antes e UMA escrita; desfazer por lote. Mantém representante
 * por tópico, nada apagado, nada automático — só ação explícita.
 */
export async function previewCoalesceReviewDebt(
  userId: number,
  todayLocal: string,
  minOverdueDays?: number,
) {
  const today = normalizeLocalDay(todayLocal) || localDayISO();
  const db = readDatabase();
  const plan = planReviewCoalesce(
    db.revisions.filter((revision) => revision.userId === userId),
    today,
    { minOverdueDays },
  );
  return { ...plan, today };
}

export async function coalesceReviewDebt(
  userId: number,
  todayLocal: string,
  minOverdueDays?: number,
): Promise<{
  batchId: string | null;
  coalesced: number;
  topics: number;
  duePendingAfter: number;
}> {
  const today = normalizeLocalDay(todayLocal) || localDayISO();
  const db = readDatabase();
  const mine = db.revisions.filter((revision) => revision.userId === userId);
  const plan = planReviewCoalesce(mine, today, { minOverdueDays });
  if (plan.coalesceIds.length === 0) {
    return {
      batchId: null,
      coalesced: 0,
      topics: 0,
      duePendingAfter: plan.duePendingAfter,
    };
  }
  backupJsonPayload(getDataDir(), "coalesce-revisoes", db);
  const stamp = now();
  const batchId = `coalesce-${today}-${Date.now().toString(36)}`;
  const applied = applyReviewCoalesce(mine, plan, batchId, stamp);
  const byId = new Map(
    applied.revisions.map((revision) => [revision.id, revision]),
  );
  db.revisions = db.revisions.map((revision) =>
    revision.userId === userId && byId.has(revision.id)
      ? (byId.get(revision.id) as typeof revision)
      : revision,
  );
  writeDatabase(db);
  return {
    batchId,
    coalesced: applied.changed,
    topics: plan.topicIds.length,
    duePendingAfter: plan.duePendingAfter,
  };
}

export async function undoCoalesceReviewDebt(
  userId: number,
  batchId: string,
): Promise<{ restored: number }> {
  const db = readDatabase();
  const mine = db.revisions.filter((revision) => revision.userId === userId);
  if (!mine.some((revision) => revision.coalescedBatchId === batchId)) {
    return { restored: 0 };
  }
  backupJsonPayload(getDataDir(), "coalesce-revisoes-desfazer", db);
  const undone = undoReviewCoalesce(mine, batchId, now());
  const byId = new Map(
    undone.revisions.map((revision) => [revision.id, revision]),
  );
  db.revisions = db.revisions.map((revision) =>
    revision.userId === userId && byId.has(revision.id)
      ? (byId.get(revision.id) as typeof revision)
      : revision,
  );
  writeDatabase(db);
  return { restored: undone.restored };
}

/**
 * v6.9.8 (item 2.4): correções seguras do cartão "Saúde dos dados".
 *
 * Nenhuma delas apaga histórico: reordena, marca enunciado como pendente,
 * remove simulado que nunca foi respondido e reagenda flashcard esquecido.
 * Todas gravam backup ANTES de tocar no banco.
 */
export async function applyDataHealthFix(
  userId: number,
  fix: DataHealthFixId,
  todayLocal?: string,
): Promise<{ affected: number; backup: string | null }> {
  const db = readDatabase();
  const today = normalizeLocalDay(todayLocal) || localDayISO();
  const stamp = now();
  let affected = 0;

  const backup = backupJsonPayload(getDataDir(), `saude-dados-${fix}`, db);

  if (fix === "reorder-disciplines") {
    const mine = db.disciplines.filter(
      (discipline) => discipline.userId === userId,
    );
    const ordered = [...mine].sort(
      (a, b) => (b.weight || 1) - (a.weight || 1) || a.id - b.id,
    );
    ordered.forEach((discipline, index) => {
      if (discipline.order !== index + 1) {
        discipline.order = index + 1;
        discipline.updatedAt = stamp;
        affected += 1;
      }
    });
  } else if (fix === "delete-empty-mock-exams") {
    const before = db.mockExams.length;
    db.mockExams = db.mockExams.filter(
      (exam) =>
        exam.userId !== userId || Object.keys(exam.answers || {}).length > 0,
    );
    affected = before - db.mockExams.length;
  } else if (fix === "mark-errors-statement-pending") {
    for (const error of db.questionErrors || []) {
      if (error.userId !== userId) continue;
      if (error.statementPending === true) continue;
      if (String(error.statement || "").trim().length >= 20) continue;
      error.statementPending = true;
      affected += 1;
    }
  } else if (fix === "reschedule-stale-flashcards") {
    const cutoff = addLocalDays(today, -90);
    for (const card of db.flashcards || []) {
      if (card.userId !== userId || card.archived) continue;
      // sweep-ok: nextReviewDate já é uma data gravada (YYYY-MM-DD).
      const day = String(card.nextReviewDate || "").slice(0, 10);
      if (!day || day >= cutoff) continue;
      card.nextReviewDate = today;
      card.updatedAt = stamp;
      affected += 1;
    }
  }

  if (affected > 0) writeDatabase(db);
  return { affected, backup };
}

export function applyWeekReplan(userId: number, input: unknown) {
  const changes = weekReplanSchema.parse(input);
  const db = readDatabase();
  const updated = applyWeekDates(db.revisions.filter(row => row.userId === userId), changes);
  const byId = new Map(updated.map(row => [row.id, row]));
  db.revisions = db.revisions.map(row => row.userId === userId && byId.has(row.id)
    ? { ...byId.get(row.id)!, updatedAt: now() }
    : row);
  writeDatabase(db);
  return { moved: updated.length };
}

export async function rescheduleRevision(
  id: number,
  userId: number,
  newDate: string,
): Promise<void> {
  const db = readDatabase();
  const index = db.revisions.findIndex(
    (r) => r.id === id && r.userId === userId,
  );
  if (index >= 0) {
    db.revisions[index].scheduledDate = newDate;
    db.revisions[index].updatedAt = now();
    writeDatabase(db);
  }
}

export async function markRevisionIgnored(
  id: number,
  userId: number,
  ignored: boolean,
): Promise<void> {
  const db = readDatabase();
  const index = db.revisions.findIndex(
    (r) => r.id === id && r.userId === userId,
  );
  if (index >= 0) {
    db.revisions[index].ignored = ignored;
    db.revisions[index].updatedAt = now();
    const revision = db.revisions[index];
    const context = eventContext(db, revision.topicId);
    pushStudyEvent(
      db.users.find((user) => user.id === userId),
      {
        id: `rev-${revision.id}`,
        type: "revision",
        occurredAt: now(),
        title: `${ignored ? "Revisão ignorada" : "Revisão reativada"}: ${context.topicName || "tópico"}`,
        detail: ignored ? "Ignorada" : "Reativada",
        topicId: revision.topicId,
        disciplineId: context.disciplineId,
        topicName: context.topicName,
        disciplineName: context.disciplineName,
      },
    );
    writeDatabase(db);
  }
}

export async function updateRevisionLink(
  id: number,
  userId: number,
  link: string,
): Promise<void> {
  const db = readDatabase();
  const index = db.revisions.findIndex(
    (r) => r.id === id && r.userId === userId,
  );
  if (index >= 0) {
    db.revisions[index].link = link;
    db.revisions[index].updatedAt = now();
    writeDatabase(db);
  }
}

export async function getMockExamsByUser(userId: number): Promise<MockExam[]> {
  const db = readDatabase();
  return db.mockExams
    .filter((m) => m.userId === userId)
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

export async function createMockExam(
  data: Omit<MockExam, "id" | "createdAt">,
): Promise<MockExam> {
  const db = readDatabase();
  if (data.submissionId) {
    const saved = db.mockExams.find(
      (exam) =>
        exam.userId === data.userId && exam.submissionId === data.submissionId,
    );
    if (saved) return saved;
  }
  db.counters.mockExams++;
  const newExam: MockExam = {
    id: db.counters.mockExams,
    ...data,
    createdAt: now(),
  };
  db.mockExams.push(newExam);
  writeDatabase(db);
  return newExam;
}

export async function updateMockExam(
  id: number,
  userId: number,
  data: Partial<Omit<MockExam, "id" | "userId" | "createdAt">>,
): Promise<void> {
  const db = readDatabase();
  const index = db.mockExams.findIndex(
    (m) => m.id === id && m.userId === userId,
  );
  if (index >= 0) {
    db.mockExams[index] = { ...db.mockExams[index], ...data };
    writeDatabase(db);
  }
}

export async function deleteMockExam(
  id: number,
  userId: number,
): Promise<void> {
  const db = readDatabase();
  db.mockExams = db.mockExams.filter(
    (m) => !(m.id === id && m.userId === userId),
  );
  writeDatabase(db);
}

export async function getNotesByUser(userId: number): Promise<StudyNote[]> {
  const db = readDatabase();
  return db.notes
    .filter((n) => n.userId === userId)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export async function upsertNote(
  data: Partial<StudyNote> & {
    userId: number;
    disciplineId: number;
    title: string;
    content: string;
  },
): Promise<number> {
  const db = readDatabase();
  if (data.id) {
    const index = db.notes.findIndex(
      (n) => n.id === data.id && n.userId === data.userId,
    );
    if (index < 0) throw new Error("Anotação não encontrada.");
    db.notes[index] = { ...db.notes[index], ...data, updatedAt: now() };
  } else {
    db.counters.notes++;
    db.notes.push({
      id: db.counters.notes,
      userId: data.userId,
      disciplineId: data.disciplineId,
      topicId: data.topicId,
      title: data.title,
      content: data.content,
      createdAt: now(),
      updatedAt: now(),
    });
  }
  writeDatabase(db);
  return data.id ?? db.counters.notes;
}

export async function createNote(data: {
  userId: number;
  title: string;
  content: string;
  disciplineId?: number;
  topicId?: number;
}): Promise<void> {
  const db = readDatabase();
  let discId = data.disciplineId;
  if (!discId) {
    const userDiscs = db.disciplines.filter((d) => d.userId === data.userId);
    discId = userDiscs[0]?.id || 0;
  }

  db.counters.notes++;
  db.notes.push({
    id: db.counters.notes,
    userId: data.userId,
    disciplineId: discId,
    topicId: data.topicId,
    title: data.title,
    content: data.content,
    createdAt: now(),
    updatedAt: now(),
  });
  writeDatabase(db);
}

export async function updateNote(
  id: number,
  userId: number,
  data: Partial<
    Pick<StudyNote, "title" | "content" | "disciplineId" | "topicId">
  >,
): Promise<void> {
  const db = readDatabase();
  const index = db.notes.findIndex((n) => n.id === id && n.userId === userId);
  if (index >= 0) {
    db.notes[index] = { ...db.notes[index], ...data, updatedAt: now() };
    writeDatabase(db);
  }
}

export async function deleteNote(id: number, userId: number): Promise<void> {
  const db = readDatabase();
  db.notes = db.notes.filter((n) => n.id !== id || n.userId !== userId);
  writeDatabase(db);
}

export async function exportDatabaseForUser(userId: number): Promise<string> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error("Usuário não encontrado");

  // Allowlist explícita, sem `...db`: o spread vazava toda coleção não
  // listada (mentorOpportunity, studentFact, mentorFinding, aiKeyStat,
  // conceptConfusions, extraCollections, contadores globais e qualquer
  // coleção futura) com linhas de TODOS os usuários, e mentorSessions
  // saía sem filtro nenhum. Agora cada coleção de Database sai filtrada
  // por userId; linha sem dono não sai (não dá para provar de quem é).
  const own = <T extends { userId?: unknown }>(rows: T[] | undefined): T[] =>
    (Array.isArray(rows) ? rows : []).filter((row) => row?.userId === userId);

  // Confusões: coleção própria (celular) + settings.conceptConfusions
  // (servidor), unidas pelo par de conceitos.
  const confusionByPair = new Map<string, any>();
  const collectConfusions = (list: unknown, stampUser: boolean) => {
    if (!Array.isArray(list)) return;
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const key =
        row.conceptA && row.conceptB
          ? [normalizeString(row.conceptA), normalizeString(row.conceptB)]
              .sort()
              .join("::")
          : `raw:${JSON.stringify(row)}`;
      if (!confusionByPair.has(key)) {
        confusionByPair.set(key, stampUser ? { ...row, userId } : row);
      }
    }
  };
  collectConfusions(own(db.conceptConfusions as any[]), false);
  collectConfusions((user.settings as any)?.conceptConfusions, true);

  // Extras só saem se der para provar o dono: linha com userId do
  // usuário, record chaveado por userId, ou array de linhas do usuário.
  // cadernosBrowser/mentorSessions têm campo próprio abaixo.
  const extraCollections: Array<{ key: string; data: unknown }> = [];
  for (const extra of Array.isArray(db.extraCollections)
    ? db.extraCollections
    : []) {
    if (!extra || typeof extra !== "object" || typeof extra.key !== "string") {
      continue;
    }
    if (extra.key === "cadernosBrowser" || extra.key === "mentorSessions") {
      continue;
    }
    if ((extra as any).userId === userId) {
      extraCollections.push(extra);
    } else if (Array.isArray(extra.data)) {
      const rows = own(extra.data as any[]);
      if (rows.length > 0)
        extraCollections.push({ key: extra.key, data: rows });
    } else if (
      extra.data &&
      typeof extra.data === "object" &&
      userId in (extra.data as Record<string, unknown>)
    ) {
      extraCollections.push({
        key: extra.key,
        data: { [userId]: (extra.data as Record<string, unknown>)[userId] },
      });
    }
  }

  const userDb: Record<string, any> = {
    users: [withoutSecrets(user)],
    disciplines: own(db.disciplines),
    topics: own(db.topics),
    revisions: own(db.revisions),
    mockExams: own(db.mockExams),
    notes: own(db.notes),
    flashcards: own(db.flashcards),
    questionErrors: own(db.questionErrors),
    essays: own(db.essays),
    browserSnapshots: own(db.browserSnapshots),
    questionAttempts: own(db.questionAttempts as any[]),
    questionBookmarks: own(db.questionBookmarks as any[]),
    questionReviewState: own(db.questionReviewState as any[]),
    questionSets: own(db.questionSets as any[]),
    mentorThread: own(db.mentorThread as any[]),
    mentorMessage: own(db.mentorMessage as any[]),
    mentorFact: own(db.mentorFact as any[]),
    mentorAgenda: own(db.mentorAgenda as any[]),
    mentorTurn: own(db.mentorTurn as any[]),
    mentorOpportunity: own(db.mentorOpportunity as any[]),
    studentFact: own(db.studentFact as any[]),
    mentorFinding: own(db.mentorFinding as any[]),
    aiKeyStat: own(db.aiKeyStat as any[]),
    mentorSessions: own(db.mentorSessions as any[]),
    subjectiveAnswers: own(db.subjectiveAnswers as any[]),
    conceptConfusions: Array.from(confusionByPair.values()),
    extraCollections,
    cadernosBrowser: db.cadernosBrowser?.[userId]
      ? { [userId]: db.cadernosBrowser[userId] }
      : {},
  };

  // Contadores recalculados das linhas exportadas: o contador global
  // vazaria volume de outros usuários (e o cursor de rodízio de chaves).
  const counters: Record<string, number> = {};
  for (const [name, rows] of Object.entries(userDb)) {
    if (Array.isArray(rows)) counters[name] = counterFloor(rows);
  }
  userDb.counters = counters;

  const totalRecords =
    userDb.disciplines.length + userDb.topics.length + userDb.revisions.length +
    userDb.questionAttempts.length + userDb.questionErrors.length +
    userDb.questionBookmarks.length + userDb.questionReviewState.length +
    userDb.questionSets.length + userDb.mockExams.length;
  if (totalRecords === 0) {
    throw new Error(
      "O seu banco de dados de estudos está vazio. Não há registros para exportar.",
    );
  }

  return JSON.stringify(userDb, null, 2);
}

export async function exportDatabase(): Promise<string> {
  const db = readDatabase();
  // Nunca exportar `aiApiKey`/`pushToken`: o endpoint /api/sync/export era
  // acessível sem autenticação e entregava as chaves de IA em texto claro.
  return JSON.stringify(
    { ...db, users: db.users.map(withoutSecrets) },
    null,
    2,
  );
}

export async function importDatabaseForUser(
  jsonString: string,
  currentUserId: number,
): Promise<void> {
  try {
    const importedDb = JSON.parse(jsonString);
    if (!importedDb) {
      throw new Error("O arquivo JSON está vazio ou é inválido.");
    }

    const db = readDatabase();
    const merged = smartMergeDatabases(db, importedDb, currentUserId);
    const stats = merged._mergeReport;
    // O relatório é metadado de retorno, não deve ser persistido no banco.
    delete (merged as { _mergeReport?: unknown })._mergeReport;
    writeDatabase(merged as unknown as Database);
    // writeDatabase já atualiza o cache; resetCache() aqui fazia a leitura
    // seguinte pegar o arquivo antigo antes do rename terminar.
    console.log(
      `[Import] Smart merge finalizado para UserID=${currentUserId}: ` +
        `${stats?.disciplinesCount ?? merged.disciplines.length} matérias, ` +
        `${stats?.topicsCount ?? merged.topics.length} tópicos, ` +
        `${stats?.questionErrorsCount ?? (merged.questionErrors?.length || 0)} erros.`,
    );
  } catch (error) {
    console.error("[Import] Erro fatal:", error);
    throw new Error("Falha ao importar: " + (error as Error).message);
  }
}

export function syncReceiveDatabase(incomingJson: string | object): {
  success: boolean;
  stats?: any;
} {
  const incoming =
    typeof incomingJson === "string" ? JSON.parse(incomingJson) : incomingJson;
  if (!incoming || typeof incoming !== "object") {
    throw new Error("Payload de sincronização inválido.");
  }
  const db = readDatabase();
  const merged = smartMergeDatabases(db, incoming);
  const stats = merged._mergeReport;
  delete (merged as { _mergeReport?: unknown })._mergeReport;
  writeDatabase(merged as unknown as Database);
  // Não chamar resetCache(): o cache já contém o merge e limpar forçaria uma
  // leitura do arquivo antes da escrita enfileirada terminar.
  return { success: true, stats };
}

export async function importDatabase(jsonString: string): Promise<void> {
  try {
    const db = JSON.parse(jsonString);
    // Basic validation
    if (db.users && db.disciplines && db.topics && db.revisions) {
      writeDatabase(db);
    } else {
      throw new Error("Invalid database format");
    }
  } catch (error) {
    throw new Error("Falha ao importar: " + (error as Error).message);
  }
}

export async function addSyncHistory(
  userId: number,
  entry: {
    type: "upload" | "download";
    fileName?: string;
    status: "success" | "failure";
    message?: string;
  },
) {
  await runInTransaction((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (!user) return;
    if (!user.settings) user.settings = {} as any;
    if (!user.settings.syncHistory) user.settings.syncHistory = [];

    user.settings.syncHistory.unshift({
      ...entry,
      date: new Date().toISOString(),
    });

    user.settings.syncHistory = user.settings.syncHistory.slice(0, 20);
    // Faltava persistir: o histórico de sync era mutado só na memória e
    // reaparecia vazio após reiniciar o app.
    writeDatabase(db);
  });
}

export async function getCalendarData(
  userId: number,
  startDate: string,
  endDate: string,
) {
  const db = readDatabase();
  const revisions = db.revisions.filter(
    (r) =>
      r.userId === userId &&
      r.scheduledDate >= startDate &&
      r.scheduledDate <= endDate &&
      !r.ignored,
  );
  const topics = db.topics.filter((t) => t.userId === userId);
  const disciplines = db.disciplines.filter((d) => d.userId === userId);
  return { revisions, topics, disciplines };
}

/**
 * @deprecated Cópia não usada: a rota `dashboard.getStats` chama
 * `analyticsService.getDashboardStats`. Mantida só para não quebrar imports
 * antigos; ao mexer no dashboard, altere analyticsService.
 */
export async function getDashboardStats(userId: number) {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const disciplines = db.disciplines
    .filter((d) => d.userId === userId)
    .sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) -
        (b.order ?? Number.MAX_SAFE_INTEGER),
    );
  const topics = db.topics.filter((t) => t.userId === userId);
  const revisions = db.revisions.filter((r) => r.userId === userId);

  const pendingRevisions = revisions.filter(
    (r) =>
      !r.completed &&
      !r.ignored &&
      r.type === "revision" &&
      r.scheduledDate < localDayISO(),
  ).length;
  const completedRevisions = revisions.filter((r) => r.completed).length;

  // v6.9.4 (item 5): a tela de Edital continua lendo `settings.editalRows`,
  // mas a fonte agora é o concurso ativo.
  const rawSettings = (user?.settings || {}) as Record<string, any>;
  const examList = Array.isArray(rawSettings.exams) ? rawSettings.exams : [];
  const activeExam =
    examList.find((exam: any) => exam.id === rawSettings.activeExamId) ??
    examList[0] ??
    null;
  const activeRows: EditalRow[] =
    activeExam && Array.isArray(activeExam.editalRows)
      ? activeExam.editalRows
      : Array.isArray(rawSettings.editalRows)
        ? rawSettings.editalRows
        : [];
  // Payload do dashboard: sai em toda tela e chegou a 203 KB com a base real
  // (studyEvents 82 KB + edital duplicado dentro de cada concurso). Aqui enviamos
  // só o que a UI usa; listas longas têm endpoint próprio.
  const trimmedEvents = Array.isArray(rawSettings.studyEvents)
    ? rawSettings.studyEvents.slice(-30)
    : [];
  const trimmedObservations = Array.isArray(rawSettings.mentorObservations)
    ? rawSettings.mentorObservations.slice(-10)
    : [];
  const settingsView = {
    ...rawSettings,
    studyEvents: trimmedEvents,
    mentorObservations: trimmedObservations,
    // O edital do concurso ativo já vai em `editalRows` (view abaixo); os
    // demais concursos vão só com a contagem, para não duplicar a lista.
    exams: examList.map((exam: any) => {
      const { editalRows: rows, ...rest } = exam || {};
      return {
        ...rest,
        editalRowCount: Array.isArray(rows) ? rows.length : 0,
      };
    }),
    activeExamId: activeExam?.id ?? rawSettings.activeExamId,
    editalRows: activeRows,
    // Sequência derivada da atividade real na leitura: o contador guardado
    // não tinha escritor confiável e ficava parado/velho.
    studyStreak: (() => {
      const derived = deriveStudyStreakFromData({
        settings: rawSettings,
        revisions,
        errors: (db.questionErrors || []).filter(
          (error: any) => error.userId === userId,
        ),
        topics,
        attempts: ((db as any).questionAttempts || []).filter(
          (attempt: any) => ownsAttempt(db, attempt, userId),
        ),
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
  };

  return {
    totalTopics: topics.length,
    totalDisciplines: disciplines.length,
    pendingRevisions,
    completedRevisions,
    settings: settingsView,
    disciplineStats: disciplines.map((d) => {
      const discTopics = topics.filter((t) => t.disciplineId === d.id);
      // Aggregate performance from topics (questions, accuracy, etc.)
      const totalResolved = discTopics.reduce(
        (sum, t) => sum + (t.performance?.questionsResolved || 0),
        0,
      );
      const totalCorrect = discTopics.reduce(
        (sum, t) => sum + (t.performance?.correctCount || 0),
        0,
      );
      const totalError = discTopics.reduce(
        (sum, t) => sum + (t.performance?.errorCount || 0),
        0,
      );
      const aggPerformance =
        totalResolved > 0
          ? {
              questionsResolved: totalResolved,
              accuracy: Math.round((totalCorrect / totalResolved) * 100),
              correctCount: totalCorrect,
              errorCount: totalError,
            }
          : d.performance;
      const studyTimeFromTopics = discTopics.reduce(
        (sum, t) => sum + (t.studyTimeSeconds || 0),
        0,
      );
      const studyTimeSeconds = studyTimeFromTopics || d.studyTimeSeconds || 0;
      return {
        disciplineId: d.id,
        name: d.name,
        color: d.color,
        // Peso real: a fila de revisões do dashboard ordena por ele, igual
        // à tela de Revisões; sem este campo caía sempre no fator 1.
        weight: d.weight,
        topicCount: discTopics.length,
        performance: aggPerformance,
        studyTimeSeconds,
        topics: discTopics
          .sort(
            (a, b) =>
              (a.order ?? Number.MAX_SAFE_INTEGER) -
              (b.order ?? Number.MAX_SAFE_INTEGER),
          )
          .map((t) => {
            const topicRevisions = revisions.filter((r) => r.topicId === t.id);
            const completedRevCount = topicRevisions.filter(
              (r) => r.completed,
            ).length;
            return {
              id: t.id,
              name: t.name,
              studyDate: t.studyDate,
              studyTimeSeconds: t.studyTimeSeconds || 0,
              completedRevisions: completedRevCount,
              performance: t.performance,
            };
          }),
      };
    }),
  };
}

export async function updateTopicPerformance(
  topicId: number,
  userId: number,
  data: {
    correctCount: number;
    errorCount: number;
    /** Balde do incremento (default manual: mentor/lab somam por aqui). */
    source?: PerformanceSource;
  },
): Promise<void> {
  const db = readDatabase();
  const index = db.topics.findIndex(
    (t) => t.id === topicId && t.userId === userId,
  );
  if (index >= 0) {
    const current = db.topics[index].performance;
    const applied = applyPerformanceDelta(
      current,
      data.source ?? "manual",
      data.correctCount,
      data.errorCount,
    );
    db.topics[index] = {
      ...db.topics[index],
      performance: {
        ...(current ?? {}),
        questionsResolved: applied.questionsResolved,
        accuracy: applied.accuracy,
        correctCount: applied.correctCount,
        errorCount: applied.errorCount,
        bySource: applied.bySource,
        browserAbsolute: applied.browserAbsolute,
      } as Topic["performance"],
      updatedAt: now(),
    };
    writeDatabase(db);
  }
}

export interface TopicPerformanceData {
  correctCount: number;
  errorCount: number;
  errorByAttention?: number;
  errorByForgetting?: number;
  errorByTheory?: number;
  errorByTrap?: number;
  fastErrors?: number;
  slowErrors?: number;
  // Browser enriched fields
  incidencia?: number;
  totalQuestoesBanca?: number;
  bancaDominante?: string;
  bancaStats?: Record<string, { correct: number; wrong: number }>;
  dificuldade?: number;
  /**
   * Contador por fonte já calculado (adjust/record base): os totais de
   * correctCount/errorCount são o derivado e bySource é gravado como veio.
   */
  bySource?: PerformanceBySource;
  browserAbsolute?: {
    correctCount: number;
    errorCount: number;
    importedAt?: string;
  };
  /**
   * "browser" = correctCount/errorCount são o total ABSOLUTO do caderno
   * do Browser: max só no balde browser, demais fontes somam por cima.
   * Ausente = edição manual do total (diferença no balde manual se já
   * houve importação absoluta; antes dela, semeia no browser —
   * shared/questionPerformance).
   */
  absoluteSource?: "browser";
}

export async function setTopicPerformance(
  topicId: number,
  userId: number,
  data: TopicPerformanceData,
): Promise<void> {
  await runInTransaction((db) => {
    const index = db.topics.findIndex(
      (t) => t.id === topicId && t.userId === userId,
    );
    if (index < 0) return;

    const prev = db.topics[index].performance;
    // Resolução do contador por fonte (shared/questionPerformance):
    // bySource pronto > absoluto do Browser > total manual.
    const applied = data.bySource
      ? {
          bySource: data.bySource,
          browserAbsolute: data.browserAbsolute ?? prev?.browserAbsolute,
          ...totalsFromBySource(ensureBySource({ bySource: data.bySource })),
        }
      : data.absoluteSource === "browser"
        ? applyBrowserAbsolute(prev, data.correctCount, data.errorCount, now())
        : applyManualTotal(prev, data.correctCount, data.errorCount);
    const totalResolved = applied.questionsResolved;
    const accuracy = applied.accuracy;
    const today = localDayISO();

    const prevHistory = (prev?.history ?? []).filter((h) => h.date !== today);
    const history = [
      ...prevHistory,
      {
        // Depois da atualização: o último registro do dia é o retrato final.
        date: today,
        accuracy,
        questionsResolved: totalResolved,
      },
    ].slice(-30);

    db.topics[index] = {
      ...db.topics[index],
      performance: {
        questionsResolved: totalResolved,
        accuracy,
        correctCount: applied.correctCount,
        errorCount: applied.errorCount,
        bySource: applied.bySource,
        browserAbsolute: applied.browserAbsolute,
        errorByAttention: data.errorByAttention ?? prev?.errorByAttention ?? 0,
        errorByForgetting:
          data.errorByForgetting ?? prev?.errorByForgetting ?? 0,
        errorByTheory: data.errorByTheory ?? prev?.errorByTheory ?? 0,
        errorByTrap: data.errorByTrap ?? prev?.errorByTrap ?? 0,
        fastErrors: data.fastErrors ?? prev?.fastErrors ?? 0,
        slowErrors: data.slowErrors ?? prev?.slowErrors ?? 0,
        history,
        incidencia: data.incidencia ?? prev?.incidencia,
        totalQuestoesBanca: data.totalQuestoesBanca ?? prev?.totalQuestoesBanca,
        bancaDominante: data.bancaDominante ?? prev?.bancaDominante,
        bancaStats: data.bancaStats ?? prev?.bancaStats,
        dificuldade: data.dificuldade ?? prev?.dificuldade,
        lastImportedAt: now(),
      },
      updatedAt: now(),
    };
    writeDatabase(db);
  });
}

export async function updateTopicNotes(
  topicId: number,
  userId: number,
  mantras: string[],
): Promise<void> {
  const db = readDatabase();
  const index = db.topics.findIndex(
    (t) => t.id === topicId && t.userId === userId,
  );
  if (index >= 0) {
    db.topics[index] = {
      ...db.topics[index],
      topicNotes: mantras,
      updatedAt: now(),
    };
    writeDatabase(db);
  }
}

export async function reorderDisciplines(
  userId: number,
  orderedDisciplineIds: number[],
): Promise<void> {
  const db = readDatabase();
  const userDisciplineIds = new Set(
    db.disciplines.filter((d) => d.userId === userId).map((d) => d.id),
  );
  const validOrdered = orderedDisciplineIds.filter((id) =>
    userDisciplineIds.has(id),
  );

  validOrdered.forEach((disciplineId, idx) => {
    const discipline = db.disciplines.find(
      (d) => d.id === disciplineId && d.userId === userId,
    );
    if (discipline) {
      discipline.order = idx + 1;
      discipline.updatedAt = now();
    }
  });

  writeDatabase(db);
}

export async function addTopicStudyTime(
  topicId: number,
  userId: number,
  seconds: number,
): Promise<void> {
  const db = readDatabase();
  const index = db.topics.findIndex(
    (t) => t.id === topicId && t.userId === userId,
  );
  if (index >= 0) {
    db.topics[index] = {
      ...db.topics[index],
      studyTimeSeconds: (db.topics[index].studyTimeSeconds || 0) + seconds,
      updatedAt: now(),
    };
    writeDatabase(db);
  }
}

export async function resetAllTopicStats(userId: number): Promise<void> {
  const db = readDatabase();
  db.topics = db.topics.map((t) => {
    if (t.userId !== userId) return t;
    return {
      ...t,
      performance: {
        questionsResolved: 0,
        accuracy: 0,
        correctCount: 0,
        errorCount: 0,
        errorByAttention: 0,
        errorByForgetting: 0,
        errorByTheory: 0,
        errorByTrap: 0,
        fastErrors: 0,
        slowErrors: 0,
        history: [],
      },
      studyTimeSeconds: 0,
      updatedAt: now(),
    };
  });
  writeDatabase(db);
}

export async function reorderTopics(
  userId: number,
  disciplineId: number,
  orderedTopicIds: number[],
): Promise<void> {
  const db = readDatabase();
  const userTopicIds = new Set(
    db.topics
      .filter((t) => t.userId === userId && t.disciplineId === disciplineId)
      .map((t) => t.id),
  );
  const validOrdered = orderedTopicIds.filter((id) => userTopicIds.has(id));

  validOrdered.forEach((topicId, idx) => {
    const topic = db.topics.find(
      (t) =>
        t.id === topicId &&
        t.userId === userId &&
        t.disciplineId === disciplineId,
    );
    if (topic) {
      topic.order = idx + 1;
      topic.updatedAt = now();
    }
  });

  writeDatabase(db);
}

export async function getWeeklyStats(userId: number): Promise<{
  thisWeek: {
    topics: number;
    questions: number;
    correct: number;
    studySeconds: number;
  };
  lastWeek: {
    topics: number;
    questions: number;
    correct: number;
    studySeconds: number;
  };
  byDiscipline: Array<{
    name: string;
    color: string;
    studySeconds: number;
    accuracy: number;
    questionsResolved: number;
  }>;
}> {
  const db = readDatabase();
  const topics = db.topics.filter((t) => t.userId === userId);
  const disciplines = db.disciplines.filter((d) => d.userId === userId);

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
      (s, t) => s + (t.performance?.questionsResolved || 0),
      0,
    ),
    correct: ts.reduce((s, t) => s + (t.performance?.correctCount || 0), 0),
    studySeconds: ts.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0),
  });

  const byDiscipline = disciplines
    .map((d) => {
      const discTopics = topics.filter((t) => t.disciplineId === d.id);
      const totalQ = discTopics.reduce(
        (s, t) => s + (t.performance?.questionsResolved || 0),
        0,
      );
      const totalC = discTopics.reduce(
        (s, t) => s + (t.performance?.correctCount || 0),
        0,
      );
      const secs = discTopics.reduce(
        (s, t) => s + (t.studyTimeSeconds || 0),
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

export async function getPeriodComparison(
  userId: number,
  days: number = 7,
): Promise<{
  current: {
    topics: number;
    questions: number;
    correct: number;
    studySeconds: number;
    accuracy: number;
  };
  previous: {
    topics: number;
    questions: number;
    correct: number;
    studySeconds: number;
    accuracy: number;
  };
  disciplineDeltas: Array<{
    name: string;
    color: string;
    accuracyDelta: number;
    timeDelta: number;
    currentAccuracy: number;
    prevAccuracy: number;
  }>;
}> {
  const db = readDatabase();
  const topics = db.topics.filter((t) => t.userId === userId);
  const disciplines = db.disciplines.filter((d) => d.userId === userId);

  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const curStart = new Date(today);
  curStart.setDate(today.getDate() - (days - 1));
  curStart.setHours(0, 0, 0, 0);
  const prevEnd = new Date(curStart);
  prevEnd.setMilliseconds(-1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevEnd.getDate() - (days - 1));
  prevStart.setHours(0, 0, 0, 0);

  function inRange(dateStr: string, from: Date, to: Date) {
    const d = new Date(dateStr);
    return d >= from && d <= to;
  }
  function sumTopics(ts: typeof topics) {
    const q = ts.reduce(
      (s, t) => s + (t.performance?.questionsResolved || 0),
      0,
    );
    const c = ts.reduce((s, t) => s + (t.performance?.correctCount || 0), 0);
    return {
      topics: ts.length,
      questions: q,
      correct: c,
      studySeconds: ts.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0),
      accuracy: q > 0 ? Math.round((c / q) * 100) : 0,
    };
  }

  const curTopics = topics.filter((t) =>
    inRange(t.createdAt || t.studyDate, curStart, today),
  );
  const prevTopics = topics.filter((t) =>
    inRange(t.createdAt || t.studyDate, prevStart, prevEnd),
  );

  const disciplineDeltas = disciplines
    .map((d) => {
      const cur = curTopics.filter((t) => t.disciplineId === d.id);
      const prev = prevTopics.filter((t) => t.disciplineId === d.id);
      const curQ = cur.reduce(
        (s, t) => s + (t.performance?.questionsResolved || 0),
        0,
      );
      const curC = cur.reduce(
        (s, t) => s + (t.performance?.correctCount || 0),
        0,
      );
      const prevQ = prev.reduce(
        (s, t) => s + (t.performance?.questionsResolved || 0),
        0,
      );
      const prevC = prev.reduce(
        (s, t) => s + (t.performance?.correctCount || 0),
        0,
      );
      const curAcc = curQ > 0 ? Math.round((curC / curQ) * 100) : 0;
      const prevAcc = prevQ > 0 ? Math.round((prevC / prevQ) * 100) : 0;
      const curSecs = cur.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0);
      const prevSecs = prev.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0);
      return {
        name: d.name,
        color: d.color,
        accuracyDelta: curAcc - prevAcc,
        timeDelta: curSecs - prevSecs,
        currentAccuracy: curAcc,
        prevAccuracy: prevAcc,
      };
    })
    .filter(
      (d) =>
        d.currentAccuracy > 0 ||
        d.prevAccuracy > 0 ||
        Math.abs(d.timeDelta) > 60,
    );

  return {
    current: sumTopics(curTopics),
    previous: sumTopics(prevTopics),
    disciplineDeltas,
  };
}

export async function getNeglectedDisciplines(
  userId: number,
  thresholdDays: number = 7,
): Promise<
  Array<{
    name: string;
    daysSinceStudy: number;
    lastStudyDate: string | null;
  }>
> {
  const db = readDatabase();
  const disciplines = db.disciplines.filter((d) => d.userId === userId);
  const topics = db.topics.filter((t) => t.userId === userId);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return disciplines
    .map((d) => {
      const discTopics = topics.filter((t) => t.disciplineId === d.id);
      if (discTopics.length === 0) return null;
      const dates = discTopics
        .map((t) => t.createdAt || t.studyDate)
        .filter(Boolean)
        .sort()
        .reverse();
      const lastDate = dates[0] ? new Date(dates[0]) : null;
      const daysSince = lastDate
        ? Math.floor((today.getTime() - lastDate.getTime()) / 86400000)
        : 999;
      return {
        name: d.name,
        daysSinceStudy: daysSince,
        lastStudyDate: dates[0] || null,
      };
    })
    .filter(
      (d): d is NonNullable<typeof d> =>
        d !== null && d.daysSinceStudy >= thresholdDays,
    )
    .sort((a, b) => b.daysSinceStudy - a.daysSinceStudy);
}

export async function getStudyHeatmap(
  userId: number,
  months: number,
): Promise<
  {
    date: string;
    count: number;
    minutes: number;
  }[]
> {
  const db = readDatabase();
  const topics = db.topics.filter((t) => t.userId === userId);

  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - months);
  cutoff.setHours(0, 0, 0, 0);
  const cutoffStr = localDayISO(cutoff);

  // Aggregate topics by studyDate (count topics + sum studyTimeSeconds)
  const map: Record<string, { count: number; seconds: number }> = {};

  for (const t of topics) {
    const d = t.studyDate || localDayFrom(t.createdAt);
    if (!d || d < cutoffStr) continue;
    if (!map[d]) map[d] = { count: 0, seconds: 0 };
    map[d].count++;
    map[d].seconds += t.studyTimeSeconds || 0;
  }

  return Object.entries(map)
    .map(([date, { count, seconds }]) => ({
      date,
      count,
      minutes: Math.round(seconds / 60),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function getFlashcardsByUser(
  userId: number,
): Promise<Flashcard[]> {
  const db = readDatabase();
  return db.flashcards.filter((f) => f.userId === userId);
}

export async function createFlashcard(data: {
  userId: number;
  disciplineId: number;
  topicId?: number;
  noteId?: number;
  front: string;
  back: string;
  /** v6.9.7: deck do cartão e origem (lei seca exige `sourceErrorId`/`noteId`). */
  deck?: string;
  sourceErrorId?: number;
  sourceNoteKey?: string;
}): Promise<Flashcard> {
  const db = readDatabase();
  db.counters.flashcards++;
  const today = localDayISO();
  const card: Flashcard = {
    id: db.counters.flashcards,
    userId: data.userId,
    disciplineId: data.disciplineId,
    topicId: data.topicId,
    noteId: data.noteId,
    front: data.front,
    back: data.back,
    interval: 1,
    easeFactor: 2.5,
    repetitions: 0,
    nextReviewDate: today,
    deck: data.deck,
    sourceErrorId: data.sourceErrorId,
    sourceNoteKey: data.sourceNoteKey,
    createdAt: now(),
    updatedAt: now(),
  };
  db.flashcards.push(card);
  writeDatabase(db);
  return card;
}

export async function updateFlashcard(
  id: number,
  userId: number,
  data: Partial<Pick<Flashcard, "front" | "back">>,
): Promise<void> {
  const db = readDatabase();
  const idx = db.flashcards.findIndex(
    (f) => f.id === id && f.userId === userId,
  );
  if (idx >= 0) {
    db.flashcards[idx] = { ...db.flashcards[idx], ...data, updatedAt: now() };
    writeDatabase(db);
  }
}

export async function deleteFlashcard(
  id: number,
  userId: number,
): Promise<void> {
  const db = readDatabase();
  db.flashcards = db.flashcards.filter(
    (f) => f.id !== id || f.userId !== userId,
  );
  writeDatabase(db);
}

// SM-2 algorithm: quality 0-5 (0-2 = fail, 3-5 = pass)
export async function reviewFlashcard(
  id: number,
  userId: number,
  quality: number,
): Promise<Flashcard> {
  const db = readDatabase();
  const idx = db.flashcards.findIndex(
    (f) => f.id === id && f.userId === userId,
  );
  if (idx < 0) throw new Error("Flashcard not found");

  const card = { ...db.flashcards[idx] };

  // v6.9.11-b: rechecagem da hipercorreção. A correção de erro confiante cai de
  // ~86% para ~56% em uma semana; se falhar no D+7, o cartão volta ao início.
  const todayIso = localDayISO();
  const recheckFailed =
    Boolean(card.hypercorrection) &&
    Boolean(card.hypercorrectionRecheckAt) &&
    todayIso >= String(card.hypercorrectionRecheckAt) &&
    quality < 3;

  if (quality >= 3) {
    if (card.repetitions === 0) card.interval = 1;
    else if (card.repetitions === 1) card.interval = 6;
    else card.interval = Math.round(card.interval * card.easeFactor);
    card.repetitions++;
  } else {
    card.repetitions = 0;
    card.interval = 1;
  }

  if (recheckFailed) {
    // Erro na rechecagem: antes de "corrigido", de novo ativo.
    card.repetitions = 0;
    card.interval = 1;
    card.hypercorrectionRecheckAt = addLocalDays(todayIso, 7);
  }

  card.easeFactor = Math.max(
    1.3,
    card.easeFactor + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02),
  );

  const next = new Date();
  next.setDate(next.getDate() + card.interval);
  card.nextReviewDate = localDayISO(next);
  card.updatedAt = now();
  card.lastReviewedAt = card.updatedAt;
  card.lastReviewQuality = quality;

  db.flashcards[idx] = card;
  writeDatabase(db);
  return card;
}

export async function getTodayStudyMinutes(userId: number): Promise<number> {
  const user = readDatabase().users.find((item) => item.id === userId);
  return studyMinutesOn(user?.settings?.studySessionLog);
}

/**
 * Analisa o padrão da alternativa errada para classificar o viés cognitivo
 */
function detectDistractorPattern(
  userAnswer: string | undefined,
  alternatives: { letter: string; text: string }[],
):
  | "absolutist"
  | "partial"
  | "similar"
  | "negative"
  | "timing"
  | "calculation"
  | undefined {
  if (!userAnswer || !alternatives || alternatives.length === 0)
    return undefined;
  const selectedAlt = alternatives.find((a) => a.letter === userAnswer);
  if (!selectedAlt) return undefined;
  const text = selectedAlt.text.toLowerCase();
  if (/\b(sempre|nunca|apenas|somente|exclusive|qualquer)\b/.test(text))
    return "absolutist";
  if (/\b(parcial|parte|algum|incompleto)\b/.test(text)) return "partial";
  if (/\b(invers|invert|contrário|opost)\b/.test(text)) return "negative";
  if (/\b(mais|menos|igual|equivalente)\b/.test(text)) return "calculation";
  if (/\b(antes|depois|primeiro|último)\b/.test(text)) return "timing";
  if (text.length > 30) return "similar";
  return "similar";
}

function parseAlternativesFromStatement(statement: string): {
  statement: string;
  alternatives: Array<{ letter: string; text: string }>;
} {
  const lines = statement
    .replace(/\u00a0/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim());
  const parsed: Array<{ letter: string; text: string }> = [];
  let firstMarker = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!/^[A-E]$/.test(lines[i])) continue;
    let next = i + 1;
    while (next < lines.length && lines[next].trim() === "") next++;
    const text = lines[next] || "";
    if (!text || /^[A-E]$/.test(text)) continue;
    if (firstMarker < 0) firstMarker = i;
    parsed.push({ letter: lines[i], text: text.slice(0, 2000) });
    i = next;
  }
  if (parsed.length < 2 || parsed.length > 6) {
    return { statement, alternatives: [] };
  }
  const before =
    firstMarker > 0 ? lines.slice(0, firstMarker).join("\n").trim() : statement;
  return { statement: before, alternatives: parsed };
}

function sanitizeQuestionErrorData<T extends Record<string, any>>(data: T): T {
  const cleanedStatement = String(data.statement || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const providedAlternatives = Array.isArray(data.alternatives)
    ? data.alternatives
    : [];
  let alternatives =
    providedAlternatives.length > 5
      ? []
      : providedAlternatives
          .filter((a: any) => a && /^[A-E]$/.test(String(a.letter || "")))
          .map((a: any) => ({
            letter: String(a.letter),
            text: String(a.text || "")
              .replace(/\u00a0/g, " ")
              .trim(),
          }))
          .filter((a: any) => a.text.length > 0);

  let statement = cleanedStatement;
  if (alternatives.length === 0) {
    const parsed = parseAlternativesFromStatement(cleanedStatement);
    statement = parsed.statement;
    alternatives = parsed.alternatives;
  }

  if (alternatives.length > 6) alternatives = [];
  const uniqueTexts = new Set(
    alternatives.map((a: any) => a.text.toLowerCase()),
  );
  if (alternatives.length > 2 && uniqueTexts.size <= 1) alternatives = [];

  const letters = new Set(alternatives.map((a: any) => a.letter));
  const cleanAnswer = (value: any) => {
    const letter = String(value || "")
      .trim()
      .toUpperCase();
    return letter && (letters.size === 0 || letters.has(letter)) ? letter : "";
  };

  // v6.9.5: nada de placeholder enganoso. Quando o que veio é só o cabeçalho
  // (#id/banca), guardamos o texto real e marcamos `statementPending` — a UI
  // avisa "enunciado pendente" em vez de fingir que capturou a questão.
  const headerOnly = /^#?\d{5,}\s/.test(statement) && statement.length < 220;
  const statementPending =
    headerOnly ||
    (data as { statementPending?: boolean }).statementPending === true;

  // Gabarito certo/errado da base vem "Certo"/"Errado": vira letra C/E,
  // senão o cleanAnswer o descartava e o caderno perdia o gabarito.
  const asLetter = (value: any) => {
    const token = String(value || "")
      .trim()
      .toLowerCase();
    if (token === "certo") return "C";
    if (token === "errado") return "E";
    return value;
  };

  return {
    ...data,
    statement,
    statementPending,
    alternatives,
    userAnswer: cleanAnswer(asLetter(data.userAnswer)),
    correctAnswer: cleanAnswer(asLetter(data.correctAnswer)),
    // Assinatura normalizada (inteira+prefixo) para dedup entre fontes;
    // legado com hash incompatível (hashTexto da coleta) é recalculado
    // do enunciado em vez de fingir que casa com outra fonte.
    statementSignature: statementPending
      ? (data as { statementSignature?: string }).statementSignature
      : (statementSignatureOf(statement) ??
        (data as { statementSignature?: string }).statementSignature),
    // Caderno vivo: legado sem estado lê como pendente com re-teste vencido.
    ...normalizeQuestionErrorReview(data as any),
  } as T;
}

export async function saveQuestionError(
  data: Omit<QuestionError, "id" | "createdAt">,
): Promise<QuestionError> {
  // IDEA 1: Detectar automaticamente o padrão do distrator
  const sanitized = sanitizeQuestionErrorData(data);
  const distractorPattern = detectDistractorPattern(
    sanitized.userAnswer,
    sanitized.alternatives,
  );
  return await runInTransaction((db) => {
    // Mesma questão (mesmo questionId OU mesma assinatura de enunciado
    // vinda de outra fonte — base × Browser): atualiza o snapshot
    // existente em vez de duplicar o caderno. Preserva id, createdAt e
    // análises de IA; o erro volta a pendente com re-teste.
    const existing = findDuplicateQuestionError(
      (db.questionErrors || []).filter(
        (error) => error.userId === sanitized.userId,
      ),
      sanitized,
    );
    if (existing) {
      if (sanitized.attemptIds?.some((id) => existing.attemptIds?.includes(id)))
        return existing;
      const updatedAt = now();
      Object.assign(existing, {
        ...sanitized,
        ...(sanitized.attemptIds
          ? {
              attemptIds: [
                ...(existing.attemptIds ?? []),
                ...sanitized.attemptIds,
              ],
            }
          : {}),
        id: existing.id,
        createdAt: existing.createdAt,
        // Mapeamento conhecido vence o "sem tópico" (0) e vice-versa:
        // erro da base sem tópico que depois casa com o edital adota o
        // mapeamento; o já mapeado não volta a 0 por uma recaptura.
        topicId: sanitized.topicId || existing.topicId || 0,
        disciplineId: sanitized.disciplineId || existing.disciplineId || 0,
        questionId: sanitized.questionId || existing.questionId,
        source: sanitized.source || existing.source,
        bankRef: sanitized.bankRef || existing.bankRef,
        supportText: sanitized.supportText || existing.supportText,
        imageName: sanitized.imageName || existing.imageName,
        bankDisciplina: sanitized.bankDisciplina || existing.bankDisciplina,
        bankAssunto: sanitized.bankAssunto || existing.bankAssunto,
        resolution: sanitized.resolution || existing.resolution,
        distractorRationale:
          sanitized.distractorRationale || existing.distractorRationale,
        aiAnalysis: existing.aiAnalysis,
        aiAnalyzedAt: existing.aiAnalyzedAt,
        aiRevisionTip: existing.aiRevisionTip,
        aiRevisionTipAt: existing.aiRevisionTipAt,
        aiSimilarQuestions: existing.aiSimilarQuestions,
        aiSimilarQuestionsAt: existing.aiSimilarQuestionsAt,
        aiFlashcardGenerated: existing.aiFlashcardGenerated,
        distractorPattern: distractorPattern ?? existing.distractorPattern,
        independentError:
          existing.independentError ||
          !sanitized.attemptIds?.length ||
          !existing.attemptIds?.length,
        lastWrongAt: updatedAt,
        ...initialQuestionErrorReview(updatedAt),
        retestCount: (existing.retestCount ?? 0) + 1,
        lastRetestAt: updatedAt,
        lastRetestResult: "errei" as const,
      });
      writeDatabase(db);
      return existing;
    }
    db.counters.questionErrors =
      counterFloor(db.questionErrors, db.counters.questionErrors) + 1;
    const createdAt = now();
    const record: QuestionError = {
      ...sanitized,
      distractorPattern,
      ...initialQuestionErrorReview(createdAt),
      id: db.counters.questionErrors,
      createdAt,
    };
    db.questionErrors.push(record);
    const context = eventContext(db, record.topicId, record.disciplineId);
    pushStudyEvent(
      db.users.find((user) => user.id === record.userId),
      {
        id: `err-${record.id}`,
        type: "error",
        occurredAt: record.createdAt,
        title: `Erro registrado: ${context.topicName || record.bankAssunto || record.bankDisciplina || "questão"}`,
        detail: [record.banca, record.errorOrigin || "não classificado"]
          .filter(Boolean)
          .join(" · "),
        topicId: record.topicId,
        disciplineId: context.disciplineId,
        topicName: context.topicName,
        disciplineName: context.disciplineName,
        correct: false,
        source: record.source || "browser",
      },
    );
    writeDatabase(db);
    return record;
  });
}

// ---------------------------------------------------------------------------
// Estado do usuário na base própria: favoritos, revisão SM-2 por questão,
// cadernos próprios e histórico por questão. Coleções novas do Database
// (questionBookmarks/questionReviewState/questionSets) — viajam em
// backup/merge/export como qualquer coleção. Chave natural de
// favorito/revisão é o qid namespaced (`base:<id>`).
// ---------------------------------------------------------------------------

export interface ToggleQuestionBookmarkInput {
  questionId: string;
  snippet?: string;
  banca?: string;
  ano?: number;
  disciplina?: string;
  assunto?: string;
  bankRef?: QuestionBookmark["bankRef"];
}

export async function toggleQuestionBookmark(
  userId: number,
  input: ToggleQuestionBookmarkInput,
): Promise<{ bookmarked: boolean; bookmark: QuestionBookmark | null }> {
  const db = readDatabase();
  if (!Array.isArray(db.questionBookmarks)) db.questionBookmarks = [];
  const questionId = String(input.questionId || "").trim();
  if (!questionId) throw new Error("questionId é obrigatório.");
  const index = db.questionBookmarks.findIndex(
    (bookmark) =>
      bookmark.userId === userId &&
      (bookmark.id === questionId || bookmark.questionId === questionId),
  );
  if (index >= 0) {
    db.questionBookmarks.splice(index, 1);
    writeDatabase(db);
    return { bookmarked: false, bookmark: null };
  }
  const bookmark: QuestionBookmark = {
    id: questionId,
    userId,
    questionId,
    snippet: input.snippet?.slice(0, 600),
    banca: input.banca,
    ano: input.ano,
    disciplina: input.disciplina,
    assunto: input.assunto,
    bankRef: input.bankRef,
    createdAt: now(),
  };
  db.questionBookmarks.push(bookmark);
  writeDatabase(db);
  return { bookmarked: true, bookmark };
}

export async function listQuestionBookmarks(
  userId: number,
): Promise<QuestionBookmark[]> {
  const db = readDatabase();
  return (db.questionBookmarks || [])
    .filter((bookmark) => bookmark.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export interface UpsertQuestionReviewInput {
  questionId: string;
  attemptId?: string;
  /** Resultado da revisão: calcula o próximo estado SM-2. */
  correct?: boolean;
  quality?: number;
  /** Estado explícito (import/ajuste): usado quando não há resultado. */
  easeFactor?: number;
  intervalDays?: number;
  repetitions?: number;
  dueAt?: string;
  lastResult?: "correct" | "wrong" | null;
  bankRef?: QuestionReviewState["bankRef"];
}

export async function upsertQuestionReview(
  userId: number,
  input: UpsertQuestionReviewInput,
): Promise<QuestionReviewState> {
  const db = readDatabase();
  if (!Array.isArray(db.questionReviewState)) db.questionReviewState = [];
  const questionId = String(input.questionId || "").trim();
  if (!questionId) throw new Error("questionId é obrigatório.");
  const existing = db.questionReviewState.find(
    (state) =>
      state.userId === userId &&
      (state.id === questionId || state.questionId === questionId),
  );
  if (input.attemptId && existing?.appliedAttemptIds?.includes(input.attemptId))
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
    userId,
    questionId,
    ...fields,
    bankRef: input.bankRef ?? existing?.bankRef,
    appliedAttemptIds: input.attemptId
      ? [...(existing?.appliedAttemptIds ?? []), input.attemptId].slice(-50)
      : existing?.appliedAttemptIds,
  };
  if (existing) Object.assign(existing, record);
  else db.questionReviewState.push(record);
  writeDatabase(db);
  return record;
}

export async function listQuestionReviewDue(
  userId: number,
  opts?: { nowIso?: string; limit?: number },
): Promise<QuestionReviewState[]> {
  const db = readDatabase();
  const at = opts?.nowIso || now();
  return (db.questionReviewState || [])
    .filter(
      (state) => state.userId === userId && isQuestionReviewDue(state, at),
    )
    .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)))
    .slice(0, Math.min(Math.max(opts?.limit ?? 100, 1), 1000));
}

/**
 * Assinaturas de enunciado já respondidas (qualquer fonte: base,
 * Browser, manual) + as do caderno de erros. É o conjunto que o
 * "só inéditas" da base usa para excluir também o que foi respondido
 * via Browser quando a assinatura casa. Deriva do snippet/statement
 * quando o registro legado não gravou a assinatura.
 */
export async function listAnsweredSignatures(
  userId: number,
): Promise<{ signatures: string[] }> {
  const db = readDatabase();
  const signatures = new Set<string>();
  for (const attempt of db.questionAttempts || []) {
    if (!ownsAttempt(db, attempt, userId)) continue;
    if (!attempt.answered) continue;
    for (const signature of recordStatementSignatures(attempt)) {
      signatures.add(signature);
    }
  }
  for (const error of db.questionErrors || []) {
    if (error.userId !== userId) continue;
    for (const signature of recordStatementSignatures(error)) {
      signatures.add(signature);
    }
  }
  return { signatures: [...signatures] };
}

export async function questionHistory(userId: number, questionId: string) {
  const db = readDatabase();
  const qid = String(questionId || "").trim();
  const attempts = (db.questionAttempts || [])
    .filter(
      (attempt) =>
        ownsAttempt(db, attempt, userId) &&
        (attempt.questionId === qid || attempt.questionSignature === qid),
    )
    .sort((a, b) =>
      String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
    );
  const error =
    (db.questionErrors || []).find(
      (item) => item.userId === userId && item.questionId === qid,
    ) ?? null;
  const bookmark =
    (db.questionBookmarks || []).find(
      (item) =>
        item.userId === userId && (item.id === qid || item.questionId === qid),
    ) ?? null;
  const review =
    (db.questionReviewState || []).find(
      (item) =>
        item.userId === userId && (item.id === qid || item.questionId === qid),
    ) ?? null;
  const answered = attempts.filter((attempt) => attempt.answered);
  const correct = answered.filter((attempt) => attempt.correct).length;
  return {
    questionId: qid,
    attempts,
    error,
    bookmark,
    review,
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

export interface SaveQuestionSetInput {
  id?: number;
  name: string;
  questionIds: string[];
  filterJson?: string;
}

export async function saveQuestionSet(
  userId: number,
  input: SaveQuestionSetInput,
): Promise<QuestionSet> {
  const db = readDatabase();
  if (!Array.isArray(db.questionSets)) db.questionSets = [];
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
    const existing = db.questionSets.find(
      (set) => set.id === input.id && set.userId === userId,
    );
    if (existing) {
      existing.name = name;
      existing.questionIds = questionIds;
      existing.filterJson = input.filterJson;
      existing.updatedAt = at;
      writeDatabase(db);
      return existing;
    }
  }
  db.counters.questionSets = counterFloor(
    db.questionSets,
    db.counters.questionSets,
  );
  db.counters.questionSets++;
  const record: QuestionSet = {
    id: db.counters.questionSets,
    userId,
    name,
    questionIds,
    filterJson: input.filterJson,
    createdAt: at,
    updatedAt: at,
  };
  db.questionSets.push(record);
  writeDatabase(db);
  return record;
}

export async function listQuestionSets(userId: number): Promise<QuestionSet[]> {
  const db = readDatabase();
  return (db.questionSets || [])
    .filter((set) => set.userId === userId)
    .sort((a, b) =>
      String(b.updatedAt || b.createdAt).localeCompare(
        String(a.updatedAt || a.createdAt),
      ),
    );
}

export async function deleteQuestionSet(
  userId: number,
  id: number,
): Promise<{ success: boolean }> {
  const db = readDatabase();
  if (!Array.isArray(db.questionSets)) db.questionSets = [];
  const before = db.questionSets.length;
  db.questionSets = db.questionSets.filter(
    (set) => !(set.id === id && set.userId === userId),
  );
  if (db.questionSets.length !== before) writeDatabase(db);
  return { success: db.questionSets.length !== before };
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  nextOffset: number;
  bankIds?: string[];
  summary?: ReturnType<typeof notebookPage>["summary"];
}

export async function getQuestionErrorsByUser(
  userId: number,
  opts?: QuestionErrorListFilters,
): Promise<PaginatedResult<QuestionError>> {
  const db = readDatabase();
  const catalogue =
    opts?.includeSummary || opts?.disciplineKey || opts?.topicKey;
  const page = notebookPage(
    db.questionErrors.filter((e) => e.userId === userId),
    opts,
    catalogue ? db.disciplines.filter((d) => d.userId === userId) : [],
    catalogue ? db.topics.filter((t) => t.userId === userId) : [],
  );
  // Os agregadores internos só leem os dados. Sanear textos é necessário na página visível.
  return opts?.allForAnalysis
    ? page
    : { ...page, items: page.items.map(sanitizeQuestionErrorData) };
}

/**
 * IDEA 1: Mapeamento Psicológico de Distratores
 * Analisa o padrão das alternativas erradas para identificar viés cognitivo
 */
export async function getDistractorPatternAnalysis(
  userId: number,
): Promise<{ pattern: string; count: number; percentage: number }[]> {
  const db = readDatabase();
  const errors = db.questionErrors.filter(
    (e) => e.userId === userId && e.distractorPattern,
  );
  const patternCounts: Record<string, number> = {};
  for (const err of errors) {
    const p = err.distractorPattern || "unknown";
    patternCounts[p] = (patternCounts[p] || 0) + 1;
  }
  const total = errors.length || 1;
  return Object.entries(patternCounts)
    .map(([pattern, count]) => ({
      pattern,
      count,
      percentage: Math.round((count / total) * 100),
    }))
    .sort((a, b) => b.count - a.count);
}

export async function integrateMinedQuestions(
  userId: number,
  contestId: string,
  questions: any[],
): Promise<void> {
  return await runInTransaction((db) => {
    for (const q of questions) {
      const subjectName = q.subject || "Geral";
      const normSubject = normalizeString(subjectName);
      let disc = db.disciplines.find(
        (d) => d.userId === userId && normalizeString(d.name) === normSubject,
      );
      if (!disc) {
        db.counters.disciplines++;
        const userDisciplines = db.disciplines.filter(
          (d) => d.userId === userId,
        );
        const nextOrder = userDisciplines.length
          ? Math.max(...userDisciplines.map((d) => d.order || 0)) + 1
          : 1;

        disc = {
          id: db.counters.disciplines,
          userId,
          name: subjectName,
          color: "var(--primary)",
          weight: 1,
          order: nextOrder,
          studyTimeSeconds: 0,
          createdAt: now(),
          updatedAt: now(),
        };
        db.disciplines.push(disc);
      }

      const topicName = q.topic || "Geral";
      let top = db.topics.find(
        (t) =>
          t.userId === userId &&
          t.disciplineId === disc!.id &&
          t.name.toLowerCase() === topicName.toLowerCase(),
      );
      if (!top) {
        db.counters.topics++;
        top = {
          id: db.counters.topics,
          userId,
          disciplineId: disc!.id,
          name: topicName,
          order: db.counters.topics,
          studyDate: now(),
          notes: `Minerado: ${contestId}`,
          studyTimeSeconds: 0,
          createdAt: now(),
          updatedAt: now(),
        };
        db.topics.push(top);
      }

      db.counters.questionErrors++;
      const alternatives = Array.isArray(q.alternatives)
        ? q.alternatives.map((alt: any) => ({
            letter: alt.letter,
            text: String(alt.text),
          }))
        : Object.entries(q.alternatives || {}).map(([letter, text]) => ({
            letter,
            text: String(text),
          }));

      const record: QuestionError = {
        userId,
        topicId: top.id,
        disciplineId: disc.id,
        banca: "IA",
        contest: contestId,
        statement: q.statement,
        supportText: q.supportText,
        alternatives,
        correctAnswer: q.correctAnswer,
        source: "mined",
        ...initialQuestionErrorReview(now()),
        id: db.counters.questionErrors,
        createdAt: now(),
      };
      db.questionErrors.push(record);
    }
    writeDatabase(db);
  });
}

export async function saveQuestionErrorAnalysis(
  id: number,
  userId: number,
  aiAnalysis: string,
): Promise<QuestionError | null> {
  const db = readDatabase();
  const idx = db.questionErrors.findIndex(
    (e) => e.id === id && e.userId === userId,
  );
  if (idx === -1) return null;
  db.questionErrors[idx].aiAnalysis = aiAnalysis;
  db.questionErrors[idx].aiAnalyzedAt = now();
  writeDatabase(db);
  return db.questionErrors[idx];
}

export async function saveQuestionErrorRevisionTip(
  id: number,
  userId: number,
  tip: string,
): Promise<QuestionError | null> {
  const db = readDatabase();
  const idx = db.questionErrors.findIndex(
    (e) => e.id === id && e.userId === userId,
  );
  if (idx === -1) return null;
  db.questionErrors[idx].aiRevisionTip = tip;
  db.questionErrors[idx].aiRevisionTipAt = now();
  writeDatabase(db);
  return db.questionErrors[idx];
}

export async function saveQuestionErrorSimilarQuestions(
  id: number,
  userId: number,
  similar: string,
): Promise<QuestionError | null> {
  const db = readDatabase();
  const idx = db.questionErrors.findIndex(
    (e) => e.id === id && e.userId === userId,
  );
  if (idx === -1) return null;
  db.questionErrors[idx].aiSimilarQuestions = similar;
  db.questionErrors[idx].aiSimilarQuestionsAt = now();
  writeDatabase(db);
  return db.questionErrors[idx];
}

export async function markQuestionErrorFlashcardGenerated(
  id: number,
  userId: number,
): Promise<QuestionError | null> {
  const db = readDatabase();
  const idx = db.questionErrors.findIndex(
    (e) => e.id === id && e.userId === userId,
  );
  if (idx === -1) return null;
  db.questionErrors[idx].aiFlashcardGenerated = true;
  writeDatabase(db);
  return db.questionErrors[idx];
}

export async function deleteQuestionError(
  id: number,
  userId: number,
): Promise<void> {
  const db = readDatabase();
  db.questionErrors = db.questionErrors.filter(
    (e) => !(e.id === id && e.userId === userId),
  );
  writeDatabase(db);
}

export async function saveEssay(
  data: Omit<Essay, "id" | "createdAt" | "updatedAt">,
): Promise<Essay> {
  const db = readDatabase();
  db.counters.essays++;
  const originalImage = persistBase64Media(data.originalImage, "essay");
  const record: Essay = {
    ...data,
    originalImage,
    submittedAt:
      data.status !== "draft" && data.transcription?.trim() ? now() : undefined,
    id: db.counters.essays,
    createdAt: now(),
    updatedAt: now(),
  };
  db.essays.push(record);
  writeDatabase(db);
  return record;
}

export async function getEssaysByUser(
  userId: number,
  disciplineId?: number,
): Promise<Essay[]> {
  const db = readDatabase();
  let items = db.essays.filter((e) => e.userId === userId);
  if (disciplineId)
    items = items.filter((e) => e.disciplineId === disciplineId);
  return items.sort((a, b) =>
    (b.createdAt || "").localeCompare(a.createdAt || ""),
  );
}

export async function getSubjectiveAnswersByUser(
  userId: number,
): Promise<any[]> {
  const db = readDatabase();
  return (db.subjectiveAnswers ?? [])
    .filter((answer: any) => answer.userId === userId)
    .sort((a: any, b: any) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
    );
}

export async function getEssayById(
  id: number,
  userId: number,
): Promise<Essay | null> {
  const db = readDatabase();
  return db.essays.find((e) => e.id === id && e.userId === userId) || null;
}

export async function updateEssay(
  id: number,
  userId: number,
  data: Partial<Omit<Essay, "id" | "userId" | "createdAt">>,
): Promise<Essay | null> {
  const db = readDatabase();
  const idx = db.essays.findIndex((e) => e.id === id && e.userId === userId);
  if (idx === -1) return null;
  const updateData = { ...data };
  if (updateData.originalImage) {
    updateData.originalImage = persistBase64Media(
      updateData.originalImage,
      "essay",
    );
  }
  const current = db.essays[idx];
  const next = { ...current, ...updateData, updatedAt: now() };
  if (
    current.status === "draft" &&
    next.status !== "draft" &&
    next.transcription?.trim()
  )
    next.submittedAt = next.updatedAt;
  db.essays[idx] = next;
  writeDatabase(db);
  return db.essays[idx];
}

export async function deleteEssay(id: number, userId: number): Promise<void> {
  const db = readDatabase();
  db.essays = db.essays.filter((e) => !(e.id === id && e.userId === userId));
  writeDatabase(db);
}

export async function saveRevisionRecallRating(
  id: number,
  userId: number,
  rating: 1 | 2 | 3 | 4 | 5,
  freeRecallText?: string,
): Promise<void> {
  const db = readDatabase();
  const idx = db.revisions.findIndex((r) => r.id === id && r.userId === userId);
  if (idx >= 0) {
    db.revisions[idx].recallRating = rating;
    if (freeRecallText !== undefined)
      db.revisions[idx].freeRecallText = freeRecallText;
    db.revisions[idx].updatedAt = now();
    writeDatabase(db);
  }
}

export async function getLastRevisionDate(
  topicId: number,
  userId: number,
): Promise<string | null> {
  const db = readDatabase();
  const completed = db.revisions
    .filter(
      (r) =>
        r.topicId === topicId &&
        r.userId === userId &&
        r.completed &&
        r.completedAt,
    )
    .sort((a, b) => (b.completedAt || "").localeCompare(a.completedAt || ""));
  return localDayFrom(completed[0]?.completedAt || null);
}

export async function logEmotion(
  userId: number,
  mood: 1 | 2 | 3 | 4 | 5,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  if (!user.settings.emotionLog) user.settings.emotionLog = [];
  user.settings.emotionLog.push({
    date: now(),
    mood,
    hourOfDay: new Date().getHours(),
  });
  // keep last 180 entries
  if (user.settings.emotionLog.length > 180)
    user.settings.emotionLog = user.settings.emotionLog.slice(-180);
  writeDatabase(db);
}

export async function logStudySession(
  userId: number,
  hourStart: number,
  durationMin: number,
  accuracy: number,
  disciplineId?: number,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  if (!user.settings.studySessionLog) user.settings.studySessionLog = [];
  const date = localDayISO();
  user.settings.studySessionLog.push({
    date,
    hourStart,
    durationMin,
    accuracy,
    disciplineId,
  });
  if (user.settings.studySessionLog.length > 500)
    user.settings.studySessionLog = user.settings.studySessionLog.slice(-500);
  const context = eventContext(db, undefined, disciplineId);
  pushStudyEvent(user, {
    id: `ses-${date}-${hourStart}-${durationMin}`,
    type: "session",
    occurredAt: now(),
    title: "Sessão de estudo",
    detail: `${durationMin} min registrados`,
    disciplineId: context.disciplineId,
    disciplineName: context.disciplineName,
    minutes: durationMin,
    source: "manual",
  });
  writeDatabase(db);
}

export async function getPeakHoursAnalysis(
  userId: number,
): Promise<Array<{ hour: number; avgAccuracy: number; sessions: number }>> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const log = user?.settings?.studySessionLog || [];
  const hourMap: Record<number, { total: number; count: number }> = {};
  for (const s of log) {
    if (s.accuracy > 0) {
      if (!hourMap[s.hourStart]) hourMap[s.hourStart] = { total: 0, count: 0 };
      hourMap[s.hourStart].total += s.accuracy;
      hourMap[s.hourStart].count++;
    }
  }
  return Object.entries(hourMap)
    .map(([hour, data]) => ({
      hour: parseInt(hour),
      avgAccuracy: Math.round((data.total / data.count) * 100) / 100,
      sessions: data.count,
    }))
    .sort((a, b) => b.avgAccuracy - a.avgAccuracy);
}

export async function logStudyEndTime(
  userId: number,
  endHour: number,
  alertIssued: boolean,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  if (!user.settings.sleepLog) user.settings.sleepLog = [];
  const today = localDayISO();
  const existing = user.settings.sleepLog.findIndex((s) => s.date === today);
  if (existing >= 0) {
    user.settings.sleepLog[existing] = {
      date: today,
      endStudyHour: endHour,
      alertIssued,
    };
  } else {
    user.settings.sleepLog.push({
      date: today,
      endStudyHour: endHour,
      alertIssued,
    });
  }
  if (user.settings.sleepLog.length > 90)
    user.settings.sleepLog = user.settings.sleepLog.slice(-90);
  writeDatabase(db);
}

export async function getDisciplineRebalanceReport(userId: number): Promise<
  Array<{
    disciplineId: number;
    name: string;
    color: string;
    studyTimeHours: number;
    accuracy: number;
    questionsResolved: number;
    revisionsDone: number;
    topicsCount: number;
    editalWeight?: number;
  }>
> {
  const db = readDatabase();
  const disciplines = db.disciplines.filter((d) => d.userId === userId);
  const topics = db.topics.filter((t) => t.userId === userId);
  const revisions = db.revisions.filter(
    (r) => r.userId === userId && r.completed,
  );
  const user = db.users.find((u) => u.id === userId);
  const editalRows = user?.settings?.editalRows || [];

  return disciplines.map((d) => {
    const dTopics = topics.filter((t) => t.disciplineId === d.id);
    const dRevisions = revisions.filter((r) =>
      dTopics.some((t) => t.id === r.topicId),
    );
    const totalQ = dTopics.reduce(
      (s, t) => s + (t.performance?.questionsResolved || 0),
      0,
    );
    const totalC = dTopics.reduce(
      (s, t) => s + (t.performance?.correctCount || 0),
      0,
    );
    const editalEntry = editalRows.find((e) =>
      e.discipline?.toLowerCase().includes(d.name.toLowerCase()),
    );
    return {
      disciplineId: d.id,
      name: d.name,
      color: d.color,
      studyTimeHours: Math.round((d.studyTimeSeconds || 0) / 360) / 10,
      accuracy: totalQ > 0 ? Math.round((totalC / totalQ) * 100) : 0,
      questionsResolved: totalQ,
      revisionsDone: dRevisions.length,
      topicsCount: dTopics.length,
      editalWeight: d.weight,
    };
  });
}

export async function getForgettingVelocityByDiscipline(
  userId: number,
): Promise<
  Array<{
    disciplineId: number;
    disciplineName: string;
    color: string;
    avgRecallAt25: number | null; // avg recall rating at revision 1-3
    avgRecallAt50: number | null; // avg recall rating at revision 6+
    volatility: "low" | "medium" | "high";
    revisionCount: number;
  }>
> {
  const db = readDatabase();
  const disciplines = db.disciplines.filter((d) => d.userId === userId);
  const topics = db.topics.filter((t) => t.userId === userId);
  const revisions = db.revisions.filter(
    (r) => r.userId === userId && r.completed && r.recallRating !== undefined,
  );

  return disciplines.map((d) => {
    const dTopics = topics.filter((t) => t.disciplineId === d.id);
    const dRevs = revisions.filter((r) =>
      dTopics.some((t) => t.id === r.topicId),
    );
    const early = dRevs
      .filter((r) => r.revisionNumber <= 3)
      .map((r) => r.recallRating as number);
    const late = dRevs
      .filter((r) => r.revisionNumber >= 6)
      .map((r) => r.recallRating as number);
    const avgEarly =
      early.length > 0 ? early.reduce((a, b) => a + b, 0) / early.length : null;
    const avgLate =
      late.length > 0 ? late.reduce((a, b) => a + b, 0) / late.length : null;
    const drop = avgEarly !== null && avgLate !== null ? avgEarly - avgLate : 0;
    const volatility: "low" | "medium" | "high" =
      drop < 0.5 ? "low" : drop < 1.5 ? "medium" : "high";
    return {
      disciplineId: d.id,
      disciplineName: d.name,
      color: d.color,
      avgRecallAt25: avgEarly ? Math.round(avgEarly * 10) / 10 : null,
      avgRecallAt50: avgLate ? Math.round(avgLate * 10) / 10 : null,
      volatility,
      revisionCount: dRevs.length,
    };
  });
}

/** Salva um snapshot completo após importação Browser (XLSX ou scraping) */
export async function saveBrowserSnapshot(
  userId: number,
  topics: BrowserTopicSnapshot[],
): Promise<BrowserSnapshot> {
  const db = readDatabase();
  db.counters.browserSnapshots++;
  const totalCorrect = topics.reduce((s, t) => s + t.correctCount, 0);
  const totalErrors = topics.reduce((s, t) => s + t.errorCount, 0);
  const totalQuestions = totalCorrect + totalErrors;
  const snapshot: BrowserSnapshot = {
    id: db.counters.browserSnapshots,
    userId,
    importedAt: now(),
    totalQuestions,
    totalCorrect,
    totalErrors,
    overallAccuracy:
      totalQuestions > 0
        ? Math.round((totalCorrect / totalQuestions) * 100)
        : 0,
    topics,
  };
  if (!db.browserSnapshots) db.browserSnapshots = [];
  db.browserSnapshots.push(snapshot);
  const userSnaps = db.browserSnapshots.filter((s) => s.userId === userId);
  if (userSnaps.length > 60) {
    const oldest = userSnaps
      .sort((a, b) => (a.importedAt || "").localeCompare(b.importedAt || ""))
      .slice(0, userSnaps.length - 60);
    const oldestIds = new Set(oldest.map((s) => s.id));
    db.browserSnapshots = db.browserSnapshots.filter(
      (s) => !oldestIds.has(s.id),
    );
  }
  writeDatabase(db);
  return snapshot;
}

/** Retorna os últimos N snapshots do usuário, mais recentes primeiro */
export async function getBrowserSnapshots(
  userId: number,
  limit = 10,
): Promise<BrowserSnapshot[]> {
  const db = readDatabase();
  if (!db.browserSnapshots) return [];
  return db.browserSnapshots
    .filter((s) => s.userId === userId)
    .sort((a, b) => (b.importedAt || "").localeCompare(a.importedAt || ""))
    .slice(0, limit);
}

/** Retorna o snapshot mais recente antes do atual (para comparação de delta) */
export async function getPreviousBrowserSnapshot(
  userId: number,
): Promise<BrowserSnapshot | null> {
  const snaps = await getBrowserSnapshots(userId, 2);
  return snaps[1] || null;
}

/**
 * Detecta regressões: tópicos que pioraram ≥ threshold pp entre o penúltimo e o último snapshot.
 * Retorna lista ordenada por queda de acerto (maior queda primeiro).
 */
export async function getBrowserRegressions(
  userId: number,
  thresholdPp = 5,
): Promise<
  Array<{
    topicName: string;
    disciplineName: string;
    previousAccuracy: number;
    currentAccuracy: number;
    delta: number;
    currentErrors: number;
  }>
> {
  const snaps = await getBrowserSnapshots(userId, 2);
  if (snaps.length < 2) return [];
  const [current, previous] = snaps;
  const regressions: Array<{
    topicName: string;
    disciplineName: string;
    previousAccuracy: number;
    currentAccuracy: number;
    delta: number;
    currentErrors: number;
  }> = [];
  for (const curTopic of current.topics) {
    const prevTopic = previous.topics.find(
      (t: any) =>
        t.topicName === curTopic.topicName &&
        t.disciplineName === curTopic.disciplineName,
    );
    if (!prevTopic) continue;
    const delta = curTopic.accuracy - prevTopic.accuracy;
    if (delta <= -thresholdPp) {
      regressions.push({
        topicName: curTopic.topicName,
        disciplineName: curTopic.disciplineName,
        previousAccuracy: prevTopic.accuracy,
        currentAccuracy: curTopic.accuracy,
        delta,
        currentErrors: curTopic.errorCount,
      });
    }
  }
  return regressions.sort((a, b) => a.delta - b.delta);
}

/**
 * Retorna os tópicos mais vulneráveis do último snapshot (acerto < threshold),
 * ordenados do pior para o melhor.
 */
export async function getWeakTopicsFromSnapshot(
  userId: number,
  accuracyThreshold = 65,
): Promise<BrowserTopicSnapshot[]> {
  const snaps = await getBrowserSnapshots(userId, 1);
  if (!snaps[0]) return [];
  return snaps[0].topics
    .filter(
      (t: any) => t.accuracy < accuracyThreshold && t.questionsResolved >= 5,
    )
    .sort((a: any, b: any) => a.accuracy - b.accuracy);
}

export async function saveCadernoBrowser(
  userId: number,
  caderno: CadernoBrowser,
): Promise<void> {
  const db = readDatabase();
  if (!db.cadernosBrowser) db.cadernosBrowser = {};
  if (!db.cadernosBrowser[userId]) db.cadernosBrowser[userId] = [];
  const existing = db.cadernosBrowser[userId].findIndex(
    (c: CadernoBrowser) => c.cadernoId === caderno.cadernoId,
  );
  if (existing >= 0) db.cadernosBrowser[userId][existing] = caderno;
  else db.cadernosBrowser[userId].push(caderno);
  writeDatabase(db);
}

export async function getCadernosBrowser(
  userId: number,
): Promise<CadernoBrowser[]> {
  const db = readDatabase();
  return (db.cadernosBrowser?.[userId] ?? []).sort(
    (a: any, b: any) =>
      new Date(b.lastSync).getTime() - new Date(a.lastSync).getTime(),
  );
}

export async function deleteCadernoBrowser(
  userId: number,
  cadernoId: string,
): Promise<void> {
  const db = readDatabase();
  if (!db.cadernosBrowser?.[userId]) return;
  db.cadernosBrowser[userId] = db.cadernosBrowser[userId].filter(
    (c: CadernoBrowser) => c.cadernoId !== cadernoId,
  );
  writeDatabase(db);
}

/** Gera um push token seguro usando crypto.randomBytes (64 chars hex) */
function generateSecureToken(): string {
  // Node.js crypto — mais seguro que Math.random()
  try {
    const { randomBytes } = require("crypto") as typeof import("crypto");
    return randomBytes(32).toString("hex");
  } catch {
    // Fallback para ambientes sem crypto (não deveria ocorrer no Node)
    return (
      Math.random().toString(36).slice(2) +
      Math.random().toString(36).slice(2) +
      Date.now().toString(36) +
      Math.random().toString(36).slice(2)
    );
  }
}

/** Gera e persiste um novo push token, invalidando o anterior (rotação automática) */
export async function generatePushToken(userId: number): Promise<string> {
  const token = generateSecureToken();
  const db = readDatabase();
  const idx = db.users.findIndex((u) => u.id === userId);
  if (idx >= 0) {
    db.users[idx].settings = { ...db.users[idx].settings, pushToken: token };
    writeDatabase(db);
  }
  return token;
}

/** Busca usuário pelo push token. Retorna undefined se token inválido ou não encontrado. */
export async function getUserByPushToken(
  token: string,
): Promise<User | undefined> {
  if (!token || token.length < 8) return undefined;
  const db = readDatabase();

  // Token local do processo (gerado pelo Electron em userData e injetado via
  // env). Antes existia a string pública "ELECTRON_MODE", que qualquer um
  // podia enviar para virar o users[0].
  const localToken = process.env.SOE_LOCAL_TOKEN;
  if (localToken && localToken.length >= 16 && token === localToken) {
    return db.users[0];
  }

  return db.users.find((u) => u.settings?.pushToken === token);
}

/** Revoga o push token de um usuário (limpa a configuração) */
export async function revokePushToken(userId: number): Promise<void> {
  const db = readDatabase();
  const idx = db.users.findIndex((u) => u.id === userId);
  if (idx >= 0) {
    const { pushToken: _, ...rest } = db.users[idx].settings;
    db.users[idx].settings = rest as any;
    writeDatabase(db);
  }
}

export async function getMentorObservations(userId: number): Promise<string[]> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  return user?.settings?.mentorObservations || [];
}

export async function addMentorObservation(
  userId: number,
  observation: string,
): Promise<void> {
  const db = readDatabase();
  const index = db.users.findIndex((u) => u.id === userId);
  if (index >= 0) {
    const user = db.users[index];
    if (!user.settings) user.settings = {} as any;
    if (!user.settings.mentorObservations)
      user.settings.mentorObservations = [];

    // Keep only last 20 observations to prevent prompt bloating
    user.settings.mentorObservations.push(`${localDayISO()}: ${observation}`);
    if (user.settings.mentorObservations.length > 20) {
      user.settings.mentorObservations.shift();
    }

    writeDatabase(db);
  }
}

//
// Memória durável do Mentor: thread (conversa), mensagem (o que foi dito),
// fato (o que ele sabe do aluno), agenda (alarme) e turno (por que falou ou
// calou). Tudo passa por aqui: nada de histórico em localStorage.

const MENTOR_COLLECTIONS = [
  "mentorThread",
  "mentorMessage",
  "mentorFact",
  "mentorAgenda",
  "mentorTurn",
  "mentorOpportunity",
  "studentFact",
  "mentorFinding",
] as const;

/** Garante os arrays e contadores (banco antigo não tem essas coleções). */
function mentorDb(db: Database): Database {
  for (const key of MENTOR_COLLECTIONS) {
    const current = (db as unknown as Record<string, unknown>)[key];
    if (!Array.isArray(current)) {
      (db as unknown as Record<string, unknown>)[key] = [];
    }
    if (!db.counters[key]) db.counters[key] = 0;
  }
  return db;
}

function nextMentorId(db: Database, key: (typeof MENTOR_COLLECTIONS)[number]) {
  const rows = (db as unknown as Record<string, Array<{ id: number }>>)[key];
  const highest = rows.reduce((max, row) => Math.max(max, row.id || 0), 0);
  const next = Math.max(db.counters[key] || 0, highest) + 1;
  db.counters[key] = next;
  return next;
}

/**
 * Thread principal do aluno. Cria na primeira leitura para o chat nunca abrir
 * "sem conversa" e para a migração ter onde gravar.
 */
export async function getOrCreateMentorThread(
  userId: number,
  threadId?: number,
): Promise<MentorThread> {
  const db = mentorDb(readDatabase());
  const threads = db.mentorThread!;

  const found = threadId
    ? threads.find((t) => t.id === threadId && t.userId === userId)
    : threads.find((t) => t.userId === userId);
  if (found) return found;

  const iso = new Date().toISOString();
  const thread: MentorThread = {
    id: nextMentorId(db, "mentorThread"),
    userId,
    title: "Mentor",
    createdAt: iso,
    updatedAt: iso,
    source: "main",
  };
  threads.push(thread);
  writeDatabase(db);
  return thread;
}

/** Mensagens do aluno sem criar thread (o ciclo F1 não pode escrever nada). */
export async function findMentorNotice(userId: number, identity: string) {
  const native = identity.startsWith("n-");
  const id = Number(native ? identity.slice(2) : identity);
  return (
    mentorDb(readDatabase()).mentorMessage!.find(
      (message) =>
        message.userId === userId &&
        (native ? message.notificationId === id : message.id === id),
    ) ?? null
  );
}

export async function listMentorMessagesForUser(
  userId: number,
  limit = 200,
): Promise<MentorMessage[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorMessage!.filter((message) => message.userId === userId)
    .sort((a, b) => a.id - b.id)
    .slice(-Math.max(1, Math.min(500, limit)));
}

export async function listMentorMessages(
  userId: number,
  threadId: number,
  limit = 40,
): Promise<MentorMessage[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorMessage!.filter(
      (m) => m.userId === userId && m.threadId === threadId,
    )
    .sort((a, b) => a.id - b.id)
    .slice(-Math.max(1, limit));
}

/** Grava uma fala (do aluno ou do mentor). É a fonte da verdade do chat. */

export async function appendMentorMessage(
  userId: number,
  input: {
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
  },
): Promise<MentorMessage> {
  const db = mentorDb(readDatabase());
  if (input.workerKey) {
    const existing = db.mentorMessage!.find(
      (item) => item.userId === userId && item.workerKey === input.workerKey,
    );
    if (existing) return existing;
  }
  const result = buildMentorMessage(db, userId, input);
  writeDatabase(db);
  return result;
}

function buildMentorMessage(
  db: ReturnType<typeof mentorDb>,
  userId: number,
  input: Parameters<typeof appendMentorMessage>[1],
): MentorMessage {
  const thread = input.threadId
    ? db.mentorThread!.find(
        (t) => t.id === input.threadId && t.userId === userId,
      )
    : db.mentorThread!.find((t) => t.userId === userId);

  if (!thread) {
    const iso = new Date().toISOString();
    db.mentorThread!.push({
      id: nextMentorId(db, "mentorThread"),
      userId,
      title: "Mentor",
      createdAt: iso,
      updatedAt: iso,
      source: "main",
    });
  }
  const threadId =
    thread?.id ?? db.mentorThread!.find((t) => t.userId === userId)!.id;

  const message: MentorMessage = {
    id: nextMentorId(db, "mentorMessage"),
    userId,
    threadId,
    role: input.role,
    content: String(input.content ?? "").trim(),
    createdAt: input.createdAt ?? new Date().toISOString(),
    ...(input.recadoId ? { recadoId: input.recadoId } : {}),
    ...(input.notificationId ? { notificationId: input.notificationId } : {}),
    ...(input.workerKey ? { workerKey: input.workerKey } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.citations?.length ? { citations: input.citations } : {}),
    ...(input.opportunityId ? { opportunityId: input.opportunityId } : {}),
    ...(input.opportunity ? { opportunity: input.opportunity } : {}),
    ...(input.proactive ? { proactive: input.proactive } : {}),
    read: input.read ?? input.role === "user",
  };
  db.mentorMessage!.push(message);

  const target = db.mentorThread!.find((t) => t.id === threadId);
  if (target) target.updatedAt = message.createdAt;

  return message;
}

export async function deliverMentorOpportunity(
  userId: number,
  id: number,
  input: Parameters<typeof appendMentorMessage>[1],
  format: "relatorio" | "conversa",
): Promise<MentorMessage | null> {
  const db = mentorDb(readDatabase());
  const row = db.mentorOpportunity!.find(
    (item) => item.id === id && item.userId === userId,
  );
  if (!row || row.state !== "prepared" || row.messageId != null) return null;
  const message = buildMentorMessage(db, userId, input);
  Object.assign(row, {
    state: "offered",
    text: message.content,
    format,
    messageId: message.id,
    offeredAt: message.createdAt,
    reactionAt: null,
  });
  writeDatabase(db);
  return message;
}

/** Total real de mensagens da thread (sem paginação). */
/**
 * Estatística do rodízio de chaves de IA (6.10.2).
 *
 * Só fingerprint: a chave nunca é gravada, nem aqui, nem em log, nem em backup
 * (viaja no backup como qualquer coleção, filtrada por usuário).
 */
export async function listAiKeyStats(
  userId: number,
): Promise<AiKeyStatRecord[]> {
  const db = mentorDb(readDatabase());
  return (db.aiKeyStat ?? [])
    .filter((row) => row.userId === userId)
    .map((row) => ({ ...row }));
}

/** Cursor do rodízio de chaves: persiste entre reinícios do app. */
export async function getAiRotationOffset(): Promise<number> {
  const db = readDatabase();
  const value = Number((db.counters as any)?.aiRotationOffset ?? 0);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

export async function saveAiRotationOffset(offset: number): Promise<void> {
  const db = readDatabase();
  (db.counters as any).aiRotationOffset = Math.max(0, Math.round(offset) || 0);
  writeDatabase(db);
}

export async function saveAiKeyStats(
  userId: number,
  stats: AiKeyStatRecord[],
): Promise<number> {
  const db = mentorDb(readDatabase());
  const others = (db.aiKeyStat ?? []).filter((row) => row.userId !== userId);
  db.aiKeyStat = [
    ...others,
    ...(stats ?? []).map((row) => ({ ...row, userId })),
  ];
  writeDatabase(db);
  return stats?.length ?? 0;
}

/**
 * Remove mensagens do Mentor por id (6.10.2).
 *
 * Usado só quando um recado planejado para o futuro é substituído antes de
 * chegar ao aluno: rascunho não é histórico. Recado entregue nunca é apagado.
 */
export async function deleteMentorMessages(
  userId: number,
  ids: number[],
): Promise<number> {
  const wanted = new Set((ids ?? []).filter((id) => Number.isFinite(id)));
  if (wanted.size === 0) return 0;
  const db = mentorDb(readDatabase());
  const before = db.mentorMessage!.length;
  db.mentorMessage = db.mentorMessage!.filter(
    (message) => !(message.userId === userId && wanted.has(message.id)),
  );
  const removed = before - db.mentorMessage.length;
  if (removed > 0) writeDatabase(db);
  return removed;
}

export async function countMentorMessages(
  userId: number,
  threadId: number,
): Promise<number> {
  const db = mentorDb(readDatabase());
  return db.mentorMessage!.filter(
    (message) => message.userId === userId && message.threadId === threadId,
  ).length;
}

export async function markMentorMessagesRead(
  userId: number,
  messageIds: number[],
): Promise<number> {
  if (!Array.isArray(messageIds) || messageIds.length === 0) return 0;
  const db = mentorDb(readDatabase());
  const wanted = new Set(messageIds);
  let changed = 0;
  for (const message of db.mentorMessage!) {
    if (message.userId !== userId || !wanted.has(message.id)) continue;
    if (message.read) continue;
    message.read = true;
    changed++;
  }
  if (changed > 0) writeDatabase(db);
  return changed;
}

/**
 * Grava/remove a reação de emoji de um ator numa mensagem do Mentor.
 *
 * `emoji: null` remove (tombstone com data, para o merge). Emoji fora da
 * allowlist e mensagem inexistente/de outro aluno são erro claro — reagir
 * nunca dispara resposta automática, é só registro na mensagem.
 */
export async function setMentorMessageReaction(
  userId: number,
  messageId: number,
  emoji: string | null,
  actor: MentorReactionActor = "user",
  at: number = Date.now(),
): Promise<MentorMessage> {
  // Valida o emoji antes de tocar no banco (erro claro, nada gravado).
  const reactions = applyMentorReaction(undefined, actor, emoji, at);
  const db = mentorDb(readDatabase());
  const message = db.mentorMessage!.find(
    (row) => row.id === messageId && row.userId === userId,
  );
  if (!message) {
    throw new Error(`Mensagem do Mentor não encontrada: ${messageId}.`);
  }
  // A escrita direta vence sempre (é a ação de agora); o LWW é do merge.
  message.reactions = {
    ...(mergeMentorReactions(undefined, message.reactions) ?? {}),
    ...reactions,
  };
  writeDatabase(db);
  return { ...message, reactions: { ...message.reactions } };
}

export async function listMentorThreads(
  userId: number,
): Promise<MentorThread[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorThread!.filter((thread) => thread.userId === userId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function createMentorThread(
  userId: number,
  title = "Nova Conversa",
): Promise<MentorThread> {
  const db = mentorDb(readDatabase());
  const iso = new Date().toISOString();
  const thread: MentorThread = {
    id: nextMentorId(db, "mentorThread"),
    userId,
    title: title.slice(0, 80),
    createdAt: iso,
    updatedAt: iso,
    source: "main",
  };
  db.mentorThread!.push(thread);
  writeDatabase(db);
  return thread;
}

/** Apaga a conversa e as mensagens dela (a memória do aluno fica). */
export async function deleteMentorThread(
  userId: number,
  threadId: number,
): Promise<boolean> {
  const db = mentorDb(readDatabase());
  const exists = db.mentorThread!.some(
    (thread) => thread.id === threadId && thread.userId === userId,
  );
  if (!exists) return false;
  db.mentorThread = db.mentorThread!.filter(
    (thread) => !(thread.id === threadId && thread.userId === userId),
  );
  db.mentorMessage = db.mentorMessage!.filter(
    (message) => !(message.threadId === threadId && message.userId === userId),
  );
  writeDatabase(db);
  return true;
}

/** Fatos do aluno, mais recentes primeiro. */
export async function listMentorFacts(
  userId: number,
): Promise<MentorFactRecord[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorFact!.filter((fact) => fact.userId === userId)
    .sort((a, b) =>
      a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0,
    );
}

/**
 * Grava/atualiza fatos aplicando as regras puras de shared/mentorMemory:
 * contradição vence o mais recente, confirmação sobe `timesSeen`.
 */
export async function upsertMentorFacts(
  userId: number,
  incoming: Array<
    Partial<MentorFactRecord> & {
      kind: MentorFactRecord["kind"];
      key: string;
      value: string;
    }
  >,
  nowMs = Date.now(),
): Promise<{ facts: MentorFactRecord[]; changed: number }> {
  const db = mentorDb(readDatabase());
  let state = db
    .mentorFact!.filter((fact) => fact.userId === userId)
    .map((fact) => ({ ...fact }));
  let changed = 0;
  let nextId = Math.max(
    db.counters.mentorFact || 0,
    ...state.map((fact) => fact.id),
  );

  for (const fact of incoming ?? []) {
    if (!fact?.kind || !fact.key || !fact.value) continue;
    const result = upsertFact(state as any, { ...fact, userId } as any, nowMs);
    state = result.facts as MentorFactRecord[];
    // O fato é sempre do aluno que pediu (senão ele "desaparece" na leitura).
    (result.fact as MentorFactRecord).userId = userId;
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
    db.mentorFact = [
      ...db.mentorFact!.filter((fact) => fact.userId !== userId),
      ...state,
    ];
    db.counters.mentorFact = nextId;
    writeDatabase(db);
  }
  return { facts: state, changed };
}

/**
 * 6.10.0: as observações antigas do Mentor (settings.mentorObservations, teto de
 * 20 linhas) viram fatos duráveis.
 *
 * Idempotente pela chave derivada do texto: rodar de novo só confirma o fato,
 * nunca duplica. A ordem é gravar, conferir que todo texto antigo virou fato e
 * só então apagar o array, para o prompt parar de crescer e o mentor não falar
 * duas vezes a mesma coisa. Se a gravação falhar, o legado fica intacto.
 */
export async function migrateMentorObservationsToFacts(
  userId: number,
): Promise<{ migrated: number; cleared: boolean }> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  const legacy = Array.isArray(user?.settings?.mentorObservations)
    ? (user!.settings!.mentorObservations ?? [])
        .map((line) => String(line ?? "").trim())
        .filter(Boolean)
    : [];
  if (legacy.length === 0) return { migrated: 0, cleared: false };

  const incoming = legacy.map((line) => {
    const match = line.match(/^(\d{4}-\d{2}-\d{2}):\s*([\s\S]+)$/);
    const when = match?.[1] ?? localDayISO();
    const text = (match?.[2] ?? line).replace(/\s+/g, " ").trim().slice(0, 220);
    const looksLikePattern =
      /\b(padr[aã]o|tend[eê]ncia|sempre|costuma|normalmente|repetid)/i.test(
        text,
      );
    return {
      kind: (looksLikePattern ? "pattern" : "event") as "pattern" | "event",
      key: `obs:${stableHash(text.toLowerCase())}`,
      value: text,
      confidence: 0.6,
      source: "mentor_observation",
      firstSeen: when,
      lastSeen: when,
    };
  });

  const result = await upsertMentorFacts(userId, incoming as any);
  const persisted = result.facts.filter((fact) => fact.userId === userId);
  // A chave gravada passa por normalização (":" vira "_"), então confiro pelo
  // texto do fato, que é o que o aluno vê e o que o prompt cita.
  const covered = incoming.every((item) =>
    persisted.some((fact) => fact.value === item.value),
  );
  if (!covered) return { migrated: persisted.length, cleared: false };

  const fresh = readDatabase();
  const index = fresh.users.findIndex((item) => item.id === userId);
  if (index >= 0 && fresh.users[index]?.settings?.mentorObservations?.length) {
    const { mentorObservations: _legacy, ...settings } = fresh.users[index]
      .settings as any;
    fresh.users[index].settings = settings;
    writeDatabase(fresh);
  }
  return { migrated: persisted.length, cleared: true };
}

export interface StudentFactFilter {
  scope?: StudentFactRecord["scope"];
  subjectId?: number | null;
  attribute?: string[];
  window?: StudentFactRecord["window"];
  minConfidence?: number;
}

/** Fatos observados do aluno, mais recentes primeiro. */
export async function listStudentFacts(
  userId: number,
  filter: StudentFactFilter = {},
): Promise<StudentFactRecord[]> {
  const db = mentorDb(readDatabase());
  return db
    .studentFact!.filter(
      (fact) =>
        fact.userId === userId &&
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

function mergeFactHistory(
  previous: StudentFactRecord | undefined,
  next: Omit<StudentFactRecord, "id" | "userId">,
): Array<{ day: string; value: number }> {
  const history = [...(previous?.history ?? []), ...(next.history ?? [])];
  const byDay = new Map<string, number>();
  for (const point of history) {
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

/**
 * Grava só a linha que mudou. `previous` e `history` são preservados da linha
 * antiga; a chave estável evita duplicata a cada ciclo.
 */
export async function upsertStudentFacts(
  userId: number,
  incoming: Array<Omit<StudentFactRecord, "id" | "userId">>,
): Promise<number> {
  const db = mentorDb(readDatabase());
  const rows = db.studentFact!;
  let nextId = Math.max(
    db.counters.studentFact || 0,
    ...rows.map((row) => row.id),
  );
  let changed = 0;
  for (const draft of incoming ?? []) {
    if (!draft?.key || !draft.source) continue;
    const index = rows.findIndex(
      (row) => row.userId === userId && row.key === draft.key,
    );
    if (index < 0) {
      nextId += 1;
      rows.push({
        ...draft,
        id: nextId,
        userId,
        history: mergeFactHistory(undefined, draft),
        previous: null,
      });
      changed += 1;
      continue;
    }
    const previous = rows[index];
    const sameValue =
      previous.value === draft.value &&
      previous.samples === draft.samples &&
      previous.confidence === draft.confidence;
    if (sameValue) continue;
    const numericPrevious = Number(previous.value);
    rows[index] = {
      ...previous,
      ...draft,
      id: previous.id,
      userId,
      previous: Number.isFinite(numericPrevious) ? numericPrevious : null,
      history: mergeFactHistory(previous, draft),
    };
    changed += 1;
  }
  if (changed > 0) {
    db.counters.studentFact = Math.max(nextId, rows.length);
    writeDatabase(db);
  }
  return changed;
}

/** Apaga a visão derivada por filtro; nunca toca no evento bruto. */
export async function deleteStudentFacts(
  userId: number,
  filter: StudentFactFilter = {},
): Promise<number> {
  const db = mentorDb(readDatabase());
  const before = db.studentFact!.length;
  db.studentFact = db.studentFact!.filter(
    (fact) =>
      !(
        fact.userId === userId &&
        (filter.scope ? fact.scope === filter.scope : true) &&
        (filter.subjectId !== undefined
          ? fact.subjectId === filter.subjectId
          : true) &&
        (filter.window ? fact.window === filter.window : true) &&
        (filter.attribute?.length
          ? filter.attribute.includes(fact.attribute)
          : true)
      ),
  );
  const removed = before - db.studentFact.length;
  if (removed > 0) writeDatabase(db);
  return removed;
}

export async function deleteMentorFact(
  userId: number,
  factId: number,
): Promise<boolean> {
  const db = mentorDb(readDatabase());
  const before = db.mentorFact!.length;
  db.mentorFact = db.mentorFact!.filter(
    (fact) => !(fact.id === factId && fact.userId === userId),
  );
  if (db.mentorFact.length === before) return false;
  writeDatabase(db);
  return true;
}

/** Agenda: alarme marcado para um recado JÁ gravado em mentorMessage. */
export async function scheduleMentorAgenda(
  userId: number,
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
  }>,
): Promise<MentorAgendaItem[]> {
  const db = mentorDb(readDatabase());
  const created: MentorAgendaItem[] = [];

  for (const item of items ?? []) {
    const kind = item?.kind === "follow_up" ? "follow_up" : "recado";
    if (!item?.at) continue;
    if (kind === "recado" && !item?.messageId) continue;
    if (kind === "follow_up" && !item?.question) continue;
    const row: MentorAgendaItem = {
      id: nextMentorId(db, "mentorAgenda"),
      userId,
      at: item.at,
      messageId: item.messageId ?? 0,
      notificationId: item.notificationId ?? nextMentorId(db, "mentorAgenda"),
      state: "pending",
      title: item.title ?? "Mentor SOE",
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
    db.mentorAgenda!.push(row);
    created.push(row);
  }

  if (created.length > 0) writeDatabase(db);
  return created;
}

export async function listMentorAgenda(
  userId: number,
  options: { state?: MentorAgendaItem["state"]; from?: string } = {},
): Promise<MentorAgendaItem[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorAgenda!.filter((item) => item.userId === userId)
    .filter((item) => (options.state ? item.state === options.state : true))
    .filter((item) => (options.from ? item.at >= options.from : true))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export async function updateMentorAgendaState(
  userId: number,
  agendaId: number,
  state: MentorAgendaItem["state"],
  extra?: {
    reason?: string | null;
    deliveredAt?: string | null;
    messageId?: number;
  },
): Promise<boolean> {
  const db = mentorDb(readDatabase());
  const item = db.mentorAgenda!.find(
    (row) => row.id === agendaId && row.userId === userId,
  );
  if (!item) return false;
  item.state = state;
  if (state === "delivered")
    item.deliveredAt = extra?.deliveredAt ?? new Date().toISOString();
  if (extra?.reason !== undefined) item.reason = extra.reason;
  if (extra?.messageId !== undefined) item.messageId = extra.messageId;
  writeDatabase(db);
  return true;
}

/** Auditoria de turno: por que falou ou por que calou. */
export async function recordMentorTurn(
  userId: number,
  turn: {
    kind: "reactive" | "proactive";
    contextHash: string;
    skipReason?: string | null;
    breakerTripped?: boolean;
    /** P1 "medir a seguir": descartes do ciclo, mínimos e sem texto. */
    measurements?: MentorMeasureDemand[] | null;
    delivered: boolean;
    messageId?: number | null;
    at?: string;
  },
): Promise<MentorTurnRecord> {
  const db = mentorDb(readDatabase());
  const row: MentorTurnRecord = {
    id: nextMentorId(db, "mentorTurn"),
    userId,
    kind: turn.kind,
    at: turn.at ?? new Date().toISOString(),
    contextHash: turn.contextHash,
    skipReason: turn.skipReason ?? null,
    breakerTripped: turn.breakerTripped ?? false,
    measurements: turn.measurements ?? null,
    delivered: turn.delivered,
    messageId: turn.messageId ?? null,
  };
  db.mentorTurn!.push(row);
  // Auditoria não precisa crescer para sempre: 400 turnos por aluno.
  const mine = db.mentorTurn!.filter((t) => t.userId === userId);
  if (mine.length > 400) {
    const keep = new Set(mine.slice(-400).map((t) => t.id));
    db.mentorTurn = db.mentorTurn!.filter(
      (t) => t.userId !== userId || keep.has(t.id),
    );
  }
  writeDatabase(db);
  return row;
}

//
// Uma linha por item preparado, com evidência e decisão. Sem texto de
// mensagem, sem enunciado, sem conteúdo de questão. Retenção de 30 dias e
// teto de 500 linhas por aluno, podados a cada ciclo.

export type MentorOpportunityDraft = Omit<
  MentorOpportunityRecord,
  "id" | "userId"
>;

/** Itens do aluno, mais novos primeiro (auditoria e dedupe). */
export async function listMentorOpportunities(
  userId: number,
  options: { state?: MentorOpportunityState; limit?: number } = {},
): Promise<MentorOpportunityRecord[]> {
  const db = mentorDb(readDatabase());
  return db
    .mentorOpportunity!.filter((row) => row.userId === userId)
    .filter((row) => (options.state ? row.state === options.state : true))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, Math.max(1, Math.min(1000, options.limit ?? 500)));
}

/** Insere ou atualiza pelo `key` (dedupe determinístico). */
export async function upsertMentorOpportunity(
  userId: number,
  draft: MentorOpportunityDraft,
): Promise<MentorOpportunityRecord> {
  const db = mentorDb(readDatabase());
  const existing = db.mentorOpportunity!.find(
    (row) => row.userId === userId && row.key === draft.key,
  );
  if (existing && existing.state === "prepared") {
    existing.kind = draft.kind;
    existing.topicId = draft.topicId ?? null;
    existing.disciplineId = draft.disciplineId ?? null;
    existing.topicName = draft.topicName ?? null;
    existing.disciplineName = draft.disciplineName ?? null;
    existing.signalCount = draft.signalCount ?? null;
    existing.validUntil = draft.validUntil;
    existing.urgency = draft.urgency;
    existing.evidence = draft.evidence;
    existing.prepared = draft.prepared;
    writeDatabase(db);
    return existing;
  }
  if (existing) {
    // Item já reagiado: não ressuscita com o mesmo key.
    return existing;
  }
  const row: MentorOpportunityRecord = {
    ...draft,
    id: nextMentorId(db, "mentorOpportunity"),
    userId,
    state: draft.state ?? "prepared",
  };
  db.mentorOpportunity!.push(row);
  writeDatabase(db);
  return row;
}

/** Grava a reação/decisão de um item sem tocar no resto. */
export async function setMentorOpportunityState(
  userId: number,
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
  const db = mentorDb(readDatabase());
  const row = db.mentorOpportunity!.find(
    (item) => item.id === id && item.userId === userId,
  );
  if (!row || (patch.decision && row.state !== "prepared")) return null;
  row.state = state;
  if ("decision" in patch) row.decision = patch.decision ?? null;
  if ("pushDecision" in patch) row.pushDecision = patch.pushDecision ?? null;
  if ("reactionAt" in patch) row.reactionAt = patch.reactionAt ?? null;
  if ("text" in patch) row.text = patch.text ?? null;
  if ("format" in patch) row.format = patch.format ?? null;
  if ("messageId" in patch) row.messageId = patch.messageId ?? null;
  if ("offeredAt" in patch) row.offeredAt = patch.offeredAt ?? null;
  writeDatabase(db);
  return row;
}

/**
 * F2: um único write grava o estado offered, o texto, o formato e a mensagem.
 * É a marca de "já apareceu": sem ela o próximo ciclo duplicaria o card.
 */
export async function markMentorOpportunityOffered(
  userId: number,
  id: number,
  input: {
    text: string;
    format: "relatorio" | "conversa";
    messageId: number;
    offeredAt: string;
    signalCount?: number | null;
  },
): Promise<MentorOpportunityRecord | null> {
  const db = mentorDb(readDatabase());
  const row = db.mentorOpportunity!.find(
    (item) => item.id === id && item.userId === userId,
  );
  if (!row) return null;
  row.state = "offered";
  row.text = input.text;
  row.format = input.format;
  row.messageId = input.messageId;
  row.offeredAt = input.offeredAt;
  row.signalCount = input.signalCount ?? null;
  row.reactionAt = null;
  writeDatabase(db);
  return row;
}

/**
 * Reação do aluno ao card: gravada no item e na mensagem, para a linha de
 * estado não ficar presa em "oferecido".
 */
export async function reactMentorOpportunity(
  userId: number,
  id: number,
  reaction: "accepted" | "snoozed" | "dismissed",
  at: string = new Date().toISOString(),
  hours?: number,
): Promise<MentorOpportunityRecord | null> {
  const documents = await listDocuments(userId);
  const db = mentorDb(readDatabase());
  const row = db.mentorOpportunity!.find(
    (item) => item.id === id && item.userId === userId,
  );
  if (!row) return null;
  if (row.state !== "offered") return null;
  if (reaction === "accepted") {
    const prepared = availableMentorAction(row, {
      now: Date.parse(at),
      revisions: db.revisions.filter((item) => item.userId === userId),
      errors: (db.questionErrors ?? []).filter(
        (item) => item.userId === userId,
      ),
      settings: db.users.find((user) => user.id === userId)?.settings ?? {},
      activities: mentorActivityInputs(db, userId, documents),
    });
    if (!prepared) return null;
    row.prepared = prepared;
    row.progress = { acceptedAt: at };
  }
  row.state = reaction;
  row.reactionAt = at;
  if (reaction === "snoozed")
    row.snoozedUntil = mentorResumeAt(Date.parse(at), hours);
  for (const message of db.mentorMessage ?? []) {
    if (message.userId !== userId || message.opportunityId !== id) continue;
    if (!message.opportunity) continue;
    message.opportunity = {
      ...message.opportunity,
      state: reaction,
      route: row.prepared.route,
      progress: row.progress,
      snoozedUntil: row.snoozedUntil,
    };
  }
  writeDatabase(db);
  return row;
}

export async function observeMentorOpportunityProgress(
  userId: number,
  now: number,
) {
  const documents = await listDocuments(userId);
  const db = mentorDb(readDatabase());
  const revisions = db.revisions.filter((item) => item.userId === userId);
  const attempts = (db.questionAttempts ?? []).filter((item) =>
    ownsAttempt(db, item, userId),
  );
  const errors = (db.questionErrors ?? []).filter((item) => item.userId === userId);
  const settings = db.users.find((user) => user.id === userId)?.settings ?? {};
  const activities = mentorActivityInputs(db, userId, documents);
  let updated = 0;
  for (const row of db.mentorOpportunity!) {
    if (row.userId !== userId) continue;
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
    for (const message of db.mentorMessage!) {
      if (
        message.userId === userId &&
        message.opportunityId === row.id &&
        message.opportunity
      )
        message.opportunity = {
          ...message.opportunity,
          state: row.state,
          progress: row.progress,
          route: row.prepared.route,
        };
    }
  }
  if (updated) writeDatabase(db);
  return updated;
}

function mentorActivityInputs(
  db: Database,
  userId: number,
  documents: Awaited<ReturnType<typeof listDocuments>>,
) {
  return {
    documents,
    topics: db.topics.filter((item) => item.userId === userId),
    flashcards: db.flashcards.filter((item) => item.userId === userId),
    essays: db.essays.filter((item) => item.userId === userId),
    settings: db.users.find((user) => user.id === userId)?.settings ?? {},
  };
}

/** Poda de 30 dias + teto de 500 linhas. Devolve quantas saíram. */
export async function pruneMentorOpportunities(
  userId: number,
  now: number = Date.now(),
): Promise<number> {
  const db = mentorDb(readDatabase());
  const cutoff = new Date(now - 30 * 86_400_000).toISOString();
  const before = db.mentorOpportunity!.length;
  let mine = db
    .mentorOpportunity!.filter((row) => row.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const kept = new Set(
    mine
      .filter((row) => String(row.createdAt) >= cutoff)
      .slice(0, 500)
      .map((row) => row.id),
  );
  db.mentorOpportunity = db.mentorOpportunity!.filter(
    (row) => row.userId !== userId || kept.has(row.id),
  );
  const removed = before - db.mentorOpportunity!.length;
  if (removed > 0) writeDatabase(db);
  return removed;
}

/**
 * Poda de turnos de auditoria: 14 dias, na mesma camada e no mesmo desenho da
 * poda de oportunidades. Turno é linha de auditoria, não memória do aluno.
 */
export async function pruneMentorTurns(
  userId: number,
  now: number = Date.now(),
): Promise<number> {
  const db = mentorDb(readDatabase());
  const cutoff = now - 14 * 86_400_000;
  const before = db.mentorTurn!.length;
  db.mentorTurn = db.mentorTurn!.filter((row) => {
    if (row.userId !== userId) return true;
    const at = Date.parse(String(row.at));
    return Number.isFinite(at) && at >= cutoff;
  });
  const removed = before - db.mentorTurn.length;
  if (removed > 0) writeDatabase(db);
  return removed;
}

/** Apagar histórico de proatividade (direito do aluno, nasce na F1). */
export async function clearMentorOpportunities(
  userId: number,
): Promise<number> {
  const db = mentorDb(readDatabase());
  const before = db.mentorOpportunity!.length;
  db.mentorOpportunity = db.mentorOpportunity!.filter(
    (row) => row.userId !== userId,
  );
  const removed = before - db.mentorOpportunity!.length;
  if (removed > 0) writeDatabase(db);
  return removed;
}

/** Turnos de um dia LOCAL do aluno (o teto de recados conta por dia local). */
export async function getMentorTurnsForLocalDay(
  userId: number,
  dayISO: string,
): Promise<MentorTurnRecord[]> {
  const db = mentorDb(readDatabase());
  return db.mentorTurn!.filter(
    (turn) => turn.userId === userId && localDayFrom(turn.at) === dayISO,
  );
}

/**
 * Histórico de turnos do aluno, mais novos por último.
 * A trilha de "medir a seguir" conta dias distintos crossando vários dias:
 * sem esta leitura a deduplicação por dia não teria de onde sair.
 */
export async function listMentorTurns(
  userId: number,
  options: { limit?: number } = {},
): Promise<MentorTurnRecord[]> {
  const db = mentorDb(readDatabase());
  const mine = db.mentorTurn!.filter((turn) => turn.userId === userId);
  return mine.slice(-(options.limit ?? 400));
}

/** v6.9.12 (A2): guarda só os últimos turnos; a métrica não precisa do histórico inteiro. */
export const MAX_TUTOR_TURNS = 500;

/**
 * Registra um turno do tutor (intent, kind, hintLevel, mayRevealAnswer,
 * questionId, createdAt). É a fonte de `study.retentionMetrics.tutor`.
 */
export async function recordTutorTurn(
  userId: number,
  turn: {
    intent: string;
    kind: string;
    hintLevel: number;
    mayRevealAnswer: boolean;
    questionId?: string | null;
    intervention?: string | null;
    createdAt: string;
  },
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  if (!user) return;
  if (!user.settings) user.settings = {} as any;
  const settings = user.settings as any;
  const list: any[] = Array.isArray(settings.tutorTurns)
    ? settings.tutorTurns
    : [];
  list.push({
    intent: String(turn.intent || "other"),
    kind: String(turn.kind || "hint"),
    hintLevel: Math.max(
      0,
      Math.min(3, Math.trunc(Number(turn.hintLevel) || 0)),
    ),
    mayRevealAnswer: turn.mayRevealAnswer === true,
    questionId: turn.questionId ?? null,
    intervention: turn.intervention ?? null,
    createdAt: turn.createdAt || new Date().toISOString(),
  });
  settings.tutorTurns = list.slice(-MAX_TUTOR_TURNS);
  writeDatabase(db);
}

export async function archiveFlashcard(
  id: number,
  userId: number,
  archived: boolean = true,
): Promise<void> {
  const db = readDatabase();
  const index = db.flashcards.findIndex(
    (f) => f.id === id && f.userId === userId,
  );
  if (index >= 0) {
    db.flashcards[index].archived = archived;
    db.flashcards[index].updatedAt = new Date().toISOString();
    writeDatabase(db);
  }
}

export async function getConceptConfusions(userId: number) {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  return user?.settings?.conceptConfusions || [];
}

export async function addConceptConfusion(
  userId: number,
  data: { conceptA: string; conceptB: string; explanation: string },
) {
  const db = readDatabase();
  const index = db.users.findIndex((u) => u.id === userId);
  if (index >= 0) {
    const user = db.users[index];
    if (!user.settings) user.settings = {} as any;
    if (!user.settings.conceptConfusions) user.settings.conceptConfusions = [];

    const existing = user.settings.conceptConfusions.find(
      (c) =>
        (c.conceptA === data.conceptA && c.conceptB === data.conceptB) ||
        (c.conceptA === data.conceptB && c.conceptB === data.conceptA),
    );

    if (existing) {
      existing.occurrences++;
      existing.explanation = data.explanation;
      existing.detectedAt = new Date().toISOString();
    } else {
      user.settings.conceptConfusions.push({
        id: Math.random().toString(36).substr(2, 9),
        ...data,
        occurrences: 1,
        detectedAt: new Date().toISOString(),
      });
    }

    writeDatabase(db);
  }
}

export async function deleteQuestionsByContest(
  contest: string,
  userId: number,
): Promise<void> {
  const db = readDatabase();
  db.questionErrors = db.questionErrors.filter(
    (q) => q.userId !== userId || q.contest !== contest,
  );
  writeDatabase(db);
}

export async function checkExamIntegrated(
  contest: string,
  userId: number,
): Promise<boolean> {
  const db = readDatabase();
  return db.questionErrors.some(
    (q) =>
      q.userId === userId && q.contest?.toLowerCase() === contest.toLowerCase(),
  );
}

const LIBRARY_TEXT_DIR = path.join(process.cwd(), "data", "library_text");
const MINED_EXAMS_DIR = path.join(process.cwd(), "data", "mined_exams");

export async function saveLibraryText(fileName: string, text: string) {
  if (!fs.existsSync(LIBRARY_TEXT_DIR))
    fs.mkdirSync(LIBRARY_TEXT_DIR, { recursive: true });
  const safeName = fileName.replace(/[^a-z0-9]/gi, "_").toLowerCase() + ".txt";
  fs.writeFileSync(path.join(LIBRARY_TEXT_DIR, safeName), text, "utf8");
}

export async function searchLibraryText(
  query: string,
  limit = 3,
): Promise<string[]> {
  if (!fs.existsSync(LIBRARY_TEXT_DIR)) return [];
  const files = fs.readdirSync(LIBRARY_TEXT_DIR);
  const snippets: { text: string; score: number }[] = [];

  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 3);

  for (const file of files) {
    const content = fs.readFileSync(path.join(LIBRARY_TEXT_DIR, file), "utf8");
    let score = 0;
    terms.forEach((term) => {
      const regex = new RegExp(term, "gi");
      const matches = content.match(regex);
      if (matches) score += matches.length;
    });

    if (score > 0) {
      // Pega um trecho ao redor do primeiro match
      const firstMatch = content.toLowerCase().indexOf(terms[0]);
      const start = Math.max(0, firstMatch - 500);
      const end = Math.min(content.length, firstMatch + 1500);
      snippets.push({
        text: `[Fonte: ${file}] ...${content.substring(start, end)}...`,
        score,
      });
    }
  }

  return snippets
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.text);
}

export async function getMinedQuestionsCountByTopic(): Promise<
  Record<string, number>
> {
  const counts: Record<string, number> = {};
  if (!fs.existsSync(MINED_EXAMS_DIR)) return counts;

  const files = fs.readdirSync(MINED_EXAMS_DIR);
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const content = fs.readFileSync(path.join(MINED_EXAMS_DIR, file), "utf8");
      const data = JSON.parse(content);
      const questions = Array.isArray(data) ? data : data.questions || [];

      questions.forEach((q: any) => {
        const topic = (q.topic || q.assunto || "Geral").trim();
        counts[topic] = (counts[topic] || 0) + 1;
      });
    } catch (e) {}
  }
  return counts;
}

export async function getRandomBrowserJsonQuestions(limit = 5): Promise<any[]> {
  const db = readDatabase();
  // Filtramos por questões que vieram do Browser (geralmente via scraper ou importação massiva no banco)
  const browserQuestions = db.questionErrors.filter(
    (q) => (q as any).source === "browser" || q.contest?.includes("Browser"),
  );

  if (browserQuestions.length === 0) return [];

  const shuffled = [...browserQuestions].sort(() => 0.5 - Math.random());
  return shuffled.slice(0, limit).map((q) => ({
    id: q.id,
    statement: q.statement,
    alternatives: q.alternatives || [],
    correctAnswer: q.correctAnswer || "",
    topic: q.contest || "Geral",
    discipline: "Geral",
    banca: q.banca || "Browser",
  }));
}

/**
 * Registra uma sessão guiada completa (início, fim, tópico e resultado).
 *
 * Antes só existia `logStudySession` (hora + duração + acurácia), sem tópico e
 * sem identificação de sessão — o que impedia qualquer relatório por sessão.
 */
export async function logGuidedSession(
  userId: number,
  entry: {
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
  },
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  if (!user.settings.studySessionLog) user.settings.studySessionLog = [];

  if (
    entry.startedAt &&
    user.settings.studySessionLog.some(
      (row) =>
        row.startedAt === entry.startedAt &&
        row.topicId === entry.topicId &&
        row.blockId === entry.blockId,
    )
  )
    return;

  const started = new Date(entry.startedAt);
  user.settings.studySessionLog.push({
    // v6.9.8 (item 2.2): o dia da sessão é o dia LOCAL — uma sessão às 23:30
    // (02:30 UTC) caía no dia seguinte.
    date: Number.isNaN(started.getTime())
      ? localDayISO()
      : localDayISO(started),
    hourStart: Number.isNaN(started.getTime()) ? 0 : started.getHours(),
    durationMin: Math.max(0, Math.round(entry.minutes)),
    accuracy: Math.max(0, Math.min(1, entry.accuracy / 100)),
    disciplineId: entry.disciplineId,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    topicId: entry.topicId,
    topicName: entry.topicName,
    blockId: entry.blockId,
    questions: entry.questions,
    correct: entry.correct,
    revisionCompleted: entry.revisionCompleted,
  });

  if (user.settings.studySessionLog.length > 500) {
    user.settings.studySessionLog = user.settings.studySessionLog.slice(-500);
  }

  pushStudyEvent(user, {
    id: `guided-${entry.startedAt}-${entry.topicId ?? "geral"}`,
    type: "session",
    occurredAt: entry.endedAt,
    title: entry.topicName ? `Sessão: ${entry.topicName}` : "Sessão guiada",
    detail: `${Math.round(entry.minutes)} min · ${entry.correct}/${entry.questions} acertos`,
    topicId: entry.topicId,
    disciplineId: entry.disciplineId,
    topicName: entry.topicName,
    minutes: Math.round(entry.minutes),
    source: "guided",
  });

  writeDatabase(db);
}

/** Últimas sessões registradas, da mais recente para a mais antiga. */
export async function getRecentStudySessions(
  userId: number,
  limit = 20,
  range?: { since?: string; until?: string },
): Promise<
  NonNullable<
    NonNullable<Database["users"][number]["settings"]["studySessionLog"]>
  >
> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const log = user?.settings?.studySessionLog ?? [];
  return recentSessionsWithBank(
    log,
    (db.questionAttempts ?? []).filter(a => ownsAttempt(db, a, userId)),
    limit,
    range,
  );
}

export interface ExamEditalItem {
  id: string;
  name: string;
  date: string;
  rows: number;
  linkedRows: number;
  active: boolean;
}

/**
 * O edital pertence ao concurso. `activeExamId` diz qual está em uso e o
 * `dashboard.getStats` devolve as linhas do concurso ativo em
 * `settings.editalRows` (view), para a tela de Edital não precisar mudar.
 */
export async function getExamEditalOverview(userId: number): Promise<{
  activeExamId: string | null;
  exams: ExamEditalItem[];
  rows: EditalRow[];
}> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const settings = (user?.settings || {}) as Record<string, any>;
  const exams = Array.isArray(settings.exams) ? settings.exams : [];
  const activeExamId =
    exams.find((exam: any) => exam.id === settings.activeExamId)?.id ??
    exams[0]?.id ??
    null;
  const active = exams.find((exam: any) => exam.id === activeExamId);
  const rows: EditalRow[] = Array.isArray(active?.editalRows)
    ? active.editalRows
    : Array.isArray(settings.editalRows)
      ? settings.editalRows
      : [];
  return {
    activeExamId,
    rows,
    exams: exams.map((exam: any) => {
      const examRows: EditalRow[] = Array.isArray(exam.editalRows)
        ? exam.editalRows
        : [];
      return {
        id: exam.id,
        name: exam.name,
        date: exam.date,
        rows: examRows.length,
        linkedRows: examRows.filter(
          (row) => Array.isArray(row.topicIds) && row.topicIds.length > 0,
        ).length,
        active: exam.id === activeExamId,
      };
    }),
  };
}

export async function setActiveExam(
  userId: number,
  examId: string,
): Promise<void> {
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const exams = Array.isArray(user?.settings?.exams)
    ? user!.settings.exams
    : [];
  if (!exams.some((exam) => exam.id === examId)) {
    throw new Error("Concurso não encontrado.");
  }
  await updateUserSettings(userId, { activeExamId: examId });
}

function writeExamEditalRows(
  db: Database,
  userId: number,
  examId: string | undefined,
  rows: EditalRow[],
): void {
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  const exams = Array.isArray(user.settings?.exams) ? user.settings.exams : [];
  const targetId = examId || user.settings.activeExamId || exams[0]?.id;
  if (!targetId) {
    // Sem concurso cadastrado: mantém o comportamento antigo (editor livre).
    user.settings.editalRows = rows;
    return;
  }
  const index = exams.findIndex((exam) => exam.id === targetId);
  if (index < 0) throw new Error("Concurso não encontrado.");
  const nextExams = [...exams];
  const previousRows = Array.isArray(nextExams[index]?.editalRows)
    ? (nextExams[index].editalRows as EditalRow[])
    : [];
  nextExams[index] = {
    ...nextExams[index],
    editalRows: preserveRowLinks(rows, previousRows) as EditalRow[],
  };
  user.settings.exams = nextExams;
  user.settings.activeExamId = nextExams[index].id;
  user.settings.editalRows = [];
}

export async function setExamEditalRows(
  userId: number,
  examId: string | undefined,
  rows: EditalRow[],
): Promise<void> {
  const db = readDatabase();
  writeExamEditalRows(db, userId, examId, rows);
  writeDatabase(db);
}

/**
 * Liga linhas do edital a tópicos (sugestão aceita ou escolha manual).
 * Devolve quantas linhas foram alteradas. Backup é responsabilidade do router.
 */
export async function patchEditalRowLinks(
  userId: number,
  links: Array<{ rowId: string; topicIds: number[] }>,
): Promise<number> {
  if (!Array.isArray(links) || links.length === 0) return 0;
  const db = readDatabase();
  const user = db.users.find((u) => u.id === userId);
  const settings = (user?.settings || {}) as Record<string, any>;
  const exams = Array.isArray(settings.exams) ? settings.exams : [];
  const activeId =
    exams.find((exam: any) => exam.id === settings.activeExamId)?.id ??
    exams[0]?.id;
  const byId = new Map(links.map((link) => [link.rowId, link.topicIds || []]));
  let changed = 0;

  const patchList = (rows: EditalRow[]): EditalRow[] =>
    rows.map((row) => {
      if (!byId.has(row.id)) return row;
      changed += 1;
      return {
        ...row,
        topicIds: Array.from(
          new Set(byId.get(row.id)!.filter((id) => Number.isFinite(id))),
        ),
      };
    });

  if (activeId && exams.length > 0) {
    const index = exams.findIndex((exam: any) => exam.id === activeId);
    const rows: EditalRow[] = Array.isArray(exams[index]?.editalRows)
      ? exams[index].editalRows
      : [];
    const nextExams = [...exams];
    nextExams[index] = { ...nextExams[index], editalRows: patchList(rows) };
    user!.settings.exams = nextExams;
  } else if (Array.isArray(settings.editalRows)) {
    user!.settings.editalRows = patchList(settings.editalRows);
  }

  writeDatabase(db);
  return changed;
}

function shortText(value: string | undefined, max = 400): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Um flashcard por erro do Caderno de Erros: frente = assertiva curta;
 * verso = resposta correta + resolução. Sem IA (usa os campos existentes) e
 * sem duplicar: o card guarda `sourceErrorId`.
 */
export async function generateFlashcardsFromErrors(
  userId: number,
  errorIds?: number[],
): Promise<{ created: Flashcard[]; skipped: number; total: number }> {
  const db = readDatabase();
  const errors = (db.questionErrors || []).filter(
    (error) =>
      error.userId === userId &&
      (!errorIds || errorIds.length === 0 || errorIds.includes(error.id)),
  );
  const already = new Set(
    (db.flashcards || [])
      .filter((card) => card.userId === userId && card.sourceErrorId)
      .map((card) => card.sourceErrorId),
  );

  const created: Flashcard[] = [];
  let skipped = 0;
  const today = localDayISO();

  // v6.9.11 (B6/4.10): a causa dominante da disciplina vem primeiro no deck.
  const causeCounts = new Map<string, Record<string, number>>();
  for (const error of db.questionErrors) {
    if (error.userId !== userId || !error.cause) continue;
    const key = String(error.disciplineId || 0);
    const counts = causeCounts.get(key) || {};
    counts[error.cause] = (counts[error.cause] || 0) + 1;
    causeCounts.set(key, counts);
  }
  const dominantCause = (disciplineId: number): string | null => {
    const counts = causeCounts.get(String(disciplineId || 0));
    if (!counts) return null;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return top && top[1] > 0 ? top[0] : null;
  };
  const CAUSE_LABELS: Record<string, string> = {
    conceito: "conceito",
    literalidade: "literalidade",
    leitura: "leitura do enunciado",
    desatencao: "desatenção",
    banca: "estilo da banca",
  };
  const ordered = [...errors].sort((a, b) => {
    const dominantA = dominantCause(a.disciplineId);
    const dominantB = dominantCause(b.disciplineId);
    const priorityA = a.cause && a.cause === dominantA ? 0 : 1;
    const priorityB = b.cause && b.cause === dominantB ? 0 : 1;
    if (priorityA !== priorityB) return priorityA - priorityB;
    return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
  });

  for (const error of ordered) {
    if (already.has(error.id)) {
      skipped += 1;
      continue;
    }
    const front = shortText(error.statement, 400) || `Erro #${error.id}`;
    const answerParts: string[] = [];
    if (error.cause)
      answerParts.push(`Causa: ${CAUSE_LABELS[error.cause] || error.cause}`);
    if (error.correctAnswer)
      answerParts.push(`Resposta correta: ${error.correctAnswer}`);
    if (error.userAnswer) answerParts.push(`Você marcou: ${error.userAnswer}`);
    const explanation =
      error.resolution || error.supportText || error.aiAnalysis;
    if (explanation) answerParts.push(shortText(explanation, 900));
    if (error.explanation)
      answerParts.push(`Sua explicação: ${shortText(error.explanation, 400)}`);
    const back =
      answerParts.join(String.fromCharCode(10, 10)) ||
      "Reveja o enunciado e a resolução.";

    db.counters.flashcards++;
    const card: Flashcard = {
      id: db.counters.flashcards,
      userId,
      disciplineId: error.disciplineId,
      topicId: error.topicId,
      front,
      back,
      interval: 1,
      easeFactor: 2.5,
      repetitions: 0,
      // v6.9.11 (B6/4.10): o deck de erros respeita o gap mínimo de 3 dias.
      nextReviewDate: addLocalDays(today, MIN_RECALL_GAP_DAYS),
      sourceErrorId: error.id,
      createdAt: now(),
      updatedAt: now(),
    };
    db.flashcards.push(card);
    created.push(card);
    already.add(error.id);
  }

  if (created.length > 0) writeDatabase(db);
  return { created, skipped, total: errors.length };
}

/**
 * Monta o deck "Lei seca" a partir do material do próprio aluno.
 *
 * Idempotente: um cartão por `sourceErrorId` / `noteId` / `sourceNoteKey`.
 * Nada é inventado — cartão sem origem não é criado.
 */
export async function buildLeiSecaDeck(
  userId: number,
  topicIds?: number[],
): Promise<{
  created: Flashcard[];
  skipped: number;
  candidates: ReturnType<typeof buildLeiSecaCards>["candidates"];
  total: number;
}> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  const disciplines = (db.disciplines || []).filter(
    (item) => item.userId === userId,
  );
  const topics = (db.topics || []).filter((item) => item.userId === userId);
  const errors = (db.questionErrors || []).filter(
    (item) => item.userId === userId,
  );
  const notes = (db.notes || []).filter((item) => item.userId === userId);

  const { cards, candidates } = buildLeiSecaCards({
    disciplines,
    topics,
    errors,
    notes,
    topicIds,
  });

  const existing = new Set<string>();
  for (const card of db.flashcards || []) {
    if (card.userId !== userId) continue;
    if (card.sourceErrorId) existing.add(`err:${card.sourceErrorId}`);
    if (card.noteId) existing.add(`note:${card.noteId}`);
    if (card.sourceNoteKey) existing.add(`key:${card.sourceNoteKey}`);
  }

  const today = localDayISO();
  const created: Flashcard[] = [];
  let skipped = 0;
  for (const draft of cards) {
    const key = draft.sourceErrorId
      ? `err:${draft.sourceErrorId}`
      : draft.noteId
        ? `note:${draft.noteId}`
        : draft.sourceNoteKey
          ? `key:${draft.sourceNoteKey}`
          : "";
    if (!key) {
      skipped += 1;
      continue;
    }
    if (existing.has(key)) {
      skipped += 1;
      continue;
    }
    db.counters.flashcards++;
    const card: Flashcard = {
      id: db.counters.flashcards,
      userId,
      disciplineId: draft.disciplineId,
      topicId: draft.topicId,
      noteId: draft.noteId,
      front: draft.front,
      back: draft.back,
      interval: 1,
      easeFactor: 2.5,
      repetitions: 0,
      nextReviewDate: today,
      deck: LEI_SECA_DECK,
      sourceErrorId: draft.sourceErrorId,
      sourceNoteKey: draft.sourceNoteKey,
      createdAt: now(),
      updatedAt: now(),
    };
    db.flashcards.push(card);
    created.push(card);
    existing.add(key);
  }

  if (created.length > 0) {
    if (user) {
      pushStudyEvent(user, {
        id: `lei-seca-${Date.now()}`,
        type: "lesson",
        occurredAt: now(),
        title: `Lei seca: ${created.length} cartão(ões) montado(s)`,
        detail: `Origem: ${created.length} do seu próprio material (erros e notas).`,
        source: "lei-seca",
      });
    }
    writeDatabase(db);
  }

  return { created, skipped, candidates, total: cards.length };
}

/** Cartões de hoje do deck Lei seca, respeitando a meta diária. */
export async function getLeiSecaToday(userId: number): Promise<{
  cards: Flashcard[];
  total: number;
  dueToday: number;
  cap: number;
  candidates: ReturnType<typeof buildLeiSecaCards>["candidates"];
}> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  const today = localDayISO();
  const cards = (db.flashcards || []).filter((card) => card.userId === userId);
  const summary = summarizeLeiSecaDeck(cards as any, today, undefined);
  const cap = resolveDailyCap(user?.settings?.leiSecaDailyCap ?? summary.cap);
  const batch = selectLeiSecaToday(cards as any, today, cap) as Flashcard[];
  const { candidates } = buildLeiSecaCards({
    disciplines: (db.disciplines || []).filter(
      (item) => item.userId === userId,
    ),
    topics: (db.topics || []).filter((item) => item.userId === userId),
    errors: (db.questionErrors || []).filter((item) => item.userId === userId),
    notes: (db.notes || []).filter((item) => item.userId === userId),
  });
  return {
    cards: batch,
    total: summary.total,
    dueToday: summary.dueToday,
    cap,
    candidates,
  };
}

export interface DisciplineConsolidationPreview {
  groups: Array<{
    key: string;
    targetId: number;
    targetName: string;
    targetQuestions: number;
    sources: Array<{
      id: number;
      name: string;
      questions: number;
      topics: number;
    }>;
    topics: number;
    questions: number;
  }>;
  disciplinesBefore: number;
  disciplinesAfter: number;
  totalTopics: number;
  questionsMoved: number;
}

/** Prévia (nada é escrito): origem → destino, tópicos e questões afetados. */
export async function previewDisciplineConsolidation(
  userId: number,
): Promise<DisciplineConsolidationPreview> {
  const db = readDatabase();
  const disciplines = (db.disciplines || []).filter(
    (item) => item.userId === userId,
  );
  const topics = (db.topics || []).filter((item) => item.userId === userId);
  const overview = summarizeDuplicates(disciplines);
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
 * Consolida todos os grupos duplicados de uma vez, reutilizando
 * `mergeDisciplines` (que já faz backup por mescla e funde tópicos homônimos).
 *
 * Idempotente: sem duplicadas, devolve `consolidated: 0` e não escreve nada.
 */
export async function consolidateDuplicateDisciplines(userId: number): Promise<{
  consolidated: number;
  sourcesAbsorbed: number;
  disciplinesBefore: number;
  disciplinesAfter: number;
  questionsBefore: number;
  questionsAfter: number;
  details: Array<{
    targetName: string;
    merged: Array<{ name: string; questions: number }>;
  }>;
}> {
  const before = await previewDisciplineConsolidation(userId);
  const questionsBefore = (await getDisciplinesByUser(userId)).reduce(
    (sum, discipline) =>
      sum + (Number(discipline.performance?.questionsResolved) || 0),
    0,
  );

  const details: Array<{
    targetName: string;
    merged: Array<{ name: string; questions: number }>;
  }> = [];

  for (const group of before.groups) {
    const merged: Array<{ name: string; questions: number }> = [];
    for (const source of group.sources) {
      await mergeDisciplines(userId, source.id, group.targetId);
      merged.push({ name: source.name, questions: source.questions });
    }
    details.push({ targetName: group.targetName, merged });
  }

  const disciplinesAfterList = await getDisciplinesByUser(userId);
  const questionsAfter = disciplinesAfterList.reduce(
    (sum, discipline) =>
      sum + (Number(discipline.performance?.questionsResolved) || 0),
    0,
  );

  if (details.length > 0) {
    const db = readDatabase();
    const user = db.users.find((item) => item.id === userId);
    if (user) {
      pushStudyEvent(user, {
        id: `consolidacao-${Date.now()}`,
        type: "session",
        occurredAt: now(),
        title: `Consolidação: ${before.groups.length} grupo(s) de disciplinas duplicadas`,
        detail: `${before.disciplinesBefore} → ${before.disciplinesAfter} disciplinas · ${before.questionsMoved} questões somadas. ${details
          .map(
            (item) =>
              `${item.merged.map((m) => m.name).join(", ")} → ${item.targetName}`,
          )
          .join(" | ")}`,
        source: "consolidacao",
      });
      writeDatabase(db);
    }
  }

  return {
    consolidated: details.length,
    sourcesAbsorbed: details.reduce((sum, item) => sum + item.merged.length, 0),
    disciplinesBefore: before.disciplinesBefore,
    disciplinesAfter: disciplinesAfterList.length,
    questionsBefore,
    questionsAfter,
    details,
  };
}

// v6.9.11 — SOE implacável (A1, A2, B1, B4)

type TopicMasteryRecord = NonNullable<UserSettings["topicMastery"]>[string];

function ensureUserSettings(user: User): UserSettings {
  if (!user.settings) user.settings = {} as UserSettings;
  return user.settings;
}

/**
 * Recalls do tópico a partir do histórico canônico de tentativas.
 * Pré-teste NUNCA conta como recuperação (é linha de base, não medida).
 */
function recallsForTopic(
  db: Database,
  userId: number,
  topicId: number,
): Recall[] {
  return (db.questionAttempts || [])
    .filter(
      (attempt) =>
        attempt.topicId === topicId &&
        ownsAttempt(db, attempt, userId) &&
        attempt.context !== "pretest" &&
        attempt.correct === true,
    )
    .map((attempt) => ({
      day: localDayFrom(attempt.createdAt) || "",
      correct: true as const,
      fresh: Boolean(attempt.fresh),
    }))
    .filter((recall) => Boolean(recall.day));
}

function writeTopicMastery(
  user: User,
  topicId: number,
  recalls: Recall[],
): TopicMasteryRecord {
  const settings = ensureUserSettings(user);
  const mastery = settings.topicMastery || {};
  const previous = mastery[String(topicId)];
  const result = masteryFromRecalls(recalls);
  const record: TopicMasteryRecord = {
    recalls,
    level: result.level,
    reason: result.reason,
    updatedAt: now(),
    masteredAt:
      result.level === 4
        ? previous?.masteredAt || now()
        : previous?.masteredAt && result.level >= 3
          ? previous.masteredAt
          : undefined,
  };
  settings.topicMastery = { ...mastery, [String(topicId)]: record };
  return record;
}

/** Recalcula o selo de domínio do tópico a partir das tentativas. */
export function refreshTopicMastery(
  userId: number,
  topicId: number,
): TopicMasteryRecord | null {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  if (!user || !topicId) return null;
  const record = writeTopicMastery(
    user,
    topicId,
    recallsForTopic(db, userId, topicId),
  );
  writeDatabase(db);
  return record;
}

/** Adiciona uma recuperação (ex.: revisão concluída) e recalcula o selo. */
function addMasteryRecallInDb(
  db: Database,
  user: User,
  topicId: number,
  day: string,
  fresh: boolean,
): void {
  const recalls = recallsForTopic(db, user.id, topicId);
  const alreadyCounted = recalls.some(
    (recall) => recall.day === day && recall.fresh === fresh,
  );
  if (!alreadyCounted) recalls.push({ day, correct: true, fresh });
  writeTopicMastery(user, topicId, recalls);
}

/**
 * Cartão corretivo de hipercorreção: erro declarado com CERTEZA vira flashcard
 * imediato e recall no dia seguinte (Butterfield & Metcalfe, 2006).
 */
function ensureHypercorrectionCardInDb(
  db: Database,
  userId: number,
  attempt: QuestionAttempt,
): Flashcard | null {
  if (attempt.context === "pretest") return null;
  if (
    !shouldHypercorrect({
      confidence: attempt.confidence ?? null,
      correct: attempt.correct,
    })
  ) {
    return null;
  }
  if (!Array.isArray(db.flashcards)) db.flashcards = [];
  const existing = db.flashcards.find(
    (card) => card.hypercorrectionFromAttemptId === attempt.id,
  );
  if (existing) return existing;

  const topic = attempt.topicId
    ? db.topics.find((item) => item.id === attempt.topicId)
    : undefined;
  const disciplineId = attempt.disciplineId ?? topic?.disciplineId ?? 0;
  const snippet = String((attempt as any).statementSnippet || "").trim();
  const correctLetter = String(
    (attempt as any).correctAnswerLetter || "",
  ).trim();
  db.counters.flashcards = (db.counters.flashcards || 0) + 1;
  const card: Flashcard = {
    id: db.counters.flashcards,
    userId,
    disciplineId,
    topicId: topic?.id,
    front:
      `Corrigir agora: ${snippet || topic?.name || "questão marcada com certeza"}`.slice(
        0,
        280,
      ),
    back: [
      correctLetter ? `Gabarito: ${correctLetter}` : null,
      attempt.errorExplanation
        ? `Sua explicação: ${attempt.errorExplanation}`
        : null,
      "Você marcou com CERTEZA e errou: o erro mais corrigível quando há feedback imediato.",
    ]
      .filter(Boolean)
      .join("\n"),
    interval: 1,
    easeFactor: 2.5,
    repetitions: 0,
    nextReviewDate: addLocalDays(localDayISO(), 1),
    archived: false,
    hypercorrection: true,
    hypercorrectionFromAttemptId: attempt.id,
    hypercorrectionRecheckAt: addLocalDays(localDayISO(), 7),
    sourceTopicId: topic?.id,
    createdAt: now(),
    updatedAt: now(),
  };
  db.flashcards.push(card);
  return card;
}

/** Cria (idempotente) o cartão corretivo de uma tentativa. */
export async function ensureHypercorrectionCard(
  userId: number,
  attempt: QuestionAttempt,
): Promise<Flashcard | null> {
  const db = readDatabase();
  const card = ensureHypercorrectionCardInDb(db, userId, attempt);
  if (card) writeDatabase(db);
  return card;
}

function recordPretestBaselineInDb(user: User, attempt: QuestionAttempt): void {
  if (!attempt.topicId) return;
  const settings = ensureUserSettings(user);
  const baseline = settings.pretestBaseline || {};
  const key = String(attempt.topicId);
  const previous = baseline[key] || {
    sample: 0,
    correct: 0,
    accuracy: 0,
    updatedAt: now(),
  };
  const sample = previous.sample + (attempt.answered ? 1 : 0);
  const correct = previous.correct + (attempt.correct ? 1 : 0);
  baseline[key] = {
    sample,
    correct,
    accuracy: sample > 0 ? Math.round((correct / sample) * 100) : 0,
    updatedAt: now(),
  };
  settings.pretestBaseline = baseline;
}

/**
 * Pré-teste (v6.9.11, B1/4.4): 5 questões do banco de erros do tópico.
 * Sem banco local o router tenta a IA; sem banco e sem IA devolve 0 — nunca
 * um erro na cara do aluno.
 */
export interface PretestQuestion {
  id: string;
  questionId?: string;
  statement: string;
  alternatives: Array<{ letter: string; text: string }>;
  correctAnswer?: string;
  banca?: string;
  topicId: number;
  disciplineId: number;
  source: "bank" | "ai";
}

export async function startPretest(
  userId: number,
  topicId: number,
): Promise<{
  available: number;
  questions: PretestQuestion[];
  source: "bank" | "ai" | "none";
  topicName: string | null;
}> {
  const db = readDatabase();
  const topic = db.topics.find(
    (item) => item.id === topicId && item.userId === userId,
  );
  if (!topic) throw new Error("Tópico não encontrado.");
  const errors = db.questionErrors
    .filter(
      (error) =>
        error.userId === userId &&
        error.topicId === topicId &&
        String(error.statement || "").trim().length > 0 &&
        Array.isArray(error.alternatives) &&
        error.alternatives.length >= 2,
    )
    .slice(-5);

  const questions: PretestQuestion[] = errors.map((error) => ({
    id: `pretest-${error.id}`,
    questionId: error.questionId,
    statement: error.statement,
    alternatives: error.alternatives,
    correctAnswer: error.correctAnswer,
    banca: error.banca,
    topicId,
    disciplineId: error.disciplineId || topic.disciplineId,
    source: "bank",
  }));

  return {
    available: questions.length,
    questions,
    source: questions.length > 0 ? "bank" : "none",
    topicName: topic.name,
  };
}

/** Registra a previsão antes do bloco e fecha com o obtido (B4/4.7). */
export async function savePrediction(
  userId: number,
  input: {
    id?: string;
    /** v6.9.15 (A): forecast (antes) | jol (depois de corrigir). */
    kind?: "forecast" | "jol";
    predictedPct: number;
    actualPct?: number;
    questions?: number;
    topicId?: number | null;
    disciplineId?: number | null;
    source?: string;
  },
): Promise<NonNullable<UserSettings["accuracyPredictions"]>[number]> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  const settings = ensureUserSettings(user);
  const list = Array.isArray(settings.accuracyPredictions)
    ? [...settings.accuracyPredictions]
    : [];
  const predictedPct = Math.max(
    0,
    Math.min(100, Math.round(Number(input.predictedPct) || 0)),
  );
  const actualPct =
    input.actualPct === undefined || input.actualPct === null
      ? undefined
      : Math.max(0, Math.min(100, Math.round(Number(input.actualPct))));

  const existingIndex = input.id
    ? list.findIndex((item) => item.id === input.id)
    : -1;
  if (existingIndex >= 0) {
    list[existingIndex] = {
      ...list[existingIndex],
      // O tipo do julgamento não muda ao fechar o bloco: uma previsão antes
      // nunca vira julgamento depois (e vice-versa).
      kind: list[existingIndex].kind ?? input.kind,
      predictedPct,
      actualPct: actualPct ?? list[existingIndex].actualPct,
      questions: input.questions ?? list[existingIndex].questions,
      finishedAt:
        actualPct !== undefined ? now() : list[existingIndex].finishedAt,
    };
    settings.accuracyPredictions = list;
    writeDatabase(db);
    return list[existingIndex];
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
  settings.accuracyPredictions = [...list, record].slice(-300);
  writeDatabase(db);
  return record;
}

/**
 * Guard de espaçamento (v6.9.11, A1/4.2).
 *
 * ÚNICA forma de reagendar revisão por espaçamento: backup antes, evento no
 * ledger, idempotente. Nunca cria/apaga revisão, nunca altera o 25/50.
 */
export async function applySpacingGuard(
  userId: number,
  opts?: { today?: string; minGapDays?: number },
): Promise<{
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
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  const today = normalizeLocalDay(opts?.today) || localDayISO();
  const minGapDays = Math.max(
    1,
    Math.trunc(Number(opts?.minGapDays) || MIN_RECALL_GAP_DAYS),
  );
  const revisions = db.revisions
    .filter((revision) => revision.userId === userId)
    .map((revision) => ({
      id: revision.id,
      topicId: revision.topicId,
      scheduledDate: revision.scheduledDate,
      completed: revision.completed,
      completedAt: revision.completedAt,
      ignored: revision.ignored,
    }));
  const fixes = planSpacingFixes({ revisions, today, minGapDays });
  if (fixes.length === 0) {
    return { moved: 0, minGapDays, backup: null, fixes: [] };
  }

  const backup = backupJsonPayload(getDataDir(), "spacing-guard", db);
  const stamp = now();
  for (const fix of fixes) {
    const revision = db.revisions.find(
      (item) => item.id === fix.id && item.userId === userId,
    );
    if (!revision) continue;
    revision.scheduledDate = fix.to;
    revision.updatedAt = stamp;
  }
  pushStudyEvent(user, {
    id: `spacing-guard-${userId}-${today}`,
    type: "spacing",
    occurredAt: stamp,
    title: `Espaçamento corrigido: ${fixes.length} revisão(ões)`,
    detail: `${fixes.length} movida(s) para respeitar ${minGapDays} dia(s) entre recuperações.`,
    source: "spacing-guard",
  });
  writeDatabase(db);
  return { moved: fixes.length, minGapDays, backup, fixes };
}

// v6.9.11 — causas do erro (B6) e micro-recuperações do leitor (B7)

export type ErrorCause =
  | "conceito"
  | "literalidade"
  | "leitura"
  | "desatencao"
  | "banca" | "tempo" | "chute";

export const ERROR_CAUSES: ErrorCause[] = [
  "conceito",
  "literalidade",
  "leitura",
  "desatencao",
  "banca",
  "tempo",
  "chute",
];

/** Classificação da causa em 1 toque — com backup e recálculo do resumo. */
export async function setQuestionErrorCause(
  userId: number,
  errorId: number,
  cause: ErrorCause,
): Promise<{ success: boolean; changed: boolean; backup: string | null }> {
  const db = readDatabase();
  const error = db.questionErrors.find(
    (item) => item.id === errorId && item.userId === userId,
  );
  if (!error) return { success: false, changed: false, backup: null };
  if (error.cause === cause) {
    return { success: true, changed: false, backup: null };
  }
  const backup = backupJsonPayload(getDataDir(), "causa-erro", db);
  error.cause = cause;
  error.causeUpdatedAt = now();
  const user = db.users.find((item) => item.id === userId);
  if (user) {
    const settings = ensureUserSettings(user);
    const summary = settings.errorCauseByDiscipline || {};
    const key = String(error.disciplineId || 0);
    // Conta a distribuição a partir do estado atual (idempotente).
    const counts = {
      conceito: 0,
      literalidade: 0,
      leitura: 0,
      desatencao: 0,
      banca: 0,
      tempo: 0,
      chute: 0,
    };
    for (const item of db.questionErrors) {
      if (item.userId !== userId) continue;
      if ((item.disciplineId || 0) !== (error.disciplineId || 0)) continue;
      if (item.cause) counts[item.cause] += 1;
    }
    settings.errorCauseByDiscipline = { ...summary, [key]: counts };
  }
  writeDatabase(db);
  return { success: true, changed: true, backup };
}

/** Transição do caderno vivo (estado/re-teste), mesma regra do Dexie. */
export async function setQuestionErrorReviewState(
  userId: number,
  errorId: number,
  action: QuestionErrorReviewAction,
): Promise<{ success: boolean; error: QuestionError | null }> {
  const db = readDatabase();
  const error = db.questionErrors.find(
    (item) => item.id === errorId && item.userId === userId,
  );
  if (!error) return { success: false, error: null };
  Object.assign(error, transitionQuestionErrorReview(error, action));
  if (action === "errei") error.lastWrongAt = error.lastRetestAt ?? now();
  writeDatabase(db);
  return { success: true, error: sanitizeQuestionErrorData(error) };
}

/** Uso de intervenção de 1 toque no erro, mesma regra do Dexie. */
export async function recordQuestionErrorIntervention(
  userId: number,
  errorId: number,
  kind: ErrorInterventionUse["kind"],
): Promise<{ success: boolean; error: QuestionError | null }> {
  const db = readDatabase();
  const error = db.questionErrors.find(
    (item) => item.id === errorId && item.userId === userId,
  );
  if (!error) return { success: false, error: null };
  Object.assign(error, recordErrorInterventionUse(error, kind));
  writeDatabase(db);
  return { success: true, error: sanitizeQuestionErrorData(error) };
}

export interface ErrorCauseSummaryRow {
  disciplineId: number;
  disciplineName: string;
  total: number;
  classified: number;
  dominant: ErrorCause | null;
  counts: Record<ErrorCause, number>;
}

/** Distribuição de causas por disciplina (a UI ordena o deck por ela). */
export async function getErrorCauseSummary(
  userId: number,
): Promise<{ rows: ErrorCauseSummaryRow[] }> {
  const db = readDatabase();
  return summarizeCauses(
    db.questionErrors.filter((error) => error.userId === userId),
    db.disciplines.filter((discipline) => discipline.userId === userId),
  );
}

/** v6.9.11 (B7/4.11): salva a micro-recuperação de uma seção do leitor. */
export async function saveSectionRecall(
  userId: number,
  input: {
    docId: string;
    sectionIndex: number;
    sectionTitle?: string;
    question: string;
    answer?: string;
    selfRated?: "acertei" | "nao_soube";
  },
): Promise<NonNullable<UserSettings["sectionRecalls"]>[number]> {
  const db = readDatabase();
  const user = db.users.find((item) => item.id === userId);
  if (!user) throw new Error("Usuário não encontrado.");
  const settings = ensureUserSettings(user);
  const list = Array.isArray(settings.sectionRecalls)
    ? [...settings.sectionRecalls]
    : [];
  const record = {
    docId: String(input.docId),
    sectionIndex: Math.max(0, Math.trunc(input.sectionIndex)),
    sectionTitle: input.sectionTitle,
    question: String(input.question).slice(0, 500),
    answer: input.answer ? String(input.answer).slice(0, 1000) : undefined,
    selfRated: input.selfRated,
    createdAt: now(),
  };
  const index = list.findIndex(
    (item) =>
      item.docId === record.docId && item.sectionIndex === record.sectionIndex,
  );
  if (index >= 0) list[index] = record;
  else list.push(record);
  settings.sectionRecalls = list.slice(-500);
  writeDatabase(db);
  return record;
}

export async function getSectionRecalls(
  userId: number,
  docId: string,
): Promise<NonNullable<UserSettings["sectionRecalls"]>> {
  const settings = await getUserSettings(userId);
  return (settings?.sectionRecalls || []).filter(
    (item) => item.docId === String(docId),
  );
}
