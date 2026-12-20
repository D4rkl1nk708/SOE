/**
 * Decisão fresca em background, sem servidor novo.
 *
 * O problema: recado pré-gerado na abertura pode ficar velho com o app
 * fechado/morto (aluno já estudou, fila zerou, fato mais forte surgiu).
 * A arquitetura no aparelho:
 *
 * 1. O JS grava um snapshot persistido (SharedPreferences no Android) a cada
 *    escrita relevante e a cada abertura/retorno, com dado cru para os 12
 *    intents do Mentor (revisões/re-testes por dia de vencimento, sequência,
 *    prova, padrão de erro, simulado, discursiva, cobertura do edital, tempo
 *    por matéria, redações), pausa, tom/forma de tratamento e o ledger
 *    único de entregas/feedback.
 * 2. Um alarme nativo periódico (30 min, reagendado por ele mesmo e no boot)
 *    acorda com o app fechado/morto — respeitando force-stop, que é do
 *    sistema — e decide na hora com as regras daqui, portadas fielmente
 *    para `MentorDecision.java`. O alarme do recado agendado passa pela
 *    mesma decisão antes de notificar: motivo morto cala, fato mais forte
 *    troca o texto/rota, motivo vivo entrega, intent desconhecido passa
 *    direto (desconhecimento nunca vira "motivo morto").
 * 3. Ledger único e durável: entregas do worker, do recado agendado e do JS
 *    moram no mesmo ledger dentro do snapshot. Gravar snapshot novo faz
 *    MERGE do ledger (aqui via `previousSnapshot`/`ledger`, no Android em
 *    `MentorScheduler.storeSnapshot`), então abrir o app não apaga entrega
 *    do worker. Feedback do worker (entregue/aberto/dispensado) também
 *    entra no ledger para o JS importar ao abrir (`MentorBeat.getLedger` /
 *    retorno de `setSnapshot`). Ledger é registro/medição, não orçamento.
 * 4. Sem silêncio noturno, sem cooldown, sem teto padrão, sem janela e
 *    sem espaçamento: o Mentor fala a hora que quiser e quanto quiser.
 *    Só calam a pausa explícita do aluno (tudo ou a intenção), motivo
 *    morto e um teto diário que ele mesmo configurou. Follow-up pedido
 *    no chat nunca passa por aqui.
 * 5. Toda decisão grava log persistido com código de motivo estável
 *    (`MENTOR_NATIVE_REASON_LABELS` traduz para o status).
 *
 * Fingerprint único JS=nativo: `intent|assunto|faixa`, o mesmo de
 * buildMentorSignalsV2 (mentorProactiveV2), para registro e dedupe do
 * mesmo ciclo — não é portão temporal. O texto pode citar o relógio, o
 * fingerprint não.
 *
 * Campos legados de portão (`quietWindow`, `intentCooldownUntil/Ms`,
 * `intentFade`, `dailyCap` automático) são gravados neutralizados
 * (null/vazio/0 = sem limite) para o worker não calar por regra antiga
 * nem antes da atualização do lado nativo.
 *
 * Limites honestos: o nativo não lê o Dexie nem chama IA, então o texto é o
 * fato determinístico do snapshot, nunca frase nova, e só alega dado que
 * está no snapshot; estudo em outro aparelho sem sincronizar não é visto;
 * snapshot com mais de 7 dias não autoriza notificação periódica nova (mas
 * também não cala recado já agendado: velho não prova motivo morto).
 * Perfeição (fato gerado na hora com dado de todos os aparelhos) exigiria
 * servidor/push, que não existe aqui. Desktop: o timer do processo decide
 * com o app aberto/minimizado; com o app encerrado não há processo e nada
 * dispara.
 */
import { addLocalDays, localDayFrom, localDayISO } from "./localDay";
import type { MentorPolicyData } from "./mentorPolicy";
import {
  MENTOR_DIAS_PARADO_MIN,
  MENTOR_FACT_COOLDOWN_MS,
  MENTOR_IGNORE_AFTER_MS,
  MENTOR_SCHEDULED_MIN_GAP_MS,
  MENTOR_SNAPSHOT_MAX_AGE_MS,
  MENTOR_WORKER_MIN_GAP_MS,
  MENTOR_WORKER_PERIOD_MS,
  mentorDiasParadoBand,
  mentorDiscursivaBand,
  mentorEditalCoberturaBand,
  mentorErroRecorrenteBand,
  mentorErroRetesteBand,
  mentorProvaProximaBand,
  mentorRedacaoBand,
  mentorRevisaoVencendoBand,
  mentorRevisaoVencidaBand,
  mentorDiasParadoStrength,
  mentorErroRecorrenteStrength,
  mentorErroRetesteStrength,
  mentorRevisaoVencidaStrength,
  mentorSequenciaRiscoBand,
  mentorSequenciaRiscoStrength,
  mentorSimuladoBand,
  mentorStableFingerprint,
  mentorSwapAllowed,
  isMentorMaterialWorsening,
  parseMentorFingerprint,
  buildMentorRevisionBatch,
  pickMentorSignalByRecency,
  mentorTempoMateriaBand,
  type MentorDeliveredFact,
  type MentorSeverityBand,
} from "./mentorProactiveV2";
import { dueQuestionErrorRetests } from "./errorNotebook";

/** Constantes compartilhadas do caminho fechado: fonte única em mentorProactiveV2. */
export const MENTOR_NATIVE_DECISION_PERIOD_MS = MENTOR_WORKER_PERIOD_MS;
export const MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS = MENTOR_SNAPSHOT_MAX_AGE_MS;
/** Legado: era o espaçamento mínimo nativo. Sem espaçamento — zero. */
export const MENTOR_NATIVE_MIN_GAP_MS = MENTOR_WORKER_MIN_GAP_MS;
export { MENTOR_FACT_COOLDOWN_MS, MENTOR_SCHEDULED_MIN_GAP_MS };

/**
 * Os 13 intents que o snapshot sabe revalidar (espelho de MENTOR_INTENTS em
 * mentorWeek.ts; paridade travada em tests/mentorNativeV21.test.ts).
 * Intent fora desta lista é desconhecido: revalidação faz passthrough.
 */
export const MENTOR_NATIVE_INTENTS = [
  "revisao_vencida",
  "edital_cobertura",
  "simulado",
  "prova_proxima",
  "sequencia_risco",
  "erro_reteste",
  "erro_recorrente",
  "revisao_vencendo",
  "dias_parado",
  "tempo_materia",
  "discursiva",
  "redacao",
  "sem_prova_edital",
] as const;

export type MentorNativeIntent = (typeof MENTOR_NATIVE_INTENTS)[number];

export function isMentorNativeIntent(
  intent: string | null | undefined,
): intent is MentorNativeIntent {
  return (
    intent != null &&
    (MENTOR_NATIVE_INTENTS as readonly string[]).includes(intent)
  );
}

export {
  MENTOR_NATIVE_DEFAULT_QUIET,
  mentorNativeHourOutsideQuiet,
  mentorNativeInQuietWindow,
  mentorNativeQuietEndsAt,
  sanitizeMentorNativeQuietWindow,
  type MentorNativeQuietWindow,
} from "./mentorQuiet";
import {
  mentorNativeHourOutsideQuiet,
  sanitizeMentorDeliveryWindows,
  sanitizeMentorIntentControls,
  sanitizeMentorNativeQuietWindow,
  type MentorDeliveryWindow,
  type MentorIntentControl,
  type MentorNativeQuietWindow,
} from "./mentorQuiet";
import type { MentorIntentFade } from "./mentorProactiveV2";
import {
  mentorIntentFade,
  mentorStudyWithoutNotification,
  mentorWhyNow,
} from "./mentorProactiveV2";
import { sanitizeMentorWeeklyPlan } from "./mentorBeatV21";

function validHour(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 23
  );
}

export type MentorNativeTone = "direto" | "padrao" | "acolhedor";

export interface MentorNativeDueDay {
  day: string;
  count: number;
  topic?: string;
  discipline?: string;
  topicId?: number;
  errorId?: number;
}

/** Entrega registrada no ledger único (worker, agendado ou JS). */
export interface MentorNativeLedgerDelivery {
  fingerprint: string | null;
  intent: string | null;
  at: number;
  source: "worker" | "scheduled" | "js";
  /** Fato rico para piora material sem depender do fingerprint legado. */
  subject?: string | null;
  severityBand?: MentorSeverityBand | null;
  value?: number | null;
  /**
   * Texto entregue (worker/agendado): é ele que vira mensagem no chat na
   * abertura, com dedupe por fingerprint+instante. Sem texto, a
   * notificação do worker nunca existia na conversa.
   */
  text?: string | null;
  route?: string | null;
  label?: string | null;
  notificationId?: number | null;
}

/** Feedback registrado no ledger (o worker também registra o dele). */
export interface MentorNativeLedgerFeedback {
  type: "delivered" | "opened" | "dismissed" | "ignored" | "snoozed";
  intent: string | null;
  fingerprint: string | null;
  at: number;
  /** Hora local do evento, para aprender horário preferido. */
  hour: number;
  notificationId?: number | null;
}

/**
 * Ledger único e durável de entregas/feedback: registro e medição
 * compartilhados entre JS e worker. Snapshot novo faz merge, nunca
 * sobrescreve. Não é orçamento: nada aqui cala por quantidade ou tempo.
 */
