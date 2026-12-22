import { describe, expect, it } from "vitest";
import {
  CANDIDATE_SELECTION_COST,
  buildElaboratedFeedback,
  buildGraduatedHint,
  buildMicroSession,
  buildVariantSpec,
  closeFeedback,
  contestFeedback,
  estimateCandidateExtraCalls,
  nextHintLevel,
  planHelpDepth,
  postErrorActions,
  selectFeedbackCandidate,
  type ElaboratedFeedbackInput,
} from "../shared/tutorFeedback";
import type { TutorRubricContext } from "../shared/mentorRubric";

// Fixtures sintéticas: nenhum dado real de aluno.
const input: ElaboratedFeedbackInput = {
  enunciado: "Sobre prescrição e decadência, assinale a correta.",
  marcada: {
    letra: "A",
    texto: "A prescrição extingue o direito potestativo em cinco anos",
  },
  correta: {
    letra: "B",
    texto: "A prescrição extingue a pretensão nascida da violação do direito",
  },
  explicacaoGabarito:
    "o objeto extinto pela prescrição é a pretensão, não o direito em si",
  atracaoDistrator:
    "troca o objeto extinto e mistura o efeito típico da decadência",
  conceito: "prescrição atinge a pretensão; decadência, o direito potestativo",
  topico: "prescrição e decadência",
  podeRevelarResposta: true,
};

describe("E3 — feedback elaborado ancorado em gabarito", () => {
  it("explica por que a certa é certa e por que a marcada atrai, das fontes", () => {
    const feedback = buildElaboratedFeedback(input);
    const certa = feedback.secoes.find((s) => s.kind === "por_que_certa");
    const marcada = feedback.secoes.find(
      (s) => s.kind === "por_que_marcada_atrai",
    );
    expect(certa?.fonte).toBe("gabarito");
    expect(certa?.texto).toContain(input.explicacaoGabarito as string);
    expect(certa?.texto).toContain("alternativa B");
    expect(marcada?.fonte).toBe("distrator");
    expect(marcada?.texto).toContain(input.atracaoDistrator as string);
    expect(feedback.lacunas).toEqual([]);
    expect(feedback.ancora.gabaritoLetra).toBe("B");
    expect(feedback.contestavel).toBe(true);
  });

  it("sem explicação/racional registrados, declara lacuna e não inventa", () => {
    const feedback = buildElaboratedFeedback({
      ...input,
      explicacaoGabarito: null,
      atracaoDistrator: null,
    });
    expect(feedback.lacunas).toContain("explicacao_gabarito_ausente");
    expect(feedback.lacunas).toContain("atracao_distrator_ausente");
    for (const secao of feedback.secoes) {
      if (
        secao.kind === "por_que_certa" ||
        secao.kind === "por_que_marcada_atrai"
      ) {
        expect(secao.fonte).toBe("lacuna");
      }
      // Nada do racional ausente pode aparecer fabricado.
      expect(secao.texto).not.toContain("mistura o efeito típico");
      expect(secao.texto).not.toContain("não o direito em si");
    }
  });

  it("antes de poder revelar, a certa não aparece no feedback", () => {
    const feedback = buildElaboratedFeedback({
      ...input,
      podeRevelarResposta: false,
    });
    expect(feedback.ancora.gabaritoLetra).toBeNull();
    expect(feedback.secoes.some((s) => s.kind === "por_que_certa")).toBe(false);
    const textoTodo = feedback.secoes.map((s) => s.texto).join(" ");
    expect(textoTodo).not.toMatch(/alternativa B/);
  });
});

describe("D8 — fecha só contra âncora visível e é contestável", () => {
  it("sem gabarito nem rubrica visíveis, não fecha", () => {
    const feedback = buildElaboratedFeedback(input);
    const resultado = closeFeedback(feedback, {
      gabaritoVisivel: false,
      rubricaVisivel: false,
    });
    expect(resultado.fechou).toBe(false);
    expect(resultado.feedback.estado).toBe("aberto");
    expect(resultado.motivo).toBe("sem_ancora_visivel");
  });

  it("com âncora visível fecha; contestar reabre preservando o motivo", () => {
    const feedback = buildElaboratedFeedback(input);
    const fechado = closeFeedback(feedback, {
      gabaritoVisivel: true,
      rubricaVisivel: false,
    });
    expect(fechado.fechou).toBe(true);
    expect(fechado.feedback.estado).toBe("fechado");
    const contestado = contestFeedback(
      fechado.feedback,
      "a explicação não bate com o comentário da questão",
    );
    expect(contestado.estado).toBe("contestado");
    expect(contestado.contestacao?.motivo).toContain("não bate");
    expect(contestado.secoes).toEqual(feedback.secoes);
    expect(contestado.contestavel).toBe(true);
  });
});

