/** @vitest-environment node */
/**
 * Regressão P1 (fixture sintética): backup local exporta/importa TODAS as
 * coleções de Database — mentorOpportunity, studentFact, mentorFinding,
 * questionAttempts e aiKeyStat ficavam fora — com round-trip por coleção
 * e import em lote (bulkPut por tabela).
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DATABASE_ARRAY_COLLECTIONS } from "../shared/databaseCollections";

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

const ISO = "2026-01-01T00:00:00.000Z";

/** Banco sintético com pelo menos uma linha em cada coleção. */
function syntheticBackup(): any {
  return {
    users: [
      {
        id: 1,
        openId: "local-user",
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
    revisions: [
      {
        id: 20,
        userId: 1,
        topicId: 10,
        scheduledDate: "2026-01-02",
        type: "revision",
        revisionNumber: 1,
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    mockExams: [{ id: 30, userId: 1, name: "Simulado Sintético", date: ISO }],
    notes: [
      {
        id: 40,
        userId: 1,
        disciplineId: 1,
        title: "Nota Sintética",
        content: "conteúdo",
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    flashcards: [
      {
        id: 50,
        userId: 1,
        disciplineId: 1,
        front: "frente",
        back: "verso",
        interval: 1,
        easeFactor: 2.5,
        repetitions: 0,
        nextReviewDate: ISO,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    questionErrors: [
      {
        id: 60,
        userId: 1,
        topicId: 10,
        disciplineId: 1,
        statement: "enunciado sintético",
        alternatives: [],
        createdAt: ISO,
      },
    ],
    essays: [
      {
        id: 70,
        userId: 1,
        disciplineId: 1,
        title: "Redação Sintética",
        banca: "Banca Sintética",
        transcription: "texto",
        status: "draft",
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    browserSnapshots: [
      {
        id: 80,
        userId: 1,
        importedAt: ISO,
        totalQuestions: 10,
        totalCorrect: 8,
        totalErrors: 2,
        overallAccuracy: 80,
        topics: [],
      },
    ],
    questionAttempts: [
      {
        id: "tentativa-sintetica-1",
        userId: 1,
        topicId: 10,
        disciplineId: 1,
        answered: true,
        correct: true,
        confidence: null,
        confidencePhase: null,
        createdAt: ISO,
      },
    ],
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
    mentorFact: [
      {
        id: 90,
        userId: 1,
        kind: "goal",
        key: "alvo",
        value: "sintético",
        confidence: 0.9,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    mentorAgenda: [
      { id: 91, userId: 1, messageId: 500, at: ISO, body: "recado" },
    ],
    mentorTurn: [
      {
        id: 92,
        userId: 1,
        kind: "proactive",
        at: ISO,
        contextHash: "hash-sintetico",
        delivered: true,
        messageId: 500,
      },
    ],
    mentorOpportunity: [
      {
        id: 93,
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
        id: 94,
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
        id: 95,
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
    // Estado do usuário na base própria (coleções novas da Fase 4).
    questionBookmarks: [
      {
        id: "base:fgv-2024-sintetico-q1",
        userId: 1,
        questionId: "base:fgv-2024-sintetico-q1",
        snippet: "trecho sintético",
        banca: "FGV",
        ano: 2024,
        disciplina: "Disciplina Sintética",
        assunto: "Tópico Sintético",
        createdAt: ISO,
      },
    ],
    questionReviewState: [
      {
        id: "base:fgv-2024-sintetico-q1",
        userId: 1,
        questionId: "base:fgv-2024-sintetico-q1",
        easeFactor: 2.5,
        intervalDays: 1,
        repetitions: 1,
        dueAt: "2026-01-02T00:00:00.000Z",
        lastResult: "correct",
        updatedAt: ISO,
      },
    ],
    questionSets: [
      {
        id: 98,
        userId: 1,
        name: "Caderno Sintético",
        questionIds: ["base:fgv-2024-sintetico-q1"],
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    mentorSessions: [
      { id: "sessao-sintetica", userId: 1, messages: [{ role: "user" }] },
    ],
    subjectiveAnswers: [
      {
        id: 96,
        userId: 1,
        revisionId: 20,
        topicId: 10,
        topicName: "Tópico Sintético",
        disciplineName: "Disciplina Sintética",
        banca: "Banca Sintética",
        imageDataUrl: "",
        transcription: "resposta",
        correction: "",
        createdAt: ISO,
      },
    ],
    conceptConfusions: [
      {
        id: 97,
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
    counters: { mentorMessage: 900 },
  };
}

describe("backup local: round-trip de todas as coleções", () => {
  beforeEach(async () => {
    const localDb = await import("../client/src/lib/localDb");
    const user = await localDb.localAuthMe();
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [user],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
  });

  it("importa, exporta, limpa e reimporta sem perder coleção nenhuma", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localImportImportBackup({
      json: JSON.stringify(syntheticBackup()),
      forceOverwrite: true,
    });

    const first = JSON.parse(await localDb.localImportExportBackup());
    for (const collection of DATABASE_ARRAY_COLLECTIONS) {
      expect(Array.isArray(first[collection]), collection).toBe(true);
      expect(first[collection].length, collection).toBeGreaterThanOrEqual(1);
    }
    // As cinco que ficavam fora do backup:
    expect(first.mentorOpportunity[0].key).toBe("sintetico|10|2026-01-01");
    expect(first.studentFact[0].key).toBe("accuracy");
    expect(first.mentorFinding[0].instanceKey).toBe("instancia-sintetica");
    expect(first.questionAttempts[0].id).toBe("tentativa-sintetica-1");
    expect(first.aiKeyStat[0].fingerprint).toBe("fp-sintetico");
    expect(first.cadernosBrowser[1][0].cadernoId).toBe("cad-1");
    // Contador não regride para o comprimento (1) nem para o maxId (500).
    expect(first.counters.mentorMessage).toBe(900);
    expect(first.counters.mentorOpportunity).toBeGreaterThanOrEqual(93);

    // Limpa tudo e restaura só do backup exportado. O usuário limpo vai
    // sem tentativas/confusões em settings (senão elas voltam pelo arquivo).
    const user = (await localDb.localAuthMe())!;
    const cleanUser = {
      ...user,
      settings: {
        ...(user.settings as any),
        questionAttempts: [],
        conceptConfusions: [],
      },
    };
    await localDb.localImportImportBackup({
      json: JSON.stringify({
        users: [cleanUser],
        disciplines: [],
        topics: [],
        revisions: [],
      }),
      forceOverwrite: true,
    });
    const cleared = JSON.parse(await localDb.localImportExportBackup());
    expect(cleared.mentorOpportunity).toHaveLength(0);
    expect(cleared.studentFact).toHaveLength(0);
    expect(cleared.mentorFinding).toHaveLength(0);
    expect(cleared.aiKeyStat).toHaveLength(0);
    expect(cleared.questionAttempts).toHaveLength(0);

    await localDb.localImportImportBackup({
      json: JSON.stringify(first),
      forceOverwrite: true,
    });
    const second = JSON.parse(await localDb.localImportExportBackup());
    for (const collection of DATABASE_ARRAY_COLLECTIONS) {
      expect(second[collection].length, collection).toBe(
        first[collection].length,
      );
    }
    expect(second.mentorOpportunity[0].id).toBe(93);
    expect(second.studentFact[0].id).toBe(94);
    expect(second.mentorFinding[0].id).toBe(95);
    expect(second.aiKeyStat[0].id).toBe("fp-sintetico|provedor|modelo");
    expect(second.questionAttempts[0].id).toBe("tentativa-sintetica-1");
    expect(second.counters.mentorMessage).toBe(900);
  });

  it("merge (sem forceOverwrite) também preserva as coleções novas", async () => {
    const localDb = await import("../client/src/lib/localDb");
    await localDb.localImportImportBackup({
      json: JSON.stringify(syntheticBackup()),
      forceOverwrite: true,
    });
    const incoming = syntheticBackup();
    incoming.mentorOpportunity = [
      {
        ...incoming.mentorOpportunity[0],
        id: 93,
        key: "sintetico|10|2026-01-02",
      },
    ];
    incoming.studentFact = [
      { ...incoming.studentFact[0], id: 94, key: "volume", value: 12 },
    ];
    await localDb.localImportImportBackup({
      json: JSON.stringify(incoming),
    });
    const exported = JSON.parse(await localDb.localImportExportBackup());
    expect(exported.mentorOpportunity).toHaveLength(2);
    expect(exported.studentFact).toHaveLength(2);
    expect(exported.mentorFinding).toHaveLength(1);
    expect(exported.aiKeyStat).toHaveLength(1);
    expect(exported.questionAttempts).toHaveLength(1);
  });

  it("import em lote: milhares de linhas e ids duplicados/sem id não somem", async () => {
    const localDb = await import("../client/src/lib/localDb");
    const backup = syntheticBackup();
    backup.mentorMessage = Array.from({ length: 2000 }, (_, index) => ({
      id: index + 1,
      userId: 1,
      threadId: 1,
      role: "assistant",
      content: `mensagem sintética ${index}`,
      createdAt: ISO,
    }));
    backup.studentFact = [
      { ...backup.studentFact[0], id: 94 },
      { ...backup.studentFact[0], id: 94, key: "volume", value: 12 },
      { ...backup.studentFact[0], id: undefined, key: "streak", value: 3 },
    ];
    await localDb.localImportImportBackup({
      json: JSON.stringify(backup),
      forceOverwrite: true,
    });
    const exported = JSON.parse(await localDb.localImportExportBackup());
    expect(exported.mentorMessage).toHaveLength(2000);
    expect(exported.studentFact).toHaveLength(3);
    const ids = exported.studentFact.map((row: any) => row.id);
    expect(new Set(ids).size).toBe(3);
    expect(exported.counters.studentFact).toBeGreaterThanOrEqual(
      Math.max(...ids),
    );
  });
});
