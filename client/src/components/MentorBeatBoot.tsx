import { MENTOR_STUDY_CHANGED } from "@/lib/studyState";
import { recordNotices } from "@/lib/notificationInbox";
import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { trpc } from "@/lib/trpc";
import {
  MentorBeat,
  applyMentorDesktopLedger,
  importMentorNativeLedgerDeliveries,
  importMentorNativeLedgerFeedback,
  materializeMentorWorkerDeliveries,
  readMentorDesktopLedger,
  recordMentorDesktopDecision,
  requestMentorNotificationPermission,
  syncMentorNativeGuard,
  syncMentorNativeSnapshot,
} from "@/lib/mentorBeat";
import { decideMentorNative } from "@shared/mentorNativeSnapshot";
import { runMentorBeatIgnition } from "@/lib/mentorBeatIgnition";
import { syncMentorFollowUpsNative } from "@/lib/mentorFollowUpNative";
import { mentorPausedUntil } from "@shared/mentorPolicy";
import { MENTOR_AGENDA_EVENT } from "@shared/mentorFollowUp";
import {
  MENTOR_BEAT_CYCLE_KEY,
  MENTOR_BEAT_RERUN_EVENT,
  readMentorBeatStatus,
} from "@/lib/mentorBeatStatus";

/**
 * Ignição repetível e diagnosticável do recado proativo.
 *
 * Não é mais one-shot: roda na abertura, quando chave/pausa/plano/settings
 * mudam, no retorno ao primeiro plano/foco (permissão concedida fora do app)
 * e pelo botão manual do Perfil. A máquina em mentorBeatIgnition persiste o
 * motivo de qualquer silêncio e só conclui o ciclo após o Android confirmar
 * a fila completa.
 */
export { MENTOR_BEAT_CYCLE_KEY };
export { MENTOR_BEAT_BUDGET_MS } from "@/lib/mentorBeatIgnition";

export function mentorBeatCycleKey(plan: { window?: string }): string {
  return plan.window ?? "";
}

/** Marca do último ciclo do motor (retorno ao primeiro plano, tick de 5 min). */
export const MENTOR_PROACTIVE_AT_KEY = "soe_mentor_proactive_at";
/** Leva A+: com o app aberto o ciclo roda a cada 5 min (era 30 min). */
export const MENTOR_PROACTIVE_FOREGROUND_MS = 5 * 60_000;
/** Evento para a tela recarregar sozinha quando um recado vence. */
const MENTOR_RECADO_EVENT_LOCAL = "soe:mentor-recado";

