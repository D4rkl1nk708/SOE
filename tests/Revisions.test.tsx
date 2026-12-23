import { buildRevisionScreen } from "@shared/revisionScreen";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, test, expect, vi, beforeEach } from "vitest";
import React from "react";
import Revisions from "@/pages/Revisions";
import { trpc } from "@/lib/trpc";
import { format } from "date-fns";

// O filtro do card do Mentor vem da URL da tela.
const wouterMock = vi.hoisted(() => ({ search: "", navigate: vi.fn() }));
vi.mock("wouter", () => ({
  useSearch: () => wouterMock.search,
  useLocation: () => ["/revisions", wouterMock.navigate],
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: vi.fn(),
    revision: {
      list: { useQuery: vi.fn() },
      markCompleted: { useMutation: vi.fn() },
      markIgnored: { useMutation: vi.fn() },
      // v6.9.11 (A1): guard de espaçamento ao entrar em /revisions.
      applySpacingGuard: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    topic: {
      list: { useQuery: vi.fn() },
    },
    dashboard: {
      getStats: { useQuery: vi.fn() },
    },
    // 6.10.25: card de coalescência da dívida antiga.
    study: {
      revisionScreen: { useQuery: vi.fn() },
      coalesceReviewDebtPreview: {
        useQuery: () => ({ data: undefined, refetch: vi.fn() }),
      },
      coalesceReviewDebt: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      undoCoalesceReviewDebt: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    v10: {
      updateV10Settings: { useMutation: vi.fn() },
    },
  },
}));

vi.mock("@/components/ui/card", () => ({
  Card: ({ children, className }: any) => (
    <div className={className}>{children}</div>
  ),
  CardContent: ({ children, className }: any) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: any) => <div>{children}</div>,
  TabsList: ({ children }: any) => <div>{children}</div>,
  TabsTrigger: ({ children }: any) => <button>{children}</button>,
  TabsContent: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: any) => <span>{children}</span>,
}));
vi.mock("@/components/ui/checkbox", () => ({
  Checkbox: ({ checked, onCheckedChange }: any) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onCheckedChange(e.target.checked)}
    />
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick }: any) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock("@/components/ui/input", () => ({
  Input: (props: any) => <input {...props} />,
}));
vi.mock("@/components/ui/label", () => ({
  Label: ({ children }: any) => <label>{children}</label>,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: any) => <div>{children}</div>,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <div>{children}</div>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
  DialogDescription: ({ children }: any) => <div>{children}</div>,
  useDialogComposition: () => ({
    isComposing: () => false,
    setComposing: () => {},
    justEndedComposing: () => false,
    markCompositionEnd: () => {},
  }),
}));

vi.mock("@/components/RecallRatingDialog", () => ({
  RecallRatingDialog: ({ open, topicName }: any) =>
    open ? <div data-testid="recall-dialog">Rating for {topicName}</div> : null,
}));
vi.mock("@/components/PreExamBanner", () => ({
  PreExamBanner: () => <div>PreExamBanner</div>,
}));
vi.mock("@/components/SleepWarning", () => ({
  SleepWarning: () => <div>SleepWarning</div>,
}));
vi.mock("@/components/TeachYourselfMode", () => ({
  TeachYourselfMode: ({ open, topicName }: any) =>
    open ? <div data-testid="teach-dialog">Teaching {topicName}</div> : null,
}));

vi.mock("lucide-react", () => ({
  EyeOff: () => <span data-testid="icon-eye-off" />,
  CheckCircle2: () => <span data-testid="icon-check" />,
  Clock: () => <span data-testid="icon-clock" />,
  AlertCircle: () => <span data-testid="icon-alert" />,
  Eye: () => <span data-testid="icon-eye" />,
  Settings2: () => <span data-testid="icon-settings" />,
  CalendarClock: () => <span data-testid="icon-calendar" />,
  Brain: () => <span data-testid="icon-brain" />,
  Star: () => <span data-testid="icon-star" />,
  CheckIcon: () => <span data-testid="icon-check-small" />,
}));

