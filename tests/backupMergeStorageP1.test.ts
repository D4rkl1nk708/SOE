/** @vitest-environment node */
/**
 * Regressão P1 backup/merge/export/storage (fixtures sintéticas).
 *
 * 2. smartMergeDatabases descartava coleções (mentorOpportunity,
 *    studentFact, mentorFinding, aiKeyStat, extraCollections e
 *    desconhecidas) e contadores; counters.mentorMessage virava o
 *    comprimento mesmo com maxId maior (colisão no próximo insert).
 * 3. exportDatabaseForUser vazava coleções sem filtro via `...db`.
 * 4. SQLite não persistia conceptConfusions/mentorSessions/
 *    extraCollections e ids duplicados/sem id colapsavam em silêncio.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { smartMergeDatabases } from "../shared/merge";
import { DATABASE_ARRAY_COLLECTIONS } from "../shared/databaseCollections";
import * as storage from "../server/jsonStorage";

const ISO = "2026-01-01T00:00:00.000Z";

function syntheticDb(overrides: Record<string, any> = {}): any {
  return {
    users: [
      {
        id: 1,
        openId: "aluno-sintetico",
        name: "Aluno Sintético",
        email: "sintetico@example.invalid",
        loginMethod: "local",
        role: "admin",
        settings: { theme: "light", exams: [] },
        createdAt: ISO,
        updatedAt: ISO,
        lastSignedIn: ISO,
      },
    ],
    disciplines: [
      {
        id: 1,
        userId: 1,
        name: "Disciplina Sintética",
        color: "#111111",
        weight: 1,
        order: 1,
        studyTimeSeconds: 0,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    topics: [
      {
        id: 10,
        userId: 1,
        disciplineId: 1,
        name: "Tópico Sintético",
        order: 1,
        studyDate: ISO,
        notes: null,
        studyTimeSeconds: 0,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    revisions: [],
    mockExams: [],
    notes: [],
    flashcards: [],
    questionErrors: [],
    essays: [],
    browserSnapshots: [],
    questionAttempts: [],
    mentorThread: [{ id: 1, userId: 1, title: "Mentor", createdAt: ISO }],
    mentorMessage: [
      {
        id: 500,
        userId: 1,
        threadId: 1,
        role: "assistant",
        content: "mensagem sintética",
        createdAt: ISO,
      },
    ],
    mentorFact: [],
    mentorAgenda: [],
    mentorTurn: [],
    mentorOpportunity: [
      {
        id: 7,
        userId: 1,
        key: "sintetico|10|2026-01-01",
        kind: "revisao_vencida",
        state: "offered",
        createdAt: ISO,
        validUntil: ISO,
        urgency: 1,
        evidence: [],
        prepared: {},
      },
    ],
    studentFact: [
      {
        id: 3,
        userId: 1,
        key: "accuracy",
        scope: "topic",
        subjectId: 10,
        window: "30d",
        value: 80,
        observedAt: ISO,
        computedAt: ISO,
      },
    ],
    mentorFinding: [
      {
        id: 4,
        userId: 1,
        shapeKey: "forma-sintetica",
        instanceKey: "instancia-sintetica",
        state: "discovered",
        firstSeenAt: ISO,
        lastSeenAt: ISO,
        timesSeen: 2,
      },
    ],
    aiKeyStat: [
      {
        id: "fp-sintetico|provedor|modelo",
        userId: 1,
        fingerprint: "fp-sintetico",
        provider: "provedor",
        model: "modelo",
        day: "2026-01-01",
        uses: 2,
        failures: 0,
        cooldownUntil: null,
        cooldownReason: null,
        lastUsedAt: 1000,
        updatedAt: 1000,
      },
    ],
    mentorSessions: [
      { id: "sessao-sintetica", userId: 1, messages: [{ role: "user" }] },
    ],
    subjectiveAnswers: [],
    conceptConfusions: [
      {
        id: 9,
        userId: 1,
        conceptA: "Conceito A",
        conceptB: "Conceito B",
        explanation: "diferença sintética",
        count: 1,
        lastDetectedAt: ISO,
      },
    ],
    extraCollections: [{ key: "extra-sintetico", data: { valor: 1 } }],
    cadernosBrowser: { 1: [{ cadernoId: "cad-1", topicsCount: 3 }] },
    counters: { mentorMessage: 900, mentorOpportunity: 7 },
    ...overrides,
  };
}

describe("smartMergeDatabases preserva coleções e contadores", () => {
  it("mantém todas as coleções dos dois lados e counter=max(counter,maxId,len)", () => {
    const a = syntheticDb();
    const b = syntheticDb({
      users: [{ ...syntheticDb().users[0], id: 2 }],
      mentorMessage: [
        {
          id: 500,
          userId: 2,
          threadId: 1,
          role: "user",
          content: "outra mensagem sintética",
          createdAt: "2026-01-02T00:00:00.000Z",
        },
      ],
      mentorOpportunity: [
        {
          ...syntheticDb().mentorOpportunity[0],
          id: 7,
          key: "sintetico|10|2026-01-02",
          createdAt: "2026-01-02T00:00:00.000Z",
        },
        {
          // Mesma chave natural da de A, mais recente: vence sem duplicar.
          ...syntheticDb().mentorOpportunity[0],
          state: "accepted",
          offeredAt: "2026-01-03T00:00:00.000Z",
        },
      ],
      studentFact: [
        {
          ...syntheticDb().studentFact[0],
          id: 3,
          value: 90,
          computedAt: "2026-01-05T00:00:00.000Z",
        },
        { ...syntheticDb().studentFact[0], id: 8, key: "volume", value: 12 },
      ],
      mentorFinding: [
        {
          ...syntheticDb().mentorFinding[0],
          id: 4,
          timesSeen: 5,
          lastSeenAt: "2026-01-04T00:00:00.000Z",
        },
        {
          ...syntheticDb().mentorFinding[0],
          id: 6,
          instanceKey: "outra-instancia",
        },
      ],
      aiKeyStat: [
        { ...syntheticDb().aiKeyStat[0], uses: 5, updatedAt: 2000 },
        {
          ...syntheticDb().aiKeyStat[0],
          id: "fp-outro|provedor|modelo",
          fingerprint: "fp-outro",
        },
      ],
      extraCollections: [{ key: "extra-do-outro", data: { valor: 2 } }],
      colecaoFutura: [{ id: 1, userId: 2, marca: "futura-b" }],
      counters: { mentorMessage: 10, studentFact: 40, contadorLegado: 123 },
    });
    a.colecaoFutura = [{ id: 1, userId: 1, marca: "futura-a" }];

    const merged: any = smartMergeDatabases(a, b, 1);

    for (const collection of DATABASE_ARRAY_COLLECTIONS) {
      expect(Array.isArray(merged[collection]), collection).toBe(true);
      expect(
        merged.counters[collection],
        `counter ${collection}`,
      ).toBeGreaterThanOrEqual(merged[collection].length);
    }
    // O bug: 2 mensagens com maxId 500 e contador 900 virava counter=2.
    expect(merged.mentorMessage).toHaveLength(2);
    expect(merged.counters.mentorMessage).toBe(900);
    expect(merged.counters.studentFact).toBe(40);
    expect(merged.counters.contadorLegado).toBe(123);

    expect(merged.mentorOpportunity).toHaveLength(2);
    expect(
      merged.mentorOpportunity.find(
        (row: any) => row.key === "sintetico|10|2026-01-01",
      )?.state,
    ).toBe("accepted");
    // Ids remapeados sem colisão.
    const opportunityIds = merged.mentorOpportunity.map((row: any) => row.id);
    expect(new Set(opportunityIds).size).toBe(opportunityIds.length);

    expect(merged.studentFact).toHaveLength(2);
    expect(
      merged.studentFact.find((row: any) => row.key === "accuracy")?.value,
    ).toBe(90);
    expect(merged.mentorFinding).toHaveLength(2);
    expect(
      merged.mentorFinding.find(
        (row: any) => row.instanceKey === "instancia-sintetica",
      )?.timesSeen,
    ).toBe(5);
    expect(merged.aiKeyStat).toHaveLength(2);
    expect(
      merged.aiKeyStat.find((row: any) => row.fingerprint === "fp-sintetico")
        ?.uses,
    ).toBe(5);
    expect(merged.extraCollections.map((row: any) => row.key).sort()).toEqual([
      "extra-do-outro",
      "extra-sintetico",
    ]);
    expect(merged.colecaoFutura.map((row: any) => row.marca).sort()).toEqual([
      "futura-a",
      "futura-b",
    ]);
    expect(merged.conceptConfusions).toHaveLength(1);
    expect(merged.mentorSessions).toHaveLength(1);
  });
});

describe("exportDatabaseForUser filtra tudo por usuário", () => {
  let dir = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-export-p1-"));
    storage.setDataDir(dir);
    storage.resetCache();
  });
  afterEach(() => {
    storage.closeDatabase();
    storage.resetCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("não vaza coleção de outro usuário nem coleção desconhecida", async () => {
    const db = syntheticDb();
    const marker = "MARCA-DO-OUTRO-USUARIO";
    // Uma linha do usuário 2 em cada coleção, mais coleção desconhecida
    // e contador global alto: nada disso pode sair no export do usuário 1.
    for (const collection of DATABASE_ARRAY_COLLECTIONS) {
      if (collection === "users" || collection === "extraCollections") continue;
      db[collection] = [
        ...(db[collection] ?? []),
        { id: 9999, userId: 2, marca: marker },
      ];
    }
    db.users.push({
      ...db.users[0],
      id: 2,
      openId: "outro",
      name: marker,
      settings: { aiApiKey: "chave-do-outro" },
    });
    db.extraCollections.push(
      { key: "extra-do-outro", data: [{ userId: 2, marca: marker }] },
      { key: "extra-sem-dono", data: { marca: marker } },
    );
    db.colecaoDesconhecida = [{ id: 1, userId: 2, marca: marker }];
    db.cadernosBrowser[2] = [{ cadernoId: marker }];
    db.counters = { mentorMessage: 777777, aiRotationOffset: 42 };
    storage.writeDatabase(db);

    const exported = await storage.exportDatabaseForUser(1);
    expect(exported).not.toContain(marker);
    expect(exported).not.toContain("chave-do-outro");
    expect(exported).not.toContain("777777");
    expect(exported).not.toContain("colecaoDesconhecida");

    const parsed = JSON.parse(exported);
    for (const collection of DATABASE_ARRAY_COLLECTIONS) {
      expect(Array.isArray(parsed[collection]), collection).toBe(true);
      for (const row of parsed[collection]) {
        if (row && typeof row === "object" && "userId" in row) {
          expect(row.userId, collection).toBe(1);
        }
      }
    }
    expect(parsed.mentorOpportunity).toHaveLength(1);
    expect(parsed.studentFact).toHaveLength(1);
    expect(parsed.mentorFinding).toHaveLength(1);
    expect(parsed.aiKeyStat).toHaveLength(1);
    expect(parsed.conceptConfusions).toHaveLength(1);
    expect(parsed.mentorSessions).toHaveLength(1);
    expect(parsed.counters.mentorMessage).toBe(500);
    expect(parsed.counters.aiRotationOffset).toBeUndefined();
  });
});

const hasSqlite = (() => {
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => any }
    ).getBuiltinModule;
    return Boolean(getBuiltin?.("node:sqlite")?.DatabaseSync);
  } catch {
    return false;
  }
})();

describe.skipIf(!hasSqlite)(
  "SQLite persiste todas as coleções sem colapsar linhas",
  () => {
    it("conceptConfusions/mentorSessions/extraCollections e ids duplicados/sem id sobrevivem ao restart", async () => {
      const sqlite = await import("../server/storage/sqliteEngine");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-sqlite-p1-"));
      try {
        sqlite.setDataDir(dir);
        const db = syntheticDb({
          conceptConfusions: [
            ...syntheticDb().conceptConfusions,
            // Id duplicado com conteúdo distinto e linha sem id: as três
            // têm que voltar, não colapsar numa só.
            {
              id: 9,
              userId: 1,
              conceptA: "Conceito C",
              conceptB: "Conceito D",
              explanation: "outra",
              count: 1,
              lastDetectedAt: ISO,
            },
            {
              userId: 1,
              conceptA: "Conceito E",
              conceptB: "Conceito F",
              explanation: "sem id",
              count: 1,
              lastDetectedAt: ISO,
            },
          ],
          mentorSessions: [
            { id: "sessao-1", userId: 1, messages: [] },
            { userId: 1, messages: [{ role: "user", content: "sem id" }] },
          ],
          colecaoFutura: [{ id: 1, userId: 1, marca: "futura" }],
        });
        sqlite.writeDatabase(db);
        sqlite.closeDatabase();

        sqlite.setDataDir(dir);
        const reloaded: any = sqlite.readDatabase();
        expect(reloaded.conceptConfusions).toHaveLength(3);
        expect(
          reloaded.conceptConfusions.map((row: any) => row.conceptA).sort(),
        ).toEqual(["Conceito A", "Conceito C", "Conceito E"]);
        expect(reloaded.mentorSessions).toHaveLength(2);
        expect(reloaded.extraCollections).toEqual([
          { key: "extra-sintetico", data: { valor: 1 } },
        ]);
        expect(reloaded.mentorOpportunity).toHaveLength(1);
        expect(reloaded.studentFact).toHaveLength(1);
        expect(reloaded.mentorFinding).toHaveLength(1);
        expect(reloaded.aiKeyStat).toHaveLength(1);
        expect(reloaded.colecaoFutura).toEqual([
          { id: 1, userId: 1, marca: "futura" },
        ]);

        // Segunda escrita após a leitura não duplica nem perde as linhas
        // com chave sintética.
        sqlite.writeDatabase(reloaded);
        sqlite.closeDatabase();
        sqlite.setDataDir(dir);
        const again: any = sqlite.readDatabase();
        expect(again.conceptConfusions).toHaveLength(3);
        expect(again.mentorSessions).toHaveLength(2);
      } finally {
        sqlite.closeDatabase();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  },
);
