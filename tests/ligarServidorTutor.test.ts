/** @vitest-environment node */
/**
 * D2 no servidor: `trpc.mentor.tutorTurn` aceita o `explicitContext` da
 * sessão de questões, ele entra no prompt campo a campo (com a coleira
 * redigindo o gabarito enquanto a solução não está liberada) e a
 * auditoria do que foi usado volta na resposta. IA mockada, zero rede.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mentorRouter } from "../server/mentorRouter";
import * as storage from "../server/jsonStorage";
import * as ai from "../server/aiProviders";

vi.mock("../server/jsonStorage");
vi.mock("../server/aiProviders");

const ctx = { user: { id: 1 } } as any;

const QUESTION = {
  id: "q-sintetica",
  statement: "Assinale a opção em que a crase é obrigatória.",
  alternatives: [
    { letter: "A", text: "Vou a praia amanhã." },
    { letter: "B", text: "Refiro-me àquela decisão." },
    { letter: "C", text: "Chegou a uma conclusão." },
  ],
  correctAnswer: "B",
  explanation: "A crase marca a fusão da preposição com o artigo definido.",
  topicName: "Crase",
};

const EXPLICIT_CONTEXT = {
  topic: "Crase",
  editalTopic: "Crase",
  mastery: 0.42,
  accuracy: 0.5,
  attempts: 12,
  daysSinceLastAttempt: 3,
  difficultyMean: null,
  confidenceMean: 0.8,
  calibrationGap: 0.3,
  confidentErrors: 2,
  markedAlternative: "A Vou a praia amanhã.",
  correctAlternative: "B Refiro-me àquela decisão.",
  errorCause: "literalidade",
  history: ["questão 1: erro marcou A gabarito B", "questão 2: acerto marcou B gabarito B"],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(storage.recordTutorTurn).mockResolvedValue(undefined as any);
  vi.mocked(storage.getQuestionErrorsByUser).mockResolvedValue({
    items: [],
    total: 0,
  } as any);
  vi.mocked(ai.callAiProvider).mockResolvedValue("Resposta do tutor.");
});

function capturedPrompt(): string {
  const calls = vi.mocked(ai.callAiProvider).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls.map((call) => call.map(String).join("\n")).join("\n");
}

describe("mentor.tutorTurn + explicitContext (D2)", () => {
  it("sem liberação: campos entram, gabarito sai do prompt, auditoria volta", async () => {
    const caller = mentorRouter.createCaller(ctx);
    const result: any = await caller.tutorTurn({
      text: "Por que errei essa?",
      studentAttempts: 1,
      hasRegisteredAttempt: true,
      attemptOutcome: "wrong",
      question: QUESTION,
      explicitContext: EXPLICIT_CONTEXT,
      apiKey: "chave-sintetica",
      provider: "gemini",
    } as any);

    const prompt = capturedPrompt();
    expect(prompt).toContain("[CONTEXTO EXPLÍCITO DO ALUNO");
    expect(prompt).toContain("topic: Crase");
    expect(prompt).toContain("mastery: 0.42");
    expect(prompt).toContain("markedAlternative: A Vou a praia amanhã.");
    expect(prompt).toContain("difficultyMean: sem dado");
    // Coleira estrutural: nem a alternativa correta nem o gabarito do
    // histórico chegam ao modelo antes da liberação.
    expect(prompt).not.toContain("Refiro-me àquela decisão");
    expect(prompt).not.toContain("gabarito B");
    expect(prompt).toContain("correctAlternative: [omitido pela política de tutoria]");

    expect(result.explicitContextAudit.present).toContain("correctAlternative");
    expect(result.explicitContextAudit.missing).toContain("difficultyMean");
    expect(result.explicitContextAudit.redacted).toEqual(
      expect.arrayContaining(["correctAlternative", "history"]),
    );
  });

  it("com liberação (3 tentativas): correctAlternative entra inteira", async () => {
    const caller = mentorRouter.createCaller(ctx);
    const result: any = await caller.tutorTurn({
      text: "Já tentei três vezes, quero a explicação.",
      studentAttempts: 3,
      hasRegisteredAttempt: true,
      attemptOutcome: "wrong",
      question: QUESTION,
      explicitContext: EXPLICIT_CONTEXT,
      apiKey: "chave-sintetica",
      provider: "gemini",
    } as any);

    const prompt = capturedPrompt();
    expect(prompt).toContain(
      "correctAlternative: B Refiro-me àquela decisão.",
    );
    expect(result.explicitContextAudit.redacted).toEqual([]);
  });

  it("sem explicitContext: turno segue como antes, auditoria null", async () => {
    const caller = mentorRouter.createCaller(ctx);
    const result: any = await caller.tutorTurn({
      text: "Me dá uma dica.",
      studentAttempts: 0,
      question: QUESTION,
    } as any);
    expect(result.explicitContextAudit).toBeNull();
    expect(result.reply).toBeTruthy();
  });

  it("sem chave de IA: auditoria volta mesmo sem chamada ao modelo", async () => {
    const caller = mentorRouter.createCaller(ctx);
    const result: any = await caller.tutorTurn({
      text: "Por que errei essa?",
      studentAttempts: 1,
      hasRegisteredAttempt: true,
      attemptOutcome: "wrong",
      question: QUESTION,
      explicitContext: EXPLICIT_CONTEXT,
    } as any);
    expect(vi.mocked(ai.callAiProvider)).not.toHaveBeenCalled();
    expect(result.explicitContextAudit.present).toContain("topic");
    expect(result.explicitContextAudit.redacted).toContain(
      "correctAlternative",
    );
  });
});
