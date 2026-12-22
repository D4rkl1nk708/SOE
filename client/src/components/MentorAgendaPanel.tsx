import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import type {
  MentorAgendaContext,
  MentorAgendaProposal,
  MentorAgendaState,
} from "@shared/mentorContext";
import type { PlanDecisionKind, WeeklyPlan } from "@shared/mentorSrl";
import { localDayFrom } from "@shared/localDay";
import {
  adjustedPlanFromEdits,
  agendaStateFromContext,
  applyAssumptionCorrection,
  applyPlanDecision,
  readMentorAgendaMirror,
  writeMentorAgendaMirror,
} from "@/lib/mentorAgendaStore";

function planLines(plan: WeeklyPlan): string[] {
  return plan.entries.map(
    (row) => `${row.subject}: ${Math.round(row.allocatedMinutes)} min`,
  );
}

const DECISION_LABEL: Record<PlanDecisionKind, string> = {
  aceito: "aceita",
  recusado: "recusada (plano vigente mantido)",
  ajustado: "ajustada por você",
};

/**
 * Agenda negociável da semana (A4), plano viável e replanejo (C8),
 * propostas com decisão registrada (E2) e provocação com incerteza (A5).
 * Tudo derivado do dado real pelo contexto do Mentor; premissa corrigida e
 * decisão persistem e mudam a próxima derivação. Nada aqui se impõe:
 * recusar mantém o plano vigente.
 */
