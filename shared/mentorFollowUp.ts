/**
 * Follow-up do chat do Mentor (Leva A, item 3; CTO 14/12).
 *
 * A hora é extraída por REGRA determinística, nunca pelo modelo. Sem hora
 * reconhecível não agenda e diz que não entendeu. Limites: 3 ativos por dia,
 * alvo no passado não agenda, alvo a mais de 7 dias não agenda, tópico que não
 * existe no plano não agenda. Texto é calculado no disparo, nunca no pedido.
 */
import { mentorFollowUpLabel, mentorTimeZone } from "./mentorClock";
import { parseMentorAddressRequest } from "./mentorMemory";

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
  | "limite_diario"
  | "sem_antecedente"
  | "antecedente_ambiguo"
  | "negado"
  | "sem_pendente"
  | "alvo_ambiguo"
  | "alvo_nao_encontrado";

/** Mensagem visível da conversa, em ordem cronológica, para a anáfora. */
export interface MentorFollowUpPreviousMessage {
  role?: string;
  content?: string;
  kind?: string | null;
}

export type MentorFollowUpParse =
  | { kind: "none" }
  | { kind: "cancel"; targetIds?: number[] }
  | { kind: "invalid"; reason: MentorFollowUpReason }
  /** "Repete isso" sem hora: repete já, sem agendar nada. */
  | { kind: "repeat_now"; literalText: string }
  | {
      kind: "schedule";
      at: number;
      /** Texto ditado pelo aluno: entrega exatamente isso, sem template. */
      literalText?: string;
      /** Assunto do lembrete ("revisar Crase"): entrega "Lembrete: …". */
      reminderText?: string;
    };

const SLANG_WORDS: Record<string, string> = {
  vc: "voce",
  vcs: "voces",
  tbm: "tambem",
  hj: "hoje",
  dps: "depois",
  agr: "agora",
  pq: "porque",
  q: "que",
  cansela: "cancela",
  canselar: "cancelar",
  canselaa: "cancela",
};

/**
 * Cópia de casamento: sem acento, gíria funcional expandida ("vc", "dps",
 * "hj"), typo comum de verbo de comando ("cansela") e letra esticada
 * colapsada ("mandaaa" -> "manda"). Não é corretor: conteúdo ditado nunca
 * passa por aqui, só a análise de intenção/tempo.
 */
function normalize(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([a-z])\1{2,}/g, "$1")
    .replace(/\b[a-z]+\b/g, (word) => SLANG_WORDS[word] ?? word);
}

/** "manda-me farol" -> "me manda farol": clítico vira a forma com "me". */
function normalizeClitics(text: string): string {
  return String(text ?? "")
    .replace(/\bdps(?=\s+(?:de|\d))/gi, "depois")
    .replace(
      /\b(manda|envia|diz|fala|escreve|lembra|avisa|chama|responde|repete|pergunta)-me\b/gi,
      "me $1",
    );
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

/**
 * Verbos cujo objeto é o conteúdo da fala ("manda 'X'", "diz X"). É a
 * presença de um deles que separa ordem de conteúdo de pergunta comum
 * ("o que significa 'aloha'?" não tem verbo de fala) e de lembrete
 * ("me lembra de revisar 'Crase'" não vira literal "Crase").
 * Formas sem acento: casam com a mensagem normalizada e, com a flag i,
 * também com o texto original.
 */
const SPEECH_VERBS =
  "manda|mande|mandar|mandando|envia|envie|enviar|enviando|" +
  "responde|responda|responder|respondendo|diz|diga|dizer|dizendo|" +
  "fala|fale|falar|falando|escreve|escreva|escrever|escrevendo|" +
  "pergunta|pergunte|perguntar|perguntando|repete|repita|repetir|repetindo|" +
  "reenvia|reenvie|reenviar|digita|digite|digitar";
const SPEECH_VERB_RE = new RegExp(`\\b(?:${SPEECH_VERBS})\\b`);

/**
 * Anáfora de repetição: o objeto aponta para a fala anterior do Mentor,
 * não é conteúdo ditado. "essa frase novamente" entregue literal era o
 * erro: o conteúdo certo é o antecedente ("headset"), resolvido da
 * conversa visível. Só o objeto anafórico (com ou sem "de novo") conta;
 * conteúdo de verdade no meio ("manda as questões de novo") não é anáfora.
 */
const ANAPHORIC_NOUN = "(?:frase|mensagem|msg|texto|palavra|coisa)";
const ANAPHORIC_OBJECT =
  `(?:isso|isto|aquilo|ela|ele|isso\\s+ai|esse\\s+ai|essa\\s+ai|o\\s+mesmo|a\\s+mesma|[ao]\\s+anterior` +
  `|o\\s+que\\s+voce\\s+(?:falou|disse|mandou|enviou|escreveu)` +
  `|(?:essa|esse|esta|este|aquela|aquele)(?:\\s+mesm[ao])?\\s+${ANAPHORIC_NOUN}` +
  `|[ao]\\s+mesm[ao]\\s+${ANAPHORIC_NOUN}` +
  `|[ao]\\s+ultim[ao](?:\\s+${ANAPHORIC_NOUN})?` +
  `|[ao]\\s+${ANAPHORIC_NOUN}(?:\\s+anterior)?)` +
  `(?:\\s+que\\s+voce\\s+(?:falou|disse|mandou|enviou|escreveu))?`;
const AGAIN_MARKER = "(?:de\\s+novo|novamente|outra\\s+vez|mais\\s+uma\\s+vez)";
const ANAPHORIC_ONLY_RE = new RegExp(
  `^${ANAPHORIC_OBJECT}(?:\\s+${AGAIN_MARKER})?$`,
);

const AMOUNT_ONES = "um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove";
const AMOUNT_TENS =
  "vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa";
const AMOUNT_TEENS =
  "dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezasseis|dezessete|dezassete|dezoito|dezenove";
const AMOUNT_WORDS = `${AMOUNT_ONES}|${AMOUNT_TEENS}|${AMOUNT_TENS}|cem|cento|meio|meia`;
const AMOUNT_NC =
  `(?:\\d{1,3}(?:[.,]\\d+)?` +
  `|cento\\s+e\\s+(?:(?:${AMOUNT_TENS})\\s+e\\s+(?:${AMOUNT_ONES})|${AMOUNT_TENS}|${AMOUNT_TEENS}|${AMOUNT_ONES})` +
  `|(?:${AMOUNT_TENS})\\s+e\\s+(?:${AMOUNT_ONES})` +
  `|${AMOUNT_WORDS})`;
const RELATIVE_UNIT_NC =
  "(?:segundos?|segundinhos?|segudos?|segs?|minutos?|minutinhos?|mins?|horas?|horinhas?|hrs?|dias?|semanas?|s|m|h|d)";

const FOLLOW_UP_CUE = new RegExp(
  "\\b(me\\s+(?:responde|responda|responder|manda|mande|mandar|envia|envie|enviar|diz|diga|dizer|fala|fale|falar|escreve|escreva|escrever|lembra|lembre|lembrar|avisa|avise|avisar|chama|chame|chamar|pergunta|pergunte|perguntar|repete|repita|repetir|reenvia|reenvie|reenviar)" +
    "|(?:responde|manda|envia|diz|fala|escreve|lembra|avisa|chama)\\s+(?:depois|mais\\s+tarde)" +
    "|depois\\s+(?:me\\s+)?(?:responde|manda|envia|diz|fala|escreve|lembra|avisa|chama)" +
    "|quero\\s+(?:receber|ouvir|ver)" +
    `|daqui\\s+(?:(?:a|ha)\\s+)?(?:\\d+|${AMOUNT_WORDS})(?:\\s*${RELATIVE_UNIT_NC})?)\\b`,
);

/**
 * Duração relativa composicional: preposição ("daqui a", "daqui", "em",
 * "dentro de", "depois de", "após") ou sufixo ("20 segundos depois"),
 * quantidade em número ou por extenso, unidade s/seg/min/h/dia/semana e
 * rabicho composto ("1 minuto e meio", "2 min e 30s", "2min30s", "1h30").
 * Número com unidade é duração, nunca hora do dia: "20 segundos" não é
 * 20h; hora do dia é "às 20h"/"20:30", sem unidade de duração.
 */
const RELATIVE_TIME_RE = new RegExp(
  "\\b(?:" +
    `(?:daqui(?:\\s+(?:a|ha))?|em(?:\\s+ate)?|dentro\\s+de|depois\\s+de|apos)\\s+` +
    `(?<amount>${AMOUNT_NC})\\s*(?<unit>${RELATIVE_UNIT_NC})(?![a-z])` +
    `(?:\\s+e\\s+(?<half>meio|meia)\\b` +
    `|\\s*(?:e\\s+)?(?<extraAmount>${AMOUNT_NC})\\s*(?<extraUnit>${RELATIVE_UNIT_NC})(?![a-z])` +
    `|\\s+e\\s+(?<bareExtra>${AMOUNT_NC})(?!\\s*(?:${RELATIVE_UNIT_NC})(?![a-z]))\\b` +
    `|(?<clockMinutes>\\d{1,2})(?:\\s*(?:minutos?|mins?|m)\\b)?)?` +
    `|(?<amountAfter>${AMOUNT_NC})\\s*(?<unitAfter>${RELATIVE_UNIT_NC})(?![a-z])` +
    `\\s+depois\\b(?!\\s+(?:de|do|da|dos|das)\\b)` +
    ")",
);

/**
 * Há cue temporal reconhecível na mensagem normalizada? É o portão do
 * fallback entre aspas: follow-up com trecho entre aspas entrega o trecho.
 */
const CALENDAR_DATE =
  /\b(?:dia\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b|\bdia\s+(\d{1,2})(?![\d/h:])\b/;
const CALENDAR_WEEKDAY =
  /\b(?:(?:n[oa]|nest[ea]|proxim[oa]|est[ea])\s+(?:proxim[oa]\s+)?(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:[-\s]feira)?|(segunda|terca|quarta|quinta|sexta)[-\s]feira|(domingo|sabado))\b/;
const WEEKDAYS = [
  "domingo",
  "segunda",
  "terca",
  "quarta",
  "quinta",
  "sexta",
  "sabado",
];

function hasTemporalCue(normalized: string): boolean {
  return (
    RELATIVE_TIME_RE.test(normalized) ||
    CALENDAR_DATE.test(normalized) ||
    CALENDAR_WEEKDAY.test(normalized) ||
    /\b(?:hoje|amanha|depois\s+de\s+amanha)\b/.test(normalized) ||
    /\b\d{1,2}h\d{0,2}\b/.test(normalized) ||
    /\b\d{1,2}:\d{2}\b/.test(normalized) ||
    /\bas\s+\d{1,2}\b/.test(normalized)
  );
}

const NUMBER_WORDS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  quatorze: 14,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezasseis: 16,
  dezessete: 17,
  dezassete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
  cem: 100,
  cento: 100,
  meio: 0.5,
  meia: 0.5,
};

function understandNumber(token: string | undefined): number | null {
  if (!token) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(token)) return Number(token.replace(",", "."));
  // Quantidade composta por extenso: "vinte e cinco", "cento e vinte".
  if (token.includes(" e ")) {
    let total = 0;
    for (const part of token.split(/\s+e\s+/)) {
      const value = NUMBER_WORDS[part];
      if (value == null) return null;
      total += value;
    }
    return total;
  }
  return NUMBER_WORDS[token] ?? null;
}

