/** @vitest-environment node */
/**
 * Simulação de aceitação de 14 dias (diagnóstico v2.1 → depois).
 *
 * Antes (diagnóstico, referência): 4–6 recados/dia num teto de 3, intents
 * ricos (simulado/discursiva/edital) com 0 entregas, recado de madrugada.
 *
 * Depois (simulado aqui, com núcleo e plano REAIS — buildMentorSignalsV2,
 * mentorIntentsWithData com aging, planMentorWeek, buildPersistentMentorPlan
 * e revalidateMentorRecado na entrega): teto diário respeitado, ricos
 * presentes quando há dado, zero repetição do mesmo intent+assunto em <72h
 * sem piora material, nenhuma entrega entre 22h e 7h.
 *
 * Cada dia o aluno abre o app às 9h (o plano é refeito/retomado), os slots
 * de hoje são entregues nos horários planejados passando pela revalidação
 * fresca, e o histórico alimenta o dia seguinte — igual ao caminho real.
 * A hora preferida "aprendida" é 3h de propósito: ela não pode virar
 * entrega de madrugada.
 */
import { describe, expect, it } from "vitest";
import { addLocalDays, localDayISO } from "@shared/localDay";
import type { MentorPolicyData } from "@shared/mentorPolicy";
import {
  buildMentorSignalsV2,
  isMentorMaterialWorsening,
  revalidateMentorRecado,
  type MentorDeliveredFact,
} from "@shared/mentorProactiveV2";
import { mentorIntentsWithData, planMentorWeek } from "@shared/mentorWeek";
import {
  buildMentorExtraSignals,
  buildPersistentMentorPlan,
  type MentorDayLoad,
  type MentorPersistedPlan,
  type MentorProgressData,
} from "@shared/mentorBeatV21";

interface Delivery extends MentorDeliveredFact {
  intent: string;
  subject: string;
  fact: string;
  day: string;
}

const CAP = 3;
const START = new Date(2026, 11, 7, 9, 0, 0); // segunda, 9h local

function simulate(input: {
  dataForDay: (dayOffset: number) => MentorPolicyData;
  progressForDay?: (dayOffset: number, today: string) => MentorProgressData;
}): { deliveries: Delivery[]; table: string[] } {
  const deliveries: Delivery[] = [];
  const table: string[] = [];
  let persisted: MentorPersistedPlan | null = null;

  for (let dayOffset = 0; dayOffset < 14; dayOffset += 1) {
    const nowDate = new Date(START);
    nowDate.setDate(nowDate.getDate() + dayOffset);
    const now = nowDate.getTime();
    const today = localDayISO(nowDate);
    const data = input.dataForDay(dayOffset);
    const progress = input.progressForDay?.(dayOffset, today) ?? { today };
    const history: MentorDeliveredFact[] = deliveries.map((row) => ({
      fingerprint: row.fingerprint,
      at: row.at,
      intent: row.intent,
      subject: row.subject,
      severityBand: row.severityBand,
      value: row.value,
    }));
    const intents = mentorIntentsWithData(data, history, now);
    const extraSignals = buildMentorExtraSignals(data, progress);
    const candidates = planMentorWeek({
      now,
      days: 7,
      dailyCapChoice: CAP,
      deliveredToday: 0,
      pendingToday: 0,
      intents,
      // Hora "aprendida" de madrugada: tem de ser empurrada para fora do
      // silêncio, nunca virar entrega às 3h.
      preferredHour: 3,
      signals: buildMentorSignalsV2(data),
      history,
    });
    const existingByDay = new Map<string, MentorDayLoad>();
    for (const row of deliveries) {
      const load = existingByDay.get(row.day) ?? { delivered: 0, times: [] };
      load.delivered += 1;
      load.times.push(row.at);
      existingByDay.set(row.day, load);
    }
    const built = buildPersistentMentorPlan({
      now,
      today,
      days: 7,
      cap: CAP,
      intents,
      candidates: candidates.map((slot) => ({
        day: slot.day,
        dayOffset: slot.dayOffset,
        at: slot.at,
        intent: slot.intent,
        formato: slot.formato,
      })),
      persisted,
      liveIntents: new Set<string>([
        ...intents,
        ...extraSignals.map((signal) => signal.intent),
      ]),
      existingByDay,
      extras: extraSignals.map((signal) => ({
        intent: signal.intent,
        targetDayOffset: signal.targetDayOffset,
      })),
    });
    persisted = built.persisted;

    const todaySlots = built.slots
      .filter((slot) => slot.day === today)
      .sort((a, b) => a.at - b.at);
    const deliveredToday: string[] = [];
    for (const slot of todaySlots) {
      const extra = extraSignals.find((row) => row.intent === slot.intent);
      if (extra) {
        // Extra de hoje (véspera/dia da prova etc.): fato do próprio sinal,
        // cooldown de 72h pelo fingerprint estável.
        const repeated = deliveries.some(
          (row) =>
            row.fingerprint === extra.fingerprint &&
            slot.at - row.at < 72 * 60 * 60 * 1000,
        );
        if (repeated) continue;
        deliveries.push({
          fingerprint: extra.fingerprint,
          at: slot.at,
          intent: extra.intent,
          subject: extra.intent,
          fact: extra.fact,
          day: today,
        });
        deliveredToday.push(extra.intent);
        continue;
      }
      const signal = buildMentorSignalsV2(data).find(
        (row) => row.intent === slot.intent,
      );
      const decision = revalidateMentorRecado({
        intent: slot.intent as never,
        fingerprint: signal?.fingerprint ?? null,
        data,
        history: deliveries,
        now: slot.at,
      });
      if (decision.action === "skip") continue;
      const delivered = decision.signal;
      deliveries.push({
        fingerprint: delivered.fingerprint,
        at: slot.at,
        intent: delivered.intent,
        subject: delivered.subject,
        severityBand: delivered.severityBand,
        value: delivered.value,
        fact: delivered.fact,
        day: today,
      });
      deliveredToday.push(delivered.intent);
    }
    table.push(
      `${today} (${deliveredToday.length}/${CAP}): ${deliveredToday.join(", ") || "—"}`,
    );
  }
  return { deliveries, table };
}

