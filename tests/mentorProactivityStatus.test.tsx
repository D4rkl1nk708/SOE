import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { MentorProactivityStatus } from "@/components/MentorProactivityStatus";
import { writeMentorBeatStatus, emptyMentorBeatStatus } from "@/lib/mentorBeatStatus";

const h = vi.hoisted(() => ({
  pending: vi.fn(),
  scheduleTest: vi.fn(),
  requestExact: vi.fn(),
  requestPermission: vi.fn(),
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
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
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
});
