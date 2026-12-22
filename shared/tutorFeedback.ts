/**
 * P6 — Feedback e profundidade da ajuda (big release 2026-12-22).
 *
 * Puro e determinístico (sem LLM, sem I/O): monta feedback a partir de dados
 * estruturados ancorados no gabarito, sem inventar o que a fonte não diz.
 *
 * - E3 (Mertens et al., 2022): feedback elaborado — por que a certa é certa
 *   E por que a marcada atrai — só a partir de `explicacaoGabarito` e
 *   `atracaoDistrator` fornecidos; campo ausente vira lacuna declarada,
 *   nunca texto inventado.
 * - B4 (Teo et al., Overassist, 2026): aprofunda a ajuda (dica + variante),
 *   não a frequência. `planHelpDepth` nunca aumenta frequência.
 * - D9 (Henkel et al., Rori, 2024): dica graduada (3 níveis) antes da
 *   solução + micro-sessão curta de recuperação.
 * - D8 (LearnLM/Eedi RCT, 2025 — mínimo, sem extrapolar efeito): feedback
 *   só fecha contra gabarito/rubrica visível e é sempre contestável.
 * - E7 (Asher et al., CHI 2026 — metade): ação primária pós-erro em
 *   destaque (tentar de novo / dica / caderno). Vetado e ausente: prompt
 *   persuasivo e entrega probabilística — os rótulos são planos, sem
 *   urgência, culpa ou promessa.
 * - D4 (Scarlatos et al., AIED 2025 — sem treinar modelo): em intervenção
 *   de alto valor, escolhe entre 2–3 candidatos pela rubrica P10
 *   (`shared/mentorRubric.ts`). Custo extra declarado em
 *   `CANDIDATE_SELECTION_COST` e respeita teto configurável pelo aluno.
 * - D5 (critério): candidato que entrega a resposta antes da hora carrega
 *   a penalidade da rubrica e perde a seleção para um que não entrega.
 *
 * Sem freio: nada aqui limita quando ou quanto o Mentor fala. Sem frases
 * prontas para strings exatas: o texto é composto dos campos estruturados.
 */

import {
  RUBRIC_DIMENSIONS,
  scoreTutorResponse,
  type RubricDimensionId,
  type TutorRubricContext,
  type TutorRubricResult,
} from "./mentorRubric";

export interface FeedbackAlternative {
  letra: string;
  texto: string;
}

export interface ElaboratedFeedbackInput {
  enunciado?: string | null;
  marcada: FeedbackAlternative;
  correta: FeedbackAlternative;
  /** Por que a certa é certa, vindo do gabarito/comentário. Ausente = lacuna. */
  explicacaoGabarito?: string | null;
  /** Por que a marcada atrai (racional do distrator). Ausente = lacuna. */
  atracaoDistrator?: string | null;
  conceito?: string | null;
  topico?: string | null;
  /**
   * Feedback pós-erro registrado pode revelar; antes disso, false mantém a
   * certa fora do texto (a dica graduada é o caminho).
   */
  podeRevelarResposta?: boolean;
}

export type FeedbackSectionKind =
  | "por_que_certa"
  | "por_que_marcada_atrai"
  | "conceito"
  | "proximo_passo";

export interface FeedbackSection {
  kind: FeedbackSectionKind;
  texto: string;
  /** De onde o conteúdo veio; "lacuna" = fonte ausente, nada inventado. */
  fonte: "gabarito" | "distrator" | "conceito" | "lacuna";
}

export type FeedbackState = "aberto" | "fechado" | "contestado";

export interface ElaboratedFeedback {
  secoes: FeedbackSection[];
  ancora: {
    /** Letra da correta segundo o gabarito fornecido (null se não revelar). */
    gabaritoLetra: string | null;
    /** Dimensões da rubrica P10 contra as quais este feedback pode fechar. */
    rubricaDimensoes: RubricDimensionId[];
  };
  /** D8: sempre true — o aluno pode contestar e reabrir. */
  contestavel: true;
  estado: FeedbackState;
  /** Campos estruturados ausentes; o feedback não os preencheu inventando. */
  lacunas: string[];
  contestacao?: { motivo: string };
}

/**
 * E3 — feedback elaborado ancorado em gabarito. Cada seção cita a fonte
 * estruturada; sem `explicacaoGabarito`/`atracaoDistrator`, a seção declara
 * a lacuna em vez de fabricar justificativa.
 */