describe("D9 — dica graduada antes da solução + micro-sessão", () => {
  it("nenhum nível da dica nomeia a alternativa certa", () => {
    for (const nivel of [1, 2, 3] as const) {
      const dica = buildGraduatedHint(input, nivel);
      expect(dica.entregaResposta).toBe(false);
      expect(dica.texto).not.toMatch(/alternativa B|letra B|correta é/i);
      expect(dica.texto.length).toBeGreaterThan(20);
    }
    expect(buildGraduatedHint(input, 1).proximoNivel).toBe(2);
    expect(buildGraduatedHint(input, 3).proximoNivel).toBeNull();
  });

  it("níveis são distintos: conceito, contraste com a marcada, eliminação", () => {
    const n1 = buildGraduatedHint(input, 1).texto;
    const n2 = buildGraduatedHint(input, 2).texto;
    const n3 = buildGraduatedHint(input, 3).texto;
    expect(new Set([n1, n2, n3]).size).toBe(3);
    expect(n2).toContain(input.marcada.texto);
    expect(n3).toContain(input.explicacaoGabarito as string);
  });

  it("escada de dica sobe por tentativa e zera no acerto", () => {
    expect(nextHintLevel(0, false)).toBe(1);
    expect(nextHintLevel(1, false)).toBe(2);
    expect(nextHintLevel(3, false)).toBe(3);
    expect(nextHintLevel(2, true)).toBe(0);
  });

  it("micro-sessão soma os minutos e cobre recuperar→variante→fechar", () => {
    const sessao = buildMicroSession({
      topico: "prescrição e decadência",
      conceito: input.conceito,
      minutosTotal: 10,
    });
    expect(sessao.passos.map((p) => p.kind)).toEqual([
      "recuperacao",
      "dica_graduada",
      "variante",
      "fechamento",
    ]);
    expect(sessao.minutosTotal).toBe(
      sessao.passos.reduce((sum, p) => sum + p.minutos, 0),
    );
    expect(sessao.minutosTotal).toBeGreaterThanOrEqual(9);
    expect(sessao.minutosTotal).toBeLessThanOrEqual(11);
  });
});

describe("B4 — profundidade da ajuda, não frequência", () => {
  it("escala dica → dica+variante → variante guiada sem aumentar frequência", () => {
    const planos = [
      planHelpDepth({ tentativas: 1 }),
      planHelpDepth({ tentativas: 2 }),
      planHelpDepth({ tentativas: 4 }),
      planHelpDepth({ tentativas: 1, errosSeguidosNoTopico: 3 }),
      planHelpDepth({ tentativas: 1, dominioTopico: 0.2 }),
    ];
    expect(planos[0].profundidade).toBe("dica");
    expect(planos[1].profundidade).toBe("dica_e_variante");
    expect(planos[1].acoes).toContain("variante");
    expect(planos[2].profundidade).toBe("variante_guiada");
    expect(planos[3].profundidade).toBe("variante_guiada");
    expect(planos[4].profundidade).toBe("dica_e_variante");
    for (const plano of planos) {
      expect(plano.aumentaFrequencia).toBe(false);
    }
  });

  it("variante é especificação com critério, não questão inventada", () => {
    const spec = buildVariantSpec({
      topico: "prescrição e decadência",
      conceito: input.conceito,
      marcadaTexto: input.marcada.texto,
    });
    expect(spec.tipo).toBe("variante");
    expect(spec.criterioAceite.length).toBeGreaterThanOrEqual(3);
    expect(spec.criterioAceite.join(" ")).toContain("gabarito");
  });
});

