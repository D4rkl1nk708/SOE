/** @vitest-environment node */
/**
 * Poda de turnos de auditoria: 14 dias, na camada de storage.
 *
 * Turnos antigos saem; os recentes ficam; oportunidade e turno de outro aluno
 * não são tocados. O mesmo teste roda no motor SQLite em sqliteStorage.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";

const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime();
const DAY_MS = 86_400_000;

function atDaysAgo(days: number): string {
  return new Date(NOW - days * DAY_MS).toISOString();
}

let dir = "";
let userId = 0;

async function record(userId: number, at: string, hash: string) {
  return storage.recordMentorTurn(userId, {
    kind: "proactive",
    contextHash: hash,
    skipReason: "sem_oportunidade",
    measurements: null,
    delivered: false,
    at,
  });
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-turnos-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-turnos", name: "Aluno" });
  userId = (await storage.getUserByOpenId("aluno-turnos"))!.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("poda de turnos de 14 dias", () => {
  it("remove o que é mais velho que 14 dias e mantém a borda exata", async () => {
    await storage.upsertUser({ openId: "outro-turnos", name: "Outro" });
    const other = (await storage.getUserByOpenId("outro-turnos"))!;
    await record(userId, atDaysAgo(15), "antigo");
    await record(userId, new Date(NOW - 14 * DAY_MS).toISOString(), "borda-14");
    await record(
      userId,
      new Date(NOW - 14 * DAY_MS - 1).toISOString(),
      "borda-14-menos-1ms",
    );
    await record(userId, atDaysAgo(13), "recente");
    await record(userId, atDaysAgo(0), "hoje");
    await record(other.id, atDaysAgo(15), "outro-antigo");

    await storage.upsertMentorOpportunity(userId, {
      kind: "revisao_vencendo",
      state: "prepared",
      key: "oportunidade-antiga",
      createdAt: new Date(NOW - 40 * DAY_MS).toISOString(),
      validUntil: new Date(NOW + DAY_MS).toISOString(),
      urgency: 0.5,
      evidence: [
        { field: "a", label: "A", value: "1" },
        { field: "b", label: "B", value: "2" },
      ],
      prepared: {
        type: "revisao",
        revisionIds: [1],
        count: 1,
        route: "/revisions",
      },
    });

    const removed = await storage.pruneMentorTurns(userId, NOW);
    expect(removed).toBe(2);

    const turns = await storage.listMentorTurns(userId);
    expect(turns.map((turn) => turn.contextHash).sort()).toEqual([
      "borda-14",
      "hoje",
      "recente",
    ]);
    expect(turns.some((turn) => turn.contextHash === "antigo")).toBe(false);
    expect(
      turns.some((turn) => turn.contextHash === "borda-14-menos-1ms"),
    ).toBe(false);

    // Outro aluno não é podado pela chamada do primeiro.
    const otherTurns = await storage.listMentorTurns(other.id);
    expect(otherTurns).toHaveLength(1);
    expect(otherTurns[0].contextHash).toBe("outro-antigo");

    // A poda de turnos não encosta na trilha de oportunidades.
    const opportunities = await storage.listMentorOpportunities(userId, {
      limit: 10,
    });
    expect(opportunities).toHaveLength(1);
    expect(opportunities[0].key).toBe("oportunidade-antiga");
  });
});
