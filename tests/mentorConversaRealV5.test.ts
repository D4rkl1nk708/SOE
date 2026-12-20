/** @vitest-environment node */
/**
 * Conversa real v5 (leva ciência 6.10.23): janela escolhida com por que
 * agora e fonte, fade-out por rotina, erro seguro na frente do reteste
 * variante, acerto sem IA separado e streak reparável sem zero punitivo.
 * REAL: funções compartilhadas que plano, worker, caderno e UI consomem.
 * Sem IA e sem relógio de parede: datas fixas.
 */
import { describe, expect, it } from "vitest";
import {
  mentorIntentFade,
  mentorWhyNow,
} from "@shared/mentorProactiveV2";
import { variantRetestQueue } from "@shared/errorNotebook";
import { summarizeAssistance } from "@shared/tutorPolicy";
import { deriveStudyStreak } from "@shared/studyStreak";

describe("conversa real v5 — ciência aplicada", () => {
  it("recado na janela explica por que agora, com fonte", () => {
    const why = mentorWhyNow({
      intent: "simulado",
      fact: "último simulado em 52%, abaixo da meta de 65%",
      windowLabel: "08:00",
    });
    console.log(
      `[08:00] Mentor: Último simulado em 52%, abaixo da meta de 65%. Comece por Português.\n` +
        `  por que agora: ${why.whyNow} (fonte: ${why.source})\n` +
        `  ações: fazer / adiar / menos disso / pausar intenção`,
    );
    expect(why.whyNow).toContain("08:00");
    expect(why.source.length).toBeGreaterThan(0);
  });

  it("rotina estabilizada espaça o lembrete em vez de insistir", () => {
    const studyDays = Array.from({ length: 14 }, (_, i) =>
      new Date(Date.UTC(2026, 11, 19 - i)).toISOString().slice(0, 10),
    );
    const fade = mentorIntentFade({
      intent: "dias_parado",
      studyDays,
      today: "2026-12-19",
    });
    console.log(
      `  [rotina 14/14 dias] fade nível ${fade.level}: lembrete no mínimo a cada ${fade.minIntervalDays} dias`,
    );
    expect(fade.level).toBeGreaterThan(0);
    expect(fade.minIntervalDays).toBeGreaterThanOrEqual(3);
  });

  it("erro seguro vem primeiro no reteste variante e acerto sem IA é separado", () => {
    const queue = variantRetestQueue(
      [
        {
          id: 1,
          topicId: 1,
          questionText: "q1",
          userAnswer: "B",
          correctAnswer: "A",
          confidence: "chute",
          confidencePhase: "pre_gabarito",
          reviewState: "pendente",
          retestDueDate: "2026-12-18",
          createdAt: "2026-12-10",
        } as never,
        {
          id: 2,
          topicId: 1,
          questionText: "q2",
          userAnswer: "C",
          correctAnswer: "A",
          confidence: "certeza",
          confidencePhase: "pre_gabarito",
          chosenDistractor: "C",
          reviewState: "pendente",
          retestDueDate: "2026-12-19",
          createdAt: "2026-12-12",
        } as never,
      ],
      "2026-12-19",
    );
    const summary = summarizeAssistance([
      { correct: true, assisted: false },
      { correct: false, assisted: false },
      { correct: true, assisted: true },
      { correct: true },
    ]);
    console.log(
      `  [reteste] primeiro: erro seguro=${queue[0]?.highConfidence} — ${queue[0]?.reason}\n` +
        `  [sessão] sem IA ${summary.unaided.correct}/${summary.unaided.answered}, assistido ${summary.assisted.correct}/${summary.assisted.answered}, legado ${summary.unknown.answered}`,
    );
    expect(queue[0]?.highConfidence).toBe(true);
    expect(summary.unaided.answered).toBe(2);
    expect(summary.unknown.answered).toBe(1);
  });

  it("falta isolada não zera a sequência exibida", () => {
    const streak = deriveStudyStreak(
      ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-19"],
      Date.parse("2026-12-19T12:00:00"),
    );
    console.log(
      `  [streak] exibida=${streak.displayStreak}, semana=${streak.activeDaysLast7}/${streak.weeklyGoalDays}, total=${streak.totalActiveDays}, estado=${streak.state}`,
    );
    expect(streak.displayStreak).toBeGreaterThan(0);
    expect(streak.totalActiveDays).toBe(4);
  });
});
