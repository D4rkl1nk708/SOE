import { describe, expect, it } from "vitest";
import { buildStudyHistory } from "../shared/studyHistory";
import {
  buildRevisionScreen,
  REVISION_PAGE_SIZE,
} from "../shared/revisionScreen";
import { studyMinutesOn } from "../shared/studyMinutes";
import { mockExamScore } from "../shared/mockExamStats";
import { decideMentorFollowUpChat } from "../shared/mentorFollowUp";
import { smartMergeDatabases } from "../shared/merge";
import { mergeBaseAttempts } from "../client/src/components/question-bank/bankApi";

const topic = { id: 1, disciplineId: 1, name: "Redes" };
const discipline = { id: 1, name: "Tecnologia da Informação" };
const revisions = Array.from({ length: 21800 }, (_, i) => ({
  id: i + 1,
  topicId: 1,
  scheduledDate: "2026-12-20",
  type: "revision" as const,
  completed: i < 10,
  ignored: false,
  revisionNumber: i + 1,
}));

describe("consolidação da base", () => {
  it("pagina o histórico e preserva o total de atividades", () => {
    const page = buildStudyHistory(revisions, [topic], [discipline], {
      limit: 50,
      offset: 50,
    });
    expect(page.revisions).toHaveLength(50);
    expect(page.revisions[0].id).toBe(51);
    expect(page.totals).toMatchObject({
      total: 21800,
      completed: 10,
      pending: 21790,
    });
    expect(page.hasMore).toBe(true);
  });

  it("retorna páginas da fila e os totais separados dos itens", () => {
    const screen = buildRevisionScreen(
      revisions,
      [topic],
      [discipline],
      {},
      {
        now: new Date(2026, 11, 23, 12),
        pages: {
          scheduled: 0,
          overdue: 1,
          completed: 0,
          ignored: 0,
          queue: 0,
          waiting: 0,
        },
      },
    );
    expect(screen.groups.overdue).toHaveLength(REVISION_PAGE_SIZE);
    expect(screen.groups.overdue[0].id).toBe(26);
    expect(screen.totals).toMatchObject({
      overdue: 21790,
      completed: 10,
      dueTopics: 1,
    });
  });

  it("distingue reenvio confirmado de outra resposta igual", () => {
    const row = {
      questionId: "q",
      at: "2026-12-23T13:00:00Z",
      correct: true,
      chosenAnswer: "A",
      banca: "FGV",
      disciplina: "TI",
    };
    expect(
      mergeBaseAttempts(
        [{ ...row, attemptId: "base-original" }],
        [
          { ...row, attemptId: "base-original" },
          { ...row, attemptId: "base-repetida" },
        ],
      ).map((item) => item.attemptId),
    ).toEqual(["base-original", "base-repetida"]);
  });

  it("desconta apenas erros C/E quando a regra da prova pede", () => {
    const mixed = { correct: 1, wrong: 2, mode: "cebraspe" };
    expect(
      mockExamScore({
        ...mixed,
        bankScoring: { negativeMarking: true, wrongCertoErrado: 1 },
      }),
    ).toBe(0);
    expect(
      mockExamScore({
        ...mixed,
        bankScoring: { negativeMarking: false, wrongCertoErrado: 1 },
      }),
    ).toBe(1);
    expect(mockExamScore(mixed)).toBe(-1);
  });

  it("conta sessões do dia local, inclusive após a meia-noite UTC", () => {
    const endedAt = new Date(2026, 11, 23, 23, 30).toISOString();
    expect(
      studyMinutesOn(
        [
          { date: "2026-12-22", durationMin: 100 },
          { date: "2026-12-24", endedAt, durationMin: 45 },
          { date: "2026-12-23", durationMin: 15 },
        ],
        "2026-12-23",
      ),
    ).toBe(60);
  });

  it("preserva o destino da cópia configurado neste aparelho", () => {
    const db = (settings: Record<string, unknown>) => ({
      users: [{ id: 1, settings }],
      topics: [],
      disciplines: [],
      revisions: [],
      counters: {},
    });
    const remote = db({
      autoBackupDir: "https://example.invalid/backup",
      autoBackupEnabled: true,
    });
    expect(smartMergeDatabases(db({}), remote).users[0].settings).toMatchObject(
      { autoBackupEnabled: false },
    );
    expect(
      smartMergeDatabases(
        db({ autoBackupDir: "/backup-local", autoBackupEnabled: true }),
        remote,
      ).users[0].settings,
    ).toMatchObject({
      autoBackupDir: "/backup-local",
      autoBackupEnabled: true,
    });
  });
});

describe("agenda do Mentor", () => {
  const now = Date.parse("2026-12-23T13:00:00Z");
  const chat = (message: string) =>
    decideMentorFollowUpChat({
      message,
      now,
      pendingToday: 0,
      timeZone: "America/Sao_Paulo",
    });

  it("mantém dia da semana, data explícita e assunto do lembrete", () => {
    expect(
      chat("Me lembra sexta-feira às 14h de revisar crase."),
    ).toMatchObject({
      action: "schedule",
      schedules: [
        {
          at: Date.parse("2026-12-25T17:00:00Z"),
          reminderText: "revisar crase",
        },
      ],
    });
    expect(chat("Me lembra dia 27/12 às 14h de revisar crase.")).toMatchObject({
      action: "schedule",
      schedules: [
        {
          at: Date.parse("2026-12-27T17:00:00Z"),
          reminderText: "revisar crase",
        },
      ],
    });
  });

  it("herda o mesmo lembrete quando a pessoa pede dois horários", () => {
    expect(
      chat("Me lembra de revisar crase em 20 min e em 45 min."),
    ).toMatchObject({
      action: "schedule",
      schedules: [
        { at: now + 20 * 60000, reminderText: "revisar crase" },
        { at: now + 45 * 60000, reminderText: "revisar crase" },
      ],
    });
  });

  it("mantém descrições de terceiros e tempos de outro assunto fora da agenda", () => {
    expect(
      chat("Minha irmã me lembra de revisar crase em 20 minutos.").action,
    ).toBe("none");
    expect(
      chat("Eu tenho aula em 20 minutos, me lembra minha meta de hoje."),
    ).toMatchObject({ action: "reply", reason: "sem_hora" });
  });
});
