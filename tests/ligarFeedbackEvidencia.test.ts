/**
 * Ligar-48 — frente EVIDÊNCIA/FEEDBACK (B4 D2 D3 D4 D8 D9 E3 E5 E6).
 *
 * Integração sintética sobre os helpers reais exportados pela
 * QuestionSession (o chamador real) + asserções de fiação na página:
 * dado real da sessão entra, decisão/feedback visível sai, sem LLM novo.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  advanceMicroSessionRun,
  answerPracticeQuestion,
  buildEssayItemsFromCorrection,
  buildMicroSessionQuestions,
  buildSessionEvidence,
  buildSessionFeedbackBundle,
  cancelMicroSessionRun,
  extractQuestionExplanation,
  helpDepthVisibility,
  MICRO_SESSION_COMPLETIONS_KEY,
  microSessionStepRemainingSeconds,
  MicroSessionRunner,
  parseBrowser,
  readMicroSessionCompletions,
  readVariantAnswers,
  recordMicroSessionCompletion,
  reorderPracticeQuestion,
  startMicroSessionRun,
  VARIANT_ANSWERS_KEY,
  VariantQuestionRunner,
  topicBaseFromPerformance,
} from "@/pages/QuestionSession";
import {
  buildGraduatedHint,
  closeFeedback,
  contestFeedback,
  nextHintLevel,
} from "../shared/tutorFeedback";
import {
  decideEssayItem,
  decideTeachingEntry,
  exportEvidenceWithCost,
  measureRewrite,
  reviewChatEvidence,
} from "../shared/mentorEvidence";

const ALTERNATIVES = [
  { letter: "A", text: "prazo de trinta dias corridos" },
  { letter: "B", text: "prazo de quinze dias úteis" },
  { letter: "C", text: "prazo de cinco dias úteis" },
];

function wrongResult(index: number, extra: Record<string, unknown> = {}) {
  return {
    index,
    correct: false,
    errorOrigin: "theory" as const,
    confidence: "certeza" as const,
    correctAnswer: "B",
    userAnswer: "A",
    chosenAnswer: "A",
    alternatives: ALTERNATIVES,
    statement: "Qual é o prazo previsto para o recurso?",
    errorExplanation: "confundi dias corridos com dias úteis no prazo",
    assisted: false,
    tutorInterventions: [],
    ...extra,
  } as any;
}

describe("B4+D9+E3: profundidade, micro-sessão e feedback elaborado", () => {
  it("erro repetido com base fraca aprofunda para variante guiada", () => {
    const results = [wrongResult(0), wrongResult(1), wrongResult(2)];
    const bundle = buildSessionFeedbackBundle({
      result: results[2],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 30 },
      candidateCap: 2,
    })!;
    expect(bundle.helpDepth.profundidade).toBe("variante_guiada");
    expect(bundle.helpDepth.acoes).toContain("exemplo_contraste");
    expect(bundle.helpDepth.aumentaFrequencia).toBe(false);
    // E3 completo: todas as seções, ancorado no gabarito, lacuna declarada.
    expect(bundle.feedback.secoes.map((s) => s.kind)).toEqual([
      "por_que_certa",
      "por_que_marcada_atrai",
      "conceito",
      "proximo_passo",
    ]);
    expect(bundle.feedback.ancora.gabaritoLetra).toBe("B");
    expect(bundle.feedback.lacunas).toContain("explicacao_gabarito_ausente");
    // D9: micro-sessão com passos e minutos somando o total.
    expect(bundle.microSession.passos).toHaveLength(4);
    expect(
      bundle.microSession.passos.reduce((sum, p) => sum + p.minutos, 0),
    ).toBe(bundle.microSession.minutosTotal);
    expect(bundle.variantSpec.topico).toBe("Prazos processuais");
  });

  it("primeiro erro com base boa fica só na dica", () => {
    const results = [wrongResult(0, { confidence: "acho" })];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 20, accuracyPct: 85 },
      candidateCap: 2,
    })!;
    expect(bundle.helpDepth.profundidade).toBe("dica");
  });

  it("dica graduada sobe por nextHintLevel e nunca entrega", () => {
    expect(nextHintLevel(0, false)).toBe(1);
    expect(nextHintLevel(1, false)).toBe(2);
    expect(nextHintLevel(3, false)).toBe(3);
    expect(nextHintLevel(2, true)).toBe(0);
    for (const nivel of [1, 2, 3] as const) {
      const hint = buildGraduatedHint(
        {
          marcada: { letra: "A", texto: ALTERNATIVES[0].text },
          correta: { letra: "B", texto: ALTERNATIVES[1].text },
          topico: "Prazos processuais",
          podeRevelarResposta: false,
        },
        nivel,
      );
      expect(hint.entregaResposta).toBe(false);
      expect(hint.texto).not.toContain("alternativa B");
    }
  });
});

describe("D4: candidatos locais escolhidos pela rubrica, teto respeitado", () => {
  it("alto valor compara 3 candidatos locais e declara custo zero de LLM", () => {
    const results = [wrongResult(0), wrongResult(1)];
    const bundle = buildSessionFeedbackBundle({
      result: results[1],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 30 },
      candidateCap: 2,
    })!;
    expect(bundle.altoValor).toBe(true);
    expect(bundle.candidateTexts).toHaveLength(3);
    expect(bundle.candidateSelection.selecaoAplicada).toBe(true);
    expect(bundle.candidateSelection.notas).toHaveLength(3);
    const best = Math.max(
      ...bundle.candidateSelection.notas.map((nota) => nota.total),
    );
    expect(
      bundle.candidateSelection.notas[bundle.candidateSelection.indiceEscolhido]
        .total,
    ).toBe(best);
  });

  it("teto zero do aluno veta a comparação e fica o primeiro", () => {
    const results = [wrongResult(0), wrongResult(1)];
    const bundle = buildSessionFeedbackBundle({
      result: results[1],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 30 },
      candidateCap: 0,
    })!;
    expect(bundle.candidateSelection.selecaoAplicada).toBe(false);
    expect(bundle.candidateSelection.motivo).toBe("teto_de_chamadas_do_aluno");
    expect(bundle.candidateSelection.indiceEscolhido).toBe(0);
    expect(bundle.candidateSelection.chamadasExtras).toBe(0);
  });
});

describe("D2: contexto explícito de 14 campos + ablation", () => {
  it("campos reais presentes, ausentes declarados, ablation completa", () => {
    const results = [wrongResult(0), wrongResult(1)];
    const bundle = buildSessionFeedbackBundle({
      result: results[1],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 30 },
      candidateCap: 2,
    })!;
    expect(bundle.explicitContext.topic).toBe("Prazos processuais");
    expect(bundle.explicitContext.markedAlternative).toContain("A ");
    expect(bundle.explicitContext.correctAlternative).toContain("B ");
    expect(bundle.explicitContext.errorCause).toBe("theory");
    expect(bundle.explicitContext.history).toHaveLength(2);
    expect(
      bundle.contextCompleteness.present.length +
        bundle.contextCompleteness.missing.length,
    ).toBe(14);
    expect(bundle.ablation).toHaveLength(14);
    // Remover marcada/gabarito muda a decisão: o campo importa de fato.
    const marcada = bundle.ablation.find(
      (item) => item.field === "markedAlternative",
    )!;
    expect(marcada.changed).toBe(true);
    expect(bundle.contextDecision.basedOn).toContain("markedAlternative");
  });
});

describe("D3: evidência turno-resposta contestável, custo zero", () => {
  it("respostas da sessão viram hipótese revisável com 0 LLM", () => {
    const results = [
      wrongResult(0),
      { ...wrongResult(1), correct: true, chosenAnswer: "B" },
    ];
    const evidence = buildSessionEvidence({
      results,
      topicName: "Prazos processuais",
      subjectName: "Direito Processual",
      topicId: 42,
      createdAtIso: "2026-12-22T08:00:00.000Z",
    });
    expect(evidence).toHaveLength(2);
    expect(evidence[0].outcome).toBe("erro");
    expect(evidence[0].errorType).toBe("theory");
    expect(evidence[0].status).toBe("hipotese");
    expect(evidence[0].llmCalls).toBe(0);
    const reviewed = reviewChatEvidence(evidence[0], {
      status: "contestada",
      atIso: "2026-12-22T09:00:00.000Z",
    });
    expect(reviewed.status).toBe("contestada");
    expect(reviewed.reviewHistory).toHaveLength(1);
    // Revisão persistida vence a hipótese regenerada.
    const again = buildSessionEvidence({
      results,
      topicName: "Prazos processuais",
      topicId: 42,
      createdAtIso: "2026-12-22T10:00:00.000Z",
      reviewed: { [reviewed.id]: reviewed },
    });
    expect(again[0].status).toBe("contestada");
    expect(exportEvidenceWithCost(evidence).totalLlmCalls).toBe(0);
  });
});

describe("D8: fecha só com âncora visível e é contestável", () => {
  it("sem gabarito/rubrica visível não fecha; contestar reabre com motivo", () => {
    const results = [wrongResult(0)];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    const semAncora = closeFeedback(bundle.feedback, {
      gabaritoVisivel: false,
      rubricaVisivel: false,
    });
    expect(semAncora.fechou).toBe(false);
    expect(semAncora.feedback.estado).toBe("aberto");
    const fechado = closeFeedback(bundle.feedback, {
      gabaritoVisivel: true,
      rubricaVisivel: true,
    });
    expect(fechado.fechou).toBe(true);
    const contestado = contestFeedback(
      fechado.feedback,
      "o gabarito não explica o prazo em dias úteis",
    );
    expect(contestado.estado).toBe("contestado");
    expect(contestado.contestacao?.motivo).toContain("dias úteis");
    expect(contestado.contestavel).toBe(true);
  });
});

describe("E5: questão-primeiro conforme a base medida", () => {
  it("base vem da performance registrada; zerado ganha mini-explicação", () => {
    expect(
      topicBaseFromPerformance({ correctCount: 3, errorCount: 7 }),
    ).toEqual({ attempts: 10, accuracyPct: 30 });
    expect(topicBaseFromPerformance(null)).toBeNull();
    expect(
      topicBaseFromPerformance({ correctCount: 0, errorCount: 0 }),
    ).toBeNull();
    expect(decideTeachingEntry({ topic: "Crase", base: null }).entry).toBe(
      "mini_explicacao_primeiro",
    );
    expect(
      decideTeachingEntry({
        topic: "Crase",
        base: { attempts: 20, accuracyPct: 80 },
      }).entry,
    ).toBe("questao_primeiro");
  });
});

describe("E6: discursiva em itens + reescrita medida", () => {
  const essay = {
    id: 9,
    title: "Transparência pública",
    correction: {
      desvios: [
        {
          trecho_original: "o governo deve ser transparente sempre",
          description: "afirmação genérica sem fundamento",
          suggestion: "citar o princípio da publicidade e um exemplo concreto",
        },
      ],
      improvementPlan: ["fechar com proposta de intervenção detalhada"],
    },
  };

  it("correção real vira itens pendentes decidíveis um a um", () => {
    const items = buildEssayItemsFromCorrection(essay);
    expect(items).toHaveLength(2);
    expect(items[0].status).toBe("pendente");
    expect(items[0].excerpt).toContain("transparente");
    expect(decideEssayItem(items[0], "aprovado").status).toBe("aprovado");
    expect(decideEssayItem(items[1], "contestado").status).toBe("contestado");
    expect(buildEssayItemsFromCorrection({ id: 1 })).toEqual([]);
  });

  it("reescrita é medida contra a ação sugerida, sem nota inventada", () => {
    const [item] = buildEssayItemsFromCorrection(essay);
    const measurement = measureRewrite({
      item,
      before: item.excerpt,
      after:
        "pelo princípio da publicidade, o governo deve publicar contratos e gastos",
    });
    expect(measurement.changed).toBe(true);
    expect(measurement.adoptedTerms).toContain("publicidade");
    expect(measurement.text).toContain("termos da ação sugerida");
    const same = measureRewrite({
      item,
      before: item.excerpt,
      after: item.excerpt,
    });
    expect(same.changed).toBe(false);
  });
});

describe("B4: profundidade governa a ajuda oferecida (sem freio)", () => {
  it("dica: só dica graduada de imediato; completo/candidato atrás do expandir", () => {
    const results = [wrongResult(0, { confidence: "acho" })];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 20, accuracyPct: 85 },
      candidateCap: 2,
    })!;
    expect(bundle.helpDepth.profundidade).toBe("dica");
    expect(bundle.visibility).toEqual({
      mostraDica: true,
      mostraVariante: false,
      mostraCompleto: false,
      mostraContraste: false,
      mostraCandidato: false,
    });
    // Sem freio: um toque do aluno abre tudo.
    expect(helpDepthVisibility("dica", true)).toEqual({
      mostraDica: true,
      mostraVariante: true,
      mostraCompleto: true,
      mostraContraste: true,
      mostraCandidato: true,
    });
  });

  it("dica_e_variante soma a variante; completo continua atrás do expandir", () => {
    const results = [wrongResult(0), wrongResult(1)];
    const bundle = buildSessionFeedbackBundle({
      result: results[1],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 20, accuracyPct: 85 },
      candidateCap: 2,
    })!;
    expect(bundle.helpDepth.profundidade).toBe("dica_e_variante");
    expect(bundle.visibility.mostraDica).toBe(true);
    expect(bundle.visibility.mostraVariante).toBe(true);
    expect(bundle.visibility.mostraCompleto).toBe(false);
    expect(bundle.visibility.mostraCandidato).toBe(false);
    expect(helpDepthVisibility("dica_e_variante", true).mostraCompleto).toBe(
      true,
    );
  });

  it("variante_guiada abre completo + contraste + candidato de imediato", () => {
    const results = [wrongResult(0), wrongResult(1), wrongResult(2)];
    const bundle = buildSessionFeedbackBundle({
      result: results[2],
      results,
      topicName: "Prazos processuais",
      topicBase: { attempts: 10, accuracyPct: 30 },
      candidateCap: 2,
    })!;
    expect(bundle.helpDepth.profundidade).toBe("variante_guiada");
    expect(bundle.visibility).toEqual({
      mostraDica: true,
      mostraVariante: true,
      mostraCompleto: true,
      mostraContraste: true,
      mostraCandidato: true,
    });
  });
});

describe("E3: explicação real da questão alimenta o feedback", () => {
  const RESOLUCAO =
    "o prazo do recurso é de quinze dias úteis porque a contagem exclui fins de semana e feriados";
  const RACIONAL =
    "trinta dias corridos é o prazo de outro recurso, e a semelhança dos números confunde";

  it("resolução + racional na questão: seções ancoradas, sem lacuna", () => {
    const result = wrongResult(0, {
      resolution: RESOLUCAO,
      distractorRationale: RACIONAL,
    });
    const bundle = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    expect(bundle.explicacaoGabarito).toBe(RESOLUCAO);
    expect(bundle.atracaoDistrator).toBe(RACIONAL);
    expect(bundle.feedback.lacunas).toEqual([]);
    expect(
      bundle.feedback.secoes.find((s) => s.kind === "por_que_certa")?.texto,
    ).toContain(RESOLUCAO);
    expect(
      bundle.feedback.secoes.find((s) => s.kind === "por_que_marcada_atrai")
        ?.texto,
    ).toContain(RACIONAL);
  });

  it("questão salva no caderno (resolution importada) preenche a lacuna", () => {
    const result = wrongResult(0);
    const bundle = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
      savedQuestion: { questionId: "#123", resolution: RESOLUCAO },
    })!;
    expect(bundle.explicacaoGabarito).toBe(RESOLUCAO);
    expect(bundle.feedback.lacunas).not.toContain(
      "explicacao_gabarito_ausente",
    );
    // Racional do distrator não existe na fonte: lacuna continua declarada.
    expect(bundle.feedback.lacunas).toContain("atracao_distrator_ausente");
  });

  it("auto-explicação do aluno nunca vira explicação do gabarito", () => {
    expect(
      extractQuestionExplanation({
        errorExplanation: "confundi dias corridos com dias úteis",
        explanation: "frase do aluno salva no caderno",
      }),
    ).toEqual({ explicacaoGabarito: null, atracaoDistrator: null });
    expect(
      extractQuestionExplanation({ officialExplanation: RESOLUCAO }),
    ).toEqual({ explicacaoGabarito: RESOLUCAO, atracaoDistrator: null });
  });

  it("paste com Resolução do Professor: parser guarda e não polui alternativa", () => {
    const parsed = parseBrowser(
      [
        "#3872741 CEBRASPE - 2024 - Analista",
        "Qual é o prazo previsto para o recurso?",
        "A",
        "prazo de trinta dias corridos",
        "B",
        "prazo de quinze dias úteis",
        "Você selecionou: A",
        "Gabarito: B",
        "Resolução do Professor",
        RESOLUCAO,
        "Comentários da Comunidade",
        "achei essa questão difícil",
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.q.resolution).toBe(RESOLUCAO);
    expect(parsed.q.alternatives).toEqual([
      { letter: "A", text: "prazo de trinta dias corridos" },
      { letter: "B", text: "prazo de quinze dias úteis" },
    ]);
    // E o dado colado entra no pacote da correção sem null fixo.
    const result = wrongResult(0, { resolution: parsed.q.resolution });
    const bundle = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    expect(bundle.explicacaoGabarito).toBe(RESOLUCAO);
  });
});

describe("D9: micro-sessão executável (iniciar, timer, concluir, cancelar)", () => {
  function bundleMicro() {
    const result = wrongResult(0);
    return buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!.microSession;
  }

  it("máquina de passos: avança com contagem, conclui no último, cancela", () => {
    const session = bundleMicro();
    const t0 = 1_700_000_000_000;
    let run = startMicroSessionRun(t0);
    expect(run.status).toBe("em_andamento");
    expect(run.passoAtual).toBe(0);
    // Timer do passo: minutos do passo menos o decorrido.
    expect(microSessionStepRemainingSeconds(session, run, t0 + 30_000)).toBe(
      session.passos[0].minutos * 60 - 30,
    );
    for (let i = 0; i < session.passos.length; i++) {
      run = advanceMicroSessionRun(run, session, t0 + (i + 1) * 60_000);
    }
    expect(run.status).toBe("concluida");
    expect(run.segundosPorPasso).toHaveLength(session.passos.length);
    expect(run.concluidaEm).toBe(t0 + session.passos.length * 60_000);
    // Concluída não avança nem cancela depois.
    expect(advanceMicroSessionRun(run, session, t0 + 999_000)).toBe(run);
    expect(cancelMicroSessionRun(run, t0 + 999_000)).toBe(run);

    const cancelada = cancelMicroSessionRun(
      startMicroSessionRun(t0),
      t0 + 5_000,
    );
    expect(cancelada.status).toBe("cancelada");
    expect(cancelada.canceladaEm).toBe(t0 + 5_000);
  });

  it("conclusão persiste local por chave, sem apagar as demais", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    recordMicroSessionCompletion(
      "topico-1-q1-A-B",
      {
        concluidaEm: "2026-12-22T12:00:00.000Z",
        topico: "Prazos processuais",
        passos: 4,
        minutosTotal: 10,
        segundosTotal: 240,
      },
      storage,
    );
    recordMicroSessionCompletion(
      "topico-1-q2-A-B",
      {
        concluidaEm: "2026-12-22T12:10:00.000Z",
        topico: "Prazos processuais",
        passos: 4,
        minutosTotal: 10,
        segundosTotal: 180,
      },
      storage,
    );
    const all = readMicroSessionCompletions(storage);
    expect(Object.keys(all)).toHaveLength(2);
    expect(all["topico-1-q1-A-B"].segundosTotal).toBe(240);
    expect(store.has(MICRO_SESSION_COMPLETIONS_KEY)).toBe(true);
  });

  it("componente na correção: iniciar → passos → concluir registra; cancelar não registra", () => {
    window.localStorage.removeItem(MICRO_SESSION_COMPLETIONS_KEY);
    const session = bundleMicro();
    const { unmount } = render(
      createElement(MicroSessionRunner, {
        session,
        completionKey: "teste-q1-A-B",
        testId: "micro-session-0",
      }),
    );
    fireEvent.click(screen.getByTestId("micro-session-0-start"));
    expect(screen.getByTestId("micro-session-0-timer").textContent).toContain(
      `Passo 1 de ${session.passos.length}`,
    );
    for (let i = 0; i < session.passos.length; i++) {
      fireEvent.click(screen.getByTestId("micro-session-0-advance"));
    }
    expect(
      screen.getByTestId("micro-session-0-completion").textContent,
    ).toContain("concluída em");
    const persisted = JSON.parse(
      window.localStorage.getItem(MICRO_SESSION_COMPLETIONS_KEY) ?? "{}",
    );
    expect(persisted["teste-q1-A-B"].topico).toBe("Prazos processuais");
    expect(persisted["teste-q1-A-B"].passos).toBe(session.passos.length);
    unmount();

    // Cancelar: visível, e nenhuma conclusão nova é registrada.
    render(
      createElement(MicroSessionRunner, {
        session,
        completionKey: "teste-q2-A-B",
        testId: "micro-session-1",
      }),
    );
    fireEvent.click(screen.getByTestId("micro-session-1-start"));
    fireEvent.click(screen.getByTestId("micro-session-1-cancel"));
    expect(
      screen.getByTestId("micro-session-1-cancelled").textContent,
    ).toContain("cancelada");
    const after = JSON.parse(
      window.localStorage.getItem(MICRO_SESSION_COMPLETIONS_KEY) ?? "{}",
    );
    expect(after["teste-q2-A-B"]).toBeUndefined();
    window.localStorage.removeItem(MICRO_SESSION_COMPLETIONS_KEY);
  });
});

describe("D9/B4 conteúdo real: questão do tópico e variante respondíveis", () => {
  const OTHER = {
    statement: "Qual é o prazo para apresentar a contestação?",
    alternatives: [
      { letter: "A", text: "cinco dias" },
      { letter: "B", text: "dez dias" },
      { letter: "C", text: "quinze dias úteis" },
    ],
    correctAnswer: "C",
  };

  it("variante é outra questão real do bloco; passo da dica reordena a do erro", () => {
    const results = [
      wrongResult(0),
      wrongResult(1, { ...OTHER, correct: true, chosenAnswer: "C" }),
    ];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    expect(bundle.microQuestions.variante?.statement).toBe(OTHER.statement);
    expect(bundle.microQuestions.variante?.source).toBe("sessao");
    expect(bundle.microQuestions.variante?.correctAnswer).toBe("C");
    // B4: a mesma questão real, não lista de critérios.
    expect(bundle.variantQuestion).toBe(bundle.microQuestions.variante);
    const dica = bundle.microQuestions.questaoTopico!;
    expect(dica.source).toBe("reordenada");
    expect(dica.statement).toBe(results[0].statement);
    expect(dica.alternatives.map((a) => a.text)).not.toEqual(
      ALTERNATIVES.map((a) => a.text),
    );
    // Gabarito remapeado aponta para o mesmo texto certo.
    expect(
      dica.alternatives.find((a) => a.letter === dica.correctAnswer)?.text,
    ).toBe("prazo de quinze dias úteis");
  });

  it("sem outra no bloco, variante vem do caderno do tópico (banco local)", () => {
    const result = wrongResult(0, { questionId: "#111" });
    const questions = buildMicroSessionQuestions({
      result,
      results: [result],
      savedQuestions: [
        // A própria questão salva não conta como "outra".
        {
          questionId: "#111",
          statement: result.statement,
          alternatives: ALTERNATIVES,
          correctAnswer: "B",
        },
        { questionId: "#222", ...OTHER },
        {
          questionId: "#333",
          statement: "Qual é o prazo dos embargos de declaração?",
          alternatives: [
            { letter: "A", text: "cinco dias úteis" },
            { letter: "B", text: "quinze dias úteis" },
          ],
          correctAnswer: "A",
        },
        // Sem gabarito entre as alternativas: inutilizável, fora do pool.
        {
          statement: "Questão quebrada?",
          alternatives: ALTERNATIVES,
          correctAnswer: "Z",
        },
      ],
    });
    expect(questions.variante?.source).toBe("caderno");
    expect(questions.variante?.statement).toBe(OTHER.statement);
    expect(questions.questaoTopico?.source).toBe("caderno");
    expect(questions.questaoTopico?.statement).toContain("embargos");
  });

  it("sem outra questão em lugar nenhum: mesma reordenada, rotações distintas", () => {
    const result = wrongResult(0);
    const { questaoTopico, variante } = buildMicroSessionQuestions({
      result,
      results: [result],
      savedQuestions: [],
    });
    for (const question of [questaoTopico!, variante!]) {
      expect(question.source).toBe("reordenada");
      expect(question.statement).toBe(result.statement);
      expect(
        question.alternatives.find((a) => a.letter === question.correctAnswer)
          ?.text,
      ).toBe("prazo de quinze dias úteis");
    }
    expect(questaoTopico!.alternatives.map((a) => a.text)).not.toEqual(
      variante!.alternatives.map((a) => a.text),
    );
    // Reordenar preserva o acerto pelo texto, não pela letra antiga.
    const reordenada = reorderPracticeQuestion(variante!, 1);
    expect(
      answerPracticeQuestion(reordenada, reordenada.correctAnswer).acertou,
    ).toBe(true);
  });

  it("micro-sessão: responde questão do tópico e variante; conclusão persiste acerto/erro", () => {
    window.localStorage.removeItem(MICRO_SESSION_COMPLETIONS_KEY);
    const results = [
      wrongResult(0),
      wrongResult(1, { ...OTHER, correct: true, chosenAnswer: "C" }),
    ];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    const { container } = render(
      createElement(MicroSessionRunner, {
        session: bundle.microSession,
        questions: bundle.microQuestions,
        completionKey: "teste-conteudo-real",
        testId: "micro-real",
      }),
    );
    fireEvent.click(screen.getByTestId("micro-real-start"));
    // Passo 1 (recuperação): avança livre.
    fireEvent.click(screen.getByTestId("micro-real-advance"));
    // Passo 2 (questão do tópico): questão real visível, gabarito oculto,
    // concluir bloqueado até responder.
    const dica = bundle.microQuestions.questaoTopico!;
    expect(screen.getByTestId("micro-real-question-1-statement").textContent).toBe(
      dica.statement,
    );
    expect(container.textContent).not.toContain(`gabarito ${dica.correctAnswer}`);
    expect(
      (screen.getByTestId("micro-real-advance") as HTMLButtonElement).disabled,
    ).toBe(true);
    const errada = dica.alternatives.find(
      (a) => a.letter !== dica.correctAnswer,
    )!.letter;
    fireEvent.click(screen.getByTestId(`micro-real-question-1-alt-${errada}`));
    fireEvent.click(screen.getByTestId("micro-real-question-1-answer"));
    expect(screen.getByTestId("micro-real-question-1-result").textContent).toContain(
      `Errou — você marcou ${errada}; gabarito ${dica.correctAnswer}`,
    );
    expect(
      (screen.getByTestId("micro-real-advance") as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(screen.getByTestId("micro-real-advance"));
    // Passo 3 (variante): outra questão real do bloco, gabarito oculto.
    expect(screen.getByTestId("micro-real-question-2-statement").textContent).toBe(
      OTHER.statement,
    );
    expect(container.textContent).not.toContain("gabarito C");
    fireEvent.click(screen.getByTestId("micro-real-question-2-alt-C"));
    fireEvent.click(screen.getByTestId("micro-real-question-2-answer"));
    expect(screen.getByTestId("micro-real-question-2-result").textContent).toContain(
      "Acertou",
    );
    fireEvent.click(screen.getByTestId("micro-real-advance"));
    // Passo 4 (fechamento): conclui e persiste as duas respostas.
    fireEvent.click(screen.getByTestId("micro-real-advance"));
    const completionText =
      screen.getByTestId("micro-real-completion").textContent ?? "";
    expect(completionText).toContain("questão do tópico: errou");
    expect(completionText).toContain("variante: acertou");
    const persisted = JSON.parse(
      window.localStorage.getItem(MICRO_SESSION_COMPLETIONS_KEY) ?? "{}",
    )["teste-conteudo-real"];
    expect(persisted.acertos).toBe(1);
    expect(persisted.erros).toBe(1);
    expect(persisted.respostas).toEqual([
      expect.objectContaining({
        kind: "dica_graduada",
        escolhida: errada,
        gabarito: dica.correctAnswer,
        acertou: false,
      }),
      expect.objectContaining({
        kind: "variante",
        escolhida: "C",
        gabarito: "C",
        acertou: true,
        source: "sessao",
      }),
    ]);
    window.localStorage.removeItem(MICRO_SESSION_COMPLETIONS_KEY);
  });

  it("B4: variante respondível registra resposta; gabarito só depois", () => {
    window.localStorage.removeItem(VARIANT_ANSWERS_KEY);
    const results = [
      wrongResult(0),
      wrongResult(1, { ...OTHER, correct: true, chosenAnswer: "C" }),
    ];
    const bundle = buildSessionFeedbackBundle({
      result: results[0],
      results,
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    const { container, unmount } = render(
      createElement(VariantQuestionRunner, {
        question: bundle.variantQuestion,
        answerKey: "teste-variante-b4",
        testId: "variant-b4",
      }),
    );
    expect(screen.getByTestId("variant-b4-question-statement").textContent).toBe(
      OTHER.statement,
    );
    expect(container.textContent).not.toContain("gabarito C");
    expect(container.textContent).not.toContain("critério");
    fireEvent.click(screen.getByTestId("variant-b4-question-alt-A"));
    fireEvent.click(screen.getByTestId("variant-b4-question-answer"));
    expect(screen.getByTestId("variant-b4-saved").textContent).toContain(
      "Errou a variante — você marcou A; gabarito C",
    );
    expect(readVariantAnswers()["teste-variante-b4"]).toEqual(
      expect.objectContaining({ escolhida: "A", gabarito: "C", acertou: false }),
    );
    unmount();
    // Reabrir mostra a resposta registrada, sem pedir de novo.
    render(
      createElement(VariantQuestionRunner, {
        question: bundle.variantQuestion,
        answerKey: "teste-variante-b4",
        testId: "variant-b4",
      }),
    );
    expect(screen.getByTestId("variant-b4-saved").textContent).toContain("Errou");
    window.localStorage.removeItem(VARIANT_ANSWERS_KEY);
  });

  it("advanceMicroSessionRun registra a resposta do passo", () => {
    const result = wrongResult(0);
    const bundle = buildSessionFeedbackBundle({
      result,
      results: [result],
      topicName: "Prazos processuais",
      topicBase: null,
      candidateCap: 2,
    })!;
    const t0 = 1_700_000_000_000;
    let run = startMicroSessionRun(t0);
    run = advanceMicroSessionRun(run, bundle.microSession, t0 + 60_000);
    const dica = bundle.microQuestions.questaoTopico!;
    run = advanceMicroSessionRun(
      run,
      bundle.microSession,
      t0 + 120_000,
      answerPracticeQuestion(dica, dica.correctAnswer),
    );
    expect(run.respostas).toEqual([
      expect.objectContaining({ passo: 1, kind: "dica_graduada", acertou: true }),
    ]);
  });
});

describe("fiação na QuestionSession (chamador real + visível)", () => {
  const page = readFileSync(
    path.join(process.cwd(), "client/src/pages/QuestionSession.tsx"),
    "utf8",
  );

  it("cada item tem chamador e superfície visível na página", () => {
    for (const marker of [
      "buildSessionFeedbackBundle", // B4 D2 D4 D9 E3 no caminho da correção
      "help-depth-",
      "candidate-selection-",
      "candidate-cap",
      "explicit-context-",
      "ablateAllContextFields",
      "buildSessionEvidence", // D3
      "session-evidence",
      "reviewChatEvidence",
      "closeFeedback", // D8
      "contestFeedback",
      "feedback-state-",
      "nextHintLevel", // D9
      "buildMicroSession",
      "decideTeachingEntry", // E5
      "teaching-entry",
      "mini-explicacao",
      "buildEssayItemsFromCorrection", // E6
      "essay-action-items",
      "measureRewrite",
      "decideEssayItem",
      "soe_feedback_state_v1", // persistência D8
      "soe_session_evidence_v1", // persistência D3
      // Persistência E6 pelo store compartilhado (RMW por item nas duas
      // superfícies); a chave em si vive no store, não mais na página.
      "updateEssayItemDecision",
      "updateEssayRewrite",
      // B4 governa a oferta + expandir sem freio.
      "helpDepthVisibility",
      "feedback-expand-",
      "Ver explicação completa",
      "feedback-complete-",
      "mostraCandidato",
      // D9 executável visível na correção.
      "MicroSessionRunner",
      "micro-session-",
      // D9/B4 conteúdo real: questão respondível, não critérios.
      "buildMicroSessionQuestions",
      "microQuestions",
      "savedQuestions",
      "VariantQuestionRunner",
      "variant-question-",
      "soe_variant_answers_v1",
      "soe_micro_session_completions_v1",
      // E3 dado real (colado ou salvo no caderno), sem null fixo.
      "extractQuestionExplanation",
      "savedQuestionFor",
      "resolution: parsed?.resolution",
    ]) {
      expect(page).toContain(marker);
    }
    expect(page).not.toContain("criterioAceite.join");
    expect(page).not.toContain("explicacaoGabarito: null");
    expect(page).not.toContain("atracaoDistrator: null");
    const essayStore = readFileSync(
      path.join(process.cwd(), "client/src/lib/essayItemStore.ts"),
      "utf8",
    );
    expect(essayStore).toContain("soe_essay_item_decisions_v1");
    expect(essayStore).toContain("soe_essay_rewrites_v1");
    // Nenhum modelo alto nem nome vetado visível nesta frente.
    expect(page).not.toMatch(/sonnet|opus/i);
  });
});
