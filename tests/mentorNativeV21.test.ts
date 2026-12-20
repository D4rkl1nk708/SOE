/** @vitest-environment node */
/**
 * Snapshot nativo v2.1: 12 intents, ledger único com merge, sem
 * silêncio noturno nem cooldown, passthrough de intent desconhecido,
 * motivos traduzíveis e
 * tom/tratamento no caminho nativo.
 *
 * Este arquivo é também a especificação de paridade do Java
 * (MentorDecision.java / MentorScheduler.java espelham estas regras;
 * Java revisado à mão, sem JDK local).
 */
import { describe, expect, it } from "vitest";
import {
  MENTOR_NATIVE_INTENTS,
  MENTOR_NATIVE_REASON_LABELS,
  applyMentorNativeTone,
  buildMentorNativeSignals,
  buildMentorNativeSnapshotBase,
  decideMentorNative,
  finalizeMentorNativeSnapshot,
  isMentorNativeIntent,
  mentorNativeHourOutsideQuiet,
  mentorNativeInQuietWindow,
  mentorNativeLedgerDeliveredOn,
  mentorNativeLedgerFeedbackEvents,
  mentorNativeQuietEndsAt,
  mentorNativeReasonLabel,
  mergeMentorNativeLedger,
  recordMentorNativeDelivery,
  recordMentorNativeFeedback,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";
import {
  buildMentorNativeGuard,
  mentorGuardBlockReason,
} from "@shared/mentorNativeGuard";
import { MENTOR_INTENTS } from "@shared/mentorWeek";
import type { MentorPolicyData } from "@shared/mentorPolicy";

const NOW = new Date("2026-12-18T10:00:00").getTime();
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Fotografia com dado real para os 12 intents. */
function fullData(): MentorPolicyData {
  return {
    pendingRevisions: 3,
    revisionQueue: [
      { topic: "Crase", topicId: 7, overdueDays: 2, dueInDays: -2 },
      { topic: "Funções", topicId: 8, overdueDays: 0, dueInDays: 1 },
    ],
    weakDisciplines: [{ name: "Matemática", accuracy: 42 }],
    errorPattern: [{ topic: "Crase", topicId: 7, count: 4, total: 9 }],
    streak: { current: 5, studiedToday: false },
    lastStudyDay: "2026-12-17",
    daysWithoutStudy: 1,
    daysToExam: 20,
    minutesByDiscipline: [
      { name: "Português", minutes: 60 },
      { name: "Matemática", minutes: 180 },
    ],
    essays: 3,
    errorRetests: { due: 2, topic: "Crase", topicId: 7, errorId: 9 },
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

function snapshotFixture(
  patch: Partial<MentorNativeSnapshot> = {},
  finalizePatch: Parameters<typeof finalizeMentorNativeSnapshot>[1] = {
    pausedUntil: null,
    dailyCap: 2,
    deliveredToday: 0,
    now: NOW,
  },
): MentorNativeSnapshot {
  const base = buildMentorNativeSnapshotBase({
    data: fullData(),
    revisions: [
      { topicId: 7, scheduledDate: "2026-12-16", completed: false },
      { topicId: 7, scheduledDate: "2026-12-17", completed: false },
      { topicId: 8, scheduledDate: "2026-12-19", completed: false },
    ],
    errors: [
      {
        id: 9,
        topicId: 7,
        createdAt: "2026-12-15T09:00:00.000Z",
        reviewState: "pendente",
        retestDueAt: "2026-12-16",
      },
    ],
    topics: [
      { id: 7, name: "Crase", disciplineId: 1 },
      { id: 8, name: "Funções", disciplineId: 2 },
    ],
    disciplines: [
      { id: 1, name: "Português" },
      { id: 2, name: "Matemática" },
    ],
    now: NOW,
  });
  return { ...finalizeMentorNativeSnapshot(base, finalizePatch), ...patch };
}

describe("snapshot v2: os 13 intents", () => {
  it("lista nativa é exatamente MENTOR_INTENTS", () => {
    expect([...MENTOR_NATIVE_INTENTS].sort()).toEqual(
      [...MENTOR_INTENTS].sort(),
    );
    // 6.10.25: + sem_prova_edital (ausência de prova/edital vira recado).
    expect(MENTOR_NATIVE_INTENTS).toHaveLength(13);
  });

  it("fotografia completa gera sinal para os 13 intents", () => {
    // Gates unificados com o núcleo v2: dias_parado (>=2 dias) exclui
    // sequencia_risco (estudou ontem). 6.10.25: redacao NÃO exclui mais a
    // discursiva (histórico parado fala sem prova). Os 13 intents aparecem
    // entre duas fotografias, nunca inventados.
    const signals = buildMentorNativeSignals(snapshotFixture(), NOW);
    const intents = new Set(signals.map((signal) => signal.intent));
    expect(intents.has("dias_parado")).toBe(false);
    expect(intents.has("redacao")).toBe(true);
    const other = buildMentorNativeSignals(
      snapshotFixture({
        lastStudyDay: "2026-12-15",
        essayTraining: null,
        examRegistered: false,
        editalRegistered: false,
        hasStudyData: true,
      }),
      NOW,
    );
    for (const signal of other) intents.add(signal.intent);
    for (const intent of MENTOR_NATIVE_INTENTS) {
      expect(intents.has(intent), `faltou ${intent}`).toBe(true);
    }
    for (const signal of signals) {
      expect(signal.fact.length).toBeGreaterThan(10);
      expect(signal.route.startsWith("/")).toBe(true);
      expect(signal.fingerprint.startsWith(`${signal.intent}|`)).toBe(true);
    }
  });

  it("simulado/discursiva/edital/tempo/redação revalidam vivos, não motivo_morto", () => {
    const snapshot = snapshotFixture();
    for (const intent of [
      "simulado",
      "discursiva",
      "edital_cobertura",
      "tempo_materia",
    ]) {
      const decision = decideMentorNative({
        snapshot,
        now: NOW + 60_000,
        mode: "scheduled",
        scheduledIntent: intent,
      });
      expect(decision.reason, intent).not.toBe("motivo_morto");
      expect(["deliver", "swap"]).toContain(decision.action);
    }
    const redacao = decideMentorNative({
      snapshot: snapshotFixture({ essayTraining: null }),
      now: NOW + 60_000,
      mode: "scheduled",
      scheduledIntent: "redacao",
    });
    expect(redacao.reason).not.toBe("motivo_morto");
    expect(["deliver", "swap"]).toContain(redacao.action);
  });

  it("motivo morto de verdade continua calando (simulado acima da meta)", () => {
    const snapshot = snapshotFixture({
      mockExam: { date: "2026-12-14", scorePct: 85, cutoffPct: 70 },
    });
    const decision = decideMentorNative({
      snapshot,
      now: NOW + 60_000,
      mode: "scheduled",
      scheduledIntent: "simulado",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("motivo_morto");
  });

  it("fingerprint estável sem relógio: amanhã é o mesmo fato", () => {
    const snapshot = snapshotFixture();
    const today = buildMentorNativeSignals(snapshot, NOW);
    const tomorrow = buildMentorNativeSignals(snapshot, NOW + DAY);
    const byIntent = (rows: typeof today) =>
      new Map(rows.map((row) => [row.intent, row.fingerprint]));
    const a = byIntent(today);
    const b = byIntent(tomorrow);
    for (const intent of [
      "prova_proxima",
      "discursiva",
      "edital_cobertura",
      "simulado",
      "redacao",
      "tempo_materia",
    ] as const) {
      expect(b.get(intent), intent).toBe(a.get(intent));
    }
    // revisao_vencida: a fila muda (a de amanhã vence), então o valor muda —
    // mas sem o componente de atraso que girava todo dia.
    expect(a.get("revisao_vencida")).toBe("revisao_vencida|crase|media");
    // dias_parado nasce amanhã (2 dias): gate v2, não sinal de 1 dia.
    expect(a.has("dias_parado")).toBe(false);
    expect(b.get("dias_parado")).toBe("dias_parado|ritmo|baixa");
  });

  it("fato só alega dado presente no snapshot", () => {
    const snapshot = snapshotFixture({
      weakDiscipline: { name: "Matemática" }, // sem accuracy
      examDay: "2027-01-07",
      tempoMateria: {
        name: "Matemática",
        minutes: 180,
        totalMinutes: 240,
        accuracy: 42,
      },
    });
    const signals = buildMentorNativeSignals(snapshot, NOW);
    const prova = signals.find((row) => row.intent === "prova_proxima");
    expect(prova?.fact).not.toContain("undefined");
    expect(prova?.fact).not.toContain("%");
    const tempo = signals.find((row) => row.intent === "tempo_materia");
    expect(tempo?.fact).toContain("180 minutos");
    expect(tempo?.fact).toContain("42%");
    // Sem acerto conhecido o gate v2 cala: tempo sozinho não acusa.
    const semAcerto = buildMentorNativeSignals(
      snapshotFixture({
        tempoMateria: { name: "Matemática", minutes: 180, totalMinutes: 240 },
      }),
      NOW,
    );
    expect(semAcerto.some((row) => row.intent === "tempo_materia")).toBe(
      false,
    );
  });
});

describe("passthrough: desconhecimento nunca é motivo morto", () => {
  it("intent desconhecido entrega o original (fact null)", () => {
    const decision = decideMentorNative({
      snapshot: snapshotFixture(),
      now: NOW,
      mode: "scheduled",
      scheduledIntent: "intent_do_futuro",
      scheduledFingerprint: "intent_do_futuro|x|1",
    });
    expect(decision.action).toBe("deliver");
    expect(decision.reason).toBe("intent_desconhecido_passthrough");
    expect(decision.fact).toBeNull();
    expect(decision.fingerprint).toBe("intent_do_futuro|x|1");
    expect(isMentorNativeIntent("intent_do_futuro")).toBe(false);
  });

  it("sem snapshot e snapshot velho também fazem passthrough no agendado", () => {
    expect(
      decideMentorNative({
        snapshot: null,
        now: NOW,
        mode: "scheduled",
        scheduledIntent: "simulado",
      }).reason,
    ).toBe("sem_snapshot_passthrough");
    expect(
      decideMentorNative({
        snapshot: snapshotFixture(),
        now: NOW + 8 * DAY,
        mode: "scheduled",
        scheduledIntent: "simulado",
      }).reason,
    ).toBe("snapshot_velho_passthrough");
    // Periódico com snapshot velho continua calando: fato novo exige dado fresco.
    expect(
      decideMentorNative({
        snapshot: snapshotFixture(),
        now: NOW + 8 * DAY,
        mode: "periodic",
      }).reason,
    ).toBe("snapshot_velho");
  });

  it("pausa vale mesmo no passthrough", () => {
    const decision = decideMentorNative({
      snapshot: snapshotFixture({ pausedUntil: NOW + HOUR }),
      now: NOW,
      mode: "scheduled",
      scheduledIntent: "intent_do_futuro",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("pausado");
  });
});

describe("ledger único com merge", () => {
  it("entrega do worker sobrevive a snapshot novo do JS (teto não reseta)", () => {
    const before = snapshotFixture();
    const workerLedger = recordMentorNativeDelivery(before.ledger, {
      fingerprint: "simulado|2026-12-14|55|70|matematica",
      intent: "simulado",
      at: NOW + HOUR,
      source: "worker",
    });
    const workerLedger2 = recordMentorNativeDelivery(workerLedger, {
      fingerprint: "redacao|3|2027-01-07",
      intent: "redacao",
      at: NOW + 2 * HOUR,
      source: "worker",
    });
    // JS abre o app, não viu as entregas do worker: deliveredToday=0.
    const reopened = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 2,
        deliveredToday: 0,
        now: NOW + 3 * HOUR,
        ledger: workerLedger2,
      },
    );
    expect(reopened.deliveredToday).toBe(2);
    expect(reopened.history).toHaveLength(2);
    expect(reopened.lastNotifyAt).toBe(NOW + 2 * HOUR);
    const decision = decideMentorNative({
      snapshot: reopened,
      now: NOW + 3 * HOUR,
      mode: "periodic",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("teto_atingido");
  });

  it("previousSnapshot inteiro também faz merge (migração v1 inclusive)", () => {
    const v1 = {
      version: 1 as const,
      deliveredDay: "2026-12-18",
      deliveredToday: 1,
      lastNotifyAt: NOW,
      history: [{ fingerprint: "revisao_vencida|crase|2", at: NOW }],
    };
    const next = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 3,
        deliveredToday: 0,
        now: NOW + HOUR,
        previousSnapshot: v1 as Partial<MentorNativeSnapshot>,
      },
    );
    expect(next.deliveredToday).toBe(1);
    expect(next.ledger.deliveries).toHaveLength(1);
  });

  it("merge deduplica a mesma entrega vista dos dois lados", () => {
    const delivery = {
      fingerprint: "simulado|2026-12-14|55|70|matematica",
      intent: "simulado",
      at: NOW,
      source: "worker" as const,
    };
    const merged = mergeMentorNativeLedger(
      recordMentorNativeDelivery(null, delivery),
      recordMentorNativeDelivery(null, { ...delivery, source: "js" }),
    );
    expect(merged.deliveries).toHaveLength(1);
    expect(mentorNativeLedgerDeliveredOn(merged, "2026-12-18")).toBe(1);
  });

  it("ledger registra e o rodízio chama o próximo sem esperar 72h", () => {
    // Sem cooldown (ordem do dono): fingerprint é registro/medição.
    // 6.10.25: seleção periódica roda por recência — quem acabou de falar
    // cede a vez ao próximo vivo, e o ciclo seguinte continua falando.
    const snapshot = snapshotFixture();
    const strongest = buildMentorNativeSignals(snapshot, NOW)[0];
    const withLedger = snapshotFixture({
      ledger: recordMentorNativeDelivery(snapshot.ledger, {
        fingerprint: strongest.fingerprint,
        intent: strongest.intent,
        at: NOW,
        source: "worker",
      }),
      deliveredToday: 0,
      lastNotifyAt: null,
      history: [],
    });
    const decision = decideMentorNative({
      snapshot: withLedger,
      now: NOW + 5 * HOUR,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.intent).not.toBe(strongest.intent);
  });

  it("feedback do worker fica no ledger e exporta para o aprendizado", () => {
    let ledger = recordMentorNativeDelivery(null, {
      fingerprint: "simulado|2026-12-14|55|70|matematica",
      intent: "simulado",
      at: NOW,
      source: "worker",
    });
    ledger = recordMentorNativeFeedback(ledger, {
      type: "opened",
      intent: "simulado",
      fingerprint: "simulado|2026-12-14|55|70|matematica",
      at: NOW + 10 * 60_000,
    });
    ledger = recordMentorNativeFeedback(ledger, {
      type: "dismissed",
      intent: "redacao",
      fingerprint: null,
      at: NOW + 20 * 60_000,
    });
    expect(ledger.feedback.map((row) => row.type)).toEqual([
      "delivered",
      "opened",
      "dismissed",
    ]);
    const events = mentorNativeLedgerFeedbackEvents(ledger, NOW + HOUR);
    expect(events.map((row) => row.type)).toEqual(["opened", "dismissed"]);
    expect(events[0].hour).toBe(10);
    expect(events[0].intent).toBe("simulado");
  });
});

describe("sem silêncio noturno", () => {
  const at = (hour: number, minute = 0) =>
    new Date(2026, 11, 18, hour, minute).getTime();

  it("worker notifica de madrugada igual: 22h, 0h, 3h, 6h", () => {
    // Sem silêncio noturno (ordem do dono): nenhuma hora cala o worker.
    const snapshot = snapshotFixture();
    for (const hour of [22, 23, 0, 3, 4, 6, 7, 10, 21]) {
      const decision = decideMentorNative({
        snapshot: { ...snapshot, updatedAt: at(hour) - HOUR },
        now: at(hour),
        mode: "periodic",
      });
      expect(decision.action, `${hour}h`).toBe("notify");
      expect(decision.reason, `${hour}h`).not.toBe("silencio_noturno");
      expect(mentorNativeInQuietWindow(at(hour), snapshot.quietWindow)).toBe(
        false,
      );
    }
  });

  it("recado proativo agendado às 3h entrega", () => {
    const decision = decideMentorNative({
      snapshot: snapshotFixture(),
      now: at(3),
      mode: "scheduled",
      scheduledIntent: "simulado",
    });
    expect(["deliver", "swap"]).toContain(decision.action);
    expect(decision.reason).not.toBe("silencio_noturno");
  });

  it("janela gravada em settings antigo é neutralizada na gravação", () => {
    // Nem padrão nem janela antiga cala: snapshot grava quietWindow null.
    const custom = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 2,
        deliveredToday: 0,
        now: NOW,
        quietWindow: { startHour: 23, endHour: 6 },
      },
    );
    expect(custom.quietWindow).toBeNull();
    expect(mentorNativeInQuietWindow(at(5), custom.quietWindow)).toBe(false);
    expect(
      mentorNativeInQuietWindow(at(5), { startHour: 23, endHour: 6 }),
    ).toBe(false);

    const off = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 2,
        deliveredToday: 0,
        now: NOW,
        quietWindow: null,
      },
    );
    expect(off.quietWindow).toBeNull();
    expect(mentorNativeInQuietWindow(at(3), off.quietWindow)).toBe(false);
  });

  it("preferredHour de madrugada fica como veio (3h continua 3h)", () => {
    expect(mentorNativeHourOutsideQuiet(3, undefined)).toBe(3);
    expect(mentorNativeHourOutsideQuiet(23, undefined)).toBe(23);
    expect(mentorNativeHourOutsideQuiet(0, undefined)).toBe(0);
    expect(mentorNativeHourOutsideQuiet(10, undefined)).toBe(10);
    expect(mentorNativeHourOutsideQuiet(null, undefined)).toBeNull();
    const snapshot = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 2,
        deliveredToday: 0,
        now: NOW,
        preferredHour: 3,
      },
    );
    expect(snapshot.preferredHour).toBe(3);
  });

  it("não há fim de janela para esperar: quietEndsAt é sempre null", () => {
    expect(mentorNativeQuietEndsAt(at(3), undefined)).toBeNull();
    expect(mentorNativeQuietEndsAt(at(23), undefined)).toBeNull();
    expect(mentorNativeQuietEndsAt(at(10), undefined)).toBeNull();
  });

  it("vários recados no mesmo dia sem teto; pausa explícita cala", () => {
    // Sem teto padrão: deliveredToday alto não segura o worker...
    const semTeto = snapshotFixture(
      { deliveredToday: 30 },
      { pausedUntil: null, dailyCap: 0, deliveredToday: 30, now: NOW },
    );
    expect(
      decideMentorNative({ snapshot: semTeto, now: at(3), mode: "periodic" })
        .action,
    ).toBe("notify");
    // ...mas a pausa que o aluno pediu continua calando, mesmo às 3h.
    const pausado = snapshotFixture(
      {},
      { pausedUntil: NOW + DAY, dailyCap: 0, deliveredToday: 0, now: NOW },
    );
    const decision = decideMentorNative({
      snapshot: pausado,
      now: at(3),
      mode: "periodic",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("pausado");
  });
});

describe("motivos traduzíveis", () => {
  it("todo código tem tradução e o fallback humaniza", () => {
    for (const [code, label] of Object.entries(MENTOR_NATIVE_REASON_LABELS)) {
      expect(label, code).not.toContain("_");
      expect(mentorNativeReasonLabel(code)).toBe(label);
    }
    expect(mentorNativeReasonLabel("codigo_novo")).toBe("codigo novo");
    expect(mentorNativeReasonLabel(null)).toBe("—");
  });
});

describe("tom e tratamento no caminho nativo", () => {
  it("sem address no snapshot, nenhum vocativo/apelido", () => {
    const snapshot = snapshotFixture();
    expect(snapshot.address).toBeNull();
    const decision = decideMentorNative({
      snapshot,
      now: NOW,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.fact).not.toMatch(
      /^(arquiteto|mestre|campeão|guerreiro|chefe),/i,
    );
  });

  it("address pedido entra como vocativo; acolhedor suaviza a abertura", () => {
    const snapshot = snapshotFixture(
      {},
      {
        pausedUntil: null,
        dailyCap: 2,
        deliveredToday: 0,
        now: NOW,
        address: "Mestre",
        tone: "acolhedor",
      },
    );
    const decision = decideMentorNative({
      snapshot,
      now: NOW,
      mode: "periodic",
    });
    expect(decision.fact?.startsWith("Mestre, quando puder: ")).toBe(true);
    expect(
      applyMentorNativeTone("Faltam 3 dias para a prova.", {
        tone: "padrao",
        address: "Mestre",
      }),
    ).toBe("Mestre, faltam 3 dias para a prova.");
    // Nome de tópico no início não vira minúscula.
    expect(
      applyMentorNativeTone("Crase vence amanhã.", {
        tone: "padrao",
        address: "Mestre",
      }),
    ).toBe("Mestre, Crase vence amanhã.");
  });
});

describe("guard (fallback sem snapshot)", () => {
  it("3h não bloqueia no guard; desconhecido passa", () => {
    const guard = buildMentorNativeGuard(fullData(), null, NOW);
    expect(guard.simuladoAtivo).toBe(true);
    expect(
      mentorGuardBlockReason(guard, { intent: "simulado", now: NOW }),
    ).toBeNull();
    expect(
      mentorGuardBlockReason(guard, {
        intent: "simulado",
        now: new Date(2026, 11, 18, 3).getTime(),
      }),
    ).toBeNull(); // sem silêncio noturno: 3h não é bloqueio
    expect(
      mentorGuardBlockReason(guard, { intent: "intent_do_futuro", now: NOW }),
    ).toBeNull();

    const dead = buildMentorNativeGuard(
      { ...fullData(), essays: 0, minutesByDiscipline: [] },
      null,
      NOW,
    );
    expect(mentorGuardBlockReason(dead, { intent: "redacao", now: NOW })).toBe(
      "sem_redacao",
    );
    expect(
      mentorGuardBlockReason(dead, { intent: "tempo_materia", now: NOW }),
    ).toBe("sem_tempo_materia");
  });

  it("guard antigo sem campos novos não bloqueia por desconhecimento", () => {
    const legacy = {
      updatedAt: NOW,
      pausedUntil: null,
      lastStudyDay: "2026-12-17",
      pendingRevisions: 2,
      errorRetestDue: 0,
      streakCurrent: 5,
    };
    expect(
      mentorGuardBlockReason(legacy, { intent: "simulado", now: NOW }),
    ).toBeNull();
    expect(
      mentorGuardBlockReason(legacy, { intent: "redacao", now: NOW }),
    ).toBeNull();
  });
});
