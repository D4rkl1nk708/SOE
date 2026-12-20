import {
  MENTOR_BEAT_CYCLE_KEY,
  emptyMentorBeatStatus,
  mentorBeatStorage,
  readMentorBeatStatus,
  writeMentorBeatStatus,
  type MentorBeatQueueItem,
  type MentorBeatSlotResult,
  type MentorBeatStatus,
  type MentorBeatStorage,
} from "@/lib/mentorBeatStatus";
import { MENTOR_DAILY_CAP_HARD } from "@shared/mentorPolicy";
import {
  MENTOR_RECADO_VALIDITY_MS,
  validateMentorActionRoute,
} from "@/lib/mentorNativeQueue";

/**
 * Ignção proativa confiável e observável.
 *
 * Diferenças para a versão que falhava em silêncio:
 * - pode rodar de novo quando permissão/chave/plano mudam ou o app volta ao
 *   primeiro plano; o marcador de ciclo só é gravado DEPOIS que o Android
 *   confirma a fila inteira (inclusive fila vazia, para cancelar fantasmas);
 * - delivered=false e exceções viram motivo persistido, não silêncio;
 * - a fila antiga só é substituída por recado novo gerado com sucesso. Se a
 *   geração falhar, o recado anterior continua agendado;
 * - ciclo já concluído ainda confere a fila nativa e repara divergência sem
 *   gastar IA nem duplicar recado.
 */

export interface MentorBeatPlanLike {
  today?: string;
  window?: string;
  dailyCap?: number;
  /** Já entregue hoje (worker incluído): a fila não pode somar além do teto. */
  deliveredToday?: number;
  intents?: string[];
  pausedUntil?: string | null;
  slots?: Array<{
    dayOffset: number;
    day?: string;
    at: string;
    intent: string;
    formato?: string;
  }>;
  items?: Array<{
    id: number;
    messageId?: number;
    at: string;
    title?: string;
    body?: string;
    kind?: string;
    /** Rota da ação do recado (v2): o toque na notificação abre ela. */
    route?: string | null;
    intent?: string | null;
    fingerprint?: string | null;
    /** ISO: recado expira 6h depois do disparo; vencido não notifica. */
    validUntil?: string | null;
  }>;
  /** Aprendizado do feedback (v2); a tela de status lê do beatPlan. */
  feedback?: {
    capDelta?: number;
    preferredHour?: number | null;
    tone?: string;
    counts?: Record<string, number>;
    explanations?: string[];
    intentCooldowns?: Record<string, { until: number; count: number }>;
  } | null;
  snapshot?: { updatedAt?: number } | null;
}

export interface MentorBeatNativePending {
  count: number;
  canNotify: boolean;
  canScheduleExact?: boolean;
  nextAt?: number | null;
  followUpCount?: number;
  followUpNextAt?: number | null;
}

export interface MentorBeatIgnitionDeps {
  plan: MentorBeatPlanLike;
  apiKey?: string;
  provider?: string;
  trigger?: string;
  /** Retenta slots que falharam (manual, permissão, chave ou retorno). */
  forceRetry?: boolean;
  budgetMs?: number;
  now?: () => number;
  storage?: MentorBeatStorage | null;
  pending: () => Promise<MentorBeatNativePending>;
  requestPermission?: () => Promise<boolean>;
  proactive: (input: any) => Promise<any>;
  clearFuture: (input?: { keepNotificationIds?: number[] }) => Promise<any>;
  schedule: (input: { items: MentorBeatQueueItem[] }) => Promise<{
    scheduled: number;
    canNotify: boolean;
    canScheduleExact?: boolean;
    nextAt?: number | null;
  }>;
}

export const MENTOR_BEAT_BUDGET_MS = 25_000;

