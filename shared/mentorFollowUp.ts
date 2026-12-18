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
  | "limite_diario"
  | "sem_antecedente"
  | "antecedente_ambiguo";

/** Mensagem visível da conversa, em ordem cronológica, para a anáfora. */
export interface MentorFollowUpPreviousMessage {
  role?: string;
  content?: string;
  kind?: string | null;
}

export type MentorFollowUpParse =
  | { kind: "none" }
  | { kind: "cancel" }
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
  `(?:isso|isto|ela|ele` +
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

const AMOUNT_WORDS =
  "um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|" +
  "treze|quatorze|catorze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|" +
  "meio|meia";
const AMOUNT_NC =
  `(?:\\d{1,3}(?:[.,]\\d+)?` +
  `|(?:vinte|trinta|quarenta|cinquenta|sessenta)\\s+e\\s+` +
  `(?:um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove)` +
  `|${AMOUNT_WORDS})`;
const RELATIVE_UNIT_NC =
  "(?:segundos?|segs?|minutos?|mins?|horas?|hrs?|dias?|semanas?|s|m|h|d)";

const FOLLOW_UP_CUE = new RegExp(
  "\\b(me\\s+(?:responde|responda|manda|mande|envia|envie|diz|diga|fala|fale|escreve|escreva|lembra|lembre|avisa|avise|chama|chame|pergunta|pergunte|repete|repita|reenvia|reenvie)" +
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
    `|(?<clockMinutes>\\d{1,2})(?:\\s*(?:minutos?|mins?|m)\\b)?)?` +
    `|(?<amountAfter>${AMOUNT_NC})\\s*(?<unitAfter>${RELATIVE_UNIT_NC})(?![a-z])` +
    `\\s+depois\\b(?!\\s+(?:de|do|da|dos|das)\\b)` +
    ")",
);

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
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  meio: 0.5,
  meia: 0.5,
};

function understandNumber(token: string | undefined): number | null {
  if (!token) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(token)) return Number(token.replace(",", "."));
  // Quantidade composta por extenso: "vinte e cinco".
  const compound = token.match(/^([a-z]+)\s+e\s+([a-z]+)$/);
  if (compound) {
    const tens = NUMBER_WORDS[compound[1]];
    const ones = NUMBER_WORDS[compound[2]];
    if (tens != null && ones != null) return tens + ones;
    return null;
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
): { at: number } | { invalid: "alvo_no_passado" } | null {
  const m = msg.match(RELATIVE_TIME_RE);
  if (!m?.groups) return null;
  const g = m.groups;
  const amount = understandNumber(g.amount ?? g.amountAfter);
  const unit = g.unit ?? g.unitAfter;
  if (amount == null || !unit) return null;
  const unitMs = relativeUnitMs(unit);
  let deltaMs = amount * unitMs;
  // Rabicho composto: "1 minuto e meio", "2 min e 30s", "1h30".
  if (g.half) {
    deltaMs += unitMs / 2;
  } else if (g.extraAmount && g.extraUnit) {
    const extra = understandNumber(g.extraAmount);
    if (extra != null) deltaMs += extra * relativeUnitMs(g.extraUnit);
  } else if (g.clockMinutes && unitMs === 3_600_000) {
    deltaMs += Number(g.clockMinutes) * 60_000;
  }
  const at = now + Math.round(deltaMs);
  if (at <= now) return { invalid: "alvo_no_passado" };
  return { at };
}

function parseHourToken(msg: string): { hour: number; minute: number } | null {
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
  "treze|quatorze|catorze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meio|meia";
const TIME_BOUNDARY =
  "(?=\\s+(?:daqui(?:\\s+(?:a|ha|há))?\\s+(?:\\d|[a-zà-ÿ]+)" +
  `|(?:em|dentro\\s+de|depois\\s+de|ap[oó]s)\\s+(?:\\d+|${AMOUNT_WORDS_ACCENT})\\s*(?:segundos?|segs?|minutos?|mins?|horas?|hrs?|dias?|semanas?|s|m|h|d)(?![a-zà-ÿ])` +
  "|\\d+\\s*(?:segundos?|segs?|minutos?|mins?|horas?|hrs?|s|min|h)\\s+depois\\b" +
  "|hoje\\b|amanh[aã](?![a-zà-ÿ])|[aà]s\\s+\\d|\\d{1,2}h\\d{0,2}\\b|\\d{1,2}:\\d{2}\\b)|[.!?\\n]|$)";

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
    .replace(/\s+(?:por\s+favor|a[ií])$/i, "")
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
  /\bme\s+lembr(?:a|e)\s+(?:de\s+)?(.+?)(?=\s+(?:daqui|em|dentro\s+de|depois\s+de|ap[oó]s|hoje|amanh[aã]|[aà]s)(?![\wÀ-ÿ])|\s+\d+\s*(?:segundos?|segs?|minutos?|mins?|horas?|hrs?|s|min|h)\s+depois\b|[.!?\n]|$)/i;
const REMINDER_TIME_FIRST = new RegExp(
  "\\bme\\s+lembr(?:a|e)\\s+(?:daqui(?:\\s+(?:a|ha|há))?|em(?:\\s+at[eé])?|dentro\\s+de|depois\\s+de|ap[oó]s)" +
    `\\s+(?:\\d+(?:[.,]\\d+)?|(?:vinte|trinta|quarenta|cinquenta|sessenta)\\s+e\\s+(?:um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove)|${AMOUNT_WORDS_ACCENT})\\s*(?:segundos?|segs?|minutos?|mins?|horas?|hrs?|dias?|semanas?|s|m|h|d)(?![a-zà-ÿ])` +
    "(?:\\s+e\\s+(?:meio|meia)\\b|\\s*(?:e\\s+)?\\d+\\s*(?:segundos?|segs?|minutos?|mins?|s|min|h)(?![a-zà-ÿ]))?" +
    "\\s+(?:de\\s+)?(.+?)(?=[.!?\\n]|$)",
  "i",
);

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
  const msg = normalize(message);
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
    if (!text) return { ambiguous: true };
    return { text };
  }
  return null;
}

