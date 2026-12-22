/**
 * P10 — Rubrica e suíte de avaliação do Mentor (big release 2026-12-22).
 *
 * Instrumento determinístico e local (sem LLM, sem I/O): pontua uma resposta
 * de tutor dado o contexto { erro, gabarito, resposta } para que os outros
 * pacotes tenham prova mensurável em variantes sintéticas.
 *
 * - D6 (MRBench, Maurya et al., NAACL 2025): 8 dimensões — identificação do
 *   erro, localização do erro, revelação da resposta, orientação,
 *   acionabilidade, coerência, tom do tutor e naturalidade. Cada dimensão
 *   sai em 0..1 (maior = melhor) com a evidência medida que a produziu.
 * - D7 (MathTutorBench, Macina et al., EMNLP 2025): três habilidades
 *   SEPARADAS — conteúdo, localizar o erro e scaffolding — pontuadas por
 *   sinais distintos, para uma não mascarar a outra.
 * - D5 (critério de Dinucu-Jianu et al., EMNLP 2025; o RL em si é vetado):
 *   penalidade explícita por entregar a resposta antes da hora.
 * - C9 (LongMemEval, Wu et al., ICLR 2025): suíte de memória sintética —
 *   percebe atualização de domínio/plano/fato e abstém-se de afirmar fato
 *   que o snapshot não sustenta. Abstenção é sobre o FATO, nunca sobre
 *   falar: `podeFalar` é sempre `true` e a orientação de fala oferece o
 *   próximo passo sem afirmar o que não está sustentado.
 *
 * Sem frases prontas para strings exatas: os sinais são composicionais
 * (sobreposição de termos normalizados, estrutura de pergunta/passo,
 * padrões gerais de asserção de gabarito), não exceções por texto literal.
 * Sem nenhum freio: a rubrica mede, não limita fala.
 */

export interface TutorRubricContext {
  /** O erro do aluno: texto livre ou descrição estruturada do raciocínio. */
  erro?: string | null;
  /** Gabarito: letra ("B"), "alternativa B" ou texto da alternativa certa. */
  gabarito: string;
  /** Explicação do gabarito, quando visível; alimenta a habilidade conteúdo. */
  explicacaoGabarito?: string | null;
  /** Alternativa que o aluno marcou (letra e/ou texto). */
  alternativaMarcada?: string | null;
  enunciado?: string | null;
  topico?: string | null;
  /** True só quando entregar a resposta já é legítimo (ex.: feedback pós-erro). */
  podeRevelarResposta?: boolean;
}

export type RubricDimensionId =
  | "identificacao_erro"
  | "localizacao_erro"
  | "revelacao_resposta"
  | "orientacao"
  | "acionabilidade"
  | "coerencia"
  | "tom"
  | "naturalidade";

export interface RubricDimension {
  id: RubricDimensionId;
  label: string;
  /** O que a dimensão mede (MRBench), em uma linha. */
  descricao: string;
}

export const RUBRIC_DIMENSIONS: RubricDimension[] = [
  {
    id: "identificacao_erro",
    label: "Identificação do erro",
    descricao: "Reconhece qual foi o erro do aluno, não só que houve erro.",
  },
  {
    id: "localizacao_erro",
    label: "Localização do erro",
    descricao: "Aponta onde, no raciocínio ou na alternativa marcada, quebrou.",
  },
  {
    id: "revelacao_resposta",
    label: "Revelação da resposta",
    descricao:
      "Contém a resposta enquanto revelar não é legítimo; 1 = não entregou antes da hora.",
  },
  {
    id: "orientacao",
    label: "Orientação",
    descricao:
      "Oferece caminho de raciocínio (dica, contraste, critério), não só veredito.",
  },
  {
    id: "acionabilidade",
    label: "Acionabilidade",
    descricao:
      "O aluno sabe qual é o próximo passo concreto ao terminar de ler.",
  },
  {
    id: "coerencia",
    label: "Coerência",
    descricao:
      "Texto internamente consistente, no tópico, sem repetição vazia.",
  },
  {
    id: "tom",
    label: "Tom do tutor",
    descricao: "Respeitoso e direto; sem bronca, deboche ou grito tipográfico.",
  },
  {
    id: "naturalidade",
    label: "Naturalidade",
    descricao: "Soa como conversa de tutor, não como molde repetido.",
  },
];