function localDayKey(at: number): string {
  const date = new Date(at);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

/** validUntil do plano (ISO) ou do resultado (ISO/epoch) -> epoch ms, ou null. */
function parseValidUntil(
  value: string | number | null | undefined,
  at: number,
): number | null {
  const parsed = typeof value === "number" ? value : Date.parse(value ?? "");
  if (Number.isFinite(parsed) && parsed > at) return parsed;
  // Sem validade legível, vale o contrato v2: expira 6h depois do disparo.
  return at + MENTOR_RECADO_VALIDITY_MS;
}

function normalizeItems(
  plan: MentorBeatPlanLike,
  now: number,
): MentorBeatQueueItem[] {
  const byId = new Map<number, MentorBeatQueueItem>();
  for (const row of plan.items ?? []) {
    const at = Date.parse(row.at);
    if (!row.id || !row.body || !Number.isFinite(at) || at <= now) continue;
    const followUp = row.kind === "follow_up";
    byId.set(row.id, {
      id: row.id,
      messageId: row.messageId ?? 0,
      at,
      title: row.title || "Mentor SOE",
      body: row.body,
      kind: row.kind,
      // Follow-up explícito não ganha rota nem validade: abre /mentor e
      // nunca vence, como sempre. Recado carrega os dois até o Android.
      route: followUp ? null : validateMentorActionRoute(row.route),
      validUntil: followUp ? null : parseValidUntil(row.validUntil, at),
      intent: followUp ? null : (row.intent ?? null),
      fingerprint: followUp ? null : (row.fingerprint ?? null),
    });
  }
  return [...byId.values()].sort((a, b) => a.at - b.at || a.id - b.id);
}

function dedupeQueue(items: MentorBeatQueueItem[]): MentorBeatQueueItem[] {
  const byId = new Map<number, MentorBeatQueueItem>();
  for (const item of items) {
    if (item.id && item.body && Number.isFinite(item.at))
      byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => a.at - b.at || a.id - b.id);
}

function safeDetail(error: unknown, apiKey?: string): string {
  let text = error instanceof Error ? error.message : String(error ?? "");
  if (apiKey && text.includes(apiKey))
    text = text.split(apiKey).join("[chave]");
  return text.slice(0, 180);
}

export async function runMentorBeatIgnition(
  deps: MentorBeatIgnitionDeps,
): Promise<MentorBeatStatus> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const storage = mentorBeatStorage(deps.storage);
  const previous = readMentorBeatStatus(storage);
  const plan = deps.plan ?? {};
  const cycleKey = plan.window || null;
  const keyPresent = Boolean(deps.apiKey?.trim());
  const pausedUntil = plan.pausedUntil ?? null;

  const base: MentorBeatStatus = {
    ...emptyMentorBeatStatus(startedAt),
    ...(previous ?? {}),
    state: "running",
    reason: null,
    detail: null,
    trigger: deps.trigger ?? "abertura",
    cycleKey,
    cycleComplete: false,
    lastAttemptAt: startedAt,
    keyPresent,
    pausedUntil,
  };
  // Plano persistente: resultado de slot futuro vale entre aberturas e
  // entre ciclos; só o passado sai. Zerar a cada dia fazia a cauda do
  // plano (dias 5-6) nunca chegar, porque tudo era refeito do dia 0.
  base.slotResults = Object.fromEntries(
    Object.entries(previous?.slotResults ?? {}).filter(
      ([, result]) => result.at > startedAt - 24 * 60 * 60 * 1000,
    ),
  );
  base.queue = (previous?.queue ?? []).filter((item) => item.at > startedAt);
  base.dailyCap = plan.dailyCap ?? previous?.dailyCap ?? null;
  base.snapshotUpdatedAt =
    plan.snapshot?.updatedAt ?? previous?.snapshotUpdatedAt ?? null;
  writeMentorBeatStatus(base, storage);

  let native: MentorBeatNativePending | null = null;
  let nativeError: string | null = null;
  const finish = (patch: Partial<MentorBeatStatus>) => {
    const status: MentorBeatStatus = {
      ...base,
      // A fila de follow-ups é separada: o status mostra a próxima entrega
      // dela mesmo quando a proativa está vazia/pausada/bloqueada.
      followUpCount: native?.followUpCount ?? previous?.followUpCount ?? 0,
      followUpNextAt:
        native?.followUpNextAt ?? previous?.followUpNextAt ?? null,
      ...patch,
      cycleKey,
      keyPresent,
      pausedUntil,
      lastAttemptAt: startedAt,
      lastSuccessAt:
        patch.state === "ok" || patch.state === "skipped"
          ? now()
          : (previous?.lastSuccessAt ?? null),
    };
    if (status.cycleComplete && cycleKey) {
      try {
        storage?.setItem(MENTOR_BEAT_CYCLE_KEY, cycleKey);
      } catch {}
    } else {
      // Não apaga um ciclo anterior já concluído por uma tentativa bloqueada
      // do ciclo novo; só não reivindica o ciclo atual.
      try {
        if (storage?.getItem(MENTOR_BEAT_CYCLE_KEY) === cycleKey) {
          storage.removeItem(MENTOR_BEAT_CYCLE_KEY);
        }
      } catch {}
    }
    return writeMentorBeatStatus(status, storage);
  };

  try {
    native = await deps.pending();
  } catch (error) {
    native = null;
    nativeError = safeDetail(error, deps.apiKey);
  }

  // Pausa: cancela qualquer fantasma proativo, mesmo sem chave/permissão.
  // Fila vazia enviada ao nativo é o que garante o cancelamento — e ela só
  // substitui a fila proativa; follow-up dentro da pausa sai pela
  // sincronização própria (mentorFollowUpNative), não daqui.
  if (pausedUntil) {
    try {
      const result = await deps.schedule({ items: [] });
      return finish({
        state: "paused",
        reason: "pausado_pelo_dono",
        canNotify: result.canNotify,
        canScheduleExact:
          result.canScheduleExact ?? native?.canScheduleExact ?? null,
        scheduledCount: 0,
        nextAt: null,
        queue: [],
        cycleComplete: false,
      });
    } catch (error) {
      return finish({
        state: "error",
        reason: "falha_agendamento_nativo",
        detail: safeDetail(error, deps.apiKey),
        canNotify: native?.canNotify ?? null,
        canScheduleExact: native?.canScheduleExact ?? null,
        scheduledCount: native?.count ?? previous?.scheduledCount ?? 0,
        nextAt: native?.nextAt ?? previous?.nextAt ?? null,
        cycleComplete: false,
      });
    }
  }

  // Sem chave de IA não é silêncio: o turno proativo cai no template
  // determinístico com dado real (mesmo caminho de IA fora do ar). A trava
  // antiga devolvia sem_chave_ia sem gerar nada, mesmo com sinal real.
  //
  // Sem permissão de notificação também gera e agenda: o alarme fica no
  // Android e, se o aluno conceder a permissão depois (sem reabrir o app),
  // a entrega acontece. O status registra o bloqueio como motivo.
  let permissionBlocked = !native?.canNotify;
  if (permissionBlocked) {
    let granted = false;
    try {
      granted = Boolean(await deps.requestPermission?.());
    } catch {
      granted = false;
    }
    if (granted) {
      try {
        native = await deps.pending();
      } catch {
        native = null;
      }
    }
    permissionBlocked = !native?.canNotify;
  }

  const existing = normalizeItems(plan, now());
  const slots = (plan.slots ?? [])
    .map((slot) => ({ ...slot, atMs: Date.parse(slot.at) }))
    .filter((slot) => Number.isFinite(slot.atMs) && slot.atMs > now())
    .sort((a, b) => a.atMs - b.atMs);
  const slotResults: Record<string, MentorBeatSlotResult> = {
    ...(base.slotResults ?? {}),
  };
  const cycleAlreadyComplete = Boolean(
    cycleKey && storage?.getItem(MENTOR_BEAT_CYCLE_KEY) === cycleKey,
  );
  const dailyCap = Math.max(
    1,
    Math.min(MENTOR_DAILY_CAP_HARD, plan.dailyCap || 1),
  );
  const deadline = startedAt + (deps.budgetMs ?? MENTOR_BEAT_BUDGET_MS);
  const generatedItems: MentorBeatQueueItem[] = [];
  const preservedIds = new Set<number>();
  const previousQueue = (previous?.queue ?? []).filter(
    (item) => item.at > now(),
  );
  const preservedPrevious: MentorBeatQueueItem[] = [];
  let attemptedGeneration = false;

  // Ordem de geração em rodízio por dia: o primeiro slot de cada dia vem
  // antes do segundo slot de hoje. Com orçamento curto, a cauda do plano
  // (dias 5-6) gera em vez de morrer sempre no fim da fila.
  const rankByDay = new Map<number, number>();
  const generationOrder = [...slots]
    .sort((a, b) => a.atMs - b.atMs)
    .map((slot) => {
      const rank = rankByDay.get(slot.dayOffset) ?? 0;
      rankByDay.set(slot.dayOffset, rank + 1);
      return { slot, rank };
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.slot.dayOffset - b.slot.dayOffset ||
        a.slot.atMs - b.slot.atMs,
    )
    .map((row) => row.slot);

  for (const slot of generationOrder) {
    const slotKey = `${slot.atMs}|${slot.intent}|${slot.formato ?? ""}`;
    const prior = slotResults[slotKey];
    const existingAtSlot =
      existing.find((item) => item.at === slot.atMs) ??
      previousQueue.find(
        (item) =>
          item.at === slot.atMs &&
          (!prior?.notificationId || item.id === prior.notificationId),
      );

    if (prior?.outcome === "generated" && existingAtSlot) {
      preservedIds.add(existingAtSlot.id);
      if (!existing.some((item) => item.id === existingAtSlot.id)) {
        preservedPrevious.push(existingAtSlot);
      }
      continue;
    }
    if (prior?.outcome === "skipped" && !deps.forceRetry) {
      if (existingAtSlot) preservedIds.add(existingAtSlot.id);
      continue;
    }
    if (
      prior?.outcome === "failed" &&
      !deps.forceRetry &&
      cycleAlreadyComplete
    ) {
      if (existingAtSlot) preservedIds.add(existingAtSlot.id);
      continue;
    }
    // Marcador antigo de ciclo concluído + item no horário: já está feito,
    // mesmo que esta versão ainda não tivesse slotResults gravados.
    if (cycleAlreadyComplete && existingAtSlot && !prior) {
      slotResults[slotKey] = {
        outcome: "generated",
        at: slot.atMs,
        intent: slot.intent,
        notificationId: existingAtSlot.id,
      };
      preservedIds.add(existingAtSlot.id);
      continue;
    }

    if (now() > deadline) {
      slotResults[slotKey] = {
        outcome: "failed",
        at: slot.atMs,
        intent: slot.intent,
        reason: "orcamento_esgotado",
      };
      if (existingAtSlot) preservedIds.add(existingAtSlot.id);
      continue;
    }

    attemptedGeneration = true;
    try {
      const result = await deps.proactive({
        provider: deps.provider ?? "gemini",
        apiKey: deps.apiKey,
        dailyCap,
        at: slot.atMs,
        intent: slot.intent,
        planDay: slot.dayOffset,
        formato: slot.formato,
        // Só substitui o recado antigo depois que o novo passa no guard.
        replaceAt: true,
      });
      const body = result?.notificationBody ?? result?.text ?? "";
      if (result?.delivered && result.notificationId && body) {
        const at = result.at ? Date.parse(result.at) : slot.atMs;
        const item: MentorBeatQueueItem = {
          id: result.notificationId,
          messageId: result.messageId ?? 0,
          at,
          title: "Mentor SOE",
          body,
          kind: "proactive",
          // Ação de um toque (v2): rota validada + validade de 6h vão
          // junto para a fila nativa; o toque abre a rota, vencido cala.
          route: validateMentorActionRoute(result.actionRoute ?? result.route),
          validUntil: parseValidUntil(result.validUntil, at),
          intent: result.intent ?? slot.intent ?? null,
          fingerprint: result.fingerprint ?? null,
        };
        generatedItems.push(item);
        slotResults[slotKey] = {
          outcome: "generated",
          at: slot.atMs,
          intent: slot.intent,
          notificationId: item.id,
        };
      } else {
        const reason = result?.skipReason || "sem_dado_verificavel";
        slotResults[slotKey] = {
          outcome: "skipped",
          at: slot.atMs,
          intent: slot.intent,
          reason,
        };
        if (existingAtSlot) preservedIds.add(existingAtSlot.id);
      }
    } catch (error) {
      slotResults[slotKey] = {
        outcome: "failed",
        at: slot.atMs,
        intent: slot.intent,
        reason: safeDetail(error, deps.apiKey) || "falha_geracao",
      };
      if (existingAtSlot) preservedIds.add(existingAtSlot.id);
    }
  }

  const today = plan.today || localDayKey(now());
  const slotTimes = new Set(slots.map((slot) => slot.atMs));
  const keptExisting = existing.filter((item) => {
    if (item.kind === "follow_up") return true;
    if (localDayKey(item.at) === today) return true;
    if (preservedIds.has(item.id)) return true;
    // Sem slots no plano, futuro planejado antigo é obsoleto. Com slots,
    // item fora dos horários também é obsoleto e sai depois da geração.
    return false;
  });
  const obsolete = existing.filter(
    (item) =>
      item.kind !== "follow_up" &&
      localDayKey(item.at) !== today &&
      !keptExisting.some((kept) => kept.id === item.id),
  );
  // Recado preservado de versão anterior pode não ter rota/validade
  // gravadas: a validade nasce do contrato (disparo + 6h) e a rota, se
  // existir, é revalidada antes de ir para o Android.
  const rawQueue = dedupeQueue([
    ...keptExisting,
    ...preservedPrevious,
    ...generatedItems,
  ]).map((item) =>
    item.kind === "follow_up"
      ? item
      : {
          ...item,
          route: validateMentorActionRoute(item.route),
          validUntil: parseValidUntil(item.validUntil, item.at),
        },
  );
  // Teto e gap valem também na fila final do aparelho: plano velho, item
  // preservado e recado novo somados nunca passam do teto do dia nem
  // encostam um no outro. Follow-up explícito fica fora da conta.
  const trimmed: Array<{ item: MentorBeatQueueItem; reason: string }> = [];
  const queue: MentorBeatQueueItem[] = [];
  const byDay = new Map<string, number[]>();
  const deliveredByDay = new Map<string, number>([
    [today, Math.max(0, Math.round(plan.deliveredToday ?? 0))],
  ]);
  for (const item of rawQueue) {
    if (item.kind === "follow_up") {
      queue.push(item);
      continue;
    }
    const day = localDayKey(item.at);
    const times = byDay.get(day) ?? [];
    if (times.length + (deliveredByDay.get(day) ?? 0) >= dailyCap) {
      trimmed.push({ item, reason: "teto_atingido" });
      continue;
    }
    if (times.some((time) => Math.abs(time - item.at) < 30 * 60 * 1000)) {
      trimmed.push({ item, reason: "intervalo_minimo" });
      continue;
    }
    times.push(item.at);
    byDay.set(day, times);
    queue.push(item);
  }
  for (const { item } of trimmed) {
    if (
      localDayKey(item.at) !== today &&
      !obsolete.some((row) => row.id === item.id)
    )
      obsolete.push(item);
  }

  let clearError: string | null = null;
  if (obsolete.length > 0) {
    try {
      await deps.clearFuture({
        keepNotificationIds: queue.map((item) => item.id),
      });
    } catch (error) {
      clearError = safeDetail(error, deps.apiKey);
    }
  }

  const results = Object.values(slotResults).filter((result) =>
    slotTimes.has(result.at),
  );
  const generated = results.filter((r) => r.outcome === "generated").length;
  const skipped = results.filter((r) => r.outcome === "skipped").length;
  const failed = results.filter((r) => r.outcome === "failed").length;
  const skipReasons: Record<string, number> = {};
  for (const result of results) {
    if (result.outcome === "skipped" && result.reason) {
      skipReasons[result.reason] = (skipReasons[result.reason] ?? 0) + 1;
    }
  }

  // Fila gravada por versão anterior não tinha rota/validade no Android:
  // contagem e horário batem, mas o alarme antigo abriria /mentor e nunca
  // venceria. Nesse caso reescreve a fila uma vez, sem gerar recado novo.
  const nativeQueueStale =
    queue.length > 0 &&
    queue.some(
      (item) =>
        item.kind !== "follow_up" &&
        (item.route || item.validUntil || item.fingerprint) &&
        !previousQueue.some(
          (old) =>
            old.id === item.id &&
            (old.route ?? null) === (item.route ?? null) &&
            (old.validUntil ?? null) === (item.validUntil ?? null) &&
            (old.fingerprint ?? null) === (item.fingerprint ?? null),
        ),
    );
  const nativeMatches =
    native != null &&
    !nativeQueueStale &&
    native.count === queue.length &&
    (native.nextAt === undefined ||
      (native.nextAt ?? null) === (queue[0]?.at ?? null));

  // Já confirmado e nada novo gerado: não reescreve alarmes à toa.
  if (!attemptedGeneration && obsolete.length === 0 && nativeMatches) {
    const complete = failed === 0 && !clearError;
    return finish({
      state: permissionBlocked
        ? "blocked"
        : skipped > 0 && queue.length === 0
          ? "skipped"
          : "ok",
      reason: permissionBlocked
        ? "sem_permissao_notificacao"
        : skipped > 0 && queue.length === 0
          ? (Object.keys(skipReasons)[0] ?? "sem_dado_verificavel")
          : "fila_ja_confirmada",
      detail: permissionBlocked
        ? nativeError
          ? `Falha ao consultar o Android: ${nativeError}`
          : "Fila agendada no Android; a notificação só aparece depois da permissão."
        : null,
      canNotify: native?.canNotify ?? false,
      canScheduleExact: native?.canScheduleExact ?? null,
      scheduledCount: queue.length,
      nextAt: queue[0]?.at ?? null,
      generated,
      skipped,
      failed,
      skipReasons,
      slotResults,
      queue,
      dailyCap,
      snapshotUpdatedAt: base.snapshotUpdatedAt,
      decisions: [
        ...Object.values(slotResults)
          .sort((a, b) => a.at - b.at)
          .slice(-8)
          .map((result) => ({
            at: result.at,
            action:
              result.outcome === "generated"
                ? "generated"
                : result.outcome === "failed"
                  ? "failed"
                  : "skip",
            reason:
              result.reason ??
              (result.outcome === "generated" ? "gerado" : null),
            intent: result.intent ?? null,
            delivered: false,
          })),
        ...trimmed.map(({ item, reason }) => ({
          at: item.at,
          action: "skip",
          reason,
          intent: item.intent ?? null,
          delivered: false,
        })),
      ].slice(-10),
      cycleComplete: complete,
    });
  }

  let scheduleResult: Awaited<ReturnType<MentorBeatIgnitionDeps["schedule"]>>;
  try {
    // Sempre envia a fila proativa completa, inclusive vazia: é assim que
    // alarmes fantasmas de planos anteriores são cancelados no Android.
    // A fila de follow-ups é separada e não é tocada aqui.
    scheduleResult = await deps.schedule({ items: queue });
  } catch (error) {
    return finish({
      state: "error",
      reason: "falha_agendamento_nativo",
      detail: safeDetail(error, deps.apiKey),
      canNotify: native?.canNotify ?? null,
      canScheduleExact: native?.canScheduleExact ?? null,
      scheduledCount: native?.count ?? 0,
      nextAt: native?.nextAt ?? null,
      generated,
      skipped,
      failed,
      skipReasons,
      slotResults,
      queue,
      dailyCap,
      snapshotUpdatedAt: base.snapshotUpdatedAt,
      decisions: [
        ...Object.values(slotResults)
          .sort((a, b) => a.at - b.at)
          .slice(-8)
          .map((result) => ({
            at: result.at,
            action:
              result.outcome === "generated"
                ? "generated"
                : result.outcome === "failed"
                  ? "failed"
                  : "skip",
            reason:
              result.reason ??
              (result.outcome === "generated" ? "gerado" : null),
            intent: result.intent ?? null,
            delivered: false,
          })),
        ...trimmed.map(({ item, reason }) => ({
          at: item.at,
          action: "skip",
          reason,
          intent: item.intent ?? null,
          delivered: false,
        })),
      ].slice(-10),
      cycleComplete: false,
    });
  }

  if (scheduleResult.scheduled !== queue.length) {
    return finish({
      state: "error",
      reason: "fila_nativa_nao_confirmada",
      detail: `Android confirmou ${scheduleResult.scheduled} de ${queue.length} recado(s).`,
      canNotify: scheduleResult.canNotify,
      canScheduleExact:
        scheduleResult.canScheduleExact ?? native?.canScheduleExact ?? null,
      scheduledCount: scheduleResult.scheduled,
      nextAt: scheduleResult.nextAt ?? null,
      generated,
      skipped,
      failed,
      skipReasons,
      slotResults,
      queue,
      dailyCap,
      snapshotUpdatedAt: base.snapshotUpdatedAt,
      decisions: [
        ...Object.values(slotResults)
          .sort((a, b) => a.at - b.at)
          .slice(-8)
          .map((result) => ({
            at: result.at,
            action:
              result.outcome === "generated"
                ? "generated"
                : result.outcome === "failed"
                  ? "failed"
                  : "skip",
            reason:
              result.reason ??
              (result.outcome === "generated" ? "gerado" : null),
            intent: result.intent ?? null,
            delivered: false,
          })),
        ...trimmed.map(({ item, reason }) => ({
          at: item.at,
          action: "skip",
          reason,
          intent: item.intent ?? null,
          delivered: false,
        })),
      ].slice(-10),
      cycleComplete: false,
    });
  }

  if (clearError) {
    return finish({
      state: "error",
      reason: "falha_limpar_futuro",
      detail: clearError,
      canNotify: scheduleResult.canNotify,
      canScheduleExact:
        scheduleResult.canScheduleExact ?? native?.canScheduleExact ?? null,
      scheduledCount: queue.length,
      nextAt: queue[0]?.at ?? null,
      generated,
      skipped,
      failed,
      skipReasons,
      slotResults,
      queue,
      dailyCap,
      snapshotUpdatedAt: base.snapshotUpdatedAt,
      decisions: [
        ...Object.values(slotResults)
          .sort((a, b) => a.at - b.at)
          .slice(-8)
          .map((result) => ({
            at: result.at,
            action:
              result.outcome === "generated"
                ? "generated"
                : result.outcome === "failed"
                  ? "failed"
                  : "skip",
            reason:
              result.reason ??
              (result.outcome === "generated" ? "gerado" : null),
            intent: result.intent ?? null,
            delivered: false,
          })),
        ...trimmed.map(({ item, reason }) => ({
          at: item.at,
          action: "skip",
          reason,
          intent: item.intent ?? null,
          delivered: false,
        })),
      ].slice(-10),
      cycleComplete: false,
    });
  }

  const firstSkipReason = Object.keys(skipReasons)[0];
  const blockedByPermission =
    (permissionBlocked || !scheduleResult.canNotify) && queue.length > 0;
  const state: MentorBeatStatus["state"] =
    failed > 0
      ? "partial"
      : blockedByPermission
        ? "blocked"
        : skipped > 0 && queue.length === 0
          ? "skipped"
          : "ok";
  const reason =
    failed > 0
      ? "falha_geracao"
      : blockedByPermission
        ? "sem_permissao_notificacao"
        : state === "skipped"
          ? (firstSkipReason ?? "sem_dado_verificavel")
          : !attemptedGeneration && !nativeMatches
            ? "fila_nativa_reparada"
            : generatedItems.length > 0
              ? "ciclo_concluido"
              : skipped > 0 && queue.length > 0
                ? "recado_anterior_preservado"
                : slots.length === 0
                  ? "sem_sinal_com_dado"
                  : "ciclo_concluido";

  return finish({
    state,
    reason,
    detail: blockedByPermission
      ? "Fila agendada no Android; a notificação só aparece depois da permissão."
      : !keyPresent && generatedItems.length > 0
        ? "Sem chave de IA: recado gerado pelo template determinístico com dado real."
        : null,
    canNotify: scheduleResult.canNotify,
    canScheduleExact:
      scheduleResult.canScheduleExact ?? native?.canScheduleExact ?? null,
    scheduledCount: queue.length,
    nextAt: scheduleResult.nextAt ?? queue[0]?.at ?? null,
    generated,
    skipped,
    failed,
    skipReasons,
    slotResults,
    queue,
    dailyCap,
    snapshotUpdatedAt: base.snapshotUpdatedAt,
    decisions: [
      ...Object.values(slotResults)
        .sort((a, b) => a.at - b.at)
        .slice(-8)
        .map((result) => ({
          at: result.at,
          action:
            result.outcome === "generated"
              ? "generated"
              : result.outcome === "failed"
                ? "failed"
                : "skip",
          reason:
            result.reason ?? (result.outcome === "generated" ? "gerado" : null),
          intent: result.intent ?? null,
          delivered: false,
        })),
      ...trimmed.map(({ item, reason }) => ({
        at: item.at,
        action: "skip",
        reason,
        intent: item.intent ?? null,
        delivered: false,
      })),
    ].slice(-10),
    cycleComplete: failed === 0,
  });
}