function relativeUnitMs(unit: string): number {
  if (unit.startsWith("seg") || unit === "s") return 1_000;
  if (unit.startsWith("min") || unit === "m") return 60_000;
  if (unit.startsWith("h")) return 3_600_000;
  if (unit.startsWith("semana")) return 7 * 86_400_000;
  return 86_400_000;
}

function parseRelative(
  msg: string,
  now: number,
): { at: number } | { invalid: "alvo_no_passado" | "sem_hora" } | null {
  const m = msg.match(RELATIVE_TIME_RE);
  if (!m?.groups || m.index == null) return null;
  const g = m.groups;
  const amount = understandNumber(g.amount ?? g.amountAfter);
  const unit = g.unit ?? g.unitAfter;
  if (amount == null || !unit) return null;
  const unitMs = relativeUnitMs(unit);
  let deltaMs = amount * unitMs;
  // Rabicho composto: "1 minuto e meio", "2 min e 30s", "1h30", e o
  // rabicho pelado na unidade imediatamente menor: "1h e 20" (minutos),
  // "uma hora e vinte", "2 minutos e 30" (segundos), "1 dia e 2" (horas).
  if (g.half) {
    deltaMs += unitMs / 2;
  } else if (g.extraAmount && g.extraUnit) {
    const extra = understandNumber(g.extraAmount);
    if (extra != null) deltaMs += extra * relativeUnitMs(g.extraUnit);
  } else if (g.bareExtra) {
    const bare = understandNumber(g.bareExtra);
    const smallerMs =
      unitMs === 3_600_000
        ? 60_000
        : unitMs === 60_000
          ? 1_000
          : unitMs === 86_400_000
            ? 3_600_000
            : unitMs === 7 * 86_400_000
              ? 86_400_000
              : null;
    if (bare == null || smallerMs == null || bare * smallerMs >= unitMs)
      return { invalid: "sem_hora" };
    deltaMs += bare * smallerMs;
  } else if (g.clockMinutes && unitMs === 3_600_000) {
    deltaMs += Number(g.clockMinutes) * 60_000;
  }
  // Sem truncamento silencioso: sobra de quantidade colada na expressão
  // ("em 1h e 20 e 30", "em 1h e") pergunta em vez de agendar cortado.
  const rest = msg.slice(m.index + m[0].length);
  if (
    new RegExp(`^\\s+e\\s+(?:${AMOUNT_NC})\\b`).test(rest) ||
    /^\s+e\s*$/.test(rest)
  )
    return { invalid: "sem_hora" };
  const at = now + Math.round(deltaMs);
  if (at <= now) return { invalid: "alvo_no_passado" };
  return { at };
}

