/** @vitest-environment node */
/**
 * Caminho real com o app fechado: worker periódico + fila agendada sem
 * cooldown, sem silêncio noturno e sem teto padrão (ordem do dono), sem
 * permissão, ignore total, snapshot velho/v1, prova amanhã e madrugada.
 * Simulação adversarial determinística
 * sobre decideMentorNative (espelho do Java) com o ledger gravando só
 * quando a notificação é postada de fato, como nos receivers Android.
 */
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import {
  buildMentorNativeSignals,
  buildMentorNativeSnapshotBase,
  decideMentorNative,
  finalizeMentorNativeSnapshot,
  mentorNativeLedgerDeliveredOn,
  mentorNativeLedgerFeedbackEvents,
  mentorNativeLedgerHistory,
  mergeMentorNativeLedger,
  recordMentorNativeDelivery,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";
import {
  buildMentorSignalsV2,
  isMentorMaterialWorsening,
  learnMentorPreferences,
  mentorSignalCooldown,
} from "@shared/mentorProactiveV2";
import {
  buildPersistentMentorPlan,
  mentorIntentCooldowns,
} from "@shared/mentorBeatV21";
import type { MentorPolicyData } from "@shared/mentorPolicy";
import {
  applyMentorDesktopLedger,
  recordMentorDesktopDecision,
} from "@/lib/mentorBeat";
import {
  buildFollowUpNativeQueue,
  composeNativeQueues,
} from "@/lib/mentorNativeQueue";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();

function policyData(): MentorPolicyData {
  return {
    pendingRevisions: 3,
    todayRevisions: [{ topic: "Crase", discipline: "Português" }],
    revisionQueue: [
      { topic: "Crase", discipline: "Português", topicId: 7, overdueDays: 3, dueInDays: -3 },
      { topic: "Funções", discipline: "Matemática", topicId: 8, overdueDays: 0, dueInDays: 1 },
    ],
    weakDisciplines: [{ name: "Matemática", accuracy: 42 }],
    errorPattern: [{ topic: "Crase", topicId: 7, count: 4, total: 9 }],
    recentErrors: [{ topic: "Crase", count: 4 }],
    streak: { current: 5, studiedToday: false },
    lastStudyDay: "2026-12-15",
    daysWithoutStudy: 3,
    daysToExam: 1,
    minutesByDiscipline: [{ name: "Matemática", minutes: 180 }],
    essays: 3,
    errorRetests: { due: 3, topic: "Crase", topicId: 7, errorId: 9 },
    mockExam: {
      date: "2026-12-14",
      scorePct: 55,
      cutoffPct: 70,
      weakestDiscipline: "Matemática",
      weakestAccuracy: 38,
    },
    essayTraining: {
      count: 2,
      daysSinceLast: 20,
      trendDelta: -1.2,
      weakestCriterion: "Coesão",
      editalHasDiscursiva: true,
    },
    editalCoverage: {
      coveragePercent: 35,
      rows: 100,
      rowsLinked: 35,
      emptyBlock: "Direito Administrativo",
    },
  };
}

function snapshot(
  now: number,
  patch: Partial<MentorNativeSnapshot> = {},
  finalizePatch: Partial<
    Parameters<typeof finalizeMentorNativeSnapshot>[1]
  > = {},
): MentorNativeSnapshot {
  const base = buildMentorNativeSnapshotBase({
    data: policyData(),
    revisions: [
      { topicId: 7, scheduledDate: "2026-12-15" },
      { topicId: 7, scheduledDate: "2026-12-16" },
      { topicId: 7, scheduledDate: "2026-12-17" },
      { topicId: 8, scheduledDate: "2026-12-19" },
    ],
    errors: [
      { id: 9, topicId: 7, retestDueAt: "2026-12-16" },
      { id: 10, topicId: 7, retestDueAt: "2026-12-16" },
      { id: 11, topicId: 7, retestDueAt: "2026-12-16" },
    ],
    topics: [
      { id: 7, name: "Crase", disciplineId: 1 },
      { id: 8, name: "Funções", disciplineId: 2 },
    ],
    disciplines: [
      { id: 1, name: "Português" },
      { id: 2, name: "Matemática" },
    ],
    now,
  });
  return {
    ...finalizeMentorNativeSnapshot(base, {
      pausedUntil: null,
      dailyCap: 3,
      deliveredToday: 0,
      now,
      scheduled: [
        { intent: "prova_proxima", fingerprint: "prova_proxima|matematica|critica", at: at(18, 10) },
        { intent: "vespera_prova", fingerprint: "vespera_prova|prova|alta", at: at(18, 20) },
      ],
      ...finalizePatch,
    }),
    ...patch,
  };
}

interface Posted {
  at: number;
  source: string;
  intent: string | null;
  fingerprint: string | null;
}

/** Espelho dos receivers: só grava no ledger se postou de fato. */
function post(
  snap: MentorNativeSnapshot,
  decision: ReturnType<typeof decideMentorNative>,
  source: "worker" | "scheduled",
  permission: boolean,
  posted: Posted[],
): MentorNativeSnapshot {
  if (decision.action === "skip" || !permission) return snap;
  posted.push({
    at: decision.at,
    source,
    intent: decision.intent,
    fingerprint: decision.fingerprint,
  });
  return {
    ...snap,
    ledger: recordMentorNativeDelivery(snap.ledger, {
      fingerprint: decision.fingerprint,
      intent: decision.intent,
      at: decision.at,
      source,
      subject: decision.subject ?? null,
      severityBand: decision.severityBand ?? null,
      value: decision.value ?? null,
    }),
    deliveredToday: snap.deliveredToday + 1,
    deliveredDay: "2026-12-18",
    lastNotifyAt: decision.at,
  };
}

describe("fingerprint único JS=nativo", () => {
  it("mesma fotografia, mesmo fingerprint por intent", () => {
    const now = at(18, 10);
    const js = new Map(
      buildMentorSignalsV2(policyData()).map((row) => [
        row.intent,
        row.fingerprint,
      ]),
    );
    const native = buildMentorNativeSignals(snapshot(now), now);
    expect(native.length).toBeGreaterThan(6);
    for (const signal of native) {
      expect(js.get(signal.intent), signal.intent).toBe(signal.fingerprint);
      expect(signal.fingerprint).toMatch(
        /^[a-z_]+\|[a-z0-9-]+\|(baixa|media|alta|critica)$/,
      );
    }
  });

  it("sem cooldown: dias_parado volta pelo relógio; piora material é medição", () => {
    const delivered = {
      fingerprint: "dias_parado|crase|baixa",
      at: at(18, 10),
      intent: "dias_parado",
      subject: "crase",
      severityBand: "baixa" as const,
      value: 2,
    };
    expect(
      isMentorMaterialWorsening(delivered, {
        intent: "dias_parado",
        subject: "crase",
        severityBand: "media",
        value: 4,
      }),
    ).toBe(false);
    expect(
      mentorSignalCooldown({
        signal: {
          intent: "dias_parado",
          subject: "crase",
          severityBand: "media",
          value: 4,
        },
        history: [delivered],
        now: at(20, 10),
      }).novel,
    ).toBe(true); // sem cooldown de 72h: o mesmo fato pode voltar
    expect(
      isMentorMaterialWorsening(
        {
          intent: "prova_proxima",
          subject: "matematica",
          severityBand: "alta",
          value: 8,
        },
        {
          intent: "prova_proxima",
          subject: "matematica",
          severityBand: "critica",
          value: 7,
        },
      ),
    ).toBe(true);
  });
});

describe("simulação adversarial: worker + fila, prova amanhã, sem teto", () => {
  it("vários no dia, slot planejado vivo, fato repete, madrugada entrega", () => {
    // Sem teto padrão (dailyCap 0): worker + fila falam quanto quiserem.
    let snap = snapshot(at(18, 7), {}, { dailyCap: 0 });
    const posted: Posted[] = [];
    const queue = [
      { intent: "prova_proxima", fingerprint: "prova_proxima|matematica|critica", at: at(18, 10) },
      { intent: "vespera_prova", fingerprint: "vespera_prova|prova|alta", at: at(18, 20) },
    ];
    // Worker a cada 30 min das 7h às 6h do dia seguinte; fila nos horários.
    for (let t = at(18, 7); t <= at(19, 6, 30); t += 30 * 60_000) {
      for (const item of queue) {
        if (t !== item.at) continue;
        const decision = decideMentorNative({
          snapshot: snap,
          now: t,
          mode: "scheduled",
          scheduledIntent: item.intent,
          scheduledFingerprint: item.fingerprint,
        });
        snap = post(snap, decision, "scheduled", true, posted);
      }
      const decision = decideMentorNative({
        snapshot: snap,
        now: t,
        mode: "periodic",
      });
      snap = post(snap, decision, "worker", true, posted);
    }
    const on18 = posted.filter((row) => row.at < at(19, 0));
    expect(on18.length).toBeGreaterThan(3);
    // Slot das 10h não morreu gasto pelo worker; extra das 20h entregou.
    expect(posted.some((row) => row.source === "scheduled" && row.at === at(18, 10))).toBe(true);
    expect(posted.some((row) => row.intent === "vespera_prova")).toBe(true);
    // O mesmo fato volta sem esperar 72h (repetição é permitida).
    const facts = posted.map((row) => row.fingerprint);
    expect(new Set(facts).size).toBeLessThan(facts.length);
    // Madrugada entrega, inclusive às 3h (sem silêncio noturno).
    const madrugada = posted.filter((row) => {
      const hour = new Date(row.at).getHours();
      return hour >= 22 || hour < 7;
    });
    expect(madrugada.length).toBeGreaterThan(0);
    expect(posted.some((row) => row.at === at(19, 3))).toBe(true);
  });

  it("pausa explícita cala worker e fila, mesmo às 3h", () => {
    const snap = snapshot(
      at(18, 7),
      {},
      { dailyCap: 0, pausedUntil: at(19, 23) },
    );
    for (const mode of ["periodic", "scheduled"] as const) {
      const decision = decideMentorNative({
        snapshot: snap,
        now: at(19, 3),
        mode,
        scheduledIntent: "prova_proxima",
        scheduledFingerprint: "prova_proxima|matematica|critica",
      });
      expect(decision.action, mode).toBe("skip");
      expect(decision.reason, mode).toBe("pausado");
    }
  });

  it("sem permissão: não registra entregue nem consome o fato", () => {
    const snap = snapshot(at(18, 7), { scheduled: [] });
    const first = decideMentorNative({
      snapshot: snap,
      now: at(18, 7),
      mode: "periodic",
    });
    expect(first.action).toBe("notify");
    const posted: Posted[] = [];
    const after = post(snap, first, "worker", false, posted);
    expect(posted).toEqual([]);
    expect(after.ledger.deliveries).toEqual([]);
    // Permissão concedida depois: o mesmo fato ainda pode sair.
    const second = decideMentorNative({
      snapshot: after,
      now: at(18, 7, 30),
      mode: "periodic",
    });
    expect(second.action).toBe("notify");
    expect(second.fingerprint).toBe(first.fingerprint);
  });

  it("desktop grava entrega e o fato volta 5 min depois (sem cooldown)", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const snap = snapshot(at(18, 7), { scheduled: [] });
    let notifications = 0;
    for (let i = 0; i < 12; i += 1) {
      const decision = decideMentorNative({
        snapshot: applyMentorDesktopLedger(snap, storage),
        now: at(18, 7) + i * 5 * 60_000,
        mode: "periodic",
      });
      const recorded = recordMentorDesktopDecision(
        { ...decision, fact: decision.fact },
        storage,
      );
      // Sem Notification no ambiente de teste, delivered=false e nada grava;
      // o caminho com permissão é o ledger abaixo.
      expect(recorded.delivered).toBe(false);
      if (decision.action === "notify") notifications += 1;
    }
    expect(notifications).toBe(12);
    // Com a entrega gravada no ledger desktop, o tick seguinte fala de
    // novo: ledger é registro, não cooldown. 6.10.25: rodízio por
    // recência — o próximo tick é outro assunto vivo, não o mesmo.
    const decision = decideMentorNative({
      snapshot: snap,
      now: at(18, 7),
      mode: "periodic",
    });
    const ledger = recordMentorNativeDelivery(null, {
      fingerprint: decision.fingerprint,
      intent: decision.intent,
      at: at(18, 7),
      source: "js",
      subject: decision.subject ?? null,
      severityBand: decision.severityBand ?? null,
      value: decision.value ?? null,
    });
    store.set("soe_mentor_desktop_ledger", JSON.stringify(ledger));
    const next = decideMentorNative({
      snapshot: applyMentorDesktopLedger(snap, storage),
      now: at(18, 7, 5),
      mode: "periodic",
    });
    expect(next.action).toBe("notify");
    expect(next.intent).not.toBe(decision.intent);
  });
});

