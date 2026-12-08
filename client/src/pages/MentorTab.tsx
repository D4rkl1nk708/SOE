import { useState, useRef, useEffect, useMemo, Fragment } from "react";
import { trpc } from "@/lib/trpc";
import { MENTOR_RECADO_EVENT } from "@/lib/mentorBeat";
import { useLocation } from "wouter";
import {
  Brain,
  Lock,
  Send,
  User,
  Bot,
  Loader2,
  ChevronDown,
  TrendingDown,
  Activity,
  Trash2,
  Plus,
  Sparkles,
  History,
  MessageSquare,
  ShieldAlert,
  Search,
  Wand2,
  ChevronRight,
  GraduationCap,
  X,
  Menu,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  MentorMemoryList,
  MentorMemoryPanel,
} from "@/components/MentorMemoryPanel";

function RenderText({ text }: { text: string }) {
  return (
    <div className="prose prose-invert prose-sm max-w-none prose-p:leading-relaxed prose-p:mb-6 prose-pre:bg-secondary/40 prose-pre:border prose-pre:border-border prose-pre:rounded-md">
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** `m=<messageId>` na URL: recado aberto pelo toque na notificação. */
function readFocusedMessageId(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("m");
  } catch {
    return null;
  }
}

export default function MentorTab() {
  const [, navigate] = useLocation();
  // Toque na notificação: /mentor?m=<messageId> rola até o recado.
  // Lido de window.location para não depender do Router no mock dos testes.
  const [focusedMessageId, setFocusedMessageId] = useState<string | null>(() =>
    readFocusedMessageId(),
  );
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  const apiKey = (stats?.settings as any)?.aiApiKey ?? "";
  const daysToExam = (() => {
    const exams = ((stats?.settings as any)?.exams || []) as Array<{
      date?: string;
    }>;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const next = exams
      .filter((exam) => exam.date)
      .map((exam) =>
        Math.ceil(
          (new Date(`${exam.date}T00:00:00`).getTime() - today.getTime()) /
            86400000,
        ),
      )
      .filter((days) => Number.isFinite(days) && days >= 0)
      .sort((a, b) => a - b)[0];
    return typeof next === "number" ? next : null;
  })();

  const isFocus =
    ((stats?.settings as any)?.uiMode ?? "focused") !== "complete";
  const provider = (stats?.settings as any)?.aiProvider ?? "gemini";

  const { data: regressionData } = trpc.mentor.getTecRegressions.useQuery({
    thresholdPp: 5,
  });
  const regressions = (regressionData as any)?.regressions ?? [];
  const hasRegressions = regressions.length > 0;
  const [showRegressions, setShowRegressions] = useState(false);

  // 6.10.0: a conversa é do storage (thread + mensagem), não do localStorage.
  const threadsQuery = trpc.mentor.threadList.useQuery(undefined, {
    staleTime: 10_000,
  });
  const openThread = trpc.mentor.threadOpen.useMutation();
  const createThread = trpc.mentor.threadCreate.useMutation();
  const deleteThread = trpc.mentor.threadDelete.useMutation();
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const activeThreadId = Number(activeSessionId) || undefined;
  const messagesQuery = trpc.mentor.threadMessages.useQuery(
    { threadId: activeThreadId, limit: 120 },
    { enabled: Boolean(activeThreadId) },
  );
  const threads = (threadsQuery.data ?? []) as any[];
  const toChatMessage = (m: any) => ({
    id: m.id,
    messageId: m.id,
    role: m.role,
    content: m.content,
    createdAt: m.createdAt,
    sources: Array.isArray(m.citations)
      ? m.citations.map((c: any, index: number) => ({
          id: String(index + 1),
          label: c.label,
          detail: `${c.value} (${c.field})`,
        }))
      : [],
  });
  const sessions = threads.map((thread) => ({
    id: String(thread.id),
    title: thread.title,
    createdAt: Date.parse(thread.createdAt) || Date.now(),
    messages:
      Number(activeSessionId) === thread.id
        ? ((messagesQuery.data ?? []) as any[]).map(toChatMessage)
        : [],
  }));
  const refreshThread = () => {
    void threadsQuery.refetch();
    if (activeThreadId) void messagesQuery.refetch();
  };
  // Compatibilidade com os pontos que antes mutavam a lista local.
  const setSessions = (_value: unknown) => refreshThread();

  // Abre a conversa principal quando ainda não existe nenhuma.
  useEffect(() => {
    if (threads.length > 0) {
      if (!threads.some((thread) => String(thread.id) === activeSessionId)) {
        setActiveSessionId(String(threads[0].id));
      }
      return;
    }
    if (!threadsQuery.isSuccess) return;
    if (openThread.isPending || openThread.isSuccess) return;
    openThread.mutate({}, { onSuccess: () => void threadsQuery.refetch() });
    // Só a existência da thread importa aqui; objetos do tRPC mudam a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads.length, threadsQuery.isSuccess, activeSessionId]);

  // Recado novo (notificação) chega pelo storage: recarrega a conversa.
  useEffect(() => {
    const onRecado = () => refreshThread();
    window.addEventListener(MENTOR_RECADO_EVENT, onRecado);
    return () => window.removeEventListener(MENTOR_RECADO_EVENT, onRecado);
    // refetch preso à thread ativa, não ao objeto de query (que muda a cada render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThreadId]);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) || sessions[0];
  // 6.10.0: a conversa é do storage; propostas de ação são desta sessão e só
  // viram dado quando o aluno aceita (execução continua sendo clique dele).
  const [liveProposals, setLiveProposals] = useState<any[]>([]);
  const messages = useMemo<any[]>(() => {
    const base = ((messagesQuery.data ?? []) as any[]).map(toChatMessage);
    return [
      ...base,
      ...liveProposals.map((action) => ({
        role: "assistant",
        content: "",
        action,
      })),
    ];
  }, [messagesQuery.data, liveProposals]);
  const [input, setInput] = useState("");
  // Estado "sem rede": o recado já gravado continua visível, a resposta espera.
  const [offline, setOffline] = useState(false);
  // 6.10.0: no celular a memória abre pelo cabeçalho. Mesmo conteúdo da lateral.
  const [memoryOpen, setMemoryOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const pendingPrompt = useRef<string | null>(null);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    try {
      const prefill = sessionStorage.getItem("soe_mentor_prefill");
      if (!prefill) return;
      sessionStorage.removeItem("soe_mentor_prefill");
      pendingPrompt.current = prefill;
      setInput(prefill);
    } catch {}
  }, []);

  // Deep link do recado: rola até a mensagem e destaca (sem mexer no foco do campo).
  useEffect(() => {
    const sync = () => setFocusedMessageId(readFocusedMessageId());
    window.addEventListener("popstate", sync);
    window.addEventListener(MENTOR_RECADO_EVENT, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener(MENTOR_RECADO_EVENT, sync);
    };
  }, []);

  useEffect(() => {
    if (!focusedMessageId) return;
    const timer = setTimeout(() => {
      const element = document.getElementById(`msg-${focusedMessageId}`);
      if (element)
        element.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 250);
    return () => clearTimeout(timer);
  }, [focusedMessageId, messages.length]);

  const setMessages = (_updater: (prev: any[]) => any[]) => refreshThread();

  const createNewSession = () => {
    createThread.mutate(
      { title: "Nova Conversa" },
      {
        onSuccess: (result: any) => {
          setActiveSessionId(String(result.thread.id));
          void threadsQuery.refetch();
        },
        onError: (error: any) => toast.error(error.message),
      },
    );
    setIsSidebarOpen(false);
  };

  const deleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (sessions.length <= 1) {
      toast.error("Mantenha ao menos uma conversa.");
      return;
    }
    deleteThread.mutate(
      { threadId: Number(id) },
      {
        onSuccess: () => {
          if (activeSessionId === id) setActiveSessionId("");
          void threadsQuery.refetch();
        },
        onError: (error: any) => toast.error(error.message),
      },
    );
  };

  const execAction = trpc.mentor.executeAction.useMutation({
    onSuccess: (data) => toast.success(data.message),
    onError: (err) => toast.error(err.message),
  });

  const chatMut = trpc.mentor.chat.useMutation({
    onSuccess: (data: any) => {
      // A fala do aluno e a resposta já estão no storage: só recarrega. As
      // propostas de ação ficam na tela até o aluno aceitar ou recusar.
      setLiveProposals(Array.isArray(data?.proposals) ? data.proposals : []);
      refreshThread();
    },
    onError: (err, vars) => {
      toast.error(err.message);
      setInput(vars.message);
      refreshThread();
    },
  });

  useEffect(() => {
    if (!apiKey || !pendingPrompt.current || chatMut.isPending) return;
    const prompt = pendingPrompt.current;
    pendingPrompt.current = null;
    const newHistory = [
      ...messages,
      { role: "user" as const, content: prompt },
    ];
    setMessages(() => newHistory);
    setInput("");
    chatMut.mutate({
      message: prompt,
      history: newHistory.filter(
        (m) => m.role === "user" || m.role === "assistant",
      ),
      apiKey,
      provider,
    });
  }, [apiKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleAction = (msgIndex: number, action: any, accepted: boolean) => {
    if (accepted) {
      execAction.mutate({ type: action.type, payload: action.payload });
    }
    setMessages((prev) => prev.filter((_, i) => i !== msgIndex));
  };

  const handleSend = () => {
    if (!input.trim() || chatMut.isPending || !apiKey) return;
    const userMsg = input.trim();
    setInput("");
    setLiveProposals([]);
    const newHistory = [
      ...messages,
      { role: "user" as const, content: userMsg },
    ];
    chatMut.mutate({
      message: userMsg,
      threadId: activeThreadId,
      history: newHistory.filter(
        (m) => m.role === "user" || m.role === "assistant",
      ),
      apiKey,
      provider,
    });
  };

  const SidebarContent = (
    <div className="flex flex-col h-full bg-secondary/20 border-r border-border/50">
      <div className="p-6 space-y-8">
        <Button
          onClick={createNewSession}
          className="w-full h-11 rounded-md font-bold text-[10px] uppercase tracking-widest shadow-none border border-primary/20"
        >
          <Plus size={16} className="mr-2" /> Nova Conversa
        </Button>

        <div className="space-y-4">
          <div className="flex items-center gap-2 px-2 opacity-30">
            <History size={12} />
            <span className="text-[10px] font-bold uppercase tracking-widest">
              Sessões Recentes
            </span>
          </div>

          <div className="space-y-1 custom-scrollbar max-h-[calc(100vh-20rem)] overflow-y-auto">
            {sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => {
                  setActiveSessionId(s.id);
                  setIsSidebarOpen(false);
                }}
                className={cn(
                  "group relative px-4 py-3 rounded-md cursor-pointer transition-all border",
                  activeSessionId === s.id
                    ? "bg-secondary border-border/60"
                    : "border-transparent hover:bg-secondary/40",
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <MessageSquare
                      size={14}
                      className={cn(
                        activeSessionId === s.id
                          ? "text-primary"
                          : "text-muted-foreground opacity-30",
                      )}
                    />
                    <span
                      className={cn(
                        "text-[11px] font-bold truncate",
                        activeSessionId === s.id
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {s.title}
                    </span>
                  </div>
                  <button
                    onClick={(e) => deleteSession(s.id, e)}
                    className="p-1.5 rounded-md hover:bg-destructive/10 text-destructive opacity-0 group-hover:opacity-100 transition-all"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-auto p-6 border-t border-border/30">
        <div className="p-4 rounded-md bg-secondary/30 border border-border/50 space-y-2">
          <div className="flex items-center gap-2 opacity-40">
            <Activity size={12} />
            <span className="text-[9px] font-bold uppercase tracking-widest">
              Motor Estratégico
            </span>
          </div>
          <p className="text-[10px] font-bold text-foreground/80 uppercase">
            {provider} v2.5.0
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {isFocus && (
        <div className="mx-auto w-full max-w-[1160px] pb-1">
          <h1 className="apple-title text-foreground">Mentor IA</h1>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
            Uma conversa com o contexto do seu plano, suas revisões e seus
            erros.
          </p>
        </div>
      )}
      <div
        className={
          isFocus
            ? "mx-auto flex h-[calc(100vh-12.5rem)] w-full max-w-[1160px] overflow-hidden rounded-[14px] border border-border bg-card"
            : "flex h-[calc(100vh-8.5rem)] md:h-[calc(100vh-4rem)] -mx-4 -mb-4 overflow-hidden bg-background"
        }
      >
        <div
          className={
            isFocus ? "hidden" : "hidden md:flex flex-col w-72 shrink-0"
          }
        >
          {SidebarContent}
        </div>

        <AnimatePresence>
          {isSidebarOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsSidebarOpen(false)}
              className="md:hidden fixed inset-0 z-[100] bg-background/80 backdrop-blur-md"
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {isSidebarOpen && (
            <motion.div
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              className="md:hidden fixed top-0 left-0 bottom-0 w-[85vw] max-w-[320px] z-[101] border-r border-border shadow-2xl"
            >
              <div className="flex flex-col h-full bg-background">
                <div className="p-4 flex justify-end border-b border-border/30">
                  <button
                    onClick={() => setIsSidebarOpen(false)}
                    className="p-2 rounded-md bg-secondary/50 text-muted-foreground"
                  >
                    <X size={20} />
                  </button>
                </div>
                {SidebarContent}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex-1 flex flex-col relative overflow-hidden">
          <div className="relative px-6 h-14 shrink-0 border-b border-border bg-card/50 backdrop-blur-md flex items-center justify-between z-10">
            <div className="flex items-center gap-4">
              <button
                onClick={() => setIsSidebarOpen(true)}
                className="md:hidden flex items-center gap-2 p-2 rounded-md bg-secondary/50 text-primary active:scale-95 transition-all"
              >
                <Menu size={18} />
              </button>

              <div
                className={
                  isFocus
                    ? "flex h-9 w-9 items-center justify-center rounded-full bg-[var(--primary-bg-subtle)] text-primary"
                    : "w-8 h-8 rounded-md bg-primary/10 border border-primary/20 flex items-center justify-center text-primary"
                }
              >
                <Brain size={isFocus ? 17 : 16} />
              </div>

              <div className="block">
                <h2
                  className={
                    isFocus
                      ? "text-[14px] font-semibold tracking-[-0.01em] text-foreground"
                      : "text-[10px] font-bold uppercase tracking-widest text-muted-foreground opacity-60"
                  }
                >
                  {isFocus
                    ? "Inteligência Central do SOE"
                    : "Mentor Estratégico"}
                </h2>
                <p className="max-w-[260px] truncate text-[11px] font-medium text-muted-foreground">
                  {isFocus
                    ? `${provider} · conectada ao seu contexto`
                    : activeSession.title}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              {hasRegressions && (
                <button
                  onClick={() => setShowRegressions(!showRegressions)}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-[10px] font-bold uppercase tracking-wider animate-pulse"
                >
                  <ShieldAlert size={12} />
                  <span className="hidden sm:inline">
                    {regressions.length} Alertas de Queda
                  </span>
                </button>
              )}
              <div className="h-4 w-px bg-border mx-1" />
              <button
                type="button"
                onClick={() => setMemoryOpen(true)}
                aria-label="O que eu lembro de você"
                aria-haspopup="dialog"
                className="flex min-h-[48px] min-w-[48px] items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-3 text-[10.5px] font-bold uppercase tracking-wider text-foreground transition-colors hover:bg-secondary/70 active:scale-95"
              >
                <Brain size={15} className="text-primary" />
                <span>Memória</span>
              </button>

              <div className="h-4 w-px bg-border mx-1" />
              <button
                onClick={() =>
                  setMessages(() => [
                    { role: "assistant", content: "Como posso ajudar agora?" },
                  ])
                }
                className="p-2 rounded-md hover:bg-secondary text-muted-foreground transition-colors"
                title="Limpar conversa"
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>

          <AnimatePresence>
            {showRegressions && hasRegressions && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="relative z-20 border-b border-destructive/20 bg-destructive/5 overflow-hidden"
              >
                <div className="p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 custom-scrollbar max-h-[40vh] overflow-y-auto">
                  {regressions.map((r: any, i: number) => (
                    <div
                      key={i}
                      className="p-4 rounded-md bg-card border border-border/50 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase tracking-widest truncate text-foreground">
                          {r.topicName}
                        </p>
                        <p className="text-[9px] font-bold opacity-30 truncate uppercase">
                          {r.disciplineName}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          onClick={() => {
                            if (!apiKey) {
                              toast.error("Configure sua chave.");
                              return;
                            }
                            setMessages((prev) => [
                              ...prev,
                              {
                                role: "user",
                                content: `Gere um mnemônico para: ${r.topicName}`,
                              },
                            ]);
                            chatMut.mutate({
                              message: `Gere um mnemônico estratégico para "${r.topicName}" (${r.disciplineName}). Tive uma queda de ${r.delta}pp.`,
                              history: [],
                              apiKey,
                              provider,
                            });
                            setShowRegressions(false);
                          }}
                          title="Gerar Mnemônico"
                          className="w-8 h-8 rounded-md bg-primary/10 text-primary border border-primary/20 flex items-center justify-center hover:bg-primary hover:text-foreground transition-all"
                        >
                          <Wand2 size={14} />
                        </button>
                        <div className="flex items-center gap-1.5 text-destructive">
                          <TrendingDown size={14} />
                          <span className="text-[11px] font-bold tabular-nums">
                            -{r.delta}pp
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-6 md:p-10 z-10 pb-32">
            <div className="max-w-4xl mx-auto space-y-12">
              {!apiKey ? (
                <div className="h-full flex flex-col items-center justify-center py-20 text-center space-y-8">
                  <div className="w-16 h-16 rounded-lg bg-secondary/50 border border-border flex items-center justify-center text-muted-foreground/30">
                    <Lock size={32} />
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-xl font-bold">Mentor Bloqueado</h3>
                    <p className="text-sm text-muted-foreground max-w-xs mx-auto leading-relaxed">
                      Configure sua chave de API nas configurações para ativar a
                      inteligência estratégica do SOE.
                    </p>
                  </div>
                  <Button
                    onClick={() => navigate("/profile#settings")}
                    className="h-12 px-10 rounded-md font-bold text-[11px] uppercase tracking-widest"
                  >
                    Ir para Configurações
                  </Button>
                </div>
              ) : (
                <>
                  {messages.map((m, i) => (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      key={i}
                      id={m.messageId ? `msg-${m.messageId}` : undefined}
                      className={cn(
                        "flex gap-4 md:gap-8",
                        m.role === "user" ? "flex-row-reverse" : "flex-row",
                        focusedMessageId &&
                          String(m.messageId) === focusedMessageId &&
                          "scroll-mt-24",
                      )}
                    >
                      <div
                        className={cn(
                          "shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-md flex items-center justify-center border transition-all",
                          m.role === "user"
                            ? "bg-primary border-primary text-white"
                            : "bg-secondary/50 border-border text-primary",
                        )}
                      >
                        {m.role === "user" ? (
                          <User size={16} />
                        ) : (
                          <GraduationCap size={16} />
                        )}
                      </div>
                      <div
                        className={cn(
                          "relative p-5 md:p-6 rounded-md max-w-[85%] border",
                          m.role === "user"
                            ? "bg-secondary/30 border-border/50"
                            : "bg-transparent border-transparent",
                          focusedMessageId &&
                            String(m.messageId) === focusedMessageId &&
                            "ring-1 ring-primary/50 bg-primary/5",
                        )}
                      >
                        {m.role === "assistant" && m.content ? (
                          <RenderText text={m.content} />
                        ) : m.role === "user" ? (
                          <p className="text-sm font-semibold leading-relaxed text-foreground/90">
                            {m.content}
                          </p>
                        ) : null}

                        {m.role === "assistant" &&
                          Array.isArray((m as any).sources) &&
                          (m as any).sources.length > 0 && (
                            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border/60 pt-3">
                              <span className="text-[8px] font-bold uppercase tracking-wider text-muted-foreground">
                                Fontes
                              </span>
                              {(m as any).sources.map((source: any) => (
                                <span
                                  key={source.id}
                                  title={`${source.label} — ${source.detail}`}
                                  className="rounded border border-border bg-secondary/30 px-1.5 py-0.5 text-[8.5px] text-muted-foreground"
                                >
                                  [{source.id}] {source.label}
                                </span>
                              ))}
                            </div>
                          )}

                        {(m as any).action && (
                          <div className="mt-6 p-5 rounded-md bg-primary/5 border border-primary/20 space-y-4 animate-in fade-in slide-in-from-top-2">
                            <div className="flex items-center gap-2 text-primary opacity-60">
                              <Sparkles size={14} />
                              <span className="text-[10px] font-bold uppercase tracking-widest">
                                Ação Proposta
                              </span>
                            </div>
                            <p className="text-xs font-bold leading-relaxed">
                              {(m as any).action.description}
                            </p>
                            <div className="flex gap-3 pt-2">
                              <Button
                                onClick={() =>
                                  handleAction(i, (m as any).action, true)
                                }
                                className="flex-1 h-10 rounded-md text-[10px] font-bold uppercase tracking-widest"
                              >
                                <Check size={14} className="mr-2" /> Aceitar
                              </Button>
                              <Button
                                variant="outline"
                                onClick={() =>
                                  handleAction(i, (m as any).action, false)
                                }
                                className="h-10 px-6 rounded-md text-[10px] font-bold uppercase tracking-widest"
                              >
                                Recusar
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </motion.div>
                  ))}
                  {chatMut.isPending && (
                    <div className="flex gap-8 items-center opacity-40">
                      <div className="shrink-0 w-9 h-9 rounded-md bg-secondary/50 border border-border flex items-center justify-center text-primary">
                        <Bot size={18} />
                      </div>
                      <div className="flex gap-1.5">
                        <div
                          className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce"
                          style={{ animationDelay: "0ms" }}
                        />
                        <div
                          className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce"
                          style={{ animationDelay: "150ms" }}
                        />
                        <div
                          className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce"
                          style={{ animationDelay: "300ms" }}
                        />
                      </div>
                    </div>
                  )}
                  <div ref={endRef} className="h-24" />
                </>
              )}
            </div>
          </div>

          {offline && (
            <div className="absolute bottom-28 left-6 right-6 z-20 mx-auto max-w-4xl rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              Sem internet. Seus recados e a memória continuam aqui; eu respondo
              quando a conexão voltar.
            </div>
          )}

          {apiKey && (
            <div className="absolute bottom-8 left-0 right-0 px-6 z-20">
              <div className="max-w-4xl mx-auto">
                <div className="relative p-2 rounded-md bg-card border border-border shadow-2xl flex items-center gap-3">
                  <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder="Como posso otimizar seu estudo hoje?"
                    disabled={chatMut.isPending}
                    rows={1}
                    className="flex-1 bg-transparent border-none outline-none py-3 px-4 text-sm font-bold placeholder:text-muted-foreground/30 resize-none min-h-[48px] max-h-32 custom-scrollbar"
                  />
                  <button
                    onClick={handleSend}
                    disabled={!input.trim() || chatMut.isPending}
                    className="w-11 h-11 shrink-0 rounded-md bg-primary text-white flex items-center justify-center hover:bg-primary/90 transition-all disabled:opacity-20"
                  >
                    {chatMut.isPending ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : (
                      <Send size={18} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {memoryOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="O que eu lembro de você"
            onClick={() => setMemoryOpen(false)}
            className="fixed inset-0 z-[130] flex items-end justify-center bg-background/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          >
            <div
              onClick={(event) => event.stopPropagation()}
              className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:rounded-2xl"
            >
              <div className="flex items-center justify-between border-b border-border/60 px-4 py-2">
                <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                  <Brain size={14} className="text-primary" />O que eu lembro de
                  você
                </p>
                <button
                  type="button"
                  onClick={() => setMemoryOpen(false)}
                  aria-label="Fechar memória"
                  className="flex h-12 w-12 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/60"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="overflow-y-auto px-4 py-3">
                <MentorMemoryList />
              </div>
            </div>
          </div>
        )}

        {isFocus && (
          <aside className="hidden w-72 shrink-0 flex-col gap-4 border-l border-border/60 bg-card/30 p-4 xl:flex">
            <MentorMemoryPanel />
            <div className="space-y-1">
              <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Contexto da conversa
              </p>
              <p className="text-sm font-semibold text-foreground">
                Conectado ao seu plano
              </p>
            </div>

            <div className="space-y-3 rounded-lg border border-border/60 bg-card p-3">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Concurso</span>
                <b className="truncate pl-2 text-right text-foreground">
                  {(stats?.settings as any)?.exams?.[0]?.name || "Transpetro"}
                </b>
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Dias restantes</span>
                <b className="text-foreground">{daysToExam ?? "—"}</b>
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Sessão</span>
                <b className="truncate pl-2 text-right text-foreground">
                  {activeSession?.title ?? "Mentor"}
                </b>
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-muted-foreground">Criada</span>
                <b className="text-foreground">
                  {new Date(
                    activeSession?.createdAt ?? Date.now(),
                  ).toLocaleDateString("pt-BR")}
                </b>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Sessões recentes
                </p>
                <button
                  onClick={createNewSession}
                  className="text-[10px] font-semibold text-primary"
                >
                  + Nova
                </button>
              </div>
              <div className="space-y-1">
                {sessions.slice(0, 5).map((session) => (
                  <button
                    key={session.id}
                    onClick={() => setActiveSessionId(session.id)}
                    className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      session.id === activeSessionId
                        ? "border-primary/25 bg-primary/5"
                        : "border-border/60 bg-card hover:bg-secondary/30"
                    }`}
                  >
                    <Brain size={13} className="shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-semibold">
                        {session.title}
                      </span>
                      <span className="block text-[9px] text-muted-foreground">
                        {new Date(session.createdAt).toLocaleDateString(
                          "pt-BR",
                        )}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-auto rounded-lg border border-border/60 bg-card p-3 text-[10px] leading-relaxed text-muted-foreground">
              O Mentor usa seu plano, revisões, erros e estatísticas como
              contexto.
            </div>
          </aside>
        )}
      </div>
    </>
  );
}
