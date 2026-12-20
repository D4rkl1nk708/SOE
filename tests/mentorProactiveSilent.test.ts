/** @vitest-environment node */
/**
 * F1 silenciosa no servidor: prepara, decide e grava. Zero linha em
 * mentorMessage/mentorAgenda/thread, zero IA, zero rede.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { runMentorProactiveCycle } from "../server/mentorProactive";
import { appRouter } from "../server/routers";
import { addLocalDays, localDayISO } from "@shared/localDay";

let dir = "";
let userId = 0;
let topicIds: number[] = [];
let disciplineIds: number[] = [];

/** Meio-dia local: mesmo dia dos fixtures (não há janela silenciosa). */
function atNoon(): number {
  const [year, month, day] = localDayISO().split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-f1-"));
  storage.setDataDir(dir);
  storage.resetCache();

  await storage.upsertUser({ openId: "aluno-f1", name: "Aluno F1" });
  const user = (await storage.getUserByOpenId("aluno-f1"))!;
  userId = user.id;
  const today = localDayISO();
  await storage.updateUserSettings(userId, {
    // F2: estes testes provam o mudo do 6.10.5 quando o dono desliga a flag.
    mentorOpportunityDelivery: false,
    studyStreak: {
      current: 5,
      best: 9,
      lastStudyDate: addLocalDays(today, -3),
    },
    dailyGoalMinutes: 60,
    exams: [
      {
        id: "pf",
        name: "PF Agente",
        date: addLocalDays(today, 5),
        targetScore: 70,
      },
    ],
    studySessionLog: Array.from({ length: 6 }, (_, index) => ({
      date: addLocalDays(today, -(index + 1)),
      hourStart: 21,
      durationMin: 20 + index,
      accuracy: 0.7,
      questions: 10,
      correct: 7,
    })),
  } as any);

  topicIds = [];
  disciplineIds = [];
  const names = ["Raciocínio Lógico", "Português", "Direito Constitucional"];
  for (const [index, name] of names.entries()) {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name,
      color: "#111111",
      weight: 1,
    });
    disciplineIds.push(disciplineId);
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: index === 1 ? "Crase" : `Tópico ${index + 1}`,
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    topicIds.push(topicId);
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: index === 0 ? 4 : 6,
      errorCount: index === 0 ? 8 : 5,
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
  }

  // 7 erros no tópico de Português/Crase (o gatilho de erro recorrente).
  for (let index = 0; index < 7; index += 1) {
    await storage.saveQuestionError({
      userId,
      topicId: topicIds[1],
      disciplineId: disciplineIds[1],
      statement: `Questão ${index + 1}`,
      alternatives: [
        { letter: "A", text: "a" },
        { letter: "B", text: "à" },
      ],
      correctAnswer: "B",
    } as any);
  }

  // Thread existente antes do ciclo: o ciclo não pode criar nem escrever.
  await storage.getOrCreateMentorThread(userId);
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe("runMentorProactiveCycle (F1)", () => {
  it("com a entrega desligada, audita o silêncio sem mensagem, agenda ou thread", async () => {
    const thread = await storage.getOrCreateMentorThread(userId);
    const before = await storage.listMentorMessages(userId, thread.id, 50);
    expect(before).toHaveLength(0);

    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now: atNoon(),
      origem: "abertura",
    });
    expect(result.prepared).toBeGreaterThanOrEqual(3);
    expect(result.decided).toBeGreaterThanOrEqual(3);
    expect(result.delivered).toBe(0);

    const after = await storage.listMentorMessages(userId, thread.id, 50);
    expect(after).toHaveLength(0);
    expect(await storage.listMentorAgenda(userId)).toHaveLength(0);
    // 6.10.25: um turno auditado por grupo decidido (2 grupos).
    expect(
      await storage.getMentorTurnsForLocalDay(userId, localDayISO()),
    ).toHaveLength(2);

    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows).toHaveLength(2);
    expect(rows[0].decision?.action).toBe("send");
    expect(rows[0].pushDecision).toBeNull();
    expect(rows[0].text).toBeNull();
  });

  it("com muitos candidatos, entrega todos os grupos com fato", async () => {
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: true,
    } as any);
    const at = new Date();
    at.setHours(12, 0, 0, 0);
    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now: at.getTime(),
    });
    expect(result.delivered).toBe(2);
    expect(result.prepared).toBeGreaterThanOrEqual(4);
    expect(
      result.skipped.some((row) =>
        ["disjuntor", "sem_persistencia"].includes(row.reason),
      ),
    ).toBe(false);
    const rows = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(rows).toHaveLength(2);
    expect(rows[0].decision?.action).toBe("send");
    expect(rows[0].pushDecision).toBeNull();
  });

  it("o mesmo estado não duplica item e o ciclo seguinte fala", async () => {
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: true,
    } as any);
    const now = atNoon();
    const first = await runMentorProactiveCycle(userId, {
      policyData: {},
      now,
    });
    const second = await runMentorProactiveCycle(userId, {
      policyData: {},
      now,
    });
    const rows = await storage.listMentorOpportunities(userId, { limit: 100 });
    expect(first.delivered).toBe(2);
    expect(second.delivered).toBeGreaterThanOrEqual(1);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(second.prepared).toBe(first.prepared);
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("material mudou, item antigo é cancelado na abertura seguinte", async () => {
    const now = atNoon();
    await runMentorProactiveCycle(userId, { policyData: {}, now });
    const before = await storage.listMentorOpportunities(userId, { limit: 50 });
    const revisionItem = before.find(
      (row) => row.kind === "revisao_vencendo" && row.topicId === topicIds[0],
    )!;
    expect(revisionItem.state).toBe("prepared");

    const revisions = await storage.getRevisionsByUser(userId);
    for (const revision of revisions.filter((row) => !row.completed)) {
      await storage.markRevisionCompleted(revision.id, userId, true);
    }

    await runMentorProactiveCycle(userId, { policyData: {}, now: now + 1_000 });
    const after = await storage.listMentorOpportunities(userId, { limit: 50 });
    expect(after.find((row) => row.id === revisionItem.id)?.state).toBe("moot");
  });

  it("a rota decisionList lê a decisão e clearOpportunities apaga", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const cycle = await caller.mentor.proactiveCycle({ now: atNoon() });
    expect(cycle.prepared).toBeGreaterThanOrEqual(3);
    const list = await caller.mentor.decisionList({ limit: 20 });
    expect(list.items.length).toBeGreaterThanOrEqual(1);
    expect(list.items[0].decision).toBeTruthy();
    expect(list.items[0].decision?.breakdown).toHaveProperty("urgency");
    const cleared = await caller.mentor.clearOpportunities();
    expect(cleared.removed).toBeGreaterThan(0);
  });

  it("clearOpportunities apaga só o histórico do motor", async () => {
    await runMentorProactiveCycle(userId, { policyData: {}, now: atNoon() });
    const removed = await storage.clearMentorOpportunities(userId);
    expect(removed).toBeGreaterThan(0);
    expect(
      await storage.listMentorOpportunities(userId, { limit: 10 }),
    ).toEqual([]);
  });

  it("poda respeita 30 dias e o teto de 500 linhas", async () => {
    const now = atNoon();
    const base = {
      kind: "revisao_vencendo" as const,
      state: "prepared" as const,
      createdAt: new Date(now - 40 * 86_400_000).toISOString(),
      validUntil: new Date(now + 86_400_000).toISOString(),
      urgency: 0.5,
      evidence: [
        { field: "a", label: "A", value: "1" },
        { field: "b", label: "B", value: "2" },
      ],
      prepared: {
        type: "revisao" as const,
        revisionIds: [1],
        count: 1,
        route: "/revisions" as const,
      },
    };
    for (let index = 0; index < 505; index += 1) {
      await storage.upsertMentorOpportunity(userId, {
        ...base,
        key: `k-${index}`,
        createdAt: new Date(now - index * 60_000).toISOString(),
      });
    }
    expect(
      await storage.listMentorOpportunities(userId, { limit: 600 }),
    ).toHaveLength(505);
    const removed = await storage.pruneMentorOpportunities(userId, now);
    expect(removed).toBe(5);
    expect(
      await storage.listMentorOpportunities(userId, { limit: 600 }),
    ).toHaveLength(500);
  });
});
