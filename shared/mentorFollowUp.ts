/**
 * Follow-up do chat do Mentor (Leva A, item 3; CTO 14/12).
 *
 * A hora é extraída por REGRA determinística, nunca pelo modelo. Sem hora
 * reconhecível não agenda e diz que não entendeu. Limites: 3 ativos por dia,
 * alvo no passado não agenda, alvo a mais de 7 dias não agenda, tópico que não
 * existe no plano não agenda. Texto é calculado no disparo, nunca no pedido.
 */
import { mentorFollowUpLabel, mentorTimeZone } from "./mentorClock";

export const MENTOR_FOLLOWUP_DAILY_LIMIT = 3;
export const MENTOR_FOLLOWUP_MAX_DAYS = 7;
export const MENTOR_FOLLOWUP_MAX_MS = MENTOR_FOLLOWUP_MAX_DAYS * 86_400_000;
/** Validade do compromisso depois da hora marcada (pausa/prova também valem). */
export const MENTOR_FOLLOWUP_VALIDITY_MS = 6 * 60 * 60_000;
/** Mesma mensagem, mesmo kind: a tela usa para o balão de follow-up. */
export const MENTOR_FOLLOWUP_KIND = "follow_up";
export const MENTOR_FOLLOWUP_ACK_KIND = "follow_up_ack";
/**
 * Evento do cliente: o chat acabou de agendar/cancelar um follow-up e o
 * MentorBeatBoot precisa despachar já para armar o timer exato do próximo
 * horário (sem esperar o tick de 5 min).
 */
export const MENTOR_AGENDA_EVENT = "soe:mentor-agenda";

export type MentorFollowUpReason =
  | "sem_hora"
  | "alvo_no_passado"
  | "alvo_longe"
  | "topico_inexistente"
  | "limite_diario";

export type MentorFollowUpParse =
  | { kind: "none" }
  | { kind: "cancel" }
  | { kind: "invalid"; reason: MentorFollowUpReason }
  | {
      kind: "schedule";
      at: number;
      /** Texto ditado pelo aluno: entrega exatamente isso, sem template. */
      literalText?: string;
      /** Assunto do lembrete ("revisar Crase"): entrega "Lembrete: …". */
      reminderText?: string;
    };

function normalize(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function tzOffsetMs(now: number, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(now)))
    map[part.type] = part.value;
  const asUTC = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour) % 24,
    Number(map.minute),
    Number(map.second),
  );
  return asUTC - Math.floor(now / 1000) * 1000;
}

/** Converte data/hora local do aluno (fuso) em epoch ms. */
function localDateTimeToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let at = guess - tzOffsetMs(guess, timeZone);
  // Segunda passada cobre mudança de horário de verão no mesmo dia.
  at = guess - tzOffsetMs(at, timeZone);
  return at;
}

function localDateParts(
  now: number,
  timeZone: string,
): { year: number; month: number; day: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(now)))
    map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
  };
}

const CANCEL_NOUN =
  /\b(pedi|pedido|lembrete|agendad\w*|marcad\w*|follow|resposta|isso\s+que)\b/;
const CANCEL_VERB =
  /\b(cancela|cancelar|esquece|esquecer|desmarca|desmarcar)\b/;

const FOLLOW_UP_CUE =
  /\b(me\s+(responde|responda|manda|mande|lembra|lembre|avisa|avise|chama|chame|pergunta|pergunte)|(responde|manda|lembra|avisa|chama)\s+(depois|mais\s+tarde)|depois\s+(me\s+)?(responde|manda|lembra|avisa|chama)|daqui\s+(a\s+)?\d)\b/;

function understandNumber(token: string | undefined): number | null {
  if (!token) return null;
  if (/^\d+$/.test(token)) return Number(token);
  if (token === "um" || token === "uma") return 1;
  if (token === "meia") return 0.5;
  if (token === "dois" || token === "duas") return 2;
  return null;
}

function parseRelative(
  msg: string,
  now: number,
): { at: number } | { invalid: "alvo_no_passado" } | null {
  const m = msg.match(
    /\b(?:daqui(?:\s+a)?|em|depois\s+de)\s+(\d{1,3}|um|uma|meia|dois|duas)\s*(minuto|min|m|hora|h|dia|d)(?:s)?\b/,
  );
  if (!m) return null;
  const amount = understandNumber(m[1]);
  if (amount == null) return null;
  const unit = m[2];
  const unitMs =
    unit.startsWith("min") || unit === "m"
      ? 60_000
      : unit.startsWith("h")
        ? 3_600_000
        : 86_400_000;
  const at = now + Math.round(amount * unitMs);
  if (at <= now) return { invalid: "alvo_no_passado" };
  return { at };
}

