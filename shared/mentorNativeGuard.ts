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
 * O guard é o FALLBACK de quando não há snapshot completo
 * (mentorNativeSnapshot.ts é o caminho principal, com os 12 intents e
 * passthrough). Mesmo aqui: intent desconhecido nunca é bloqueado por
 * desconhecimento, e campo ausente em guard antigo também não bloqueia
 * (desconhecido ≠ morto).
 *
 * Limite honesto: o retrato só é tão fresco quanto a última abertura/retorno
 * ao app (quando o beatPlan roda). Estudo feito fora do app, ou depois da
 * última sincronização, não é visto. Por isso o guard só bloqueia com
 * evidência positiva e do mesmo dia: retrato velho nunca cala recado, e
 * follow-up pedido no chat nunca é bloqueado aqui. Pausa e janela de
 * silêncio noturno valem pelo próprio relógio/prazo, mesmo com retrato
 * velho.
 */
import { localDayISO } from "./localDay";
import {
  mentorEditalSignalApplies,
  mentorEssaySignalApplies,
  mentorMockSignalApplies,
  type MentorPolicyData,
} from "./mentorPolicy";
import {
  mentorNativeInQuietWindow,
  sanitizeMentorNativeQuietWindow,
  type MentorNativeQuietWindow,
} from "./mentorNativeSnapshot";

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
  /** Janela de silêncio noturno; ausente = padrão 22h–7h, null = desligada. */
  quietWindow?: MentorNativeQuietWindow | null;
  /** Sinais dos intents novos segundo a fotografia (mesmos gates do JS). */
  simuladoAtivo?: boolean;
  discursivaAtiva?: boolean;
  editalAtivo?: boolean;
  /** Minutos da matéria com mais tempo registrado (tempo_materia). */
  tempoMateriaMinutos?: number;
  /** Redações entregues (redacao). */
  redacoes?: number;
}

export function buildMentorNativeGuard(
  data: MentorPolicyData,
  pausedUntil: number | null,
  now: number = Date.now(),
  quietWindow?: MentorNativeQuietWindow | null,
): MentorNativeGuard {
  const streak = data?.streak;
  // Gate v2 do tempo_materia: muito tempo E acerto baixo conhecido.
  const timeSink = [...(data?.minutesByDiscipline ?? [])]
    .map((row) => ({
      ...row,
      accuracy:
        (row as { accuracy?: number }).accuracy ??
        (data?.weakDisciplines ?? []).find(
          (weak) => weak.name === row.name,
        )?.accuracy,
    }))
    .filter(
      (row) =>
        row.minutes >= 90 && row.accuracy != null && row.accuracy <= 60,
    )
    .sort((a, b) => b.minutes - a.minutes)[0];
  // Gate da redacao (6.10.25): histórico parado fala sem prova e sem
  // exclusão da discursiva; prova perto também ativa.
  const redacaoAtiva =
    (data?.essays ?? 0) > 0 &&
    ((data?.daysToExam != null &&
      data.daysToExam >= 0 &&
      data.daysToExam <= 60) ||
      (data?.redacaoTraining?.daysSinceLast != null &&
        data.redacaoTraining.daysSinceLast >= 14));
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
    quietWindow: sanitizeMentorNativeQuietWindow(quietWindow),
    simuladoAtivo: mentorMockSignalApplies(data ?? {}),
    discursivaAtiva: mentorEssaySignalApplies(data ?? {}),
    editalAtivo: mentorEditalSignalApplies(data ?? {}),
    tempoMateriaMinutos: Math.max(0, Math.round(timeSink?.minutes ?? 0)),
    redacoes: redacaoAtiva ? Math.max(0, Math.round(data?.essays ?? 0)) : 0,
  };
}

export type MentorGuardBlockReason =
  | "pausado"
  | "silencio_noturno"
  | "ja_estudou_hoje"
  | "sem_revisao_vencida"
  | "sem_reteste_vencido"
  | "sequencia_curta"
  | "sem_simulado_abaixo_meta"
  | "sem_discursiva_pendente"
  | "sem_cobertura_baixa"
  | "sem_tempo_materia"
  | "sem_redacao";

/**
 * O recado deve calar no disparo? Só proativo com intent conhecido, só com
 * retrato do mesmo dia local (pausa e silêncio noturno valem enquanto
 * estiverem vigentes, porque carregam o próprio prazo/relógio).
 * Intent desconhecido ou campo ausente: passthrough, nunca bloqueio.
 */
export function mentorGuardBlockReason(
  guard: MentorNativeGuard | null | undefined,
  input: { intent?: string | null; kind?: string | null; now?: number },
): MentorGuardBlockReason | null {
  if (!guard || !input?.intent) return null;
  if (input.kind === "follow_up" || input.kind === "test") return null;
  const now = input.now ?? Date.now();
  if (guard.pausedUntil != null && guard.pausedUntil > now) return "pausado";
  if (mentorNativeInQuietWindow(now, guard.quietWindow))
    return "silencio_noturno";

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
    case "simulado":
      return guard.simuladoAtivo === false ? "sem_simulado_abaixo_meta" : null;
    case "discursiva":
      return guard.discursivaAtiva === false ? "sem_discursiva_pendente" : null;
    case "edital_cobertura":
      return guard.editalAtivo === false ? "sem_cobertura_baixa" : null;
    case "tempo_materia":
      return guard.tempoMateriaMinutos != null && guard.tempoMateriaMinutos <= 0
        ? "sem_tempo_materia"
        : null;
    case "redacao":
      return guard.redacoes != null && guard.redacoes <= 0
        ? "sem_redacao"
        : null;
    default:
      // Intent desconhecido (ou sem campo no guard): passthrough.
      return null;
  }
}
