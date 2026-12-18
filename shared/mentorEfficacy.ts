/**
 * Painel de eficácia dos recados: o que foi entregue virou abertura, reação
 * ou estudo de verdade?
 *
 * Fontes reais já registradas: agenda entregue + turnos proativos entregues
 * (universo), `mentorProactiveFeedback` (abriu/ignorou/adiou/dispensou/
 * avaliou) e timestamps de estudo (sessões, questões, revisões, erros).
 * "Virou estudo" = estudo registrado em até 2h depois da abertura. É
 * correlação temporal honesta, não prova de causa; a tela diz a janela.
 */
import type { MentorFeedbackEvent } from "./mentorProactiveV2";

export const MENTOR_EFFICACY_WINDOW_DAYS = 30;
export const MENTOR_EFFICACY_STUDY_WINDOW_MS = 2 * 60 * 60 * 1000;

export interface MentorEfficacyDelivered {
  messageId?: number | null;
  intent?: string | null;
  /** Epoch ms ou ISO da entrega. */
  at: number | string;
}

export interface MentorEfficacyRow {
  key: string;
  delivered: number;
  opened: number;
  ignored: number;
  snoozed: number;
  dismissed: number;
  rated: number;
  thumbsUp: number;
  thumbsDown: number;
  /** Abertos com estudo registrado na janela pós-abertura. */
  converted: number;
  /** opened / delivered (0 quando nada foi entregue). */
  openRate: number;
  /** converted / opened (0 quando nada foi aberto). */
  conversionRate: number;
}

export interface MentorEfficacy {
  windowDays: number;
  studyWindowMs: number;
  totals: MentorEfficacyRow;
  byIntent: MentorEfficacyRow[];
  byHourBand: MentorEfficacyRow[];
}

export const MENTOR_HOUR_BANDS = [
  { key: "madrugada", label: "0h-5h", from: 0, to: 5 },
  { key: "manha", label: "6h-11h", from: 6, to: 11 },
  { key: "tarde", label: "12h-17h", from: 12, to: 17 },
  { key: "noite", label: "18h-23h", from: 18, to: 23 },
] as const;

function emptyRow(key: string): MentorEfficacyRow {
  return {
    key,
    delivered: 0,
    opened: 0,
    ignored: 0,
    snoozed: 0,
    dismissed: 0,
    rated: 0,
    thumbsUp: 0,
    thumbsDown: 0,
    converted: 0,
    openRate: 0,
    conversionRate: 0,
  };
}

function finishRow(row: MentorEfficacyRow): MentorEfficacyRow {
  row.openRate = row.delivered > 0 ? row.opened / row.delivered : 0;
  row.conversionRate = row.opened > 0 ? row.converted / row.opened : 0;
  return row;
}

function parseAt(value: number | string | null | undefined): number {
  if (typeof value === "number") return value;
  return Date.parse(String(value ?? ""));
}

export function aggregateMentorEfficacy(input: {
  delivered: MentorEfficacyDelivered[];
  feedback: MentorFeedbackEvent[];
  /** Timestamps de estudo registrado (epoch ms ou ISO). */
  studyAt: Array<number | string | null | undefined>;
  now?: number;
  windowDays?: number;
  studyWindowMs?: number;
}): MentorEfficacy {
  const now = input?.now ?? Date.now();
  const windowDays = input?.windowDays ?? MENTOR_EFFICACY_WINDOW_DAYS;
  const studyWindowMs =
    input?.studyWindowMs ?? MENTOR_EFFICACY_STUDY_WINDOW_MS;
  const cutoff = now - windowDays * 86_400_000;

  // Universo: uma linha por mensagem entregue (agenda e turno podem repetir
  // a mesma mensagem; a primeira com intent manda, a entrega mais cedo fica).
  const byMessage = new Map<string, { intent: string; at: number }>();
  for (const item of input?.delivered ?? []) {
    const at = parseAt(item?.at);
    if (!Number.isFinite(at) || at < cutoff || at > now) continue;
    const key =
      item?.messageId != null ? `m:${item.messageId}` : `at:${at}`;
    const previous = byMessage.get(key);
    if (!previous) {
      byMessage.set(key, { intent: item?.intent || "sem_intent", at });
    } else {
      if (previous.intent === "sem_intent" && item?.intent)
        previous.intent = item.intent;
      previous.at = Math.min(previous.at, at);
    }
  }

  const feedbackByMessage = new Map<number, MentorFeedbackEvent[]>();
  for (const event of input?.feedback ?? []) {
    if (event?.messageId == null) continue;
    const list = feedbackByMessage.get(event.messageId) ?? [];
    list.push(event);
    feedbackByMessage.set(event.messageId, list);
  }

  const studyTimes = (input?.studyAt ?? [])
    .map((value) => parseAt(value as number | string))
    .filter((at) => Number.isFinite(at))
    .sort((a, b) => a - b);
  const studiedAfter = (openedAt: number): boolean => {
    // Busca binária pelo primeiro estudo depois da abertura.
    let low = 0;
    let high = studyTimes.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (studyTimes[middle] <= openedAt) low = middle + 1;
      else high = middle;
    }
    const first = studyTimes[low];
    return first != null && first - openedAt <= studyWindowMs;
  };

  const totals = emptyRow("total");
  const intentRows = new Map<string, MentorEfficacyRow>();
  const bandRows = new Map<string, MentorEfficacyRow>(
    MENTOR_HOUR_BANDS.map((band) => [band.key, emptyRow(band.key)]),
  );

  for (const [key, delivered] of byMessage) {
    const messageId = key.startsWith("m:") ? Number(key.slice(2)) : null;
    const events =
      messageId != null ? (feedbackByMessage.get(messageId) ?? []) : [];
    const types = new Set(events.map((event) => event.type));
    const openedEvents = events
      .filter((event) => event.type === "opened" || event.type === "accepted")
      .map((event) => Date.parse(event.at))
      .filter((at) => Number.isFinite(at))
      .sort((a, b) => a - b);
    const opened = openedEvents.length > 0;
    const converted = opened && studiedAfter(openedEvents[0]);

    const hour = new Date(delivered.at).getHours();
    const band =
      MENTOR_HOUR_BANDS.find((row) => hour >= row.from && hour <= row.to) ??
      MENTOR_HOUR_BANDS[0];
    const intentRow =
      intentRows.get(delivered.intent) ?? emptyRow(delivered.intent);
    intentRows.set(delivered.intent, intentRow);

    for (const row of [totals, intentRow, bandRows.get(band.key)!]) {
      row.delivered += 1;
      if (opened) row.opened += 1;
      if (types.has("ignored")) row.ignored += 1;
      if (types.has("snoozed")) row.snoozed += 1;
      if (types.has("dismissed")) row.dismissed += 1;
      if (types.has("thumbs_up")) row.thumbsUp += 1;
      if (types.has("thumbs_down")) row.thumbsDown += 1;
      if (types.has("thumbs_up") || types.has("thumbs_down")) row.rated += 1;
      if (converted) row.converted += 1;
    }
  }

  return {
    windowDays,
    studyWindowMs,
    totals: finishRow(totals),
    byIntent: [...intentRows.values()]
      .map(finishRow)
      .sort((a, b) => b.delivered - a.delivered || a.key.localeCompare(b.key)),
    byHourBand: MENTOR_HOUR_BANDS.map((band) =>
      finishRow(bandRows.get(band.key)!),
    ),
  };
}
