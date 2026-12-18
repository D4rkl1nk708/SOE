/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildOfficialExamPreview,
  existingSignaturesFrom,
  matchDisciplineLabel,
  parseAnswerKey,
  parseExamQuestions,
  validateAiQuestions,
} from "../shared/officialExamImport";
import {
  importOfficialExam,
  previewOfficialExam,
} from "../server/officialExamImportService";
import * as storage from "../server/jsonStorage";
import { smartMergeDatabases } from "../shared/merge";

vi.mock("../server/jsonStorage", async () => {
  const actual = (await vi.importActual("../server/jsonStorage")) as any;
  return {
    ...actual,
    getMockExamsByUser: vi.fn(),
    getQuestionErrorsByUser: vi.fn(),
    getDisciplinesByUser: vi.fn(),
    getTopicsByUser: vi.fn(),
    getUserSettings: vi.fn(),
    createDiscipline: vi.fn(),
    createMockExam: vi.fn(),
    isDisciplineNameBlocked: vi.fn(),
  };
});

const MULTIPLE_EXAM = `
CONCURSO PUBLICO - PROVA OBJETIVA
LÍNGUA PORTUGUESA
Texto de apoio para as questões seguintes, com conteúdo suficiente para ser reconhecido como suporte.
1. Assinale a alternativa em que a concordância verbal está correta segundo a norma culta.
A) Fazem dois anos que ele estuda.
B) Houveram muitos candidatos aprovados.
C) Existem vagas para todos os aprovados.
D) Deve haverem soluções para o problema.
E) Podem haver erros no gabarito.
2. A palavra destacada exerce função de sujeito em qual alternativa apresentada abaixo?
A) O aluno entregou a prova.
B) Entregaram a prova ao aluno.
C) A prova foi entregue ontem.
D) Ontem entregaram tudo.
E) Tudo foi entregue.
DIREITO ADMINISTRATIVO
3. Sobre os atos administrativos, assinale a alternativa correta quanto aos seus atributos.
A) A presunção de legitimidade é absoluta.
B) A autoexecutoriedade existe em todos os atos.
C) A imperatividade decorre do poder extroverso.
D) A tipicidade dispensa previsão legal.
E) O motivo nunca pode ser vinculado.
4. Quanto à responsabilidade civil do Estado, assinale a alternativa correta.
A) É sempre subjetiva.
B) Admite excludentes de nexo causal.
C) Dispensa dano comprovado.
D) Não alcança omissões.
E) Exige dolo do agente.
`;

const CE_EXAM = `
CONHECIMENTOS BÁSICOS
DIREITO CONSTITUCIONAL
Julgue os itens seguintes, relativos aos direitos fundamentais, assinalando Certo ou Errado.
1. A casa é asilo inviolável do indivíduo, ninguém nela podendo penetrar sem consentimento do morador.
2. É livre a manifestação do pensamento, sendo permitido o anonimato em qualquer hipótese.
3. Ninguém será privado de direitos por motivo de crença religiosa ou de convicção filosófica.
`;

