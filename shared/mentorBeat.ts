import { MENTOR_DAILY_CAP_HARD, clampMentorDailyCap } from "./mentorPolicy";

/**
 * Planejamento dos recados proativos (6.10.1).
 *
 * O celular já sabe entregar o recado na hora marcada; o que faltava era
 * decidir QUANDO marcar. A regra é simples e sem janela de impedimento:
 *
 *  - o teto do dia manda: quantos já foram entregues hoje + quantos já estão
 *    agendados para hoje descontam do teto (teto 4 padrão, 1 a 8);
 *  - os horários são espalhados no resto do dia, nunca todos em "agora + 60s",
 *    para o aluno não receber quatro recados seguidos;
 *  - sobrando pouco dia, o horário encosta no que resta, com espaçamento
 *    mínimo; não existe faixa proibida (3h da manhã vale se houver assunto);
 *  - sem espaço nenhum e sem teto livre, devolve lista vazia (silêncio).
 *
 * Função pura, mesma conta nas duas pontas (servidor e celular).
 */

export const MENTOR_BEAT_LEAD_MS = 5 * 60 * 1000;
export const MENTOR_BEAT_MIN_GAP_MS = 60 * 60 * 1000;

export interface MentorBeatPlanInput {
  /** Epoch ms de agora. */
  now: number;
  /** Teto do dia (1..8). */
  dailyCap?: number | null;
  /** Recados efetivamente entregues hoje (mentorTurn delivered). */
  deliveredToday?: number | null;
  /** Recados já agendados e ainda pendentes para hoje. */
  pendingToday?: number | null;
  /** Fim do dia local em epoch ms (padrão: meia-noite local, fim do dia). */
  dayEnd?: number;
}

export interface MentorBeatPlan {
  /** Teto já ajustado para 1..8. */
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

/** Quantos recados ainda cabem hoje (nunca negativo). */
export function mentorBeatRemaining(input: MentorBeatPlanInput): number {
  // Aqui o teto já vem decidido (1..8): 0 significa "automático" e quem resolve
  // isso é `mentorDailyCapForDay`, não esta conta.
  const cap = Math.max(
    1,
    Math.min(MENTOR_DAILY_CAP_HARD, Math.round(input.dailyCap ?? 1)),
  );
  const used =
    Math.max(0, Math.round(input.deliveredToday ?? 0)) +
    Math.max(0, Math.round(input.pendingToday ?? 0));
  return Math.max(0, cap - used);
}

/**
 * Horários para os recados que faltam hoje.
 *
 * Devolve no máximo `remaining` marcas, espalhadas entre agora+5min e o fim do
 * dia. Se o dia já acabou (ou sobrou menos que o espaçamento mínimo), devolve
 * uma marca só, logo à frente: sem janela de impedimento, o recado sai de
 * madrugada igual.
 */
export function planMentorBeatTimes(input: MentorBeatPlanInput): number[] {
  const remaining = mentorBeatRemaining(input);
  if (remaining <= 0) return [];

  const now = input.now;
  const first = now + MENTOR_BEAT_LEAD_MS;
  const dayEnd =
    typeof input.dayEnd === "number" && input.dayEnd > now
      ? input.dayEnd
      : mentorBeatDayEnd(now);
  const usableEnd = dayEnd - MENTOR_BEAT_LEAD_MS;
  const span = usableEnd - first;

  if (span < MENTOR_BEAT_MIN_GAP_MS) return [first];

  const slots = Math.min(
    remaining,
    Math.max(1, Math.floor(span / MENTOR_BEAT_MIN_GAP_MS) + 1),
  );
  const step = span / Math.max(1, slots - 1);
  return Array.from({ length: slots }, (_, index) =>
    Math.round(first + step * index),
  );
}

/** Primeiro horário livre (o que o próximo recado usa). */
export function nextMentorBeatTime(input: MentorBeatPlanInput): number | null {
  return planMentorBeatTimes(input)[0] ?? null;
}
