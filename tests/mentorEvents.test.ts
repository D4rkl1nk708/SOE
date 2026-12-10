import { describe, expect, it } from "vitest";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { detectMentorEvents } from "@shared/mentorEvents";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveModel,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

describe("mentorEvents: os três gatilhos", () => {
  it("detecta os três tipos e ordena por urgência", () => {
    const events = detectMentorEvents(mentorProactiveModel(), mentorProactiveNow);
    const kinds = new Set(events.map((event) => event.kind));
    expect(kinds).toEqual(
      new Set(["revisao_vencendo", "erro_recorrente", "janela_ociosa"]),
    );
    expect(events.length).toBeGreaterThanOrEqual(3);
    const urgencies = events.map((event) => event.urgency);
    expect([...urgencies].sort((a, b) => b - a)).toEqual(urgencies);
  });

  it("revisão vencendo carrega recorte e nunca o total sozinho", () => {
    const events = detectMentorEvents(mentorProactiveModel(), mentorProactiveNow);
    const revision = events.find(
      (event) => event.kind === "revisao_vencendo" && event.topicId === 1,
    )!;
    expect(revision.key).toBe("revisao_vencendo|1|2026-12-08");
    const values = revision.evidence.map((row) => row.value).join(" | ");
    expect(values).toContain("18 revisões de hoje");
    expect(values).toContain("7 dias de atraso");
    expect(values).toContain("32% de acerto");
    expect(values).not.toContain("8970");
  });

  it("erro recorrente só com 3+ erros e sem revisão depois", () => {
    const events = detectMentorEvents(mentorProactiveModel(), mentorProactiveNow);
    const error = events.find((event) => event.kind === "erro_recorrente")!;
    expect(error.topicId).toBe(2);
    expect(error.evidence[0].value).toContain("7 erros");
  });

  it("janela ociosa exige sessões, hora e dia sem estudar", () => {
    const events = detectMentorEvents(mentorProactiveModel(), mentorProactiveNow);
    const idle = events.find((event) => event.kind === "janela_ociosa")!;
    expect(idle.evidence[2].value).toContain("6 sessões");
    expect(idle.validUntil - mentorProactiveNow).toBeLessThanOrEqual(
      90 * 60_000,
    );
  });

  it("validade nunca atravessa a meia-noite do dia da prova", () => {
    const settings = {
      ...mentorProactiveSettings,
      exams: [
        { id: "pf", name: "PF Agente", date: "2026-12-13", targetScore: 70 },
      ],
    };
    const model = buildMentorStudentModel({
      topics: mentorProactiveTopics,
      disciplines: mentorProactiveDisciplines,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      settings,
      facts: mentorProactiveFacts,
      now: mentorProactiveNow,
    });
    const events = detectMentorEvents(model, mentorProactiveNow);
    const examStart = new Date(2026, 11, 13, 0, 0, 0).getTime();
    for (const event of events) {
      expect(event.validUntil).toBeLessThanOrEqual(examStart);
    }
  });

  it("dia da prova não nasce nenhum item", () => {
    const model = buildMentorStudentModel({
      topics: mentorProactiveTopics,
      disciplines: mentorProactiveDisciplines,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      settings: {
        ...mentorProactiveSettings,
        exams: [{ id: "pf", name: "PF", date: "2026-12-08" }],
      },
      facts: mentorProactiveFacts,
      now: mentorProactiveNow,
    });
    expect(model.daysToExam).toBe(0);
    expect(detectMentorEvents(model, mentorProactiveNow)).toEqual([]);
  });
});
