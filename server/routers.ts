import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { safeJoin } from "./_core/safePath";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as storage from "./jsonStorage";
import {
  mentorRouter,
  extractJSON,
  questionBankMetaSchema,
} from "./mentorRouter";
import { editalRouter } from "./editalRouter";
import { labRouter } from "./labRouter";
import { learningRouter } from "./learningRouter";
import { questionErrorRouter } from "./questionErrorRouter";
import { officialExamRouter } from "./officialExamRouter";
import { essayRouter } from "./essayRouter";
import { studyRouter } from "./studyRouter";
import { browserRouter } from "./browserRouter";
import { callAiProvider } from "./aiProviders";
import { bancaPaceSeconds, summarizePace } from "../shared/examPace";
import { mockExamScore } from "../shared/mockExamStats";
import {
  buildSchedule,
  formatDateForDb,
  getScheduleParams,
} from "../shared/scheduling";
import {
  localDayFrom,
  localDayISO,
  localDaysBetween,
} from "../shared/localDay";
import {
  getDashboardStats,
  getWeeklyStats,
  getPeriodComparison,
  getNeglectedDisciplines,
  getStudyHeatmap,
  getTodayStudyMinutes,
  getDisciplineRebalanceReport,
  getForgettingVelocityByDiscipline,
  getPeakHoursAnalysis,
  getBrowserRegressions,
  getWeakTopicsFromSnapshot,
} from "./analyticsService";
import {
  parseXlsxBuffer,
  parseHtml,
  processImportRows,
} from "./browserImportService";

