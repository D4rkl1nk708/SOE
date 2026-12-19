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
 *    por matéria, redações), pausa, teto, janela de silêncio noturno,
 *    tom/forma de tratamento e o ledger único de entregas/feedback.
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
 *    do worker nem reseta teto/espaçamento/novidade. Feedback do worker
 *    (entregue/aberto/dispensado) também entra no ledger para o JS importar
 *    ao abrir (`MentorBeat.getLedger` / retorno de `setSnapshot`).
 * 4. Silêncio noturno: janela configurável (padrão 22h–7h) respeitada pelo
 *    worker periódico e pelo recado proativo agendado; `preferredHour`
 *    dentro da janela é empurrado para a borda mais próxima. Follow-up
 *    pedido no chat nunca passa por aqui.
 * 5. Toda decisão grava log persistido com código de motivo estável
 *    (`MENTOR_NATIVE_REASON_LABELS` traduz para o status).
 *
 * Fingerprints são estáveis sem relógio: identificam o fato (intent +
 * assunto + valor/dia do fato), não "quantos dias faltam hoje" — senão a
 * novidade de 48h resetava todo dia. O texto do fato pode citar o relógio
 * (dias restantes), o fingerprint não.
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
import { MENTOR_NOVELTY_WINDOW_MS } from "./mentorProactiveV2";
import { dueQuestionErrorRetests } from "./errorNotebook";

export const MENTOR_NATIVE_DECISION_PERIOD_MS = 30 * 60 * 1000;
export const MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Espaçamento mínimo entre notificações periódicas nativas. */
export const MENTOR_NATIVE_MIN_GAP_MS = 4 * 60 * 60 * 1000;