function buildPdf(lines: string[]): Buffer {
  const escape = (value: string) =>
    value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const content = [
    "BT /F1 11 Tf 50 800 Td",
    ...lines.map(
      (line, index) => `${index === 0 ? "" : "0 -16 Td "}(${escape(line)}) Tj`,
    ),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

describe("parseAnswerKey", () => {
  it("lê pares numerados, tabela e anulada", () => {
    const parsed = parseAnswerKey(
      "GABARITO DEFINITIVO\n1 C 2 A\n3 - ANULADA\nQuestão 4: B\n5) D",
    );
    expect(parsed.format).toBe("numbered");
    expect(parsed.key[1]).toEqual({ answer: "C", annulled: false });
    expect(parsed.key[3]).toEqual({ answer: null, annulled: true });
    expect(parsed.key[4].answer).toBe("B");
    expect(parsed.key[5].answer).toBe("D");
  });

  it("lê sequência pura de letras e de C/E", () => {
    expect(parseAnswerKey("A B C D E A").key[6].answer).toBe("A");
    const ce = parseAnswerKey("C E C X E");
    expect(ce.format).toBe("sequence");
    expect(ce.key[4].annulled).toBe(true);
  });

  it("registra conflito e mantém a primeira resposta", () => {
    const parsed = parseAnswerKey("1 A 2 B 3 C 1 D");
    expect(parsed.key[1].answer).toBe("A");
    expect(parsed.conflicts).toEqual([1]);
  });
});

describe("parseExamQuestions", () => {
  it("extrai múltipla escolha com cabeçalho de disciplina e texto de apoio", () => {
    const { questions } = parseExamQuestions(MULTIPLE_EXAM);
    expect(questions).toHaveLength(4);
    expect(questions[0].disciplineLabel).toBe("LÍNGUA PORTUGUESA");
    expect(questions[0].supportText).toContain("Texto de apoio");
    expect(questions[0].alternatives.map((a) => a.letter)).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
    ]);
    expect(questions[2].disciplineLabel).toBe("DIREITO ADMINISTRATIVO");
    expect(questions.every((q) => q.kind === "multiple")).toBe(true);
  });

  it("extrai itens Certo/Errado pela instrução da prova", () => {
    const { questions } = parseExamQuestions(CE_EXAM);
    expect(questions).toHaveLength(3);
    expect(questions[0].kind).toBe("ce");
    expect(questions[0].alternatives).toEqual([
      { letter: "C", text: "Certo" },
      { letter: "E", text: "Errado" },
    ]);
    expect(questions[0].disciplineLabel).toBe("DIREITO CONSTITUCIONAL");
  });

  it("não parte lista numerada dentro do enunciado fora de sequência", () => {
    const { questions } = parseExamQuestions(`
1. Considere as afirmativas seguintes sobre o tema cobrado nesta questão da prova.
I. Primeira afirmativa do enunciado.
2. Segunda afirmativa que não é uma nova questão do caderno.
A) Apenas I está correta.
B) Apenas II está correta.
C) Ambas estão corretas.
D) Nenhuma está correta.
2. Segunda questão real do caderno, com enunciado completo e alternativas próprias.
A) Primeira alternativa.
B) Segunda alternativa.
C) Terceira alternativa.
D) Quarta alternativa.
`);
    expect(questions.map((q) => q.number)).toEqual([1, 2]);
  });
});

describe("buildOfficialExamPreview", () => {
  it("casa gabarito, marca anulada, sem gabarito e duplicada", () => {
    const { questions } = parseExamQuestions(MULTIPLE_EXAM);
    const preview = buildOfficialExamPreview({
      questions,
      answerKey: parseAnswerKey("1 C 2 A 3 ANULADA").key,
      existingSignatures: existingSignaturesFrom([questions[1].statement]),
    });
    expect(preview.counts.total).toBe(4);
    expect(preview.counts.importable).toBe(1);
    expect(preview.counts.annulled).toBe(1);
    expect(preview.counts.missingAnswerKey).toBe(1);
    expect(preview.counts.duplicates).toBe(1);
    expect(preview.questions[0].correctAnswer).toBe("C");
    expect(preview.byDiscipline.map((item) => item.name)).toContain(
      "Língua Portuguesa",
    );
  });

  it("matcher local reconhece disciplina pelo cabeçalho", () => {
    const matched = matchDisciplineLabel("DIREITO ADMINISTRATIVO", [
      { id: 7, name: "Direito Administrativo" },
      { id: 8, name: "Português" },
    ]);
    expect(matched?.discipline.id).toBe(7);
    expect(matched?.confidence).toBe(1);
  });
});

describe("validateAiQuestions", () => {
  it("descarta questão inválida e nunca aceita gabarito da IA", () => {
    const questions = validateAiQuestions({
      questions: [
        {
          number: 1,
          statement: "Enunciado completo transcrito pela IA da prova.",
          correctAnswer: "A",
          alternatives: [
            { letter: "A", text: "Um" },
            { letter: "B", text: "Dois" },
          ],
        },
        { number: 2, statement: "curto", alternatives: [] },
        {
          number: 1,
          statement: "Duplicada pelo número, deve ser descartada aqui.",
          alternatives: [
            { letter: "A", text: "Um" },
            { letter: "B", text: "Dois" },
          ],
        },
      ],
    });
    expect(questions).toHaveLength(1);
    expect(questions[0]).not.toHaveProperty("correctAnswer");
  });
});

