import { describe, expect, it } from "vitest";
import type { MentorOpportunityRecord } from "@shared/types";
import { detectMentorEvents } from "@shared/mentorEvents";
import { prepareMentorOpportunity } from "@shared/mentorOpportunity";
import {
  MENTOR_CARD_THRESHOLD,
  MENTOR_DECISION_REASONS,
  MENTOR_PUSH_HORIZON_MS,
  MENTOR_PUSH_THRESHOLD,
  decideMentorOpportunity,
  mentorPushHorizonEnd,
  mentorRepeatIgnored,
  type MentorDecision,
} from "@shared/mentorDecision";
import {
  mentorProactiveErrors,
  mentorProactiveModel,
  mentorProactiveNow,
  mentorProactiveRevisions,
} from "./mentorProactiveFixture";

const model = mentorProactiveModel();
const event = detectMentorEvents(model, mentorProactiveNow).find(
  (row) => row.kind === "revisao_vencendo" && row.topicId === 1,
)!;
const opportunity = prepareMentorOpportunity({
  event,
  model,
  revisions: mentorProactiveRevisions,
  errors: mentorProactiveErrors,
  now: mentorProactiveNow,
})!;

const rhythm = { pushesLeft: 3, questionToday: false, lastPushAt: null };

function decide(
  channel: "card" | "push",
  now = mentorProactiveNow,
  extra: Partial<Parameters<typeof decideMentorOpportunity>[0]> = {},
): MentorDecision {
  return decideMentorOpportunity({
    opportunity,
    model,
    now,
    channel,
    history: [],
    rhythm,
    ...extra,
  });
}

function record(
  overrides: Partial<MentorOpportunityRecord>,
): MentorOpportunityRecord {
  return {
    id: 1,
    userId: 1,
    key: opportunity.key,
    kind: opportunity.kind,
    state: "prepared",
    createdAt: new Date(mentorProactiveNow).toISOString(),
    validUntil: new Date(opportunity.validUntil).toISOString(),
    urgency: opportunity.urgency,
    evidence: opportunity.evidence,
    prepared: opportunity.prepared,
    ...overrides,
  };
}

describe("mentorDecision: gates, score e motivo", () => {
  it("motivos são uma constante, não string solta", () => {
    expect(MENTOR_DECISION_REASONS).toContain("stale");
    expect(MENTOR_DECISION_REASONS).not.toContain("quiet_hours");
    expect(new Set(MENTOR_DECISION_REASONS).size).toBe(
      MENTOR_DECISION_REASONS.length,
    );
  });

  it("item forte passa no card e no push com score auditável", () => {
    const card = decide("card");
    expect(card.action).toBe("send");
    expect(card.score).toBeGreaterThanOrEqual(MENTOR_CARD_THRESHOLD);
    expect(card.breakdown.urgency).toBeGreaterThan(0);
    expect(card.breakdown.value).toBe(1);
    const push = decide("push");
    expect(push.action).toBe("send");
    expect(push.score).toBeGreaterThanOrEqual(MENTOR_PUSH_THRESHOLD);
  });

  it("item vencido vira stale", () => {
    const late = { ...opportunity, validUntil: mentorProactiveNow - 1 };
    const result = decideMentorOpportunity({
      opportunity: late,
      model,
      now: mentorProactiveNow,
      channel: "card",
      history: [],
      rhythm,
    });
    expect(result.reason).toBe("stale");
  });

  it("23h e 3h não bloqueiam nada: sem silêncio noturno", () => {
    const at23 = new Date(2026, 11, 8, 23, 0, 0).getTime();
    expect(decide("push", at23).action).toBe("send");
    expect(decide("card", at23).action).toBe("send");
    // Recado às 3h entrega igual (ordem do dono: sem silêncio noturno).
    const at3 = new Date(2026, 11, 8, 3, 0, 0).getTime();
    expect(decide("push", at3).action).toBe("send");
    expect(decide("card", at3).action).toBe("send");
    expect(MENTOR_DECISION_REASONS).not.toContain("quiet_hours");
  });

  it("dia da prova bloqueia os dois canais", () => {
    const examModel = { ...model, daysToExam: 0 };
    const result = decideMentorOpportunity({
      opportunity,
      model: examModel,
      now: mentorProactiveNow,
      channel: "card",
      history: [],
      rhythm,
    });
    expect(result.reason).toBe("not_useful_now");
  });

  it("ritmo de push zerado não cala (sem teto de quantidade)", () => {
    // Sem teto/cooldown (ordem do dono): pushesLeft é medição, não portão.
    const result = decide("push", mentorProactiveNow, {
      rhythm: { pushesLeft: 0, questionToday: false, lastPushAt: null },
    });
    expect(result.action).toBe("send");
    expect(result.reason).not.toBe("ritmo");
  });

  it("pergunta já feita hoje não consome orçamento nenhum", () => {
    const result = decide("push", mentorProactiveNow, {
      rhythm: { pushesLeft: 3, questionToday: true, lastPushAt: null },
    });
    expect(result.action).toBe("send");
    expect(result.reason).not.toBe("ritmo");
  });

  it("mesma key aceita nos últimos 7 dias não volta", () => {
    const result = decide("card", mentorProactiveNow, {
      history: [
        record({
          state: "accepted",
          reactionAt: new Date(
            mentorProactiveNow - 3 * 86_400_000,
          ).toISOString(),
        }),
      ],
    });
    expect(result.reason).toBe("already_handled");
  });

  it("duas dispensas do tipo são medição, não bloqueio de 14 dias", () => {
    const history = [
      record({
        id: 1,
        key: "revisao_vencendo|99|2026-12-01",
        state: "dismissed",
        reactionAt: new Date(mentorProactiveNow - 5 * 86_400_000).toISOString(),
      }),
      record({
        id: 2,
        key: "revisao_vencendo|98|2026-12-02",
        state: "dismissed",
        reactionAt: new Date(mentorProactiveNow - 9 * 86_400_000).toISOString(),
      }),
    ];
    expect(
      mentorRepeatIgnored(opportunity.kind, history, mentorProactiveNow),
    ).toBe(true);
    // Dispensa repetida não cala item novo (sem cooldown): a medição
    // acima continua verdadeira, a decisão é enviar.
    const result = decide("card", mentorProactiveNow, { history });
    expect(result.action).toBe("send");
    expect(result.reason).not.toBe("repeat_ignored");
  });

  it("evidência fraca não interrompe", () => {
    const weak = { ...opportunity, evidence: opportunity.evidence.slice(0, 1) };
    const result = decideMentorOpportunity({
      opportunity: weak,
      model,
      now: mentorProactiveNow,
      channel: "card",
      history: [],
      rhythm,
    });
    expect(result.reason).toBe("low_confidence");
  });

  it("horizonte de push é de no máximo 3 horas", () => {
    const end = mentorPushHorizonEnd(opportunity, mentorProactiveNow);
    expect(end - mentorProactiveNow).toBeLessThanOrEqual(
      MENTOR_PUSH_HORIZON_MS,
    );
    expect(MENTOR_PUSH_HORIZON_MS).toBe(3 * 60 * 60 * 1000);
  });
});
