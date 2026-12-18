/**
 * Mentor proativo v2: sinais ricos, novidade por fato, decisão fresca na
 * entrega e aprendizado por feedback — tudo determinístico e auditável.
 *
 * Nada aqui lê storage, rede ou IA: recebe a fotografia (`MentorPolicyData`)
 * que servidor e celular já montam igual, e devolve decisão com motivo.
 * Regra de ouro continua valendo: sem dado real, sem recado.
 */
import {
  mentorEditalSignalApplies,
  mentorEssaySignalApplies,
  mentorMockSignalApplies,
  type MentorPolicyData,
} from "./mentorPolicy";
import type { MentorIntent } from "./mentorWeek";

/** Janela em que o mesmo fato (mesmo fingerprint) não se repete. */
export const MENTOR_NOVELTY_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Recado nativo pré-gerado expira: aparelho desligado além disso não recebe aviso vencido. */
export const MENTOR_RECADO_VALIDITY_MS = 6 * 60 * 60 * 1000;
/** Ignore só conta depois disto sem abertura/reação. */
export const MENTOR_IGNORE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface MentorProactiveAction {
  route: string;
  label: string;
}

export interface MentorSignalV2 {
  intent: MentorIntent;
  /** intent|assunto|valor — mudou o valor, é fato novo. */
  fingerprint: string;
  /** 0..1, comparável entre sinais para troca na entrega. */
  strength: number;
  /** Fato concreto com número/tópico, pronto para template. */
  fact: string;
  action: MentorProactiveAction;
  topic?: string;
  discipline?: string;
  topicId?: number;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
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

/**
 * Sinais v2 a partir da fotografia. Cada sinal carrega o fato, a força e a
 * ação de um toque. Ordem = prioridade (mais forte primeiro).
 */
export function buildMentorSignalsV2(
  data: MentorPolicyData = {},
): MentorSignalV2[] {
  const d = data ?? {};
  const signals: MentorSignalV2[] = [];

  // Revisão vencida, com o tópico mais atrasado nomeado.
  const overdue = [...(d.revisionQueue ?? [])]
    .filter((row) => (row.overdueDays ?? 0) >= 0 && (row.dueInDays ?? 1) <= 0)
    .sort((a, b) => (b.overdueDays ?? 0) - (a.overdueDays ?? 0));
  const pending = d.pendingRevisions ?? overdue.length;
  if (pending > 0) {
    const top = overdue[0];
    const topic = top?.topic ?? d.todayRevisions?.[0]?.topic;
    const discipline = top?.discipline ?? d.todayRevisions?.[0]?.discipline;
    const overdueDays = top?.overdueDays ?? 0;
    signals.push({
      intent: "revisao_vencida",
      fingerprint: `revisao_vencida|${slug(topic ?? discipline ?? "fila")}|${pending}|${overdueDays}`,
      strength: Math.min(1, 0.55 + pending / 40 + overdueDays / 30),
      fact: topic
        ? `${plural(pending, "revisão vencida", "revisões vencidas")}, a mais antiga é ${topic}${overdueDays > 0 ? `, há ${plural(overdueDays, "dia", "dias")}` : ""}.`
        : `${plural(pending, "revisão vencida", "revisões vencidas")} na fila.`,
      action: {
        route: top?.topicId
          ? `/revisions?topicId=${top.topicId}`
          : "/revisions",
        label: "Abrir revisões",
      },
      topic,
      discipline,
      topicId: top?.topicId,
    });
  }

  // Revisão vencendo (curva de esquecimento): vence hoje/amanhã, ainda não venceu.
  const dueSoon = [...(d.revisionQueue ?? [])]
    .filter((row) => (row.dueInDays ?? -1) >= 1 && (row.dueInDays ?? 99) <= 1)
    .sort((a, b) => (a.dueInDays ?? 0) - (b.dueInDays ?? 0));
  if (dueSoon.length > 0) {
    const top = dueSoon[0];
    signals.push({
      intent: "revisao_vencendo",
      fingerprint: `revisao_vencendo|${slug(top.topic ?? top.discipline ?? "fila")}|${dueSoon.length}|${top.dueInDays}`,
      strength: 0.5,
      fact: top.topic
        ? `${top.topic} vence amanhã (${plural(dueSoon.length, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
        : `${plural(dueSoon.length, "revisão vence", "revisões vencem")} amanhã.`,
      action: {
        route: top.topicId ? `/revisions?topicId=${top.topicId}` : "/revisions",
        label: "Revisar agora",
      },
      topic: top.topic,
      discipline: top.discipline,
      topicId: top.topicId,
    });
  }

  // Prova próxima.
  if (d.daysToExam != null && d.daysToExam >= 0 && d.daysToExam <= 60) {
    const weak = [...(d.weakDisciplines ?? [])].sort(
      (a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100),
    )[0];
    signals.push({
      intent: "prova_proxima",
      fingerprint: `prova_proxima|${d.daysToExam}|${slug(weak?.name ?? "")}`,
      strength: d.daysToExam <= 7 ? 0.95 : d.daysToExam <= 30 ? 0.75 : 0.55,
      fact: weak
        ? `Faltam ${plural(d.daysToExam, "dia", "dias")} para a prova. ${weak.name} é o ponto mais fraco, com ${weak.accuracy}% de acerto.`
        : `Faltam ${plural(d.daysToExam, "dia", "dias")} para a prova.`,
      action: { route: "/revisions", label: "Revisar o vencido" },
      discipline: weak?.name,
    });
  }

  // Padrão de erros recente por tópico (contagem real agrupada).
  const pattern = [...(d.errorPattern ?? d.recentErrors ?? [])]
    .filter((row) => (row.count ?? 0) >= 2 && (row.topic || row.discipline))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  if (pattern) {
    const place = pattern.topic ?? pattern.discipline!;
    const topicId = (pattern as { topicId?: number }).topicId;
    signals.push({
      intent: "erro_recorrente",
      fingerprint: `erro_recorrente|${slug(place)}|${pattern.count}`,
      strength: Math.min(0.9, 0.45 + (pattern.count ?? 0) / 12),
      fact: `${place} de novo: ${plural(pattern.count ?? 0, "erro", "erros")} recentes no mesmo ponto.`,
      action: {
        route: topicId
          ? `/question-session?topicId=${topicId}&topicName=${encodeURIComponent(place)}`
          : "/question-errors",
        label: "Treinar esse tópico",
      },
      topic: pattern.topic,
      discipline: pattern.discipline,
      topicId,
    });
  }

  // Re-teste do caderno de erros vencido: cobrar o mesmo erro, com ação.
  const retest = d.errorRetests;
  if (retest && retest.due > 0) {
    const place = retest.topic ?? retest.discipline;
    signals.push({
      intent: "erro_reteste",
      fingerprint: `erro_reteste|${slug(place ?? "caderno")}|${retest.due}|${retest.errorId ?? ""}`,
      strength: Math.min(0.9, 0.55 + retest.due / 20 + (retest.overdueDays ?? 0) / 60),
      fact: place
        ? `${plural(retest.due, "re-teste de erro vencido", "re-testes de erro vencidos")}, o mais antigo é de ${place}. Refaça essa questão e marque se acertou.`
        : `${plural(retest.due, "re-teste de erro vencido", "re-testes de erro vencidos")} no caderno. Refaça o mais antigo e marque se acertou.`,
      action: {
        route: retest.errorId
          ? `/question-errors?errorId=${retest.errorId}`
          : "/question-errors",
        label: "Refazer o erro",
      },
      topic: retest.topic,
      discipline: retest.discipline,
      topicId: retest.topicId,
    });
  }

  // Sequência em risco: tem sequência viva e ainda não estudou hoje.
  const streak = d.streak;
  if (streak && streak.current >= 3 && !streak.studiedToday) {
    signals.push({
      intent: "sequencia_risco",
      fingerprint: `sequencia_risco|${streak.current}`,
      strength: Math.min(0.85, 0.5 + streak.current / 40),
      fact: `Sua sequência está em ${plural(streak.current, "dia", "dias")} e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.`,
      action: { route: "/revisions", label: "Manter a sequência" },
    });
  }

  // Dias parado.
  if ((d.daysWithoutStudy ?? 0) > 0) {
    const where =
      d.todayRevisions?.[0]?.topic ?? d.recentErrors?.[0]?.topic;
    signals.push({
      intent: "dias_parado",
      fingerprint: `dias_parado|${d.daysWithoutStudy}|${slug(where ?? "")}`,
      strength: Math.min(0.9, 0.4 + (d.daysWithoutStudy ?? 0) / 14),
      fact: where
        ? `Fora há ${plural(d.daysWithoutStudy!, "dia", "dias")} e ${where} segue esperando.`
        : `Fora há ${plural(d.daysWithoutStudy!, "dia", "dias")}. Uma revisão curta hoje já recoloca o ritmo.`,
      action: { route: "/revisions", label: "Voltar com uma revisão" },
      topic: where,
    });
  }


  // Simulado abaixo da meta/corte, ou bloco fraco dentro dele.
  if (mentorMockSignalApplies(d)) {
    const mock = d.mockExam!;
    const below = mock.cutoffPct != null && mock.scorePct < mock.cutoffPct;
    signals.push({
      intent: "simulado",
      fingerprint: `simulado|${mock.date ?? ""}|${mock.scorePct}|${mock.cutoffPct ?? ""}|${slug(mock.weakestDiscipline ?? "")}`,
      strength: below
        ? Math.min(0.92, 0.65 + (mock.cutoffPct! - mock.scorePct) / 60)
        : 0.6,
      fact: below
        ? `Último simulado em ${mock.scorePct}%, abaixo da meta de ${mock.cutoffPct}%.${mock.weakestDiscipline ? ` ${mock.weakestDiscipline} foi o bloco mais fraco.` : ""}`
        : `${mock.weakestDiscipline} foi o bloco mais fraco do último simulado, com ${mock.weakestAccuracy}% de acerto.`,
      action: { route: "/mock-exams", label: "Abrir simulados" },
      discipline: mock.weakestDiscipline,
    });
  }

  // Discursiva sem treino recente, ou nota em queda.
  if (mentorEssaySignalApplies(d)) {
    const essay = d.essayTraining!;
    const falling = essay.trendDelta != null && essay.trendDelta <= -0.5;
    signals.push({
      intent: "discursiva",
      fingerprint: `discursiva|${essay.count}|${essay.daysSinceLast ?? ""}|${essay.trendDelta ?? ""}|${slug(essay.weakestCriterion ?? "")}`,
      strength: falling ? 0.68 : 0.58,
      fact: falling
        ? `A nota da discursiva caiu na última correção.${essay.weakestCriterion ? ` ${essay.weakestCriterion} é o critério mais fraco.` : ""}`
        : essay.count === 0
          ? "Nenhuma discursiva treinada ainda e ela está no seu caminho."
          : `Faz ${plural(essay.daysSinceLast ?? 0, "dia", "dias")} sem discursiva.`,
      action: { route: "/question-session", label: "Treinar discursiva" },
      topic: essay.weakestCriterion,
    });
  }

  // Cobertura do edital baixa com a prova perto.
  if (mentorEditalSignalApplies(d)) {
    const edital = d.editalCoverage!;
    const where = edital.emptyBlock ?? edital.topPriority;
    signals.push({
      intent: "edital_cobertura",
      fingerprint: `edital_cobertura|${edital.coveragePercent}|${d.daysToExam}|${slug(where ?? "")}`,
      strength:
        (d.daysToExam ?? 60) <= 14
          ? 0.9
          : (d.daysToExam ?? 60) <= 30
            ? 0.78
            : 0.62,
      fact: `Cobertura do edital em ${edital.coveragePercent}% a ${plural(d.daysToExam!, "dia", "dias")} da prova.${where ? ` Comece por ${where}.` : ""}`,
      action: { route: "/edital", label: "Abrir o edital" },
      discipline: where,
    });
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

export interface MentorDeliveredFact {
  fingerprint: string;
  at: number;
}

/** Mesmo fato já entregue dentro da janela? Mudou o valor = fingerprint novo. */
export function mentorFactIsNovel(
  fingerprint: string,
  history: MentorDeliveredFact[],
  now: number,
  windowMs: number = MENTOR_NOVELTY_WINDOW_MS,
): boolean {
  return !(history ?? []).some(
    (row) =>
      row?.fingerprint === fingerprint &&
      Number.isFinite(row.at) &&
      // deliveredAt pode estar levemente no futuro (relógio do aparelho).
      now - row.at > -windowMs &&
      now - row.at < windowMs,
  );
}

export type MentorFreshDecision =
  | { action: "deliver"; reason: "motivo_vivo"; signal: MentorSignalV2 }
  | { action: "skip"; reason: "motivo_morto" | "sem_novidade_fato" }
  | {
      action: "swap";
      reason: "sinal_mais_forte";
      signal: MentorSignalV2;
      fromIntent: MentorIntent;
    };

/**
 * Decisão fresca na entrega: reavalia o motivo com a fotografia de AGORA.
 * - motivo morreu (aluno já estudou/revisou) → cala, com motivo;
 * - mesmo fato já entregue na janela → cala por novidade;
 * - sinal bem mais forte surgiu → troca o recado pelo fato novo.
 * Follow-up explícito do aluno nunca passa por aqui.
 */
export function revalidateMentorRecado(input: {
  intent: MentorIntent;
  fingerprint?: string | null;
  data: MentorPolicyData;
  history?: MentorDeliveredFact[];
  now: number;
}): MentorFreshDecision {
  const signals = buildMentorSignalsV2(input.data);
  const current = signals.find((signal) => signal.intent === input.intent);
  if (!current) return { action: "skip", reason: "motivo_morto" };

  const fingerprint = input.fingerprint ?? current.fingerprint;
  if (
    fingerprint === current.fingerprint &&
    !mentorFactIsNovel(current.fingerprint, input.history ?? [], input.now)
  ) {
    return { action: "skip", reason: "sem_novidade_fato" };
  }

  const strongest = signals[0];
  if (
    strongest &&
    strongest.intent !== input.intent &&
    strongest.strength >= current.strength + 0.25 &&
    mentorFactIsNovel(strongest.fingerprint, input.history ?? [], input.now)
  ) {
    return {
      action: "swap",
      reason: "sinal_mais_forte",
      signal: strongest,
      fromIntent: input.intent,
    };
  }

  return { action: "deliver", reason: "motivo_vivo", signal: current };
}

// ─── Feedback → aprendizado determinístico ──────────────────────────────────

export type MentorFeedbackType =
  | "opened"
  | "ignored"
  | "snoozed"
  | "dismissed"
  | "accepted"
  | "thumbs_up"
  | "thumbs_down";

export interface MentorFeedbackEvent {
  type: MentorFeedbackType;
  at: string;
  messageId?: number | null;
  intent?: string | null;
  /** Hora local do evento (0-23), para aprender horário preferido. */
  hour?: number | null;
}

export interface MentorLearnedPreferences {
  /** Ajuste ao teto automático: -1, 0 ou +1. Nunca zera sozinho. */
  capDelta: number;
  /** Hora local preferida aprendida (aberturas), ou null. */
  preferredHour: number | null;
  /** Tom: direto depois de 👎 repetido; acolhedor depois de 👍 repetido. */
  tone: "direto" | "padrao" | "acolhedor";
  counts: Record<MentorFeedbackType, number>;
  /** Explicação auditável, em português, do que foi aprendido. */
  explanations: string[];
}

const FEEDBACK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function learnMentorPreferences(
  events: MentorFeedbackEvent[],
  now: number = Date.now(),
): MentorLearnedPreferences {
  const recent = (events ?? []).filter((event) => {
    const at = Date.parse(event?.at ?? "");
    return Number.isFinite(at) && now - at >= 0 && now - at <= FEEDBACK_WINDOW_MS;
  });
  const counts: Record<MentorFeedbackType, number> = {
    opened: 0,
    ignored: 0,
    snoozed: 0,
    dismissed: 0,
    accepted: 0,
    thumbs_up: 0,
    thumbs_down: 0,
  };
  for (const event of recent) {
    if (event.type in counts) counts[event.type] += 1;
  }

  const explanations: string[] = [];
  let capDelta = 0;
  // 1-2 ignores não mudam nada: só padrão repetido ajusta, e no máximo -1.
  if (counts.ignored + counts.dismissed >= 3) {
    capDelta -= 1;
    explanations.push(
      `${counts.ignored + counts.dismissed} recados ignorados/dispensados em 30 dias: teto diário reduzido em 1 (mínimo 1, pausa continua sua).`,
    );
  }
  if (counts.thumbs_down >= 2) {
    if (capDelta > -1) capDelta -= 1;
    explanations.push(
      `${counts.thumbs_down} 👎 em recados: menos recados e tom mais direto.`,
    );
  }
  if (
    counts.accepted + counts.thumbs_up >= 4 &&
    counts.ignored + counts.dismissed + counts.thumbs_down === 0
  ) {
    capDelta = Math.min(1, capDelta + 1);
    explanations.push(
      "Recados bem recebidos (abertos/aceitos/👍) sem rejeição: teto diário +1.",
    );
  }

  const openHours = recent
    .filter(
      (event) =>
        (event.type === "opened" || event.type === "accepted") &&
        event.hour != null &&
        event.hour >= 0 &&
        event.hour <= 23,
    )
    .map((event) => Math.round(event.hour!))
    .sort((a, b) => a - b);
  let preferredHour: number | null = null;
  if (openHours.length >= 3) {
    preferredHour = openHours[Math.floor(openHours.length / 2)];
    explanations.push(
      `Você costuma abrir os recados por volta das ${preferredHour}h: horários futuros puxam para perto disso.`,
    );
  }
  if (counts.snoozed >= 2 && preferredHour != null) {
    preferredHour = Math.min(21, preferredHour + 2);
    explanations.push("Adiamentos repetidos: recados empurrados 2h para depois.");
  }

  const tone: MentorLearnedPreferences["tone"] =
    counts.thumbs_down >= 2
      ? "direto"
      : counts.thumbs_up >= 3
        ? "acolhedor"
        : "padrao";
  if (tone === "acolhedor")
    explanations.push("👍 repetidos: tom mais acolhedor nos recados.");

  return { capDelta, preferredHour, tone, counts, explanations };
}

/** Teto efetivo: aprendizado ajusta, mas nunca zera (pausa é do dono). */
export function mentorEffectiveDailyCap(
  baseCap: number,
  learned: MentorLearnedPreferences,
): number {
  if (baseCap <= 0) return baseCap;
  return Math.max(1, baseCap + learned.capDelta);
}

/** Sanitiza eventos vindos de settings (merge/import não pode quebrar o motor). */
export function sanitizeMentorFeedbackEvents(
  value: unknown,
): MentorFeedbackEvent[] {
  if (!Array.isArray(value)) return [];
  const types = new Set<string>([
    "opened",
    "ignored",
    "snoozed",
    "dismissed",
    "accepted",
    "thumbs_up",
    "thumbs_down",
  ]);
  return value
    .filter(
      (event: any) =>
        event && types.has(event.type) && Number.isFinite(Date.parse(event.at)),
    )
    .map((event: any) => ({
      type: event.type,
      at: String(event.at),
      messageId: event.messageId ?? null,
      intent: event.intent ?? null,
      hour: event.hour ?? null,
    }))
    .slice(-100);
}

/** Dias entre dois dias locais YYYY-MM-DD (b - a). */
export function mentorDayDiff(a: string, b: string): number {
  const diff =
    (Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000;
  return Number.isFinite(diff) ? Math.round(diff) : 0;
}

/**
 * Fila de revisões com atraso/vencimento por tópico, a partir das linhas
 * cruas (mesma conta no servidor e no celular).
 */
export function buildMentorRevisionQueue(input: {
  revisions: Array<{
    topicId?: number | null;
    scheduledDate?: string | null;
    completed?: boolean | null;
    ignored?: boolean | null;
  }>;
  topics?: Array<{ id: number; name?: string | null; disciplineId?: number | null }>;
  disciplines?: Array<{ id?: number; name?: string | null }>;
  today: string;
}): NonNullable<MentorPolicyData["revisionQueue"]> {
  const rows = (input.revisions ?? [])
    .filter(
      (row) =>
        row &&
        !row.completed &&
        !row.ignored &&
        row.scheduledDate &&
        mentorDayDiff(input.today, String(row.scheduledDate)) <= 1,
    )
    .map((row) => {
      const topic = (input.topics ?? []).find((t) => t.id === row.topicId);
      const discipline = (input.disciplines ?? []).find(
        (d) => d.id != null && d.id === topic?.disciplineId,
      );
      const dueInDays = mentorDayDiff(input.today, String(row.scheduledDate));
      return {
        topic: topic?.name ?? undefined,
        discipline: discipline?.name ?? undefined,
        topicId: row.topicId ?? undefined,
        overdueDays: Math.max(0, -dueInDays),
        dueInDays,
      };
    })
    .sort((a, b) => (a.dueInDays ?? 0) - (b.dueInDays ?? 0));
  return rows.slice(0, 30);
}

/** Erros agrupados por tópico com contagem real (padrão, não lista solta). */
export function buildMentorErrorPattern(input: {
  errors: Array<{
    topicId?: number | null;
    disciplineId?: number | null;
    topicName?: string | null;
    disciplineName?: string | null;
  }>;
  topics?: Array<{ id: number; name?: string | null; disciplineId?: number | null }>;
  disciplines?: Array<{ id?: number; name?: string | null }>;
}): NonNullable<MentorPolicyData["errorPattern"]> {
  const byKey = new Map<
    string,
    { topic?: string; discipline?: string; topicId?: number; count: number; total: number }
  >();
  for (const error of input.errors ?? []) {
    const topic = (input.topics ?? []).find((t) => t.id === error?.topicId);
    const discipline = (input.disciplines ?? []).find(
      (d) => d.id != null && d.id === (topic?.disciplineId ?? error?.disciplineId),
    );
    const topicName = topic?.name ?? error?.topicName ?? undefined;
    const disciplineName = discipline?.name ?? error?.disciplineName ?? undefined;
    const key = topicName ?? disciplineName;
    if (!key) continue;
    const row = byKey.get(key) ?? {
      topic: topicName,
      discipline: disciplineName,
      topicId: error?.topicId ?? undefined,
      count: 0,
      total: 0,
    };
    row.count += 1;
    row.total += 1;
    byKey.set(key, row);
  }
  return [...byKey.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}
