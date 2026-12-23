import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  buildMentorExtraSignals,
  buildPersistentMentorPlan,
  enforceMentorCapGap,
  mentorIntentCooldowns,
  mentorSlotFits,
  pickMentorIntentByAging,
} from "../server/mentorBeatV21";
import { runMentorBeatIgnition } from "@/lib/mentorBeatIgnition";
import {
  mentorBeatDecisionLabel,
  mentorBeatReasonLabel,
  mentorSnapshotAgeLabel,
} from "@/lib/mentorBeatStatus";
import { honestMentorDesktopDecision } from "@/lib/mentorBeat";

const DAY = 86_400_000;
const HOUR = 3_600_000;

describe("plano persistente com aging", () => {
  const today = "2026-12-19";
  const now = Date.parse(`${today}T08:00:00`);
  const candidates = Array.from({ length: 7 }, (_, dayOffset) => {
    const day = new Date(now + dayOffset * DAY);
    const iso = day.toISOString().slice(0, 10);
    return [10, 20].map((hour) => ({
      day: iso,
      dayOffset,
      at: Date.parse(`${iso}T${hour}:00:00`),
      intent: "revisao_vencida",
      formato: "relatorio" as const,
    }));
  }).flat();

  test("cauda dias 5-6 sobrevive à reabertura no dia seguinte", () => {
    const intents = [
      "revisao_vencida",
      "erro_recorrente",
      "simulado",
      "discursiva",
    ];
    const first = buildPersistentMentorPlan({
      now,
      today,
      days: 7,
      cap: 3,
      intents,
      candidates,
      persisted: null,
      liveIntents: new Set(intents),
    });
    const tail = first.slots.filter((slot) => slot.dayOffset >= 5);
    expect(tail.length).toBeGreaterThan(0);

    const tomorrow = "2026-12-20";
    const nextCandidates = candidates.map((slot) => ({
      ...slot,
      dayOffset: slot.dayOffset - 1,
    }));
    const second = buildPersistentMentorPlan({
      now: now + DAY,
      today: tomorrow,
      days: 7,
      cap: 3,
      intents,
      candidates: nextCandidates,
      persisted: first.persisted,
      liveIntents: new Set(intents),
    });
    for (const slot of tail) {
      expect(
        second.slots.some(
          (row) => row.at === slot.at && row.intent === slot.intent,
        ),
      ).toBe(true);
    }
  });

  test("intent rico sem vaga no horizonte entra antes de repetir frequente", () => {
    const picked = pickMentorIntentByAging({
      intents: ["revisao_vencida", "erro_recorrente", "edital_cobertura"],
      today,
      lastPlanned: {
        revisao_vencida: "2026-12-01",
        edital_cobertura: "2026-12-18",
      },
      inHorizon: new Set(["revisao_vencida", "erro_recorrente"]),
    });
    expect(picked).toBe("edital_cobertura");

    const built = buildPersistentMentorPlan({
      now,
      today,
      days: 7,
      cap: 2,
      intents: [
        "revisao_vencida",
        "simulado",
        "discursiva",
        "edital_cobertura",
      ],
      candidates,
      persisted: null,
      liveIntents: new Set([
        "revisao_vencida",
        "simulado",
        "discursiva",
        "edital_cobertura",
      ]),
    });
    const planned = new Set(built.slots.map((slot) => slot.intent));
    expect(planned.has("simulado")).toBe(true);
    expect(planned.has("discursiva")).toBe(true);
    expect(planned.has("edital_cobertura")).toBe(true);
  });
});

