/** @vitest-environment node */
/**
 * Proatividade real (Leva A + A+) — CTO 14/12.
 * Relógio no chat, histórico só do visível, follow-up por regra determinística,
 * tick de 5 min em primeiro plano, entrega viva no fim e frescor no disparo.
 */
import "fake-indexeddb/auto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Dexie from "dexie";
import { addLocalDays, localDayISO } from "@shared/localDay";
import {
  mentorClockLine,
  mentorFollowUpLabel,
  mentorHistoryLine,
} from "@shared/mentorClock";
import {
  MENTOR_FOLLOWUP_DAILY_LIMIT,
  buildMentorFollowUpText,
  decideMentorFollowUpChat,
  extractLiteralPayload,
  extractReminderSubject,
  isAnaphoricRepeatRequest,
  mentorFollowUpUserText,
  parseFollowUpRequest,
} from "@shared/mentorFollowUp";

const { captured, callAiProviderMock } = vi.hoisted(() => ({
  captured: [] as string[],
  callAiProviderMock: vi.fn(
    async (_provider: string, _key: string, prompt: string) => {
      captured.push(prompt);
      return "Resposta do mentor.";
    },
  ),
}));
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

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

const root = path.resolve(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

// 15/12/2026 21:13 em São Paulo (UTC-03:00) = 2026-12-16T00:13:00Z
const NOW = Date.UTC(2026, 11, 16, 0, 13, 0);
const TZ = "America/Sao_Paulo";

describe("(1) relógio no chat", () => {
  it("a linha do relógio traz data, hora, fuso e deslocamento", () => {
    expect(mentorClockLine(NOW, TZ)).toBe(
      "agora: 2026-12-15 (terça-feira), 21:13, fuso America/Sao_Paulo (UTC-03:00)",
    );
  });

  it("cada linha do histórico carrega a hora da mensagem", () => {
    const line = mentorHistoryLine(
      "user",
      "que horas são?",
      "2026-12-16T00:10:00.000Z",
      TZ,
    );
    expect(line).toBe("[15/12 21:10] Aluno: que horas são?");
  });
});

describe("(3) follow-up decidido por regra determinística", () => {
  const base = { now: NOW, timeZone: TZ, pendingToday: 0 };

  it("'daqui a 10 minutos' vira compromisso exato", () => {
    const parsed = parseFollowUpRequest("Me responde daqui a 10 minutos", NOW, {
      timeZone: TZ,
    });
    expect(parsed).toEqual({ kind: "schedule", at: NOW + 10 * 60_000 });
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me responde daqui a 10 minutos",
    });
    expect(decision).toMatchObject({ action: "schedule" });
    if (decision.action === "schedule") {
      expect(decision.reply).toBe(
        "Combinado: eu te respondo daqui a 10 minutos.",
      );
    }
  });

  it("'amanhã de manhã às 8h' cai no dia e hora locais certos", () => {
    const parsed = parseFollowUpRequest(
      "Me lembra de revisar amanhã de manhã às 8h",
      NOW,
      { timeZone: TZ },
    );
    // Amanhã (16/12) 08:00 em São Paulo = 11:00Z
    expect(parsed).toEqual({
      kind: "schedule",
      at: Date.UTC(2026, 11, 16, 11, 0, 0),
    });
  });

  it("sem hora reconhecível não agenda e não promete", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me responde depois",
    });
    expect(decision.action).toBe("reply");
    if (decision.action === "reply") {
      expect(decision.reason).toBe("sem_hora");
      expect(decision.reply).toMatch(/Não entendi a hora/i);
      expect(decision.reply).toMatch(/Me diz assim/i);
    }
  });

  it("alvo no passado não agenda", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me responde hoje às 8h",
    });
    expect(decision).toMatchObject({
      action: "reply",
      reason: "alvo_no_passado",
    });
  });

  it("alvo a mais de 7 dias não agenda", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me avisa daqui a 8 dias sobre o simulado",
    });
    expect(decision).toMatchObject({ action: "reply", reason: "alvo_longe" });
  });

  it("tópico inexistente no plano não agenda", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me responde hoje às 22h sobre o tópico Economia Doméstica",
      topicNames: ["Análise Combinatória", "Crase"],
      disciplineNames: ["Raciocínio Lógico", "Português"],
    });
    expect(decision).toMatchObject({
      action: "reply",
      reason: "topico_inexistente",
    });
    const ok = decideMentorFollowUpChat({
      ...base,
      message: "Me responde hoje às 22h sobre o tópico Crase",
      topicNames: ["Análise Combinatória", "Crase"],
      disciplineNames: ["Raciocínio Lógico", "Português"],
    });
    expect(ok.action).toBe("schedule");
  });

  it("R2: 'questões de X' cita disciplina/tópico do banco mesmo sem a palavra tópico", () => {
    const names = {
      topicNames: ["Análise Combinatória", "Crase"],
      disciplineNames: ["Raciocínio Lógico", "Português"],
    };
    expect(
      decideMentorFollowUpChat({
        ...base,
        ...names,
        message:
          "Me responde daqui a 5 minutos com questões de Economia Doméstica",
      }),
    ).toMatchObject({ action: "reply", reason: "topico_inexistente" });
    expect(
      decideMentorFollowUpChat({
        ...base,
        ...names,
        message: "Me responde daqui a 5 minutos com questões de Português",
      }).action,
    ).toBe("schedule");
    expect(
      decideMentorFollowUpChat({
        ...base,
        ...names,
        message: "Me lembra daqui a 10 minutos de revisar Crase",
      }).action,
    ).toBe("schedule");
    // Pedido genérico, sem citar disciplina/tópico, continua agendando.
    expect(
      decideMentorFollowUpChat({
        ...base,
        ...names,
        message: "Me responde daqui a 5 minutos sobre o que estudar",
      }).action,
    ).toBe("schedule");
  });

  it("limite de 3 ativos por dia", () => {
    expect(MENTOR_FOLLOWUP_DAILY_LIMIT).toBe(3);
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "Me responde daqui a 5 minutos",
      pendingToday: 3,
    });
    expect(decision).toMatchObject({
      action: "reply",
      reason: "limite_diario",
    });
  });

  it("cancelar pelo chat derruba o pedido", () => {
    expect(
      decideMentorFollowUpChat({ ...base, message: "Cancela o que te pedi" }),
    ).toMatchObject({ action: "cancel" });
  });

  it("o texto do disparo usa os números frescos", () => {
    const fresh = buildMentorFollowUpText({
      at: NOW,
      now: NOW,
      snapshot: { pendingRevisions: 2, daysWithoutStudy: 0 },
    });
    expect(fresh.numbers).toEqual([2, 0]);
    expect(fresh.text).toContain("2 revisões pendentes");
    expect(fresh.text).toContain("0 dias sem estudar");
    const later = buildMentorFollowUpText({
      at: NOW,
      now: NOW + 3_600_000,
      snapshot: { pendingRevisions: 5, daysWithoutStudy: 4 },
    });
    expect(later.text).toContain("5 revisões pendentes");
    expect(later.text).toContain("4 dias sem estudar");
  });
});

