/** @vitest-environment node */
/**
 * 6.10.25 — sinal de revisões dominando.
 *
 * Backlog sintético no formato do real (9376 vencidas, 137 tópicos,
 * mediana ~144d) + outros fatos vivos ao longo de dias/ciclos do worker
 * fechado. Antes: força saturada 1,0 + argmax puro = 100% revisao_vencida.
 * Depois: força dessaturada + rodízio por recência = distribuição variada,
 * nenhum ciclo calado por freio, slot fraco não roubado, extra vivo no
 * despacho, worker vira chat, coalescência reversível. Fixtures sintéticas.
 */
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import {
  buildMentorNativeSnapshotBase,
  decideMentorNative,
  finalizeMentorNativeSnapshot,
  recordMentorNativeDelivery,
  type MentorNativeLedger,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";
import {
  buildMentorRevisionBatch,
  buildMentorSignalsV2,
  mentorDiasParadoStrength,
  mentorErroRetesteStrength,
  mentorRevisaoVencidaStrength,
  mentorSwapAllowed,
  pickMentorSignalByRecency,
  revalidateMentorRecado,
} from "@shared/mentorProactiveV2";
import {
  buildMentorExtraSignals,
  revalidateMentorExtraRecado,
} from "@shared/mentorBeatV21";
import { assertRecado, decideMentorDelivery } from "@shared/mentorPolicy";
import type { MentorPolicyData } from "@shared/mentorPolicy";
import {
  applyReviewCoalesce,
  planReviewCoalesce,
  undoReviewCoalesce,
} from "@shared/reviewCoalesce";
import { materializeMentorWorkerDeliveries } from "@/lib/mentorBeat";

const DAY = 24 * 3600_000;
const TODAY = "2026-12-20";
const dayMinus = (days: number) =>
  new Date(Date.parse(`${TODAY}T12:00:00Z`) - days * DAY)
    .toISOString()
    .slice(0, 10);

// 9376 vencidas em 137 tópicos, mediana de atraso ~144d (sintético).
function syntheticBacklog() {
  const revisions: Array<{
    id: number;
    topicId: number;
    scheduledDate: string;
    completed: boolean;
    ignored: boolean;
    type: "test" | "revision";
  }> = [];
  let id = 1;
  for (let topic = 1; topic <= 137; topic += 1) {
    const count = topic <= 62 ? 69 : 68; // 62*69 + 75*68 = 9378 ≈ 9376
    for (let i = 0; i < count && revisions.length < 9376; i += 1) {
      const overdue = 20 + ((topic * 37 + i * 53) % 260); // mediana ~144
      revisions.push({
        id: id++,
        topicId: topic,
        scheduledDate: dayMinus(overdue),
        completed: false,
        ignored: false,
        type: i % 9 === 0 ? "revision" : "test",
      });
    }
  }
  return revisions;
}

const topics = Array.from({ length: 137 }, (_, i) => ({
  id: i + 1,
  name: `Tópico ${i + 1}`,
  disciplineId: (i % 8) + 1,
  performance: 35 + ((i * 7) % 55),
}));
const disciplines = Array.from({ length: 8 }, (_, i) => ({
  id: i + 1,
  name: `Matéria ${i + 1}`,
  weight: 1 + (i % 3),
}));

function policyData(): MentorPolicyData {
  return {
    pendingRevisions: 9376,
    revisionBatch: buildMentorRevisionBatch({
      revisions: syntheticBacklog(),
      topics,
      disciplines,
      today: TODAY,
    }),
    weakDisciplines: [{ name: "Matéria 1", accuracy: 38 }],
    errorPattern: [{ topic: "Tópico 3", topicId: 3, count: 6, total: 11 }],
    recentErrors: [{ topic: "Tópico 3", count: 6 }],
    streak: { current: 12, studiedToday: false },
    lastStudyDay: dayMinus(4),
    daysWithoutStudy: 4,
    essays: 2,
    redacaoTraining: { count: 2, daysSinceLast: 45 },
    essayTraining: {
      count: 3,
      daysSinceLast: 70,
      weakestCriterion: "Coesão",
    },
    mockAbandoned: {
      name: "Simulado de dezembro",
      date: dayMinus(9),
      blank: false,
      totalQuestions: 60,
      daysSince: 9,
      abandoned: true,
    },
    examRegistered: false,
    editalRegistered: false,
    questionsResolved: 4200,
    minutesByDiscipline: [{ name: "Matéria 1", minutes: 900, accuracy: 38 } as any],
    errorRetests: { due: 5, topic: "Tópico 3", topicId: 3, errorId: 9 },
  } as unknown as MentorPolicyData;
}

function snapshotAt(
  now: number,
  ledger: MentorNativeLedger | null,
): MentorNativeSnapshot {
  const base = buildMentorNativeSnapshotBase({
    data: policyData(),
    revisions: syntheticBacklog().map((r) => ({
      topicId: r.topicId,
      scheduledDate: r.scheduledDate,
      completed: false,
      ignored: false,
    })),
    errors: Array.from({ length: 5 }, (_, i) => ({
      id: 9 + i,
      topicId: 3,
      retestDueAt: dayMinus(2),
    })),
    topics,
    disciplines,
    now,
  });
  return finalizeMentorNativeSnapshot(base, {
    pausedUntil: null,
    dailyCap: 0,
    deliveredToday: 0,
    ledger: ledger ?? undefined,
  } as any);
}

describe("6.10.25 força dessaturada", () => {
  it("100 vs 9376 vencidas são quase o mesmo sinal, teto abaixo de urgência", () => {
    const at100 = mentorRevisaoVencidaStrength(100, 144);
    const at9376 = mentorRevisaoVencidaStrength(9376, 144);
    expect(at9376).toBeLessThanOrEqual(0.8);
    expect(at9376 - at100).toBeLessThan(0.05);
    // Fórmula antiga saturava em 1,0:
    expect(Math.min(1, 0.55 + 9376 / 40 + 144 / 30)).toBe(1);
  });

  it("erro_reteste e dias_parado também não saturam em 1", () => {
    expect(mentorErroRetesteStrength(500, 200)).toBeLessThanOrEqual(0.76);
    expect(mentorDiasParadoStrength(365)).toBeLessThanOrEqual(0.7);
  });

  it("paridade JS×Java: mesmos coeficientes no fonte Java", () => {
    const java = readFileSync(
      "android/app/src/main/java/com/soe/estudos/MentorDecision.java",
      "utf8",
    );
    expect(java).toContain("saturating(0.52, 0.18, pending, 25)");
    expect(java).toContain("saturating(0.52, 0.16, due, 6)");
    expect(java).toContain("saturating(0.42, 0.28, days, 10)");
    expect(java).not.toContain("0.55 + pending / 40");
    expect(java).toContain("pickByRecency");
    expect(java).toContain("materialWorseningFor");
    expect(java).toContain('"sem_prova_edital"');
  });
});

describe("6.10.25 caminho fechado: distribuição antes/depois", () => {
  it("worker periódico roda dias sem calar e sem dominar", () => {
    let ledger: MentorNativeLedger | null = null;
    const counts = new Map<string, number>();
    const facts: string[] = [];
    let skips = 0;
    const start = Date.parse(`${TODAY}T00:00:00`);
    // 3 dias, ciclo de 30min = 144 ciclos, inclusive madrugada.
    for (let cycle = 0; cycle < 144; cycle += 1) {
      const now = start + cycle * 30 * 60_000;
      const decision = decideMentorNative({
        snapshot: snapshotAt(now, ledger),
        now,
        mode: "periodic",
      });
      if (decision.action !== "notify" || !decision.intent) {
        skips += 1;
        continue;
      }
      counts.set(decision.intent, (counts.get(decision.intent) ?? 0) + 1);
      if (decision.fact) facts.push(decision.fact);
      ledger = recordMentorNativeDelivery(ledger, {
        fingerprint: decision.fingerprint ?? null,
        intent: decision.intent,
        at: now,
        source: "worker",
        subject: decision.subject ?? null,
        severityBand: decision.severityBand ?? null,
        value: decision.value ?? null,
        text: decision.fact ?? null,
        route: decision.route ?? null,
        label: decision.label ?? null,
      });
    }
    // Nenhum ciclo calado por freio.
    expect(skips).toBe(0);
    // Antes: 144/144 revisao_vencida (argmax força 1,0).
    // Depois: vários assuntos, revisão é minoria qualificada.
    expect(counts.size).toBeGreaterThanOrEqual(6);
    const revisao = counts.get("revisao_vencida") ?? 0;
    expect(revisao).toBeGreaterThan(0);
    expect(revisao / 144).toBeLessThan(0.35);
    // Fato de revisão é lote viável, sem total bruto na manchete.
    const revisaoFact = facts.find((f) => f.startsWith("Lote de hoje"));
    expect(revisaoFact).toBeTruthy();
    expect(revisaoFact).not.toContain("9376");
    expect(revisaoFact).toContain("Comece por");
    // Gates honestos falam: simulado abandonado, discursiva parada,
    // ausência de prova/edital.
    expect(counts.get("simulado") ?? 0).toBeGreaterThan(0);
    expect(counts.get("discursiva") ?? 0).toBeGreaterThan(0);
    expect(counts.get("sem_prova_edital") ?? 0).toBeGreaterThan(0);
    console.log(
      "distribuição depois:",
      Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1])),
    );
  });

  it("com 1 sinal vivo, repete todo ciclo (sem freio)", () => {
    const signals = buildMentorSignalsV2({
      pendingRevisions: 9376,
      revisionBatch: policyData().revisionBatch,
    } as MentorPolicyData);
    expect(signals).toHaveLength(1);
    let history: Array<{ intent: string; at: number }> = [];
    for (let i = 0; i < 5; i += 1) {
      const picked = pickMentorSignalByRecency(signals, history);
      expect(picked?.intent).toBe("revisao_vencida");
      history = [...history, { intent: "revisao_vencida", at: i }];
    }
  });

  it("slot fraco planejado não é roubado pela dívida crônica", () => {
    const data = policyData();
    const signals = buildMentorSignalsV2(data);
    const revisao = signals.find((s) => s.intent === "revisao_vencida")!;
    const weak = signals.find((s) => s.intent === "discursiva")!;
    expect(mentorSwapAllowed(weak, revisao, {})).toBe(false);
    const verdict = revalidateMentorRecado({
      intent: "discursiva",
      now: Date.now(),
      data,
      history: [
        {
          intent: "revisao_vencida",
          fingerprint: revisao.fingerprint,
          severityBand: revisao.severityBand,
          value: 9376,
          at: Date.now() - DAY,
        } as any,
      ],
    });
    expect(verdict.action).toBe("deliver");
    expect((verdict as any).signal?.intent).toBe("discursiva");
  });
});

