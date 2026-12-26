/**
 * Captura do Browser (v6.9.5) — servidor.
 *
 * Concentra o que antes vivia espalhado no endpoint /api/browser/increment:
 * classificação da questão (local primeiro, IA só como último recurso), registro
 * da tentativa, pendência de classificação, evento "estudou hoje" e a conclusão
 * automática de UMA revisão de teste por bloco de N questões.
 *
 * Regras que NÃO podem ser quebradas aqui:
 * - nada de rede para o Browser: o serviço só recebe o texto que o app já capturou;
 * - a IA recebe apenas rótulo + trecho do enunciado + lista de disciplinas/tópicos;
 * - nunca cria disciplina/tópico sozinho quando a confiança é baixa (pendência);
 * - nunca mexe na geração 25/50 (`shared/scheduling.ts` intocado): só conclui
 *   revisões que já existem, e o desfazer é `markRevisionCompleted(..., false)`.
 */
import { randomUUID } from "node:crypto";
import * as storage from "./jsonStorage";
import { classifyBrowserQuestion } from "./browserQuestionClassifier";
import {
  countTopicAnswersOnDate,
  pickTestRevisionToAutoComplete,
  pickTheoryRevisionSuggestion,
} from "./browserStudyCalendar";
import { normalizeBrowserLabel } from "../shared/browserLabels";
import { localDayFrom, localDayISO } from "../shared/localDay";
import { formatDateForDb } from "../shared/scheduling";
import type { QuestionAttempt, UserSettings } from "../shared/types";

export const BROWSER_MAX_SECONDS = 600;
export const DEFAULT_AUTO_COMPLETE_TEST_AFTER = 5;

export type BrowserAnswerInput = {
  captureId?: string;
  cadernoId?: string;
  cadernoUrl?: string;
  disciplina?: string;
  assunto?: string;
  questionLabel?: string;
  questionStatement?: string;
  correctAdd?: number;
  errorAdd?: number;
  timeSpentSeconds?: number;
  dedupKey?: string;
  questionSignature?: string;
  questionId?: string;
};

export type BrowserAutoCompleted = {
  revisionId: number;
  topicId: number;
  topicName: string;
  scheduledDate: string;
  answersToday: number;
};

export type BrowserTheorySuggestion = {
  revisionId: number;
  topicId: number;
  topicName: string;
  scheduledDate: string;
};

export type BrowserAnswerResult = {
  ok: true;
  pending: boolean;
  topicId: number | null;
  topicName?: string;
  disciplineId: number | null;
  attemptId: string | null;
  reason: string;
  matchedBy?: string;
  autoCompleted: BrowserAutoCompleted | null;
  theorySuggestion: BrowserTheorySuggestion | null;
};

function clampSeconds(value: unknown): number | undefined {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.max(1, Math.min(BROWSER_MAX_SECONDS, Math.round(seconds)));
}

function autoCompleteThreshold(settings: UserSettings | undefined): number {
  const raw = Number((settings as any)?.autoCompleteTestAfter);
  if (!Number.isFinite(raw)) return DEFAULT_AUTO_COMPLETE_TEST_AFTER;
  return Math.max(0, Math.trunc(raw));
}

function todayIso(now = new Date()): string {
  return formatDateForDb(now);
}

/**
 * Registra UMA resposta vinda do Browser.
 * Lança Error com `status` quando o payload é inválido (o endpoint traduz).
 */
