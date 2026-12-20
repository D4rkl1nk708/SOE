/** @vitest-environment node */
/**
 * Mentor proativo v2.1 — fingerprint estável sem relógio, cooldown de 72h
 * por intent+assunto com liberação por piora material, condições de disparo
 * apertadas, sinais tempo_materia/redacao, swap contido, rotação com aging
 * e ignore aprendido por intent.
 */
import { describe, expect, it } from "vitest";
import {
  buildMentorSignalsV2,
  isMentorMaterialChange,
  isMentorMaterialWorsening,
  learnMentorPreferences,
  mentorFactIsNovel,
  mentorIgnoreCooldownMs,
  mentorSignalCooldown,
  mentorStableFingerprint,
  mentorSwapAllowed,
  parseMentorFingerprint,
  rankMentorSignalsWithAging,
  revalidateMentorRecado,
  MENTOR_FACT_COOLDOWN_MS,
} from "@shared/mentorProactiveV2";
import type { MentorProactiveV2Data } from "@shared/mentorProactiveV2";

const HOUR = 3600_000;
const now = Date.parse("2026-12-19T12:00:00Z");

function signalOf(data: MentorProactiveV2Data, intent: string) {
  return buildMentorSignalsV2(data).find((row) => row.intent === intent);
}

describe("fingerprint estável, sem relógio", () => {
  it("passar um dia não cria fato novo", () => {
    const cases: Array<[MentorProactiveV2Data, MentorProactiveV2Data, string]> =
      [
        [
          {
            daysToExam: 20,
            weakDisciplines: [{ name: "Português", accuracy: 48 }],
          },
          {
            daysToExam: 19,
            weakDisciplines: [{ name: "Português", accuracy: 48 }],
          },
          "prova_proxima",
        ],
        [
          {
            pendingRevisions: 3,
            revisionQueue: [
              {
                topic: "Crase",
                discipline: "Português",
                overdueDays: 4,
                dueInDays: -4,
              },
            ],
          },
          {
            pendingRevisions: 3,
            revisionQueue: [
              {
                topic: "Crase",
                discipline: "Português",
                overdueDays: 5,
                dueInDays: -5,
              },
            ],
          },
          "revisao_vencida",
        ],
        [
          { streak: { current: 12, studiedToday: false } },
          { streak: { current: 13, studiedToday: false } },
          "sequencia_risco",
        ],
        [{ daysWithoutStudy: 2 }, { daysWithoutStudy: 3 }, "dias_parado"],
        [
          {
            daysToExam: 20,
            editalCoverage: { coveragePercent: 50, rows: 10, rowsLinked: 5 },
          },
          {
            daysToExam: 19,
            editalCoverage: { coveragePercent: 50, rows: 10, rowsLinked: 5 },
          },
          "edital_cobertura",
        ],
        [
          { essayTraining: { count: 3, daysSinceLast: 21 }, daysToExam: 45 },
          { essayTraining: { count: 3, daysSinceLast: 22 }, daysToExam: 44 },
          "discursiva",
        ],
      ];
    for (const [before, after, intent] of cases) {
      expect(signalOf(after, intent)?.fingerprint).toBe(
        signalOf(before, intent)?.fingerprint,
      );
    }
  });

  it("fingerprint é intent|assunto|faixa e parseia o formato antigo", () => {
    const signal = signalOf({ daysWithoutStudy: 5 }, "dias_parado")!;
    expect(signal.fingerprint).toBe(
      mentorStableFingerprint(
        "dias_parado",
        signal.subject,
        signal.severityBand,
      ),
    );
    expect(parseMentorFingerprint(signal.fingerprint)).toMatchObject({
      intent: "dias_parado",
      legacy: false,
    });
    expect(parseMentorFingerprint("revisao_vencida|crase|3|4")).toEqual({
      intent: "revisao_vencida",
      subject: "crase",
      severityBand: null,
      legacy: true,
    });
    expect(parseMentorFingerprint("prova_proxima|20|portugues").subject).toBe(
      "portugues",
    );
    expect(parseMentorFingerprint("dias_parado|3|crase").subject).toBe("crase");
    expect(parseMentorFingerprint("sequencia_risco|12").subject).toBe(
      "sequencia",
    );
  });
});

