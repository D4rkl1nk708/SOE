/**
 * F2 pura: texto determinístico do card, guard e portões de entrega.
 * Nenhum número pode nascer fora do contexto que o guard recebe.
 */
import { describe, expect, it } from "vitest";
import type { MentorOpportunity } from "@shared/mentorOpportunity";
import type { MentorPolicyContext, MentorPolicyData } from "@shared/mentorPolicy";
import { assertRecado, extractNumbers } from "@shared/mentorPolicy";
import {
  MENTOR_OFFERED_IGNORE_MS,
  mentorDeliverySkipReason,
  mentorOfferedToIgnore,
  mentorOpportunityCitations,
  mentorOpportunityText,
  mentorOpportunityTextResult,
} from "@shared/mentorDelivery";
import type { MentorOpportunityRecord } from "@shared/types";

const now = new Date("2026-12-08T12:00:00.000Z").getTime();

const data: MentorPolicyData = {
  pendingRevisions: 3,
  todayRevisions: [
    { discipline: "Português", topic: "Crase", revisionNumber: 2 },
    { discipline: "Raciocínio Lógico", topic: "Tópico 1", revisionNumber: 1 },
  ],
  weakDisciplines: [
    { name: "Português", accuracy: 54, questionsResolved: 11 },
    { name: "Raciocínio Lógico", accuracy: 33, questionsResolved: 12 },
  ],
  recentErrors: [{ topic: "Crase", count: 1, total: 1 }],
  daysWithoutStudy: 3,
  daysToExam: 5,
};

const ctx: MentorPolicyContext = {
  now,
  data,
  dailyCap: 3,
  deliveredToday: 0,
  formato: "relatorio",
};

function opportunity(
  kind: MentorOpportunity["kind"],
  extra: Partial<MentorOpportunity> = {},
): MentorOpportunity {
  return {
    key: `${kind}|1|2026-12-08`,
    kind,
    topicId: 1,
    disciplineId: 1,
    topicName: "Crase",
    disciplineName: "Português",
    evidence: [
      {
        field: "revisions.overdueRevisions",
        label: "Revisões vencidas",
        value: "2 revisões de hoje",
      },
      {
        field: "topics.performance.accuracy",
        label: "Acerto no tópico",
        value: "54% de acerto em 11 questões",
      },
    ],
    urgency: 0.7,
    validUntil: now + 6 * 60 * 60_000,
    prepared: {
      type: "revisao",
      revisionIds: [1, 2],
      count: 2,
      minutes: 20,
      route: "/revisions",
    },
    createdAt: now,
    ...extra,
  };
}

describe("texto do card", () => {
  it("revisão cita só os números do contexto, no máximo dois", () => {
    const text = mentorOpportunityText({
      opportunity: opportunity("revisao_vencendo"),
      data,
    })!;
    expect(text).toContain("Português");
    expect(text).toContain("Crase");
    expect(extractNumbers(text)).toEqual([54, 11]);
    expect(assertRecado(text, ctx, "relatorio").ok).toBe(true);
  });

  it("erro recorrente e janela ociosa também passam no guard", () => {
    const erro = mentorOpportunityText({
      opportunity: opportunity("erro_recorrente", {
        topicName: "Crase",
        disciplineName: "Português",
      }),
      data,
    })!;
    expect(extractNumbers(erro)).toEqual([54, 11]);
    expect(assertRecado(erro, ctx, "relatorio").ok).toBe(true);

    const janela = mentorOpportunityText({
      opportunity: opportunity("janela_ociosa", {
        topicName: "Crase",
        disciplineName: "Raciocínio Lógico",
        evidence: [
          {
            field: "mentorModel.daysWithoutStudy",
            label: "Dias sem estudar",
            value: "3 dias sem estudar",
          },
        ],
      }),
      data,
    })!;
    expect(extractNumbers(janela)).toEqual([3, 33]);
    expect(assertRecado(janela, ctx, "relatorio").ok).toBe(true);
  });

  it("não cita atraso: maxOverdueDays não existe no contexto", () => {
    const text = mentorOpportunityText({
      opportunity: opportunity("revisao_vencendo", {
        evidence: [
          {
            field: "revisions.oldestScheduledDate",
            label: "Atraso",
            value: "9 dias de atraso",
          },
        ],
      }),
      data,
    })!;
    expect(extractNumbers(text)).not.toContain(9);
    // E o guard recusa o número solto, mesmo vindo da evidência do item.
    const invented = `${text} São 9 dias de atraso.`;
    expect(assertRecado(invented, ctx, "relatorio").ok).toBe(false);
  });

  it("nome de tópico com dígito sai do texto e entra a disciplina", () => {
    const text = mentorOpportunityText({
      opportunity: opportunity("revisao_vencendo", {
        topicName: "Lei 8.112/1990",
        disciplineName: "Raciocínio Lógico",
      }),
      data,
    })!;
    // O nome exato fica nas fontes e no botão; o texto fala pela disciplina.
    expect(text).not.toContain("Lei 8.112/1990");
    expect(text).toContain("Raciocínio Lógico");
    expect(extractNumbers(text)).toEqual([33, 12]);
    expect(assertRecado(text, ctx, "relatorio").ok).toBe(true);
  });

  it("disciplina com dígito cai para um número, sem silenciar", () => {
    const withDigit = {
      ...data,
      weakDisciplines: [
        { name: "Direito 1", accuracy: 40, questionsResolved: 9 },
      ],
    };
    const text = mentorOpportunityText({
      opportunity: opportunity("revisao_vencendo", {
        topicName: "Lei 8.112/1990",
        disciplineName: "Direito 1",
      }),
      data: withDigit,
    })!;
    expect(text).toContain("Direito 1");
    expect(extractNumbers(text).sort()).toEqual([1, 40]);
    expect(extractNumbers(text)).not.toContain(9);
    expect(assertRecado(text, { ...ctx, data: withDigit }, "relatorio").ok).toBe(
      true,
    );
  });

  it("nome fora do texto continua nas fontes do card", () => {
    const citations = mentorOpportunityCitations(
      opportunity("revisao_vencendo", {
        topicName: "Lei 8.112/1990",
        disciplineName: "Raciocínio Lógico",
      }),
    );
    expect(citations[0]).toEqual({
      field: "opportunity.topic",
      label: "Tópico",
      value: "Lei 8.112/1990",
    });
  });

  it("sem disciplina para assumir o texto, silencia com motivo próprio", () => {
    const result = mentorOpportunityTextResult({
      opportunity: opportunity("revisao_vencendo", {
        topicName: "Lei 8.112/1990",
        disciplineName: undefined,
      }),
      data,
    });
    expect(result.text).toBeNull();
    expect(result.reason).toBe("nome_topico_com_digito");
  });

  it("três números são recusados pelo guard", () => {
    const text = mentorOpportunityText({
      opportunity: opportunity("revisao_vencendo"),
      data,
    })!;
    const withThree = `${text} Seu acerto geral é 54%.`;
    const verdict = assertRecado(withThree, ctx, "relatorio");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe("muitos_numeros");
  });
});

