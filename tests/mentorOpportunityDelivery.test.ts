/** @vitest-environment node */
/**
 * P0 no servidor: o sinal do catálogo vira UMA mensagem na conversa, com
 * factKeys, razão, ação pronta e o guardião de números no caminho.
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
        scheduledDate: addLocalDays(today, -1),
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

describe("card na conversa (P0)", () => {
  it("entrega os grupos com fato citado, razão, ação e metadados", async () => {
    // 6.10.25: catálogo entrega todos os grupos com fato no ciclo (antes
    // 1 campeão); a fixture tem 2 grupos válidos.
    const result = await caller().mentor.proactiveCycle({
      now: atNoon(),
      origem: "abertura",
    });
    expect(result.delivered).toBe(2);

    const messages = await cards();
    expect(messages).toHaveLength(2);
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
    expect(message.content.length).toBeGreaterThan(12);

    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    const offered = rows.find((row) => row.id === message.opportunityId)!;
    expect(offered.state).toBe("offered");
    expect(offered.signalId).toBeTruthy();
    expect(offered.reasonCode).toBeTruthy();
    expect(offered.factKeys?.length).toBeGreaterThanOrEqual(1);
    expect(offered.prepared.count).toBeGreaterThan(0);
    expect(offered.text).toBe(message.content);
    expect(offered.messageId).toBe(message.id);
  });

  it("dois ciclos no mesmo dia falam de novo (sem freio de repetição)", async () => {
    // 6.10.25: sem_delta/repetido viraram score, não portão.
    const api = caller();
    const first = await api.mentor.proactiveCycle({ now: atNoon() });
    const second = await api.mentor.proactiveCycle({ now: atNoon() });
    expect(first.delivered).toBe(2);
    // Segundo ciclo continua falando (sem portão de repetição); o grupo
    // já oferecido com o mesmo texto não duplica no mesmo dia.
    expect(second.delivered).toBeGreaterThanOrEqual(1);
    expect((await cards()).length).toBeGreaterThanOrEqual(3);
  });

  it("23h entrega o card: não existe janela de horário", async () => {
    const night = new Date(atNoon());
    night.setHours(23, 0, 0, 0);
    const result = await caller().mentor.proactiveCycle({
      now: night.getTime(),
    });
    expect(result.delivered).toBe(2);
    expect(result.skipped.some((row) => row.reason === "quiet_hours")).toBe(
      false,
    );
    expect(await cards()).toHaveLength(2);
  });

  it("dia da prova não entrega card", async () => {
    await storage.updateUserSettings(userId, {
      exams: [{ id: "pf", name: "PF Agente", date: localDayISO() }],
    } as any);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(0);
    expect(result.skipped.length).toBeGreaterThan(0);
    expect(await cards()).toHaveLength(0);
  });

  it("flag desligada cala sem apagar a decisão", async () => {
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: false,
    } as any);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(0);
    expect(await cards()).toHaveLength(0);
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows).toHaveLength(2);
    expect(rows[0].text).toBeNull();
    expect(rows[0].decision?.action).toBe("send");
  });

  it("card não cancela o recado pendente do dia: os dois convivem", async () => {
    const draft = await storage.appendMentorMessage(userId, {
      role: "assistant",
      content: "Recado planejado do dia.",
      kind: "briefing",
    });
    const [agenda] = await storage.scheduleMentorAgenda(userId, [
      { at: new Date(atNoon() + 60_000).toISOString(), messageId: draft.id },
    ]);

    const order: string[] = [];
    const deliver = storage.deliverMentorOpportunity;
    const cancel = storage.updateMentorAgendaState;
    vi.spyOn(storage, "deliverMentorOpportunity").mockImplementation(
      async (...args) => {
        order.push("message");
        return deliver(...args);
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
    // Sem teto (ordem do dono): o card não cancela a agenda do dia;
    // recado planejado e card convivem.
    expect(order).not.toContain("cancel");
    expect(await cards()).toHaveLength(2);
    const after = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    expect(after.some((item) => item.id === agenda.id)).toBe(true);
    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 200);
    expect(messages.some((message) => message.id === draft.id)).toBe(true);
  });

  it("reagir grava o estado; grupo aceito não repete, outro grupo fala", async () => {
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
    // Aceito é ordem do aluno para aquele grupo: ele não volta.
    expect(again.delivered).toBeLessThanOrEqual(1);
    const afterCards = await cards();
    expect(
      afterCards.filter(
        (card) => card.opportunityId === message.opportunityId,
      ),
    ).toHaveLength(1);
  });

  it("persiste uma única entrega concorrente e acompanha as revisões aceitas", async () => {
    const api = caller();
    const now = Date.now();
    await Promise.all([
      api.mentor.proactiveCycle({ now, origem: "abertura" }),
      api.mentor.proactiveCycle({ now, origem: "estudo" }),
    ]);
    const delivered = await cards();
    expect(
      new Set(delivered.map((message) => message.opportunityId)).size,
    ).toBe(delivered.length);
    const rows = await storage.listMentorOpportunities(userId);
    const row = rows.find(
      (item) => item.state === "offered" && item.prepared.type === "revisao",
    )!;
    expect(row).toBeDefined();
    if (!("revisionIds" in row.prepared))
      throw new Error("Sugestão sem revisões");
    const accepted = await api.mentor.reactOpportunity({
      opportunityId: row.id,
      reaction: "accepted",
    });
    expect(accepted.opportunity?.prepared.route).toContain("revisoes=");
    expect(accepted.opportunity?.progress?.startedAt).toBeUndefined();
    for (const id of row.prepared.revisionIds)
      await storage.markRevisionCompleted(id, userId, true);
    await api.mentor.proactiveCycle({
      now: Date.now() + 1000,
      origem: "estudo",
    });
    const updated = (await storage.listMentorOpportunities(userId)).find(
      (item) => item.id === row.id,
    )!;
    expect(updated.progress?.completedCount).toBe(
      row.prepared.revisionIds.length,
    );
    expect(updated.progress?.completedAt).toBeTruthy();
    expect(
      (await cards()).find((message) => message.opportunityId === row.id)
        .opportunity.progress,
    ).toEqual(updated.progress);
  });

  it("tempo de leitura de 24 h não conta como dispensa no novo episódio", async () => {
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
      "offered",
    );
  });

  it("zero rede e zero IA: fetch armadilhado não é chamado", async () => {
    const trap = vi.fn(() => {
      throw new Error("rede proibida no P0");
    });
    vi.stubGlobal("fetch", trap);
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(2);
    expect(trap).not.toHaveBeenCalled();
  });

  it("tópico e disciplina com número silenciam com motivo próprio", async () => {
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
      result.skipped.some((row) => row.reason === "nome_topico_com_digito"),
    ).toBe(true);
    expect(
      (await cards()).every((message) => !message.content.includes("8.112")),
    ).toBe(true);
  });

  it("25 entregas no dia não acionam disjuntor: a próxima sai igual", async () => {
    for (let index = 0; index < 25; index += 1) {
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `anterior-${index}`,
        delivered: true,
        at: new Date(
          atNoon() - 60 * 60_000 - (25 - index) * 60_000,
        ).toISOString(),
      });
    }
    // Sem disjuntor/teto padrão (ordem do dono): quantidade não cala.
    const result = await caller().mentor.proactiveCycle({ now: atNoon() });
    expect(result.delivered).toBe(2);
    expect(result.skipped.some((row) => row.reason === "disjuntor")).toBe(
      false,
    );
    expect(await cards()).toHaveLength(2);
    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(new Date(atNoon())),
    );
    expect(turns.some((turn) => turn.skipReason === "disjuntor")).toBe(false);
  });
});