describe("ignore total não cala o worker", () => {
  it("entrega sem reação vira ignored (registro) e não cala a decisão nativa", () => {
    let ledger = recordMentorNativeDelivery(null, {
      fingerprint: "simulado|matematica|alta",
      intent: "simulado",
      at: at(15, 10),
      source: "worker",
    });
    ledger = recordMentorNativeDelivery(ledger, {
      fingerprint: "simulado|matematica|alta",
      intent: "simulado",
      at: at(16, 10),
      source: "worker",
    });
    const events = mentorNativeLedgerFeedbackEvents(ledger, at(18, 10));
    expect(events.map((row) => row.type)).toEqual(["ignored", "ignored"]);
    const learned = learnMentorPreferences(
      events.map((row) => ({ ...row, messageId: null })),
      at(18, 10),
    );
    // Ignore é medição, não cooldown (ordem do dono).
    expect(learned.intentCooldownMs).toEqual({});
    expect(learned.capDelta).toBe(0);
    const cooldowns = mentorIntentCooldowns(
      events.map((row) => ({ ...row, messageId: null })),
      at(18, 10),
    );
    const snap = snapshot(
      at(18, 10),
      { scheduled: [] },
      {
        intentCooldownUntil: Object.fromEntries(
          [...cooldowns.values()].map((row) => [row.intent, row.until]),
        ),
        intentCooldownMs: learned.intentCooldownMs,
        ledger,
      },
    );
    const decision = decideMentorNative({
      snapshot: snap,
      now: at(18, 10),
      mode: "scheduled",
      scheduledIntent: "simulado",
      scheduledFingerprint: "simulado|matematica|alta",
    });
    expect(["deliver", "swap"]).toContain(decision.action);
    expect(decision.reason).not.toBe("cooldown_intent");
  });

  it("hora preferida não segura o worker; fato crítico também passa", () => {
    const waiting = decideMentorNative({
      snapshot: snapshot(at(18, 8), { scheduled: [], preferredHour: 20, examDay: "2027-01-20" }),
      now: at(18, 8),
      mode: "periodic",
    });
    // Hora preferida é preferência registrada, não portão (ordem do dono).
    expect(waiting.action).toBe("notify");
    expect(waiting.reason).toBe("fato_novo");
    const critical = decideMentorNative({
      snapshot: snapshot(at(18, 8), { scheduled: [], preferredHour: 20 }),
      now: at(18, 8),
      mode: "periodic",
    });
    expect(critical.action).toBe("notify");
    expect(critical.severityBand).toBe("critica");
  });
});

