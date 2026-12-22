/**
 * Wiring real (big release 2026-12-22): presença/preview no painel de
 * contexto, rotulagem de timing B1 no status de proatividade e ordenação
 * final dos sinais por rankCandidates + orderSignalsByLoad.
 *
 * Regra provada em todo caminho: fronteira, carga, rótulo "cedo/não
 * precisava" e preferência negativa só ordenam/formatam — nenhum sinal
 * some, e rotular não cala o Mentor.
 */
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildMentorSignals } from "@shared/mentorSignals";
import { estimateLoad } from "@shared/mentorEvidence";
import type { MentorWeeklyPriority } from "@shared/mentorContext";
import {
  MentorContextSources,
  orderWeeklyPriorities,
  priorityPresenceSignal,
  suggestedMinutesForPriority,
} from "@/components/MentorContextPanel";
import {
  MENTOR_TIMING_LABELS_STORAGE_KEY,
  MentorProactivityStatus,
  parseMentorTimingLabels,
  timingLabelRecordForDecision,
  upsertMentorTimingLabel,
} from "@/components/MentorProactivityStatus";

const h = vi.hoisted(() => ({
  decisionLog: vi.fn(),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ mentor: { efficacy: { invalidate: vi.fn() } } }),
    v10: {
      updateV10Settings: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    mentor: {
      beatPlan: { useQuery: () => ({ data: undefined }) },
      efficacy: { useQuery: () => ({ data: undefined }) },
      contextOverview: { useQuery: () => ({ data: undefined }) },
    },
    exam: { list: { useQuery: () => ({ data: undefined }) } },
  },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
}));
vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: vi.fn().mockResolvedValue({ count: 0, canNotify: true }),
    scheduleTest: vi.fn(),
    requestExactAlarmPermission: vi.fn(),
  },
  requestMentorNotificationPermission: vi.fn(),
  mentorNativeDecisionLog: (...args: any[]) => h.decisionLog(...args),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const NOW = Date.parse("2026-12-22T12:00:00");

function signalsInput() {
  return {
    disciplines: [
      { id: 1, name: "Português", accuracy: 50, questionsResolved: 30 },
      { id: 2, name: "Matemática", accuracy: 52, questionsResolved: 30 },
      { id: 3, name: "História", accuracy: 30, questionsResolved: 40 },
    ],
    topics: [
      { id: 11, name: "Crase", disciplineId: 1 },
      { id: 12, name: "Porcentagem", disciplineId: 2 },
      { id: 13, name: "Era Vargas", disciplineId: 3 },
    ],
    errors: [
      ...Array.from({ length: 9 }, (_, i) => ({
        topicId: 11,
        disciplineId: 1,
        createdAt: `2026-12-2${i % 2}T10:00:00`,
      })),
      ...Array.from({ length: 5 }, () => ({
        topicId: 12,
        disciplineId: 2,
        createdAt: "2026-12-21T10:00:00",
      })),
      { topicId: 13, disciplineId: 3, createdAt: "2026-12-21T11:00:00" },
    ],
  };
}

