/** @vitest-environment node */
/**
 * O fato de "já fiz por fora" é gravado em mentorFact, sobrevive a reabrir o
 * app e não aparece em studentFact. Storage JSON com dia fixo.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import * as engine from "../server/storage/engine";
import {
  activeDeclaredAbsences,
  buildDeclaredAbsenceFact,
} from "@shared/mentorDeclaredAbsence";

let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-declared-"));
  storage.setDataDir(dir);
  storage.resetCache();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("fato declarado no storage", () => {
  it("grava em mentorFact, não em studentFact, e sobrevive a reabrir", async () => {
    await storage.upsertUser({ openId: "aluno-declarado", name: "Aluno" });
    const user = (await storage.getUserByOpenId("aluno-declarado"))!;
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const input = buildDeclaredAbsenceFact({
      signalId: "limiar.days_without_study.student.day",
      subject: { kind: "student", id: "student" },
      now,
    });
    await storage.upsertMentorFacts(user.id, [input], now);

    engine.resetCache();
    storage.resetCache();

    const facts = await storage.listMentorFacts(user.id);
    expect(facts).toHaveLength(1);
    expect(facts[0].declaredAbsence).toEqual({
      signalId: "limiar.days_without_study.student.day",
      subject: { kind: "student", id: "student" },
    });
    expect(activeDeclaredAbsences(facts, now)).toHaveLength(1);
    expect(activeDeclaredAbsences(facts, now + 15 * 86_400_000)).toHaveLength(
      0,
    );
    expect(await storage.listStudentFacts(user.id)).toHaveLength(0);
  });
});
