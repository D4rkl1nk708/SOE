import { changeAttemptCounters } from "./attemptCorrections";
import type { QuestionAttempt, Topic } from "./types";
import { mergeStudyContinuity } from "./studyContinuity";
/**
 * Smart Database Merge Engine for SOE
 * Unifies records from two devices (PC and Mobile) with:
 * - Entity deduplication and canonical matching (Disciplines, Topics, QuestionErrors, Revisions, etc.)
 * - Automatic resolution of question volume discrepancies (higher volume preserved)
 * - Error questions unified with fingerprint hashing
 * - Safe ID remapping and counter normalization
 */

import { preferredMentorProgress } from "./mentorEpisode";
import { localDayFrom } from "./localDay";
import { mergeMentorReactions } from "./mentorReactions";
import { migrateLegacyBrowserData } from "./legacyBrowserData";
import { attemptEffects, reviewFromAttempts } from "./attemptEffects";
import { masteryFromRecalls } from "./mastery";
import {
  lastWrongAt,
  mergeQuestionErrorReview,
  sameQuestionError,
} from "./errorNotebook";
import { recordStatementSignatures } from "./officialExamImport";
import { deriveStudyStreakFromData } from "./studyStreak";
import {
  DATABASE_ARRAY_COLLECTION_SET,
  MAX_QUESTION_ATTEMPTS,
  counterFloor,
} from "./databaseCollections";
import {
  ensureBySource,
  hasBySource,
  mergeBySource,
  totalsFromBySource,
} from "./questionPerformance";

export const normalizeString = (s: string | null | undefined): string => {
  if (!s) return "";
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
};

/**
 * Entrada do merge: qualquer coleção pode faltar (export antigo).
 * O resultado (`MergedDatabase`) sempre traz todas as coleções.
 */
export interface Database {
  users: any[];
  disciplines: any[];
  topics: any[];
  revisions: any[];
  mockExams?: any[];
  notes?: any[];
  flashcards?: any[];
  questionErrors?: any[];
  essays?: any[];
  browserSnapshots?: any[];
  cadernosBrowser?: Record<string, any>;
  subjectiveAnswers?: any[];
  conceptConfusions?: any[];
  extraCollections?: any[];
  questionAttempts?: any[];
  questionBookmarks?: any[];
  questionReviewState?: any[];
  questionSets?: any[];
  mentorThread?: any[];
  mentorMessage?: any[];
  mentorFact?: any[];
  mentorAgenda?: any[];
  mentorTurn?: any[];
  mentorOpportunity?: any[];
  studentFact?: any[];
  mentorFinding?: any[];
  aiKeyStat?: any[];
  mentorSessions?: any[];
  counters: Record<string, number>;
  [key: string]: any;
}

export interface MergedDatabase extends Database {
  mockExams: any[];
  notes: any[];
  flashcards: any[];
  questionErrors: any[];
  essays: any[];
  browserSnapshots: any[];
  cadernosBrowser: Record<string, any>;
  subjectiveAnswers: any[];
  conceptConfusions: any[];
  extraCollections: any[];
  questionAttempts: any[];
  questionBookmarks: any[];
  questionReviewState: any[];
  questionSets: any[];
  mentorThread: any[];
  mentorMessage: any[];
  mentorFact: any[];
  mentorAgenda: any[];
  mentorTurn: any[];
  mentorOpportunity: any[];
  studentFact: any[];
  mentorFinding: any[];
  aiKeyStat: any[];
  mentorSessions: any[];
}

export interface MergeReport {
  disciplinesCount: number;
  topicsCount: number;
  questionErrorsCount: number;
  revisionsCount: number;
  totalQuestionsResolved: number;
  overlapDisciplines: number;
  overlapTopics: number;
  overlapErrors: number;
  overlapDetails: Array<{ type: string; name: string }>;
}

const nowIso = () => new Date().toISOString();

/**
 * Creates a unique fingerprint hash for a question error.
 */
export function getQuestionErrorKey(
  qe: any,
  canonicalDiscId: number,
  canonicalTopId: number,
): string {
  if (qe.questionId && String(qe.questionId).trim()) {
    return "qid:" + String(qe.questionId).trim().toLowerCase();
  }
  const cleanStmt = normalizeString(qe.statement || "").slice(0, 120);
  return `stmt:${canonicalDiscId}::${canonicalTopId}::${cleanStmt}`;
}