describe("6.10.25 extras sobrevivem ao despacho e ao guard", () => {
  it("check-in revalida vivo e passa no guard como conversa", () => {
    const data = {
      ...policyData(),
      questionsResolved: 120,
      streak: { current: 6, studiedToday: true },
    } as MentorPolicyData;
    const progress = {
      today: TODAY,
      weeklyMinutes: 340,
      previousWeeklyMinutes: 210,
      studyDaysLast7: 5,
    } as any;
    const extras = buildMentorExtraSignals(data, progress);
    const checkin = extras.find((s) => s.intent === "checkin_semanal");
    expect(checkin).toBeTruthy();
    const verdict = revalidateMentorExtraRecado({
      intent: "checkin_semanal",
      data,
      progress,
    });
    expect(verdict.action).toBe("deliver");
    const guard = assertRecado(
      checkin!.fact,
      {
        data,
        intent: "checkin_semanal",
        factNumbers: checkin!.numbers,
      } as any,
      "conversa",
    );
    expect(guard.ok).toBe(true);
  });

  it("intent nomeado nunca vira template genérico de calendário", () => {
    const verdict = decideMentorDelivery(
      { text: "texto inventado sem dado nenhum" },
      {
        data: policyData(),
        intent: "discursiva",
        factNumbers: [70],
        formato: "relatorio",
        fallbacks: [
          { text: "Faz 70 dias sem treino de discursiva.", formato: "relatorio" },
        ],
      } as any,
    );
    expect(verdict.text).not.toContain("revisões");
    expect(verdict.text).toContain("discursiva");
  });
});

