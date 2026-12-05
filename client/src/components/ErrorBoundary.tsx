import { reloadForChunkError } from "@/lib/chunkRecovery";
import { cn } from "@/lib/utils";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
  /**
   * "app" (padrão): cobre a tela inteira, último recurso.
   * "content": fica dentro do layout e mantém menu/navegação vivos.
   */
  scope?: "app" | "content";
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * Falha ao baixar um chunk lazy (deploy novo no servidor, PWA/APK offline ou
 * conexão caindo). Vira mensagem de conexão, não "erro inesperado".
 */
const CHUNK_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk [\w-]+ failed|dynamically imported module/i;

function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  return CHUNK_ERROR_PATTERN.test(`${error.name} ${error.message}`);
}

class ErrorBoundary extends Component<Props, State> {
  private headingRef: HTMLHeadingElement | null = null;

  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error) {
    // Leva o foco (teclado e leitor de tela) para o título do erro.
    console.error("[ErrorBoundary]", error);
    requestAnimationFrame(() => this.headingRef?.focus());
  }

  private retry = () => {
    // A rejeição do chunk fica memoizada no mapa de módulos do documento:
    // re-renderizar reexibe o mesmo erro. Aqui o clique refaz a carga.
    if (isChunkLoadError(this.state.error)) {
      reloadForChunkError({ respectGuard: false });
      return;
    }
    this.setState({ hasError: false, error: null });
  };

  private goHome = () => {
    window.location.assign("/");
  };

  private reload = () => {
    window.location.reload();
  };

  private renderContent(copy: {
    title: string;
    message: string;
    primaryLabel: string;
    primaryAction: () => void;
    secondaryLabel: string;
    secondaryAction: () => void;
    compact: boolean;
  }) {
    const {
      title,
      message,
      primaryLabel,
      primaryAction,
      secondaryLabel,
      secondaryAction,
      compact,
    } = copy;
    const isChunk = isChunkLoadError(this.state.error);

    return (
      <div
        role="alert"
        className={cn(
          "flex w-full items-center justify-center p-6",
          compact ? "min-h-[50vh]" : "min-h-screen",
        )}
      >
        <div
          className={cn(
            "flex w-full flex-col items-center rounded-2xl border border-border bg-card text-card-foreground",
            compact ? "max-w-md p-6 text-center" : "max-w-xl p-8",
          )}
        >
          <AlertTriangle
            size={compact ? 32 : 40}
            className="mb-4 flex-shrink-0 text-destructive"
            aria-hidden="true"
          />

          <h2
            ref={(el) => {
              this.headingRef = el;
            }}
            tabIndex={-1}
            className="mb-2 text-lg font-semibold tracking-[-0.01em] outline-none"
          >
            {title}
          </h2>

          <p className="mb-6 text-sm leading-relaxed text-muted-foreground">
            {message}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={primaryAction}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium",
                "bg-primary text-primary-foreground hover:opacity-90",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                "cursor-pointer",
              )}
            >
              <RotateCcw size={16} aria-hidden="true" />
              {primaryLabel}
            </button>

            <button
              type="button"
              onClick={secondaryAction}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-5 py-2.5 text-sm font-medium",
                "hover:bg-accent hover:text-accent-foreground",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                "cursor-pointer",
              )}
            >
              {isChunk ? (
                <RotateCcw size={16} aria-hidden="true" />
              ) : (
                <Home size={16} aria-hidden="true" />
              )}
              {secondaryLabel}
            </button>
          </div>

          {this.state.error?.stack && (
            <details className="mt-6 w-full text-left">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                Detalhes técnicos
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted p-3 text-xs text-muted-foreground whitespace-pre-wrap">
                {this.state.error.message}
                {"\n"}
                {this.state.error.stack}
              </pre>
            </details>
          )}
        </div>
      </div>
    );
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    const compact = this.props.scope === "content";
    const isChunk = isChunkLoadError(this.state.error);

    if (compact) {
      return this.renderContent({
        title: isChunk
          ? "Esta parte não carregou"
          : "Esta tela teve um problema",
        message: isChunk
          ? "Não consegui baixar esta parte do app. Verifique a conexão e tente de novo — o resto do SOE continua funcionando."
          : "O resto do app continua funcionando e seus dados estão salvos. Tente abrir esta tela de novo.",
        primaryLabel: "Tentar de novo",
        primaryAction: this.retry,
        secondaryLabel: isChunk ? "Recarregar o app" : "Ir para o início",
        secondaryAction: isChunk ? this.reload : this.goHome,
        compact,
      });
    }

    return this.renderContent({
      title: isChunk
        ? "Não consegui carregar o SOE"
        : "Algo deu errado ao abrir o SOE",
      message: isChunk
        ? "Isso costuma acontecer quando a conexão caiu ou o app foi atualizado enquanto você usava. Tente de novo."
        : "Seus dados de estudo ficam salvos no aparelho e não foram apagados.",
      primaryLabel: "Tentar de novo",
      primaryAction: this.retry,
      secondaryLabel: isChunk ? "Recarregar o app" : "Ir para o início",
      secondaryAction: isChunk ? this.reload : this.goHome,
      compact,
    });
  }
}

export { ErrorBoundary };
export default ErrorBoundary;
