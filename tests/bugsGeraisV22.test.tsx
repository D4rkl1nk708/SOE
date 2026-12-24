import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  calculateRevisionDates,
  getScheduleParams,
  isValidRevisionSecondPhaseDays,
} from "@shared/scheduling";
import StudyHub from "@/pages/StudyHub";
import CienciaDosEstudos from "@/pages/CienciaDosEstudos";
import SOEAnalytics from "@/pages/SOEAnalytics";
import { trpc } from "@/lib/trpc";

vi.mock("wouter", () => ({
  Link: ({ href, children }: any) => <a href={href}>{children}</a>,
}));

vi.mock("@/lib/openBrowser", () => ({
  openBrowser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    auth: { me: { useQuery: vi.fn() } },
    dashboard: { getStats: { useQuery: vi.fn() } },
    revision: { list: { useQuery: vi.fn() } },
    questionError: { list: { useQuery: vi.fn() } },
    mockExam: { list: { useQuery: vi.fn() } },
    import: { getICalUrl: { useQuery: vi.fn() } },
    study: {
      importCaderno: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    v10: {
      getPeakHours: { useQuery: vi.fn() },
      getEmotionCorrelation: { useQuery: vi.fn() },
      getDisciplineRebalance: { useQuery: vi.fn() },
      getForgettingVelocity: { useQuery: vi.fn() },
      logEmotion: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    mentor: {
      generateDeepAnalysis: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));

const loading = () => ({
  data: undefined,
  isLoading: true,
  isError: false,
  refetch: vi.fn(),
});
const failed = () => ({
  data: undefined,
  isLoading: false,
  isError: true,
  refetch: vi.fn(),
});

function setAllQueries(state: () => unknown) {
  const t = trpc as any;
  for (const q of [
    t.dashboard.getStats,
    t.auth.me,
    t.revision.list,
    t.questionError.list,
    t.mockExam.list,
    t.import.getICalUrl,
    t.v10.getPeakHours,
    t.v10.getEmotionCorrelation,
    t.v10.getDisciplineRebalance,
    t.v10.getForgettingVelocity,
  ]) {
    q.useQuery.mockImplementation(state);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("revisionSecondPhaseDays fora da faixa", () => {
  test("a regra aceita só 1..365 finito", () => {
    expect(isValidRevisionSecondPhaseDays(1)).toBe(true);
    expect(isValidRevisionSecondPhaseDays(50)).toBe(true);
    expect(isValidRevisionSecondPhaseDays(365)).toBe(true);
    for (const bad of [0, -5, 366, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isValidRevisionSecondPhaseDays(bad)).toBe(false);
    }
    expect(isValidRevisionSecondPhaseDays("50")).toBe(false);
    expect(isValidRevisionSecondPhaseDays(undefined)).toBe(false);
  });

  test("settings com valor inválido caem no padrão de 50", () => {
    for (const bad of [0, -30, 9999, Number.NaN]) {
      expect(
        getScheduleParams({ revisionSecondPhaseDays: bad })
          .revisionSecondPhaseDays,
      ).toBe(50);
    }
    expect(
      getScheduleParams({ revisionSecondPhaseDays: 40 })
        .revisionSecondPhaseDays,
    ).toBe(40);
  });

  test("params montados na mão com <= 0 não agendam para trás", () => {
    const studyDate = new Date(2026, 0, 1, 12);
    const revisions = calculateRevisionDates(studyDate, {
      testIntervalDays: 3,
      revisionIntervalDays: 25,
      revisionSecondPhaseDays: -10,
      revisionsEnabled: true,
    });
    expect(revisions).toHaveLength(15);
    for (let i = 1; i < revisions.length; i++) {
      expect(revisions[i].date.getTime()).toBeGreaterThan(
        revisions[i - 1].date.getTime(),
      );
    }
    const phase2GapDays =
      (revisions[6].date.getTime() - revisions[5].date.getTime()) / 86400000;
    expect(phase2GapDays).toBe(50);
  });
});

describe("loading/erro não viram vazio nem zero", () => {
  test("StudyHub carregando não inventa contagens", () => {
    setAllQueries(loading);
    render(<StudyHub />);
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("em dia")).toBeNull();
    expect(screen.queryByText("nenhuma")).toBeNull();
    expect(screen.queryByText(/48 cartões/)).toBeNull();
  });

  test("StudyHub em erro mostra alerta com retry, sem fingir zero", () => {
    setAllQueries(failed);
    render(<StudyHub />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Tentar novamente")).toBeTruthy();
    expect(screen.queryByText("em dia")).toBeNull();
    expect(screen.queryByText("nenhuma")).toBeNull();
  });

  test("Ciência dos Estudos carregando não diz dados insuficientes", () => {
    setAllQueries(loading);
    render(<CienciaDosEstudos />);
    expect(screen.getByRole("status").textContent).toContain("Carregando");
    expect(screen.queryByText("Dados insuficientes")).toBeNull();
  });

  test("Ciência dos Estudos em erro oferece retry", () => {
    setAllQueries(failed);
    render(<CienciaDosEstudos />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Tentar novamente")).toBeTruthy();
    expect(screen.queryByText("Dados insuficientes")).toBeNull();
  });

  test("SOEAnalytics carregando anuncia, sem zeros", () => {
    setAllQueries(loading);
    render(<SOEAnalytics />);
    expect(screen.getByRole("status").textContent).toContain(
      "Carregando a análise",
    );
    expect(screen.queryByText(/Dados insuficientes/)).toBeNull();
  });

  test("SOEAnalytics em erro não gira para sempre", () => {
    setAllQueries(failed);
    render(<SOEAnalytics />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Tentar novamente")).toBeTruthy();
    expect(screen.queryByText(/Dados insuficientes/)).toBeNull();
  });
});
