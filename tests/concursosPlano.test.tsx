import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  buildConcursosView,
  ConcursosPlano,
  diasRestantes,
} from "@/components/ConcursosPlano";
import { MentorContextSources } from "@/components/MentorContextPanel";

const state = vi.hoisted(() => ({
  exams: [] as any[],
  coverage: null as any,
  activeExamId: undefined as string | undefined,
  upsert: vi.fn(async (input: any) => ({
    success: true,
    id: input.id ?? "novo-1",
  })),
  setActive: vi.fn(async (_input: any) => ({ success: true })),
  remove: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/plan", state.navigate],
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      exam: { list: { invalidate: vi.fn() } },
      edital: {
        coverage: { invalidate: vi.fn() },
        overview: { invalidate: vi.fn() },
      },
      dashboard: { getStats: { invalidate: vi.fn() } },
      study: { overview: { invalidate: vi.fn() } },
      mentor: { contextOverview: { invalidate: vi.fn() } },
    }),
    exam: {
      list: {
        useQuery: () => ({
          data: state.exams,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }),
      },
      upsert: {
        useMutation: () => ({
          mutateAsync: state.upsert,
          isPending: false,
        }),
      },
      delete: {
        useMutation: (opts: any = {}) => ({
          mutate: (input: any) => {
            state.remove(input);
            opts.onSuccess?.();
          },
          isPending: false,
        }),
      },
    },
    edital: {
      coverage: {
        useQuery: () => ({
          data: state.coverage,
          isLoading: false,
          isError: false,
        }),
      },
      setActiveExam: {
        useMutation: (opts: any = {}) => ({
          mutate: (input: any) => {
            void state.setActive(input).then(() => opts.onSuccess?.());
          },
          mutateAsync: state.setActive,
          isPending: false,
        }),
      },
    },
    dashboard: {
      getStats: {
        useQuery: () => ({
          data: { settings: { activeExamId: state.activeExamId } },
        }),
      },
    },
  },
}));

function localDateOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

beforeEach(() => {
  state.exams = [];
  state.coverage = {
    activeExamId: null,
    exams: [],
    rows: [],
    totals: { rows: 0, rowsLinked: 0, coveragePercent: 0 },
  };
  state.activeExamId = undefined;
  state.upsert.mockClear();
  state.setActive.mockClear();
  state.remove.mockClear();
  state.navigate.mockClear();
});

describe("buildConcursosView", () => {
  test("ordena futuros, marca prova-alvo e ativo, e separa passados", () => {
    const views = buildConcursosView({
      today: "2026-12-19",
      activeExamId: "receita",
      coverageExamId: "receita",
      activeCoveragePct: 42,
      exams: [
        { id: "passado", name: "Passado", date: "2026-12-01" },
        { id: "receita", name: "Receita", date: "2027-03-21", targetScore: 70 },
        { id: "tce", name: "TCE", date: "2027-01-31" },
        { id: "sem-data", name: "Sem data", date: "" },
      ],
      editalExams: [
        { id: "receita", rows: 100, linkedRows: 40 },
        { id: "tce", rows: 50, linkedRows: 25 },
      ],
    });
    expect(views.map((view) => view.id)).toEqual([
      "tce",
      "receita",
      "sem-data",
      "passado",
    ]);
    // A prova do Mentor é a ativa (Receita), não a próxima (TCE): a mesma
    // definição da sidebar, do painel e do prompt.
    expect(views[0].isTarget).toBe(false);
    expect(views[1].isTarget).toBe(true);
    expect(views[0].coveragePct).toBe(50);
    expect(views[1].isActive).toBe(true);
    expect(views[1].coveragePct).toBe(42);
    expect(views[2].daysRemaining).toBeNull();
    expect(views[3].daysRemaining).toBe(-18);
  });

  test("data inválida não vira contagem inventada", () => {
    expect(diasRestantes("2027-02-30", "2026-12-19")).toBeNull();
    expect(diasRestantes("amanhã", "2026-12-19")).toBeNull();
    expect(diasRestantes("2026-12-19", "2026-12-19")).toBe(0);
  });
});