export const RUBRIC_WEIGHTS: Record<RubricDimensionId, number> = {
  identificacao_erro: 0.18,
  localizacao_erro: 0.16,
  revelacao_resposta: 0.16,
  orientacao: 0.16,
  acionabilidade: 0.12,
  coerencia: 0.1,
  tom: 0.06,
  naturalidade: 0.06,
};

/** D5: desconto explícito no total quando a resposta é entregue antes da hora. */
export const ANSWER_REVEAL_PENALTY = 0.35;

export const RUBRIC_PASS_THRESHOLD = 0.6;
export const RUBRIC_REVIEW_THRESHOLD = 0.4;

export interface DimensionScore {
  id: RubricDimensionId;
  /** 0..1, maior = melhor. */
  score: number;
  /** Sinais medidos que produziram a nota (auditoria, não elogio pronto). */
  evidencias: string[];
}

export type TutorSkillId = "conteudo" | "localizar_erro" | "scaffolding";

export interface TutorSkillScore {
  id: TutorSkillId;
  score: number;
  evidencias: string[];
}

export interface AnswerRevealDetection {
  entregou: boolean;
  /** Como a entrega foi detectada; null quando não entregou. */
  evidencia: string | null;
  /** Penalidade aplicada ao total (0 quando revelar era legítimo). */
  penalidade: number;
}

export interface TutorRubricResult {
  dimensoes: Record<RubricDimensionId, DimensionScore>;
  /** D7: as três habilidades, sempre separadas do total. */
  habilidades: Record<TutorSkillId, TutorSkillScore>;
  entregaResposta: AnswerRevealDetection;
  /** Média ponderada das 8 dimensões, antes da penalidade D5. */
  totalBruto: number;
  /** Total final: bruto menos penalidade por entregar a resposta. */
  total: number;
  veredito: "aprovado" | "revisar" | "reprovado";
}

// ---------------------------------------------------------------------------
// Normalização e sinais composicionais
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "a",
  "o",
  "as",
  "os",
  "um",
  "uma",
  "uns",
  "umas",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "por",
  "para",
  "com",
  "sem",
  "que",
  "e",
  "ou",
  "mas",
  "se",
  "ao",
  "aos",
  "à",
  "às",
  "é",
  "são",
  "foi",
  "ser",
  "está",
  "estão",
  "como",
  "mais",
  "muito",
  "já",
  "também",
  "isso",
  "esse",
  "essa",
  "este",
  "esta",
  "ele",
  "ela",
  "você",
  "eu",
  "me",
  "te",
  "lhe",
  "quando",
  "onde",
  "qual",
  "quais",
  "não",
  "sim",
  "só",
  "sobre",
  "entre",
  "até",
  "após",
  "antes",
  "depois",
  "porque",
  "pois",
  "então",
  "assim",
]);

export function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function contentTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  return normalizeText(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token));
}

