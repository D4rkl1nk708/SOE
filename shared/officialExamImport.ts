/**
 * Importação de prova oficial (caderno + gabarito fornecidos pelo aluno).
 *
 * Núcleo puro, compartilhado entre servidor e aparelho: parse determinístico
 * do texto extraído do PDF (ou colado), casamento com o gabarito definitivo,
 * marcação de anuladas, deduplicação por assinatura do enunciado e montagem
 * da prévia que o aluno confirma antes de qualquer gravação. A extração do
 * PDF em si reaproveita o que já existe (`server/pdfText` no servidor,
 * `client/src/lib/pdfText` no aparelho); a classificação de disciplina
 * reaproveita o classificador do Browser no servidor e o matcher abaixo no
 * aparelho. Nada aqui baixa arquivo de fonte externa.
 */
import { normalizeDisciplineKey } from "./disciplineDuplicates";
import { normalizeString } from "./utils";

export interface OfficialExamAlternative {
  letter: string;
  text: string;
}

export type OfficialQuestionKind = "multiple" | "ce" | "unknown";

export interface ParsedOfficialQuestion {
  number: number;
  statement: string;
  supportText?: string;
  alternatives: OfficialExamAlternative[];
  kind: OfficialQuestionKind;
  /** Cabeçalho de seção do caderno (ex.: "DIREITO ADMINISTRATIVO"). */
  disciplineLabel?: string;
  source: "deterministic" | "ai";
}

export interface AnswerKeyEntry {
  /** Letra do gabarito definitivo; null quando anulada. */
  answer: string | null;
  annulled: boolean;
}

export type AnswerKey = Record<number, AnswerKeyEntry>;

export interface ParsedAnswerKey {
  key: AnswerKey;
  /** Números que apareceram com respostas conflitantes no gabarito. */
  conflicts: number[];
  format: "numbered" | "sequence" | "empty";
}

export interface OfficialExamPreviewQuestion extends ParsedOfficialQuestion {
  correctAnswer: string | null;
  annulled: boolean;
  duplicate: boolean;
  importable: boolean;
  issues: string[];
  disciplineId: number | null;
  disciplineName: string;
  topicName?: string;
  classificationConfidence?: number;
}

export interface OfficialExamPreview {
  questions: OfficialExamPreviewQuestion[];
  mode: "cebraspe" | "multiple";
  answerKeyCount: number;
  counts: {
    total: number;
    importable: number;
    annulled: number;
    missingAnswerKey: number;
    withoutAlternatives: number;
    duplicates: number;
    withoutDiscipline: number;
    ce: number;
    multiple: number;
  };
  byDiscipline: { name: string; total: number; importable: number }[];
  warnings: string[];
}

export interface DisciplineAssignment {
  disciplineId: number | null;
  disciplineName: string;
  topicName?: string;
  confidence?: number;
}

const CE_ALTERNATIVES: OfficialExamAlternative[] = [
  { letter: "C", text: "Certo" },
  { letter: "E", text: "Errado" },
];

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Gabarito

const ANNULLED_TOKENS = new Set(["ANULADA", "ANULADO", "X", "*", "-"]);

/**
 * Lê o gabarito definitivo em texto (extraído do PDF ou colado).
 *
 * Formatos aceitos: pares numerados ("1 A 2 B", "1-A", "Questão 1: A",
 * tabelas com duas colunas por linha, "12 ANULADA") e sequência pura de
 * letras sem números ("A B C D E ..." ou "C E C C ...", na ordem das
 * questões). Em conflito para o mesmo número, vale a primeira ocorrência e
 * o número entra em `conflicts` para a prévia avisar.
 */