export function MentorAgendaView({
  agenda,
  syncPending,
  saving,
  onCorrectAssumption,
  onDecide,
}: {
  agenda: MentorAgendaContext;
  /** Decisão/premissa salva neste aparelho ainda não confirmada na sincronização. */
  syncPending?: boolean;
  saving?: boolean;
  onCorrectAssumption: (assumptionId: string, newValue: number) => void;
  onDecide: (
    proposal: MentorAgendaProposal,
    decision: PlanDecisionKind,
    adjustedPlan?: WeeklyPlan,
  ) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [adjustingKey, setAdjustingKey] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});

  const startAdjust = (proposal: MentorAgendaProposal) => {
    setAdjustingKey(proposal.key);
    setEdits(
      Object.fromEntries(
        proposal.proposedPlan.entries.map((row) => [
          row.subject,
          String(Math.round(row.allocatedMinutes)),
        ]),
      ),
    );
  };

  return (
    <div className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2">
      <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary/80">
        Agenda da semana · negociável
      </p>
      <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
        Capacidade derivada das premissas:{" "}
        <b className="text-foreground/90">
          {agenda.derivedWeeklyCapacityMinutes} min/semana
        </b>
        . Plano vigente (
        {agenda.planSource === "decisao_do_aluno"
          ? "o que você decidiu"
          : "derivado dos seus dados, ainda sem sua decisão"}
        ):{" "}
        {planLines(agenda.plan).join("; ") ||
          "nenhum item — sem prioridades nem backlog registrados, nada foi inventado"}
        .
      </p>
      {agenda.plan.outsideWeek.length > 0 && (
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
          Fora da semana por capacidade:{" "}
          {agenda.plan.outsideWeek
            .map(
              (row) =>
                `${row.subject} (${Math.round(row.requestedMinutes)} min — ${row.reason})`,
            )
            .join("; ")}
          .
        </p>
      )}
      <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
        Base: {agenda.basis}.
      </p>

      <div className="mt-2 space-y-1.5">
        <p className="text-[10.5px] font-semibold text-foreground/90">
          Premissas — corrija se não forem sua realidade
        </p>
        {agenda.assumptions.map((assumption) => {
          const draft = drafts[assumption.id] ?? String(assumption.value);
          const changed = Number(draft) !== assumption.value;
          return (
            <div
              key={`${assumption.id}-${assumption.value}`}
              className="flex flex-wrap items-center gap-1.5 text-[10.5px] leading-relaxed text-muted-foreground"
            >
              <label
                htmlFor={`agenda-${assumption.id}`}
                className="min-w-0 flex-1"
              >
                {assumption.label}{" "}
                <span className="text-muted-foreground/80">
                  ({assumption.source})
                </span>
              </label>
              <input
                id={`agenda-${assumption.id}`}
                type="number"
                min={0}
                value={draft}
                onChange={(event) =>
                  setDrafts((current) => ({
                    ...current,
                    [assumption.id]: event.target.value,
                  }))
                }
                className="w-20 rounded border border-border bg-background px-1.5 py-1 text-[11px] text-foreground"
              />
              <button
                type="button"
                disabled={!changed || saving}
                onClick={() =>
                  onCorrectAssumption(assumption.id, Number(draft))
                }
                className="inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-40"
              >
                Corrigir
              </button>
            </div>
          );
        })}
        {agenda.history.length > 0 && (
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            Correções registradas:{" "}
            {agenda.history
              .slice(-3)
              .map(
                (row) =>
                  `${row.assumptionId} ${row.from} → ${row.to} em ${localDayFrom(row.atIso) ?? row.atIso}`,
              )
              .join("; ")}
            .
          </p>
        )}
      </div>

      {agenda.contradiction && (
        <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
          <b className="text-foreground/90">Contradição com o plano:</b>{" "}
          {agenda.contradiction.reason}.
        </p>
      )}

      {agenda.proposals.map((proposal) => (
        <div
          key={proposal.key}
          className="mt-2 rounded border border-primary/30 bg-primary/5 px-2 py-1.5"
        >
          <p className="text-[10.5px] font-semibold text-foreground/90">
            {proposal.kind === "contradicao"
              ? "Proposta de replanejamento"
              : "Proposta de ajuste do plano"}{" "}
            — decisão sua
          </p>
          <ul className="mt-0.5 space-y-0.5">
            {proposal.rationale.map((line) => (
              <li
                key={line}
                className="text-[10.5px] leading-relaxed text-muted-foreground"
              >
                {line}
              </li>
            ))}
          </ul>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
            Proposto: {planLines(proposal.proposedPlan).join("; ")} (total{" "}
            {Math.round(proposal.proposedPlan.totalAllocatedMinutes)} de{" "}
            {proposal.proposedPlan.capacityMinutes} min).
          </p>
          {adjustingKey === proposal.key ? (
            <div className="mt-1 space-y-1">
              {proposal.proposedPlan.entries.map((row) => (
                <div
                  key={row.subject}
                  className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground"
                >
                  <label
                    htmlFor={`ajuste-${proposal.key}-${row.subject}`}
                    className="min-w-0 flex-1"
                  >
                    {row.subject} (min)
                  </label>
                  <input
                    id={`ajuste-${proposal.key}-${row.subject}`}
                    type="number"
                    min={0}
                    value={edits[row.subject] ?? ""}
                    onChange={(event) =>
                      setEdits((current) => ({
                        ...current,
                        [row.subject]: event.target.value,
                      }))
                    }
                    className="w-20 rounded border border-border bg-background px-1.5 py-1 text-[11px] text-foreground"
                  />
                </div>
              ))}
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    onDecide(
                      proposal,
                      "ajustado",
                      adjustedPlanFromEdits(
                        proposal.proposedPlan.entries.map((row) => ({
                          subject: row.subject,
                          minutes: Number(edits[row.subject]) || 0,
                        })),
                        proposal.proposedPlan.capacityMinutes,
                      ),
                    );
                    setAdjustingKey(null);
                  }}
                  className="inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-40"
                >
                  Salvar meu ajuste
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustingKey(null)}
                  className="inline-flex min-h-11 items-center text-[11px] font-semibold text-muted-foreground underline-offset-2 hover:underline"
                >
                  Voltar
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => onDecide(proposal, "aceito")}
                className="inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-40"
              >
                Aceitar
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => onDecide(proposal, "recusado")}
                className="inline-flex min-h-11 items-center text-[11px] font-semibold text-muted-foreground underline-offset-2 hover:underline disabled:opacity-40"
              >
                Recusar e manter o vigente
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => startAdjust(proposal)}
                className="inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-40"
              >
                Ajustar minutos
              </button>
            </div>
          )}
        </div>
      ))}

      {agenda.lastDecision && (
        <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
          Última decisão registrada: proposta{" "}
          {DECISION_LABEL[agenda.lastDecision.decision]} em{" "}
          {localDayFrom(agenda.lastDecision.decidedAtIso) ??
            agenda.lastDecision.decidedAtIso}
          . O plano vigente e as
          próximas propostas partem dela.
        </p>
      )}

      {agenda.provocation && (
        <div className="mt-2 rounded border border-border/50 px-2 py-1.5">
          <p className="text-[10.5px] font-semibold text-foreground/90">
            Para refletir
          </p>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
            {agenda.provocation.tension}. Incerteza:{" "}
            {agenda.provocation.uncertainty}. {agenda.provocation.question}
          </p>
        </div>
      )}

      {syncPending && (
        <p className="mt-2 text-[10.5px] leading-relaxed text-muted-foreground">
          Há premissa/decisão salva neste aparelho aguardando confirmação da
          sincronização; ela já vale aqui e será reenviada.
        </p>
      )}
    </div>
  );
}

