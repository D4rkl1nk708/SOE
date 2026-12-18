/**
 * Importação de prova oficial no servidor: caderno + gabarito fornecidos
 * pelo aluno (PDF ou texto colado), prévia com contagens e gravação só após
 * confirmação.
 *
 * Reaproveita o que já existe: extração de PDF (`./pdfText`), classificador
 * de questões do Browser (`./browserQuestionClassifier`, local primeiro e IA
 * por último, uma vez por cabeçalho de seção), provedores de IA
 * (`./aiProviders`) apenas como fallback de extração quando o parse
 * determinístico não reconhece as questões, e o modelo de simulado
 * (`MockExam.questions`), que já tem Dexie, merge e backup. Questão
 * importada não entra no caderno de erros: ela ainda não foi respondida, e
 * `saveQuestionError` geraria evento de erro para cada uma.
 */
import { callAiProvider, type AiProvider } from "./aiProviders";
import { parseAiJson } from "./aiJson";
import { classifyBrowserQuestion } from "./browserQuestionClassifier";
import * as storage from "./jsonStorage";
import { extractPdfText } from "./pdfText";
import { bancaPaceSeconds } from "../shared/examPace";
import { localDayISO } from "../shared/localDay";
import {
  buildOfficialExamPreview,
  existingSignaturesFrom,
  matchDisciplineLabel,
  parseAnswerKey,
  parseExamQuestions,
  statementSignatures,
  titleCaseLabel,
  validateAiQuestions,
  type DisciplineAssignment,
  type OfficialExamPreview,
  type ParsedOfficialQuestion,
} from "../shared/officialExamImport";
import type { SimuladoQuestion } from "../shared/types";

export interface OfficialExamSourceInput {
  examText?: string;
  examPdfBase64?: string;
  answerKeyText?: string;
  answerKeyPdfBase64?: string;
  /** Fallback de extração por IA quando o parse determinístico falha. */
  useAi?: boolean;
}

export interface OfficialExamImportInput extends OfficialExamSourceInput {
  name: string;
  banca?: string;
  date?: string;
  /** Questões da prévia confirmada pelo aluno; revalidadas aqui. */
  questions: unknown[];
}

export interface OfficialExamDeps {
  /** Injetável nos testes; default chama o provedor configurado do aluno. */
  aiCall?: (prompt: string) => Promise<string>;
}

const MAX_PDF_BASE64_CHARS = 35_000_000;
const AI_CHUNK_CHARS = 9_000;
const AI_MAX_CHUNKS = 10;

async function loadSourceText(
  text: string | undefined,
  pdfBase64: string | undefined,
  label: string,
): Promise<string> {
  if (pdfBase64) {
    if (pdfBase64.length > MAX_PDF_BASE64_CHARS) {
      throw new Error(`O PDF ${label} é grande demais para importar.`);
    }
    const buffer = Buffer.from(pdfBase64, "base64");
    const { text: extracted } = await extractPdfText(buffer);
    if (extracted.trim().length < 20) {
      throw new Error(
        `O PDF ${label} não tem texto selecionável (parece digitalizado). Cole o texto ou use outro arquivo.`,
      );
    }
    return extracted;
  }
  return text || "";
}

async function existingStatements(userId: number): Promise<string[]> {
  const statements: string[] = [];
  const exams = await storage.getMockExamsByUser(userId);
  for (const exam of exams) {
    for (const question of exam.questions || []) {
      if (question?.statement) statements.push(question.statement);
    }
  }
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const result = await storage.getQuestionErrorsByUser(userId, {
      limit: 200,
      offset,
    });
    for (const error of result.items) {
      if (error.statement) statements.push(error.statement);
    }
    if (!result.hasMore) break;
    offset = result.nextOffset;
  }
  return statements;
}