describe("portões na hora de mostrar", () => {
  const record = {
    state: "prepared" as const,
    messageId: null,
    validUntil: new Date(now + 60_000).toISOString(),
  };
  const base = {
    enabled: true,
    record,
    decision: { action: "send" as const, reason: "new_opportunity" },
    now,
    daysToExam: 5,
    hour: 12,
    quietHours: { enabled: true, fromHour: 22, toHour: 7 },
    deliveredToday: 0,
    dailyCap: 3,
    cardDeliveredToday: false,
  };

  it("deixa passar quando tudo está limpo", () => {
    expect(mentorDeliverySkipReason(base)).toBeNull();
  });

  it("bloqueia flag, validade, prova, janela, teto e item já mostrado", () => {
    expect(mentorDeliverySkipReason({ ...base, enabled: false })).toBe(
      "preferences",
    );
    expect(
      mentorDeliverySkipReason({
        ...base,
        record: { ...record, validUntil: new Date(now).toISOString() },
      }),
    ).toBe("stale");
    expect(mentorDeliverySkipReason({ ...base, daysToExam: 0 })).toBe(
      "not_useful_now",
    );
    expect(mentorDeliverySkipReason({ ...base, hour: 23 })).toBe(
      "quiet_hours",
    );
    expect(
      mentorDeliverySkipReason({ ...base, cardDeliveredToday: true }),
    ).toBe("budget");
    expect(
      mentorDeliverySkipReason({ ...base, deliveredToday: 3 }),
    ).toBe("budget");
    expect(
      mentorDeliverySkipReason({
        ...base,
        record: { ...record, messageId: 7 },
      }),
    ).toBe("already_handled");
    expect(
      mentorDeliverySkipReason({
        ...base,
        decision: { action: "skip", reason: "low_confidence" },
      }),
    ).toBe("low_confidence");
  });
});

describe("24 h sem reação", () => {
  function row(id: number, offeredAt: string): MentorOpportunityRecord {
    return {
      id,
      userId: 1,
      key: `k-${id}`,
      kind: "revisao_vencendo",
      state: "offered",
      createdAt: offeredAt,
      validUntil: new Date(now + 86_400_000).toISOString(),
      urgency: 0.5,
      evidence: [],
      prepared: {
        type: "revisao",
        revisionIds: [1],
        count: 1,
        route: "/revisions",
      },
      messageId: 10 + id,
      offeredAt,
    };
  }

  it("marca ignored só depois de 24 h", () => {
    const old = row(1, new Date(now - MENTOR_OFFERED_IGNORE_MS - 1).toISOString());
    const fresh = row(2, new Date(now - MENTOR_OFFERED_IGNORE_MS + 60_000).toISOString());
    expect(mentorOfferedToIgnore([old, fresh], now)).toEqual([1]);
  });
});
