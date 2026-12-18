import { Capacitor, registerPlugin } from "@capacitor/core";
import type { MentorRecadoPayload } from "@shared/mentorRecado";
import type { MentorNativeGuard } from "@shared/mentorNativeGuard";
import type {
  MentorNativeDecision,
  MentorNativeSnapshot,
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
  setGuard(options: {
    guard: MentorNativeGuard;
  }): Promise<{ stored: boolean }>;
  /** Snapshot completo para o worker nativo decidir com o app fechado. */
  setSnapshot(options: {
    snapshot: MentorNativeSnapshot;
  }): Promise<{ stored: boolean; nextDecisionAt?: number | null }>;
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
): Promise<void> {
  if (!Capacitor.isNativePlatform() || !snapshot) return;
  try {
    await MentorBeat.setSnapshot({ snapshot });
  } catch {
    // Sem snapshot novo, o worker decide com o anterior e registra o motivo.
  }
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
