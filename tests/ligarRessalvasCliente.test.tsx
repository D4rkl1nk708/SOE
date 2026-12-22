/**
 * Ressalvas do verificador (cliente):
 *  1. DashboardWidgets chamava a fila só com vencidas e sem nome de
 *     tópico/disciplina — F1 (tipo) e F3 (retenção medida) não valiam lá.
 *     Agora passa o dado real igual à tela de Revisões: lista completa
 *     (concluídas com recallRating), nomes reais e tópicos feitos hoje.
 *  2. A trilha da decisão do servidor (settings.mentorDecisionAudits)
 *     não tinha leitura na UI: o status lê essa fonte quando a local
 *     está vazia. Menor seguinte: local sempre mandando escondia trilha
 *     mais nova do servidor — agora vence a mais recente pelo `at`.
 *  3. Menor seguinte: a fila do widget passava weight fixo 1 e nenhum
 *     daysUntilExam/editalWeightByTopic — agora peso real da disciplina
 *     (disciplineStats) e a mesma prioridade de prova de Revisões, pelo
 *     helper compartilhado (inclui o formato do servidor, com o edital
 *     em settings.editalRows).
 * Dados sintéticos, zero rede/IA.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TodayRevisions } from "@/components/DashboardWidgets";
import {
  MentorProactivityStatus,
  mentorDecisionAuditTrailForStatus,
} from "@/components/MentorProactivityStatus";
import { examPriorityFromSettings } from "@shared/reviewQueue";

const h = vi.hoisted(() => ({
  stats: undefined as any,
  revisions: [] as any[],
  revisionListArgs: [] as any[],
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      dashboard: { getStats: { invalidate: vi.fn() } },
      mentor: { efficacy: { invalidate: vi.fn() } },
    }),
    dashboard: {
      getStats: { useQuery: () => ({ data: h.stats }) },
      getTodayMinutes: { useQuery: () => ({ data: { minutes: 0 } }) },
    },
    revision: {
      list: {
        useQuery: (...args: any[]) => {
          h.revisionListArgs.push(args);
          return { data: h.revisions };
        },
      },
    },
    auth: {
      updateSettings: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
    },
    v10: {
      updateV10Settings: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    mentor: {
      beatPlan: { useQuery: () => ({ data: undefined }) },
      efficacy: { useQuery: () => ({ data: undefined }) },
    },
  },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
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
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function dayKey(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  h.stats = undefined;
  h.revisions = [];
  h.revisionListArgs = [];
});

describe("DashboardWidgets — fila com dado real (F1/F3)", () => {
  it("lista completa + nomes: retenção medida puxa o tópico e feito-hoje sai da fila", () => {
    const performance = {
      correctCount: 5,
      errorCount: 5,
      questionsResolved: 10,
    };
    h.stats = {
      settings: { dailyReviewCap: 25 },
      disciplineStats: [
        {
          disciplineId: 1,
          name: "História",
          color: "#111111",
          topics: [{ id: 11, name: "Era Vargas", performance }],
        },
        {
          disciplineId: 2,
          name: "Matemática",
          color: "#222222",
          topics: [{ id: 21, name: "Juros compostos", performance }],
        },
        {
          disciplineId: 3,
          name: "Geografia",
          color: "#333333",
          topics: [{ id: 31, name: "Clima do Brasil", performance }],
        },
      ],
    };
    let nextId = 1;
    const rev = (overrides: Record<string, unknown>) => ({
      id: nextId++,
      type: "revision",
      scheduledDate: dayKey(-10),
      completed: false,
      ignored: false,
      recallRating: null,
      completedAt: null,
      ...overrides,
    });
    h.revisions = [
      // Vencidas há o mesmo tempo, mesmo desempenho: sem F1/F3 a ordem
      // seria a do id (Era Vargas primeiro).
      rev({ topicId: 11 }),
      rev({ topicId: 21 }),
      rev({ topicId: 31 }),
      // Retenção medida de Matemática: 15 concluídas com nota 1 (0%
      // reteve) — a dose ajustada (F3) puxa Juros compostos para frente.
      // O tipo procedural vem do nome real da disciplina (F1/F4).
      ...Array.from({ length: 15 }, () =>
        rev({
          topicId: 21,
          completed: true,
          scheduledDate: dayKey(-40),
          recallRating: 1,
          completedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        }),
      ),
      // Geografia já revisada hoje: sai da fila do dia, igual Revisões.
      rev({
        topicId: 31,
        completed: true,
        scheduledDate: dayKey(-1),
        completedAt: new Date().toISOString(),
      }),
    ];

    render(<TodayRevisions />);

    // Sem filtro de concluídas: é a lista completa que alimenta a fila.
    expect(h.revisionListArgs).toEqual([[]]);
    const juros = screen.getByText("Juros compostos");
    const vargas = screen.getByText("Era Vargas");
    expect(
      juros.compareDocumentPosition(vargas) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText("Clima do Brasil")).toBeNull();
  });
});

describe("DashboardWidgets — peso real e edital na fila (igual Revisões)", () => {
  const performance = { correctCount: 5, errorCount: 5, questionsResolved: 10 };
  const rev = (id: number, topicId: number) => ({
    id,
    topicId,
    type: "revision",
    scheduledDate: dayKey(-10),
    completed: false,
    ignored: false,
    recallRating: null,
    completedAt: null,
  });
  // Cap 1: só o topo da fila aparece — quem entra prova o score.
  function seed(settings: Record<string, unknown>, weights: [number, number]) {
    h.stats = {
      settings: { dailyReviewCap: 1, ...settings },
      disciplineStats: [
        {
          disciplineId: 1,
          name: "História",
          color: "#111111",
          weight: weights[0],
          topics: [{ id: 11, name: "Era Vargas", performance }],
        },
        {
          disciplineId: 2,
          name: "Matemática",
          color: "#222222",
          weight: weights[1],
          topics: [{ id: 21, name: "Juros compostos", performance }],
        },
      ],
    };
    // Mesmo atraso e desempenho; id menor é História (desempate antigo).
    h.revisions = [rev(1, 11), rev(2, 21)];
  }

  it("peso real da disciplina decide o topo (não weight fixo 1)", () => {
    seed({}, [1, 3]);
    render(<TodayRevisions />);
    expect(screen.getByText("Juros compostos")).toBeTruthy();
    expect(screen.queryByText("Era Vargas")).toBeNull();
  });

  it("edital do concurso ativo (formato servidor) decide o topo", () => {
    // Servidor: exams sem editalRows, edital do ativo em settings.editalRows.
    seed(
      {
        activeExamId: "concurso-1",
        exams: [{ id: "concurso-1", date: dayKey(30), editalRowCount: 1 }],
        editalRows: [{ incidencia: 0.9, topicIds: [21] }],
      },
      [1, 1],
    );
    render(<TodayRevisions />);
    expect(screen.getByText("Juros compostos")).toBeTruthy();
    expect(screen.queryByText("Era Vargas")).toBeNull();
  });

  it("helper: formato aparelho, formato servidor, prova passada e vazio", () => {
    const now = new Date();
    const aparelho = examPriorityFromSettings(
      {
        activeExamId: "a",
        exams: [
          {
            id: "a",
            date: dayKey(10),
            editalRows: [{ incidencia: 0.4, topicIds: [11, 21] }],
          },
        ],
      },
      now,
    );
    expect(aparelho.daysUntilExam).toBe(10);
    expect(aparelho.editalWeightByTopic.get(11)).toBeCloseTo(0.4);
    expect(aparelho.editalWeightByTopic.get(21)).toBeCloseTo(0.4);

    const servidor = examPriorityFromSettings(
      {
        activeExamId: "a",
        exams: [{ id: "a", date: dayKey(10), editalRowCount: 1 }],
        editalRows: [{ incidencia: 25, topicIds: [21] }],
      },
      now,
    );
    expect(servidor.daysUntilExam).toBe(10);
    expect(servidor.editalWeightByTopic.get(21)).toBe(25);

    const passada = examPriorityFromSettings(
      { exams: [{ id: "a", date: dayKey(-5), editalRows: [] }] },
      now,
    );
    expect(passada.daysUntilExam).toBeNull();
    expect(passada.editalWeightByTopic.size).toBe(0);

    expect(examPriorityFromSettings(null, now)).toEqual({
      daysUntilExam: null,
      editalWeightByTopic: new Map(),
    });
  });
});

describe("MentorProactivityStatus — trilha mais recente entre aparelho e servidor", () => {
  const serverTrail = "Seleção do servidor: revisão vencida de Crase";
  const localTrail = "Seleção local: erro recorrente em Crase";

  function seedServerAudits() {
    h.stats = {
      settings: {
        mentorDecisionAudits: [
          { at: Date.now() - 60_000, trail: [serverTrail] },
        ],
      },
      disciplineStats: [],
    };
  }

  it("seletor: vence a mais recente pelo at; empate e vazia resolvem sem inventar", () => {
    const settings = (at: number) => ({
      mentorDecisionAudits: [{ at, trail: [serverTrail] }],
    });
    // Servidor mais novo que a local: a local velha não esconde a decisão.
    expect(
      mentorDecisionAuditTrailForStatus(
        [{ at: 1, trail: [localTrail] }],
        settings(2),
      ),
    ).toEqual([{ at: 2, trail: [serverTrail] }]);
    // Local mais nova: continua sendo a exibida.
    expect(
      mentorDecisionAuditTrailForStatus(
        [{ at: 3, trail: [localTrail] }],
        settings(2),
      ),
    ).toEqual([{ at: 3, trail: [localTrail] }]);
    // Comparação é pela entrada mais nova de cada fonte, não pela primeira.
    expect(
      mentorDecisionAuditTrailForStatus(
        [
          { at: 1, trail: [localTrail] },
          { at: 9, trail: [localTrail] },
        ],
        settings(5),
      ),
    ).toHaveLength(2);
    // Empate: local. Local vazia: servidor.
    expect(
      mentorDecisionAuditTrailForStatus(
        [{ at: 2, trail: [localTrail] }],
        settings(2),
      ),
    ).toEqual([{ at: 2, trail: [localTrail] }]);
    expect(mentorDecisionAuditTrailForStatus([], settings(2))).toEqual([
      { at: 2, trail: [serverTrail] },
    ]);
    // Fonte ausente/quebrada não inventa trilha nem derruba a local.
    expect(mentorDecisionAuditTrailForStatus([], null)).toEqual([]);
    expect(
      mentorDecisionAuditTrailForStatus([], { mentorDecisionAudits: "x" }),
    ).toEqual([]);
    expect(
      mentorDecisionAuditTrailForStatus([{ at: 1, trail: [localTrail] }], {
        mentorDecisionAudits: "x",
      }),
    ).toEqual([{ at: 1, trail: [localTrail] }]);
  });

  it("sem trilha local, exibe a gravada pelo ciclo do servidor", async () => {
    seedServerAudits();
    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );
    expect(await screen.findByText(serverTrail)).toBeTruthy();
    expect(screen.getByTestId("mentor-decision-audit-trail")).toBeTruthy();
  });

  it("com trilha local mais nova que a do servidor, ela é a exibida", async () => {
    seedServerAudits();
    window.localStorage.setItem(
      "soe_mentor_decision_audit_v1",
      JSON.stringify([{ at: Date.now(), trail: [localTrail] }]),
    );
    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );
    expect(await screen.findByText(localTrail)).toBeTruthy();
    expect(screen.queryByText(serverTrail)).toBeNull();
  });

  it("trilha do servidor mais nova aparece mesmo com local velha no aparelho", async () => {
    seedServerAudits();
    window.localStorage.setItem(
      "soe_mentor_decision_audit_v1",
      JSON.stringify([{ at: Date.now() - 3_600_000, trail: [localTrail] }]),
    );
    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );
    expect(await screen.findByText(serverTrail)).toBeTruthy();
    expect(screen.queryByText(localTrail)).toBeNull();
  });
});
