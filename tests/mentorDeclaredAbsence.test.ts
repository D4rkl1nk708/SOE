/** @vitest-environment node */
/**
 * "Já fiz por fora": o fato declarado suprime só o sinal de dias sem estudo,
 * que é do aluno, por 14 dias, e nunca vira medição. Dia local e relógio fixos.
 */
import { describe, expect, it } from "vitest";
import {
  DECLARED_ABSENCE_SIGNALS,
  activeDeclaredAbsences,
  buildDeclaredAbsenceFact,
  isDeclaredAbsenceSignal,
  matchesDeclaredAbsenceSubject,
  suppressesAbsenceCandidate,
} from "@shared/mentorDeclaredAbsence";
import { buildCatalogCandidates } from "@shared/mentorCatalog";
import { planMentorCycle } from "@shared/mentorCycle";
import { buildMentorStudentModel } from "@shared/mentorModel";
import type { MentorFactRecord } from "@shared/types";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

const DAY = 86_400_000;
const ABSENCE_SIGNAL = "limiar.days_without_study.student.day";

function declaredFact(
  subject: { kind: "topic" | "discipline" | "student"; id: number | string },
  now = mentorProactiveNow,
): MentorFactRecord {
  return {
    ...buildDeclaredAbsenceFact({
      signalId: ABSENCE_SIGNAL,
      subject,
      now,
    }),
    id: 1,
    userId: 1,
  } as MentorFactRecord;
}

function model(now = mentorProactiveNow) {
  return buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now,
  });
}

function plan(
  declaredFacts: MentorFactRecord[] = [],
  now = mentorProactiveNow,
) {
  const builtModel = model(now);
  return planMentorCycle({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    declaredFacts,
    model: builtModel,
    history: [],
    previousFacts: [],
    now,
    quietHours: { enabled: false, fromHour: 22, toHour: 7 },
    deliveriesToday: 0,
  });
}

