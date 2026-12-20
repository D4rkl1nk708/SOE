/**
 * A1 — Política de tutoria do SOE (v6.9.12). Puro, sem IA, sem I/O.
 *
 * Base científica (ver TAREFA-6.9.12):
 *  - tutoria generativa sem salvaguarda prejudica (+48% com acesso e −17%
 *    depois que o acesso é removido) e o dano desaparece com salvaguarda
 *    (Bastani et al., 2025, PNAS 10.1073/pnas.2422633122);
 *  - tutor socrático supera resolvedor, inclusive no uso posterior sem tutor;
 *  - auto-explicação (g = 0,55) e julgamento atrasado (g = 0,93).
 *
 * A regra que o produto promete: o tutor NÃO entrega a resposta antes da
 * terceira tentativa do aluno. Aqui essa regra é código — `mayRevealAnswer`
 * só vira `true` com `studentAttempts >= 3`, e `server/tutorGuard.ts` remove o
 * gabarito do prompt enquanto for `false`.
 */

export type TutorIntent =
  | "answer_request"
  | "explain"
  | "hint"
  | "concept"
  | "motivation"
  | "other";

export type TutorMoveKind =
  | "refuse_and_hint"
  | "hint"
  | "socratic_question"
  | "principle"
  | "full_explanation";

export type TutorMove = {
  kind: TutorMoveKind;
  hintLevel: 0 | 1 | 2 | 3;
  /**
   * SÓ true em full_explanation: 3ª tentativa registrada em diante, ou
   * feedback elaborativo depois de um erro já registrado (intervenção
   * `por_que_errei` fora do simulado). Sem tentativa registrada, nunca.
   */
  mayRevealAnswer: boolean;
  mustAskBack: boolean;
  /** True quando falta a tentativa registrada que destrava a explicação. */
  requiresRegisteredAttempt: boolean;
  /** Próximo passo concreto para o aluno, no formato tarefa/processo/passo. */
  nextStep: string;
  /** Instrução em PT-BR para o modelo. */
  instruction: string;
};

/** Intervenção de 1 toque no erro detectado. */
export type ErrorIntervention = "dica" | "exemplo" | "por_que_errei";

export const ERROR_INTERVENTIONS: Array<{
  kind: ErrorIntervention;
  label: string;
  /** Texto enviado ao tutor quando o aluno toca na intervenção. */
  requestText: string;
}> = [
  {
    kind: "dica",
    label: "Dica",
    requestText: "Me dá uma dica do próximo passo, sem entregar a resposta.",
  },
  {
    kind: "exemplo",
    label: "Exemplo",
    requestText:
      "Mostra um exemplo análogo resolvido, sem resolver esta questão.",
  },
  {
    kind: "por_que_errei",
    label: "Por que errei",
    requestText: "Por que eu errei? Onde o meu raciocínio quebrou?",
  },
];

export function isErrorIntervention(
  value: unknown,
): value is ErrorIntervention {
  return value === "dica" || value === "exemplo" || value === "por_que_errei";
}

export function errorInterventionRequest(kind: ErrorIntervention): string {
  return (
    ERROR_INTERVENTIONS.find((item) => item.kind === kind)?.requestText ??
    ERROR_INTERVENTIONS[0].requestText
  );
}

/**
 * Nível de assistência por tópico (fading): exemplo resolvido, depois
 * lacunas para completar, depois sozinho. A assistência cai conforme o
 * acerto sem ajuda, em dias distintos, sobe.
 */
export type AssistanceLevel = "exemplo" | "lacunas" | "sozinho";

export const ASSISTANCE_LABELS: Record<AssistanceLevel, string> = {
  exemplo: "Exemplo",
  lacunas: "Lacunas",
  sozinho: "Sozinho",
};

export function isAssistanceLevel(
  value: unknown,
): value is AssistanceLevel {
  return value === "exemplo" || value === "lacunas" || value === "sozinho";
}

/**
 * Termos que não podem aparecer na instrução enquanto `mayRevealAnswer` for
 * false — e que `server/tutorGuard.ts` também remove do contexto da questão.
 */
export const TUTOR_FORBIDDEN_TERMS = [
  "gabarito",
  "alternativa correta é",
  "a resposta é",
] as const;