export function parseAnswerKey(text: string): ParsedAnswerKey {
  const source = String(text || "");
  const key: AnswerKey = {};
  const conflicts: number[] = [];

  const pairRe =
    /(?<!\d)(\d{1,3})(?!\d)\s*(?:[-–—.:)\]]\s*)?(ANULADA|ANULADO|[A-E])(?![A-Za-zÀ-ÿ])/gi;
  let match: RegExpExecArray | null;
  let pairs = 0;
  while ((match = pairRe.exec(source)) !== null) {
    const number = Number(match[1]);
    if (!Number.isInteger(number) || number < 1 || number > 400) continue;
    const token = match[2].toUpperCase();
    const entry: AnswerKeyEntry = ANNULLED_TOKENS.has(token)
      ? { answer: null, annulled: true }
      : { answer: token, annulled: false };
    const existing = key[number];
    if (existing) {
      if (
        existing.answer !== entry.answer ||
        existing.annulled !== entry.annulled
      ) {
        if (!conflicts.includes(number)) conflicts.push(number);
      }
      continue;
    }
    key[number] = entry;
    pairs += 1;
  }
  if (pairs >= 3) return { key, conflicts, format: "numbered" };

  const tokens = source
    .toUpperCase()
    .split(/[\s,;|/]+/)
    .map((token) => token.replace(/[^A-Z*]/g, ""))
    .filter(Boolean);
  const sequence = tokens.filter(
    (token) => token.length === 1 && "ABCDEX*".includes(token),
  );
  if (sequence.length >= 5 && sequence.length === tokens.length) {
    const sequenceKey: AnswerKey = {};
    sequence.forEach((token, index) => {
      sequenceKey[index + 1] = ANNULLED_TOKENS.has(token)
        ? { answer: null, annulled: true }
        : { answer: token, annulled: false };
    });
    return { key: sequenceKey, conflicts: [], format: "sequence" };
  }

  return { key, conflicts, format: pairs > 0 ? "numbered" : "empty" };
}

// Caderno de questões

const DISCIPLINE_KEYWORDS = [
  "PORTUGUESA",
  "PORTUGUES",
  "MATEMATICA",
  "RACIOCINIO",
  "DIREITO",
  "INFORMATICA",
  "TECNOLOGIA DA INFORMACAO",
  "ATUALIDADES",
  "HISTORIA",
  "GEOGRAFIA",
  "INGLES",
  "ESPANHOL",
  "ADMINISTRACAO",
  "CONTABILIDADE",
  "ECONOMIA",
  "ESTATISTICA",
  "FISICA",
  "QUIMICA",
  "BIOLOGIA",
  "AUDITORIA",
  "LEGISLACAO",
  "ETICA",
  "CONSTITUCIONAL",
  "ADMINISTRATIVO",
  "PENAL",
  "CIVIL",
  "TRIBUTARIO",
  "PREVIDENCIARIO",
  "TRABALHO",
  "PROCESSUAL",
  "FINANCAS",
  "GESTAO",
  "ARQUIVOLOGIA",
  "BIBLIOTECONOMIA",
  "ENFERMAGEM",
  "MEDICINA",
  "ENGENHARIA",
  "CONHECIMENTOS",
];

const HEADER_STOP = [
  "TEXTO",
  "QUESTAO",
  "QUESTOES",
  "INSTRUCOES",
  "ATENCAO",
  "PROVA",
  "CADERNO",
  "CONCURSO",
  "EDITAL",
  "CARGO",
  "AREA",
  "ESPECIALIDADE",
  "GABARITO",
  "FOLHA",
  "RESPOSTAS",
];

function isAllCapsLine(line: string): boolean {
  const letters = line.replace(/[^A-Za-zÀ-ÿ]/g, "");
  return letters.length >= 4 && letters === letters.toUpperCase();
}

/** Cabeçalho de seção que nomeia a disciplina das questões seguintes. */
export function disciplineHeaderFromLine(line: string): string | null {
  const clean = collapse(line).replace(/[:.]$/, "");
  if (!clean || clean.length > 60) return null;
  if (!isAllCapsLine(clean)) return null;
  if (/\d/.test(clean)) return null;
  const normalized = normalizeString(clean).toUpperCase();
  const words = normalized.split(" ");
  if (words.length > 7) return null;
  if (HEADER_STOP.some((stop) => words[0] === stop)) return null;
  if (DISCIPLINE_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    return clean;
  }
  return null;
}

