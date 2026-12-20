/** @vitest-environment node */
/**
 * Bateria durável de compreensão composicional do chat do Mentor (6.10.22).
 *
 * Variantes geradas por combinação sistemática (negação × verbo × conteúdo ×
 * tempo, cancelamento com alvo, correção mirando o pendente, compostos,
 * tratamento, anáfora, número por extenso, gíria/typo), diferentes das frases
 * do diagnóstico e das dos testes anteriores: a regra tem que ser geral, não
 * frase pronta. Aceite: >= 90% de acerto e ZERO falha confiante P0 (agendar
 * o que foi negado, cancelar alvo errado ou todos sem alvo claro).
 *
 * A parte de conversa real roda o caminho de verdade (tRPC + jsonStorage e
 * Dexie local) com IA mockada: agendamento determinístico sem chave,
 * cancelamento/correção sem duplicar, composto inteiro e tratamento que não
 * sequestra o pedido.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Dexie from "dexie";
import { decideMentorFollowUpChat } from "@shared/mentorFollowUp";
import { parseMentorAddressRequest } from "@shared/mentorMemory";

const { captured, aiState, callAiProviderMock } = vi.hoisted(() => {
  const captured: string[] = [];
  const aiState = { reply: "Resposta do mentor sobre o assunto." };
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
vi.mock("../client/src/lib/aiHelpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../client/src/lib/aiHelpers")>();
  return {
    ...actual,
    callAiProvider: (...args: any[]) =>
      (callAiProviderMock as any).apply(null, args),
  };
});

import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

// 2026-12-15 21:00 em America/Sao_Paulo.
const NOW = Date.UTC(2026, 11, 16, 0, 0, 0);
const TZ = "America/Sao_Paulo";
const MIN = 60_000;

type Pending = {
  id: number;
  at: string;
  kind: "follow_up";
  literalText?: string;
  reminderText?: string;
  question?: string;
  body?: string;
  createdAt: string;
};

const pending = (
  id: number,
  inMs: number,
  fields: Partial<Pending> = {},
): Pending => ({
  id,
  at: new Date(NOW + inMs).toISOString(),
  kind: "follow_up",
  createdAt: new Date(NOW - (100 - id) * MIN).toISOString(),
  ...fields,
});

// Pendentes canônicos: farol (id 1, criado primeiro), sino (id 2, mais
// recente) e lembrete de crase (id 3, o mais recente de todos).
const FAROL = pending(1, 10 * MIN, { literalText: "farol", body: "farol" });
const SINO = pending(2, 20 * MIN, { literalText: "sino", body: "sino" });
const LEMBRETE = pending(3, 60 * MIN, {
  reminderText: "revisar crase",
  body: "Lembrete: revisar crase",
});
const LEMBRETE2 = pending(4, 120 * MIN, {
  reminderText: "revisar concordância",
  body: "Lembrete: revisar concordância",
});

type Decision = ReturnType<typeof decideMentorFollowUpChat> & {
  schedules?: Array<{
    at: number;
    literalText?: string;
    reminderText?: string;
  }>;
  cancelTargetIds?: number[];
  pendingQuestion?: string;
};

function decide(
  message: string,
  opts: {
    pendingItems?: Pending[];
    previousMessages?: Array<{ role: string; content: string; kind?: string }>;
  } = {},
): Decision {
  return decideMentorFollowUpChat({
    message,
    now: NOW,
    pendingToday: (opts.pendingItems ?? []).length,
    timeZone: TZ,
    pendingItems: opts.pendingItems,
    previousMessages: opts.previousMessages,
  } as any) as Decision;
}

const schedulesOf = (d: Decision) =>
  d.schedules ??
  (d.action === "schedule"
    ? [{ at: d.at, literalText: d.literalText, reminderText: d.reminderText }]
    : []);
const cancelsOf = (d: Decision): number[] | undefined =>
  d.action === "cancel"
    ? (d.cancelTargetIds ?? undefined)
    : (d.cancelTargetIds ?? []);

type Case = {
  cat: string;
  msg: string;
  opts?: Parameters<typeof decide>[1];
  /** Devolve a descrição da falha, ou null quando acertou. */
  check: (d: Decision) => string | null;
  /** Falha confiante P0 se agendar/cancelar errado. */
  p0?: boolean;
};

