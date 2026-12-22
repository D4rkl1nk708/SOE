/** @vitest-environment node */
/**
 * Turno proativo do Mentor (6.10.0, item 4).
 *
 * Prova: guard antes de entregar, mensagem gravada ANTES do alarme, nada sai
 * sem dado real do aluno, repetição no mesmo contexto entrega de novo (sem
 * cooldown/novidade), e o chat grava a conversa no storage.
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

/** Meio-dia local: o teste não depende da hora em que a suíte roda. */
function atNoon(): number {
  const [year, month, day] = localDayISO().split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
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
    // Último estudo real há 5 dias: sessão datada, não contador guardado.
    // Criar disciplina/tópico/revisão hoje é administração e não pode
    // zerar os dias parado.
    studySessionLog: [
      {
        date: addLocalDays(today, -5),
        hourStart: 9,
        durationMin: 30,
        accuracy: 0.7,
        startedAt: `${addLocalDays(today, -5)}T09:00:00`,
        endedAt: `${addLocalDays(today, -5)}T09:30:00`,
      },
    ],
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
    // 6.10.25: template é o lote viável, não o total/calendário.
    expect(result.text).toContain("Lote de hoje");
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

  it("mesma fotografia do aluno entrega de novo, sem esperar novidade", async () => {
    const first = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
    });
    expect(first.delivered).toBe(true);

    const second = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
    });
    // Sem cooldown/novidade-portão (ordem do dono): o mesmo fato volta.
    expect(second.delivered).toBe(true);
    expect(second.skipReason ?? null).toBeNull();

    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    expect(messages).toHaveLength(2);
    const agenda = await storage.listMentorAgenda(userId);
    expect(agenda).toHaveLength(2);

    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(),
    );
    expect(turns.filter((turn) => turn.delivered)).toHaveLength(2);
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
    // Forma única de retorno: entregue devolve skipReason null (não some).
    expect(result.skipReason).toBeNull();
  });
});