function parseHourToken(msg: string): { hour: number; minute: number } | null {
  if (/\bmeio[\s-]dia\b/.test(msg)) return { hour: 12, minute: 0 };
  if (/\bmeia[\s-]noite\b/.test(msg)) return { hour: 0, minute: 0 };
  const wordHour = msg.match(
    new RegExp(
      `\\b(?:as|a)\\s+(${AMOUNT_NC})(?:\\s+e\\s+(meia|${AMOUNT_NC}))?\\b(?!\\s*(?:${RELATIVE_UNIT_NC})(?![a-z]))`,
    ),
  );
  if (wordHour && !/^\d/.test(wordHour[1])) {
    const hour = understandNumber(wordHour[1]);
    const minute =
      wordHour[2] === "meia"
        ? 30
        : wordHour[2]
          ? understandNumber(wordHour[2])
          : 0;
    if (
      hour != null &&
      minute != null &&
      hour <= 23 &&
      minute <= 59 &&
      // "daqui a oito" sem unidade pergunta; hora pelada por extenso só
      // vale com dia/período no entorno ou "as" explícito.
      (/\bas\s/.test(wordHour[0]) ||
        /\b(hoje|amanha|manha|tarde|noite|madrugada)\b/.test(msg))
    )
      return { hour, minute };
  }
  const periodHour = msg.match(
    new RegExp(
      `\\b(${AMOUNT_NC})\\s+(?:da|de)\\s+(manha|tarde|noite|madrugada)\\b`,
    ),
  );
  if (periodHour && !/^\d/.test(periodHour[1])) {
    const hour = understandNumber(periodHour[1]);
    if (hour != null && hour <= 23) return { hour, minute: 0 };
  }
  let m = msg.match(/\b(\d{1,2})h(\d{2})?\b/);
  if (!m) m = msg.match(/\b(\d{1,2}):(\d{2})\b/);
  if (!m) {
    // Hora pelada ("às 20", "para 20h") só vale sem quantidade relativa no
    // meio: em "daqui a 20 segundos" o "a 20" é quantidade, não 20h, e em
    // "daqui a 20" sem unidade a resposta certa é perguntar a hora.
    const hasRelativeAmount = new RegExp(
      `\\bdaqui(?:\\s+a)?\\s+(?:\\d+|${AMOUNT_WORDS})`,
    ).test(msg);
    if (!hasRelativeAmount) {
      const alt = msg.match(
        /\b(?:as|a|para|por\s+volta\s+das?)\s+(\d{1,2})(?:\s*(?:horas?|hs?))?\b(?!\s*(?:segundos?|seg|minutos?|min|dias?|semanas?)\b)/,
      );
      if (alt) m = alt;
    }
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
  | { invalid: "alvo_no_passado" | "sem_hora" | "alvo_ambiguo" }
  | { needsHour: true }
  | null {
  const dayMatch = msg.match(/\b(depois\s+de\s+amanha|amanha|hoje)\b/);
  const date = msg.match(CALENDAR_DATE);
  const weekday = msg.match(CALENDAR_WEEKDAY);
  const daySpecified = Boolean(dayMatch || date || weekday);
  if ([dayMatch, date, weekday].filter(Boolean).length > 1)
    return { invalid: "alvo_ambiguo" };
  const hourTok = parseHourToken(msg.replace(CALENDAR_DATE, " "));
  if (!daySpecified && !hourTok) return null;
  if (daySpecified && !hourTok) return { needsHour: true };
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
  if (date) {
    const requestedDay = Number(date[1] ?? date[4]);
    const requestedMonth = Number(date[2] ?? today.month);
    const requestedYear = Number(date[3] ?? today.year);
    const probe = new Date(
      Date.UTC(requestedYear, requestedMonth - 1, requestedDay),
    );
    if (
      probe.getUTCDate() !== requestedDay ||
      probe.getUTCMonth() + 1 !== requestedMonth
    ) {
      return { invalid: "sem_hora" };
    }
    const at = localDateTimeToEpoch(
      requestedYear,
      requestedMonth,
      requestedDay,
      hour,
      minute,
      timeZone,
    );
    return at > now ? { at } : { invalid: "alvo_no_passado" };
  }
  if (weekday) {
    const day = WEEKDAYS.indexOf(weekday[1] ?? weekday[2] ?? weekday[3]);
    const currentDay = new Date(
      Date.UTC(today.year, today.month - 1, today.day),
    ).getUTCDay();
    dayOffset = (day - currentDay + 7) % 7;
    if (dayOffset === 0 && /\bproxim[oa]\b/.test(weekday[0])) dayOffset = 7;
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
    if (weekday) return { at: mk(dayOffset + 7) };
    if (daySpecified) return { invalid: "alvo_no_passado" };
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

// Aspas simples/duplas/tipográficas depois de verbo de fala, com as
// palavrinhas naturais no meio: "me manda um \"Yousef\" em 1 minuto",
// "envia uma 'boa noite'", "diz a palavra «aloha»", "escreve o texto: “oi”".
// Era o artigo ("um") entre o verbo e a aspa que derrubava o extrator
// antigo e entregava o template de estatística no lugar do literal.
const QUOTED_AFTER_SPEECH = new RegExp(
  "\\b(?:me\\s+)?(?:" +
    SPEECH_VERBS +
    ")\\b(?:\\s+(?:me|pra|para|mim|um|uma|uns|umas|o|a|os|as|com|mensagem|msg|texto|frase|palavra|coisa|seguinte|exatamente|s[oó]|apenas|isso|isto))*" +
    "\\s*[:\\-–—]?\\s*(?:'([^']+)'|\"([^\"]+)\"|‘([^’]+)’|“([^”]+)”|«([^»]+)»)",
  "i",
);

// Qualquer trecho entre aspas (fallback): em mensagem de follow-up com cue
// temporal e verbo de fala, o trecho entre aspas É o literal, mesmo longe
// do verbo ("me manda em 1 minuto a seguinte mensagem: \"Yousef\"").
const QUOTED_TRECHO =
  /'([^'\n]+)'|"([^"\n]+)"|‘([^’\n]+)’|“([^”\n]+)”|«([^»\n]+)»/;

// Fronteira do conteúdo sem aspas: a expressão de tempo ou o fim da frase.
// "em" só é fronteira quando vem com quantidade ("em 1 minuto"), senão
// "fala eu estou em casa em 1 minuto" cortaria no primeiro "em".
const AMOUNT_WORDS_ACCENT =
  "um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|" +
  "treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|" +
  "vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|meio|meia";
const TIME_BOUNDARY =
  "(?=\\s+(?:daqui(?:\\s+(?:a|ha|há))?\\s+(?:\\d|[a-zà-ÿ]+)" +
  `|(?:em|dentro\\s+de|depois\\s+de|ap[oó]s)\\s+(?:\\d+(?:[.,]\\d+)?|${AMOUNT_WORDS_ACCENT})(?:\\s+e\\s+(?:\\d+|${AMOUNT_WORDS_ACCENT}))?\\s*(?:segundos?|segundinhos?|segs?|minutos?|minutinhos?|mins?|horas?|horinhas?|hrs?|dias?|semanas?|s|m|h|d)(?![a-zà-ÿ])` +
  "|\\d+\\s*(?:segundos?|segundinhos?|segs?|minutos?|minutinhos?|mins?|horas?|horinhas?|hrs?|s|min|h)\\s+depois\\b" +
  "|hoje\\b|hj\\b|amanh[aã](?![a-zà-ÿ])|[aà]s\\s+\\d|\\d{1,2}h\\d{0,2}\\b|\\d{1,2}:\\d{2}\\b)|[.!?\\n]|$)";

// Sem aspas, forma explícita: "responde só aloha", "me manda exatamente
// boa noite daqui a 1 minuto".
const UNQUOTED_AFTER_SO = new RegExp(
  "\\b(?:me\\s+)?(?:" +
    SPEECH_VERBS +
    ")\\s+(?:exatamente|s[oó]|apenas)\\s+([^.!?\\n]+?)" +
    TIME_BOUNDARY,
  "i",
);

// Sem aspas, verbo de fala puro: "diz aloha em 1 minuto", "me fala bom dia
// daqui a 5 minutos", "escreve bora estudar em 1 minuto". O objeto desses
// verbos é a própria fala; as guardas em cleanUnquotedPayload é que separam
// isso de "diz o que é crase" / "escreve uma redação".
const UNQUOTED_SPEECH = new RegExp(
  "\\b(?:me\\s+)?(?:diz|diga|dizer|fala|fale|falar|escreve|escreva|escrever|pergunta|pergunte|perguntar|digita|digite|digitar)\\s+([^.!?\\n]+?)" +
    TIME_BOUNDARY,
  "i",
);

// Sem aspas, manda/envia/responde: só conteúdo curto ("me manda aloha em
// 1 minuto"). Conteúdo longo ou com artigo é pedido de material/assunto
// ("me manda as questões de Crase…"), não literal.
const UNQUOTED_SEND = new RegExp(
  "\\b(?:me\\s+)?(?:manda|mande|mandar|envia|envie|enviar|responde|responda|responder|repete|repita|repetir|reenvia|reenvie|reenviar)\\s+([^.!?\\n]+?)" +
    TIME_BOUNDARY,
  "i",
);

function cleanPayload(raw: string | undefined, max: number): string | null {
  const text = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > max) return null;
  return text;
}

/** Inícios que denunciam pergunta/assunto/material, não fala ditada. */
const UNQUOTED_REJECT_START = new Set(
  (
    "o a os as um uma uns umas sobre qual quais como quando onde porque que se so exatamente apenas ai entao " +
    "daqui em depois hoje amanha as com para pra de do da dos das no na nos nas ao aos me te isso isto ele ela voce " +
    "mensagem texto frase palavra questoes questao revisao revisoes resumo materia topico assunto lembrete aviso coisa algo tudo " +
    "explica explicar resume resumir conta contar mostra mostrar lista listar gera gerar cria criar faz fazer revisa revisar estuda estudar corrige corrigir traduz traduzir significa"
  ).split(/\s+/),
);

function cleanUnquotedPayload(
  raw: string | undefined,
  maxWords: number,
): string | null {
  let text = cleanPayload(raw, LITERAL_MAX_CHARS);
  if (!text) return null;
  // Rabicho de cortesia não faz parte da fala ditada.
  text = text
    .replace(/^(?:a[ií]|ent[aã]o|n[eé])[,:\s]+/i, "")
    .replace(/\s+(?:por\s+favor|a[ií]|pra|para)$/i, "")
    .replace(/[,;:]+$/, "")
    .trim();
  // "diz aloha de novo": o marcador de repetição é ordem, não conteúdo.
  // "manda pra mim a palavra headset": destinatário e rótulo também não.
  text = text
    .replace(/\s+(?:de\s+novo|novamente|outra\s+vez|mais\s+uma\s+vez)$/i, "")
    .replace(/^(?:pra|para)\s+mim\s+/i, "")
    .replace(
      /^(?:(?:a|o|uma|um)\s+(?:mensagem|msg|frase|palavra|texto)|msg)\s+/i,
      "",
    )
    .trim();
  if (!text || /[?'"‘’“”«»]/.test(text)) return null;
  const normalized = normalize(text);
  // Objeto anafórico puro ("essa frase novamente", "isso", "a mesma
  // frase", "novamente") aponta para a fala anterior; nunca é o literal.
  if (
    ANAPHORIC_ONLY_RE.test(normalized) ||
    new RegExp(`^${AGAIN_MARKER}$`).test(normalized)
  )
    return null;
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > maxWords) return null;
  if (UNQUOTED_REJECT_START.has(words[0])) return null;
  if (/\bsobre\b/.test(normalized)) return null;
  // Interrogativo dentro do conteúdo é pergunta embutida ("diz aí o que
  // cai em 1 minuto"), não fala ditada; ditado assim vai entre aspas.
  if (
    /\b(?:o\s+que|qual|quais|como|quando|onde|porque|por\s+que)\b/.test(
      normalized,
    )
  )
    return null;
  // Captura que engoliu a expressão de tempo não é conteúdo.
  if (RELATIVE_TIME_RE.test(normalized)) return null;
  return text;
}

/**
 * Texto literal ditado pelo aluno ("me manda um \"Yousef\" em 1 minuto").
 * Determinístico: verbo de fala + conteúdo entre aspas (com ou sem artigo
 * no meio), fallback do trecho entre aspas em follow-up com cue temporal,
 * ou conteúdo curto sem aspas depois de diz/fala/escreve/manda. Pergunta
 * comum sem follow-up ("o que significa \"aloha\"?") devolve null e segue
 * o caminho normal.
 */
function extractLiteralPayloadInternal(
  message: string,
): { text: string; quoted: boolean } | null {
  const original = normalizeClitics(String(message ?? ""));
  if (!original.trim()) return null;
  const normalized = normalize(original);
  // Pergunta de significado não é ordem de conteúdo, mesmo com verbo de
  // fala e hora: "me responde em 1 minuto o que significa \"aloha\"?".
  const firstQuoteAt = original.search(/['"‘“«]/);
  const beforeQuote =
    firstQuoteAt >= 0 ? normalize(original.slice(0, firstQuoteAt)) : "";
  const meaningQuestion =
    /\b(significa|quer\s+dizer|como\s+se\s+(?:fala|diz|escreve)|traducao\s+de)\b/.test(
      beforeQuote,
    );

  if (!meaningQuestion) {
    const quoted = original.match(QUOTED_AFTER_SPEECH);
    if (quoted) {
      const literal = cleanPayload(
        quoted[1] ?? quoted[2] ?? quoted[3] ?? quoted[4] ?? quoted[5],
        LITERAL_MAX_CHARS,
      );
      if (literal) return { text: literal, quoted: true };
    }
    // Fallback posicional: com cue temporal e ordem de conteúdo, o trecho
    // entre aspas é o literal esteja onde estiver ("\"headset\" daqui a 20
    // segundos", "daqui a 20 segundos me manda \"headset\""). Assunto entre
    // aspas não é literal: "sobre 'crase'", lembrete e tópico ficam fora.
    const topicQuote =
      /\b(sobre|questoes?\s+de|topico|assunto|disciplina|revisar|estudar)\b[^.!?]*$/.test(
        beforeQuote,
      ) || /\bme\s+lembr(?:a|e)\b/.test(normalized);
    if (
      !topicQuote &&
      hasTemporalCue(normalized) &&
      (SPEECH_VERB_RE.test(normalized) ||
        FOLLOW_UP_CUE.test(normalized) ||
        // Aspas + prazo em mensagem curta é ordem mesmo sem verbo:
        // "'headset' em 20 segundos, por favor".
        normalized.split(/\s+/).filter(Boolean).length <= 12)
    ) {
      const trecho = original.match(QUOTED_TRECHO);
      if (trecho) {
        const literal = cleanPayload(
          trecho[1] ?? trecho[2] ?? trecho[3] ?? trecho[4] ?? trecho[5],
          LITERAL_MAX_CHARS,
        );
        if (literal) return { text: literal, quoted: true };
      }
    }
  }

  const explicit = original.match(UNQUOTED_AFTER_SO);
  if (explicit) {
    const literal = cleanUnquotedPayload(explicit[1], 12);
    if (literal) return { text: literal, quoted: false };
  }
  const speech = original.match(UNQUOTED_SPEECH);
  if (speech) {
    const literal = cleanUnquotedPayload(speech[1], 8);
    if (literal) return { text: literal, quoted: false };
  }
  const send = original.match(UNQUOTED_SEND);
  if (send) {
    const literal = cleanUnquotedPayload(send[1], 3);
    if (literal) return { text: literal, quoted: false };
  }
  return null;
}

export function extractLiteralPayload(message: string): string | null {
  return extractLiteralPayloadInternal(message)?.text ?? null;
}

// "me lembra de revisar Crase daqui a 1h" / "me lembra daqui a 1h de revisar
// Crase": o assunto é do aluno, então o disparo é "Lembrete: revisar Crase",
// nunca template de estatística.
const REMINDER_SUBJECT_FIRST =
  /\bme\s+lembr(?:a|e)\s+(?:de\s+)?(.+?)(?=\s+(?:daqui|em|dentro\s+de|depois\s+de|ap[oó]s|hoje|amanh[aã]|[aà]s)(?![\wÀ-ÿ])|\s+\d+\s*(?:segundos?|segundinhos?|segs?|minutos?|minutinhos?|mins?|horas?|horinhas?|hrs?|s|min|h)\s+depois\b|[.!?\n]|$)/i;
const REMINDER_TIME_FIRST = new RegExp(
  "\\bme\\s+lembr(?:a|e)\\s+(?:daqui(?:\\s+(?:a|ha|há))?|em(?:\\s+at[eé])?|dentro\\s+de|depois\\s+de|ap[oó]s)" +
    `\\s+(?:\\d+(?:[.,]\\d+)?|(?:vinte|trinta|quarenta|cinquenta|sessenta)\\s+e\\s+(?:um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove)|${AMOUNT_WORDS_ACCENT})\\s*(?:segundos?|segundinhos?|segs?|minutos?|minutinhos?|mins?|horas?|horinhas?|hrs?|dias?|semanas?|s|m|h|d)(?![a-zà-ÿ])` +
    "(?:\\s+e\\s+(?:meio|meia)\\b|\\s*(?:e\\s+)?\\d+\\s*(?:segundos?|segs?|minutos?|mins?|s|min|h)(?![a-zà-ÿ]))?" +
    "\\s+(?:de\\s+)?(.+?)(?=[.!?\\n]|$)",
  "i",
);

export function extractReminderSubject(message: string): string | null {
  const original = normalizeClitics(String(message ?? ""));
  const absolutePrefix =
    /\bme\s+lembr[ae]\s+(?:(?:n[oa]\s+)?(?:segund[aa]|ter[cç]a|quarta|quinta|sexta)(?:[-\s]feira)?|(?:n[oa]\s+)?(?:s[áa]bado|domingo)|(?:dia\s+)?\d{1,2}(?:\/\d{1,2}(?:\/\d{4})?)?|hoje|amanh[ãa])?\s*(?:[àa]s\s+)?\d{1,2}(?:h\d{0,2}|:\d{2})?\s+de\s+(.+?)(?=[.!?\n]|$)/i;
  const match =
    original.match(absolutePrefix) ??
    original.match(REMINDER_TIME_FIRST) ??
    original.match(REMINDER_SUBJECT_FIRST);
  if (!match) return null;
  const withoutCalendar = match[1].replace(
    /\s+(?:(?:n[oa]\s+)?(?:segunda|ter[cç]a|quarta|quinta|sexta)(?:[-\s]feira)?|(?:n[oa]\s+)?(?:s[áa]bado|domingo)|dia\s+\d{1,2}(?:\/\d{1,2}(?:\/\d{4})?)?|\d{1,2}\/\d{1,2}(?:\/\d{4})?)\s*$/i,
    "",
  );
  const subject = cleanPayload(withoutCalendar, REMINDER_MAX_CHARS);
  if (!subject) return null;
  // "me lembra daqui a 10 minutos" sem assunto não é lembrete: o resto é só
  // a expressão de tempo, que o extrator não pode devolver como assunto.
  if (
    /^(?:daqui|em|dentro|depois|ap[oó]s|hoje|amanh[aã]|[aà]s|\d)/i.test(
      subject,
    ) ||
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

const SEND_VERB_NC =
  "(?:manda|mande|mandar|envia|envie|enviar|fala|fale|falar|diz|diga|dizer|" +
  "escreve|escreva|escrever|responde|responda|responder|digita|digite|digitar)";
const ANAPHORIC_FILLER =
  "(?:me\\s+|pra\\s+mim\\s+|para\\s+mim\\s+|exatamente\\s+|so\\s+|apenas\\s+)*";
const ANAPHORIC_BOUNDARY =
  `(?=\\s*(?:${AGAIN_MARKER}|por\\s+favor|daqui\\b|dentro\\s+de\\b|depois\\b|mais\\s+tarde\\b|` +
  `(?:em|apos|dentro\\s+de)\\s+(?:\\d+|${AMOUNT_WORDS})\\s*${RELATIVE_UNIT_NC}(?![a-z])|hoje\\b|amanha\\b|as\\s+\\d+|` +
  `\\d{1,2}h\\d{0,2}\\b|\\d{1,2}:\\d{2}\\b|pra\\s+mim\\b|para\\s+mim\\b|[.!?]|$))`;
const ANAPHORIC_PATTERNS = [
  // "repete isso", "repete a última", "pode repetir de novo em 2 minutos"
  new RegExp(
    `\\b(?:repete|repita|repetir|reenvia|reenvie|reenviar)\\b\\s*` +
      `(?:me\\s+|pra\\s+mim\\s+|para\\s+mim\\s+)?` +
      `(?:${ANAPHORIC_OBJECT}|${AGAIN_MARKER})?${ANAPHORIC_BOUNDARY}`,
  ),
  // "me mande essa frase novamente", "manda isso de novo em 1 minuto"
  new RegExp(
    `\\b${SEND_VERB_NC}\\s+${ANAPHORIC_FILLER}${ANAPHORIC_OBJECT}\\s+${AGAIN_MARKER}\\b`,
  ),
  // "manda de novo", "fala novamente essa frase daqui a 20 segundos"
  new RegExp(
    `\\b${SEND_VERB_NC}\\s+${ANAPHORIC_FILLER}${AGAIN_MARKER}\\b` +
      `(?:\\s+${ANAPHORIC_OBJECT})?`,
  ),
  // "me manda a mesma frase em 2 minutos", "manda o que você falou daqui a…"
  new RegExp(
    `\\b${SEND_VERB_NC}\\s+${ANAPHORIC_FILLER}${ANAPHORIC_OBJECT}${ANAPHORIC_BOUNDARY}`,
  ),
  // "quero a mesma frase de novo", "quero ouvir isso em 1 minuto"
  new RegExp(
    `\\bquero\\s+(?:(?:ouvir|receber|ver)\\s+)?` +
      `(?:${ANAPHORIC_OBJECT}(?:\\s+${AGAIN_MARKER})?|${AGAIN_MARKER})` +
      ANAPHORIC_BOUNDARY,
  ),
  // "de novo em 2 minutos", "outra vez, por favor"
  new RegExp(
    `^\\s*${AGAIN_MARKER}(?:\\s+${ANAPHORIC_OBJECT})?${ANAPHORIC_BOUNDARY}`,
  ),
  // "essa frase de novo em 20 segundos, me manda", "isso em 1 minuto"
  new RegExp(
    `^\\s*${ANAPHORIC_OBJECT}(?:\\s+${AGAIN_MARKER})?${ANAPHORIC_BOUNDARY}`,
  ),
];

/**
 * A ordem é repetir a fala anterior do Mentor? Lembrete ("me lembra de…")
 * e pergunta de significado nunca são anáfora, e conteúdo de verdade entre
 * o verbo e o "de novo" ("manda as questões de novo") também não.
 */
export function isAnaphoricRepeatRequest(message: string): boolean {
  const msg = normalize(normalizeClitics(message));
  if (!msg.trim()) return false;
  if (/\bme\s+lembr(?:a|e)\b/.test(msg)) return false;
  if (
    /\b(significa|quer\s+dizer|como\s+se\s+(?:fala|diz|escreve)|traducao\s+de)\b/.test(
      msg,
    )
  )
    return false;
  return ANAPHORIC_PATTERNS.some((pattern) => pattern.test(msg));
}

export type MentorFollowUpAntecedent =
  | { text: string }
  | { ambiguous: true }
  | null;

/**
 * Antecedente da anáfora, regra única nos dois lados: a última mensagem
 * visível do Mentor na conversa (literal entregue é mensagem, então entra
 * aqui). Ack de agendamento não é fala: pula, salvo quando confirma um
 * literal ("eu te mando exatamente: X"), que é o último literal combinado.
 * Mensagem longa demais para ser "essa frase" é ambígua: pergunta em vez
 * de truncar ou repetir a anterior errada.
 */
export function resolveMentorFollowUpAntecedent(
  previousMessages: MentorFollowUpPreviousMessage[] | undefined,
): MentorFollowUpAntecedent {
  const messages = previousMessages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role && message.role !== "assistant") continue;
    const content = String(message?.content ?? "").trim();
    if (!content) continue;
    if (message?.kind === MENTOR_FOLLOWUP_ACK_KIND) {
      const ackLiteral = content.match(/eu te mando exatamente:\s*(.+)$/s)?.[1];
      const text = ackLiteral
        ? cleanPayload(ackLiteral.replace(/\.$/, ""), LITERAL_MAX_CHARS)
        : null;
      if (text) return { text };
      continue;
    }
    const normalized = normalize(content);
    // Avisos do sistema e o lixo anafórico de versões antigas não são fala
    // repetível; e não se pula para uma fala mais antiga fingindo que era ela.
    if (
      normalized.startsWith("cadastre sua chave de ia") ||
      normalized.startsWith("nao entendi a hora") ||
      normalized.startsWith("qual frase voce quer") ||
      ANAPHORIC_ONLY_RE.test(normalized)
    ) {
      return null;
    }
    const text = cleanPayload(content, LITERAL_MAX_CHARS);
    if (!text || text.length > 280) return { ambiguous: true };
    return { text };
  }
  return null;
}

/**
 * Item pendente de follow-up já agendado (linha da agenda), para
 * cancelamento/correção mirarem o alvo certo em vez de todos.
 */
export interface MentorFollowUpPendingItem {
  id: number;
  at: string | number;
  kind?: string;
  literalText?: string | null;
  reminderText?: string | null;
  question?: string | null;
  body?: string | null;
  createdAt?: string | number | null;
}

export interface MentorFollowUpScheduleItem {
  at: number;
  literalText?: string;
  reminderText?: string;
}

interface FollowUpContext {
  now: number;
  timeZone?: string;
  topicNames?: string[];
  disciplineNames?: string[];
  previousMessages?: MentorFollowUpPreviousMessage[];
  /** undefined = chamador antigo sem lista; [] = nenhum pendente. */
  pendingItems?: MentorFollowUpPendingItem[];
}

type ClauseOutcome =
  | {
      type: "schedule";
      item: MentorFollowUpScheduleItem;
      correctionOf?: number;
    }
  | { type: "cancel"; ids: number[] | undefined; labels: string[] }
  | { type: "negated"; content?: string }
  | { type: "repeat_now"; text: string }
  | { type: "invalid"; reason: MentorFollowUpReason; reply?: string }
  | { type: "question"; text: string }
  | { type: "ignore" };

const REQUEST_VERBS =
  "manda|mande|mandar|envia|envie|enviar|fala|fale|falar|diz|diga|dizer|" +
  "escreve|escreva|escrever|lembra|lembre|lembrar|avisa|avise|avisar|" +
  "responde|responda|responder|repete|repita|repetir|chama|chame|chamar|" +
  "pergunta|pergunte|perguntar|reenvia|reenvie|reenviar|digita|digite|digitar";
const CANCEL_VERB_RE =
  /\b(cancela|cancelar|desmarca|desmarcar|anula|anular|esquece|esquecer|apaga|apagar|remove|remover|tira|tirar)\b/;
// "não esquece de me mandar" é pedido positivo: a negação é do esquecer.
const POSITIVE_NEGATED_IDIOM =
  /\bnao\s+(esquece|esqueca|deixa\s+de|vai\s+esquecer|pode\s+esquecer|deixe\s+de)\b/;
// Escopo da negação: não/nunca/nem antes do verbo de pedido, "não precisa",
// "não quero que você me mande", "quero que você não me mande", "sem mandar".
const NEGATED_REQUEST_RE = new RegExp(
  "\\b(?:nao|nunca|jamais|nem)\\s+" +
    "(?:precisa|preciso|queria|quero|e\\s+pra|eh\\s+pra|vai|pode)?\\s*" +
    "(?:que\\s+(?:voce\\s+)?)?" +
    `(?:me\\s+)?(?:${REQUEST_VERBS})\\b` +
    `|\\b(?:quero|prefiro|preciso)\\s+que\\s+(?:voce\\s+)?nao\\s+(?:me\\s+)?(?:${REQUEST_VERBS})\\b` +
    `|^\\s*sem\\s+(?:me\\s+)?(?:${REQUEST_VERBS})\\b` +
    `|\\bpara\\s+de\\s+(?:me\\s+)?(?:${REQUEST_VERBS})\\b`,
);
const DISMISS_RE =
  /\b(deixa\s+(?:isso\s+)?pra\s+la|deixa\s+quieto|deixa\s+isso|esquece\s+isso|deixa\s+pra\s+depois)\b/;
const CORRECTION_VERB_RE =
  /\b(muda|mude|mudar|troca|troque|trocar|altera|altere|alterar|remarca|remarque|remarcar|adia|adiar|adianta|adiantar|antecipa|antecipar|passa|passar|joga|jogar|empurra|empurrar|transfere|transferir|corrige|corrigir)\b/;

const CLAUSE_STOP = new Set(
  (
    "manda mande mandar envia envie enviar fala fale falar diz diga dizer escreve escreva escrever lembra lembre lembrar avisa avise avisar responde responda responder repete repita repetir chama chame chamar pergunta pergunte perguntar reenvia reenvie digita digite " +
    "cancela cancelar desmarca desmarcar anula anular esquece esquecer apaga apagar remove remover tira tirar muda mude mudar troca troque trocar altera altere alterar remarca remarque remarcar adia adiar adianta adiantar antecipa antecipar passa passar joga jogar empurra empurrar transfere transferir corrige corrigir " +
    "nao nunca jamais nem precisa preciso quero queria prefiro pode voce vai mais menos era foi seria verdade favor obrigado obrigada valeu beleza certo entao ai aqui la isso isto aquilo esse essa este esta aquele aquela mesmo mesma anterior outro outra outros outras " +
    "lembrete lembretes mensagem mensagens msg pedido pedidos pedi pediu pedir agenda agendamento agendamentos resposta respostas aviso avisos coisa coisas tudo todos todas nada algum alguma qualquer deles delas um uma o a os as de do da dos das em no na nos nas para pra por com sem que e ou ao aos me te se mim eu ele ela meu minha seu sua " +
    "daqui depois antes hoje amanha ontem manha tarde noite madrugada cedo logo agora ja ainda so apenas tambem quando onde como porque qual quais " +
    "segundo segundos segundinho segundinhos seg min minuto minutos minutinho minutinhos hora horas horinha horinhas dia dias semana semanas mes meses ano anos meio meia"
  ).split(/\s+/),
);

/** Palavras de conteúdo da oração: o que pode apontar para um pendente. */
function contentWords(text: string): string[] {
  return normalize(maskQuoted(text))
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(
      (word) =>
        word.length >= 2 &&
        !CLAUSE_STOP.has(word) &&
        !SUBJECT_STOP.has(word) &&
        !/\d/.test(word) &&
        NUMBER_WORDS[word] == null,
    );
}

/** Trechos entre aspas fora da análise: literal negado não é negação. */
function maskQuoted(text: string): string {
  return String(text ?? "").replace(
    /'[^'\n]*'|"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”|«[^»\n]*»/g,
    " ",
  );
}

function pendingLabel(item: MentorFollowUpPendingItem): string {
  const literal = cleanPayload(item.literalText ?? undefined, 80);
  if (literal) return literal;
  const reminder = cleanPayload(item.reminderText ?? undefined, 80);
  if (reminder) return `lembrete de ${reminder.replace(/^revisar\s+/i, "")}`;
  const body = cleanPayload(item.body ?? undefined, 80);
  if (body) return body.replace(/^Lembrete:\s*/i, "lembrete de ");
  return "resposta agendada";
}

function pendingWords(item: MentorFollowUpPendingItem): string[] {
  // Conteúdo próprio manda: a pergunta original de um composto cita os
  // outros itens e contaminaria o alvo ("muda o farol" casando o sino).
  if (item.literalText) return contentWords(item.literalText);
  if (item.reminderText) return contentWords(item.reminderText);
  return contentWords([item.body, item.question].filter(Boolean).join(" "));
}

function pendingAtMs(item: MentorFollowUpPendingItem): number {
  return typeof item.at === "number" ? item.at : Date.parse(String(item.at));
}

function mostRecentPending(
  items: MentorFollowUpPendingItem[],
): MentorFollowUpPendingItem {
  return [...items].sort((a, b) => {
    const createdA =
      typeof a.createdAt === "number"
        ? a.createdAt
        : Date.parse(String(a.createdAt ?? "")) || 0;
    const createdB =
      typeof b.createdAt === "number"
        ? b.createdAt
        : Date.parse(String(b.createdAt ?? "")) || 0;
    return createdB - createdA || b.id - a.id;
  })[0];
}

type TargetResolution =
  | { ids: number[] }
  | { ambiguous: true }
  | { notFound: true }
  | { none: true }
  | { legacy: true };

/**
 * Alvo de cancelamento/correção a partir da oração: conteúdo citado manda
 * ("o farol", "o lembrete de crase", "o farol e o sino"); "tudo/nada" é
 * todos; demonstrativo ou pedido genérico ("aquilo", "o que te pedi") é o
 * pendente mais recente; substantivo genérico com vários candidatos
 * ("o lembrete" com dois lembretes) e indefinido ("um deles") são
 * ambíguos e perguntam; conteúdo citado que não existe não cancela outro.
 */
function resolvePendingTarget(
  clauseNorm: string,
  ctx: FollowUpContext,
): TargetResolution {
  const items = ctx.pendingItems;
  if (items === undefined) return { legacy: true };
  if (items.length === 0) return { none: true };
  if (
    /\b(tudo|todos|todas)\b/.test(clauseNorm) ||
    /\bnao\s+(?:me\s+)?(?:manda|mande|envia|fala|diz|lembra|avisa|responde)\s+mais\s+nada\b/.test(
      clauseNorm,
    ) ||
    /\bpara\s+de\s+(?:me\s+)?(?:mandar|enviar|lembrar|avisar)\s+(?:tudo|nada)\b/.test(
      clauseNorm,
    )
  )
    return { ids: items.map((item) => item.id) };
  if (
    /\b(um\s+deles|uma\s+delas|algum|alguma|qualquer\s+um)\b/.test(clauseNorm)
  )
    return { ambiguous: true };

  const reference = clauseNorm.replace(/\bdeix(?:a|e|ar)\s+(?:(?:para|pra)\s+)?la\b/g, " ");
  const demonstrativeOnly = /\b(?:ess[ea]|est[ea]|aquel[ea])\s+(?:lembrete|mensagem|resposta|aviso)\s*[.!?]*$/.test(reference);
  const words = contentWords(reference);
  if (demonstrativeOnly && words.length === 0 && items.length === 1)
    return { ids: [items[0].id] };
  if (words.length > 0) {
    const matched = new Set<number>();
    let unmatched = false;
    for (const word of words) {
      const hits = items.filter((item) =>
        pendingWords(item).some(
          (pendingWord) =>
            pendingWord === word ||
            (word.length >= 3 && pendingWord.startsWith(word)) ||
            (pendingWord.length >= 3 && word.startsWith(pendingWord)),
        ),
      );
      if (hits.length === 0) unmatched = true;
      else if (hits.length > 1 && words.length === 1)
        return { ambiguous: true };
      else for (const hit of hits) matched.add(hit.id);
    }
    if (unmatched) return { notFound: true };
    if (matched.size > 0) return { ids: [...matched] };
  }

  // Referência por dia/hora: "o de amanhã", "o das 8h".
  const dayRef = clauseNorm.match(
    /\b(?:o|a|os|as)\s+(?:de|da|do)\s+(depois\s+de\s+amanha|amanha|hoje)\b/,
  );
  const hourRef = clauseNorm.match(
    /\b(?:o|a|os|as)\s+(?:das|dos)\s+(\d{1,2})(?:h(\d{2})?)?\b/,
  );
  if (dayRef || hourRef) {
    const tz = mentorTimeZone(ctx.timeZone);
    const today = localDateParts(ctx.now, tz);
    const wantedDay = dayRef
      ? dayRef[1].startsWith("depois")
        ? 2
        : dayRef[1] === "amanha"
          ? 1
          : 0
      : null;
    const hits = items.filter((item) => {
      const at = pendingAtMs(item);
      if (!Number.isFinite(at)) return false;
      const parts = localDateParts(at, tz);
      const dayDiff = Math.round(
        (Date.UTC(parts.year, parts.month - 1, parts.day) -
          Date.UTC(today.year, today.month - 1, today.day)) /
          86_400_000,
      );
      if (wantedDay != null && dayDiff !== wantedDay) return false;
      if (hourRef) {
        const hour = Number(
          new Intl.DateTimeFormat("en-US", {
            timeZone: tz,
            hour: "2-digit",
            hourCycle: "h23",
          }).format(new Date(at)),
        );
        if (hour % 24 !== Number(hourRef[1])) return false;
      }
      return true;
    });
    if (hits.length === 1) return { ids: [hits[0].id] };
    if (hits.length > 1) return { ambiguous: true };
    return { notFound: true };
  }

  // Substantivo genérico de tipo: "o lembrete" / "os lembretes".
  const kindMatch = clauseNorm.match(
    /\b(lembretes|mensagens|respostas|avisos|lembrete|mensagem|resposta|aviso)\b/,
  );
  if (kindMatch) {
    const wantsReminder = kindMatch[1].startsWith("lembrete");
    const plural = kindMatch[1].endsWith("s");
    const ofKind = items.filter((item) =>
      wantsReminder
        ? Boolean(item.reminderText) ||
          /^lembrete:/i.test(String(item.body ?? ""))
        : !item.reminderText,
    );
    if (ofKind.length === 0) {
      const demonstrative = /\b(?:ess[ea]|est[ea]|aquel[ea])\s+(?:lembrete|mensagem|resposta|aviso)\b/.test(clauseNorm);
      if (demonstrative && items.length === 1) return { ids: [items[0].id] };
      return demonstrative && items.length > 1 ? { ambiguous: true } : { notFound: true };
    }
    if (plural) return { ids: ofKind.map((item) => item.id) };
    if (ofKind.length === 1) return { ids: [ofKind[0].id] };
    return { ambiguous: true };
  }

  return { ids: [mostRecentPending(items).id] };
}

function pendingListReply(
  ctx: FollowUpContext,
  verb: "cancelar" | "mudar",
): string {
  const items = ctx.pendingItems ?? [];
  const list = items
    .map(
      (item) =>
        `${pendingLabel(item)} (${mentorFollowUpLabel(pendingAtMs(item), ctx.now, ctx.timeZone)})`,
    )
    .join(", ");
  return `Tenho mais de um agendamento pendente: ${list}. Qual deles você quer ${verb}? Não mexi em nenhum.`;
}

function targetFailureOutcome(
  resolution: TargetResolution,
  ctx: FollowUpContext,
  verb: "cancelar" | "mudar",
): ClauseOutcome | null {
  if ("ambiguous" in resolution)
    return {
      type: "invalid",
      reason: "alvo_ambiguo",
      reply: pendingListReply(ctx, verb),
    };
  if ("notFound" in resolution) {
    const items = ctx.pendingItems ?? [];
    const list = items.map((item) => pendingLabel(item)).join(", ");
    return {
      type: "invalid",
      reason: "alvo_nao_encontrado",
      reply: list
        ? `Não achei esse agendamento entre os pendentes (${list}), então não mexi em nenhum. Qual deles é?`
        : "Não achei esse agendamento, então não mexi em nada.",
    };
  }
  if ("none" in resolution)
    return {
      type: "invalid",
      reason: "sem_pendente",
      reply:
        verb === "cancelar"
          ? "Não tenho nada agendado para cancelar agora."
          : "Não tenho nada agendado para mudar agora. Me pede com a hora que eu agendo.",
    };
  return null;
}

/** Hora da oração: relativa, absoluta, só o dia (correção preserva o relógio). */
function clauseTime(
  clauseNorm: string,
  ctx: FollowUpContext,
):
  | { at: number }
  | { invalid: MentorFollowUpReason }
  | { dayOnlyOffset: number }
  | null {
  const relative = parseRelative(clauseNorm, ctx.now);
  if (relative) {
    if ("invalid" in relative) return { invalid: relative.invalid };
    return { at: relative.at };
  }
  const bare = clauseNorm.match(
    new RegExp(
      `\\b(?:pra|para)\\s+(${AMOUNT_NC})\\s*(${RELATIVE_UNIT_NC})(?![a-z])`,
    ),
  );
  if (bare) {
    const amount = understandNumber(bare[1]);
    if (amount != null)
      return { at: ctx.now + Math.round(amount * relativeUnitMs(bare[2])) };
  }
  const absolute = parseAbsolute(
    clauseNorm,
    ctx.now,
    mentorTimeZone(ctx.timeZone),
  );
  if (absolute) {
    if ("invalid" in absolute) return { invalid: absolute.invalid };
    if ("needsHour" in absolute) {
      const day = clauseNorm.match(/\b(depois\s+de\s+amanha|amanha|hoje)\b/);
      const period = /\b(manha|tarde|noite|madrugada)\b/.test(clauseNorm);
      if (day && !period)
        return {
          dayOnlyOffset: day[1].startsWith("depois")
            ? 2
            : day[1] === "amanha"
              ? 1
              : 0,
        };
      return { invalid: "sem_hora" };
    }
    return { at: absolute.at };
  }
  return null;
}

function preserveClockTime(
  item: MentorFollowUpPendingItem,
  dayOffset: number,
  ctx: FollowUpContext,
): number {
  const tz = mentorTimeZone(ctx.timeZone);
  const at = pendingAtMs(item);
  const today = localDateParts(ctx.now, tz);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(at)))
    map[part.type] = part.value;
  const base = new Date(
    Date.UTC(today.year, today.month - 1, today.day + dayOffset),
  );
  return localDateTimeToEpoch(
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    Number(map.hour) % 24,
    Number(map.minute),
    tz,
  );
}

/**
 * Uma oração de agendamento isolada: a regra determinística de sempre
 * (cue, literal ditado, lembrete, anáfora, tópico do plano).
 */
function parseScheduleClause(
  message: string,
  ctx: FollowUpContext,
): MentorFollowUpParse {
  const original = normalizeClitics(message);
  const msg = normalize(maskQuoted(original));
  if (!msg.trim()) return { kind: "none" };
  const literal = extractLiteralPayloadInternal(original);
  const anaphoric = isAnaphoricRepeatRequest(original);
  const anaphoraApplies = anaphoric && !literal?.quoted;
  if (
    /^(?:minh[ao]|meu|o|a|ele|ela|eles|elas|voce)\s+(?:[a-z]+\s+){0,4}me\s+(?:lembra|avisa|manda|chama|diz|fala|responde)\b/.test(
      msg,
    )
  ) {
    return { kind: "none" };
  }
  const relative = parseRelative(msg, ctx.now);
  if (relative && (CALENDAR_DATE.test(msg) || CALENDAR_WEEKDAY.test(msg))) {
    return { kind: "invalid", reason: "alvo_ambiguo" };
  }
  const absoluteLook = !relative
    ? parseAbsolute(msg, ctx.now, mentorTimeZone(ctx.timeZone))
    : null;
  const hasCue =
    FOLLOW_UP_CUE.test(msg) ||
    anaphoraApplies ||
    (literal !== null &&
      (relative !== null || absoluteLook !== null) &&
      (literal.quoted || SPEECH_VERB_RE.test(msg)));
  if (!hasCue) return { kind: "none" };
  // "me chama de volta quando terminar" sem hora não é compromisso: a cue
  // fraca "me chama" só agenda com hora reconhecível.
  if (
    !relative &&
    !absoluteLook &&
    !anaphoraApplies &&
    /\bme\s+cham(?:a|e|ar)\s+de\b/.test(msg)
  )
    return { kind: "none" };
  if (relative && "invalid" in relative)
    return { kind: "invalid", reason: relative.invalid };
  if (absoluteLook && "invalid" in absoluteLook)
    return { kind: "invalid", reason: absoluteLook.invalid };
  if (absoluteLook && "needsHour" in absoluteLook)
    return { kind: "invalid", reason: "sem_hora" };
  const found = relative ?? absoluteLook;

  if (anaphoraApplies) {
    const antecedent = resolveMentorFollowUpAntecedent(ctx.previousMessages);
    if (!antecedent) return { kind: "invalid", reason: "sem_antecedente" };
    if ("ambiguous" in antecedent)
      return { kind: "invalid", reason: "antecedente_ambiguo" };
    if (!found || !("at" in found)) {
      if (
        /\b(depois|mais\s+tarde|daqui\s+a\s+pouco|logo\s+mais|hoje|amanha)\b/.test(
          msg,
        )
      )
        return { kind: "invalid", reason: "sem_hora" };
      return { kind: "repeat_now", literalText: antecedent.text };
    }
    if (found.at <= ctx.now)
      return { kind: "invalid", reason: "alvo_no_passado" };
    if (found.at > ctx.now + MENTOR_FOLLOWUP_MAX_MS)
      return { kind: "invalid", reason: "alvo_longe" };
    return { kind: "schedule", at: found.at, literalText: antecedent.text };
  }

  const literalText = literal?.text;
  if (!found || !("at" in found))
    return { kind: "invalid", reason: "sem_hora" };
  const reminderText = literalText
    ? undefined
    : (extractReminderSubject(original) ?? undefined);
  if (
    !literalText &&
    !topicReferenceExists(
      msg,
      ctx.topicNames ?? [],
      ctx.disciplineNames ?? [],
    ) &&
    ((ctx.topicNames?.length ?? 0) > 0 ||
      (ctx.disciplineNames?.length ?? 0) > 0)
  )
    return { kind: "invalid", reason: "topico_inexistente" };
  if (found.at <= ctx.now)
    return { kind: "invalid", reason: "alvo_no_passado" };
  if (found.at > ctx.now + MENTOR_FOLLOWUP_MAX_MS)
    return { kind: "invalid", reason: "alvo_longe" };
  return {
    kind: "schedule",
    at: found.at,
    ...(literalText ? { literalText } : {}),
    ...(reminderText ? { reminderText } : {}),
  };
}

/**
 * Divide a mensagem em orações sem cortar dentro de aspas nem conteúdo
 * ditado: fronteira é pontuação, ou "e"/vírgula antes de novo verbo de
 * pedido/pergunta/negação, ou conteúdo+hora herdando o verbo anterior
 * (só quando a oração anterior já tem hora, senão "farol e sino em 1
 * minuto" é um literal só).
 */
function splitClauses(message: string): string[] {
  const quoted: string[] = [];
  const masked = String(message ?? "").replace(
    /'[^'\n]*'|"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”|«[^»\n]*»/g,
    (trecho) => {
      quoted.push(trecho);
      return `\u0001${quoted.length - 1}\u0001`;
    },
  );
  const marker = String.fromCharCode(1);
  const restore = (text: string) =>
    text.replace(
      new RegExp(`${marker}(\\d+)${marker}`, "g"),
      (_, index) => quoted[Number(index)],
    );
  const clauseStart =
    "(?:n[aã]o|nunca|me\\s+\\w+|manda|mande|envia|envie|diz|diga|fala|fale|escreve|escreva|lembra|lembre|avisa|avise|responde|responda|repete|repita|chama|chame|cancela|esquece|desmarca|explica|resume|mostra|conta|ajuda|pergunta|era|muda|troca|remarca|adia|adianta|na\\s+verdade|corrige|deixa)";
  const boundary = new RegExp(
    `(?<!\\d)[.!?;\\n]+(?!\\d)` +
      `|,\\s+(?=(?:e\\s+)?${clauseStart}\\b)` +
      `|\\s+e\\s+(?=${clauseStart}\\b)` +
      `|\\s+e\\s+(?=(?:em|daqui|dentro\\s+de|depois\\s+de|ap[oó]s|[aà]s)\\s+(?:\\d+|${AMOUNT_WORDS_ACCENT})\\b)` +
      `|(?<inherit>,\\s+|\\s+e\\s+)(?=[\\w\\u0001]+(?:\\s+[\\w\\u0001]+){0,2}\\s+(?:em|daqui|depois\\s+de)\\s+(?:\\d+|${AMOUNT_WORDS_ACCENT})\\b)` +
      `|(?<inheritEnd>\\s+e\\s+)(?!(?:meia|meio)\\b|\\d|(?:${AMOUNT_WORDS})\\b)(?=[\\w\\u0001]+(?:\\s+[\\w\\u0001]+){0,2}\\s*$)`,
    "gi",
  );
  const clauses: string[] = [];
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(masked)) !== null) {
    const inherit = Boolean(match.groups?.inherit || match.groups?.inheritEnd);
    const current = masked.slice(start, match.index);
    if (
      /^(?:nao|opa|pera(?:\s+ai)?|espera|na\s+verdade)$/.test(
        normalize(restore(current)).trim(),
      )
    )
      continue;
    if (inherit && !hasTemporalCue(normalize(restore(current)))) continue;
    if (match[0].startsWith(",")) {
      const currentNorm = normalize(restore(current));
      const following = normalize(
        restore(
          masked.slice(
            match.index + match[0].length,
            match.index + match[0].length + 40,
          ),
        ),
      );
      if (
        (RELATIVE_TIME_RE.exec(currentNorm)?.index === 0 ||
          /^(?:hoje|amanha|as)\b/.test(currentNorm) ||
          isAnaphoricRepeatRequest(currentNorm)) &&
        hasTemporalCue(currentNorm) &&
        !SPEECH_VERB_RE.test(currentNorm) &&
        !CANCEL_VERB_RE.test(currentNorm) &&
        new RegExp(`^(?:me\\s+)?(?:${REQUEST_VERBS})\\b`).test(following)
      )
        continue;
    }
    if (current.trim()) clauses.push(restore(current).trim());
    start = match.index + match[0].length;
  }
  const tail = masked.slice(start);
  if (tail.trim()) clauses.push(restore(tail).trim());
  return clauses.length > 0 ? clauses : [String(message ?? "").trim()];
}

