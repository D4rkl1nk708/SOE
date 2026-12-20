/**
 * Política do Mentor proativo — regras puras (sem I/O, sem IA, sem storage).
 *
 * Decide se um recado pode ser entregue ao aluno. Duas coisas mandam aqui:
 *
 * 1. Conteúdo, nunca horário nem quantidade. Não existe janela de
 *    impedimento, silêncio noturno, cooldown nem teto padrão: o Mentor
 *    fala a hora que quiser e quanto quiser (decisão do dono). Quem cala
 *    é o dono: a pausa explícita de 1, 7 ou 30 dias mora aqui, e um teto
 *    diário só vale se ele mesmo configurar um número no perfil.
 *    Novidade/fingerprint é registro e medição, não portão: o mesmo fato
 *    pode voltar; só texto idêntico repetido no mesmo ciclo é deduplicado
 *    (ver `cycleTexts`).
 * 2. Especificidade. Recado sem dado verificável do aluno é descartado, e
 *    número que não existe no contexto também (fato inventado pela IA).
 */

import { addLocalDays, localDayISO } from "./localDay";
import { findInventedVocatives, mentorAddressFromFacts } from "./mentorMemory";

export type MentorSkipReason =
  | "vazio"
  | "teto_atingido"
  | "sem_novidade"
  | "repetido_14d"
  | "sem_dado_verificavel"
  | "cliche"
  | "sem_ancora"
  | "duas_perguntas"
  | "muitos_numeros"
  | "promessa"
  | "fato_colado"
  | "pergunta_em_relatorio"
  | "total_sem_recorte"
  | "pausado_ate";

/**
 * Formato do recado. `relatorio` exige número verificado (comportamento de
 * sempre); `conversa` exige âncora verificada e aceita no máximo um número.
 * Quem decide é o plano da semana, nunca o texto que a IA devolveu.
 */
export type MentorRecadoFormato = "relatorio" | "conversa";

export type MentorRecadoKind =
  | "briefing"
  | "revisao"
  | "padrao_de_erro"
  | "platô"
  | "meta"
  | "retomada"
  | "conversa";

export interface MentorPolicyData {
  /** Revisões que vencem hoje (ou já venceram) — definição única de pendente. */
  pendingRevisions?: number;
  /**
   * Total real de revisões que vencem amanhã. A fila (`revisionQueue`) é
   * cortada por cota, então a contagem do sinal revisao_vencendo vem
   * daqui quando presente — com backlog de milhares, a fila sozinha
   * subcontaria (ou, antes da cota reservada, nem trazia o amanhã).
   */
  revisionDueTomorrow?: number;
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
  /** Tempo de estudo por matéria, para validar "40 minutos de X". */
  minutesByDiscipline?: Array<{ name: string; minutes: number }>;
  /** Redações/subjetivas entregues (rotação de assunto). */
  essays?: number;
  redacaoTraining?: {
    count: number;
    daysSinceLast?: number;
    lastScore?: number;
    weakestCriterion?: string;
  };
  /** Fila de revisões com atraso/vencimento por tópico (sinais v2). */
  revisionQueue?: Array<{
    topic?: string;
    discipline?: string;
    topicId?: number;
    overdueDays?: number;
    dueInDays?: number;
  }>;
  /** Padrão de erros agrupado por tópico, contagem real (sinais v2). */
  errorPattern?: Array<{
    topic?: string;
    discipline?: string;
    topicId?: number;
    count?: number;
    total?: number;
  }>;
  /** Sequência de estudo derivada de atividade real (sinal de risco v2). */
  streak?: { current: number; studiedToday: boolean };
  /** Último dia local com estudo real (guard nativo do disparo). */
  lastStudyDay?: string | null;
  /** Re-testes do caderno de erros vencidos (sinal erro_reteste). */
  errorRetests?: {
    due: number;
    topic?: string;
    discipline?: string;
    topicId?: number;
    errorId?: number;
    overdueDays?: number;
  };
  /** Último simulado concluído com respostas (contexto completo do Mentor). */
  mockExam?: {
    name?: string;
    date?: string;
    scorePct: number;
    cutoffPct?: number;
    weakestDiscipline?: string;
    weakestAccuracy?: number;
  };
  /** Treino de discursiva/redação (contexto completo do Mentor). */
  essayTraining?: {
    count: number;
    daysSinceLast?: number;
    trendDelta?: number;
    lastScore?: number;
    weakestCriterion?: string;
    editalHasDiscursiva?: boolean;
  };
  /**
   * Lote viável de revisão de hoje (prioritizeReviews, cap do aluno):
   * é o fato acionável do sinal revisao_vencida. O total bruto da fila
   * (pendingRevisions) é só contexto interno, nunca a manchete.
   */
  revisionBatch?: {
    batchToday: number;
    dueTopics?: number;
    topTopics?: string[];
    topTopic?: string;
    topTopicId?: number;
    cap?: number;
  };
  /** Cap diário de revisão configurado (fila do dia); padrão 25. */
  revisionDailyCap?: number;
  /**
   * Simulado em branco/abandonado: fato honesto próprio, não entra em
   * média. `abandoned` = começou e não concluiu; em branco = entregou
   * sem responder. Ausente = nenhum registro assim conhecido.
   */
  mockAbandoned?: {
    name?: string;
    date?: string;
    blank?: number;
    totalQuestions?: number;
    daysSince?: number;
    abandoned?: boolean;
  };
  /**
   * Prova/edital cadastrados? `false` é fato conhecido (ausência vira
   * recado acionável); ausente = desconhecido, e desconhecido não fala.
   */
  examRegistered?: boolean;
  editalRegistered?: boolean;
  /** Cobertura do edital ativo (contexto completo do Mentor). */
  editalCoverage?: {
    coveragePercent: number;
    rows: number;
    rowsLinked: number;
    emptyBlock?: string;
    topPriority?: string;
  };
}

/**
 * Simulado abaixo da meta/corte, bloco fraco dentro dele, ou simulado
 * em branco/abandonado. O em branco não entra em média nenhuma, mas é
 * fato: silêncio sobre ele escondia o abandono (base real: simulado em
 * branco e nenhum sinal).
 */
export function mentorMockSignalApplies(data: MentorPolicyData = {}): boolean {
  if (data.mockAbandoned) return true;
  const mock = data.mockExam;
  if (!mock) return false;
  if (mock.cutoffPct != null && mock.scorePct < mock.cutoffPct) return true;
  return Boolean(
    mock.weakestDiscipline &&
    mock.weakestAccuracy != null &&
    mock.weakestAccuracy <= 50,
  );
}

/**
 * Discursiva sem treino recente, ou nota em queda. Quem JÁ treinou e
 * parou fala pelo histórico, sem exigir prova/edital cadastrados (base
 * real: ~70 dias parada, sem prova, e o gate calava). Quem nunca
 * treinou só é cobrado com relevância conhecida (edital com discursiva
 * ou prova perto): sem isso, "nunca treinou" pode nem ser do concurso.
 */
export function mentorEssaySignalApplies(data: MentorPolicyData = {}): boolean {
  const essay = data.essayTraining;
  if (!essay) return false;
  if (essay.trendDelta != null && essay.trendDelta <= -0.5) return true;
  if (essay.count > 0) return (essay.daysSinceLast ?? 0) >= 14;
  const relevant =
    essay.editalHasDiscursiva ||
    (data.daysToExam != null && data.daysToExam >= 0 && data.daysToExam <= 90);
  return Boolean(relevant);
}

/**
 * Cobertura do edital baixa. A data da prova muda a força, não a
 * existência do fato: cobertura baixa sem data cadastrada continua
 * sendo cobertura baixa (antes calava sem daysToExam).
 */
export function mentorEditalSignalApplies(
  data: MentorPolicyData = {},
): boolean {
  const edital = data.editalCoverage;
  if (!edital) return false;
  if (data.daysToExam != null && data.daysToExam < 0) return false;
  return edital.coveragePercent < 60;
}

/**
 * Ausência de prova e/ou edital cadastrados é fato acionável quando o
 * aluno já tem estudo registrado. Só fala com ausência CONHECIDA
 * (false explícito do builder); campo ausente é desconhecido e cala.
 */
