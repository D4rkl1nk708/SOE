import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { buildSchedule, generateRandomTests } from "@shared/scheduling";
import { addLocalDays, localDayFrom, localDaysBetween } from "@shared/localDay";
import { formatPlainTextHtml } from "@/lib/sanitize";
import TopicStats from "@/pages/TopicStats";
import { trpc } from "@/lib/trpc";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    dashboard: {
      getStats: { useQuery: vi.fn() },
    },
  },
}));

describe("bugs gerais v21", () => {
  test("intervalo de simulados 0 desativa sem loop infinito", () => {
    const studyDate = new Date(2026, 0, 1, 12);
    const revisions = [{ date: new Date(2026, 0, 26, 12), revisionNumber: 1 }];
    expect(generateRandomTests(studyDate, revisions, 0)).toEqual([]);
    expect(generateRandomTests(studyDate, revisions, -3)).toEqual([]);
    expect(generateRandomTests(studyDate, revisions, Number.NaN)).toEqual([]);

    const schedule = buildSchedule(studyDate, {
      testIntervalDays: 0,
      revisionIntervalDays: 25,
      revisionSecondPhaseDays: 50,
      revisionsEnabled: true,
    });
    expect(schedule).toHaveLength(15);
    expect(schedule.every((activity) => activity.type === "revision")).toBe(
      true,
    );
  });

  test("dia local inexistente não é aceito nem rola para o mês seguinte", () => {
    expect(localDayFrom("2026-02-31")).toBeNull();
    expect(localDayFrom("2026-13-01")).toBeNull();
    expect(localDayFrom("2026-02-28")).toBe("2026-02-28");
    expect(addLocalDays("2026-02-31", 1)).toBe("");
    expect(localDaysBetween("2026-02-31", "2026-03-01")).toBeNaN();
  });

  test("dias até a prova contam dias locais, não meia-noite UTC", () => {
    expect(localDaysBetween("2026-12-18", "2026-12-19")).toBe(1);
    expect(localDaysBetween("2026-12-19", "2026-12-19")).toBe(0);
    expect(localDaysBetween("2026-12-20", "2026-12-19")).toBe(-1);
  });

  test("texto de IA com HTML é escapado antes de virar innerHTML", () => {
    const html = formatPlainTextHtml(
      '**ok** <img src=x onerror="alert(1)">\nsegunda linha',
    );
    expect(html).toContain("<strong>ok</strong>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("<br/>segunda linha");
  });

  test("TopicStats em loading não mostra zeros", () => {
    (trpc.dashboard.getStats.useQuery as any).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    });
    render(<TopicStats />);
    expect(screen.getByText("Carregando performance por tema...")).toBeTruthy();
    expect(screen.queryByText("Temas Mapeados")).toBeNull();
  });

  test("TopicStats em erro oferece tentar de novo, sem fingir vazio", () => {
    (trpc.dashboard.getStats.useQuery as any).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    });
    render(<TopicStats />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Tentar novamente")).toBeTruthy();
    expect(screen.queryByText("Temas Mapeados")).toBeNull();
  });
});
