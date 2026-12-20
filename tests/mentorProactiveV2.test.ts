/** @vitest-environment node */
/**
 * Mentor proativo v2 — núcleo puro: sinais ricos, fato sem cooldown,
 * decisão fresca na entrega e aprendizado por feedback (tom, não teto).
 */
import { describe, expect, it } from "vitest";
import {
  buildMentorErrorPattern,
  buildMentorRevisionQueue,
  buildMentorSignalsV2,
  learnMentorPreferences,
  mentorEffectiveDailyCap,
  mentorFactIsNovel,
  revalidateMentorRecado,
} from "@shared/mentorProactiveV2";
import type { MentorPolicyData } from "@shared/mentorPolicy";

const base: MentorPolicyData = {
  pendingRevisions: 3,
  revisionQueue: [
    {
      topic: "Crase",
      discipline: "Português",
      topicId: 7,
      overdueDays: 4,
      dueInDays: -4,
    },
    {
      topic: "Atos administrativos",
      discipline: "Direito Administrativo",
      topicId: 9,
      overdueDays: 0,
      dueInDays: 1,
    },
  ],
  errorPattern: [
    { topic: "Crase", discipline: "Português", topicId: 7, count: 5, total: 5 },
  ],
  streak: { current: 12, studiedToday: false },
  daysWithoutStudy: 0,
  daysToExam: 20,
  weakDisciplines: [
    { name: "Português", accuracy: 48, questionsResolved: 120 },
  ],
};

describe("sinais v2", () => {
  it("cada sinal tem fato concreto, fingerprint e ação de um toque", () => {
    const signals = buildMentorSignalsV2(base);
    const intents = signals.map((s) => s.intent);
    expect(intents).toContain("revisao_vencida");
    expect(intents).toContain("revisao_vencendo");
    expect(intents).toContain("erro_recorrente");
    expect(intents).toContain("sequencia_risco");
    expect(intents).toContain("prova_proxima");
    const revisao = signals.find((s) => s.intent === "revisao_vencida")!;
    expect(revisao.fact).toContain("Crase");
    expect(revisao.fact).toContain("3 revisões vencidas");
    expect(revisao.action.route).toBe("/revisions?topicId=7");
    const erro = signals.find((s) => s.intent === "erro_recorrente")!;
    expect(erro.action.route).toContain("/question-session?topicId=7");
    // ordenado por força
    const strengths = signals.map((s) => s.strength);
    expect([...strengths].sort((a, b) => b - a)).toEqual(strengths);
  });

  it("sem dado real, sem sinal", () => {
    expect(buildMentorSignalsV2({})).toEqual([]);
    expect(
      buildMentorSignalsV2({ streak: { current: 12, studiedToday: true } }),
    ).toEqual([]);
  });

  it("fila e padrão agrupam com contagem real", () => {
    const queue = buildMentorRevisionQueue({
      revisions: [
        { topicId: 1, scheduledDate: "2026-12-10" },
        { topicId: 1, scheduledDate: "2026-12-19" },
        { topicId: 1, scheduledDate: "2026-12-01", completed: true },
      ],
      topics: [{ id: 1, name: "Crase", disciplineId: 2 }],
      disciplines: [{ id: 2, name: "Português" }],
      today: "2026-12-18",
    });
    expect(queue).toHaveLength(2);
    expect(queue[0].overdueDays).toBe(8);
    expect(queue[1].dueInDays).toBe(1);

    const pattern = buildMentorErrorPattern({
      errors: [{ topicId: 1 }, { topicId: 1 }, { topicId: 1 }],
      topics: [{ id: 1, name: "Crase", disciplineId: 2 }],
      disciplines: [{ id: 2, name: "Português" }],
    });
    expect(pattern[0]).toMatchObject({ topic: "Crase", count: 3 });
  });
});

describe("fato sem cooldown", () => {
  it("mesmo fingerprint volta na hora, sem esperar 72h", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const signal = buildMentorSignalsV2(base).find(
      (s) => s.intent === "revisao_vencida",
    )!;
    const history = [{ fingerprint: signal.fingerprint, at: now - 3600_000 }];
    // Sem cooldown (ordem do dono): 1h depois o mesmo fato já pode voltar.
    expect(mentorFactIsNovel(signal.fingerprint, history, now)).toBe(true);
    const changed = buildMentorSignalsV2({
      ...base,
      pendingRevisions: 5,
    }).find((s) => s.intent === "revisao_vencida")!;
    expect(changed.fingerprint).not.toBe(signal.fingerprint);
    expect(mentorFactIsNovel(changed.fingerprint, history, now)).toBe(true);
    // Nem a 49h nem a 1h há espera: não existe mais cooldown de 72h.
    expect(
      mentorFactIsNovel(
        signal.fingerprint,
        [{ fingerprint: signal.fingerprint, at: now - 49 * 3600_000 }],
        now,
      ),
    ).toBe(true);
    expect(
      mentorFactIsNovel(
        signal.fingerprint,
        [{ fingerprint: signal.fingerprint, at: now - 73 * 3600_000 }],
        now,
      ),
    ).toBe(true);
  });
});

