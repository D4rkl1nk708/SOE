/** @vitest-environment node */
/**
 * DECISÃO ligada no caminho real (A6 A7 A8 A9 B3 B5 B6): sinal entra pelo
 * ciclo de verdade (`planMentorCycle`, o mesmo do servidor e do celular),
 * a decisão em duas etapas usa o mecanismo e a saída muda — ordem, forma,
 * texto ou trilha. Fixture sintética, nenhum dado pessoal.
 */
import { describe, expect, it } from "vitest";
import type {
  Discipline,
  MentorOpportunityRecord,
  QuestionAttempt,
  QuestionError,
  Revision,
  Topic,
  UserSettings,
} from "@shared/types";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  candidateFactLites,
  candidateNumbers,
  catalogPolicyData,
  planMentorCycle,
} from "@shared/mentorCycle";
import { assertRecado } from "@shared/mentorPolicy";
import { mentorStudentAsksFromMessages } from "@/lib/mentorProactiveLocal";
import {
  readMentorDecisionAudits,
  readMentorTimingLabels,
  recordMentorDecisionAudit,
} from "@shared/mentorDecision";
import type { MentorDecisionAudit } from "@shared/mentorCycle";

const DAY = 86_400_000;
const now = new Date(2026, 11, 1, 12, 0, 0).getTime();

function fixture() {
  const disciplines: Discipline[] = [];
  const topics: Topic[] = [];
  const revisions: Revision[] = [];
  const errors: QuestionError[] = [];
  const letters = ["A", "B", "C", "D", "E", "F", "G", "H"];
  for (let index = 0; index < 8; index += 1) {
    const id = index + 1;
    const label = letters[index];
    disciplines.push({
      id,
      userId: 1,
      name: `Matéria ${label}`,
      color: "#111111",
      weight: 1,
      order: id,
      studyTimeSeconds: 0,
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
    });
    topics.push({
      id,
      userId: 1,
      disciplineId: id,
      name: `Tópico ${label}`,
      order: id,
      studyDate: "2026-11-20",
      notes: null,
      studyTimeSeconds: 0,
      performance: {
        questionsResolved: 12,
        accuracy: 30 + index,
        correctCount: 4,
        errorCount: 8,
        history: [
          { date: "2026-11-20", accuracy: 48, questionsResolved: 6 },
          { date: "2026-11-28", accuracy: 30 + index, questionsResolved: 12 },
        ],
      },
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
    });
    revisions.push({
      id,
      userId: 1,
      topicId: id,
      scheduledDate: "2026-11-30",
      type: "revision",
      revisionNumber: 1,
      completed: false,
      ignored: false,
      completedAt: null,
      createdAt: "2026-11-20T10:00:00.000Z",
      updatedAt: "2026-11-20T10:00:00.000Z",
    });
    for (let errorIndex = 0; errorIndex < 3; errorIndex += 1) {
      errors.push({
        id: id * 10 + errorIndex,
        userId: 1,
        topicId: id,
        disciplineId: id,
        statement: `Questão ${id}-${errorIndex}`,
        alternatives: [],
        correctAnswer: "A",
        cause: "conceito",
        errorOrigin: "theory",
        createdAt: "2026-11-29T10:00:00.000Z",
      });
    }
  }
  const settings: UserSettings = {
    theme: "dark",
    studyStreak: { current: 4, best: 8, lastStudyDate: "2026-11-30" },
    dailyGoalMinutes: 60,
    exams: [{ id: "pf", name: "PF", date: "2026-12-06" }],
    studySessionLog: Array.from({ length: 5 }, (_, index) => ({
      date: `2026-11-${30 - index}`,
      hourStart: 20,
      durationMin: 30,
      accuracy: 60,
      disciplineId: 1,
    })),
  };
  return { disciplines, topics, revisions, errors, settings };
}

type PlanExtra = Partial<Parameters<typeof planMentorCycle>[0]>;

function plan(
  extra: PlanExtra = {},
  settingsExtra: Partial<UserSettings> = {},
) {
  const raw = fixture();
  const settings = { ...raw.settings, ...settingsExtra };
  const model = buildMentorStudentModel({
    topics: raw.topics,
    disciplines: raw.disciplines,
    revisions: raw.revisions,
    errors: raw.errors,
    settings,
    facts: [],
    now,
  });
  return planMentorCycle({
    ...raw,
    settings,
    declaredFacts: [],
    model,
    history: [],
    now,
    deliveriesToday: 0,
    cycleDelivered: 0,
    ...extra,
  });
}