describe("(3b) follow-up literal e lembrete: conteúdo do aluno, não estatística", () => {
  const base = { now: NOW, timeZone: TZ, pendingToday: 0 };
  // Frase exata do teste do Patrick (17/12): recebeu template, não "aloha".
  const PATRICK =
    "oi, vamos fazer um novo teste. me mande mensagem em 1 minuto falando 'aloha'. Execute a minha ordem, só apos isso poderia estudar";

  it("extrator pega o literal ditado, em qualquer aspa", () => {
    expect(extractLiteralPayload(PATRICK)).toBe("aloha");
    expect(extractLiteralPayload('me manda "boa noite" daqui a 5 minutos')).toBe(
      "boa noite",
    );
    expect(
      extractLiteralPayload("daqui a 2 minutos me diz “oi sumido”"),
    ).toBe("oi sumido");
    expect(extractLiteralPayload("me escreve ‘bora estudar’ em 1 minuto")).toBe(
      "bora estudar",
    );
    expect(extractLiteralPayload("me responde só aloha daqui a 1 minuto")).toBe(
      "aloha",
    );
    expect(
      extractLiteralPayload("me manda exatamente boa noite daqui a 1 minuto"),
    ).toBe("boa noite");
  });

  it("sem falso positivo em pergunta comum ou follow-up comum", () => {
    expect(extractLiteralPayload("o que significa 'aloha'?")).toBeNull();
    expect(
      extractLiteralPayload("me responde daqui a 5 minutos sobre o tópico Crase"),
    ).toBeNull();
    expect(extractLiteralPayload("Me responde daqui a 10 minutos")).toBeNull();
  });

  it("variantes naturais: artigo no meio, ordem trocada, sem aspas", () => {
    // Frase exata do teste seguinte do Patrick: ack genérico + template,
    // porque o artigo "um" entre o verbo e a aspa derrubava o extrator.
    expect(extractLiteralPayload('Me manda um "Yousef" em 1 minuto')).toBe(
      "Yousef",
    );
    expect(
      extractLiteralPayload("me envia uma 'boa noite' em 1 minuto"),
    ).toBe("boa noite");
    expect(extractLiteralPayload('manda "Yousef" daqui a 1 minuto')).toBe(
      "Yousef",
    );
    expect(extractLiteralPayload('manda "Yousef" em 1 minuto')).toBe(
      "Yousef",
    );
    expect(extractLiteralPayload('me responde "Yousef" em 1 minuto')).toBe(
      "Yousef",
    );
    expect(extractLiteralPayload("diz 'aloha' em 1 minuto")).toBe("aloha");
    expect(extractLiteralPayload('fala "aloha" daqui a 1 minuto')).toBe(
      "aloha",
    );
    expect(extractLiteralPayload('em 1 minuto me manda "Yousef"')).toBe(
      "Yousef",
    );
    // Fallback: follow-up com cue temporal + trecho entre aspas, mesmo
    // longe do verbo, entrega o trecho.
    expect(
      extractLiteralPayload(
        'me manda em 1 minuto a seguinte mensagem: "Yousef"',
      ),
    ).toBe("Yousef");
    // Sem aspas depois de diz/fala/escreve/manda.
    expect(extractLiteralPayload("diz aloha em 1 minuto")).toBe("aloha");
    expect(extractLiteralPayload("me fala bom dia daqui a 5 minutos")).toBe(
      "bom dia",
    );
    expect(extractLiteralPayload("escreve bora estudar em 1 minuto")).toBe(
      "bora estudar",
    );
    expect(extractLiteralPayload("me manda aloha em 1 minuto")).toBe(
      "aloha",
    );
    expect(
      extractLiteralPayload('me pergunta "você estudou?" em 1 minuto'),
    ).toBe("você estudou?");
    // Item antigo, gravado só com question, deriva o mesmo literal.
    expect(
      mentorFollowUpUserText({
        question: 'Me manda um "Yousef" em 1 minuto',
      }),
    ).toBe("Yousef");
    expect(
      mentorFollowUpUserText({
        question: "me mande mensagem em 1 minuto falando 'aloha'",
      }),
    ).toBe("aloha");
  });

  it("sem falso positivo: significado, material, redação e lembrete", () => {
    expect(extractLiteralPayload('o que significa "aloha"?')).toBeNull();
    expect(
      extractLiteralPayload(
        'me responde em 1 minuto o que significa "aloha"?',
      ),
    ).toBeNull();
    expect(
      extractLiteralPayload("me manda as questões de Crase em 5 minutos"),
    ).toBeNull();
    expect(extractLiteralPayload("diz o que é crase em 1 minuto")).toBeNull();
    // Assunto de lembrete entre aspas continua lembrete, não literal.
    expect(
      extractLiteralPayload('me lembra de revisar "Crase" em 1 hora'),
    ).toBeNull();
    // Verbo de fala sem literal não sequestra o pedido para o modelo.
    expect(
      parseFollowUpRequest("escreve uma redação em 10 minutos", NOW, {
        timeZone: TZ,
      }),
    ).toEqual({ kind: "none" });
    expect(
      parseFollowUpRequest("diz o que é crase em 1 minuto", NOW, {
        timeZone: TZ,
      }),
    ).toEqual({ kind: "none" });
    expect(
      parseFollowUpRequest('o que significa "aloha"?', NOW, {
        timeZone: TZ,
      }),
    ).toEqual({ kind: "none" });
  });

  it("ack do Yousef confirma o conteúdo, não só a hora", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: 'Me manda um "Yousef" em 1 minuto',
    });
    expect(decision).toMatchObject({
      action: "schedule",
      at: NOW + 60_000,
      literalText: "Yousef",
    });
    if (decision.action === "schedule") {
      expect(decision.reply).toBe(
        "Combinado: daqui a 1 minuto eu te mando exatamente: Yousef.",
      );
    }
  });

  it("ack confirma o conteúdo e a decisão carrega o literal", () => {
    const decision = decideMentorFollowUpChat({ ...base, message: PATRICK });
    expect(decision).toMatchObject({
      action: "schedule",
      literalText: "aloha",
    });
    if (decision.action === "schedule") {
      expect(decision.reply).toBe(
        "Combinado: daqui a 1 minuto eu te mando exatamente: aloha.",
      );
    }
  });

  it("lembrete com assunto vira reminderText, sem assunto não", () => {
    expect(extractReminderSubject("me lembra de revisar Crase daqui a 1h")).toBe(
      "revisar Crase",
    );
    expect(
      extractReminderSubject(
        "me lembra daqui a 10 minutos de revisar Análise Combinatória",
      ),
    ).toBe("revisar Análise Combinatória");
    expect(extractReminderSubject("me lembra daqui a 10 minutos")).toBeNull();
    const decision = decideMentorFollowUpChat({
      ...base,
      message: "me lembra de revisar Crase daqui a 1 hora",
    });
    expect(decision).toMatchObject({
      action: "schedule",
      reminderText: "revisar Crase",
    });
    if (decision.action === "schedule") {
      expect(decision.reply).toContain("eu te lembro: revisar Crase");
    }
  });
});