describe("snapshot velho, v1 e reativação", () => {
  it("v1 faz passthrough no agendado e cala no periódico", () => {
    const v1 = snapshot(at(18, 10), { version: 1 });
    const scheduledDecision = decideMentorNative({
      snapshot: v1,
      now: at(18, 10),
      mode: "scheduled",
      scheduledIntent: "simulado",
      scheduledFingerprint: "simulado|matematica|alta",
    });
    expect(scheduledDecision.action).toBe("deliver");
    expect(scheduledDecision.reason).toBe("snapshot_v1_passthrough");
    expect(
      decideMentorNative({ snapshot: v1, now: at(18, 10), mode: "periodic" })
        .reason,
    ).toBe("snapshot_v1");
  });

  it("mais de 7 dias: periódico cala, agendado passa sob teto explícito", () => {
    const old = snapshot(at(10, 10));
    expect(
      decideMentorNative({ snapshot: old, now: at(18, 10), mode: "periodic" })
        .reason,
    ).toBe("snapshot_velho");
    // Passthrough sem gap: encostados entregam; só o teto explícito do
    // snapshot (3) segura o resto.
    let snap = { ...old, deliveredToday: 0, deliveredDay: "2026-12-18" };
    const posted: Posted[] = [];
    for (const minute of [0, 10, 40, 80, 120, 160]) {
      const decision = decideMentorNative({
        snapshot: snap,
        now: at(18, 10) + minute * 60_000,
        mode: "scheduled",
        scheduledIntent: `extra_${minute}`,
        scheduledFingerprint: `extra_${minute}|prova|alta`,
      });
      snap = post(snap, decision, "scheduled", true, posted);
    }
    expect(posted).toHaveLength(3);
    expect(posted.map((row) => new Date(row.at).getMinutes())).toEqual([
      0, 10, 40,
    ]);
  });

  it("importar entregas do worker faz merge com dedupe, nunca sobrescrita", () => {
    const worker = recordMentorNativeDelivery(null, {
      fingerprint: "prova_proxima|matematica|critica",
      intent: "prova_proxima",
      at: at(18, 9),
      source: "worker",
      subject: "matematica",
      severityBand: "critica",
      value: 1,
    });
    const js = recordMentorNativeDelivery(null, {
      fingerprint: "simulado|matematica|alta",
      intent: "simulado",
      at: at(18, 8),
      source: "js",
    });
    const merged = mergeMentorNativeLedger(js, worker);
    const again = mergeMentorNativeLedger(merged, worker);
    expect(again.deliveries).toHaveLength(2);
    expect(mentorNativeLedgerDeliveredOn(again, "2026-12-18")).toBe(2);
    expect(mentorNativeLedgerHistory(again)).toHaveLength(2);
  });
});