export function smartMergeDatabases(
  dbA: Database | null | undefined,
  dbB: Database | null | undefined,
  targetUserId?: number,
): MergedDatabase {
  // Export antigo (antes da renomeação para "Browser") entra pelas chaves
  // novas; o resultado do merge só carrega os nomes novos.
  migrateLegacyBrowserData(dbA);
  migrateLegacyBrowserData(dbB);
  const safeA: Database =
    dbA && typeof dbA === "object"
      ? dbA
      : { users: [], disciplines: [], topics: [], revisions: [], counters: {} };
  const safeB: Database =
    dbB && typeof dbB === "object"
      ? dbB
      : { users: [], disciplines: [], topics: [], revisions: [], counters: {} };

  const userA =
    Array.isArray(safeA.users) && safeA.users.length > 0
      ? safeA.users[0]
      : null;
  const userB =
    Array.isArray(safeB.users) && safeB.users.length > 0
      ? safeB.users[0]
      : null;
  const effectiveUserId = targetUserId || userA?.id || userB?.id || 1;

  const settingsA = (userA?.settings as Record<string, any>) || {};
  const settingsB = (userB?.settings as Record<string, any>) || {};

  const sideAttempts = (db: Database, settings: Record<string, any>) => {
    const map = new Map<string, QuestionAttempt>();
    for (const attempt of [
      ...(Array.isArray(db.questionAttempts) ? db.questionAttempts : []),
      ...(Array.isArray(settings.questionAttempts) ? settings.questionAttempts : []),
    ]) {
      if (attempt?.id && (!map.has(attempt.id) || (attempt.correction?.at ?? "") > (map.get(attempt.id)?.correction?.at ?? "")))
        map.set(attempt.id, attempt);
    }
    return map;
  };
  const attemptsA = sideAttempts(safeA, settingsA);
  const attemptsB = sideAttempts(safeB, settingsB);
  const editedIds = new Set([...attemptsA.values(), ...attemptsB.values()].filter(a => a.correction).map(a => a.id));
  function correctionBaseline(db: Database, attempts: Map<string, QuestionAttempt>) {
    if (!editedIds.size) return db.topics;
    const topics = db.topics.map(topic => ({ ...topic }));
    const byId = new Map<number, Topic>(topics.map(topic => [topic.id, topic]));
    for (const id of editedIds) {
      const entry = attempts.get(id);
      if (entry?.topicId != null) {
        const topic = byId.get(entry.topicId);
        if (topic && (entry.userId == null || topic.userId === entry.userId)) changeAttemptCounters(topic, entry, -1);
      }
    }
    return topics;
  }

  const examsA = Array.isArray(settingsA.exams) ? settingsA.exams : [];
  const examsB = Array.isArray(settingsB.exams) ? settingsB.exams : [];
  const examMap = new Map<string, any>();
  for (const ex of [...examsA, ...examsB]) {
    const k = ex.id || normalizeString(ex.name);
    if (k && !examMap.has(k)) examMap.set(k, ex);
  }

  const streakA = settingsA.studyStreak || {
    current: 0,
    best: 0,
    lastStudyDate: null,
  };
  const streakB = settingsB.studyStreak || {
    current: 0,
    best: 0,
    lastStudyDate: null,
  };
  // Logs de atividade dos dois aparelhos se unem (dedupe por id/conteúdo):
  // sem isso o merge apagava dias de estudo do outro lado e a sequência
  // derivada nascia menor que a real.
  const mergeActivityList = (a: any, b: any) => {
    const map = new Map<string, any>();
    for (const row of [
      ...(Array.isArray(a) ? a : []),
      ...(Array.isArray(b) ? b : []),
    ]) {
      if (!row || typeof row !== "object") continue;
      const key = row.id ? `id:${row.id}` : JSON.stringify(row);
      if (!map.has(key)) map.set(key, row);
    }
    return [...map.values()];
  };
  const sessionLog = new Map<string, any>();
  for (const row of mergeActivityList(settingsA.studySessionLog, settingsB.studySessionLog)) {
    const key = row.startedAt ? JSON.stringify([row.startedAt, row.blockId, row.topicName]) : JSON.stringify(row);
    const previous = sessionLog.get(key);
    if (!previous || (row.attemptsEditedAt ?? "") > (previous.attemptsEditedAt ?? "")) sessionLog.set(key, row);
  }
  const mergedStudySessionLog = [...sessionLog.values()].slice(-500);
  const recallBySection = new Map<string, any>();
  for (const recall of [
    ...(Array.isArray(settingsA.sectionRecalls)
      ? settingsA.sectionRecalls
      : []),
    ...(Array.isArray(settingsB.sectionRecalls)
      ? settingsB.sectionRecalls
      : []),
  ]) {
    if (!recall?.docId || !Number.isInteger(recall.sectionIndex)) continue;
    const key = `${recall.docId}::${recall.sectionIndex}`;
    const previous = recallBySection.get(key);
    if (!previous || String(recall.createdAt) > String(previous.createdAt))
      recallBySection.set(key, recall);
  }
  const mergedStudyEvents = mergeActivityList(
    settingsA.studyEvents,
    settingsB.studyEvents,
  ).slice(-5000);
  const mergedFeedback = mergeActivityList(
    settingsA.mentorProactiveFeedback,
    settingsB.mentorProactiveFeedback,
  )
    .sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")))
    .slice(-100);
  // Sequência derivada da atividade unida; contador guardado só é piso do
  // recorde, nunca fonte do atual.
  const derivedStreak = deriveStudyStreakFromData({
    settings: {
      studySessionLog: mergedStudySessionLog,
      studyEvents: mergedStudyEvents,
      questionAttempts: [
        ...(Array.isArray(settingsA.questionAttempts)
          ? settingsA.questionAttempts
          : []),
        ...(Array.isArray(settingsB.questionAttempts)
          ? settingsB.questionAttempts
          : []),
      ],
      studyStreak: {
        best: Math.max(streakA.best || 0, streakB.best || 0),
      },
    },
    revisions: [...(safeA.revisions ?? []), ...(safeB.revisions ?? [])],
    errors: [...(safeA.questionErrors ?? []), ...(safeB.questionErrors ?? [])],
    topics: [...(safeA.topics ?? []), ...(safeB.topics ?? [])],
    attempts: [
      ...((safeA as any).questionAttempts ?? []),
      ...((safeB as any).questionAttempts ?? []),
    ],
  });
  const mergedStreak = {
    current: derivedStreak.current,
    best: derivedStreak.best,
    lastStudyDate: derivedStreak.lastStudyDate,
  };

  const attemptMap = new Map<string, any>();
  for (const attempt of [
    ...(Array.isArray(settingsA.questionAttempts)
      ? settingsA.questionAttempts
      : []),
    ...(Array.isArray(settingsB.questionAttempts)
      ? settingsB.questionAttempts
      : []),
  ]) {
    if (!attempt) continue;
    const key =
      attempt.id ||
      `${attempt.questionId || ""}::${attempt.topicId || ""}::${attempt.createdAt || ""}`;
    if (!attemptMap.has(key)) attemptMap.set(key, attempt);
  }

  const mergedSettings = {
    // A é o banco atual (dispositivo local); B é o recebido. O local vence
    // para não trocar tema, chave de IA, diretório de backup etc. no sync.
    ...settingsB,
    ...settingsA,
    autoBackupDir: settingsA.autoBackupDir,
    autoBackupEnabled: Boolean(
      settingsA.autoBackupDir && settingsA.autoBackupEnabled,
    ),
    // Teto alto (MAX_QUESTION_ATTEMPTS): histórico não some em silêncio.
    questionAttempts: Array.from(attemptMap.values()).slice(
      -MAX_QUESTION_ATTEMPTS,
    ),
    deletedDisciplineNames: Array.from(
      new Set([
        ...(Array.isArray(settingsA.deletedDisciplineNames)
          ? settingsA.deletedDisciplineNames
          : []),
        ...(Array.isArray(settingsB.deletedDisciplineNames)
          ? settingsB.deletedDisciplineNames
          : []),
      ]),
    ),
    exams: Array.from(examMap.values()),
    studyStreak: mergedStreak,
    ...(settingsA.studyContinuity || settingsB.studyContinuity ? {
      studyContinuity: mergeStudyContinuity(settingsA.studyContinuity, settingsB.studyContinuity),
    } : {}),
    studySessionLog: mergedStudySessionLog,
    studyEvents: mergedStudyEvents,
    mentorProactiveFeedback: mergedFeedback,
    sectionRecalls: [...recallBySection.values()]
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(-500),
    editalCycle:
      Array.isArray(settingsA.editalCycle) && settingsA.editalCycle.length > 0
        ? settingsA.editalCycle
        : settingsB.editalCycle || [],
    editalRows:
      Array.isArray(settingsA.editalRows) && settingsA.editalRows.length > 0
        ? settingsA.editalRows
        : settingsB.editalRows || [],
  };

  const primaryUser = {
    id: effectiveUserId,
    openId: userA?.openId || userB?.openId || "local-user",
    name: userA?.name || userB?.name || "Usuário",
    email: userA?.email || userB?.email || "local@estudos.local",
    loginMethod: userA?.loginMethod || userB?.loginMethod || "local",
    role: userA?.role || userB?.role || "admin",
    settings: mergedSettings,
    createdAt: userA?.createdAt || userB?.createdAt || nowIso(),
    updatedAt: nowIso(),
    lastSignedIn: nowIso(),
  };

  const blockedDisciplineNames = new Set(
    ((mergedSettings as any).deletedDisciplineNames || []).map((name: string) =>
      normalizeString(name),
    ),
  );
  const mapDiscIdA = new Map<number, number>();
  const mapDiscIdB = new Map<number, number>();
  const canonicalDisciplines = new Map<string, any>();
  let nextDiscId = 1;

  const processDisciplines = (list: any[], mapTarget: Map<number, number>) => {
    if (!Array.isArray(list)) return;
    for (const d of list) {
      if (!d || !d.name) continue;
      const key = normalizeString(d.name);
      if (!key) continue;
      if (blockedDisciplineNames.has(key)) continue;

      if (!canonicalDisciplines.has(key)) {
        const canonical = {
          id: nextDiscId++,
          userId: effectiveUserId,
          name: d.name.trim(),
          color: d.color || "var(--primary)",
          weight: typeof d.weight === "number" ? d.weight : 1,
          order:
            typeof d.order === "number"
              ? d.order
              : canonicalDisciplines.size + 1,
          studyTimeSeconds: Number(d.studyTimeSeconds) || 0,
          createdAt: d.createdAt || nowIso(),
          updatedAt: d.updatedAt || nowIso(),
        };
        canonicalDisciplines.set(key, canonical);
        mapTarget.set(d.id, canonical.id);
      } else {
        const existing = canonicalDisciplines.get(key)!;
        existing.studyTimeSeconds = Math.max(
          existing.studyTimeSeconds || 0,
          Number(d.studyTimeSeconds) || 0,
        );
        if (d.color && existing.color === "var(--primary)")
          existing.color = d.color;
        if (typeof d.weight === "number" && !existing.weight)
          existing.weight = d.weight;
        if (d.updatedAt && String(d.updatedAt) > String(existing.updatedAt)) {
          existing.updatedAt = d.updatedAt;
          existing.name = d.name.trim();
        }
        mapTarget.set(d.id, existing.id);
      }
    }
  };

  processDisciplines(safeA.disciplines || [], mapDiscIdA);
  processDisciplines(safeB.disciplines || [], mapDiscIdB);

  const mapTopIdA = new Map<number, number>();
  const mapTopIdB = new Map<number, number>();
  const canonicalTopics = new Map<string, any>();
  let nextTopId = 1;

  const processTopics = (
    list: any[],
    discMap: Map<number, number>,
    topMap: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const t of list) {
      if (!t || !t.name) continue;
      const canonicalDiscId =
        discMap.get(t.disciplineId) || discMap.get(Number(t.disciplineId));
      if (!canonicalDiscId) continue;

      const normName = normalizeString(t.name);
      const topKey = `${canonicalDiscId}::${normName}`;

      if (!canonicalTopics.has(topKey)) {
        const p = t.performance ? { ...t.performance } : undefined;
        if (p) {
          if (hasBySource(p)) {
            // Total é derivado dos baldes por fonte.
            const bySource = ensureBySource(p);
            const totals = totalsFromBySource(bySource);
            p.bySource = bySource;
            p.questionsResolved = totals.questionsResolved;
            p.correctCount = totals.correctCount;
            p.errorCount = totals.errorCount;
            p.accuracy = totals.accuracy;
          } else {
            const res = Number(p.questionsResolved) || 0;
            const cor = Number(p.correctCount) || 0;
            const err = Number(p.errorCount) || 0;
            const totalDerived = Math.max(res, cor + err);
            p.questionsResolved = totalDerived;
            p.correctCount = cor;
            p.errorCount = err;
            p.accuracy =
              totalDerived > 0 ? Math.round((cor / totalDerived) * 100) : 0;
          }
        }

        const canonical = {
          id: nextTopId++,
          userId: effectiveUserId,
          disciplineId: canonicalDiscId,
          name: t.name.trim(),
          order: typeof t.order === "number" ? t.order : nextTopId,
          studyDate: t.studyDate || nowIso(),
          notes: t.notes || null,
          studyTimeSeconds: Number(t.studyTimeSeconds) || 0,
          performance: p,
          topicNotes: Array.isArray(t.topicNotes) ? [...t.topicNotes] : [],
          createdAt: t.createdAt || nowIso(),
          updatedAt: t.updatedAt || nowIso(),
        };
        canonicalTopics.set(topKey, canonical);
        topMap.set(t.id, canonical.id);
      } else {
        const existing = canonicalTopics.get(topKey)!;
        existing.studyTimeSeconds = Math.max(
          existing.studyTimeSeconds || 0,
          Number(t.studyTimeSeconds) || 0,
        );

        if (
          t.notes &&
          (!existing.notes || t.notes.length > existing.notes.length)
        ) {
          existing.notes = t.notes;
        }

        if (
          t.studyDate &&
          (!existing.studyDate || t.studyDate < existing.studyDate)
        ) {
          existing.studyDate = t.studyDate;
        }

        // Preserves totals, supports additive merges for offline/independent sessions, and reconciles history
        const curPerf = existing.performance;
        const newPerf = t.performance;

        if (!curPerf && newPerf) {
          existing.performance = { ...newPerf };
        } else if (curPerf && newPerf) {
          const curRes =
            Number(curPerf.questionsResolved) ||
            (Number(curPerf.correctCount) || 0) +
              (Number(curPerf.errorCount) || 0);
          const newRes =
            Number(newPerf.questionsResolved) ||
            (Number(newPerf.correctCount) || 0) +
              (Number(newPerf.errorCount) || 0);
          const curCor = Number(curPerf.correctCount) || 0;
          const newCor = Number(newPerf.correctCount) || 0;
          const curErr = Number(curPerf.errorCount) || 0;
          const newErr = Number(newPerf.errorCount) || 0;

          const mergedHistMap = new Map<string, any>();
          for (const h of curPerf.history || [])
            if (h && h.date) mergedHistMap.set(h.date, h);
          for (const h of newPerf.history || []) {
            if (!h || !h.date) continue;
            if (!mergedHistMap.has(h.date)) {
              mergedHistMap.set(h.date, h);
            } else {
              const prevH = mergedHistMap.get(h.date);
              const maxQ = Math.max(
                prevH.questionsResolved || 0,
                h.questionsResolved || 0,
              );
              const bestAcc =
                maxQ === h.questionsResolved ? h.accuracy : prevH.accuracy;
              mergedHistMap.set(h.date, {
                ...prevH,
                questionsResolved: maxQ,
                accuracy: bestAcc,
              });
            }
          }

          let finalResolved = 0;
          let finalCorrect = 0;
          let finalError = 0;

          const incomingIsNewer =
            Boolean(newPerf.lastImportedAt) &&
            (!curPerf.lastImportedAt ||
              String(newPerf.lastImportedAt) > String(curPerf.lastImportedAt));

          // Case 1: Identical question counts -> keep the snapshot with the
          // best accuracy and keep correct+error === resolved.
          if (curRes === newRes) {
            finalResolved = curRes;
            const curAcc = curRes > 0 ? curCor / curRes : 0;
            const newAcc = newRes > 0 ? newCor / newRes : 0;
            if (newAcc > curAcc) {
              finalCorrect = newCor;
              finalError = newErr;
            } else {
              finalCorrect = curCor;
              finalError = curErr;
            }
          }
          // Case 2: One device is an offline/mobile subset answered independently (e.g. 200 on PC and 10 on Mobile)
          // When the smaller count is significantly smaller (< 20% of the larger) or < 50 questions, ADD them!
          // This handles cases like: 200 on desktop + 10 on mobile = 210 total.
          // Exige lastImportedAt mais novo: sem isso o mesmo payload era somado
          // de novo a cada sync (210 -> 220 -> 230...).
          else if (
            incomingIsNewer &&
            Math.min(curRes, newRes) > 0 &&
            (Math.min(curRes, newRes) < 50 ||
              Math.min(curRes, newRes) < Math.max(curRes, newRes) * 0.2)
          ) {
            const isCurSmaller = curRes < newRes;
            const smallCor = isCurSmaller ? curCor : newCor;
            const smallErr = isCurSmaller ? curErr : newErr;
            const smallRes = isCurSmaller ? curRes : newRes;

            const largeCor = isCurSmaller ? newCor : curCor;
            const largeErr = isCurSmaller ? newErr : curErr;
            const largeRes = isCurSmaller ? newRes : curRes;

            finalResolved = largeRes + smallRes;
            finalCorrect = largeCor + smallCor;
            finalError = largeErr + smallErr;
          }
          // Case 3: Incremental progression (delta sync) -> keep the higher volume
          else {
            const isNewHigher = newRes > curRes;
            finalResolved = isNewHigher ? newRes : curRes;
            finalCorrect = isNewHigher ? newCor : curCor;
            finalError = isNewHigher ? newErr : curErr;
          }

          finalResolved = Math.max(finalResolved, finalCorrect + finalError);
          // Mantém a invariante correta+erros = respondidas.
          finalError = Math.max(0, finalResolved - finalCorrect);

          // Com baldes por fonte em qualquer lado, o total é a soma dos
          // baldes mesclados (max por balde): importação absoluta do
          // Browser num aparelho não engole incrementos da base do outro
          // (plano §2.3). Sem baldes, vale a heurística legada acima e o
          // resultado já nasce semeado no balde browser.
          let mergedBySource;
          if (hasBySource(curPerf) || hasBySource(newPerf)) {
            mergedBySource = mergeBySource(curPerf, newPerf);
            const totals = totalsFromBySource(mergedBySource);
            finalResolved = totals.questionsResolved;
            finalCorrect = totals.correctCount;
            finalError = totals.errorCount;
          } else {
            mergedBySource = ensureBySource({
              correctCount: finalCorrect,
              errorCount: finalError,
            });
          }
          const finalAcc =
            finalResolved > 0
              ? Math.round((finalCorrect / finalResolved) * 100)
              : 0;

          existing.performance = {
            ...curPerf,
            ...newPerf,
            bySource: mergedBySource,
            browserAbsolute: newPerf.browserAbsolute || curPerf.browserAbsolute,
            questionsResolved: finalResolved,
            accuracy: finalAcc,
            correctCount: finalCorrect,
            errorCount: finalError,
            lastImportedAt:
              newPerf.lastImportedAt || curPerf.lastImportedAt || nowIso(),
            history: Array.from(mergedHistMap.values()),
          };
        }

        if (Array.isArray(t.topicNotes)) {
          const notesSet = new Set(existing.topicNotes || []);
          for (const note of t.topicNotes) notesSet.add(note);
          existing.topicNotes = Array.from(notesSet);
        }

        topMap.set(t.id, existing.id);
      }
    }
  };

  processTopics(correctionBaseline(safeA, attemptsA) || [], mapDiscIdA, mapTopIdA);
  processTopics(correctionBaseline(safeB, attemptsB) || [], mapDiscIdB, mapTopIdB);

  // 4. Question Errors (Deduplicated by fingerprint)
  const canonicalErrors = new Map<string, any>();
  let nextErrId = 1;
  const errorRemapA = new Map<number, number>();
  const errorRemapB = new Map<number, number>();

  // Índice por apelidos (qid + assinaturas): a mesma questão errada na
  // base num aparelho e via Browser no outro tem qids diferentes, mas a
  // assinatura do enunciado casa — sem isto o merge duplicava o erro.
  const errorAlias = new Map<string, any>();
  const errorAliasesOf = (qe: any): string[] => {
    const aliases: string[] = [];
    const qid = String(qe.questionId || "")
      .trim()
      .toLowerCase();
    if (qid) aliases.push(`qid:${qid}`);
    for (const signature of recordStatementSignatures(qe)) {
      aliases.push(`sig:${signature}`);
    }
    return aliases;
  };

  const processQuestionErrors = (
    list: any[],
    discMap: Map<number, number>,
    topMap: Map<number, number>,
    ids: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const qe of list) {
      if (!qe) continue;
      const canonicalDiscId =
        discMap.get(qe.disciplineId) ||
        discMap.get(Number(qe.disciplineId)) ||
        0;
      const canonicalTopId =
        topMap.get(qe.topicId) || topMap.get(Number(qe.topicId)) || 0;
      // Erro da base sem disciplina/tópico mapeados (0) sobrevive ao
      // merge com o fallback disciplina/assunto da base; órfão legado de
      // disciplina apagada continua fora, como antes.
      const unmappedBaseError =
        qe.source === "base" || Boolean(qe.bankDisciplina);
      if ((!canonicalDiscId || !canonicalTopId) && !unmappedBaseError) continue;

      const aliases = errorAliasesOf(qe);
      let existing: any;
      for (const alias of aliases) {
        const candidate = errorAlias.get(alias);
        // Apelido de prefixo sozinho não basta: banca/gabarito precisam
        // ser compatíveis (mesma regra do save, shared/errorNotebook).
        if (candidate && sameQuestionError(candidate, qe)) {
          existing = candidate;
          break;
        }
      }
      if (!existing) {
        const key = getQuestionErrorKey(qe, canonicalDiscId, canonicalTopId);
        existing = canonicalErrors.get(key);
        if (!existing) {
          existing = {
            ...qe,
            id: nextErrId++,
            userId: effectiveUserId,
            disciplineId: canonicalDiscId,
            topicId: canonicalTopId,
            statement: qe.statement || "",
            alternatives: Array.isArray(qe.alternatives) ? qe.alternatives : [],
            createdAt: qe.createdAt || nowIso(),
            updatedAt: qe.updatedAt || nowIso(),
          };
          canonicalErrors.set(key, existing);
          ids.set(qe.id, existing.id);
          for (const alias of aliases) errorAlias.set(alias, existing);
          continue;
        }
      }
      for (const alias of aliases) {
        if (!errorAlias.has(alias)) errorAlias.set(alias, existing);
      }
      ids.set(qe.id, existing.id);
      // Mapeamento conhecido de um lado preenche o 0 do outro.
      if (!existing.disciplineId && canonicalDiscId)
        existing.disciplineId = canonicalDiscId;
      if (!existing.topicId && canonicalTopId)
        existing.topicId = canonicalTopId;
      if (qe.aiAnalysis && !existing.aiAnalysis) {
        existing.aiAnalysis = qe.aiAnalysis;
        existing.aiAnalyzedAt = qe.aiAnalyzedAt || nowIso();
      }
      if (qe.aiRevisionTip && !existing.aiRevisionTip) {
        existing.aiRevisionTip = qe.aiRevisionTip;
        existing.aiRevisionTipAt = qe.aiRevisionTipAt || nowIso();
      }
      if (qe.aiSimilarQuestions && !existing.aiSimilarQuestions) {
        existing.aiSimilarQuestions = qe.aiSimilarQuestions;
        existing.aiSimilarQuestionsAt = qe.aiSimilarQuestionsAt || nowIso();
      }
      if (qe.errorOrigin && !existing.errorOrigin)
        existing.errorOrigin = qe.errorOrigin;
      // Erro da base: snapshot/origem sobrevivem ao merge mesmo quando
      // o outro aparelho só tinha o registro manual/browser da questão.
      if (qe.source && !existing.source) existing.source = qe.source;
      if (qe.bankRef && !existing.bankRef) existing.bankRef = qe.bankRef;
      if (qe.supportText && !existing.supportText)
        existing.supportText = qe.supportText;
      if (qe.imageName && !existing.imageName)
        existing.imageName = qe.imageName;
      if (qe.statementSignature && !existing.statementSignature)
        existing.statementSignature = qe.statementSignature;
      if (qe.bankDisciplina && !existing.bankDisciplina)
        existing.bankDisciplina = qe.bankDisciplina;
      if (qe.bankAssunto && !existing.bankAssunto)
        existing.bankAssunto = qe.bankAssunto;
      if (qe.questionId && !existing.questionId)
        existing.questionId = qe.questionId;
      if (qe.userAnswer && !existing.userAnswer)
        existing.userAnswer = qe.userAnswer;
      if (qe.correctAnswer && !existing.correctAnswer)
        existing.correctAnswer = qe.correctAnswer;
      if (qe.explanation && !existing.explanation)
        existing.explanation = qe.explanation;
      if (
        qe.cause &&
        (!existing.cause ||
          String(qe.causeUpdatedAt ?? "") >
            String(existing.causeUpdatedAt ?? ""))
      ) {
        existing.cause = qe.cause;
        existing.causeUpdatedAt = qe.causeUpdatedAt;
      }
      // Caderno vivo: a transição mais recente manda no estado/re-teste.
      const latest = [lastWrongAt(existing), lastWrongAt(qe)].sort().at(-1);
      if (existing.attemptIds || qe.attemptIds) {
        existing.attemptIds = [
          ...new Set([
            ...(existing.attemptIds ?? []),
            ...(qe.attemptIds ?? []),
          ]),
        ];
        existing.independentError ||= qe.independentError;
      }
      Object.assign(existing, mergeQuestionErrorReview(existing, qe));
      if (latest) existing.lastWrongAt = latest;
    }
  };

  processQuestionErrors(
    safeA.questionErrors || [],
    mapDiscIdA,
    mapTopIdA,
    errorRemapA,
  );
  processQuestionErrors(
    safeB.questionErrors || [],
    mapDiscIdB,
    mapTopIdB,
    errorRemapB,
  );

  // 5. Revisions
  const canonicalRevisions = new Map<string, any>();
  let nextRevId = 1;
  const revisionRemapA = new Map<number, number>();
  const revisionRemapB = new Map<number, number>();

  const processRevisions = (
    list: any[],
    topMap: Map<number, number>,
    ids: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const r of list) {
      if (!r) continue;
      const canonicalTopId =
        topMap.get(r.topicId) || topMap.get(Number(r.topicId));
      if (!canonicalTopId) continue;

      // sweep-ok: scheduledDate já é uma data gravada (YYYY-MM-DD).
      const schedDate = (r.scheduledDate || "").slice(0, 10);
      const revNumber = Number.isFinite(Number(r.revisionNumber))
        ? Number(r.revisionNumber)
        : 1;
      const revKey = `${canonicalTopId}::${r.type || "revision"}::${revNumber}::${schedDate}`;

      if (!canonicalRevisions.has(revKey)) {
        canonicalRevisions.set(revKey, {
          ...r,
          id: nextRevId++,
          userId: effectiveUserId,
          topicId: canonicalTopId,
          scheduledDate: r.scheduledDate || localDayFrom(nowIso()) || "",
          type: r.type || "revision",
          revisionNumber: revNumber,
          completed: Boolean(r.completed),
          ignored: Boolean(r.ignored),
          completedAt: r.completedAt || (r.completed ? nowIso() : null),
          createdAt: r.createdAt || nowIso(),
          updatedAt: r.updatedAt || nowIso(),
          link: r.link || "",
        });
      } else {
        const existing = canonicalRevisions.get(revKey)!;
        if (r.completed && !existing.completed) {
          existing.completed = true;
          existing.completedAt = r.completedAt || nowIso();
        }
        if (r.ignored) existing.ignored = true;
        if (r.link && !existing.link) existing.link = r.link;
        if (r.updatedAt && String(r.updatedAt) > String(existing.updatedAt)) {
          existing.updatedAt = r.updatedAt;
        }
      }
      ids.set(r.id, canonicalRevisions.get(revKey)!.id);
    }
  };

  processRevisions(safeA.revisions || [], mapTopIdA, revisionRemapA);
  processRevisions(safeB.revisions || [], mapTopIdB, revisionRemapB);

  const canonicalMockExams = new Map<string, any>();
  let nextMockId = 1;
  const processMockExams = (list: any[]) => {
    if (!Array.isArray(list)) return;
    for (const m of list) {
      if (!m || !m.name) continue;
      const key = `${normalizeString(m.name)}::${m.date || ""}`;
      if (!canonicalMockExams.has(key)) {
        canonicalMockExams.set(key, {
          ...m,
          id: nextMockId++,
          userId: effectiveUserId,
        });
      } else {
        const existing = canonicalMockExams.get(key)!;
        if ((m.score || 0) > (existing.score || 0)) {
          canonicalMockExams.set(key, {
            ...m,
            id: existing.id,
            userId: effectiveUserId,
          });
        }
      }
    }
  };
  processMockExams(safeA.mockExams || []);
  processMockExams(safeB.mockExams || []);

  // 7. Notes
  const canonicalNotes = new Map<string, any>();
  let nextNoteId = 1;
  const processNotes = (
    list: any[],
    discMap: Map<number, number>,
    topMap: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const n of list) {
      if (!n || !n.title) continue;
      const canonicalDiscId =
        discMap.get(n.disciplineId) || discMap.get(Number(n.disciplineId)) || 0;
      const canonicalTopId = n.topicId
        ? topMap.get(n.topicId) || topMap.get(Number(n.topicId)) || 0
        : 0;
      const key = `${canonicalDiscId}::${canonicalTopId}::${normalizeString(n.title)}`;
      if (!canonicalNotes.has(key)) {
        canonicalNotes.set(key, {
          ...n,
          id: nextNoteId++,
          userId: effectiveUserId,
          disciplineId: canonicalDiscId,
          topicId: canonicalTopId || undefined,
        });
      } else {
        const existing = canonicalNotes.get(key)!;
        if (
          (n.content || "").length > (existing.content || "").length ||
          (n.updatedAt && n.updatedAt > existing.updatedAt)
        ) {
          canonicalNotes.set(key, {
            ...n,
            id: existing.id,
            userId: effectiveUserId,
            disciplineId: canonicalDiscId,
            topicId: canonicalTopId || undefined,
          });
        }
      }
    }
  };
  processNotes(safeA.notes || [], mapDiscIdA, mapTopIdA);
  processNotes(safeB.notes || [], mapDiscIdB, mapTopIdB);

  // 8. Flashcards
  const canonicalFlashcards = new Map<string, any>();
  let nextFlashId = 1;
  const flashRemapA = new Map<number, number>();
  const flashRemapB = new Map<number, number>();
  const processFlashcards = (
    list: any[],
    discMap: Map<number, number>,
    topMap: Map<number, number>,
    ids: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const f of list) {
      if (!f || !f.front) continue;
      const canonicalDiscId =
        discMap.get(f.disciplineId) || discMap.get(Number(f.disciplineId)) || 0;
      const canonicalTopId = f.topicId
        ? topMap.get(f.topicId) || topMap.get(Number(f.topicId)) || 0
        : 0;
      const errorMap = ids === flashRemapA ? errorRemapA : errorRemapB;
      const links = {
        sourceErrorId: f.sourceErrorId
          ? errorMap.get(f.sourceErrorId)
          : undefined,
        sourceTopicId: f.sourceTopicId
          ? topMap.get(f.sourceTopicId)
          : undefined,
      };
      const key = `${canonicalDiscId}::${canonicalTopId}::${normalizeString(f.front)}::${normalizeString(f.back)}`;
      if (!canonicalFlashcards.has(key)) {
        canonicalFlashcards.set(key, {
          ...f,
          ...links,
          id: nextFlashId++,
          userId: effectiveUserId,
          disciplineId: canonicalDiscId,
          topicId: canonicalTopId || undefined,
        });
      } else {
        const existing = canonicalFlashcards.get(key)!;
        const receipt = [existing.lastReviewedAt, f.lastReviewedAt]
          .filter(Boolean)
          .sort()
          .at(-1);
        const newRep = Number(f.repetitions) || 0;
        const curRep = Number(existing.repetitions) || 0;
        const newUpdated = String(f.updatedAt || "");
        const curUpdated = String(existing.updatedAt || "");
        if (
          (receipt &&
            f.lastReviewedAt === receipt &&
            existing.lastReviewedAt !== receipt) ||
          (f.lastReviewedAt === existing.lastReviewedAt &&
            (newRep > curRep || (newRep === curRep && newUpdated > curUpdated)))
        ) {
          canonicalFlashcards.set(key, {
            ...f,
            ...links,
            id: existing.id,
            userId: effectiveUserId,
            disciplineId: canonicalDiscId,
            topicId: canonicalTopId || undefined,
          });
        }
        if (receipt) canonicalFlashcards.get(key).lastReviewedAt = receipt;
      }
      ids.set(f.id, canonicalFlashcards.get(key).id);
    }
  };
  processFlashcards(safeA.flashcards || [], mapDiscIdA, mapTopIdA, flashRemapA);
  processFlashcards(safeB.flashcards || [], mapDiscIdB, mapTopIdB, flashRemapB);

  // 9. Subjective Answers & Concept Confusions
  const canonicalSubjective = new Map<string, any>();
  let nextSubjId = 1;
  const processSubjective = (list: any[], topMap: Map<number, number>) => {
    if (!Array.isArray(list)) return;
    for (const sa of list) {
      if (!sa) continue;
      const canonicalTopId =
        topMap.get(sa.topicId) || topMap.get(Number(sa.topicId)) || 0;
      const textKey = normalizeString(
        sa.statement || sa.transcription || sa.topicName || "",
      ).slice(0, 80);
      // O id é local ao dispositivo; usar createdAt/texto como identidade
      // evita duplicar a mesma resposta a cada sync.
      const key = sa.createdAt
        ? `created:${sa.createdAt}::${canonicalTopId}`
        : `${canonicalTopId}::${textKey}::${sa.banca || ""}`;
      if (!canonicalSubjective.has(key)) {
        canonicalSubjective.set(key, {
          ...sa,
          id: nextSubjId++,
          userId: effectiveUserId,
          topicId: canonicalTopId,
        });
      } else {
        const existing = canonicalSubjective.get(key);
        if (sa.score !== undefined && existing.score === undefined) {
          canonicalSubjective.set(key, {
            ...sa,
            id: existing.id,
            userId: effectiveUserId,
            topicId: canonicalTopId,
          });
        }
      }
    }
  };
  processSubjective(safeA.subjectiveAnswers || [], mapTopIdA);
  processSubjective(safeB.subjectiveAnswers || [], mapTopIdB);

  const canonicalEssays = new Map<string, any>();
  let nextEssayId = 1;
  const essayRemapA = new Map<number, number>();
  const essayRemapB = new Map<number, number>();
  const processEssays = (
    list: any[],
    discMap: Map<number, number>,
    topMap: Map<number, number>,
    ids: Map<number, number>,
  ) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (!e || !e.title) continue;
      const canonicalDiscId =
        discMap.get(e.disciplineId) ||
        discMap.get(Number(e.disciplineId)) ||
        e.disciplineId ||
        0;
      const canonicalTopId = e.topicId
        ? topMap.get(e.topicId) || topMap.get(Number(e.topicId)) || 0
        : undefined;
      const key = `${canonicalDiscId}::${normalizeString(e.title)}::${normalizeString(e.banca || "")}`;
      if (!canonicalEssays.has(key)) {
        canonicalEssays.set(key, {
          ...e,
          id: nextEssayId++,
          userId: effectiveUserId,
          disciplineId: canonicalDiscId,
          topicId: canonicalTopId,
        });
      } else {
        const existing = canonicalEssays.get(key)!;
        const receipt = [existing.submittedAt, e.submittedAt]
          .filter(Boolean)
          .sort()
          .at(-1);
        if (e.status === "corrected" && existing.status !== "corrected") {
          canonicalEssays.set(key, {
            ...e,
            id: existing.id,
            userId: effectiveUserId,
            disciplineId: canonicalDiscId,
            topicId: canonicalTopId,
          });
        } else if (
          (e.transcription || "").length > (existing.transcription || "").length
        ) {
          canonicalEssays.set(key, {
            ...e,
            id: existing.id,
            userId: effectiveUserId,
            disciplineId: canonicalDiscId,
            topicId: canonicalTopId,
          });
        }
        if (receipt) canonicalEssays.get(key).submittedAt = receipt;
      }
      ids.set(e.id, canonicalEssays.get(key).id);
    }
  };
  processEssays(safeA.essays || [], mapDiscIdA, mapTopIdA, essayRemapA);
  processEssays(safeB.essays || [], mapDiscIdB, mapTopIdB, essayRemapB);

  const canonicalConfusions = new Map<string, any>();
  let nextConfId = 1;
  const processConfusions = (list: any[], discMap?: Map<number, number>) => {
    if (!Array.isArray(list)) return;
    for (const c of list) {
      if (!c || typeof c !== "object") continue;
      // Sem os dois conceitos não há chave de dedupe: preserva a linha
      // como veio em vez de descartar em silêncio.
      const disciplineId =
        c.disciplineId != null
          ? (discMap?.get(Number(c.disciplineId)) ?? c.disciplineId)
          : c.disciplineId;
      if (!c.conceptA || !c.conceptB) {
        canonicalConfusions.set(`raw:${JSON.stringify(c)}`, {
          ...c,
          disciplineId,
          id: nextConfId++,
          userId: effectiveUserId,
        });
        continue;
      }
      // Par não ordenado: (A,B) e (B,A) são a mesma confusão. A forma do
      // servidor (settings: occurrences/detectedAt, id string) e a local
      // (coleção: count/lastDetectedAt, id numérico) são unificadas.
      const pair = [
        normalizeString(c.conceptA),
        normalizeString(c.conceptB),
      ].sort();
      const key = pair.join("::");
      const count = Math.max(Number(c.count) || 0, Number(c.occurrences) || 0);
      const detectedAt = String(c.lastDetectedAt || c.detectedAt || "");
      const existing = canonicalConfusions.get(key);
      if (!existing) {
        canonicalConfusions.set(key, {
          ...c,
          disciplineId,
          id: nextConfId++,
          userId: effectiveUserId,
          count,
          occurrences: count,
          lastDetectedAt: detectedAt || nowIso(),
          detectedAt: detectedAt || nowIso(),
        });
      } else {
        const mergedCount = Math.max(existing.count || 0, count);
        existing.count = mergedCount;
        existing.occurrences = mergedCount;
        if (detectedAt > String(existing.lastDetectedAt || "")) {
          existing.lastDetectedAt = detectedAt;
          existing.detectedAt = detectedAt;
          if (c.explanation) existing.explanation = c.explanation;
        } else if (
          c.explanation &&
          String(c.explanation).length >
            String(existing.explanation || "").length
        ) {
          existing.explanation = c.explanation;
        }
      }
    }
  };
  processConfusions(safeA.conceptConfusions || [], mapDiscIdA);
  processConfusions(safeB.conceptConfusions || [], mapDiscIdB);
  // No servidor a coleção mora em settings.conceptConfusions; no celular é
  // tabela própria. O merge lê os dois lugares e grava nos dois, senão a
  // confusão some ao trocar de aparelho.
  processConfusions(settingsA.conceptConfusions || [], mapDiscIdA);
  processConfusions(settingsB.conceptConfusions || [], mapDiscIdB);
  (mergedSettings as Record<string, any>).conceptConfusions = Array.from(
    canonicalConfusions.values(),
  );

  // 10. BrowserSnapshots
  const canonicalSnapshots = new Map<string, any>();
  let nextSnapId = 1;
  const processSnapshots = (list: any[]) => {
    if (!Array.isArray(list)) return;
    for (const s of list) {
      if (!s) continue;
      // BrowserSnapshot é um retrato agregado por importação (importedAt + topics),
      // não possui disciplineId/topicId. A chave anterior (0::0::data) colapsava
      // todos os snapshots em um só.
      const importedAt = s.importedAt || s.createdAt || s.date || "";
      const key = String(importedAt || s.id || "");
      if (!key) continue;
      if (!canonicalSnapshots.has(key)) {
        canonicalSnapshots.set(key, {
          ...s,
          id: nextSnapId++,
          userId: effectiveUserId,
          importedAt: importedAt || nowIso(),
        });
      }
    }
  };
  processSnapshots(safeA.browserSnapshots || []);
  processSnapshots(safeB.browserSnapshots || []);

  const canonicalMentorSessions = new Map<string, any>();
  const processMentorSessions = (list: any[]) => {
    if (!Array.isArray(list)) return;
    for (const ms of list) {
      if (!ms || typeof ms !== "object") continue;
      // Sessão legada sem id não é descartada: dedupe pelo conteúdo.
      if (ms.id == null || ms.id === "") {
        const key = `raw:${JSON.stringify(ms)}`;
        if (!canonicalMentorSessions.has(key)) {
          canonicalMentorSessions.set(key, {
            ...ms,
            userId: effectiveUserId,
          });
        }
        continue;
      }
      const key = String(ms.id);
      if (!canonicalMentorSessions.has(key)) {
        canonicalMentorSessions.set(key, { ...ms, userId: effectiveUserId });
      } else {
        const existing = canonicalMentorSessions.get(key);
        const msgsNew = ms.messages?.length || 0;
        const msgsCur = existing.messages?.length || 0;
        if (msgsNew > msgsCur) {
          canonicalMentorSessions.set(key, { ...ms, userId: effectiveUserId });
        } else if (
          msgsNew === msgsCur &&
          JSON.stringify(ms) !==
            JSON.stringify({ ...existing, userId: ms.userId })
        ) {
          // Mesmo id e mesmo tamanho, conteúdo diferente: são sessões
          // distintas de aparelhos diferentes; preserva as duas com id
          // remapeado em vez de uma sobrescrever a outra.
          let suffix = 2;
          let remapped = `${ms.id}#merge${suffix}`;
          while (canonicalMentorSessions.has(remapped)) {
            suffix += 1;
            remapped = `${ms.id}#merge${suffix}`;
          }
          canonicalMentorSessions.set(remapped, {
            ...ms,
            id: remapped,
            userId: effectiveUserId,
          });
        }
      }
    }
  };
  // No celular as sessões legadas podem vir dentro de extraCollections.
  const extraSessions = (db: Database) =>
    (Array.isArray(db.extraCollections) ? db.extraCollections : [])
      .filter((extra: any) => extra?.key === "mentorSessions")
      .flatMap((extra: any) => (Array.isArray(extra.data) ? extra.data : []));
  processMentorSessions(safeA.mentorSessions || []);
  processMentorSessions(extraSessions(safeA));
  processMentorSessions(safeB.mentorSessions || []);
  processMentorSessions(extraSessions(safeB));

  // 11b. Tentativas de questão (coleção própria desde a 6.9.4; settings é
  // fallback de bancos antigos). Depois de tópicos/disciplinas remapeados.
  const canonicalAttempts = new Map<string, any>();
  const processAttempts = (
    collection: any[] | undefined,
    legacy: any[] | undefined,
    topMap: Map<number, number>,
    discMap: Map<number, number>,
  ) => {
    const list = [
      ...(Array.isArray(collection) ? collection : []),
      ...(Array.isArray(legacy) ? legacy : []),
    ];
    for (const attempt of list) {
      if (!attempt) continue;
      const key = String(
        attempt.id ||
          `${attempt.questionId || ""}::${attempt.topicId || ""}::${attempt.createdAt || ""}`,
      );
      const previous = canonicalAttempts.get(key);
      if (previous && (previous.correction?.at ?? "") >= (attempt.correction?.at ?? "")) continue;
      const rawTopic = Number(attempt.topicId);
      const rawDisc =
        attempt.disciplineId != null ? Number(attempt.disciplineId) : undefined;
      canonicalAttempts.set(key, {
        ...attempt,
        userId: effectiveUserId,
        ...(attempt.correction ? { correction: {
          ...attempt.correction,
          originalTopicId: topMap.get(attempt.correction.originalTopicId) ?? attempt.correction.originalTopicId,
          originalDisciplineId: discMap.get(attempt.correction.originalDisciplineId) ?? attempt.correction.originalDisciplineId,
        } } : {}),
        topicId: attempt.topicId == null ? null : (topMap.get(rawTopic) ?? rawTopic),
        disciplineId:
          rawDisc === undefined ? undefined : (discMap.get(rawDisc) ?? rawDisc),
      });
    }
  };
  processAttempts(
    safeA.questionAttempts,
    settingsA.questionAttempts,
    mapTopIdA,
    mapDiscIdA,
  );
  processAttempts(
    safeB.questionAttempts,
    settingsB.questionAttempts,
    mapTopIdB,
    mapDiscIdB,
  );
  const finalAttempts = Array.from(canonicalAttempts.values())
    .sort((a, b) =>
      String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
    )
    // Teto alto de segurança; tentativa source=base sobrevive igual às
    // demais (spread preserva source/bankRef/statementSignature).
    .slice(-MAX_QUESTION_ATTEMPTS);

  // O adaptador local também lê a cópia em settings.
  mergedSettings.questionAttempts = finalAttempts.filter((a) =>
    attemptMap.has(a.id),
  );
  const changedTopics = new Set<number>();
  for (const attempt of finalAttempts) {
    if (!attempt.correction) continue;
    for (const topicId of [
      attempt.correction.originalTopicId,
      attempt.topicId,
    ]) {
      if (topicId) changedTopics.add(topicId);
    }
  }
  if (changedTopics.size) {
    const mastery = {
      ...(settingsB.topicMastery ?? {}),
      ...(settingsA.topicMastery ?? {}),
    };
    for (const topicId of changedTopics) {
      const rows = finalAttempts.filter(
        (a) => a.topicId === topicId && a.answered && a.context !== "pretest",
      );
      const recalls = rows
        .filter((a) => a.correct)
        .map((a) => ({
          day: localDayFrom(a.createdAt) || "",
          fresh: !!a.fresh,
          correct: true as const,
        }))
        .filter((r) => !!r.day);
      const result = masteryFromRecalls(recalls);
      const updatedAt =
        rows
          .map((a) => a.correction?.at ?? a.createdAt)
          .sort()
          .at(-1) ??
        mastery[topicId]?.updatedAt ??
        nowIso();
      mastery[topicId] = {
        recalls,
        ...result,
        updatedAt,
        masteredAt:
          result.level >= 3
            ? (mastery[topicId]?.masteredAt ??
              (result.level === 4 ? updatedAt : undefined))
            : undefined,
      };
    }
    Object.assign(mergedSettings, { topicMastery: mastery });
  }

  // 12. Recalculate Discipline Performance based on merged topics
  const finalTopics = Array.from(canonicalTopics.values());
  const correctedTopics = new Map<number, Topic>(finalTopics.map(topic => [topic.id, topic]));
  for (const attempt of finalAttempts) {
    if (attempt.correction && attempt.topicId != null)
      changeAttemptCounters(correctedTopics.get(attempt.topicId), attempt, 1);
  }
  for (const disc of canonicalDisciplines.values()) {
    const discTopics = finalTopics.filter((t) => t.disciplineId === disc.id);
    const resolved = discTopics.reduce(
      (s, t) => s + (t.performance?.questionsResolved || 0),
      0,
    );
    const correct = discTopics.reduce(
      (s, t) => s + (t.performance?.correctCount || 0),
      0,
    );
    const errors = discTopics.reduce(
      (s, t) => s + (t.performance?.errorCount || 0),
      0,
    );
    const studySecs = Math.max(
      disc.studyTimeSeconds || 0,
      discTopics.reduce((s, t) => s + (t.studyTimeSeconds || 0), 0),
    );
    const accuracy = resolved > 0 ? Math.round((correct / resolved) * 100) : 0;

    disc.studyTimeSeconds = studySecs;
    disc.performance = {
      questionsResolved: resolved,
      accuracy,
      correctCount: correct,
      errorCount: errors,
      bySource: discTopics.reduce((acc: any, t: any) => {
        for (const [source, entry] of Object.entries(
          ensureBySource(t.performance),
        )) {
          const bucket = acc[source] ?? { resolved: 0, correct: 0, error: 0 };
          bucket.correct += (entry as any).correct || 0;
          bucket.error += (entry as any).error || 0;
          bucket.resolved = bucket.correct + bucket.error;
          acc[source] = bucket;
        }
        return acc;
      }, {}),
    };
  }

  const finalDisciplines = Array.from(canonicalDisciplines.values()).sort(
    (a, b) => (a.order ?? 999) - (b.order ?? 999),
  );

  const finalRevisions = Array.from(canonicalRevisions.values());
  const finalErrors = Array.from(canonicalErrors.values());

  // Cadernos Browser: unir por cadernoId e reatribuir ao usuário efetivo. O merge
  // anterior sobrescrevia a lista inteira quando os dois lados usavam a mesma
  // chave de usuário.
  const cadernoMap = new Map<string, any>();
  const extraCadernos = (db: Database) =>
    (Array.isArray(db.extraCollections) ? db.extraCollections : [])
      .filter((extra: any) => extra?.key === "cadernosBrowser")
      .map((extra: any) => extra.data)
      .filter((data: any) => data && typeof data === "object");
  for (const source of [
    safeA.cadernosBrowser,
    ...extraCadernos(safeA),
    safeB.cadernosBrowser,
    ...extraCadernos(safeB),
  ]) {
    for (const list of Object.values(source || {})) {
      for (const c of Array.isArray(list) ? list : []) {
        const id = String(c?.cadernoId || "");
        if (!id) continue;
        const prev = cadernoMap.get(id);
        if (!prev) {
          cadernoMap.set(id, { ...c });
        } else {
          prev.lastSync =
            String(c.lastSync || "") > String(prev.lastSync || "")
              ? c.lastSync
              : prev.lastSync;
          prev.topicsCount = Math.max(
            Number(prev.topicsCount) || 0,
            Number(c.topicsCount) || 0,
          );
          prev.cadernoUrl = prev.cadernoUrl || c.cadernoUrl;
          prev.disciplina = prev.disciplina || c.disciplina;
        }
      }
    }
  }
  const mergedCadernos =
    cadernoMap.size > 0
      ? { [effectiveUserId]: Array.from(cadernoMap.values()) }
      : {};

  // Sobreposições entre os dois lados, antes da reconciliação.
  const userDiscsA = safeA.disciplines.filter(
    (d) => !targetUserId || d.userId === targetUserId,
  );
  const userDiscsB = safeB.disciplines;
  const discNameById = new Map<number, string>();
  for (const discipline of [...userDiscsA, ...userDiscsB]) {
    discNameById.set(discipline.id, normalizeString(discipline.name));
  }
  const discKeysA = new Set(
    userDiscsA.map((discipline) => normalizeString(discipline.name)),
  );
  const discKeysB = new Set(
    userDiscsB.map((discipline) => normalizeString(discipline.name)),
  );
  const overlapDisciplines = [...discKeysA].filter((key) =>
    discKeysB.has(key),
  ).length;
  const topicKey = (topic: any) =>
    `${discNameById.get(topic.disciplineId) || ""}::${normalizeString(topic.name)}`;
  const topKeysA = new Set(
    safeA.topics
      .filter((topic) => !targetUserId || topic.userId === targetUserId)
      .map(topicKey),
  );
  const topKeysB = new Set(safeB.topics.map(topicKey));
  const overlapTopics = [...topKeysA].filter((key) => topKeysB.has(key)).length;
  const errorKey = (error: any) =>
    error.questionId
      ? `qid:${String(error.questionId).toLowerCase()}`
      : `stmt:${normalizeString(error.statement).slice(0, 120)}`;
  const errorKeysA = new Set(
    (safeA.questionErrors || [])
      .filter((error) => !targetUserId || error.userId === targetUserId)
      .map(errorKey),
  );
  const errorKeysB = new Set((safeB.questionErrors || []).map(errorKey));
  const overlapErrors = [...errorKeysA].filter((key) =>
    errorKeysB.has(key),
  ).length;

  const overlapDetails: Array<{ type: string; name: string }> = [];
  const discNameByKey = new Map(
    [...userDiscsA, ...userDiscsB].map((discipline) => [
      normalizeString(discipline.name),
      discipline.name,
    ]),
  );
  for (const key of discKeysA) {
    if (!discKeysB.has(key)) continue;
    overlapDetails.push({
      type: "disciplina",
      name: discNameByKey.get(key) || key,
    });
  }
  const topicLabelByKey = new Map(
    [...safeA.topics, ...safeB.topics].map((topic) => [
      topicKey(topic),
      `${discNameById.get(topic.disciplineId) || "?"} › ${topic.name}`,
    ]),
  );
  for (const key of topKeysA) {
    if (!topKeysB.has(key)) continue;
    overlapDetails.push({
      type: "tópico",
      name: topicLabelByKey.get(key) || key,
    });
  }
  const errorLabelByKey = new Map(
    [...(safeA.questionErrors || []), ...(safeB.questionErrors || [])].map(
      (error) => [
        errorKey(error),
        error.questionId
          ? `Questão ${error.questionId}`
          : String(error.statement || "erro").slice(0, 80),
      ],
    ),
  );
  for (const key of errorKeysA) {
    if (!errorKeysB.has(key)) continue;
    overlapDetails.push({
      type: "erro",
      name: errorLabelByKey.get(key) || key,
    });
  }

  // 11c. Memória durável do Mentor (6.10.0): thread, mensagem, fato, agenda e
  // turno. Ids do que entra por import são remapeados (nada de colisão) e o
  // vínculo threadId/messageId é mantido, sem linha órfã.
  const mentorThreadsA = Array.isArray(safeA.mentorThread)
    ? safeA.mentorThread
    : [];
  const mentorThreadsB = Array.isArray(safeB.mentorThread)
    ? safeB.mentorThread
    : [];
  const mentorMessagesA = Array.isArray(safeA.mentorMessage)
    ? safeA.mentorMessage
    : [];
  const mentorMessagesB = Array.isArray(safeB.mentorMessage)
    ? safeB.mentorMessage
    : [];
  const mentorFactsA = Array.isArray(safeA.mentorFact) ? safeA.mentorFact : [];
  const mentorFactsB = Array.isArray(safeB.mentorFact) ? safeB.mentorFact : [];
  const mentorAgendaA = Array.isArray(safeA.mentorAgenda)
    ? safeA.mentorAgenda
    : [];
  const mentorAgendaB = Array.isArray(safeB.mentorAgenda)
    ? safeB.mentorAgenda
    : [];
  const mentorTurnsA = Array.isArray(safeA.mentorTurn) ? safeA.mentorTurn : [];
  const mentorTurnsB = Array.isArray(safeB.mentorTurn) ? safeB.mentorTurn : [];

  const maxId = (rows: Array<{ id?: number }>) =>
    rows.reduce((max, row) => Math.max(max, Number(row?.id) || 0), 0);

  let nextMentorThreadId =
    Math.max(maxId(mentorThreadsA), maxId(mentorThreadsB)) + 1;
  let nextMentorMessageId =
    Math.max(maxId(mentorMessagesA), maxId(mentorMessagesB)) + 1;
  let nextMentorFactId = Math.max(maxId(mentorFactsA), maxId(mentorFactsB)) + 1;
  let nextMentorAgendaId =
    Math.max(maxId(mentorAgendaA), maxId(mentorAgendaB)) + 1;
  let nextMentorTurnId = Math.max(maxId(mentorTurnsA), maxId(mentorTurnsB)) + 1;

  const mergedMentorThreads = mentorThreadsA.map((thread) => ({
    ...thread,
    userId: effectiveUserId,
  }));
  const threadRemapB = new Map<number, number>();
  for (const thread of mentorThreadsB) {
    if (!thread) continue;
    const duplicate = mergedMentorThreads.find(
      (existing) =>
        existing.createdAt === thread.createdAt &&
        existing.title === thread.title,
    );
    if (duplicate) {
      threadRemapB.set(thread.id, duplicate.id);
      continue;
    }
    const id = nextMentorThreadId++;
    threadRemapB.set(thread.id, id);
    mergedMentorThreads.push({ ...thread, id, userId: effectiveUserId });
  }

  const mergedMentorMessages = mentorMessagesA.map((message) => {
    const copy = { ...message, userId: effectiveUserId };
    // Reações saneadas (allowlist) já na cópia: import antigo não injeta
    // emoji livre nem tombstone sem data no banco mesclado.
    const reactions = mergeMentorReactions(undefined, message.reactions);
    if (reactions) copy.reactions = reactions;
    else delete copy.reactions;
    return copy;
  });
  const messageRemapB = new Map<number, number>();
  const messageKey = (message: any) =>
    message.workerKey
      ? `worker:${message.workerKey}`
      : `${message.threadId}::${message.role}::${message.createdAt}::${String(
          message.content ?? "",
        ).slice(0, 80)}`;
  const knownMessages = new Set(mergedMentorMessages.map(messageKey));
  for (const message of mentorMessagesB) {
    if (!message) continue;
    const threadId = threadRemapB.get(message.threadId) ?? message.threadId;
    const candidate = { ...message, threadId, userId: effectiveUserId };
    const key = messageKey(candidate);
    if (knownMessages.has(key)) {
      const existing = mergedMentorMessages.find(
        (row) => messageKey(row) === key,
      );
      if (existing) {
        messageRemapB.set(message.id, existing.id);
        // Mesma fala nos dois aparelhos: as reações se unem por ator
        // (last-write-wins pelo `at`; tombstone mais novo vence).
        const reactions = mergeMentorReactions(
          existing.reactions,
          candidate.reactions,
        );
        if (reactions) existing.reactions = reactions;
        else delete existing.reactions;
      }
      continue;
    }
    const id = nextMentorMessageId++;
    messageRemapB.set(message.id, id);
    knownMessages.add(key);
    const reactions = mergeMentorReactions(undefined, candidate.reactions);
    if (reactions) candidate.reactions = reactions;
    else delete candidate.reactions;
    mergedMentorMessages.push({ ...candidate, id });
  }

  const mergedMentorFacts = mentorFactsA.map((fact) => ({
    ...fact,
    userId: effectiveUserId,
  }));
  const factKey = (fact: any) =>
    `${fact.kind}::${String(fact.key ?? "").toLowerCase()}`;
  const factsByKey = new Map(
    mergedMentorFacts.map((fact) => [factKey(fact), fact]),
  );
  for (const fact of mentorFactsB) {
    if (!fact || !fact.key) continue;
    const key = factKey(fact);
    const existing = factsByKey.get(key);
    if (existing) {
      // Contradição vinda do import: vence o fato confirmado mais recentemente.
      if (String(fact.lastSeen ?? "") > String(existing.lastSeen ?? "")) {
        Object.assign(existing, {
          ...fact,
          id: existing.id,
          userId: effectiveUserId,
        });
      }
      continue;
    }
    const id = nextMentorFactId++;
    const copy = { ...fact, id, userId: effectiveUserId };
    factsByKey.set(key, copy);
    mergedMentorFacts.push(copy);
  }

  const mergedMentorAgenda = mentorAgendaA.map((item) => ({
    ...item,
    userId: effectiveUserId,
  }));
  const agendaKeys = new Set(
    mergedMentorAgenda.map((item) => `${item.messageId}::${item.at}`),
  );
  for (const item of mentorAgendaB) {
    if (!item) continue;
    const messageId = messageRemapB.get(item.messageId) ?? item.messageId;
    const key = `${messageId}::${item.at}`;
    if (agendaKeys.has(key)) continue;
    agendaKeys.add(key);
    mergedMentorAgenda.push({
      ...item,
      id: nextMentorAgendaId++,
      messageId,
      userId: effectiveUserId,
    });
  }

  const mergedMentorTurns = mentorTurnsA.map((turn) => ({
    ...turn,
    userId: effectiveUserId,
  }));
  const turnKeys = new Set(
    mergedMentorTurns.map(
      (turn) => `${turn.kind}::${turn.at}::${turn.contextHash}`,
    ),
  );
  for (const turn of mentorTurnsB) {
    if (!turn) continue;
    const key = `${turn.kind}::${turn.at}::${turn.contextHash}`;
    if (turnKeys.has(key)) continue;
    turnKeys.add(key);
    mergedMentorTurns.push({
      ...turn,
      id: nextMentorTurnId++,
      messageId:
        turn.messageId != null
          ? (messageRemapB.get(turn.messageId) ?? turn.messageId)
          : null,
      userId: effectiveUserId,
    });
  }

  // 11d. Coleções que o merge descartava (oportunidade/fato observado/
  // achado/estatística de chave/extras e qualquer coleção desconhecida):
  // união com dedupe pela chave natural de cada uma, id de B remapeado
  // quando colide, duplicata resolvida pela linha mais recente. Nada some
  // em silêncio: linha sem chave natural entra pelo conteúdo.
  const rowsOf = (db: Database, key: string): any[] =>
    Array.isArray((db as Record<string, any>)[key])
      ? (db as Record<string, any>)[key]
      : [];
  const mergeKeyedCollection = (
    key: string,
    keyOf: (row: any) => string,
    mergeDuplicate: (existing: any, incoming: any) => any,
    transformB?: (row: any) => any,
    transformA?: (row: any) => any,
  ): any[] => {
    const listA = rowsOf(safeA, key);
    const listB = rowsOf(safeB, key);
    let nextId = Math.max(maxId(listA), maxId(listB)) + 1;
    const byKey = new Map<string, any>();
    const usedIds = new Set<string>();
    const result: any[] = [];
    const add = (raw: any, fromB: boolean) => {
      if (!raw || typeof raw !== "object") {
        // Linha primitiva de coleção desconhecida: preserva como veio.
        const primitiveKey = `raw:${JSON.stringify(raw)}`;
        if (!byKey.has(primitiveKey)) {
          byKey.set(primitiveKey, raw);
          result.push(raw);
        }
        return;
      }
      // Referências (tópico/disciplina) são remapeadas dos DOIS lados:
      // os ids canônicos renumeram A também, e sem isso a linha de A
      // apontava para tópico inexistente e a dedupe falhava.
      const transform = fromB ? transformB : transformA;
      let row = transform ? transform({ ...raw }) : { ...raw };
      if ("userId" in row || key !== "extraCollections") {
        row = { ...row, userId: effectiveUserId };
      }
      const dedupeKey = keyOf(row);
      const existing = byKey.get(dedupeKey);
      if (existing) {
        const merged = mergeDuplicate(existing, row);
        if (merged !== existing) {
          const index = result.indexOf(existing);
          if (index >= 0) result[index] = merged;
          byKey.set(dedupeKey, merged);
        }
        return;
      }
      // Id numérico repetido com conteúdo distinto (ou id de B colidindo
      // com o de A): remapeia em vez de sobrescrever.
      if (typeof row.id === "number" && usedIds.has(String(row.id))) {
        row = { ...row, id: nextId++ };
      }
      if (row.id != null) usedIds.add(String(row.id));
      byKey.set(dedupeKey, row);
      result.push(row);
    };
    for (const row of listA) add(row, false);
    for (const row of listB) add(row, true);
    return result;
  };
  const newerOf = (fields: string[]) => (existing: any, incoming: any) => {
    const stamp = (row: any) =>
      Math.max(
        ...fields.map((field) => {
          const value = row?.[field];
          const parsed =
            typeof value === "number" ? value : Date.parse(String(value ?? ""));
          return Number.isFinite(parsed) ? parsed : 0;
        }),
      );
    return stamp(incoming) > stamp(existing)
      ? { ...incoming, id: existing.id }
      : existing;
  };

  const remapTopicDisc =
    (topMap: Map<number, number>, discMap: Map<number, number>) =>
    (row: any) => ({
      ...row,
      topicId:
        row.topicId != null
          ? (topMap.get(Number(row.topicId)) ?? row.topicId)
          : row.topicId,
      disciplineId:
        row.disciplineId != null
          ? (discMap.get(Number(row.disciplineId)) ?? row.disciplineId)
          : row.disciplineId,
    });
  const remapStudentFact =
    (topMap: Map<number, number>, discMap: Map<number, number>) =>
    (row: any) => ({
      ...row,
      subjectId:
        row.subjectId == null
          ? row.subjectId
          : row.scope === "topic"
            ? (topMap.get(Number(row.subjectId)) ?? row.subjectId)
            : row.scope === "discipline"
              ? (discMap.get(Number(row.subjectId)) ?? row.subjectId)
              : row.subjectId,
    });
  const remapFindingSubjects =
    (topMap: Map<number, number>, discMap: Map<number, number>) =>
    (row: any) => ({
      ...row,
      subjects: Array.isArray(row.subjects)
        ? row.subjects.map((subject: any) => ({
            ...subject,
            id:
              subject?.kind === "topic"
                ? (topMap.get(Number(subject.id)) ?? subject.id)
                : subject?.kind === "discipline"
                  ? (discMap.get(Number(subject.id)) ?? subject.id)
                  : subject?.id,
          }))
        : row.subjects,
    });

  function remapMentorOpportunity(
    row: any,
    topics: Map<number, number>,
    disciplines: Map<number, number>,
    revisions: Map<number, number>,
    errors: Map<number, number>,
    flashcards: Map<number, number>,
    essays: Map<number, number>,
  ) {
    const next = remapTopicDisc(topics, disciplines)(row);
    const prepared = row.prepared ? { ...row.prepared } : null;
    if (!prepared) return next;
    const mapIds = (ids: number[], map: Map<number, number>) =>
      ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : []));
    if (Array.isArray(prepared.revisionIds))
      prepared.revisionIds = mapIds(prepared.revisionIds, revisions);
    if (Array.isArray(prepared.questionErrorIds))
      prepared.questionErrorIds = mapIds(prepared.questionErrorIds, errors);
    const remapRoute = (route: string) =>
      route
        .replace(
          /([?&]topicId=)(\d+)/,
          (_: string, prefix: string, id: string) =>
            prefix + (topics.get(Number(id)) ?? id),
        )
        .replace(
          /([?&](?:revisoes|erros|errorId)=)([^&]+)/,
          (_: string, prefix: string, ids: string) => {
            const decoded = new URLSearchParams(`ids=${ids}`).get("ids") ?? "";
            const map = prefix.includes("revisoes") ? revisions : errors;
            return (
              prefix +
              encodeURIComponent(
                mapIds(decoded.split(",").map(Number), map).join(","),
              )
            );
          },
        );
    if (typeof prepared.route === "string")
      prepared.route = remapRoute(prepared.route);
    if (prepared.type === "atividade" && prepared.target) {
      const target = { ...prepared.target };
      const id =
        target.kind === "flashcard"
          ? flashcards.get(target.cardId)
          : target.kind === "redacao"
            ? essays.get(target.essayId)
            : target.kind === "guiada"
              ? topics.get(target.topicId)
              : undefined;
      if (target.kind === "leitura") return { ...next, prepared };
      if (id == null) {
        if ("cardId" in target) target.cardId = 0;
        if ("essayId" in target) target.essayId = 0;
        if ("topicId" in target) target.topicId = 0;
        return {
          ...next,
          state: row.state === "accepted" ? row.state : "expired",
          prepared: { ...prepared, target },
        };
      }
      if (target.kind === "guiada") target.topicId = id;
      if (target.kind === "flashcard") {
        target.cardId = id;
        prepared.route = `/flashcards?cartao=${id}`;
      }
      if (target.kind === "redacao") {
        target.essayId = id;
        prepared.route = `/question-session?redacao=${id}`;
      }
      const key =
        typeof row.key === "string"
          ? row.key.replace(/^([^:]+):\d+:/, `$1:${id}:`)
          : row.key;
      return { ...next, key, prepared: { ...prepared, target } };
    }

    if (!row.candidateKey) return { ...next, prepared };
    const remapSubjects = (value: string) =>
      value.replace(
        /(topic|discipline):(\d+)/g,
        (_: string, kind: string, id: string) =>
          `${kind}:${(kind === "topic" ? topics : disciplines).get(Number(id)) ?? id}`,
      );
    const candidateKey = remapSubjects(row.candidateKey);
    try {
      const [signal, subjects, ids, value, number, route] = JSON.parse(row.key);
      if (
        signal === row.candidateKey &&
        Array.isArray(subjects) &&
        Array.isArray(ids) &&
        typeof route === "string"
      ) {
        return {
          ...next,
          candidateKey,
          prepared,
          key: JSON.stringify([
            candidateKey,
            subjects.map(remapSubjects).sort(),
            mapIds(
              ids,
              Array.isArray(prepared.revisionIds) ? revisions : errors,
            ).sort((a, b) => a - b),
            value,
            number,
            remapRoute(route),
          ]),
        };
      }
    } catch {
      // Backups de versões antigas podem trazer outras chaves.
    }
    return { ...next, candidateKey, prepared };
  }

  const chooseMentorReaction = newerOf(["reactionAt"]);
  const chooseMentorOpportunity = newerOf([
    "createdAt",
    "offeredAt",
    "reactionAt",
  ]);
  const mergedMentorOpportunity = mergeKeyedCollection(
    "mentorOpportunity",
    (row) =>
      row.key
        ? `key:${row.key}`
        : `raw:${row.id ?? ""}:${row.createdAt ?? ""}:${row.kind ?? ""}`,
    (a, b) => {
      const chosen =
        a.reactionAt || b.reactionAt
          ? chooseMentorReaction(a, b)
          : chooseMentorOpportunity(a, b);
      const progress = preferredMentorProgress(a.progress, b.progress);
      return progress ? { ...chosen, progress } : chosen;
    },
    (row) => ({
      ...remapMentorOpportunity(
        row,
        mapTopIdB,
        mapDiscIdB,
        revisionRemapB,
        errorRemapB,
        flashRemapB,
        essayRemapB,
      ),
      messageId:
        row.messageId != null
          ? (messageRemapB.get(row.messageId) ?? row.messageId)
          : row.messageId,
    }),
    (row) =>
      remapMentorOpportunity(
        row,
        mapTopIdA,
        mapDiscIdA,
        revisionRemapA,
        errorRemapA,
        flashRemapA,
        essayRemapA,
      ),
  );
  const opportunitiesByMessage = new Map(
    mergedMentorOpportunity.map((row) => [row.messageId, row]),
  );
  for (const message of mergedMentorMessages) {
    const row = opportunitiesByMessage.get(message.id);
    if (!row || !message.opportunity) continue;
    message.opportunityId = row.id;
    message.opportunity = {
      ...message.opportunity,
      id: row.id,
      state: row.state,
      route: row.prepared?.route ?? message.opportunity.route,
      progress: row.progress,
      snoozedUntil: row.snoozedUntil,
    };
  }
  const mergedStudentFact = mergeKeyedCollection(
    "studentFact",
    (row) =>
      row.key
        ? `${row.scope ?? ""}::${row.subjectId ?? ""}::${row.window ?? ""}::${row.key}`
        : `raw:${JSON.stringify(row)}`,
    newerOf(["computedAt", "observedAt"]),
    remapStudentFact(mapTopIdB, mapDiscIdB),
    remapStudentFact(mapTopIdA, mapDiscIdA),
  );
  const mergedMentorFinding = mergeKeyedCollection(
    "mentorFinding",
    (row) =>
      row.instanceKey
        ? `instance:${row.instanceKey}`
        : row.shapeKey
          ? `shape:${row.shapeKey}:${JSON.stringify(row.subjects ?? [])}`
          : `raw:${JSON.stringify(row)}`,
    (existing, incoming) => {
      const winner =
        String(incoming.lastSeenAt ?? "") > String(existing.lastSeenAt ?? "")
          ? { ...incoming, id: existing.id }
          : existing;
      for (const field of [
        "timesSeen",
        "distinctDays",
        "timesDelivered",
        "timesAccepted",
        "timesDismissed",
      ]) {
        winner[field] = Math.max(
          Number(existing[field]) || 0,
          Number(incoming[field]) || 0,
        );
      }
      if (existing.state === "promoted" || incoming.state === "promoted") {
        winner.state = "promoted";
        winner.promotedAt =
          winner.promotedAt ?? existing.promotedAt ?? incoming.promotedAt;
      }
      return winner;
    },
    remapFindingSubjects(mapTopIdB, mapDiscIdB),
    remapFindingSubjects(mapTopIdA, mapDiscIdA),
  );
  const mergedAiKeyStat = mergeKeyedCollection(
    "aiKeyStat",
    (row) =>
      row.id
        ? `id:${row.id}`
        : `raw:${row.fingerprint ?? ""}:${row.provider ?? ""}:${row.model ?? ""}:${row.day ?? ""}`,
    (existing, incoming) => {
      const winner = newerOf(["updatedAt", "lastUsedAt"])(existing, incoming);
      return {
        ...winner,
        uses: Math.max(Number(existing.uses) || 0, Number(incoming.uses) || 0),
        failures: Math.max(
          Number(existing.failures) || 0,
          Number(incoming.failures) || 0,
        ),
      };
    },
  );
  // Estado do usuário na base própria. Favorito/revisão: chave natural é
  // o qid string (`base:<id>`) — nunca remapear, senão a referência à
  // questão quebra. Caderno próprio: id numérico, colisão com conteúdo
  // distinto remapeia (mergeKeyedCollection), duplicata idêntica dedupe.
  const mergedQuestionBookmarks = mergeKeyedCollection(
    "questionBookmarks",
    (row) =>
      row.id || row.questionId
        ? `qid:${row.id ?? row.questionId}`
        : `raw:${JSON.stringify(row)}`,
    newerOf(["createdAt"]),
  );
  const mergedQuestionReviewState = mergeKeyedCollection(
    "questionReviewState",
    (row) =>
      row.id || row.questionId
        ? `qid:${row.id ?? row.questionId}`
        : `raw:${JSON.stringify(row)}`,
    (a, b) => {
      const latest = newerOf(["updatedAt"])(a, b);
      if (!a.appliedAttemptIds && !b.appliedAttemptIds) return latest;
      return {
        ...latest,
        baseline: latest.baseline ?? a.baseline ?? b.baseline,
        appliedAttemptIds: [
          ...new Set([
            ...(a.appliedAttemptIds ?? []),
            ...(b.appliedAttemptIds ?? []),
          ]),
        ],
      };
    },
  );
  const byAttempt = new Map(finalAttempts.map((a) => [a.id, a]));
  for (const review of mergedQuestionReviewState) {
    const ids: string[] = review.appliedAttemptIds ?? [];
    if (!ids.length || !ids.every((id) => byAttempt.has(id))) continue;
    const rows = ids.map((id) => byAttempt.get(id)!);
    Object.assign(
      review,
      reviewFromAttempts(review, rows, effectiveUserId, review.questionId),
    );
  }
  // Uma cópia antiga pode trazer de volta o erro que a edição removeu.
  for (const id of editedIds) {
    const attempt = byAttempt.get(id);
    if (!attempt?.correction) continue;
    const effects = attemptEffects(
      attempt,
      finalAttempts,
      finalErrors,
      undefined,
      effectiveUserId,
    );
    if (effects.removeId) {
      const index = finalErrors.findIndex((e) => e.id === effects.removeId);
      if (index >= 0) finalErrors.splice(index, 1);
    }
    if (effects.error?.id) {
      const target = finalErrors.find((e) => e.id === effects.error?.id);
      if (target) Object.assign(target, effects.error);
    }
  }
  const mergedQuestionSets = mergeKeyedCollection(
    "questionSets",
    (row) =>
      row.id != null
        ? `set:${row.id}:${row.createdAt ?? ""}:${row.name ?? ""}`
        : `raw:${JSON.stringify(row)}`,
    newerOf(["updatedAt", "createdAt"]),
  );

  // Extras: união por chave (A, o aparelho atual, vence). cadernosBrowser
  // e mentorSessions já foram promovidos às coleções próprias acima.
  const mergedExtraCollections = mergeKeyedCollection(
    "extraCollections",
    (row) =>
      typeof row.key === "string"
        ? `key:${row.key}`
        : `raw:${JSON.stringify(row)}`,
    (existing) => existing,
  ).filter(
    (row) => row?.key !== "cadernosBrowser" && row?.key !== "mentorSessions",
  );

  const mergedDb: MergedDatabase = {
    users: [primaryUser],
    disciplines: finalDisciplines,
    topics: finalTopics,
    revisions: finalRevisions,
    mockExams: Array.from(canonicalMockExams.values()),
    notes: Array.from(canonicalNotes.values()),
    flashcards: Array.from(canonicalFlashcards.values()),
    questionErrors: finalErrors,
    essays: Array.from(canonicalEssays.values()),
    browserSnapshots: Array.from(canonicalSnapshots.values()),
    questionAttempts: finalAttempts,
    questionBookmarks: mergedQuestionBookmarks,
    questionReviewState: mergedQuestionReviewState,
    questionSets: mergedQuestionSets,
    subjectiveAnswers: Array.from(canonicalSubjective.values()),
    conceptConfusions: Array.from(canonicalConfusions.values()),
    mentorSessions: Array.from(canonicalMentorSessions.values()),
    mentorThread: mergedMentorThreads,
    mentorMessage: mergedMentorMessages,
    mentorFact: mergedMentorFacts,
    mentorAgenda: mergedMentorAgenda,
    mentorTurn: mergedMentorTurns,
    mentorOpportunity: mergedMentorOpportunity,
    studentFact: mergedStudentFact,
    mentorFinding: mergedMentorFinding,
    aiKeyStat: mergedAiKeyStat,
    extraCollections: mergedExtraCollections,
    cadernosBrowser: mergedCadernos,
    counters: {},
    _mergeReport: {
      disciplinesCount: finalDisciplines.length,
      topicsCount: finalTopics.length,
      questionErrorsCount: finalErrors.length,
      revisionsCount: finalRevisions.length,
      totalQuestionsResolved: finalTopics.reduce(
        (s, t) => s + (t.performance?.questionsResolved || 0),
        0,
      ),
      overlapDisciplines,
      overlapTopics,
      overlapErrors,
      overlapDetails: overlapDetails.slice(0, 20),
    },
  };

  // Coleção/campo desconhecido (versão mais nova do app no outro
  // aparelho): preserva em vez de descartar. Array une com dedupe por
  // conteúdo; escalar/record fica o de A, ou o de B se A não tiver.
  const handledKeys = new Set([
    ...DATABASE_ARRAY_COLLECTION_SET,
    "cadernosBrowser",
    "counters",
    "_mergeReport",
  ]);
  for (const source of [safeB, safeA]) {
    for (const [key, value] of Object.entries(source)) {
      if (handledKeys.has(key) || value === undefined) continue;
      if (Array.isArray(value)) {
        if (!Array.isArray(mergedDb[key])) {
          mergedDb[key] = mergeKeyedCollection(
            key,
            (row) => `raw:${JSON.stringify(row)}`,
            (existing) => existing,
          );
        }
      } else if (!(key in mergedDb)) {
        mergedDb[key] = value;
      }
    }
  }

  // Contadores: nenhum some e nenhum regride. Para cada coleção do
  // resultado (e cada contador que existia em qualquer lado),
  // counter = max(counterA, counterB, maior id, quantidade de linhas).
  const countersA = (safeA.counters ?? {}) as Record<string, number>;
  const countersB = (safeB.counters ?? {}) as Record<string, number>;
  const mergedCounters: Record<string, number> = {};
  const counterKeys = new Set([
    ...Object.keys(countersA),
    ...Object.keys(countersB),
    ...Object.keys(mergedDb).filter((key) => Array.isArray(mergedDb[key])),
  ]);
  for (const key of counterKeys) {
    mergedCounters[key] = counterFloor(
      mergedDb[key],
      countersA[key],
      countersB[key],
    );
  }
  mergedDb.counters = mergedCounters;

  return mergedDb;
}