export function buildElaboratedFeedback(
  input: ElaboratedFeedbackInput,
): ElaboratedFeedback {
  const podeRevelar = input.podeRevelarResposta !== false;
  const secoes: FeedbackSection[] = [];
  const lacunas: string[] = [];

  if (podeRevelar) {
    if (input.explicacaoGabarito?.trim()) {
      secoes.push({
        kind: "por_que_certa",
        texto:
          `A alternativa ${input.correta.letra} ("${input.correta.texto}") é a ` +
          `certa porque ${input.explicacaoGabarito.trim()}`,
        fonte: "gabarito",
      });
    } else {
      lacunas.push("explicacao_gabarito_ausente");
      secoes.push({
        kind: "por_que_certa",
        texto:
          `O gabarito marca a alternativa ${input.correta.letra} ` +
          `("${input.correta.texto}"), mas não há explicação do gabarito ` +
          `registrada para dizer por quê; não vou inventar a justificativa.`,
        fonte: "lacuna",
      });
    }
  }

  if (input.atracaoDistrator?.trim()) {
    secoes.push({
      kind: "por_que_marcada_atrai",
      texto:
        `A alternativa ${input.marcada.letra} ("${input.marcada.texto}") ` +
        `atrai porque ${input.atracaoDistrator.trim()}`,
      fonte: "distrator",
    });
  } else {
    lacunas.push("atracao_distrator_ausente");
    secoes.push({
      kind: "por_que_marcada_atrai",
      texto:
        `Você marcou a alternativa ${input.marcada.letra} ` +
        `("${input.marcada.texto}"); o registro não traz o racional desse ` +
        `distrator, então o ponto exato da confusão fica para confirmarmos ` +
        `pelo seu raciocínio, sem eu chutar o motivo.`,
      fonte: "lacuna",
    });
  }

  if (input.conceito?.trim()) {
    secoes.push({
      kind: "conceito",
      texto: `O conceito em jogo: ${input.conceito.trim()}`,
      fonte: "conceito",
    });
  }

  secoes.push({
    kind: "proximo_passo",
    texto: input.topico?.trim()
      ? `Próximo passo: uma variante de ${input.topico.trim()} para testar ` +
        `se o critério ficou, antes de seguir.`
      : "Próximo passo: uma variante do mesmo conceito para testar se o " +
        "critério ficou, antes de seguir.",
    fonte: "conceito",
  });

  return {
    secoes,
    ancora: {
      gabaritoLetra: podeRevelar ? input.correta.letra : null,
      rubricaDimensoes: RUBRIC_DIMENSIONS.map((dimension) => dimension.id),
    },
    contestavel: true,
    estado: "aberto",
    lacunas,
  };
}

// ---------------------------------------------------------------------------
// D8 — fechar só contra âncora visível; contestável sempre
// ---------------------------------------------------------------------------

export interface CloseFeedbackResult {
  fechou: boolean;
  feedback: ElaboratedFeedback;
  motivo: "ancora_visivel" | "sem_ancora_visivel";
}

/**
 * Fecha o feedback apenas se gabarito ou rubrica estiverem visíveis para o
 * aluno conferirem. Sem âncora visível, permanece aberto (e contestável) —
 * nunca fecha no escuro.
 */
export function closeFeedback(
  feedback: ElaboratedFeedback,
  visibilidade: { gabaritoVisivel: boolean; rubricaVisivel: boolean },
): CloseFeedbackResult {
  if (!visibilidade.gabaritoVisivel && !visibilidade.rubricaVisivel) {
    return { fechou: false, feedback, motivo: "sem_ancora_visivel" };
  }
  return {
    fechou: true,
    feedback: { ...feedback, estado: "fechado" },
    motivo: "ancora_visivel",
  };
}

/** Contestar reabre o feedback e preserva o motivo; o original não some. */
export function contestFeedback(
  feedback: ElaboratedFeedback,
  motivo: string,
): ElaboratedFeedback {
  return {
    ...feedback,
    estado: "contestado",
    contestacao: { motivo: motivo.trim() },
  };
}

// ---------------------------------------------------------------------------
// D9 — dica graduada antes da solução + micro-sessão
// ---------------------------------------------------------------------------

export type HintLevel = 1 | 2 | 3;

