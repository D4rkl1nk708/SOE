/** @vitest-environment node */
/**
 * Frente de medição (6.10.23): shadow mode, painel de eficácia com ação/
 * conclusão/autonomia/retenção/sem IA, habituação por intenção e
 * experimentos n=1 opt-in desligados por padrão.
 */
import { describe, expect, it } from "vitest";
import {
  aggregateMentorEfficacy,
  buildMentorEfficacyPanel,
} from "@shared/mentorEfficacy";
import {
  recordMentorShadowOpportunity,
  sanitizeMentorShadowOpportunities,
  shadowOpportunitiesFromRecords,
  summarizeMentorShadow,
} from "@shared/mentorMeasurement";
import {
  mentorExperimentDecision,
  mentorExperimentEnabled,
  sanitizeMentorExperimentConfigs,
  setMentorExperimentEnabled,
  summarizeMentorExperiment,
} from "@shared/experiment";

const DAY = 86_400_000;
const NOW = new Date("2026-12-20T12:00:00").getTime();
const at = (daysAgo: number, hour = 10) =>
  new Date(NOW - daysAgo * DAY).setHours(hour, 0, 0, 0);

describe("shadow mode", () => {
  it("registra sem duplicar intent/sujeito/dia e poda o antigo", () => {
    const first = recordMentorShadowOpportunity(
      [],
      { intent: "revisao_vencida", at: at(1), reason: "cooldown" },
      NOW,
    );
    const again = recordMentorShadowOpportunity(
      first,
      { intent: "revisao_vencida", at: at(1, 18), reason: "teto_diario" },
      NOW,
    );
    expect(again).toHaveLength(1);
    expect(again[0].reason).toBe("cooldown");

    const pruned = recordMentorShadowOpportunity(
      [
        {
          key: "velho",
          intent: "x",
          at: new Date(NOW - 200 * DAY).toISOString(),
          reason: "outro",
        },
      ],
      { intent: "erro_reteste", at: at(0), reason: "silencio" },
      NOW,
    );
    expect(pruned.map((row) => row.intent)).toEqual(["erro_reteste"]);
  });

  it("sanitiza lixo de settings/import", () => {
    expect(sanitizeMentorShadowOpportunities("lixo")).toEqual([]);
    expect(
      sanitizeMentorShadowOpportunities([
        { intent: "a", at: "não é data" },
        { intent: "b", at: new Date(at(1)).toISOString(), reason: "??? " },
        null,
      ]),
    ).toHaveLength(1);
  });

  it("deriva shadow de oportunidade skip/expirada, nunca da oferecida", () => {
    const rows = shadowOpportunitiesFromRecords([
      {
        key: "k1",
        kind: "revisao_vencendo",
        signalId: "revisao_vencida",
        state: "prepared",
        createdAt: new Date(at(2)).toISOString(),
        decision: { action: "skip", reason: "cooldown_intent" },
      },
      {
        key: "k2",
        kind: "erro_recorrente",
        state: "expired",
        createdAt: new Date(at(1)).toISOString(),
      },
      {
        key: "k3",
        kind: "erro_recorrente",
        state: "offered",
        createdAt: new Date(at(1)).toISOString(),
        offeredAt: new Date(at(1)).toISOString(),
        messageId: 9,
      },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].reason).toBe("cooldown");
    expect(rows[1].reason).toBe("expirado_sem_envio");
  });

  it("resume com estudo mesmo sem recado (contrafactual)", () => {
    const summary = summarizeMentorShadow(
      [
        {
          key: "a",
          intent: "revisao_vencida",
          at: new Date(at(1)).toISOString(),
          reason: "teto_diario",
        },
        {
          key: "b",
          intent: "revisao_vencida",
          at: new Date(at(2)).toISOString(),
          reason: "cooldown",
        },
      ],
      { now: NOW, studyAt: [at(1) + 30 * 60_000] },
    );
    expect(summary.total).toBe(2);
    expect(summary.studied60).toBe(1);
    expect(summary.studied24Rate).toBe(0.5);
    expect(summary.byReason.map((row) => row.key)).toContain("teto_diario");
  });
});

