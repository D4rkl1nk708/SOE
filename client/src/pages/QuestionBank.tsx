import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  BarChart3,
  Database,
  Download,
  FolderOpen,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronLeft,
  Flag,
  Save,
  Search,
  Shuffle,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Card, PageTitle, SectionLabel } from "@/components/apple";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { toast } from "sonner";
import {
  gabaritoChangedSince,
  normalizeBankText,
  gabaritoHashOf,
  isCorrectAnswer,
  makeBankRef,
} from "@shared/questionBank";
import { localDayISO } from "@shared/localDay";
import { statementSignatureOf } from "@shared/officialExamImport";
import {
  appendLocalAttempt,
  bankLabel,
  bankStatus,
  checkBankUpdate,
  acknowledgePendingAttempt,
  newBankAttemptId,
  distinctFacetValues,
  drawBank,
  emptyFilter,
  facet,
  facetsBank,
  fetchDownloadSize,
  getBankQuestion,
  importBankFile,
  importBankUrl,
  isCertoErrado,
  loadAllBankQuestions,
  mapQuestionToTopic,
  mergeBaseAttempts,
  pendingAttemptsAsLocal,
  queryBank,
  queuePendingAttempt,
  queuePendingReview,
  readLocalAttempts,
  readPendingAttempts,
  readPendingReviews,
  rollbackBank,
  writePendingReviewsAfterFlush,
  type BankFacets,
  type BankFilterState,
  type BankQuestion,
  type BankStatus,
  type BankUpdateInfo,
  type BankUserState,
  type LocalBaseAttempt,
} from "@/components/question-bank/bankApi";
import {
  BANK_FOCUS_CLS,
  BankQuestionCard,
  scrollQuestionBankToTop,
  type AnswerResult,
} from "@/components/question-bank/QuestionRunner";
import {
  QUESTION_REPORTS_CHANGED_EVENT,
  clearQuestionReports,
  downloadQuestionReports,
  readQuestionReports,
  type QuestionReport,
} from "@/components/question-bank/questionReports";
import {
  BankSimulado,
  type BankMockResult,
} from "@/components/question-bank/BankSimulado";

const PAGE_SIZE = 50;
const MANIFEST_URL_KEY = "soe-bank-manifest-url";
const PACKAGE_URL_KEY = "soe-bank-package-url";
const SESSION_KEY = "soe-bank-train-session";
const MOCK_DRAFT_KEY = "soe-bank-mock-draft";

type SavedTrainSession = {
  ids: string[];
  index: number;
  kind: "treino" | "revisao" | "avulsa" | "caderno";
  score: { correct: number; answered: number };
  answeredCurrentId?: string | null;
  skippedIds?: string[];
  /** Respostas já registradas na sessão (revisitar não duplica). */
  results?: Record<string, { chosen: string; correct: boolean }>;
};

export function readSavedTrainSession(): SavedTrainSession | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
    if (
      raw &&
      Array.isArray(raw.ids) &&
      raw.ids.length > 0 &&
      Number.isInteger(raw.index) &&
      raw.index >= 0 &&
      raw.index < raw.ids.length
    )
      return raw as SavedTrainSession;
  } catch {
    /* sessão corrompida não trava a aba */
  }
  return null;
}

export function readMockDraftSummary(): {
  total: number;
  answered: number;
} | null {
  try {
    const raw = JSON.parse(localStorage.getItem(MOCK_DRAFT_KEY) ?? "null");
    if (
      raw?.exam?.length &&
      raw.submissionId &&
      raw.startedAt &&
      !raw.submission
    )
      return {
        total: raw.exam.length,
        answered: Object.keys(raw.answers ?? {}).length,
      };
  } catch {
    /* rascunho corrompido não trava a aba */
  }
  return null;
}

type Tab = "explorar" | "simulado" | "favoritas" | "revisao" | "estatisticas";

const inputCls =
  "h-11 w-full rounded-[9px] border border-border bg-card px-2.5 text-[12.5px] text-foreground outline-none focus:border-primary md:h-9";
const labelCls = "text-[11px] font-medium text-muted-foreground";

function initialFilterFromUrl(): {
  filter: BankFilterState;
  n: number;
  auto: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const filter = emptyFilter();
  const disciplina = params.get("disciplina");
  const assunto = params.get("assunto");
  const banca = params.get("banca");
  const formato = params.get("formato");
  if (disciplina) filter.disciplinas = disciplina.split(",").filter(Boolean);
  if (assunto) filter.assuntos = assunto.split(",").filter(Boolean);
  if (banca) filter.bancas = banca.split(",").filter(Boolean);
  if (formato) filter.formatos = formato.split(",").filter(Boolean);
  const anoMin = Number(params.get("anoMin"));
  const anoMax = Number(params.get("anoMax"));
  if (anoMin) filter.anoMin = anoMin;
  if (anoMax) filter.anoMax = anoMax;
  // Status vindo da rota do Mentor ("manda as erradas de português"):
  // só valores conhecidos entram; o resto fica no padrão "todas".
  const status = params.get("status");
  if (
    status === "erradas" ||
    status === "nao_respondidas" ||
    status === "favoritas" ||
    status === "respondidas"
  ) {
    filter.status = status;
  }
  return {
    filter,
    n: Math.min(100, Math.max(1, Number(params.get("n")) || 10)),
    auto: params.get("auto") === "1",
  };
}

function normalizeIdList(raw: any): string[] {
  const items = raw?.items ?? raw?.bookmarks ?? raw ?? [];
  if (!Array.isArray(items)) return [];
  return items
    .map((item: any) =>
      typeof item === "string"
        ? item
        : String(item?.questionId ?? item?.qid ?? item?.id ?? ""),
    )
    .map((id: string) => id.replace(/^base:/, ""))
    .filter(Boolean);
}