export interface GraduatedHint {
  nivel: HintLevel;
  texto: string;
  /** Dica nunca entrega: sempre false, em qualquer nível. */
  entregaResposta: false;
  /** Nível seguinte disponível, ou null no topo (aí é tentativa/solução). */
  proximoNivel: HintLevel | null;
}

/**
 * Dica graduada composta dos campos estruturados, sem nomear a alternativa
 * certa em nenhum nível: 1 = conceito/pergunta, 2 = contraste com a marcada,
 * 3 = critério de eliminação guiado.
 */
export function buildGraduatedHint(
  input: ElaboratedFeedbackInput,
  nivel: HintLevel,
): GraduatedHint {
  const conceito = input.conceito?.trim();
  let texto: string;
  if (nivel === 1) {
    texto = conceito
      ? `Pense pelo conceito: ${conceito} Qual parte do enunciado decide ` +
        `isso antes de olhar as alternativas?`
      : "Releia o enunciado e sublinhe o trecho que decide a questão; " +
        "qual critério ele impõe às alternativas?";
  } else if (nivel === 2) {
    texto =
      `Compare o que você marcou ("${input.marcada.texto}") com esse ` +
      `critério: em que ponto exato a marcada deixa de atender ao ` +
      `enunciado? ${input.atracaoDistrator?.trim() ? `Ela atrai porque ${input.atracaoDistrator.trim()} — mas atração não é critério.` : ""}`.trim();
  } else {
    texto = input.explicacaoGabarito?.trim()
      ? `Critério de eliminação: descarte toda alternativa que viole isto — ` +
        `${input.explicacaoGabarito.trim()} Qual sobra de pé?`
      : "Critério de eliminação: descarte cada alternativa que contradiga " +
        "o trecho decisivo do enunciado, uma por uma, dizendo o motivo. " +
        "Qual sobra de pé?";
  }
  return {
    nivel,
    texto,
    entregaResposta: false,
    proximoNivel: nivel < 3 ? ((nivel + 1) as HintLevel) : null,
  };
}

/** Sobe um nível de dica por tentativa sem acerto; acerto zera a escada. */
export function nextHintLevel(
  atual: HintLevel | 0,
  acertou: boolean,
): HintLevel | 0 {
  if (acertou) return 0;
  if (atual === 0) return 1;
  return atual < 3 ? ((atual + 1) as HintLevel) : 3;
}

export interface MicroSessionStep {
  kind: "recuperacao" | "dica_graduada" | "variante" | "fechamento";
  descricao: string;
  minutos: number;
}

export interface MicroSession {
  topico: string;
  passos: MicroSessionStep[];
  minutosTotal: number;
}

/** D9 (delta): micro-sessão curta — recuperar, dica graduada, variante, fechar. */
export function buildMicroSession(input: {
  topico: string;
  conceito?: string | null;
  minutosTotal?: number;
}): MicroSession {
  const total = Math.max(4, Math.round(input.minutosTotal ?? 10));
  const recuperacao = Math.max(1, Math.round(total * 0.2));
  const dica = Math.max(1, Math.round(total * 0.3));
  const variante = Math.max(1, Math.round(total * 0.4));
  const fechamento = Math.max(1, total - recuperacao - dica - variante);
  const conceito = input.conceito?.trim();
  const passos: MicroSessionStep[] = [
    {
      kind: "recuperacao",
      descricao: conceito
        ? `Sem consultar: o que você lembra de ${conceito}?`
        : `Sem consultar: o que você lembra de ${input.topico}?`,
      minutos: recuperacao,
    },
    {
      kind: "dica_graduada",
      descricao:
        "Uma questão do tópico com dica graduada (nível sobe só se travar).",
      minutos: dica,
    },
    {
      kind: "variante",
      descricao: `Variante de ${input.topico} para testar transferência, sem ajuda.`,
      minutos: variante,
    },
    {
      kind: "fechamento",
      descricao:
        "Conferir contra o gabarito visível e registrar o erro, se houver, no caderno.",
      minutos: fechamento,
    },
  ];
  return {
    topico: input.topico,
    passos,
    minutosTotal: passos.reduce((sum, passo) => sum + passo.minutos, 0),
  };
}

// ---------------------------------------------------------------------------
// B4 — profundidade da ajuda, não frequência
// ---------------------------------------------------------------------------

export type HelpDepth = "dica" | "dica_e_variante" | "variante_guiada";

