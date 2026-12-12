/** @vitest-environment node */
/**
 * Contrato barato do adendo P0: a coleção mentorFinding existe vazia e a
 * forma do candidato aceita relação com dois sujeitos, sem mudar o unário.
 */
import { describe, expect, it } from "vitest";
import { MENTOR_RELATIONS, type MentorFindingRecord } from "@shared/types";
import {
  buildCatalogCandidates,
  candidateSubjectKey,
  isMentorRelation,
  type MentorCatalogCandidate,
} from "@shared/mentorCatalog";
import { buildStudentFacts } from "@shared/mentorFacts";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  decideMentorVerdict,
  type MentorVerdictInput,
} from "@shared/mentorVerdict";
import { normalizeDatabase } from "../server/storage/normalize";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

function fixture() {
  const model = buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
  const facts = buildStudentFacts({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    declaredFacts: [],
    model,
    now: mentorProactiveNow,
  });
  return {
    facts,
    candidates: buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
    }),
  };
}

function input(candidate: MentorCatalogCandidate): MentorVerdictInput {
  const { facts } = fixture();
  return {
    cycleId: "addendum",
    now: mentorProactiveNow,
    hour: 12,
    quietHours: { enabled: true, fromHour: 22, toHour: 7 },
    candidates: [candidate],
    facts: facts as any,
    deliveries: [],
    reactions: [],
    disjuntor: { deliveriesToday: 0, maxPerDay: 24 },
  };
}

describe("mentorFinding vazia", () => {
  it("nasce vazia no normalize, sem backfill", () => {
    const normalized = normalizeDatabase({
      users: [],
      disciplines: [],
      topics: [],
      revisions: [],
      counters: {},
    });
    expect(normalized.db.mentorFinding).toEqual([]);
    expect(normalized.db.studentFact).toEqual([]);
  });

  it("o contrato aceita a linha do funil sem escrever no P0", () => {
    const row: MentorFindingRecord = {
      id: 1,
      userId: 7,
      shapeKey: "contraste|accuracy×minutes_by_hit|discipline",
      instanceKey: "contraste|accuracy×minutes_by_hit|discipline|D7,D3",
      relation: "contraste",
      factKeys: ["D7|accuracy|7d", "D7|minutes_by_hit|7d"],
      subjects: [
        { kind: "discipline", id: 7, name: "Português", attribute: "accuracy" },
        {
          kind: "discipline",
          id: 3,
          name: "Constitucional",
          attribute: "minutes_by_hit",
        },
      ],
      group: "discipline:7",
      name: "velocidade_x_acerto_entre_materias",
      packetHash: "abc123",
      declaredMateriality: { value: 43, unit: "ratio_delta" },
      recomputedMateriality: { value: 43, unit: "ratio_delta" },
      text: "Texto auditável.",
      state: "discovered",
      firstSeenAt: new Date(mentorProactiveNow).toISOString(),
      lastSeenAt: new Date(mentorProactiveNow).toISOString(),
      timesSeen: 1,
      distinctDays: 1,
      timesDelivered: 0,
      timesAccepted: 0,
      timesDismissed: 0,
      promotedAt: null,
      spec: null,
    };
    expect(row.state).toBe("discovered");
    expect(row.subjects).toHaveLength(2);
  });
});

describe("relação no candidato", () => {
  it("fecha o vocabulário nos seis tipos do desenho", () => {
    expect(MENTOR_RELATIONS).toEqual([
      "contraste",
      "derivada_cruzada",
      "padrao_condicional",
      "contradicao_multipla",
      "defasagem",
      "regime",
    ]);
    expect(isMentorRelation("contraste")).toBe(true);
    expect(isMentorRelation("outra")).toBe(false);
  });

  it("aceita dois sujeitos e relation sem mudar o texto", () => {
    const unary = fixture().candidates[0];
    const relational: MentorCatalogCandidate = {
      ...unary,
      source: "discovery",
      relation: "contraste",
      attributeB: "minutes_by_hit",
      subjects: [
        { kind: "discipline", id: 7, name: "Português", attribute: "accuracy" },
        {
          kind: "discipline",
          id: 3,
          name: "Constitucional",
          attribute: "minutes_by_hit",
        },
      ],
    };
    expect(candidateSubjectKey(relational.subjects![0])).toBe(
      "discipline:7|accuracy",
    );
    const verdict = decideMentorVerdict(input(relational));
    expect(verdict.action).toBe("speak");
    expect(verdict.chosen?.relation).toBe("contraste");
    expect(verdict.chosen?.subjects).toHaveLength(2);
    expect(verdict.chosen?.text).toBe(
      decideMentorVerdict(input(unary)).chosen?.text,
    );
  });

  it("o candidato unário continua com o mesmo comportamento", () => {
    const unary = fixture().candidates[0];
    const legacy = { ...unary };
    delete legacy.source;
    delete legacy.subjects;
    const before = decideMentorVerdict(input(legacy));
    const after = decideMentorVerdict(input(unary));
    expect(after.action).toBe(before.action);
    expect(after.chosen?.candidateKey).toBe(before.chosen?.candidateKey);
    expect(after.chosen?.text).toBe(before.chosen?.text);
    expect(after.chosen?.reason).toBe(before.chosen?.reason);
    expect(after.chosen?.score).toBe(before.chosen?.score);
    expect(after.rejected).toEqual(before.rejected);
  });
});
