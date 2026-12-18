/**
 * Decisão fresca em background, sem servidor novo.
 *
 * O problema: recado pré-gerado na abertura pode ficar velho com o app
 * fechado/morto (aluno já estudou, fila zerou, fato mais forte surgiu).
 * A arquitetura no aparelho:
 *
 * 1. O JS grava um snapshot persistido (SharedPreferences no Android) a cada
 *    escrita relevante e a cada abertura/retorno: sinais crus com datas
 *    (revisões por dia de vencimento, re-testes por dia, último dia de
 *    estudo, sequência, prova, padrão de erro, pausa, teto, entregues hoje,
 *    fingerprints já entregues e recados agendados).
 * 2. Um alarme nativo periódico (30 min, reagendado por ele mesmo e no boot)
 *    acorda com o app fechado/morto — respeitando force-stop, que é do
 *    sistema — e decide na hora com as regras daqui, portadas fielmente
 *    para `MentorDecision.java`. O alarme do recado agendado passa pela
 *    mesma decisão antes de notificar: motivo morto cala, fato mais forte
 *    troca o texto/rota, motivo vivo entrega.
 * 3. Toda decisão grava log persistido (quando, sinal, fato, resultado,
 *    motivo), visível no status ao abrir o app.
 *
 * Limites honestos: o nativo não lê o Dexie nem chama IA, então o texto é o
 * fato determinístico do snapshot, nunca frase nova; estudo em outro
 * aparelho sem sincronizar não é visto; snapshot com mais de 7 dias não
 * autoriza notificação periódica nova. Perfeição (fato gerado na hora com
 * dado de todos os aparelhos) exigiria servidor/push, que não existe aqui.
 * Desktop: o timer do processo decide com o app aberto/minimizado; com o
 * app encerrado não há processo e nada dispara.
 */
import { addLocalDays, localDayFrom, localDayISO } from "./localDay";
import type { MentorPolicyData } from "./mentorPolicy";
import { MENTOR_NOVELTY_WINDOW_MS } from "./mentorProactiveV2";
import { dueQuestionErrorRetests } from "./errorNotebook";

export const MENTOR_NATIVE_DECISION_PERIOD_MS = 30 * 60 * 1000;
export const MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Espaçamento mínimo entre notificações periódicas nativas. */
export const MENTOR_NATIVE_MIN_GAP_MS = 4 * 60 * 60 * 1000;

export interface MentorNativeDueDay {
  day: string;
  count: number;
  topic?: string;
  topicId?: number;
  errorId?: number;
}

export interface MentorNativeSnapshot {
  version: 1;
  updatedAt: number;
  pausedUntil: number | null;
  dailyCap: number;
  deliveredToday: number;
  deliveredDay: string;
  lastNotifyAt: number | null;
  /** Revisões pendentes por dia de vencimento (passado e próximos 14 dias). */
  revisionDueDays: MentorNativeDueDay[];
  /** Re-testes do caderno por dia de vencimento. */
  retestDueDays: MentorNativeDueDay[];
  errorPattern: { topic?: string; discipline?: string; topicId?: number; count: number } | null;
  streakCurrent: number;
  lastStudyDay: string | null;
  examDay: string | null;
  weakDiscipline: { name: string; accuracy?: number } | null;
  /** Fingerprints entregues (novidade de 48h). */
  history: Array<{ fingerprint: string; at: number }>;
  /** Recados pré-gerados ainda pendentes no aparelho. */
  scheduled: Array<{ intent: string; fingerprint?: string | null; at: number }>;
}

export interface MentorNativeSignal {
  intent: string;
  fingerprint: string;
  strength: number;
  fact: string;
  route: string;
  label: string;
}

export type MentorNativeDecisionAction = "notify" | "skip" | "swap" | "deliver";

export interface MentorNativeDecision {
  at: number;
  action: MentorNativeDecisionAction;
  reason: string;
  intent: string | null;
  fingerprint: string | null;
  fact: string | null;
  route: string | null;
  label: string | null;
}

