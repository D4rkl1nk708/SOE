import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MentorContextSources } from "@/components/MentorContextPanel";
import { buildMentorFullContext } from "../shared/mentorContext";

describe("painel O que o Mentor vê", () => {
  it("renderiza fontes, contagens e prioridades da semana", () => {
    const context = buildMentorFullContext({
      now: Date.parse("2026-12-18T12:00:00"),
      settings: {
        activeExamId: "e1",
        exams: [
          {
            id: "e1",
            name: "Concurso",
            date: "2027-01-17",
            editalRows: [
              {
                id: "r1",
                discipline: "Português",
                topic: "Crase",
                completed: false,
                incidencia: 0.3,
                topicIds: [11],
              },
            ],
          },
        ],
      },
      disciplines: [
        {
          id: 1,
          name: "Português",
          performance: { questionsResolved: 40, accuracy: 40 },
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
      ],
      mockExams: [
        {
          id: 1,
          name: "Simulado",
          date: "2026-12-15",
          correct: 20,
          wrong: 20,
          blank: 10,
          totalQuestions: 50,
          status: "completed",
        },
      ],
    });
    render(
      <MentorContextSources
        sources={context.sources}
        weeklyPriorities={context.plan.weeklyPriorities}
      />,
    );
    expect(screen.getByText("Edital do concurso do Mentor")).toBeTruthy();
    expect(screen.getByText("Simulados e gabaritos")).toBeTruthy();
    expect(screen.getByText("Discursivas e redações")).toBeTruthy();
    expect(screen.getByText("40")).toBeTruthy();
    expect(screen.getByText(/nenhuma discursiva registrada/)).toBeTruthy();
    expect(screen.getByText("Prioridades da semana")).toBeTruthy();
    // Português aparece na presença/preview e nas prioridades da semana.
    expect(screen.getAllByText(/Português/).length).toBeGreaterThan(0);
  });
});