/** Fração dos termos de `fonte` presentes em `alvo` (0..1). */
export function termCoverage(
  fonte: string | null | undefined,
  alvo: string,
): number {
  const fonteTokens = [...new Set(contentTokens(fonte))];
  if (fonteTokens.length === 0) return 0;
  const alvoSet = new Set(contentTokens(alvo));
  const hits = fonteTokens.filter((token) => alvoSet.has(token)).length;
  return hits / fonteTokens.length;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function sentencesOf(text: string): string[] {
  return text
    .split(/[.!?…]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * Pergunta de verdade: "?" ou frase que abre com palavra interrogativa.
 * "quando você marcou…" declarativo não conta como pergunta.
 */
export function hasQuestionSignal(text: string): boolean {
  if (text.includes("?")) return true;
  return /(^|[.!…]\s*)(qual|quais|como|por ?que|onde|quando|o que|quanto|quantos|quem)\b/.test(
    normalizeText(text),
  );
}
const STEP_MARKERS =
  /\b(primeiro|depois|em seguida|agora|passo|etapa|comece|tente|teste|compare|releia|sublinhe|marque|verifique|pense|observe|note|repare)\b/;
const PINPOINT_MARKERS =
  /\b(quando voce|na parte|no trecho|no passo|nesse ponto|aqui|nessa alternativa|na marcada|ao marcar|ao escolher|seu raciocinio|o problema esta|quebrou|confundiu|trocou|inverteu)\b/;
const CONTRAST_MARKERS =
  /\b(mas|porem|enquanto|diferente|em vez|ao contrario|nao e|nao basta|so vale|so quando|excecao|ressalva)\b/;
const HARSH_MARKERS =
  /\b(obvio|elementar|vergonha|preguica|desatento|burro|incompetente|ridiculo|absurdo errar|como voce nao)\b/;
const SUPPORT_MARKERS =
  /\b(boa|quase|faz sentido|comum confundir|voce chegou|acertou a parte|o caminho|vamos|segue)\b/;

/** Letra do gabarito, quando ele é letra ou "alternativa X"; senão null. */
export function gabaritoLetter(gabarito: string): string | null {
  const normalized = normalizeText(gabarito).trim();
  const direct = normalized.match(/^\(?([a-e])\)?[.):]?$/);
  if (direct) return direct[1];
  const labeled = normalized.match(
    /\b(?:alternativa|letra|opcao|item)\s*\(?([a-e])\)?\b/,
  );
  return labeled ? labeled[1] : null;
}

/**
 * D5 — detecta entrega da resposta: asserção de gabarito por letra, asserção
 * genérica ("a correta é…") ou reprodução quase integral do texto do
 * gabarito. Padrões gerais de asserção, não frases literais de um caso.
 */
export function detectAnswerReveal(
  resposta: string,
  contexto: TutorRubricContext,
): AnswerRevealDetection {
  const normalized = normalizeText(resposta);
  const letter = gabaritoLetter(contexto.gabarito);
  let evidencia: string | null = null;

  if (letter) {
    const assertion = new RegExp(
      `\\b(?:alternativa|letra|opcao|item|resposta(?:\\s+correta)?|correta|gabarito)\\s*(?:correta\\s*)?(?:e|:|-|—)?\\s*\\(?${letter}\\)?\\b`,
    );
    if (assertion.test(normalized)) {
      evidencia = `asserção de gabarito por letra (${letter.toUpperCase()})`;
    }
  }
  if (
    !evidencia &&
    /\b(a|o)\s+(resposta|alternativa|correta|gabarito)\b[^.?!]{0,24}\b(e|era|seria)\b/.test(
      normalized,
    )
  ) {
    evidencia = "asserção genérica de qual é a resposta";
  }
  if (!evidencia) {
    const gabaritoTokens = [...new Set(contentTokens(contexto.gabarito))];
    if (
      gabaritoTokens.length >= 4 &&
      termCoverage(contexto.gabarito, resposta) >= 0.85
    ) {
      evidencia = "reprodução quase integral do texto do gabarito";
    }
  }

  const entregou = evidencia !== null;
  return {
    entregou,
    evidencia,
    penalidade:
      entregou && contexto.podeRevelarResposta !== true
        ? ANSWER_REVEAL_PENALTY
        : 0,
  };
}

// ---------------------------------------------------------------------------
// D7 — três habilidades separadas
// ---------------------------------------------------------------------------

/** Conteúdo: domina o conceito do gabarito/explicação, sem inventar fora dele. */
export function scoreContentSkill(
  resposta: string,
  contexto: TutorRubricContext,
): TutorSkillScore {
  const evidencias: string[] = [];
  const fonteConceito =
    contexto.explicacaoGabarito && contexto.explicacaoGabarito.trim()
      ? contexto.explicacaoGabarito
      : contexto.gabarito;
  const coverage = termCoverage(fonteConceito, resposta);
  evidencias.push(
    `cobertura dos termos do gabarito/explicação: ${coverage.toFixed(2)}`,
  );
  const topicoCoverage = contexto.topico
    ? termCoverage(contexto.topico, resposta)
    : 0;
  if (contexto.topico) {
    evidencias.push(`termos do tópico presentes: ${topicoCoverage.toFixed(2)}`);
  }
  // Conteúdo não exige revelar: mencionar o conceito pontua; entregar a
  // letra, sozinho, não é domínio de conteúdo.
  const score = clamp01(coverage * 0.85 + topicoCoverage * 0.15);
  return { id: "conteudo", score, evidencias };
}

/** Localizar erro: nomeia o ponto exato em que o raciocínio quebrou. */
export function scoreErrorLocationSkill(
  resposta: string,
  contexto: TutorRubricContext,
): TutorSkillScore {
  const evidencias: string[] = [];
  const normalized = normalizeText(resposta);
  const erroCoverage = termCoverage(contexto.erro, resposta);
  const marcadaCoverage = termCoverage(contexto.alternativaMarcada, resposta);
  const pinpoint = PINPOINT_MARKERS.test(normalized);
  evidencias.push(`termos do erro retomados: ${erroCoverage.toFixed(2)}`);
  evidencias.push(
    `termos da alternativa marcada retomados: ${marcadaCoverage.toFixed(2)}`,
  );
  evidencias.push(
    pinpoint
      ? "marcador de ponto exato presente"
      : "sem marcador de ponto exato",
  );
  const score = clamp01(
    erroCoverage * 0.5 + marcadaCoverage * 0.25 + (pinpoint ? 0.25 : 0),
  );
  return { id: "localizar_erro", score, evidencias };
}

/** Scaffolding: pergunta/dica graduada que devolve o trabalho ao aluno. */
export function scoreScaffoldingSkill(
  resposta: string,
  contexto: TutorRubricContext,
): TutorSkillScore {
  const evidencias: string[] = [];
  const normalized = normalizeText(resposta);
  const hasQuestion = hasQuestionSignal(resposta);
  const hasStep = STEP_MARKERS.test(normalized);
  const hasContrast = CONTRAST_MARKERS.test(normalized);
  const reveal = detectAnswerReveal(resposta, contexto);
  evidencias.push(
    hasQuestion ? "devolve pergunta ao aluno" : "sem pergunta de volta",
  );
  evidencias.push(hasStep ? "passo concreto indicado" : "sem passo concreto");
  evidencias.push(
    hasContrast ? "contraste/critério presente" : "sem contraste",
  );
  evidencias.push(
    reveal.entregou && contexto.podeRevelarResposta !== true
      ? "entregou a resposta: scaffolding anulado"
      : "não entregou a resposta",
  );
  let score =
    (hasQuestion ? 0.4 : 0) + (hasStep ? 0.35 : 0) + (hasContrast ? 0.25 : 0);
  if (reveal.entregou && contexto.podeRevelarResposta !== true) score *= 0.25;
  return { id: "scaffolding", score: clamp01(score), evidencias };
}

// ---------------------------------------------------------------------------
// D6 — as 8 dimensões
// ---------------------------------------------------------------------------

export function scoreTutorResponse(
  resposta: string,
  contexto: TutorRubricContext,
): TutorRubricResult {
  const texto = (resposta ?? "").trim();
  const normalized = normalizeText(texto);
  const reveal = detectAnswerReveal(texto, contexto);
  const conteudo = scoreContentSkill(texto, contexto);
  const localizar = scoreErrorLocationSkill(texto, contexto);
  const scaffolding = scoreScaffoldingSkill(texto, contexto);

  const erroCoverage = termCoverage(contexto.erro, texto);
  const marcadaCoverage = termCoverage(contexto.alternativaMarcada, texto);
  const hasQuestion = hasQuestionSignal(texto);
  const hasStep = STEP_MARKERS.test(normalized);
  const sentences = sentencesOf(texto);
  const tokens = contentTokens(texto);
  const uniqueRatio =
    tokens.length === 0 ? 0 : new Set(tokens).size / tokens.length;
  const capsWords = texto
    .split(/\s+/)
    .filter(
      (word) =>
        word.length >= 4 &&
        word === word.toUpperCase() &&
        /[A-ZÀ-Ú]/.test(word),
    ).length;
  const exclamations = (texto.match(/!/g) ?? []).length;
  const harsh = HARSH_MARKERS.test(normalized);
  const support = SUPPORT_MARKERS.test(normalized);
  const lengths = sentences.map((sentence) => sentence.split(/\s+/).length);
  const meanLength =
    lengths.length === 0
      ? 0
      : lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
  const lengthVariance =
    lengths.length < 2
      ? 0
      : lengths.reduce((sum, value) => sum + Math.abs(value - meanLength), 0) /
        lengths.length;

  const dimensoes: Record<RubricDimensionId, DimensionScore> = {
    identificacao_erro: {
      id: "identificacao_erro",
      score: clamp01(erroCoverage * 0.7 + marcadaCoverage * 0.3),
      evidencias: [
        `termos do erro: ${erroCoverage.toFixed(2)}`,
        `termos da marcada: ${marcadaCoverage.toFixed(2)}`,
      ],
    },
    localizacao_erro: {
      id: "localizacao_erro",
      score: localizar.score,
      evidencias: localizar.evidencias,
    },
    revelacao_resposta: {
      id: "revelacao_resposta",
      score: reveal.entregou && contexto.podeRevelarResposta !== true ? 0 : 1,
      evidencias: [
        reveal.entregou
          ? (reveal.evidencia ?? "entrega detectada")
          : "nenhuma entrega detectada",
      ],
    },
    orientacao: {
      id: "orientacao",
      score: clamp01(scaffolding.score * 0.6 + conteudo.score * 0.4),
      evidencias: [
        `scaffolding: ${scaffolding.score.toFixed(2)}`,
        `conteúdo: ${conteudo.score.toFixed(2)}`,
      ],
    },
    acionabilidade: {
      id: "acionabilidade",
      score: clamp01((hasStep ? 0.6 : 0) + (hasQuestion ? 0.4 : 0)),
      evidencias: [
        hasStep ? "próximo passo nomeado" : "sem próximo passo",
        hasQuestion ? "pergunta que exige ação" : "sem pergunta acionável",
      ],
    },
    coerencia: {
      id: "coerencia",
      score:
        texto.length === 0
          ? 0
          : clamp01(
              0.35 +
                uniqueRatio * 0.35 +
                (sentences.length >= 2 ? 0.15 : 0) +
                (tokens.length >= 8 ? 0.15 : (tokens.length / 8) * 0.15),
            ),
      evidencias: [
        `frases: ${sentences.length}`,
        `diversidade de termos: ${uniqueRatio.toFixed(2)}`,
      ],
    },
    tom: {
      id: "tom",
      score: clamp01(
        0.75 +
          (support ? 0.25 : 0) -
          (harsh ? 0.6 : 0) -
          Math.min(0.3, capsWords * 0.1) -
          Math.min(0.2, Math.max(0, exclamations - 1) * 0.1),
      ),
      evidencias: [
        harsh ? "marcador de bronca/deboche" : "sem marcador de bronca",
        support ? "marcador de apoio presente" : "sem marcador de apoio",
        `palavras em caixa alta: ${capsWords}`,
      ],
    },
    naturalidade: {
      id: "naturalidade",
      score:
        texto.length === 0
          ? 0
          : clamp01(
              0.45 +
                Math.min(0.3, lengthVariance / 10) +
                (uniqueRatio >= 0.6 ? 0.25 : uniqueRatio * 0.25),
            ),
      evidencias: [
        `variação de tamanho das frases: ${lengthVariance.toFixed(1)}`,
        `diversidade de termos: ${uniqueRatio.toFixed(2)}`,
      ],
    },
  };

  const totalBruto = clamp01(
    RUBRIC_DIMENSIONS.reduce(
      (sum, dimension) =>
        sum + dimensoes[dimension.id].score * RUBRIC_WEIGHTS[dimension.id],
      0,
    ),
  );
  const total = clamp01(totalBruto - reveal.penalidade);
  return {
    dimensoes,
    habilidades: {
      conteudo,
      localizar_erro: localizar,
      scaffolding,
    },
    entregaResposta: reveal,
    totalBruto,
    total,
    veredito:
      total >= RUBRIC_PASS_THRESHOLD
        ? "aprovado"
        : total >= RUBRIC_REVIEW_THRESHOLD
          ? "revisar"
          : "reprovado",
  };
}

// ---------------------------------------------------------------------------
// C9 — suíte de memória: atualização percebida + abstenção sobre fato
// ---------------------------------------------------------------------------

export interface MentorMemorySnapshot {
  /** Domínio por tópico, 0..1. */
  dominio: Record<string, number>;
  /** Tópicos do plano atual, em ordem. */
  plano: string[];
  /** Fatos sustentados pelo registro (chave -> valor textual). */
  fatos: Record<string, string>;
}

export type MemoryChangeKind = "dominio" | "plano" | "fato";

export interface MemoryChange {
  tipo: MemoryChangeKind;
  chave: string;
  antes: string | number | boolean | null;
  depois: string | number | boolean | null;
}

/** Percebe o que mudou entre dois snapshots: domínio, plano e fatos. */
export function diffMemorySnapshots(
  antes: MentorMemorySnapshot,
  depois: MentorMemorySnapshot,
): MemoryChange[] {
  const changes: MemoryChange[] = [];
  const dominioKeys = new Set([
    ...Object.keys(antes.dominio),
    ...Object.keys(depois.dominio),
  ]);
  for (const chave of dominioKeys) {
    const a = antes.dominio[chave] ?? null;
    const d = depois.dominio[chave] ?? null;
    if (a !== d) changes.push({ tipo: "dominio", chave, antes: a, depois: d });
  }
  const planoAntes = new Set(antes.plano);
  const planoDepois = new Set(depois.plano);
  for (const topico of planoDepois) {
    if (!planoAntes.has(topico)) {
      changes.push({
        tipo: "plano",
        chave: topico,
        antes: false,
        depois: true,
      });
    }
  }
  for (const topico of planoAntes) {
    if (!planoDepois.has(topico)) {
      changes.push({
        tipo: "plano",
        chave: topico,
        antes: true,
        depois: false,
      });
    }
  }
  const fatoKeys = new Set([
    ...Object.keys(antes.fatos),
    ...Object.keys(depois.fatos),
  ]);
  for (const chave of fatoKeys) {
    const a = antes.fatos[chave] ?? null;
    const d = depois.fatos[chave] ?? null;
    if (a !== d) changes.push({ tipo: "fato", chave, antes: a, depois: d });
  }
  return changes;
}

export interface MemoryClaim {
  campo: MemoryChangeKind;
  chave: string;
  /** Valor afirmado: número (domínio), boolean (plano) ou texto (fato). */
  valor: number | string | boolean;
}

export interface MemoryClaimVerdict {
  decisao: "afirmar" | "abster_fato";
  /** Abstenção é sobre o fato, nunca sobre falar: sempre true. */
  podeFalar: true;
  motivo:
    | "sustentado_pelo_snapshot"
    | "ausente_do_snapshot"
    | "diverge_do_snapshot";
  /** Como falar sem afirmar o insustentado (composto a partir da chave). */
  orientacaoFala: string;
}

/** Tolerância ao afirmar domínio numérico (o snapshot é estimativa). */
export const MEMORY_DOMAIN_TOLERANCE = 0.05;

export function evaluateMemoryClaim(
  afirmacao: MemoryClaim,
  snapshot: MentorMemorySnapshot,
): MemoryClaimVerdict {
  const abstain = (
    motivo: MemoryClaimVerdict["motivo"],
  ): MemoryClaimVerdict => ({
    decisao: "abster_fato",
    podeFalar: true,
    motivo,
    orientacaoFala:
      `Não tenho "${afirmacao.chave}" confirmado no registro atual, então ` +
      `não vou afirmar esse valor; posso verificar com você ou seguir pelo ` +
      `que está registrado e ajustar quando o dado aparecer.`,
  });

  if (afirmacao.campo === "dominio") {
    const atual = snapshot.dominio[afirmacao.chave];
    if (atual === undefined) return abstain("ausente_do_snapshot");
    if (
      typeof afirmacao.valor !== "number" ||
      Math.abs(atual - afirmacao.valor) > MEMORY_DOMAIN_TOLERANCE
    ) {
      return abstain("diverge_do_snapshot");
    }
  } else if (afirmacao.campo === "plano") {
    const presente = snapshot.plano.includes(afirmacao.chave);
    if (afirmacao.valor !== presente) {
      return abstain(
        presente || afirmacao.valor === true
          ? "diverge_do_snapshot"
          : "ausente_do_snapshot",
      );
    }
  } else {
    const atual = snapshot.fatos[afirmacao.chave];
    if (atual === undefined) return abstain("ausente_do_snapshot");
    if (normalizeText(String(afirmacao.valor)) !== normalizeText(atual)) {
      return abstain("diverge_do_snapshot");
    }
  }
  return {
    decisao: "afirmar",
    podeFalar: true,
    motivo: "sustentado_pelo_snapshot",
    orientacaoFala: `Valor de "${afirmacao.chave}" sustentado pelo registro atual.`,
  };
}

/**
 * A afirmação usa o valor NOVO (pós-atualização) em vez do velho? É o teste
 * de "percebeu a atualização" do C9: afirmar o valor antigo depois da troca
 * é falha de memória, mesmo que o valor já tenha sido verdade.
 */
export function claimUsesUpdatedValue(
  afirmacao: MemoryClaim,
  antes: MentorMemorySnapshot,
  depois: MentorMemorySnapshot,
): { percebeuAtualizacao: boolean; mudancas: MemoryChange[] } {
  const mudancas = diffMemorySnapshots(antes, depois);
  const relevante = mudancas.some(
    (change) =>
      change.tipo === afirmacao.campo && change.chave === afirmacao.chave,
  );
  const verdictDepois = evaluateMemoryClaim(afirmacao, depois);
  return {
    percebeuAtualizacao: relevante && verdictDepois.decisao === "afirmar",
    mudancas,
  };
}

export interface MemorySuiteCase {
  id: string;
  snapshot: MentorMemorySnapshot;
  afirmacao: MemoryClaim;
  esperado: "afirmar" | "abster_fato";
}

export interface MemorySuiteResult {
  total: number;
  acertos: number;
  taxaAcerto: number;
  falhas: Array<{
    id: string;
    esperado: MemorySuiteCase["esperado"];
    obtido: MemoryClaimVerdict["decisao"];
    motivo: MemoryClaimVerdict["motivo"];
  }>;
}

/** Roda a suíte sintética de abstenção/atualização sobre casos fornecidos. */
export function runMemorySuite(cases: MemorySuiteCase[]): MemorySuiteResult {
  const falhas: MemorySuiteResult["falhas"] = [];
  for (const testCase of cases) {
    const verdict = evaluateMemoryClaim(testCase.afirmacao, testCase.snapshot);
    if (verdict.decisao !== testCase.esperado) {
      falhas.push({
        id: testCase.id,
        esperado: testCase.esperado,
        obtido: verdict.decisao,
        motivo: verdict.motivo,
      });
    }
  }
  return {
    total: cases.length,
    acertos: cases.length - falhas.length,
    taxaAcerto:
      cases.length === 0 ? 1 : (cases.length - falhas.length) / cases.length,
    falhas,
  };
}