function slug(value: string | undefined | null): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T12:00:00`) - Date.parse(`${from}T12:00:00`)) /
      86_400_000,
  );
}

/** Parte crua do snapshot, montada onde revisões/erros estão à mão. */
export function buildMentorNativeSnapshotBase(input: {
  data: MentorPolicyData;
  revisions: Array<{
    topicId?: number | null;
    scheduledDate?: string | null;
    completed?: boolean | null;
    ignored?: boolean | null;
  }>;
  errors: Array<any>;
  topics?: Array<{ id: number; name?: string | null; disciplineId?: number | null }>;
  disciplines?: Array<{ id?: number; name?: string | null }>;
  now?: number;
}): Omit<
  MentorNativeSnapshot,
  | "pausedUntil"
  | "dailyCap"
  | "deliveredToday"
  | "deliveredDay"
  | "lastNotifyAt"
  | "history"
  | "scheduled"
> {
  const now = input.now ?? Date.now();
  const today = localDayISO(new Date(now));
  const horizon = addLocalDays(today, 14);
  const topicName = (id?: number | null) =>
    (input.topics ?? []).find((row) => row.id === id)?.name ?? undefined;

  const revisionMap = new Map<string, MentorNativeDueDay>();
  for (const revision of input.revisions ?? []) {
    if (!revision || revision.completed || revision.ignored) continue;
    const day = localDayFrom(revision.scheduledDate ?? null);
    if (!day || day > horizon) continue;
    const row = revisionMap.get(day) ?? { day, count: 0 };
    row.count += 1;
    if (!row.topic && revision.topicId != null) {
      row.topic = topicName(revision.topicId);
      row.topicId = revision.topicId;
    }
    revisionMap.set(day, row);
  }

  const retestMap = new Map<string, MentorNativeDueDay>();
  for (const error of input.errors ?? []) {
    const due = dueQuestionErrorRetests([error], horizon)[0];
    // dueQuestionErrorRetests com horizonte lista vencidos até +14 dias.
    if (!due?.review.retestDueAt) continue;
    const day = due.review.retestDueAt;
    const row = retestMap.get(day) ?? { day, count: 0 };
    row.count += 1;
    if (row.errorId == null && error?.id != null) {
      row.errorId = error.id;
      row.topicId = error.topicId ?? undefined;
      row.topic = topicName(error.topicId);
    }
    retestMap.set(day, row);
  }

  const pattern = [...(input.data.errorPattern ?? [])]
    .filter((row) => (row.count ?? 0) >= 2 && (row.topic || row.discipline))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  const weak = [...(input.data.weakDisciplines ?? [])].sort(
    (a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100),
  )[0];

  return {
    version: 1,
    updatedAt: now,
    revisionDueDays: [...revisionMap.values()].sort((a, b) =>
      a.day.localeCompare(b.day),
    ),
    retestDueDays: [...retestMap.values()].sort((a, b) =>
      a.day.localeCompare(b.day),
    ),
    errorPattern: pattern
      ? {
          topic: pattern.topic,
          discipline: pattern.discipline,
          topicId: pattern.topicId,
          count: pattern.count ?? 0,
        }
      : null,
    streakCurrent: Math.max(0, Math.round(input.data.streak?.current ?? 0)),
    lastStudyDay: input.data.lastStudyDay ?? null,
    examDay:
      input.data.daysToExam != null
        ? addLocalDays(today, Math.max(0, Math.round(input.data.daysToExam)))
        : null,
    weakDiscipline: weak ? { name: weak.name, accuracy: weak.accuracy } : null,
  };
}

export function finalizeMentorNativeSnapshot(
  base: ReturnType<typeof buildMentorNativeSnapshotBase>,
  input: {
    pausedUntil: number | null;
    dailyCap: number;
    deliveredToday: number;
    history?: Array<{ fingerprint: string; at: number }>;
    scheduled?: MentorNativeSnapshot["scheduled"];
    lastNotifyAt?: number | null;
    now?: number;
  },
): MentorNativeSnapshot {
  const now = input.now ?? Date.now();
  return {
    ...base,
    updatedAt: now,
    pausedUntil: input.pausedUntil,
    dailyCap: Math.max(0, Math.round(input.dailyCap)),
    deliveredToday: Math.max(0, Math.round(input.deliveredToday)),
    deliveredDay: localDayISO(new Date(now)),
    lastNotifyAt: input.lastNotifyAt ?? null,
    history: (input.history ?? [])
      .filter((row) => row?.fingerprint && Number.isFinite(row.at))
      .slice(-50),
    scheduled: (input.scheduled ?? []).filter(
      (row) => row?.intent && Number.isFinite(row.at),
    ),
  };
}

/**
 * Sinais recalculados na hora da decisão, com o relógio de agora sobre as
 * datas do snapshot. Espelho fiel em MentorDecision.java; paridade testada
 * pelos mesmos casos nos dois lados (Java revisado à mão, sem JDK local).
 */
export function buildMentorNativeSignals(
  snapshot: MentorNativeSnapshot,
  now: number,
): MentorNativeSignal[] {
  const today = localDayISO(new Date(now));
  const signals: MentorNativeSignal[] = [];

  const overdueRows = (snapshot.revisionDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const pending = overdueRows.reduce((sum, row) => sum + row.count, 0);
  if (pending > 0) {
    const oldest = overdueRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    signals.push({
      intent: "revisao_vencida",
      fingerprint: `revisao_vencida|${slug(oldest.topic ?? "fila")}|${pending}|${overdueDays}`,
      strength: Math.min(1, 0.55 + pending / 40 + overdueDays / 30),
      fact: oldest.topic
        ? `${plural(pending, "revisão vencida", "revisões vencidas")}, a mais antiga é ${oldest.topic}${overdueDays > 0 ? `, há ${plural(overdueDays, "dia", "dias")}` : ""}.`
        : `${plural(pending, "revisão vencida", "revisões vencidas")} na fila.`,
      route: oldest.topicId ? `/revisions?topicId=${oldest.topicId}` : "/revisions",
      label: "Abrir revisões",
    });
  }

  const dueTomorrow = (snapshot.revisionDueDays ?? []).filter(
    (row) => dayDiff(today, row.day) === 1,
  );
  const dueTomorrowCount = dueTomorrow.reduce((sum, row) => sum + row.count, 0);
  if (dueTomorrowCount > 0) {
    const top = dueTomorrow[0];
    signals.push({
      intent: "revisao_vencendo",
      fingerprint: `revisao_vencendo|${slug(top.topic ?? "fila")}|${dueTomorrowCount}|1`,
      strength: 0.5,
      fact: top.topic
        ? `${top.topic} vence amanhã (${plural(dueTomorrowCount, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
        : `${plural(dueTomorrowCount, "revisão vence", "revisões vencem")} amanhã.`,
      route: top.topicId ? `/revisions?topicId=${top.topicId}` : "/revisions",
      label: "Revisar agora",
    });
  }

  if (snapshot.examDay) {
    const daysToExam = dayDiff(today, snapshot.examDay);
    if (daysToExam >= 0 && daysToExam <= 60) {
      const weak = snapshot.weakDiscipline;
      signals.push({
        intent: "prova_proxima",
        fingerprint: `prova_proxima|${daysToExam}|${slug(weak?.name ?? "")}`,
        strength: daysToExam <= 7 ? 0.95 : daysToExam <= 30 ? 0.75 : 0.55,
        fact:
          weak && weak.accuracy != null
            ? `Faltam ${plural(daysToExam, "dia", "dias")} para a prova. ${weak.name} é o ponto mais fraco, com ${weak.accuracy}% de acerto.`
            : `Faltam ${plural(daysToExam, "dia", "dias")} para a prova.`,
        route: "/revisions",
        label: "Revisar o vencido",
      });
    }
  }

  const retestRows = (snapshot.retestDueDays ?? []).filter(
    (row) => row.day <= today,
  );
  const retestDue = retestRows.reduce((sum, row) => sum + row.count, 0);
  if (retestDue > 0) {
    const oldest = retestRows[0];
    const overdueDays = Math.max(0, dayDiff(oldest.day, today));
    signals.push({
      intent: "erro_reteste",
      fingerprint: `erro_reteste|${slug(oldest.topic ?? "caderno")}|${retestDue}|${oldest.errorId ?? ""}`,
      strength: Math.min(0.9, 0.55 + retestDue / 20 + overdueDays / 60),
      fact: oldest.topic
        ? `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")}, o mais antigo é de ${oldest.topic}. Refaça essa questão e marque se acertou.`
        : `${plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")} no caderno. Refaça o mais antigo e marque se acertou.`,
      route: oldest.errorId
        ? `/question-errors?errorId=${oldest.errorId}`
        : "/question-errors",
      label: "Refazer o erro",
    });
  }

  const pattern = snapshot.errorPattern;
  if (pattern && pattern.count >= 2 && (pattern.topic || pattern.discipline)) {
    const place = pattern.topic ?? pattern.discipline!;
    signals.push({
      intent: "erro_recorrente",
      fingerprint: `erro_recorrente|${slug(place)}|${pattern.count}`,
      strength: Math.min(0.9, 0.45 + pattern.count / 12),
      fact: `${place} de novo: ${plural(pattern.count, "erro", "erros")} recentes no mesmo ponto.`,
      route: pattern.topicId
        ? `/question-session?topicId=${pattern.topicId}&topicName=${encodeURIComponent(place)}`
        : "/question-errors",
      label: "Treinar esse tópico",
    });
  }

  const lastStudyDay = snapshot.lastStudyDay;
  const studiedToday = lastStudyDay === today;
  const streakAlive =
    lastStudyDay != null &&
    (studiedToday || dayDiff(lastStudyDay, today) === 1);
  if (streakAlive && snapshot.streakCurrent >= 3 && !studiedToday) {
    signals.push({
      intent: "sequencia_risco",
      fingerprint: `sequencia_risco|${snapshot.streakCurrent}`,
      strength: Math.min(0.85, 0.5 + snapshot.streakCurrent / 40),
      fact: `Sua sequência está em ${plural(snapshot.streakCurrent, "dia", "dias")} e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.`,
      route: "/revisions",
      label: "Manter a sequência",
    });
  }

  if (lastStudyDay && !studiedToday) {
    const daysWithout = dayDiff(lastStudyDay, today);
    if (daysWithout > 0) {
      const where = overdueRows[0]?.topic ?? pattern?.topic;
      signals.push({
        intent: "dias_parado",
        fingerprint: `dias_parado|${daysWithout}|${slug(where ?? "")}`,
        strength: Math.min(0.9, 0.4 + daysWithout / 14),
        fact: where
          ? `Fora há ${plural(daysWithout, "dia", "dias")} e ${where} segue esperando.`
          : `Fora há ${plural(daysWithout, "dia", "dias")}. Uma revisão curta hoje já recoloca o ritmo.`,
        route: "/revisions",
        label: "Voltar com uma revisão",
      });
    }
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

function isNovel(
  fingerprint: string,
  history: MentorNativeSnapshot["history"],
  now: number,
): boolean {
  return !(history ?? []).some(
    (row) =>
      row.fingerprint === fingerprint &&
      now - row.at > -MENTOR_NOVELTY_WINDOW_MS &&
      now - row.at < MENTOR_NOVELTY_WINDOW_MS,
  );
}

function skip(
  now: number,
  reason: string,
  signal?: MentorNativeSignal | null,
): MentorNativeDecision {
  return {
    at: now,
    action: "skip",
    reason,
    intent: signal?.intent ?? null,
    fingerprint: signal?.fingerprint ?? null,
    fact: signal?.fact ?? null,
    route: signal?.route ?? null,
    label: signal?.label ?? null,
  };
}

/**
 * A decisão do worker/alarm nativo.
 * - `periodic`: sem recado agendado iminente, notifica o sinal novo mais
 *   forte respeitando pausa, teto do dia, novidade e espaçamento.
 * - `scheduled`: revalida o recado que ia disparar; motivo morto cala,
 *   sinal bem mais forte e novo troca texto/rota, senão entrega o original.
 */
export function decideMentorNative(input: {
  snapshot: MentorNativeSnapshot | null | undefined;
  now: number;
  mode: "periodic" | "scheduled";
  scheduledIntent?: string | null;
  scheduledFingerprint?: string | null;
}): MentorNativeDecision {
  const now = input.now;
  const snapshot = input.snapshot;
  if (!snapshot) return skip(now, "sem_snapshot");
  if (snapshot.pausedUntil != null && snapshot.pausedUntil > now)
    return skip(now, "pausado");
  if (now - snapshot.updatedAt > MENTOR_NATIVE_SNAPSHOT_MAX_AGE_MS)
    return skip(now, "snapshot_velho");

  const signals = buildMentorNativeSignals(snapshot, now);
  const today = localDayISO(new Date(now));
  const deliveredToday =
    snapshot.deliveredDay === today ? snapshot.deliveredToday : 0;

  if (input.mode === "scheduled") {
    const current = signals.find(
      (signal) => signal.intent === input.scheduledIntent,
    );
    if (!current) return skip(now, "motivo_morto");
    if (
      input.scheduledFingerprint &&
      input.scheduledFingerprint === current.fingerprint &&
      !isNovel(current.fingerprint, snapshot.history, now)
    ) {
      return skip(now, "sem_novidade_fato", current);
    }
    const strongest = signals[0];
    if (
      strongest &&
      strongest.intent !== current.intent &&
      strongest.strength >= current.strength + 0.25 &&
      isNovel(strongest.fingerprint, snapshot.history, now)
    ) {
      return {
        at: now,
        action: "swap",
        reason: "sinal_mais_forte",
        intent: strongest.intent,
        fingerprint: strongest.fingerprint,
        fact: strongest.fact,
        route: strongest.route,
        label: strongest.label,
      };
    }
    return {
      at: now,
      action: "deliver",
      reason: "motivo_vivo",
      intent: current.intent,
      fingerprint: current.fingerprint,
      fact: current.fact,
      route: current.route,
      label: current.label,
    };
  }

  // Periodic: recado pré-gerado iminente manda; o worker não duplica.
  const imminent = (snapshot.scheduled ?? []).some(
    (row) => row.at > now && row.at - now <= MENTOR_NATIVE_DECISION_PERIOD_MS,
  );
  if (imminent) return skip(now, "recado_agendado_iminente");
  if (snapshot.dailyCap <= 0 || deliveredToday >= snapshot.dailyCap)
    return skip(now, "teto_atingido");
  if (
    snapshot.lastNotifyAt != null &&
    now - snapshot.lastNotifyAt < MENTOR_NATIVE_MIN_GAP_MS
  ) {
    return skip(now, "espacamento");
  }
  const candidate = signals.find((signal) =>
    isNovel(signal.fingerprint, snapshot.history, now),
  );
  if (!candidate) {
    return skip(now, signals.length > 0 ? "sem_novidade_fato" : "sem_sinal");
  }
  return {
    at: now,
    action: "notify",
    reason: "fato_novo",
    intent: candidate.intent,
    fingerprint: candidate.fingerprint,
    fact: candidate.fact,
    route: candidate.route,
    label: candidate.label,
  };
}
