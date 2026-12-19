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