export interface MentorNativeLedger {
  version: 1;
  deliveries: MentorNativeLedgerDelivery[];
  feedback: MentorNativeLedgerFeedback[];
  lastNotifyAt: number | null;
}

export function emptyMentorNativeLedger(): MentorNativeLedger {
  return { version: 1, deliveries: [], feedback: [], lastNotifyAt: null };
}

const LEDGER_MAX_DELIVERIES = 100;
const LEDGER_MAX_FEEDBACK = 100;

function sanitizeLedger(
  value: Partial<MentorNativeLedger> | null | undefined,
): MentorNativeLedger {
  const deliveries = (Array.isArray(value?.deliveries) ? value.deliveries : [])
    .filter((row) => row && Number.isFinite(row.at))
    .map((row) => ({
      fingerprint: row.fingerprint ?? null,
      intent: row.intent ?? null,
      at: row.at,
      source:
        row.source === "worker" || row.source === "scheduled"
          ? row.source
          : ("js" as const),
      subject: row.subject ?? null,
      severityBand:
        row.severityBand === "baixa" ||
        row.severityBand === "media" ||
        row.severityBand === "alta" ||
        row.severityBand === "critica"
          ? row.severityBand
          : null,
      value: Number.isFinite(row.value) ? (row.value as number) : null,
      text: typeof row.text === "string" && row.text.trim() ? row.text : null,
      route: typeof row.route === "string" && row.route ? row.route : null,
      label: typeof row.label === "string" && row.label ? row.label : null,
      notificationId: Number.isFinite(row.notificationId)
        ? (row.notificationId as number)
        : null,
    }))
    .sort((a, b) => a.at - b.at)
    .slice(-LEDGER_MAX_DELIVERIES);
  const feedbackTypes = new Set([
    "delivered",
    "opened",
    "dismissed",
    "ignored",
    "snoozed",
  ]);
  const feedback = (Array.isArray(value?.feedback) ? value.feedback : [])
    .filter(
      (row) => row && feedbackTypes.has(row.type) && Number.isFinite(row.at),
    )
    .map((row) => ({
      type: row.type,
      intent: row.intent ?? null,
      fingerprint: row.fingerprint ?? null,
      at: row.at,
      hour: validHour(row.hour)
        ? Math.round(row.hour)
        : new Date(row.at).getHours(),
      notificationId: row.notificationId ?? null,
    }))
    .sort((a, b) => a.at - b.at)
    .slice(-LEDGER_MAX_FEEDBACK);
  const lastNotifyAt = Math.max(
    Number.isFinite(value?.lastNotifyAt) ? (value!.lastNotifyAt as number) : 0,
    ...deliveries.map((row) => row.at),
    0,
  );
  return {
    version: 1,
    deliveries,
    feedback,
    lastNotifyAt: lastNotifyAt > 0 ? lastNotifyAt : null,
  };
}

/**
 * Merge de ledgers: união com dedupe (mesmo fingerprint+instante é a mesma
 * entrega vista dos dois lados). Entrega do worker sobrevive a snapshot
 * novo do JS, e vice-versa.
 */
export function mergeMentorNativeLedger(
  a: Partial<MentorNativeLedger> | null | undefined,
  b: Partial<MentorNativeLedger> | null | undefined,
): MentorNativeLedger {
  const left = sanitizeLedger(a);
  const right = sanitizeLedger(b);
  const deliveryKeys = new Set<string>();
  const deliveries: MentorNativeLedgerDelivery[] = [];
  for (const row of [...left.deliveries, ...right.deliveries]) {
    const key = `${row.fingerprint ?? row.intent ?? ""}|${row.at}`;
    if (deliveryKeys.has(key)) {
      // Mesma entrega vista dos dois lados: o texto de um lado não pode
      // se perder porque o outro lado registrou sem texto.
      const existing = deliveries.find(
        (item) => `${item.fingerprint ?? item.intent ?? ""}|${item.at}` === key,
      );
      if (existing && !existing.text && row.text) {
        existing.text = row.text;
        existing.route = existing.route ?? row.route;
        existing.label = existing.label ?? row.label;
        existing.notificationId = existing.notificationId ?? row.notificationId;
      }
      continue;
    }
    deliveryKeys.add(key);
    deliveries.push(row);
  }
  const feedbackKeys = new Set<string>();
  const feedback: MentorNativeLedgerFeedback[] = [];
  for (const row of [...left.feedback, ...right.feedback]) {
    const key = `${row.type}|${row.fingerprint ?? row.intent ?? ""}|${row.at}`;
    if (feedbackKeys.has(key)) continue;
    feedbackKeys.add(key);
    feedback.push(row);
  }
  return sanitizeLedger({
    deliveries,
    feedback,
    lastNotifyAt: Math.max(left.lastNotifyAt ?? 0, right.lastNotifyAt ?? 0),
  });
}

/** Registra entrega (+ feedback "delivered") no ledger. Devolve ledger novo. */
export function recordMentorNativeDelivery(
  ledger: Partial<MentorNativeLedger> | null | undefined,
  delivery: MentorNativeLedgerDelivery,
): MentorNativeLedger {
  const base = sanitizeLedger(ledger);
  return mergeMentorNativeLedger(base, {
    deliveries: [delivery],
    feedback: [
      {
        type: "delivered",
        intent: delivery.intent,
        fingerprint: delivery.fingerprint,
        at: delivery.at,
        hour: new Date(delivery.at).getHours(),
      },
    ],
    lastNotifyAt: delivery.at,
  });
}

/** Registra feedback (aberto/dispensado/...) no ledger. Devolve ledger novo. */
export function recordMentorNativeFeedback(
  ledger: Partial<MentorNativeLedger> | null | undefined,
  feedback: Omit<MentorNativeLedgerFeedback, "hour"> & { hour?: number },
): MentorNativeLedger {
  return mergeMentorNativeLedger(sanitizeLedger(ledger), {
    deliveries: [],
    feedback: [
      { ...feedback, hour: feedback.hour ?? new Date(feedback.at).getHours() },
    ],
    lastNotifyAt: null,
  });
}

/** Entregas do ledger num dia local (contagem de registro/medição). */
export function mentorNativeLedgerDeliveredOn(
  ledger: Partial<MentorNativeLedger> | null | undefined,
  day: string,
): number {
  return sanitizeLedger(ledger).deliveries.filter(
    (row) => localDayISO(new Date(row.at)) === day,
  ).length;
}

/**
 * Feedback do ledger no formato que o aprendizado do JS consome
 * (learnMentorPreferences): só tipos que ele conhece, "delivered" fica de
 * fora. Ponto de integração: ao abrir, o JS importa isto uma vez (dedupe
 * por tipo+intent+instante é de quem importa).
 */
