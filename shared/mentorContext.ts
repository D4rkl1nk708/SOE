/**
 * Contexto completo do Mentor: uma fotografia só, montada dos dados reais,
 * igual no servidor e no celular (Dexie). Alimenta o prompt do chat, o painel
 * "O que o Mentor vê", os sinais proativos e as prioridades da semana.
 *
 * Regra: sem dado, o contexto diz que não há dado. Nada aqui inventa número,
 * lê storage, rede ou IA.
 */
import { computeEditalCoverage } from "./editalCoverage";
import { localDayFrom, localDayISO } from "./localDay";
import { countableMockExams, mockExamScorePct } from "./mockExamStats";
import { selectMentorExam } from "./mentorExam";
import type { MentorPolicyData } from "./mentorPolicy";
import { deriveStudyStreakFromData } from "./studyStreak";
import { isFlashcardDue, isRevisionDuePending } from "./pendingCounts";
import {
  buildLearnerState,
  buildMemoryLayers,
  type AttemptEvidence,
  type LearnerState,
  type MemoryLayers,
} from "./mentorLearnerState";
import { hashSnapshot } from "./mentorReflection";
import {
  confrontEstimateOutcomeForecast,
  type EstimateConfrontation,
} from "./mentorSrl";

export interface MentorContextSource {
  id: string;
  label: string;
  count: number;
  detail: string;
  updatedAt: string | null;
  /** "error" = a leitura falhou; count/detail não afirmam ausência. */
  status: "ok" | "error";
}

/**
 * Estado estruturado do aluno (P1) ligado aos dados reais do contexto.
 * A base é só o caderno de erros datado: cada erro vira uma tentativa
 * incorreta do tópico. Nenhum acerto é inventado — tópico fraco sem erro
 * datado entra sem evidência (`mastery: null`), e domínio 0 aqui significa
 * "só há erros registrados nesta base", nunca "acerto geral é zero".
 */
export interface MentorLearnerState extends LearnerState {
  /** Declaração da base, para ninguém ler o estado fora dela. */
  basis: string;
  /** Erros datados e identificados que viraram tentativa incorreta. */
  incorrectAttempts: number;
  /** Tópicos fracos incluídos mesmo sem erro datado (sem evidência). */
  weakTopicsWithoutEvidence: string[];
}

export interface MentorWeeklyPriority {
  discipline: string;
  score: number;
  incidenciaPct: number | null;
  accuracy: number | null;
  questions: number;
  reason: string;
}

export interface MentorFullContext {
  generatedAt: string;
  sources: MentorContextSource[];
  exam: {
    id: string | null;
    name: string;
    date: string | null;
    daysRemaining: number | null;
    targetScore: number | null;
    selection: "active" | "next" | "legacy";
  } | null;
  /** Linhas de edital legado sem concurso dono: nunca atribuídas ao ativo. */
  editalLegacyRows: number;
  edital: {
    rows: number;
    rowsCompleted: number;
    rowsLinked: number;
    coveragePercent: number;
    accuracy: number | null;
    emptyBlocks: string[];
    /** Risco de aprendizagem (M5): % do edital já testado e o nunca testado. */
    testedPercent: number;
    rowsNeverTested: number;
    weightedTestedPercent: number | null;
    neverTestedTop: string[];
    blocks: Array<{
      discipline: string;
      rows: number;
      rowsLinked: number;
      questions: number;
      accuracy: number | null;
      incidenciaPct: number | null;
      testedPercent: number;
      rowsNeverTested: number;
    }>;
    topRows: Array<{
      discipline: string;
      topic: string;
      incidenciaPct: number | null;
      acertoPct: number | null;
      completed: boolean;
      linkedTopics: string[];
      discursiva: boolean;
    }>;
    hasDiscursiva: boolean;
  } | null;
  performance: {
    totalResolved: number;
    accuracy: number | null;
    disciplines: Array<{
      name: string;
      questionsResolved: number;
      accuracy: number | null;
    }>;
    weakTopics: Array<{
      discipline: string;
      topic: string;
      accuracy: number;
      questionsResolved: number;
    }>;
  };
  mockExams: {
    total: number;
    countable: number;
    last: {
      name: string;
      date: string | null;
      scorePct: number;
      correct: number;
      wrong: number;
      blank: number;
      totalQuestions: number;
      cutoffPct: number | null;
      belowCutoff: boolean | null;
      weakestDiscipline: string | null;
      weakestAccuracy: number | null;
      nextFocus: string | null;
    } | null;
    trendDeltaPct: number | null;
    averageScorePct: number | null;
    /** Último simulado em branco/abandonado (fato, fora de qualquer média). */
    abandoned: {
      name: string;
      date: string | null;
      blank: number;
      totalQuestions: number;
      abandoned: boolean;
    } | null;
    byDiscipline: Array<{
      discipline: string;
      answered: number;
      wrong: number;
      accuracy: number;
    }>;
  };
  essays: {
    total: number;
    corrected: number;
    subjective: number;
    lastScore: number | null;
    averageScore: number | null;
    trendDelta: number | null;
    daysSinceLast: number | null;
    weakestCriterion: string | null;
    criteria: Array<{ name: string; average: number; last: number | null }>;
    recentThemes: string[];
    subjectiveRecent: string[];
    dominantErrorType: string | null;
  };
  errorNotebook: {
    total: number;
    /** Quantos erros entraram no detalhe (a leitura pode vir truncada). */
    shown: number;
    truncated: boolean;
    last30d: number;
    dominantCause: string | null;
    dominantOrigin: string | null;
    topTopics: Array<{ topic: string; count: number }>;
  };
  revisions: {
    /** Pendentes que cobram ação: vencidas + de hoje (definição única). */
    pending: number;
    /** Em aberto no total, incluindo as futuras. */
    openTotal: number;
    overdue: number;
    dueToday: number;
    /** Vencem na janela de 7 dias [hoje, hoje+6]. */
    next7d: number;
    next: Array<{ topic: string; discipline: string | null; date: string }>;
  };
  flashcards: {
    total: number;
    due: number;
    archived: number;
    dueFronts: string[];
  };
  notes: {
    total: number;
    recentTitles: string[];
  };
  /** Fontes cuja leitura falhou: ausência de dado não está provada. */
  unavailableSources: string[];
  plan: {
    dailyGoalMinutes: number | null;
    streak: number | null;
    cycleDisciplines: string[];
    minutes7d: Array<{ discipline: string; minutes: number }>;
    weeklyPriorities: MentorWeeklyPriority[];
  };
  /**
   * Campos aditivos do big release (opcionais para contexto antigo/
   * serializado continuar válido; `buildMentorFullContext` sempre preenche).
   */
  learnerState?: MentorLearnerState;
  /** Camadas episódica/semântica/procedural derivadas do estado (C1). */
  memoryLayers?: MemoryLayers;
  /** Hash do snapshot relevante (C7): igual = nada relevante mudou. */
  snapshotHash?: string;
  /**
   * Confronto estimativa × resultado × previsão (E1) do simulado mais
   * recente com previsão/estimativa registrada; `null` declarado quando
   * não há esse dado ou base para a faixa prevista.
   */
  srl?: EstimateConfrontation | null;
  promptBlock: string;
}

