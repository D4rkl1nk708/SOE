/**
 * Núcleo canônico de captura do Browser.
 *
 * Roda de duas formas:
 *  - importado pelos testes (TypeScript puro, sem dependências de Node);
 *  - embutido nos 4 scripts injetados (electron/browser-content.js,
 *    electron/browser-preload.cjs, android/.../browser-content.js,
 *    chrome-extension/src/content.js) por scripts/sync-browser-core.mjs.
 *
 * REGRA DE OURO: nada aqui faz requisição, clique, scroll ou navegação.
 * A captura é 100% passiva: lê o DOM que a página já renderizou.
 */

import { cleanLabel, isGenericLabel, normalizeLabel } from "./browserLabels";

export { cleanLabel, isGenericLabel, normalizeLabel } from "./browserLabels";

export type AnswerKind = "correct" | "wrong" | null;
export type IdSource = "header" | "attribute" | "url" | null;

export interface BrowserHeader {
  disciplina: string;
  assunto: string;
}

export interface QuestionIdInfo {
  questionId: string | null;
  source: IdSource;
}

export interface BrowserAlternative {
  letter: string;
  text: string;
}

export interface BrowserLocationLike {
  pathname: string;
  search: string;
  href: string;
}

export interface BrowserElementLike {
  innerText?: string;
  textContent?: string | null;
  getAttribute?: (name: string) => string | null;
  querySelector?: (selector: string) => BrowserElementLike | null;
  querySelectorAll?: (selector: string) => ArrayLike<BrowserElementLike>;
  contains?: (other: BrowserElementLike) => boolean;
}

export interface BrowserDocumentLike {
  body?: BrowserElementLike | null;
  querySelector?: (selector: string) => BrowserElementLike | null;
  querySelectorAll?: (selector: string) => ArrayLike<BrowserElementLike>;
}

export interface CaptureSnapshot {
  bodyText: string;
  doc: BrowserDocumentLike | null;
  location: BrowserLocationLike;
  now?: number;
}

export interface CaptureEvent {
  kind: Exclude<AnswerKind, null>;
  questionId: string | null;
  disciplina: string;
  assunto: string;
  questionLabel: string;
  statement: string;
  alternatives: BrowserAlternative[];
  correctAnswer: string;
  userAnswer: string;
  resolution: string;
  /** E3: racional do distrator presente na fonte capturada ("" = lacuna). */
  distractorRationale: string;
  banca: string;
  year: number;
  contest: string;
  timeSpentSeconds: number;
  signature: string;
  dedupKey: string;
  transitionCount: number;
  statementPending: boolean;
}

export interface WrongQuestionInput {
  bodyText: string;
  doc?: BrowserDocumentLike | null;
  questionId?: string | null;
  disciplina?: string;
  assunto?: string;
  banca?: string;
  year?: number;
  contest?: string;
  dedupKey?: string;
}

export interface WrongQuestionPayload {
  questionId: string;
  banca: string;
  year: number;
  contest: string;
  statement: string;
  alternatives: BrowserAlternative[];
  correctAnswer: string;
  userAnswer: string;
  resolution: string;
  /** E3: racional do distrator presente na fonte capturada ("" = lacuna). */
  distractorRationale: string;
  disciplina: string;
  assunto: string;
  timeSpentSeconds?: number;
  statementPending?: true;
}

export interface CaptureEngineOptions {
  maxSeconds?: number;
  now?: () => number;
}

export interface InstallBrowserCaptureOptions {
  win: any;
  doc: any;
  loc: BrowserLocationLike;
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  } | null;
  post: (message: any) => void;
  cadernoId?: string | null;
  getBanca?: (() => string | null) | null;
  onEvent?: ((event: CaptureEvent) => void) | null;
  onUrlChange?: (() => void) | null;
  pollMs?: number;
  debounceMs?: number;
  maxSeconds?: number;
  now?: () => number;
}

export interface CaptureHandle {
  scrape: () => CaptureEvent | null;
  engine: ReturnType<typeof createCaptureEngine>;
  stop: () => void;
}

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

function normalizeNewlines(value: unknown): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------ */
/* E3: resolução e racional do distrator a partir da FONTE            */
/* (paste ou captura). Determinístico, zero LLM: só devolve texto     */
/* que a própria questão já carrega em seção reconhecível —           */
/* "Resolução do Professor", "Por que as outras estão erradas",       */
/* "Análise das alternativas", comentário por alternativa. Sem essa   */
/* seção devolve "" e quem chama declara a lacuna; nada é inventado   */
/* a partir do enunciado, das alternativas ou da frase do aluno.      */
/* Comunidade/fórum nunca são fonte.                                  */
/* ------------------------------------------------------------------ */

