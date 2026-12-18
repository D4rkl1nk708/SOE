/**
 * Relógio do chat do Mentor (Leva A, item 1).
 *
 * Regra pura: a data, a hora e o fuso vêm do relógio do aparelho e são
 * escritos no prompt e em cada linha do histórico. Servidor e celular usam
 * estas mesmas funções, então os dois sabem a mesma hora.
 */
import {
  isMentorReactionEmoji,
  type MentorMessageReactions,
} from "./mentorReactions";

const pad2 = (value: number) => String(value).padStart(2, "0");

export function mentorTimeZone(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export interface MentorClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
  timeZone: string;
  /** Ex.: "UTC-03:00" */
  offset: string;
}

function clockParts(now: number, timeZone: string): MentorClockParts {
  const date = new Date(Number.isFinite(now) ? now : Date.now());
  const fmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "long",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) map[part.type] = part.value;
  let offset = "UTC+00:00";
  try {
    const off = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value;
    if (off) {
      const m = off.match(/GMT([+-])(\d{2}):?(\d{2})?/);
      if (m) offset = `UTC${m[1]}${m[2]}:${m[3] ?? "00"}`;
      else if (/GMT|UTC/.test(off)) offset = "UTC+00:00";
    }
  } catch {
    // Fuso sem suporte a longOffset: mantém UTC+00:00.
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    weekday: map.weekday || "",
    timeZone,
    offset,
  };
}

export function mentorClockParts(
  now: number,
  timeZone?: string,
): MentorClockParts {
  return clockParts(now, mentorTimeZone(timeZone));
}

/** "agora: 2026-12-15 (terça-feira), 21:13, fuso America/Sao_Paulo (UTC-03:00)" */
export function mentorClockLine(now: number, timeZone?: string): string {
  const p = clockParts(now, mentorTimeZone(timeZone));
  const date = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  const time = `${pad2(p.hour)}:${pad2(p.minute)}`;
  return `agora: ${date}${p.weekday ? ` (${p.weekday})` : ""}, ${time}, fuso ${p.timeZone} (${p.offset})`;
}

/** "15/12 21:13" no fuso pedido; texto vazio quando a data não existe. */
export function mentorMessageStamp(
  createdAt: string | number | null | undefined,
  timeZone?: string,
): string {
  const ms =
    typeof createdAt === "number"
      ? createdAt
      : Date.parse(String(createdAt ?? ""));
  if (!Number.isFinite(ms)) return "";
  const p = clockParts(ms, mentorTimeZone(timeZone));
  return `${pad2(p.day)}/${pad2(p.month)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * "15/12 21:13 Aluno: ..." — a hora de cada linha do histórico.
 * Reações de emoji entram como sufixo ("[reação do aluno: 👍]" e/ou
 * "[reação sua: 🔥]") para o Mentor saber como a fala foi recebida;
 * tombstone/emoji fora da allowlist não aparece.
 */
export function mentorHistoryLine(
  role: "user" | "assistant" | string,
  content: string,
  createdAt: string | number | null | undefined,
  timeZone?: string,
  reactions?: MentorMessageReactions | null,
): string {
  const stamp = mentorMessageStamp(createdAt, timeZone);
  const who = role === "user" ? "Aluno" : "Mentor";
  const line = stamp ? `[${stamp}] ${who}: ${content}` : `${who}: ${content}`;
  const suffixes: string[] = [];
  const userEmoji = reactions?.user?.emoji;
  if (isMentorReactionEmoji(userEmoji)) {
    suffixes.push(`[reação do aluno: ${userEmoji}]`);
  }
  const mentorEmoji = reactions?.mentor?.emoji;
  if (isMentorReactionEmoji(mentorEmoji)) {
    suffixes.push(`[reação sua: ${mentorEmoji}]`);
  }
  return suffixes.length > 0 ? `${line} ${suffixes.join(" ")}` : line;
}

/** Data local do relógio: 2026-12-15. Nunca chuta o dia do sistema. */
export function mentorLocalDay(now: number, timeZone?: string): string {
  const p = clockParts(now, mentorTimeZone(timeZone));
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Hora local "HH:MM" — usada no carimbo de entrega e no rótulo. */
export function mentorLocalTime(now: number, timeZone?: string): string {
  const p = clockParts(now, mentorTimeZone(timeZone));
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Rótulo humano de um alvo de follow-up, relativo ao agora do aluno. */
export function mentorFollowUpLabel(
  at: number,
  now: number,
  timeZone?: string,
): string {
  const delta = at - now;
  if (delta <= 3_600_000) {
    // Segundos são segundos: "daqui a 20 segundos" nunca vira "1 minuto".
    const totalSeconds = Math.max(1, Math.round(delta / 1_000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes === 0)
      return `daqui a ${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
    const minuteLabel = `${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
    if (seconds === 0) return `daqui a ${minuteLabel}`;
    if (seconds === 30) return `daqui a ${minuteLabel} e meio`;
    return `daqui a ${minuteLabel} e ${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
  }
  const tz = mentorTimeZone(timeZone);
  const target = clockParts(at, tz);
  const here = clockParts(now, tz);
  const time = `${pad2(target.hour)}h${target.minute ? pad2(target.minute) : ""}`;
  const dayDiff = Math.round(
    (Date.UTC(target.year, target.month - 1, target.day) -
      Date.UTC(here.year, here.month - 1, here.day)) /
      86_400_000,
  );
  if (dayDiff === 0) return `hoje às ${time}`;
  if (dayDiff === 1) return `amanhã às ${time}`;
  return `em ${pad2(target.day)}/${pad2(target.month)} às ${time}`;
}
