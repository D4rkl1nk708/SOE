import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  buildMentorFullContext,
  mentorContextPolicyFragment,
  type MentorContextInput,
} from "../shared/mentorContext";
import { buildMentorSignalsV2 } from "../shared/mentorProactiveV2";
import {
  mentorIntentFallback,
  mentorIntentsWithData,
} from "../shared/mentorWeek";
import { assertRecado, type MentorPolicyData } from "../shared/mentorPolicy";

const NOW = Date.parse("2026-12-18T12:00:00");

function seed(overrides: MentorContextInput = {}): MentorContextInput {
  return {
    now: NOW,
    settings: {
      activeExamId: "exam-1",
      exams: [
        {
          id: "exam-1",
          name: "Concurso Analista",
          date: "2027-01-17",
          targetScore: 65,
          editalRows: [
            {
              id: "r1",
              discipline: "Português",
              topic: "Crase",
              completed: false,
              incidencia: 0.3,
              acerto: 0.4,
              topicIds: [11],
            },
            {
              id: "r2",
              discipline: "Português",
              topic: "Concordância",
              completed: true,
              incidencia: 20,
              topicIds: [12],
            },
            {
              id: "r3",
              discipline: "Direito Administrativo",
              topic: "Atos administrativos",
              completed: false,
              incidencia: 0.25,
              discursiva: true,
            },
            {
              id: "r4",
              discipline: "Informática",
              topic: "Redes",
              completed: false,
              incidencia: 0.05,
              topicIds: [31],
            },
          ],
        },
      ],
      dailyGoalMinutes: 120,
      studyStreak: { current: 5, best: 9, lastStudyDate: "2026-12-18" },
      cycleConfig: {
        type: "weekdays",
        count: 2,
        assignments: [
          { cycleKey: "1", disciplineId: 1 },
          { cycleKey: "2", disciplineId: 2 },
        ],
      },
      studySessionLog: [
        { date: "2026-12-17", durationMin: 60, disciplineId: 1 },
        { date: "2026-12-01", durationMin: 90, disciplineId: 2 },
      ],
    },
    disciplines: [
      {
        id: 1,
        name: "Português",
        performance: { questionsResolved: 100, accuracy: 45 },
      },
      {
        id: 2,
        name: "Direito Administrativo",
        performance: { questionsResolved: 0, accuracy: 0 },
      },
      {
        id: 3,
        name: "Informática",
        performance: { questionsResolved: 80, accuracy: 90 },
      },
    ],
    topics: [
      {
        id: 11,
        disciplineId: 1,
        name: "Crase",
        performance: {
          questionsResolved: 40,
          accuracy: 40,
          correctCount: 16,
          errorCount: 24,
        },
      },
      {
        id: 12,
        disciplineId: 1,
        name: "Concordância",
        performance: {
          questionsResolved: 60,
          accuracy: 50,
          correctCount: 30,
          errorCount: 30,
        },
      },
      {
        id: 31,
        disciplineId: 3,
        name: "Redes",
        performance: {
          questionsResolved: 80,
          accuracy: 90,
          correctCount: 72,
          errorCount: 8,
        },
      },
    ],
    revisions: [
      { id: 1, topicId: 11, scheduledDate: "2026-12-15", completed: false },
      { id: 2, topicId: 31, scheduledDate: "2026-12-18", completed: false },
      { id: 3, topicId: 12, scheduledDate: "2026-12-22", completed: false },
      { id: 4, topicId: 11, scheduledDate: "2026-12-10", completed: true },
    ],
    errors: [
      {
        id: 1,
        topicId: 11,
        disciplineId: 1,
        cause: "conceito",
        errorOrigin: "theory",
        createdAt: "2026-12-17T10:00:00",
      },
      {
        id: 2,
        topicId: 11,
        disciplineId: 1,
        cause: "conceito",
        errorOrigin: "theory",
        createdAt: "2026-12-16T10:00:00",
      },
      {
        id: 3,
        topicId: 31,
        disciplineId: 3,
        cause: "desatencao",
        errorOrigin: "attention",
        createdAt: "2026-10-01T10:00:00",
      },
    ],
    mockExams: [
      {
        id: 1,
        name: "Simulado anterior",
        date: "2026-12-01",
        correct: 30,
        wrong: 15,
        blank: 5,
        totalQuestions: 50,
        score: 15,
        status: "completed",
        mode: "multiple",
      },
      {
        id: 2,
        name: "Simulado de dezembro",
        date: "2026-12-15",
        correct: 26,
        wrong: 20,
        blank: 4,
        totalQuestions: 50,
        score: 6,
        status: "completed",
        mode: "multiple",
        wrapper: { nextFocus: "Crase" },
        questions: [
          ...Array.from({ length: 10 }, (_, index) => ({
            id: `p${index}`,
            disciplineId: 1,
            disciplineName: "Português",
            correctAnswer: "A",
          })),
          ...Array.from({ length: 10 }, (_, index) => ({
            id: `i${index}`,
            disciplineId: 3,
            disciplineName: "Informática",
            correctAnswer: "A",
          })),
        ],
        answers: Object.fromEntries([
          ...Array.from({ length: 10 }, (_, index) => [
            `p${index}`,
            index < 4 ? "A" : "B",
          ]),
          ...Array.from({ length: 10 }, (_, index) => [
            `i${index}`,
            index < 9 ? "A" : "B",
          ]),
        ]),
      },
      {
        id: 3,
        name: "Simulado em andamento",
        date: "2026-12-17",
        correct: 1,
        wrong: 0,
        blank: 49,
        totalQuestions: 50,
        status: "in_progress",
      },
      {
        id: 4,
        name: "Simulado em branco",
        date: "2026-12-16",
        correct: 0,
        wrong: 0,
        blank: 50,
        totalQuestions: 50,
        status: "completed",
      },
    ],
    essays: [
      {
        id: 1,
        title: "Transparência pública",
        status: "corrected",
        createdAt: "2026-11-20T10:00:00",
        updatedAt: "2026-11-20T10:00:00",
        correction: {
          score: 8,
          errors: [{ type: "Gramática", description: "x" }],
          gradeBreakdown: { "Norma Culta": 1.2, Argumentação: 1.8 },
        },
      },
      {
        id: 2,
        title: "Inteligência artificial no serviço público",
        status: "corrected",
        createdAt: "2026-11-27T10:00:00",
        updatedAt: "2026-11-27T10:00:00",
        correction: {
          score: 6.5,
          errors: [{ type: "Gramática", description: "y" }],
          gradeBreakdown: { "Norma Culta": 0.8, Argumentação: 1.6 },
        },
      },
    ],
    subjectiveAnswers: [
      {
        id: 1,
        topicName: "Atos administrativos",
        disciplineName: "Direito Administrativo",
        score: 7,
        createdAt: "2026-11-25T10:00:00",
      },
    ],
    flashcards: [
      { id: 1, nextReviewDate: "2026-12-18", updatedAt: "2026-12-01" },
      { id: 2, nextReviewDate: "2026-12-25", updatedAt: "2026-12-02" },
    ],
    notes: [{ id: 1, title: "Resumo", updatedAt: "2026-12-10" }],
    ...overrides,
  };
}

