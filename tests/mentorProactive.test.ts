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
  it("beatPlan conta o dia e não gasta token", async () => {
    // Nada entregue, nada agendado: o teto inteiro está livre e o horário
    // devolvido é no futuro (é o que o app usa para ligar o alarme).
    const empty = await caller().mentor.beatPlan();
    expect(empty).toMatchObject({
      today: localDayISO(),
      dailyCap: 4,
      deliveredToday: 0,
      pendingToday: 0,
      remaining: 4,
    });
    expect(Date.parse(empty.at!)).toBeGreaterThan(Date.now());

    // Um turno proativo mexe nos contadores e o plano acompanha.
    await caller().mentor.proactiveTurn({ apiKey: undefined });
    const after = await caller().mentor.beatPlan();
    expect(after.deliveredToday + after.pendingToday).toBeGreaterThan(0);
    expect(after.remaining).toBe(
      after.dailyCap - after.deliveredToday - after.pendingToday,
    );
  });

  it("beatPlan respeita o teto do perfil, com ajuste para 1..8", async () => {
    await storage.updateUserSettings(userId, { mentorDailyCap: 2 } as any);
    const plan = await caller().mentor.beatPlan();
    expect(plan.dailyCap).toBe(2);
    expect(plan.remaining).toBeLessThanOrEqual(2);

    // Valor fora da faixa cai no ajuste, sem virar silêncio por acidente.
    await storage.updateUserSettings(userId, { mentorDailyCap: 99 } as any);
    const capped = await caller().mentor.beatPlan();
    expect(capped.dailyCap).toBe(8);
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
