import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { trpc } from "@/lib/trpc";
import { MentorBeat } from "@/lib/mentorBeat";
import { MENTOR_DAILY_CAP_HARD } from "@shared/mentorPolicy";

/**
 * A ignição do recado proativo, agora com a semana inteira (6.10.2).
 *
 * Toda a máquina existia e ninguém ligava. Ao abrir o app, este componente:
 *
 *  1. só age no aplicativo (desktop sai fora);
 *  2. sem chave de IA ou sem permissão de notificação, sai calado;
 *  3. lê o plano da semana (dia + assunto de cada recado, sem IA);
 *  4. substitui o futuro que ainda não foi entregue (o plano novo vence porque
 *     tem dado mais fresco) e mantém intacto o que já saiu e o histórico;
 *  5. escreve cada recado planejado com dado real (guard antes de gravar);
 *  6. manda a fila completa para o Android, que avisa com o app fechado.
 *
 * Idempotência: a chave de ciclo é `janela do plano` (dia + 7 dias). Abrir dez
 * vezes no mesmo dia não gera de novo; no dia seguinte a janela muda e a semana
 * é refeita. Além disso o servidor recusa o mesmo horário já agendado.
 *
 * Silêncio absoluto: qualquer falha (rede, IA, nativo) solta a marca e o boot
 * segue. Nada aparece para o aluno.
 */

/** Ciclo já processado: janela do plano (dia + horizonte de 7 dias). */
export const MENTOR_BEAT_CYCLE_KEY = "soe_mentor_beat_cycle";

export function mentorBeatCycleKey(plan: { window?: string }): string {
  return plan.window ?? "";
}