describe("sem cooldown por intent+assunto", () => {
  const data: MentorProactiveV2Data = {
    pendingRevisions: 3,
    revisionQueue: [
      {
        topic: "Crase",
        discipline: "Português",
        overdueDays: 4,
        dueInDays: -4,
      },
    ],
  };
  const signal = signalOf(data, "revisao_vencida")!;

  it("mesmo fato volta a 1h, 49h e 73h, sem esperar", () => {
    expect(
      mentorFactIsNovel(
        signal.fingerprint,
        [{ fingerprint: signal.fingerprint, at: now - 49 * HOUR }],
        now,
      ),
    ).toBe(true);
    // Sem cooldown de 72h (ordem do dono): nem a 71h nem a 1h cala.
    expect(
      mentorSignalCooldown({
        signal,
        history: [{ fingerprint: signal.fingerprint, at: now - 71 * HOUR }],
        now,
      }),
    ).toMatchObject({ novel: true, reason: "cooldown_expirado" });
    expect(MENTOR_FACT_COOLDOWN_MS).toBe(0);
    expect(
      mentorSignalCooldown({
        signal,
        history: [
          {
            fingerprint: signal.fingerprint,
            at: now - MENTOR_FACT_COOLDOWN_MS - HOUR,
          },
        ],
        now,
      }),
    ).toMatchObject({ novel: true, reason: "cooldown_expirado" });
  });

  it("histórico no formato antigo também não segura nada", () => {
    expect(
      mentorFactIsNovel(
        signal.fingerprint,
        [{ fingerprint: "revisao_vencida|crase|3|4", at: now - 10 * HOUR }],
        now,
      ),
    ).toBe(true);
  });

  it("piora de faixa é mudança material; melhora também pode voltar", () => {
    const worse = signalOf(
      { ...data, pendingRevisions: 6 },
      "revisao_vencida",
    )!;
    expect(worse.severityBand).not.toBe(signal.severityBand);
    expect(
      mentorSignalCooldown({
        signal: worse,
        history: [{ fingerprint: signal.fingerprint, at: now - 2 * HOUR }],
        now,
      }),
    ).toMatchObject({ novel: true, reason: "mudanca_material" });

    const better = signalOf(
      { pendingRevisions: 1, revisionQueue: data.revisionQueue },
      "revisao_vencida",
    )!;
    // Sem cooldown, nem melhora de faixa precisa "furar" nada.
    expect(
      mentorSignalCooldown({
        signal: better,
        history: [{ fingerprint: worse.fingerprint, at: now - 2 * HOUR }],
        now,
      }).novel,
    ).toBe(true);
  });

  it("assunto novo é fato novo, sem histórico", () => {
    const other = signalOf(
      {
        pendingRevisions: 3,
        revisionQueue: [
          {
            topic: "Licitações",
            discipline: "Direito Administrativo",
            overdueDays: 4,
            dueInDays: -4,
          },
        ],
      },
      "revisao_vencida",
    )!;
    expect(
      mentorSignalCooldown({
        signal: other,
        history: [{ fingerprint: signal.fingerprint, at: now - HOUR }],
        now,
      }),
    ).toMatchObject({ novel: true, reason: "sem_historico" });
  });

  it("salto de valor é material; relógio sozinho não é", () => {
    expect(
      isMentorMaterialChange(
        {
          intent: "erro_recorrente",
          subject: "crase",
          severityBand: "media",
          value: 3,
        },
        {
          intent: "erro_recorrente",
          subject: "crase",
          severityBand: "media",
          value: 6,
        },
      ),
    ).toBe(true);
    expect(
      isMentorMaterialChange(
        {
          intent: "prova_proxima",
          subject: "portugues",
          severityBand: "media",
          value: 20,
        },
        {
          intent: "prova_proxima",
          subject: "portugues",
          severityBand: "media",
          value: 19,
        },
      ),
    ).toBe(false);
    expect(
      isMentorMaterialWorsening(
        {
          intent: "edital_cobertura",
          subject: "edital",
          severityBand: "media",
          value: 55,
        },
        {
          intent: "edital_cobertura",
          subject: "edital",
          severityBand: "media",
          value: 25,
        },
      ),
    ).toBe(true);
  });
});