const FILLER_ONLY =
  /^(?:por\s+favor|obrigad[oa]|valeu|beleza|certo|ok|ta|entao|ai|e|mas|mentor|oi|ola)[\s,.!]*$/i;

function classifyClause(
  clause: string,
  ctx: FollowUpContext,
  previous: ClauseOutcome[],
): ClauseOutcome {
  const original = normalizeClitics(clause).trim();
  const norm = normalize(maskQuoted(original));
  if (!norm.trim() || FILLER_ONLY.test(normalize(original)))
    return { type: "ignore" };

  // Tratamento é registrado pelo chamador a partir da mensagem inteira;
  // aqui a oração só não pode sequestrar o resto do pedido.
  const address = parseMentorAddressRequest(original);
  if (address?.standalone) return { type: "ignore" };

  const pending = ctx.pendingItems;
  const hasPending = (pending?.length ?? 0) > 0;

  if (
    /^(?:nao|nunca)\s+(?:cancela|cancelar|desmarca|desmarcar|esquece|esquecer|apaga|apagar|remove|remover|tira|tirar|muda|mudar|troca|trocar|remarca|remarcar|adia|adiar|adianta|adiantar)\b/.test(
      norm,
    ) &&
    !POSITIVE_NEGATED_IDIOM.test(norm)
  )
    return { type: "negated" };

  // Correção explícita mirando o pendente: "muda o farol pra amanhã",
  // "não, era em 5 minutos", "na verdade manda em 2 minutos" (com pendente).
  const correctionMarker =
    CORRECTION_VERB_RE.test(norm) ||
    /^(?:nao|opa|pera(?:\s+ai)?|espera)[,.]?\s+(?:era|e|foi|seria)\b/.test(
      norm,
    ) ||
    /^(?:era|foi)\s+(?:em|daqui|amanha|hoje|as)\b/.test(norm) ||
    (/^(?:nao|opa|pera(?:\s+ai)?|espera)[,.]\s+/.test(norm) &&
      /\b(?:era|foi)\b/.test(norm) &&
      clauseTime(norm, ctx) !== null) ||
    /^(?:nao|opa|pera(?:\s+ai)?|espera)[,.]?\s+(?:em|daqui|amanha|hoje|as)\b/.test(
      norm,
    ) ||
    (/\bna\s+verdade\b/.test(norm) && hasPending) ||
    (/^(?:nao|opa|pera(?:\s+ai)?|espera)[,.]\s+/.test(norm) &&
      hasPending &&
      new RegExp(`\\b(?:${REQUEST_VERBS})\\b`).test(norm) &&
      clauseTime(norm, ctx) !== null);
  if (correctionMarker && !POSITIVE_NEGATED_IDIOM.test(norm)) {
    const time = clauseTime(norm, ctx);
    const referenceWords = contentWords(norm);
    const looksLikeCorrection =
      CORRECTION_VERB_RE.test(norm) ||
      /^(?:nao|opa|pera|espera|na\s+verdade)\b/.test(norm);
    if (looksLikeCorrection && (time !== null || referenceWords.length > 0)) {
      if (pending === undefined && !hasPending) {
        // Sem lista de pendentes não dá para mirar: pergunta em vez de duplicar.
        return {
          type: "invalid",
          reason: "alvo_ambiguo",
          reply:
            "Qual agendamento você quer mudar? Me diz o conteúdo e a nova hora que eu ajusto sem duplicar.",
        };
      }
      if (
        referenceWords.length === 0 &&
        !/\b(isso|isto|aquilo|esse|essa|este|esta|lembrete|mensagem|resposta)\b/.test(
          norm,
        ) &&
        (pending?.length ?? 0) > 1
      )
        return {
          type: "invalid",
          reason: "alvo_ambiguo",
          reply: pendingListReply(ctx, "mudar"),
        };
      const resolution = resolvePendingTarget(norm, ctx);
      const failure = targetFailureOutcome(resolution, ctx, "mudar");
      if (failure) return failure;
      if ("ids" in resolution) {
        if (resolution.ids.length !== 1)
          return {
            type: "invalid",
            reason: "alvo_ambiguo",
            reply: pendingListReply(ctx, "mudar"),
          };
        const target = (pending ?? []).find(
          (item) => item.id === resolution.ids[0],
        )!;
        let at: number;
        if (time && "at" in time) at = time.at;
        else if (time && "dayOnlyOffset" in time)
          at = preserveClockTime(target, time.dayOnlyOffset, ctx);
        else if (time && "invalid" in time)
          return { type: "invalid", reason: time.invalid };
        else at = pendingAtMs(target);
        if (at <= ctx.now)
          return { type: "invalid", reason: "alvo_no_passado" };
        if (at > ctx.now + MENTOR_FOLLOWUP_MAX_MS)
          return { type: "invalid", reason: "alvo_longe" };
        const literal = extractLiteralPayloadInternal(original)?.text;
        const newContentWords = referenceWords.filter(
          (word) => !pendingWords(target).includes(word),
        );
        const literalText =
          literal ??
          (target.literalText && newContentWords.length > 0
            ? newContentWords.join(" ")
            : (target.literalText ?? undefined));
        return {
          type: "schedule",
          correctionOf: target.id,
          item: {
            at,
            ...(literalText ? { literalText } : {}),
            ...(!literalText && target.reminderText
              ? { reminderText: target.reminderText }
              : {}),
          },
        };
      }
    }
  }

  // Dispensa do pedido: "deixa pra lá", "esquece isso".
  if (DISMISS_RE.test(norm) && !POSITIVE_NEGATED_IDIOM.test(norm)) {
    if (pending === undefined) return { type: "negated" };
    if (hasPending) {
      const target = mostRecentPending(pending!);
      return {
        type: "cancel",
        ids: [target.id],
        labels: [pendingLabel(target)],
      };
    }
    return {
      type: "negated",
      ...(contentWords(norm).length > 0
        ? { content: contentWords(norm).join(" ") }
        : {}),
    };
  }

  // Cancelamento com verbo próprio, quando há alvo plausível.
  if (CANCEL_VERB_RE.test(norm) && !POSITIVE_NEGATED_IDIOM.test(norm)) {
    const genericTarget =
      /\b(isso|isto|aquilo|lembrete|lembretes|mensagem|mensagens|pedido|agendamento|resposta|aviso|tudo|todos|todas|o\s+que\s+(?:eu\s+)?te\s+pedi)\b/.test(
        norm,
      );
    const resolution = resolvePendingTarget(norm, ctx);
    const contentMatched = "ids" in resolution && contentWords(norm).length > 0;
    if (pending === undefined) {
      if (genericTarget || contentWords(norm).length > 0)
        return { type: "cancel", ids: undefined, labels: [] };
    } else if (hasPending || genericTarget || contentMatched) {
      const failure = targetFailureOutcome(resolution, ctx, "cancelar");
      if (failure) return failure;
      if ("ids" in resolution) {
        const labels = resolution.ids.map((id) =>
          pendingLabel((pending ?? []).find((item) => item.id === id)!),
        );
        return { type: "cancel", ids: resolution.ids, labels };
      }
    }
    // Verbo de cancelar sem alvo de agenda ("apaga a luz") segue o fluxo comum.
  }

  // Negação do pedido: nunca agenda o negado. Com pendente correspondente
  // e sem hora nova, a negação cancela aquele alvo.
  if (
    (NEGATED_REQUEST_RE.test(norm) ||
      /\bnao\s+quero\b[^.!?]*\b(lembrete|lembretes|mensagem|mensagens|aviso|avisos|resposta|respostas)\b/.test(
        norm,
      )) &&
    !POSITIVE_NEGATED_IDIOM.test(norm) &&
    !/\bme\s+cham(?:a|e|ar)\s+de\b/.test(norm)
  ) {
    const time = clauseTime(norm, ctx);
    const words = contentWords(norm);
    if (
      hasPending &&
      (words.length > 0 ||
        /\b(nada|tudo|todos|todas|lembrete|lembretes|mensagem|mensagens|aviso|avisos|resposta|respostas)\b/.test(
          norm,
        ))
    ) {
      const resolution = resolvePendingTarget(norm, ctx);
      if ("ids" in resolution && resolution.ids.length >= 1) {
        const sameTime =
          !time ||
          ("at" in time &&
            resolution.ids.every(
              (id) =>
                Math.abs(
                  pendingAtMs((pending ?? []).find((item) => item.id === id)!) -
                    time.at,
                ) <=
                2 * 60_000,
            ));
        if (sameTime) {
          const labels = resolution.ids.map((id) =>
            pendingLabel((pending ?? []).find((item) => item.id === id)!),
          );
          return { type: "cancel", ids: resolution.ids, labels };
        }
      }
    }
    if (!hasPending && /\bmais\b/.test(norm) && words.length === 0)
      return {
        type: "negated",
        ...(contentWords(norm).length > 0
          ? { content: contentWords(norm).join(" ") }
          : {}),
      };
    if (hasPending && words.length === 0 && /\bmais\b/.test(norm)) {
      const target = mostRecentPending(pending!);
      return {
        type: "cancel",
        ids: [target.id],
        labels: [pendingLabel(target)],
      };
    }
    return {
      type: "negated",
      ...(contentWords(norm).length > 0
        ? { content: contentWords(norm).join(" ") }
        : {}),
    };
  }
  // Fragmento negado depois de um agendamento: "…, não sino".
  if (
    /^nao\s+\w+/.test(norm) &&
    previous.some((outcome) => outcome.type === "schedule")
  )
    return {
      type: "negated",
      ...(contentWords(norm).length > 0
        ? { content: contentWords(norm).join(" ") }
        : {}),
    };

  const priorTime = previous.at(-1);
  if (
    priorTime?.type === "schedule" &&
    /^(?:em|daqui|dentro\s+de|depois\s+de|apos|as)\b/.test(norm) &&
    !SPEECH_VERB_RE.test(norm)
  ) {
    const time = clauseTime(norm, ctx);
    if (time && "at" in time && !contentWords(norm).length) {
      if (time.at > ctx.now + MENTOR_FOLLOWUP_MAX_MS)
        return { type: "invalid", reason: "alvo_longe" };
      return { type: "schedule", item: { ...priorTime.item, at: time.at } };
    }
  }

  // Agendamento comum da oração.
  const parsed = parseScheduleClause(original, ctx);
  if (
    parsed.kind === "schedule" &&
    /\bou\b/.test(norm) &&
    !/\bou\s+seja\b/.test(norm)
  )
    return {
      type: "invalid",
      reason: "alvo_ambiguo",
      reply:
        "Você quer um ou outro? Me diz qual dos dois que eu agendo só esse.",
    };
  if (parsed.kind === "schedule")
    return {
      type: "schedule",
      item: {
        at: parsed.at,
        ...(parsed.literalText ? { literalText: parsed.literalText } : {}),
        ...(parsed.reminderText ? { reminderText: parsed.reminderText } : {}),
      },
    };
  if (parsed.kind === "repeat_now")
    return { type: "repeat_now", text: parsed.literalText };
  if (parsed.kind === "invalid")
    return { type: "invalid", reason: parsed.reason };

  // Conteúdo+hora herdando o verbo da oração anterior: "… e sino em 2 min".
  const previousSchedule = [...previous]
    .reverse()
    .find((outcome) => outcome.type === "schedule") as
    | Extract<ClauseOutcome, { type: "schedule" }>
    | undefined;
  if (previousSchedule) {
    const inherited = parseScheduleClause(`me manda ${original}`, ctx);
    if (inherited.kind === "schedule")
      return {
        type: "schedule",
        item: {
          at: inherited.at,
          ...(inherited.literalText
            ? { literalText: inherited.literalText }
            : {}),
          ...(inherited.reminderText
            ? { reminderText: inherited.reminderText }
            : {}),
        },
      };
    if (inherited.kind === "invalid" && clauseTime(norm, ctx) !== null)
      return { type: "invalid", reason: inherited.reason };
    // Conteúdo curto sem hora depois de agendamento: mesmo horário.
    const words = contentWords(norm);
    if (
      words.length >= 1 &&
      words.length <= 3 &&
      !/\b(explica|resume|mostra|conta|ajuda|o\s+que|como|qual|quando|onde|porque)\b/.test(
        norm,
      )
    )
      return {
        type: "schedule",
        item: { at: previousSchedule.item.at, literalText: original.trim() },
      };
  }

  const inheritedTime = clauseTime(norm, ctx);
  if (inheritedTime && "at" in inheritedTime) {
    const source = [...previous]
      .reverse()
      .find(
        (outcome) =>
          (outcome.type === "negated" && outcome.content) ||
          (outcome.type === "schedule" && outcome.item.literalText),
      ) as
      | Extract<ClauseOutcome, { type: "negated" }>
      | Extract<ClauseOutcome, { type: "schedule" }>
      | undefined;
    const content =
      source?.type === "negated"
        ? source.content
        : source?.type === "schedule"
          ? source.item.literalText
          : undefined;
    if (
      content &&
      (SPEECH_VERB_RE.test(norm) || /^(?:em|daqui|amanha|hoje|as)\b/.test(norm))
    )
      return {
        type: "schedule",
        item: { at: inheritedTime.at, literalText: content },
      };
  }

  // Fala ditada sem hora em composto: repete já, não sequestra.
  const literal = extractLiteralPayloadInternal(original);
  if (
    literal &&
    SPEECH_VERB_RE.test(norm) &&
    previous.some((outcome) => outcome.type !== "ignore")
  )
    return { type: "repeat_now", text: literal.text };

  if (
    /\b(explica|explicar|resume|resumir|mostra|mostrar|conta|contar|ajuda|ajudar|ensina|corrige|traduz|lista|compara|revisa|estuda|o\s+que|como|qual|quais|quando|onde|porque|por\s+que|significa|quer\s+dizer)\b/.test(
      norm,
    )
  )
    return { type: "question", text: original };
  return { type: "ignore" };
}