describe("E7 — ação primária pós-erro sem prompt persuasivo", () => {
  it("ordena tentar_de_novo/dica/caderno pelo estado, uma primária só", () => {
    expect(postErrorActions({ tentativas: 1 })[0].id).toBe("tentar_de_novo");
    expect(postErrorActions({ tentativas: 2 })[0].id).toBe("dica");
    expect(postErrorActions({ tentativas: 3 })[0].id).toBe("caderno");
    for (const tentativas of [1, 2, 3, 5]) {
      const acoes = postErrorActions({ tentativas });
      expect(acoes.map((a) => a.id).sort()).toEqual([
        "caderno",
        "dica",
        "tentar_de_novo",
      ]);
      expect(acoes.filter((a) => a.primaria)).toHaveLength(1);
    }
  });

  it("rótulos são planos: sem urgência, culpa ou promessa", () => {
    const rotulos = [1, 2, 3]
      .flatMap((tentativas) => postErrorActions({ tentativas }))
      .map((a) => a.label)
      .join(" ");
    expect(rotulos).not.toMatch(
      /urgente|não perca|vergonha|desista|agora ou nunca|você precisa|garant/i,
    );
  });
});

describe("D4 — candidatos por rubrica só em alto valor, custo declarado", () => {
  const contexto: TutorRubricContext = {
    erro: "confundiu prescrição com decadência e marcou prazo de cinco anos contando da ciência do fato",
    gabarito: "B",
    explicacaoGabarito: input.explicacaoGabarito,
    alternativaMarcada: input.marcada.texto,
    topico: input.topico,
    podeRevelarResposta: false,
  };
  const generico = "Você errou. Estude mais o assunto e tente outra vez.";
  const entregando =
    "A resposta correta é a alternativa B: prescrição extingue a pretensão.";
  const bom =
    "Você confundiu prescrição com decadência ao marcar que ela extingue o " +
    "direito potestativo. Repare: quando você troca o objeto extinto, o " +
    "prazo muda de sentido. Prescrição atinge a pretensão da violação do " +
    "direito, enquanto decadência atinge o próprio direito potestativo. " +
    "Compare os dois e tente de novo: qual objeto a prescrição extingue?";

  it("alto valor: rubrica escolhe o melhor e o que entrega perde (D5)", () => {
    const selecao = selectFeedbackCandidate(
      [generico, entregando, bom],
      contexto,
      { altoValor: true },
    );
    expect(selecao.selecaoAplicada).toBe(true);
    expect(selecao.indiceEscolhido).toBe(2);
    expect(selecao.notas).toHaveLength(3);
    expect(selecao.notas[1].entregaResposta.penalidade).toBeGreaterThan(0);
    expect(selecao.chamadasExtras).toBe(2);
  });

  it("valor comum: fica o primeiro, sem custo extra nem rubrica", () => {
    const selecao = selectFeedbackCandidate([generico, bom], contexto, {
      altoValor: false,
    });
    expect(selecao.selecaoAplicada).toBe(false);
    expect(selecao.indiceEscolhido).toBe(0);
    expect(selecao.chamadasExtras).toBe(0);
    expect(selecao.notas).toEqual([]);
  });

  it("teto de chamadas extras do aluno veta a seleção", () => {
    const selecao = selectFeedbackCandidate([generico, bom], contexto, {
      altoValor: true,
      tetoChamadasExtras: 0,
    });
    expect(selecao.selecaoAplicada).toBe(false);
    expect(selecao.motivo).toBe("teto_de_chamadas_do_aluno");
    expect(selecao.chamadasExtras).toBe(0);
  });

  it("custo declarado: N−1 chamadas extras, rubrica local sem LLM", () => {
    expect(CANDIDATE_SELECTION_COST.rubricLlmCalls).toBe(0);
    expect(CANDIDATE_SELECTION_COST.maxCandidates).toBe(3);
    expect(estimateCandidateExtraCalls(3, true)).toBe(2);
    expect(estimateCandidateExtraCalls(2, true)).toBe(1);
    expect(estimateCandidateExtraCalls(3, false)).toBe(0);
    expect(() =>
      selectFeedbackCandidate([bom, bom, bom, bom], contexto, {
        altoValor: true,
      }),
    ).toThrow(RangeError);
    expect(() =>
      selectFeedbackCandidate([], contexto, { altoValor: true }),
    ).toThrow(RangeError);
  });
});
