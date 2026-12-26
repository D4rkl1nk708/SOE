import { normalizeCalibrationLevel } from "./calibration";
import { attemptOrder } from "./attemptEffects";
import { lastWrongAt } from "./errorNotebook";
/**
 * Plano puro de um ciclo: fatos -> candidatos do catálogo -> veredito.
 *
 * Servidor e celular chamam esta função com a mesma fixture e recebem as
 * mesmas chaves, razões, textos e ações. O storage só grava o que saiu daqui.
 */
import type {
  Discipline,
  Essay,
  Flashcard,
  MentorFactRecord,
  MentorOpportunityRecord,
  QuestionAttempt,
  QuestionError,
  Revision,
  StudentFactRecord,
  Topic,
  UserSettings,
} from "./types";
import type { MentorPolicyData } from "./mentorPolicy";
import { MENTOR_DAILY_CAP_HARD } from "./mentorPolicy";
import type { MentorStudentModel } from "./mentorModel";
import {
  buildStudentFacts,
  mergeObservedFactHistory,
  type StudentFactDraft,
} from "./mentorFacts";
import {
  buildCatalogCandidates,
  type MentorCatalogCandidate,
  type MentorCatalogQuestionBank,
} from "./mentorCatalog";
import { mentorBankMetaFromSettings } from "./mentorQuestionBank";
import { isBankMetaFresh } from "./mentorContext";
import {
  dedupeMeasureDemands,
  type MentorMeasureDemand,
} from "./mentorMeasurement";
import {
  decideMentorVerdict,
  type MentorDeliveryHistory,
  type MentorReactionHistory,
} from "./mentorVerdict";
import { localDayFrom, localDayISO } from "./localDay";
import {
  activeDeclaredAbsences,
  isDeclaredAbsenceFact,
} from "./mentorDeclaredAbsence";
import {
  chooseDeliveryForm,
  missedOpportunityRecall,
  selectSignal,
  summarizeResponseMemory,
  type MentorDeliveryForm,
  type MentorExplicitPreference,
  type MentorInterventionCandidate,
  type MentorInterventionRecord,
  type MentorPedagogicalAction,
  type MentorResponseKind,
  type MentorResponseRecord,
  type MentorTaskBoundary,
} from "./mentorIntervention";
import {
  estimateLoad,
  orderSignalsByLoad,
  type LoadEstimate,
  type LoadProxies,
} from "./mentorEvidence";
import {
  MENTOR_BOUNDARY_LABELS,
  MENTOR_DELIVERY_FORM_LABELS,
  MENTOR_INTENSITY_LABELS,
  MENTOR_LOAD_LABELS,
  MENTOR_NEED_LABELS,
  MENTOR_PEDAGOGICAL_ACTION_LABELS,
  MENTOR_READINESS_LABELS,
  mentorDecisionLabel,
} from "./mentorDecision";
import type { MentorVerdict, MentorVerdictChoice } from "./mentorVerdict";

/** Pedido do aluno já reduzido a assunto + instante (sem texto do aluno). */
export interface MentorStudentAsk {
  at: number;
  /** Nome do tópico/matéria citado no pedido, quando reconhecido. */
  subject?: string | null;
}

/** Trilha auditável de uma escolha: seleção e entrega como etapas separadas. */
export interface MentorDecisionAuditChoice {
  candidateKey: string;
  signalId: string;
  group: string;
  subject: string | null;
  /** Etapa 1 (A6/A8): por que este sinal, nesta posição da fila. */
  selection: {
    rank: number;
    score: number;
    need: string;
    needLabel: string;
    intensityBand: string;
    marginalGain: number;
    adjustments: {
      boundary: number;
      readiness: number;
      prematurity: number;
      responsePrior: number;
      explicitPreference: number;
    };
    reasons: string[];
  };
  /** Etapa 2 (A6/A8/B5): como entregar, sem reabrir a seleção. */
  delivery: {
    form: MentorDeliveryForm;
    formLabel: string;
    action: MentorPedagogicalAction;
    actionLabel: string;
    reasons: string[];
  };
  /** When (B3) + prontidão (B6): momento modula forma, nunca cala. */
  when: {
    timingScore: number;
    boundary: MentorTaskBoundary;
    boundaryLabel: string;
    readinessState: string;
    readinessLabel: string;
    withinAcceptableWindow: boolean;
    /**
     * "agora" = forma cheia; "forma_leve_agora" = momento desfavorável vira
     * fala leve imediata (nunca espera imposta); "adiado_pelo_aluno" = só
     * quando o próprio aluno pausou este tipo de recado nas configurações.
     */
    moment: "agora" | "forma_leve_agora" | "adiado_pelo_aluno";
    reasons: string[];
  };
  /** Memória de resposta (A9) que ordenou/formatou esta escolha. */
  responseMemory: {
    total: number;
    prior: number;
    preferredForm: MentorDeliveryForm | null;
    counts: Record<MentorResponseKind, number>;
  };
  /** Posição após a ordenação por carga (A7) e demanda do sinal. */
  loadRank: number;
  cognitiveDemand: "baixa" | "alta";
  /** O aluno já tinha pedido este assunto e o Mentor não antecipou (B3). */
  missedOpportunity: boolean;
}

/**
 * Decisão do ciclo nas duas etapas auditáveis (A6/A8), com carga (A7),
 * memória de resposta (A9), When/How + recall (B3), ação pedagógica e
 * ganho marginal (B5) e prontidão (B6). Nada aqui suprime: só ordena,
 * reformata e registra — o único adiamento é pausa configurada pelo aluno.
 */
export interface MentorDecisionAudit {
  at: number;
  /** Etapa 1: seleção do sinal, com o ranking inteiro registrado. */
  selectionStage: {
    stage: "selecao";
    selectedCandidateKey: string | null;
    rankingCandidateKeys: string[];
    reasons: string[];
  };
  /** Etapa 2: forma de entrega de cada escolha, na ordem final. */
  deliveryStage: {
    stage: "entrega";
    forms: Array<{
      candidateKey: string;
      form: MentorDeliveryForm;
      formLabel: string;
      action: MentorPedagogicalAction;
      actionLabel: string;
    }>;
  };
  /** Proxy de carga (A7) e o dado real que o alimentou. */
  load: LoadEstimate & {
    proxies: LoadProxies;
    overdueQueue: number;
    hour: number;
    inStudyWindow: boolean | null;
  };
  /** Recall de oportunidade perdida (B3) sobre pedidos e entregas reais. */
  missedOpportunity: {
    episodes: number;
    opportunities: number;
    anticipated: number;
    missed: number;
    recall: number | null;
    missedSubjects: string[];
  };
  choices: MentorDecisionAuditChoice[];
  /** Escolhas adiadas só por pausa que o aluno configurou (B3). */
  deferredByStudent: string[];
  /** Linhas traduzidas para o status, sem código cru (A8). */
  trail: string[];
}

