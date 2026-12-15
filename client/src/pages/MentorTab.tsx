import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  Fragment,
} from "react";
import { trpc } from "@/lib/trpc";
import { MENTOR_RECADO_EVENT } from "@/lib/mentorBeat";
import { mentorScreenHeight } from "@/lib/mentorHeight";
import { useLocation } from "wouter";
import {
  Brain,
  Lock,
  Send,
  User,
  Loader2,
  TrendingDown,
  Trash2,
  Plus,
  Sparkles,
  History,
  MessageSquare,
  ShieldAlert,
  Wand2,
  GraduationCap,
  X,
  Menu,
  Check,
  ArrowDown,
  AlertCircle,
  MessageSquarePlus,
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
import {
  MentorOpportunityActions,
  type MentorOpportunityMeta,
  type MentorOpportunityReaction,
} from "@/components/mentor/MentorOpportunityActions";

/*
 * Texto do mentor: usa os tokens do tema (antes era `prose-invert`, que no
 * tema claro deixava texto claro em fundo claro). A medida de leitura e o
 * ritmo dos parágrafos ficam em `.mentor-prose`, no index.css.
 */
function RenderText({ text }: { text: string }) {
  return (
    <div className="mentor-prose">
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

const dayKey = (value: string) => new Date(value).toDateString();

function dayLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Hoje";
  if (date.toDateString() === yesterday.toDateString()) return "Ontem";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

/* Reação da tela vira o estado que o balão mostra depois do toque. */
function toOpportunityState(reaction: MentorOpportunityReaction) {
  return reaction === "start"
    ? ("accepted" as const)
    : reaction === "snooze"
      ? ("snoozed" as const)
      : ("dismissed" as const);
}

const clockLabel = (value?: string) =>
  value
    ? new Date(value).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

/* Portas de entrada da conversa vazia: cada uma envia um pedido de verdade. */
const MENTOR_STARTERS = [
  {
    label: "O que eu estudo hoje?",
    prompt: "O que eu estudo hoje? Use meu plano e minhas revisões vencidas.",
  },
  {
    label: "Onde estou errando mais?",
    prompt:
      "Onde estou errando mais? Olhe meus erros recentes e me diga o padrão.",
  },
  {
    label: "Como chego pronto até a prova?",
    prompt: "Como chego pronto até a prova? Considere o tempo que falta.",
  },
  {
    label: "Explica o que eu mais erro",
    prompt: "Me explica de um jeito simples o assunto que eu mais erro.",
  },
];

function mentorChatPlatform(): "android" | "electron" | "web" {
  if (typeof window === "undefined") return "web";
  if ((window as any).electron) return "electron";
  return /android/i.test(navigator.userAgent) ? "android" : "web";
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
  // F2: a reação do card grava no item e na mensagem, nos dois caminhos.
  const reactOpportunity = trpc.mentor.reactOpportunity.useMutation();
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const pendingOpenRef = useRef<string>("");
  const screenRef = useRef<HTMLDivElement | null>(null);
  const activeThreadId = Number(activeSessionId) || undefined;
  // Leva A+: com a tela aberta a conversa recarrega sozinha; recado vencido
  // aparece no fim sem o aluno tocar em nada (em segundo plano não consulta).
  const messagesQuery = trpc.mentor.threadMessages.useQuery(
    { threadId: activeThreadId, limit: 120 },
    {
      enabled: Boolean(activeThreadId),
      refetchInterval: 15_000,
      refetchIntervalInBackground: false,
    },
  );
  const threads = (threadsQuery.data ?? []) as any[];
  const toChatMessage = (m: any) => ({
    id: m.id,
    messageId: m.id,
    role: m.role,
    content: m.content,
    createdAt: m.createdAt,
    // F2: item do motor chega como mensagem normal, com as três ações.
    kind: m.kind,
    opportunity:
      m.opportunity && typeof m.opportunity === "object"
        ? (m.opportunity as MentorOpportunityMeta)
        : null,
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

  // Altura do painel é medida, nunca calculada: no celular termina na barra
  // inferior; no desktop termina 1px antes do fim da janela. O 145px fixo
  // assumia um cabeçalho de 81px e cortava o campo quando o real era maior.
  useLayoutEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const nav = document.querySelector<HTMLElement>("[data-mobile-nav]");
    const measure = () => {
      const navTop = nav?.getBoundingClientRect().top ?? 0;
      const top = el.getBoundingClientRect().top;
      const height = mentorScreenHeight({
        viewportHeight: window.innerHeight,
        panelTop: top,
        navTop,
      });
      if (height > 0) {
        el.style.setProperty("--mentor-height", `${height}px`);
      } else {
        el.style.removeProperty("--mentor-height");
      }
    };
    let frame = 0;
    // A virada 699/700px muda o topo do painel; só medir depois do layout.
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    if (nav && observer) observer.observe(nav);
    window.addEventListener("resize", apply);
    window.addEventListener("load", apply);
    void document.fonts?.ready.then(apply).catch(() => {});
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", apply);
      window.removeEventListener("load", apply);
    };
  }, [isFocus]);

  // Abre a conversa principal quando ainda não existe nenhuma.
  useEffect(() => {
    if (threads.length > 0) {
      // Uma conversa recém-criada ainda não está na lista antiga: não volta
      // para a primeira, espera a lista trazer a conversa escolhida.
      if (pendingOpenRef.current) {
        if (
          threads.some((thread) => String(thread.id) === pendingOpenRef.current)
        ) {
          const id = pendingOpenRef.current;
          pendingOpenRef.current = "";
          if (activeSessionId !== id) setActiveSessionId(id);
        }
        return;
      }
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

  // A conversa só é mostrada depois que a lista resolveu e a thread foi
  // escolhida. Sem isso, o estado vazio pisca no lugar do esqueleto entre a
  // resposta de threadList e a das mensagens.
  const threadListSettled = threadsQuery.isSuccess || threadsQuery.isError;
  const conversationSettled =
    Boolean(activeThreadId) &&
    (messagesQuery.isSuccess || messagesQuery.isError);
  const bootingConversation =
    !conversationSettled && !(threadListSettled && openThread.isError);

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
  // F2: reação do aluno ao item do motor, por id de oportunidade.
  const [opportunityReactions, setOpportunityReactions] = useState<
    Record<string, MentorOpportunityReaction>
  >({});
  // Estado "sem rede": o recado já gravado continua visível, a resposta espera.
  const [offline, setOffline] = useState(false);
  // 6.10.0: no celular a memória abre pelo cabeçalho. Mesmo conteúdo da lateral.
  const [memoryOpen, setMemoryOpen] = useState(false);
  // Lista de conversas: no modo focado ela não existe na lateral, então abre
  // por um botão do cabeçalho em qualquer largura.
  const [sessionsOpen, setSessionsOpen] = useState(false);
  // Rolagem: só desce sozinho quando o aluno já está no fim da conversa.
  const [atBottom, setAtBottom] = useState(true);
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeMemoryRef = useRef<HTMLButtonElement>(null);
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
          const id = String(result.thread.id);
          pendingOpenRef.current = id;
          setActiveSessionId(id);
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
      // A mensagem crua da rede vem em inglês e não ajuda o aluno.
      console.error("[Mentor] falha ao responder:", err);
      toast.error("Não consegui responder agora. Tente de novo em instantes.");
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
      platform: mentorChatPlatform(),
    });
  }, [apiKey]);

  // Fechar a memória com Esc e levar o foco para o botão de fechar.
  useEffect(() => {
    if (!memoryOpen) return;
    closeMemoryRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMemoryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [memoryOpen]);

  // O campo cresce com o texto, até 5 linhas, sem barra interna.
  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 132)}px`;
  }, [input]);

  useEffect(() => {
    if (!atBottom) return;
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, atBottom, chatMut.isPending]);

  const handleListScroll = () => {
    const element = listRef.current;
    if (!element) return;
    setAtBottom(
      element.scrollHeight - element.scrollTop - element.clientHeight < 96,
    );
  };

  const handleAction = (msgIndex: number, action: any, accepted: boolean) => {
    if (accepted) {
      execAction.mutate({ type: action.type, payload: action.payload });
    }
    setMessages((prev) => prev.filter((_, i) => i !== msgIndex));
  };

  // F2: a tela reage na hora e o motor grava a mesma reação. Nada de
  // recarregar a conversa: a linha de estado vem do estado local.
  const handleOpportunityReact = (
    opportunity: MentorOpportunityMeta,
    reaction: MentorOpportunityReaction,
  ) => {
    const id = String(opportunity.id);
    const previous = opportunityReactions[id];
    const state =
      reaction === "start"
        ? ("accepted" as const)
        : reaction === "snooze"
          ? ("snoozed" as const)
          : ("dismissed" as const);
    setOpportunityReactions((prev) => ({ ...prev, [id]: reaction }));
    if (reaction === "start" && opportunity.route) navigate(opportunity.route);

    const revert = () => {
      setOpportunityReactions((prev) => {
        const next = { ...prev };
        if (previous) next[id] = previous;
        else delete next[id];
        return next;
      });
    };
    reactOpportunity.mutate(
      { opportunityId: opportunity.id, reaction: state },
      {
        onSuccess: (data: any) => {
          // Item já encerrado (ignorado, expirado): a tela volta ao estado real.
          if (data && data.updated === false) {
            revert();
            toast.error("Esse item já foi encerrado.");
          }
        },
        onError: (error: any) => {
          revert();
          toast.error(error.message);
        },
      },
    );
  };

  const sendText = (raw: string) => {
    const userMsg = raw.trim();
    if (!userMsg || chatMut.isPending) return;
    if (!apiKey.trim()) {
      toast.error(
        "Cadastre sua chave de IA no Perfil para conversar com o Mentor.",
      );
      return;
    }
    setInput("");
    setLiveProposals([]);
    setAtBottom(true);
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
      platform: mentorChatPlatform(),
    });
  };

  const handleSend = () => sendText(input);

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
        <div className="rounded-lg bg-secondary/30 border border-border/60 p-4 space-y-1.5">
          <p className="text-[12px] font-semibold text-foreground">
            Contexto conectado
          </p>
          <p className="text-[11.5px] leading-[1.5] text-muted-foreground">
            Respostas com base no seu plano, revisões, erros e estatísticas. O
            mentor não inventa número: ele cita de onde tirou.
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {isFocus && (
        <div className="mentor-page-head mx-auto hidden w-full max-w-[1160px] pb-1 md:block">
          <h1 className="apple-title text-foreground">Mentor IA</h1>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
            Uma conversa com o contexto do seu plano, suas revisões e seus
            erros.
          </p>
        </div>
      )}
      <div
        ref={screenRef}
        className={
          isFocus
            ? "mentor-screen -mx-3 -mb-3 -mt-3 flex flex-col overflow-hidden bg-card md:mx-auto md:-mb-6 md:mt-0 md:w-full md:max-w-[1160px] md:flex-row md:rounded-[14px] md:border md:border-border"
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

        {/* Conversas no modo focado: a lateral só aparece em tela muito larga. */}
        <AnimatePresence>
          {sessionsOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSessionsOpen(false)}
              className="fixed inset-0 z-[110] bg-background/80 backdrop-blur-sm"
            />
          )}
        </AnimatePresence>
        <AnimatePresence>
          {sessionsOpen && (
            <motion.div
              role="dialog"
              aria-label="Suas conversas"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              className="fixed left-1/2 top-1/2 z-[111] flex max-h-[80vh] w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-border/60 px-4 py-2">
                <p className="flex items-center gap-2 text-[12px] font-semibold text-foreground">
                  <History size={15} className="text-primary" /> Suas conversas
                </p>
                <button
                  type="button"
                  onClick={() => setSessionsOpen(false)}
                  aria-label="Fechar conversas"
                  className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary/60"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="overflow-y-auto p-2">
                {sessions.map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => {
                      setActiveSessionId(session.id);
                      setSessionsOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors",
                      session.id === activeSessionId
                        ? "border-[var(--primary-border)] bg-[var(--primary-bg-subtle)]"
                        : "border-transparent hover:bg-secondary/50",
                    )}
                  >
                    <MessageSquare
                      size={14}
                      className="shrink-0 text-primary"
                    />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                      {session.title}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {new Date(session.createdAt).toLocaleDateString("pt-BR")}
                    </span>
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="relative px-4 md:px-6 h-14 shrink-0 border-b border-border bg-card/50 backdrop-blur-md flex items-center justify-between z-10">
            <div className="flex min-w-0 items-center gap-3">
              {!isFocus && (
                <button
                  onClick={() => setIsSidebarOpen(true)}
                  aria-label="Abrir conversas"
                  className="md:hidden flex h-11 w-11 items-center justify-center rounded-lg bg-secondary/50 text-primary active:scale-95 transition-all"
                >
                  <Menu size={18} />
                </button>
              )}

              <div
                className={
                  isFocus
                    ? "flex h-9 w-9 items-center justify-center rounded-full bg-[var(--primary-bg-subtle)] text-primary"
                    : "w-8 h-8 rounded-md bg-primary/10 border border-primary/20 flex items-center justify-center text-primary"
                }
              >
                <Brain size={isFocus ? 17 : 16} />
              </div>

              <div className="min-w-0">
                <h2
                  className={
                    isFocus
                      ? "text-[14px] font-semibold tracking-[-0.01em] text-foreground"
                      : "text-[12px] font-semibold text-foreground"
                  }
                >
                  {isFocus ? "Mentor SOE" : "Mentor Estratégico"}
                </h2>
                <p className="hidden max-w-[260px] truncate text-[11.5px] text-muted-foreground min-[400px]:block">
                  {isFocus
                    ? "Plano, revisões e erros no contexto"
                    : activeSession?.title}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {hasRegressions && (
                <button
                  type="button"
                  onClick={() => setShowRegressions(!showRegressions)}
                  aria-expanded={showRegressions}
                  className="flex min-h-[44px] items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 text-[12px] font-semibold text-destructive transition-colors hover:bg-destructive/15"
                >
                  <ShieldAlert size={14} />
                  <span className="hidden sm:inline">
                    {regressions.length} alertas de queda
                  </span>
                </button>
              )}
              {isFocus && (
                <button
                  type="button"
                  onClick={() => setSessionsOpen(true)}
                  aria-label="Conversas"
                  aria-haspopup="dialog"
                  className="flex h-11 min-w-[44px] items-center justify-center gap-2 rounded-lg border border-border/70 bg-secondary/40 px-2.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-secondary/70 xl:hidden"
                >
                  <History size={15} className="text-primary" />
                  <span className="hidden sm:inline">Conversas</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setMemoryOpen(true)}
                aria-label="O que eu lembro de você"
                aria-haspopup="dialog"
                className="flex h-11 min-w-[44px] items-center justify-center gap-2 rounded-lg border border-border/70 bg-secondary/40 px-2.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-secondary/70 sm:px-3"
              >
                <Brain size={15} className="text-primary" />
                <span className="hidden sm:inline">Memória</span>
              </button>
              <button
                type="button"
                onClick={createNewSession}
                aria-label="Nova conversa"
                disabled={createThread.isPending}
                className="flex h-11 min-w-[44px] items-center justify-center gap-2 rounded-lg border border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] px-2.5 text-[12px] font-semibold text-primary transition-colors hover:bg-primary/15 disabled:opacity-50 sm:px-3"
              >
                <MessageSquarePlus size={16} />
                <span className="hidden md:inline">Nova</span>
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
                              platform: mentorChatPlatform(),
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

          <div
            ref={listRef}
            onScroll={handleListScroll}
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="Conversa com o Mentor SOE"
            className="relative z-10 flex-1 overflow-y-auto custom-scrollbar px-3.5 py-4 md:px-8 md:py-8"
          >
            <div className="mx-auto w-full max-w-[46rem]">
              {!apiKey ? (
                <div className="flex min-h-[45vh] flex-col items-center justify-center gap-5 text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-secondary/50 text-muted-foreground">
                    <Lock size={26} />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-[17px] font-semibold text-foreground">
                      Mentor bloqueado
                    </h3>
                    <p className="mx-auto max-w-[36ch] text-[13.5px] leading-[1.55] text-muted-foreground">
                      Falta a chave de IA. Ela fica nas configurações, junto das
                      outras opções do app.
                    </p>
                  </div>
                  <Button
                    onClick={() => navigate("/profile#settings")}
                    className="h-11 px-6 text-[13px] font-semibold"
                  >
                    Abrir configurações
                  </Button>
                </div>
              ) : bootingConversation ? (
                <div
                  className="space-y-4 py-2"
                  aria-busy="true"
                  aria-label="Carregando a conversa"
                >
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex items-start gap-2.5">
                      <div className="mt-6 h-7 w-7 shrink-0 animate-pulse rounded-full bg-secondary" />
                      <div className="w-full max-w-[85%] space-y-2 rounded-2xl rounded-tl-md border border-border/70 bg-secondary/30 px-4 py-3">
                        <div className="h-3 w-1/3 animate-pulse rounded bg-secondary" />
                        <div className="h-3 w-full animate-pulse rounded bg-secondary" />
                        <div className="h-3 w-4/5 animate-pulse rounded bg-secondary" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : messages.length === 0 && !chatMut.isPending ? (
                <div className="flex min-h-[45vh] flex-col items-center justify-center gap-6 text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] text-primary">
                    <GraduationCap size={26} />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-[17px] font-semibold text-foreground">
                      Pergunte ao seu mentor
                    </h3>
                    <p className="mx-auto max-w-[38ch] text-[13.5px] leading-[1.55] text-muted-foreground">
                      Ele olha seu plano, suas revisões e seus erros antes de
                      responder. Comece por uma destas:
                    </p>
                  </div>
                  <div className="grid w-full max-w-[34rem] gap-2 sm:grid-cols-2">
                    {MENTOR_STARTERS.map((starter) => (
                      <button
                        key={starter.label}
                        type="button"
                        onClick={() => sendText(starter.prompt)}
                        className="flex min-h-[52px] items-center gap-2.5 rounded-xl border border-border/70 bg-card px-3.5 py-3 text-left text-[13px] font-medium text-foreground transition-colors hover:border-[var(--primary-border)] hover:bg-[var(--primary-bg-subtle)]"
                      >
                        <Sparkles size={14} className="shrink-0 text-primary" />
                        {starter.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {messages.map((m, i) => {
                    const isUser = m.role === "user";
                    const prev = messages[i - 1];
                    const currentDay =
                      typeof m.createdAt === "string"
                        ? dayKey(m.createdAt)
                        : null;
                    const prevDay =
                      prev && typeof prev.createdAt === "string"
                        ? dayKey(prev.createdAt)
                        : null;
                    const showDay = Boolean(
                      currentDay && currentDay !== prevDay,
                    );
                    const sameAuthor = prev?.role === m.role && !showDay;
                    const clock = clockLabel(m.createdAt);
                    const isFocused =
                      focusedMessageId &&
                      m.messageId &&
                      String(m.messageId) === focusedMessageId;
                    return (
                      <Fragment key={m.messageId ?? `local-${i}`}>
                        {showDay && (
                          <div
                            role="separator"
                            aria-label={dayLabel(m.createdAt)}
                            className="flex items-center gap-3 py-3"
                          >
                            <span className="h-px flex-1 bg-border" />
                            <span className="text-[11px] font-medium text-muted-foreground">
                              {dayLabel(m.createdAt)}
                            </span>
                            <span className="h-px flex-1 bg-border" />
                          </div>
                        )}
                        <motion.div
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.18 }}
                          id={m.messageId ? `msg-${m.messageId}` : undefined}
                          className={cn(
                            "flex items-start gap-2.5 scroll-mt-24",
                            isUser ? "flex-row-reverse" : "flex-row",
                            sameAuthor ? "mt-1.5" : "mt-5",
                            isFocused && "rounded-2xl bg-primary/5 p-2",
                          )}
                        >
                          <div
                            aria-hidden="true"
                            className={cn(
                              "mt-6 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border",
                              isUser
                                ? "border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] text-primary"
                                : "border-border bg-secondary/60 text-primary",
                            )}
                          >
                            {isUser ? (
                              <User size={14} />
                            ) : (
                              <GraduationCap size={14} />
                            )}
                          </div>
                          <div
                            className={cn(
                              "min-w-0 max-w-[min(100%,34rem)]",
                              isUser && "flex flex-col items-end",
                            )}
                          >
                            <div
                              className={cn(
                                "mb-1 flex items-baseline gap-2 px-1 text-[11px]",
                                isUser && "justify-end",
                              )}
                            >
                              <span className="font-semibold text-foreground/75">
                                {isUser ? "Você" : "Mentor SOE"}
                              </span>
                              {!isUser && m.opportunity && (
                                <span className="rounded-full border border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--mentor-accent)]">
                                  Sugestão
                                </span>
                              )}
                              {clock && (
                                <time
                                  dateTime={m.createdAt}
                                  className="tabular-nums text-muted-foreground"
                                >
                                  {clock}
                                </time>
                              )}
                            </div>
                            <div
                              className={cn(
                                "min-w-0 rounded-2xl border px-4 py-3",
                                isUser
                                  ? "rounded-tr-md border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] text-foreground"
                                  : "rounded-tl-md border-border bg-secondary text-foreground",
                                !isUser &&
                                  m.opportunity &&
                                  "border-l-[3px] border-l-[var(--mentor-accent)]",
                                isFocused && "ring-2 ring-primary/40",
                              )}
                            >
                              {isUser ? (
                                <p className="whitespace-pre-wrap text-[15px] leading-[1.6]">
                                  {m.content}
                                </p>
                              ) : m.content ? (
                                <RenderText text={m.content} />
                              ) : null}

                              {!isUser &&
                                Array.isArray(m.sources) &&
                                m.sources.length > 0 && (
                                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                                    <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                                      Fontes
                                    </span>
                                    {m.sources.map((source: any) => (
                                      <span
                                        key={source.id}
                                        title={`${source.label} — ${source.detail}`}
                                        className="rounded-md border border-border bg-card px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                      >
                                        [{source.id}] {source.label}
                                      </span>
                                    ))}
                                  </div>
                                )}

                              {!isUser && m.opportunity && (
                                <MentorOpportunityActions
                                  opportunity={{
                                    ...m.opportunity,
                                    state: opportunityReactions[
                                      String(m.opportunity.id)
                                    ]
                                      ? toOpportunityState(
                                          opportunityReactions[
                                            String(m.opportunity.id)
                                          ],
                                        )
                                      : m.opportunity.state,
                                  }}
                                  onReact={(reaction) =>
                                    handleOpportunityReact(
                                      m.opportunity,
                                      reaction,
                                    )
                                  }
                                />
                              )}

                              {m.action && (
                                <div className="mt-4 space-y-3 rounded-xl border border-[var(--primary-border)] bg-card p-4">
                                  <div className="flex items-center gap-2 text-primary">
                                    <Sparkles size={14} />
                                    <span className="text-[11px] font-semibold uppercase tracking-[0.08em]">
                                      Ação proposta
                                    </span>
                                  </div>
                                  <p className="text-[13.5px] leading-[1.55] text-foreground">
                                    {m.action.description}
                                  </p>
                                  <div className="flex gap-2 pt-0.5">
                                    <Button
                                      onClick={() =>
                                        handleAction(i, m.action, true)
                                      }
                                      className="h-10 flex-1 text-[13px] font-semibold"
                                    >
                                      <Check size={15} className="mr-1.5" />
                                      Aceitar
                                    </Button>
                                    <Button
                                      variant="outline"
                                      onClick={() =>
                                        handleAction(i, m.action, false)
                                      }
                                      className="h-10 px-5 text-[13px] font-semibold"
                                    >
                                      Recusar
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        </motion.div>
                      </Fragment>
                    );
                  })}
                  {chatMut.isPending && (
                    <div
                      role="status"
                      className="mt-5 flex items-start gap-2.5"
                    >
                      <div
                        aria-hidden="true"
                        className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60 text-primary"
                      >
                        <GraduationCap size={14} />
                      </div>
                      <div className="flex items-center gap-2 rounded-2xl rounded-tl-md border border-border/70 bg-secondary/30 px-3.5 py-2.5">
                        <span className="flex gap-1" aria-hidden="true">
                          {[0, 150, 300].map((delay) => (
                            <span
                              key={delay}
                              className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary"
                              style={{ animationDelay: `${delay}ms` }}
                            />
                          ))}
                        </span>
                        <span className="text-[12px] text-muted-foreground">
                          Mentor SOE está escrevendo…
                        </span>
                      </div>
                    </div>
                  )}
                  <div ref={endRef} className="h-2" />
                </>
              )}
            </div>
          </div>

          <AnimatePresence>
            {!atBottom && apiKey && messages.length > 0 && (
              <motion.button
                type="button"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                onClick={() => {
                  setAtBottom(true);
                  endRef.current?.scrollIntoView({
                    behavior: "smooth",
                    block: "end",
                  });
                }}
                className="absolute bottom-28 left-1/2 z-20 flex min-h-[40px] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card px-3.5 text-[12px] font-semibold text-foreground shadow-lg"
              >
                <ArrowDown size={14} /> Ir para o fim
              </motion.button>
            )}
          </AnimatePresence>

          {apiKey && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleSend();
              }}
              className="mentor-composer z-20 shrink-0 border-t border-border bg-card/80 px-3 py-2 backdrop-blur md:px-6 md:py-3"
              style={{
                paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))",
              }}
            >
              <div className="mx-auto w-full max-w-[46rem]">
                {offline && (
                  <div className="mb-2 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-[1.5] text-amber-700 dark:text-amber-300">
                    <AlertCircle size={14} className="mt-0.5 shrink-0" />
                    Sem internet. Seus recados e a memória continuam aqui; eu
                    respondo quando a conexão voltar.
                  </div>
                )}
                {chatMut.isError && (
                  <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
                    <AlertCircle size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1">
                      Não consegui responder agora. Seu texto voltou para o
                      campo.
                    </span>
                    <button
                      type="button"
                      onClick={handleSend}
                      className="min-h-[44px] rounded-md border border-destructive/30 bg-card px-3 text-[12px] font-semibold text-foreground"
                    >
                      Tentar de novo
                    </button>
                  </div>
                )}
                <div className="flex items-end gap-2 rounded-2xl border border-border bg-background p-1.5 focus-within:border-[var(--primary-border)] focus-within:ring-2 focus-within:ring-primary/20">
                  <textarea
                    ref={inputRef}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        handleSend();
                      }
                    }}
                    aria-label="Mensagem para o Mentor SOE"
                    placeholder="Pergunte ao mentor…"
                    rows={1}
                    className="max-h-[132px] min-h-[max(44px,calc(1lh_+_1.25rem))] flex-1 resize-none bg-transparent px-2.5 py-2 text-[16px] leading-[1.45] text-foreground outline-none placeholder:text-muted-foreground/70 custom-scrollbar sm:text-[15px]"
                  />
                  <button
                    type="submit"
                    aria-label="Enviar mensagem"
                    disabled={!input.trim() || chatMut.isPending}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                  >
                    {chatMut.isPending ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : (
                      <Send size={17} />
                    )}
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                  <span className="hidden sm:inline">
                    Enter envia · Shift + Enter quebra linha
                  </span>
                  <span className="sm:hidden">Toque na seta para enviar</span>
                  {chatMut.isPending && <span>Respondendo…</span>}
                </div>
              </div>
            </form>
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
                  ref={closeMemoryRef}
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
          <aside className="hidden min-h-0 w-72 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border/60 bg-card/30 p-4 custom-scrollbar xl:flex">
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
