/**
 * Janela de silêncio noturno do Mentor (módulo folha, sem dependências).
 *
 * Mora fora do snapshot para quem planeja a semana (mentorWeek) usar a mesma
 * regra sem ciclo de import: snapshot, plano semanal e worker nativo leem a
 * mesma janela. Padrão 22h–7h; `null` explícito desliga por escolha do dono.
 */

/** Janela de silêncio noturno em horas locais [startHour, endHour). */
export interface MentorNativeQuietWindow {
  startHour: number;
  endHour: number;
}

/** Padrão sensato: nada de recado proativo entre 22h e 7h. */
export const MENTOR_NATIVE_DEFAULT_QUIET: MentorNativeQuietWindow = {
  startHour: 22,
  endHour: 7,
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
 * Sanitiza a janela vinda de settings/snapshot antigo.
 * - `undefined` (ausente, ex.: snapshot v1) → padrão 22h–7h;
 * - `null` explícito → silêncio desligado por escolha do dono;
 * - horas inválidas → padrão; startHour === endHour → desligado (janela vazia).
 */
export function sanitizeMentorNativeQuietWindow(
  value: MentorNativeQuietWindow | null | undefined,
): MentorNativeQuietWindow | null {
  if (value === null) return null;
  if (value === undefined) return { ...MENTOR_NATIVE_DEFAULT_QUIET };
  if (!mentorValidHour(value.startHour) || !mentorValidHour(value.endHour)) {
    return { ...MENTOR_NATIVE_DEFAULT_QUIET };
  }
  const startHour = Math.round(value.startHour) % 24;
  const endHour = Math.round(value.endHour) % 24;
  if (startHour === endHour) return null;
  return { startHour, endHour };
}

/** Agora (hora local) está dentro da janela de silêncio? */
export function mentorNativeInQuietWindow(
  now: number,
  quiet: MentorNativeQuietWindow | null | undefined,
): boolean {
  const window = sanitizeMentorNativeQuietWindow(quiet);
  if (!window) return false;
  const hour = new Date(now).getHours();
  return window.startHour < window.endHour
    ? hour >= window.startHour && hour < window.endHour
    : hour >= window.startHour || hour < window.endHour;
}

/**
 * Hora preferida aprendida dentro do silêncio é empurrada para fora, para a
 * borda mais próxima (23h → 21h; 3h → 7h, com a janela padrão). Fora da
 * janela, devolve a hora como veio. Ponto de integração: quem planeja a
 * semana (mentorWeek) e quem grava o snapshot usam esta função.
 */
export function mentorNativeHourOutsideQuiet(
  hour: number | null | undefined,
  quiet: MentorNativeQuietWindow | null | undefined,
): number | null {
  if (!mentorValidHour(hour)) return null;
  const rounded = Math.round(hour) % 24;
  const window = sanitizeMentorNativeQuietWindow(quiet);
  if (!window) return rounded;
  const inside =
    window.startHour < window.endHour
      ? rounded >= window.startHour && rounded < window.endHour
      : rounded >= window.startHour || rounded < window.endHour;
  if (!inside) return rounded;
  const before = (window.startHour + 23) % 24;
  const after = window.endHour % 24;
  const distBack = (rounded - before + 24) % 24;
  const distForward = (after - rounded + 24) % 24;
  return distForward <= distBack ? after : before;
}

/** Quando a janela de silêncio atual termina (epoch ms), ou null fora dela. */
export function mentorNativeQuietEndsAt(
  now: number,
  quiet: MentorNativeQuietWindow | null | undefined,
): number | null {
  const window = sanitizeMentorNativeQuietWindow(quiet);
  if (!window || !mentorNativeInQuietWindow(now, window)) return null;
  const end = new Date(now);
  end.setMinutes(0, 0, 0);
  end.setHours(window.endHour);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}

export interface MentorDeliveryWindow {
  hour: number;
  minute: number;
}

export const MENTOR_DELIVERY_WINDOW_MAX = 3;
export const MENTOR_DELIVERY_WINDOW_GRACE_MS = 45 * 60 * 1000;
export const MENTOR_DEFAULT_DELIVERY_WINDOWS: MentorDeliveryWindow[] = [
  { hour: 8, minute: 0 },
  { hour: 13, minute: 0 },
  { hour: 19, minute: 0 },
];

export function sanitizeMentorDeliveryWindows(
  value: MentorDeliveryWindow[] | null | undefined,
  quiet?: MentorNativeQuietWindow | null,
): MentorDeliveryWindow[] {
  if (value === undefined) {
    return MENTOR_DEFAULT_DELIVERY_WINDOWS.map((window) => ({ ...window }));
  }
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
  const quietWindow = sanitizeMentorNativeQuietWindow(quiet);
  const outsideQuiet = quietWindow
    ? windows.filter((window) => {
        const probe = new Date(2026, 0, 5, window.hour, window.minute);
        return !mentorNativeInQuietWindow(probe.getTime(), quietWindow);
      })
    : windows;
  return outsideQuiet.slice(0, MENTOR_DELIVERY_WINDOW_MAX);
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

export const MENTOR_LESS_OF_THIS_MS = 14 * 86_400_000;
export const MENTOR_LESS_MIN_INTERVAL_MS = 7 * 86_400_000;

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
      lessUntil:
        mode === "menos" && Number.isFinite(control.lessUntil)
          ? Math.round(control.lessUntil as number)
          : null,
    };
  }
  return result;
}

export function mentorIntentControlAllows(
  control: MentorIntentControl | null | undefined,
  now: number,
  lastDeliveredAt?: number | null,
): boolean {
  if (!control || control.mode === "normal") return true;
  if (control.mode === "pausado") return false;
  if (control.lessUntil != null && control.lessUntil <= now) return true;
  if (lastDeliveredAt != null && lastDeliveredAt > 0) {
    return now - lastDeliveredAt >= MENTOR_LESS_MIN_INTERVAL_MS;
  }
  return control.updatedAt <= 0 || now >= control.updatedAt;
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
      : {
          mode: "menos",
          updatedAt: now,
          lessUntil: now + MENTOR_LESS_OF_THIS_MS,
        };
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