function isNoiseLine(line: string): boolean {
  const clean = collapse(line);
  if (!clean) return true;
  if (/^(p[áa]gina|page)\s+\d+/i.test(clean)) return true;
  if (/^www\./i.test(clean) || /^https?:\/\//i.test(clean)) return true;
  if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(clean)) return true;
  return false;
}

const QUESTION_MARKER =
  /^(?:quest[ãa]o\s+)?(\d{1,3})\s*(?:[.)\-–—:]\s*|\s+)(.+)$/i;
const EXPLICIT_QUESTION_MARKER = /^quest[ãa]o\s+(\d{1,3})\b[.:)\-–—]?\s*(.*)$/i;
const ALTERNATIVE_MARKER = /^\(?([A-E])\s*[).\-–—]\s*(.*)$/;

function splitInlineAlternatives(
  line: string,
): OfficialExamAlternative[] | null {
  const markerRe = /(?:^|\s)\(?([A-E])\s*[).]\s+/g;
  const marks: { letter: string; index: number; textStart: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = markerRe.exec(line)) !== null) {
    marks.push({
      letter: match[1],
      index: match.index,
      textStart: match.index + match[0].length,
    });
  }
  if (marks.length < 3) return null;
  const letters = marks.map((mark) => mark.letter).join("");
  if (!"ABCDE".startsWith(letters)) return null;
  return marks.map((mark, index) => ({
    letter: mark.letter,
    text: collapse(
      line.slice(
        mark.textStart,
        index + 1 < marks.length ? marks[index + 1].index : undefined,
      ),
    ),
  }));
}

interface DraftQuestion {
  number: number;
  statementLines: string[];
  supportText?: string;
  alternatives: OfficialExamAlternative[];
  disciplineLabel?: string;
  sawCeMarkers: boolean;
}

/**
 * Extrai as questões do texto do caderno.
 *
 * Reconhece marcadores "QUESTÃO 12", "12.", "12)" e "12 -" em início de
 * linha, exigindo numeração sequencial (com tolerância de até 3 números
 * faltantes) para não partir listas numeradas dentro do enunciado.
 * Alternativas "A)" a "E)" em linhas próprias ou na mesma linha; itens
 * Certo/Errado pela instrução da prova ou pelos marcadores "( ) Certo".
 * Cabeçalhos de disciplina em caixa alta valem para as questões seguintes e
 * o texto entre uma questão e outra vira texto de apoio da próxima.
 */
