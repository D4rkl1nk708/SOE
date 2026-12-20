/**
 * Composição das filas nativas do Mentor (Android).
 *
 * Existem duas filas com donos diferentes, guardadas em chaves separadas no
 * Android (`MentorScheduler`): a proativa semanal (recados silenciosos) e a
 * de follow-ups pedidos no chat (lembrete explícito, audível). Nenhum escritor
 * substitui a fila do outro: reagendar a semana não apaga follow-up pendente
 * e agendar/cancelar follow-up não apaga a semana. Este módulo é a parte pura
 * dessa composição: montar a fila de follow-ups com texto final pré-gerado,
 * deduplicar por id e escolher o canal de notificação por tipo.
 */
import {
  buildMentorFollowUpText,
  mentorFollowUpUserText,
  type MentorFollowUpSnapshot,
} from "@shared/mentorFollowUp";

/** Canal silencioso histórico dos recados proativos. Não mudar: canal Android é imutável. */
export const MENTOR_CHANNEL_PROACTIVE = "soe_mentor";
/** Canal novo do follow-up explícito: importância alta, som e heads-up. */
export const MENTOR_CHANNEL_FOLLOWUP = "soe_mentor_followup";

export type MentorNativeQueueKind = "recado" | "follow_up";

export interface MentorNativeQueueItem {
  /** notificationId (identidade do alarme e da notificação). */
  id: number;
  messageId: number;
  /** Epoch ms do disparo. */
  at: number;
  title: string;
  body: string;
  kind: MentorNativeQueueKind;
  /**
   * Rota interna da ação do recado (v2): o toque na notificação abre ela.
   * Só recado proativo carrega; follow-up explícito abre /mentor, como sempre.
   */
  route?: string | null;
  /**
   * Epoch ms em que o recado vence (disparo + 6h). Aparelho desligado além
   * disso não recebe aviso vencido: o Android cala e tira da fila.
   */
  validUntil?: number | null;
  /** Intenção do sinal (v2), para o feedback de abertura aprender com ela. */
  intent?: string | null;
  /** Fingerprint estável do fato; o Android revalida novidade com ele. */
  fingerprint?: string | null;
}

/** Validade do recado pré-gerado: 6h depois do disparo (contrato v2). */
export const MENTOR_RECADO_VALIDITY_MS = 6 * 60 * 60_000;

/**
 * Prefixos de rota interna do app (espelho das rotas do App.tsx e da
 * allowlist do MentorScheduler.java). Rota fora daqui nunca abre pelo toque
 * na notificação nem pelo botão do chat: cai em /mentor?m=<id>.
 */
export const MENTOR_ACTION_ROUTE_PREFIXES = [
  "/study",
  "/plan",
  "/guided",
  "/disciplines",
  "/topics",
  "/revisions",
  "/statistics",
  "/calendar",
  "/mock-exams",
  "/notes",
  "/flashcards",
  "/simulado-inteligente",
  "/simulado",
  "/topic-stats",
  "/edital",
  "/history",
  "/sync",
  "/question-session",
  "/question-errors",
  "/lab",
  "/ler",
  "/sessions",
  "/profile",
  "/ciencia-dos-estudos",
  "/intercalacao",
  "/mentor",
] as const;

/**
 * Valida a rota de ação de um recado. Só rota interna conhecida passa:
 * começa com "/", sem esquema/host ("//", "https://"), sem barra invertida
 * nem controle, e o caminho casa um prefixo da allowlist numa fronteira
 * ("/revisions?topicId=4" passa, "/revisionsx" não). Devolve a rota limpa
 * ou null — quem chama decide o fallback (/mentor?m=<id>).
 */
