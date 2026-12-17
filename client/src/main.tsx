import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG } from "@shared/const";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, splitLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import { Capacitor } from "@capacitor/core";
import App from "./App";
import { getLoginUrl, isLocalMode } from "./const";
import { createLocalLink } from "./lib/localLink";
import { installChunkRecovery } from "./lib/chunkRecovery";
import { bootstrapMentorDeepLink } from "./lib/mentorDeepLink";
import { MENTOR_AGENDA_EVENT } from "@shared/mentorFollowUp";
import "./index.css";

// Chunk lazy que não baixou (offline ou bundle antigo em cache): recarrega uma vez.
installChunkRecovery();

// Toque na notificação do Mentor: registrado ANTES do primeiro render, para o
// arranque frio não perder o recado na corrida com a montagem do React.
bootstrapMentorDeepLink();

// App local/offline: refetch agressivo só custa CPU e I/O de disco.
// Antes: retry 3 + staleTime 0 em 145 queries.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: 0,
    },
  },
});

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (isLocalMode()) return;
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;
  if (!isUnauthorized) return;

  const loginUrl = getLoginUrl();
  if (window.location.pathname === loginUrl) return;

  window.location.href = loginUrl;
};

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe((event) => {
  // Chat agendou follow-up (ack determinístico "Combinado: …"): avisa o
  // MentorBeatBoot para armar o timer exato sem esperar o tick de 5 min.
  // Cobre o caminho servidor/web; o cliente local emite o mesmo evento.
  if (
    event.type === "updated" &&
    event.action.type === "success" &&
    JSON.stringify(event.mutation.options.mutationKey ?? "").includes(
      '"mentor","chat"',
    ) &&
    String((event.mutation.state.data as any)?.reply ?? "").startsWith(
      "Combinado:",
    )
  ) {
    window.dispatchEvent(new CustomEvent(MENTOR_AGENDA_EVENT));
  }
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

const isStandalone = Capacitor.isNativePlatform();

const apiBase = (import.meta.env.VITE_API_URL as string) || "";
const trpcUrl = apiBase
  ? `${apiBase.replace(/\/$/, "")}/api/trpc`
  : "/api/trpc";

const trpcClient = trpc.createClient({
  links: [
    splitLink({
      condition: () => isStandalone,
      true: createLocalLink(),
      false: httpBatchLink({
        url: trpcUrl,
        transformer: superjson,
        fetch(input, init) {
          return globalThis.fetch(input, {
            ...(init ?? {}),
            headers: {
              ...(init?.headers ?? {}),
            },
            credentials: "include",
          });
        },
      }),
    }),
  ],
});

// Listener para salvar dados antes de fechar o Electron
if (typeof window !== "undefined" && (window as any).electron) {
  const { ipcRenderer } = (window as any).electron;
  if (ipcRenderer) {
    ipcRenderer.on("app-closing", async () => {
      // Invalidar todas as queries para forçar salvamento
      await queryClient.invalidateQueries();
      // Dar um tempo para as requisições serem completadas
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
  }
}

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>,
);