describe("mentorSignals: ordenação final sem supressão", () => {
  test("fronteira desfavorável, carga alta, histórico cedo/não-precisava e preferência negativa não removem nenhum sinal", () => {
    const hostileHistory = Array.from({ length: 10 }, (_, i) => ({
      id: `h-${i}`,
      signalType: i % 2 ? "erro_recente" : "disciplina_fraca",
      need: "risco" as const,
      intensityBand: "forte" as const,
      deliveredAt: NOW - i * 1000,
      timingLabel: (i % 2 ? "nao_precisava" : "cedo") as
        | "cedo"
        | "nao_precisava",
    }));
    const signals = buildMentorSignals(signalsInput(), NOW, {
      boundary: "meio",
      boundarySubject: "Matemática",
      load: estimateLoad({
        recentSubjects: 6,
        subjectSwitches: 8,
        consecutiveErrors: 5,
        secondsOnQuestion: 600,
      }),
      timingHistory: hostileHistory,
      responseMemory: [
        {
          signalType: "disciplina_fraca",
          response: "resistiu",
          at: NOW,
        },
        { signalType: "erro_recente", response: "ignorou", at: NOW },
      ],
      explicitPreferences: [
        { signalType: "disciplina_fraca", weight: -1 },
        { signalType: "erro_recente", weight: -1 },
      ],
    });
    expect(signals.weakDisciplines.map((row) => row.name).sort()).toEqual([
      "História",
      "Matemática",
      "Português",
    ]);
    expect(signals.recentErrors.map((row) => row.topic).sort()).toEqual([
      "Crase",
      "Era Vargas",
      "Porcentagem",
    ]);
  });

  test("sem contexto, erros recentes vêm por contagem e disciplina mais fraca lidera", () => {
    const signals = buildMentorSignals(signalsInput(), NOW);
    expect(signals.recentErrors.map((row) => row.count)).toEqual([9, 5, 1]);
    expect(signals.weakDisciplines[0].name).toBe("História");
    expect(signals.weakDisciplines).toHaveLength(3);
  });

  test("fronteira da matéria reordena sinais próximos, sem remover nenhum", () => {
    const input = {
      disciplines: [
        { id: 1, name: "Português", accuracy: 50, questionsResolved: 30 },
        { id: 2, name: "Matemática", accuracy: 52, questionsResolved: 30 },
      ],
    };
    const plain = buildMentorSignals(input, NOW);
    expect(plain.weakDisciplines[0].name).toBe("Português");
    const atBoundary = buildMentorSignals(input, NOW, {
      boundary: "fronteira",
      boundarySubject: "Matemática",
    });
    expect(atBoundary.weakDisciplines.map((row) => row.name)).toEqual([
      "Matemática",
      "Português",
    ]);
  });

  test("carga alta põe sinal leve na frente do denso, mantendo todos", () => {
    const input = {
      disciplines: [
        { id: 1, name: "História", accuracy: 30, questionsResolved: 40 },
        { id: 2, name: "Geografia", accuracy: 60, questionsResolved: 40 },
      ],
    };
    const plain = buildMentorSignals(input, NOW);
    expect(plain.weakDisciplines[0].name).toBe("História");
    const loaded = buildMentorSignals(input, NOW, {
      load: estimateLoad({
        recentSubjects: 6,
        subjectSwitches: 8,
        consecutiveErrors: 5,
        secondsOnQuestion: 600,
      }),
    });
    expect(loaded.weakDisciplines.map((row) => row.name)).toEqual([
      "Geografia",
      "História",
    ]);
  });
});

describe("rotulagem de timing B1", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  test("parse descarta linha fora do contrato e upsert troca o rótulo do mesmo recado", () => {
    const parsed = parseMentorTimingLabels([
      {
        id: "a@1",
        signalType: "revisao_vencida",
        need: "risco",
        intensityBand: "media",
        deliveredAt: 1,
        timingLabel: "cedo",
      },
      { id: "quebrado", timingLabel: "cedo" },
      "lixo",
    ]);
    expect(parsed).toHaveLength(1);
    const next = upsertMentorTimingLabel(parsed, {
      ...parsed[0],
      timingLabel: "tarde",
    });
    expect(next).toHaveLength(1);
    expect(next[0].timingLabel).toBe("tarde");
  });

  test("decisão de calar não é rotulável; recado entregue é", () => {
    const base = {
      at: NOW,
      reason: "sinal_forte" as any,
      intent: "revisao_vencida",
      fingerprint: "fp-1",
      fact: "3 revisões vencidas",
      route: null,
      label: null,
    };
    expect(
      timingLabelRecordForDecision({ ...base, action: "skip" } as any, "cedo"),
    ).toBeNull();
    const record = timingLabelRecordForDecision(
      { ...base, action: "notify", severityBand: "alta" } as any,
      "cedo",
    );
    expect(record).toMatchObject({
      signalType: "revisao_vencida",
      timingLabel: "cedo",
      intensityBand: "forte",
    });
  });

  test("UI rotula o recado mais recente, persiste versionado e mostra prematuridade sem calar", async () => {
    h.decisionLog.mockResolvedValue([
      {
        at: NOW,
        action: "notify",
        reason: "sinal_forte",
        intent: "revisao_vencida",
        fingerprint: "fp-1",
        fact: "3 revisões vencidas",
        route: null,
        label: null,
        delivered: true,
      },
    ]);
    render(
      createElement(MentorProactivityStatus, {
        keyPresent: true,
        pausedUntil: null,
        pauseActive: false,
      }),
    );
    expect(await screen.findByText(/Rotular não cala o Mentor/)).toBeTruthy();
    fireEvent.click(await screen.findByText("Cedo"));
    const stored = JSON.parse(
      window.localStorage.getItem(MENTOR_TIMING_LABELS_STORAGE_KEY) ?? "[]",
    );
    expect(MENTOR_TIMING_LABELS_STORAGE_KEY).toMatch(/_v1$/);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      signalType: "revisao_vencida",
      timingLabel: "cedo",
    });
    expect(await screen.findByText(/Taxa de prematuridade: 100%/)).toBeTruthy();
    // Rotular de novo troca, não duplica nem some com o assunto.
    fireEvent.click(screen.getByText("Na janela"));
    const storedAfter = JSON.parse(
      window.localStorage.getItem(MENTOR_TIMING_LABELS_STORAGE_KEY) ?? "[]",
    );
    expect(storedAfter).toHaveLength(1);
    expect(storedAfter[0].timingLabel).toBe("na_janela");
    expect(await screen.findByText(/Taxa de prematuridade: 0%/)).toBeTruthy();
  });
});

