import { beforeEach, describe, expect, it } from "vitest";
import {
  readMockDraftSummary,
  readSavedTrainSession,
} from "../client/src/lib/questionDrafts";

describe("sessão de treino persistida da aba Questões", () => {
  beforeEach(() => localStorage.clear());

  it("lê sessão válida e ignora corrompida ou encerrada", () => {
    expect(readSavedTrainSession()).toBeNull();
    localStorage.setItem("soe-bank-train-session", "{quebrado");
    expect(readSavedTrainSession()).toBeNull();
    localStorage.setItem(
      "soe-bank-train-session",
      JSON.stringify({
        ids: ["q1", "q2"],
        index: 2,
        kind: "treino",
        score: { correct: 1, answered: 2 },
      }),
    );
    expect(readSavedTrainSession()).toBeNull();
    localStorage.setItem(
      "soe-bank-train-session",
      JSON.stringify({
        ids: ["q1", "q2", "q3"],
        index: 1,
        kind: "treino",
        score: { correct: 1, answered: 1 },
        answeredCurrentId: "q2",
        results: { q1: { chosen: "A", correct: true } },
      }),
    );
    expect(readSavedTrainSession()?.index).toBe(1);
    expect(readSavedTrainSession()?.answeredCurrentId).toBe("q2");
    // Respostas da sessão persistem: revisitar/pular não duplica.
    expect(readSavedTrainSession()?.results).toEqual({
      q1: { chosen: "A", correct: true },
    });
  });

  it("resume rascunho de simulado em andamento e ignora submetido", () => {
    expect(readMockDraftSummary()).toBeNull();
    localStorage.setItem(
      "soe-bank-mock-draft",
      JSON.stringify({
        exam: [{ id: "a" }, { id: "b" }, { id: "c" }],
        answers: { a: "C" },
        submissionId: "s1",
        startedAt: 123,
      }),
    );
    expect(readMockDraftSummary()).toEqual({ total: 3, answered: 1 });
    localStorage.setItem(
      "soe-bank-mock-draft",
      JSON.stringify({
        exam: [{ id: "a" }],
        answers: { a: "C" },
        submissionId: "s1",
        startedAt: 123,
        submission: { correct: 1 },
      }),
    );
    expect(readMockDraftSummary()).toBeNull();
  });
});
