/** @vitest-environment node */
/**
 * F2 no servidor: o item do motor vira UMA mensagem na conversa, com freios
 * rechecados na hora de mostrar. Zero IA, zero rede, zero notificação.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";
import { addLocalDays, localDayISO } from "@shared/localDay";

let dir = "";
let userId = 0;
let topicIds: number[] = [];

async function seed() {
  await storage.upsertUser({ openId: "aluno-f2", name: "Aluno F2" });
  const user = (await storage.getUserByOpenId("aluno-f2"))!;
  userId = user.id;
  const today = localDayISO();
  await storage.updateUserSettings(userId, {
    studyStreak: {
      current: 5,
      best: 9,
      lastStudyDate: addLocalDays(today, -3),
    },
    dailyGoalMinutes: 60,
    exams: [
      {
        id: "pf",
        name: "PF Agente",
        date: addLocalDays(today, 5),
        targetScore: 70,
      },
    ],
    studySessionLog: Array.from({ length: 6 }, (_, index) => ({
      date: addLocalDays(today, -(index + 1)),
      hourStart: 21,
      durationMin: 20 + index,
      accuracy: 0.7,
      questions: 10,
      correct: 7,
    })),
  } as any);

  topicIds = [];
  const names = ["Raciocínio Lógico", "Português", "Direito Constitucional"];
  for (const [index, name] of names.entries()) {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name,
      color: "#111111",
      weight: 1,
    });
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: index === 1 ? "Crase" : `Revisão ${index === 0 ? "A" : "B"}`,
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    topicIds.push(topicId);
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: index === 0 ? 4 : 6,
      errorCount: index === 0 ? 8 : 5,
    });
    await storage.createRevisions([
      {
        userId,
        topicId,
        revisionNumber: 1,
        scheduledDate: today,
        type: "revision",
      } as any,
    ]);
  }
  for (let index = 0; index < 7; index += 1) {
    await storage.saveQuestionError({
      userId,
      topicId: topicIds[1],
      disciplineId: 2,
      statement: `Questão ${index + 1}`,
      alternatives: [
        { letter: "A", text: "a" },
        { letter: "B", text: "à" },
      ],
      correctAnswer: "B",
    } as any);
  }
  await storage.getOrCreateMentorThread(userId);
}

function caller() {
  return appRouter.createCaller({ user: { id: userId } } as any);
}

function atNoon(offsetDays = 0): number {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

async function cards(): Promise<any[]> {
  const thread = await storage.getOrCreateMentorThread(userId);
  const messages = await storage.listMentorMessages(userId, thread.id, 200);
  return messages.filter((message: any) => message.kind === "oportunidade");
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-f2-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await seed();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("card na conversa", () => {
  it("entrega uma mensagem com texto, evidência e metadados do item", async () => {
    const result = await caller().mentor.proactiveCycle({
      now: atNoon(),
      origem: "abertura",
    });
    expect(result.delivered).toBe(1);
    // Quatro itens decididos no dia; só um vira card.
    expect(result.decided).toBeGreaterThanOrEqual(4);

    const messages = await cards();
    expect(messages).toHaveLength(1);
    const message = messages[0];
    expect(message.role).toBe("assistant");
    expect(message.opportunityId).toBeGreaterThan(0);
    expect(message.opportunity).toMatchObject({
      id: message.opportunityId,
      state: "offered",
      label: expect.any(String),
      route: expect.any(String),
    });
    expect(message.citations.length).toBeGreaterThanOrEqual(2);
    expect(
      message.citations.filter((row: any) => /\d/.test(row.value)).length,
    ).toBeGreaterThanOrEqual(2);
    expect(message.content).toContain("Crase");
    // Começar leva à rota do item, já com o filtro do tópico.
    expect(message.opportunity.route).toContain("/question-session?topicId=");
    expect(message.opportunity.route).toContain("topicName=Crase");

    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    const offered = rows.find((row) => row.id === message.opportunityId)!;
    expect(offered.state).toBe("offered");
    expect(offered.text).toBe(message.content);
    expect(offered.format).toBe("relatorio");
    expect(offered.messageId).toBe(message.id);
    expect(offered.offeredAt).toBeTruthy();
    expect(offered.text).not.toContain("atraso");
  });

  it("dois ciclos no mesmo dia não duplicam a mensagem", async () => {
    const api = caller();
    const first = await api.mentor.proactiveCycle({ now: atNoon() });
    const second = await api.mentor.proactiveCycle({ now: atNoon() });
    expect(first.delivered).toBe(1);
    expect(second.delivered).toBe(0);
    expect(await cards()).toHaveLength(1);
    expect(second.skipped.some((row) => row.reason === "already_handled")).toBe(
      true,
    );
  });

  it("teto do dia já consumido por um turno bloqueia o card", async () => {
    await storage.updateUserSettings(userId, { mentorDailyCap: 1 } as any);
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "anterior",
      delivered: true,
    });
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(0);
    expect(result.skipped.some((row) => row.reason === "budget")).toBe(true);
    expect(await cards()).toHaveLength(0);
  });

  it("janela 22h-7h silencia o card", async () => {
    const night = new Date(atNoon());
    night.setHours(23, 0, 0, 0);
    const result = await caller().mentor.proactiveCycle({ now: night.getTime() });
    expect(result.delivered).toBe(0);
    expect(result.skipped.some((row) => row.reason === "quiet_hours")).toBe(
      true,
    );
    expect(await cards()).toHaveLength(0);
  });

  it("dia da prova não entrega nem prepara item", async () => {
    await storage.updateUserSettings(userId, {
      exams: [{ id: "pf", name: "PF Agente", date: localDayISO() }],
    } as any);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.prepared).toBe(0);
    expect(result.delivered).toBe(0);
    expect(await cards()).toHaveLength(0);
  });

  it("flag desligada volta ao mudo do 6.10.5, sem apagar decisão", async () => {
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: false,
    } as any);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(0);
    expect(await cards()).toHaveLength(0);
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((row) => row.text == null)).toBe(true);
    expect(rows.every((row) => row.decision != null)).toBe(true);
  });

  it("o recado pendente do dia cai só depois de a mensagem existir", async () => {
    const draft = await storage.appendMentorMessage(userId, {
      role: "assistant",
      content: "Recado planejado do dia.",
      kind: "briefing",
    });
    const [agenda] = await storage.scheduleMentorAgenda(userId, [
      { at: new Date(atNoon() + 60_000).toISOString(), messageId: draft.id },
    ]);

    const order: string[] = [];
    const append = storage.appendMentorMessage;
    const cancel = storage.updateMentorAgendaState;
    vi.spyOn(storage, "appendMentorMessage").mockImplementation(
      async (...args: any[]) => {
        order.push("message");
        return (append as any)(...args);
      },
    );
    vi.spyOn(storage, "updateMentorAgendaState").mockImplementation(
      async (...args: any[]) => {
        order.push("cancel");
        return (cancel as any)(...args);
      },
    );

    await caller().mentor.proactiveCycle({ now: atNoon() });

    expect(order[0]).toBe("message");
    expect(order).toContain("cancel");
    expect(order.indexOf("message")).toBeLessThan(order.indexOf("cancel"));
    expect(await cards()).toHaveLength(1);
    const after = await storage.listMentorAgenda(userId, { state: "cancelled" });
    expect(after.some((item) => item.id === agenda.id)).toBe(true);
    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 200);
    expect(messages.some((message) => message.id === draft.id)).toBe(false);
  });

  it("reagir grava o estado no item e na mensagem; aceito não repete", async () => {
    const api = caller();
    await api.mentor.proactiveCycle({ now: atNoon() });
    const [message] = await cards();
    const reaction = await api.mentor.reactOpportunity({
      opportunityId: message.opportunityId,
      reaction: "accepted",
    });
    expect(reaction.updated).toBe(true);
    expect(reaction.opportunity?.state).toBe("accepted");
    const [after] = await cards();
    expect(after.opportunity.state).toBe("accepted");

    const again = await api.mentor.proactiveCycle({ now: atNoon() });
    expect(again.delivered).toBe(0);
    expect(await cards()).toHaveLength(1);
  });

  it("Depois volta em 24 h se o item ainda valer", async () => {
    const api = caller();
    await api.mentor.proactiveCycle({ now: atNoon() });
    const [message] = await cards();
    await api.mentor.reactOpportunity({
      opportunityId: message.opportunityId,
      reaction: "snoozed",
    });
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows.find((row) => row.id === message.opportunityId)?.state).toBe(
      "snoozed",
    );

    const tomorrow = await api.mentor.proactiveCycle({ now: atNoon(1) });
    expect(tomorrow.delivered).toBe(1);
    const all = await cards();
    expect(all).toHaveLength(2);
    // O mesmo item volta com o mesmo texto, porque "Depois" pediu isso.
    expect(all[1].content).toBe(message.content);
  });

  it("dispensar trava o tópico por 30 dias no dia seguinte", async () => {
    const api = caller();
    await api.mentor.proactiveCycle({ now: atNoon() });
    const [message] = await cards();
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    const offered = rows.find((row) => row.id === message.opportunityId)!;
    await api.mentor.reactOpportunity({
      opportunityId: message.opportunityId,
      reaction: "dismissed",
    });

    const next = await api.mentor.proactiveCycle({ now: atNoon(1) });
    expect(
      next.skipped.some(
        (row) =>
          row.reason === "already_handled" &&
          row.key.startsWith(`${offered.kind}|${offered.topicId}|`),
      ),
    ).toBe(true);
  });

  it("item mostrado há 24 h sem reação vira ignored", async () => {
    const api = caller();
    await api.mentor.proactiveCycle({ now: atNoon() });
    const [message] = await cards();
    await storage.setMentorOpportunityState(
      userId,
      message.opportunityId,
      "offered",
      { offeredAt: new Date(atNoon() - 25 * 60 * 60_000).toISOString() },
    );
    await api.mentor.proactiveCycle({ now: atNoon() });
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows.find((row) => row.id === message.opportunityId)?.state).toBe(
      "ignored",
    );
  });

  it("silêncio do guard fica gravado no turno com o motivo", async () => {
    const api = caller();
    await api.mentor.proactiveCycle({ now: atNoon() });
    const [first] = await cards();
    // No dia seguinte o mesmo texto ainda está na janela de 14 dias: o guard
    // silencia, e o motivo precisa ficar na auditoria do turno.
    await api.mentor.proactiveCycle({ now: atNoon(1) });
    const day = localDayISO(new Date(atNoon(1)));
    const turns = await storage.getMentorTurnsForLocalDay(userId, day);
    expect(
      turns.some(
        (turn) =>
          !turn.delivered && turn.skipReason === "repetido_14d",
      ),
    ).toBe(true);
    expect(first.content.length).toBeGreaterThan(0);
  });

  it("zero rede e zero IA: fetch armadilhado não é chamado", async () => {
    const trap = vi.fn(() => {
      throw new Error("rede proibida na F2");
    });
    vi.stubGlobal("fetch", trap);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(1);
    expect(trap).not.toHaveBeenCalled();
  });

  it("interruptor desligado pelo settings cala o ciclo e religado faz o card nascer", async () => {
    await caller().v10.updateV10Settings({
      mentorOpportunityDelivery: false,
    });
    expect(
      (await storage.getUserSettings(userId))!.mentorOpportunityDelivery,
    ).toBe(false);

    const off = await caller().mentor.proactiveCycle({
      now: atNoon(),
      origem: "abertura",
    });
    expect(off.delivered).toBe(0);
    expect(await cards()).toHaveLength(0);
    // A decisão continua registrada: o freio é de entrega, não de análise.
    expect(off.decided).toBeGreaterThan(0);
    const offRows = await storage.listMentorOpportunities(userId, {
      limit: 50,
    });
    expect(offRows.length).toBeGreaterThan(0);
    expect(offRows.every((row) => row.text == null && row.messageId == null)).toBe(
      true,
    );

    await caller().v10.updateV10Settings({
      mentorOpportunityDelivery: true,
    });
    expect(
      (await storage.getUserSettings(userId))!.mentorOpportunityDelivery,
    ).toBe(true);

    const on = await caller().mentor.proactiveCycle({
      now: atNoon(),
      origem: "abertura",
    });
    expect(on.delivered).toBe(1);
    expect(await cards()).toHaveLength(1);
  });

  it("tópico com número no nome grava motivo próprio, não low_confidence", async () => {
    // Todos os itens do dia ficam com número no nome: o primeiro que chega ao
    // texto grava o motivo; os outros caem no teto.
    const topics = await storage.getTopicsByUser(userId);
    for (const topic of topics) {
      await storage.updateTopic(topic.id, userId, { name: "Lei 8.112/1990" });
      await storage.updateDiscipline(topic.disciplineId, userId, {
        name: "Direito 8.112/1990",
      });
    }

    const result = await caller().mentor.proactiveCycle({
      now: atNoon(),
      origem: "abertura",
    });
    expect(
      result.skipped.some(
        (row) => row.reason === "nome_topico_com_digito",
      ),
    ).toBe(true);

    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    const digit = rows.find((row) => row.topicName === "Lei 8.112/1990");
    expect(digit?.decision?.action).toBe("skip");
    expect(digit?.decision?.reason).toBe("nome_topico_com_digito");

    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(),
    );
    expect(
      turns.some((turn) => turn.skipReason === "nome_topico_com_digito"),
    ).toBe(true);
  });

});