describe("mentor.chat persiste a conversa", () => {
  it("beatPlan planeja a semana inteira sem gastar token", async () => {
    // Nada entregue, nada agendado: o plano cobre os próximos 7 dias.
    const empty = await caller().mentor.beatPlan();
    expect(empty.today).toBe(localDayISO());
    // Sem teto padrão (ordem do dono): null = sem limite.
    expect(empty.dailyCap).toBeNull();
    expect(empty.remaining).toBeNull();
    expect(empty.slots.length).toBeGreaterThanOrEqual(1);
    expect(Array.from(new Set(empty.slots.map((s) => s.dayOffset)))).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
    expect(Date.parse(empty.at!)).toBeGreaterThan(Date.now());

    // Um turno proativo mexe nos contadores e o plano acompanha.
    await caller().mentor.proactiveTurn({ apiKey: undefined });
    const after = await caller().mentor.beatPlan();
    expect(after.deliveredToday).toBeGreaterThan(0);
    expect(after.dailyCap).toBeNull();
    expect(after.remaining).toBeNull();
  });

  it("beatPlan usa a escolha explícita do perfil, sem limitar às janelas", async () => {
    await storage.updateUserSettings(userId, { mentorDailyCap: 2 } as any);
    const plan = await caller().mentor.beatPlan();
    expect(plan.dailyCap).toBe(2);
    expect(plan.remaining).toBeLessThanOrEqual(2);

    // Janela não limita quantidade (ordem do dono): pedir 12 vale 12.
    await storage.updateUserSettings(userId, { mentorDailyCap: 12 } as any);
    const capped = await caller().mentor.beatPlan();
    expect(capped.dailyCap).toBe(12);
  });

  it("recado de dia futuro não conta como entregue hoje e não duplica no mesmo horário", async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setHours(10, 0, 0, 0);

    const first = await caller().mentor.proactiveTurn({
      intent: "revisao_vencida",
      planDay: 1,
      at: tomorrow.getTime(),
    });
    expect(first.delivered).toBe(true);
    expect(first.planDay).toBe(1);

    // O turno tem o carimbo do dia futuro: hoje continua sem entrega.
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
    const clock = vi.spyOn(Date, "now").mockReturnValue(atNoon());
    try {
      const plan = await caller().mentor.beatPlan();
      expect(plan.slots.length).toBeGreaterThan(1);

      for (let index = 1; index < plan.slots.length; index += 1) {
        if (plan.slots[index].dayOffset !== plan.slots[index - 1].dayOffset) {
          expect(plan.slots[index].intent).not.toBe(
            plan.slots[index - 1].intent,
          );
        }
      }
    } finally {
      clock.mockRestore();
    }
  });

  it("substitui só o futuro não entregue, mantendo hoje e o histórico", async () => {
    // Um recado de hoje (fica) e um de daqui a dois dias (sai).
    const now = atNoon();
    const todayBeat = await caller().mentor.proactiveTurn({ at: now });
    expect(todayBeat.delivered).toBe(true);
    const futureAt = new Date(now + 2 * 24 * 60 * 60 * 1000);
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

  it("replaceAt substitui no mesmo horário e keepNotificationIds preserva confirmado", async () => {
    const futureAt = new Date(atNoon() + 2 * 24 * 60 * 60 * 1000);
    futureAt.setHours(10, 0, 0, 0);
    const first = await caller().mentor.proactiveTurn({
      intent: "revisao_vencida",
      planDay: 2,
      at: futureAt.getTime(),
    });
    expect(first.delivered).toBe(true);

    const plan = await caller().mentor.beatPlan();
    expect(plan.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first.notificationId, kind: "recado" }),
      ]),
    );

    const kept = await caller().mentor.clearFutureAgenda({
      keepNotificationIds: [first.notificationId!],
    });
    expect(kept.cancelled).toBe(0);

    const replaced = await caller().mentor.proactiveTurn({
      intent: "dias_parado",
      planDay: 2,
      at: futureAt.getTime(),
      replaceAt: true,
    });
    expect(replaced.delivered).toBe(true);
    expect(replaced.notificationId).not.toBe(first.notificationId);

    const pending = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    expect(
      pending.filter((item) => item.at === futureAt.toISOString()),
    ).toHaveLength(1);
    const thread = await storage.getOrCreateMentorThread(userId);
    const ids = (await storage.listMentorMessages(userId, thread.id, 50)).map(
      (message) => message.id,
    );
    expect(ids).not.toContain(first.messageId);
    expect(ids).toContain(replaced.messageId);
  });

  it("sem disjuntor: 30 entregas no dia e o próximo recado sai igual", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Antes 24 entregas batiam o disjuntor; a constante legada é
      // infinita e quantidade não cala (ordem do dono).
      expect(MENTOR_DAILY_CAP_HARD).toBe(Number.POSITIVE_INFINITY);
      for (let index = 0; index < 30; index += 1) {
        await storage.recordMentorTurn(userId, {
          kind: "proactive",
          contextHash: `hash-${index}`,
          delivered: true,
        });
      }

      const beat = await caller().mentor.proactiveTurn({
        intent: "revisao_vencida",
        planDay: 1,
        at: atNoon() + 24 * 60 * 60 * 1000,
      });
      expect(beat.delivered).toBe(true);

      const todayBeat = await caller().mentor.proactiveTurn({ at: atNoon() });
      expect(todayBeat.delivered).toBe(true);
      expect(todayBeat.skipReason ?? null).toBeNull();

      const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(logged).not.toContain("disjuntor");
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

describe("mentor.proactiveTurn: recado conversacional", () => {
  it("o prompt do recado recebe o bloco de histórico do turno", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Quer começar por Atos administrativos?",
      kind: "conversa",
    });
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "user",
      content: "prefiro começar pela regra",
    });

    let promptSeen = "";
    vi.mocked(ai.callAiProvider).mockImplementation((async (
      _provider: any,
      _key: any,
      prompt: string,
    ) => {
      promptSeen = prompt;
      return "Faltam 5 dias para a prova. Comece por Atos administrativos.";
    }) as any);

    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "prova_proxima",
    });

    expect(result.delivered).toBe(true);
    expect(promptSeen).toContain("CONVERSA ATÉ AGORA");
    expect(promptSeen).toContain("prefiro começar pela regra");
    expect(promptSeen).toContain("dado citado do aluno");
  });

  it("conversa aprovada é gravada com kind conversa", async () => {
    vi.mocked(ai.callAiProvider).mockResolvedValue(
      "Atos administrativos está te derrubando. O que travou, a regra ou o tempo de prova?",
    );

    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "erro_recorrente",
      formato: "conversa",
    });

    expect(result.delivered).toBe(true);
    expect(result.formato).toBe("conversa");
    expect(result.text).not.toMatch(/\d/);

    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    const delivered = messages.find(
      (message) => message.id === result.messageId,
    );
    expect((delivered as any)?.kind).toBe("conversa");
  });

  it("sem cadência de conversa: formato pedido sai mesmo com conversa hoje", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Quer começar por Atos administrativos?",
      kind: "conversa",
    });
    vi.mocked(ai.callAiProvider).mockResolvedValue(
      "Faltam 5 dias para a prova. Comece por Atos administrativos.",
    );

    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "prova_proxima",
      formato: "conversa",
    });

    expect(result.delivered).toBe(true);
    expect(result.formato).toBe("conversa");
  });

  it("agenda guarda corpo curto e a conversa guarda o texto inteiro", async () => {
    const long =
      "Faltam 5 dias para a prova e o tempo está curto para tanta matéria atrasada na sua fila de revisões. " +
      "O começo precisa ser simples e direto para não travar de novo. ".repeat(
        3,
      ) +
      "Comece por Atos administrativos.";
    vi.mocked(ai.callAiProvider).mockResolvedValue(long);

    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "prova_proxima",
    });

    expect(result.delivered).toBe(true);
    expect(result.notificationBody!.length).toBeLessThanOrEqual(180);

    const thread = await storage.getOrCreateMentorThread(userId);
    const messages = await storage.listMentorMessages(userId, thread.id, 20);
    const delivered = messages.find(
      (message) => message.id === result.messageId,
    );
    expect(delivered?.content).toBe(long.trim());

    const agenda = await storage.listMentorAgenda(userId);
    expect(agenda).toHaveLength(1);
    expect(agenda[0].body).toBe(result.notificationBody);
    expect((agenda[0].body ?? "").length).toBeLessThanOrEqual(180);
  });

  it("resposta do aluno a uma conversa vira fato de 7 dias", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const recado = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Atos administrativos está te derrubando. O que travou?",
      kind: "conversa",
    });
    vi.mocked(ai.callAiProvider).mockResolvedValue("Resposta do mentor.");

    await caller().mentor.chat({
      message: "travei no prazo do recurso",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });

    const facts = await storage.listMentorFacts(userId);
    const replyFact = facts.find(
      (fact) => fact.key === `resposta_recado_${recado.id}`,
    );
    expect(replyFact?.kind).toBe("event");
    expect(replyFact?.source).toBe("chat");
    expect(replyFact?.value).toBe("travei no prazo do recurso");
    expect(replyFact?.expiresAt).toBeTruthy();
  });
});