function priority(
  partial: Partial<MentorWeeklyPriority>,
): MentorWeeklyPriority {
  return {
    discipline: "Português",
    score: 80,
    incidenciaPct: 20,
    accuracy: 40,
    questions: 40,
    reason: "incidência somada de 20%, acerto de 40% em 40 questões",
    ...partial,
  };
}

describe("presença/preview no painel de contexto", () => {
  test("minutos sugeridos crescem com a prioridade, entre 15 e 45", () => {
    expect(suggestedMinutesForPriority(0)).toBe(15);
    expect(suggestedMinutesForPriority(100)).toBe(45);
    expect(suggestedMinutesForPriority(80)).toBe(39);
  });

  test("benefício só com base medida; sem base, sem estimativa declarada", () => {
    const measured = priority({});
    const unmeasured = priority({
      discipline: "Matemática",
      accuracy: null,
      questions: 0,
      reason: "incidência somada de 10%, sem questões registradas",
    });
    const withBase = priorityPresenceSignal(measured, [measured]);
    expect(withBase.estimatedMinutes).toBe(39);
    expect(withBase.expectedBenefit).toBeCloseTo(0.6);
    expect(withBase.benefitBasis).toMatch(/40 questões/);
    const withoutBase = priorityPresenceSignal(unmeasured, [unmeasured]);
    expect(withoutBase.expectedBenefit).toBeUndefined();
    expect(withoutBase.estimatedMinutes).toBe(39);
  });

  test("orderAtBoundary ordena prioridades exibidas e mantém todas", () => {
    const priorities = [
      priority({ discipline: "Português", score: 80 }),
      priority({ discipline: "Matemática", score: 70 }),
      priority({ discipline: "História", score: 60 }),
    ];
    const ordered = orderWeeklyPriorities(priorities, {
      boundary: "troca_materia",
      subject: "História",
    });
    expect(ordered.map((row) => row.discipline)).toEqual([
      "História",
      "Português",
      "Matemática",
    ]);
    expect(orderWeeklyPriorities(priorities)).toHaveLength(3);
  });

  test("painel mostra preview com custo/benefício e botão real para o Plano", () => {
    const onOpenPlan = vi.fn();
    render(
      createElement(MentorContextSources, {
        sources: [],
        weeklyPriorities: [priority({})],
        exam: null,
        onOpenPlan,
      }),
    );
    expect(screen.getByText(/Presença do Mentor/)).toBeTruthy();
    expect(screen.getByText(/custo estimado de 39 min/)).toBeTruthy();
    expect(screen.getByText(/benefício esperado 60%/)).toBeTruthy();
    expect(screen.getByText(/sugestão derivada da prioridade/)).toBeTruthy();
    fireEvent.click(screen.getByText("Ir para o Plano"));
    expect(onOpenPlan).toHaveBeenCalledTimes(1);
  });

  test("sem base medida, painel declara benefício sem estimativa", () => {
    render(
      createElement(MentorContextSources, {
        sources: [],
        weeklyPriorities: [
          priority({
            accuracy: null,
            questions: 0,
            reason: "sem questões registradas",
          }),
        ],
        exam: null,
      }),
    );
    expect(screen.getByText(/Benefício sem estimativa/)).toBeTruthy();
    expect(screen.queryByText(/benefício esperado/)).toBeNull();
  });
});