function parseHourToken(msg: string): { hour: number; minute: number } | null {
  let m = msg.match(/\b(\d{1,2})h(\d{2})?\b/);
  if (!m) m = msg.match(/\b(\d{1,2}):(\d{2})\b/);
  if (!m) {
    const alt = msg.match(
      /\b(?:as|a|para|por\s+volta\s+das?)\s+(\d{1,2})(?:\s*(?:horas?|hs?))?\b/,
    );
    if (alt) m = alt;
  }
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function parseAbsolute(
  msg: string,
  now: number,
  timeZone: string,
):
  | { at: number }
  | { invalid: "alvo_no_passado" }
  | { needsHour: true }
  | null {
  const dayMatch = msg.match(/\b(depois\s+de\s+amanha|amanha|hoje)\b/);
  const hourTok = parseHourToken(msg);
  if (!dayMatch && !hourTok) return null;
  if (dayMatch && !hourTok) return { needsHour: true };
  if (!hourTok) return null;

  let hour = hourTok.hour;
  const minute = hourTok.minute;
  const period = msg.match(
    /\b(?:de|da|pela|no)\s+(manha|tarde|noite|madrugada)\b/,
  )?.[1];
  if (period && (period === "tarde" || period === "noite") && hour < 12) {
    hour += 12;
  }

  const today = localDateParts(now, timeZone);
  let dayOffset = 0;
  if (dayMatch) {
    if (dayMatch[1].startsWith("depois")) dayOffset = 2;
    else if (dayMatch[1] === "amanha") dayOffset = 1;
  }
  const mk = (offset: number) => {
    const base = new Date(
      Date.UTC(today.year, today.month - 1, today.day + offset),
    );
    return localDateTimeToEpoch(
      base.getUTCFullYear(),
      base.getUTCMonth() + 1,
      base.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  };
  let at = mk(dayOffset);
  if (at <= now) {
    if (dayMatch) return { invalid: "alvo_no_passado" };
    // Sem palavra de dia: "às 8h" dito às 21h é a próxima ocorrência.
    at = mk(dayOffset + 1);
    if (at <= now) return { invalid: "alvo_no_passado" };
  }
  return { at };
}

/**
 * Palavras que não são nome de disciplina/tópico (ligação, tempo, pedido ou
 * substantivo genérico de estudo). A extração para no primeiro termo desses.
 */
const SUBJECT_STOP = new Set(
  (
    "a o as os um uma uns umas ao aos no na nos nas do da dos das em de para por com sem e ou que qual quais " +
    "me te se mim voce eu ele ela isso isto aquilo tudo nada algo aqui ai la ja agora mais menos bem como quando onde porque pra pro ate antes durante entre " +
    "meu minha seu sua nosso nossa este esta esse essa aquele aquela proximo proxima mesmo mesma " +
    "daqui depois hoje amanha ontem tarde manha noite madrugada cedo logo ainda so apenas tambem nao sim ok certo beleza blz favor gentileza obrigado obrigada oi ola ei bom boa " +
    "minuto minutos min hora horas h dia dias semana semanas mes meses ano anos segundo segundos " +
    "revisar revisa revisao revisoes estudar estuda estudo estudos questoes questao perguntas pergunta exercicios exercicio conteudo conteudos materia materias assunto assuntos topico topicos disciplina disciplinas " +
    "prova provas simulado simulados plano mentor soe fato fatos numero numeros dado dados coisa coisas tem tenho ter fazer faco faca "
  ).split(/\s+/),
);

/** Citações explícitas de disciplina/tópico, mesmo sem a palavra "tópico". */
function subjectCandidates(msg: string): string[] {
  const patterns = [
    /\b(?:topico|assunto|disciplina)\s+(?:de\s+|da\s+|do\s+|em\s+)?([a-z0-9\s]+)/,
    /\b(?:questoes|questao|perguntas?|exercicios?|conteudos?|materias?)\s+(?:de|sobre|do|da|dos|das)\s+([a-z0-9\s]+)/,
    /\b(?:revisar|estudar|revisa|estuda)\s+(?:o\s+|a\s+|os\s+|as\s+|sobre\s+|de\s+)?([a-z0-9\s]+)/,
    /\bsobre\s+(?:o\s+|a\s+|os\s+|as\s+)?(?:topico\s+|assunto\s+|disciplina\s+)?([a-z0-9\s]+)/,
  ];
  const out: string[] = [];
  for (const re of patterns) {
    const m = msg.match(re);
    if (!m) continue;
    const kept: string[] = [];
    for (const word of m[1].trim().split(/\s+/)) {
      if (SUBJECT_STOP.has(word) || /^\d+$/.test(word)) break;
      kept.push(word);
      if (kept.length >= 4) break;
    }
    if (kept.length > 0) out.push(kept.join(" "));
  }
  return out;
}

function candidateMatchesNames(candidate: string, names: string[]): boolean {
  const tokens = candidate.split(/\s+/).filter(Boolean);
  return names.some((name) => {
    if (name.includes(candidate) || candidate.includes(name)) return true;
    const nameTokens = name.split(/\s+/).filter(Boolean);
    return (
      tokens.some((t) => t.length >= 3 && nameTokens.includes(t)) ||
      nameTokens.some((t) => t.length >= 3 && tokens.includes(t))
    );
  });
}

function topicReferenceExists(
  msg: string,
  topicNames: string[],
  disciplineNames: string[],
): boolean {
  const names = [...topicNames, ...disciplineNames]
    .map((name) => normalize(name).trim())
    .filter(Boolean);
  if (names.length === 0) return true;
  const candidates = subjectCandidates(msg);
  // Pedido genérico, sem citar disciplina/tópico identificável, passa.
  if (candidates.length === 0) return true;
  return candidates.every((candidate) =>
    candidateMatchesNames(candidate, names),
  );
}

const LITERAL_MAX_CHARS = 500;
const REMINDER_MAX_CHARS = 200;

// Aspas simples/duplas/tipográficas, sempre coladas num verbo de fala: é o
// que separa "falando 'aloha'" (ordem) de "o que significa 'aloha'?"
// (pergunta comum, sem verbo de fala antes da aspa).
const QUOTED_AFTER_SPEECH =
  /\b(?:falando|dizendo|escrevendo|mandando|enviando|respondendo|me\s+(?:manda|mande|responde|responda|diz|diga|escreve|escreva|envia|envie|fala|fale)|(?:manda|mande|responde|responda|diz|diga|escreve|escreva|envia|envie)\s+(?:me\s+)?)\s*(?:exatamente\s+|s[oó]\s+|apenas\s+)?(?:'([^']+)'|"([^"]+)"|‘([^’]+)’|“([^”]+)”|«([^»]+)»)/i;

// Sem aspas: "responde só aloha", "me manda exatamente aloha". O conteúdo vai
// até o fim da frase ou até a expressão de tempo ("… aloha daqui a 1 minuto").
const UNQUOTED_AFTER_SO =
  /\b(?:me\s+)?(?:manda|mande|responde|responda|diz|diga|escreve|escreva|envia|envie|fala|fale)\s+(?:exatamente|s[oó]|apenas)\s+(.+?)(?=\s+(?:daqui|em|depois\s+de|hoje|amanh[aã]|[aà]s)(?![\wÀ-ÿ])|[.!?\n]|$)/i;

function cleanPayload(raw: string | undefined, max: number): string | null {
  const text = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > max) return null;
  return text;
}