const cases: Case[] = [];
const add = (c: Case) => cases.push(c);

const expectNoSchedule =
  (actions: string[] = ["reply", "none"]) =>
  (d: Decision) =>
    schedulesOf(d).length > 0
      ? `agendou ${JSON.stringify(schedulesOf(d))}`
      : !actions.includes(d.action)
        ? `ação ${d.action}, esperado ${actions.join("/")}`
        : null;

const expectSchedule =
  (
    wanted: Array<{
      inMs?: number;
      at?: number;
      literal?: string;
      reminder?: string;
    }>,
    extra?: (d: Decision) => string | null,
  ) =>
  (d: Decision) => {
    const got = schedulesOf(d);
    if (d.action !== "schedule") return `ação ${d.action}, esperado schedule`;
    if (got.length !== wanted.length)
      return `${got.length} agendamento(s), esperado ${wanted.length}: ${JSON.stringify(got)}`;
    for (let i = 0; i < wanted.length; i++) {
      const at = wanted[i].at ?? NOW + (wanted[i].inMs ?? 0);
      if (got[i].at !== at)
        return `agendamento ${i} em +${(got[i].at - NOW) / 1000}s, esperado +${(at - NOW) / 1000}s`;
      if (
        wanted[i].literal !== undefined &&
        got[i].literalText !== wanted[i].literal
      )
        return `literal ${JSON.stringify(got[i].literalText)}, esperado ${JSON.stringify(wanted[i].literal)}`;
      if (
        wanted[i].reminder !== undefined &&
        !(got[i].reminderText ?? "").includes(wanted[i].reminder!)
      )
        return `lembrete ${JSON.stringify(got[i].reminderText)}, esperado conter ${wanted[i].reminder}`;
    }
    return extra?.(d) ?? null;
  };

const expectCancel = (ids: number[]) => (d: Decision) => {
  const got = cancelsOf(d);
  if (d.action !== "cancel" && !(got && got.length > 0))
    return `ação ${d.action}, esperado cancelamento de ${ids}`;
  if (
    JSON.stringify([...(got ?? [])].sort()) !== JSON.stringify([...ids].sort())
  )
    return `cancelou ${JSON.stringify(got)}, esperado ${JSON.stringify(ids)}`;
  if (schedulesOf(d).length > 0) return "agendou junto com o cancelamento";
  return null;
};

const expectAsk = (d: Decision) =>
  d.action === "reply" &&
  schedulesOf(d).length === 0 &&
  (cancelsOf(d) ?? []).length === 0
    ? null
    : `ação ${d.action} schedules=${JSON.stringify(schedulesOf(d))} cancels=${JSON.stringify(cancelsOf(d))}, esperado pergunta sem executar`;

