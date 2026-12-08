import { addLocalDays, localDayFrom, localDayISO } from "./localDay";
import {
  MENTOR_DAILY_CAP_HARD,
  mentorDailyCapForDay,
  type MentorPolicyData,
} from "./mentorPolicy";

/**
 * Plano da semana do Mentor (6.10.2).
 *
 * O furo: o recado só nascia quando o aluno abria o app, então semana sem abrir
 * era semana muda. Agora, ao abrir, o app agenda os próximos 7 dias de uma vez:
 * o Android avisa com o app fechado e o histórico do que já saiu não muda.
 *
 * Regras, todas testáveis e sem janela de impedimento:
 *  - 7 dias, começando hoje;
 *  - hoje respeita o que já saiu/está agendado; dias futuros respeitam o teto
 *    do dia (1 a 3 automático, escolha do perfil até 12, disjuntor 8);
 *  - rotação de intenção: o mesmo tipo de recado não cai em dias seguidos;
 *    com um só tipo disponível, o plano usa dia sim, dia não;
 *  - horário espalhado dentro do dia, no mínimo 1 h entre recados; hoje começa
 *    em agora + 5 min, futuro usa 10 h e 20 h locais;
 *  - o plano é determinístico: mesma entrada, mesma saída (fácil de testar).
 */

export const MENTOR_WEEK_DAYS = 7;
/** Espaçamento mínimo entre recados (decisão do CTO em 6.10.2): 30 min. */
export const MENTOR_WEEK_MIN_GAP_MS = 30 * 60 * 1000;
export const MENTOR_WEEK_LEAD_MS = 5 * 60 * 1000;
/** Horas de entrega dos dias futuros (hora local). */
export const MENTOR_WEEK_FUTURE_HOURS = [10, 20];

export type MentorIntent =
  | "revisao_vencida"
  | "erro_recorrente"
  | "tempo_materia"
  | "dias_parado"
  | "redacao"
  | "prova_proxima";

/** Ordem de prioridade quando mais de um tipo tem dado. */
export const MENTOR_INTENTS: MentorIntent[] = [
  "revisao_vencida",
  "prova_proxima",
  "erro_recorrente",
  "dias_parado",
  "tempo_materia",
  "redacao",
];

/** Tipos de recado que têm dado real para citar agora. */
export function mentorIntentsWithData(
  data: MentorPolicyData = {},
): MentorIntent[] {
  const available = new Set<MentorIntent>();
  if ((data.pendingRevisions ?? 0) > 0) available.add("revisao_vencida");
  if ((data.daysToExam ?? NaN) >= 0 && data.daysToExam != null)
    available.add("prova_proxima");
  if (
    (data.recentErrors ?? []).some((error) => (error.count ?? 0) > 0) ||
    (data.recentErrors ?? []).length > 0
  )
    available.add("erro_recorrente");
  if ((data.daysWithoutStudy ?? 0) > 0) available.add("dias_parado");
  if ((data.minutesByDiscipline ?? []).some((row) => (row.minutes ?? 0) > 0))
    available.add("tempo_materia");
  if ((data.essays ?? 0) > 0) available.add("redacao");
  return MENTOR_INTENTS.filter((intent) => available.has(intent));
}

export interface MentorWeekSlot {
  /** 0 = hoje, 1 = amanhã, ... */
  dayOffset: number;
  /** Dia local `YYYY-MM-DD`. */
  day: string;
  /** Epoch ms da entrega. */
  at: number;
  intent: MentorIntent;
}

export interface MentorWeekPlanInput {
  now: number;
  days?: number;
  /** Escolha do perfil: 0/ausente = automático. */
  dailyCapChoice?: unknown;
  deliveredToday?: number;
  pendingToday?: number;
  /** Tipos com dado real, em ordem de prioridade. */
  intents: MentorIntent[];
}

function startOfLocalDay(dayIso: string): number {
  const [year, month, date] = dayIso.split("-").map(Number);
  return new Date(year, (month || 1) - 1, date || 1, 0, 0, 0, 0).getTime();
}

/** Início do dia local em epoch ms (`dayOffset` dias a partir de `now`). */
export function mentorWeekDayStart(now: number, dayOffset: number): number {
  const base = localDayFrom(new Date(now)) ?? localDayISO(new Date(now));
  const day = addLocalDays(base, dayOffset);
  return startOfLocalDay(day);
}

