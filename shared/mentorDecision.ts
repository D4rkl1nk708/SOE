/**
 * Filtro do motor (F1): gates duros, score auditável e motivo por item.
 *
 * Nada aqui entrega. A decisão é gravada e consultada só pelo time. Regra pura:
 * sem storage, sem rede, sem IA.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "./types";
import type { MentorOpportunity } from "./mentorOpportunity";
import type { MentorStudentModel } from "./mentorModel";
import { localDayISO } from "./localDay";

export const MENTOR_DECISION_REASONS = [
  "time_sensitive",
  "changed",
  "ready_for_decision",
  "new_opportunity",
  "moot",
  "already_handled",
  "not_useful_now",
  "preferences",
  "stale",
  "ritmo",
  "low_confidence",
  "nome_topico_com_digito",
  "quiet_hours",
  "repeat_ignored",
] as const;

export type MentorDecisionReason = (typeof MENTOR_DECISION_REASONS)[number];

export type MentorDecision = MentorOpportunityDecision & {
  reason: MentorDecisionReason;
};

export const MENTOR_PUSH_THRESHOLD = 0.62;
export const MENTOR_CARD_THRESHOLD = 0.35;

export const MENTOR_MIN_EVIDENCE = 2;
export const MENTOR_QUIET_FROM_HOUR = 22;
export const MENTOR_QUIET_TO_HOUR = 7;
export const MENTOR_REPEAT_DISMISSALS = 2;
export const MENTOR_REPEAT_WINDOW_DAYS = 30;
export const MENTOR_REPEAT_BLOCK_DAYS = 14;
export const MENTOR_SAME_KEY_ACCEPTED_DAYS = 7;
export const MENTOR_SAME_KEY_DISMISSED_DAYS = 30;
/** Um push só pode ser agendado até 3 h à frente do momento da decisão. */
export const MENTOR_PUSH_HORIZON_MS = 3 * 60 * 60 * 1000;

export interface MentorQuietHours {
  enabled: boolean;
  fromHour: number;
  toHour: number;
}

export interface MentorPushRhythm {
  pushesLeft: number;
  questionToday: boolean;
  lastPushAt: number | null;
}

export interface MentorScoreBreakdown {
  value: number;
  urgency: number;
  novelty: number;
  timing: number;
  confidence: number;
  penalty: number;
}

const DAY = 86_400_000;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function daysAgo(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return (now - at) / DAY;
}

/** Hora local dentro da janela silenciosa (22h às 7h por padrão). */
export function inQuietHours(
  hour: number,
  quiet: MentorQuietHours = {
    enabled: true,
    fromHour: MENTOR_QUIET_FROM_HOUR,
    toHour: MENTOR_QUIET_TO_HOUR,
  },
): boolean {
  if (!quiet?.enabled) return false;
  const from = Math.max(0, Math.min(23, Math.round(quiet.fromHour)));
  const to = Math.max(0, Math.min(23, Math.round(quiet.toHour)));
  const h = Math.max(0, Math.min(23, Math.round(hour)));
  if (from === to) return false;
  return from < to ? h >= from && h < to : h >= from || h < to;
}

/** O mesmo item já foi aceito ou dispensado recentemente? */
function sameKeyState(
  opportunity: MentorOpportunity,
  history: MentorOpportunityRecord[],
  now: number,
): "accepted" | "dismissed" | "ignored" | null {
  for (const row of history) {
    if (row.key !== opportunity.key) continue;
    const age = daysAgo(row.reactionAt ?? row.createdAt, now);
    if (age == null) continue;
    if (row.state === "accepted" && age <= MENTOR_SAME_KEY_ACCEPTED_DAYS) {
      return "accepted";
    }
    if (row.state === "dismissed" && age <= MENTOR_SAME_KEY_DISMISSED_DAYS) {
      return "dismissed";
    }
  }
  return null;
}

/** Dispensa explícita ou automática (24 h sem ação) contam igual. */
function isDismissal(row: MentorOpportunityRecord): boolean {
  return row.state === "dismissed" || row.state === "ignored";
}

/** O tópico foi dispensado nos últimos 30 dias? (card da F2) */
export function mentorTopicDismissedRecently(
  opportunity: MentorOpportunity,
  history: MentorOpportunityRecord[],
  now: number,
): boolean {
  if (opportunity.topicId == null) return false;
  return (history ?? []).some((row) => {
    if (row.topicId !== opportunity.topicId) return false;
    if (row.state !== "dismissed") return false;
    const age = daysAgo(row.reactionAt ?? row.createdAt, now);
    return age != null && age <= MENTOR_SAME_KEY_DISMISSED_DAYS;
  });
}

/** Duas dispensas do mesmo tipo em 30 dias bloqueiam o tipo por 14 dias. */
export function mentorRepeatIgnored(
  kind: MentorOpportunity["kind"],
  history: MentorOpportunityRecord[],
  now: number,
): boolean {
  const dismissals = (history ?? [])
    .filter((row) => row.kind === kind && isDismissal(row))
    .map((row) => daysAgo(row.reactionAt ?? row.createdAt, now))
    .filter(
      (age): age is number => age != null && age <= MENTOR_REPEAT_WINDOW_DAYS,
    );
  if (dismissals.length < MENTOR_REPEAT_DISMISSALS) return false;
  const last = Math.min(...dismissals);
  return last <= MENTOR_REPEAT_BLOCK_DAYS;
}

