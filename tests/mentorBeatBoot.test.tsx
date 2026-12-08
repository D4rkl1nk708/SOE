import { render, waitFor } from "@testing-library/react";
import { describe, test, expect, vi, beforeEach } from "vitest";
import MentorBeatBoot, {
  MENTOR_BEAT_CYCLE_KEY,
} from "@/components/MentorBeatBoot";

/**
 * 6.10.1: a ignição do recado proativo.
 *
 * Antes, nada chamava `mentor.proactiveTurn` nem `MentorBeat.schedule`: o
 * mentor nunca puxava assunto. Estes quatro casos são os que o dono sentiu na
 * pele: sem chave, teto batido, entrega de verdade e reabrir o app.
 */

const h = vi.hoisted(() => ({
  native: true,
  stats: {
    settings: {
      aiApiKey: "chave-de-teste",
      aiProvider: "gemini",
      mentorDailyCap: 4,
    },
  } as any,
  plan: {
    today: "2026-12-08",
    dailyCap: 4,
    deliveredToday: 0,
    pendingToday: 0,
    remaining: 4,
    at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    items: [] as any[],
  } as any,
  pending: vi.fn(),
  schedule: vi.fn(),
  mutateAsync: vi.fn(),
  invalidateThread: vi.fn(),
  invalidateTurn: vi.fn(),
}));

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
    },
  },
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  h.native = true;
  h.stats = {
    settings: {
      aiApiKey: "chave-de-teste",
      aiProvider: "gemini",
      mentorDailyCap: 4,
    },
  };
  h.plan = {
    today: "2026-12-08",
    dailyCap: 4,
    deliveredToday: 0,
    pendingToday: 0,
    remaining: 4,
    at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    items: [],
  };
  h.pending.mockResolvedValue({ count: 0, canNotify: true });
  h.schedule.mockResolvedValue({ scheduled: 1, canNotify: true });
  h.mutateAsync.mockResolvedValue({
    delivered: true,
    messageId: 10,
    notificationId: 4242,
    at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    text: "Faz 3 dias que você não estuda Atos administrativos.",
    contextHash: "abc",
  });
});

describe("MentorBeatBoot (ignição do recado)", () => {
  test("sem chave de IA não chama IA nem agenda nada", async () => {
    h.stats = { settings: { aiApiKey: "", aiProvider: "gemini" } };

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });

  test("com o teto do dia batido não chama IA", async () => {
    h.plan = { ...h.plan, deliveredToday: 4, remaining: 0 };

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });

  test("sem permissão de notificação sai calado, sem gastar token", async () => {
    h.pending.mockResolvedValue({ count: 0, canNotify: false });

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });

  test("recado entregue vira alarme com o notificationId devolvido", async () => {
    h.plan = {
      ...h.plan,
      deliveredToday: 1,
      pendingToday: 1,
      remaining: 2,
      items: [
        {
          id: 4000,
          messageId: 9,
          at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          title: "Mentor SOE",
          body: "recado anterior",
        },
      ],
    };

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.schedule).toHaveBeenCalledTimes(1));

    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.mutateAsync.mock.calls[0][0]).toMatchObject({
      apiKey: "chave-de-teste",
      provider: "gemini",
      dailyCap: 4,
    });

    const scheduled = h.schedule.mock.calls[0][0].items;
    // O novo recado usa o notificationId do servidor e o corpo do texto.
    expect(scheduled).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 4242,
          messageId: 10,
          body: "Faz 3 dias que você não estuda Atos administrativos.",
        }),
        // A fila anterior continua na lista (o nativo substitui a fila).
        expect.objectContaining({ id: 4000, messageId: 9 }),
      ]),
    );
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "2026-12-08|4|1|1",
    );
  });

  test("segunda abertura no mesmo dia não duplica recado nem alarme", async () => {
    const first = render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(1));
    first.unmount();

    // O recado ficou agendado: a próxima abertura vê o mesmo ciclo.
    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.schedule).toHaveBeenCalledTimes(1);
  });

  test("falha de rede solta a marca e não derruba o boot", async () => {
    h.mutateAsync.mockRejectedValue(new Error("sem rede"));

    render(<MentorBeatBoot />);
    await waitFor(() => expect(h.mutateAsync).toHaveBeenCalledTimes(1));

    expect(h.schedule).not.toHaveBeenCalled();
    // Próxima abertura pode tentar de novo no mesmo ciclo.
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBeNull();
  });

  test("no desktop não faz nada", async () => {
    h.native = false;

    render(<MentorBeatBoot />);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(h.pending).not.toHaveBeenCalled();
    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });
});
