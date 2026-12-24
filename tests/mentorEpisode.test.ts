import { describe, expect, it } from "vitest";
import {
  availableMentorAction,
  nextMentorOpportunity,
  reconcileMentorProgress,
} from "@shared/mentorEpisode";
import { declaredStudyPreference, upsertFact } from "@shared/mentorMemory";
import { decideMentorFollowUpChat } from "@shared/mentorFollowUp";
import type { MentorOpportunityRecord, Revision } from "@shared/types";

const now = Date.parse("2026-12-24T16:00:00Z");
const stamp = (offset = 0) => new Date(now + offset).toISOString();
const row: MentorOpportunityRecord = {
  id: 1,
  userId: 1,
  state: "offered",
  key: "episodio",
  kind: "revisao_vencendo",
  topicId: 3,
  urgency: 0.9,
  evidence: [],
  createdAt: stamp(-100),
  validUntil: stamp(3_600_000),
  prepared: {
    type: "revisao",
    revisionIds: [1, 2],
    route: "/revisions?topicId=3",
    count: 2,
  },
};
const revision = (id: number, completedAt: string | null): Revision => ({
  id,
  userId: 1,
  topicId: 3,
  type: "revision",
  scheduledDate: "2026-12-23",
  revisionNumber: 1,
  ignored: false,
  completed: Boolean(completedAt),
  completedAt,
  createdAt: stamp(-5000),
  updatedAt: stamp(),
});

describe("episódios do Mentor", () => {
  it("aceita só material que continua disponível e ainda não foi feito", () => {
    const plan = availableMentorAction(row, {
      revisions: [revision(1, stamp(-50)), revision(2, null)],
      errors: [],
      settings: {},
      now,
    });
    expect(plan).toMatchObject({
      revisionIds: [2],
      count: 1,
      route: "/revisions?revisoes=2&topicId=3",
    });
  });

  it("reações adiadas são reavaliadas, preservando o mesmo episódio", () => {
    const snoozed = {
      ...row,
      state: "snoozed" as const,
      snoozedUntil: stamp(-100),
      validUntil: stamp(-50),
    };
    const data = { attempts: [], errors: [], settings: {}, now };
    expect(
      nextMentorOpportunity(snoozed, {
        ...data,
        revisions: [revision(1, null)],
      }),
    ).toMatchObject({ state: "offered", prepared: { revisionIds: [1] } });
    expect(
      nextMentorOpportunity(snoozed, {
        ...data,
        revisions: [revision(1, stamp(-50))],
      }),
    ).toEqual({ state: "expired" });
  });

  it("uma conclusão antiga não conta como resultado da aceitação", () => {
    const selected = {
      ...row,
      state: "accepted" as const,
      reactionAt: stamp(-50),
    };
    expect(
      reconcileMentorProgress(selected, [revision(1, stamp(-1000))], [], now),
    ).toBeNull();
    expect(
      reconcileMentorProgress(
        selected,
        [revision(1, stamp(-1)), revision(2, stamp())],
        [],
        now,
      ),
    ).toMatchObject({ completedAt: stamp(), completedCount: 2 });
  });

  it("preserva uma correção explícita quando volta uma inferência", () => {
    const preference = declaredStudyPreference(
      "Prefiro estudar no começo da tarde.",
    )!;
    const original = {
      ...preference,
      id: 7,
      source: "derived",
      value: "estudar pela noite",
      lastSeen: stamp(-500),
    };
    const revised = upsertFact([original], preference, now);
    expect(revised.fact).toMatchObject({
      id: 7,
      source: "user",
      value: "estudar no começo da tarde",
    });
    expect(upsertFact(revised.facts, original, now + 10).fact).toEqual(
      revised.fact,
    );
  });

  it("resolve referência demonstrativa com um candidato e pergunta com dois", () => {
    const input = {
      message: "Pode desmarcar esse lembrete?",
      now,
      pendingToday: 1,
    };
    const agenda = { id: 4, at: now + 60_000, literalText: "janela azul" };
    expect(
      decideMentorFollowUpChat({ ...input, pendingItems: [agenda] }),
    ).toMatchObject({ action: "cancel", targetIds: [4] });
    expect(
      decideMentorFollowUpChat({
        ...input,
        pendingItems: [agenda, { ...agenda, id: 5 }],
      }),
    ).toMatchObject({ action: "reply", reason: "alvo_ambiguo" });
  });
});
