/**
 * Controles de horário/intenção do Mentor (módulo folha, sem dependências).
 *
 * Sem silêncio noturno e sem janela padrão: o Mentor fala a hora que
 * quiser e quanto quiser (ordem do dono). Os tipos/funções de janela
 * continuam exportados por compatibilidade (snapshot, plano semanal,
 * worker nativo e settings antigos), mas nenhuma janela — padrão, antiga
 * ou gravada — cala recado. Quem cala é só o aluno, pausando a intenção
 * ou tudo; "menos disso" é preferência registrada, nunca prazo/cooldown.
 */

/** Janela de silêncio noturno em horas locais [startHour, endHour). */
export interface MentorNativeQuietWindow {
  startHour: number;
  endHour: number;
}

/**
 * Legado: era o silêncio padrão 22h–7h. Não existe mais padrão de
 * silêncio; a constante fica (janela vazia) só para quem importava.
 */
export const MENTOR_NATIVE_DEFAULT_QUIET: MentorNativeQuietWindow = {
  startHour: 0,
  endHour: 0,
};

export function mentorValidHour(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 23
  );
}

/**
 * Sanitiza a janela vinda de settings/snapshot antigo: sempre `null`.
 * Sem silêncio noturno — nem padrão, nem o que ficou gravado em settings
 * de versões anteriores cala recado. Gravar `null` no snapshot também
 * desliga o portão no worker nativo que ainda lê o campo.
 */
export function sanitizeMentorNativeQuietWindow(
  _value: MentorNativeQuietWindow | null | undefined,
): MentorNativeQuietWindow | null {
  return null;
}

/**
 * Agora está em silêncio? Nunca: não há janela de silêncio. A função fica
 * para os chamadores antigos compilarem sem virar portão de entrega.
 */
export function mentorNativeInQuietWindow(
  _now: number,
  _quiet: MentorNativeQuietWindow | null | undefined,
): boolean {
  return false;
}

/**
 * Hora preferida aprendida, como veio: sem silêncio, nenhuma hora é
 * empurrada para fora de janela nenhuma (3h continua 3h).
 */
export function mentorNativeHourOutsideQuiet(
  hour: number | null | undefined,
  _quiet: MentorNativeQuietWindow | null | undefined,
): number | null {
  if (!mentorValidHour(hour)) return null;
  return Math.round(hour) % 24;
}

/** Sem silêncio, não há fim de janela para esperar: sempre null. */
export function mentorNativeQuietEndsAt(
  _now: number,
  _quiet: MentorNativeQuietWindow | null | undefined,
): number | null {
  return null;
}

export interface MentorDeliveryWindow {
  hour: number;
  minute: number;
}

/**
 * Janelas de entrega são só preferência registrada (horário que o aluno
 * marcou, rótulo do "por que agora"): não calam fora delas nem limitam
 * quantos recados cabem nelas. Sem padrão: quem nunca configurou não tem
 * janela nenhuma — antes o padrão 8h/13h/19h calava o resto do dia.
 */
export const MENTOR_DELIVERY_WINDOW_MAX = Number.POSITIVE_INFINITY;
export const MENTOR_DELIVERY_WINDOW_GRACE_MS = 45 * 60 * 1000;
export const MENTOR_DEFAULT_DELIVERY_WINDOWS: MentorDeliveryWindow[] = [];

export function sanitizeMentorDeliveryWindows(
  value: MentorDeliveryWindow[] | null | undefined,
  _quiet?: MentorNativeQuietWindow | null,
): MentorDeliveryWindow[] {
  // Ausente = nenhuma janela (sem padrão que cale o resto do dia).
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const windows: MentorDeliveryWindow[] = [];
  for (const row of value) {
    if (!row || !mentorValidHour(row.hour)) continue;
    const minute =
      typeof row.minute === "number" && Number.isFinite(row.minute)
        ? Math.round(row.minute)
        : 0;
    if (minute < 0 || minute > 59) continue;
    const hour = Math.round(row.hour) % 24;
    const key = `${hour}:${minute}`;
    if (seen.has(key)) continue;
    seen.add(key);
    windows.push({ hour, minute });
  }
  windows.sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
  // Sem silêncio e sem teto de janelas: a preferência registrada fica como
  // veio (deduplicada e ordenada), inclusive de madrugada.
  return windows;
}

export function mentorDeliveryWindowStart(
  dayStart: number,
  window: MentorDeliveryWindow,
): number {
  const date = new Date(dayStart);
  date.setHours(window.hour, window.minute, 0, 0);
  return date.getTime();
}

