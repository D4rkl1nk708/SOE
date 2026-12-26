import { declaredStudyPreference } from "../shared/mentorMemory";
import { selectMentorMission } from "../shared/mentorEpisode";
/**
 * Mentor Router — SOE v10
 * Features: Perfil de Pontos Fracos, Briefing Diário, Sessão Adaptativa, Diagnóstico Pós-Erro
 */

import { protectedProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as storage from "./jsonStorage";
import { addLocalDays, localDayFrom, localDayISO } from "../shared/localDay";
import { classifyTutorIntent, decideTutorMove } from "../shared/tutorPolicy";
import {
  buildTutorContext,
  fallbackTutorReply,
  guardTutorReply,
} from "./tutorGuard";
import fs from "fs";
import path from "path";

import { callAiProvider } from "./aiProviders";
import {
  decideMentorDelivery,
  extractNumbers,
  buildTemplate,
  computeContextHash,
  factsToPolicyFacts,
  stableHash,
  type MentorPolicyContext,
  type MentorRecadoFormato,
  mentorPauseSkipReason,
  mentorPausedUntil,
  type MentorPolicyData,
} from "../shared/mentorPolicy";
import {
  activeFacts,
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
} from "../shared/mentorMemory";
import {
  buildMentorSignals,
  daysSinceLocalDay,
  nextExamInDays,
} from "../shared/mentorSignals";
import {
  MENTOR_WEEK_DAYS,
  mentorFormatInstruction,
  mentorHistoryBlock,
  mentorIntentFallback,
  mentorIntentPrompt,
  mentorIntentsWithData,
  planMentorWeek,
} from "../shared/mentorWeek";
import { mentorNotificationBody } from "../shared/mentorRecado";
import {
  EXPLICIT_CONTEXT_FIELDS,
  contextCompleteness,
  type ExplicitLearnerContext,
} from "../shared/mentorLearnerState";
import {
  buildMentorFullContext,
  isBankMetaFresh,
  mentorContextPolicyFragment,
  type MentorFullContext,
} from "../shared/mentorContext";
import {
  MENTOR_IGNORE_AFTER_MS,
  MENTOR_RECADO_VALIDITY_MS,
  buildMentorErrorPattern,
  buildMentorRevisionBatch,
  buildMentorRevisionQueue,
  buildMentorSignalsV2,
  learnMentorPreferences,
  mentorFactIsNovel,
  sanitizeMentorFeedbackEvents,
  type MentorFeedbackEvent,
  type MentorFeedbackType,
} from "../shared/mentorProactiveV2";
import {
  buildDeclaredAbsenceFact,
  isDeclaredAbsenceSignal,
} from "../shared/mentorDeclaredAbsence";
import { parseAiJson } from "./aiJson";
import { aiRetryMessage } from "../shared/aiRotation";
import { runMentorProactiveCycle } from "./mentorProactive";
import { dispatchMentorAgendaServer } from "./mentorAgendaDispatch";
import {
  buildMentorExtraSignals,
  buildPersistentMentorPlan,
  isMentorExtraIntent,
  mentorSlotFits,
  sanitizeMentorPersistedPlan,
  type MentorBeatIntent,
  type MentorDayLoad,
  type MentorProgressData,
} from "./mentorBeatV21";
import {
  mentorClockLine,
  mentorHistoryLine,
  mentorLocalDay,
  mentorTimeZone,
} from "../shared/mentorClock";
import {
  MENTOR_FOLLOWUP_ACK_KIND,
  decideMentorFollowUpChat,
  mentorFollowUpUserText,
} from "../shared/mentorFollowUp";
import {
  mentorCapabilitiesPromptBlock,
  type MentorPlatform,
} from "../shared/mentorCapabilities";
import { dueQuestionErrorRetests } from "../shared/errorNotebook";
import {
  collectStudyActivity,
  deriveStudyStreakFromData,
} from "../shared/studyStreak";
import { buildMentorEfficacyPanel } from "../shared/mentorEfficacy";
import { buildMentorNativeGuard } from "../shared/mentorNativeGuard";
import {
  mentorIntentControlAllows,
  sanitizeMentorDeliveryWindows,
  type MentorDeliveryWindow,
  type MentorNativeQuietWindow,
} from "../shared/mentorQuiet";
import {
  buildMentorNativeSnapshotBase,
  buildMentorProactiveConfig,
  finalizeMentorNativeSnapshot,
} from "../shared/mentorNativeSnapshot";
import { mentorWhyNow } from "../shared/mentorProactiveV2";
import {
  sanitizeMentorBankMeta,
  type MentorBankMeta,
} from "../shared/mentorQuestionBank";
import {
  mentorReactionInvalidMessage,
  mentorReactionsPromptBlock,
  normalizeMentorReactionEmoji,
  parseMentorReactBlocks,
} from "../shared/mentorReactions";

/**
 * Sem cooldown, sem silêncio noturno e sem teto por padrão: o Mentor fala
 * quando e quanto quiser. Limite só vale se o aluno definiu explicitamente
 * em settings (mentorDailyCap > 0, mentorQuietWindow objeto,
 * mentorDeliveryWindows não-vazio). Pausa explícita e controle por tipo
 * (menos/pausar) continuam valendo.
 *
 * Nas APIs do núcleo compartilhado, 0 = sem limite (snapshot, plano e
 * veredito); número positivo é o limite explícito do aluno.
 */

/**
 * Resumo da base de questões que o cliente injeta (o pacote vive no
 * aparelho; o servidor não lê a base). `null` = aparelho sem base
 * importada (ausência declarada); ausente = cliente não informou, e o
 * contexto cai para o último resumo persistido em settings.
 */
export const questionBankMetaSchema = z
  .object({
    installed: z.boolean(),
    version: z.string().max(40).nullish(),
    total: z.number().nonnegative().nullish(),
    counts: z
      .object({
        disciplina: z.record(z.string(), z.number()).optional(),
        banca: z.record(z.string(), z.number()).optional(),
        ano: z.record(z.string(), z.number()).optional(),
        assunto: z.record(z.string(), z.number()).optional(),
      })
      .nullish(),
    assuntos: z.array(z.string().max(80)).max(256).optional(),
    ageDays: z.number().nonnegative().nullish(),
    // Quando o cliente leu o resumo do aparelho (ISO). Persistido junto:
    // meta com mais de 24h (ou sem readAt) não confirma a base.
    readAt: z.string().max(40).nullish(),
  })
  .nullable()
  .optional();

type MentorBankMetaWithReadAt = MentorBankMeta & { readAt?: string | null };

// Freshness do meta: função única `isBankMetaFresh`
// (../shared/mentorContext) — meta lido há mais de 24h, ou sem readAt,
// não confirma a base.

/**
 * Meta vindo do cliente neste request, com o readAt preservado (o
 * sanitize do shared ainda não o conhece). Sem readAt = leitura de
 * cliente antigo, tratada como recém-lida e carimbada ao persistir.
 */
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

/**
 * Meta efetivo para o contexto: explícito velho (>24h) vira ausência
 * declarada/não confirmado em vez de afirmar a versão antiga. Sem
 * readAt neste request é leitura recém-chegada do aparelho.
 */
function effectiveQuestionBankMeta(
  meta: MentorBankMetaWithReadAt | null | undefined,
): MentorBankMeta | null | undefined {
  if (meta === undefined || meta === null) return meta;
  if (meta.readAt && !isBankMetaFresh(meta)) return null;
  return meta;
}

/**
 * Settings para montar contexto: meta persistido velho ou sem readAt
 * (idade desconhecida) é removido, para o fallback declarar ausência
 * em vez de afirmar versão antiga. Não altera o settings gravado.
 */
function settingsWithFreshBankMeta<T>(settings: T): T {
  if (!settings || typeof settings !== "object") return settings;
  const meta = (settings as Record<string, unknown>).questionBankMeta;
  if (meta == null || isBankMetaFresh(meta)) return settings;
  return { ...(settings as Record<string, unknown>), questionBankMeta: null } as T;
}

/**
 * Persiste o último resumo da base em settings, com readAt: é o canal
 * pelo qual o ciclo proativo e o plano da semana (que montam tudo do
 * storage, sem request do cliente com a base) enxergam a base no
 * caminho real. Meta já velho ao chegar não sobrescreve o persistido
 * (o freshness check na leitura o ignora do mesmo jeito). Ausência
 * declarada pelo aparelho grava {installed:false, readAt}. Falha de
 * escrita não derruba o turno.
 */
async function persistQuestionBankMeta(
  userId: number,
  meta: MentorBankMetaWithReadAt | null | undefined,
): Promise<void> {
  if (meta === undefined) return;
  if (meta?.readAt && !isBankMetaFresh(meta)) return;
  try {
    const sanitized = sanitizeMentorBankMeta(meta);
    await storage.updateUserSettings(userId, {
      questionBankMeta: {
        ...(sanitized ?? { installed: false }),
        readAt: meta?.readAt || new Date().toISOString(),
      },
    } as any);
  } catch {}
}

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

/** Janelas só se o aluno salvou alguma; ausente/vazio = qualquer hora. */
function explicitMentorDeliveryWindows(
  settings: any,
): MentorDeliveryWindow[] | undefined {
  const raw = settings?.mentorDeliveryWindows;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const clean = sanitizeMentorDeliveryWindows(raw, null);
  return clean.length > 0 ? clean : undefined;
}

/** Feedback sem os ajustes de quantidade/horário que não valem mais. */
function neutralMentorFeedback(learned: any) {
  return {
    ...learned,
    capDelta: 0,
    preferredHour: null,
    intentCooldownMs: {},
    intentCooldowns: {},
    explanations: (learned.explanations ?? []).filter(
      (line: string) =>
        !/teto|cooldown|horário|hora|empurrad|espaç|quantidade/i.test(line),
    ),
  };
}

/**
 * D2 — bloco auditável do contexto explícito no prompt do tutor.
 *
 * Os 14 campos declarados entram campo a campo; `null`/ausente vira
 * "sem dado" (o modelo não inventa o que falta). A coleira continua
 * estrutural: sem liberação da solução, `correctAlternative` sai do
 * bloco e qualquer "gabarito X" do histórico é redigido — o contexto
 * explícito não é um caminho para o gabarito chegar ao modelo antes da
 * hora. A auditoria (presentes/ausentes/redigidos) volta na resposta do
 * turno para o cliente registrar o que de fato foi usado.
 */
export function explicitContextPromptBlock(
  explicitContext: Partial<ExplicitLearnerContext> | null | undefined,
  mayRevealAnswer: boolean,
): {
  block: string;
  audit: { present: string[]; missing: string[]; redacted: string[] };
} | null {
  if (!explicitContext || typeof explicitContext !== "object") return null;
  const context = {} as ExplicitLearnerContext;
  for (const field of EXPLICIT_CONTEXT_FIELDS) {
    (context as any)[field] = explicitContext[field] ?? null;
  }
  const { present, missing } = contextCompleteness(context);
  const redacted: string[] = [];
  const lines = [
    "[CONTEXTO EXPLÍCITO DO ALUNO — campos declarados; sem dado = não invente]",
  ];
  for (const field of EXPLICIT_CONTEXT_FIELDS) {
    const value = context[field];
    if (value == null || (Array.isArray(value) && value.length === 0)) {
      lines.push(`${field}: sem dado`);
      continue;
    }
    if (field === "correctAlternative" && !mayRevealAnswer) {
      redacted.push(field);
      lines.push(`${field}: [omitido pela política de tutoria]`);
      continue;
    }
    if (field === "history" && Array.isArray(value)) {
      const entries = value.map((entry) =>
        mayRevealAnswer
          ? entry
          : entry.replace(/gabarito\s+\S+/gi, "gabarito [omitido]"),
      );
      if (entries.some((entry, index) => entry !== value[index])) {
        redacted.push(field);
      }
      lines.push(`${field}: ${entries.join(" · ")}`);
      continue;
    }
    lines.push(
      `${field}: ${typeof value === "number" ? String(Math.round(value * 1000) / 1000) : value}`,
    );
  }
  return { block: lines.join("\n"), audit: { present, missing, redacted } };
}

async function callAI(
  provider: "claude" | "gemini" | "openai",
  apiKeyString: string,
  prompt: string,
  maxTokens = 1200,
  imageBase64?: string,
): Promise<string> {
  // Reasoning models (Gemini 2.0/3.0) consume tokens for internal thoughts.
  // We force a minimum of 3000 tokens to prevent premature truncation across all routes.
  const safeTokens = Math.max(maxTokens, 8000);
  return callAiProvider(
    provider,
    apiKeyString,
    prompt,
    safeTokens,
    imageBase64,
  );
}

/**
 * 6.10.0: memória que cresce conversando.
 *
 * Junta o extrator determinístico (padrões tirados dos dados do aluno) com uma
 * chamada curta e opcional de IA que só aceita o que o aluno afirmou de si.
 * Nunca lança: falha de extração não pode derrubar turno nem aparecer na tela.
 */
async function learnFactsForUser(
  userId: number,
  options: {
    apiKey?: string;
    provider?: "claude" | "gemini" | "openai";
    /** liga a chamada curta de IA (1 por turno) */
    ai?: boolean;
  } = {},
): Promise<{ saved: number; complemented: number }> {
  let saved = 0;
  let complemented = 0;

  try {
    const [stats, rebalance, errors, topics, revisions, disciplineRows] =
      await Promise.all([
        storage.getDashboardStats(userId),
        storage.getDisciplineRebalanceReport(userId),
        storage
          .getQuestionErrorsByUser(userId, { allForAnalysis: true })
          .then((result) => result.items),
        storage.getTopicsByUser(userId),
        storage.getRevisionsByUser(userId),
        storage.getDisciplinesByUser(userId),
      ]);

    // Mesma função que o celular usa (`buildMentorSignals`): os dois caminhos
    // chegam aos mesmos fatos para os mesmos dados.
    const signals = buildMentorSignals({
      errors: errors.map((error: any) => ({
        topicId: error.topicId ?? null,
        disciplineId: error.disciplineId ?? null,
        createdAt: error.createdAt ?? null,
        lastWrongAt: error.lastWrongAt,
        reviewState: error.reviewState,
      })),
      topics: topics.map((topic: any) => ({
        id: topic.id,
        name: topic.name,
        disciplineId: topic.disciplineId ?? null,
      })),
      // Tempo em minutos vem dos segundos gravados, igual ao celular: converter
      // por `studyTimeHours` (arredondado em décimos) trocava o número.
      disciplines: rebalance.map((row: any) => {
        const stored = disciplineRows.find(
          (item: any) => item.id === row.disciplineId,
        ) as any;
        const seconds =
          stored?.studyTimeSeconds ??
          Math.round((row.studyTimeHours ?? 0) * 3600);
        return {
          id: row.disciplineId,
          name: row.name,
          accuracy: row.accuracy,
          questionsResolved: row.questionsResolved,
          studyMinutes: Math.round(seconds / 60),
        };
      }),
      studyDays: [
        ...collectStudyActivity({
          settings: (stats as any)?.settings,
          revisions,
          errors,
          topics,
        }),
        ...topics.map((topic: any) => topic.studyDate ?? null),
        ...revisions
          .filter((revision: any) => revision.completed)
          .map((revision: any) => revision.completedAt ?? null),
        ...errors.map((error: any) => error.createdAt ?? null),
      ],
      exams: (stats as any)?.settings?.exams,
    });

    const written = await storage.upsertMentorFacts(
      userId,
      extractDerivedFacts(signals) as any,
    );
    saved = written.changed;
  } catch {
    // Determinístico falhou: o turno segue, só não aprendeu padrão agora.
  }

  if (options.ai && options.apiKey) {
    try {
      const thread = await storage.getOrCreateMentorThread(userId);
      const recent = await storage.listMentorMessages(userId, thread.id, 6);
      if (recent.length > 0) {
        const prompt = `Você extrai fatos duráveis de um aluno de concurso.
Liste SÓ o que o aluno afirmou sobre si (objetivo, preferência, restrição, acontecimento). Não invente, não deduza desempenho.
Responda JSON: {"facts":[{"kind":"goal|preference|constraint|event","key":"curto","value":"frase curta","confidence":0.0-1.0}]}
Se não houver nada afirmado, responda {"facts":[]}.

MENSAGENS:
${recent
  .map((message) => `${message.role}: ${message.content}`)
  .join("\n")
  .slice(0, 3000)}`;
        const raw = await callAiProvider(
          options.provider ?? "gemini",
          options.apiKey,
          prompt,
          500,
        );
        const facts = parseModelFacts(raw, Date.now(), "chat");
        if (facts.length > 0) {
          const merged = await storage.upsertMentorFacts(userId, facts as any);
          complemented = merged.changed;
        }
      }
    } catch {
      // JSON inválido ou IA fora do ar: o chat responde igual, sem fato novo.
    }
  }

  return { saved, complemented };
}

/**
 * Linhas de memória para qualquer prompt do Mentor.
 *
 * Antes de ler, migra as observações antigas para fato durável (uma vez só) e
 * depois usa SOMENTE os fatos: o array legado nunca mais entra no prompt.
 */
async function durableMemoryLines(
  userId: number,
  limit = 12,
): Promise<string[]> {
  try {
    await storage.migrateMentorObservationsToFacts(userId);
  } catch {
    // Sem migração o mentor continua; só perde as linhas antigas.
  }
  try {
    const facts = await storage.listMentorFacts(userId);
    return factsToPromptLines(facts as any, limit);
  } catch {
    return [];
  }
}

/**
 * Mensagens visíveis na conversa: todo recado que ainda está em agenda
 * pendente é invisível na tela e no chat, qualquer que seja o horário marcado.
 * Só depois do despacho bem-sucedido (que apaga o rascunho e regrava no fim)
 * é que aparece. A agenda continua dona do horário e do envio; isto é leitura.
 */
async function visibleMentorMessages(
  userId: number,
  threadId: number,
  limit: number,
) {
  const [messages, agendaRaw] = await Promise.all([
    storage.listMentorMessages(userId, threadId, limit),
    Promise.resolve(
      storage.listMentorAgenda(userId, { state: "pending" }),
    ).catch(() => [] as any[]),
  ]);
  const agenda = agendaRaw ?? [];
  const pendingIds = new Set<number>();
  for (const item of agenda) {
    // Follow-up não tem mensagem escondida: nasce só no disparo.
    if (item.kind === "follow_up") continue;
    if (!item.messageId) continue;
    pendingIds.add(Number(item.messageId));
  }
  return messages.filter((message) => !pendingIds.has(Number(message.id)));
}

/**
 * Extrator robusto de JSON que lida com textos extras da IA e strings mal terminadas
 */
/**
 * Extrator de JSON ultra-robusto que lida com truncamento em qualquer ponto.
 * Se o JSON for cortado no meio de uma chave ou valor, ele retrocede até o último ponto válido.
 */
export function extractJSON(text: string): unknown {
  if (!text) throw new Error("Resposta da IA está vazia.");

  let cleaned = text
    .replace(/```json\s?([\s\S]*?)```/g, "$1")
    .replace(/```\s?([\s\S]*?)```/g, "$1")
    .trim();

  const startBrace = cleaned.indexOf("{");
  const startBracket = cleaned.indexOf("[");
  let start = -1;

  if (startBrace !== -1 && startBracket !== -1) {
    start = Math.min(startBrace, startBracket);
  } else {
    start = startBrace !== -1 ? startBrace : startBracket;
  }

  if (start === -1) throw new Error("Nenhum dado JSON encontrado na resposta.");

  let jsonStr = cleaned.substring(start).trim();

  // Remove comentários de bloco e de linha que a IA pode inserir erroneamente
  jsonStr = jsonStr.replace(/\/\*[\s\S]*?\*\//g, "");
  jsonStr = jsonStr.replace(/\/\/.*$/gm, "");
  // Transforma quebras de linha literais e tabs em espaços.
  // Isso evita que JSON.parse falhe caso a IA gere quebras de linha dentro de strings.
  jsonStr = jsonStr.replace(/[\n\r\t]+/g, " ");

  try {
    return JSON.parse(jsonStr);
  } catch {
    try {
      // Fallback SEGURO: repara chaves sem aspas e vírgulas sobrando.
      // NUNCA usar eval/new Function aqui — o texto vem de um LLM e pode conter
      // conteúdo controlado pelo usuário (prompt injection = execução de código).
      const repaired = jsonStr
        .replace(/,(\s*[}\]])/g, "$1")
        .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":');
      return JSON.parse(repaired);
    } catch {
      const lastBrace = jsonStr.lastIndexOf("}");
      const lastBracket = jsonStr.lastIndexOf("]");
      const end = Math.max(lastBrace, lastBracket);
      if (end !== -1) {
        try {
          return JSON.parse(jsonStr.substring(0, end + 1));
        } catch {}
      }
    }
  }

  // 4. Fallback: Regex de extração bruta para contornar aspas não escapadas no meio do texto
  const disciplineNameMatch = jsonStr.match(/"disciplineName"\s*:\s*"([^"]+)"/);
  const diagnosticMatch = jsonStr.match(
    /"diagnostic"\s*:\s*"([\s\S]*?)"\s*,\s*"actionPlan"/,
  );
  const actionPlanMatch = jsonStr.match(
    /"actionPlan"\s*:\s*"([\s\S]*?)"\s*,\s*"prediction"/,
  );
  const predictionMatch = jsonStr.match(
    /"prediction"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:priority|contextTag)"/,
  );

  if (disciplineNameMatch || diagnosticMatch) {
    return {
      disciplineName: disciplineNameMatch ? disciplineNameMatch[1] : "Geral",
      diagnostic: diagnosticMatch
        ? diagnosticMatch[1]
        : "Análise de desempenho padrão.",
      actionPlan: actionPlanMatch
        ? actionPlanMatch[1]
        : "Siga seu cronograma de revisões agendadas.",
      prediction: predictionMatch
        ? predictionMatch[1]
        : "A falta de foco em temas base pode reduzir sua média geral.",
      priority: "media",
      contextTag: "Alerta",
    };
  }

  // Última tentativa: parser tolerante (cerca de markdown, texto em volta,
  // controle cru, JSON cortado no fim).
  try {
    return parseAiJson(text) as any;
  } catch {
    throw new Error("Não foi possível recuperar o JSON da resposta truncada.");
  }
}