// Sem cadência de conversa (ordem do dono): formato pedido sai no slot.
// o plano da semana gera 7 dias de uma vez, todos "agora".
describe("mentor.proactiveTurn: conversa sem cadência", () => {
  it("conversa de ontem não bloqueia a conversa de amanhã", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const today = new Date();
    const conversa = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Atos administrativos espera. Quer começar?",
      kind: "conversa",
    });
    const relatorio = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Faltam 5 dias para a prova. Comece por Atos administrativos.",
      kind: "briefing",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: yesterday.toISOString(),
        messageId: conversa.id,
        title: "Mentor SOE",
        body: "Atos administrativos espera. Quer começar?",
      },
    ]);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: today.toISOString(),
        messageId: relatorio.id,
        title: "Mentor SOE",
        body: "Faltam 5 dias para a prova. Comece por Atos administrativos.",
      },
    ]);

    vi.mocked(ai.callAiProvider).mockResolvedValue(
      "Atos administrativos pesa hoje. Quer atacar pelas questões?",
    );
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setHours(10, 0, 0, 0);
    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "erro_recorrente",
      planDay: 1,
      at: tomorrow.getTime(),
      formato: "conversa",
    });

    expect(result.delivered).toBe(true);
    expect(result.formato).toBe("conversa");
  });
});