/**
 * Os 12 intents que o snapshot sabe revalidar (espelho de MENTOR_INTENTS em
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
  mentorNativeInQuietWindow,
  sanitizeMentorNativeQuietWindow,
  type MentorNativeQuietWindow,
} from "./mentorQuiet";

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
  topicId?: number;
  errorId?: number;
}

/** Entrega registrada no ledger único (worker, agendado ou JS). */
export interface MentorNativeLedgerDelivery {
  fingerprint: string | null;
  intent: string | null;
  at: number;
  source: "worker" | "scheduled" | "js";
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
 * Ledger único e durável de entregas/feedback. É a fonte compartilhada de
 * teto do dia, espaçamento e novidade entre JS e worker: snapshot novo faz
 * merge, nunca sobrescreve.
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
    if (deliveryKeys.has(key)) continue;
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

/** Entregas do ledger num dia local (conta do teto compartilhada). */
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
): Array<{
  type: "opened" | "dismissed" | "ignored" | "snoozed";
  at: string;
  intent: string | null;
  hour: number;
}> {
  return sanitizeLedger(ledger)
    .feedback.filter(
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
}

export interface MentorNativeSnapshot {
  /** v2: 12 intents + ledger + silêncio/tom. v1 gravado é aceito na leitura. */
  version: 1 | 2;
  updatedAt: number;
  pausedUntil: number | null;
  dailyCap: number;
  /** Espelho do ledger (compatibilidade): entregas de hoje segundo o ledger/JS. */
  deliveredToday: number;
  deliveredDay: string;
  /** Espelho do ledger: última notificação (espaçamento). */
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
  /** Matéria com mais tempo registrado (intent tempo_materia). */
  tempoMateria: { name: string; minutes: number; totalMinutes: number } | null;
  /** Redações entregues (intent redacao). */
  essays: number;
  /** Janela de silêncio noturno; null = desligada pelo dono. */
  quietWindow: MentorNativeQuietWindow | null;
  /** Hora preferida aprendida, já empurrada para fora do silêncio. */
  preferredHour: number | null;
  /** Tom aprendido do feedback; o texto nativo respeita. */
  tone: MentorNativeTone;
  /**
   * Forma de tratamento pedida explicitamente pelo aluno, ou null.
   * Null = sem vocativo: o nativo nunca inventa apelido/título.
   */
  address: string | null;
  /** Ledger único de entregas/feedback (teto/gap/novidade compartilhados). */
  ledger: MentorNativeLedger;
  /** Espelho do ledger: fingerprints entregues (novidade de 48h). */
  history: Array<{ fingerprint: string; at: number }>;
  /** Recados pré-gerados ainda pendentes no aparelho. */
  scheduled: Array<{ intent: string; fingerprint?: string | null; at: number }>;
}

export interface MentorNativeSignal {
  intent: MentorNativeIntent;
  fingerprint: string;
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
  | "snapshot_velho_passthrough";

/** Tradução dos códigos de motivo para o status (nunca mostrar código cru). */
export const MENTOR_NATIVE_REASON_LABELS: Record<
  MentorNativeReasonCode,
  string
> = {
  fato_novo: "fato novo, notificou",
  motivo_vivo: "motivo continua vivo, entregou",
  sinal_mais_forte: "trocou pelo fato mais forte",
  motivo_morto: "motivo morreu (já estudou/resolveu), calou",
  sem_novidade_fato: "mesmo fato já entregue na janela, calou",
  sem_sinal: "nenhum sinal com dado, calou",
  sem_snapshot: "sem snapshot gravado, calou",
  snapshot_velho: "snapshot velho demais para fato novo, calou",
  pausado: "pausa ativa, calou",
  teto_atingido: "teto do dia atingido, calou",
  espacamento: "espaçamento mínimo entre recados, calou",
  recado_agendado_iminente: "recado agendado iminente, não duplicou",
  silencio_noturno: "janela de silêncio noturno, calou",
  intent_desconhecido_passthrough:
    "tipo de recado que o nativo não conhece: entregou o original",
  sem_snapshot_passthrough: "sem snapshot para revalidar: entregou o original",
  snapshot_velho_passthrough:
    "snapshot velho não prova motivo morto: entregou o original",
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
  }>;
  disciplines?: Array<{ id?: number; name?: string | null }>;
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
> {
  const now = input.now ?? Date.now();
  const today = localDayISO(new Date(now));
  const horizon = addLocalDays(today, 14);
  const topicName = (id?: number | null) =>
    (input.topics ?? []).find((row) => row.id === id)?.name ?? undefined;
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
  const topMinutes = minutesRows[0];

  return {
    version: 2,
    updatedAt: now,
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
    tempoMateria: topMinutes
      ? {
          name: topMinutes.name,
          minutes: Math.round(topMinutes.minutes),
          totalMinutes: Math.round(
            minutesRows.reduce((sum, row) => sum + (row.minutes ?? 0), 0),
          ),
        }
      : null,
    essays: Math.max(0, Math.round(data.essays ?? 0)),
  };
}

export function finalizeMentorNativeSnapshot(
  base: ReturnType<typeof buildMentorNativeSnapshotBase>,
  input: {
    pausedUntil: number | null;
    dailyCap: number;
    deliveredToday: number;
    history?: Array<{ fingerprint: string; at: number }>;
    scheduled?: MentorNativeSnapshot["scheduled"];
    lastNotifyAt?: number | null;
    now?: number;
    /** Janela de silêncio das settings; ausente = padrão 22h–7h, null = desligada. */
    quietWindow?: MentorNativeQuietWindow | null;
    /** Hora preferida aprendida; dentro do silêncio é empurrada para fora. */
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
      intent: row.fingerprint.split("|")[0] || null,
      at: row.at,
      source: "js" as const,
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

  // Teto compartilhado: nunca abaixo do que o ledger já registrou hoje
  // (entrega do worker não reseta ao abrir), nunca abaixo da conta do JS.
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
    dailyCap: Math.max(0, Math.round(input.dailyCap)),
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
    history: ledger.deliveries
      .filter((row) => row.fingerprint)
      .map((row) => ({ fingerprint: row.fingerprint!, at: row.at }))
      .slice(-50),
    scheduled: (input.scheduled ?? []).filter(
      (row) => row?.intent && Number.isFinite(row.at),
    ),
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
 * datas do snapshot — os 12 intents. Espelho fiel em MentorDecision.java;
 * paridade documentada nos dois arquivos (Java revisado à mão, sem JDK
 * local) e travada por casos em tests/mentorNativeV21.test.ts.
 *
 * Gates de simulado/discursiva/edital espelham mentorMockSignalApplies /
 * mentorEssaySignalApplies / mentorEditalSignalApplies (mentorPolicy.ts),
 * recalculados com daysToExam/daysSinceLast derivados das datas guardadas.
 */
export function buildMentorNativeSignals(
  snapshot: MentorNativeSnapshot,
  now: number,
): MentorNativeSignal[] {
  const today = localDayISO(new Date(now));
  const signals: MentorNativeSignal[] = [];
  const daysToExam = snapshot.examDay ? dayDiff(today, snapshot.examDay) : null;

  const overdueRows = (snapshot.revisionDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const pending = overdueRows.reduce((sum, row) => sum + row.count, 0);
  if (pending > 0) {
    const oldest = overdueRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    signals.push({
      intent: "revisao_vencida",
      // Sem overdueDays: atraso cresce com o relógio e resetava a novidade.
      fingerprint: `revisao_vencida|${slug(oldest.topic ?? "fila")}|${pending}`,
      strength: Math.min(1, 0.55 + pending / 40 + overdueDays / 30),
      fact: oldest.topic
        ? `${plural(pending, "revisão vencida", "revisões vencidas")}, a mais antiga é ${oldest.topic}${overdueDays > 0 ? `, há ${plural(overdueDays, "dia", "dias")}` : ""}.`
        : `${plural(pending, "revisão vencida", "revisões vencidas")} na fila.`,
      route: oldest.topicId
        ? `/revisions?topicId=${oldest.topicId}`
        : "/revisions",
      label: "Abrir revisões",
    });
  }

  const dueTomorrow = (snapshot.revisionDueDays ?? []).filter(
    (row) => dayDiff(today, row.day) === 1,
  );
  const dueTomorrowCount = dueTomorrow.reduce((sum, row) => sum + row.count, 0);
  if (dueTomorrowCount > 0) {
    const top = dueTomorrow[0];
    signals.push({
      intent: "revisao_vencendo",
      fingerprint: `revisao_vencendo|${slug(top.topic ?? "fila")}|${dueTomorrowCount}|1`,
      strength: 0.5,
      fact: top.topic
        ? `${top.topic} vence amanhã (${plural(dueTomorrowCount, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
        : `${plural(dueTomorrowCount, "revisão vence", "revisões vencem")} amanhã.`,
      route: top.topicId ? `/revisions?topicId=${top.topicId}` : "/revisions",
      label: "Revisar agora",
    });
  }

  if (snapshot.examDay && daysToExam != null) {
    if (daysToExam >= 0 && daysToExam <= 60) {
      const weak = snapshot.weakDiscipline;
      signals.push({
        intent: "prova_proxima",
        // examDay (dia do fato), não daysToExam (relógio).
        fingerprint: `prova_proxima|${snapshot.examDay}|${slug(weak?.name ?? "")}`,
        strength: daysToExam <= 7 ? 0.95 : daysToExam <= 30 ? 0.75 : 0.55,
        fact:
          weak && weak.accuracy != null
            ? `Faltam ${plural(daysToExam, "dia", "dias")} para a prova. ${weak.name} é o ponto mais fraco, com ${weak.accuracy}% de acerto.`
            : `Faltam ${plural(daysToExam, "dia", "dias")} para a prova.`,
        route: "/revisions",
        label: "Revisar o vencido",
      });
    }
  }

  const retestRows = (snapshot.retestDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const retestDue = retestRows.reduce((sum, row) => sum + row.count, 0);
  if (retestDue > 0) {
    const oldest = retestRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    signals.push({
      intent: "erro_reteste",
      fingerprint: `erro_reteste|${slug(oldest.topic ?? "caderno")}|${retestDue}|${oldest.errorId ?? ""}`,
      strength: Math.min(0.9, 0.55 + retestDue / 20 + overdueDays / 60),
      fact: oldest.topic
        ? `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")}, o mais antigo é de ${oldest.topic}. Refaça essa questão e marque se acertou.`
        : `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")} no caderno. Refaça o mais antigo e marque se acertou.`,
      route: oldest.errorId
        ? `/question-errors?errorId=${oldest.errorId}`
        : "/question-errors",
      label: "Refazer o erro",
    });
  }

  const pattern = snapshot.errorPattern;
  if (pattern && pattern.count >= 2 && (pattern.topic || pattern.discipline)) {
    const place = pattern.topic ?? pattern.discipline!;
    signals.push({
      intent: "erro_recorrente",
      fingerprint: `erro_recorrente|${slug(place)}|${pattern.count}`,
      strength: Math.min(0.9, 0.45 + pattern.count / 12),
      fact: `${place} de novo: ${plural(pattern.count, "erro", "erros")} recentes no mesmo ponto.`,
      route: pattern.topicId
        ? `/question-session?topicId=${pattern.topicId}&topicName=${encodeURIComponent(place)}`
        : "/question-errors",
      label: "Treinar esse tópico",
    });
  }

  const lastStudyDay = snapshot.lastStudyDay;
  const studiedToday = lastStudyDay === today;
  const streakAlive =
    lastStudyDay != null &&
    (studiedToday || dayDiff(lastStudyDay, today) === 1);
  if (streakAlive && snapshot.streakCurrent >= 3 && !studiedToday) {
    signals.push({
      intent: "sequencia_risco",
      fingerprint: `sequencia_risco|${snapshot.streakCurrent}`,
      strength: Math.min(0.85, 0.5 + snapshot.streakCurrent / 40),
      fact: `Sua sequência está em ${plural(snapshot.streakCurrent, "dia", "dias")} e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.`,
      route: "/revisions",
      label: "Manter a sequência",
    });
  }

  if (lastStudyDay && !studiedToday) {
    const daysWithout = dayDiff(lastStudyDay, today);
    if (daysWithout > 0) {
      const where = overdueRows[0]?.topic ?? pattern?.topic;
      signals.push({
        intent: "dias_parado",
        // lastStudyDay (dia do fato), não daysWithout (relógio).
        fingerprint: `dias_parado|${lastStudyDay}|${slug(where ?? "")}`,
        strength: Math.min(0.9, 0.4 + daysWithout / 14),
        fact: where
          ? `Fora há ${plural(daysWithout, "dia", "dias")} e ${where} segue esperando.`
          : `Fora há ${plural(daysWithout, "dia", "dias")}. Uma revisão curta hoje já recoloca o ritmo.`,
        route: "/revisions",
        label: "Voltar com uma revisão",
      });
    }
  }

  // Simulado abaixo da meta/corte, ou bloco fraco dentro dele.
  const mock = snapshot.mockExam;
  if (mock && Number.isFinite(mock.scorePct)) {
    const below = mock.cutoffPct != null && mock.scorePct < mock.cutoffPct;
    const weakBlock =
      Boolean(mock.weakestDiscipline) &&
      mock.weakestAccuracy != null &&
      mock.weakestAccuracy <= 50;
    if (below || weakBlock) {
      signals.push({
        intent: "simulado",
        fingerprint: `simulado|${mock.date ?? ""}|${mock.scorePct}|${mock.cutoffPct ?? ""}|${slug(mock.weakestDiscipline ?? "")}`,
        strength: below
          ? Math.min(0.92, 0.65 + (mock.cutoffPct! - mock.scorePct) / 60)
          : 0.6,
        fact: below
          ? `Último simulado em ${mock.scorePct}%, abaixo da meta de ${mock.cutoffPct}%.${mock.weakestDiscipline ? ` ${mock.weakestDiscipline} foi o bloco mais fraco.` : ""}`
          : `${mock.weakestDiscipline} foi o bloco mais fraco do último simulado, com ${mock.weakestAccuracy}% de acerto.`,
        route: "/mock-exams",
        label: "Abrir simulados",
      });
    }
  }

  // Discursiva sem treino recente, ou nota em queda.
  const essay = snapshot.essayTraining;
  if (essay) {
    const daysSinceLast = essay.lastDay
      ? Math.max(0, dayDiff(essay.lastDay, today))
      : null;
    const falling = essay.trendDelta != null && essay.trendDelta <= -0.5;
    const relevant =
      Boolean(essay.editalHasDiscursiva) ||
      (daysToExam != null && daysToExam >= 0 && daysToExam <= 90);
    const stale =
      relevant &&
      (essay.count === 0 || (daysSinceLast != null && daysSinceLast >= 14));
    if (falling || stale) {
      // Sem dado para alegar (count>0, sem lastDay/trend/critério), sem sinal:
      // fato inventado é pior que silêncio.
      const fact = falling
        ? `A nota da discursiva caiu na última correção.${essay.weakestCriterion ? ` ${essay.weakestCriterion} é o critério mais fraco.` : ""}`
        : essay.count === 0
          ? "Nenhuma discursiva treinada ainda e ela está no seu caminho."
          : daysSinceLast != null
            ? `Faz ${plural(daysSinceLast, "dia", "dias")} sem discursiva.`
            : null;
      if (fact) {
        signals.push({
          intent: "discursiva",
          // lastDay (dia do fato), não daysSinceLast (relógio).
          fingerprint: `discursiva|${essay.count}|${essay.lastDay ?? ""}|${essay.trendDelta ?? ""}|${slug(essay.weakestCriterion ?? "")}`,
          strength: falling ? 0.68 : 0.58,
          fact,
          route: "/question-session",
          label: "Treinar discursiva",
        });
      }
    }
  }

  // Cobertura do edital baixa com a prova perto.
  const edital = snapshot.editalCoverage;
  if (
    edital &&
    daysToExam != null &&
    daysToExam >= 0 &&
    daysToExam <= 60 &&
    edital.coveragePercent < 60
  ) {
    const where = edital.emptyBlock ?? edital.topPriority;
    signals.push({
      intent: "edital_cobertura",
      // examDay (dia do fato), não daysToExam (relógio).
      fingerprint: `edital_cobertura|${edital.coveragePercent}|${snapshot.examDay}|${slug(where ?? "")}`,
      strength: daysToExam <= 14 ? 0.9 : daysToExam <= 30 ? 0.78 : 0.62,
      fact: `Cobertura do edital em ${edital.coveragePercent}% a ${plural(daysToExam, "dia", "dias")} da prova.${where ? ` Comece por ${where}.` : ""}`,
      route: "/edital",
      label: "Abrir o edital",
    });
  }

  // Tempo por matéria: só alega o tempo registrado no snapshot (nada de
  // "acerto não acompanhou" sem acerto no snapshot).
  const tempo = snapshot.tempoMateria;
  if (tempo && tempo.minutes > 0 && tempo.name) {
    signals.push({
      intent: "tempo_materia",
      fingerprint: `tempo_materia|${slug(tempo.name)}|${tempo.minutes}`,
      strength: 0.4,
      fact:
        tempo.totalMinutes > tempo.minutes
          ? `${tempo.name} levou ${plural(tempo.minutes, "minuto", "minutos")} dos ${plural(tempo.totalMinutes, "minuto registrado", "minutos registrados")} de estudo.`
          : `${tempo.name} levou ${plural(tempo.minutes, "minuto", "minutos")} de estudo registrados.`,
      route: "/statistics",
      label: "Ver tempo por matéria",
    });
  }

  // Redação: contagem entregue (+ dias para a prova só se examDay presente).
  const essays = Math.max(0, Math.round(snapshot.essays ?? 0));
  if (essays > 0) {
    signals.push({
      intent: "redacao",
      fingerprint: `redacao|${essays}|${snapshot.examDay ?? ""}`,
      strength: 0.5,
      fact:
        daysToExam != null && daysToExam >= 0
          ? `${plural(essays, "redação entregue", "redações entregues")} e faltam ${plural(daysToExam, "dia", "dias")} para a prova. A reescrita da última ensina mais que uma nova.`
          : `${plural(essays, "redação entregue", "redações entregues")}. A reescrita da última ensina mais que uma nova.`,
      route: "/question-session",
      label: "Reescrever a última",
    });
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

/**
 * Mesmo fato já entregue dentro da janela? Casa fingerprint exato e também
 * formato legado com sufixo de relógio (ex.: revisao_vencida|crase|2|3 do
 * JS vs revisao_vencida|crase|2 nativo): prefixo em fronteira de "|".
 */
function isNovel(
  fingerprint: string,
  history: Array<{ fingerprint: string; at: number }>,
  now: number,
): boolean {
  return !(history ?? []).some((row) => {
    if (!row?.fingerprint || !Number.isFinite(row.at)) return false;
    const sameFact =
      row.fingerprint === fingerprint ||
      row.fingerprint.startsWith(`${fingerprint}|`) ||
      fingerprint.startsWith(`${row.fingerprint}|`);
    return (
      sameFact &&
      now - row.at > -MENTOR_NOVELTY_WINDOW_MS &&
      now - row.at < MENTOR_NOVELTY_WINDOW_MS
    );
  });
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
  };
}

function fromSignal(
  now: number,
  action: "notify" | "swap" | "deliver",
  reason: MentorNativeReasonCode,
  signal: MentorNativeSignal,
  snapshot: MentorNativeSnapshot,
): MentorNativeDecision {
  return {
    at: now,
    action,
    reason,
    intent: signal.intent,
    fingerprint: signal.fingerprint,
    fact: applyMentorNativeTone(signal.fact, snapshot),
    route: signal.route,
    label: signal.label,
  };
}

/**
 * A decisão do worker/alarm nativo.
 * - `periodic`: sem recado agendado iminente, notifica o sinal novo mais
 *   forte respeitando pausa, silêncio noturno, teto do dia (ledger),
 *   novidade e espaçamento.
 * - `scheduled`: revalida o recado que ia disparar; motivo morto cala,
 *   sinal bem mais forte e novo troca texto/rota, senão entrega o original.
 *   Intent desconhecido, snapshot ausente ou velho fazem passthrough
 *   (entrega o original, fact=null): desconhecimento nunca é motivo morto.
 *   Pausa e silêncio noturno valem mesmo no passthrough.
 */
export function decideMentorNative(input: {
  snapshot: MentorNativeSnapshot | null | undefined;
  now: number;
  mode: "periodic" | "scheduled";
  scheduledIntent?: string | null;
  scheduledFingerprint?: string | null;
}): MentorNativeDecision {
  const now = input.now;
  const snapshot = input.snapshot;
  const quiet = sanitizeMentorNativeQuietWindow(snapshot?.quietWindow);

  if (input.mode === "scheduled") {
    if (snapshot?.pausedUntil != null && snapshot.pausedUntil > now)
      return skip(now, "pausado");
    if (mentorNativeInQuietWindow(now, quiet))
      return skip(now, "silencio_noturno");
    const passthrough = (
      reason: MentorNativeReasonCode,
    ): MentorNativeDecision => ({
      at: now,
      action: "deliver",
      reason,
      intent: input.scheduledIntent ?? null,
      fingerprint: input.scheduledFingerprint ?? null,
      // fact=null: quem chama mantém o texto original do recado.
      fact: null,
      route: null,
      label: null,
    });
    if (!snapshot) return passthrough("sem_snapshot_passthrough");
    if (
      !(snapshot.updatedAt > 0) ||
      now - snapshot.updatedAt > MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS
    )
      return passthrough("snapshot_velho_passthrough");
    if (!isMentorNativeIntent(input.scheduledIntent))
      return passthrough("intent_desconhecido_passthrough");

    const signals = buildMentorNativeSignals(snapshot, now);
    const history = effectiveHistory(snapshot);
    const current = signals.find(
      (signal) => signal.intent === input.scheduledIntent,
    );
    if (!current) return skip(now, "motivo_morto");
    const sameFactDelivered =
      !isNovel(current.fingerprint, history, now) ||
      (input.scheduledFingerprint != null &&
        !isNovel(input.scheduledFingerprint, history, now));
    if (sameFactDelivered) return skip(now, "sem_novidade_fato", current);
    const strongest = signals[0];
    if (
      strongest &&
      strongest.intent !== current.intent &&
      strongest.strength >= current.strength + 0.25 &&
      isNovel(strongest.fingerprint, history, now)
    ) {
      return fromSignal(now, "swap", "sinal_mais_forte", strongest, snapshot);
    }
    return fromSignal(now, "deliver", "motivo_vivo", current, snapshot);
  }

  // Periodic.
  if (!snapshot) return skip(now, "sem_snapshot");
  if (snapshot.pausedUntil != null && snapshot.pausedUntil > now)
    return skip(now, "pausado");
  if (now - snapshot.updatedAt > MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS)
    return skip(now, "snapshot_velho");
  if (mentorNativeInQuietWindow(now, quiet))
    return skip(now, "silencio_noturno");

  const signals = buildMentorNativeSignals(snapshot, now);
  const history = effectiveHistory(snapshot);
  const today = localDayISO(new Date(now));
  // Teto/gap do ledger compartilhado, com os espelhos legados como piso:
  // entrega do worker conta mesmo se o JS ainda não a importou.
  const deliveredToday = Math.max(
    snapshot.deliveredDay === today ? snapshot.deliveredToday : 0,
    mentorNativeLedgerDeliveredOn(snapshot.ledger, today),
  );
  const lastNotifyAt = Math.max(
    snapshot.lastNotifyAt ?? 0,
    snapshot.ledger?.lastNotifyAt ?? 0,
  );

  // Recado pré-gerado iminente manda; o worker não duplica.
  const imminent = (snapshot.scheduled ?? []).some(
    (row) => row.at > now && row.at - now <= MENTOR_NATIVE_DECISION_PERIOD_MS,
  );
  if (imminent) return skip(now, "recado_agendado_iminente");
  if (snapshot.dailyCap <= 0 || deliveredToday >= snapshot.dailyCap)
    return skip(now, "teto_atingido");
  if (lastNotifyAt > 0 && now - lastNotifyAt < MENTOR_NATIVE_MIN_GAP_MS) {
    return skip(now, "espacamento");
  }
  const candidate = signals.find((signal) =>
    isNovel(signal.fingerprint, history, now),
  );
  if (!candidate) {
    return skip(now, signals.length > 0 ? "sem_novidade_fato" : "sem_sinal");
  }
  return fromSignal(now, "notify", "fato_novo", candidate, snapshot);
}

/** Histórico de novidade: ledger (fonte única) + espelho legado. */
function effectiveHistory(
  snapshot: MentorNativeSnapshot,
): Array<{ fingerprint: string; at: number }> {
  const fromLedger = (snapshot.ledger?.deliveries ?? [])
    .filter((row) => row.fingerprint)
    .map((row) => ({ fingerprint: row.fingerprint!, at: row.at }));
  return [...fromLedger, ...(snapshot.history ?? [])];
}
