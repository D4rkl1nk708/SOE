/** @vitest-environment node */
/**
 * Conversa real com o Mentor (exigência do Patrick, 17/12): uma única
 * conversa conduzida pelo caminho real do chat — tRPC caller do appRouter +
 * jsonStorage real em diretório temporário — cobrindo, nesta ordem:
 *
 *   1. follow-up literal: 'Me manda um "Yousef" em 1 minuto' → ack confirma
 *      o conteúdo, agenda pendente com literalText/body "Yousef", despacho
 *      no horário entrega exatamente "Yousef", uma vez só;
 *   2. reação do aluno (👍) à mensagem "Yousef" via mentor.messageReact e
 *      nova fala: o prompt capturado identifica a reação na linha daquela
 *      mensagem ('[reação do aluno: 👍]'); o [REACT] do Mentor vira
 *      reactions.mentor gravada e some do texto visível;
 *   3. recado proativo por sinal real (revisão vencida + 5 dias sem
 *      estudar no storage), sem o aluno pedir: beatPlan mostra o motivo
 *      (intent) e proactiveTurn gera/agenda o recado, que o despacho
 *      entrega no fim da conversa.
 *
 * O que é REAL: tRPC (appRouter.createCaller), storage, agenda, despacho,
 * montagem do prompt, guard/template proativo.
 * O que é MOCK/INJETADO: a IA (callAiProvider mockado — o follow-up literal
 * é determinístico e não pode chamá-la; o recado roda sem chave, pelo
 * template determinístico) e o relógio do despacho (now injetado no
 * followUpDispatch, para não esperar 1 minuto de verdade).
 *
 * Imprime a transcrição completa com horários (America/Sao_Paulo).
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
  // Fuso do aparelho do Patrick: o prompt (mentorTimeZone) usa o fuso do
  // ambiente; sem isto a linha do histórico sairia em UTC na CI.
  process.env.TZ = TZ;
  captured.length = 0;
  aiState.reply = "Resposta do mentor.";
  transcript.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-conversa-"));
  storage.setDataDir(dir);
  storage.resetCache();

  await storage.upsertUser({ openId: "aluno-conversa", name: "Patrick" });
  userId = (await storage.getUserByOpenId("aluno-conversa"))!.id;
  const today = localDayISO();
  // Sinal real para a frente 3: 5 dias sem estudar + 1 revisão vencida.
  await storage.updateUserSettings(userId, {
    theme: "dark",
    // Último estudo real há 5 dias (streak derivada, sem contador falso).
    studySessionLog: [
      {
        startedAt: `${addLocalDays(today, -5)}T09:00:00`,
        endedAt: `${addLocalDays(today, -5)}T09:30:00`,
      },
    ],
    studyStreak: {
      current: 0,
      best: 9,
      lastStudyDate: addLocalDays(today, -5),
    },
    dailyGoalMinutes: 60,
    exams: [],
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
      scheduledDate: addLocalDays(today, -1),
      type: "revision",
    } as any,
  ]);
  // Criar tópico/revisão grava evento de hoje; o cenário é 5 dias parado.
  const exported = JSON.parse(await storage.exportDatabase());
  for (const user of exported.users ?? []) {
    for (const event of user.settings?.studyEvents ?? []) {
      event.occurredAt = `${addLocalDays(today, -5)}T10:00:00`;
    }
  }
  await storage.importDatabase(JSON.stringify(exported));
  storage.resetCache();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("conversa real com o Mentor (tRPC + storage real)", () => {
  it("Yousef literal → reação identificada no prompt → recado proativo por sinal", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    say("=== TRANSCRIÇÃO — conversa real com o Mentor SOE ===");
    say(
      `(horários ${TZ}; IA mockada; relógio do despacho injetado via now)`,
    );

    // ── 1. Follow-up literal ──────────────────────────────────────────────
    const pedido = 'Me manda um "Yousef" em 1 minuto';
    const ack = await caller.mentor.chat({
      message: pedido,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    const threadId = ack.threadId;
    let messages = await storage.listMentorMessages(userId, threadId, 50);
    const userMsg1 = messages.find((m) => m.id === ack.userMessageId)!;
    const ackMsg = messages.find((m) => m.id === ack.messageId)!;
    say(`[${fmt(userMsg1.createdAt)}] Aluno: ${pedido}`);
    say(`[${fmt(ackMsg.createdAt)}] Mentor: ${ack.reply}`);

    // Ack confirma o conteúdo exatamente; follow-up literal não chama IA.
    expect(ack.reply).toBe(
      "Combinado: daqui a 1 minuto eu te mando exatamente: Yousef.",
    );
    expect(captured.length).toBe(0);

    const pending = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    const item = pending.find((row) => row.kind === "follow_up")!;
    expect(item).toBeTruthy();
    expect(item.literalText).toBe("Yousef");
    expect(item.body).toBe("Yousef");
    say(
      `  [agenda pendente #${item.id}] kind=follow_up at=${fmt(item.at)} ` +
        `literalText=${JSON.stringify(item.literalText)} body=${JSON.stringify(item.body)}`,
    );

    // Disparo no horário (relógio injetado: now = at + 1s).
    const dispatchNow = Date.parse(item.at) + 1_000;
    const first = await caller.mentor.followUpDispatch({ now: dispatchNow });
    expect(first.delivered).toBe(1);
    // Segundo despacho não duplica.
    const second = await caller.mentor.followUpDispatch({ now: dispatchNow });
    expect(second.delivered).toBe(0);

    messages = await storage.listMentorMessages(userId, threadId, 50);
    const yousefs = messages.filter(
      (m) => m.kind === "follow_up" && m.content === "Yousef",
    );
    expect(yousefs).toHaveLength(1);
    const yousefMsg = yousefs[0];
    expect(yousefMsg.content).toBe("Yousef");
    say(
      `[${fmt(yousefMsg.createdAt)}] Mentor (follow-up despachado): ${yousefMsg.content}`,
    );
    say(
      `  [despacho] 1º delivered=${first.delivered}, 2º delivered=${second.delivered} (sem duplicar)`,
    );

    // ── 2. Reação do aluno + nova fala; prompt identifica a reação ───────
    const reacted = await caller.mentor.messageReact({
      messageId: yousefMsg.id,
      emoji: "👍",
    });
    expect(reacted.message.reactions?.user?.emoji).toBe("👍");
    say(`  [aluno reagiu 👍 à mensagem "${yousefMsg.content}" #${yousefMsg.id}]`);

    aiState.reply = "Boa, chegou na hora combinada. [REACT]🔥[/REACT]";
    const fala2 = "Chegou certinho, valeu!";
    const reply2 = await caller.mentor.chat({
      message: fala2,
      threadId,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    messages = await storage.listMentorMessages(userId, threadId, 50);
    const userMsg2 = messages.find((m) => m.id === reply2.userMessageId)!;
    const mentorMsg2 = messages.find((m) => m.id === reply2.messageId)!;
    say(`[${fmt(userMsg2.createdAt)}] Aluno: ${fala2}`);
    say(`[${fmt(mentorMsg2.createdAt)}] Mentor: ${reply2.reply}`);

    // Prompt real capturado: a reação está NA LINHA da mensagem "Yousef".
    // (O chat pode fazer chamada auxiliar de IA além da resposta; o prompt
    // da conversa é o que carrega o histórico com a reação.)
    const prompt = captured.find((p) => p.includes("[reação do aluno:"))!;
    expect(prompt).toBeTruthy();
    say(
      `  [chamadas de IA até aqui: ${captured.length} — só na fala comum; follow-up literal chamou 0]`,
    );
    const yousefLine = prompt
      .split("\n")
      .find(
        (line) =>
          line.includes("Mentor: Yousef") &&
          line.includes("[reação do aluno:"),
      );
    say(`  [prompt — linha da mensagem reagida] ${yousefLine?.trim()}`);
    expect(yousefLine).toContain("Mentor: Yousef [reação do aluno: 👍]");

    // [REACT] do Mentor: gravado em reactions.mentor, fora do texto visível.
    expect(reply2.reply).toBe("Boa, chegou na hora combinada.");
    expect(reply2.reply).not.toContain("[REACT]");
    expect(mentorMsg2.content).not.toContain("REACT");
    expect(reply2.mentorReaction).toBe("🔥");
    expect(userMsg2.reactions?.mentor?.emoji).toBe("🔥");
    say(
      `  [reactions.mentor gravada na fala do aluno #${userMsg2.id}: 🔥; bloco [REACT] fora do texto visível]`,
    );

    // ── 3. Recado proativo por sinal, sem o aluno pedir ──────────────────
    // beatPlan (real, sem IA): motivo = intents com dado no storage.
    const plan = await caller.mentor.beatPlan();
    say(
      `  [beatPlan] intents com dado: ${JSON.stringify(plan.intents)}; ` +
        `dailyCap=${plan.dailyCap} remaining=${plan.remaining}; ` +
        `próximo slot: ${plan.slots[0] ? `${fmt(plan.slots[0].at)} intent=${plan.slots[0].intent}` : "nenhum"}`,
    );
    expect(plan.intents.length).toBeGreaterThan(0);

    // proactiveTurn sem chave: template determinístico sobre o sinal real
    // (5 dias sem estudar / revisão vencida), guard real antes de agendar.
    const aiCallsBefore = captured.length;
    const turn = await caller.mentor.proactiveTurn({});
    expect(turn.delivered).toBe(true);
    expect(turn.text).toBeTruthy();
    expect(turn.usedTemplate).toBe(true);
    // Nenhuma chamada de IA nova: o recado não gastou token.
    expect(captured.length).toBe(aiCallsBefore);
    const agendaAfter = await storage.listMentorAgenda(userId, {
      state: "pending",
    });
    const recadoItem = agendaAfter.find(
      (row) => row.messageId === turn.messageId,
    )!;
    expect(recadoItem).toBeTruthy();
    say(
      `  [proactiveTurn sem pedido do aluno] recado gerado/agendado para ${fmt(turn.at!)} ` +
        `(template determinístico, sem chave de IA; motivo: sinal real no storage)`,
    );

    // Despacho no horário (relógio injetado) entrega no fim da conversa.
    const recadoDispatch = await caller.mentor.followUpDispatch({
      now: Date.parse(turn.at!) + 1_000,
    });
    expect(recadoDispatch.delivered).toBe(1);
    messages = await storage.listMentorMessages(userId, threadId, 50);
    const recados = messages.filter((m) => m.content === turn.text);
    expect(recados).toHaveLength(1);
    say(
      `[${fmt(recados[0].createdAt)}] Mentor (recado proativo): ${recados[0].content}`,
    );

    say("=== FIM DA TRANSCRIÇÃO ===");
    // eslint-disable-next-line no-console
    console.log("\n" + transcript.join("\n") + "\n");
  });
});