function policyFrom(input: MentorContextInput): MentorPolicyData {
  const context = buildMentorFullContext(input);
  return {
    daysToExam: context.exam?.daysRemaining ?? undefined,
    ...mentorContextPolicyFragment(context),
  };
}

describe("mentorContext: fotografia completa dos dados reais", () => {
  it("monta edital, simulado, discursiva, erros, revisões e plano", () => {
    const context = buildMentorFullContext(seed());
    expect(context.exam).toMatchObject({
      name: "Concurso Analista",
      daysRemaining: 30,
      targetScore: 65,
    });
    expect(context.edital).toMatchObject({
      rows: 4,
      rowsCompleted: 1,
      rowsLinked: 3,
      coveragePercent: 75,
      hasDiscursiva: true,
    });
    expect(context.edital?.emptyBlocks).toContain("Direito Administrativo");
    expect(context.edital?.topRows[0]).toMatchObject({
      topic: "Crase",
      incidenciaPct: 30,
      acertoPct: 40,
      linkedTopics: ["Crase"],
    });
    // Incidência em escala 0-100 também normaliza.
    expect(
      context.edital?.topRows.find((row) => row.topic === "Concordância")
        ?.incidenciaPct,
    ).toBe(20);
    expect(context.performance.totalResolved).toBe(180);
    expect(context.performance.weakTopics[0].topic).toBe("Crase");
    expect(context.mockExams).toMatchObject({
      total: 4,
      countable: 2,
      trendDeltaPct: -8,
    });
    expect(context.mockExams.last).toMatchObject({
      name: "Simulado de dezembro",
      scorePct: 52,
      cutoffPct: 65,
      belowCutoff: true,
      weakestDiscipline: "Português",
      weakestAccuracy: 40,
      nextFocus: "Crase",
    });
    expect(context.essays).toMatchObject({
      corrected: 2,
      subjective: 1,
      lastScore: 6.5,
      trendDelta: -1.5,
      weakestCriterion: "Norma Culta",
      dominantErrorType: "Gramática",
    });
    expect(context.errorNotebook).toMatchObject({
      total: 3,
      last30d: 2,
      dominantCause: "conceito",
    });
    expect(context.revisions).toMatchObject({
      // Pendente = vencida + de hoje; a futura entra só no total em aberto.
      pending: 2,
      openTotal: 3,
      overdue: 1,
      dueToday: 1,
      next7d: 2,
    });
    expect(context.plan.cycleDisciplines).toEqual([
      "Português",
      "Direito Administrativo",
    ]);
    expect(context.plan.minutes7d).toEqual([
      { discipline: "Português", minutes: 60 },
    ]);
    const counts = Object.fromEntries(
      context.sources.map((source) => [source.id, source.count]),
    );
    expect(counts).toMatchObject({
      edital: 4,
      questoes: 180,
      simulados: 2,
      discursivas: 3,
      caderno_erros: 3,
      revisoes: 3,
      flashcards: 2,
      anotacoes: 1,
    });
  });

  it("prompt cita fonte por fato e não inventa o que falta", () => {
    const context = buildMentorFullContext(seed());
    for (const marker of [
      "[fonte: edital]",
      "[fonte: simulados]",
      "[fonte: discursivas]",
      "[fonte: caderno_erros]",
      "[fonte: revisoes]",
      "[fonte: plano]",
      "[fonte: flashcards]",
      "[fonte: anotacoes]",
      "cobertura de 75%",
      "nota de 52%",
      "meta/corte estimado de 65%",
      "Norma Culta",
    ]) {
      expect(context.promptBlock).toContain(marker);
    }
    const empty = buildMentorFullContext({ now: NOW });
    expect(empty.promptBlock).toContain("nenhum edital importado");
    expect(empty.promptBlock).toContain("nenhum simulado concluído");
    expect(empty.promptBlock).toContain("nenhuma discursiva");
    expect(empty.promptBlock).toContain("nenhum concurso ativo nem prova futura cadastrada");
    expect(empty.sources.every((source) => source.count === 0)).toBe(true);
  });

  it("edital legado sem dono e prova ativa fora de ordem", () => {
    const legacy = buildMentorFullContext(
      seed({
        settings: {
          exams: [
            { id: "a", name: "Prova distante", date: "2027-06-01" },
            { id: "b", name: "Prova ativa", date: "2027-02-01" },
          ],
          activeExamId: "b",
          editalRows: [
            {
              id: "x",
              discipline: "Português",
              topic: "Crase",
              completed: false,
              topicIds: [11],
            },
          ],
        },
      }),
    );
    expect(legacy.exam?.name).toBe("Prova ativa");
    // Edital legado com concursos cadastrados não tem dono conhecido:
    // não é atribuído ao ativo nem à próxima prova.
    expect(legacy.edital).toBeNull();
    expect(legacy.editalLegacyRows).toBe(1);
    expect(legacy.promptBlock).toContain("sem concurso vinculado");
    expect(legacy.mockExams.last?.cutoffPct).toBeNull();
    expect(legacy.mockExams.last?.belowCutoff).toBeNull();
  });

  it("nota líquida Cebraspe usa acertos menos erros", () => {
    const context = buildMentorFullContext(
      seed({
        mockExams: [
          {
            id: 9,
            name: "Cebraspe",
            date: "2026-12-10",
            correct: 40,
            wrong: 10,
            blank: 0,
            totalQuestions: 50,
            score: 30,
            status: "completed",
            mode: "cebraspe",
          },
        ],
      }),
    );
    expect(context.mockExams.last?.scorePct).toBe(60);
  });

  it("prioridade semanal: incidência x fraqueza, urgência e determinismo", () => {
    const context = buildMentorFullContext(seed());
    const priorities = context.plan.weeklyPriorities;
    expect(priorities[0].discipline).toBe("Português");
    expect(priorities[0].reason).toContain("incidência");
    expect(priorities[0].reason).toContain("faltam 30 dias");
    const informatica = priorities.find(
      (row) => row.discipline === "Informática",
    );
    expect(priorities[0].score).toBeGreaterThan(informatica!.score);
    // Mesma entrada, mesma saída.
    expect(buildMentorFullContext(seed()).plan.weeklyPriorities).toEqual(
      priorities,
    );
    // Prova mais perto sobe a prioridade de todos os blocos.
    const nearer = buildMentorFullContext(
      seed({
        settings: {
          ...(seed().settings as any),
          exams: [
            {
              ...(seed().settings as any).exams[0],
              date: "2026-12-25",
            },
          ],
        },
      }),
    );
    expect(nearer.plan.weeklyPriorities[0].score).toBeGreaterThan(
      priorities[0].score,
    );
  });

  it("paridade: mesma fotografia e mesmo prompt nos dois caminhos", () => {
    const first = buildMentorFullContext(seed());
    const second = buildMentorFullContext(seed());
    expect(second).toEqual(first);
    const root = path.resolve(__dirname, "..");
    const server = fs.readFileSync(
      path.join(root, "server/mentorRouter.ts"),
      "utf8",
    );
    const client = fs.readFileSync(
      path.join(root, "client/src/lib/localDb.ts"),
      "utf8",
    );
    for (const source of [server, client]) {
      expect(source).toContain("buildMentorFullContext");
      expect(source).toContain("mentorContextPolicyFragment");
      expect(source).toContain("mentorContext.promptBlock");
    }
  });
});

