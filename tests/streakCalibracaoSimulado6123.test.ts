/** @vitest-environment node */
import { describe, expect, it } from "vitest";
import { deriveStudyStreak } from "../shared/studyStreak";
import {
  calibrationAdvice,
  summarizeCalibration,
  summarizeCalibrationByDiscipline,
} from "../shared/calibration";
import { summarizeMockExamPredictions } from "../shared/prediction";
import {
  MOCK_EXAM_PROTOCOL,
  recommendMockExamProtocol,
} from "../shared/mockExamStats";
import { paceTargetForFidelity } from "../shared/examPace";

// Meio-dia local de 2026-12-20 (domingo) para não escorregar de fuso.
const NOW = new Date(2026, 11, 20, 12, 0, 0).getTime();

describe("streak reparável e meta semanal 5/7 (C4)", () => {
  it("falta de um dia é reparável hoje e não exibe zero", () => {
    const streak = deriveStudyStreak(
      ["2026-12-16", "2026-12-17", "2026-12-18"],
      NOW,
    );
    expect(streak.state).toBe("reparavel");
    expect(streak.canRepairToday).toBe(true);
    expect(streak.current).toBe(0);
    expect(streak.displayStreak).toBe(3);
    expect(streak.totalActiveDays).toBe(3);
    expect(streak.message).toContain("reconecta");
    expect(streak.message).not.toMatch(/perdeu|quebrou|culpa/i);
  });

  it("estudar após a falta repara a cadeia contando só dias estudados", () => {
    const streak = deriveStudyStreak(
      ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-20"],
      NOW,
    );
    expect(streak.state).toBe("estudou_hoje");
    expect(streak.current).toBe(1);
    expect(streak.repairedCurrent).toBe(4);
    expect(streak.repairsUsed).toBe(1);
    expect(streak.displayStreak).toBe(4);
  });

  it("pausa longa preserva total acumulado e última sequência", () => {
    const streak = deriveStudyStreak(
      ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"],
      NOW,
    );
    expect(streak.state).toBe("pausa");
    expect(streak.displayStreak).toBe(4);
    expect(streak.totalActiveDays).toBe(4);
    expect(streak.message).toContain("continua valendo");
  });

  it("meta semanal é 5 de 7, sem exigir perfeição diária", () => {
    const streak = deriveStudyStreak(
      [
        "2026-12-14",
        "2026-12-15",
        "2026-12-17",
        "2026-12-18",
        "2026-12-20",
      ],
      NOW,
    );
    expect(streak.activeDaysLast7).toBe(5);
    expect(streak.weeklyGoalDays).toBe(5);
    expect(streak.weeklyGoalMet).toBe(true);
    expect(streak.weeklyGoalRemaining).toBe(0);
  });

  it("sem registro convida sem culpa e sem moeda/ranking", () => {
    const streak = deriveStudyStreak([], NOW);
    expect(streak.state).toBe("sem_registro");
    expect(streak.displayStreak).toBe(0);
    expect(streak.message).toContain("5 de 7");
    expect(streak.message).not.toMatch(/moeda|ranking|pontos/i);
  });
});

