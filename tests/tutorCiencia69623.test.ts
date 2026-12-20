import { describe, it, expect } from "vitest";
import {
  buildTaskFeedback,
  decideTutorMove,
  deriveAssistanceLevel,
  findPersonFocusedFeedback,
  isTaskFocusedFeedback,
  needsUnaidedVariant,
  pickVariantQuestion,
  summarizeAssistance,
} from "../shared/tutorPolicy";
import {
  confidenceLabel,
  feedbackModeForStudyMode,
  studyModeLabel,
  studyModePolicy,
} from "../shared/feedbackMode";
import {
  isHighConfidenceError,
  mergeQuestionErrorReview,
  normalizeQuestionErrorReview,
  recordErrorInterventionUse,
  variantRetestQueue,
} from "../shared/errorNotebook";
import { guardTutorReply } from "../server/tutorGuard";

describe("C1 tentativa registrada antes da resposta", () => {
  it("sem tentativa registrada, só dica graduada mesmo com contador alto", () => {
    const move = decideTutorMove({
      intent: "answer_request",
      studentAttempts: 9,
      alreadyExplained: false,
      hasRegisteredAttempt: false,
    });
    expect(move.mayRevealAnswer).toBe(false);
    expect(move.requiresRegisteredAttempt).toBe(true);
    expect(move.hintLevel).toBeLessThanOrEqual(1);
  });

  it("erro registrado + por que errei libera feedback elaborativo fora do simulado", () => {
    const move = decideTutorMove({
      intent: "explain",
      studentAttempts: 1,
      alreadyExplained: false,
      hasRegisteredAttempt: true,
      attemptOutcome: "wrong",
      intervention: "por_que_errei",
      studyMode: "aprendizagem",
    });
    expect(move.kind).toBe("full_explanation");
    expect(move.mayRevealAnswer).toBe(true);
    expect(move.nextStep).toMatch(/variante sem ajuda/i);
  });

  it("no simulado fiel nada revela durante o bloco", () => {
    const move = decideTutorMove({
      intent: "explain",
      studentAttempts: 5,
      alreadyExplained: false,
      hasRegisteredAttempt: true,
      attemptOutcome: "wrong",
      intervention: "por_que_errei",
      studyMode: "simulado",
    });
    expect(move.mayRevealAnswer).toBe(false);
  });

  it("ajuda pede variante sem ajuda; variante é outro item do mesmo tópico", () => {
    expect(needsUnaidedVariant({ assisted: true, correct: true })).toBe(true);
    expect(needsUnaidedVariant({ assisted: false, correct: true })).toBe(
      false,
    );
    const variant = pickVariantQuestion(
      { id: 1, topicId: 7, statement: "Questão original sobre prazos." },
      [
        { id: 1, topicId: 7, statement: "Questão original sobre prazos." },
        { id: 2, topicId: 9, statement: "Outro tópico qualquer." },
        { id: 3, topicId: 7, statement: "Variante sobre prazos no processo." },
      ],
    );
    expect(variant?.id).toBe(3);
    expect(
      pickVariantQuestion({ id: 1, topicId: 7 }, [
        { id: 2, topicId: 8, statement: "Sem item do tópico." },
      ]),
    ).toBeNull();
  });

  it("acerto sem IA separado do assistido; legado fica desconhecido", () => {
    const summary = summarizeAssistance([
      { answered: true, correct: true, assisted: false },
      { answered: true, correct: false, assisted: false },
      { answered: true, correct: true, assisted: true },
      { answered: true, correct: true },
      { answered: false, correct: false, assisted: false },
    ]);
    expect(summary.unaided).toEqual({
      answered: 2,
      correct: 1,
      accuracy: 50,
    });
    expect(summary.assisted).toEqual({
      answered: 1,
      correct: 1,
      accuracy: 100,
    });
    expect(summary.unknown.answered).toBe(1);
  });
});