describe("teto explícito em todos os caminhos, sem gap", () => {
  test("slot que fura teto explícito não cabe; encosto de horário cabe", () => {
    const at = Date.parse("2026-12-25T10:00:00");
    expect(
      mentorSlotFits({
        at,
        cap: 3,
        load: {
          delivered: 0,
          times: [at - 3 * HOUR, at - 2 * HOUR, at - HOUR],
        },
      }),
    ).toEqual({ ok: false, reason: "teto_atingido" });
    // Sem gap (ordem do dono): 10 min depois do anterior cabe igual.
    expect(
      mentorSlotFits({
        at,
        cap: 3,
        load: { delivered: 1, times: [at - 10 * 60_000] },
      }),
    ).toEqual({ ok: true });
    // Sem teto explícito (0/infinito) qualquer quantidade no dia cabe.
    expect(
      mentorSlotFits({
        at,
        cap: 0,
        load: { delivered: 99, times: [at - 60_000] },
      }),
    ).toEqual({ ok: true });
  });

  test("enforce corta 6 recados para o teto 3 contando os já agendados", () => {
    const day = "2026-12-20";
    const base = Date.parse(`${day}T08:00:00`);
    const slots = Array.from({ length: 6 }, (_, index) => ({
      day,
      at: base + index * HOUR,
      intent: "revisao_vencida",
    }));
    const kept = enforceMentorCapGap(slots, {
      cap: 3,
      existingByDay: new Map([
        [day, { delivered: 1, times: [base - 2 * HOUR] }],
      ]),
    });
    expect(kept).toHaveLength(2);
  });
});

describe("ignore por intent não vira cooldown", () => {
  test("ignores repetidos não calam o intent (sem cooldown)", () => {
    // Ordem do dono: ignore é registro/medição, nunca prazo. Quem quer
    // menos pausa a intenção explicitamente.
    const now = Date.parse("2026-12-19T12:00:00");
    const events = [
      {
        type: "ignored" as const,
        at: new Date(now - 3 * DAY).toISOString(),
        intent: "simulado",
      },
      {
        type: "dismissed" as const,
        at: new Date(now - DAY).toISOString(),
        intent: "simulado",
      },
      {
        type: "ignored" as const,
        at: new Date(now - DAY).toISOString(),
        intent: "erro_recorrente",
      },
    ];
    const cooldowns = mentorIntentCooldowns(events, now);
    expect(cooldowns.size).toBe(0);
    expect(cooldowns.has("simulado")).toBe(false);
    expect(cooldowns.has("erro_recorrente")).toBe(false);
  });
});

describe("sinais de progresso e calendário", () => {
  test("comemoração, retorno, véspera, pós-simulado e meta semanal", () => {
    const signals = buildMentorExtraSignals(
      {
        daysToExam: 1,
        pendingRevisions: 0,
        streak: { current: 14, studiedToday: true },
        mockExam: {
          date: "2026-12-18",
          scorePct: 82,
          cutoffPct: 75,
          weakestDiscipline: "Português",
          weakestAccuracy: 60,
        },
      },
      {
        today: "2026-12-19",
        weeklyMinutes: 700,
        dailyGoalMinutes: 90,
        returnGapDays: 5,
      },
    );
    const intents = signals.map((signal) => signal.intent);
    expect(intents).toContain("vespera_prova");
    expect(intents).toContain("pos_simulado");
    expect(intents).toContain("retorno_pausa");
    expect(intents).toContain("meta_semanal");
    expect(intents).toContain("progresso");
    for (const signal of signals) {
      expect(signal.fact).not.toMatch(/TEC/);
      expect(signal.targetDayOffset).toBe(0);
    }
  });

  test("dia da prova e silêncio sem dado", () => {
    expect(
      buildMentorExtraSignals({ daysToExam: 0 }, { today: "2026-12-19" }).map(
        (signal) => signal.intent,
      ),
    ).toEqual(["dia_prova"]);
    expect(buildMentorExtraSignals({}, { today: "2026-12-19" })).toEqual([]);
  });
});

describe("status honesto", () => {
  test("motivo cru vira frase e decisão sem entrega não diz que notificou", () => {
    expect(mentorBeatReasonLabel("motivo_morto")).toContain("não existe mais");
    expect(mentorBeatReasonLabel("cooldown_intent")).toContain("ignorados");
    expect(
      mentorBeatDecisionLabel({
        at: Date.now(),
        action: "notify",
        reason: "motivo_vivo",
        delivered: false,
      }),
    ).toContain("não foi confirmada");
    expect(mentorSnapshotAgeLabel(Date.now() - 2 * HOUR)).toContain("2 horas");
    expect(mentorSnapshotAgeLabel(null)).toContain("sem snapshot");
  });

  test("desktop sem permissão ou sem entrega registra silêncio", () => {
    expect(
      honestMentorDesktopDecision(
        { action: "notify", reason: "motivo_vivo", fact: "Fato" },
        { permission: "denied", delivered: false },
      ),
    ).toMatchObject({
      action: "skip",
      reason: "sem_permissao_notificacao",
      delivered: false,
    });
    expect(
      honestMentorDesktopDecision(
        { action: "notify", reason: "motivo_vivo", fact: "Fato" },
        { permission: "granted", delivered: false },
      ),
    ).toMatchObject({
      action: "skip",
      reason: "desktop_sem_entrega",
      delivered: false,
    });
    expect(
      honestMentorDesktopDecision(
        { action: "notify", reason: "motivo_vivo", fact: "Fato" },
        { permission: "granted", delivered: true },
      ),
    ).toMatchObject({ action: "notify", delivered: true });
  });
});

