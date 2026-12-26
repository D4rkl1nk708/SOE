import { Link } from "wouter";
import { Check, Clock3, Play, X } from "lucide-react";
import { useRef, useState } from "react";

export type MentorOpportunityReaction = "start" | "snooze" | "dismiss";
import type {
  MentorOpportunityRecord,
  MentorOpportunityState,
} from "@shared/types";

export interface MentorOpportunityMeta {
  id: number;
  /** Nome do material, ex.: "3 revisões de Direito Constitucional". */
  label: string;
  /** Rota já filtrada pelo motor, ex.: "/revisions?topicId=4". */
  route: string;
  state?: MentorOpportunityState;
  progress?: MentorOpportunityRecord["progress"];
  snoozedUntil?: string;
}

interface Props {
  opportunity: MentorOpportunityMeta;
  /** A tela devolve a reação; gravar é do fluxo do Mentor. */
  onReact: (
    reaction: MentorOpportunityReaction,
    hours?: number,
  ) => void | Promise<boolean>;
}

const STATUS: Record<
  Exclude<MentorOpportunityState, "offered">,
  { text: string; Icon: typeof Check }
> = {
  accepted: { text: "Ação aceita", Icon: Play },
  snoozed: { text: "Adiada", Icon: Clock3 },
  expired: { text: "Prazo encerrado", Icon: Clock3 },
  prepared: { text: "Em preparação", Icon: Clock3 },
  ignored: { text: "Prazo encerrado", Icon: Clock3 },
  moot: { text: "Esta ação perdeu a validade", Icon: X },
  dismissed: { text: "Dispensado", Icon: X },
};

/**
 * Ações do item que o motor preparou, dentro da própria mensagem do mentor.
 * Três alvos de 44 px: Começar ocupa a linha inteira porque é a ação que o
 * polegar procura; as duas secundárias dividem a linha de baixo.
 */
export function MentorOpportunityActions({ opportunity, onReact }: Props) {
  const [reactionResult, setReacted] = useState<{
    state: MentorOpportunityState;
    original?: MentorOpportunityState;
  } | null>(null);
  const [choosingTime, setChoosingTime] = useState(false);
  const state =
    reactionResult && reactionResult.original === opportunity.state
      ? reactionResult.state
      : (opportunity.state ?? "offered");
  const busyRef = useRef(false);
  const [pending, setPending] = useState(false);

  const react = (reaction: MentorOpportunityReaction, hours?: number) => {
    if (busyRef.current) return;
    const next = reaction === "start" ? "accepted" : reaction === "snooze" ? "snoozed" : "dismissed";
    busyRef.current = true;
    try {
      const result =
        hours == null ? onReact(reaction) : onReact(reaction, hours);
      if (result) {
        setPending(true);
        void result
          .then((saved) => {
            if (saved) setReacted({ state: next, original: opportunity.state });
          })
          .catch(() => {
            /* A operação não confirmou: mantém a ação disponível. */
          })
          .finally(() => {
            busyRef.current = false;
            setPending(false);
          });
      } else {
        setReacted({ state: next, original: opportunity.state });
        busyRef.current = false;
      }
    } catch {
      busyRef.current = false;
    }
  };

  if (state !== "offered") {
    const { text, Icon } = STATUS[state];
    const { progress } = opportunity;
    let label = progress?.completedAt
      ? "Atividade concluída"
      : progress?.startedAt
        ? "Atividade iniciada"
        : text;
    if (state === "snoozed" && opportunity.snoozedUntil) {
      label = `Adiada até ${new Date(opportunity.snoozedUntil).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`;
    }
    return (
      <p
        role="status"
        className="mt-2.5 flex items-center gap-1.5 border-t border-border/60 pt-2.5 text-[12px] leading-[1.4] text-muted-foreground"
      >
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        {label}
        {progress?.observation === "precisa_praticar" && (
          <span>· Você marcou que não lembrou da seção</span>
        )}
        {state === "accepted" &&
          !progress?.completedAt &&
          /^\/(guided\?.*blocoMentor=|ler\?doc=|flashcards\?cartao=|question-session\?redacao=)/.test(
            opportunity.route,
          ) && (
            <Link
              href={opportunity.route}
              className="ml-auto text-primary underline"
            >
              Retomar atividade
            </Link>
          )}
        {progress?.comparison && (
          <span>
            · {progress.comparison.before.correct}/
            {progress.comparison.before.total} antes e{" "}
            {progress.comparison.after.correct}/
            {progress.comparison.after.total} depois no tema
            {progress.comparison.fresh && progress.comparison.repeated && (
              <>
                {" "}
                · Inéditas {progress.comparison.fresh.after.correct}/
                {progress.comparison.fresh.after.total} · Refeitas{" "}
                {progress.comparison.repeated.after.correct}/
                {progress.comparison.repeated.after.total}
                {progress.comparison.fresh.after.total < 5 &&
                  " · Poucas inéditas para avaliar a recuperação"}
              </>
            )}
          </span>
        )}
      </p>
    );
  }

  return (
    <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
      <button
        type="button"
        disabled={pending}
        onClick={() => react("start")}
        aria-label={`Começar ${opportunity.label}`}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <Play size={14} aria-hidden="true" />
        {pending ? "Salvando..." : "Começar"}
      </button>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          aria-expanded={choosingTime}
          onClick={() => setChoosingTime((open) => !open)}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <Clock3 size={14} aria-hidden="true" />
          Depois
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => react("dismiss")}
          className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <X size={14} aria-hidden="true" />
          Dispensar
        </button>
      </div>
      {choosingTime && (
        <div className="flex flex-wrap gap-2" aria-label="Adiar sugestão">
          {[
            { label: "1 hora", hours: 1 },
            { label: "Amanhã" },
            { label: "3 dias", hours: 72 },
          ].map(({ label, hours }) => (
            <button
              key={label}
              type="button"
              disabled={pending}
              onClick={() => react("snooze", hours)}
              className="min-h-11 rounded-lg border px-3 text-sm hover:bg-secondary"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default MentorOpportunityActions;
