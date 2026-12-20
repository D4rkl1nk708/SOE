/**
 * Beat v2.1 (compartilhado servidor/celular): plano persistente com aging
 * e sinais de progresso. Sem teto padrão, sem gap e sem cooldown por
 * intent ignorado: limite só o que o aluno configurar explicitamente.
 * Nada aqui lê storage, rede ou IA: quem persiste é o chamador
 * (settings no servidor, Dexie no celular). Mora em shared/ para o espelho
 * local usar exatamente as mesmas regras, sem duplicar constante nem conta.
 */
import type { MentorPolicyData } from "./mentorPolicy";
import type { MentorIntent } from "./mentorWeek";
import type { MentorFeedbackEvent } from "./mentorProactiveV2";
import { addLocalDays, localDayFrom } from "./localDay";
import {
  MENTOR_DELIVERY_WINDOW_GRACE_MS,
  mentorDeliveryWindowStart,
  sanitizeMentorDeliveryWindows,
  type MentorDeliveryWindow,
} from "./mentorQuiet";

/** Legado: era o espaçamento mínimo de 30 min. Sem espaçamento — zero. */
export const MENTOR_BEAT_MIN_GAP_MS = 0;
export const MENTOR_RICH_INTENTS = [
  "simulado",
  "discursiva",
  "edital_cobertura",
] as const;

export type MentorExtraIntent =
  | "progresso"
  | "retorno_pausa"
  | "vespera_prova"
  | "dia_prova"
  | "pos_simulado"
  | "meta_semanal"
  | "checkin_semanal";
export type MentorBeatIntent = MentorIntent | MentorExtraIntent;

export const MENTOR_EXTRA_INTENTS: MentorExtraIntent[] = [
  "progresso",
  "retorno_pausa",
  "vespera_prova",
  "dia_prova",
  "pos_simulado",
  "meta_semanal",
  "checkin_semanal",
];

export function isMentorExtraIntent(
  intent: string | null | undefined,
): intent is MentorExtraIntent {
  return MENTOR_EXTRA_INTENTS.includes(intent as MentorExtraIntent);
}

/** Dados de progresso que a fotografia de déficit não carrega. */
export interface MentorWeeklyPlan {
  trigger: string;
  action: string;
  weekday: number;
  updatedAt: number;
}

export function sanitizeMentorWeeklyPlan(
  value: MentorWeeklyPlan | null | undefined,
): MentorWeeklyPlan | null {
  if (!value || typeof value !== "object") return null;
  const trigger = String(value.trigger ?? "")
    .trim()
    .slice(0, 160);
  const action = String(value.action ?? "")
    .trim()
    .slice(0, 160);
  const weekday =
    typeof value.weekday === "number" && Number.isFinite(value.weekday)
      ? Math.min(6, Math.max(0, Math.round(value.weekday)))
      : 1;
  if (!trigger && !action) return null;
  return {
    trigger,
    action,
    weekday,
    updatedAt: Number.isFinite(value.updatedAt)
      ? Math.round(value.updatedAt)
      : 0,
  };
}

export interface MentorProgressData {
  weeklyMinutes?: number | null;
  previousWeeklyMinutes?: number | null;
  studyDaysLast7?: number | null;
  weeklyPlan?: MentorWeeklyPlan | null;
  dailyGoalMinutes?: number | null;
  /** Dias de pausa antes do estudo de hoje (retorno), quando houve. */
  returnGapDays?: number | null;
  today?: string;
}