/** Dias corridos desde um dia local (YYYY-MM-DD) até hoje, no fuso do aluno. */
/**
 * Fotografia única dos dados que viram recado (6.10.2).
 *
 * Servidor e plano da semana usam a MESMA derivação: sem isso o `beatPlan`
 * contaria sinais diferentes dos que o turno proativo usa para escrever.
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

/** Contexto completo do Mentor a partir do storage do servidor. */
async function mentorFullContextFor(
  userId: number,
  questionBankMeta?: MentorBankMetaWithReadAt | null,
): Promise<MentorFullContext> {
  const unavailableSources: string[] = [];
  const read = <T,>(id: string, fn: () => Promise<T>, fallback: T) =>
    readContextSource(unavailableSources, id, fn, fallback);
  const [
    settings,
    disciplines,
    topics,
    revisions,
    errorPage,
    mockExams,
    essays,
    subjectiveAnswers,
    flashcards,
    notes,
  ] = await Promise.all([
    storage.getUserSettings(userId),
    read("questoes", () => storage.getDisciplinesByUser(userId), [] as any[]),
    read("questoes", () => storage.getTopicsByUser(userId), [] as any[]),
    read("revisoes", () => storage.getRevisionsByUser(userId), [] as any[]),
    read(
      "caderno_erros",
      () => storage.getQuestionErrorsByUser(userId, { allForAnalysis: true }),
      { items: [] as any[], total: 0 } as any,
    ),
    read("simulados", () => storage.getMockExamsByUser(userId), [] as any[]),
    read("discursivas", () => storage.getEssaysByUser(userId), [] as any[]),
    read(
      "discursivas",
      () => storage.getSubjectiveAnswersByUser(userId),
      [] as any[],
    ),
    read("flashcards", () => storage.getFlashcardsByUser(userId), [] as any[]),
    read("anotacoes", () => storage.getNotesByUser(userId), [] as any[]),
  ]);
  return buildMentorFullContext({
    // Meta persistido velho/sem readAt não confirma a base: sai do
    // settings que monta o contexto (ausência declarada, não versão
    // antiga afirmada).
    settings: settingsWithFreshBankMeta(settings),
    disciplines,
    topics,
    revisions,
    errors: errorPage.items,
    errorsTotal: errorPage.total,
    mockExams,
    essays,
    subjectiveAnswers,
    flashcards,
    notes,
    unavailableSources,
    // Meta do cliente neste request; undefined cai para o último resumo
    // persistido em settings (ver buildMentorFullContext). Explícito
    // velho (>24h) vira ausência/não confirmado.
    questionBank: effectiveQuestionBankMeta(questionBankMeta),
  });
}

