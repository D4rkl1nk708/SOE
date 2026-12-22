/** @vitest-environment node */
/**
 * Wiring do big release: módulos novos ligados aos caminhos reais.
 * buildMentorFullContext ganha learnerState/memoryLayers/snapshotHash/srl
 * a partir dos dados do contexto, e a eficácia ganha o resumo de
 * intervenção (taxonomia necessidade × intensidade + desfecho hierárquico).
 * Fixtures sintéticas.
 */
import { describe, expect, it } from "vitest";
import {
  buildMentorFullContext,
  type MentorContextInput,
} from "../shared/mentorContext";
import {
  aggregateMentorEfficacy,
  buildMentorEfficacyPanel,
} from "../shared/mentorEfficacy";

const NOW = Date.parse("2026-12-22T12:00:00");
const DAY = 86_400_000;

function contextSeed(overrides: MentorContextInput = {}): MentorContextInput {
  return {
    now: NOW,
    settings: {},
    disciplines: [{ id: 1, name: "Português" }],
    topics: [
      {
        id: 11,
        disciplineId: 1,
        name: "Crase",
        performance: { questionsResolved: 40, accuracy: 40 },
      },
      {
        id: 12,
        disciplineId: 1,
        name: "Concordância",
        performance: { questionsResolved: 30, accuracy: 50 },
      },
    ],
    errors: [
      { id: 1, topicId: 11, disciplineId: 1, createdAt: "2026-12-21T10:00:00" },
      { id: 2, topicId: 11, disciplineId: 1, createdAt: "2026-12-20T10:00:00" },
      { id: 3, topicId: 11, disciplineId: 1, createdAt: "2026-12-19T10:00:00" },
    ],
    ...overrides,
  };
}

describe("wiring contexto: learnerState, memoryLayers, snapshotHash, srl", () => {
  it("erros datados viram tentativas incorretas; tópico fraco sem erro fica sem evidência", () => {
    const context = buildMentorFullContext(contextSeed());
    const state = context.learnerState!;
    expect(state).toBeDefined();
    expect(state.incorrectAttempts).toBe(3);
    expect(state.basis).toContain("nenhum acerto foi inventado");
    const crase = state.topics.find(
      (topic) => topic.topic === "Português > Crase",
    )!;
    expect(crase.attempts).toBe(3);
    expect(crase.correct).toBe(0);
    expect(crase.mastery).toBe(0);
    const concordancia = state.topics.find(
      (topic) => topic.topic === "Português > Concordância",
    )!;
    expect(concordancia.attempts).toBe(0);
    expect(concordancia.mastery).toBeNull();
    expect(state.weakTopicsWithoutEvidence).toContain(
      "Português > Concordância",
    );

    const layers = context.memoryLayers!;
    expect(layers.episodic).toHaveLength(3);
    expect(layers.episodic.every((entry) => entry.kind === "error")).toBe(true);
    expect(layers.semantic.map((entry) => entry.topic)).toContain(
      "Português > Crase",
    );
    expect(layers.procedural).toEqual([]);
  });

  it("snapshotHash estável sem mudança de dado e muda com erro novo", () => {
    const first = buildMentorFullContext(contextSeed());
    const again = buildMentorFullContext(
      contextSeed({ now: NOW + 60 * 60 * 1000 }),
    );
    expect(first.snapshotHash).toBeTruthy();
    expect(again.snapshotHash).toBe(first.snapshotHash);
    const changed = buildMentorFullContext(
      contextSeed({
        errors: [
          ...(contextSeed().errors ?? []),
          {
            id: 4,
            topicId: 12,
            disciplineId: 1,
            createdAt: "2026-12-22T09:00:00",
          },
        ],
      }),
    );
    expect(changed.snapshotHash).not.toBe(first.snapshotHash);
    expect(changed.learnerState!.incorrectAttempts).toBe(4);
  });

  it("srl null declarado sem estimativa; com wrapper, confronta com faixa e base", () => {
    const semEstimativa = buildMentorFullContext(contextSeed());
    expect(semEstimativa.srl).toBeNull();
    expect(semEstimativa.promptBlock).toContain(
      "nenhum simulado com previsão/estimativa registrada",
    );
    expect(semEstimativa.promptBlock).toContain("abstenha-se de afirmar");

    const comEstimativa = buildMentorFullContext(
      contextSeed({
        mockExams: [
          {
            id: 1,
            name: "Simulado anterior",
            date: "2026-12-01",
            correct: 30,
            wrong: 20,
            blank: 0,
            totalQuestions: 50,
            status: "completed",
          },
          {
            id: 2,
            name: "Simulado recente",
            date: "2026-12-15",
            correct: 20,
            wrong: 30,
            blank: 0,
            totalQuestions: 50,
            status: "completed",
            wrapper: { predictedPct: 70 },
          },
        ],
      }),
    );
    expect(comEstimativa.srl).not.toBeNull();
    expect(comEstimativa.srl!.estimatePct).toBe(70);
    expect(comEstimativa.srl!.outcomePct).toBe(40);
    expect(comEstimativa.srl!.verdict).toBe("estimativa_acima_do_resultado");
    expect(comEstimativa.srl!.forecast.basisCount).toBe(1);
    expect(comEstimativa.srl!.forecast.basisLabel).toContain("simulados");
    expect(comEstimativa.srl!.text).toContain("faixa");
    expect(comEstimativa.promptBlock).toContain("Calibração estimativa");
  });

  it("prompt cita estado, hash e fonte; contexto vazio declara ausência", () => {
    const context = buildMentorFullContext(contextSeed());
    expect(context.promptBlock).toContain("Estado estruturado do aluno");
    expect(context.promptBlock).toContain("Português > Crase");
    expect(context.promptBlock).toContain(context.snapshotHash!);
    expect(context.promptBlock).toContain("[fonte: caderno_erros]");
    expect(context.promptBlock).toContain("Memória em camadas");

    const empty = buildMentorFullContext({ now: NOW });
    expect(empty.learnerState!.incorrectAttempts).toBe(0);
    expect(empty.learnerState!.topics).toEqual([]);
    expect(empty.memoryLayers!.episodic).toEqual([]);
    expect(empty.srl).toBeNull();
    expect(empty.snapshotHash).toBeTruthy();
  });
});