function attempt(
  index: number,
  overrides: Partial<QuestionAttempt> = {},
): QuestionAttempt {
  return {
    id: `a${index}`,
    topicId: (index % 6) + 1,
    disciplineId: (index % 6) + 1,
    answered: true,
    correct: false,
    confidence: "certeza",
    confidencePhase: "before_result",
    seconds: 600,
    createdAt: new Date(now - 2 * 3_600_000 + index * 60_000).toISOString(),
    ...overrides,
  };
}

describe("A6/A8 seleção ≠ entrega, com trilha traduzida", () => {
  it("as duas etapas rodam sobre as escolhas reais e o texto muda pela forma", () => {
    const result = plan();
    const audit = result.decisionAudit;
    expect(result.verdict.choices.length).toBeGreaterThan(1);
    // Etapa 1: ranking inteiro registrado, sem decidir forma.
    expect(audit.selectionStage.stage).toBe("selecao");
    expect(audit.selectionStage.rankingCandidateKeys).toHaveLength(
      result.verdict.choices.length,
    );
    expect(audit.selectionStage.selectedCandidateKey).toBe(
      audit.selectionStage.rankingCandidateKeys[0],
    );
    // Etapa 2: forma + ação por escolha, na ordem final entregue.
    expect(audit.deliveryStage.stage).toBe("entrega");
    expect(audit.deliveryStage.forms.map((row) => row.candidateKey)).toEqual(
      result.verdict.choices.map((choice) => choice.candidate.key),
    );
    for (const row of audit.choices) {
      expect(row.delivery.formLabel).not.toContain("_");
      expect(row.delivery.actionLabel.length).toBeGreaterThan(3);
      expect(row.selection.needLabel.length).toBeGreaterThan(3);
    }
    // Trilha visível sem código cru de forma/ação/prontidão.
    const trail = audit.trail.join("\n");
    expect(trail).toContain("Seleção:");
    expect(trail).toContain("Entrega:");
    expect(trail).not.toMatch(
      /pergunta_curta|reparar_conceito|nao_pronto|fora_de_sessao/,
    );
    // Consequência no texto: a ação pedagógica fecha o recado entregue e o
    // guardião do formato relatório continua aprovando (sem pergunta).
    for (const choice of result.verdict.choices) {
      expect(choice.text).not.toContain("?");
      const guard = assertRecado(
        choice.text,
        {
          now,
          data: catalogPolicyData({}, choice.candidate),
          facts: candidateFactLites(choice.candidate),
          dailyCap: 0,
          deliveredToday: 0,
          allowedNumbers: candidateNumbers(choice.candidate),
          factNumbers: candidateNumbers(choice.candidate),
          intent: choice.candidate.signalId,
        } as any,
        "relatorio",
      );
      expect(guard.ok, `${choice.text} :: ${JSON.stringify(guard)}`).toBe(true);
      expect(guard.unknownNumbers).toEqual([]);
    }
  });

  it("trilha persiste no ledger do aparelho e volta legível", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const audit = plan().decisionAudit;
    expect(recordMentorDecisionAudit(audit, storage)).toBe(true);
    const saved = readMentorDecisionAudits(
      storage,
    ) as unknown as MentorDecisionAudit[];
    expect(saved).toHaveLength(1);
    expect(saved[0].selectionStage.stage).toBe("selecao");
    expect(saved[0].deliveryStage.stage).toBe("entrega");
    expect(saved[0].trail.join(" ")).toContain("Entrega:");
  });
});

describe("A7 proxies de carga com dado real", () => {
  it("tentativas recentes + fila sobem a carga e a forma vira leve agora", () => {
    const base = plan();
    expect(base.decisionAudit.load.level).toBe("baixa");
    expect(base.decisionAudit.load.overdueQueue).toBe(8);

    const attempts = Array.from({ length: 20 }, (_, index) => attempt(index));
    const loaded = plan({ attempts });
    const audit = loaded.decisionAudit;
    expect(audit.load.level).toBe("alta");
    expect(audit.load.proxies.consecutiveErrors).toBe(20);
    expect(audit.load.proxies.subjectSwitches).toBeGreaterThanOrEqual(10);
    expect(audit.load.proxies.recentSubjects).toBeGreaterThanOrEqual(6);
    expect(audit.load.proxies.secondsOnQuestion).toBe(600);
    // Sinal leve (lote de revisão) lidera; densos vêm depois, nenhum some.
    expect(loaded.verdict.choices[0].candidate.action).toBe("revisao");
    const leve = audit.choices.find((row) => row.cognitiveDemand === "baixa");
    const denso = audit.choices.find((row) => row.cognitiveDemand === "alta");
    expect(leve!.loadRank).toBeLessThan(denso!.loadRank);
    expect(loaded.verdict.choices.length).toBe(audit.choices.length);
    // Sob carga alta a forma cheia vira pergunta curta imediata (B3), sem calar.
    expect(
      audit.choices.every(
        (row) =>
          row.when.moment === "forma_leve_agora" &&
          (row.delivery.form === "pergunta_curta" ||
            row.delivery.form === "status"),
      ),
    ).toBe(true);
    const baseForms = new Set(
      base.decisionAudit.choices.map((row) => row.delivery.form),
    );
    expect(baseForms.has("explicacao") || baseForms.has("chamada")).toBe(true);
  });
});

