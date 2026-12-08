/**
 * Política do Mentor proativo — regras puras (sem I/O, sem IA, sem storage).
 *
 * Decide se um recado pode ser entregue ao aluno. Duas coisas mandam aqui:
 *
 * 1. Conteúdo, nunca horário. Não existe janela de impedimento: nenhuma hora
 *    bloqueia geração ou entrega (decisão do dono). Quem segura barulho é o
 *    Não Perturbe do sistema, não este módulo.
 * 2. Especificidade. Recado sem dado verificável do aluno é descartado, e
 *    número que não existe no contexto também (fato inventado pela IA).
 */

export type MentorSkipReason =
  | "vazio"
  | "teto_atingido"
  | "sem_novidade"
  | "repetido_14d"
  | "sem_dado_verificavel"
  | "cliche";

export type MentorRecadoKind =
  | "briefing"
  | "revisao"
  | "padrao_de_erro"
  | "platô"
  | "meta"
  | "retomada";

export interface MentorPolicyData {
  /** Revisões que vencem hoje (ou já venceram). */
  pendingRevisions?: number;
  /** Revisões de hoje, por disciplina/tópico, na ordem em que aparecem. */
  todayRevisions?: Array<{
    discipline?: string;
    topic?: string;
    revisionNumber?: number;
  }>;
  /** Disciplinas com acerto baixo. */
  weakDisciplines?: Array<{
    name: string;
    accuracy?: number;
    questionsResolved?: number;
  }>;
  /** Tópicos com erro repetido. */
  recentErrors?: Array<{
    discipline?: string;
    topic?: string;
    count?: number;
    total?: number;
    origin?: string;
  }>;
  /** Dias parado (0 = estudou hoje). */
  daysWithoutStudy?: number;
  /** Acerto geral em %. */
  accuracy?: number;
  /** Questões resolvidas no total. */
  questionsResolved?: number;
  /** Dias até a prova mais próxima. */
  daysToExam?: number;
}

export interface MentorFactLite {
  kind: string;
  key: string;
  value: string;
  confidence?: number;
}

export interface MentorPolicyContext {
  /** Agora, epoch ms. Usado só para carimbar e para o dia local do texto. */
  now?: number;
  data: MentorPolicyData;
  facts?: MentorFactLite[];
  /** Teto de recados proativos por dia local (1 a 8 no Profile). */
  dailyCap?: number;
  /** Quantos recados proativos já saíram hoje (dia local do aluno). */
  deliveredToday?: number;
  /** contextHash do último recado entregue. */
  lastDeliveredContextHash?: string | null;
  /** Textos entregues nos últimos 14 dias (anti-repetição). */
  recentTexts?: string[];
  /** Números que o chamador libera explicitamente (ex.: teto, hora). */
  allowedNumbers?: number[];
}

export interface MentorCitation {
  /** Campo de origem, ex.: "weakDisciplines[0].accuracy". */
  field: string;
  label: string;
  value: string;
}

export interface MentorSpecificity {
  ok: boolean;
  reason?: MentorSkipReason;
  /** Dados do aluno encontrados no texto. */
  evidence: string[];
  citations: MentorCitation[];
  /** Números citados que não existem no contexto. */
  unknownNumbers: number[];
}

export interface MentorPolicyVerdict {
  action: "deliver" | "silence";
  text?: string;
  kind?: MentorRecadoKind;
  skipReason?: MentorSkipReason;
  evidence: string[];
  citations: MentorCitation[];
  textHash?: string;
  contextHash: string;
  /** true quando o texto entregue é o template determinístico. */
  usedTemplate?: boolean;
}

/** Frases de biscoito da sorte. Não passam, mesmo com número do lado. */
const CLICHE_PATTERNS: RegExp[] = [
  /\bfoco\b/gi,
  /\bfocad[oa]\b/gi,
  /\bdisciplina\b/gi,
  /\bn[ãa]o desista\b/gi,
  /\bvoc[êe] consegue\b/gi,
  /\bacredite em voc[êe]\b/gi,
  /\bcontinue firme\b/gi,
  /\bpersist[êe]ncia\b/gi,
  /\bfor[çc]a de vontade\b/gi,
  /\bsiga seu cronograma\b/gi,
  /\bconfie no processo\b/gi,
  /\bn[ãa]o pare\b/gi,
  /\bguerreir[oa]\b/gi,
  /\bsonho\b/gi,
];

