import { describe, expect, test } from "vitest";
import {
  MENTOR_WEEK_DAYS,
  MENTOR_WEEK_LEAD_MS,
  MENTOR_WEEK_MIN_GAP_MS,
  mentorIntentsWithData,
  mentorWeekDayStart,
  planMentorWeek,
  type MentorIntent,
} from "../shared/mentorWeek";
import { localDayISO } from "../shared/localDay";
import {
  MENTOR_DAILY_CAP_HARD,
  autoMentorDailyCap,
  clampMentorDailyCap,
  mentorDailyCapForDay,
} from "../shared/mentorPolicy";

/** 6.10.2: plano de 7 dias, rotação de assunto e teto automático com trava 8. */

const now = new Date(2026, 11, 8, 9, 0, 0).getTime(); // 08/12/2026 09:00 local
const allIntents = [
  "revisao_vencida",
  "prova_proxima",
  "erro_recorrente",
  "dias_parado",
  "tempo_materia",
  "redacao",
] as const;

describe("plano da semana do mentor", () => {
  test("uma abertura agenda os próximos 7 dias", () => {
    const slots = planMentorWeek({
      now,
      dailyCapChoice: 0,
      intents: [...allIntents] as MentorIntent[],
    });

    expect(slots.length).toBeGreaterThanOrEqual(MENTOR_WEEK_DAYS);
    const days = Array.from(new Set(slots.map((slot) => slot.dayOffset))).sort(
      (a, b) => a - b,
    );
    expect(days).toEqual([0, 1, 2, 3, 4, 5, 6]);

    // Hoje começa em agora + 5 min, não em "agora + 60s".
    expect(slots[0].at).toBe(now + 5 * 60 * 1000);
    expect(slots[0].day).toBe(localDayISO(new Date(now)));
  });

  test("o mesmo tipo de recado não repete em dias seguidos", () => {
    const slots = planMentorWeek({
      now,
      dailyCapChoice: 0,
      intents: [...allIntents] as MentorIntent[],
    });

    for (let index = 1; index < slots.length; index += 1) {
      const previous = slots[index - 1];
      const current = slots[index];
      // Só compara dias diferentes; dentro do mesmo dia pode repetir só se
      // houver mais recados do que assuntos.
      if (current.dayOffset !== previous.dayOffset) {
        expect(current.intent).not.toBe(previous.intent);
      }
    }
  });

  test("com um único assunto disponível, usa dia sim dia não", () => {
    const slots = planMentorWeek({
      now,
      dailyCapChoice: 0,
      intents: ["revisao_vencida"],
    });

    expect(slots.map((slot) => slot.dayOffset)).toEqual([0, 2, 4, 6]);
    expect(new Set(slots.map((slot) => slot.intent))).toEqual(
      new Set(["revisao_vencida"]),
    );
  });

  test("sem dado real para citar não planeja nada", () => {
    expect(planMentorWeek({ now, intents: [] })).toEqual([]);
    expect(mentorIntentsWithData({})).toEqual([]);
  });

  test("respeita o que já saiu hoje e o teto automático", () => {
    const intents: MentorIntent[] = ["revisao_vencida", "erro_recorrente"];
    // Teto automático com dois sinais = 2; um já entregue hoje = 1 vaga.
    const slots = planMentorWeek({
      now,
      dailyCapChoice: 0,
      deliveredToday: 1,
      pendingToday: 0,
      intents,
    });
    expect(slots.filter((slot) => slot.dayOffset === 0)).toHaveLength(1);

    // Teto já usado não agenda nada hoje, mas os dias futuros continuam.
    const full = planMentorWeek({
      now,
      dailyCapChoice: 0,
      deliveredToday: 2,
      pendingToday: 0,
      intents,
    });
    expect(full.filter((slot) => slot.dayOffset === 0)).toHaveLength(0);
    expect(full.filter((slot) => slot.dayOffset > 0).length).toBeGreaterThan(0);
  });

  test("teto automático 1..3, escolha até 12, disjuntor em 24", () => {
    expect(autoMentorDailyCap(0)).toBe(1);
    expect(autoMentorDailyCap(2)).toBe(2);
    expect(autoMentorDailyCap(9)).toBe(3);

    expect(clampMentorDailyCap(undefined)).toBe(0); // automático
    expect(clampMentorDailyCap(12)).toBe(12);
    expect(clampMentorDailyCap(99)).toBe(12);

    // A escolha do perfil manda (até 12); o disjuntor de 24 é rede de
    // segurança, não limite de produto.
    expect(mentorDailyCapForDay(12, 6)).toBe(12);
    expect(MENTOR_DAILY_CAP_HARD).toBe(24);
    expect(mentorDailyCapForDay(0, 4)).toBe(3);
    expect(mentorDailyCapForDay(2, 6)).toBe(2);
  });

  test("espaçamento mínimo de 30 min (decisão do CTO)", () => {
    expect(MENTOR_WEEK_MIN_GAP_MS).toBe(30 * 60 * 1000);
  });

  test("espalha dentro do dia, com o espaçamento mínimo entre recados", () => {
    const slots = planMentorWeek({
      now,
      dailyCapChoice: 8,
      intents: [...allIntents] as MentorIntent[],
    });

    for (const slot of slots) {
      const start = mentorWeekDayStart(now, slot.dayOffset);
      const end = start + 24 * 60 * 60 * 1000;
      expect(slot.at).toBeGreaterThanOrEqual(start);
      expect(slot.at).toBeLessThan(end);
    }

    for (let index = 1; index < slots.length; index += 1) {
      if (slots[index].dayOffset === slots[index - 1].dayOffset) {
        expect(slots[index].at - slots[index - 1].at).toBeGreaterThanOrEqual(
          MENTOR_WEEK_MIN_GAP_MS,
        );
      }
    }
  });
});

