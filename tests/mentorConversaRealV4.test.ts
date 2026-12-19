/** @vitest-environment node */
/**
 * Conversa real v4 (aceitação do diagnóstico v2.1): recado rico entregue,
 * repetição calada no dia seguinte, concursos visíveis no contexto/painel,
 * sem apelido inventado.
 *
 * REAL: tRPC, storage, agenda, despacho, contexto, guard/template, plano
 * persistente e snapshot. MOCK: IA (recado sem chave cai no template
 * determinístico; chat com chave mockada) e relógio do despacho injetado.
 *
 * Antes (diagnóstico): intents ricos com 0 entregas e o mesmo fato
 * repetindo dia após dia. Aqui simulado/discursiva/edital têm dado, entram
 * no plano, o recado sai com número real — e o mesmo fato amanhã cala pelo
 * cooldown de 72h.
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
    hour12: false,
  }).format(new Date(iso));
const transcript: string[] = [];
const say = (line: string) => transcript.push(line);
const NO_NICKNAME =
  /\b(arquiteto|campeão|campeao|guerreiro|futuro aprovado|mestre|senhor)\b/i;

beforeEach(async () => {
  process.env.TZ = TZ;
  captured.length = 0;
  aiState.reply = "Resposta do mentor.";
  transcript.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-conversa-v4-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-v4", name: "Patrick" });
  userId = (await storage.getUserByOpenId("aluno-v4"))!.id;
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
    mentorDailyCap: 3,
    dailyGoalMinutes: 60,
    activeExamId: "exam-1",
    exams: [
      {
        id: "exam-1",
        name: "Concurso Analista de TI",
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
          {
            id: "r3",
            discipline: "Direito Constitucional",
            topic: "Direitos fundamentais",
            completed: false,
            incidencia: 0.2,
          },
        ],
      },
      {
        id: "exam-2",
        name: "Concurso Auditor",
        date: addLocalDays(today, 180),
        targetScore: 70,
        editalRows: [],
      },
    ],
    studySessionLog: [
      {
        startedAt: `${today}T08:00:00`,
        endedAt: `${today}T08:40:00`,
      },
    ],
  } as any);
  // Simulado fraco: 52% contra meta de 65%, Português é o bloco fraco.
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
  // Discursiva em queda e sem treino recente.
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

describe("conversa real v4 — recado rico, sem repetição, concursos visíveis", () => {
  it("simulado e discursiva entregam; mesmo fato amanhã cala; sem apelido", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    say("=== TRANSCRIÇÃO v4 — conversa real com o Mentor SOE ===");
    say(`(horários ${TZ}; IA mockada/sem chave no recado; despacho injetado)`);

    // 1. Concursos visíveis: painel/contexto enxerga o ativo e a lista toda.
    const overview = await caller.mentor.contextOverview();
    const exams = await caller.exam.list();
    say(
      `  [painel] concurso ativo=${overview.exam?.name} em ${overview.exam?.daysRemaining} dias; ` +
        `concursos cadastrados=${exams.length}; cobertura do edital=${overview.edital?.coveragePercent}%`,
    );
    expect(overview.exam?.name).toBe("Concurso Analista de TI");
    expect(overview.exam?.daysRemaining).toBe(30);
    expect(exams.map((exam: any) => exam.name)).toEqual(
      expect.arrayContaining(["Concurso Analista de TI", "Concurso Auditor"]),
    );
    expect(overview.edital).toBeTruthy();

    // 2. Plano com intents ricos e snapshot com silêncio noturno padrão.
    const plan = await caller.mentor.beatPlan();
    say(
      `  [beatPlan] intents=${JSON.stringify(plan.intents)} cap=${plan.dailyCap} ` +
        `janela=${plan.window} silêncio=${JSON.stringify(plan.snapshot.quietWindow)} ` +
        `tratamento=${plan.snapshot.address}`,
    );
    expect(plan.intents).toContain("simulado");
    expect(plan.intents).toContain("discursiva");
    expect(plan.intents).toContain("edital_cobertura");
    expect(plan.snapshot.quietWindow).toEqual({ startHour: 22, endHour: 7 });
    expect(plan.snapshot.address).toBeNull();
    for (const slot of plan.slots) {
      const hour = new Date(slot.at).getHours();
      expect(hour >= 22 || hour < 7).toBe(false);
    }

    // 3. Recado rico de simulado, entregue por iniciativa, com número real.
    // Horário de entrega fora do silêncio noturno (próxima 10h local),
    // como o plano agenda — a transcrição não depende da hora do CI.
    const slotBase = new Date();
    slotBase.setHours(10, 0, 0, 0);
    if (slotBase.getTime() <= Date.now())
      slotBase.setDate(slotBase.getDate() + 1);
    const slotPlanDay = localDayISO(slotBase) === localDayISO() ? 0 : 1;
    const turn1 = await caller.mentor.proactiveTurn({
      intent: "simulado",
      planDay: slotPlanDay,
      at: slotBase.getTime(),
    });
    expect(turn1.delivered).toBe(true);
    expect(turn1.actionRoute).toBe("/mock-exams");
    const dispatch1 = await caller.mentor.followUpDispatch({
      now: Date.parse(turn1.at!) + 1000,
    });
    expect(dispatch1.delivered).toBe(1);
    let messages = await storage.listMentorMessagesForUser(userId, 50);
    const recado1 = messages.filter((m) => m.proactive).at(-1)!;
    expect(recado1.proactive?.intent).toBe("simulado");
    expect(recado1.content).toMatch(/52/);
    expect(recado1.content).not.toMatch(NO_NICKNAME);
    say(
      `[${fmt(recado1.createdAt)}] Mentor (proativo, simulado): ${recado1.content}`,
    );

    // 4. Recado rico de discursiva depois do espaçamento mínimo.
    const turn2 = await caller.mentor.proactiveTurn({
      intent: "discursiva",
      planDay: slotPlanDay,
      at: Date.parse(turn1.at!) + 31 * 60_000,
    });
    expect(turn2.delivered).toBe(true);
    const dispatch2 = await caller.mentor.followUpDispatch({
      now: Date.parse(turn2.at!) + 1000,
    });
    expect(dispatch2.delivered).toBe(1);
    messages = await storage.listMentorMessagesForUser(userId, 50);
    const recado2 = messages.filter((m) => m.proactive).at(-1)!;
    expect(recado2.proactive?.intent).toBe("discursiva");
    expect(recado2.content).not.toMatch(NO_NICKNAME);
    say(
      `[${fmt(recado2.createdAt)}] Mentor (proativo, discursiva): ${recado2.content}`,
    );

    // 5. Mesmo fato no dia seguinte: cooldown de 72h cala, sem recado novo.
    const before = (await storage.listMentorMessagesForUser(userId, 50)).length;
    const repeat = await caller.mentor.proactiveTurn({
      intent: "simulado",
      planDay: slotPlanDay + 1,
      at: Date.parse(turn1.at!) + 24 * 60 * 60 * 1000,
    });
    expect(repeat.delivered).toBe(false);
    expect(repeat.skipReason).toBe("sem_novidade_fato");
    const after = (await storage.listMentorMessagesForUser(userId, 50)).length;
    expect(after).toBe(before);
    say(
      `  [dia seguinte, mesmo simulado] skip=${repeat.skipReason} (não repetiu)`,
    );

    // 6. Chat enxerga os concursos e responde sem apelido.
    aiState.reply =
      "Seu concurso ativo é o Analista de TI, em 30 dias. No último simulado você fez 52%, abaixo da meta de 65%, e a discursiva caiu para 6,5.";
    const resposta = await caller.mentor.chat({
      message: "Qual é meu concurso ativo e como estou nele?",
      history: [],
      apiKey: "chave-de-teste",
      provider: "gemini",
      platform: "web",
    } as any);
    say("Aluno: Qual é meu concurso ativo e como estou nele?");
    say(`Mentor: ${resposta.reply}`);
    const prompt = captured.at(-1) ?? "";
    expect(prompt).toMatch(/Concurso Analista de TI|Analista/);
    expect(resposta.reply).not.toMatch(NO_NICKNAME);

    console.log(transcript.join("\n"));
  });
});
