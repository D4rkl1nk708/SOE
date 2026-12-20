import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  buildMentorFullContext,
  mentorContextPolicyFragment,
} from "../shared/mentorContext";
import { selectMentorExam } from "../shared/mentorExam";
import { mockExamScore, mockExamScorePct } from "../shared/mockExamStats";
import { buildConcursosView } from "@/components/ConcursosPlano";
import { MentorContextSources } from "@/components/MentorContextPanel";

const NOW = Date.parse("2026-12-18T12:00:00");
const TODAY = "2026-12-18";

describe("nota do simulado pelo modo", () => {
  it("múltipla escolha 40/8/50 é 80%, mesmo com score gravado 32", () => {
    const exam = {
      correct: 40,
      wrong: 8,
      blank: 2,
      totalQuestions: 50,
      score: 32,
      mode: "multiple" as const,
    };
    expect(mockExamScore(exam)).toBe(40);
    expect(mockExamScorePct(exam)).toBe(80);
    const context = buildMentorFullContext({
      now: NOW,
      settings: {
        activeExamId: "a",
        exams: [
          { id: "a", name: "Concurso", date: "2027-02-01", targetScore: 70 },
        ],
      },
      mockExams: [
        { ...exam, name: "Simulado", date: "2026-12-15", status: "completed" },
      ],
    });
    expect(context.mockExams.last).toMatchObject({
      scorePct: 80,
      cutoffPct: 70,
      belowCutoff: false,
    });
    expect(context.promptBlock).toContain("nota de 80%");
    expect(context.promptBlock).not.toContain("64%");
    expect(mentorContextPolicyFragment(context).mockExam?.scorePct).toBe(80);
    const source = context.sources.find((row) => row.id === "simulados");
    expect(source?.detail).toContain("80%");
  });

  it("Certo/Errado desconta erro; sem modo não desconta", () => {
    expect(
      mockExamScorePct({
        correct: 40,
        wrong: 10,
        blank: 0,
        totalQuestions: 50,
        score: 40,
        mode: "cebraspe",
      }),
    ).toBe(60);
    expect(
      mockExamScorePct({
        correct: 40,
        wrong: 10,
        blank: 0,
        totalQuestions: 50,
        score: 30,
      }),
    ).toBe(80);
  });

  it("sem meta cadastrada não afirma abaixo nem acima", () => {
    const context = buildMentorFullContext({
      now: NOW,
      settings: {
        exams: [{ id: "a", name: "Concurso", date: "2027-02-01" }],
      },
      mockExams: [
        {
          name: "Simulado",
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
    });
    expect(context.exam?.targetScore).toBeNull();
    expect(context.mockExams.last?.cutoffPct).toBeNull();
    expect(context.mockExams.last?.belowCutoff).toBeNull();
    expect(context.promptBlock).toContain("sem meta/corte estimado");
    expect(context.promptBlock).not.toContain("70%");
  });
});

describe("concurso do Mentor: uma definição só", () => {
  const settings = {
    activeExamId: "distante",
    exams: [
      { id: "perto", name: "Prova perto", date: "2027-01-10" },
      {
        id: "distante",
        name: "Prova ativa distante",
        date: "2027-03-01",
        targetScore: 65,
      },
      { id: "passada", name: "Prova passada", date: "2026-12-01" },
    ],
  };

  it("ativo vence a próxima data em contexto, Plano e seleção", () => {
    const selected = selectMentorExam(settings, TODAY);
    expect(selected).toMatchObject({
      id: "distante",
      selection: "active",
      daysRemaining: 73,
    });
    const context = buildMentorFullContext({ now: NOW, settings });
    expect(context.exam).toMatchObject({
      id: "distante",
      name: "Prova ativa distante",
      daysRemaining: 73,
      selection: "active",
    });
    const views = buildConcursosView({
      exams: settings.exams,
      activeExamId: "distante",
      today: TODAY,
    });
    expect(views.find((view) => view.isTarget)?.id).toBe("distante");
    expect(views.find((view) => view.isTarget)?.daysRemaining).toBe(73);
  });

  it("sem ativo usa a próxima futura; só passadas/sem data é nenhum", () => {
    expect(selectMentorExam({ exams: settings.exams }, TODAY)).toMatchObject({
      id: "perto",
      selection: "next",
    });
    expect(
      selectMentorExam(
        {
          exams: [
            { id: "p", name: "Passada", date: "2026-12-01" },
            { id: "s", name: "Sem data", date: "" },
          ],
        },
        TODAY,
      ),
    ).toBeNull();
    expect(selectMentorExam({}, TODAY)).toBeNull();
    expect(selectMentorExam({ examName: "Só nome" }, TODAY)).toBeNull();
    expect(selectMentorExam({ examDate: "2027-01-10" }, TODAY)).toBeNull();
    expect(
      selectMentorExam(
        { examName: "Prova legada", examDate: "2027-01-10" },
        TODAY,
      ),
    ).toMatchObject({ name: "Prova legada", selection: "legacy" });
  });

  it("ativo passado continua sendo o do Mentor, dito como passado", () => {
    const context = buildMentorFullContext({
      now: NOW,
      settings: {
        activeExamId: "p",
        exams: [
          { id: "p", name: "Ativa passada", date: "2026-12-13" },
          { id: "f", name: "Futura", date: "2027-02-01" },
        ],
      },
    });
    expect(context.exam).toMatchObject({
      id: "p",
      daysRemaining: -5,
      selection: "active",
    });
    expect(context.promptBlock).toContain("a prova passou há 5 dias");
    expect(context.promptBlock).not.toContain("faltam -5");
  });

  it("painel sem prova do Mentor não inventa nome", () => {
    render(
      <MentorContextSources sources={[]} exam={null} totalConcursos={2} />,
    );
    expect(
      screen.getByText(/Nenhum concurso ativo nem prova futura/),
    ).toBeTruthy();
    expect(screen.queryByText(/Transpetro/)).toBeNull();
  });
});

describe("caderno, flashcards, anotações e falha de leitura", () => {
  it("truncamento rotulado com total real", () => {
    const errors = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      topicId: 11,
      cause: "conceito",
      createdAt: "2026-12-17T10:00:00",
    }));
    const context = buildMentorFullContext({
      now: NOW,
      errors,
      errorsTotal: 137,
      topics: [{ id: 11, disciplineId: 1, name: "Crase" }],
      disciplines: [{ id: 1, name: "Português" }],
    });
    expect(context.errorNotebook).toMatchObject({
      total: 137,
      shown: 50,
      truncated: true,
    });
    const source = context.sources.find((row) => row.id === "caderno_erros");
    expect(source?.count).toBe(137);
    expect(source?.detail).toContain("50 mais recentes");
    expect(context.promptBlock).toContain("137 erros no total");
    expect(context.promptBlock).toContain("não do caderno inteiro");
  });

  it("flashcards e anotações entram no prompt de verdade", () => {
    const context = buildMentorFullContext({
      now: NOW,
      flashcards: [
        {
          id: 1,
          front: "O que é crase?",
          nextReviewDate: "2026-12-18",
          updatedAt: "2026-12-01",
        },
        {
          id: 2,
          front: "Arquivado",
          nextReviewDate: "2026-12-01",
          archived: true,
          updatedAt: "2026-12-01",
        },
      ],
      notes: [{ id: 1, title: "Resumo de crase", updatedAt: "2026-12-10" }],
    });
    expect(context.flashcards).toMatchObject({ total: 2, due: 1, archived: 1 });
    expect(context.promptBlock).toContain("[fonte: flashcards]");
    expect(context.promptBlock).toContain("O que é crase?");
    expect(context.promptBlock).toContain("[fonte: anotacoes]");
    expect(context.promptBlock).toContain("Resumo de crase");
  });

  it("falha de leitura não vira ausência no contexto nem no painel", () => {
    const context = buildMentorFullContext({
      now: NOW,
      unavailableSources: ["simulados", "flashcards"],
    });
    expect(context.unavailableSources).toEqual(["simulados", "flashcards"]);
    const source = context.sources.find((row) => row.id === "simulados");
    expect(source?.status).toBe("error");
    expect(source?.detail).toContain("não quer dizer que esteja vazia");
    expect(context.promptBlock).toContain("Falha de leitura não é ausência");
    expect(context.promptBlock).not.toContain(
      "nenhum simulado concluído com respostas",
    );
    render(<MentorContextSources sources={context.sources} exam={null} />);
    expect(
      screen.getAllByText(/não consegui ler esta fonte agora/i).length,
    ).toBeGreaterThan(0);
  });

  it("sem acerto registrado não sai null% nem 0% inventado", () => {
    const context = buildMentorFullContext({
      now: NOW,
      disciplines: [
        {
          id: 1,
          name: "Português",
          performance: { questionsResolved: 40, accuracy: null },
        },
      ],
    });
    expect(context.performance.accuracy).toBeNull();
    expect(context.promptBlock).toContain("sem acerto registrado");
    expect(context.promptBlock).not.toContain("null%");
    for (const source of context.sources) {
      expect(source.detail).not.toContain("null%");
    }
  });

  it("edital legado só pertence à prova legada", () => {
    const rows = [
      {
        id: "r1",
        discipline: "Português",
        topic: "Crase",
        completed: false,
        topicIds: [11],
      },
    ];
    const legacy = buildMentorFullContext({
      now: NOW,
      settings: {
        examName: "Prova legada",
        examDate: "2027-01-10",
        editalRows: rows,
      },
      topics: [{ id: 11, disciplineId: 1, name: "Crase" }],
      disciplines: [{ id: 1, name: "Português" }],
    });
    expect(legacy.edital?.rows).toBe(1);
    expect(legacy.editalLegacyRows).toBe(0);
    const withExams = buildMentorFullContext({
      now: NOW,
      settings: {
        exams: [{ id: "a", name: "Concurso", date: "2027-02-01" }],
        editalRows: rows,
      },
    });
    expect(withExams.edital).toBeNull();
    expect(withExams.editalLegacyRows).toBe(1);
  });
});
