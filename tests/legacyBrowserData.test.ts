// @vitest-environment node
/**
 * Banco/export gravado antes da renomeação para "Browser" continua legível:
 * as chaves antigas viram as novas na leitura e nada antigo é regravado.
 */
import { describe, expect, it } from "vitest";
import { migrateLegacyBrowserData } from "../shared/legacyBrowserData";
import { smartMergeDatabases } from "../shared/merge";
import { normalizeDatabase } from "../server/storage/normalize";

function legacyDb() {
  return {
    users: [
      {
        id: 1,
        openId: "local-user",
        name: "Local",
        settings: {
          theme: "dark",
          tecCaptureMode: "assisted",
          tecTopicAliases: { blog: 7 },
          pendingTecDisciplines: [{ id: "p1" }],
          studyEvents: [{ id: "e1", type: "tec" }],
        },
      },
    ],
    disciplines: [{ id: 1, userId: 1, name: "TEC Concursos", weight: 1 }],
    topics: [],
    revisions: [],
    questionAttempts: [
      {
        id: "a1",
        userId: 1,
        topicId: null,
        source: "tec",
        context: "tec",
        tecLabel: "Assunto X",
        tecDiscipline: "Matéria Y",
        pendingClassification: { tecLabel: "Assunto X", tecDiscipline: "Matéria Y", since: "2026-01-01" },
      },
    ],
    questionErrors: [{ id: 1, userId: 1, source: "tec", contest: "TEC Concursos" }],
    tecSnapshots: [{ id: 3, userId: 1, importedAt: "2026-01-01T00:00:00.000Z", topics: [] }],
    cadernosTec: { 1: [{ cadernoId: "c1", cadernoUrl: "https://example.com/c1" }] },
    counters: { users: 1, disciplines: 1, topics: 0, revisions: 0, tecSnapshots: 3 },
  } as any;
}

describe("migrateLegacyBrowserData", () => {
  it("renomeia coleções, contador, settings e registros sem perder dados", () => {
    const db = legacyDb();
    expect(migrateLegacyBrowserData(db)).toBe(true);

    expect(db.browserSnapshots).toHaveLength(1);
    expect(db.cadernosBrowser[1][0].cadernoId).toBe("c1");
    expect(db.counters.browserSnapshots).toBe(3);
    expect(db.disciplines[0].name).toBe("Browser");

    const settings = db.users[0].settings;
    expect(settings.browserCaptureMode).toBe("assisted");
    expect(settings.browserTopicAliases).toEqual({ blog: 7 });
    expect(settings.pendingBrowserDisciplines).toHaveLength(1);
    expect(settings.studyEvents[0].type).toBe("browser");

    const attempt = db.questionAttempts[0];
    expect(attempt.source).toBe("browser");
    expect(attempt.context).toBe("browser");
    expect(attempt.browserLabel).toBe("Assunto X");
    expect(attempt.pendingClassification.browserDiscipline).toBe("Matéria Y");
    expect(db.questionErrors[0].source).toBe("browser");
    expect(db.questionErrors[0].contest).toBe("Browser");

    const serialized = JSON.stringify(db);
    expect(serialized).not.toContain("tecSnapshots");
    expect(serialized).not.toContain("cadernosTec");
    expect(serialized).not.toContain("tecLabel");
    // Idempotente: segunda passada não muda nada.
    expect(migrateLegacyBrowserData(db)).toBe(false);
  });

  it("merge aceita export antigo e devolve só chaves novas", () => {
    const merged: any = smartMergeDatabases(legacyDb(), null, 1);
    expect(merged.browserSnapshots).toHaveLength(1);
    expect(merged.cadernosBrowser[1][0].cadernoId).toBe("c1");
    expect(merged.tecSnapshots).toBeUndefined();
    expect(merged.cadernosTec).toBeUndefined();
    // Contador não regride: max(contador antigo renomeado=3, maxId, len).
    expect(merged.counters.browserSnapshots).toBe(3);
  });

  it("normalizeDatabase migra banco antigo do servidor na leitura", () => {
    const { db, changed } = normalizeDatabase(legacyDb());
    expect(changed).toBe(true);
    expect((db as any).browserSnapshots).toHaveLength(1);
    expect((db as any).tecSnapshots).toBeUndefined();
    expect((db as any).cadernosBrowser[1]).toHaveLength(1);
    expect(db.counters.browserSnapshots).toBe(3);
  });
});