describe("Revisions Component - Simple", () => {
  const today = format(new Date(), "yyyy-MM-dd");
  const mockTopics = {
    topics: [{ id: 101, name: "Atos Administrativos", disciplineId: 1 }],
    disciplines: [{ id: 1, name: "Direito Admin", color: "#f00" }],
  };

  // v6.9.8 (item 2.1): a tela invalida o conjunto completo via
  // `invalidateStudyState`; o fake de utils precisa cobrir todos os caches.
  const invalidateAll = () => vi.fn();
  const mockUtils = {
    revision: { list: { invalidate: invalidateAll() } },
    dashboard: { getStats: { invalidate: invalidateAll() } },
    study: {
      revisionScreen: { invalidate: invalidateAll() },
      overview: { invalidate: invalidateAll() },
      masterySnapshot: { invalidate: invalidateAll() },
      calibration: { invalidate: invalidateAll() },
      attemptTrends: { invalidate: invalidateAll() },
      recentSessions: { invalidate: invalidateAll() },
    },
    calendar: {
      getData: { invalidate: invalidateAll() },
      getActivities: { invalidate: invalidateAll() },
    },
    history: { get: { invalidate: invalidateAll() } },
    browser: { liveActivity: { invalidate: invalidateAll() } },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    wouterMock.search = "";
    wouterMock.navigate.mockClear();
    (trpc.useUtils as any).mockReturnValue(mockUtils);
    (trpc.topic.list.useQuery as any).mockReturnValue({ data: mockTopics });
    vi.mocked(trpc.study.revisionScreen.useQuery).mockImplementation(
      (input) => {
        const old = (trpc.revision.list.useQuery as any)();
        if (typeof input === "symbol") return old;
        const { topics, disciplines } = (trpc.topic.list.useQuery as any)()
          .data;
        return {
          ...old,
          data: old.isLoading
            ? undefined
            : buildRevisionScreen(
                (old.data ?? []).map((row: any) => ({
                  type: "revision",
                  ...row,
                })),
                topics,
                disciplines,
                {},
                input,
              ),
        } as ReturnType<typeof trpc.study.revisionScreen.useQuery>;
      },
    );
    (trpc.dashboard.getStats.useQuery as any).mockReturnValue({ data: {} });
    (trpc.revision.markCompleted.useMutation as any).mockImplementation(
      ({ onSuccess }: any) => ({
        mutate: (vars: any) =>
          act(() => {
            onSuccess?.(null, vars);
          }),
      }),
    );
    (trpc.v10.updateV10Settings.useMutation as any).mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
    });
    (trpc.revision.markIgnored.useMutation as any).mockImplementation(
      ({ onSuccess }: any) => ({
        mutate: (vars: any) =>
          act(() => {
            onSuccess?.(null, vars);
          }),
      }),
    );
  });

  test("renders and can mark as completed", () => {
    const revs = [
      {
        id: 1,
        topicId: 101,
        scheduledDate: today,
        completed: false,
        ignored: false,
      },
    ];
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: revs,
      isLoading: false,
    });

    render(<Revisions />);
    expect(screen.getAllByText("Atos Administrativos").length).toBeGreaterThan(
      0,
    );

    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    expect(screen.getByTestId("recall-dialog")).toBeTruthy();
  });

  test("renders and can mark as ignored", () => {
    const revs = [
      {
        id: 1,
        topicId: 101,
        scheduledDate: today,
        completed: false,
        ignored: false,
      },
    ];
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: revs,
      isLoading: false,
    });

    render(<Revisions />);
    const all = screen.getAllByTestId("icon-eye-off");
    fireEvent.click(all[all.length - 1].closest("button")!);
    expect(mockUtils.revision.list.invalidate).toHaveBeenCalled();
  });

  const twoTopics = {
    topics: [
      { id: 101, name: "Atos Administrativos", disciplineId: 1 },
      { id: 102, name: "Outro Tema", disciplineId: 1 },
    ],
    disciplines: [{ id: 1, name: "Direito Admin", color: "#f00" }],
  };
  const twoRevisions = [
    {
      id: 1,
      topicId: 101,
      scheduledDate: today,
      completed: false,
      ignored: false,
    },
    {
      id: 2,
      topicId: 102,
      scheduledDate: today,
      completed: false,
      ignored: false,
    },
  ];

  test("com topicId na URL mostra só o tópico e o aviso, com volta para tudo", () => {
    wouterMock.search = "?topicId=101";
    (trpc.topic.list.useQuery as any).mockReturnValue({ data: twoTopics });
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: twoRevisions,
      isLoading: false,
    });

    render(<Revisions />);

    expect(screen.getByRole("status").textContent).toMatch(
      /Mostrando só Atos Administrativos/,
    );
    expect(screen.getAllByText("Atos Administrativos").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Outro Tema")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Ver todas as revisões/ }),
    );
    expect(wouterMock.navigate).toHaveBeenCalledWith("/revisions");
  });

  test("sem topicId mostra a lista inteira e nenhum aviso", () => {
    (trpc.topic.list.useQuery as any).mockReturnValue({ data: twoTopics });
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: twoRevisions,
      isLoading: false,
    });

    render(<Revisions />);

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByText("Atos Administrativos").length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("Outro Tema").length).toBeGreaterThan(0);
  });

  test("topicId inexistente cai na lista inteira, sem erro", () => {
    wouterMock.search = "?topicId=999";
    (trpc.topic.list.useQuery as any).mockReturnValue({ data: twoTopics });
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: twoRevisions,
      isLoading: false,
    });

    render(<Revisions />);

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByText("Atos Administrativos").length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("Outro Tema").length).toBeGreaterThan(0);
  });

  test("can trigger teach yourself", () => {
    const revs = [
      {
        id: 1,
        topicId: 101,
        scheduledDate: today,
        completed: false,
        ignored: false,
      },
    ];
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: revs,
      isLoading: false,
    });

    render(<Revisions />);
    fireEvent.click(screen.getAllByTestId("icon-brain")[0].closest("button")!);
    expect(screen.getByTestId("teach-dialog")).toBeTruthy();
  });

  test("handles loading and empty states", () => {
    const { rerender } = render(<Revisions />);
    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: undefined,
      isLoading: true,
    });
    rerender(<Revisions />);
    expect(screen.getByText(/Carregando/)).toBeTruthy();

    (trpc.revision.list.useQuery as any).mockReturnValue({
      data: [],
      isLoading: false,
    });
    rerender(<Revisions />);
    expect(screen.getByText(/Nenhuma revisão programada/)).toBeTruthy();
  });
});
