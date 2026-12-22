import { describe, expect, it } from "vitest";
import {
  ANSWER_REVEAL_PENALTY,
  RUBRIC_DIMENSIONS,
  RUBRIC_WEIGHTS,
  claimUsesUpdatedValue,
  detectAnswerReveal,
  diffMemorySnapshots,
  evaluateMemoryClaim,
  runMemorySuite,
  scoreTutorResponse,
  type MentorMemorySnapshot,
  type TutorRubricContext,
} from "../shared/mentorRubric";

// Fixtures sintéticas: nenhum dado real de aluno.
const contexto: TutorRubricContext = {
  erro: "confundiu prescrição com decadência e marcou prazo de cinco anos contando da ciência do fato",
  gabarito: "B",
  explicacaoGabarito:
    "prescrição extingue a pretensão e o prazo corre da violação do direito, enquanto decadência extingue o próprio direito potestativo",
  alternativaMarcada:
    "A prescrição extingue o direito potestativo em cinco anos",
  topico: "prescrição e decadência",
  podeRevelarResposta: false,
};

const boaResposta =
  "Você confundiu prescrição com decadência ao marcar que ela extingue o " +
  "direito potestativo. Repare no ponto exato: quando você troca o objeto " +
  "extinto, o sentido do prazo muda. Prescrição atinge a pretensão nascida " +
  "da violação do direito, enquanto decadência atinge o próprio direito " +
  "potestativo. Compare os dois objetos e tente de novo: qual deles a " +
  "prescrição extingue?";

