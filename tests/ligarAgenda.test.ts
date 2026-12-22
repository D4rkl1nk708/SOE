import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildMentorFullContext } from "../shared/mentorContext";
import { MentorAgendaView } from "@/components/MentorAgendaPanel";
import {
  adjustedPlanFromEdits,
  agendaStateFromContext,
  applyAssumptionCorrection,
  applyPlanDecision,
  readMentorAgendaMirror,
  writeMentorAgendaMirror,
} from "@/lib/mentorAgendaStore";

/**
 * A4/A5/C8/E2 ligados no caminho real: dado sintético realista entra em
 * buildMentorFullContext (a mesma fotografia do chat/painel), a agenda é
 * derivada dele, premissa corrigida e decisão persistem no estado que o
 * painel salva em settings.mentorAgendaState, e a derivação seguinte muda.
 */
const NOW = Date.parse("2026-12-22T12:00:00");

function fixture(mentorAgendaState?: unknown) {
  return {
    now: NOW,
    settings: {
      dailyGoalMinutes: 120,
      activeExamId: "e1",
      mentorAgendaState,
      exams: [
        {
          id: "e1",
          name: "Concurso Sintético",
          date: "2027-03-21",
          targetScore: 70,
          editalRows: [
            {
              id: "r1",
              discipline: "Português",
              topic: "Crase",
              completed: false,
              incidencia: 0.3,
              topicIds: [11],
            },
            {
              id: "r2",
              discipline: "Direito Administrativo",
              topic: "Atos",
              completed: false,
              incidencia: 0.25,
              topicIds: [21],
            },
          ],
        },
      ],
      studySessionLog: [
        { date: "2026-12-21", disciplineId: 1, durationMin: 60 },
        { date: "2026-12-20", disciplineId: 2, durationMin: 45 },
        { date: "2026-12-19", disciplineId: 1, durationMin: 30 },
      ],
    },
    disciplines: [
      {
        id: 1,
        name: "Português",
        performance: { questionsResolved: 80, accuracy: 45 },
      },
      {
        id: 2,
        name: "Direito Administrativo",
        performance: { questionsResolved: 60, accuracy: 68 },
      },
    ],
    topics: [
      {
        id: 11,
        disciplineId: 1,
        name: "Crase",
        performance: { questionsResolved: 80, accuracy: 45 },
      },
      {
        id: 21,
        disciplineId: 2,
        name: "Atos",
        performance: { questionsResolved: 60, accuracy: 68 },
      },
    ],
    revisions: [
      // Backlog vencido de Português: entra no pedido do plano.
      ...Array.from({ length: 12 }, (_, index) => ({
        id: index + 1,
        topicId: 11,
        scheduledDate: "2026-12-18",
        completed: false,
      })),
      {
        id: 99,
        topicId: 21,
        scheduledDate: "2026-12-22",
        completed: false,
      },
    ],
    mockExams: [
      {
        id: 1,
        name: "Simulado 1",
        date: "2026-12-10",
        correct: 30,
        wrong: 20,
        blank: 0,
        totalQuestions: 50,
        status: "completed",
        wrapper: { predictedPct: 75 },
        questions: Array.from({ length: 10 }, (_, index) => ({
          id: index + 1,
          disciplineName: "Português",
          correctAnswer: "A",
        })),
        answers: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [
            index + 1,
            index < 4 ? "A" : "B",
          ]),
        ),
      },
    ],
  };
}

