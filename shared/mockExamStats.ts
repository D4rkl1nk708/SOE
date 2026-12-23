import type { MockExam } from "./types";
/**
 * Simulados: o que conta na estatística, nota líquida C/E e entrega em branco.
 *
 * Regra do item 4: um simulado entregue com zero respostas não pode entrar em
 * média/estatística — antes ele gravava `status: completed`, nota 0 e 50
 * brancos, e contaminava todo o histórico.
 */

export interface MockExamLike {
  id?: number;
  name?: string;
  date?: string;
  correct: number;
  wrong: number;
  blank?: number;
  totalQuestions?: number;
  score?: number;
  bankScoring?: MockExam["bankScoring"];
  status?: "in_progress" | "completed";
  mode?: "cebraspe" | "multiple";
  completedAt?: string;
}

export interface SimuladoQuestionLike {
  id: string;
  correctAnswer: string;
}

export interface SimuladoEvaluation {
  correct: number;
  wrong: number;
  blank: number;
  answered: number;
  total: number;
  accuracy: number;
  /** CEBRASPE: acertos − erros (branco vale 0). */
  netScore: number;
  /** Questões erradas que teriam sido melhores em branco (em C/E valem 0). */
  betterBlankCount: number;
  /** Nota líquida se as erradas tivessem ficado em branco. */
  netIfWrongWereBlank: number;
}

export function answeredCount(exam: {
  correct: number;
  wrong: number;
}): number {
  return (
    Math.max(0, Number(exam?.correct) || 0) +
    Math.max(0, Number(exam?.wrong) || 0)
  );
}

/**
 * Só entra em média quem respondeu ao menos uma questão. Simulado salvo como
 * `in_progress` também não conta.
 */
export function isCountableMockExam(
  exam: MockExamLike | null | undefined,
): boolean {
  if (!exam) return false;
  if (exam.status && exam.status !== "completed") return false;
  return answeredCount(exam) > 0;
}

export function countableMockExams<T extends MockExamLike>(
  exams: T[] | null | undefined,
): T[] {
  return (exams || []).filter((exam) => isCountableMockExam(exam));
}

/**
 * Pontuação do simulado pelo modo: só Certo/Errado desconta erro. Múltipla
 * escolha (e registro antigo sem modo) vale os acertos. O campo gravado
 * `score` não entra na conta: ele foi gravado como acertos − erros para
 * todos os modos e transformava 40/8/50 em 64% em vez de 80%.
 */
export function mockExamScore(exam: {
  correct: number;
  wrong: number;
  mode?: string | null;
  bankScoring?: MockExam["bankScoring"];
}): number {
  const correct = Math.max(0, Number(exam?.correct) || 0);
  const wrong = Math.max(0, Number(exam?.wrong) || 0);
  if (exam.bankScoring) {
    const penalty = exam.bankScoring.negativeMarking
      ? Math.min(wrong, Math.max(0, exam.bankScoring.wrongCertoErrado))
      : 0;
    return correct - penalty;
  }
  return exam?.mode === "cebraspe" ? correct - wrong : correct;
}

export function mockExamScorePct(exam: MockExamLike): number {
  const total = Math.max(
    Number(exam?.totalQuestions) || 0,
    (Number(exam?.correct) || 0) +
      (Number(exam?.wrong) || 0) +
      (Number(exam?.blank) || 0),
  );
  if (total <= 0) return 0;
  return Math.round((mockExamScore(exam) / total) * 100);
}

export function mockExamAccuracy(exam: MockExamLike): number | null {
  const answered = answeredCount(exam);
  if (answered === 0) return null;
  return Math.round((Number(exam.correct) / answered) * 100);
}

export interface MockExamSummary {
  total: number;
  countable: number;
  discarded: number;
  averageAccuracy: number | null;
  bestAccuracy: number | null;
  lastAccuracy: number | null;
  averageNetScore: number | null;
}

