import {
  drawTopicBankQuestions,
  toBankPracticeQuestion,
} from "@/lib/topicBank";
import { MobileBrowser } from "@/components/question-session/MobileBrowser";
import { QueryError, QueryLoading } from "@/components/QueryState";
import { readBrowserStorage } from "@/lib/browserStorage";
import { formatDateForDb } from "@shared/scheduling";
import { EssaysTab } from "@/components/question-session/EssaysTab";
import {
  onEssayItemsChanged,
  readEssayItemDecisions,
  readEssayRewrites,
  updateEssayItemDecision,
  updateEssayRewrite,
} from "@/lib/essayItemStore";
import { AiPostMortem } from "@/components/question-session/AiPostMortem";
import { MnemonicSos } from "@/components/question-session/MnemonicSos";

import { useState, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import {
  ChevronLeft,
  CheckCircle2,
  XCircle,
  SkipForward,
  Globe,
  BookOpen,
  Save,
  BarChart2,
  AlertTriangle,
  Brain,
  BookMarked,
  Crosshair,
  RotateCcw,
  Play,
  CircleDot,
  Flag,
  Clock,
  ClipboardPaste,
  Trash2,
  ListChecks,
  ClipboardX,
  PenLine,
  Timer,
  Search,
  Zap,
  ExternalLink,
  FileText,
  Camera,
  Image as ImageIcon,
  Send,
  Eye,
  Wand2,
  Plus,
  ArrowRight,
  X,
  CheckCircle,
  Star,
  MessageSquare,
  Target,
  FlaskConical,
  RefreshCw,
  Sparkles,
  Settings,
  Wifi,
  WifiOff,
} from "lucide-react";
import { initBrowserListener } from "@/lib/browser";
import { openBrowser } from "@/lib/openBrowser";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Card, PageTitle, SegmentedControl } from "@/components/apple";
import QuestionErrors from "./QuestionErrors";
import SubjectiveAnswersTab, {
  HighlightedText,
} from "@/components/SubjectiveAnswersTab";
import { StudyTimer } from "@/components/StudyTimer";
import { PretestDiagnostic } from "@/components/question-session/PretestDiagnostic";
import {
  CONFIDENCE_OPTIONS,
  confidenceLabel,
  feedbackModeLabel,
  isFeedbackVisible,
  resolveFeedbackMode,
  STUDY_MODES,
  studyModeLabel,
  studyModePolicy,
  type FeedbackMode,
  type StudyMode,
} from "@shared/feedbackMode";
import {
  ASSISTANCE_LABELS,
  buildTaskFeedback,
  deriveAssistanceLevel,
  ERROR_INTERVENTIONS,
  errorInterventionRequest,
  needsUnaidedVariant,
  summarizeAssistance,
  type AssistanceLevel,
  type ErrorIntervention,
} from "@shared/tutorPolicy";
import {
  EXPERIMENT_KEY,
  assignVariant,
  variantDefaultFeedbackMode,
} from "@shared/experiment";
import {
  buildElaboratedFeedback,
  buildGraduatedHint,
  buildMicroSession,
  buildVariantSpec,
  CANDIDATE_SELECTION_COST,
  closeFeedback,
  contestFeedback,
  nextHintLevel,
  planHelpDepth,
  postErrorActions,
  selectFeedbackCandidate,
  type ElaboratedFeedback,
  type HelpDepth,
  type HintLevel,
  type MicroSession,
  type PostErrorActionId,
} from "@shared/tutorFeedback";
import {
  buildEssayActionItems,
  decideEssayItem,
  decideTeachingEntry,
  exportEvidenceWithCost,
  extractChatEvidence,
  measureRewrite,
  reviewChatEvidence,
  type ChatEvidence,
  type EssayActionItem,
  type TeachingEntryDecision,
  type TopicBase,
} from "@shared/mentorEvidence";
import {
  ablateAllContextFields,
  buildExplicitContext,
  buildLearnerState,
  contextCompleteness,
  decideFromContext,
  EXPLICIT_CONTEXT_FIELDS,
  learnerStateForTopic,
} from "@shared/mentorLearnerState";
import { RUBRIC_DIMENSIONS } from "@shared/mentorRubric";
import {
  extractDistractorRationale,
  extractResolutionText,
} from "@shared/browserCaptureCore";

type ErrorOrigin = "attention" | "forgetting" | "theory" | "trap" | null;
type Phase = "setup" | "session" | "summary";

interface QuestionResult {
  index: number;
  correct: boolean;
  errorOrigin: ErrorOrigin;
  savedQuestion?: boolean;
  confidence?: "chute" | "acho" | "certeza" | null;
  sawResult?: boolean;
  /** v6.9.11 (B2): dados da questão para a correção do bloco. */
  correctAnswer?: string;
  userAnswer?: string;
  alternatives?: { letter: string; text: string }[];
  /** v6.9.11 (B3): auto-explicação do erro. */
  errorExplanation?: string;
  assisted?: boolean;
  tutorInterventions?: ErrorIntervention[];
  chosenAnswer?: string | null;
  variantAfterHelp?: boolean;
  studyMode?: StudyMode;
  /** Texto colado da questão, quando houver: permite guardar no caderno. */
  statement?: string;
  questionId?: string;
  banca?: string;
  year?: number;
  contest?: string;
  /**
   * E3: explicação/comentário que a questão já carrega (resolução do
   * professor colada junto ou importada no caderno). É a fonte do
   * `explicacaoGabarito` — nunca a auto-explicação do aluno.
   */
  resolution?: string;
  officialExplanation?: string;
  comment?: string;
  /** E3: racional do distrator, quando a fonte da questão o traz. */
  distractorRationale?: string;
}

interface ParsedQuestion {
  questionId?: string;
  banca?: string;
  year?: number;
  contest?: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  userAnswer?: string;
  correctAnswer?: string;
  /** E3: seção de resolução/comentário presente no texto colado. */
  resolution?: string;
  /** E3: racional do distrator presente no texto colado, se houver. */
  distractorRationale?: string;
}

/* ------------------------------------------------------------------ */
/* Ligar-48 (B4 D2 D3 D4 D8 D9 E3 E5 E6): helpers puros da sessão.    */
/* Tudo determinístico e local: zero chamada de LLM nova neste        */
/* caminho; o texto é composto dos dados reais da questão/erro.       */
/* ------------------------------------------------------------------ */

export function confidenceValue(
  confidence: "chute" | "acho" | "certeza" | null | undefined,
): number | null {
  return confidence === "certeza"
    ? 0.95
    : confidence === "acho"
      ? 0.66
      : confidence === "chute"
        ? 0.33
        : null;
}

/** E5: base medida do tópico a partir da performance registrada. */
export function topicBaseFromPerformance(performance: any): TopicBase | null {
  const correct = Number(performance?.correctCount) || 0;
  const errors = Number(performance?.errorCount) || 0;
  const attempts = correct + errors;
  if (attempts <= 0) return null;
  return { attempts, accuracyPct: (correct / attempts) * 100 };
}

/**
 * E3: explicação do gabarito e atração do distrator a partir do dado real
 * que a questão já carrega — resolução do professor colada na sessão
 * (`resolution`), explicação oficial/comentário da fonte
 * (`officialExplanation`/`comment`/`comentario`/`gabaritoComentado`) ou o
 * registro salvo no caderno (mesmos campos, importados na captura).
 * A auto-explicação do aluno (`errorExplanation`, e o `explanation` do
 * caderno, que também é frase do aluno) NÃO entra aqui: disfarçar a frase
 * dele de gabarito seria inventar fonte. Sem dado, null → lacuna declarada.
 */
export interface QuestionExplanationFields {
  explicacaoGabarito: string | null;
  atracaoDistrator: string | null;
}