export interface MentorExtraSignal {
  intent: MentorExtraIntent;
  fingerprint: string;
  strength: number;
  fact: string;
  action: { route: string; label: string };
  /** Números reais citados no fato (guard). */
  numbers: number[];
  /** dayOffset em que o sinal vale; fora dele o motivo morreu. */
  targetDayOffset: number;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function dayDiff(a: string, b: string): number {
  const diff =
    (Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000;
  return Number.isFinite(diff) ? Math.round(diff) : 0;
}

/**
 * Sinais que não são déficit: comemoração, retorno, véspera/dia da prova,
 * pós-simulado e meta semanal. Só nascem de dado existente e com alvo de dia
 * curto, para não virarem ruído planejado para a semana inteira.
 * Fingerprint estável intent|assunto|faixa, igual ao núcleo, para
 * registro e dedupe do mesmo ciclo (não é portão temporal).
 */
export function buildMentorExtraSignals(
  data: MentorPolicyData = {},
  progress: MentorProgressData = {},
): MentorExtraSignal[] {
  const d = data ?? {};
  const signals: MentorExtraSignal[] = [];
  const today = progress.today ?? localDayFrom(new Date()) ?? "";
  const streak = d.streak;
  const studiedToday = Boolean(streak?.studiedToday);

  if (d.daysToExam === 0) {
    signals.push({
      intent: "dia_prova",
      fingerprint: "dia_prova|prova|critica",
      strength: 0.98,
      fact: "Hoje é o dia da prova. Chegue com tempo e leve só o essencial.",
      action: { route: "/mentor", label: "Abrir o Mentor" },
      numbers: [],
      targetDayOffset: 0,
    });
  } else if (d.daysToExam === 1) {
    signals.push({
      intent: "vespera_prova",
      fingerprint: "vespera_prova|prova|alta",
      strength: 0.95,
      fact: "A prova é amanhã, falta 1 dia. Hoje vale revisão leve do que já está vencido e encerrar cedo.",
      action: { route: "/revisions", label: "Revisão leve" },
      numbers: [1],
      targetDayOffset: 0,
    });
  }

  const mock = d.mockExam;
  if (mock?.date && today) {
    const mockDay = localDayFrom(mock.date) ?? "";
    const age = dayDiff(mockDay, today);
    if (age >= 0 && age <= 2) {
      const above = mock.cutoffPct != null && mock.scorePct >= mock.cutoffPct;
      signals.push({
        intent: "pos_simulado",
        fingerprint: `pos_simulado|${mockDay}|media`,
        strength: above ? 0.72 : 0.78,
        fact: above
          ? `Simulado fechado em ${mock.scorePct}%, acima da meta de ${mock.cutoffPct}%. O próximo passo é manter esse bloco e atacar o erro que sobrou.`
          : mock.weakestDiscipline
            ? `Simulado fechado em ${mock.scorePct}%. ${mock.weakestDiscipline} foi o bloco mais fraco${mock.weakestAccuracy != null ? `, com ${mock.weakestAccuracy}% de acerto` : ""}; comece a correção por ele.`
            : `Simulado fechado em ${mock.scorePct}%. Corrija os erros dele antes do próximo treino.`,
        action: { route: "/mock-exams", label: "Abrir simulados" },
        numbers: [
          mock.scorePct,
          ...(mock.cutoffPct != null ? [mock.cutoffPct] : []),
          ...(mock.weakestAccuracy != null ? [mock.weakestAccuracy] : []),
        ],
        targetDayOffset: 0,
      });
    }
  }

  if (studiedToday && (progress.returnGapDays ?? 0) >= 3) {
    const gap = Math.round(progress.returnGapDays!);
    signals.push({
      intent: "retorno_pausa",
      fingerprint: "retorno_pausa|retorno|media",
      strength: 0.7,
      fact: `Você voltou depois de ${plural(gap, "dia", "dias")} de pausa e já estudou hoje. Uma revisão curta amanhã recoloca o ritmo.`,
      action: { route: "/revisions", label: "Ver revisões" },
      numbers: [gap],
      targetDayOffset: 0,
    });
  }

  const weeklyGoal =
    progress.dailyGoalMinutes != null && progress.dailyGoalMinutes > 0
      ? Math.round(progress.dailyGoalMinutes) * 7
      : null;
  if (
    weeklyGoal != null &&
    progress.weeklyMinutes != null &&
    progress.weeklyMinutes >= weeklyGoal
  ) {
    const minutes = Math.round(progress.weeklyMinutes);
    signals.push({
      intent: "meta_semanal",
      fingerprint: "meta_semanal|semana|media",
      strength: 0.68,
      fact: `Meta da semana batida: ${plural(minutes, "minuto", "minutos")} estudados nos últimos 7 dias, acima da meta de ${weeklyGoal} minutos.`,
      action: { route: "/mentor", label: "Abrir o Mentor" },
      numbers: [minutes, 7, weeklyGoal],
      targetDayOffset: 0,
    });
  }

  if (studiedToday && streak && streak.current >= 7) {
    signals.push({
      intent: "progresso",
      fingerprint: "progresso|sequencia|media",
      strength: 0.66,
      fact: `Sequência de ${plural(streak.current, "dia", "dias")} de estudo, com hoje já registrado.`,
      action: { route: "/revisions", label: "Ver revisões" },
      numbers: [streak.current],
      targetDayOffset: 0,
    });
  } else if (
    studiedToday &&
    (d.pendingRevisions ?? -1) === 0 &&
    streak &&
    streak.current >= 3
  ) {
    signals.push({
      intent: "progresso",
      fingerprint: "progresso|fila-zerada|media",
      strength: 0.64,
      fact: `Fila de revisões zerada hoje, com sequência de ${plural(streak.current, "dia", "dias")} de estudo.`,
      action: { route: "/revisions", label: "Ver revisões" },
      numbers: [streak.current],
      targetDayOffset: 0,
    });
  }

  if (
    today &&
    d.daysToExam !== 0 &&
    d.daysToExam !== 1 &&
    (progress.weeklyMinutes != null || progress.studyDaysLast7 != null)
  ) {
    const plan = sanitizeMentorWeeklyPlan(progress.weeklyPlan);
    const weekday = plan?.weekday ?? 1;
    const todayDate = new Date(`${today}T12:00:00`);
    const diff = (weekday - todayDate.getDay() + 7) % 7;
    const targetDayOffset = diff;
    const weekStart = addLocalDays(today, -((todayDate.getDay() + 6) % 7));
    const minutes =
      progress.weeklyMinutes != null
        ? Math.max(0, Math.round(progress.weeklyMinutes))
        : null;
    const studyDays =
      progress.studyDaysLast7 != null
        ? Math.max(0, Math.min(7, Math.round(progress.studyDaysLast7)))
        : null;
    const digestParts: string[] = [];
    const numbers: number[] = [];
    if (minutes != null) {
      digestParts.push(
        `${plural(minutes, "minuto", "minutos")} de estudo nos últimos 7 dias`,
      );
      numbers.push(minutes, 7);
    }
    if (studyDays != null) {
      digestParts.push(
        `estudo em ${plural(studyDays, "dia", "dias")} dessa janela`,
      );
      numbers.push(studyDays);
    }
    if (
      minutes != null &&
      progress.previousWeeklyMinutes != null &&
      progress.previousWeeklyMinutes > 0
    ) {
      const previous = Math.round(progress.previousWeeklyMinutes);
      const delta = minutes - previous;
      if (delta !== 0) {
        digestParts.push(
          `${Math.abs(delta)} minutos ${delta > 0 ? "a mais" : "a menos"} que na semana anterior`,
        );
        numbers.push(Math.abs(delta));
      }
    }
    const digest =
      digestParts.length > 0
        ? `Resumo da semana: ${digestParts.join(", ")}.`
        : "Resumo da semana: ainda não há estudo registrado nos últimos 7 dias.";
    if (digestParts.length === 0) numbers.push(7);
    const planText =
      plan?.trigger && plan?.action
        ? `Seu plano: se ${plan.trigger}, então ${plan.action}. Esse gatilho apareceu nesta semana?`
        : "Para a próxima semana, escolha um gatilho concreto e uma ação curta: se acontecer o gatilho, então você faz a ação. Qual gatilho você quer usar?";
    signals.push({
      intent: "checkin_semanal",
      fingerprint: `checkin_semanal|${weekStart}|media`,
      strength: 0.6,
      fact: `${digest} ${planText}`,
      action: { route: "/profile#settings", label: "Ajustar plano semanal" },
      numbers,
      targetDayOffset,
    });
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

/**
 * Revalidação fresca de um extra agendado, com a fotografia de agora.
 * Extra NÃO passa por revalidateMentorRecado (que só conhece os 12+1
 * intents v2 e devolvia motivo_morto para todo extra — check-in,
 * progresso, meta, retorno, véspera e pós-simulado morriam no despacho
 * e a mensagem era apagada). Aqui: sinal vivo entrega o fato atual;
 * sinal ausente é motivo morto de verdade.
 */
export function revalidateMentorExtraRecado(input: {
  intent: string;
  data: MentorPolicyData;
  progress?: MentorProgressData;
}): { action: "deliver"; signal: MentorExtraSignal } | { action: "skip"; reason: "motivo_morto" } {
  const signal = buildMentorExtraSignals(input.data ?? {}, input.progress ?? {}).find(
    (row) => row.intent === input.intent,
  );
  if (!signal) return { action: "skip", reason: "motivo_morto" };
  return { action: "deliver", signal };
}

// ─── Ignore por intent (registro, sem cooldown) ─────────────────────────────

export interface MentorIntentCooldown {
  intent: string;
  count: number;
  until: number;
  cooldownDays: number;
}

/**
 * Legado: ignore/dispensa repetido já virou cooldown por intent (2 dias
 * dobrando até 14), calando o assunto no JS, no servidor e no worker.
 * Não vira mais: sempre mapa vazio, para todo chamador que filtrava por
 * `cooldowns.has(intent)` deixar de calar sem mudar código. Quem quer
 * menos pausa a intenção explicitamente.
 */
export function mentorIntentCooldowns(
  _events: MentorFeedbackEvent[],
  _now: number = Date.now(),
): Map<string, MentorIntentCooldown> {
  return new Map();
}

// ─── Teto explícito (sem gap) ──────────────────────────────────────────────

export interface MentorDayLoad {
  /** Recados já entregues no dia (sem follow-up). */
  delivered: number;
  /** Horários ocupados no dia (entregues + pendentes), epoch ms. */
  times: number[];
  /**
   * Intents que já ocupam o dia (agenda pendente pré-existente + já
   * entregues hoje). É dedupe do mesmo ciclo, não cooldown nem teto: o
   * plano novo completa os intents que faltam no dia sem repetir os que
   * já estão agendados/entregues — na transição do plano com teto para o
   * sem teto, a agenda antiga não duplica com o plano novo.
   */
  intents?: string[];
}

/**
 * Cabe mais um recado neste dia? Só um teto explícito (finito e positivo,
 * configurado pelo aluno) pode dizer não. Sem espaçamento mínimo:
 * recado encostado no outro cabe. `gapMs` legado é ignorado.
 */
export function mentorSlotFits(input: {
  at: number;
  cap: number;
  load: MentorDayLoad;
  /** Horário que está sendo substituído (replaceAt) não conta contra si. */
  replaceAt?: number | null;
  gapMs?: number;
}): { ok: true } | { ok: false; reason: "teto_atingido" | "intervalo_minimo" } {
  void input.at;
  void input.gapMs;
  if (!Number.isFinite(input.cap) || input.cap <= 0) return { ok: true };
  const times = (input.load.times ?? []).filter(
    (time) => time !== input.replaceAt,
  );
  const used = Math.max(input.load.delivered, times.length);
  if (used >= Math.round(input.cap))
    return { ok: false, reason: "teto_atingido" };
  return { ok: true };
}

/**
 * Aplica o teto explícito (quando houver) a uma lista de slots já
 * ordenada, contando o que já existe em cada dia. Sem teto explícito,
 * tudo fica — só o mesmo slot idêntico (dia+horário+intent) repetido na
 * mesma lista é deduplicado, para não sair em rajada no mesmo ciclo.
 * Sem gap: horário encostado não derruba slot.
 */
export function enforceMentorCapGap<
  T extends { at: number; day: string; intent?: string },
>(
  slots: T[],
  input: { cap: number; existingByDay?: Map<string, MentorDayLoad> },
): T[] {
  const loads = new Map<string, MentorDayLoad>();
  for (const [day, load] of input.existingByDay ?? []) {
    loads.set(day, { delivered: load.delivered, times: [...load.times] });
  }
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const slot of [...slots].sort((a, b) => a.at - b.at)) {
    const identity = `${slot.day}|${slot.at}|${slot.intent ?? ""}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const load = loads.get(slot.day) ?? { delivered: 0, times: [] };
    // Slot que já virou item pendente já está contado em `existingByDay`.
    if (load.times.includes(slot.at)) {
      kept.push(slot);
      continue;
    }
    const fits = mentorSlotFits({ at: slot.at, cap: input.cap, load });
    if (!fits.ok) continue;
    load.times.push(slot.at);
    loads.set(slot.day, load);
    kept.push(slot);
  }
  return kept;
}

// ─── Plano persistente com aging ────────────────────────────────────────────

export interface MentorPersistedSlot {
  day: string;
  at: number;
  intent: string;
  formato: "relatorio" | "conversa";
}

export interface MentorPersistedPlan {
  anchorDay: string;
  slots: MentorPersistedSlot[];
  /** Último dia em que cada intent foi planejado (aging). */
  lastPlanned: Record<string, string>;
  updatedAt: number;
}

export function sanitizeMentorPersistedPlan(
  value: unknown,
): MentorPersistedPlan | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, any>;
  if (typeof raw.anchorDay !== "string") return null;
  const slots = (Array.isArray(raw.slots) ? raw.slots : [])
    .filter(
      (slot: any) =>
        slot &&
        typeof slot.day === "string" &&
        Number.isFinite(slot.at) &&
        typeof slot.intent === "string",
    )
    .map((slot: any) => ({
      day: slot.day,
      at: Math.round(slot.at),
      intent: slot.intent,
      formato: (slot.formato === "conversa" ? "conversa" : "relatorio") as
        | "relatorio"
        | "conversa",
    }))
    // Sem teto de quantidade no plano: só um limite de sanidade de storage
    // bem acima de 7 dias × todos os intents, para não truncar slot válido.
    .slice(0, 512);
  const lastPlanned: Record<string, string> = {};
  if (raw.lastPlanned && typeof raw.lastPlanned === "object") {
    for (const [intent, day] of Object.entries(raw.lastPlanned)) {
      if (typeof day === "string") lastPlanned[intent] = day;
    }
  }
  return {
    anchorDay: raw.anchorDay,
    slots,
    lastPlanned,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

export interface MentorPlanCandidateSlot extends MentorPersistedSlot {
  dayOffset: number;
}

/**
 * Escolhe o intent de um slot novo por aging: quem espera há mais tempo
 * entra primeiro, e intent rico (simulado/discursiva/edital) que ainda não
 * está no horizonte tem cota garantida antes de repetir os frequentes.
 */
export function pickMentorIntentByAging(input: {
  intents: string[];
  today: string;
  lastPlanned: Record<string, string>;
  inHorizon: Set<string>;
  avoid?: Set<string>;
}): string | null {
  const avoid = input.avoid ?? new Set<string>();
  const pool = input.intents.filter((intent) => !avoid.has(intent));
  const candidates = pool.length > 0 ? pool : [...input.intents];
  if (candidates.length === 0) return null;
  const richMissing = candidates.filter(
    (intent) =>
      (MENTOR_RICH_INTENTS as readonly string[]).includes(intent) &&
      !input.inHorizon.has(intent),
  );
  const ranked = (richMissing.length > 0 ? richMissing : candidates)
    .map((intent, index) => {
      const last = input.lastPlanned[intent];
      const age = last ? dayDiff(last, input.today) : 30;
      return { intent, age, index };
    })
    .sort((a, b) => b.age - a.age || a.index - b.index);
  return ranked[0]?.intent ?? null;
}

/**
 * Monta o plano do horizonte a partir do persistido: slots futuros vivos
 * ficam onde estavam (a cauda não é refeita a cada abertura), só os dias
 * que faltam são completados. Devolve também o plano para persistir.
 */
export function buildPersistentMentorPlan(input: {
  now: number;
  today: string;
  days: number;
  cap: number;
  /** Intents com dado, em ordem de prioridade. */
  intents: string[];
  /** Slots candidatos do gerador semanal (horários/formato de referência). */
  candidates: MentorPlanCandidateSlot[];
  persisted: MentorPersistedPlan | null;
  /** Intents ainda vivos (dado presente); slot morto sai. */
  liveIntents: Set<string>;
  /** Horários com item já gerado: slot preservado mesmo sem intent vivo. */
  generatedAts?: Set<number>;
  existingByDay?: Map<string, MentorDayLoad>;
  /** Extras com dia-alvo: entram no dia-alvo (substituindo só se houver teto explícito cheio). */
  extras?: Array<{ intent: string; targetDayOffset: number }>;
  deliveryWindows?: MentorDeliveryWindow[] | null;
}): { slots: MentorPlanCandidateSlot[]; persisted: MentorPersistedPlan } {
  const { today, now } = input;
  // Janelas de entrega são preferência registrada, não teto: o cap é só
  // o que veio (infinito/0 = sem limite; número = escolha do aluno).
  const effectiveCap =
    Number.isFinite(input.cap) && input.cap > 0
      ? input.cap
      : Number.POSITIVE_INFINITY;
  const horizonDays = Array.from({ length: input.days }, (_, index) =>
    addLocalDays(today, index),
  );
  const horizon = new Set(horizonDays);
  const anchorDay =
    input.persisted && dayDiff(input.persisted.anchorDay, today) <= 13
      ? input.persisted.anchorDay
      : today;
  const lastPlanned = { ...(input.persisted?.lastPlanned ?? {}) };

  const extraIntents = new Set(
    (input.extras ?? []).map((extra) => extra.intent),
  );
  const windows =
    input.deliveryWindows == null
      ? null
      : sanitizeMentorDeliveryWindows(input.deliveryWindows);
  const kept: MentorPlanCandidateSlot[] = [];
  const keptByDayIntent = new Map<string, number>();
  for (const slot of input.persisted?.slots ?? []) {
    if (!horizon.has(slot.day) || slot.at <= now) continue;
    // Slot fora das janelas registradas continua válido: janela não cala.
    const generated = input.generatedAts?.has(slot.at);
    if (!generated && !input.liveIntents.has(slot.intent)) continue;
    // Extra vivo (véspera/dia da prova/progresso) não está em `intents`:
    // sem esta exceção, o slot extra planejado morria a cada abertura.
    if (
      !generated &&
      !input.intents.includes(slot.intent) &&
      !extraIntents.has(slot.intent)
    )
      continue;
    // Dedupe de transição: intent que já está na agenda pendente do dia
    // (item real, outro horário) não ganha um segundo slot do plano
    // persistido. Slot gerado (mesmo horário do item) é o próprio item.
    const existingIntents = input.existingByDay?.get(slot.day)?.intents;
    if (!generated && existingIntents?.includes(slot.intent)) continue;
    // Mesmo intent duas vezes no mesmo dia no plano persistido: fica um
    // (o gerado, se houver, porque ele já virou item de agenda).
    const identity = `${slot.day}|${slot.intent}`;
    const previousIndex = keptByDayIntent.get(identity);
    if (previousIndex != null) {
      if (!generated) continue;
      kept[previousIndex] = {
        ...slot,
        dayOffset: dayDiff(today, slot.day),
      };
      continue;
    }
    keptByDayIntent.set(identity, kept.length);
    kept.push({
      ...slot,
      dayOffset: dayDiff(today, slot.day),
    });
  }

  const desiredByDay = new Map<string, number>();
  for (const candidate of input.candidates) {
    desiredByDay.set(candidate.day, (desiredByDay.get(candidate.day) ?? 0) + 1);
  }
  // Extras de hoje não dependem do gerador semanal ter slot: o dia-alvo
  // merece pelo menos um slot.
  for (const extra of input.extras ?? []) {
    const day = horizonDays[extra.targetDayOffset];
    if (day && (desiredByDay.get(day) ?? 0) === 0) desiredByDay.set(day, 1);
  }

  const slots = [...kept];
  const inHorizon = new Set(slots.map((slot) => slot.intent));
  for (const day of horizonDays) {
    const desired = Math.min(effectiveCap, desiredByDay.get(day) ?? 0);
    const daySlots = () => slots.filter((slot) => slot.day === day);
    const existing = input.existingByDay?.get(day);
    const existingCount = existing
      ? Math.max(existing.delivered, existing.times.length)
      : 0;
    let missing = desired - daySlots().length;
    // Item já gerado fora do plano persistido também ocupa o dia.
    if (existingCount > daySlots().length)
      missing = Math.min(missing, desired - existingCount);
    // Dedupe do mesmo ciclo (sem virar teto/cooldown): sem teto
    // explícito, o dia quer cada intent uma vez — o que já está pendente
    // na agenda ou já saiu hoje está coberto, e o plano só completa os
    // que faltam. Amanhã o intent volta normalmente.
    const coveredIntents = new Set<string>([
      ...daySlots().map((slot) => slot.intent),
      ...(existing?.intents ?? []),
    ]);
    if (!Number.isFinite(effectiveCap) && existing?.intents) {
      const uncovered = input.intents.filter(
        (intent) => !coveredIntents.has(intent),
      ).length;
      missing = Math.min(missing, uncovered);
    }
    if (missing <= 0) continue;
    const dayCandidates = input.candidates
      .filter((candidate) => candidate.day === day && candidate.at > now)
      .sort((a, b) => a.at - b.at);
    const usedAts = new Set(slots.map((slot) => slot.at));
    const times: Array<{ at: number; formato: "relatorio" | "conversa" }> = [];
    for (const candidate of dayCandidates) {
      if (usedAts.has(candidate.at)) continue;
      times.push({ at: candidate.at, formato: candidate.formato });
    }
    if (times.length === 0 && windows != null && windows.length > 0) {
      // Janela registrada é preferência de horário, não portão: se nenhuma
      // serve, cai para o horário base abaixo em vez de calar o dia.
      const dayStart = Date.parse(`${day}T00:00:00`);
      for (const window of windows) {
        const at = mentorDeliveryWindowStart(dayStart, window);
        if (at > now && !usedAts.has(at)) {
          times.push({ at, formato: "relatorio" });
          break;
        }
        if (
          day === today &&
          at <= now &&
          now < at + MENTOR_DELIVERY_WINDOW_GRACE_MS &&
          !usedAts.has(now + 5 * 60 * 1000)
        ) {
          times.push({ at: now + 5 * 60 * 1000, formato: "relatorio" });
          break;
        }
      }
    }
    if (times.length === 0) {
      const base =
        day === today ? now + 5 * 60 * 1000 : Date.parse(`${day}T10:00:00`);
      if (Number.isFinite(base) && base > now)
        times.push({ at: base, formato: "relatorio" });
    }
    // Candidatos podem trazer menos horários que os intents que faltam
    // (agenda antiga ocupou os horários do gerador): sintetiza horários
    // distintos dentro do dia em vez de deixar intent sem slot.
    if (times.length > 0 && times.length < missing) {
      const dayEnd = Date.parse(`${day}T23:59:00`);
      const firstFree = Math.max(
        now + 5 * 60 * 1000,
        times[times.length - 1].at + 60 * 1000,
      );
      const extraCount = missing - times.length;
      for (let index = 0; index < extraCount; index += 1) {
        const at =
          Number.isFinite(dayEnd) && firstFree < dayEnd
            ? Math.round(
                firstFree +
                  ((dayEnd - firstFree) / Math.max(1, extraCount)) * index,
              )
            : firstFree + index * 60 * 1000;
        if (!usedAts.has(at) && !times.some((time) => time.at === at))
          times.push({ at, formato: "relatorio" });
      }
      times.sort((a, b) => a.at - b.at);
    }
    for (const time of times.slice(0, missing)) {
      const avoid = new Set<string>([
        ...daySlots().map((slot) => slot.intent),
        ...(existing?.intents ?? []),
      ]);
      const previousDay = slots
        .filter((slot) => slot.day < day)
        .sort((a, b) => b.at - a.at)[0];
      // Rotação de ordem não pode expulsar o único intent que falta no
      // dia (o fallback do aging escolheria um já coberto).
      const uncoveredCount = input.intents.filter(
        (intent) => !avoid.has(intent),
      ).length;
      if (previousDay && input.intents.length > 1 && uncoveredCount > 1)
        avoid.add(previousDay.intent);
      const intent = pickMentorIntentByAging({
        intents: input.intents,
        today,
        lastPlanned,
        inHorizon,
        avoid,
      });
      if (!intent) break;
      slots.push({
        day,
        dayOffset: dayDiff(today, day),
        at: time.at,
        intent,
        formato: time.formato,
      });
      inHorizon.add(intent);
      lastPlanned[intent] = day;
    }
  }

  // Extras: ocupam vaga livre do dia-alvo; só substituem o slot comum
  // mais fraco (nunca um rico nem outro extra) se um teto explícito do
  // aluno já estiver cheio.
  for (const extra of input.extras ?? []) {
    const day = horizonDays[extra.targetDayOffset];
    if (!day || slots.some((slot) => slot.intent === extra.intent)) continue;
    // Extra que já está pendente/entregue no dia-alvo não duplica.
    if (input.existingByDay?.get(day)?.intents?.includes(extra.intent))
      continue;
    const daySlots = slots
      .filter((slot) => slot.day === day)
      .sort((a, b) => a.at - b.at);
    const existing = input.existingByDay?.get(day);
    const existingCount = existing
      ? Math.max(existing.delivered, existing.times.length)
      : 0;
    if (daySlots.length < effectiveCap && existingCount < effectiveCap) {
      const lastAt = daySlots[daySlots.length - 1]?.at;
      const windowAt =
        windows == null
          ? null
          : (windows
              .map((window) =>
                mentorDeliveryWindowStart(
                  Date.parse(`${day}T00:00:00`),
                  window,
                ),
              )
              .find(
                (candidate) =>
                  candidate > now &&
                  !daySlots.some(
                    (slot) =>
                      slot.at >= candidate &&
                      slot.at < candidate + MENTOR_DELIVERY_WINDOW_GRACE_MS,
                  ),
              ) ?? null);
      // Sem gap e sem janela-portão: extra encosta no último slot do dia
      // ou sai no horário base; janela registrada só prefere o horário.
      const at =
        windowAt ??
        lastAt ??
        (day === today ? now + 5 * 60 * 1000 : Date.parse(`${day}T10:00:00`));
      if (Number.isFinite(at) && at > now) {
        slots.push({
          day,
          dayOffset: extra.targetDayOffset,
          at,
          intent: extra.intent,
          formato: "relatorio",
        });
        lastPlanned[extra.intent] = day;
        continue;
      }
    }
    const replaceable = [...daySlots]
      .reverse()
      .find(
        (slot) =>
          !(MENTOR_RICH_INTENTS as readonly string[]).includes(slot.intent) &&
          !isMentorExtraIntent(slot.intent) &&
          !input.generatedAts?.has(slot.at),
      );
    if (replaceable) {
      replaceable.intent = extra.intent;
      replaceable.formato = "relatorio";
      lastPlanned[extra.intent] = day;
    }
  }

  const enforced = enforceMentorCapGap(
    slots.sort((a, b) => a.at - b.at),
    { cap: effectiveCap, existingByDay: input.existingByDay },
  ).filter((slot) => slot.at > now);

  return {
    slots: enforced,
    persisted: {
      anchorDay,
      slots: enforced.map(({ day, at, intent, formato }) => ({
        day,
        at,
        intent,
        formato,
      })),
      lastPlanned,
      updatedAt: now,
    },
  };
}
