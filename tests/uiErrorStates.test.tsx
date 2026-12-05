import { render, screen, fireEvent } from "@testing-library/react";
import { describe, test, expect, vi, afterEach } from "vitest";
import ErrorBoundary from "@/components/ErrorBoundary";
import RouteFallback from "@/components/RouteFallback";

/**
 * Estados de tela (UI/UX v6.9.20): carregamento de rota lazy e erro de tela.
 * Cobre a copy em português, o anúncio para leitor de tela e a ação de repetir.
 * Sem jest-dom: a suíte do projeto usa os matchers padrão do chai.
 */

function Boom({ error }: { error: Error }): never {
  throw error;
}

const CHUNK_ERROR = new Error(
  "Failed to fetch dynamically imported module: /assets/MentorTab-abc.js",
);

describe("RouteFallback", () => {
  test("anuncia o carregamento para leitor de tela", () => {
    render(<RouteFallback />);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText(/Carregando a tela/i)).toBeTruthy();
  });

  test("mostra esqueleto, não spinner solto", () => {
    const { container } = render(<RouteFallback />);
    expect(
      container.querySelectorAll('[data-slot="skeleton"]').length,
    ).toBeGreaterThan(0);
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("erro genérico de rota aparece em português, com saída para o início", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary scope="content">
        <Boom error={new Error("kaboom")} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Esta tela teve um problema/i)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Ir para o início/i }),
    ).toBeTruthy();
  });

  test("falha de chunk vira mensagem de conexão, não 'erro inesperado'", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary scope="content">
        <Boom error={CHUNK_ERROR} />
      </ErrorBoundary>,
    );
    expect(screen.getByText(/Esta parte não carregou/i)).toBeTruthy();
    expect(screen.getByText(/Verifique a conexão/i)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Recarregar o app/i }),
    ).toBeTruthy();
    expect(screen.queryByText(/unexpected error/i)).toBeNull();
  });

  test("'Tentar de novo' em falha de chunk recarrega o documento", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    const originalLocation = Object.getOwnPropertyDescriptor(
      window,
      "location",
    );
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { reload, assign: vi.fn() },
    });

    try {
      render(
        <ErrorBoundary scope="content">
          <Boom error={CHUNK_ERROR} />
        </ErrorBoundary>,
      );
      fireEvent.click(screen.getByRole("button", { name: /Tentar de novo/i }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      if (originalLocation) {
        Object.defineProperty(window, "location", originalLocation);
      }
    }
  });

  test("detalhes técnicos ficam recolhidos por padrão", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <ErrorBoundary scope="app">
        <Boom error={new Error("kaboom")} />
      </ErrorBoundary>,
    );
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);
    expect(screen.getByText(/Seus dados de estudo ficam salvos/i)).toBeTruthy();
  });

  test("'Tentar de novo' re-renderiza o conteúdo quando ele volta a funcionar", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;
    function Flaky() {
      if (shouldThrow) throw new Error("kaboom");
      return <p>Tela recuperada</p>;
    }

    render(
      <ErrorBoundary scope="content">
        <Flaky />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();

    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: /Tentar de novo/i }));
    expect(screen.getByText("Tela recuperada")).toBeTruthy();
  });
});