export interface MentorCyclePlan {
  facts: StudentFactDraft[];
  candidates: MentorCatalogCandidate[];
  verdict: MentorVerdict;
  /** P1 "medir a seguir": descartes do ciclo, mínimos e sem texto. */
  measurements: MentorMeasureDemand[];
  /** Decisão em duas etapas sobre as escolhas do veredito (A6/A8). */
  decisionAudit: MentorDecisionAudit;
}

export function recordGroup(record: MentorOpportunityRecord): string {
  if (record.groupKey) return record.groupKey;
  if (record.topicId != null) return `topic:${record.topicId}`;
  if (record.disciplineId != null) return `discipline:${record.disciplineId}`;
  return "student";
}

export function deliveryHistory(
  records: MentorOpportunityRecord[],
): MentorDeliveryHistory[] {
  return (records ?? [])
    .filter(
      (record) =>
        record.messageId != null &&
        record.offeredAt != null &&
        record.attribute != null &&
        (record.materialityValue != null || record.signalCount != null),
    )
    .map((record) => ({
      group: recordGroup(record),
      attribute: String(record.attribute),
      value: Number(record.materialityValue ?? 0),
      at: String(record.offeredAt),
      reason: record.reasonCode ?? undefined,
      count: record.signalCount ?? null,
    }));
}

export function reactionHistory(
  records: MentorOpportunityRecord[],
): MentorReactionHistory[] {
  return (records ?? [])
    .filter(
      (record) =>
        record.reactionAt != null &&
        (record.state === "accepted" ||
          record.state === "dismissed" ||
          record.state === "snoozed"),
    )
    .map((record) => ({
      group: recordGroup(record),
      kind: record.state as "accepted" | "dismissed" | "snoozed",
      at: String(record.reactionAt),
    }));
}

// ---------------------------------------------------------------------------
// Decisão em duas etapas sobre as escolhas do veredito (A6/A7/A8/A9/B3/B5/B6)
// ---------------------------------------------------------------------------
//
// O veredito decide QUAIS grupos têm fato e ação (um por grupo). Aqui, sobre
// essas escolhas reais, roda a decisão auditável: etapa 1 seleciona/ordena
// (selectSignal: necessidade, ganho marginal B5, fronteira, prontidão B6,
// prematuridade, memória de resposta A9, preferência explícita), a carga
// (A7) reordena leve/denso, e a etapa 2 escolhe forma + ação pedagógica
// (chooseDeliveryForm) modulando o texto entregue. When desfavorável (B3)
// vira forma leve AGORA; adiar só existe para pausa que o aluno configurou.

const DECISION_DAY_MS = 86_400_000;

function decisionClamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function normalizeSubject(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

function candidateSubject(candidate: MentorCatalogCandidate): string | null {
  const subject =
    candidate.displayTopicName?.trim() ||
    candidate.topicName?.trim() ||
    candidate.disciplineName?.trim() ||
    null;
  return subject || null;
}

/**
 * Vocabulário de intent dos recados v2 → tipo do catálogo. Feedback, rótulo
 * de timing e controle do aluno nascem com intent v2; o candidato do ciclo
 * tem signalId próprio e um tipo (kind). O mapeamento é por família do
 * intent, para o histórico real casar com o sinal certo sem inventar dado.
 */
function intentKind(intent: string): string {
  if (intent.startsWith("revisao") || intent === "sequencia_risco")
    return "revisao_vencendo";
  if (intent.startsWith("erro")) return "erro_recorrente";
  return "janela_ociosa";
}

/** signalIds das escolhas que um intent/kind/signalId histórico alcança. */
function signalIdsForHistoryKey(
  key: string | null | undefined,
  choices: MentorVerdictChoice[],
): string[] {
  if (!key) return [];
  const exact = choices
    .filter((choice) => choice.candidate.signalId === key)
    .map((choice) => choice.candidate.signalId);
  if (exact.length > 0) return [...new Set(exact)];
  const kind = intentKind(key);
  return [
    ...new Set(
      choices
        .filter(
          (choice) =>
            catalogActionKind(choice.candidate) === key ||
            catalogActionKind(choice.candidate) === kind,
        )
        .map((choice) => choice.candidate.signalId),
    ),
  ];
}

/**
 * Proxies de carga (A7) do dado real do ciclo: tentativas recentes
 * (matérias, trocas, erros seguidos, tempo na questão), fila vencida
 * entrando nas matérias recentes e sessão de hoje como tempo de esforço
 * quando ainda não há tentativa cronometrada.
 */
function decisionLoadProxies(input: {
  attempts: QuestionAttempt[];
  revisions: Revision[];
  topics: Topic[];
  settings: UserSettings;
  now: number;
}): { proxies: LoadProxies; overdueQueue: number } {
  const recent = validPractice(input.attempts, input.now)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 20);
  const subjectOf = (attempt: QuestionAttempt) =>
    attempt.disciplineId ?? attempt.topicId ?? null;
  const subjects = new Set<number>();
  for (const attempt of recent) {
    const subject = subjectOf(attempt);
    if (subject != null) subjects.add(subject);
  }
  const today = localDayISO(new Date(input.now));
  const topicDiscipline = new Map(
    input.topics.map((topic) => [topic.id, topic.disciplineId]),
  );
  let overdueQueue = 0;
  for (const revision of input.revisions) {
    if (revision.completed || revision.ignored) continue;
    if ((localDayFrom(String(revision.scheduledDate)) ?? "") > today) continue;
    overdueQueue += 1;
    const disciplineId = topicDiscipline.get(revision.topicId);
    if (disciplineId != null) subjects.add(disciplineId);
  }
  let switches = 0;
  for (let index = 1; index < recent.length; index += 1) {
    const before = subjectOf(recent[index]);
    const after = subjectOf(recent[index - 1]);
    if (before != null && after != null && before !== after) switches += 1;
  }
  let consecutiveErrors = 0;
  for (const attempt of recent) {
    if (attempt.answered && !attempt.correct) consecutiveErrors += 1;
    else break;
  }
  const lastSeconds = recent.find(
    (attempt) => Number(attempt.seconds ?? 0) > 0,
  )?.seconds;
  const todaySessionMinutes = (input.settings.studySessionLog ?? [])
    .filter((session) => localDayFrom(String(session.date)) === today)
    .reduce((sum, session) => sum + Math.max(0, session.durationMin ?? 0), 0);
  return {
    overdueQueue,
    proxies: {
      recentSubjects: subjects.size,
      subjectSwitches: switches,
      consecutiveErrors,
      // Sem questão cronometrada, o esforço da sessão de hoje é o proxy
      // declarado (minutos de sessão viram segundos de esforço, teto do
      // próprio estimateLoad).
      secondsOnQuestion:
        lastSeconds != null
          ? Number(lastSeconds)
          : Math.min(600, todaySessionMinutes * 10),
    },
  };
}