export const appRouter = router({
  system: systemRouter,
  edital: editalRouter,
  officialExam: officialExamRouter,
  study: studyRouter,
  browser: browserRouter,
  auth: router({
    me: publicProcedure.query(async ({ ctx }) => {
      if (!ctx.user) return ctx.user;
      // v6.9.4 (item 6): foto em base64 vira arquivo uma única vez.
      const migrated = await storage.migrateProfileImageToFile(ctx.user.id);
      if (!migrated) return ctx.user;
      return (await storage.getUserById(ctx.user.id)) || ctx.user;
    }),
    logout: protectedProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
    updateSettings: protectedProcedure
      .input(
        z.object({
          theme: z.enum(["light", "dark"]).optional(),
          examDate: z.string().optional(),
          examName: z.string().optional(),
          exams: z
            .array(
              z.object({
                id: z.string(),
                name: z.string(),
                date: z.string(),
                targetScore: z.number().min(0).max(100).optional(),
                editalRows: z.array(z.any()).optional(),
              }),
            )
            .optional(),
          editalCycle: z
            .array(
              z.object({
                id: z.string(),
                title: z.string(),
                durationMinutes: z.number().min(1),
                done: z.boolean(),
              }),
            )
            .optional(),
          editalRows: z
            .array(
              z.object({
                id: z.string(),
                discipline: z.string(),
                topic: z.string(),
                completed: z.boolean(),
                notes: z.string().optional(),
                incidencia: z.number().optional(),
                quantidade: z.number().optional(),
                acerto: z.number().optional(),
                revisar: z.boolean().optional(),
                avancar: z.boolean().optional(),
                discursiva: z.boolean().optional(),
                isHeader: z.boolean().optional(),
                topicIds: z.array(z.number()).optional(),
              }),
            )
            .optional(),
          editalVersions: z
            .array(
              z.object({
                id: z.string(),
                name: z.string(),
                savedAt: z.string(),
                rows: z.array(
                  z.object({
                    id: z.string(),
                    discipline: z.string(),
                    topic: z.string(),
                    completed: z.boolean(),
                    notes: z.string().optional(),
                    incidencia: z.number().optional(),
                    quantidade: z.number().optional(),
                    acerto: z.number().optional(),
                    revisar: z.boolean().optional(),
                    avancar: z.boolean().optional(),
                    discursiva: z.boolean().optional(),
                    isHeader: z.boolean().optional(),
                    topicIds: z.array(z.number()).optional(),
                  }),
                ),
              }),
            )
            .max(8)
            .optional(),
          cycleConfig: z
            .object({
              type: z.enum(["numbered", "weekdays"]),
              count: z.number().min(1).max(7),
              selectedDays: z.array(z.number()).optional(),
              assignments: z
                .array(
                  z.object({
                    cycleKey: z.string(),
                    disciplineId: z.number(),
                  }),
                )
                .optional(),
            })
            .optional(),
          testIntervalDays: z.number().min(0).max(30).optional(),
          revisionIntervalDays: z.number().min(0).max(365).optional(),
          revisionSecondPhaseDays: z.number().min(1).max(365).optional(),
          dailyGoalMinutes: z.number().min(0).max(1440).optional(),
          /** Teto diário da fila de revisões (0 = sem limite). */
          dailyReviewCap: z.number().min(0).max(500).optional(),
          activeExamId: z.string().optional(),
          onboardingCompleted: z.boolean().optional(),
          dashboardConfig: z
            .object({
              hiddenWidgets: z.array(z.string()).optional(),
              extraWidgets: z.array(z.string()).optional(),
            })
            .optional(),
          profileImage: z.string().optional(),
          minimizeToTray: z.boolean().optional(),
          layoutMode: z.enum(["v2", "classic"]).optional(),
          uiMode: z.enum(["focused", "complete"]).optional(),
          /** v6.9.11 (B2/4.5): gabarito em bloco (padrão) ou imediato. */
          feedbackMode: z.enum(["block", "immediate"]).optional(),
          /** v6.9.11 (B5/4.8): régua da banca do simulado. */
          examRules: z
            .object({
              banca: z.enum(["cebraspe", "fgv", "cesgranrio", "outra"]),
              negativeMarking: z.boolean(),
              timePerQuestionSec: z.number().min(20).max(600),
              totalItems: z.number().min(1).max(500),
            })
            .optional(),
          /**
           * Resumo da base de questões do aparelho, regravado pelo
           * cliente na importação/rollback e a cada abertura do app:
           * é dele que o ciclo proativo lê a base. Sem esta linha o
           * zod descartaria a chave em silêncio e o meta só chegaria
           * pelo chat do Mentor, vencendo em 24h.
           */
          questionBankMeta: questionBankMetaSchema,
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.updateUserSettings(ctx.user.id, input);
        return { success: true };
      }),
  }),
  exam: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const settings = await storage.getUserSettings(ctx.user.id);
      return settings?.exams || [];
    }),
    upsert: protectedProcedure
      .input(
        z.object({
          id: z.string().optional(),
          name: z.string().min(1).max(255),
          date: z.string().min(1),
          targetScore: z.number().min(0).max(100).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const settings = await storage.getUserSettings(ctx.user.id);
        const exams = settings?.exams || [];
        const nextId =
          input.id ||
          `exam-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        const exists = exams.some((e: any) => e.id === nextId);
        const updatedExams = exists
          ? exams.map((e: any) =>
              e.id === nextId
                ? {
                    ...e,
                    name: input.name,
                    date: input.date,
                    targetScore:
                      input.targetScore === undefined
                        ? (e as any).targetScore
                        : input.targetScore,
                  }
                : e,
            )
          : [
              ...exams,
              {
                id: nextId,
                name: input.name,
                date: input.date,
                ...(input.targetScore != null
                  ? { targetScore: input.targetScore }
                  : {}),
              },
            ];
        await storage.updateUserSettings(ctx.user.id, { exams: updatedExams });
        return { success: true, id: nextId };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const settings = await storage.getUserSettings(ctx.user.id);
        const exams = settings?.exams || [];
        const updatedExams = exams.filter((e: any) => e.id !== input.id);
        await storage.updateUserSettings(ctx.user.id, { exams: updatedExams });
        return { success: true };
      }),
  }),

  discipline: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return storage.getDisciplinesByUser(ctx.user.id);
    }),
    duplicates: protectedProcedure.query(async ({ ctx }) => {
      return storage.getDisciplineDuplicateSuggestions(ctx.user.id);
    }),
    /** v6.9.7 (item 7): prévia da consolidação (origem → destino, tópicos, questões). */
    consolidationPreview: protectedProcedure.query(async ({ ctx }) => {
      return storage.previewDisciplineConsolidation(ctx.user.id);
    }),
    /** v6.9.7 (item 7): consolida TODOS os grupos de uma vez, com backup por mescla. */
    consolidate: protectedProcedure.mutation(async ({ ctx }) => {
      return storage.consolidateDuplicateDisciplines(ctx.user.id);
    }),
    create: protectedProcedure
      .input(
        z.object({
          name: z.string().min(1).max(255),
          color: z
            .string()
            .regex(/^#[0-9A-Fa-f]{6}$/)
            .default("#3B82F6"),
          weight: z.number().min(1).max(10).default(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        return storage.createDiscipline({
          userId: ctx.user.id,
          name: input.name,
          color: input.color,
          weight: input.weight,
        });
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          color: z.string().optional(),
          weight: z.number().optional(),
          studyTimeSeconds: z.number().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { id, ...data } = input;
        await storage.updateDiscipline(id, ctx.user.id, data);
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await storage.deleteDiscipline(input.id, ctx.user.id);
        return { success: true };
      }),
    deleteMany: protectedProcedure
      .input(z.object({ ids: z.array(z.number()).min(1).max(100) }))
      .mutation(async ({ ctx, input }) => {
        for (const id of input.ids) {
          await storage.deleteDiscipline(id, ctx.user.id);
        }
        return { deleted: input.ids.length };
      }),
    reorder: protectedProcedure
      .input(z.object({ orderedIds: z.array(z.number()) }))
      .mutation(async ({ ctx, input }) => {
        await storage.reorderDisciplines(ctx.user.id, input.orderedIds);
        return { success: true };
      }),
    merge: protectedProcedure
      .input(
        z.object({
          sourceId: z.number(),
          targetId: z.number(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        return storage.mergeDisciplines(
          ctx.user.id,
          input.sourceId,
          input.targetId,
        );
      }),
    setAlias: protectedProcedure
      .input(
        z.object({
          browserDisciplineName: z.string(),
          disciplineId: z.number(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const settings = await storage.getUserSettings(ctx.user.id);
        const aliases = { ...(settings?.browserDisciplineAliases || {}) };
        const norm = input.browserDisciplineName
          .toLowerCase()
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .replace(/[^a-z0-9\s]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        aliases[norm] = input.disciplineId;
        await storage.updateUserSettings(ctx.user.id, {
          browserDisciplineAliases: aliases,
        });
        return { success: true };
      }),
  }),

  topic: router({
    list: protectedProcedure
      .input(
        z
          .object({
            disciplineId: z.number().optional(),
            search: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const topics = await storage.getTopicsByUser(ctx.user.id, input);
        const disciplines = await storage.getDisciplinesByUser(ctx.user.id);
        return { topics, disciplines };
      }),
    create: protectedProcedure
      .input(
        z.object({
          name: z.string().min(1).max(500),
          disciplineId: z.number(),
          studyDate: z.string().optional(),
          notes: z.string().optional(),
          studyTimeSeconds: z.number().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const studyDate = input.studyDate || formatDateForDb(new Date());
        const { id: topicId } = await storage.createTopic({
          userId: ctx.user.id,
          disciplineId: input.disciplineId,
          name: input.name,
          studyDate,
          notes: input.notes || null,
          studyTimeSeconds: input.studyTimeSeconds,
        });
        const settings = await storage.getUserSettings(ctx.user.id);
        const params = getScheduleParams(settings);
        const activities = buildSchedule(new Date(studyDate), params);
        const revisionRecords = activities.map((activity) => ({
          userId: ctx.user.id,
          topicId,
          scheduledDate: formatDateForDb(activity.date),
          type: activity.type as "revision" | "test",
          revisionNumber: activity.revisionNumber,
          completed: false,
        }));
        await storage.createRevisions(revisionRecords);
        return { id: topicId, revisionsCreated: revisionRecords.length };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await storage.deleteTopic(input.id, ctx.user.id);
        return { success: true };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          disciplineId: z.number().optional(),
          notes: z.string().optional(),
          studyTimeSeconds: z.number().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { id, ...data } = input;
        await storage.updateTopic(id, ctx.user.id, data);
        return { success: true };
      }),
    setPerformance: protectedProcedure
      .input(
        z.object({
          topicId: z.number(),
          correctCount: z.number().min(0),
          errorCount: z.number().min(0),
          errorByAttention: z.number().min(0).optional(),
          errorByForgetting: z.number().min(0).optional(),
          errorByTheory: z.number().min(0).optional(),
          errorByTrap: z.number().min(0).optional(),
          fastErrors: z.number().min(0).optional(),
          slowErrors: z.number().min(0).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.setTopicPerformance(input.topicId, ctx.user.id, {
          correctCount: input.correctCount,
          errorCount: input.errorCount,
          errorByAttention: input.errorByAttention,
          errorByForgetting: input.errorByForgetting,
          errorByTheory: input.errorByTheory,
          errorByTrap: input.errorByTrap,
          fastErrors: input.fastErrors,
          slowErrors: input.slowErrors,
        });
        return { success: true };
      }),
    updateTopicNotes: protectedProcedure
      .input(
        z.object({
          topicId: z.number(),
          mantras: z.array(z.string()),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.updateTopicNotes(
          input.topicId,
          ctx.user.id,
          input.mantras,
        );
        return { success: true };
      }),
    reorder: protectedProcedure
      .input(
        z.object({
          disciplineId: z.number(),
          orderedIds: z.array(z.number()),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.reorderTopics(
          ctx.user.id,
          input.disciplineId,
          input.orderedIds,
        );
        return { success: true };
      }),
    resetAllStats: protectedProcedure.mutation(async ({ ctx }) => {
      await storage.resetAllTopicStats(ctx.user.id);
      return { success: true };
    }),
    addStudyTime: protectedProcedure
      .input(z.object({ topicId: z.number(), seconds: z.number().min(1) }))
      .mutation(async ({ ctx, input }) => {
        await storage.addTopicStudyTime(
          input.topicId,
          ctx.user.id,
          input.seconds,
        );
        return { success: true };
      }),
    merge: protectedProcedure
      .input(
        z.object({
          sourceId: z.number(),
          targetId: z.number(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        return storage.mergeTopics(ctx.user.id, input.sourceId, input.targetId);
      }),
  }),

  revision: router({
    list: protectedProcedure
      .input(
        z
          .object({
            completed: z.boolean().optional(),
            ignored: z.boolean().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        return storage.getRevisionsByUser(ctx.user.id, input);
      }),
    markCompleted: protectedProcedure
      .input(z.object({ id: z.number(), completed: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await storage.markRevisionCompleted(
          input.id,
          ctx.user.id,
          input.completed,
        );
        return { success: true };
      }),
    /**
     * v6.9.8 (item 1.3): quantas revisões vencidas do tópico existem hoje.
     * Alimenta o checkbox "concluir também as N anteriores" da sessão guiada.
     */
    topicBacklog: protectedProcedure
      .input(z.object({ topicId: z.number() }))
      .query(async ({ ctx, input }) => {
        return storage.countTopicBacklog(
          ctx.user.id,
          input.topicId,
          localDayISO(),
        );
      }),
    /**
     * v6.9.8 (item 1.3): conclui em lote só as pendentes com `scheduledDate`
     * até hoje local. Futuras intactas; nada criado ou reagendado.
     */
    completeTopicBacklog: protectedProcedure
      .input(z.object({ topicId: z.number(), today: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        return storage.completeTopicBacklog(
          ctx.user.id,
          input.topicId,
          input.today || localDayISO(),
        );
      }),
    updateLink: protectedProcedure
      .input(z.object({ id: z.number(), link: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await storage.updateRevisionLink(input.id, ctx.user.id, input.link);
        return { success: true };
      }),
    markIgnored: protectedProcedure
      .input(z.object({ id: z.number(), ignored: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await storage.markRevisionIgnored(input.id, ctx.user.id, input.ignored);
        return { success: true };
      }),
    reschedule: protectedProcedure
      .input(z.object({ id: z.number(), newDate: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await storage.rescheduleRevision(input.id, ctx.user.id, input.newDate);
        return { success: true };
      }),
    /**
     * v6.9.11 (A1/4.2): aplica o intervalo mínimo de 3 dias. Reagendar revisão
     * SÓ por aqui — nunca em scheduling.ts. Backup + evento `spacing-guard`.
     */
    applySpacingGuard: protectedProcedure
      .input(
        z
          .object({
            today: z.string().optional(),
            minGapDays: z.number().min(1).max(30).optional(),
          })
          .optional(),
      )
      .mutation(async ({ ctx, input }) => {
        return storage.applySpacingGuard(ctx.user.id, input || {});
      }),
    saveRecallRating: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          rating: z.union([
            z.literal(1),
            z.literal(2),
            z.literal(3),
            z.literal(4),
            z.literal(5),
          ]),
          freeRecallText: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.saveRevisionRecallRating(
          input.id,
          ctx.user.id,
          input.rating,
          input.freeRecallText,
        );
        return { success: true };
      }),
  }),

  import: router({
    browser: protectedProcedure
      .input(z.object({ base64: z.string(), fileName: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        try {
          console.log(
            `[Import] Restaurando arquivo do histórico: ${input.fileName}`,
          );
          const buffer = Buffer.from(input.base64, "base64");
          const rows = parseXlsxBuffer(buffer);
          const result = await processImportRows(ctx.user.id, rows);
          return { success: true, ...result };
        } catch (error: unknown) {
          throw new Error(
            "Erro ao processar planilha: " +
              (error instanceof Error ? error.message : String(error)),
          );
        }
      }),
    /**
     * browserScrape — importa desempenho diretamente da URL do perfil Browser.
     */
    browserScrape: protectedProcedure
      .input(z.object({ url: z.string().url() }))
      .mutation(async ({ ctx, input }) => {
        try {
          const resp = await fetch(input.url, {
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              Accept: "text/html,application/xhtml+xml",
              "Accept-Language": "pt-BR,pt;q=0.9",
            },
          });
          if (!resp.ok)
            throw new Error(
              `HTTP ${resp.status}: não foi possível acessar a URL fornecida`,
            );
          const html = await resp.text();
          const rows = parseHtml(html);
          if (rows.length === 0) {
            throw new Error(
              "Não foi possível extrair dados da URL fornecida. " +
                "Verifique se a URL é da página de Desempenho por Assunto do Browser e se você está logado. " +
                "Dica: para páginas que requerem login, use a importação via XLSX.",
            );
          }
          const result = await processImportRows(ctx.user.id, rows);
          return { success: true, rowsParsed: rows.length, ...result };
        } catch (error: unknown) {
          throw new Error(
            "Erro no scraping Browser: " +
              (error instanceof Error ? error.message : String(error)),
          );
        }
      }),
    /**
     * generatePushToken — gera um token secreto para autenticar o userscript Tampermonkey.
     * O token é salvo nas settings do usuário e enviado pelo userscript no header X-SOE-Token.
     */
    generatePushToken: protectedProcedure.mutation(async ({ ctx }) => {
      const token = await storage.generatePushToken(ctx.user.id);
      return { token };
    }),

    /**
     * listCadernos — retorna os cadernos Browser já sincronizados via userscript.
     */
    listCadernos: protectedProcedure.query(async ({ ctx }) => {
      return storage.getCadernosBrowser(ctx.user.id);
    }),

    /**
     * deleteCaderno — remove um caderno da lista de sincronizados.
     */
    deleteCaderno: protectedProcedure
      .input(z.object({ cadernoId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await storage.deleteCadernoBrowser(ctx.user.id, input.cadernoId);
        return { success: true };
      }),

    /**
     * getPushToken — retorna o token de push atual do usuário (para exibir no painel).
     */
    getPushToken: protectedProcedure.query(async ({ ctx }) => {
      const settings = await storage.getUserSettings(ctx.user.id);
      return { token: settings?.pushToken ?? null };
    }),

    /**
     * getICalUrl — retorna a URL do feed iCal das revisões pendentes.
     * Gera um pushToken automaticamente se o usuário ainda não tiver um.
     */
    getICalUrl: protectedProcedure.query(async ({ ctx }) => {
      let settings = await storage.getUserSettings(ctx.user.id);
      let token = settings?.pushToken;
      if (!token) {
        token = await storage.generatePushToken(ctx.user.id);
      }
      return { token, path: `/api/ical/${token}` };
    }),

    exportBackup: protectedProcedure.query(async ({ ctx }) => {
      return storage.exportDatabaseForUser(ctx.user.id);
    }),
    importBackup: protectedProcedure
      .input(z.object({ json: z.string(), fileName: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        try {
          await storage.importDatabaseForUser(input.json, ctx.user.id);
          await storage.addSyncHistory(ctx.user.id, {
            type: "download",
            status: "success",
            fileName: input.fileName || "JSON Externo",
          });
          return { success: true };
        } catch (e: any) {
          await storage.addSyncHistory(ctx.user.id, {
            type: "download",
            status: "failure",
            message: e.message,
            fileName: input.fileName,
          });
          throw e;
        }
      }),
    checkSync: protectedProcedure.query(async ({ ctx }) => {
      return { hasNewerOnline: false };
    }),
    syncToSupabase: protectedProcedure.mutation(async ({ ctx }) => {
      throw new Error("Sincronização com Supabase desativada no modo offline.");
    }),
    pullFromSupabase: protectedProcedure.mutation(async ({ ctx }) => {
      throw new Error("Sincronização com Supabase desativada no modo offline.");
    }),
    importLocalBackup: protectedProcedure
      .input(z.object({ name: z.string(), source: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        const fs = await import("fs");
        const path = await import("path");
        const dataDir =
          process.env.DATA_DIR || path.join(process.cwd(), "data");
        const filePath = safeJoin(
          dataDir,
          input.source === "root"
            ? input.name
            : path.join("backups", input.name),
        );
        if (!fs.existsSync(filePath)) throw new Error("Arquivo não encontrado");
        const json = fs.readFileSync(filePath, "utf-8");
        console.log(
          `[Import] Restaurando arquivo do histórico: ${input.name} (${filePath})`,
        );
        try {
          await storage.importDatabaseForUser(json, ctx.user.id);
          await storage.addSyncHistory(ctx.user.id, {
            type: "download",
            status: "success",
            fileName: input.name,
          });
        } catch (e: any) {
          await storage.addSyncHistory(ctx.user.id, {
            type: "download",
            status: "failure",
            message: e.message,
            fileName: input.name,
          });
          throw e;
        }
        return { success: true };
      }),
    deleteLocalBackup: protectedProcedure
      .input(z.object({ name: z.string(), source: z.string().optional() }))
      .mutation(async ({ input }) => {
        const fs = await import("fs");
        const path = await import("path");
        const dataDir =
          process.env.DATA_DIR || path.join(process.cwd(), "data");
        const filePath = safeJoin(
          dataDir,
          input.source === "root"
            ? input.name
            : path.join("backups", input.name),
        );
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
        return { success: true };
      }),

    getSyncHistory: protectedProcedure.query(async ({ ctx }) => {
      const settings = await storage.getUserSettings(ctx.user.id);
      return settings?.syncHistory || [];
    }),

    syncLocalBackupToSupabase: protectedProcedure
      .input(z.object({ name: z.string(), source: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        throw new Error(
          "Sincronização com Supabase desativada no modo offline.",
        );
      }),
  }),

  mockExam: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return storage.getMockExamsByUser(ctx.user.id);
    }),
    create: protectedProcedure
      .input(
        z.object({
          name: z.string(),
          date: z.string(),
          correct: z.number(),
          wrong: z.number(),
          blank: z.number(),
          totalQuestions: z.number(),
          questions: z.array(z.any()).optional(),
          answers: z.record(z.string(), z.string()).optional(),
          // v6.9.7 (item 4): ritmo de prova — tempo por questão e alvo.
          answerTimings: z
            .record(
              z.string(),
              z.object({
                seconds: z.number().min(0).max(86400),
                answeredAt: z.string().optional(),
                viewedAt: z.string().optional(),
              }),
            )
            .optional(),
          pace: z.number().min(10).max(1800).optional(),
          paceReport: z.any().nullable().optional(),
          blueprint: z.array(z.any()).optional(),
          status: z.enum(["in_progress", "completed"]).optional(),
          wrapper: z.any().nullable().optional(),
          mode: z.enum(["cebraspe", "multiple"]).optional(),
          durationMinutes: z.number().optional(),
          completedAt: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const score = mockExamScore(input);
        return storage.createMockExam({ ...input, userId: ctx.user.id, score });
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          date: z.string().optional(),
          correct: z.number().optional(),
          wrong: z.number().optional(),
          blank: z.number().optional(),
          totalQuestions: z.number().optional(),
          questions: z.array(z.any()).optional(),
          answers: z.record(z.string(), z.string()).optional(),
          // v6.9.7 (item 4): ritmo de prova — tempo por questão e alvo.
          answerTimings: z
            .record(
              z.string(),
              z.object({
                seconds: z.number().min(0).max(86400),
                answeredAt: z.string().optional(),
                viewedAt: z.string().optional(),
              }),
            )
            .optional(),
          pace: z.number().min(10).max(1800).optional(),
          paceReport: z.any().nullable().optional(),
          blueprint: z.array(z.any()).optional(),
          status: z.enum(["in_progress", "completed"]).optional(),
          wrapper: z.any().nullable().optional(),
          mode: z.enum(["cebraspe", "multiple"]).optional(),
          durationMinutes: z.number().optional(),
          completedAt: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { id, ...data } = input;
        // Fetch current exam to compute score correctly when only one field changes
        const exams = await storage.getMockExamsByUser(ctx.user.id);
        const current = exams.find((e) => e.id === id);
        const newCorrect = data.correct ?? current?.correct ?? 0;
        const newWrong = data.wrong ?? current?.wrong ?? 0;
        await storage.updateMockExam(id, ctx.user.id, {
          ...data,
          score: mockExamScore({
            correct: newCorrect,
            wrong: newWrong,
            mode: data.mode ?? current?.mode,
          }),
        });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await storage.deleteMockExam(input.id, ctx.user.id);
        return { success: true };
      }),
    /**
     * v6.9.7 (item 4): relatório de ritmo de um simulado. Usa o relatório
     * persistido na entrega; se a prova é antiga (sem ritmo), recalcula a
     * partir do que existir e avisa que não há tempo por questão.
     */
    paceReport: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const exams = await storage.getMockExamsByUser(ctx.user.id);
        const exam = exams.find((item) => item.id === input.id);
        if (!exam) return null;
        if (exam.paceReport) return exam.paceReport;
        const paceSeconds =
          Number(exam.pace) ||
          bancaPaceSeconds(exam.mode === "cebraspe" ? "CEBRASPE" : undefined);
        return summarizePace(
          (exam.answerTimings || {}) as Record<
            string,
            { seconds?: number; answeredAt?: string }
          >,
          paceSeconds,
          Number(exam.totalQuestions) || (exam.questions || []).length,
        );
      }),
  }),

  note: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return storage.getNotesByUser(ctx.user.id);
    }),
    upsert: protectedProcedure
      .input(
        z.object({
          id: z.number().optional(),
          disciplineId: z.number(),
          topicId: z.number().optional(),
          title: z.string(),
          content: z.string(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.upsertNote({ ...input, userId: ctx.user.id });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.deleteNote(input.id, ctx.user.id);
        return { success: true };
      }),
  }),

  calendar: router({
    getData: protectedProcedure
      .input(z.object({ startDate: z.string(), endDate: z.string() }))
      .query(async ({ ctx, input }) => {
        return storage.getCalendarData(
          ctx.user.id,
          input.startDate,
          input.endDate,
        );
      }),
    getActivities: protectedProcedure
      .input(
        z.object({
          startDate: z.string(),
          endDate: z.string(),
          limit: z.number().optional(),
          offset: z.number().optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const { revisions, topics, disciplines } =
          await storage.getCalendarData(
            ctx.user.id,
            input.startDate,
            input.endDate,
          );

        // Sort first, then paginate
        const sortedRevisions = revisions
          .map((r) => {
            const topic = topics.find((t) => t.id === r.topicId);
            const discipline = disciplines.find(
              (d) => d.id === topic?.disciplineId,
            );
            return {
              id: r.id,
              date: r.scheduledDate,
              topicName: topic?.name || "Assunto Removido",
              disciplineName: discipline?.name || "Desconhecida",
              disciplineColor: discipline?.color || "#3b82f6",
              topicId: topic?.id || 0,
              disciplineId: discipline?.id || 0,
              type: r.type,
              revisionNumber: r.revisionNumber,
              completed: r.completed,
              link: r.link,
              accuracy: topic?.performance?.accuracy,
              questionsResolved: topic?.performance?.questionsResolved || 0,
            };
          })
          .sort((a, b) => {
            // 1. Não completados primeiro
            if (a.completed !== b.completed) return a.completed ? 1 : -1;
            // 2. Revisões antes de Testes
            if (a.type !== b.type) return a.type === "revision" ? -1 : 1;
            return 0;
          });

        if (input.limit !== undefined) {
          const offset = input.offset || 0;
          return {
            activities: sortedRevisions.slice(offset, offset + input.limit),
            total: sortedRevisions.length,
            hasMore: offset + input.limit < sortedRevisions.length,
          };
        }

        // Legacy behavior: return all activities in old format
        return sortedRevisions;
      }),
    saveLink: protectedProcedure
      .input(z.object({ revisionId: z.number(), link: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await storage.updateRevisionLink(
          input.revisionId,
          ctx.user.id,
          input.link,
        );
        return { success: true };
      }),
    markCompleted: protectedProcedure
      .input(z.object({ revisionId: z.number(), completed: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await storage.markRevisionCompleted(
          input.revisionId,
          ctx.user.id,
          input.completed,
        );
        return { success: true };
      }),
  }),
  dashboard: router({
    getStats: protectedProcedure.query(async ({ ctx }) => {
      return getDashboardStats(ctx.user.id);
    }),
    getWeeklyStats: protectedProcedure.query(async ({ ctx }) => {
      return getWeeklyStats(ctx.user.id);
    }),
    getPeriodComparison: protectedProcedure
      .input(z.object({ days: z.number().default(7) }))
      .query(async ({ ctx, input }) => {
        return getPeriodComparison(ctx.user.id, input.days);
      }),
    getNeglectedDisciplines: protectedProcedure
      .input(z.object({ thresholdDays: z.number().default(7) }))
      .query(async ({ ctx, input }) => {
        return getNeglectedDisciplines(ctx.user.id, input.thresholdDays);
      }),
    getHeatmap: protectedProcedure
      .input(z.object({ months: z.number().default(12) }))
      .query(async ({ ctx, input }) => {
        return getStudyHeatmap(ctx.user.id, input.months);
      }),
    getTodayMinutes: protectedProcedure.query(async ({ ctx }) => {
      return { minutes: await getTodayStudyMinutes(ctx.user.id) };
    }),
  }),
  flashcard: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return storage.getFlashcardsByUser(ctx.user.id);
    }),
    create: protectedProcedure
      .input(
        z.object({
          disciplineId: z.number(),
          topicId: z.number().optional(),
          noteId: z.number().optional(),
          front: z.string().min(1),
          back: z.string().min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        return storage.createFlashcard({ ...input, userId: ctx.user.id });
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          front: z.string().optional(),
          back: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.updateFlashcard(input.id, ctx.user.id, {
          front: input.front,
          back: input.back,
        });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        await storage.deleteFlashcard(input.id, ctx.user.id);
        return { success: true };
      }),
    /**
     * Item 7: um card por erro do Caderno de Erros (lei seca).
     * Sem IA usa enunciado + gabarito + resolução; nunca duplica
     * (guarda `sourceErrorId`).
     */
    generateFromErrors: protectedProcedure
      .input(
        z
          .object({ errorIds: z.array(z.number()).max(500).optional() })
          .optional(),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await storage.generateFlashcardsFromErrors(
          ctx.user.id,
          input?.errorIds,
        );
        return {
          created: result.created.length,
          skipped: result.skipped,
          total: result.total,
        };
      }),
    review: protectedProcedure
      .input(z.object({ id: z.number(), quality: z.number().min(0).max(5) }))
      .mutation(async ({ ctx, input }) => {
        return storage.reviewFlashcard(input.id, ctx.user.id, input.quality);
      }),
    /**
     * v6.9.7 (item 3): monta o deck "Lei seca" a partir do material do próprio
     * aluno (erros + notas). Sem IA e sem inventar literalidade; idempotente.
     */
    buildLeiSeca: protectedProcedure
      .input(
        z
          .object({ topicIds: z.array(z.number()).max(200).optional() })
          .optional(),
      )
      .mutation(async ({ ctx, input }) => {
        const result = await storage.buildLeiSecaDeck(
          ctx.user.id,
          input?.topicIds,
        );
        return {
          created: result.created.length,
          skipped: result.skipped,
          total: result.total,
          candidates: result.candidates.slice(0, 20),
        };
      }),
    /** v6.9.7 (item 3): cartões de hoje do deck, respeitando a meta diária. */
    leiSecaToday: protectedProcedure.query(async ({ ctx }) => {
      return storage.getLeiSecaToday(ctx.user.id);
    }),
    archive: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          archived: z.boolean().default(true),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.archiveFlashcard(input.id, ctx.user.id, input.archived);
        return { success: true };
      }),
  }),

  questionError: questionErrorRouter,
  essay: essayRouter,
  ai: router({
    analyzeErrors: protectedProcedure
      .input(
        z.object({
          topicId: z.number().optional(),
          disciplineId: z.number().optional(),
          apiKey: z.string().min(1),
          provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const { items: errors } = await storage.getQuestionErrorsByUser(
          ctx.user.id,
          {
            topicId: input.topicId,
            disciplineId: input.disciplineId,
            limit: 30,
          },
        );

        if (errors.length === 0) {
          return {
            analysis:
              "Nenhuma questão registrada ainda. Registre questões erradas no Modo Questões para obter diagnóstico.",
          };
        }

        const grouped: Record<string, typeof errors> = {};
        for (const e of errors) {
          const key = `${e.topicId}`;
          if (!grouped[key]) grouped[key] = [];
          grouped[key].push(e);
        }

        const sections = Object.entries(grouped)
          .map(([, errs]) => {
            const lines = errs.map((e) => {
              const chosen = e.userAnswer ? `Você marcou: ${e.userAnswer}` : "";
              const correct = e.correctAnswer
                ? `Gabarito: ${e.correctAnswer}`
                : "";
              const chosenText =
                e.alternatives.find((a: any) => a.letter === e.userAnswer)
                  ?.text || "";
              const correctText =
                e.alternatives.find((a: any) => a.letter === e.correctAnswer)
                  ?.text || "";
              const origin = e.errorOrigin
                ? `Tipo do erro: ${e.errorOrigin}`
                : "";
              return [
                `--- Questão ${e.questionId || ""} (${e.banca || ""} ${e.year || ""}) ---`,
                e.statement,
                e.alternatives
                  .map((a: any) => `${a.letter}) ${a.text}`)
                  .join("\n"),
                chosen + (chosenText ? ` — "${chosenText}"` : ""),
                correct + (correctText ? ` — "${correctText}"` : ""),
                origin,
              ]
                .filter(Boolean)
                .join("\n");
            });
            const topicId = errs[0]?.topicId;
            return `=== TÓPICO ID ${topicId} (${errs.length} erro(s)) ===\n${lines.join("\n\n")}`;
          })
          .join("\n\n");

        const prompt = `Você é um professor especialista em concursos públicos brasileiros.

Analise as questões abaixo que o aluno errou e faça um diagnóstico cirúrgico dos padrões de confusão conceitual.

${sections}

Com base nas questões acima, responda:

1. **Diagnóstico preciso**: Para cada tópico com erros, identifique EXATAMENTE qual conceito o aluno está confundindo. Não fale em termos gerais — use os próprios enunciados e alternativas para explicar onde está o erro conceitual. Ex: "No Tópico X, você marcou B mas a correta é C porque você confundiu Y com Z — a diferença fundamental é..."

2. **Padrão de erro**: Há um padrão transversal? (ex: confunde institutos parecidos, cai em pegadinhas de banca, erra por distração no enunciado, etc.)

3. **O que estudar agora**: Liste os conceitos específicos que precisam ser revisados, com foco cirúrgico. Não diga "revise Direito Administrativo" — diga "revise a distinção entre X e Y, especialmente no que diz respeito a Z".

4. **Dica de prova**: Uma estratégia prática para não cair nesses erros na hora da prova.

Responda em português, de forma direta e técnica como um professor de cursinho. Máximo 500 palavras.`;

        try {
          const analysis = await callAiProvider(
            input.provider,
            input.apiKey,
            prompt,
            1024,
          );
          return { analysis };
        } catch (err: unknown) {
          throw new Error(
            `Falha ao chamar IA: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }),

    processText: protectedProcedure
      .input(
        z.object({
          text: z.string(),
          action: z.enum(["summarize", "improve", "explain", "autocomplete"]),
          apiKey: z.string().min(1),
          provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
        }),
      )
      .mutation(async ({ input }) => {
        let prompt = "";
        if (input.action === "summarize")
          prompt = `Resuma o seguinte texto de forma concisa e em português:\n\n${input.text}`;
        if (input.action === "improve")
          prompt = `Melhore a escrita do seguinte texto, corrigindo erros, tornando-o mais claro, coeso e em português:\n\n${input.text}`;
        if (input.action === "explain")
          prompt = `Explique o seguinte texto de forma muito simples, como se fosse para um iniciante, em português:\n\n${input.text}`;
        if (input.action === "autocomplete")
          prompt = `Continue o raciocínio do texto abaixo de forma natural, coerente e em português:\n\n${input.text}`;

        try {
          const result = await callAiProvider(
            input.provider,
            input.apiKey,
            prompt,
            2048,
          );
          return { result };
        } catch (err: unknown) {
          throw new Error(
            `Falha ao processar texto com IA: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }),

    generateFlashcardsFromText: protectedProcedure
      .input(
        z.object({
          text: z.string(),
          disciplineId: z.number(),
          topicId: z.number().optional(),
          noteId: z.number().optional(),
          apiKey: z.string().min(1),
          provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const prompt = `Você é um professor especialista. Leia o seguinte texto (resumo de estudos) e crie flashcards para os conceitos mais importantes.
Retorne APENAS um JSON contendo uma lista (array) de objetos. Cada objeto deve ter os campos "front" (pergunta direta, máx 2 linhas) e "back" (resposta clara, máx 3 linhas).
NÃO use markdown, NÃO escreva mais nada além do JSON válido. Exemplo: [{"front": "O que é X?", "back": "É Y."}]

Texto:
${input.text.substring(0, 8000)}`;

        try {
          const raw = await callAiProvider(
            input.provider,
            input.apiKey,
            prompt,
            4096,
          );
          const parsed = extractJSON(raw) as { front: string; back: string }[];
          if (!Array.isArray(parsed) || parsed.length === 0)
            throw new Error("Nenhum flashcard gerado.");

          let createdCount = 0;
          for (const card of parsed) {
            if (card.front && card.back) {
              await storage.createFlashcard({
                userId: ctx.user.id,
                disciplineId: input.disciplineId,
                topicId: input.topicId,
                noteId: input.noteId,
                front: card.front,
                back: card.back,
              });
              createdCount++;
            }
          }
          return { createdCount };
        } catch (err: unknown) {
          throw new Error(
            `Falha ao gerar flashcards: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }),
  }),

  v10: router({
    saveRecallRating: protectedProcedure
      .input(
        z.object({
          revisionId: z.number(),
          rating: z.union([
            z.literal(1),
            z.literal(2),
            z.literal(3),
            z.literal(4),
            z.literal(5),
          ]),
          freeRecallText: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.saveRevisionRecallRating(
          input.revisionId,
          ctx.user.id,
          input.rating,
          input.freeRecallText,
        );
        return { success: true };
      }),

    checkEarlyRevision: protectedProcedure
      .input(z.object({ topicId: z.number(), minDays: z.number().default(3) }))
      .query(async ({ ctx, input }) => {
        const lastDate = await storage.getLastRevisionDate(
          input.topicId,
          ctx.user.id,
        );
        if (!lastDate) return { tooEarly: false, daysSince: null };
        const daysSince = Math.floor(
          (Date.now() - new Date(lastDate).getTime()) / 86400000,
        );
        return { tooEarly: daysSince < input.minDays, daysSince };
      }),

    logEmotion: protectedProcedure
      .input(
        z.object({
          mood: z.union([
            z.literal(1),
            z.literal(2),
            z.literal(3),
            z.literal(4),
            z.literal(5),
          ]),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.logEmotion(ctx.user.id, input.mood);
        return { success: true };
      }),

    getEmotionCorrelation: protectedProcedure.query(async ({ ctx }) => {
      const settings = await storage.getUserSettings(ctx.user.id);
      const log = settings?.emotionLog ?? [];
      const sessions = settings?.studySessionLog ?? [];
      const correlations: Array<{
        mood: number;
        avgAccuracy: number;
        count: number;
      }> = [];
      for (let mood = 1; mood <= 5; mood++) {
        const moodDays = log
          .filter((e: any) => e.mood === mood)
          .map((e: any) => localDayFrom(e.date));
        const accs = sessions
          .filter((s: any) => moodDays.includes(s.date) && s.accuracy > 0)
          .map((s: any) => s.accuracy);
        if (accs.length > 0) {
          correlations.push({
            mood,
            avgAccuracy:
              Math.round(
                (accs.reduce((a: any, b: any) => a + b, 0) / accs.length) * 100,
              ) / 100,
            count: accs.length,
          });
        }
      }
      return correlations;
    }),

    logStudySession: protectedProcedure
      .input(
        z.object({
          hourStart: z.number().min(0).max(23),
          durationMin: z.number().min(1),
          accuracy: z.number().min(0).max(1),
          disciplineId: z.number().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.logStudySession(
          ctx.user.id,
          input.hourStart,
          input.durationMin,
          input.accuracy,
          input.disciplineId,
        );
        return { success: true };
      }),

    getPeakHours: protectedProcedure.query(async ({ ctx }) => {
      return getPeakHoursAnalysis(ctx.user.id);
    }),

    logStudyEnd: protectedProcedure
      .input(
        z.object({
          endHour: z.number().min(0).max(23),
          alertIssued: z.boolean(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.logStudyEndTime(
          ctx.user.id,
          input.endHour,
          input.alertIssued,
        );
        return { success: true };
      }),

    getDisciplineRebalance: protectedProcedure.query(async ({ ctx }) => {
      return getDisciplineRebalanceReport(ctx.user.id);
    }),

    getForgettingVelocity: protectedProcedure.query(async ({ ctx }) => {
      return getForgettingVelocityByDiscipline(ctx.user.id);
    }),

    checkMassStudy: protectedProcedure.query(async ({ ctx }) => {
      const db_topics = await storage.getTopicsByUser(ctx.user.id);
      const today = localDayISO();
      const todayTopics = db_topics.filter((t) => t.studyDate === today);
      const countByDiscipline: Record<number, number> = {};
      for (const t of todayTopics) {
        countByDiscipline[t.disciplineId] =
          (countByDiscipline[t.disciplineId] || 0) + 1;
      }
      const flagged = Object.entries(countByDiscipline)
        .filter(([_, count]) => count >= 4)
        .map(([id, count]) => ({ disciplineId: parseInt(id), count }));
      return { flagged };
    }),

    getPreExamStatus: protectedProcedure.query(async ({ ctx }) => {
      const settings = await storage.getUserSettings(ctx.user.id);
      const preExamDays = settings?.preExamDays ?? 7;
      const exams = [...(settings?.exams || [])];
      if (settings?.examDate)
        exams.push({
          id: "main",
          name: settings.examName || "Concurso",
          date: settings.examDate,
        });
      type ExamWithDays = {
        id: string;
        name: string;
        date: string;
        daysLeft: number;
      };
      const upcoming: ExamWithDays[] = exams
        .map((e) => ({
          ...e,
          // e.date é YYYY-MM-DD: new Date() lê como meia-noite UTC e na
          // véspera à noite o banner já dizia "É HOJE!".
          daysLeft: localDaysBetween(localDayISO(), e.date),
        }))
        .filter((e) => e.daysLeft >= 0 && e.daysLeft <= preExamDays)
        .sort((a, b) => a.daysLeft - b.daysLeft);
      return { active: upcoming.length > 0, exams: upcoming, preExamDays };
    }),

    updateV10Settings: protectedProcedure
      .input(
        z.object({
          attentionAlertMinutes: z.number().min(5).max(180).optional(),
          delayedFeedback: z.boolean().optional(),
          preExamDays: z.number().min(1).max(60).optional(),
          aiApiKey: z.string().optional(),
          aiProvider: z.enum(["gemini", "openai", "claude"]).optional(),
          autoBackupEnabled: z.boolean().optional(),
          autoBackupDir: z.string().optional(),
          profileImage: z.string().optional(),
          minimizeToTray: z.boolean().optional(),
          layoutMode: z.enum(["v2", "classic"]).optional(),
          uiMode: z.enum(["focused", "complete"]).optional(),
          /** v6.9.11 (B2/4.5): gabarito em bloco (padrão) ou imediato. */
          feedbackMode: z.enum(["block", "immediate"]).optional(),
          /** v6.9.11 (B5/4.8): régua da banca do simulado. */
          examRules: z
            .object({
              banca: z.enum(["cebraspe", "fgv", "cesgranrio", "outra"]),
              negativeMarking: z.boolean(),
              timePerQuestionSec: z.number().min(20).max(600),
              totalItems: z.number().min(1).max(500),
            })
            .optional(),
          baseDisciplineIds: z.array(z.number()).optional(),
          scheduler: z.enum(["classic", "fsrs"]).optional(),
          browserCaptureMode: z
            .enum(["manual", "assisted", "import"])
            .optional(),
          dailyReviewCap: z.number().min(0).max(500).optional(),
          /**
           * Limite diário EXPLÍCITO do aluno. Ausente/0/null = sem limite
           * (sem teto automático nem aprendido).
           */
          mentorDailyCap: z
            .number()
            .int()
            .min(0)
            .max(1000)
            .nullable()
            .optional(),
          /**
           * F2: sugestões do Mentor dentro da conversa (chat). Padrão ligado.
           * Sem esta linha o zod descarta a chave em silêncio e o interruptor
           * do Perfil mentiria: parecia salvo e voltava ligado ao recarregar.
           */
          mentorOpportunityDelivery: z.boolean().optional(),
          /**
           * Experimentos n=1 opt-in: o aluno liga/desliga no painel.
           * Sem esta linha o zod descartaria a escolha em silêncio.
           */
          mentorExperiments: z
            .array(
              z.object({
                experimentId: z.string().max(64),
                enabled: z.boolean(),
                enrolledAt: z.string().nullable().optional(),
                disabledAt: z.string().nullable().optional(),
              }),
            )
            .max(16)
            .optional(),
          /**
           * Fase 0: pausa do dono. ISO do fim (23h59 do dia local escolhido);
           * null = retomar. Sem esta linha o zod descarta a chave e o botão
           * "pausar" mentiria, como já aconteceu com o interruptor antigo.
           */
          mentorPausedUntil: z.string().nullable().optional(),
          /**
           * Silêncio noturno só se o aluno salvar um explicitamente;
           * ausente/null = sem silêncio (fala a qualquer hora).
           */
          mentorQuietWindow: z
            .object({
              startHour: z.number().int().min(0).max(23),
              endHour: z.number().int().min(0).max(23),
            })
            .nullable()
            .optional(),
          /**
           * Janelas só se o aluno salvar alguma; ausente/vazio = qualquer
           * hora, sem janela padrão.
           */
          mentorDeliveryWindows: z
            .array(
              z.object({
                hour: z.number().int().min(0).max(23),
                minute: z.number().int().min(0).max(59),
              }),
            )
            .max(3)
            .optional(),
          mentorIntentControls: z
            .record(
              z.string().max(64),
              z.object({
                mode: z.enum(["normal", "menos", "pausado"]),
                updatedAt: z.number().int().min(0),
                lessUntil: z.number().int().min(0).nullable().optional(),
              }),
            )
            .optional(),
          mentorWeeklyPlan: z
            .object({
              trigger: z.string().max(160),
              action: z.string().max(160),
              weekday: z.number().int().min(0).max(6),
              updatedAt: z.number().int().min(0),
            })
            .nullable()
            .optional(),
          retentionTarget: z.number().min(0.7).max(0.97).optional(),
          /**
           * Agenda negociável (A4/E2): premissas corrigidas, histórico das
           * correções e última decisão sobre proposta. É de
           * `settings.mentorAgendaState` que `buildMentorFullContext` lê
           * (shared/mentorContext.ts: MentorAgendaState); sem esta linha o
           * zod descartava o estado em silêncio e a premissa/decisão do
           * painel nunca persistia no servidor — só no espelho do aparelho.
           * Schema espelha o tipo compartilhado, com tetos de tamanho.
           */
          mentorAgendaState: z
            .object({
              version: z.literal(1),
              assumptions: z
                .array(
                  z.object({
                    id: z.string().max(64),
                    label: z.string().max(200),
                    value: z.number().finite(),
                    source: z.string().max(200),
                  }),
                )
                .max(32),
              history: z
                .array(
                  z.object({
                    assumptionId: z.string().max(64),
                    from: z.number().finite(),
                    to: z.number().finite(),
                    atIso: z.string().max(64),
                  }),
                )
                .max(100),
              lastDecision: z
                .object({
                  decision: z.enum(["aceito", "recusado", "ajustado"]),
                  decidedAtIso: z.string().max(64),
                  effectivePlan: z.object({
                    capacityMinutes: z.number().finite().min(0),
                    totalAllocatedMinutes: z.number().finite().min(0),
                    feasible: z.boolean(),
                    entries: z
                      .array(
                        z.object({
                          subject: z.string().max(200),
                          allocatedMinutes: z.number().finite().min(0),
                          requestedMinutes: z.number().finite().min(0),
                        }),
                      )
                      .max(64),
                    outsideWeek: z
                      .array(
                        z.object({
                          subject: z.string().max(200),
                          requestedMinutes: z.number().finite().min(0),
                          reason: z.string().max(500),
                        }),
                      )
                      .max(64),
                  }),
                  studentNote: z.string().max(1000).optional(),
                })
                .nullable(),
              decidedProposalKeys: z.array(z.string().max(200)).max(20),
              updatedAt: z.string().max(64),
            })
            .nullable()
            .optional(),
          /**
           * Rótulos de timing B1 (cedo/na_janela/tarde/nao_precisava) do
           * aluno, quando o aparelho sincronizar: é o que o ciclo do
           * servidor lê para a prematuridade histórica reordenar (nunca
           * calar). Sem sincronização, o servidor deriva só as entregas
           * reais sem rótulo — nenhum rótulo é inventado de feedback.
           */
          mentorTimingLabels: z
            .array(
              z.object({
                id: z.string().max(200),
                signalType: z.string().max(200),
                need: z.enum([
                  "dependencia",
                  "bloqueio",
                  "risco",
                  "oportunidade",
                ]),
                intensityBand: z.enum(["leve", "media", "forte"]),
                deliveredAt: z.number().finite().min(0),
                timingLabel: z
                  .enum(["cedo", "na_janela", "tarde", "nao_precisava"])
                  .nullable()
                  .optional(),
                contextKey: z.string().max(64).nullable().optional(),
              }),
            )
            .max(500)
            .optional(),
          activeExamId: z.string().optional(),
          /** v6.9.13: posição do leitor paginado por documento + seção. */
          readingPosition: z
            .record(z.string(), z.number().int().min(0))
            .optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await storage.updateUserSettings(
          ctx.user.id,
          input as Partial<import("./jsonStorage").UserSettings>,
        );
        return { success: true };
      }),
  }),

  mentor: mentorRouter,
  lab: labRouter,
  learning: learningRouter,

  history: router({
    get: protectedProcedure
      .input(
        z
          .object({
            disciplineId: z.number().optional(),
            search: z.string().optional(),
            type: z.enum(["revision", "test"]).optional(),
            completed: z.boolean().optional(),
            startDate: z.string().optional(),
            endDate: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const [revisions, topics, disciplines] = await Promise.all([
          storage.getRevisionsByUser(ctx.user.id),
          storage.getTopicsByUser(ctx.user.id),
          storage.getDisciplinesByUser(ctx.user.id),
        ]);

        let filtered = revisions;

        if (input?.completed !== undefined) {
          filtered = filtered.filter((r) => r.completed === input.completed);
        }
        if (input?.type) {
          filtered = filtered.filter((r) => r.type === input.type);
        }
        if (input?.startDate) {
          filtered = filtered.filter(
            (r) => r.scheduledDate >= input.startDate!,
          );
        }
        if (input?.endDate) {
          filtered = filtered.filter((r) => r.scheduledDate <= input.endDate!);
        }
        if (input?.disciplineId) {
          const discTopicIds = new Set(
            topics
              .filter((t) => t.disciplineId === input.disciplineId)
              .map((t) => t.id),
          );
          filtered = filtered.filter((r) => discTopicIds.has(r.topicId));
        }
        if (input?.search) {
          const q = input.search.toLowerCase();
          const matchingTopicIds = new Set(
            topics
              .filter((t) => t.name.toLowerCase().includes(q))
              .map((t) => t.id),
          );
          filtered = filtered.filter((r) => matchingTopicIds.has(r.topicId));
        }

        return {
          revisions: filtered,
          topics,
          disciplines,
        };
      }),
  }),

  export: router({
    getSchedule: protectedProcedure
      .input(
        z
          .object({
            disciplineId: z.number().optional(),
            startDate: z.string().optional(),
            endDate: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const [revisions, topics, disciplines] = await Promise.all([
          storage.getRevisionsByUser(ctx.user.id),
          storage.getTopicsByUser(ctx.user.id),
          storage.getDisciplinesByUser(ctx.user.id),
        ]);

        let filtered = revisions;

        if (input?.startDate) {
          filtered = filtered.filter(
            (r) => r.scheduledDate >= input.startDate!,
          );
        }
        if (input?.endDate) {
          filtered = filtered.filter((r) => r.scheduledDate <= input.endDate!);
        }
        if (input?.disciplineId) {
          const discTopicIds = new Set(
            topics
              .filter((t) => t.disciplineId === input.disciplineId)
              .map((t) => t.id),
          );
          filtered = filtered.filter((r) => discTopicIds.has(r.topicId));
        }

        const schedule = filtered
          .map((r) => {
            const topic = topics.find((t) => t.id === r.topicId);
            const discipline = disciplines.find(
              (d) => d.id === topic?.disciplineId,
            );
            return {
              date: r.scheduledDate,
              type: r.type,
              revisionNumber: r.revisionNumber,
              topicName: topic?.name ?? "—",
              disciplineName: discipline?.name ?? "—",
              completed: r.completed,
              ignored: r.ignored,
            };
          })
          .sort((a, b) => (a.date || "").localeCompare(b.date || ""));

        return { schedule };
      }),
  }),
});

export type AppRouter = typeof appRouter;
