import { describe, expect, it } from "vitest";
import {
  allowedNumbersFromContext,
  assertIsSpecific,
  assertNumberUnits,
  assertRecado,
  buildTemplate,
  computeContextHash,
  countMentorNumbers,
  countQuestions,
  decideMentorDelivery,
  extractNumbers,
  findCliches,
  isRecentRepeat,
  mentorAnchors,
  mentorFactQuoteOk,
  mentorMentionsQueueTotal,
  mentorOpenedLikeLast,
  mentorTodayRecorte,
  spelledNumberValues,
  type MentorPolicyContext,
} from "@shared/mentorPolicy";
import { mentorIntentFallback } from "@shared/mentorWeek";
import { mentorFixtureCtx, mentorFixtureData } from "./mentorFixture";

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
  it("mesmo fato volta sem esperar: contextHash igual não cala", () => {
    // Sem cooldown/novidade-portão (ordem do dono): fingerprint é
    // registro/medição; nada ter mudado não silencia o recado.
    const ctx: MentorPolicyContext = { data: baseData };
    ctx.lastDeliveredContextHash = computeContextHash(ctx);
    const verdict = decideMentorDelivery(
      { text: "São 4 revisões hoje. Comece por Direito Administrativo, 58%." },
      ctx,
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.skipReason).toBeUndefined();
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

  it("texto de ciclo anterior repete; idêntico no mesmo ciclo dedup", () => {
    const text = "Sua meta é passar na PF.";
    const ctx: MentorPolicyContext = {
      data: {},
      facts: [{ kind: "goal", key: "target", value: "passar na PF" }],
      recentTexts: [text],
    };
    expect(isRecentRepeat(text, ctx.recentTexts!)).toBe(true);
    // Sem janela anti-repetição (ordem do dono): recentTexts não cala.
    const verdict = decideMentorDelivery({ text }, ctx);
    expect(verdict.action).toBe("deliver");
    // Só a rajada idêntica dentro do mesmo ciclo é deduplicada.
    const sameCycle = decideMentorDelivery(
      { text },
      { ...ctx, cycleTexts: [text] },
    );
    expect(sameCycle.action).toBe("silence");
    expect(sameCycle.skipReason).toBe("repetido_14d");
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

  it("teto explícito cala; sem teto, vários recados no mesmo dia", () => {
    const ctx: MentorPolicyContext = {
      data: baseData,
      dailyCap: 4,
      deliveredToday: 4,
    };
    expect(decideMentorDelivery(null, ctx).skipReason).toBe("teto_atingido");

    // Sem teto padrão (ordem do dono): 0/ausente é sem limite, mesmo com
    // muitos já entregues hoje.
    const capZero: MentorPolicyContext = {
      data: baseData,
      dailyCap: 0,
      deliveredToday: 30,
    };
    expect(decideMentorDelivery(null, capZero).action).toBe("deliver");
    expect(
      decideMentorDelivery(null, { data: baseData, deliveredToday: 30 })
        .action,
    ).toBe("deliver");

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

describe("mentorPolicy: formato relatorio x conversa", () => {
  const ctx = mentorFixtureCtx();

  it("sem formato declarado, o comportamento é o de hoje (relatório)", () => {
    const verdict = decideMentorDelivery(
      { text: "São 40 revisões hoje. Comece por Análise Combinatória." },
      ctx,
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("relatorio");
    expect(verdict.usedTemplate).toBe(false);
  });

  // CTO 6.10.13, R3: cobertura do total de fila fica aqui, sem a palavra
  // "hoje", porque este bloco é de roteamento de formato e a régua não tem
  // campo de janela temporal para julgar "hoje".
  it("total de fila sem recorte do dia cai para o template", () => {
    const verdict = decideMentorDelivery(
      { text: "Você tem 8970 revisões vencidas. Comece por elas." },
      ctx,
    );
    expect(verdict.usedTemplate).toBe(true);
    expect(verdict.text).not.toContain("8970");
  });

  it("template determinístico sempre sai como relatório", () => {
    const verdict = decideMentorDelivery(null, { ...ctx, formato: "conversa" });
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("relatorio");
    expect(verdict.usedTemplate).toBe(true);
  });

  it("aceita conversa com âncora de matéria e zero número", () => {
    const text =
      "Raciocínio Lógico está te derrubando. O que travou ali, a regra ou o tempo de prova?";
    const check = assertRecado(text, ctx, "conversa");
    expect(check.ok).toBe(true);

    const verdict = decideMentorDelivery(
      { text },
      { ...ctx, formato: "conversa" },
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("conversa");
    expect(verdict.kind).toBe("conversa");
  });

  it("aceita conversa com um número real do contexto", () => {
    // O caso do CTO fala em "10 minutos", mas 10 não existe na fixture
    // canônica (só 250 minutos); o número real equivalente é 12 questões.
    const text =
      "Terceiro dia fora e a fila não anda. Quer 12 questões de Raciocínio Lógico agora?";
    const verdict = decideMentorDelivery(
      { text },
      { ...ctx, formato: "conversa" },
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("conversa");
  });

  it("recusa conversa com dois números", () => {
    const check = assertRecado(
      "Você tem 12 questões em Raciocínio Lógico e 7 erros em Crase. Quer começar por elas?",
      ctx,
      "conversa",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("muitos_numeros");
  });

  it("recusa conversa sem âncora verificada", () => {
    const check = assertRecado(
      "Na semana passada você estudou pouco.",
      ctx,
      "conversa",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_ancora");
    expect(mentorAnchors("Na semana passada você estudou pouco.", ctx)).toEqual(
      [],
    );
  });

  it("conversa reprovada é rebaixada para relatório, não silenciada", () => {
    const verdict = decideMentorDelivery(
      { text: "Na semana passada você estudou pouco." },
      { ...ctx, formato: "conversa" },
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("relatorio");
    expect(verdict.usedTemplate).toBe(true);
  });

  it("casos do CTO: aceitos e silenciados, com motivo nomeado", () => {
    const cases: Array<{
      text: string;
      formato: "relatorio" | "conversa";
      ok: boolean;
      reason?: string;
    }> = [
      {
        text: "Raciocínio Lógico está te derrubando. O que travou ali, a regra ou o tempo de prova?",
        formato: "conversa",
        ok: true,
      },
      {
        text: "Terceiro dia fora e a fila não anda. Quer 12 questões de Raciocínio Lógico agora?",
        formato: "conversa",
        ok: true,
      },
      {
        text: "Na semana passada você estudou pouco.",
        formato: "relatorio",
        ok: false,
        reason: "sem_dado_verificavel",
      },
      {
        text: "Você acertou 87% em Crase.",
        formato: "relatorio",
        ok: false,
        reason: "sem_dado_verificavel",
      },
      {
        text: "Errou 7 de 9 em Crase, relaxa que a aprovação vem.",
        formato: "relatorio",
        ok: false,
        reason: "promessa",
      },
      {
        text: "Raciocínio Lógico 32% e Português 45%.",
        formato: "relatorio",
        ok: false,
        reason: "sem_dado_verificavel",
      },
      {
        text: "Você errou 7 questões em Interpretação de Texto.",
        formato: "conversa",
        ok: false,
        reason: "sem_ancora",
      },
      {
        text: "Foco total em Raciocínio Lógico.",
        formato: "relatorio",
        ok: false,
        reason: "cliche",
      },
      {
        text: "Quer começar por Crase? E depois Raciocínio Lógico?",
        formato: "conversa",
        ok: false,
        reason: "duas_perguntas",
      },
      {
        text: "Crase, 7 de 9. Semana que vem você fecha isso.",
        formato: "relatorio",
        ok: false,
        reason: "promessa",
      },
      {
        text: "Separamos três matérias para você.",
        formato: "relatorio",
        ok: false,
        reason: "sem_dado_verificavel",
      },
      {
        text: "Você disse que gosta de estudar de manhã cedo antes do trabalho. Quer começar por Crase?",
        formato: "conversa",
        ok: false,
        reason: "fato_colado",
      },
    ];

    for (const item of cases) {
      const check = assertRecado(item.text, ctx, item.formato);
      expect({ text: item.text, ok: check.ok }).toEqual({
        text: item.text,
        ok: item.ok,
      });
      if (!item.ok) {
        expect({ text: item.text, reason: check.reason }).toEqual({
          text: item.text,
          reason: item.reason,
        });
      }
    }
  });

  it("abertura repetida é medição, não derruba o recado", () => {
    const repeated = mentorFixtureCtx({
      recentTexts: ["Raciocínio Lógico está te derrubando. O que travou ali?"],
    });
    expect(
      mentorOpenedLikeLast(
        "Raciocínio Lógico está te derrubando de novo. Quer começar pelas questões?",
        repeated.recentTexts,
      ),
    ).toBe(true);
    // Anti-repetição temporal removida (ordem do dono): a abertura igual
    // continua detectável acima, mas não reprova o recado.
    const check = assertRecado(
      "Raciocínio Lógico está te derrubando de novo. Quer começar pelas questões?",
      repeated,
      "conversa",
    );
    expect(check.ok).toBe(true);
    expect(check.reason).not.toBe("repetido_14d");
  });

  it("âncora: número sozinho não conta", () => {
    expect(mentorAnchors("Seu acerto está em 32%.", ctx)).toEqual([]);
    expect(mentorAnchors("Crase continua voltando.", ctx)[0]?.kind).toBe(
      "topico",
    );
    expect(mentorAnchors("Faltam 5 dias para a prova.", ctx)[0]?.kind).toBe(
      "prazo",
    );
  });

  it("fato colado além de 6 palavras é recusado", () => {
    expect(
      mentorFactQuoteOk(
        "Você disse: gosta de estudar de manhã cedo antes do trabalho.",
        ctx,
      ),
    ).toBe(false);
    expect(
      mentorFactQuoteOk("Você prefere resolver questões antes de teoria.", ctx),
    ).toBe(true);
  });

  it("conta perguntas por marca de interrogação", () => {
    expect(countQuestions("Quer começar por Crase?")).toBe(1);
    expect(countQuestions("Quer Crase? E depois Lógica?")).toBe(2);
    expect(countQuestions("Comece por Crase.")).toBe(0);
  });
});

// ─── Segunda rodada: furos do QA ────────────────────────────────────────────

describe("mentorPolicy: fila gigante no template (B1/B9)", () => {
  const ctx = mentorFixtureCtx();

  it("template não cita 8970 e usa o recorte do dia", () => {
    const template = buildTemplate(ctx)!;
    expect(template.text).not.toContain("8970");
    expect(template.text).toContain("32%");
    expect(template.text).toContain("Análise Combinatória");
    expect(assertRecado(template.text, ctx, "relatorio").ok).toBe(true);
  });

  it("sem recorte do dia, o template não cita o total", () => {
    const semRecorte = mentorFixtureCtx({
      data: {
        pendingRevisions: 8970,
        weakDisciplines: [
          { name: "Raciocínio Lógico", accuracy: 32, questionsResolved: 12 },
        ],
        daysWithoutStudy: 3,
      },
    });
    const template = buildTemplate(semRecorte);
    expect(template?.text ?? "").not.toContain("8970");
    if (template) expect(assertRecado(template.text, semRecorte).ok).toBe(true);
  });

  it("sonda do QA: conversa com 2 números não entrega o template antigo", () => {
    const probe =
      "Você tem 32% em Raciocínio Lógico e 12 questões. Quer começar?";
    const verdict = decideMentorDelivery(
      { text: probe },
      { ...ctx, formato: "conversa" },
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.text).not.toContain("8970");
    expect(verdict.formato).toBe("relatorio");
    expect(verdict.usedTemplate).toBe(true);
  });

  it("fallback do assunto no formato pedido vence o template", () => {
    const conversa = mentorIntentFallback(
      "revisao_vencida",
      mentorFixtureData,
      "conversa",
    )!;
    const verdict = decideMentorDelivery(
      {
        text: "Você tem 32% em Raciocínio Lógico e 12 questões. Quer começar?",
      },
      {
        ...ctx,
        formato: "conversa",
        fallbacks: [{ text: conversa, formato: "conversa" }],
      },
    );
    expect(verdict.action).toBe("deliver");
    expect(verdict.formato).toBe("conversa");
    expect(verdict.text).toBe(conversa);
    expect(verdict.text).not.toContain("8970");
  });
});

describe("guardião: dígito dentro de nome do contexto", () => {
  const numericData = {
    pendingRevisions: 4,
    todayRevisions: [
      {
        discipline: "Direito Administrativo",
        topic: "Lei 8.112/1990",
        revisionNumber: 1,
      },
    ],
    weakDisciplines: [
      {
        name: "Direito Administrativo",
        accuracy: 58,
        questionsResolved: 20,
      },
    ],
    recentErrors: [],
    daysWithoutStudy: 3,
    daysToExam: 5,
  };
  const numericCtx: MentorPolicyContext = { data: numericData };
  const text =
    "As revisões de Lei 8.112/1990 estão abertas hoje. Direito Administrativo está em 58% de acerto em 20 questões. Comece por elas.";

  it("nome numérico do contexto não gasta o orçamento de 2 números", () => {
    const check = assertRecado(text, numericCtx, "relatorio");
    expect(check.ok).toBe(true);
    expect(check.reason).toBeUndefined();
  });

  it("número fora do contexto, no mesmo texto, continua barrado", () => {
    const check = assertRecado(
      "As revisões de Lei 8.112/1990 estão abertas hoje. 58% de acerto. Seu acerto geral é 70%.",
      numericCtx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(70);
  });

  it("orçamento continua 2: três números reais do dia barram", () => {
    const check = assertRecado(
      "58% de acerto em 20 questões. 3 dias sem estudar.",
      numericCtx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("muitos_numeros");
  });

  it("nome com dígito em minutesByDiscipline continua passando", () => {
    const check = assertIsSpecific("Direito 2, 40 minutos de estudo.", {
      data: {
        minutesByDiscipline: [{ name: "Direito 2", minutes: 40 }],
      },
    });
    expect(check.ok).toBe(true);
    expect(check.unknownNumbers).toEqual([]);
  });

  it("nome aninhado com dígito também é mascarado", () => {
    const ctx = {
      data: {
        todayRevisions: [
          {
            discipline: "Direito",
            topic: "Lei 8.112/1990",
            meta: { topic: "Artigo 5º" },
          },
        ],
      },
    } as unknown as MentorPolicyContext;
    const check = assertIsSpecific("Direito, Artigo 5º está aberto hoje.", ctx);
    expect(check.ok).toBe(true);
    expect(check.unknownNumbers).toEqual([]);
  });

  const todayCtx = (count: number): MentorPolicyContext => ({
    data: {
      todayRevisions: Array.from({ length: count }, () => ({
        discipline: "Direito",
        topic: "Lei 8.112/1990",
        revisionNumber: 1,
      })),
    },
  });

  it("a contagem de hoje não autoriza 'errou 8' sem falar de revisões", () => {
    const ctx = todayCtx(8);
    const check = assertIsSpecific("Você errou 8 hoje.", ctx);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(8);
    expect(assertRecado("Você errou 8 hoje.", ctx, "relatorio").ok).toBe(false);
  });

  it("a contagem de hoje autoriza 'São 8 revisões hoje'", () => {
    const ctx = todayCtx(8);
    expect(assertIsSpecific("São 8 revisões hoje.", ctx).ok).toBe(true);
    expect(assertRecado("São 8 revisões hoje.", ctx, "relatorio").ok).toBe(
      true,
    );
  });

  it("a contagem de hoje autoriza 'cabem 40 hoje'", () => {
    const ctx = todayCtx(40);
    expect(assertIsSpecific("cabem 40 hoje.", ctx).ok).toBe(true);
    expect(assertRecado("cabem 40 hoje.", ctx, "relatorio").ok).toBe(true);
  });

  it("nome numérico citado continua passando", () => {
    const check = assertIsSpecific(
      "As revisões de Lei 8.112/1990 estão abertas hoje.",
      numericCtx,
    );
    expect(check.ok).toBe(true);
    expect(check.reason).toBeUndefined();
  });

  it("número que é dado do aluno continua passando, inclusive na unidade", () => {
    expect(
      assertIsSpecific(
        "Você acertou 20 questões em Direito Administrativo.",
        numericCtx,
      ).ok,
    ).toBe(true);
    expect(assertNumberUnits("Você acertou 20 questões.", numericCtx)).toEqual(
      [],
    );
    expect(assertIsSpecific("Faz 3 dias sem estudar.", numericCtx).ok).toBe(
      true,
    );
  });

  it("os quatro campos falsos não autorizam 'errou 8'", () => {
    const text =
      "As revisões de Lei 8.112/1990 estão abertas hoje. Você errou 8 na última sessão.";
    const cases: MentorPolicyContext[] = [
      {
        data: {
          todayRevisions: [
            {
              discipline: "Direito",
              topic: "Lei 8.112/1990",
              revisionNumber: 8,
            },
          ],
        },
      },
      {
        data: {
          todayRevisions: [
            {
              discipline: "Direito",
              topic: "Lei 8.112/1990",
              revisionNumber: 1,
            },
          ],
          pendingRevisions: 8,
        },
      },
      {
        data: {
          todayRevisions: [
            {
              discipline: "Direito",
              topic: "Lei 8.112/1990",
              revisionNumber: 1,
            },
          ],
          daysWithoutStudy: 8,
        },
      },
      {
        data: {
          todayRevisions: [
            {
              discipline: "Direito",
              topic: "Lei 8.112/1990",
              revisionNumber: 1,
            },
          ],
          accuracy: 8,
        },
      },
    ];
    for (const ctx of cases) {
      const check = assertIsSpecific(text, ctx);
      expect(check.ok).toBe(false);
      expect(check.reason).toBe("sem_dado_verificavel");
      expect(check.unknownNumbers).toContain(8);
    }
  });

  it("fato só com dígito não cita nada, nem a si mesmo", () => {
    const ctx: MentorPolicyContext = {
      data: {},
      facts: [{ kind: "preference", key: "x", value: "8", confidence: 0.8 }],
    };
    const check = assertIsSpecific("Você errou 8 na última sessão.", ctx);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(8);
  });

  it("fato 'Lei 8' cita por palavra inteira; 'Lei 80' não", () => {
    const ctx: MentorPolicyContext = {
      data: {},
      facts: [
        { kind: "preference", key: "lei", value: "Lei 8", confidence: 0.8 },
      ],
    };
    expect(assertIsSpecific("A Lei 8 está aberta.", ctx).ok).toBe(true);
    expect(assertIsSpecific("A Lei 80 está aberta.", ctx).ok).toBe(false);
  });

  it("'entram' com 8 pessoas não cita a contagem de hoje", () => {
    const check = assertIsSpecific(
      "Hoje entram 8 pessoas na sala.",
      todayCtx(8),
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(8);
  });

  it("'entram' com disciplina do dia cita a contagem de hoje", () => {
    const ctx: MentorPolicyContext = {
      data: {
        todayRevisions: Array.from({ length: 40 }, () => ({
          discipline: "Análise Combinatória",
        })),
      },
    };
    expect(
      assertIsSpecific("Hoje entram 40 de Análise Combinatória.", ctx).ok,
    ).toBe(true);
  });

  it("fato citado autoriza número; fato não citado não autoriza", () => {
    const ctx: MentorPolicyContext = {
      data: {},
      facts: [
        {
          kind: "preference",
          key: "ritmo",
          value: "40 questões por dia",
          confidence: 0.8,
        },
      ],
    };
    expect(assertIsSpecific("Você disse 40 questões por dia.", ctx).ok).toBe(
      true,
    );
    expect(assertIsSpecific("Você disse 50 questões por dia.", ctx).ok).toBe(
      false,
    );
  });

  it("número 8 fora do nome não pode ser autorizado pelo nome do tópico", () => {
    const check = assertIsSpecific(
      "As revisões de Lei 8.112/1990 estão abertas hoje. Você errou 8 na última sessão.",
      numericCtx,
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(8);
  });

  it("‘Lei 8.112/1990 com 70%’ continua recusado", () => {
    const check = assertRecado(
      "Lei 8.112/1990 com 70% de acerto.",
      numericCtx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(70);
  });
});

describe("mentorPolicy: números e formato (B4/B5)", () => {
  const ctx = mentorFixtureCtx();

  it("conta número por extenso junto com dígito", () => {
    expect(countMentorNumbers("Três dias fora e 40 revisões.")).toBe(2);
    expect(countMentorNumbers("Quer começar por Crase?")).toBe(0);
  });

  it("conversa com um dígito e um número por extenso é reprovada", () => {
    const check = assertRecado(
      "Três dias fora e 40 revisões. Quer começar por Crase?",
      ctx,
      "conversa",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("muitos_numeros");
  });

  it("relatório tem teto de 2 números", () => {
    const check = assertRecado(
      "São 40 revisões hoje, 12 de Raciocínio Lógico. Você tem 32% em 12 questões.",
      ctx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("muitos_numeros");
  });

  it("relatório não termina em pergunta", () => {
    const check = assertRecado(
      "Você tem 40 revisões hoje. Comece por Raciocínio Lógico?",
      ctx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("pergunta_em_relatorio");
  });
});

describe("mentorPolicy: promessa por extenso (B6)", () => {
  const ctx = mentorFixtureCtx();

  it("barra prazo de aprendizado por extenso", () => {
    expect(
      assertRecado(
        "Raciocínio Lógico em duas semanas você domina. Quer começar?",
        ctx,
        "conversa",
      ).reason,
    ).toBe("promessa");
  });

  it("barra promessa de nota e de futuro", () => {
    expect(
      assertRecado(
        "Sua nota alta na prova vem com 40 revisões hoje.",
        ctx,
        "relatorio",
      ).reason,
    ).toBe("promessa");
    expect(
      assertRecado(
        "Com 40 revisões hoje você vai bem na prova. Comece por Crase.",
        ctx,
        "relatorio",
      ).reason,
    ).toBe("promessa");
  });
});

describe("mentorPolicy: fato colado e extenso solto (B7/B12)", () => {
  const ctx = mentorFixtureCtx();

  it("fato colado vale também em relatório", () => {
    const check = assertRecado(
      "Você gosta de estudar de manhã cedo antes do trabalho. São 40 revisões hoje.",
      ctx,
      "relatorio",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("fato_colado");
  });

  it("número por extenso solto não passa por existir em outro campo", () => {
    const check = assertRecado(
      "Raciocínio Lógico: três coisas para hoje. Quer ver?",
      ctx,
      "conversa",
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
  });

  it("erro por extenso com unidade é validado", () => {
    expect(
      assertRecado("Você errou três erros em Crase.", ctx, "relatorio").ok,
    ).toBe(false);
  });
});

describe("mentorPolicy: total da fila só com recorte (B1b)", () => {
  const ctx = mentorFixtureCtx();
  const ownerPhrase = "São 8970 revisões hoje. Comece por Raciocínio Lógico.";

  it("recusa a frase exata da queixa em relatório", () => {
    const verdict = assertRecado(ownerPhrase, ctx, "relatorio");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe("total_sem_recorte");
  });

  it("recusa a mesma frase em conversa", () => {
    const verdict = assertRecado(ownerPhrase, ctx, "conversa");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe("total_sem_recorte");
  });

  it("pega 8.970 com ponto de milhar", () => {
    const verdict = assertRecado(
      "São 8.970 revisões hoje. Comece por Raciocínio Lógico.",
      ctx,
      "relatorio",
    );
    expect(verdict.reason).toBe("total_sem_recorte");
  });

  it("pega o total por extenso", () => {
    const spelled =
      "São oito mil novecentos e setenta revisões hoje. Comece por Raciocínio Lógico.";
    expect(spelledNumberValues(spelled)).toContain(8970);
    expect(mentorMentionsQueueTotal(spelled, 8970)).toBe(true);
    expect(assertRecado(spelled, ctx, "relatorio").reason).toBe(
      "total_sem_recorte",
    );
  });

  it("aceita total com recorte real do dia (tópico)", () => {
    const text =
      "São 8970 revisões, mas hoje entram as de Análise Combinatória. Comece por elas.";
    expect(mentorTodayRecorte(text, ctx)).toBe(true);
    expect(assertRecado(text, ctx, "relatorio").ok).toBe(true);
  });

  it("aceita total com recorte de hoje nomeado", () => {
    const text = "São 8970 revisões hoje. Comece por Análise Combinatória.";
    expect(mentorTodayRecorte(text, ctx)).toBe(true);
    expect(assertRecado(text, ctx, "relatorio").ok).toBe(true);
  });

  it("aceita total com a contagem honesta de hoje", () => {
    const text = "São 8970 revisões e cabem 40 hoje. Comece pelas de hoje.";
    expect(mentorTodayRecorte(text, ctx)).toBe(true);
    const verdict = assertRecado(text, ctx, "relatorio");
    expect(verdict.ok).toBe(true);
  });

  it("a matemática honesta de 3 números passa no recorte e para no teto de 2", () => {
    const text =
      "8.970 não cabem em 5 dias, cabem umas 40 hoje. Comece pelas de hoje.";
    expect(mentorTodayRecorte(text, ctx)).toBe(true);
    expect(assertRecado(text, ctx, "relatorio").reason).toBe("muitos_numeros");
  });

  it("disfarce com disciplina fraca, acerto ou prova não conta", () => {
    expect(
      mentorTodayRecorte(
        "São 8970 revisões. Raciocínio Lógico está em 32% e a prova é em 5 dias.",
        ctx,
      ),
    ).toBe(false);
  });

  it("fila pequena continua citando o total", () => {
    const small = mentorFixtureCtx({
      data: { ...mentorFixtureData, pendingRevisions: 4 },
    });
    expect(
      assertRecado("São 4 revisões hoje. Comece por Raciocínio Lógico.", small)
        .ok,
    ).toBe(true);
  });
});

describe("mentorPolicy: promessa de prazo em dígito sem você (B6b)", () => {
  const ctx = mentorFixtureCtx();
  it("barra em N semanas isso vira rotina", () => {
    expect(
      assertRecado(
        "Em 3 semanas isso vira rotina. Quer começar por Crase?",
        ctx,
        "conversa",
      ).reason,
    ).toBe("promessa");
  });

  it("barra em N meses o acerto sobe", () => {
    expect(
      assertRecado(
        "Em 2 meses o acerto sobe. Quer começar por Crase?",
        ctx,
        "conversa",
      ).reason,
    ).toBe("promessa");
  });
});

describe("mentorPolicy: extenso legítimo sem unidade (B12b)", () => {
  const ctx = mentorFixtureCtx();

  it("faltam cinco fecha a frase e o 5 existe no contexto", () => {
    expect(
      assertRecado(
        "Raciocínio Lógico e faltam cinco. Quer começar agora?",
        ctx,
        "conversa",
      ).ok,
    ).toBe(true);
  });

  it("extenso solto inventado continua reprovando", () => {
    expect(
      assertRecado(
        "Raciocínio Lógico: três coisas para hoje. Quer ver?",
        ctx,
        "conversa",
      ).reason,
    ).toBe("sem_dado_verificavel");
  });
});

describe("guardião 6.10.13: R1 extenso sem unidade não cita redação", () => {
  it("'Ainda faltam seis.' não cita 6 redações", () => {
    const check = assertIsSpecific("Ainda faltam seis.", {
      data: { essays: 6 },
    });
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.citations.map((c) => c.field)).not.toContain("essays");
  });

  it("'Você entregou seis redações até agora.' cita, porque traz a unidade", () => {
    const check = assertIsSpecific("Você entregou seis redações até agora.", {
      data: { essays: 6 },
    });
    expect(check.ok).toBe(true);
    expect(check.citations.map((c) => c.field)).toContain("essays");
  });

  it("o card legitimo do QA continua passando", () => {
    const check = assertRecado(
      "São 6 redações entregues e faltam 6 dias. Comece pela próxima.",
      { data: { essays: 6, daysToExam: 6 } },
    );
    expect(check.ok).toBe(true);
  });

  it("'seis dias' por extenso continua citando os dias até a prova", () => {
    const check = assertIsSpecific("Faltam seis dias para a prova.", {
      data: { daysToExam: 6 },
    });
    expect(check.ok).toBe(true);
    expect(check.citations.map((c) => c.field)).toContain("daysToExam");
  });
});

describe("guardião 6.10.13: R2 acerto nu não cita a linha inteira", () => {
  const duasLinhas: MentorPolicyContext = {
    data: {
      weakDisciplines: [
        { name: "Atos", accuracy: 30, questionsResolved: 7 },
        { name: "Português", accuracy: 30, questionsResolved: 12 },
      ],
    },
  };

  it("30% nas duas linhas não autoriza as 12 questões da linha não citada", () => {
    const check = assertIsSpecific(
      "Atos está em 30% e são 12 questões no total.",
      duasLinhas,
    );
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(12);
  });

  it("as 7 questões da linha citada continuam autorizadas", () => {
    const check = assertIsSpecific(
      "Atos está em 30% e são 7 questões no total.",
      duasLinhas,
    );
    expect(check.ok).toBe(true);
  });
});

describe("guardião 6.10.13: R5 número de erro repetido entre linhas", () => {
  const colidindo: MentorPolicyContext = {
    data: {
      recentErrors: [
        { discipline: "Português", topic: "Crase", count: 12, total: 20 },
        { topic: "Atos", count: 12, total: 18 },
      ],
    },
  };

  it("sem nomear a linha, o 12 repetido não cita ninguém", () => {
    const check = assertIsSpecific("Você errou 12 erros.", colidindo);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("sem_dado_verificavel");
    expect(check.unknownNumbers).toContain(12);
  });

  it("nomear a linha libera o número repetido daquela linha", () => {
    const check = assertIsSpecific("Em Crase você errou 12 erros.", colidindo);
    expect(check.ok).toBe(true);
    expect(check.citations.map((c) => c.field)).toContain("recentErrors[0]");
  });

  it("sem colisão, 'errou 7 de 9' sem tópico continua valendo", () => {
    const check = assertIsSpecific("Você errou 7 de 9 na última sessão.", {
      data: { recentErrors: [{ topic: "Crase", count: 7, total: 9 }] },
    });
    expect(check.ok).toBe(true);
  });

  it("na entrega, colisão sem nome cai para o template", () => {
    const ctx: MentorPolicyContext = {
      data: { ...mentorFixtureData, recentErrors: colidindo.data.recentErrors },
      formato: "relatorio",
    };
    const verdict = decideMentorDelivery({ text: "Você errou 12 erros." }, ctx);
    expect(verdict.usedTemplate).toBe(true);
    expect(verdict.text).not.toBe("Você errou 12 erros.");
  });
});

describe("guardião 6.10.13: R6 número grande não fabrica citação", () => {
  const ctx: MentorPolicyContext = {
    data: {
      pendingRevisions: 8970,
      todayRevisions: Array.from({ length: 40 }, (_, index) => ({
        discipline: "Análise Combinatória",
        topic: "Análise Combinatória",
        revisionNumber: index + 1,
      })),
      recentErrors: [
        { discipline: "Português", topic: "Crase", count: 7, total: 9 },
      ],
    },
  };

  it("8970 não cita os 7 e 9 de Crase", () => {
    const check = assertIsSpecific(
      "Você tem 8970 revisões vencidas e hoje entram 40 de Análise Combinatória.",
      ctx,
    );
    expect(check.ok).toBe(true);
    expect(check.citations.map((c) => c.field)).not.toContain(
      "recentErrors[0].count",
    );
    expect(check.citations.map((c) => c.field)).not.toContain(
      "recentErrors[0].total",
    );
  });

  it("8970 em questões também não cita 7 nem 9", () => {
    const check = assertIsSpecific(
      "Você tem 8970 questões vencidas e hoje entram 40 de Análise Combinatória.",
      ctx,
    );
    expect(check.ok).toBe(false);
    expect(check.citations.map((c) => c.field)).not.toContain(
      "recentErrors[0].count",
    );
  });

  it("o número inteiro citado de verdade continua citando", () => {
    const semNome = assertIsSpecific("Você errou 7 de 9 na sessão.", ctx);
    expect(semNome.ok).toBe(true);
    expect(semNome.citations.map((c) => c.field)).toEqual(
      expect.arrayContaining([
        "recentErrors[0].count",
        "recentErrors[0].total",
      ]),
    );
    // Com nome, a linha inteira é citada e o número real segue valendo.
    const comNome = assertIsSpecific("Em Crase você errou 7 de 9.", ctx);
    expect(comNome.ok).toBe(true);
    expect(comNome.citations.map((c) => c.field)).toContain("recentErrors[0]");
  });

  it("8970 sozinho não abre o total de 20 de outra linha", () => {
    const duas: MentorPolicyContext = {
      data: {
        pendingRevisions: 8970,
        recentErrors: [
          { topic: "Crase", count: 20, total: 20 },
          { topic: "Atos", count: 7, total: 9 },
        ],
      },
    };
    const check = assertIsSpecific("Você tem 8970 revisões vencidas.", duas);
    expect(check.ok).toBe(true);
    expect(check.citations.map((c) => c.field)).toEqual(["pendingRevisions"]);
  });
});

describe("guardião 6.10.13: R6b milhar e decimal na extração", () => {
  it("ponto de milhar vira inteiro e vírgula vira decimal", () => {
    expect(extractNumbers("8.112")).toEqual([8112]);
    expect(extractNumbers("Lei 8.112/1990")).toEqual([8112, 1990]);
    expect(extractNumbers("1.234.567")).toEqual([1234567]);
    expect(extractNumbers("1.234,56")).toEqual([1234.56]);
    expect(extractNumbers("8,5")).toEqual([8.5]);
  });

  it("8.112 não cita o 8 de uma linha de erros", () => {
    const check = assertIsSpecific("Você tem 8.112 revisões vencidas.", {
      data: {
        pendingRevisions: 8112,
        recentErrors: [{ topic: "Crase", count: 8, total: 9 }],
      },
    });
    expect(check.citations.map((c) => c.field)).not.toContain(
      "recentErrors[0].count",
    );
    // Consequência conhecida do escopo travado: os needles de unidade são
    // literais ("8112 revis"), então "8.112 revisões" não cita o campo e a
    // frase cai com o número certo. Anotado para o QA decidir se é débito.
    expect(check.ok).toBe(false);
    expect(check.unknownNumbers).toEqual([8112]);
  });

  it("decimal 8,5 não cita o total 9 de outra linha", () => {
    const check = assertIsSpecific("Sua média foi 8,5 no simulado.", {
      data: {
        pendingRevisions: 8970,
        recentErrors: [{ topic: "Crase", count: 7, total: 9 }],
      },
    });
    expect(check.citations.map((c) => c.field)).not.toContain(
      "recentErrors[0].total",
    );
  });

  it("8.970 continua sendo o total da fila", () => {
    expect(mentorMentionsQueueTotal("São 8.970 revisões hoje.", 8970)).toBe(
      true,
    );
  });
});