describe("A9 memória de resposta ordena e formata, nunca suprime", () => {
  it("dispensa repetida do tipo vira prior negativo e forma leve, com fala mantida", () => {
    const base = plan();
    const history: MentorOpportunityRecord[] = Array.from(
      { length: 4 },
      (_, index) => ({
        id: index + 1,
        userId: 1,
        key: `antigo-${index}`,
        kind: "erro_recorrente",
        state: "dismissed",
        groupKey: "grupo-antigo",
        signalId: "delta.accuracy.topic.7d",
        evidence: [],
        prepared: {
          type: "questoes",
          questionErrorIds: [1],
          count: 1,
          route: "/questions",
        },
        createdAt: new Date(now - 40 * DAY).toISOString(),
        validUntil: new Date(now - 39 * DAY).toISOString(),
        urgency: 0.5,
        reactionAt: new Date(now - 40 * DAY).toISOString(),
        format: "relatorio",
      }),
    );
    const result = plan({ history });
    expect(result.verdict.choices.length).toBe(base.verdict.choices.length);
    const delta = result.decisionAudit.choices.filter(
      (row) => row.signalId === "delta.accuracy.topic.7d",
    );
    expect(delta.length).toBeGreaterThan(0);
    for (const row of delta) {
      expect(row.responseMemory.total).toBe(4);
      expect(row.responseMemory.prior).toBe(-1);
      expect(row.selection.adjustments.responsePrior).toBeLessThan(0);
      expect(row.delivery.form).toBe("pergunta_curta");
    }
    // O texto entregue acompanha a forma leve aprendida.
    const delivered = result.verdict.choices.find(
      (choice) => choice.candidate.signalId === "delta.accuracy.topic.7d",
    );
    expect(delivered!.text).toContain("Me diz onde");
  });

  it("feedback das configurações também alimenta a memória", () => {
    const result = plan(
      {},
      {
        mentorProactiveFeedback: Array.from({ length: 3 }, (_, index) => ({
          type: "thumbs_down",
          at: new Date(now - (index + 1) * DAY).toISOString(),
          intent: "erro_recorrente",
          hour: 12,
        })),
      },
    );
    const erro = result.decisionAudit.choices.filter(
      (row) => row.responseMemory.total > 0,
    );
    expect(erro.length).toBeGreaterThan(0);
    expect(erro.every((row) => row.responseMemory.prior < 0)).toBe(true);
    expect(result.verdict.choices.length).toBe(
      result.decisionAudit.choices.length,
    );
  });
});