function analyzeMessage(
  message: string,
  ctx: FollowUpContext,
): ClauseOutcome[] {
  const clauses = splitClauses(message);
  const merged: string[] = [];
  for (let i = 0; i < clauses.length; i++) {
    const current = normalize(clauses[i]);
    const next = clauses[i + 1] ? normalize(clauses[i + 1]) : "";
    if (
      /^nao\s+(?:era|foi|e)\b/.test(current) &&
      /^(?:era|foi|e)\b/.test(next)
    ) {
      merged.push(`não, ${clauses[i + 1]}`);
      i += 1;
    } else if (
      /^nao\s+(?:em|daqui|amanha|hoje|as)\b/.test(current) &&
      /^(?:em|daqui|amanha|hoje|as)\b/.test(next)
    ) {
      merged.push(`não, ${clauses[i + 1]}`);
      i += 1;
    } else merged.push(clauses[i]);
  }
  const outcomes: ClauseOutcome[] = [];
  for (const clause of merged) {
    if (
      /^(?:nao|pera(?:\s+ai)?|espera)[,.]?\s+(?:deixa|mantem|fica|esquece\s+o\s+que\s+eu\s+falei)\b/.test(
        normalize(clause),
      ) &&
      outcomes.some((outcome) => outcome.type === "cancel")
    ) {
      for (let i = outcomes.length - 1; i >= 0; i--)
        if (outcomes[i].type === "cancel") outcomes.splice(i, 1);
      outcomes.push({ type: "negated" });
      continue;
    }
    outcomes.push(classifyClause(clause, ctx, outcomes));
  }
  return outcomes;
}

