import { recordNotices } from "./notificationInbox";
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { MentorRecadoPayload } from "@shared/mentorRecado";
import type { MentorNativeGuard } from "@shared/mentorNativeGuard";
import {
  MENTOR_NATIVE_LEDGER_JS_KEY,
  mentorNativeLedgerFeedbackEvents,
  mergeMentorNativeLedger,
  parseMentorNativeLedger,
  recordMentorNativeDelivery,
  type MentorNativeDecision,
  type MentorNativeLedger,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";

/**
 * Ponte com a camada nativa de recados do Mentor (Android).
 * O plugin só entrega o que o JS já pensou: não chama IA nem guarda chave.
 */
export interface MentorBeatQueueItemInput {
  id: number;
  messageId?: number | string;
  at: number;
  title?: string;
  body: string;
  /** "follow_up" = lembrete explícito (canal audível); resto = recado silencioso. */
  kind?: string;
  /**
   * Rota interna da ação do recado (v2, já validada no JS e revalidada no
   * Android): o toque na notificação abre ela; sem rota, /mentor?m=<id>.
   */
  route?: string | null;
  /** Epoch ms em que o recado vence; vencido no disparo, o Android não notifica. */
  validUntil?: number | null;
  /** Intenção do sinal (v2), devolvida no toque para o feedback de abertura. */
  intent?: string | null;
  /** Fingerprint estável do fato, guardado na fila Android. */
  fingerprint?: string | null;
}

export interface MentorBeatScheduleResult {
  scheduled: number;
  canNotify: boolean;
  canScheduleExact?: boolean;
  nextAt?: number | null;
}

export interface MentorBeatPluginInterface {
  /** Substitui SÓ a fila proativa semanal; follow-ups pendentes ficam. */
  schedule(options: {
    items: MentorBeatQueueItemInput[];
  }): Promise<MentorBeatScheduleResult>;
  /** Substitui SÓ a fila de follow-ups; a semana proativa fica. */
  scheduleFollowUps(options: {
    items: MentorBeatQueueItemInput[];
  }): Promise<MentorBeatScheduleResult>;
  /** Remove um follow-up da fila nativa (cancelamento no chat). */
  cancelFollowUp(options: {
    notificationId: number;
  }): Promise<{ cancelled: boolean }>;
  cancel(): Promise<{ cancelled: boolean }>;
  /**
   * Retrato fresco para o Android revalidar o motivo no disparo com o app
   * fechado. Só cala recado com motivo morto; não gera texto novo.
   */
  setGuard(options: { guard: MentorNativeGuard }): Promise<{ stored: boolean }>;
  /** Snapshot completo para o worker nativo decidir com o app fechado. */
  setSnapshot(options: { snapshot: MentorNativeSnapshot }): Promise<{
    stored: boolean;
    nextDecisionAt?: number | null;
    /** Ledger já fundido no aparelho (entrega do worker não se perde). */
    ledger?: MentorNativeLedger;
    deliveredToday?: number;
  }>;
  /** Ledger único (worker + agendado + JS) para importar ao abrir. */
  getLedger(): Promise<{
    ledger: MentorNativeLedger;
    deliveredToday?: number;
    deliveredDay?: string | null;
  }>;
  getNotificationInbox(): Promise<{ notices: unknown[] }>;
  /** Últimas decisões do worker/alarm nativo (mais nova por último). */
  getDecisionLog(): Promise<{ decisions: MentorNativeDecision[] }>;
  cancelNotification(options: {
    notificationId: number;
  }): Promise<{ cancelled: boolean }>;
  requestExactAlarmPermission(): Promise<{
    canScheduleExact: boolean;
    opened: boolean;
  }>;
  pending(): Promise<{
    /** Fila proativa semanal. */
    count: number;
    canNotify: boolean;
    canScheduleExact?: boolean;
    nextAt?: number | null;
    /** Fila de follow-ups pedidos no chat. */
    followUpCount?: number;
    followUpNextAt?: number | null;
    testNextAt?: number | null;
  }>;
  scheduleTest(options: { delayMs: number }): Promise<{
    scheduled: boolean;
    canNotify: boolean;
    canScheduleExact?: boolean;
    at: number;
    notificationId: number;
  }>;
  consumePending(): Promise<{
    found: boolean;
    recado?: MentorRecadoPayload;
  }>;
  addListener(
    eventName: "recadoTapped",
    listenerFunc: (recado: MentorRecadoPayload) => void,
  ): Promise<{ remove: () => void }>;
}

export const MentorBeat =
  registerPlugin<MentorBeatPluginInterface>("MentorBeat");

/**
 * 6.10.0: a conversa do Mentor vive no storage (Dexie/sqlite). As chaves antigas
 * de localStorage ficaram só para a migração de uma vez (`mentorMigrate.ts`);
 * aqui não se lê nem se grava mais nada delas.
 */
export const MENTOR_RECADO_EVENT = "soe:mentor-recado";

/**
 * Avisa a tela de que o recado já está na conversa.
 *
 * 6.10.0: a mensagem é gravada no storage ANTES do alarme tocar, então aqui
 * não se grava nada — a ponte antiga de `soe_mentor_sessions` em localStorage
 * saiu (a chave nem é mais lida depois da migração). A idempotência é do
 * `messageId`: o toque trata cada id uma vez só.
 */
export function deliverRecado(
  recado: MentorRecadoPayload,
  _now = Date.now(),
): boolean {
  if (!recado?.body?.trim()) return false;
  try {
    window.dispatchEvent(
      new CustomEvent(MENTOR_RECADO_EVENT, { detail: recado }),
    );
  } catch {
    return false;
  }
  return true;
}

/** Recado que o aluno tocou com o app fechado (uma vez só). */
export async function consumePendingRecado(): Promise<MentorRecadoPayload | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const result = await MentorBeat.consumePending();
    if (result?.found && result.recado?.body) return result.recado;
  } catch {}
  return null;
}

