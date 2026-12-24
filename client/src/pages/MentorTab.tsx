import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  Fragment,
} from "react";
import { trpc } from "@/lib/trpc";
import { useAppearanceLayout } from "@/contexts/ThemeContext";
import { MENTOR_RECADO_EVENT } from "@/lib/mentorBeat";
import { useLocation } from "wouter";
import {
  Brain,
  Send,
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
  MoreVertical,
} from "lucide-react";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MentorMemoryList } from "@/components/MentorMemoryPanel";
import { MentorContextPanel } from "@/components/MentorContextPanel";
import { selectMentorExam } from "@shared/mentorExam";
import {
  MentorReactionBar,
  type MentorMessageReactions,
} from "@/components/mentor/MentorReactionBar";
import {
  MentorOpportunityActions,
  type MentorOpportunityMeta,
  type MentorOpportunityReaction,
} from "@/components/mentor/MentorOpportunityActions";
import {
  MentorProactiveActions,
  type MentorProactiveControlAction,
  type MentorProactiveMeta,
} from "@/components/mentor/MentorProactiveActions";
import { applyMentorIntentControlAction } from "@shared/mentorQuiet";
import {
  bankSliceCount,
  parseMentorQuestionRequest,
  type MentorBankMeta,
  type MentorBankPreparedAction,
} from "@shared/mentorQuestionBank";
import { getBankMetaForMentor } from "@/lib/questionBankStore";
import {
  MentorDictationButton,
  MentorSpeakButton,
} from "@/components/mentor/MentorVoice";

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
  const {
    data: stats,
    isSuccess: statsLoaded,
    isError: statsFailed,
  } = trpc.dashboard.getStats.useQuery();
  const apiKey = (stats?.settings as any)?.aiApiKey ?? "";
  const mentorExam = selectMentorExam((stats?.settings as any) ?? {});
  const daysToExam = mentorExam?.daysRemaining ?? null;

  const isFocus =
    ((stats?.settings as any)?.uiMode ?? "focused") !== "complete";
  const provider = (stats?.settings as any)?.aiProvider ?? "gemini";

  const { data: regressionData } = trpc.mentor.getBrowserRegressions.useQuery({
    thresholdPp: 5,
  });
  const appearance = useAppearanceLayout();
  const regressions = regressionData?.regressions ?? [];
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
  // Reação a uma fala (emoji), separada da reação de oportunidade acima.
  const messageReact = trpc.mentor.messageReact.useMutation();
  const updateSettings = trpc.v10.updateV10Settings.useMutation();
  const proactiveFeedback = trpc.mentor.proactiveFeedback.useMutation();
  const utils = trpc.useUtils();
  const handleProactiveControl = (
    action: MentorProactiveControlAction,
    intent: string,
  ) => {
    if (action === "adiar") {
      proactiveFeedback.mutate(
        { type: "snoozed", intent },
        {
          onSuccess: () => toast.success("Adiado. Esse assunto volta depois."),
          onError: (e) => toast.error("Não consegui adiar. " + e.message),
        },
      );
      return;
    }
    const controls = applyMentorIntentControlAction(
      (stats?.settings as any)?.mentorIntentControls,
      intent,
      action,
      Date.now(),
    );
    updateSettings.mutate({ mentorIntentControls: controls } as any, {
      onSuccess: () => {
        utils.dashboard.getStats.invalidate();
        utils.mentor.beatPlan.invalidate();
        toast.success(
          action === "pausar_intencao"
            ? "Esse tipo de recado está pausado. Você pode retomar no Perfil."
            : "Combinado: menos desse tipo de recado.",
        );
      },
      onError: (e) => toast.error("Não consegui salvar. " + e.message),
    });
  };
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const pendingOpenRef = useRef<string>("");
  const screenRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const activeThreadId = Number(activeSessionId) || undefined;
  // Leva A+: com a tela aberta a conversa recarrega sozinha; recado vencido
  // aparece no fim sem o aluno tocar em nada (em segundo plano não consulta).
  const noticeQuery = trpc.mentor.messageForNotice.useQuery(
    { id: focusedMessageId ?? "" },
    { enabled: /^(?:n-)?[1-9]\d{0,14}$/.test(focusedMessageId ?? "") },
  );
  const notice = noticeQuery.data;
  const refetchNoticeRef = useRef(noticeQuery.refetch);
  refetchNoticeRef.current = noticeQuery.refetch;
  useEffect(() => {
    if (notice?.threadId) setActiveSessionId(String(notice.threadId));
  }, [notice?.threadId]);
  const markOpened = trpc.mentor.messageMarkRead.useMutation();
  const markOpenedRef = useRef(markOpened.mutate);
  markOpenedRef.current = markOpened.mutate;
  useEffect(() => {
    if (notice && !notice.read)
      markOpenedRef.current({ messageIds: [notice.id] });
  }, [notice]);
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
    notificationId: m.notificationId,
    role: m.role,
    content: m.content,
    createdAt: m.createdAt,
    // F2: item do motor chega como mensagem normal, com as três ações.
    kind: m.kind,
    reactions: (m.reactions ?? null) as MentorMessageReactions | null,
    opportunity:
      m.opportunity && typeof m.opportunity === "object"
        ? (m.opportunity as MentorOpportunityMeta)
        : null,
    // Recado proativo v2: botão de ação + 👍/👎 dentro da mensagem.
    proactive:
      m.proactive && typeof m.proactive === "object"
        ? (m.proactive as MentorProactiveMeta)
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

  // A cadeia de alturas é CSS (h-full/min-h-0 da rota até aqui, barra
  // inferior no fluxo do Layout). Só o teclado do Android precisa de
  // ajuste: o offset é quanto a borda inferior desta tela passa da borda
  // inferior do visualViewport. Se o WebView já encolheu o layout, é 0;
  // se o teclado sobrepõe, o composer sobe até encostar no teclado.
  useEffect(() => {
    const viewport = window.visualViewport;
    const el = screenRef.current;
    if (!viewport || !el) return;
    const apply = () => {
      const offset = Math.max(
        0,
        el.getBoundingClientRect().bottom -
          (viewport.offsetTop + viewport.height),
      );
      el.style.setProperty("--mentor-keyboard-offset", `${offset}px`);
      if (offset > 0 && atBottomRef.current) {
        requestAnimationFrame(() =>
          endRef.current?.scrollIntoView({ block: "end" }),
        );
      }
    };
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    window.addEventListener("resize", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
      window.removeEventListener("resize", apply);
      el.style.removeProperty("--mentor-keyboard-offset");
    };
  }, []);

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
  // Base de questões: o pacote vive neste aparelho, então é o cliente quem
  // lê o resumo e injeta no Mentor (contexto, pedido no chat, cartão de
  // ação preparada). `bankMetaLoaded` separa "ainda lendo" de "não
  // importada" — ausência só é afirmada depois da leitura.
  const [bankMeta, setBankMeta] = useState<MentorBankMeta | null>(null);
  const [bankMetaLoaded, setBankMetaLoaded] = useState(false);
  const [bankAction, setBankAction] = useState<MentorBankPreparedAction | null>(
    null,
  );
  const [bankAbsentNotice, setBankAbsentNotice] = useState(false);
  // Pedido literal do aluno, ecoado no cartão ("Você pediu: …").
  const [bankRequestText, setBankRequestText] = useState("");
  useEffect(() => {
    let cancelled = false;
    getBankMetaForMentor()
      .then((meta) => {
        if (cancelled) return;
        setBankMeta(meta);
        setBankMetaLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setBankMeta(null);
        setBankMetaLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const messages = useMemo<any[]>(() => {
    const base = ((messagesQuery.data ?? []) as any[]).map(toChatMessage);
    if (
      notice &&
      activeThreadId === notice.threadId &&
      !base.some((message) => message.messageId === notice.id)
    )
      base.unshift(toChatMessage(notice));
    return [
      ...base,
      ...liveProposals.map((action) => ({
        role: "assistant",
        content: "",
        action,
      })),
    ];
  }, [messagesQuery.data, liveProposals, notice, activeThreadId]);
  const [input, setInput] = useState("");
  // Estado "sem rede": o recado já gravado continua visível, a resposta espera.
  const [offline, setOffline] = useState(false);
  // 6.10.0: no celular a memória abre pelo cabeçalho. Mesmo conteúdo da lateral.
  const [memoryOpen, setMemoryOpen] = useState(false);
  // Lista de conversas: no modo focado ela não existe na lateral, então abre
  // por um botão do cabeçalho em qualquer largura.
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Reação otimista por mensagem; o servidor confirma e a lista recarrega.
  const [reactionOverrides, setReactionOverrides] = useState<
    Record<string, MentorMessageReactions | null>
  >({});
  // Rolagem: só desce sozinho quando o aluno já está no fim da conversa.
  const [atBottom, setAtBottom] = useState(true);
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
    const sync = () => {
      setFocusedMessageId(readFocusedMessageId());
      if (readFocusedMessageId()) void refetchNoticeRef.current();
    };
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
    if (!statsLoaded || !pendingPrompt.current || chatMut.isPending) return;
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
  }, [apiKey, chatMut, messages, provider, setMessages, statsLoaded]);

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
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
  };

  const handleAction = (msgIndex: number, action: any, accepted: boolean) => {
    if (accepted) {
      execAction.mutate({ type: action.type, payload: action.payload });
    }
    setMessages((prev) => prev.filter((_, i) => i !== msgIndex));
  };

  // A reação é confirmada pelo storage antes de abrir o trabalho preparado.
  const handleOpportunityReact = async (
    opportunity: MentorOpportunityMeta,
    reaction: MentorOpportunityReaction,
    hours?: number,
  ): Promise<boolean> => {
    const state = toOpportunityState(reaction);
    try {
      const data = await reactOpportunity.mutateAsync({
        opportunityId: opportunity.id,
        reaction: state,
        ...(hours === 1 || hours === 24 || hours === 72 ? { hours } : {}),
      });
      if (!data || data.updated === false) {
        toast.error("Esta ação perdeu a validade ou o material mudou.");
        void messagesQuery.refetch();
        return false;
      }
      const route = data.opportunity?.prepared?.route ?? opportunity.route;
      void messagesQuery.refetch();
      if (reaction === "start" && route) navigate(route);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não consegui salvar a reação.");
      return false;
    }
  };

  // Reagir não dispara resposta: só grava o sinal na fala. Otimista, com
  // reversão se o servidor recusar.
  const handleMessageReact = (message: any, emoji: string | null) => {
    if (!message?.messageId) return;
    const id = String(message.messageId);
    const previous =
      id in reactionOverrides ? reactionOverrides[id] : message.reactions;
    const next: MentorMessageReactions = {
      ...(previous ?? {}),
      user: emoji ? { emoji, at: Date.now() } : null,
    };
    setReactionOverrides((prev) => ({ ...prev, [id]: next }));
    messageReact.mutate(
      { messageId: message.messageId, emoji },
      {
        onSuccess: () => {
          void Promise.resolve(messagesQuery.refetch()).then(() => {
            setReactionOverrides((prev) => {
              const copy = { ...prev };
              delete copy[id];
              return copy;
            });
          });
        },
        onError: (error: any) => {
          setReactionOverrides((prev) => ({ ...prev, [id]: previous ?? null }));
          toast.error(error.message);
        },
      },
    );
  };

  const sendText = (raw: string) => {
    const userMsg = raw.trim();
    if (!userMsg || chatMut.isPending) return;
    // Pedido de questões da base: extração determinística + cartão de ação
    // preparada, zero LLM e sem exigir chave de IA. Só intercepta depois
    // que o resumo da base foi lido neste aparelho; sem base importada, o
    // cartão declara a ausência em vez de inventar treino.
    if (bankMetaLoaded) {
      const request = parseMentorQuestionRequest(userMsg, {
        disciplinas: Object.keys(bankMeta?.counts?.disciplina ?? {}),
        bancas: Object.keys(bankMeta?.counts?.banca ?? {}),
        // Taxonomia real de assuntos da base instalada (manifesto ou
        // derivada das questões no pacote antigo): é o que faz
        // "manda 10 de crase" virar fatia de assunto, não genérico.
        assuntos:
          bankMeta?.assuntos && bankMeta.assuntos.length > 0
            ? bankMeta.assuntos
            : Object.keys(bankMeta?.counts?.assunto ?? {}),
      });
      if (request) {
        setBankRequestText(userMsg);
        setInput("");
        setLiveProposals([]);
        atBottomRef.current = true;
        setAtBottom(true);
        if (bankMeta?.installed) {
          setBankAbsentNotice(false);
          setBankAction(request);
        } else {
          setBankAction(null);
          setBankAbsentNotice(true);
        }
        return;
      }
    }
    setInput("");
    setLiveProposals([]);
    atBottomRef.current = true;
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
      // Resumo da base lido neste aparelho: o servidor (zod) e o
      // localMentorChat leem questionBankMeta, injetam em
      // buildMentorFullContext({ questionBank }) e persistem o último
      // resumo em settings para o ciclo do catálogo enxergar a base.
      questionBankMeta: bankMetaLoaded ? bankMeta : undefined,
    });
  };

  const handleSend = () => sendText(input);

  const SidebarContent = (
    <div className="flex h-full min-h-0 flex-col bg-card/40">
      <div className="shrink-0 p-3 pb-2">
        <Button
          onClick={createNewSession}
          disabled={createThread.isPending}
          className="h-11 w-full justify-start gap-2 rounded-xl px-3 text-[13px] font-semibold shadow-none"
        >
          <Plus size={16} /> Nova conversa
        </Button>
        <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Conversas
        </p>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3 custom-scrollbar">
        {sessions.map((session) => (
          <div
            key={session.id}
            onClick={() => {
              setActiveSessionId(session.id);
              setIsSidebarOpen(false);
            }}
            className={cn(
              "group flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2.5 transition-colors",
              activeSessionId === session.id
                ? "bg-secondary"
                : "hover:bg-secondary/50",
            )}
          >
            <MessageSquare
              size={14}
              className={cn(
                "shrink-0",
                activeSessionId === session.id
                  ? "text-primary"
                  : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block truncate text-[13px]",
                  activeSessionId === session.id
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {session.title}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {new Date(session.createdAt).toLocaleDateString("pt-BR")}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Apagar conversa ${session.title}`}
              onClick={(event) => deleteSession(session.id, event)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground opacity-0 transition-all hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      <p className="shrink-0 border-t border-border/50 p-3 text-[11px] leading-[1.5] text-muted-foreground">
        Respostas com base no seu plano, revisões, erros e estatísticas. O
        Mentor não inventa número: ele cita de onde tirou.
      </p>
    </div>
  );

  return (
    <div
      ref={screenRef}
      className="mentor-screen flex h-full min-h-0 w-full overflow-hidden bg-background"
      style={{
        paddingBottom: "var(--mentor-keyboard-offset, 0px)",
      }}
    >
      {/* Trilho de conversas: só em tela larga; abaixo, modal pelo cabeçalho. */}
      <aside className="hidden w-[260px] shrink-0 border-r border-border/60 min-[1280px]:flex min-[1280px]:flex-col">
        {SidebarContent}
      </aside>

      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 z-[100] bg-background/80 backdrop-blur-md md:hidden"
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            className="fixed bottom-0 left-0 top-0 z-[101] w-[85vw] max-w-[320px] border-r border-border shadow-2xl soe-safe-y md:hidden"
          >
            <div className="flex h-full flex-col bg-background">
              <div className="flex justify-end border-b border-border/30 p-2">
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  aria-label="Fechar conversas"
                  className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary/50"
                >
                  <X size={20} />
                </button>
              </div>
              {SidebarContent}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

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
            className="fixed left-1/2 top-1/2 z-[111] flex max-h-[min(80vh,calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-2rem))] w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border/60 px-4 py-2">
              <p className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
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
                    "flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left transition-colors",
                    session.id === activeSessionId
                      ? "bg-[var(--primary-bg-subtle)]"
                      : "hover:bg-secondary/50",
                  )}
                >
                  <MessageSquare size={14} className="shrink-0 text-primary" />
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

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header
          className="soe-mentor-header relative z-20 flex min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/85 px-2 py-1 backdrop-blur-md md:h-14 md:px-5 md:py-0"
          style={{ paddingTop: "max(0.25rem, env(safe-area-inset-top, 0px))" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {!isFocus && (
              <button
                type="button"
                onClick={() => setIsSidebarOpen(true)}
                aria-label="Abrir conversas"
                className="flex h-11 w-11 items-center justify-center rounded-full text-primary transition-colors hover:bg-secondary/60 md:hidden"
              >
                <Menu size={18} />
              </button>
            )}
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--primary-bg-subtle)] text-primary">
              <Brain size={17} />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-[16px] font-semibold tracking-[-0.01em] text-foreground md:text-[15px]">
                <span className="previous-only">Mentor SOE</span><span className="modern-only">Mentor IA</span>
              </h1>
              <p className="hidden truncate text-[11.5px] text-muted-foreground sm:block">
                Plano, revisões e erros no contexto
              </p>
            </div>
          </div>

          <div className="relative flex shrink-0 items-center gap-1.5">
            {hasRegressions && (
              <button
                type="button"
                onClick={() => setShowRegressions(!showRegressions)}
                aria-expanded={showRegressions}
                aria-label={`${regressions.length} alertas de queda`}
                className="hidden min-h-[44px] items-center gap-2 rounded-full border border-destructive/25 bg-destructive/10 px-3 text-[12px] font-semibold text-destructive transition-colors hover:bg-destructive/15 md:flex"
              >
                <ShieldAlert size={14} />
                <span className="hidden min-[1280px]:inline">
                  {regressions.length} alertas de queda
                </span>
                <span className="min-[1280px]:hidden">
                  {regressions.length}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSessionsOpen(true)}
              aria-label="Conversas"
              aria-haspopup="dialog"
              className="hidden h-11 items-center gap-2 rounded-full px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-secondary/70 md:flex min-[1280px]:hidden"
            >
              <History size={15} className="text-primary" />
              <span className="hidden min-[1280px]:inline">Conversas</span>
            </button>
            <button
              type="button"
              onClick={() => setMemoryOpen((value) => !value)}
              aria-label="O que eu lembro de você"
              aria-expanded={memoryOpen}
              className={cn(
                "hidden h-11 items-center gap-2 rounded-full px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-secondary/70 md:flex",
                memoryOpen && "bg-secondary",
              )}
            >
              <Brain size={15} className="text-primary" />
              <span className="hidden min-[1280px]:inline">Memória</span>
            </button>
            <button
              type="button"
              onClick={createNewSession}
              aria-label="Nova conversa"
              disabled={createThread.isPending}
              className="flex h-11 items-center gap-1.5 rounded-full bg-[var(--primary-bg-subtle)] px-3 text-[12.5px] font-semibold text-primary transition-colors hover:bg-primary/15 disabled:opacity-50"
            >
              <MessageSquarePlus size={16} />
              <span className="hidden min-[1280px]:inline">Nova</span>
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-label="Mais opções do Mentor"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="flex h-11 w-11 items-center justify-center rounded-full text-foreground transition-colors hover:bg-secondary/70 md:hidden"
            >
              <MoreVertical size={18} />
            </button>
            {menuOpen && (
              <>
                <button
                  type="button"
                  aria-label="Fechar menu"
                  className="fixed inset-0 z-30 cursor-default bg-transparent"
                  onClick={() => setMenuOpen(false)}
                />
                <div
                  role="menu"
                  className="absolute right-0 top-12 z-40 w-56 overflow-hidden rounded-2xl border border-border bg-card p-1.5 shadow-2xl md:hidden"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setMemoryOpen(true);
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-foreground hover:bg-secondary/60"
                  >
                    <Brain size={15} className="text-primary" /> Memória
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setSessionsOpen(true);
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-foreground hover:bg-secondary/60"
                  >
                    <History size={15} className="text-primary" /> Conversas
                  </button>
                  {hasRegressions && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setShowRegressions(!showRegressions);
                      }}
                      className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium text-destructive hover:bg-destructive/10"
                    >
                      <ShieldAlert size={15} /> {regressions.length} alertas de
                      queda
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </header>

        <AnimatePresence>
          {showRegressions && hasRegressions && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="relative z-20 shrink-0 overflow-hidden border-b border-destructive/20 bg-destructive/5"
            >
              <div className="grid max-h-[40vh] grid-cols-1 gap-3 overflow-y-auto p-4 custom-scrollbar md:grid-cols-2 lg:grid-cols-3">
                {regressions.map((regression) => {
                  const { topicName, disciplineName, previousAccuracy, currentAccuracy, delta } = regression;
                  const bankFilters = new URLSearchParams({
                    disciplina: disciplineName,
                    assunto: topicName,
                  });
                  return (
                    <article
                      key={JSON.stringify([disciplineName, topicName])}
                      className="min-w-0 space-y-3 rounded-xl border border-border/50 bg-card p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="break-words text-sm font-semibold">{topicName}</h2>
                          <p className="text-xs text-muted-foreground">{disciplineName}</p>
                        </div>
                        <span className="flex shrink-0 items-center gap-1 text-xs font-bold tabular-nums text-destructive">
                          <TrendingDown size={14} aria-hidden="true" />{delta} pp
                        </span>
                      </div>
                      {appearance !== "previous" && Number.isFinite(previousAccuracy) && Number.isFinite(currentAccuracy) && (
                        <div className="space-y-2" aria-label="Acurácia nos últimos relatórios do Browser">
                          {[
                            { label: "Relatório anterior", accuracy: previousAccuracy },
                            { label: "Último relatório", accuracy: currentAccuracy },
                          ].map(({ label, accuracy }) => (
                            <div key={label}>
                              <div className="mb-1 flex justify-between gap-2 text-xs text-muted-foreground">
                                <span>{label}</span><strong>{accuracy}%</strong>
                              </div>
                              <div className="h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
                                <div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(0, Math.min(100, accuracy))}%` }} />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {appearance !== "previous" && (
                          <>
                            <Button type="button" size="sm" variant="outline"
                              onClick={() => navigate(`/questoes?${bankFilters}`)}>
                              Praticar tópico
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => {
                              setInput((draft) => draft.trim() || `Ajude-me a revisar ${topicName} em ${disciplineName}.`);
                              setShowRegressions(false);
                              inputRef.current?.focus();
                            }}>
                              Revisar teoria
                            </Button>
                          </>
                        )}
                        <Button type="button" size="sm" variant="ghost"
                          title="Gerar mnemônico"
                          aria-label={`Gerar mnemônico para ${topicName}`}
                          onClick={() => {
                            if (!apiKey) {
                              toast.error("Configure sua chave.");
                              return;
                            }
                            chatMut.mutate({
                              message: `Gere um mnemônico para "${topicName}" (${disciplineName}). Tive uma queda de ${Math.abs(delta)} pontos percentuais.`,
                              history: [], apiKey, provider, platform: mentorChatPlatform(),
                            });
                            setShowRegressions(false);
                          }}
                        >
                          <Wand2 size={14} aria-hidden="true" /> Mnemônico
                        </Button>
                      </div>
                    </article>
                  );
                })}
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
          className="relative z-10 min-h-0 flex-1 overflow-y-auto px-4 py-4 custom-scrollbar md:px-6 md:py-7"
        >
          <div className="mx-auto w-full max-w-[50rem]">
            {bootingConversation ? (
              <div
                className="space-y-6 py-2"
                aria-busy="true"
                aria-label="Carregando a conversa"
              >
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex items-start gap-3">
                    <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-secondary" />
                    <div className="w-full max-w-[85%] space-y-2 pt-1">
                      <div className="h-3 w-1/3 animate-pulse rounded bg-secondary" />
                      <div className="h-3 w-full animate-pulse rounded bg-secondary" />
                      <div className="h-3 w-4/5 animate-pulse rounded bg-secondary" />
                    </div>
                  </div>
                ))}
              </div>
            ) : messages.length === 0 && !chatMut.isPending ? (
              <div className="flex min-h-[45vh] flex-col items-center justify-center gap-6 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--primary-bg-subtle)] text-primary">
                  <GraduationCap size={26} />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-[17px] font-semibold text-foreground">
                    Pergunte ao seu mentor
                  </h2>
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
                      className="flex min-h-[52px] items-center gap-2.5 rounded-2xl border border-border/70 bg-card px-3.5 py-3 text-left text-[13px] font-medium text-foreground transition-colors hover:border-[var(--primary-border)] hover:bg-[var(--primary-bg-subtle)]"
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
                  const next = messages[i + 1];
                  const currentDay =
                    typeof m.createdAt === "string"
                      ? dayKey(m.createdAt)
                      : null;
                  const prevDay =
                    prev && typeof prev.createdAt === "string"
                      ? dayKey(prev.createdAt)
                      : null;
                  const showDay = Boolean(currentDay && currentDay !== prevDay);
                  const sameAuthor = prev?.role === m.role && !showDay;
                  const lastOfBlock = next?.role !== m.role;
                  const clock = clockLabel(m.createdAt);
                  const isFocused =
                    focusedMessageId &&
                    m.messageId &&
                    (String(m.messageId) === focusedMessageId ||
                      (m.notificationId &&
                        `n-${m.notificationId}` === focusedMessageId));
                  const reactions =
                    m.messageId && String(m.messageId) in reactionOverrides
                      ? reactionOverrides[String(m.messageId)]
                      : (m.reactions ?? null);

                  const body = (
                    <>
                      {isUser ? (
                        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[15px] leading-[1.6]">
                          {m.content}
                        </p>
                      ) : m.content ? (
                        <>
                          <RenderText text={m.content} />
                          <MentorSpeakButton text={m.content} />
                        </>
                      ) : null}

                      {!isUser &&
                        Array.isArray(m.sources) &&
                        m.sources.length > 0 && (
                          <p className="mt-2.5 text-[11px] leading-[1.5] text-muted-foreground">
                            Fontes:{" "}
                            {m.sources.map((source: any, index: number) => (
                              <span
                                key={source.id}
                                title={`${source.label} — ${source.detail}`}
                              >
                                {index > 0 && " · "}[{source.id}] {source.label}
                              </span>
                            ))}
                          </p>
                        )}

                      {!isUser && m.opportunity && (
                        <MentorOpportunityActions
                          opportunity={m.opportunity}
                          onReact={(reaction, hours) =>
                            handleOpportunityReact(
                              m.opportunity,
                              reaction,
                              hours,
                            )
                          }
                        />
                      )}

                      {!isUser && m.proactive?.intent && (
                        <MentorProactiveActions
                          proactive={m.proactive}
                          userEmoji={reactions?.user?.emoji ?? null}
                          onNavigate={(route) => navigate(route)}
                          onReact={(emoji) => handleMessageReact(m, emoji)}
                          onControlAction={handleProactiveControl}
                        />
                      )}

                      {m.action && (
                        <div className="mt-4 space-y-3 rounded-2xl border border-[var(--primary-border)] bg-card p-4">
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
                              onClick={() => handleAction(i, m.action, true)}
                              className="h-11 flex-1 text-[13px] font-semibold"
                            >
                              <Check size={15} className="mr-1.5" />
                              Aceitar
                            </Button>
                            <Button
                              variant="outline"
                              onClick={() => handleAction(i, m.action, false)}
                              className="h-11 px-5 text-[13px] font-semibold"
                            >
                              Recusar
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  );

                  return (
                    <Fragment key={m.messageId ?? `local-${i}`}>
                      {showDay && (
                        <div
                          role="separator"
                          aria-label={dayLabel(m.createdAt)}
                          className="flex items-center gap-3 py-4"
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
                        id={
                          isFocused
                            ? `msg-${focusedMessageId}`
                            : m.messageId
                              ? `msg-${m.messageId}`
                              : undefined
                        }
                        className={cn(
                          "group/message scroll-mt-24",
                          sameAuthor ? "mt-2" : "mt-6",
                          isFocused && "rounded-3xl bg-primary/5 p-2",
                        )}
                      >
                        {isUser ? (
                          <div className="flex flex-col items-end">
                            <div className="min-w-0 max-w-[88%] md:max-w-[75%]">
                              <MentorReactionBar
                                reactions={reactions}
                                align="right"
                                disabled={!m.messageId}
                                onReact={(emoji) =>
                                  handleMessageReact(m, emoji)
                                }
                              >
                                <div
                                  className={cn(
                                    "rounded-3xl rounded-br-lg bg-[var(--primary-bg-subtle)] px-4 py-3 text-foreground md:py-2.5",
                                    isFocused && "ring-2 ring-primary/40",
                                  )}
                                >
                                  {body}
                                </div>
                              </MentorReactionBar>
                            </div>
                            {clock && lastOfBlock && (
                              <time
                                dateTime={m.createdAt}
                                className="mt-1 pr-2 text-[11px] tabular-nums text-muted-foreground"
                              >
                                {clock}
                              </time>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-start gap-3">
                            {sameAuthor ? (
                              <div
                                aria-hidden="true"
                                className="w-8 shrink-0"
                              />
                            ) : (
                              <div
                                aria-hidden="true"
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary/70 text-primary"
                              >
                                <GraduationCap size={15} />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              {!sameAuthor && (
                                <div className="mb-1 flex items-baseline gap-2 text-[12px]">
                                  <span className="font-semibold text-foreground/80">
                                    Mentor SOE
                                  </span>
                                  {m.opportunity && (
                                    <span className="rounded-full bg-[var(--primary-bg-subtle)] px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--mentor-accent)]">
                                      Sugestão
                                    </span>
                                  )}
                                  {clock && (
                                    <time
                                      dateTime={m.createdAt}
                                      className="tabular-nums text-muted-foreground opacity-0 transition-opacity group-hover/message:opacity-100"
                                    >
                                      {clock}
                                    </time>
                                  )}
                                </div>
                              )}
                              <MentorReactionBar
                                reactions={reactions}
                                align="left"
                                disabled={!m.messageId}
                                onReact={(emoji) =>
                                  handleMessageReact(m, emoji)
                                }
                              >
                                <div
                                  className={cn(
                                    "min-w-0 text-foreground",
                                    m.opportunity &&
                                      "border-l-2 border-l-[var(--mentor-accent)] pl-3",
                                    isFocused && "ring-2 ring-primary/40",
                                  )}
                                >
                                  {body}
                                </div>
                              </MentorReactionBar>
                              {clock && lastOfBlock && sameAuthor && (
                                <time
                                  dateTime={m.createdAt}
                                  className="mt-1 block text-[11px] tabular-nums text-muted-foreground"
                                >
                                  {clock}
                                </time>
                              )}
                            </div>
                          </div>
                        )}
                      </motion.div>
                    </Fragment>
                  );
                })}
                {chatMut.isPending && (
                  <div role="status" className="mt-6 flex items-start gap-3">
                    <div
                      aria-hidden="true"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary/70 text-primary"
                    >
                      <GraduationCap size={15} />
                    </div>
                    <div className="flex items-center gap-2 pt-2">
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
                atBottomRef.current = true;
                setAtBottom(true);
                endRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "end",
                });
              }}
              className="absolute bottom-32 left-1/2 z-20 flex min-h-[44px] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card px-4 text-[12px] font-semibold text-foreground shadow-lg"
            >
              <ArrowDown size={14} /> Ir para o fim
            </motion.button>
          )}
        </AnimatePresence>

        {(bankAction || bankAbsentNotice) && (
          <div className="relative z-20 shrink-0 px-3 pb-2 md:px-6">
            <div className="mx-auto flex w-full max-w-[50rem] flex-wrap items-center gap-2 rounded-2xl border border-border bg-card px-3 py-2 text-[12px] leading-[1.5] text-foreground">
              <GraduationCap size={14} className="shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                {bankRequestText && (
                  <span className="block font-medium">
                    Você pediu: “{bankRequestText}”
                  </span>
                )}
                {bankAction
                  ? (() => {
                      const slice = bankSliceCount(bankMeta, bankAction.filter);
                      return `${bankAction.label} — ${
                        bankAction.kind === "simulado"
                          ? "simulado pronto"
                          : "treino pronto"
                      } na aba Questões${
                        slice != null
                          ? ` (${slice} ${slice === 1 ? "questão" : "questões"} nessa fatia da base)`
                          : ""
                      }.`;
                    })()
                  : "A base de questões ainda não foi importada neste aparelho. Importe o pacote na aba Questões para treinar por ela; o treino pelo Browser continua disponível."}
                {bankAction?.filter.assuntos &&
                  bankAction.filter.assuntos.length > 0 && (
                    <span className="block text-[11px] text-muted-foreground">
                      Assunto aproximado (≈79% numa amostra auditada).
                    </span>
                  )}
              </span>
              <button
                type="button"
                onClick={() =>
                  navigate(bankAction ? bankAction.route : "/questoes")
                }
                className="min-h-[44px] rounded-full bg-primary px-3 text-[12px] font-semibold text-primary-foreground"
              >
                {bankAction
                  ? bankAction.kind === "simulado"
                    ? "Começar simulado"
                    : "Começar treino"
                  : "Abrir Questões"}
              </button>
              <button
                type="button"
                aria-label="Fechar aviso da base de questões"
                onClick={() => {
                  setBankAction(null);
                  setBankAbsentNotice(false);
                  setBankRequestText("");
                }}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-muted-foreground"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {statsLoaded && (
          <div className="mentor-composer relative z-20 shrink-0 bg-gradient-to-t from-background via-background/95 to-transparent px-3 pb-3 pt-3 md:px-6 md:pb-5 md:pt-4">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleSend();
              }}
              className="mx-auto w-full max-w-[50rem]"
            >
              {!apiKey && (
                <p className="mb-2 text-xs text-muted-foreground">
                  Lembretes e treinos da base estão disponíveis. Para outras
                  respostas,{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => navigate("/profile#settings")}
                  >
                    configure a IA
                  </button>
                  .
                </p>
              )}
              {offline && (
                <div className="mb-2 flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-[1.5] text-amber-700 dark:text-amber-300">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  Sem internet. Seus recados e a memória continuam aqui; eu
                  respondo quando a conexão voltar.
                </div>
              )}
              {chatMut.isError && (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
                  <AlertCircle size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    Não consegui responder agora. Seu texto voltou para o campo.
                  </span>
                  <button
                    type="button"
                    onClick={handleSend}
                    className="min-h-[44px] rounded-full border border-destructive/30 bg-card px-3 text-[12px] font-semibold text-foreground"
                  >
                    Tentar de novo
                  </button>
                </div>
              )}
              <div className="flex items-end gap-2 rounded-3xl border border-border bg-card p-2 shadow-[0_10px_36px_rgba(0,0,0,0.28)] transition-colors focus-within:border-[var(--primary-border)] focus-within:ring-2 focus-within:ring-primary/25 md:p-1.5">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      handleSend();
                    }
                  }}
                  aria-label="Mensagem para o Mentor SOE"
                  data-mentor-composer
                  placeholder="Pergunte ao mentor…"
                  rows={1}
                  className="max-h-[132px] min-h-[48px] flex-1 resize-none bg-transparent px-3 py-3 text-[16px] leading-[1.45] text-foreground outline-none placeholder:text-muted-foreground custom-scrollbar sm:text-[15px] md:min-h-[44px] md:py-2.5"
                />
                <MentorDictationButton
                  onTranscript={(text) =>
                    setInput((previous) =>
                      previous.trim() ? `${previous.trim()} ${text}` : text,
                    )
                  }
                />
                <button
                  type="submit"
                  aria-label="Enviar mensagem"
                  disabled={!input.trim() || chatMut.isPending}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40 md:h-11 md:w-11"
                >
                  {chatMut.isPending ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : (
                    <Send size={17} />
                  )}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      <AnimatePresence>
        {memoryOpen && (
          <>
            <motion.div
              aria-hidden="true"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setMemoryOpen(false)}
              className="fixed inset-0 z-[130] bg-background/70 backdrop-blur-sm"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="O que eu lembro de você"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "tween", duration: 0.22 }}
              className="fixed bottom-0 right-0 top-0 z-[131] flex w-[min(92vw,380px)] flex-col border-l border-border bg-card shadow-2xl soe-safe-y"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-4 py-2">
                <p className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  <Brain size={15} className="text-primary" /> Memória e
                  contexto
                </p>
                <button
                  ref={closeMemoryRef}
                  type="button"
                  onClick={() => setMemoryOpen(false)}
                  aria-label="Fechar memória"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary/60"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 custom-scrollbar">
                <div className="space-y-2.5 rounded-2xl border border-border/60 bg-background/40 p-3.5 text-[12px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">Concurso</span>
                    <b className="truncate text-right text-foreground">
                      {mentorExam?.name ??
                        (statsFailed
                          ? "Não consegui ler agora"
                          : statsLoaded
                            ? "Nenhum concurso cadastrado"
                            : "Carregando...")}
                    </b>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">
                      Dias restantes
                    </span>
                    <b className="text-foreground">
                      {daysToExam == null
                        ? "—"
                        : daysToExam >= 0
                          ? daysToExam
                          : `passou há ${Math.abs(daysToExam)}d`}
                    </b>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">Sessão</span>
                    <b className="truncate text-right text-foreground">
                      {activeSession?.title ?? "Mentor"}
                    </b>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">Criada</span>
                    <b className="text-foreground">
                      {new Date(
                        activeSession?.createdAt ?? Date.now(),
                      ).toLocaleDateString("pt-BR")}
                    </b>
                  </div>
                </div>
                <div>
                  <p className="pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    O que o Mentor vê
                  </p>
                  <MentorContextPanel />
                </div>
                <div>
                  <p className="pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    O que eu lembro de você
                  </p>
                  <MentorMemoryList />
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