/**
 * Texto literal ditado pelo aluno ("me mande em 1 minuto falando 'aloha'").
 * Determinístico e conservador: sem verbo de fala colado no conteúdo,
 * devolve null e o follow-up segue o caminho normal (template no disparo).
 */
export function extractLiteralPayload(message: string): string | null {
  const original = String(message ?? "");
  const quoted = original.match(QUOTED_AFTER_SPEECH);
  if (quoted) {
    return cleanPayload(
      quoted[1] ?? quoted[2] ?? quoted[3] ?? quoted[4] ?? quoted[5],
      LITERAL_MAX_CHARS,
    );
  }
  const unquoted = original.match(UNQUOTED_AFTER_SO);
  if (unquoted) return cleanPayload(unquoted[1], LITERAL_MAX_CHARS);
  return null;
}

// "me lembra de revisar Crase daqui a 1h" / "me lembra daqui a 1h de revisar
// Crase": o assunto é do aluno, então o disparo é "Lembrete: revisar Crase",
// nunca template de estatística.
const REMINDER_SUBJECT_FIRST =
  /\bme\s+lembr(?:a|e)\s+(?:de\s+)?(.+?)(?=\s+(?:daqui|em|depois\s+de|hoje|amanh[aã]|[aà]s)(?![\wÀ-ÿ])|[.!?\n]|$)/i;
const REMINDER_TIME_FIRST =
  /\bme\s+lembr(?:a|e)\s+(?:daqui(?:\s+a)?|em|depois\s+de)\s+\S+\s*(?:minutos?|min|horas?|h|dias?|d)\s+(?:de\s+)?(.+?)(?=[.!?\n]|$)/i;

