import { beforeEach, describe, expect, test, vi } from "vitest";
import { runMentorBeatIgnition } from "@/lib/mentorBeatIgnition";
import {
  MENTOR_BEAT_CYCLE_KEY,
  readMentorBeatStatus,
} from "@/lib/mentorBeatStatus";

/**
 * Regressões do relato "a proatividade não funciona de verdade":
 * ignição one-shot, silêncio sem motivo, ciclo consumido antes da confirmação
 * nativa e fila antiga apagada antes de existir substituto confirmado.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function plan(overrides: any = {}) {
  const now = Date.now();
  return {
    today: "2026-12-17",
    window: "2026-12-17:7",
    dailyCap: 2,
    deliveredToday: 0,
    pendingToday: 0,
    remaining: 2,
    intents: ["revisao_vencida"],
    slots: [
      {
        dayOffset: 1,
        day: "2026-12-18",
        at: new Date(now + DAY).toISOString(),
        intent: "revisao_vencida",
        formato: "relatorio",
      },
    ],
    items: [],
    pausedUntil: null,
    ...overrides,
  };
}

function deps(overrides: any = {}) {
  return {
    plan: plan(),
    apiKey: "chave",
    provider: "gemini",
    trigger: "abertura",
    pending: vi.fn().mockResolvedValue({
      count: 0,
      canNotify: true,
      canScheduleExact: true,
      nextAt: null,
    }),
    requestPermission: vi.fn().mockResolvedValue(true),
    proactive: vi.fn().mockImplementation(async (input: any) => ({
      delivered: true,
      messageId: 101,
      notificationId: 9001,
      at: new Date(input.at).toISOString(),
      text: "Recado com dado real",
      notificationBody: "Recado com dado real",
    })),
    clearFuture: vi.fn().mockResolvedValue({ cancelled: 0, messages: 0 }),
    schedule: vi.fn().mockImplementation(async ({ items }: any) => ({
      scheduled: items.length,
      canNotify: true,
      canScheduleExact: true,
      nextAt: items[0]?.at ?? null,
    })),
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("ignição diagnosticável do Mentor", () => {
  test("sem permissão gera e agenda mesmo assim, registra o bloqueio e confirma quando ela é concedida", async () => {
    const d = deps({
      pending: vi
        .fn()
        .mockResolvedValueOnce({ count: 0, canNotify: false, nextAt: null })
        .mockResolvedValue({ count: 0, canNotify: true, nextAt: null }),
      requestPermission: vi.fn().mockResolvedValue(false),
    });

    const blocked = await runMentorBeatIgnition(d as any);
    expect(blocked.state).toBe("blocked");
    expect(blocked.reason).toBe("sem_permissao_notificacao");
    // A fila fica agendada no Android: conceder a permissão depois, mesmo
    // sem reabrir o app, entrega. Gerar de novo não é necessário.
    expect(blocked.scheduledCount).toBe(1);
    expect(blocked.nextAt).not.toBeNull();
    expect(d.proactive).toHaveBeenCalledTimes(1);
    expect(d.schedule).toHaveBeenCalled();
    expect(readMentorBeatStatus()?.reason).toBe("sem_permissao_notificacao");

    const granted = await runMentorBeatIgnition({
      ...(d as any),
      trigger: "retorno",
      requestPermission: vi.fn().mockResolvedValue(true),
    });
    expect(granted.state).toBe("ok");
    expect(granted.scheduledCount).toBe(1);
    expect(d.proactive).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "2026-12-17:7",
    );
  });

  test("sem chave gera pelo template determinístico em vez de calar", async () => {
    const d = deps({ apiKey: "  " });
    const status = await runMentorBeatIgnition(d as any);
    // O turno proativo sem chave cai no template com dado real; a ignição
    // não pode barrar antes e transformar sinal real em silêncio.
    expect(d.proactive).toHaveBeenCalledTimes(1);
    expect(status).toMatchObject({
      state: "ok",
      keyPresent: false,
      scheduledCount: 1,
      cycleComplete: true,
    });
    expect(status.detail).toContain("template determinístico");
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBe(
      "2026-12-17:7",
    );
  });

  test("delivered=false fica registrado e só conclui após confirmar fila vazia no Android", async () => {
    const d = deps({
      proactive: vi.fn().mockResolvedValue({
        delivered: false,
        skipReason: "sem_dado_verificavel",
      }),
    });
    const status = await runMentorBeatIgnition(d as any);
    expect(d.schedule).toHaveBeenCalledWith({ items: [] });
    expect(status.state).toBe("skipped");
    expect(status.reason).toBe("sem_dado_verificavel");
    expect(status.skipped).toBe(1);
    expect(status.scheduledCount).toBe(0);
    expect(status.cycleComplete).toBe(true);
  });

  test("falha ao confirmar no Android não marca ciclo e preserva a fila antiga", async () => {
    const now = Date.now();
    const oldAt = now + DAY;
    const d = deps({
      plan: plan({
        slots: [
          {
            dayOffset: 1,
            day: "2026-12-18",
            at: new Date(oldAt).toISOString(),
            intent: "revisao_vencida",
            formato: "relatorio",
          },
        ],
        items: [
          {
            id: 7001,
            messageId: 701,
            at: new Date(oldAt).toISOString(),
            title: "Mentor SOE",
            body: "Recado antigo ainda válido",
            kind: "proactive",
          },
        ],
      }),
      proactive: vi.fn().mockRejectedValue(new Error("IA fora do ar")),
      schedule: vi.fn().mockImplementation(async ({ items }: any) => ({
        scheduled: items.length,
        canNotify: true,
        nextAt: items[0]?.at ?? null,
      })),
    });

    const status = await runMentorBeatIgnition(d as any);
    expect(status.state).toBe("partial");
    expect(status.reason).toBe("falha_geracao");
    expect(status.failed).toBe(1);
    expect(status.cycleComplete).toBe(false);
    expect(d.clearFuture).not.toHaveBeenCalled();
    expect(d.schedule.mock.calls.at(-1)[0].items).toEqual([
      expect.objectContaining({ id: 7001, body: "Recado antigo ainda válido" }),
    ]);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBeNull();
  });

  test("scheduled menor que a fila é erro visível e não conclui o ciclo", async () => {
    const d = deps({
      schedule: vi.fn().mockResolvedValue({
        scheduled: 0,
        canNotify: true,
        nextAt: null,
      }),
    });
    const status = await runMentorBeatIgnition(d as any);
    expect(status.state).toBe("error");
    expect(status.reason).toBe("fila_nativa_nao_confirmada");
    expect(status.cycleComplete).toBe(false);
    expect(window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY)).toBeNull();
  });

  test("ciclo concluído repara fila nativa divergente sem gerar recado novo", async () => {
    const now = Date.now();
    const at = now + DAY;
    window.localStorage.setItem(MENTOR_BEAT_CYCLE_KEY, "2026-12-17:7");
    const d = deps({
      plan: plan({
        slots: [
          {
            dayOffset: 1,
            day: "2026-12-18",
            at: new Date(at).toISOString(),
            intent: "revisao_vencida",
            formato: "relatorio",
          },
        ],
        items: [
          {
            id: 8001,
            messageId: 801,
            at: new Date(at).toISOString(),
            title: "Mentor SOE",
            body: "Já gerado",
            kind: "proactive",
          },
        ],
      }),
      pending: vi.fn().mockResolvedValue({
        count: 0,
        canNotify: true,
        canScheduleExact: false,
        nextAt: null,
      }),
    });

    const status = await runMentorBeatIgnition(d as any);
    expect(d.proactive).not.toHaveBeenCalled();
    expect(d.schedule).toHaveBeenCalledWith({
      items: [expect.objectContaining({ id: 8001, at })],
    });
    expect(status.state).toBe("ok");
    expect(status.reason).toBe("fila_nativa_reparada");
    expect(status.scheduledCount).toBe(1);
    expect(status.nextAt).toBe(at);
  });

  test("pausa cancela fantasmas com fila vazia e registra o motivo", async () => {
    const d = deps({
      plan: plan({ pausedUntil: new Date(Date.now() + DAY).toISOString() }),
      pending: vi.fn().mockResolvedValue({
        count: 3,
        canNotify: true,
        nextAt: Date.now() + HOUR,
      }),
    });
    const status = await runMentorBeatIgnition(d as any);
    expect(d.schedule).toHaveBeenCalledWith({ items: [] });
    expect(status).toMatchObject({
      state: "paused",
      reason: "pausado_pelo_dono",
      scheduledCount: 0,
      nextAt: null,
      cycleComplete: false,
    });
  });

  test("item do plano leva route, validUntil e intent até a fila nativa", async () => {
    const at = Date.now() + DAY;
    const validUntil = at + 6 * HOUR;
    const today = [
      new Date(at).getFullYear(),
      String(new Date(at).getMonth() + 1).padStart(2, "0"),
      String(new Date(at).getDate()).padStart(2, "0"),
    ].join("-");
    const d = deps({
      plan: plan({
        today,
        slots: [],
        items: [
          {
            id: 8101,
            messageId: 811,
            at: new Date(at).toISOString(),
            title: "Mentor SOE",
            body: "4 revisões vencidas",
            kind: "recado",
            route: "/revisions?topicId=4",
            intent: "revisao_vencida",
            fingerprint: "revisao_vencida|direito|4|2",
            validUntil: new Date(validUntil).toISOString(),
          },
        ],
      }),
    });

    const status = await runMentorBeatIgnition(d as any);
    expect(d.proactive).not.toHaveBeenCalled();
    expect(d.schedule.mock.calls.at(-1)[0].items).toEqual([
      expect.objectContaining({
        id: 8101,
        at,
        route: "/revisions?topicId=4",
        validUntil,
        intent: "revisao_vencida",
      }),
    ]);
    expect(status.queue[0]).toMatchObject({
      route: "/revisions?topicId=4",
      validUntil,
    });
  });

  test("recado gerado ganha rota validada e validade de 6h; rota externa cai", async () => {
    const d = deps({
      proactive: vi.fn().mockImplementation(async (input: any) => ({
        delivered: true,
        messageId: 102,
        notificationId: 9002,
        at: new Date(input.at).toISOString(),
        text: "Recado com ação",
        notificationBody: "Recado com ação",
        actionRoute: "/question-errors",
        actionLabel: "Treinar esse tópico",
        intent: "erro_recorrente",
      })),
    });
    await runMentorBeatIgnition(d as any);
    const generated = d.schedule.mock.calls.at(-1)[0].items[0];
    expect(generated.route).toBe("/question-errors");
    expect(generated.intent).toBe("erro_recorrente");
    expect(generated.validUntil).toBe(generated.at + 6 * HOUR);

    window.localStorage.clear();
    const hostile = deps({
      proactive: vi.fn().mockImplementation(async (input: any) => ({
        delivered: true,
        messageId: 103,
        notificationId: 9003,
        at: new Date(input.at).toISOString(),
        text: "Recado",
        notificationBody: "Recado",
        actionRoute: "https://evil.example/revisions",
        intent: "revisao_vencida",
      })),
    });
    await runMentorBeatIgnition(hostile as any);
    const item = hostile.schedule.mock.calls.at(-1)[0].items[0];
    expect(item.route).toBeNull();
    expect(item.validUntil).toBe(item.at + 6 * HOUR);
  });
});
