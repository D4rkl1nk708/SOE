/** @vitest-environment node */
/**
 * Lacunas de ligação do servidor (frente servidor):
 *  1. agenda — `updateV10Settings` aceita e persiste `mentorAgendaState`
 *     (antes o zod descartava e premissa/decisão só viviam no aparelho);
 *  2. decisão — o ciclo do servidor passa timingHistory/studentAsks reais
 *     ao plano e persiste `decisionAudit` em settings, sem texto do aluno;
 *  3. D2 — `tutorTurn` aceita `explicitContext`, ele entra no prompt campo
 *     a campo redigido pela coleira, e a auditoria volta na resposta.
 * Tudo sintético, storage temporário, zero rede/IA real.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";
import {
  mentorStudentAsksFromServerMessages,
  mentorTimingHistoryFromServer,
  runMentorProactiveCycle,
} from "../server/mentorProactive";
import { buildMentorFullContext } from "../shared/mentorContext";
import { addLocalDays, localDayISO } from "@shared/localDay";

let dir = "";
let userId = 0;

function atNoon(): number {
  const [year, month, day] = localDayISO().split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
}

const AGENDA_STATE = {
  version: 1 as const,
  assumptions: [
    {
      id: "minutos_por_dia",
      label: "Minutos por dia",
      value: 90,
      source: "corrigido pelo aluno",
    },
    {
      id: "dias_por_semana",
      label: "Dias por semana",
      value: 5,
      source: "corrigido pelo aluno",
    },
  ],
  history: [
    {
      assumptionId: "minutos_por_dia",
      from: 60,
      to: 90,
      atIso: "2026-12-22T10:00:00.000Z",
    },
  ],
  lastDecision: {
    decision: "aceito" as const,
    decidedAtIso: "2026-12-22T10:05:00.000Z",
    effectivePlan: {
      capacityMinutes: 450,
      totalAllocatedMinutes: 300,
      feasible: true,
      entries: [
        { subject: "Português", allocatedMinutes: 300, requestedMinutes: 300 },
      ],
      outsideWeek: [],
    },
  },
  decidedProposalKeys: ["proposta-sintetica-1"],
  updatedAt: "2026-12-22T10:05:00.000Z",
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-ligar-servidor-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-ligar", name: "Aluno Sintético" });
  userId = (await storage.getUserByOpenId("aluno-ligar"))!.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("1. agenda persiste no servidor", () => {
  it("updateV10Settings grava mentorAgendaState e o contexto lê a premissa", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await caller.v10.updateV10Settings({
      mentorAgendaState: AGENDA_STATE,
    } as any);

    const settings = (await storage.getUserSettings(userId)) as any;
    expect(settings.mentorAgendaState).toEqual(AGENDA_STATE);

    const context = buildMentorFullContext({
      settings,
      disciplines: [],
      topics: [],
      revisions: [],
      errors: [],
      now: atNoon(),
    } as any);
    const assumption = context.agenda?.assumptions.find(
      (row) => row.id === "minutos_por_dia",
    );
    expect(assumption?.value).toBe(90);
    expect(context.agenda?.lastDecision?.decision).toBe("aceito");
    expect(context.agenda?.decidedProposalKeys).toContain(
      "proposta-sintetica-1",
    );
  });

  it("estado fora do contrato é recusado, não descartado em silêncio", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    await expect(
      caller.v10.updateV10Settings({
        mentorAgendaState: { ...AGENDA_STATE, version: 2 },
      } as any),
    ).rejects.toThrow();
  });
});

describe("2. decisão do servidor com dado real", () => {
  it("studentAsks sai das mensagens por assunto, sem o texto do aluno", () => {
    const now = atNoon();
    const asks = mentorStudentAsksFromServerMessages({
      messages: [
        {
          role: "user",
          content: "Não entendi crase, me explica de novo?",
          createdAt: new Date(now - 86_400_000).toISOString(),
        },
        {
          role: "assistant",
          content: "Quer revisar Crase?",
          createdAt: new Date(now - 3_600_000).toISOString(),
        },
        {
          role: "user",
          content: "obrigado",
          createdAt: new Date(now - 1_800_000).toISOString(),
        },
      ],
      subjects: ["Crase", "Português"],
      now,
    });
    expect(asks).toEqual([{ at: now - 86_400_000, subject: "Crase" }]);
    expect(JSON.stringify(asks)).not.toContain("entendi");
  });

  it("timingHistory: rótulo sincronizado entra; entrega real entra sem rótulo inventado", () => {
    const now = atNoon();
    const history = mentorTimingHistoryFromServer({
      settings: {
        mentorTimingLabels: [
          {
            id: "rotulo-1",
            signalType: "erro_recorrente",
            need: "bloqueio",
            intensityBand: "media",
            deliveredAt: now - 2 * 86_400_000,
            timingLabel: "cedo",
          },
          { id: "lixo", signalType: 42 },
        ],
        // Feedback não é rótulo de timing: nada aqui vira "cedo".
        mentorProactiveFeedback: [
          { type: "thumbs_down", at: new Date(now).toISOString(), intent: "x" },
        ],
      },
      history: [
        {
          id: 7,
          signalId: "revisao_vencendo",
          offeredAt: new Date(now - 86_400_000).toISOString(),
          urgency: 0.9,
        } as any,
      ],
    });
    expect(history).toHaveLength(2);
    expect(history[0].timingLabel).toBe("cedo");
    expect(history[1]).toMatchObject({
      signalType: "revisao_vencendo",
      timingLabel: null,
      intensityBand: "forte",
    });
  });

  it("ciclo real persiste decisionAudit em settings e devolve no resultado", async () => {
    const today = localDayISO();
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: true,
      dailyGoalMinutes: 60,
      studyStreak: { current: 5, best: 9, lastStudyDate: addLocalDays(today, -3) },
      exams: [
        { id: "pf", name: "PF Agente", date: addLocalDays(today, 5), targetScore: 70 },
      ],
      studySessionLog: Array.from({ length: 6 }, (_, index) => ({
        date: addLocalDays(today, -(index + 1)),
        hourStart: 21,
        durationMin: 20 + index,
        accuracy: 0.7,
        questions: 10,
        correct: 7,
      })),
      mentorTimingLabels: [
        {
          id: "rotulo-cedo",
          signalType: "erro_recorrente",
          need: "bloqueio",
          intensityBand: "media",
          deliveredAt: atNoon() - 2 * 86_400_000,
          timingLabel: "cedo",
        },
      ],
    } as any);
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
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: 4,
      errorCount: 8,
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
    for (let index = 0; index < 7; index += 1) {
      await storage.saveQuestionError({
        userId,
        topicId,
        disciplineId,
        statement: `Questão sintética ${index + 1}`,
        alternatives: [
          { letter: "A", text: "a" },
          { letter: "B", text: "à" },
        ],
        correctAnswer: "B",
      } as any);
    }
    // Pedido real do aluno sobre o assunto, antes de qualquer entrega:
    // o recall B3 tem que enxergar o episódio perdido.
    await storage.appendMentorMessage(userId, {
      role: "user",
      content: "Não entendi Crase, me explica?",
      kind: "chat",
      createdAt: new Date(atNoon() - 86_400_000).toISOString(),
    } as any);

    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now: atNoon(),
      origem: "abertura",
    });
    expect(result.decisionAudit).toBeTruthy();
    expect(result.decisionAudit!.trail.length).toBeGreaterThan(0);
    expect(result.decisionAudit!.missedOpportunity.missedSubjects).toContain(
      "Crase",
    );

    const settings = (await storage.getUserSettings(userId)) as any;
    expect(settings.mentorDecisionAudits).toHaveLength(1);
    expect(settings.mentorDecisionAudits[0].at).toBe(result.decisionAudit!.at);
    expect(settings.mentorDecisionAudits[0].trail).toEqual(
      result.decisionAudit!.trail,
    );
    // Sem texto do aluno na auditoria persistida.
    expect(JSON.stringify(settings.mentorDecisionAudits)).not.toContain(
      "Não entendi",
    );
  });
});
