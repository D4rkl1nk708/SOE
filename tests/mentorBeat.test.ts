import { describe, expect, test } from "vitest";
import {
  MENTOR_BEAT_LEAD_MS,
  MENTOR_BEAT_MIN_GAP_MS,
  nextMentorBeatTime,
  planMentorBeatTimes,
} from "../shared/mentorBeat";

/** 6.10.1: o horário do recado é espalhado no dia, não tudo em "agora + 60s". */

const nineAM = new Date("2026-12-08T12:00:00.000Z").getTime(); // 09h BRT
const dayEnd = new Date("2026-12-09T01:00:00.000Z").getTime(); // 22h BRT

describe("plano do recado proativo", () => {
  test("teto efetivo já resolvido (disjuntor 24), sem automático aqui", () => {
    // 0 (automático) não chega nesta função: quem resolve é o plano do dia.
    expect(
      planMentorBeatTimes({ now: nineAM, dayEnd, dailyCap: 0 }),
    ).toHaveLength(1);
    // Com 24 livres e o dia inteiro, o espaçamento de 30 min manda no número.
    expect(
      planMentorBeatTimes({ now: nineAM, dayEnd, dailyCap: 99 }).length,
    ).toBeLessThanOrEqual(24);
  });

  test("conta entregues + agendados e nunca fica negativo", () => {
    expect(
      planMentorBeatTimes({
        now: nineAM,
        dayEnd,
        dailyCap: 4,
        deliveredToday: 1,
        pendingToday: 1,
      }),
    ).toHaveLength(2);
    expect(
      planMentorBeatTimes({
        now: nineAM,
        dayEnd,
        dailyCap: 4,
        deliveredToday: 3,
        pendingToday: 1,
      }),
    ).toEqual([]);
    expect(
      planMentorBeatTimes({
        now: nineAM,
        dayEnd,
        dailyCap: 4,
        deliveredToday: 9,
        pendingToday: 0,
      }),
    ).toEqual([]);
  });

  test("espalha os horários no dia, com folga mínima entre eles", () => {
    const times = planMentorBeatTimes({
      now: nineAM,
      dayEnd,
      dailyCap: 4,
      deliveredToday: 0,
      pendingToday: 0,
    });

    expect(times).toHaveLength(4);
    expect(times[0]).toBeGreaterThanOrEqual(nineAM + MENTOR_BEAT_LEAD_MS);
    expect(times[3]).toBeLessThanOrEqual(dayEnd);
    for (let index = 1; index < times.length; index++) {
      expect(times[index] - times[index - 1]).toBeGreaterThanOrEqual(
        MENTOR_BEAT_MIN_GAP_MS,
      );
    }
    // Não é tudo no mesmo minuto.
    expect(times[3] - times[0]).toBeGreaterThan(6 * 60 * 60 * 1000);
  });

  test("sobrou pouco dia: encosta em agora, sem janela proibida", () => {
    // 21h50 de 08/12: sobram 10 minutos até o fim do "dia" do agendador.
    const almostOver = new Date("2026-12-09T00:50:00.000Z").getTime();
    const times = planMentorBeatTimes({
      now: almostOver,
      dayEnd: new Date("2026-12-09T01:00:00.000Z").getTime(),
      dailyCap: 4,
      deliveredToday: 0,
      pendingToday: 0,
    });

    // Ainda sai recado: silêncio é por conteúdo, não por hora.
    expect(times).toHaveLength(1);
    expect(times[0]).toBe(almostOver + MENTOR_BEAT_LEAD_MS);
    expect(nextMentorBeatTime({ now: almostOver, dailyCap: 4 })).toBe(
      almostOver + MENTOR_BEAT_LEAD_MS,
    );
  });

  test("de madrugada o dia do agendador é o que vem, e os recados se espalham", () => {
    // 00h30 local: o dia do agendador é o que vem em qualquer fuso.
    const dawn = new Date(2026, 11, 9, 0, 30, 0).getTime();
    const times = planMentorBeatTimes({
      now: dawn,
      dailyCap: 4,
      deliveredToday: 0,
      pendingToday: 0,
    });

    expect(times).toHaveLength(4);
    expect(times[3] - times[0]).toBeGreaterThan(6 * 60 * 60 * 1000);
  });
});
