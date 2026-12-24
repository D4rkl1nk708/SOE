import { recordNotices, markNoticeRead } from "./notificationInbox";
/**
 * Deep link do recado do Mentor: notificação -> aba Mentor de IA no chat.
 *
 * Regras que este módulo garante:
 * - registrado ANTES do primeiro render (chamado no main.tsx);
 * - arranque frio: o toque fica numa fila até a tela existir (nada se perde);
 * - idempotência: tocar duas vezes no mesmo recado não navega nem duplica;
 * - abre `/mentor?m=<messageId>` para a conversa rolar até a mensagem certa;
 * - não abre teclado (o foco é tirado do campo).
 *
 * Sem `messageId` (payload antigo), cai em `/mentor` e entrega o texto.
 */

import { Capacitor } from "@capacitor/core";
import {
  consumePendingRecado,
  dismissRecadoNotification,
  onRecadoTapped,
} from "./mentorBeat";
import { recadoIdentity, type MentorRecadoPayload } from "@shared/mentorRecado";
import { validateMentorActionRoute } from "./mentorNativeQueue";

export { validateMentorActionRoute };

/** Toque vindo do Android: payload do recado + tipo e intenção (v2). */
export type MentorTap = MentorRecadoPayload & {
  /** "follow_up" = lembrete pedido no chat; resto = recado proativo. */
  kind?: string;
  /** Intenção do sinal proativo, para o feedback de abertura. */
  intent?: string;
};

type TapHandler = (tap: MentorTap) => void;

const handled = new Set<string>();
let queue: MentorTap[] = [];
let handler: TapHandler | null = null;
let bootstrapped = false;

export function tapIdentity(tap: MentorTap): string {
  return recadoIdentity(tap ?? { recadoId: 0 });
}

export function mentorChatRoute(tap: MentorTap): string {
  const identity = tapIdentity(tap);
  return identity ? `/mentor?m=${encodeURIComponent(identity)}` : "/mentor";
}

/**
 * Rota que o toque abre (v2): a rota da ação do recado, se for interna e
 * conhecida; senão a conversa rolada até a mensagem (/mentor?m=<id>).
 * "/mentor" puro é o padrão legado do Android, não uma ação: vira a rota
 * da mensagem para não perder o destaque do recado. Follow-up explícito
 * abre a conversa, como sempre.
 */
export function mentorTapRoute(tap: MentorTap): string {
  if (tap?.kind === "follow_up") return mentorChatRoute(tap);
  if (!tap.messageId && tap.notificationId && tap.kind !== "test")
    return `/mentor?m=n-${tap.notificationId}`;
  const route = validateMentorActionRoute(tap?.route);
  if (route && route !== "/mentor") return route;
  return mentorChatRoute(tap);
}

function enqueue(tap: MentorTap | null | undefined): void {
  if (!tap) return;
  if (!tap.body && !tapIdentity(tap)) return;
  const identity =
    tapIdentity(tap) || (tap.notificationId ? `n-${tap.notificationId}` : "");
  if (identity && handled.has(identity)) return;
  if (identity) handled.add(identity);

  if (tap.kind !== "test" && tap.body?.trim()) {
    const nativeId = tap.messageId || tap.notificationId || tap.recadoId;
    const id = `native-mentor:${nativeId}`;
    recordNotices([
      {
        id,
        source: "mentor",
        title: tap.title || "Mentor SOE",
        body: tap.body,
        at: Number(tap.at) || Date.now(),
        messageId: tap.messageId
          ? String(tap.messageId)
          : tap.notificationId
            ? `n-${tap.notificationId}`
            : undefined,
        read: true,
      },
    ]);
    markNoticeRead(id);
  }
  dismissRecadoNotification(tap.notificationId);
  closeKeyboard();

  if (handler) {
    handler(tap);
    return;
  }
  queue.push(tap);
}

/** Chame uma vez, no arranque, antes de renderizar o app. */
export function bootstrapMentorDeepLink(): void {
  if (bootstrapped) return;
  bootstrapped = true;
  if (!Capacitor.isNativePlatform()) return;

  // App aberto/em segundo plano: o nativo avisa na hora.
  onRecadoTapped((tap) => enqueue(tap)).catch(() => {});

  // App morto: o nativo guardou o toque, o JS consome uma vez.
  consumePendingRecado()
    .then((tap) => enqueue(tap))
    .catch(() => {});
}

/**
 * Registra quem trata o toque. Devolve a função de limpeza.
 * Se já havia toque na fila, ele é entregue agora.
 */
export function onMentorTap(callback: TapHandler): () => void {
  handler = callback;
  const pending = queue;
  queue = [];
  for (const tap of pending) {
    try {
      callback(tap);
    } catch {}
  }
  return () => {
    if (handler === callback) handler = null;
  };
}

/** Tira o foco do campo aberto (fecha o teclado) ao abrir por notificação. */
export function closeKeyboard(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement as HTMLElement | null;
  if (active && typeof active.blur === "function") active.blur();
}

/** Só para teste: limpa as marcas de idempotência. */
export function __resetMentorDeepLinkForTests(): void {
  handled.clear();
  queue = [];
  handler = null;
  bootstrapped = false;
}
