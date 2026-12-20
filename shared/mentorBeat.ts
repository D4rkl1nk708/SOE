import { mentorDailyCapLimits } from "./mentorPolicy";

/**
 * Planejamento dos recados proativos.
 *
 * Sem teto padrão, sem silêncio e sem espaçamento mínimo: o Mentor fala
 * a hora que quiser e quanto quiser. Só existe limite se o aluno
 * configurou um número explicitamente (`dailyCap` finito e positivo) —
 * aí entregues + agendados de hoje descontam dele. Sem limite, o plano
 * devolve o próximo horário imediato e o ciclo seguinte planeja de novo
 * (quantos recados saem quem decide é quem tem os assuntos, não um teto).
 * Não existe faixa proibida: 3h da manhã vale se houver assunto.
 *
 * Função pura, mesma conta nas duas pontas (servidor e celular).
 */

export const MENTOR_BEAT_LEAD_MS = 5 * 60 * 1000;
/** Legado: era o espaçamento mínimo de 60 min. Sem espaçamento — zero. */
export const MENTOR_BEAT_MIN_GAP_MS = 0;

export interface MentorBeatPlanInput {
  /** Epoch ms de agora. */
  now: number;
  /** Teto explícito do aluno; ausente/0/infinito = sem limite. */
  dailyCap?: number | null;
  /** Recados efetivamente entregues hoje (mentorTurn delivered). */
  deliveredToday?: number | null;
  /** Recados já agendados e ainda pendentes para hoje. */
  pendingToday?: number | null;
  /** Fim do dia local em epoch ms (padrão: meia-noite local, fim do dia). */
  dayEnd?: number;
}

export interface MentorBeatPlan {
  /** Teto explícito, ou infinito quando sem limite. */
  dailyCap: number;
  deliveredToday: number;
  pendingToday: number;
  /** Quantos recados ainda cabem hoje. */
  remaining: number;
  /** Horários livres, em epoch ms, em ordem. */
  times: number[];
}

/**
 * Fim do "dia" do agendador: meia-noite local (6.10.2).
 *
 * Antes era 22h, o que era uma janela de impedimento disfarçada: depois das 22h
 * o recado não tinha para onde ser espalhado. Agora o dia é o dia.
 */
export function mentorBeatDayEnd(now: number): number {
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + 1);
  return end.getTime();
}

/**
 * Quantos recados ainda cabem hoje: infinito sem teto explícito; com
 * teto que o aluno configurou, o que sobra dele (nunca negativo).
 */
export function mentorBeatRemaining(input: MentorBeatPlanInput): number {
  if (!mentorDailyCapLimits(input.dailyCap)) {
    return Number.POSITIVE_INFINITY;
  }
  const cap = Math.round(input.dailyCap as number);
  const used =
    Math.max(0, Math.round(input.deliveredToday ?? 0)) +
    Math.max(0, Math.round(input.pendingToday ?? 0));
  return Math.max(0, cap - used);
}

/**
 * Horários para os recados que faltam hoje.
 *
 * Com teto explícito, devolve `remaining` marcas espalhadas entre
 * agora+5min e o fim do dia, sem espaçamento mínimo (pode encostar uma
 * na outra). Sem teto, devolve a próxima marca imediata — o ciclo
 * seguinte planeja a próxima; quantidade quem manda é o assunto, não o
 * relógio. Sem janela de impedimento: o recado sai de madrugada igual.
 */
export function planMentorBeatTimes(input: MentorBeatPlanInput): number[] {
  const remaining = mentorBeatRemaining(input);
  if (remaining <= 0) return [];

  const now = input.now;
  const first = now + MENTOR_BEAT_LEAD_MS;
  if (!Number.isFinite(remaining)) return [first];

  const dayEnd =
    typeof input.dayEnd === "number" && input.dayEnd > now
      ? input.dayEnd
      : mentorBeatDayEnd(now);
  const usableEnd = Math.max(first, dayEnd - MENTOR_BEAT_LEAD_MS);
  const span = usableEnd - first;
  if (remaining === 1 || span <= 0) {
    return Array.from({ length: remaining }, () => first);
  }
  const step = span / Math.max(1, remaining - 1);
  return Array.from({ length: remaining }, (_, index) =>
    Math.round(first + step * index),
  );
}

/** Primeiro horário livre (o que o próximo recado usa). */
export function nextMentorBeatTime(input: MentorBeatPlanInput): number | null {
  return planMentorBeatTimes(input)[0] ?? null;
}
