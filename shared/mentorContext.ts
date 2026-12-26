/**
 * Contexto completo do Mentor: uma fotografia só, montada dos dados reais,
 * igual no servidor e no celular (Dexie). Alimenta o prompt do chat, o painel
 * "O que o Mentor vê", os sinais proativos e as prioridades da semana.
 *
 * Regra: sem dado, o contexto diz que não há dado. Nada aqui inventa número,
 * lê storage, rede ou IA.
 */
import { lastWrongAt } from "./errorNotebook";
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
  buildQuestionBankContextBlock,
  mentorBankMetaFromSettings,
  sanitizeMentorBankMeta,
  type MentorBankMeta,
} from "./mentorQuestionBank";
import {
  buildReflectionProvocation,
  buildWeeklyPlan,
  confrontEstimateOutcomeForecast,
  createNegotiableAgenda,
  proposePlanAdjustment,
  replanOnContradiction,
  type AgendaAssumption,
  type EstimateConfrontation,
  type NegotiableAgenda,
  type PlanAdjustmentProposal,
  type PlanDecisionRecord,
  type ReflectionObservation,
  type ReflectionProvocation,
  type SubjectGap,
  type WeeklyPlan,
  type WeeklyPlanItemInput,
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
  /**
   * Agenda negociável + plano semanal viável + propostas/decisão SRL
   * (A4, C8, E2) e provocação de reflexão (A5), derivados do dado real e
   * do estado persistido em `settings.mentorAgendaState`. Opcional para
   * contexto antigo/serializado continuar válido.
   */
  agenda?: MentorAgendaContext | null;
  /**
   * Base de questões própria (Fase 6): resumo injetado pelo cliente, que é
   * quem lê o pacote importado no aparelho. Sem injeção (servidor sem
   * acesso à base, contexto antigo), `installed: false` e o bloco declara
   * a ausência — nunca afirma contagem que não leu.
   */
  questionBank?: {
    installed: boolean;
    version: string | null;
    total: number;
    ageDays: number | null;
    /** Resumo completo sanitizado (contagens), para política/catálogo. */
    meta: MentorBankMeta | null;
    /** Bloco pronto do prompt, com `[fonte: base_questoes]`. */
    block: string;
  };
  promptBlock: string;
}

/**
 * Estado persistido da agenda (settings.mentorAgendaState, espelhado no
 * aparelho pelo painel): premissas corrigidas pelo aluno, histórico das
 * correções e a última decisão sobre proposta. É o que fecha o ciclo SRL:
 * a decisão volta para a derivação do próximo plano/contexto.
 */
export interface MentorAgendaState {
  version: 1;
  assumptions: AgendaAssumption[];
  history: NegotiableAgenda["history"];
  lastDecision: PlanDecisionRecord | null;
  /** Chaves das propostas já decididas: proposta decidida não volta a cobrar. */
  decidedProposalKeys: string[];
  updatedAt: string;
}

export interface MentorAgendaProposal extends PlanAdjustmentProposal {
  /** Identidade da proposta (hash do conteúdo): decisão é sobre ela. */
  key: string;
  kind: "contradicao" | "ajuste";
}

export interface MentorAgendaContext {
  assumptions: AgendaAssumption[];
  derivedWeeklyCapacityMinutes: number;
  history: NegotiableAgenda["history"];
  /** Plano vigente: o da decisão do aluno ou o derivado dos dados. */
  plan: WeeklyPlan;
  planSource: "decisao_do_aluno" | "derivado_dos_dados";
  /** Plano recalculado agora dos dados, mesmo quando o vigente é decisão. */
  derivedPlan: WeeklyPlan;
  /** Contradição dado × plano (C8), quando o observado contradiz o esperado. */
  contradiction: {
    subject: string;
    observedAccuracyPct: number;
    expectedAccuracyPct: number;
    replanned: boolean;
    reason: string;
  } | null;
  /** Propostas aguardando decisão do aluno (aceitar/recusar/ajustar). */
  proposals: MentorAgendaProposal[];
  lastDecision: PlanDecisionRecord | null;
  decidedProposalKeys: string[];
  /** Provocação de reflexão com incerteza (A5), ou null sem observação. */
  provocation: ReflectionProvocation | null;
  /** De onde cada número saiu; padrão declarado não é fato sobre o aluno. */
  basis: string;
  /** updatedAt do estado persistido que alimentou esta derivação. */
  stateUpdatedAt: string | null;
}

