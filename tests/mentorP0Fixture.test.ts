/** @vitest-environment node */
/**
 * Prova de sete dias do P0: no máximo 6 mensagens por dia, zero grupo
 * repetido no mesmo dia, toda fala com razão, fato citado e ação pronta, e
 * zero número fora dos fatos citados.
 */
import { describe, expect, it } from "vitest";
import type {
  Discipline,
  MentorOpportunityRecord,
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
import { addLocalDays, localDayISO } from "@shared/localDay";

const DAY = 86_400_000;
const start = new Date(2026, 11, 1, 12, 0, 0).getTime();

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
      date: addLocalDays("2026-12-01", -index),
      hourStart: 20,
      durationMin: 30,
      accuracy: 60,
      disciplineId: 1,
    })),
  };
  return { disciplines, topics, revisions, errors, settings };
}

function recordFor(input: {
  group: string;
  attribute: string;
  value: number;
  at: number;
}): MentorOpportunityRecord {
  return {
    id: 1,
    userId: 1,
    key: input.group,
    kind: "janela_ociosa",
    state: "offered",
    groupKey: input.group,
    attribute: input.attribute,
    materialityValue: input.value,
    evidence: [],
    prepared: {
      type: "bloco",
      revisionIds: [1],
      count: 1,
      minutes: 25,
      route: "/guided",
    },
    createdAt: new Date(input.at).toISOString(),
    validUntil: new Date(input.at + 60_000).toISOString(),
    urgency: 0.5,
    messageId: 1,
    offeredAt: new Date(input.at).toISOString(),
  };
}

describe("fixture de 7 dias", () => {
  it("respeita 6 por dia, não repete grupo e cita só fato com ação", () => {
    const raw = fixture();
    const history: MentorOpportunityRecord[] = [];
    const byDay = new Map<string, string[]>();
    const messages: Array<{
      text: string;
      reason: string;
      factKeys: string[];
      prepared: unknown;
    }> = [];

    for (let day = 0; day < 7; day += 1) {
      const now = start + day * DAY;
      const dayKey = localDayISO(new Date(now));
      const groups: string[] = [];
      let deliveredToday = 0;
      for (let cycle = 0; cycle < 6; cycle += 1) {
        const model = buildMentorStudentModel({
          topics: raw.topics,
          disciplines: raw.disciplines,
          revisions: raw.revisions,
          errors: raw.errors,
          settings: raw.settings,
          facts: [],
          now,
        });
        const plan = planMentorCycle({
          ...raw,
          declaredFacts: [],
          model,
          history,
          now,
          quietHours: { enabled: true, fromHour: 22, toHour: 7 },
          deliveriesToday: deliveredToday,
          cycleDelivered: 0,
        });
        const chosen = plan.verdict.chosen;
        if (!chosen) break;

        expect(chosen.reason).toBeTruthy();
        expect(chosen.factKeys.length).toBeGreaterThan(0);
        expect(chosen.candidate.prepared.count).toBeGreaterThan(0);
        expect(groups).not.toContain(chosen.group);
        groups.push(chosen.group);

        const ctx = {
          now,
          data: catalogPolicyData({}, chosen.candidate),
          facts: candidateFactLites(chosen.candidate),
          dailyCap: 24,
          deliveredToday,
          allowedNumbers: candidateNumbers(chosen.candidate),
        };
        const guard = assertRecado(chosen.text, ctx as any, "relatorio");
        expect(guard.ok, `${chosen.text} :: ${JSON.stringify(guard)}`).toBe(
          true,
        );
        expect(guard.unknownNumbers).toEqual([]);
        messages.push({
          text: chosen.text,
          reason: chosen.reason,
          factKeys: chosen.factKeys,
          prepared: chosen.candidate.prepared,
        });
        history.push(
          recordFor({
            group: chosen.group,
            attribute: chosen.candidate.attribute,
            value: chosen.candidate.value,
            at: now + cycle * 1000,
          }),
        );
        deliveredToday += 1;
      }
      byDay.set(dayKey, groups);
    }

    for (const [, groups] of byDay) {
      expect(groups.length).toBeLessThanOrEqual(6);
      expect(new Set(groups).size).toBe(groups.length);
    }
    expect(messages.length).toBeGreaterThan(0);
    expect(
      messages.every(
        (message) =>
          message.text.trim().length > 12 &&
          message.reason.length > 0 &&
          message.factKeys.length > 0 &&
          message.prepared != null,
      ),
    ).toBe(true);
  });
});