export default function QuestionBank() {
  const [initial] = useState(initialFilterFromUrl);
  const [tab, setTab] = useState<Tab>("explorar");
  const [status, setStatus] = useState<BankStatus | null>(null);
  const [filter, setFilter] = useState<BankFilterState>(initial.filter);
  const [facets, setFacets] = useState<BankFacets>({});
  const [page, setPage] = useState(0);
  const [list, setList] = useState<{ total: number; items: BankQuestion[] }>({
    total: 0,
    items: [],
  });
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listRetry, setListRetry] = useState(0);
  const [reports, setReports] = useState<QuestionReport[]>(() =>
    readQuestionReports(),
  );
  const [confirmClearReports, setConfirmClearReports] = useState(false);
  const [confirmDeleteSetId, setConfirmDeleteSetId] = useState<number | null>(
    null,
  );
  const [trainCount, setTrainCount] = useState(initial.n);
  const [onlyNew, setOnlyNew] = useState(false);
  const [queue, setQueue] = useState<BankQuestion[] | null>(null);
  const [queueIndex, setQueueIndex] = useState(0);
  const [queueKind, setQueueKind] = useState<
    "treino" | "revisao" | "avulsa" | "caderno"
  >("treino");
  const [loadedQuestions, setLoadedQuestions] = useState<BankQuestion[]>([]);
  const [setName, setSetName] = useState("");
  const [savingSet, setSavingSet] = useState(false);
  const [sessionScore, setSessionScore] = useState({ correct: 0, answered: 0 });
  const [localAttempts, setLocalAttempts] = useState<LocalBaseAttempt[]>(() =>
    readLocalAttempts(),
  );
  // I4: fila pendente local (sem tópico/falha de registro) em estado para
  // fundir com o servidor sem sumir quando listBaseAttempts responde.
  const [pendingAttempts, setPendingAttempts] = useState<Record<string, any>[]>(
    () => readPendingAttempts(),
  );
  const refreshPendingAttempts = useCallback(() => {
    setPendingAttempts(readPendingAttempts());
  }, []);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [savedSession, setSavedSession] = useState<SavedTrainSession | null>(
    () => readSavedTrainSession(),
  );
  const [mockDraft, setMockDraft] = useState(readMockDraftSummary);
  const [answeredCurrentId, setAnsweredCurrentId] = useState<string | null>(
    null,
  );
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [mapOpen, setMapOpen] = useState(false);
  const [sessionResults, setSessionResults] = useState<
    Record<string, { chosen: string; correct: boolean }>
  >({});
  const [historyByQuestion, setHistoryByQuestion] = useState<
    Record<
      string,
      {
        at: string;
        correct: boolean;
        chosenAnswer?: string;
        gabaritoCorrigido?: boolean;
      }[]
    >
  >({});
  const autoStarted = useRef(false);

  const utils = trpc.useUtils();
  const topicsQuery = trpc.topic.list.useQuery({});
  const disciplines = useMemo(
    () =>
      (topicsQuery.data?.disciplines ?? []) as { id: number; name: string }[],
    [topicsQuery.data],
  );
  const topics = useMemo(
    () =>
      (topicsQuery.data?.topics ?? []) as {
        id: number;
        disciplineId: number;
        name: string;
      }[],
    [topicsQuery.data],
  );

  // Procedimentos da frente D (favoritos/revisão): via any para a UI não
  // quebrar enquanto eles não pousam; erro = seção vazia, sem travar a aba.
  const studyAny = trpc.study as any;
  const bookmarksQuery = studyAny.listQuestionBookmarks.useQuery(undefined, {
    retry: false,
  });
  const reviewDueQuery = studyAny.listQuestionReviewDue.useQuery(undefined, {
    retry: false,
  });
  const errorsQuery = trpc.questionError.list.useQuery({ limit: 200 });
  // I4: fonte primária de status/histórico/estatísticas. Procedure da
  // frente G3 (server+local): tentativas source=base do usuário. Sem
  // sondagem de nomes alternativos — se falhar (offline/build antigo),
  // o log local assume como fallback.
  const baseAttemptsQuery = studyAny.listBaseAttempts.useQuery(undefined, {
    retry: false,
  });
  // Assinaturas respondidas em qualquer fonte: "só inéditas" exclui
  // também o respondido via Browser quando a assinatura casa.
  const answeredSignaturesQuery = studyAny.listAnsweredSignatures.useQuery(
    undefined,
    { retry: false },
  );
  // I3: cadernos próprios (save/list/delete confirmados no studyRouter).
  const questionSetsQuery = studyAny.listQuestionSets.useQuery(undefined, {
    retry: false,
  });

  const explainBankError = trpc.study.explainBankError.useMutation();
  const recordAttempt = trpc.study.recordAttempt.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "attempt");
    },
  });
  const saveError = trpc.questionError.save.useMutation();
  const createMock = trpc.mockExam.create.useMutation();

  // Lista local de questões reportadas (sem servidor): o runner grava e
  // avisa por evento; aqui ela é exportável em JSON.
  useEffect(() => {
    const refresh = () => setReports(readQuestionReports());
    window.addEventListener(QUESTION_REPORTS_CHANGED_EVENT, refresh);
    return () =>
      window.removeEventListener(QUESTION_REPORTS_CHANGED_EVENT, refresh);
  }, []);

  const refreshStatus = useCallback(async (retryBundledInstall = false) => {
    if (retryBundledInstall) setStatus(null);
    try {
      setStatus(await bankStatus({ retryBundledInstall }));
    } catch {
      setStatus({ installed: false, hasRollback: false });
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (bookmarksQuery.data) {
      setFavoriteIds(new Set(normalizeIdList(bookmarksQuery.data)));
    }
  }, [bookmarksQuery.data]);

  const questionById = useMemo(
    () => new Map(loadedQuestions.map((q) => [q.id, q])),
    [loadedQuestions],
  );

  // Tentativas do servidor (primárias). Disciplina/banca ausentes na
  // tentativa são enriquecidas da questão carregada da base.
  const serverAttempts: LocalBaseAttempt[] = useMemo(() => {
    const raw = baseAttemptsQuery.data;
    const items = raw?.items ?? raw ?? [];
    if (!Array.isArray(items)) return [];
    return items
      .map((a: any) => {
        const questionId = String(a.questionId ?? "").replace(/^base:/, "");
        const known = questionById.get(questionId);
        return {
          questionId,
          attemptId: a.id,
          assunto: a.assunto ?? known?.assunto ?? undefined,
          formato: a.formato ?? known?.formato,
          seconds: a.seconds ?? undefined,
          disciplina:
            a.disciplina ?? a.disciplineName ?? known?.disciplina ?? "",
          banca: a.banca ?? known?.banca ?? "",
          correct: Boolean(a.correct),
          chosenAnswer: a.chosenAnswer ?? "",
          // Sem timestamp do servidor, "" (desconhecido) — não fabricar
          // "agora", que quebraria o dedup com o pendente local.
          at: a.createdAt ?? a.answeredAt ?? a.at ?? "",
          gabaritoHash: a.bankRef?.gabaritoHash ?? undefined,
        };
      })
      .filter((a: LocalBaseAttempt) => a.questionId);
  }, [baseAttemptsQuery.data, questionById]);

  // Pendentes locais exibíveis, enriquecidos da questão carregada quando
  // o payload não traz disciplina/banca.
  const pendingLocalAttempts: LocalBaseAttempt[] = useMemo(
    () =>
      pendingAttemptsAsLocal(pendingAttempts, localAttempts).map((a) => {
        const known = questionById.get(a.questionId);
        return {
          ...a,
          disciplina: a.disciplina || known?.disciplina || "",
          banca: a.banca || known?.banca || "",
        };
      }),
    [pendingAttempts, localAttempts, questionById],
  );

  // I4: servidor (quando respondeu, mesmo vazio) FUNDIDO com pendentes
  // locais deduplicados — pendente sem tópico/falha de registro continua
  // em status/estatísticas/histórico; pendente já no servidor não
  // duplica. Log local inteiro só como fallback offline/erro.
  const allAttempts = useMemo(
    () =>
      baseAttemptsQuery.isSuccess
        ? mergeBaseAttempts(serverAttempts, pendingLocalAttempts)
        : localAttempts,
    [
      baseAttemptsQuery.isSuccess,
      serverAttempts,
      pendingLocalAttempts,
      localAttempts,
    ],
  );

  const userState: BankUserState = useMemo(() => {
    const answered = new Set<string>();
    const wrong = new Set<string>();
    for (const attempt of allAttempts) {
      answered.add(attempt.questionId);
      if (!attempt.correct) wrong.add(attempt.questionId);
    }
    for (const item of errorsQuery.data?.items ?? []) {
      const qid = String((item as any).questionId ?? "");
      if (qid.startsWith("base:")) wrong.add(qid.replace(/^base:/, ""));
    }
    return {
      answeredIds: [...answered],
      wrongIds: [...wrong],
      favoriteIds: [...favoriteIds],
      answeredSignatures: answeredSignaturesQuery.data?.signatures ?? [],
    };
  }, [
    allAttempts,
    errorsQuery.data,
    favoriteIds,
    answeredSignaturesQuery.data,
  ]);

  const installed = Boolean(status?.installed);

  // Questões carregadas alimentam os datalists órgão/cargo/concurso
  // (valores distintos com contagem, top 200) — facetCounts do shared não
  // cobre essas três facetas.
  useEffect(() => {
    if (!installed) return;
    let cancelled = false;
    loadAllBankQuestions()
      .then((questions) => {
        if (!cancelled) setLoadedQuestions(questions);
      })
      .catch(() => {
        /* datalists ficam com as facetas, se houver */
      });
    return () => {
      cancelled = true;
    };
  }, [installed, status?.version]);

  // Facetas + lista (debounce curto para busca textual).
  useEffect(() => {
    if (!installed) return;
    let cancelled = false;
    setLoadingList(true);
    const timer = setTimeout(async () => {
      try {
        const [facetResult, listResult] = await Promise.all([
          facetsBank(filter, userState).catch(() => ({})),
          queryBank(filter, userState, {
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          }),
        ]);
        if (cancelled) return;
        setFacets(facetResult);
        setList(listResult);
        setListError(null);
      } catch (err: any) {
        if (!cancelled)
          setListError(err?.message || "Falha ao consultar a base.");
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // userState muda a cada resposta; refiltrar é o comportamento certo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    installed,
    filter,
    page,
    listRetry,
    userState.answeredIds.length,
    userState.favoriteIds.length,
  ]);

  const updateFilter = (patch: Partial<BankFilterState>) => {
    setFilter((prev) => ({ ...prev, ...patch }));
    setPage(0);
  };

  const toggleInList = (
    key: "disciplinas" | "assuntos" | "bancas" | "formatos",
    value: string,
  ) => {
    const current = filter[key];
    updateFilter({
      [key]: current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value],
      ...(key === "disciplinas" ? { assuntos: [] } : {}),
    } as Partial<BankFilterState>);
  };

  /* ---------------- registro de resposta ---------------- */

  // Reenvia a fila local de SM-2 (falhas anteriores de
  // upsertQuestionReview) em ordem; o que falhar de novo volta para a
  // fila. Chamado na abertura da aba e a cada nova resposta.
  const flushingReviews = useRef(false);
  const flushPendingReviews = useCallback(async () => {
    if (flushingReviews.current) return;
    const queue = readPendingReviews();
    if (!queue.length) return;
    flushingReviews.current = true;
    try {
      const remaining: typeof queue = [];
      let sent = 0;
      for (const review of queue) {
        try {
          const { queuedAt: _queuedAt, ...payload } = review;
          await (utils.study as any).upsertQuestionReview.mutate(payload);
          sent++;
        } catch (err: any) {
          remaining.push(review);
          console.warn(
            "[banco-questoes] reenvio de revisão SM-2 falhou; mantida na fila local.",
            review.questionId,
            err?.message || err,
          );
        }
      }
      // Merge ao gravar: entrada enfileirada durante o flush (resposta
      // concorrente) não estava no snapshot e não pode ser apagada.
      writePendingReviewsAfterFlush(queue, remaining);
      if (sent > 0) void reviewDueQuery.refetch();
    } finally {
      flushingReviews.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void flushPendingReviews();
  }, [flushPendingReviews]);

  const recordAnswer = useCallback(
    async (
      result: AnswerResult,
      opts?: {
        review?: boolean;
        simulado?: boolean;
        attemptId?: string;
        answeredAt?: string;
        bankVersion?: string;
      },
    ) => {
      const q = result.question;
      // B1: correção recalculada aqui (gabarito C/E é "Certo"/"Errado"),
      // não confia no correct vindo de quem chamou.
      const correct = isCorrectAnswer(q, result.chosen);
      const bankRef = makeBankRef(opts?.bankVersion ?? status?.version, q);
      const attempt: LocalBaseAttempt = {
        questionId: q.id,
        attemptId: opts?.attemptId ?? result.attemptId ?? newBankAttemptId(),
        assunto: q.assunto ?? undefined,
        formato: q.formato,
        seconds: result.seconds,
        disciplina: q.disciplina,
        banca: q.banca,
        correct,
        chosenAnswer: result.chosen,
        at: opts?.answeredAt ?? new Date().toISOString(),
        gabaritoHash: gabaritoHashOf(q),
      };
      appendLocalAttempt(attempt);
      setLocalAttempts((prev) => [...prev, attempt]);
      setSessionScore((prev) => ({
        correct: prev.correct + (correct ? 1 : 0),
        answered: prev.answered + 1,
      }));

      const mapping = mapQuestionToTopic(q, disciplines, topics);
      const payload: Record<string, any> = {
        disciplineId: mapping?.disciplineId,
        topicId: mapping?.topicId ?? null,
        attemptId: attempt.attemptId,
        answeredAt: attempt.at,
        bankDisciplina: q.disciplina,
        bankAssunto: q.assunto ?? undefined,
        bankFormato: q.formato,
        questionId: `base:${q.id}`,
        banca: q.banca,
        answered: true,
        correct,
        confidence: result.confidence,
        confidencePhase: result.confidence ? "before_result" : null,
        seconds: result.seconds,
        source: "base",
        chosenAnswer: result.chosen,
        // bankRef completo (versão + hashTexto + gabaritoHash) ou nada:
        // parcial derrubaria a tentativa inteira no zod.
        ...(bankRef ? { bankRef } : {}),
        // Assinatura normalizada do enunciado (inteira+prefixo), a mesma
        // de statementSignatures() — não o hashTexto da coleta, que não
        // casa com tentativa/erro vindos do Browser.
        statementSignature: statementSignatureOf(q.enunciado),
        studyMode: opts?.simulado
          ? "simulado"
          : opts?.review
            ? "revisao"
            : undefined,
        // Guardados só para a fila pendente remapear/deduplicar depois
        // (_at = timestamp local da resposta, chave do dedup I4).
        _disciplina: q.disciplina,
        _assunto: q.assunto,
        _at: attempt.at,
      };

      let queued = false;
      let confirmed = false;
      try {
        queuePendingAttempt(payload);
        queued = true;
        refreshPendingAttempts();
      } catch {
        // Ainda podemos gravar diretamente quando o armazenamento local está cheio.
      }
      try {
        const { _disciplina, _assunto, _at, ...clean } = payload;
        await recordAttempt.mutateAsync(
          clean as Parameters<typeof recordAttempt.mutateAsync>[0],
        );
        confirmed = true;
      } catch {
        if (queued)
          toast.info("Resposta guardada neste aparelho para reenvio.");
        else
          toast.error("Não foi possível gravar a resposta nem na fila local.");
      }
      if (queued && confirmed && attempt.attemptId) {
        try {
          acknowledgePendingAttempt(attempt.attemptId);
          refreshPendingAttempts();
        } catch {
          // O servidor já confirmou. O ID torna o próximo reenvio idempotente.
        }
      }

      if (!correct) {
        try {
          await saveError.mutateAsync({
            // Sem mapeamento: 0/0 + disciplina/assunto da base — o erro
            // entra no caderno mesmo assim, não some até existir tópico.
            topicId: mapping?.topicId ?? 0,
            disciplineId: mapping?.disciplineId ?? 0,
            bankDisciplina: q.disciplina,
            bankAssunto: q.assunto,
            questionId: `base:${q.id}`,
            banca: q.banca,
            year: q.ano,
            contest: q.concurso,
            statement: q.enunciado,
            alternatives: (isCertoErrado(q)
              ? [
                  { letra: "C", texto: "Certo" },
                  { letra: "E", texto: "Errado" },
                ]
              : q.alternativas
            ).map((a) => ({
              letter: a.letra,
              text: a.texto,
            })),
            userAnswer: result.chosen,
            // Gabarito em letra (C/E), não "Certo"/"Errado".
            correctAnswer: isCertoErrado(q)
              ? isCorrectAnswer(q, "C")
                ? "C"
                : "E"
              : q.gabarito,
            confidence: result.confidence,
            confidencePhase: result.confidence ? "before_result" : null,
            chosenDistractor: result.chosen,
            source: "base",
            supportText: q.textoApoio ?? undefined,
            imageName: q.imagem ?? undefined,
            statementSignature: statementSignatureOf(q.enunciado),
            ...(bankRef ? { bankRef } : {}),
          } as any);
          void utils.questionError.list.invalidate();
        } catch (err: any) {
          // Falha real: não afirmar que o erro foi guardado no caderno.
          console.warn(
            "[banco-questoes] saveError falhou; erro NÃO guardado no caderno.",
            q.id,
            err?.message || err,
          );
          toast.error(
            `Não foi possível guardar este erro no caderno (${err?.message || "erro"}). Ele não foi guardado.`,
          );
        }
      }

      // B3: SM-2 nasce em TODA resposta da base (treino, simulado,
      // revisão, erro, avulsa) — antes só na fila de revisão, então a
      // revisão vencida nunca era alimentada pelo uso normal. Falha não
      // é engolida: entra na fila local (reenviada na abertura da aba e
      // na próxima resposta) com aviso visível.
      {
        await flushPendingReviews();
        const reviewPayload = {
          questionId: `base:${q.id}`,
          correct,
          quality: correct ? 4 : 2,
          attemptId: attempt.attemptId,
          ...(bankRef ? { bankRef } : {}),
        };
        try {
          await (utils.study as any).upsertQuestionReview.mutate(reviewPayload);
          void reviewDueQuery.refetch();
        } catch (err: any) {
          queuePendingReview({
            ...reviewPayload,
            queuedAt: new Date().toISOString(),
          });
          console.warn(
            "[banco-questoes] upsertQuestionReview falhou; revisão SM-2 guardada na fila local para reenvio.",
            reviewPayload.questionId,
            err?.message || err,
          );
          toast.info(
            "A revisão espaçada desta questão não foi registrada agora; ficou guardada e será reenviada automaticamente.",
            { id: "soe-sm2-pending" },
          );
        }
      }
      // Fonte primária de status/histórico é o servidor: atualiza.
      void baseAttemptsQuery.refetch();
      void answeredSignaturesQuery.refetch();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      disciplines,
      topics,
      status?.version,
      flushPendingReviews,
      refreshPendingAttempts,
    ],
  );

  const flushingAttempts = useRef(false);
  const sendAttempt = recordAttempt.mutateAsync;
  const refetchAttempts = baseAttemptsQuery.refetch;
  useEffect(() => {
    if (!topicsQuery.isSuccess || flushingAttempts.current) return;
    const pending = readPendingAttempts();
    if (!pending.length) return;
    flushingAttempts.current = true;
    void (async () => {
      try {
        for (const payload of pending) {
          const { _disciplina, _assunto, _at, ...clean } = payload;
          const mapping = mapQuestionToTopic(
            {
              disciplina: clean.bankDisciplina ?? _disciplina ?? "",
              assunto: clean.bankAssunto ?? _assunto,
            },
            disciplines,
            topics,
          );
          try {
            await sendAttempt({
              ...clean,
              topicId: mapping?.topicId ?? null,
              disciplineId: mapping?.disciplineId,
              bankDisciplina: clean.bankDisciplina ?? _disciplina,
              bankAssunto: clean.bankAssunto ?? _assunto,
            } as Parameters<typeof recordAttempt.mutateAsync>[0]);
            acknowledgePendingAttempt(payload.attemptId);
          } catch {
            // O mesmo ID permanece na fila até confirmação.
          }
        }
      } finally {
        flushingAttempts.current = false;
        refreshPendingAttempts();
        void refetchAttempts();
      }
    })();
  }, [
    topicsQuery.isSuccess,
    disciplines,
    topics,
    refreshPendingAttempts,
    sendAttempt,
    refetchAttempts,
  ]);

  const toggleFavorite = useCallback(
    async (q: BankQuestion) => {
      const isFavorite = favoriteIds.has(q.id);
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (isFavorite) next.delete(q.id);
        else next.add(q.id);
        return next;
      });
      try {
        await (utils.study as any).toggleQuestionBookmark.mutate({
          questionId: `base:${q.id}`,
          snippet: q.enunciado.slice(0, 600),
          banca: q.banca,
          ano: q.ano || undefined,
          disciplina: q.disciplina,
          assunto: q.assunto,
          ...(makeBankRef(status?.version, q)
            ? { bankRef: makeBankRef(status?.version, q) }
            : {}),
        });
      } catch {
        toast.error("Favoritos ainda não estão disponíveis neste build.");
        setFavoriteIds((prev) => {
          const next = new Set(prev);
          if (isFavorite) next.add(q.id);
          else next.delete(q.id);
          return next;
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [favoriteIds, status?.version],
  );

  const loadHistory = useCallback(
    async (q: BankQuestion) => {
      const toHistoryEntry = (a: LocalBaseAttempt) => ({
        at: a.at,
        correct: a.correct,
        chosenAnswer: a.chosenAnswer,
        // Selo A3: gabarito do pacote atual difere do gravado na resposta.
        gabaritoCorrigido: gabaritoChangedSince(a.gabaritoHash, q),
      });
      const local = allAttempts
        .filter((a) => a.questionId === q.id)
        .map(toHistoryEntry);
      setHistoryByQuestion((prev) => ({ ...prev, [q.id]: local }));
      try {
        const raw: any = await (utils.study as any).questionHistory.fetch({
          questionId: `base:${q.id}`,
        });
        const items = raw?.items ?? raw?.attempts ?? raw ?? [];
        if (Array.isArray(items) && items.length) {
          // I4 também aqui: o histórico do servidor não apaga o
          // pendente local nem o que listBaseAttempts já mostrou.
          const serverHistory: LocalBaseAttempt[] = items.map((a: any) => ({
            questionId: q.id,
            disciplina: q.disciplina,
            banca: q.banca,
            correct: Boolean(a.correct),
            chosenAnswer: a.chosenAnswer ?? "",
            at: a.createdAt ?? a.at ?? "",
            gabaritoHash: a.bankRef?.gabaritoHash ?? undefined,
          }));
          const merged = mergeBaseAttempts(serverHistory, [
            ...pendingLocalAttempts.filter((a) => a.questionId === q.id),
            ...serverAttempts.filter((a) => a.questionId === q.id),
          ]);
          setHistoryByQuestion((prev) => ({
            ...prev,
            [q.id]: merged.map(toHistoryEntry),
          }));
        }
      } catch {
        /* histórico fundido (servidor+pendentes/fallback) já exibido */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allAttempts, pendingLocalAttempts, serverAttempts],
  );

  /* ---------------- treino / filas ---------------- */

  const startQueue = (questions: BankQuestion[], kind: typeof queueKind) => {
    if (!questions.length) {
      toast.info("Nenhuma questão nessa fatia.");
      return;
    }
    setQueue(questions);
    setSkippedIds([]);
    setMapOpen(false);
    setQueueIndex(0);
    scrollQuestionBankToTop();
    setQueueKind(kind);
    setAnsweredCurrentId(null);
    setSessionResults({});
    setSessionScore({ correct: 0, answered: 0 });
    void loadHistory(questions[0]);
  };

  // Sessão de treino persistida: sair da aba ou fechar o app não perde o
  // ponto onde parou; "Continuar" retoma da próxima questão não respondida.
  useEffect(() => {
    if (!queue) return;
    const saved: SavedTrainSession = {
      ids: queue.map((q) => q.id),
      index: queueIndex,
      kind: queueKind,
      score: sessionScore,
      answeredCurrentId,
      results: sessionResults,
      skippedIds,
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(saved));
    } catch {
      /* sem espaço: a sessão segue em memória */
    }
  }, [
    queue,
    queueIndex,
    queueKind,
    sessionScore,
    answeredCurrentId,
    sessionResults,
    skippedIds,
  ]);

  const clearSavedSession = () => {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      /* nada a limpar */
    }
    setSavedSession(null);
  };

  const endQueue = () => {
    setQueue(null);
    setAnsweredCurrentId(null);
    clearSavedSession();
    setMockDraft(readMockDraftSummary());
  };

  const resumeSavedSession = async () => {
    const saved = readSavedTrainSession();
    if (!saved) {
      setSavedSession(null);
      return;
    }
    const startIndex = saved.index;
    if (startIndex >= saved.ids.length) {
      clearSavedSession();
      toast.success(
        `Sessão encerrada: ${saved.score.correct}/${saved.score.answered} acertos.`,
      );
      return;
    }
    const questions: BankQuestion[] = [];
    for (const id of saved.ids) {
      const q = await getBankQuestion(id).catch(() => null);
      if (q) questions.push(q);
    }
    if (!questions.length) {
      clearSavedSession();
      toast.info("As questões da sessão salva não estão mais na base.");
      return;
    }
    const savedId = saved.ids[startIndex];
    const resumeIndex = questions.findIndex((q) => q.id === savedId);
    const index =
      resumeIndex >= 0
        ? resumeIndex
        : Math.min(startIndex, questions.length - 1);
    setQueue(questions);
    setMapOpen(false);
    setSkippedIds(saved.skippedIds ?? []);
    setQueueIndex(index);
    setQueueKind(saved.kind);
    setSessionScore(saved.score);
    setSessionResults(saved.results ?? {});
    setAnsweredCurrentId(saved.answeredCurrentId ?? null);
    scrollQuestionBankToTop();
    void loadHistory(questions[index]);
  };

  const startTraining = useCallback(async () => {
    const drawn = await drawBank(filter, trainCount, {
      userState,
      onlyNew,
      somenteIneditas: onlyNew,
      excludeIds: onlyNew ? userState.answeredIds : undefined,
      // Inédita de verdade: exclui também a respondida via Browser
      // cuja assinatura de enunciado casa com a da base.
      excludeSignatures: onlyNew ? userState.answeredSignatures : undefined,
    });
    startQueue(drawn, "treino");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, trainCount, onlyNew, userState]);

  const [buildingMixed, setBuildingMixed] = useState(false);

  const startMixedTraining = async () => {
    setBuildingMixed(true);
    try {
      const count = Math.max(1, Math.min(100, trainCount));
      const quota = Math.max(1, Math.floor(count / 3));
      const dueIds: string[] = (
        reviewDueQuery.data?.items ??
        reviewDueQuery.data ??
        []
      ).map((row: { questionId: string }) =>
        row.questionId.replace(/^base:/, ""),
      );
      const selected: BankQuestion[] = [];
      const append = (rows: BankQuestion[]) => {
        for (const question of rows) {
          if (
            !selected.some((item) => item.id === question.id) &&
            selected.length < count
          )
            selected.push(question);
        }
        return rows.length;
      };
      const draw = (ids: string[] | undefined, n: number) => {
        const onlyIds = filter.onlyIds
          ? (ids ?? filter.onlyIds).filter((id) => filter.onlyIds?.includes(id))
          : ids;
        if (n <= 0 || onlyIds?.length === 0) return Promise.resolve([]);
        return drawBank({ ...filter, status: "todas", onlyIds }, n, {
          userState,
          excludeIds: [
            ...selected.map((item) => item.id),
            ...(ids ? [] : userState.answeredIds),
          ],
          ...(ids
            ? {}
            : {
                onlyNew: true,
                excludeSignatures: userState.answeredSignatures,
              }),
        });
      };
      const due = append(await draw(dueIds, quota));
      const wrong = append(
        await draw(
          userState.wrongIds,
          Math.min(quota, count - selected.length),
        ),
      );
      const fresh = append(await draw(undefined, count - selected.length));
      if (selected.length)
        toast.info(
          `${due} revisões · ${wrong} erros · ${fresh} inéditas${selected.length < count ? ` · ${selected.length}/${count} disponíveis` : ""}`,
        );
      startQueue(selected, "treino");
    } catch {
      toast.error("Não foi possível montar o treino misto.");
    } finally {
      setBuildingMixed(false);
    }
  };

  // Deep-link do Mentor: ?disciplina=&assunto=&banca=&anoMin=&anoMax=&formato=&n=&auto=1
  useEffect(() => {
    if (!installed || !initial.auto || autoStarted.current) return;
    autoStarted.current = true;
    void startTraining();
  }, [installed, initial.auto, startTraining]);

  const openQuestion = async (q: BankQuestion) => {
    const full = (await getBankQuestion(q.id).catch(() => null)) ?? q;
    startQueue([full], "avulsa");
  };

  const goToQuestion = (index: number) => {
    const question = queue?.[index];
    if (!question || index === queueIndex) return;
    setAnsweredCurrentId(sessionResults[question.id] ? question.id : null);
    setQueueIndex(index);
    setMapOpen(false);
    scrollQuestionBankToTop();
    void loadHistory(question);
  };

  const nextInQueue = () => {
    if (!queue) return;
    if (queueIndex + 1 < queue.length) {
      goToQuestion(queueIndex + 1);
      return;
    }
    endQueue();
    toast.success(
      `Sessão encerrada: ${sessionScore.correct}/${sessionScore.answered} acertos.`,
    );
  };

  const skipInQueue = () => {
    if (!queue) return;
    const id = queue[queueIndex].id;
    setSkippedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    if (queueIndex + 1 < queue.length) goToQuestion(queueIndex + 1);
    else setMapOpen(true);
  };

  const leaveQueue = () => {
    if (!queue) return;
    setSavedSession({
      ids: queue.map((q) => q.id),
      index: queueIndex,
      kind: queueKind,
      score: sessionScore,
      answeredCurrentId,
      results: sessionResults,
      skippedIds,
    });
    setQueue(null);
    scrollQuestionBankToTop();
  };

  const finishMock = async (result: BankMockResult) => {
    for (const [index, q] of result.questions.entries()) {
      const chosen = result.answers[q.id];
      if (!chosen) continue;
      await recordAnswer(
        {
          question: q,
          chosen,
          correct: isCorrectAnswer(q, chosen),
          confidence: null,
          seconds: 0,
        },
        {
          simulado: true,
          attemptId: `base-${result.submissionId}-${index}`,
          answeredAt: result.completedAt,
          bankVersion: result.bankVersion,
        },
      );
    }
    try {
      await createMock.mutateAsync({
        name: `${result.name} · ${new Date(result.completedAt).toLocaleString(
          "pt-BR",
          {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          },
        )}`,
        date: localDayISO(new Date(result.completedAt)),
        submissionId: result.submissionId,
        bankScoring: result.bankScoring,
        correct: result.correct,
        wrong: result.wrong,
        blank: result.blank,
        totalQuestions: result.questions.length,
        questions: result.questions.map((q, i) => ({
          id: `base:${q.id}`,
          number: i + 1,
          disciplineName: q.disciplina,
          banca: q.banca,
          statement: q.enunciado,
          supportText: q.textoApoio ?? undefined,
          imageName: q.imagem ?? undefined,
          alternatives: (isCertoErrado(q)
            ? [
                { letra: "C", texto: "Certo" },
                { letra: "E", texto: "Errado" },
              ]
            : q.alternativas
          ).map((a) => ({
            letter: a.letra,
            text: a.texto,
          })),
          // Gabarito salvo em letra (C/E), não "Certo"/"Errado", para os
          // consumidores legados do simulado corrigirem certo.
          correctAnswer: isCertoErrado(q)
            ? isCorrectAnswer(q, "C")
              ? "C"
              : "E"
            : q.gabarito,
          source: "base",
          origin: bankLabel(q),
        })),
        answers: Object.fromEntries(
          Object.entries(result.answers).map(([id, letra]) => [
            `base:${id}`,
            letra,
          ]),
        ),
        status: "completed",
        mode: result.bankScoring.negativeMarking ? "cebraspe" : "multiple",
        durationMinutes: result.durationMinutes,
        completedAt: result.completedAt,
      } as any);
      void utils.mockExam.list.invalidate();
    } catch (err: any) {
      toast.error(
        `Simulado feito, mas falhou ao salvar: ${err?.message || "erro"}`,
      );
      throw err;
    }
  };

  /* ---------------- cadernos próprios (questionSets) ---------------- */

  const questionSets: {
    id: number;
    name: string;
    questionIds: string[];
    filterJson?: string;
  }[] = useMemo(() => {
    const raw = questionSetsQuery.data;
    const items = raw?.items ?? raw ?? [];
    return Array.isArray(items) ? items : [];
  }, [questionSetsQuery.data]);

  const saveCurrentFilterAsSet = async () => {
    const name = setName.trim();
    if (!name) {
      toast.info("Dê um nome ao caderno antes de salvar.");
      return;
    }
    setSavingSet(true);
    try {
      // Snapshot dos ids da fatia atual (paginado, sem truncar em
      // silêncio) — é o que "abrir" usa (onlyIds); o filtro serializado
      // fica só como fallback sem snapshot.
      const { total } = await queryBank(filter, userState, {
        limit: 1,
        offset: 0,
      });
      let questionIds: string[] = [];
      if (total <= 20000) {
        for (let offset = 0; offset < total; offset += 1000) {
          const pageResult = await queryBank(filter, userState, {
            limit: 1000,
            offset,
          });
          questionIds.push(...pageResult.items.map((q) => `base:${q.id}`));
        }
      }
      await (utils.study as any).saveQuestionSet.mutate({
        name,
        questionIds,
        filterJson: JSON.stringify(filter),
      });
      setSetName("");
      void questionSetsQuery.refetch();
      toast.success(
        total > 20000
          ? `Caderno "${name}" salvo só com o filtro (${total} questões excedem o limite de ids do caderno).`
          : `Caderno "${name}" salvo com ${questionIds.length} questões da fatia atual.`,
      );
    } catch (err: any) {
      toast.error(err?.message || "Falha ao salvar o caderno.");
    } finally {
      setSavingSet(false);
    }
  };

  const openQuestionSet = async (set: (typeof questionSets)[number]) => {
    // Snapshot de ids manda: abrir o caderno é rever a fatia salva, não
    // reexecutar o filtro sobre uma base que pode ter mudado. O filtro
    // serializado é só fallback para caderno sem snapshot (ex.: fatia
    // acima do limite de ids ao salvar).
    const snapshotIds = (set.questionIds ?? [])
      .map((rawId) => String(rawId).replace(/^base:/, ""))
      .filter(Boolean);
    if (snapshotIds.length) {
      const { items } = await queryBank(
        { ...emptyFilter(), somenteAtualizadas: false, onlyIds: snapshotIds },
        userState,
        { limit: snapshotIds.length, offset: 0 },
      );
      const byId = new Map(items.map((q) => [q.id, q]));
      const questions = snapshotIds
        .map((id) => byId.get(id))
        .filter((q): q is BankQuestion => Boolean(q));
      if (!questions.length) {
        toast.info(
          `Nenhuma das ${snapshotIds.length} questões do caderno "${set.name}" está na base atual.`,
        );
        return;
      }
      if (questions.length < snapshotIds.length) {
        toast.info(
          `Caderno "${set.name}": ${questions.length} de ${snapshotIds.length} questões do snapshot estão na base atual.`,
        );
      }
      startQueue(questions, "caderno");
      return;
    }
    if (set.filterJson) {
      try {
        const parsed = JSON.parse(set.filterJson);
        setFilter({ ...emptyFilter(), ...parsed });
        setPage(0);
        setTab("explorar");
        toast.info(
          `Caderno "${set.name}" aberto pelo filtro (sem snapshot de ids).`,
        );
        return;
      } catch {
        /* filtro corrompido e sem snapshot: nada a abrir */
      }
    }
    toast.info(`Caderno "${set.name}" não tem questões nem filtro válido.`);
  };

  const deleteQuestionSet = async (set: (typeof questionSets)[number]) => {
    try {
      await (utils.study as any).deleteQuestionSet.mutate({ id: set.id });
      void questionSetsQuery.refetch();
      toast.success(`Caderno "${set.name}" excluído.`);
    } catch (err: any) {
      toast.error(err?.message || "Falha ao excluir o caderno.");
    }
  };

  /* ---------------- render ---------------- */

  if (status === null) {
    return (
      <div
        className={cn("mx-auto w-full max-w-[1160px] pb-12", BANK_FOCUS_CLS)}
      >
        <PageTitle
          title="Questões"
          subtitle="Base própria de questões do SOE."
        />
        <div className="mt-6" aria-live="polite">
          <div
            role="progressbar"
            aria-label="Preparando a base de questões"
            aria-valuetext="em andamento"
            className="h-1.5 overflow-hidden rounded-full bg-secondary"
          >
            <div className="h-full w-full animate-pulse rounded-full bg-primary opacity-60" />
          </div>
          <p role="status" className="mt-2 text-[13px] text-muted-foreground">
            Preparando a base de questões…
          </p>
        </div>
      </div>
    );
  }

  const padFacets = (
    values: { value: string; count: number }[],
    universe: string[],
  ) => {
    const known = new Map(values.map((v) => [v.value, v.count]));
    const padded = universe.map((value) => ({
      value,
      count: known.get(value) ?? 0,
    }));
    for (const v of values) {
      if (!universe.includes(v.value)) padded.push(v);
    }
    return padded;
  };
  const disciplinaFacets = padFacets(
    facet(facets, ["disciplina", "disciplinas"]),
    [
      "TI",
      "Português",
      "Matemática",
      "Raciocínio Lógico",
      "Direito Administrativo",
      "Direito Constitucional",
      "Inglês",
    ],
  );
  const assuntoFacets = facet(facets, ["assunto", "assuntos"]);
  const bancaFacets = padFacets(facet(facets, ["banca", "bancas"]), [
    "cebraspe",
    "cesgranrio",
    "fcc",
    "fgv",
    "ibfc",
    "quadrix",
    "vunesp",
  ]);
  const formatoFacets = padFacets(facet(facets, ["formato", "formatos"]), [
    "multipla_escolha",
    "certo_errado",
  ]);
  const orgaoFacets = loadedQuestions.length
    ? distinctFacetValues(loadedQuestions, "orgao")
    : facet(facets, ["orgao", "orgaos"]);
  const cargoFacets = loadedQuestions.length
    ? distinctFacetValues(loadedQuestions, "cargo")
    : facet(facets, ["cargo", "cargos"]);
  const concursoFacets = loadedQuestions.length
    ? distinctFacetValues(loadedQuestions, "concurso")
    : facet(facets, ["concurso", "concursos"]);
  const reviewDueCount = normalizeIdList(reviewDueQuery.data).length;
  const wrongCount = userState.wrongIds.length;
  const filterChips = getFilterChips(filter);
  const activeFilterCount = filterChips.length;
  const filtersPanel = (
    <FiltersPanel
      filter={filter}
      disciplinaFacets={disciplinaFacets}
      assuntoFacets={assuntoFacets}
      bancaFacets={bancaFacets}
      formatoFacets={formatoFacets}
      orgaoFacets={orgaoFacets}
      cargoFacets={cargoFacets}
      concursoFacets={concursoFacets}
      onChange={updateFilter}
      onToggle={toggleInList}
    />
  );
  const heroDisciplina =
    filter.disciplinas.length > 1
      ? "__multiple__"
      : (filter.disciplinas[0] ?? "");

  const startWrongReview = async () => {
    const drawn = await drawBank(
      { ...emptyFilter(), onlyIds: userState.wrongIds },
      Math.min(100, Math.max(1, trainCount)),
      { userState },
    );
    startQueue(drawn, "revisao");
  };

  return (
    <div
      className={cn(
        "mx-auto w-full max-w-[1160px] space-y-5 pb-12",
        BANK_FOCUS_CLS,
      )}
    >
      {!queue && (
        <PageTitle
          title="Questões"
          subtitle="Questões oficiais da base SOE, offline e prontas para resolver."
        />
      )}

      {!installed && (
        <BankInstallPanel status={status} onChanged={refreshStatus} />
      )}

      {!installed ? null : queue ? (
        <section className="space-y-4" aria-label="Resolução de questões">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <button
              type="button"
              onClick={leaveQueue}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-secondary"
            >
              <ChevronLeft size={17} aria-hidden="true" /> Voltar à lista
            </button>
            <span className="hidden truncate text-sm text-muted-foreground sm:block">
              {queue[queueIndex].disciplina}
            </span>
            <button
              type="button"
              onClick={() => setMapOpen((v) => !v)}
              aria-expanded={mapOpen}
              aria-controls="bank-session-map"
              className="min-h-11 rounded-lg border border-border px-3 text-sm font-semibold lg:hidden"
            >
              Mapa · {queueIndex + 1}/{queue.length}
            </button>
            <span
              role="status"
              className="hidden text-sm font-medium lg:inline"
            >
              Questão {queueIndex + 1} de {queue.length}
            </span>
          </header>
          <progress
            className="block h-1 w-full appearance-none overflow-hidden rounded-full bg-secondary [&::-webkit-progress-bar]:bg-secondary [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary"
            aria-label="Progresso da sessão"
            value={queueIndex + 1}
            max={queue.length}
          />
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
            <aside
              id="bank-session-map"
              aria-label="Mapa do treino"
              className={cn(
                "rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-3 lg:col-start-2 lg:row-start-1 lg:block",
                !mapOpen && "hidden",
              )}
            >
              <h2 className="text-sm font-semibold">Mapa do treino</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {sessionScore.answered} de {queue.length} respondidas ·{" "}
                {sessionScore.correct} acertos
              </p>
              <div className="mt-3 grid max-h-52 grid-cols-5 gap-1 overflow-y-auto p-1">
                {queue.map((question, index) => {
                  const state = sessionResults[question.id]
                    ? "Respondida"
                    : skippedIds.includes(question.id)
                      ? "Pulada"
                      : "Pendente";
                  return (
                    <button
                      type="button"
                      key={question.id}
                      aria-current={index === queueIndex ? "step" : undefined}
                      aria-label={`Questão ${index + 1}, ${state}`}
                      onClick={() => {
                        goToQuestion(index);
                        setMapOpen(false);
                      }}
                      className={cn(
                        "relative min-h-10 rounded-md border text-sm tabular-nums",
                        index === queueIndex
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border hover:bg-secondary",
                      )}
                    >
                      {index + 1}
                      {state === "Respondida" ? (
                        <span
                          aria-hidden="true"
                          className="absolute right-1 top-0.5 text-[10px]"
                        >
                          ✓
                        </span>
                      ) : state === "Pulada" ? (
                        <span
                          aria-hidden="true"
                          className="absolute right-1 top-0.5 text-[10px]"
                        >
                          –
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                ✓ Respondida · – Pulada
              </p>
              <details className="mt-4 border-t border-border pt-3 text-sm">
                <summary className="cursor-pointer">Encerrar treino</summary>
                <p className="my-2 text-xs text-muted-foreground">
                  As respostas já registradas ficam no histórico.
                </p>
                <button
                  type="button"
                  onClick={endQueue}
                  className="min-h-10 rounded-md border border-border px-3 text-sm"
                >
                  Confirmar encerramento
                </button>
              </details>
            </aside>
            <div className="min-w-0 lg:col-start-1 lg:row-start-1">
              <BankQuestionCard
                key={queue[queueIndex].id}
                question={queue[queueIndex]}
                favorite={favoriteIds.has(queue[queueIndex].id)}
                onToggleFavorite={toggleFavorite}
                history={historyByQuestion[queue[queueIndex].id]}
                navigation={{
                  index: queueIndex,
                  total: queue.length,
                  correct: sessionScore.correct,
                  answered: sessionScore.answered,
                  onPrevious: () => goToQuestion(queueIndex - 1),
                  onSkip: skipInQueue,
                  onNext: nextInQueue,
                }}
                sessionResult={sessionResults[queue[queueIndex].id] ?? null}
                onAnswered={(result) => {
                  if (sessionResults[result.question.id]) return;
                  setSessionResults((prev) => ({
                    ...prev,
                    [result.question.id]: {
                      chosen: result.chosen,
                      correct: result.correct,
                    },
                  }));
                  setAnsweredCurrentId(result.question.id);
                  return recordAnswer(result, {
                    review: queueKind === "revisao",
                  });
                }}
                onReflect={async (result, explanation) => {
                  if (!result.attemptId)
                    throw new Error("Tentativa sem identificador.");
                  await explainBankError.mutateAsync({
                    attemptId: result.attemptId,
                    explanation,
                  });
                }}
              />
            </div>
          </div>
        </section>
      ) : (
        <>
          {(savedSession || mockDraft) && (
            <Card className="flex flex-wrap items-center gap-3 border-primary/40 bg-primary/5 p-4">
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-semibold text-foreground">
                  {savedSession
                    ? "Você tem um treino em andamento"
                    : "Você tem um simulado em andamento"}
                </p>
                <p className="text-[12.5px] text-muted-foreground">
                  {savedSession
                    ? `Questão ${Math.min(savedSession.index + 1, savedSession.ids.length)} de ${savedSession.ids.length} · ${savedSession.score.correct}/${savedSession.score.answered} acertos`
                    : `${mockDraft!.answered} de ${mockDraft!.total} respondidas`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (savedSession) void resumeSavedSession();
                  else {
                    setTab("simulado");
                    scrollQuestionBankToTop();
                  }
                }}
                className="flex h-11 items-center gap-1.5 rounded-[10px] bg-primary px-5 text-[13px] font-medium text-primary-foreground hover:opacity-90"
              >
                <Play size={15} /> Continuar
              </button>
              {savedSession && (
                <button
                  type="button"
                  onClick={clearSavedSession}
                  className="flex h-11 items-center rounded-[10px] border border-border px-3 text-[12px] font-medium text-muted-foreground hover:bg-secondary/60"
                >
                  Descartar treino
                </button>
              )}
            </Card>
          )}

          <Card className="space-y-3 p-4 sm:p-5">
            <h2 className="text-[16px] font-semibold text-foreground">
              O que você quer resolver hoje?
            </h2>
            <div className="flex flex-wrap items-end gap-2.5">
              <label className="min-w-44 flex-1 space-y-1 sm:max-w-64">
                <span className={labelCls}>Disciplina</span>
                <select
                  className={cn(inputCls, "h-11 text-[13.5px]")}
                  aria-label="Disciplina do treino"
                  value={heroDisciplina}
                  onChange={(e) =>
                    updateFilter({
                      disciplinas: e.target.value ? [e.target.value] : [],
                      assuntos: [],
                    })
                  }
                >
                  <option value="">Todas</option>
                  {heroDisciplina === "__multiple__" && (
                    <option value="__multiple__">
                      {filter.disciplinas.length} disciplinas selecionadas
                    </option>
                  )}
                  {disciplinaFacets.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.value} ({d.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="w-28 space-y-1">
                <span className={labelCls}>Quantidade</span>
                <select
                  className={cn(inputCls, "h-11 text-[13.5px]")}
                  aria-label="Quantidade de questões no treino"
                  value={trainCount}
                  onChange={(e) => setTrainCount(Number(e.target.value))}
                >
                  {Array.from(new Set([5, 10, 20, 30, 50, trainCount]))
                    .sort((a, b) => a - b)
                    .map((n) => (
                      <option key={n} value={n}>
                        {n} questões
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => void startTraining()}
                className="flex h-11 items-center gap-1.5 rounded-[10px] bg-primary px-5 text-[13.5px] font-medium text-primary-foreground hover:opacity-90"
              >
                <Play size={15} /> Iniciar treino
              </button>
              <button
                type="button"
                disabled={buildingMixed}
                onClick={() => void startMixedTraining()}
                className="flex h-11 items-center gap-1.5 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-50"
              >
                <Shuffle size={14} />
                {buildingMixed ? "Montando…" : "Treino misto"}
              </button>
              <label className="flex min-h-11 items-center gap-2 text-[12.5px] text-foreground">
                <input
                  type="checkbox"
                  checked={onlyNew}
                  onChange={(e) => setOnlyNew(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Só inéditas
              </label>
            </div>
            <section
              aria-label="Recorte do treino"
              className="rounded-lg border border-border bg-secondary/25 px-3 py-2.5"
            >
              <p className="text-xs font-semibold">Recorte do treino</p>
              {activeFilterCount > 0 || onlyNew ? (
                <ActiveFilterChips
                  chips={
                    onlyNew
                      ? [
                          ...filterChips,
                          {
                            label: "Só inéditas no treino",
                            clear: {},
                            trainingOnly: true,
                          },
                        ]
                      : filterChips
                  }
                  onRemove={(chip) => {
                    if (chip.trainingOnly) setOnlyNew(false);
                    else updateFilter(chip.clear);
                  }}
                  onClear={() => {
                    updateFilter({ ...emptyFilter(), onlyIds: undefined });
                    setOnlyNew(false);
                  }}
                />
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">
                  Todas as disciplinas e bancas · só atualizadas
                </p>
              )}
            </section>
            <div className="flex flex-wrap gap-1.5 border-t border-border pt-3">
              <button
                type="button"
                disabled={wrongCount === 0}
                onClick={() => void startWrongReview()}
                className="flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3.5 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:min-h-9"
              >
                <RotateCcw size={13} /> Revisar {wrongCount}{" "}
                {wrongCount === 1 ? "erro" : "erros"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("favoritas");
                  scrollQuestionBankToTop();
                }}
                className="flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3.5 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:min-h-9"
              >
                <Star size={13} /> Favoritas ({favoriteIds.size})
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("revisao");
                  scrollQuestionBankToTop();
                }}
                className="flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3.5 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:min-h-9"
              >
                <History size={13} /> Revisão vencida ({reviewDueCount})
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("simulado");
                  scrollQuestionBankToTop();
                }}
                className="flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3.5 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:min-h-9"
              >
                <BarChart3 size={13} /> Montar simulado
              </button>
            </div>
          </Card>

          <div
            className="flex flex-wrap gap-1.5"
            role="tablist"
            aria-label="Seções de questões"
          >
            {(
              [
                ["explorar", "Questões"],
                ["simulado", "Simulado"],
                ["favoritas", `Favoritas (${favoriteIds.size})`],
                ["revisao", `Revisão (${reviewDueCount})`],
                ["estatisticas", "Estatísticas"],
              ] as [Tab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => {
                  setTab(id);
                  scrollQuestionBankToTop();
                }}
                className={cn(
                  "flex min-h-11 items-center rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium md:min-h-9",
                  tab === id
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:bg-secondary/60",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {reports.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5">
              <Flag size={14} className="shrink-0 text-muted-foreground" />
              <p className="min-w-0 flex-1 text-[12.5px] text-foreground">
                {reports.length}{" "}
                {reports.length === 1
                  ? "questão reportada"
                  : "questões reportadas"}{" "}
                neste aparelho (lista local, sem servidor).
              </p>
              <button
                type="button"
                onClick={() => {
                  const total = downloadQuestionReports();
                  toast.success(
                    `JSON exportado com ${total} ${total === 1 ? "reporte" : "reportes"}.`,
                  );
                }}
                className="flex h-11 items-center gap-1.5 rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
              >
                <Download size={13} /> Exportar JSON
              </button>
              {confirmClearReports ? (
                <>
                  <span className="text-[12px] font-medium text-foreground">
                    Limpar a lista?
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (clearQuestionReports()) {
                        setConfirmClearReports(false);
                      } else {
                        toast.error(
                          "Não foi possível limpar a lista de reportes neste aparelho; ela continua como estava.",
                        );
                      }
                    }}
                    className="flex h-11 items-center rounded-[9px] bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 md:h-9"
                  >
                    Limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearReports(false)}
                    className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
                  >
                    Cancelar
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearReports(true)}
                  className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-muted-foreground hover:bg-secondary/60 md:h-9"
                >
                  Limpar lista
                </button>
              )}
            </div>
          )}

          {tab === "explorar" && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <label className="relative min-w-0 flex-1">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    className={cn(inputCls, "h-11 pl-9 text-[13px]")}
                    aria-label="Buscar questões no enunciado, texto de apoio e alternativas"
                    value={filter.busca}
                    onChange={(e) => updateFilter({ busca: e.target.value })}
                    placeholder="Buscar no enunciado, apoio e alternativas"
                  />
                </label>
                <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
                  <DialogTrigger asChild>
                    <button
                      type="button"
                      className="flex h-11 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-semibold lg:hidden"
                    >
                      <SlidersHorizontal size={16} aria-hidden="true" /> Filtros
                      {activeFilterCount > 0 && (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                          {activeFilterCount}
                        </span>
                      )}
                    </button>
                  </DialogTrigger>
                  <DialogContent className="top-auto bottom-0 z-[60] max-h-[min(90dvh,48rem)] w-full max-w-xl translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-t-2xl rounded-b-none p-0">
                    <header className="border-b border-border px-5 py-4 pr-14">
                      <DialogTitle>Filtrar questões</DialogTitle>
                      <DialogDescription className="mt-1 text-xs">
                        Os filtros atualizam a lista conforme você ajusta.
                      </DialogDescription>
                    </header>
                    <div className="min-h-0 overflow-y-auto overscroll-contain px-1">
                      {filtersPanel}
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                      <button
                        type="button"
                        className="min-h-11 text-sm font-medium text-muted-foreground"
                        disabled={!activeFilterCount}
                        onClick={() =>
                          updateFilter({ ...emptyFilter(), onlyIds: undefined })
                        }
                      >
                        Limpar
                      </button>
                      <DialogClose asChild>
                        <button
                          type="button"
                          className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
                          aria-live="polite"
                        >
                          {listError
                            ? "Voltar à lista"
                            : loadingList
                              ? "Buscando questões…"
                              : `Ver ${list.total.toLocaleString("pt-BR")} ${list.total === 1 ? "questão" : "questões"}`}
                        </button>
                      </DialogClose>
                    </div>
                  </DialogContent>
                </Dialog>
              </div>

              <div className="grid items-start gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
                <aside
                  className="hidden min-w-0 rounded-xl border border-border bg-card lg:block"
                  aria-label="Filtros de questões"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
                    <h2 className="flex items-center gap-2 text-sm font-semibold">
                      <SlidersHorizontal size={15} aria-hidden="true" /> Filtros
                    </h2>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        className="text-xs font-medium text-primary"
                        onClick={() =>
                          updateFilter({ ...emptyFilter(), onlyIds: undefined })
                        }
                      >
                        Limpar filtros
                      </button>
                    )}
                  </div>
                  {filtersPanel}
                </aside>
                <div className="min-w-0 space-y-4">
                  <SectionLabel
                    action={
                      <span
                        aria-live="polite"
                        className="text-[11px] text-muted-foreground"
                      >
                        {loadingList
                          ? "consultando…"
                          : `${list.total} questões`}
                      </span>
                    }
                  >
                    Questões
                  </SectionLabel>
                  {listError && !loadingList ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p role="alert" className="text-[13px] text-foreground">
                        Não foi possível consultar a base: {listError}
                      </p>
                      <button
                        type="button"
                        onClick={() => setListRetry((n) => n + 1)}
                        className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
                      >
                        Tentar de novo
                      </button>
                    </div>
                  ) : loadingList && list.items.length === 0 ? (
                    <p
                      role="status"
                      className="text-[13px] text-muted-foreground"
                    >
                      Carregando questões da fatia…
                    </p>
                  ) : list.items.length === 0 && !loadingList ? (
                    <p className="text-[13px] text-muted-foreground">
                      Nenhuma questão casa com esses filtros.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {list.items.map((q) => {
                        const state = userState.wrongIds.includes(q.id)
                          ? "errou"
                          : userState.answeredIds.includes(q.id)
                            ? "acertou"
                            : "inedita";
                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => void openQuestion(q)}
                            className="apple-card block w-full p-3.5 text-left transition-colors hover:bg-secondary/30"
                          >
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-primary">
                                {bankLabel(q)}
                              </span>
                              <span className="text-[11.5px] font-medium text-muted-foreground">
                                {q.disciplina}
                              </span>
                              {favoriteIds.has(q.id) && (
                                <Star
                                  size={12}
                                  className="text-amber-500"
                                  fill="currentColor"
                                  aria-label="Favorita"
                                />
                              )}
                              <span
                                className={cn(
                                  "ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                                  state === "errou"
                                    ? "border-destructive/40 text-[var(--accent-red)]"
                                    : state === "acertou"
                                      ? "border-emerald-500/40 text-emerald-600"
                                      : "border-border text-muted-foreground",
                                )}
                              >
                                {state === "errou" ? (
                                  <X size={11} aria-hidden="true" />
                                ) : state === "acertou" ? (
                                  <Check size={11} aria-hidden="true" />
                                ) : null}
                                {state === "errou"
                                  ? "Errou"
                                  : state === "acertou"
                                    ? "Acertou"
                                    : "Inédita"}
                              </span>
                            </span>
                            <span className="mt-1 line-clamp-2 block text-[13.5px] leading-5 text-foreground">
                              {q.enunciado}
                            </span>
                            <span className="mt-1 block truncate text-[11.5px] text-muted-foreground">
                              {[
                                q.orgao,
                                q.cargo,
                                q.numeroNaProva != null
                                  ? `nº ${q.numeroNaProva}`
                                  : null,
                                q.assunto
                                  ? q.assunto === "geral"
                                    ? "Geral / não classificado"
                                    : q.assunto
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {list.total > PAGE_SIZE && (
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        disabled={page === 0}
                        onClick={() => {
                          setPage((p) => Math.max(0, p - 1));
                          scrollQuestionBankToTop();
                        }}
                        className="h-11 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground disabled:opacity-40 md:h-9"
                      >
                        Anterior
                      </button>
                      <span className="text-[12px] text-muted-foreground">
                        Página {page + 1} de {Math.ceil(list.total / PAGE_SIZE)}
                      </span>
                      <button
                        type="button"
                        disabled={(page + 1) * PAGE_SIZE >= list.total}
                        onClick={() => {
                          setPage((p) => p + 1);
                          scrollQuestionBankToTop();
                        }}
                        className="h-11 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground disabled:opacity-40 md:h-9"
                      >
                        Próxima
                      </button>
                    </div>
                  )}
                  <Card className="space-y-3 p-4">
                    <div className="flex flex-wrap items-end gap-3">
                      <label className="min-w-52 flex-1 space-y-1">
                        <span className={labelCls}>
                          Salvar filtro atual como caderno próprio
                        </span>
                        <input
                          className={inputCls}
                          value={setName}
                          onChange={(e) => setSetName(e.target.value)}
                          placeholder="Ex.: TI FGV 2023-2025"
                          onKeyDown={(e) => {
                            if (e.key === "Enter")
                              void saveCurrentFilterAsSet();
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={savingSet || !setName.trim()}
                        onClick={() => void saveCurrentFilterAsSet()}
                        className="flex h-11 items-center gap-1.5 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:h-9"
                      >
                        <Save size={14} />
                        {savingSet ? "Salvando…" : "Salvar caderno"}
                      </button>
                    </div>
                    {questionSetsQuery.isLoading ? (
                      <p
                        role="status"
                        className="text-[12px] text-muted-foreground"
                      >
                        Carregando seus cadernos…
                      </p>
                    ) : questionSetsQuery.isError ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <p
                          role="alert"
                          className="text-[12px] text-muted-foreground"
                        >
                          Não foi possível carregar os cadernos próprios agora.
                        </p>
                        <button
                          type="button"
                          onClick={() => void questionSetsQuery.refetch()}
                          className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
                        >
                          Tentar de novo
                        </button>
                      </div>
                    ) : questionSets.length === 0 ? (
                      <p className="text-[12px] text-muted-foreground">
                        Nenhum caderno próprio ainda. Monte um filtro e salve
                        para reabrir depois com um toque.
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {questionSets.map((set) => (
                          <li
                            key={set.id}
                            className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border px-3 py-2"
                          >
                            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                              {set.name}
                              <span className="ml-2 text-[11.5px] font-normal text-muted-foreground">
                                {set.questionIds?.length ?? 0} questões
                                {set.filterJson ? " · com filtro" : ""}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void openQuestionSet(set)}
                              className="flex h-11 items-center gap-1.5 rounded-[9px] bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 md:h-8"
                            >
                              <FolderOpen size={13} /> Abrir
                            </button>
                            {confirmDeleteSetId === set.id ? (
                              <>
                                <span className="text-[12px] font-medium text-foreground">
                                  Excluir este caderno?
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteSetId(null);
                                    void deleteQuestionSet(set);
                                  }}
                                  className="flex h-11 items-center rounded-[9px] bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 md:h-8"
                                >
                                  Excluir
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSetId(null)}
                                  className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-8"
                                >
                                  Cancelar
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Excluir caderno ${set.name}`}
                                onClick={() => setConfirmDeleteSetId(set.id)}
                                className="grid h-11 w-11 place-items-center rounded-[9px] border border-border text-[var(--accent-red)] hover:bg-secondary/60 md:h-8 md:w-8"
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </div>
              </div>
            </div>
          )}

          {tab === "simulado" && (
            <BankSimulado
              bankVersion={status.version}
              disciplinas={disciplinaFacets}
              bancas={bancaFacets}
              orgaos={orgaoFacets}
              cargos={cargoFacets}
              concursos={concursoFacets}
              userState={userState}
              favoriteIds={favoriteIds}
              onToggleFavorite={toggleFavorite}
              onFinish={finishMock}
            />
          )}

          {tab === "favoritas" && (
            <QuestionIdList
              ids={[...favoriteIds]}
              loading={bookmarksQuery.isLoading}
              errorText={
                bookmarksQuery.isError
                  ? "Não foi possível carregar suas favoritas agora."
                  : null
              }
              onRetry={() => void bookmarksQuery.refetch()}
              emptyText="Nenhuma questão favoritada ainda. Use a estrela ao resolver uma questão."
              onOpen={(questions) => startQueue(questions, "avulsa")}
            />
          )}

          {tab === "revisao" && (
            <QuestionIdList
              ids={normalizeIdList(reviewDueQuery.data)}
              loading={reviewDueQuery.isLoading}
              errorText={
                reviewDueQuery.isError
                  ? "Não foi possível carregar a revisão vencida agora."
                  : null
              }
              onRetry={() => void reviewDueQuery.refetch()}
              emptyText="Nenhuma revisão de questão vencida agora."
              actionLabel="Revisar vencidas"
              onOpen={(questions) => startQueue(questions, "revisao")}
            />
          )}

          {tab === "estatisticas" && <BankStats attempts={allAttempts} />}

          <BankInstallPanel status={status} onChanged={refreshStatus} />
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function BankInstallPanel({
  status,
  onChanged,
}: {
  status: BankStatus;
  onChanged: (retryBundledInstall?: boolean) => Promise<void>;
}) {
  const [packageUrl, setPackageUrl] = useState(
    () => localStorage.getItem(PACKAGE_URL_KEY) ?? "",
  );
  const [manifestUrl, setManifestUrl] = useState(
    () => localStorage.getItem(MANIFEST_URL_KEY) ?? "",
  );
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<{
    pct: number | null;
    label: string;
  } | null>(null);
  // Importação manual e atualização ficam no painel de gerenciamento.
  const [expanded, setExpanded] = useState(false);
  const [update, setUpdate] = useState<BankUpdateInfo | null>(null);
  const [updatePackageUrl, setUpdatePackageUrl] = useState("");
  const [downloadSize, setDownloadSize] = useState<number | null>(null);

  // Tamanho do download só quando o servidor expõe content-length (HEAD);
  // sem isso, o rótulo é o tamanho descomprimido do pacote.
  useEffect(() => {
    setDownloadSize(null);
    if (!update?.available || !updatePackageUrl.trim()) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchDownloadSize(updatePackageUrl.trim()).then((size) => {
        if (!cancelled) setDownloadSize(size);
      });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [update?.available, updatePackageUrl]);
  const fileRef = useRef<HTMLInputElement>(null);

  // Etapas do store (download, gravação, ativação) visíveis na barra,
  // tanto no arquivo quanto na URL/atualização.
  const reportProgress = (pct: number | null, stage?: string) =>
    setProgress({ pct, label: stage ?? "Importando a base…" });

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    if (label === "import")
      setProgress({ pct: null, label: "Importando a base…" });
    else if (label === "url" || label === "update")
      setProgress({
        pct: null,
        label: "Baixando o pacote do banco de questões…",
      });
    try {
      await fn();
      await onChanged();
    } catch (err: any) {
      toast.error(err?.message || "Operação na base falhou.");
    } finally {
      setBusy("");
      setProgress(null);
    }
  };

  const showBody = expanded || Boolean(busy);
  if (status.installed && !showBody) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Database size={13} aria-hidden="true" />
            Base {status.version ?? "—"}
            {status.total != null &&
              ` · ${status.total.toLocaleString("pt-BR")} questões`}{" "}
            · offline
            {status.ageDays != null &&
              status.ageDays > 90 &&
              " · vale verificar atualização"}
          </p>
          <button
            type="button"
            aria-expanded={false}
            onClick={() => setExpanded(true)}
            className="flex min-h-11 items-center gap-1 rounded-[9px] px-2 text-[12px] font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground md:min-h-9"
          >
            Gerenciar base <ChevronDown size={13} />
          </button>
        </div>
        {status.storagePersisted === false && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-[10px] border border-amber-500/50 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] leading-5 text-foreground"
          >
            <AlertTriangle
              size={14}
              aria-hidden="true"
              className="mt-0.5 shrink-0"
            />
            <span>
              Armazenamento não persistente neste aparelho: o sistema pode
              apagar a base para liberar espaço (risco de evicção). Se ela
              sumir, importe o pacote de novo — suas respostas e seu histórico
              não ficam guardados na base.
            </span>
          </p>
        )}
      </div>
    );
  }
  return (
    <Card className="space-y-3.5 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
            <Database size={16} className="text-primary" /> Base de questões
          </h2>
          <p className="mt-0.5 text-[12.5px] leading-5 text-muted-foreground">
            {status.installed
              ? `Versão ${status.version ?? "—"}${status.total != null ? ` · ${status.total.toLocaleString("pt-BR")} questões` : ""}${status.importedAt ? ` · importada em ${new Date(status.importedAt).toLocaleDateString("pt-BR")}` : ""}${status.ageDays != null ? ` · há ${status.ageDays} dia(s)` : ""}.`
              : status.bundledInstallError
                ? "Não foi possível preparar a base incluída no SOE."
                : "Esta instalação do SOE não inclui um pacote de questões."}
            {status.installed &&
              status.ageDays != null &&
              status.ageDays > 90 &&
              " Base com mais de 90 dias: vale verificar atualização."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {showBody && status.hasRollback && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() =>
                void run("rollback", async () => {
                  await rollbackBank();
                  toast.success(
                    `Base revertida${status.previousVersion ? ` para ${status.previousVersion}` : ""}.`,
                  );
                })
              }
              className="flex h-11 items-center gap-1.5 rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:h-8"
            >
              <RotateCcw size={13} /> Reverter versão
            </button>
          )}
          {status.bundledInstallError && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void onChanged(true)}
              className="flex h-11 items-center gap-1.5 rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-8"
            >
              <RefreshCw size={13} /> Tentar novamente
            </button>
          )}
          <button
            type="button"
            aria-expanded={showBody}
            onClick={() => setExpanded((v) => !v)}
            className="flex h-11 items-center gap-1.5 rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-8"
          >
            {showBody
              ? "Recolher"
              : status.installed
                ? "Gerenciar base"
                : "Opções de importação"}
            <ChevronDown
              size={13}
              className={cn("transition-transform", showBody && "rotate-180")}
            />
          </button>
        </div>
      </div>

      {status.bundledInstallError && (
        <p role="alert" className="text-[12.5px] text-muted-foreground">
          {status.bundledInstallError}
        </p>
      )}

      {status.installed && status.storagePersisted === false && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-[10px] border border-amber-500/50 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] leading-5 text-foreground"
        >
          <AlertTriangle
            size={14}
            aria-hidden="true"
            className="mt-0.5 shrink-0"
          />
          <span>
            Armazenamento não persistente neste aparelho: o sistema pode apagar
            a base para liberar espaço (risco de evicção). Se ela sumir, importe
            o pacote de novo — suas respostas e seu histórico não ficam
            guardados na base.
          </span>
        </p>
      )}

      {showBody && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".zip,.json,.ndjson,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void run("import", async () => {
                  await importBankFile(file, reportProgress);
                  toast.success("Base importada.");
                });
              }}
            />
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => fileRef.current?.click()}
              className="flex h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 md:h-9"
            >
              <Upload size={14} /> Importar pacote (arquivo)
            </button>
            {busy && progress == null && (
              <span role="status" className="text-[12px] text-muted-foreground">
                trabalhando…
              </span>
            )}
          </div>

          {progress != null && (
            <div aria-live="polite" className="space-y-1.5">
              <div
                role="progressbar"
                aria-label="Progresso da importação da base"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                  progress.pct != null
                    ? Math.round(Math.min(100, Math.max(0, progress.pct)))
                    : undefined
                }
                aria-valuetext={
                  progress.pct != null
                    ? `${Math.round(progress.pct)}%`
                    : "em andamento"
                }
                className="h-2 overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className={cn(
                    "h-full rounded-full bg-primary transition-[width]",
                    progress.pct == null && "w-full animate-pulse opacity-60",
                  )}
                  style={
                    progress.pct != null
                      ? {
                          width: `${Math.min(100, Math.max(0, progress.pct))}%`,
                        }
                      : undefined
                  }
                />
              </div>
              <p className="text-[12px] text-muted-foreground">
                {progress.label}
                {progress.pct != null && ` · ${Math.round(progress.pct)}%`}
              </p>
            </div>
          )}

          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={labelCls}>
                URL do pacote (importação manual)
              </span>
              <span className="flex gap-1.5">
                <input
                  className={inputCls}
                  value={packageUrl}
                  onChange={(e) => {
                    setPackageUrl(e.target.value);
                    localStorage.setItem(PACKAGE_URL_KEY, e.target.value);
                  }}
                  placeholder="https://…/pacote-questoes.zip"
                />
                <button
                  type="button"
                  disabled={Boolean(busy) || !packageUrl.trim()}
                  onClick={() =>
                    void run("url", async () => {
                      await importBankUrl(packageUrl.trim(), reportProgress);
                      toast.success("Base importada da URL.");
                    })
                  }
                  className="flex h-11 shrink-0 items-center gap-1.5 rounded-[10px] border border-border px-3 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:h-9"
                >
                  <Download size={14} /> Importar
                </button>
              </span>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>URL do manifesto (atualização)</span>
              <span className="flex gap-1.5">
                <input
                  className={inputCls}
                  value={manifestUrl}
                  onChange={(e) => {
                    setManifestUrl(e.target.value);
                    localStorage.setItem(MANIFEST_URL_KEY, e.target.value);
                  }}
                  placeholder="https://…/manifest.json"
                />
                <button
                  type="button"
                  disabled={Boolean(busy) || !manifestUrl.trim()}
                  onClick={() =>
                    void run("check", async () => {
                      const info = await checkBankUpdate(manifestUrl.trim());
                      setUpdate(info);
                      // O manifesto não traz a URL do pacote: sugere o arquivo
                      // irmão do manifesto, editável antes de baixar.
                      setUpdatePackageUrl(
                        info.packageUrl ??
                          (packageUrl.trim() ||
                            manifestUrl
                              .trim()
                              .replace(
                                /manifest\.json(\?.*)?$/i,
                                "pacote.zip",
                              )),
                      );
                      if (!info.available)
                        toast.info("Base já está na versão mais recente.");
                    })
                  }
                  className="flex h-11 shrink-0 items-center gap-1.5 rounded-[10px] border border-border px-3 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:h-9"
                >
                  <RefreshCw size={14} /> Verificar
                </button>
              </span>
            </label>
          </div>

          {update?.available && (
            <div className="rounded-[10px] border border-primary/40 bg-primary/5 px-3.5 py-3">
              <p className="text-[13px] font-semibold text-foreground">
                Atualização disponível: versão {update.version ?? "nova"}
                {downloadSize != null
                  ? ` · download de ${(downloadSize / 1024 / 1024).toFixed(1)} MB`
                  : update.packageSizeBytes != null &&
                    ` · tamanho do pacote (descomprimido): ${(update.packageSizeBytes / 1024 / 1024).toFixed(1)} MB — o download do arquivo tende a ser menor`}
              </p>
              {update.changelog && (
                <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-5 text-muted-foreground">
                  {update.changelog}
                </p>
              )}
              <p className="mt-1 text-[12px] text-muted-foreground">
                Nada baixa sem sua confirmação. No celular, prefira Wi-Fi.
              </p>
              <label className="mt-2 block space-y-1">
                <span className={labelCls}>URL do pacote da nova versão</span>
                <input
                  className={inputCls}
                  value={updatePackageUrl}
                  onChange={(e) => setUpdatePackageUrl(e.target.value)}
                />
              </label>
              <div className="mt-2.5 flex gap-2">
                <button
                  type="button"
                  disabled={Boolean(busy) || !updatePackageUrl.trim()}
                  onClick={() =>
                    void run("update", async () => {
                      await importBankUrl(
                        updatePackageUrl.trim(),
                        reportProgress,
                      );
                      setUpdate(null);
                      toast.success("Base atualizada.");
                    })
                  }
                  className="flex h-11 items-center rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 md:h-9"
                >
                  Baixar e atualizar
                </button>
                <button
                  type="button"
                  onClick={() => setUpdate(null)}
                  className="h-11 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
                >
                  Agora não
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ */

function ChipGroup({
  title,
  searchable = false,
  values,
  selected,
  onToggle,
  formatValue,
}: {
  title: string;
  searchable?: boolean;
  values: { value: string; count: number }[];
  selected: string[];
  onToggle: (value: string) => void;
  formatValue?: (value: string) => string;
}) {
  const [search, setSearch] = useState("");
  const normalizedSearch = normalizeBankText(search);
  const shown = values.filter(({ value }) =>
    normalizeBankText(formatValue?.(value) ?? value).includes(normalizedSearch),
  );
  if (!values.length) return null;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      {searchable && values.length > 8 && (
        <input
          aria-label="Buscar assunto"
          placeholder="Buscar assunto"
          className={inputCls}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      <div
        className={cn(
          "mt-1.5 grid gap-1.5",
          searchable ? "max-h-40 overflow-y-auto p-1" : "grid-cols-2",
        )}
      >
        {!shown.length && (
          <p className="text-xs text-muted-foreground">
            Nenhum assunto encontrado.
          </p>
        )}
        {shown.map((item) => {
          const active = selected.includes(item.value);
          const disabled = item.count === 0 && !active;
          return (
            <button
              key={item.value}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onToggle(item.value)}
              className={cn(
                "flex min-h-11 items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-left text-xs font-medium md:min-h-9",
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:bg-secondary/60",
                disabled &&
                  "cursor-not-allowed opacity-40 hover:bg-transparent",
              )}
            >
              <span className="min-w-0 break-words">
                {formatValue ? formatValue(item.value) : item.value}
              </span>
              <span className="shrink-0 tabular-nums opacity-70">
                {item.count.toLocaleString("pt-BR")}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * Filtros ativos como chips removíveis + Limpar: a fatia atual fica
 * legível sem caçar o que está ligado em cada grupo.
 */
type FilterChip = {
  label: string;
  clear: Partial<BankFilterState>;
  trainingOnly?: boolean;
};

function getFilterChips(filter: BankFilterState): FilterChip[] {
  const chips: FilterChip[] = [];
  for (const v of filter.disciplinas)
    chips.push({
      label: v,
      clear: {
        disciplinas: filter.disciplinas.filter((d) => d !== v),
        assuntos: [],
      },
    });
  for (const v of filter.assuntos)
    chips.push({
      label: v === "geral" ? "Geral / não classificado" : v,
      clear: { assuntos: filter.assuntos.filter((a) => a !== v) },
    });
  for (const v of filter.bancas)
    chips.push({
      label: v.toUpperCase(),
      clear: { bancas: filter.bancas.filter((b) => b !== v) },
    });
  for (const v of filter.formatos)
    chips.push({
      label: v.includes("certo") ? "Certo/Errado" : "Múltipla escolha",
      clear: { formatos: filter.formatos.filter((f) => f !== v) },
    });
  if (filter.anoMin != null || filter.anoMax != null)
    chips.push({
      label:
        filter.anoMin != null && filter.anoMax != null
          ? `${filter.anoMin}–${filter.anoMax}`
          : filter.anoMin != null
            ? `Desde ${filter.anoMin}`
            : `Até ${filter.anoMax}`,
      clear: { anoMin: null, anoMax: null },
    });
  if (filter.status !== "todas")
    chips.push({
      label:
        filter.status === "nao_respondidas"
          ? "Não respondidas"
          : filter.status === "respondidas"
            ? "Respondidas"
            : filter.status === "erradas"
              ? "Erradas"
              : "Favoritas",
      clear: { status: "todas" },
    });
  if (filter.orgao.trim())
    chips.push({ label: filter.orgao, clear: { orgao: "" } });
  if (filter.cargo.trim())
    chips.push({ label: filter.cargo, clear: { cargo: "" } });
  if (filter.concurso.trim())
    chips.push({ label: filter.concurso, clear: { concurso: "" } });
  if (!filter.somenteAtualizadas)
    chips.push({
      label: "inclui desatualizadas",
      clear: { somenteAtualizadas: true },
    });
  if (filter.comImagem)
    chips.push({ label: "com imagem", clear: { comImagem: false } });
  if (filter.comApoio)
    chips.push({ label: "com texto de apoio", clear: { comApoio: false } });
  if (filter.busca.trim())
    chips.push({ label: `“${filter.busca.trim()}”`, clear: { busca: "" } });

  if (filter.onlyIds?.length)
    chips.push({ label: "Questões do caderno", clear: { onlyIds: undefined } });
  return chips;
}

function ActiveFilterChips({
  chips,
  onRemove,
  onClear,
}: {
  chips: FilterChip[];
  onRemove: (chip: FilterChip) => void;
  onClear: () => void;
}) {
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-1.5"
      aria-label="Filtros ativos"
    >
      {chips.map((chip, i) => (
        <button
          key={`${chip.label}-${i}`}
          type="button"
          aria-label={`Remover filtro ${chip.label}`}
          onClick={() => onRemove(chip)}
          className="flex min-h-10 max-w-full items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-xs font-medium hover:border-primary"
        >
          <span className="min-w-0 break-words text-left">{chip.label}</span>
          <X className="shrink-0" size={12} aria-hidden="true" />
        </button>
      ))}
      <button
        type="button"
        onClick={onClear}
        className="flex min-h-11 items-center rounded-full border border-border px-3 text-[12px] font-medium text-muted-foreground hover:bg-secondary/60 md:min-h-9"
      >
        Limpar filtros
      </button>
    </div>
  );
}

function FiltersPanel({
  filter,
  disciplinaFacets,
  assuntoFacets,
  bancaFacets,
  formatoFacets,
  orgaoFacets,
  cargoFacets,
  concursoFacets,
  onChange,
  onToggle,
}: {
  filter: BankFilterState;
  disciplinaFacets: { value: string; count: number }[];
  assuntoFacets: { value: string; count: number }[];
  bancaFacets: { value: string; count: number }[];
  formatoFacets: { value: string; count: number }[];
  orgaoFacets: { value: string; count: number }[];
  cargoFacets: { value: string; count: number }[];
  concursoFacets: { value: string; count: number }[];
  onChange: (patch: Partial<BankFilterState>) => void;
  onToggle: (
    key: "disciplinas" | "assuntos" | "bancas" | "formatos",
    value: string,
  ) => void;
}) {
  const panelId = useId();
  const formatoValues = formatoFacets.length
    ? formatoFacets
    : [
        { value: "multipla_escolha", count: 0 },
        { value: "certo_errado", count: 0 },
      ];
  return (
    <div className="space-y-4 p-4">
      <ChipGroup
        title="Disciplina"
        values={disciplinaFacets}
        selected={filter.disciplinas}
        onToggle={(v) => onToggle("disciplinas", v)}
      />
      <ChipGroup
        title="Banca"
        values={bancaFacets}
        selected={filter.bancas}
        onToggle={(v) => onToggle("bancas", v)}
        formatValue={(v) => v.toUpperCase()}
      />
      {filter.disciplinas.length > 0 ? (
        <div>
          <ChipGroup
            title="Assunto"
            searchable
            values={assuntoFacets}
            selected={filter.assuntos}
            onToggle={(v) => onToggle("assuntos", v)}
            formatValue={(v) =>
              v === "geral" ? "Geral / não classificado" : v
            }
          />
          <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] leading-4 text-muted-foreground">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            Classificação por assunto é aproximada (≈79% numa amostra auditada):
            use para treinar a fatia, não como diagnóstico fino.
          </p>
        </div>
      ) : (
        <div aria-label="Assunto">
          <h3 className="text-sm font-semibold">Assunto</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Escolha uma disciplina para ver os assuntos.
          </p>
        </div>
      )}
      <details className="border-t border-border pt-2">
        <summary className="cursor-pointer py-2 text-sm font-semibold">
          Mais filtros
        </summary>
        <div className="mt-3 space-y-4">
          <ChipGroup
            title="Formato"
            values={formatoValues}
            selected={filter.formatos}
            onToggle={(v) => onToggle("formatos", v)}
            formatValue={(v) =>
              v.includes("certo") ? "Certo/Errado" : "Múltipla escolha"
            }
          />

          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-1">
            <label className="space-y-1">
              <span className={labelCls}>Ano de</span>
              <input
                className={inputCls}
                inputMode="numeric"
                placeholder="2020"
                value={filter.anoMin ?? ""}
                onChange={(e) =>
                  onChange({
                    anoMin: e.target.value ? Number(e.target.value) : null,
                  })
                }
              />
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Ano até</span>
              <input
                className={inputCls}
                inputMode="numeric"
                placeholder="2026"
                value={filter.anoMax ?? ""}
                onChange={(e) =>
                  onChange({
                    anoMax: e.target.value ? Number(e.target.value) : null,
                  })
                }
              />
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Status</span>
              <select
                className={inputCls}
                value={filter.status}
                onChange={(e) =>
                  onChange({
                    status: e.target.value as BankFilterState["status"],
                  })
                }
              >
                <option value="todas">Todas</option>
                <option value="nao_respondidas">Não respondidas</option>
                <option value="respondidas">Respondidas</option>
                <option value="erradas">Erradas</option>
                <option value="favoritas">Favoritas</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Órgão</span>
              <input
                className={inputCls}
                list={`${panelId}-orgaos`}
                value={filter.orgao}
                onChange={(e) => onChange({ orgao: e.target.value })}
              />
              <datalist id={`${panelId}-orgaos`}>
                {orgaoFacets.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.count} questões
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Cargo</span>
              <input
                className={inputCls}
                list={`${panelId}-cargos`}
                value={filter.cargo}
                onChange={(e) => onChange({ cargo: e.target.value })}
              />
              <datalist id={`${panelId}-cargos`}>
                {cargoFacets.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.count} questões
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Concurso</span>
              <input
                className={inputCls}
                list={`${panelId}-concursos`}
                value={filter.concurso}
                onChange={(e) => onChange({ concurso: e.target.value })}
              />
              <datalist id={`${panelId}-concursos`}>
                {concursoFacets.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.count} questões
                  </option>
                ))}
              </datalist>
            </label>
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex min-h-11 items-center gap-2 text-[12.5px] text-foreground">
              <input
                type="checkbox"
                checked={filter.somenteAtualizadas}
                onChange={(e) =>
                  onChange({ somenteAtualizadas: e.target.checked })
                }
                className="h-4 w-4 accent-primary"
              />
              Só atualizadas
            </label>
            <label className="flex min-h-11 items-center gap-2 text-[12.5px] text-foreground">
              <input
                type="checkbox"
                checked={filter.comImagem}
                onChange={(e) => onChange({ comImagem: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              Com imagem
            </label>
            <label className="flex min-h-11 items-center gap-2 text-[12.5px] text-foreground">
              <input
                type="checkbox"
                checked={filter.comApoio}
                onChange={(e) => onChange({ comApoio: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              Com texto de apoio
            </label>
          </div>
          {!filter.somenteAtualizadas && (
            <p className="flex items-start gap-1.5 text-[11.5px] leading-4 text-muted-foreground">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              Incluindo questões marcadas para revisão de atualidade: gabarito
              pode refletir lei ou entendimento antigo.
            </p>
          )}
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function QuestionIdList({
  ids,
  emptyText,
  actionLabel,
  loading = false,
  errorText = null,
  onRetry,
  onOpen,
}: {
  ids: string[];
  emptyText: string;
  actionLabel?: string;
  /** Consulta que alimenta os ids (favoritas/revisão) ainda carregando. */
  loading?: boolean;
  /** Falha real da consulta — distinta de lista vazia. */
  errorText?: string | null;
  onRetry?: () => void;
  onOpen: (questions: BankQuestion[]) => void;
}) {
  const [questions, setQuestions] = useState<BankQuestion[]>([]);
  const [missing, setMissing] = useState(0);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!ids.length) {
      setQuestions([]);
      setMissing(0);
      setLoadingQuestions(false);
      return;
    }
    setLoadingQuestions(true);
    (async () => {
      const loaded: BankQuestion[] = [];
      let gone = 0;
      for (const id of ids.slice(0, 200)) {
        const q = await getBankQuestion(id).catch(() => null);
        if (q) loaded.push(q);
        else gone++;
      }
      if (!cancelled) {
        setQuestions(loaded);
        setMissing(gone);
        setLoadingQuestions(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(","), reloadKey]);

  if (loading) {
    return (
      <p role="status" className="text-[13px] text-muted-foreground">
        Carregando…
      </p>
    );
  }
  if (errorText) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-[13px] text-foreground">
          {errorText}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
          >
            Tentar de novo
          </button>
        )}
      </div>
    );
  }
  if (!ids.length) {
    return <p className="text-[13px] text-muted-foreground">{emptyText}</p>;
  }
  if (loadingQuestions && questions.length === 0) {
    return (
      <p role="status" className="text-[13px] text-muted-foreground">
        Carregando as questões…
      </p>
    );
  }
  return (
    <div className="space-y-2.5">
      {actionLabel && questions.length > 0 && (
        <button
          type="button"
          onClick={() => onOpen(questions)}
          className="flex h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 md:h-9"
        >
          <Play size={14} /> {actionLabel} ({questions.length})
        </button>
      )}
      {missing > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[12px] text-muted-foreground">
            {missing} questão(ões) não estão na versão atual da base (podem ter
            sido removidas numa atualização); o registro delas continua no seu
            histórico.
          </p>
          <button
            type="button"
            onClick={() => setReloadKey((n) => n + 1)}
            className="flex h-11 items-center rounded-[9px] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
          >
            Tentar de novo
          </button>
        </div>
      )}
      {questions.map((q) => (
        <button
          key={q.id}
          type="button"
          onClick={() => onOpen([q])}
          className="apple-card block w-full p-3.5 text-left transition-colors hover:bg-secondary/30"
        >
          <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
            {bankLabel(q)}
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {q.disciplina}
            {q.assunto &&
              ` · ${q.assunto === "geral" ? "Geral / não classificado" : q.assunto}`}
          </p>
          <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-foreground">
            {q.enunciado}
          </p>
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function BankStats({ attempts }: { attempts: LocalBaseAttempt[] }) {
  const byDisciplina = useMemo(
    () => groupStats(attempts, (a) => a.disciplina),
    [attempts],
  );
  const byBanca = useMemo(
    () => groupStats(attempts, (a) => a.banca),
    [attempts],
  );

  const byAssunto = useMemo(
    () => groupStats(attempts, (a) => a.assunto ?? "Sem assunto"),
    [attempts],
  );
  const byFormato = useMemo(
    () =>
      groupStats(attempts, (a) =>
        a.formato === "certo_errado"
          ? "Certo e errado"
          : a.formato === "multipla_escolha"
            ? "Múltipla escolha"
            : "Sem formato",
      ),
    [attempts],
  );
  const timed = attempts.filter((a) => (a.seconds ?? 0) > 0);
  const averageSeconds = timed.length
    ? Math.round(
        timed.reduce((total, a) => total + (a.seconds ?? 0), 0) / timed.length,
      )
    : null;

  if (!attempts.length) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <BarChart3 size={15} /> Nenhuma tentativa da base ainda. Resolva
        questões no treino para ver acerto por disciplina e banca.
      </p>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <StatsCard title="Por disciplina" rows={byDisciplina} />
      <StatsCard title="Por banca" rows={byBanca} />
      <StatsCard title="Por assunto" rows={byAssunto} />
      <StatsCard title="Por formato" rows={byFormato} />
      {averageSeconds !== null && (
        <p className="text-sm text-muted-foreground">
          Tempo médio: {averageSeconds} s em {timed.length} tentativas
          cronometradas.
        </p>
      )}
      <p className="flex items-start gap-1.5 text-[11.5px] leading-4 text-muted-foreground lg:col-span-2">
        <History size={12} className="mt-0.5 shrink-0" />
        Só tentativas da Base SOE (source=base). Fatias com menos de 10
        tentativas são amostra pequena: o percentual oscila muito.
      </p>
    </div>
  );
}

function groupStats(
  attempts: LocalBaseAttempt[],
  key: (a: LocalBaseAttempt) => string,
) {
  const map = new Map<string, { total: number; correct: number }>();
  for (const attempt of attempts) {
    const name = key(attempt) || "—";
    const row = map.get(name) ?? { total: 0, correct: 0 };
    row.total++;
    if (attempt.correct) row.correct++;
    map.set(name, row);
  }
  return [...map.entries()]
    .map(([name, row]) => ({ name, ...row }))
    .sort((a, b) => b.total - a.total);
}

function StatsCard({
  title,
  rows,
}: {
  title: string;
  rows: { name: string; total: number; correct: number }[];
}) {
  return (
    <Card className="p-4">
      <SectionLabel>{title}</SectionLabel>
      <ul className="mt-2.5 space-y-2">
        {rows.map((row) => {
          const pct = Math.round((row.correct / row.total) * 100);
          return (
            <li key={row.name}>
              <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                <span className="min-w-0 truncate font-medium text-foreground">
                  {row.name}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {row.correct}/{row.total} · {pct}%
                  {row.total < 10 && " · amostra pequena"}
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