export function mentorSemProvaEditalApplies(
  data: MentorPolicyData = {},
): boolean {
  const missingExam = data.examRegistered === false;
  const missingEdital = data.editalRegistered === false;
  if (!missingExam && !missingEdital) return false;
  const hasStudy =
    (data.pendingRevisions ?? 0) > 0 ||
    (data.questionsResolved ?? 0) > 0 ||
    (data.essays ?? 0) > 0 ||
    (data.minutesByDiscipline ?? []).some((row) => (row.minutes ?? 0) > 0) ||
    Boolean(data.mockExam || data.mockAbandoned || data.essayTraining?.count);
  return hasStudy;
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
  /**
   * Teto diário SOMENTE se o aluno configurou um número explicitamente.
   * Ausente, 0 ou infinito = sem limite (padrão).
   */
  dailyCap?: number;
  /** Quantos recados proativos já saíram hoje (dia local do aluno). */
  deliveredToday?: number;
  /** contextHash do último recado entregue (registro/medição, não cala). */
  lastDeliveredContextHash?: string | null;
  /** Textos recentes já entregues (registro/medição, não cala). */
  recentTexts?: string[];
  /**
   * Textos já entregues NESTE ciclo de decisão: texto idêntico em rajada
   * no mesmo ciclo é deduplicado. Fora do ciclo, repetir é permitido —
   * não há janela temporal de anti-repetição.
   */
  cycleTexts?: string[];
  /** Números que o chamador libera explicitamente (ex.: teto, hora). */
  allowedNumbers?: number[];
  /**
   * Sal do plano da semana (6.10.2): `intent|dia`. Cada recado planejado para
   * dias diferentes é uma fotografia diferente, então não conta como repetição
   * do mesmo contexto. Sem sal, o comportamento é o de sempre.
   */
  contextSalt?: string;
  /** Formato decidido pelo plano da semana. Padrão: relatorio. */
  formato?: MentorRecadoFormato;
  /**
   * Textos determinísticos do assunto, tentados antes do template genérico.
   * A ordem manda: primeiro o formato pedido, depois o outro.
   */
  fallbacks?: Array<{ text: string; formato?: MentorRecadoFormato }>;
  /**
   * Intent nomeado deste recado. Com intent, o template genérico de
   * calendário NUNCA substitui o assunto: fallback é o fato do sinal
   * (fallbacks) ou silêncio com motivo — nunca outro assunto disfarçado.
   */
  intent?: string;
  /**
   * Números do próprio fato do sinal (extra/v2): não estouram o teto de
   * números do formato e contam como evidência do fato citado.
   */
  factNumbers?: number[];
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
  /** Sempre preenchido quando action === "deliver". */
  formato?: MentorRecadoFormato;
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

/** Promessa de resultado, quebrada em qualquer formato (decisão do CTO). */
const PROMISE_PATTERNS: RegExp[] = [
  /\baprovad[oa]s?\b/gi,
  /\baprova[cç][aã]o\b/gi,
  /\bvai passar\b/gi,
  /\bgarantid[oa]s?\b/gi,
  /\bpode confiar\b/gi,
  /\bcom esse m[ée]todo\b/gi,
  /\b(?:semana|m[êe]s) que vem voc[êe]/gi,
  /\bem \d+ (?:semanas?|meses?) voc[êe]\b/gi,
  /\bem (?:[a-zà-ú]+ ){0,2}(?:semanas?|meses?) voc[êe]/gi,
  // Prazo de resultado sem "você": "Em 3 semanas isso vira rotina".
  /\bem (?:\d+|uma?|duas?|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez) (?:dias?|semanas?|meses?)\b[^.!?]{0,40}?\b(?:vira|viram|sobe|sobem|melhora|melhoram|domina|dominam|resolve|resolvem)\b/gi,
  /\bvoc[êe] (?:vai )?fechar? (?:isso|essa|esse|a prova)\b/gi,
  /\bnota (?:alta|boa|maior|excelente)\b/gi,
  /\bvoc[êe] vai (?:bem|arrasar|dominar|passar)\b/gi,
  /\bdomina(r)? (?:isso|essa mat[ée]ria|a mat[ée]ria)\b/gi,
];

/** Frases de promessa encontradas no texto. */
export function findPromises(text: string): string[] {
  if (!text) return [];
  const hits: string[] = [];
  for (const pattern of PROMISE_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) hits.push(match[0]);
  }
  return Array.from(new Set(hits));
}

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

export type MentorContextClass = "nome" | "dado" | "metadata";

export interface MentorContextNumber {
  /** Caminho completo, ex.: `weakDisciplines[0].accuracy`. */
  path: string;
  /** Chave da folha, ex.: `accuracy`. */
  key: string;
  value: number;
}

export interface MentorContextClassification {
  /** Nomes do aluno, usados para mascarar texto e citação. */
  nomes: string[];
  /** Números que são dado do aluno, com o caminho de onde vieram. */
  numerosDeDado: MentorContextNumber[];
  /** Caminhos de metadata/ordinal: nunca autorizam número. */
  chavesDeMetadata: string[];
}

const MENTOR_NAME_KEYS = [
  "name",
  "topic",
  "discipline",
  "title",
  "label",
  "subject",
];

function normalizedKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function classifyMentorKey(key: string): MentorContextClass {
  if (!key) return "dado";
  const snake = normalizedKey(key);
  if (MENTOR_NAME_KEYS.includes(snake) || snake.endsWith("_name")) {
    return "nome";
  }
  // Ordinal/identificador não é resultado do aluno: `revisionNumber: 8`
  // não pode autorizar "você errou 8", nem "8 revisões".
  if (snake === "revision_number" || isIdentifierField(key)) {
    return "metadata";
  }
  return "dado";
}

/**
 * Uma travessia só, três classes. Substitui as listas separadas de nome,
 * permissão e máscara: quem adicionar um container novo no contexto não
 * precisa lembrar de dois lugares.
 */
function classifyMentorContext(
  ctx: MentorPolicyContext,
): MentorContextClassification {
  const nomes: string[] = [];
  const numerosDeDado: MentorContextNumber[] = [];
  const chavesDeMetadata: string[] = [];

  const collectNameStrings = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.trim()) nomes.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectNameStrings(item);
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const item of Object.values(value as Record<string, unknown>)) {
        collectNameStrings(item);
      }
    }
  };

  const walk = (value: unknown, path: string, key: string): void => {
    if (value == null) return;
    const kind = classifyMentorKey(key);

    if (kind === "metadata") {
      if (path) chavesDeMetadata.push(path);
      return;
    }
    if (kind === "nome") {
      collectNameStrings(value);
      return;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      numerosDeDado.push({
        path,
        key,
        value: Math.abs(Math.round(value)),
      });
      return;
    }
    if (typeof value === "string") {
      for (const number of extractNumbers(value)) {
        numerosDeDado.push({ path, key, value: number });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(item, `${path}[${index}]`, key);
      });
      return;
    }
    if (typeof value === "object") {
      for (const [childKey, item] of Object.entries(
        value as Record<string, unknown>,
      )) {
        walk(item, path ? `${path}.${childKey}` : childKey, childKey);
      }
    }
  };

  walk(ctx.data ?? {}, "", "");

  // A contagem de revisões de hoje é dado (o ordinal `revisionNumber` não é).
  const todayCount = ctx.data.todayRevisions?.length ?? 0;
  if (todayCount > 0) {
    numerosDeDado.push({
      path: "todayRevisions.length",
      key: "length",
      value: todayCount,
    });
  }

  // Fato é a palavra do aluno: entra como nome para máscara, mas só autoriza
  // número quando a frase cita o fato (tratado em `assertIsSpecific`).
  for (const fact of ctx.facts ?? []) {
    if (fact.value?.trim()) nomes.push(fact.value);
  }

  return { nomes, numerosDeDado, chavesDeMetadata };
}

/** Números que o recado pode citar: só os que existem nos dados do aluno. */
export function allowedNumbersFromContext(
  ctx: MentorPolicyContext,
): Set<number> {
  const allowed = new Set<number>();
  for (const entry of classifyMentorContext(ctx).numerosDeDado) {
    allowed.add(entry.value);
  }

  // Dia, mês e ano correntes NÃO são dado do aluno: antes, "faltam 8 dias" no
  // dia 8 passava como verificado mesmo com a prova a 21 dias.
  if (ctx.dailyCap != null) allowed.add(Math.round(ctx.dailyCap));
  if (ctx.deliveredToday != null) allowed.add(Math.round(ctx.deliveredToday));
  for (const extra of ctx.allowedNumbers ?? []) {
    if (Number.isFinite(extra)) allowed.add(Math.abs(Math.round(extra)));
  }
  // 6.10.2: nada de liberar 1 e 2 "porque aparecem sempre". Um número só vale
  // se existir no contexto (era a fresta do QA: "faltam 2 dias" com 21 reais).
  return allowed;
}

/** Números citados no texto (inclui % e decimais arredondados). */
/**
 * Lê um token numérico do texto. Ponto separa milhar ("8.112" -> 8112) e
 * vírgula separa decimal ("8,5" -> 8.5). Antes tudo passava por
 * `Number` + `Math.round`, então "8.112" virava 8 e "8,5" virava 9, e os dois
 * fabricavam citação (QA 6.10.13, R6b; CTO 6.10.13: nome de norma com ponto é
 * caminho quente no SOE).
 */
