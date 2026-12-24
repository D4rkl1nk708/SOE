import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, test, expect, vi, beforeEach } from "vitest";
import MentorTab from "@/pages/MentorTab";

vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
}));

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const mocks = vi.hoisted(() => ({
  mockGenerateAdaptiveQuestion: vi.fn(),
  mockDiagnoseError: vi.fn(),
  mockSaveSessionResult: vi.fn(),
  mockExecuteAction: vi.fn(),
  mockChat: vi.fn(),
  mockMemoryDelete: vi.fn(),
  // Simula a lista de conversas ainda sem resposta (boot frio).
  threadsPending: false,
  // Guarda o threadId de cada consulta de mensagens: prova qual conversa abriu.
  messageThreadIds: [] as Array<number | undefined>,
  // F2: mensagem do motor e reação enviada ao storage.
  opportunityMessage: false,
  reactedWith: [] as Array<{ opportunityId: number; reaction: string }>,
  messageReactedWith: [] as Array<{
    messageId: number;
    emoji: string | null;
  }>,
}));

const {
  mockGenerateAdaptiveQuestion,
  mockDiagnoseError,
  mockSaveSessionResult,
  mockExecuteAction,
  mockChat,
} = mocks;

vi.mock("@/lib/trpc", () => {
  const mockMutation = (fn?: any, responseData: any = {}) => ({
    useMutation: (hookOpts: any = {}) => ({
      mutate: (d: any, mutOpts: any = {}) => {
        fn?.(d);
        hookOpts?.onSuccess?.(responseData);
        mutOpts?.onSuccess?.(responseData);
      },
      mutateAsync: async (d: any) => {
        fn?.(d);
        return responseData;
      },
      isPending: false,
    }),
  });

  return {
    trpc: {
      useUtils: () => ({
        mentor: { getWeakProfile: { invalidate: vi.fn() } },
        dashboard: { getStats: { invalidate: vi.fn() } },
        topic: { list: { invalidate: vi.fn() } },
      }),
      v10: { updateV10Settings: mockMutation() },
      exam: {
        list: { useQuery: () => ({ data: [], isLoading: false }) },
      },
      dashboard: {
        getStats: {
          useQuery: () => ({
            data: { settings: { aiApiKey: "test-key", aiProvider: "gemini" } },
            isSuccess: true,
            isLoading: false,
          }),
        },
      },
      discipline: {
        list: {
          useQuery: () => ({
            data: [{ id: 1, name: "Discipline 1", color: "#f00" }],
            isLoading: false,
          }),
        },
      },
      topic: {
        list: {
          useQuery: () => ({
            data: { topics: [] },
            isLoading: false,
          }),
        },
      },
      lab: {
        getLibraryStats: {
          useQuery: () => ({
            data: {},
            isLoading: false,
          }),
        },
      },
      mentor: {
        // 6.10.0: a thread do Mentor vem do storage (mock com uma conversa).
        threadList: {
          useQuery: () => {
            if (mocks.threadsPending)
              return {
                data: undefined,
                isSuccess: false,
                isPending: true,
                refetch: vi.fn(),
              };
            return {
              data: [
                {
                  id: 1,
                  userId: 1,
                  title: "Mentor",
                  createdAt: new Date("2026-07-02T10:00:00.000Z").toISOString(),
                  updatedAt: new Date("2026-07-02T10:00:00.000Z").toISOString(),
                  messageCount: 1,
                },
              ],
              isSuccess: true,
              refetch: vi.fn(),
            };
          },
        },
        contextOverview: {
          useQuery: () => ({
            data: { sources: [], plan: { weeklyPriorities: [] } },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
          }),
        },
        efficacy: {
          useQuery: () => ({
            data: undefined,
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
          }),
        },
        threadOpen: mockMutation(null, { thread: { id: 1 }, messages: [] }),
        threadCreate: mockMutation(null, { thread: { id: 2 } }),
        reactOpportunity: mockMutation(
          (d: any) => {
            mocks.reactedWith.push(d);
          },
          {
            updated: true,
            opportunity: { id: 1, state: "accepted" },
          },
        ),
        messageReact: mockMutation(
          (d: any) => {
            mocks.messageReactedWith.push(d);
          },
          { message: { id: 1 } },
        ),
        messageForNotice: {
          useQuery: () => ({ data: null, refetch: vi.fn() }),
        },
        messageMarkRead: mockMutation(),
        proactiveFeedback: mockMutation(),
        threadDelete: mockMutation(null, { deleted: true }),
        messageAppend: mockMutation(null, { message: { id: 1 } }),
        threadMessages: {
          useQuery: (input: { threadId?: number } = {}) => {
            mocks.messageThreadIds.push(input.threadId);
            const isNewThread = input.threadId === 2;
            return {
              data: isNewThread
                ? []
                : mocks.opportunityMessage
                  ? [
                      {
                        id: 20,
                        threadId: 1,
                        role: "assistant",
                        content:
                          "Os erros de Crase se repetem. Português está em 55% de acerto em 11 questões.",
                        createdAt: new Date(
                          "2026-07-02T10:00:00.000Z",
                        ).toISOString(),
                        kind: "oportunidade",
                        opportunity: {
                          id: 9,
                          label: "Erro que se repete",
                          route: "/question-session?topicId=2",
                          state: "offered",
                        },
                        citations: [
                          {
                            field: "questionErrors.last30",
                            label: "Erros recentes",
                            value: "7 erros em 11 questões",
                          },
                        ],
                      },
                    ]
                  : [
                      {
                        id: 10,
                        threadId: 1,
                        role: "assistant",
                        content:
                          "Olá! Sou a **Inteligência Central do SOE**.\n\nComo posso otimizar sua aprovação agora?",
                        createdAt: new Date(
                          "2026-07-02T10:00:00.000Z",
                        ).toISOString(),
                      },
                    ],
              isSuccess: true,
              isPending: false,
              refetch: vi.fn(),
            };
          },
        },
        memoryList: {
          useQuery: () => ({
            data: {
              facts: [
                {
                  id: 1,
                  kind: "goal",
                  key: "objetivo",
                  value: "vou prestar PF",
                  confidence: 0.9,
                  timesSeen: 2,
                  firstSeen: "2026-07-01T10:00:00.000Z",
                  lastSeen: "2026-07-02T10:00:00.000Z",
                  source: "chat",
                },
              ],
              cards: [
                {
                  id: 1,
                  kind: "goal",
                  key: "objetivo",
                  label: "Objetivo",
                  value: "vou prestar PF",
                  since: "2026-07-01T10:00:00.000Z",
                  timesSeen: 2,
                  confidence: 0.9,
                },
              ],
            },
            isLoading: false,
            refetch: vi.fn(),
          }),
        },
        memoryUpsert: mockMutation(null, { facts: [], changed: 1 }),
        memoryDelete: mockMutation(mocks.mockMemoryDelete, { deleted: true }),
        memoryExtract: mockMutation(null, { facts: [] }),
        proactiveTurn: mockMutation(null, { delivered: false }),
        turnList: {
          useQuery: () => ({ data: { turns: [], deliveredToday: 0 } }),
        },
        askLibrarian: mockMutation(null, {
          answer: "Library answer",
          sources: 1,
        }),
        generateCrossfireMock: {
          useMutation: (hookOpts: any = {}) => ({
            mutateAsync: async (d: any) => {
              const data = {
                mockTitle: "Crossfire Mock",
                questions: [
                  {
                    questionId: "cq1",
                    statement: "Crossfire Question?",
                    alternatives: [{ letter: "A", text: "Alt A" }],
                    correctAnswer: "A",
                    topicName: "Topic 1",
                    disciplineName: "Discipline 1",
                    source: "Browser (Legado)",
                  },
                ],
              };
              hookOpts?.onSuccess?.(data);
              return data;
            },
          }),
        },
        generateAdaptiveQuestion: {
          useMutation: (hookOpts: any = {}) => ({
            mutate: (d: any, mutOpts: any = {}) => {
              mocks.mockGenerateAdaptiveQuestion(d);
              const data = {
                questionId: "q1",
                statement: "Test Question?",
                alternatives: [
                  { letter: "A", text: "Alt A" },
                  { letter: "B", text: "Alt B" },
                ],
                correctAnswer: "A",
                topicName: "Topic 1",
                disciplineName: "Discipline 1",
                hint: "A hint",
              };
              hookOpts?.onSuccess?.(data);
              mutOpts?.onSuccess?.(data);
            },
          }),
        },
        diagnoseError: {
          useMutation: (hookOpts: any = {}) => ({
            mutate: (d: any, mutOpts: any = {}) => {
              mocks.mockDiagnoseError(d);
              const data = {
                diagnosis: "Bad logic",
                concept: "Logic",
                rule: "Study more",
                fixationQuestions: [
                  {
                    statement: "Fix?",
                    alternatives: [
                      { letter: "A", text: "Fix A" },
                      { letter: "B", text: "Fix B" },
                    ],
                    correctAnswer: "B",
                    explanation: "Because.",
                  },
                ],
              };
              hookOpts?.onSuccess?.(data);
              mutOpts?.onSuccess?.(data);
            },
          }),
        },
        saveSessionResult: mockMutation(mocks.mockSaveSessionResult),
        getBrowserRegressions: {
          useQuery: () => ({
            data: {
              regressions: [
                {
                  disciplineName: "Discipline 1",
                  topicName: "Topic 1",
                  previousAccuracy: 82,
                  currentAccuracy: 72,
                  delta: -10,
                },
              ],
            },
            isLoading: false,
          }),
        },
        executeAction: mockMutation(mocks.mockExecuteAction, {
          message: "Action accepted",
        }),
        chat: {
          useMutation: (hookOpts: any = {}) => ({
            mutate: (d: any, mutOpts: any = {}) => {
              mocks.mockChat(d);
              const data = {
                reply: "Hello",
                proposals: [
                  { type: "test", description: "Action 1", payload: {} },
                ],
              };
              hookOpts?.onSuccess?.(data);
              mutOpts?.onSuccess?.(data);
            },
            isPending: false,
          }),
        },
      },
    },
  };
});