describe("extras sobrevivem e nunca cancelam follow-up", () => {
  it("slot extra persistido continua no plano ao reabrir", () => {
    const now = at(18, 8);
    const built = buildPersistentMentorPlan({
      now,
      today: "2026-12-18",
      days: 7,
      cap: 3,
      intents: ["revisao_vencida"],
      candidates: [
        {
          day: "2026-12-18",
          dayOffset: 0,
          at: at(18, 10),
          intent: "revisao_vencida",
          formato: "relatorio",
        },
      ],
      persisted: {
        anchorDay: "2026-12-18",
        slots: [
          { day: "2026-12-18", at: at(18, 20), intent: "vespera_prova", formato: "relatorio" },
        ],
        lastPlanned: {},
        updatedAt: now,
      },
      liveIntents: new Set(["revisao_vencida", "vespera_prova"]),
      extras: [{ intent: "vespera_prova", targetDayOffset: 0 }],
    });
    expect(built.slots.some((slot) => slot.intent === "vespera_prova")).toBe(
      true,
    );
  });

  it("follow-up pedido fica na fila ao lado do extra", () => {
    const followUps = buildFollowUpNativeQueue(
      [
        {
          id: 1,
          notificationId: 42,
          messageId: 7,
          at: new Date(at(18, 20)).toISOString(),
          kind: "follow_up",
          state: "pending",
          literalText: "me chama",
        },
      ],
      { now: at(18, 8) },
    );
    const composed = composeNativeQueues(
      [
        {
          id: 43,
          messageId: 8,
          at: at(18, 20),
          title: "Mentor SOE",
          body: "A prova é amanhã.",
          kind: "recado",
          intent: "vespera_prova",
          fingerprint: "vespera_prova|prova|alta",
        },
      ],
      followUps,
    );
    expect(composed.map((row) => row.kind).sort()).toEqual([
      "follow_up",
      "recado",
    ]);
  });
});