async function classifyLabels(
  userId: number,
  questions: ParsedOfficialQuestion[],
): Promise<Map<string, DisciplineAssignment>> {
  const assignments = new Map<string, DisciplineAssignment>();
  const labels = [
    ...new Set(
      questions
        .map((question) => question.disciplineLabel)
        .filter((label): label is string => Boolean(label)),
    ),
  ];
  if (labels.length === 0) return assignments;

  const [disciplines, topics, settings] = await Promise.all([
    storage.getDisciplinesByUser(userId),
    storage.getTopicsByUser(userId),
    storage.getUserSettings(userId),
  ]);

  for (const label of labels) {
    const sample = questions.find(
      (question) => question.disciplineLabel === label,
    );
    const classification = await classifyBrowserQuestion({
      userId,
      browserDiscipline: label,
      browserLabel: label,
      statementSnippet: sample?.statement.slice(0, 600),
      disciplines,
      topics,
      settings: {
        browserDisciplineAliases: settings?.browserDisciplineAliases,
        browserTopicAliases: settings?.browserTopicAliases,
        browserLabelAiCache: settings?.browserLabelAiCache,
        aiProvider: settings?.aiProvider,
        aiApiKey: settings?.aiApiKey,
      },
    });
    const disciplineId =
      classification.disciplineId ??
      classification.suggestion?.disciplineId ??
      null;
    const discipline = disciplines.find((item) => item.id === disciplineId);
    if (discipline) {
      const topic = topics.find(
        (item) =>
          item.id ===
          (classification.topicId ?? classification.suggestion?.topicId),
      );
      assignments.set(label, {
        disciplineId: discipline.id,
        disciplineName: discipline.name,
        topicName: topic?.name,
        confidence: classification.confidence,
      });
      continue;
    }
    const matched = matchDisciplineLabel(label, disciplines);
    if (matched) {
      assignments.set(label, {
        disciplineId: matched.discipline.id,
        disciplineName: matched.discipline.name,
        confidence: matched.confidence,
      });
    }
  }
  return assignments;
}

function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length && chunks.length < AI_MAX_CHUNKS) {
    chunks.push(text.slice(start, start + AI_CHUNK_CHARS));
    start += AI_CHUNK_CHARS - 500;
  }
  return chunks;
}

/**
 * Fallback de extração por IA: transcreve as questões do trecho, sem
 * inventar gabarito. A resposta passa por `validateAiQuestions` e só
 * completa números que o parse determinístico não reconheceu.
 */
export async function extractQuestionsWithAi(
  examText: string,
  aiCall: (prompt: string) => Promise<string>,
): Promise<{ questions: ParsedOfficialQuestion[]; truncated: boolean }> {
  const chunks = chunkText(examText);
  const truncated =
    examText.length > AI_CHUNK_CHARS * AI_MAX_CHUNKS - 500 * AI_MAX_CHUNKS;
  const collected: ParsedOfficialQuestion[] = [];
  for (const chunk of chunks) {
    const prompt = `Transcreva as questões de prova do trecho abaixo, exatamente como estão, sem resolver e sem inventar gabarito.

Retorne APENAS um JSON válido neste formato:
{"questions":[{"number":1,"statement":"enunciado completo","supportText":"texto de apoio, se houver","disciplineLabel":"cabeçalho da seção, se houver","kind":"multiple","alternatives":[{"letter":"A","text":"..."}]}]}

Regras:
- "kind" é "ce" para item Certo/Errado (alternatives vazio) e "multiple" para múltipla escolha.
- Inclua só questões completas do trecho; ignore instruções, cabeçalhos de página e gabarito.
- Não inclua a resposta correta em nenhum campo.

TRECHO:
${chunk}`;
    const raw = await aiCall(prompt);
    collected.push(...validateAiQuestions(parseAiJson(raw)));
  }
  const byNumber = new Map<number, ParsedOfficialQuestion>();
  for (const question of collected) {
    if (!byNumber.has(question.number)) byNumber.set(question.number, question);
  }
  return {
    questions: [...byNumber.values()].sort((a, b) => a.number - b.number),
    truncated,
  };
}

