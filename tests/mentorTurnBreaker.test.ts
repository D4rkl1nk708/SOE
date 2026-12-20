/** @vitest-environment node */
/**
 * Sem disjuntor de quantidade (ordem do dono): o campo legado do turno
 * fica falso e muitos recados no dia não viram "disjuntor" — quem cala
 * aqui é a declaração de ausência, com a razão própria dela.
 * Dia local fixo ao meio-dia.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { runMentorProactiveCycle } from "../server/mentorProactive";
import { addLocalDays } from "@shared/localDay";
import { MENTOR_DAILY_CAP_HARD } from "@shared/mentorPolicy";
import { buildDeclaredAbsenceFact } from "@shared/mentorDeclaredAbsence";

let dir = "";
let userId = 0;
const ABSENCE_SIGNAL = "limiar.days_without_study.student.day";
/** Dia local fixo: o turno não pode depender de quando a suíte roda. */
const TODAY = "2026-12-08";

function atNoon(): number {
  const [year, month, day] = TODAY.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
}

async function declareAbsence(now: number) {
  await storage.upsertMentorFacts(
    userId,
    [
      buildDeclaredAbsenceFact({
        signalId: ABSENCE_SIGNAL,
        subject: { kind: "student", id: "student" },
        now,
      }),
    ],
    now,
  );
}

async function lastTurn() {
  const turns = await storage.getMentorTurnsForLocalDay(userId, TODAY);
  return turns[turns.length - 1];
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-breaker-turn-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-breaker", name: "Aluno" });
  const user = (await storage.getUserByOpenId("aluno-breaker"))!;
  userId = user.id;
  const today = TODAY;
  await storage.updateUserSettings(userId, {
    mentorOpportunityDelivery: false,
    // Último estudo real há 4 dias: é esse sinal (days_without_study)
    // que a declaração de ausência suprime. Contador guardado não basta,
    // e criar tópico/revisão no seed é administração, não estudo.
    studySessionLog: [
      {
        date: addLocalDays(today, -4),
        hourStart: 9,
        durationMin: 30,
        accuracy: 0.7,
        startedAt: `${addLocalDays(today, -4)}T09:00:00`,
        endedAt: `${addLocalDays(today, -4)}T09:30:00`,
      },
    ],
    studyStreak: {
      current: 0,
      best: 3,
      lastStudyDate: addLocalDays(today, -4),
    },
  } as any);
  const { id: disciplineId } = await storage.createDiscipline({
    userId,
    name: "Direito",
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
      scheduledDate: today,
    } as any,
  ]);
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("sem disjuntor no turno", () => {
  it("declaração viva grava a razão própria e campo legado falso", async () => {
    const now = atNoon();
    await declareAbsence(now);
    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now,
    });
    expect(result.prepared).toBeGreaterThan(0);
    // 6.10.25: todos os grupos decidem no ciclo; a ausência declarada
    // grava a razão própria dela entre os turnos auditados.
    expect(
      result.skipped.some((row) => row.reason === "ausencia_declarada"),
    ).toBe(true);
    const turn = await lastTurn();
    expect(turn.breakerTripped).toBe(false);
  });

  it("30 entregas no dia não batem disjuntor nenhum", async () => {
    // Antes 24 entregas batiam o disjuntor; sem teto (ordem do dono) a
    // constante legada é infinita e a razão continua sendo a ausência.
    expect(MENTOR_DAILY_CAP_HARD).toBe(Number.POSITIVE_INFINITY);
    const now = atNoon();
    await declareAbsence(now);
    for (let index = 0; index < 30; index += 1) {
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `hash-${index}`,
        delivered: true,
        at: new Date(now - 30 * 60_000).toISOString(),
      });
    }

    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now,
    });
    expect(result.prepared).toBeGreaterThan(0);
    // 6.10.25: todos os grupos decidem no ciclo; a ausência declarada
    // grava a razão própria dela entre os turnos auditados.
    expect(
      result.skipped.some((row) => row.reason === "ausencia_declarada"),
    ).toBe(true);
    const turn = await lastTurn();
    expect(turn.breakerTripped).toBe(false);
  });
});
