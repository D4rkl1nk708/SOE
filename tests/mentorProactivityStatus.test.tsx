import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { MentorProactivityStatus } from "@/components/MentorProactivityStatus";
import {
  writeMentorBeatStatus,
  emptyMentorBeatStatus,
} from "@/lib/mentorBeatStatus";

const h = vi.hoisted(() => ({
  pending: vi.fn(),
  scheduleTest: vi.fn(),
  requestExact: vi.fn(),
  requestPermission: vi.fn(),
  decisionLog: vi.fn(),
  plan: undefined as any,
  efficacy: undefined as any,
  updateSettings: vi.fn(),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      mentor: { efficacy: { invalidate: vi.fn() } },
    }),
    v10: {
      updateV10Settings: {
        useMutation: () => ({
          mutate: h.updateSettings,
          isPending: false,
        }),
      },
    },
    mentor: {
      beatPlan: {
        useQuery: () => ({ data: h.plan }),
      },
      efficacy: {
        useQuery: () => ({ data: h.efficacy }),
      },
    },
  },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
}));
vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: (...args: any[]) => h.pending(...args),
    scheduleTest: (...args: any[]) => h.scheduleTest(...args),
    requestExactAlarmPermission: (...args: any[]) => h.requestExact(...args),
  },
  requestMentorNotificationPermission: (...args: any[]) =>
    h.requestPermission(...args),
  mentorNativeDecisionLog: (...args: any[]) => h.decisionLog(...args),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  h.plan = undefined;
  h.efficacy = undefined;
  h.decisionLog.mockResolvedValue([]);
  h.pending.mockResolvedValue({
    count: 2,
    canNotify: true,
    canScheduleExact: false,
    nextAt: Date.now() + 60_000,
    testNextAt: null,
  });
  h.scheduleTest.mockResolvedValue({
    scheduled: true,
    canNotify: true,
    at: Date.now() + 60_000,
    notificationId: 123,
  });
  h.requestExact.mockResolvedValue({ canScheduleExact: false, opened: true });
  h.requestPermission.mockResolvedValue(true);
});