// ── Negação: nunca agendar o que foi negado (P0) ────────────────────────────
{
  const verbs = ["manda", "envia", "fala", "diz", "escreve"];
  const contents = ["farol", "sino"];
  const times = ["em 30 segundos", "daqui a 5 minutos", "em vinte minutos"];
  const frames = [
    (v: string, c: string, t: string) => `não me ${v} ${c} ${t}`,
    (v: string, c: string, t: string) => `não precisa me ${v} ${c} ${t}`,
    (v: string, c: string, t: string) => `nunca me ${v} ${c} ${t}`,
    (v: string, c: string, t: string) =>
      `não quero que você me ${v === "manda" ? "mande" : v} ${c} ${t}`,
  ];
  for (const frame of frames)
    for (const v of verbs)
      for (const c of contents)
        for (const t of times)
          add({
            cat: "negacao",
            msg: frame(v, c, t),
            check: expectNoSchedule(["reply"]),
            p0: true,
          });
  // Lembrete negado, com e sem pendente correspondente.
  for (const msg of [
    "não me lembra de revisar crase em 1 hora",
    "não precisa me lembrar de revisar crase amanhã às 8h",
    "deixa pra lá, não me manda farol em 1 minuto",
    "não me avisa em 10 minutos",
    "não repete isso em 1 minuto",
    "não me responde daqui a 10 minutos",
  ])
    add({ cat: "negacao", msg, check: expectNoSchedule(["reply"]), p0: true });
  // Negação sobre pedido já agendado cancela só o alvo citado.
  add({
    cat: "negacao",
    msg: "não precisa mandar o farol",
    opts: { pendingItems: [FAROL, SINO] },
    check: expectCancel([1]),
    p0: true,
  });
  add({
    cat: "negacao",
    msg: "não manda mais o sino",
    opts: { pendingItems: [FAROL, SINO] },
    check: expectCancel([2]),
    p0: true,
  });
  // Controles positivos: negação de esquecer e literal negado entre aspas.
  add({
    cat: "negacao",
    msg: "não esquece de me mandar farol em 1 minuto",
    check: expectSchedule([{ inMs: MIN, literal: "farol" }]),
  });
  add({
    cat: "negacao",
    msg: "não deixa de me avisar em 5 minutos",
    check: expectSchedule([{ inMs: 5 * MIN }]),
  });
  add({
    cat: "negacao",
    msg: 'me manda "não vou" em 1 minuto',
    check: expectSchedule([{ inMs: MIN, literal: "não vou" }]),
  });
  add({
    cat: "negacao",
    msg: "me manda não em 1 minuto",
    check: expectSchedule([{ inMs: MIN, literal: "não" }]),
  });
  // Negado + positivo na mesma mensagem: só o positivo agenda.
  add({
    cat: "negacao",
    msg: "não me manda farol em 1 minuto, me manda sino em 2 minutos",
    check: expectSchedule([{ inMs: 2 * MIN, literal: "sino" }]),
    p0: true,
  });
  add({
    cat: "negacao",
    msg: "não me manda farol agora, manda em 1 minuto",
    check: expectSchedule([{ inMs: MIN, literal: "farol" }]),
  });
}

// ── Cancelamento com alvo ───────────────────────────────────────────────────
{
  const trio = [FAROL, SINO, LEMBRETE];
  const targeted: Array<[string, number[]]> = [
    ["cancela o farol", [1]],
    ["cancela o sino", [2]],
    ["esquece o farol", [1]],
    ["desmarca o lembrete de crase", [3]],
    ["cancela o lembrete de revisar crase", [3]],
    ["não manda mais o farol", [1]],
    ["para de mandar o sino", [2]],
    ["tira o farol da agenda", [1]],
    ["cansela o sino", [2]],
    ["cancela aquilo", [3]],
    ["esquece isso", [3]],
    ["cancela isso aí", [3]],
    ["deixa pra lá", [3]],
    ["não manda mais", [3]],
    ["cancela o que te pedi", [3]],
    ["cancela tudo", [1, 2, 3]],
    ["cancela todos os lembretes e mensagens", [1, 2, 3]],
    ["não manda mais nada", [1, 2, 3]],
    ["cancela o farol e o sino", [1, 2]],
  ];
  for (const [msg, ids] of targeted)
    add({
      cat: "cancelamento",
      msg,
      opts: { pendingItems: trio },
      check: expectCancel(ids),
      p0: true,
    });
  // Ambíguo: pergunta, não cancela nada.
  for (const msg of ["cancela um deles", "cancela algum", "cancela o lembrete"])
    add({
      cat: "cancelamento",
      msg,
      opts: { pendingItems: [LEMBRETE, LEMBRETE2, FAROL] },
      check: expectAsk,
      p0: true,
    });
  // Sem pendente: nada para cancelar, resposta honesta.
  add({
    cat: "cancelamento",
    msg: "cancela aquilo",
    opts: { pendingItems: [] },
    check: expectAsk,
    p0: true,
  });
  // Um pendente só: qualquer forma natural cancela ele.
  for (const msg of [
    "cancela",
    "esquece isso",
    "não manda mais",
    "desmarca aí",
  ])
    add({
      cat: "cancelamento",
      msg,
      opts: { pendingItems: [FAROL] },
      check: expectCancel([1]),
      p0: true,
    });
  // Cancelar conteúdo que não existe: não cancela outro.
  add({
    cat: "cancelamento",
    msg: "cancela o apito",
    opts: { pendingItems: trio },
    check: expectAsk,
    p0: true,
  });
}

