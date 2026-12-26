/** @vitest-environment node */
/**
 * P0: a tabela de fatos cobre os 22 atributos da v1 e é reconstruível.
 * A mesma entrada produz as mesmas linhas, sem relógio escondido.
 */
import { describe, expect, it } from "vitest";
import {
  STUDENT_FACT_ATTRIBUTES,
  buildStudentFacts,
} from "@shared/mentorFacts";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

function input() {
  const topics = mentorProactiveTopics.map((topic, index) =>
    index === 0
      ? {
          ...topic,
          performance: {
            ...topic.performance!,
            incidencia: 0.72,
            history: [
              { date: "2026-11-20", accuracy: 58, questionsResolved: 6 },
              { date: "2026-12-05", accuracy: 32, questionsResolved: 12 },
            ],
          },
        }
      : topic,
  );
  const revisions = mentorProactiveRevisions.map((revision) =>
    revision.id === 301 ? { ...revision, recallRating: 2 as const } : revision,
  );
  const errors = mentorProactiveErrors.map((error, index) => ({
    ...error,
    errorOrigin: (index < 3 ? "attention" : "theory") as "attention" | "theory",
    distractorPattern: "absolutist" as const,
  }));
  const model = buildMentorStudentModel({
    topics,
    disciplines: mentorProactiveDisciplines,
    revisions,
    errors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
  return {
    topics,
    disciplines: mentorProactiveDisciplines,
    revisions,
    errors,
    settings: mentorProactiveSettings,
    declaredFacts: [
      {
        id: 1,
        userId: 1,
        kind: "goal" as const,
        key: "meta_diaria",
        value: "quero 120 minutos por dia",
        confidence: 0.9,
        source: "chat",
        firstSeen: "2026-12-01T10:00:00.000Z",
        lastSeen: "2026-12-08T10:00:00.000Z",
        timesSeen: 2,
      },
    ],
    attempts: [
      {
        id: "a1",
        topicId: 2,
        disciplineId: 2,
        confidence: "certeza" as const,
        confidencePhase: "before_result" as const,
        answered: true,
        createdAt: new Date(mentorProactiveNow).toISOString(),
        correct: false,
      },
      {
        id: "a2",
        topicId: 2,
        disciplineId: 2,
        confidence: "certeza" as const,
        confidencePhase: "before_result" as const,
        answered: true,
        createdAt: new Date(mentorProactiveNow).toISOString(),
        correct: false,
      },
    ],
    flashcards: [
      {
        id: 1,
        nextReviewDate: "2026-12-01",
        archived: false,
      },
      {
        id: 2,
        nextReviewDate: "2026-12-20",
        archived: false,
      },
    ],
    essays: [
      {
        id: 1,
        correction: {
          errors: [{ type: "concordância" }, { type: "concordância" }],
        },
      },
    ],
    model,
    now: mentorProactiveNow,
  };
}

describe("studentFacts v1", () => {
  it("cobre os 22 atributos da v1", () => {
    const facts = buildStudentFacts(input() as any);
    const attributes = new Set(facts.map((fact) => fact.attribute));
    for (const attribute of STUDENT_FACT_ATTRIBUTES) {
      expect(attributes.has(attribute), attribute).toBe(true);
    }
  });

  it("toda linha tem origem, amostra e confiança calculada", () => {
    const facts = buildStudentFacts(input() as any);
    expect(facts.length).toBeGreaterThan(20);
    for (const fact of facts) {
      expect(fact.key).toBeTruthy();
      expect(fact.source).toBeTruthy();
      expect(fact.observedAt).toBeTruthy();
      expect(fact.samples).toBeGreaterThanOrEqual(0);
      expect(fact.confidence).toBeGreaterThanOrEqual(0);
      expect(fact.confidence).toBeLessThanOrEqual(1);
    }
  });

  it("recomeçar do zero devolve exatamente as mesmas linhas", () => {
    const first = buildStudentFacts(input() as any);
    const second = buildStudentFacts(input() as any);
    expect(second).toEqual(first);
  });

  it("guarda a chave do fato declarado, sem colidir dois fatos", () => {
    const base = input();
    const facts = buildStudentFacts({
      ...base,
      declaredFacts: [
        ...base.declaredFacts,
        {
          ...base.declaredFacts[0],
          id: 2,
          key: "concurso_alvo",
          value: "PF",
        },
      ],
    } as any);
    const declared = facts.filter((fact) => fact.attribute === "declared_fact");
    expect(declared).toHaveLength(2);
    expect(new Set(declared.map((fact) => fact.key)).size).toBe(2);
  });
});