vi.mock("framer-motion", async () => {
  const actual = await vi.importActual("framer-motion");
  return {
    ...(actual as any),
    AnimatePresence: ({ children }: any) => <>{children}</>,
    motion: {
      div: ({ children, onClick, ...props }: any) => (
        <div onClick={onClick} {...props}>
          {children}
        </div>
      ),
    },
  };
});

vi.mock("react-markdown", () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));

describe("MentorTab Component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.threadsPending = false;
    mocks.messageThreadIds.length = 0;
    mocks.opportunityMessage = false;
    mocks.reactedWith.length = 0;
    mocks.messageReactedWith.length = 0;
  });

  test("no boot, esqueleto no lugar do vazio até a lista de conversas resolver", () => {
    // A queixa do dono: ao abrir o Mentor, o vazio aparecia antes das
    // mensagens. Enquanto a lista não responde, a tela mostra carregamento.
    mocks.threadsPending = true;
    render(<MentorTab />);

    expect(screen.queryByText(/Pergunte ao seu mentor/i)).toBeNull();
    expect(screen.queryByText(/O que eu estudo hoje\?/i)).toBeNull();
    expect(
      screen.getByLabelText(/carregando a conversa/i).getAttribute("aria-busy"),
    ).toBe("true");
  });

  test("Dispensar grava a reação no motor sem recarregar a conversa", async () => {
    mocks.opportunityMessage = true;
    render(<MentorTab />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Dispensar/ })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Dispensar/ }));

    expect(mocks.reactedWith).toEqual([
      { opportunityId: 9, reaction: "dismissed" },
    ]);
    // O estado só muda após confirmação assíncrona do storage.
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/Dispensado/),
    );
    expect(screen.getByText(/Os erros de Crase se repetem/)).toBeTruthy();
  });

  test("Nova conversa pede as mensagens da thread criada antes de a lista trazê-la", async () => {
    render(<MentorTab />);
    await waitFor(() =>
      expect(screen.getByText(/Inteligência Central/)).toBeTruthy(),
    );

    mocks.messageThreadIds.length = 0;
    fireEvent.click(
      screen.getAllByRole("button", { name: "Nova conversa" })[0],
    );

    // A lista ainda é a antiga ([1]); mesmo assim a conversa aberta tem de ser
    // a recém-criada (2). Sem o pendingOpenRef o efeito volta para a primeira.
    await waitFor(() => expect(mocks.messageThreadIds).toContain(2));
    expect(mocks.messageThreadIds).not.toContain(1);
    expect(screen.queryByText(/Inteligência Central/)).toBeNull();
  });

  test("renders MentorTab and interacts with chat and regressions", async () => {
    render(<MentorTab />);

    expect(screen.getByPlaceholderText("Pergunte ao mentor…")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Pergunte ao mentor…"), {
      target: { value: "Quero ajuda" },
    });

    const sendBtn = screen
      .getAllByRole("button")
      .find((b) => b.innerHTML.includes("lucide")); // Hack to find send button
    fireEvent.keyDown(screen.getByPlaceholderText("Pergunte ao mentor…"), {
      key: "Enter",
      code: "Enter",
    });

    await waitFor(() => {
      expect(mockChat).toHaveBeenCalled();
    });

    // Accept proposed action
    await waitFor(() => {
      expect(screen.getByText("Action 1")).toBeTruthy();
    });

    fireEvent.click(screen.getByText(/Aceitar/i));

    expect(mockExecuteAction).toHaveBeenCalled();

    // Test regression mnemonic trigger
    const alertBtn = screen.getByText(/Alertas de Queda/i);
    fireEvent.click(alertBtn);

    await waitFor(() => {
      expect(screen.getByText("Topic 1")).toBeTruthy();
    });

    expect(screen.getByText("82%", { exact: true })).toBeTruthy();
    expect(screen.getByText("72%", { exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Gerar mnemônico para Topic 1" }));

    await waitFor(() => {
      expect(mockChat).toHaveBeenCalledTimes(2);
    });
  });

  test("reagir a uma fala grava o emoji sem disparar resposta", async () => {
    render(<MentorTab />);

    fireEvent.click(
      screen.getByRole("button", { name: /reagir a esta mensagem/i }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: /👍/ }));

    expect(mocks.messageReactedWith).toEqual([{ messageId: 10, emoji: "👍" }]);
    expect(mockChat).not.toHaveBeenCalled();
  });

  test("memória abre pelo botão do cabeçalho, sem depender de tela larga", async () => {
    render(<MentorTab />);

    // O botão existe em qualquer largura e anuncia o painel para o leitor de tela.
    const memoryButton = screen.getByRole("button", {
      name: /o que eu lembro de você/i,
    });
    expect(memoryButton.getAttribute("aria-expanded")).toBe("false");
    expect(memoryButton.textContent).toMatch(/memória/i);

    // Recolhido por padrão: nada de memória na tela antes do clique.
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(memoryButton);

    const dialog = await screen.findByRole("dialog", {
      name: /o que eu lembro de você/i,
    });
    expect(dialog.textContent).toMatch(/vou prestar PF/);
    expect(dialog.textContent).toMatch(/visto 2x/);
    expect(dialog.textContent).toMatch(/confiança 90%/);

    // Apagar o fato a partir do celular.
    fireEvent.click(
      screen.getByRole("button", { name: /apagar fato vou prestar PF/i }),
    );
    expect(mocks.mockMemoryDelete).toHaveBeenCalledWith({ id: 1 });
  });

  test("conversa é anunciada, tem autor, horário e texto no tema certo", () => {
    render(<MentorTab />);

    // O leitor de tela recebe a conversa como região viva.
    const log = screen.getByRole("log", {
      name: /conversa com o mentor soe/i,
    });
    expect(log.getAttribute("aria-live")).toBe("polite");

    // Quem falou e quando: sem isso o histórico vira um bloco de texto solto.
    expect(log.textContent).toMatch(/Mentor SOE/);
    expect(log.querySelector("time")).toBeTruthy();

    // O texto do mentor usa os tokens do tema, não `prose-invert` (que
    // apagava a leitura no tema claro).
    const prose = log.querySelector(".mentor-prose");
    expect(prose).toBeTruthy();
    expect(prose?.className).not.toMatch(/prose-invert/);

    // Campo e envio com nome acessível, sem botão que finge limpar conversa.
    expect(
      screen.getByRole("textbox", { name: /mensagem para o mentor soe/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /enviar mensagem/i }),
    ).toBeTruthy();
    expect(screen.queryByTitle("Limpar conversa")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Nova conversa" }).length,
    ).toBeGreaterThan(0);
  });
});
