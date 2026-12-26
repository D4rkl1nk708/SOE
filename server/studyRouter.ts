import { weekReplanSchema } from "../shared/weekReplan";
import { attemptEvolution, evolutionFilters } from "../shared/attemptEvolution";
import { bankAnswerSchema } from "../shared/attemptEffects";
import { attemptEditSchema } from "../shared/attemptCorrections";
import { continuityUpdateSchema } from "../shared/studyContinuity";
import { buildRevisionScreen } from "../shared/revisionScreen";
import { protectedProcedure, router } from "./_core/trpc";
import { callAiProvider } from "./aiProviders";
import { extractJSON } from "./mentorRouter";
import { computeRetentionMetrics } from "../shared/retention";
import {
  calibrationCurve,
  summarizeMockExamPredictions,
  summarizePredictions,
  summarizeThreeWayCalibration,
} from "../shared/prediction";
import { summarizeExperiment } from "../shared/experiment";
import { z } from "zod";
import * as storage from "./jsonStorage";
import { getStudyLedger } from "./studyLedger";
import {
  backlogSummary,
  planSessionReschedule,
  suggestBacklogAction,
} from "./revisionPlanning";
import { formatDateForDb } from "../shared/scheduling";
import { computeDisciplineTrends } from "../shared/attemptTrends";
import {
  findBestDisciplineMatch,
  findBestTopicMatch,
} from "./browserDisciplineMatcher";
import {
  getDataHealth,
  getErrorIntelligence,
  getMasterySnapshot,
  getStudyOverview,
  getWeeklyReview,
  previewFsrsSchedule,
} from "./studyIntelligence";
import {
  ensureBySource,
  totalsFromBySource,
} from "../shared/questionPerformance";
import {
  calibrationAdvice,
  summarizeCalibration,
  summarizeCalibrationByDiscipline,
} from "../shared/calibration";

const confidenceSchema = z.enum(["chute", "acho", "certeza"]).nullable();

/** Referência ao pacote da base própria (versão + hashes do conteúdo). */
const bankRefSchema = z.object({
  bankVersion: z.string().min(1).max(64),
  contentHash: z.string().min(1).max(128),
  gabaritoHash: z.string().min(1).max(128).optional(),
});