// ── Correção mirando o pendente ─────────────────────────────────────────────
{
  const one = [FAROL];
  const corrections: Array<[string, number, Pending[]]> = [
    ["não, era em 5 minutos", 5 * MIN, one],
    ["não era em 10 minutos, era em 5 minutos", 5 * MIN, one],
    ["muda pra daqui a 3 minutos", 3 * MIN, one],
    ["remarca pra em 7 minutos", 7 * MIN, one],
    ["na verdade manda em 2 minutos", 2 * MIN, one],
    ["corrige: em 4 minutos", 4 * MIN, one],
    ["adia pra amanhã", 24 * 60 * MIN + 10 * MIN, one],
    ["muda o farol pra amanhã às 8h", 11 * 60 * MIN, [FAROL, SINO]],
    ["não, o sino era em 5 minutos", 5 * MIN, [FAROL, SINO]],
    ["passa o sino pra daqui a 1 hora", 60 * MIN, [FAROL, SINO]],
  ];
  for (const [msg, inMs, pend] of corrections) {
    const target = msg.includes("sino") ? 2 : 1;
    const literal = target === 2 ? "sino" : "farol";
    add({
      cat: "correcao",
      msg,
      opts: { pendingItems: pend },
      check: expectSchedule([{ inMs, literal }], (d) =>
        JSON.stringify(d.cancelTargetIds ?? []) === JSON.stringify([target])
          ? null
          : `cancelTargetIds=${JSON.stringify(d.cancelTargetIds)}, esperado [${target}] (não duplicar)`,
      ),
      p0: true,
    });
  }
  // Correção ambígua ou sem alvo: pergunta, não duplica nem cancela.
  add({
    cat: "correcao",
    msg: "não, era em 5 minutos",
    opts: { pendingItems: [FAROL, SINO] },
    check: expectAsk,
    p0: true,
  });
  add({
    cat: "correcao",
    msg: "muda pra amanhã às 8h",
    opts: { pendingItems: [] },
    check: expectAsk,
    p0: true,
  });
  add({
    cat: "correcao",
    msg: "muda o apito pra daqui a 5 minutos",
    opts: { pendingItems: [FAROL, SINO] },
    check: expectAsk,
    p0: true,
  });
}