/**
 * Fronteira de tarefa (A3/B3) do fluxo real: tentativa/sessão em curso é
 * meio, pausa curta depois de estudar é fronteira, sessão encerrada é fim,
 * sem estudo hoje é fora de sessão. Só vale para o assunto em curso; os
 * demais sinais ficam neutros (fora_de_sessao), nunca penalizados.
 */
function decisionBoundary(input: {
  attempts: QuestionAttempt[];
  settings: UserSettings;
  now: number;
}): { boundary: MentorTaskBoundary; subjectKeys: Set<string> } {
  const subjectKeys = new Set<string>();
  const sessions = [...(input.settings.studySessionLog ?? [])].sort((a, b) =>
    String(b.startedAt ?? b.date).localeCompare(String(a.startedAt ?? a.date)),
  );
  const lastSession = sessions[0];
  if (lastSession?.topicName)
    subjectKeys.add(normalizeSubject(lastSession.topicName));
  const lastAttempt = [...input.attempts]
    .filter((attempt) => Number.isFinite(Date.parse(attempt.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  if (lastAttempt) {
    const ageMinutes = (input.now - Date.parse(lastAttempt.createdAt)) / 60_000;
    if (ageMinutes <= 5) return { boundary: "meio", subjectKeys };
    if (ageMinutes <= 45) return { boundary: "fronteira", subjectKeys };
  }
  if (lastSession?.startedAt && !lastSession.endedAt) {
    const ageMinutes = (input.now - Date.parse(lastSession.startedAt)) / 60_000;
    if (Number.isFinite(ageMinutes) && ageMinutes >= 0 && ageMinutes <= 180) {
      return { boundary: ageMinutes <= 10 ? "inicio" : "meio", subjectKeys };
    }
  }
  if (lastSession?.endedAt) {
    const ageMinutes = (input.now - Date.parse(lastSession.endedAt)) / 60_000;
    if (Number.isFinite(ageMinutes) && ageMinutes >= 0 && ageMinutes <= 45) {
      return { boundary: "fim", subjectKeys };
    }
  }
  const today = localDayISO(new Date(input.now));
  const studiedToday = sessions.some(
    (session) => localDayFrom(String(session.date)) === today,
  );
  return {
    boundary: studiedToday ? "fronteira" : "fora_de_sessao",
    subjectKeys,
  };
}

const RESPONSE_BY_STATE: Record<string, MentorResponseKind> = {
  accepted: "aceitou",
  dismissed: "resistiu",
  ignored: "ignorou",
  snoozed: "negociou",
};

const RESPONSE_BY_FEEDBACK: Record<string, MentorResponseKind> = {
  opened: "aceitou",
  thumbs_up: "aceitou",
  thumbs_down: "resistiu",
  dismissed: "resistiu",
  ignored: "ignorou",
  snoozed: "negociou",
};

/**
 * Memória de resposta (A9) do histórico real: reação gravada nas
 * oportunidades + feedback de recado das configurações, sem contar o
 * mesmo evento duas vezes (feedback com messageId já reagido sai).
 */
function decisionResponseMemory(input: {
  history: MentorOpportunityRecord[];
  settings: UserSettings;
  choices: MentorVerdictChoice[];
}): MentorResponseRecord[] {
  const records: MentorResponseRecord[] = [];
  const reactedMessageIds = new Set<number>();
  for (const row of input.history) {
    const response = RESPONSE_BY_STATE[row.state];
    if (!response) continue;
    if (row.messageId != null) reactedMessageIds.add(Number(row.messageId));
    const at = Date.parse(row.reactionAt ?? row.createdAt);
    const form: MentorDeliveryForm | null =
      row.format === "conversa"
        ? "pergunta_curta"
        : row.format === "relatorio"
          ? "status"
          : null;
    for (const signalType of signalIdsForHistoryKey(
      row.signalId ?? row.kind,
      input.choices,
    )) {
      records.push({
        signalType,
        response,
        form,
        at: Number.isFinite(at) ? at : 0,
      });
    }
  }
  for (const event of input.settings.mentorProactiveFeedback ?? []) {
    const response = RESPONSE_BY_FEEDBACK[event.type];
    if (!response) continue;
    if (
      event.messageId != null &&
      reactedMessageIds.has(Number(event.messageId))
    ) {
      continue;
    }
    const at = Date.parse(event.at);
    for (const signalType of signalIdsForHistoryKey(
      event.intent,
      input.choices,
    )) {
      records.push({
        signalType,
        response,
        form: null,
        at: Number.isFinite(at) ? at : 0,
      });
    }
  }
  return records;
}

/** Rótulos de timing (B1) remapeados do intent v2 para o sinal do ciclo. */
function decisionTimingHistory(input: {
  timingHistory?: MentorInterventionRecord[];
  choices: MentorVerdictChoice[];
}): MentorInterventionRecord[] {
  const records: MentorInterventionRecord[] = [];
  for (const record of input.timingHistory ?? []) {
    for (const signalType of signalIdsForHistoryKey(
      record.signalType,
      input.choices,
    )) {
      records.push({ ...record, signalType });
    }
  }
  return records;
}

/**
 * Preferência explícita do aluno (A9/B3): "menos disso" reordena e
 * reformata; pausa exata do tipo é o único adiamento — e é do aluno.
 */
function decisionPreferences(input: {
  settings: UserSettings;
  choices: MentorVerdictChoice[];
  now: number;
}): {
  preferences: MentorExplicitPreference[];
  pausedCandidateKeys: Set<string>;
} {
  const preferences: MentorExplicitPreference[] = [];
  const pausedCandidateKeys = new Set<string>();
  const controls = input.settings.mentorIntentControls ?? {};
  for (const [key, control] of Object.entries(controls)) {
    if (!control || control.mode === "normal") continue;
    const lessActive =
      control.mode === "menos" &&
      (control.lessUntil == null || control.lessUntil > input.now);
    if (control.mode === "pausado") {
      // Pausa só adia quando o controle nomeia exatamente este sinal ou o
      // tipo dele; pausa de família vizinha vira preferência negativa.
      for (const choice of input.choices) {
        if (
          key === choice.candidate.signalId ||
          key === catalogActionKind(choice.candidate)
        ) {
          pausedCandidateKeys.add(choice.candidate.key);
        }
      }
    }
    if (lessActive || control.mode === "pausado") {
      for (const signalType of signalIdsForHistoryKey(key, input.choices)) {
        preferences.push({
          signalType,
          weight: control.mode === "pausado" ? -1 : -0.7,
          preferredForm: "pergunta_curta",
        });
      }
    }
  }
  return { preferences, pausedCandidateKeys };
}

/** Candidato de intervenção montado só de dado real do ciclo (B5/B6). */
function decisionCandidate(input: {
  choice: MentorVerdictChoice;
  model: MentorStudentModel;
  errors: QuestionError[];
  attempts: QuestionAttempt[];
  history: MentorOpportunityRecord[];
  boundary: MentorTaskBoundary;
  boundarySubjects: Set<string>;
  now: number;
}): MentorInterventionCandidate {
  const candidate = input.choice.candidate;
  const topicState = input.model.topics.find(
    (topic) => topic.topicId === candidate.topicId,
  );
  const subject = candidateSubject(candidate);
  const inCurrentSubject =
    input.boundarySubjects.size === 0 ||
    (subject != null &&
      input.boundarySubjects.has(normalizeSubject(subject))) ||
    (candidate.disciplineName != null &&
      input.boundarySubjects.has(normalizeSubject(candidate.disciplineName)));
  const belongsToCandidate = (row: {
    topicId?: number | null;
    disciplineId?: number | null;
  }) => candidate.topicId != null
    ? row.topicId === candidate.topicId
    : candidate.disciplineId != null && row.disciplineId === candidate.disciplineId;
  const topicErrors = input.errors.filter(belongsToCandidate);
  const recentTopicAttempts = input.attempts.filter(belongsToCandidate);
  // Domínio sem questões observadas é desconhecido, não zero. A referência
  // neutra abaixo é uma hipótese de ordenação, não uma métrica do aluno.
  const hasMastery = Boolean(topicState && topicState.questionsResolved > 0);
  const mastery = hasMastery && topicState
    ? decisionClamp01(topicState.accuracy / 100)
    : 0.5;
  const citedFacts = candidate.facts.filter((fact) =>
    candidate.factKeys.includes(fact.key) && fact.value != null,
  );
  // A confiança vem da amostra das fontes citadas, não de persistência
  // isolada. Uma fonte fraca continua visível e só modula a prioridade.
  const evidenceConfidence = citedFacts.length
    ? citedFacts.reduce((sum, fact) => sum + decisionClamp01(fact.confidence), 0) / citedFacts.length
    : 0;
  const materialityRatio = decisionClamp01(
    candidate.materialityValue / Math.max(1, candidate.materialityThreshold),
  );
  const firstObserved = [...candidate.observedDays].sort()[0];
  const daysSinceSignal = firstObserved
    ? Math.max(
        0,
        Math.round(
          (input.now - Date.parse(`${firstObserved}T12:00:00`)) /
            DECISION_DAY_MS,
        ),
      )
    : 0;
  const misconceptionDetected =
    topicErrors.filter(
      (error) => error.cause === "conceito" || error.cause === "literalidade",
    ).length >= 2 ||
    recentTopicAttempts
      .slice(0, 5)
      .some(
        (a) =>
          !a.correct &&
          a.confidencePhase === "before_result" &&
          normalizeCalibrationLevel(a.confidence) === "certeza",
      );
  const correctButUnsure = recentTopicAttempts
    .slice(0, 5)
    .some(
      (attempt) =>
        attempt.correct &&
        attempt.confidencePhase === "before_result" &&
        (attempt.confidence === "chute" || attempt.confidence === "acho"),
    );
  const comparisons = input.history
    .filter(
      (row) =>
        row.signalId === candidate.signalId &&
        row.topicId === candidate.topicId &&
        row.prepared.type === candidate.prepared.type &&
        row.progress?.completedAt &&
        row.progress.evaluatedAt,
    )
    .map((row) => row.progress?.comparison?.fresh)
    .filter((pair) => pair && pair.before.total >= 5 && pair.after.total >= 5);
  // Repetição imediata ou amostra única não demonstram transferência.
  const observedAdjustment =
    comparisons.length >= 2
      ? (comparisons.reduce(
          (sum, pair) =>
            sum +
            (pair!.after.correct / pair!.after.total -
              pair!.before.correct / pair!.before.total),
          0,
        ) /
          comparisons.length) *
        0.1
      : 0;
  const weight = topicState?.examWeight ?? 0;
  const examPriority =
    decisionClamp01(weight > 1 ? weight / 100 : weight) *
    (input.model.daysToExam != null &&
    input.model.daysToExam >= 0 &&
    input.model.daysToExam <= 30
      ? 0.2
      : 0.1);
  return {
    id: candidate.key,
    signalType: candidate.signalId,
    needSignals: {
      blocksNextStep: candidate.reason === "compromisso",
      stuckAttempts: recentTopicAttempts
        .slice(0, 5)
        .filter((attempt) => attempt.answered && !attempt.correct).length,
      errorStreak: consecutiveWrong(recentTopicAttempts),
      daysOverdue: topicState?.maxOverdueDays ?? daysSinceSignal,
      lossRisk: decisionClamp01(candidate.urgency * 0.6 + (1 - mastery) * 0.4),
      daysToDeadline: input.model.daysToExam ?? null,
      opportunityGain: decisionClamp01(
        candidate.urgency * 0.5 + materialityRatio * 0.5,
      ),
      mastery,
    },
    readiness: {
      evidenceStrength: decisionClamp01(
        0.5 * evidenceConfidence +
          0.3 * materialityRatio +
          0.2 * Math.min(1, candidate.observedDays.length / 3),
      ),
      daysSinceSignal,
      daysToDeadline: input.model.daysToExam ?? null,
    },
    boundary: inCurrentSubject ? input.boundary : "fora_de_sessao",
    gain: {
      expectedGain: decisionClamp01(
        (candidate.urgency * 0.6 + materialityRatio * 0.4) *
          (0.5 + 0.5 * evidenceConfidence) +
          examPriority +
          Math.max(-0.1, Math.min(0.1, observedAdjustment)),
      ),
      // Heurística de ordenação, não previsão causal de aprendizagem.
      baselineGain: decisionClamp01(mastery * 0.5),
      attentionMinutes: Math.max(1, candidate.prepared.minutes ?? 15),
    },
    actionInput: {
      misconceptionDetected,
      correctButUnsure,
      offTrack: (input.model.daysWithoutStudy ?? 0) >= 3,
    },
  };
}

/**
 * Consequência da forma/ação no texto entregue (B5): frase final ancorada
 * no assunto do próprio sinal, sem número novo e sem pergunta — o formato
 * relatório do guardião continua válido nos dois motores. A composição é
 * por forma × ação, nunca por frase exata do aluno.
 */
function decisionTextSuffix(input: {
  form: MentorDeliveryForm;
  action: MentorPedagogicalAction;
  subject: string | null;
  candidate: MentorCatalogCandidate;
}): string {
  const allowedNumbers = new Set(candidateNumbers(input.candidate));
  const rawSubject = input.subject?.trim() || "esse ponto";
  const subjectHasUnknownDigit = (rawSubject.match(/\d+/g) ?? []).some(
    (digit) => !allowedNumbers.has(Number(digit)),
  );
  const subject = subjectHasUnknownDigit ? "esse ponto" : rawSubject;
  if (input.action === "pedir_justificativa") {
    return `Me conta, com suas palavras, por que ${subject} funciona do jeito que funciona.`;
  }
  if (input.action === "reparar_conceito") {
    return input.form === "pergunta_curta"
      ? `Me diz onde ${subject} mais te trava quando a questão aperta.`
      : `O ponto a corrigir em ${subject} é o conceito por trás do erro, antes de voltar às questões.`;
  }
  if (input.form === "pergunta_curta") {
    return `Me diz onde ${subject} mais te trava hoje.`;
  }
  if (input.form === "lote_viavel") {
    return `Esse lote já está recortado: feche ${subject} antes de abrir outra frente.`;
  }
  if (input.form === "chamada") {
    return `Isso vem antes do resto: ${subject} é o próximo bloco.`;
  }
  if (input.form === "explicacao") {
    return `Comece pelo conceito central de ${subject} antes de voltar às questões.`;
  }
  switch (input.action) {
    case "propor_revisao":
      return `A revisão de ${subject} entra antes de conteúdo novo.`;
    case "refocalizar":
      return `Volte para ${subject} antes de abrir outra frente.`;
    case "avancar":
      return `Depois disso, avance em ${subject} sem abrir outra frente.`;
    default:
      return `O próximo bloco é ${subject}.`;
  }
}

/**
 * Episódios de oportunidade (B3): pedido do aluno sobre um assunto é
 * antecipado quando já houve entrega sobre ele antes do pedido; entrega
 * sem pedido posterior também é antecipação. Assunto casa por nome
 * normalizado do tópico/matéria, sem guardar texto do aluno.
 */
function decisionMissedOpportunity(input: {
  studentAsks?: MentorStudentAsk[];
  history: MentorOpportunityRecord[];
  choices: MentorVerdictChoice[];
  now: number;
}): MentorDecisionAudit["missedOpportunity"] & {
  missedChoiceKeys: Set<string>;
} {
  const deliveries = input.history
    .filter((row) => row.offeredAt != null)
    .map((row) => ({
      at: Date.parse(row.offeredAt as string),
      subjects: [row.topicName, row.disciplineName]
        .map((name) => normalizeSubject(name))
        .filter(Boolean),
    }))
    .filter((row) => Number.isFinite(row.at));
  const asks = (input.studentAsks ?? [])
    .filter((ask) => ask.subject?.trim() && Number.isFinite(ask.at))
    .map((ask) => ({
      at: ask.at,
      subject: String(ask.subject).trim(),
      normalized: normalizeSubject(ask.subject),
    }));
  const episodes: Array<{ studentAsked: boolean; mentorAnticipated: boolean }> =
    [];
  const missedSubjects: string[] = [];
  for (const ask of asks) {
    const anticipated = deliveries.some(
      (delivery) =>
        delivery.at <= ask.at && delivery.subjects.includes(ask.normalized),
    );
    episodes.push({ studentAsked: true, mentorAnticipated: anticipated });
    if (!anticipated && !missedSubjects.includes(ask.subject)) {
      missedSubjects.push(ask.subject);
    }
  }
  const windowStart = input.now - 14 * DECISION_DAY_MS;
  for (const delivery of deliveries) {
    if (delivery.at < windowStart) continue;
    const askedAfter = asks.some(
      (ask) =>
        ask.at >= delivery.at && delivery.subjects.includes(ask.normalized),
    );
    if (!askedAfter) {
      episodes.push({ studentAsked: false, mentorAnticipated: true });
    }
  }
  const recall = missedOpportunityRecall(episodes);
  const missedNormalized = new Set(missedSubjects.map(normalizeSubject));
  const missedChoiceKeys = new Set(
    input.choices
      .filter((choice) => {
        const names = [
          choice.candidate.displayTopicName,
          choice.candidate.topicName,
          choice.candidate.disciplineName,
        ].map((name) => normalizeSubject(name));
        return names.some((name) => name && missedNormalized.has(name));
      })
      .map((choice) => choice.candidate.key),
  );
  return { ...recall, missedSubjects, missedChoiceKeys };
}

/**
 * Aplica as duas etapas sobre as escolhas do veredito e devolve o veredito
 * reordenado/remodulado com a trilha. Nenhuma escolha some por carga,
 * prontidão, fronteira, histórico ou preferência negativa — só pausa
 * exata configurada pelo aluno adia, registrada na trilha.
 */
function applyMentorDecisionStages(input: {
  verdict: MentorVerdict;
  topics: Topic[];
  revisions: Revision[];
  errors: QuestionError[];
  attempts: QuestionAttempt[];
  settings: UserSettings;
  model: MentorStudentModel;
  history: MentorOpportunityRecord[];
  timingHistory?: MentorInterventionRecord[];
  studentAsks?: MentorStudentAsk[];
  now: number;
}): { verdict: MentorVerdict; audit: MentorDecisionAudit } {
  const choices = input.verdict.choices;
  const { proxies, overdueQueue } = decisionLoadProxies(input);
  const load = estimateLoad(proxies);
  const hour = new Date(input.now).getHours();
  const studyWindow = input.model.studyWindow;
  const inStudyWindow = studyWindow
    ? hour >= studyWindow.fromHour && hour < studyWindow.toHour
    : null;
  const deliveryWindows = input.settings.mentorDeliveryWindows ?? [];
  const outsideDeliveryWindows =
    deliveryWindows.length > 0 &&
    !deliveryWindows.some((window) => window.hour === hour);
  const missed = decisionMissedOpportunity({
    studentAsks: input.studentAsks,
    history: input.history,
    choices,
    now: input.now,
  });
  const baseAudit = {
    at: input.now,
    load: { ...load, proxies, overdueQueue, hour, inStudyWindow },
    missedOpportunity: {
      episodes: missed.episodes,
      opportunities: missed.opportunities,
      anticipated: missed.anticipated,
      missed: missed.missed,
      recall: missed.recall,
      missedSubjects: missed.missedSubjects,
    },
  };
  if (choices.length === 0) {
    return {
      verdict: input.verdict,
      audit: {
        ...baseAudit,
        selectionStage: {
          stage: "selecao",
          selectedCandidateKey: null,
          rankingCandidateKeys: [],
          reasons: ["nenhum candidato com fato e ação neste ciclo"],
        },
        deliveryStage: { stage: "entrega", forms: [] },
        choices: [],
        deferredByStudent: [],
        trail: [
          `Seleção: nenhum sinal com fato e ação; carga ${mentorDecisionLabel(MENTOR_LOAD_LABELS, load.level)} registrada sem calar ninguém.`,
        ],
      },
    };
  }

  const boundaryInfo = decisionBoundary(input);
  const responseMemory = decisionResponseMemory({
    history: input.history,
    settings: input.settings,
    choices,
  });
  const timingHistory = decisionTimingHistory({
    timingHistory: input.timingHistory,
    choices,
  });
  const { preferences, pausedCandidateKeys } = decisionPreferences({
    settings: input.settings,
    choices,
    now: input.now,
  });
  const context = {
    timingHistory,
    responseMemory,
    explicitPreferences: preferences,
  };
  const eligibleAttempts = validPractice(input.attempts, input.now)
    .sort((a, b) => attemptOrder(b, a));
  const cutoff = new Date(input.now - 30 * DECISION_DAY_MS).toISOString();
  const activeErrors = input.errors.filter(error => {
    const at = lastWrongAt(error);
    return error.reviewState !== "superado" && (!at || at >= cutoff);
  });
  const interventionCandidates = choices.map((choice) =>
    decisionCandidate({
      choice,
      model: input.model,
      errors: activeErrors,
      attempts: eligibleAttempts,
      history: input.history,
      boundary: boundaryInfo.boundary,
      boundarySubjects: boundaryInfo.subjectKeys,
      now: input.now,
    }),
  );
  // Etapa 1 (A6/A8): seleção/ordenação, sem decidir forma.
  const selection = selectSignal(interventionCandidates, context);
  const choiceByKey = new Map(
    choices.map((choice) => [choice.candidate.key, choice]),
  );
  // Carga (A7): com carga alta, sinal leve vem antes do denso; todos ficam.
  const demandByKey = new Map<string, "baixa" | "alta">(
    choices.map((choice) => [
      choice.candidate.key,
      (choice.candidate.prepared.minutes ?? 15) >= 25 ||
      choice.candidate.action === "questoes"
        ? "alta"
        : "baixa",
    ]),
  );
  const byLoad = orderSignalsByLoad(
    selection.ranking.map((ranked) => ({
      id: ranked.candidate.id,
      label: ranked.candidate.signalType,
      cognitiveDemand: demandByKey.get(ranked.candidate.id) ?? "baixa",
      strength: Math.min(1, ranked.score),
    })),
    load,
  );
  const loadRankByKey = new Map(
    byLoad.map((entry) => [entry.signal.id, entry.rank]),
  );
  // Oportunidade perdida que volta como sinal vivo lidera a fila (B3):
  // o aluno já pediu esse assunto uma vez sem o Mentor antecipar.
  const orderedKeys = byLoad
    .map((entry) => entry.signal.id)
    .sort(
      (a, b) =>
        Number(missed.missedChoiceKeys.has(b)) -
        Number(missed.missedChoiceKeys.has(a)),
    );

  const auditChoices: MentorDecisionAuditChoice[] = [];
  const finalChoices: MentorVerdictChoice[] = [];
  const deferredByStudent: string[] = [];
  for (const candidateKey of orderedKeys) {
    const choice = choiceByKey.get(candidateKey)!;
    const ranked = selection.ranking.find(
      (row) => row.candidate.id === candidateKey,
    )!;
    // Etapa 2 (A6/A8/B5): forma + ação pedagógica do sinal já selecionado.
    const delivery = chooseDeliveryForm(ranked, context);
    const memory = summarizeResponseMemory(
      responseMemory,
      choice.candidate.signalId,
    );
    const subject = candidateSubject(choice.candidate);
    const pausedByStudent = pausedCandidateKeys.has(candidateKey);
    const whenReasons = [...ranked.when.reasons];
    let form = delivery.how.form;
    let moment: MentorDecisionAuditChoice["when"]["moment"] = "agora";
    if (pausedByStudent) {
      moment = "adiado_pelo_aluno";
      whenReasons.push(
        "pausa deste tipo de recado configurada pelo aluno: adiado por escolha dele",
      );
    } else {
      // When/How (B3) + prontidão (B6): momento desfavorável não espera —
      // a fala sai agora em forma leve. Pronto em fronteira pode subir.
      const lightNow =
        ranked.when.boundary === "meio" ||
        ranked.when.readiness.state === "nao_pronto" ||
        load.level === "alta" ||
        outsideDeliveryWindows ||
        ranked.when.timingScore < 0.45;
      if (lightNow && form !== "pergunta_curta" && form !== "status") {
        form = "pergunta_curta";
        moment = "forma_leve_agora";
        whenReasons.push(
          "momento desfavorável vira forma leve agora, sem espera imposta",
        );
      } else if (lightNow) {
        moment = "forma_leve_agora";
        whenReasons.push("forma já leve mantida agora, sem espera imposta");
      }
      if (ranked.when.readiness.state === "passou_da_janela") {
        form = "status";
        whenReasons.push(
          "janela ideal passou: fala de recuperação em status, sem sumir",
        );
      } else if (
        ranked.when.readiness.state === "pronto" &&
        (ranked.when.boundary === "fronteira" ||
          ranked.when.boundary === "fim") &&
        ranked.need.intensityBand === "forte" &&
        memory.prior >= 0 &&
        (form === "status" || form === "lote_viavel")
      ) {
        form = "chamada";
        whenReasons.push(
          "pronto, em fronteira e intensidade forte: chamada direta",
        );
      }
      if (outsideDeliveryWindows) {
        whenReasons.push(
          "fora das janelas registradas pelo aluno: janela é preferência, não portão",
        );
      }
    }
    const isMissed = missed.missedChoiceKeys.has(candidateKey);
    auditChoices.push({
      candidateKey,
      signalId: choice.candidate.signalId,
      group: choice.group,
      subject,
      selection: {
        rank: selection.ranking.indexOf(ranked),
        score: ranked.score,
        need: ranked.need.need,
        needLabel: mentorDecisionLabel(MENTOR_NEED_LABELS, ranked.need.need),
        intensityBand: ranked.need.intensityBand,
        marginalGain: ranked.marginalGain,
        adjustments: ranked.adjustments,
        reasons: ranked.reasons,
      },
      delivery: {
        form,
        formLabel: mentorDecisionLabel(MENTOR_DELIVERY_FORM_LABELS, form),
        action: delivery.how.action,
        actionLabel: mentorDecisionLabel(
          MENTOR_PEDAGOGICAL_ACTION_LABELS,
          delivery.how.action,
        ),
        reasons: delivery.reasons,
      },
      when: {
        timingScore: ranked.when.timingScore,
        boundary: ranked.when.boundary,
        boundaryLabel: mentorDecisionLabel(
          MENTOR_BOUNDARY_LABELS,
          ranked.when.boundary,
        ),
        readinessState: ranked.when.readiness.state,
        readinessLabel: mentorDecisionLabel(
          MENTOR_READINESS_LABELS,
          ranked.when.readiness.state,
        ),
        withinAcceptableWindow: ranked.when.readiness.withinAcceptableWindow,
        moment,
        reasons: whenReasons,
      },
      responseMemory: {
        total: memory.total,
        prior: memory.prior,
        preferredForm: memory.preferredForm,
        counts: memory.counts,
      },
      loadRank: loadRankByKey.get(candidateKey) ?? 0,
      cognitiveDemand: demandByKey.get(candidateKey) ?? "baixa",
      missedOpportunity: isMissed,
    });
    if (pausedByStudent) {
      deferredByStudent.push(candidateKey);
      continue;
    }
    const suffix = decisionTextSuffix({
      form,
      action: delivery.how.action,
      subject,
      candidate: choice.candidate,
    });
    const missedPrefix = isMissed
      ? `Você já tinha pedido ajuda com ${subject ?? "esse ponto"} e eu não antecipei esse ponto. `
      : "";
    const text = `${missedPrefix}${choice.text.trim()} ${suffix}`.trim();
    finalChoices.push({ ...choice, text });
  }

  const trail = [
    `Seleção: ${selection.ranking.length} sinal(is) ordenado(s) por necessidade, ganho marginal, prontidão e memória de resposta; carga ${mentorDecisionLabel(MENTOR_LOAD_LABELS, load.level)} (fila vencida ${overdueQueue}, erros seguidos ${proxies.consecutiveErrors}) só reordenou.`,
    ...auditChoices.map(
      (row) =>
        `Entrega: ${row.subject ?? row.signalId} — ${row.selection.needLabel}, ${mentorDecisionLabel(MENTOR_INTENSITY_LABELS, row.selection.intensityBand)}; forma ${row.delivery.formLabel} para ${row.delivery.actionLabel}; ${row.when.boundaryLabel}, ${row.when.readinessLabel}${
          row.when.moment === "forma_leve_agora"
            ? "; forma leve agora, sem espera"
            : row.when.moment === "adiado_pelo_aluno"
              ? "; adiado pela pausa que você configurou"
              : ""
        }${row.missedOpportunity ? "; oportunidade perdida recuperada" : ""}.`,
    ),
  ];
  if (missed.opportunities > 0) {
    trail.push(
      `Oportunidades: ${missed.anticipated} antecipada(s), ${missed.missed} perdida(s)${missed.missedSubjects.length ? ` (${missed.missedSubjects.join(", ")})` : ""}.`,
    );
  }

  return {
    verdict: {
      ...input.verdict,
      action: finalChoices.length > 0 ? "speak" : "silence",
      chosen: finalChoices[0],
      choices: finalChoices,
    },
    audit: {
      ...baseAudit,
      selectionStage: {
        stage: "selecao",
        selectedCandidateKey: selection.selectedId,
        rankingCandidateKeys: selection.ranking.map((row) => row.candidate.id),
        reasons: selection.reasons,
      },
      deliveryStage: {
        stage: "entrega",
        forms: auditChoices.map((row) => ({
          candidateKey: row.candidateKey,
          form: row.delivery.form,
          formLabel: row.delivery.formLabel,
          action: row.delivery.action,
          actionLabel: row.delivery.actionLabel,
        })),
      },
      choices: auditChoices,
      deferredByStudent,
      trail,
    },
  };
}

export function planMentorCycle(input: {
  topics: Topic[];
  disciplines: Discipline[];
  revisions: Revision[];
  errors: QuestionError[];
  settings: UserSettings;
  declaredFacts: MentorFactRecord[];
  attempts?: QuestionAttempt[];
  flashcards?: Flashcard[];
  essays?: Essay[];
  model: MentorStudentModel;
  history: MentorOpportunityRecord[];
  /** Linhas já gravadas: a história é a memória da persistência. */
  previousFacts?: StudentFactRecord[];
  now: number;
  deliveriesToday: number;
  cycleDelivered?: number;
  /** Rótulos de timing do aluno (B1), quando o chamador os tem no aparelho. */
  timingHistory?: MentorInterventionRecord[];
  /** Pedidos recentes do aluno por assunto (B3), sem texto do aluno. */
  studentAsks?: MentorStudentAsk[];
  /**
   * Resumo da base de questões injetado pelo chamador. Sem injeção, cai
   * para o último resumo persistido em `settings.questionBankMeta` pelo
   * chat — é assim que servidor e celular, que montam o ciclo a partir do
   * storage, enxergam a base no caminho real. Meta persistido velho
   * (>24h) ou sem readAt não confirma a base (ausência/não confirmado).
   * Sem base, catálogo idêntico ao anterior (sinal sem material morre
   * como sempre).
   */
  questionBank?: MentorCatalogQuestionBank;
}): MentorCyclePlan {
  const declaredAbsences = activeDeclaredAbsences(
    input.declaredFacts,
    input.now,
  );
  // O fato declarado só suprime: nunca entra na tabela de fatos observados.
  const observedDeclaredFacts = input.declaredFacts.filter(
    (fact) => !isDeclaredAbsenceFact(fact),
  );
  const builtFacts = buildStudentFacts({
    topics: input.topics,
    disciplines: input.disciplines,
    revisions: input.revisions,
    errors: input.errors,
    settings: input.settings,
    declaredFacts: observedDeclaredFacts,
    attempts: input.attempts ?? input.settings.questionAttempts ?? [],
    flashcards: input.flashcards ?? [],
    essays: input.essays ?? [],
    model: input.model,
    now: input.now,
  });
  const facts = mergeObservedFactHistory(
    builtFacts,
    input.previousFacts ?? [],
    input.now,
  );
  const measurements: MentorMeasureDemand[] = [];
  // Freshness do meta da base (24h, função única `isBankMetaFresh`): o
  // ciclo proativo do servidor lê o resumo persistido em settings — velho
  // ou sem readAt, ele NÃO afirma base instalada; o catálogo declara
  // ausência/não confirmado, igual ao chat e ao ciclo local. Injetado
  // com readAt velho idem; injetado sem readAt é leitura recém-chegada
  // do chamador e vale como sempre.
  const injectedBankMeta =
    input.questionBank && typeof input.questionBank === "object"
      ? "meta" in input.questionBank
        ? input.questionBank.meta
        : input.questionBank
      : null;
  const injectedBankReadAt = (
    injectedBankMeta as { readAt?: unknown } | null
  )?.readAt;
  const questionBank: MentorCatalogQuestionBank =
    input.questionBank !== undefined
      ? injectedBankReadAt &&
        !isBankMetaFresh(injectedBankMeta, input.now)
        ? null
        : input.questionBank
      : isBankMetaFresh(
            (
              input.settings as unknown as
                | Record<string, unknown>
                | null
                | undefined
            )?.questionBankMeta,
            input.now,
          )
        ? mentorBankMetaFromSettings(input.settings)
        : null;
  const candidates = buildCatalogCandidates({
    facts,
    model: input.model,
    revisions: input.revisions,
    errors: input.errors,
    attempts: input.attempts ?? input.settings.questionAttempts ?? [],
    topics: input.topics,
    now: input.now,
    declaredAbsences,
    measurements,
    questionBank,
  });
  const verdict = decideMentorVerdict({
    cycleId: `cycle:${new Date(input.now).toISOString()}`,
    now: input.now,
    daysToExam: input.model.daysToExam,
    candidates,
    // O ciclo só tem as linhas gravadas depois do upsert; a validação de
    // proveniência é feita de novo pelo chamador com as linhas persistidas.
    facts: facts as unknown as StudentFactRecord[],
    deliveries: deliveryHistory(input.history),
    reactions: reactionHistory(input.history),
    disjuntor: {
      deliveriesToday: input.deliveriesToday,
      maxPerDay: MENTOR_DAILY_CAP_HARD,
    },
    cycleDelivered: input.cycleDelivered ?? 0,
  });
  const turnMeasurements = dedupeMeasureDemands([
    ...measurements,
    ...verdict.rejected.flatMap((row) =>
      row.measurement ? [row.measurement] : [],
    ),
  ]);
  // Decisão em duas etapas (A6/A8) sobre as escolhas do veredito: ordena,
  // reformata o texto e registra a trilha. Servidor e celular recebem o
  // mesmo resultado porque a entrada é a mesma fixture de dado real.
  const decided = applyMentorDecisionStages({
    verdict,
    topics: input.topics,
    revisions: input.revisions,
    errors: input.errors,
    attempts: input.attempts ?? input.settings.questionAttempts ?? [],
    settings: input.settings,
    model: input.model,
    history: input.history,
    timingHistory: input.timingHistory,
    studentAsks: input.studentAsks,
    now: input.now,
  });
  return {
    facts,
    candidates,
    verdict: decided.verdict,
    measurements: turnMeasurements,
    decisionAudit: decided.audit,
  };
}

/** Mapeia a decisão da P0 para o formato de auditoria que a tela já lê. */
export function catalogActionKind(
  candidate: MentorCatalogCandidate,
): "revisao_vencendo" | "erro_recorrente" | "janela_ociosa" {
  if (candidate.action === "revisao") return "revisao_vencendo";
  if (candidate.action === "questoes") return "erro_recorrente";
  return "janela_ociosa";
}

/** Números que o guardião pode conferir: só os fatos citados pelo candidato. */
export function candidateNumbers(candidate: MentorCatalogCandidate): number[] {
  const values = new Set<number>();
  for (const fact of candidate.facts) {
    const numeric = Number(fact.value);
    if (Number.isFinite(numeric)) values.add(Math.abs(Math.round(numeric)));
  }
  values.add(Math.abs(Math.round(candidate.numberValue)));
  if (candidate.secondNumberValue != null) {
    values.add(Math.abs(Math.round(candidate.secondNumberValue)));
  }
  return [...values];
}

/** Linhas mínimas que dão evidência ao guard sem vazar texto de aluno. */
export function candidateFactLites(candidate: MentorCatalogCandidate): Array<{
  kind: string;
  key: string;
  value: string;
}> {
  const values: Array<{ kind: string; key: string; value: string }> = [];
  for (const fact of candidate.facts) {
    if (fact.value != null) {
      values.push({
        kind: "student_fact",
        key: fact.key,
        value: `${fact.value}${fact.unit === "pct" ? "%" : ""}`,
      });
    }
  }
  const displayTopic = candidate.displayTopicName ?? candidate.topicName;
  if (displayTopic) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|topic`,
      value: displayTopic,
    });
  }
  for (const example of candidate.examples ?? []) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|example:${example.key}`,
      value: `${example.name} ${example.value}${example.unit === "pct" ? "%" : ""}`,
    });
  }
  values.push({
    kind: "student_fact",
    key: `${candidate.key}|number`,
    value: String(candidate.numberValue),
  });
  if (candidate.secondNumberValue != null) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|number2`,
      value: String(candidate.secondNumberValue),
    });
  }
  return values;
}

/**
 * Fotografia do recado acrescentada com o fato citado.
 *
 * O guardião confere número **por unidade** contra o contexto. Em vez de
 * afrouxar essa checagem, o ciclo entrega ao guardião a linha de fato que o
 * candidato está citando: "2 revisões" só passa com uma linha de 2 revisões,
 * "32%" só com um acerto de 32. Nada é inventado; a origem é o studentFacts.
 */
export function catalogPolicyData(
  base: MentorPolicyData,
  candidate: MentorCatalogCandidate,
): MentorPolicyData {
  const data: MentorPolicyData = {
    ...base,
    weakDisciplines: [...(base.weakDisciplines ?? [])],
    todayRevisions: [...(base.todayRevisions ?? [])],
    recentErrors: [...(base.recentErrors ?? [])],
    minutesByDiscipline: [...(base.minutesByDiscipline ?? [])],
  };
  const name = candidate.topicName ?? candidate.disciplineName;
  if (candidate.signalId === "prazo.overdue_queue.student.day") {
    // numberValue é o LOTE de hoje, não o total bruto da dívida.
    data.revisionBatch = {
      batchToday: candidate.numberValue,
      dueTopics: candidate.secondNumberValue ?? candidate.numberValue,
      topTopics: candidate.displayTopicName
        ? [candidate.displayTopicName]
        : candidate.topicName
          ? [candidate.topicName]
          : [],
      topTopic: candidate.displayTopicName ?? candidate.topicName,
      topTopicId: candidate.topicId,
    };
  }
  if (candidate.attribute === "days_without_study") {
    data.daysWithoutStudy = candidate.numberValue;
  }
  if (candidate.attribute === "days_to_exam") {
    data.daysToExam = candidate.numberValue;
  }
  if (candidate.attribute === "streak") {
    data.streak = { current: candidate.numberValue, studiedToday: false };
  }
  const examples = candidate.examples ?? [];
  if (candidate.unit === "pct") {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            name: example.name,
            accuracy: example.value,
          }))
        : [
            {
              name: name ?? "seu ponto",
              accuracy: candidate.numberValue,
              questionsResolved:
                Number(
                  candidate.facts.find(
                    (fact) => fact.attribute === "questions_resolved",
                  )?.value,
                ) || undefined,
            },
          ];
    data.weakDisciplines!.push(...rows);
  }
  if (candidate.unit === "minutes") {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            name: example.name,
            minutes: example.value,
          }))
        : [{ name: name ?? "sua matéria", minutes: candidate.numberValue }];
    data.minutesByDiscipline!.push(...rows);
  }
  if (/erros?/i.test(candidate.template)) {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            topic: example.name,
            count: example.value,
            total: example.value,
          }))
        : [
            {
              topic: candidate.topicName ?? undefined,
              discipline: candidate.disciplineName ?? undefined,
              count: candidate.numberValue,
              total: candidate.numberValue,
            },
          ];
    data.recentErrors!.push(...rows);
  }
  return data;
}

export function validPractice(attempts: QuestionAttempt[], now: number) {
  return [
    ...new Map(
      attempts
        .filter(
          (a) =>
            a.answered &&
            a.context !== "pretest" &&
            Date.parse(a.createdAt) <= now,
        )
        .map((a) => [a.id, a]),
    ).values(),
  ];
}

/** Recebe o recorte do assunto em ordem decrescente, sem corte de página. */
export function consecutiveWrong(recent: QuestionAttempt[]) {
  const firstCorrect = recent.findIndex((a) => a.correct);
  return firstCorrect < 0 ? recent.length : firstCorrect;
}
