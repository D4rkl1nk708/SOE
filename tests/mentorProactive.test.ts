/** @vitest-environment node */
/**
 * Turno proativo do Mentor (6.10.0, item 4).
 *
 * Prova: guard antes de entregar, mensagem gravada ANTES do alarme, nada sai
 * sem dado real do aluno, repetição no mesmo contexto vira silêncio auditado,
 * e o chat grava a conversa no storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { appRouter } from "../server/routers";
import * as storage from "../server/jsonStorage";
import * as ai from "../server/aiProviders";
import { addLocalDays, localDayISO } from "@shared/localDay";
import { MENTOR_DAILY_CAP_HARD } from "@shared/mentorPolicy";
import { factsToPromptLines } from "@shared/mentorMemory";

vi.mock("../server/aiProviders", () => ({
  callAiProvider: vi.fn(),
  callGeminiWithFallback: vi.fn(),
  normalizeApiKeys: vi.fn(() => []),
  resolveLocalAiConfig: vi.fn(() => null),
  setFallbackApiKeyResolver: vi.fn(),
  testAiKey: vi.fn(),
}));

let dir = "";
let userId = 0;

function caller() {
  return appRouter.createCaller({ user: { id: userId } } as any);
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-proactive-"));
  storage.setDataDir(dir);
  storage.resetCache();

  await storage.upsertUser({ openId: "aluno-proativo", name: "Aluno" });
  const user = (await storage.getUserByOpenId("aluno-proativo"))!;
  userId = user.id;
  const today = localDayISO();
  await storage.updateUserSettings(user.id, {
    studyStreak: {
      current: 0,
      best: 3,
      lastStudyDate: addLocalDays(today, -5),
    },
  } as any);

  const { id: disciplineId } = await storage.createDiscipline({
    userId,
    name: "Direito Administrativo",
    color: "#111111",
    weight: 1,
  });
  const { id: topicId } = await storage.createTopic({
    userId,
    disciplineId,
    name: "Atos administrativos",
    studyDate: addLocalDays(today, -10),
    notes: null,
  });
  await storage.createRevisions([
    {
      userId,
      topicId,
      revisionNumber: 1,
      scheduledDate: today,
    } as any,
  ]);

  vi.mocked(ai.callAiProvider).mockResolvedValue(
    "Você consegue, mantenha o foco!",
  );
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe("mentor.proactiveTurn", () => {
  it("recado genérico da IA cai no template com dado real e grava antes do alarme", async () => {
    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      provider: "gemini",
    });

    expect(result.delivered).toBe(true);
    expect(result.text).toContain("5 dias");
    expect(result.text).not.toMatch(/foco|consegue/i);

    // A mensagem existe no storage e é a mesma que a agenda aponta.
    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    expect(messages).toHaveLength(1);
    expect(messages[0].id).toBe(result.messageId);
    const agenda = await storage.listMentorAgenda(userId);
    expect(agenda).toHaveLength(1);
    expect(agenda[0].messageId).toBe(messages[0].id);
    expect(agenda[0].notificationId).toBe(result.notificationId);
    expect(agenda[0].state).toBe("pending");

    // Auditoria do turno.
    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(),
    );
    expect(turns.some((turn) => turn.delivered)).toBe(true);
  });

  it("mesma fotografia do aluno vira silêncio auditado, sem mensagem nova", async () => {
    const first = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
    });
    expect(first.delivered).toBe(true);

    const second = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
    });
    expect(second.delivered).toBe(false);
    expect(second.skipReason).toBe("sem_novidade");

    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    expect(messages).toHaveLength(1);
    const agenda = await storage.listMentorAgenda(userId);
    expect(agenda).toHaveLength(1);

    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(),
    );
    const silencioso = turns.find((turn) => !turn.delivered);
    expect(silencioso?.skipReason).toBe("sem_novidade");
  });

  it("sem dado nenhum do aluno não sai recado (nem template)", async () => {
    // Zera a fila e o histórico: aluno novo, sem nada para citar.
    const fresh = await storage.upsertUser({
      openId: "aluno-novo",
      name: "Novo",
    } as any);
    const novo = (await storage.getUserByOpenId("aluno-novo"))!;
    const emptyCaller = appRouter.createCaller({
      user: { id: novo.id },
    } as any);

    vi.mocked(ai.callAiProvider).mockResolvedValue(
      "Não desista, você consegue!",
    );
    const result = await emptyCaller.mentor.proactiveTurn({
      apiKey: "chave-teste",
    });
    expect(result.delivered).toBe(false);
    expect(result.skipReason).toBeDefined();
    const thread = await storage.getOrCreateMentorThread(novo.id);
    expect(
      await storage.listMentorMessages(novo.id, thread.id, 10),
    ).toHaveLength(0);
    void fresh;
  });

  it("nenhuma hora bloqueia: turno às 3h entrega igual às 15h", async () => {
    const madrugada = new Date();
    madrugada.setHours(3, 0, 0, 0);
    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      at: madrugada.getTime(),
    });
    expect(result.delivered).toBe(true);
    expect(result.skipReason).toBeUndefined();
  });
});

describe("mentor.chat persiste a conversa", () => {
  it("beatPlan planeja a semana inteira sem gastar token", async () => {
    // Nada entregue, nada agendado: o plano cobre os próximos 7 dias.
    const empty = await caller().mentor.beatPlan();
    expect(empty.today).toBe(localDayISO());
    expect(empty.dailyCap).toBeGreaterThanOrEqual(1);
    expect(empty.dailyCap).toBeLessThanOrEqual(8);
    expect(empty.remaining).toBe(empty.dailyCap);
    expect(empty.slots.length).toBeGreaterThanOrEqual(1);
    expect(Array.from(new Set(empty.slots.map((s) => s.dayOffset)))).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
    expect(Date.parse(empty.at!)).toBeGreaterThan(Date.now());

    // Um turno proativo mexe nos contadores e o plano acompanha.
    await caller().mentor.proactiveTurn({ apiKey: undefined });
    const after = await caller().mentor.beatPlan();
    expect(after.deliveredToday).toBeGreaterThan(0);
    expect(after.remaining).toBe(
      Math.max(0, after.dailyCap - after.deliveredToday - after.pendingToday),
    );
  });

  it("beatPlan usa a escolha do perfil sob o disjuntor de 8", async () => {
    await storage.updateUserSettings(userId, { mentorDailyCap: 2 } as any);
    const plan = await caller().mentor.beatPlan();
    expect(plan.dailyCap).toBe(2);
    expect(plan.remaining).toBeLessThanOrEqual(2);

    // A faixa do perfil vai até 12 e o disjuntor (24) fica acima dela.
    await storage.updateUserSettings(userId, { mentorDailyCap: 12 } as any);
    const capped = await caller().mentor.beatPlan();
    expect(capped.dailyCap).toBe(12);
  });

  it("recado de dia futuro não consome o teto de hoje e não duplica", async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setHours(10, 0, 0, 0);

    const first = await caller().mentor.proactiveTurn({
      intent: "revisao_vencida",
      planDay: 1,
      at: tomorrow.getTime(),
    });
    expect(first.delivered).toBe(true);
    expect(first.planDay).toBe(1);

    // O turno tem o carimbo do dia futuro: hoje continua com o teto intacto.
    const plan = await caller().mentor.beatPlan();
    expect(plan.deliveredToday).toBe(0);

    // Mesmo horário, mesmo dia: plano retomado não gera de novo.
    const again = await caller().mentor.proactiveTurn({
      intent: "revisao_vencida",
      planDay: 1,
      at: tomorrow.getTime(),
    });
    expect(again.delivered).toBe(false);
    expect(again.skipReason).toBe("ja_agendado");
  });

  it("o plano da semana alterna o assunto e nunca repete em dias seguidos", async () => {
    const plan = await caller().mentor.beatPlan();
    expect(plan.slots.length).toBeGreaterThan(1);

    for (let index = 1; index < plan.slots.length; index += 1) {
      if (plan.slots[index].dayOffset !== plan.slots[index - 1].dayOffset) {
        expect(plan.slots[index].intent).not.toBe(plan.slots[index - 1].intent);
      }
    }
  });

  it("substitui só o futuro não entregue, mantendo hoje e o histórico", async () => {
    // Um recado de hoje (fica) e um de daqui a dois dias (sai).
    const todayBeat = await caller().mentor.proactiveTurn({});
    expect(todayBeat.delivered).toBe(true);
    const futureAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    futureAt.setHours(10, 0, 0, 0);
    const futureBeat = await caller().mentor.proactiveTurn({
      intent: "dias_parado",
      planDay: 2,
      at: futureAt.getTime(),
    });
    expect(futureBeat.delivered).toBe(true);

    const result = await caller().mentor.clearFutureAgenda();
    expect(result.cancelled).toBeGreaterThanOrEqual(1);

    const pending = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    const ids = messages.map((message) => message.id);

    // O de hoje continua na agenda e na conversa; o rascunho futuro saiu.
    expect(pending.some((item) => item.messageId === todayBeat.messageId)).toBe(
      true,
    );
    expect(ids).toContain(todayBeat.messageId);
    expect(ids).not.toContain(futureBeat.messageId);
    expect(
      pending.some((item) => item.messageId === futureBeat.messageId),
    ).toBe(false);
  });

  it("disjuntor de 24 em 24 h: cala e registra o motivo no log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let index = 0; index < MENTOR_DAILY_CAP_HARD; index += 1) {
        await storage.recordMentorTurn(userId, {
          kind: "proactive",
          contextHash: `hash-${index}`,
          delivered: true,
        });
      }

      const beat = await caller().mentor.proactiveTurn({
        intent: "revisao_vencida",
        planDay: 1,
        at: Date.now() + 24 * 60 * 60 * 1000,
      });
      // Dia futuro não consome o teto de hoje, então ainda entrega.
      expect(beat.delivered).toBe(true);

      const todayBeat = await caller().mentor.proactiveTurn({});
      expect(todayBeat.delivered).toBe(false);
      expect(todayBeat.skipReason).toBe("teto_atingido");

      const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(logged).toContain("disjuntor de 24 recados no dia local atingido");
      // A frase diz o dia local, que é a conta de verdade.
      expect(logged).toContain("dia local: ");
    } finally {
      warn.mockRestore();
    }
  });

  it("grava a fala do aluno e a resposta na thread do storage", async () => {
    vi.mocked(ai.callAiProvider).mockResolvedValue("Resposta do mentor.");
    const result = await caller().mentor.chat({
      message: "vou prestar PF",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });

    expect(result.reply).toContain("Resposta do mentor");
    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[0].content).toBe("vou prestar PF");
    expect(messages[1].id).toBe(result.messageId);
  });

  it("aprende conversando: fato novo nasce no fim do turno e entra no próximo prompt", async () => {
    vi.mocked(ai.callAiProvider).mockImplementation((async (
      _provider: any,
      _key: any,
      prompt: string,
    ) => {
      if (prompt.includes("Você extrai fatos duráveis")) {
        return JSON.stringify({
          facts: [
            {
              kind: "goal",
              key: "concurso alvo",
              value: "vai prestar PF",
              confidence: 0.9,
            },
            {
              kind: "constraint",
              key: "trabalho",
              value: "trabalha até 18h",
              confidence: 0.8,
            },
          ],
        });
      }
      return "Boa. PF pede constância em penal e constitucional.";
    }) as any);

    const result = await caller().mentor.chat({
      message: "vou prestar PF e trabalho até 18h",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });

    // A resposta continua sendo a do chat, não a da extração.
    expect(result.reply).toContain("PF pede constância");

    const facts = await storage.listMentorFacts(userId);
    const values = facts.map((fact) => fact.value);
    expect(values).toContain("vai prestar PF");
    expect(values).toContain("trabalha até 18h");

    // O que nasceu no turno já entra no prompt do próximo.
    const lines = factsToPromptLines(facts as any, 12).join("\n");
    expect(lines).toContain("vai prestar PF");

    // E aparece no painel que o aluno vê, com origem no chat.
    const memory = await caller().mentor.memoryList();
    expect(memory.cards.map((card: any) => card.value)).toContain(
      "vai prestar PF",
    );
    expect(facts.find((fact) => fact.value === "vai prestar PF")?.source).toBe(
      "chat",
    );
  });

  it("extração quebrada não muda a resposta e não aparece para o aluno", async () => {
    let call = 0;
    vi.mocked(ai.callAiProvider).mockImplementation((async (
      _provider: any,
      _key: any,
      prompt: string,
    ) => {
      if (prompt.includes("Você extrai fatos duráveis")) {
        call += 1;
        return "isto não é json {quebrado";
      }
      return "Resposta normal do mentor.";
    }) as any);

    const result = await caller().mentor.chat({
      message: "me ajuda com atos administrativos",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });

    expect(result.reply).toContain("Resposta normal do mentor");
    expect(call).toBe(1);
    const facts = await storage.listMentorFacts(userId);
    expect(facts.filter((fact) => fact.source === "chat")).toHaveLength(0);
  });
});