function assertAcceptance(
  deliveries: Delivery[],
  options: { richExpected: boolean },
) {
  // Teto diário respeitado.
  const byDay = new Map<string, number>();
  for (const row of deliveries)
    byDay.set(row.day, (byDay.get(row.day) ?? 0) + 1);
  for (const [day, count] of byDay)
    expect(count, `teto estourado em ${day}`).toBeLessThanOrEqual(CAP);

  // Nenhuma entrega entre 22h e 7h.
  for (const row of deliveries) {
    const hour = new Date(row.at).getHours();
    expect(
      hour >= 22 || hour < 7,
      `entrega de madrugada: ${row.intent} às ${hour}h`,
    ).toBe(false);
  }

  // Zero repetição do mesmo intent+assunto em <72h sem piora material.
  const sorted = [...deliveries].sort((a, b) => a.at - b.at);
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const a = sorted[i];
      const b = sorted[j];
      if (b.at - a.at >= 72 * 60 * 60 * 1000) break;
      if (a.intent !== b.intent || a.subject !== b.subject) continue;
      expect(
        isMentorMaterialWorsening(a, b),
        `repetição <72h sem piora: ${a.intent}|${a.subject}`,
      ).toBe(true);
    }
  }

  if (options.richExpected) {
    for (const rich of ["simulado", "discursiva", "edital_cobertura"]) {
      expect(
        deliveries.filter((row) => row.intent === rich).length,
        `intent rico sem entrega: ${rich}`,
      ).toBeGreaterThan(0);
    }
  }
}