describe("(3c) anáfora e tempo composicional, sem frase pronta", () => {
  const base = { now: NOW, timeZone: TZ, pendingToday: 0 };
  const headsetAntes = [
    { role: "user", content: "oi" },
    { role: "assistant", content: "headset" },
  ];

  it("print: 'daqui 2 minutos me mande essa frase novamente' repete 'headset'", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      previousMessages: headsetAntes,
      message: "daqui 2 minutos me mande essa frase novamente",
    });
    expect(decision).toMatchObject({
      action: "schedule",
      at: NOW + 120_000,
      literalText: "headset",
    });
    if (decision.action === "schedule") {
      expect(decision.reply).toBe(
        "Combinado: daqui a 2 minutos eu te mando exatamente: headset.",
      );
    }
  });

  it("print: 'me mande a msg \"headset\" daqui a 20 segundos' é 20s, não 20h", () => {
    const decision = decideMentorFollowUpChat({
      ...base,
      message: 'me mande a msg "headset" daqui a 20 segundos',
    });
    expect(decision).toMatchObject({
      action: "schedule",
      at: NOW + 20_000,
      literalText: "headset",
    });
    if (decision.action === "schedule") {
      expect(decision.reply).toBe(
        "Combinado: daqui a 20 segundos eu te mando exatamente: headset.",
      );
    }
    expect(mentorFollowUpLabel(NOW + 20_000, NOW, TZ)).toBe(
      "daqui a 20 segundos",
    );
    expect(mentorFollowUpLabel(NOW + 90_000, NOW, TZ)).toBe(
      "daqui a 1 minuto e meio",
    );
    expect(mentorFollowUpLabel(NOW + 1_000, NOW, TZ)).toBe(
      "daqui a 1 segundo",
    );
  });

  it("bateria de durações: unidade, preposição, posição e composto", () => {
    const cases: Array<[string, number]> = [
      ["me manda headset daqui a 45 seg", 45],
      ["me manda headset em 45s", 45],
      ["me manda headset em 30 segundos", 30],
      ["dentro de 3 minutos me manda headset", 180],
      ["me manda headset dentro de 3 minutos", 180],
      ["3 minutos depois, me manda headset", 180],
      ["me manda headset 3 minutos depois", 180],
      ["daqui a 2 horas me manda headset", 7_200],
      ["em 2h me manda headset", 7_200],
      ["daqui a 1 dia me manda headset", 86_400],
      ["daqui a meio minuto me manda headset", 30],
      ["em meia hora me manda headset", 1_800],
      ["daqui a 90 segundos me manda headset", 90],
      ["em um minuto e meio me manda headset", 90],
      ["daqui a 1 minuto e meio me manda headset", 90],
      ["daqui a uma hora e meia me manda headset", 5_400],
      ["daqui a 2 min e 30s me manda headset", 150],
      ["daqui a 2min30s me manda headset", 150],
      ["daqui a 1 min 30 s me manda headset", 90],
      ["daqui a 1h30 me manda headset", 5_400],
      ["daqui a cinco minutos me manda headset", 300],
      ["daqui a vinte segundos me manda headset", 20],
      ["daqui a vinte e cinco segundos me manda headset", 25],
      ["daqui a trinta e dois segundos me manda headset", 32],
      ["em 1,5 minutos me manda headset", 90],
      ["daqui 2 minutos me manda headset", 120],
      ["daqui a um minuto me manda headset", 60],
      ["em até 2 minutos me manda headset", 120],
      ["após 2 minutos me manda headset", 120],
      ["daqui há 2 minutos me manda headset", 120],
      ["daqui a uma semana me manda headset", 604_800],
    ];
    for (const [message, seconds] of cases) {
      const decision = decideMentorFollowUpChat({ ...base, message });
      expect(decision, message).toMatchObject({
        action: "schedule",
        at: NOW + seconds * 1_000,
        literalText: "headset",
      });
    }
  });

  it("hora do dia continua hora do dia, nunca duração", () => {
    const noite = decideMentorFollowUpChat({
      ...base,
      message: "me manda headset hoje às 22h",
    });
    expect(noite).toMatchObject({
      action: "schedule",
      at: NOW + 47 * 60_000,
      literalText: "headset",
    });
    const relogio = decideMentorFollowUpChat({
      ...base,
      message: "me manda headset às 22:00",
    });
    expect(relogio).toMatchObject({
      action: "schedule",
      at: NOW + 47 * 60_000,
      literalText: "headset",
    });
    const amanha = decideMentorFollowUpChat({
      ...base,
      message: "me manda headset amanhã às 8h",
    });
    expect(amanha).toMatchObject({ action: "schedule", literalText: "headset" });
    if (amanha.action === "schedule") {
      expect(amanha.reply).toContain("amanhã às 08h");
    }
    // Número sem unidade depois de "daqui a" não vira hora: pergunta.
    const semUnidade = decideMentorFollowUpChat({
      ...base,
      message: "daqui a 20 me manda headset",
    });
    expect(semUnidade).toMatchObject({ action: "reply", reason: "sem_hora" });
  });

  it("bateria de anáfora: verbo, objeto e posição variam, antecedente é o mesmo", () => {
    const cases = [
      "repete isso em 20 segundos",
      "manda de novo em 20 segundos",
      "me manda a mesma frase em 20 segundos",
      "repete a última em 20 segundos",
      "me manda isso de novo em 20 segundos",
      "fala novamente daqui a 20 segundos",
      "repete a frase em 20 segundos",
      "manda a frase de novo em 20 segundos",
      "fala isso outra vez daqui a 20 segundos",
      "me envia a mesma mensagem em 20 segundos",
      "repete a última mensagem em 20 segundos",
      "quero ouvir isso de novo em 20 segundos",
      "quero a mesma frase em 20 segundos",
      "outra vez daqui a 20 segundos",
      "de novo em 20 segundos",
      "me repete isso em 20 segundos",
      "pode repetir isso em 20 segundos?",
      "manda o mesmo texto em 20 segundos",
      "repete o que você disse em 20 segundos",
      "manda o que você falou de novo em 20 segundos",
      "manda ela de novo em 20 segundos",
      "essa frase de novo em 20 segundos, me manda",
      "isso em 20 segundos",
    ];
    for (const message of cases) {
      expect(isAnaphoricRepeatRequest(message), message).toBe(true);
      const decision = decideMentorFollowUpChat({
        ...base,
        previousMessages: headsetAntes,
        message,
      });
      expect(decision, message).toMatchObject({
        action: "schedule",
        at: NOW + 20_000,
        literalText: "headset",
      });
    }
  });

  it("antecedente: última fala do Mentor, ack com literal, e pergunta sem clareza", () => {
    const ultimaVence = decideMentorFollowUpChat({
      ...base,
      previousMessages: [
        { role: "assistant", content: "headset" },
        { role: "user", content: "e aí?" },
        { role: "assistant", content: "bora revisar" },
      ],
      message: "repete isso em 20 segundos",
    });
    expect(ultimaVence).toMatchObject({ literalText: "bora revisar" });

    const doAck = decideMentorFollowUpChat({
      ...base,
      previousMessages: [
        {
          role: "assistant",
          kind: "follow_up_ack",
          content:
            "Combinado: daqui a 20 segundos eu te mando exatamente: headset.",
        },
      ],
      message: "manda de novo em 20 segundos",
    });
    expect(doAck).toMatchObject({ literalText: "headset" });

    for (const previousMessages of [
      [],
      [{ role: "user", content: "headset" }],
      [
        {
          role: "assistant",
          kind: "follow_up_ack",
          content: "Combinado: eu te respondo daqui a 10 minutos.",
        },
      ],
    ]) {
      const decision = decideMentorFollowUpChat({
        ...base,
        previousMessages,
        message: "daqui 2 minutos me mande essa frase novamente",
      });
      expect(decision).toMatchObject({
        action: "reply",
        reason: "sem_antecedente",
      });
    }

    const ambiguo = decideMentorFollowUpChat({
      ...base,
      previousMessages: [
        { role: "assistant", content: "explicação longa ".repeat(60) },
      ],
      message: "repete essa frase em 20 segundos",
    });
    expect(ambiguo).toMatchObject({
      action: "reply",
      reason: "antecedente_ambiguo",
    });
  });

  it("sem hora repete já; futuro vago pergunta a hora sem agendar", () => {
    for (const message of [
      "repete isso",
      "me manda essa frase novamente",
      "manda de novo",
    ]) {
      const decision = decideMentorFollowUpChat({
        ...base,
        previousMessages: headsetAntes,
        message,
      });
      expect(decision, message).toMatchObject({
        action: "reply",
        reason: "repeticao_imediata",
        reply: "headset",
      });
    }
    for (const message of ["repete isso depois", "manda isso mais tarde"]) {
      const decision = decideMentorFollowUpChat({
        ...base,
        previousMessages: headsetAntes,
        message,
      });
      expect(decision, message).toMatchObject({
        action: "reply",
        reason: "sem_hora",
      });
    }
  });

  it("literal explícito, lembrete e assunto não viram anáfora", () => {
    const explicito = decideMentorFollowUpChat({
      ...base,
      previousMessages: headsetAntes,
      message: 'me manda "essa frase novamente" em 20 segundos',
    });
    expect(explicito).toMatchObject({ literalText: "essa frase novamente" });

    const ditadoDeNovo = decideMentorFollowUpChat({
      ...base,
      previousMessages: headsetAntes,
      message: "diz aloha de novo em 20 segundos",
    });
    expect(ditadoDeNovo).toMatchObject({ literalText: "aloha" });

    const lembrete = decideMentorFollowUpChat({
      ...base,
      previousMessages: headsetAntes,
      message: "me lembra de revisar Crase em 20 segundos",
    });
    expect(lembrete).toMatchObject({
      action: "schedule",
      reminderText: "revisar Crase",
    });

    const material = decideMentorFollowUpChat({
      ...base,
      previousMessages: headsetAntes,
      message: "me manda as questões de Crase de novo em 20 segundos",
    });
    expect(material.action).toBe("schedule");
    if (material.action === "schedule") {
      expect(material.literalText).toBeUndefined();
    }

    expect(isAnaphoricRepeatRequest("o que significa 'repete isso'?")).toBe(
      false,
    );
    expect(
      decideMentorFollowUpChat({
        ...base,
        previousMessages: headsetAntes,
        message: "repete a explicação de crase em 20 segundos",
      }).action,
    ).toBe("none");
    expect(extractLiteralPayload("daqui 2 minutos me mande essa frase novamente")).toBeNull();
  });

  it("literal entre aspas em qualquer posição natural, e sem aspas com verbo de fala", () => {
    const cases = [
      "em 20 segundos, diz 'headset'",
      "diz 'headset' em 20 segundos",
      "'headset' em 20 segundos, por favor",
      "'headset' daqui a 20 segundos",
      'pode me enviar "headset" daqui a 20 segundos?',
      'quero que você me mande "headset" daqui a 20 segundos',
      'quero receber "headset" em 20 segundos',
      "escreve headset daqui a 20 segundos",
      "fala headset em 20 segundos",
      "digita headset em 20 segundos",
      "me responde só headset em 20 segundos",
      "manda exatamente headset em 20 segundos",
      "manda a palavra headset em 20 segundos",
      "manda pra mim headset em 20 segundos",
      "daqui a 20 segundos me fala headset",
    ];
    for (const message of cases) {
      const decision = decideMentorFollowUpChat({ ...base, message });
      expect(decision, message).toMatchObject({
        action: "schedule",
        at: NOW + 20_000,
        literalText: "headset",
      });
    }
    // Assunto entre aspas continua assunto, não literal.
    const assunto = decideMentorFollowUpChat({
      ...base,
      message: "me responde em 20 segundos sobre 'crase'",
    });
    expect(assunto.action).toBe("schedule");
    if (assunto.action === "schedule") {
      expect(assunto.literalText).toBeUndefined();
    }
  });
});