/** Recado tocado com o app já aberto. */
export async function onRecadoTapped(
  callback: (recado: MentorRecadoPayload) => void,
): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => {};
  try {
    const handle = await MentorBeat.addListener("recadoTapped", (recado) => {
      if (recado?.body) callback(recado);
    });
    return () => {
      try {
        handle?.remove?.();
      } catch {}
    };
  } catch {
    return () => {};
  }
}

/**
 * Grava o retrato do guard no Android. Chamado a cada beatPlan fresco
 * (abertura/retorno): é a última foto que o disparo nativo consegue ver.
 */
export async function syncMentorNativeGuard(
  guard: MentorNativeGuard | null | undefined,
): Promise<void> {
  if (!Capacitor.isNativePlatform() || !guard) return;
  try {
    await MentorBeat.setGuard({ guard });
  } catch {
    // Guard é aproximação: sem ele, vale validade + poda na abertura.
  }
}

/**
 * Grava o snapshot completo no Android e garante o alarme periódico de
 * decisão. Chamado no beatPlan e a cada escrita relevante (hooks Dexie).
 */
export async function syncMentorNativeSnapshot(
  snapshot: MentorNativeSnapshot | null | undefined,
): Promise<MentorNativeLedger | null> {
  if (!Capacitor.isNativePlatform() || !snapshot) return null;
  try {
    const result = await MentorBeat.setSnapshot({ snapshot });
    return result?.ledger ?? null;
  } catch {
    // Sem snapshot novo, o worker decide com o anterior e registra o motivo.
    return null;
  }
}

/** Ledger do aparelho (null fora do Android ou sem plugin). */
export async function mentorNativeLedger(): Promise<MentorNativeLedger | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const result = await MentorBeat.getLedger();
    return result?.ledger ?? null;
  } catch {
    return null;
  }
}

export const MENTOR_LEDGER_FEEDBACK_IMPORTED_KEY =
  "soe_mentor_ledger_feedback_imported";

/**
 * Importa o feedback do worker (aberto/dispensado/ignorado/adiado com o app
 * fechado) para o aprendizado do JS, uma vez só: dedupe por
 * tipo+intent+instante, marcado no aparelho só depois que `record` confirma.
 * Sem isso, a reação do worker nunca ensinava o tom.
 */