function stripAccentsLower(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Linha normalizada para reconhecer cabeçalho (sem marcadores de lista). */
function headingLine(line: string): string {
  return stripAccentsLower(line).replace(/^[#>*\-\u2022\s]+/, "");
}

function isCommunityHeading(line: string): boolean {
  return /^(comentarios da comunidade|forum|comunidade)\b/.test(
    headingLine(line),
  );
}

/**
 * Cabeçalho de resolução/comentário do professor. Devolve o texto que
 * vem depois dos dois-pontos na mesma linha ("" se o corpo está abaixo)
 * ou null se a linha não é esse cabeçalho.
 */
function resolutionHeadingRest(line: string): string | null {
  const norm = headingLine(line);
  const match = norm.match(
    /^(?:resolucao do professor|resolucao da professora|resolucao|comentario do professor|comentario da professora|gabarito comentado|explicacao do gabarito|comentario)(?:\s*:\s*(.*)|\s*)$/,
  );
  if (!match) return null;
  if (match[1] == null) return "";
  // Corpo inline: recupera do texto original, depois do primeiro ":".
  const colon = line.indexOf(":");
  return colon >= 0 ? line.slice(colon + 1).trim() : "";
}

interface DistractorHeading {
  /** Letra específica do cabeçalho ("por que a alternativa A..."), se houver. */
  letter: string | null;
  /** Texto depois dos dois-pontos na mesma linha. */
  rest: string;
}

function distractorHeading(line: string): DistractorHeading | null {
  const norm = headingLine(line);
  const specific = norm.match(
    /^por ?que a alternativa ([a-e])\b[^:]*\b(?:errada|incorreta|atrai|tentadora|pegadinha)\b[^:]*(?:\s*:\s*(.*)|\s*)$/,
  );
  if (specific) {
    const colon = line.indexOf(":");
    return {
      letter: specific[1].toUpperCase(),
      rest:
        specific[2] != null && colon >= 0 ? line.slice(colon + 1).trim() : "",
    };
  }
  const generic =
    /^(?:por ?que as (?:outras|demais)(?: alternativas)? (?:estao|estariam|sao) erradas?|por ?que nao as (?:outras|demais)(?: alternativas)?|erro (?:das|nas) (?:outras|demais) alternativas?|(?:analise|comentarios?|explicacao) (?:das|por|de cada) alternativas?|alternativas comentadas|(?:os )?distratores)(?:\s*:\s*(.*)|\s*)$/.test(
      norm,
    );
  if (!generic) return null;
  const colon = line.indexOf(":");
  const hasInline = /:\s*\S/.test(line) && colon >= 0;
  return { letter: null, rest: hasInline ? line.slice(colon + 1).trim() : "" };
}

const ANSWER_META_LINE =
  /^\s*(?:voce selecionou|voce marcou|sua resposta|gabarito|a correta e)\s*:/;

function cleanSectionBody(lines: string[]): string {
  return lines
    .filter((line) => !ANSWER_META_LINE.test(stripAccentsLower(line)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * E3: seção de resolução/comentário presente no texto (paste/captura).
 * Para na comunidade/fórum e na seção do distrator (que tem campo
 * próprio). Sem seção, "" — lacuna declarada por quem chama.
 */
export function extractResolutionText(text: string): string {
  const lines = normalizeNewlines(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (isCommunityHeading(lines[i])) break;
    const rest = resolutionHeadingRest(lines[i]);
    if (rest === null) continue;
    const body: string[] = rest ? [rest] : [];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isCommunityHeading(lines[j]) || distractorHeading(lines[j])) break;
      body.push(lines[j]);
    }
    const cleaned = cleanSectionBody(body);
    if (cleaned) return cleaned.slice(0, 6000);
  }
  return "";
}

interface AlternativeComment {
  letter: string;
  text: string;
  /** A própria fonte marca a alternativa como errada/incorreta/atrai. */
  markedWrong: boolean;
  markedCorrect: boolean;
}

const WRONG_MARK =
  /\b(?:errada|errado|incorreta|incorreto|nao e a correta|atrai|tentadora|pegadinha)\b/;
const CORRECT_MARK = /\b(?:correta|correto|gabarito)\b/;

/**
 * Comentários por alternativa dentro de um trecho: linhas
 * "A) ...", "Alternativa A: ...", "A – errada porque..." com as
 * continuações até a próxima alternativa/cabeçalho.
 */
function alternativeComments(lines: string[]): AlternativeComment[] {
  const comments: AlternativeComment[] = [];
  let current: { letter: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const text = cleanSectionBody(current.lines);
    if (text) {
      const norm = stripAccentsLower(text);
      comments.push({
        letter: current.letter,
        text,
        markedWrong: WRONG_MARK.test(norm),
        markedCorrect: CORRECT_MARK.test(norm) && !WRONG_MARK.test(norm),
      });
    }
    current = null;
  };
  for (const line of lines) {
    if (isCommunityHeading(line)) break;
    const entry = line.match(
      /^\s*(?:alternativa\s+)?\(?([A-E])(?:\)\s+|\s*[-–—:.]\s+|:\s*)(.+)$/,
    );
    const explicit = line.match(
      /^\s*alternativa\s+([A-E])\b\s*(?:[-–—:.]\s*)?(.+)$/i,
    );
    const found = explicit
      ? { letter: explicit[1].toUpperCase(), rest: explicit[2] }
      : entry
        ? { letter: entry[1].toUpperCase(), rest: entry[2] }
        : null;
    if (found && found.rest.trim().length >= 8) {
      flush();
      current = { letter: found.letter, lines: [line.trim()] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return comments;
}

function pickAlternativeComment(
  comments: AlternativeComment[],
  userAnswer: string,
  correctAnswer: string,
): string {
  const usable = comments.filter(
    (comment) => !correctAnswer || comment.letter !== correctAnswer,
  );
  if (userAnswer) {
    const mine = usable.find((comment) => comment.letter === userAnswer);
    if (mine && (mine.markedWrong || correctAnswer)) return mine.text;
    if (mine && !mine.markedCorrect) return mine.text;
    return "";
  }
  const wrong = usable.filter((comment) => comment.markedWrong);
  if (wrong.length > 0) return wrong.map((c) => c.text).join("\n");
  // Sem marcada conhecida, comentário sem marca só entra se o gabarito
  // permite excluir a correta — senão seria chute sobre qual é distrator.
  if (correctAnswer) {
    const others = usable.filter((comment) => !comment.markedCorrect);
    if (others.length > 0) return others.map((c) => c.text).join("\n");
  }
  return "";
}

/**
 * E3: racional do distrator presente na fonte — seção "por que as
 * outras estão erradas"/"análise das alternativas" ou comentário por
 * alternativa dentro da resolução. Com a marcada conhecida, prefere o
 * comentário da letra marcada. Sem fonte, "" (lacuna declarada).
 */
export function extractDistractorRationale(
  text: string,
  options?: { userAnswer?: string; correctAnswer?: string },
): string {
  const userAnswer = String(options?.userAnswer ?? "")
    .trim()
    .toUpperCase()
    .charAt(0);
  const correctAnswer = String(options?.correctAnswer ?? "")
    .trim()
    .toUpperCase()
    .charAt(0);
  const lines = normalizeNewlines(text).split("\n");

  // 1) Seção própria do distrator.
  for (let i = 0; i < lines.length; i += 1) {
    if (isCommunityHeading(lines[i])) break;
    const heading = distractorHeading(lines[i]);
    if (!heading) continue;
    // Cabeçalho de outra letra não explica a marcada desta questão.
    if (heading.letter && userAnswer && heading.letter !== userAnswer) continue;
    if (heading.letter && correctAnswer && heading.letter === correctAnswer)
      continue;
    const body: string[] = heading.rest ? [heading.rest] : [];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (
        isCommunityHeading(lines[j]) ||
        resolutionHeadingRest(lines[j]) !== null
      )
        break;
      body.push(lines[j]);
    }
    const fromComments = pickAlternativeComment(
      alternativeComments(body),
      userAnswer,
      correctAnswer,
    );
    const cleaned = fromComments || cleanSectionBody(body);
    if (cleaned) return cleaned.slice(0, 2000);
  }

  // 2) Comentário por alternativa dentro da resolução/comentário.
  for (let i = 0; i < lines.length; i += 1) {
    if (isCommunityHeading(lines[i])) break;
    if (resolutionHeadingRest(lines[i]) === null) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isCommunityHeading(lines[j])) break;
      body.push(lines[j]);
    }
    const picked = pickAlternativeComment(
      alternativeComments(body),
      userAnswer,
      correctAnswer,
    );
    if (picked) return picked.slice(0, 2000);
  }

  // 3) Linha explícita solta: "Alternativa A está errada porque...".
  const explicitLines = lines.filter((line) => {
    const norm = stripAccentsLower(line);
    return (
      /^(?:alternativa\s+[a-e]\b|\(?[a-e](?:\)|\s*[-–—:.]))/.test(norm) &&
      WRONG_MARK.test(norm) &&
      /\b(?:porque|pois|ja que)\b/.test(norm)
    );
  });
  if (explicitLines.length > 0) {
    const picked = pickAlternativeComment(
      alternativeComments(explicitLines),
      userAnswer,
      correctAnswer,
    );
    if (picked) return picked.slice(0, 2000);
  }
  return "";
}

type TextNodeLike = {
  nodeType?: number;
  tagName?: string;
  textContent?: string | null;
  childNodes?: ArrayLike<TextNodeLike>;
};

/**
 * innerText confiável: o happy-dom concatena nós sem quebra de linha (e no
 * navegador innerText depende de layout). Este walker usa a árvore real e
 * insere \n em elementos de bloco — igual ao que o usuário vê.
 */
export function elementText(el: BrowserElementLike | null | undefined): string {
  if (!el) return "";
  const node = el as unknown as TextNodeLike;
  if (!node.childNodes || typeof node.childNodes.length !== "number") {
    try {
      const inner = (el as BrowserElementLike).innerText;
      if (typeof inner === "string" && inner.trim())
        return normalizeNewlines(inner);
    } catch (_) {
      /* ignore */
    }
    return normalizeNewlines((el as BrowserElementLike).textContent ?? "");
  }

  const parts: string[] = [];
  const walk = (current: TextNodeLike): void => {
    if (current.nodeType === 3) {
      parts.push(current.textContent ?? "");
      return;
    }
    if (current.nodeType !== 1) return;
    const tag = String(current.tagName ?? "").toUpperCase();
    if (tag === "BR") {
      parts.push("\n");
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block && parts.length > 0) parts.push("\n");
    const kids = current.childNodes;
    if (kids) for (let i = 0; i < kids.length; i += 1) walk(kids[i]);
    if (block) parts.push("\n");
  };
  walk(node);
  return normalizeNewlines(parts.join(""));
}

function safeQuery(
  doc: BrowserDocumentLike | null | undefined,
  selector: string,
): BrowserElementLike | null {
  if (!doc || typeof doc.querySelector !== "function") return null;
  try {
    return doc.querySelector(selector);
  } catch (_) {
    return null;
  }
}

function safeQueryAll(
  doc: BrowserDocumentLike | null | undefined,
  selector: string,
): BrowserElementLike[] {
  if (!doc || typeof doc.querySelectorAll !== "function") return [];
  try {
    return Array.from(
      doc.querySelectorAll(selector) as ArrayLike<BrowserElementLike>,
    );
  } catch (_) {
    return [];
  }
}

const LABEL_LINE = /(?:^|\n)\s*(?:mat[eé]ria|disciplina)\s*:\s*([^\n]+)/i;
const TOPIC_LINE =
  /(?:^|\n)\s*(?:assunto|t[oó]pico|conte[uú]do)\s*:\s*([^\n]+)/i;

/**
 * Extrai disciplina/assunto do cabeçalho, descartando rótulos de navegação
 * ("Matéria: Desenvolvimento / Assunto: Blog" é conteúdo do site, não prova).
 */
export function parseBrowserHeader(
  bodyText: string,
  doc?: BrowserDocumentLike | null,
): BrowserHeader {
  const text = normalizeNewlines(bodyText);

  const candidates: Array<{ disciplina: string; assunto: string }> = [];

  // 1. Formato em uma linha: "Matéria: X / Assunto: Y" (com ou sem a barra)
  const inline =
    text.match(/mat[eé]ria\s*:\s*([^\n/]+?)\s*\/\s*assunto\s*:\s*([^\n]+)/i) ??
    text.match(/mat[eé]ria\s*:\s*([^\n]+?)\s+assunto\s*:\s*([^\n]+)/i);
  if (inline) {
    candidates.push({
      disciplina: cleanLabel(inline[1]),
      assunto: cleanLabel(inline[2]),
    });
  }

  // 2. Linhas separadas "Matéria: X" e "Assunto: Y"
  const materia = text.match(LABEL_LINE);
  const assunto = text.match(TOPIC_LINE);
  if (materia || assunto) {
    candidates.push({
      disciplina: cleanLabel(materia?.[1] ?? ""),
      assunto: cleanLabel(assunto?.[1] ?? ""),
    });
  }

  // 3. Seletores do DOM (layout React/Vue e mobile)
  const matEl =
    safeQuery(
      doc,
      '[data-materia], [data-disciplina], .question-subject, .q-disciplina, [class*="materia"], [class*="disciplina"]',
    ) ?? null;
  const assEl =
    safeQuery(
      doc,
      '[data-assunto], [data-topico], .question-topic, .q-assunto, [class*="assunto"], [class*="topico"]',
    ) ?? null;
  if (matEl || assEl) {
    candidates.push({
      disciplina: cleanLabel(elementText(matEl)),
      assunto: cleanLabel(elementText(assEl)),
    });
  }

  // 4. Breadcrumb "Disciplina > Assunto"
  const crumbs = safeQueryAll(
    doc,
    '[class*="breadcrumb"] a, [class*="breadcrumb"] span, [aria-label*="breadcrumb"] a, nav a',
  )
    .map((el) => cleanLabel(elementText(el)))
    .filter((label) => label.length > 2 && !isGenericLabel(label));
  if (crumbs.length >= 2) {
    candidates.push({
      disciplina: crumbs[0],
      assunto: crumbs[crumbs.length - 1],
    });
  }

  // 5. "Disciplina: X" + "Tópico: Y"
  const disc = text.match(/(?:^|\n)\s*disciplina\s*:\s*([^\n/]+)/i);
  const topico = text.match(/(?:^|\n)\s*t[oó]pico\s*:\s*([^\n]+)/i);
  if (disc || topico) {
    candidates.push({
      disciplina: cleanLabel(disc?.[1] ?? ""),
      assunto: cleanLabel(topico?.[1] ?? ""),
    });
  }

  // Prefere um candidato com os DOIS campos; se nenhum tiver, aceita o
  // primeiro parcial (melhor que perder um assunto válido por falta do outro).
  let partial: BrowserHeader | null = null;
  for (const candidate of candidates) {
    const disciplina = isGenericLabel(candidate.disciplina)
      ? ""
      : candidate.disciplina;
    const topico = isGenericLabel(candidate.assunto) ? "" : candidate.assunto;
    if (disciplina && topico) return { disciplina, assunto: topico };
    if (!partial && (disciplina || topico)) {
      partial = { disciplina, assunto: topico };
    }
  }

  return partial ?? { disciplina: "", assunto: "" };
}

const CORRECT_SELECTORS = [
  '[data-result="correct"]',
  "[data-acertou]",
  ".q-status-correct",
  ".feedback-success",
  ".resultado-acerto",
  '[class*="acertou"]',
  '[class*="resultado-correto"]',
  '[class*="resposta-correta"]',
];

const WRONG_SELECTORS = [
  '[data-result="wrong"]',
  "[data-errou]",
  ".q-status-wrong",
  ".feedback-error",
  ".resultado-erro",
  '[class*="errou"]',
  '[class*="resultado-errado"]',
  '[class*="resposta-errada"]',
];

function kindFromText(text: string): AnswerKind {
  const correctAt = Math.max(
    text.search(/voc[eê]\s+acertou/i),
    text.search(/resposta\s+correta/i),
    text.search(/alternativa\s+correta/i),
    text.search(/gabarito\s*:\s*certo/i),
  );
  const wrongAt = Math.max(
    text.search(/voc[eê]\s+errou/i),
    text.search(/resposta\s+errada/i),
    text.search(/alternativa\s+incorreta/i),
    text.search(/gabarito\s*:\s*errado/i),
  );
  if (correctAt < 0 && wrongAt < 0) return null;
  if (wrongAt > correctAt) return "wrong";
  if (correctAt > wrongAt) return "correct";
  return null;
}

/**
 * Detecta o banner "Você acertou!/Você errou!" — funciona mesmo quando a
 * resposta não dispara nenhuma requisição (o bug original só olhava o fetch).
 */
export function extractAnswerResult(
  bodyText: string,
  doc?: BrowserDocumentLike | null,
): { kind: AnswerKind } {
  const fromText = kindFromText(normalizeNewlines(bodyText));
  if (fromText) return { kind: fromText };

  for (const selector of CORRECT_SELECTORS) {
    const el = safeQuery(doc, selector);
    if (!el) continue;
    if (kindFromText(elementText(el)) === "correct") return { kind: "correct" };
  }
  for (const selector of WRONG_SELECTORS) {
    const el = safeQuery(doc, selector);
    if (!el) continue;
    if (kindFromText(elementText(el)) === "wrong") return { kind: "wrong" };
  }
  return { kind: null };
}

const STATEMENT_SELECTORS = [
  '[class*="enunciado"]',
  '[id*="enunciado"]',
  '[data-testid*="enunciado"]',
  '[class*="texto-questao"]',
  '[class*="texto_questao"]',
  '[class*="corpo-questao"]',
  '[class*="corpo_questao"]',
  '[class*="statement"]',
  '[class*="question-text"]',
  '[class*="questao-texto"]',
  ".q-text",
  '[class*="texto-apoio"]',
  "article",
];

const ALTERNATIVE_CUT = /(?:^|\n)\s*(?:\(\s*[A-E]\s*\)|[A-E]\s*[).:\-–])\s+/m;
const RESULT_CUT =
  /(?:^|\n|\s)(?:voc[eê]\s+acertou|voc[eê]\s+errou|gabarito\s*:|resolu[cç][aã]o\s+do\s+professor|coment[aá]rios\s+da\s+comunidade|f[oó]rum)/i;
const META_LINE =
  /^(?:[-–—•·]\s*)?(?:mat[eé]ria|disciplina|assunto|t[oó]pico|conte[uú]do|banca|ano|[oó]rg[aã]o|prova|cargo|institui[cç][aã]o|esfera|dificuldade)\s*:/i;
const YEAR_LINE =
  /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9 .&/'()-]{2,60}\s*[-–]\s*(?:19|20)\d{2}\b/;

function cleanStatement(value: string): string {
  let text = normalizeNewlines(value);
  // "Questão #12345 Banca - Ano - Órgão" ou "#12345 ..."
  text = text.replace(/^(?:quest[aã]o\s*)?#\s*\d{2,9}[^\n]*\n?/i, "");
  const lines = text.split("\n");
  while (lines.length > 0) {
    const first = lines[0].trim();
    if (!first || META_LINE.test(first) || YEAR_LINE.test(first)) {
      lines.shift();
      continue;
    }
    break;
  }
  text = lines.join("\n");
  const resultCut = text.search(RESULT_CUT);
  if (resultCut > 0) text = text.slice(0, resultCut);
  return text.replace(/\s+/g, " ").trim().slice(0, 2000);
}

function firstChunkAfter(text: string, index: number, length: number): string {
  const rest = text.slice(index + length);
  const newline = rest.indexOf("\n");
  const chunk = newline >= 0 ? rest.slice(newline + 1) : "";
  const alt = chunk.search(ALTERNATIVE_CUT);
  return alt >= 0 ? chunk.slice(0, alt) : chunk;
}

/**
 * Enunciado da questão. Selectors primeiro; depois texto entre "#id" e a
 * primeira alternativa; depois entre "Matéria:/Assunto:" e a primeira.
 */
export function extractStatement(
  doc?: BrowserDocumentLike | null,
  bodyText?: string,
): string {
  for (const selector of STATEMENT_SELECTORS) {
    for (const el of safeQueryAll(doc, selector)) {
      const text = cleanStatement(elementText(el));
      if (text.length >= 25 && !/^\(?\s*[A-E]\s*[).:\-]\s/.test(text))
        return text;
    }
  }

  const text = normalizeNewlines(bodyText ?? "");
  if (!text) return "";

  const idMatch = text.match(/#\s*\d{2,9}\b/);
  if (idMatch && idMatch.index !== undefined) {
    const chunk = cleanStatement(
      firstChunkAfter(text, idMatch.index, idMatch[0].length),
    );
    if (chunk.length >= 25) return chunk;
  }

  const headerMatch =
    text.match(/(?:^|\n)\s*(?:assunto|t[oó]pico)\s*:\s*[^\n]*/i) ??
    text.match(/(?:^|\n)\s*mat[eé]ria\s*:\s*[^\n]*/i);
  if (headerMatch && headerMatch.index !== undefined) {
    const chunk = cleanStatement(
      firstChunkAfter(text, headerMatch.index, headerMatch[0].length),
    );
    if (chunk.length >= 25) return chunk;
  }

  return "";
}

const ALTERNATIVE_SELECTORS = [
  '[class*="alternativa"]',
  '[class*="opcao"]',
  '[class*="option-item"]',
  ".q-option",
  'li[class*="option"]',
  "[data-alternativa]",
];

const LETTER_PREFIX = /^\s*\(?([A-E])\s*[).:\-–]\s*([\s\S]+)$/;
const LETTER_SPACE_PREFIX = /^\s*([A-E])\s+([\s\S]+)$/;

function altTextFromElement(el: BrowserElementLike): string {
  const letterEl =
    el.querySelector?.(
      '[class*="letra"], [class*="letter"], [data-letter], b, strong',
    ) ?? null;
  if (letterEl) {
    const letterRaw = normalizeNewlines(elementText(letterEl))
      .trim()
      .toUpperCase();
    if (/^[A-E]$/.test(letterRaw)) {
      const full = elementText(el);
      const withoutLetter = full
        .replace(/^\s*\(?[A-E]\)?\s*[).:\-–]?\s*/, "")
        .trim();
      if (withoutLetter) return withoutLetter;
    }
  }
  return "";
}

export function extractAlternatives(
  doc?: BrowserDocumentLike | null,
  bodyText?: string,
): BrowserAlternative[] {
  const result: BrowserAlternative[] = [];
  const seen = new Set<string>();

  for (const selector of ALTERNATIVE_SELECTORS) {
    const elements = safeQueryAll(doc, selector);
    if (elements.length === 0) continue;
    // Só folhas: "ul.alternativas" também casa com "[class*=alternativa]".
    const leaves = elements.filter(
      (el) =>
        !elements.some(
          (other) =>
            other !== el &&
            typeof el.contains === "function" &&
            el.contains(other),
        ),
    );
    for (const el of leaves.length > 0 ? leaves : elements) {
      const text = normalizeNewlines(elementText(el)).trim();
      if (!text) continue;
      const prefixed =
        text.match(LETTER_PREFIX) ?? text.match(LETTER_SPACE_PREFIX);
      let letter = "";
      let alternativeText = "";
      if (prefixed) {
        letter = prefixed[1].toUpperCase();
        alternativeText = prefixed[2].trim();
      } else {
        const fromChild = altTextFromElement(el);
        if (fromChild) {
          const childLetter = normalizeNewlines(elementText(el))
            .trim()
            .toUpperCase()
            .charAt(0);
          letter = /^[A-E]$/.test(childLetter) ? childLetter : "";
          alternativeText = fromChild;
        }
      }
      if (!letter || !alternativeText) continue;
      if (alternativeText.length > 1200)
        alternativeText = alternativeText.slice(0, 1200);
      const key = letter + "|" + normalizeLabel(alternativeText).slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ letter, text: alternativeText });
    }
    if (result.length >= 2) break;
  }

  if (result.length < 2) {
    // E3: comentário por alternativa na resolução/distrator não é
    // alternativa da questão — o texto útil para antes dessas seções.
    const lines = normalizeNewlines(bodyText ?? "").split("\n");
    const cut = lines.findIndex(
      (line) =>
        isCommunityHeading(line) ||
        resolutionHeadingRest(line) !== null ||
        distractorHeading(line) !== null,
    );
    const text = (cut >= 0 ? lines.slice(0, cut) : lines).join("\n");
    const regex = /(?:^|\n)\s*\(?([A-E])\)?\s*[).:\-–]\s+([^\n]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const letter = match[1].toUpperCase();
      const alternativeText = match[2].trim();
      if (!alternativeText) continue;
      const key = letter + "|" + normalizeLabel(alternativeText).slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ letter, text: alternativeText });
    }
  }

  if (result.length < 2) {
    const text = normalizeNewlines(bodyText ?? "");
    if (/\bCerto\b/i.test(text) && /\bErrado\b/i.test(text)) {
      return [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ];
    }
  }

  result.sort((a, b) => a.letter.localeCompare(b.letter));
  return result;
}

