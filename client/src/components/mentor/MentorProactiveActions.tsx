import { Play } from "lucide-react";
import { validateMentorActionRoute } from "@/lib/mentorNativeQueue";
import { cn } from "@/lib/utils";

export interface MentorProactiveMeta {
  intent?: string;
  fingerprint?: string;
  actionRoute?: string | null;
  actionLabel?: string | null;
  whyNow?: string | null;
  source?: string | null;
}

export type MentorProactiveControlAction =
  | "adiar"
  | "menos_disso"
  | "pausar_intencao";

interface Props {
  proactive: MentorProactiveMeta;
  /** Emoji atual do aluno nesta fala (para marcar 👍/👎), ou null. */
  userEmoji?: string | null;
  /** A tela navega; a rota já vai validada daqui. */
  onNavigate: (route: string) => void;
  /** Mesma reação de emoji das outras falas (messageReact); null remove. */
  onReact: (emoji: string | null) => void;
  onControlAction?: (
    action: MentorProactiveControlAction,
    intent: string,
  ) => void;
}

/**
 * Ação do recado proativo v2 dentro da própria mensagem: um botão grande
 * que abre a rota do fato (revisões, treino do tópico) e 👍/👎 sempre
 * visíveis — é esse sinal que ensina o Mentor a chamar menos/mais e a
 * mudar o tom. Alvos de 44 px, sem depender de hover nem toque longo.
 * Rota inválida não vira botão; os polegares ficam mesmo assim.
 */
export function MentorProactiveActions({
  proactive,
  userEmoji = null,
  onNavigate,
  onReact,
  onControlAction,
}: Props) {
  const route = validateMentorActionRoute(proactive?.actionRoute);
  const label = proactive?.actionLabel?.trim() || "Abrir";

  const thumb = (emoji: "👍" | "👎", text: string) => {
    const active = userEmoji === emoji;
    return (
      <button
        type="button"
        aria-label={active ? `Remover reação ${emoji}` : text}
        aria-pressed={active}
        onClick={() => onReact(active ? null : emoji)}
        className={cn(
          "flex h-11 min-w-[44px] flex-1 items-center justify-center rounded-lg border px-3 text-[18px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
          active
            ? "border-[var(--primary-border)] bg-[var(--primary-bg-subtle)]"
            : "border-border bg-card hover:bg-secondary/70",
        )}
      >
        <span aria-hidden="true">{emoji}</span>
      </button>
    );
  };

  const controlButton = (
    action: MentorProactiveControlAction,
    text: string,
  ) => (
    <button
      type="button"
      aria-label={text}
      onClick={() =>
        proactive?.intent && onControlAction?.(action, proactive.intent)
      }
      className="flex h-11 flex-1 items-center justify-center rounded-lg border border-border bg-card px-2 text-[12px] font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {text}
    </button>
  );

  return (
    <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
      {proactive?.whyNow ? (
        <p className="text-[12px] leading-[1.5] text-muted-foreground">
          <span className="font-semibold text-foreground">Por que agora?</span>{" "}
          {proactive.whyNow}
          {proactive.source ? (
            <>
              {" "}
              <span className="font-semibold text-foreground">Fonte:</span>{" "}
              {proactive.source}.
            </>
          ) : null}
        </p>
      ) : null}
      {route ? (
        <button
          type="button"
          onClick={() => onNavigate(route)}
          aria-label={label}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <Play size={14} aria-hidden="true" />
          {label}
        </button>
      ) : null}
      {onControlAction && proactive?.intent ? (
        <div className="flex gap-2">
          {controlButton("adiar", "Adiar")}
          {controlButton("menos_disso", "Menos disso")}
          {controlButton("pausar_intencao", "Pausar intenção")}
        </div>
      ) : null}
      <div className="flex gap-2">
        {thumb("👍", "Gostei deste recado")}
        {thumb("👎", "Não gostei deste recado")}
      </div>
    </div>
  );
}

export default MentorProactiveActions;
