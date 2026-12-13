/** @vitest-environment node */
/**
 * Caminho de auditoria do Mentor: "por que ele calou neste dia?".
 *
 * A prova principal é de contrato: o `measurements` gravado no turno precisa
 * chegar até a contagem por sinal. Se o campo sumir do turno, este teste cai.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { MentorMeasureDemand } from "@shared/mentorMeasurement";
import * as storage from "../server/jsonStorage";
import { readMentorAuditDay } from "../server/mentorAudit";
import { loadMentorAuditBase } from "../server/mentorAuditSource";

const DAY = "2026-12-10";

function demand(
  list: MentorMeasureDemand["list"],
  signalId: string,
  missingField: string,
): MentorMeasureDemand {
  return {
    list,
    signalId,
    family: "B",
    relation: null,
    subjectKey: "topic:7",
    subjectName: "Análise Combinatória",
    missingField,
    benefit: "Com o campo medido, dá para treinar o assunto.",
    day: DAY,
  };
}

let dir = "";
let userId = 0;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-auditoria-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-auditoria", name: "Aluno" });
  userId = (await storage.getUserByOpenId("aluno-auditoria"))!.id;
});

afterEach(() => {
  storage.closeDatabase?.();
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("auditoria dos turnos do Mentor", () => {
  it("monta o dia com sem_fato, sem_acao e dois motivos de silêncio", async () => {
    const at = new Date(2026, 11, 10, 12, 0, 0).toISOString();
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "a",
      skipReason: "sem_oportunidade",
      measurements: [
        demand("sem_fato", "limiar.accuracy.topic.7d", "accuracy"),
        demand("sem_acao", "limiar.overdue.topic.7d", "acao:revisao"),
      ],
      delivered: false,
      at,
    });
    await storage.recordMentorTurn(userId, {
      kind: "reactive",
      contextHash: "b",
      skipReason: "low_confidence",
      measurements: [
        demand("sem_fato", "limiar.accuracy.topic.7d", "accuracy"),
      ],
      delivered: false,
      at,
    });
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "c",
      delivered: true,
      at,
    });

    const audit = await readMentorAuditDay(userId, DAY);

    expect(audit).toMatchObject({
      day: DAY,
      turns: 3,
      delivered: 1,
      silent: 2,
      measurementsTurns: 2,
      skipReasons: {
        low_confidence: 1,
        sem_motivo: 1,
        sem_oportunidade: 1,
      },
      sem_fato: {
        total: 2,
        bySignal: [{ signalId: "limiar.accuracy.topic.7d", count: 2 }],
      },
      sem_acao: {
        total: 1,
        bySignal: [{ signalId: "limiar.overdue.topic.7d", count: 1 }],
      },
    });
    expect(audit.trail.sem_fato).toHaveLength(1);
    expect(audit.trail.sem_fato[0].distinctDays).toBe(1);
    expect(audit.trail.sem_acao).toHaveLength(1);
  });

  it("o campo measurements do turno chega ao caminho de auditoria", async () => {
    const at = new Date(2026, 11, 10, 12, 0, 0).toISOString();
    const measurements = [
      demand("sem_fato", "limiar.accuracy.topic.7d", "accuracy"),
    ];
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "campo",
      skipReason: "sem_fato",
      measurements,
      delivered: false,
      at,
    });

    const turns = await storage.getMentorTurnsForLocalDay(userId, DAY);
    expect(turns).toHaveLength(1);
    expect(turns[0].measurements).toEqual(measurements);

    const audit = await readMentorAuditDay(userId, DAY);
    expect(audit.measurementsTurns).toBe(1);
    expect(audit.sem_fato.total).toBe(1);
  });
  it("lê a base sem criar uploads e sem alterar arquivo", async () => {
    const at = new Date(2026, 11, 10, 12, 0, 0).toISOString();
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "somente-leitura",
      skipReason: "sem_oportunidade",
      delivered: false,
      at,
    });
    storage.writeDatabase(storage.readDatabase());
    storage.closeDatabase?.();
    fs.rmSync(path.join(dir, "uploads"), { recursive: true, force: true });

    const tree = () =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((entry) =>
          entry.isDirectory()
            ? fs
                .readdirSync(path.join(dir, entry.name))
                .map((name) => `${entry.name}/${name}`)
            : [entry.name],
        )
        .sort();
    const before = tree();
    const { db, driver } = loadMentorAuditBase(dir, "json");

    expect(driver).toBe("json");
    expect(db.users).toHaveLength(1);
    expect(db.mentorTurn).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, "uploads"))).toBe(false);
    expect(tree()).toEqual(before);
  });
});