export interface HelpDepthPlan {
  profundidade: HelpDepth;
  acoes: Array<"dica" | "variante" | "exemplo_contraste">;
  /** B4: aprofunda a ajuda; nunca responde aumentando a frequência. */
  aumentaFrequencia: false;
  motivo: string;
}

/**
 * Quanto mais tentativa/erro repetido, mais PROFUNDA a ajuda (dica →
 * dica+variante → variante guiada com contraste). A frequência de fala não
 * é variável deste plano — nem para cima, nem como freio para baixo.
 */
export function planHelpDepth(input: {
  tentativas: number;
  errosSeguidosNoTopico?: number;
  dominioTopico?: number | null;
}): HelpDepthPlan {
  const erros = input.errosSeguidosNoTopico ?? 0;
  const dominioBaixo =
    input.dominioTopico !== null &&
    input.dominioTopico !== undefined &&
    input.dominioTopico < 0.4;
  if (input.tentativas >= 3 || erros >= 3 || (erros >= 2 && dominioBaixo)) {
    return {
      profundidade: "variante_guiada",
      acoes: ["exemplo_contraste", "dica", "variante"],
      aumentaFrequencia: false,
      motivo:
        "erro persistente pede ajuda mais profunda (contraste + variante guiada), não mais mensagens",
    };
  }
  if (input.tentativas >= 2 || erros >= 2 || dominioBaixo) {
    return {
      profundidade: "dica_e_variante",
      acoes: ["dica", "variante"],
      aumentaFrequencia: false,
      motivo:
        "segunda tentativa/erro: dica acompanhada de variante de verificação",
    };
  }
  return {
    profundidade: "dica",
    acoes: ["dica"],
    aumentaFrequencia: false,
    motivo: "primeira tentativa: dica graduada basta",
  };
}

export interface VariantSpec {
  tipo: "variante";
  topico: string;
  conceito: string | null;
  /** Critérios que a variante gerada precisa cumprir (não é a questão pronta). */
  criterioAceite: string[];
}

/** Especificação da variante de verificação; não inventa a questão em si. */
export function buildVariantSpec(input: {
  topico: string;
  conceito?: string | null;
  marcadaTexto?: string | null;
}): VariantSpec {
  const criterioAceite = [
    "mesmo conceito, superfície diferente da questão original",
    "distrator plausível no mesmo ponto de confusão do erro registrado",
    "gabarito e explicação registrados antes de apresentar ao aluno",
  ];
  if (input.marcadaTexto?.trim()) {
    criterioAceite.push(
      `não repetir literalmente a alternativa marcada ("${input.marcadaTexto.trim()}")`,
    );
  }
  return {
    tipo: "variante",
    topico: input.topico,
    conceito: input.conceito?.trim() || null,
    criterioAceite,
  };
}

// ---------------------------------------------------------------------------
// E7 — ação primária pós-erro, sem prompt persuasivo
// ---------------------------------------------------------------------------

export type PostErrorActionId = "tentar_de_novo" | "dica" | "caderno";

export interface PostErrorAction {
  id: PostErrorActionId;
  /** Rótulo plano: sem urgência, culpa, promessa ou persuasão. */
  label: string;
  primaria: boolean;
}

/**
 * Ações pós-erro em destaque, ordenadas pelo estado (tentativas/caderno).
 * Só apresentação da próxima ação — nenhum texto persuasivo acompanha.
 */
export function postErrorActions(input?: {
  tentativas?: number;
  jaNoCaderno?: boolean;
}): PostErrorAction[] {
  const tentativas = input?.tentativas ?? 1;
  const ordem: PostErrorActionId[] =
    tentativas >= 3
      ? ["caderno", "dica", "tentar_de_novo"]
      : tentativas === 2
        ? ["dica", "tentar_de_novo", "caderno"]
        : ["tentar_de_novo", "dica", "caderno"];
  const labels: Record<PostErrorActionId, string> = {
    tentar_de_novo: "Tentar de novo",
    dica: "Pedir dica",
    caderno: input?.jaNoCaderno
      ? "Ver no caderno de erros"
      : "Guardar no caderno de erros",
  };
  return ordem.map((id, index) => ({
    id,
    label: labels[id],
    primaria: index === 0,
  }));
}

// ---------------------------------------------------------------------------
// D4 — candidatos escolhidos por rubrica, só em alto valor (custo declarado)
// ---------------------------------------------------------------------------