export async function previewOfficialExam(
  userId: number,
  input: OfficialExamSourceInput,
  deps: OfficialExamDeps = {},
): Promise<OfficialExamPreview & { usedAiExtraction: boolean }> {
  const [examText, answerKeyText] = await Promise.all([
    loadSourceText(input.examText, input.examPdfBase64, "do caderno"),
    loadSourceText(
      input.answerKeyText,
      input.answerKeyPdfBase64,
      "do gabarito",
    ),
  ]);
  if (examText.trim().length < 50) {
    throw new Error(
      "Envie o PDF do caderno de questões ou cole o texto da prova.",
    );
  }
  if (answerKeyText.trim().length < 3) {
    throw new Error("Envie o PDF do gabarito ou cole o gabarito definitivo.");
  }

  const parsedKey = parseAnswerKey(answerKeyText);
  const parsed = parseExamQuestions(examText);
  const warnings = [...parsed.warnings];
  let questions = parsed.questions;
  let usedAiExtraction = false;

  const recognizable = questions.filter(
    (question) => question.alternatives.length >= 2,
  ).length;
  const deterministicWeak =
    questions.length < 3 || recognizable < questions.length / 2;

  if (input.useAi && deterministicWeak) {
    const settings = await storage.getUserSettings(userId);
    const apiKey = settings?.aiApiKey || "";
    if (!deps.aiCall && !apiKey) {
      warnings.push(
        "A extração determinística reconheceu poucas questões e não há chave de IA configurada para o fallback. Configure em Perfil > Configurações de IA ou cole o texto da prova.",
      );
    } else {
      const aiCall =
        deps.aiCall ??
        ((prompt: string) =>
          callAiProvider(
            (settings?.aiProvider || "gemini") as AiProvider,
            apiKey,
            prompt,
            4096,
          ));
      try {
        const extracted = await extractQuestionsWithAi(examText, aiCall);
        const known = new Set(questions.map((question) => question.number));
        const added = extracted.questions.filter(
          (question) => !known.has(question.number),
        );
        if (added.length > 0) {
          questions = [...questions, ...added].sort(
            (a, b) => a.number - b.number,
          );
          usedAiExtraction = true;
          warnings.push(
            `${added.length} questão(ões) foram transcritas pela IA porque o parse determinístico não as reconheceu. Confira a prévia antes de confirmar.`,
          );
        }
        if (extracted.truncated) {
          warnings.push(
            "O caderno é longo e a extração por IA cobriu só o início. Questões do fim podem faltar na prévia.",
          );
        }
      } catch (error) {
        warnings.push(
          `A extração por IA falhou (${error instanceof Error ? error.message : String(error)}). A prévia usa só o parse determinístico.`,
        );
      }
    }
  } else if (deterministicWeak) {
    warnings.push(
      "Poucas questões foram reconhecidas automaticamente. Ative a extração por IA ou cole o texto da prova para melhorar a prévia.",
    );
  }

  if (parsedKey.format === "empty") {
    warnings.push(
      "Não reconheci o formato do gabarito. Cole como pares numerados (1 A 2 B 3 C...) ou sequência de letras.",
    );
  }
  if (parsedKey.conflicts.length > 0) {
    warnings.push(
      `O gabarito traz respostas conflitantes para a(s) questão(ões) ${parsedKey.conflicts.join(", ")}; valeu a primeira ocorrência.`,
    );
  }

  const [assignments, statements] = await Promise.all([
    classifyLabels(userId, questions),
    existingStatements(userId),
  ]);

  const preview = buildOfficialExamPreview({
    questions,
    answerKey: parsedKey.key,
    existingSignatures: existingSignaturesFrom(statements),
    disciplineByLabel: assignments,
    warnings,
  });
  return { ...preview, usedAiExtraction };
}

