import { describe, expect, test } from "vitest";
import { readFileSync } from "fs";
import {
  applyMentorIntentControlAction,
  mentorCurrentDeliveryWindow,
  mentorIntentControlAllows,
  mentorSuppressExpiredQueue,
  sanitizeMentorDeliveryWindows,
} from "../shared/mentorQuiet";
import { planMentorWeek } from "../shared/mentorWeek";
import {
  mentorFadeAllows,
  mentorIntentFade,
  mentorStudyWithoutNotification,
  mentorWhyNow,
} from "../shared/mentorProactiveV2";
import { buildMentorExtraSignals } from "../shared/mentorBeatV21";
import {
  buildMentorNativeSnapshotBase,
  buildMentorProactiveConfig,
  decideMentorNative,
  finalizeMentorNativeSnapshot,
} from "../shared/mentorNativeSnapshot";
import { MENTOR_RECADO_ACTIONS } from "../shared/mentorRecado";

const windows = [
  { hour: 8, minute: 0 },
  { hour: 13, minute: 0 },
  { hour: 19, minute: 0 },
];

function snapshotAt(now: number, extra: Record<string, unknown> = {}) {
  const base = buildMentorNativeSnapshotBase({
    data: {
      pendingRevisions: 5,
      revisionQueue: [{ topic: "Atos", overdueDays: 3 }],
      lastStudyDay: "2026-12-18",
    } as any,
    revisions: [
      { topicId: 1, scheduledDate: "2026-12-17", completed: false },
      { topicId: 1, scheduledDate: "2026-12-17", completed: false },
      { topicId: 1, scheduledDate: "2026-12-17", completed: false },
    ],
    errors: [],
    topics: [{ id: 1, name: "Atos", disciplineId: 1 }],
    disciplines: [{ id: 1, name: "Direito" }],
    now,
  });
  return finalizeMentorNativeSnapshot(base, {
    pausedUntil: null,
    dailyCap: 3,
    deliveredToday: 0,
    now,
    deliveryWindows: windows,
    ...extra,
  } as any);
}