export async function handleBrowserAnswer(
  userId: number,
  input: BrowserAnswerInput,
): Promise<BrowserAnswerResult> {
  const correctAdd = Math.abs(Number(input.correctAdd) || 0);
  const errorAdd = Math.abs(Number(input.errorAdd) || 0);
  if (correctAdd + errorAdd > 1) {
    const error: any = new Error(
      "Incremento inválido: cada resposta registra no máximo uma questão.",
    );
    error.status = 400;
    throw error;
  }
  const isError = errorAdd === 1;

  const assunto = String(input.assunto ?? "").trim();
  const browserLabel = String(input.questionLabel ?? "").trim() || assunto;
  const browserDiscipline = String(input.disciplina ?? "").trim();
  if (!assunto && !browserLabel) {
    const error: any = new Error("Assunto obrigatório");
    error.status = 400;
    throw error;
  }

  const settings = await storage.getUserSettings(userId);
  const disciplines = await storage.getDisciplinesByUser(userId);
  const topics = await storage.getTopicsByUser(userId);

  if (browserDiscipline && storage.isDisciplineNameBlocked(userId, browserDiscipline)) {
    const error: any = new Error(
      "Disciplina excluída pelo usuário; recriação automática bloqueada.",
    );
    error.status = 400;
    throw error;
  }

  const classification = await classifyBrowserQuestion({
    userId,
    browserDiscipline,
    browserLabel,
    statementSnippet: String(input.questionStatement ?? "").slice(0, 600),
    disciplines: disciplines.map((d) => ({ id: d.id, name: d.name })),
    topics: topics.map((t) => ({
      id: t.id,
      name: t.name,
      disciplineId: t.disciplineId,
    })),
    settings: {
      browserDisciplineAliases: settings?.browserDisciplineAliases,
      browserTopicAliases: settings?.browserTopicAliases,
      browserLabelAiCache: settings?.browserLabelAiCache,
      aiProvider: settings?.aiProvider,
      aiApiKey: settings?.aiApiKey,
      browserAiClassifyPerHour: settings?.browserAiClassifyPerHour,
    },
  });

  // Cache por rótulo: cada rótulo custa no máximo UMA chamada de IA na vida.
  if (classification.aiCacheEntry) {
    const cache = { ...(settings?.browserLabelAiCache || {}) };
    cache[classification.aiCacheEntry.key] = classification.aiCacheEntry.value;
    await storage.updateUserSettings(userId, { browserLabelAiCache: cache });
  }

  const resolvedTopic =
    classification.topicId !== null
      ? topics.find((topic) => topic.id === classification.topicId) || null
      : null;
  const resolvedDisciplineId =
    resolvedTopic?.disciplineId ?? classification.disciplineId ?? null;

  const questionKey =
    input.questionSignature || input.questionId || input.dedupKey || undefined;
  const seconds = clampSeconds(input.timeSpentSeconds);
  const statementSnippet = String(input.questionStatement ?? "")
    .slice(0, 600)
    .trim();

  const attemptPayload: Omit<QuestionAttempt, "id" | "createdAt"> & {
    id?: string;
    createdAt?: string;
  } = {
    id: input.captureId ?? "att-" + randomUUID(),
    topicId: resolvedTopic ? resolvedTopic.id : null,
    disciplineId: resolvedDisciplineId ?? undefined,
    questionId: questionKey,
    questionSignature: input.questionSignature || undefined,
    answered: true,
    correct: !isError,
    confidence: null,
    confidencePhase: null,
    seconds,
    source: "browser",
    browserLabel: browserLabel || undefined,
    browserDiscipline: browserDiscipline || undefined,
    statementSnippet: statementSnippet || undefined,
    pendingClassification: resolvedTopic
      ? null
      : {
          browserLabel: browserLabel || "Sem rótulo",
          browserDiscipline,
          suggestion: classification.suggestion,
          reason: classification.reason,
          since: new Date().toISOString(),
        },
  };

  let duplicate = false;
  const attempt = await storage.recordQuestionAttempt(
    userId,
    attemptPayload,
    undefined,
    () => {
      duplicate = true;
    },
  );

  // A persistência pode ter reconhecido um eco após o cache HTTP expirar.
  if (!resolvedTopic || duplicate) {
    return {
      ok: true,
      pending: !resolvedTopic,
      topicId: resolvedTopic?.id ?? null,
      disciplineId: resolvedDisciplineId,
      attemptId: attempt?.id ?? null,
      reason: classification.reason,
      matchedBy: classification.source,
      autoCompleted: null,
      theorySuggestion: null,
    };
  }

  await storage.adjustTopicPerformance(resolvedTopic.id, userId, {
    correct: isError ? 0 : 1,
    errors: isError ? 1 : 0,
  });

  const nowIso = new Date().toISOString();
  // v6.9.12 (B): "estudou hoje" é o dia do ALUNO. `slice(0, 10)` de um ISO é
  // UTC — depois das 21h em Brasília gravava o tópico no dia seguinte.
  await storage.logTopicStudiedToday(
    userId,
    resolvedTopic.id,
    localDayFrom(nowIso) || localDayISO(),
  );

  if (seconds) {
    try {
      if (resolvedDisciplineId) {
        const discipline = (await storage.getDisciplinesByUser(userId)).find(
          (item) => item.id === resolvedDisciplineId,
        );
        if (discipline) {
          await storage.updateDiscipline(resolvedDisciplineId, userId, {
            studyTimeSeconds: (discipline.studyTimeSeconds || 0) + seconds,
          });
        }
      }
      await storage.updateTopic(resolvedTopic.id, userId, {
        studyTimeSeconds: (resolvedTopic.studyTimeSeconds || 0) + seconds,
      });
    } catch (error) {
      console.warn(
        "[Browser] Falha ao somar tempo de estudo:",
        (error as Error)?.message,
      );
    }
  }

  // Calendário: concluir no máximo UMA revisão de teste por bloco de N
  const threshold = autoCompleteThreshold(settings);
  let autoCompleted: BrowserAutoCompleted | null = null;
  let theorySuggestion: BrowserTheorySuggestion | null = null;
  try {
    const today = todayIso();
    const allAttempts = await storage.getAllQuestionAttempts(userId);
    const { total: answersToday } = countTopicAnswersOnDate(
      allAttempts as any,
      resolvedTopic.id,
      today,
    );
    const revisions = (await storage.getRevisionsByUser(userId)) as any[];

    if (threshold > 0 && answersToday > 0 && answersToday % threshold === 0) {
      const candidate = pickTestRevisionToAutoComplete({
        revisions: revisions as any,
        topicId: resolvedTopic.id,
        today,
        answersToday,
        threshold,
      });
      if (candidate) {
        await storage.markRevisionCompleted(candidate.id, userId, true);
        await storage.logAutoRevisionEvent(
          userId,
          candidate.id,
          resolvedTopic.id,
          `${answersToday} questões do tópico hoje (limite ${threshold})`,
          nowIso,
        );
        autoCompleted = {
          revisionId: candidate.id,
          topicId: resolvedTopic.id,
          topicName: resolvedTopic.name,
          scheduledDate: candidate.scheduledDate,
          answersToday,
        };
      }
    }

    const theory = pickTheoryRevisionSuggestion({
      revisions: revisions as any,
      topicId: resolvedTopic.id,
      today,
    });
    if (theory) {
      theorySuggestion = {
        revisionId: theory.id,
        topicId: resolvedTopic.id,
        topicName: resolvedTopic.name,
        scheduledDate: theory.scheduledDate,
      };
    }
  } catch (error) {
    console.warn(
      "[Browser] Falha na automação do calendário:",
      (error as Error)?.message,
    );
  }

  return {
    ok: true,
    pending: false,
    topicId: resolvedTopic.id,
    topicName: resolvedTopic.name,
    disciplineId: resolvedDisciplineId,
    attemptId: attempt?.id ?? null,
    reason: classification.reason,
    matchedBy: classification.source,
    autoCompleted,
    theorySuggestion,
  };
}