export const studyRouter = router({
  updateContinuity: protectedProcedure.input(continuityUpdateSchema).mutation(({ ctx, input }) =>
    storage.setStudyContinuity(ctx.user.id, input),
  ),

  applyWeekReplan: protectedProcedure.input(weekReplanSchema).mutation(({ ctx, input }) => storage.applyWeekReplan(ctx.user.id, input)),
  attemptEvolution: protectedProcedure.input(evolutionFilters).query(async ({ ctx, input }) =>
    attemptEvolution(await storage.getAllQuestionAttempts(ctx.user.id), input),
  ),
  editAttempt: protectedProcedure.input(attemptEditSchema).mutation(({ ctx, input }) => storage.editQuestionAttempt(ctx.user.id, input)),
  attemptsForHistory: protectedProcedure.input(z.object({
    offset: z.number().int().nonnegative().max(200000).default(0),
    limit: z.number().int().positive().max(100).default(20),
  })).query(async ({ ctx, input }) => {
    const attempts = (await storage.getAllQuestionAttempts(ctx.user.id)).filter(a => a.answered && a.context !== "pretest");
    return { items: attempts.reverse().slice(input.offset, input.offset + input.limit), total: attempts.length };
  }),

  ledger: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().min(1).max(500).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return getStudyLedger(ctx.user.id, input?.limit);
    }),

  revisionScreen: protectedProcedure
    .input(
      z.object({
        topicId: z.number().int().positive().optional(),
        revisionIds: z.array(z.number().int().positive()).max(1000).optional(),
        pages: z.object({
          scheduled: z.number().int().nonnegative(),
          overdue: z.number().int().nonnegative(),
          completed: z.number().int().nonnegative(),
          ignored: z.number().int().nonnegative(),
          queue: z.number().int().nonnegative(),
          waiting: z.number().int().nonnegative(),
        }),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [revisions, topics, disciplines, settings] = await Promise.all([
        storage.getRevisionsByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getUserSettings(ctx.user.id),
      ]);
      return buildRevisionScreen(
        revisions,
        topics,
        disciplines,
        settings ?? {},
        input,
      );
    }),

  overview: protectedProcedure
    .input(
      z
        .object({
          minutes: z.number().min(30).max(720).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return getStudyOverview(ctx.user.id, input?.minutes);
    }),

  /** Domínio por tópico (resolvidas/acertos/prontidão) para medir a sessão. */
  masterySnapshot: protectedProcedure.query(async ({ ctx }) => {
    return { topics: await getMasterySnapshot(ctx.user.id) };
  }),

  /** Registra a sessão guiada como dado (início, fim, tópico, resultado). */
  recordSession: protectedProcedure
    .input(
      z.object({
        startedAt: z.string(),
        endedAt: z.string(),
        minutes: z.number().min(0).max(1440),
        accuracy: z.number().min(0).max(100),
        questions: z.number().min(0),
        correct: z.number().min(0),
        topicId: z.number().optional(),
        topicName: z.string().optional(),
        disciplineId: z.number().optional(),
        blockId: z.string().optional(),
        revisionCompleted: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await storage.logGuidedSession(ctx.user.id, input);
      return { success: true };
    }),

  /** Resumo do backlog de revisões vencidas (triagem honesta, sem mexer no 25/50). */
  revisionBacklog: protectedProcedure.query(async ({ ctx }) => {
    const revisions = await storage.getRevisionsByUser(ctx.user.id);
    const today = formatDateForDb(new Date());
    const summary = backlogSummary(revisions as any, today);
    return { ...summary, suggestion: suggestBacklogAction(summary) };
  }),

  /**
   * Coalescer dívida antiga (6.10.25): prévia, aplicar e desfazer.
   * Substitui a antiga triageBacklog (arquivar/reagendar em massa, uma
   * escrita por item, sem backup/prévia/Desfazer): agora mantém um
   * representante por tópico, backup antes, uma escrita, reversível.
   */
  coalesceReviewDebtPreview: protectedProcedure
    .input(
      z
        .object({
          today: z.string().optional(),
          minOverdueDays: z.number().min(1).max(3650).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return storage.previewCoalesceReviewDebt(
        ctx.user.id,
        input?.today ?? formatDateForDb(new Date()),
        input?.minOverdueDays,
      );
    }),

  coalesceReviewDebt: protectedProcedure
    .input(
      z
        .object({
          today: z.string().optional(),
          minOverdueDays: z.number().min(1).max(3650).optional(),
        })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.coalesceReviewDebt(
        ctx.user.id,
        input?.today ?? formatDateForDb(new Date()),
        input?.minOverdueDays,
      );
    }),

  undoCoalesceReviewDebt: protectedProcedure
    .input(z.object({ batchId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      return storage.undoCoalesceReviewDebt(ctx.user.id, input.batchId);
    }),

  /** Reagenda a revisão pendente do tópico para a data sugerida pela sessão. */
  applySessionRevision: protectedProcedure
    .input(
      z.object({
        topicId: z.number(),
        suggestedDate: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const revisions = await storage.getRevisionsByUser(ctx.user.id);
      const today = formatDateForDb(new Date());
      const plan = planSessionReschedule(
        revisions as any,
        input.topicId,
        input.suggestedDate,
        today,
      );
      if (!plan) return { rescheduled: false as const };
      await storage.rescheduleRevision(
        plan.revisionId,
        ctx.user.id,
        plan.newDate,
      );
      return {
        rescheduled: true as const,
        revisionId: plan.revisionId,
        newDate: plan.newDate,
      };
    }),

  /** Últimas sessões registradas. */
  recentSessions: protectedProcedure
    .input(
      z.object({
        limit: z.number().int().min(1).max(500).optional(),
        since: z.iso.date().optional(),
        until: z.iso.date().optional(),
      }).optional(),
    )
    .query(async ({ ctx, input }) => {
      return storage.getRecentStudySessions(ctx.user.id, input?.limit ?? 20, input);
    }),

  recordAttempt: protectedProcedure
    .input(
      z.object({
        topicId: z.number().nullable(),
        attemptId: z
          .string()
          .regex(/^base-[a-zA-Z0-9_-]{10,80}$/)
          .optional(),
        answeredAt: z.iso.datetime().optional(),
        bankAnswer: bankAnswerSchema.optional(),
        bankDisciplina: z.string().max(255).optional(),
        bankAssunto: z.string().max(500).optional(),
        bankFormato: z.string().max(40).optional(),
        bankSessionId: z.string().min(1).max(100).optional(),
        disciplineId: z.number().optional(),
        questionId: z.string().optional(),
        banca: z.string().optional(),
        answered: z.boolean(),
        correct: z.boolean(),
        confidence: confidenceSchema,
        confidencePhase: z
          .enum(["before_result", "after_result"])
          .nullable()
          .optional(),
        seconds: z.number().min(0).max(86400).optional(),
        source: z.enum(["manual", "browser", "simulado", "base"]).optional(),
        /** Base própria: versão/hashes do pacote de onde a questão veio. */
        bankRef: bankRefSchema.optional(),
        /** Assinatura do enunciado normalizado (dedupe entre fontes). */
        statementSignature: z.string().max(256).optional(),
        statementSnippet: z.string().max(600).optional(),
        context: z
          .enum(["practice", "pretest", "simulado", "browser", "base"])
          .nullable()
          .optional(),
        /** Ajuda do tutor nesta tentativa: separa acerto sem IA do assistido. */
        assisted: z.boolean().nullable().optional(),
        tutorInterventions: z
          .array(z.enum(["dica", "exemplo", "por_que_errei"]))
          .max(20)
          .optional(),
        studyMode: z
          .enum(["diagnostico", "aprendizagem", "revisao", "simulado"])
          .nullable()
          .optional(),
        assistanceLevel: z
          .enum(["exemplo", "lacunas", "sozinho"])
          .nullable()
          .optional(),
        chosenAnswer: z.string().max(2).nullable().optional(),
        variantAfterHelp: z.boolean().optional(),
        errorExplanation: z.string().max(2000).optional(),
        /** v6.9.15 (B): experimento que decidiu o padrão desta tentativa. */
        experiment: z
          .object({
            key: z.string().min(1),
            variant: z.enum(["A", "B"]),
            override: z.boolean(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { attemptId, answeredAt, bankAnswer, ...attempt } = input;
      return storage.recordQuestionAttempt(
        ctx.user.id,
        {
          ...attempt,
          ...(input.source === "base" || input.source === "simulado"
            ? { id: attemptId, createdAt: answeredAt }
            : {}),
          confidencePhase: input.confidence
            ? (input.confidencePhase ?? "before_result")
            : null,
        },
        input.source === "base" && attemptId ? bankAnswer : undefined,
      );
    }),

  /**
   * Registra a resposta vinda da captura do Browser com o grau de confiança
   * informado pelo usuário (chute / dúvida / certeza).
   */
  recordBrowserAnswer: protectedProcedure
    .input(
      z.object({
        disciplina: z.string().min(1),
        assunto: z.string().min(1),
        correct: z.boolean(),
        confidence: confidenceSchema,
        seconds: z.number().min(0).max(86400).optional(),
        questionId: z.string().optional(),
        banca: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [disciplines, topics, settings] = await Promise.all([
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        storage.getUserSettings(ctx.user.id),
      ]);

      const discMatch = findBestDisciplineMatch(
        disciplines,
        input.disciplina,
        input.assunto,
        settings?.browserDisciplineAliases,
        topics,
      );
      const discipline = discMatch.discipline;
      if (!discipline) {
        // v6.9.7 (item 1.3): sem disciplina classificada a confiança ainda é
        // anotada na resposta capturada — perder o dado era o bug do item.
        const attached = await storage.attachConfidenceToLatestBrowserAttempt(
          ctx.user.id,
          input.correct,
          input.confidence,
          input.seconds,
        );
        return attached
          ? { ok: true, attached: true, attemptId: attached.id }
          : { ok: false, reason: "discipline_not_found" };
      }

      const topicMatch = findBestTopicMatch(
        topics,
        input.assunto,
        discipline.id,
      );
      const topic = topicMatch.topic;
      if (!topic) {
        const attached = await storage.attachConfidenceToLatestBrowserAttempt(
          ctx.user.id,
          input.correct,
          input.confidence,
          input.seconds,
        );
        return attached
          ? { ok: true, attached: true, attemptId: attached.id }
          : { ok: false, reason: "topic_not_found" };
      }

      const attempt = await storage.recordQuestionAttempt(ctx.user.id, {
        topicId: topic.id,
        disciplineId: discipline.id,
        answered: true,
        correct: input.correct,
        confidence: input.confidence ?? null,
        confidencePhase: input.confidence ? "after_result" : null,
        seconds: input.seconds,
        questionId: input.questionId,
        banca: input.banca,
        source: "browser",
      });

      return {
        ok: true,
        attemptId: attempt.id,
        topicId: topic.id,
        topicName: topic.name,
      };
    }),

  /**
   * Importação explícita de um caderno do Browser (opcional, iniciada pelo usuário).
   * Só grava totais absolutos por tópico — nunca sobrescreve para baixo.
   */
  importCaderno: protectedProcedure
    .input(
      z.object({
        rows: z
          .array(
            z.object({
              disciplina: z.string().min(1),
              assunto: z.string().min(1),
              acertos: z.number().min(0).max(100000),
              erros: z.number().min(0).max(100000),
            }),
          )
          .min(1)
          .max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [disciplines, topics, settings] = await Promise.all([
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
        storage.getUserSettings(ctx.user.id),
      ]);

      let imported = 0;
      let skipped = 0;
      const details: Array<{
        assunto: string;
        disciplina: string;
        before?: number;
        after?: number;
        reason?: string;
      }> = [];

      for (const row of input.rows) {
        const discMatch = findBestDisciplineMatch(
          disciplines,
          row.disciplina,
          row.assunto,
          settings?.browserDisciplineAliases,
          topics,
        );
        const discipline = discMatch.discipline;
        if (!discipline) {
          skipped += 1;
          details.push({
            assunto: row.assunto,
            disciplina: row.disciplina,
            reason: "discipline_not_found",
          });
          continue;
        }

        const topicMatch = findBestTopicMatch(
          topics,
          row.assunto,
          discipline.id,
        );
        const topic = topicMatch.topic;
        if (!topic) {
          skipped += 1;
          details.push({
            assunto: row.assunto,
            disciplina: row.disciplina,
            reason: "topic_not_found",
          });
          continue;
        }

        // Contador por fonte: o absoluto do caderno só faz max no balde
        // browser; incrementos da base/simulado somam por cima e nunca
        // são engolidos pela importação (plano §2.3). Total manual
        // pré-existente sem importação anterior é reconciliado dentro do
        // browser no primeiro absoluto, não somado (questionPerformance).
        const bySource = ensureBySource(topic.performance);
        const prevBrowser = bySource.browser ?? {
          correct: 0,
          error: 0,
          resolved: 0,
        };
        const beforeTotals = totalsFromBySource(bySource);
        const nextCorrect = Math.max(prevBrowser.correct, row.acertos);
        const nextErrors = Math.max(prevBrowser.error, row.erros);

        if (
          nextCorrect === prevBrowser.correct &&
          nextErrors === prevBrowser.error
        ) {
          skipped += 1;
          details.push({
            assunto: topic.name,
            disciplina: discipline.name,
            before: beforeTotals.questionsResolved,
            after: beforeTotals.questionsResolved,
            reason: "already_up_to_date",
          });
          continue;
        }

        await storage.setTopicPerformance(topic.id, ctx.user.id, {
          correctCount: row.acertos,
          errorCount: row.erros,
          absoluteSource: "browser",
        });
        imported += 1;
        details.push({
          assunto: topic.name,
          disciplina: discipline.name,
          before: beforeTotals.questionsResolved,
          after: totalsFromBySource({
            ...bySource,
            browser: {
              correct: nextCorrect,
              error: nextErrors,
              resolved: nextCorrect + nextErrors,
            },
          }).questionsResolved,
        });
      }

      return {
        ok: true,
        imported,
        skipped,
        total: input.rows.length,
        details: details.slice(0, 50),
      };
    }),

  /**
   * Acerto por disciplina: últimos 7 dias vs os 30 dias anteriores.
   * Com menos de 10 tentativas em qualquer janela a resposta é "sem dados
   * suficientes" — nunca uma seta em cima de 2 questões.
   */
  attemptTrends: protectedProcedure.query(async ({ ctx }) => {
    const [attempts, disciplines, topics] = await Promise.all([
      storage.getAllQuestionAttempts(ctx.user.id),
      storage.getDisciplinesByUser(ctx.user.id),
      storage.getTopicsByUser(ctx.user.id),
    ]);
    const trends = computeDisciplineTrends(
      attempts as any,
      disciplines.map((discipline) => ({
        id: discipline.id,
        name: discipline.name,
      })),
      topics.map((topic) => ({
        id: topic.id,
        disciplineId: topic.disciplineId,
      })),
    );
    return {
      trends,
      totalAttempts: attempts.length,
      windowDays: 7,
      baselineDays: 30,
    };
  }),

  /**
   * v6.9.7 (item 1): calibração certeza × acerto.
   *
   * Devolve o resumo do usuário, o recorte por disciplina (top 5 com dados),
   * as frases de risco e o número de tentativas sem confiança declarada —
   * a UI usa isso para convidar o aluno em vez de mostrar gráfico vazio.
   */
  calibration: protectedProcedure.query(async ({ ctx }) => {
    const [attempts, disciplines, legacyOverview, settings] = await Promise.all(
      [
        storage.getAllQuestionAttempts(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
        getStudyOverview(ctx.user.id),
        storage.getUserSettings(ctx.user.id),
      ],
    );
    // v6.9.11 (B1): pré-teste é linha de base, não entra na acurácia.
    const graded = (attempts as any[]).filter(
      (attempt) => attempt.context !== "pretest",
    );
    const summary = summarizeCalibration(graded as any);
    const judged = (settings?.accuracyPredictions || []).filter(
      (item) => typeof item.actualPct === "number",
    );
    // v6.9.15 (A): o "antes" e o "depois" são julgamentos diferentes; a curva
    // e o resumo antigos continuam só com a previsão feita antes do bloco.
    const forecastRecords = judged.filter(
      (item) => (item.kind ?? "forecast") === "forecast",
    );
    const predictions = summarizePredictions(
      forecastRecords.map((item) => ({
        predictedPct: item.predictedPct,
        actualPct: item.actualPct as number,
      })),
    );
    const threeWay = summarizeThreeWayCalibration(
      judged.map((item) => ({
        kind: item.kind,
        predictedPct: item.predictedPct,
        actualPct: item.actualPct as number,
      })),
    );
    const predictionRecords = forecastRecords.map((item) => ({
      predictedPct: item.predictedPct,
      actualPct: item.actualPct as number,
    }));
    const brierValue =
      predictionRecords.length > 0
        ? Number(
            (
              predictionRecords.reduce((sum, item) => {
                const predicted = item.predictedPct / 100;
                const actual = item.actualPct / 100;
                return sum + (predicted - actual) ** 2;
              }, 0) / predictionRecords.length
            ).toFixed(3),
          )
        : null;
    return {
      ...summary,
      brier: brierValue,
      predictionCurve: calibrationCurve(predictionRecords),
      advice: calibrationAdvice(summary),
      byDiscipline: summarizeCalibrationByDiscipline(
        graded as any,
        disciplines.map((discipline) => ({
          id: discipline.id,
          name: discipline.name,
        })),
        5,
      ),
      /** v6.9.11 (B4/4.7): previsão × obtido + erro em pontos percentuais. */
      predictions,
      /** v6.9.15 (A): previsto antes × estimado depois × real. */
      threeWay,
      /** Previsão pré-simulado × resultado, separada dos blocos. */
      mockPredictions: summarizeMockExamPredictions(
        (settings?.accuracyPredictions || []) as any,
      ),
      /** Brier/overconfidence da versão anterior (StudyPlan ainda usa). */
      legacy: legacyOverview.calibration,
      generatedAt: new Date().toISOString(),
    };
  }),

  /**
   * v6.9.15 (B): relatório do A/B interno da política de feedback.
   *
   * Lê as tentativas que carregam `experiment` e devolve o resumo por variante
   * (n, acerto, retenção em questão nova 7+ dias, overrides). Sem amostra, o
   * texto é "amostra insuficiente (n=X)" — nunca um vencedor inventado.
   */
  experimentReport: protectedProcedure.query(async ({ ctx }) => {
    const attempts = (await storage.getAllQuestionAttempts(
      ctx.user.id,
    )) as any[];
    return summarizeExperiment(
      attempts
        .filter((attempt) => attempt?.experiment?.key)
        .map((attempt) => ({
          key: attempt.experiment.key,
          variant: attempt.experiment.variant,
          override: attempt.experiment.override === true,
          correct: attempt.correct === true,
          fresh: attempt.fresh === true,
          at: attempt.createdAt,
        })),
    );
  }),

  errorPatterns: protectedProcedure.query(async ({ ctx }) => {
    return getErrorIntelligence(ctx.user.id);
  }),

  dataHealth: protectedProcedure.query(async ({ ctx }) => {
    return getDataHealth(ctx.user.id);
  }),

  /**
   * v6.9.8 (item 2.4): correção segura de um achado do cartão "Saúde dos
   * dados". Sempre com backup antes de gravar. Nada destrutivo.
   */
  fixDataHealth: protectedProcedure
    .input(
      z.object({
        fix: z.enum([
          "reorder-disciplines",
          "delete-empty-mock-exams",
          "mark-errors-statement-pending",
          "reschedule-stale-flashcards",
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.applyDataHealthFix(
        ctx.user.id,
        input.fix,
        formatDateForDb(new Date()),
      );
    }),

  weeklyReview: protectedProcedure.query(async ({ ctx }) => {
    return getWeeklyReview(ctx.user.id);
  }),

  fsrsPreview: protectedProcedure
    .input(z.object({ days: z.number().min(7).max(120).optional() }).optional())
    .query(async ({ ctx, input }) => {
      return previewFsrsSchedule(ctx.user.id, input?.days ?? 30);
    }),

  /**
   * v6.9.11 (B1/4.4): pré-teste de 5 questões antes do conteúdo.
   * Banco de erros do tópico primeiro; IA só quando faltar questão E houver
   * chave cadastrada (uma única chamada). Sem nada, { available: 0 }.
   */
  startPretest: protectedProcedure
    .input(z.object({ topicId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const bank = await storage.startPretest(ctx.user.id, input.topicId);
      if (bank.available > 0) return bank;

      const settings = await storage.getUserSettings(ctx.user.id);
      const apiKey = String(settings?.aiApiKey || "").trim();
      if (!apiKey) return bank;

      const topics = await storage.getTopicsByUser(ctx.user.id);
      const topic = topics.find((item) => item.id === input.topicId);
      const disciplines = await storage.getDisciplinesByUser(ctx.user.id);
      const discipline = disciplines.find(
        (item) => item.id === topic?.disciplineId,
      );
      try {
        const raw = await callAiProvider(
          (settings?.aiProvider as "gemini" | "openai" | "claude") || "gemini",
          apiKey,
          `Você é professor de concursos públicos. Gere 5 questões de múltipla escolha (A-D) sobre o tópico "${topic?.name || "tópico"}"${discipline ? ` da disciplina "${discipline.name}"` : ""}.
Regras: uma única alternativa correta; sem "todas as anteriores"; nível de banca.
Responda SOMENTE JSON: {"questions":[{"statement":"...","alternatives":[{"letter":"A","text":"..."}],"correctAnswer":"A"}]}`,
          1600,
        );
        const parsed = extractJSON(raw) as any;
        const questions = (
          Array.isArray(parsed?.questions) ? parsed.questions : []
        )
          .slice(0, 5)
          .map((item: any, index: number) => ({
            id: `pretest-ai-${index + 1}`,
            statement: String(item?.statement || ""),
            alternatives: Array.isArray(item?.alternatives)
              ? item.alternatives.map((alt: any) => ({
                  letter: String(alt?.letter || ""),
                  text: String(alt?.text || ""),
                }))
              : [],
            correctAnswer: item?.correctAnswer
              ? String(item.correctAnswer)
              : undefined,
            topicId: input.topicId,
            disciplineId: discipline?.id || 0,
            source: "ai" as const,
          }))
          .filter(
            (item: any) => item.statement && item.alternatives.length >= 2,
          );
        if (questions.length === 0) return bank;
        return {
          available: questions.length,
          questions,
          source: "ai" as const,
          topicName: bank.topicName,
        };
      } catch {
        // Falha de IA não pode quebrar o início do tópico.
        return bank;
      }
    }),

  /** v6.9.11 (B4/4.7): grava a previsão antes do bloco e fecha com o obtido. */
  savePrediction: protectedProcedure
    .input(
      z.object({
        id: z.string().optional(),
        /** v6.9.15 (A): previsto antes (forecast) × estimado depois (jol). */
        kind: z.enum(["forecast", "jol"]).optional(),
        predictedPct: z.number().min(0).max(100),
        actualPct: z.number().min(0).max(100).optional(),
        questions: z.number().min(0).optional(),
        topicId: z.number().nullable().optional(),
        disciplineId: z.number().nullable().optional(),
        source: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.savePrediction(ctx.user.id, input);
    }),

  /**
   * v6.9.11 (C4 / seção 6): métricas de retenção. Amostra pequena devolve
   * "amostra insuficiente (n=X)" — nunca número inventado.
   */
  retentionMetrics: protectedProcedure.query(async ({ ctx }) => {
    const [attempts, settings, overview] = await Promise.all([
      storage.getAllQuestionAttempts(ctx.user.id),
      storage.getUserSettings(ctx.user.id),
      getStudyOverview(ctx.user.id),
    ]);
    const sessions = Array.isArray(settings?.studySessionLog)
      ? settings!.studySessionLog!
      : [];
    const studySeconds = sessions.reduce(
      (sum, session) =>
        sum + Math.max(0, Number(session.durationMin) || 0) * 60,
      0,
    );
    const graded = (attempts as any[]).filter(
      (attempt) => attempt.context !== "pretest",
    );
    return computeRetentionMetrics({
      attempts: graded as any,
      studySeconds,
      predictions: (settings?.accuracyPredictions || [])
        .filter((item) => typeof item.actualPct === "number")
        .map((item) => ({
          predictedPct: item.predictedPct,
          actualPct: item.actualPct as number,
        })),
      weightedCoveragePct: overview.coverage.weightedCoveragePct,
      proficiency: overview.coverage.readiness,
      // v6.9.12 (A3): a coleira do tutor entra na métrica de retenção.
      tutorTurns: (settings?.tutorTurns || []) as any,
    });
  }),

  // ---------------------------------------------------------------------
  // Estado do usuário na base própria (favoritos, revisão SM-2 por
  // questão, cadernos próprios, histórico por questão). Espelho local
  // obrigatório em client/src/lib/localDb.ts + localLink.ts (Android).
  // ---------------------------------------------------------------------

  toggleQuestionBookmark: protectedProcedure
    .input(
      z.object({
        questionId: z.string().min(1).max(256),
        snippet: z.string().max(600).optional(),
        banca: z.string().max(120).optional(),
        ano: z.number().int().min(1900).max(2100).optional(),
        disciplina: z.string().max(160).optional(),
        assunto: z.string().max(240).optional(),
        bankRef: bankRefSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.toggleQuestionBookmark(ctx.user.id, input);
    }),

  listQuestionBookmarks: protectedProcedure.query(async ({ ctx }) => {
    return storage.listQuestionBookmarks(ctx.user.id);
  }),

  upsertQuestionReview: protectedProcedure
    .input(
      z.object({
        attemptId: z
          .string()
          .regex(/^base-[a-zA-Z0-9_-]{10,80}$/)
          .optional(),
        questionId: z.string().min(1).max(256),
        correct: z.boolean().optional(),
        quality: z.number().int().min(0).max(5).optional(),
        easeFactor: z.number().min(1.3).max(5).optional(),
        intervalDays: z.number().min(0).max(3650).optional(),
        repetitions: z.number().int().min(0).max(10000).optional(),
        dueAt: z.string().max(64).optional(),
        lastResult: z.enum(["correct", "wrong"]).nullable().optional(),
        bankRef: bankRefSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.upsertQuestionReview(ctx.user.id, input);
    }),

  listQuestionReviewDue: protectedProcedure
    .input(
      z
        .object({
          nowIso: z.string().max(64).optional(),
          limit: z.number().int().min(1).max(1000).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return storage.listQuestionReviewDue(ctx.user.id, input ?? {});
    }),

  questionHistory: protectedProcedure
    .input(z.object({ questionId: z.string().min(1).max(256) }))
    .query(async ({ ctx, input }) => {
      return storage.questionHistory(ctx.user.id, input.questionId);
    }),

  /**
   * Tentativas da base própria do usuário (source="base"), em ordem
   * cronológica, para a aba montar status/histórico/estatísticas em
   * qualquer aparelho — sem depender do log local de onde respondeu.
   * Limite alto por padrão; acima dele ficam as mais recentes.
   * Espelho local: localListBaseAttempts (Android).
   */
  explainBankError: protectedProcedure
    .input(
      z.object({
        attemptId: z.string(),
        explanation: z.string().trim().min(1).max(2000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await storage.explainBankError(
        ctx.user.id,
        input.attemptId,
        input.explanation,
      );
      return { success: true };
    }),

  listBaseAttempts: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(20000).optional(),
          // A aba já chama com { source: "base" }; aceito e fixo.
          source: z.literal("base").optional(),
          bankSessionId: z.string().min(1).max(100).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const [attempts, disciplines, topics] = await Promise.all([
        storage.getAllQuestionAttempts(ctx.user.id),
        storage.getDisciplinesByUser(ctx.user.id),
        storage.getTopicsByUser(ctx.user.id),
      ]);
      const disciplineName = new Map(
        disciplines.map((discipline) => [discipline.id, discipline.name]),
      );
      const topicDiscipline = new Map(
        topics.map((topic) => [topic.id, topic.disciplineId]),
      );
      const limit = input?.limit ?? 20000;
      return attempts
        .filter(
          (attempt) =>
            attempt.source === "base" &&
            attempt.questionId &&
            attempt.context !== "pretest" &&
            (!input?.bankSessionId || attempt.bankSessionId === input.bankSessionId),
        )
        .sort((a, b) =>
          String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
        )
        .slice(-limit)
        .map((attempt) => {
          const disciplineId =
            attempt.disciplineId ??
            (attempt.topicId != null
              ? topicDiscipline.get(attempt.topicId)
              : undefined);
          return {
            id: attempt.id,
            questionId: attempt.questionId as string,
            source: "base" as const,
            studyMode: attempt.studyMode,
            answered: attempt.answered,
            correct: attempt.correct === true,
            chosenAnswer: attempt.chosenAnswer ?? null,
            createdAt: attempt.createdAt,
            answeredAt: attempt.createdAt,
            banca: attempt.banca ?? "",
            disciplina:
              attempt.bankDisciplina ??
              (disciplineId != null
                ? (disciplineName.get(disciplineId) ?? "")
                : ""),
            assunto: attempt.bankAssunto,
            formato: attempt.bankFormato,
            errorExplanation: attempt.errorExplanation,
            disciplineId: disciplineId ?? null,
            topicId: attempt.topicId ?? null,
            confidence: attempt.confidence ?? null,
            confidencePhase: attempt.confidencePhase ?? null,
            seconds: attempt.seconds ?? null,
            // bankRef (com gabaritoHash) alimenta o selo "gabarito
            // corrigido desde sua resposta" no histórico da questão.
            bankRef: attempt.bankRef ?? null,
            statementSignature: attempt.statementSignature ?? null,
          };
        });
    }),

  /**
   * Assinaturas de enunciado já respondidas em qualquer fonte (base,
   * Browser, caderno): o "só inéditas" da base exclui também a questão
   * respondida via Browser quando a assinatura casa.
   * Espelho local: localListAnsweredSignatures (Android).
   */
  listAnsweredSignatures: protectedProcedure.query(async ({ ctx }) => {
    return storage.listAnsweredSignatures(ctx.user.id);
  }),

  saveQuestionSet: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().min(1).max(200),
        questionIds: z.array(z.string().min(1).max(256)).max(20000),
        filterJson: z.string().max(20000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.saveQuestionSet(ctx.user.id, input);
    }),

  listQuestionSets: protectedProcedure.query(async ({ ctx }) => {
    return storage.listQuestionSets(ctx.user.id);
  }),

  deleteQuestionSet: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      return storage.deleteQuestionSet(ctx.user.id, input.id);
    }),
});