describe("(4, 5, 6 e pequenos) marcas no código e no nativo", () => {
  it("tick de 5 min em primeiro plano e disparo no horário exato", () => {
    const boot = read("client/src/components/MentorBeatBoot.tsx");
    expect(boot).toContain("MENTOR_PROACTIVE_FOREGROUND_MS = 5 * 60_000");
    expect(boot).toContain("followUpDispatch");
    expect(boot).toContain("setInterval");
    expect(boot).toContain("setTimeout");
    expect(boot).toContain("document.visibilityState");
  });

  it("a tela recarrega sozinha e avisa quando falta a chave", () => {
    const tab = read("client/src/pages/MentorTab.tsx");
    expect(tab).toContain("refetchInterval: 15_000");
    expect(tab).toContain("Cadastre sua chave de IA no Perfil");
  });

  it("Android: filas separadas, cada reescrita cancela só a própria fila", () => {
    const java = read(
      "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
    );
    // Composição: semana proativa e follow-ups em chaves separadas, para
    // reagendar uma nunca apagar a outra.
    expect(java).toContain('KEY_FOLLOWUP_ITEMS = "followUpItems"');
    expect(java).toContain("scheduleFollowUps");
    const scheduleFn = java.slice(
      java.indexOf("private static int scheduleInto("),
      java.indexOf("static boolean cancelFollowUp("),
    );
    const cancelAt = scheduleFn.indexOf("cancelStored(context, key);");
    const setAt = scheduleFn.indexOf("setAlarm(");
    expect(cancelAt).toBeGreaterThan(-1);
    expect(setAt).toBeGreaterThan(-1);
    expect(cancelAt).toBeLessThan(setAt);
    // Boot/package-replaced reagenda as duas filas.
    const boot = read(
      "android/app/src/main/java/com/soe/estudos/MentorBootReceiver.java",
    );
    expect(boot).toContain("ACTION_MY_PACKAGE_REPLACED");
    expect(java).toContain("storedFollowUpItems(context)");
  });

  it("Android: follow-up em canal audível novo, recado no silencioso", () => {
    const java = read(
      "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
    );
    expect(java).toContain('CHANNEL_FOLLOWUP_ID = "soe_mentor_followup"');
    expect(java).toContain("IMPORTANCE_HIGH");
    expect(java).toContain('CHANNEL_ID = "soe_mentor"');
    expect(java).toContain("IMPORTANCE_LOW");
    expect(java).toContain("setSilent(!followUp)");
  });

  it("prompt manda dizer a hora e não prometer depois sem hora", () => {
    for (const file of [
      "server/mentorRouter.ts",
      "client/src/lib/localDb.ts",
    ]) {
      const src = read(file);
      expect(src).toContain("mentorClockLine(chatNow, chatTz)");
      expect(src).toContain("mentorHistoryLine(");
      expect(src).toContain("REGRA DE TEMPO E COMPROMISSO");
    }
  });
});

// ─── integração servidor + celular ──────────────────────────────────────────

