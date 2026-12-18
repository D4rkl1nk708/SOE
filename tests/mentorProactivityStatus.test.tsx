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
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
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
    h.plan = {
      feedback: {
        capDelta: -1,
        preferredHour: 19,
        tone: "direto",
        counts: { ignored: 3, thumbs_down: 2 },
        explanations: [
          "3 recados ignorados/dispensados em 30 dias: teto diário reduzido em 1 (mínimo 1, pausa continua sua).",
          "Você costuma abrir os recados por volta das 19h: horários futuros puxam para perto disso.",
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
    expect(screen.getByText("por volta das 19h")).toBeTruthy();
    expect(screen.getByText("mais direto")).toBeTruthy();
    expect(screen.getByText("−1 recado/dia")).toBeTruthy();
    expect(screen.getByText(/teto diário reduzido em 1/)).toBeTruthy();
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
    h.efficacy = {
      windowDays: 30,
      studyWindowMs: 2 * 60 * 60 * 1000,
      totals: row,
      byIntent: [{ ...row, key: "revisao_vencida" }],
      byHourBand: [{ ...row, key: "noite" }],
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
