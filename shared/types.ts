import type { AttemptCorrection } from "./attemptCorrections";
import type { StudyContinuity } from "./studyContinuity";
/**
 * Unified Canonical Type Definitions — SOE
 *
 * `shared/types.ts` é a fonte de verdade para os modelos e entidades
 * compartilhados entre cliente e servidor.
 */
// Só tipos (apagados em runtime): nenhum ciclo de import nasce daqui, mesmo
// com mentorCycle/mentorDecision importando deste arquivo.
// Alias: neste arquivo `MentorAgendaState` já é o estado de um item da
// agenda de disparos; o da agenda negociável entra com outro nome.
import type { MentorAgendaState as MentorNegotiableAgendaState } from "./mentorContext";
import type { MentorBankMeta } from "./mentorQuestionBank";
import type { MentorDecisionAudit } from "./mentorCycle";
import type { MentorInterventionRecord } from "./mentorIntervention";

/**
 * Referência à versão do banco de questões de onde a questão veio.
 * `contentHash`/`gabaritoHash` detectam correção posterior sob o mesmo id:
 * o histórico não é reescrito, a UI sinaliza "corrigida desde a resposta".
 */
export interface BankRef {
  bankVersion: string;
  contentHash: string;
  gabaritoHash?: string;
}

/** Fonte de uma tentativa/contador. `base` = banco de questões próprio. */
export type PerformanceSource = "browser" | "base" | "manual" | "simulado";

export interface SourcePerformance {
  resolved: number;
  correct: number;
  error: number;
}

export type PerformanceBySource = Partial<
  Record<PerformanceSource, SourcePerformance>
>;

export interface Discipline {
  id: number;
  userId: number;
  name: string;
  color: string;
  weight: number;
  order: number;
  performance?: {
    questionsResolved: number;
    accuracy: number;
    correctCount: number;
    errorCount: number;
    /** Breakdown por fonte; total acima é a soma derivada (questionPerformance). */
    bySource?: PerformanceBySource;
    lastImportedAt?: string;
    [key: string]: any;
  };
  studyTimeSeconds: number; // Total study time in seconds
  createdAt: string;
  updatedAt: string;
}