export type BrowserLiveItem = {
  id: string;
  at: string;
  questionId?: string;
  correct: boolean;
  source: string;
  topicId: number | null;
  topicName?: string;
  disciplineName?: string;
  pending: boolean;
};

export type BrowserLiveAttempt = {
  id: string;
  at: string;
  topicId: number | null;
  correct: boolean;
  source: string;
  /** v6.9.7 (item 1): confiança declarada, para a calibração da sessão. */
  confidence?: "chute" | "acho" | "certeza" | null;
  confidencePhase?: "before_result" | "after_result" | null;
  answered?: boolean;
  disciplineId?: number;
};

export type BrowserLiveActivity = {
  since: string;
  until: string;
  count: number;
  correct: number;
  errors: number;
  pending: number;
  items: BrowserLiveItem[];
  /** Todas as tentativas da janela (o relatório da sessão sai daqui). */
  attempts: BrowserLiveAttempt[];
  lastCaptureAt: string | null;
  autoCompleted: Array<BrowserAutoCompleted & { at: string }>;
  /** Revisão de teoria pendente de um tópico que o usuário acabou de treinar. */
  theorySuggestion: BrowserTheorySuggestion | null;
  autoCompleteThreshold: number;
};

/** Tudo o que a Sessão Guiada precisa mostrar ao vivo, em uma chamada. */
export async function buildBrowserLiveActivity(
  userId: number,
  sinceIso: string,
  untilIso?: string,
  limit = 8,
): Promise<BrowserLiveActivity> {
  const sinceMs = Date.parse(sinceIso);
  const untilMs = untilIso ? Date.parse(untilIso) : Date.now();
  const safeSince = Number.isFinite(sinceMs) ? sinceMs : 0;
  const safeUntil = Number.isFinite(untilMs) ? untilMs : Date.now();

  const attempts = await storage.getAllQuestionAttempts(userId);
  const topics = await storage.getTopicsByUser(userId);
  const disciplines = await storage.getDisciplinesByUser(userId);
  const settings = await storage.getUserSettings(userId);
  const revisions = await storage.getRevisionsByUser(userId);

  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const disciplineById = new Map(
    disciplines.map((discipline) => [discipline.id, discipline]),
  );

  const inWindow = attempts.filter((attempt) => {
    if (attempt.source === "base") return false;
    const at = Date.parse(String(attempt.createdAt || ""));
    return Number.isFinite(at) && at >= safeSince && at <= safeUntil;
  });

  const items: BrowserLiveItem[] = inWindow
    .slice(-Math.max(1, limit))
    .map((attempt) => {
      const topic =
        attempt.topicId !== null && attempt.topicId !== undefined
          ? topicById.get(attempt.topicId)
          : undefined;
      const disciplineId = topic?.disciplineId ?? attempt.disciplineId;
      const discipline = disciplineId
        ? disciplineById.get(disciplineId)
        : undefined;
      return {
        id: String(attempt.id),
        at: String(attempt.createdAt || ""),
        questionId: attempt.questionId,
        correct: !!attempt.correct,
        source: attempt.source || "manual",
        topicId: attempt.topicId ?? null,
        topicName: topic?.name,
        disciplineName: discipline?.name,
        pending: !!attempt.pendingClassification,
      };
    });

  // Revisões concluídas automaticamente pelo SOE dentro da janela.
  const autoEvents = (settings?.studyEvents || []).filter((event) =>
    String(event.id || "").startsWith("auto-test-"),
  );
  const autoCompleted: Array<BrowserAutoCompleted & { at: string }> = [];
  for (const event of autoEvents) {
    const at = Date.parse(String(event.occurredAt || ""));
    if (!Number.isFinite(at) || at < safeSince || at > safeUntil) continue;
    const revisionId = Number(String(event.id).replace("auto-test-", ""));
    const revision = revisions.find((item) => item.id === revisionId);
    // Só continua listado enquanto a revisão seguir concluída (desfazer remove).
    if (!revision || !revision.completed) continue;
    autoCompleted.push({
      revisionId,
      topicId: revision.topicId,
      topicName: event.topicName || topicById.get(revision.topicId)?.name || "",
      scheduledDate: revision.scheduledDate,
      answersToday: countTopicAnswersOnDate(
        attempts as any,
        revision.topicId,
        todayIso(),
      ).total,
      at: String(event.occurredAt || ""),
    });
  }

  const lastCaptureAt =
    inWindow.length > 0
      ? String(inWindow[inWindow.length - 1].createdAt || "")
      : null;

  // Revisão de TEORIA não é concluída sozinha: o app pergunta. Aqui só
  // sinalizamos a primeira pendência dos tópicos treinados na janela.
  let theorySuggestion: BrowserTheorySuggestion | null = null;
  try {
    const today = todayIso();
    const trainedTopicIds = new Set<number>();
    for (const attempt of inWindow) {
      if (attempt.topicId !== null && attempt.topicId !== undefined) {
        trainedTopicIds.add(attempt.topicId);
      }
    }
    for (const topicId of trainedTopicIds) {
      const theory = pickTheoryRevisionSuggestion({
        revisions: revisions as any,
        topicId,
        today,
      });
      if (theory) {
        theorySuggestion = {
          revisionId: theory.id,
          topicId,
          topicName: topicById.get(topicId)?.name || "",
          scheduledDate: theory.scheduledDate,
        };
        break;
      }
    }
  } catch {
    theorySuggestion = null;
  }

  return {
    since: new Date(safeSince).toISOString(),
    until: new Date(safeUntil).toISOString(),
    count: inWindow.length,
    correct: inWindow.filter((attempt) => attempt.correct).length,
    errors: inWindow.filter((attempt) => !attempt.correct).length,
    pending: inWindow.filter((attempt) => !!attempt.pendingClassification)
      .length,
    items,
    attempts: inWindow.map((attempt) => ({
      id: String(attempt.id),
      at: String(attempt.createdAt || ""),
      topicId: attempt.topicId ?? null,
      correct: !!attempt.correct,
      source: attempt.source || "manual",
      confidence: attempt.confidence ?? null,
      confidencePhase: attempt.confidencePhase ?? null,
      answered: attempt.answered !== false,
      disciplineId: attempt.disciplineId,
    })),
    lastCaptureAt,
    autoCompleted,
    theorySuggestion,
    autoCompleteThreshold: autoCompleteThreshold(settings),
  };
}