function numericEvidence(opportunity: MentorOpportunity): number {
  return (opportunity.evidence ?? []).filter((row) =>
    /\d/.test(String(row.value ?? "")),
  ).length;
}

function scoreOpportunity(input: {
  opportunity: MentorOpportunity;
  model: MentorStudentModel;
  now: number;
  history: MentorOpportunityRecord[];
}): MentorScoreBreakdown {
  const { opportunity, model, now, history } = input;
  // F1 não usa peso aprendido (F4): valor neutro; a disciplina entra no score
  // quando o aprendizado existir.
  const value = 1;
  const urgency = clamp01(opportunity.urgency);

  const sameTopic = (history ?? []).filter((row) => {
    if (row.topicId !== opportunity.topicId) return false;
    const age = daysAgo(row.createdAt, now);
    return age != null && age <= 14;
  }).length;
  const novelty = clamp01(1 - Math.min(0.75, sameTopic * 0.25));

  const hour = new Date(now).getHours();
  const inWindow =
    model.studyWindow != null &&
    hour >= model.studyWindow.fromHour &&
    hour < model.studyWindow.toHour;
  const timing = inWindow ? 1 : model.studyWindow == null ? 0.6 : 0.2;

  const confidence = clamp01(
    numericEvidence(opportunity) / MENTOR_MIN_EVIDENCE,
  );
  const penalty = mentorRepeatIgnored(opportunity.kind, history, now) ? 0.3 : 0;

  return { value, urgency, novelty, timing, confidence, penalty };
}

function scoreOf(breakdown: MentorScoreBreakdown): number {
  const raw =
    0.3 * breakdown.value +
    0.25 * breakdown.urgency +
    0.2 * breakdown.novelty +
    0.25 * breakdown.timing -
    breakdown.penalty;
  return Math.round(clamp01(raw) * 1000) / 1000;
}

function decision(
  input: {
    action: "send" | "skip";
    reason: MentorDecisionReason;
    channel: "card" | "push";
    now: number;
  },
  breakdown: MentorScoreBreakdown,
): MentorDecision {
  return {
    action: input.action,
    reason: input.reason,
    channel: input.channel,
    score: scoreOf(breakdown),
    breakdown,
    at: input.now,
  };
}

/**
 * Decide um item. Gates duros na ordem do desenho; só quem passa pontua.
 *
 * A F1 grava a decisão de card e a de push para medir a janela e o teto, mas
 * não entrega nenhuma das duas.
 */
export function decideMentorOpportunity(input: {
  opportunity: MentorOpportunity;
  model: MentorStudentModel;
  now: number;
  channel: "card" | "push";
  history: MentorOpportunityRecord[];
  rhythm: MentorPushRhythm;
  quietHours?: MentorQuietHours;
  dailyCap?: number;
}): MentorDecision {
  const { opportunity, model, now, channel, history = [], rhythm } = input;
  const breakdown = scoreOpportunity({ opportunity, model, now, history });
  const skip = (reason: MentorDecisionReason) =>
    decision({ action: "skip", reason, channel, now }, breakdown);

  if (opportunity.validUntil <= now) return skip("stale");
  if (opportunity.prepared.count === 0) return skip("moot");

  const previous = sameKeyState(opportunity, history, now);
  if (previous === "accepted") return skip("already_handled");
  if (previous === "dismissed") return skip("already_handled");
  // Dispensar vale 30 dias no tópico (F2), não só na chave do dia.
  if (mentorTopicDismissedRecently(opportunity, history, now)) {
    return skip("already_handled");
  }
  if (mentorRepeatIgnored(opportunity.kind, history, now)) {
    return skip("repeat_ignored");
  }

  // Dia da prova: nenhum push e nenhum texto de fila, atraso ou comparação.
  if (model.daysToExam === 0) return skip("not_useful_now");

  if (channel === "push") {
    const hour = new Date(now).getHours();
    if (
      inQuietHours(
        hour,
        input.quietHours ?? {
          enabled: true,
          fromHour: MENTOR_QUIET_FROM_HOUR,
          toHour: MENTOR_QUIET_TO_HOUR,
        },
      )
    ) {
      return skip("quiet_hours");
    }
    if (rhythm.pushesLeft <= 0) return skip("ritmo");
    if (rhythm.questionToday) return skip("ritmo");
  }

  if (numericEvidence(opportunity) < MENTOR_MIN_EVIDENCE) {
    return skip("low_confidence");
  }

  const score = scoreOf(breakdown);
  const threshold =
    channel === "push" ? MENTOR_PUSH_THRESHOLD : MENTOR_CARD_THRESHOLD;
  if (score < threshold) return skip("not_useful_now");

  const reason: MentorDecisionReason =
    opportunity.urgency >= 0.6 ? "time_sensitive" : "new_opportunity";
  return {
    action: "send",
    reason,
    channel,
    score,
    breakdown,
    at: now,
  };
}

/** Fim do horizonte de push: a validade do item ou agora + 3 h, o que vier antes. */
export function mentorPushHorizonEnd(
  opportunity: MentorOpportunity,
  now: number,
): number {
  return Math.min(opportunity.validUntil, now + MENTOR_PUSH_HORIZON_MS);
}

/** A hora local do "agora" que o agendamento usa; exportado para os testes. */
export function mentorDecisionHour(now: number): number {
  return new Date(now).getHours();
}

/** Dia local da decisão, no fuso do aparelho. */
export function mentorDecisionDay(now: number): string {
  return localDayISO(new Date(now));
}