export function summarizeMockExams(
  exams: MockExamLike[] | null | undefined,
): MockExamSummary {
  const all = exams || [];
  const valid = countableMockExams(all);
  const accuracies = valid
    .map((exam) => mockExamAccuracy(exam))
    .filter((value): value is number => value !== null);
  const sorted = [...valid].sort((a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")),
  );
  const last = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const totalCorrect = valid.reduce(
    (sum, exam) => sum + Number(exam.correct || 0),
    0,
  );
  const totalAnswered = valid.reduce(
    (sum, exam) => sum + answeredCount(exam),
    0,
  );
  const netScores = valid.map((exam) => mockExamScore(exam));

  return {
    total: all.length,
    countable: valid.length,
    discarded: all.length - valid.length,
    averageAccuracy:
      totalAnswered > 0
        ? Math.round((totalCorrect / totalAnswered) * 100)
        : null,
    bestAccuracy: accuracies.length > 0 ? Math.max(...accuracies) : null,
    lastAccuracy: last ? mockExamAccuracy(last) : null,
    averageNetScore:
      netScores.length > 0
        ? Math.round(
            (netScores.reduce((a, b) => a + b, 0) / netScores.length) * 100,
          ) / 100
        : null,
  };
}

export function evaluateSimulado(
  questions: SimuladoQuestionLike[],
  answers: Record<string, string>,
): SimuladoEvaluation {
  let correct = 0;
  let wrong = 0;
  for (const question of questions || []) {
    const selected = String(answers?.[question.id] || "").trim();
    if (!selected) continue;
    if (
      selected.toUpperCase() ===
      String(question.correctAnswer || "").toUpperCase()
    )
      correct++;
    else wrong++;
  }
  const total = (questions || []).length;
  const blank = Math.max(0, total - correct - wrong);
  return {
    correct,
    wrong,
    blank,
    answered: correct + wrong,
    total,
    accuracy: total > 0 ? Math.round((correct / total) * 100) : 0,
    netScore: correct - wrong,
    betterBlankCount: wrong,
    netIfWrongWereBlank: correct,
  };
}

/** Entrega vazia: descartar em vez de gravar como concluído. */
export function isBlankSubmission(input: {
  correct: number;
  wrong: number;
}): boolean {
  return answeredCount(input) === 0;
}

/**
 * Simulado de baixo risco com fidelidade crescente e sono protegido.
 * Prática frequente, privada e refazível reduz a ansiedade de prova; a
 * fidelidade (tamanho, cronômetro, régua da banca) sobe conforme o aluno
 * acumula simulados concluídos, em vez de começar sempre em condições
 * plenas. A correção é no mesmo dia, enquanto o raciocínio ainda está
 * acessível. Nada aqui é prescrição clínica: sono é autorrelato opcional
 * e só ajusta a carga sugerida do dia.
 */

export type MockExamFidelity = "leve" | "intermediario" | "fiel";

export interface MockExamProtocolStep {
  fidelity: MockExamFidelity;
  label: string;
  /** Fração do tamanho da prova real sugerida neste nível (0–1). */
  questionFraction: number;
  timed: boolean;
  /** Resultado privado: não entra em ranking nem comparação com terceiros. */
  privateResult: true;
  redoable: true;
  /** Correção comentada no mesmo dia da entrega. */
  sameDayCorrection: true;
  description: string;
}

export const MOCK_EXAM_PROTOCOL: MockExamProtocolStep[] = [
  {
    fidelity: "leve",
    label: "Leve",
    questionFraction: 0.25,
    timed: false,
    privateResult: true,
    redoable: true,
    sameDayCorrection: true,
    description:
      "Bloco curto, sem cronômetro rígido, para retomar o formato da prova. Pode refazer; a correção é no mesmo dia.",
  },
  {
    fidelity: "intermediario",
    label: "Intermediário",
    questionFraction: 0.5,
    timed: true,
    privateResult: true,
    redoable: true,
    sameDayCorrection: true,
    description:
      "Metade da prova com tempo proporcional e a régua da banca. Pode refazer; a correção é no mesmo dia.",
  },
  {
    fidelity: "fiel",
    label: "Fiel à prova",
    questionFraction: 1,
    timed: true,
    privateResult: true,
    redoable: true,
    sameDayCorrection: true,
    description:
      "Prova inteira nas condições reais de tempo e pontuação. O resultado é privado e a correção é no mesmo dia.",
  },
];

/** Noite muito curta autorrelatada: abaixo disso a carga pesada sai do dia. */
export const VERY_SHORT_SLEEP_HOURS = 5;

export interface MockExamRecommendation {
  step: MockExamProtocolStep;
  /** Questões sugeridas quando o tamanho da prova real é conhecido. */
  suggestedQuestions: number | null;
  /** Aprendizagem pesada (simulado fiel, conteúdo novo denso) cabe hoje. */
  heavyLearningToday: boolean;
  /** Véspera ou dia da prova: proteger sono e evitar carga nova. */
  examEveProtected: boolean;
  shortSleep: boolean;
  reasons: string[];
}

export function recommendMockExamProtocol(input: {
  /** Simulados concluídos e contáveis já registrados. */
  completedCount?: number | null;
  /** Tamanho da prova real, quando conhecido. */
  fullExamQuestions?: number | null;
  /** Dias até a prova real; null quando não há data marcada. */
  daysToExam?: number | null;
  /** Horas de sono da noite passada, autorrelatadas; null sem relato. */
  sleepHoursLastNight?: number | null;
}): MockExamRecommendation {
  const completed = Math.max(0, Math.trunc(Number(input?.completedCount) || 0));
  const daysToExam =
    input?.daysToExam == null || !Number.isFinite(Number(input.daysToExam))
      ? null
      : Math.trunc(Number(input.daysToExam));
  const sleepHours =
    input?.sleepHoursLastNight == null ||
    !Number.isFinite(Number(input.sleepHoursLastNight))
      ? null
      : Number(input.sleepHoursLastNight);
  const shortSleep = sleepHours != null && sleepHours < VERY_SHORT_SLEEP_HOURS;
  const examEveProtected = daysToExam != null && daysToExam <= 1;

  let index = completed >= 4 ? 2 : completed >= 1 ? 1 : 0;
  const reasons: string[] = [];
  if (examEveProtected) {
    index = 0;
    reasons.push(
      daysToExam === 0
        ? "Hoje é dia de prova: nada de carga nova; só o essencial e o sono protegido."
        : "Véspera protegida: revisão leve do que já foi estudado e sono em dia valem mais que um simulado completo agora.",
    );
  } else if (shortSleep) {
    index = Math.min(index, 0);
    reasons.push(
      "Noite muito curta relatada: hoje a sugestão é carga leve (revisão e bloco curto), sem aprendizagem pesada. É ajuste de carga do dia, não orientação de saúde.",
    );
  } else if (index === 0) {
    reasons.push(
      "Começando pelo nível leve: formato da prova em bloco curto, sem cronômetro rígido, e a fidelidade sobe nos próximos.",
    );
  } else if (index === 1) {
    reasons.push(
      "Com simulado já concluído, o passo seguinte é metade da prova com tempo proporcional.",
    );
  } else {
    reasons.push(
      "Com prática acumulada, o simulado fiel reproduz tempo e pontuação da prova real.",
    );
  }
  reasons.push(
    "Resultado privado, refazível quando quiser, com correção no mesmo dia.",
  );

  const step = MOCK_EXAM_PROTOCOL[index];
  const full = Math.max(0, Math.trunc(Number(input?.fullExamQuestions) || 0));
  return {
    step,
    suggestedQuestions:
      full > 0 ? Math.max(1, Math.round(full * step.questionFraction)) : null,
    heavyLearningToday: !shortSleep && !examEveProtected,
    examEveProtected,
    shortSleep,
    reasons,
  };
}