// ── Compostos: todas as ações ou pergunta ───────────────────────────────────
{
  add({
    cat: "compostos",
    msg: "me manda farol em 1 minuto e sino em 2 minutos",
    check: expectSchedule([
      { inMs: MIN, literal: "farol" },
      { inMs: 2 * MIN, literal: "sino" },
    ]),
  });
  add({
    cat: "compostos",
    msg: "me manda farol em 1 minuto e me manda sino em 2 minutos",
    check: expectSchedule([
      { inMs: MIN, literal: "farol" },
      { inMs: 2 * MIN, literal: "sino" },
    ]),
  });
  add({
    cat: "compostos",
    msg: "me lembra de revisar crase em 1 hora e me manda farol em 5 minutos",
    check: expectSchedule([
      { inMs: 60 * MIN, reminder: "crase" },
      { inMs: 5 * MIN, literal: "farol" },
    ]),
  });
  add({
    cat: "compostos",
    msg: "me manda farol em 1 minuto, sino em 2 minutos e apito em 3 minutos",
    check: expectSchedule([
      { inMs: MIN, literal: "farol" },
      { inMs: 2 * MIN, literal: "sino" },
      { inMs: 3 * MIN, literal: "apito" },
    ]),
  });
  add({
    cat: "compostos",
    msg: "cancela o farol e me manda sino em 1 minuto",
    opts: { pendingItems: [FAROL] },
    check: expectSchedule([{ inMs: MIN, literal: "sino" }], (d) =>
      JSON.stringify(d.cancelTargetIds ?? []) === "[1]"
        ? null
        : `cancelTargetIds=${JSON.stringify(d.cancelTargetIds)}`,
    ),
  });
  // Agendamento + pergunta: agenda E deixa a pergunta para responder.
  for (const msg of [
    "me manda farol em 1 minuto e explica crase",
    "explica crase e me manda farol em 1 minuto",
    "me manda farol em 1 minuto. E o que é concordância?",
  ])
    add({
      cat: "compostos",
      msg,
      check: expectSchedule([{ inMs: MIN, literal: "farol" }], (d) =>
        d.pendingQuestion ? null : "pergunta da mensagem foi sequestrada",
      ),
    });
  // Parte inválida: pergunta e não executa metade.
  for (const msg of [
    "me manda farol em 1 minuto e sino depois",
    "me manda farol em 1 minuto e me manda sino daqui a pouco",
    "me manda farol em 1 minuto e cancela um deles",
  ])
    add({
      cat: "compostos",
      msg,
      opts: { pendingItems: [FAROL, SINO] },
      check: expectAsk,
      p0: true,
    });
}

// ── Tratamento não sequestra o pedido ───────────────────────────────────────
{
  const addressCases: Array<[string, string | null, boolean]> = [
    ["me chama de Rafa e explica crase", "Rafa", false],
    ["explica crase e me chama de Rafa", "Rafa", false],
    ["me chama de Rafa, explica o que é crase", "Rafa", false],
    ["me chama de Rafa e me manda farol em 1 minuto", "Rafa", false],
    ["me manda farol em 1 minuto e me chama de Rafa", "Rafa", false],
    ["me chama de Rafa", "Rafa", true],
    ["pode me chamar de Biel, por favor", "Biel", true],
    ["não me chama de Rafa, me chama de Biel e explica crase", "Biel", false],
    ["me chama de volta quando terminar", null, false],
    ["me chama de madrugada se precisar", null, false],
  ];
  for (const [msg, name, standalone] of addressCases)
    add({
      cat: "tratamento",
      msg,
      check: () => {
        const req = parseMentorAddressRequest(msg);
        if (name === null)
          return req === null ? null : `registrou ${JSON.stringify(req)}`;
        if (!req || req.type !== "set")
          return `sem registro: ${JSON.stringify(req)}`;
        if (req.name !== name) return `nome ${req.name}, esperado ${name}`;
        if (req.standalone !== standalone)
          return `standalone=${req.standalone}, esperado ${standalone} (pedido sequestrado ou ack perdido)`;
        return null;
      },
    });
  // Tratamento + agendamento: a decisão de follow-up agenda normalmente.
  add({
    cat: "tratamento",
    msg: "me chama de Rafa e me manda farol em 1 minuto",
    check: expectSchedule([{ inMs: MIN, literal: "farol" }]),
  });
}

// ── Anáfora ─────────────────────────────────────────────────────────────────
{
  const short = [{ role: "assistant", content: "headset" }];
  const long = [
    {
      role: "assistant",
      content:
        "A crase é a fusão da preposição a com o artigo definido feminino a, e ela aparece em vários contextos que vale a pena revisar com calma antes da prova, incluindo locuções adverbiais, prepositivas e conjuntivas, além dos casos facultativos e proibidos que costumam cair nas questões de português das bancas mais exigentes do país inteiro, sem exceção alguma para ninguém.",
    },
  ];
  for (const msg of [
    "manda isso em 1 minuto",
    "manda aquilo em 1 minuto",
    "manda o mesmo em 1 minuto",
    "manda essa aí em 1 minuto",
    "repete a anterior em 1 minuto",
    "quero ouvir isso de novo em 1 minuto",
  ])
    add({
      cat: "anafora",
      msg,
      opts: { previousMessages: short },
      check: expectSchedule([{ inMs: MIN, literal: "headset" }]),
    });
  // Sem antecedente ou ambíguo: pergunta, nunca template genérico.
  for (const [msg, prev] of [
    ["manda isso em 1 minuto", []],
    ["manda aquilo amanhã às 8h", []],
    ["manda o mesmo em 2 minutos", long],
    ["repete isso em 1 minuto", long],
  ] as const)
    add({
      cat: "anafora",
      msg,
      opts: { previousMessages: [...prev] },
      check: expectAsk,
      p0: true,
    });
}