describe("officialExamImportService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(storage.getMockExamsByUser).mockResolvedValue([]);
    vi.mocked(storage.getQuestionErrorsByUser).mockResolvedValue({
      items: [],
      total: 0,
      hasMore: false,
      nextOffset: 0,
    } as any);
    vi.mocked(storage.getDisciplinesByUser).mockResolvedValue([
      { id: 7, name: "Direito Administrativo" },
    ] as any);
    vi.mocked(storage.getTopicsByUser).mockResolvedValue([]);
    vi.mocked(storage.getUserSettings).mockResolvedValue({} as any);
    vi.mocked(storage.isDisciplineNameBlocked).mockReturnValue(false);
    vi.mocked(storage.createDiscipline).mockResolvedValue({ id: 42 });
    vi.mocked(storage.createMockExam).mockImplementation(async (data: any) => ({
      id: 99,
      ...data,
    }));
  });

  it("prévia a partir de PDF do caderno e PDF do gabarito gerados no teste", async () => {
    const examPdf = buildPdf([
      "LINGUA PORTUGUESA",
      "1. Assinale a alternativa correta sobre concordancia verbal na norma culta.",
      "A) Fazem dois anos.",
      "B) Existem vagas para todos.",
      "C) Houveram candidatos.",
      "D) Podem haver erros.",
      "2. Assinale a alternativa correta sobre regencia verbal na norma culta.",
      "A) Assistiu o filme.",
      "B) Assistiu ao filme.",
      "C) Chegou no local.",
      "D) Prefiro mais cafe.",
    ]);
    const keyPdf = buildPdf(["GABARITO DEFINITIVO", "1 B", "2 ANULADA"]);
    const preview = await previewOfficialExam(1, {
      examPdfBase64: examPdf.toString("base64"),
      answerKeyPdfBase64: keyPdf.toString("base64"),
    });
    expect(preview.counts.total).toBe(2);
    expect(preview.counts.importable).toBe(1);
    expect(preview.counts.annulled).toBe(1);
    expect(preview.questions[0].correctAnswer).toBe("B");
  });

  it("importa só após confirmação, criando disciplina do cabeçalho", async () => {
    const preview = await previewOfficialExam(1, {
      examText: MULTIPLE_EXAM,
      answerKeyText: "1 C 2 A 3 C 4 B",
    });
    expect(preview.counts.importable).toBe(4);
    expect(storage.createMockExam).not.toHaveBeenCalled();

    const result = await importOfficialExam(1, {
      name: "Prova oficial de teste",
      banca: "FGV",
      date: "2026-12-01",
      answerKeyText: "1 C 2 A 3 C 4 B",
      questions: preview.questions as unknown as Record<string, unknown>[],
    });
    expect(result.imported).toBe(4);
    expect(result.createdDisciplines).toEqual(["Língua Portuguesa"]);
    const created = vi.mocked(storage.createMockExam).mock.calls[0][0] as any;
    expect(created.status).toBe("in_progress");
    expect(created.correct).toBe(0);
    expect(created.questions).toHaveLength(4);
    expect(created.questions[0].source).toBe("bank");
    expect(created.questions[0].disciplineId).toBe(42);
    expect(created.questions[2].disciplineId).toBe(7);
    expect(created.questions[0].statement).toContain("Texto de apoio");
  });

  it("reimportar a mesma prova pula duplicadas já gravadas", async () => {
    const preview = await previewOfficialExam(1, {
      examText: MULTIPLE_EXAM,
      answerKeyText: "1 C 2 A 3 C 4 B",
    });
    vi.mocked(storage.getMockExamsByUser).mockResolvedValue([
      {
        id: 99,
        questions: preview.questions.map((q) => ({
          statement: q.statement,
        })),
      },
    ] as any);
    await expect(
      importOfficialExam(1, {
        name: "Prova oficial de teste",
        answerKeyText: "1 C 2 A 3 C 4 B",
        questions: preview.questions as unknown as Record<string, unknown>[],
      }),
    ).rejects.toThrow(/Nada para importar/);
  });

  it("fallback por IA transcreve e o gabarito continua oficial", async () => {
    const aiCall = vi.fn(async () =>
      JSON.stringify({
        questions: [
          {
            number: 1,
            statement:
              "Questão transcrita pela IA porque o layout do PDF quebrou o parse.",
            disciplineLabel: "DIREITO ADMINISTRATIVO",
            kind: "multiple",
            alternatives: [
              { letter: "A", text: "Primeira" },
              { letter: "B", text: "Segunda" },
              { letter: "C", text: "Terceira" },
              { letter: "D", text: "Quarta" },
            ],
          },
          {
            number: 2,
            statement:
              "Segunda questão transcrita pela IA a partir do caderno oficial.",
            disciplineLabel: "DIREITO ADMINISTRATIVO",
            kind: "multiple",
            alternatives: [
              { letter: "A", text: "Primeira" },
              { letter: "B", text: "Segunda" },
              { letter: "C", text: "Terceira" },
              { letter: "D", text: "Quarta" },
            ],
          },
          {
            number: 3,
            statement:
              "Terceira questão transcrita pela IA a partir do caderno oficial.",
            disciplineLabel: "DIREITO ADMINISTRATIVO",
            kind: "multiple",
            alternatives: [
              { letter: "A", text: "Primeira" },
              { letter: "B", text: "Segunda" },
              { letter: "C", text: "Terceira" },
              { letter: "D", text: "Quarta" },
            ],
          },
        ],
      }),
    );
    const preview = await previewOfficialExam(
      1,
      {
        examText:
          "Layout quebrado do PDF sem marcadores reconheciveis de questao nem alternativas em linhas proprias, apenas texto corrido da prova oficial inteira.",
        answerKeyText: "1 B 2 C 3 ANULADA",
        useAi: true,
      },
      { aiCall },
    );
    expect(aiCall).toHaveBeenCalled();
    expect(preview.usedAiExtraction).toBe(true);
    expect(preview.counts.importable).toBe(2);
    expect(preview.counts.annulled).toBe(1);
    expect(preview.questions[0].disciplineId).toBe(7);
  });
});

