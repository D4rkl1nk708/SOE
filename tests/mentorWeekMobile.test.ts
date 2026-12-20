/** @vitest-environment node */
/**
 * 6.10.2: o plano da semana funciona igual no celular (Dexie).
 *
 * O componente da ignição chama `mentor.beatPlan` que, no Android, cai no link
 * local. Se o celular não planejasse a semana, o app do bolso continuaria mudo
 * nos dias sem abrir — que era exatamente o furo.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

/** Meio-dia local: o teste não depende da hora em que a suíte roda. */
function atNoon(): number {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  return now.getTime();
}

async function seed(localDb: any) {
  await localDb.localAuthMe();
  const { id: disciplineId } = await localDb.localDisciplineCreate({
    name: "Direito Constitucional",
    color: "#334455",
    weight: 1,
  });
  // Tópico estudado no passado: o próprio app cria as revisões vencidas.
  const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  const studyDate = [
    past.getFullYear(),
    String(past.getMonth() + 1).padStart(2, "0"),
    String(past.getDate()).padStart(2, "0"),
  ].join("-");
  const { id: topicId } = await localDb.localTopicCreate({
    name: "Controle de constitucionalidade",
    disciplineId,
    studyDate,
  });
  const revisions = await localDb.localRevisionList();
  expect(revisions.length).toBeGreaterThan(0);
  return { disciplineId, topicId };
}

describe("plano da semana no celular", () => {
  beforeEach(async () => {
    const localDb = await import("../client/src/lib/localDb");
    const user = await localDb.localAuthMe();
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
  });

  it("planeja os próximos 7 dias, sem limite diário padrão", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await seed(localDb);

    const plan = await localDb.localMentorBeatPlan();

    // Janela ancorada do plano persistente v2.1 (igual ao servidor):
    // abrir amanhã não refaz a semana nem troca a janela.
    expect(plan.window).toBe(`v21:${plan.today}:7`);
    // Sem teto padrão (ordem do dono): dailyCap/remaining null = sem limite.
    expect(plan.dailyCap).toBeNull();
    expect(plan.remaining).toBeNull();
    const days = Array.from(
      new Set(plan.slots.map((slot: any) => slot.dayOffset)),
    ).sort((a, b) => Number(a) - Number(b));
    expect(days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (const slot of plan.slots) {
      expect(Date.parse(slot.at)).toBeGreaterThan(Date.now());
    }
  });

  it("recado de dia futuro não conta como entregue hoje, no celular também", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await seed(localDb);

    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setHours(10, 0, 0, 0);
    const first = await localDb.localMentorProactiveTurn({
      intent: "revisao_vencida",
      planDay: 1,
      at: tomorrow.getTime(),
    });
    expect(first.delivered).toBe(true);

    const plan = await localDb.localMentorBeatPlan();
    expect(plan.deliveredToday).toBe(0);

    const again = await localDb.localMentorProactiveTurn({
      intent: "revisao_vencida",
      planDay: 1,
      at: tomorrow.getTime(),
    });
    expect(again.delivered).toBe(false);
    expect(again.skipReason).toBe("ja_agendado");
  });

  it("limpa só o futuro não entregue", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await seed(localDb);

    const now = atNoon();
    const todayBeat = await localDb.localMentorProactiveTurn({ at: now });
    expect(todayBeat.delivered).toBe(true);
    const futureAt = new Date(now + 3 * 24 * 60 * 60 * 1000);
    futureAt.setHours(10, 0, 0, 0);
    const futureBeat = await localDb.localMentorProactiveTurn({
      intent: "dias_parado",
      planDay: 3,
      at: futureAt.getTime(),
    });
    expect(futureBeat.delivered).toBe(true);

    const cleared = await localDb.localMentorClearFutureAgenda();
    expect(cleared.cancelled).toBeGreaterThanOrEqual(1);

    const agenda = await localDb.localMentorAgendaList({ state: "pending" });
    const messages = await localDb.localMentorMessageList({ limit: 100 });
    const ids = messages.map((message: any) => message.id);

    expect(
      agenda.some((item: any) => item.messageId === todayBeat.messageId),
    ).toBe(true);
    expect(ids).toContain(todayBeat.messageId);
    expect(ids).not.toContain(futureBeat.messageId);
  });
  it("replaceAt e keepNotificationIds têm a mesma semântica no celular", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await seed(localDb);
    const futureAt = new Date(atNoon() + 3 * 24 * 60 * 60 * 1000);
    futureAt.setHours(10, 0, 0, 0);
    const first = await localDb.localMentorProactiveTurn({
      intent: "revisao_vencida",
      planDay: 3,
      at: futureAt.getTime(),
    });
    expect(first.delivered).toBe(true);

    const plan = await localDb.localMentorBeatPlan();
    expect(plan.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first.notificationId, kind: "recado" }),
      ]),
    );
    const kept = await localDb.localMentorClearFutureAgenda({
      keepNotificationIds: [first.notificationId!],
    });
    expect(kept.cancelled).toBe(0);

    const replaced = await localDb.localMentorProactiveTurn({
      intent: "dias_parado",
      planDay: 3,
      at: futureAt.getTime(),
      replaceAt: true,
    });
    expect(replaced.delivered).toBe(true);
    const pending = await localDb.localMentorAgendaList({ state: "pending" });
    expect(
      pending.filter((item: any) => item.at === futureAt.toISOString()),
    ).toHaveLength(1);
    const ids = (await localDb.localMentorMessageList({ limit: 100 })).map(
      (message: any) => message.id,
    );
    expect(ids).not.toContain(first.messageId);
    expect(ids).toContain(replaced.messageId);
  });
});