describe("paridade Java (revisado à mão, sem JDK local)", () => {
  const decision = readFileSync(
    "android/app/src/main/java/com/soe/estudos/MentorDecision.java",
    "utf8",
  );
  const scheduler = readFileSync(
    "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
    "utf8",
  );
  const alarm = readFileSync(
    "android/app/src/main/java/com/soe/estudos/MentorAlarmReceiver.java",
    "utf8",
  );
  const worker = readFileSync(
    "android/app/src/main/java/com/soe/estudos/MentorDecisionReceiver.java",
    "utf8",
  );

  it("sem constantes de cooldown/gap; pausa continua no Java", () => {
    // Sem cooldown/silêncio/gap (ordem do dono): as constantes e os
    // motivos de portão sumiram do Java igual ao núcleo.
    expect(decision).not.toContain("FACT_COOLDOWN_MS");
    expect(decision).not.toContain("MIN_GAP_MS");
    expect(decision).not.toContain("SCHEDULED_MIN_GAP_MS");
    expect(decision).not.toContain("48L");
    for (const reason of [
      "reserva_agendado",
      "aguardando_hora_preferida",
      "cooldown_intent",
      "silencio_noturno",
      "sem_novidade_fato",
    ]) {
      expect(decision + alarm + worker, reason).not.toContain(
        `"${reason}"`,
      );
    }
    for (const reason of [
      "pausado",
      "intencao_pausada",
      "snapshot_v1_passthrough",
      "sem_permissao_notificacao",
    ]) {
      expect(decision + alarm + worker, reason).toContain(reason);
    }
  });

  it("sem permissão não registra entregue; fingerprint mora na fila", () => {
    expect(scheduler).toContain("static boolean notifyNow(");
    expect(alarm).toContain("if (proactive && posted)");
    expect(worker).toContain("if (posted)");
    expect(scheduler).toContain('optCleanString(item, "fingerprint")');
    expect(scheduler).toContain("EXTRA_FINGERPRINT");
  });
});