async function mentorPolicyDataFor(
  userId: number,
  questionBankMeta?: MentorBankMetaWithReadAt | null,
): Promise<{
  policyData: MentorPolicyData;
  facts: any[];
  agenda: any[];
  capChoice: unknown;
  snapshotBase: ReturnType<typeof buildMentorNativeSnapshotBase>;
  progress: MentorProgressData;
  quietWindow: MentorNativeQuietWindow | null;
  address: string | null;
  proactiveConfig: ReturnType<typeof buildMentorProactiveConfig>;
}> {
  const unavailableSources: string[] = [];
  const [
    stats,
    revisions,
    rebalance,
    errorPage,
    topics,
    disciplines,
    facts,
    agenda,
    deliveredAgenda,
    essays,
    mockExams,
    contextSettings,
  ] = await Promise.all([
    storage.getDashboardStats(userId),
    storage.getRevisionsByUser(userId),
    storage.getDisciplineRebalanceReport(userId),
    storage.getQuestionErrorsByUser(userId, { allForAnalysis: true }),
    storage.getTopicsByUser(userId),
    storage.getDisciplinesByUser(userId),
    storage.listMentorFacts(userId),
    storage.listMentorAgenda(userId, { state: "pending" }),
    storage.listMentorAgenda(userId, { state: "delivered" }),
    readContextSource(
      unavailableSources,
      "discursivas",
      () => storage.getEssaysByUser(userId),
      [] as any[],
    ),
    readContextSource(
      unavailableSources,
      "simulados",
      () => storage.getMockExamsByUser(userId),
      [] as any[],
    ),
    storage.getUserSettings(userId),
  ]);
  const errors = errorPage.items;

  const today = localDayISO();
  const pending = revisions.filter(
    (revision: any) =>
      !revision.completed &&
      !revision.ignored &&
      revision.scheduledDate <= today,
  );
  const todayRevisions = pending.slice(0, 8).map((revision: any) => {
    const topic = topics.find((row) => row.id === revision.topicId);
    const discipline = disciplines.find(
      (row) => row.id === topic?.disciplineId,
    );
    return {
      discipline: discipline?.name,
      topic: topic?.name,
      revisionNumber: revision.revisionNumber,
    };
  });

  const weakDisciplines = rebalance
    .filter((row) => row.questionsResolved > 0 && row.accuracy < 65)
    .sort((a, b) => a.accuracy - b.accuracy)
    .slice(0, 5)
    .map((row) => ({
      name: row.name,
      accuracy: row.accuracy,
      questionsResolved: row.questionsResolved,
    }));

  const errorPattern = buildMentorErrorPattern({
    errors,
    topics,
    disciplines,
  });
  const recentErrors = errorPattern.slice(0, 5).map((row) => ({
    topic: row.topic,
    discipline: row.discipline,
    count: row.count,
    total: row.total,
  }));
  const revisionQueue = buildMentorRevisionQueue({
    revisions,
    topics,
    disciplines,
    today,
  });
  // Sequência derivada de dias reais (sessões/questões/revisões/erros):
  // settings.studyStreak não tinha escritor confiável.
  const settings = (await storage.getUserSettings(userId)) as any;
  const derivedStreak = deriveStudyStreakFromData({
    settings,
    revisions,
    errors,
    topics,
  });
  const streak = {
    current: derivedStreak.current,
    studiedToday: derivedStreak.studiedToday,
  };
  const dueRetests = dueQuestionErrorRetests(errors, today);
  const topRetest = dueRetests[0];
  const retestTopic = topRetest
    ? topics.find((row: any) => row.id === topRetest.error.topicId)
    : undefined;
  const retestDiscipline = topRetest
    ? disciplines.find(
        (row: any) =>
          row.id ===
          (retestTopic?.disciplineId ?? topRetest.error.disciplineId),
      )
    : undefined;
  const errorRetests = {
    due: dueRetests.length,
    topic: retestTopic?.name,
    discipline: retestDiscipline?.name,
    topicId: topRetest?.error.topicId,
    errorId: topRetest?.error.id,
    overdueDays: topRetest?.overdueDays,
  };

  const accuracyRows = rebalance.filter((row) => row.questionsResolved > 0);
  const totalResolved = accuracyRows.reduce(
    (sum, row) => sum + row.questionsResolved,
    0,
  );
  const accuracy =
    totalResolved > 0
      ? Math.round(
          accuracyRows.reduce(
            (sum, row) => sum + row.accuracy * row.questionsResolved,
            0,
          ) / totalResolved,
        )
      : undefined;

  const minutesByDiscipline = rebalance
    .map((row) => ({
      name: row.name,
      minutes: Math.round((row.studyTimeHours ?? 0) * 60),
    }))
    .filter((row) => row.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 5);

  const subjectiveAnswers = await readContextSource(
    unavailableSources,
    "discursivas",
    () => storage.getSubjectiveAnswersByUser(userId),
    [] as any[],
  );
  const fullContext = buildMentorFullContext({
    settings: settingsWithFreshBankMeta(contextSettings),
    disciplines,
    topics,
    revisions,
    errors,
    errorsTotal: errorPage.total,
    mockExams,
    essays,
    subjectiveAnswers,
    unavailableSources,
    questionBank: effectiveQuestionBankMeta(questionBankMeta),
  });
  const revisionDailyCap = Number(
    (contextSettings as any)?.dailyReviewCap,
  );
  const policyData: MentorPolicyData = {
    pendingRevisions: pending.length,
    revisionDailyCap:
      Number.isFinite(revisionDailyCap) && revisionDailyCap > 0
        ? Math.round(revisionDailyCap)
        : undefined,
    revisionBatch: buildMentorRevisionBatch({
      revisions,
      topics,
      disciplines,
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
    recentErrors,
    daysWithoutStudy: daysSinceLocalDay(derivedStreak.lastStudyDate),
    accuracy,
    questionsResolved: totalResolved || undefined,
    daysToExam: nextExamInDays((stats as any)?.settings?.exams),
    minutesByDiscipline,
    essays: Array.isArray(essays) ? essays.length : 0,
    revisionQueue,
    errorPattern,
    streak,
    lastStudyDay: derivedStreak.lastStudyDate,
    errorRetests,
    ...mentorContextPolicyFragment(fullContext),
  };

  const studyDays = [
    ...new Set(
      collectStudyActivity({ settings, revisions, errors, topics })
        .map((value) => localDayFrom(value))
        .filter((value): value is string => Boolean(value)),
    ),
  ].sort();
  const returnGapDays =
    studyDays.length >= 2 && studyDays[studyDays.length - 1] === today
      ? Math.max(
          0,
          Math.round(
            (Date.parse(`${today}T12:00:00`) -
              Date.parse(`${studyDays[studyDays.length - 2]}T12:00:00`)) /
              86_400_000,
          ) - 1,
        )
      : null;

  const explicitQuietWindow = explicitMentorQuietWindow(
    (contextSettings as any)?.mentorQuietWindow,
  );
  const explicitWindows = explicitMentorDeliveryWindows(contextSettings);
  const proactiveConfig = buildMentorProactiveConfig({
    settings: {
      ...((contextSettings as any) ?? {}),
      // Sem janela salva não existe janela padrão: qualquer hora vale.
      mentorDeliveryWindows: explicitWindows ?? [],
    },
    studyDays,
    notificationDays: (deliveredAgenda as any[])
      .filter((item) => item.kind !== "follow_up" && item.deliveredAt)
      .map((item) => localDayFrom(item.deliveredAt))
      .filter((value): value is string => Boolean(value)),
    today,
    quietWindow: explicitQuietWindow,
  });
  // O config compartilhado ainda materializa padrões (janelas/fade); aqui
  // eles viram "sem limite" antes de qualquer consumidor enxergar.
  (proactiveConfig as any).deliveryWindows = explicitWindows;
  (proactiveConfig as any).intentFade = {};
  return {
    proactiveConfig,
    progress: {
      weeklyMinutes: fullContext.plan.minutes7d.reduce(
        (sum, row) => sum + row.minutes,
        0,
      ),
      studyDaysLast7: proactiveConfig.studyDaysLast7,
      weeklyPlan: proactiveConfig.weeklyPlan,
      dailyGoalMinutes: fullContext.plan.dailyGoalMinutes,
      returnGapDays,
      today,
    },
    policyData,
    facts,
    agenda: agenda as any[],
    capChoice: (stats as any)?.settings?.mentorDailyCap,
    // Silêncio só se o aluno salvou um explicitamente; ausente = sem
    // silêncio noturno. Forma de tratamento pedida vai junto, sem apelido
    // inventado quando não há pedido.
    quietWindow: explicitQuietWindow,
    address: mentorAddressFromFacts(activeFacts(facts)),
    snapshotBase: buildMentorNativeSnapshotBase({
      data: policyData,
      revisions,
      errors,
      topics,
      disciplines,
    }),
  };
}

/** Feedback v2 persistido em settings; aprendizado determinístico derivado. */
async function mentorFeedbackEvents(
  userId: number,
): Promise<MentorFeedbackEvent[]> {
  const settings = await storage.getUserSettings(userId);
  return sanitizeMentorFeedbackEvents(
    (settings as any)?.mentorProactiveFeedback,
  );
}

async function recordMentorFeedback(
  userId: number,
  event: {
    type: MentorFeedbackType;
    messageId?: number | null;
    intent?: string | null;
    at?: number;
    hour?: number;
  },
): Promise<MentorFeedbackEvent[]> {
  const events = await mentorFeedbackEvents(userId);
  const at = event.at ?? Date.now();
  // Ignore/abertura contam uma vez por mensagem; feedback importado do
  // ledger do worker (sem messageId) dedupe por tipo+intent+instante.
  if (
    (event.messageId != null &&
      (event.type === "ignored" || event.type === "opened") &&
      events.some(
        (row) => row.type === event.type && row.messageId === event.messageId,
      )) ||
    (event.messageId == null &&
      event.at != null &&
      events.some(
        (row) =>
          row.type === event.type &&
          (row.intent ?? null) === (event.intent ?? null) &&
          Date.parse(row.at) === at,
      ))
  ) {
    return events;
  }
  const next = [
    ...events,
    {
      type: event.type,
      at: new Date(at).toISOString(),
      messageId: event.messageId ?? null,
      intent: event.intent ?? null,
      hour: event.hour ?? new Date(at).getHours(),
    },
  ].slice(-100);
  await storage.updateUserSettings(userId, {
    mentorProactiveFeedback: next,
  } as any);
  return next;
}

/** Recados entregues há +24h sem abertura/reação viram ignore (uma vez). */
async function detectIgnoredRecados(userId: number): Promise<void> {
  const [agenda, events] = await Promise.all([
    storage.listMentorAgenda(userId, { state: "delivered" }),
    mentorFeedbackEvents(userId),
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
    if (!seen) {
      await recordMentorFeedback(userId, {
        type: "ignored",
        messageId: item.messageId,
        intent: item.intent ?? null,
      });
    }
  }
}

export const mentorRouter = router({
  /**
   * Perfil de Pontos Fracos — cruza dados de F04 recall + accuracy + erros salvos
   * Retorna ranking de disciplinas/tópicos por vulnerabilidade
   */
  getWeakProfile: protectedProcedure.query(async ({ ctx }) => {
    const [disciplines, topics, revisions, errors, rebalance, forgetting] =
      await Promise.all([
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        storage.getRevisionsByUser(ctx.user.id),
        storage
          .getQuestionErrorsByUser(ctx.user.id, { allForAnalysis: true })
          .then((r) => r.items),
        storage.getDisciplineRebalanceReport(ctx.user.id),
        storage.getForgettingVelocityByDiscipline(ctx.user.id),
      ]);

    const completedRevisions = revisions.filter((r) => r.completed);

    const weakTopics = topics
      .map((t) => {
        const perf = t.performance;
        const topicRevs = completedRevisions.filter((r) => r.topicId === t.id);
        const recallRatings = topicRevs
          .map((r) => (r as { recallRating?: number }).recallRating)
          .filter(Boolean) as number[];
        const avgRecall =
          recallRatings.length > 0
            ? recallRatings.reduce((a, b) => a + b, 0) / recallRatings.length
            : null;
        const accuracy =
          perf && perf.questionsResolved > 0
            ? perf.correctCount / perf.questionsResolved
            : null;
        const topicErrors = errors.filter((e) => e.topicId === t.id);
        const errorCount = topicErrors.length;

        // Vulnerability score 0-100: lower accuracy + lower recall + more errors = higher score
        let score = 0;
        if (accuracy !== null) score += (1 - accuracy) * 40;
        if (avgRecall !== null) score += ((5 - avgRecall) / 4) * 30;
        score += Math.min(errorCount * 5, 30);

        const disc = disciplines.find((d) => d.id === t.disciplineId);

        return {
          topicId: t.id,
          topicName: t.name,
          disciplineId: t.disciplineId,
          disciplineName: disc?.name ?? "—",
          disciplineColor: disc?.color ?? "#888",
          accuracy: accuracy !== null ? Math.round(accuracy * 100) : null,
          avgRecall: avgRecall ? Math.round(avgRecall * 10) / 10 : null,
          questionsResolved: perf?.questionsResolved ?? 0,
          errorCount,
          vulnerabilityScore: Math.round(score),
          revisionCount: topicRevs.length,
          lastRevision:
            topicRevs.sort((a, b) =>
              (b.completedAt ?? "").localeCompare(a.completedAt ?? ""),
            )[0]?.completedAt ?? null,
        };
      })
      .filter(
        (t) =>
          t.questionsResolved > 0 || t.errorCount > 0 || t.revisionCount > 0,
      )
      .sort((a, b) => b.vulnerabilityScore - a.vulnerabilityScore);

    // Discipline-level aggregation
    const weakDisciplines = disciplines
      .map((d) => {
        const dTopics = weakTopics.filter((t) => t.disciplineId === d.id);
        const rb = rebalance.find((r) => r.disciplineId === d.id);
        const fv = forgetting.find((f) => f.disciplineId === d.id);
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
          accuracy: rb?.accuracy ?? null,
          questionsResolved: rb?.questionsResolved ?? 0,
          forgettingVolatility: fv?.volatility ?? "low",
          topicCount: dTopics.length,
          topWorstTopics: dTopics.slice(0, 3),
        };
      })
      .sort((a, b) => b.avgVulnerabilityScore - a.avgVulnerabilityScore);

    return { weakTopics: weakTopics.slice(0, 20), weakDisciplines };
  }),

  getPlateauedTopics: protectedProcedure.query(async ({ ctx }) => {
    const [disciplines, topics, revisions, snapshots] = await Promise.all([
      storage.getDisciplinesByUser(ctx.user.id),
      storage.getTopicsByUser(ctx.user.id),
      storage.getRevisionsByUser(ctx.user.id),
      storage.getBrowserSnapshots(ctx.user.id, 1),
    ]);

    const completedRevisions = revisions.filter((r) => r.completed);

    const plateaued = topics
      .map((t) => {
        const perf = t.performance;
        const topicRevs = completedRevisions.filter((r) => r.topicId === t.id);
        const accuracy =
          perf && perf.questionsResolved > 0
            ? perf.correctCount / perf.questionsResolved
            : null;

        const disc = disciplines.find((d) => d.id === t.disciplineId);

        return {
          topicId: t.id,
          topicName: t.name,
          disciplineId: t.disciplineId,
          disciplineName: disc?.name ?? "—",
          accuracy: accuracy !== null ? Math.round(accuracy * 100) : null,
          questionsResolved: perf?.questionsResolved ?? 0,
          revisionCount: topicRevs.length,
        };
      })
      .filter((t) => {
        // Estagnação: Fez pelo menos 3 revisões OU 20 questões, e o acerto não passa de 65%
        const isStuck = t.revisionCount >= 3 || t.questionsResolved >= 20;
        const isLow = t.accuracy !== null && t.accuracy <= 65;
        return isStuck && isLow;
      })
      .sort((a, b) => (a.accuracy || 0) - (b.accuracy || 0));

    return plateaued;
  }),

  generateBreakthroughDossier: protectedProcedure
    .input(
      z.object({
        topicName: z.string(),
        disciplineName: z.string(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const prompt = `Você é o Mentor Estratégico SOE. O aluno entrou em PLATÔ de aprendizado neste assunto:
Disciplina: "${input.disciplineName}"
Tópico: "${input.topicName}"

Ele já revisou várias vezes e fez muitas questões, mas a taxa de acerto está travada abaixo de 65%. 
A abordagem tradicional não está funcionando.

Crie um "Dossiê de Desbloqueio" estruturado em JSON com a seguinte chave e formato:
{
  "dossier": [
    {
      "type": "analogy",
      "title": "Analogia Fora da Caixa",
      "content": "Explique o núcleo do conceito usando uma analogia cotidiana bizarra ou inusitada (ex: série de TV, futebol, culinária) para destravar o cérebro."
    },
    {
      "type": "mnemonic",
      "title": "Mnemônico de Resgate",
      "content": "Um mnemônico simples e ridículo focado nas palavras-chave que a banca mais usa para enganar neste assunto."
    },
    {
      "type": "feynman",
      "title": "Desafio de Feynman",
      "content": "Uma pergunta aberta, muito específica e conceitual sobre esse tópico, que obrigue o aluno a explicar com as próprias palavras sem usar jargão técnico."
    }
  ]
}

Responda APENAS o JSON válido.`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1500);
        let parsed: any;
        try {
          parsed = extractJSON(raw);
        } catch (parseErr: any) {
          throw new Error(
            `Falha ao processar resposta da IA: ${parseErr.message}. Resposta crua: ${raw.substring(0, 200)}...`,
          );
        }
        return parsed.dossier;
      } catch (err: any) {
        throw new Error(`Falha ao gerar Dossiê: ${err.message}`);
      }
    }),

  /**
   * Insights Rápidos de Estatística — IA analisa os números e dá 1 linha de impacto
   */
  getStatsInsight: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const stats = await storage.getDashboardStats(ctx.user.id);
      const totalResolved = (stats.disciplineStats ?? []).reduce(
        (sum, d) => sum + (d.performance?.questionsResolved ?? 0),
        0,
      );
      const totalCorrect = (stats.disciplineStats ?? []).reduce(
        (sum, d) => sum + (d.performance?.correctCount ?? 0),
        0,
      );
      const overallAccuracy =
        totalResolved > 0
          ? Math.round((totalCorrect / totalResolved) * 100)
          : 0;

      const discList = (stats.disciplineStats ?? [])
        .map(
          (d) =>
            `${d.name}: ${d.performance?.accuracy ?? 0}% (${d.performance?.questionsResolved ?? 0}q)`,
        )
        .join(", ");

      const prompt = `Você é o Mentor SOE. Analise as estatísticas atuais do aluno e dê UM insight de 1 frase (máximo 25 palavras) que seja encorajador mas cirúrgico.
      
      DADOS:
      - Total resolvidas: ${totalResolved}
      - Acerto Geral: ${overallAccuracy}%
      - Desempenho por matéria: ${discList}
      
      Responda em português, direto, sem introduções. Use negrito em partes importantes.`;

      try {
        const insight = await callAI(input.provider, input.apiKey, prompt, 200);
        return { insight: insight.trim() };
      } catch (err: any) {
        return {
          insight:
            "Continue focado na constância. O resultado vem com o tempo.",
        };
      }
    }),

  /**
   * Briefing Diário — IA gera plano personalizado baseado nos dados do usuário
   */
  getDailyBriefing: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [
        stats,
        revisions,
        disciplines,
        topics,
        errors,
        rebalance,
        snapshots,
        regressions,
        weakFromSnap,
        observationsResult,
      ] = await Promise.all([
        storage.getDashboardStats(ctx.user.id),
        storage.getRevisionsByUser(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        storage
          .getQuestionErrorsByUser(ctx.user.id, { limit: 50 })
          .then((r) => r.items),
        storage.getDisciplineRebalanceReport(ctx.user.id),
        storage.getBrowserSnapshots(ctx.user.id, 2),
        storage.getBrowserRegressions(ctx.user.id, 5),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 65),
        durableMemoryLines(ctx.user.id, 10),
      ]);

      const observations = observationsResult as string[];

      const todayRevisions = revisions.filter((r) => {
        if (r.completed || r.ignored) return false;
        const d = new Date(r.scheduledDate);
        const today = new Date();
        return (
          d.getFullYear() === today.getFullYear() &&
          d.getMonth() === today.getMonth() &&
          d.getDate() === today.getDate()
        );
      });

      const urgentRevisions = todayRevisions.slice(0, 5).map((r) => {
        const t = topics.find((t) => t.id === r.topicId);
        const d = disciplines.find((d) => d.id === t?.disciplineId);
        return `${d?.name ?? ""} > ${t?.name ?? ""} (revisão #${r.revisionNumber})`;
      });

      const weakDiscs = rebalance
        .filter((d) => d.questionsResolved > 0 && d.accuracy < 65)
        .sort((a, b) => a.accuracy - b.accuracy)
        .slice(0, 5)
        .map(
          (d) =>
            `${d.name}: ${d.accuracy}% de acerto (${d.questionsResolved} questões)`,
        );

      const recentErrors = errors.slice(0, 5).map((e) => {
        const d = disciplines.find((d) => d.id === e.disciplineId);
        return `${d?.name ?? ""}: ${e.errorOrigin ?? "erro"} — "${e.statement.slice(0, 80)}..."`;
      });

      const totalQuestionsResolved = (
        (
          stats as {
            disciplineStats?: Array<{
              performance?: { questionsResolved?: number };
            }>;
          }
        ).disciplineStats ?? []
      ).reduce(
        (sum: number, d) => sum + (d.performance?.questionsResolved ?? 0),
        0,
      );

      const latestSnap = snapshots[0];
      const previousSnap = snapshots[1];

      const browserContext = latestSnap
        ? `\n\nDESEMPENHO Browser (última importação: ${localDayFrom(latestSnap.importedAt)}):\n` +
          `- Total geral: ${latestSnap.totalQuestions} questões | ${latestSnap.overallAccuracy}% de acerto\n` +
          (previousSnap
            ? `- Variação vs importação anterior (${localDayFrom(previousSnap.importedAt)}): ` +
              `${latestSnap.totalQuestions - previousSnap.totalQuestions > 0 ? "+" : ""}${latestSnap.totalQuestions - previousSnap.totalQuestions} questões, ` +
              `${latestSnap.overallAccuracy - previousSnap.overallAccuracy > 0 ? "+" : ""}${latestSnap.overallAccuracy - previousSnap.overallAccuracy}pp de acerto\n`
            : "") +
          (weakFromSnap.length > 0
            ? `- Tópicos críticos (acerto < 65%, ≥5 questões):\n` +
              weakFromSnap
                .slice(0, 6)
                .map(
                  (t) =>
                    `  • ${t.disciplineName} > ${t.topicName}: ${t.accuracy}% (${t.errorCount} erros em ${t.questionsResolved} questões)`,
                )
                .join("\n")
            : "- Nenhum tópico crítico identificado no último snapshot")
        : "";

      const regressionContext =
        regressions.length > 0
          ? `\n\nREGRESSÕES DETECTADAS (tópicos que pioraram ≥5pp desde a penúltima importação):\n` +
            regressions
              .slice(0, 4)
              .map(
                (r) =>
                  `  ⚠ ${r.disciplineName} > ${r.topicName}: ${r.previousAccuracy}% → ${r.currentAccuracy}% (${r.delta}pp)`,
              )
              .join("\n")
          : "";

      const prompt = `Você é o Mentor SOE — um professor particular dedicado exclusivamente a este aluno concurseiro.

DADOS DO ALUNO HOJE:
- Total de questões resolvidas (banco SOE): ${totalQuestionsResolved}
- Revisões pendentes HOJE: ${todayRevisions.length}
- Revisões urgentes: ${urgentRevisions.length > 0 ? urgentRevisions.join("; ") : "nenhuma"}
- Últimos erros registrados: ${recentErrors.length > 0 ? recentErrors.join(" | ") : "nenhum registrado"}${browserContext}${regressionContext}
- Memória durável (fatos que eu já guardei sobre você):
${observations.length > 0 ? observations.join("\n") : "Nenhum padrão detectado ainda."}

INSTRUÇÕES:
- Os dados do Browser são os mais confiáveis — priorize-os no diagnóstico.
- Se houver regressões, elas são URGENTES e devem entrar no plano do dia.
- Se não houver dados Browser, use os dados do banco SOE normalmente.
- Seja cirúrgico: cite o tópico exato, o percentual exato, o que fazer.

Escreva o briefing no formato exato:

**🎯 Foco de hoje:** [1 ação principal — disciplina e tópico específico, com o % de acerto atual]

**⚠️ Ponto crítico:** [a vulnerabilidade mais grave — dados numéricos obrigatórios]

**✅ Plano do dia:**
1. [ação concreta: disciplina > tópico + meta mensurável]
2. [ação concreta]
3. [ação concreta]

**📊 Pulso da semana:** [1 linha: o que melhorou e o que piorou — com números]

**💬 Mensagem do mentor:** [2 linhas — honesto, direto, sem clichê]

Máximo 200 palavras. Linguagem de treinador que quer te ver passar.`;

      try {
        const briefing = await callAI(
          input.provider,
          input.apiKey,
          prompt,
          800,
        );
        return {
          briefing,
          generatedAt: new Date().toISOString(),
          hasBrowserData: !!latestSnap,
          regressionCount: regressions.length,
          weakTopicCount: weakFromSnap.length,
        };
      } catch (err: any) {
        throw new Error(`Falha ao gerar briefing: ${err.message}`);
      }
    }),

  /**
   * Relatório Profundo — IA analisa o perfil completo e gera um relatório narrativo
   */
  generateDeepAnalysis: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [stats, weak, errors, disciplines, revisions, regressions] =
        await Promise.all([
          storage.getDashboardStats(ctx.user.id),
          storage.getWeakTopicsFromSnapshot(ctx.user.id),
          storage
            .getQuestionErrorsByUser(ctx.user.id, { limit: 20 })
            .then((r) => r.items),
          storage.getDisciplinesByUser(ctx.user.id),
          storage.getPeakHoursAnalysis(ctx.user.id),
          storage.getDistractorPatternAnalysis(ctx.user.id),
        ]);

      const totalResolved = (stats.disciplineStats ?? []).reduce(
        (sum, d) => sum + (d.performance?.questionsResolved ?? 0),
        0,
      );
      const overallAcc =
        totalResolved > 0
          ? Math.round(
              ((stats.disciplineStats ?? []).reduce(
                (s, d) => s + (d.performance?.correctCount ?? 0),
                0,
              ) /
                totalResolved) *
                100,
            )
          : 0;

      const weakList = weak
        .slice(0, 10) // sweep-ok: lista, não é data.
        .map((t) => `- ${t.disciplineName} > ${t.topicName}: ${t.accuracy}%`)
        .join("\n");
      const errorPatterns = errors
        .map((e) => `- ${e.errorOrigin}: ${e.statement.substring(0, 100)}...`)
        .join("\n");

      const prompt = `Você é o Mentor Estratégico SOE. Sua tarefa é analisar o perfil completo de um concurseiro e gerar um "Relatório de Guerra" profundo.

      DADOS DO ALUNO:
      - Total de Questões: ${totalResolved}
      - Acerto Médio: ${overallAcc}%
      - Pontos Críticos (Ranking de Vulnerabilidade):
      ${weakList}
      
      - Padrões de Erro Recentes:
      ${errorPatterns}
      
      - Regressões Detectadas: ${regressions?.length ?? 0} temas pioraram recentemente.

      ESTRUTURA DO RELATÓRIO:
      1. **Diagnóstico da Situação Atual**: Onde o aluno está (faixa de acerto, maturidade).
      2. **Análise de Pontos Cegos**: O que os números sugerem que ele está ignorando (padrões de erro, regressões).
      3. **Ajuste de Rota**: 3 mudanças práticas na rotina para subir o acerto em 10% nas próximas 3 semanas.
      4. **Veredito do Mentor**: Uma mensagem final de impacto.

      Responda em Markdown, com tom profissional, técnico, construtivo e motivador. Seja empático e focado em soluções práticas.`;

      try {
        const report = await callAI(input.provider, input.apiKey, prompt, 1500);
        return { report };
      } catch (err: any) {
        throw new Error(`Falha ao gerar relatório: ${err.message}`);
      }
    }),

  /**
   * Gera questão adaptativa — do banco próprio OU via IA se não houver
   */
  reviewSimulado: protectedProcedure
    .input(
      z.object({
        questions: z.array(
          z.object({
            number: z.number(),
            disciplineName: z.string().optional(),
            topicName: z.string().optional(),
            statement: z.string(),
            correctAnswer: z.string().optional(),
          }),
        ),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const prompt = `Você é a chave coordenadora de um simulado de concurso. Analise a prova abaixo como um revisor editorial rigoroso.

Seu trabalho NÃO é responder à prova. Procure:
1. questões quase idênticas, que cobram o mesmo conceito com a mesma situação ou o mesmo comando;
2. repetição excessiva de um único tópico;
3. questões genéricas demais, sem contexto ou com alternativas óbvias.

QUESTÕES:
${input.questions
  .map(
    (question) =>
      `[${question.number}] ${question.disciplineName || ""} · ${question.topicName || "geral"}: ${question.statement.slice(0, 700)}`,
  )
  .join("\n\n")}

Retorne EXATAMENTE JSON, sem markdown:
{
  "duplicateIndices": [números das questões que devem ser substituídas],
  "quality": 0,
  "verdict": "frase curta",
  "recommendations": ["até 3 recomendações curtas"]
}
Considere "duplicateIndices" vazio se não houver quase duplicatas.`;
      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1200);
        const parsed: any = extractJSON(raw);
        return {
          duplicateIndices: Array.isArray(parsed.duplicateIndices)
            ? parsed.duplicateIndices
                .map((value: any) => Number(value))
                .filter(
                  (value: number) =>
                    Number.isInteger(value) &&
                    value >= 1 &&
                    value <= input.questions.length,
                )
            : [],
          quality: Math.max(0, Math.min(100, Number(parsed.quality) || 0)),
          verdict: String(parsed.verdict || ""),
          recommendations: Array.isArray(parsed.recommendations)
            ? parsed.recommendations.slice(0, 3).map(String)
            : [],
        };
      } catch (error: any) {
        return {
          duplicateIndices: [],
          quality: 0,
          verdict: "Revisão indisponível",
          recommendations: [],
          error: error?.message || String(error),
        };
      }
    }),

  generateAdaptiveQuestion: protectedProcedure
    .input(
      z.object({
        disciplineId: z.number(),
        topicId: z.number().optional(),
        difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
        sessionHistory: z
          .array(
            z.object({
              questionId: z.string(),
              correct: z.boolean(),
              errorOrigin: z.string().optional(),
            }),
          )
          .default([]),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        excludeQuestionIds: z.array(z.string()).default([]),
        excludeStatements: z.array(z.string()).default([]),
        format: z.enum(["multiple", "cebraspe"]).default("multiple"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [errors, disciplines, topics] = await Promise.all([
        storage
          .getQuestionErrorsByUser(ctx.user.id, {
            disciplineId: input.disciplineId,
            ...(input.topicId ? { topicId: input.topicId } : {}),
            limit: 200,
          })
          .then((r) => r.items),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
      ]);

      const disc = disciplines.find((d) => d.id === input.disciplineId);
      const topic = topics.find((t) => t.id === input.topicId);

      const alreadyUsedIds = [
        ...input.sessionHistory.map((h) => h.questionId),
        ...input.excludeQuestionIds,
      ];
      const excludedStatements = new Set(
        input.excludeStatements.map((statement) =>
          String(statement || "")
            .slice(0, 120)
            .toLowerCase()
            .trim(),
        ),
      );
      const availableFromBank = errors.filter(
        (e) =>
          e.correctAnswer &&
          e.statement &&
          Array.isArray(e.alternatives) &&
          e.alternatives.length >= 4 &&
          !alreadyUsedIds.includes(String(e.id)) &&
          !excludedStatements.has(
            String(e.statement || "")
              .slice(0, 120)
              .toLowerCase()
              .trim(),
          ),
      );

      // Use bank question if available and difficulty matches
      if (input.format === "multiple" && availableFromBank.length > 0) {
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
          disciplineName: disc?.name ?? "",
          hint: null,
        };
      }

      const diffLabel =
        input.difficulty === "easy"
          ? "básica (conceito direto)"
          : input.difficulty === "hard"
            ? "difícil (pegadinha ou exceção legal)"
            : "intermediária (aplicação prática)";

      const recentMistakes = input.sessionHistory
        .filter((h) => !h.correct)
        .slice(-3)
        .map((h) => `errorOrigin:${h.errorOrigin ?? "desconhecido"}`);

      const researchBlock = `
PESQUISA OPCIONAL: se o seu provedor tiver uma ferramenta de pesquisa web disponível, você PODE consultar fontes públicas atualizadas (legislação, jurisprudência, documentação oficial) para fundamentar o item. Se não tiver essa ferramenta, responda com seu conhecimento. É proibido acessar, citar, copiar ou reproduzir conteúdo do tecconcursos.com.br ou de qualquer área restrita/privada. Não faça scraping.`;
      const diversityBlock = `
DIVERSIDADE: varie o comando (julgue, assinale, considere, analise), o contexto fático, o tipo de raciocínio e a dificuldade. Não use sempre o mesmo cenário de prova.`;
      const exclusionBlock =
        input.excludeStatements.length > 0
          ? `NÃO REPITA nenhuma destas questões já usadas: ${input.excludeStatements
              .slice(0, 20)
              .map((statement) => `"${String(statement).slice(0, 100)}"`)
              .join("; ")}`
          : "";
      const prompt =
        input.format === "cebraspe"
          ? `Você é professor de concursos públicos e elabora itens no estilo CEBRASPE (Certo/Errado), com dificuldade ${diffLabel}.

Disciplina: ${disc?.name ?? "Direito"}
Tópico: ${topic?.name ?? "geral"}
${researchBlock}
${diversityBlock}
${recentMistakes.length > 0 ? `Erros recentes do aluno: ${recentMistakes.join(", ")} — explore esse ponto fraco` : ""}
${exclusionBlock}

Crie UM item assertivo, com comando claro ("Julgue o item a seguir"), sem alternativas A-E.
Retorne EXATAMENTE neste formato JSON (sem markdown, sem explicação, só o JSON):
{
  "statement": "texto completo do item, incluindo o comando",
  "alternatives": [
    {"letter": "C", "text": "Certo"},
    {"letter": "E", "text": "Errado"}
  ],
  "correctAnswer": "C ou E",
  "banca": "CEBRASPE",
  "hint": "explicação objetiva do gabarito em 1 ou 2 linhas"
}`
          : `Você é professor de concursos públicos. Crie UMA questão de múltipla escolha de dificuldade ${diffLabel}.

Disciplina: ${disc?.name ?? "Direito"}
Tópico: ${topic?.name ?? "geral"}
${researchBlock}
${diversityBlock}
${recentMistakes.length > 0 ? `Erros recentes do aluno: ${recentMistakes.join(", ")} — explore esse ponto fraco` : ""}
${exclusionBlock}

Retorne EXATAMENTE neste formato JSON (sem markdown, sem explicação, só o JSON):
{
  "statement": "enunciado completo da questão",
  "alternatives": [
    {"letter": "A", "text": "texto alternativa A"},
    {"letter": "B", "text": "texto alternativa B"},
    {"letter": "C", "text": "texto alternativa C"},
    {"letter": "D", "text": "texto alternativa D"},
    {"letter": "E", "text": "texto alternativa E"}
  ],
  "correctAnswer": "letra correta (A/B/C/D/E)",
  "banca": "CEBRASPE",
  "hint": "dica de 1 linha sobre o conceito cobrado"
}`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 900);
        let parsed: any;
        try {
          parsed = extractJSON(raw);
        } catch (parseErr: any) {
          console.error("JSON parsing failed:", parseErr.message);
          console.error("Raw AI response:", raw);
          throw new Error(
            `Falha ao processar resposta da IA: ${parseErr.message}. Resposta crua: ${raw.substring(0, 200)}...`,
          );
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
          disciplineName: disc?.name ?? "",
          hint: parsed.hint ?? null,
        };
      } catch (err: any) {
        throw new Error(`Falha ao gerar questão: ${err.message}`);
      }
    }),

  /**
   * Simulador de Maldades da Banca — Gera 3 questões inéditas focadas num ponto cego
   */
  generateMaliciousMock: protectedProcedure
    .input(
      z.object({
        conceptA: z.string(),
        conceptB: z.string(),
        explanation: z.string(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const prompt = `Você é um examinador "carrasco" de concursos públicos (estilo CEBRASPE / FGV).
O aluno tem um Ponto Cego grave: ele confunde constantemente "${input.conceptA}" com "${input.conceptB}".
Diagnóstico da confusão: "${input.explanation}"

Sua missão é criar um MINISIMULADO com 3 questões de múltipla escolha INÉDITAS e difíceis.
As questões devem focar EXATAMENTE nas exceções, pegadinhas e diferenças sutis entre esses dois conceitos. A ideia é tentar derrubar o aluno para forçá-lo a aprender.

Retorne EXATAMENTE neste formato JSON:
{
  "mockTitle": "Simulador de Maldades: ...",
  "questions": [
    {
      "statement": "enunciado da questão...",
      "alternatives": [
        {"letter": "A", "text": "..."},
        {"letter": "B", "text": "..."},
        {"letter": "C", "text": "..."},
        {"letter": "D", "text": "..."},
        {"letter": "E", "text": "..."}
      ],
      "correctAnswer": "letra correta",
      "hint": "Dica maldosa de 1 linha caso ele erre"
    }
  ]
}`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1500);
        let parsed: any;
        try {
          parsed = extractJSON(raw);
        } catch (parseErr: any) {
          throw new Error(
            `Falha ao processar resposta da IA: ${parseErr.message}. Resposta crua: ${raw.substring(0, 200)}...`,
          );
        }
        return parsed;
      } catch (err: any) {
        throw new Error(`Falha ao gerar Simulador de Maldades: ${err.message}`);
      }
    }),

  /**
   * Diagnóstico Pós-Erro — IA explica o erro E gera 2 questões de fixação
   */
  diagnoseError: protectedProcedure
    .input(
      z.object({
        statement: z.string(),
        alternatives: z.array(
          z.object({ letter: z.string(), text: z.string() }),
        ),
        userAnswer: z.string(),
        correctAnswer: z.string(),
        errorOrigin: z
          .enum(["attention", "forgetting", "theory", "trap"])
          .optional(),
        disciplineName: z.string(),
        topicName: z.string(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const chosenText =
        input.alternatives.find((a) => a.letter === input.userAnswer)?.text ??
        "";
      const correctText =
        input.alternatives.find((a) => a.letter === input.correctAnswer)
          ?.text ?? "";

      const prompt = `Você é o Mentor SOE — professor particular de concursos. O aluno acabou de errar uma questão. Dê um diagnóstico CIRÚRGICO.

Disciplina: ${input.disciplineName} | Tópico: ${input.topicName}
Questão: ${input.statement}
${input.alternatives.map((a) => `${a.letter}) ${a.text}`).join("\n")}

Aluno marcou: ${input.userAnswer}) ${chosenText}
Gabarito: ${input.correctAnswer}) ${correctText}

Responda em JSON exato:
{
  "diagnosis": "por que errou",
  "concept": "conceito-chave",
  "rule": "macete",
  "detectedConfusion": {
    "conceptA": "primeiro conceito (ex: Revogação)",
    "conceptB": "segundo conceito confundido (ex: Anulação)",
    "explanation": "por que o aluno os confunde?"
  },
  "fixationQuestions": [...]
}

Responda APENAS o JSON.`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1400);
        const parsed = extractJSON(raw) as any;

        if (parsed.detectedConfusion) {
          const storage = await import("./jsonStorage");
          await storage.addConceptConfusion(
            ctx.user.id,
            parsed.detectedConfusion,
          );
        }

        return {
          diagnosis: parsed.diagnosis ?? "",
          concept: parsed.concept ?? "",
          rule: parsed.rule ?? "",
          fixationQuestions: parsed.fixationQuestions ?? [],
          detectedConfusion: parsed.detectedConfusion ?? null,
        };
      } catch (err: any) {
        throw new Error(`Falha no diagnóstico: ${err.message}`);
      }
    }),

  /**
   * Salva resultado de sessão adaptativa para atualizar performance
   */
  saveSessionResult: protectedProcedure
    .input(
      z.object({
        disciplineId: z.number(),
        topicId: z.number().optional(),
        correct: z.number(),
        wrong: z.number(),
        durationSeconds: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.topicId) {
        await storage.updateTopicPerformance(input.topicId, ctx.user.id, {
          correctCount: input.correct,
          errorCount: input.wrong,
        });
      }
      if (input.durationSeconds && input.topicId) {
        await storage.addTopicStudyTime(
          input.topicId,
          ctx.user.id,
          input.durationSeconds,
        );
      }
      const totalQ = input.correct + input.wrong;
      const accuracy =
        totalQ > 0 ? Math.round((input.correct / totalQ) * 100) : 0;
      await storage.logStudySession(
        ctx.user.id,
        new Date().getHours(),
        Math.round((input.durationSeconds ?? 0) / 60),
        accuracy,
        input.disciplineId,
      );
      return { success: true };
    }),

  /**
   * Retorna regressões detectadas entre os dois últimos snapshots Browser
   */
  getBrowserRegressions: protectedProcedure
    .input(z.object({ thresholdPp: z.number().default(5) }))
    .query(async ({ ctx, input }) => {
      const [regressions, snapshots, weakTopics] = await Promise.all([
        storage.getBrowserRegressions(ctx.user.id, input.thresholdPp),
        storage.getBrowserSnapshots(ctx.user.id, 2),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 65),
      ]);
      const latest = snapshots[0] || null;
      const previous = snapshots[1] || null;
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
    }),

  /**
   * Lista todos os snapshots Browser do usuário
   */
  listBrowserSnapshots: protectedProcedure
    .input(z.object({ limit: z.number().default(10) }))
    .query(async ({ ctx, input }) => {
      return storage.getBrowserSnapshots(ctx.user.id, input.limit);
    }),

  /**
   * Gera Mnemônico Divertido/Bizarro para um tópico problemático
   */
  generateMnemonicForTopic: protectedProcedure
    .input(
      z.object({
        topicId: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [errors, topics, disciplines] = await Promise.all([
        storage
          .getQuestionErrorsByUser(ctx.user.id, { topicId: input.topicId })
          .then((r) => r.items),
        storage.getTopicsByUser(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
      ]);

      const topic = topics.find((t) => t.id === input.topicId);
      if (!topic) throw new Error("Tópico não encontrado.");

      const disc = disciplines.find((d) => d.id === topic.disciplineId);

      const errorTexts = errors
        .slice(0, 10) // sweep-ok: lista, não é data.
        .map((e) => `${e.statement} (Gabarito: ${e.correctAnswer})`)
        .join("\n");

      const prompt = `Você é um gênio na criação de mnemônicos absurdos e inesquecíveis para concurseiros.
O aluno tem errado recorrentemente questões do seguinte tema:
Disciplina: ${disc?.name ?? ""}
Tópico: ${topic.name}

Algumas questões e os gabaritos que ele errou:
${errorTexts}

Com base nesse padrão de erro ou nos conceitos dessas questões, crie UM mnemônico incrível, bizarro, engraçado ou absurdo que ele NUNCA MAIS vai esquecer. Pode ser uma frase, uma historinha idiota ou um acrônimo apelativo.
Responda apenas com o mnemônico e uma breve explicação de 2 linhas.`;

      try {
        const mnemonic = await callAI(
          input.provider,
          input.apiKey,
          prompt,
          600,
        );

        // Salva o mnemônico como uma anotação de sobrevivência no banco local
        const mantras = topic.topicNotes || [];
        mantras.push(mnemonic);
        await storage.updateTopicNotes(topic.id, ctx.user.id, mantras);

        return { mnemonic };
      } catch (err: any) {
        throw new Error(`Falha ao gerar mnemônico: ${err.message}`);
      }
    }),

  /**
   * Analisa redação subjetiva via imagem
   */
  /**
   * Transcreve redação subjetiva via imagem (OCR)
   */
  transcribeSubjectiveEssay: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        imageBase64: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      const prompt = `Você é um assistente especializado em transcrição de textos manuscritos. 
Sua tarefa é transcrever INTEGRALMENTE e FIELMENTE o texto contido na imagem.

**REGRAS:**
1. Preserve a paragrafação original.
2. Não corrija erros gramaticais ou ortográficos (transcreva exatamente como escrito).
3. Se houver palavras ilegíveis, use [ilegível].
4. Responda APENAS com o texto transcrito, sem comentários, sem markdown, sem introduções.`;

      try {
        const transcription = await callAI(
          input.provider,
          input.apiKey,
          prompt,
          1500,
          input.imageBase64,
        );
        return { transcription: transcription.trim() };
      } catch (err: any) {
        throw new Error(`Falha na transcrição IA: ${err.message}`);
      }
    }),

  analyzeSubjectiveEssay: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        imageBase64: z.string(),
        prompt: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const raw = await callAI(
          input.provider,
          input.apiKey,
          input.prompt,
          2000,
          input.imageBase64,
        );
        return extractJSON(raw);
      } catch (err: any) {
        throw new Error(`Falha na correção IA: ${err.message}`);
      }
    }),

  chat: protectedProcedure
    .input(
      z.object({
        message: z.string(),
        threadId: z.number().int().positive().optional(),
        history: z.array(
          z.object({
            role: z.enum(["user", "assistant"]),
            content: z.string(),
          }),
        ),
        apiKey: z.string().default(""),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        platform: z.enum(["android", "electron", "web"]).default("web"),
        questionBankMeta: questionBankMetaSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const questionBankMeta = prepareQuestionBankMeta(
        input.questionBankMeta,
      );
      void persistQuestionBankMeta(ctx.user.id, questionBankMeta);
      const capabilitiesBlock = mentorCapabilitiesPromptBlock(
        input.platform as MentorPlatform,
      );
      const [
        stats,
        weak,
        errors,
        disciplines,
        revisions,
        notes,
        flashcards,
        topics,
        observationsResult,
        essays,
        mentorContext,
      ] = await Promise.all([
        storage.getDashboardStats(ctx.user.id),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 65),
        storage
          .getQuestionErrorsByUser(ctx.user.id, { limit: 10 })
          .then((r) => r.items),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getRevisionsByUser(ctx.user.id),
        storage.getNotesByUser(ctx.user.id),
        storage.getFlashcardsByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        durableMemoryLines(ctx.user.id, 8),
        storage.getEssaysByUser(ctx.user.id),
        mentorFullContextFor(ctx.user.id, questionBankMeta),
      ]);

      const observations = observationsResult as string[];

      const storagePath = path.join(process.cwd(), "data", "mined_exams");
      let minedExamsList: string[] = [];
      if (fs.existsSync(storagePath)) {
        minedExamsList = fs
          .readdirSync(storagePath)
          .filter((f) => f.endsWith(".json"));
      }

      const totalResolved = ((stats as any).disciplineStats ?? []).reduce(
        (sum: number, d: any) => sum + (d.performance?.questionsResolved ?? 0),
        0,
      );

      const weakStr =
        weak.length > 0
          ? weak
              .slice(0, 5)
              .map(
                (t) => `${t.disciplineName} > ${t.topicName} (${t.accuracy}%)`,
              )
              .join(", ")
          : "Nenhum tópico crítico identificado.";

      const errorsStr =
        errors.length > 0
          ? errors
              .map((e) => {
                const d = disciplines.find((d) => d.id === e.disciplineId);
                return `[${d?.name ?? "Desconhecida"}] Questão: "${e.statement.slice(0, 150)}..." | Errou por: ${e.errorOrigin ?? "desconhecido"}`;
              })
              .join("\n")
          : "Nenhum erro registrado recentemente.";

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
            `- Título: ${n.title} | Resumo: ${n.content.replace(/<[^>]+>/g, "").substring(0, 100)}...`,
        )
        .join("\n");
      const flashcardsCount = flashcards.length;

      const topicsStr = topics
        .sort((a, b) =>
          (b.studyDate || b.createdAt || "").localeCompare(
            a.studyDate || a.createdAt || "",
          ),
        )
        .slice(0, 10) // sweep-ok: lista, não é data.
        .map((t) => `ID: ${t.id} | DiscID: ${t.disciplineId} | Nome: ${t.name}`)
        .join("\n");

      const essaysStr = essays
        .slice(0, 5)
        .map(
          (e) =>
            `- ${e.title} (${e.status}): Nota ${e.correction?.score ?? "N/A"}`,
        )
        .join("\n");
      const labStr =
        minedExamsList.length > 0
          ? minedExamsList.join(", ")
          : "Nenhum arquivo no laboratório.";

      // 6.10.0: a conversa é do storage, não do cliente. Grava a fala do aluno
      // e monta o transcript das últimas N mensagens persistidas.
      const thread = await storage.getOrCreateMentorThread(
        ctx.user.id,
        input.threadId,
      );
      const savedUserMessage = await storage.appendMentorMessage(ctx.user.id, {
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
          await storage.upsertMentorFacts(ctx.user.id, [
            factFromAddressRequest(addressRequest) as any,
          ]);
        } catch {}
        if (addressRequest.standalone) {
          const ack = mentorAddressAck(addressRequest);
          const savedAck = await storage.appendMentorMessage(ctx.user.id, {
            threadId: thread.id,
            role: "assistant",
            content: ack,
            kind: "briefing",
          });
          return {
            reply: ack,
            proposals: [],
            sources: [],
            threadId: thread.id,
            messageId: savedAck.id,
            userMessageId: savedUserMessage.id,
            mentorReaction: null as string | null,
          };
        }
      }
      // Leva A: relógio do aparelho no prompt (data, hora e fuso).
      const chatNow = Date.now();
      const chatTz = mentorTimeZone();
      // Follow-up decidido por REGRA determinística, ANTES do gate de chave:
      // agendar/cancelar/corrigir não depende de IA. Os pendentes entram na
      // decisão para cancelamento e correção mirarem o alvo certo.
      const pendingAgendaForChat =
        (await Promise.resolve(
          storage.listMentorAgenda(ctx.user.id, { state: "pending" }),
        ).catch(() => [] as any[])) ?? [];
      const followUpItems = pendingAgendaForChat.filter(
        (item: any) => item.kind === "follow_up",
      );
      const followUpToday = followUpItems.filter(
        (item: any) =>
          localDayFrom(item.at) === mentorLocalDay(chatNow, chatTz),
      ).length;
      // Anáfora ("essa frase novamente") resolve da conversa visível, o
      // mesmo recorte da tela e do prompt: recado pendente não é antecedente.
      const previousMessages = await visibleMentorMessages(
        ctx.user.id,
        thread.id,
        20,
      );
      const followUpDecision = decideMentorFollowUpChat({
        message: input.message,
        now: chatNow,
        pendingToday: followUpToday,
        timeZone: chatTz,
        topicNames: (topics as any[]).map((t: any) => String(t?.name ?? "")),
        disciplineNames: (disciplines as any[]).map((d: any) =>
          String(d?.name ?? ""),
        ),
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
              followUpItems.map((item: any) => item.id))
            : followUpDecision.action === "schedule"
              ? followUpDecision.cancelTargetIds
              : [];
        for (const id of cancelIds) {
          await storage.updateMentorAgendaState(
            ctx.user.id,
            id,
            "cancelled",
            { reason: "cancelado_pelo_aluno" },
          );
        }
        if (followUpDecision.action === "schedule") {
          await storage.scheduleMentorAgenda(
            ctx.user.id,
            followUpDecision.schedules.map((item) => ({
              at: new Date(item.at).toISOString(),
              kind: "follow_up" as const,
              question: input.message,
              ...(item.literalText ? { literalText: item.literalText } : {}),
              ...(item.reminderText
                ? { reminderText: item.reminderText }
                : {}),
              ...(mentorFollowUpUserText(item)
                ? { body: mentorFollowUpUserText(item)! }
                : {}),
              threadId: thread.id,
              title: "Mentor SOE",
            })),
          );
        }
        const deterministicReply = deterministicPrefix
          ? `${deterministicPrefix} ${followUpDecision.reply}`
          : followUpDecision.reply;
        // Pedido composto com pergunta: a parte determinística já foi
        // executada e confirmada; a pergunta segue para a IA com o ack
        // como prefixo, em vez de ser sequestrada pelo agendamento.
        if (!followUpDecision.pendingQuestion || !hasApiKey) {
          const reply = followUpDecision.pendingQuestion
            ? `${deterministicReply} Para responder o restante do pedido, cadastre sua chave de IA no Perfil.`
            : deterministicReply;
          const savedReply = await storage.appendMentorMessage(ctx.user.id, {
            threadId: thread.id,
            role: "assistant",
            content: reply,
            kind: MENTOR_FOLLOWUP_ACK_KIND,
          });
          return {
            reply,
            proposals: [],
            sources: [],
            threadId: thread.id,
            messageId: savedReply.id,
            userMessageId: savedUserMessage.id,
            mentorReaction: null as string | null,
          };
        }
        deterministicPrefix = deterministicReply;
      } else if (!hasApiKey || declaredStudyPreference(input.message)) {
        const preference = declaredStudyPreference(input.message);
        if (preference) await storage.upsertMentorFacts(ctx.user.id, [preference]);
        const honest = preference
          ? `Guardei sua preferência: ${preference.value}. Você pode corrigir na memória do Mentor.`
          : deterministicPrefix
          ? `${deterministicPrefix} Cadastre sua chave de IA no Perfil para eu conseguir responder o restante. Sua mensagem ficou guardada aqui.`
          : "Cadastre sua chave de IA no Perfil para eu conseguir responder. Sua mensagem ficou guardada aqui.";
        const savedReply = await storage.appendMentorMessage(ctx.user.id, {
          threadId: thread.id,
          role: "assistant",
          content: honest,
          kind: "briefing",
        });
        return {
          reply: honest,
          proposals: [],
          sources: [],
          threadId: thread.id,
          messageId: savedReply.id,
          userMessageId: savedUserMessage.id,
          mentorReaction: null as string | null,
        };
      }
      // Leva A, item 2: o chat lê só o que foi entregue (mesmo filtro da tela).
      const threadMessages = await visibleMentorMessages(
        ctx.user.id,
        thread.id,
        20,
      );
      // Toda resposta a um recado vira fato durável de 7 dias (sem IA).
      // Recado é a mensagem do mentor com `kind` de recado; resposta normal de
      // chat não tem esse marcador.
      try {
        const previousRecado = [...threadMessages]
          .reverse()
          .find(
            (message: any) =>
              message.role === "assistant" &&
              message.kind !== MENTOR_FOLLOWUP_ACK_KIND,
          ) as any;
        if (
          previousRecado &&
          (previousRecado.kind || previousRecado.recadoId)
        ) {
          await storage.upsertMentorFacts(ctx.user.id, [
            factFromRecadoReply({
              reply: input.message,
              recadoMessageId: previousRecado.id,
            }) as any,
          ]);
        }
      } catch {}
      const durableFacts = await storage.listMentorFacts(ctx.user.id);
      const memoryLines = factsToPromptLines(durableFacts, 12);

      // A fala atual entra uma vez só, no fim: o transcript não a repete.
      const historyMessages = threadMessages.filter(
        (m: any) => Number(m.id) !== Number(savedUserMessage?.id),
      );
      const transcriptSource =
        threadMessages.length > 1 ? historyMessages : input.history;
      const transcript = transcriptSource
        .map((m: any) =>
          mentorHistoryLine(
            m.role,
            m.content,
            m.createdAt,
            chatTz,
            m.reactions,
          ),
        )
        .join("\n\n");

      // v6.9.12 (A2): a política de tutoria vale também no chat livre. As
      // mensagens do aluno no histórico são as tentativas dele nesta conversa;
      // sem 3 tentativas o contexto não carrega resposta (aqui não há gabarito
      // de questão, mas a instrução proíbe entregar a solução pronta).
      const tutorAttempts = Math.min(
        9,
        Math.max(
          1,
          threadMessages.filter((message) => message.role === "user").length,
        ),
      );
      const tutorIntent = classifyTutorIntent(input.message);
      const tutorMove = decideTutorMove({
        intent: tutorIntent,
        studentAttempts: tutorAttempts,
        alreadyExplained: false,
      });
      const tutorContext = buildTutorContext({
        question: null,
        move: tutorMove,
        studentText: input.message,
      });

      const sources: Array<{
        id: string;
        type: string;
        label: string;
        detail: string;
      }> = [];
      const addSource = (type: string, label: string, detail: string) => {
        if (sources.length >= 8) return;
        sources.push({
          id: `F${sources.length + 1}`,
          type,
          label,
          detail,
        });
      };
      weak.slice(0, 3).forEach((topic: any) => {
        addSource(
          "topico",
          `${topic.disciplineName} › ${topic.topicName}`,
          `Acurácia ${topic.accuracy}%`,
        );
      });
      errors.slice(0, 2).forEach((error: any) => {
        const discipline = disciplines.find(
          (item) => item.id === error.disciplineId,
        );
        addSource(
          "erro",
          discipline?.name || "Questão errada",
          String(error.errorOrigin || "erro registrado"),
        );
      });
      notes.slice(0, 2).forEach((note: any) => {
        addSource("anotacao", note.title, "Anotação do aluno");
      });
      if (mentorContext.edital) {
        addSource(
          "edital",
          mentorContext.exam?.name ?? "Edital ativo",
          `Cobertura de ${mentorContext.edital.coveragePercent}% (${mentorContext.edital.rowsLinked} de ${mentorContext.edital.rows} linhas ligadas)`,
        );
      }
      if (mentorContext.mockExams.last) {
        addSource(
          "simulado",
          mentorContext.mockExams.last.name,
          `Nota de ${mentorContext.mockExams.last.scorePct}%${mentorContext.mockExams.last.cutoffPct != null ? `, meta de ${mentorContext.mockExams.last.cutoffPct}%` : ""}`,
        );
      }
      if (
        mentorContext.essays.corrected + mentorContext.essays.subjective >
        0
      ) {
        addSource(
          "discursiva",
          "Discursivas e redações",
          `${mentorContext.essays.corrected} corrigidas${mentorContext.essays.weakestCriterion ? `, critério mais fraco: ${mentorContext.essays.weakestCriterion}` : ""}`,
        );
      }
      const sourceBlock =
        sources.length > 0
          ? sources
              .map(
                (source) =>
                  `[${source.id}] ${source.type}: ${source.label} (${source.detail})`,
              )
              .join("\n")
          : "Nenhuma fonte registrada.";

      const prompt = `Você é o Mentor SOE — um professor particular de concursos e mentor de estudos focado em resultado.
Você recebe o resumo do SOE do aluno (Calendário, Editais, Anotações, Flashcards, Estatísticas, Disciplinas, Questões, Redações e Laboratório de Provas) e só age pelos blocos [FLASHCARD] e [RESCHEDULE], com confirmação do aluno, e pelo bloco [REACT] de reação, sem confirmação. Não diga que tem acesso irrestrito a tudo.

RELÓGIO DO ALUNO (use para responder a hora e quanto tempo passou):
- ${mentorClockLine(chatNow, chatTz)}

${mentorContext.promptBlock}

DADOS COMPLETOS DO ALUNO HOJE:
- Estatísticas: ${totalResolved} questões resolvidas no total.
- Pontos fracos críticos: ${weakStr}
- Últimas questões erradas:
${errorsStr}
- Calendário (Próximas revisões pendentes):
${revisionsStr || "Nenhuma revisão pendente."}
- Anotações Recentes:
${notesStr || "Nenhuma anotação."}
- Flashcards: ${flashcardsCount} flashcards salvos.
- Redações/Subjetivas:
${essaysStr || "Nenhuma redação registrada."}
- Laboratório (Arquivos Minerados):
${labStr}
- Editais/Disciplinas (Tópicos em andamento):
${topicsStr || "Nenhum tópico em andamento."}
- Memória Estratégica (Suas observações passadas sobre este aluno):
${observations.length > 0 ? observations.join("\n") : "Sem observações prévias."}
- MEMÓRIA DURÁVEL (fatos confirmados sobre o aluno, use sem inventar):
${memoryLines.length > 0 ? memoryLines.join("\n") : "Nenhum fato confirmado ainda."}
- ${mentorAddressPromptBlock(mentorAddressFromFacts(durableFacts))}
- COMO VOCÊ FUNCIONA DE VERDADE (não contradiga isto):
${capabilitiesBlock}

FONTES DISPONÍVEIS PARA CITAÇÃO:
${sourceBlock}

Sempre que usar uma dessas fontes, cite o identificador entre colchetes, por exemplo [F1]. Não invente fontes que não estejam na lista.

Você deve responder a nova mensagem do aluno com base no histórico da conversa e neste contexto completo. Sinta-se livre para citar as anotações do aluno, alertar sobre revisões do calendário, comentar sobre o desempenho nas redações ou sugerir a integração de provas do laboratório.
Se o aluno pedir questões, gere-as focadas nos pontos fracos. Seja sempre direto, motivador e extremamente personalizado. Use markdown para negritos.

🚨 ALERTA TEÓRICO: Analise ativamente as anotações recentes do aluno fornecidas acima. Se você notar qualquer erro conceitual grave, desatualização jurisprudencial ou legislativa, alerte-o imediatamente!

Poder Mágico 1 (Criação de Flashcards):
Se o aluno te pedir para criar um ou mais flashcards sobre algum assunto, você PODE criá-los automaticamente. Para isso, basta incluir no final da sua resposta blocos exatamente neste formato:
[FLASHCARD]{"front": "Pergunta do flashcard", "back": "Resposta curta e direta", "disciplineId": 123, "topicId": 123}[/FLASHCARD]
Se você não souber o disciplineId ou topicId correto, escolha o DiscID/ID do tópico mais próximo do assunto listado acima. Você pode emitir vários blocos [FLASHCARD].

Poder Mágico 2 (Agendamento de Revisões):
Se o aluno pedir para adiar ou reagendar o estudo/revisão de alguma matéria, você pode fazer isso automaticamente por ele gerando o seguinte bloco no final da resposta:
[RESCHEDULE]{"topicId": 123, "newDate": "YYYY-MM-DD"}[/RESCHEDULE]
Substitua topicId pelo ID numérico do tópico que deve ser reagendado e newDate pela nova data (no formato YYYY-MM-DD, a data de hoje é ${mentorLocalDay(chatNow, chatTz)}). Pode gerar vários blocos se necessário.

Poder Mágico 3 (Memória Estratégica):
Sempre que você notar um padrão de comportamento, um erro recorrente de lógica ou uma evolução notável, salve uma observação curta (máx 15 palavras) para você mesmo ler no futuro usando:
[OBSERVATION]O aluno confunde Atos Compostos com Complexos por causa da estrutura de vontade.[/OBSERVATION]
Isso é fundamental para sua "inteligência" de longo prazo. Gere no máximo 1 observação por resposta.

Poder Mágico 4 (Detector de Confusão):
Sempre que você notar que o aluno está trocando um conceito por outro (ex: confundindo Anulação com Revogação, ou Prescrição com Decadência), use:
[CONFUSION]{"conceptA": "Anulação", "conceptB": "Revogação", "explanation": "O aluno acha que o Judiciário pode revogar atos por mérito."}[/CONFUSION]
Isso ajudará a montar o mapa de pontos cegos dele.

${mentorReactionsPromptBlock()}

POLÍTICA DE TUTORIA DESTE TURNO (obrigatória, acima do estilo):
${tutorContext}

REGRA DE TEMPO E COMPROMISSO (obrigatória):
- O relógio acima é a hora do aluno agora, e cada linha do histórico começa com a data e a hora dela entre colchetes.
- Você não agenda resposta para depois por conta própria e nunca promete responder depois sem hora reconhecida. O app só cria um compromisso de follow-up quando o aluno pede com hora reconhecida por regra (por exemplo: "daqui a 10 minutos", "hoje às 21h30", "amanhã às 8h"); sem hora reconhecível, peça a hora em vez de prometer.

HISTÓRICO DA CONVERSA:
${transcript}

${deterministicPrefix ? "A parte de agendamento/cancelamento/tratamento da mensagem já foi executada pelo app e confirmada ao aluno; responda só o restante do pedido, sem prometer agendar de novo.\n" : ""}Aluno: ${input.message}
Mentor:`;

      await storage.recordTutorTurn(ctx.user.id, {
        intent: tutorIntent,
        kind: tutorMove.kind,
        hintLevel: tutorMove.hintLevel,
        mayRevealAnswer: tutorMove.mayRevealAnswer,
        questionId: null,
        createdAt: new Date().toISOString(),
      });

      try {
        let reply = await callAI(input.provider, input.apiKey, prompt, 1500);
        let finalReply = reply.trim();

        const proposals: any[] = [];

        const flashcardRegex = /\[FLASHCARD\]([\s\S]*?)\[\/FLASHCARD\]/g;
        let match;
        while ((match = flashcardRegex.exec(finalReply)) !== null) {
          try {
            const data = JSON.parse(match[1]);
            proposals.push({
              type: "create_flashcard",
              description: `Criar flashcard: "${data.front}"`,
              payload: data,
            });
          } catch (e) {}
        }

        const rescheduleRegex = /\[RESCHEDULE\]([\s\S]*?)\[\/RESCHEDULE\]/g;
        let reschedMatch;
        while ((reschedMatch = rescheduleRegex.exec(finalReply)) !== null) {
          try {
            const data = JSON.parse(reschedMatch[1]);
            const topic = topics.find((t) => t.id === Number(data.topicId));
            proposals.push({
              type: "reschedule_revision",
              description: `Reagendar revisão de "${topic?.name || "Assunto " + data.topicId}" para ${data.newDate}`,
              payload: data,
            });
          } catch (e) {}
        }

        // Executa observações e confusões silenciosamente (sem perguntar ao usuário pois é interno da IA)
        const obsRegex = /\[OBSERVATION\]([\s\S]*?)\[\/OBSERVATION\]/g;
        let obsMatch;
        const observationsFromChat: Array<{
          kind: "pattern" | "event";
          key: string;
          value: string;
          confidence: number;
          source: string;
        }> = [];
        while ((obsMatch = obsRegex.exec(finalReply)) !== null) {
          const obs = obsMatch[1].trim();
          if (!obs) continue;
          // 6.10.0: observação do modelo entra como fato durável, no mesmo
          // caminho do painel (aparece para o aluno e pode ser apagada).
          observationsFromChat.push({
            kind: /padr[aã]o|tend[eê]ncia|costuma|sempre/i.test(obs)
              ? "pattern"
              : "event",
            key: `obs:${stableHash(obs.toLowerCase().slice(0, 120))}`,
            value: obs.replace(/\s+/g, " ").slice(0, 220),
            confidence: 0.6,
            source: "chat",
          });
        }
        if (observationsFromChat.length > 0) {
          try {
            await storage.upsertMentorFacts(
              ctx.user.id,
              observationsFromChat as any,
            );
          } catch {}
        }

        const confRegex = /\[CONFUSION\]([\s\S]*?)\[\/CONFUSION\]/g;
        let confMatch;
        while ((confMatch = confRegex.exec(finalReply)) !== null) {
          try {
            const data = JSON.parse(confMatch[1]);
            await storage.addConceptConfusion(ctx.user.id, data);
          } catch (e) {}
        }

        // [REACT]emoji[/REACT]: reação do Mentor à fala recém-salva do
        // aluno. O bloco nunca aparece no texto visível; emoji fora da
        // allowlist é descartado em silêncio.
        const reactParsed = parseMentorReactBlocks(finalReply);
        finalReply = stripInventedVocative(
          reactParsed.text,
          mentorAddressFromFacts(durableFacts),
        )
          .replace(/\[FLASHCARD\]([\s\S]*?)\[\/FLASHCARD\]/g, "")
          .replace(/\[RESCHEDULE\]([\s\S]*?)\[\/RESCHEDULE\]/g, "")
          .replace(/\[OBSERVATION\]([\s\S]*?)\[\/OBSERVATION\]/g, "")
          .replace(/\[CONFUSION\]([\s\S]*?)\[\/CONFUSION\]/g, "")
          .trim();

        if (deterministicPrefix)
          finalReply = `${deterministicPrefix}\n\n${finalReply}`;
        const savedReply = await storage.appendMentorMessage(ctx.user.id, {
          threadId: thread.id,
          role: "assistant",
          content: finalReply,
        });

        if (reactParsed.emoji) {
          try {
            await storage.setMentorMessageReaction(
              ctx.user.id,
              savedUserMessage.id,
              reactParsed.emoji,
              "mentor",
            );
          } catch {}
        }

        // 6.10.0: o mentor aprende conversando. Depois de gravar a resposta,
        // extrai fatos (determinístico + 1 chamada curta). Falha aqui não
        // muda a resposta nem aparece para o aluno.
        try {
          await learnFactsForUser(ctx.user.id, {
            apiKey: input.apiKey,
            provider: input.provider,
            ai: true,
          });
        } catch {}

        return {
          reply: finalReply,
          proposals,
          sources,
          threadId: thread.id,
          messageId: savedReply.id,
          userMessageId: savedUserMessage.id,
          mentorReaction: reactParsed.emoji as string | null,
        };
      } catch (err: any) {
        // 6.10.2: todas as chaves em descanso não é erro na cara do aluno. Ele
        // recebe a verdade (quando dá para tentar de novo) e a conversa segue.
        if (
          err?.code === "AI_ALL_KEYS_COOLING" ||
          typeof err?.retryAfterMs === "number"
        ) {
          const honest =
            aiRetryMessage(err?.retryAfterMs ?? null) ||
            "As chaves de IA estão em descanso. Tento de novo em instantes.";
          const savedReply = await storage.appendMentorMessage(ctx.user.id, {
            threadId: thread.id,
            role: "assistant",
            content: honest,
            kind: "briefing",
          });
          return {
            reply: honest,
            proposals: [],
            sources: [],
            threadId: thread.id,
            messageId: savedReply.id,
            userMessageId: savedUserMessage.id,
            mentorReaction: null as string | null,
          };
        }
        throw new Error(
          `Falha no chat: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),

  /**
   * v6.9.12 (A2): turno de tutoria com coleira.
   *
   * `classifyTutorIntent` + `decideTutorMove` decidem o movimento;
   * `buildTutorContext` monta o prompt SEM o gabarito enquanto o aluno não
   * tem 3 tentativas. A chamada de IA é opcional: sem chave (ou com falha da
   * IA) devolve o move + a pergunta padrão, e o turno é registrado do mesmo
   * jeito em `settings.tutorTurns`.
   */
  tutorTurn: protectedProcedure
    .input(
      z.object({
        questionId: z.union([z.string(), z.number()]).optional(),
        text: z.string().min(1),
        studentAttempts: z.number().int().min(0).max(99).default(0),
        alreadyExplained: z.boolean().optional().default(false),
        hasRegisteredAttempt: z.boolean().optional(),
        attemptOutcome: z.enum(["correct", "wrong"]).nullable().optional(),
        studyMode: z
          .enum(["diagnostico", "aprendizagem", "revisao", "simulado"])
          .nullable()
          .optional(),
        assistanceLevel: z
          .enum(["exemplo", "lacunas", "sozinho"])
          .nullable()
          .optional(),
        intervention: z
          .enum(["dica", "exemplo", "por_que_errei"])
          .nullable()
          .optional(),
        question: z
          .object({
            id: z.union([z.string(), z.number()]).optional(),
            statement: z.string().optional(),
            alternatives: z
              .array(
                z.object({
                  letter: z.string().optional(),
                  text: z.string().optional(),
                }),
              )
              .optional(),
            correctAnswer: z.string().optional(),
            explanation: z.string().optional(),
            topicName: z.string().optional(),
            disciplineName: z.string().optional(),
          })
          .optional(),
        /**
         * D2: contexto explícito de 14 campos da sessão de questões
         * (shared/mentorLearnerState.ts: ExplicitLearnerContext). Campo
         * sem dado vem `null` explícito. Entra no prompt campo a campo,
         * com `correctAlternative` redigida enquanto a coleira não
         * liberar a solução; a auditoria volta na resposta.
         */
        explicitContext: z
          .object({
            topic: z.string().max(500).nullable().optional(),
            editalTopic: z.string().max(500).nullable().optional(),
            mastery: z.number().finite().nullable().optional(),
            accuracy: z.number().finite().nullable().optional(),
            attempts: z.number().int().min(0).nullable().optional(),
            daysSinceLastAttempt: z
              .number()
              .finite()
              .min(0)
              .nullable()
              .optional(),
            difficultyMean: z.number().finite().nullable().optional(),
            confidenceMean: z.number().finite().nullable().optional(),
            calibrationGap: z.number().finite().nullable().optional(),
            confidentErrors: z.number().int().min(0).nullable().optional(),
            markedAlternative: z.string().max(2000).nullable().optional(),
            correctAlternative: z.string().max(2000).nullable().optional(),
            errorCause: z.string().max(2000).nullable().optional(),
            history: z
              .array(z.string().max(500))
              .max(50)
              .nullable()
              .optional(),
          })
          .nullable()
          .optional(),
        apiKey: z.string().optional().default(""),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const intent = classifyTutorIntent(input.text);
      const move = decideTutorMove({
        intent,
        studentAttempts: input.studentAttempts,
        alreadyExplained: input.alreadyExplained,
        hasRegisteredAttempt: input.hasRegisteredAttempt,
        attemptOutcome: input.attemptOutcome ?? null,
        studyMode: input.studyMode ?? null,
        assistanceLevel: input.assistanceLevel ?? null,
        intervention: input.intervention ?? null,
      });

      let question = (input.question ?? null) as any;
      if (!question && input.questionId != null) {
        let errors: any = { items: [] };
        try {
          errors = await storage.getQuestionErrorsByUser(ctx.user.id, {
            allForAnalysis: true,
          });
        } catch {
          errors = { items: [] };
        }
        const found = (errors?.items || []).find(
          (item: any) => String(item?.id) === String(input.questionId),
        );
        if (found) {
          question = {
            id: found.id,
            statement: found.statement,
            alternatives: found.alternatives,
            correctAnswer: found.correctAnswer,
            explanation: found.explanation,
            topicName: found.topicName,
            disciplineName: found.disciplineName,
          };
        }
      }

      const questionId =
        question?.id != null
          ? String(question.id)
          : input.questionId != null
            ? String(input.questionId)
            : null;

      await storage.recordTutorTurn(ctx.user.id, {
        intent,
        kind: move.kind,
        hintLevel: move.hintLevel,
        mayRevealAnswer: move.mayRevealAnswer,
        questionId,
        intervention: input.intervention ?? null,
        createdAt: new Date().toISOString(),
      });

      const tutorContext = buildTutorContext({
        question,
        move,
        studentText: input.text,
      });
      // D2: o contexto explícito da sessão entra no prompt campo a campo
      // (redigido pela coleira quando a solução não está liberada) e a
      // auditoria do que foi usado volta na resposta, com ou sem IA.
      const explicit = explicitContextPromptBlock(
        input.explicitContext,
        move.mayRevealAnswer,
      );
      const explicitContextAudit = explicit?.audit ?? null;
      const fallback = fallbackTutorReply(move);

      if (!input.apiKey) {
        return { move, reply: fallback, questionId, explicitContextAudit };
      }

      const prompt = `${tutorContext}${explicit ? `\n\n${explicit.block}` : ""}

TUTOR: responda ao aluno agora, em português, seguindo a política acima. Se a política proibir a solução completa, NÃO confirme qual opção está certa: dê uma dica e devolva uma pergunta.`;
      try {
        const reply = await callAI(input.provider, input.apiKey, prompt, 800);
        return {
          move,
          reply: guardTutorReply((reply || "").trim(), move),
          questionId,
          explicitContextAudit,
        };
      } catch {
        return { move, reply: fallback, questionId, explicitContextAudit };
      }
    }),

  /**
   * Técnica Feynman: o aluno explica o tema com as próprias palavras e a IA
   * aponta o que ficou certo, o que ficou vago e qual pergunta ele ainda nao
   * consegue responder. A explicacao pode ser salva como anotacao do tema.
   */
  evaluateExplanation: protectedProcedure
    .input(
      z.object({
        topicName: z.string().min(1),
        disciplineName: z.string().optional().default(""),
        explanation: z.string().min(40, "Escreva pelo menos algumas frases."),
        apiKey: z.string(),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        saveNote: z.boolean().optional().default(false),
        topicId: z.number().optional(),
        disciplineId: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const prompt = [
        "Voce e um mentor de concursos publicos corrigindo uma explicacao Feynman.",
        "O aluno explicou o tema com as proprias palavras. Avalie com rigor tecnico,",
        "sem elogio vazio: aponte acertos concretos, imprecisoes e o que ficou de fora.",
        "",
        `Tema: ${input.topicName}`,
        input.disciplineName ? `Disciplina: ${input.disciplineName}` : "",
        "",
        "Explicacao do aluno, entre as tags:",
        "<explicacao>",
        input.explanation,
        "</explicacao>",
        "",
        "Responda SOMENTE com JSON valido, sem markdown, neste formato:",
        '{"score": 0, "veredito": "uma frase direta", "acertos": ["..."],',
        ' "lacunas": ["..."], "correcao": "a explicacao correta em ate 4 frases",',
        ' "pergunta": "uma pergunta que expoe a principal lacuna"}',
        "score e 0-100: quanto da explicacao de um professor ele reproduziria.",
      ]
        .filter(Boolean)
        .join("\n");

      const raw = await callAI(input.provider, input.apiKey, prompt, 1400);
      let parsed: any = null;
      try {
        parsed = extractJSON(raw) as any;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== "object") {
        throw new Error(
          "A IA nao devolveu uma correcao legivel. Tente novamente.",
        );
      }

      const toStringList = (value: unknown): string[] =>
        Array.isArray(value)
          ? value.map((item) => String(item).trim()).filter(Boolean)
          : [];

      const result = {
        score: Math.max(
          0,
          Math.min(100, Math.round(Number(parsed.score) || 0)),
        ),
        veredito: String(parsed.veredito || "").trim(),
        acertos: toStringList(parsed.acertos),
        lacunas: toStringList(parsed.lacunas),
        correcao: String(parsed.correcao || "").trim(),
        pergunta: String(parsed.pergunta || "").trim(),
        saved: false,
      };

      if (input.saveNote) {
        try {
          await storage.createNote({
            userId: ctx.user.id,
            title: `Minha explicacao - ${input.topicName}`,
            content: [
              input.explanation,
              "",
              "---",
              `Correcao (${result.score}/100): ${result.veredito}`,
              result.lacunas.length
                ? `Lacunas: ${result.lacunas.join(" · ")}`
                : "",
              result.correcao ? `Correcao: ${result.correcao}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
            topicId: input.topicId,
            disciplineId: input.disciplineId,
          });
          result.saved = true;
        } catch {
          result.saved = false;
        }
      }

      return result;
    }),

  executeAction: protectedProcedure
    .input(
      z.object({
        type: z.string(),
        payload: z.any(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.type === "create_flashcard") {
        const { front, back, disciplineId, topicId } = input.payload;
        await storage.createFlashcard({
          userId: ctx.user.id,
          disciplineId: Number(disciplineId),
          topicId: topicId ? Number(topicId) : undefined,
          front,
          back,
        });
        return { success: true, message: "Flashcard criado com sucesso!" };
      }

      if (input.type === "reschedule_revision") {
        const { topicId, newDate } = input.payload;
        const revisions = await storage.getRevisionsByUser(ctx.user.id);
        const pendingRev = revisions.find(
          (r) => r.topicId === Number(topicId) && !r.completed && !r.ignored,
        );
        if (pendingRev) {
          await storage.rescheduleRevision(pendingRev.id, ctx.user.id, newDate);
          return { success: true, message: "Revisão reagendada!" };
        }
        throw new Error(
          "Nenhuma revisão pendente encontrada para este tópico.",
        );
      }

      if (input.type === "update_note") {
        const { id, content, title } = input.payload;
        if (id) {
          await storage.updateNote(Number(id), ctx.user.id, { content, title });
        } else {
          await storage.createNote({ userId: ctx.user.id, title, content });
        }
        return { success: true, message: "Anotação atualizada!" };
      }

      return { success: false, message: "Tipo de ação desconhecido." };
    }),

  /**
   * Insights Neurais — Análise profunda de conexões entre matérias e detecção de "efeito platô"
   */
  getNeuralInsights: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [stats, weak, errors, disciplines, revisions, notes, observations] =
        await Promise.all([
          storage.getDashboardStats(ctx.user.id),
          storage.getWeakTopicsFromSnapshot(ctx.user.id, 70),
          storage
            .getQuestionErrorsByUser(ctx.user.id, { limit: 30 })
            .then((r) => r.items),
          storage.getDisciplinesByUser(ctx.user.id),
          storage.getRevisionsByUser(ctx.user.id),
          storage.getNotesByUser(ctx.user.id),
          durableMemoryLines(ctx.user.id, 8),
        ]);

      const prompt = `Você é o Mentor SOE. Sua tarefa é realizar uma "Neuro-Análise" do perfil do aluno.
      
      DADOS:
      - Memória durável (o que eu já sei de você): ${observations.join(" | ")}
      - Tópicos Críticos: ${weak.map((t) => t.topicName).join(", ")}
      - Erros Recentes: ${errors.map((e) => e.errorOrigin).join(", ")}
      
      OBJETIVO:
      Identifique conexões invisíveis entre as falhas do aluno. Por exemplo: "Você erra controle de constitucionalidade porque ainda tem lacunas em Teoria da Constituição".
      Detecte se o aluno está em um "Platô de Desempenho" e por quê.
      
      Retorne um JSON com:
      {
        "diagnosis": "Análise profunda da raiz dos problemas",
        "crossConnections": ["Conexão 1", "Conexão 2"],
        "plateauDetection": "Status do platô (Sim/Não + Explicação)",
        "masteryAction": "A 'Ação de Mestre' — 1 única coisa que mudará tudo"
      }`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1200);
        return extractJSON(raw);
      } catch (err: any) {
        throw new Error(`Falha nos insights neurais: ${err.message}`);
      }
    }),

  /**
   * Shadow Examiner — Gera uma sessão de "Stress" com questões focadas em derrubar o aluno
   */
  generateShadowSession: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        count: z.number().default(5),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [observations, errors, weak] = await Promise.all([
        durableMemoryLines(ctx.user.id, 8),
        storage
          .getQuestionErrorsByUser(ctx.user.id, { limit: 20 })
          .then((r) => r.items),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 70),
      ]);

      const prompt = `Você é o "Shadow Examiner" do SOE — seu objetivo é criar questões que TESTEM O LIMITE do aluno.
      
      CONTEXTO DE FALHAS DO ALUNO:
      - Memória durável: ${observations.join(" | ")}
      - Erros reais cometidos: ${errors.map((e) => e.statement.substring(0, 100)).join("\n")}
      
      TAREFA:
      Gere ${input.count} questões inéditas de múltipla escolha. 
      Cada questão deve ser uma "pegadinha" ou explorar uma confusão de lógica que o aluno já demonstrou ter nas observações acima.
      Foque nos temas: ${weak
        .slice(0, 3)
        .map((t) => t.topicName)
        .join(", ")}.

      Retorne um JSON com:
      {
        "questions": [
          {
            "statement": "...",
            "alternatives": [{"letter": "A", "text": "..."}, ...],
            "correctAnswer": "A",
            "trapExplanation": "Por que esta questão foi feita para te derrubar e qual o detalhe que você costuma esquecer"
          }
        ]
      }`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 2500);
        return extractJSON(raw);
      } catch (err: any) {
        throw new Error(`Falha ao gerar Shadow Session: ${err.message}`);
      }
    }),

  /**
   * Fact-Checker de Notas — Analisa anotações em busca de erros teóricos
   */
  verifyNoteAccuracy: protectedProcedure
    .input(
      z.object({
        noteId: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const notes = await storage.getNotesByUser(ctx.user.id);
      const note = notes.find((n) => n.id === input.noteId);
      if (!note) throw new Error("Nota não encontrada");

      const prompt = `Você é o Revisor Técnico SOE. Analise a seguinte anotação de estudo de um aluno concorseiro.
      Sua missão é encontrar erros factuais, prazos errados, leis revogadas ou confusões conceituais.
      
      NOTA:
      Título: ${note.title}
      Conteúdo: ${note.content}
      
      Retorne um JSON:
      {
        "isValid": boolean,
        "findings": [
          {
            "severity": "critical" | "warning" | "tip",
            "originalText": "trecho problemático",
            "correction": "o que deveria ser",
            "reason": "explicação técnica/legal"
          }
        ],
        "summary": "Resumo geral da qualidade da nota"
      }`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 1500);
        return extractJSON(raw);
      } catch (err: any) {
        throw new Error(`Falha no Fact-Check: ${err.message}`);
      }
    }),

  /**
   * Audio-Mentor Script — Gera o roteiro narrativo para uma revisão em áudio
   */
  generateAudioReviewScript: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [briefing, observations, weak] = await Promise.all([
        // Simulando a chamada interna para pegar o briefing do dia
        Promise.resolve({ briefing: "" }),
        durableMemoryLines(ctx.user.id, 6),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 65),
      ]);

      const prompt = `Você é um Professor Particular de alto nível gravando um áudio de 5 minutos para seu aluno.
      Use uma linguagem natural, falada, encorajadora e direta. Não use listas, use parágrafos narrativos.
      
      CONTEÚDO PARA ABORDAR:
      - Memória durável do aluno: ${observations.slice(-3).join(" | ")}
      - Tópicos críticos: ${weak
        .slice(0, 2)
        .map((t) => t.topicName)
        .join(" e ")}
      
      ESTRUTURA DO ROTEIRO:
      1. Introdução rápida (E aí, pronto para o dia de hoje?).
      2. Revisão rápida do "calcanhar de Aquiles" (os pontos fracos detectados).
      3. O "Pulo do Gato" (uma dica técnica de ouro para hoje).
      4. Mensagem de foco.
      
      Retorne apenas o texto do roteiro, pronto para ser lido por um sintetizador de voz (TTS).`;

      try {
        const script = await callAI(input.provider, input.apiKey, prompt, 1200);
        return { script };
      } catch (err: any) {
        throw new Error(`Falha ao gerar roteiro de áudio: ${err.message}`);
      }
    }),

  /**
   * Propose Flashcard Cleanup — Identifica flashcards de temas masterizados para arquivamento
   */
  proposeFlashcardCleanup: protectedProcedure.query(async ({ ctx }) => {
    const [flashcards, topics] = await Promise.all([
      storage.getFlashcardsByUser(ctx.user.id),
      storage.getTopicsByUser(ctx.user.id),
    ]);

    const activeCards = flashcards.filter((f) => !f.archived);

    const proposals = topics
      .filter(
        (t) =>
          t.performance &&
          t.performance.questionsResolved > 20 &&
          t.performance.accuracy > 92,
      )
      .map((t) => {
        const topicCards = activeCards.filter((f) => f.topicId === t.id);
        if (topicCards.length === 0) return null;

        return {
          topicId: t.id,
          topicName: t.name,
          accuracy: t.performance!.accuracy,
          questionCount: t.performance!.questionsResolved,
          cardCount: topicCards.length,
          cardIds: topicCards.map((f) => f.id),
        };
      })
      .filter(Boolean);

    return { proposals };
  }),

  /**
   * Execute Flashcard Cleanup — Arquiva os flashcards selecionados
   */
  executeFlashcardCleanup: protectedProcedure
    .input(z.object({ cardIds: z.array(z.number()) }))
    .mutation(async ({ ctx, input }) => {
      for (const id of input.cardIds) {
        await storage.archiveFlashcard(id, ctx.user.id, true);
      }
      return { success: true, archivedCount: input.cardIds.length };
    }),

  /**
   * Get Concept Confusions — Retorna a matriz de confusão do aluno
   */
  getConceptConfusions: protectedProcedure.query(async ({ ctx }) => {
    return await storage.getConceptConfusions(ctx.user.id);
  }),

  /**
   * Get Mentor Recommendation — O "Foco de Hoje" IA-Driven (Premium v2)
   */
  getMentorRecommendation: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [
        rebalance,
        forgetting,
        weakFromSnap,
        essays,
        observations,
        recentErrors,
        notes,
        flashcards,
        regressions,
        topics,
        revisions,
        disciplines,
        peakHours,
        distratorPattern,
      ] = await Promise.all([
        storage.getDisciplineRebalanceReport(ctx.user.id),
        storage.getForgettingVelocityByDiscipline(ctx.user.id),
        storage.getWeakTopicsFromSnapshot(ctx.user.id, 75),
        storage.getEssaysByUser(ctx.user.id),
        durableMemoryLines(ctx.user.id, 6),
        storage
          .getQuestionErrorsByUser(ctx.user.id, { limit: 15 })
          .then((r) => r.items),
        storage.getNotesByUser(ctx.user.id),
        storage.getFlashcardsByUser(ctx.user.id),
        storage.getBrowserRegressions(ctx.user.id, 5),
        storage.getTopicsByUser(ctx.user.id),
        storage.getRevisionsByUser(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getPeakHoursAnalysis(ctx.user.id),
        storage.getDistractorPatternAnalysis(ctx.user.id),
      ]);

      const plateaus = topics.filter((t) => {
        const perf = t.performance;
        if (!perf || perf.questionsResolved < 10) return false;
        const accuracy = perf.correctCount / perf.questionsResolved;
        const topicRevs = revisions.filter(
          (r) => r.topicId === t.id && r.completed,
        );
        return (
          accuracy < 0.65 &&
          (perf.questionsResolved > 30 || topicRevs.length > 3)
        );
      });

      // Check for pending mined exams (Laboratory)
      const storagePath = path.join(process.cwd(), "data", "mined_exams");
      let minedExamsCount = 0;
      if (fs.existsSync(storagePath)) {
        minedExamsCount = fs
          .readdirSync(storagePath)
          .filter((f) => f.endsWith(".json")).length;
      }

      const pendingEssays = essays.filter((e) => e.status !== "corrected");
      const lowFlashcards = flashcards.filter((f) => f.interval <= 1).length;

      // IDEA 2: Tone-Shifting (Modulação Psicológica Automática)
      let globalAcc = 70;
      if (rebalance.length > 0) {
        const totalQ = rebalance.reduce(
          (acc, d) => acc + d.questionsResolved,
          0,
        );
        const totalC = rebalance.reduce(
          (acc, d) => acc + (d.accuracy * d.questionsResolved) / 100,
          0,
        );
        if (totalQ > 0) globalAcc = (totalC / totalQ) * 100;
      }
      const toneInstruction =
        globalAcc < 50
          ? "O aluno está enfrentando um momento mais desafiador no rendimento. Seja empático, encorajador e focado em reconstruir a base com segurança e apoio."
          : "O aluno tem bom rendimento geral. Seja um mentor estratégico e motivador: aponte os pontos de atenção de forma transparente e estimulante, incentivando a evolução sem broncas, sarcasmo ou tom agressivo.";

      // Matriz de Equilíbrio de Estudos (Cross-Pollination)
      const sortedD = [...rebalance].sort((a, b) => b.accuracy - a.accuracy);
      const topD = sortedD.slice(0, 2);
      const weakD = [...rebalance]
        .sort((a, b) => a.accuracy - b.accuracy)
        .slice(0, 2);
      const crossPollination = `Equilíbrio de Estudos: Ele(a) se destaca em [${topD.map((d) => d.name).join(", ")}], mas apresenta maior vulnerabilidade em [${weakD.map((d) => d.name).join(", ")}]. Oriente o aluno a direcionar energia de forma inteligente e motivada para as matérias vulneráveis.`;

      // Auditoria de Pico de Performance (Time-of-Day Tracking)
      const peakHoursText =
        peakHours.length > 0
          ? `Horários de Pico: ${peakHours.map((h) => `${h.hour}h: ${Math.round(h.avgAccuracy * 100)}% (${h.sessions} sessões)`).join(", ")}`
          : "Sem dados de horário ainda.";

      // Mapeamento Psicológico de Distratores (Por que você erra?)
      const distratorText =
        distratorPattern.length > 0
          ? `Padrão de Erro: ${distratorPattern.map((d) => `${d.pattern} ${d.percentage}%`).join(", ")} — Identifique se há viés cognitivo recorrente.`
          : "Sem padrão de distrator identificado.";

      const prompt = `Você é o Mentor SOE. Sua missão é analisar a "Nuvem de Dados" do aluno e definir a AÇÃO MESTRE para hoje.
      
      ANÁLISE DE PERFORMANCE:
      - ${peakHoursText}
      - ${distratorText}
      
      DADOS BRUTOS:
      - Rebalanceamento (Aproveitamento): ${JSON.stringify(rebalance.slice(0, 3))}
      - Pontos Cegos (Browser): ${JSON.stringify(weakFromSnap.slice(0, 5))}
      - Últimos Erros: ${recentErrors.map((e: any) => `${e.disciplineName} > ${e.errorOrigin}`).join(", ")}
      - Regressões Detectadas: ${regressions.length > 0 ? regressions.map((r: any) => `${r.disciplineName} > ${r.topicName} (-${r.accuracyDrop}%)`).join(", ") : "Nenhuma"}
      - Temas em Platô (Estagnados): ${plateaus.length > 0 ? plateaus.map((p: any) => `${p.disciplineName} > ${p.topicName} (${Math.round((p.performance?.correctCount / p.performance?.questionsResolved) * 100)}%)`).join(", ") : "Nenhum"}
      - Memória durável (fatos guardados sobre este aluno): ${observations.slice(-5).join(" | ")}
      
      ANÁLISE DE FUGA COGNITIVA E TOM MENTAL:
      - ${crossPollination}
      - ${toneInstruction}
      
      CRITÉRIOS DE PRIORIDADE:
      1. REGRESSÃO CRÍTICA (queda >5%): PRIORIDADE MÁXIMA.
      2. PLATÔ (acerto <65% persistente): PRIORIDADE ALTA.
      3. PONTOS CEGOS (Browser): PRIORIDADE ESTRATÉGICA.
      
      INSTRUÇÕES DE RESPOSTA E TOM:
      - Seja um Mentor Estratégico, Construtivo e Motivador.
      - NUNCA dê 'esporro', bronca ou insultos, e NUNCA use tom agressivo ou termos depreciativos (é estritamente proibido usar palavras como 'mediocridade', 'simulacro', 'covardia', 'mascarar ego', 'vício em dopamina', 'masturbar ego'). O aluno busca compreender o diagnóstico crítico de maneira lúcida e sentir-se encorajado a evoluir.
      - O "diagnostic" deve ser uma análise cirúrgica e motivadora: explique com clareza a oportunidade de melhoria baseada nos números (ex: "Sua taxa de acerto em Equivalências Lógicas está em 11%, mas ajustando a prática conceitual este assunto virará um grande diferencial no seu desempenho.").
      - O "actionPlan" deve ser um passo a passo prático, objetivo e executável de 15-30 min para avançar hoje.
      - O "prediction" deve ser uma visão estratégica e encorajadora do ganho na prova ao dominar este tópico.
      - Mantenha a resposta direta, leve e objetiva — sem ser prolixo nem chato.
      
      ATENÇÃO: É ESTRITAMENTE PROIBIDO usar aspas duplas (") dentro dos seus textos (use aspas simples se precisar).
      IMPORTANTE: Retorne APENAS um bloco JSON válido no formato abaixo. Não adicione nenhum texto antes ou depois.
      \`\`\`json
      {
        "disciplineName": "Nome da Matéria",
        "diagnostic": "Análise técnica granular baseada nos dados",
        "actionPlan": "Passo a passo prático e imediato",
        "prediction": "Previsão exata do impacto e risco na prova",
        "priority": "alta",
        "contextTag": "Estatística rápida"
      }
      \`\`\`
      `;

      let raw = "";
      try {
        // Increase maxTokens significantly because new Gemini models (2.0/3.0) use Chain-of-Thought
        // "thoughts" tokens count towards maxOutputTokens, causing premature truncation if set too low.
        raw = await callAI(input.provider, input.apiKey, prompt, 4000);
        const parsed = extractJSON(raw) as any;

        // IDEA 4: Intervenção na Fila de Agendamento (Emergency Bypass)
        if (parsed.priority === "alta" && parsed.disciplineName) {
          const dName = parsed.disciplineName.toLowerCase();
          const matchDisc = disciplines.find((d) =>
            d.name.toLowerCase().includes(dName),
          );
          if (matchDisc) {
            const weakTopics = topics
              .filter((t) => t.disciplineId === matchDisc.id)
              .sort(
                (a, b) =>
                  (a.performance?.accuracy || 0) -
                  (b.performance?.accuracy || 0),
              );
            if (weakTopics.length > 0) {
              await storage.createRevisions([
                {
                  userId: ctx.user.id,
                  topicId: weakTopics[0].id,
                  scheduledDate: localDayISO(),
                  type: "revision",
                  revisionNumber: 99, // Flag emergencial
                },
              ]);
            }
          }
        }

        // IDEA 1: Gravar este diagnóstico na memória estratégica do mentor
        if (parsed.diagnostic) {
          try {
            await storage.upsertMentorFacts(ctx.user.id, [
              {
                kind: "pattern",
                key: `diag:${stableHash(String(parsed.disciplineName ?? "").toLowerCase())}`,
                value: `${parsed.disciplineName ?? "Diagnóstico"}: ${String(
                  parsed.diagnostic,
                ).slice(0, 200)}`,
                confidence: 0.7,
                source: "diagnose",
              } as any,
            ]);
          } catch {}
        }

        // Find the IDs to return to the frontend for the "Resolve Questions" button
        const dName = (parsed.disciplineName || "").toLowerCase();
        const matchDisc = disciplines.find((d) =>
          d.name.toLowerCase().includes(dName),
        );
        let matchTopicId: number | undefined;
        let bankQuestionCount = 0;

        if (matchDisc) {
          const weakTopics = topics
            .filter((t) => t.disciplineId === matchDisc.id)
            .sort(
              (a, b) =>
                (a.performance?.accuracy || 0) - (b.performance?.accuracy || 0),
            );
          if (weakTopics.length > 0) {
            matchTopicId = weakTopics[0].id;
            const errors = await storage.getQuestionErrorsByUser(ctx.user.id, {
              topicId: matchTopicId,
              allForAnalysis: true,
            });
            bankQuestionCount = errors.items.filter(
              (q) => q.source === "mined",
            ).length;
          }
        }

        return {
          disciplineName: parsed.disciplineName || "Geral",
          disciplineId: matchDisc?.id,
          topicId: matchTopicId,
          bankQuestionCount,
          diagnostic:
            parsed.diagnostic ||
            (raw.length > 20 ? raw : "Análise de desempenho padrão."),
          actionPlan:
            parsed.actionPlan || "Siga seu cronograma de revisões agendadas.",
          prediction:
            parsed.prediction ||
            "A falta de foco em temas base pode reduzir sua média geral.",
          priority: (parsed.priority || "media") as "alta" | "media",
          contextTag: parsed.contextTag || "Rotina de Estudos",
          plateauCount: plateaus.length,
          regressionCount: regressions.length,
        };
      } catch (err: any) {
        return {
          disciplineName: "Erro de IA",
          diagnostic: raw
            ? `[RECUPERAÇÃO DE TEXTO DA IA]: ${raw}`
            : `[ERRO INTERNO]: ${err.message}`,
          actionPlan: "Tente clicar em 'Recalcular Rota' no botão acima.",
          prediction: "Falha na leitura do cérebro da IA.",
          priority: "alta" as const,
          contextTag: "Erro de Leitura",
          plateauCount: plateaus.length,
          regressionCount: regressions.length,
        };
      }
    }),

  /**
   * Gera Mnemônico Divertido/Bizarro/Spicy para uma confusão de conceitos
   */
  generateMnemonicForConfusion: protectedProcedure
    .input(
      z.object({
        conceptA: z.string(),
        conceptB: z.string(),
        explanation: z.string(),
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const prompt = `Você é um gênio na criação de mnemônicos ABSURDOS, BIZARROS e INESQUECÍVEIS para concurseiros.
O aluno confunde "${input.conceptA}" com "${input.conceptB}".
Explicação da confusão: ${input.explanation}

TAREFA:
Crie um mnemônico "Premium" E uma "Analogia Suja/Comum" (pode usar humor ácido, termos vulgares/baixo calão, contextos +18 ou situações bizarras se isso ajudar na memorização — o aluno deu permissão explícita para ser "sujo" se for mais eficiente).
O objetivo é que ele NUNCA MAIS confunda esses dois conceitos.

Retorne um JSON:
{
  "mnemonic": "O mnemônico em si (frase, acrônimo, historinha)",
  "analogy": "Uma analogia suja ou comum de alto impacto",
  "explanation": "Como aplicar esse mnemônico e analogia para diferenciar os conceitos"
}`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 600);
        return extractJSON(raw) as { mnemonic: string; explanation: string };
      } catch (err: any) {
        throw new Error(`Falha ao gerar mnemônico: ${err.message}`);
      }
    }),

  /**
   * Save Concept Confusion — Salva uma nova confusão detectada
   */
  saveConceptConfusion: protectedProcedure
    .input(
      z.object({
        conceptA: z.string(),
        conceptB: z.string(),
        explanation: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await storage.addConceptConfusion(ctx.user.id, input);
      return { success: true };
    }),

  /**
   * Analisa uma sessão de questões recém-finalizada e gera um Post-Mortem estratégico.
   */
  analyzeStudySession: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        topicName: z.string(),
        disciplineName: z.string(),
        accuracy: z.number(),
        results: z.array(
          z.object({
            correct: z.boolean(),
            errorOrigin: z
              .enum(["attention", "forgetting", "theory", "trap"])
              .nullable(),
          }),
        ),
        totalQuestions: z.number(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const errorCounts = {
        attention: input.results.filter((r) => r.errorOrigin === "attention")
          .length,
        forgetting: input.results.filter((r) => r.errorOrigin === "forgetting")
          .length,
        theory: input.results.filter((r) => r.errorOrigin === "theory").length,
        trap: input.results.filter((r) => r.errorOrigin === "trap").length,
      };

      const prompt = `Você é o Mentor SOE.
Analise o resultado desta sessão de questões e gere um "Dossiê Post-Mortem".

DADOS DA SESSÃO:
- Disciplina: ${input.disciplineName}
- Tópico: ${input.topicName}
- Aproveitamento: ${input.accuracy}% (${input.totalQuestions} questões)
- Padrão de Erros:
  • Atenção: ${errorCounts.attention}
  • Esquecimento: ${errorCounts.forgetting}
  • Falta de Base (Teoria): ${errorCounts.theory}
  • Pegadinhas da Banca: ${errorCounts.trap}

OBJETIVO:
Seja claro, construtivo e estratégico. Não use clichês nem tom agressivo ou desmotivador.
Explique por que o aluno errou e use uma analogia didática e inusitada para fixar a lógica.

Retorne um JSON:
{
  "diagnosis": "Diagnóstico curto do padrão (ex: Você sabe a matéria mas está sendo engolido pela banca)",
  "briefing": "O Post-Mortem detalhado (3-4 linhas) com a causa raiz",
  "analogy": "Uma analogia comum ou 'suja' para o aluno nunca mais esquecer a regra (1-2 frases)",
  "nextStep": "Ação imediata para amanhã (ex: Rever mapa mental de Atos Compostos)",
  "tone": "alerta" | "incentivo" | "critico"
}`;

      try {
        const raw = await callAI(input.provider, input.apiKey, prompt, 500);
        return extractJSON(raw) as any;
      } catch (err: any) {
        throw new Error("Falha ao gerar post-mortem: " + err.message);
      }
    }),

  /**
   * Testa a validade das chaves de API configuradas.
   */
  testKey: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().min(1),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const { testAiKey } = await import("./aiProviders");
      return await testAiKey(input.provider, input.apiKey);
    }),

  askLibrarian: protectedProcedure
    .input(
      z.object({
        query: z.string(),
        apiKey: z.string(),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ input }) => {
      const context = await storage.searchLibraryText(input.query, 4);
      const contextText =
        context.length > 0
          ? context.join("\n\n---\n\n")
          : "Nenhum material específico encontrado na sua biblioteca local sobre este tema.";

      const prompt = `Você é o "Bibliotecário do SOE". Sua tarefa é responder perguntas do aluno baseando-se estritamente no material da biblioteca dele abaixo.
      Se a informação não estiver no material, avise, mas tente correlacionar com o conhecimento que você tem de concursos.
      
      CONTEXTO DA BIBLIOTECA DO ALUNO:
      ${contextText}
      
      PERGUNTA DO ALUNO:
      ${input.query}
      
      Responda de forma técnica, mas didática. Use negrito para destacar termos importantes.`;

      const response = await callAI(input.provider, input.apiKey, prompt, 2500);
      return {
        answer: response,
        sources: context.length,
      };
    }),

  generateCrossfireMock: protectedProcedure
    .input(
      z.object({
        apiKey: z.string(),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const browserQuestions = await storage.getRandomBrowserJsonQuestions(4);

      const minedCounts = await storage.getMinedQuestionsCountByTopic();
      const minedExamsDir = path.join(process.cwd(), "data", "mined_exams");
      let labQuestions: any[] = [];
      if (fs.existsSync(minedExamsDir)) {
        const files = fs
          .readdirSync(minedExamsDir)
          .filter((f) => f.endsWith(".json"));
        if (files.length > 0) {
          const randomFile = files[Math.floor(Math.random() * files.length)];
          try {
            const data = JSON.parse(
              fs.readFileSync(path.join(minedExamsDir, randomFile), "utf8"),
            );
            const qs = Array.isArray(data) ? data : data.questions || [];
            labQuestions = qs.sort(() => 0.5 - Math.random()).slice(0, 4);
          } catch (e) {}
        }
      }

      // 3. Gerar 2 questões de "Maldade" (Banca Mirror) baseadas nas confusões do usuário
      const settings = await storage.getUserSettings(ctx.user.id);
      const confusions = settings?.conceptConfusions || [];
      let mirrorQuestions: any[] = [];

      if (confusions.length > 0) {
        const c = confusions[Math.floor(Math.random() * confusions.length)];
        const mirrorPrompt = `Gere 2 questões inéditas de múltipla escolha focadas na confusão entre ${c.conceptA} e ${c.conceptB}. 
        Use o formato JSON: [{"statement": "...", "alternatives": [{"letter": "A", "text": "..."}], "correctAnswer": "A", "hint": "..."}]`;
        const mirrorRes = await callAI(
          input.provider,
          input.apiKey,
          mirrorPrompt,
          3000,
        );
        try {
          mirrorQuestions = extractJSON(mirrorRes) as any[];
        } catch (e) {}
      } else {
        // Fallback se não tiver confusões
        const fallbackPrompt = `Gere 2 questões inéditas de Direito Administrativo nível difícil. 
        Use o formato JSON: [{"statement": "...", "alternatives": [{"letter": "A", "text": "..."}], "correctAnswer": "A", "hint": "..."}]`;
        const mirrorRes = await callAI(
          input.provider,
          input.apiKey,
          fallbackPrompt,
          3000,
        );
        try {
          mirrorQuestions = extractJSON(mirrorRes) as any[];
        } catch (e) {}
      }

      // Consolidar e Embaralhar
      const all = [
        ...browserQuestions.map((q) => ({ ...q, source: "Browser (Legado)" })),
        ...labQuestions.map((q) => ({ ...q, source: "Biblioteca Lab" })),
        ...mirrorQuestions.map((q) => ({
          ...q,
          source: "Banca Mirror (Inédita)",
        })),
      ].sort(() => 0.5 - Math.random());

      return {
        mockTitle: `Simulado Fogo Cruzado - ${new Date().toLocaleDateString()}`,
        questions: all,
      };
    }),

  //
  // Tudo aqui passa pela camada de storage. O cliente não manda histórico, não
  // guarda thread e não decide entrega: ele só mostra o que foi persistido.

  /** Abre (ou cria) a conversa principal e devolve o que já estava gravado. */
  threadOpen: protectedProcedure
    .input(
      z
        .object({
          threadId: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const thread = await storage.getOrCreateMentorThread(
        ctx.user.id,
        input?.threadId,
      );
      const messages = await visibleMentorMessages(
        ctx.user.id,
        thread.id,
        input?.limit ?? 60,
      );
      return { thread, messages };
    }),

  messageForNotice: protectedProcedure
    .input(z.object({ id: z.string().regex(/^(?:n-)?[1-9]\d{0,14}$/) }))
    .query(({ ctx, input }) => storage.findMentorNotice(ctx.user.id, input.id)),

  threadMessages: protectedProcedure
    .input(
      z.object({
        threadId: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const thread = await storage.getOrCreateMentorThread(
        ctx.user.id,
        input.threadId,
      );
      return visibleMentorMessages(ctx.user.id, thread.id, input.limit ?? 60);
    }),

  /**
   * Total de mensagens da thread, sem paginação. A migração do histórico
   * antigo confere por este número: contar uma página de 200 reprovava
   * qualquer aluno com mais de 200 mensagens e recriava a conversa a cada boot.
   */
  threadMessageCount: protectedProcedure
    .input(z.object({ threadId: z.number().int().positive().optional() }))
    .query(async ({ ctx, input }) => {
      const thread = await storage.getOrCreateMentorThread(
        ctx.user.id,
        input.threadId,
      );
      const total = await storage.countMentorMessages(ctx.user.id, thread.id);
      return { threadId: thread.id, total };
    }),

  messageMarkRead: protectedProcedure
    .input(z.object({ messageIds: z.array(z.number().int()).max(200) }))
    .mutation(async ({ ctx, input }) => ({
      changed: await storage.markMentorMessagesRead(
        ctx.user.id,
        input.messageIds,
      ),
    })),

  threadList: protectedProcedure.query(async ({ ctx }) => {
    const threads = await storage.listMentorThreads(ctx.user.id);
    const result = [];
    for (const thread of threads) {
      const messages = await storage.listMentorMessages(
        ctx.user.id,
        thread.id,
        200,
      );
      result.push({
        ...thread,
        messageCount: messages.length,
        lastMessageAt: messages[messages.length - 1]?.createdAt ?? null,
      });
    }
    return result;
  }),

  threadCreate: protectedProcedure
    .input(z.object({ title: z.string().max(80).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const thread = await storage.createMentorThread(
        ctx.user.id,
        input?.title ?? "Nova Conversa",
      );
      return { thread };
    }),

  threadDelete: protectedProcedure
    .input(z.object({ threadId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => ({
      deleted: await storage.deleteMentorThread(ctx.user.id, input.threadId),
    })),

  messageAppend: protectedProcedure
    .input(
      z.object({
        threadId: z.number().int().positive().optional(),
        role: z.enum(["assistant", "user"]),
        content: z.string().min(1).max(8000),
        createdAt: z.string().optional(),
        kind: z.string().max(40).optional(),
        notificationId: z.number().int().positive().optional(),
        workerKey: z.string().max(512).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => ({
      message: await storage.appendMentorMessage(ctx.user.id, input),
    })),

  /** Painel "O que eu lembro de você". */
  /** Painel "O que o Mentor vê": fontes, contagens e atualização. */
  contextOverview: protectedProcedure
    .input(
      z.object({ questionBankMeta: questionBankMetaSchema }).optional(),
    )
    .query(async ({ ctx, input }) => {
    const context = await mentorFullContextFor(
      ctx.user.id,
      prepareQuestionBankMeta(input?.questionBankMeta),
    );
    const { promptBlock: _promptBlock, ...overview } = context;
    return overview;
    }),

  memoryList: protectedProcedure.query(async ({ ctx }) => {
    const facts = await storage.listMentorFacts(ctx.user.id);
    const active = activeFacts(facts);
    return {
      facts: active,
      cards: active.map((fact) => ({
        id: fact.id,
        kind: fact.kind,
        key: fact.key,
        label:
          {
            goal: "Objetivo",
            preference: "Preferência",
            pattern: "Padrão de estudo",
            constraint: "Restrição",
            event: "Acontecimento",
          }[fact.kind] ?? fact.kind,
        value: fact.value,
        since: fact.firstSeen,
        lastSeen: fact.lastSeen,
        timesSeen: fact.timesSeen,
        confidence: fact.confidence,
        source: fact.source,
      })),
    };
  }),

  memoryUpsert: protectedProcedure
    .input(
      z.object({
        facts: z
          .array(
            z.object({
              kind: z.enum([
                "goal",
                "preference",
                "pattern",
                "constraint",
                "event",
              ]),
              key: z.string().min(2).max(64),
              value: z.string().min(2).max(160),
              confidence: z.number().min(0).max(1).optional(),
              source: z.string().max(24).optional(),
            }),
          )
          .max(20),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const result = await storage.upsertMentorFacts(ctx.user.id, input.facts);
      return { facts: activeFacts(result.facts), changed: result.changed };
    }),

  /** Apagar um fato. Ele também sai do prompt (a montagem lê do storage). */
  memoryDelete: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => ({
      deleted: await storage.deleteMentorFact(ctx.user.id, input.id),
    })),

  /**
   * Extrai fatos dos dados reais do aluno (determinístico, sem token) e, se
   * houver chave, complementa com objetivo/preferência que ele contou no chat.
   */
  memoryExtract: protectedProcedure
    .input(
      z
        .object({
          apiKey: z.string().optional(),
          provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      // Mesmo caminho do turno do chat: um extrator só, determinístico + IA
      // opcional, para a memória não divergir dependendo de quem chamou.
      const { saved, complemented } = await learnFactsForUser(ctx.user.id, {
        apiKey: input?.apiKey,
        provider: input?.provider ?? "gemini",
        ai: Boolean(input?.apiKey),
      });

      const facts = activeFacts(await storage.listMentorFacts(ctx.user.id));
      return { facts, saved, complemented };
    }),

  /**
   * Turno proativo: decide, grava e só então agenda o alarme.
   *
   * Ordem obrigatória: guard -> mensagem no storage -> agenda -> turno.
   * Se o guard reprovar, grava o turno com skipReason e não agenda nada.
   */
  /**
   * Plano do recado proativo (6.10.2): a semana, não só o dia.
   *
   * Devolve o que já saiu, o que está agendado, a fila de hoje e os horários
   * dos próximos 7 dias, cada um com o assunto sorteado pela rotação. Sem
   * teto/cooldown/silêncio por padrão: dailyCap só vem preenchido se o aluno
   * definiu um limite explícito (null = sem limite). NÃO chama IA.
   */
  beatPlan: protectedProcedure
    .input(
      z.object({ questionBankMeta: questionBankMetaSchema }).optional(),
    )
    .query(async ({ ctx, input }) => {
    const {
      policyData,
      agenda,
      capChoice,
      snapshotBase,
      progress,
      quietWindow,
      address,
      proactiveConfig,
    } = await mentorPolicyDataFor(
      ctx.user.id,
      prepareQuestionBankMeta(input?.questionBankMeta),
    );
    const today = localDayISO();
    // Fase 0: pausa do dono cala o push. Sem pausa, o plano roda como sempre.
    const pausedUntil = mentorPausedUntil(
      await storage.getUserSettings(ctx.user.id),
      Date.now(),
    );
    if (pausedUntil != null) {
      const pausedFeedback = await mentorFeedbackEvents(ctx.user.id);
      const pausedLearned = learnMentorPreferences(pausedFeedback);
      return {
        today,
        window: `${today}:${MENTOR_WEEK_DAYS}`,
        // Pausado: quem cala é a pausa, não um teto. dailyCap mostra só o
        // limite explícito do aluno (null = sem limite).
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
          intentCooldownUntil: {},
          intentCooldownMs: {},
          scheduled: agenda
            .filter((item) => item.kind !== "follow_up" && item.intent)
            .map((item) => ({
              intent: item.intent,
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
    await detectIgnoredRecados(ctx.user.id);
    const feedbackEvents = await mentorFeedbackEvents(ctx.user.id);
    const learned = learnMentorPreferences(feedbackEvents);
    const turns = await storage.getMentorTurnsForLocalDay(ctx.user.id, today);
    // Follow-up pedido no chat não entra na conta proativa do dia.
    // Só follow-up explícito fica fora.
    const deliveredToday = turns.filter(
      (turn) =>
        turn.delivered &&
        !String(turn.contextHash ?? "").startsWith("follow_up:"),
    ).length;
    const pendingToday = agenda.filter(
      (item) => item.kind !== "follow_up" && localDayFrom(item.at) === today,
    );
    const extraSignals = buildMentorExtraSignals(policyData, progress);
    const deliveredForAging = await storage.listMentorAgenda(ctx.user.id, {
      state: "delivered",
    });
    const agingHistory = deliveredForAging
      .filter((item) => item.fingerprint)
      .map((item) => ({
        fingerprint: item.fingerprint!,
        at: Date.parse(item.deliveredAt ?? item.at),
      }));
    const allIntents = mentorIntentsWithData(
      policyData,
      agingHistory,
      Date.now(),
    );
    const lastDeliveredByIntent = new Map<string, number>();
    for (const row of agingHistory) {
      const intent = row.fingerprint.split("|")[0];
      lastDeliveredByIntent.set(
        intent,
        Math.max(lastDeliveredByIntent.get(intent) ?? 0, row.at),
      );
    }
    // Só o controle explícito por tipo (menos/pausar) filtra intent.
    // Cooldown de ignore e fade aprendido não calam mais nada.
    const intentAllowed = (intent: string) =>
      mentorIntentControlAllows(
        proactiveConfig.intentControls[intent],
        Date.now(),
        lastDeliveredByIntent.get(intent) ?? null,
      );
    const intents = allIntents.filter((intent) => intentAllowed(intent));
    const liveExtras = extraSignals.filter((signal) =>
      intentAllowed(signal.intent),
    );
    // Sem limite explícito do aluno, sem teto: dailyCap null na resposta,
    // 0 nas APIs do núcleo compartilhado (0 = sem limite).
    const dailyCap = explicitMentorDailyCap(capChoice);
    const sharedCap = mentorCapForShared(dailyCap);
    const now = Date.now();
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
    const settingsNow = (await storage.getUserSettings(ctx.user.id)) as any;
    const persistedPlan = sanitizeMentorPersistedPlan(
      settingsNow?.mentorBeatPlanV21,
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
    const liveIntentsAll = new Set<string>([
      ...allIntents,
      ...extraSignals.map((signal) => signal.intent),
    ]);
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
      liveIntents: liveIntentsAll,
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
      await storage.updateUserSettings(ctx.user.id, {
        mentorBeatPlanV21: builtPlan.persisted,
      } as any);
    }
    // Decisão fresca na fila: recado futuro cujo motivo morreu sai agora e a
    // ignição ressincroniza a fila nativa sem ele (nunca aviso vencido).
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
      if (!expired && atMs <= now) continue;
      const blocked = !intentAllowed(item.intent);
      if (!expired && !blocked && liveIntents.has(item.intent)) continue;
      const cancelReason = expired
        ? "expirado_suprimido"
        : blocked
          ? "intencao_pausada"
          : "motivo_morto";
      await storage.updateMentorAgendaState(ctx.user.id, item.id, "cancelled", {
        reason: cancelReason,
      });
      if (item.messageId)
        await storage.deleteMentorMessages(ctx.user.id, [item.messageId]);
      await storage.recordMentorTurn(ctx.user.id, {
        kind: "proactive",
        contextHash: `agenda:${item.id}`,
        skipReason: cancelReason,
        delivered: false,
      });
      item.state = "cancelled" as any;
    }
    // Fila proativa completa futura (não só hoje): a ignição precisa enxergar
    // o que já existe para preservar em falha, reparar o Android e não
    // duplicar. Follow-up tem fila nativa própria no aparelho.
    const futurePending = agenda.filter(
      (item) => item.kind !== "follow_up" && Date.parse(item.at) > now,
    );

    const deliveredAgenda = await storage.listMentorAgenda(ctx.user.id, {
      state: "delivered",
    });
    return {
      today,
      // Janela ancorada no plano persistente: abrir no dia seguinte não
      // refaz a semana do zero nem perde a cauda já planejada.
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
        intent: slot.intent as MentorBeatIntent,
        formato: slot.formato,
      })),
      items: futurePending
        .filter((item) => item.state === "pending")
        .map((item) => ({
          id: item.notificationId,
          messageId: item.messageId,
          at: item.at,
          title: item.title,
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
        intentCooldownUntil: {},
        intentCooldownMs: {},
        history: deliveredAgenda
          .filter((item) => item.fingerprint)
          .map((item) => ({
            fingerprint: item.fingerprint!,
            at: Date.parse(item.deliveredAt ?? item.at),
          })),
        scheduled: futurePending
          .filter((item) => item.state === "pending" && item.intent)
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
  }),

  /**
   * Substitui só o futuro ainda não entregue (6.10.2).
   *
   * O plano mais novo vence porque tem dado mais fresco. O que já foi entregue
   * e o histórico da conversa ficam intactos; os rascunhos que ainda não
   * chegaram ao aluno saem da agenda e da thread.
   */
  clearFutureAgenda: protectedProcedure
    .input(
      z
        .object({
          keepNotificationIds: z.array(z.number().int()).max(200).optional(),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const today = localDayISO();
      const agenda = await storage.listMentorAgenda(ctx.user.id, {
        state: "pending",
      });
      const keep = new Set(input?.keepNotificationIds ?? []);
      // Follow-up é compromisso do aluno: o plano da semana não mexe nele.
      // keepNotificationIds preserva recado novo confirmado e recado antigo
      // cujo substituto falhou; só o obsoleto sai.
      const future = agenda.filter(
        (item) =>
          localDayFrom(item.at) !== today &&
          item.kind !== "follow_up" &&
          !keep.has(item.notificationId),
      );
      for (const item of future) {
        await storage.updateMentorAgendaState(
          ctx.user.id,
          item.id,
          "cancelled",
        );
      }
      const messages = await storage.deleteMentorMessages(
        ctx.user.id,
        future.map((item) => item.messageId),
      );
      return { cancelled: future.length, messages };
    }),

  /**
   * "Já fiz por fora": grava o fato declarado e suprime o sinal de dias sem
   * estudo por 14 dias. Nunca mede e nunca conta ação concluída.
   */
  declareStudyOutside: protectedProcedure
    .input(
      z.object({
        signalId: z.string().min(1),
        topicId: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!isDeclaredAbsenceSignal(input.signalId)) {
        return { saved: false, reason: "sinal_nao_declaravel" as const };
      }
      const nowMs = Date.now();
      let subject: {
        kind: "topic" | "student";
        id: number | string;
        name?: string;
      } | null = { kind: "student", id: "student" };
      if (input.topicId != null) {
        const topic = await storage.getTopicById(input.topicId, ctx.user.id);
        if (!topic)
          return { saved: false, reason: "assunto_inexistente" as const };
        subject = { kind: "topic", id: topic.id, name: topic.name };
      }
      const factInput = buildDeclaredAbsenceFact({
        signalId: input.signalId,
        subject,
        now: nowMs,
      });
      const result = await storage.upsertMentorFacts(
        ctx.user.id,
        [factInput],
        nowMs,
      );
      const fact =
        result.facts.find(
          (row) =>
            row.declaredAbsence?.signalId === input.signalId &&
            row.declaredAbsence?.subject.kind === subject.kind &&
            String(row.declaredAbsence?.subject.id) === String(subject.id),
        ) ?? null;
      return {
        saved: fact != null,
        fact,
        expiresAt: fact?.expiresAt ?? null,
      };
    }),

  proactiveTurn: protectedProcedure
    .input(
      z.object({
        apiKey: z.string().optional(),
        provider: z.enum(["claude", "gemini", "openai"]).default("gemini"),
        /** epoch ms do disparo desejado (padrão: agora + 60s) */
        at: z.number().int().optional(),
        /**
         * Legado: ignorado. Sem teto/cooldown/gap por padrão; limite só o
         * explícito das settings do aluno (mentorDailyCap > 0).
         */
        dailyCap: z.number().int().optional(),
        /** 6.10.2: assunto do recado planejado (rotação da semana) */
        intent: z
          .enum([
            "revisao_vencida",
            "revisao_vencendo",
            "sequencia_risco",
            "erro_recorrente",
            "erro_reteste",
            "tempo_materia",
            "dias_parado",
            "redacao",
            "simulado",
            "discursiva",
            "edital_cobertura",
            "prova_proxima",
            "progresso",
            "retorno_pausa",
            "vespera_prova",
            "dia_prova",
            "pos_simulado",
            "meta_semanal",
            "checkin_semanal",
            "sem_prova_edital",
          ])
          .optional(),
        /** 6.10.2: 0 = hoje, 1 = amanhã, ... 6 = daqui a seis dias */
        planDay: z.number().int().min(0).max(13).optional(),
        /** 6.10.2: formato reservado pelo plano (padrão relatório). */
        formato: z.enum(["relatorio", "conversa"]).optional(),
        /** Substitui recado antigo no mesmo horário só após o guard aprovar. */
        replaceAt: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { policyData, facts, agenda, capChoice, progress } =
        await mentorPolicyDataFor(ctx.user.id);
      const today = localDayISO();
      // Forma única de retorno: ramo de silêncio devolve os mesmos campos do
      // ramo entregue (null/vazio), para quem chama não estreitar união.
      const emptyTurn = {
        messageId: null as number | null,
        notificationId: null as number | null,
        at: null as string | null,
        text: null as string | null,
        notificationBody: null as string | null,
        citations: [] as Array<{
          field: string;
          label: string;
          value: string;
        }>,
        usedTemplate: false,
        contextHash: null as string | null,
        formato: null as "relatorio" | "conversa" | null,
        pendingAgenda: agenda.length,
        actionRoute: null as string | null,
        actionLabel: null as string | null,
        fingerprint: null as string | null,
      };
      // Fase 0: pausa do dono cala o push antes de qualquer IA ou agenda.
      const pauseReason = mentorPauseSkipReason(
        await storage.getUserSettings(ctx.user.id),
        Date.now(),
      );
      if (pauseReason) {
        await storage.recordMentorTurn(ctx.user.id, {
          kind: "proactive",
          contextHash: `pausado_ate:${today}`,
          skipReason: pauseReason,
          delivered: false,
        });
        return {
          ...emptyTurn,
          delivered: false,
          skipReason: pauseReason,
          intent: input.intent ?? null,
          planDay: Math.max(0, Math.round(input.planDay ?? 0)),
        };
      }
      const planDay = Math.max(0, Math.round(input.planDay ?? 0));
      const futureDay = planDay > 0;
      const intent = input.intent;
      const at = new Date(input.at ?? Date.now() + 60_000);

      const turnsToday = await storage.getMentorTurnsForLocalDay(
        ctx.user.id,
        today,
      );
      const deliveredToday = turnsToday.filter(
        (turn) =>
          turn.delivered &&
          !String(turn.contextHash ?? "").startsWith("follow_up:"),
      ).length;
      const lastDelivered = [...turnsToday]
        .reverse()
        .find((turn) => turn.delivered);
      const previousDelivered =
        lastDelivered ??
        (
          await storage.getMentorTurnsForLocalDay(
            ctx.user.id,
            addLocalDays(today, -1),
          )
        )
          .reverse()
          .find((turn) => turn.delivered);

      const thread = await storage.getOrCreateMentorThread(ctx.user.id);
      const threadMessages = await storage.listMentorMessages(
        ctx.user.id,
        thread.id,
        120,
      );
      const fourteenDaysAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const recentTexts = threadMessages
        .filter(
          (message) =>
            message.role === "assistant" &&
            Date.parse(message.createdAt) >= fourteenDaysAgo,
        )
        .map((message) => message.content);

      const intents = mentorIntentsWithData(policyData);
      const learned = learnMentorPreferences(
        await mentorFeedbackEvents(ctx.user.id),
      );
      const extraSignals = buildMentorExtraSignals(policyData, progress);
      const extraSignal = isMentorExtraIntent(intent)
        ? extraSignals.find((row) => row.intent === intent)
        : undefined;
      const dailyCap = explicitMentorDailyCap(capChoice);
      const sharedCap = mentorCapForShared(dailyCap);
      const skipTurn = async (skipReason: string) => {
        await storage.recordMentorTurn(ctx.user.id, {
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
      // Carga do dia-alvo (entregue + pendente): só importa se o aluno
      // definiu um limite diário explícito.
      const targetDay = localDayFrom(at) ?? today;
      const deliveredAgendaAll = await storage.listMentorAgenda(ctx.user.id, {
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
        for (const turn of turnsToday) {
          if (!turn.delivered) continue;
          if (String(turn.contextHash ?? "").startsWith("follow_up:")) continue;
          const parsed = Date.parse(turn.at);
          if (Number.isFinite(parsed) && !targetTimes.includes(parsed))
            targetTimes.push(parsed);
        }
      }
      const activeFactsList = activeFacts(facts);
      // Sinal v2 do assunto (fato, fingerprint, ação).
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
        // Sem cooldown de fato: janela 0 desliga o padrão de 72h do
        // núcleo. O mesmo fato pode voltar quando o Mentor quiser.
        const deliveredAgenda = await storage.listMentorAgenda(ctx.user.id, {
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
          await storage.recordMentorTurn(ctx.user.id, {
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

      // Sem cadência de conversa nem teto de perguntas: o formato pedido
      // pelo plano é o formato que sai.
      const requestedFormato: MentorRecadoFormato =
        input.formato ?? "relatorio";
      const formato: MentorRecadoFormato = requestedFormato;

      // Plano B determinístico do assunto, tentado ANTES do template genérico:
      // primeiro o formato pedido, depois o outro. Sem isso, uma conversa
      // reprovada por 2 números cairia no "São 8970 revisões hoje".
      const fallbacks: Array<{
        text: string;
        formato: MentorRecadoFormato;
      }> = [];
      if (extraSignal) {
        fallbacks.push({
          text: extraSignal.fact,
          formato:
            extraSignal.intent === "checkin_semanal"
              ? "conversa"
              : "relatorio",
        });
      } else if (intent) {
        const requestedFallback = mentorIntentFallback(
          intent as any,
          policyData,
          formato,
        );
        if (requestedFallback)
          fallbacks.push({ text: requestedFallback, formato });
        // Slot de relatório nunca vira conversa por fallback.
        if (requestedFormato === "conversa" && formato === "conversa") {
          const relatorioFallback = mentorIntentFallback(
            intent as any,
            policyData,
            "relatorio",
          );
          if (relatorioFallback && relatorioFallback !== requestedFallback)
            fallbacks.push({
              text: relatorioFallback,
              formato: "relatorio",
            });
        }
      }

      const targetUsed = Math.max(
        targetDelivered,
        targetTimes.filter((time) => time !== at.getTime()).length,
      );
      // Fallback final é o fato do próprio sinal, nunca template genérico.
      if (!extraSignal && signal && "fact" in signal && signal.fact) {
        fallbacks.push({ text: signal.fact, formato: "relatorio" });
      }
      const policyContext = {
        now: Date.now(),
        data: policyData,
        facts: factsToPolicyFacts(
          activeFactsList.map((fact) => ({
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
          : ((previousDelivered as any)?.contextHash ?? null),
        recentTexts,
        // Cada (assunto, dia) é uma fotografia diferente: sem o sal, o segundo
        // dia do plano cairia como "sem_novidade" e a semana sairia vazia.
        contextSalt: intent
          ? `${intent}|${planDay}`
          : planDay > 0
            ? `plano|${planDay}`
            : undefined,
        formato,
        fallbacks,
      } as MentorPolicyContext;

      // Plano retomado não duplica. Com replaceAt, recado antigo no mesmo
      // horário pode ser substituído — mas só depois que o guard aprovar o
      // novo; se calar, o antigo continua valendo.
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
            (!input.replaceAt || item.kind === "follow_up"),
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
        (previousDelivered as any)?.contextHash ===
          computeContextHash({ ...policyContext, deliveredToday: 0 } as any);
      if (!sameContext && dailyCap != null) {
        // Só o limite explícito do aluno segura; gap não existe (gapMs 0).
        const slotFits = mentorSlotFits({
          at: at.getTime(),
          cap: dailyCap,
          load: { delivered: targetDelivered, times: targetTimes },
          replaceAt: input.replaceAt ? at.getTime() : null,
          gapMs: 0,
        });
        if (!slotFits.ok) return skipTurn(slotFits.reason);
      } else {
        // Mesma fotografia: quem cala é a novidade, no veredito abaixo.
      }
      let candidate: string | null = null;
      if (input.apiKey && !extraSignal) {
        const historico = mentorHistoryBlock(threadMessages);
        try {
          const prompt = intent
            ? mentorIntentPrompt({
                intent: intent as any,
                dayOffset: planDay,
                data: policyData,
                facts: factsToPromptLines(activeFactsList, 6),
                historico,
                formato,
                address: mentorAddressFromFacts(activeFactsList),
              })
            : `Você é o Mentor SOE. Escreva UM recado proativo de no máximo 2 frases para o aluno agora.
Regras: use pelo menos um dado real abaixo (número, disciplina, tópico ou data), não invente nada, não use clichê ("foco", "disciplina", "não desista", "você consegue"), não repita recado anterior.
${mentorAddressPromptBlock(mentorAddressFromFacts(activeFactsList))}
${mentorFormatInstruction(formato, Boolean(intent && historico?.trim()))}
Responda só o texto, sem aspas e sem JSON.

DADOS:
- Revisões pendentes hoje: ${policyData.pendingRevisions ?? 0}
- Disciplinas com acerto baixo: ${(policyData.weakDisciplines ?? []).map((d) => `${d.name} ${d.accuracy}%`).join("; ") || "nenhuma"}
- Erros recentes: ${(policyData.recentErrors ?? []).map((e) => e.topic ?? e.discipline ?? "?").join("; ") || "nenhum"}
- Acerto geral: ${policyData.accuracy ?? "sem dado"}%
- Dias sem estudar: ${policyData.daysWithoutStudy ?? 0}
- Fatos do aluno: ${factsToPromptLines(activeFactsList, 8).join(" | ") || "nenhum"}`;
          const toneLine =
            learned.tone === "direto"
              ? "\nTom: direto e curto, sem rodeio (o aluno pediu assim no feedback)."
              : learned.tone === "acolhedor"
                ? "\nTom: acolhedor, reconheça o esforço sem clichê."
                : "";
          const raw = await callAI(
            input.provider,
            input.apiKey,
            prompt + toneLine,
            400,
          );
          candidate = raw.trim().slice(0, 400) || null;
        } catch {
          candidate = null;
        }
      }

      const verdict = decideMentorDelivery(
        candidate ? { text: candidate, kind: "briefing" } : null,
        policyContext,
      );

      if (verdict.action === "silence") {
        await storage.recordMentorTurn(ctx.user.id, {
          kind: "proactive",
          contextHash: verdict.contextHash,
          skipReason: verdict.skipReason ?? "sem_dado_verificavel",
          delivered: false,
          // Turno de dia futuro não cai no dia de hoje.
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

      // Guard aprovou: agora sim o antigo do mesmo horário sai.
      if (input.replaceAt && replaceableAt.length > 0) {
        for (const item of replaceableAt) {
          await storage.updateMentorAgendaState(
            ctx.user.id,
            item.id,
            "cancelled",
            {
              reason: "substituido_por_plano_novo",
            },
          );
        }
        await storage.deleteMentorMessages(
          ctx.user.id,
          replaceableAt.map((item) => item.messageId),
        );
      }

      // 1) grava a mensagem (o toque depende dela existir)
      const message = await storage.appendMentorMessage(ctx.user.id, {
        threadId: thread.id,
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
              ...mentorWhyNow({ intent: signal.intent, fact: (signal as any).fact }),
            }
          : null,
      });

      // 2) só depois agenda o alarme (corpo curto; chat guarda o texto inteiro)
      const notificationBody = mentorNotificationBody(verdict.text!);
      const [agendaItem] = await storage.scheduleMentorAgenda(ctx.user.id, [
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
      ]);
      // 3) auditoria do turno: slot de dia futuro só vira entrega no
      // despacho, senão geração e entrega contavam como dois recados.
      await storage.recordMentorTurn(ctx.user.id, {
        kind: "proactive",
        contextHash: verdict.contextHash,
        delivered: !futureDay,
        messageId: message.id,
        at: futureDay ? at.toISOString() : undefined,
      });

      return {
        delivered: true,
        skipReason: null as string | null,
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
    }),

  /**
   * Despacho da agenda (Leva A/A+): follow-ups vencidos e recados planejados
   * para depois entram no fim da conversa com o horário em que valeram.
   */
  followUpDispatch: protectedProcedure
    .input(z.object({ now: z.number().int().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const now = input?.now ?? Date.now();
      const [{ policyData, facts, capChoice, progress }, settings] =
        await Promise.all([
          mentorPolicyDataFor(ctx.user.id),
          storage.getUserSettings(ctx.user.id),
        ]);
      const daysToExam = nextExamInDays((settings as any)?.exams, now);
      return dispatchMentorAgendaServer(ctx.user.id, {
        now,
        settings: settings ?? {},
        daysToExam,
        policyData,
        facts,
        // Só o limite explícito do aluno; null = sem limite no despacho.
        dailyCap: explicitMentorDailyCap(capChoice),
        progress,
      });
    }),

  /** Auditoria: por que falou ou por que calou nos últimos turnos. */
  turnList: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(20) }))
    .query(async ({ ctx, input }) => {
      const today = localDayISO();
      const turns = await storage.getMentorTurnsForLocalDay(ctx.user.id, today);
      return {
        today,
        deliveredToday: turns.filter((turn) => turn.delivered).length,
        turns: turns.slice(-input.limit),
      };
    }),

  /**
   * Motor de proatividade F1: pensa e grava a decisão, sem entregar nada.
   * Chamado na abertura, no retorno ao primeiro plano e no fim de sessão.
   */
  proactiveCycle: protectedProcedure
    .input(
      z
        .object({
          now: z.number().int().optional(),
          origem: z
            .enum(["abertura", "fim_de_sessao", "retorno", "estudo"])
            .default("abertura"),
          questionBankMeta: questionBankMetaSchema,
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const questionBankMeta = prepareQuestionBankMeta(
        input?.questionBankMeta,
      );
      // O ciclo monta candidatos do storage: persistir aqui faz o
      // planMentorCycle (settings) enxergar a base neste mesmo turno.
      await persistQuestionBankMeta(ctx.user.id, questionBankMeta);
      // A fotografia canônica do dia (a mesma do recado semanal) entra no
      // ciclo: o texto do card só pode citar número que o guard recebe.
      const { policyData } = await mentorPolicyDataFor(
        ctx.user.id,
        questionBankMeta,
      );
      return runMentorProactiveCycle(ctx.user.id, {
        now: input?.now,
        origem: input?.origem ?? "abertura",
        policyData,
      });
    }),

  currentMission: protectedProcedure.query(async ({ ctx }) =>
    selectMentorMission(
      await storage.listMentorOpportunities(ctx.user.id, { state: "offered" }),
    ),
  ),

  /** Consulta de auditoria do time. Sem tela, por decisão do CTO. */
  decisionList: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(50) }))
    .query(async ({ ctx, input }) => {
      const items = await storage.listMentorOpportunities(ctx.user.id, {
        limit: input.limit,
      });
      return { items, total: items.length };
    }),

  /** Apagar histórico de proatividade: direito do aluno, nasce na F1. */
  clearOpportunities: protectedProcedure.mutation(async ({ ctx }) => {
    const removed = await storage.clearMentorOpportunities(ctx.user.id);
    return { removed };
  }),

  /**
   * F2: reação do aluno ao card (Começar, Depois, Dispensar).
   * O botão Começar é navegação; aqui só o registro da decisão.
   */
  reactOpportunity: protectedProcedure
    .input(
      z.object({
        opportunityId: z.number().int(),
        reaction: z.enum(["accepted", "snoozed", "dismissed"]),
        hours: z.union([z.literal(1), z.literal(24), z.literal(72)]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const opportunity = await storage.reactMentorOpportunity(
        ctx.user.id,
        input.opportunityId,
        input.reaction,
        undefined,
        input.hours,
      );
      if (opportunity) {
        await recordMentorFeedback(ctx.user.id, {
          type:
            input.reaction === "accepted"
              ? "accepted"
              : input.reaction === "snoozed"
                ? "snoozed"
                : "dismissed",
          intent: opportunity.kind,
        }).catch(() => undefined);
      }
      return { updated: Boolean(opportunity), opportunity };
    }),

  /**
   * Reação de emoji do aluno a uma mensagem (uma por ator; emoji null
   * remove). Só registra na mensagem — nunca dispara resposta automática.
   * Não confundir com reactOpportunity (Começar/Depois/Dispensar do card).
   */
  messageReact: protectedProcedure
    .input(
      z.object({
        messageId: z.number().int().positive(),
        emoji: z.string().max(16).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.emoji !== null && !normalizeMentorReactionEmoji(input.emoji)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: mentorReactionInvalidMessage(input.emoji),
        });
      }
      try {
        const message = await storage.setMentorMessageReaction(
          ctx.user.id,
          input.messageId,
          input.emoji,
          "user",
        );
        // 👍/👎 em recado proativo alimenta o aprendizado (não dispara fala).
        if (
          message.proactive &&
          (input.emoji === "👍" || input.emoji === "👎")
        ) {
          await recordMentorFeedback(ctx.user.id, {
            type: input.emoji === "👍" ? "thumbs_up" : "thumbs_down",
            messageId: message.id,
            intent: message.proactive.intent,
          });
        }
        return { message };
      } catch (err) {
        if (err instanceof Error && /não encontrada/.test(err.message)) {
          throw new TRPCError({ code: "NOT_FOUND", message: err.message });
        }
        throw err;
      }
    }),

  /** Painel de eficácia: entregue/aberto/ignorado/adiado/avaliado/virou estudo. */
  efficacy: protectedProcedure.query(async ({ ctx }) => {
    const [
      agenda,
      turns,
      feedback,
      settings,
      revisions,
      errors,
      opportunities,
      attempts,
    ] = await Promise.all([
      storage.listMentorAgenda(ctx.user.id, { state: "delivered" }),
      storage.listMentorTurns(ctx.user.id, { limit: 400 }),
      mentorFeedbackEvents(ctx.user.id),
      storage.getUserSettings(ctx.user.id) as Promise<any>,
      storage.getRevisionsByUser(ctx.user.id),
      storage
        .getQuestionErrorsByUser(ctx.user.id, { allForAnalysis: true })
        .then((rows) => rows.items),
      storage.listMentorOpportunities(ctx.user.id, { limit: 500 }),
      storage.getAllQuestionAttempts(ctx.user.id),
    ]);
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
      attempts,
    });
    return {
      ...efficacy,
      // Cobertura honesta: o servidor só enxerga agenda entregue e turnos.
      // Notificação do worker nativo sem entrega registrada na agenda não
      // entra aqui; a tela não pode ler isto como "tudo que notificou".
      coverage: {
        agendaDelivered: agenda.filter((item) => item.kind !== "follow_up")
          .length,
        turnDelivered:
          deliveredCount -
          agenda.filter((item) => item.kind !== "follow_up").length,
        nativeWorker: "sem_registro_no_servidor" as const,
        note: "Eficácia conta recados com entrega registrada no servidor (agenda e turnos); notificações do worker sem esse registro ficam fora.",
      },
    };
  }),

  /** Feedback de recado (abertura pela notificação etc.) → aprendizado v2. */
  proactiveFeedback: protectedProcedure
    .input(
      z.object({
        type: z.enum([
          "opened",
          "ignored",
          "snoozed",
          "dismissed",
          "accepted",
          "thumbs_up",
          "thumbs_down",
        ]),
        messageId: z.number().int().positive().optional(),
        intent: z.string().max(64).optional(),
        /** Instante original (importação do ledger do worker). */
        at: z.number().int().positive().optional(),
        hour: z.number().int().min(0).max(23).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const events = await recordMentorFeedback(ctx.user.id, {
        type: input.type,
        messageId: input.messageId ?? null,
        intent: input.intent ?? null,
        at: input.at,
        hour: input.hour,
      });
      const learned = learnMentorPreferences(events);
      return { feedback: neutralMentorFeedback(learned) };
    }),
});