describe("ConcursosPlano", () => {
  test("lista concursos com dias, edital, cobertura e marcas", () => {
    state.exams = [
      {
        id: "a",
        name: "Receita Federal — Analista",
        date: localDateOffset(30),
        targetScore: 70,
      },
      { id: "b", name: "Concurso antigo", date: localDateOffset(-5) },
    ];
    state.activeExamId = "a";
    state.coverage = {
      activeExamId: "a",
      exams: [
        { id: "a", name: "Receita", rows: 10, linkedRows: 4 },
        { id: "b", name: "Antigo", rows: 0, linkedRows: 0 },
      ],
      rows: [],
      totals: { rows: 10, rowsLinked: 4, coveragePercent: 40 },
    };
    render(<ConcursosPlano />);
    expect(screen.getByRole("heading", { name: "Concursos" })).toBeTruthy();
    expect(screen.getByText("Receita Federal — Analista")).toBeTruthy();
    expect(screen.getByText("Faltam 30 dias")).toBeTruthy();
    expect(screen.getByText("Prova do Mentor")).toBeTruthy();
    expect(screen.getByText("Ativo")).toBeTruthy();
    expect(screen.getByText(/Edital vinculado: 4 de 10/)).toBeTruthy();
    expect(screen.getByText("40% de cobertura")).toBeTruthy();
    expect(screen.getByText("Já passaram")).toBeTruthy();
    expect(screen.getByText("Passou há 5 dias")).toBeTruthy();
    expect(
      screen.getByText("Sem edital vinculado a este concurso."),
    ).toBeTruthy();
  });

  test("estado vazio honesto com ação de cadastro", async () => {
    render(<ConcursosPlano />);
    expect(screen.getByText("Nenhum concurso cadastrado.")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Cadastrar concurso")[0]);
    expect(await screen.findByLabelText("Nome do concurso")).toBeTruthy();
    expect(screen.getByLabelText("Data da prova")).toBeTruthy();
  });

  test("cadastra pelo fluxo existente e marca como ativo", async () => {
    render(<ConcursosPlano />);
    fireEvent.click(screen.getAllByText("Cadastrar concurso")[0]);
    fireEvent.change(await screen.findByLabelText("Nome do concurso"), {
      target: { value: "Novo concurso" },
    });
    fireEvent.change(screen.getByLabelText("Data da prova"), {
      target: { value: "2027-06-01" },
    });
    fireEvent.change(screen.getByLabelText(/Meta/), {
      target: { value: "75" },
    });
    const botoes = screen.getAllByRole("button", {
      name: "Cadastrar concurso",
    });
    fireEvent.click(botoes[botoes.length - 1]);
    await waitFor(() =>
      expect(state.upsert).toHaveBeenCalledWith({
        id: undefined,
        name: "Novo concurso",
        date: "2027-06-01",
        targetScore: 75,
      }),
    );
    await waitFor(() =>
      expect(state.setActive).toHaveBeenCalledWith({ examId: "novo-1" }),
    );
  });

  test("cadastro sem meta não inventa 70%", async () => {
    render(<ConcursosPlano />);
    fireEvent.click(screen.getAllByText("Cadastrar concurso")[0]);
    fireEvent.change(await screen.findByLabelText("Nome do concurso"), {
      target: { value: "Sem meta" },
    });
    fireEvent.change(screen.getByLabelText("Data da prova"), {
      target: { value: "2027-06-01" },
    });
    const botoes = screen.getAllByRole("button", {
      name: "Cadastrar concurso",
    });
    fireEvent.click(botoes[botoes.length - 1]);
    await waitFor(() =>
      expect(state.upsert).toHaveBeenCalledWith({
        id: undefined,
        name: "Sem meta",
        date: "2027-06-01",
        targetScore: null,
      }),
    );
  });

  test("tornar ativo usa setActiveExam existente", async () => {
    state.exams = [
      { id: "a", name: "Um", date: localDateOffset(10) },
      { id: "b", name: "Dois", date: localDateOffset(20) },
    ];
    state.activeExamId = "a";
    state.coverage.exams = [
      { id: "a", rows: 0, linkedRows: 0 },
      { id: "b", rows: 0, linkedRows: 0 },
    ];
    render(<ConcursosPlano />);
    fireEvent.click(screen.getByText("Tornar ativo"));
    await waitFor(() =>
      expect(state.setActive).toHaveBeenCalledWith({ examId: "b" }),
    );
  });
});

describe("painel O que o Mentor vê — concursos", () => {
  test("mostra a prova que o Mentor vê e o total cadastrado", () => {
    const onOpen = vi.fn();
    render(
      <MentorContextSources
        sources={[]}
        exam={{
          id: "receita",
          name: "Receita Federal — Analista",
          date: "2027-03-21",
          daysRemaining: 92,
          targetScore: 70,
          selection: "active",
        }}
        totalConcursos={3}
        onOpenConcursos={onOpen}
      />,
    );
    expect(screen.getByText(/prova que o Mentor vê/)).toBeTruthy();
    expect(screen.getByText("Receita Federal — Analista")).toBeTruthy();
    expect(screen.getByText(/21\/03\/2027 · Faltam 92 dias/)).toBeTruthy();
    expect(screen.getByText(/3 concursos cadastrados/)).toBeTruthy();
    fireEvent.click(screen.getByText("Ver e trocar em Plano · Concursos"));
    expect(onOpen).toHaveBeenCalled();
  });

  test("sem concurso, diz que não há prova-alvo e oferece cadastro", () => {
    render(
      <MentorContextSources
        sources={[]}
        exam={null}
        totalConcursos={0}
        onOpenConcursos={vi.fn()}
      />,
    );
    expect(screen.getByText(/Nenhum concurso cadastrado/)).toBeTruthy();
    expect(screen.getByText("Cadastrar em Plano · Concursos")).toBeTruthy();
  });
});