export function parseExamQuestions(text: string): {
  questions: ParsedOfficialQuestion[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const rawLines = String(text || "").split(/\r?\n/);
  const defaultCe =
    /julgue[^.]{0,120}(certo|errado)/i.test(text) ||
    /certo\s*\(c\)[^.]{0,60}errado\s*\(e\)/i.test(text) ||
    /itens?\s+seguintes[^.]{0,80}certo/i.test(text);

  const drafts: DraftQuestion[] = [];
  let current: DraftQuestion | null = null;
  let currentAlternative: OfficialExamAlternative | null = null;
  let disciplineLabel: string | undefined;
  let pendingSupport: string[] = [];
  let lastNumber = 0;
  let restarted = false;

  const finishCurrent = () => {
    if (current) drafts.push(current);
    current = null;
    currentAlternative = null;
  };

  for (const rawLine of rawLines) {
    const line = collapse(rawLine);
    if (isNoiseLine(line)) continue;

    const explicit = EXPLICIT_QUESTION_MARKER.exec(line);
    const generic = explicit ? null : QUESTION_MARKER.exec(line);
    const marker = explicit || generic;
    let startsQuestion = false;
    let markerNumber = 0;
    let markerRest = "";
    if (marker) {
      markerNumber = Number(marker[1]);
      markerRest = collapse(marker[2] || "");
      const sequential =
        markerNumber === lastNumber + 1 ||
        (markerNumber > lastNumber && markerNumber - lastNumber <= 3) ||
        (lastNumber === 0 && markerNumber <= 5);
      const restart = markerNumber === 1 && lastNumber >= 10;
      startsQuestion = Boolean(explicit) || sequential || restart;
      if (restart && startsQuestion) restarted = true;
      if (generic && markerRest.length < 3) startsQuestion = false;
    }

    if (startsQuestion) {
      finishCurrent();
      const support = collapse(pendingSupport.join(" "));
      pendingSupport = [];
      current = {
        number: markerNumber,
        statementLines: markerRest ? [markerRest] : [],
        supportText: support.length >= 40 ? support : undefined,
        alternatives: [],
        disciplineLabel,
        sawCeMarkers: false,
      };
      lastNumber = markerNumber;
      continue;
    }

    const header = disciplineHeaderFromLine(line);
    const currentComplete =
      !current || current.alternatives.length >= 2 || current.sawCeMarkers;
    if (header && currentComplete) {
      finishCurrent();
      disciplineLabel = header;
      pendingSupport = [];
      continue;
    }

    if (
      /^\(?\s*\)?\s*certo\b/i.test(line) ||
      /^\(?\s*\)?\s*errado\b/i.test(line)
    ) {
      if (current) current.sawCeMarkers = true;
      continue;
    }

    if (!current) {
      if (!header) pendingSupport.push(line);
      continue;
    }

    const inline = splitInlineAlternatives(line);
    if (inline && current.alternatives.length === 0) {
      current.alternatives.push(...inline);
      currentAlternative =
        current.alternatives[current.alternatives.length - 1];
      continue;
    }

    const alternativeMatch = ALTERNATIVE_MARKER.exec(line);
    if (alternativeMatch) {
      const letter = alternativeMatch[1].toUpperCase();
      const expected = "ABCDE"[current.alternatives.length];
      if (letter === expected && collapse(alternativeMatch[2]).length > 0) {
        currentAlternative = {
          letter,
          text: collapse(alternativeMatch[2]),
        };
        current.alternatives.push(currentAlternative);
        continue;
      }
    }

    if (current.alternatives.length >= 2 || current.sawCeMarkers) {
      const lastAlternative =
        current.alternatives[current.alternatives.length - 1];
      const looksLikeContinuation =
        lastAlternative &&
        (/^[a-zà-ÿ]/.test(line) || !/[.;:]$/.test(lastAlternative.text));
      if (looksLikeContinuation && pendingSupport.length === 0) {
        lastAlternative.text = collapse(`${lastAlternative.text} ${line}`);
      } else {
        pendingSupport.push(line);
      }
      continue;
    }
    if (currentAlternative) {
      currentAlternative.text = collapse(`${currentAlternative.text} ${line}`);
    } else {
      current.statementLines.push(line);
    }
  }
  finishCurrent();

  if (restarted) {
    warnings.push(
      "A numeração das questões reiniciou no caderno (outro cargo ou turno?). Questões com número repetido ficam fora da importação.",
    );
  }

  const questions: ParsedOfficialQuestion[] = drafts
    .map((draft) => {
      const statement = collapse(draft.statementLines.join(" "));
      const isCe =
        draft.alternatives.length === 0 && (draft.sawCeMarkers || defaultCe);
      return {
        number: draft.number,
        statement,
        supportText: draft.supportText,
        alternatives: isCe
          ? CE_ALTERNATIVES.map((alternative) => ({ ...alternative }))
          : draft.alternatives,
        kind: (isCe
          ? "ce"
          : draft.alternatives.length >= 2
            ? "multiple"
            : "unknown") as OfficialQuestionKind,
        disciplineLabel: draft.disciplineLabel,
        source: "deterministic" as const,
      };
    })
    .filter((question) => question.statement.length >= 10);

  if (questions.length === 0) {
    warnings.push(
      "Nenhuma questão reconhecida no texto do caderno. Confira se o PDF tem texto selecionável ou cole o texto da prova.",
    );
  }
  return { questions, warnings };
}

// Deduplicação

function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Assinaturas (inteira + prefixo) de um enunciado, para deduplicar. */
export function statementSignatures(statement: string): string[] {
  const normalized = normalizeString(statement || "");
  if (normalized.length < 20) return [];
  return [
    `full:${fnv1a(normalized)}:${normalized.length}`,
    `prefix:${fnv1a(normalized.slice(0, 160))}`,
  ];
}

/**
 * Assinatura gravável num campo único (`statementSignature` da tentativa/
 * do erro): inteira + prefixo unidas por "|". Guardar só a inteira
 * impediria casar com o snippet truncado do Browser (600 chars), cuja
 * inteira nunca iguala a do enunciado completo — o prefixo é a ponte
 * entre fontes. `undefined` quando o enunciado é curto demais.
 */
export function statementSignatureOf(statement: string): string | undefined {
  const signatures = statementSignatures(statement || "");
  return signatures.length ? signatures.join("|") : undefined;
}

/**
 * Lê um `statementSignature` gravado (formato unido acima, assinatura
 * solta, ou legado incompatível — ex.: o `hashTexto` da coleta, que não
 * casa com nada e é descartado aqui em vez de fingir dedup).
 */
export function parseStatementSignatures(
  value: string | null | undefined,
): string[] {
  if (!value) return [];
  return String(value)
    .split("|")
    .map((part) => part.trim())
    .filter((part) => /^(full|prefix):[0-9a-f]{8}(:\d+)?$/.test(part));
}

/** Assinaturas de um registro: as gravadas + as deriváveis do texto. */
export function recordStatementSignatures(record: {
  statementSignature?: string | null;
  statement?: string | null;
  statementSnippet?: string | null;
  statementPending?: boolean;
}): string[] {
  const signatures = new Set(
    parseStatementSignatures(record.statementSignature),
  );
  // Enunciado pendente é só cabeçalho (#id/banca): assinatura dele
  // casaria questões distintas do mesmo cabeçalho.
  if (!record.statementPending) {
    const text = record.statement || record.statementSnippet || "";
    for (const signature of statementSignatures(text)) {
      signatures.add(signature);
    }
  }
  return [...signatures];
}

export function existingSignaturesFrom(statements: string[]): Set<string> {
  const signatures = new Set<string>();
  for (const statement of statements || []) {
    for (const signature of statementSignatures(statement)) {
      signatures.add(signature);
    }
  }
  return signatures;
}

export function isDuplicateStatement(
  statement: string,
  existing: Set<string>,
): boolean {
  return statementSignatures(statement).some((signature) =>
    existing.has(signature),
  );
}

// Matcher de disciplina (aparelho; no servidor o classificador vem antes)

function tokensOf(value: string): Set<string> {
  return new Set(
    normalizeDisciplineKey(value)
      .split(" ")
      .filter((token) => token.length > 2),
  );
}

export function matchDisciplineLabel(
  label: string,
  disciplines: Array<{ id: number; name: string }>,
): { discipline: { id: number; name: string }; confidence: number } | null {
  const clean = collapse(label || "");
  if (!clean || !disciplines?.length) return null;
  const labelKey = normalizeDisciplineKey(clean);
  for (const discipline of disciplines) {
    if (normalizeDisciplineKey(discipline.name) === labelKey) {
      return { discipline, confidence: 1 };
    }
  }
  const labelTokens = tokensOf(clean);
  let best: {
    discipline: { id: number; name: string };
    confidence: number;
  } | null = null;
  for (const discipline of disciplines) {
    const disciplineTokens = tokensOf(discipline.name);
    if (disciplineTokens.size === 0 || labelTokens.size === 0) continue;
    const shared = [...labelTokens].filter((token) =>
      disciplineTokens.has(token),
    ).length;
    const confidence =
      shared / Math.max(labelTokens.size, disciplineTokens.size);
    if (confidence >= 0.6 && (!best || confidence > best.confidence)) {
      best = { discipline, confidence };
    }
  }
  return best;
}

// Validação da extração por IA (fallback quando o determinístico falha)

/**
 * Valida a resposta da IA antes de ela virar prévia: só entra questão com
 * número válido, enunciado mínimo e alternativas íntegras. O gabarito nunca
 * vem da IA — continua vindo do gabarito oficial casado por número.
 */
export function validateAiQuestions(raw: unknown): ParsedOfficialQuestion[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { questions?: unknown })?.questions)
      ? (raw as { questions: unknown[] }).questions
      : [];
  const seen = new Set<number>();
  const questions: ParsedOfficialQuestion[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const number = Number(record.number);
    const statement = collapse(String(record.statement || ""));
    if (!Number.isInteger(number) || number < 1 || number > 400) continue;
    if (seen.has(number) || statement.length < 10) continue;

    const rawAlternatives = Array.isArray(record.alternatives)
      ? record.alternatives
      : [];
    const alternatives: OfficialExamAlternative[] = [];
    for (const alternative of rawAlternatives) {
      if (!alternative || typeof alternative !== "object") continue;
      const alt = alternative as Record<string, unknown>;
      const letter = String(alt.letter || "").toUpperCase();
      const text = collapse(String(alt.text || ""));
      if (!/^[A-E]$/.test(letter) || !text) continue;
      if (alternatives.some((existing) => existing.letter === letter)) continue;
      alternatives.push({ letter, text });
    }
    alternatives.sort((a, b) => a.letter.localeCompare(b.letter));

    const isCe =
      record.kind === "ce" ||
      (alternatives.length === 2 &&
        alternatives[0].letter === "C" &&
        alternatives[1].letter === "E" &&
        /certo/i.test(alternatives[0].text));
    seen.add(number);
    questions.push({
      number,
      statement,
      supportText:
        typeof record.supportText === "string" && record.supportText.trim()
          ? collapse(record.supportText)
          : undefined,
      alternatives: isCe
        ? CE_ALTERNATIVES.map((alternative) => ({ ...alternative }))
        : alternatives,
      kind: isCe ? "ce" : alternatives.length >= 2 ? "multiple" : "unknown",
      disciplineLabel:
        typeof record.disciplineLabel === "string" &&
        record.disciplineLabel.trim()
          ? collapse(record.disciplineLabel)
          : undefined,
      source: "ai",
    });
  }
  return questions.sort((a, b) => a.number - b.number);
}