/** Lê o estado persistido sem confiar no formato: fora do contrato, null. */
export function parseMentorAgendaState(
  raw: unknown,
): MentorAgendaState | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const assumptions = (
    Array.isArray(record.assumptions) ? record.assumptions : []
  ).filter(
    (row): row is AgendaAssumption =>
      Boolean(row) &&
      typeof row === "object" &&
      typeof (row as AgendaAssumption).id === "string" &&
      typeof (row as AgendaAssumption).label === "string" &&
      Number.isFinite(Number((row as AgendaAssumption).value)) &&
      typeof (row as AgendaAssumption).source === "string",
  );
  const history = (
    Array.isArray(record.history) ? record.history : []
  ).filter(
    (row): row is NegotiableAgenda["history"][number] =>
      Boolean(row) &&
      typeof row === "object" &&
      typeof (row as { assumptionId?: unknown }).assumptionId === "string" &&
      Number.isFinite(Number((row as { from?: unknown }).from)) &&
      Number.isFinite(Number((row as { to?: unknown }).to)) &&
      typeof (row as { atIso?: unknown }).atIso === "string",
  );
  const decisionRaw = record.lastDecision as
    | Record<string, unknown>
    | null
    | undefined;
  const lastDecision: PlanDecisionRecord | null =
    decisionRaw &&
    (decisionRaw.decision === "aceito" ||
      decisionRaw.decision === "recusado" ||
      decisionRaw.decision === "ajustado") &&
    typeof decisionRaw.decidedAtIso === "string" &&
    decisionRaw.effectivePlan &&
    typeof decisionRaw.effectivePlan === "object" &&
    Array.isArray(
      (decisionRaw.effectivePlan as WeeklyPlan).entries,
    )
      ? (decisionRaw as unknown as PlanDecisionRecord)
      : null;
  return {
    version: 1,
    assumptions,
    history,
    lastDecision,
    decidedProposalKeys: (
      Array.isArray(record.decidedProposalKeys)
        ? record.decidedProposalKeys
        : []
    ).filter((key): key is string => typeof key === "string"),
    updatedAt:
      typeof record.updatedAt === "string" ? record.updatedAt : "",
  };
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
  /**
   * Resumo da base de questões (`getBankMetaForMentor` no cliente). Quem
   * monta o contexto sem acesso ao pacote (servidor) omite: a ausência é
   * declarada no bloco, não fingida como base vazia. `readAt` (quando o
   * resumo foi lido do aparelho) presente e velho (>24h) = não confirmado.
   */
  questionBank?: (MentorBankMeta & { readAt?: string | null }) | null;
  /**
   * Tentativas para desempenho por origem (base × Browser). Sem isto, cai
   * para `settings.questionAttempts` quando existir; sem nenhum dos dois,
   * o bloco não inventa desempenho por origem.
   */
  questionAttempts?: any[];
  now?: number;
}

const DAY_MS = 86_400_000;

/** Meta persistido da base vale por 24h; depois é "não confirmado". */
export const BANK_META_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * O meta ainda confirma a base? Função única de freshness (contexto,
 * ciclo proativo servidor/celular, chat local e router): sem `readAt`
 * válido, ou lido há mais de 24h (tolerância de relógio de 5 min), não
 * confirma — quem lê declara ausência/não confirmado em vez de afirmar
 * a versão antiga. Meta injetado recém-lido sem `readAt` é tratado por
 * quem chama (leitura deste turno), não aqui: aqui, sem readAt = idade
 * desconhecida = não confirmado.
 */