function mergeDatabase(mockExams: unknown[]) {
  return {
    users: [{ id: 1, openId: "local-user", name: "Local", settings: {} }],
    disciplines: [],
    topics: [],
    revisions: [],
    mockExams,
    notes: [],
    flashcards: [],
    questionErrors: [],
    essays: [],
    browserSnapshots: [],
    subjectiveAnswers: [],
    conceptConfusions: [],
    mentorSessions: [],
    cadernosBrowser: {},
    counters: {},
  } as any;
}

describe("merge da prova importada", () => {
  const imported = {
    id: 5,
    userId: 1,
    name: "Prova oficial de teste",
    date: "2026-12-01",
    correct: 0,
    wrong: 0,
    blank: 2,
    totalQuestions: 2,
    score: 0,
    status: "in_progress",
    mode: "multiple",
    questions: [
      {
        id: "oficial-1-x",
        number: 1,
        disciplineId: 7,
        disciplineName: "Direito Administrativo",
        statement: "Enunciado importado da prova oficial para o merge.",
        alternatives: [
          { letter: "A", text: "Um" },
          { letter: "B", text: "Dois" },
        ],
        correctAnswer: "B",
        source: "bank",
      },
    ],
    answers: {},
    createdAt: "2026-12-01T00:00:00.000Z",
  };

  it("sobrevive ao merge com questões e gabarito", () => {
    const merged = smartMergeDatabases(
      mergeDatabase([imported]),
      mergeDatabase([]),
      1,
    ) as any;
    expect(merged.mockExams).toHaveLength(1);
    expect(merged.mockExams[0].questions[0].correctAnswer).toBe("B");
    expect(merged.mockExams[0].status).toBe("in_progress");
  });

  it("versão já respondida vence reimportação fresca de mesmo nome e data", () => {
    const answered = {
      ...imported,
      id: 6,
      correct: 1,
      wrong: 0,
      blank: 1,
      score: 1,
      status: "completed",
      answers: { "oficial-1-x": "B" },
    };
    const merged = smartMergeDatabases(
      mergeDatabase([imported]),
      mergeDatabase([answered]),
      1,
    ) as any;
    expect(merged.mockExams).toHaveLength(1);
    expect(merged.mockExams[0].score).toBe(1);
    expect(merged.mockExams[0].answers).toEqual({ "oficial-1-x": "B" });
  });
});
