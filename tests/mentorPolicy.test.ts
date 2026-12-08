import { describe, expect, it } from "vitest";
import {
  allowedNumbersFromContext,
  assertIsSpecific,
  buildTemplate,
  computeContextHash,
  decideMentorDelivery,
  extractNumbers,
  findCliches,
  isRecentRepeat,
  type MentorPolicyContext,
} from "@shared/mentorPolicy";

const baseData = {
  pendingRevisions: 4,
  weakDisciplines: [
    {
      name: "Direito Administrativo",
      accuracy: 58,
      questionsResolved: 20,
    },
  ],
  recentErrors: [{ topic: "Negações de proposições", count: 3, total: 5 }],
};

describe("mentorPolicy: especificidade do recado", () => {
  it("rejeita frase sem dado do aluno", () => {
    const ctx: MentorPolicyContext = { data: {} };
    const result = assertIsSpecific(
      "Mantenha a calma e siga em frente nos estudos.",
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("sem_dado_verificavel");
  });

  it("aceita recado que cita revisão e disciplina com percentual", () => {
    const ctx: MentorPolicyContext = { data: baseData };
    const result = assertIsSpecific(
      "São 4 revisões hoje. Comece por Direito Administrativo, 58% de acerto.",
      ctx,
    );
    expect(result.ok).toBe(true);
    expect(result.evidence.length).toBeGreaterThanOrEqual(2);
    expect(result.citations.map((c) => c.field)).toContain("pendingRevisions");
  });

  it("descarta recado que inventa número fora do contexto", () => {
    const ctx: MentorPolicyContext = { data: baseData };
    const result = assertIsSpecific(
      "Você acertou 87% das questões na semana passada.",
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("sem_dado_verificavel");
    expect(result.unknownNumbers).toContain(87);
  });

  it("filtra clichê, mas deixa passar nome próprio do aluno", () => {
    expect(
      findCliches("Mantenha o foco e a disciplina nos estudos.", { data: {} }),
    ).not.toHaveLength(0);
    expect(
      findCliches("Sua disciplina Técnica de Estudo está fraca.", {
        data: {
          weakDisciplines: [{ name: "Técnica de Estudo", accuracy: 40 }],
        },
      }),
    ).toEqual(["disciplina"]);
    expect(
      findCliches("Você vai bem em Foco Total, 80% de acerto.", {
        data: { weakDisciplines: [{ name: "Foco Total", accuracy: 80 }] },
      }),
    ).toHaveLength(0);
  });

  it("conta números do texto e libera só os que existem no contexto", () => {
    const ctx: MentorPolicyContext = { data: baseData, dailyCap: 4 };
    expect(extractNumbers("58% em 4 revisões, 2 hoje")).toEqual([58, 4, 2]);
    const allowed = allowedNumbersFromContext(ctx);
    expect(allowed.has(58)).toBe(true);
    expect(allowed.has(4)).toBe(true);
    expect(allowed.has(87)).toBe(false);
  });
});

describe("mentorPolicy: número inventado que coincide com a data", () => {
  // 08/12/2026, meio-dia local: dia 8, mês 12. A prova é em 21 dias.
  const ctx: MentorPolicyContext = {
    now: new Date(2026, 11, 8, 12, 0, 0).getTime(),
    data: {
      pendingRevisions: 4,
      daysToExam: 21,
      weakDisciplines: [
        { name: "Direito Administrativo", accuracy: 58, questionsResolved: 20 },
      ],
    },
    dailyCap: 4,
  };

  it("rejeita 'faltam 8 dias' no dia 8 do mês", () => {
    const result = assertIsSpecific(
      "Faltam 8 dias para a prova de Direito Administrativo.",
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("sem_dado_verificavel");
    expect(result.unknownNumbers).toContain(8);
  });

  it("rejeita '12 questões' no mês 12", () => {
    const result = assertIsSpecific(
      "Você resolveu 12 questões de Direito Administrativo hoje.",
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.unknownNumbers).toContain(12);
  });

  it("o ano corrente também não é desculpa", () => {
    const result = assertIsSpecific(
      "Faltam 2026 questões para fechar Direito Administrativo.",
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.unknownNumbers).toContain(2026);
  });

  it("o número real do contexto continua passando", () => {
    const result = assertIsSpecific(
      "A prova de Direito Administrativo é em 21 dias e há 4 revisões hoje.",
      ctx,
    );
    expect(result.ok).toBe(true);
    expect(result.unknownNumbers).toEqual([]);
  });

  it("id do contexto não autoriza número no texto", () => {
    const withId: MentorPolicyContext = {
      ...ctx,
      // `topicId` não existe no tipo do contexto real: o teste simula um
      // chamador futuro que acrescente id, que é o risco a blindar.
      data: { ...ctx.data, topicId: 777, disciplineId: 888 } as any,
    };
    const result = assertIsSpecific(
      "Você errou 777 questões de Direito Administrativo.",
      withId,
    );
    expect(result.ok).toBe(false);
    expect(result.unknownNumbers).toContain(777);
    expect(allowedNumbersFromContext(withId).has(777)).toBe(false);
  });
});

describe("mentorPolicy: decisão de entrega", () => {
  it("silencia quando nada mudou (mesmo contextHash)", () => {
    const ctx: MentorPolicyContext = { data: baseData };
    ctx.lastDeliveredContextHash = computeContextHash(ctx);
    const verdict = decideMentorDelivery(
      { text: "São 4 revisões hoje. Comece por Direito Administrativo, 58%." },
      ctx,
    );
    expect(verdict.action).toBe("silence");
    expect(verdict.skipReason).toBe("sem_novidade");
  });

  it("entrega quando o contexto mudou", () => {
    const ctx: MentorPolicyContext = { data: baseData };
    ctx.lastDeliveredContextHash = computeContextHash({
      data: { ...baseData, pendingRevisions: 3 },
    });
    const verdict = decideMentorDelivery(
      { text: "São 4 revisões hoje. Comece por Direito Administrativo, 58%." },
      ctx,
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.usedTemplate).toBe(false);
  });

  it("bloqueia o mesmo texto repetido em 14 dias", () => {
    const text = "Sua meta é passar na PF.";
    const ctx: MentorPolicyContext = {
      data: {},
      facts: [{ kind: "goal", key: "target", value: "passar na PF" }],
      recentTexts: [text],
    };
    expect(isRecentRepeat(text, ctx.recentTexts!)).toBe(true);
    const verdict = decideMentorDelivery({ text }, ctx);
    expect(verdict.action).toBe("silence");
    expect(verdict.skipReason).toBe("repetido_14d");
  });

  it("texto genérico reprovado pelo guard cai no template com dado real", () => {
    const ctx: MentorPolicyContext = { data: baseData };
    const verdict = decideMentorDelivery(
      { text: "Você acertou 87% das questões, parabéns pelo foco!" },
      ctx,
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.usedTemplate).toBe(true);
    expect(verdict.text).toContain("4");
    expect(verdict.text).toContain("Direito Administrativo");
  });

  it("sem dado nenhum o recado vira silêncio, nunca frase genérica", () => {
    const ctx: MentorPolicyContext = { data: {} };
    const verdict = decideMentorDelivery(
      { text: "Não desista, você consegue!" },
      ctx,
    );
    expect(verdict.action).toBe("silence");
    expect(verdict.text).toBeUndefined();
    expect(["cliche", "sem_dado_verificavel"]).toContain(verdict.skipReason);
  });

  it("respeita o teto diário e recusa teto fora da faixa", () => {
    const ctx: MentorPolicyContext = {
      data: baseData,
      dailyCap: 4,
      deliveredToday: 4,
    };
    expect(decideMentorDelivery(null, ctx).skipReason).toBe("teto_atingido");

    const capZero: MentorPolicyContext = {
      data: baseData,
      dailyCap: 0,
      deliveredToday: 1,
    };
    expect(decideMentorDelivery(null, capZero).skipReason).toBe(
      "teto_atingido",
    );

    const capped: MentorPolicyContext = {
      data: baseData,
      dailyCap: 20,
      deliveredToday: 5,
    };
    expect(decideMentorDelivery(null, capped).action).toBe("deliver");
  });

  it("não existe janela de horário: 3h da manhã entrega igual a 15h", () => {
    const deMadrugada = new Date(2026, 6, 2, 3, 0, 0).getTime();
    const deTarde = new Date(2026, 6, 2, 15, 0, 0).getTime();
    const madrugada = decideMentorDelivery(null, {
      data: baseData,
      now: deMadrugada,
    });
    const tarde = decideMentorDelivery(null, { data: baseData, now: deTarde });

    expect(madrugada.action).toBe("deliver");
    expect(tarde.action).toBe("deliver");
    expect(madrugada.skipReason).toBeUndefined();
    expect(madrugada.text).toBe(tarde.text);
  });

  it("template sempre cita dado verificável", () => {
    const shapes: MentorPolicyContext[] = [
      { data: baseData },
      { data: { recentErrors: [{ topic: "Atos", count: 5, total: 8 }] } },
      { data: { daysWithoutStudy: 4, pendingRevisions: 2 } },
      { data: { accuracy: 62, questionsResolved: 30 } },
      { data: { daysToExam: 12 } },
    ];
    for (const ctx of shapes) {
      const template = buildTemplate(ctx);
      expect(template).not.toBeNull();
      const check = assertIsSpecific(template!.text, ctx);
      expect(check.ok).toBe(true);
    }
  });

  it("sem histórico nenhum não inventa recado", () => {
    expect(buildTemplate({ data: {} })).toBeNull();
  });
});

describe("guard: as três frestas do QA (6.10.2)", () => {
  test("1 e 2 inventados não passam mais", () => {
    const ctx = { data: { daysWithoutStudy: 21, pendingRevisions: 3 } };

    // Era a fresta: "1" e "2" estavam sempre liberados.
    expect(assertIsSpecific("Faltam 2 dias para a prova.", ctx).ok).toBe(false);
    expect(assertIsSpecific("Falta 1 dia para a prova.", ctx).ok).toBe(false);
    expect(
      assertIsSpecific("Faltam 2 dias para a prova.", ctx).unknownNumbers,
    ).toContain(2);

    // Número real continua passando, inclusive 1 e 2 quando o dado é esse.
    expect(assertIsSpecific("Você está 21 dias sem estudar.", ctx).ok).toBe(
      true,
    );
    expect(assertIsSpecific("São 3 revisões vencidas hoje.", ctx).ok).toBe(
      true,
    );
    expect(
      assertIsSpecific("São 2 revisões vencidas hoje.", {
        data: { pendingRevisions: 2, daysWithoutStudy: 9 },
      }).ok,
    ).toBe(true);
  });

  test("número escrito por extenso é lido (inclusive centena e mil)", () => {
    const ctx = { data: { questionsResolved: 45 } };

    expect(
      assertIsSpecific("Você já resolveu oitocentas questões.", ctx).ok,
    ).toBe(false);
    expect(assertIsSpecific("Você já resolveu duas questões.", ctx).ok).toBe(
      false,
    );
    expect(
      assertIsSpecific("Você já resolveu mil questões no app.", ctx).ok,
    ).toBe(false);
    // O número real, por extenso, continua valendo.
    expect(
      assertIsSpecific("Faz dois dias sem estudar.", {
        data: { daysWithoutStudy: 2 },
      }).ok,
    ).toBe(true);
  });

  test("número real no campo trocado não passa", () => {
    // 5 existe no contexto (dias), mas não é o acerto: antes passava.
    const ctx = { data: { daysWithoutStudy: 5, accuracy: 40 } };

    expect(assertIsSpecific("Seu acerto está em 5% hoje.", ctx).ok).toBe(false);
    expect(assertIsSpecific("Faz 5 dias sem estudar.", ctx).ok).toBe(true);
    expect(assertIsSpecific("Seu acerto está em 40%.", ctx).ok).toBe(true);
  });

  test("número de um campo na unidade de outro também cai", () => {
    const ctx = {
      data: {
        pendingRevisions: 3,
        minutesByDiscipline: [{ name: "Atos", minutes: 40 }],
      },
    };

    // 40 existe, mas em minutos; "40 revisões" não existe.
    expect(assertIsSpecific("Você tem 40 revisões vencidas.", ctx).ok).toBe(
      false,
    );
    expect(assertIsSpecific("Você estudou 40 minutos de Atos.", ctx).ok).toBe(
      true,
    );
    expect(assertIsSpecific("São 3 revisões vencidas hoje.", ctx).ok).toBe(
      true,
    );
  });

  test("caso do parecer: faltam 2 dias com 21 reais é rejeitado", () => {
    const ctx = { data: { daysToExam: 21, pendingRevisions: 4 } };

    const check = assertIsSpecific("Faltam 2 dias para a prova.", ctx);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");

    expect(assertIsSpecific("Faltam 21 dias para a prova.", ctx).ok).toBe(true);
  });
});