export function parseFollowUpRequest(
  message: string,
  now: number,
  opts?: {
    timeZone?: string;
    topicNames?: string[];
    disciplineNames?: string[];
    previousMessages?: MentorFollowUpPreviousMessage[];
    pendingItems?: MentorFollowUpPendingItem[];
  },
): MentorFollowUpParse {
  const ctx: FollowUpContext = { now, ...opts };
  const outcomes = analyzeMessage(message, ctx);
  const schedule = outcomes.find((outcome) => outcome.type === "schedule") as
    | Extract<ClauseOutcome, { type: "schedule" }>
    | undefined;
  if (schedule)
    return {
      kind: "schedule",
      at: schedule.item.at,
      ...(schedule.item.literalText
        ? { literalText: schedule.item.literalText }
        : {}),
      ...(schedule.item.reminderText
        ? { reminderText: schedule.item.reminderText }
        : {}),
    };
  const cancel = outcomes.find((outcome) => outcome.type === "cancel") as
    | Extract<ClauseOutcome, { type: "cancel" }>
    | undefined;
  if (cancel) return { kind: "cancel", targetIds: cancel.ids };
  const repeat = outcomes.find((outcome) => outcome.type === "repeat_now") as
    | Extract<ClauseOutcome, { type: "repeat_now" }>
    | undefined;
  if (repeat) return { kind: "repeat_now", literalText: repeat.text };
  const invalid = outcomes.find((outcome) => outcome.type === "invalid") as
    | Extract<ClauseOutcome, { type: "invalid" }>
    | undefined;
  if (invalid) return { kind: "invalid", reason: invalid.reason };
  if (outcomes.some((outcome) => outcome.type === "negated"))
    return { kind: "invalid", reason: "negado" };
  return { kind: "none" };
}