describe("wiring eficácia: taxonomia e desfecho hierárquico", () => {
  const at = (daysAgo: number, hour = 10) =>
    new Date(NOW - daysAgo * DAY).setHours(hour, 0, 0, 0);

  function efficacySeed() {
    return aggregateMentorEfficacy({
      now: NOW,
      delivered: [
        { messageId: 1, intent: "revisao_vencida", at: at(3) },
        { messageId: 2, intent: "revisao_vencida", at: at(2) },
        { messageId: 3, intent: "revisao_vencida", at: at(1) },
        { messageId: 4, intent: "revisao_vencida", at: at(0) },
        { messageId: 5, intent: "erro_reteste", at: at(1) },
      ],
      feedback: [
        {
          type: "ignored",
          messageId: 1,
          at: new Date(at(3, 12)).toISOString(),
        },
        {
          type: "ignored",
          messageId: 2,
          at: new Date(at(2, 12)).toISOString(),
        },
        {
          type: "ignored",
          messageId: 3,
          at: new Date(at(1, 12)).toISOString(),
        },
        {
          type: "dismissed",
          messageId: 4,
          at: new Date(at(0, 12)).toISOString(),
        },
        { type: "opened", messageId: 5, at: new Date(at(1, 11)).toISOString() },
      ],
      studyAt: [at(1) + 30 * 60_000],
      completedAt: [at(1) + 50 * 60_000],
      attempts: [
        // Acerto sem ajuda depois do recado de erro_reteste (marcador real).
        { at: at(0, 9), correct: true, assisted: false, topicId: 11 },
        // Sem marcador: nunca vira "sem IA".
        { at: at(0, 8), correct: true, assisted: null, topicId: 11 },
      ],
    });
  }

  it("classifica necessidade × intensidade por intent a partir da entrega real", () => {
    const efficacy = efficacySeed();
    const intervention = efficacy.intervention!;
    expect(intervention).toBeDefined();
    expect(intervention.basis).toContain("assisted=false");

    const revisao = intervention.byIntent.find(
      (row) => row.intent === "revisao_vencida",
    )!;
    expect(revisao.delivered).toBe(4);
    expect(revisao.ignored).toBe(3);
    expect(revisao.dismissed).toBe(1);
    expect(revisao.need).toBe("bloqueio");
    expect(revisao.intensityBand).toBe("media");
    expect(revisao.needScores.bloqueio).toBeGreaterThan(0);

    const erro = intervention.byIntent.find(
      (row) => row.intent === "erro_reteste",
    )!;
    expect(erro.need).toBe("oportunidade");
    expect(erro.intensityBand).toBe("forte");

    const taxonomyDelivered = intervention.taxonomy.reduce(
      (sum, cell) => sum + cell.delivered,
      0,
    );
    expect(taxonomyDelivered).toBe(5);
    expect(
      intervention.taxonomy.some(
        (cell) => cell.need === "bloqueio" && cell.intensityBand === "media",
      ),
    ).toBe(true);
  });

  it("desfecho hierárquico: acerto sem ajuda manda; sem marcador não presume", () => {
    const intervention = efficacySeed().intervention!;
    expect(intervention.outcome.total).toBe(5);
    expect(intervention.outcome.byTier.acerto_sem_ajuda).toBeGreaterThan(0);
    expect(intervention.unaidedMarker).toEqual({
      sample: 1,
      correct: 1,
      available: true,
    });

    const semMarcador = aggregateMentorEfficacy({
      now: NOW,
      delivered: [{ messageId: 1, intent: "erro_reteste", at: at(1) }],
      feedback: [
        { type: "opened", messageId: 1, at: new Date(at(1, 11)).toISOString() },
      ],
      studyAt: [at(1) + 30 * 60_000],
      attempts: [{ at: at(0, 9), correct: true, assisted: null }],
    });
    expect(semMarcador.intervention!.unaidedMarker.available).toBe(false);
    expect(semMarcador.intervention!.outcome.byTier.acerto_sem_ajuda).toBe(0);
    expect(semMarcador.intervention!.outcome.unaidedCorrectRate).toBeNull();
    expect(semMarcador.gaps).toContain("acerto_sem_ia_sem_marcador");
  });

  it("painel também carrega o resumo de intervenção", () => {
    const panel = buildMentorEfficacyPanel({
      now: NOW,
      agenda: [
        {
          messageId: 1,
          intent: "revisao_vencida",
          deliveredAt: new Date(at(1)).toISOString(),
          at: new Date(at(1)).toISOString(),
        },
      ],
      turns: [],
      feedback: [
        {
          type: "ignored",
          messageId: 1,
          at: new Date(at(1, 12)).toISOString(),
        },
      ],
      settings: {},
      attempts: [
        {
          createdAt: new Date(at(0, 9)).toISOString(),
          correct: false,
          assisted: false,
          topicId: 11,
        },
      ],
    });
    expect(panel.intervention).toBeDefined();
    expect(panel.intervention!.byIntent[0].intent).toBe("revisao_vencida");
    expect(panel.intervention!.outcome.byTier.errou_sem_ajuda).toBe(1);
    expect(panel.experiments.length).toBeGreaterThan(0);
  });
});