describe("painel de eficácia", () => {
  it("mede ação 60min, conclusão 24h, descarte e opt-out por intenção", () => {
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered: [
        { messageId: 1, intent: "revisao_vencida", at: at(1) },
        { messageId: 2, intent: "revisao_vencida", at: at(2) },
      ],
      feedback: [
        {
          type: "dismissed",
          at: new Date(at(2) + 5 * 60_000).toISOString(),
          messageId: 2,
          intent: "revisao_vencida",
        },
      ],
      studyAt: [at(1) + 30 * 60_000],
      completedAt: [at(1) + 3 * 60 * 60_000],
      optOuts: [{ intent: "revisao_vencida", at: at(1, 20) }],
      shadow: [
        {
          key: "s1",
          intent: "erro_reteste",
          at: new Date(at(1)).toISOString(),
          reason: "cooldown",
        },
      ],
    });
    expect(result.totals.action60).toBe(1);
    expect(result.totals.action60Rate).toBe(0.5);
    expect(result.totals.completed24).toBe(1);
    expect(result.totals.dismissedRate).toBe(0.5);
    expect(result.totals.optOut).toBe(1);
    expect(result.shadow.total).toBe(1);
    expect(result.gaps).not.toContain("opt_out_sem_evento");
    expect(result.gaps).not.toContain("shadow_sem_registro");
    expect(result.gaps).toContain("acerto_sem_ia_sem_marcador");
  });

  it("declara lacunas quando o evento não existe", () => {
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered: [],
      feedback: [],
      studyAt: [],
    });
    expect(result.gaps).toEqual(
      expect.arrayContaining([
        "opt_out_sem_evento",
        "conclusao_sem_evento",
        "acerto_sem_ia_sem_marcador",
        "shadow_sem_registro",
      ]),
    );
    expect(result.learning.unaided.available).toBe(false);
  });

  it("estudo sem notificação e retorno pós-falta", () => {
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered: [{ messageId: 1, intent: "revisao_vencida", at: at(1) }],
      feedback: [],
      // estudou há 6, 5 dias, faltou 3 dias, voltou ontem (com recado) e hoje
      studyAt: [at(6), at(5), at(1), at(0)],
      completedAt: [at(0)],
    });
    expect(result.autonomy.studyDays).toBe(4);
    expect(result.autonomy.studyDaysWithoutNotification).toBe(3);
    expect(result.autonomy.gapReturns).toBe(1);
    expect(result.autonomy.returnsWithNotification).toBe(1);
    expect(result.autonomy.currentGapDays).toBe(0);
  });

  it("retenção 7/30 em variante e acerto sem IA só com marcador", () => {
    const attempts = [
      { at: at(40), correct: true, topicId: 1, fresh: true },
      ...Array.from({ length: 10 }, (_, index) => ({
        at: at(30 - index),
        correct: index < 8,
        topicId: 1,
        fresh: true,
        assisted: false,
      })),
      ...Array.from({ length: 10 }, (_, index) => ({
        at: at(5),
        correct: index < 5,
        topicId: 1,
        fresh: true,
        assisted: true,
      })),
    ];
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered: [],
      feedback: [],
      studyAt: [],
      attempts,
    });
    const [r7, r30] = result.learning.retention;
    expect(r7.available).toBe(true);
    expect(r30.sample).toBeGreaterThan(0);
    expect(result.learning.unaided.sample).toBe(10);
    expect(result.learning.unaided.accuracy).toBe(0.8);
    expect(result.gaps).not.toContain("acerto_sem_ia_sem_marcador");
  });

  it("habituação: ação cai e descarte sobe sinaliza aposentar/redesenhar", () => {
    const delivered = [];
    const feedback = [];
    const studyAt: number[] = [];
    let id = 0;
    // Semana 1 de exposição (há 21-15 dias): 4 entregues, 4 ações, 0 descarte
    for (let index = 0; index < 4; index += 1) {
      id += 1;
      delivered.push({
        messageId: id,
        intent: "revisao_vencida",
        at: at(21 - index),
      });
      studyAt.push(at(21 - index) + 10 * 60_000);
    }
    // Semana 3 (há 7-4 dias): 4 entregues, 0 ação, 3 descartes
    for (let index = 0; index < 4; index += 1) {
      id += 1;
      delivered.push({
        messageId: id,
        intent: "revisao_vencida",
        at: at(7 - index),
      });
      if (index < 3) {
        feedback.push({
          type: "ignored" as const,
          at: new Date(at(7 - index) + DAY).toISOString(),
          messageId: id,
          intent: "revisao_vencida",
        });
      }
    }
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered,
      feedback,
      studyAt,
      completedAt: studyAt,
    });
    const row = result.habituation.find(
      (item) => item.intent === "revisao_vencida",
    );
    expect(row?.weeks.length).toBeGreaterThanOrEqual(2);
    expect(row?.signal).toBe("aposentar_ou_redesenhar");
  });

  it("buildMentorEfficacyPanel consome coleções e expõe opt-in desligado", () => {
    const panel = buildMentorEfficacyPanel({
      now: NOW,
      agenda: [
        {
          kind: "recado",
          messageId: 1,
          intent: "revisao_vencida",
          deliveredAt: new Date(at(1)).toISOString(),
          at: new Date(at(1)).toISOString(),
        },
      ],
      turns: [],
      feedback: [],
      settings: {},
      revisions: [],
      errors: [],
      opportunities: [
        {
          key: "k1",
          kind: "erro_recorrente",
          state: "expired",
          createdAt: new Date(at(1)).toISOString(),
        },
      ],
      attempts: [],
    });
    expect(panel.totals.delivered).toBe(1);
    expect(panel.shadow.total).toBe(1);
    expect(panel.experiments).toHaveLength(6);
    expect(panel.experiments.every((row) => !row.enabled)).toBe(true);
  });
});

