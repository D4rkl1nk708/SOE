import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { evaluateSimulado } from "@shared/mockExamStats";
import { bancaPaceSeconds, summarizePace } from "@shared/examPace";
import { localDayISO } from "@shared/localDay";
import { isCorrectAnswer, makeBankRef } from "@shared/questionBank";
import { statementSignatureOf } from "@shared/officialExamImport";
import {
  acknowledgePendingAttempt,
  bankStatus,
  newBankAttemptId,
  queuePendingAttempt,
  drawBank,
  emptyFilter,
  isCertoErrado,
  normalizeName,
} from "@/components/question-bank/bankApi";

export type SimuladoMode = "multiple" | "cebraspe";

export type GeneratedQuestion = {
  submissionKey?: string;
  bankDisciplina?: string;
  bankAssunto?: string;
  id: string;
  number: number;
  disciplineId: number;
  disciplineName: string;
  /** Tópico do SOE (quando a prova veio de um tópico) — usado no histórico. */
  topicId?: number;
  topicName?: string;
  banca?: string;
  statement: string;
  alternatives: { letter: string; text: string }[];
  correctAnswer: string;
  explanation?: string;
  /** "base" = Base SOE própria; "bank" = caderno/Browser; "ai" = gerada. */
  source: "ai" | "bank" | "base";
  /** Questão da Base SOE: referência para recordAttempt source=base. */
  bankRef?: {
    bankVersion?: string;
    contentHash?: string;
    gabaritoHash?: string;
  };
  /** Assinatura do enunciado da base (dedupe entre fontes). */
  statementSignature?: string;
  /** Imagem no pacote da base (source=base), para exibir na prova. */
  imageName?: string;
};

type StartPayload = {
  title: string;
  mode: SimuladoMode;
  durationMinutes: number;
  sequence: {
    id: number;
    name: string;
    topicId?: number;
    topicName?: string;
  }[];
  blueprint: {
    disciplineId: number;
    disciplineName: string;
    count: number;
  }[];
  apiKey: string;
  provider: "gemini" | "openai" | "claude";
  excludeStatements: string[];
  excludeQuestionIds: string[];
};

export type SimuladoGenerationStatus =
  | "idle"
  | "generating"
  | "reviewing"
  | "ready"
  | "submitting"
  | "completed"
  | "error";

type SimuladoGenerationContextValue = {
  status: SimuladoGenerationStatus;
  progress: { current: number; total: number };
  questions: GeneratedQuestion[];
  blueprint: StartPayload["blueprint"];
  examId: number | null;
  meta: {
    title: string;
    mode: SimuladoMode;
    durationMinutes: number;
  } | null;
  error: string;
  reviewSummary: {
    quality: number;
    verdict: string;
    replaced: number;
    reviewed: boolean;
  } | null;
  start: (payload: StartPayload) => Promise<void>;
  submit: (
    answers: Record<string, string>,
    timings?: Record<string, { seconds: number; answeredAt?: string }>,
  ) => Promise<any | null>;
  reset: () => void;
  loadExam: (exam: any) => boolean;
};

const SimuladoGenerationContext =
  createContext<SimuladoGenerationContextValue | null>(null);

/** Nomes prováveis da disciplina na Base SOE a partir do nome no edital. */
function bankDisciplineCandidates(name: string): string[] {
  const normalized = normalizeName(name);
  const map: Record<string, string[]> = {
    "lingua portuguesa": ["Português"],
    portugues: ["Português"],
    "tecnologia da informacao": ["TI"],
    informatica: ["TI"],
    tecnologia: ["TI"],
    "lingua inglesa": ["Inglês"],
    ingles: ["Inglês"],
    "raciocinio logico": ["Raciocínio Lógico", "Matemática"],
    matematica: ["Matemática"],
    "direito administrativo": ["Direito Administrativo"],
    "direito constitucional": ["Direito Constitucional"],
  };
  return [...(map[normalized] ?? []), name];
}