const FOURTEEN_DAYS = 14 * 24 * 60 * 60 * 1000;

/** Hash estável (FNV-1a 32 bits) — igual em Node e no WebView. */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Campo que é identificador, não dado do aluno (não vira número citável).
 * Aceita `id`, `ids`, `topic_id` e também camelCase (`topicId`).
 */
function isIdentifierField(field: string): boolean {
  if (!field) return false;
  const snake = field.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return /(^|_)ids?$/i.test(snake);
}

function collectNumbers(value: unknown, into: Set<number>, field = ""): void {
  if (value == null) return;
  // `topicId: 777` não pode autorizar "você errou 777 questões".
  if (isIdentifierField(field)) return;
  if (typeof value === "number" && Number.isFinite(value)) {
    into.add(Math.abs(Math.round(value)));
    return;
  }
  if (typeof value === "string") {
    for (const match of value.match(/\d+/g) ?? []) {
      into.add(Number(match));
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, into, field);
    return;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      collectNumbers(item, into, key);
    }
  }
}

/** Números que o recado pode citar: só os que existem nos dados do aluno. */
export function allowedNumbersFromContext(
  ctx: MentorPolicyContext,
): Set<number> {
  const allowed = new Set<number>();
  collectNumbers(ctx.data ?? {}, allowed);

  // Dia, mês e ano correntes NÃO são dado do aluno: antes, "faltam 8 dias" no
  // dia 8 passava como verificado mesmo com a prova a 21 dias.
  if (ctx.dailyCap != null) allowed.add(Math.round(ctx.dailyCap));
  if (ctx.deliveredToday != null) allowed.add(Math.round(ctx.deliveredToday));
  for (const extra of ctx.allowedNumbers ?? []) {
    if (Number.isFinite(extra)) allowed.add(Math.abs(Math.round(extra)));
  }
  // "1" e "2" aparecem como ordinal/contagem curta em quase toda frase útil.
  allowed.add(1);
  allowed.add(2);
  return allowed;
}

/** Números citados no texto (inclui % e decimais arredondados). */
export function extractNumbers(text: string): number[] {
  if (!text) return [];
  const found: number[] = [];
  for (const match of text.match(/\d+(?:[.,]\d+)?/g) ?? []) {
    const value = Number(match.replace(",", "."));
    if (Number.isFinite(value)) found.push(Math.round(value));
  }
  return found;
}

function contextNames(ctx: MentorPolicyContext): string[] {
  const names: string[] = [];
  for (const revision of ctx.data.todayRevisions ?? []) {
    if (revision.discipline) names.push(revision.discipline);
    if (revision.topic) names.push(revision.topic);
  }
  for (const discipline of ctx.data.weakDisciplines ?? []) {
    if (discipline.name) names.push(discipline.name);
  }
  for (const error of ctx.data.recentErrors ?? []) {
    if (error.discipline) names.push(error.discipline);
    if (error.topic) names.push(error.topic);
  }
  for (const fact of ctx.facts ?? []) {
    if (fact.value) names.push(fact.value);
  }
  return names.filter((name) => name.trim().length > 2);
}

/** Normaliza para comparar nome citado com nome do contexto. */
function normalizedText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Clichês que não são nome próprio do aluno (disciplina, tópico, fato). */
export function findCliches(
  text: string,
  ctx: MentorPolicyContext = { data: {} },
): string[] {
  if (!text) return [];
  const names = contextNames(ctx);
  const hits: string[] = [];
  for (const pattern of CLICHE_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const span = normalizedText(match[0]);
      const insideName = names.some((name) =>
        normalizedText(name).includes(span),
      );
      if (!insideName) hits.push(match[0]);
    }
  }
  return Array.from(new Set(hits));
}

/**
 * Um recado só passa se citar pelo menos um dado verificável do aluno e não
 * inventar número. Devolve as citações para o bloco "de onde eu tirei isso".
 */