export async function importMentorNativeLedgerFeedback(
  record: (event: {
    type: "opened" | "dismissed" | "ignored" | "snoozed";
    intent: string | null;
    at: number;
    hour: number;
  }) => Promise<unknown>,
  storage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  } | null,
): Promise<number> {
  const ledger = await mentorNativeLedger();
  if (!ledger) return 0;
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  let imported = new Set<string>();
  try {
    const raw = store?.getItem(MENTOR_LEDGER_FEEDBACK_IMPORTED_KEY);
    if (raw) imported = new Set(JSON.parse(raw) as string[]);
  } catch {}
  let count = 0;
  for (const event of mentorNativeLedgerFeedbackEvents(ledger)) {
    const key = `${event.type}|${event.intent ?? ""}|${event.at}`;
    if (imported.has(key)) continue;
    try {
      await record({
        type: event.type,
        intent: event.intent,
        at: Date.parse(event.at),
        hour: event.hour,
      });
    } catch {
      continue; // sem confirmação não marca: tenta na próxima abertura
    }
    imported.add(key);
    count += 1;
  }
  if (count > 0) {
    try {
      store?.setItem(
        MENTOR_LEDGER_FEEDBACK_IMPORTED_KEY,
        JSON.stringify([...imported].slice(-200)),
      );
    } catch {}
  }
  return count;
}

/**
 * Importa as entregas do worker/agendado para o ledger JS persistido no
 * aparelho (merge com dedupe, nunca sobrescrita). É essa conta que o plano
 * lê ao abrir para enxergar o que saiu com o app fechado.
 * Devolve quantas entregas novas entraram.
 */
export async function importMentorNativeLedgerDeliveries(
  storage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  } | null,
): Promise<number> {
  const ledger = await mentorNativeLedger();
  if (!ledger) return 0;
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return 0;
  let current = parseMentorNativeLedger(null);
  try {
    current = parseMentorNativeLedger(
      store.getItem(MENTOR_NATIVE_LEDGER_JS_KEY),
    );
  } catch {}
  const merged = mergeMentorNativeLedger(current, ledger);
  const added = merged.deliveries.length - current.deliveries.length;
  try {
    store.setItem(MENTOR_NATIVE_LEDGER_JS_KEY, JSON.stringify(merged));
  } catch {}
  return Math.max(0, added);
}

/** Decisões recentes do background nativo, para o status no Perfil. */
export async function mentorNativeDecisionLog(): Promise<
  MentorNativeDecision[]
> {
  if (!Capacitor.isNativePlatform()) return [];
  try {
    const result = await MentorBeat.getDecisionLog();
    return Array.isArray(result?.decisions) ? result.decisions : [];
  } catch {
    return [];
  }
}

/** Tira a notificação da gaveta quando o aluno abre o recado. */
export async function dismissRecadoNotification(
  notificationId?: number,
): Promise<void> {
  if (!Capacitor.isNativePlatform() || !notificationId) return;
  try {
    await MentorBeat.cancelNotification({ notificationId });
  } catch {}
}

/**
 * Permissão de notificação dentro do fluxo do Mentor.
 *
 * Não depende da corrida com useNotifications: a ignição chama isto quando
 * o Android diz que ainda não pode notificar. Se o sistema já negou de forma
 * definitiva, requestPermissions volta negado sem abrir diálogo de novo; o
 * status mostra o bloqueio e o botão do Perfil tenta outra vez.
 */
export async function requestMentorNotificationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { LocalNotifications } =
      await import("@capacitor/local-notifications");
    const current = await LocalNotifications.checkPermissions();
    if (current.display === "granted") return true;
    const requested = await LocalNotifications.requestPermissions();
    return requested.display === "granted";
  } catch {
    return false;
  }
}

export const MENTOR_DESKTOP_DECISION_KEY = "soe_mentor_last_decision";
/** Ledger do desktop: entrega gravada é o que impede o loop de 5 min. */
export const MENTOR_DESKTOP_LEDGER_KEY = "soe_mentor_desktop_ledger";

type MentorLedgerStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function mentorLedgerStore(
  storage?: MentorLedgerStorage | null,
): MentorLedgerStorage | null {
  return (
    storage ??
    (typeof window !== "undefined" ? window.localStorage : null)
  );
}

export function readMentorDesktopLedger(
  storage?: MentorLedgerStorage | null,
): MentorNativeLedger {
  try {
    return parseMentorNativeLedger(
      mentorLedgerStore(storage)?.getItem(MENTOR_DESKTOP_LEDGER_KEY),
    );
  } catch {
    return parseMentorNativeLedger(null);
  }
}

/**
 * Snapshot desktop com o ledger local fundido: a decisão seguinte enxerga
 * o que este processo já entregou, em vez de notificar o mesmo fato a
 * cada tick de 5 minutos.
 */
export function applyMentorDesktopLedger(
  snapshot: MentorNativeSnapshot,
  storage?: MentorLedgerStorage | null,
): MentorNativeSnapshot {
  const ledger = mergeMentorNativeLedger(
    snapshot.ledger,
    readMentorDesktopLedger(storage),
  );
  return {
    ...snapshot,
    ledger,
    lastNotifyAt: ledger.lastNotifyAt,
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
  };
}

export interface MentorDesktopDecisionLike {
  at?: number;
  action?: string;
  reason?: string;
  intent?: string | null;
  fingerprint?: string | null;
  fact?: string | null;
  subject?: string | null;
  severityBand?: "baixa" | "media" | "alta" | "critica" | null;
  value?: number | null;
  delivered?: boolean;
  [key: string]: unknown;
}

/**
 * Desktop honesto: decidir não é entregar. Sem permissão ou sem a entrega
 * confirmada pelo chamador, a decisão registrada vira silêncio com motivo,
 * nunca "notificou". Com o app encerrado não há processo nem worker.
 */
export function honestMentorDesktopDecision(
  decision: MentorDesktopDecisionLike,
  delivery: { permission: string; delivered: boolean },
): MentorDesktopDecisionLike & { delivered: boolean } {
  const wantsDeliver =
    decision.action === "notify" ||
    decision.action === "deliver" ||
    decision.action === "swap";
  if (!wantsDeliver) return { ...decision, delivered: false };
  if (delivery.permission !== "granted") {
    return {
      ...decision,
      action: "skip",
      reason: "sem_permissao_notificacao",
      delivered: false,
    };
  }
  if (!delivery.delivered) {
    return {
      ...decision,
      action: "skip",
      reason: "desktop_sem_entrega",
      delivered: false,
    };
  }
  return { ...decision, delivered: true };
}

/**
 * Registra a decisão do timer desktop tentando entregar de verdade:
 * notificação do navegador só com permissão concedida; o registro guarda
 * `delivered` apenas quando ela foi criada.
 */
export function recordMentorDesktopDecision(
  decision: MentorDesktopDecisionLike,
  storage?: MentorLedgerStorage | null,
): MentorDesktopDecisionLike & { delivered: boolean } {
  let permission = "unsupported";
  let delivered = false;
  try {
    if (typeof Notification !== "undefined") {
      permission = Notification.permission;
      const wantsDeliver =
        decision.action === "notify" ||
        decision.action === "deliver" ||
        decision.action === "swap";
      if (wantsDeliver && permission === "granted" && decision.fact) {
        new Notification("Mentor SOE", {
          body: String(decision.fact),
          silent: true,
        });
        recordNotices([{ id: `mentor:${decision.at ?? Date.now()}:${decision.fingerprint ?? ""}`,
          source: "mentor", title: "Mentor SOE", body: String(decision.fact), at: Date.now() }]);
        delivered = true;
      }
    }
  } catch {
    delivered = false;
  }
  const honest = honestMentorDesktopDecision(decision, {
    permission,
    delivered,
  });
  try {
    const store = mentorLedgerStore(storage);
    store?.setItem(MENTOR_DESKTOP_DECISION_KEY, JSON.stringify(honest));
    // Entregou de verdade: grava no ledger desktop. Sem isto, o próximo
    // tick decidia com o mesmo snapshot e notificava de novo em 5 min.
    if (honest.delivered && store) {
      const at =
        typeof decision.at === "number" && Number.isFinite(decision.at)
          ? decision.at
          : Date.now();
      const ledger = recordMentorNativeDelivery(
        readMentorDesktopLedger(store),
        {
          fingerprint: decision.fingerprint ?? null,
          intent: decision.intent ?? null,
          at,
          source: "worker",
          subject: decision.subject ?? null,
          severityBand: decision.severityBand ?? null,
          value: decision.value ?? null,
          text: decision.fact ? String(decision.fact) : null,
          route: (decision as any).route ?? null,
          label: (decision as any).label ?? null,
        },
      );
      store.setItem(MENTOR_DESKTOP_LEDGER_KEY, JSON.stringify(ledger));
    }
  } catch {}
  return honest;
}