export function mentorNativeLedgerFeedbackEvents(
  ledger: Partial<MentorNativeLedger> | null | undefined,
  now: number = Date.now(),
): Array<{
  type: "opened" | "dismissed" | "ignored" | "snoozed";
  at: string;
  intent: string | null;
  hour: number;
}> {
  const clean = sanitizeLedger(ledger);
  const events = clean.feedback
    .filter(
      (
        row,
      ): row is MentorNativeLedgerFeedback & {
        type: "opened" | "dismissed" | "ignored" | "snoozed";
      } => row.type !== "delivered",
    )
    .map((row) => ({
      type: row.type,
      at: new Date(row.at).toISOString(),
      intent: row.intent,
      hour: row.hour,
    }));
  // Entrega do worker/agendado sem abertura nem dispensa por 24h vira
  // "ignored" determinístico (instante fixo, dedupe estável na
  // importação): registro/medição e tom — nunca cooldown nem teto.
  for (const delivery of clean.deliveries) {
    const ignoreAt = delivery.at + MENTOR_IGNORE_AFTER_MS;
    if (ignoreAt > now) continue;
    const reacted = clean.feedback.some(
      (row) =>
        row.type !== "delivered" &&
        row.at >= delivery.at &&
        ((delivery.fingerprint != null &&
          row.fingerprint === delivery.fingerprint) ||
          (delivery.fingerprint == null && row.intent === delivery.intent)),
    );
    if (reacted) continue;
    events.push({
      type: "ignored",
      at: new Date(ignoreAt).toISOString(),
      intent: delivery.intent,
      hour: new Date(ignoreAt).getHours(),
    });
  }
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Chave do ledger JS persistido no aparelho (importação do worker). */
export const MENTOR_NATIVE_LEDGER_JS_KEY = "soe_mentor_native_ledger_js";

/** Lê o ledger JS persistido; ilegível vira ledger vazio, nunca exceção. */
export function parseMentorNativeLedger(
  raw: string | null | undefined,
): MentorNativeLedger {
  if (!raw) return emptyMentorNativeLedger();
  try {
    return sanitizeLedger(JSON.parse(raw));
  } catch {
    return emptyMentorNativeLedger();
  }
}

/**
 * Histórico de entregas do ledger no formato do núcleo v2: é assim que a
 * entrega do worker entra no registro do JS ao abrir, com merge e
 * dedupe, nunca sobrescrevendo o que o JS já tinha.
 */
export function mentorNativeLedgerHistory(
  ledger: Partial<MentorNativeLedger> | null | undefined,
): MentorDeliveredFact[] {
  return sanitizeLedger(ledger)
    .deliveries.filter((row) => row.fingerprint)
    .map((row) => ({
      fingerprint: row.fingerprint!,
      at: row.at,
      intent: row.intent ?? undefined,
      subject: row.subject ?? undefined,
      severityBand: row.severityBand ?? undefined,
      value: row.value ?? undefined,
    }));
}

export interface MentorNativeSnapshot {
  /** v2: 12 intents + ledger + tom. v1 gravado é aceito na leitura. */
  version: 1 | 2;
  updatedAt: number;
  pausedUntil: number | null;
  /**
   * Teto diário explícito do aluno; 0 = sem limite (padrão). Infinito não
   * sobrevive a JSON, por isso o snapshot grava 0 para automático.
   */
  dailyCap: number;
  /** Espelho do ledger (registro): entregas de hoje segundo o ledger/JS. */
  deliveredToday: number;
  deliveredDay: string;
  /** Espelho do ledger: última notificação (registro, não espaça nada). */
  lastNotifyAt: number | null;
  /** Revisões pendentes por dia de vencimento (passado e próximos 14 dias). */
  revisionDueDays: MentorNativeDueDay[];
  /** Re-testes do caderno por dia de vencimento. */
  retestDueDays: MentorNativeDueDay[];
  errorPattern: {
    topic?: string;
    discipline?: string;
    topicId?: number;
    count: number;
  } | null;
  streakCurrent: number;
  lastStudyDay: string | null;
  examDay: string | null;
  weakDiscipline: { name: string; accuracy?: number } | null;
  /** Último simulado (intent simulado). */
  mockExam: {
    date?: string;
    scorePct: number;
    cutoffPct?: number;
    weakestDiscipline?: string;
    weakestAccuracy?: number;
  } | null;
  /** Treino de discursiva; lastDay é dia local estável (sem relógio no fingerprint). */
  essayTraining: {
    count: number;
    lastDay: string | null;
    trendDelta?: number;
    weakestCriterion?: string;
    editalHasDiscursiva?: boolean;
  } | null;
  /** Cobertura do edital ativo (intent edital_cobertura). */
  editalCoverage: {
    coveragePercent: number;
    emptyBlock?: string;
    topPriority?: string;
  } | null;
  /** Matéria com muito tempo e acerto baixo (intent tempo_materia, gate v2). */
  tempoMateria: {
    name: string;
    minutes: number;
    totalMinutes: number;
    accuracy?: number;
  } | null;
  /** Assunto do dias_parado como o núcleo v2 monta (tópico de hoje/erro). */
  diasParadoSubject: string | null;
  /** Redações entregues (intent redacao). */
  essays: number;
  /**
   * Lote viável de revisão de hoje (prioritizeReviews no JS): o worker
   * fala o lote e os tópicos prioritários, nunca o total bruto.
   */
  revisionBatch?: {
    batchToday: number;
    dueTopics: number;
    topTopics: string[];
    topTopicId?: number;
  } | null;
  /** Simulado em branco/abandonado (fato, não nota). */
  mockAbandoned?: {
    name?: string;
    lastDay?: string | null;
    abandoned?: boolean;
  } | null;
  /** Prova/edital cadastrados; false conhecido vira recado próprio. */
  examRegistered?: boolean;
  editalRegistered?: boolean;
  /** Já tem estudo registrado (gate do recado de ausência). */
  hasStudyData?: boolean;
  /** Último dia de redação (redacao parada fala sem prova). */
  redacaoLastDay?: string | null;
  /** Legado: sempre null — não há silêncio noturno. */
  quietWindow: MentorNativeQuietWindow | null;
  /** Hora preferida aprendida (preferência de plano; não segura entrega). */
  preferredHour: number | null;
  /** Tom aprendido do feedback; o texto nativo respeita. */
  tone: MentorNativeTone;
  /**
   * Forma de tratamento pedida explicitamente pelo aluno, ou null.
   * Null = sem vocativo: o nativo nunca inventa apelido/título.
   */
  address: string | null;
  /** Ledger único de entregas/feedback (registro/medição compartilhado). */
  ledger: MentorNativeLedger;
  /**
   * Legado: cooldown aprendido por intent. Sempre vazio — ignore não
   * cala intent nenhum, nem no worker com o app fechado.
   */
  intentCooldownUntil: Record<string, number>;
  intentCooldownMs: Record<string, number>;
  /** Espelho do ledger: fatos entregues (registro, não cooldown). */
  history: Array<{
    fingerprint: string;
    at: number;
    intent?: string;
    subject?: string;
    severityBand?: MentorSeverityBand | null;
    value?: number | null;
  }>;
  /** Recados pré-gerados ainda pendentes no aparelho. */
  scheduled: Array<{ intent: string; fingerprint?: string | null; at: number }>;
  deliveryWindows?: MentorDeliveryWindow[];
  intentControls?: Record<string, MentorIntentControl>;
  intentFade?: Record<string, MentorIntentFade>;
  weeklyPlan?: {
    trigger: string;
    action: string;
    weekday: number;
    updatedAt: number;
  } | null;
  studyWithoutNotification?: {
    studiedDays: number;
    studiedWithoutNotificationDays: number;
    ratioWithoutNotification: number | null;
    windowDays: number;
  } | null;
}

export interface MentorNativeSignal {
  intent: MentorNativeIntent;
  /** intent|assunto|faixa: idêntico ao fingerprint do núcleo v2. */
  fingerprint: string;
  subject: string;
  severityBand: MentorSeverityBand;
  value: number;
  strength: number;
  fact: string;
  route: string;
  label: string;
}

export type MentorNativeDecisionAction = "notify" | "skip" | "swap" | "deliver";

/** Códigos estáveis de motivo; o status traduz via MENTOR_NATIVE_REASON_LABELS. */
export type MentorNativeReasonCode =
  | "fato_novo"
  | "motivo_vivo"
  | "sinal_mais_forte"
  | "motivo_morto"
  | "sem_novidade_fato"
  | "sem_sinal"
  | "sem_snapshot"
  | "snapshot_velho"
  | "pausado"
  | "teto_atingido"
  | "espacamento"
  | "recado_agendado_iminente"
  | "silencio_noturno"
  | "intent_desconhecido_passthrough"
  | "sem_snapshot_passthrough"
  | "snapshot_velho_passthrough"
  | "snapshot_v1_passthrough"
  | "snapshot_v1"
  | "reserva_agendado"
  | "aguardando_hora_preferida"
  | "cooldown_intent"
  | "sem_permissao_notificacao"
  | "fora_da_janela"
  | "janela_ja_usada"
  | "intencao_pausada"
  | "menos_disso"
  | "rotina_estabilizada"
  | "expirado_suprimido";

/** Tradução dos códigos de motivo para o status (nunca mostrar código cru). */
export const MENTOR_NATIVE_REASON_LABELS: Record<
  MentorNativeReasonCode,
  string
> = {
  fato_novo: "fato novo, notificou",
  motivo_vivo: "motivo continua vivo, entregou",
  sinal_mais_forte: "trocou pelo fato mais forte",
  motivo_morto: "motivo morreu (já estudou/resolveu), calou",
  sem_novidade_fato: "mesmo fato já entregue (legado: não cala mais)",
  sem_sinal: "nenhum sinal com dado, calou",
  sem_snapshot: "sem snapshot gravado, calou",
  snapshot_velho: "snapshot velho demais para fato novo, calou",
  pausado: "pausa ativa, calou",
  teto_atingido: "teto do dia que você configurou atingido, calou",
  espacamento: "espaçamento mínimo entre recados (legado: não cala mais)",
  recado_agendado_iminente:
    "recado agendado iminente (legado: não segura mais)",
  silencio_noturno: "silêncio noturno (legado: não cala mais)",
  intent_desconhecido_passthrough:
    "tipo de recado que o nativo não conhece: entregou o original",
  sem_snapshot_passthrough: "sem snapshot para revalidar: entregou o original",
  snapshot_velho_passthrough:
    "snapshot velho não prova motivo morto: entregou o original",
  snapshot_v1_passthrough:
    "snapshot antigo não prova motivo morto: entregou o original",
  snapshot_v1: "snapshot antigo demais para fato novo, calou",
  reserva_agendado:
    "teto reservado para o recado agendado (legado: não segura mais)",
  aguardando_hora_preferida:
    "antes da hora preferida aprendida (legado: não espera mais)",
  cooldown_intent:
    "esse tipo de recado foi ignorado demais (legado: não esfria mais)",
  sem_permissao_notificacao:
    "sem permissão de notificação: não entregou nem consumiu o fato",
  fora_da_janela: "fora das janelas registradas (legado: não cala mais)",
  janela_ja_usada: "esta janela já teve recado (legado: não cala mais)",
  intencao_pausada: "esse tipo de recado está pausado por você, calou",
  menos_disso:
    "você pediu menos desse tipo de recado (preferência registrada, não cala)",
  rotina_estabilizada:
    "rotina estabilizada (legado: não espaça mais o lembrete)",
  expirado_suprimido: "recado expirado foi suprimido, sem despejar a fila",
};

export function mentorNativeReasonLabel(
  reason: string | null | undefined,
): string {
  if (!reason) return "—";
  return (
    MENTOR_NATIVE_REASON_LABELS[reason as MentorNativeReasonCode] ??
    reason.replaceAll("_", " ")
  );
}

export interface MentorNativeDecision {
  at: number;
  action: MentorNativeDecisionAction;
  reason: MentorNativeReasonCode;
  intent: string | null;
  fingerprint: string | null;
  fact: string | null;
  route: string | null;
  label: string | null;
  subject?: string | null;
  severityBand?: MentorSeverityBand | null;
  value?: number | null;
  delivered?: boolean;
  whyNow?: string | null;
  source?: string | null;
}

function slug(value: string | undefined | null): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T12:00:00`) - Date.parse(`${from}T12:00:00`)) /
      86_400_000,
  );
}

function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Parte crua do snapshot, montada onde revisões/erros estão à mão. */
export function buildMentorNativeSnapshotBase(input: {
  data: MentorPolicyData;
  revisions: Array<{
    topicId?: number | null;
    scheduledDate?: string | null;
    completed?: boolean | null;
    ignored?: boolean | null;
  }>;
  errors: Array<any>;
  topics?: Array<{
    id: number;
    name?: string | null;
    disciplineId?: number | null;
    performance?: any;
  }>;
  disciplines?: Array<{ id?: number; name?: string | null; weight?: number; performance?: any }>;
  now?: number;
}): Omit<
  MentorNativeSnapshot,
  | "pausedUntil"
  | "dailyCap"
  | "deliveredToday"
  | "deliveredDay"
  | "lastNotifyAt"
  | "history"
  | "scheduled"
  | "quietWindow"
  | "preferredHour"
  | "tone"
  | "address"
  | "ledger"
  | "intentCooldownUntil"
  | "intentCooldownMs"
  | "deliveryWindows"
  | "intentControls"
  | "intentFade"
  | "weeklyPlan"
  | "studyWithoutNotification"
> {
  const now = input.now ?? Date.now();
  const today = localDayISO(new Date(now));
  const horizon = addLocalDays(today, 14);
  const topicName = (id?: number | null) =>
    (input.topics ?? []).find((row) => row.id === id)?.name ?? undefined;
  const disciplineName = (id?: number | null) => {
    const topic = (input.topics ?? []).find((row) => row.id === id);
    return (
      (input.disciplines ?? []).find(
        (row) => row.id != null && row.id === topic?.disciplineId,
      )?.name ?? undefined
    );
  };
  const data = input.data ?? {};

  const revisionMap = new Map<string, MentorNativeDueDay>();
  for (const revision of input.revisions ?? []) {
    if (!revision || revision.completed || revision.ignored) continue;
    const day = localDayFrom(revision.scheduledDate ?? null);
    if (!day || day > horizon) continue;
    const row = revisionMap.get(day) ?? { day, count: 0 };
    row.count += 1;
    if (!row.topic && revision.topicId != null) {
      row.topic = topicName(revision.topicId);
      row.discipline = disciplineName(revision.topicId);
      row.topicId = revision.topicId;
    }
    revisionMap.set(day, row);
  }

  const retestMap = new Map<string, MentorNativeDueDay>();
  for (const error of input.errors ?? []) {
    const due = dueQuestionErrorRetests([error], horizon)[0];
    // dueQuestionErrorRetests com horizonte lista vencidos até +14 dias.
    if (!due?.review.retestDueAt) continue;
    const day = due.review.retestDueAt;
    const row = retestMap.get(day) ?? { day, count: 0 };
    row.count += 1;
    if (row.errorId == null && error?.id != null) {
      row.errorId = error.id;
      row.topicId = error.topicId ?? undefined;
      row.topic = topicName(error.topicId);
      row.discipline = disciplineName(error.topicId);
    }
    retestMap.set(day, row);
  }

  const pattern = [...(data.errorPattern ?? [])]
    .filter((row) => (row.count ?? 0) >= 2 && (row.topic || row.discipline))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  const weak = [...(data.weakDisciplines ?? [])].sort(
    (a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100),
  )[0];

  const mock = data.mockExam;
  const essay = data.essayTraining;
  const edital = data.editalCoverage;
  const minutesRows = [...(data.minutesByDiscipline ?? [])]
    .filter((row) => row?.name && (row.minutes ?? 0) > 0)
    .sort((a, b) => b.minutes - a.minutes);
  // Mesmo gate do núcleo v2: muito tempo E acerto baixo conhecido.
  // Tempo sozinho não acusa nada, nem no worker.
  const timeSink = minutesRows
    .map((row) => ({
      ...row,
      accuracy:
        (row as { accuracy?: number }).accuracy ??
        (data.weakDisciplines ?? []).find(
          (weakRow) => slug(weakRow.name) === slug(row.name),
        )?.accuracy,
    }))
    .filter(
      (row) => row.minutes >= 90 && row.accuracy != null && row.accuracy <= 60,
    )
    .sort((a, b) => b.minutes - a.minutes)[0];

  // Lote viável de hoje com a MESMA priorização da tela de Revisões
  // (buildMentorRevisionBatch): o worker fala lote + tópicos
  // prioritários, nunca o total bruto da dívida.
  const revisionBatch =
    data.revisionBatch && data.revisionBatch.batchToday > 0
      ? {
          batchToday: Math.round(data.revisionBatch.batchToday),
          dueTopics: Math.round(data.revisionBatch.dueTopics ?? 0),
          topTopics: (data.revisionBatch.topTopics ?? [])
            .filter(Boolean)
            .slice(0, 3),
          topTopicId: data.revisionBatch.topTopicId,
        }
      : (() => {
          const built = buildMentorRevisionBatch({
            revisions: input.revisions as any,
            topics: input.topics,
            disciplines: input.disciplines,
            today,
            cap: data.revisionDailyCap,
          });
          return built
            ? {
                batchToday: built.batchToday,
                dueTopics: built.dueTopics ?? 0,
                topTopics: built.topTopics ?? [],
                topTopicId: built.topTopicId,
              }
            : null;
        })();

  return {
    version: 2,
    updatedAt: now,
    revisionBatch,
    mockAbandoned: data.mockAbandoned
      ? {
          name: data.mockAbandoned.name,
          lastDay: data.mockAbandoned.date
            ? String(data.mockAbandoned.date).slice(0, 10) // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
            : data.mockAbandoned.daysSince != null
              ? addLocalDays(today, -Math.max(0, Math.round(data.mockAbandoned.daysSince)))
              : null,
          abandoned: Boolean(data.mockAbandoned.abandoned),
        }
      : null,
    examRegistered: data.examRegistered,
    editalRegistered: data.editalRegistered,
    redacaoLastDay:
      (data as any).redacaoTraining?.daysSinceLast != null
        ? addLocalDays(
            today,
            -Math.max(0, Math.round((data as any).redacaoTraining.daysSinceLast)),
          )
        : data.essayTraining?.daysSinceLast != null
          ? addLocalDays(
              today,
              -Math.max(0, Math.round(data.essayTraining.daysSinceLast)),
            )
          : null,
    hasStudyData: Boolean(
      (data.pendingRevisions ?? 0) > 0 ||
        (data.questionsResolved ?? 0) > 0 ||
        (data.essays ?? 0) > 0 ||
        (data.minutesByDiscipline ?? []).some((row) => (row.minutes ?? 0) > 0) ||
        data.mockExam ||
        data.mockAbandoned ||
        data.essayTraining?.count,
    ),
    revisionDueDays: [...revisionMap.values()].sort((a, b) =>
      a.day.localeCompare(b.day),
    ),
    retestDueDays: [...retestMap.values()].sort((a, b) =>
      a.day.localeCompare(b.day),
    ),
    errorPattern: pattern
      ? {
          topic: pattern.topic,
          discipline: pattern.discipline,
          topicId: pattern.topicId,
          count: pattern.count ?? 0,
        }
      : null,
    streakCurrent: Math.max(0, Math.round(data.streak?.current ?? 0)),
    lastStudyDay: data.lastStudyDay ?? null,
    examDay:
      data.daysToExam != null
        ? addLocalDays(today, Math.max(0, Math.round(data.daysToExam)))
        : null,
    weakDiscipline: weak ? { name: weak.name, accuracy: weak.accuracy } : null,
    mockExam:
      mock && Number.isFinite(mock.scorePct)
        ? {
            date: mock.date,
            scorePct: mock.scorePct,
            cutoffPct: finiteOrUndefined(mock.cutoffPct),
            weakestDiscipline: mock.weakestDiscipline,
            weakestAccuracy: finiteOrUndefined(mock.weakestAccuracy),
          }
        : null,
    essayTraining: essay
      ? {
          count: Math.max(0, Math.round(essay.count ?? 0)),
          // daysSinceLast é relativo a hoje; o snapshot guarda o DIA, para o
          // worker recalcular com o relógio dele e o fingerprint não girar.
          lastDay:
            essay.daysSinceLast != null && Number.isFinite(essay.daysSinceLast)
              ? addLocalDays(
                  today,
                  -Math.max(0, Math.round(essay.daysSinceLast)),
                )
              : null,
          trendDelta: finiteOrUndefined(essay.trendDelta),
          weakestCriterion: essay.weakestCriterion,
          editalHasDiscursiva: essay.editalHasDiscursiva,
        }
      : null,
    editalCoverage: edital
      ? {
          coveragePercent: edital.coveragePercent,
          emptyBlock: edital.emptyBlock,
          topPriority: edital.topPriority,
        }
      : null,
    tempoMateria: timeSink
      ? {
          name: timeSink.name,
          minutes: Math.round(timeSink.minutes),
          totalMinutes: Math.round(
            minutesRows.reduce((sum, row) => sum + (row.minutes ?? 0), 0),
          ),
          accuracy: timeSink.accuracy,
        }
      : null,
    diasParadoSubject:
      data.todayRevisions?.[0]?.topic ?? data.recentErrors?.[0]?.topic ?? null,
    essays: Math.max(0, Math.round(data.essays ?? 0)),
  };
}

/**
 * Legado neutralizado: cooldown por intent vindo de settings/aprendizado
 * ou de snapshot antigo é descartado na gravação. Ignore não cala intent
 * nenhum — nem aqui, nem no worker que lê o snapshot.
 */
function sanitizeIntentCooldownRecord(
  _value: Record<string, number> | null | undefined,
  _floor: number,
): Record<string, number> {
  return {};
}

export function finalizeMentorNativeSnapshot(
  base: ReturnType<typeof buildMentorNativeSnapshotBase>,
  input: {
    pausedUntil: number | null;
    /** Teto explícito do aluno; 0/infinito/ausente de limite = sem limite. */
    dailyCap: number;
    deliveredToday: number;
    history?: MentorNativeSnapshot["history"];
    /** Legado: cooldown por intent é ignorado e gravado vazio. */
    intentCooldownUntil?: Record<string, number>;
    intentCooldownMs?: Record<string, number>;
    scheduled?: MentorNativeSnapshot["scheduled"];
    lastNotifyAt?: number | null;
    now?: number;
    /** Legado: janela de silêncio gravada é ignorada (sempre null). */
    quietWindow?: MentorNativeQuietWindow | null;
    /** Hora preferida aprendida, como veio (não segura entrega). */
    preferredHour?: number | null;
    /** Tom aprendido do feedback (learnMentorPreferences). */
    tone?: MentorNativeTone;
    /** Forma de tratamento pedida (mentorAddressFromFacts); null = sem vocativo. */
    address?: string | null;
    /**
     * Ledger anterior (do aparelho, via getLedger/setSnapshot) ou snapshot
     * anterior inteiro: as entregas do worker sobrevivem ao snapshot novo.
     * No Android o merge também acontece em storeSnapshot, mesmo se o JS
     * não passar nada aqui.
     */
    ledger?: Partial<MentorNativeLedger> | null;
    previousSnapshot?: Partial<MentorNativeSnapshot> | null;
    deliveryWindows?: MentorDeliveryWindow[] | null;
    intentControls?: Record<string, MentorIntentControl> | null;
    intentFade?: Record<string, MentorIntentFade> | null;
    weeklyPlan?: MentorNativeSnapshot["weeklyPlan"];
    studyWithoutNotification?: MentorNativeSnapshot["studyWithoutNotification"];
  },
): MentorNativeSnapshot {
  const now = input.now ?? Date.now();
  const today = localDayISO(new Date(now));
  const quietWindow = sanitizeMentorNativeQuietWindow(input.quietWindow);

  // Ledger único: JS (history/deliveredToday) + anterior (worker) em merge.
  const jsDeliveries: MentorNativeLedgerDelivery[] = (input.history ?? [])
    .filter((row) => row?.fingerprint && Number.isFinite(row.at))
    .map((row) => ({
      fingerprint: row.fingerprint,
      intent: row.intent ?? row.fingerprint.split("|")[0] ?? null,
      at: row.at,
      source: "js" as const,
      subject: row.subject ?? null,
      severityBand: row.severityBand ?? null,
      value: row.value ?? null,
    }));
  const previousLedger =
    input.ledger ??
    input.previousSnapshot?.ledger ??
    // Snapshot v1 anterior: history/lastNotifyAt viram ledger na migração.
    (input.previousSnapshot
      ? {
          deliveries: (input.previousSnapshot.history ?? [])
            .filter((row) => row?.fingerprint && Number.isFinite(row.at))
            .map((row) => ({
              fingerprint: row.fingerprint,
              intent: row.fingerprint.split("|")[0] || null,
              at: row.at,
              source: "js" as const,
            })),
          feedback: [],
          lastNotifyAt: input.previousSnapshot.lastNotifyAt ?? null,
        }
      : null);
  const ledger = mergeMentorNativeLedger(previousLedger, {
    deliveries: jsDeliveries,
    feedback: [],
    lastNotifyAt: input.lastNotifyAt ?? null,
  });

  // Contagem do dia (registro): nunca abaixo do que o ledger já registrou
  // hoje (entrega do worker não reseta ao abrir), nem da conta do JS.
  const deliveredToday = Math.max(
    Math.max(0, Math.round(input.deliveredToday)),
    mentorNativeLedgerDeliveredOn(ledger, today),
    input.previousSnapshot?.deliveredDay === today
      ? Math.max(0, Math.round(input.previousSnapshot.deliveredToday ?? 0))
      : 0,
  );

  return {
    ...base,
    version: 2,
    updatedAt: now,
    pausedUntil: input.pausedUntil,
    // 0 = sem limite (automático/infinito não sobrevive a JSON); número
    // finito positivo é o teto que o aluno configurou explicitamente.
    dailyCap:
      Number.isFinite(input.dailyCap) && input.dailyCap > 0
        ? Math.round(input.dailyCap)
        : 0,
    deliveredToday,
    deliveredDay: today,
    lastNotifyAt: ledger.lastNotifyAt,
    quietWindow,
    preferredHour: mentorNativeHourOutsideQuiet(
      input.preferredHour ?? null,
      quietWindow,
    ),
    tone:
      input.tone === "direto" || input.tone === "acolhedor"
        ? input.tone
        : "padrao",
    address: input.address?.trim() ? input.address.trim() : null,
    ledger,
    intentCooldownUntil: sanitizeIntentCooldownRecord(
      input.intentCooldownUntil ?? input.previousSnapshot?.intentCooldownUntil,
      now,
    ),
    intentCooldownMs: sanitizeIntentCooldownRecord(
      input.intentCooldownMs ?? input.previousSnapshot?.intentCooldownMs,
      0,
    ),
    history: ledger.deliveries
      .filter((row) => row.fingerprint)
      .map((row) => ({
        fingerprint: row.fingerprint!,
        at: row.at,
        intent: row.intent ?? undefined,
        subject: row.subject ?? undefined,
        severityBand: row.severityBand ?? undefined,
        value: row.value ?? undefined,
      }))
      .slice(-50),
    scheduled: (input.scheduled ?? []).filter(
      (row) => row?.intent && Number.isFinite(row.at),
    ),
    deliveryWindows:
      input.deliveryWindows === undefined &&
      input.previousSnapshot?.deliveryWindows === undefined
        ? undefined
        : sanitizeMentorDeliveryWindows(
            input.deliveryWindows === null
              ? []
              : (input.deliveryWindows ??
                  input.previousSnapshot?.deliveryWindows),
            quietWindow,
          ),
    intentControls: (() => {
      const fromSettings = sanitizeMentorIntentControls(input.intentControls);
      const previous = sanitizeMentorIntentControls(
        input.previousSnapshot?.intentControls,
      );
      const merged = { ...fromSettings };
      for (const [intent, control] of Object.entries(previous)) {
        const current = merged[intent];
        if (!current || control.updatedAt > current.updatedAt) {
          merged[intent] = control;
        }
      }
      return merged;
    })(),
    // Fade legado neutralizado: rotina estabilizada não espaça recado,
    // nem pelo snapshot gravado para o worker.
    intentFade: {},
    weeklyPlan: input.weeklyPlan ?? input.previousSnapshot?.weeklyPlan ?? null,
    studyWithoutNotification:
      input.studyWithoutNotification ??
      input.previousSnapshot?.studyWithoutNotification ??
      null,
  };
}

/**
 * Aplica tom/tratamento ao fato nativo. Sem `address` no snapshot, nenhum
 * vocativo (nunca apelido inventado); com address pedido, ele entra como
 * vocativo. Tom acolhedor ganha abertura suave; direto/padrão vão ao fato.
 * Só mexe na moldura: nenhum dado novo é alegado.
 */
export function applyMentorNativeTone(
  fact: string,
  snapshot: Pick<MentorNativeSnapshot, "tone" | "address"> | null | undefined,
): string {
  let text = fact;
  if (snapshot?.tone === "acolhedor") {
    text = `Quando puder: ${decapitalizeKnownStart(text)}`;
  }
  const address = snapshot?.address?.trim();
  if (address) {
    text = `${address}, ${decapitalizeKnownStart(text)}`;
  }
  return text;
}

/** Minúscula inicial só em aberturas conhecidas (nome de tópico fica intacto). */
function decapitalizeKnownStart(text: string): string {
  const starters = [
    "Faltam ",
    "Sua ",
    "Fora ",
    "Nenhuma ",
    "Faz ",
    "Cobertura ",
    "Último ",
    "A nota ",
    "Quando puder: ",
  ];
  for (const starter of starters) {
    if (text.startsWith(starter)) {
      return text.charAt(0).toLowerCase() + text.slice(1);
    }
  }
  return text;
}

/**
 * Sinais recalculados na hora da decisão, com o relógio de agora sobre as
 * datas do snapshot — os 12 intents, com os MESMOS limiares de conteúdo,
 * assuntos, faixas e forças de buildMentorSignalsV2 (mentorProactiveV2).
 * Fingerprint único `intent|assunto|faixa` para registro/dedupe do ciclo;
 * fato entregue pelo JS não esfria o worker nem vice-versa.
 * Espelho fiel em MentorDecision.java (Java revisado à mão, sem JDK local;
 * constantes e limiares travados em tests/mentorCaminhoFechado.test.ts).
 */
export function buildMentorNativeSignals(
  snapshot: MentorNativeSnapshot,
  now: number,
): MentorNativeSignal[] {
  const today = localDayISO(new Date(now));
  const signals: MentorNativeSignal[] = [];
  const daysToExam = snapshot.examDay ? dayDiff(today, snapshot.examDay) : null;
  const push = (
    signal: Omit<MentorNativeSignal, "fingerprint" | "subject"> & {
      subjectRaw?: string;
    },
  ) => {
    const subject = slug(signal.subjectRaw ?? "") || "geral";
    const { subjectRaw: _ignored, ...rest } = signal;
    signals.push({
      ...rest,
      subject,
      fingerprint: mentorStableFingerprint(
        signal.intent,
        subject,
        signal.severityBand,
      ),
    });
  };

  const overdueRows = (snapshot.revisionDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const pending = overdueRows.reduce((sum, row) => sum + row.count, 0);
  if (pending > 0) {
    const oldest = overdueRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    // Lote viável + tópicos prioritários (snapshot); sem lote gravado,
    // deriva do que há: lote limitado e tópicos distintos das linhas.
    const batch = snapshot.revisionBatch;
    const batchToday = Math.max(
      1,
      Math.min(pending, Math.round(batch?.batchToday ?? Math.min(pending, 25))),
    );
    const rowTopics: string[] = [];
    for (const row of overdueRows) {
      const name = row.topic ?? row.discipline;
      if (name && !rowTopics.includes(name)) rowTopics.push(name);
    }
    const topTopics = (
      batch?.topTopics?.filter(Boolean).length
        ? batch.topTopics.filter(Boolean)
        : rowTopics
    ).slice(0, 3);
    const dueTopics = Math.max(
      1,
      Math.round(batch?.dueTopics ?? (rowTopics.length || 1)),
    );
    const topTopic = topTopics[0] ?? oldest.topic;
    const rest = topTopics.filter((name) => name !== topTopic).slice(0, 2);
    const head =
      dueTopics > batchToday
        ? `Lote de hoje: ${plural(batchToday, "revisão", "revisões")} de ${plural(dueTopics, "tópico vencido", "tópicos vencidos")}.`
        : `Lote de hoje: ${plural(batchToday, "revisão vencida", "revisões vencidas")}.`;
    const topicId = batch?.topTopicId ?? oldest.topicId;
    push({
      intent: "revisao_vencida",
      subjectRaw: topTopic ?? oldest.discipline ?? "fila",
      severityBand: mentorRevisaoVencidaBand(pending, overdueDays),
      value: pending,
      strength: mentorRevisaoVencidaStrength(pending, overdueDays),
      fact: `${head}${topTopic ? ` Comece por ${topTopic}${rest.length ? `; depois ${rest.join(" e ")}` : ""}.` : " Comece pela primeira da fila."}`,
      route: topicId ? `/revisions?topicId=${topicId}` : "/revisions",
      label: "Abrir revisões",
    });
  }

  const dueTomorrow = (snapshot.revisionDueDays ?? []).filter(
    (row) => dayDiff(today, row.day) === 1,
  );
  const dueTomorrowCount = dueTomorrow.reduce((sum, row) => sum + row.count, 0);
  if (dueTomorrowCount > 0) {
    const top = dueTomorrow[0];
    push({
      intent: "revisao_vencendo",
      subjectRaw: top.topic ?? top.discipline ?? "fila",
      severityBand: mentorRevisaoVencendoBand(dueTomorrowCount),
      value: dueTomorrowCount,
      strength: 0.5,
      fact: top.topic
        ? `${top.topic} vence amanhã (${plural(dueTomorrowCount, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
        : `${plural(dueTomorrowCount, "revisão vence", "revisões vencem")} amanhã.`,
      route: top.topicId ? `/revisions?topicId=${top.topicId}` : "/revisions",
      label: "Revisar agora",
    });
  }

  if (daysToExam != null && daysToExam >= 0 && daysToExam <= 60) {
    const weak = snapshot.weakDiscipline;
    push({
      intent: "prova_proxima",
      subjectRaw: weak?.name ?? "prova",
      severityBand: mentorProvaProximaBand(daysToExam),
      value: daysToExam,
      strength: daysToExam <= 7 ? 0.95 : daysToExam <= 30 ? 0.75 : 0.55,
      fact:
        weak && weak.accuracy != null
          ? `Faltam ${plural(daysToExam, "dia", "dias")} para a prova. ${weak.name} é o ponto mais fraco, com ${weak.accuracy}% de acerto.`
          : `Faltam ${plural(daysToExam, "dia", "dias")} para a prova.`,
      route: "/revisions",
      label: "Revisar o vencido",
    });
  }

  const pattern = snapshot.errorPattern;
  const patternPlace =
    pattern && pattern.count >= 2
      ? (pattern.topic ?? pattern.discipline)
      : undefined;
  if (pattern && patternPlace) {
    push({
      intent: "erro_recorrente",
      subjectRaw: patternPlace,
      severityBand: mentorErroRecorrenteBand(pattern.count),
      value: pattern.count,
      strength: mentorErroRecorrenteStrength(pattern.count),
      fact: `${patternPlace} de novo: ${plural(pattern.count, "erro", "erros")} recentes no mesmo ponto.`,
      route: pattern.topicId
        ? `/question-session?topicId=${pattern.topicId}&topicName=${encodeURIComponent(patternPlace)}`
        : "/question-errors",
      label: "Treinar esse tópico",
    });
  }

  const retestRows = (snapshot.retestDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const retestDue = retestRows.reduce((sum, row) => sum + row.count, 0);
  if (retestDue > 0) {
    const oldest = retestRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    const place = oldest.topic ?? oldest.discipline;
    push({
      intent: "erro_reteste",
      subjectRaw: place ?? "caderno",
      severityBand: mentorErroRetesteBand(retestDue, overdueDays),
      value: retestDue,
      strength: mentorErroRetesteStrength(retestDue, overdueDays),
      fact: place
        ? `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")}, o mais antigo é de ${place}. Refaça essa questão e marque se acertou.`
        : `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")} no caderno. Refaça o mais antigo e marque se acertou.`,
      route: oldest.errorId
        ? `/question-errors?errorId=${oldest.errorId}`
        : "/question-errors",
      label: "Refazer o erro",
    });
  }

  const lastStudyDay = snapshot.lastStudyDay;
  const studiedToday = lastStudyDay === today;
  const streakAlive =
    lastStudyDay != null &&
    (studiedToday || dayDiff(lastStudyDay, today) === 1);
  if (streakAlive && snapshot.streakCurrent >= 3 && !studiedToday) {
    push({
      intent: "sequencia_risco",
      subjectRaw: "sequencia",
      severityBand: mentorSequenciaRiscoBand(snapshot.streakCurrent),
      value: snapshot.streakCurrent,
      strength: mentorSequenciaRiscoStrength(snapshot.streakCurrent),
      fact: `Sua sequência está em ${plural(snapshot.streakCurrent, "dia", "dias")} e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.`,
      route: "/revisions",
      label: "Manter a sequência",
    });
  }

  if (lastStudyDay && !studiedToday) {
    const daysWithout = dayDiff(lastStudyDay, today);
    if (daysWithout >= MENTOR_DIAS_PARADO_MIN) {
      const where = snapshot.diasParadoSubject ?? undefined;
      push({
        intent: "dias_parado",
        subjectRaw: where ?? "ritmo",
        severityBand: mentorDiasParadoBand(daysWithout),
        value: daysWithout,
        strength: mentorDiasParadoStrength(daysWithout),
        fact: where
          ? `Fora há ${plural(daysWithout, "dia", "dias")} e ${where} segue esperando.`
          : `Fora há ${plural(daysWithout, "dia", "dias")}. Uma revisão curta hoje já recoloca o ritmo.`,
        route: "/revisions",
        label: "Voltar com uma revisão",
      });
    }
  }

  const tempo = snapshot.tempoMateria;
  if (
    tempo &&
    tempo.name &&
    tempo.minutes >= 90 &&
    tempo.accuracy != null &&
    tempo.accuracy <= 60
  ) {
    push({
      intent: "tempo_materia",
      subjectRaw: tempo.name,
      severityBand: mentorTempoMateriaBand(tempo.accuracy),
      value: tempo.minutes,
      strength: Math.min(
        0.68,
        0.48 + tempo.minutes / 1200 + (60 - tempo.accuracy) / 200,
      ),
      fact: `${tempo.name} levou ${plural(tempo.minutes, "minuto", "minutos")} e o acerto está em ${tempo.accuracy}%. Tempo ali não é o gargalo; revisar onde o erro se repete rende mais.`,
      route: "/question-errors",
      label: "Revisar os erros",
    });
  }

  const mock = snapshot.mockExam;
  const mockWeakOrBelow = Boolean(
    mock &&
      Number.isFinite(mock.scorePct) &&
      ((mock.cutoffPct != null && mock.scorePct < mock.cutoffPct) ||
        (mock.weakestDiscipline &&
          mock.weakestAccuracy != null &&
          mock.weakestAccuracy <= 50)),
  );
  if (!mockWeakOrBelow && snapshot.mockAbandoned) {
    const abandoned = snapshot.mockAbandoned;
    const days = abandoned.lastDay
      ? Math.max(0, dayDiff(abandoned.lastDay, today))
      : null;
    const name = abandoned.name?.trim();
    push({
      intent: "simulado",
      subjectRaw: name ?? "simulado",
      severityBand: "alta",
      value: days ?? 0,
      strength: 0.66,
      fact: abandoned.abandoned
        ? `O simulado${name ? ` ${name}` : ""} ficou aberto sem conclusão${days != null && days > 0 ? ` há ${plural(days, "dia", "dias")}` : ""}. Retome ele ou feche com o que já respondeu.`
        : `O último simulado${name ? ` (${name})` : ""} foi entregue em branco${days != null && days > 0 ? ` há ${plural(days, "dia", "dias")}` : ""}. Um simulado curto respondido vale mais que esse registro vazio.`,
      route: "/mock-exams",
      label: "Abrir simulados",
    });
  }
  if (mock && Number.isFinite(mock.scorePct)) {
    const below = mock.cutoffPct != null && mock.scorePct < mock.cutoffPct;
    const weakBlock =
      Boolean(mock.weakestDiscipline) &&
      mock.weakestAccuracy != null &&
      mock.weakestAccuracy <= 50;
    if (below || weakBlock) {
      const gap = below ? mock.cutoffPct! - mock.scorePct : 0;
      push({
        intent: "simulado",
        subjectRaw: mock.weakestDiscipline ?? "simulado",
        severityBand: mentorSimuladoBand({
          below,
          gap,
          weakestAccuracy: mock.weakestAccuracy,
        }),
        value: mock.scorePct,
        strength: below ? Math.min(0.92, 0.65 + gap / 60) : 0.6,
        fact: below
          ? `Último simulado em ${mock.scorePct}%, abaixo da meta de ${mock.cutoffPct}%.${mock.weakestDiscipline ? ` ${mock.weakestDiscipline} foi o bloco mais fraco.` : ""}`
          : `${mock.weakestDiscipline} foi o bloco mais fraco do último simulado, com ${mock.weakestAccuracy}% de acerto.`,
        route: "/mock-exams",
        label: "Abrir simulados",
      });
    }
  }

  const essay = snapshot.essayTraining;
  let discursivaApplies = false;
  if (essay) {
    const daysSinceLast = essay.lastDay
      ? Math.max(0, dayDiff(essay.lastDay, today))
      : null;
    const falling = essay.trendDelta != null && essay.trendDelta <= -0.5;
    const relevant =
      Boolean(essay.editalHasDiscursiva) ||
      (daysToExam != null && daysToExam >= 0 && daysToExam <= 90);
    // Histórico parado fala sem prova/edital; nunca treinou exige relevância.
    const stale =
      essay.count > 0
        ? daysSinceLast != null && daysSinceLast >= 14
        : relevant;
    discursivaApplies = falling || stale;
    if (discursivaApplies) {
      const fact = falling
        ? `A nota da discursiva caiu na última correção.${essay.weakestCriterion ? ` ${essay.weakestCriterion} é o critério mais fraco.` : ""}`
        : essay.count === 0
          ? "Nenhuma discursiva treinada ainda e ela está no seu caminho."
          : daysSinceLast != null
            ? `Faz ${plural(daysSinceLast, "dia", "dias")} sem discursiva.`
            : null;
      if (fact) {
        push({
          intent: "discursiva",
          subjectRaw: essay.weakestCriterion ?? "discursiva",
          severityBand: mentorDiscursivaBand({
            falling,
            count: essay.count,
            daysSinceLast,
          }),
          value: daysSinceLast ?? essay.count,
          strength: falling ? 0.68 : 0.58,
          fact,
          route: "/question-session",
          label: "Treinar discursiva",
        });
      } else {
        discursivaApplies = false;
      }
    }
  }

  void discursivaApplies;
  const essays = Math.max(0, Math.round(snapshot.essays ?? 0));
  const redacaoStaleDays = snapshot.redacaoLastDay
    ? Math.max(0, dayDiff(snapshot.redacaoLastDay, today))
    : null;
  if (
    essays > 0 &&
    ((daysToExam != null && daysToExam >= 0 && daysToExam <= 60) ||
      (redacaoStaleDays != null && redacaoStaleDays >= 14))
  ) {
    push({
      intent: "redacao",
      subjectRaw: "redacao",
      severityBand: mentorRedacaoBand(daysToExam ?? 90),
      value: essays,
      strength:
        daysToExam != null && daysToExam <= 14
          ? 0.66
          : daysToExam != null && daysToExam <= 30
            ? 0.56
            : 0.52,
      fact:
        redacaoStaleDays != null && redacaoStaleDays >= 14
          ? `Faz ${plural(redacaoStaleDays, "dia", "dias")} sem redação${daysToExam != null && daysToExam >= 0 ? ` e faltam ${plural(daysToExam, "dia", "dias")} para a prova` : ""}. Reescrever a última ensina mais que uma nova.`
          : `${plural(essays, "redação entregue", "redações entregues")}${daysToExam != null && daysToExam >= 0 ? ` e faltam ${plural(daysToExam, "dia", "dias")} para a prova` : ""}. A reescrita da última ensina mais que uma nova.`,
      route: "/question-session",
      label: "Reescrever a última",
    });
  }

  const edital = snapshot.editalCoverage;
  if (
    edital &&
    (daysToExam == null || daysToExam >= 0) &&
    edital.coveragePercent < 60
  ) {
    const where = edital.emptyBlock ?? edital.topPriority;
    push({
      intent: "edital_cobertura",
      subjectRaw: where ?? "edital",
      severityBand: mentorEditalCoberturaBand(edital.coveragePercent),
      value: edital.coveragePercent,
      strength:
        daysToExam != null && daysToExam <= 14
          ? 0.9
          : daysToExam != null && daysToExam <= 30
            ? 0.78
            : 0.62,
      fact: `Cobertura do edital em ${edital.coveragePercent}%${daysToExam != null && daysToExam >= 0 ? ` a ${plural(daysToExam, "dia", "dias")} da prova` : ""}.${where ? ` Comece por ${where}.` : ""}`,
      route: "/edital",
      label: "Abrir o edital",
    });
  }

  if (
    snapshot.hasStudyData &&
    (snapshot.examRegistered === false || snapshot.editalRegistered === false)
  ) {
    const missingExam = snapshot.examRegistered === false;
    const missingEdital = snapshot.editalRegistered === false;
    push({
      intent: "sem_prova_edital",
      subjectRaw:
        missingExam && missingEdital ? "prova-edital" : missingExam ? "prova" : "edital",
      severityBand: "media",
      value: (missingExam ? 1 : 0) + (missingEdital ? 1 : 0),
      strength: 0.54,
      fact:
        missingExam && missingEdital
          ? "Você já tem estudo registrado, mas nenhuma prova futura nem edital cadastrados. Sem isso eu não consigo medir cobertura nem proximidade: cadastre o concurso e o edital."
          : missingExam
            ? "Você já tem estudo registrado, mas nenhuma prova futura cadastrada. Sem a data eu não consigo medir proximidade: cadastre o concurso."
            : "Você já tem estudo registrado, mas nenhum edital cadastrado. Sem ele eu não consigo medir cobertura: cadastre o edital do concurso.",
      route: "/profile",
      label: "Cadastrar prova e edital",
    });
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

/** Histórico de novidade: ledger (fonte única) + espelho, com dedupe. */
function effectiveHistory(
  snapshot: MentorNativeSnapshot,
): MentorDeliveredFact[] {
  const seen = new Set<string>();
  const rows: MentorDeliveredFact[] = [];
  for (const row of [
    ...mentorNativeLedgerHistory(snapshot.ledger),
    ...(snapshot.history ?? []),
  ]) {
    if (!row?.fingerprint || !Number.isFinite(row.at)) continue;
    const key = `${row.fingerprint}|${row.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      fingerprint: row.fingerprint,
      at: row.at,
      intent: row.intent ?? undefined,
      subject: row.subject ?? undefined,
      severityBand: row.severityBand ?? undefined,
      value: row.value ?? undefined,
    });
  }
  return rows;
}

/** Contagem do dia (registro): ledger + espelhos legados como piso. */
function sharedBudget(snapshot: MentorNativeSnapshot, now: number) {
  const today = localDayISO(new Date(now));
  const deliveredToday = Math.max(
    snapshot.deliveredDay === today ? snapshot.deliveredToday : 0,
    mentorNativeLedgerDeliveredOn(snapshot.ledger, today),
  );
  const lastNotifyAt = Math.max(
    snapshot.lastNotifyAt ?? 0,
    snapshot.ledger?.lastNotifyAt ?? 0,
    ...effectiveHistory(snapshot).map((row) => row.at),
    0,
  );
  return { today, deliveredToday, lastNotifyAt };
}

/** Teto que cala: só número finito e positivo (escolha explícita). */
function explicitDailyCap(snapshot: MentorNativeSnapshot): number | null {
  return Number.isFinite(snapshot.dailyCap) && snapshot.dailyCap > 0
    ? Math.round(snapshot.dailyCap)
    : null;
}

function skip(
  now: number,
  reason: MentorNativeReasonCode,
  signal?: MentorNativeSignal | null,
): MentorNativeDecision {
  return {
    at: now,
    action: "skip",
    reason,
    intent: signal?.intent ?? null,
    fingerprint: signal?.fingerprint ?? null,
    fact: signal?.fact ?? null,
    route: signal?.route ?? null,
    label: signal?.label ?? null,
    subject: signal?.subject ?? null,
    severityBand: signal?.severityBand ?? null,
    value: signal?.value ?? null,
    delivered: false,
  };
}

function fromSignal(
  now: number,
  action: "notify" | "swap" | "deliver",
  reason: MentorNativeReasonCode,
  signal: MentorNativeSignal,
  snapshot: MentorNativeSnapshot,
): MentorNativeDecision {
  const explanation = mentorWhyNow({
    intent: signal.intent,
    fact: signal.fact,
    severityBand: signal.severityBand,
  });
  return {
    at: now,
    action,
    reason,
    intent: signal.intent,
    fingerprint: signal.fingerprint,
    fact: applyMentorNativeTone(signal.fact, snapshot),
    route: signal.route,
    label: signal.label,
    subject: signal.subject,
    severityBand: signal.severityBand,
    value: signal.value,
    whyNow: explanation.whyNow,
    source: explanation.source,
  };
}

/**
 * Controle explícito do aluno: só intenção pausada cala. "Menos disso" é
 * preferência registrada e fade/rotina não espaça — nenhum dos dois é
 * portão, mesmo gravado por versão antiga no snapshot.
 */
function intentPaused(snapshot: MentorNativeSnapshot, intent: string): boolean {
  return snapshot.intentControls?.[intent]?.mode === "pausado";
}

/**
 * A decisão do worker/alarm nativo. Sem silêncio noturno, sem cooldown,
 * sem teto padrão, sem janela, sem espaçamento e sem hora preferida
 * segurando: fala a hora que quiser e quanto quiser.
 * - `periodic`: notifica, em rodízio por menor recência de entrega no
 *   ledger, um sinal vivo não pausado pelo aluno (força desempata). Só calam pausa (tudo/intenção), teto diário que
 *   o aluno configurou, snapshot ausente/velho/v1 (dado não confiável
 *   para fato novo) e nenhum sinal com dado.
 * - `scheduled`: revalida o recado que ia disparar; motivo morto cala,
 *   sinal bem mais forte troca texto/rota, senão entrega o original —
 *   mesmo fato já entregue antes entrega igual. Intent desconhecido,
 *   snapshot v1/ausente/velho fazem passthrough (entrega o original,
 *   fact=null): desconhecimento nunca é motivo morto. Pausa e teto
 *   explícito valem também no passthrough; recado agendado vencido há
 *   mais de 45 min é suprimido por validade, não por quantidade.
 */
export function decideMentorNative(input: {
  snapshot: MentorNativeSnapshot | null | undefined;
  now: number;
  mode: "periodic" | "scheduled";
  scheduledIntent?: string | null;
  scheduledFingerprint?: string | null;
  scheduledAt?: number | null;
}): MentorNativeDecision {
  const now = input.now;
  const snapshot = input.snapshot;

  // Teto só o explícito; 0/ausente/infinito = sem limite.
  const capBlock = (): MentorNativeDecision | null => {
    if (!snapshot) return null;
    const cap = explicitDailyCap(snapshot);
    if (cap == null) return null;
    const { deliveredToday } = sharedBudget(snapshot, now);
    return deliveredToday >= cap ? skip(now, "teto_atingido") : null;
  };

  if (input.mode === "scheduled") {
    if (snapshot?.pausedUntil != null && snapshot.pausedUntil > now)
      return skip(now, "pausado");
    if (
      input.scheduledAt != null &&
      Number.isFinite(input.scheduledAt) &&
      now - input.scheduledAt > 45 * 60 * 1000
    ) {
      return skip(now, "expirado_suprimido");
    }
    if (
      snapshot &&
      input.scheduledIntent &&
      intentPaused(snapshot, input.scheduledIntent)
    ) {
      return skip(now, "intencao_pausada");
    }
    const passthrough = (
      reason: MentorNativeReasonCode,
    ): MentorNativeDecision => ({
      at: now,
      action: "deliver",
      reason,
      intent: input.scheduledIntent ?? null,
      fingerprint: input.scheduledFingerprint ?? null,
      fact: null,
      route: null,
      label: null,
    });
    if (!snapshot) return passthrough("sem_snapshot_passthrough");
    if (snapshot.version === 1)
      return capBlock() ?? passthrough("snapshot_v1_passthrough");
    if (
      !(snapshot.updatedAt > 0) ||
      now - snapshot.updatedAt > MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS
    )
      return capBlock() ?? passthrough("snapshot_velho_passthrough");
    if (!isMentorNativeIntent(input.scheduledIntent))
      return capBlock() ?? passthrough("intent_desconhecido_passthrough");

    const signals = buildMentorNativeSignals(snapshot, now);
    const current = signals.find(
      (signal) => signal.intent === input.scheduledIntent,
    );
    if (!current) return skip(now, "motivo_morto");
    const block = capBlock();
    if (block) return { ...block, intent: current.intent };
    const strongest = signals.find(
      (signal) =>
        signal.intent !== current.intent &&
        !intentPaused(snapshot, signal.intent),
    );
    if (strongest) {
      // Slot planejado entrega o próprio intent: swap só com piora
      // material contra a última entrega do candidato no ledger
      // (agendado conta igual) ou fato crítico nunca entregue.
      const previous = effectiveHistory(snapshot)
        .filter(
          (row) =>
            (row.intent ?? parseMentorFingerprint(row.fingerprint).intent) ===
            strongest.intent,
        )
        .sort((a, b) => b.at - a.at)[0];
      const materialWorsening = Boolean(
        previous && isMentorMaterialWorsening(previous, strongest),
      );
      const criticalNew =
        !previous && strongest.severityBand === "critica";
      if (
        (materialWorsening || criticalNew) &&
        mentorSwapAllowed(current, strongest, { materialWorsening: true })
      ) {
        return fromSignal(now, "swap", "sinal_mais_forte", strongest, snapshot);
      }
    }
    return fromSignal(now, "deliver", "motivo_vivo", current, snapshot);
  }

  // Periodic.
  if (!snapshot) return skip(now, "sem_snapshot");
  if (snapshot.pausedUntil != null && snapshot.pausedUntil > now)
    return skip(now, "pausado");
  if (snapshot.version === 1) return skip(now, "snapshot_v1");
  if (
    !(snapshot.updatedAt > 0) ||
    now - snapshot.updatedAt > MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS
  )
    return skip(now, "snapshot_velho");
  const block = capBlock();
  if (block) return block;

  const signals = buildMentorNativeSignals(snapshot, now);
  const available = signals.filter(
    (signal) => !intentPaused(snapshot, signal.intent),
  );
  if (available.length === 0) {
    return skip(
      now,
      signals.length > 0 ? "intencao_pausada" : "sem_sinal",
      signals[0] ?? null,
    );
  }
  // Rodízio com memória: fala quem está há mais tempo sem falar no
  // ledger único (worker + agendado + JS). Argmax puro fazia
  // revisao_vencida ganhar todo ciclo de 30 min para sempre. Com N
  // vivos cada um fala antes de repetir; com 1, repete todo ciclo.
  const chosen =
    pickMentorSignalByRecency(available, effectiveHistory(snapshot)) ??
    available[0];
  return fromSignal(now, "notify", "fato_novo", chosen, snapshot);
}

export interface MentorProactiveConfig {
  deliveryWindows: MentorDeliveryWindow[];
  intentControls: Record<string, MentorIntentControl>;
  weeklyPlan: MentorNativeSnapshot["weeklyPlan"];
  intentFade: Record<string, MentorIntentFade>;
  studyWithoutNotification: NonNullable<
    MentorNativeSnapshot["studyWithoutNotification"]
  >;
  studyDaysLast7: number;
}

export function buildMentorProactiveConfig(input: {
  settings: Record<string, any> | null | undefined;
  studyDays: string[];
  notificationDays: string[];
  today: string;
  /** Legado: silêncio gravado é ignorado. */
  quietWindow?: MentorNativeQuietWindow | null;
}): MentorProactiveConfig {
  const settings = input.settings ?? {};
  const deliveryWindows = sanitizeMentorDeliveryWindows(
    settings.mentorDeliveryWindows,
    input.quietWindow,
  );
  const intentControls = sanitizeMentorIntentControls(
    settings.mentorIntentControls,
  );
  const weeklyPlan = sanitizeMentorWeeklyPlan(settings.mentorWeeklyPlan);
  const intents = [
    ...MENTOR_NATIVE_INTENTS,
    "progresso",
    "retorno_pausa",
    "vespera_prova",
    "dia_prova",
    "pos_simulado",
    "meta_semanal",
    "checkin_semanal",
  ];
  const intentFade: Record<string, MentorIntentFade> = {};
  for (const intent of intents) {
    intentFade[intent] = mentorIntentFade({
      intent,
      studyDays: input.studyDays,
      today: input.today,
    });
  }
  const study = mentorStudyWithoutNotification({
    studyDays: input.studyDays,
    notificationDays: input.notificationDays,
    today: input.today,
    windowDays: 28,
  });
  return {
    deliveryWindows,
    intentControls,
    weeklyPlan,
    intentFade,
    studyWithoutNotification: {
      studiedDays: study.studiedDays,
      studiedWithoutNotificationDays: study.studiedWithoutNotificationDays,
      ratioWithoutNotification: study.ratioWithoutNotification,
      windowDays: 28,
    },
    studyDaysLast7: intentFade.revisao_vencida?.studiedLast7 ?? 0,
  };
}
