import { act, render, waitFor } from "@testing-library/react";
import { describe, test, expect, vi, beforeEach } from "vitest";
import MentorBeatBoot, {
  MENTOR_BEAT_CYCLE_KEY,
} from "@/components/MentorBeatBoot";

/**
 * 6.10.2: a ignição agenda a SEMANA, substitui só o futuro e não duplica.
 *
 * Antes (6.10.1) o recado só nascia quando o aluno abria o app, então semana
 * sem abrir era semana muda. Estes casos cobrem o que o dono sentiu e o que o
 * PM exigiu: 7 dias numa abertura, reabertura sem duplicar, troca apenas do
 * futuro não entregue, teto automático com trava 8, e silêncio sem chave ou
 * sem permissão.
 */

const h = vi.hoisted(() => {
  const day = 24 * 60 * 60 * 1000;
  const base = Date.now();
  return {
    native: true,
    stats: {
      settings: {
        aiApiKey: "chave-de-teste",
        aiProvider: "gemini",
      },
    } as any,
    plan: {
      today: "2026-12-08",
      window: "2026-12-08:7",
      dailyCap: 2,
      deliveredToday: 0,
      pendingToday: 0,
      remaining: 2,
      at: new Date(base + 5 * 60 * 1000).toISOString(),
      intents: ["revisao_vencida", "dias_parado"],
      slots: [
        {
          dayOffset: 0,
          day: "2026-12-08",
          at: new Date(base + 5 * 60 * 1000).toISOString(),
          intent: "revisao_vencida",
        },
        {
          dayOffset: 1,
          day: "2026-12-09",
          at: new Date(base + day).toISOString(),
          intent: "dias_parado",
        },
        {
          dayOffset: 2,
          day: "2026-12-10",
          at: new Date(base + 2 * day).toISOString(),
          intent: "revisao_vencida",
        },
      ],
      items: [] as any[],
    } as any,
    pending: vi.fn(),
    schedule: vi.fn(),
    mutateAsync: vi.fn(),
    clearFuture: vi.fn(),
    proactiveCycle: vi.fn(),
    followUpDispatch: vi.fn(),
    invalidateThread: vi.fn(),
    invalidateTurn: vi.fn(),
  };
});

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => h.native },
}));

vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: (...args: any[]) => h.pending(...args),
    schedule: (...args: any[]) => h.schedule(...args),
  },
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      mentor: {
        threadList: { invalidate: h.invalidateThread },
        turnList: { invalidate: h.invalidateTurn },
      },
    }),
    dashboard: {
      getStats: { useQuery: () => ({ data: h.stats, isLoading: false }) },
    },
    mentor: {
      beatPlan: { useQuery: () => ({ data: h.plan, isLoading: false }) },
      proactiveTurn: {
        useMutation: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
      },
      clearFutureAgenda: {
        useMutation: () => ({ mutateAsync: h.clearFuture, isPending: false }),
      },
      proactiveCycle: {
        useMutation: () => ({ mutate: h.proactiveCycle, isPending: false }),
      },
      followUpDispatch: {
        useMutation: () => ({ mutate: h.followUpDispatch, isPending: false }),
      },
    },
  },
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  h.native = true;
  const day = 24 * 60 * 60 * 1000;
  const base = Date.now();
  h.stats = {
    settings: { aiApiKey: "chave-de-teste", aiProvider: "gemini" },
  };
  h.plan = {
    today: "2026-12-08",
    window: "2026-12-08:7",
    dailyCap: 2,
    deliveredToday: 0,
    pendingToday: 0,
    remaining: 2,
    at: new Date(base + 5 * 60 * 1000).toISOString(),
    intents: ["revisao_vencida", "dias_parado"],
    slots: [
      {
        dayOffset: 0,
        day: "2026-12-08",
        at: new Date(base + 5 * 60 * 1000).toISOString(),
        intent: "revisao_vencida",
      },
      {
        dayOffset: 1,
        day: "2026-12-09",
        at: new Date(base + day).toISOString(),
        intent: "dias_parado",
      },
      {
        dayOffset: 2,
        day: "2026-12-10",
        at: new Date(base + 2 * day).toISOString(),
        intent: "revisao_vencida",
      },
    ],
    items: [],
  };
  h.pending.mockResolvedValue({ count: 0, canNotify: true });
  h.schedule.mockResolvedValue({ scheduled: 3, canNotify: true });
  h.clearFuture.mockResolvedValue({ cancelled: 2, messages: 2 });
  let counter = 0;
  h.mutateAsync.mockImplementation(async (input: any) => {
    counter += 1;
    return {
      delivered: true,
      messageId: 100 + counter,
      notificationId: 4000 + counter,
      at: new Date(input.at).toISOString(),
      text: `recado ${input.intent}`,
      contextHash: `hash-${counter}`,
      intent: input.intent,
      planDay: input.planDay,
    };
  });
});