export type MentorFollowUpDecision =
  | { action: "none" }
  | {
      action: "cancel";
      reply: string;
      targetIds?: number[];
      cancelTargetIds?: number[];
      pendingQuestion?: string;
    }
  | {
      action: "reply";
      reason: MentorFollowUpReason | "repeticao_imediata";
      reply: string;
      pendingQuestion?: string;
    }
  | {
      action: "schedule";
      at: number;
      label: string;
      reply: string;
      literalText?: string;
      reminderText?: string;
      schedules: MentorFollowUpScheduleItem[];
      cancelTargetIds: number[];
      pendingQuestion?: string;
    };

/** Frases determinísticas: o modelo não decide hora nem promete o que não cabe. */
export const MENTOR_FOLLOWUP_REPLIES: Record<MentorFollowUpReason, string> = {
  sem_hora:
    'Não entendi a hora. Me diz assim: "daqui a 20 segundos", "daqui a 10 minutos", "hoje às 21h30" ou "amanhã às 8h".',
  alvo_no_passado:
    "Essa hora já passou. Me diz um horário daqui pra frente, por exemplo: daqui a 5 minutos.",
  alvo_longe:
    "Só consigo agendar até 7 dias à frente. Me diz uma hora dentro desse prazo.",
  topico_inexistente:
    "Não achei esse tópico ou disciplina no seu plano, então não agendei. Confere o nome e me pede de novo.",
  limite_diario:
    "Já tenho 3 respostas agendadas para hoje. Cancela uma ou me pede outra depois.",
  sem_antecedente:
    "Qual frase você quer que eu repita? Não achei uma mensagem minha anterior aqui para repetir, então não agendei nada. Me manda o texto exato que eu mando na hora combinada.",
  antecedente_ambiguo:
    "Minha última mensagem foi longa e não sei qual frase dela você quer repetir, então não agendei nada. Copia aqui a frase exata que eu mando na hora combinada.",
  negado: "Entendido, não agendo isso.",
  sem_pendente: "Não tenho nada agendado para cancelar agora.",
  alvo_ambiguo:
    "Tenho mais de um agendamento pendente e não sei qual você quer mexer. Me diz o conteúdo dele que eu acerto o alvo.",
  alvo_nao_encontrado:
    "Não achei esse agendamento entre os pendentes, então não mexi em nenhum.",
};