export function isBankMetaFresh(
  meta: unknown,
  now: number = Date.now(),
): boolean {
  if (!meta || typeof meta !== "object") return false;
  const readAt = (meta as { readAt?: unknown }).readAt;
  if (typeof readAt !== "string") return false;
  const parsed = Date.parse(readAt);
  if (Number.isNaN(parsed)) return false;
  const age = now - parsed;
  return age >= -5 * 60_000 && age <= BANK_META_MAX_AGE_MS;
}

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
      (error) => !lastWrongAt(error) || lastWrongAt(error) >= cutoff30,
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

  // Base de questões: o resumo vem injetado pelo cliente (o pacote vive no
  // aparelho). Sem injeção explícita, cai para o último resumo persistido
  // em settings pelo chat (`questionBankMeta`); `null` explícito é ausência
  // declarada pelo aparelho e não é sobrescrito. Sem nenhum dos dois,
  // ausência declarada — o servidor não lê a base. Freshness (24h): meta
  // persistido velho ou sem readAt não confirma a base; injetado com
  // readAt velho idem. Injetado sem readAt é leitura recém-chegada do
  // aparelho neste turno e vale como sempre valeu no chat.
  const injectedReadAt =
    input.questionBank && typeof input.questionBank === "object"
      ? (input.questionBank as { readAt?: unknown }).readAt
      : undefined;
  const bankMeta =
    input.questionBank !== undefined
      ? injectedReadAt && !isBankMetaFresh(input.questionBank, now)
        ? null
        : sanitizeMentorBankMeta(input.questionBank)
      : isBankMetaFresh(
            (settings as Record<string, unknown>).questionBankMeta,
            now,
          )
        ? mentorBankMetaFromSettings(settings)
        : null;
  const bankAttempts = Array.isArray(input.questionAttempts)
    ? input.questionAttempts
    : Array.isArray(settings.questionAttempts)
      ? settings.questionAttempts
      : null;
  const questionBank: NonNullable<MentorFullContext["questionBank"]> = {
    installed: Boolean(bankMeta?.installed),
    version: bankMeta?.version ?? null,
    total:
      bankMeta?.installed && typeof bankMeta.total === "number"
        ? bankMeta.total
        : 0,
    ageDays:
      bankMeta?.installed && typeof bankMeta.ageDays === "number"
        ? bankMeta.ageDays
        : null,
    meta: bankMeta,
    block: buildQuestionBankContextBlock(bankMeta, performance.weakTopics, {
      attempts: bankAttempts,
    }),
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
      id: "base_questoes",
      label: "Base de questões",
      count: questionBank.total,
      detail: questionBank.installed
        ? `${questionBank.total} questões na base própria${questionBank.version ? ` (versão ${questionBank.version})` : ""}${questionBank.ageDays != null ? `, pacote com ${questionBank.ageDays} ${questionBank.ageDays === 1 ? "dia" : "dias"}` : ""}`
        : "base de questões não importada neste aparelho",
      updatedAt: null,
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
      updatedAt: latestDate(errors.map((error) => lastWrongAt(error))),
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
    if (error.reviewState === "superado") continue;
    const at = Date.parse(lastWrongAt(error));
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

  // Agenda negociável (A4) + plano viável/replanejo (C8) + proposta e
  // decisão SRL (E2) + provocação (A5): tudo derivado do dado real acima e
  // do estado persistido em settings.mentorAgendaState (premissas
  // corrigidas e última decisão do aluno voltam para a derivação).
  const pendingByDiscipline = new Map<string, number>();
  for (const revision of pendingRevisions) {
    if (!isRevisionDuePending(revision, today)) continue;
    const topic = topicById.get(revision.topicId);
    const name =
      disciplineName(topic?.disciplineId) ??
      disciplineName(revision.disciplineId);
    if (!name) continue;
    pendingByDiscipline.set(name, (pendingByDiscipline.get(name) ?? 0) + 1);
  }
  const agenda = buildMentorAgenda({
    settings,
    today,
    examTargetScore: exam?.targetScore ?? null,
    dailyGoalMinutes: plan.dailyGoalMinutes,
    weeklyPriorities,
    minutes7d: plan.minutes7d,
    performanceAccuracy: performance.accuracy,
    mockWeakest: mockContext.byDiscipline[0] ?? null,
    mockLastScorePct: mockContext.last?.scorePct ?? null,
    mockAverageScorePct: mockContext.averageScorePct,
    mockCountable: mockContext.countable,
    pendingByDiscipline,
    srl,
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
    questionBank: {
      installed: questionBank.installed,
      version: questionBank.version,
      total: questionBank.total,
    },
    agenda: {
      capacityMinutes: agenda.derivedWeeklyCapacityMinutes,
      assumptions: agenda.assumptions.map((row) => [row.id, row.value]),
      planEntries: agenda.plan.entries,
      planSource: agenda.planSource,
      proposalKeys: agenda.proposals.map((row) => row.key),
      lastDecision: agenda.lastDecision
        ? [agenda.lastDecision.decision, agenda.lastDecision.decidedAtIso]
        : null,
      provocation: agenda.provocation?.tension ?? null,
    },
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
    agenda,
    questionBank,
  };
  return { ...partial, promptBlock: mentorContextPromptBlock(partial) };
}

/**
 * Agenda negociável (A4), plano semanal viável e replanejo por contradição
 * (C8), proposta de ajuste + decisão registrada (E2) e provocação com
 * incerteza (A5) — derivados do dado real do contexto e do estado que o
 * aluno persistiu (premissas corrigidas, última decisão). Premissa sem dado
 * entra como padrão DECLARADO e corrigível, nunca como fato sobre o aluno.
 * Proposta já decidida (mesma chave) não volta a cobrar; dado novo gera
 * proposta nova. Recusar mantém o plano vigente — nada aqui se impõe.
 */
function buildMentorAgenda(input: {
  settings: any;
  today: string;
  examTargetScore: number | null;
  dailyGoalMinutes: number | null;
  weeklyPriorities: MentorWeeklyPriority[];
  minutes7d: Array<{ discipline: string; minutes: number }>;
  performanceAccuracy: number | null;
  mockWeakest: { discipline: string; answered: number; accuracy: number } | null;
  mockLastScorePct: number | null;
  mockAverageScorePct: number | null;
  mockCountable: number;
  pendingByDiscipline: Map<string, number>;
  srl: EstimateConfrontation | null;
}): MentorAgendaContext {
  const state = parseMentorAgendaState(input.settings?.mentorAgendaState);
  const persisted = new Map(
    (state?.assumptions ?? []).map((row) => [row.id, row]),
  );

  // Dias/sessões reais de estudo nos últimos 7 dias (log de sessões).
  const studyDays = new Set<string>();
  let sessions7d = 0;
  for (const session of input.settings?.studySessionLog ?? []) {
    const day = dayOf(session?.date ?? session?.startedAt);
    if (!day) continue;
    const age = daysBetween(day, input.today);
    if (age < 0 || age > 6) continue;
    studyDays.add(day);
    sessions7d += 1;
  }

  const assumption = (
    id: string,
    label: string,
    fallbackValue: number,
    fallbackSource: string,
  ): AgendaAssumption =>
    persisted.get(id) ?? { id, label, value: fallbackValue, source: fallbackSource };

  const assumptions: AgendaAssumption[] = [
    assumption(
      "minutos_por_dia",
      "Minutos de estudo por dia",
      input.dailyGoalMinutes != null && input.dailyGoalMinutes > 0
        ? input.dailyGoalMinutes
        : 240,
      input.dailyGoalMinutes != null && input.dailyGoalMinutes > 0
        ? "meta diária cadastrada"
        : "padrão do app, sem meta diária cadastrada — corrija se não for sua realidade",
    ),
    assumption(
      "dias_por_semana",
      "Dias de estudo por semana",
      studyDays.size > 0 ? studyDays.size : 5,
      studyDays.size > 0
        ? "dias com estudo registrados nos últimos 7 dias"
        : "padrão declarado, sem registro de estudo nos últimos 7 dias — corrija se não for sua realidade",
    ),
    assumption(
      "minutos_por_revisao",
      "Minutos por revisão vencida",
      10,
      "padrão declarado para dimensionar o backlog — corrija se suas revisões levam outro tempo",
    ),
  ];
  if (input.examTargetScore != null || persisted.has("meta_acerto_pct")) {
    assumptions.push(
      assumption(
        "meta_acerto_pct",
        "Meta de acerto usada na agenda (%)",
        input.examTargetScore ?? 0,
        "meta/corte estimado do concurso do Mentor",
      ),
    );
  }
  const negotiable = createNegotiableAgenda(assumptions);
  const capacity = negotiable.derivedWeeklyCapacityMinutes;
  const minutesPerRevision = Math.max(
    0,
    assumptions.find((row) => row.id === "minutos_por_revisao")?.value ?? 10,
  );
  const targetAccuracy =
    assumptions.find((row) => row.id === "meta_acerto_pct")?.value ??
    input.performanceAccuracy;

  // Itens do plano: bloco base + fraqueza medida + backlog de revisões da
  // matéria (contagem real × premissa de minutos por revisão).
  const items: WeeklyPlanItemInput[] = input.weeklyPriorities.map(
    (priority) => {
      const weakness =
        priority.accuracy == null
          ? 0.5
          : Math.min(1, Math.max(0, (100 - priority.accuracy) / 100));
      const backlog = input.pendingByDiscipline.get(priority.discipline) ?? 0;
      return {
        subject: priority.discipline,
        requestedMinutes: Math.round(
          45 + 45 * weakness + backlog * minutesPerRevision,
        ),
        priority: priority.score,
      };
    },
  );
  const prioritySubjects = new Set(items.map((row) => row.subject));
  for (const [discipline, backlog] of input.pendingByDiscipline) {
    if (prioritySubjects.has(discipline) || backlog <= 0) continue;
    items.push({
      subject: discipline,
      requestedMinutes: Math.round(backlog * minutesPerRevision),
      // Sem prioridade de edital medida, entra depois das prioridades.
      priority: Math.min(40, backlog),
    });
  }
  const derivedPlan = buildWeeklyPlan({ items, capacityMinutes: capacity });

  // Plano vigente: o da decisão do aluno, salvo se ele corrigiu uma
  // premissa depois de decidir (premissas novas recalculam) ou a capacidade
  // da decisão não é mais a derivada.
  const lastDecision = state?.lastDecision ?? null;
  const correctedAfterDecision = Boolean(
    lastDecision &&
      (state?.history ?? []).some(
        (row) => row.atIso > lastDecision.decidedAtIso,
      ),
  );
  const decisionPlanUsable = Boolean(
    lastDecision &&
      !correctedAfterDecision &&
      lastDecision.effectivePlan.capacityMinutes === capacity,
  );
  const plan = decisionPlanUsable ? lastDecision!.effectivePlan : derivedPlan;
  const planSource = decisionPlanUsable
    ? ("decisao_do_aluno" as const)
    : ("derivado_dos_dados" as const);

  const decidedKeys = new Set(state?.decidedProposalKeys ?? []);
  const proposals: MentorAgendaProposal[] = [];
  const sameEntries = (a: WeeklyPlan, b: WeeklyPlan): boolean =>
    JSON.stringify(a.entries) === JSON.stringify(b.entries);
  const addProposal = (
    kind: MentorAgendaProposal["kind"],
    proposal: PlanAdjustmentProposal,
  ) => {
    if (proposal.rationale.length === 0) return;
    if (sameEntries(proposal.proposedPlan, plan)) return;
    const key = hashSnapshot({
      kind,
      entries: proposal.proposedPlan.entries,
      rationale: proposal.rationale,
    });
    if (decidedKeys.has(key)) return;
    proposals.push({ ...proposal, key, kind });
  };

  // C8: maior contradição observado × esperado (simulado ou acerto medido).
  let contradiction: MentorAgendaContext["contradiction"] = null;
  if (targetAccuracy != null && targetAccuracy > 0) {
    const candidates: Array<{
      subject: string;
      observedAccuracyPct: number;
      basis: number;
    }> = [];
    if (input.mockWeakest && input.mockWeakest.answered >= 3) {
      candidates.push({
        subject: input.mockWeakest.discipline,
        observedAccuracyPct: input.mockWeakest.accuracy,
        basis: input.mockWeakest.answered,
      });
    }
    for (const priority of input.weeklyPriorities) {
      if (priority.accuracy != null && priority.questions >= 5) {
        candidates.push({
          subject: priority.discipline,
          observedAccuracyPct: priority.accuracy,
          basis: priority.questions,
        });
      }
    }
    const worst = candidates.sort(
      (a, b) => a.observedAccuracyPct - b.observedAccuracyPct,
    )[0];
    if (worst) {
      const replanned = replanOnContradiction(plan, {
        subject: worst.subject,
        observedAccuracyPct: worst.observedAccuracyPct,
        expectedAccuracyPct: targetAccuracy,
      });
      contradiction = {
        subject: worst.subject,
        observedAccuracyPct: worst.observedAccuracyPct,
        expectedAccuracyPct: targetAccuracy,
        replanned: replanned.replanned,
        reason: replanned.reason,
      };
      if (replanned.replanned) {
        addProposal("contradicao", {
          proposedPlan: replanned.plan,
          rationale: [replanned.reason],
        });
      }
    }
  }

  // E2: proposta de ajuste a partir das lacunas (planejado × feito, acerto
  // × meta). O planejado é o plano vigente — inclusive o que o aluno
  // aceitou/ajustou na decisão anterior: é assim que a decisão alimenta o
  // próximo ciclo.
  if (targetAccuracy != null && targetAccuracy > 0) {
    const actualByDiscipline = new Map(
      input.minutes7d.map((row) => [row.discipline, row.minutes]),
    );
    const gaps: SubjectGap[] = input.weeklyPriorities
      .filter((priority) => priority.accuracy != null)
      .map((priority) => ({
        subject: priority.discipline,
        plannedMinutes:
          plan.entries.find((row) => row.subject === priority.discipline)
            ?.allocatedMinutes ?? 0,
        actualMinutes: actualByDiscipline.get(priority.discipline) ?? 0,
        accuracyPct: priority.accuracy!,
        targetAccuracyPct: targetAccuracy,
      }));
    if (gaps.length > 0) {
      addProposal(
        "ajuste",
        proposePlanAdjustment({ gaps, capacityMinutes: capacity }),
      );
    }
  }

  // A5: observações reais em tensão; a maior divergência vira provocação.
  const observations: ReflectionObservation[] = [];
  if (input.srl) {
    observations.push({
      label: "resultado do simulado frente à sua estimativa",
      observed: input.srl.outcomePct,
      expected: input.srl.estimatePct,
      unit: "%",
      basisCount: input.srl.forecast.basisCount,
    });
  }
  const totalMinutes7d = input.minutes7d.reduce(
    (sum, row) => sum + row.minutes,
    0,
  );
  if (sessions7d > 0 && capacity > 0) {
    observations.push({
      label: "minutos estudados nos últimos 7 dias frente à capacidade semanal da agenda",
      observed: totalMinutes7d,
      expected: capacity,
      unit: " min",
      basisCount: sessions7d,
    });
  }
  const weakestPriority = input.weeklyPriorities
    .filter((row) => row.accuracy != null && row.questions >= 5)
    .sort((a, b) => a.accuracy! - b.accuracy!)[0];
  if (weakestPriority && targetAccuracy != null && targetAccuracy > 0) {
    observations.push({
      label: `acerto em ${weakestPriority.discipline} frente à meta`,
      observed: weakestPriority.accuracy!,
      expected: targetAccuracy,
      unit: "%",
      basisCount: weakestPriority.questions,
    });
  }
  if (
    input.mockLastScorePct != null &&
    input.mockAverageScorePct != null &&
    input.mockCountable >= 2
  ) {
    observations.push({
      label: "nota do último simulado frente à sua média de simulados",
      observed: input.mockLastScorePct,
      expected: input.mockAverageScorePct,
      unit: "%",
      basisCount: input.mockCountable,
    });
  }
  const provocation = buildReflectionProvocation(
    observations.filter((row) => row.expected > 0),
  );

  const backlogTotal = [...input.pendingByDiscipline.values()].reduce(
    (sum, count) => sum + count,
    0,
  );
  return {
    assumptions,
    derivedWeeklyCapacityMinutes: capacity,
    history: state?.history ?? [],
    plan,
    planSource,
    derivedPlan,
    contradiction,
    proposals,
    lastDecision,
    decidedProposalKeys: state?.decidedProposalKeys ?? [],
    provocation,
    basis:
      `itens das prioridades da semana (bloco de 45 min + até 45 pela fraqueza medida) ` +
      `mais ${backlogTotal} revisões vencidas/de hoje × ${minutesPerRevision} min (premissa corrigível); ` +
      `capacidade é minutos/dia × dias/semana das premissas acima` +
      (items.length === 0
        ? "; sem prioridades nem backlog registrados, nenhum item foi inventado"
        : ""),
    stateUpdatedAt: state?.updatedAt ? state.updatedAt : null,
  };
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
  // Base de questões: bloco pronto do builder; contexto antigo sem o campo
  // declara a ausência em vez de silenciar a fonte.
  lines.push(
    unavailable.has("base_questoes")
      ? readFailed("base_questoes", "Base de questões")
      : (context.questionBank?.block ??
        buildQuestionBankContextBlock(null)),
  );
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
  const agenda = context.agenda;
  if (agenda) {
    const planText = (weeklyPlan: WeeklyPlan): string =>
      weeklyPlan.entries.length > 0
        ? weeklyPlan.entries
            .map((row) => `${row.subject} ${Math.round(row.allocatedMinutes)} min`)
            .join("; ")
        : "nenhum item (sem prioridades nem backlog registrados)";
    lines.push(
      `- Agenda negociável da semana: premissas explícitas — ${agenda.assumptions
        .map((row) => `${row.label}: ${row.value} (${row.source})`)
        .join("; ")}; capacidade derivada de ${agenda.derivedWeeklyCapacityMinutes} min/semana. ` +
        `Plano vigente (${agenda.planSource === "decisao_do_aluno" ? "o que o aluno decidiu" : "derivado dos dados, ainda sem decisão do aluno"}): ${planText(agenda.plan)}` +
        (agenda.plan.outsideWeek.length > 0
          ? `. Fora da semana por capacidade: ${agenda.plan.outsideWeek.map((row) => `${row.subject} (${Math.round(row.requestedMinutes)} min: ${row.reason})`).join("; ")}`
          : "") +
        `. Base: ${agenda.basis}. Premissa marcada como padrão não é fato sobre o aluno: se ele disser outro número, o dele vale e a correção fica registrada no painel da agenda. [fonte: plano]`,
    );
    if (agenda.contradiction) {
      lines.push(
        `- Contradição dado × plano: ${agenda.contradiction.reason}. [fonte: plano]`,
      );
    }
    for (const proposal of agenda.proposals) {
      lines.push(
        `- Proposta de ${proposal.kind === "contradicao" ? "replanejamento por contradição" : "ajuste do plano"} aguardando decisão do aluno: ${proposal.rationale.join("; ")} → ${planText(proposal.proposedPlan)}. Apresente como proposta: aceitar, recusar ou ajustar é decisão dele, e recusar mantém o plano vigente intacto. Não trate a proposta como plano já adotado. [fonte: plano]`,
      );
    }
    if (agenda.lastDecision) {
      lines.push(
        `- Última decisão do aluno sobre proposta do plano: ${agenda.lastDecision.decision} em ${localDayFrom(agenda.lastDecision.decidedAtIso) ?? agenda.lastDecision.decidedAtIso}${agenda.lastDecision.studentNote ? `, nota dele: ${agenda.lastDecision.studentNote}` : ""}. O plano vigente e as próximas propostas partem dessa decisão; não reapresente a mesma proposta como se estivesse pendente. [fonte: plano]`,
      );
    }
    if (agenda.provocation) {
      lines.push(
        `- Provocação de reflexão para fazer na conversa (composta dos dados, não é veredito): tensão — ${agenda.provocation.tension}; incerteza — ${agenda.provocation.uncertainty}; pergunta a fazer, nas suas palavras: ${agenda.provocation.question} Faça como pergunta aberta, sem concluir a causa pelo aluno e sem prometer resultado. [fonte: plano]`,
      );
    }
  } else {
    lines.push(
      "- Agenda negociável da semana: sem dado neste contexto; abstenha-se de afirmar capacidade, plano ou decisão do aluno. [fonte: plano]",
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
> & {
  redacaoTraining: { count: number; daysSinceLast?: number; weakestCriterion?: string };
  /** Resumo da base de questões (fora de MentorPolicyData: quem lê é o catálogo). */
  questionBank: MentorBankMeta | null;
} {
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
    questionBank: context.questionBank?.meta ?? null,
  };
}