describe("simulação de aceitação — 14 dias de proatividade", () => {
  it("ativo com simulado fraco + discursiva + edital: ricos falam, teto e silêncio valem", () => {
    const { deliveries, table } = simulate({
      dataForDay: (dayOffset) => ({
        pendingRevisions: 14,
        todayRevisions: [
          { discipline: "Português", topic: "Crase", revisionNumber: 2 },
        ],
        revisionQueue: [
          {
            discipline: "Português",
            topic: "Crase",
            dueInDays: -2,
            overdueDays: 2,
          },
        ],
        streak: { current: 9 + dayOffset, studiedToday: true },
        lastStudyDay: addLocalDays(localDayISO(START), dayOffset),
        daysWithoutStudy: 0,
        daysToExam: 45 - dayOffset,
        accuracy: 58,
        questionsResolved: 420,
        weakDisciplines: [
          { name: "Português", accuracy: 52, questionsResolved: 120 },
        ],
        errorPattern: [
          { discipline: "Português", topic: "Crase", count: 5, total: 9 },
        ],
        recentErrors: [
          { discipline: "Português", topic: "Crase", count: 5, total: 9 },
        ],
        errorRetests: {
          due: 2,
          topic: "Crase",
          discipline: "Português",
          overdueDays: 1,
        },
        minutesByDiscipline: [
          { name: "Português", minutes: 900, accuracy: 52 } as never,
          { name: "Direito Administrativo", minutes: 300 },
        ],
        essays: 2,
        mockExam: {
          date: addLocalDays(localDayISO(START), -3),
          scorePct: 54,
          cutoffPct: 70,
          weakestDiscipline: "Português",
          weakestAccuracy: 41,
        },
        essayTraining: {
          count: 1,
          daysSinceLast: 21 + dayOffset,
          weakestCriterion: "coesão",
          editalHasDiscursiva: true,
        },
        editalCoverage: {
          coveragePercent: 38,
          rows: 40,
          rowsLinked: 15,
          emptyBlock: "Direito Constitucional",
          topPriority: "Direito Constitucional",
        },
      }),
    });
    console.log(["[simulação ativo] entregas por dia:", ...table].join("\n"));
    expect(deliveries.length).toBeGreaterThan(0);
    assertAcceptance(deliveries, { richExpected: true });
  });

  it("parado: dias_parado fala sem virar spam diário", () => {
    const { deliveries, table } = simulate({
      dataForDay: (dayOffset) => ({
        pendingRevisions: 30,
        todayRevisions: [
          { discipline: "Português", topic: "Crase", revisionNumber: 1 },
        ],
        streak: { current: 0, studiedToday: false },
        daysWithoutStudy: 4 + dayOffset,
        daysToExam: 80 - dayOffset,
        errorPattern: [
          { discipline: "Português", topic: "Crase", count: 4, total: 7 },
        ],
        recentErrors: [
          { discipline: "Português", topic: "Crase", count: 4, total: 7 },
        ],
        minutesByDiscipline: [{ name: "Português", minutes: 600 }],
        essays: 0,
      }),
    });
    console.log(["[simulação parado] entregas por dia:", ...table].join("\n"));
    expect(
      deliveries.filter((row) => row.intent === "dias_parado").length,
    ).toBeGreaterThan(0);
    assertAcceptance(deliveries, { richExpected: false });
  });

  it("véspera e dia da prova: extras entram sem furar teto nem madrugada", () => {
    // Prova no dia 10 da simulação: véspera (dia 9) e dia da prova (dia 10)
    // são extras de alvo curto; depois dela o plano volta ao normal.
    const { deliveries, table } = simulate({
      dataForDay: (dayOffset) => ({
        pendingRevisions: 6,
        todayRevisions: [
          { discipline: "Português", topic: "Crase", revisionNumber: 3 },
        ],
        streak: { current: 15 + dayOffset, studiedToday: true },
        daysWithoutStudy: 0,
        daysToExam: dayOffset <= 10 ? 10 - dayOffset : 90,
        errorPattern: [
          { discipline: "Português", topic: "Crase", count: 3, total: 6 },
        ],
        recentErrors: [
          { discipline: "Português", topic: "Crase", count: 3, total: 6 },
        ],
        minutesByDiscipline: [{ name: "Português", minutes: 800 }],
        essays: 3,
        mockExam: {
          date: addLocalDays(localDayISO(START), 6),
          scorePct: 62,
          cutoffPct: 70,
          weakestDiscipline: "Português",
          weakestAccuracy: 48,
        },
        essayTraining: {
          count: 2,
          daysSinceLast: 16 + dayOffset,
          weakestCriterion: "coesão",
          editalHasDiscursiva: true,
        },
        editalCoverage: {
          coveragePercent: 44,
          rows: 40,
          rowsLinked: 18,
          emptyBlock: "Direito Constitucional",
        },
      }),
    });
    console.log(["[simulação véspera] entregas por dia:", ...table].join("\n"));
    expect(
      deliveries.filter((row) => row.intent === "vespera_prova").length,
    ).toBeGreaterThan(0);
    expect(
      deliveries.filter((row) => row.intent === "dia_prova").length,
    ).toBeGreaterThan(0);
    assertAcceptance(deliveries, { richExpected: true });
  });
});
