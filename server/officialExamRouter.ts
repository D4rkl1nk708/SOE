import { protectedProcedure, router } from "./_core/trpc";
import { z } from "zod";
import {
  importOfficialExam,
  previewOfficialExam,
} from "./officialExamImportService";

const sourceInput = z.object({
  examText: z.string().max(2_000_000).optional(),
  examPdfBase64: z.string().max(35_000_000).optional(),
  answerKeyText: z.string().max(200_000).optional(),
  answerKeyPdfBase64: z.string().max(35_000_000).optional(),
  useAi: z.boolean().optional(),
});

export const officialExamRouter = router({
  /** Prévia sem gravar nada: contagens, anuladas, duplicadas e avisos. */
  preview: protectedProcedure
    .input(sourceInput)
    .mutation(async ({ ctx, input }) => {
      return previewOfficialExam(ctx.user.id, input);
    }),

  /** Grava a prova confirmada como simulado em andamento. */
  import: protectedProcedure
    .input(
      sourceInput.extend({
        name: z.string().min(1).max(200),
        banca: z.string().max(80).optional(),
        date: z.string().max(10).optional(),
        questions: z.array(z.record(z.string(), z.unknown())).max(400),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return importOfficialExam(ctx.user.id, input);
    }),
});