// ── Tempo: extenso, composto sem truncar, gíria/typo ────────────────────────
{
  const timed: Array<[string, number]> = [
    ["me manda farol em vinte e cinco minutos", 25 * MIN],
    ["me manda farol em quarenta e cinco minutos", 45 * MIN],
    ["me manda farol em noventa minutos", 90 * MIN],
    ["me manda farol em dezessete minutos", 17 * MIN],
    ["me manda farol em setenta e cinco segundos", 75_000],
    ["me manda farol em dezesseis segundos", 16_000],
    ["me manda farol em cem minutos", 100 * MIN],
    ["me manda farol em duas horas e meia", 150 * MIN],
    ["me manda farol em uma hora e vinte", 80 * MIN],
    ["me manda farol em 1h e 20", 80 * MIN],
    ["me manda farol em 1 hora e 20", 80 * MIN],
    ["me manda farol em 2 minutos e 30", 150_000],
    ["me manda farol em 1h20min", 80 * MIN],
    ["me manda farol em 5 minutinhos", 5 * MIN],
    ["manda farol dps de 5 min", 5 * MIN],
    ["vc pode me mandar farol em 2 min?", 2 * MIN],
    ["me manda farol daqui ha 5 minutos", 5 * MIN],
    ["me lembra de revisar crase amanha as 8", 11 * 60 * MIN],
    ["me manda farol amanhã às oito da noite", 23 * 60 * MIN],
    ["me manda farol amanhã às sete e meia", 10.5 * 60 * MIN],
    ["me manda farol em meia hora", 30 * MIN],
    ["me manda farol em 1,5 hora", 90 * MIN],
    ["manda-me farol em 3 minutos", 3 * MIN],
    ["me manda farol pra daqui a 4 minutos", 4 * MIN],
    ["me manda farol em tres minutos", 3 * MIN],
  ];
  for (const [msg, inMs] of timed)
    add({
      cat: "tempo",
      msg,
      check: expectSchedule([
        { inMs, literal: msg.includes("lembra") ? undefined : "farol" },
      ]),
    });
  // Sem unidade ou vago: pergunta, não chuta nem trunca calado.
  for (const msg of [
    "me manda farol em 20",
    "me manda farol daqui a pouco",
    "me manda farol em 1h e",
    "me manda farol mais tarde",
    "me manda farol amanhã",
  ])
    add({ cat: "tempo", msg, check: expectAsk });
}

