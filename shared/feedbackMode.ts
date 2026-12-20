/**
 * Gabarito em bloco (v6.9.11, item B2 / 4.5).
 *
 * Evidência: feedback tem d ≈ 0,55, mas 17% dos efeitos são NEGATIVOS
 * (Wisniewski et al., 2020); feedback depois do bloco é tão bom ou melhor que
 * imediato em múltipla escolha (Chaves, cap. 5.8, citando Pashler et al.).
 * Então: sessão de prova de verdade — sem gabarito durante o bloco, correção
 * completa ao final.
 */

export type FeedbackMode = "block" | "immediate";

/** Abaixo disso a sessão é curta demais para "prova de verdade". */
export const BLOCK_FEEDBACK_MIN_QUESTIONS = 5;

export function resolveFeedbackMode(
  questionCount: number,
  preference?: FeedbackMode | null,
): FeedbackMode {
  if (preference === "immediate") return "immediate";
  const count = Number.isFinite(questionCount) ? questionCount : 0;
  if (count >= BLOCK_FEEDBACK_MIN_QUESTIONS) return "block";
  return "immediate";
}

/**
 * O aluno pode ver gabarito/explicação agora? No modo bloco, só depois de
 * corrigir o bloco inteiro.
 */
export function isFeedbackVisible(input: {
  mode: FeedbackMode;
  corrected: boolean;
}): boolean {
  if (input.mode === "immediate") return true;
  return input.corrected === true;
}

export function feedbackModeLabel(mode: FeedbackMode): string {
  return mode === "block"
    ? "Gabarito em bloco (corrigir no final)"
    : "Gabarito imediato";
}

/** Preferência padrão: bloco. <5 questões cai para imediato. */
export const DEFAULT_FEEDBACK_MODE: FeedbackMode = "block";

/**
 * Modos de estudo rotulados. O modo decide quando o feedback aparece e se
 * ajuda do tutor cabe durante a questão; o rótulo fica visível no fluxo para
 * o aluno saber em que regime está respondendo.
 * - diagnostico: tentativa antes da teoria; feedback elaborativo logo depois.
 * - aprendizagem: feedback imediato elaborativo, dica graduada permitida.
 * - revisao: recuperação espaçada; feedback imediato após a tentativa.
 * - simulado: fiel à prova; sem ajuda durante, correção só ao final.
 */
export type StudyMode =
  | "diagnostico"
  | "aprendizagem"
  | "revisao"
  | "simulado";

export type StudyFeedbackTiming = "immediate_elaborative" | "block_end";

export interface StudyModePolicy {
  mode: StudyMode;
  label: string;
  description: string;
  feedbackTiming: StudyFeedbackTiming;
  /** Ajuda do tutor durante a questão (sempre dica graduada, nunca gabarito). */
  tutorHelpDuring: boolean;
  /** Confiança pré-gabarito é pedida antes de registrar o resultado. */
  asksConfidenceBeforeResult: boolean;
}

export const STUDY_MODE_POLICIES: Record<StudyMode, StudyModePolicy> = {
  diagnostico: {
    mode: "diagnostico",
    label: "Diagnóstico pré-teoria",
    description:
      "Tente antes de estudar a teoria; o feedback elaborativo vem logo após cada tentativa registrada.",
    feedbackTiming: "immediate_elaborative",
    tutorHelpDuring: false,
    asksConfidenceBeforeResult: true,
  },
  aprendizagem: {
    mode: "aprendizagem",
    label: "Aprendizagem",
    description:
      "Feedback imediato e elaborativo após a tentativa; dica graduada quando travar.",
    feedbackTiming: "immediate_elaborative",
    tutorHelpDuring: true,
    asksConfidenceBeforeResult: true,
  },
  revisao: {
    mode: "revisao",
    label: "Revisão espaçada",
    description:
      "Recuperação sem consulta; feedback imediato após a tentativa registrada.",
    feedbackTiming: "immediate_elaborative",
    tutorHelpDuring: true,
    asksConfidenceBeforeResult: true,
  },
  simulado: {
    mode: "simulado",
    label: "Simulado fiel",
    description:
      "Sem ajuda durante o bloco; gabarito e explicação só na correção ao final.",
    feedbackTiming: "block_end",
    tutorHelpDuring: false,
    asksConfidenceBeforeResult: true,
  },
};

export const STUDY_MODES: StudyMode[] = [
  "diagnostico",
  "aprendizagem",
  "revisao",
  "simulado",
];

export function isStudyMode(value: unknown): value is StudyMode {
  return (
    value === "diagnostico" ||
    value === "aprendizagem" ||
    value === "revisao" ||
    value === "simulado"
  );
}

export function studyModePolicy(
  mode: StudyMode | null | undefined,
): StudyModePolicy {
  return STUDY_MODE_POLICIES[isStudyMode(mode) ? mode : "aprendizagem"];
}

export function studyModeLabel(mode: StudyMode | null | undefined): string {
  return studyModePolicy(mode).label;
}

/** Compatibilidade com o gabarito em bloco: só o simulado segura o feedback. */
export function feedbackModeForStudyMode(
  mode: StudyMode | null | undefined,
): FeedbackMode {
  return studyModePolicy(mode).feedbackTiming === "block_end"
    ? "block"
    : "immediate";
}

/**
 * Confiança pré-gabarito em 1 toque. Os valores gravados são os históricos
 * (`chute`/`acho`/`certeza`, usados pela calibração); os rótulos são os que o
 * aluno lê: chute, parcial, seguro.
 */
export type ConfidenceLevel = "chute" | "acho" | "certeza";

export const CONFIDENCE_OPTIONS: Array<{
  value: ConfidenceLevel;
  label: string;
}> = [
  { value: "chute", label: "Chute" },
  { value: "acho", label: "Parcial" },
  { value: "certeza", label: "Seguro" },
];

export function isConfidenceLevel(
  value: unknown,
): value is ConfidenceLevel {
  return value === "chute" || value === "acho" || value === "certeza";
}

export function confidenceLabel(
  value: ConfidenceLevel | null | undefined,
): string | null {
  return CONFIDENCE_OPTIONS.find((option) => option.value === value)?.label ?? null;
}