/** Horários de um dia: hoje começa em agora+5min; futuro usa 10h e 20h. */
function dayTimes(now: number, dayOffset: number, count: number): number[] {
  if (count <= 0) return [];
  const start = mentorWeekDayStart(now, dayOffset);
  const end = start + 24 * 60 * 60 * 1000;

  if (dayOffset === 0) {
    // Nunca no passado: no fim do dia `last` já venceu (`end - 5min`), e o plano
    // devolvia 23:55 às 23:56. O piso é sempre agora + 5 min.
    const floor = now + MENTOR_WEEK_LEAD_MS;
    const first = floor;
    const last = Math.max(floor, end - MENTOR_WEEK_LEAD_MS);
    const span = last - first;
    if (count === 1 || span < MENTOR_WEEK_MIN_GAP_MS) return [first];
    const usable = Math.min(
      count,
      Math.max(1, Math.floor(span / MENTOR_WEEK_MIN_GAP_MS) + 1),
    );
    const step = span / Math.max(1, usable - 1);
    return Array.from({ length: usable }, (_, index) =>
      Math.round(first + step * index),
    );
  }

  // Um recado no dia futuro sai de manhã; dois, manhã e noite.
  const hours = MENTOR_WEEK_FUTURE_HOURS.slice(0, Math.min(count, 2));
  return hours
    .map((hour) => start + hour * 60 * 60 * 1000)
    .filter((time) => time > now)
    .map((time) => Math.max(time, now + MENTOR_WEEK_LEAD_MS));
}

/** Escolhe as intenções do dia, sem repetir a do dia anterior. */
function dayIntents(
  intents: MentorIntent[],
  dayOffset: number,
  count: number,
  previous: MentorIntent | null,
): MentorIntent[] {
  if (count <= 0 || intents.length === 0) return [];
  const ordered = intents.filter((intent) => intent !== previous);
  const pool = ordered.length > 0 ? ordered : intents;
  return Array.from(
    { length: Math.min(count, pool.length) },
    (_, index) => pool[(dayOffset + index) % pool.length],
  );
}

/**
 * Plano dos próximos dias. Sem intenção com dado (`intents` vazio), devolve
 * lista vazia: sem dado real não existe recado, por mais teto que sobre.
 */
export function planMentorWeek(input: MentorWeekPlanInput): MentorWeekSlot[] {
  const days = Math.max(
    1,
    Math.min(14, Math.round(input.days ?? MENTOR_WEEK_DAYS)),
  );
  const intents = Array.from(new Set(input.intents ?? []));
  if (intents.length === 0) return [];

  const cap = Math.min(
    MENTOR_DAILY_CAP_HARD,
    mentorDailyCapForDay(input.dailyCapChoice, intents.length),
  );
  const slots: MentorWeekSlot[] = [];
  let previous: MentorIntent | null = null;

  for (let dayOffset = 0; dayOffset < days; dayOffset += 1) {
    // Com um tipo só, dia sim dia não: repetir em dias seguidos é o que o
    // dono não quer ler.
    if (intents.length === 1 && dayOffset % 2 === 1) continue;

    const today =
      dayOffset === 0
        ? Math.max(
            0,
            cap -
              Math.max(0, input.deliveredToday ?? 0) -
              Math.max(0, input.pendingToday ?? 0),
          )
        : 0;
    const count =
      dayOffset === 0
        ? Math.min(cap, today)
        : intents.length >= 3
          ? Math.min(cap, 2)
          : Math.min(cap, 1);
    if (count <= 0) continue;

    const chosen = dayIntents(intents, dayOffset, count, previous);
    const times = dayTimes(input.now, dayOffset, chosen.length);
    const day = addLocalDays(localDayISO(new Date(input.now)), dayOffset);

    chosen.slice(0, times.length).forEach((intent, index) => {
      slots.push({ dayOffset, day, at: times[index], intent });
    });
    previous = chosen[chosen.length - 1] ?? previous;
  }

  return slots;
}

/** Como falar do dia no texto ("hoje", "amanhã", "em 3 dias"). */
export function mentorDayLabel(dayOffset: number): string {
  if (dayOffset <= 0) return "hoje";
  if (dayOffset === 1) return "amanhã";
  return `em ${dayOffset} dias`;
}

export function mentorIntentLabel(intent: MentorIntent): string {
  switch (intent) {
    case "revisao_vencida":
      return "revisão vencida";
    case "erro_recorrente":
      return "erro que se repete";
    case "tempo_materia":
      return "tempo dedicado por matéria";
    case "dias_parado":
      return "dias sem estudar";
    case "redacao":
      return "redação";
    case "prova_proxima":
      return "prova próxima";
  }
}

/**
 * Prompt de UM recado planejado. Curto de propósito: a IA escreve duas frases,
 * o guard confere o número e o template determinístico é o plano B.
 */