describe("decisão fresca na entrega", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");

  it("motivo morreu (aluno revisou) → cala com motivo", () => {
    const decision = revalidateMentorRecado({
      intent: "revisao_vencida",
      fingerprint: "revisao_vencida|crase|3|4",
      data: { pendingRevisions: 0, revisionQueue: [] },
      now,
    });
    expect(decision).toEqual({ action: "skip", reason: "motivo_morto" });
  });

  it("estudou hoje → dias_parado e sequência calam", () => {
    expect(
      revalidateMentorRecado({
        intent: "dias_parado",
        data: { daysWithoutStudy: 0 },
        now,
      }).action,
    ).toBe("skip");
    expect(
      revalidateMentorRecado({
        intent: "sequencia_risco",
        data: { streak: { current: 12, studiedToday: true } },
        now,
      }).action,
    ).toBe("skip");
  });

  it("mesmo fato já entregue há 1h → entrega de novo", () => {
    const signal = buildMentorSignalsV2(base).find(
      (s) => s.intent === "erro_recorrente",
    )!;
    const decision = revalidateMentorRecado({
      intent: "erro_recorrente",
      fingerprint: signal.fingerprint,
      data: base,
      history: [{ fingerprint: signal.fingerprint, at: now - 3600_000 }],
      now,
    });
    // Novidade não é portão (ordem do dono): motivo vivo entrega.
    expect(decision.action).toBe("deliver");
  });

  it("sinal bem mais forte surgiu → troca o recado", () => {
    const decision = revalidateMentorRecado({
      intent: "revisao_vencendo",
      data: {
        ...base,
        daysToExam: 3,
        pendingRevisions: 0,
        revisionQueue: base.revisionQueue,
        streak: { current: 0, studiedToday: true },
        errorPattern: [],
      },
      now,
    });
    expect(decision.action).toBe("swap");
    if (decision.action === "swap") {
      expect(decision.signal.intent).toBe("prova_proxima");
      expect(decision.fromIntent).toBe("revisao_vencendo");
    }
  });

  it("motivo vivo → entrega", () => {
    const decision = revalidateMentorRecado({
      intent: "revisao_vencida",
      data: base,
      now,
    });
    expect(decision.action).toBe("deliver");
  });
});

describe("aprendizado por feedback", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ev = (type: any, hoursAgo: number, hour?: number) => ({
    type,
    at: new Date(now - hoursAgo * 3600_000).toISOString(),
    hour: hour ?? null,
  });

  it("ignores não reduzem teto nenhum, nem 3+", () => {
    expect(
      learnMentorPreferences([ev("ignored", 1), ev("ignored", 2)], now)
        .capDelta,
    ).toBe(0);
    const learned = learnMentorPreferences(
      [ev("ignored", 1), ev("ignored", 2), ev("dismissed", 3)],
      now,
    );
    // Aprendizado não ajusta quantidade (ordem do dono): capDelta 0 e o
    // teto efetivo é o que veio (explícito vale, sem limite continua).
    expect(learned.capDelta).toBe(0);
    expect(mentorEffectiveDailyCap(2, learned)).toBe(2);
    expect(mentorEffectiveDailyCap(1, learned)).toBe(1);
    expect(mentorEffectiveDailyCap(0, learned)).toBe(0);
    expect(learned.intentCooldownMs).toEqual({});
  });

  it("👎 repetido → tom direto; aberturas ensinam horário", () => {
    const learned = learnMentorPreferences(
      [
        ev("thumbs_down", 1),
        ev("thumbs_down", 2),
        ev("opened", 3, 19),
        ev("opened", 4, 20),
        ev("opened", 5, 20),
      ],
      now,
    );
    expect(learned.tone).toBe("direto");
    expect(learned.preferredHour).toBe(20);
  });

  it("bem recebido → tom acolhedor com 👍, sem mexer em teto", () => {
    const learned = learnMentorPreferences(
      [
        ev("accepted", 1),
        ev("accepted", 2),
        ev("thumbs_up", 3),
        ev("thumbs_up", 4),
        ev("thumbs_up", 5),
      ],
      now,
    );
    expect(learned.capDelta).toBe(0);
    expect(learned.tone).toBe("acolhedor");
  });
});
