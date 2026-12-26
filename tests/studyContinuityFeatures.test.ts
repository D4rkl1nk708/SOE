import { describe, expect, it } from "vitest";
import {
  applyAttemptEdit,
  type AttemptEdit,
} from "../shared/attemptCorrections";
import { attemptEvolution } from "../shared/attemptEvolution";
import { previewBackupMerge } from "../shared/backupPreview";
import { guidedBankSessionId } from "../shared/bankActivity";
import { smartMergeDatabases } from "../shared/merge";
import {
  mergeStudyContinuity,
  type PortableDraft,
} from "../shared/studyContinuity";
import type { QuestionAttempt, Topic, UserSettings } from "../shared/types";
import { applyWeekDates, previewWeekReplan } from "../shared/weekReplan";
import { weightedQuotas } from "../shared/weightedQuotas";
import { questionReportExport } from "../client/src/components/question-bank/questionReports";

const start = "2026-12-21T09:00:00.000Z";
const later = "2026-12-21T11:00:00.000Z";
const end = "2026-12-21T10:00:00.000Z";
const attempt: QuestionAttempt = {
  id: "base-teste-001",
  userId: 1,
  topicId: 10,
  disciplineId: 1,
  answered: true,
  correct: true,
  confidence: null,
  confidencePhase: null,
  createdAt: start,
  source: "base",
  questionId: "base:questao-sintetica",
  bankSessionId: guidedBankSessionId(Date.parse(start)),
};

function profile() {
  return {
    users: [
      {
        id: 1,
        settings: {
          studySessionLog: [
            {
              date: "2026-12-21",
              hourStart: 9,
              startedAt: start,
              endedAt: end,
              topicId: 10,
              questions: 1,
              correct: 1,
              accuracy: 1,
              durationMin: 60,
            },
          ],
        } as UserSettings,
      },
    ],
    disciplines: [{ id: 1, userId: 1, name: "TI" }],
    topics: [
      {
        id: 10,
        userId: 1,
        disciplineId: 1,
        name: "Redes",
        performance: {
          correctCount: 1,
          errorCount: 0,
          questionsResolved: 1,
          accuracy: 100,
          bySource: { base: { correct: 1, error: 0, resolved: 1 } },
        },
      },
    ] as Topic[],
    revisions: [],
    counters: {},
    questionAttempts: [{ ...attempt }],
  };
}