describe("ignição: rodízio por dia e fila sob teto explícito", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  test("primeiro slot de cada dia gera antes do segundo de hoje", async () => {
    const now = Date.now();
    const order: number[] = [];
    const slot = (dayOffset: number, hourOffset: number, intent: string) => ({
      dayOffset,
      day: "2026-12-19",
      at: new Date(now + dayOffset * DAY + hourOffset * HOUR).toISOString(),
      intent,
      formato: "relatorio",
    });
    const status = await runMentorBeatIgnition({
      plan: {
        today: "2026-12-19",
        window: "v21:2026-12-19:7",
        dailyCap: 3,
        slots: [
          slot(0, 1, "revisao_vencida"),
          slot(0, 3, "erro_recorrente"),
          slot(5, 1, "simulado"),
          slot(6, 1, "discursiva"),
        ],
        items: [],
        snapshot: { updatedAt: now - HOUR },
      },
      apiKey: "chave",
      pending: vi
        .fn()
        .mockResolvedValue({ count: 0, canNotify: true, nextAt: null }),
      requestPermission: vi.fn().mockResolvedValue(true),
      proactive: vi.fn().mockImplementation(async (input: any) => {
        order.push(input.planDay);
        return {
          delivered: true,
          messageId: 100 + order.length,
          notificationId: 9000 + order.length,
          at: new Date(input.at).toISOString(),
          text: "Recado com dado",
          notificationBody: "Recado com dado",
          intent: input.intent,
        };
      }),
      clearFuture: vi.fn().mockResolvedValue({ cancelled: 0, messages: 0 }),
      schedule: vi.fn().mockImplementation(async ({ items }: any) => ({
        scheduled: items.length,
        canNotify: true,
        nextAt: items[0]?.at ?? null,
      })),
    } as any);
    expect(order).toEqual([0, 5, 6, 0]);
    expect(status.dailyCap).toBe(3);
    expect(status.snapshotUpdatedAt).toBe(now - HOUR);
    expect(status.decisions.length).toBeGreaterThan(0);
  });

  test("fila final corta só o excesso do teto explícito, não o encosto", async () => {
    const now = new Date(2026, 11, 19, 9).getTime();
    const item = (id: number, offsetMin: number) => ({
      id,
      messageId: id,
      at: new Date(now + offsetMin * 60_000).toISOString(),
      title: "Mentor SOE",
      body: "Recado",
      kind: "recado",
      intent: "revisao_vencida",
    });
    const schedule = vi.fn().mockImplementation(async ({ items }: any) => ({
      scheduled: items.length,
      canNotify: true,
      nextAt: items[0]?.at ?? null,
    }));
    const status = await runMentorBeatIgnition({
      now: () => now,
      plan: {
        today: new Date(now).toISOString().slice(0, 10),
        window: "v21:x:7",
        dailyCap: 2,
        slots: [],
        items: [item(1, 60), item(2, 70), item(3, 180), item(4, 300)],
      },
      apiKey: "chave",
      pending: vi
        .fn()
        .mockResolvedValue({ count: 0, canNotify: true, nextAt: null }),
      requestPermission: vi.fn().mockResolvedValue(true),
      proactive: vi.fn(),
      clearFuture: vi.fn().mockResolvedValue({ cancelled: 0, messages: 0 }),
      schedule,
    } as any);
    // Teto explícito 2 corta o excesso; sem gap, o item encostado
    // (70 min, 10 min depois do primeiro) é dos que ficam.
    expect(schedule.mock.calls.at(-1)![0].items).toHaveLength(2);
    expect(
      status.decisions.some((row) => row.reason === "intervalo_minimo"),
    ).toBe(false);
    expect(status.decisions.some((row) => row.reason === "teto_atingido")).toBe(
      true,
    );
  });
});
