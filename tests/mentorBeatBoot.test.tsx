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
      window: "v21:2026-12-08:7",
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
    syncFollowUps: vi.fn(),
    mutateAsync: vi.fn(),
    clearFuture: vi.fn(),
    proactiveCycle: vi.fn(),
    followUpDispatch: vi.fn(),
    invalidateThread: vi.fn(),
    invalidateTurn: vi.fn(),
    invalidateStats: vi.fn(),
    invalidatePlan: vi.fn(),
    requestPermission: vi.fn(),
  };
});

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => h.native },
}));

vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: (...args: any[]) => h.pending(...args),
    schedule: (...args: any[]) => h.schedule(...args),
    cancel: vi.fn().mockResolvedValue({ cancelled: true }),
    scheduleTest: vi.fn(),
    requestExactAlarmPermission: vi.fn(),
  },
  requestMentorNotificationPermission: (...args: any[]) =>
    h.requestPermission(...args),
  syncMentorNativeGuard: vi.fn().mockResolvedValue(undefined),
  syncMentorNativeSnapshot: vi.fn().mockResolvedValue(null),
  importMentorNativeLedgerFeedback: vi.fn().mockResolvedValue(0),
  importMentorNativeLedgerDeliveries: vi.fn().mockResolvedValue(0),
  applyMentorDesktopLedger: vi.fn((snapshot: any) => snapshot),
  recordMentorDesktopDecision: vi.fn((decision: any) => ({
    ...decision,
    delivered: false,
  })),
  // 6.10.25: worker vira chat.
  materializeMentorWorkerDeliveries: vi.fn().mockResolvedValue(0),
  readMentorDesktopLedger: vi.fn(() => null),
}));

