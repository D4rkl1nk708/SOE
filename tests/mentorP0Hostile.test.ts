/** @vitest-environment node */
/**
 * Dia hostil do P0: fila de revisões, acerto baixo, erros e declaração
 * contradita. Mede quantas falas saem em cada dia e por qual motivo
 * as demais foram suprimidas.
 */
import { describe, expect, it } from "vitest";
import type {
  Discipline,
  MentorFactRecord,
  MentorOpportunityRecord,
  QuestionError,
  Revision,
  StudentFactRecord,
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
const start = new Date(2026, 11, 1, 10, 0, 0).getTime();
const CYCLE = 15 * 60_000;

function hostile(reverse = false) {
  const disciplines: Discipline[] = [];
  const topics: Topic[] = [];
  const revisions: Revision[] = [];
  const errors: QuestionError[] = [];
  for (let disciplineIndex = 0; disciplineIndex < 10; disciplineIndex += 1) {
    const id = disciplineIndex + 1;
    disciplines.push({
      id,
      userId: 1,
      name: `Matéria ${String.fromCharCode(65 + disciplineIndex)}`,
      color: "#111111",
      weight: 1,
      order: id,
      studyTimeSeconds: 0,
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
    });
    for (let topicIndex = 0; topicIndex < 4; topicIndex += 1) {
      const topicId = id * 10 + topicIndex;
      const lowAccuracy = topicIndex < 2;
      topics.push({
        id: topicId,
        userId: 1,
        disciplineId: id,
        name: `Tópico ${String.fromCharCode(65 + disciplineIndex)}${topicIndex}`,
        order: topicIndex,
        studyDate: "2026-11-20",
        notes: null,
        studyTimeSeconds: 0,
        performance: {
          questionsResolved: 10,
          accuracy: lowAccuracy ? 30 : 70,
          correctCount: lowAccuracy ? 3 : 7,
          errorCount: lowAccuracy ? 7 : 3,
          history: [],
          incidencia: lowAccuracy ? 0.8 : 0.2,
        },
        createdAt: "2026-11-01T10:00:00.000Z",
        updatedAt: "2026-11-01T10:00:00.000Z",
      });
      revisions.push({
        id: topicId,
        userId: 1,
        topicId,
        scheduledDate: addLocalDays(localDayISO(new Date(start)), -2),
        type: "revision",
        revisionNumber: 1,
        completed: false,
        ignored: false,
        completedAt: null,
        createdAt: "2026-11-20T10:00:00.000Z",
        updatedAt: "2026-11-20T10:00:00.000Z",
      });
      if (lowAccuracy) {
        for (let errorIndex = 0; errorIndex < 3; errorIndex += 1) {
          errors.push({
            id: topicId * 10 + errorIndex,
            userId: 1,
            topicId,
            disciplineId: id,
            statement: `Questão ${topicId}-${errorIndex}`,
            alternatives: [],
            correctAnswer: "A",
            cause: "conceito",
            errorOrigin: "theory",
            createdAt: "2026-11-29T10:00:00.000Z",
          });
        }
      }
    }
  }
  const settings: UserSettings = {
    theme: "dark",
    studyStreak: { current: 4, best: 8, lastStudyDate: "2026-11-30" },
    dailyGoalMinutes: 60,
    exams: [{ id: "pf", name: "PF", date: "2026-12-20" }],
    studySessionLog: disciplines.flatMap((discipline) =>
      [1, 2, 3].map((offset) => ({
        date: addLocalDays("2026-12-01", -offset),
        hourStart: 20,
        durationMin: 90,
        accuracy: 30,
        disciplineId: discipline.id,
      })),
    ),
  };
  const declaredFacts: MentorFactRecord[] = [
    {
      id: 1,
      userId: 1,
      kind: "goal",
      key: "carga_diaria",
      value: "Estudar 120 minutos por dia",
      confidence: 0.9,
      source: "chat",
      firstSeen: "2026-11-01T10:00:00.000Z",
      lastSeen: "2026-11-30T10:00:00.000Z",
      timesSeen: 1,
    },
  ];
  const data = {
    disciplines,
    topics,
    revisions,
    errors,
    settings,
    declaredFacts,
  };
  if (!reverse) return data;
  return {
    ...data,
    disciplines: [...disciplines].reverse(),
    topics: [...topics].reverse(),
    revisions: [...revisions].reverse(),
    errors: [...errors].reverse(),
  };
}

function recordFor(
  group: string,
  attribute: string,
  value: number,
  at: number,
): MentorOpportunityRecord {
  return {
    id: 1,
    userId: 1,
    key: group,
    kind: "janela_ociosa",
    state: "offered",
    groupKey: group,
    attribute,
    materialityValue: value,
    evidence: [],
    prepared: {
      type: "bloco",
      revisionIds: [1],
      count: 1,
      minutes: 25,
      route: "/guided",
    },
    createdAt: new Date(at).toISOString(),
    validUntil: new Date(at + 60_000).toISOString(),
    urgency: 0.5,
    messageId: 1,
    offeredAt: new Date(at).toISOString(),
  };
}

interface DayMeasure {
  messages: number;
  reasons: Map<string, number>;
  groups: string[];
  texts: string[];
}

function measure(raw: ReturnType<typeof hostile>): Map<number, DayMeasure> {
  let previousFacts: StudentFactRecord[] = [];
  const history: MentorOpportunityRecord[] = [];
  const byDay = new Map<number, DayMeasure>();
  for (let day = 0; day < 7; day += 1) {
    let deliveredToday = 0;
    const reasons = new Map<string, number>();
    const groups: string[] = [];
    const texts: string[] = [];
    let messages = 0;
    const dayRecords: MentorOpportunityRecord[] = [];
    for (let cycle = 0; cycle < 24; cycle += 1) {
      const now = start + day * DAY + cycle * CYCLE;
      const model = buildMentorStudentModel({
        topics: raw.topics,
        disciplines: raw.disciplines,
        revisions: raw.revisions,
        errors: raw.errors,
        settings: raw.settings,
        facts: raw.declaredFacts.map((fact) => ({
          kind: fact.kind,
          key: fact.key,
          value: fact.value,
          confidence: fact.confidence,
        })),
        now,
      });
      const plan = planMentorCycle({
        ...raw,
        model,
        history: [...history, ...dayRecords],
        previousFacts,
        now,
        quietHours: { enabled: false, fromHour: 22, toHour: 7 },
        deliveriesToday: deliveredToday,
        cycleDelivered: 0,
      });
      previousFacts = plan.facts.map((fact, index) => ({
        ...fact,
        id: index + 1,
        userId: 1,
      })) as StudentFactRecord[];
      for (const rejected of plan.verdict.rejected) {
        reasons.set(rejected.reason, (reasons.get(rejected.reason) ?? 0) + 1);
      }
      const chosen = plan.verdict.chosen;
      if (!chosen) continue;
      expect(chosen.reason).toBeTruthy();
      expect(chosen.factKeys.length).toBeGreaterThan(0);
      expect(chosen.candidate.prepared.count).toBeGreaterThan(0);
      expect(chosen.candidate.numberAttribute).toBeTruthy();
      for (const example of chosen.candidate.examples ?? []) {
        expect(example.attribute).toBe(chosen.candidate.numberAttribute);
      }
      const data = catalogPolicyData({}, chosen.candidate);
      if (chosen.candidate.unit === "pct") {
        for (const example of chosen.candidate.examples ?? []) {
          expect(data.weakDisciplines ?? []).toContainEqual(
            expect.objectContaining({
              name: example.name,
              accuracy: example.value,
            }),
          );
        }
      }
      const candidateFacts = candidateFactLites(chosen.candidate);
      const guard = assertRecado(
        chosen.text,
        {
          now,
          data,
          facts: candidateFacts,
          dailyCap: 24,
          deliveredToday,
          allowedNumbers: candidateNumbers(chosen.candidate),
        },
        "relatorio",
      );
      if (
        chosen.candidate.signalId === "limiar.streak.student.day" &&
        !candidateFacts.some((fact) => /\p{L}/u.test(fact.value))
      ) {
        // CTO 14/12: fato só-dígito não prova nada; o card cala.
        expect(guard.ok, `${chosen.text} :: ${JSON.stringify(guard)}`).toBe(
          false,
        );
        expect(guard.reason).toBe("sem_dado_verificavel");
        reasons.set(
          "sem_dado_verificavel",
          (reasons.get("sem_dado_verificavel") ?? 0) + 1,
        );
        continue;
      }
      expect(
        guard.ok,
        `${chosen.text} :: ${JSON.stringify(guard)} :: ${JSON.stringify(candidateNumbers(chosen.candidate))} :: ${chosen.candidate.numberValue}`,
      ).toBe(true);
      expect(guard.unknownNumbers).toEqual([]);
      expect(groups).not.toContain(chosen.group);
      groups.push(chosen.group);
      messages += 1;
      deliveredToday += 1;
      texts.push(chosen.text);
      dayRecords.push(
        recordFor(
          chosen.group,
          chosen.candidate.attribute,
          chosen.candidate.value,
          now,
        ),
      );
    }
    history.push(...dayRecords);
    byDay.set(day + 1, { messages, reasons, groups, texts });
  }
  return byDay;
}

describe("dia hostil do P0", () => {
  it("mede os dias 1, 2, 3 e 7 na ordem normal e invertida", () => {
    const normal = measure(hostile(false));
    const inverted = measure(hostile(true));
    for (const day of [1, 2, 3, 7]) {
      const a = normal.get(day)!;
      const b = inverted.get(day)!;
      expect(b.messages, `dia ${day} invertido`).toBe(a.messages);
      expect(b.texts, `texto do dia ${day} invertido`).toEqual(a.texts);
      expect(a.messages, `dia ${day}`).toBeLessThanOrEqual(6);
      expect(new Set(a.groups).size, `grupo repetido no dia ${day}`).toBe(
        a.groups.length,
      );
    }
  }, 90_000);
});