export function assertIsSpecific(
  text: string,
  ctx: MentorPolicyContext,
): MentorSpecificity {
  const clean = (text ?? "").trim();
  const empty: MentorSpecificity = {
    ok: false,
    reason: "vazio",
    evidence: [],
    citations: [],
    unknownNumbers: [],
  };
  if (clean.length < 12) return empty;

  const evidence: string[] = [];
  const citations: MentorCitation[] = [];
  const haystack = normalizedText(clean);
  const data = ctx.data ?? {};

  const push = (
    field: string,
    label: string,
    value: string,
    needles: string[],
  ) => {
    if (!value) return;
    const hit = needles.some((needle) => {
      const normalized = normalizedText(needle);
      return normalized.length > 0 && haystack.includes(normalized);
    });
    if (!hit) return;
    evidence.push(value);
    citations.push({ field, label, value });
  };

  (data.weakDisciplines ?? []).forEach((discipline, index) => {
    const parts: string[] = [];
    if (discipline.name) parts.push(discipline.name);
    if (discipline.accuracy != null) parts.push(`${discipline.accuracy}%`);
    if (discipline.questionsResolved != null)
      parts.push(`${discipline.questionsResolved} questões`);
    push(
      `weakDisciplines[${index}]`,
      "Disciplina com acerto baixo",
      parts.join(", "),
      [
        discipline.name ?? "",
        discipline.accuracy != null ? `${discipline.accuracy}%` : "",
        discipline.accuracy != null ? `${discipline.accuracy}` : "",
      ],
    );
  });

  (data.recentErrors ?? []).forEach((error, index) => {
    const parts: string[] = [];
    if (error.topic) parts.push(error.topic);
    if (error.count != null) parts.push(`${error.count} erro(s)`);
    if (error.total != null) parts.push(`de ${error.total}`);
    push(`recentErrors[${index}]`, "Erros recentes", parts.join(", "), [
      error.topic ?? "",
      error.discipline ?? "",
      error.count != null ? `${error.count}` : "",
      error.total != null ? `${error.total}` : "",
    ]);
  });

  (data.todayRevisions ?? []).forEach((revision, index) => {
    const parts: string[] = [];
    if (revision.discipline) parts.push(revision.discipline);
    if (revision.topic) parts.push(revision.topic);
    if (revision.revisionNumber != null)
      parts.push(`revisão #${revision.revisionNumber}`);
    push(`todayRevisions[${index}]`, "Revisão de hoje", parts.join(", "), [
      revision.discipline ?? "",
      revision.topic ?? "",
    ]);
  });

  if (data.pendingRevisions != null && data.pendingRevisions > 0) {
    push(
      "pendingRevisions",
      "Revisões pendentes",
      `${data.pendingRevisions} revisão(ões)`,
      [`${data.pendingRevisions} revis`],
    );
  }
  if (data.daysWithoutStudy != null && data.daysWithoutStudy > 0) {
    push(
      "daysWithoutStudy",
      "Dias sem estudar",
      `${data.daysWithoutStudy} dia(s)`,
      [`${data.daysWithoutStudy} dia`],
    );
  }
  if (data.accuracy != null) {
    push("accuracy", "Acerto geral", `${data.accuracy}%`, [
      `${data.accuracy}%`,
      `${data.accuracy} %`,
    ]);
  }
  if (data.questionsResolved != null && data.questionsResolved > 0) {
    push(
      "questionsResolved",
      "Questões resolvidas",
      `${data.questionsResolved} questões`,
      [`${data.questionsResolved} quest`],
    );
  }
  if (data.daysToExam != null && data.daysToExam >= 0) {
    push("daysToExam", "Dias até a prova", `${data.daysToExam} dia(s)`, [
      `${data.daysToExam} dia`,
    ]);
  }

  (ctx.facts ?? []).forEach((fact, index) => {
    if (!fact.value) return;
    if (haystack.includes(normalizedText(fact.value))) {
      evidence.push(fact.value);
      citations.push({
        field: `facts[${index}]`,
        label: `Memória (${fact.kind})`,
        value: fact.value,
      });
    }
  });

  const allowed = allowedNumbersFromContext(ctx);
  const unknownNumbers = extractNumbers(clean).filter(
    (number) => !allowed.has(number),
  );

  if (unknownNumbers.length > 0) {
    return {
      ok: false,
      reason: "sem_dado_verificavel",
      evidence,
      citations,
      unknownNumbers,
    };
  }

  const cliches = findCliches(clean, ctx);
  if (cliches.length > 0) {
    return {
      ok: false,
      reason: "cliche",
      evidence,
      citations,
      unknownNumbers: [],
    };
  }

  if (evidence.length === 0) {
    return {
      ok: false,
      reason: "sem_dado_verificavel",
      evidence: [],
      citations: [],
      unknownNumbers: [],
    };
  }

  return { ok: true, evidence, citations, unknownNumbers: [] };
}

