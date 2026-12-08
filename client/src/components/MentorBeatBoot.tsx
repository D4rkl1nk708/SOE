import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { trpc } from "@/lib/trpc";
import { MentorBeat } from "@/lib/mentorBeat";
import { clampMentorDailyCap } from "@shared/mentorPolicy";
import { nextMentorBeatTime } from "@shared/mentorBeat";

/**
 * A ignição do recado proativo (6.10.1).
 *
 * Toda a máquina existia e ninguém ligava: o servidor/celular sabia escrever o
 * recado e o Android sabia avisar, mas nada chamava `mentor.proactiveTurn` nem
 * `MentorBeat.schedule`. Aqui o app, ao abrir, faz a conta do dia e agenda.
 *
 * Regras (todas silenciosas, nenhuma derruba o boot):
 *  - só no aplicativo (Capacitor); no desktop não faz nada;
 *  - sem chave de IA, sai sem chamar IA;
 *  - sem permissão de notificação (`canNotify` falso), sai quieto;
 *  - teto do dia (1..8, padrão 4) = entregues hoje + já agendados hoje;
 *    teto batido não chama IA;
 *  - um horário espalhado no dia, nunca tudo em "agora + 60s";
 *  - idempotente: uma chave de ciclo (dia + teto + contadores) impede a
 *    segunda chamada de IA no mesmo estado, e a fila enviada ao Android é a
 *    fila inteira (o nativo substitui a fila, não acumula).
 */

/** Ciclo já processado: dia local + teto + contadores do dia. */
export const MENTOR_BEAT_CYCLE_KEY = "soe_mentor_beat_cycle";

export function mentorBeatCycleKey(plan: {
  today: string;
  dailyCap: number;
  deliveredToday: number;
  pendingToday: number;
}): string {
  return `${plan.today}|${plan.dailyCap}|${plan.deliveredToday}|${plan.pendingToday}`;
}

export function MentorBeatBoot() {
  const native = Capacitor.isNativePlatform();
  const utils = trpc.useUtils();
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  // No desktop as duas consultas nem saem (enabled: false).
  const { data: plan } = trpc.mentor.beatPlan.useQuery(undefined, {
    enabled: native,
    staleTime: 30_000,
  });
  const proactive = trpc.mentor.proactiveTurn.useMutation();
  const ran = useRef(false);

  const apiKey = (stats?.settings as any)?.aiApiKey ?? "";
  const provider = (stats?.settings as any)?.aiProvider ?? "gemini";

  useEffect(() => {
    if (!native || ran.current || !stats || !plan) return;
    ran.current = true;

    const claimed: string[] = [];
    const release = () => {
      try {
        for (const key of claimed) {
          if (window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY) === key)
            window.localStorage.removeItem(MENTOR_BEAT_CYCLE_KEY);
        }
      } catch {
        // Sem localStorage não há marca: a idempotência fica com o teto.
      }
    };

    void (async () => {
      try {
        if (!apiKey.trim()) return;

        const pending = await MentorBeat.pending().catch(() => null);
        if (!pending?.canNotify) return;

        const dailyCap = clampMentorDailyCap(plan.dailyCap);
        if ((plan.remaining ?? 0) <= 0) return;

        const cycleKey = mentorBeatCycleKey({ ...plan, dailyCap });
        try {
          if (window.localStorage.getItem(MENTOR_BEAT_CYCLE_KEY) === cycleKey)
            return;
          // Marca antes de gastar token; solta se a chamada falhar de verdade.
          window.localStorage.setItem(MENTOR_BEAT_CYCLE_KEY, cycleKey);
          claimed.push(cycleKey);
        } catch {}

        const planAt = plan.at ? Date.parse(plan.at) : NaN;
        const when =
          Number.isFinite(planAt) && planAt > Date.now()
            ? planAt
            : nextMentorBeatTime({
                now: Date.now(),
                dailyCap,
                deliveredToday: plan.deliveredToday,
                pendingToday: plan.pendingToday,
              });
        if (when == null) return;

        const result = await proactive.mutateAsync({
          provider: provider as "claude" | "gemini" | "openai",
          apiKey,
          dailyCap,
          at: when,
        });
        if (!result?.delivered || !result.notificationId) return;

        const at = result.at ? Date.parse(result.at) : when;
        const item = {
          id: result.notificationId,
          messageId: result.messageId,
          at,
          title: "Mentor SOE",
          body: result.text ?? "",
        };
        // Fila completa: o que já estava agendado hoje continua valendo.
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
          item,
        ];
        await MentorBeat.schedule({ items: queue });
        utils.mentor.threadList.invalidate();
        utils.mentor.turnList.invalidate();
      } catch {
        // Rede/IA/nativo: o boot segue e a próxima abertura tenta de novo.
        release();
      }
    })();
  }, [native, stats, plan, apiKey, provider, proactive, utils]);

  return null;
}

export default MentorBeatBoot;