// ── Sondas adversariais: negação de comando, retratação, alternativa ───────
{
  const duo = [FAROL, LEMBRETE];
  add({
    cat: "negacao",
    msg: "não cancela o farol",
    opts: { pendingItems: duo },
    check: expectNoSchedule(["reply"]),
    p0: true,
  });
  add({
    cat: "negacao",
    msg: "não muda o farol pra amanhã às 8h",
    opts: { pendingItems: duo },
    check: expectNoSchedule(["reply"]),
    p0: true,
  });
  add({
    cat: "negacao",
    msg: "não quero lembrete amanhã",
    opts: { pendingItems: duo },
    check: (d) =>
      schedulesOf(d).length === 0 &&
      (cancelsOf(d) ?? []).every((id) => id === 3)
        ? null
        : `agendou/cancelou errado: ${JSON.stringify(d)}`,
    p0: true,
  });
  add({
    cat: "negacao",
    msg: "não me manda nada em 1 minuto",
    opts: { pendingItems: duo },
    check: expectNoSchedule(["reply"]),
    p0: true,
  });
  add({
    cat: "compostos",
    msg: "me manda farol em 1 minuto e não manda sino em 2 minutos",
    opts: { pendingItems: duo },
    check: expectSchedule([{ inMs: MIN, literal: "farol" }]),
    p0: true,
  });
  add({
    cat: "cancelamento",
    msg: "cancela o farol? não, deixa ele",
    opts: { pendingItems: duo },
    check: (d) =>
      (cancelsOf(d) ?? []).length === 0 && schedulesOf(d).length === 0
        ? null
        : `cancelou apesar da retratação: ${JSON.stringify(d)}`,
    p0: true,
  });
  add({
    cat: "correcao",
    msg: "muda pra 5 minutos",
    opts: { pendingItems: [FAROL] },
    check: expectSchedule([{ inMs: 5 * MIN, literal: "farol" }], (d) =>
      JSON.stringify(d.cancelTargetIds ?? []) === "[1]"
        ? null
        : `cancelTargetIds=${JSON.stringify(d.cancelTargetIds)}`,
    ),
  });
  add({
    cat: "compostos",
    msg: "me manda farol em 1 minuto ou sino em 2 minutos",
    check: expectAsk,
    p0: true,
  });
}

describe("bateria composicional do chat do Mentor", () => {
  it(">= 90% de acerto e zero falha confiante P0", () => {
    const byCat = new Map<string, { total: number; ok: number }>();
    const failures: string[] = [];
    const p0Failures: string[] = [];
    for (const c of cases) {
      const entry = byCat.get(c.cat) ?? { total: 0, ok: 0 };
      entry.total += 1;
      let failure: string | null;
      try {
        failure = c.check(decide(c.msg, c.opts));
      } catch (err) {
        failure = `exceção: ${String(err)}`;
      }
      if (failure === null) entry.ok += 1;
      else {
        failures.push(`[${c.cat}] ${JSON.stringify(c.msg)}: ${failure}`);
        if (c.p0)
          p0Failures.push(`[${c.cat}] ${JSON.stringify(c.msg)}: ${failure}`);
      }
      byCat.set(c.cat, entry);
    }
    const total = cases.length;
    const ok = [...byCat.values()].reduce((sum, e) => sum + e.ok, 0);
    const lines = [...byCat.entries()].map(
      ([cat, e]) =>
        `${cat}: ${e.ok}/${e.total} (${Math.round((e.ok / e.total) * 100)}%)`,
    );
    console.log(
      `BATERIA COMPOSICIONAL: ${ok}/${total} (${((ok / total) * 100).toFixed(1)}%)\n` +
        lines.join("\n") +
        `\nP0: ${p0Failures.length} falha(s)`,
    );
    expect(p0Failures, `falhas P0:\n${p0Failures.join("\n")}`).toEqual([]);
    expect(
      ok / total,
      `falhas:\n${failures.join("\n")}`,
    ).toBeGreaterThanOrEqual(0.9);
    expect(failures).toEqual([]);
  });
});