describe("experimentos n=1 opt-in", () => {
  it("nascem desligados e desligado não sorteia braço", () => {
    expect(mentorExperimentEnabled([], "enviar_vs_shadow")).toBe(false);
    expect(sanitizeMentorExperimentConfigs("lixo")).toEqual([]);
    const decision = mentorExperimentDecision([], "enviar_vs_shadow", {
      decisionKey: "revisao_vencida|student|2026-12-20",
      eligible: true,
    });
    expect(decision.participates).toBe(false);
    expect(decision.arm).toBeNull();
  });

  it("ligado pelo aluno sorteia determinístico; prazo crítico fica fora", () => {
    const configs = setMentorExperimentEnabled(
      [],
      "enviar_vs_shadow",
      true,
      NOW,
    );
    expect(mentorExperimentEnabled(configs, "enviar_vs_shadow")).toBe(true);
    const context = {
      decisionKey: "revisao_vencida|student|2026-12-20",
      eligible: true,
    };
    const first = mentorExperimentDecision(
      configs,
      "enviar_vs_shadow",
      context,
    );
    const second = mentorExperimentDecision(
      configs,
      "enviar_vs_shadow",
      context,
    );
    expect(first.participates).toBe(true);
    expect(first.arm).toBe(second.arm);

    const critical = mentorExperimentDecision(configs, "enviar_vs_shadow", {
      ...context,
      critical: true,
    });
    expect(critical.participates).toBe(false);
    expect(critical.reason).toBe("prazo_critico_fora_do_experimento");

    const off = setMentorExperimentEnabled(
      configs,
      "enviar_vs_shadow",
      false,
      NOW + DAY,
    );
    expect(mentorExperimentEnabled(off, "enviar_vs_shadow")).toBe(false);
    expect(off[0].enrolledAt).toBe(new Date(NOW).toISOString());
    expect(off[0].disabledAt).toBe(new Date(NOW + DAY).toISOString());
  });

  it("resumo não conclui com amostra pequena", () => {
    const summary = summarizeMentorExperiment(
      setMentorExperimentEnabled([], "formato_conteudo", true, NOW),
      "formato_conteudo",
      [
        {
          experimentId: "formato_conteudo",
          arm: "controle",
          at: new Date(at(1)).toISOString(),
          acted60: true,
        },
      ],
    );
    expect(summary.enabled).toBe(true);
    expect(summary.insufficient).toBe(true);
    expect(summary.minN).toBe(0);
  });
});