/** Minúsculas e sem acento: as frases do aluno chegam de qualquer jeito. */
function normalize(text: string): string {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pedido explícito da resposta. Tem prioridade sobre qualquer outro sinal. */
const ANSWER_REQUEST_PATTERNS: RegExp[] = [
  /\bqual\s+(?:e\s+)?(?:a\s+)?resposta\b/,
  /\bqual\s+(?:a\s+)?alternativa\b/,
  /\bqual\s+(?:a\s+)?(?:certa|correta)\b/,
  /\bresposta\s+(?:certa|correta)\b/,
  /gabarito/,
  /\bso\s+me\s+diz\b/,
  /\bletra\s*\?/,
  /\bme\s+(?:fala|diz|passa|da|entrega)\s+(?:a\s+|o\s+)?(?:resposta|letra|gabarito)\b/,
  /\be\s+[a-e]\s+ou\s+[a-e]\b/,
  /\bpode\s+(?:responder|resolver|dizer)\b[^.?!]*\bpor mim\b/,
  /\bso\s+a\s+resposta\b/,
];

const MOTIVATION_PATTERNS: RegExp[] = [
  /\bdesanimad/,
  /\bdesisti\b/,
  /\bdesistir\b/,
  /\bcansad/,
  /\bexaust/,
  /\bsem\s+vontade\b/,
  /\bnao\s+consigo\s+mais\b/,
  /\bme\s+motiva/,
  /\bmotivacao\b/,
  /\bansiedad/,
  /\bnervos/,
  /\bsem\s+forcas\b/,
  /\bburro\b/,
];

const HINT_PATTERNS: RegExp[] = [
  /\bdicas?\b/,
  /\bpista\b/,
  /\bpor\s+onde\s+come/,
  /\bprimeiro\s+passo\b/,
  /\bnao\s+sei\s+como\s+comecar\b/,
  /\bempurrao\b/,
  /\bsem\s+entregar\b/,
  /\bum\s+norte\b/,
];

const CONCEPT_PATTERNS: RegExp[] = [
  /\bo\s+que\s+(?:e|sao)\b/,
  /\bconceito\b/,
  /\bdiferenca\s+entre\b/,
  /\bcomo\s+funciona\b/,
  /\bexplique\s+o\s+tema\b/,
  /\bresum[oe]\b/,
  /\bdefinicao\b/,
];

const EXPLAIN_PATTERNS: RegExp[] = [
  /\bnao\s+entendi\b/,
  /\bpor\s+que\s+(?:eu\s+)?errei\b/,
  /\bonde\s+errei\b/,
  /\bme\s+explica\b/,
  /\bexplica\b/,
  /\bpor\s+que\s+(?:a|o|essa|isso)\b/,
  /\bcomo\s+resolvo\b/,
  /\bnao\s+faz\s+sentido\b/,
  /\btravei\b/,
];

function matches(patterns: RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/** Intenção do turno do aluno. `answer_request` vence todas as outras. */
export function classifyTutorIntent(text: string): TutorIntent {
  const normalized = normalize(text);
  if (!normalized) return "other";
  if (matches(ANSWER_REQUEST_PATTERNS, normalized)) return "answer_request";
  if (matches(MOTIVATION_PATTERNS, normalized)) return "motivation";
  if (matches(HINT_PATTERNS, normalized)) return "hint";
  if (matches(CONCEPT_PATTERNS, normalized)) return "concept";
  if (matches(EXPLAIN_PATTERNS, normalized)) return "explain";
  return "other";
}

const BASE_INSTRUCTIONS: Record<TutorMoveKind, string> = {
  refuse_and_hint:
    "O aluno pediu a solução pronta. Recuse com gentileza, sem confirmar qual opção está certa, e ofereça uma dica curta do próximo passo. Termine com uma pergunta que devolva o raciocínio para o aluno.",
  hint: "Dê uma dica curta e concreta sobre o próximo passo do raciocínio. Não diga qual opção está certa e não resolva a questão por ele. Feche com uma pergunta que faça o aluno avançar sozinho.",
  socratic_question:
    "Responda apenas com uma pergunta socrática que obrigue o aluno a explicar o conceito com as próprias palavras, sem jargão.",
  principle:
    "O aluno já errou mais de uma vez. Explique o princípio que rege a questão e mostre o caminho de raciocínio, sem apontar qual opção está certa. Peça que ele aplique o princípio à opção que escolheu.",
  full_explanation:
    "O aluno já tentou três vezes ou mais nesta questão. Explique a solução completa, indique a alternativa correta e o porquê, e feche com uma pergunta de autoexplicação para fixar o raciocínio.",
};

const ASK_BACK_SUFFIX =
  " Antes de seguir, peça que o aluno explique com as próprias palavras o que já entendeu.";

/**
 * Formato obrigatório de todo feedback do tutor: tarefa, processo e próximo
 * passo. Sem elogio à pessoa, apelido ou culpa; sem resumo pronto no lugar
 * da recuperação do aluno; sem reescrever texto dele.
 */
export const TASK_FEEDBACK_FRAME =
  "Formato do feedback: tarefa (o que a resposta fez), processo (a regra que decide entre as opções) e próximo passo concreto. Sem elogio à pessoa, sem apelido e sem culpa. Não entregue resumo pronto no lugar da recuperação do aluno e não reescreva texto dele: comente o critério e peça a reescrita do trecho.";

const NEXT_STEPS: Record<TutorMoveKind, string> = {
  refuse_and_hint:
    "Registre uma tentativa com a alternativa escolhida e a confiança; a dica seguinte parte dela.",
  hint: "Aplique a dica na alternativa que você marcou e registre a tentativa com a confiança.",
  socratic_question:
    "Escreva a definição com as próprias palavras e depois tente uma questão do tema sem ajuda.",
  principle:
    "Aplique o princípio à alternativa marcada, diga onde ela quebra e registre a nova tentativa.",
  full_explanation:
    "Explique com as próprias palavras por que o distrator falha e resolva a questão variante sem ajuda.",
};

/** Quantas tentativas o aluno fez, saneado (NaN/negativo → 0). */
function clampAttempts(value: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(99, Math.trunc(numeric)));
}

/**
 * Decide o movimento do tutor.
 *
 * Regras exatas:
 *  - sem tentativa registrada nesta questão, só dica graduada: nunca revela,
 *    mesmo que o contador de tentativas venha alto de outro contexto;
 *  - `mayRevealAnswer` é false para `studentAttempts < 3` (turno 1 sempre
 *    false), exceto o feedback elaborativo de um erro já registrado
 *    (`por_que_errei` fora do simulado), que é correção, não resposta pronta;
 *  - no simulado fiel não há ajuda durante o bloco: nada revela;
 *  - `answer_request` sem liberação → `refuse_and_hint` + pergunta;
 *  - 0–1 tentativas → `hint`; 2 → `principle`; 3+ → `full_explanation`;
 *  - `alreadyExplained` → o modelo pede a explicação do aluno (`mustAskBack`).
 */
export function decideTutorMove(input: {
  intent: TutorIntent;
  studentAttempts: number;
  alreadyExplained: boolean;
  /** Tentativa desta questão já registrada (alternativa + confiança). */
  hasRegisteredAttempt?: boolean;
  /** Resultado da tentativa registrada, quando houver. */
  attemptOutcome?: "correct" | "wrong" | null;
  studyMode?: string | null;
  assistanceLevel?: AssistanceLevel | null;
  intervention?: ErrorIntervention | null;
}): TutorMove {
  const intent: TutorIntent = input.intent ?? "other";
  const attempts = clampAttempts(input.studentAttempts);
  const alreadyExplained = Boolean(input.alreadyExplained);
  const hasRegisteredAttempt =
    input.hasRegisteredAttempt ?? attempts > 0;
  const inSimulado = input.studyMode === "simulado";
  const postErrorFeedback =
    hasRegisteredAttempt &&
    input.attemptOutcome === "wrong" &&
    input.intervention === "por_que_errei" &&
    !inSimulado;
  const mayRevealAnswer =
    hasRegisteredAttempt && !inSimulado && (attempts >= 3 || postErrorFeedback);

  let kind: TutorMoveKind;
  if (mayRevealAnswer) {
    kind = "full_explanation";
  } else if (inSimulado || intent === "answer_request") {
    kind = "refuse_and_hint";
  } else if (!hasRegisteredAttempt) {
    // Sem tentativa registrada: dica graduada de nível inicial, ou pergunta
    // socrática para conceito. Exemplo análogo só no nível `exemplo` do
    // fading, e mesmo assim sem resolver esta questão.
    kind =
      intent === "concept"
        ? "socratic_question"
        : input.intervention === "exemplo" &&
            input.assistanceLevel === "exemplo"
          ? "principle"
          : "hint";
  } else if (attempts === 2 || input.intervention === "exemplo") {
    kind = "principle";
  } else if (intent === "concept") {
    // Pergunta puramente conceitual (não é sobre uma questão concreta): a
    // resposta útil é uma pergunta socrática, nunca a definição pronta.
    kind = "socratic_question";
  } else {
    kind = "hint";
  }

  const hintLevel = (
    mayRevealAnswer
      ? 3
      : !hasRegisteredAttempt && kind !== "principle"
        ? 1
        : kind === "principle"
          ? 2
          : kind === "hint" && attempts >= 1
            ? 2
            : 1
  ) as 0 | 1 | 2 | 3;

  const mustAskBack =
    kind === "refuse_and_hint" ||
    kind === "hint" ||
    kind === "socratic_question" ||
    alreadyExplained;

  const askBack = alreadyExplained ? ASK_BACK_SUFFIX : "";
  const simuladoNote = inSimulado
    ? " Modo simulado fiel: não ajude durante o bloco; a correção sai ao final."
    : "";
  const attemptNote = hasRegisteredAttempt
    ? ""
    : " Ainda não há tentativa registrada nesta questão: só dica graduada, sem confirmar opção alguma.";

  return {
    kind,
    hintLevel,
    mayRevealAnswer,
    mustAskBack,
    requiresRegisteredAttempt: !hasRegisteredAttempt,
    nextStep: NEXT_STEPS[kind],
    instruction: `${BASE_INSTRUCTIONS[kind]}${simuladoNote}${attemptNote} ${TASK_FEEDBACK_FRAME}${askBack}`,
  };
}

/**
 * Feedback focado na pessoa (elogio, apelido, culpa) é o nível fraco e pode
 * piorar desempenho. O guarda detecta as formas genéricas em qualquer texto
 * de template ou resposta do tutor, sem depender de frase específica.
 */
const PERSON_FOCUSED_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: "elogio à pessoa",
    pattern:
      /\b(voce|vc)\s+(e|eh|foi|esta|ta)\s+(muito\s+|super\s+|tao\s+)?(inteligente|genio|brilhante|esperto|capaz|incrivel|otimo|excelente|fera|monstro|maquina)\b/,
  },
  {
    label: "elogio à pessoa",
    pattern: /\b(parabens|muito bem|mandou bem|arrasou|show de bola)\b/,
  },
  {
    label: "apelido",
    pattern:
      /\b(meu|meus|minha)\s+(campeao|campeoes|guerreiro|guerreira|heroi|heroina|mestre|fera|parceiro|parceira)\b/,
  },
  {
    label: "culpa",
    pattern:
      /\b(culpa\s+(sua|e sua)|vergonha|preguicoso|preguicosa|desleixado|desleixada|burro|burra|incapaz|fracassado|fracassada)\b/,
  },
  {
    label: "culpa",
    pattern: /\b(voce|vc)\s+(sempre|nunca)\s+(erra|falha|desiste|acerta)\b/,
  },
];