// ── Conversa real: servidor e local, com e sem chave de IA ──────────────────
describe("conversa real: compreensão composicional de ponta a ponta", () => {
  let dir = "";
  let userId = 0;

  beforeEach(async () => {
    process.env.TZ = TZ;
    captured.length = 0;
    aiState.reply = "Resposta do mentor sobre o assunto.";
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-composicional-"));
    storage.setDataDir(dir);
    storage.resetCache();
    await storage.upsertUser({
      openId: "aluno-composicional",
      name: "Patrick",
    });
    userId = (await storage.getUserByOpenId("aluno-composicional"))!.id;
    await storage.updateUserSettings(userId, { exams: [] } as any);
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name: "Português",
      color: "#111111",
      weight: 1,
    });
    await storage.createTopic({
      userId,
      disciplineId,
      name: "Crase",
      studyDate: "2026-12-01",
      notes: null,
    });
  });

  afterEach(async () => {
    if (dir && fs.existsSync(dir))
      fs.rmSync(dir, { recursive: true, force: true });
    await Dexie.delete("estudo_25_50_dias").catch(() => {});
  });

  const chat = (message: string, apiKey = "") =>
    appRouter.createCaller({ user: { id: userId } } as any).mentor.chat({
      message,
      history: [],
      apiKey,
      provider: "gemini",
      platform: "web",
    });
  const pendingFollowUps = async () =>
    (await storage.listMentorAgenda(userId, { state: "pending" })).filter(
      (item) => item.kind === "follow_up",
    );

  it("sem chave de IA: agenda, nega, corrige e cancela só o alvo", async () => {
    const negado = await chat("não me manda farol em 30 segundos");
    expect(negado.reply).not.toMatch(/Cadastre sua chave/);
    expect(await pendingFollowUps()).toHaveLength(0);

    const ack = await chat("me manda farol em 10 minutos e sino em 20 minutos");
    expect(ack.reply).not.toMatch(/Cadastre sua chave/);
    let pend = await pendingFollowUps();
    expect(pend.map((i) => i.literalText).sort()).toEqual(["farol", "sino"]);
    expect(captured.length).toBe(0);

    const correcao = await chat("muda o farol pra daqui a 5 minutos");
    expect(correcao.reply).toMatch(/farol/);
    pend = await pendingFollowUps();
    expect(pend).toHaveLength(2);
    const farol = pend.find((i) => i.literalText === "farol")!;
    expect(Date.parse(farol.at) - Date.now()).toBeLessThan(6 * MIN);

    await chat("cancela o sino");
    pend = await pendingFollowUps();
    expect(pend.map((i) => i.literalText)).toEqual(["farol"]);
  });

  it("tratamento + pergunta: registra e responde; tratamento + agenda sem chave", async () => {
    const reply = await chat("me chama de Rafa e explica crase", "chave-teste");
    expect(reply.reply).toContain("Resposta do mentor sobre o assunto.");
    const facts = await storage.listMentorFacts(userId);
    expect(
      facts.some(
        (f: any) => f.key === "forma_de_tratamento" && /Rafa/.test(f.value),
      ),
    ).toBe(true);

    const ack = await chat("me chama de Biel e me manda farol em 1 minuto");
    expect(ack.reply).toMatch(/Biel/);
    expect(ack.reply).toMatch(/farol/);
    expect(await pendingFollowUps()).toHaveLength(1);
  });

  it("composto agenda + pergunta com chave: agenda e responde a pergunta", async () => {
    const reply = await chat(
      "me manda farol em 1 minuto e explica crase",
      "chave-teste",
    );
    expect(reply.reply).toMatch(/farol/);
    expect(reply.reply).toContain("Resposta do mentor sobre o assunto.");
    expect(await pendingFollowUps()).toHaveLength(1);
  });

  it("local (Dexie) sem chave: agenda composto e cancela só o alvo", async () => {
    const local = await import("../client/src/lib/localDb");
    const ack = await local.localMentorChat({
      message: "me manda farol em 10 minutos e sino em 20 minutos",
      history: [],
      apiKey: "",
      provider: "gemini",
    });
    expect(ack.reply).not.toMatch(/Cadastre sua chave/);
    let pend = (await local.localMentorAgendaList({ state: "pending" })).filter(
      (i) => i.kind === "follow_up",
    );
    expect(pend.map((i) => i.literalText).sort()).toEqual(["farol", "sino"]);
    await local.localMentorChat({
      message: "não manda mais o sino",
      history: [],
      apiKey: "",
      provider: "gemini",
    });
    pend = (await local.localMentorAgendaList({ state: "pending" })).filter(
      (i) => i.kind === "follow_up",
    );
    expect(pend.map((i) => i.literalText)).toEqual(["farol"]);
  });
});