describe("sinais novos do Mentor: disparam e calam pelo dado", () => {
  it("simulado abaixo da meta, discursiva em queda e edital descoberto", () => {
    const data = policyFrom(
      seed({
        settings: {
          ...(seed().settings as any),
          exams: [
            {
              ...(seed().settings as any).exams[0],
              editalRows: [
                ...(seed().settings as any).exams[0].editalRows,
                {
                  id: "r5",
                  discipline: "Direito Administrativo",
                  topic: "Licitações",
                  completed: false,
                },
                {
                  id: "r6",
                  discipline: "Direito Administrativo",
                  topic: "Contratos",
                  completed: false,
                },
              ],
            },
          ],
        },
      }),
    );
    const intents = buildMentorSignalsV2(data).map((signal) => signal.intent);
    expect(intents).toContain("simulado");
    expect(intents).toContain("discursiva");
    expect(intents).toContain("edital_cobertura");
    const withData = mentorIntentsWithData(data);
    expect(withData).toContain("simulado");
    expect(withData).toContain("discursiva");
    expect(withData).toContain("edital_cobertura");
    for (const intent of ["simulado", "discursiva", "edital_cobertura"] as const) {
      const text = mentorIntentFallback(intent, data);
      expect(text).toBeTruthy();
      expect(assertRecado(text!, { data }).ok).toBe(true);
    }
  });

  it("cala quando simulado passa da meta, discursiva sobe e cobertura é alta", () => {
    const data = policyFrom(
      seed({
        mockExams: [
          {
            id: 1,
            name: "Simulado bom",
            date: "2026-12-15",
            correct: 40,
            wrong: 8,
            blank: 2,
            totalQuestions: 50,
            score: 32,
            status: "completed",
            mode: "multiple",
          },
        ],
        essays: [
          {
            id: 1,
            title: "Tema",
            status: "corrected",
            createdAt: "2026-12-10T10:00:00",
            updatedAt: "2026-12-10T10:00:00",
            correction: { score: 7, errors: [], gradeBreakdown: {} },
          },
          {
            id: 2,
            title: "Tema 2",
            status: "corrected",
            createdAt: "2026-12-16T10:00:00",
            updatedAt: "2026-12-16T10:00:00",
            correction: { score: 8, errors: [], gradeBreakdown: {} },
          },
        ],
        subjectiveAnswers: [],
      }),
    );
    const intents = buildMentorSignalsV2(data).map((signal) => signal.intent);
    expect(intents).not.toContain("simulado");
    expect(intents).not.toContain("discursiva");
    expect(intents).not.toContain("edital_cobertura");
  });

  it("sem meta, bloco fraco do simulado dispara; bloco mediano cala", () => {
    const base: MentorPolicyData = {
      mockExam: {
        scorePct: 70,
        weakestDiscipline: "Português",
        weakestAccuracy: 40,
      },
    };
    expect(buildMentorSignalsV2(base).map((s) => s.intent)).toContain(
      "simulado",
    );
    const ok: MentorPolicyData = {
      mockExam: {
        scorePct: 70,
        weakestDiscipline: "Português",
        weakestAccuracy: 60,
      },
    };
    expect(buildMentorSignalsV2(ok).map((s) => s.intent)).not.toContain(
      "simulado",
    );
  });

  it("discursiva nunca treinada só chama se ela está no caminho", () => {
    const irrelevant: MentorPolicyData = {
      daysToExam: 200,
      essayTraining: { count: 0, editalHasDiscursiva: false },
    };
    expect(buildMentorSignalsV2(irrelevant).map((s) => s.intent)).not.toContain(
      "discursiva",
    );
    const inEdital: MentorPolicyData = {
      daysToExam: 200,
      essayTraining: { count: 0, editalHasDiscursiva: true },
    };
    expect(buildMentorSignalsV2(inEdital).map((s) => s.intent)).toContain(
      "discursiva",
    );
    const stale: MentorPolicyData = {
      daysToExam: 45,
      essayTraining: { count: 3, daysSinceLast: 21 },
    };
    const signal = buildMentorSignalsV2(stale).find(
      (row) => row.intent === "discursiva",
    );
    expect(signal?.fact).toContain("21 dias");
    expect(signal?.action.route).toBeTruthy();
  });

  it("edital descoberto fala longe da prova e sem prova (cobertura é fato)", () => {
    // 6.10.25: gate honesto — cobertura baixa fala sem exigir data.
    const far: MentorPolicyData = {
      daysToExam: 120,
      editalCoverage: { coveragePercent: 20, rows: 10, rowsLinked: 2 },
    };
    expect(buildMentorSignalsV2(far).map((s) => s.intent)).toContain(
      "edital_cobertura",
    );
    const noExam: MentorPolicyData = {
      editalCoverage: { coveragePercent: 20, rows: 10, rowsLinked: 2 },
    };
    expect(buildMentorSignalsV2(noExam).map((s) => s.intent)).toContain(
      "edital_cobertura",
    );
    const near: MentorPolicyData = { ...far, daysToExam: 20 };
    const signal = buildMentorSignalsV2(near).find(
      (row) => row.intent === "edital_cobertura",
    );
    expect(signal?.fact).toContain("20%");
    expect(signal?.action.route).toBe("/edital");
  });

  it("sem dado nenhum, nenhum sinal novo", () => {
    expect(buildMentorSignalsV2(policyFrom({ now: NOW }))).toEqual([]);
    expect(mentorIntentsWithData(policyFrom({ now: NOW }))).toEqual([]);
  });
});