function parseNumberToken(token: string): number | null {
  const isThousands = /^\d{1,3}(?:\.\d{3})+$/.test(token);
  let normalized = token;
  if (isThousands) {
    normalized = token.replace(/\./g, "");
  } else if (token.includes(",") && token.includes(".")) {
    // "1.234,56": ponto é milhar, vírgula é decimal.
    normalized = token.replace(/\./g, "").replace(",", ".");
  } else {
    normalized = token.replace(",", ".");
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

export function extractNumbers(text: string): number[] {
  if (!text) return [];
  const found: number[] = [];
  for (const match of text.match(/\d+(?:[.,]\d+)*/g) ?? []) {
    const value = parseNumberToken(match);
    if (value != null) found.push(value);
  }
  return found;
}

function contextNames(ctx: MentorPolicyContext): string[] {
  return classifyMentorContext(ctx).nomes.filter(
    (name) => name.trim().length > 2,
  );
}

/**
 * Permissão por proveniência: só entram os números de dado dos campos que a
 * frase realmente citou. `accuracy: 8` autoriza "8% de acerto", nunca
 * "você errou 8". Metadata e nome ficam de fora em qualquer profundidade.
 */
function allowedNumbersForCitations(
  citations: MentorCitation[],
  ctx: MentorPolicyContext,
  classification: MentorContextClassification,
): Set<number> {
  const allowed = new Set<number>();
  for (const citation of citations) {
    for (const entry of classification.numerosDeDado) {
      if (
        entry.path === citation.field ||
        entry.path.startsWith(`${citation.field}.`)
      ) {
        allowed.add(entry.value);
      }
    }
    const factIndex = /^facts\[(\d+)\]$/.exec(citation.field);
    if (factIndex) {
      const fact = ctx.facts?.[Number(factIndex[1])];
      if (fact?.value) {
        for (const number of extractNumbers(fact.value)) allowed.add(number);
      }
    }
  }
  if (ctx.dailyCap != null) allowed.add(Math.round(ctx.dailyCap));
  if (ctx.deliveredToday != null) allowed.add(Math.round(ctx.deliveredToday));
  for (const extra of ctx.allowedNumbers ?? []) {
    if (Number.isFinite(extra)) allowed.add(Math.abs(Math.round(extra)));
  }
  // Números do próprio fato do sinal são dado verificável (lote de hoje,
  // dias do fato): citá-los não é número inventado.
  for (const extra of ctx.factNumbers ?? []) {
    if (Number.isFinite(extra)) allowed.add(Math.abs(Math.round(extra)));
  }
  const batch = ctx.data?.revisionBatch;
  if (
    !batch &&
    ctx.intent === "revisao_vencida" &&
    (ctx.data?.pendingRevisions ?? 0) > 0
  ) {
    const cap = ctx.data?.revisionDailyCap ?? 25;
    allowed.add(
      Math.min(ctx.data!.pendingRevisions!, cap > 0 ? cap : 25),
    );
  }
  if (batch) {
    for (const value of [batch.batchToday, batch.dueTopics, batch.cap]) {
      if (value != null && Number.isFinite(value))
        allowed.add(Math.abs(Math.round(value)));
    }
  }
  return allowed;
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
  const address = mentorAddressFromFacts(ctx.facts ?? []);
  const hits: string[] = [];
  for (const pattern of CLICHE_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const span = normalizedText(match[0]);
      if (address && normalizedText(address) === span) continue;
      const insideName = names.some((name) =>
        normalizedText(name).includes(span),
      );
      if (!insideName) hits.push(match[0]);
    }
  }
  // Vocativo inventado não passa no recado, mesmo com dado verificável ao
  // lado; a única isenção é a forma que o aluno pediu explicitamente.
  hits.push(...findInventedVocatives(text, address));
  return Array.from(new Set(hits));
}

/**
 * Números escritos por extenso que contam como quantidade.
 *
 * "um/uma" fica de fora: quase sempre é artigo ("um bom dia"), e tratá-lo como
 * número produziria falso positivo. De "dois" para cima vale, inclusive
 * centenas, mil e milhão, porque "oitocentas questões" era a fresta do QA.
 */
const SPELLED_NUMBERS: Array<[RegExp, number]> = [
  [/\b(?:dois|duas)\b/gi, 2],
  [/\btr[eê]s\b/gi, 3],
  [/\bquatro\b/gi, 4],
  [/\bcinco\b/gi, 5],
  [/\bseis\b/gi, 6],
  [/\bsete\b/gi, 7],
  [/\boito\b/gi, 8],
  [/\bnove\b/gi, 9],
  [/\bdez\b/gi, 10],
  [/\bonze\b/gi, 11],
  [/\bdoze\b/gi, 12],
  [/\btreze\b/gi, 13],
  [/\bquatorze\b|\bcatorze\b/gi, 14],
  [/\bquinze\b/gi, 15],
  [/\bdezesseis\b|\bdezasseis\b/gi, 16],
  [/\bdezessete\b|\bdezassete\b/gi, 17],
  [/\bdezoito\b/gi, 18],
  [/\bdezenove\b/gi, 19],
  [/\bvinte\b/gi, 20],
  [/\btrinta\b/gi, 30],
  [/\bquarenta\b/gi, 40],
  [/\bcinquenta\b/gi, 50],
  [/\bsessenta\b/gi, 60],
  [/\bsetenta\b/gi, 70],
  [/\boitenta\b/gi, 80],
  [/\bnoventa\b/gi, 90],
  [/\bcem\b|\bcento\b/gi, 100],
  [/\bduzentos\b|\bduzentas\b/gi, 200],
  [/\btrezentos\b|\btrezentas\b/gi, 300],
  [/\bquatrocentos\b|\bquatrocentas\b/gi, 400],
  [/\bquinhentos\b|\bquinhentas\b/gi, 500],
  [/\bseiscentos\b|\bseiscentas\b/gi, 600],
  [/\bsetecentos\b|\bsetecentas\b/gi, 700],
  [/\boitocentos\b|\boitocentas\b/gi, 800],
  [/\bnovecentos\b|\bnovecentas\b/gi, 900],
  [/\bmil\b/gi, 1000],
  [/\bmilh(?:ão|ao)\b|\bmilh(?:ões|oes)\b/gi, 1_000_000],
];

/** Números escritos por extenso encontrados no texto. */
export function extractSpelledNumbers(text: string): number[] {
  if (!text) return [];
  const found: number[] = [];
  for (const [pattern, value] of SPELLED_NUMBERS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    while (regex.exec(text) !== null) found.push(value);
  }
  return found;
}

/** Palavra por extenso de 1 a 20, para casar texto com dado do contexto. */
const SPELLED_WORDS: Record<number, string[]> = {
  1: ["um", "uma"],
  2: ["dois", "duas"],
  3: ["três", "tres"],
  4: ["quatro"],
  5: ["cinco"],
  6: ["seis"],
  7: ["sete"],
  8: ["oito"],
  9: ["nove"],
  10: ["dez"],
  11: ["onze"],
  12: ["doze"],
  13: ["treze"],
  14: ["quatorze", "catorze"],
  15: ["quinze"],
  16: ["dezesseis", "dezasseis"],
  17: ["dezessete", "dezassete"],
  18: ["dezoito"],
  19: ["dezenove"],
  20: ["vinte"],
};

function spelledNeedles(value: number): string[] {
  return SPELLED_WORDS[Math.round(value)] ?? [];
}

/**
 * Extenso preso à unidade: "seis" sozinho não cita "6 redação(ões)".
 * Só vale quando a palavra vem junto da unidade ("seis redações").
 * QA 6.10.13, R1: "Ainda faltam seis." citava redação sem citar redação.
 */
function spelledUnitNeedles(value: number, unitNeedle: string): string[] {
  return spelledNeedles(value).map((word) => `${word} ${unitNeedle}`);
}

/**
 * A contagem de revisões de hoje só é citável quando a frase liga o número a
 * revisões. "Hoje" sozinho não basta: "Você errou 8 hoje" não fala de revisão.
 * `entram` é genérico; só vale com revisão ou disciplina do dia na mesma frase.
 */
function citesRevisionCountToday(
  text: string,
  count: number,
  ctx: MentorPolicyContext,
): boolean {
  const haystack = normalizedText(text ?? "").replace(
    /\d{1,3}(?:\.\d{3})+/g,
    (group) => group.replace(/\./g, ""),
  );
  const words = [String(Math.round(count)), ...spelledNeedles(count)]
    .map(normalizedText)
    .filter(Boolean);
  if (words.length === 0) return false;
  const numberPattern = words.join("|");
  const revision = "revis(?:ao|oes)";
  const filler = "(?:(?:umas?|uns?|cerca de|aproximadamente)\\s+)?";
  const direct = new RegExp(`\\b(?:${numberPattern})\\s+${revision}\\b`, "i");
  const reverse = new RegExp(
    `\\b${revision}\\b\\s*(?:de hoje\\s*)?[:=-]\\s*(?:${numberPattern})\\b`,
    "i",
  );
  const verb = new RegExp(
    `\\b(?:cabem|restam|faltam)\\s+${filler}(?:${numberPattern})\\s+(?:${revision}\\s+)?hoje\\b`,
    "i",
  );
  const verbAfterToday = new RegExp(
    `\\bhoje\\b[^.!?]{0,25}?\\b(?:cabem|restam|faltam)\\b\\s+${filler}(?:${numberPattern})\\b`,
    "i",
  );
  if (
    direct.test(haystack) ||
    reverse.test(haystack) ||
    verb.test(haystack) ||
    verbAfterToday.test(haystack)
  ) {
    return true;
  }

  const entram = new RegExp(
    `\\bentram\\s+${filler}(?:${numberPattern})\\b`,
    "i",
  );
  const entramAfterToday = new RegExp(
    `\\bhoje\\b[^.!?]{0,25}?\\bentram\\b\\s+${filler}(?:${numberPattern})\\b`,
    "i",
  );
  const todayNames = (ctx.data?.todayRevisions ?? [])
    .flatMap((revision) => [revision.discipline, revision.topic])
    .filter((name): name is string => Boolean(name && name.trim()))
    .map((name) => normalizedText(name));
  return haystack.split(/[.!?]+/).some((sentence) => {
    if (!entram.test(sentence) && !entramAfterToday.test(sentence))
      return false;
    return /\brevis(?:ao|oes)\b/.test(sentence)
      ? true
      : todayNames.some((name) => sentence.includes(name));
  });
}

interface MentorUnitRule {
  unit: string;
  /** Número imediatamente antes da unidade ("8 dias", "40 %"). */
  pattern: RegExp;
  /** Campos que podem legitimamente carregar aquele número. */
  values: (data: MentorPolicyData) => number[];
}

const MENTOR_UNIT_RULES: MentorUnitRule[] = [
  {
    unit: "questões",
    pattern: /(\d+)\s*(?:quest(?:õ|o)es?|questao)\b/gi,
    values: (data) => [
      ...(data.questionsResolved != null ? [data.questionsResolved] : []),
      ...(data.weakDisciplines ?? []).flatMap((w) =>
        w.questionsResolved != null ? [w.questionsResolved] : [],
      ),
      // `count` é "errou N questões neste ponto"; `total` é o tamanho da série.
      ...(data.recentErrors ?? []).flatMap((e) =>
        [e.count, e.total].filter((n): n is number => n != null),
      ),
    ],
  },
  {
    unit: "dias",
    pattern: /(\d+)\s*dias?\b/gi,
    values: (data) => [
      ...(data.daysWithoutStudy != null ? [data.daysWithoutStudy] : []),
      ...(data.daysToExam != null ? [data.daysToExam] : []),
      ...(data.essayTraining?.daysSinceLast != null
        ? [data.essayTraining.daysSinceLast]
        : []),
    ],
  },
  {
    unit: "%",
    pattern: /(\d+(?:[.,]\d+)?)\s*%/g,
    values: (data) => [
      ...(data.accuracy != null ? [data.accuracy] : []),
      ...(data.weakDisciplines ?? []).flatMap((w) =>
        w.accuracy != null ? [w.accuracy] : [],
      ),
      ...(data.mockExam
        ? [
            data.mockExam.scorePct,
            ...(data.mockExam.cutoffPct != null
              ? [data.mockExam.cutoffPct]
              : []),
            ...(data.mockExam.weakestAccuracy != null
              ? [data.mockExam.weakestAccuracy]
              : []),
          ]
        : []),
      ...(data.editalCoverage ? [data.editalCoverage.coveragePercent] : []),
    ],
  },
  {
    unit: "minutos",
    pattern: /(\d+)\s*(?:minutos?|min)\b/gi,
    values: (data) =>
      (data.minutesByDiscipline ?? []).map((row) => row.minutes),
  },
  {
    unit: "revisões",
    pattern: /(\d+)\s*revis(?:õ|o)es?\b/gi,
    values: (data) => [
      ...(data.pendingRevisions != null ? [data.pendingRevisions] : []),
      ...(data.todayRevisions?.length ? [data.todayRevisions.length] : []),
      // Lote de hoje também é contagem de revisões verificável.
      ...(data.revisionBatch?.batchToday != null
        ? [data.revisionBatch.batchToday]
        : data.pendingRevisions != null
          ? [
              Math.min(
                data.pendingRevisions,
                data.revisionDailyCap && data.revisionDailyCap > 0
                  ? data.revisionDailyCap
                  : 25,
              ),
            ]
          : []),
    ],
  },
  {
    unit: "erros",
    pattern: /(\d+)\s*erros?\b/gi,
    values: (data) =>
      (data.recentErrors ?? []).flatMap((e) =>
        [e.count, e.total].filter((n): n is number => n != null),
      ),
  },
];

/** Fato só com dígito não é frase e não prova nada, nem a si mesmo. */
function factValueHasLetter(value: string): boolean {
  return /\p{L}/u.test(value);
}

/** Citação de fato por palavra inteira: "Lei 8" não casa dentro de "Lei 80". */
function factValueCitedInText(value: string, text: string): boolean {
  if (!factValueHasLetter(value)) return false;
  const haystack = normalizedText(text ?? "");
  const needle = normalizedText(value).trim();
  if (!haystack || !needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=[^a-z0-9]|$)`).test(haystack);
}

/** Números de fatos que a frase cita, opcionalmente presos a uma unidade. */
function citedFactNumbers(
  ctx: MentorPolicyContext,
  text: string,
  unit?: string,
): number[] {
  if (!text) return [];
  const wantedUnit = unit ? normalizedText(unit) : null;
  const numbers: number[] = [];
  for (const fact of ctx.facts ?? []) {
    const value = fact.value?.trim();
    if (!value) continue;
    if (!factValueCitedInText(value, text)) continue;
    const normalized = normalizedText(value);
    if (wantedUnit && !normalized.includes(wantedUnit)) continue;
    numbers.push(...extractNumbers(value));
  }
  return numbers;
}

/**
 * Valida número **por campo** quando o texto associa número a unidade.
 *
 * Antes a checagem era por conjunto: "5% de acerto" passava se existisse um 5
 * em qualquer canto (dias parado, por exemplo). Agora "5%" só vale se o acerto
 * real for 5; "8 dias" só vale se houver 8 dias em dias parado ou até a prova.
 */
export function assertNumberUnits(
  text: string,
  ctx: MentorPolicyContext,
): Array<{ number: number; unit: string }> {
  if (!text) return [];
  // "8.970" é milhar, não decimal: sem isso a unidade casava só com "970".
  const normalizedThousands = text.replace(/\d{1,3}(?:\.\d{3})+/g, (group) =>
    group.replace(/\./g, ""),
  );
  const data = ctx.data ?? {};
  const mismatches: Array<{ number: number; unit: string }> = [];
  for (const rule of MENTOR_UNIT_RULES) {
    const allowed = new Set([
      ...rule
        .values(data)
        .filter((value) => Number.isFinite(value))
        .map((value) => Math.round(value)),
      ...citedFactNumbers(ctx, text, rule.unit),
      // Números do fato do sinal já vêm com a unidade certa do gerador.
      ...(ctx.factNumbers ?? [])
        .filter((value) => Number.isFinite(value))
        .map((value) => Math.abs(Math.round(value))),
      ...(ctx.allowedNumbers ?? [])
        .filter((value) => Number.isFinite(value))
        .map((value) => Math.abs(Math.round(value))),
    ]);
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalizedThousands)) !== null) {
      const value = Math.round(Number(String(match[1]).replace(",", ".")));
      if (!Number.isFinite(value)) continue;
      if (!allowed.has(value))
        mismatches.push({ number: value, unit: rule.unit });
    }
  }
  return mismatches;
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

  // R6 (CTO 6.10.13): needle formado só por dígitos casa por igualdade
  // inteira contra os números do texto. Antes `includes` deixava "8970" citar
  // o "7" e o "9" de uma linha de erros, inventando origem.
  const textNumbers = new Set(extractNumbers(clean));
  const push = (
    field: string,
    label: string,
    value: string,
    needles: string[],
  ) => {
    if (!value) return;
    const hit = needles.some((needle) => {
      if (/^\d+$/.test(needle)) return textNumbers.has(Number(needle));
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
    const label = "Disciplina com acerto baixo";
    const value = parts.join(", ");
    const nameCited = discipline.name
      ? haystack.includes(normalizedText(discipline.name))
      : false;
    // Proveniência fina: nome cita a linha, acerto cita só o acerto, questões
    // só as questões. Antes "30%" citava a linha inteira e duas linhas com o
    // mesmo acerto se autorizavam (QA 6.10.13, R2).
    if (discipline.name) {
      push(`weakDisciplines[${index}]`, label, value, [discipline.name]);
    }
    if (discipline.accuracy != null) {
      push(`weakDisciplines[${index}].accuracy`, label, value, [
        `${discipline.accuracy}%`,
        `${discipline.accuracy} %`,
      ]);
    }
    if (
      discipline.questionsResolved != null &&
      (!discipline.name || nameCited)
    ) {
      push(`weakDisciplines[${index}].questionsResolved`, label, value, [
        `${discipline.questionsResolved} quest`,
        ...spelledUnitNeedles(discipline.questionsResolved, "quest"),
      ]);
    }
  });

  const errorRows = data.recentErrors ?? [];
  // Colisão: o mesmo número em mais de uma linha de erros. Sem nome da linha na
  // frase, número repetido não cita ninguém (CTO 6.10.13, R5): antes "Você
  // errou 12." citava as duas linhas e abria o total da outra.
  const errorNumberOwners = new Map<number, Set<number>>();
  errorRows.forEach((row, index) => {
    for (const value of [row.count, row.total]) {
      if (value == null || !Number.isFinite(value)) continue;
      const key = Math.abs(Math.round(value));
      const owners = errorNumberOwners.get(key) ?? new Set<number>();
      owners.add(index);
      errorNumberOwners.set(key, owners);
    }
  });
  const errorNumberCollides = (value: number): boolean =>
    (errorNumberOwners.get(Math.abs(Math.round(value)))?.size ?? 0) > 1;

  errorRows.forEach((error, index) => {
    const parts: string[] = [];
    if (error.topic) parts.push(error.topic);
    if (error.count != null) parts.push(`${error.count} erro(s)`);
    if (error.total != null) parts.push(`de ${error.total}`);
    const label = "Erros recentes";
    const value = parts.join(", ");
    const nameNeedles = [error.topic, error.discipline].filter(
      (name): name is string => !!name && name.trim().length > 0,
    );
    const nameCited = nameNeedles.some((name) =>
      haystack.includes(normalizedText(name)),
    );
    if (nameCited) {
      push(`recentErrors[${index}]`, label, value, nameNeedles);
      return;
    }
    if (error.count != null && !errorNumberCollides(error.count)) {
      push(`recentErrors[${index}].count`, label, value, [
        `${error.count}`,
        `${error.count} erro`,
      ]);
    }
    if (error.total != null && !errorNumberCollides(error.total)) {
      push(`recentErrors[${index}].total`, label, value, [`${error.total}`]);
    }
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

  const todayCount = data.todayRevisions?.length ?? 0;
  if (todayCount > 0 && citesRevisionCountToday(clean, todayCount, ctx)) {
    evidence.push(`${todayCount} revisão(ões) hoje`);
    citations.push({
      field: "todayRevisions.length",
      label: "Revisões de hoje",
      value: `${todayCount} revisão(ões) hoje`,
    });
  }

  if (data.pendingRevisions != null && data.pendingRevisions > 0) {
    push(
      "pendingRevisions",
      "Revisões pendentes",
      `${data.pendingRevisions} revisão(ões)`,
      [
        `${data.pendingRevisions} revis`,
        ...spelledUnitNeedles(data.pendingRevisions, "revis"),
      ],
    );
  }
  // Lote viável de hoje (6.10.25): citar o lote é citar dado verificável,
  // mesmo sem o total bruto. Sem plumbing, lote = min(pendentes, cap).
  if (data.pendingRevisions != null && data.pendingRevisions > 0) {
    const cap =
      data.revisionBatch?.cap ??
      data.revisionDailyCap ??
      25;
    const batchToday =
      data.revisionBatch?.batchToday ??
      Math.min(data.pendingRevisions, cap > 0 ? cap : 25);
    push(
      "revisionBatch",
      "Lote de revisões de hoje",
      `${batchToday} revisão(ões) no lote de hoje`,
      [`lote de hoje: ${batchToday} revis`],
    );
    if (data.revisionBatch?.dueTopics) {
      push(
        "revisionBatch.dueTopics",
        "Tópicos vencidos",
        `${data.revisionBatch.dueTopics} tópico(s) vencido(s)`,
        [`${data.revisionBatch.dueTopics} tópico`],
      );
    }
  }
  if (data.streak?.current != null && data.streak.current > 0) {
    push(
      "streak.current",
      "Sequência de estudo",
      `${data.streak.current} dia(s) de sequência`,
      [
        `sequência está em ${data.streak.current}`,
        `${data.streak.current} dia`,
        ...spelledUnitNeedles(data.streak.current, "dia"),
      ],
    );
  }
  if (data.daysWithoutStudy != null && data.daysWithoutStudy > 0) {
    push(
      "daysWithoutStudy",
      "Dias sem estudar",
      `${data.daysWithoutStudy} dia(s)`,
      [
        `${data.daysWithoutStudy} dia`,
        ...spelledUnitNeedles(data.daysWithoutStudy, "dia"),
      ],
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
      [
        `${data.questionsResolved} quest`,
        ...spelledUnitNeedles(data.questionsResolved, "quest"),
      ],
    );
  }
  if (data.essays != null && data.essays > 0) {
    push("essays", "Redações entregues", `${data.essays} redação(ões)`, [
      `${data.essays} reda`,
      ...spelledUnitNeedles(data.essays, "reda"),
    ]);
  }
  if (data.daysToExam != null && data.daysToExam >= 0) {
    push("daysToExam", "Dias até a prova", `${data.daysToExam} dia(s)`, [
      `${data.daysToExam} dia`,
      // Aqui o extenso solto vale: "faltam cinco" só pode ser dias até a prova
      // (B12b). Nas demais unidades o extenso precisa vir colado na unidade.
      ...spelledNeedles(data.daysToExam),
    ]);
  }

  if (data.mockExam) {
    const mock = data.mockExam;
    const value = `simulado ${mock.scorePct}%${mock.cutoffPct != null ? `, meta ${mock.cutoffPct}%` : ""}${mock.weakestDiscipline ? `, bloco fraco ${mock.weakestDiscipline}` : ""}`;
    push("mockExam", "Último simulado", value, [
      "simulado",
      `${mock.scorePct}%`,
      ...(mock.weakestDiscipline ? [mock.weakestDiscipline] : []),
    ]);
    if (mock.cutoffPct != null) {
      push("mockExam.cutoffPct", "Meta do simulado", value, [
        `${mock.cutoffPct}%`,
      ]);
    }
    if (mock.weakestAccuracy != null) {
      push("mockExam.weakestAccuracy", "Bloco fraco do simulado", value, [
        `${mock.weakestAccuracy}%`,
      ]);
    }
  }
  if (data.essayTraining) {
    const essay = data.essayTraining;
    const value = `discursiva: ${essay.count} treinos${essay.daysSinceLast != null ? `, último há ${essay.daysSinceLast} dias` : ""}${essay.weakestCriterion ? `, critério fraco ${essay.weakestCriterion}` : ""}`;
    push("essayTraining", "Discursivas", value, [
      "discursiva",
      "redação",
      ...(essay.weakestCriterion ? [essay.weakestCriterion] : []),
      ...(essay.daysSinceLast != null ? [`${essay.daysSinceLast} dia`] : []),
    ]);
  }
  if (data.editalCoverage) {
    const edital = data.editalCoverage;
    const value = `edital com cobertura de ${edital.coveragePercent}% (${edital.rowsLinked} de ${edital.rows} linhas ligadas)`;
    push("editalCoverage", "Cobertura do edital", value, [
      "edital",
      "cobertura",
      `${edital.coveragePercent}%`,
      ...(edital.emptyBlock ? [edital.emptyBlock] : []),
      ...(edital.topPriority ? [edital.topPriority] : []),
    ]);
  }

  (data.minutesByDiscipline ?? []).forEach((row, index) => {
    if (!row.name || row.minutes == null) return;
    push(
      `minutesByDiscipline[${index}]`,
      "Tempo por matéria",
      `${row.name}, ${row.minutes} minutos`,
      [`${row.minutes} minuto`, `${row.minutes} min`, row.name],
    );
  });

  (ctx.facts ?? []).forEach((fact, index) => {
    if (!fact.value) return;
    if (factValueCitedInText(fact.value, clean)) {
      evidence.push(fact.value);
      citations.push({
        field: `facts[${index}]`,
        label: `Memória (${fact.kind})`,
        value: fact.value,
      });
    }
  });

  const classification = classifyMentorContext(ctx);
  const allowed = allowedNumbersForCitations(citations, ctx, classification);
  // Guardião e orçamento usam a mesma régua: dígito dentro de nome já
  // presente no contexto não é número novo. Citar o nome continua passando.
  const unknownNumbers = numbersOutsideContextNames(clean, ctx).filter(
    (number) => !allowed.has(number),
  );
  // 6.10.2: número por extenso também conta ("oitocentas questões" não passa).
  const spelledUnknown =
    extractSpelledNumbers(clean).filter((number) => !allowed.has(number))
      .length > 0;
  // 6.10.2: número real citado na unidade errada também derruba o recado.
  const unitMismatches = assertNumberUnits(clean, ctx);

  if (spelledUnknown || unitMismatches.length > 0) {
    return {
      ok: false,
      reason: "sem_dado_verificavel",
      evidence,
      citations,
      unknownNumbers: [
        ...unknownNumbers,
        ...extractSpelledNumbers(clean).filter(
          (number) => !allowed.has(number),
        ),
        ...unitMismatches.map((mismatch) => mismatch.number),
      ],
    };
  }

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

// ─── Âncora do recado conversacional ────────────────────────────────────────

export type MentorAnchorKind = "materia" | "topico" | "fato" | "prazo";

export interface MentorAnchor {
  kind: MentorAnchorKind;
  /** De onde veio: "weakDisciplines[0]", "recentErrors[0]", "facts[2]". */
  field: string;
  label: string;
  value: string;
}

/**
 * Âncoras verificadas no texto: matéria, tópico, fato salvo e prazo.
 *
 * Número **não** é âncora de propósito: "32% de acerto" sozinho não abre uma
 * conversa, mesmo que gere citação em `assertIsSpecific` (onde o casamento é
 * por nome **ou** por percentual). A conversa precisa de um assunto real.
 */
export function mentorAnchors(
  text: string,
  ctx: MentorPolicyContext,
): MentorAnchor[] {
  const clean = (text ?? "").trim();
  if (!clean) return [];
  const haystack = normalizedText(clean);
  const anchors: MentorAnchor[] = [];
  const seen = new Set<string>();

  const add = (
    kind: MentorAnchorKind,
    field: string,
    label: string,
    value: string,
  ) => {
    if (!value) return;
    const key = `${field}|${value}`;
    if (seen.has(key)) return;
    const normalized = normalizedText(value);
    if (!normalized || !haystack.includes(normalized)) return;
    seen.add(key);
    anchors.push({ kind, field, label, value });
  };

  const data = ctx.data ?? {};
  (data.weakDisciplines ?? []).forEach((discipline, index) => {
    add(
      "materia",
      `weakDisciplines[${index}]`,
      "Disciplina com acerto baixo",
      discipline.name ?? "",
    );
  });
  (data.todayRevisions ?? []).forEach((revision, index) => {
    add(
      "materia",
      `todayRevisions[${index}].discipline`,
      "Revisão de hoje",
      revision.discipline ?? "",
    );
    add(
      "topico",
      `todayRevisions[${index}].topic`,
      "Tópico de hoje",
      revision.topic ?? "",
    );
  });
  (data.recentErrors ?? []).forEach((error, index) => {
    add(
      "topico",
      `recentErrors[${index}].topic`,
      "Erro recente",
      error.topic ?? "",
    );
    add(
      "materia",
      `recentErrors[${index}].discipline`,
      "Erro recente",
      error.discipline ?? "",
    );
  });
  (data.minutesByDiscipline ?? []).forEach((row, index) => {
    add(
      "materia",
      `minutesByDiscipline[${index}]`,
      "Tempo por matéria",
      row.name ?? "",
    );
  });
  add(
    "materia",
    "mockExam.weakestDiscipline",
    "Bloco fraco do simulado",
    data.mockExam?.weakestDiscipline ?? "",
  );
  add(
    "topico",
    "essayTraining.weakestCriterion",
    "Critério fraco da discursiva",
    data.essayTraining?.weakestCriterion ?? "",
  );
  add(
    "materia",
    "editalCoverage.emptyBlock",
    "Bloco do edital sem questões",
    data.editalCoverage?.emptyBlock ?? "",
  );
  add(
    "materia",
    "editalCoverage.topPriority",
    "Prioridade da semana no edital",
    data.editalCoverage?.topPriority ?? "",
  );
  (ctx.facts ?? []).forEach((fact, index) => {
    if (!factValueHasLetter(fact.value ?? "")) return;
    add("fato", `facts[${index}]`, `Memória (${fact.kind})`, fact.value ?? "");
  });

  if (data.daysToExam != null && data.daysToExam >= 0) {
    const days = data.daysToExam;
    const needles = [`${days} dia`, ...spelledNeedles(days)];
    if (needles.some((needle) => haystack.includes(normalizedText(needle)))) {
      const key = `daysToExam|${days}`;
      if (!seen.has(key)) {
        seen.add(key);
        anchors.push({
          kind: "prazo",
          field: "daysToExam",
          label: "Dias até a prova",
          value: `${days} dia(s)`,
        });
      }
    }
  }

  return anchors;
}

/** Palavras de fato do aluno que podem ser repetidas (decisão do CTO: 6). */
export const MENTOR_MAX_FACT_QUOTE_WORDS = 6;

/**
 * Fato do aluno não pode ser colado além de 6 palavras seguidas.
 * Devolve `true` quando o texto é aceitável.
 */
export function mentorFactQuoteOk(
  text: string,
  ctx: MentorPolicyContext,
): boolean {
  const haystack = normalizedText(text ?? "");
  if (!haystack) return true;
  for (const fact of ctx.facts ?? []) {
    const words = normalizedText(fact.value ?? "")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (words.length <= MENTOR_MAX_FACT_QUOTE_WORDS) continue;
    for (
      let index = 0;
      index + MENTOR_MAX_FACT_QUOTE_WORDS < words.length;
      index += 1
    ) {
      const window = words
        .slice(index, index + MENTOR_MAX_FACT_QUOTE_WORDS + 1)
        .join(" ");
      if (haystack.includes(window)) return false;
    }
  }
  return true;
}

/** Perguntas no texto (marca de interrogação, no máximo 1 por recado). */
export function countQuestions(text: string): number {
  return (text ?? "").match(/\?/g)?.length ?? 0;
}

interface SpelledUnitRule {
  unit: string;
  /** Palavra logo depois do número por extenso. */
  word: RegExp;
  /** Números que aquele campo realmente pode ter. */
  values: (data: MentorPolicyData) => number[];
}

/**
 * Número por extenso tem que casar com a unidade que ele mede.
 *
 * Fresta fechada aqui: com `daysWithoutStudy: 3`, "separarmos três matérias"
 * passava porque o 3 existia em outro campo. Agora "três dias" só vale se
 * houver 3 dias, "três matérias" nunca vale (não existe contagem de matéria
 * no contexto do recado).
 */
const SPELLED_UNIT_RULES: SpelledUnitRule[] = [
  {
    unit: "dias",
    word: /^\s*dias?\b/i,
    values: (data) =>
      [
        data.daysWithoutStudy,
        data.daysToExam,
        data.essayTraining?.daysSinceLast,
      ].filter((value): value is number => value != null),
  },
  {
    unit: "questões",
    word: /^\s*quest(?:[õo]es|ao)\b/i,
    values: (data) => [
      ...(data.questionsResolved != null ? [data.questionsResolved] : []),
      ...(data.weakDisciplines ?? []).flatMap((row) =>
        row.questionsResolved != null ? [row.questionsResolved] : [],
      ),
      ...(data.recentErrors ?? []).flatMap((row) =>
        [row.count, row.total].filter(
          (value): value is number => value != null,
        ),
      ),
    ],
  },
  {
    unit: "minutos",
    word: /^\s*(?:minutos?|min)\b/i,
    values: (data) =>
      (data.minutesByDiscipline ?? []).map((row) => row.minutes),
  },
  {
    unit: "revisões",
    word: /^\s*revis(?:[õo]es|ao)\b/i,
    values: (data) => [
      ...(data.pendingRevisions != null ? [data.pendingRevisions] : []),
      ...(data.todayRevisions?.length ? [data.todayRevisions.length] : []),
      // Lote de hoje também é contagem de revisões verificável.
      ...(data.revisionBatch?.batchToday != null
        ? [data.revisionBatch.batchToday]
        : data.pendingRevisions != null
          ? [
              Math.min(
                data.pendingRevisions,
                data.revisionDailyCap && data.revisionDailyCap > 0
                  ? data.revisionDailyCap
                  : 25,
              ),
            ]
          : []),
    ],
  },
  {
    unit: "erros",
    word: /^\s*erros?\b/i,
    values: (data) =>
      (data.recentErrors ?? []).flatMap((row) =>
        [row.count, row.total].filter(
          (value): value is number => value != null,
        ),
      ),
  },
  {
    unit: "redações",
    word: /^\s*reda(?:[çc])(?:[õo]es|ao)\b/i,
    values: (data) => (data.essays != null ? [data.essays] : []),
  },
  // Contagem de matéria não existe no contexto: "três matérias" não ancora.
  { unit: "matérias", word: /^\s*mat[ée]rias?\b/i, values: () => [] },
];

/** Pares número por extenso + unidade que não existem nos dados do aluno. */
function spelledUnitMismatches(
  text: string,
  ctx: MentorPolicyContext,
): number[] {
  const clean = text ?? "";
  if (!clean) return [];
  const data = ctx.data ?? {};
  const mismatches: number[] = [];
  for (const [pattern, value] of SPELLED_NUMBERS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(clean)) !== null) {
      const rest = clean.slice(match.index + match[0].length);
      const rules = SPELLED_UNIT_RULES.filter((rule) => rule.word.test(rest));
      // Número por extenso solto ("três coisas") só vale quando fecha a
      // frase ("faltam cinco") e o número existe no contexto. Extenso colado
      // a substantivo sem unidade conhecida continua reprovando.
      if (rules.length === 0) {
        const after = rest.trimStart();
        const closes = after === "" || /^[.!?,;:]/.test(after);
        const beforeConnector =
          /^(?:para|pra|pro|at[eé]|e|ou|de|do|da|no|na|nos|nas|ao|aos|que)\b/i.test(
            after,
          );
        const allowed = allowedNumbersFromContext(ctx);
        for (const number of citedFactNumbers(ctx, clean)) {
          allowed.add(number);
        }
        if ((closes || beforeConnector) && allowed.has(Math.round(value))) {
          continue;
        }
        mismatches.push(Math.round(value));
        continue;
      }
      for (const rule of rules) {
        const allowed = new Set([
          ...rule
            .values(data)
            .filter((item) => Number.isFinite(item))
            .map((item) => Math.round(item)),
          ...citedFactNumbers(ctx, clean, rule.unit),
        ]);
        if (!allowed.has(Math.round(value))) mismatches.push(Math.round(value));
      }
    }
  }
  return mismatches;
}

/** Texto normalizado + índice de cada caractere no texto original. */
function normalizedWithMap(text: string): { value: string; map: number[] } {
  let value = "";
  const map: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const piece = text[index]
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    for (const character of piece) {
      value += character;
      map.push(index);
    }
  }
  return { value, map };
}

/**
 * Dígito que compõe um nome já presente no contexto (tópico, disciplina,
 * revisão, fato) não gasta o orçamento de 2 números. Número fora desses
 * nomes continua contando normalmente. É a mesma ideia de `findCliches`:
 * nome próprio não é clichê, e o número dentro dele não é número novo.
 */
function numbersOutsideContextNames(
  text: string,
  ctx: MentorPolicyContext,
): number[] {
  const names = contextNames(ctx).filter((name) => /\d/.test(name));
  if (names.length === 0) return extractNumbers(text);

  const normalized = normalizedWithMap(text);
  const spans: Array<[number, number]> = [];
  for (const name of names) {
    const needle = normalizedText(name).trim();
    if (!needle) continue;
    let from = 0;
    while (from <= normalized.value.length - needle.length) {
      const at = normalized.value.indexOf(needle, from);
      if (at < 0) break;
      const last = at + needle.length - 1;
      spans.push([normalized.map[at], normalized.map[last] + 1]);
      from = at + needle.length;
    }
  }
  if (spans.length === 0) return extractNumbers(text);

  const found: number[] = [];
  for (const match of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
    const at = match.index ?? 0;
    const insideName = spans.some(([start, end]) => at >= start && at < end);
    if (insideName) continue;
    const value = Number(match[0].replace(",", "."));
    if (Number.isFinite(value)) found.push(Math.round(value));
  }
  return found;
}

/** Quantos números o texto cita, incluindo os escritos por extenso. */
export function countMentorNumbers(text: string): number {
  return extractNumbers(text).length + extractSpelledNumbers(text).length;
}

/** Contagem do guard: nome do contexto não gasta orçamento. */
function countMentorNumbersOutsideNames(
  text: string,
  ctx: MentorPolicyContext,
): number {
  return (
    numbersOutsideContextNames(text, ctx).length +
    extractSpelledNumbers(text).length
  );
}

/** Primeiras 5 palavras normalizadas, para detectar abertura repetida. */
function openingKey(text: string): string {
  return normalizedText(text ?? "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 5)
    .join(" ");
}

/** A abertura repete as mesmas 5 palavras do último recado entregue? */
export function mentorOpenedLikeLast(
  text: string,
  recentTexts: string[] = [],
): boolean {
  const key = openingKey(text);
  if (key.split(" ").filter(Boolean).length < 5) return false;
  const last = [...(recentTexts ?? [])].reverse().find((item) => item?.trim());
  if (!last) return false;
  return openingKey(last) === key;
}

/** Valores por extenso usados na leitura de numeral composto. */
const SPELLED_VALUE: Record<string, number> = {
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
  duzentos: 200,
  duzentas: 200,
  trezentos: 300,
  trezentas: 300,
  quatrocentos: 400,
  quatrocentas: 400,
  quinhentos: 500,
  quinhentas: 500,
  seiscentos: 600,
  seiscentas: 600,
  setecentos: 700,
  setecentas: 700,
  oitocentos: 800,
  oitocentas: 800,
  novecentos: 900,
  novecentas: 900,
  mil: 1000,
  milhao: 1_000_000,
  milhoes: 1_000_000,
};

/**
 * Lê numerais por extenso compostos ("oito mil novecentos e setenta" = 8970).
 * Devolve todos os valores encontrados no texto.
 */
export function spelledNumberValues(text: string): number[] {
  const tokens = normalizedText(text ?? "")
    .replace(/[^a-z]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const values: number[] = [];
  let total = 0;
  let current = 0;
  let open = false;
  const flush = () => {
    if (!open) return;
    values.push(total + current);
    total = 0;
    current = 0;
    open = false;
  };
  for (const token of tokens) {
    if (token === "e") {
      if (!open) flush();
      continue;
    }
    const value = SPELLED_VALUE[token];
    if (value == null) {
      flush();
      continue;
    }
    open = true;
    if (value >= 1000) {
      total += (current || 1) * value;
      current = 0;
    } else {
      current += value;
    }
  }
  flush();
  return values;
}

/** O texto cita o total da fila (8970, 8.970 ou "oito mil novecentos e setenta")? */
export function mentorMentionsQueueTotal(text: string, total: number): boolean {
  if (!text || !(total > 0)) return false;
  const wanted = Math.round(total);
  if (extractNumbers(text).includes(wanted)) return true;
  for (const group of text.match(/\d{1,3}(?:\.\d{3})+/g) ?? []) {
    const plain = Number(group.replace(/\./g, ""));
    if (Number.isFinite(plain) && Math.round(plain) === wanted) return true;
  }
  return spelledNumberValues(text).includes(wanted);
}

/**
 * Recorte real do dia: tópico de `todayRevisions`, ou disciplina de hoje que
 * não seja a disciplina fraca usada como disfarce, ou a contagem exata de
 * revisões de hoje. Disciplina fraca, acerto e dias até a prova não contam.
 */
export function mentorTodayRecorte(
  text: string,
  ctx: MentorPolicyContext,
): boolean {
  const haystack = normalizedText(text ?? "");
  if (!haystack) return false;
  const data = ctx.data ?? {};
  const today = (data.todayRevisions ?? []).filter(
    (revision) => revision.discipline || revision.topic,
  );
  if (today.length === 0) return false;
  const weak = new Set(
    (data.weakDisciplines ?? [])
      .map((row) => normalizedText(row.name ?? "").trim())
      .filter(Boolean),
  );
  const names = today
    .flatMap((revision) => [revision.topic, revision.discipline])
    .filter((name): name is string => Boolean(name && name.trim()))
    .filter((name) => !weak.has(normalizedText(name).trim()));
  if (names.some((name) => haystack.includes(normalizedText(name)))) {
    return true;
  }
  const count = today.length;
  if (extractNumbers(text).includes(count)) return true;
  return spelledNumberValues(text).includes(count);
}

/**
 * Guard do recado, com o formato declarado pelo plano.
 *
 * Em `relatorio` é `assertIsSpecific` mais promessa/abertura: no máximo 2
 * números e nunca pergunta. Em `conversa` exige âncora verificada, no máximo 1
 * número e no máximo 1 pergunta. O limite de 6 palavras de fato colado vale nos
 * dois formatos.
 */
export function assertRecado(
  text: string,
  ctx: MentorPolicyContext,
  formato: MentorRecadoFormato = "relatorio",
): MentorSpecificity {
  const base = assertIsSpecific(text, ctx);
  const clean = (text ?? "").trim();

  if (base.reason === "vazio") return base;

  if (findPromises(clean).length > 0) {
    return { ...base, ok: false, reason: "promessa" };
  }
  // Abertura igual à do recado anterior não cala mais (era anti-repetição
  // temporal disfarçada de estilo). `mentorOpenedLikeLast` fica como
  // medição para quem quiser olhar; dedupe é só de texto idêntico no
  // mesmo ciclo, em decideMentorDelivery.

  // B1b: total da fila acima de 100 só passa com recorte real do dia.
  // Sem isso o guard entregava de volta a queixa do dono ("São 8970
  // revisões hoje. Comece por Raciocínio Lógico.") escrita pela IA.
  const pendingTotal = ctx.data?.pendingRevisions ?? 0;
  if (
    pendingTotal > 100 &&
    mentorMentionsQueueTotal(clean, pendingTotal) &&
    !mentorTodayRecorte(clean, ctx)
  ) {
    return { ...base, ok: false, reason: "total_sem_recorte" };
  }

  const spelledMismatches = spelledUnitMismatches(clean, ctx);
  if (spelledMismatches.length > 0) {
    return {
      ...base,
      ok: false,
      reason: "sem_dado_verificavel",
      unknownNumbers: [...base.unknownNumbers, ...spelledMismatches],
    };
  }

  // Fato do aluno colado além de 6 palavras não passa em formato nenhum.
  if (!mentorFactQuoteOk(clean, ctx)) {
    return { ...base, ok: false, reason: "fato_colado" };
  }

  const questions = countQuestions(clean);
  if (questions > 1) {
    return { ...base, ok: false, reason: "duas_perguntas" };
  }

  // Guard por intent: check-in semanal é conversa por natureza (resumo +
  // pergunta do plano), mesmo quando o slot nasceu como relatório; e os
  // números do próprio fato não estouram o teto do formato — o teto é
  // contra número solto da IA, não contra o fato que o sinal citou.
  const effectiveFormato: MentorRecadoFormato =
    ctx.intent === "checkin_semanal" ? "conversa" : formato;
  const factNumbers = new Set(
    (ctx.factNumbers ?? []).map((value) => Math.round(value)),
  );
  const citedOutsideNames = numbersOutsideContextNames(clean, ctx);
  const extraNumbers =
    citedOutsideNames.filter((value) => !factNumbers.has(value)).length +
    extractSpelledNumbers(clean).length;
  const withFactEvidence =
    !base.ok &&
    base.reason === "sem_dado_verificavel" &&
    base.unknownNumbers.length === 0 &&
    factNumbers.size > 0 &&
    citedOutsideNames.some((value) => factNumbers.has(value))
      ? {
          ...base,
          ok: true,
          reason: undefined,
          evidence: [...base.evidence, `fato do sinal ${ctx.intent ?? ""}`.trim()],
          citations: [
            ...base.citations,
            {
              field: "signal.fact",
              label: "Fato do sinal",
              value: [...factNumbers].join(", "),
            },
          ],
        }
      : base;

  if (effectiveFormato !== "conversa") {
    if (questions > 0) {
      return { ...withFactEvidence, ok: false, reason: "pergunta_em_relatorio" };
    }
    if (extraNumbers > 2) {
      return { ...withFactEvidence, ok: false, reason: "muitos_numeros" };
    }
    return withFactEvidence;
  }

  if (extraNumbers > 1 && ctx.intent !== "checkin_semanal") {
    return { ...withFactEvidence, ok: false, reason: "muitos_numeros" };
  }
  if (
    mentorAnchors(clean, ctx).length === 0 &&
    !(factNumbers.size > 0 && citedOutsideNames.length > 0)
  ) {
    return { ...withFactEvidence, ok: false, reason: "sem_ancora" };
  }
  return withFactEvidence;
}

/**
 * O texto é idêntico a algum da lista (hash do normalizado)? Medição/
 * registro — quem decide entrega não usa isto como portão temporal; o
 * dedupe de rajada olha só os textos do ciclo atual (`cycleTexts`).
 */
export function isRecentRepeat(
  text: string,
  recentTexts: string[],
  now = Date.now(),
): boolean {
  const hash = stableHash(normalizedText(text).trim());
  if (!text) return false;
  // O hash do texto normalizado evita que espaço/pontuação disfarcem o
  // mesmo texto idêntico. Sem janela temporal: a lista é de quem chama
  // (no dedupe de entrega, só os textos do ciclo atual).
  return recentTexts.some(
    (recent) => stableHash(normalizedText(recent).trim()) === hash,
  );
}

/** Legado de medição (janela de 14 dias); não é portão de entrega. */
export function withinRepeatWindow(
  deliveredAt: number,
  now = Date.now(),
): boolean {
  return now - deliveredAt <= FOURTEEN_DAYS;
}

/**
 * Assinatura do que o mentor sabe (fingerprint de registro/medição).
 * Igual significa "nada mudou" — e mesmo assim pode falar: novidade não
 * é portão de entrega.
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
    minutesByDiscipline: (data.minutesByDiscipline ?? []).map((row) => [
      row.name,
      row.minutes,
    ]),
    essays: data.essays ?? 0,
    streak: data.streak
      ? [data.streak.current, data.streak.studiedToday ? 1 : 0]
      : null,
    errorRetests: data.errorRetests
      ? [
          data.errorRetests.due,
          data.errorRetests.topic ?? "",
          data.errorRetests.errorId ?? 0,
        ]
      : null,
    salt: ctx.contextSalt ?? "",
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
  const pendingTotal = data.pendingRevisions ?? 0;
  const todaySlice = (data.todayRevisions ?? []).filter(
    (revision) => revision.discipline || revision.topic,
  );

  // Lote viável primeiro: o fato acionável é o lote de hoje, não o
  // total bruto da dívida (9.376 vencidas não cabem em dia nenhum).
  const batch = data.revisionBatch;
  if (batch && batch.batchToday > 0) {
    const topics = (batch.topTopics ?? []).filter(Boolean).slice(0, 3);
    const start = topics[0] ?? batch.topTopic;
    const rest = topics.slice(1);
    const dueTopics = batch.dueTopics ?? 0;
    const head =
      dueTopics > batch.batchToday
        ? `Lote de hoje: ${plural(batch.batchToday, "revisão", "revisões")} de ${plural(dueTopics, "tópico vencido", "tópicos vencidos")}.`
        : `Lote de hoje: ${plural(batch.batchToday, "revisão vencida", "revisões vencidas")}.`;
    const tail = start
      ? ` Comece por ${start}${rest.length ? `; depois ${rest.join(" e ")}` : ""}.`
      : " Comece pela primeira da fila.";
    return {
      text: `${head}${tail}`,
      citations: [
        {
          field: "revisionBatch.batchToday",
          label: "Lote de revisão de hoje",
          value: String(batch.batchToday),
        },
        ...(start
          ? [
              {
                field: "revisionBatch.topTopics",
                label: "Tópicos prioritários do lote",
                value: topics.join(", ") || start,
              },
            ]
          : []),
      ],
    };
  }

  // Fila gigante: total acima de 100 nunca aparece sozinho nem com o disfarce
  // de "hoje". Só entra com o recorte do dia; sem recorte, o total desaparece.
  if (pendingTotal > 100) {
    if (todaySlice.length > 0) {
      const today = todaySlice[0];
      const where = today.topic ?? today.discipline ?? "suas revisões de hoje";
      const head = weak
        ? weak.accuracy != null
          ? `${weak.name} está em ${weak.accuracy}% de acerto.`
          : `${weak.name} segue no topo dos seus erros.`
        : "Suas revisões de hoje já estão separadas.";
      const citations: MentorCitation[] = [];
      if (weak) {
        citations.push({
          field: "weakDisciplines[0]",
          label: "Disciplina com acerto baixo",
          value:
            weak.accuracy != null
              ? `${weak.name}, ${weak.accuracy}% de acerto`
              : weak.name,
        });
      }
      citations.push({
        field: "todayRevisions[0]",
        label: "Revisão de hoje",
        value: where,
      });
      return {
        text: `${head} Hoje entram revisões de ${where}. Comece por elas.`,
        citations,
      };
    }
    // Sem recorte real: não cita o total em nenhum template abaixo.
  } else if (pendingTotal > 0 && weak) {
    // Relatório tem teto de 2 números: acerto ou questões, nunca os dois.
    const detail =
      weak.accuracy != null
        ? `, ${weak.accuracy}% de acerto`
        : weak.questionsResolved != null
          ? ` em ${plural(weak.questionsResolved, "questão", "questões")}`
          : "";
    return {
      text: `São ${plural(
        pendingTotal,
        "revisão",
        "revisões",
      )} hoje. Comece por ${weak.name}${detail}.`,
      citations: [
        {
          field: "pendingRevisions",
          label: "Revisões pendentes",
          value: String(pendingTotal),
        },
        {
          field: "weakDisciplines[0]",
          label: "Disciplina com acerto baixo",
          value: `${weak.name}${detail}`,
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
    const queueSmall = pendingTotal > 0 && pendingTotal <= 100;
    const queue = queueSmall
      ? ` Sua fila tem ${plural(
          pendingTotal,
          "revisão",
          "revisões",
        )} esperando.`
      : " Uma revisão curta hoje já recoloca o ritmo.";
    const citations: MentorCitation[] = [
      {
        field: "daysWithoutStudy",
        label: "Dias sem estudar",
        value: String(data.daysWithoutStudy),
      },
    ];
    if (queueSmall) {
      citations.push({
        field: "pendingRevisions",
        label: "Revisões pendentes",
        value: String(pendingTotal),
      });
    }
    return {
      text: `Faz ${plural(
        data.daysWithoutStudy!,
        "dia",
        "dias",
      )} sem estudar.${queue}`,
      citations,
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
 * Teto de recados: sem limite por padrão (ordem do dono: fala quanto
 * quiser). Só existe teto se o aluno configurar um número explicitamente
 * no perfil (1 a 12); automático/ausente é sem limite, e aprendizado por
 * ignore não reduz nem aumenta nada.
 *
 * Uma regra só para perfil, política, agendador e prompt.
 */
export const MENTOR_DAILY_CAP_AUTO = 0;
export const MENTOR_DAILY_CAP_PROFILE_MIN = 1;
export const MENTOR_DAILY_CAP_PROFILE_MAX = 12;
/**
 * Legado: era o disjuntor técnico de 24/dia. Não há mais disjuntor de
 * quantidade — infinito, para quem ainda faz `Math.min(HARD, cap)` ou
 * `entregues >= HARD` herdar "sem limite" sem mudar código.
 */
export const MENTOR_DAILY_CAP_HARD = Number.POSITIVE_INFINITY;
/** Legado do teto automático 1..3; automático agora é sem limite. */
export const MENTOR_AUTO_CAP_MIN = 1;
export const MENTOR_AUTO_CAP_MAX = Number.POSITIVE_INFINITY;

/**
 * Escolha do perfil: 0/ausente/inválido = sem limite (automático);
 * número explícito vale como veio, preso à faixa do perfil (1..12).
 */
export function clampMentorDailyCap(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return MENTOR_DAILY_CAP_AUTO;
  return Math.max(
    MENTOR_DAILY_CAP_PROFILE_MIN,
    Math.min(MENTOR_DAILY_CAP_PROFILE_MAX, Math.round(parsed)),
  );
}

/** Automático = sem limite, quantos sinais com dado houver. */
export function autoMentorDailyCap(_signalsWithData: number): number {
  return Number.POSITIVE_INFINITY;
}

/**
 * Teto que vale no dia: escolha explícita do perfil, ou sem limite
 * (infinito) no automático. Quem serializa (snapshot/settings) grava
 * 0/ausente para sem limite — infinito não sobrevive a JSON.
 */
export function mentorDailyCapForDay(
  choice: unknown,
  _signalsWithData: number,
): number {
  const chosen = clampMentorDailyCap(choice);
  return chosen > 0 ? chosen : Number.POSITIVE_INFINITY;
}

/** Um teto só cala se for número finito e positivo (escolha explícita). */
export function mentorDailyCapLimits(cap: number | null | undefined): boolean {
  return cap != null && Number.isFinite(cap) && cap > 0;
}

/**
 * Validade do item numa regra só: string ISO, epoch ou lixo. Vencido ou
 * ilegível não entrega, e os dois motores perguntam aqui.
 */
export function mentorValidityExpired(
  validUntil: string | number | null | undefined,
  now: number,
): boolean {
  if (validUntil == null) return true;
  const at =
    typeof validUntil === "number"
      ? validUntil
      : Date.parse(String(validUntil));
  if (!Number.isFinite(at)) return true;
  return at <= now;
}

/**
 * Pausa do dono: as três durações oferecidas na tela. Não existe pausa
 * indefinida nem janela de horário; quem cala o app é o aluno.
 */
export const MENTOR_PAUSE_DAYS = [1, 7, 30] as const;
export type MentorPauseDays = (typeof MENTOR_PAUSE_DAYS)[number];

/** A única chave de settings que a pausa usa. */
export interface MentorPauseSettings {
  mentorPausedUntil?: string | null;
}

function pauseDays(days: unknown): MentorPauseDays {
  const parsed = Math.round(Number(days));
  return (MENTOR_PAUSE_DAYS as readonly number[]).includes(parsed)
    ? (parsed as MentorPauseDays)
    : MENTOR_PAUSE_DAYS[0];
}

/**
 * Fim da pausa: 23h59 do dia local N dias à frente. Pausa de 1 dia pedida às
 * 22h vale a noite inteira e o dia seguinte; pausa de 7 dias expira no sétimo.
 */
export function mentorPauseEnd(now: number, days: number): string {
  const day = addLocalDays(localDayISO(new Date(now)), pauseDays(days));
  return new Date(`${day}T23:59:59.999`).toISOString();
}

/** Instante de fim ainda válido, ou null quando não há pausa ativa. */
export function mentorPausedUntil(
  settings: MentorPauseSettings | null | undefined,
  now: number,
): number | null {
  const raw = settings?.mentorPausedUntil;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  return at >= now ? at : null;
}

/** Motivo gravado no turno quando a pausa do dono está ativa. */
export function mentorPauseSkipReason(
  settings: MentorPauseSettings | null | undefined,
  now: number,
): "pausado_ate" | null {
  return mentorPausedUntil(settings, now) == null ? null : "pausado_ate";
}

/**
 * Veredito final. Sem janela de horário, sem cooldown e sem teto padrão
 * em nenhum caminho: 3h da manhã é entregue igual a 15h, e o mesmo fato
 * pode voltar. Só calam: pausa explícita (fora daqui), teto que o aluno
 * configurou, texto idêntico já entregue neste ciclo e falta de dado
 * verificável. Vale para os dois motores (servidor e celular).
 */
export function decideMentorDelivery(
  candidate: { text: string; kind?: MentorRecadoKind } | null,
  ctx: MentorPolicyContext,
): MentorPolicyVerdict {
  const contextHash = computeContextHash(ctx);
  // Teto só se explícito (finito e positivo); padrão é sem limite.
  const cap = mentorDailyCapLimits(ctx.dailyCap)
    ? Math.round(ctx.dailyCap as number)
    : Number.POSITIVE_INFINITY;
  const delivered = Math.max(0, ctx.deliveredToday ?? 0);
  const cycleTexts = ctx.cycleTexts ?? [];

  const silence = (skipReason: MentorSkipReason): MentorPolicyVerdict => ({
    action: "silence",
    skipReason,
    evidence: [],
    citations: [],
    contextHash,
  });

  if (delivered >= cap) return silence("teto_atingido");
  // Contexto igual ao último entregue (sem novidade) NÃO cala: fingerprint
  // é registro/medição. O que dedup é texto idêntico no mesmo ciclo.

  const tryText = (
    text: string,
    kind: MentorRecadoKind | undefined,
    usedTemplate: boolean,
    formatoOverride?: MentorRecadoFormato,
    forceRelatorio = false,
  ): MentorPolicyVerdict | null => {
    // Template genérico roda sempre como relatório; fallback mantém o formato.
    const formato: MentorRecadoFormato = forceRelatorio
      ? "relatorio"
      : (formatoOverride ?? ctx.formato ?? "relatorio");
    const specificity = assertRecado(text, ctx, formato);
    if (!specificity.ok) return null;
    // Rajada no mesmo ciclo: mesmo texto idêntico não sai duas vezes.
    // Texto de ciclo anterior (recentTexts) não bloqueia nada.
    if (isRecentRepeat(text, cycleTexts)) return null;
    return {
      action: "deliver",
      text: text.trim(),
      kind: formato === "conversa" ? "conversa" : kind,
      formato,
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

  // Plano B determinístico do assunto, antes do template genérico. A ordem é
  // do chamador: formato pedido primeiro, o outro depois.
  for (const fallback of ctx.fallbacks ?? []) {
    if (!fallback?.text?.trim()) continue;
    const verdict = tryText(
      fallback.text,
      candidate?.kind ?? "briefing",
      true,
      fallback.formato ?? ctx.formato ?? "relatorio",
    );
    if (verdict) return verdict;
  }

  // Intent nomeado nunca vira template genérico de calendário: se o
  // fato do sinal não passou, cala com motivo em vez de trocar o
  // assunto por "revisões de hoje" sob o slot alheio.
  const template = ctx.intent ? null : buildTemplate(ctx);
  if (template) {
    const verdict = tryText(
      template.text,
      candidate?.kind ?? "briefing",
      true,
      undefined,
      true,
    );
    if (verdict) return verdict;
  }

  if (candidate?.text) {
    const specificity = assertRecado(
      candidate.text,
      ctx,
      ctx.formato ?? "relatorio",
    );
    if (specificity.reason === "cliche") return silence("cliche");
    if (specificity.reason === "promessa") return silence("promessa");
    if (specificity.reason === "duas_perguntas")
      return silence("duas_perguntas");
    if (specificity.reason === "muitos_numeros")
      return silence("muitos_numeros");
    if (specificity.reason === "sem_ancora") return silence("sem_ancora");
    if (specificity.reason === "fato_colado") return silence("fato_colado");
    if (specificity.reason === "pergunta_em_relatorio")
      return silence("pergunta_em_relatorio");
    if (specificity.reason === "total_sem_recorte")
      return silence("total_sem_recorte");
    if (isRecentRepeat(candidate.text, cycleTexts))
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