export function parseFollowUpRequest(
  message: string,
  now: number,
  opts?: {
    timeZone?: string;
    topicNames?: string[];
    disciplineNames?: string[];
    previousMessages?: MentorFollowUpPreviousMessage[];
  },
): MentorFollowUpParse {
  const msg = normalize(message);
  if (!msg) return { kind: "none" };
  if (CANCEL_VERB.test(msg) && CANCEL_NOUN.test(msg)) return { kind: "cancel" };

  const literal = extractLiteralPayloadInternal(message);
  const anaphoric = isAnaphoricRepeatRequest(message);
  // Literal entre aspas é ditado explícito e vence a anáfora ("me manda
  // \"essa frase novamente\" em 1 minuto" entrega essa string mesmo).
  const anaphoraApplies = anaphoric && !literal?.quoted;
  const relative = parseRelative(msg, now);
  const absoluteLook = !relative
    ? parseAbsolute(msg, now, mentorTimeZone(opts?.timeZone))
    : null;
  // Cue clássica ("me manda…", "daqui a 5…"), anáfora, ou ordem de conteúdo
  // com hora: verbo de fala sem "me" só agenda quando há literal ditado,
  // senão "escreve uma redação em 10 minutos" viraria compromisso em vez de
  // pedido para o modelo responder agora.
  const hasCue =
    FOLLOW_UP_CUE.test(msg) ||
    anaphoraApplies ||
    (literal !== null &&
      (relative !== null || absoluteLook !== null) &&
      (literal.quoted || SPEECH_VERB_RE.test(msg)));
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

  if (anaphoraApplies) {
    const antecedent = resolveMentorFollowUpAntecedent(opts?.previousMessages);
    if (!antecedent) return { kind: "invalid", reason: "sem_antecedente" };
    if ("ambiguous" in antecedent)
      return { kind: "invalid", reason: "antecedente_ambiguo" };
    if (!found || !("at" in found)) {
      // Sem hora, "repete isso" é agora. Com futuro vago ("depois", "mais
      // tarde", "daqui a pouco", "amanhã") pergunta a hora em vez de
      // repetir já ou agendar chute.
      if (
        /\b(depois|mais\s+tarde|daqui\s+a\s+pouco|logo\s+mais|hoje|amanha)\b/.test(
          msg,
        )
      ) {
        return { kind: "invalid", reason: "sem_hora" };
      }
      return { kind: "repeat_now", literalText: antecedent.text };
    }
    if (found.at <= now) return { kind: "invalid", reason: "alvo_no_passado" };
    if (found.at > now + MENTOR_FOLLOWUP_MAX_MS)
      return { kind: "invalid", reason: "alvo_longe" };
    return { kind: "schedule", at: found.at, literalText: antecedent.text };
  }

  const literalText = literal?.text;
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
  | {
      action: "reply";
      reason: MentorFollowUpReason | "repeticao_imediata";
      reply: string;
    }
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
  previousMessages?: MentorFollowUpPreviousMessage[];
}): MentorFollowUpDecision {
  const parsed = parseFollowUpRequest(input.message, input.now, {
    timeZone: input.timeZone,
    topicNames: input.topicNames,
    disciplineNames: input.disciplineNames,
    previousMessages: input.previousMessages,
  });
  if (parsed.kind === "none") return { action: "none" };
  if (parsed.kind === "cancel")
    return { action: "cancel", reply: MENTOR_FOLLOWUP_CANCEL_REPLY };
  if (parsed.kind === "repeat_now")
    return {
      action: "reply",
      reason: "repeticao_imediata",
      reply: parsed.literalText,
    };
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
