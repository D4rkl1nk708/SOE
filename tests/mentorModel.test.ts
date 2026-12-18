import { describe, expect, it } from "vitest";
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

function model() {
  return buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
}

describe("mentorModel: retrato do aluno", () => {
  it("lê domínio, atraso e tendência do tópico", () => {
    const state = model();
    const rl = state.topics.find((topic) => topic.topicId === 1)!;
    expect(rl.accuracy).toBe(32);
    expect(rl.questionsResolved).toBe(12);
    expect(rl.overdueRevisions).toBe(18);
    expect(rl.maxOverdueDays).toBe(7);
    expect(rl.trend).toBe("caindo");
    expect(rl.disciplineName).toBe("Raciocínio Lógico");
  });

  it("conta erros na janela de 30 dias e a última revisão", () => {
    const state = model();
    const crase = state.topics.find((topic) => topic.topicId === 2)!;
    expect(crase.errorsLast30).toBe(7);
    expect(crase.lastErrorAt).toBe("2026-12-05T12:05:00.000Z");
    expect(crase.lastRevisionAt).toBeUndefined();
    const dc = state.topics.find((topic) => topic.topicId === 3)!;
    expect(dc.lastRevisionAt).toBe("2026-12-05T12:00:00.000Z");
  });

  it("prova, dias parado, janela e mediana saem de settings", () => {
    const state = model();
    expect(state.daysToExam).toBe(5);
    expect(state.examName).toBe("PF Agente");
    expect(state.daysWithoutStudy).toBe(3);
    expect(state.studyWindow).toEqual({
      fromHour: 21,
      toHour: 22,
      sessions: 6,
    });
    expect(state.medianSessionMinutes).toBe(23);
    expect(state.dailyGoalMinutes).toBe(60);
    // Sessões reais terminam em 05/12 e "agora" é 08/12: sequência
    // derivada quebrada é 0, mesmo com contador guardado dizendo outra
    // coisa — streak não sai mais de settings.
    expect(state.streak).toBe(0);
  });

  it("sem dado, campo fica nulo em vez de inventado", () => {
    const state = buildMentorStudentModel({
      topics: [],
      disciplines: [],
      revisions: [],
      errors: [],
      settings: {
        theme: "dark",
        studyStreak: { current: 0, best: 0, lastStudyDate: null },
      },
      facts: [],
      now: mentorProactiveNow,
    });
    expect(state.studyWindow).toBeNull();
    expect(state.medianSessionMinutes).toBeNull();
    expect(state.daysToExam).toBeUndefined();
    expect(state.topics).toEqual([]);
  });
});