describe("fim do dia: o plano nunca devolve horário vencido", () => {
  // QA 6.10.2: às 23:56 o plano devolvia 23:55 (`end - 5min` já tinha vencido).
  // O alarme descartava, mas a tela podia mostrar horário no passado.
  const lastMinutes = [55, 57, 58, 59];
  const lateNow = (minute: number) =>
    new Date(2026, 11, 8, 23, minute, 0).getTime();

  test("23:55, 23:56 e 23:59 devolvem pelo menos agora + 5 min", () => {
    for (const minute of [55, 56, 59]) {
      const base = lateNow(minute);
      const slots = planMentorWeek({
        now: base,
        dailyCapChoice: 0,
        intents: [...allIntents] as MentorIntent[],
      });
      expect(slots.length).toBeGreaterThan(0);
      for (const slot of slots) {
        expect(slot.at).toBeGreaterThanOrEqual(base + MENTOR_WEEK_LEAD_MS);
      }
    }
  });

  test("com teto cheio e pouco minuto restante, um recado só, no piso", () => {
    const base = lateNow(56);
    const slots = planMentorWeek({
      now: base,
      dailyCapChoice: 12,
      intents: [...allIntents] as MentorIntent[],
    });
    const todaySlots = slots.filter((slot) => slot.dayOffset === 0);
    expect(todaySlots).toHaveLength(1);
    expect(todaySlots[0].at).toBe(base + MENTOR_WEEK_LEAD_MS);

    // E o dia seguinte continua normal, de manhã e à noite.
    const tomorrow = slots.filter((slot) => slot.dayOffset === 1);
    expect(tomorrow.length).toBeGreaterThan(0);
    for (const slot of tomorrow) {
      expect(slot.at).toBeGreaterThan(todaySlots[0].at);
    }
  });

  test("nunca passa de 24h depois de agora em nenhum minuto do último trecho", () => {
    for (const minute of lastMinutes) {
      const base = lateNow(minute);
      const slots = planMentorWeek({
        now: base,
        dailyCapChoice: 12,
        intents: [...allIntents] as MentorIntent[],
      });
      for (const slot of slots) {
        expect(slot.at - base).toBeLessThanOrEqual(8 * 24 * 60 * 60 * 1000);
      }
    }
  });
});
