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

it("isola sessões e filas locais por usuário, preservando os dados antigos do usuário local", async () => {
  localStorage.clear();
  const api = await import("../client/src/components/question-bank/bankApi");
  const { bankKey } = await import("../client/src/lib/bankOwner");
  localStorage.setItem(
    "soe-bank-train-session",
    JSON.stringify({ ids: ["q1"], index: 0 }),
  );
  localStorage.setItem(
    bankKey("soe-bank-mock-draft", 2),
    JSON.stringify({ exam: [{}], submissionId: "s1", startedAt: 1 }),
  );
  expect(readSavedTrainSession(1)?.ids).toEqual(["q1"]);
  expect(readSavedTrainSession(2)).toBeNull();
  expect(readMockDraftSummary(1)).toBeNull();
  expect(readMockDraftSummary(2)?.total).toBe(1);
  api.queuePendingAttempt(
    { attemptId: "base-test1", questionId: "base:q1" },
    1,
  );
  api.queuePendingReview(
    {
      attemptId: "base-test2",
      questionId: "base:q2",
      correct: true,
      quality: 4,
      queuedAt: "2026-12-24",
    },
    2,
  );
  api.acknowledgePendingAttempt("base-test1", 2);
  expect(api.readPendingAttempts(1)).toHaveLength(1);
  expect(api.readPendingAttempts(2)).toHaveLength(0);
  expect(api.readPendingReviews(1)).toHaveLength(0);
  expect(api.readPendingReviews(2)).toHaveLength(1);
});