const ATTRIBUTE_SELECTORS = [
  "[data-questao-id]",
  "[data-question-id]",
  "[data-questao]",
  "[data-question]",
  "[data-id]",
];

function numericId(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  return /^\d{3,9}$/.test(raw) ? raw : null;
}

/**
 * Identidade da questão, na ordem: "#id" do cabeçalho → atributos do DOM →
 * URL (/questoes/<id>, ?questao=<id>, último segmento numérico).
 * A URL sozinha NUNCA é identidade (na SPA ela não muda entre questões).
 */
export function extractQuestionId(
  bodyText: string,
  doc?: BrowserDocumentLike | null,
  loc?: BrowserLocationLike | null,
): QuestionIdInfo {
  const text = normalizeNewlines(bodyText);
  const header =
    text.match(/(?:^|\n)\s*(?:quest[aã]o\s*)?#\s*(\d{3,9})\b/i) ??
    text.match(/#\s*(\d{3,9})\b/);
  if (header) return { questionId: header[1], source: "header" };

  for (const selector of ATTRIBUTE_SELECTORS) {
    const el = safeQuery(doc, selector);
    if (!el || typeof el.getAttribute !== "function") continue;
    const value = numericId(el.getAttribute("data-questao-id"));
    const questionId =
      value ??
      numericId(el.getAttribute("data-question-id")) ??
      numericId(el.getAttribute("data-questao")) ??
      numericId(el.getAttribute("data-question")) ??
      numericId(el.getAttribute("data-id"));
    if (questionId) return { questionId, source: "attribute" };
  }

  const pathname = String(loc?.pathname ?? "");
  const search = String(loc?.search ?? "");
  const fromPath = pathname.match(/\/quest(?:ao|oes|ão|ões)\/(\d{3,9})\b/i);
  if (fromPath) return { questionId: fromPath[1], source: "url" };
  const fromQuery = search.match(/[?&]quest(?:ao|ão)=(\d{3,9})\b/i);
  if (fromQuery) return { questionId: fromQuery[1], source: "url" };
  const trailing = pathname.match(/\/(\d{4,9})\/?$/);
  if (trailing) return { questionId: trailing[1], source: "url" };

  return { questionId: null, source: null };
}

export function stableHash(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

export function normalizeSnippet(value: unknown): string {
  return String(value ?? "")
    .replace(/voc[eê] (acertou|errou)!?/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export interface SignatureInput {
  questionId?: string | null;
  disciplina?: string;
  assunto?: string;
  snippet?: string;
  transitionCount?: number;
  pathname?: string;
}

/**
 * Assinatura estável. Nunca depende apenas da URL: quando não há id nem
 * enunciado >= 60 chars, usa o contador de transição de DOM, que avança a
 * cada nova questão (banner some / enunciado muda). Duas questões na mesma
 * URL sempre geram assinaturas diferentes.
 */
export function buildQuestionSignature(input: SignatureInput): string {
  const questionId = input.questionId ? String(input.questionId) : "";
  if (questionId) return "qid:" + questionId;

  const snippet = normalizeSnippet(input.snippet ?? "");
  if (snippet.length >= 60) {
    return (
      "stmt:" +
      stableHash(
        (input.disciplina || "") +
          "|" +
          (input.assunto || "") +
          "|" +
          snippet.slice(0, 400),
      )
    );
  }

  return (
    "ass:" +
    stableHash(
      (input.disciplina || "") +
        "|" +
        (input.assunto || "") +
        "|" +
        (input.pathname || "") +
        "|" +
        String(input.transitionCount ?? 0),
    )
  );
}

const DEFAULT_MAX_SECONDS = 600;

/**
 * Máquina de estados da captura.
 *
 * - "sem resultado → com resultado" é a transição que conta a resposta;
 * - a mesma questão re-renderizada não conta de novo (assinatura na memória);
 * - o relógio começa quando a questão aparece e NUNCA é zerado por mudança de
 *   URL (só quando outra questão é identificada de fato).
 */
export function createCaptureEngine(options: CaptureEngineOptions = {}) {
  const maxSeconds = Number.isFinite(options.maxSeconds)
    ? Math.max(1, Number(options.maxSeconds))
    : DEFAULT_MAX_SECONDS;
  const clock = options.now ?? (() => Date.now());

  let questionStartAt: number | null = null;
  let lastIdentityKey = "";
  let lastResultKind: AnswerKind = null;
  let transitionCount = 0;
  let resultBaseline: AnswerKind = null;
  const counted = new Set<string>();

  function ingest(snapshot: CaptureSnapshot): CaptureEvent | null {
    const nowMs = typeof snapshot.now === "number" ? snapshot.now : clock();
    const bodyText = String(snapshot.bodyText ?? "");
    const doc = snapshot.doc ?? null;
    const loc = snapshot.location ?? { pathname: "", search: "", href: "" };

    const header = parseBrowserHeader(bodyText, doc);
    const idInfo = extractQuestionId(bodyText, doc, loc);
    const statement = extractStatement(doc, bodyText);
    const result = extractAnswerResult(bodyText, doc);
    const snippet = normalizeSnippet(statement);

    const identityKey = idInfo.questionId
      ? "qid:" + idInfo.questionId
      : snippet.length >= 20
        ? "stmt:" + snippet.slice(0, 300)
        : "";

    if (identityKey && identityKey !== lastIdentityKey) {
      if (lastIdentityKey) transitionCount += 1;
      lastIdentityKey = identityKey;
      questionStartAt = nowMs;
      // Um banner que já estava visível quando a questão trocou é da anterior.
      resultBaseline = result.kind;
    } else if (!identityKey && lastResultKind && !result.kind) {
      // Sem id e sem enunciado: banner sumiu depois de contabilizado → próxima.
      transitionCount += 1;
      questionStartAt = nowMs;
      resultBaseline = null;
    }

    if (
      questionStartAt === null &&
      (identityKey || result.kind || bodyText.trim())
    ) {
      questionStartAt = nowMs;
    }

    if (!result.kind) {
      lastResultKind = null;
      return null;
    }

    // Banner antigo ainda na tela no instante em que a questão mudou.
    if (resultBaseline && resultBaseline === result.kind) {
      lastResultKind = result.kind;
      return null;
    }

    const signature = buildQuestionSignature({
      questionId: idInfo.questionId,
      disciplina: header.disciplina,
      assunto: header.assunto,
      snippet,
      transitionCount,
      pathname: loc.pathname,
    });

    if (counted.has(signature)) {
      lastResultKind = result.kind;
      return null;
    }

    const startedAt = questionStartAt ?? nowMs;
    const rawSeconds = Math.floor((nowMs - startedAt) / 1000);
    const timeSpentSeconds = Math.min(maxSeconds, Math.max(1, rawSeconds));

    counted.add(signature);
    lastResultKind = result.kind;
    resultBaseline = result.kind;

    const alternatives = extractAlternatives(doc, bodyText);
    const meta = extractQuestionMeta(bodyText);

    return {
      kind: result.kind,
      questionId: idInfo.questionId,
      disciplina: header.disciplina,
      assunto: header.assunto,
      questionLabel: header.assunto,
      statement,
      alternatives,
      correctAnswer: meta.correctAnswer,
      userAnswer: meta.userAnswer,
      resolution: meta.resolution,
      distractorRationale: meta.distractorRationale,
      banca: meta.banca,
      year: meta.year,
      contest: meta.contest,
      timeSpentSeconds,
      signature,
      dedupKey: idInfo.questionId || signature,
      transitionCount,
      statementPending: !statement || statement.length < 5,
    };
  }

  return {
    ingest,
    state: () => ({
      questionStartAt,
      lastIdentityKey,
      lastResultKind,
      transitionCount,
      counted: counted.size,
    }),
  };
}

function extractQuestionMeta(bodyText: string): {
  banca: string;
  year: number;
  contest: string;
  correctAnswer: string;
  userAnswer: string;
  resolution: string;
  distractorRationale: string;
} {
  const text = normalizeNewlines(bodyText);
  const currentYear = new Date().getFullYear();
  const header = text.match(
    /#\s*\d{2,9}\s+([^\n-]+?)\s*(?:-\s*((?:19|20)\d{2}))?\s*(?:-\s*([^\n]+))?/,
  );
  const banca = header?.[1]?.trim() ?? "";
  const year = header?.[2] ? parseInt(header[2], 10) : currentYear;
  const contest = header?.[3]?.trim() ?? "";

  let correctAnswer = "";
  const gabarito = text.match(
    /(?:gabarito|resposta\s+correta|a\s+correta\s+[eé])\s*:\s*\(?([A-E]|Certo|Errado)\b/i,
  );
  if (gabarito) {
    correctAnswer = /^certo$/i.test(gabarito[1])
      ? "C"
      : /^errado$/i.test(gabarito[1])
        ? "E"
        : gabarito[1].toUpperCase().charAt(0);
  }

  let userAnswer = "";
  const escolha = text.match(
    /(?:sua\s+resposta|voc[eê]\s+marcou|voc[eê]\s+selecionou|sua\s+escolha)\s*:\s*\(?([A-E]|Certo|Errado)\b/i,
  );
  if (escolha) {
    userAnswer = /^certo$/i.test(escolha[1])
      ? "C"
      : /^errado$/i.test(escolha[1])
        ? "E"
        : escolha[1].toUpperCase().charAt(0);
  }

  // E3: resolução e racional do distrator só se a fonte os trouxer em
  // seção reconhecível no texto capturado; ausentes, "" (lacuna).
  const resolution = extractResolutionText(text);
  const distractorRationale = extractDistractorRationale(text, {
    userAnswer,
    correctAnswer,
  });
  return {
    banca,
    year,
    contest,
    correctAnswer,
    userAnswer,
    resolution,
    distractorRationale,
  };
}

/**
 * Monta o payload do Caderno de Erros. Se o enunciado não for encontrado de
 * jeito nenhum NÃO inventa "Questão #..." — envia statement vazio com
 * statementPending: true para o servidor marcar como pendente.
 */
export function scrapeWrongQuestion(
  input: WrongQuestionInput,
): WrongQuestionPayload {
  const doc = input.doc ?? null;
  const bodyText = normalizeNewlines(input.bodyText ?? "");
  const meta = extractQuestionMeta(bodyText);

  let questionId = String(input.questionId ?? "").trim();
  if (!questionId) {
    const idMatch =
      bodyText.match(/#\s*(\d{2,9})\b/) ??
      String(input.dedupKey ?? "").match(/^(\d+)$/);
    if (idMatch) questionId = idMatch[1];
  }

  let statement = extractStatement(doc, bodyText);
  if (!statement) {
    // fallback manual: entre "Matéria:/Assunto:" e "Você errou!/Gabarito:"
    const assuntoLine = bodyText.match(/(?:^|\n)\s*assunto\s*:\s*[^\n]*/i);
    if (assuntoLine && assuntoLine.index !== undefined) {
      const chunk = cleanStatement(
        firstChunkAfter(bodyText, assuntoLine.index, assuntoLine[0].length),
      );
      if (chunk.length >= 25) statement = chunk;
    }
  }

  const alternatives = extractAlternatives(doc, bodyText);

  // Alternativas clicadas: classes de "marcada"/"selecionada"
  let correctAnswer = meta.correctAnswer;
  let userAnswer = meta.userAnswer;
  if (doc) {
    const correctEl = safeQuery(
      doc,
      '[class*="correta"]:not([class*="incorreta"]), [class*="gabarito"], .opcao-certa, .is-correct, [data-correct="true"]',
    );
    if (correctEl && !correctAnswer) {
      const letter = elementText(correctEl)
        .trim()
        .match(/\(?([A-E])\b/);
      if (letter) correctAnswer = letter[1].toUpperCase();
    }
    const userEl = safeQuery(
      doc,
      '[class*="marcada"], [class*="selecionada"], [class*="user-choice"], input[type="radio"]:checked, [aria-checked="true"]',
    );
    if (userEl && !userAnswer) {
      const letter = elementText(userEl)
        .trim()
        .match(/\(?([A-E])\b/);
      if (letter) userAnswer = letter[1].toUpperCase();
    }
    const resolutionEl = safeQuery(
      doc,
      '.resolucao-professor, .resolucao, [class*="resolution"], [class*="resolucao"], .feedback-prof',
    );
    if (resolutionEl) {
      const resolutionText = normalizeNewlines(elementText(resolutionEl));
      if (!meta.resolution) {
        meta.resolution = resolutionText.replace(/\s+/g, " ").trim();
      }
      // E3: o comentário por alternativa pode viver só dentro do bloco
      // de resolução renderizado — mesma fonte, mesmo parser.
      if (!meta.distractorRationale) {
        meta.distractorRationale = extractDistractorRationale(resolutionText, {
          userAnswer,
          correctAnswer,
        });
      }
    }
  }

  const payload: WrongQuestionPayload = {
    questionId: questionId || String(input.dedupKey ?? "") || "unknown",
    banca: input.banca ?? meta.banca,
    year: input.year ?? meta.year,
    contest: input.contest ?? meta.contest,
    statement,
    alternatives,
    correctAnswer,
    userAnswer,
    resolution: meta.resolution,
    distractorRationale: meta.distractorRationale,
    disciplina: input.disciplina ?? "",
    assunto: input.assunto ?? "",
  };

  if (!statement) {
    payload.statement = "";
    payload.statementPending = true;
  }

  return payload;
}

function sanitizeStorageKey(value: string): string {
  return String(value || "unknown")
    .replace(/[^a-z0-9]/gi, "_")
    .slice(0, 80);
}

function bodyTextOf(doc: any): string {
  const body = doc?.body;
  if (!body) return "";
  try {
    const text =
      typeof body.innerText === "string" && body.innerText.trim()
        ? body.innerText
        : body.textContent;
    return String(text ?? "");
  } catch (_) {
    return "";
  }
}

/**
 * Liga a captura passiva: MutationObserver + poll + clique + SOE_FORCE_SCRAPE.
 * Não dispara nenhuma requisição. Emite SOE_BROWSER_INCREMENT_STATS,
 * SOE_BROWSER_BANCA_INCREMENT e SOE_BROWSER_WRONG_QUESTION via `post`.
 */
export function installBrowserCapture(
  options: InstallBrowserCaptureOptions,
): CaptureHandle {
  const win = options.win;
  const doc = options.doc;
  const loc = options.loc;
  const storage = options.storage ?? null;
  const post = options.post;
  const debounceMs = Math.max(0, options.debounceMs ?? 400);
  const pollMs = Math.max(250, options.pollMs ?? 1500);
  const engine = createCaptureEngine({
    maxSeconds: options.maxSeconds ?? DEFAULT_MAX_SECONDS,
    now: options.now,
  });

  let debounceTimer: any = null;
  let stopped = false;
  let lastHref = String(loc?.href ?? "");

  const snapshot = (): CaptureSnapshot => ({
    bodyText: bodyTextOf(doc),
    doc: doc as BrowserDocumentLike,
    location: {
      pathname: String(loc?.pathname ?? ""),
      search: String(loc?.search ?? ""),
      href: String(loc?.href ?? ""),
    },
    now: options.now ? options.now() : Date.now(),
  });

  const fallbackAssunto = (): string => {
    const last = String(loc?.pathname ?? "")
      .split("/")
      .filter(Boolean)
      .pop();
    const cleaned = last ? last.replace(/-/g, " ") : "";
    // id numérico de caderno/tópico não é assunto — não inventa tópico "1".
    if (!cleaned || /^\d+$/.test(cleaned)) return "Questão Browser";
    return cleaned;
  };

  function scrape(): CaptureEvent | null {
    if (stopped) return null;

    // Mudança de rota da SPA: NÃO mexe no relógio da questão (era o bug dos
    // 443s); só avisa quem instalou (ex.: varrer a lista de cadernos).
    const currentHref = String(loc?.href ?? "");
    if (currentHref !== lastHref) {
      lastHref = currentHref;
      try {
        options.onUrlChange?.();
      } catch (_) {
        /* ignore */
      }
    }

    let event: CaptureEvent | null = null;
    try {
      event = engine.ingest(snapshot());
    } catch (_) {
      return null;
    }
    if (!event) return null;

    const storageKey = "soe_scored_" + sanitizeStorageKey(event.signature);
    try {
      if (storage && storage.getItem(storageKey)) return null;
      if (storage) storage.setItem(storageKey, "1");
    } catch (_) {
      /* sessionStorage bloqueado: segue contando na memória do motor */
    }

    const disciplina = event.disciplina;
    const assunto = event.assunto || fallbackAssunto();
    const isError = event.kind === "wrong";

    post({
      type: "SOE_BROWSER_INCREMENT_STATS",
      payload: {
        cadernoId:
          options.cadernoId ||
          String(loc?.pathname ?? "")
            .split("/")
            .filter(Boolean)
            .pop() ||
          "unknown",
        cadernoUrl: String(loc?.href ?? ""),
        disciplina,
        assunto,
        correctAdd: isError ? 0 : 1,
        errorAdd: isError ? 1 : 0,
        timeSpentSeconds: event.timeSpentSeconds,
        dedupKey: event.dedupKey,
        questionSignature: event.signature,
        questionId: event.questionId || "",
        questionStatement: (event.statement || "").slice(0, 600),
        questionLabel: event.questionLabel || event.assunto || "",
      },
      _soe_internal: true,
    });

    let activeBanca: string | null = null;
    try {
      activeBanca =
        typeof options.getBanca === "function" ? options.getBanca() : null;
    } catch (_) {
      activeBanca = null;
    }
    if (activeBanca && disciplina && assunto !== "Questão Browser") {
      post({
        type: "SOE_BROWSER_BANCA_INCREMENT",
        payload: {
          disciplina,
          assunto,
          banca: activeBanca,
          correctAdd: isError ? 0 : 1,
          errorAdd: isError ? 1 : 0,
          dedupKey: event.dedupKey,
        },
        _soe_internal: true,
      });
    }

    if (isError) {
      const wrongKey = storageKey + "_wq";
      let alreadySent = false;
      try {
        alreadySent = !!(storage && storage.getItem(wrongKey));
      } catch (_) {
        alreadySent = false;
      }
      if (!alreadySent) {
        try {
          if (storage) storage.setItem(wrongKey, "1");
        } catch (_) {
          /* ignore */
        }
        const wrong = scrapeWrongQuestion({
          bodyText: bodyTextOf(doc),
          doc: doc as BrowserDocumentLike,
          questionId: event.questionId,
          disciplina,
          assunto,
          banca: event.banca,
          year: event.year,
          contest: event.contest,
          dedupKey: event.dedupKey,
        });
        wrong.timeSpentSeconds = event.timeSpentSeconds;
        if (wrong.statement || wrong.questionId) {
          post({
            type: "SOE_BROWSER_WRONG_QUESTION",
            payload: wrong,
            _soe_internal: true,
          });
        }
      }
    }

    try {
      options.onEvent?.(event);
    } catch (_) {
      /* ignore */
    }
    return event;
  }

  function schedule(delay = debounceMs): void {
    if (stopped) return;
    try {
      if (debounceTimer !== null) win.clearTimeout(debounceTimer);
      debounceTimer = win.setTimeout(() => {
        debounceTimer = null;
        scrape();
      }, delay);
    } catch (_) {
      /* ignore */
    }
  }

  let observer: any = null;
  try {
    const MO = win.MutationObserver;
    if (MO && doc?.body) {
      observer = new MO(() => schedule());
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  } catch (_) {
    observer = null;
  }

  let pollTimer: any = null;
  try {
    pollTimer = win.setInterval(() => scrape(), pollMs);
  } catch (_) {
    pollTimer = null;
  }

  const onClick = (): void => {
    // Somente leitura: agenda uma varredura; nunca clica nem navega.
    schedule(debounceMs);
    try {
      win.setTimeout(() => scrape(), 2500);
    } catch (_) {
      /* ignore */
    }
  };
  try {
    doc?.addEventListener?.("click", onClick, true);
  } catch (_) {
    /* ignore */
  }

  const onMessage = (event: any): void => {
    if (
      event?.data?.type === "SOE_FORCE_SCRAPE" &&
      event?.data?._soe_internal
    ) {
      schedule(0);
    }
  };
  try {
    win.addEventListener?.("message", onMessage);
  } catch (_) {
    /* ignore */
  }

  function stop(): void {
    stopped = true;
    try {
      observer?.disconnect?.();
    } catch (_) {
      /* ignore */
    }
    try {
      if (pollTimer !== null) win.clearInterval(pollTimer);
      if (debounceTimer !== null) win.clearTimeout(debounceTimer);
    } catch (_) {
      /* ignore */
    }
    try {
      doc?.removeEventListener?.("click", onClick, true);
      win.removeEventListener?.("message", onMessage);
    } catch (_) {
      /* ignore */
    }
  }

  const handle: CaptureHandle = { scrape, engine, stop };
  try {
    win.__SOE_BROWSER_CAPTURE__ = handle;
  } catch (_) {
    /* ignore */
  }

  return handle;
}
