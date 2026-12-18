import { Play } from "lucide-react";
import { validateMentorActionRoute } from "@/lib/mentorNativeQueue";
import { cn } from "@/lib/utils";

export interface MentorProactiveMeta {
  intent?: string;
  fingerprint?: string;
  /** Rota interna da ação de um toque, ex.: "/revisions?topicId=4". */
  actionRoute?: string | null;
  actionLabel?: string | null;
}

interface Props {
  proactive: MentorProactiveMeta;
  /** Emoji atual do aluno nesta fala (para marcar 👍/👎), ou null. */
  userEmoji?: string | null;
  /** A tela navega; a rota já vai validada daqui. */
  onNavigate: (route: string) => void;
  /** Mesma reação de emoji das outras falas (messageReact); null remove. */
  onReact: (emoji: string | null) => void;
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

  return (
    <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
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
      <div className="flex gap-2">
        {thumb("👍", "Gostei deste recado")}
        {thumb("👎", "Não gostei deste recado")}
      </div>
    </div>
  );
}

export default MentorProactiveActions;
