import { useCallback, useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Bell, BellRing, Clock3, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import {
  MentorBeat,
  mentorNativeDecisionLog,
  requestMentorNotificationPermission,
} from "@/lib/mentorBeat";
import {
  mentorNativeReasonLabel,
  type MentorNativeDecision,
} from "@shared/mentorNativeSnapshot";
import {
  MENTOR_EFFICACY_GAP_LABELS,
  type MentorEfficacyGap,
} from "@shared/mentorEfficacy";
import {
  setMentorExperimentEnabled,
  type MentorExperimentId,
} from "@shared/experiment";
import {
  MENTOR_TIMING_LABELS,
  timingStatsByType,
  timingStatsOverall,
  type MentorIntensityBand,
  type MentorInterventionRecord,
  type MentorTimingLabel,
} from "@shared/mentorIntervention";
import {
  MENTOR_BEAT_RERUN_EVENT,
  MENTOR_BEAT_STATUS_EVENT,
  mentorBeatDecisionLabel,
  mentorBeatIntentLabel,
  mentorBeatReasonLabel,
  mentorBeatStateLabel,
  mentorSnapshotAgeLabel,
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

/** Aprendizado do feedback (v2), como o beatPlan devolve. */
export interface MentorLearnedFeedback {
  tone: "direto" | "padrao" | "acolhedor";
  explanations: string[];
}

/**
 * Lê o feedback do beatPlan sem confiar no formato: qualquer coisa fora do
 * contrato vira null e a seção some (fallback silencioso, status intacto).
 */
export function parseMentorLearnedFeedback(
  value: unknown,
): MentorLearnedFeedback | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const tone =
    raw.tone === "direto" || raw.tone === "acolhedor" ? raw.tone : "padrao";
  const explanations = Array.isArray(raw.explanations)
    ? raw.explanations.filter(
        (line): line is string =>
          typeof line === "string" && line.trim().length > 0,
      )
    : [];
  return { tone, explanations };
}

/**
 * Rotulagem de timing B1 (cedo / na janela / tarde / não precisava).
 * Persistida no aparelho, chave versionada. O rótulo só ordena e formata
 * os próximos recados — nunca cala o Mentor nem apaga um assunto.
 */
export const MENTOR_TIMING_LABELS_STORAGE_KEY = "soe_mentor_timing_labels_v1";

export const MENTOR_TIMING_LABEL_TEXT: Record<MentorTimingLabel, string> = {
  cedo: "Cedo",
  na_janela: "Na janela",
  tarde: "Tarde",
  nao_precisava: "Não precisava",
};

const TIMING_NEEDS = ["dependencia", "bloqueio", "risco", "oportunidade"];
const TIMING_BANDS = ["leve", "media", "forte"];

/** Lê os rótulos salvos sem confiar no formato: linha fora do contrato cai. */
export function parseMentorTimingLabels(
  raw: unknown,
): MentorInterventionRecord[] {
  const rows = Array.isArray(raw) ? raw : [];
  return rows.filter((row): row is MentorInterventionRecord => {
    if (!row || typeof row !== "object") return false;
    const record = row as Record<string, unknown>;
    return (
      typeof record.id === "string" &&
      record.id.length > 0 &&
      typeof record.signalType === "string" &&
      record.signalType.length > 0 &&
      TIMING_NEEDS.includes(String(record.need)) &&
      TIMING_BANDS.includes(String(record.intensityBand)) &&
      typeof record.deliveredAt === "number" &&
      Number.isFinite(record.deliveredAt) &&
      (MENTOR_TIMING_LABELS as readonly string[]).includes(
        String(record.timingLabel),
      )
    );
  });
}

export function readMentorTimingLabels(): MentorInterventionRecord[] {
  try {
    const raw = window.localStorage.getItem(MENTOR_TIMING_LABELS_STORAGE_KEY);
    return raw ? parseMentorTimingLabels(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** Rotular de novo o mesmo recado troca o rótulo, não duplica o registro. */
export function upsertMentorTimingLabel(
  records: MentorInterventionRecord[],
  record: MentorInterventionRecord,
): MentorInterventionRecord[] {
  const rest = records.filter((row) => row.id !== record.id);
  return [...rest, record].sort((a, b) => a.deliveredAt - b.deliveredAt);
}

function intensityBandForDecision(
  decision: MentorNativeDecision,
): MentorIntensityBand {
  switch ((decision as { severityBand?: string | null }).severityBand) {
    case "baixa":
      return "leve";
    case "alta":
    case "critica":
      return "forte";
    default:
      // Sem faixa registrada, "media" é o padrão declarado; a taxa de
      // prematuridade exibida não depende da intensidade.
      return "media";
  }
}

/**
 * Registro B1 do recado mais recente. Só recado entregue (notify/deliver/
 * swap com intent) é rotulável; decisão de calar não vira rótulo. A
 * necessidade não é conhecida neste caminho e entra como "oportunidade"
 * apenas para satisfazer o registro — nenhuma estatística exibida a usa.
 */
export function timingLabelRecordForDecision(
  decision: MentorNativeDecision | null,
  label: MentorTimingLabel,
): MentorInterventionRecord | null {
  if (!decision || !decision.intent) return null;
  if (
    decision.action !== "notify" &&
    decision.action !== "deliver" &&
    decision.action !== "swap"
  ) {
    return null;
  }
  return {
    id: decision.fingerprint
      ? `${decision.fingerprint}@${decision.at}`
      : `${decision.intent}@${decision.at}`,
    signalType: decision.intent,
    need: "oportunidade",
    intensityBand: intensityBandForDecision(decision),
    deliveredAt: decision.at,
    timingLabel: label,
  };
}

const BAND_LABELS: Record<string, string> = {
  madrugada: "0h-5h",
  manha: "6h-11h",
  tarde: "12h-17h",
  noite: "18h-23h",
};

function percent(value: number | undefined): string {
  return `${Math.round((value ?? 0) * 100)}%`;
}

const TONE_LABELS: Record<MentorLearnedFeedback["tone"], string> = {
  direto: "mais direto",
  padrao: "padrão",
  acolhedor: "mais acolhedor",
};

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
  // Aprendizado v2 vem do plano; erro/sem dado só esconde a seção.
  const { data: plan } = trpc.mentor.beatPlan.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const learned = parseMentorLearnedFeedback(
    (plan as { feedback?: unknown } | undefined)?.feedback,
  );
  const { data: efficacy } = trpc.mentor.efficacy.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const utils = trpc.useUtils();
  const updateSettings = trpc.v10.updateV10Settings.useMutation({
    onSuccess: () => {
      void utils.mentor.efficacy.invalidate();
    },
    onError: (error: any) => {
      toast.error(error?.message ?? "Não foi possível salvar a escolha.");
    },
  });
  const toggleExperiment = (
    experimentId: MentorExperimentId,
    enabled: boolean,
  ) => {
    const current = (efficacy?.experiments ?? []).map((row) => ({
      experimentId: row.id,
      enabled: row.enabled,
      enrolledAt: row.enrolledAt,
      disabledAt: row.disabledAt,
    }));
    updateSettings.mutate({
      mentorExperiments: setMentorExperimentEnabled(
        current,
        experimentId,
        enabled,
      ),
    } as any);
  };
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
  const [lastDecision, setLastDecision] = useState<MentorNativeDecision | null>(
    null,
  );
  const [timingLabels, setTimingLabels] = useState<MentorInterventionRecord[]>(
    () => readMentorTimingLabels(),
  );

  const labelLatest = (label: MentorTimingLabel) => {
    const record = timingLabelRecordForDecision(lastDecision, label);
    if (!record) return;
    const next = upsertMentorTimingLabel(timingLabels, record);
    setTimingLabels(next);
    try {
      window.localStorage.setItem(
        MENTOR_TIMING_LABELS_STORAGE_KEY,
        JSON.stringify(next),
      );
    } catch {
      // Sem storage, o rótulo vale nesta tela; nada mais quebra.
    }
  };
  const latestRecordId =
    timingLabelRecordForDecision(lastDecision, "cedo")?.id ?? null;
  const latestLabel = latestRecordId
    ? (timingLabels.find((row) => row.id === latestRecordId)?.timingLabel ??
      null)
    : null;
  const timingOverall = timingStatsOverall(timingLabels);
  const timingByType = timingStatsByType(timingLabels);

  const refreshNative = useCallback(async () => {
    setStatus(readMentorBeatStatus());
    if (!native) {
      try {
        const raw = window.localStorage.getItem("soe_mentor_last_decision");
        setLastDecision(raw ? JSON.parse(raw) : null);
      } catch {
        setLastDecision(null);
      }
      return;
    }
    try {
      setNativeInfo(await MentorBeat.pending());
      const decisions = await mentorNativeDecisionLog();
      setLastDecision(decisions[decisions.length - 1] ?? null);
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
  const followUpCount = nativeInfo?.followUpCount ?? status?.followUpCount ?? 0;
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
        ? `${mentorBeatStateLabel(status.state)} — ${mentorBeatReasonLabel(status.reason)}`
        : "nenhuma tentativa registrada",
    ],
    [
      "Limite diário",
      plan?.dailyCap != null
        ? `${plan.dailyCap} recado(s)/dia (definido por você)`
        : plan !== undefined
          ? "sem limite"
          : status?.dailyCap != null
            ? `${status.dailyCap} recado(s)/dia (definido por você)`
            : "—",
    ],
    [
      "Snapshot do worker",
      mentorSnapshotAgeLabel(
        status?.snapshotUpdatedAt ??
          (plan as { snapshot?: { updatedAt?: number } } | undefined)?.snapshot
            ?.updatedAt,
      ),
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
      status
        ? `${status.generated} / ${status.skipped} / ${status.failed}`
        : "—",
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
            Se ele calar, o motivo fica aqui. A fila só conta como pronta depois
            que o Android confirma os alarmes.
          </span>
        </div>
        <BellRing size={16} className="mt-0.5 shrink-0 text-primary" />
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="flex items-baseline justify-between gap-3"
          >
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

      {learned ? (
        <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <Sparkles size={12} className="text-primary" />O que ele aprendeu
            com suas reações
          </span>
          <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Tom
              </dt>
              <dd className="text-right text-[11px] font-semibold text-foreground">
                {TONE_LABELS[learned.tone]}
              </dd>
            </div>
          </dl>
          {learned.explanations.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {learned.explanations.map((line) => (
                <li
                  key={line}
                  className="text-[11px] leading-relaxed text-muted-foreground"
                >
                  {line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Nenhum ajuste ainda: reagir com 👍/👎 aos recados ensina o tom.
              Ignorar não silencia assunto nem reduz a quantidade.
            </p>
          )}
        </div>
      ) : null}

      <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          <Clock3 size={12} className="text-primary" />
          Decisão fresca em background
        </span>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {native
            ? "De 30 em 30 minutos, com o app fechado, o Android reavalia os sinais do último snapshot (atualizado a cada estudo e abertura) e notifica quando há fato que vale o aviso, a qualquer hora. Recado agendado também é revalidado no disparo: motivo morto cala, fato mais forte troca."
            : "No desktop, o timer do app decide com ele aberto ou minimizado. Com o app encerrado não há processo e nada dispara: isso exigiria servidor/push."}
        </p>
        {lastDecision ? (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Última decisão: {formatAt(lastDecision.at)} —{" "}
            {(lastDecision as { delivered?: boolean }).delivered === false &&
            lastDecision.action !== "skip"
              ? "decidiu, sem entregar"
              : lastDecision.action === "notify"
                ? "notificou"
                : lastDecision.action === "deliver"
                  ? "entregou o recado"
                  : lastDecision.action === "swap"
                    ? "trocou pelo fato mais forte"
                    : "calou"}{" "}
            ({mentorNativeReasonLabel(lastDecision.reason)})
            {lastDecision.intent
              ? ` · ${mentorBeatIntentLabel(lastDecision.intent)}`
              : ""}
            {lastDecision.fact ? `: ${lastDecision.fact}` : ""}
          </p>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Nenhuma decisão de background registrada ainda.
          </p>
        )}
      </div>

      <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          <Clock3 size={12} className="text-primary" />
          Timing do recado mais recente
        </span>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          Rotular não cala o Mentor: o rótulo só ajuda a ordenar e formatar os
          próximos recados. Ele continua falando quando houver fato — inclusive
          deste assunto, mesmo se você marcar "não precisava".
        </p>
        {latestRecordId ? (
          <>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Recado de {formatAt(lastDecision?.at)}
              {lastDecision?.intent
                ? ` (${mentorBeatIntentLabel(lastDecision.intent)})`
                : ""}
              {lastDecision?.fact ? `: ${lastDecision.fact}` : ""}. Como foi o
              timing?
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {MENTOR_TIMING_LABELS.map((label) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={latestLabel === label}
                  onClick={() => labelLatest(label)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest transition-all ${
                    latestLabel === label
                      ? "border-primary bg-primary text-white"
                      : "border-border text-muted-foreground hover:border-primary/60 hover:text-primary"
                  }`}
                >
                  {MENTOR_TIMING_LABEL_TEXT[label]}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Nenhum recado entregue para rotular ainda. Quando ele falar, o
            recado mais recente aparece aqui para você marcar o timing.
          </p>
        )}
        {timingOverall.labeled > 0 ? (
          <>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Taxa de prematuridade:{" "}
              {timingOverall.prematurityRate == null
                ? "sem rótulos ainda"
                : `${percent(timingOverall.prematurityRate)} dos ${timingOverall.labeled} recado(s) rotulado(s) vieram cedo`}
              {timingOverall.unnecessaryRate != null
                ? `; ${percent(timingOverall.unnecessaryRate)} não precisava`
                : ""}
              {timingOverall.latenessRate != null
                ? `; ${percent(timingOverall.latenessRate)} tarde`
                : ""}
              .
            </p>
            <ul className="mt-1 space-y-1">
              {timingByType.map((row) => (
                <li
                  key={row.signalType}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground"
                >
                  <span className="font-semibold text-foreground">
                    {mentorBeatIntentLabel(row.signalType)}
                  </span>
                  <span>
                    {row.labeled} rotulado(s), prematuridade{" "}
                    {row.prematurityRate == null
                      ? "sem dado"
                      : percent(row.prematurityRate)}{" "}
                    (cedo {row.counts.cedo}, na janela {row.counts.na_janela},
                    tarde {row.counts.tarde}, não precisava{" "}
                    {row.counts.nao_precisava})
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Taxa de prematuridade: sem rótulos ainda — sem dado não é zero.
          </p>
        )}
      </div>

      {status?.decisions && status.decisions.length > 0 ? (
        <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <Clock3 size={12} className="text-primary" />
            Últimas decisões da ignição
          </span>
          <ul className="mt-2 space-y-1">
            {[...status.decisions]
              .slice(-5)
              .reverse()
              .map((decision, index) => (
                <li
                  key={`${decision.at}-${index}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground"
                >
                  <span>{mentorBeatDecisionLabel(decision)}</span>
                  <span>{formatAt(decision.at)}</span>
                </li>
              ))}
          </ul>
        </div>
      ) : null}

      {efficacy ? (
        <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
          <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <Sparkles size={12} className="text-primary" />
            Eficácia dos recados (últimos {efficacy.windowDays} dias)
          </span>
          {efficacy.totals.delivered === 0 ? (
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Nenhum recado entregue nesse período ainda. Quando ele falar,
              abertura, reação e estudo depois da abertura aparecem aqui.
            </p>
          ) : (
            <>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
                {(
                  [
                    ["Entregues", String(efficacy.totals.delivered)],
                    [
                      "Ação em 60min",
                      `${efficacy.totals.action60 ?? 0} (${percent(efficacy.totals.action60Rate)})`,
                    ],
                    [
                      "Conclusão em 24h",
                      `${efficacy.totals.completed24 ?? 0} (${percent(efficacy.totals.completed24Rate)})`,
                    ],
                    [
                      "Abertos (métrica fraca)",
                      `${efficacy.totals.opened} (${percent(efficacy.totals.openRate)})`,
                    ],
                    ["Ignorados", String(efficacy.totals.ignored)],
                    ["Adiados", String(efficacy.totals.snoozed)],
                    ["Dispensados", String(efficacy.totals.dismissed)],
                    [
                      "Avaliados",
                      `${efficacy.totals.rated} (${efficacy.totals.thumbsUp} positivos, ${efficacy.totals.thumbsDown} negativos)`,
                    ],
                    [
                      "Viraram estudo",
                      `${efficacy.totals.converted} (${percent(efficacy.totals.conversionRate)} dos abertos)`,
                    ],
                  ] as Array<[string, string]>
                ).map(([label, value]) => (
                  <div
                    key={label}
                    className="flex items-baseline justify-between gap-3"
                  >
                    <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      {label}
                    </dt>
                    <dd className="text-right text-[11px] font-semibold text-foreground">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                Ação em 60min e conclusão em 24h contam da entrega do recado.
                Abertura é métrica fraca: abrir não é aprender. Viraram estudo =
                estudo registrado em até 2h depois da abertura.
              </p>
              {(efficacy as { coverage?: { note?: string } }).coverage?.note ? (
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Cobertura:{" "}
                  {
                    (efficacy as { coverage?: { note?: string } }).coverage
                      ?.note
                  }
                </p>
              ) : null}
              {efficacy.byIntent.length > 0 ? (
                <ul className="mt-2 space-y-1">
                  {efficacy.byIntent.map((row) => (
                    <li
                      key={row.key}
                      className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground"
                    >
                      <span className="font-semibold text-foreground">
                        {mentorBeatIntentLabel(row.key)}
                      </span>
                      <span>
                        {row.delivered} entregues, {row.action60 ?? 0} ação em
                        60min ({percent(row.action60Rate)}),{" "}
                        {row.completed24 ?? 0} conclusão em 24h, {row.ignored}{" "}
                        ignorados, {row.dismissed} dispensados
                        {row.optOut ? `, ${row.optOut} opt-out` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <ul className="mt-2 space-y-1">
                {efficacy.byHourBand
                  .filter((row) => row.delivered > 0)
                  .map((row) => (
                    <li
                      key={row.key}
                      className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground"
                    >
                      <span className="font-semibold text-foreground">
                        {BAND_LABELS[row.key] ?? row.key}
                      </span>
                      <span>
                        {row.delivered} entregues, {row.action60 ?? 0} ação em
                        60min, {row.converted} viraram estudo
                      </span>
                    </li>
                  ))}
              </ul>
              {efficacy.shadow ? (
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  Shadow mode: {efficacy.shadow.total} oportunidade(s)
                  elegível(is) não enviada(s)
                  {efficacy.shadow.total > 0
                    ? `; estudo em 60min mesmo sem recado em ${efficacy.shadow.studied60} (${percent(efficacy.shadow.studied60Rate)}), em 24h em ${efficacy.shadow.studied24} (${percent(efficacy.shadow.studied24Rate)}). É a linha de base para não creditar ao recado o estudo que aconteceria de qualquer jeito.`
                    : "."}
                </p>
              ) : null}
              {efficacy.autonomy ? (
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Estudo sem notificação:{" "}
                  {efficacy.autonomy.studyDaysWithoutNotification} de{" "}
                  {efficacy.autonomy.studyDays} dia(s) de estudo (
                  {percent(efficacy.autonomy.studyWithoutNotificationRate)}).
                  Retorno pós-falta: {efficacy.autonomy.gapReturns} retorno(s)
                  após 2+ dias parado,{" "}
                  {efficacy.autonomy.returnsWithNotification} com recado na
                  volta ou na véspera,{" "}
                  {efficacy.autonomy.returnsWithoutNotification} sem recado.
                </p>
              ) : null}
              {efficacy.learning ? (
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Retenção em questão variante:{" "}
                  {efficacy.learning.retention
                    .map((horizon) =>
                      horizon.available
                        ? `${horizon.days} dias ${percent(horizon.accuracy)} (n=${horizon.sample})`
                        : `${horizon.days} dias amostra insuficiente (n=${horizon.sample})`,
                    )
                    .join("; ")}
                  . Acerto sem IA:{" "}
                  {efficacy.learning.unaided.available
                    ? `${percent(efficacy.learning.unaided.accuracy)} (n=${efficacy.learning.unaided.sample})`
                    : `ainda sem marcador suficiente (n=${efficacy.learning.unaided.sample})`}
                  .
                </p>
              ) : null}
              {(efficacy.habituation ?? []).some(
                (row) => row.weeks.length > 1,
              ) ? (
                <div className="mt-2">
                  <p className="text-[11px] font-semibold text-foreground">
                    Habituação por intenção (semana de exposição)
                  </p>
                  <ul className="mt-1 space-y-1">
                    {(efficacy.habituation ?? [])
                      .filter((row) => row.weeks.length > 1)
                      .map((row) => (
                        <li
                          key={row.intent}
                          className="text-[11px] leading-relaxed text-muted-foreground"
                        >
                          <span className="font-semibold text-foreground">
                            {mentorBeatIntentLabel(row.intent)}
                          </span>
                          {": "}
                          {row.weeks
                            .map(
                              (week) =>
                                `semana ${week.week}: ação ${percent(week.action60Rate)}, descarte ${percent(week.discardRate)} (n=${week.delivered})`,
                            )
                            .join("; ")}
                          {row.signal === "aposentar_ou_redesenhar"
                            ? ". Sinal de aposentar ou redesenhar: ação caiu e descarte subiu."
                            : row.signal === "amostra_pequena"
                              ? ". Amostra pequena para concluir."
                              : "."}
                        </li>
                      ))}
                  </ul>
                </div>
              ) : null}
              {(efficacy.gaps ?? []).length > 0 ? (
                <ul className="mt-2 space-y-1">
                  {(efficacy.gaps ?? []).map((gap) => (
                    <li
                      key={gap}
                      className="text-[11px] leading-relaxed text-muted-foreground"
                    >
                      Lacuna de medição:{" "}
                      {MENTOR_EFFICACY_GAP_LABELS[gap as MentorEfficacyGap] ??
                        gap}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
          {(efficacy.experiments ?? []).length > 0 ? (
            <div className="mt-3 border-t border-border/60 pt-2.5">
              <p className="text-[11px] font-semibold text-foreground">
                Experimentos n=1 (só com o seu opt-in)
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                Todos nascem desligados. Desligado, nada muda no seu
                comportamento; ligado, o app alterna os braços e mede o
                desfecho. Prazo crítico nunca entra em shadow.
              </p>
              <ul className="mt-2 space-y-2">
                {(efficacy.experiments ?? []).map((experiment) => (
                  <li
                    key={experiment.id}
                    className="flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-foreground">
                        {experiment.code} — {experiment.name}
                      </p>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {experiment.description} Métrica:{" "}
                        {experiment.primaryMetric}.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={experiment.enabled}
                      aria-label={`${experiment.code} ${experiment.name}`}
                      disabled={updateSettings.isPending}
                      onClick={() =>
                        toggleExperiment(experiment.id, !experiment.enabled)
                      }
                      className="shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-muted-foreground transition-all hover:border-primary/60 hover:text-primary disabled:opacity-40"
                    >
                      {experiment.enabled ? "Ligado" : "Desligado"}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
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
