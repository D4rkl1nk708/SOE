import { Check, Clock3, Play, X } from "lucide-react";
import { useState } from "react";

export type MentorOpportunityReaction = "start" | "snooze" | "dismiss";
export type MentorOpportunityState =
  | "offered"
  | "accepted"
  | "snoozed"
  | "dismissed"
  | "ignored";

export interface MentorOpportunityMeta {
  id: number;
  /** Nome do material, ex.: "3 revisões de Direito Constitucional". */
  label: string;
  /** Rota já filtrada pelo motor, ex.: "/revisions?topicId=4". */
  route: string;
  state?: MentorOpportunityState;
}

interface Props {
  opportunity: MentorOpportunityMeta;
  /** A tela devolve a reação; gravar é do fluxo do Mentor. */
  onReact: (reaction: MentorOpportunityReaction) => void;
}

const STATUS: Record<
  Exclude<MentorOpportunityState, "offered" | "ignored">,
  { text: string; Icon: typeof Check }
> = {
  accepted: { text: "Aberto para você", Icon: Play },
  snoozed: { text: "Volta amanhã", Icon: Clock3 },
  dismissed: { text: "Dispensado", Icon: X },
};

/**
 * Ações do item que o motor preparou, dentro da própria mensagem do mentor.
 * Três alvos de 44 px: Começar ocupa a linha inteira porque é a ação que o
 * polegar procura; as duas secundárias dividem a linha de baixo.
 */
export function MentorOpportunityActions({ opportunity, onReact }: Props) {
  const [reacted, setReacted] = useState<MentorOpportunityState | null>(null);
  const state = reacted ?? opportunity.state ?? "offered";

  const react = (reaction: MentorOpportunityReaction) => {
    setReacted(
      reaction === "start"
        ? "accepted"
        : reaction === "snooze"
          ? "snoozed"
          : "dismissed",
    );
    onReact(reaction);
  };

  if (state !== "offered" && state !== "ignored") {
    const { text, Icon } = STATUS[state];
    return (
      <p
        role="status"
        className="mt-2.5 flex items-center gap-1.5 border-t border-border/60 pt-2.5 text-[12px] leading-[1.4] text-muted-foreground"
      >
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        {text}
      </p>
    );
  }

  return (
    <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
      <button
        type="button"
        onClick={() => react("start")}
        aria-label={`Começar ${opportunity.label}`}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <Play size={14} aria-hidden="true" />
        Começar
      </button>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => react("snooze")}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <Clock3 size={14} aria-hidden="true" />
          Depois
        </button>
        <button
          type="button"
          onClick={() => react("dismiss")}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X size={14} aria-hidden="true" />
          Dispensar
        </button>
      </div>
    </div>
  );
}

export default MentorOpportunityActions;