export async function addManualAnswer(
  userId: number,
  input: {
    correct: boolean;
    topicId?: number | null;
    kind?: "correct" | "error";
  },
): Promise<{
  ok: boolean;
  attemptId?: string;
  topicId?: number;
  message?: string;
}> {
  const topics = await storage.getTopicsByUser(userId);
  const topicId = Number(input.topicId);
  const topic = Number.isFinite(topicId)
    ? topics.find((item) => item.id === topicId)
    : undefined;
  if (!topic) {
    return { ok: false, message: "Escolha o tópico da sessão para registrar." };
  }
  const correct = !!input.correct;
  const attempt = await storage.recordQuestionAttempt(userId, {
    topicId: topic.id,
    disciplineId: topic.disciplineId,
    answered: true,
    correct,
    confidence: null,
    confidencePhase: null,
    source: "manual",
  });
  await storage.adjustTopicPerformance(topic.id, userId, {
    correct: correct ? 1 : 0,
    errors: correct ? 0 : 1,
  });
  await storage.logTopicStudiedToday(userId, topic.id);
  return { ok: true, attemptId: attempt?.id, topicId: topic.id };
}

export async function undoLastAnswer(
  userId: number,
  input: { since: string },
): Promise<{
  ok: boolean;
  undone?: { id: string; topicId: number | null; correct: boolean };
  message?: string;
}> {
  const sinceMs = Date.parse(input.since);
  const attempts = await storage.getAllQuestionAttempts(userId);
  const candidates = attempts.filter((attempt) => {
    const at = Date.parse(String(attempt.createdAt || ""));
    if (!Number.isFinite(at)) return false;
    if (Number.isFinite(sinceMs) && at < sinceMs) return false;
    return attempt.source !== "simulado" && attempt.source !== "base";
  });
  const last = candidates[candidates.length - 1];
  if (!last) return { ok: false, message: "Nenhuma resposta para desfazer." };

  await storage.deleteQuestionAttempt(userId, String(last.id));
  if (last.topicId !== null && last.topicId !== undefined) {
    await storage.adjustTopicPerformance(last.topicId, userId, {
      correct: last.correct ? -1 : 0,
      errors: last.correct ? 0 : -1,
    });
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

export type PendingClassificationGroup = {
  browserLabel: string;
  browserDiscipline: string;
  count: number;
  lastAt: string;
  reason?: string;
  suggestion?: {
    disciplineId?: number | null;
    topicId?: number | null;
    createDiscipline?: string;
    createTopic?: string;
    confidence: number;
    reason: string;
  } | null;
  suggestedTopicName?: string;
  suggestedDisciplineName?: string;
};

export async function listPendingClassifications(
  userId: number,
): Promise<{ groups: PendingClassificationGroup[]; total: number }> {
  const attempts = await storage.getAllQuestionAttempts(userId);
  const topics = await storage.getTopicsByUser(userId);
  const disciplines = await storage.getDisciplinesByUser(userId);
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const disciplineById = new Map(
    disciplines.map((discipline) => [discipline.id, discipline]),
  );

  const groups = new Map<
    string,
    PendingClassificationGroup & { order: number }
  >();
  let total = 0;
  for (const attempt of attempts) {
    const pending = attempt.pendingClassification;
    if (!pending) continue;
    total += 1;
    const key = normalizeBrowserLabel(pending.browserLabel || "") || "sem-rotulo";
    const current = groups.get(key);
    if (current) {
      current.count += 1;
      if (String(attempt.createdAt) > current.lastAt) {
        current.lastAt = String(attempt.createdAt);
      }
      continue;
    }
    const suggestion = pending.suggestion || null;
    const suggestedTopic = suggestion?.topicId
      ? topicById.get(suggestion.topicId)
      : undefined;
    const suggestedDisciplineId =
      suggestion?.disciplineId ?? suggestedTopic?.disciplineId ?? null;
    const suggestedDiscipline = suggestedDisciplineId
      ? disciplineById.get(suggestedDisciplineId)
      : undefined;
    groups.set(key, {
      browserLabel: pending.browserLabel || "Sem rótulo",
      browserDiscipline: pending.browserDiscipline || "",
      count: 1,
      lastAt: String(attempt.createdAt || ""),
      reason: pending.reason,
      suggestion,
      suggestedTopicName: suggestedTopic?.name,
      suggestedDisciplineName: suggestedDiscipline?.name,
      order: 0,
    });
  }

  const list = Array.from(groups.values())
    .sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))
    .map(({ order, ...rest }) => rest);
  return { groups: list, total };
}