const DB_NAME = "SOE_Local";
const STORES = {
  users: "id, openId",
  disciplines: "id, userId",
  topics: "id, userId, disciplineId, [userId+disciplineId]",
  revisions: "id, userId, topicId, scheduledDate",
  mockExams: "id, userId",
  notes: "id, userId, disciplineId, topicId",
  questionErrors: "id, userId, topicId, disciplineId",
  flashcards: "id, userId, disciplineId, topicId",
  tecSnapshots: "id, userId, importedAt",
  extraCollections: "key",
  counters: "key",
  subjectiveAnswers: "++id, userId, revisionId, topicId, banca, createdAt",
  conceptConfusions: "id, userId, disciplineId, lastDetectedAt",
  essays: "++id, userId, disciplineId, topicId, status, createdAt",
  learningDocs: "id, userId",
  mentorThread: "id, userId",
  mentorMessage: "id, userId, threadId",
  mentorFact: "id, userId, kind, key",
  mentorAgenda: "id, userId, messageId, at",
  mentorTurn: "id, userId, at",
  aiKeyStat: "id, userId, provider, model",
  mentorOpportunity: "id, userId, key, state, validUntil",
  studentFact: "id, userId, scope, subjectId, window, key",
  mentorFinding: "id, userId, shapeKey, instanceKey, state, relation",
} as const;

let local: typeof import("../client/src/lib/localDb");
let followUpLocal: typeof import("../client/src/lib/mentorFollowUpLocal");
let dir = "";
let userId = 0;

async function withDb<T>(fn: (db: Dexie) => Promise<T>): Promise<T> {
  const db = new Dexie(DB_NAME);
  db.version(13).stores(STORES);
  await db.open();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

async function seedServer() {
  await storage.upsertUser({ openId: "aluno-proatividade", name: "Aluna" });
  userId = (await storage.getUserByOpenId("aluno-proatividade"))!.id;
  const today = localDayISO(new Date(NOW));
  await storage.updateUserSettings(userId, {
    theme: "dark",
    studyStreak: {
      current: 2,
      best: 9,
      // 3 dias sem estudar no relógio do teste
      lastStudyDate: addLocalDays(localDayISO(), -3),
    },
    dailyGoalMinutes: 60,
    exams: [],
  } as any);
  const { id: disciplineId } = await storage.createDiscipline({
    userId,
    name: "Raciocínio Lógico",
    color: "#111111",
    weight: 1,
  });
  const { id: topicId } = await storage.createTopic({
    userId,
    disciplineId,
    name: "Análise Combinatória",
    studyDate: addLocalDays(localDayISO(), -10),
    notes: null,
  });
  await storage.createRevisions([
    {
      userId,
      topicId,
      revisionNumber: 1,
      scheduledDate: addLocalDays(localDayISO(), -1),
      type: "revision",
    } as any,
  ]);
  return { today };
}

async function resetLocal() {
  await withDb(async (db) => {
    await Promise.all(
      Object.keys(STORES).map((table) => db.table(table).clear()),
    );
  });
  const iso = new Date(NOW).toISOString();
  await withDb(async (db) => {
    await db.table("users").put({
      id: 1,
      openId: "aluno-proatividade",
      name: "Aluna",
      email: null,
      settings: {
        theme: "dark",
        studyStreak: {
          current: 2,
          best: 9,
          lastStudyDate: addLocalDays(localDayISO(), -3),
        },
        dailyGoalMinutes: 60,
        exams: [],
      },
      createdAt: iso,
      updatedAt: iso,
    });
    await db.table("disciplines").put({
      id: 1,
      userId: 1,
      name: "Raciocínio Lógico",
      color: "#111111",
      weight: 1,
      order: 1,
      studyTimeSeconds: 0,
      createdAt: iso,
      updatedAt: iso,
    });
    await db.table("topics").put({
      id: 1,
      userId: 1,
      disciplineId: 1,
      name: "Análise Combinatória",
      order: 1,
      studyDate: addLocalDays(localDayISO(), -10),
      notes: null,
      studyTimeSeconds: 0,
      performance: {
        questionsResolved: 12,
        accuracy: 50,
        correctCount: 6,
        errorCount: 6,
        history: [],
      },
      createdAt: iso,
      updatedAt: iso,
    });
    await db.table("revisions").put({
      id: 1,
      userId: 1,
      topicId: 1,
      scheduledDate: addLocalDays(localDayISO(), -1),
      type: "revision",
      revisionNumber: 1,
      completed: false,
      ignored: false,
      completedAt: null,
      createdAt: iso,
      updatedAt: iso,
    });
    await db.table("counters").bulkPut([
      { key: "disciplines", value: 1 },
      { key: "topics", value: 1 },
      { key: "revisions", value: 1 },
    ]);
  });
}

beforeAll(async () => {
  await Dexie.delete(DB_NAME);
  local = await import("../client/src/lib/localDb");
  followUpLocal = await import("../client/src/lib/mentorFollowUpLocal");
});

beforeEach(async () => {
  captured.length = 0;
  vi.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-proat-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await seedServer();
  await resetLocal();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  await Dexie.delete("SOE_Local");
});

describe("(1 e 2) chat servidor: relógio, só visível e sem repetir a fala", () => {
  it("prompt leva o relógio, a hora das linhas e ignora recado futuro", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "user",
      content: "mensagem antiga do aluno",
      createdAt: new Date(NOW - 5 * 60_000).toISOString(),
    });
    const visible = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "RESPOSTA_VISIVEL de ontem",
      createdAt: new Date(NOW - 4 * 60_000).toISOString(),
    });
    const future = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "RECADO_FUTURO_ESCONDIDO",
      kind: "oportunidade",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(Date.now() + 3_600_000).toISOString(),
        messageId: future.id,
        title: "Mentor SOE",
        body: "corpo",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await caller.mentor.chat({
      message: "que horas são?",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    const prompt = captured[0];
    expect(prompt).toContain("agora: ");
    expect(prompt).toContain("fuso ");
    expect(prompt).toContain("RESPOSTA_VISIVEL de ontem");
    // Toda linha do histórico leva a hora da mensagem entre colchetes.
    expect(prompt).toMatch(
      /\[\d{2}\/\d{2} \d{2}:\d{2}\] Aluno: mensagem antiga do aluno/,
    );
    expect(prompt).toMatch(
      /\[\d{2}\/\d{2} \d{2}:\d{2}\] Mentor: RESPOSTA_VISIVEL de ontem/,
    );
    expect(prompt).not.toContain("RECADO_FUTURO_ESCONDIDO");
    // A fala atual não é repetida no transcript.
    expect(prompt.match(/Aluno: que horas são\?/g)?.length).toBe(1);
    expect(visible.id).toBeLessThan(future.id);
  });

  it("previousRecado nunca pega recado não visto", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "recado visível de ontem",
      kind: "oportunidade",
    });
    const future = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "RECADO_FUTURO",
      kind: "oportunidade",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(Date.now() + 3_600_000).toISOString(),
        messageId: future.id,
        title: "Mentor SOE",
        body: "corpo",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await caller.mentor.chat({
      message: "não entendi aquilo",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    const facts = await storage.listMentorFacts(userId);
    expect(
      facts.some((fact) =>
        String((fact as any).key || "").includes(String(future.id)),
      ),
    ).toBe(false);
  });

  it("R1: recado com at vencido e agenda pending fica invisível na tela, no prompt e no previousRecado até despachar", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "recado visível de ontem",
      kind: "oportunidade",
      createdAt: new Date(NOW - 7_200_000).toISOString(),
    });
    const expired = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Você tem 1 revisão pendente para hoje.",
      kind: "oportunidade",
    });
    // Cenário exato do QA: at já vencido, agenda ainda pending (não despachado).
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(Date.now() - 60_000).toISOString(),
        messageId: expired.id,
        title: "Mentor SOE",
        body: "corpo",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    // Abertura: a tela não mostra o recado pendente.
    const shown = await caller.mentor.threadMessages({
      threadId: thread.id,
      limit: 50,
    });
    expect(shown.some((m: any) => m.id === expired.id)).toBe(false);
    expect(
      shown.some(
        (m: any) => m.content === "Você tem 1 revisão pendente para hoje.",
      ),
    ).toBe(false);
    // Chat: não entra no prompt nem vira previousRecado.
    await caller.mentor.chat({
      message: "não entendi aquilo",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(captured[0]).not.toContain("Você tem 1 revisão pendente para hoje.");
    let facts = await storage.listMentorFacts(userId);
    expect(
      facts.some((f: any) => String(f.key || "").includes(String(expired.id))),
    ).toBe(false);
    // Só depois de despachado com sucesso é que aparece.
    const dispatched = await caller.mentor.followUpDispatch({
      now: Date.now(),
    });
    expect(dispatched.delivered).toBe(1);
    const after = await caller.mentor.threadMessages({
      threadId: thread.id,
      limit: 50,
    });
    const delivered = after.find(
      (m: any) => m.content === "Você tem 1 revisão pendente para hoje.",
    );
    expect(delivered).toBeTruthy();
    expect(delivered!.id).not.toBe(expired.id);
  });

  it("sem chave de IA avisa em vez de não fazer nada", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message: "oi",
      history: [],
      apiKey: "",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toContain("Cadastre sua chave de IA no Perfil");
    expect(captured.length).toBe(0);
  });
});