export interface Topic {
  id: number;
  userId: number;
  disciplineId: number;
  name: string;
  order: number;
  studyDate: string;
  notes: string | null;
  performance?: {
    questionsResolved: number;
    accuracy: number;
    correctCount: number;
    errorCount: number;
    // R01 - Matriz de Origem do Erro
    errorByAttention?: number;
    errorByForgetting?: number;
    errorByTheory?: number;
    errorByTrap?: number;
    // R04 - Inferência por Tempo de Resposta (agregado)
    fastErrors?: number;
    slowErrors?: number;
    history?: Array<{
      date: string;
      accuracy: number;
      questionsResolved: number;
    }>;
    // Browser — dados enriquecidos de incidência e banca
    incidencia?: number; // 0.0–1.0 — percentual de incidência do assunto na banca/concurso
    totalQuestoesBanca?: number; // total de questões disponíveis no Browser para este assunto
    bancaDominante?: string; // banca com mais questões neste assunto (ex: "CESPE")
    bancaStats?: Record<string, { correct: number; wrong: number }>; // desempenho por banca
    dificuldade?: number; // 0.0–1.0 — dificuldade média do assunto no Browser
    /**
     * Contador por fonte (browser/base/manual/simulado). Os campos de
     * total acima são derivados da soma dos baldes; a importação absoluta
     * do Browser só faz max no balde browser e nunca engole a base
     * (shared/questionPerformance).
     */
    bySource?: PerformanceBySource;
    /** Último total absoluto importado do Browser (auditoria do balde). */
    browserAbsolute?: {
      correctCount: number;
      errorCount: number;
      importedAt?: string;
    };
    lastImportedAt?: string; // ISO datetime da última importação Browser
    lastStudied?: string;
    [key: string]: any;
  };
  studyTimeSeconds: number;
  // R26 - Anotações de Sobrevivência (per-topic)
  topicNotes?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Revision {
  id: number;
  userId: number;
  topicId: number;
  scheduledDate: string;
  type: "revision" | "test";
  revisionNumber: number;
  completed: boolean;
  ignored: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  link?: string; // Link opcional para caderno de questões (Browser, etc.)
  recallRating?: 1 | 2 | 3 | 4 | 5; // 1=não lembrei nada, 5=lembrei fácil
  freeRecallText?: string; // O que o usuário escreveu no free recall
  // Coalescência da dívida antiga (6.10.25): arquivada com carimbo de
  // lote, reversível pelo Desfazer. null/ausente = nunca coalescida.
  coalescedBatchId?: string | null;
  coalescedAt?: string | null;
}

export interface SimuladoQuestion {
  id: string;
  number: number;
  disciplineId: number;
  disciplineName: string;
  topicName?: string;
  banca?: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  correctAnswer: string;
  explanation?: string;
  source: "ai" | "bank" | "base";
  /** qid namespaced (`base:<id>`) quando a questão veio da base própria. */
  bankQuestionId?: string;
  bankRef?: BankRef;
  /** Nome do arquivo de imagem no pacote de questões, se houver. */
  imageName?: string;
  supportText?: string;
  /** Assinatura do enunciado da base (dedupe entre fontes na tentativa). */
  statementSignature?: string;
}

export interface SimuladoBlueprintItem {
  disciplineId: number;
  disciplineName: string;
  count: number;
}

/**
 * Correções seguras do cartão "Saúde dos dados" (v6.9.8, item 2.4).
 * Cada uma sempre grava um backup antes de mexer no banco do aluno.
 */
export type DataHealthFixId =
  | "reorder-disciplines"
  | "delete-empty-mock-exams"
  | "mark-errors-statement-pending"
  | "reschedule-stale-flashcards";

export interface MockExam {
  id: number;
  userId: number;
  name: string;
  date: string;
  correct: number;
  wrong: number;
  blank: number;
  totalQuestions: number;
  score: number; // For CESPE: correct - wrong
  bankScoring?: { negativeMarking: boolean; wrongCertoErrado: number };
  submissionId?: string;
  createdAt: string;
  /** Prova completa gerada pelo sistema */
  questions?: SimuladoQuestion[];
  /** questionId -> alternativa marcada */
  answers?: Record<string, string>;
  /**
   * v6.9.7 (item 4): tempo por questão. É o `answers[i].seconds`/`answeredAt`
   * do item, guardado em mapa paralelo para não quebrar o mapa de letras.
   */
  answerTimings?: Record<
    string,
    { seconds: number; answeredAt?: string; viewedAt?: string }
  >;
  /** Segundos-alvo por questão (padrão da banca: Cebraspe 90s, FGV 120s). */
  pace?: number;
  /** Relatório de ritmo persistido na entrega (`shared/examPace`). */
  paceReport?: {
    paceSeconds: number;
    totalQuestions: number;
    answered: number;
    blank: number;
    totalSeconds: number;
    averageSeconds: number;
    medianSeconds: number;
    p90Seconds: number;
    secondsOverTarget: number;
    aboveTargetCount: number;
    pctAboveTarget: number;
    projectedQuestionsAtPace: number;
    blankAtTargetPace: number;
    questionsLostToLateness?: number;
    projectedCorrect: number;
    histogram: Array<{
      label: string;
      from: number;
      to: number | null;
      count: number;
    }>;
    slowestTopic: {
      name: string;
      questions: number;
      secondsOver: number;
      aboveTarget: number;
    } | null;
    slowestDiscipline: {
      name: string;
      questions: number;
      secondsOver: number;
      aboveTarget: number;
    } | null;
    conclusion: string;
  } | null;
  blueprint?: SimuladoBlueprintItem[];
  /**
   * v6.9.11 (B5/4.8): exam wrapper obrigatório ao fechar o relatório.
   * Seis perguntas de reflexão; sem ele o simulado não é dado como encerrado.
   */
  wrapper?: {
    predictedPct?: number;
    errorType?:
      | "conceito"
      | "literalidade"
      | "leitura"
      | "desatencao"
      | "banca"
      | "tempo";
    paceIssue?: boolean;
    whatChanges?: string;
    nextFocus?: string;
    confidenceChange?: "mais" | "menos" | "igual";
    completedAt?: string;
  } | null;
  status?: "in_progress" | "completed";
  mode?: "cebraspe" | "multiple";
  durationMinutes?: number;
  completedAt?: string;
}

export interface StudyNote {
  id: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface EditalRow {
  id: string;
  discipline: string;
  topic: string;
  completed: boolean;
  notes?: string;
  // enriched fields from xlsx import
  incidencia?: number; // 0-1 percentage weight
  quantidade?: number; // absolute question count
  acerto?: number; // 0-1 hit rate
  revisar?: boolean;
  avancar?: boolean;
  discursiva?: boolean;
  isHeader?: boolean; // first row of a discipline group
  /** Tópicos do SOE ligados a esta linha do edital (v6.9.4, item 5). */
  topicIds?: number[];
}

export interface EditalVersion {
  id: string;
  name: string;
  savedAt: string;
  rows: EditalRow[];
}

export type ConfidenceLevel = "chute" | "acho" | "certeza";

/** Classificação que o usuário ainda precisa confirmar (v6.9.5). */
export interface PendingClassification {
  browserLabel: string;
  browserDiscipline: string;
  /** Sugestão da heurística/IA — nunca aplicada sozinha. */
  suggestion?: {
    disciplineId?: number | null;
    topicId?: number | null;
    createDiscipline?: string;
    createTopic?: string;
    confidence: number;
    reason: string;
  } | null;
  reason?: string;
  since: string;
}

export interface QuestionAttempt {
  correction?: AttemptCorrection;
  id: string;
  /** Dono da tentativa (a coleção é global desde a v6.9.4). */
  userId?: number;
  /** `null` = rótulo do Browser ainda não classificado (ver pendingClassification). */
  topicId: number | null;
  disciplineId?: number;
  questionId?: string;
  banca?: string;
  answered: boolean;
  correct: boolean;
  confidence: ConfidenceLevel | null;
  /** before_result = marcada antes de o SOE registrar o gabarito */
  confidencePhase: "before_result" | "after_result" | null;
  /**
   * v6.9.11: contexto da tentativa. `pretest` é diagnóstico — entra como
   * linha de base, NUNCA em acurácia, proficiência ou domínio.
   */
  context?: "practice" | "pretest" | "simulado" | "browser" | "base" | null;
  /** v6.9.11 (B3): frase do aluno explicando por que a marcada está errada. */
  errorExplanation?: string;
  /** v6.9.11 (A2/4.9): questão nunca vista pelo aluno antes desta tentativa. */
  fresh?: boolean;
  /** v6.9.11 (B4): tentativa corrigida por hipercorreção (certeza + erro). */
  hypercorrected?: boolean;
  seconds?: number;
  source?: "manual" | "browser" | "simulado" | "base";
  /** Versão/hashes do pacote da base quando `source === "base"`. */
  bankRef?: BankRef;
  bankDisciplina?: string;
  bankAssunto?: string;
  bankFormato?: string;
  bankSessionId?: string;
  /** Assinatura do enunciado normalizado (dedupe entre fontes). */
  statementSignature?: string;
  /** Assinatura estável da questão no Browser (qid:/stmt:/dom:). */
  questionSignature?: string;
  /** Rótulo ("Assunto:") e disciplina ("Matéria:") brutos vindos do Browser. */
  browserLabel?: string;
  browserDiscipline?: string;
  /** Trecho do enunciado usado na classificação (até 600 chars). */
  statementSnippet?: string;
  /** Presente quando a tentativa ainda espera classificação do usuário. */
  pendingClassification?: PendingClassification | null;
  /** Marcado quando a tentativa foi reatribuída por um alias do usuário. */
  reclassifiedAt?: string;
  /**
   * v6.9.15 (B): experimento interno que decidiu o padrão desta tentativa.
   * `override` = o aluno trocou a política que a variante propôs.
   */
  experiment?: {
    key: string;
    variant: "A" | "B";
    override: boolean;
  } | null;
  /**
   * Houve ajuda do tutor/IA nesta tentativa. Ausente/null = legado sem
   * marca; acerto sem IA e assistido são contados separados.
   */
  assisted?: boolean | null;
  /** Intervenções de 1 toque usadas (dica/exemplo/por_que_errei). */
  tutorInterventions?: string[];
  /** Modo de estudo rotulado em que a tentativa foi feita. */
  studyMode?: "diagnostico" | "aprendizagem" | "revisao" | "simulado" | null;
  /** Nível de assistência (fading) vigente no tópico nesta tentativa. */
  assistanceLevel?: "exemplo" | "lacunas" | "sozinho" | null;
  /** Alternativa marcada pelo aluno (o distrator, quando erra). */
  chosenAnswer?: string | null;
  /** Variante sem ajuda resolvida depois de ajuda na questão anterior. */
  variantAfterHelp?: boolean;
  createdAt: string;
}

export interface StudyEventRecord {
  id: string;
  type:
    | "revision"
    | "answer"
    | "error"
    | "session"
    | "browser"
    | "lesson"
    | "spacing";
  occurredAt: string;
  title: string;
  detail: string;
  topicId?: number;
  disciplineId?: number;
  disciplineName?: string;
  topicName?: string;
  correct?: boolean;
  answered?: boolean;
  minutes?: number;
  source?: string;
}

export interface PersonalCalendarEvent {
  id: string;
  title: string;
  date: string;
  time: string;
}

export interface UserSettings {
  studyContinuity?: StudyContinuity;
  personalCalendarEvents?: PersonalCalendarEvent[];
  examDate?: string;
  examName?: string;
  exams?: {
    id: string;
    name: string;
    date: string;
    /** Meta de acerto para esta prova (0-100) */
    targetScore?: number;
    /** Edital deste concurso (v6.9.4: o edital pertence ao concurso). */
    editalRows?: EditalRow[];
  }[];
  /** Concurso cujo edital está em uso (v6.9.4). */
  activeExamId?: string;
  editalCycle?: {
    id: string;
    title: string;
    durationMinutes: number;
    done: boolean;
  }[];
  editalRows?: EditalRow[];
  /** Versionamento do edital para comparar retificações */
  editalVersions?: EditalVersion[];
  cycleConfig?: {
    type: "numbered" | "weekdays";
    count: number; // number of cycles (for numbered) or days of week selected
    selectedDays?: number[]; // 0=Sun,1=Mon... for weekdays type
    assignments?: { cycleKey: string; disciplineId: number }[]; // which discipline goes in which cycle
  };
  theme: "light" | "dark";
  studyStreak: {
    current: number;
    best: number;
    lastStudyDate: string | null;
    /** Derivados na leitura (streak reparável, meta 5/7); ausentes em dado antigo. */
    totalActiveDays?: number;
    activeDaysLast7?: number;
    weeklyGoalDays?: number;
    weeklyGoalMet?: boolean;
    weeklyGoalRemaining?: number;
    state?: string;
    displayStreak?: number;
    repairedCurrent?: number;
    repairsUsed?: number;
    canRepairToday?: boolean;
    message?: string;
  };
  /** Dias entre testes (padrão 3) */
  testIntervalDays?: number;
  /** Dias entre revisões - fase 1 (padrão 25). 0 = sem revisões */
  revisionIntervalDays?: number;
  /** Dias entre revisões - fase 2 (padrão 50) */
  revisionSecondPhaseDays?: number;
  /** Teto de recados proativos por dia (0 = automático). */
  mentorDailyCap?: number;
  /**
   * Fase 0: pausa do dono. ISO do fim da pausa (23h59 do dia local certo);
   * ausente ou no passado = falando. Quem cala o app é o aluno, não o relógio.
   */
  mentorPausedUntil?: string | null;
  /**
   * Janela de silêncio noturno do Mentor (horas locais [start, end)).
   * Ausente = padrão 22h–7h; null = desligada por escolha do dono.
   */
  mentorQuietWindow?: { startHour: number; endHour: number } | null;
  mentorDeliveryWindows?: Array<{ hour: number; minute: number }>;
  /** Retenção-alvo do scheduler de revisões (0..1); ausente = 90%. */
  retentionTarget?: number;
  mentorIntentControls?: Record<
    string,
    {
      mode: "normal" | "menos" | "pausado";
      updatedAt: number;
      lessUntil?: number | null;
    }
  >;
  mentorWeeklyPlan?: {
    trigger: string;
    action: string;
    weekday: number;
    updatedAt: number;
  } | null;
  /** Plano persistente do beat v2.1 (âncora + slots + aging), opaco aqui. */
  mentorBeatPlanV21?: unknown;
  /**
   * Agenda negociável (A4/E2): premissas corrigidas, histórico e última
   * decisão sobre proposta. O painel grava via `updateV10Settings` e
   * `buildMentorFullContext` lê daqui; null/ausente = nenhuma correção.
   */
  mentorAgendaState?: MentorNegotiableAgendaState | null;
  /**
   * Rótulos de timing B1 (cedo/na_janela/tarde/nao_precisava) sincronizados
   * do aparelho: o ciclo do servidor lê para a prematuridade histórica só
   * reordenar — rótulo nunca cala o Mentor.
   */
  mentorTimingLabels?: MentorInterventionRecord[];
  /**
   * Trilha da decisão em duas etapas (A6/A8): últimas auditorias do ciclo
   * do servidor, espelho da chave do aparelho. Registro, nunca portão.
   */
  mentorDecisionAudits?: MentorDecisionAudit[];
  /**
   * F2: entrega do item do motor dentro da conversa. Ligada por padrão;
   * desligar volta ao mudo do 6.10.5, sem migração e sem perder dado.
   */
  mentorOpportunityDelivery?: boolean;
  /**
   * Experimentos n=1 opt-in (E1–E6): ausente = todos desligados. Só o aluno
   * liga, no painel de eficácia; desligado não muda comportamento nenhum.
   * Campo aditivo opcional (frente de medição, 6.10.23).
   */
  mentorExperiments?: Array<{
    experimentId: string;
    enabled: boolean;
    enrolledAt?: string | null;
    disabledAt?: string | null;
  }>;
  /**
   * Shadow mode: oportunidades elegíveis não enviadas, registradas para o
   * painel comparar com o que foi enviado. Campo aditivo opcional.
   */
  mentorShadowOpportunities?: Array<{
    key: string;
    intent: string;
    at: string;
    reason: string;
    reasonDetail?: string | null;
    subjectKey?: string | null;
  }>;
  /** Feedback de recados proativos (abriu/ignorou/adiou/👍/👎) — aprendizado v2. */
  mentorProactiveFeedback?: Array<{
    type: string;
    at: string;
    messageId?: number | null;
    intent?: string | null;
    hour?: number | null;
  }>;
  /** Meta diária de estudo em minutos */
  dailyGoalMinutes?: number;
  /** Teto diário de revisões exibidas na fila (padrão 25; 0 = sem limite) */
  dailyReviewCap?: number;
  /** v6.9.7: meta diária de cartões do deck Lei seca (padrão 15; 0 = desligado) */
  leiSecaDailyCap?: number;
  /** Anotações globais do usuário - R26 */
  topicNotes?: Array<{
    id: string;
    topicPattern: string;
    text: string;
    triggeredCount: number;
  }>;
  /** Afinidade de banca - R18 */
  bancaStats?: Record<string, { correct: number; wrong: number }>;
  /** Medidor de fadiga - R28: questões por sessão registradas */
  fatigueLog?: Array<{
    date: string;
    questionsCount: number;
    hourOfDay: number;
    accuracy: number;
  }>;
  /** Metas de dopamina - R29 */
  gamificationPoints?: number;
  /** Dashboard widget visibility/order config */
  dashboardConfig?: {
    hiddenWidgets?: string[];
    extraWidgets?: string[];
  };
  // ===== NEW FEATURES v10 =====
  /** v6.9.11 (B2/4.5): gabarito em bloco (padrão) ou imediato. */
  feedbackMode?: "block" | "immediate";
  /** v6.9.11 (B5/4.8): régua da banca para o simulado. */
  examRules?: {
    banca: "cebraspe" | "fgv" | "cesgranrio" | "outra";
    negativeMarking: boolean;
    timePerQuestionSec: number;
    totalItems: number;
  };
  /**
   * v6.9.11 (A2/4.1/4.9): selo de domínio por tópico. Recalculado em
   * recordAttempt e markCompleted; nível 4 exige acerto em questão nova
   * depois da terceira recuperação espaçada.
   */
  topicMastery?: Record<
    string,
    {
      recalls: Array<{ day: string; correct: boolean; fresh: boolean }>;
      level: 0 | 1 | 2 | 3 | 4;
      masteredAt?: string;
      reason?: string;
      updatedAt?: string;
    }
  >;
  /** v6.9.11 (B1/4.4): linha de base do pré-teste por tópico. */
  pretestBaseline?: Record<
    string,
    { sample: number; correct: number; accuracy: number; updatedAt: string }
  >;
  /** v6.9.11 (B4/4.7): previsão de acerto antes do bloco × resultado obtido. */
  accuracyPredictions?: Array<{
    id: string;
    day: string;
    /**
     * v6.9.15 (A): `forecast` = antes do bloco (padrão, e o que os registros
     * antigos são); `jol` = julgamento atrasado, depois de corrigir.
     */
    kind?: "forecast" | "jol";
    predictedPct: number;
    actualPct?: number;
    questions: number;
    topicId?: number | null;
    disciplineId?: number | null;
    source?: string;
    createdAt: string;
    finishedAt?: string;
  }>;
  /**
   * v6.9.12 (A2): turnos do tutor com a coleira. Alimenta a métrica
   * `study.retentionMetrics.tutor` — `directAnswers` são os turnos em que a
   * explicação completa foi liberada (3ª tentativa em diante).
   */
  tutorTurns?: Array<{
    intent: string;
    kind: string;
    hintLevel: number;
    mayRevealAnswer: boolean;
    questionId?: string | null;
    /** Intervenção de 1 toque que originou o turno, quando houver. */
    intervention?: string | null;
    createdAt: string;
  }>;
  /** v6.9.11 (B7/4.11): micro-recuperações por seção do leitor. */
  sectionRecalls?: Array<{
    docId: string;
    sectionIndex: number;
    sectionTitle?: string;
    question: string;
    answer?: string;
    selfRated?: "acertei" | "nao_soube";
    createdAt: string;
  }>;
  /** v6.9.11 (B6/4.10): causa dominante do erro por disciplina. */
  errorCauseByDiscipline?: Record<
    string,
    Record<
      "conceito" | "literalidade" | "leitura" | "desatencao" | "banca" | "tempo" | "chute",
      number
    >
  >;
  /** v6.9.11 (A1/4.2): último dia em que o guard de espaçamento rodou. */
  spacingGuardDay?: string;
  emotionLog?: Array<{
    date: string; // ISO datetime
    mood: 1 | 2 | 3 | 4 | 5; // 1=muito mal, 5=ótimo
    hourOfDay: number;
  }>;
  peakHours?: Array<{ hour: number; avgAccuracy: number; sessions: number }>;
  /** Configurações de sincronização inteligente do Browser */
  browserSmartDisciplineMatching?: boolean;
  browserAskBeforeCreatingDiscipline?: boolean;
  browserDisciplineAliases?: Record<string, number>;
  /** Rótulo normalizado do Browser -> topicId (uma decisão do usuário por rótulo). */
  browserTopicAliases?: Record<string, number>;
  /** Sugestão de IA por rótulo: cada rótulo custa no máximo UMA chamada. */
  browserLabelAiCache?: Record<
    string,
    {
      disciplineId?: number | null;
      topicId?: number | null;
      createDiscipline?: string;
      createTopic?: string;
      confidence: number;
      reason: string;
    }
  >;
  /** Limite de chamadas de IA por hora para classificar rótulos do Browser. */
  browserAiClassifyPerHour?: number;
  /** Conclui a revisão de teste vencida a cada N questões do tópico (0 = off). */
  autoCompleteTestAfter?: number;
  pendingBrowserDisciplines?: Array<{
    id: string;
    disciplineName: string;
    topicName: string;
    timestamp: string;
    suggestedDisciplineId?: number;
    suggestedDisciplineName?: string;
  }>;
  sleepLog?: Array<{
    date: string;
    endStudyHour: number;
    alertIssued: boolean;
  }>;
  syncHistory?: Array<{
    type: "upload" | "download";
    date: string;
    fileName?: string;
    status: "success" | "failure";
    message?: string;
  }>;
  attentionAlertMinutes?: number; // padrão 45
  delayedFeedback?: boolean;
  preExamDays?: number; // padrão 7
  studySessionLog?: Array<{
    date: string;
    hourStart: number;
    durationMin: number;
    accuracy: number;
    disciplineId?: number;
    /** Sessão guiada: início e fim reais (ISO). */
    attemptsEditedAt?: string;
    startedAt?: string;
    endedAt?: string;
    topicId?: number;
    topicName?: string;
    blockId?: string;
    questions?: number;
    correct?: number;
    /** Revisão do bloco foi concluída dentro da sessão. */
    revisionCompleted?: boolean;
  }>;
  /** Caderno Vivo: índice dos PDFs importados (o texto fica em uploads/learning). */
  learningDocs?: Array<{
    id: string;
    title: string;
    pages: number;
    sections: number;
    createdAt: string;
    lastOpenedAt?: string;
  }>;
  /**
   * Caderno Vivo (v6.9.13): página atual do leitor por `docId::índiceDaSeção`.
   * Restaurar a posição é o que evita reler (ou pular) sem saber onde parou.
   */
  readingPosition?: Record<string, number>;
  /** Token secreto usado pelo userscript Tampermonkey para autenticar pushes em tempo real */
  pushToken?: string;
  /** Chaves de API de Inteligência Artificial cadastradas pelo usuário (para o Mentor SOE) */
  aiApiKey?: string;
  aiProvider?: "gemini" | "openai" | "claude";
  /** Sincronização em Nuvem Invisível: Diretório de auto-backup (para espelhar no Google Drive/Dropbox localmente) */
  autoBackupDir?: string;
  autoBackupEnabled?: boolean;
  /** Foto de perfil em Base64 ou URL */
  profileImage?: string;
  /** Preferência do Electron: Minimizar para a bandeja ao fechar a janela */
  minimizeToTray?: boolean;
  /** Layout do Início: v2 (guiado) ou classic (dashboard antigo) */
  layoutMode?: "v2" | "classic";
  mentorObservations?: string[];
  /** Nomes normalizados de disciplinas excluídas: impede que importação/sync
   *  as recriem. Recriar manualmente remove o bloqueio. */
  deletedDisciplineNames?: string[];
  /** Disciplinas da rotina base diária (lente independente do edital) */
  baseDisciplineIds?: number[];
  /** Tentativas (Android: ainda em settings; teto alto, sem evicção silenciosa) */
  questionAttempts?: QuestionAttempt[];
  /** Ledger canônico de eventos de estudo (fonte primária a partir de 6.2.22) */
  studyEvents?: StudyEventRecord[];
  /** Agendador de revisão: clássico 25/50 por padrão */
  scheduler?: "classic" | "fsrs";
  /** Modo de captura do Browser: manual é o padrão seguro */
  browserCaptureMode?: "manual" | "assisted" | "import";
  conceptConfusions?: Array<{
    id: string;
    conceptA: string;
    conceptB: string;
    explanation: string;
    detectedAt: string;
    occurrences: number;
  }>;
  /**
   * Último resumo da base de questões lido no aparelho (`readAt` = quando
   * foi lido; com mais de 24h não confirma a base). Regravado pelo
   * cliente na importação/rollback, na abertura do app e pelo chat do
   * Mentor; é dele que o ciclo proativo enxerga a base.
   */
  questionBankMeta?: (MentorBankMeta & { readAt?: string | null }) | null;
}

export interface User {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  role: "user" | "admin";
  settings: UserSettings;
  createdAt: string;
  updatedAt: string;
  lastSignedIn: string;
}

export interface Flashcard {
  id: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  noteId?: number;
  front: string;
  back: string;
  // spaced repetition state
  interval: number; // days until next review
  easeFactor: number; // SM-2 ease factor (default 2.5)
  repetitions: number; // times reviewed successfully
  nextReviewDate: string; // YYYY-MM-DD
  archived?: boolean;
  lastReviewedAt?: string;
  lastReviewQuality?: number;
  /** Erro do Caderno de Erros que originou este card (evita duplicar). */
  sourceErrorId?: number;
  /** Deck do cartão: ausente = deck normal; "lei-seca" = literalidade (v6.9.7). */
  deck?: "lei-seca" | string;
  /** Origem textual do tópico (`topicNotes[i]`), quando não há nota do banco. */
  sourceNoteKey?: string;
  /** v6.9.11 (B4/4.7): cartão corretivo criado por certeza + erro. */
  hypercorrection?: boolean;
  hypercorrectionFromAttemptId?: string;
  /** D+7: a correção do erro confiante decai ~86% -> 56% em uma semana; rechecar. */
  hypercorrectionRecheckAt?: string;
  sourceTopicId?: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionError {
  /** Tentativas vinculadas ao mesmo item, mesmo entre fontes. */
  attemptIds?: string[];
  independentError?: boolean;
  lastWrongAt?: string;
  id: number;
  userId: number;
  /** 0 = sem tópico mapeado no edital (erro da base entra mesmo assim). */
  topicId: number;
  /** 0 = sem disciplina mapeada; `bankDisciplina` guarda o rótulo da base. */
  disciplineId: number;
  questionId?: string; // e.g. "#3872741"
  banca?: string; // e.g. "CEBRASPE (CESPE)"
  year?: number;
  contest?: string; // e.g. "Agente Fazendário Estadual (SEFAZ PR)/Administrador"
  statement: string; // full question statement
  /** Capturado só o #id: o enunciado ainda não veio (v6.9.5). */
  statementPending?: boolean;
  alternatives: { letter: string; text: string }[];
  userAnswer?: string; // e.g. "B"
  correctAnswer?: string; // e.g. "C"
  // Classification
  errorOrigin?: "attention" | "forgetting" | "theory" | "trap";
  /** v6.9.11 (B3/B6): explicação do aluno e causa em 1 toque. */
  explanation?: string;
  cause?: "conceito" | "literalidade" | "leitura" | "desatencao" | "banca" | "tempo" | "chute";
  causeUpdatedAt?: string;
  // AI analysis saved per question
  aiAnalysis?: string;
  aiAnalyzedAt?: string;
  aiRevisionTip?: string;
  aiRevisionTipAt?: string;
  aiSimilarQuestions?: string;
  aiSimilarQuestionsAt?: string;
  aiFlashcardGenerated?: boolean;
  resolution?: string; // NOVO: comentário da resolução importado do Browser
  supportText?: string; // NOVO: texto de apoio da questão
  source?: "manual" | "browser" | "mined" | "base"; // origem da questão
  /** Versão/hashes do pacote da base quando `source === "base"`. */
  bankRef?: BankRef;
  /** Arquivo de imagem da questão no pacote (`imagens/<nome>`), se houver. */
  imageName?: string;
  /** Assinatura do enunciado normalizado (dedupe entre fontes). */
  statementSignature?: string;
  /**
   * Disciplina/assunto da base própria (snapshot). É o fallback de
   * exibição quando não há disciplina/tópico correspondente no edital
   * (`disciplineId`/`topicId` 0): o erro entra no caderno mesmo assim.
   */
  bankDisciplina?: string;
  bankAssunto?: string;
  /** Racional do distrator vindo da fonte, quando ela o traz. */
  distractorRationale?: string;
  // IDEA 1: Mapeamento Psicológico de Distratores
  /** Caderno vivo: estado de revisão e re-teste (shared/errorNotebook). */
  reviewState?: "pendente" | "revisado" | "superado";
  reviewStateUpdatedAt?: string | null;
  /** Dia local do próximo re-teste; null quando superado. */
  retestDueAt?: string | null;
  retestCount?: number;
  lastRetestAt?: string | null;
  lastRetestResult?: "acertei" | "errei" | null;
  /** Confiança pré-gabarito (chute/parcial/seguro na tela). */
  confidence?: "chute" | "acho" | "certeza" | null;
  confidencePhase?: "before_result" | "after_result" | null;
  /** Letra do distrator escolhido. */
  chosenDistractor?: string | null;
  /** Intervenções de 1 toque usadas neste erro. */
  errorInterventions?: Array<{
    kind: "dica" | "exemplo" | "por_que_errei";
    at: string;
  }>;
  distractorPattern?:
    | "absolutist"
    | "partial"
    | "similar"
    | "negative"
    | "timing"
    | "calculation";
  createdAt: string;
}

/**
 * Favorito da base própria: referência estável + snapshot mínimo para a
 * lista abrir mesmo se a questão sair do pacote. `id` é o próprio qid
 * namespaced (`base:<id>`) — chave natural, merge nunca remapeia.
 */
export interface QuestionBookmark {
  id: string;
  userId: number;
  /** qid namespaced, ex. `base:fgv-2024-...-q12`. */
  questionId: string;
  snippet?: string;
  banca?: string;
  ano?: number;
  disciplina?: string;
  assunto?: string;
  bankRef?: BankRef;
  createdAt: string;
}

/**
 * Revisão espaçada por questão (SM-2, shared/questionReview). `id` é o
 * qid namespaced; sem snapshot — resolve na base, cai para o snapshot do
 * caderno de erros se a questão for expurgada.
 */
export interface QuestionReviewState {
  id: string;
  userId: number;
  appliedAttemptIds?: string[];
  baseline?: Pick<
    QuestionReviewState,
    "easeFactor" | "intervalDays" | "repetitions"
  >;
  questionId: string;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  /** ISO datetime (ou dia YYYY-MM-DD legado) do próximo vencimento. */
  dueAt: string;
  lastResult?: "correct" | "wrong" | null;
  bankRef?: BankRef;
  updatedAt: string;
}

/** Caderno próprio do aluno: lista de qids e/ou especificação de filtro. */
export interface QuestionSet {
  id: number;
  userId: number;
  name: string;
  questionIds: string[];
  /** Filtro serializado (JSON) que gerou/define o conjunto, se houver. */
  filterJson?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface EssayCorrection {
  score: number;
  feedback: string; // Markdown formatted feedback
  errors: Array<{
    type: string;
    description: string;
    suggestion?: string;
    line?: number;
  }>;
  gradeBreakdown: Record<string, number>; // e.g., { "Gramática": 2.0, "Coesão": 3.0 }
}

export interface Essay {
  id: number;
  userId: number;
  disciplineId: number;
  topicId?: number;
  title: string; // Tema da redação
  banca: string;
  originalImage?: string; // Base64 or URL
  transcription: string;
  correction?: EssayCorrection;
  status: "draft" | "pending" | "corrected";
  submittedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BrowserTopicSnapshot {
  topicName: string;
  disciplineName: string;
  questionsResolved: number;
  correctCount: number;
  errorCount: number;
  accuracy: number;
}

export interface BrowserSnapshot {
  id: number;
  userId: number;
  importedAt: string; // ISO datetime
  totalQuestions: number;
  totalCorrect: number;
  totalErrors: number;
  overallAccuracy: number;
  topics: BrowserTopicSnapshot[];
}

export interface CadernoBrowser {
  cadernoId: string;
  cadernoUrl: string;
  disciplina: string;
  lastSync: string; // ISO datetime
  topicsCount: number;
}

export type MentorFactKindRecord =
  | "goal"
  | "preference"
  | "pattern"
  | "constraint"
  | "event";

export type MentorAgendaState =
  | "pending"
  | "delivered"
  | "cancelled"
  | "failed"
  | "skipped";

/** Uma conversa com o Mentor (a thread que o aluno vê no chat). */
export interface MentorThread {
  id: number;
  userId: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** `main` = conversa principal; `day` = conversa criada por um dia de recados. */
  source?: string;
}

/**
 * Reação (emoji) a uma mensagem do Mentor: uma por ator.
 *
 * `emoji: null` é o tombstone da remoção — ele carrega o `at` (epoch ms)
 * para o merge decidir last-write-wins contra um emoji mais antigo vindo
 * de outro aparelho; um `null` puro não teria como vencer/perder por data.
 * A UI lê `reactions?.user?.emoji` / `reactions?.mentor?.emoji` (null ou
 * ausente = sem reação visível). Emojis válidos: MENTOR_REACTION_EMOJIS
 * em shared/mentorReactions.ts (allowlist, nunca string livre).
 */
export interface MentorReaction {
  emoji: string | null;
  at: number;
}

export interface MentorMessageReactions {
  user?: MentorReaction | null;
  mentor?: MentorReaction | null;
}

/** Uma fala do Mentor ou do aluno, já persistida (nada de histórico no cliente). */
export interface MentorMessage {
  id: number;
  userId: number;
  threadId: number;
  role: "assistant" | "user";
  content: string;
  createdAt: string;
  /** preenchido quando a mensagem nasceu de um recado proativo */
  recadoId?: number;
  notificationId?: number;
  workerKey?: string;
  /** kind do recado: briefing, revisao, padrao_de_erro, meta... */
  kind?: string;
  /** de onde o mentor tirou aquilo (bloco "de onde eu tirei isso") */
  citations?: Array<{ field: string; label: string; value: string }>;
  /** Liga a mensagem ao item do motor (dedupe e reação). */
  opportunityId?: number;
  /**
   * Item do motor que virou esta mensagem (F2). O estado é o da última
   * reação conhecida; a linha em mentorOpportunity é a fonte da verdade.
   */
  opportunity?: {
    id: number;
    label: string;
    route: string;
    state: MentorOpportunityState;
    progress?: MentorOpportunityRecord["progress"];
    snoozedUntil?: string;
  } | null;
  read?: boolean;
  /** Recado proativo v2: motivo, fato e ação de um toque (botão no chat). */
  proactive?: {
    intent: string;
    fingerprint: string;
    actionRoute: string;
    actionLabel: string;
    whyNow?: string;
    source?: string;
  } | null;
  /** Reações de emoji do aluno e do Mentor a esta fala (ver MentorReaction). */
  reactions?: MentorMessageReactions;
}

/**
 * "Já fiz por fora": um fato declarado pelo aluno que só suprime o sinal de
 * ausência, nunca mede. O assunto é o sujeito exato do card.
 */
export interface MentorDeclaredAbsenceSubject {
  kind: "topic" | "discipline" | "student";
  id: number | string;
  name?: string;
}

export interface MentorDeclaredAbsence {
  signalId: string;
  subject: MentorDeclaredAbsenceSubject;
}

/** Fato durável sobre o aluno. Só o fato, nunca a transcrição da conversa. */
export interface MentorFactRecord {
  id: number;
  userId: number;
  kind: MentorFactKindRecord;
  key: string;
  value: string;
  confidence: number;
  source: string;
  firstSeen: string;
  lastSeen: string;
  timesSeen: number;
  expiresAt?: string | null;
  /** Presente só no fato de "já fiz por fora"; identifica sinal e assunto. */
  declaredAbsence?: MentorDeclaredAbsence | null;
}

/** Alarme marcado para um recado já gravado em `mentorMessage`. */
/**
 * Visão derivada e descartável do que o app observou sobre o aluno.
 *
 * Não é fonte de verdade e não substitui `mentorFact` (o que o aluno disse).
 * A chave é estável por sujeito e janela: `topic:42|accuracy|7d`.
 */
export interface StudentFactRecord {
  id: number;
  userId: number;
  key: string;
  scope: "student" | "discipline" | "topic";
  subjectId: number | null;
  subjectName: string | null;
  attribute: string;
  window: "day" | "7d" | "30d" | "90d" | "all";
  value: number | string | boolean | null;
  unit:
    | "pct"
    | "count"
    | "minutes"
    | "days"
    | "seconds"
    | "ratio"
    | "text"
    | "boolean";
  samples: number;
  confidence: number;
  observedAt: string;
  computedAt: string;
  source: string;
  provenanceIds: number[];
  kind: "raw" | "aggregate" | "derived";
  history: Array<{ day: string; value: number }>;
  previous: number | null;
}

export interface MentorAgendaItem {
  id: number;
  userId: number;
  /** ISO do disparo */
  at: string;
  messageId: number;
  notificationId: number;
  state: MentorAgendaState;
  title?: string;
  body?: string;
  createdAt: string;
  deliveredAt?: string | null;
  /** "follow_up": compromisso pedido no chat; guarda a pergunta, não o texto. */
  kind?: "recado" | "follow_up";
  /** Pergunta original do aluno (só follow-up). O texto é calculado no disparo. */
  question?: string;
  /** Texto ditado pelo aluno (follow-up literal): entrega exatamente isso. */
  literalText?: string;
  /** Assunto do lembrete pedido pelo aluno: entrega "Lembrete: …". */
  reminderText?: string;
  /** Motivo quando o item morre sem entregar (pausa, validade, prova, guardião). */
  reason?: string | null;
  /** Conversa onde o aluno fez o pedido (follow-up entra no fim dela). */
  threadId?: number;
  /** Recado proativo v2: motivo/fato/ação para revalidar na entrega. */
  intent?: string;
  fingerprint?: string;
  actionRoute?: string;
  actionLabel?: string;
  /** Validade do recado pré-gerado (ISO): depois disso não entrega vencido. */
  validUntil?: string;
}

/**
 * Motor de proatividade, fase 1 (silenciosa).
 *
 * Uma linha por item preparado, com a decisão e o motivo. Não guarda texto de
 * mensagem, enunciado, alternativa nem gabarito: só ids e números com origem.
 */
export type MentorOpportunityKind =
  | "revisao_vencendo"
  | "erro_recorrente"
  | "janela_ociosa"
  | "atividade";

export type MentorOpportunityState =
  | "prepared"
  | "offered"
  | "accepted"
  | "snoozed"
  | "dismissed"
  | "expired"
  | "ignored"
  | "moot";

export type MentorActivityTarget =
  | { kind: "guiada"; topicId: number; blockId?: string }
  | { kind: "flashcard"; cardId: number }
  | {
      kind: "leitura";
      docId: string;
      sectionIndex: number;
      retryAfter?: string;
    }
  | { kind: "redacao"; essayId: number };

export type MentorPreparedAction =
  | {
      type: "atividade";
      target: MentorActivityTarget;
      count: 1;
      minutes?: number;
      route: string;
    }
  | {
      type: "revisao";
      revisionIds: number[];
      count: number;
      minutes?: number;
      /** `/revisions?topicId=<id>` no item novo; "/revisions" em dado antigo. */
      route: string;
    }
  | {
      type: "questoes";
      questionErrorIds: number[];
      count: number;
      minutes?: number;
      route: string;
    }
  | {
      type: "bloco";
      revisionIds: number[];
      count: number;
      minutes: number;
      route: string;
    };

/** Decisão auditável de um item (card ou push). */
export interface MentorOpportunityDecision {
  action: "send" | "skip";
  reason: string;
  channel: "card" | "push";
  score: number;
  breakdown: {
    value: number;
    urgency: number;
    novelty: number;
    timing: number;
    /** Ausente nas decisões do catálogo: a prova é o fato citado, não um 1. */
    confidence?: number;
    penalty: number;
    /** Fase 0: componentes reais do veredito, iguais nos dois motores. */
    materiality?: number;
    reasonWeight?: number;
  };
  at: number;
}

export interface MentorOpportunityRecord {
  id: number;
  userId: number;
  /** Identidade do episódio baseada nas evidências. Registros antigos mantêm sua chave. */
  key: string;
  candidateKey?: string;
  kind: MentorOpportunityKind;
  state: MentorOpportunityState;
  topicId?: number | null;
  disciplineId?: number | null;
  topicName?: string | null;
  disciplineName?: string | null;
  /** P0: id do sinal do catálogo e agrupamento que ele ocupa. */
  signalId?: string | null;
  groupKey?: string | null;
  attribute?: string | null;
  factKeys?: string[];
  /** P0: valor que sustenta novidade e auditoria (nunca texto de aluno). */
  materialityValue?: number | null;
  /** Agregado: contagem de sujeitos entregue, base da novidade seguinte. */
  signalCount?: number | null;
  reasonCode?: string | null;
  createdAt: string;
  validUntil: string;
  urgency: number;
  evidence: Array<{ field: string; label: string; value: string }>;
  prepared: MentorPreparedAction;
  /** F2: texto determinístico entregue na conversa (nulo enquanto mudo). */
  text?: string | null;
  notificationBody?: string | null;
  format?: "relatorio" | "conversa" | null;
  messageId?: number | null;
  decision?: MentorOpportunityDecision | null;
  /** Avaliação de push gravada na F1 só para medir a janela e o teto. */
  pushDecision?: MentorOpportunityDecision | null;
  reactionAt?: string | null;
  snoozedUntil?: string;
  progress?: {
    acceptedAt?: string;
    startedAt?: string;
    completedAt?: string;
    evaluatedAt?: string;
    completedCount?: number;
    observation?: "retomada" | "precisa_praticar";
    comparison?: {
      before: { total: number; correct: number };
      after: { total: number; correct: number };
      fresh?: {
        before: { total: number; correct: number };
        after: { total: number; correct: number };
      };
      repeated?: {
        before: { total: number; correct: number };
        after: { total: number; correct: number };
      };
    };
  };
  /** F2: quando o item entrou na conversa (base do "24 h sem ação"). */
  offeredAt?: string | null;
}

/** Vocabulário fechado da descoberta (P4). Forma nova é código, não dado. */
export const MENTOR_RELATIONS = [
  "contraste",
  "derivada_cruzada",
  "padrao_condicional",
  "contradicao_multipla",
  "defasagem",
  "regime",
] as const;

export type MentorRelation = (typeof MENTOR_RELATIONS)[number];

export type MentorSubjectKind = "student" | "discipline" | "topic";

/** Um dos sujeitos citados por um achado ou por um candidato de relação. */
export interface MentorCandidateSubject {
  kind: MentorSubjectKind;
  id: number | string;
  name?: string;
  /** Coluna lida nesse sujeito; permite duas séries do mesmo sujeito. */
  attribute?: string;
}

export type MentorFindingState =
  | "discovered"
  | "delivered"
  | "promoted"
  | "dead";

/**
 * Achado da descoberta (P4). No P0 a coleção nasce vazia: ninguém grava,
 * ninguém promove. O contrato existe agora para o P4 não abrir migração nova.
 */
export interface MentorFindingRecord {
  id: number;
  userId: number;
  shapeKey: string;
  instanceKey: string;
  relation: MentorRelation;
  factKeys: string[];
  subjects: MentorCandidateSubject[];
  group: string;
  name: string;
  packetHash: string;
  declaredMateriality: { value: number; unit: string };
  recomputedMateriality: { value: number; unit: string };
  text: string;
  state: MentorFindingState;
  firstSeenAt: string;
  lastSeenAt: string;
  timesSeen: number;
  distinctDays: number;
  timesDelivered: number;
  timesAccepted: number;
  timesDismissed: number;
  promotedAt?: string | null;
  /** Linha de catálogo promovida; só existe depois do funil do P4. */
  spec?: import("./mentorCatalog").MentorSignalSpec | null;
}

/** Auditoria de cada tentativa de fala (por que falou ou por que calou). */
export interface MentorTurnRecord {
  id: number;
  userId: number;
  kind: "reactive" | "proactive";
  at: string;
  contextHash: string;
  skipReason?: string | null;
  /** O disjuntor técnico de 24 entregas/dia bateu neste turno. */
  breakerTripped?: boolean;
  /**
   * P1 "medir a seguir": descartes do ciclo, mínimos e sem texto de aluno.
   * Duas listas (sem_fato, sem_acao) que só auditam; nunca viram mensagem.
   */
  measurements?: import("./mentorMeasurement").MentorMeasureDemand[] | null;
  delivered: boolean;
  messageId?: number | null;
}

export interface Database {
  users: User[];
  disciplines: Discipline[];
  topics: Topic[];
  revisions: Revision[];
  mockExams: MockExam[];
  notes: StudyNote[];
  flashcards: Flashcard[];
  questionErrors: QuestionError[];
  essays: Essay[];
  browserSnapshots: BrowserSnapshot[];
  /** Histórico por questão — coleção própria desde a v6.9.4 (fora de settings). */
  questionAttempts?: QuestionAttempt[];
  /** Favoritos da base própria (chave natural = qid `base:<id>`). */
  questionBookmarks?: QuestionBookmark[];
  /** Revisão SM-2 por questão da base (chave natural = qid). */
  questionReviewState?: QuestionReviewState[];
  /** Cadernos próprios (listas de qids/filtros), separados do Browser. */
  questionSets?: QuestionSet[];
  /**
   * Memória durável do Mentor (6.10.0). Thread é a conversa, mensagem é o que
   * foi dito (inclusive recado proativo), fato é o que o mentor sabe do aluno.
   * `mentorAgenda` guarda o alarme e `mentorTurn` audita por que falou/calou.
   */
  mentorThread?: MentorThread[];
  mentorMessage?: MentorMessage[];
  mentorFact?: MentorFactRecord[];
  mentorAgenda?: MentorAgendaItem[];
  mentorTurn?: MentorTurnRecord[];
  /** Motor de proatividade (F1): item, evidência e decisão, sem texto. */
  mentorOpportunity?: MentorOpportunityRecord[];
  /** Tabela de fatos observados (P0): cache derivado, nunca fonte de verdade. */
  studentFact?: StudentFactRecord[];
  /** Funil da descoberta (P4). Vazia no P0, sem escrita e sem promoção. */
  mentorFinding?: MentorFindingRecord[];
  /**
   * Estatística do rodízio de chaves de IA (6.10.2). SÓ fingerprint (hash),
   * nunca a chave nem pedaço dela. Viaja no export/import como qualquer
   * coleção: restaurar backup no mesmo aparelho não perde o rodízio.
   */
  aiKeyStat?: AiKeyStatRecord[];
  cadernosBrowser: Record<string | number, any>;
  mentorSessions?: any[];
  subjectiveAnswers?: any[];
  conceptConfusions?: any[];
  extraCollections?: any[];
  counters: {
    users: number;
    disciplines: number;
    topics: number;
    revisions: number;
    mockExams: number;
    notes: number;
    flashcards: number;
    questionErrors: number;
    essays: number;
    browserSnapshots: number;
    [key: string]: number;
  };
  _encodingFixed?: boolean;
  [key: string]: any;
}

// Erros compartilhados
export * from "./_core/errors";

/**
 * Estado de uma chave de IA para o rodízio (6.10.2).
 *
 * `id` é `${fingerprint}|${provider}|${model}`: a chave em si nunca é gravada,
 * nem em log, nem em tabela, nem em backup.
 */
export interface AiKeyStatRecord {
  id: string;
  /** Preenchido só na cópia por usuário (storage relacional). */
  userId?: number;
  fingerprint: string;
  provider: string;
  model: string;
  /** Dia local do contador, `YYYY-MM-DD`. */
  day: string;
  uses: number;
  failures: number;
  cooldownUntil: number | null;
  cooldownReason: "quota" | "overload" | "invalid" | "unknown" | null;
  lastUsedAt: number | null;
  updatedAt: number;
}
