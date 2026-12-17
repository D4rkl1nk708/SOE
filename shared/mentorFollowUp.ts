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
  "pergunta|pergunte|perguntar|perguntando";
const SPEECH_VERB_RE = new RegExp(`\\b(?:${SPEECH_VERBS})\\b`);

const FOLLOW_UP_CUE = new RegExp(
  "\\b(me\\s+(?:responde|responda|manda|mande|envia|envie|diz|diga|fala|fale|escreve|escreva|lembra|lembre|avisa|avise|chama|chame|pergunta|pergunte)" +
    "|(?:responde|manda|envia|diz|fala|escreve|lembra|avisa|chama)\\s+(?:depois|mais\\s+tarde)" +
    "|depois\\s+(?:me\\s+)?(?:responde|manda|envia|diz|fala|escreve|lembra|avisa|chama)" +
    "|daqui\\s+(?:a\\s+)?\\d)\\b",
);

/** Expressão de tempo relativa ("em 1 minuto", "daqui a 2 horas"). */
const RELATIVE_TIME_RE =
  /\b(?:daqui(?:\s+a)?|em|depois\s+de)\s+(\d{1,3}|um|uma|meia|dois|duas)\s*(minuto|min|m|hora|h|dia|d)(?:s)?\b/;

/**
 * Há cue temporal reconhecível na mensagem normalizada? É o portão do
 * fallback entre aspas: follow-up com trecho entre aspas entrega o trecho.
 */
function hasTemporalCue(normalized: string): boolean {
  return (
    RELATIVE_TIME_RE.test(normalized) ||
    /\b(?:hoje|amanha|depois\s+de\s+amanha)\b/.test(normalized) ||
    /\b\d{1,2}h\d{0,2}\b/.test(normalized) ||
    /\b\d{1,2}:\d{2}\b/.test(normalized) ||
    /\bas\s+\d{1,2}\b/.test(normalized)
  );
}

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
  const m = msg.match(RELATIVE_TIME_RE);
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

// Aspas simples/duplas/tipográficas depois de verbo de fala, com as
// palavrinhas naturais no meio: "me manda um \"Yousef\" em 1 minuto",
// "envia uma 'boa noite'", "diz a palavra «aloha»", "escreve o texto: “oi”".
// Era o artigo ("um") entre o verbo e a aspa que derrubava o extrator
// antigo e entregava o template de estatística no lugar do literal.
const QUOTED_AFTER_SPEECH = new RegExp(
  "\\b(?:me\\s+)?(?:" +
    SPEECH_VERBS +
    ")\\b(?:\\s+(?:me|um|uma|uns|umas|o|a|os|as|com|mensagem|texto|frase|palavra|seguinte|exatamente|s[oó]|apenas|isso|isto))*" +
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
const TIME_BOUNDARY =
  "(?=\\s+(?:daqui(?:\\s+a)?\\s+(?:\\d|um|uma|meia|dois|duas)|em\\s+(?:\\d|um|uma|meia|dois|duas)\\s*(?:minutos?|min|horas?|h|dias?|d)\\b|depois\\s+de\\s+(?:\\d|um|uma|meia|dois|duas)|hoje\\b|amanh[aã]\\b|[aà]s\\s+\\d)|[.!?\\n]|$)";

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
  "\\b(?:me\\s+)?(?:diz|diga|dizer|fala|fale|falar|escreve|escreva|escrever|pergunta|pergunte|perguntar)\\s+([^.!?\\n]+?)" +
    TIME_BOUNDARY,
  "i",
);

// Sem aspas, manda/envia/responde: só conteúdo curto ("me manda aloha em
// 1 minuto"). Conteúdo longo ou com artigo é pedido de material/assunto
// ("me manda as questões de Crase…"), não literal.
const UNQUOTED_SEND = new RegExp(
  "\\b(?:me\\s+)?(?:manda|mande|mandar|envia|envie|enviar|responde|responda|responder)\\s+([^.!?\\n]+?)" +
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
    .replace(/\s+(?:por\s+favor|a[ií])$/i, "")
    .replace(/[,;:]+$/, "")
    .trim();
  if (!text || /[?'"‘’“”«»]/.test(text)) return null;
  const normalized = normalize(text);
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
export function extractLiteralPayload(message: string): string | null {
  const original = String(message ?? "");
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
      if (literal) return literal;
    }
    // Fallback: follow-up (cue temporal reconhecida) + verbo de fala +
    // trecho entre aspas => o trecho é o literal. Sem verbo de fala não
    // vale: lembrete/assunto entre aspas continua lembrete/assunto.
    if (hasTemporalCue(normalized) && SPEECH_VERB_RE.test(normalized)) {
      const trecho = original.match(QUOTED_TRECHO);
      if (trecho) {
        const literal = cleanPayload(
          trecho[1] ?? trecho[2] ?? trecho[3] ?? trecho[4] ?? trecho[5],
          LITERAL_MAX_CHARS,
        );
        if (literal) return literal;
      }
    }
  }

  const explicit = original.match(UNQUOTED_AFTER_SO);
  if (explicit) {
    const literal = cleanUnquotedPayload(explicit[1], 12);
    if (literal) return literal;
  }
  const speech = original.match(UNQUOTED_SPEECH);
  if (speech) {
    const literal = cleanUnquotedPayload(speech[1], 8);
    if (literal) return literal;
  }
  const send = original.match(UNQUOTED_SEND);
  if (send) {
    const literal = cleanUnquotedPayload(send[1], 3);
    if (literal) return literal;
  }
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

  const literalText = extractLiteralPayload(message) ?? undefined;
  const relative = parseRelative(msg, now);
  const absoluteLook = !relative
    ? parseAbsolute(msg, now, mentorTimeZone(opts?.timeZone))
    : null;
  // Cue clássica ("me manda…", "daqui a 5…") ou ordem de conteúdo com hora:
  // verbo de fala sem "me" só agenda quando há literal ditado, senão
  // "escreve uma redação em 10 minutos" viraria compromisso em vez de
  // pedido para o modelo responder agora.
  const hasCue =
    FOLLOW_UP_CUE.test(msg) ||
    (literalText !== undefined &&
      (relative !== null || absoluteLook !== null) &&
      SPEECH_VERB_RE.test(msg));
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
