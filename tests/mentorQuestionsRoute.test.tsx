/**
 * O card do Mentor chega em `/question-session?topicId=`. A prova tem de ser
 * do primeiro render: sessão aberta, disciplina e tema preenchidos, INICIAR
 * habilitado, e a URL vencendo qualquer prefill velho de sessionStorage.
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ search: "", uiMode: "focused" }));

vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  useSearch: () => state.search,
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

const TOPICS = [
  { id: 7, name: "Análise Combinatória", disciplineId: 1 },
  { id: 8, name: "Crase", disciplineId: 2 },
];
const DISCIPLINES = [
  { id: 1, name: "Raciocínio Lógico", color: "#ff0000" },
  { id: 2, name: "Português", color: "#00ff00" },
];

vi.mock("@/lib/trpc", () => {
  const query = (data: any) => ({
    data,
    isLoading: false,
    isSuccess: true,
    refetch: vi.fn(),
  });
  const proxy: any = new Proxy(function () {}, {
    get: (_target, prop) => {
      if (prop === "useQuery") {
        return (input: any) => {
          void input;
          return query(undefined);
        };
      }
      if (prop === "useMutation") {
        return () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn().mockResolvedValue({}),
          isPending: false,
          isLoading: false,
        });
      }
      if (prop === "useUtils") return () => proxy;
      return proxy;
    },
  });
  return {
    trpc: new Proxy(function () {}, {
      get: (_target, prop) => {
        const path = String(prop);
        if (path === "dashboard")
          return {
            getStats: {
              useQuery: () =>
                query({ stats: { settings: { uiMode: state.uiMode } } }),
            },
          };
        if (path === "topic")
          return {
            list: {
              useQuery: (input: any) =>
                query({
                  topics: input?.disciplineId
                    ? TOPICS.filter(
                        (topic) => topic.disciplineId === input.disciplineId,
                      )
                    : TOPICS,
                }),
            },
            setPerformance: {
              useMutation: () => ({ mutate: vi.fn(), isPending: false }),
            },
            addStudyTime: {
              useMutation: () => ({ mutate: vi.fn(), isPending: false }),
            },
            update: {
              useMutation: () => ({ mutate: vi.fn(), isPending: false }),
            },
          };
        if (path === "discipline")
          return {
            list: { useQuery: () => query(DISCIPLINES) },
            update: {
              useMutation: () => ({ mutate: vi.fn(), isPending: false }),
            },
          };
        return proxy;
      },
    }),
  };
});

import QuestionSession from "@/pages/QuestionSession";

beforeEach(() => {
  state.search = "";
  state.uiMode = "focused";
  Object.defineProperty(window, "innerWidth", {
    value: 1024,
    configurable: true,
  });
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => cleanup());

describe("primeiro clique do card na sessão de questões", () => {
  it("abre na sessão, preenche disciplina/tema e habilita o INICIAR no focado", async () => {
    sessionStorage.setItem(
      "qs_prefill",
      JSON.stringify({
        topicId: 8,
        disciplineId: 2,
        topicName: "Direitos Fundamentais",
      }),
    );
    state.search = "?topicId=7";

    render(<QuestionSession />);

    await waitFor(() =>
      expect(screen.getByText("Registro manual (opcional)")).toBeTruthy(),
    );
    expect(
      (screen.getByTestId("discipline-select") as HTMLSelectElement).value,
    ).toBe("1");
    expect(
      (screen.getByTestId("topic-select") as HTMLSelectElement).value,
    ).toBe("7");
    expect(screen.queryByText("Direitos Fundamentais")).toBeNull();
    expect(sessionStorage.getItem("qs_prefill")).toBeNull();

    const iniciar = screen.getByRole("button", {
      name: /INICIAR/i,
    }) as HTMLButtonElement;
    expect(iniciar.disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(iniciar));
  });

  it("no clássico também abre na sessão no primeiro render", async () => {
    state.uiMode = "complete";
    state.search = "?topicId=7";

    render(<QuestionSession />);

    await waitFor(() =>
      expect(screen.getByText("Registro manual (opcional)")).toBeTruthy(),
    );
    const iniciar = screen.getByRole("button", {
      name: /INICIAR/i,
    }) as HTMLButtonElement;
    expect(iniciar.disabled).toBe(false);
  });

  it("trocar de disciplina não faz a frase de tema morto mentir", async () => {
    state.search = "?topicId=7";

    render(<QuestionSession />);

    await waitFor(() =>
      expect(screen.getByTestId("discipline-select")).toBeTruthy(),
    );
    fireEvent.change(screen.getByTestId("discipline-select"), {
      target: { value: "2" },
    });

    await waitFor(() =>
      expect(
        (screen.getByTestId("discipline-select") as HTMLSelectElement).value,
      ).toBe("2"),
    );
    expect(
      screen.queryByText(
        "Esse assunto não existe mais. Escolha disciplina e tema.",
      ),
    ).toBeNull();
  });

  it("no celular ancora o topo do cartão, não o botão", async () => {
    Object.defineProperty(window, "innerWidth", {
      value: 360,
      configurable: true,
    });
    state.search = "?topicId=7";

    render(<QuestionSession />);

    await waitFor(() =>
      expect(screen.getByText("Registro manual (opcional)")).toBeTruthy(),
    );
    await waitFor(() => {
      const calls = (Element.prototype.scrollIntoView as any).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0][0]).toMatchObject({
        block: "start",
        behavior: "auto",
      });
    });
    // O INICIAR fica fora da dobra: o anel tem de aparecer no primeiro campo.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId("discipline-select"),
      ),
    );
  });

  it("anuncia o assunto preenchido e nomeia os dois campos", async () => {
    state.search = "?topicId=7";
    render(<QuestionSession />);

    await waitFor(() =>
      expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
        "Assunto Análise Combinatória preenchido. Já dá para iniciar.",
      ),
    );
    expect(screen.getByLabelText(/Disciplina/i)).toBe(
      screen.getByTestId("discipline-select"),
    );
    expect(screen.getByLabelText(/Tema \/ Assunto/i)).toBe(
      screen.getByTestId("topic-select"),
    );
  });

  it("os dois campos têm anel de foco visível, não só outline-none", async () => {
    state.search = "?topicId=7";
    render(<QuestionSession />);
    await waitFor(() =>
      expect(screen.getByTestId("discipline-select")).toBeTruthy(),
    );

    for (const id of ["discipline-select", "topic-select"]) {
      const className = screen.getByTestId(id).className;
      // `outline-none` sozinho foi o defeito: o anel tem de existir junto.
      expect(className).toContain("focus:ring-2");
      expect(className).toContain("focus:ring-[var(--primary)]");
    }
  });

  it("retentativa de foco não rola nem rouba o cursor de um campo", async () => {
    state.search = "?topicId=7";
    render(<QuestionSession />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /INICIAR/i }),
      ),
    );
    const scrollCalls = (Element.prototype.scrollIntoView as any).mock.calls
      .length;

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    window.dispatchEvent(new Event("focus"));

    expect(document.activeElement).toBe(input);
    expect((Element.prototype.scrollIntoView as any).mock.calls.length).toBe(
      scrollCalls,
    );
    input.remove();
  });

  it("retentativa de foco age no BODY e não rola a página", async () => {
    state.search = "?topicId=7";
    render(<QuestionSession />);
    const iniciar = screen.getByRole("button", {
      name: /INICIAR/i,
    }) as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement).toBe(iniciar));
    const scrollCalls = (Element.prototype.scrollIntoView as any).mock.calls
      .length;

    iniciar.blur();
    expect(document.activeElement).toBe(document.body);
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => expect(document.activeElement).toBe(iniciar));
    expect((Element.prototype.scrollIntoView as any).mock.calls.length).toBe(
      scrollCalls,
    );
  });

  it("tema morto mostra a frase e mantém o INICIAR travado", async () => {
    state.search = "?topicId=99999";

    render(<QuestionSession />);

    await waitFor(() =>
      expect(
        screen.getByText(
          "Esse assunto não existe mais. Escolha disciplina e tema.",
        ),
      ).toBeTruthy(),
    );
    expect(
      (screen.getByRole("button", { name: /INICIAR/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("topicId não numérico conta como ausente e não inventa seleção", async () => {
    state.search = "?topicId=abc";

    render(<QuestionSession />);

    await waitFor(() => expect(screen.queryByText(/Treinos/)).toBeTruthy());
    // Sem topicId válido não abre a sessão nem inventa seleção.
    expect(screen.queryByTestId("discipline-select")).toBeNull();
    expect(
      screen.queryByText(
        "Esse assunto não existe mais. Escolha disciplina e tema.",
      ),
    ).toBeNull();
  });
});
