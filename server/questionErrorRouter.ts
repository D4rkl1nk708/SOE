import { protectedProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as storage from "./jsonStorage";
import { callAiProvider } from "./aiProviders";
import { extractJSON } from "./mentorRouter";

export const questionErrorRouter = router({
  save: protectedProcedure
    .input(
      z.object({
        // Ausente/0 = sem tópico/disciplina mapeados no edital: o erro
        // da base entra no caderno mesmo assim (fallback bankDisciplina/
        // bankAssunto), em vez de sumir até existir mapeamento.
        topicId: z.number().optional(),
        disciplineId: z.number().optional(),
        questionId: z.string().optional(),
        banca: z.string().optional(),
        year: z.number().optional(),
        contest: z.string().optional(),
        statement: z.string().min(1),
        alternatives: z.array(
          z.object({ letter: z.string(), text: z.string() }),
        ),
        userAnswer: z.string().optional(),
        correctAnswer: z.string().optional(),
        errorOrigin: z
          .enum(["attention", "forgetting", "theory", "trap"])
          .optional(),
        /** v6.9.11 (B3/4.6): frase do aluno com ≥15 caracteres. */
        explanation: z.string().max(2000).optional(),
        resolution: z.string().max(20000).optional(),
        distractorRationale: z.string().max(20000).optional(),
        /** v6.9.11 (B6/4.10): causa em 1 toque. */
        cause: z
          .enum(["conceito", "literalidade", "leitura", "desatencao", "banca", "tempo", "chute"])
          .optional(),
        /** Confiança pré-gabarito e distrator escolhido (erro seguro fura a fila). */
        confidence: z.enum(["chute", "acho", "certeza"]).nullable().optional(),
        confidencePhase: z
          .enum(["before_result", "after_result"])
          .nullable()
          .optional(),
        chosenDistractor: z.string().max(2).nullable().optional(),
        errorInterventions: z
          .array(
            z.object({
              kind: z.enum(["dica", "exemplo", "por_que_errei"]),
              at: z.string(),
            }),
          )
          .max(50)
          .optional(),
        /** Origem: base própria grava snapshot completo no caderno. */
        source: z.enum(["manual", "browser", "mined", "base"]).optional(),
        bankRef: z
          .object({
            bankVersion: z.string().min(1).max(64),
            contentHash: z.string().min(1).max(128),
            gabaritoHash: z.string().min(1).max(128).optional(),
          })
          .optional(),
        supportText: z.string().max(30000).optional(),
        imageName: z.string().max(256).optional(),
        statementSignature: z.string().max(256).optional(),
        /** Disciplina/assunto da base (fallback sem mapeamento). */
        bankDisciplina: z.string().max(200).optional(),
        bankAssunto: z.string().max(200).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.saveQuestionError({
        ...input,
        topicId: input.topicId ?? 0,
        disciplineId: input.disciplineId ?? 0,
        userId: ctx.user.id,
      });
    }),

  /** Registra o uso de uma intervenção de 1 toque neste erro. */
  recordIntervention: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        kind: z.enum(["dica", "exemplo", "por_que_errei"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.recordQuestionErrorIntervention(
        ctx.user.id,
        input.id,
        input.kind,
      );
    }),

  /** v6.9.11 (B6/4.10): classifica a causa do erro em 1 toque. */
  setCause: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        cause: z.enum([
          "conceito",
          "literalidade",
          "leitura",
          "desatencao",
          "banca",
          "tempo",
          "chute",
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.setQuestionErrorCause(ctx.user.id, input.id, input.cause);
    }),

  /** Caderno vivo: estado (pendente/revisado/superado) e re-teste do erro. */
  setReviewState: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        action: z.enum([
          "pendente",
          "revisado",
          "superado",
          "acertei",
          "errei",
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return storage.setQuestionErrorReviewState(
        ctx.user.id,
        input.id,
        input.action,
      );
    }),

  /** v6.9.11 (B6/4.10): distribuição de causas por disciplina. */
  causes: protectedProcedure.query(async ({ ctx }) => {
    return storage.getErrorCauseSummary(ctx.user.id);
  }),

  list: protectedProcedure
    .input(
      z
        .object({
          topicId: z.number().optional(),
          disciplineId: z.number().optional(),
          disciplineName: z.string().max(200).optional(),
          includeSummary: z.boolean().optional(),
          includeBankIds: z.boolean().optional(),
          disciplineKey: z.string().max(512).optional(),
          topicKey: z.string().max(1024).optional(),
          errorOrigin: z
            .enum(["attention", "forgetting", "theory", "trap"])
            .optional(),
          ids: z.array(z.number().int().positive()).max(200).optional(),
          cause: z
            .enum([
              "conceito",
              "literalidade",
              "leitura",
              "desatencao",
              "banca",
              "tempo",
              "chute",
            ])
            .optional(),
          limit: z.number().min(1).max(200).optional(),
          offset: z.number().min(0).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      return storage.getQuestionErrorsByUser(ctx.user.id, input ?? {});
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await storage.deleteQuestionError(input.id, ctx.user.id);
      return { success: true };
    }),

  analyze: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const {
        items: [e],
      } = await storage.getQuestionErrorsByUser(ctx.user.id, {
        ids: [input.id],
        limit: 1,
      });
      if (!e) throw new Error("Questão não encontrada.");

      const chosenText =
        e.alternatives?.find((a: any) => a.letter === e.userAnswer)?.text || "";
      const correctText =
        e.alternatives?.find((a: any) => a.letter === e.correctAnswer)?.text ||
        "";

      const prompt = `Você é um professor especialista em concursos públicos brasileiros.

Analise a questão abaixo que o aluno errou e faça um diagnóstico cirúrgico e objetivo.

--- Questão ${e.questionId || ""} (${e.banca || ""} ${e.year || ""}) ---
${e.statement}

${e.alternatives?.map((a: any) => `${a.letter}) ${a.text}`).join("\n")}

${e.userAnswer ? `Aluno marcou: ${e.userAnswer}${chosenText ? ` — "${chosenText}"` : ""}` : ""}
${e.correctAnswer ? `Gabarito: ${e.correctAnswer}${correctText ? ` — "${correctText}"` : ""}` : ""}
${e.errorOrigin ? `Tipo do erro classificado: ${e.errorOrigin}` : ""}

Com base na questão acima, responda de forma direta e técnica, sempre na tarefa, no processo e no próximo passo. Sem elogio à pessoa, sem apelido e sem culpa. Entregar só a letra não ensina: o porquê do distrator é obrigatório.

1. **Na tarefa**: Explique EXATAMENTE por que a alternativa correta é a correta e por que a marcada está errada. Use os próprios textos das alternativas — não fale de forma genérica.

2. **No processo**: Qual é o ponto de lei, doutrina ou jurisprudência que decide entre as opções? Enuncie a regra que separa a marcada da correta.

3. **Próximo passo**: Uma distinção-chave aplicável e a instrução de resolver uma questão variante do mesmo tema sem ajuda.

Responda em português, máximo 300 palavras. Sem introduções — vá direto ao diagnóstico.`;

      try {
        const analysisText = await callAiProvider(
          input.provider,
          input.apiKey,
          prompt,
          1024,
        );
        if (!analysisText) throw new Error("Resposta vazia da IA.");
        await storage.saveQuestionErrorAnalysis(
          input.id,
          ctx.user.id,
          analysisText,
        );
        return { analysis: analysisText };
      } catch (err: unknown) {
        throw new Error(
          `Falha ao chamar IA: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),

  revisionTip: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const {
        items: [e],
      } = await storage.getQuestionErrorsByUser(ctx.user.id, {
        ids: [input.id],
        limit: 1,
      });
      if (!e) throw new Error("Questão não encontrada.");

      const correctText =
        e.alternatives?.find((a: any) => a.letter === e.correctAnswer)?.text ||
        "";

      const prompt = `Você é um professor de concursos públicos. Com base na questão abaixo que o aluno errou, escreva uma DICA DE REVISÃO curta e memorável.

Questão: ${e.statement}
Gabarito correto: ${e.correctAnswer}${correctText ? ` — "${correctText}"` : ""}
${e.errorOrigin ? `Tipo do erro: ${e.errorOrigin}` : ""}

Escreva uma dica de revisão com exatamente este formato:
    - 1 linha de título em negrito com o conceito-chave
    - A regra ou distinção fundamental de forma direta, seguida de uma pergunta de recuperação para o aluno responder sem consultar
    - 1 linha de próximo passo: que tipo de questão variante resolver sem ajuda

    Sem elogio à pessoa, sem apelido, sem culpa e sem emoji. Resumo pronto não substitui a recuperação: termine com a pergunta, não com a resposta dela. Sem introdução. Vá direto ao ponto.`;

      try {
        const tip = await callAiProvider(
          input.provider,
          input.apiKey,
          prompt,
          2048,
        );
        if (!tip) throw new Error("Resposta vazia da IA.");
        await storage.saveQuestionErrorRevisionTip(input.id, ctx.user.id, tip);
        return { tip };
      } catch (err: unknown) {
        throw new Error(
          `Falha ao chamar IA: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),

  similarQuestions: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const {
        items: [e],
      } = await storage.getQuestionErrorsByUser(ctx.user.id, {
        ids: [input.id],
        limit: 1,
      });
      if (!e) throw new Error("Questão não encontrada.");

      const prompt = `Você é um professor de concursos públicos. Com base na questão abaixo, sugira 3 questões variantes (mesmo conceito, enunciado diferente) para o aluno resolver SEM ajuda depois do erro. Não inclua gabarito nem explicação das variantes: elas são o reteste sem IA.

Questão original (${e.banca || "banca"} ${e.year || ""}):
${e.statement}
Gabarito: ${e.correctAnswer}
${e.errorOrigin ? `Tipo do erro: ${e.errorOrigin}` : ""}

Retorne EXATAMENTE neste formato (sem introdução, sem comentários extras):

**Questão 1**
Banca: [nome da banca]
Tema: [tema específico cobrado]
O que buscar no Browser: [termo de busca exato para encontrar no Browser]
Por que praticar: [1 linha explicando o que essa questão vai reforçar]

**Questão 2**
Banca: [nome da banca]
Tema: [tema específico cobrado]
O que buscar no Browser: [termo de busca exato]
Por que praticar: [1 linha]

**Questão 3**
Banca: [nome da banca]
Tema: [tema específico cobrado]
O que buscar no Browser: [termo de busca exato]
Por que praticar: [1 linha]`;

      try {
        const similar = await callAiProvider(
          input.provider,
          input.apiKey,
          prompt,
          2048,
        );
        if (!similar) throw new Error("Resposta vazia da IA.");
        await storage.saveQuestionErrorSimilarQuestions(
          input.id,
          ctx.user.id,
          similar,
        );
        return { similar };
      } catch (err: unknown) {
        throw new Error(
          `Falha ao chamar IA: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),

  generateFlashcard: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        apiKey: z.string().min(1),
        provider: z.enum(["gemini", "openai", "claude"]).default("gemini"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const {
        items: [e],
      } = await storage.getQuestionErrorsByUser(ctx.user.id, {
        ids: [input.id],
        limit: 1,
      });
      if (!e) throw new Error("Questão não encontrada.");

      const correctText =
        e.alternatives?.find((a: any) => a.letter === e.correctAnswer)?.text ||
        "";

      const prompt = `Você é um professor de concursos públicos. Com base na questão abaixo que o aluno errou, crie UM flashcard para memorização.

Questão: ${e.statement}
Gabarito: ${e.correctAnswer}${correctText ? ` — "${correctText}"` : ""}

Retorne APENAS um JSON válido, sem markdown, sem explicação, exatamente assim:
{"front": "pergunta direta e objetiva que testa o conceito cobrado (máx 2 linhas)", "back": "resposta clara e completa com a regra ou distinção fundamental (máx 3 linhas)"}`;

      try {
        const raw = await callAiProvider(
          input.provider,
          input.apiKey,
          prompt,
          512,
        );
        if (!raw) throw new Error("Resposta vazia da IA.");
        let parsed;
        try {
          parsed = extractJSON(raw) as { front: string; back: string };
        } catch (parseErr: unknown) {
          console.error(
            "JSON parsing failed for flashcard:",
            (parseErr as any).message,
          );
          console.error("Raw AI response:", raw);
          throw new Error(
            `Falha ao processar flashcard da IA: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}. Resposta crua: ${raw.substring(0, 100)}...`,
          );
        }
        if (!parsed.front || !parsed.back)
          throw new Error("Flashcard inválido gerado pela IA.");

        await storage.createFlashcard({
          userId: ctx.user.id,
          disciplineId: e.disciplineId,
          topicId: e.topicId || undefined,
          sourceErrorId: e.id,
          front: parsed.front,
          back: parsed.back,
        });
        await storage.markQuestionErrorFlashcardGenerated(
          input.id,
          ctx.user.id,
        );
        return { front: parsed.front, back: parsed.back };
      } catch (err: unknown) {
        throw new Error(
          `Falha ao gerar flashcard: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),
});
