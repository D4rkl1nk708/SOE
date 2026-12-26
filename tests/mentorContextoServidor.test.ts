/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";

let dir = "";
let userId = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-contexto-honesto-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-contexto", name: "Aluno" });
  userId = (await storage.getUserByOpenId("aluno-contexto"))!.id;
});

afterEach(() => {
  storage.resetCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("contexto honesto no servidor", () => {
  it("concurso sem meta não ganha 70 e meta pode ser apagada", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const created = await caller.exam.upsert({
      name: "Concurso sem meta",
      date: "2027-03-01",
    });
    let exams = await caller.exam.list();
    expect(exams[0].id).toBe(created.id);
    expect(exams[0].targetScore).toBeUndefined();

    await caller.exam.upsert({
      id: created.id,
      name: "Concurso sem meta",
      date: "2027-03-01",
      targetScore: 80,
    });
    exams = await caller.exam.list();
    expect(exams[0].targetScore).toBe(80);

    await caller.exam.upsert({
      id: created.id,
      name: "Concurso sem meta",
      date: "2027-03-01",
      targetScore: null,
    });
    exams = await caller.exam.list();
    expect(exams[0].targetScore).toBeNull();
  });

  it("simulado múltipla escolha grava acertos; C/E grava líquido", async () => {
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const multiple = await caller.mockExam.create({
      name: "Múltipla",
      date: "2026-12-15",
      correct: 40,
      wrong: 8,
      blank: 2,
      totalQuestions: 50,
      status: "completed",
      mode: "multiple",
    });
    expect(multiple.score).toBe(40);
    const cebraspe = await caller.mockExam.create({
      name: "Certo/Errado",
      date: "2026-12-16",
      correct: 40,
      wrong: 10,
      blank: 0,
      totalQuestions: 50,
      status: "completed",
      mode: "cebraspe",
    });
    expect(cebraspe.score).toBe(30);
  });

  it("subjetivas do banco do servidor entram no contexto (paridade Dexie)", async () => {
    const db = storage.readDatabase() as any;
    db.subjectiveAnswers = [
      {
        id: 1,
        userId,
        topicName: "Atos administrativos",
        disciplineName: "Direito Administrativo",
        score: 7,
        createdAt: "2026-12-10T10:00:00",
      },
      {
        id: 2,
        userId: userId + 999,
        topicName: "De outro usuário",
        createdAt: "2026-12-11T10:00:00",
      },
    ];
    storage.writeDatabase(db);
    expect(await storage.getSubjectiveAnswersByUser(userId)).toHaveLength(1);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const overview = await caller.mentor.contextOverview();
    expect(overview.essays.subjective).toBe(1);
    expect(overview.essays.subjectiveRecent).toEqual(["Atos administrativos"]);
    const source = overview.sources.find(
      (row: any) => row.id === "discursivas",
    );
    expect(source?.count).toBe(1);
  });

  it("caderno inteiro entra no agregado do painel do servidor", async () => {
    const db = storage.readDatabase() as any;
    db.questionErrors = Array.from({ length: 60 }, (_, index) => ({
      id: index + 1,
      userId,
      topicId: 1,
      disciplineId: 1,
      cause: "conceito",
      createdAt: "2026-12-17T10:00:00",
    }));
    storage.writeDatabase(db);
    const caller = appRouter.createCaller({ user: { id: userId } } as any);
    const overview = await caller.mentor.contextOverview();
    expect(overview.errorNotebook).toMatchObject({
      total: 60,
      shown: 60,
      truncated: false,
    });
    const source = overview.sources.find(
      (row: any) => row.id === "caderno_erros",
    );
    expect(source?.count).toBe(60);
    expect(source?.detail).not.toContain("50 mais recentes");
  });
});