export function extractReminderSubject(message: string): string | null {
  const original = String(message ?? "");
  const match =
    original.match(REMINDER_TIME_FIRST) ??
    original.match(REMINDER_SUBJECT_FIRST);
  if (!match) return null;
  const subject = cleanPayload(match[1], REMINDER_MAX_CHARS);
  if (!subject) return null;
  // "me lembra daqui a 10 minutos" sem assunto não é lembrete: o resto é só
  // a expressão de tempo, que o extrator não pode devolver como assunto.
  if (
    /^(?:daqui|em|depois|hoje|amanh[aã]|[aà]s|\d)/i.test(subject) ||
    /^(?:revisar|estudar)$/i.test(subject)
  ) {
    return null;
  }
  return subject;
}

/**
 * Texto final de um follow-up com conteúdo do aluno (literal ou lembrete),
 * ou null quando é follow-up comum (template calculado no disparo).
 * Itens antigos, gravados só com `question`, derivam o conteúdo da pergunta.
 */
export function mentorFollowUpUserText(item: {
  literalText?: string | null;
  reminderText?: string | null;
  question?: string | null;
}): string | null {
  const literal =
    cleanPayload(item.literalText ?? undefined, LITERAL_MAX_CHARS) ??
    (item.question ? extractLiteralPayload(item.question) : null);
  if (literal) return literal;
  const reminder =
    cleanPayload(item.reminderText ?? undefined, REMINDER_MAX_CHARS) ??
    (item.question ? extractReminderSubject(item.question) : null);
  if (reminder) return `Lembrete: ${reminder}`;
  return null;
}

export function parseFollowUpRequest(
  message: string,
  now: number,
  opts?: {
    timeZone?: string;
    topicNames?: string[];
    disciplineNames?: string[];
  },
): MentorFollowUpParse {
  const msg = normalize(message);
  if (!msg) return { kind: "none" };
  if (CANCEL_VERB.test(msg) && CANCEL_NOUN.test(msg)) return { kind: "cancel" };

  const hasCue = FOLLOW_UP_CUE.test(msg);
  const relative = hasCue ? parseRelative(msg, now) : null;
  const absoluteLook =
    hasCue && !relative
      ? parseAbsolute(msg, now, mentorTimeZone(opts?.timeZone))
      : null;
  if (!hasCue) {
    // "em 10 minutos" sem verbo de pedido não vira compromisso.
    return { kind: "none" };
  }
  if (relative && "invalid" in relative)
    return { kind: "invalid", reason: relative.invalid };
  if (absoluteLook && "invalid" in absoluteLook)
    return { kind: "invalid", reason: absoluteLook.invalid };
  if (absoluteLook && "needsHour" in absoluteLook)
    return { kind: "invalid", reason: "sem_hora" };
  const found = relative ?? absoluteLook;
  if (!found || !("at" in found))
    return { kind: "invalid", reason: "sem_hora" };

  const literalText = extractLiteralPayload(message) ?? undefined;
  const reminderText = literalText
    ? undefined
    : (extractReminderSubject(message) ?? undefined);
  // Texto ditado não cita tópico do plano: é ordem de conteúdo, não assunto.
  if (
    !literalText &&
    !topicReferenceExists(
      msg,
      opts?.topicNames ?? [],
      opts?.disciplineNames ?? [],
    ) &&
    ((opts?.topicNames?.length ?? 0) > 0 ||
      (opts?.disciplineNames?.length ?? 0) > 0)
  ) {
    return { kind: "invalid", reason: "topico_inexistente" };
  }
  if (found.at <= now) return { kind: "invalid", reason: "alvo_no_passado" };
  if (found.at > now + MENTOR_FOLLOWUP_MAX_MS)
    return { kind: "invalid", reason: "alvo_longe" };
  return {
    kind: "schedule",
    at: found.at,
    ...(literalText ? { literalText } : {}),
    ...(reminderText ? { reminderText } : {}),
  };
}

export type MentorFollowUpDecision =
  | { action: "none" }
  | { action: "cancel"; reply: string }
  | { action: "reply"; reason: MentorFollowUpReason; reply: string }
  | {
      action: "schedule";
      at: number;
      label: string;
      reply: string;
      literalText?: string;
      reminderText?: string;
    };