describe("mentor.proactiveTurn: segunda rodada do QA", () => {
  it("o prompt ensina o formato, com e sem intent (B2)", async () => {
    const prompts: string[] = [];
    vi.mocked(ai.callAiProvider).mockImplementation((async (
      _provider: any,
      _key: any,
      prompt: string,
    ) => {
      prompts.push(prompt);
      return "Faltam 5 dias para a prova. Comece por Atos administrativos.";
    }) as any);

    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setHours(10, 0, 0, 0);
    await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "prova_proxima",
      planDay: 1,
      at: tomorrow.getTime(),
      formato: "conversa",
    });
    await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      formato: "relatorio",
    });

    expect(prompts[0]).toContain("Formato deste recado: CONVERSA");
    expect(prompts[0]).toContain("no máximo 1 número");
    expect(prompts[1]).toContain("Formato deste recado: RELATÓRIO");
    expect(prompts[1]).toContain("sem pergunta");
  });

  it("sonda B1 no turno: 2 números em conversa não repete o total", async () => {
    vi.mocked(ai.callAiProvider).mockResolvedValue(
      "Você tem 32% em Raciocínio Lógico e 12 questões. Quer começar?",
    );
    const result = await caller().mentor.proactiveTurn({
      apiKey: "chave-teste",
      intent: "revisao_vencida",
      formato: "conversa",
    });
    expect(result.delivered).toBe(true);
    expect(result.text).not.toContain("8970");
  });

  it("recado agendado para o futuro não aparece na conversa hoje (B8)", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const todayMessage = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Faltam 5 dias para a prova. Comece por Atos administrativos.",
      kind: "briefing",
    });
    const futureMessage = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Atos administrativos espera. Quer começar?",
      kind: "conversa",
    });
    const futureAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: futureAt.toISOString(),
        messageId: futureMessage.id,
        title: "Mentor SOE",
        body: "Atos administrativos espera. Quer começar?",
      },
    ]);

    const open = await caller().mentor.threadOpen({});
    const openIds = open.messages.map((message) => message.id);
    expect(openIds).toContain(todayMessage.id);
    expect(openIds).not.toContain(futureMessage.id);

    const list = await caller().mentor.threadMessages({});
    expect(list.map((message) => message.id)).not.toContain(futureMessage.id);
  });

  it("resposta a relatório também vira fato (B10)", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const recado = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Faltam 5 dias para a prova. Comece por Atos administrativos.",
      kind: "briefing",
    });
    vi.mocked(ai.callAiProvider).mockResolvedValue("Resposta do mentor.");

    await caller().mentor.chat({
      message: "vou começar pela regra",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });

    const facts = await storage.listMentorFacts(userId);
    expect(
      facts.find((fact) => fact.key === `resposta_recado_${recado.id}`)?.value,
    ).toBe("vou começar pela regra");
  });

  it("semana de 7 dias: conversas e relatórios do plano saem como planejados (B5)", async () => {
    await storage.updateUserSettings(userId, { mentorDailyCap: 1 } as any);
    const relatorios = [
      "Faltam 5 dias para a prova. Comece por Atos administrativos.",
      "Com 5 dias até a prova, Atos administrativos vem primeiro.",
      "A prova é em 5 dias. Comece por Atos administrativos.",
      "Restam 5 dias e Atos administrativos é o começo.",
    ];
    const conversas = [
      "Atos administrativos está te derrubando. O que travou, a regra ou o tempo?",
      "Voltamos a Atos administrativos. Quer atacar pelas questões?",
      "Pensei em Atos administrativos hoje. Quer começar pela regra?",
    ];
    let relatorioIndex = 0;
    let conversaIndex = 0;
    vi.mocked(ai.callAiProvider).mockImplementation((async (
      _provider: any,
      _key: any,
      prompt: string,
    ) => {
      if (prompt.includes("Formato deste recado: CONVERSA")) {
        return conversas[conversaIndex++ % conversas.length];
      }
      return relatorios[relatorioIndex++ % relatorios.length];
    }) as any);

    const plan = await caller().mentor.beatPlan();
    expect(plan.slots).toHaveLength(7);

    const delivered: Array<{
      day: string;
      formato?: string | null;
      esperado: string;
      pergunta: boolean;
    }> = [];
    for (const slot of plan.slots) {
      const result = await caller().mentor.proactiveTurn({
        apiKey: "chave-teste",
        dailyCap: 1,
        intent: slot.intent,
        planDay: slot.dayOffset,
        at: Date.parse(slot.at),
        formato: slot.formato,
      });
      expect({ day: slot.day, delivered: result.delivered }).toEqual({
        day: slot.day,
        delivered: true,
      });
      delivered.push({
        day: slot.day,
        formato: result.formato,
        esperado: slot.intent === "checkin_semanal" ? "conversa" : slot.formato,
        pergunta: Boolean(result.text?.includes("?")),
      });
    }

    // A regra, em qualquer dia da semana em que a suíte rode: cada slot
    // sai no formato reservado pelo plano, exceto check-in, que é conversa
    // por intent. A contagem absoluta varia conforme o check-in cai ou não
    // num dia já reservado para conversa — por isso nada de número fixo.
    for (const row of delivered) expect(row.formato).toBe(row.esperado);
    expect(delivered).toHaveLength(7);
    for (const day of new Set(delivered.map((row) => row.day))) {
      const rows = delivered.filter((row) => row.day === day);
      expect(
        rows.filter((row) => row.formato === "conversa").length,
      ).toBeLessThanOrEqual(1);
      expect(rows.filter((row) => row.pergunta).length).toBeLessThanOrEqual(1);
    }
  });
});