export function MentorBeatBoot() {
  const native = Capacitor.isNativePlatform();
  const utils = trpc.useUtils();
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  // Desktop também lê o plano: o timer do processo decide com o snapshot.
  const { data: plan } = trpc.mentor.beatPlan.useQuery(undefined, {
    staleTime: 60_000,
  });
  const proactive = trpc.mentor.proactiveTurn.useMutation();
  const proactiveFeedback = trpc.mentor.proactiveFeedback.useMutation();
  const messageAppend = trpc.mentor.messageAppend.useMutation();
  const messageAppendRef = useRef(messageAppend.mutateAsync);
  messageAppendRef.current = messageAppend.mutateAsync;
  const proactiveFeedbackRef = useRef(proactiveFeedback.mutateAsync);
  proactiveFeedbackRef.current = proactiveFeedback.mutateAsync;
  const clearFuture = trpc.mentor.clearFutureAgenda.useMutation();
  // Motor F1: só pensa e grava. Não depende de chave, permissão ou rede.
  const motor = trpc.mentor.proactiveCycle.useMutation();
  const motorRef = useRef(motor.mutate);
  motorRef.current = motor.mutate;
  const utilsRef = useRef(utils);
  utilsRef.current = utils;
  const followUp = trpc.mentor.followUpDispatch.useMutation();
  const followUpRef = useRef(followUp.mutate);
  followUpRef.current = followUp.mutate;

  useEffect(() => {
    let active = false;
    let pending = false;
    let disposed = false;
    let writeTimer: ReturnType<typeof setTimeout> | undefined;

    const run = (origem: "abertura" | "retorno" | "estudo") => {
      if (disposed) return;
      if (active) {
        pending = true;
        return;
      }
      active = true;
      motorRef.current(
        { origem },
        {
          onSuccess: (result) => {
            if (!result) return;
            recordNotices(
              (result.notices ?? []).map(({ messageId, text, at }) => ({
                id: `mentor-message:${messageId}`,
                messageId: String(messageId),
                source: "mentor",
                title: "Mentor SOE",
                body: text,
                at,
              })),
            );
            if (result.delivered || result.progressUpdated) {
              window.dispatchEvent(new CustomEvent(MENTOR_RECADO_EVENT_LOCAL));
              void utilsRef.current.mentor.currentMission.invalidate();
              void utilsRef.current.mentor.threadList.invalidate();
              void utilsRef.current.mentor.threadMessages.invalidate();
            }
          },
          onSettled: () => {
            active = false;
            if (!pending) return;
            pending = false;
            run("estudo");
          },
        },
      );
    };
    run("abertura");
    const onVisible = () => {
      if (document.visibilityState === "visible") run("retorno");
    };
    const onWrite = () => {
      clearTimeout(writeTimer);
      writeTimer = setTimeout(() => {
        run("estudo");
        void utilsRef.current.mentor.beatPlan.invalidate();
      }, 250);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(MENTOR_STUDY_CHANGED, onWrite);
    const tick = setInterval(onVisible, MENTOR_PROACTIVE_FOREGROUND_MS);
    return () => {
      disposed = true;
      clearTimeout(writeTimer);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(MENTOR_STUDY_CHANGED, onWrite);
    };
  }, []);

  // Leva A+: agenda vencida (follow-up no horário exato e recado planejado)
  // entra no fim da conversa com o app aberto; a tela recarrega sozinha.
  useEffect(() => {
    let cancelled = false;
    let exactTimer: ReturnType<typeof setTimeout> | null = null;

    const arm = (nextAt: number | null) => {
      if (exactTimer) clearTimeout(exactTimer);
      exactTimer = null;
      if (cancelled || nextAt == null || !Number.isFinite(nextAt)) return;
      // Oculto: não re-arma nem dispara; o visibilitychange retoma.
      if (document.visibilityState !== "visible") return;
      const wait = Math.max(250, Math.min(nextAt - Date.now(), 60 * 60_000));
      exactTimer = setTimeout(() => {
        exactTimer = null;
        if (document.visibilityState === "visible") dispatch();
      }, wait);
    };

    const dispatch = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      followUpRef.current(
        { now: Date.now() },
        {
          onSuccess: (result: any) => {
            if (cancelled) return;
            if (result && Number(result.delivered) > 0) {
              window.dispatchEvent(new CustomEvent(MENTOR_RECADO_EVENT_LOCAL));
            }
            // Item cancelado no despacho (pausa/prova/guardiao) nao pode
            // disparar depois pela fila nativa. Entregue fica: o alarme
            // ainda avisa, e a proxima sincronizacao limpa.
            if (result && Number(result.cancelled) > 0) {
              void syncMentorFollowUpsNative();
            }
            arm(result?.nextAt ?? null);
          },
          onError: () => arm(null),
        },
      );
    };

    dispatch();
    void syncMentorFollowUpsNative();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") dispatch();
    }, MENTOR_PROACTIVE_FOREGROUND_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        dispatch();
        // Retorno ao primeiro plano repara a fila nativa de follow-ups
        // (permissao/pausa/prova podem ter mudado com o app fechado).
        void syncMentorFollowUpsNative();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    // Chat acabou de agendar/cancelar: despacha já para armar o timer exato
    // do nextAt e sincroniza a fila nativa na hora — é ela que entrega com
    // o app fechado; cancelar aqui remove o alarme.
    const onAgenda = () => {
      dispatch();
      void syncMentorFollowUpsNative();
    };
    window.addEventListener(MENTOR_AGENDA_EVENT, onAgenda);
    return () => {
      cancelled = true;
      if (exactTimer) clearTimeout(exactTimer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(MENTOR_AGENDA_EVENT, onAgenda);
    };
  }, []);

  useEffect(() => {
    if (!native) return;
    let importing = false;
    const readLedger = async () => {
      if (importing || document.visibilityState !== "visible") return;
      importing = true;
      try {
        const added = await importMentorNativeLedgerDeliveries();
        if (added > 0) void utilsRef.current.mentor.beatPlan.invalidate();
        const materialized = await materializeMentorWorkerDeliveries((input) =>
          messageAppendRef.current(input),
        );
        if (materialized) {
          window.dispatchEvent(new CustomEvent(MENTOR_RECADO_EVENT_LOCAL));
          void utilsRef.current.mentor.threadList.invalidate();
        }
        await importMentorNativeLedgerFeedback((event) =>
          proactiveFeedbackRef.current({
            type: event.type,
            intent: event.intent ?? undefined,
            at: event.at,
            hour: event.hour,
          }),
        );
      } catch {
        // A próxima abertura ou retorno lê novamente as entregas do aparelho.
      } finally {
        importing = false;
      }
    };
    const readOnReturn = () => void readLedger();
    void readLedger();
    document.addEventListener("visibilitychange", readOnReturn);
    window.addEventListener(MENTOR_RECADO_EVENT_LOCAL, readOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", readOnReturn);
      window.removeEventListener(MENTOR_RECADO_EVENT_LOCAL, readOnReturn);
    };
  }, [native]);

  // Desktop: timer do processo decide com o app aberto/minimizado, com as
  // mesmas regras do worker Android, e registra a última decisão para o
  // status. Limite declarado: com o app encerrado não há processo, então
  // nada decide nem notifica (sem servidor/push).
  useEffect(() => {
    if (native) return;
    // Entregas do timer desktop também viram mensagem na conversa.
    void materializeMentorWorkerDeliveries(
      (input) => messageAppendRef.current(input as any),
      readMentorDesktopLedger(),
    )
      .then((materialized) => {
        if (materialized > 0)
          window.dispatchEvent(new CustomEvent(MENTOR_RECADO_EVENT_LOCAL));
      })
      .catch(() => 0);
    const decide = () => {
      const snapshot = (plan as any)?.snapshot;
      if (!snapshot) return;
      const decision = decideMentorNative({
        // Ledger desktop fundido: sem ele, cada tick de 5 min notificava
        // o mesmo fato, porque a entrega nunca era gravada.
        snapshot: applyMentorDesktopLedger(snapshot),
        now: Date.now(),
        mode: "periodic",
      });
      // Desktop honesto: só registra "entregou" se a notificação foi criada
      // de verdade (permissão concedida); sem permissão vira silêncio com
      // motivo, nunca notificação imaginada no status.
      const delivered = recordMentorDesktopDecision(decision as any);
      if (delivered.delivered) {
        void materializeMentorWorkerDeliveries(
          (input) => messageAppendRef.current(input),
          readMentorDesktopLedger(),
        )
          .then((count) => {
            if (count)
              window.dispatchEvent(new CustomEvent(MENTOR_RECADO_EVENT_LOCAL));
          })
          .catch(() => undefined);
      }
    };
    decide();
    const timer = setInterval(decide, MENTOR_PROACTIVE_FOREGROUND_MS);
    return () => clearInterval(timer);
  }, [native, plan]);

  const apiKey = (stats?.settings as any)?.aiApiKey ?? "";
  const provider = (stats?.settings as any)?.aiProvider ?? "gemini";
  const latestRef = useRef<any>(null);
  latestRef.current = { stats, plan, apiKey, provider };
  const runningRef = useRef<Promise<void> | null>(null);
  const queuedRef = useRef<{ trigger: string; forceRetry: boolean } | null>(
    null,
  );
  const lastSignatureRef = useRef("");
  const lastAttemptRef = useRef(0);
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    if (!native) return;
    // Snapshot fresco para o worker nativo decidir com o app fechado.
    void syncMentorNativeGuard((plan as any)?.guard);
    void syncMentorNativeSnapshot((plan as any)?.snapshot);
    let cancelled = false;

    const signatureFor = (current: any) =>
      JSON.stringify({
        window: current.plan?.window,
        pausedUntil: current.plan?.pausedUntil,
        dailyCap: current.plan?.dailyCap,
        slots: current.plan?.slots,
        items: (current.plan?.items ?? []).map((item: any) => [
          item.id,
          item.at,
        ]),
        keyPresent: Boolean(current.apiKey?.trim()),
        provider: current.provider,
        mentorPausedUntil: current.stats?.settings?.mentorPausedUntil ?? null,
        mentorDailyCap: current.stats?.settings?.mentorDailyCap ?? null,
        mentorDeliveryWindows:
          current.stats?.settings?.mentorDeliveryWindows ?? null,
        mentorIntentControls:
          current.stats?.settings?.mentorIntentControls ?? null,
        mentorWeeklyPlan: current.stats?.settings?.mentorWeeklyPlan ?? null,
      });

    const runIgnition = async (
      trigger: string,
      options: { forceRetry?: boolean; bypass?: boolean } = {},
    ): Promise<void> => {
      const current = latestRef.current;
      if (cancelled || !current?.stats || !current?.plan) return;
      // Pausa/resume salva em settings antes de o beatPlan refazer: não roda
      // com plano stale (nem agenda pausado, nem cancela ao retomar).
      const settingsPaused = mentorPausedUntil(
        current.stats.settings ?? {},
        Date.now(),
      );
      if (Boolean(settingsPaused) !== Boolean(current.plan.pausedUntil)) {
        void utils.mentor.beatPlan.invalidate();
        return;
      }
      if (runningRef.current) {
        queuedRef.current = {
          trigger,
          forceRetry: Boolean(
            options.forceRetry || queuedRef.current?.forceRetry,
          ),
        };
        return runningRef.current;
      }

      const signature = signatureFor(current);
      const status = readMentorBeatStatus();
      const now = Date.now();
      if (!options.bypass && signature === lastSignatureRef.current) return;
      // Falha de IA não vira laço a cada retorno; manual/permissão/chave
      // furam a espera porque chegam com bypass/forceRetry.
      if (
        !options.bypass &&
        status?.failed &&
        now - lastAttemptRef.current < MENTOR_PROACTIVE_FOREGROUND_MS
      ) {
        return;
      }
      lastSignatureRef.current = signature;
      lastAttemptRef.current = now;

      const task = (async () => {
        try {
          // Follow-ups primeiro: pausa/despausa e cancelamentos refletem na
          // fila nativa deles antes de a ignicao ler o pending do Android.
          await syncMentorFollowUpsNative();
          const result = await runMentorBeatIgnition({
            plan: current.plan,
            apiKey: current.apiKey,
            provider: current.provider,
            trigger,
            forceRetry: options.forceRetry,
            pending: () => MentorBeat.pending(),
            requestPermission: requestMentorNotificationPermission,
            proactive: (input) => proactive.mutateAsync(input),
            clearFuture: (input) => clearFuture.mutateAsync(input as any),
            schedule: (input) => MentorBeat.schedule(input),
          });
          if (result.generated > 0) {
            utils.mentor.threadList.invalidate();
            utils.mentor.turnList.invalidate();
          }
        } catch {
          // runMentorBeatIgnition já persiste o motivo; boot nunca quebra.
        } finally {
          runningRef.current = null;
          const queued = queuedRef.current;
          queuedRef.current = null;
          if (queued && !cancelled) {
            lastSignatureRef.current = "";
            void runIgnition(queued.trigger, {
              forceRetry: queued.forceRetry,
              bypass: true,
            });
          }
        }
      })();
      runningRef.current = task;
      return task;
    };

    const refreshAndRun = (trigger: string, forceRetry = false) => {
      const now = Date.now();
      // focus + visibilitychange disparam juntos no retorno: uma corrida só.
      if (trigger === "retorno" && now - lastRefreshRef.current < 2_000) {
        return;
      }
      lastRefreshRef.current = now;
      // Plano/settings frescos disparam o efeito de dados; a corrida direta
      // cobre permissão concedida nas configurações do Android.
      void utils.dashboard.getStats.invalidate();
      void utils.mentor.beatPlan.invalidate();
      void (async () => {
        const status = readMentorBeatStatus();
        let permissionChanged = false;
        try {
          const pending = await MentorBeat.pending();
          permissionChanged =
            status?.canNotify === false && pending.canNotify === true;
        } catch {}
        // Retorno comum não retenta IA que acabou de falhar; permissão nova
        // e botão manual furam a espera.
        if (
          trigger === "retorno" &&
          !permissionChanged &&
          status?.failed &&
          now - lastAttemptRef.current < MENTOR_PROACTIVE_FOREGROUND_MS
        ) {
          return;
        }
        await runIgnition(trigger, {
          forceRetry: forceRetry || permissionChanged,
          bypass: true,
        });
      })();
    };

    // Abertura e qualquer mudança de chave/pausa/plano/settings.
    const dataTimer = setTimeout(() => {
      void runIgnition("dados");
    }, 250);

    const onVisible = () => {
      if (document.visibilityState === "visible") refreshAndRun("retorno");
    };
    const onFocus = () => refreshAndRun("retorno");
    const onRerun = (event: Event) => {
      const detail = (event as CustomEvent).detail ?? {};
      refreshAndRun(detail.trigger ?? "manual", true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener(MENTOR_BEAT_RERUN_EVENT, onRerun);
    return () => {
      cancelled = true;
      clearTimeout(dataTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(MENTOR_BEAT_RERUN_EVENT, onRerun);
    };
  }, [native, stats, plan, apiKey, provider, proactive, clearFuture, utils]);

  return null;
}

export default MentorBeatBoot;