describe("MentorProactivityStatus", () => {
  test("mostra motivo do silêncio, fila e botões de diagnóstico", async () => {
    writeMentorBeatStatus({
      ...emptyMentorBeatStatus(),
      state: "blocked",
      reason: "sem_permissao_notificacao",
      lastAttemptAt: Date.now(),
      cycleKey: "2026-12-17:7",
      cycleComplete: false,
      scheduledCount: 0,
      generated: 0,
      skipped: 1,
      failed: 0,
    });

    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );

    expect(
      await screen.findByText(/Permissão de notificação não concedida/),
    ).toBeTruthy();
    expect(screen.getByText("Recados agendados")).toBeTruthy();
    expect(await screen.findByText("2")).toBeTruthy();
    expect(screen.getByText("Chave de IA salva")).toBeTruthy();

    fireEvent.click(screen.getByText("Testar em 1 minuto"));
    await waitFor(() =>
      expect(h.scheduleTest).toHaveBeenCalledWith({ delayMs: 60_000 }),
    );

    const rerun = vi.fn();
    window.addEventListener("soe:mentor-beat-rerun", rerun);
    fireEvent.click(screen.getByText("Reexecutar ignição"));
    expect(rerun).toHaveBeenCalled();
    window.removeEventListener("soe:mentor-beat-rerun", rerun);
  });

  test("mostra o aprendizado do feedback vindo do beatPlan", async () => {
    // Aprendizado é só tom (ordem do dono): campos legados de teto/hora
    // preferida no plano são ignorados pela tela.
    h.plan = {
      dailyCap: null,
      feedback: {
        capDelta: -1,
        preferredHour: 19,
        tone: "direto",
        counts: { ignored: 3, thumbs_down: 2 },
        explanations: [
          "3 recados ignorados/dispensados em 30 dias: registrado, sem reduzir nem espaçar recados (pausa continua sua).",
        ],
      },
    };

    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );

    expect(
      await screen.findByText("O que ele aprendeu com suas reações"),
    ).toBeTruthy();
    expect(screen.getByText("mais direto")).toBeTruthy();
    expect(screen.getByText(/sem reduzir nem espaçar recados/)).toBeTruthy();
    expect(screen.queryByText("por volta das 19h")).toBeNull();
    expect(screen.queryByText("−1 recado/dia")).toBeNull();
    expect(screen.getByText("Limite diário")).toBeTruthy();
    expect(screen.getByText("sem limite")).toBeTruthy();
  });

  test("mostra a eficácia dos recados vinda de mentor.efficacy", async () => {
    const row = {
      key: "total",
      delivered: 4,
      opened: 2,
      ignored: 1,
      snoozed: 0,
      dismissed: 1,
      rated: 1,
      thumbsUp: 1,
      thumbsDown: 0,
      converted: 1,
      openRate: 0.5,
      conversionRate: 0.5,
    };
    const fullRow = {
      ...row,
      optOut: 0,
      action60: 2,
      completed24: 1,
      action60Rate: 0.5,
      completed24Rate: 0.25,
      ignoredRate: 0.25,
      dismissedRate: 0.25,
    };
    h.efficacy = {
      windowDays: 30,
      studyWindowMs: 2 * 60 * 60 * 1000,
      totals: fullRow,
      byIntent: [{ ...fullRow, key: "revisao_vencida" }],
      byHourBand: [{ ...fullRow, key: "noite" }],
      shadow: {
        total: 3,
        byIntent: [],
        byReason: [],
        studied60: 1,
        studied60Rate: 1 / 3,
        studied24: 2,
        studied24Rate: 2 / 3,
      },
      autonomy: {
        studyDays: 5,
        studyDaysWithoutNotification: 3,
        studyWithoutNotificationRate: 0.6,
        gapReturns: 1,
        returnsWithNotification: 0,
        returnsWithoutNotification: 1,
        currentGapDays: 0,
      },
      learning: {
        retention: [
          { days: 7, sample: 12, correct: 9, accuracy: 0.75, available: true },
          { days: 30, sample: 4, correct: 2, accuracy: 0.5, available: false },
        ],
        unaided: { sample: 0, correct: 0, accuracy: 0, available: false },
      },
      habituation: [],
      gaps: ["acerto_sem_ia_sem_marcador", "opt_out_sem_evento"],
      experiments: [
        {
          id: "enviar_vs_shadow",
          code: "E1",
          name: "Enviar × shadow mode",
          description: "Parte das oportunidades é só registrada.",
          primaryMetric: "sessão iniciada em 60min",
          arms: { controle: "shadow", tratamento: "envia" },
          enabled: false,
          enrolledAt: null,
          disabledAt: null,
        },
      ],
    };

    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );

    expect(
      await screen.findByText(/Eficácia dos recados \(últimos 30 dias\)/),
    ).toBeTruthy();
    expect(screen.getByText("Viraram estudo")).toBeTruthy();
    expect(screen.getByText(/Revisão vencida/)).toBeTruthy();
    expect(screen.getByText("Ação em 60min")).toBeTruthy();
    expect(screen.getByText("Conclusão em 24h")).toBeTruthy();
    expect(screen.getByText(/Abertos \(métrica fraca\)/)).toBeTruthy();
    expect(screen.getByText(/Shadow mode: 3/)).toBeTruthy();
    expect(screen.getByText(/Estudo sem notificação: 3 de 5/)).toBeTruthy();
    expect(screen.getByText(/Retorno pós-falta: 1/)).toBeTruthy();
    expect(screen.getByText(/7 dias 75%/)).toBeTruthy();
    expect(screen.getAllByText(/Lacuna de medição:/)).toHaveLength(2);

    const toggle = screen.getByRole("switch", {
      name: /E1 Enviar × shadow mode/,
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(h.updateSettings).toHaveBeenCalledWith({
      mentorExperiments: [
        expect.objectContaining({
          experimentId: "enviar_vs_shadow",
          enabled: true,
        }),
      ],
    });
  });

  test("sem feedback no plano, a seção some e o status continua", async () => {
    h.plan = { feedback: "lixo" };
    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );

    expect(await screen.findByText("Recados agendados")).toBeTruthy();
    expect(
      screen.queryByText("O que ele aprendeu com suas reações"),
    ).toBeNull();
  });
});