describe("C3 confiança e distrator", () => {
  it("rótulos chute/parcial/seguro sobre os valores históricos", () => {
    expect(confidenceLabel("chute")).toBe("Chute");
    expect(confidenceLabel("acho")).toBe("Parcial");
    expect(confidenceLabel("certeza")).toBe("Seguro");
  });

  it("erro seguro pré-gabarito fura a fila de reteste variante", () => {
    const queue = variantRetestQueue(
      [
        {
          id: 1,
          createdAt: "2026-12-01T09:00:00.000Z",
          reviewState: "pendente" as const,
          retestDueAt: "2026-12-02",
          confidence: "chute" as const,
          confidencePhase: "before_result" as const,
          userAnswer: "A",
        },
        {
          id: 2,
          createdAt: "2026-12-10T09:00:00.000Z",
          reviewState: "pendente" as const,
          retestDueAt: "2026-12-11",
          confidence: "certeza" as const,
          confidencePhase: "before_result" as const,
          chosenDistractor: "c",
        },
      ],
      "2026-12-20",
    );
    expect(queue.map((row) => row.error.id)).toEqual([2, 1]);
    expect(queue[0].highConfidence).toBe(true);
    expect(queue[0].review.chosenDistractor).toBe("C");
  });

  it("confiança pós-gabarito não vira erro seguro; legado lê distrator do userAnswer", () => {
    expect(
      isHighConfidenceError({
        confidence: "certeza",
        confidencePhase: "after_result",
      }),
    ).toBe(false);
    const legacy = normalizeQuestionErrorReview({ userAnswer: "d" });
    expect(legacy.chosenDistractor).toBe("D");
    expect(legacy.confidence).toBeNull();
  });

  it("merge preserva confiança, distrator e intervenções dos dois lados", () => {
    const merged = mergeQuestionErrorReview(
      {
        createdAt: "2026-12-10T09:00:00.000Z",
        confidence: "certeza",
        confidencePhase: "before_result",
        chosenDistractor: "B",
        errorInterventions: [
          { kind: "dica", at: "2026-12-10T10:00:00.000Z" },
        ],
      },
      {
        createdAt: "2026-12-10T09:00:00.000Z",
        reviewState: "revisado",
        reviewStateUpdatedAt: "2026-12-12T09:00:00.000Z",
        errorInterventions: [
          { kind: "exemplo", at: "2026-12-12T10:00:00.000Z" },
        ],
      },
    );
    expect(merged.reviewState).toBe("revisado");
    expect(merged.confidence).toBe("certeza");
    expect(merged.chosenDistractor).toBe("B");
    expect(merged.errorInterventions.map((item) => item.kind)).toEqual([
      "dica",
      "exemplo",
    ]);
  });
});

describe("C6 feedback tarefa/processo/próximo passo", () => {
  it("detecta elogio à pessoa, apelido e culpa em formas variadas", () => {
    expect(findPersonFocusedFeedback("Você é muito inteligente!")).toContain(
      "elogio à pessoa",
    );
    expect(findPersonFocusedFeedback("Parabéns, mandou bem.")).toContain(
      "elogio à pessoa",
    );
    expect(findPersonFocusedFeedback("Boa, meu campeão.")).toContain(
      "apelido",
    );
    expect(findPersonFocusedFeedback("Isso foi culpa sua, preguiçoso.")).toContain(
      "culpa",
    );
    expect(
      isTaskFocusedFeedback(
        "Na tarefa: a marcada troca o prazo. No processo: o termo inicial decide. Próximo passo: variante sem ajuda.",
      ),
    ).toBe(true);
  });

  it("toda instrução do tutor carrega o formato e as proibições", () => {
    for (const attempts of [0, 1, 2, 3]) {
      const move = decideTutorMove({
        intent: "explain",
        studentAttempts: attempts,
        alreadyExplained: false,
      });
      expect(move.instruction).toMatch(/tarefa/i);
      expect(move.instruction).toMatch(/processo/i);
      expect(move.instruction).toMatch(/próximo passo/i);
      expect(move.instruction).toMatch(/sem elogio à pessoa/i);
      expect(move.instruction).toMatch(/não reescreva/i);
      expect(isTaskFocusedFeedback(move.instruction)).toBe(true);
      expect(isTaskFocusedFeedback(move.nextStep)).toBe(true);
    }
  });

  it("buildTaskFeedback descarta parte focada na pessoa", () => {
    const text = buildTaskFeedback({
      task: "você é brilhante",
      process: "a regra do prazo decide entre B e C",
      nextStep: "resolva a variante sem ajuda",
    });
    expect(text).not.toMatch(/brilhante/i);
    expect(text).toMatch(/No processo:/);
    expect(text).toMatch(/Próximo passo:/);
  });

  it("guarda troca resposta que entrega gabarito antes da liberação", () => {
    const move = decideTutorMove({
      intent: "hint",
      studentAttempts: 0,
      alreadyExplained: false,
      hasRegisteredAttempt: false,
    });
    const guarded = guardTutorReply("O gabarito é a letra B.", move);
    expect(guarded.toLowerCase()).not.toContain("gabarito");
    const praised = guardTutorReply(
      "Você é muito inteligente. Agora compare o prazo da marcada com o do enunciado.",
      move,
    );
    expect(praised).not.toMatch(/inteligente/i);
    expect(praised).toMatch(/compare o prazo/i);
  });
});

