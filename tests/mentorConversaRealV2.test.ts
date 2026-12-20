/** @vitest-environment node */
/**
 * Conversa real v2 (exigência do Patrick): Mentor proativo de verdade pelo
 * caminho real (tRPC + jsonStorage real), nesta ordem:
 *   1. sinal semeado (revisão vencida + sequência + erros) → beatPlan mostra
 *      os motivos novos e o Mentor chama por iniciativa, com ação de um toque;
 *   2. repetir o mesmo fato → entrega de novo (sem cooldown/novidade);
 *   3. padrão de erro novo em outro tópico → recado novo, fato novo, ação
 *      para treinar o tópico;
 *   4. aluno estuda antes do disparo → recado vencido é calado
 *      (motivo_morto), nada entra na conversa;
 *   5. 👎 + ignores → tom aprendido visível, sem reduzir quantidade;
 *   6. recado às 3h agenda/entrega; pausa explícita do aluno cala.
 * REAL: tRPC, storage, agenda, despacho, guard/template. MOCK: IA (recado
 * sem chave, template determinístico) e relógio do despacho (now injetado).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { addLocalDays, localDayISO } from "@shared/localDay";

vi.mock("../server/aiProviders", () => ({
  callAiProvider: vi.fn(async () => "Resposta do mentor."),
}));

import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

let dir = "";
let userId = 0;
let craseTopicId = 0;
let atosTopicId = 0;
let disciplineId = 0;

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

async function seedError(topicId: number, n: number) {
  for (let i = 0; i < n; i += 1) {
    await storage.saveQuestionError({
      userId,
      topicId,
      disciplineId,
      statement: `Questão ${i} do tópico ${topicId}`,
      alternatives: [
        { letter: "A", text: "a" },
        { letter: "B", text: "b" },
      ],
      userAnswer: "A",
      correctAnswer: "B",
    } as any);
  }
}

beforeEach(async () => {
  process.env.TZ = TZ;
  transcript.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-conversa-v2-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-v2", name: "Patrick" });
  userId = (await storage.getUserByOpenId("aluno-v2"))!.id;
  const today = localDayISO();
  await storage.updateUserSettings(userId, {
    theme: "dark",
    mentorDailyCap: 12,
    // Streak derivada de atividade real: 12 sessões até ontem, nada hoje.
    studySessionLog: Array.from({ length: 12 }, (_, index) => ({
      startedAt: `${addLocalDays(today, index - 12)}T09:00:00`,
      endedAt: `${addLocalDays(today, index - 12)}T09:30:00`,
    })),
    studyStreak: {
      current: 12,
      best: 20,
      lastStudyDate: addLocalDays(today, -1),
    },
    dailyGoalMinutes: 60,
    exams: [],
  } as any);
  disciplineId = (
    await storage.createDiscipline({
      userId,
      name: "Português",
      color: "#111111",
      weight: 1,
    })
  ).id;
  craseTopicId = (
    await storage.createTopic({
      userId,
      disciplineId,
      name: "Crase",
      studyDate: addLocalDays(today, -20),
      notes: null,
    })
  ).id;
  atosTopicId = (
    await storage.createTopic({
      userId,
      disciplineId,
      name: "Atos administrativos",
      studyDate: addLocalDays(today, -15),
      notes: null,
    })
  ).id;
  await storage.createRevisions([
    {
      userId,
      topicId: craseTopicId,
      revisionNumber: 2,
      scheduledDate: addLocalDays(today, -2),
      type: "revision",
    } as any,
  ]);
  await seedError(craseTopicId, 3);
  // Erros são de ontem (hoje ainda sem estudo, sequência em risco): data o
  // registro e o evento de estudo via export/import do próprio storage.
  const exported = JSON.parse(await storage.exportDatabase());
  const yesterday = `${addLocalDays(today, -1)}T10:00:00`;
  for (const error of exported.questionErrors ?? []) {
    error.createdAt = yesterday;
    error.retestDueAt = today;
  }
  for (const user of exported.users ?? []) {
    for (const event of user.settings?.studyEvents ?? []) {
      event.occurredAt = yesterday;
    }
  }
  await storage.importDatabase(JSON.stringify(exported));
  storage.resetCache();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("conversa real v2 — Mentor proativo", () => {
  it("chama por iniciativa, repete fato sem cooldown, troca com fato novo, cala motivo morto, aprende tom e respeita pausa", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    say("=== TRANSCRIÇÃO v2 — conversa real com o Mentor SOE ===");
    say(`(horários ${TZ}; IA mockada/sem chave; relógio do despacho injetado)`);

    // 1. Sinais ricos no plano + chamada por iniciativa com ação.
    const plan = await caller.mentor.beatPlan();
    say(
      `  [beatPlan] intents=${JSON.stringify(plan.intents)} cap=${plan.dailyCap}`,
    );
    expect(plan.intents).toContain("revisao_vencida");
    expect(plan.intents).toContain("sequencia_risco");
    expect(plan.intents).toContain("erro_recorrente");

    const turn1 = await caller.mentor.proactiveTurn({
      intent: "revisao_vencida",
    });
    expect(turn1.delivered).toBe(true);
    expect(turn1.actionRoute).toBe(`/revisions?topicId=${craseTopicId}`);
    const dispatch1 = await caller.mentor.followUpDispatch({
      now: Date.parse(turn1.at!) + 1000,
    });
    expect(dispatch1.delivered).toBe(1);
    let messages = await storage.listMentorMessagesForUser(userId, 50);
    const recado1 = messages.find(
      (m) => m.id !== turn1.messageId && m.proactive,
    )!;
    expect(recado1.proactive?.intent).toBe("revisao_vencida");
    expect(recado1.proactive?.actionLabel).toBeTruthy();
    say(
      `[${fmt(recado1.createdAt)}] Mentor (proativo, sem pedido): ${recado1.content}`,
    );
    say(
      `  [ação de um toque] ${recado1.proactive!.actionLabel} → ${recado1.proactive!.actionRoute}`,
    );

    // 2. Mesmo fato de novo, minutos depois → entrega de novo. Sem
    // cooldown de 72h nem novidade-portão (ordem do dono).
    const repeat = await caller.mentor.proactiveTurn({
      intent: "revisao_vencida",
      at: Date.parse(turn1.at!) + 60_000,
    });
    expect(repeat.delivered).toBe(true);
    expect(repeat.skipReason ?? null).toBeNull();
    say(`  [repetir mesmo fato] delivered=true (sem esperar 72h)`);

    // 3. Padrão de erro novo em outro tópico → fato novo, ação nova.
    // Sem gap mínimo: pode encostar no recado anterior (1 min depois).
    await seedError(atosTopicId, 4);
    const turn2 = await caller.mentor.proactiveTurn({
      intent: "erro_recorrente",
      at: Date.parse(turn1.at!) + 2 * 60_000,
    });
    expect(turn2.delivered).toBe(true);
    expect(turn2.actionRoute).toContain(
      `/question-session?topicId=${atosTopicId}`,
    );
    const dispatch2 = await caller.mentor.followUpDispatch({
      now: Date.parse(turn2.at!) + 1000,
    });
    // Despacha a repetição do passo 2 + o fato novo: vários no mesmo
    // dia, sem teto/gap barrar.
    expect(dispatch2.delivered).toBe(2);
    messages = await storage.listMentorMessagesForUser(userId, 50);
    const recado2 = messages.filter((m) => m.proactive).at(-1)!;
    expect(recado2.proactive?.intent).toBe("erro_recorrente");
    say(`[${fmt(recado2.createdAt)}] Mentor (fato novo): ${recado2.content}`);
    say(
      `  [ação] ${recado2.proactive!.actionLabel} → ${recado2.proactive!.actionRoute}`,
    );

    // 4. Recado agendado, aluno estuda antes → motivo morto, silêncio.
    // 6.10.25: slot nomeado sem fato vivo não vira template genérico;
    // revisao_vencida tem fato vivo e morre quando o aluno conclui a fila.
    const turn3 = await caller.mentor.proactiveTurn({
      intent: "revisao_vencida",
      at: Date.parse(turn2.at!) + 60_000,
    });
    expect(turn3.delivered).toBe(true);
    const before = (await storage.listMentorMessagesForUser(userId, 50)).length;
    const today = localDayISO();
    await storage.updateUserSettings(userId, {
      studySessionLog: [
        ...Array.from({ length: 12 }, (_, index) => ({
          startedAt: `${addLocalDays(today, index - 12)}T09:00:00`,
          endedAt: `${addLocalDays(today, index - 12)}T09:30:00`,
        })),
        { startedAt: `${today}T09:00:00`, endedAt: `${today}T09:30:00` },
      ],
      studyStreak: {
        current: 13,
        best: 20,
        lastStudyDate: today,
      },
    } as any);
    for (const revision of await storage.getRevisionsByUser(userId)) {
      if (!revision.completed)
        await storage.markRevisionCompleted(revision.id, userId, true);
    }
    say("  [aluno concluiu a fila antes do disparo do recado de revisão]");
    const dispatch3 = await caller.mentor.followUpDispatch({
      now: Date.parse(turn3.at!) + 1000,
    });
    expect(dispatch3.delivered).toBe(0);
    expect(dispatch3.skipped.map((s: any) => s.reason)).toContain(
      "motivo_morto",
    );
    const after = (await storage.listMentorMessagesForUser(userId, 50)).length;
    expect(after).toBeLessThanOrEqual(before);
    say(
      `  [despacho] delivered=0 skip=motivo_morto — nenhum aviso vencido na conversa`,
    );

    // 5. Feedback: 👎 no recado + ignores → aprendizado visível.
    await caller.mentor.messageReact({ messageId: recado2.id, emoji: "👎" });
    await caller.mentor.proactiveFeedback({
      type: "thumbs_down",
      messageId: recado1.id,
      intent: "revisao_vencida",
    });
    for (const id of [9001, 9002, 9003]) {
      await caller.mentor.proactiveFeedback({ type: "ignored", messageId: id });
    }
    const plan2 = await caller.mentor.beatPlan();
    say(
      `  [aprendizado] capDelta=${plan2.feedback.capDelta} tom=${plan2.feedback.tone} ` +
        `counts=${JSON.stringify(plan2.feedback.counts)}`,
    );
    for (const line of plan2.feedback.explanations) say(`  [aprendeu] ${line}`);
    // Ignore/👎 ensina tom, não quantidade (ordem do dono).
    expect(plan2.feedback.capDelta).toBe(0);
    expect(plan2.feedback.tone).toBe("direto");
    expect(plan2.dailyCap).toBe(12); // teto explícito semeado continua

    // 6. Às 3h entrega igual (sem silêncio noturno); vários recados no
    // mesmo dia já saíram acima sem teto de quantidade barrar.
    const tomorrow3h = new Date();
    tomorrow3h.setDate(tomorrow3h.getDate() + 1);
    tomorrow3h.setHours(3, 0, 0, 0);
    const madrugada = await caller.mentor.proactiveTurn({
      intent: "erro_recorrente",
      planDay: 1,
      at: tomorrow3h.getTime(),
    });
    expect(madrugada.delivered).toBe(true);
    say(`  [3h da manhã] delivered=true at=${madrugada.at}`);

    // Pausa explícita do aluno continua calando, mesmo com fato vivo.
    await storage.updateUserSettings(userId, {
      mentorPausedUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    } as any);
    const pausado = await caller.mentor.proactiveTurn({
      intent: "erro_recorrente",
    });
    expect(pausado.delivered).toBe(false);
    expect(pausado.skipReason).toBe("pausado_ate");
    say(`  [pausa explícita] skip=${pausado.skipReason} (calou)`);
    await storage.updateUserSettings(userId, {
      mentorPausedUntil: null,
    } as any);

    say("=== FIM DA TRANSCRIÇÃO v2 ===");
    // eslint-disable-next-line no-console
    console.log("\n" + transcript.join("\n") + "\n");
  });
});