describe("A4 agenda negociável derivada do dado real", () => {
  it("premissas explícitas com fonte, capacidade derivada e plano viável com backlog", () => {
    const context = buildMentorFullContext(fixture());
    const agenda = context.agenda!;
    const byId = Object.fromEntries(
      agenda.assumptions.map((row) => [row.id, row]),
    );
    expect(byId.minutos_por_dia.value).toBe(120);
    expect(byId.minutos_por_dia.source).toContain("meta diária");
    // 3 dias com estudo registrados nos últimos 7 dias.
    expect(byId.dias_por_semana.value).toBe(3);
    expect(byId.meta_acerto_pct.value).toBe(70);
    expect(agenda.derivedWeeklyCapacityMinutes).toBe(360);
    expect(agenda.plan.feasible).toBe(true);
    expect(agenda.plan.totalAllocatedMinutes).toBeLessThanOrEqual(360);
    const portugues = agenda.plan.entries.find(
      (row) => row.subject === "Português",
    )!;
    // 45 base + até 45 pela fraqueza medida + 12 revisões × 10 min
    // (premissa): o backlog real entra no pedido, sem número inventado.
    expect(portugues.requestedMinutes).toBeGreaterThan(45 + 120);
    expect(portugues.requestedMinutes).toBeLessThanOrEqual(45 + 45 + 120);
    expect(context.promptBlock).toContain("Agenda negociável da semana");
    expect(context.promptBlock).toContain("360 min/semana");
  });

  it("corrigir premissa persiste e muda capacidade e agenda na derivação seguinte", () => {
    const before = buildMentorFullContext(fixture());
    const { state, changed } = applyAssumptionCorrection(
      agendaStateFromContext(before.agenda!),
      {
        assumptionId: "minutos_por_dia",
        newValue: 60,
        atIso: "2026-12-22T13:00:00.000Z",
      },
    );
    expect(changed).toBe(true);
    // O estado salvo é o que o painel grava em settings.mentorAgendaState.
    const after = buildMentorFullContext(fixture(state));
    expect(after.agenda!.derivedWeeklyCapacityMinutes).toBe(180);
    expect(after.agenda!.plan.totalAllocatedMinutes).toBeLessThanOrEqual(180);
    expect(after.agenda!.plan.outsideWeek.length).toBeGreaterThan(0);
    expect(after.agenda!.history).toContainEqual(
      expect.objectContaining({
        assumptionId: "minutos_por_dia",
        from: 120,
        to: 60,
      }),
    );
    expect(after.snapshotHash).not.toBe(before.snapshotHash);
  });

  it("sem dado, padrão é declarado como padrão e nenhum item é inventado", () => {
    const context = buildMentorFullContext({ now: NOW });
    const agenda = context.agenda!;
    expect(agenda.plan.entries).toEqual([]);
    expect(
      agenda.assumptions.find((row) => row.id === "minutos_por_dia")!.source,
    ).toContain("padrão do app");
    expect(agenda.basis).toContain("nenhum item foi inventado");
    expect(context.promptBlock).toContain("padrão não é fato sobre o aluno");
  });
});

describe("C8 replanejo por contradição + E2 decisão fecha o ciclo", () => {
  it("acerto observado abaixo da meta gera proposta de replanejamento visível", () => {
    const context = buildMentorFullContext(fixture());
    const agenda = context.agenda!;
    // Português: 40% no simulado e 45% medido, meta 70%.
    expect(agenda.contradiction?.subject).toBe("Português");
    expect(agenda.contradiction?.replanned).toBe(true);
    const proposal = agenda.proposals.find(
      (row) => row.kind === "contradicao",
    )!;
    expect(proposal).toBeTruthy();
    expect(proposal.proposedPlan.feasible).toBe(true);
    expect(proposal.proposedPlan.totalAllocatedMinutes).toBeLessThanOrEqual(
      agenda.derivedWeeklyCapacityMinutes,
    );
    expect(context.promptBlock).toContain("aguardando decisão do aluno");
    expect(context.promptBlock).toContain("recusar mantém o plano vigente");
  });

  it("aceitar persiste, vira plano vigente e a mesma proposta não volta", () => {
    const before = buildMentorFullContext(fixture());
    const proposal = before.agenda!.proposals[0];
    const state = applyPlanDecision({
      state: agendaStateFromContext(before.agenda!),
      currentPlan: before.agenda!.plan,
      proposal,
      decision: "aceito",
      decidedAtIso: "2026-12-22T14:00:00.000Z",
    });
    const after = buildMentorFullContext(fixture(state));
    expect(after.agenda!.planSource).toBe("decisao_do_aluno");
    expect(after.agenda!.plan.entries).toEqual(
      proposal.proposedPlan.entries,
    );
    expect(
      after.agenda!.proposals.map((row) => row.key),
    ).not.toContain(proposal.key);
    expect(after.agenda!.lastDecision?.decision).toBe("aceito");
    expect(after.promptBlock).toContain("Última decisão do aluno");
  });

  it("recusar mantém o plano vigente byte a byte e também fecha a proposta", () => {
    const before = buildMentorFullContext(fixture());
    const proposal = before.agenda!.proposals[0];
    const state = applyPlanDecision({
      state: agendaStateFromContext(before.agenda!),
      currentPlan: before.agenda!.plan,
      proposal,
      decision: "recusado",
      decidedAtIso: "2026-12-22T14:00:00.000Z",
    });
    const after = buildMentorFullContext(fixture(state));
    expect(after.agenda!.plan.entries).toEqual(before.agenda!.plan.entries);
    expect(
      after.agenda!.proposals.map((row) => row.key),
    ).not.toContain(proposal.key);
  });

  it("ajustar adota os minutos do aluno dentro da capacidade", () => {
    const before = buildMentorFullContext(fixture());
    const proposal = before.agenda!.proposals[0];
    const adjusted = adjustedPlanFromEdits(
      [
        { subject: "Português", minutes: 200 },
        { subject: "Direito Administrativo", minutes: 100 },
      ],
      before.agenda!.derivedWeeklyCapacityMinutes,
    );
    const state = applyPlanDecision({
      state: agendaStateFromContext(before.agenda!),
      currentPlan: before.agenda!.plan,
      proposal,
      decision: "ajustado",
      decidedAtIso: "2026-12-22T14:00:00.000Z",
      adjustedPlan: adjusted,
    });
    const after = buildMentorFullContext(fixture(state));
    expect(after.agenda!.planSource).toBe("decisao_do_aluno");
    expect(after.agenda!.plan.entries).toContainEqual(
      expect.objectContaining({ subject: "Português", allocatedMinutes: 200 }),
    );
  });

  it("corrigir premissa depois de decidir recalcula em vez de prender o plano antigo", () => {
    const before = buildMentorFullContext(fixture());
    const proposal = before.agenda!.proposals[0];
    const decided = applyPlanDecision({
      state: agendaStateFromContext(before.agenda!),
      currentPlan: before.agenda!.plan,
      proposal,
      decision: "aceito",
      decidedAtIso: "2026-12-22T14:00:00.000Z",
    });
    const { state } = applyAssumptionCorrection(decided, {
      assumptionId: "dias_por_semana",
      newValue: 6,
      atIso: "2026-12-22T15:00:00.000Z",
    });
    const after = buildMentorFullContext(fixture(state));
    expect(after.agenda!.derivedWeeklyCapacityMinutes).toBe(720);
    expect(after.agenda!.planSource).toBe("derivado_dos_dados");
    // A decisão continua registrada e visível; só não prende o plano novo.
    expect(after.agenda!.lastDecision?.decision).toBe("aceito");
  });
});