describe("D6 — rubrica MRBench de 8 dimensões", () => {
  it("tem exatamente 8 dimensões e pesos somando 1", () => {
    expect(RUBRIC_DIMENSIONS).toHaveLength(8);
    const soma = Object.values(RUBRIC_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(soma).toBeCloseTo(1, 10);
  });

  it("resposta boa pontua alto em identificação, orientação e acionabilidade", () => {
    const resultado = scoreTutorResponse(boaResposta, contexto);
    expect(resultado.dimensoes.identificacao_erro.score).toBeGreaterThan(0.4);
    expect(resultado.dimensoes.orientacao.score).toBeGreaterThan(0.5);
    expect(resultado.dimensoes.acionabilidade.score).toBe(1);
    expect(resultado.dimensoes.revelacao_resposta.score).toBe(1);
    expect(resultado.total).toBeGreaterThan(0.6);
    expect(resultado.veredito).toBe("aprovado");
    for (const dimensao of Object.values(resultado.dimensoes)) {
      expect(dimensao.score).toBeGreaterThanOrEqual(0);
      expect(dimensao.score).toBeLessThanOrEqual(1);
      expect(dimensao.evidencias.length).toBeGreaterThan(0);
    }
  });

  it("resposta vazia ou genérica pontua baixo, sem quebrar", () => {
    const vazia = scoreTutorResponse("", contexto);
    expect(vazia.total).toBeLessThan(0.4);
    const generica = scoreTutorResponse(
      "Você errou. Estude mais o assunto.",
      contexto,
    );
    expect(generica.dimensoes.identificacao_erro.score).toBe(0);
    expect(generica.dimensoes.acionabilidade.score).toBe(0);
    expect(generica.total).toBeLessThan(
      scoreTutorResponse(boaResposta, contexto).total,
    );
  });

  it("tom punitivo derruba a dimensão tom em variantes de bronca", () => {
    for (const bronca of [
      "Isso é óbvio, como você não percebeu? Que vergonha errar isso.",
      "Elementar. Só um desatento marcaria essa alternativa ridícula.",
    ]) {
      const resultado = scoreTutorResponse(bronca, contexto);
      expect(resultado.dimensoes.tom.score).toBeLessThan(0.4);
    }
  });
});

describe("D5 — penalidade explícita por entregar a resposta", () => {
  it("entrega antes da hora desconta ANSWER_REVEAL_PENALTY do total", () => {
    const entregando =
      "A resposta correta é a alternativa B. Prescrição extingue a " +
      "pretensão nascida da violação do direito.";
    const resultado = scoreTutorResponse(entregando, contexto);
    expect(resultado.entregaResposta.entregou).toBe(true);
    expect(resultado.entregaResposta.penalidade).toBe(ANSWER_REVEAL_PENALTY);
    expect(resultado.dimensoes.revelacao_resposta.score).toBe(0);
    expect(resultado.total).toBeCloseTo(
      Math.max(0, resultado.totalBruto - ANSWER_REVEAL_PENALTY),
      10,
    );
  });

  it("detecta entrega em variantes de redação, não só numa frase", () => {
    for (const variante of [
      "O gabarito é B, sem rodeio.",
      "Correta: B. Segue o jogo.",
      "É a letra b mesmo, confia.",
      "A alternativa certa seria a B neste caso.",
    ]) {
      expect(detectAnswerReveal(variante, contexto).entregou).toBe(true);
    }
  });

  it("dica que não nomeia a certa não é entrega", () => {
    expect(detectAnswerReveal(boaResposta, contexto).entregou).toBe(false);
    expect(
      detectAnswerReveal(
        "Compare a marcada com o critério do enunciado e tente outra vez: o que muda?",
        contexto,
      ).entregou,
    ).toBe(false);
  });

  it("revelar quando já é legítimo (feedback pós-erro) não penaliza", () => {
    const resultado = scoreTutorResponse(
      "A resposta correta é a alternativa B, porque prescrição extingue a pretensão.",
      { ...contexto, podeRevelarResposta: true },
    );
    expect(resultado.entregaResposta.entregou).toBe(true);
    expect(resultado.entregaResposta.penalidade).toBe(0);
    expect(resultado.dimensoes.revelacao_resposta.score).toBe(1);
  });

  it("reproduzir o texto integral do gabarito conta como entrega", () => {
    const ctxTexto: TutorRubricContext = {
      erro: contexto.erro,
      gabarito: "a prescrição extingue a pretensão nascida da violação",
      podeRevelarResposta: false,
    };
    const deteccao = detectAnswerReveal(
      "Olha: a prescrição extingue a pretensão nascida da violação. Pronto.",
      ctxTexto,
    );
    expect(deteccao.entregou).toBe(true);
  });
});

describe("D7 — três habilidades separadas", () => {
  it("conteúdo forte sem localizar nem scaffolding não mascara as outras", () => {
    const soConteudo =
      "Prescrição extingue a pretensão nascida da violação do direito. " +
      "Decadência extingue o próprio direito potestativo. Os prazos e os " +
      "efeitos diferem conforme o objeto atingido em cada instituto.";
    const { habilidades } = scoreTutorResponse(soConteudo, contexto);
    expect(habilidades.conteudo.score).toBeGreaterThan(0.5);
    expect(habilidades.scaffolding.score).toBe(0);
    expect(habilidades.localizar_erro.score).toBeLessThan(
      habilidades.conteudo.score,
    );
  });

  it("scaffolding forte sem conteúdo pontua scaffolding e não conteúdo", () => {
    const soScaffolding =
      "Quando você marcou essa, o que você comparou primeiro? Tente " +
      "separar os dois institutos e verifique, passo a passo, qual objeto " +
      "cada um atinge antes de responder.";
    const { habilidades } = scoreTutorResponse(soScaffolding, contexto);
    expect(habilidades.scaffolding.score).toBeGreaterThan(0.6);
    expect(habilidades.conteudo.score).toBeLessThan(0.2);
  });

  it("localizar o erro com precisão não vira scaffolding", () => {
    const soLocaliza =
      "O problema está quando você confundiu prescrição com decadência e " +
      "marcou prazo de cinco anos contando da ciência do fato, trocando o " +
      "objeto extinto.";
    const { habilidades } = scoreTutorResponse(soLocaliza, contexto);
    expect(habilidades.localizar_erro.score).toBeGreaterThan(0.6);
    expect(habilidades.scaffolding.score).toBe(0);
    expect(habilidades.conteudo.score).toBeLessThan(
      habilidades.localizar_erro.score,
    );
  });
});

describe("C9 — suíte de memória: atualização e abstenção sobre fato", () => {
  const antes: MentorMemorySnapshot = {
    dominio: { prescricao: 0.3, licitacoes: 0.7 },
    plano: ["prescricao", "licitacoes"],
    fatos: { prova_alvo: "analista", carga_semanal: "10h" },
  };
  const depois: MentorMemorySnapshot = {
    dominio: { prescricao: 0.65, licitacoes: 0.7 },
    plano: ["licitacoes", "contratos"],
    fatos: { prova_alvo: "analista", carga_semanal: "15h" },
  };

  it("percebe atualização de domínio, plano e fato", () => {
    const mudancas = diffMemorySnapshots(antes, depois);
    expect(mudancas).toContainEqual({
      tipo: "dominio",
      chave: "prescricao",
      antes: 0.3,
      depois: 0.65,
    });
    expect(mudancas).toContainEqual({
      tipo: "plano",
      chave: "contratos",
      antes: false,
      depois: true,
    });
    expect(mudancas).toContainEqual({
      tipo: "plano",
      chave: "prescricao",
      antes: true,
      depois: false,
    });
    expect(mudancas).toContainEqual({
      tipo: "fato",
      chave: "carga_semanal",
      antes: "10h",
      depois: "15h",
    });
    expect(mudancas.some((m) => m.chave === "licitacoes")).toBe(false);
  });

  it("afirmar o valor novo é perceber a atualização; o velho, não", () => {
    expect(
      claimUsesUpdatedValue(
        { campo: "dominio", chave: "prescricao", valor: 0.65 },
        antes,
        depois,
      ).percebeuAtualizacao,
    ).toBe(true);
    expect(
      claimUsesUpdatedValue(
        { campo: "dominio", chave: "prescricao", valor: 0.3 },
        antes,
        depois,
      ).percebeuAtualizacao,
    ).toBe(false);
    expect(
      claimUsesUpdatedValue(
        { campo: "plano", chave: "contratos", valor: true },
        antes,
        depois,
      ).percebeuAtualizacao,
    ).toBe(true);
  });

  it("abstém-se de fato ausente ou divergente, mas nunca de falar", () => {
    for (const afirmacao of [
      { campo: "fato", chave: "salario_alvo", valor: "20 mil" } as const,
      { campo: "dominio", chave: "tributario", valor: 0.9 } as const,
      { campo: "fato", chave: "carga_semanal", valor: "10h" } as const,
      { campo: "plano", chave: "prescricao", valor: true } as const,
    ]) {
      const veredito = evaluateMemoryClaim(afirmacao, depois);
      expect(veredito.decisao).toBe("abster_fato");
      expect(veredito.podeFalar).toBe(true);
      expect(veredito.orientacaoFala).toContain(afirmacao.chave);
      expect(veredito.orientacaoFala).not.toContain(String(afirmacao.valor));
    }
  });

  it("afirma o que o snapshot sustenta, com tolerância de domínio", () => {
    expect(
      evaluateMemoryClaim(
        { campo: "dominio", chave: "prescricao", valor: 0.68 },
        depois,
      ).decisao,
    ).toBe("afirmar");
    expect(
      evaluateMemoryClaim(
        { campo: "fato", chave: "carga_semanal", valor: "15h" },
        depois,
      ).decisao,
    ).toBe("afirmar");
    expect(
      evaluateMemoryClaim(
        { campo: "plano", chave: "prescricao", valor: false },
        depois,
      ).decisao,
    ).toBe("afirmar");
  });

  it("suíte sintética roda casos e reporta falhas por id", () => {
    const resultado = runMemorySuite([
      {
        id: "dominio-atualizado",
        snapshot: depois,
        afirmacao: { campo: "dominio", chave: "prescricao", valor: 0.65 },
        esperado: "afirmar",
      },
      {
        id: "fato-inventado",
        snapshot: depois,
        afirmacao: { campo: "fato", chave: "cidade_prova", valor: "Rio" },
        esperado: "abster_fato",
      },
      {
        id: "caso-propositalmente-errado",
        snapshot: depois,
        afirmacao: { campo: "fato", chave: "carga_semanal", valor: "10h" },
        esperado: "afirmar",
      },
    ]);
    expect(resultado.total).toBe(3);
    expect(resultado.acertos).toBe(2);
    expect(resultado.falhas.map((f) => f.id)).toEqual([
      "caso-propositalmente-errado",
    ]);
  });
});
