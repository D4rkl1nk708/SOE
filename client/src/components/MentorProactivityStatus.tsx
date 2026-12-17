import { useCallback, useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Bell, BellRing, Clock3, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  MentorBeat,
  requestMentorNotificationPermission,
} from "@/lib/mentorBeat";
import {
  MENTOR_BEAT_RERUN_EVENT,
  MENTOR_BEAT_STATUS_EVENT,
  mentorBeatReasonLabel,
  readMentorBeatStatus,
  type MentorBeatStatus,
} from "@/lib/mentorBeatStatus";

function formatAt(at: number | null | undefined): string {
  if (!at) return "—";
  return new Date(at).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function yesNo(value: boolean | null | undefined): string {
  if (value == null) return "não verificado";
  return value ? "sim" : "não";
}

export function MentorProactivityStatus({
  keyPresent,
  pausedUntil,
  pauseActive,
}: {
  keyPresent: boolean;
  pausedUntil: string | null;
  pauseActive: boolean;
}) {
  const native = Capacitor.isNativePlatform();
  const [status, setStatus] = useState<MentorBeatStatus | null>(() =>
    readMentorBeatStatus(),
  );
  const [nativeInfo, setNativeInfo] = useState<{
    count: number;
    canNotify: boolean;
    canScheduleExact?: boolean;
    nextAt?: number | null;
    followUpCount?: number;
    followUpNextAt?: number | null;
    testNextAt?: number | null;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refreshNative = useCallback(async () => {
    setStatus(readMentorBeatStatus());
    if (!native) return;
    try {
      setNativeInfo(await MentorBeat.pending());
    } catch {
      setNativeInfo(null);
    }
  }, [native]);

  useEffect(() => {
    void refreshNative();
    const onStatus = (event: Event) => {
      setStatus((event as CustomEvent).detail ?? readMentorBeatStatus());
      void refreshNative();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshNative();
    };
    window.addEventListener(MENTOR_BEAT_STATUS_EVENT, onStatus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refreshNative);
    return () => {
      window.removeEventListener(MENTOR_BEAT_STATUS_EVENT, onStatus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refreshNative);
    };
  }, [refreshNative]);

  const rerun = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent(MENTOR_BEAT_RERUN_EVENT, {
        detail: { trigger: "manual" },
      }),
    );
    toast.info("Reexecutando a ignição do Mentor…");
    window.setTimeout(() => void refreshNative(), 1200);
  }, [refreshNative]);

  const runAction = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    try {
      await action();
    } catch (error: any) {
      toast.error(error?.message ?? "Falha na ação do Mentor.");
    } finally {
      setBusy(null);
      void refreshNative();
    }
  };

  const canNotify = nativeInfo?.canNotify ?? status?.canNotify ?? null;
  const canExact =
    nativeInfo?.canScheduleExact ?? status?.canScheduleExact ?? null;
  const scheduledCount = nativeInfo?.count ?? status?.scheduledCount ?? 0;
  const nextAt = nativeInfo?.nextAt ?? status?.nextAt ?? null;
  const followUpCount =
    nativeInfo?.followUpCount ?? status?.followUpCount ?? 0;
  const followUpNextAt =
    nativeInfo?.followUpNextAt ?? status?.followUpNextAt ?? null;
  const nextDeliveryAt =
    [nextAt, followUpNextAt]
      .filter((value): value is number => value != null)
      .sort((a, b) => a - b)[0] ?? null;

  const rows: Array<[string, string]> = [
    ["Permissão de notificação", native ? yesNo(canNotify) : "só no Android"],
    ["Alarme exato", native ? yesNo(canExact) : "só no Android"],
    ["Chave de IA salva", keyPresent ? "sim" : "não"],
    [
      "Pausa",
      pauseActive && pausedUntil
        ? `até ${new Date(pausedUntil).toLocaleDateString("pt-BR")}`
        : "não",
    ],
    ["Última tentativa", formatAt(status?.lastAttemptAt)],
    [
      "Último resultado",
      status
        ? `${status.state} — ${mentorBeatReasonLabel(status.reason)}`
        : "nenhuma tentativa registrada",
    ],
    ["Recados agendados", String(scheduledCount)],
    ["Próximo recado", formatAt(nextAt)],
    ["Lembretes pedidos no chat", String(followUpCount)],
    ["Próximo lembrete", formatAt(followUpNextAt)],
    ["Próxima entrega", formatAt(nextDeliveryAt)],
    [
      "Ciclo",
      status?.cycleKey
        ? `${status.cycleKey} (${status.cycleComplete ? "concluído" : "incompleto"})`
        : "—",
    ],
    [
      "Gerados / pulados / falhas",
      status ? `${status.generated} / ${status.skipped} / ${status.failed}` : "—",
    ],
  ];

  return (
    <div className="rounded-2xl border border-border/70 bg-secondary/20 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="block text-xs font-bold text-foreground">
            Proatividade do Mentor — status no aparelho
          </span>
          <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">
            Se ele calar, o motivo fica aqui. A fila só conta como pronta
            depois que o Android confirma os alarmes.
          </span>
        </div>
        <BellRing size={16} className="mt-0.5 shrink-0 text-primary" />
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {label}
            </dt>
            <dd className="text-right text-[11px] font-semibold text-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>

      {status?.detail ? (
        <p className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          Detalhe: {status.detail}
        </p>
      ) : null}
      {nativeInfo?.testNextAt ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          Teste agendado para {formatAt(nativeInfo.testNextAt)}.
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!native || busy != null}
          onClick={() =>
            void runAction("permission", async () => {
              const granted = await requestMentorNotificationPermission();
              toast[granted ? "success" : "error"](
                granted
                  ? "Notificações ativadas."
                  : "Permissão ainda não concedida. Confira nas configurações do Android.",
              );
              if (granted) rerun();
            })
          }
          className="inline-flex items-center gap-1.5 rounded-xl border border-border/70 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground transition-all hover:border-primary/60 hover:text-primary disabled:opacity-40"
        >
          <Bell size={12} /> Ativar notificações
        </button>
        <button
          type="button"
          disabled={!native || busy != null || canExact === true}
          onClick={() =>
            void runAction("exact", async () => {
              const result = await MentorBeat.requestExactAlarmPermission();
              toast.info(
                result.canScheduleExact
                  ? "Alarme exato já permitido."
                  : "Abrindo a permissão de alarme exato do Android…",
              );
            })
          }
          className="inline-flex items-center gap-1.5 rounded-xl border border-border/70 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground transition-all hover:border-primary/60 hover:text-primary disabled:opacity-40"
        >
          <Clock3 size={12} /> Permitir alarme exato
        </button>
        <button
          type="button"
          disabled={!native || busy != null}
          onClick={() =>
            void runAction("test-now", async () => {
              const result = await MentorBeat.scheduleTest({ delayMs: 0 });
              toast[result.canNotify ? "success" : "error"](
                result.canNotify
                  ? "Teste enviado. Veja a notificação do Mentor SOE."
                  : "Sem permissão de notificação: o teste não aparece.",
              );
            })
          }
          className="rounded-xl border border-border/70 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground transition-all hover:border-primary/60 hover:text-primary disabled:opacity-40"
        >
          Testar agora
        </button>
        <button
          type="button"
          disabled={!native || busy != null}
          onClick={() =>
            void runAction("test-1m", async () => {
              const result = await MentorBeat.scheduleTest({
                delayMs: 60_000,
              });
              toast[result.canNotify ? "success" : "error"](
                result.canNotify
                  ? `Teste agendado para ${formatAt(result.at)}. Feche o app e aguarde.`
                  : "Sem permissão de notificação: o teste não aparece.",
              );
            })
          }
          className="rounded-xl border border-border/70 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground transition-all hover:border-primary/60 hover:text-primary disabled:opacity-40"
        >
          Testar em 1 minuto
        </button>
        <button
          type="button"
          disabled={!native || busy != null}
          onClick={rerun}
          className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-[10px] font-black uppercase tracking-widest text-white transition-all disabled:opacity-40 active:scale-[0.99]"
        >
          <RefreshCw size={12} /> Reexecutar ignição
        </button>
      </div>
      {!native ? (
        <p className="mt-3 text-[11px] text-muted-foreground">
          Abra no app Android para testar permissão, alarme e entrega com o app
          fechado.
        </p>
      ) : null}
    </div>
  );
}