function fingerprint(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

export function SimuladoGenerationProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const ownerId = trpc.auth.me.useQuery().data?.id;
  const generate = trpc.mentor.generateAdaptiveQuestion.useMutation();
  const createExam = trpc.mockExam.create.useMutation();
  const updateExam = trpc.mockExam.update.useMutation();
  const reviewSimulado = trpc.mentor.reviewSimulado.useMutation();
  const pendingWrites = useRef(0);
  const recordAttempt = trpc.study.recordAttempt.useMutation({
    onSettled: () => {
      if (--pendingWrites.current === 0)
        void invalidateStudyState(utils, "attempt");
    },
  });

  const [status, setStatus] = useState<SimuladoGenerationStatus>("idle");
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [questions, setQuestions] = useState<GeneratedQuestion[]>([]);
  const [blueprint, setBlueprint] = useState<StartPayload["blueprint"]>([]);
  const [examId, setExamId] = useState<number | null>(null);
  const [meta, setMeta] = useState<{
    title: string;
    mode: SimuladoMode;
    durationMinutes: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [reviewSummary, setReviewSummary] = useState<{
    quality: number;
    verdict: string;
    replaced: number;
    reviewed: boolean;
  } | null>(null);
  const runningRef = useRef(false);

  const start = useCallback(
    async (payload: StartPayload) => {
      if (runningRef.current) {
        toast.info("Já existe um simulado sendo gerado.");
        return;
      }
      runningRef.current = true;
      setStatus("generating");
      setError("");
      setQuestions([]);
      setBlueprint(payload.blueprint);
      setExamId(null);
      setReviewSummary(null);
      setMeta({
        title: payload.title,
        mode: payload.mode,
        durationMinutes: payload.durationMinutes,
      });
      setProgress({ current: 0, total: payload.sequence.length });

      try {
        const keys = payload.apiKey
          .split(/[\s,;]+/)
          .map((key) => key.trim())
          .filter(Boolean);
        const workerKeys = keys.slice(0, 4);
        const brainKey = keys[0] || workerKeys[0];
        const generated: GeneratedQuestion[] = new Array(
          payload.sequence.length,
        );
        const usedStatements = [...payload.excludeStatements];
        const usedIds = [...payload.excludeQuestionIds];
        let completed = 0;
        let failed = 0;

        // Fase 5: simulado adaptativo prefere a Base SOE (sorteio local,
        // zero LLM) antes de caderno/IA. Só o que a base não cobre vai
        // para generateAdaptiveQuestion; sem base instalada, drawBank
        // devolve vazio e o fluxo antigo segue intacto.
        const bankVersion = await bankStatus()
          .then((status) => status.version)
          .catch(() => undefined);
        for (let index = 0; index < payload.sequence.length; index++) {
          const discipline = payload.sequence[index];
          let filled = false;
          for (const candidateName of bankDisciplineCandidates(
            discipline.name,
          )) {
            try {
              const drawn = await drawBank(
                {
                  ...emptyFilter(),
                  disciplinas: [candidateName],
                  formatos: [
                    payload.mode === "cebraspe"
                      ? "certo_errado"
                      : "multipla_escolha",
                  ],
                },
                1,
                { excludeIds: usedIds },
              );
              const bankQuestion = drawn[0];
              if (!bankQuestion || !bankQuestion.gabarito) continue;
              const certoErrado = isCertoErrado(bankQuestion);
              if (payload.mode === "cebraspe" && !certoErrado) continue;
              if (payload.mode !== "cebraspe" && certoErrado) continue;
              generated[index] = {
                id: `base:${bankQuestion.id}`,
                number: index + 1,
                disciplineId: discipline.id,
                disciplineName: discipline.name,
                topicId: discipline.topicId,
                topicName: discipline.topicName,
                banca: bankQuestion.banca,
                bankDisciplina: bankQuestion.disciplina,
                bankAssunto: bankQuestion.assunto ?? undefined,
                statement: bankQuestion.textoApoio
                  ? `${bankQuestion.textoApoio}\n\n${bankQuestion.enunciado}`
                  : bankQuestion.enunciado,
                alternatives: certoErrado
                  ? [
                      { letter: "C", text: "Certo" },
                      { letter: "E", text: "Errado" },
                    ]
                  : bankQuestion.alternativas.map((alt) => ({
                      letter: alt.letra,
                      text: alt.texto,
                    })),
                // Gabarito em letra: na base C/E é "Certo"/"Errado" e os
                // consumidores legados comparam letra (B1).
                correctAnswer: certoErrado
                  ? isCorrectAnswer(bankQuestion, "C")
                    ? "C"
                    : "E"
                  : bankQuestion.gabarito,
                source: "base",
                imageName: bankQuestion.imagem ?? undefined,
                statementSignature: statementSignatureOf(
                  bankQuestion.enunciado,
                ),
                bankRef: makeBankRef(bankVersion, bankQuestion),
              };
              usedIds.push(`base:${bankQuestion.id}`, bankQuestion.id);
              usedStatements.push(bankQuestion.enunciado);
              completed++;
              filled = true;
              break;
            } catch {
              break; // base indisponível: cai para o fluxo de IA
            }
          }
          if (filled) {
            setProgress({ current: completed, total: payload.sequence.length });
          }
        }
        const remainingIndexes = payload.sequence
          .map((_, index) => index)
          .filter((index) => !generated[index]);
        if (remainingIndexes.length && !keys.length)
          throw new Error(
            "A Base SOE não cobriu todas as questões e nenhuma chave de IA está configurada para completar o simulado.",
          );

        const tryGenerate = async (
          key: string,
          index: number,
          discipline: { id: number; name: string },
        ) => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const candidate = await generate.mutateAsync({
              disciplineId: discipline.id,
              difficulty: "medium",
              sessionHistory: [],
              apiKey: key,
              provider:
                payload.provider === "claude" ? "gemini" : payload.provider,
              format: payload.mode,
              excludeQuestionIds: usedIds.slice(-250),
              excludeStatements: usedStatements.slice(-80),
            });
            const candidateFingerprint = fingerprint(candidate.statement || "");
            const repeated = usedStatements.some(
              (statement) => fingerprint(statement) === candidateFingerprint,
            );
            const minimumAlternatives = payload.mode === "cebraspe" ? 2 : 4;
            const hasValidAlternatives =
              Array.isArray(candidate.alternatives) &&
              candidate.alternatives.length >= minimumAlternatives;
            if (
              !repeated &&
              candidate.statement &&
              hasValidAlternatives &&
              candidate.correctAnswer
            ) {
              return candidate;
            }
          }
          return null;
        };

        const buildQuestion = (
          candidate: any,
          index: number,
          discipline: { id: number; name: string; topicId?: number },
        ): GeneratedQuestion => ({
          id: candidate.questionId || `q-${Date.now()}-${index}`,
          number: index + 1,
          disciplineId: discipline.id,
          disciplineName: candidate.disciplineName || discipline.name,
          topicId:
            Number(candidate.topicId) ||
            Number((discipline as { topicId?: number }).topicId) ||
            undefined,
          topicName: candidate.topicName,
          banca: candidate.banca,
          statement: candidate.statement,
          alternatives: candidate.alternatives || [],
          correctAnswer: candidate.correctAnswer || "",
          explanation: candidate.hint || undefined,
          source:
            candidate.questionId &&
            String(candidate.questionId).startsWith("base:")
              ? "base"
              : candidate.source === "bank"
                ? "bank"
                : "ai",
        });

        const chunks: number[][] = Array.from(
          { length: Math.max(1, workerKeys.length) },
          () => [],
        );
        remainingIndexes.forEach((index, position) => {
          chunks[position % chunks.length].push(index);
        });

        await Promise.all(
          chunks.map(async (indexes, workerIndex) => {
            const key = workerKeys[workerIndex];
            for (const index of indexes) {
              const discipline = payload.sequence[index];
              let candidate = null;
              let lastError: any = null;
              for (const candidateKey of [key, brainKey, ...workerKeys].filter(
                (value, position, list) => list.indexOf(value) === position,
              )) {
                try {
                  candidate = await tryGenerate(
                    candidateKey,
                    index,
                    discipline,
                  );
                  if (candidate) break;
                } catch (caught) {
                  lastError = caught;
                }
              }
              if (!candidate) {
                // Uma questão problemática não deve descartar a prova inteira.
                // Marca a falha, segue para as demais e entrega o que foi gerado.
                failed++;
                completed++;
                setProgress({
                  current: completed,
                  total: payload.sequence.length,
                });
                if (lastError)
                  console.warn(
                    `[Simulado] Questão ${index + 1} ignorada:`,
                    lastError?.message || lastError,
                  );
                continue;
              }
              generated[index] = buildQuestion(candidate, index, discipline);
              usedStatements.push(candidate.statement);
              if (candidate.questionId)
                usedIds.push(String(candidate.questionId));
              completed++;
              setProgress({
                current: completed,
                total: payload.sequence.length,
              });
            }
          }),
        );

        // O cérebro confere duplicatas entre workers e regenera com a chave
        // principal quando dois subagentes produzem o mesmo enunciado.
        const seen = new Set<string>();
        for (let index = 0; index < generated.length; index++) {
          const question = generated[index];
          if (!question) continue;
          const key = fingerprint(question.statement);
          if (!seen.has(key)) {
            seen.add(key);
            continue;
          }
          const discipline = payload.sequence[index];
          // Sem chave (prova toda da base) não há como regenerar: mantém a
          // questão e segue, em vez de derrubar o simulado inteiro.
          // Questão da base duplicada também fica: base não chama LLM (I5).
          if (!keys.length || question.source === "base") continue;
          const candidate = await tryGenerate(brainKey, index, discipline);
          if (!candidate || seen.has(fingerprint(candidate.statement))) {
            failed++;
            continue;
          }
          generated[index] = buildQuestion(candidate, index, discipline);
          seen.add(fingerprint(candidate.statement));
          usedStatements.push(candidate.statement);
        }

        setStatus("reviewing");
        setProgress({
          current: payload.sequence.length,
          total: payload.sequence.length,
        });
        let replaced = 0;
        // I5: questão da base NÃO passa por reviewSimulado/LLM — o gabarito
        // é oficial. Só questões de IA/caderno são revisadas; prova toda
        // da base não chama LLM nenhum nesta etapa.
        const reviewable = generated.filter(
          (question): question is GeneratedQuestion =>
            Boolean(question) && question.source !== "base",
        );
        let reviewSummaryValue = {
          quality: 0,
          verdict:
            reviewable.length === 0
              ? "Prova da Base SOE: gabarito oficial, sem revisão por IA."
              : "Revisão não executada",
          replaced: 0,
          reviewed: false,
        };
        if (reviewable.length > 0 && keys.length > 0) {
          try {
            const review = await reviewSimulado.mutateAsync({
              questions: reviewable.map((question) => ({
                number: question.number,
                disciplineName: question.disciplineName,
                topicName: question.topicName,
                statement: question.statement,
                correctAnswer: question.correctAnswer,
              })),
              apiKey: brainKey,
              provider:
                payload.provider === "claude" ? "gemini" : payload.provider,
            });
            for (const number of review.duplicateIndices) {
              const index = Number(number) - 1;
              if (index < 0 || index >= generated.length) continue;
              // Nunca substituir questão da base por geração de IA.
              if (generated[index]?.source === "base") continue;
              const discipline = payload.sequence[index];
              const candidate = await tryGenerate(brainKey, index, discipline);
              if (candidate) {
                generated[index] = buildQuestion(candidate, index, discipline);
                usedStatements.push(candidate.statement);
                replaced++;
              }
            }
            reviewSummaryValue = {
              quality: review.quality,
              verdict: review.verdict,
              replaced,
              reviewed: true,
            };
          } catch (reviewError: any) {
            reviewSummaryValue = {
              quality: 0,
              verdict: "Revisão indisponível; a prova foi mantida.",
              replaced: 0,
              reviewed: false,
            };
          }
        }
        setReviewSummary(reviewSummaryValue);

        const submissionKey = newBankAttemptId();
        const finalQuestions = generated
          .filter((question): question is GeneratedQuestion =>
            Boolean(question),
          )
          .map((q) => ({ ...q, submissionKey }));
        if (finalQuestions.length === 0)
          throw new Error(
            "Nenhuma questão válida foi gerada. Verifique a chave/cota da IA e tente novamente.",
          );

        const examName = `${payload.title.trim() || "Simulado SOE"} · ${new Date().toLocaleString(
          "pt-BR",
          {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          },
        )}`;
        const created = await createExam.mutateAsync({
          name: examName,
          date: localDayISO(),
          correct: 0,
          wrong: 0,
          blank: finalQuestions.length,
          totalQuestions: finalQuestions.length,
          questions: finalQuestions,
          answers: {},
          blueprint: payload.blueprint,
          status: "in_progress",
          mode: payload.mode,
          durationMinutes: payload.durationMinutes,
        });

        setQuestions(finalQuestions);
        setExamId(created.id);
        setStatus("ready");
        utils.mockExam.list.invalidate();
        toast.success("Simulado pronto!", {
          description: `${finalQuestions.length} questões geradas${failed ? ` (${failed} ignorada(s) por erro/formato)` : ""}${workerKeys.length > 1 ? ` com ${workerKeys.length} chaves em paralelo` : ""}${reviewSummaryValue.reviewed ? ` · revisão ${reviewSummaryValue.quality}/100` : ""}. Você pode continuar de onde estiver.`,
          duration: Infinity,
          action: {
            label: "Abrir prova",
            onClick: () => navigate("/simulado-inteligente"),
          },
        });
      } catch (caught: any) {
        const message = caught?.message || "Falha ao gerar o simulado.";
        setError(message);
        setStatus("error");
        toast.error(message);
      } finally {
        runningRef.current = false;
      }
    },
    [createExam, generate, navigate, utils.mockExam.list],
  );

  const submit = useCallback(
    async (
      answers: Record<string, string>,
      timings?: Record<string, { seconds: number; answeredAt?: string }>,
    ) => {
      if (!questions.length) return null;
      // evaluateSimulado compara letra crua: normaliza gabarito C/E
      // ("Certo"/"Errado" de provas salvas antigas) antes de pontuar.
      const evaluation = evaluateSimulado(
        questions.map((question) => ({
          ...question,
          correctAnswer: isCorrectAnswer(question, "C")
            ? "C"
            : isCorrectAnswer(question, "E")
              ? "E"
              : question.correctAnswer,
        })),
        answers,
      );
      // Item 4 (v6.9.4): entrega em branco NÃO é prova concluída. O chamador
      // recebe null e o simulado fica como está (não entra em média).
      if (evaluation.answered === 0) {
        setStatus("ready");
        return null;
      }
      setStatus("submitting");
      const correct = evaluation.correct;
      const wrong = evaluation.wrong;
      const perDiscipline = new Map<
        string,
        { total: number; correct: number }
      >();
      for (const question of questions) {
        const selected = answers[question.id];
        const isCorrect = isCorrectAnswer(question, selected);
        const item = perDiscipline.get(question.disciplineName) || {
          total: 0,
          correct: 0,
        };
        item.total++;
        if (selected && isCorrect) item.correct++;
        perDiscipline.set(question.disciplineName, item);
      }
      const blank = evaluation.blank;
      // v6.9.7 (item 4): relatório de ritmo calculado uma vez e persistido.
      const paceSeconds = bancaPaceSeconds(
        meta?.mode === "cebraspe" ? "CEBRASPE" : undefined,
      );
      const paceSummary = summarizePace(
        questions.map((question) => ({
          id: question.id,
          seconds: timings?.[question.id]?.seconds ?? 0,
          answeredAt: timings?.[question.id]?.answeredAt,
          answered: Boolean(answers[question.id]),
          correct: isCorrectAnswer(question, answers[question.id]),
          disciplineName: question.disciplineName,
          topicName: question.topicName,
        })),
        paceSeconds,
        questions.length,
      );
      const result = {
        correct,
        wrong,
        blank,
        // CEBRASPE: nota líquida = acertos - erros (branco vale 0).
        netScore: evaluation.netScore,
        netIfWrongWereBlank: evaluation.netIfWrongWereBlank,
        betterBlankCount: evaluation.betterBlankCount,
        answered: evaluation.answered,
        accuracy: evaluation.accuracy,
        perDiscipline: [...perDiscipline.entries()].map(([name, value]) => ({
          name,
          ...value,
          accuracy: Math.round((value.correct / value.total) * 100),
        })),
        pace: paceSummary,
      };
      if (examId) {
        try {
          await updateExam.mutateAsync({
            id: examId,
            correct,
            wrong,
            blank,
            totalQuestions: questions.length,
            answers,
            answerTimings: timings ?? {},
            pace: paceSeconds,
            paceReport: paceSummary,
            status: "completed",
            completedAt: new Date().toISOString(),
          });
          utils.mockExam.list.invalidate();
        } catch (caught: any) {
          toast.error(
            `Falha ao salvar a prova. Tente entregar novamente. ${caught.message}`,
          );
          setStatus("ready");
          return null;
        }
      }

      // A chave viaja com a prova. Reabrir, sincronizar e reenviar a mesma
      // entrega não pode aplicar de novo os efeitos de uma resposta.
      let failures = 0;
      const submittedAt = new Date().toISOString();
      const session = questions[0]?.submissionKey ?? `base-simulado-${examId}`;
      const entries = questions.flatMap((question, index) => {
        const choice = answers[question.id];
        if (!choice) return [];
        const base =
          question.source === "base" || question.id.startsWith("base:");
        const attemptId = `${session}-item-${index}`;
        const payload = {
          attemptId,
          answeredAt: submittedAt,
          topicId: question.topicId ?? null,
          disciplineId: question.disciplineId,
          questionId:
            base && !question.id.startsWith("base:")
              ? "base:" + question.id
              : question.id,
          answered: true,
          correct: isCorrectAnswer(question, choice),
          confidence: null,
          confidencePhase: null,
          banca: question.banca,
          chosenAnswer: choice,
          context: "simulado" as const,
          studyMode: "simulado" as const,
          bankSessionId: session,
          seconds: Math.min(
            86400,
            Math.max(0, timings?.[question.id]?.seconds ?? 0),
          ),
          statementSignature: question.statementSignature,
          statementSnippet: question.statement.slice(0, 600),
          source: base ? ("base" as const) : ("simulado" as const),
          ...(base
            ? {
                bankDisciplina:
                  question.bankDisciplina ?? question.disciplineName,
                bankAssunto: question.bankAssunto ?? question.topicName,
                bankAnswer: {
                  statement: question.statement,
                  alternatives: question.alternatives,
                  correctAnswer: question.correctAnswer,
                  imageName: question.imageName,
                },
                bankRef:
                  question.bankRef?.contentHash && question.bankRef.bankVersion
                    ? {
                        ...question.bankRef,
                        contentHash: question.bankRef.contentHash,
                        bankVersion: question.bankRef.bankVersion,
                      }
                    : undefined,
              }
            : {}),
        };
        let queued = false;
        if (ownerId) {
          try {
            queuePendingAttempt({ ...payload, _fixedMapping: true }, ownerId);
            queued = true;
          } catch {
            /* Sem espaço local, ainda tentamos confirmar no armazenamento. */
          }
        }
        return [{ payload, queued }];
      });
      pendingWrites.current += entries.length;
      for (const { payload, queued } of entries) {
        try {
          await recordAttempt.mutateAsync(payload);
          if (queued && ownerId)
            acknowledgePendingAttempt(payload.attemptId, ownerId);
        } catch {
          failures++;
        }
      }
      if (failures)
        toast.warning(
          `Prova salva. ${failures} resposta(s) sem confirmação no Histórico. Confira as pendências.`,
        );
      setStatus("completed");
      return result;
    },
    [examId, meta?.mode, questions, recordAttempt, updateExam, utils, ownerId],
  );

  const loadExam = useCallback((exam: any) => {
    if (!exam || !Array.isArray(exam.questions) || exam.questions.length === 0)
      return false;
    setQuestions(
      exam.questions.map((question: any) => ({
        ...question,
        source:
          question.source === "base" ||
          String(question.id ?? "").startsWith("base:")
            ? "base"
            : question.source === "bank"
              ? "bank"
              : "ai",
      })),
    );
    setBlueprint(exam.blueprint || []);
    setExamId(Number(exam.id));
    setMeta({
      title: exam.name || "Simulado",
      mode: exam.mode === "cebraspe" ? "cebraspe" : "multiple",
      durationMinutes: Number(exam.durationMinutes) || 20,
    });
    setStatus("ready");
    setError("");
    return true;
  }, []);

  const reset = useCallback(() => {
    setStatus("idle");
    setProgress({ current: 0, total: 0 });
    setQuestions([]);
    setBlueprint([]);
    setExamId(null);
    setMeta(null);
    setError("");
    setReviewSummary(null);
    runningRef.current = false;
  }, []);

  return (
    <SimuladoGenerationContext.Provider
      value={{
        status,
        progress,
        questions,
        blueprint,
        examId,
        meta,
        error,
        reviewSummary,
        start,
        submit,
        reset,
        loadExam,
      }}
    >
      {children}
    </SimuladoGenerationContext.Provider>
  );
}

export function useSimuladoGeneration() {
  const context = useContext(SimuladoGenerationContext);
  if (!context) {
    throw new Error(
      "useSimuladoGeneration deve ser usado dentro de SimuladoGenerationProvider",
    );
  }
  return context;
}