export const MENTOR_WORKER_MATERIALIZED_KEY =
  "soe_mentor_worker_materialized";

/**
 * Worker vira chat: entregas do ledger com texto (worker/agendado com o
 * app fechado, timer desktop) viram mensagem na conversa na abertura,
 * uma vez só — dedupe por fingerprint+instante marcado só depois que a
 * gravação confirma. Sem isto a notificação existia e a conversa não.
 */
export async function materializeMentorWorkerDeliveries(
  append: (input: {
    role: "assistant";
    content: string;
    createdAt: string;
    kind: string;
    workerKey?: string;
    notificationId?: number;
  }) => Promise<unknown>,
  ledger?: MentorNativeLedger | null,
  storage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  } | null,
): Promise<number> {
  const source =
    ledger ?? (await mentorNativeLedger()) ?? readMentorDesktopLedger(storage);
  if (!source) return 0;
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  let done = new Set<string>();
  try {
    const raw = store?.getItem(MENTOR_WORKER_MATERIALIZED_KEY);
    if (raw) done = new Set(JSON.parse(raw) as string[]);
  } catch {}
  let count = 0;
  const deliveries = [...source.deliveries]
    .filter((row) => row.text?.trim() && row.source !== "js")
    .sort((a, b) => a.at - b.at);
  for (const delivery of deliveries) {
    const key = `${delivery.fingerprint ?? delivery.intent ?? ""}|${delivery.at}`;
    if (done.has(key)) continue;
    try {
      const result = await append({
        role: "assistant",
        content: delivery.text!.trim(),
        createdAt: new Date(delivery.at).toISOString(),
        kind: "proativo_worker",
        workerKey: key,
        ...(delivery.notificationId
          ? { notificationId: delivery.notificationId }
          : {}),
      });
      const messageId = (result as { message?: { id?: number } } | undefined)
        ?.message?.id;
      if (messageId) {
        const id = delivery.notificationId
          ? `native-mentor:${delivery.notificationId}`
          : `mentor:${delivery.at}:${delivery.fingerprint ?? ""}`;
        recordNotices([
          {
            id,
            messageId: String(messageId),
            source: "mentor",
            title: "Mentor SOE",
            body: delivery.text!.trim(),
            at: delivery.at,
          },
        ]);
      }
    } catch {
      continue;
    }
    done.add(key);
    count += 1;
  }
  if (count > 0) {
    try {
      store?.setItem(
        MENTOR_WORKER_MATERIALIZED_KEY,
        JSON.stringify([...done].slice(-200)),
      );
    } catch {}
  }
  return count;
}

/**
 * Rótulos de timing (B1) e trilha da decisão em duas etapas (A6/A8) moram
 * em shared/mentorDecision.ts (storage injetado, sem Capacitor) para o
 * ciclo local ler/gravar sem puxar a ponte nativa; re-exportados aqui
 * porque é neste módulo que o ledger do aparelho já vive.
 */
export {
  MENTOR_DECISION_AUDIT_KEY,
  MENTOR_TIMING_LABELS_KEY,
  readMentorDecisionAudits,
  readMentorTimingLabels,
  recordMentorDecisionAudit,
} from "@shared/mentorDecision";