describe("condições de disparo apertadas", () => {
  it("dias_parado só a partir de 2 dias", () => {
    expect(signalOf({ daysWithoutStudy: 1 }, "dias_parado")).toBeUndefined();
    expect(signalOf({ daysWithoutStudy: 2 }, "dias_parado")).toBeTruthy();
  });

  it("prova_proxima só dentro de 60 dias", () => {
    expect(signalOf({ daysToExam: 300 }, "prova_proxima")).toBeUndefined();
    expect(signalOf({ daysToExam: 61 }, "prova_proxima")).toBeUndefined();
    expect(signalOf({ daysToExam: 60 }, "prova_proxima")).toBeTruthy();
  });

  it("erro_recorrente exige pelo menos 2 erros", () => {
    expect(
      signalOf(
        {
          errorPattern: [{ topic: "Crase", discipline: "Português", count: 1 }],
        },
        "erro_recorrente",
      ),
    ).toBeUndefined();
    expect(
      signalOf(
        {
          recentErrors: [{ topic: "Crase", discipline: "Português", count: 1 }],
        },
        "erro_recorrente",
      ),
    ).toBeUndefined();
    expect(
      signalOf(
        {
          recentErrors: [{ topic: "Crase", discipline: "Português", count: 2 }],
        },
        "erro_recorrente",
      ),
    ).toBeTruthy();
  });
});

describe("sinais tempo_materia e redacao", () => {
  it("tempo_materia cruza minutos com acerto baixo da matéria", () => {
    const signal = signalOf(
      {
        minutesByDiscipline: [{ name: "Português", minutes: 240 }],
        weakDisciplines: [{ name: "Português", accuracy: 45 }],
      },
      "tempo_materia",
    )!;
    expect(signal.fact).toContain("240 minutos");
    expect(signal.fact).toContain("45%");
    expect(signal.discipline).toBe("Português");
  });

  it("tempo_materia aceita acerto na própria linha e cala sem dado", () => {
    expect(
      signalOf(
        {
          disciplineTime: [{ name: "Informática", minutes: 180, accuracy: 38 }],
        },
        "tempo_materia",
      ),
    ).toBeTruthy();
    // tempo sem acerto conhecido não acusa nada
    expect(
      signalOf(
        { minutesByDiscipline: [{ name: "Português", minutes: 240 }] },
        "tempo_materia",
      ),
    ).toBeUndefined();
    // pouco tempo ou acerto bom: sem sinal
    expect(
      signalOf(
        { disciplineTime: [{ name: "Português", minutes: 30, accuracy: 40 }] },
        "tempo_materia",
      ),
    ).toBeUndefined();
    expect(
      signalOf(
        { disciplineTime: [{ name: "Português", minutes: 240, accuracy: 80 }] },
        "tempo_materia",
      ),
    ).toBeUndefined();
  });

  it("redacao chama com redação entregue e prova perto, ao lado da discursiva", () => {
    // 6.10.25: redação não é mais excluída pela discursiva ativa.
    const signal = signalOf({ essays: 3, daysToExam: 25 }, "redacao")!;
    expect(signal.fact).toContain("3 redações entregues");
    expect(signal.fact).toContain("25 dias");
    expect(signalOf({ essays: 3, daysToExam: 90 }, "redacao")).toBeUndefined();
    expect(signalOf({ essays: 0, daysToExam: 25 }, "redacao")).toBeUndefined();
    const both = buildMentorSignalsV2({
      essays: 3,
      daysToExam: 25,
      essayTraining: { count: 2, daysSinceLast: 30 },
    }).map((row) => row.intent);
    expect(both).toContain("discursiva");
    expect(both).toContain("redacao");
  });

  it("redacao usa recência quando o chamador passa redacaoTraining", () => {
    const signal = signalOf(
      {
        daysToExam: 40,
        redacaoTraining: { count: 5, daysSinceLast: 21 },
      },
      "redacao",
    )!;
    expect(signal.fact).toContain("21 dias sem redação");
  });
});