// Prévia

export function buildOfficialExamPreview(params: {
  questions: ParsedOfficialQuestion[];
  answerKey: AnswerKey;
  existingSignatures?: Set<string>;
  /** Rótulo do caderno -> disciplina resolvida (classificador/matcher). */
  disciplineByLabel?: Map<string, DisciplineAssignment>;
  warnings?: string[];
}): OfficialExamPreview {
  const warnings = [...(params.warnings || [])];
  const existing = params.existingSignatures || new Set<string>();
  const seenNumbers = new Set<number>();
  const seenSignatures = new Set<string>();

  const questions: OfficialExamPreviewQuestion[] = params.questions.map(
    (question) => {
      const issues: string[] = [];
      const entry = params.answerKey[question.number];
      const annulled = Boolean(entry?.annulled);
      let correctAnswer = entry && !entry.annulled ? entry.answer : null;

      let alternatives = question.alternatives;
      let kind = question.kind;
      if (
        alternatives.length === 0 &&
        (correctAnswer === "C" || correctAnswer === "E")
      ) {
        alternatives = CE_ALTERNATIVES.map((alternative) => ({
          ...alternative,
        }));
        kind = "ce";
      }

      if (seenNumbers.has(question.number)) issues.push("numero-duplicado");
      seenNumbers.add(question.number);
      if (!entry) issues.push("sem-gabarito");
      if (annulled) issues.push("anulada");
      if (alternatives.length < 2) issues.push("sem-alternativas");
      if (
        correctAnswer &&
        alternatives.length >= 2 &&
        !alternatives.some(
          (alternative) => alternative.letter === correctAnswer,
        )
      ) {
        issues.push("gabarito-fora-das-alternativas");
        correctAnswer = null;
      }

      const duplicate =
        isDuplicateStatement(question.statement, existing) ||
        statementSignatures(question.statement).some((signature) =>
          seenSignatures.has(signature),
        );
      for (const signature of statementSignatures(question.statement)) {
        seenSignatures.add(signature);
      }
      if (duplicate) issues.push("duplicada");

      const assignment = question.disciplineLabel
        ? params.disciplineByLabel?.get(question.disciplineLabel)
        : undefined;
      const disciplineName =
        assignment?.disciplineName ||
        (question.disciplineLabel
          ? titleCaseLabel(question.disciplineLabel)
          : "Sem disciplina");
      if (!assignment?.disciplineId) issues.push("sem-disciplina");

      const importable =
        Boolean(correctAnswer) &&
        !annulled &&
        alternatives.length >= 2 &&
        !duplicate &&
        !issues.includes("numero-duplicado");

      return {
        ...question,
        alternatives,
        kind,
        correctAnswer,
        annulled,
        duplicate,
        importable,
        issues,
        disciplineId: assignment?.disciplineId ?? null,
        disciplineName,
        topicName: assignment?.topicName,
        classificationConfidence: assignment?.confidence,
      };
    },
  );

  const counts = {
    total: questions.length,
    importable: questions.filter((question) => question.importable).length,
    annulled: questions.filter((question) => question.annulled).length,
    missingAnswerKey: questions.filter((question) =>
      question.issues.includes("sem-gabarito"),
    ).length,
    withoutAlternatives: questions.filter((question) =>
      question.issues.includes("sem-alternativas"),
    ).length,
    duplicates: questions.filter((question) => question.duplicate).length,
    withoutDiscipline: questions.filter((question) =>
      question.issues.includes("sem-disciplina"),
    ).length,
    ce: questions.filter((question) => question.kind === "ce").length,
    multiple: questions.filter((question) => question.kind === "multiple")
      .length,
  };

  const byDisciplineMap = new Map<
    string,
    { name: string; total: number; importable: number }
  >();
  for (const question of questions) {
    const bucket = byDisciplineMap.get(question.disciplineName) || {
      name: question.disciplineName,
      total: 0,
      importable: 0,
    };
    bucket.total += 1;
    if (question.importable) bucket.importable += 1;
    byDisciplineMap.set(question.disciplineName, bucket);
  }

  const answerKeyCount = Object.keys(params.answerKey).length;
  if (answerKeyCount > 0 && counts.missingAnswerKey > 0) {
    warnings.push(
      `${counts.missingAnswerKey} questão(ões) sem gabarito correspondente ficam fora da importação.`,
    );
  }
  if (counts.annulled > 0) {
    warnings.push(
      `${counts.annulled} questão(ões) anulada(s) no gabarito definitivo ficam fora da prova importada.`,
    );
  }
  if (counts.duplicates > 0) {
    warnings.push(
      `${counts.duplicates} questão(ões) já existem no seu banco e serão puladas.`,
    );
  }
  if (counts.withoutDiscipline > 0) {
    warnings.push(
      `${counts.withoutDiscipline} questão(ões) sem disciplina reconhecida: a disciplina do cabeçalho será criada na confirmação, ou ficam como "Sem disciplina".`,
    );
  }

  return {
    questions,
    mode: counts.ce > counts.multiple ? "cebraspe" : "multiple",
    answerKeyCount,
    counts,
    byDiscipline: [...byDisciplineMap.values()].sort(
      (a, b) => b.total - a.total,
    ),
    warnings,
  };
}

export function titleCaseLabel(label: string): string {
  const small = new Set(["de", "da", "do", "das", "dos", "e", "em", "a", "o"]);
  return collapse(label)
    .toLowerCase()
    .split(" ")
    .map((word, index) =>
      index > 0 && small.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}
