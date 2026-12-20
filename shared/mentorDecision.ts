/**
 * Filtro do motor (F1): gates de conteúdo, score auditável e motivo por item.
 *
 * Nada aqui entrega. A decisão é gravada e consultada só pelo time. Regra pura:
 * sem storage, sem rede, sem IA. Sem portão de tempo/quantidade: ignore ou
 * dispensa repetida, tópico dispensado, ritmo de push e fora da janela de
 * estudo são medição no breakdown, nunca motivo para calar — o Mentor fala
 * a hora que quiser e quanto quiser. Só calam validade vencida, item sem
 * preparo, o mesmo item já resolvido pelo aluno, dia da prova e falta de
 * evidência verificável.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "./types";
import type { MentorOpportunity } from "./mentorOpportunity";
import type { MentorStudentModel } from "./mentorModel";
import { localDayISO } from "./localDay";
import { mentorValidityExpired } from "./mentorPolicy";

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
  "repeat_ignored",
] as const;

export type MentorDecisionReason = (typeof MENTOR_DECISION_REASONS)[number];

export type MentorDecision = MentorOpportunityDecision & {
  reason: MentorDecisionReason;
};

export const MENTOR_PUSH_THRESHOLD = 0.62;
export const MENTOR_CARD_THRESHOLD = 0.35;

export const MENTOR_MIN_EVIDENCE = 2;
/** Legado de medição: dispensa repetida não bloqueia mais tipo nenhum. */
export const MENTOR_REPEAT_DISMISSALS = 2;
export const MENTOR_REPEAT_WINDOW_DAYS = 30;
export const MENTOR_REPEAT_BLOCK_DAYS = 14;
export const MENTOR_SAME_KEY_ACCEPTED_DAYS = 7;
export const MENTOR_SAME_KEY_DISMISSED_DAYS = 30;
/** Um push só pode ser agendado até 3 h à frente do momento da decisão. */
export const MENTOR_PUSH_HORIZON_MS = 3 * 60 * 60 * 1000;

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

/**
 * O MESMO item (mesma chave) já foi aceito ou dispensado pelo aluno?
 * Sem janela temporal: não é cooldown, é o item já resolvido — entregar
 * de novo seria repetir o que ele já decidiu. Item novo (outra chave),
 * mesmo do mesmo tópico/tipo, nunca herda isto.
 */
function sameKeyState(
  opportunity: MentorOpportunity,
  history: MentorOpportunityRecord[],
  _now: number,
): "accepted" | "dismissed" | "ignored" | null {
  for (const row of history) {
    if (row.key !== opportunity.key) continue;
    if (row.state === "accepted") return "accepted";
    if (row.state === "dismissed") return "dismissed";
  }
  return null;
}

/** Dispensa explícita ou automática (24 h sem ação) contam igual. */
function isDismissal(row: MentorOpportunityRecord): boolean {
  return row.state === "dismissed" || row.state === "ignored";
}

/** Medição: o tópico foi dispensado nos últimos 30 dias? Não cala. */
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

/** Medição: duas dispensas do mesmo tipo em 30 dias. Não bloqueia. */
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
  // Score é conteúdo: valor, urgência e confiança. Novidade, janela de
  // estudo (timing) e dispensa repetida (penalty) ficam no breakdown como
  // medição — fora da janela ou fato repetido não derruba o score a ponto
  // de calar.
  const raw =
    0.4 * breakdown.value +
    0.3 * breakdown.urgency +
    0.3 * breakdown.confidence;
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
 * Decide um item. Gates de conteúdo na ordem do desenho; só quem passa pontua.
 * Ritmo de push, teto, dispensa de tópico/tipo e janela de estudo não
 * calam: são medição. A F1 grava a decisão de card e a de push, mas não
 * entrega nenhuma das duas.
 */
export function decideMentorOpportunity(input: {
  opportunity: MentorOpportunity;
  model: MentorStudentModel;
  now: number;
  channel: "card" | "push";
  history: MentorOpportunityRecord[];
  rhythm: MentorPushRhythm;
  dailyCap?: number;
}): MentorDecision {
  const { opportunity, model, now, channel, history = [], rhythm } = input;
  const breakdown = scoreOpportunity({ opportunity, model, now, history });
  const skip = (reason: MentorDecisionReason) =>
    decision({ action: "skip", reason, channel, now }, breakdown);

  if (mentorValidityExpired(opportunity.validUntil, now)) return skip("stale");
  if (opportunity.prepared.count === 0) return skip("moot");

  const previous = sameKeyState(opportunity, history, now);
  if (previous === "accepted") return skip("already_handled");
  if (previous === "dismissed") return skip("already_handled");
  // Tópico dispensado / tipo ignorado repetido: medição no breakdown,
  // nunca cala item novo. Ritmo de push e teto idem (sem limite padrão;
  // teto explícito do aluno é conferido por quem entrega).
  void rhythm;
  void input.dailyCap;

  // Dia da prova: nenhum push e nenhum texto de fila, atraso ou comparação.
  if (model.daysToExam === 0) return skip("not_useful_now");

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