describe("6.10.25 worker vira chat com dedupe", () => {
  it("materializa uma vez só por entrega", async () => {
    let ledger: MentorNativeLedger | null = null;
    ledger = recordMentorNativeDelivery(ledger, {
      fingerprint: "revisao_vencida|topico-1|alta",
      intent: "revisao_vencida",
      at: Date.parse(`${TODAY}T03:00:00`),
      source: "worker",
      text: "Lote de hoje: 25 revisões de 137 tópicos vencidos. Comece por Tópico 1.",
      route: "/revisions",
      label: "Abrir revisões",
      notificationId: 1900000001,
    });
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const appended: any[] = [];
    const append = async (input: any) => void appended.push(input);
    expect(
      await materializeMentorWorkerDeliveries(append, ledger, storage),
    ).toBe(1);
    expect(
      await materializeMentorWorkerDeliveries(append, ledger, storage),
    ).toBe(0);
    expect(appended).toHaveLength(1);
    expect(appended[0].content).toContain("Lote de hoje");
  });

  it("IDs de notificação distintos por intent no Java", () => {
    const scheduler = readFileSync(
      "android/app/src/main/java/com/soe/estudos/MentorScheduler.java",
      "utf8",
    );
    expect(scheduler).toContain("decisionNotificationIdFor");
    expect(scheduler).toContain('delivery.put("text"');
  });
});