describe("continuidade do estudo", () => {
  it("corrige uma tentativa e um recibo uma vez mesmo ao mesclar o backup repetido", () => {
    const original = profile();
    const other = profile();
    const input: AttemptEdit = { id: attempt.id, topicId: 10, correct: false };
    const changed = applyAttemptEdit(
      other.questionAttempts[0],
      input,
      other.topics,
      other.users[0].settings,
      later,
    );
    other.questionAttempts[0] = changed;
    expect(other.topics[0].performance).toMatchObject({
      correctCount: 0,
      errorCount: 1,
    });
    expect(other.users[0].settings.studySessionLog?.[0]).toMatchObject({
      correct: 0,
      questions: 1,
    });
    const merged = smartMergeDatabases(original, other, 1);
    const twice = smartMergeDatabases(merged, original, 1);
    expect(twice.questionAttempts).toHaveLength(1);
    expect(twice.questionAttempts[0]).toMatchObject({
      correct: false,
      correction: { originalCorrect: true },
    });
    expect(twice.topics[0].performance).toMatchObject({
      correctCount: 0,
      errorCount: 1,
    });
    expect(twice.users[0].settings.studySessionLog).toHaveLength(1);
    expect(twice.users[0].settings.studySessionLog[0].correct).toBe(0);
  });

  it("mostra novidades antes de mesclar e conta zero inclusões depois", () => {
    const original = profile();
    const incoming = profile();
    incoming.disciplines[0] = { id: 1, userId: 1, name: "Português" };
    incoming.topics[0] = { ...incoming.topics[0], name: "Sintaxe" };
    incoming.questionAttempts = [];
    const preview = previewBackupMerge(
      JSON.stringify(original),
      JSON.stringify(incoming),
    );
    expect(preview.rows.find((row) => row.key === "topics")?.added).toBe(1);
    const merged = smartMergeDatabases(original, incoming, 1);
    expect(
      previewBackupMerge(
        JSON.stringify(merged),
        JSON.stringify(incoming),
      ).rows.every((row) => row.added === 0),
    ).toBe(true);
  });

  it("preserva o prazo e pede escolha entre respostas divergentes sem reabrir simulado entregue", () => {
    const base: PortableDraft = {
      id: "simulado-abc",
      mode: "mock",
      ids: ["q1", "q2"],
      index: 0,
      startedAt: Date.parse(start),
      duration: 40,
      answers: { q1: { chosen: "A" } },
    };
    const left = { drafts: { mock: { changed: start, value: base } } };
    const right = {
      drafts: {
        mock: {
          changed: end,
          value: {
            ...base,
            index: 1,
            answers: { q1: { chosen: "B" }, q2: { chosen: "C" } },
          },
        },
      },
    };
    const joined = mergeStudyContinuity(left, right);
    const draft = joined.drafts?.mock?.value;
    expect(draft).toMatchObject({
      startedAt: Date.parse(start),
      duration: 40,
      index: 1,
    });
    expect(draft?.conflicts?.q1).toEqual([{ chosen: "A" }, { chosen: "B" }]);
    expect(draft?.answers.q2).toEqual({ chosen: "C" });
    const resolved = {
      ...draft!,
      resolutions: { q1: { answer: { chosen: "A" }, at: later } },
    };
    const next = mergeStudyContinuity(joined, {
      drafts: { mock: { changed: later, value: resolved } },
    });
    expect(next.drafts?.mock?.value?.conflicts?.q1).toBeUndefined();
    expect(next.drafts?.mock?.value?.answers.q1).toEqual({ chosen: "A" });
    const finished = {
      drafts: { mock: { changed: end, value: null, closedId: base.id } },
    };
    expect(mergeStudyContinuity(finished, next).drafts?.mock?.value).toBeNull();
  });

  it("troca e desmarca uma resposta no mesmo aparelho sem gerar conflito", () => {
    const base: PortableDraft = {
      id: "simulado-local",
      mode: "mock",
      ids: ["q1"],
      index: 0,
      startedAt: Date.parse(start),
      duration: 15,
      answers: { q1: { chosen: "A" } },
    };
    const previous = {
      drafts: { mock: { device: "aparelho-1", changed: start, value: base } },
    };
    const next = mergeStudyContinuity(previous, {
      drafts: {
        mock: {
          device: "aparelho-1",
          changed: end,
          value: { ...base, answers: { q1: { chosen: "B" } } },
        },
      },
    });
    expect(next.drafts?.mock?.value?.conflicts).toEqual({});
    expect(next.drafts?.mock?.value?.answers.q1).toEqual({ chosen: "B" });
    const cleared = mergeStudyContinuity(next, {
      drafts: {
        mock: {
          device: "aparelho-1",
          changed: later,
          value: { ...base, answers: {}, cleared: ["q1"] },
        },
      },
    });
    expect(cleared.drafts?.mock?.value?.answers).toEqual({});
  });

  it("separa primeira resposta, refeito e prova na evolução", () => {
    const rows = attemptEvolution(
      [
        attempt,
        ...Array.from({ length: 10 }, (_, n) => ({
          ...attempt,
          id: "repeat-" + n,
          createdAt: later,
        })),
        { ...attempt, id: "mock", createdAt: later, studyMode: "simulado" },
      ],
      { days: 28, source: "base" },
      "2026-12-24",
    ).rows;
    expect(
      Object.fromEntries(rows.map((row) => [row.kind, row.total])),
    ).toEqual({ Primeiras: 1, Refeitas: 10, Simulado: 1 });
  });

  it("distribui as quotas sem perder o total nem ignorar pesos nulos", () => {
    expect(
      weightedQuotas(
        [{ weight: 60 }, { weight: 30 }, { weight: 10 }, { weight: 0 }],
        13,
      ).map((g) => g.quantity),
    ).toEqual([8, 4, 1, 0]);
  });

  it("confere o tempo e os compromissos fixos antes de aplicar mudanças", () => {
    const study = [
      { id: 1, topicId: 1, type: "test", scheduledDate: "2026-12-20" },
      { id: 2, topicId: 1, type: "test", scheduledDate: "2026-12-21" },
      { id: 3, topicId: 1, type: "revision", scheduledDate: "2026-12-21" },
    ];
    const preview = previewWeekReplan(study, "2026-12-21", [30], new Set([2]));
    expect(preview.dates[0].used).toBe(30);
    expect(preview.missing.map((row) => row.id)).toEqual([3]);
    const change = preview.plan.filter((row) => row.from !== row.to);
    expect(applyWeekDates(study, change)[0].scheduledDate).toBe("2026-12-21");
    expect(() =>
      applyWeekDates(
        [...applyWeekDates(study, change), ...study.slice(1)],
        change,
      ),
    ).toThrow(/agenda mudou/);
  });

  it("exporta referências de curadoria e omite suas observações por padrão", () => {
    const source = {
      questionId: "q1",
      reason: "gabarito" as const,
      reportedAt: start,
      bankVersion: "1.5.5",
      note: "privada",
      enunciadoTrecho: "trecho",
      fonteProvaUrl: "https://example.test/prova.pdf",
    };
    expect(questionReportExport([source]).reports[0]).toMatchObject({
      bankVersion: "1.5.5",
      fonteProvaUrl: source.fonteProvaUrl,
    });
    expect(JSON.stringify(questionReportExport([source]))).not.toContain(
      "privada",
    );
    expect(JSON.stringify(questionReportExport([source], true))).toContain(
      "privada",
    );
  });
});