describe("B3 When/How + recall de oportunidade perdida", () => {
  it("pedido não antecipado volta como recado na frente, reconhecendo a perda", () => {
    const result = plan({
      studentAsks: [{ at: now - DAY, subject: "Tópico H" }],
    });
    const audit = result.decisionAudit;
    expect(audit.missedOpportunity.missed).toBe(1);
    expect(audit.missedOpportunity.anticipated).toBe(0);
    expect(audit.missedOpportunity.recall).toBe(0);
    expect(audit.missedOpportunity.missedSubjects).toEqual(["Tópico H"]);
    const first = result.verdict.choices[0];
    expect(first.group).toBe("topic:8");
    expect(first.text).toContain(
      "Você já tinha pedido ajuda com Tópico H e eu não antecipei esse ponto.",
    );
    expect(
      audit.choices.find((row) => row.candidateKey === first.candidate.key)!
        .missedOpportunity,
    ).toBe(true);
    expect(audit.trail.join("\n")).toContain("oportunidade perdida recuperada");
  });

  it("pedido já antecipado por entrega anterior conta como recall, sem prefixo", () => {
    const history: MentorOpportunityRecord[] = [
      {
        id: 1,
        userId: 1,
        key: "entrega-antiga",
        kind: "erro_recorrente",
        state: "offered",
        groupKey: "topic:8",
        signalId: "delta.accuracy.topic.7d",
        topicName: "Tópico H",
        evidence: [],
        prepared: {
          type: "questoes",
          questionErrorIds: [1],
          count: 1,
          route: "/questions",
        },
        createdAt: new Date(now - 3 * DAY).toISOString(),
        validUntil: new Date(now - 2 * DAY).toISOString(),
        urgency: 0.5,
        messageId: 1,
        offeredAt: new Date(now - 3 * DAY).toISOString(),
      },
    ];
    const result = plan({
      history,
      studentAsks: [{ at: now - DAY, subject: "Tópico H" }],
    });
    expect(result.decisionAudit.missedOpportunity.missed).toBe(0);
    expect(result.decisionAudit.missedOpportunity.anticipated).toBeGreaterThan(
      0,
    );
    expect(
      result.verdict.choices.every(
        (choice) => !choice.text.includes("não antecipei"),
      ),
    ).toBe(true);
  });

  it("meio da tarefa vira forma leve agora; só pausa do aluno adia", () => {
    const inTask = plan({
      attempts: [
        attempt(0, { createdAt: new Date(now - 60_000).toISOString() }),
      ],
    });
    expect(
      inTask.decisionAudit.choices.some(
        (row) =>
          row.when.boundary === "meio" &&
          row.when.moment === "forma_leve_agora",
      ),
    ).toBe(true);
    expect(inTask.verdict.choices.length).toBe(
      inTask.decisionAudit.choices.length,
    );
    expect(inTask.decisionAudit.deferredByStudent).toEqual([]);

    const base = plan();
    const paused = plan(
      {},
      {
        mentorIntentControls: {
          "prazo.overdue_queue.student.day": {
            mode: "pausado",
            updatedAt: now,
          },
        },
      },
    );
    expect(paused.decisionAudit.deferredByStudent).toHaveLength(1);
    expect(paused.verdict.choices.length).toBe(base.verdict.choices.length - 1);
    expect(
      paused.verdict.choices.every(
        (choice) =>
          choice.candidate.signalId !== "prazo.overdue_queue.student.day",
      ),
    ).toBe(true);
    expect(paused.decisionAudit.trail.join("\n")).toContain(
      "adiado pela pausa que você configurou",
    );

    // "Menos disso" não adia: reordena e reformata para pergunta curta.
    const less = plan(
      {},
      {
        mentorIntentControls: {
          erro_recorrente: { mode: "menos", updatedAt: now },
        },
      },
    );
    expect(less.verdict.choices.length).toBe(base.verdict.choices.length);
    expect(less.decisionAudit.deferredByStudent).toEqual([]);
    const erroRows = less.decisionAudit.choices.filter(
      (row) => row.signalId !== "prazo.overdue_queue.student.day",
    );
    expect(
      erroRows.every((row) => row.delivery.form === "pergunta_curta"),
    ).toBe(true);
  });

  it("rótulo cedo do aluno reordena pelo ajuste de prematuridade, sem remover", () => {
    const base = plan();
    const timingHistory = Array.from({ length: 5 }, (_, index) => ({
      id: `rotulo-${index}`,
      signalType: "erro_recorrente",
      need: "bloqueio" as const,
      intensityBand: "forte" as const,
      deliveredAt: now - index * 1000,
      timingLabel: "cedo" as const,
    }));
    const result = plan({ timingHistory });
    expect(result.verdict.choices.length).toBe(base.verdict.choices.length);
    const adjusted = result.decisionAudit.choices.filter(
      (row) => row.selection.adjustments.prematurity < 0,
    );
    expect(adjusted.length).toBeGreaterThan(0);
    expect(
      adjusted.every((row) => row.selection.adjustments.prematurity >= -0.081),
    ).toBe(true);
  });

  it("pedidos do aluno são reconhecidos em formulações variadas, só por assunto", () => {
    const asks = mentorStudentAsksFromMessages({
      now,
      subjects: ["Tópico H", "Matéria A"],
      messages: [
        {
          role: "user",
          content: "não entendi nada de Tópico H, me ajuda nisso",
          createdAt: new Date(now - DAY).toISOString(),
        },
        {
          role: "user",
          content: "como funciona Matéria A na prova?",
          createdAt: new Date(now - 2 * DAY).toISOString(),
        },
        {
          role: "user",
          content: "Tópico H é chato demais",
          createdAt: new Date(now - DAY).toISOString(),
        },
        {
          role: "assistant",
          content: "Quer revisar Tópico H?",
          createdAt: new Date(now - DAY).toISOString(),
        },
        {
          role: "user",
          content: "explica um assunto que não existe aqui",
          createdAt: new Date(now - DAY).toISOString(),
        },
      ],
    });
    expect(asks.map((ask) => ask.subject)).toEqual(["Tópico H", "Matéria A"]);
  });

  it("rótulos de timing gravados pela tela de status são lidos pelo ciclo local", () => {
    const store = new Map<string, string>([
      [
        "soe_mentor_timing_labels_v1",
        JSON.stringify([
          {
            id: "x@1",
            signalType: "erro_recorrente",
            need: "oportunidade",
            intensityBand: "media",
            deliveredAt: now,
            timingLabel: "cedo",
          },
          { id: "quebrado", signalType: 42 },
        ]),
      ],
    ]);
    const labels = readMentorTimingLabels({
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => void store.set(key, value),
    });
    expect(labels).toHaveLength(1);
    expect(labels[0].timingLabel).toBe("cedo");
  });
});