describe("6.10.25 coalescer dívida antiga", () => {
  it("prévia mantém representante por tópico; aplicar e desfazer revertem", () => {
    const revisions = syntheticBacklog();
    const plan = planReviewCoalesce(revisions, TODAY);
    expect(plan.topicIds.length).toBeGreaterThan(100);
    expect(plan.representativeIds).toHaveLength(plan.topicIds.length);
    expect(plan.duePendingAfter).toBe(
      plan.duePendingBefore - plan.coalesceIds.length,
    );
    // Representante nunca entra no lote arquivado.
    for (const id of plan.representativeIds) {
      expect(plan.coalesceIds).not.toContain(id);
    }
    const applied = applyReviewCoalesce(
      revisions,
      plan,
      "coalesce-teste",
      `${TODAY}T12:00:00.000Z`,
    );
    expect(applied.changed).toBe(plan.coalesceIds.length);
    const undone = undoReviewCoalesce(
      applied.revisions,
      "coalesce-teste",
      `${TODAY}T13:00:00.000Z`,
    );
    expect(undone.restored).toBe(plan.coalesceIds.length);
    expect(
      undone.revisions.every((r: any) => !r.ignored && !r.coalescedBatchId),
    ).toBe(true);
    console.log(
      `coalescência: ${plan.coalesceIds.length} arquiváveis de ${plan.topicIds.length} tópicos; fila ${plan.duePendingBefore} -> ${plan.duePendingAfter}`,
    );
  });

  it("dívida recente não entra; nada automático sem plano aplicado", () => {
    const recent = [
      { id: 1, topicId: 1, scheduledDate: dayMinus(10), completed: false, ignored: false },
      { id: 2, topicId: 1, scheduledDate: dayMinus(5), completed: false, ignored: false },
    ];
    expect(planReviewCoalesce(recent, TODAY).coalesceIds).toHaveLength(0);
  });
});