/**
 * Custo extra do D4: gerar N candidatos em vez de 1 custa N−1 chamadas de
 * geração adicionais; a rubrica P10 é local e determinística (0 chamadas).
 * Só em intervenção de alto valor; teto configurável pelo aluno pode vetar.
 */
export const CANDIDATE_SELECTION_COST = {
  /** Chamadas extras de geração por candidato além do primeiro. */
  extraGenerationCallsPerCandidate: 1,
  /** A pontuação por rubrica é local: nenhuma chamada de LLM. */
  rubricLlmCalls: 0,
  minCandidates: 2,
  maxCandidates: 3,
  descricao:
    "2–3 candidatos custam 1–2 chamadas de geração extras, só em alto " +
    "valor; a rubrica que escolhe é local e não chama LLM.",
} as const;

export function estimateCandidateExtraCalls(
  candidateCount: number,
  altoValor: boolean,
): number {
  if (!altoValor || candidateCount <= 1) return 0;
  return (
    (candidateCount - 1) *
    CANDIDATE_SELECTION_COST.extraGenerationCallsPerCandidate
  );
}

export interface CandidateSelection {
  /** Índice do candidato escolhido. */
  indiceEscolhido: number;
  textoEscolhido: string;
  /** True quando a rubrica de fato comparou candidatos (alto valor). */
  selecaoAplicada: boolean;
  motivo:
    | "alto_valor_rubrica"
    | "valor_comum_primeiro"
    | "teto_de_chamadas_do_aluno";
  /** Chamadas extras que esta seleção custou/custaria (declarado, D4). */
  chamadasExtras: number;
  /** Notas da rubrica por candidato; vazio quando a seleção não rodou. */
  notas: TutorRubricResult[];
}

/**
 * Escolhe entre 2–3 candidatos pela rubrica P10 — somente em alto valor e
 * dentro do teto de chamadas extras configurado pelo aluno. Fora disso,
 * fica o primeiro candidato, sem custo extra. Desempate determinístico:
 * maior scaffolding, depois texto mais curto.
 */
export function selectFeedbackCandidate(
  candidatos: string[],
  contexto: TutorRubricContext,
  opcoes: { altoValor: boolean; tetoChamadasExtras?: number | null },
): CandidateSelection {
  if (candidatos.length === 0) {
    throw new RangeError("selectFeedbackCandidate exige ao menos 1 candidato");
  }
  if (candidatos.length > CANDIDATE_SELECTION_COST.maxCandidates) {
    throw new RangeError(
      `selectFeedbackCandidate aceita no máximo ${CANDIDATE_SELECTION_COST.maxCandidates} candidatos`,
    );
  }
  const chamadasExtras = estimateCandidateExtraCalls(
    candidatos.length,
    opcoes.altoValor,
  );
  if (
    !opcoes.altoValor ||
    candidatos.length < CANDIDATE_SELECTION_COST.minCandidates
  ) {
    return {
      indiceEscolhido: 0,
      textoEscolhido: candidatos[0],
      selecaoAplicada: false,
      motivo: "valor_comum_primeiro",
      chamadasExtras: 0,
      notas: [],
    };
  }
  if (
    opcoes.tetoChamadasExtras !== null &&
    opcoes.tetoChamadasExtras !== undefined &&
    chamadasExtras > opcoes.tetoChamadasExtras
  ) {
    return {
      indiceEscolhido: 0,
      textoEscolhido: candidatos[0],
      selecaoAplicada: false,
      motivo: "teto_de_chamadas_do_aluno",
      chamadasExtras: 0,
      notas: [],
    };
  }

  const notas = candidatos.map((candidato) =>
    scoreTutorResponse(candidato, contexto),
  );
  let melhor = 0;
  for (let i = 1; i < candidatos.length; i++) {
    const atual = notas[i];
    const vigente = notas[melhor];
    const vence =
      atual.total > vigente.total ||
      (atual.total === vigente.total &&
        (atual.habilidades.scaffolding.score >
          vigente.habilidades.scaffolding.score ||
          (atual.habilidades.scaffolding.score ===
            vigente.habilidades.scaffolding.score &&
            candidatos[i].length < candidatos[melhor].length)));
    if (vence) melhor = i;
  }
  return {
    indiceEscolhido: melhor,
    textoEscolhido: candidatos[melhor],
    selecaoAplicada: true,
    motivo: "alto_valor_rubrica",
    chamadasExtras,
    notas,
  };
}
