import {
  parseMentorAgendaState,
  type MentorAgendaContext,
  type MentorAgendaProposal,
  type MentorAgendaState,
} from "@shared/mentorContext";
import {
  buildWeeklyPlan,
  correctAssumption,
  recordPlanDecision,
  type PlanDecisionKind,
  type WeeklyPlan,
} from "@shared/mentorSrl";

/**
 * Persistência da agenda negociável (A4/E2). O estado mora em
 * `settings.mentorAgendaState` (é de lá que `buildMentorFullContext` lê,
 * no servidor e no Dexie) e é espelhado no aparelho com chave versionada,
 * mesmo padrão da rotulagem B1: se a sincronização atrasar, o painel sabe
 * que há decisão salva localmente em vez de fingir que ela sumiu.
 */
export const MENTOR_AGENDA_STORAGE_KEY = "soe_mentor_agenda_v1";

export function readMentorAgendaMirror(): MentorAgendaState | null {
  try {
    const raw = window.localStorage.getItem(MENTOR_AGENDA_STORAGE_KEY);
    return raw ? parseMentorAgendaState(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeMentorAgendaMirror(state: MentorAgendaState): void {
  try {
    window.localStorage.setItem(
      MENTOR_AGENDA_STORAGE_KEY,
      JSON.stringify(state),
    );
  } catch {
    // Sem storage, o estado vale pela sincronização de settings.
  }
}

/** Estado atual a partir da agenda derivada que o painel recebeu. */
export function agendaStateFromContext(
  agenda: MentorAgendaContext,
): MentorAgendaState {
  return {
    version: 1,
    assumptions: agenda.assumptions,
    history: agenda.history,
    lastDecision: agenda.lastDecision,
    decidedProposalKeys: agenda.decidedProposalKeys,
    updatedAt: agenda.stateUpdatedAt ?? "",
  };
}

/**
 * A4 — corrigir uma premissa: o valor novo e o histórico persistem, e a
 * próxima derivação do contexto recalcula capacidade e plano com ele.
 */
export function applyAssumptionCorrection(
  state: MentorAgendaState,
  correction: { assumptionId: string; newValue: number; atIso: string },
): { state: MentorAgendaState; changed: boolean } {
  const { agenda, changed } = correctAssumption(
    {
      assumptions: state.assumptions,
      derivedWeeklyCapacityMinutes: 0,
      history: state.history,
    },
    correction,
  );
  if (!changed && agenda.history.length === state.history.length) {
    return { state, changed: false };
  }
  return {
    changed,
    state: {
      ...state,
      assumptions: agenda.assumptions,
      history: agenda.history,
      updatedAt: correction.atIso,
    },
  };
}

/** Plano ajustado pelo aluno, refeito viável dentro da mesma capacidade. */
export function adjustedPlanFromEdits(
  edits: Array<{ subject: string; minutes: number }>,
  capacityMinutes: number,
): WeeklyPlan {
  return buildWeeklyPlan({
    items: edits.map((edit, index) => ({
      subject: edit.subject,
      requestedMinutes: Math.max(0, Math.round(edit.minutes) || 0),
      // Ordem que o aluno deixou na tela é a prioridade do ajuste dele.
      priority: edits.length - index,
    })),
    capacityMinutes,
  });
}

/**
 * E2 — registrar a decisão do aluno sobre a proposta. Recusar mantém o
 * plano vigente; aceitar/ajustar adota o plano dele. A chave da proposta
 * entra nas decididas para a mesma proposta não voltar a cobrar, e a
 * decisão alimenta a próxima derivação (plano vigente + lacunas).
 */
export function applyPlanDecision(input: {
  state: MentorAgendaState;
  currentPlan: WeeklyPlan;
  proposal: MentorAgendaProposal;
  decision: PlanDecisionKind;
  decidedAtIso: string;
  adjustedPlan?: WeeklyPlan;
  studentNote?: string;
}): MentorAgendaState {
  const record = recordPlanDecision({
    currentPlan: input.currentPlan,
    proposal: input.proposal,
    decision: input.decision,
    decidedAtIso: input.decidedAtIso,
    adjustedPlan: input.adjustedPlan,
    studentNote: input.studentNote,
  });
  return {
    ...input.state,
    lastDecision: record,
    decidedProposalKeys: [
      ...input.state.decidedProposalKeys.filter(
        (key) => key !== input.proposal.key,
      ),
      input.proposal.key,
    ].slice(-20),
    updatedAt: input.decidedAtIso,
  };
}