export async function importOfficialExam(
  userId: number,
  input: OfficialExamImportInput,
): Promise<{
  examId: number;
  imported: number;
  skipped: number;
  createdDisciplines: string[];
  mode: "cebraspe" | "multiple";
}> {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Dê um nome à prova importada.");

  const answerKeyText = await loadSourceText(
    input.answerKeyText,
    input.answerKeyPdfBase64,
    "do gabarito",
  );
  const parsedKey = parseAnswerKey(answerKeyText);

  const validated = validateAiQuestions(
    (input.questions || []).map((question) => {
      const record = (question || {}) as Record<string, unknown>;
      return { ...record, kind: record.kind };
    }),
  );
  if (validated.length === 0) {
    throw new Error("Nenhuma questão válida para importar.");
  }

  const previewByNumber = new Map<number, Record<string, unknown>>();
  for (const question of input.questions || []) {
    const record = (question || {}) as Record<string, unknown>;
    const number = Number(record.number);
    if (Number.isInteger(number) && !previewByNumber.has(number)) {
      previewByNumber.set(number, record);
    }
  }

  const [disciplines, statements] = await Promise.all([
    storage.getDisciplinesByUser(userId),
    existingStatements(userId),
  ]);
  const assignments = new Map<string, DisciplineAssignment>();
  for (const question of validated) {
    if (!question.disciplineLabel) continue;
    const record = previewByNumber.get(question.number);
    const claimedId = Number(record?.disciplineId);
    const claimed = disciplines.find((item) => item.id === claimedId);
    if (claimed) {
      assignments.set(question.disciplineLabel, {
        disciplineId: claimed.id,
        disciplineName: claimed.name,
        topicName:
          typeof record?.topicName === "string" ? record.topicName : undefined,
      });
    }
  }
  const classified = await classifyLabels(userId, validated);
  for (const [label, assignment] of classified) {
    if (!assignments.has(label)) assignments.set(label, assignment);
  }

  const preview = buildOfficialExamPreview({
    questions: validated,
    answerKey: parsedKey.key,
    existingSignatures: existingSignaturesFrom(statements),
    disciplineByLabel: assignments,
  });
  const importable = preview.questions.filter(
    (question) => question.importable,
  );
  if (importable.length === 0) {
    throw new Error(
      "Nada para importar: confira o gabarito e as duplicadas na prévia.",
    );
  }

  const createdDisciplines: string[] = [];
  const disciplineIdByName = new Map<string, number>();
  const resolveDisciplineId = async (
    question: (typeof importable)[number],
  ): Promise<number> => {
    if (question.disciplineId) return question.disciplineId;
    const label = question.disciplineLabel;
    if (!label) return 0;
    const displayName = titleCaseLabel(label);
    const cached = disciplineIdByName.get(displayName);
    if (cached) return cached;
    if (storage.isDisciplineNameBlocked(userId, displayName)) return 0;
    const { id } = await storage.createDiscipline({
      userId,
      name: displayName,
      color: "#3B82F6",
      weight: 1,
    });
    disciplineIdByName.set(displayName, id);
    if (!disciplines.some((item) => item.id === id)) {
      createdDisciplines.push(displayName);
    }
    return id;
  };

  const questions: SimuladoQuestion[] = [];
  for (const question of importable) {
    const disciplineId = await resolveDisciplineId(question);
    const signature = statementSignatures(question.statement)[0] || "";
    questions.push({
      id: `oficial-${question.number}-${signature.replace(/[^a-z0-9]/gi, "")}`,
      number: question.number,
      disciplineId,
      disciplineName: question.disciplineName,
      topicName: question.topicName,
      banca: input.banca?.trim() || undefined,
      statement: question.supportText
        ? `${question.supportText}\n\n${question.statement}`
        : question.statement,
      alternatives: question.alternatives,
      correctAnswer: question.correctAnswer as string,
      source: "bank",
    });
  }

  const date =
    input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date)
      ? input.date
      : localDayISO();
  const pace = bancaPaceSeconds(input.banca);
  const exam = await storage.createMockExam({
    userId,
    name,
    date,
    correct: 0,
    wrong: 0,
    blank: questions.length,
    totalQuestions: questions.length,
    score: 0,
    questions,
    answers: {},
    status: "in_progress",
    mode: preview.mode,
    durationMinutes: Math.max(1, Math.ceil((questions.length * pace) / 60)),
  });

  return {
    examId: exam.id,
    imported: questions.length,
    skipped: preview.questions.length - questions.length,
    createdDisciplines,
    mode: preview.mode,
  };
}
