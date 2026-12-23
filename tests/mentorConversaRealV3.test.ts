/** @vitest-environment node */
/**
 * Conversa de aceitação v3: erros observados em capturas de tela + Mentor vendo tudo.
 * REAL: tRPC, storage, agenda, despacho, contexto, guard/template.
 * MOCK/INJETADO: IA (prompt capturado) e relógio do despacho.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { addLocalDays, localDayISO } from "@shared/localDay";

const { captured, aiState, callAiProviderMock } = vi.hoisted(() => {
  const captured: string[] = [];
  const aiState = { reply: "Resposta do mentor." };
  const callAiProviderMock = vi.fn(
    async (_provider: string, _key: string, prompt: string) => {
      captured.push(prompt);
      return aiState.reply;
    },
  );
  return { captured, aiState, callAiProviderMock };
});
vi.mock("../server/aiProviders", () => ({
  callAiProvider: callAiProviderMock,
}));

import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

let dir = "";
let userId = 0;
const TZ = "America/Sao_Paulo";
const fmt = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso));
const transcript: string[] = [];
const say = (line: string) => transcript.push(line);

beforeEach(async () => {
  process.env.TZ = TZ;
  captured.length = 0;
  aiState.reply = "Resposta do mentor.";
  transcript.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-conversa-v3-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-v3", name: "Rafael" });
  userId = (await storage.getUserByOpenId("aluno-v3"))!.id;
  const today = localDayISO();
  const { id: disciplineId } = await storage.createDiscipline({
    userId,
    name: "Português",
    color: "#111111",
    weight: 1,
  });
  const { id: topicId } = await storage.createTopic({
    userId,
    disciplineId,
    name: "Crase",
    studyDate: addLocalDays(today, -20),
    notes: null,
  });
  await storage.updateUserSettings(userId, {
    theme: "dark",
    mentorDailyCap: 12,
    dailyGoalMinutes: 60,
    activeExamId: "exam-1",
    exams: [
      {
        id: "exam-1",
        name: "Concurso Analista",
        date: addLocalDays(today, 30),
        targetScore: 65,
        editalRows: [
          {
            id: "r1",
            discipline: "Português",
            topic: "Crase",
            completed: false,
            incidencia: 0.3,
            acerto: 0.4,
            topicIds: [topicId],
          },
          {
            id: "r2",
            discipline: "Direito Administrativo",
            topic: "Atos administrativos",
            completed: false,
            incidencia: 0.25,
            discursiva: true,
          },
        ],
      },
    ],
    studySessionLog: [
      {
        startedAt: `${addLocalDays(today, -1)}T09:00:00`,
        endedAt: `${addLocalDays(today, -1)}T09:30:00`,
      },
    ],
  } as any);
  await storage.createMockExam({
    userId,
    name: "Simulado de dezembro",
    date: addLocalDays(today, -3),
    correct: 26,
    wrong: 20,
    blank: 4,
    totalQuestions: 50,
    score: 26,
    status: "completed",
    mode: "multiple",
    questions: Array.from({ length: 10 }, (_, index) => ({
      id: `p${index}`,
      disciplineId,
      disciplineName: "Português",
      correctAnswer: "A",
    })),
    answers: Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [
        `p${index}`,
        index < 4 ? "A" : "B",
      ]),
    ),
  } as any);
  await storage.saveEssay({
    userId,
    title: "Transparência pública",
    status: "corrected",
    createdAt: `${addLocalDays(today, -28)}T10:00:00`,
    updatedAt: `${addLocalDays(today, -28)}T10:00:00`,
    correction: {
      score: 8,
      errors: [{ type: "Gramática", description: "x" }],
      gradeBreakdown: { "Norma Culta": 1.2, Argumentação: 1.8 },
    },
  } as any);
  await storage.saveEssay({
    userId,
    title: "Inteligência artificial no serviço público",
    status: "corrected",
    createdAt: `${addLocalDays(today, -21)}T10:00:00`,
    updatedAt: `${addLocalDays(today, -21)}T10:00:00`,
    correction: {
      score: 6.5,
      errors: [{ type: "Gramática", description: "y" }],
      gradeBreakdown: { "Norma Culta": 0.8, Argumentação: 1.6 },
    },
  } as any);
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("conversa de aceitação v3 — capturas de tela + Mentor vendo tudo", () => {
  it("20 segundos, anáfora, contexto completo e recado de simulado", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    say("=== TRANSCRIÇÃO v3 — conversa real com o Mentor SOE ===");
    say(`(horários ${TZ}; IA mockada; relógio do despacho injetado)`);

    const chat = (message: string, threadId?: number) =>
      caller.mentor.chat({
        message,
        threadId,
        history: [],
        apiKey: "test-key",
        provider: "gemini",
        platform: "web",
      } as any);

    // 1. "20 segundos" nunca vira 20h.
    const pedido1 = 'me mande a msg "headset" daqui a 20 segundos';
    const ack1 = await chat(pedido1);
    const threadId = ack1.threadId;
    say(`Aluno: ${pedido1}`);
    say(`Mentor: ${ack1.reply}`);
    expect(ack1.reply).toBe(
      "Combinado: daqui a 20 segundos eu te mando exatamente: headset.",
    );
    let pending = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    let item = pending.find((row) => row.kind === "follow_up")!;
    expect(item.literalText).toBe("headset");
    const deltaMs = Date.parse(item.at) - Date.now();
    expect(deltaMs).toBeGreaterThan(10_000);
    expect(deltaMs).toBeLessThan(30_000);
    let dispatch = await caller.mentor.followUpDispatch({
      now: Date.parse(item.at) + 1000,
    });
    expect(dispatch.delivered).toBe(1);
    let messages = await storage.listMentorMessages(userId, threadId, 50);
    expect(
      messages.filter((m) => m.kind === "follow_up").at(-1)?.content,
    ).toBe("headset");
    say("Mentor (follow-up): headset");

    // 2. Anáfora: repetir a frase anterior, não o literal anafórico.
    const pedido2 = "daqui 2 minutos me mande essa frase novamente";
    const ack2 = await chat(pedido2, threadId);
    say(`Aluno: ${pedido2}`);
    say(`Mentor: ${ack2.reply}`);
    expect(ack2.reply).toBe(
      "Combinado: daqui a 2 minutos eu te mando exatamente: headset.",
    );
    pending = await storage.listMentorAgenda(userId, { state: "pending" });
    item = pending.find((row) => row.kind === "follow_up")!;
    expect(item.literalText).toBe("headset");
    dispatch = await caller.mentor.followUpDispatch({
      now: Date.parse(item.at) + 1000,
    });
    expect(dispatch.delivered).toBe(1);
    messages = await storage.listMentorMessages(userId, threadId, 50);
    expect(
      messages.filter((m) => m.kind === "follow_up").at(-1)?.content,
    ).toBe("headset");
    say("Mentor (follow-up): headset");

    // 3. Mentor vê edital, simulado e discursiva com números e fonte.
    const overview = await caller.mentor.contextOverview();
    say(
      `  [painel] fontes=${JSON.stringify(overview.sources.map((s: any) => [s.source ?? s.label, s.count]))}`,
    );
    expect(overview.sources.length).toBeGreaterThanOrEqual(3);
    aiState.reply =
      "Pelo edital faltam 30 dias e Crase é prioridade. No último simulado você fez 52%, abaixo da meta de 65%. Na discursiva, a última nota foi 6,5, em queda.";
    const pergunta =
      "Como estou no edital, no último simulado e na discursiva?";
    const resposta = await chat(pergunta, threadId);
    say(`Aluno: ${pergunta}`);
    say(`Mentor: ${resposta.reply}`);
    const prompt =
      captured.find((p) => p.includes("[fonte:")) ?? captured.at(-1) ?? "";
    expect(prompt).toContain("[fonte:");
    expect(prompt).toMatch(/Crase/);
    expect(prompt).toMatch(/52|26/);
    expect(prompt).toMatch(/6[.,]5/);
    expect(resposta.reply).not.toMatch(
      /\b(arquiteto|campeão|guerreiro|futuro aprovado)\b/i,
    );

    // 4. Recado proativo novo a partir do simulado abaixo da meta.
    const plan = await caller.mentor.beatPlan();
    say(`  [beatPlan] intents=${JSON.stringify(plan.intents)}`);
    const turn = await caller.mentor.proactiveTurn({ intent: "simulado" });
    expect(turn.delivered).toBe(true);
    dispatch = await caller.mentor.followUpDispatch({
      now: Date.parse(turn.at!) + 1000,
    });
    expect(dispatch.delivered).toBe(1);
    messages = await storage.listMentorMessages(userId, threadId, 50);
    const recado = messages.filter((m) => m.proactive).at(-1)!;
    expect(recado.proactive?.intent).toBe("simulado");
    say(`[${fmt(recado.createdAt)}] Mentor (proativo): ${recado.content}`);
    say(
      `  [ação] ${recado.proactive?.actionLabel} → ${recado.proactive?.actionRoute}`,
    );
    expect(recado.content).not.toMatch(
      /\b(arquiteto|campeão|guerreiro|futuro aprovado)\b/i,
    );

    say("=== FIM DA TRANSCRIÇÃO v3 ===");
    // eslint-disable-next-line no-console
    console.log("\n" + transcript.join("\n") + "\n");
  });
});