describe("fato declarado de ausência", () => {
  it("grava o contrato em mentorFact, com origem aluno e validade de 14 dias", () => {
    const fact = declaredFact({ kind: "student", id: "student" });
    expect(fact.kind).toBe("event");
    expect(fact.source).toBe("aluno");
    expect(fact.declaredAbsence).toEqual({
      signalId: ABSENCE_SIGNAL,
      subject: { kind: "student", id: "student" },
    });
    expect(Date.parse(String(fact.expiresAt)) - Date.parse(fact.lastSeen)).toBe(
      14 * DAY,
    );
    expect(activeDeclaredAbsences([fact], mentorProactiveNow)).toHaveLength(1);
    expect(
      activeDeclaredAbsences([fact], mentorProactiveNow + 13 * DAY),
    ).toHaveLength(1);
    expect(
      activeDeclaredAbsences([fact], mentorProactiveNow + 15 * DAY),
    ).toHaveLength(0);
  });

  it("o sinal de ausência não sai e grava a razão própria, nunca low_confidence", () => {
    const fact = declaredFact({ kind: "student", id: "student" });
    const without = plan();
    const withFact = plan([fact]);
    const absence = without.candidates.find(
      (candidate) => candidate.signalId === ABSENCE_SIGNAL,
    );
    expect(absence).toBeTruthy();
    const suppressed = withFact.candidates.find(
      (candidate) => candidate.signalId === ABSENCE_SIGNAL,
    );
    expect(suppressed?.precheckRefusal).toBe("ausencia_declarada");
    expect(
      withFact.verdict.rejected.find(
        (row) => row.candidateKey === suppressed?.key,
      )?.reason,
    ).toBe("ausencia_declarada");
    expect(
      withFact.verdict.rejected.map((row) => String(row.reason)),
    ).not.toContain("low_confidence");
  });

  it("não altera os outros sinais, os fatos observados nem as revisões", () => {
    const fact = declaredFact({ kind: "topic", id: 2 });
    const without = plan();
    const withFact = plan([fact]);
    expect(withFact.facts).toEqual(without.facts);
    expect(
      withFact.facts.some((row) => row.attribute === "declared_fact"),
    ).toBe(false);
    expect(
      withFact.candidates
        .filter((candidate) => candidate.signalId !== ABSENCE_SIGNAL)
        .map((candidate) => candidate.key)
        .sort(),
    ).toEqual(
      without.candidates
        .filter((candidate) => candidate.signalId !== ABSENCE_SIGNAL)
        .map((candidate) => candidate.key)
        .sort(),
    );
    // O fato declarado não mexe na fila nem no que já foi concluído.
    expect(
      mentorProactiveRevisions.filter((row) => row.completed),
    ).toHaveLength(1);
  });

  it("a lista branca tem um sinal só e o casamento de assunto fica para o futuro", () => {
    expect(DECLARED_ABSENCE_SIGNALS).toEqual([ABSENCE_SIGNAL]);
    expect(isDeclaredAbsenceSignal(ABSENCE_SIGNAL)).toBe(true);
    expect(isDeclaredAbsenceSignal("ausencia.revisions.topic.all")).toBe(false);
    expect(() =>
      buildDeclaredAbsenceFact({
        signalId: "ausencia.revisions.topic.all",
        subject: { kind: "topic", id: 1, name: "Direito" },
        now: mentorProactiveNow,
      }),
    ).toThrow("sinal não declaravel");

    // O card de "estudou e não voltou" não cai, mesmo com assunto igual.
    expect(
      suppressesAbsenceCandidate(
        {
          signalId: "ausencia.revisions.topic.all",
          subjects: [{ kind: "topic", id: 1, name: "Direito" }],
        },
        [
          {
            signalId: "ausencia.revisions.topic.all",
            subject: { kind: "topic", id: 1, name: "Direito" },
          },
        ],
      ),
    ).toBe(false);

    // O sinal global é do aluno: qualquer declaração viva o derruba inteiro.
    expect(
      suppressesAbsenceCandidate(
        {
          signalId: ABSENCE_SIGNAL,
          subjects: [{ kind: "student", id: "student" }],
        },
        [
          {
            signalId: ABSENCE_SIGNAL,
            subject: { kind: "topic", id: 2, name: "Administração" },
          },
        ],
      ),
    ).toBe(true);

    // Função pura guardada para um sinal futuro de ausência por matéria.
    const future = {
      signalId: "ausencia.futura.topic.all",
      subjects: [{ kind: "topic" as const, id: 1, name: "Direito" }],
    };
    expect(
      matchesDeclaredAbsenceSubject(future.signalId, future.subjects, [
        {
          signalId: future.signalId,
          subject: { kind: "topic", id: 2, name: "Administração" },
        },
      ]),
    ).toBe(false);
    expect(
      matchesDeclaredAbsenceSubject(future.signalId, future.subjects, [
        {
          signalId: future.signalId,
          subject: { kind: "topic", id: 1, name: "Direito" },
        },
      ]),
    ).toBe(true);

    expect(() =>
      buildDeclaredAbsenceFact({
        signalId: "limiar.accuracy.topic.7d",
        subject: { kind: "topic", id: 2 },
        now: mentorProactiveNow,
      }),
    ).toThrow("sinal não declaravel");
  });

  it("passados 14 dias o catálogo volta a enxergar o sinal", () => {
    const fact = declaredFact({ kind: "student", id: "student" });
    const base = plan();
    const baseModel = model();
    const at15 = mentorProactiveNow + 15 * DAY;
    const absences = activeDeclaredAbsences([fact], at15);
    expect(absences).toHaveLength(0);
    const candidates = buildCatalogCandidates({
      facts: base.facts,
      model: baseModel,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      topics: mentorProactiveTopics,
      now: mentorProactiveNow,
      declaredAbsences: absences,
    });
    expect(
      candidates.find((candidate) => candidate.signalId === ABSENCE_SIGNAL)
        ?.precheckRefusal,
    ).not.toBe("ausencia_declarada");
  });
});