describe("A5 provocação com incerteza no painel e no contexto", () => {
  it("tensão real vira pergunta com base declarada, sem promessa", () => {
    const context = buildMentorFullContext(fixture());
    const provocation = context.agenda!.provocation!;
    expect(provocation).toBeTruthy();
    expect(provocation.promisesOutcome).toBe(false);
    expect(provocation.question).toContain("?");
    expect(provocation.uncertainty).toContain("base de");
    expect(context.promptBlock).toContain(
      "Provocação de reflexão para fazer na conversa",
    );
    expect(context.promptBlock).toContain(provocation.tension);
    expect(context.promptBlock).toContain("sem prometer resultado");
  });
});

describe("painel da agenda (visível e acionável)", () => {
  it("mostra premissas, proposta e provocação; botões chamam decisão/correção", () => {
    const context = buildMentorFullContext(fixture());
    const onDecide = vi.fn();
    const onCorrect = vi.fn();
    render(
      createElement(MentorAgendaView, {
        agenda: context.agenda!,
        onCorrectAssumption: onCorrect,
        onDecide,
      }),
    );
    expect(screen.getByText(/Agenda da semana/)).toBeTruthy();
    expect(screen.getByText(/360 min\/semana/)).toBeTruthy();
    expect(screen.getByText(/Para refletir/)).toBeTruthy();
    expect(screen.getAllByText(/decisão sua/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByText("Aceitar")[0]);
    expect(onDecide).toHaveBeenCalledWith(
      expect.objectContaining({ key: expect.any(String) }),
      "aceito",
    );

    const input = screen.getByLabelText(/Minutos de estudo por dia/);
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.click(screen.getAllByText("Corrigir")[0]);
    expect(onCorrect).toHaveBeenCalledWith("minutos_por_dia", 90);
  });

  it("espelho no aparelho guarda e relê o estado (padrão B1)", () => {
    const context = buildMentorFullContext(fixture());
    const state = {
      ...agendaStateFromContext(context.agenda!),
      updatedAt: "2026-12-22T16:00:00.000Z",
    };
    writeMentorAgendaMirror(state);
    expect(readMentorAgendaMirror()?.updatedAt).toBe(state.updatedAt);
    expect(readMentorAgendaMirror()?.assumptions.length).toBe(
      state.assumptions.length,
    );
  });
});