describe("swap contido e rotação com aging", () => {
  it("swap para revisao_vencida crônica é proibido sem piora material", () => {
    // 6.10.25: margem não basta — dívida crônica nunca rouba slot; só
    // piora material comprovada libera. Outros intents mantêm a margem.
    const current = { intent: "tempo_materia" as const, strength: 0.55 };
    expect(
      mentorSwapAllowed(current, { intent: "revisao_vencida", strength: 0.85 }),
    ).toBe(false);
    expect(
      mentorSwapAllowed(current, { intent: "revisao_vencida", strength: 0.96 }),
    ).toBe(false);
    expect(
      mentorSwapAllowed(
        current,
        { intent: "revisao_vencida", strength: 0.96 },
        { materialWorsening: true },
      ),
    ).toBe(true);
    expect(
      mentorSwapAllowed(current, { intent: "prova_proxima", strength: 0.85 }),
    ).toBe(true);
  });

  it("na entrega, revisao_vencida um pouco mais forte não rouba o slot", () => {
    const decision = revalidateMentorRecado({
      intent: "tempo_materia",
      data: {
        pendingRevisions: 8,
        revisionQueue: [
          {
            topic: "Crase",
            discipline: "Português",
            overdueDays: 3,
            dueInDays: -3,
          },
        ],
        disciplineTime: [{ name: "Português", minutes: 90, accuracy: 60 }],
      },
      now,
    });
    expect(decision.action).toBe("deliver");
    if (decision.action === "deliver")
      expect(decision.signal.intent).toBe("tempo_materia");
  });

  it("aging é bônus de ordenação; repetido não é penalizado nem calado", () => {
    const signals = buildMentorSignalsV2({
      pendingRevisions: 4,
      revisionQueue: [
        {
          topic: "Crase",
          discipline: "Português",
          overdueDays: 3,
          dueInDays: -3,
        },
      ],
      disciplineTime: [{ name: "Português", minutes: 120, accuracy: 50 }],
    });
    const revisao = signals.find((row) => row.intent === "revisao_vencida")!;
    const ranked = rankMentorSignalsWithAging(
      signals,
      [{ fingerprint: revisao.fingerprint, at: now - HOUR }],
      now,
    );
    // Sem cota/cooldown: o repetido há 1h continua no ranking pelo
    // conteúdo; o faminto ganha bônus, mas não cala ninguém.
    expect(ranked.map((row) => row.signal.intent)).toContain("tempo_materia");
    expect(ranked.map((row) => row.signal.intent)).toContain(
      "revisao_vencida",
    );
    const tempo = ranked.find((row) => row.signal.intent === "tempo_materia")!;
    expect(tempo.daysSinceIntent).toBeNull();
    expect(tempo.score).toBeGreaterThan(tempo.signal.strength);

    const aged = rankMentorSignalsWithAging(
      signals,
      [{ fingerprint: revisao.fingerprint, at: now - 9 * 24 * HOUR }],
      now,
    );
    const agedRevisao = aged.find(
      (row) => row.signal.intent === "revisao_vencida",
    )!;
    expect(agedRevisao.score).toBeGreaterThan(revisao.strength);
  });
});

describe("ignore é medição por intent, sem cooldown", () => {
  const ev = (type: string, intent: string, hoursAgo: number) => ({
    type: type as never,
    intent,
    at: new Date(now - hoursAgo * HOUR).toISOString(),
  });

  it("cooldown de ignore é sempre zero, quantos ignores houver", () => {
    // Ignore não vira prazo (ordem do dono): nem 2, nem 30 ignores.
    for (const net of [0, 1, 2, 3, 30]) {
      expect(mentorIgnoreCooldownMs(net)).toBe(0);
    }
    expect(MENTOR_FACT_COOLDOWN_MS).toBe(0);
  });

  it("ignore repetido conta só naquele intent, sem alongar prazo", () => {
    const learned = learnMentorPreferences(
      [
        ev("ignored", "revisao_vencida", 1),
        ev("ignored", "revisao_vencida", 2),
        ev("dismissed", "revisao_vencida", 3),
        ev("ignored", "tempo_materia", 4),
      ],
      now,
    );
    expect(learned.intentIgnoreCounts.revisao_vencida).toBe(3);
    expect(learned.intentCooldownMs).toEqual({});
    expect(learned.capDelta).toBe(0);
  });

  it("boa recepção do mesmo intent abate a conta", () => {
    const learned = learnMentorPreferences(
      [
        ev("ignored", "dias_parado", 1),
        ev("ignored", "dias_parado", 2),
        ev("opened", "dias_parado", 3),
        ev("accepted", "dias_parado", 4),
      ],
      now,
    );
    expect(learned.intentCooldownMs.dias_parado).toBeUndefined();
  });

  it("cooldown aprendido antigo não segura a entrega", () => {
    const data: MentorProactiveV2Data = {
      pendingRevisions: 3,
      revisionQueue: [
        {
          topic: "Crase",
          discipline: "Português",
          overdueDays: 4,
          dueInDays: -4,
        },
      ],
    };
    const signal = signalOf(data, "revisao_vencida")!;
    const history = [{ fingerprint: signal.fingerprint, at: now - 80 * HOUR }];
    expect(
      revalidateMentorRecado({ intent: "revisao_vencida", data, history, now })
        .action,
    ).toBe("deliver");
    // Nem cooldownMsByIntent gravado por versão antiga cala (ordem do dono).
    expect(
      revalidateMentorRecado({
        intent: "revisao_vencida",
        data,
        history,
        now,
        cooldownMsByIntent: { revisao_vencida: 14 * 24 * HOUR },
      }).action,
    ).toBe("deliver");
  });
});
