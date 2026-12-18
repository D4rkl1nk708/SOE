/**
 * Decisão fresca no disparo nativo (Android, app fechado): a melhor
 * aproximação sem servidor novo.
 *
 * O Android não lê o Dexie (IndexedDB do WebView) nem roda o JS com o app
 * fechado, então ele não recalcula o sinal nem reescreve o texto. O que ele
 * pode fazer é calar um recado cujo motivo morreu segundo o último retrato
 * que o JS gravou nas SharedPreferences (`MentorScheduler.storeGuard`).
 * Este módulo é o espelho testável da regra do Java; os dois decidem igual.
 *
 * Limite honesto: o retrato só é tão fresco quanto a última abertura/retorno
 * ao app (quando o beatPlan roda). Estudo feito fora do app, ou depois da
 * última sincronização, não é visto. Por isso o guard só bloqueia com
 * evidência positiva e do mesmo dia: retrato velho nunca cala recado, e
 * follow-up pedido no chat nunca é bloqueado aqui.
 */
import { localDayISO } from "./localDay";
import type { MentorPolicyData } from "./mentorPolicy";

export interface MentorNativeGuard {
  /** Epoch ms em que o JS gravou o retrato. */
  updatedAt: number;
  /** Fim da pausa do dono (epoch ms), ou null. */
  pausedUntil: number | null;
  /** Último dia local com estudo real (streak derivada), ou null. */
  lastStudyDay: string | null;
  pendingRevisions: number;
  errorRetestDue: number;
  streakCurrent: number;
}

export function buildMentorNativeGuard(
  data: MentorPolicyData,
  pausedUntil: number | null,
  now: number = Date.now(),
): MentorNativeGuard {
  const streak = data?.streak;
  return {
    updatedAt: now,
    pausedUntil: pausedUntil ?? null,
    lastStudyDay: streak?.studiedToday
      ? localDayISO(new Date(now))
      : ((data as { lastStudyDay?: string | null })?.lastStudyDay ?? null),
    pendingRevisions: Math.max(0, Math.round(data?.pendingRevisions ?? 0)),
    errorRetestDue: Math.max(
      0,
      Math.round(
        (data as { errorRetests?: { due?: number } })?.errorRetests?.due ?? 0,
      ),
    ),
    streakCurrent: Math.max(0, Math.round(streak?.current ?? 0)),
  };
}

export type MentorGuardBlockReason =
  | "pausado"
  | "ja_estudou_hoje"
  | "sem_revisao_vencida"
  | "sem_reteste_vencido"
  | "sequencia_curta";

/**
 * O recado deve calar no disparo? Só proativo com intent conhecido, só com
 * retrato do mesmo dia local (pausa vale enquanto estiver no futuro, porque
 * ela carrega o próprio prazo).
 */
export function mentorGuardBlockReason(
  guard: MentorNativeGuard | null | undefined,
  input: { intent?: string | null; kind?: string | null; now?: number },
): MentorGuardBlockReason | null {
  if (!guard || !input?.intent) return null;
  if (input.kind === "follow_up" || input.kind === "test") return null;
  const now = input.now ?? Date.now();
  if (guard.pausedUntil != null && guard.pausedUntil > now) return "pausado";

  const today = localDayISO(new Date(now));
  const guardDay = Number.isFinite(guard.updatedAt)
    ? localDayISO(new Date(guard.updatedAt))
    : null;
  if (guardDay !== today) return null;

  const studiedToday = guard.lastStudyDay === today;
  switch (input.intent) {
    case "sequencia_risco":
      if (studiedToday) return "ja_estudou_hoje";
      if (guard.streakCurrent < 3) return "sequencia_curta";
      return null;
    case "dias_parado":
      return studiedToday ? "ja_estudou_hoje" : null;
    case "revisao_vencida":
      return guard.pendingRevisions <= 0 ? "sem_revisao_vencida" : null;
    case "erro_reteste":
      return guard.errorRetestDue <= 0 ? "sem_reteste_vencido" : null;
    default:
      return null;
  }
}