/** Timeout de segurança do lote (uma abertura não fica pendurada). */
export const MENTOR_BEAT_BUDGET_MS = 25_000;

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
  // No desktop as duas consultas nem saem (enabled: false).
  const { data: plan } = trpc.mentor.beatPlan.useQuery(undefined, {
    enabled: native,
    staleTime: 60_000,
  });
  const proactive = trpc.mentor.proactiveTurn.useMutation();
  const clearFuture = trpc.mentor.clearFutureAgenda.useMutation();
  // Motor F1: só pensa e grava. Não depende de chave, permissão ou rede.
  const motor = trpc.mentor.proactiveCycle.useMutation();
  const motorRef = useRef(motor.mutate);
  motorRef.current = motor.mutate;
  const followUp = trpc.mentor.followUpDispatch.useMutation();
  const followUpRef = useRef(followUp.mutate);
  followUpRef.current = followUp.mutate;
  const ran = useRef(false);

  useEffect(() => {
    let last = 0;
    try {
      last = Number(window.localStorage.getItem(MENTOR_PROACTIVE_AT_KEY) ?? 0);
    } catch {}
    const run = (origem: "abertura" | "retorno") => {
      const at = Date.now();
      if (origem === "retorno" && at - last < MENTOR_PROACTIVE_FOREGROUND_MS) {
        return;
      }
      last = at;
      try {
        window.localStorage.setItem(MENTOR_PROACTIVE_AT_KEY, String(at));
      } catch {}
      motorRef.current({ origem, now: at });
    };
    run("abertura");
    const onVisible = () => {
      if (document.visibilityState === "visible") run("retorno");
    };
    document.addEventListener("visibilitychange", onVisible);
    // Leva A+: tick de 5 min em primeiro plano; em segundo plano não roda.
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") run("retorno");
    }, MENTOR_PROACTIVE_FOREGROUND_MS);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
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
            arm(result?.nextAt ?? null);
          },
          onError: () => arm(null),
        },
      );
    };

    dispatch();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") dispatch();
    }, MENTOR_PROACTIVE_FOREGROUND_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") dispatch();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      if (exactTimer) clearTimeout(exactTimer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const apiKey = (stats?.settings as any)?.aiApiKey ?? "";
  const provider = (stats?.settings as any)?.aiProvider ?? "gemini";

  useEffect(() => {
    if (!native || ran.current || !stats || !plan) return;
    ran.current = true;

    let claimed = "";
    const claim = (key: string) => {
      try {
        if (window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY) === key)
          return false;
        window.localStorage.setItem(MENTOR_BEAT_CYCLE_KEY, key);
        claimed = key;
        return true;
      } catch {
        // Sem localStorage não há marca: a proteção vira o "mesmo horário já
        // agendado" do servidor.
        return true;
      }
    };
    const release = () => {
      if (!claimed) return;
      try {
        if (window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY) === claimed)
          window.localStorage.removeItem(MENTOR_BEAT_CYCLE_KEY);
      } catch {}
    };

    void (async () => {
      try {
        // Fase 0: pausa do dono. Sem recado novo e sem fila nativa antiga.
        if (plan.pausedUntil) {
          await MentorBeat.cancel().catch(() => null);
          return;
        }
        if (!apiKey.trim()) return;

        const pending = await MentorBeat.pending().catch(() => null);
        if (!pending?.canNotify) return;

        const key = mentorBeatCycleKey(plan);
        if (!key || !claim(key)) return;

        const slots = plan.slots ?? [];
        // `plan.dailyCap` já vem resolvido (automático ou escolha, sob a trava).
        const dailyCap = Math.max(
          1,
          Math.min(MENTOR_DAILY_CAP_HARD, plan.dailyCap || 1),
        );

        if (slots.length > 0) {
          // O futuro rascunhado sai de cena antes de o plano novo entrar.
          await clearFuture.mutateAsync(undefined);
        }

        const deadline = Date.now() + MENTOR_BEAT_BUDGET_MS;
        let attempts = 0;
        let failures = 0;
        const generated: Array<{
          id: number;
          messageId: number;
          at: number;
          title: string;
          body: string;
        }> = [];

        for (const slot of slots) {
          if (Date.now() > deadline) {
            // Sobrou plano para a próxima abertura: solta a marca e retoma,
            // sem duplicar (o servidor recusa horário já agendado).
            release();
            break;
          }
          const at = Date.parse(slot.at);
          if (!Number.isFinite(at) || at <= Date.now()) continue;
          attempts += 1;
          try {
            const result = (await proactive.mutateAsync({
              provider: provider as "claude" | "gemini" | "openai",
              apiKey,
              dailyCap,
              at,
              intent: slot.intent,
              planDay: slot.dayOffset,
              formato: slot.formato,
            })) as {
              delivered?: boolean;
              notificationId?: number | null;
              messageId?: number;
              at?: string;
              text?: string;
              notificationBody?: string;
            };
            if (result?.delivered && result.notificationId) {
              generated.push({
                id: result.notificationId,
                messageId: result.messageId ?? 0,
                at: result.at ? Date.parse(result.at) : at,
                title: "Mentor SOE",
                body: result.notificationBody ?? result.text ?? "",
              });
            }
          } catch {
            // Um recado que falhou não derruba os outros da fila.
            failures += 1;
          }
        }

        // Tudo falhou (rede/IA fora): solta a marca para a próxima abertura
        // tentar de novo, em vez de deixar a semana muda até amanhã.
        if (attempts > 0 && failures === attempts) {
          release();
          return;
        }

        // Fila completa: hoje (o que já estava agendado) + o plano novo.
        const queue = [
          ...(plan.items ?? [])
            .map((row) => ({
              id: row.id,
              messageId: row.messageId,
              at: Date.parse(row.at),
              title: row.title || "Mentor SOE",
              body: row.body,
            }))
            .filter(
              (row) =>
                row.id > 0 &&
                Boolean(row.body) &&
                Number.isFinite(row.at) &&
                row.at > Date.now(),
            ),
          ...generated,
        ];
        if (queue.length > 0) await MentorBeat.schedule({ items: queue });

        utils.mentor.threadList.invalidate();
        utils.mentor.turnList.invalidate();
      } catch {
        // Rede/IA/nativo: o boot segue e a próxima abertura tenta de novo.
        release();
      }
    })();
  }, [native, stats, plan, apiKey, provider, proactive, clearFuture, utils]);

  return null;
}

export default MentorBeatBoot;