describe("B5 ação pedagógica + ganho marginal", () => {
  it("erro de conceito vira reparar_conceito no texto; acerto no chute pede justificativa", () => {
    const base = plan();
    const repair = base.decisionAudit.choices.find(
      (row) => row.delivery.action === "reparar_conceito",
    );
    expect(repair).toBeTruthy();
    const repairText = base.verdict.choices.find(
      (choice) => choice.candidate.key === repair!.candidateKey,
    )!.text;
    expect(repairText).toContain("conceito por trás do erro");

    // Tópico H sem erro de conceito, mas com acerto declarado no chute:
    // a ação muda para pedir justificativa e o texto acompanha.
    const raw = fixture();
    raw.errors = raw.errors.map((error) =>
      error.topicId === 8 ? { ...error, cause: "desatencao" as const } : error,
    );
    const settings = raw.settings;
    const model = buildMentorStudentModel({
      topics: raw.topics,
      disciplines: raw.disciplines,
      revisions: raw.revisions,
      errors: raw.errors,
      settings,
      facts: [],
      now,
    });
    const result = planMentorCycle({
      ...raw,
      settings,
      declaredFacts: [],
      model,
      history: [],
      now,
      deliveriesToday: 0,
      attempts: [
        attempt(0, {
          topicId: 8,
          disciplineId: 8,
          correct: true,
          confidence: "chute",
          createdAt: new Date(now - 3_600_000).toISOString(),
        }),
      ],
    });
    const topicH = result.decisionAudit.choices.find(
      (row) => row.group === "topic:8",
    );
    expect(topicH!.delivery.action).toBe("pedir_justificativa");
    const text = result.verdict.choices.find(
      (choice) => choice.group === "topic:8",
    )!.text;
    expect(text).toContain("Me conta, com suas palavras");
  });

  it("ganho marginal entra na seleção e difere por custo de atenção", () => {
    const result = plan();
    const gains = result.decisionAudit.choices.map(
      (row) => row.selection.marginalGain,
    );
    expect(gains.every((gain) => Number.isFinite(gain))).toBe(true);
    expect(new Set(gains.map((gain) => gain.toFixed(4))).size).toBeGreaterThan(
      1,
    );
    // Ninguém é zerado pelo ganho: escore de ordenação sempre positivo.
    expect(
      result.decisionAudit.choices.every((row) => row.selection.score > 0),
    ).toBe(true);
  });
});

describe("B6 prontidão modula forma/ordem sem limiar que suprime", () => {
  it("estado de prontidão registrado com rótulo e ajuste limitado", () => {
    const result = plan();
    for (const row of result.decisionAudit.choices) {
      expect(row.when.readinessLabel.length).toBeGreaterThan(3);
      expect(row.when.readinessLabel).not.toContain("_");
      expect(Math.abs(row.selection.adjustments.readiness)).toBeLessThanOrEqual(
        0.05,
      );
    }
    expect(result.verdict.choices.length).toBe(
      result.decisionAudit.choices.length,
    );
  });

  it("fora das janelas registradas pelo aluno fala leve agora, não espera", () => {
    const base = plan();
    const result = plan(
      {},
      { mentorDeliveryWindows: [{ hour: 20, minute: 0 }] },
    );
    expect(result.verdict.choices.length).toBe(base.verdict.choices.length);
    expect(
      result.decisionAudit.choices.every(
        (row) => row.when.moment === "forma_leve_agora",
      ),
    ).toBe(true);
    expect(result.decisionAudit.choices[0].when.reasons.join(" ")).toContain(
      "janela é preferência, não portão",
    );
  });
});