describe("M1 modos rotulados", () => {
  it("rótulo e comportamento de feedback por modo", () => {
    expect(studyModeLabel("diagnostico")).toMatch(/diagnóstico pré-teoria/i);
    expect(studyModeLabel("aprendizagem")).toMatch(/aprendizagem/i);
    expect(studyModeLabel("revisao")).toMatch(/revisão espaçada/i);
    expect(studyModeLabel("simulado")).toMatch(/simulado fiel/i);
    expect(studyModePolicy("aprendizagem").feedbackTiming).toBe(
      "immediate_elaborative",
    );
    expect(studyModePolicy("simulado").feedbackTiming).toBe("block_end");
    expect(studyModePolicy("simulado").tutorHelpDuring).toBe(false);
    expect(studyModePolicy("diagnostico").tutorHelpDuring).toBe(false);
    expect(feedbackModeForStudyMode("simulado")).toBe("block");
    expect(feedbackModeForStudyMode("revisao")).toBe("immediate");
  });
});

describe("M4 fading por tópico", () => {
  const unaided = (correct: boolean, day: string) => ({
    answered: true,
    correct,
    assisted: false,
    createdAt: `${day}T10:00:00.000Z`,
  });

  it("sem evidência sem ajuda, assistência é exemplo", () => {
    expect(deriveAssistanceLevel([])).toBe("exemplo");
    expect(
      deriveAssistanceLevel([
        { answered: true, correct: true, assisted: true },
        { answered: true, correct: true, assisted: true },
        { answered: true, correct: true, assisted: true },
        { answered: true, correct: true, assisted: true },
      ]),
    ).toBe("exemplo");
  });

  it("acerto sem ajuda no mesmo dia sobe só até lacunas", () => {
    const attempts = Array.from({ length: 8 }, () =>
      unaided(true, "2026-12-10"),
    );
    expect(deriveAssistanceLevel(attempts)).toBe("lacunas");
  });

  it("acerto atrasado sem ajuda em dias distintos retira a assistência", () => {
    const attempts = [
      ...Array.from({ length: 4 }, () => unaided(true, "2026-12-08")),
      ...Array.from({ length: 4 }, () => unaided(true, "2026-12-12")),
    ];
    expect(deriveAssistanceLevel(attempts)).toBe("sozinho");
  });

  it("erros recentes sem ajuda puxam a assistência de volta", () => {
    const attempts = [
      ...Array.from({ length: 5 }, () => unaided(true, "2026-12-08")),
      unaided(false, "2026-12-12"),
      unaided(false, "2026-12-12"),
      unaided(false, "2026-12-12"),
    ];
    expect(deriveAssistanceLevel(attempts)).toBe("exemplo");
  });
});

describe("M8 intervenção no erro", () => {
  it("uso da intervenção fica registrado no erro, sem duplicar", () => {
    const at = Date.parse("2026-12-20T12:00:00.000Z");
    const once = recordErrorInterventionUse({ createdAt: "2026-12-19" }, "dica", at);
    const twice = recordErrorInterventionUse(once, "dica", at);
    expect(twice.errorInterventions).toHaveLength(1);
    const other = recordErrorInterventionUse(twice, "por_que_errei", at + 1000);
    expect(other.errorInterventions.map((item) => item.kind)).toEqual([
      "dica",
      "por_que_errei",
    ]);
  });

  it("exemplo análogo antes da tentativa só no nível exemplo do fading", () => {
    const withExample = decideTutorMove({
      intent: "hint",
      studentAttempts: 0,
      alreadyExplained: false,
      hasRegisteredAttempt: false,
      intervention: "exemplo",
      assistanceLevel: "exemplo",
    });
    expect(withExample.kind).toBe("principle");
    expect(withExample.mayRevealAnswer).toBe(false);
    const alone = decideTutorMove({
      intent: "hint",
      studentAttempts: 0,
      alreadyExplained: false,
      hasRegisteredAttempt: false,
      intervention: "exemplo",
      assistanceLevel: "sozinho",
    });
    expect(alone.kind).toBe("hint");
    expect(alone.hintLevel).toBe(1);
  });
});