export function validateMentorActionRoute(
  route: string | null | undefined,
): string | null {
  if (typeof route !== "string") return null;
  const clean = route.trim();
  if (!clean.startsWith("/") || clean.startsWith("//")) return null;
  if (/[\s\\]/.test(clean)) return null;
  for (const ch of clean) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (clean.includes("://")) return null;
  const path = clean.split(/[?#]/, 1)[0];
  if (!path || path.includes("//") || path.split("/").includes("..")) {
    return null;
  }
  if (path === "/") return clean;
  const allowed = MENTOR_ACTION_ROUTE_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
  return allowed ? clean : null;
}

/** Recado vencido no disparo? Sem validUntil (legado/follow-up) nunca vence. */
export function mentorRecadoExpired(
  validUntil: number | string | null | undefined,
  now: number = Date.now(),
): boolean {
  const until =
    typeof validUntil === "number" ? validUntil : Date.parse(validUntil ?? "");
  return Number.isFinite(until) && until > 0 && now > until;
}

/** Canal por tipo: follow-up pedido pelo aluno chama; recado proativo não faz barulho. */
export function mentorChannelForKind(
  kind: MentorNativeQueueKind | string | null | undefined,
): string {
  return kind === "follow_up"
    ? MENTOR_CHANNEL_FOLLOWUP
    : MENTOR_CHANNEL_PROACTIVE;
}

/**
 * Dedupe por id do item (notificationId). Em colisão, o follow-up explícito
 * vence o recado proativo: compromisso do aluno não some por um recado.
 */
export function dedupeNativeQueue(
  items: MentorNativeQueueItem[],
): MentorNativeQueueItem[] {
  const byId = new Map<number, MentorNativeQueueItem>();
  for (const item of items ?? []) {
    if (!item?.id || !item.body?.trim() || !Number.isFinite(item.at)) continue;
    const previous = byId.get(item.id);
    if (!previous || item.kind === "follow_up") byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => a.at - b.at || a.id - b.id);
}

/** Fila completa que o Android guarda: semana proativa + follow-ups, sem duplicar. */
export function composeNativeQueues(
  proactive: MentorNativeQueueItem[],
  followUps: MentorNativeQueueItem[],
): MentorNativeQueueItem[] {
  return dedupeNativeQueue([...(proactive ?? []), ...(followUps ?? [])]);
}

/** Próxima entrega de verdade (a menor entre as duas filas), ou null. */
export function nextNativeDeliveryAt(
  items: MentorNativeQueueItem[],
  now = Date.now(),
): number | null {
  const future = dedupeNativeQueue(items).filter((item) => item.at > now);
  return future[0]?.at ?? null;
}

/**
 * Janela em que o snapshot de números ainda descreve o disparo. Fora dela o
 * texto genérico não cita número: número de hoje entregue amanhã como
 * "neste momento" seria mentira.
 */
export const MENTOR_FOLLOWUP_SNAPSHOT_WINDOW_MS = 6 * 60 * 60_000;

export const MENTOR_FOLLOWUP_GENERIC_TEXT =
  "Você me pediu para eu te responder agora. Cheguei na hora combinada.";

export interface MentorFollowUpAgendaLike {
  id: number;
  notificationId: number;
  messageId?: number;
  at: string;
  title?: string;
  body?: string;
  kind?: string;
  state?: string;
  question?: string;
  literalText?: string;
  reminderText?: string;
  threadId?: number;
}

/**
 * Texto final pré-gerado do follow-up (o mesmo que vai na notificação e,
 * depois, na conversa). Literal/lembrete é o texto do aluno; genérico usa o
 * template determinístico com snapshot quando o disparo está perto, senão o
 * texto genérico sem número.
 */
export function mentorFollowUpNativeText(
  item: MentorFollowUpAgendaLike,
  input: { now: number; snapshot?: MentorFollowUpSnapshot; timeZone?: string },
): string {
  const userText = mentorFollowUpUserText(item);
  if (userText) return userText;
  const at = Date.parse(item.at);
  if (
    Number.isFinite(at) &&
    at - input.now <= MENTOR_FOLLOWUP_SNAPSHOT_WINDOW_MS &&
    input.snapshot
  ) {
    return buildMentorFollowUpText({
      at,
      now: input.now,
      snapshot: input.snapshot,
      timeZone: input.timeZone,
    }).text;
  }
  return MENTOR_FOLLOWUP_GENERIC_TEXT;
}

/**
 * Monta a fila nativa de follow-ups a partir da agenda pendente.
 *
 * Pausa do dono e dia de prova calam o follow-up (mesma regra do despacho):
 * item nessas condições fica fora da fila nativa e o despacho registra o
 * motivo quando o app abrir. Cancelado/entregue/vencido também fica fora —
 * é assim que cancelar no chat remove o alarme.
 */
export function buildFollowUpNativeQueue(
  agenda: MentorFollowUpAgendaLike[],
  input: {
    now: number;
    snapshot?: MentorFollowUpSnapshot;
    timeZone?: string;
    /** Fim da pausa do dono (epoch ms); disparo dentro da pausa fica fora. */
    pausedUntil?: number | null;
    /** true quando o disparo cai no dia da prova. */
    isExamDay?: (at: number) => boolean;
  },
): MentorNativeQueueItem[] {
  const items: MentorNativeQueueItem[] = [];
  for (const item of agenda ?? []) {
    if (item.kind !== "follow_up") continue;
    if (item.state && item.state !== "pending") continue;
    const at = Date.parse(item.at);
    if (!Number.isFinite(at) || at <= input.now) continue;
    // Pausa que termina antes do disparo não cala o lembrete.
    if (input.pausedUntil != null && at <= input.pausedUntil) continue;
    if (input.isExamDay?.(at)) continue;
    items.push({
      id: item.notificationId,
      messageId: item.messageId ?? 0,
      at,
      title: item.title || "Mentor SOE",
      body: mentorFollowUpNativeText(item, input),
      kind: "follow_up",
    });
  }
  return dedupeNativeQueue(items);
}