describe("calibração visível (M6)", () => {
  const attempts = [
    ...Array.from({ length: 4 }, () => ({
      answered: true,
      correct: true,
      confidence: "certeza",
      disciplineId: 1,
    })),
    { answered: true, correct: false, confidence: "certeza", disciplineId: 1 },
    ...Array.from({ length: 3 }, () => ({
      answered: true,
      correct: false,
      confidence: "chute",
      disciplineId: 1,
    })),
    { answered: true, correct: true, confidence: "chute", disciplineId: 1 },
    { answered: true, correct: true, confidence: "certeza", disciplineId: 2 },
  ].map((a) => ({ ...a, confidencePhase: "before_result" }));

  it("confiança × acerto por disciplina com discriminação", () => {
    const rows = summarizeCalibrationByDiscipline(attempts, [
      { id: 1, name: "Português" },
      { id: 2, name: "Direito" },
    ]);
    const portugues = rows.find((row) => row.disciplineId === 1);
    expect(portugues?.sampleSufficient).toBe(true);
    expect(portugues?.certezaAccuracy).toBe(80);
    expect(portugues?.chuteAccuracy).toBe(25);
    expect(portugues?.discriminationPoints).toBe(55);
    const direito = rows.find((row) => row.disciplineId === 2);
    expect(direito?.sampleSufficient).toBe(false);
    expect(direito?.discriminationPoints).toBeNull();
  });

  it("conselho de chute não presume banca", () => {
    const advice = calibrationAdvice(summarizeCalibration(attempts));
    expect(advice.join(" ")).not.toMatch(/cebraspe/i);
    expect(advice.join(" ")).toContain("desconto por erro");
  });

  it("previsão pré-simulado separada dos blocos", () => {
    const summary = summarizeMockExamPredictions([
      {
        source: "simulado",
        predictedPct: 70,
        actualPct: 60,
        finishedAt: "2026-12-10T12:00:00Z",
      },
      {
        source: "simulado",
        predictedPct: 65,
        actualPct: 63,
        finishedAt: "2026-12-17T12:00:00Z",
      },
      { source: "bloco", predictedPct: 90, actualPct: 90 },
      { predictedPct: 50, actualPct: 50 },
      { source: "simulado", kind: "jol", predictedPct: 60, actualPct: 60 },
    ]);
    expect(summary.sample).toBe(2);
    expect(summary.gapPoints).toBe(-6);
    expect(summary.meanAbsErrorPoints).toBe(6);
    expect(summary.lastGapPoints).toBe(-2);
  });

  it("sem previsão de simulado, mensagem honesta sem número inventado", () => {
    const summary = summarizeMockExamPredictions([]);
    expect(summary.available).toBe(false);
    expect(summary.predictedAvg).toBeNull();
  });
});

describe("simulado baixo risco progressivo e sono protegido (M9)", () => {
  it("fidelidade sobe com simulados concluídos", () => {
    expect(
      recommendMockExamProtocol({ completedCount: 0 }).step.fidelity,
    ).toBe("leve");
    expect(
      recommendMockExamProtocol({ completedCount: 2 }).step.fidelity,
    ).toBe("intermediario");
    expect(
      recommendMockExamProtocol({ completedCount: 6 }).step.fidelity,
    ).toBe("fiel");
    for (const step of MOCK_EXAM_PROTOCOL) {
      expect(step.privateResult).toBe(true);
      expect(step.redoable).toBe(true);
      expect(step.sameDayCorrection).toBe(true);
    }
  });

  it("tamanho sugerido é fração da prova real conhecida", () => {
    const rec = recommendMockExamProtocol({
      completedCount: 0,
      fullExamQuestions: 120,
    });
    expect(rec.suggestedQuestions).toBe(30);
    expect(
      recommendMockExamProtocol({ completedCount: 0 }).suggestedQuestions,
    ).toBeNull();
  });

  it("noite muito curta autorrelatada tira a aprendizagem pesada do dia", () => {
    const rec = recommendMockExamProtocol({
      completedCount: 6,
      sleepHoursLastNight: 4,
    });
    expect(rec.shortSleep).toBe(true);
    expect(rec.heavyLearningToday).toBe(false);
    expect(rec.step.fidelity).toBe("leve");
    expect(rec.reasons.join(" ")).toContain("não orientação de saúde");
  });

  it("sono normal ou não relatado não rebaixa o nível", () => {
    expect(
      recommendMockExamProtocol({ completedCount: 6, sleepHoursLastNight: 7 })
        .step.fidelity,
    ).toBe("fiel");
    expect(
      recommendMockExamProtocol({ completedCount: 6 }).heavyLearningToday,
    ).toBe(true);
  });

  it("véspera protegida: sem simulado completo nem carga nova", () => {
    const rec = recommendMockExamProtocol({
      completedCount: 6,
      daysToExam: 1,
    });
    expect(rec.examEveProtected).toBe(true);
    expect(rec.heavyLearningToday).toBe(false);
    expect(rec.step.fidelity).toBe("leve");
    expect(rec.reasons.join(" ")).not.toMatch(/escreva|escrita expressiva/i);
  });

  it("ritmo alvo afrouxa no nível leve e aperta no fiel", () => {
    expect(paceTargetForFidelity(90, "leve")).toBe(135);
    expect(paceTargetForFidelity(90, "intermediario")).toBe(103);
    expect(paceTargetForFidelity(90, "fiel")).toBe(90);
    expect(paceTargetForFidelity(90)).toBe(90);
  });
});