describe("C2 janelas são preferência, não portão", () => {
  test("sem janela padrão; preferência registrada fica, até de madrugada", () => {
    // Sem janela-portão (ordem do dono): ausente = nenhuma janela (antes
    // o padrão 8h/13h/19h calava o resto do dia); o que o aluno registrou
    // fica como preferência, sem teto de 3 nem descarte por "silêncio".
    expect(sanitizeMentorDeliveryWindows(undefined)).toEqual([]);
    expect(
      sanitizeMentorDeliveryWindows([
        { hour: 23, minute: 0 },
        { hour: 8, minute: 30 },
        { hour: 8, minute: 30 },
        { hour: 13, minute: 0 },
        { hour: 19, minute: 0 },
        { hour: 20, minute: 0 },
        { hour: 3, minute: 0 },
      ]),
    ).toEqual([
      { hour: 3, minute: 0 },
      { hour: 8, minute: 30 },
      { hour: 13, minute: 0 },
      { hour: 19, minute: 0 },
      { hour: 20, minute: 0 },
      { hour: 23, minute: 0 },
    ]);
    expect(sanitizeMentorDeliveryWindows([])).toEqual([]);
  });

  test("plano prefere horários de janela registrada", () => {
    const now = new Date(2026, 11, 20, 7, 0).getTime();
    const slots = planMentorWeek({
      now,
      days: 2,
      dailyCapChoice: 3,
      intents: ["revisao_vencida", "erro_recorrente", "simulado"],
      deliveryWindows: windows,
    });
    const hours = slots
      .filter((slot) => slot.dayOffset === 1)
      .map((slot) => new Date(slot.at).getHours());
    expect(hours.length).toBeGreaterThan(0);
    expect(hours.length).toBeLessThanOrEqual(3);
    expect(new Set(hours).size).toBe(hours.length);
    for (const hour of hours) expect([8, 13, 19]).toContain(hour);
  });

  test("sem intenção com dado, zero slots mesmo com janela livre", () => {
    const now = new Date(2026, 11, 20, 7, 0).getTime();
    expect(
      planMentorWeek({ now, intents: [], deliveryWindows: windows }),
    ).toEqual([]);
  });

  test("worker fora da janela entrega igual; dentro também, com por que agora", () => {
    // Janela não cala (ordem do dono): fora dela e às 3h entrega igual.
    const outside = new Date(2026, 11, 20, 10, 0).getTime();
    const outsideDecision = decideMentorNative({
      snapshot: snapshotAt(outside),
      now: outside,
      mode: "periodic",
    });
    expect(outsideDecision.action).toBe("notify");
    expect(outsideDecision.reason).toBe("fato_novo");
    const madrugada = new Date(2026, 11, 20, 3, 0).getTime();
    expect(
      decideMentorNative({
        snapshot: snapshotAt(madrugada),
        now: madrugada,
        mode: "periodic",
      }).action,
    ).toBe("notify");
    const inside = new Date(2026, 11, 20, 8, 10).getTime();
    const decision = decideMentorNative({
      snapshot: snapshotAt(inside),
      now: inside,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.whyNow).toContain("dado real");
    expect(decision.source).toBeTruthy();
  });

  test("segundo item na mesma janela também entrega", () => {
    const inside = new Date(2026, 11, 20, 8, 20).getTime();
    const snapshot = snapshotAt(inside, {
      history: [
        {
          fingerprint: "erro_recorrente|atos|media",
          at: new Date(2026, 11, 20, 8, 5).getTime(),
          intent: "erro_recorrente",
        },
      ],
    });
    // Sem teto por janela nem cooldown: o segundo item sai também.
    const decision = decideMentorNative({
      snapshot,
      now: inside,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.reason).not.toBe("janela_ja_usada");
  });

  test("expirado é suprimido, follow-up explícito não", () => {
    const now = new Date(2026, 11, 20, 8, 0).getTime();
    const result = mentorSuppressExpiredQueue(
      [
        { at: now - 2 * 3_600_000, kind: "recado" },
        { at: now - 2 * 3_600_000, kind: "follow_up" },
        { at: now + 3_600_000, kind: "recado" },
      ],
      now,
    );
    expect(result.suppressed).toHaveLength(1);
    expect(result.kept).toHaveLength(2);
    const late = decideMentorNative({
      snapshot: snapshotAt(now),
      now,
      mode: "scheduled",
      scheduledIntent: "revisao_vencida",
      scheduledAt: now - 2 * 3_600_000,
    });
    expect(late.reason).toBe("expirado_suprimido");
  });

  test("canal proativo silencioso e follow-up audível no Android e desktop", () => {
    const scheduler = readFileSync(
      "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
      "utf8",
    );
    expect(scheduler).toContain("IMPORTANCE_LOW");
    expect(scheduler).toContain("setSilent(!followUp)");
    expect(scheduler).toContain("IMPORTANCE_HIGH");
    const desktop = readFileSync("client/src/lib/mentorBeat.ts", "utf8");
    expect(desktop).toContain("silent: true");
  });
});

describe("C5 sem fade-out; estudo sem notificação é medição", () => {
  const today = "2026-12-20";
  const studyDays = Array.from({ length: 21 }, (_, index) =>
    new Date(Date.parse(`${today}T12:00:00`) - index * 86_400_000)
      .toISOString()
      .slice(0, 10),
  ).filter((_, index) => index % 7 !== 6);

  test("rotina estabilizada não reduz nem aposenta o lembrete", () => {
    // Sem fade-out/cooldown (ordem do dono): rotina é medição; o nível
    // fica 0 e o intervalo mínimo é zero, ontem ou há 10 dias.
    const fade = mentorIntentFade({
      intent: "revisao_vencida",
      studyDays,
      today,
    });
    expect(fade.level).toBe(0);
    expect(fade.minIntervalDays).toBe(0);
    expect(fade.studiedLast7).toBeGreaterThan(0);
    const now = Date.parse(`${today}T08:00:00`);
    expect(mentorFadeAllows(fade, now, now - 86_400_000)).toBe(true);
    expect(mentorFadeAllows(fade, now, now - 10 * 86_400_000)).toBe(true);
  });

  test("rotina quebrada é detectada como medição", () => {
    const fade = mentorIntentFade({
      intent: "revisao_vencida",
      studyDays: studyDays.slice(5),
      today,
    });
    expect(fade.routineBroken).toBe(true);
    expect(fade.level).toBe(0);
  });

  test("registro de estudo sem notificação é exposto para medição", () => {
    const result = mentorStudyWithoutNotification({
      studyDays: ["2026-12-18", "2026-12-19", "2026-12-20"],
      notificationDays: ["2026-12-19"],
      today,
      windowDays: 7,
    });
    expect(result.studiedDays).toBe(3);
    expect(result.studiedWithoutNotificationDays).toBe(2);
    expect(result.ratioWithoutNotification).toBeCloseTo(2 / 3);
    const config = buildMentorProactiveConfig({
      settings: {},
      studyDays: ["2026-12-20"],
      notificationDays: [],
      today,
    });
    expect(config.studyWithoutNotification.studiedDays).toBe(1);
    // Sem janela padrão que cale o resto do dia.
    expect(config.deliveryWindows).toEqual([]);
  });
});

describe("M7 check-in semanal", () => {
  test("digest + plano se-então do aluno, uma vez por semana", () => {
    const signals = buildMentorExtraSignals(
      {},
      {
        today: "2026-12-20",
        weeklyMinutes: 240,
        studyDaysLast7: 5,
        weeklyPlan: {
          trigger: "eu terminar o café",
          action: "abro as revisões por 15 minutos",
          weekday: 0,
          updatedAt: 1,
        },
      },
    );
    const checkin = signals.find(
      (signal) => signal.intent === "checkin_semanal",
    );
    expect(checkin).toBeTruthy();
    expect(checkin!.fact).toContain("240 minutos");
    expect(checkin!.fact).toContain("se eu terminar o café");
    expect(checkin!.fact).toContain("então abro as revisões");
    expect(checkin!.targetDayOffset).toBe(0);
  });
});

describe("M10 por que agora, fonte e controles", () => {
  test("ações completas e explicação com fonte do fato", () => {
    expect(MENTOR_RECADO_ACTIONS.map((action) => action.id)).toEqual([
      "fazer",
      "adiar",
      "menos_disso",
      "pausar_intencao",
    ]);
    const explanation = mentorWhyNow({
      intent: "revisao_vencida",
      fact: "5 revisões vencidas.",
      windowLabel: "08h",
    });
    // Por que agora é o fato, não a janela (janela não é portão).
    expect(explanation.whyNow).toContain("5 revisões vencidas");
    expect(explanation.whyNow).not.toContain("08h");
    expect(explanation.source).toContain("revisões");
  });

  test("menos disso é preferência sem prazo; pausar cala; retomar libera", () => {
    const now = Date.parse("2026-12-20T08:00:00");
    const less = applyMentorIntentControlAction(
      {},
      "revisao_vencida",
      "menos_disso",
      now,
    );
    // "Menos disso" não espaça nem expira (ordem do dono): preferência
    // registrada, nunca cooldown; só pausar cala.
    expect(less.revisao_vencida.lessUntil).toBeNull();
    expect(
      mentorIntentControlAllows(less.revisao_vencida, now + 86_400_000, now),
    ).toBe(true);
    expect(
      mentorIntentControlAllows(
        less.revisao_vencida,
        now + 8 * 86_400_000,
        now,
      ),
    ).toBe(true);
    const paused = applyMentorIntentControlAction(
      less,
      "revisao_vencida",
      "pausar_intencao",
      now,
    );
    expect(mentorIntentControlAllows(paused.revisao_vencida, now)).toBe(false);
    const resumed = applyMentorIntentControlAction(
      paused,
      "revisao_vencida",
      "retomar_intencao",
      now,
    );
    expect(resumed.revisao_vencida).toBeUndefined();
  });

  test("controle persistido no snapshot cala o worker", () => {
    const inside = new Date(2026, 11, 20, 8, 10).getTime();
    const snapshot = snapshotAt(inside, {
      intentControls: {
        revisao_vencida: { mode: "pausado", updatedAt: inside },
        dias_parado: { mode: "pausado", updatedAt: inside },
      },
    });
    const decision = decideMentorNative({
      snapshot,
      now: inside,
      mode: "periodic",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("intencao_pausada");
  });

  test("paridade Java: portões de janela/fade fora, pausa dentro", () => {
    const java = readFileSync(
      "android/app/src/main/java/com/soe/estudos/MentorDecision.java",
      "utf8",
    );
    for (const reason of [
      "fora_da_janela",
      "janela_ja_usada",
      "menos_disso",
      "rotina_estabilizada",
    ]) {
      expect(java, reason).not.toContain(`"${reason}"`);
    }
    // expirado_suprimido é do núcleo JS (teste acima); o Java ainda não
    // tem esse motivo — divergência a fechar na frente Java, não aqui.
    for (const reason of ["intencao_pausada"]) {
      expect(java, reason).toContain(reason);
    }
    const scheduler = readFileSync(
      "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
      "utf8",
    );
    // Sem "menos disso" como portão no nativo: pausar é o controle.
    expect(scheduler).not.toContain("Menos disso");
    expect(scheduler).toContain("Pausar intenção");
    expect(scheduler).toContain('"Adiar"');
  });

  test("janela atual respeita graça de 45 minutos", () => {
    const now = new Date(2026, 11, 20, 8, 44).getTime();
    expect(mentorCurrentDeliveryWindow(now, windows)).toBeTruthy();
    expect(mentorCurrentDeliveryWindow(now + 2 * 60_000, windows)).toBeNull();
  });
});