vi.mock("@/lib/mentorFollowUpNative", () => ({
  syncMentorFollowUpsNative: (...args: any[]) => h.syncFollowUps(...args),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      dashboard: { getStats: { invalidate: h.invalidateStats } },
      mentor: {
        beatPlan: { invalidate: h.invalidatePlan },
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
      proactiveFeedback: {
        useMutation: () => ({
          mutateAsync: vi.fn().mockResolvedValue({ feedback: {} }),
          isPending: false,
        }),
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
      // 6.10.25: worker vira chat (materialização do ledger na abertura).
      messageAppend: {
        useMutation: () => ({
          mutateAsync: vi.fn().mockResolvedValue({ id: 1 }),
          isPending: false,
        }),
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
    window: "v21:2026-12-08:7",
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
  h.pending.mockResolvedValue({ count: 0, canNotify: true, nextAt: null });
  h.syncFollowUps.mockResolvedValue({
    native: true,
    scheduled: 0,
    nextAt: null,
    canNotify: true,
  });
  h.requestPermission.mockResolvedValue(true);
  h.schedule.mockImplementation(async ({ items }: any) => ({
    scheduled: items.length,
    canNotify: true,
    nextAt: items[0]?.at ?? null,
  }));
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

    // Sem fila antiga obsoleta, nada é apagado antes de gerar.
    expect(h.clearFuture).not.toHaveBeenCalled();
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
      "v21:2026-12-08:7",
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
    expect(h.clearFuture).not.toHaveBeenCalled();
  });

  test("no dia seguinte o plano persistente mantém a âncora: não regenera a cauda", async () => {
    const first = render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(3));
    first.unmount();

    // Plano persistente v2.1: a janela é ancorada no dia em que o plano
    // nasceu, então abrir amanhã devolve a MESMA janela e os slots que já
    // foram gerados (items) — nada de refazer a semana do zero todo dia,
    // que era o que empilhava 4–6 recados num dia de teto menor.
    const day = 24 * 60 * 60 * 1000;
    const base = Date.now();
    h.plan = {
      ...h.plan,
      today: "2026-12-09",
      window: "v21:2026-12-08:7",
      slots: [
        {
          dayOffset: 0,
          day: "2026-12-09",
          at: new Date(base + day).toISOString(),
          intent: "dias_parado",
        },
        {
          dayOffset: 1,
          day: "2026-12-10",
          at: new Date(base + 2 * day).toISOString(),
          intent: "revisao_vencida",
        },
      ],
      items: [
        {
          id: 4002,
          messageId: 102,
          at: new Date(base + day).toISOString(),
          title: "Mentor SOE",
          body: "recado dias_parado",
          intent: "dias_parado",
        },
        {
          id: 4003,
          messageId: 103,
          at: new Date(base + 2 * day).toISOString(),
          title: "Mentor SOE",
          body: "recado revisao_vencida",
          intent: "revisao_vencida",
        },
      ],
    };
    h.pending.mockResolvedValue({
      count: 2,
      canNotify: true,
      nextAt: base + day,
    });

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Nenhum recado novo gerado, nenhum futuro apagado, âncora preservada.
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
    expect(h.clearFuture).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "v21:2026-12-08:7",
    );
  });

  test("sem chave de IA gera pelo template e agenda a semana", async () => {
    h.stats = { settings: { aiApiKey: "", aiProvider: "gemini" } };

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(1));

    // Sem chave não é silêncio: o turno cai no template com dado real.
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
    const status = JSON.parse(
      window.localStorage.getItem("soe_mentor_beat_status_v1") ?? "{}",
    );
    expect(status.state).toBe("ok");
    expect(status.keyPresent).toBe(false);
    expect(status.detail).toContain("template determinístico");
  });

  test("sem permissão gera e agenda, registra o bloqueio e confirma ao conceder", async () => {
    h.pending.mockResolvedValue({ count: 0, canNotify: false, nextAt: null });
    h.requestPermission.mockResolvedValue(false);

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(1));

    expect(h.requestPermission).toHaveBeenCalled();
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
    const status = JSON.parse(
      window.localStorage.getItem("soe_mentor_beat_status_v1") ?? "{}",
    );
    expect(status.state).toBe("blocked");
    expect(status.reason).toBe("sem_permissao_notificacao");
    expect(status.scheduledCount).toBe(3);

    h.pending.mockResolvedValue({ count: 3, canNotify: true, nextAt: null });
    h.requestPermission.mockResolvedValue(true);
    window.dispatchEvent(new Event("focus"));
    await waitFor(() =>
      expect(
        JSON.parse(
          window.localStorage.getItem("soe_mentor_beat_status_v1") ?? "{}",
        ).state,
      ).toBe("ok"),
    );
    // Confirmar permissão não gera recado de novo.
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);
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

    // Fila vazia é enviada para cancelar fantasmas; ciclo não é consumido.
    expect(h.schedule).toHaveBeenCalledWith({ items: [] });
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBeNull();
    expect(
      JSON.parse(
        window.localStorage.getItem("soe_mentor_beat_status_v1") ?? "{}",
      ),
    ).toMatchObject({ state: "partial", reason: "falha_geracao", failed: 3 });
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
      // Sem timer exato re-armado (e com o debounce da ignição já vencido):
      // sobram só os dois intervalos de 5 min.
      expect(timersVisible).toBeGreaterThan(2);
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

  test("reexecução manual retenta após falha sem duplicar sucesso", async () => {
    h.mutateAsync.mockRejectedValueOnce(new Error("IA fora"));
    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(1));
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);

    window.dispatchEvent(
      new CustomEvent("soe:mentor-beat-rerun", {
        detail: { trigger: "manual" },
      }),
    );
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(2));
    // Só o slot que falhou é gerado de novo.
    expect(h.mutateAsync).toHaveBeenCalledTimes(4);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "v21:2026-12-08:7",
    );
  });

  test("chat agendou (soe:mentor-agenda): despacha já e rearma o timer exato", async () => {
    h.followUpDispatch.mockImplementation((_input: any, opts: any) => {
      opts?.onSuccess?.({ delivered: 0, nextAt: Date.now() + 60_000 });
    });
    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.followUpDispatch).toHaveBeenCalledTimes(1));

    // Sem o evento, o próximo disparo só viria no tick de 5 min.
    window.dispatchEvent(new CustomEvent("soe:mentor-agenda"));
    await waitFor(() => expect(h.followUpDispatch).toHaveBeenCalledTimes(2));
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