export type ResolvePendingInput = {
  browserLabel: string;
  action: "assign" | "create" | "ignore";
  topicId?: number | null;
  newTopicName?: string;
  disciplineId?: number | null;
};

/**
 * Aplica a decisão do usuário sobre um rótulo do Browser:
 * - grava o alias (próximas questões do mesmo rótulo resolvem sozinhas);
 * - reatribui retroativamente as tentativas pendentes daquele rótulo;
 * - atualiza `topic.performance` com a contagem EXATA (nunca duplica, nunca
 *   reduz: só soma o que ainda não havia sido contado).
 */
export async function resolvePendingClassification(
  userId: number,
  input: ResolvePendingInput,
): Promise<{
  ok: boolean;
  updated: number;
  topicId: number | null;
  topicName?: string;
  message?: string;
}> {
  const labelKey = normalizeBrowserLabel(input.browserLabel || "");
  if (!labelKey)
    return { ok: false, updated: 0, topicId: null, message: "Rótulo vazio." };

  let topicId: number | null = null;
  let topicName: string | undefined;

  if (input.action === "create") {
    const disciplineId = Number(input.disciplineId);
    const name = String(input.newTopicName || "").trim();
    if (!Number.isFinite(disciplineId) || !name) {
      return {
        ok: false,
        updated: 0,
        topicId: null,
        message: "Informe a disciplina e o nome do tópico.",
      };
    }
    const disciplines = await storage.getDisciplinesByUser(userId);
    if (!disciplines.some((discipline) => discipline.id === disciplineId)) {
      return {
        ok: false,
        updated: 0,
        topicId: null,
        message: "Disciplina não encontrada.",
      };
    }
    const created = await storage.createTopic({
      userId,
      disciplineId,
      name,
      // v6.9.15 (C4): dia local do aluno (era ISO completo, dia UTC).
      studyDate: localDayISO(),
      notes: null,
    });
    topicId = created.id;
    topicName = name;
  } else if (input.action === "assign") {
    const requested = Number(input.topicId);
    const topics = await storage.getTopicsByUser(userId);
    const topic = topics.find((item) => item.id === requested);
    if (!topic) {
      return {
        ok: false,
        updated: 0,
        topicId: null,
        message: "Tópico não encontrado.",
      };
    }
    topicId = topic.id;
    topicName = topic.name;
  } else if (input.action !== "ignore") {
    return { ok: false, updated: 0, topicId: null, message: "Ação inválida." };
  }

  const settings = await storage.getUserSettings(userId);
  const attempts = await storage.getAllQuestionAttempts(userId);
  const topics = await storage.getTopicsByUser(userId);
  const resolveDisciplineId = (id: number | null): number | undefined => {
    if (id === null) return undefined;
    return topics.find((item) => item.id === id)?.disciplineId;
  };
  const targetDisciplineId = resolveDisciplineId(topicId);
  const pending = attempts.filter(
    (attempt) =>
      !!attempt.pendingClassification &&
      normalizeBrowserLabel(attempt.pendingClassification.browserLabel || "") ===
        labelKey,
  );

  let correct = 0;
  let errors = 0;
  for (const attempt of pending) {
    if (topicId !== null) {
      if (attempt.correct) correct += 1;
      else errors += 1;
    }
    await storage.updateQuestionAttempt(userId, String(attempt.id), {
      topicId,
      disciplineId: targetDisciplineId ?? attempt.disciplineId,
      pendingClassification: null,
      reclassifiedAt: new Date().toISOString(),
    });
  }

  if (topicId !== null && pending.length > 0) {
    await storage.adjustTopicPerformance(topicId, userId, {
      correct,
      errors,
    });
    await storage.logTopicStudiedToday(userId, topicId);
  }

  if (topicId !== null) {
    const aliasKey = labelKey;
    const aliases = { ...(settings?.browserTopicAliases || {}) };
    aliases[aliasKey] = topicId;
    await storage.updateUserSettings(userId, { browserTopicAliases: aliases });
  }

  return {
    ok: true,
    updated: pending.length,
    topicId,
    topicName,
    message:
      input.action === "ignore"
        ? `${pending.length} tentativa(s) ignorada(s).`
        : `${pending.length} tentativa(s) classificada(s).`,
  };
}
