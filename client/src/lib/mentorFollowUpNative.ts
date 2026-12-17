/**
 * Sincroniza os follow-ups do chat com a fila nativa de alarmes (Android).
 *
 * É o que faz o lembrete pedido no chat disparar com o app fechado/morto: o
 * texto final é pré-gerado aqui, gravado no item da agenda (`body`) e entregue
 * ao Android numa fila própria, separada da semana proativa. Ao abrir o app,
 * o despacho (`mentorFollowUpLocal`) entrega esse mesmo `body` na conversa
 * uma vez só (dedupe pelo estado do item).
 *
 * Roda na abertura, no retorno ao primeiro plano, quando o chat agenda/cancela
 * e depois de cada despacho/ignição. Nunca lança: falha vira resultado com
 * motivo, e a próxima sincronização tenta de novo.
 */
import { Capacitor } from "@capacitor/core";
import { mentorPausedUntil } from "@shared/mentorPolicy";
import { nextExamInDays } from "@shared/mentorSignals";
import { MentorBeat } from "./mentorBeat";
import { buildFollowUpNativeQueue } from "./mentorNativeQueue";
import {
  localMentorAgendaList,
  localMentorAgendaSetState,
  localMentorPolicyDataFor,
  localMentorProactiveInputs,
} from "./localDb";

export interface MentorFollowUpSyncResult {
  /** false fora do Android (desktop/servidor não têm fila nativa). */
  native: boolean;
  scheduled: number;
  nextAt: number | null;
  canNotify: boolean | null;
  error?: string;
}

let inFlight: Promise<MentorFollowUpSyncResult> | null = null;

export function syncMentorFollowUpsNative(input?: {
  now?: number;
}): Promise<MentorFollowUpSyncResult> {
  if (!Capacitor.isNativePlatform()) {
    return Promise.resolve({
      native: false,
      scheduled: 0,
      nextAt: null,
      canNotify: null,
    });
  }
  // Chamadas simultâneas (agenda + retorno + ignição) viram uma só.
  if (inFlight) return inFlight;
  inFlight = runSync(input?.now ?? Date.now()).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runSync(now: number): Promise<MentorFollowUpSyncResult> {
  try {
    const [agenda, raw, { policyData }] = await Promise.all([
      localMentorAgendaList({ state: "pending" }),
      localMentorProactiveInputs(),
      localMentorPolicyDataFor(),
    ]);
    const settings = (raw.settings ?? {}) as any;
    const queue = buildFollowUpNativeQueue(agenda, {
      now,
      pausedUntil: mentorPausedUntil(settings, now),
      snapshot: {
        pendingRevisions: policyData?.pendingRevisions ?? null,
        daysWithoutStudy: policyData?.daysWithoutStudy ?? null,
        accuracy: policyData?.accuracy ?? null,
      },
      isExamDay: (at) => nextExamInDays(settings?.exams, at) === 0,
    });

    // Persiste o texto final no item: notificação e conversa entregam o
    // mesmo texto, e o despacho não recalcula (nem duplica) depois.
    const byNotificationId = new Map(
      agenda.map((item) => [item.notificationId, item]),
    );
    for (const item of queue) {
      const stored = byNotificationId.get(item.id);
      if (stored && stored.body !== item.body) {
        await localMentorAgendaSetState({
          id: stored.id,
          state: "pending",
          body: item.body,
        });
      }
    }

    const result = await MentorBeat.scheduleFollowUps({ items: queue });
    return {
      native: true,
      scheduled: result.scheduled,
      nextAt: result.nextAt ?? queue[0]?.at ?? null,
      canNotify: result.canNotify,
    };
  } catch (error) {
    return {
      native: true,
      scheduled: 0,
      nextAt: null,
      canNotify: null,
      error: error instanceof Error ? error.message : String(error ?? ""),
    };
  }
}