/** Repetição exata nos últimos 14 dias (por hash do texto normalizado). */
export function isRecentRepeat(
  text: string,
  recentTexts: string[],
  now = Date.now(),
): boolean {
  const hash = stableHash(normalizedText(text).trim());
  if (!text) return false;
  // `recentTexts` já vem filtrado pela janela de 14 dias pelo chamador; o hash
  // evita que pequenas mudanças de espaço/pontuação furem a regra.
  return recentTexts.some(
    (recent) => stableHash(normalizedText(recent).trim()) === hash,
  );
}

export function withinRepeatWindow(
  deliveredAt: number,
  now = Date.now(),
): boolean {
  return now - deliveredAt <= FOURTEEN_DAYS;
}

/**
 * Assinatura do que o mentor sabe. Igual significa "nada mudou": silêncio.
 */
export function computeContextHash(ctx: MentorPolicyContext): string {
  const data = ctx.data ?? {};
  const normalized = {
    pendingRevisions: data.pendingRevisions ?? 0,
    todayRevisions: (data.todayRevisions ?? []).map((revision) => [
      revision.discipline ?? "",
      revision.topic ?? "",
      revision.revisionNumber ?? 0,
    ]),
    weakDisciplines: (data.weakDisciplines ?? []).map((discipline) => [
      discipline.name,
      discipline.accuracy ?? 0,
      discipline.questionsResolved ?? 0,
    ]),
    recentErrors: (data.recentErrors ?? []).map((error) => [
      error.topic ?? "",
      error.count ?? 0,
      error.total ?? 0,
    ]),
    daysWithoutStudy: data.daysWithoutStudy ?? 0,
    accuracy: data.accuracy ?? 0,
    questionsResolved: data.questionsResolved ?? 0,
    daysToExam: data.daysToExam ?? -1,
    facts: (ctx.facts ?? [])
      .map((fact) => `${fact.kind}:${fact.key}=${fact.value}`)
      .sort(),
  };
  return stableHash(JSON.stringify(normalized));
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/**
 * Template determinístico com dado real do aluno. É a rede de segurança
 * quando a IA falha ou devolve texto genérico: nunca uma frase solta.
 * Sem dado suficiente, devolve null e o recado vira silêncio.
 */
export function buildTemplate(
  ctx: MentorPolicyContext,
): { text: string; citations: MentorCitation[] } | null {
  const data = ctx.data ?? {};
  const weak = [...(data.weakDisciplines ?? [])]
    .filter((discipline) => discipline.name)
    .sort((a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100))[0];

  if ((data.pendingRevisions ?? 0) > 0 && weak) {
    const accuracy =
      weak.accuracy != null ? `, ${weak.accuracy}% de acerto` : "";
    const resolved =
      weak.questionsResolved != null
        ? ` em ${plural(weak.questionsResolved, "questão", "questões")}`
        : "";
    return {
      text: `São ${plural(
        data.pendingRevisions!,
        "revisão",
        "revisões",
      )} hoje. Comece por ${weak.name}${accuracy}${resolved}.`,
      citations: [
        {
          field: "pendingRevisions",
          label: "Revisões pendentes",
          value: String(data.pendingRevisions),
        },
        {
          field: "weakDisciplines[0]",
          label: "Disciplina com acerto baixo",
          value: `${weak.name}${accuracy}${resolved}`,
        },
      ],
    };
  }

  const repeated = [...(data.recentErrors ?? [])]
    .filter((error) => (error.count ?? 0) >= 3)
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  if (repeated) {
    const where = repeated.topic ?? repeated.discipline ?? "esse ponto";
    const total =
      repeated.total != null
        ? ` de ${plural(repeated.total, "questão", "questões")}`
        : "";
    return {
      text: `Você errou ${plural(
        repeated.count!,
        "questão",
        "questões",
      )}${total} em ${where}. Antes de simulado novo, só questões desse ponto.`,
      citations: [
        {
          field: "recentErrors[0]",
          label: "Erros no mesmo ponto",
          value: `${repeated.count}${total} em ${where}`,
        },
      ],
    };
  }

  if ((data.daysWithoutStudy ?? 0) >= 2) {
    return {
      text: `Faz ${plural(
        data.daysWithoutStudy!,
        "dia",
        "dias",
      )} sem estudar. Sua fila tem ${plural(
        data.pendingRevisions ?? 0,
        "revisão",
        "revisões",
      )} esperando.`,
      citations: [
        {
          field: "daysWithoutStudy",
          label: "Dias sem estudar",
          value: String(data.daysWithoutStudy),
        },
        {
          field: "pendingRevisions",
          label: "Revisões pendentes",
          value: String(data.pendingRevisions ?? 0),
        },
      ],
    };
  }

  if (data.accuracy != null && (data.questionsResolved ?? 0) > 0) {
    return {
      text: `Seu acerto está em ${data.accuracy}% nas últimas ${plural(
        data.questionsResolved!,
        "questão",
        "questões",
      )}.`,
      citations: [
        {
          field: "accuracy",
          label: "Acerto geral",
          value: `${data.accuracy}%`,
        },
        {
          field: "questionsResolved",
          label: "Questões resolvidas",
          value: String(data.questionsResolved),
        },
      ],
    };
  }

  if (data.daysToExam != null && data.daysToExam >= 0) {
    return {
      text: `Faltam ${plural(
        data.daysToExam,
        "dia",
        "dias",
      )} para a prova mais próxima.`,
      citations: [
        {
          field: "daysToExam",
          label: "Dias até a prova",
          value: String(data.daysToExam),
        },
      ],
    };
  }

  return null;
}

/**
 * Teto de recados proativos por dia: 1 a 8, padrão 4.
 *
 * Uma regra só para o perfil, a política, o agendador e o prompt: qualquer
 * valor estranho (texto, negativo, 99) cai no padrão em vez de virar silêncio.
 */
export function clampMentorDailyCap(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 4;
  return Math.max(1, Math.min(8, Math.round(parsed)));
}

/**
 * Veredito final. Sem janela de horário em nenhum caminho: 3h da manhã com
 * novidade real é entregue igual a 15h.
 */
export function decideMentorDelivery(
  candidate: { text: string; kind?: MentorRecadoKind } | null,
  ctx: MentorPolicyContext,
): MentorPolicyVerdict {
  const contextHash = computeContextHash(ctx);
  const now = ctx.now ?? Date.now();
  const recentTexts = ctx.recentTexts ?? [];
  const cap = clampMentorDailyCap(ctx.dailyCap);
  const delivered = Math.max(0, ctx.deliveredToday ?? 0);

  const silence = (skipReason: MentorSkipReason): MentorPolicyVerdict => ({
    action: "silence",
    skipReason,
    evidence: [],
    citations: [],
    contextHash,
  });

  if (delivered >= cap) return silence("teto_atingido");
  if (ctx.lastDeliveredContextHash === contextHash)
    return silence("sem_novidade");

  const tryText = (
    text: string,
    kind: MentorRecadoKind | undefined,
    usedTemplate: boolean,
  ): MentorPolicyVerdict | null => {
    const specificity = assertIsSpecific(text, ctx);
    if (!specificity.ok) return null;
    if (isRecentRepeat(text, recentTexts, now)) return null;
    return {
      action: "deliver",
      text: text.trim(),
      kind,
      evidence: specificity.evidence,
      citations: specificity.citations,
      textHash: stableHash(normalizedText(text).trim()),
      contextHash,
      usedTemplate,
    };
  };

  if (candidate?.text) {
    const verdict = tryText(candidate.text, candidate.kind, false);
    if (verdict) return verdict;
  }

  const template = buildTemplate(ctx);
  if (template) {
    const verdict = tryText(template.text, candidate?.kind ?? "briefing", true);
    if (verdict) return verdict;
  }

  if (candidate?.text) {
    const specificity = assertIsSpecific(candidate.text, ctx);
    if (specificity.reason === "cliche") return silence("cliche");
    if (isRecentRepeat(candidate.text, recentTexts, now))
      return silence("repetido_14d");
    if (specificity.reason === "vazio") return silence("vazio");
  }

  return silence("sem_dado_verificavel");
}

/** Linhas curtas de fato para o prompt da IA (evita prompt gigante). */
export function factsToPolicyFacts(
  facts: Array<{
    kind: string;
    key: string;
    value: string;
    confidence?: number;
  }>,
  limit = 12,
): MentorFactLite[] {
  return facts
    .filter((fact) => fact.value)
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
    .slice(0, limit)
    .map((fact) => ({
      kind: fact.kind,
      key: fact.key,
      value: fact.value,
      confidence: fact.confidence,
    }));
}