describe("MentorBeatBoot: plano da semana", () => {
  test("uma abertura agenda os recados dos próximos 7 dias", async () => {
    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(1));

    // O plano é substituído antes de gerar (só o futuro não entregue).
    expect(h.clearFuture).toHaveBeenCalledTimes(1);
    // Um recado por horário do plano, com assunto e dia.
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
    expect(h.mutateAsync.mock.calls.map((call) => call[0].planDay)).toEqual([
      0, 1, 2,
    ]);
    expect(h.mutateAsync.mock.calls.map((call) => call[0].intent)).toEqual([
      "revisao_vencida",
      "dias_parado",
      "revisao_vencida",
    ]);

    const queue = h.schedule.mock.calls[0][0].items;
    expect(queue).toHaveLength(3);
    expect(queue.map((item: any) => item.id)).toEqual([4001, 4002, 4003]);
    expect(queue[1].at).toBeGreaterThan(queue[0].at);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "2026-12-08:7",
    );
  });

  test("reabrir no mesmo dia não gera de novo nem duplica alarme", async () => {
    const first = render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(3));
    first.unmount();

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
    expect(h.schedule).toHaveBeenCalledTimes(1);
    expect(h.clearFuture).toHaveBeenCalledTimes(1);
  });

  test("no dia seguinte a janela muda: refaz a semana e troca só o futuro", async () => {
    const first = render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(3));
    first.unmount();

    h.plan = { ...h.plan, today: "2026-12-09", window: "2026-12-09:7" };
    h.clearFuture.mockResolvedValue({ cancelled: 2, messages: 2 });

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(6));

    // A segunda abertura cancelou apenas o que ainda não chegou ao aluno.
    expect(h.clearFuture).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "2026-12-09:7",
    );
  });

  test("sem chave de IA não chama IA nem agenda nada", async () => {
    h.stats = { settings: { aiApiKey: "", aiProvider: "gemini" } };

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
    expect(h.clearFuture).not.toHaveBeenCalled();
  });

  test("sem permissão de notificação sai calado, sem gastar token", async () => {
    h.pending.mockResolvedValue({ count: 0, canNotify: false });

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });

  test("sem teto livre hoje ainda agenda os dias futuros", async () => {
    const day = 24 * 60 * 60 * 1000;
    h.plan = {
      ...h.plan,
      deliveredToday: 2,
      remaining: 0,
      slots: [
        {
          dayOffset: 1,
          day: "2026-12-09",
          at: new Date(Date.now() + day).toISOString(),
          intent: "dias_parado",
        },
      ],
    };

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(1));

    expect(h.mutateAsync.mock.calls[0][0]).toMatchObject({
      planDay: 1,
      dailyCap: 2,
    });
    expect(h.schedule).toHaveBeenCalledTimes(1);
  });

  test("falha de rede solta a marca e não derruba o boot", async () => {
    h.mutateAsync.mockRejectedValue(new Error("sem rede"));

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Nada agendado, nenhum alarme inventado, e a próxima abertura tenta de novo.
    expect(h.schedule).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBeNull();
  });

  test("R4: oculto com nextAt vencido não re-arma nem dispara; espera visibilitychange", async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    const visSpy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    try {
      const base = Date.now();
      h.followUpDispatch.mockImplementation((_input: any, opts: any) => {
        opts?.onSuccess?.({ delivered: 0, nextAt: base - 1000 });
      });
      const mounted = render(<MentorBeatBoot />);
      expect(h.followUpDispatch).toHaveBeenCalledTimes(1);
      const timersVisible = vi.getTimerCount();
      visibility = "hidden";
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(h.followUpDispatch).toHaveBeenCalledTimes(1);
      // Sem o timer de 250 ms re-armado: sobram só os dois intervalos de 5 min.
      expect(vi.getTimerCount()).toBe(timersVisible - 1);
      expect(vi.getTimerCount()).toBe(2);
      visibility = "visible";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(h.followUpDispatch).toHaveBeenCalledTimes(2);
      mounted.unmount();
    } finally {
      visSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("no desktop não faz nada", async () => {
    h.native = false;

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(h.pending).not.toHaveBeenCalled();
    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });
});