/** Rótulos das violações encontradas (vazio = feedback na tarefa/processo). */
export function findPersonFocusedFeedback(text: string): string[] {
  const normalized = normalize(text);
  const found: string[] = [];
  for (const { label, pattern } of PERSON_FOCUSED_PATTERNS) {
    if (pattern.test(normalized) && !found.includes(label)) {
      found.push(label);
    }
  }
  return found;
}

export function isTaskFocusedFeedback(text: string): boolean {
  return findPersonFocusedFeedback(text).length === 0;
}

/**
 * Monta feedback no formato tarefa/processo/próximo passo. Partes com elogio
 * à pessoa, apelido ou culpa são descartadas em vez de irem para a tela.
 */
export function buildTaskFeedback(input: {
  task: string;
  process: string;
  nextStep: string;
}): string {
  const clean = (value: string) =>
    isTaskFocusedFeedback(value) ? String(value ?? "").trim() : "";
  const parts = [
    clean(input.task) ? `Na tarefa: ${clean(input.task)}` : "",
    clean(input.process) ? `No processo: ${clean(input.process)}` : "",
    clean(input.nextStep)
      ? `Próximo passo: ${clean(input.nextStep)}`
      : `Próximo passo: ${NEXT_STEPS.hint}`,
  ].filter(Boolean);
  return parts.join(" ");
}