export function MentorAgendaPanel() {
  const overview = trpc.mentor.contextOverview.useQuery(undefined, {
    staleTime: 30_000,
  });
  const utils = trpc.useUtils();
  const updateSettings = trpc.v10.updateV10Settings.useMutation({
    onSuccess: () => {
      void utils.mentor.contextOverview.invalidate();
    },
    onError: (error: any) => {
      toast.error(
        error?.message ??
          "Não foi possível sincronizar a agenda; ficou salva neste aparelho.",
      );
    },
  });
  const agenda = overview.data?.agenda ?? null;
  const mirrorRef = useRef<MentorAgendaState | null>(null);
  if (mirrorRef.current === null) {
    mirrorRef.current = readMentorAgendaMirror();
  }
  const mirror = mirrorRef.current;
  const syncPending = Boolean(
    agenda &&
    mirror &&
    mirror.updatedAt &&
    mirror.updatedAt > (agenda.stateUpdatedAt ?? ""),
  );

  // Espelho mais novo que o sincronizado: reenvia uma vez por abertura.
  const resentRef = useRef(false);
  useEffect(() => {
    if (!syncPending || !mirror || resentRef.current) return;
    resentRef.current = true;
    updateSettings.mutate({ mentorAgendaState: mirror });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncPending]);

  if (!agenda) return null;

  const persist = (state: MentorAgendaState) => {
    writeMentorAgendaMirror(state);
    mirrorRef.current = state;
    updateSettings.mutate({ mentorAgendaState: state });
  };

  return (
    <MentorAgendaView
      agenda={agenda}
      syncPending={syncPending}
      saving={updateSettings.isPending}
      onCorrectAssumption={(assumptionId, newValue) => {
        if (!Number.isFinite(newValue) || newValue < 0) {
          toast.error("Informe um número válido para a premissa.");
          return;
        }
        const { state, changed } = applyAssumptionCorrection(
          agendaStateFromContext(agenda),
          {
            assumptionId,
            newValue,
            atIso: new Date().toISOString(),
          },
        );
        if (!changed) return;
        persist(state);
        toast.success("Premissa corrigida; a agenda foi recalculada com ela.");
      }}
      onDecide={(proposal, decision, adjustedPlan) => {
        const state = applyPlanDecision({
          state: agendaStateFromContext(agenda),
          currentPlan: agenda.plan,
          proposal,
          decision,
          decidedAtIso: new Date().toISOString(),
          adjustedPlan,
        });
        persist(state);
        toast.success(
          decision === "recusado"
            ? "Decisão registrada; o plano vigente foi mantido."
            : "Decisão registrada; o plano vigente agora é o seu.",
        );
      }}
    />
  );
}