/** Frases determinísticas: o modelo não decide hora nem promete o que não cabe. */
export const MENTOR_FOLLOWUP_REPLIES: Record<MentorFollowUpReason, string> = {
  sem_hora:
    'Não entendi a hora. Me diz assim: "daqui a 10 minutos", "hoje às 21h30" ou "amanhã às 8h".',
  alvo_no_passado:
    "Essa hora já passou. Me diz um horário daqui pra frente, por exemplo: daqui a 5 minutos.",
  alvo_longe:
    "Só consigo agendar até 7 dias à frente. Me diz uma hora dentro desse prazo.",
  topico_inexistente:
    "Não achei esse tópico ou disciplina no seu plano, então não agendei. Confere o nome e me pede de novo.",
  limite_diario:
    "Já tenho 3 respostas agendadas para hoje. Cancela uma ou me pede outra depois.",
};

export const MENTOR_FOLLOWUP_CANCEL_REPLY =
  "Cancelei o que você me pediu. Não vou te lembrar disso depois.";

export function decideMentorFollowUpChat(input: {
  message: string;
  now: number;
  pendingToday: number;
  timeZone?: string;
  topicNames?: string[];
  disciplineNames?: string[];
}): MentorFollowUpDecision {
  const parsed = parseFollowUpRequest(input.message, input.now, {
    timeZone: input.timeZone,
    topicNames: input.topicNames,
    disciplineNames: input.disciplineNames,
  });
  if (parsed.kind === "none") return { action: "none" };
  if (parsed.kind === "cancel")
    return { action: "cancel", reply: MENTOR_FOLLOWUP_CANCEL_REPLY };
  if (parsed.kind === "invalid")
    return {
      action: "reply",
      reason: parsed.reason,
      reply: MENTOR_FOLLOWUP_REPLIES[parsed.reason],
    };
  if (input.pendingToday >= MENTOR_FOLLOWUP_DAILY_LIMIT)
    return {
      action: "reply",
      reason: "limite_diario",
      reply: MENTOR_FOLLOWUP_REPLIES.limite_diario,
    };
  const label = mentorFollowUpLabel(parsed.at, input.now, input.timeZone);
  // O ack confirma o CONTEÚDO, não só a hora: é a prova de que a ordem foi
  // entendida ("aloha", não estatística).
  const reply = parsed.literalText
    ? `Combinado: ${label} eu te mando exatamente: ${parsed.literalText}${/[.!?…]$/.test(parsed.literalText) ? "" : "."}`
    : parsed.reminderText
      ? `Combinado: ${label} eu te lembro: ${parsed.reminderText}.`
      : `Combinado: eu te respondo ${label}.`;
  return {
    action: "schedule",
    at: parsed.at,
    label,
    reply,
    ...(parsed.literalText ? { literalText: parsed.literalText } : {}),
    ...(parsed.reminderText ? { reminderText: parsed.reminderText } : {}),
  };
}

export interface MentorFollowUpSnapshot {
  pendingRevisions?: number | null;
  daysWithoutStudy?: number | null;
  accuracy?: number | null;
}

/**
 * Texto do follow-up calculado NO DISPARO com os números daquele momento.
 * Sem número disponível, fala sem número (nunca inventa).
 */
export function buildMentorFollowUpText(input: {
  at: number;
  now: number;
  snapshot: MentorFollowUpSnapshot;
  timeZone?: string;
}): { text: string; numbers: number[] } {
  const { snapshot } = input;
  const numbers: number[] = [];
  const clauses: string[] = [];
  const pending = snapshot.pendingRevisions;
  const days = snapshot.daysWithoutStudy;
  const accuracy = snapshot.accuracy;
  if (
    typeof pending === "number" &&
    Number.isFinite(pending) &&
    pending <= 100
  ) {
    numbers.push(Math.round(pending));
    clauses.push(
      pending === 1
        ? "1 revisão pendente para hoje"
        : `${Math.round(pending)} revisões pendentes para hoje`,
    );
  }
  if (typeof days === "number" && Number.isFinite(days)) {
    numbers.push(Math.round(days));
    clauses.push(
      Math.round(days) === 1
        ? "1 dia sem estudar"
        : `${Math.round(days)} dias sem estudar`,
    );
  }
  if (
    clauses.length === 0 &&
    typeof accuracy === "number" &&
    Number.isFinite(accuracy)
  ) {
    numbers.push(Math.round(accuracy));
    clauses.push(`${Math.round(accuracy)}% de acerto geral`);
  }
  if (clauses.length === 0) {
    return {
      text: "Você me pediu para eu te responder agora. Neste momento não há dado novo para eu te dizer com número, e eu prefiro não inventar.",
      numbers: [],
    };
  }
  return {
    text: `Você me pediu para eu te responder agora. Neste momento: ${clauses.join(" e ")}.`,
    numbers,
  };
}
