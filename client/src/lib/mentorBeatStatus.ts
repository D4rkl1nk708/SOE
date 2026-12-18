/**
 * Estado persistente e diagnosticável da ignição proativa do Mentor.
 *
 * Antes, qualquer trava (sem chave, sem permissão, IA fora, fila nativa não
 * confirmada) virava o mesmo silêncio. Este registro guarda no aparelho a
 * última tentativa, o motivo do silêncio e a fila que o Android confirmou.
 * Nunca guarda a chave de IA — só se ela existe.
 */
export const MENTOR_BEAT_CYCLE_KEY = "soe_mentor_beat_cycle";
export const MENTOR_BEAT_STATUS_KEY = "soe_mentor_beat_status_v1";
export const MENTOR_BEAT_STATUS_EVENT = "soe:mentor-beat-status";
export const MENTOR_BEAT_RERUN_EVENT = "soe:mentor-beat-rerun";

export type MentorBeatState =
  | "idle"
  | "running"
  | "ok"
  | "blocked"
  | "skipped"
  | "partial"
  | "error"
  | "paused";

export interface MentorBeatQueueItem {
  id: number;
  messageId: number;
  at: number;
  title: string;
  body: string;
  kind?: string;
  /** Rota interna da ação do recado (v2), já validada; toque abre ela. */
  route?: string | null;
  /** Epoch ms em que o recado vence (disparo + 6h); vencido não notifica. */
  validUntil?: number | null;
  /** Intenção do sinal (v2), para o feedback de abertura. */
  intent?: string | null;
}

export interface MentorBeatSlotResult {
  outcome: "generated" | "skipped" | "failed";
  at: number;
  intent?: string;
  reason?: string;
  notificationId?: number;
}

export interface MentorBeatStatus {
  version: 1;
  state: MentorBeatState;
  reason: string | null;
  detail: string | null;
  trigger: string | null;
  cycleKey: string | null;
  cycleComplete: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  updatedAt: number;
  keyPresent: boolean;
  canNotify: boolean | null;
  canScheduleExact: boolean | null;
  pausedUntil: string | null;
  scheduledCount: number;
  nextAt: number | null;
  /** Fila nativa de follow-ups pedidos no chat (separada da proativa). */
  followUpCount: number;
  followUpNextAt: number | null;
  generated: number;
  skipped: number;
  failed: number;
  skipReasons: Record<string, number>;
  slotResults: Record<string, MentorBeatSlotResult>;
  queue: MentorBeatQueueItem[];
}

export interface MentorBeatStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function mentorBeatStorage(
  storage?: MentorBeatStorage | null,
): MentorBeatStorage | null {
  if (storage) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function emptyMentorBeatStatus(now = Date.now()): MentorBeatStatus {
  return {
    version: 1,
    state: "idle",
    reason: null,
    detail: null,
    trigger: null,
    cycleKey: null,
    cycleComplete: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    updatedAt: now,
    keyPresent: false,
    canNotify: null,
    canScheduleExact: null,
    pausedUntil: null,
    scheduledCount: 0,
    nextAt: null,
    followUpCount: 0,
    followUpNextAt: null,
    generated: 0,
    skipped: 0,
    failed: 0,
    skipReasons: {},
    slotResults: {},
    queue: [],
  };
}

export function readMentorBeatStatus(
  storage?: MentorBeatStorage | null,
): MentorBeatStatus | null {
  const store = mentorBeatStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(MENTOR_BEAT_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return { ...emptyMentorBeatStatus(), ...parsed, version: 1 };
  } catch {
    return null;
  }
}

export function writeMentorBeatStatus(
  status: MentorBeatStatus,
  storage?: MentorBeatStorage | null,
): MentorBeatStatus {
  const store = mentorBeatStorage(storage);
  const next = { ...status, updatedAt: Date.now() };
  try {
    store?.setItem(MENTOR_BEAT_STATUS_KEY, JSON.stringify(next));
  } catch {
    // Sem storage o status ainda volta para quem chamou; a tela lê o evento.
  }
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(MENTOR_BEAT_STATUS_EVENT, { detail: next }),
      );
    }
  } catch {}
  return next;
}

const REASON_LABELS: Record<string, string> = {
  sem_chave_ia: "Sem chave de IA salva",
  sem_permissao_notificacao: "Permissão de notificação não concedida",
  pausado_pelo_dono: "Mentor pausado pelo dono",
  sem_sinal_com_dado: "Nenhum sinal com dado para gerar recado",
  sem_dado_verificavel: "A IA não produziu recado verificável",
  sem_novidade: "Sem novidade desde o último recado",
  teto_atingido: "Teto de recados atingido",
  ja_agendado: "Já existe recado nesse horário",
  falha_geracao: "Falha ao gerar um ou mais recados",
  fila_nativa_nao_confirmada: "Android não confirmou toda a fila",
  falha_agendamento_nativo: "Falha ao agendar no Android",
  falha_limpar_futuro: "Falha ao limpar recados futuros obsoletos",
  fila_nativa_reparada: "Fila nativa reparada e confirmada",
  fila_ja_confirmada: "Fila nativa já estava confirmada",
  ciclo_concluido: "Ciclo concluído e fila confirmada",
  recado_anterior_preservado: "Recado anterior preservado",
  orcamento_esgotado: "Tempo da ignição esgotado; retoma na próxima tentativa",
  plano_indisponivel: "Plano do Mentor indisponível",
};

export function mentorBeatReasonLabel(reason: string | null | undefined) {
  if (!reason) return "—";
  return REASON_LABELS[reason] ?? reason.replaceAll("_", " ");
}