export function extractQuestionExplanation(
  ...sources: Array<Record<string, unknown> | null | undefined>
): QuestionExplanationFields {
  const pick = (keys: string[]): string | null => {
    for (const source of sources) {
      if (!source) continue;
      for (const key of keys) {
        const value = source[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    }
    return null;
  };
  return {
    explicacaoGabarito: pick([
      "explicacaoGabarito",
      "officialExplanation",
      "resolution",
      "gabaritoComentado",
      "comentario",
      "comment",
    ]),
    atracaoDistrator: pick([
      "atracaoDistrator",
      "distractorRationale",
      "racionalDistrator",
    ]),
  };
}

/**
 * B4: a profundidade DECIDE o que é oferecido de imediato na correção —
 * não é só um rótulo. `dica`: só a dica graduada (+ ação primária, sempre
 * visível fora deste mapa); o feedback completo e o candidato ficam atrás
 * de "ver explicação completa". `dica_e_variante`: soma a variante.
 * `variante_guiada`: completo + contraste abertos. Sem freio: `expanded`
 * (um toque do aluno) abre tudo em qualquer profundidade.
 */
export interface HelpDepthVisibility {
  mostraDica: boolean;
  mostraVariante: boolean;
  mostraCompleto: boolean;
  mostraContraste: boolean;
  mostraCandidato: boolean;
}

export function helpDepthVisibility(
  profundidade: HelpDepth,
  expanded: boolean,
): HelpDepthVisibility {
  if (expanded || profundidade === "variante_guiada") {
    return {
      mostraDica: true,
      mostraVariante: true,
      mostraCompleto: true,
      mostraContraste: true,
      mostraCandidato: true,
    };
  }
  if (profundidade === "dica_e_variante") {
    return {
      mostraDica: true,
      mostraVariante: true,
      mostraCompleto: false,
      mostraContraste: false,
      mostraCandidato: false,
    };
  }
  return {
    mostraDica: true,
    mostraVariante: false,
    mostraCompleto: false,
    mostraContraste: false,
    mostraCandidato: false,
  };
}

/**
 * D9/B4 conteúdo real: questão respondível reaproveitada do bloco ou do
 * caderno do tópico (banco local existente). `correctAnswer` é interno —
 * a UI só revela o gabarito DEPOIS de o aluno responder. Sem questão real
 * utilizável (enunciado + alternativas + gabarito entre elas), null:
 * lacuna declarada, nada inventado, zero LLM.
 */
export interface PracticeQuestion {
  id: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  /** Gabarito interno; nunca renderizado antes da resposta. */
  correctAnswer: string;
  source: "sessao" | "caderno" | "reordenada" | "base";
}

function normalizePracticeQuestion(
  raw: Record<string, unknown> | null | undefined,
  source: PracticeQuestion["source"],
  fallbackId: string,
): PracticeQuestion | null {
  if (!raw) return null;
  const statement =
    typeof raw.statement === "string" ? raw.statement.trim() : "";
  const correctAnswer =
    typeof raw.correctAnswer === "string"
      ? raw.correctAnswer.trim().toUpperCase()
      : "";
  const alternatives = (Array.isArray(raw.alternatives) ? raw.alternatives : [])
    .map((alt: any) => ({
      letter: String(alt?.letter ?? "")
        .trim()
        .toUpperCase(),
      text: String(alt?.text ?? "").trim(),
    }))
    .filter((alt) => alt.letter && alt.text);
  if (
    !statement ||
    alternatives.length < 2 ||
    !alternatives.some((alt) => alt.letter === correctAnswer)
  )
    return null;
  const questionId = String(raw.questionId ?? raw.id ?? "").trim();
  return {
    id: questionId || fallbackId,
    statement,
    alternatives,
    correctAnswer,
    source,
  };
}

/**
 * Mesma questão real com alternativas reordenadas (rotação determinística)
 * e letras remapeadas: o gabarito muda de letra e continua oculto até a
 * resposta. É o fallback da variante quando não há outra questão do tópico.
 */
export function reorderPracticeQuestion(
  question: PracticeQuestion,
  rotateBy = 1,
): PracticeQuestion {
  const n = question.alternatives.length;
  const shift = ((rotateBy % n) + n) % n || 1;
  const rotated = [
    ...question.alternatives.slice(shift),
    ...question.alternatives.slice(0, shift),
  ];
  const alternatives = rotated.map((alt, index) => ({
    letter: String.fromCharCode(65 + index),
    text: alt.text,
  }));
  const correctIndex = rotated.findIndex(
    (alt) => alt.letter === question.correctAnswer,
  );
  return {
    ...question,
    id: `${question.id}-reordenada-${shift}`,
    alternatives,
    correctAnswer: alternatives[correctIndex].letter,
    source: "reordenada",
  };
}

export interface MicroSessionQuestions {
  /** Passo "questão do tópico com dica graduada". */
  questaoTopico: PracticeQuestion | null;
  /** Passo variante (e variante B4): outra questão real, ou reordenada. */
  variante: PracticeQuestion | null;
}

/**
 * Escolhe as questões reais dos passos executáveis da micro-sessão:
 * a variante tem prioridade sobre outra questão real do mesmo tópico
 * (bloco da sessão primeiro, depois caderno); o passo da dica usa uma
 * segunda outra questão quando existe, senão a própria questão do erro
 * reordenada. Sem outra questão, a variante é a mesma reordenada
 * (rotação diferente da do passo da dica).
 */
export function buildMicroSessionQuestions(input: {
  result: QuestionResult;
  results: QuestionResult[];
  /** Questões do caderno do tópico já carregadas (banco local). */
  savedQuestions?: Array<Record<string, unknown>> | null;
  bankQuestions?: Array<Record<string, unknown>>;
}): MicroSessionQuestions {
  const atual = normalizePracticeQuestion(
    input.result as unknown as Record<string, unknown>,
    "sessao",
    `sessao-q${input.result.index + 1}`,
  );
  const norm = (value: string) => value.replace(/^#/, "").trim().toLowerCase();
  const mesmaQuestao = (candidate: PracticeQuestion) =>
    (atual != null && norm(candidate.id) === norm(atual.id)) ||
    (atual != null && norm(candidate.statement) === norm(atual.statement)) ||
    (Boolean(String(input.result.statement ?? "").trim()) &&
      norm(candidate.statement) ===
        norm(String(input.result.statement ?? ""))) ||
    (Boolean(input.result.questionId) &&
      norm(candidate.id) === norm(String(input.result.questionId)));
  const vistas = new Set<string>();
  const outras: PracticeQuestion[] = [];
  const pool: Array<
    [Record<string, unknown>, PracticeQuestion["source"], string]
  > = [
    ...(input.bankQuestions ?? []).map(
      (
        item,
        index,
      ): [Record<string, unknown>, PracticeQuestion["source"], string] => [
        item,
        "base",
        `base-${index}`,
      ],
    ),
    ...input.results
      .filter((item) => item.index !== input.result.index)
      .map(
        (item) =>
          [
            item as unknown as Record<string, unknown>,
            "sessao",
            `sessao-q${item.index + 1}`,
          ] as [Record<string, unknown>, PracticeQuestion["source"], string],
      ),
    ...(input.savedQuestions ?? []).map(
      (item, index) =>
        [item, "caderno", `caderno-${index}`] as [
          Record<string, unknown>,
          PracticeQuestion["source"],
          string,
        ],
    ),
  ];
  for (const [raw, source, fallbackId] of pool) {
    const candidate = normalizePracticeQuestion(raw, source, fallbackId);
    if (!candidate || mesmaQuestao(candidate)) continue;
    const key = norm(candidate.statement);
    if (vistas.has(key)) continue;
    vistas.add(key);
    outras.push(candidate);
  }
  const variante =
    outras[0] ?? (atual ? reorderPracticeQuestion(atual, 2) : null);
  const questaoTopico =
    outras[1] ??
    (atual
      ? reorderPracticeQuestion(atual, 1)
      : outras[0]
        ? reorderPracticeQuestion(outras[0], 1)
        : null);
  return { questaoTopico, variante };
}

export interface SessionFeedbackBundle {
  marcada: { letra: string; texto: string };
  correta: { letra: string; texto: string };
  /** E3: feedback elaborado completo, ancorado no gabarito. */
  feedback: ElaboratedFeedback;
  /** E3: dado real usado (ou null = lacuna declarada, nada inventado). */
  explicacaoGabarito: string | null;
  atracaoDistrator: string | null;
  /** B4: profundidade da ajuda decidida por tentativas/erros/domínio. */
  helpDepth: ReturnType<typeof planHelpDepth>;
  /** B4: o que a profundidade oferece de imediato (antes do expandir). */
  visibility: HelpDepthVisibility;
  variantSpec: ReturnType<typeof buildVariantSpec>;
  /** B4: variante como questão real respondível (não lista de critérios). */
  variantQuestion: PracticeQuestion | null;
  /** D9: micro-sessão de recuperação do tópico. */
  microSession: ReturnType<typeof buildMicroSession>;
  /** D9: questões reais dos passos "questão do tópico" e "variante". */
  microQuestions: MicroSessionQuestions;
  /** D4: candidato escolhido pela rubrica P10 entre templates locais. */
  candidateSelection: ReturnType<typeof selectFeedbackCandidate>;
  candidateTexts: string[];
  altoValor: boolean;
  /** D2: contexto explícito de 14 campos + ablation de todos eles. */
  explicitContext: ReturnType<typeof buildExplicitContext>;
  contextCompleteness: ReturnType<typeof contextCompleteness>;
  contextDecision: ReturnType<typeof decideFromContext>;
  ablation: ReturnType<typeof ablateAllContextFields>;
}

/**
 * Monta, para um erro real da sessão, o pacote completo de feedback:
 * E3 (elaborado) + B4 (profundidade) + D9 (micro-sessão/variante) +
 * D4 (candidatos locais pontuados pela rubrica, teto do aluno) +
 * D2 (contexto explícito de 14 campos com ablation registrada).
 * Sem gabarito+marcada registrados devolve null (lacuna, nada inventado).
 */
export function buildSessionFeedbackBundle(input: {
  result: QuestionResult;
  results: QuestionResult[];
  topicName: string | null;
  subjectName?: string | null;
  topicBase: TopicBase | null;
  /** Teto de candidatos extras configurado pelo aluno (D4). */
  candidateCap: number;
  /**
   * E3: registro da mesma questão já salvo no caderno (captura importou a
   * resolução do professor). Só preenche o que o resultado da sessão não
   * carrega; sem ele e sem dado na questão, a lacuna continua declarada.
   */
  savedQuestion?: Record<string, unknown> | null;
  /** D9/B4: caderno do tópico já carregado, fonte de questão real. */
  savedQuestions?: Array<Record<string, unknown>> | null;
  bankQuestions?: Array<Record<string, unknown>>;
  now?: number;
}): SessionFeedbackBundle | null {
  const { result } = input;
  const marcadaLetra = result.chosenAnswer ?? result.userAnswer;
  const corretaLetra = result.correctAnswer;
  if (!marcadaLetra || !corretaLetra || marcadaLetra === corretaLetra)
    return null;
  const textoDe = (letra: string) =>
    result.alternatives?.find((alt) => alt.letter === letra)?.text?.trim() ||
    "texto não registrado";
  const marcada = { letra: marcadaLetra, texto: textoDe(marcadaLetra) };
  const correta = { letra: corretaLetra, texto: textoDe(corretaLetra) };
  const topicName = input.topicName?.trim() || "tópico não selecionado";

  // E3: dado real da questão (resolução/comentário colado ou salvo no
  // caderno) alimenta o feedback; ausente, vira lacuna declarada.
  const { explicacaoGabarito, atracaoDistrator } = extractQuestionExplanation(
    result as unknown as Record<string, unknown>,
    input.savedQuestion,
  );
  const feedback = buildElaboratedFeedback({
    enunciado: result.statement ?? null,
    marcada,
    correta,
    explicacaoGabarito,
    atracaoDistrator,
    conceito: input.topicName,
    topico: input.topicName,
    podeRevelarResposta: true,
  });

  // B4: tentativas reais (resposta + intervenções do tutor nesta questão),
  // erros seguidos reais até aqui e domínio medido (base do tópico).
  const tentativas =
    1 + (result.tutorInterventions?.length ?? 0) + (result.assisted ? 1 : 0);
  let errosSeguidos = 0;
  for (const item of input.results) {
    if (item.index > result.index) break;
    errosSeguidos = item.correct ? 0 : errosSeguidos + 1;
  }
  const dominioTopico = input.topicBase
    ? input.topicBase.accuracyPct / 100
    : null;
  const helpDepth = planHelpDepth({
    tentativas,
    errosSeguidosNoTopico: errosSeguidos,
    dominioTopico,
  });
  const variantSpec = buildVariantSpec({
    topico: topicName,
    conceito: input.topicName,
    marcadaTexto: marcada.texto,
  });
  const microSession = buildMicroSession({
    topico: topicName,
    conceito: input.topicName,
  });
  // D9/B4 conteúdo real: passos e variante apresentam questão de verdade
  // (bloco/caderno; sem outra, a mesma reordenada, gabarito oculto).
  const microQuestions = buildMicroSessionQuestions({
    result,
    results: input.results,
    savedQuestions: input.savedQuestions,
    bankQuestions: input.bankQuestions,
  });

  // D4: três candidatos compostos localmente dos dados (templates sobre
  // marcada/gabarito/tópico/erro), sem LLM. Alto valor = ajuda profunda,
  // erro com certeza declarada ou erro repetido; fora disso fica o 1º.
  const hint1 = buildGraduatedHint(
    {
      enunciado: result.statement ?? null,
      marcada,
      correta,
      explicacaoGabarito,
      atracaoDistrator,
      topico: input.topicName,
      podeRevelarResposta: false,
    },
    1,
  );
  const candidateTexts = [
    `${feedback.secoes.map((secao) => secao.texto).join(" ")} ` +
      `Qual critério do enunciado separa "${marcada.texto}" de "${correta.texto}"?`,
    `${hint1.texto} Compare com o que você marcou ("${marcada.texto}") ` +
      `em ${topicName}: onde ela deixa de atender ao enunciado? ` +
      `Próximo passo: responder a variante de verificação sem ajuda.`,
    `Em ${topicName} você marcou ${marcada.letra} ("${marcada.texto}") e o ` +
      `gabarito é ${correta.letra} ("${correta.texto}").` +
      (result.errorExplanation
        ? ` Seu registro do erro: "${result.errorExplanation}".`
        : "") +
      ` Refaça o critério antes da variante.`,
  ];
  const altoValor =
    helpDepth.profundidade !== "dica" ||
    result.confidence === "certeza" ||
    errosSeguidos >= 2;
  const candidateSelection = selectFeedbackCandidate(
    candidateTexts,
    {
      erro: result.errorExplanation ?? marcada.texto,
      gabarito: `${correta.letra} ${correta.texto}`,
      alternativaMarcada: `${marcada.letra} ${marcada.texto}`,
      enunciado: result.statement ?? null,
      explicacaoGabarito,
      topico: input.topicName,
      podeRevelarResposta: true,
    },
    { altoValor, tetoChamadasExtras: input.candidateCap },
  );

  // D2: estado do aluno a partir das respostas reais desta sessão; os 14
  // campos explícitos saem daí + marcada/gabarito/causa/histórico reais.
  const now = input.now ?? Date.now();
  const learnerState = buildLearnerState(
    input.results.map((item) => ({
      topic: topicName,
      correct: item.correct,
      at: now - Math.max(0, result.index - item.index) * 60_000,
      confidence: confidenceValue(item.confidence) ?? undefined,
    })),
    { now, topics: [topicName] },
  );
  const topicState = learnerStateForTopic(learnerState, topicName);
  const explicitContext = buildExplicitContext({
    state: topicState ?? {
      topic: topicName,
      attempts: 0,
      correct: 0,
      accuracy: null,
      emaAccuracy: null,
      recencyWeightedAccuracy: null,
      mastery: null,
      freshness: 0,
      difficultyMean: null,
      confidenceMean: null,
      calibrationGap: null,
      confidentErrors: 0,
      lastAttemptAt: null,
      daysSinceLastAttempt: null,
      audit: [],
    },
    editalTopic: input.topicName,
    markedAlternative: `${marcada.letra} ${marcada.texto}`,
    correctAlternative: `${correta.letra} ${correta.texto}`,
    errorCause: result.errorOrigin ?? result.errorExplanation ?? null,
    history: input.results.map(
      (item) =>
        `questão ${item.index + 1}: ${item.correct ? "acerto" : "erro"}` +
        (item.chosenAnswer ? ` marcou ${item.chosenAnswer}` : "") +
        (item.correctAnswer ? ` gabarito ${item.correctAnswer}` : ""),
    ),
  });

  return {
    marcada,
    correta,
    feedback,
    explicacaoGabarito,
    atracaoDistrator,
    helpDepth,
    visibility: helpDepthVisibility(helpDepth.profundidade, false),
    variantSpec,
    variantQuestion: microQuestions.variante,
    microSession,
    microQuestions,
    candidateSelection,
    candidateTexts,
    altoValor,
    explicitContext,
    contextCompleteness: contextCompleteness(explicitContext),
    contextDecision: decideFromContext(explicitContext),
    ablation: ablateAllContextFields(explicitContext),
  };
}

/**
 * D2 cliente: o `explicitContext` que viaja no payload do `tutorTurn` é o
 * mesmo contexto explícito do pacote de feedback da sessão (14 campos,
 * marcada/gabarito/causa/histórico reais). Sem marcada+gabarito de erro
 * registrados devolve null e o campo não é inventado no payload.
 */
export function tutorTurnExplicitContext(input: {
  result: QuestionResult;
  results: QuestionResult[];
  topicName: string | null;
  subjectName?: string | null;
  topicBase: TopicBase | null;
  candidateCap: number;
  savedQuestion?: Record<string, unknown> | null;
  now?: number;
}): SessionFeedbackBundle["explicitContext"] | null {
  const explicitContext =
    buildSessionFeedbackBundle(input)?.explicitContext ?? null;
  if (!explicitContext) return null;
  // Tetos do contrato do servidor (zod do tutorTurn): sessão longa não
  // pode derrubar a chamada inteira por history comprido demais.
  const cap = (value: string | null, max: number) =>
    value == null ? null : value.slice(0, max);
  return {
    ...explicitContext,
    topic: cap(explicitContext.topic, 500),
    editalTopic: cap(explicitContext.editalTopic, 500),
    markedAlternative: cap(explicitContext.markedAlternative, 2000),
    correctAlternative: cap(explicitContext.correctAlternative, 2000),
    errorCause: cap(explicitContext.errorCause, 2000),
    history: explicitContext.history
      ? explicitContext.history.slice(-50).map((line) => line.slice(0, 500))
      : null,
  };
}

/**
 * D3: cada resposta real da sessão (turno-resposta à questão) vira
 * evidência contestável. Classificação determinística local a partir do
 * registro (acerto/erro, origem declarada, confiança): 0 chamadas de LLM.
 */
export function buildSessionEvidence(input: {
  results: QuestionResult[];
  topicName: string | null;
  subjectName?: string | null;
  topicId?: number | null;
  createdAtIso: string;
  reviewed?: Record<string, ChatEvidence>;
}): ChatEvidence[] {
  const topicName = input.topicName?.trim() || "tópico não selecionado";
  const evidence: ChatEvidence[] = [];
  for (const result of input.results) {
    const id =
      `sessao-${input.topicId ?? "sem-topico"}-q${result.index + 1}-` +
      `${result.chosenAnswer ?? result.userAnswer ?? "sem-marcada"}-` +
      `${result.correctAnswer ?? "sem-gabarito"}`;
    const extracted = extractChatEvidence({
      id,
      turnKind: "resposta_a_pergunta",
      classification: {
        topic: topicName,
        subject: input.subjectName ?? undefined,
        correct: result.correct,
        errorType: result.correct
          ? undefined
          : (result.errorOrigin ?? "não classificado"),
        confidence: confidenceValue(result.confidence) ?? 0.5,
      },
      createdAtIso: input.createdAtIso,
      llmCalls: 0,
    });
    if (!extracted.evidence) continue;
    // Revisão anterior do aluno (persistida) vence a hipótese nova.
    evidence.push(input.reviewed?.[id] ?? extracted.evidence);
  }
  return evidence;
}

/**
 * E6: itens acionáveis a partir da correção real da discursiva
 * (desvios/erros com trecho e sugestão; plano de melhoria como item).
 */
export function buildEssayItemsFromCorrection(essay: any): EssayActionItem[] {
  if (!essay?.correction) return [];
  const desvios: any[] =
    essay.correction.desvios || essay.correction.errors || [];
  const items: Omit<EssayActionItem, "status">[] = desvios.map(
    (err: any, index: number) => ({
      id: `essay-${essay.id}-desvio-${index}`,
      excerpt: String(
        err.trecho_original || err.trecho || essay.title || "trecho",
      ),
      issue: String(
        err.description || err.explicacao || err.type || err.tipo || "desvio",
      ),
      suggestedAction: String(
        err.suggestion ||
          err.sugestao ||
          "reescrever o trecho corrigindo o desvio apontado",
      ),
    }),
  );
  const plano: any[] = essay.correction.improvementPlan || [];
  plano.forEach((step: any, index: number) => {
    items.push({
      id: `essay-${essay.id}-plano-${index}`,
      excerpt: String(essay.title || "redação"),
      issue: "plano de melhoria da correção",
      suggestedAction: String(step),
    });
  });
  return buildEssayActionItems(items);
}

function loadLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocalJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Persistência local é best-effort; a sessão continua sem ela.
  }
}

/* ------------------------------------------------------------------ */
/* D9: micro-sessão EXECUTÁVEL na correção — iniciar, passos com       */
/* timer/contagem, concluir registra (persistência local), cancelar.  */
/* O timer é contagem, não freio: o aluno avança quando quiser, mesmo */
/* antes ou depois do tempo do passo.                                 */
/* ------------------------------------------------------------------ */

export type MicroSessionRunStatus = "em_andamento" | "concluida" | "cancelada";

/** Resposta registrada de uma questão real (acerto/erro contra o gabarito). */
export interface PracticeAnswer {
  questionId: string;
  source: PracticeQuestion["source"];
  escolhida: string;
  gabarito: string;
  acertou: boolean;
}

export interface MicroSessionStepAnswer extends PracticeAnswer {
  passo: number;
  kind: MicroSession["passos"][number]["kind"];
}

export function answerPracticeQuestion(
  question: PracticeQuestion,
  escolhida: string,
): PracticeAnswer {
  return {
    questionId: question.id,
    source: question.source,
    escolhida,
    gabarito: question.correctAnswer,
    acertou: escolhida === question.correctAnswer,
  };
}

export interface MicroSessionRunState {
  status: MicroSessionRunStatus;
  /** Índice do passo atual (0-based). */
  passoAtual: number;
  /** Segundos reais gastos em cada passo já concluído. */
  segundosPorPasso: number[];
  /** Respostas reais dos passos com questão (dica graduada e variante). */
  respostas: MicroSessionStepAnswer[];
  iniciadoEm: number;
  passoIniciadoEm: number;
  concluidaEm?: number;
  canceladaEm?: number;
}

export function startMicroSessionRun(now: number): MicroSessionRunState {
  return {
    status: "em_andamento",
    passoAtual: 0,
    segundosPorPasso: [],
    respostas: [],
    iniciadoEm: now,
    passoIniciadoEm: now,
  };
}

/** Conclui o passo atual; no último, conclui a micro-sessão inteira. */
export function advanceMicroSessionRun(
  state: MicroSessionRunState,
  session: MicroSession,
  now: number,
  answer?: PracticeAnswer | null,
): MicroSessionRunState {
  if (state.status !== "em_andamento") return state;
  const segundos = Math.max(
    0,
    Math.round((now - state.passoIniciadoEm) / 1000),
  );
  const segundosPorPasso = [...state.segundosPorPasso, segundos];
  const respostas = answer
    ? [
        ...(state.respostas ?? []),
        {
          ...answer,
          passo: state.passoAtual,
          kind: session.passos[state.passoAtual]?.kind ?? "variante",
        },
      ]
    : (state.respostas ?? []);
  if (state.passoAtual >= session.passos.length - 1) {
    return {
      ...state,
      status: "concluida",
      segundosPorPasso,
      respostas,
      concluidaEm: now,
    };
  }
  return {
    ...state,
    passoAtual: state.passoAtual + 1,
    segundosPorPasso,
    respostas,
    passoIniciadoEm: now,
  };
}

export function cancelMicroSessionRun(
  state: MicroSessionRunState,
  now: number,
): MicroSessionRunState {
  if (state.status !== "em_andamento") return state;
  return { ...state, status: "cancelada", canceladaEm: now };
}

/** Segundos restantes do passo atual (negativo = passou do tempo, sem travar). */
export function microSessionStepRemainingSeconds(
  session: MicroSession,
  state: MicroSessionRunState,
  now: number,
): number {
  const passo = session.passos[state.passoAtual];
  if (!passo) return 0;
  const decorridos = Math.floor((now - state.passoIniciadoEm) / 1000);
  return passo.minutos * 60 - decorridos;
}

export const MICRO_SESSION_COMPLETIONS_KEY = "soe_micro_session_completions_v1";

export interface MicroSessionCompletion {
  concluidaEm: string;
  topico: string;
  passos: number;
  minutosTotal: number;
  segundosTotal: number;
  /** Acerto/erro de cada passo com questão real, persistido na conclusão. */
  respostas?: MicroSessionStepAnswer[];
  acertos?: number;
  erros?: number;
}

type MicroSessionStorage = Pick<Storage, "getItem" | "setItem">;

function microSessionStorage(
  storage?: MicroSessionStorage | null,
): MicroSessionStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readMicroSessionCompletions(
  storage?: MicroSessionStorage | null,
): Record<string, MicroSessionCompletion> {
  try {
    const raw = microSessionStorage(storage)?.getItem(
      MICRO_SESSION_COMPLETIONS_KEY,
    );
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return parsed as Record<string, MicroSessionCompletion>;
  } catch {
    return {};
  }
}

/** Registra a conclusão de UMA micro-sessão sem apagar as demais. */
export function recordMicroSessionCompletion(
  key: string,
  completion: MicroSessionCompletion,
  storage?: MicroSessionStorage | null,
): Record<string, MicroSessionCompletion> {
  const merged = { ...readMicroSessionCompletions(storage), [key]: completion };
  try {
    microSessionStorage(storage)?.setItem(
      MICRO_SESSION_COMPLETIONS_KEY,
      JSON.stringify(merged),
    );
  } catch {
    // Persistência local é best-effort; a conclusão segue visível na tela.
  }
  return merged;
}

function formatClock(totalSeconds: number): string {
  const abs = Math.abs(totalSeconds);
  return `${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

const PRACTICE_SOURCE_LABEL: Record<PracticeQuestion["source"], string> = {
  base: "Base SOE",
  sessao: "questão real do bloco",
  caderno: "questão real do caderno do tópico",
  reordenada: "mesma questão real, alternativas reordenadas",
};

/**
 * Questão real respondível (D9/B4): enunciado + alternativas, gabarito
 * oculto até responder; depois da resposta, acerto/erro e gabarito
 * aparecem e a resposta é entregue ao chamador para registrar.
 */
export function PracticeQuestionCard({
  question,
  testId,
  onAnswer,
}: {
  question: PracticeQuestion;
  testId: string;
  onAnswer?: (answer: PracticeAnswer) => void;
}) {
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const [answer, setAnswer] = useState<PracticeAnswer | null>(null);
  const responder = () => {
    if (!escolhida || answer) return;
    const registrada = answerPracticeQuestion(question, escolhida);
    setAnswer(registrada);
    onAnswer?.(registrada);
  };
  return (
    <div
      data-testid={testId}
      className="mt-1.5 rounded-lg border border-border bg-background/40 p-2.5"
    >
      <p className="text-[10px] font-bold uppercase tracking-wider opacity-60">
        {PRACTICE_SOURCE_LABEL[question.source]} — responda para conferir
      </p>
      <p data-testid={`${testId}-statement`} className="mt-1 font-bold">
        {question.statement}
      </p>
      <div className="mt-1.5 space-y-1">
        {question.alternatives.map((alt) => (
          <button
            key={alt.letter}
            type="button"
            data-testid={`${testId}-alt-${alt.letter}`}
            aria-pressed={escolhida === alt.letter}
            disabled={answer != null}
            onClick={() => setEscolhida(alt.letter)}
            className={`block w-full rounded-lg border px-2.5 py-1.5 text-left ${
              escolhida === alt.letter
                ? "border-[var(--primary)] font-bold"
                : "border-border"
            }`}
          >
            {alt.letter}) {alt.text}
          </button>
        ))}
      </div>
      {!answer && (
        <button
          type="button"
          data-testid={`${testId}-answer`}
          disabled={!escolhida}
          onClick={responder}
          className="mt-1.5 rounded-full bg-[var(--primary)] px-3 py-1 text-[10px] font-black uppercase tracking-wider text-[var(--primary-foreground)] disabled:opacity-40"
        >
          Responder
        </button>
      )}
      {answer && (
        <p
          data-testid={`${testId}-result`}
          className={`mt-1.5 font-bold ${answer.acertou ? "text-emerald-500" : "text-rose-500"}`}
        >
          {answer.acertou ? "Acertou" : "Errou"} — você marcou{" "}
          {answer.escolhida}; gabarito {answer.gabarito} (
          {
            question.alternatives.find((alt) => alt.letter === answer.gabarito)
              ?.text
          }
          ). Resposta registrada.
        </p>
      )}
    </div>
  );
}

export const VARIANT_ANSWERS_KEY = "soe_variant_answers_v1";

export interface VariantAnswerRecord extends PracticeAnswer {
  respondidaEm: string;
}

export function readVariantAnswers(
  storage?: MicroSessionStorage | null,
): Record<string, VariantAnswerRecord> {
  try {
    const raw = microSessionStorage(storage)?.getItem(VARIANT_ANSWERS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return parsed as Record<string, VariantAnswerRecord>;
  } catch {
    return {};
  }
}

export function recordVariantAnswer(
  key: string,
  record: VariantAnswerRecord,
  storage?: MicroSessionStorage | null,
): Record<string, VariantAnswerRecord> {
  const merged = { ...readVariantAnswers(storage), [key]: record };
  try {
    microSessionStorage(storage)?.setItem(
      VARIANT_ANSWERS_KEY,
      JSON.stringify(merged),
    );
  } catch {
    // Persistência local é best-effort; o resultado segue visível na tela.
  }
  return merged;
}

/**
 * B4: a variante oferecida é a questão real respondível (a mesma da
 * micro-sessão), não uma lista de critérios. Resposta registrada local;
 * gabarito só depois de responder. Sem questão real, lacuna declarada.
 */
export function VariantQuestionRunner({
  question,
  answerKey,
  testId,
}: {
  question: PracticeQuestion | null;
  answerKey: string;
  testId: string;
}) {
  const [saved, setSaved] = useState<VariantAnswerRecord | null>(
    () => readVariantAnswers()[answerKey] ?? null,
  );
  const [refazendo, setRefazendo] = useState(false);
  if (!question) {
    return (
      <p data-testid={testId}>
        Variante de verificação: nenhuma questão real do tópico disponível no
        bloco ou no caderno para apresentar agora — nada foi inventado.
      </p>
    );
  }
  return (
    <div data-testid={testId}>
      <p>
        <span className="font-black uppercase tracking-wider text-[var(--primary)]">
          Variante de verificação
        </span>{" "}
        — {PRACTICE_SOURCE_LABEL[question.source]}, sem ajuda.
      </p>
      {saved && !refazendo ? (
        <p data-testid={`${testId}-saved`} className="mt-1 font-bold">
          {saved.acertou ? "Acertou" : "Errou"} a variante — você marcou{" "}
          {saved.escolhida}; gabarito {saved.gabarito}.{" "}
          <button
            type="button"
            data-testid={`${testId}-retry`}
            onClick={() => setRefazendo(true)}
            className="rounded-full border border-border px-2.5 py-0.5 text-[10px] font-bold"
          >
            Responder de novo
          </button>
        </p>
      ) : (
        <PracticeQuestionCard
          key={`${question.id}-${refazendo ? "retry" : "first"}`}
          question={question}
          testId={`${testId}-question`}
          onAnswer={(answer) => {
            const record: VariantAnswerRecord = {
              ...answer,
              respondidaEm: new Date().toISOString(),
            };
            recordVariantAnswer(answerKey, record);
            setSaved(record);
          }}
        />
      )}
    </div>
  );
}

/**
 * D9 visível e executável na correção: iniciar → passos com contagem →
 * concluir (registra local) ou cancelar. Conclusão anterior persistida
 * aparece ao abrir a correção de novo; refazer é um toque.
 */
export function MicroSessionRunner({
  session,
  questions,
  completionKey,
  testId,
}: {
  session: MicroSession;
  /** Questões reais dos passos executáveis (questão do tópico/variante). */
  questions?: MicroSessionQuestions | null;
  completionKey: string;
  testId: string;
}) {
  const [run, setRun] = useState<MicroSessionRunState | null>(null);
  const [stepAnswers, setStepAnswers] = useState<
    Record<number, PracticeAnswer>
  >({});
  const [now, setNow] = useState(() => Date.now());
  const [completion, setCompletion] = useState<MicroSessionCompletion | null>(
    () => readMicroSessionCompletions()[completionKey] ?? null,
  );
  const running = run?.status === "em_andamento";

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [running, run?.passoAtual]);

  const passoAtualKind = run ? session.passos[run.passoAtual]?.kind : undefined;
  const questaoDoPasso =
    passoAtualKind === "dica_graduada"
      ? (questions?.questaoTopico ?? null)
      : passoAtualKind === "variante"
        ? (questions?.variante ?? null)
        : null;
  const passoComQuestao =
    passoAtualKind === "dica_graduada" || passoAtualKind === "variante";
  const respostaDoPasso = run ? stepAnswers[run.passoAtual] : undefined;
  // Passo com questão real só conclui depois de responder (acerto/erro
  // registrado); sem questão real disponível, a lacuna é declarada e o
  // passo não trava o aluno.
  const aguardandoResposta = Boolean(
    running && passoComQuestao && questaoDoPasso && !respostaDoPasso,
  );

  const concluirPasso = () => {
    if (!run || aguardandoResposta) return;
    const next = advanceMicroSessionRun(
      run,
      session,
      Date.now(),
      respostaDoPasso ?? null,
    );
    setRun(next);
    if (next.status === "concluida" && next.concluidaEm) {
      const record: MicroSessionCompletion = {
        concluidaEm: new Date(next.concluidaEm).toISOString(),
        topico: session.topico,
        passos: session.passos.length,
        minutosTotal: session.minutosTotal,
        segundosTotal: next.segundosPorPasso.reduce(
          (sum, segundos) => sum + segundos,
          0,
        ),
        respostas: next.respostas,
        acertos: next.respostas.filter((resposta) => resposta.acertou).length,
        erros: next.respostas.filter((resposta) => !resposta.acertou).length,
      };
      recordMicroSessionCompletion(completionKey, record);
      setCompletion(record);
    }
  };

  const restantes = run
    ? microSessionStepRemainingSeconds(session, run, now)
    : null;

  return (
    <div
      data-testid={testId}
      className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-90"
    >
      <p>
        <span className="font-black uppercase tracking-wider text-[var(--primary)]">
          Micro-sessão de {session.minutosTotal} min — {session.topico}
        </span>
        {completion && run?.status !== "em_andamento" && (
          <span data-testid={`${testId}-completion`}>
            {" "}
            · concluída em{" "}
            {new Date(completion.concluidaEm).toLocaleString("pt-BR")} (
            {completion.passos} passos, {formatClock(completion.segundosTotal)}{" "}
            no total
            {completion.respostas && completion.respostas.length > 0
              ? `; ${completion.respostas
                  .map(
                    (resposta) =>
                      `${resposta.kind === "variante" ? "variante" : "questão do tópico"}: ${resposta.acertou ? "acertou" : "errou"} (marcou ${resposta.escolhida}, gabarito ${resposta.gabarito})`,
                  )
                  .join("; ")}`
              : ""}
            )
          </span>
        )}
      </p>
      <ol className="mt-1 space-y-0.5">
        {session.passos.map((passo, index) => {
          const feito =
            run != null &&
            (index < run.segundosPorPasso.length || run.status === "concluida");
          const atual = running && run.passoAtual === index;
          return (
            <li
              key={passo.kind}
              data-testid={`${testId}-step-${index}`}
              className={atual ? "font-bold" : feito ? "opacity-60" : ""}
            >
              {feito ? "✓" : atual ? "▶" : "·"} Passo {index + 1} de{" "}
              {session.passos.length}: {passo.descricao} ({passo.minutos} min)
              {feito && run.segundosPorPasso[index] != null
                ? ` — feito em ${formatClock(run.segundosPorPasso[index])}`
                : ""}
              {(() => {
                const registrada = run?.respostas?.find(
                  (resposta) => resposta.passo === index,
                );
                return registrada
                  ? ` — ${registrada.acertou ? "acertou" : "errou"} (marcou ${registrada.escolhida}, gabarito ${registrada.gabarito})`
                  : "";
              })()}
            </li>
          );
        })}
      </ol>
      {running && run && restantes !== null && (
        <p data-testid={`${testId}-timer`} className="mt-1 font-bold">
          Passo {run.passoAtual + 1} de {session.passos.length} ·{" "}
          {restantes >= 0
            ? `${formatClock(restantes)} restantes neste passo`
            : `${formatClock(restantes)} além do tempo deste passo (avance quando quiser)`}
        </p>
      )}
      {running && run && passoComQuestao && questaoDoPasso && (
        <PracticeQuestionCard
          key={`${run.iniciadoEm}-${run.passoAtual}-${questaoDoPasso.id}`}
          question={questaoDoPasso}
          testId={`${testId}-question-${run.passoAtual}`}
          onAnswer={(answer) =>
            setStepAnswers((prev) => ({ ...prev, [run.passoAtual]: answer }))
          }
        />
      )}
      {running && passoComQuestao && !questaoDoPasso && questions && (
        <p
          data-testid={`${testId}-question-missing`}
          className="mt-1 opacity-70"
        >
          Nenhuma questão real do tópico disponível no bloco ou no caderno para
          este passo — nada foi inventado; conclua o passo quando quiser.
        </p>
      )}
      {aguardandoResposta && (
        <p
          data-testid={`${testId}-awaiting-answer`}
          className="mt-1 opacity-70"
        >
          Responda a questão deste passo para concluir o passo — o acerto ou
          erro fica registrado na conclusão.
        </p>
      )}
      {run?.status === "cancelada" && (
        <p data-testid={`${testId}-cancelled`} className="mt-1 opacity-70">
          Micro-sessão cancelada no passo {run.passoAtual + 1} — nada foi
          registrado como concluído.
        </p>
      )}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {!running && (
          <button
            type="button"
            data-testid={`${testId}-start`}
            onClick={() => {
              setStepAnswers({});
              setRun(startMicroSessionRun(Date.now()));
            }}
            className="rounded-full bg-[var(--primary)] px-3 py-1 text-[10px] font-black uppercase tracking-wider text-[var(--primary-foreground)]"
          >
            {completion || run
              ? "Refazer micro-sessão"
              : "Iniciar micro-sessão"}
          </button>
        )}
        {running && run && (
          <>
            <button
              type="button"
              data-testid={`${testId}-advance`}
              disabled={aguardandoResposta}
              onClick={concluirPasso}
              className="rounded-full bg-[var(--primary)] px-3 py-1 text-[10px] font-black uppercase tracking-wider text-[var(--primary-foreground)] disabled:opacity-40"
            >
              {run.passoAtual >= session.passos.length - 1
                ? "Concluir micro-sessão"
                : "Concluir passo"}
            </button>
            <button
              type="button"
              data-testid={`${testId}-cancel`}
              onClick={() => setRun(cancelMicroSessionRun(run, Date.now()))}
              className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
            >
              Cancelar
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** v6.9.15 (C1): o movimento do tutor em uma palavra (dica → princípio → explicação). */
const TUTOR_MOVE_LABELS: Record<string, string> = {
  refuse_and_hint: "Dica",
  hint: "Dica",
  socratic_question: "Pergunta",
  principle: "Princípio",
  full_explanation: "Explicação",
};

const ERROR_ORIGINS = [
  {
    id: "attention" as const,
    label: "Atenção",
    desc: "Erro por falta de atenção",
    icon: AlertTriangle,
    color: "#f59e0b",
  },
  {
    id: "forgetting" as const,
    label: "Esquecimento",
    desc: "Não lembrei o conteúdo",
    icon: Brain,
    color: "#3b82f6",
  },
  {
    id: "theory" as const,
    label: "Teoria",
    desc: "Não sei o conteúdo ainda",
    icon: BookMarked,
    color: "#8b5cf6",
  },
  {
    id: "trap" as const,
    label: "Pegadinha",
    desc: "Fui enganado pela questão",
    icon: Crosshair,
    color: "#ef4444",
  },
];

// Parser Browser
export function parseBrowser(
  raw: string,
): { ok: true; q: ParsedQuestion } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: "Cole uma questão primeiro." };

  const headerMatch = text.match(
    /^(#\d+)\s+(.+?)\s*-\s*(\d{4})\s*-\s*(.+?)[\n\r]/,
  );
  const questionId = headerMatch?.[1];
  const banca = headerMatch?.[2]?.trim();
  const year = headerMatch?.[3] ? parseInt(headerMatch[3]) : undefined;
  const contest = headerMatch?.[4]?.trim();

  const withoutHeader = headerMatch
    ? text.slice(text.indexOf("\n") + 1).trim()
    : text;

  const altStartMatch = withoutHeader.match(/(?:^|\n)(A\n|A\)|A\s*\n)/m);
  const altIdx = altStartMatch ? withoutHeader.indexOf(altStartMatch[0]) : -1;
  let statement =
    altIdx > 0 ? withoutHeader.slice(0, altIdx).trim() : withoutHeader;
  statement = statement
    .replace(/\n(No que se refere|Assinale|Julgue|Com base)[^\n]*$/i, "")
    .trim();

  const alternatives: { letter: string; text: string }[] = [];
  const altRegex =
    /\n([A-E])\n([\s\S]*?)(?=\n[A-E]\n|Você selecionou|Resolução do Professor|Comentário do professor|Gabarito comentado|Explicação do gabarito|Por que as outras|Por que as demais|Análise das alternativas|Alternativas comentadas|$)/g;
  let m: RegExpExecArray | null;
  while ((m = altRegex.exec("\n" + withoutHeader)) !== null) {
    alternatives.push({ letter: m[1], text: m[2].trim() });
  }

  const userAnswer = text.match(/Você selecionou:\s*([A-E])/i)?.[1];
  const correctAnswer = text.match(/(?:Gabarito|a correta é):\s*([A-E])/i)?.[1];

  // E3: resolução/comentário do professor e racional do distrator,
  // quando colados junto, são dado real da questão — alimentam o
  // explicacaoGabarito/atracaoDistrator da correção em vez de serem
  // descartados pelo parser. Mesmo extrator determinístico da captura
  // Browser (zero LLM); comunidade/fórum não são fonte, e sem seção na
  // fonte os campos ficam ausentes (lacuna declarada na correção).
  const resolution = extractResolutionText(text) || undefined;
  const distractorRationale =
    extractDistractorRationale(text, { userAnswer, correctAnswer }) ||
    undefined;

  if (!statement)
    return {
      ok: false,
      error: "Não consegui identificar o enunciado. Verifique o formato.",
    };

  return {
    ok: true,
    q: {
      questionId,
      banca,
      year,
      contest,
      statement,
      alternatives,
      userAnswer,
      correctAnswer,
      ...(resolution ? { resolution } : {}),
      ...(distractorRationale ? { distractorRationale } : {}),
    },
  };
}

// Componente
export default function QuestionSession() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const urlParams = new URLSearchParams(search);
  const parsedUrlTopic = urlParams.get("topicId")
    ? Number(urlParams.get("topicId"))
    : null;
  // `?topicId=abc` conta como ausente: NaN não pode virar seleção.
  const urlTopicId =
    parsedUrlTopic != null &&
    Number.isFinite(parsedUrlTopic) &&
    parsedUrlTopic > 0
      ? parsedUrlTopic
      : null;
  const hasUrlTopic = urlTopicId != null;

  const [activeTab, setActiveTab] = useState<
    "session" | "errors" | "browser" | "subjetivas" | "essays"
  >(() => (hasUrlTopic ? "session" : "browser"));
  const [showTimer, setShowTimer] = useState(false);

  useEffect(() => {
    if (hasUrlTopic) sessionStorage.removeItem("qs_prefill");
  }, [hasUrlTopic]);

  const { data: pushTokenData } = trpc.import.getICalUrl.useQuery();
  const pushTokenRef = useRef<string>("");
  const iniciarRef = useRef<HTMLButtonElement>(null);
  const discRef = useRef<HTMLSelectElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const urlBootRef = useRef(false);
  useEffect(() => {
    if (pushTokenData?.token) pushTokenRef.current = pushTokenData.token;
    initBrowserListener(pushTokenData?.token || "");
  }, [pushTokenData?.token]);

  const prefill = (() => {
    try {
      return JSON.parse(sessionStorage.getItem("qs_prefill") || "null");
    } catch {
      return null;
    }
  })();
  // A URL manda: prefill velho não fornece tema, disciplina nem banner.
  const prefillTopicId = hasUrlTopic
    ? urlTopicId
    : prefill?.topicId
      ? Number(prefill.topicId)
      : null;
  const prefillDiscId = hasUrlTopic
    ? null
    : prefill?.disciplineId
      ? Number(prefill.disciplineId)
      : null;
  const prefillTopicName = hasUrlTopic
    ? (urlParams.get("topicName") ?? null)
    : (prefill?.topicName ?? urlParams.get("topicName"));
  const shouldAutoStart = hasUrlTopic ? false : !!prefill?.autoStart;

  const [phase, setPhase] = useState<Phase>("setup");
  const [selectedDisc, setSelectedDisc] = useState<number | null>(
    prefillDiscId,
  );
  const [selectedTopic, setSelectedTopic] = useState<number | null>(
    prefillTopicId,
  );
  const [totalQ, setTotalQ] = useState(shouldAutoStart ? 5 : 10);
  const [autoStarted, setAutoStarted] = useState(false);
  const [showQuickPick, setShowQuickPick] = useState(shouldAutoStart);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [results, setResults] = useState<QuestionResult[]>([]);
  const [awaitingOrigin, setAwaitingOrigin] = useState(false);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confidence, setConfidence] = useState<
    "chute" | "acho" | "certeza" | null
  >(null);
  const [sawResult, setSawResult] = useState(false);
  const [questionStartedAt, setQuestionStartedAt] = useState(Date.now());
  // v6.9.11 (B4/4.7): previsão antes do bloco e correção em bloco (B2/4.5).
  const [predictedAccuracy, setPredictedAccuracy] = useState(60);
  const [predictionId, setPredictionId] = useState<string | null>(null);
  const [blockCorrected, setBlockCorrected] = useState(false);
  // v6.9.15 (A): julgamento atrasado — depois de corrigir, antes de ver.
  const [jolPending, setJolPending] = useState(false);
  const [jolValue, setJolValue] = useState(60);
  const [jolRecorded, setJolRecorded] = useState<number | null>(null);
  // v6.9.15 (B): a variante decide o padrão; a troca vira `override`.
  const [feedbackChoice, setFeedbackChoice] = useState<FeedbackMode | null>(
    null,
  );
  // v6.9.15 (C1): resposta do tutor na tela de questão.
  const [tutorReply, setTutorReply] = useState<{
    kind: string;
    reply: string;
  } | null>(null);
  const [explanation, setExplanation] = useState("");
  const [explanationError, setExplanationError] = useState("");
  const [pretestDone, setPretestDone] = useState(false);
  const [studyMode, setStudyMode] = useState<StudyMode>("aprendizagem");
  const [chosenAnswer, setChosenAnswer] = useState<string | null>(null);
  const [assistedCurrent, setAssistedCurrent] = useState(false);
  const [interventionsCurrent, setInterventionsCurrent] = useState<
    Array<{ kind: ErrorIntervention; at: string }>
  >([]);
  const [currentIsVariant, setCurrentIsVariant] = useState(false);
  const [confidenceError, setConfidenceError] = useState(false);
  const [immediateFeedback, setImmediateFeedback] = useState<string | null>(
    null,
  );
  // Correção do bloco: ação pós-erro por questão (dica graduada aberta,
  // questão já guardada no caderno, aviso honesto quando falta dado).
  const [postErrorHint, setPostErrorHint] = useState<Record<number, HintLevel>>(
    {},
  );
  const [postErrorSaved, setPostErrorSaved] = useState<number[]>([]);
  const [postErrorNote, setPostErrorNote] = useState<Record<number, string>>(
    {},
  );
  // B4: "ver explicação completa" por questão — um toque abre tudo,
  // qualquer que seja a profundidade oferecida de imediato (sem freio).
  const [expandedFeedback, setExpandedFeedback] = useState<
    Record<number, boolean>
  >({});
  // Ligar-48: teto D4 configurável, estado D8, revisões D3 e itens E6,
  // persistidos localmente (sessão/settings do aluno, sem servidor novo).
  const [candidateCap, setCandidateCap] = useState<number>(() =>
    loadLocalJson("soe_feedback_candidate_cap", 2),
  );
  const [feedbackStates, setFeedbackStates] = useState<
    Record<string, { estado: string; motivo?: string }>
  >(() => loadLocalJson("soe_feedback_state_v1", {}));
  const [contestMotivo, setContestMotivo] = useState<Record<number, string>>(
    {},
  );
  const [evidenceReviews, setEvidenceReviews] = useState<
    Record<string, ChatEvidence>
  >(() => loadLocalJson("soe_session_evidence_v1", {}));
  // E6: mesmas chaves do detalhe da redação (EssaysTab). Gravação só pelo
  // store compartilhado, leitura-modificação-escrita por item — nunca o
  // objeto inteiro deste estado, que pode estar antigo em relação à aba.
  const [essayDecisions, setEssayDecisions] = useState<
    Record<string, "aprovado" | "contestado">
  >(() => readEssayItemDecisions());
  const [essayRewrites, setEssayRewrites] = useState<Record<string, string>>(
    () => readEssayRewrites(),
  );
  useEffect(
    () =>
      onEssayItemsChanged(() => {
        setEssayDecisions(readEssayItemDecisions());
        setEssayRewrites(readEssayRewrites());
      }),
    [],
  );
  // E5: entrada decidida no início da sessão (questão × mini-explicação).
  const [teachingEntryUsed, setTeachingEntryUsed] =
    useState<TeachingEntryDecision | null>(null);
  useEffect(() => {
    saveLocalJson("soe_feedback_candidate_cap", candidateCap);
  }, [candidateCap]);
  useEffect(() => {
    saveLocalJson("soe_feedback_state_v1", feedbackStates);
  }, [feedbackStates]);
  useEffect(() => {
    saveLocalJson("soe_session_evidence_v1", evidenceReviews);
  }, [evidenceReviews]);

  const [showPasteArea, setShowPasteArea] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [parsed, setParsed] = useState<ParsedQuestion | null>(null);
  const [parseError, setParseError] = useState("");
  const [qSaved, setQSaved] = useState(false);

  const utils = trpc.useUtils();
  const disciplinesQuery = trpc.discipline.list.useQuery();
  const { data: disciplines } = disciplinesQuery;
  const topicsQuery = trpc.topic.list.useQuery(
    { disciplineId: selectedDisc ?? undefined },
    {
      enabled: !!selectedDisc || (urlTopicId != null && prefillDiscId == null),
    },
  );
  const { data: topicsData } = topicsQuery;
  const topics = (topicsData as any)?.topics ?? [];
  const selectedTopicName =
    selectedTopic == null
      ? null
      : ((topics.find((t: any) => t.id === selectedTopic) as any)?.name ??
        null);
  // O card do Mentor chega com `?topicId=` e sem disciplina. Sem esta ponte o
  // tema fica selecionado, mas o select de disciplina vazio trava o INICIAR.
  useEffect(() => {
    if (prefillDiscId || selectedDisc || urlTopicId == null) return;
    const found = (((topicsData as any)?.topics ?? []) as any[]).find(
      (item: any) => item.id === urlTopicId,
    );
    if (found?.disciplineId) setSelectedDisc(found.disciplineId);
  }, [prefillDiscId, selectedDisc, urlTopicId, topicsData]);
  // Só no caminho da URL: leva o card à vista e o foco ao INICIAR. No celular
  // o formulário começa abaixo da dobra; no leitor de tela, o foco era o body.
  useEffect(() => {
    if (!hasUrlTopic || urlBootRef.current || !selectedDisc || !selectedTopic)
      return;
    if (selectedTopic !== urlTopicId) return;
    urlBootRef.current = true;
    const focus = () => {
      // Estreito: ancora o topo do cartão, para o assunto aparecer antes do
      // botão. Largo: `nearest` mantém disciplina e INICIAR na mesma tela.
      const narrow = window.innerWidth < 640;
      const target = narrow ? formRef.current : iniciarRef.current;
      target?.scrollIntoView({
        block: narrow ? "start" : "nearest",
        behavior: "auto",
      });
      // Em tela estreita o INICIAR fica fora da dobra: o foco vai para o
      // primeiro controle visível, a disciplina, para o anel aparecer.
      (narrow ? discRef.current : iniciarRef.current)?.focus({
        preventScroll: true,
      });
    };
    // Carga fria pode montar antes de a janela ter foco. A retentativa só
    // age quando nada tem foco (o sintoma do BODY) e não rola a página, para
    // não roubar cursor nem arrastar o formulário ao voltar de outra janela.
    const retryFocus = () => {
      if (document.activeElement !== document.body) return;
      if (!document.hasFocus()) return;
      const narrow = window.innerWidth < 640;
      (narrow ? discRef.current : iniciarRef.current)?.focus({
        preventScroll: true,
      });
    };
    // rAF chega antes do botão habilitado em alguns renders; o timer cobre.
    const frame = requestAnimationFrame(focus);
    const timer = window.setTimeout(focus, 50);
    // Aba já ativa na montagem: o evento `focus` não vem. Se nada tem foco,
    // entra aqui; a guarda é a mesma (BODY, preventScroll, sem rolar).
    if (document.hasFocus()) retryFocus();
    // A aba pode ganhar foco depois da montagem sem disparar evento. A guarda
    // impede qualquer ação se o aluno já estiver em um campo.
    const retryInterval = window.setInterval(retryFocus, 300);
    const stopRetry = window.setTimeout(
      () => window.clearInterval(retryInterval),
      4000,
    );
    window.addEventListener("focus", retryFocus, { once: true });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.clearInterval(retryInterval);
      window.clearTimeout(stopRetry);
      window.removeEventListener("focus", retryFocus);
      // StrictMode monta o efeito duas vezes: sem devolver o marco, a segunda
      // montagem acha que já focou e o foco nunca acontece.
      urlBootRef.current = false;
    };
  }, [hasUrlTopic, selectedDisc, selectedTopic, urlTopicId]);
  const { data: revisionsData } = trpc.revision.list.useQuery(
    { completed: false },
    { enabled: !!selectedTopic },
  );
  const dashboardStatsQuery = trpc.dashboard.getStats.useQuery();
  const { data: dashboardStats } = dashboardStatsQuery;
  const totalQuestions = (
    (dashboardStats?.disciplineStats || []) as any[]
  ).reduce(
    (sum, discipline) =>
      sum + (Number(discipline.performance?.questionsResolved) || 0),
    0,
  );
  const totalCorrect = (
    (dashboardStats?.disciplineStats || []) as any[]
  ).reduce(
    (sum, discipline) =>
      sum + (Number(discipline.performance?.correctCount) || 0),
    0,
  );
  const overallAccuracy =
    totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0;
  const totalStudySeconds = (
    (dashboardStats?.disciplineStats || []) as any[]
  ).reduce(
    (sum, discipline) => sum + (Number(discipline.studyTimeSeconds) || 0),
    0,
  );
  const studyTimeLabel = (() => {
    const hours = Math.floor(totalStudySeconds / 3600);
    const minutes = Math.floor((totalStudySeconds % 3600) / 60);
    return hours > 0
      ? `${hours}h${minutes > 0 ? `${minutes}m` : ""}`
      : `${minutes}min`;
  })();
  const lastBrowserEventLabel = (() => {
    try {
      const raw = readBrowserStorage("soe_browser_last_event");
      const last = raw ? JSON.parse(raw) : null;
      return last?.at
        ? `Última captura: ${new Date(last.at).toLocaleString("pt-BR")}`
        : "Nenhum evento Browser recebido ainda.";
    } catch {
      return "Captura Browser pronta para receber eventos.";
    }
  })();

  const appSettings = ((dashboardStats as any)?.settings ?? {}) as Record<
    string,
    any
  >;
  // v6.9.15 (B): o app mede a própria política. A variante decide só o PADRÃO;
  // escolher o outro modo no setup é uma troca legítima, registrada como
  // `override` em cada tentativa (não é erro do aluno).
  const { data: me } = trpc.auth.me.useQuery();
  const experimentVariant = assignVariant(
    (me as any)?.id ?? "anon",
    EXPERIMENT_KEY,
  );
  const participantDefaultMode = variantDefaultFeedbackMode(experimentVariant);
  const feedbackMode: FeedbackMode =
    studyMode === "simulado"
      ? "block"
      : resolveFeedbackMode(totalQ, feedbackChoice ?? participantDefaultMode);
  const experimentOverride =
    feedbackChoice !== null && feedbackChoice !== participantDefaultMode;
  const selectedTopicMastery = selectedTopic
    ? appSettings.topicMastery?.[String(selectedTopic)]
    : null;
  // Fading por tópico: a base vem do domínio já registrado (acerto espaçado
  // em dias distintos); erro sem ajuda nesta sessão puxa um nível de volta.
  const assistanceLevel: AssistanceLevel = (() => {
    const masteryLevel = Number(selectedTopicMastery?.level ?? 0);
    const base: AssistanceLevel =
      masteryLevel >= 3
        ? "sozinho"
        : masteryLevel === 2
          ? "lacunas"
          : "exemplo";
    const unaidedSession = results.filter(
      (result) => result.assisted === false,
    );
    if (unaidedSession.length >= 3) {
      const sessionLevel = deriveAssistanceLevel(
        unaidedSession.map((result) => ({
          answered: true,
          correct: result.correct,
          assisted: false,
        })),
      );
      if (sessionLevel === "exemplo" && base !== "exemplo") {
        return base === "sozinho" ? "lacunas" : "exemplo";
      }
    }
    return base;
  })();
  // E5/B4: base medida real do tópico selecionado (performance registrada)
  // decide a entrada e alimenta a profundidade da ajuda pós-erro.
  const selectedTopicPerformance =
    selectedTopic == null
      ? null
      : ((topics.find((t: any) => t.id === selectedTopic) as any)
          ?.performance ?? null);
  const selectedTopicBase = topicBaseFromPerformance(selectedTopicPerformance);
  const selectedSubjectName =
    selectedDisc == null
      ? null
      : (((disciplines as any[]) ?? []).find((d: any) => d.id === selectedDisc)
          ?.name ?? null);
  const teachingEntry: TeachingEntryDecision | null =
    selectedTopic && selectedTopicName
      ? decideTeachingEntry({
          topic: selectedTopicName,
          base: selectedTopicBase,
        })
      : null;
  // E6: mesma query real da aba de redações, para expor itens/reescrita
  // nesta página sem editar o componente da aba.
  const essaysQuery = trpc.essay.list.useQuery(undefined, {
    enabled: activeTab === "essays",
  });
  // E3: na correção, o caderno do tópico pode já ter a mesma questão com a
  // resolução do professor importada na captura — é dado real da questão,
  // reusado como explicação do gabarito em vez de lacuna.
  const savedErrorsQuery = trpc.questionError.list.useQuery(
    { topicId: selectedTopic ?? undefined, limit: 200 },
    { enabled: phase === "summary" && !!selectedTopic },
  );
  const savedQuestionFor = (
    result: QuestionResult,
  ): Record<string, unknown> | null => {
    if (!result.questionId) return null;
    const norm = (value: unknown) =>
      String(value ?? "")
        .replace(/^#/, "")
        .trim();
    const items = ((savedErrorsQuery.data as any)?.items ?? []) as any[];
    return (
      items.find(
        (item) =>
          norm(item?.questionId) === norm(result.questionId) &&
          (item?.resolution ||
            item?.officialExplanation ||
            item?.distractorRationale),
      ) ?? null
    );
  };
  const modePolicy = studyModePolicy(studyMode);
  const tutorAllowedNow = modePolicy.tutorHelpDuring && !currentIsVariant;
  const savePrediction = trpc.study.savePrediction.useMutation();
  // v6.9.15 (C1): ajuda do tutor (coleira no servidor: sem gabarito no prompt).
  const tutorTurn = trpc.mentor.tutorTurn.useMutation();

  const setPerformance = trpc.topic.setPerformance.useMutation({
    onSuccess: () => {
      utils.dashboard.getStats.invalidate();
      utils.topic.list.invalidate();
    },
  });
  const addStudyTime = trpc.topic.addStudyTime.useMutation({
    onSuccess: () => {
      utils.dashboard.getStats.invalidate();
      utils.topic.list.invalidate();
    },
  });
  const markTestCompleted = trpc.revision.markCompleted.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "revision");
    },
  });
  const recordAttempt = trpc.study.recordAttempt.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "attempt");
    },
  });
  const saveQuestionError = trpc.questionError.save.useMutation({
    onSuccess: () => {
      setQSaved(true);
      toast.success("Questão registrada para diagnóstico!");
      utils.questionError.list.invalidate();
    },
    onError: (e) => toast.error("Erro ao salvar: " + e.message),
  });

  useEffect(() => {
    if (
      !shouldAutoStart ||
      autoStarted ||
      !selectedDisc ||
      !selectedTopic ||
      showQuickPick
    )
      return;
    setAutoStarted(true);
    sessionStorage.removeItem("qs_prefill");
    setStartTime(Date.now());
    setQuestionStartedAt(Date.now());
    setPhase("session");
    setCurrentIndex(0);
    setResults([]);
    setAwaitingOrigin(false);
    setElapsed(0);
  }, [
    shouldAutoStart,
    autoStarted,
    selectedDisc,
    selectedTopic,
    showQuickPick,
  ]);

  useEffect(() => {
    if (phase !== "session" || startTime === null) return;
    const iv = setInterval(
      () => setElapsed(Math.floor((Date.now() - startTime) / 1000)),
      1000,
    );
    return () => clearInterval(iv);
  }, [phase, startTime]);

  const fmt = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

  const advance = () => {
    // Depois de ajuda, a próxima questão do tópico é a variante sem ajuda.
    setCurrentIsVariant(needsUnaidedVariant({ assisted: assistedCurrent }));
    setShowPasteArea(false);
    setPasteText("");
    setParsed(null);
    setParseError("");
    setQSaved(false);
    setConfidence(null);
    setConfidenceError(false);
    setChosenAnswer(null);
    setAssistedCurrent(false);
    setInterventionsCurrent([]);
    setImmediateFeedback(null);
    setSawResult(false);
    setTutorReply(null);
    setQuestionStartedAt(Date.now());
    if (currentIndex + 1 >= totalQ) setPhase("summary");
    else setCurrentIndex((i) => i + 1);
  };

  const recordCurrentAttempt = (
    correct: boolean,
    answered = true,
    errorExplanation?: string,
  ) => {
    if (!selectedTopic) return;
    recordAttempt.mutate({
      topicId: selectedTopic,
      disciplineId: selectedDisc ?? undefined,
      answered,
      correct,
      confidence,
      confidencePhase: confidence
        ? sawResult
          ? "after_result"
          : "before_result"
        : null,
      seconds: Math.max(0, Math.round((Date.now() - questionStartedAt) / 1000)),
      source: "manual",
      assisted: assistedCurrent,
      tutorInterventions: interventionsCurrent.map((item) => item.kind),
      studyMode,
      assistanceLevel,
      chosenAnswer: chosenAnswer ?? parsed?.userAnswer ?? null,
      variantAfterHelp: currentIsVariant,
      ...(errorExplanation ? { errorExplanation } : {}),
      // v6.9.15 (B): cada tentativa leva o experimento que decidiu o padrão.
      experiment: {
        key: EXPERIMENT_KEY,
        variant: experimentVariant,
        override: experimentOverride,
      },
    } as any);
  };

  /**
   * v6.9.15 (C1): o aluno pede ajuda DURANTE a questão.
   *
   * O servidor decide o movimento (dica → princípio → explicação) e tira o
   * gabarito do prompt enquanto não houver 3 tentativas. Sem chave de IA ele
   * devolve a pergunta socrática padrão — que é o que aparece aqui.
   */
  const askTutor = (intervention: ErrorIntervention = "dica") => {
    const provider = ["claude", "gemini", "openai"].includes(
      String(appSettings.aiProvider),
    )
      ? (String(appSettings.aiProvider) as "claude" | "gemini" | "openai")
      : "gemini";
    setAssistedCurrent(true);
    setInterventionsCurrent((previous) => [
      ...previous,
      { kind: intervention, at: new Date().toISOString() },
    ]);
    // D2: contexto explícito da questão atual no payload do tutorTurn,
    // montado pelo mesmo pacote da correção (buildSessionFeedbackBundle).
    // O erro atual pode ainda não estar em `results` (aguardando a
    // auto-explicação): entra como resultado corrente, sem duplicar.
    const currentResult: QuestionResult = {
      index: currentIndex,
      correct: false,
      errorOrigin: null,
      confidence,
      sawResult,
      correctAnswer: parsed?.correctAnswer,
      userAnswer: chosenAnswer ?? parsed?.userAnswer,
      alternatives: parsed?.alternatives,
      statement: parsed?.statement,
      questionId: parsed?.questionId,
      banca: parsed?.banca,
      year: parsed?.year,
      contest: parsed?.contest,
      resolution: parsed?.resolution,
      distractorRationale: parsed?.distractorRationale,
      errorExplanation: explanation.trim() || undefined,
      assisted: true,
      tutorInterventions: [
        ...interventionsCurrent.map((item) => item.kind),
        intervention,
      ],
      chosenAnswer: chosenAnswer ?? parsed?.userAnswer ?? null,
      variantAfterHelp: currentIsVariant,
      studyMode,
    };
    const explicitContext = tutorTurnExplicitContext({
      result: currentResult,
      results: results.some((item) => item.index === currentIndex)
        ? results
        : [...results, currentResult],
      topicName: selectedTopicName,
      subjectName: selectedSubjectName,
      topicBase: selectedTopicBase,
      candidateCap,
    });
    tutorTurn.mutate(
      {
        text: errorInterventionRequest(intervention),
        // Tentativa registrada é a desta questão: erro já detectado conta;
        // antes de responder, o tutor só pode dar dica graduada.
        studentAttempts: awaitingOrigin ? 1 : 0,
        hasRegisteredAttempt: awaitingOrigin,
        attemptOutcome: awaitingOrigin ? "wrong" : null,
        studyMode,
        assistanceLevel,
        intervention,
        // Campo exato do contrato do servidor; ausente quando ainda não
        // há erro com marcada+gabarito registrados nesta questão.
        ...(explicitContext ? { explicitContext } : {}),
        question: parsed
          ? {
              id: parsed.questionId,
              statement: parsed.statement,
              alternatives: parsed.alternatives,
              correctAnswer: parsed.correctAnswer,
              // E3: resolução real da questão; a guarda do tutor a omite
              // do prompt enquanto a resposta não estiver liberada.
              explanation: parsed.resolution,
              topicName: topics.find((t: any) => t.id === selectedTopic)?.name,
            }
          : undefined,
        apiKey: String(appSettings.aiApiKey || ""),
        provider,
      } as any,
      {
        onSuccess: (data: any) =>
          setTutorReply({
            kind: String(data?.move?.kind ?? "hint"),
            reply: String(data?.reply ?? ""),
          }),
        onError: (error: any) =>
          toast.error(
            String(error?.message || "").includes("não implementado")
              ? "A ajuda do tutor precisa de conexão nesta versão."
              : error?.message || "Não consegui falar com o tutor agora.",
          ),
      },
    );
  };

  /**
   * Início do bloco (v6.9.11, B4/4.7): a previsão é registrada ANTES de
   * responder. Sem previsão não há calibração honesta.
   */
  const beginSession = () => {
    setStartTime(Date.now());
    setQuestionStartedAt(Date.now());
    setPhase("session");
    setCurrentIndex(0);
    setResults([]);
    setAwaitingOrigin(false);
    setBlockCorrected(false);
    setExplanation("");
    setExplanationError("");
    setElapsed(0);
    setJolPending(false);
    setJolRecorded(null);
    setJolValue(60);
    setTutorReply(null);
    setForecastClosed(false);
    setConfidence(null);
    setConfidenceError(false);
    setChosenAnswer(null);
    setAssistedCurrent(false);
    setInterventionsCurrent([]);
    setCurrentIsVariant(false);
    setImmediateFeedback(null);
    setPostErrorHint({});
    setPostErrorSaved([]);
    setPostErrorNote({});
    setExpandedFeedback({});
    // E5: a sessão obedece à entrada decidida pela base medida do tópico.
    setTeachingEntryUsed(teachingEntry);
    sessionStorage.removeItem("qs_prefill");
    if (totalQ >= 5 && selectedTopic) {
      savePrediction.mutate(
        {
          predictedPct: Math.max(
            0,
            Math.min(100, Math.round(predictedAccuracy)),
          ),
          questions: totalQ,
          topicId: selectedTopic,
          disciplineId: selectedDisc ?? null,
          source: "question-session",
        },
        { onSuccess: (data: any) => setPredictionId(data?.id ?? null) },
      );
    }
  };

  /** Dados reais da questão colada, para a correção e o caderno reusarem. */
  const parsedQuestionFields = () => ({
    statement: parsed?.statement,
    questionId: parsed?.questionId,
    banca: parsed?.banca,
    year: parsed?.year,
    contest: parsed?.contest,
    // E3: resolução/racional colados viajam com o resultado até a correção.
    resolution: parsed?.resolution,
    distractorRationale: parsed?.distractorRationale,
  });

  const handleAnswer = (correct: boolean) => {
    // Confiança pré-gabarito em 1 toque faz parte da tentativa registrada.
    if (!confidence && !sawResult) {
      setConfidenceError(true);
      return;
    }
    setConfidenceError(false);
    if (correct) {
      recordCurrentAttempt(true, true);
      setResults((p) => [
        ...p,
        {
          index: currentIndex,
          correct: true,
          errorOrigin: null,
          confidence,
          sawResult,
          correctAnswer: parsed?.correctAnswer,
          userAnswer: chosenAnswer ?? parsed?.userAnswer,
          alternatives: parsed?.alternatives,
          ...parsedQuestionFields(),
          assisted: assistedCurrent,
          tutorInterventions: interventionsCurrent.map((item) => item.kind),
          chosenAnswer: chosenAnswer ?? parsed?.userAnswer ?? null,
          variantAfterHelp: currentIsVariant,
          studyMode,
        },
      ]);
      if (modePolicy.feedbackTiming === "immediate_elaborative") {
        setImmediateFeedback(
          buildTaskFeedback({
            task: `a alternativa marcada${chosenAnswer ? ` (${chosenAnswer})` : ""} responde ao comando, com confiança ${confidenceLabel(confidence)?.toLowerCase() ?? "não declarada"}.`,
            process: assistedCurrent
              ? "acerto com ajuda não conta como domínio; ele pede uma variante sem ajuda."
              : "acerto sem ajuda é a evidência que retira assistência do tópico.",
            nextStep: assistedCurrent
              ? "resolva a próxima questão do tópico sem ajuda."
              : "siga para a próxima questão mantendo a confiança antes do resultado.",
          }),
        );
      } else {
        advance();
      }
    } else {
      // v6.9.11 (B3/4.6): o erro só é registrado DEPOIS da auto-explicação.
      // Sem a frase, a questão continua pendente.
      setAwaitingOrigin(true);
    }
  };

  const handleOrigin = (origin: ErrorOrigin) => {
    const text = explanation.trim();
    if (text.length < 15) {
      setExplanationError(
        "Escreva pelo menos 15 caracteres: por que a alternativa marcada está errada?",
      );
      return;
    }
    recordCurrentAttempt(false, true, text);
    setResults((p) => [
      ...p,
      {
        index: currentIndex,
        correct: false,
        errorOrigin: origin,
        confidence,
        sawResult,
        correctAnswer: parsed?.correctAnswer,
        userAnswer: chosenAnswer ?? parsed?.userAnswer,
        alternatives: parsed?.alternatives,
        ...parsedQuestionFields(),
        errorExplanation: text,
        assisted: assistedCurrent,
        tutorInterventions: interventionsCurrent.map((item) => item.kind),
        chosenAnswer: chosenAnswer ?? parsed?.userAnswer ?? null,
        variantAfterHelp: currentIsVariant,
        studyMode,
      },
    ]);
    setAwaitingOrigin(false);
    setShowPasteArea(true);
    setExplanation("");
    setExplanationError("");
  };

  /** O aluno pulou a explicação: a questão fica pendente (não concluída). */
  const skipExplanation = () => {
    setResults((p) => [
      ...p,
      {
        index: currentIndex,
        correct: false,
        errorOrigin: null,
        confidence,
        sawResult,
        correctAnswer: parsed?.correctAnswer,
        userAnswer: chosenAnswer ?? parsed?.userAnswer,
        alternatives: parsed?.alternatives,
        ...parsedQuestionFields(),
        assisted: assistedCurrent,
        tutorInterventions: interventionsCurrent.map((item) => item.kind),
        chosenAnswer: chosenAnswer ?? parsed?.userAnswer ?? null,
        variantAfterHelp: currentIsVariant,
        studyMode,
      },
    ]);
    setAwaitingOrigin(false);
    setShowPasteArea(true);
    setExplanation("");
    setExplanationError("");
  };

  const handleSaveQuestion = () => {
    if (!parsed || !selectedTopic || !selectedDisc) return;
    setResults((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      const last = next[next.length - 1];
      next[next.length - 1] = {
        ...last,
        correctAnswer: parsed.correctAnswer,
        userAnswer: parsed.userAnswer,
        alternatives: parsed.alternatives,
        statement: parsed.statement,
        questionId: parsed.questionId,
        banca: parsed.banca,
        year: parsed.year,
        contest: parsed.contest,
        resolution: parsed.resolution,
        distractorRationale: parsed.distractorRationale,
        savedQuestion: true,
      };
      return next;
    });
    const lastResult = results[results.length - 1];
    saveQuestionError.mutate({
      topicId: selectedTopic,
      disciplineId: selectedDisc,
      questionId: parsed.questionId,
      banca: parsed.banca,
      year: parsed.year,
      contest: parsed.contest,
      statement: parsed.statement,
      alternatives: parsed.alternatives,
      userAnswer: chosenAnswer ?? parsed.userAnswer,
      correctAnswer: parsed.correctAnswer,
      errorOrigin: lastResult?.errorOrigin ?? undefined,
      explanation: lastResult?.errorExplanation,
      confidence: lastResult?.confidence ?? confidence,
      confidencePhase:
        (lastResult?.confidence ?? confidence)
          ? lastResult?.sawResult
            ? "after_result"
            : "before_result"
          : null,
      chosenDistractor: chosenAnswer ?? parsed.userAnswer ?? null,
      errorInterventions: interventionsCurrent,
      // E3: resolução/racional colados vão junto para o caderno (o
      // caminho local os guarda; correções futuras os reusam).
      resolution: parsed.resolution,
      distractorRationale: parsed.distractorRationale,
    } as any);
  };

  /**
   * Correção do bloco (E3/E7): feedback elaborado e ação primária pós-erro
   * a partir dos dados reais registrados da questão. A explicação do
   * gabarito vem da resolução/comentário que a questão carrega (colada na
   * sessão ou já salva no caderno para o mesmo #id); sem esse dado, o
   * feedback declara a lacuna — a auto-explicação do aluno não é
   * disfarçada de gabarito.
   */
  const [microBank, setMicroBank] = useState<{
    topicId: number;
    questions: ReturnType<typeof toBankPracticeQuestion>[];
  } | null>(null);
  useEffect(() => {
    if (
      !selectedTopic ||
      !selectedDisc ||
      !selectedTopicName ||
      !selectedSubjectName
    )
      return;
    const topicId = Number(selectedTopic);
    const disciplineId = Number(selectedDisc);
    let active = true;
    void drawTopicBankQuestions(
      { id: topicId, name: selectedTopicName, disciplineId },
      { id: disciplineId, name: selectedSubjectName },
      8,
    )
      .then((questions) => {
        if (active)
          setMicroBank({
            topicId,
            questions: questions.map(toBankPracticeQuestion),
          });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedTopic, selectedDisc, selectedTopicName, selectedSubjectName]);

  const elaboratedFeedbackFor = (result: QuestionResult) =>
    buildSessionFeedbackBundle({
      result,
      results,
      topicName: selectedTopicName,
      subjectName: selectedSubjectName,
      topicBase: selectedTopicBase,
      candidateCap,
      savedQuestion: savedQuestionFor(result),
      bankQuestions:
        microBank?.topicId === Number(selectedTopic)
          ? microBank?.questions
          : undefined,
      // D9/B4: caderno do tópico já carregado é a fonte local de outra
      // questão real para a variante/passos da micro-sessão.
      savedQuestions: ((savedErrorsQuery.data as any)?.items ?? []) as Array<
        Record<string, unknown>
      >,
    });

  /** Ação pós-erro da correção: todo botão faz algo real, nenhum é morto. */
  const handlePostErrorAction = (
    result: QuestionResult,
    action: PostErrorActionId,
  ) => {
    if (action === "tentar_de_novo") {
      // Nova sessão do mesmo tópico, pelo mesmo caminho do INICIAR.
      if (selectedTopic && selectedDisc) beginSession();
      else
        setPostErrorNote((prev) => ({
          ...prev,
          [result.index]:
            "Sem tópico selecionado nesta tela: escolha disciplina e tema para tentar de novo.",
        }));
      return;
    }
    if (action === "dica") {
      // Dica graduada local (sobe de nível a cada clique, sem entregar).
      setPostErrorHint((prev) => {
        const atual = prev[result.index] ?? 0;
        const proximo = nextHintLevel(atual, false);
        return proximo === 0 ? prev : { ...prev, [result.index]: proximo };
      });
      return;
    }
    // caderno: já guardada abre o caderno; com texto colado, guarda de
    // verdade; sem texto, abre o caderno e diz por que não guardou sozinho.
    const jaGuardada =
      result.savedQuestion || postErrorSaved.includes(result.index);
    if (jaGuardada) {
      setActiveTab("errors");
      setPhase("setup");
      return;
    }
    if (result.statement && selectedTopic && selectedDisc) {
      saveQuestionError.mutate(
        {
          topicId: selectedTopic,
          disciplineId: selectedDisc,
          questionId: result.questionId,
          banca: result.banca,
          year: result.year,
          contest: result.contest,
          statement: result.statement,
          alternatives: result.alternatives ?? [],
          userAnswer: result.chosenAnswer ?? result.userAnswer,
          correctAnswer: result.correctAnswer,
          errorOrigin: result.errorOrigin ?? undefined,
          explanation: result.errorExplanation,
          confidence: result.confidence ?? null,
          confidencePhase: result.confidence
            ? result.sawResult
              ? "after_result"
              : "before_result"
            : null,
          chosenDistractor: result.chosenAnswer ?? result.userAnswer ?? null,
          // E3: o que a questão já carregava vai para o caderno também
          // neste caminho — sem isto a próxima correção via só a lacuna.
          resolution: result.resolution,
          distractorRationale: result.distractorRationale,
        } as any,
        {
          onSuccess: () =>
            setPostErrorSaved((prev) =>
              prev.includes(result.index) ? prev : [...prev, result.index],
            ),
        },
      );
      return;
    }
    if (postErrorNote[result.index]) {
      setActiveTab("errors");
      setPhase("setup");
      return;
    }
    setPostErrorNote((prev) => ({
      ...prev,
      [result.index]:
        "Sem o texto colado desta questão não dá para guardar automaticamente. Clique de novo para abrir o caderno de erros.",
    }));
  };

  /**
   * v6.9.15 (A): JOL — a estimativa vem DEPOIS do bloco corrigido e ANTES de
   * revelar o resultado. Ela não altera a nota: é julgamento, não resposta.
   */
  const [forecastClosed, setForecastClosed] = useState(false);

  /** Fecha a previsão feita ANTES do bloco com o resultado real (uma vez só). */
  const closeForecastPrediction = (finalPct: number) => {
    if (!predictionId || !selectedTopic) return;
    savePrediction.mutate({
      id: predictionId,
      kind: "forecast",
      predictedPct: Math.max(0, Math.min(100, Math.round(predictedAccuracy))),
      actualPct: finalPct,
      questions: totalQ,
      topicId: selectedTopic,
      disciplineId: selectedDisc ?? null,
      source: "question-session",
    });
  };

  // O bloco terminou: o resultado real já existe, então a previsão feita antes
  // fecha aqui, em qualquer modo de correção. Sem isso o card de calibração
  // ficava com "previsto antes —" enquanto o "depois" aparecia preenchido.
  useEffect(() => {
    if (phase !== "summary" || forecastClosed || !predictionId) return;
    const finalPct = totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
    setForecastClosed(true);
    closeForecastPrediction(finalPct);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, forecastClosed, predictionId]);

  const submitJolEstimate = (value: number) => {
    const estimate = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    const finalPct = totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
    setJolRecorded(estimate);
    setJolPending(false);
    setBlockCorrected(true);
    if (selectedTopic) {
      savePrediction.mutate({
        kind: "jol",
        predictedPct: estimate,
        actualPct: finalPct,
        questions: totalQ,
        topicId: selectedTopic,
        disciplineId: selectedDisc ?? null,
        source: "question-session-jol",
      });
    }
  };

  const skipJolEstimate = () => {
    setJolRecorded(null);
    setJolPending(false);
    setBlockCorrected(true);
  };

  const handleSaveSession = async () => {
    if (!selectedTopic) {
      toast.error("Selecione um tema para salvar.");
      return;
    }
    // v6.9.11 (B4/4.7): fecha a previsão com o resultado real.
    if (predictionId) {
      const finalPct =
        totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
      savePrediction.mutate({
        id: predictionId,
        predictedPct: predictedAccuracy,
        actualPct: finalPct,
        questions: totalQ,
        topicId: selectedTopic,
        disciplineId: selectedDisc ?? null,
        source: "question-session",
      });
    }
    const correct = results.filter((r) => r.correct).length;
    const wrong = results.filter((r) => !r.correct).length;
    try {
      const cur = (topicsData as any)?.topics?.find(
        (t: any) => t.id === selectedTopic,
      );
      const prev = cur?.performance;
      await setPerformance.mutateAsync({
        topicId: selectedTopic,
        correctCount: (prev?.correctCount ?? 0) + correct,
        errorCount: (prev?.errorCount ?? 0) + wrong,
        errorByAttention:
          (prev?.errorByAttention ?? 0) +
          results.filter((r) => r.errorOrigin === "attention").length,
        errorByForgetting:
          (prev?.errorByForgetting ?? 0) +
          results.filter((r) => r.errorOrigin === "forgetting").length,
        errorByTheory:
          (prev?.errorByTheory ?? 0) +
          results.filter((r) => r.errorOrigin === "theory").length,
        errorByTrap:
          (prev?.errorByTrap ?? 0) +
          results.filter((r) => r.errorOrigin === "trap").length,
      });
      if (elapsed > 0)
        await addStudyTime.mutateAsync({
          topicId: selectedTopic,
          seconds: elapsed,
        });
      const today = formatDateForDb(new Date());
      const nextTest = (revisionsData ?? [])
        .filter(
          (r: any) =>
            r.topicId === selectedTopic &&
            r.type === "test" &&
            !r.completed &&
            r.scheduledDate <= today,
        )
        .sort((a: any, b: any) =>
          (b.scheduledDate || "").localeCompare(a.scheduledDate || ""),
        )[0];
      if (nextTest)
        await markTestCompleted.mutateAsync({
          id: nextTest.id,
          completed: true,
        });
      toast.success(`Sessão salva! ${correct}/${totalQ} acertos.`);
      navigate("/");
    } catch {
      toast.error("Erro ao salvar sessão.");
    }
  };

  const correctCount = results.filter((r) => r.correct).length;
  const wrongCount = results.filter((r) => !r.correct).length;
  const accuracy =
    results.length > 0 ? Math.round((correctCount / results.length) * 100) : 0;
  const progress = (currentIndex / totalQ) * 100;

  const isFocus =
    ((dashboardStats as any)?.settings?.uiMode ?? "focused") !== "complete";
  const segValue =
    activeTab === "session"
      ? "session"
      : activeTab === "errors"
        ? "errors"
        : "browser";

  const TabNav = () => (
    <div className="flex gap-1 p-1.5 rounded-2xl bg-secondary/40 border border-border w-full overflow-x-auto no-scrollbar">
      {[
        { id: "browser", label: "Browser", icon: Globe },
        { id: "errors", label: "Erros", icon: ClipboardX },
        { id: "subjetivas", label: "Subjetivas", icon: PenLine },
        { id: "essays", label: "Redações", icon: FileText },
      ].map((t) => (
        <button
          key={t.id}
          onClick={() => setActiveTab(t.id as any)}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap ${activeTab === t.id ? "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"}`}
        >
          <t.icon className="h-4 w-4" /> {t.label}
        </button>
      ))}
    </div>
  );

  if (phase === "setup") {
    return (
      <div className="mx-auto w-full max-w-[1160px] space-y-6 pb-12">
        {isFocus ? (
          <PageTitle
            title="Treinos"
            subtitle="Abra o Browser, responda e deixe o SOE registrar cada acerto e erro."
            actions={
              <>
                <SegmentedControl
                  value={segValue}
                  onChange={(value) => setActiveTab(value as any)}
                  options={[
                    { value: "browser", label: "Questões" },
                    { value: "session", label: "Sessões" },
                    { value: "errors", label: "Erros" },
                  ]}
                />
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("browser");
                    void openBrowser(pushTokenRef.current);
                  }}
                  className="flex min-h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <Play size={14} /> Abrir Browser
                </button>
              </>
            }
          />
        ) : (
          <PageHeader
            eyebrow="Execução"
            title="Treinos"
            description="Abra o Browser, responda e deixe o SOE registrar cada acerto e erro."
            actions={<TabNav />}
          />
        )}

        {(disciplinesQuery.isLoading && !disciplines) ||
        (dashboardStatsQuery.isLoading && !dashboardStats) ? (
          <QueryLoading label="Carregando seus treinos..." />
        ) : (disciplinesQuery.isError && !disciplines) ||
          (dashboardStatsQuery.isError && !dashboardStats) ? (
          <QueryError
            message="Não foi possível carregar seus treinos."
            onRetry={() => {
              void disciplinesQuery.refetch();
              void dashboardStatsQuery.refetch();
            }}
          />
        ) : null}

        <div
          className={
            dashboardStats ? "grid grid-cols-2 gap-3 lg:grid-cols-4" : "hidden"
          }
        >
          {[
            {
              label: "Questões resolvidas",
              value: totalQuestions,
              icon: Target,
            },
            {
              label: "Acurácia geral",
              value: `${overallAccuracy}%`,
              icon: BarChart2,
            },
            { label: "Tempo de estudo", value: studyTimeLabel, icon: Clock },
            {
              label: "Temas catalogados",
              value: dashboardStats?.totalTopics || 0,
              icon: BookOpen,
            },
          ].map((item) => (
            <Card key={item.label} className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground">
                <item.icon size={13} />
                <span className="text-[10.5px] font-medium">{item.label}</span>
              </div>
              <p className="apple-num mt-2 text-[21px] font-semibold leading-7 text-foreground">
                {item.value}
              </p>
            </Card>
          ))}
        </div>

        {activeTab === "session" && (
          <>
            <div className="soe-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-[var(--primary-border)] bg-[var(--primary-bg-subtle)]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--primary-bg-subtle)] border border-[var(--primary-border)] flex items-center justify-center">
                  <Globe className="w-5 h-5 text-[var(--primary)]" />
                </div>
                <div>
                  <p className="text-xs font-black uppercase tracking-wider">
                    Fluxo principal: Browser
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Abra o Browser dentro do SOE. Cada acerto/erro volta
                    automaticamente para o seu histórico.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActiveTab("browser")}
                  className="min-h-11 px-3 rounded-xl border border-border text-[9px] font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground"
                >
                  Voltar ao Browser
                </button>
                <button
                  onClick={() => void openBrowser(pushTokenRef.current)}
                  className="min-h-11 px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:opacity-90 transition-all active:scale-95"
                >
                  <ExternalLink className="w-4 h-4" /> Abrir Browser
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-7 space-y-6">
                <div ref={formRef} className="soe-card p-6 space-y-6">
                  <div className="flex items-center gap-3 border-b border-border/60 pb-4">
                    <Play className="w-5 h-5 text-[var(--primary)]" />
                    <h3 className="font-black text-sm uppercase tracking-widest">
                      Registro manual (opcional)
                    </h3>
                  </div>

                  {hasUrlTopic &&
                    selectedDisc == null &&
                    topicsData != null &&
                    !topics.some((item: any) => item.id === urlTopicId) && (
                      <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-[12px] leading-[1.5] text-amber-700 dark:text-amber-300">
                        Esse assunto não existe mais. Escolha disciplina e tema.
                      </div>
                    )}

                  {prefillTopicName && selectedTopic && (
                    <div className="p-4 rounded-2xl bg-[var(--primary-bg-subtle)] border border-[var(--primary-border)] flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-[var(--primary-bg-subtle)] flex items-center justify-center">
                          <Zap className="w-5 h-5 text-[var(--primary)]" />
                        </div>
                        <div>
                          <p className="text-[10px] font-black opacity-50 uppercase">
                            Agendado
                          </p>
                          <p className="text-sm font-black">
                            {prefillTopicName}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setSelectedTopic(null);
                          sessionStorage.removeItem("qs_prefill");
                        }}
                        className="text-[10px] font-black uppercase text-[var(--primary)] px-3 py-1.5 rounded-lg border border-[var(--primary-border)] hover:bg-[var(--primary-bg-subtle)] transition-all"
                      >
                        Trocar
                      </button>
                    </div>
                  )}

                  <div role="status" aria-live="polite" className="sr-only">
                    {hasUrlTopic && selectedDisc != null && selectedTopicName
                      ? `Assunto ${selectedTopicName} preenchido. Já dá para iniciar.`
                      : ""}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label
                        htmlFor="discipline-select"
                        className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2"
                      >
                        Disciplina
                      </label>
                      <select
                        id="discipline-select"
                        ref={discRef}
                        data-testid="discipline-select"
                        className="w-full px-4 py-3 rounded-2xl bg-secondary/40 border border-border font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2 focus:ring-offset-background"
                        value={selectedDisc ?? ""}
                        disabled={disciplinesQuery.isLoading && !disciplines}
                        onChange={(e) => {
                          setSelectedDisc(
                            e.target.value ? Number(e.target.value) : null,
                          );
                          setSelectedTopic(null);
                        }}
                      >
                        <option value="" className="bg-card text-foreground">
                          {disciplinesQuery.isLoading && !disciplines
                            ? "Carregando disciplinas..."
                            : disciplinesQuery.isError && !disciplines
                              ? "Erro ao carregar disciplinas"
                              : "Selecionar..."}
                        </option>
                        {(disciplines as any[])?.map((d) => (
                          <option
                            key={d.id}
                            value={d.id}
                            className="bg-card text-foreground"
                          >
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label
                        htmlFor="topic-select"
                        className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2"
                      >
                        Tema / Assunto
                      </label>
                      <select
                        id="topic-select"
                        data-testid="topic-select"
                        className="w-full px-4 py-3 rounded-2xl bg-secondary/40 border border-border font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2 focus:ring-offset-background disabled:opacity-20"
                        value={selectedTopic ?? ""}
                        onChange={(e) =>
                          setSelectedTopic(
                            e.target.value ? Number(e.target.value) : null,
                          )
                        }
                        disabled={!selectedDisc || topicsQuery.isLoading}
                      >
                        <option value="" className="bg-card text-foreground">
                          {selectedDisc && topicsQuery.isLoading
                            ? "Carregando temas..."
                            : selectedDisc && topicsQuery.isError
                              ? "Erro ao carregar temas"
                              : "Selecionar..."}
                        </option>
                        {topics.map((t: any) => (
                          <option
                            key={t.id}
                            value={t.id}
                            className="bg-card text-foreground"
                          >
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2">
                      Quantidade de Questões
                    </label>
                    <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                      {[5, 10, 15, 20, 30, 50].map((n) => (
                        <button
                          key={n}
                          onClick={() => setTotalQ(n)}
                          className={`min-h-11 py-2 rounded-xl text-xs font-black transition-all ${totalQ === n ? "bg-[var(--primary)] text-[var(--primary-foreground)]" : "bg-secondary/40 opacity-40 hover:opacity-100"}`}
                          style={{ color: "var(--app-fg)" }}
                        >
                          {n}
                        </button>
                      ))}
                      <input
                        type="number"
                        value={totalQ}
                        onChange={(e) =>
                          setTotalQ(Math.max(1, parseInt(e.target.value) || 1))
                        }
                        className="bg-secondary/40 border border-border rounded-xl px-2 text-center text-xs font-black"
                      />
                    </div>
                  </div>

                  {selectedTopic && (
                    <div className="space-y-2 rounded-2xl border border-border bg-secondary/20 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <label className="text-[10px] font-black uppercase tracking-widest opacity-50">
                          Modo de estudo
                        </label>
                        <span className="text-[10px] font-bold opacity-40">
                          assistência: {ASSISTANCE_LABELS[assistanceLevel]}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {STUDY_MODES.map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setStudyMode(mode)}
                            className={`rounded-xl px-3 py-2 text-[10px] font-black uppercase tracking-wider transition-colors ${
                              studyMode === mode
                                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                : "bg-secondary/40 opacity-50 hover:opacity-100"
                            }`}
                          >
                            {studyModeLabel(mode)}
                          </button>
                        ))}
                      </div>
                      <p className="text-[10px] opacity-50">
                        {modePolicy.description}
                      </p>
                    </div>
                  )}

                  {selectedTopic && totalQ >= 5 && (
                    <div className="space-y-2 rounded-2xl border border-border bg-secondary/20 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <label className="text-[10px] font-black uppercase tracking-widest opacity-50">
                          Quantas dessas você acha que acerta?
                        </label>
                        <span className="text-sm font-black tabular-nums text-[var(--primary)]">
                          {predictedAccuracy}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={predictedAccuracy}
                        onChange={(e) =>
                          setPredictedAccuracy(Number(e.target.value))
                        }
                        className="w-full accent-[var(--primary)]"
                      />
                      <p className="text-[10px] opacity-50">
                        A previsão entra na calibração (previsto × obtido).
                        Errar a previsão também é informação.
                      </p>
                    </div>
                  )}

                  {selectedTopic && totalQ >= 5 && (
                    <div className="space-y-2 rounded-2xl border border-border bg-secondary/20 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <label className="text-[10px] font-black uppercase tracking-widest opacity-50">
                          Correção do bloco
                        </label>
                        <span className="text-[10px] font-bold opacity-40">
                          {experimentOverride
                            ? "troca registrada"
                            : "padrão do experimento"}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {(["block", "immediate"] as FeedbackMode[]).map(
                          (mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setFeedbackChoice(mode)}
                              className={`rounded-xl px-3 py-2 text-[10px] font-black uppercase tracking-wider transition-colors ${
                                feedbackMode === mode
                                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                                  : "bg-secondary/40 opacity-50 hover:opacity-100"
                              }`}
                            >
                              {feedbackModeLabel(mode)}
                            </button>
                          ),
                        )}
                      </div>
                      <p className="text-[10px] opacity-50">
                        O SOE mede as duas políticas nas suas próprias
                        tentativas. Trocar é permitido — e fica registrado.
                      </p>
                    </div>
                  )}

                  {selectedTopic &&
                    !pretestDone &&
                    Number(selectedTopicMastery?.level ?? 0) === 0 && (
                      <PretestDiagnostic
                        topicId={selectedTopic}
                        topicName={
                          topics.find((t: any) => t.id === selectedTopic)?.name
                        }
                        disciplineId={selectedDisc}
                        onDone={() => setPretestDone(true)}
                      />
                    )}

                  {teachingEntry && (
                    <div
                      data-testid="teaching-entry"
                      className="space-y-2 rounded-2xl border border-border bg-secondary/20 p-4"
                    >
                      <p className="text-[10px] font-black uppercase tracking-widest opacity-50">
                        Entrada do tópico:{" "}
                        {teachingEntry.entry === "mini_explicacao_primeiro"
                          ? "mini-explicação primeiro"
                          : "questão primeiro"}
                      </p>
                      <p className="text-[11px] leading-5 opacity-80">
                        {teachingEntry.reason}.
                      </p>
                      {teachingEntry.entry === "mini_explicacao_primeiro" && (
                        <p
                          data-testid="mini-explicacao"
                          className="text-[11px] leading-5 opacity-80"
                        >
                          Mini-explicação de {selectedTopicName}
                          {selectedSubjectName
                            ? ` (${selectedSubjectName})`
                            : ""}
                          :{" "}
                          {selectedTopicBase
                            ? `sua base medida é de ${selectedTopicBase.attempts} questões com ${selectedTopicBase.accuracyPct.toFixed(0)}% de acerto`
                            : "ainda não há questão medida neste tópico"}
                          {selectedTopicPerformance
                            ? `; erros registrados por origem — atenção ${Number(selectedTopicPerformance.errorByAttention) || 0}, esquecimento ${Number(selectedTopicPerformance.errorByForgetting) || 0}, teoria ${Number(selectedTopicPerformance.errorByTheory) || 0}, pegadinha ${Number(selectedTopicPerformance.errorByTrap) || 0}`
                            : ""}
                          . Antes da primeira questão, fixe o critério do tópico
                          e só então responda; sem teoria registrada aqui, não
                          invento conteúdo — a explicação completa sai do seu
                          erro na correção.
                        </p>
                      )}
                    </div>
                  )}

                  <button
                    className="w-full h-14 rounded-2xl bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-xs uppercase tracking-widest shadow-xl shadow-[var(--primary-shadow)] active:scale-[0.98] transition-all flex items-center justify-center gap-2 disabled:opacity-20 disabled:grayscale"
                    ref={iniciarRef}
                    disabled={!selectedDisc || !selectedTopic}
                    onClick={beginSession}
                  >
                    <Play className="w-5 h-5 fill-[var(--primary-foreground)]" />{" "}
                    INICIAR
                  </button>
                </div>
              </div>

              <div className="lg:col-span-5 space-y-6">
                <div className="soe-card p-6 relative overflow-hidden">
                  <div className="absolute top-0 right-0 p-4 opacity-5">
                    <Timer className="w-20 h-20" />
                  </div>
                  <div className="flex items-center gap-2 mb-4">
                    <Timer className="w-4 h-4 text-[var(--primary)]" />
                    <h3 className="text-[10px] font-black uppercase tracking-widest text-[var(--primary)]">
                      Timer de Estudo
                    </h3>
                  </div>
                  <StudyTimer />
                </div>

                <div className="soe-card p-6 bg-gradient-to-br from-emerald-500/5 to-transparent border-emerald-500/10">
                  <h4 className="font-black text-xs uppercase tracking-widest text-emerald-500 mb-2">
                    Por que registrar aqui?
                  </h4>
                  <p className="text-xs opacity-60 leading-relaxed">
                    Ao registrar suas questões manualmente ou pelo browser, o
                    SOE constrói seu
                    <strong> Mapa de Calor de Performance</strong>, permitindo
                    que a IA identifique seus pontos fracos automaticamente.
                  </p>
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === "browser" && (
          <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
              <div className="space-y-4">
                <div className="soe-card p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-3">
                      <div className="rounded-md bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))] p-2 text-primary">
                        <Globe className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold">
                            Treino Browser
                          </h2>
                          <span className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--accent-green)_30%,var(--border))] bg-[color-mix(in_srgb,var(--accent-green)_8%,var(--card))] px-2 py-0.5 text-[8px] font-bold uppercase tracking-wider text-[var(--accent-green)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-green)]" />
                            captura ativa
                          </span>
                        </div>
                        <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-muted-foreground">
                          Abra o Browser pelo SOE, responda normalmente e cada
                          acerto/erro volta automaticamente para seu histórico.
                          O aluno só estuda; o sistema registra.
                        </p>
                      </div>
                    </div>
                    <Button
                      onClick={() => void openBrowser(pushTokenRef.current)}
                      className="h-9 flex-shrink-0 text-[10px]"
                    >
                      <ExternalLink className="mr-2 h-3.5 w-3.5" /> Abrir
                      Browser
                    </Button>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-[9px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Wifi className="h-3 w-3" /> {lastBrowserEventLabel}
                    </span>
                    <button
                      onClick={() => setActiveTab("session")}
                      className="ml-auto font-semibold text-primary hover:underline"
                    >
                      Treino manual (opcional)
                    </button>
                  </div>
                </div>

                <div className="soe-card p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Como funciona
                    </h2>
                    <span className="text-[9px] text-muted-foreground">
                      3 passos
                    </span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {[
                      {
                        n: "1",
                        title: "Abra o Browser",
                        text: "Use o botão acima. O SOE mantém sua sessão e o token de captura.",
                      },
                      {
                        n: "2",
                        title: "Responda",
                        text: "Acertos, erros e tempo são registrados sem você preencher nada.",
                      },
                      {
                        n: "3",
                        title: "Veja o recibo",
                        text: "Ao encerrar, o sistema mostra o que mudou e qual é o próximo passo.",
                      },
                    ].map((step) => (
                      <div
                        key={step.n}
                        className="rounded-md border border-border bg-secondary/20 p-3"
                      >
                        <span className="flex h-6 w-6 items-center justify-center rounded bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))] text-[9px] font-bold text-primary">
                          {step.n}
                        </span>
                        <p className="mt-2 text-[11px] font-semibold">
                          {step.title}
                        </p>
                        <p className="mt-1 text-[9.5px] leading-relaxed text-muted-foreground">
                          {step.text}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="soe-card p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Atalhos de treino
                    </h2>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      {
                        label: "Simulado",
                        icon: ClipboardX,
                        action: () => navigate("/simulado"),
                      },
                      {
                        label: "Erros",
                        icon: XCircle,
                        action: () => setActiveTab("errors"),
                      },
                      {
                        label: "Subjetivas",
                        icon: PenLine,
                        action: () => setActiveTab("subjetivas"),
                      },
                      {
                        label: "Redações",
                        icon: FileText,
                        action: () => setActiveTab("essays"),
                      },
                    ].map((item) => (
                      <button
                        key={item.label}
                        onClick={item.action}
                        className="flex items-center gap-2 rounded-md border border-border bg-secondary/20 px-3 py-2.5 text-left text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                      >
                        <item.icon className="h-3.5 w-3.5" /> {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <aside className="space-y-4">
                <div className="soe-card p-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                      Sessão de hoje
                    </h2>
                    <span className="text-[9px] text-muted-foreground">
                      Browser
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {[
                      { label: "Questões", value: totalQuestions },
                      { label: "Acurácia", value: `${overallAccuracy}%` },
                      { label: "Tempo", value: studyTimeLabel },
                      {
                        label: "Temas",
                        value: dashboardStats?.totalTopics || 0,
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="rounded border border-border bg-secondary/20 p-2.5"
                      >
                        <span className="block text-[7.5px] font-semibold uppercase tracking-wide text-muted-foreground">
                          {item.label}
                        </span>
                        <b className="text-sm font-semibold">{item.value}</b>
                      </div>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    className="mt-3 h-8 w-full text-[10px]"
                    onClick={() => navigate("/statistics")}
                  >
                    <BarChart2 className="mr-2 h-3.5 w-3.5" /> Ver estatísticas
                  </Button>
                </div>

                <div className="soe-card p-4">
                  <h2 className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                    Captura Browser
                  </h2>
                  <p className="mt-2 text-[9.5px] leading-relaxed text-muted-foreground">
                    {lastBrowserEventLabel}
                  </p>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-secondary">
                    <div className="h-full w-full rounded-full bg-[var(--accent-green)] opacity-40" />
                  </div>
                  <p className="mt-2 text-[8.5px] text-muted-foreground">
                    Se a data não atualizar, abra o Browser por este botão e
                    verifique a extensão.
                  </p>
                </div>
              </aside>
            </div>

            <MobileBrowser pushToken={pushTokenData?.token || ""} />
          </div>
        )}

        {activeTab === "errors" && <QuestionErrors />}
        {activeTab === "subjetivas" && <SubjectiveAnswersTab />}
        {activeTab === "essays" && (
          <>
            <EssaysTab />
            {(() => {
              const essays = ((essaysQuery.data as any[]) ?? []).filter(
                (essay: any) => essay?.correction,
              );
              const latest = essays[essays.length - 1];
              if (!latest) return null;
              const items = buildEssayItemsFromCorrection(latest).map((item) =>
                essayDecisions[item.id]
                  ? decideEssayItem(item, essayDecisions[item.id])
                  : item,
              );
              return (
                <div
                  data-testid="essay-action-items"
                  className="soe-card mt-6 space-y-3 p-6"
                >
                  <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-muted-foreground">
                    Itens acionáveis da correção — {latest.title}
                  </h3>
                  <p className="text-[11px] leading-5 opacity-70">
                    Aprove ou conteste item a item; reescreva o trecho e a
                    mudança é medida contra a ação sugerida, sem nota inventada.
                  </p>
                  {items.length === 0 && (
                    <p className="text-[11px] opacity-60">
                      A correção registrada não traz desvios nem plano de
                      melhoria para virar item.
                    </p>
                  )}
                  {items.map((item) => {
                    const rewrite = essayRewrites[item.id] ?? "";
                    const measurement = rewrite
                      ? measureRewrite({
                          item,
                          before: item.excerpt,
                          after: rewrite,
                        })
                      : null;
                    return (
                      <div
                        key={item.id}
                        data-testid={`essay-item-${item.id}`}
                        className="space-y-2 rounded-lg border border-border/60 bg-secondary/10 p-3"
                      >
                        <p className="text-[11px] leading-5">
                          <span className="font-black uppercase tracking-wider opacity-60">
                            Trecho:{" "}
                          </span>
                          “{item.excerpt}”
                        </p>
                        <p className="text-[11px] leading-5 opacity-80">
                          {item.issue} → {item.suggestedAction}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-black uppercase tracking-wider opacity-60">
                            {item.status}
                          </span>
                          <button
                            type="button"
                            data-testid={`essay-approve-${item.id}`}
                            onClick={() =>
                              setEssayDecisions(
                                updateEssayItemDecision(
                                  item.id,
                                  decideEssayItem(item, "aprovado")
                                    .status as "aprovado",
                                ),
                              )
                            }
                            className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
                          >
                            Aprovar item
                          </button>
                          <button
                            type="button"
                            data-testid={`essay-contest-${item.id}`}
                            onClick={() =>
                              setEssayDecisions(
                                updateEssayItemDecision(
                                  item.id,
                                  decideEssayItem(item, "contestado")
                                    .status as "contestado",
                                ),
                              )
                            }
                            className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
                          >
                            Contestar item
                          </button>
                        </div>
                        <textarea
                          data-testid={`essay-rewrite-${item.id}`}
                          value={rewrite}
                          onChange={(event) =>
                            setEssayRewrites(
                              updateEssayRewrite(item.id, event.target.value),
                            )
                          }
                          placeholder="Reescreva o trecho aqui"
                          className="w-full rounded-xl border border-border bg-secondary/40 px-3 py-2 text-[11px]"
                        />
                        {measurement && (
                          <p
                            data-testid={`essay-rewrite-measure-${item.id}`}
                            className="text-[11px] leading-5 opacity-80"
                          >
                            Reescrita medida: {measurement.text}.
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </>
        )}
      </div>
    );
  }

  if (phase === "session") {
    const topicName = topics.find((t: any) => t.id === selectedTopic)?.name;
    const discName = (disciplines as any[])?.find(
      (d) => d.id === selectedDisc,
    )?.name;

    return (
      <div className="max-w-2xl mx-auto space-y-6 pb-20">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[var(--primary)]">
              {topicName ?? discName}
            </p>
            <p className="text-[10px] font-bold uppercase tracking-widest opacity-50">
              {modePolicy.label} · assistência{" "}
              {ASSISTANCE_LABELS[assistanceLevel]}
              {currentIsVariant ? " · variante sem ajuda" : ""}
            </p>
            <h2 className="text-4xl font-black tracking-tight">
              Questão {currentIndex + 1}{" "}
              <span className="opacity-20">/ {totalQ}</span>
            </h2>
          </div>
          <div className="flex items-center gap-4">
            <div className="flex flex-col items-end">
              <p className="text-[10px] font-black opacity-40 uppercase">
                Cronômetro
              </p>
              <p className="text-2xl font-black tabular-nums font-mono text-[var(--primary)]">
                {fmt(elapsed)}
              </p>
            </div>
          </div>
        </div>

        <div className="h-1.5 rounded-full bg-secondary/40 overflow-hidden">
          <div
            className="h-full bg-[var(--primary)] shadow-[0_0_15px_var(--primary-shadow)] transition-all duration-500"
            style={{ width: `${progress}%` }}
          />
        </div>

        {teachingEntryUsed?.entry === "mini_explicacao_primeiro" &&
          currentIndex === 0 && (
            <div
              data-testid="teaching-entry-session"
              className="rounded-2xl border border-border bg-secondary/20 p-4 text-[11px] leading-5 opacity-80"
            >
              Mini-explicação primeiro em {teachingEntryUsed.topic}:{" "}
              {teachingEntryUsed.reason}. Fixe o critério do tópico antes de
              responder esta primeira questão.
            </div>
          )}

        <div className="grid grid-cols-3 gap-4">
          {[
            {
              label: "Acertos",
              value: correctCount,
              color: "text-emerald-500",
              bg: "bg-emerald-500/5",
            },
            {
              label: "Erros",
              value: wrongCount,
              color: "text-rose-500",
              bg: "bg-rose-500/5",
            },
            {
              label: "Taxa",
              value: `${accuracy}%`,
              color: "text-sky-500",
              bg: "bg-sky-500/5",
            },
          ].map((s) => (
            <div
              key={s.label}
              className={`rounded-2xl p-4 text-center border border-border/60 ${s.bg}`}
            >
              <p className="text-[9px] font-black uppercase tracking-widest opacity-40 mb-1">
                {s.label}
              </p>
              <p className={`text-2xl font-black ${s.color}`}>{s.value}</p>
            </div>
          ))}
        </div>

        {!awaitingOrigin && !showPasteArea && !immediateFeedback && (
          <div className="soe-card p-10 space-y-8 flex flex-col items-center">
            <div className="w-20 h-20 rounded-2xl bg-secondary/40 border border-border flex items-center justify-center">
              <span className="text-3xl font-black opacity-30">
                #{currentIndex + 1}
              </span>
            </div>

            <div className="text-center space-y-2">
              <h3 className="text-xl font-black">Qual o resultado?</h3>
              <p className="text-sm opacity-50">
                Marque a confiança antes de registrar o gabarito no SOE.
              </p>
            </div>

            <div className="w-full space-y-2 rounded-lg border border-border/70 bg-secondary/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                  Sua confiança
                </p>
                <label className="flex cursor-pointer items-center gap-1.5 text-[9px] font-semibold text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={sawResult}
                    onChange={(e) => setSawResult(e.target.checked)}
                    className="h-3 w-3 accent-[var(--primary)]"
                  />
                  Já vi o gabarito
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {CONFIDENCE_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    onClick={() => {
                      setConfidenceError(false);
                      setConfidence((prev) =>
                        prev === item.value ? null : item.value,
                      );
                    }}
                    className={`rounded-md border py-2 text-[10px] font-bold uppercase tracking-wider transition-colors ${
                      confidence === item.value
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="text-[9px] text-muted-foreground/70">
                {confidenceError
                  ? "Marque a confiança em 1 toque antes de registrar o resultado."
                  : sawResult
                    ? "Marcado como pós-gabarito: não entra na calibração."
                    : "Confiança antes do gabarito: erro seguro volta primeiro no reteste variante."}
              </p>
              <div className="flex items-center gap-2 pt-1">
                <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                  Alternativa marcada
                </p>
                <div className="flex gap-1">
                  {["A", "B", "C", "D", "E"].map((letter) => (
                    <button
                      key={letter}
                      type="button"
                      onClick={() =>
                        setChosenAnswer((prev) =>
                          prev === letter ? null : letter,
                        )
                      }
                      className={`h-7 w-7 rounded-md border text-[10px] font-bold transition-colors ${
                        chosenAnswer === letter
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {letter}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="w-full space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                  {currentIsVariant
                    ? "Variante sem ajuda: registre a tentativa sozinho."
                    : tutorAllowedNow
                      ? "Travou na questão? Ajuda conta como assistido."
                      : `Modo ${modePolicy.label}: sem ajuda durante a questão.`}
                </p>
                {tutorAllowedNow && (
                  <div className="flex gap-1.5">
                    {ERROR_INTERVENTIONS.filter(
                      (item) => item.kind !== "por_que_errei",
                    ).map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        onClick={() => askTutor(item.kind)}
                        disabled={tutorTurn.isPending}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[10px] font-bold text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                      >
                        <MessageSquare className="h-3 w-3" />
                        {tutorTurn.isPending ? "Pensando…" : item.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {tutorReply && (
                <div
                  role="note"
                  data-testid="tutor-reply"
                  className="rounded-lg border border-border bg-secondary/20 p-3"
                >
                  <p className="text-[9px] font-black uppercase tracking-widest text-[var(--primary)]">
                    {TUTOR_MOVE_LABELS[tutorReply.kind] ?? "Dica"} do tutor
                  </p>
                  <p className="mt-1 text-[11.5px] leading-5 opacity-80">
                    {tutorReply.reply}
                  </p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4 w-full">
              <button
                onClick={() => handleAnswer(true)}
                className="py-6 md:py-8 rounded-2xl bg-emerald-500 text-white font-black text-lg flex flex-col items-center gap-3 shadow-xl shadow-emerald-500/20 active:scale-[0.95] transition-all group"
              >
                <CheckCircle2 className="w-10 h-10 group-hover:scale-110 transition-transform" />{" "}
                ACERTEI
              </button>
              <button
                onClick={() => handleAnswer(false)}
                className="py-6 md:py-8 rounded-2xl bg-rose-500 text-white font-black text-lg flex flex-col items-center gap-3 shadow-xl shadow-rose-500/20 active:scale-[0.95] transition-all group"
              >
                <XCircle className="w-10 h-10 group-hover:scale-110 transition-transform" />{" "}
                ERREI
              </button>
            </div>

            <button
              onClick={() => {
                recordCurrentAttempt(false, false);
                setResults((p) => [
                  ...p,
                  {
                    index: currentIndex,
                    correct: false,
                    errorOrigin: null,
                    confidence: null,
                    sawResult,
                    assisted: assistedCurrent,
                    variantAfterHelp: currentIsVariant,
                    studyMode,
                  },
                ]);
                advance();
              }}
              className="flex items-center gap-2 text-xs font-black uppercase tracking-widest opacity-30 hover:opacity-100 transition-opacity"
            >
              <SkipForward className="w-4 h-4" /> Pular Questão
            </button>
          </div>
        )}

        {immediateFeedback && (
          <div className="soe-card p-8 space-y-4">
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[var(--primary)]">
              Feedback · {modePolicy.label}
            </p>
            <p className="text-sm leading-6 opacity-80">{immediateFeedback}</p>
            <button
              type="button"
              onClick={advance}
              className="w-full rounded-2xl bg-[var(--primary)] px-6 py-4 text-xs font-black uppercase tracking-widest text-[var(--primary-foreground)]"
            >
              {assistedCurrent
                ? "Questão variante sem ajuda"
                : "Próxima questão"}
            </button>
          </div>
        )}

        {awaitingOrigin && (
          <div className="soe-card p-8 space-y-6 border-rose-500/30 bg-rose-500/5 animate-in zoom-in-95 duration-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-rose-500 rounded-lg">
                <XCircle className="w-5 h-5 text-white" />
              </div>
              <h3 className="font-black text-lg">O que causou o erro?</h3>
            </div>
            {!currentIsVariant && studyMode !== "simulado" && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {ERROR_INTERVENTIONS.map((item) => (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => askTutor(item.kind)}
                      disabled={tutorTurn.isPending}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[10px] font-bold text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                    >
                      <MessageSquare className="h-3 w-3" />
                      {tutorTurn.isPending ? "Pensando…" : item.label}
                    </button>
                  ))}
                </div>
                {tutorReply && (
                  <div
                    role="note"
                    data-testid="tutor-reply-error"
                    className="rounded-lg border border-border bg-secondary/20 p-3"
                  >
                    <p className="text-[9px] font-black uppercase tracking-widest text-[var(--primary)]">
                      {TUTOR_MOVE_LABELS[tutorReply.kind] ?? "Dica"} do tutor
                    </p>
                    <p className="mt-1 text-[11.5px] leading-5 opacity-80">
                      {tutorReply.reply}
                    </p>
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {ERROR_ORIGINS.map((o) => {
                const Icon = o.icon;
                return (
                  <button
                    key={o.id}
                    onClick={() => handleOrigin(o.id)}
                    className="p-4 rounded-2xl text-left transition-all active:scale-95 border border-border bg-secondary/40 hover:bg-secondary/60 group"
                  >
                    <div className="flex items-center gap-3 mb-2">
                      <div
                        className="p-1.5 rounded-lg transition-colors"
                        style={{ background: `${o.color}22` }}
                      >
                        <Icon className="w-4 h-4" style={{ color: o.color }} />
                      </div>
                      <span
                        className="font-black text-sm uppercase tracking-widest"
                        style={{ color: o.color }}
                      >
                        {o.label}
                      </span>
                    </div>
                    <p className="text-[11px] opacity-50 font-medium leading-relaxed">
                      {o.desc}
                    </p>
                  </button>
                );
              })}
            </div>
            <div className="space-y-2 rounded-xl border border-border/60 bg-secondary/20 p-3">
              <label className="text-[10px] font-black uppercase tracking-widest opacity-50">
                Por que a alternativa marcada está errada? (obrigatório)
              </label>
              <textarea
                rows={2}
                value={explanation}
                onChange={(e) => {
                  setExplanation(e.target.value);
                  if (explanationError) setExplanationError("");
                }}
                placeholder="Explique com suas palavras — é a auto-explicação que faz o erro virar aprendizado."
                className="w-full resize-none rounded-lg border border-border bg-transparent p-3 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary-shadow)]"
              />
              <p className="text-[10px] opacity-50">
                {explanation.trim().length}/15 caracteres mínimos
              </p>
              {explanationError && (
                <p className="text-[11px] font-semibold text-rose-500">
                  {explanationError}
                </p>
              )}
            </div>
            <button
              onClick={() => handleOrigin(null)}
              disabled={explanation.trim().length < 15}
              className="w-full py-3 rounded-xl text-xs font-black uppercase tracking-widest border border-border/60 disabled:opacity-30"
            >
              Registrar erro sem classificar
            </button>
            <button
              onClick={skipExplanation}
              className="w-full py-2 text-[10px] font-bold uppercase tracking-widest opacity-40 hover:opacity-80"
            >
              Pular (a questão fica pendente)
            </button>
          </div>
        )}

        {showPasteArea && (
          <div className="soe-card p-8 space-y-6 animate-in slide-in-from-bottom-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <ClipboardPaste className="w-6 h-6 text-[var(--primary)]" />
                <h3 className="font-black text-lg">Salvar questão no banco?</h3>
              </div>
              {qSaved && (
                <div className="bg-emerald-500/20 px-3 py-1 rounded-full flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  <span className="text-[10px] font-black text-emerald-500">
                    SALVA
                  </span>
                </div>
              )}
            </div>

            {!parsed ? (
              <div className="space-y-4">
                <p className="text-xs opacity-50 leading-relaxed">
                  Cole o texto da questão do Browser para análise posterior da
                  IA.
                </p>
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(e) => {
                    setPasteText(e.target.value);
                    setParseError("");
                  }}
                  placeholder={"Cole aqui..."}
                  className="w-full rounded-2xl bg-secondary/20 border border-border p-4 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary-shadow)] resize-none"
                />
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={advance}
                    className="py-4 rounded-2xl font-black text-xs uppercase tracking-widest opacity-40 bg-secondary/40 border border-border"
                  >
                    Pular
                  </button>
                  <button
                    onClick={() => {
                      const r = parseBrowser(pasteText);
                      if (!r.ok) {
                        setParseError(r.error);
                        return;
                      }
                      setParsed(r.q);
                      setParseError("");
                    }}
                    disabled={!pasteText.trim()}
                    className="py-4 rounded-2xl bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-xs uppercase tracking-widest disabled:opacity-20 transition-all"
                  >
                    Processar
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="p-4 rounded-2xl bg-secondary/40 border border-border space-y-3">
                  <p className="text-xs font-black text-[var(--primary)] uppercase">
                    {parsed.questionId || "Questão Identificada"}
                  </p>
                  <p className="text-xs opacity-60 leading-relaxed line-clamp-4">
                    {parsed.statement}
                  </p>
                </div>

                {!qSaved ? (
                  <button
                    onClick={handleSaveQuestion}
                    disabled={saveQuestionError.isPending}
                    className="w-full py-4 rounded-2xl bg-emerald-500 text-white font-black text-sm shadow-lg shadow-emerald-500/20"
                  >
                    {saveQuestionError.isPending
                      ? "SALVANDO..."
                      : "CONFIRMAR E SALVAR"}
                  </button>
                ) : (
                  <button
                    onClick={advance}
                    className="w-full py-4 rounded-2xl bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-sm flex items-center justify-center gap-2"
                  >
                    PRÓXIMA QUESTÃO <SkipForward className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const totalWrong = results.filter((r) => !r.correct);
  const calibratedResults = results.filter((r) => r.confidence && !r.sawResult);
  const overconfidence = calibratedResults.filter(
    (r) => r.confidence === "certeza" && !r.correct,
  ).length;
  const underconfidence = calibratedResults.filter(
    (r) => r.confidence === "chute" && r.correct,
  ).length;
  const originCounts = ERROR_ORIGINS.map((o) => ({
    ...o,
    count: totalWrong.filter((r) => r.errorOrigin === o.id).length,
  })).filter((o) => o.count > 0);
  const finalAccuracy =
    totalQ > 0 ? Math.round((correctCount / totalQ) * 100) : 0;
  const accuracyColorClass =
    finalAccuracy >= 70
      ? "text-emerald-500"
      : finalAccuracy >= 50
        ? "text-[var(--primary)]"
        : "text-rose-500";
  const accuracyBorderClass =
    finalAccuracy >= 70
      ? "border-emerald-500/30"
      : finalAccuracy >= 50
        ? "border-[var(--primary)]/30"
        : "border-rose-500/30";

  // v6.9.15 (A): com o placar à vista não é julgamento, é postdiction. Então o
  // JOL vem primeiro; o resultado só aparece depois da estimativa.
  if (jolPending) {
    return (
      <div className="max-w-xl mx-auto space-y-6 pb-20 animate-in fade-in duration-300">
        <div className="space-y-2 text-center">
          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[var(--primary)]">
            Julgamento atrasado
          </p>
          <h1 className="text-3xl font-black tracking-tight">
            De 0 a 100, quantas dessas você acha que acertou?
          </h1>
          <p className="text-sm opacity-60">
            O bloco já está corrigido, mas o resultado continua escondido.
            Julgar depois, sem a questão à vista, costuma ser bem mais preciso.
          </p>
        </div>
        <div className="soe-card space-y-5 p-8">
          <div className="flex items-end justify-between gap-3">
            <span className="text-[10px] font-black uppercase tracking-widest opacity-50">
              Sua estimativa
            </span>
            <span
              data-testid="jol-value"
              className="text-3xl font-black tabular-nums text-[var(--primary)]"
            >
              {jolValue}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={jolValue}
            aria-label="Estimativa de acerto do bloco"
            onChange={(event) => setJolValue(Number(event.target.value))}
            className="w-full accent-[var(--primary)]"
          />
          <button
            type="button"
            onClick={() => submitJolEstimate(jolValue)}
            className="w-full rounded-2xl bg-[var(--primary)] px-6 py-4 text-xs font-black uppercase tracking-widest text-[var(--primary-foreground)]"
          >
            Confirmar estimativa
          </button>
          <button
            type="button"
            onClick={skipJolEstimate}
            className="w-full text-[10px] font-bold uppercase tracking-widest opacity-40 hover:opacity-80"
          >
            Ver o resultado sem estimar
          </button>
          <p className="text-center text-[10px] opacity-50">
            A estimativa não altera a nota: ela entra na calibração como
            julgamento.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-8 pb-20 animate-in fade-in duration-500">
      <div className="flex flex-col items-center text-center space-y-2">
        <div className="p-4 bg-[var(--primary-bg-subtle)] rounded-full mb-2">
          <Flag className="w-8 h-8 text-[var(--primary)]" />
        </div>
        <h1 className="text-4xl font-black tracking-tight">
          Sessão Finalizada
        </h1>
        <p className="text-sm opacity-50">
          Treinamento concluído. Confira seu desempenho.
        </p>
      </div>

      {isFeedbackVisible({ mode: feedbackMode, corrected: blockCorrected }) ? (
        <div
          className={`soe-card p-10 text-center space-y-4 border-2 ${accuracyBorderClass}`}
        >
          <p className={`text-8xl font-black ${accuracyColorClass}`}>
            {finalAccuracy}%
          </p>
          <p className="text-sm font-bold opacity-60 uppercase tracking-widest">
            {correctCount} acertos · {wrongCount} erros · {totalQ} totais
          </p>
          <div className="h-3 rounded-full bg-secondary/40 overflow-hidden max-w-xs mx-auto mt-6">
            <div
              className={`h-full transition-all duration-1000`}
              style={{
                width: `${finalAccuracy}%`,
                backgroundColor:
                  finalAccuracy >= 70
                    ? "#10b981"
                    : finalAccuracy >= 50
                      ? "var(--primary)"
                      : "#f43f5e",
              }}
            />
          </div>
        </div>
      ) : (
        <div className="soe-card p-8 text-center space-y-4">
          <p className="text-[10px] font-black uppercase tracking-[0.2em] opacity-40">
            Bloco concluído
          </p>
          <p className="text-sm font-semibold opacity-70">
            {totalQ} questões respondidas. No modo prova, o gabarito e a
            explicação saem só na correção — é isso que treina a recuperação de
            verdade.
          </p>
          <button
            onClick={() => {
              // v6.9.15 (A): em bloco de 5+ questões, o JOL vem antes do placar.
              if (totalQ >= 5) setJolPending(true);
              else setBlockCorrected(true);
            }}
            className="mx-auto flex items-center gap-2 rounded-2xl bg-[var(--primary)] px-6 py-4 text-xs font-black uppercase tracking-widest text-[var(--primary-foreground)]"
          >
            <ListChecks className="h-4 w-4" /> Corrigir bloco
          </button>
        </div>
      )}

      {isFeedbackVisible({ mode: feedbackMode, corrected: blockCorrected }) && (
        <div className="soe-card p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-muted-foreground">
              Correção do bloco
            </h3>
            <label className="flex items-center gap-1.5 text-[10px] font-bold text-muted-foreground">
              Teto de candidatos extras
              <select
                data-testid="candidate-cap"
                value={candidateCap}
                onChange={(event) =>
                  setCandidateCap(Number(event.target.value))
                }
                className="rounded-full border border-border bg-secondary/40 px-2 py-1 text-[10px] font-bold"
              >
                {[0, 1, 2].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            {predictionId && (
              <span className="text-[10px] font-bold text-muted-foreground">
                previsto {predictedAccuracy}% × obtido {finalAccuracy}%{" · "}
                {finalAccuracy - predictedAccuracy > 0 ? "+" : ""}
                {finalAccuracy - predictedAccuracy} p.p.
                {jolRecorded !== null && ` · estimou depois ${jolRecorded}%`}
              </span>
            )}
          </div>
          <div className="space-y-2">
            {results.map((result) => (
              <div
                key={`corr-${result.index}`}
                className="rounded-lg border border-border/60 bg-secondary/10 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold">
                    Questão {result.index + 1}
                  </span>
                  <span
                    className={`text-[10px] font-black uppercase tracking-wider ${
                      result.correct ? "text-emerald-500" : "text-rose-500"
                    }`}
                  >
                    {result.correct ? "Acertou" : "Errou"}
                  </span>
                </div>
                {result.errorExplanation && (
                  <p className="mt-1 text-[11px] italic leading-5 opacity-70">
                    “{result.errorExplanation}”
                  </p>
                )}
                {!result.correct &&
                  (() => {
                    const elaborated = elaboratedFeedbackFor(result);
                    const hintLevel = postErrorHint[result.index];
                    const jaNoCaderno =
                      Boolean(result.savedQuestion) ||
                      postErrorSaved.includes(result.index);
                    const actions = postErrorActions({
                      tentativas: result.assisted ? 2 : 1,
                      jaNoCaderno,
                    });
                    const feedbackKey = `${selectedTopic ?? "sem-topico"}-${result.index}-${result.chosenAnswer ?? result.userAnswer ?? "sem-marcada"}-${result.correctAnswer ?? "sem-gabarito"}`;
                    // B4 governa a oferta: dica = dica graduada + ação
                    // primária; dica_e_variante soma a variante;
                    // variante_guiada abre completo + contraste. Expandir
                    // (um toque) abre tudo em qualquer profundidade.
                    const expanded = Boolean(expandedFeedback[result.index]);
                    const vis = elaborated
                      ? helpDepthVisibility(
                          elaborated.helpDepth.profundidade,
                          expanded,
                        )
                      : null;
                    const hintNivel: HintLevel = hintLevel ?? 1;
                    const mostraDica =
                      Boolean(elaborated && vis?.mostraDica) &&
                      (elaborated?.helpDepth.profundidade !==
                        "variante_guiada" ||
                        Boolean(hintLevel) ||
                        expanded);
                    return (
                      <div className="mt-2 space-y-2">
                        {elaborated ? (
                          <div
                            data-testid={`elaborated-feedback-${result.index}`}
                            className="space-y-1.5"
                          >
                            <div
                              data-testid={`help-depth-${result.index}`}
                              className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-90"
                            >
                              <p>
                                <span className="font-black uppercase tracking-wider text-[var(--primary)]">
                                  Profundidade da ajuda:{" "}
                                  {elaborated.helpDepth.profundidade.replaceAll(
                                    "_",
                                    " ",
                                  )}
                                </span>{" "}
                                — {elaborated.helpDepth.motivo}. Ações:{" "}
                                {elaborated.helpDepth.acoes.join(", ")}.
                              </p>
                              {vis?.mostraContraste && (
                                <p>
                                  Contraste: marcada {elaborated.marcada.letra}{" "}
                                  (“{elaborated.marcada.texto}”) × gabarito{" "}
                                  {elaborated.correta.letra} (“
                                  {elaborated.correta.texto}”).
                                </p>
                              )}
                              {vis?.mostraVariante && (
                                <VariantQuestionRunner
                                  question={elaborated.variantQuestion}
                                  answerKey={feedbackKey}
                                  testId={`variant-question-${result.index}`}
                                />
                              )}
                            </div>
                            {mostraDica && (
                              <p
                                data-testid={`post-error-hint-${result.index}`}
                                className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-80"
                              >
                                <span className="font-black uppercase tracking-wider text-[var(--primary)]">
                                  Dica nível {hintNivel}:{" "}
                                </span>
                                {
                                  buildGraduatedHint(
                                    {
                                      enunciado: result.statement ?? null,
                                      marcada: elaborated.marcada,
                                      correta: elaborated.correta,
                                      explicacaoGabarito:
                                        elaborated.explicacaoGabarito,
                                      atracaoDistrator:
                                        elaborated.atracaoDistrator,
                                      topico: selectedTopicName,
                                      podeRevelarResposta: false,
                                    },
                                    hintNivel,
                                  ).texto
                                }{" "}
                                <span className="opacity-60">
                                  (dica graduada não entrega a resposta
                                  {hintNivel < 3
                                    ? `; próximo clique em Pedir dica sobe ao nível ${hintNivel + 1}`
                                    : "; nível máximo da dica"}
                                  )
                                </span>
                              </p>
                            )}
                            {elaborated.helpDepth.profundidade !==
                              "variante_guiada" && (
                              <button
                                type="button"
                                data-testid={`feedback-expand-${result.index}`}
                                aria-expanded={expanded}
                                onClick={() =>
                                  setExpandedFeedback((prev) => ({
                                    ...prev,
                                    [result.index]: !prev[result.index],
                                  }))
                                }
                                className="rounded-full border border-border px-3 py-1.5 text-[10px] font-black uppercase tracking-wider"
                              >
                                {expanded
                                  ? "Ocultar explicação completa"
                                  : "Ver explicação completa"}
                              </button>
                            )}
                            {vis?.mostraCompleto && (
                              <div
                                data-testid={`feedback-complete-${result.index}`}
                                className="space-y-1.5"
                              >
                                {elaborated.feedback.secoes.map((secao) => (
                                  <p
                                    key={secao.kind}
                                    className="text-[11px] leading-5 opacity-80"
                                  >
                                    <span className="font-black uppercase tracking-wider opacity-60">
                                      {secao.kind === "por_que_certa"
                                        ? "Por que a certa é certa: "
                                        : secao.kind === "por_que_marcada_atrai"
                                          ? "Por que a marcada atrai: "
                                          : secao.kind === "conceito"
                                            ? "Conceito: "
                                            : "Próximo passo: "}
                                    </span>
                                    {secao.texto}
                                  </p>
                                ))}
                                {elaborated.feedback.lacunas.length > 0 && (
                                  <p className="text-[10px] leading-4 opacity-50">
                                    Lacuna declarada:{" "}
                                    {elaborated.feedback.lacunas
                                      .map((lacuna) =>
                                        lacuna === "explicacao_gabarito_ausente"
                                          ? "explicação do gabarito não registrada"
                                          : lacuna ===
                                              "atracao_distrator_ausente"
                                            ? "racional do distrator não registrado"
                                            : lacuna,
                                      )
                                      .join(" · ")}
                                    . Nada foi inventado para preencher.
                                  </p>
                                )}
                              </div>
                            )}
                            <MicroSessionRunner
                              session={elaborated.microSession}
                              questions={elaborated.microQuestions}
                              completionKey={feedbackKey}
                              testId={`micro-session-${result.index}`}
                            />
                            {vis?.mostraCandidato && (
                              <div
                                data-testid={`candidate-selection-${result.index}`}
                                className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-90"
                              >
                                <p className="font-black uppercase tracking-wider text-[var(--primary)]">
                                  Feedback escolhido pela rubrica
                                </p>
                                <p>
                                  {elaborated.candidateSelection.textoEscolhido}
                                </p>
                                <p className="text-[10px] opacity-60">
                                  {elaborated.candidateSelection.selecaoAplicada
                                    ? `Rubrica comparou ${elaborated.candidateTexts.length} candidatos locais (notas ${elaborated.candidateSelection.notas
                                        .map((nota) => nota.total.toFixed(2))
                                        .join(
                                          " / ",
                                        )}); escolhido o nº ${elaborated.candidateSelection.indiceEscolhido + 1}.`
                                    : elaborated.candidateSelection.motivo ===
                                        "teto_de_chamadas_do_aluno"
                                      ? `Seu teto de ${candidateCap} candidato(s) extra(s) vetou a comparação; ficou o primeiro candidato.`
                                      : "Erro comum: sem comparação de candidatos, ficou o primeiro."}{" "}
                                  Custo declarado: candidatos compostos
                                  localmente dos dados — 0 chamadas de LLM (
                                  {CANDIDATE_SELECTION_COST.descricao}).
                                </p>
                              </div>
                            )}
                            {vis?.mostraCompleto && (
                              <>
                                <div
                                  data-testid={`explicit-context-${result.index}`}
                                  className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-90"
                                >
                                  <p className="font-black uppercase tracking-wider text-[var(--primary)]">
                                    Contexto explícito (
                                    {EXPLICIT_CONTEXT_FIELDS.length} campos) e
                                    ablation
                                  </p>
                                  <p>
                                    Presentes:{" "}
                                    {elaborated.contextCompleteness.present.join(
                                      ", ",
                                    ) || "nenhum"}
                                    . Ausentes declarados:{" "}
                                    {elaborated.contextCompleteness.missing.join(
                                      ", ",
                                    ) || "nenhum"}
                                    . Decisão do contexto:{" "}
                                    {elaborated.contextDecision.action}{" "}
                                    (prioridade{" "}
                                    {elaborated.contextDecision.priority.toFixed(
                                      1,
                                    )}
                                    , baseada em{" "}
                                    {elaborated.contextDecision.basedOn.join(
                                      ", ",
                                    )}
                                    ).
                                  </p>
                                  <p className="text-[10px] opacity-60">
                                    Ablation campo a campo:{" "}
                                    {elaborated.ablation
                                      .map(
                                        (item) =>
                                          `${item.field} ${item.changed ? `muda (Δ${item.priorityDelta.toFixed(1)})` : "sem efeito"}`,
                                      )
                                      .join(" · ")}
                                    .
                                  </p>
                                </div>
                                <div
                                  data-testid={`feedback-state-${result.index}`}
                                  className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-90"
                                >
                                  <p>
                                    Âncora visível: gabarito{" "}
                                    {elaborated.feedback.ancora.gabaritoLetra} ·
                                    rubrica{" "}
                                    {RUBRIC_DIMENSIONS.filter((dimension) =>
                                      elaborated.feedback.ancora.rubricaDimensoes.includes(
                                        dimension.id,
                                      ),
                                    )
                                      .map((dimension) => dimension.label)
                                      .join(", ")}
                                    . Estado:{" "}
                                    {feedbackStates[feedbackKey]?.estado ??
                                      elaborated.feedback.estado}
                                    {feedbackStates[feedbackKey]?.motivo
                                      ? ` — contestação: ${feedbackStates[feedbackKey].motivo}`
                                      : ""}
                                    . Feedback contestável sempre.
                                  </p>
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      data-testid={`feedback-close-${result.index}`}
                                      onClick={() => {
                                        const closed = closeFeedback(
                                          elaborated.feedback,
                                          {
                                            gabaritoVisivel: true,
                                            rubricaVisivel: true,
                                          },
                                        );
                                        setFeedbackStates((prev) => ({
                                          ...prev,
                                          [feedbackKey]: {
                                            estado: closed.feedback.estado,
                                          },
                                        }));
                                      }}
                                      className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
                                    >
                                      Fechar contra gabarito/rubrica
                                    </button>
                                    <input
                                      data-testid={`feedback-contest-input-${result.index}`}
                                      value={contestMotivo[result.index] ?? ""}
                                      onChange={(event) =>
                                        setContestMotivo((prev) => ({
                                          ...prev,
                                          [result.index]: event.target.value,
                                        }))
                                      }
                                      placeholder="Motivo da contestação"
                                      className="min-w-40 flex-1 rounded-full border border-border bg-secondary/40 px-3 py-1 text-[11px]"
                                    />
                                    <button
                                      type="button"
                                      data-testid={`feedback-contest-${result.index}`}
                                      onClick={() => {
                                        const contested = contestFeedback(
                                          elaborated.feedback,
                                          contestMotivo[result.index]?.trim() ||
                                            "contestado sem motivo detalhado",
                                        );
                                        setFeedbackStates((prev) => ({
                                          ...prev,
                                          [feedbackKey]: {
                                            estado: contested.estado,
                                            motivo:
                                              contested.contestacao?.motivo,
                                          },
                                        }));
                                      }}
                                      className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
                                    >
                                      Contestar feedback
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        ) : (
                          <p className="text-[11px] leading-5 opacity-60">
                            {result.correctAnswer
                              ? `Gabarito: ${result.correctAnswer}.`
                              : "Gabarito não informado nesta questão."}{" "}
                            Sem alternativa marcada e gabarito registrados
                            juntos, não dá para montar o porquê da certa e da
                            marcada — lacuna declarada, sem inventar.
                          </p>
                        )}
                        {hintLevel && !elaborated && (
                          <p className="rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px] leading-5 opacity-80">
                            Dica: releia o enunciado e sublinhe o trecho que
                            decide a questão; sem gabarito registrado aqui, a
                            dica não pode apontar a alternativa.
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {actions.map((action) => (
                            <button
                              key={action.id}
                              type="button"
                              data-testid={`post-error-${action.id}-${result.index}`}
                              onClick={() =>
                                handlePostErrorAction(result, action.id)
                              }
                              disabled={
                                action.id === "caderno" &&
                                saveQuestionError.isPending
                              }
                              className={
                                action.primaria
                                  ? "rounded-full bg-[var(--primary)] px-4 py-2 text-[11px] font-black uppercase tracking-wider text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
                                  : "rounded-full border border-border px-3 py-2 text-[10px] font-bold text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                              }
                            >
                              {action.label}
                            </button>
                          ))}
                        </div>
                        {postErrorNote[result.index] && (
                          <p className="text-[10px] leading-4 text-amber-600 dark:text-amber-400">
                            {postErrorNote[result.index]}
                          </p>
                        )}
                      </div>
                    );
                  })()}
              </div>
            ))}
          </div>
        </div>
      )}

      {isFeedbackVisible({ mode: feedbackMode, corrected: blockCorrected }) &&
        results.length > 0 &&
        (() => {
          const evidence = buildSessionEvidence({
            results,
            topicName: selectedTopicName,
            subjectName: selectedSubjectName,
            topicId: selectedTopic,
            createdAtIso: new Date().toISOString(),
            reviewed: evidenceReviews,
          });
          const cost = exportEvidenceWithCost(evidence);
          return (
            <div
              data-testid="session-evidence"
              className="soe-card space-y-3 p-6"
            >
              <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-muted-foreground">
                Evidência das suas respostas (contestável)
              </h3>
              <p className="text-[11px] leading-5 opacity-70">
                Cada resposta da sessão vira hipótese revisável — confirme,
                conteste ou descarte. Custo declarado: {cost.costDeclaration};
                classificação determinística local, zero LLM novo.
              </p>
              {evidence.map((item) => (
                <div
                  key={item.id}
                  data-testid={`evidence-${item.id}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-secondary/10 p-3 text-[11px]"
                >
                  <span className="font-bold">
                    {item.topic}: {item.outcome}
                    {item.errorType ? ` (${item.errorType})` : ""} · confiança{" "}
                    {(item.confidence * 100).toFixed(0)}% · {item.status} ·{" "}
                    {item.llmCalls} chamada(s) de LLM
                  </span>
                  {(
                    [
                      ["confirmada", "Confirmar"],
                      ["contestada", "Contestar"],
                      ["descartada", "Descartar"],
                    ] as const
                  ).map(([status, label]) => (
                    <button
                      key={status}
                      type="button"
                      data-testid={`evidence-${status}-${item.id}`}
                      onClick={() =>
                        setEvidenceReviews((prev) => ({
                          ...prev,
                          [item.id]: reviewChatEvidence(item, {
                            status,
                            atIso: new Date().toISOString(),
                          }),
                        }))
                      }
                      className="rounded-full border border-border px-3 py-1 text-[10px] font-bold"
                    >
                      {label}
                    </button>
                  ))}
                  {item.reviewHistory.length > 0 && (
                    <span className="text-[10px] opacity-60">
                      revisões:{" "}
                      {item.reviewHistory
                        .map((entry) => entry.status)
                        .join(" → ")}
                    </span>
                  )}
                </div>
              ))}
            </div>
          );
        })()}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {originCounts.length > 0 && (
          <div className="soe-card p-6 space-y-4">
            <h3 className="font-black text-xs uppercase tracking-[0.2em] opacity-40 flex items-center gap-2">
              <BarChart2 className="w-4 h-4" /> Diagnóstico do Erro
            </h3>
            <div className="space-y-4">
              {originCounts.map((o) => {
                const pct = Math.round((o.count / totalWrong.length) * 100);
                return (
                  <div key={o.id} className="space-y-2">
                    <div className="flex justify-between text-xs font-black uppercase">
                      <span style={{ color: o.color }}>{o.label}</span>
                      <span>
                        {o.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-secondary/40 overflow-hidden">
                      <div
                        className="h-full"
                        style={{ width: `${pct}%`, backgroundColor: o.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-4 border-t border-rose-500/10">
              <MnemonicSos topicId={selectedTopic} />
            </div>
          </div>
        )}

        <div className="soe-card p-6 flex flex-col justify-center items-center text-center space-y-4">
          <div className="p-3 bg-secondary/40 rounded-2xl">
            <Clock className="w-8 h-8 opacity-40" />
          </div>
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest opacity-40">
              Tempo Total Investido
            </p>
            <p className="text-3xl font-black tabular-nums">{fmt(elapsed)}</p>
          </div>
        </div>
      </div>

      <div className="soe-card p-6">
        <div className="mb-4 flex items-center gap-2">
          <Target className="h-4 w-4 text-[var(--primary)]" />
          <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-muted-foreground">
            Recibo da sessão
          </h3>
        </div>
        {(() => {
          const assistance = summarizeAssistance(
            results.map((result) => ({
              answered: true,
              correct: result.correct,
              assisted: result.assisted ?? null,
            })),
          );
          const variantPending = results.some(
            (result, index) =>
              result.assisted &&
              !results.slice(index + 1).some((later) => later.variantAfterHelp),
          );
          return (
            <p className="mb-3 text-[11px] leading-5 opacity-70">
              Modo {modePolicy.label}. Acerto sem IA:{" "}
              {assistance.unaided.correct}/{assistance.unaided.answered}
              {assistance.unaided.accuracy != null
                ? ` (${assistance.unaided.accuracy}%)`
                : ""}
              {" · "}assistido: {assistance.assisted.correct}/
              {assistance.assisted.answered}
              {assistance.assisted.accuracy != null
                ? ` (${assistance.assisted.accuracy}%)`
                : ""}
              .
              {variantPending
                ? " Próximo passo: uma questão variante deste tópico sem ajuda."
                : ""}
            </p>
          );
        })()}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Calibradas", value: calibratedResults.length },
            { label: "Overconfidence", value: overconfidence },
            { label: "Subconfiança", value: underconfidence },
            { label: "Erros", value: totalWrong.length },
          ].map((item) => (
            <div key={item.label} className="rounded-md bg-secondary/20 p-3">
              <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                {item.label}
              </p>
              <p className="text-lg font-semibold tabular-nums">{item.value}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {totalWrong.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate("/question-errors")}
            >
              Revisar erros
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => navigate("/plan")}>
            Ver próximo passo
          </Button>
        </div>
      </div>

      <AiPostMortem
        topic={selectedTopic}
        accuracy={finalAccuracy}
        results={results}
      />

      <div className="space-y-4 pt-4">
        <button
          onClick={handleSaveSession}
          disabled={setPerformance.isPending || !selectedTopic}
          className="w-full py-5 rounded-2xl bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-lg shadow-xl shadow-[var(--primary-shadow)] active:scale-[0.98] transition-all flex items-center justify-center gap-3"
        >
          <Save className="w-6 h-6" />{" "}
          {setPerformance.isPending ? "SALVANDO..." : "CONCLUIR E SALVAR"}
        </button>
        <div className="grid grid-cols-2 gap-4">
          <button
            onClick={() => {
              setPhase("setup");
              setResults([]);
              setCurrentIndex(0);
              setAwaitingOrigin(false);
              setShowPasteArea(false);
            }}
            className="py-4 rounded-2xl bg-secondary/40 border border-border font-black text-xs uppercase tracking-widest hover:bg-secondary/60 transition-all flex items-center justify-center gap-2"
          >
            <RotateCcw className="w-4 h-4" /> Nova Sessão
          </button>
          <button
            onClick={() => navigate("/")}
            className="py-4 rounded-2xl bg-secondary/40 border border-border font-black text-xs uppercase tracking-widest hover:bg-secondary/60 transition-all flex items-center justify-center gap-2"
          >
            <ChevronLeft className="w-4 h-4" /> Voltar ao Início
          </button>
        </div>
      </div>
      <MobileBrowser pushToken={pushTokenData?.token || ""} />
    </div>
  );
}