describe("(3 e 6) chat cria follow-up pela regra, sem gerar texto", () => {
  it("agenda guarda a pergunta; resposta é determinística e não chama IA", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const before = Date.now();
    const result = await caller.mentor.chat({
      message: "Me responde daqui a 10 minutos",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toMatch(
      /^Combinado: eu te respondo daqui a 10 minutos\.$/,
    );
    expect(captured.length).toBe(0);
    const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item).toBeTruthy();
    expect(item!.question).toBe("Me responde daqui a 10 minutos");
    expect(item!.messageId).toBe(0);
    expect(Date.parse(item!.at)).toBeGreaterThanOrEqual(
      before + 10 * 60_000 - 2_000,
    );
    const messages = await storage.listMentorMessagesForUser(userId, 50);
    expect(messages.some((m) => m.kind === "follow_up")).toBe(false);
  });

  it("cancelar pelo chat marca o item como cancelled com motivo", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await caller.mentor.chat({
      message: "Me responde daqui a 10 minutos",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    const result = await caller.mentor.chat({
      message: "Cancela o que te pedi",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toMatch(/Cancelei/);
    const cancelled = await storage.listMentorAgenda(userId, {
      state: "cancelled",
    });
    expect(cancelled.length).toBe(1);
    expect(cancelled[0].reason).toBe("cancelado_pelo_aluno");
  });

  it("R2: disciplina inexistente sem a palavra tópico não agenda pelo chat do servidor", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message:
        "Me responde daqui a 5 minutos com questões de Economia Doméstica",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toMatch(/Não achei esse tópico ou disciplina/);
    expect(captured.length).toBe(0);
    expect(
      (await storage.listMentorAgenda(userId, { state: "pending" })).length,
    ).toBe(0);
  });
});

describe("(5 e 6) despacho: follow-up e recado no fim da conversa", () => {
  it("follow-up vence, recalcula com números frescos e entra no fim", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const before = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "user",
      content: "fala antiga",
    });
    const [item] = await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "Me responde em 1 minuto",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    const delivered = messages.find((m) => m.kind === "follow_up");
    expect(delivered).toBeTruthy();
    expect(delivered!.id).toBeGreaterThan(before.id);
    expect(delivered!.createdAt).toBe(new Date(NOW).toISOString());
    expect(delivered!.content).toMatch(
      /revisões pendentes|dias sem estudar|acerto/,
    );
    const agenda = await storage.listMentorAgenda(userId);
    expect(agenda.find((row) => row.id === item.id)!.state).toBe("delivered");
  });

it("literal do Patrick: chat grava literalText e o despacho entrega só 'aloha'", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message:
        "oi, vamos fazer um novo teste. me mande mensagem em 1 minuto falando 'aloha'. Execute a minha ordem, só apos isso poderia estudar",
      history: [],
      apiKey: "chave-de-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 1 minuto eu te mando exatamente: aloha.",
    );
    expect(captured.length).toBe(0);
    const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("aloha");
    const dispatched = await caller.mentor.followUpDispatch({
      now: Date.parse(item!.at) + 1_000,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await storage.listMentorMessagesForUser(userId, 50);
    const delivered = messages.find((m) => m.kind === "follow_up");
    expect(delivered!.content).toBe("aloha");
  });

  it("Yousef ponta a ponta: parse, ack com conteúdo e despacho só 'Yousef'", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message: 'Me manda um "Yousef" em 1 minuto',
      history: [],
      apiKey: "chave-de-teste",
      provider: "gemini",
      platform: "android",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 1 minuto eu te mando exatamente: Yousef.",
    );
    expect(captured.length).toBe(0);
    const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("Yousef");
    const dispatched = await caller.mentor.followUpDispatch({
      now: Date.parse(item!.at) + 1_000,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await storage.listMentorMessagesForUser(userId, 50);
    const delivered = messages.find((m) => m.kind === "follow_up");
    expect(delivered!.content).toBe("Yousef");
  });

  it("anáfora do print ponta a ponta no servidor: 'headset', não 'essa frase novamente'", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "headset",
      kind: "follow_up",
    });
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message: "daqui 2 minutos me mande essa frase novamente",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 2 minutos eu te mando exatamente: headset.",
    );
    expect(captured.length).toBe(0);
    const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("headset");
    expect(item!.body).toBe("headset");
    const dispatched = await caller.mentor.followUpDispatch({
      now: Date.parse(item!.at) + 1_000,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    const delivered = messages.filter((m) => m.kind === "follow_up");
    expect(delivered[delivered.length - 1].content).toBe("headset");
  });

  it("20 segundos no servidor: ack em segundos, nextAt exato e entrega no horário", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const before = Date.now();
    const result = await caller.mentor.chat({
      message: 'me mande a msg "headset" daqui a 20 segundos',
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 20 segundos eu te mando exatamente: headset.",
    );
    const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("headset");
    const at = Date.parse(item!.at);
    expect(at).toBeGreaterThanOrEqual(before + 20_000 - 2_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 20_000);
    // Antes da hora não entrega e devolve o nextAt em escala de segundos
    // para o timer exato do cliente armar.
    const early = await caller.mentor.followUpDispatch({ now: at - 1_000 });
    expect(early.delivered).toBe(0);
    expect(early.nextAt).toBe(at);
    const dispatched = await caller.mentor.followUpDispatch({ now: at });
    expect(dispatched.delivered).toBe(1);
    const messages = await storage.listMentorMessagesForUser(userId, 50);
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe(
      "headset",
    );
  });

  it("anáfora sem antecedente no servidor pergunta e não agenda", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.chat({
      message: "daqui 2 minutos me mande essa frase novamente",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
      platform: "web",
    });
    expect(result.reply).toMatch(/Qual frase você quer que eu repita/);
    expect(
      (await storage.listMentorAgenda(userId, { state: "pending" })).length,
    ).toBe(0);
  });

  it("item antigo só com question deriva o literal no despacho", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: 'Me manda um "Yousef" em 1 minuto',
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe(
      "Yousef",
    );
  });

  it("literal com número não cai no guardião", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "me manda 'tenho 999 revisões' em 1 minuto",
        literalText: "tenho 999 revisões",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe(
      "tenho 999 revisões",
    );
  });

  it("lembrete entrega o assunto, não estatística", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "me lembra de revisar Crase daqui a 1h",
        reminderText: "revisar Crase",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe(
      "Lembrete: revisar Crase",
    );
  });

  it("follow-up com body pré-gerado entrega o texto da notificação uma vez só", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "Me responde em 1 minuto",
        body: "Você me pediu para eu te responder agora. Cheguei na hora combinada.",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const first = await caller.mentor.followUpDispatch({ now: NOW });
    expect(first.delivered).toBe(1);
    const second = await caller.mentor.followUpDispatch({ now: NOW });
    expect(second.delivered).toBe(0);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    const delivered = messages.filter((m) => m.kind === "follow_up");
    expect(delivered).toHaveLength(1);
    expect(delivered[0].content).toContain("Cheguei na hora combinada");
  });

  it("dedupe por id do item: mensagem já gravada não duplica no despacho", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const saved = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "aloha",
      kind: "follow_up",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "me manda 'aloha' em 1 minuto",
        body: "aloha",
        messageId: saved.id,
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.filter((m) => m.content === "aloha")).toHaveLength(1);
  });

  it("pausa cala follow-up com motivo pausado_ate", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        kind: "follow_up",
        question: "Me responde em 1 minuto",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    await storage.updateUserSettings(userId, {
      ...(await storage.getUserSettings(userId)),
      mentorPausedUntil: new Date(NOW + 86_400_000).toISOString(),
    } as any);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(0);
    const cancelled = await storage.listMentorAgenda(userId, {
      state: "cancelled",
    });
    expect(cancelled[0].reason).toBe("pausado_ate");
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.some((m) => m.kind === "follow_up")).toBe(false);
  });

  it("follow-up vencido há mais de 6h morre com motivo fora_da_validade", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 7 * 3_600_000).toISOString(),
        kind: "follow_up",
        question: "Me responde em 1 minuto",
        threadId: thread.id,
        title: "Mentor SOE",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(0);
    const cancelled = await storage.listMentorAgenda(userId, {
      state: "cancelled",
    });
    expect(cancelled[0].reason).toBe("fora_da_validade");
  });

  it("recado de depois entra no fim com o horário em que valeu", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const old = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "mensagem do meio da conversa",
    });
    const future = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Você tem 1 revisão pendente para hoje.",
      kind: "oportunidade",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        messageId: future.id,
        title: "Mentor SOE",
        body: "corpo",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.some((m) => m.id === future.id)).toBe(false);
    const last = messages[messages.length - 1];
    expect(last.content).toBe("Você tem 1 revisão pendente para hoje.");
    expect(last.id).toBeGreaterThan(old.id);
    expect(last.createdAt).toBe(new Date(NOW).toISOString());
    const agenda = await storage.listMentorAgenda(userId, {
      state: "delivered",
    });
    expect(agenda[0].messageId).toBe(last.id);
  });

  it("recado que não passa no guardião no disparo morre com motivo", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const future = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Você tem 98765 questões para revisar hoje.",
      kind: "oportunidade",
    });
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(NOW - 60_000).toISOString(),
        messageId: future.id,
        title: "Mentor SOE",
        body: "corpo",
      },
    ]);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const result = await caller.mentor.followUpDispatch({ now: NOW });
    expect(result.delivered).toBe(0);
    const cancelled = await storage.listMentorAgenda(userId, {
      state: "cancelled",
    });
    expect(cancelled.length).toBe(1);
    expect(cancelled[0].reason).toBeTruthy();
    const messages = await storage.listMentorMessages(userId, thread.id, 50);
    expect(messages.some((m) => m.id === future.id)).toBe(false);
  });
});