export function mentorCurrentDeliveryWindow(
  now: number,
  windows: MentorDeliveryWindow[] | null | undefined,
): { window: MentorDeliveryWindow; startsAt: number; endsAt: number } | null {
  if (!Array.isArray(windows)) return null;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  for (const window of sanitizeMentorDeliveryWindows(windows)) {
    const startsAt = mentorDeliveryWindowStart(day.getTime(), window);
    const endsAt = startsAt + MENTOR_DELIVERY_WINDOW_GRACE_MS;
    if (now >= startsAt && now < endsAt) return { window, startsAt, endsAt };
  }
  return null;
}

export function mentorNextDeliveryWindowAt(
  now: number,
  windows: MentorDeliveryWindow[] | null | undefined,
): number | null {
  const clean = sanitizeMentorDeliveryWindows(windows);
  if (clean.length === 0) return null;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  for (let offset = 0; offset < 2; offset += 1) {
    for (const window of clean) {
      const startsAt = mentorDeliveryWindowStart(
        day.getTime() + offset * 86_400_000,
        window,
      );
      if (startsAt > now) return startsAt;
    }
  }
  return null;
}

export function mentorDeliveryWindowUsed(
  deliveredAts: number[],
  current: { startsAt: number; endsAt: number },
): boolean {
  return (deliveredAts ?? []).some(
    (at) => at >= current.startsAt && at < current.endsAt,
  );
}

export type MentorIntentControlMode = "normal" | "menos" | "pausado";

export interface MentorIntentControl {
  mode: MentorIntentControlMode;
  updatedAt: number;
  lessUntil?: number | null;
}

/**
 * Legado: "menos disso" já foi prazo de 14 dias com intervalo mínimo de
 * 7 dias entre recados do intent. Não é mais: é preferência registrada,
 * sem prazo e sem intervalo. As constantes ficam zeradas para quem
 * importava; `lessUntil` gravado por versão antiga é descartado na
 * sanitização para não virar cooldown temporal.
 */
export const MENTOR_LESS_OF_THIS_MS = 0;
export const MENTOR_LESS_MIN_INTERVAL_MS = 0;

export function sanitizeMentorIntentControls(
  value: Record<string, MentorIntentControl> | null | undefined,
): Record<string, MentorIntentControl> {
  const result: Record<string, MentorIntentControl> = {};
  for (const [intent, control] of Object.entries(value ?? {})) {
    if (!intent || !control || typeof control !== "object") continue;
    const mode =
      control.mode === "menos" || control.mode === "pausado"
        ? control.mode
        : "normal";
    if (mode === "normal") continue;
    result[intent.slice(0, 64)] = {
      mode,
      updatedAt: Number.isFinite(control.updatedAt)
        ? Math.round(control.updatedAt)
        : 0,
      // Prazo antigo descartado: "menos disso" não expira nem espaça.
      lessUntil: null,
    };
  }
  return result;
}

/**
 * Controle explícito do aluno: só "pausado" cala. "menos" é preferência
 * registrada (quem ordena pode olhar), nunca portão temporal — sem
 * prazo, sem intervalo mínimo desde a última entrega.
 */
export function mentorIntentControlAllows(
  control: MentorIntentControl | null | undefined,
  _now: number,
  _lastDeliveredAt?: number | null,
): boolean {
  return control?.mode !== "pausado";
}

export function applyMentorIntentControlAction(
  controls: Record<string, MentorIntentControl> | null | undefined,
  intent: string,
  action: "menos_disso" | "pausar_intencao" | "retomar_intencao",
  now: number,
): Record<string, MentorIntentControl> {
  const next = sanitizeMentorIntentControls(controls);
  if (!intent) return next;
  if (action === "retomar_intencao") {
    delete next[intent];
    return next;
  }
  next[intent] =
    action === "pausar_intencao"
      ? { mode: "pausado", updatedAt: now, lessUntil: null }
      : { mode: "menos", updatedAt: now, lessUntil: null };
  return next;
}

export function mentorSuppressExpiredQueue<
  T extends {
    at: number;
    validUntil?: number | null;
    kind?: string | null;
  },
>(items: T[], now: number): { kept: T[]; suppressed: T[] } {
  const kept: T[] = [];
  const suppressed: T[] = [];
  for (const item of items ?? []) {
    const explicitFollowUp = item.kind === "follow_up";
    const expired =
      !explicitFollowUp &&
      ((item.validUntil != null && item.validUntil <= now) ||
        item.at + MENTOR_DELIVERY_WINDOW_GRACE_MS <= now);
    (expired ? suppressed : kept).push(item);
  }
  return { kept, suppressed };
}
