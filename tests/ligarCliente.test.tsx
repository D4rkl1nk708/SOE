/**
 * Ligar-48 — lacunas do CLIENTE (reflexão no contexto, trilha da decisão
 * no status, E6 no detalhe da redação, dose F1/F3 no sinal do Mentor e
 * explicitContext no tutorTurn). Integração sintética: dado sintético
 * entra pelo caminho real (Dexie/backup, componentes, helpers) e o
 * efeito visível/persistido sai. Zero LLM, banco pessoal jamais.
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  essays: [] as any[],
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: vi.fn().mockResolvedValue({ count: 0, canNotify: false }),
    scheduleTest: vi.fn(),
    requestExactAlarmPermission: vi.fn(),
  },
  requestMentorNotificationPermission: vi.fn(),
  mentorNativeDecisionLog: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/components/SubjectiveAnswersTab", () => ({
  default: () => null,
  HighlightedText: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn().mockResolvedValue({}),
      isPending: false,
    }),
  });
  const utils = {
    mentor: { efficacy: { invalidate: vi.fn() } },
    essay: { list: { invalidate: vi.fn() } },
    auth: { me: { fetch: vi.fn().mockResolvedValue({ settings: {} }) } },
  };
  return {
    trpc: {
      useUtils: () => utils,
      useContext: () => utils,
      v10: { updateV10Settings: mutation() },
      mentor: {
        beatPlan: { useQuery: () => ({ data: undefined }) },
        efficacy: { useQuery: () => ({ data: undefined }) },
      },
      discipline: {
        list: { useQuery: () => ({ data: [{ id: 1, name: "Português" }] }) },
      },
      essay: {
        list: { useQuery: () => ({ data: h.essays, isLoading: false }) },
        save: mutation(),
        update: mutation(),
        analyze: mutation(),
        transcribe: mutation(),
        delete: mutation(),
      },
    },
  };
});

import { MentorProactivityStatus } from "@/components/MentorProactivityStatus";
import {
  EssaysTab,
  buildEssayDetailActionItems,
} from "@/components/question-session/EssaysTab";
import { tutorTurnExplicitContext } from "@/pages/QuestionSession";
import * as localDb from "../client/src/lib/localDb";
import { buildMentorRevisionBatch } from "../shared/mentorProactiveV2";
import { prioritizeReviews } from "../shared/reviewQueue";

const DAY = 86_400_000;
const iso = (at: number) => new Date(at).toISOString();
const dayIso = (at: number) => iso(at).slice(0, 10);

async function seedSyntheticDb() {
  const now = Date.now();
  const backup = {
    users: [
      {
        id: 1,
        openId: "local-user",
        name: "Aluno Sintético",
        email: "sintetico@example.invalid",
        loginMethod: "local",
        role: "admin",
        settings: {
          theme: "light",
          exams: [],
          questionAttempts: [
            {
              id: 900,
              topicId: 10,
              disciplineId: 1,
              questionId: "#900",
              correct: true,
              answered: true,
              createdAt: iso(now - 2 * DAY),
            },
          ],
        },
        createdAt: iso(now - 30 * DAY),
        updatedAt: iso(now),
        lastSignedIn: iso(now),
      },
    ],
    disciplines: [
      {
        id: 1,
        userId: 1,
        name: "Direito Administrativo",
        color: "#111111",
        weight: 1,
        order: 1,
        studyTimeSeconds: 0,
        createdAt: iso(now - 30 * DAY),
        updatedAt: iso(now),
      },
    ],
    topics: [
      {
        id: 10,
        userId: 1,
        disciplineId: 1,
        name: "Atos Administrativos",
        order: 1,
        studyDate: dayIso(now - 20 * DAY),
        notes: null,
        studyTimeSeconds: 0,
        performance: { questionsResolved: 4, correctCount: 1, errorCount: 3 },
        createdAt: iso(now - 30 * DAY),
        updatedAt: iso(now),
      },
    ],
    revisions: [
      {
        id: 20,
        userId: 1,
        topicId: 10,
        scheduledDate: dayIso(now - 3 * DAY),
        type: "revision",
        revisionNumber: 1,
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: iso(now - 10 * DAY),
        updatedAt: iso(now),
      },
    ],
    mockExams: [
      {
        id: 30,
        userId: 1,
        name: "Simulado Sintético",
        date: iso(now - 5 * DAY),
        correct: 30,
        wrong: 20,
        blank: 0,
        totalQuestions: 50,
        score: 60,
        createdAt: iso(now - 5 * DAY),
      },
    ],
    questionErrors: [1, 2, 3].map((n) => ({
      id: 60 + n,
      userId: 1,
      topicId: 10,
      disciplineId: 1,
      questionId: `#${60 + n}`,
      statement: `enunciado sintético ${n} sobre atos administrativos`,
      alternatives: [],
      cause: "conceito",
      errorOrigin: "theory",
      createdAt: iso(now - (10 - n) * DAY),
    })),
    extraCollections: [],
  };
  await localDb.localImportImportBackup({
    json: JSON.stringify(backup),
    forceOverwrite: true,
  });
}

async function reflectionAccessTotal(): Promise<number> {
  const row = await localDb.localExtraCollections.get("mentorReflectionV1");
  const notes = (row?.data as any)?.notes ?? [];
  return notes.reduce(
    (sum: number, note: any) => sum + (note.derived?.accessCount ?? 0),
    0,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  h.essays = [];
});

describe("1. reflexão ligada ao contexto real (localDb)", () => {
  it("sincroniza dados reais, linhas chegam ao promptBlock, idempotente, acesso registrado", async () => {
    await seedSyntheticDb();

    const context = await localDb.localMentorFullContext();
    expect(context.promptBlock).toContain("REFLEXÃO DO MENTOR");
    expect(context.promptBlock).toContain("Atos Administrativos");
    const source = context.sources.find((row) => row.id === "reflexao");
    expect(source?.status).toBe("ok");
    expect(source?.count).toBeGreaterThan(0);
    expect((context as any).reflection.error).toBeNull();
    expect((context as any).reflection.ingested).toBeGreaterThan(0);

    const status = localDb.readMentorReflectionSyncStatus(
      window.localStorage,
    );
    expect(status?.ok).toBe(true);
    expect(status?.notes).toBeGreaterThan(0);
    expect(status?.pendingThoughts).toBeGreaterThan(0);

    // Acesso às notas que entraram no contexto foi registrado (heat C4).
    const accessAfterContext = await reflectionAccessTotal();
    expect(accessAfterContext).toBeGreaterThan(0);

    // Idempotente: sincronizar de novo não ingere episódio repetido.
    const again = await localDb.localMentorFullContext();
    expect((again as any).reflection.ingested).toBe(0);

    // Painel "o que o Mentor vê" não registra acesso novo.
    const accessBeforeOverview = await reflectionAccessTotal();
    const overview = await localDb.localMentorContextOverview();
    expect(
      overview.sources.find((row) => row.id === "reflexao")?.status,
    ).toBe("ok");
    expect(await reflectionAccessTotal()).toBe(accessBeforeOverview);
  });

  it("falha da reflexão não derruba o contexto e fica registrada no status", async () => {
    await seedSyntheticDb();
    const table: any = localDb.localExtraCollections;
    const originalGet = table.get.bind(table);
    table.get = async () => {
      throw new Error("falha sintética de leitura");
    };
    try {
      const context = await localDb.localMentorFullContext();
      const source = context.sources.find((row) => row.id === "reflexao");
      expect(source?.status).toBe("error");
      expect(source?.detail).toContain("falha sintética de leitura");
      expect((context as any).reflection.error).toContain(
        "falha sintética de leitura",
      );
      const status = localDb.readMentorReflectionSyncStatus(
        window.localStorage,
      );
      expect(status?.ok).toBe(false);
      expect(status?.error).toContain("falha sintética de leitura");
    } finally {
      table.get = originalGet;
    }
  });

  it("pensamento do assunto do recado é o marcado entregue; o resto fica pendente", async () => {
    await seedSyntheticDb();
    const reflection = await localDb.localMentorReflectionContext();
    expect(reflection.error).toBeNull();
    const used = localDb.reflectionThoughtsUsedInRecado(
      reflection.rankedThoughts,
      reflection.topThoughtIds,
      { topic: "Atos Administrativos", text: "recado sobre outro tema" },
    );
    expect(used.length).toBeGreaterThan(0);
    const unrelated = localDb.reflectionThoughtsUsedInRecado(
      reflection.rankedThoughts,
      reflection.topThoughtIds,
      { topic: "Licitações", text: "recado sem o tópico do pensamento" },
    );
    // Só casa se algum pensamento pendente for de Licitações (não é).
    expect(unrelated).toEqual([]);
  });
});

describe("2. trilha da decisão + status da reflexão visíveis", () => {
  it("lê soe_mentor_decision_audit_v1 e exibe seleção e entrega traduzidas", async () => {
    window.localStorage.setItem(
      "soe_mentor_decision_audit_v1",
      JSON.stringify([
        {
          at: Date.now(),
          trail: [
            "Seleção: revisão vencida de Atos Administrativos venceu por força do sinal.",
            "Entrega: recado entregue agora, sem espera imposta.",
          ],
        },
      ]),
    );
    window.localStorage.setItem(
      "soe_mentor_reflection_status_v1",
      JSON.stringify({
        at: Date.now(),
        ok: false,
        error: "falha sintética de leitura",
        ingested: 0,
        notes: 0,
        activeInsights: 0,
        pendingThoughts: 0,
        cacheHit: false,
      }),
    );
    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );
    expect(
      await screen.findByText(/Seleção: revisão vencida/),
    ).toBeTruthy();
    expect(screen.getByText(/Entrega: recado entregue agora/)).toBeTruthy();
    expect(screen.getByTestId("mentor-decision-audit-trail")).toBeTruthy();
    expect(
      screen.getByText(/Reflexão do Mentor: falhou/),
    ).toBeTruthy();
    expect(screen.getByText(/falha sintética de leitura/)).toBeTruthy();
  });
});

describe("3. E6 no detalhe de cada redação corrigida", () => {
  const essay = {
    id: 7,
    title: "Segurança pública sintética",
    banca: "CESPE",
    status: "corrected",
    createdAt: iso(Date.now()),
    transcription: "texto sintético da redação",
    correction: {
      score: 8,
      feedback: "parecer sintético",
      gradeBreakdown: { Coesão: 1.5 },
      desvios: [
        {
          type: "coesão",
          trecho_original: "o problema é grande e precisa resolver",
          description: "conectivo ausente entre as orações",
          suggestion: "usar portanto para ligar a conclusão",
        },
      ],
      improvementPlan: ["retomar a tese no parágrafo final"],
    },
  };

  it("helper monta itens de desvios + plano com os mesmos ids da página", () => {
    const items = buildEssayDetailActionItems(essay);
    expect(items.map((item) => item.id)).toEqual([
      "essay-7-desvio-0",
      "essay-7-plano-0",
    ]);
    expect(items[0].status).toBe("pendente");
    expect(buildEssayDetailActionItems({ id: 8 })).toEqual([]);
  });

  it("detalhe mostra itens, aprovar/contestar persistem e reescrita é medida", async () => {
    h.essays = [essay];
    render(<EssaysTab />);
    fireEvent.click(await screen.findByText("Segurança pública sintética"));

    expect(
      await screen.findByTestId("essay-detail-action-items"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("essay-detail-item-essay-7-desvio-0"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("essay-detail-item-essay-7-plano-0"),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByTestId("essay-detail-approve-essay-7-desvio-0"),
    );
    fireEvent.click(
      screen.getByTestId("essay-detail-contest-essay-7-plano-0"),
    );
    const decisions = JSON.parse(
      window.localStorage.getItem("soe_essay_item_decisions_v1") ?? "{}",
    );
    expect(decisions).toEqual({
      "essay-7-desvio-0": "aprovado",
      "essay-7-plano-0": "contestado",
    });

    fireEvent.change(
      screen.getByTestId("essay-detail-rewrite-essay-7-desvio-0"),
      {
        target: {
          value:
            "o problema é grande; portanto, precisa ser resolvido com urgência",
        },
      },
    );
    const measure = await screen.findByTestId(
      "essay-detail-rewrite-measure-essay-7-desvio-0",
    );
    expect(measure.textContent).toContain("Reescrita medida:");
    expect(measure.textContent).toContain("portanto");
    const rewrites = JSON.parse(
      window.localStorage.getItem("soe_essay_rewrites_v1") ?? "{}",
    );
    expect(rewrites["essay-7-desvio-0"]).toContain("portanto");
  });
});

describe("4. dose F1/F3 no sinal do Mentor (buildMentorRevisionBatch)", () => {
  it("nome do tópico/disciplina chega ao prioritizeReviews: lane de transferência entra no lote", () => {
    const today = "2026-11-18";
    const disciplines = [
      { id: 1, name: "Direito Constitucional", weight: 1 },
    ];
    const factualTopics = Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i,
      disciplineId: 1,
      name: `Artigo ${i + 1}`,
      performance: { correctCount: 2, errorCount: 8 },
    }));
    const transferTopic = {
      id: 200,
      disciplineId: 1,
      name: "Estudo de caso: controle de constitucionalidade",
      performance: { correctCount: 2, errorCount: 8 },
    };
    const topics = [...factualTopics, transferTopic];
    const revisions = [
      ...factualTopics.map((topic, i) => ({
        id: i + 1,
        topicId: topic.id,
        type: "revision",
        scheduledDate: "2026-10-19",
        completed: false,
        ignored: false,
      })),
      {
        id: 999,
        topicId: 200,
        type: "revision",
        scheduledDate: "2026-11-17",
        completed: false,
        ignored: false,
      },
    ];
    const batch = buildMentorRevisionBatch({
      revisions,
      topics,
      disciplines,
      today,
      cap: 3,
    });
    expect(batch?.batchToday).toBe(3);
    // Sem o nome, o tópico de transferência era factual e ficava atrás
    // dos 20 atrasados; com o nome real, a lane dele entra no lote.
    expect(batch?.topTopics?.join(" ")).toContain("Estudo de caso");
  });

  it("recallRating real chega ao prioritizeReviews (equivalência com a chamada direta)", () => {
    const today = "2026-11-18";
    const disciplines = [{ id: 1, name: "Contabilidade", weight: 1 }];
    const topics = [
      {
        id: 10,
        disciplineId: 1,
        name: "Lançamentos contábeis",
        performance: { correctCount: 5, errorCount: 5 },
      },
      {
        id: 11,
        disciplineId: 1,
        name: "Balanço patrimonial",
        performance: { correctCount: 5, errorCount: 5 },
      },
    ];
    const revisions = [
      {
        id: 1,
        topicId: 10,
        type: "revision",
        scheduledDate: "2026-11-08",
        completed: false,
        ignored: false,
      },
      {
        id: 2,
        topicId: 11,
        type: "revision",
        scheduledDate: "2026-11-06",
        completed: false,
        ignored: false,
      },
      // Histórico de evocação fraca do tópico 10 (amostra >= 15).
      ...Array.from({ length: 16 }, (_, i) => ({
        id: 100 + i,
        topicId: 10,
        type: "revision",
        scheduledDate: "2026-10-01",
        completed: true,
        ignored: false,
        recallRating: 1,
      })),
    ];
    const batch = buildMentorRevisionBatch({
      revisions,
      topics,
      disciplines,
      today,
      cap: 1,
    });
    const direct = prioritizeReviews(
      revisions.map((row) => ({
        ...row,
        type: "revision" as const,
        recallRating: (row as any).recallRating ?? null,
      })),
      topics,
      disciplines,
      today,
      1,
    );
    const directTop = topics.find(
      (topic) => topic.id === direct.queue[0]?.revision.topicId,
    )?.name;
    expect(batch?.topTopic).toBe(directTop);
    // A retenção fraca medida ajustou a dose na fila — sem o
    // recallRating real ela não existiria (doseAdjusted falso).
    expect(direct.queue[0]?.doseAdjusted).toBe(true);
    const stripped = prioritizeReviews(
      revisions.map((row) => ({
        ...row,
        type: "revision" as const,
        recallRating: null,
      })),
      topics,
      disciplines,
      today,
      1,
    );
    expect(stripped.queue[0]?.doseAdjusted).toBe(false);
  });
});

describe("5. explicitContext no payload do tutorTurn", () => {
  it("helper devolve o contexto explícito do pacote da sessão; sem erro, null", () => {
    const result = {
      index: 0,
      correct: false,
      errorOrigin: "theory" as const,
      confidence: "certeza" as const,
      correctAnswer: "B",
      userAnswer: "A",
      chosenAnswer: "A",
      alternatives: [
        { letter: "A", text: "prazo de trinta dias corridos" },
        { letter: "B", text: "prazo de quinze dias úteis" },
      ],
      statement: "Qual é o prazo previsto para o recurso?",
      errorExplanation: "confundi dias corridos com dias úteis",
    };
    const explicitContext = tutorTurnExplicitContext({
      result: result as any,
      results: [result as any],
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 40 },
      candidateCap: 2,
    });
    expect(explicitContext?.topic).toBe("Prazos processuais");
    expect(explicitContext?.markedAlternative).toContain("A ");
    expect(explicitContext?.correctAlternative).toContain("B ");
    expect(explicitContext?.errorCause).toBe("theory");

    expect(
      tutorTurnExplicitContext({
        result: { ...result, chosenAnswer: "B", userAnswer: "B" } as any,
        results: [result as any],
        topicName: "Prazos processuais",
        topicBase: null,
        candidateCap: 2,
      }),
    ).toBeNull();
  });

  it("fiação: askTutor envia o campo explicitContext no tutorTurn.mutate", () => {
    const source = readFileSync(
      path.resolve(process.cwd(), "client/src/pages/QuestionSession.tsx"),
      "utf8",
    );
    expect(source).toContain("tutorTurnExplicitContext({");
    expect(source).toContain("...(explicitContext ? { explicitContext } : {})");
    const localDbSource = readFileSync(
      path.resolve(process.cwd(), "client/src/lib/localDb.ts"),
      "utf8",
    );
    expect(localDbSource).toContain("syncMentorReflection(");
    expect(localDbSource).toContain("markReflectionThoughtsDelivered(");
    expect(localDbSource).toContain("recordReflectionContextAccess(");
  });
});