export const MENTOR_FOLLOWUP_CANCEL_REPLY =
  "Cancelei o que você me pediu. Não vou te lembrar disso depois.";

function scheduleAck(
  item: MentorFollowUpScheduleItem,
  ctx: FollowUpContext,
  correction: boolean,
): string {
  const label = mentorFollowUpLabel(item.at, ctx.now, ctx.timeZone);
  const verb = correction ? "Mudei" : "Combinado";
  if (item.literalText)
    return `${verb}: ${label} eu te mando exatamente: ${item.literalText}${/[.!?…]$/.test(item.literalText) ? "" : "."}`;
  if (item.reminderText)
    return `${verb}: ${label} eu te lembro: ${item.reminderText}.`;
  return correction
    ? `Mudei: eu te respondo ${label}.`
    : `Combinado: eu te respondo ${label}.`;
}

export function decideMentorFollowUpChat(input: {
  message: string;
  now: number;
  pendingToday: number;
  timeZone?: string;
  topicNames?: string[];
  disciplineNames?: string[];
  previousMessages?: MentorFollowUpPreviousMessage[];
  pendingItems?: MentorFollowUpPendingItem[];
}): MentorFollowUpDecision {
  const ctx: FollowUpContext = {
    now: input.now,
    timeZone: input.timeZone,
    topicNames: input.topicNames,
    disciplineNames: input.disciplineNames,
    previousMessages: input.previousMessages,
    pendingItems: input.pendingItems,
  };
  const outcomes = analyzeMessage(input.message, ctx);
  const schedules = outcomes.filter(
    (outcome): outcome is Extract<ClauseOutcome, { type: "schedule" }> =>
      outcome.type === "schedule",
  );
  const cancels = outcomes.filter(
    (outcome): outcome is Extract<ClauseOutcome, { type: "cancel" }> =>
      outcome.type === "cancel",
  );
  const invalids = outcomes.filter(
    (outcome): outcome is Extract<ClauseOutcome, { type: "invalid" }> =>
      outcome.type === "invalid",
  );
  const questions = outcomes
    .filter(
      (outcome): outcome is Extract<ClauseOutcome, { type: "question" }> =>
        outcome.type === "question",
    )
    .map((outcome) => outcome.text)
    .filter((text) => !FILLER_ONLY.test(normalize(text)));
  const pendingQuestion =
    questions.length > 0 ? questions.join(". ") : undefined;
  const negated = outcomes.some((outcome) => outcome.type === "negated");
  const repeats = outcomes.filter(
    (outcome): outcome is Extract<ClauseOutcome, { type: "repeat_now" }> =>
      outcome.type === "repeat_now",
  );

  const cancelTargetIds = [
    ...new Set([
      ...cancels.flatMap((outcome) => outcome.ids ?? []),
      ...schedules.flatMap((outcome) =>
        outcome.correctionOf != null ? [outcome.correctionOf] : [],
      ),
    ]),
  ];
  const legacyCancel = cancels.some((outcome) => outcome.ids === undefined);

  // Composto com parte inválida pergunta e não executa metade em silêncio.
  if (invalids.length > 0 && (schedules.length > 0 || cancels.length > 0)) {
    const first = invalids[0];
    return {
      action: "reply",
      reason: first.reason,
      reply:
        first.reply ??
        `${MENTOR_FOLLOWUP_REPLIES[first.reason]} Não executei nenhuma parte do pedido.`,
    };
  }
  if (invalids.length > 0) {
    const first = invalids[0];
    return {
      action: "reply",
      reason: first.reason,
      reply: first.reply ?? MENTOR_FOLLOWUP_REPLIES[first.reason],
      ...(pendingQuestion ? { pendingQuestion } : {}),
    };
  }

  if (schedules.length > 0) {
    const tz = mentorTimeZone(ctx.timeZone);
    const today = localDateParts(ctx.now, tz);
    const sameDay = (at: number) => {
      const parts = localDateParts(at, tz);
      return (
        parts.year === today.year &&
        parts.month === today.month &&
        parts.day === today.day
      );
    };
    const cancelledToday = (ctx.pendingItems ?? []).filter(
      (item) => cancelTargetIds.includes(item.id) && sameDay(pendingAtMs(item)),
    ).length;
    const newToday = schedules.filter((outcome) =>
      sameDay(outcome.item.at),
    ).length;
    const baseToday =
      ctx.pendingItems !== undefined
        ? ctx.pendingItems.filter((item) => sameDay(pendingAtMs(item))).length
        : input.pendingToday;
    if (baseToday - cancelledToday + newToday > MENTOR_FOLLOWUP_DAILY_LIMIT)
      return {
        action: "reply",
        reason: "limite_diario",
        reply: MENTOR_FOLLOWUP_REPLIES.limite_diario,
      };
    const parts: string[] = [];
    if (negated) parts.push("Entendido, a parte que você negou eu não agendo.");
    const explicitCancels = cancels.filter(
      (outcome) => (outcome.ids?.length ?? 0) > 0,
    );
    if (explicitCancels.length > 0)
      parts.push(
        `Cancelei: ${explicitCancels.flatMap((outcome) => outcome.labels).join(", ")}.`,
      );
    for (const outcome of repeats) parts.push(outcome.text);
    for (const outcome of schedules)
      parts.push(scheduleAck(outcome.item, ctx, outcome.correctionOf != null));
    const first = schedules[0].item;
    return {
      action: "schedule",
      at: first.at,
      label: mentorFollowUpLabel(first.at, ctx.now, ctx.timeZone),
      reply: parts.join(" "),
      ...(first.literalText ? { literalText: first.literalText } : {}),
      ...(first.reminderText ? { reminderText: first.reminderText } : {}),
      schedules: schedules.map((outcome) => outcome.item),
      cancelTargetIds,
      ...(pendingQuestion ? { pendingQuestion } : {}),
    };
  }

  if (cancels.length > 0) {
    const labels = cancels.flatMap((outcome) => outcome.labels);
    const reply =
      legacyCancel || labels.length === 0
        ? MENTOR_FOLLOWUP_CANCEL_REPLY
        : labels.length === 1
          ? `Cancelei o agendamento de ${labels[0]}. Não vou te mandar isso depois.`
          : `Cancelei os agendamentos de ${labels.join(", ")}. Não vou te mandar isso depois.`;
    return {
      action: "cancel",
      reply: negated ? `Entendido. ${reply}` : reply,
      ...(legacyCancel ? {} : { targetIds: cancelTargetIds, cancelTargetIds }),
      ...(pendingQuestion ? { pendingQuestion } : {}),
    };
  }

  if (repeats.length > 0)
    return {
      action: "reply",
      reason: "repeticao_imediata",
      reply: repeats.map((outcome) => outcome.text).join("\n"),
      ...(pendingQuestion ? { pendingQuestion } : {}),
    };

  if (negated)
    return {
      action: "reply",
      reason: "negado",
      reply: MENTOR_FOLLOWUP_REPLIES.negado,
      ...(pendingQuestion ? { pendingQuestion } : {}),
    };

  return { action: "none" };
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