export function mentorIntentPrompt(input: {
  intent: MentorIntent;
  dayOffset: number;
  data: MentorPolicyData;
  facts?: string[];
}): string {
  const data = input.data ?? {};
  const lines: string[] = [];
  if (data.pendingRevisions != null)
    lines.push(`- Revisões vencidas: ${data.pendingRevisions}`);
  const revisions = (data.todayRevisions ?? []).slice(0, 4);
  if (revisions.length > 0) {
    lines.push(
      `- Revisões de hoje: ${revisions
        .map((revision) =>
          [revision.discipline, revision.topic].filter(Boolean).join(" > "),
        )
        .join("; ")}`,
    );
  }
  if (data.daysToExam != null)
    lines.push(`- Dias até a prova mais próxima: ${data.daysToExam}`);
  const weak = (data.weakDisciplines ?? []).slice(0, 3);
  if (weak.length > 0) {
    lines.push(
      `- Disciplinas com acerto baixo: ${weak
        .map((row) => `${row.name} ${row.accuracy ?? "?"}%`)
        .join("; ")}`,
    );
  }
  const errors = (data.recentErrors ?? []).slice(0, 3);
  if (errors.length > 0) {
    lines.push(
      `- Erros recentes: ${errors
        .map((row) => `${row.topic ?? "?"} (${row.count ?? 0} erros)`)
        .join("; ")}`,
    );
  }
  if (data.daysWithoutStudy != null)
    lines.push(`- Dias sem estudar: ${data.daysWithoutStudy}`);
  if (data.accuracy != null) lines.push(`- Acerto geral: ${data.accuracy}%`);
  if (data.questionsResolved != null)
    lines.push(`- Questões resolvidas: ${data.questionsResolved}`);
  const minutes = (data.minutesByDiscipline ?? []).slice(0, 3);
  if (minutes.length > 0) {
    lines.push(
      `- Tempo por matéria: ${minutes
        .map((row) => `${row.name} ${row.minutes} minutos`)
        .join("; ")}`,
    );
  }
  if (data.essays != null) lines.push(`- Redações entregues: ${data.essays}`);
  const facts = (input.facts ?? []).slice(0, 6);
  if (facts.length > 0) lines.push(`- Fatos do aluno: ${facts.join(" | ")}`);

  return `Você é o Mentor SOE. Escreva UM recado proativo de no máximo 2 frases, para o aluno receber ${mentorDayLabel(input.dayOffset)} por notificação.
Assunto deste recado: ${mentorIntentLabel(input.intent)}. Fale só desse assunto.
Regras: cite pelo menos um dado real da lista, use exatamente os números que estão nela, não invente nada, não use clichê ("foco", "disciplina", "não desista", "você consegue"), não repita recado anterior, não escreva JSON nem aspas.
Responda só o texto do recado.

DADOS:
${lines.join("\n") || "- Nenhum dado real disponível: responda apenas VAZIO."}`;
}

/** Texto determinístico do plano B, por assunto, sem IA. */
export function mentorIntentFallback(
  intent: MentorIntent,
  data: MentorPolicyData,
): string | null {
  const d = data ?? {};
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;

  if (intent === "prova_proxima" && d.daysToExam != null) {
    return `Faltam ${plural(d.daysToExam, "dia", "dias")} para a prova mais próxima. Hoje rende mais revisar o que já está vencido do que abrir matéria nova.`;
  }
  if (intent === "revisao_vencida" && (d.pendingRevisions ?? 0) > 0) {
    const weak = (d.weakDisciplines ?? [])
      .filter((row) => row.name)
      .sort((a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100))[0];
    return `Você tem ${plural(d.pendingRevisions!, "revisão vencida", "revisões vencidas")}. ${
      weak ? `Comece por ${weak.name}.` : "Comece pela mais antiga."
    }`;
  }
  const repeated = (d.recentErrors ?? [])
    .filter((error) => (error.count ?? 0) > 0)
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  if (intent === "erro_recorrente" && repeated) {
    return `Você errou ${plural(repeated.count!, "questão", "questões")} em ${repeated.topic ?? repeated.discipline ?? "um ponto só"}. Vale refazer esse ponto antes de simulado novo.`;
  }
  if (intent === "dias_parado" && (d.daysWithoutStudy ?? 0) > 0) {
    return `Faz ${plural(d.daysWithoutStudy!, "dia", "dias")} sem estudar. Uma revisão curta hoje já recoloca o ritmo.`;
  }
  const minutes = (d.minutesByDiscipline ?? [])
    .filter((row) => (row.minutes ?? 0) > 0)
    .sort((a, b) => b.minutes - a.minutes)[0];
  if (intent === "tempo_materia" && minutes) {
    return `Seu maior tempo foi em ${minutes.name}, com ${plural(minutes.minutes, "minuto", "minutos")}. Confira se o acerto acompanhou esse esforço.`;
  }
  if (intent === "redacao" && (d.essays ?? 0) > 0) {
    return `Você já entregou ${plural(d.essays!, "redação", "redações")}. Uma reescrita do último tema fixa mais que uma redação nova.`;
  }
  return null;
}