export interface MentorContextInput {
  settings?: any;
  disciplines?: any[];
  topics?: any[];
  revisions?: any[];
  errors?: any[];
  mockExams?: any[];
  essays?: any[];
  subjectiveAnswers?: any[];
  flashcards?: any[];
  notes?: any[];
  /** Total real do caderno quando `errors` veio paginado/truncado. */
  errorsTotal?: number;
  /** Ids de fontes que falharam na leitura (não é o mesmo que vazio). */
  unavailableSources?: string[];
  now?: number;
}

const DAY_MS = 86_400_000;

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pct01(value: unknown): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round((parsed > 1 ? parsed / 100 : parsed) * 100);
}

function dayOf(value: unknown): string | null {
  if (!value) return null;
  return localDayFrom(String(value)) ?? null;
}

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T12:00:00`) - Date.parse(`${fromDay}T12:00:00`)) /
      DAY_MS,
  );
}

function latestDate(values: Array<unknown>): string | null {
  const dates = values
    .map((value) => (value ? String(value) : null))
    .filter((value): value is string => Boolean(value))
    .sort();
  return dates.length > 0 ? dates[dates.length - 1] : null;
}

function dominant(values: Array<string | null | undefined>): string | null {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best: { value: string; count: number } | null = null;
  for (const [value, count] of counts) {
    if (!best || count > best.count) best = { value, count };
  }
  return best?.value ?? null;
}

export function buildMentorFullContext(
  input: MentorContextInput = {},
): MentorFullContext {
  const now = input.now ?? Date.now();
  const today = localDayISO(new Date(now));
  const settings = input.settings ?? {};
  const disciplines = input.disciplines ?? [];
  const topics = input.topics ?? [];
  const revisions = input.revisions ?? [];
  const errors = input.errors ?? [];
  const mockExams = input.mockExams ?? [];
  const essays = input.essays ?? [];
  const subjective = input.subjectiveAnswers ?? [];
  const flashcards = input.flashcards ?? [];
  const notes = input.notes ?? [];

  const disciplineName = (id: unknown): string | null =>
    disciplines.find((row) => row.id === id)?.name ?? null;
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));

  const unavailableSources = [...new Set(input.unavailableSources ?? [])];
  const selected = selectMentorExam(settings, today);
  const exam = selected
    ? {
        id: selected.id,
        name: selected.name,
        date: selected.date,
        daysRemaining: selected.daysRemaining,
        targetScore: selected.targetScore,
        selection: selected.selection,
      }
    : null;

  const legacyRows: any[] = Array.isArray(settings.editalRows)
    ? settings.editalRows.filter((row: any) => row && !row.isHeader)
    : [];
  // Edital legado só pertence à prova legada (sem concurso cadastrado).
  // Com concursos cadastrados ele não tem dono conhecido: não é do ativo,
  // não é da próxima prova, e o contexto diz isso em vez de atribuir.
  const editalRows: any[] =
    selected?.selection === "legacy"
      ? legacyRows
      : Array.isArray(selected?.exam?.editalRows)
        ? selected.exam.editalRows
        : [];
  const editalLegacyRows =
    selected?.selection === "legacy" ? 0 : legacyRows.length;
  const contentRows = editalRows.filter((row) => row && !row.isHeader);
  let edital: MentorFullContext["edital"] = null;
  if (contentRows.length > 0) {
    const coverage = computeEditalCoverage(editalRows, topics, disciplines);
    const incidenciaByBlock = new Map<string, number>();
    for (const row of contentRows) {
      const incidencia = pct01(row.incidencia);
      if (incidencia == null) continue;
      const block = String(row.discipline || "Sem disciplina");
      incidenciaByBlock.set(
        block,
        (incidenciaByBlock.get(block) ?? 0) + incidencia,
      );
    }
    edital = {
      rows: coverage.totals.rows,
      rowsCompleted: contentRows.filter((row) => row.completed).length,
      rowsLinked: coverage.totals.rowsLinked,
      coveragePercent: coverage.totals.coveragePercent,
      accuracy: coverage.totals.accuracy,
      emptyBlocks: coverage.emptyBlocks,
      testedPercent: coverage.totals.testedPercent,
      rowsNeverTested: coverage.totals.rowsNeverTested,
      weightedTestedPercent: coverage.totals.weightedTestedPercent,
      neverTestedTop: coverage.neverTestedRows
        .slice(0, 5)
        .map((row) => `${row.discipline} > ${row.topic}`),
      blocks: coverage.blocks.map((block) => ({
        discipline: block.discipline,
        rows: block.rows,
        rowsLinked: block.rowsLinked,
        questions: block.questions,
        accuracy: block.accuracy,
        incidenciaPct: incidenciaByBlock.get(block.discipline) ?? null,
        testedPercent: block.testedPercent,
        rowsNeverTested: block.rowsNeverTested,
      })),
      topRows: [...contentRows]
        .sort(
          (a, b) => (pct01(b.incidencia) ?? -1) - (pct01(a.incidencia) ?? -1),
        )
        .slice(0, 8)
        .map((row) => ({
          discipline: String(row.discipline || "Sem disciplina"),
          topic: String(row.topic || ""),
          incidenciaPct: pct01(row.incidencia),
          acertoPct: pct01(row.acerto),
          completed: Boolean(row.completed),
          linkedTopics: (Array.isArray(row.topicIds) ? row.topicIds : [])
            .map((id: number) => topicById.get(id)?.name)
            .filter((name: unknown): name is string => Boolean(name)),
          discursiva: Boolean(row.discursiva),
        })),
      hasDiscursiva: contentRows.some((row) => row.discursiva),
    };
  }

  const disciplineRows = disciplines
    .map((discipline) => {
      const resolved = Math.round(
        num(discipline.performance?.questionsResolved),
      );
      return {
        name: String(discipline.name ?? "Disciplina"),
        questionsResolved: resolved,
        accuracy:
          resolved > 0 && discipline.performance?.accuracy != null
            ? Math.round(num(discipline.performance.accuracy))
            : null,
      };
    })
    .sort((a, b) => b.questionsResolved - a.questionsResolved);
  const totalResolved = disciplineRows.reduce(
    (sum, row) => sum + row.questionsResolved,
    0,
  );
  const accuracyRows = disciplineRows.filter(
    (row) => row.accuracy != null && row.questionsResolved > 0,
  );
  const accuracyResolved = accuracyRows.reduce(
    (sum, row) => sum + row.questionsResolved,
    0,
  );
  const performance: MentorFullContext["performance"] = {
    totalResolved,
    accuracy:
      accuracyResolved > 0
        ? Math.round(
            accuracyRows.reduce(
              (sum, row) => sum + row.accuracy! * row.questionsResolved,
              0,
            ) / accuracyResolved,
          )
        : null,
    disciplines: disciplineRows,
    weakTopics: topics
      .filter(
        (topic) =>
          num(topic.performance?.questionsResolved) >= 5 &&
          topic.performance?.accuracy != null &&
          num(topic.performance.accuracy) < 65,
      )
      .sort((a, b) => num(a.performance.accuracy) - num(b.performance.accuracy))
      .slice(0, 6)
      .map((topic) => ({
        discipline: disciplineName(topic.disciplineId) ?? "Disciplina",
        topic: String(topic.name ?? "Tópico"),
        accuracy: Math.round(num(topic.performance.accuracy)),
        questionsResolved: Math.round(num(topic.performance.questionsResolved)),
      })),
  };

  const countable = countableMockExams(mockExams)
    .slice()
    .sort((a: any, b: any) =>
      String(a.completedAt ?? a.date ?? a.createdAt ?? "").localeCompare(
        String(b.completedAt ?? b.date ?? b.createdAt ?? ""),
      ),
    );
  const lastMock: any = countable[countable.length - 1] ?? null;
  const previousMock: any = countable[countable.length - 2] ?? null;
  const byDisciplineMap = new Map<
    string,
    { discipline: string; answered: number; wrong: number }
  >();
  if (lastMock && Array.isArray(lastMock.questions) && lastMock.answers) {
    for (const question of lastMock.questions) {
      const answer = lastMock.answers[question.id];
      if (!answer) continue;
      const name = String(
        question.disciplineName ??
          disciplineName(question.disciplineId) ??
          "Disciplina",
      );
      const row = byDisciplineMap.get(name) ?? {
        discipline: name,
        answered: 0,
        wrong: 0,
      };
      row.answered += 1;
      if (
        String(answer).toUpperCase() !==
        String(question.correctAnswer ?? "").toUpperCase()
      )
        row.wrong += 1;
      byDisciplineMap.set(name, row);
    }
  }
  const mockByDiscipline = [...byDisciplineMap.values()]
    .map((row) => ({
      ...row,
      accuracy:
        row.answered > 0
          ? Math.round(((row.answered - row.wrong) / row.answered) * 100)
          : 0,
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.wrong - a.wrong);
  const weakestMock = mockByDiscipline.find((row) => row.answered >= 3);
  const abandonedMocks = mockExams
    .filter((exam: any) => {
      const answered = num(exam?.correct) + num(exam?.wrong);
      return answered === 0 && (exam?.status === "in_progress" || exam?.status === "completed" || !exam?.status);
    })
    .slice()
    .sort((a: any, b: any) =>
      String(a.completedAt ?? a.date ?? a.createdAt ?? "").localeCompare(
        String(b.completedAt ?? b.date ?? b.createdAt ?? ""),
      ),
    );
  const lastAbandoned: any = abandonedMocks[abandonedMocks.length - 1] ?? null;
  const mockContext: MentorFullContext["mockExams"] = {
    total: mockExams.length,
    countable: countable.length,
    abandoned: lastAbandoned
      ? {
          name: String(lastAbandoned.name ?? "Simulado"),
          date: dayOf(lastAbandoned.completedAt ?? lastAbandoned.date ?? lastAbandoned.createdAt),
          blank: Math.round(num(lastAbandoned.blank)),
          totalQuestions: Math.round(num(lastAbandoned.totalQuestions)),
          abandoned: lastAbandoned.status === "in_progress",
        }
      : null,
    last: lastMock
      ? {
          name: String(lastMock.name ?? "Simulado"),
          date: dayOf(lastMock.completedAt ?? lastMock.date),
          scorePct: mockExamScorePct(lastMock),
          correct: Math.round(num(lastMock.correct)),
          wrong: Math.round(num(lastMock.wrong)),
          blank: Math.round(num(lastMock.blank)),
          totalQuestions: Math.max(
            Math.round(num(lastMock.totalQuestions)),
            Math.round(
              num(lastMock.correct) + num(lastMock.wrong) + num(lastMock.blank),
            ),
          ),
          cutoffPct: exam?.targetScore ?? null,
          belowCutoff:
            exam?.targetScore != null
              ? mockExamScorePct(lastMock) < exam.targetScore
              : null,
          weakestDiscipline: weakestMock?.discipline ?? null,
          weakestAccuracy: weakestMock?.accuracy ?? null,
          nextFocus: lastMock.wrapper?.nextFocus ?? null,
        }
      : null,
    trendDeltaPct:
      lastMock && previousMock
        ? mockExamScorePct(lastMock) - mockExamScorePct(previousMock)
        : null,
    averageScorePct:
      countable.length > 0
        ? Math.round(
            countable.reduce((sum, row) => sum + mockExamScorePct(row), 0) /
              countable.length,
          )
        : null,
    byDiscipline: mockByDiscipline,
  };

  const correctedEssays = essays
    .filter((essay) => essay?.correction?.score != null)
    .slice()
    .sort((a, b) =>
      String(a.updatedAt ?? a.createdAt ?? "").localeCompare(
        String(b.updatedAt ?? b.createdAt ?? ""),
      ),
    );
  const criteriaMap = new Map<string, number[]>();
  for (const essay of correctedEssays) {
    for (const [name, value] of Object.entries(
      essay.correction?.gradeBreakdown ?? {},
    )) {
      const list = criteriaMap.get(name) ?? [];
      list.push(num(value));
      criteriaMap.set(name, list);
    }
  }
  const criteria = [...criteriaMap.entries()]
    .map(([name, values]) => ({
      name,
      average:
        Math.round(
          (values.reduce((sum, value) => sum + value, 0) / values.length) * 10,
        ) / 10,
      last: values[values.length - 1] ?? null,
    }))
    .sort((a, b) => a.average - b.average);
  const lastEssayDay = latestDate([
    ...essays.map((essay) => dayOf(essay.updatedAt ?? essay.createdAt)),
    ...subjective.map((row) => dayOf(row.createdAt)),
  ]);
  const essayScores = correctedEssays.map((essay) =>
    num(essay.correction.score),
  );
  const essayContext: MentorFullContext["essays"] = {
    total: essays.length,
    corrected: correctedEssays.length,
    subjective: subjective.length,
    lastScore:
      essayScores.length > 0 ? essayScores[essayScores.length - 1] : null,
    averageScore:
      essayScores.length > 0
        ? Math.round(
            (essayScores.reduce((sum, value) => sum + value, 0) /
              essayScores.length) *
              10,
          ) / 10
        : null,
    trendDelta:
      essayScores.length >= 2
        ? Math.round(
            (essayScores[essayScores.length - 1] -
              essayScores[essayScores.length - 2]) *
              10,
          ) / 10
        : null,
    daysSinceLast: lastEssayDay ? daysBetween(lastEssayDay, today) : null,
    weakestCriterion: criteria[0]?.name ?? null,
    criteria,
    recentThemes: correctedEssays
      .slice(-3)
      .map((essay) => String(essay.title ?? "Tema"))
      .reverse(),
    subjectiveRecent: [...subjective]
      .sort((a, b) =>
        String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")),
      )
      .slice(-3)
      .map((row) => String(row.topicName ?? row.title ?? "Questão subjetiva"))
      .reverse(),
    dominantErrorType: dominant(
      correctedEssays.flatMap((essay) =>
        (essay.correction?.errors ?? []).map(
          (error: any) => error?.type as string,
        ),
      ),
    ),
  };

  const cutoff30 = new Date(now - 30 * DAY_MS).toISOString();
  const topErrorTopics = new Map<string, number>();
  for (const error of errors) {
    const name =
      topicById.get(error.topicId)?.name ?? disciplineName(error.disciplineId);
    if (!name) continue;
    topErrorTopics.set(name, (topErrorTopics.get(name) ?? 0) + 1);
  }
  const errorsTotal = Math.max(
    errors.length,
    Math.round(num(input.errorsTotal)),
  );
  const errorNotebook: MentorFullContext["errorNotebook"] = {
    total: errorsTotal,
    shown: errors.length,
    truncated: errorsTotal > errors.length,
    last30d: errors.filter(
      (error) => !error.createdAt || String(error.createdAt) >= cutoff30,
    ).length,
    dominantCause: dominant(errors.map((error) => error.cause)),
    dominantOrigin: dominant(errors.map((error) => error.errorOrigin)),
    topTopics: [...topErrorTopics.entries()]
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };

  const pendingRevisions = revisions.filter(
    (revision) => !revision.completed && !revision.ignored,
  );
  const revisionContext: MentorFullContext["revisions"] = {
    // Pendente é vencida+hoje, igual a dashboard/Mentor/notificação;
    // o total em aberto (com futuras) vai em openTotal, com rótulo próprio.
    pending: pendingRevisions.filter((revision) =>
      isRevisionDuePending(revision, today),
    ).length,
    openTotal: pendingRevisions.length,
    overdue: pendingRevisions.filter(
      (revision) => String(revision.scheduledDate) < today,
    ).length,
    dueToday: pendingRevisions.filter(
      (revision) => String(revision.scheduledDate) === today,
    ).length,
    // Janela de 7 dias corridos [hoje, hoje+6] — antes ia até hoje+7 e
    // cobria 8 dias com o rótulo "próximos 7 dias".
    next7d: pendingRevisions.filter((revision) => {
      const day = dayOf(revision.scheduledDate);
      return (
        day != null &&
        daysBetween(today, day) >= 0 &&
        daysBetween(today, day) <= 6
      );
    }).length,
    next: pendingRevisions
      .slice()
      .sort((a, b) =>
        String(a.scheduledDate).localeCompare(String(b.scheduledDate)),
      )
      .slice(0, 5)
      .map((revision) => {
        const topic = topicById.get(revision.topicId);
        return {
          topic: String(topic?.name ?? "Tópico"),
          discipline: disciplineName(topic?.disciplineId),
          date: String(revision.scheduledDate),
        };
      }),
  };

  const minutesMap = new Map<string, number>();
  for (const session of settings.studySessionLog ?? []) {
    const day = dayOf(session?.date ?? session?.startedAt);
    if (!day) continue;
    const age = daysBetween(day, today);
    if (age < 0 || age > 7) continue;
    const name = disciplineName(session.disciplineId) ?? "Estudo";
    minutesMap.set(
      name,
      (minutesMap.get(name) ?? 0) + num(session.durationMin),
    );
  }
  const cycleDisciplines = (settings.cycleConfig?.assignments ?? [])
    .map((row: any) => disciplineName(row.disciplineId))
    .filter((name: unknown): name is string => Boolean(name));

  const weeklyPriorities = buildWeeklyPriorities(
    edital,
    exam?.daysRemaining ?? null,
  );

  const plan: MentorFullContext["plan"] = {
    dailyGoalMinutes:
      settings.dailyGoalMinutes != null
        ? Math.round(num(settings.dailyGoalMinutes))
        : null,
    streak: deriveStudyStreakFromData(
      { settings, revisions, errors, topics },
      now,
    ).current,
    cycleDisciplines,
    minutes7d: [...minutesMap.entries()]
      .map(([discipline, minutes]) => ({
        discipline,
        minutes: Math.round(minutes),
      }))
      .filter((row) => row.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes),
    weeklyPriorities,
  };

  const cleanText = (value: unknown): string =>
    String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
  // Definição única de flashcard vencido (igual lei seca e tela).
  const dueFlashcards = flashcards.filter((card) =>
    isFlashcardDue(card, today),
  );
  const flashcardContext: MentorFullContext["flashcards"] = {
    total: flashcards.length,
    due: dueFlashcards.length,
    archived: flashcards.filter((card) => card.archived).length,
    dueFronts: dueFlashcards
      .map((card) => cleanText(card.front))
      .filter(Boolean)
      .slice(0, 5),
  };
  const noteContext: MentorFullContext["notes"] = {
    total: notes.length,
    recentTitles: [...notes]
      .sort((a, b) =>
        String(a.updatedAt ?? a.createdAt ?? "").localeCompare(
          String(b.updatedAt ?? b.createdAt ?? ""),
        ),
      )
      .slice(-5)
      .map((note) => cleanText(note.title))
      .filter(Boolean)
      .reverse(),
  };

  const sources: MentorContextSource[] = [
    {
      id: "edital",
      label: "Edital do concurso do Mentor",
      count: edital?.rows ?? 0,
      detail: edital
        ? `${edital.rowsLinked} de ${edital.rows} linhas ligadas a tópicos, cobertura de ${edital.coveragePercent}%, ${edital.testedPercent}% do edital já testado, ${edital.rowsNeverTested} linhas nunca testadas`
        : editalLegacyRows > 0
          ? `${editalLegacyRows} linhas de edital legado sem concurso vinculado, não atribuídas a nenhum concurso`
          : "nenhum edital importado para o concurso do Mentor",
      updatedAt: null,
    },
    {
      id: "questoes",
      label: "Questões e desempenho",
      count: totalResolved,
      detail:
        totalResolved > 0
          ? `${totalResolved} questões resolvidas${performance.accuracy != null ? `, acerto geral de ${performance.accuracy}%` : ", sem acerto registrado"}`
          : "nenhuma questão registrada",
      updatedAt: latestDate(
        topics.map((topic) => topic.performance?.lastImportedAt),
      ),
    },
    {
      id: "simulados",
      label: "Simulados e gabaritos",
      count: mockContext.countable,
      detail: mockContext.last
        ? `último: ${mockContext.last.name}, ${mockContext.last.scorePct}%${mockContext.last.cutoffPct != null ? `, meta/corte estimado de ${mockContext.last.cutoffPct}%` : ""}`
        : "nenhum simulado concluído com respostas",
      updatedAt: latestDate(
        countable.map((row: any) => row.completedAt ?? row.date),
      ),
    },
    {
      id: "discursivas",
      label: "Discursivas e redações",
      count: essayContext.corrected + essayContext.subjective,
      detail:
        essayContext.corrected + essayContext.subjective > 0
          ? `${essayContext.corrected} corrigidas, ${essayContext.subjective} subjetivas${essayContext.lastScore != null ? `, última nota ${essayContext.lastScore}` : ""}`
          : "nenhuma discursiva registrada",
      updatedAt: lastEssayDay,
    },
    {
      id: "caderno_erros",
      label: "Caderno de erros",
      count: errorNotebook.total,
      detail: errorNotebook.truncated
        ? `${errorNotebook.total} no total; detalhe calculado sobre os ${errorNotebook.shown} mais recentes (${errorNotebook.last30d} deles nos últimos 30 dias)`
        : `${errorNotebook.last30d} nos últimos 30 dias`,
      updatedAt: latestDate(errors.map((error) => error.createdAt)),
    },
    {
      id: "revisoes",
      label: "Revisões e calendário",
      // A fonte conta o total em aberto; o detalhe separa vencidas/hoje.
      count: revisionContext.openTotal,
      detail: `${revisionContext.overdue} vencidas, ${revisionContext.dueToday} para hoje, ${revisionContext.next7d} nos próximos 7 dias`,
      updatedAt: latestDate(revisions.map((row) => row.updatedAt)),
    },
    {
      id: "plano",
      label: "Plano e calendário da prova",
      count: weeklyPriorities.length,
      detail: exam
        ? `${exam.name}${exam.date ? ` em ${exam.date}` : ""}${exam.daysRemaining != null ? `, ${daysLabelText(exam.daysRemaining)}` : ""}`
        : "nenhum concurso ativo nem prova futura cadastrada",
      updatedAt: null,
    },
    {
      id: "flashcards",
      label: "Flashcards",
      count: flashcardContext.total,
      detail: `${flashcardContext.due} vencidos para revisar`,
      updatedAt: latestDate(flashcards.map((card) => card.updatedAt)),
    },
    {
      id: "anotacoes",
      label: "Anotações",
      count: noteContext.total,
      detail:
        noteContext.total > 0
          ? `${noteContext.total} anotações salvas`
          : "nenhuma anotação",
      updatedAt: latestDate(notes.map((note) => note.updatedAt)),
    },
  ].map((source) =>
    unavailableSources.includes(source.id)
      ? {
          ...source,
          status: "error" as const,
          detail:
            "não consegui ler esta fonte agora; isso não quer dizer que esteja vazia",
        }
      : { ...source, status: "ok" as const },
  );

  // Estado estruturado (P1): erros datados como tentativas incorretas por
  // tópico + tópicos fracos sem evidência. Sem acerto inventado: a base é
  // declarada no próprio objeto e no prompt.
  const errorAttempts: AttemptEvidence[] = [];
  for (const error of errors) {
    const topicName = topicById.get(error.topicId)?.name;
    const discipline =
      disciplineName(error.disciplineId) ??
      disciplineName(topicById.get(error.topicId)?.disciplineId);
    const label = topicName
      ? discipline
        ? `${discipline} > ${topicName}`
        : String(topicName)
      : discipline;
    const at = error.createdAt ? Date.parse(String(error.createdAt)) : NaN;
    if (!label || !Number.isFinite(at)) continue;
    errorAttempts.push({
      id: error.id != null ? `erro-${error.id}` : undefined,
      topic: label,
      correct: false,
      at,
      difficulty:
        error.difficulty != null && Number.isFinite(Number(error.difficulty))
          ? Number(error.difficulty)
          : undefined,
      confidence:
        error.confidence != null && Number.isFinite(Number(error.confidence))
          ? Number(error.confidence)
          : undefined,
    });
  }
  const weakTopicLabels = performance.weakTopics.map(
    (row) => `${row.discipline} > ${row.topic}`,
  );
  const learnerStateBase = buildLearnerState(errorAttempts, {
    now,
    topics: weakTopicLabels,
  });
  const learnerState: MentorLearnerState = {
    ...learnerStateBase,
    basis:
      `base: ${errorAttempts.length} erros datados do caderno de erros como ` +
      `tentativas incorretas por tópico, mais ${weakTopicLabels.length} ` +
      `tópicos fracos; nenhum acerto foi inventado — domínio nesta base ` +
      `mede só a evidência de erro registrada, não o acerto geral` +
      (errorNotebook.truncated
        ? ` (caderno truncado: detalhe sobre os ${errorNotebook.shown} erros mais recentes de ${errorNotebook.total})`
        : ""),
    incorrectAttempts: errorAttempts.length,
    weakTopicsWithoutEvidence: learnerStateBase.topics
      .filter((topic) => topic.mastery == null)
      .map((topic) => topic.topic),
  };
  // Camadas CoALA (C1) da mesma evidência; sem estratégia registrada, a
  // camada procedural fica vazia e declarada, nunca preenchida por chute.
  const memoryLayers = buildMemoryLayers({
    attempts: errorAttempts,
    state: learnerStateBase,
  });

  // SRL (E1): simulado mais recente com previsão/estimativa registrada —
  // wrapper do simulado ou previsão pré-simulado em settings. A faixa do
  // modelo sai dos simulados anteriores (ou do acerto geral, declarado);
  // sem estimativa ou sem base, `null` declarado.
  const srl = buildSrlConfrontation({
    countable,
    settings,
    performance,
  });

  const snapshotHash = hashSnapshot({
    exam,
    editalLegacyRows,
    edital,
    performance,
    mockExams: mockContext,
    essays: essayContext,
    errorNotebook,
    revisions: revisionContext,
    flashcards: flashcardContext,
    notes: noteContext,
    unavailableSources,
    plan: { ...plan, streak: null },
    learnerTopics: learnerState.topics.map((topic) => ({
      topic: topic.topic,
      attempts: topic.attempts,
      correct: topic.correct,
      lastAttemptAt: topic.lastAttemptAt,
    })),
    memoryLayerCounts: {
      episodic: memoryLayers.episodic.length,
      semantic: memoryLayers.semantic.length,
      procedural: memoryLayers.procedural.length,
    },
    srl: srl
      ? {
          estimatePct: srl.estimatePct,
          outcomePct: srl.outcomePct,
          forecast: srl.forecast,
        }
      : null,
  });

  const partial = {
    generatedAt: new Date(now).toISOString(),
    sources,
    exam,
    editalLegacyRows,
    edital,
    performance,
    mockExams: mockContext,
    essays: essayContext,
    errorNotebook,
    revisions: revisionContext,
    flashcards: flashcardContext,
    notes: noteContext,
    unavailableSources,
    plan,
    learnerState,
    memoryLayers,
    snapshotHash,
    srl,
  };
  return { ...partial, promptBlock: mentorContextPromptBlock(partial) };
}

/**
 * Confronto SRL (E1) a partir do dado real: estimativa do aluno registrada
 * no wrapper do simulado ou como previsão pré-simulado em settings, contra
 * o resultado e a faixa prevista dos simulados anteriores. Sem estimativa
 * registrada ou sem base para a faixa, devolve `null` — calibração não se
 * afirma sem dado.
 */
function buildSrlConfrontation(input: {
  countable: any[];
  settings: any;
  performance: MentorFullContext["performance"];
}): EstimateConfrontation | null {
  const { countable, settings, performance } = input;
  let estimatePct: number | null = null;
  let outcomePct: number | null = null;
  let chosenIndex = -1;
  for (let index = countable.length - 1; index >= 0; index -= 1) {
    const predicted = Number(countable[index]?.wrapper?.predictedPct);
    if (Number.isFinite(predicted)) {
      estimatePct = predicted;
      outcomePct = mockExamScorePct(countable[index]);
      chosenIndex = index;
      break;
    }
  }
  const mockPredictions = (
    Array.isArray(settings.accuracyPredictions)
      ? settings.accuracyPredictions
      : []
  ).filter(
    (record: any) =>
      (record?.kind ?? "forecast") === "forecast" &&
      ["simulado", "mock_exam", "mockExam"].includes(
        String(record?.source ?? ""),
      ) &&
      Number.isFinite(Number(record?.predictedPct)) &&
      Number.isFinite(Number(record?.actualPct)),
  );
  if (estimatePct == null && mockPredictions.length > 0) {
    const latest = [...mockPredictions].sort((a: any, b: any) =>
      String(a.finishedAt ?? a.createdAt ?? "").localeCompare(
        String(b.finishedAt ?? b.createdAt ?? ""),
      ),
    )[mockPredictions.length - 1];
    estimatePct = Number(latest.predictedPct);
    outcomePct = Number(latest.actualPct);
  }
  if (estimatePct == null || outcomePct == null) return null;

  const priorScores = countable
    .filter((_, index) => index !== chosenIndex)
    .map((row: any) => mockExamScorePct(row));
  const forecast =
    priorScores.length > 0
      ? {
          lowPct: Math.min(...priorScores),
          highPct: Math.max(...priorScores),
          basisCount: priorScores.length,
          basisLabel: "simulados concluídos anteriores",
        }
      : performance.accuracy != null && performance.totalResolved > 0
        ? {
            lowPct: performance.accuracy,
            highPct: performance.accuracy,
            basisCount: performance.totalResolved,
            basisLabel: "questões resolvidas (acerto geral)",
          }
        : null;
  if (!forecast) return null;
  return confrontEstimateOutcomeForecast({
    estimatePct,
    outcomePct,
    forecast,
  });
}

/**
 * Prioridade da semana por bloco do edital, determinística e explicável:
 * incidência (45%) x fraqueza (35%) x urgência dos dias restantes (20%).
 * Sem incidência registrada, o peso cai para a fatia de linhas do bloco.
 */
export function buildWeeklyPriorities(
  edital: MentorFullContext["edital"],
  daysRemaining: number | null,
): MentorWeeklyPriority[] {
  if (!edital || edital.blocks.length === 0) return [];
  const maxIncidencia = Math.max(
    0,
    ...edital.blocks.map((block) => block.incidenciaPct ?? 0),
  );
  const urgency =
    daysRemaining == null
      ? 0.3
      : Math.max(0, Math.min(1, 1 - Math.max(0, daysRemaining) / 90));
  return edital.blocks
    .map((block) => {
      const incidenciaNorm =
        maxIncidencia > 0
          ? (block.incidenciaPct ?? 0) / maxIncidencia
          : edital.rows > 0
            ? block.rows / edital.rows
            : 0;
      const weakness =
        block.accuracy == null ? 0.7 : (100 - block.accuracy) / 100;
      const score = Math.round(
        100 * (0.45 * incidenciaNorm + 0.35 * weakness + 0.2 * urgency),
      );
      const parts: string[] = [];
      if (block.incidenciaPct != null)
        parts.push(`incidência somada de ${block.incidenciaPct}%`);
      else parts.push(`${block.rows} linhas do edital`);
      parts.push(
        block.accuracy == null
          ? "sem questões registradas"
          : `acerto de ${block.accuracy}% em ${block.questions} questões`,
      );
      if (block.rowsNeverTested > 0) {
        parts.push(
          `${block.rowsNeverTested} ${block.rowsNeverTested === 1 ? "linha nunca testada" : "linhas nunca testadas"} (risco, não fraqueza medida)`,
        );
      }
      if (daysRemaining != null) parts.push(daysLabelText(daysRemaining));
      return {
        discipline: block.discipline,
        score,
        incidenciaPct: block.incidenciaPct,
        accuracy: block.accuracy,
        questions: block.questions,
        reason: parts.join(", "),
      };
    })
    .sort(
      (a, b) => b.score - a.score || a.discipline.localeCompare(b.discipline),
    )
    .slice(0, 5);
}

type PromptInput = Omit<MentorFullContext, "promptBlock">;

function daysLabelText(days: number): string {
  if (days === 0) return "a prova é hoje";
  if (days === 1) return "falta 1 dia para a prova";
  if (days > 1) return `faltam ${days} dias para a prova`;
  if (days === -1) return "a prova passou ontem";
  return `a prova passou há ${Math.abs(days)} dias`;
}

/** Bloco do prompt: cada fato com a fonte; ausência dita, nunca preenchida. */
export function mentorContextPromptBlock(context: PromptInput): string {
  const lines: string[] = [
    "CONTEXTO COMPLETO DO ALUNO (dados reais do SOE; cite a fonte entre colchetes ao usar um fato; se algo estiver marcado como sem dado, diga que não há esse dado, nunca invente):",
    "ESTADO DO ALUNO FORA DO MODELO: domínio, acerto e recência vêm do estado estruturado abaixo, calculado por regra auditável — verbalize a partir dele, nunca estime domínio por impressão. Fato substituído (plano, edital, preferência novos) vale o atual; o antigo é histórico, não estado. Sem dado que sustente um fato, abstenha-se de afirmá-lo (abstenção é sobre o fato, nunca sobre falar: pergunte ou proponha o próximo passo). Ao corrigir, explique por que a certa é certa e por que a marcada atrai, ancorado no gabarito visível; sem gabarito/rubrica visível, não feche a correção como verdade e aceite contestação. Dica graduada antes da solução quando o aluno ainda está tentando.",
  ];
  const { exam, edital, performance, mockExams, essays } = context;
  const unavailable = new Set(context.unavailableSources);
  const readFailed = (id: string, label: string): string =>
    `- ${label}: não foi possível ler esta fonte agora; não afirme que ela está vazia nem invente o conteúdo. [fonte: ${id}]`;
  if (unavailable.size > 0) {
    lines.push(
      `- Fontes que falharam na leitura agora: ${[...unavailable].join(", ")}. Falha de leitura não é ausência de dado.`,
    );
  }
  lines.push(
    unavailable.has("plano")
      ? readFailed("plano", "Concurso do Mentor")
      : exam
        ? `- Concurso do Mentor (${exam.selection === "active" ? "marcado como ativo" : exam.selection === "next" ? "próxima prova, nenhum marcado como ativo" : "prova legada cadastrada"}): ${exam.name}${exam.date ? ` em ${exam.date}` : ", sem data cadastrada"}${exam.daysRemaining != null ? `, ${daysLabelText(exam.daysRemaining)}` : ""}${exam.targetScore != null ? `, meta/corte estimado de ${exam.targetScore}%` : ", sem meta/corte estimado cadastrado"}. [fonte: plano]`
        : "- Concurso do Mentor: sem dado, nenhum concurso ativo nem prova futura cadastrada. [fonte: plano]",
  );
  if (unavailable.has("edital")) {
    lines.push(readFailed("edital", "Edital"));
  } else if (edital) {
    lines.push(
      `- Edital: ${edital.rows} linhas, ${edital.rowsCompleted} concluídas, ${edital.rowsLinked} ligadas a tópicos, cobertura de ${edital.coveragePercent}%${edital.accuracy != null ? `, acerto nos tópicos ligados de ${edital.accuracy}%` : ""}${edital.emptyBlocks.length > 0 ? `, blocos sem nenhuma questão: ${edital.emptyBlocks.join(", ")}` : ""}. [fonte: edital]`,
    );
    lines.push(
      `- Risco de cobertura do edital: ${edital.testedPercent}% das linhas já foram testadas${edital.weightedTestedPercent != null ? ` (${edital.weightedTestedPercent}% ponderado pela incidência registrada)` : ""}; ${edital.rowsNeverTested} ${edital.rowsNeverTested === 1 ? "linha nunca foi testada" : "linhas nunca foram testadas"}${edital.neverTestedTop.length > 0 ? `, entre elas: ${edital.neverTestedTop.join("; ")}` : ""}. Linha nunca testada é risco sem medida, não tópico fraco nem tópico dominado: não afirme domínio sobre ela. [fonte: edital]`,
    );
    for (const block of edital.blocks.slice(0, 8)) {
      lines.push(
        `  - Bloco ${block.discipline}: ${block.rows} linhas (${block.rowsLinked} ligadas), ${block.questions} questões${block.accuracy != null ? `, acerto de ${block.accuracy}%` : ", sem acerto registrado"}${block.incidenciaPct != null ? `, incidência somada de ${block.incidenciaPct}%` : ", sem incidência registrada"}, ${block.testedPercent}% do bloco testado${block.rowsNeverTested > 0 ? `, ${block.rowsNeverTested} linhas nunca testadas` : ""}. [fonte: edital]`,
      );
    }
    for (const row of edital.topRows.filter(
      (row) => row.incidenciaPct != null,
    )) {
      lines.push(
        `  - Linha de maior incidência: ${row.discipline} > ${row.topic}, incidência de ${row.incidenciaPct}%${row.acertoPct != null ? `, acerto de ${row.acertoPct}%` : ""}, ${row.completed ? "concluída" : "não concluída"}, ${row.linkedTopics.length > 0 ? `ligada a ${row.linkedTopics.join(", ")}` : "sem tópico ligado"}. [fonte: edital]`,
      );
    }
  } else {
    lines.push(
      context.editalLegacyRows > 0
        ? `- Edital: há ${context.editalLegacyRows} linhas de edital legado sem concurso vinculado; elas não pertencem a nenhum concurso conhecido e não devem ser atribuídas ao concurso do Mentor. [fonte: edital]`
        : "- Edital: sem dado, nenhum edital importado para o concurso do Mentor. [fonte: edital]",
    );
  }
  lines.push(
    unavailable.has("questoes")
      ? readFailed("questoes", "Questões")
      : performance.totalResolved > 0
        ? `- Questões: ${performance.totalResolved} resolvidas${performance.accuracy != null ? `, acerto geral de ${performance.accuracy}%` : ", sem acerto registrado"}. Por disciplina: ${performance.disciplines
            .filter((row) => row.questionsResolved > 0)
            .slice(0, 8)
            .map(
              (row) =>
                `${row.name} ${row.accuracy != null ? `${row.accuracy}%` : "sem acerto registrado"} em ${row.questionsResolved}`,
            )
            .join("; ")}. [fonte: questoes]`
        : "- Questões: sem dado, nenhuma questão registrada. [fonte: questoes]",
  );
  if (performance.weakTopics.length > 0) {
    lines.push(
      `- Tópicos fracos: ${performance.weakTopics.map((row) => `${row.discipline} > ${row.topic} (${row.accuracy}% em ${row.questionsResolved})`).join("; ")}. [fonte: questoes]`,
    );
  }
  if (unavailable.has("simulados")) {
    lines.push(readFailed("simulados", "Simulados"));
  } else if (mockExams.last) {
    const last = mockExams.last;
    lines.push(
      `- Simulados: ${mockExams.countable} concluídos com respostas. Último: ${last.name}${last.date ? ` em ${last.date}` : ""}, nota de ${last.scorePct}% (${last.correct} acertos, ${last.wrong} erros, ${last.blank} em branco de ${last.totalQuestions})${last.cutoffPct != null ? `, meta/corte estimado de ${last.cutoffPct}% (${last.belowCutoff ? "abaixo" : "acima"})` : ", sem meta/corte estimado para comparar"}${mockExams.trendDeltaPct != null ? `, variação de ${mockExams.trendDeltaPct} pontos contra o anterior` : ""}${last.weakestDiscipline ? `, bloco mais fraco: ${last.weakestDiscipline}${last.weakestAccuracy != null ? ` com ${last.weakestAccuracy}%` : ""}` : ""}${last.nextFocus ? `, foco anotado pelo aluno: ${last.nextFocus}` : ""}. [fonte: simulados]`,
    );
    if (mockExams.byDiscipline.length > 0) {
      lines.push(
        `  - Erros do último simulado por disciplina: ${mockExams.byDiscipline.map((row) => `${row.discipline} ${row.wrong} erros em ${row.answered} respondidas (${row.accuracy}%)`).join("; ")}. [fonte: simulados]`,
      );
    }
  } else {
    lines.push(
      "- Simulados: sem dado, nenhum simulado concluído com respostas. [fonte: simulados]",
    );
  }
  if (unavailable.has("discursivas")) {
    lines.push(readFailed("discursivas", "Discursivas"));
  } else if (essays.corrected + essays.subjective > 0) {
    lines.push(
      `- Discursivas: ${essays.corrected} corrigidas e ${essays.subjective} subjetivas${essays.lastScore != null ? `, última nota ${essays.lastScore}` : ""}${essays.averageScore != null ? `, média ${essays.averageScore}` : ""}${essays.trendDelta != null ? `, variação de ${essays.trendDelta} contra a anterior` : ""}${essays.daysSinceLast != null ? `, último treino há ${essays.daysSinceLast} dias` : ""}${essays.recentThemes.length > 0 ? `, temas recentes: ${essays.recentThemes.join("; ")}` : ""}${essays.subjectiveRecent.length > 0 ? `, subjetivas recentes: ${essays.subjectiveRecent.join("; ")}` : ""}${essays.dominantErrorType ? `, desvio mais repetido: ${essays.dominantErrorType}` : ""}. [fonte: discursivas]`,
    );
    if (essays.criteria.length > 0) {
      lines.push(
        `  - Critérios (média e última): ${essays.criteria.map((row) => `${row.name} média ${row.average}${row.last != null ? `, última ${row.last}` : ""}`).join("; ")}${essays.weakestCriterion ? `. Critério mais fraco: ${essays.weakestCriterion}` : ""}. [fonte: discursivas]`,
      );
    }
  } else {
    lines.push(
      "- Discursivas: sem dado, nenhuma discursiva ou redação registrada. [fonte: discursivas]",
    );
  }
  const errors = context.errorNotebook;
  lines.push(
    unavailable.has("caderno_erros")
      ? readFailed("caderno_erros", "Caderno de erros")
      : `- Caderno de erros: ${errors.total} erros no total${errors.truncated ? `; o detalhe abaixo vem dos ${errors.shown} mais recentes, não do caderno inteiro` : ""} (${errors.last30d} nos últimos 30 dias${errors.truncated ? " dentro desse recorte" : ""})${errors.dominantCause ? `, causa dominante${errors.truncated ? " no recorte" : ""}: ${errors.dominantCause}` : ""}${errors.dominantOrigin ? `, origem dominante${errors.truncated ? " no recorte" : ""}: ${errors.dominantOrigin}` : ""}${errors.topTopics.length > 0 ? `, pontos que mais voltam${errors.truncated ? " no recorte" : ""}: ${errors.topTopics.map((row) => `${row.topic} (${row.count})`).join("; ")}` : ""}. [fonte: caderno_erros]`,
  );
  const revisions = context.revisions;
  lines.push(
    unavailable.has("revisoes")
      ? readFailed("revisoes", "Revisões")
      : `- Revisões: ${revisions.pending} pendentes (vencidas ou de hoje; ${revisions.openTotal} em aberto no total, incluindo futuras), ${revisions.overdue} vencidas, ${revisions.dueToday} para hoje, ${revisions.next7d} nos próximos 7 dias${revisions.next.length > 0 ? `. Próximas: ${revisions.next.map((row) => `${row.topic} em ${row.date}`).join("; ")}` : ""}. [fonte: revisoes]`,
  );
  const flashcards = context.flashcards;
  lines.push(
    unavailable.has("flashcards")
      ? readFailed("flashcards", "Flashcards")
      : flashcards.total > 0
        ? `- Flashcards: ${flashcards.total} salvos, ${flashcards.due} vencidos para revisar${flashcards.archived > 0 ? `, ${flashcards.archived} arquivados` : ""}${flashcards.dueFronts.length > 0 ? `. Frentes vencidas: ${flashcards.dueFronts.join("; ")}` : ""}. [fonte: flashcards]`
        : "- Flashcards: sem dado, nenhum flashcard salvo. [fonte: flashcards]",
  );
  const notes = context.notes;
  lines.push(
    unavailable.has("anotacoes")
      ? readFailed("anotacoes", "Anotações")
      : notes.total > 0
        ? `- Anotações: ${notes.total} salvas${notes.recentTitles.length > 0 ? `. Títulos recentes: ${notes.recentTitles.join("; ")}` : ""}. [fonte: anotacoes]`
        : "- Anotações: sem dado, nenhuma anotação salva. [fonte: anotacoes]",
  );
  const plan = context.plan;
  lines.push(
    `- Plano: ${plan.dailyGoalMinutes != null ? `meta diária de ${plan.dailyGoalMinutes} minutos` : "sem meta diária cadastrada"}${plan.streak != null ? `, sequência de ${plan.streak} dias` : ""}${plan.cycleDisciplines.length > 0 ? `, ciclo: ${plan.cycleDisciplines.join(", ")}` : ""}${plan.minutes7d.length > 0 ? `, minutos nos últimos 7 dias: ${plan.minutes7d.map((row) => `${row.discipline} ${row.minutes}`).join("; ")}` : ", sem minutos registrados nos últimos 7 dias"}. [fonte: plano]`,
  );
  if (plan.weeklyPriorities.length > 0) {
    lines.push(
      `- Prioridades da semana (incidência x fraqueza x dias restantes, conta determinística do app): ${plan.weeklyPriorities.map((row) => `${row.discipline} (prioridade ${row.score}: ${row.reason})`).join("; ")}. [fonte: plano]`,
    );
  }
  const learnerState = context.learnerState;
  if (unavailable.has("caderno_erros")) {
    lines.push(readFailed("caderno_erros", "Estado estruturado do aluno"));
  } else if (learnerState) {
    const measured = learnerState.topics.filter(
      (topic) => topic.mastery != null,
    );
    lines.push(
      `- Estado estruturado do aluno (${learnerState.basis}): ${
        measured.length > 0
          ? measured
              .slice(0, 6)
              .map(
                (topic) =>
                  `${topic.topic}: domínio ${topic.mastery!.toFixed(2)} nesta base, ${topic.attempts} ${topic.attempts === 1 ? "erro datado" : "erros datados"}${topic.daysSinceLastAttempt != null ? `, último há ${Math.round(topic.daysSinceLastAttempt)} dias` : ""}`,
              )
              .join("; ")
          : "nenhum tópico com erro datado nesta base"
      }${learnerState.weakTopicsWithoutEvidence.length > 0 ? `. Tópicos fracos sem evidência datada nesta base (abstenha-se de afirmar domínio sobre eles): ${learnerState.weakTopicsWithoutEvidence.join("; ")}` : ""}. [fonte: caderno_erros]`,
    );
  } else {
    lines.push(
      "- Estado estruturado do aluno: sem dado neste contexto; abstenha-se de afirmar domínio por tópico. [fonte: caderno_erros]",
    );
  }
  const memoryLayers = context.memoryLayers;
  lines.push(
    memoryLayers
      ? `- Memória em camadas: ${memoryLayers.episodic.length} episódios datados, ${memoryLayers.semantic.length} fatos consolidados por tópico, ${memoryLayers.procedural.length} estratégias com desfecho registrado${memoryLayers.procedural.length === 0 ? " (nenhuma estratégia registrada; não afirme que alguma estratégia funcionou ou falhou)" : ""}. Episódio não é fato consolidado e fato consolidado não é estratégia. [fonte: caderno_erros]`
      : "- Memória em camadas: sem dado neste contexto; abstenha-se de afirmar o que funcionou antes. [fonte: caderno_erros]",
  );
  lines.push(
    context.snapshotHash
      ? `- Snapshot do contexto: hash ${context.snapshotHash}. Hash igual ao de um contexto anterior significa que nada relevante mudou: não apresente fato antigo como novidade. [fonte: contexto]`
      : "- Snapshot do contexto: sem hash neste contexto; abstenha-se de afirmar que algo mudou ou não mudou desde a última conversa. [fonte: contexto]",
  );
  if (unavailable.has("simulados")) {
    lines.push(readFailed("simulados", "Calibração estimativa × resultado"));
  } else if (context.srl) {
    lines.push(
      `- Calibração estimativa × resultado × previsão: ${context.srl.text} [fonte: simulados]`,
    );
  } else {
    lines.push(
      "- Calibração estimativa × resultado × previsão: sem dado, nenhum simulado com previsão/estimativa registrada e base para a faixa prevista; abstenha-se de afirmar que o aluno superestima ou subestima o próprio desempenho. [fonte: simulados]",
    );
  }
  return lines.join("\n");
}

/** Fragmento que os sinais proativos leem (mesma fotografia, sem recalcular). */
export function mentorContextPolicyFragment(
  context: MentorFullContext,
  today: string = localDayISO(),
): Pick<
  MentorPolicyData,
  | "mockExam"
  | "essayTraining"
  | "editalCoverage"
  | "mockAbandoned"
  | "examRegistered"
  | "editalRegistered"
> & { redacaoTraining: { count: number; daysSinceLast?: number; weakestCriterion?: string } } {
  const last = context.mockExams.last;
  const abandoned = context.mockExams.abandoned;
  return {
    // Ausência conhecida vira fato; fonte indisponível não prova ausência.
    examRegistered: context.unavailableSources.length
      ? undefined
      : context.exam != null,
    editalRegistered: context.unavailableSources.length
      ? undefined
      : context.edital != null,
    mockAbandoned: abandoned
      ? {
          name: abandoned.name,
          date: abandoned.date ?? undefined,
          blank: abandoned.blank,
          totalQuestions: abandoned.totalQuestions,
          daysSince: abandoned.date
            ? Math.max(0, daysBetween(abandoned.date, today))
            : undefined,
          abandoned: abandoned.abandoned,
        }
      : undefined,
    redacaoTraining: {
      count: context.essays.corrected,
      daysSinceLast: context.essays.daysSinceLast ?? undefined,
      weakestCriterion: context.essays.weakestCriterion ?? undefined,
    },
    mockExam: last
      ? {
          name: last.name,
          date: last.date ?? undefined,
          scorePct: last.scorePct,
          cutoffPct: last.cutoffPct ?? undefined,
          weakestDiscipline: last.weakestDiscipline ?? undefined,
          weakestAccuracy: last.weakestAccuracy ?? undefined,
        }
      : undefined,
    essayTraining: {
      count: context.essays.corrected + context.essays.subjective,
      daysSinceLast: context.essays.daysSinceLast ?? undefined,
      trendDelta: context.essays.trendDelta ?? undefined,
      lastScore: context.essays.lastScore ?? undefined,
      weakestCriterion: context.essays.weakestCriterion ?? undefined,
      editalHasDiscursiva: context.edital?.hasDiscursiva ?? false,
    },
    editalCoverage: context.edital
      ? {
          coveragePercent: context.edital.coveragePercent,
          rows: context.edital.rows,
          rowsLinked: context.edital.rowsLinked,
          emptyBlock: context.edital.emptyBlocks[0],
          topPriority: context.plan.weeklyPriorities[0]?.discipline,
        }
      : undefined,
  };
}
