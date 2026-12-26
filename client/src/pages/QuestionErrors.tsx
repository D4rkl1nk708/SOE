import { Link } from "wouter";
import { isCorrectAnswer } from "@shared/questionBank";
import { readJson, writeJson } from "@/lib/safeStorage";
import { bankKey } from "@/lib/bankOwner";
import { useSearch } from "wouter";
import { invalidateStudyState } from "@/lib/studyState";
import { useState, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import {
  Star,
  XCircle,
  Trash2,
  Filter,
  Brain,
  BookOpen,
  AlertTriangle,
  BookMarked,
  Crosshair,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Key,
  X,
  CheckCircle2,
  RefreshCw,
  Lightbulb,
  Search,
  CreditCard,
  Zap,
  ArrowRight,
  Info,
  Check,
  Clock,
  Calendar,
  Layers,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LessonStudio } from "@/components/learning/LessonStudio";
import {
  isHighConfidenceError,
  normalizeQuestionErrorReview,
  questionErrorRetestDue,
} from "@shared/errorNotebook";
import { confidenceLabel } from "@shared/feedbackMode";
import { gabaritoChangedSince } from "@shared/questionBank";
import {
  BankQuestionImage,
  moveBankRadioFocus,
} from "@/components/question-bank/QuestionRunner";
import { getBankQuestion } from "@/components/question-bank/bankApi";
import { ERROR_INTERVENTIONS } from "@shared/tutorPolicy";
import { localDayISO } from "@shared/localDay";

const PAGE_SIZE = 200;

const ORIGIN_LABELS = {
  attention: { label: "Atenção", color: "#f59e0b" },
  forgetting: { label: "Esquecimento", color: "#3b82f6" },
  theory: { label: "Teoria", color: "#8b5cf6" },
  trap: { label: "Pegadinha", color: "#ef4444" },
};
/** Origem do erro no caderno (snapshot da base se identifica). */
const SOURCE_LABELS: Record<string, string> = {
  base: "Base SOE",
  browser: "Browser",
  manual: "Manual",
  mined: "Garimpada",
};
const ORIGIN_ICONS: Record<string, any> = {
  attention: AlertTriangle,
  forgetting: Brain,
  theory: BookMarked,
  trap: Crosshair,
};

const KEY_STORAGE = "soe_ai_apikey";
const PROV_STORAGE = "soe_ai_provider";
function loadSavedKey() {
  try {
    return localStorage.getItem(KEY_STORAGE) || "";
  } catch {
    return "";
  }
}
function loadSavedProvider(): "gemini" | "openai" | "claude" {
  try {
    return (localStorage.getItem(PROV_STORAGE) as any) || "gemini";
  } catch {
    return "gemini";
  }
}

function MD({ text }: { text: string }) {
  return (
    <div className="text-sm leading-relaxed" style={{ color: "var(--app-fg)" }}>
      {text.split("\n").map((line, i) => {
        const parts = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <div key={i} className={line.trim() === "" ? "h-4" : "mb-1"}>
            {parts.map((p, j) =>
              p.startsWith("**") && p.endsWith("**") ? (
                <strong key={j} className="text-[var(--primary)] font-black">
                  {p.slice(2, -2)}
                </strong>
              ) : (
                <span key={j} className="opacity-90">
                  {p}
                </span>
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}

function AIActionButton({
  label,
  doneLabel,
  icon: Icon,
  color,
  loading,
  done,
  onClick,
}: {
  label: string;
  doneLabel: string;
  icon: any;
  color: string;
  loading: boolean;
  done: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      aria-busy={loading}
      className={`group flex min-h-11 items-center justify-center gap-1.5 rounded-md border px-2.5 py-2 text-[9px] font-bold uppercase tracking-wider transition-all md:min-h-9 ${done ? "border-transparent" : "border-border/70"}`}
      style={{
        background: done ? `${color}15` : "var(--stat-bg)",
        color: done ? color : "var(--muted-text)",
        opacity: loading ? 0.6 : 1,
      }}
    >
      {loading ? (
        <RefreshCw size={12} className="animate-spin" />
      ) : (
        <Icon size={12} className={done ? "" : "opacity-30"} />
      )}
      {loading ? "Processando..." : done ? doneLabel : label}
    </button>
  );
}

function AIResultPanel({
  title,
  color,
  icon: Icon,
  content,
  date,
}: {
  title: string;
  color: string;
  icon: any;
  content: string;
  date?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div
      className="rounded-2xl overflow-hidden border transition-all"
      style={{ borderColor: `${color}30`, background: `${color}05` }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center gap-3 p-4 transition-colors hover:bg-secondary/40 md:min-h-9"
      >
        <Icon size={16} style={{ color }} className="shrink-0" />
        <span
          className="font-black text-[10px] uppercase tracking-widest flex-1 text-left"
          style={{ color }}
        >
          {title}
        </span>
        {date && (
          <span className="text-[9px] font-bold opacity-30 uppercase tracking-widest">
            {new Date(date).toLocaleDateString("pt-BR")}
          </span>
        )}
        {open ? (
          <ChevronUp size={14} className="opacity-20" />
        ) : (
          <ChevronDown size={14} className="opacity-20" />
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="px-5 pb-5 pt-1 border-t border-border/70">
              <MD text={content} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const causes = [
  ["conceito", "Conteúdo"],
  ["literalidade", "Literalidade"],
  ["leitura", "Leitura do enunciado"],
  ["desatencao", "Distração"],
  ["banca", "Estilo da banca"],
  ["tempo", "Tempo"],
  ["chute", "Chute"],
] as const;

type NotebookView = {
  discipline: string;
  topic: string;
  origin: keyof typeof ORIGIN_LABELS | "";
  pagination: { key: string; offset: number };
  expanded: number | null;
};
const lastNotebookView = new Map<number, NotebookView>();

export default function QuestionErrors() {
  const me = trpc.auth.me.useQuery();
  const profile = me.data?.id;
  const search = useSearch();
  return profile ? (
    <ProfileErrors
      key={profile + ":" + search}
      profile={profile}
      search={search}
    />
  ) : me.isLoading ? (
    <p role="status">Abrindo caderno…</p>
  ) : (
    <button type="button" onClick={() => void me.refetch()}>
      Não foi possível abrir o caderno. Tentar novamente
    </button>
  );
}

function ProfileErrors({
  profile,
  search,
}: {
  profile: number;
  search: string;
}) {
  const [previous] = useState(() =>
    !search ? lastNotebookView.get(profile) : undefined,
  );
  const [filterDisc, setFilterDisc] = useState(previous?.discipline ?? "");
  const [filterTopic, setFilterTopic] = useState(previous?.topic ?? "");
  const [filterOrigin, setFilterOrigin] = useState<
    keyof typeof ORIGIN_LABELS | ""
  >(previous?.origin ?? "");
  const [pagination, setPagination] = useState(
    previous?.pagination ?? { key: "", offset: 0 },
  );
  const [expanded, setExpanded] = useState<number | null>(
    previous?.expanded ?? null,
  );
  useEffect(() => {
    if (!search)
      lastNotebookView.set(profile, {
        discipline: filterDisc,
        topic: filterTopic,
        origin: filterOrigin,
        pagination,
        expanded,
      });
  }, [
    expanded,
    filterDisc,
    filterOrigin,
    filterTopic,
    pagination,
    profile,
    search,
  ]);
  // Refazer com gabarito oculto: escolha local até conferir.
  const [redo, setRedo] = useState<{
    id: number;
    chosen: string | null;
    revealed: boolean;
  } | null>(null);
  // Erros da base cujo gabarito atual difere do gravado (selo A3).
  const [gabaritoCorrigidoIds, setGabaritoCorrigidoIds] = useState<Set<number>>(
    new Set(),
  );
  const [deleting, setDeleting] = useState<number | null>(null);
  const [lessonFor, setLessonFor] = useState<{
    topicName: string;
    disciplineName: string;
    context: string;
  } | null>(null);

  const [loadingAction, setLoadingAction] = useState<{
    id: number;
    action: string;
  } | null>(null);

  const [filterCause, setFilterCause] = useState(() =>
    search
      ? ""
      : readJson<string>(bankKey("soe-error-cause-filter", profile), ""),
  );
  const utils = trpc.useUtils();
  const favorites = trpc.study.listQuestionBookmarks.useQuery();
  const toggleFavorite = trpc.study.toggleQuestionBookmark.useMutation({
    onSuccess: () => void utils.study.listQuestionBookmarks.invalidate(),
    onError: () =>
      toast.error("Falha ao atualizar favoritas. Tente novamente."),
  });
  const bookmarked = new Set(favorites.data?.map((row) => row.questionId));
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  const { data: disciplines } = trpc.discipline.list.useQuery();
  const { data: topicsData } = trpc.topic.list.useQuery({});
  const topics = (topicsData as any)?.topics ?? [];
  const updateFilterCause = (value: string) => {
    setFilterCause(value);
    if (profile) writeJson(bankKey("soe-error-cause-filter", profile), value);
  };

  const params = new URLSearchParams(search);
  const linkedErrorId = Number(params.get("errorId"));
  const requestedIds = [params.get("erros"), params.get("errorId")]
    .flatMap((value) => value?.split(",") ?? [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .slice(0, PAGE_SIZE);
  const isFocusedNotebook = requestedIds.length > 0;
  useEffect(() => {
    setFilterCause(
      profile && !isFocusedNotebook
        ? readJson(bankKey("soe-error-cause-filter", profile), "")
        : "",
    );
  }, [profile, isFocusedNotebook]);
  const cause = causes.find(([id]) => id === filterCause)?.[0];
  const filters = {
    disciplineKey: filterDisc || undefined,
    cause,
    topicKey: filterTopic || undefined,
    errorOrigin: filterOrigin || undefined,
    ids: requestedIds.length ? requestedIds : undefined,
  };
  const hasActiveFilters = Object.values(filters).some(Boolean);
  const filterKey = JSON.stringify(filters);
  const offset = pagination.key === filterKey ? pagination.offset : 0;
  const goToPage = (nextOffset: number) => {
    setExpanded(null);
    setRedo(null);
    setPagination({ key: filterKey, offset: nextOffset });
    document
      .getElementById("question-errors-results")
      ?.scrollIntoView({ block: "start" });
  };
  const {
    data: errorsPage,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = trpc.questionError.list.useQuery({
    ...filters,
    includeSummary: true,
    limit: PAGE_SIZE,
    offset,
  });
  const errors = errorsPage?.items ?? [];
  const summary = errorsPage?.summary;
  const filterTopics =
    summary?.disciplines.find((d) => d.id === filterDisc)?.topics ?? [];
  useEffect(() => {
    if (expanded && errorsPage?.items.some((error) => error.id === expanded)) {
      document
        .getElementById("notebook-error-" + expanded)
        ?.scrollIntoView?.({ block: "start" });
    }
  }, [expanded, errorsPage]);
  useEffect(() => {
    if (pagination.key !== filterKey) {
      setPagination({ key: filterKey, offset: 0 });
    } else if (errorsPage && offset > 0 && errorsPage.items.length === 0) {
      setPagination({
        key: filterKey,
        offset: Math.max(
          0,
          Math.floor((errorsPage.total - 1) / PAGE_SIZE) * PAGE_SIZE,
        ),
      });
    }
  }, [errorsPage, filterKey, offset, pagination.key]);

  const aiSettings = (stats?.settings as any) || {};
  const dbApiKey = aiSettings.aiApiKey || "";
  const dbProvider = aiSettings.aiProvider || "gemini";

  // v6.9.11 (B6/4.10): causa do erro em 1 toque (opcional, nunca bloqueia).
  const setCause = trpc.questionError.setCause.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "attempt");
    },
    onError: (error) => toast.error(error.message),
  });

  // Caderno vivo: estado e re-teste do mesmo erro, em 1 toque.
  const setReviewState = trpc.questionError.setReviewState.useMutation({
    onSuccess: (result) => {
      void invalidateStudyState(utils, "attempt");
      const state = result.error?.reviewState;
      toast.success(
        state === "superado"
          ? "Erro marcado como superado."
          : state === "revisado"
            ? "Revisado. Re-teste agendado em 3 dias."
            : "Pendente. Re-teste agendado em 1 dia.",
      );
    },
    onError: (error) => toast.error(error.message),
  });

  // Deep link do recado de re-teste: abre o erro cobrado.
  useEffect(() => {
    if (Number.isSafeInteger(linkedErrorId) && linkedErrorId > 0)
      setExpanded(linkedErrorId);
  }, [linkedErrorId]);

  const recordIntervention = trpc.questionError.recordIntervention.useMutation({
    onSuccess: () => utils.questionError.list.invalidate(),
    onError: (error) => toast.error(error.message),
  });

  const deleteError = trpc.questionError.delete.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "attempt");
      toast.success("Questão removida.");
      setDeleting(null);
    },
    onError: () => {
      toast.error("Erro ao remover.");
      setDeleting(null);
    },
  });

  const analyzeMut = trpc.questionError.analyze.useMutation({
    onSuccess: () => {
      setLoadingAction(null);
      refetch();
      toast.success("Diagnóstico salvo!");
    },
    onError: (e) => {
      setLoadingAction(null);
      toast.error(e.message);
    },
  });
  const revisionTipMut = trpc.questionError.revisionTip.useMutation({
    onSuccess: () => {
      setLoadingAction(null);
      refetch();
      toast.success("Dica de revisão salva!");
    },
    onError: (e) => {
      setLoadingAction(null);
      toast.error(e.message);
    },
  });
  const similarMut = trpc.questionError.similarQuestions.useMutation({
    onSuccess: () => {
      setLoadingAction(null);
      refetch();
      toast.success("Questões similares salvas!");
    },
    onError: (e) => {
      setLoadingAction(null);
      toast.error(e.message);
    },
  });
  // Item 7 (v6.9.4): flashcards de lei seca a partir dos erros, sem IA.
  const bulkFlashcards = trpc.flashcard.generateFromErrors.useMutation({
    onSuccess: (result) => {
      toast.success(
        `${result.created} flashcard(s) criado(s)` +
          (result.skipped > 0
            ? ` · ${result.skipped} já existiam (sem duplicar).`
            : "."),
      );
    },
    onError: (error) => toast.error(error.message),
  });

  const flashcardMut = trpc.questionError.generateFlashcard.useMutation({
    onSuccess: (d) => {
      setLoadingAction(null);
      refetch();
      toast.success("Flashcard criado!");
    },
    onError: (e) => {
      setLoadingAction(null);
      toast.error(e.message);
    },
  });

  const discName = (id: number) =>
    (disciplines as any[])?.find((d: any) => d.id === id)?.name ?? "Disciplina";
  const topicName = (id: number) =>
    topics.find((t: any) => t.id === id)?.name ?? "Tema";
  // Erro da base sem mapeamento (ids 0): disciplina/assunto do snapshot.
  const discLabel = (e: any) =>
    e.disciplineId > 0
      ? discName(e.disciplineId)
      : e.bankDisciplina || "Base SOE";
  const topicLabel = (e: any) =>
    e.topicId > 0 ? topicName(e.topicId) : e.bankAssunto || "";

  const causeScopes = summary?.scopes ?? [];
  const scopeParams = new URLSearchParams({
    causa: filterCause,
    ineditas: "1",
  });
  for (const key of causeScopes) scopeParams.append("temaRevisao", key);

  // Selo A3: ao abrir um erro da base, confere o gabarito vigente no
  // pacote contra o hash gravado na resposta.
  useEffect(() => {
    if (!expanded) return;
    const error: any = errors.find((e: any) => e.id === expanded);
    const storedHash = error?.bankRef?.gabaritoHash;
    const qid = String(error?.questionId ?? "");
    if (!storedHash || !qid.startsWith("base:")) return;
    let cancelled = false;
    void getBankQuestion(qid.replace(/^base:/, ""))
      .then((question) => {
        if (cancelled || !question) return;
        if (gabaritoChangedSince(storedHash, question)) {
          setGabaritoCorrigidoIds((prev) => new Set(prev).add(expanded));
        }
      })
      .catch(() => {
        /* base indisponível: sem selo, sem quebrar o caderno */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  const callAI = (
    id: number,
    action:
      | "analyze"
      | "revisionTip"
      | "similarQuestions"
      | "generateFlashcard",
  ) => {
    if (!dbApiKey) {
      toast.error("Configuração de IA ausente no Perfil!");
      return;
    }
    setLoadingAction({ id, action });
    setExpanded(id);
    const args = { id, apiKey: dbApiKey, provider: dbProvider };

    if (action === "analyze") analyzeMut.mutate(args);
    else if (action === "revisionTip") revisionTipMut.mutate(args);
    else if (action === "similarQuestions") similarMut.mutate(args);
    else if (action === "generateFlashcard") flashcardMut.mutate(args);
  };

  const isActionLoading = (id: number, action: string) =>
    loadingAction?.id === id && loadingAction?.action === action;

  return (
    <div className="space-y-5 animate-in fade-in duration-700">
      <div className="soe-card relative overflow-hidden flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
        <div className="absolute top-0 right-0 w-64 h-64 bg-rose-500 opacity-[0.03] blur-[100px] -mr-32 -mt-32" />

        <div className="space-y-2 relative">
          <div className="flex items-center gap-3">
            <div className="rounded-md bg-rose-500/10 p-1.5 text-rose-500">
              <XCircle size={15} />
            </div>
            <h2 className="text-xl font-semibold tracking-tight">
              Questões erradas
            </h2>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Revise o erro, entenda a causa e gere reforço com IA.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`flex items-center gap-2 rounded-md border px-3 py-2 ${dbApiKey ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-500" : "border-rose-500/20 bg-rose-500/5 text-rose-500"}`}
          >
            <Zap size={13} />
            <span className="text-[9px] font-bold uppercase tracking-wider">
              {dbApiKey ? `IA ativa · ${dbProvider}` : "IA desativada"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => bulkFlashcards.mutate({})}
            disabled={bulkFlashcards.isPending || errors.length === 0}
            aria-busy={bulkFlashcards.isPending}
            className="flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary/30 px-3 py-2 text-[9px] font-bold uppercase tracking-wider text-foreground hover:bg-secondary/60 disabled:opacity-40 md:min-h-9"
            title="Um card por erro: frente = assertiva curta; verso = gabarito + resolução"
          >
            <Layers size={13} />
            {bulkFlashcards.isPending ? "Gerando…" : "Gerar flashcards"}
          </button>
        </div>
      </div>

      {(() => {
        const queue = summary?.queue ?? [];
        if (queue.length === 0) return null;
        return (
          <div className="soe-card space-y-2 p-4">
            <p className="text-[10px] font-black uppercase tracking-widest text-[var(--primary)]">
              Fila de reteste variante
            </p>
            {queue.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={() => {
                  goToPage(row.offset);
                  setExpanded(row.id);
                }}
                className="flex min-h-11 w-full flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/20 px-3 py-2 text-left text-[11px] md:min-h-9"
              >
                <span className="font-bold">{row.label}</span>
                {row.highConfidence && (
                  <span className="rounded-full border border-rose-500/40 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-rose-500">
                    Erro seguro
                  </span>
                )}
                <span className="opacity-60">{row.reason}</span>
              </button>
            ))}
          </div>
        );
      })()}

      <section
        className="soe-card flex flex-wrap items-end gap-3 p-4"
        aria-label="Revisão por causa"
      >
        <label className="grid gap-1 text-sm">
          Causa dos erros
          <select
            value={filterCause}
            onChange={(event) => updateFilterCause(event.target.value)}
            className="min-h-11 rounded-md border border-border bg-background px-2"
          >
            <option value="">Todas as causas</option>
            {causes.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {causeScopes.length > 0 && (
          <Link
            href={"/questoes?" + scopeParams}
            className="inline-flex min-h-11 items-center px-3 text-sm font-medium text-primary"
          >
            Treinar inéditas por causa
          </Link>
        )}
      </section>
      <div className="soe-card grid grid-cols-1 gap-3 p-4 md:grid-cols-4">
        <div className="md:col-span-1 space-y-2">
          <label
            htmlFor="question-errors-filter-disc"
            className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground"
          >
            Disciplina
          </label>
          <select
            id="question-errors-filter-disc"
            value={filterDisc}
            onChange={(e) => {
              setFilterDisc(e.target.value);
              setFilterTopic("");
            }}
            className="h-11 w-full rounded-md border border-border bg-secondary/30 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary md:h-9"
          >
            <option value="">Todas as Matérias</option>
            {summary?.disciplines.map((d) => (
              <option
                key={d.id}
                value={d.id}
                className="bg-card text-foreground"
              >
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-1 space-y-2">
          <label
            htmlFor="question-errors-filter-topic"
            className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground"
          >
            Assunto
          </label>
          <select
            id="question-errors-filter-topic"
            value={filterTopic}
            onChange={(e) => setFilterTopic(e.target.value)}
            disabled={!filterDisc}
            className="h-11 w-full rounded-md border border-border bg-secondary/30 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary disabled:opacity-40 md:h-9"
          >
            <option value="">Todos os Temas</option>
            {filterTopics.map((t: any) => (
              <option
                key={t.id}
                value={t.id}
                className="bg-card text-foreground"
              >
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-1 space-y-2">
          <label
            htmlFor="question-errors-filter-origin"
            className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground"
          >
            Natureza do Erro
          </label>
          <select
            id="question-errors-filter-origin"
            value={filterOrigin}
            onChange={(e) =>
              setFilterOrigin(e.target.value as typeof filterOrigin)
            }
            className="h-11 w-full rounded-md border border-border bg-secondary/30 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary md:h-9"
          >
            <option value="">Qualquer Origem</option>
            {Object.entries(ORIGIN_LABELS).map(([id, info]) => (
              <option key={id} value={id} className="bg-card text-foreground">
                {info.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end pb-1 px-1">
          <button
            type="button"
            onClick={() => {
              setFilterDisc("");
              setFilterTopic("");
              setFilterOrigin("");
              updateFilterCause("");
              setPagination({ key: "", offset: 0 });
            }}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-border bg-secondary/30 text-[9px] font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground md:min-h-9"
          >
            <RefreshCw size={14} /> Limpar Filtros
          </button>
        </div>
      </div>

      <div id="question-errors-results" className="!mt-0 scroll-mt-4" />
      {isLoading ? (
        <div className="py-20 text-center space-y-4">
          <div className="w-12 h-12 rounded-full border-4 border-[var(--primary)]/10 border-t-[var(--primary)] animate-spin mx-auto" />
          <p className="opacity-30 font-black uppercase text-[10px] tracking-widest">
            Sincronizando banco de erros...
          </p>
        </div>
      ) : isError ? (
        <div role="alert" className="soe-card space-y-3 p-6 text-center">
          <p className="text-sm font-semibold">
            Não foi possível carregar os erros
          </p>
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-4 text-sm"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Tentar novamente
          </button>
        </div>
      ) : errors.length === 0 ? (
        <div className="soe-card flex flex-col items-center justify-center gap-3 border-dashed p-12 text-center">
          <CheckCircle2 size={26} className="text-muted-foreground/40" />
          <p className="text-sm font-semibold">
            {hasActiveFilters
              ? "Nenhum erro encontrado para este recorte"
              : "Nenhum erro registrado"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {hasActiveFilters
              ? "Ajuste os filtros ou abra o caderno completo."
              : "Suas questões incorretas aparecerão aqui automaticamente."}
          </p>
          {requestedIds.length > 0 && (
            <Link
              href="/question-errors"
              className="text-sm font-medium text-primary"
            >
              Abrir caderno completo
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold text-muted-foreground">
              {errorsPage?.total ?? errors.length} questões encontradas
              {summary &&
                ` · ${summary.due} reteste(s) vencido(s) · ${summary.overcome} superado(s)`}
            </span>
            <span className="text-[9px] text-muted-foreground/60">
              clique em detalhes para ver alternativas e IA
            </span>
          </div>

          {errors.map((e) => {
            const isExpanded = expanded === e.id;
            const originInfo = e.errorOrigin
              ? ORIGIN_LABELS[e.errorOrigin]
              : null;
            const OriginIcon = e.errorOrigin
              ? ORIGIN_ICONS[e.errorOrigin]
              : null;
            const hasAnalysis = !!(e as any).aiAnalysis;
            const hasTip = !!(e as any).aiRevisionTip;
            const hasSimilar = !!(e as any).aiSimilarQuestions;
            const hasFlashcard = !!(e as any).aiFlashcardGenerated;

            return (
              <div
                key={e.id}
                id={"notebook-error-" + e.id}
                className={`soe-card group overflow-hidden transition-all duration-300 ${isExpanded ? "border-[var(--primary-border)] shadow-2xl shadow-[var(--primary-shadow)]/5" : "hover:border-border"}`}
              >
                <div className="p-5">
                  <div className="flex flex-col md:flex-row items-start gap-6">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-rose-500/10 bg-rose-500/5 text-rose-500">
                      <XCircle size={16} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex flex-wrap items-center gap-2">
                          {e.banca && (
                            <span className="px-3 py-1 rounded-xl bg-secondary/40 border border-border/70 text-[9px] font-black uppercase tracking-widest opacity-60">
                              {e.banca}
                            </span>
                          )}
                          {e.year && (
                            <span className="px-3 py-1 rounded-xl bg-secondary/40 border border-border/70 text-[9px] font-black uppercase tracking-widest opacity-60">
                              {e.year}
                            </span>
                          )}
                          {(e as any).source &&
                            SOURCE_LABELS[(e as any).source] && (
                              <span
                                className={`px-3 py-1 rounded-xl border text-[9px] font-black uppercase tracking-widest ${
                                  (e as any).source === "base"
                                    ? "border-primary/40 bg-primary/10 text-primary"
                                    : "border-border/70 bg-secondary/40 opacity-60"
                                }`}
                              >
                                {SOURCE_LABELS[(e as any).source]}
                              </span>
                            )}
                          {gabaritoCorrigidoIds.has(e.id) && (
                            <span className="px-3 py-1 rounded-xl border border-amber-500/40 bg-amber-500/10 text-[9px] font-black uppercase tracking-widest text-amber-600">
                              gabarito corrigido desde sua resposta
                            </span>
                          )}
                          {originInfo && OriginIcon && (
                            <span
                              className="px-3 py-1 rounded-xl flex items-center gap-2 text-[9px] font-black uppercase tracking-widest border"
                              style={{
                                background: `${originInfo.color}15`,
                                borderColor: `${originInfo.color}25`,
                                color: originInfo.color,
                              }}
                            >
                              <OriginIcon size={12} /> {originInfo.label}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 opacity-30">
                          <Clock size={12} />
                          <span className="text-[9px] font-black uppercase tracking-widest">
                            {new Date(
                              e.lastWrongAt ?? e.createdAt,
                            ).toLocaleDateString("pt-BR")}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest">
                          <span className="text-[var(--primary)]">
                            {discLabel(e)}
                          </span>
                          {topicLabel(e) && (
                            <>
                              <ArrowRight size={10} className="opacity-20" />
                              <span className="opacity-60">
                                {topicLabel(e)}
                              </span>
                            </>
                          )}
                          {e.disciplineId === 0 &&
                            (e as any).source === "base" && (
                              <span className="normal-case tracking-normal opacity-50">
                                (sem tópico correspondente no seu edital)
                              </span>
                            )}
                        </div>
                        <p className="line-clamp-3 text-sm font-semibold leading-relaxed">
                          {e.statement}
                        </p>
                        {e.statementPending && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-600">
                            Enunciado pendente
                          </span>
                        )}
                      </div>

                      {/* v6.9.11 (B3/B6): explicação do aluno + causa em 1 toque. */}
                      {(e as any).explanation && (
                        <p className="rounded-md border border-border/60 bg-secondary/20 px-2.5 py-2 text-[11px] italic leading-5 opacity-70">
                          “{(e as any).explanation}”
                        </p>
                      )}
                      {(() => {
                        const review = normalizeQuestionErrorReview(e as any);
                        const due = questionErrorRetestDue(
                          e as any,
                          localDayISO(),
                        );
                        const stateButton = (
                          action: "pendente" | "revisado" | "superado",
                          label: string,
                        ) => (
                          <button
                            key={action}
                            type="button"
                            aria-pressed={review.reviewState === action}
                            onClick={() =>
                              setReviewState.mutate({ id: e.id, action })
                            }
                            disabled={setReviewState.isPending}
                            className="inline-flex min-h-11 items-center rounded-full border px-3 py-0.5 text-[9px] font-bold uppercase tracking-wider transition-colors md:min-h-9 disabled:opacity-40"
                            style={{
                              borderColor:
                                review.reviewState === action
                                  ? "var(--primary)"
                                  : "var(--border)",
                              color:
                                review.reviewState === action
                                  ? "var(--primary)"
                                  : "var(--muted-foreground)",
                              background:
                                review.reviewState === action
                                  ? "color-mix(in srgb, var(--primary) 10%, transparent)"
                                  : "transparent",
                            }}
                          >
                            {label}
                          </button>
                        );
                        return (
                          <div
                            className="flex flex-wrap items-center gap-1.5"
                            role="group"
                            aria-label="Estado do erro"
                          >
                            <span className="text-[9px] font-black uppercase tracking-widest opacity-40">
                              Estado:
                            </span>
                            {stateButton("pendente", "Pendente")}
                            {stateButton("revisado", "Revisado")}
                            {stateButton("superado", "Superado")}
                            <span
                              className={`text-[9px] font-semibold uppercase tracking-wider ${due ? "text-rose-500" : "opacity-50"}`}
                            >
                              {review.reviewState === "superado"
                                ? "sem re-teste agendado"
                                : due
                                  ? "re-teste vencido: refaça e marque"
                                  : `re-teste em ${review.retestDueAt?.split("-").reverse().join("/") ?? ""}`}
                            </span>
                            {due && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewState.mutate({
                                      id: e.id,
                                      action: "acertei",
                                    })
                                  }
                                  disabled={setReviewState.isPending}
                                  className="inline-flex min-h-11 items-center rounded-full border px-3 py-0.5 text-[9px] font-bold uppercase tracking-wider transition-colors md:min-h-9 border-emerald-500/40 text-emerald-600 disabled:opacity-40"
                                >
                                  Acertei no re-teste
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewState.mutate({
                                      id: e.id,
                                      action: "errei",
                                    })
                                  }
                                  disabled={setReviewState.isPending}
                                  className="inline-flex min-h-11 items-center rounded-full border px-3 py-0.5 text-[9px] font-bold uppercase tracking-wider transition-colors md:min-h-9 border-rose-500/40 text-rose-500 disabled:opacity-40"
                                >
                                  Errei de novo
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })()}
                      <div
                        className="flex flex-wrap items-center gap-1.5"
                        role="group"
                        aria-label="Causa do erro"
                      >
                        <span className="text-[9px] font-black uppercase tracking-widest opacity-40">
                          Causa:
                        </span>
                        {causes.map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={(e as any).cause === value}
                            onClick={() =>
                              setCause.mutate({ id: e.id, cause: value })
                            }
                            className="inline-flex min-h-11 items-center rounded-full border px-3 py-0.5 text-[9px] font-bold uppercase tracking-wider transition-colors md:min-h-9"
                            style={{
                              borderColor:
                                (e as any).cause === value
                                  ? "var(--primary)"
                                  : "var(--border)",
                              color:
                                (e as any).cause === value
                                  ? "var(--primary)"
                                  : "var(--muted-foreground)",
                              background:
                                (e as any).cause === value
                                  ? "color-mix(in srgb, var(--primary) 10%, transparent)"
                                  : "transparent",
                            }}
                          >
                            {label}
                          </button>
                        ))}
                        {(e as any).cause && (
                          <span className="text-[9px] font-semibold uppercase tracking-wider opacity-50">
                            ordena o deck de erros
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isHighConfidenceError(e as any) && (
                          <span className="rounded-full border border-rose-500/40 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-rose-500">
                            Erro seguro · reteste variante prioritário
                          </span>
                        )}
                        {(e as any).confidence && (
                          <span className="text-[9px] font-semibold uppercase tracking-wider opacity-50">
                            confiança: {confidenceLabel((e as any).confidence)}
                            {(e as any).chosenDistractor || e.userAnswer
                              ? ` · distrator ${(e as any).chosenDistractor ?? e.userAnswer}`
                              : ""}
                          </span>
                        )}
                        {ERROR_INTERVENTIONS.map((item) => {
                          const used = (
                            ((e as any).errorInterventions ?? []) as any[]
                          ).filter((use) => use.kind === item.kind).length;
                          return (
                            <button
                              key={item.kind}
                              type="button"
                              disabled={recordIntervention.isPending}
                              onClick={() => {
                                recordIntervention.mutate({
                                  id: e.id,
                                  kind: item.kind,
                                });
                                if (item.kind === "por_que_errei") {
                                  callAI(e.id, "analyze");
                                } else if (item.kind === "exemplo") {
                                  callAI(e.id, "similarQuestions");
                                } else {
                                  callAI(e.id, "revisionTip");
                                }
                              }}
                              className="inline-flex min-h-11 items-center rounded-full border px-3 py-0.5 text-[9px] font-bold uppercase tracking-wider transition-colors md:min-h-9 border-border text-muted-foreground hover:text-foreground disabled:opacity-40"
                            >
                              {item.label}
                              {used > 0 ? ` (${used})` : ""}
                            </button>
                          );
                        })}
                      </div>

                      {e.userAnswer &&
                        e.correctAnswer &&
                        !(redo?.id === e.id && !redo.revealed) && (
                          <div className="flex w-fit flex-wrap items-center gap-3 rounded-md border border-border bg-secondary/20 p-2.5">
                            <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-rose-500">
                              <div className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                              Você: {e.userAnswer}
                            </div>
                            <div className="w-px h-3 bg-secondary/60" />
                            <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-emerald-500">
                              <div className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Gabarito: {e.correctAnswer}
                            </div>
                          </div>
                        )}
                    </div>
                  </div>

                  <div className="mt-5 flex flex-col items-center justify-between gap-3 border-t border-border pt-4 sm:flex-row">
                    <div className="grid w-full grid-cols-2 gap-1.5 sm:w-auto lg:grid-cols-5">
                      <AIActionButton
                        label="Analisar"
                        doneLabel="Re-analisar"
                        icon={Brain}
                        color="#8b5cf6"
                        loading={isActionLoading(e.id, "analyze")}
                        done={hasAnalysis}
                        onClick={() => callAI(e.id, "analyze")}
                      />
                      <AIActionButton
                        label="Estratégia"
                        doneLabel="Ver Dica"
                        icon={Lightbulb}
                        color="#f59e0b"
                        loading={isActionLoading(e.id, "revisionTip")}
                        done={hasTip}
                        onClick={() => callAI(e.id, "revisionTip")}
                      />
                      <AIActionButton
                        label="Similares"
                        doneLabel="Ver Mais"
                        icon={Search}
                        color="#3b82f6"
                        loading={isActionLoading(e.id, "similarQuestions")}
                        done={hasSimilar}
                        onClick={() => callAI(e.id, "similarQuestions")}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setLessonFor({
                            topicName: topicLabel(e) || discLabel(e),
                            disciplineName: discLabel(e),
                            context: [
                              e.statement,
                              e.userAnswer ? `Eu marquei ${e.userAnswer}.` : "",
                              e.correctAnswer
                                ? `O gabarito é ${e.correctAnswer}.`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" ")
                              .slice(0, 600),
                          })
                        }
                        className="flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-primary/20 bg-primary/5 px-2 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:bg-primary/10 md:min-h-9"
                      >
                        <Sparkles size={12} />
                        Aula
                      </button>
                      <AIActionButton
                        label="Criar Card"
                        doneLabel="Card ✓"
                        icon={CreditCard}
                        color="#10b981"
                        loading={isActionLoading(e.id, "generateFlashcard")}
                        done={hasFlashcard}
                        onClick={() =>
                          !hasFlashcard && callAI(e.id, "generateFlashcard")
                        }
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                      {e.questionId?.startsWith("base:") && (
                        <button
                          type="button"
                          aria-label={
                            bookmarked.has(e.questionId)
                              ? "Remover das favoritas"
                              : "Adicionar às favoritas"
                          }
                          aria-pressed={bookmarked.has(e.questionId)}
                          disabled={
                            toggleFavorite.isPending || favorites.isLoading
                          }
                          onClick={() =>
                            toggleFavorite.mutate({
                              questionId: e.questionId!,
                              snippet: e.statement.slice(0, 600),
                              disciplina: e.bankDisciplina,
                              assunto: e.bankAssunto,
                              banca: e.banca,
                            })
                          }
                          className="inline-flex size-11 items-center justify-center rounded-md border border-border text-amber-500"
                        >
                          <Star
                            size={16}
                            fill={
                              bookmarked.has(e.questionId)
                                ? "currentColor"
                                : "none"
                            }
                          />
                        </button>
                      )}
                      {e.alternatives?.length > 0 && e.correctAnswer && (
                        <button
                          type="button"
                          onClick={() => {
                            setExpanded(e.id);
                            setRedo({
                              id: e.id,
                              chosen: null,
                              revealed: false,
                            });
                          }}
                          className="flex min-h-11 items-center justify-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-4 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:bg-primary/10 md:min-h-9"
                        >
                          <RefreshCw size={13} /> Refazer
                        </button>
                      )}
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-label={
                          isExpanded
                            ? "Recolher detalhes da questão errada"
                            : "Ver detalhes da questão errada"
                        }
                        onClick={() => setExpanded(isExpanded ? null : e.id)}
                        className={`flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 text-[9px] font-bold uppercase tracking-wider transition-all md:min-h-9 ${isExpanded ? "border-primary bg-primary text-primary-foreground" : "border-border bg-secondary/30 text-muted-foreground hover:text-foreground"}`}
                      >
                        {isExpanded ? (
                          <ChevronUp size={18} />
                        ) : (
                          <div className="flex items-center gap-2 uppercase tracking-widest text-[9px] font-black">
                            Detalhes <ChevronDown size={14} />
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={
                          deleting === e.id
                            ? "Confirmar remoção da questão errada"
                            : "Remover questão errada"
                        }
                        onClick={() => {
                          if (deleting === e.id) {
                            deleteError.mutate({ id: e.id });
                          } else {
                            setDeleting(e.id);
                            setTimeout(() => setDeleting(null), 3000);
                          }
                        }}
                        className={`flex h-11 w-11 items-center justify-center rounded-md border transition-all md:h-9 md:w-9 ${deleting === e.id ? "border-rose-500 bg-rose-500 text-white animate-pulse" : "border-rose-500/10 bg-rose-500/5 text-rose-500 hover:bg-rose-500/10"}`}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                <AnimatePresence>
                  {isExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="space-y-5 border-t border-border bg-secondary/20 px-5 pb-5 pt-4">
                        <div className="space-y-4">
                          <p className="text-[10px] font-black uppercase tracking-widest opacity-30 flex items-center gap-2">
                            <Info size={12} /> Contexto do Enunciado
                          </p>
                          {(e as any).supportText && (
                            <div className="rounded-md border border-border bg-secondary/30 p-4">
                              <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest opacity-50">
                                <BookOpen size={12} /> Texto de apoio
                              </p>
                              <p className="whitespace-pre-wrap text-[13px] leading-6">
                                {(e as any).supportText}
                              </p>
                            </div>
                          )}
                          <div className="rounded-md border border-border bg-card p-4">
                            <p
                              className="text-sm font-medium leading-relaxed whitespace-pre-wrap"
                              style={{ color: "var(--app-fg)" }}
                            >
                              {e.statement}
                            </p>
                            {(e as any).imageName && (
                              <BankQuestionImage
                                imageName={(e as any).imageName}
                              />
                            )}
                            {e.statementPending && (
                              <p className="mt-2 inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-600">
                                Enunciado pendente — abra a questão no Browser e
                                recapture
                              </p>
                            )}
                          </div>
                        </div>

                        {redo?.id === e.id && (
                          <div className="space-y-3 rounded-md border border-primary/30 bg-primary/5 p-4">
                            <p className="text-[10px] font-black uppercase tracking-widest text-primary">
                              Refazer com gabarito oculto
                            </p>
                            <div
                              className="grid grid-cols-1 gap-2"
                              role="radiogroup"
                              aria-label="Alternativas do reteste"
                              onKeyDown={(event) =>
                                moveBankRadioFocus(event, (chosen) =>
                                  setRedo({ ...redo, chosen }),
                                )
                              }
                            >
                              {(e.alternatives ?? []).map((a: any) => {
                                const selected = redo.chosen === a.letter;
                                const isCorrect =
                                  redo.revealed &&
                                  isCorrectAnswer(e.correctAnswer, a.letter);
                                const isWrong =
                                  redo.revealed &&
                                  selected &&
                                  !isCorrectAnswer(e.correctAnswer, a.letter);
                                return (
                                  <button
                                    key={a.letter}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    data-letter={a.letter}
                                    tabIndex={
                                      selected ||
                                      (!redo.chosen &&
                                        e.alternatives[0]?.letter === a.letter)
                                        ? 0
                                        : -1
                                    }
                                    disabled={redo.revealed}
                                    onClick={() =>
                                      setRedo({ ...redo, chosen: a.letter })
                                    }
                                    className={`flex min-h-11 items-start gap-3 rounded-md border p-3 text-left transition-all md:min-h-9 ${
                                      isCorrect
                                        ? "border-emerald-500/50 bg-emerald-500/10"
                                        : isWrong
                                          ? "border-rose-500/50 bg-rose-500/10"
                                          : selected
                                            ? "border-primary bg-primary/10"
                                            : "border-border bg-card hover:bg-secondary/50"
                                    }`}
                                  >
                                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold">
                                      {a.letter}
                                    </span>
                                    <span className="pt-1 text-sm font-medium leading-relaxed">
                                      {a.text}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                            {!redo.revealed ? (
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={!redo.chosen}
                                  onClick={() =>
                                    setRedo({ ...redo, revealed: true })
                                  }
                                  className="flex min-h-11 items-center rounded-md bg-primary px-4 text-[11px] font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40 md:min-h-9"
                                >
                                  Conferir
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRedo(null)}
                                  className="flex min-h-11 items-center rounded-md border border-border px-4 text-[11px] font-bold text-muted-foreground hover:text-foreground md:min-h-9"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`text-[12px] font-bold ${
                                    isCorrectAnswer(
                                      e.correctAnswer,
                                      redo.chosen,
                                    )
                                      ? "text-emerald-600"
                                      : "text-rose-500"
                                  }`}
                                >
                                  {isCorrectAnswer(e.correctAnswer, redo.chosen)
                                    ? "Acertou no refazer."
                                    : `Errou de novo. Gabarito: ${e.correctAnswer}.`}
                                </span>
                                <button
                                  type="button"
                                  disabled={setReviewState.isPending}
                                  onClick={() => {
                                    setReviewState.mutate(
                                      {
                                        id: e.id,
                                        action: isCorrectAnswer(
                                          e.correctAnswer,
                                          redo.chosen,
                                        )
                                          ? "acertei"
                                          : "errei",
                                      },
                                      { onSuccess: () => setRedo(null) },
                                    );
                                  }}
                                  className="flex min-h-11 items-center rounded-md border border-primary/40 px-4 text-[11px] font-bold text-primary hover:bg-primary/10 disabled:opacity-40 md:min-h-9"
                                >
                                  Registrar re-teste
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRedo(null)}
                                  className="flex min-h-11 items-center rounded-md border border-border px-4 text-[11px] font-bold text-muted-foreground hover:text-foreground md:min-h-9"
                                >
                                  Fechar
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {e.alternatives?.length > 0 &&
                          !(redo?.id === e.id && !redo.revealed) && (
                            <div className="space-y-4">
                              <p className="text-[10px] font-black uppercase tracking-widest opacity-30">
                                Análise das Alternativas
                              </p>
                              <div className="grid grid-cols-1 gap-3">
                                {e.alternatives.map((a: any) => {
                                  const isUser = a.letter === e.userAnswer;
                                  const isCorrect = isCorrectAnswer(
                                    e.correctAnswer,
                                    a.letter,
                                  );
                                  return (
                                    <div
                                      key={a.letter}
                                      className={`flex gap-4 rounded-md border p-4 transition-all ${isCorrect ? "bg-emerald-500/5 border-emerald-500/20 shadow-lg shadow-emerald-500/5" : isUser ? "bg-rose-500/5 border-rose-500/20" : "bg-secondary/40 border-border/70 opacity-40"}`}
                                    >
                                      <div
                                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xs font-bold ${isCorrect ? "bg-emerald-500 text-white shadow-lg shadow-emerald-500/20" : isUser ? "bg-rose-500 text-white shadow-lg shadow-rose-500/20" : "bg-secondary/60 text-muted-foreground"}`}
                                      >
                                        {a.letter}
                                      </div>
                                      <div className="flex-1 pt-1">
                                        <p
                                          className="text-sm font-semibold leading-relaxed"
                                          style={{ color: "var(--app-fg)" }}
                                        >
                                          {a.text}
                                        </p>
                                        <div className="mt-3 flex items-center gap-3">
                                          {isCorrect && (
                                            <span className="text-[9px] font-black uppercase tracking-widest text-emerald-500 flex items-center gap-1.5">
                                              <CheckCircle2 size={12} />{" "}
                                              Gabarito Correto
                                            </span>
                                          )}
                                          {isUser && !isCorrect && (
                                            <span className="text-[9px] font-black uppercase tracking-widest text-rose-500 flex items-center gap-1.5">
                                              <XCircle size={12} /> Sua Escolha
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                        <div
                          hidden={redo?.id === e.id && !redo.revealed}
                          className="grid grid-cols-1 gap-6 pt-6 border-t border-border/70"
                        >
                          {hasAnalysis && (
                            <AIResultPanel
                              title="Análise Cognitiva & Diagnóstico"
                              color="#8b5cf6"
                              icon={Brain}
                              content={(e as any).aiAnalysis}
                              date={(e as any).aiAnalyzedAt}
                            />
                          )}
                          {hasTip && (
                            <AIResultPanel
                              title="Estratégia de Correção & Revisão"
                              color="#f59e0b"
                              icon={Lightbulb}
                              content={(e as any).aiRevisionTip}
                              date={(e as any).aiRevisionTipAt}
                            />
                          )}
                          {hasSimilar && (
                            <AIResultPanel
                              title="Questões de Reforço Relacionadas"
                              color="#3b82f6"
                              icon={Search}
                              content={(e as any).aiSimilarQuestions}
                              date={(e as any).aiSimilarQuestionsAt}
                            />
                          )}
                          {hasFlashcard && (
                            <div className="p-6 rounded-[2rem] bg-emerald-500/5 border border-emerald-500/10 flex items-center gap-4 text-emerald-500 font-black text-xs uppercase tracking-widest">
                              <div className="p-2 bg-emerald-500/20 rounded-xl">
                                <CreditCard size={20} />
                              </div>
                              <span>
                                Flashcard gerado com sucesso no seu banco de
                                estudos
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}

      {errorsPage && !isError && (offset > 0 || errorsPage.hasMore) && (
        <nav
          aria-label="Páginas de questões erradas"
          className="flex flex-wrap items-center justify-center gap-3"
        >
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-3 text-sm disabled:opacity-40"
            disabled={offset === 0 || isFetching}
            onClick={() => goToPage(Math.max(0, offset - PAGE_SIZE))}
          >
            Página anterior
          </button>
          <span className="text-sm tabular-nums" aria-live="polite">
            {offset + 1}–{offset + errors.length} de {errorsPage.total}
          </span>
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-3 text-sm disabled:opacity-40"
            disabled={!errorsPage.hasMore || isFetching}
            onClick={() => goToPage(errorsPage.nextOffset)}
          >
            Próxima página
          </button>
        </nav>
      )}

      <Dialog
        open={Boolean(lessonFor)}
        onOpenChange={(open) => !open && setLessonFor(null)}
      >
        <DialogContent className="max-w-3xl overflow-hidden rounded-lg border-border bg-card p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-foreground">
              Aula interativa do erro
            </DialogTitle>
            <DialogDescription className="text-[12px] text-muted-foreground">
              Uma animação que explica o conceito por trás desta questão — com o
              enunciado e o gabarito como contexto.
            </DialogDescription>
          </DialogHeader>
          {lessonFor && (
            <div className="max-h-[70vh] overflow-y-auto pr-1">
              <LessonStudio
                topicName={lessonFor.topicName}
                disciplineName={lessonFor.disciplineName}
                context={lessonFor.context}
                provider={dbProvider as "gemini" | "openai" | "claude"}
                apiKey={dbApiKey}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