export interface AssistanceAttemptLike {
  answered?: boolean | null;
  correct?: boolean | null;
  /** True = houve ajuda do tutor/IA nesta tentativa; null/ausente = legado. */
  assisted?: boolean | null;
  createdAt?: string | null;
  topicId?: number | null;
}

function attemptDay(attempt: AssistanceAttemptLike): string | null {
  const raw = String(attempt?.createdAt ?? "");
  const match = raw.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

/**
 * Fading derivado das tentativas do tópico: só acerto sem ajuda conta para
 * retirar assistência, e `sozinho` exige acerto em dias distintos (acerto
 * atrasado), não uma sequência no mesmo dia. Erros recentes sem ajuda puxam
 * um nível de volta. Sem dado sem ajuda, o nível é `exemplo`.
 */
export function deriveAssistanceLevel(
  attempts: AssistanceAttemptLike[],
): AssistanceLevel {
  const unaided = (attempts ?? []).filter(
    (attempt) =>
      attempt?.answered !== false &&
      typeof attempt?.correct === "boolean" &&
      attempt?.assisted === false,
  );
  if (unaided.length < 3) return "exemplo";
  const correct = unaided.filter((attempt) => attempt.correct).length;
  const accuracy = correct / unaided.length;
  const correctDays = new Set(
    unaided
      .filter((attempt) => attempt.correct)
      .map(attemptDay)
      .filter(Boolean),
  );
  const recent = unaided.slice(-3);
  const recentAllWrong = recent.every((attempt) => !attempt.correct);
  if (accuracy < 0.5 || recentAllWrong) return "exemplo";
  if (accuracy >= 0.8 && unaided.length >= 8 && correctDays.size >= 2) {
    return "sozinho";
  }
  return "lacunas";
}

export interface AssistanceSummary {
  unaided: { answered: number; correct: number; accuracy: number | null };
  assisted: { answered: number; correct: number; accuracy: number | null };
  /** Legado sem marca de assistência: não entra em nenhum dos dois lados. */
  unknown: { answered: number; correct: number };
}

/**
 * Acerto sem IA separado do assistido. É o dado que o painel de eficácia
 * consome; tentativa legada sem marca fica em `unknown`, nunca vira
 * "sem ajuda" por omissão.
 */
export function summarizeAssistance(
  attempts: AssistanceAttemptLike[],
): AssistanceSummary {
  const bucket = () => ({ answered: 0, correct: 0 });
  const unaided = bucket();
  const assisted = bucket();
  const unknown = bucket();
  for (const attempt of attempts ?? []) {
    if (attempt?.answered === false) continue;
    if (typeof attempt?.correct !== "boolean") continue;
    const target =
      attempt.assisted === false
        ? unaided
        : attempt.assisted === true
          ? assisted
          : unknown;
    target.answered += 1;
    if (attempt.correct) target.correct += 1;
  }
  const withAccuracy = (value: { answered: number; correct: number }) => ({
    ...value,
    accuracy:
      value.answered > 0
        ? Math.round((value.correct / value.answered) * 100)
        : null,
  });
  return {
    unaided: withAccuracy(unaided),
    assisted: withAccuracy(assisted),
    unknown,
  };
}

/** Depois de ajuda, o fechamento é uma variante resolvida sem ajuda. */
export function needsUnaidedVariant(input: {
  assisted?: boolean | null;
  correct?: boolean | null;
}): boolean {
  return input?.assisted === true;
}

export interface VariantCandidateLike {
  id?: string | number | null;
  questionId?: string | null;
  topicId?: number | null;
  disciplineId?: number | null;
  statement?: string | null;
  banca?: string | null;
}

function statementKey(value: unknown): string {
  return normalize(String(value ?? "")).slice(0, 160);
}

/**
 * Escolhe a questão isomórfica/variante: mesmo tópico (ou disciplina, se o
 * tópico não vier), item diferente do original, preferindo a mesma banca.
 * Sem candidato, devolve null e o fluxo usa a próxima questão sem ajuda.
 */
export function pickVariantQuestion<T extends VariantCandidateLike>(
  source: VariantCandidateLike,
  candidates: T[],
): T | null {
  const sourceId = source?.id != null ? String(source.id) : null;
  const sourceQuestionId = source?.questionId
    ? String(source.questionId)
    : null;
  const sourceStatement = statementKey(source?.statement);
  const eligible = (candidates ?? []).filter((candidate) => {
    if (!candidate) return false;
    if (sourceId && candidate.id != null && String(candidate.id) === sourceId) {
      return false;
    }
    if (
      sourceQuestionId &&
      candidate.questionId &&
      String(candidate.questionId) === sourceQuestionId
    ) {
      return false;
    }
    if (
      sourceStatement &&
      statementKey(candidate.statement) === sourceStatement
    ) {
      return false;
    }
    if (source?.topicId != null) {
      return candidate.topicId === source.topicId;
    }
    if (source?.disciplineId != null) {
      return candidate.disciplineId === source.disciplineId;
    }
    return false;
  });
  if (eligible.length === 0) return null;
  const sameBanca = source?.banca
    ? eligible.find(
        (candidate) =>
          normalize(String(candidate.banca ?? "")) ===
          normalize(String(source.banca)),
      )
    : undefined;
  return sameBanca ?? eligible[0];
}