describe("(1, 2, 3 e 5) celular: mesmo relógio, mesmo filtro, mesmo despacho", () => {
  it("chat local leva relógio, ignora recado futuro e não repete a fala", async () => {
    const thread = await local.localMentorThreadEnsure({});
    await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "user",
      content: "mensagem antiga local",
      createdAt: new Date(NOW - 5 * 60_000).toISOString(),
    });
    await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "RESPOSTA_VISIVEL_LOCAL",
      createdAt: new Date(NOW - 4 * 60_000).toISOString(),
    });
    const future = await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "RECADO_FUTURO_LOCAL",
      kind: "oportunidade",
    });
    await local.localMentorAgendaSchedule({
      items: [
        {
          at: new Date(NOW + 3_600_000).toISOString(),
          messageId: future.id,
          title: "Mentor SOE",
          body: "corpo",
        },
      ],
    });
    await local.localMentorChat({
      message: "que horas são?",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    const prompt = String(
      captured.find((text) => text.includes("RELÓGIO DO ALUNO")) ?? "",
    );
    expect(prompt).toContain("agora: ");
    expect(prompt).toMatch(
      /\[\d{2}\/\d{2} \d{2}:\d{2}\] Aluno: mensagem antiga local/,
    );
    expect(prompt).toContain("RESPOSTA_VISIVEL_LOCAL");
    expect(prompt).not.toContain("RECADO_FUTURO_LOCAL");
    expect(prompt.match(/Aluno: que horas são\?/g)?.length).toBe(1);
  });

  it("chat local agenda follow-up pela regra e cancela pelo chat", async () => {
    const result = await local.localMentorChat({
      message: "Me responde daqui a 10 minutos",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    expect(result.reply).toMatch(
      /^Combinado: eu te respondo daqui a 10 minutos\.$/,
    );
    const pending = await local.localMentorAgendaList({ state: "pending" });
    expect(pending.length).toBe(1);
    expect(pending[0].kind).toBe("follow_up");
    expect(pending[0].question).toBe("Me responde daqui a 10 minutos");
    await local.localMentorChat({
      message: "Cancela o que te pedi",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    const cancelled = await local.localMentorAgendaList({ state: "cancelled" });
    expect(cancelled.length).toBe(1);
    expect(cancelled[0].reason).toBe("cancelado_pelo_aluno");
  });

  it("R1 local: recado com at vencido e agenda pending fica invisível na tela, no prompt e no previousRecado até despachar", async () => {
    const thread = await local.localMentorThreadEnsure({});
    await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "recado visível de ontem local",
      kind: "oportunidade",
      createdAt: new Date(NOW - 7_200_000).toISOString(),
    });
    const expired = await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "Você tem 1 revisão pendente para hoje.",
      kind: "oportunidade",
    });
    await local.localMentorAgendaSchedule({
      items: [
        {
          at: new Date(Date.now() - 60_000).toISOString(),
          messageId: expired.id,
          title: "Mentor SOE",
          body: "corpo",
        },
      ],
    });
    const shown = await local.localMentorVisibleMessages({
      threadId: thread.id,
      limit: 50,
    });
    expect(shown.some((m) => m.id === expired.id)).toBe(false);
    await local.localMentorChat({
      message: "não entendi aquilo",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    const prompt = String(
      captured.find((text) => text.includes("RELÓGIO DO ALUNO")) ?? "",
    );
    expect(prompt).not.toContain("Você tem 1 revisão pendente para hoje.");
    const facts = await local.localMentorFactList();
    expect(
      facts.some((f: any) => String(f.key || "").includes(String(expired.id))),
    ).toBe(false);
    const dispatched = await followUpLocal.dispatchMentorAgendaLocal({
      now: Date.now(),
    });
    expect(dispatched.delivered).toBe(1);
    const after = await local.localMentorVisibleMessages({
      threadId: thread.id,
      limit: 50,
    });
    const delivered = after.find(
      (m) => m.content === "Você tem 1 revisão pendente para hoje.",
    );
    expect(delivered).toBeTruthy();
    expect(delivered!.id).not.toBe(expired.id);
  });

  it("R2 local: disciplina inexistente sem a palavra tópico não agenda pelo chat do celular", async () => {
    const result = await local.localMentorChat({
      message:
        "Me responde daqui a 5 minutos com questões de Economia Doméstica",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    expect(result.reply).toMatch(/Não achei esse tópico ou disciplina/);
    expect(
      (await local.localMentorAgendaList({ state: "pending" })).length,
    ).toBe(0);
  });

it("literal local: chat grava literalText e o despacho entrega só 'aloha'", async () => {
    const result = await local.localMentorChat({
      message:
        "oi, vamos fazer um novo teste. me mande mensagem em 1 minuto falando 'aloha'. Execute a minha ordem, só apos isso poderia estudar",
      history: [],
      apiKey: "chave-de-teste",
      provider: "gemini",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 1 minuto eu te mando exatamente: aloha.",
    );
    const agenda = await local.localMentorAgendaList({ state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("aloha");
    const dispatched = await followUpLocal.dispatchMentorAgendaLocal({
      now: Date.parse(item!.at) + 1_000,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await local.localMentorMessagesForUser({ limit: 50 });
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe("aloha");
  });

  it("anáfora do print ponta a ponta no celular: 'headset', não 'essa frase novamente'", async () => {
    const thread = await local.localMentorThreadEnsure({});
    await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "assistant",
      content: "headset",
      kind: "follow_up",
    });
    const result = await local.localMentorChat({
      message: "daqui 2 minutos me mande essa frase novamente",
      threadId: thread.id,
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 2 minutos eu te mando exatamente: headset.",
    );
    const agenda = await local.localMentorAgendaList({ state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("headset");
    expect(item!.body).toBe("headset");
    const dispatched = await followUpLocal.dispatchMentorAgendaLocal({
      now: Date.parse(item!.at) + 1_000,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await local.localMentorMessagesForUser({ limit: 50 });
    const delivered = messages.filter((m) => m.kind === "follow_up");
    expect(delivered[delivered.length - 1].content).toBe("headset");
  });

  it("20 segundos no celular: ack em segundos, nextAt exato e entrega no horário", async () => {
    const before = Date.now();
    const result = await local.localMentorChat({
      message: 'me mande a msg "headset" daqui a 20 segundos',
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    expect(result.reply).toBe(
      "Combinado: daqui a 20 segundos eu te mando exatamente: headset.",
    );
    const agenda = await local.localMentorAgendaList({ state: "pending" });
    const item = agenda.find((row) => row.kind === "follow_up");
    expect(item!.literalText).toBe("headset");
    expect(item!.body).toBe("headset");
    const at = Date.parse(item!.at);
    expect(at).toBeGreaterThanOrEqual(before + 20_000 - 2_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 20_000);
    const early = await followUpLocal.dispatchMentorAgendaLocal({
      now: at - 1_000,
    });
    expect(early.delivered).toBe(0);
    expect(early.nextAt).toBe(at);
    const dispatched = await followUpLocal.dispatchMentorAgendaLocal({
      now: at,
    });
    expect(dispatched.delivered).toBe(1);
    const messages = await local.localMentorMessagesForUser({ limit: 50 });
    expect(messages.find((m) => m.kind === "follow_up")!.content).toBe(
      "headset",
    );
  });

  it("anáfora sem antecedente no celular pergunta e não agenda", async () => {
    const result = await local.localMentorChat({
      message: "daqui 2 minutos me mande essa frase novamente",
      history: [],
      apiKey: "chave-teste",
      provider: "gemini",
    });
    expect(result.reply).toMatch(/Qual frase você quer que eu repita/);
    expect(
      (await local.localMentorAgendaList({ state: "pending" })).length,
    ).toBe(0);
  });

  it("despacho local entrega follow-up com o mesmo texto-base do servidor", async () => {
    const thread = await local.localMentorThreadEnsure({});
    await local.localMentorMessageAppend({
      threadId: thread.id,
      role: "user",
      content: "fala antiga",
      createdAt: new Date(NOW - 7_200_000).toISOString(),
    });
    await local.localMentorAgendaSchedule({
      items: [
        {
          at: new Date(NOW - 60_000).toISOString(),
          kind: "follow_up",
          question: "Me responde em 1 minuto",
          threadId: thread.id,
          title: "Mentor SOE",
        },
      ],
    });
    const result = await followUpLocal.dispatchMentorAgendaLocal({ now: NOW });
    expect(result.delivered).toBe(1);
    const messages = await local.localMentorMessagesForUser({ limit: 50 });
    const delivered = messages.find((m) => m.kind === "follow_up");
    expect(delivered).toBeTruthy();
    expect(delivered!.createdAt).toBe(new Date(NOW).toISOString());
    expect(delivered!.content).toMatch(
      /revisões pendentes|dias sem estudar|acerto/,
    );
    // Paridade de forma: o mesmo template do servidor, com os números do snapshot.
    expect(
      delivered!.content.startsWith(
        "Você me pediu para eu te responder agora.",
      ),
    ).toBe(true);
  });

  it("fotografia local traz todayRevisions e follow-up não ocupa o plano proativo", async () => {
    const { policyData } = await local.localMentorPolicyDataFor();
    // Sem todayRevisions o guardião barrava revisão vencida com fila > 100
    // no celular (total_sem_recorte) e o fallback devolvia null.
    expect(policyData.pendingRevisions).toBeGreaterThan(0);
    expect(policyData.todayRevisions?.length).toBeGreaterThan(0);
    expect(policyData.todayRevisions?.[0].discipline).toBeTruthy();

    const thread = await local.localMentorThreadEnsure({});
    await local.localMentorAgendaSchedule({
      items: [
        {
          at: new Date(Date.now() + 10 * 60_000).toISOString(),
          kind: "follow_up",
          question: "me manda 'aloha' daqui a 10 minutos",
          literalText: "aloha",
          body: "aloha",
          threadId: thread.id,
          title: "Mentor SOE",
        },
      ],
    });
    const plan = await local.localMentorBeatPlan();
    // Lembrete pedido hoje não zera o slot proativo de hoje nem entra na
    // fila semanal (ele tem fila nativa própria).
    expect(plan.pendingToday).toBe(0);
    expect(plan.items.some((item: any) => item.kind === "follow_up")).toBe(
      false,
    );
    expect(plan.intents).toContain("revisao_vencida");
    expect(plan.slots.length).toBeGreaterThan(0);
  });
});
