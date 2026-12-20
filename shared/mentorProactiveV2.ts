/**
 * Mentor proativo v2: sinais ricos, novidade por fato estável, decisão
 * fresca na entrega e aprendizado por feedback — determinístico e auditável.
 *
 * Nada aqui lê storage, rede ou IA: recebe a fotografia (`MentorPolicyData`)
 * que servidor e celular já montam igual, e devolve decisão com motivo.
 * Regra de ouro continua valendo: sem dado real, sem recado.
 *
 * Novidade (v2.1): o fingerprint NÃO carrega relógio nem valor cru. Ele é
 * `intent|assunto|faixa-de-severidade`. O mesmo fato amanhã (prova um dia
 * mais perto, revisão um dia mais vencida, sequência um dia maior) continua
 * o mesmo fato e respeita o cooldown de 72h por intent+assunto. Só libera
 * antes disso mudança material: assunto novo, faixa pior ou salto de valor.
 */
import {
  mentorEditalSignalApplies,
  mentorEssaySignalApplies,
  mentorMockSignalApplies,
  type MentorPolicyData,
} from "./mentorPolicy";
import {
  MENTOR_INTENTS,
  mentorIntentLabel,
  type MentorIntent,
} from "./mentorWeek";
import { addLocalDays } from "./localDay";

/** Cooldown do mesmo fato (intent+assunto) sem mudança material: 72h. */
export const MENTOR_FACT_COOLDOWN_MS = 72 * 60 * 60 * 1000;
/**
 * Compatibilidade: era a janela de novidade de 48h sobre o fingerprint com
 * relógio. Agora vale o cooldown estável de 72h; quem importava a constante
 * (snapshot nativo) herda a janela nova sem mudar código.
 */
export const MENTOR_NOVELTY_WINDOW_MS = MENTOR_FACT_COOLDOWN_MS;
/** Recado nativo pré-gerado expira: aparelho desligado além disso não recebe aviso vencido. */
export const MENTOR_RECADO_VALIDITY_MS = 6 * 60 * 60 * 1000;
/** Ignore só conta depois disto sem abertura/reação. */
export const MENTOR_IGNORE_AFTER_MS = 24 * 60 * 60 * 1000;
/** Margem mínima de força para trocar o recado agendado por outro sinal. */
export const MENTOR_SWAP_MARGIN = 0.25;
/**
 * Margem para trocar PARA revisao_vencida. Ela é quase sempre o sinal mais
 * forte; sem margem maior, ela rouba todo slot e os outros intents nunca
 * falam. Só entra por swap com vantagem material de verdade.
 */
export const MENTOR_SWAP_MARGIN_REVISAO_VENCIDA = 0.4;
/** dias_parado só a partir de 2 dias: 1 dia é rotina, não abandono. */
export const MENTOR_DIAS_PARADO_MIN = 2;
/** prova_proxima só dentro de 60 dias: a 300 dias não é "próxima". */
export const MENTOR_PROVA_PROXIMA_MAX_DAYS = 60;
/** erro_recorrente exige repetição de verdade: pelo menos 2 erros. */
export const MENTOR_ERRO_RECORRENTE_MIN = 2;
/** Teto do cooldown aprendido por ignores repetidos do mesmo intent. */
export const MENTOR_IGNORE_COOLDOWN_MAX_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * Orçamento compartilhado do caminho fechado (worker + fila agendada + JS):
 * constantes únicas daqui; snapshot nativo importa e o Java espelha os
 * mesmos valores (paridade travada em teste que lê o fonte Java).
 */
/** Worker periódico acorda neste período. */
export const MENTOR_WORKER_PERIOD_MS = 30 * 60 * 1000;
/** Espaçamento mínimo entre notificações do worker periódico. */
export const MENTOR_WORKER_MIN_GAP_MS = 4 * 60 * 60 * 1000;
/** Espaçamento mínimo do recado agendado contra a última entrega. */
export const MENTOR_SCHEDULED_MIN_GAP_MS = 30 * 60 * 1000;
/** Snapshot mais velho que isto não autoriza fato novo do worker. */
export const MENTOR_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type MentorSeverityBand = "baixa" | "media" | "alta" | "critica";

export const MENTOR_SEVERITY_BAND_RANK: Record<MentorSeverityBand, number> = {
  baixa: 0,
  media: 1,
  alta: 2,
  critica: 3,
};

export interface MentorProactiveAction {
  route: string;
  label: string;
}

/**
 * Entrada do núcleo. Estende a fotografia com campos OPCIONAIS que os
 * chamadores podem passar quando tiverem; sem eles, os sinais novos usam o
 * que a fotografia já traz (`minutesByDiscipline`, `weakDisciplines`,
 * `essays`, `daysToExam`) e calam quando o dado não sustenta o fato.
 */
export interface MentorProactiveV2Data extends MentorPolicyData {
  /** Minutos por matéria; `accuracy` por linha dispensa o cruzamento. */
  minutesByDiscipline?: Array<{
    name: string;
    minutes: number;
    accuracy?: number;
  }>;
  /** Tempo por matéria com acerto na mesma linha (sinal tempo_materia). */
  disciplineTime?: Array<{
    name: string;
    minutes: number;
    accuracy?: number;
    questionsResolved?: number;
  }>;
  /** Redação com recência (sinal redacao); sem isto vale `essays`. */
  redacaoTraining?: {
    count: number;
    daysSinceLast?: number;
    lastScore?: number;
    weakestCriterion?: string;
  };
}

export interface MentorSignalV2 {
  intent: MentorIntent;
  /** intent|assunto|faixa — estável entre dias, sem relógio nem valor cru. */
  fingerprint: string;
  /** Assunto estável (slug): tópico, disciplina ou o próprio tema. */
  subject: string;
  /** Faixa de severidade; piorar de faixa é mudança material. */
  severityBand: MentorSeverityBand;
  /** Valor cru atual (contagem/dias/%), só para detectar salto material. */
  value?: number;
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

/** Fingerprint estável: intent + assunto + faixa. Nunca relógio/valor cru. */
export function mentorStableFingerprint(
  intent: MentorIntent | string,
  subject: string,
  severityBand: MentorSeverityBand,
): string {
  return `${intent}|${slug(subject) || "geral"}|${severityBand}`;
}

/** Chave de cooldown: o mesmo assunto do mesmo intent esfria junto. */
export function mentorCooldownKey(
  intent: MentorIntent | string,
  subject: string,
): string {
  return `${intent}|${slug(subject) || "geral"}`;
}

export interface MentorParsedFingerprint {
  intent: string;
  subject: string;
  severityBand: MentorSeverityBand | null;
  /** true quando veio do formato antigo, com relógio/valor no fingerprint. */
  legacy: boolean;
}

const BANDS = new Set<string>(["baixa", "media", "alta", "critica"]);

/**
 * Lê fingerprint novo e antigo. O formato antigo embutia dias/contagens;
 * mesmo assim dá para recuperar intent+assunto, então o histórico já
 * entregue continua contando para o cooldown depois da virada de formato.
 */
export function parseMentorFingerprint(
  fingerprint: string,
): MentorParsedFingerprint {
  const parts = String(fingerprint ?? "").split("|");
  const intent = parts[0] ?? "";
  if (parts.length === 3 && BANDS.has(parts[2])) {
    return {
      intent,
      subject: parts[1] || "geral",
      severityBand: parts[2] as MentorSeverityBand,
      legacy: false,
    };
  }
  // Formato antigo: a posição do assunto variava por intent.
  let subject = "";
  switch (intent) {
    case "prova_proxima":
      subject = parts[2] ?? "";
      break;
    case "dias_parado":
      subject = parts[2] ?? "";
      break;
    case "sequencia_risco":
      subject = "sequencia";
      break;
    case "simulado":
      subject = parts[4] ?? "";
      break;
    case "discursiva":
      subject = parts[4] ?? "";
      break;
    case "edital_cobertura":
      subject = parts[3] ?? "";
      break;
    case "redacao":
      // Legado nativo era redacao|contagem|examDay: contagem não é assunto.
      subject = "redacao";
      break;
    default:
      subject = parts[1] ?? "";
  }
  const fallback: Record<string, string> = {
    prova_proxima: "prova",
    dias_parado: "ritmo",
    simulado: "simulado",
    discursiva: "discursiva",
    edital_cobertura: "edital",
    revisao_vencida: "fila",
    revisao_vencendo: "fila",
    erro_reteste: "caderno",
    redacao: "redacao",
    tempo_materia: "tempo",
  };
  return {
    intent,
    subject: subject || fallback[intent] || "geral",
    severityBand: null,
    legacy: true,
  };
}

/** Referência mínima a um fato, para comparar novidade/mudança material. */
export interface MentorFactRef {
  intent?: string;
  subject?: string;
  severityBand?: MentorSeverityBand | null;
  value?: number;
  fingerprint?: string;
}

function resolveFactRef(ref: MentorFactRef): {
  intent: string;
  subject: string;
  severityBand: MentorSeverityBand | null;
  value?: number;
} {
  const parsed = ref.fingerprint
    ? parseMentorFingerprint(ref.fingerprint)
    : null;
  return {
    intent: ref.intent ?? parsed?.intent ?? "",
    subject: slug(ref.subject ?? parsed?.subject ?? "") || "geral",
    severityBand: ref.severityBand ?? parsed?.severityBand ?? null,
    value: ref.value,
  };
}

/** Salto de valor: pelo menos 2 unidades e 50% sobre o valor anterior. */
export function mentorValueJumped(
  previous: number | undefined,
  next: number | undefined,
): boolean {
  if (previous == null || next == null) return false;
  if (!Number.isFinite(previous) || !Number.isFinite(next)) return false;
  const diff = Math.abs(next - previous);
  return diff >= 2 && diff >= 0.5 * Math.max(1, Math.abs(previous));
}

/**
 * Mudança material entre dois fatos: intent ou assunto mudou, faixa mudou
 * ou o valor saltou. Passagem de relógio sozinha (um dia a mais/menos, uma
 * unidade a mais) NÃO é material.
 */
export function isMentorMaterialChange(
  previous: MentorFactRef,
  next: MentorFactRef,
): boolean {
  const a = resolveFactRef(previous);
  const b = resolveFactRef(next);
  if (a.intent !== b.intent) return true;
  if (a.subject !== b.subject) return true;
  if (
    a.severityBand != null &&
    b.severityBand != null &&
    a.severityBand !== b.severityBand
  )
    return true;
  return mentorValueJumped(a.value, b.value);
}

/** Intents em que o valor CAIR é piorar (dias até a prova, cobertura). */
const DECREASING_VALUE_INTENTS = new Set(["prova_proxima", "edital_cobertura"]);

/**
 * Mudança material que PIORA o fato — é esta que fura o cooldown. Faixa que
 * melhora não fura: senão um valor oscilando na fronteira da faixa geraria
 * recado novo todo dia.
 */
export function isMentorMaterialWorsening(
  previous: MentorFactRef,
  next: MentorFactRef,
): boolean {
  const a = resolveFactRef(previous);
  const b = resolveFactRef(next);
  if (a.intent !== b.intent || a.subject !== b.subject) return true;
  // dias_parado piora só pelo relógio: 2 -> 4 dias dentro do cooldown é a
  // mesma ausência envelhecendo, não fato novo. Sem furo por faixa/valor;
  // o cooldown de 72h libera sozinho quando a ausência persiste.
  if (b.intent === "dias_parado") return false;
  if (
    a.severityBand != null &&
    b.severityBand != null &&
    MENTOR_SEVERITY_BAND_RANK[b.severityBand] >
      MENTOR_SEVERITY_BAND_RANK[a.severityBand]
  )
    return true;
  if (!mentorValueJumped(a.value, b.value)) return false;
  return DECREASING_VALUE_INTENTS.has(b.intent)
    ? b.value! < a.value!
    : b.value! > a.value!;
}

// ─── Condições de disparo (fonte única; outros módulos devem adotar) ───────

export function mentorDiasParadoApplies(data: MentorPolicyData = {}): boolean {
  return (data.daysWithoutStudy ?? 0) >= MENTOR_DIAS_PARADO_MIN;
}

export function mentorProvaProximaApplies(
  data: MentorPolicyData = {},
): boolean {
  return (
    data.daysToExam != null &&
    data.daysToExam >= 0 &&
    data.daysToExam <= MENTOR_PROVA_PROXIMA_MAX_DAYS
  );
}

export function mentorErroRecorrenteApplies(
  data: MentorPolicyData = {},
): boolean {
  return [...(data.errorPattern ?? []), ...(data.recentErrors ?? [])].some(
    (row) =>
      (row.count ?? 0) >= MENTOR_ERRO_RECORRENTE_MIN &&
      Boolean(row.topic || row.discipline),
  );
}

function bandByThresholds(
  value: number,
  thresholds: Array<[number, MentorSeverityBand]>,
  fallback: MentorSeverityBand = "baixa",
): MentorSeverityBand {
  for (const [min, band] of thresholds) {
    if (value >= min) return band;
  }
  return fallback;
}

/**
 * Faixa de severidade por intent: fonte única do fingerprint estável.
 * O snapshot nativo (TS) importa daqui e o Java espelha os limiares;
 * faixa diferente entre JS e nativo quebraria a novidade compartilhada.
 */
export function mentorRevisaoVencidaBand(
  pending: number,
  overdueDays: number,
): MentorSeverityBand {
  return pending >= 10 || overdueDays >= 14
    ? "critica"
    : pending >= 5 || overdueDays >= 7
      ? "alta"
      : pending >= 2 || overdueDays >= 3
        ? "media"
        : "baixa";
}

export function mentorRevisaoVencendoBand(count: number): MentorSeverityBand {
  return bandByThresholds(count, [
    [5, "alta"],
    [2, "media"],
  ]);
}

export function mentorProvaProximaBand(days: number): MentorSeverityBand {
  return days <= 7
    ? "critica"
    : days <= 14
      ? "alta"
      : days <= 30
        ? "media"
        : "baixa";
}

export function mentorErroRecorrenteBand(count: number): MentorSeverityBand {
  return bandByThresholds(count, [
    [6, "critica"],
    [4, "alta"],
    [3, "media"],
  ]);
}

export function mentorErroRetesteBand(
  due: number,
  overdueDays: number,
): MentorSeverityBand {
  return due >= 8 || overdueDays >= 14
    ? "critica"
    : due >= 4 || overdueDays >= 7
      ? "alta"
      : due >= 2
        ? "media"
        : "baixa";
}

export function mentorSequenciaRiscoBand(current: number): MentorSeverityBand {
  return bandByThresholds(current, [
    [30, "alta"],
    [14, "media"],
  ]);
}

export function mentorDiasParadoBand(days: number): MentorSeverityBand {
  return bandByThresholds(days, [
    [14, "critica"],
    [7, "alta"],
    [4, "media"],
  ]);
}

export function mentorTempoMateriaBand(accuracy: number): MentorSeverityBand {
  return accuracy <= 40 ? "alta" : accuracy <= 50 ? "media" : "baixa";
}

export function mentorSimuladoBand(input: {
  below: boolean;
  gap: number;
  weakestAccuracy?: number | null;
}): MentorSeverityBand {
  return input.below
    ? bandByThresholds(input.gap, [
        [20, "critica"],
        [10, "alta"],
        [0.01, "media"],
      ])
    : (input.weakestAccuracy ?? 100) <= 35
      ? "alta"
      : "media";
}

export function mentorDiscursivaBand(input: {
  falling: boolean;
  count: number;
  daysSinceLast?: number | null;
}): MentorSeverityBand {
  return input.falling
    ? "alta"
    : input.count === 0
      ? "media"
      : bandByThresholds(input.daysSinceLast ?? 0, [
          [30, "alta"],
          [14, "media"],
        ]);
}

export function mentorRedacaoBand(daysToExam: number): MentorSeverityBand {
  return daysToExam <= 14 ? "alta" : daysToExam <= 30 ? "media" : "baixa";
}

export function mentorEditalCoberturaBand(
  coveragePercent: number,
): MentorSeverityBand {
  return coveragePercent < 25
    ? "critica"
    : coveragePercent < 40
      ? "alta"
      : "media";
}

function signal(
  base: Omit<MentorSignalV2, "fingerprint" | "subject"> & {
    subjectRaw?: string;
  },
): MentorSignalV2 {
  const subject =
    slug(base.subjectRaw ?? base.topic ?? base.discipline ?? "") || "geral";
  const { subjectRaw: _ignored, ...rest } = base;
  return {
    ...rest,
    subject,
    fingerprint: mentorStableFingerprint(
      base.intent,
      subject,
      base.severityBand,
    ),
  };
}

/**
 * Sinais v2 a partir da fotografia. Cada sinal carrega o fato, a força e a
 * ação de um toque. Ordem = prioridade (mais forte primeiro).
 */
export function buildMentorSignalsV2(
  data: MentorProactiveV2Data = {},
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
    signals.push(
      signal({
        intent: "revisao_vencida",
        subjectRaw: topic ?? discipline ?? "fila",
        severityBand: mentorRevisaoVencidaBand(pending, overdueDays),
        value: pending,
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
      }),
    );
  }

  // Revisão vencendo (curva de esquecimento): vence amanhã, ainda não venceu.
  const dueSoon = [...(d.revisionQueue ?? [])]
    .filter((row) => (row.dueInDays ?? -1) >= 1 && (row.dueInDays ?? 99) <= 1)
    .sort((a, b) => (a.dueInDays ?? 0) - (b.dueInDays ?? 0));
  if (dueSoon.length > 0) {
    const top = dueSoon[0];
    signals.push(
      signal({
        intent: "revisao_vencendo",
        subjectRaw: top.topic ?? top.discipline ?? "fila",
        severityBand: mentorRevisaoVencendoBand(dueSoon.length),
        value: dueSoon.length,
        strength: 0.5,
        fact: top.topic
          ? `${top.topic} vence amanhã (${plural(dueSoon.length, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
          : `${plural(dueSoon.length, "revisão vence", "revisões vencem")} amanhã.`,
        action: {
          route: top.topicId
            ? `/revisions?topicId=${top.topicId}`
            : "/revisions",
          label: "Revisar agora",
        },
        topic: top.topic,
        discipline: top.discipline,
        topicId: top.topicId,
      }),
    );
  }

  // Prova próxima: só dentro de 60 dias.
  if (mentorProvaProximaApplies(d)) {
    const days = d.daysToExam!;
    const weak = [...(d.weakDisciplines ?? [])].sort(
      (a, b) => (a.accuracy ?? 100) - (b.accuracy ?? 100),
    )[0];
    signals.push(
      signal({
        intent: "prova_proxima",
        subjectRaw: weak?.name ?? "prova",
        severityBand: mentorProvaProximaBand(days),
        value: days,
        strength: days <= 7 ? 0.95 : days <= 30 ? 0.75 : 0.55,
        fact: weak
          ? `Faltam ${plural(days, "dia", "dias")} para a prova. ${weak.name} é o ponto mais fraco, com ${weak.accuracy}% de acerto.`
          : `Faltam ${plural(days, "dia", "dias")} para a prova.`,
        action: { route: "/revisions", label: "Revisar o vencido" },
        discipline: weak?.name,
      }),
    );
  }

  // Padrão de erros recente por tópico: repetição de verdade (>= 2).
  const pattern = [...(d.errorPattern ?? d.recentErrors ?? [])]
    .filter(
      (row) =>
        (row.count ?? 0) >= MENTOR_ERRO_RECORRENTE_MIN &&
        (row.topic || row.discipline),
    )
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))[0];
  if (pattern) {
    const place = pattern.topic ?? pattern.discipline!;
    const topicId = (pattern as { topicId?: number }).topicId;
    signals.push(
      signal({
        intent: "erro_recorrente",
        subjectRaw: place,
        severityBand: mentorErroRecorrenteBand(pattern.count ?? 0),
        value: pattern.count ?? 0,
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
      }),
    );
  }

  // Re-teste do caderno de erros vencido: cobrar o mesmo erro, com ação.
  const retest = d.errorRetests;
  if (retest && retest.due > 0) {
    const place = retest.topic ?? retest.discipline;
    signals.push(
      signal({
        intent: "erro_reteste",
        subjectRaw: place ?? "caderno",
        severityBand: mentorErroRetesteBand(retest.due, retest.overdueDays ?? 0),
        value: retest.due,
        strength: Math.min(
          0.9,
          0.55 + retest.due / 20 + (retest.overdueDays ?? 0) / 60,
        ),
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
      }),
    );
  }

  // Sequência em risco: tem sequência viva e ainda não estudou hoje.
  const streak = d.streak;
  if (streak && streak.current >= 3 && !streak.studiedToday) {
    signals.push(
      signal({
        intent: "sequencia_risco",
        subjectRaw: "sequencia",
        severityBand: mentorSequenciaRiscoBand(streak.current),
        value: streak.current,
        strength: Math.min(0.85, 0.5 + streak.current / 40),
        fact: `Sua sequência está em ${plural(streak.current, "dia", "dias")} e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.`,
        action: { route: "/revisions", label: "Manter a sequência" },
      }),
    );
  }

  // Dias parado: só a partir de 2 dias.
  if (mentorDiasParadoApplies(d)) {
    const days = d.daysWithoutStudy!;
    const where = d.todayRevisions?.[0]?.topic ?? d.recentErrors?.[0]?.topic;
    signals.push(
      signal({
        intent: "dias_parado",
        subjectRaw: where ?? "ritmo",
        severityBand: mentorDiasParadoBand(days),
        value: days,
        strength: Math.min(0.9, 0.4 + days / 14),
        fact: where
          ? `Fora há ${plural(days, "dia", "dias")} e ${where} segue esperando.`
          : `Fora há ${plural(days, "dia", "dias")}. Uma revisão curta hoje já recoloca o ritmo.`,
        action: { route: "/revisions", label: "Voltar com uma revisão" },
        topic: where,
      }),
    );
  }

  // Tempo por matéria: muito tempo numa matéria com acerto baixo. Sem
  // acerto conhecido da matéria, não há fato — tempo sozinho não acusa nada.
  const timeRows = (d.disciplineTime ?? d.minutesByDiscipline ?? []).map(
    (row) => ({
      name: row.name,
      minutes: row.minutes,
      accuracy:
        row.accuracy ??
        (d.weakDisciplines ?? []).find(
          (weak) => slug(weak.name) === slug(row.name),
        )?.accuracy,
    }),
  );
  const timeSink = timeRows
    .filter(
      (row) =>
        row.name &&
        row.minutes >= 90 &&
        row.accuracy != null &&
        row.accuracy <= 60,
    )
    .sort((a, b) => b.minutes - a.minutes)[0];
  if (timeSink) {
    signals.push(
      signal({
        intent: "tempo_materia",
        subjectRaw: timeSink.name,
        severityBand: mentorTempoMateriaBand(timeSink.accuracy!),
        value: timeSink.minutes,
        strength: Math.min(
          0.68,
          0.48 + timeSink.minutes / 1200 + (60 - timeSink.accuracy!) / 200,
        ),
        fact: `${timeSink.name} levou ${plural(timeSink.minutes, "minuto", "minutos")} e o acerto está em ${timeSink.accuracy}%. Tempo ali não é o gargalo; revisar onde o erro se repete rende mais.`,
        action: { route: "/question-errors", label: "Revisar os erros" },
        discipline: timeSink.name,
      }),
    );
  }

  // Simulado abaixo da meta/corte, ou bloco fraco dentro dele.
  if (mentorMockSignalApplies(d)) {
    const mock = d.mockExam!;
    const below = mock.cutoffPct != null && mock.scorePct < mock.cutoffPct;
    const gap = below ? mock.cutoffPct! - mock.scorePct : 0;
    signals.push(
      signal({
        intent: "simulado",
        subjectRaw: mock.weakestDiscipline ?? "simulado",
        severityBand: mentorSimuladoBand({
          below,
          gap,
          weakestAccuracy: mock.weakestAccuracy,
        }),
        value: mock.scorePct,
        strength: below ? Math.min(0.92, 0.65 + gap / 60) : 0.6,
        fact: below
          ? `Último simulado em ${mock.scorePct}%, abaixo da meta de ${mock.cutoffPct}%.${mock.weakestDiscipline ? ` ${mock.weakestDiscipline} foi o bloco mais fraco.` : ""}`
          : `${mock.weakestDiscipline} foi o bloco mais fraco do último simulado, com ${mock.weakestAccuracy}% de acerto.`,
        action: { route: "/mock-exams", label: "Abrir simulados" },
        discipline: mock.weakestDiscipline,
      }),
    );
  }

  // Discursiva sem treino recente, ou nota em queda.
  const discursivaApplies = mentorEssaySignalApplies(d);
  if (discursivaApplies) {
    const essay = d.essayTraining!;
    const falling = essay.trendDelta != null && essay.trendDelta <= -0.5;
    signals.push(
      signal({
        intent: "discursiva",
        subjectRaw: essay.weakestCriterion ?? "discursiva",
        severityBand: mentorDiscursivaBand({
          falling,
          count: essay.count,
          daysSinceLast: essay.daysSinceLast,
        }),
        value: essay.daysSinceLast ?? essay.count,
        strength: falling ? 0.68 : 0.58,
        fact: falling
          ? `A nota da discursiva caiu na última correção.${essay.weakestCriterion ? ` ${essay.weakestCriterion} é o critério mais fraco.` : ""}`
          : essay.count === 0
            ? "Nenhuma discursiva treinada ainda e ela está no seu caminho."
            : `Faz ${plural(essay.daysSinceLast ?? 0, "dia", "dias")} sem discursiva.`,
        action: { route: "/question-session", label: "Treinar discursiva" },
        topic: essay.weakestCriterion,
      }),
    );
  }

  // Redação: já entregou alguma e a prova está perto. Não duplica a
  // discursiva: se ela já chamou, a redação espera a vez dela.
  const redacaoCount = d.redacaoTraining?.count ?? d.essays ?? 0;
  if (!discursivaApplies && redacaoCount > 0 && mentorProvaProximaApplies(d)) {
    const days = d.daysToExam!;
    const staleDays = d.redacaoTraining?.daysSinceLast;
    signals.push(
      signal({
        intent: "redacao",
        subjectRaw: d.redacaoTraining?.weakestCriterion ?? "redacao",
        severityBand: mentorRedacaoBand(days),
        value: redacaoCount,
        strength: days <= 14 ? 0.66 : days <= 30 ? 0.56 : 0.46,
        fact:
          staleDays != null && staleDays >= 14
            ? `Faz ${plural(staleDays, "dia", "dias")} sem redação e faltam ${plural(days, "dia", "dias")} para a prova. Reescrever a última ensina mais que uma nova.`
            : `${plural(redacaoCount, "redação entregue", "redações entregues")} e faltam ${plural(days, "dia", "dias")} para a prova. A reescrita da última ensina mais que uma nova.`,
        action: { route: "/question-session", label: "Reescrever a última" },
        topic: d.redacaoTraining?.weakestCriterion,
      }),
    );
  }

  // Cobertura do edital baixa com a prova perto.
  if (mentorEditalSignalApplies(d)) {
    const edital = d.editalCoverage!;
    const where = edital.emptyBlock ?? edital.topPriority;
    signals.push(
      signal({
        intent: "edital_cobertura",
        subjectRaw: where ?? "edital",
        severityBand: mentorEditalCoberturaBand(edital.coveragePercent),
        value: edital.coveragePercent,
        strength:
          (d.daysToExam ?? 60) <= 14
            ? 0.9
            : (d.daysToExam ?? 60) <= 30
              ? 0.78
              : 0.62,
        fact: `Cobertura do edital em ${edital.coveragePercent}% a ${plural(d.daysToExam!, "dia", "dias")} da prova.${where ? ` Comece por ${where}.` : ""}`,
        action: { route: "/edital", label: "Abrir o edital" },
        discipline: where,
      }),
    );
  }

  return signals.sort((a, b) => b.strength - a.strength);
}

export interface MentorDeliveredFact {
  fingerprint: string;
  at: number;
  /** Opcionais: quem grava o histórico pode passar o fato rico e ganhar
   * detecção de salto de valor; sem eles, vale o fingerprint. */
  intent?: string;
  subject?: string;
  severityBand?: MentorSeverityBand | null;
  value?: number;
}

export type MentorCooldownReason =
  | "sem_historico"
  | "cooldown"
  | "mudanca_material"
  | "cooldown_expirado";

export interface MentorCooldownDecision {
  novel: boolean;
  reason: MentorCooldownReason;
  /** Última entrega do mesmo intent+assunto, quando houve. */
  lastAt?: number;
  /** Quando o cooldown libera, quando ainda está segurando. */
  retryAt?: number;
}

/**
 * Cooldown por intent+assunto: o mesmo fato só volta depois de 72h (ou do
 * cooldown aprendido maior), salvo piora material — faixa pior ou salto de
 * valor. Assunto novo é fato novo e não herda o cooldown do anterior.
 */
export function mentorSignalCooldown(input: {
  signal: MentorFactRef & { intent: string };
  history?: MentorDeliveredFact[];
  now: number;
  cooldownMs?: number;
}): MentorCooldownDecision {
  const cooldownMs = input.cooldownMs ?? MENTOR_FACT_COOLDOWN_MS;
  const target = resolveFactRef(input.signal);
  const previous = (input.history ?? [])
    .filter((row) => row && Number.isFinite(row.at))
    .map((row) => ({ row, ref: resolveFactRef(row) }))
    .filter(
      ({ ref }) =>
        ref.intent === target.intent && ref.subject === target.subject,
    )
    .sort((a, b) => b.row.at - a.row.at)[0];
  if (!previous) return { novel: true, reason: "sem_historico" };

  const elapsed = input.now - previous.row.at;
  // deliveredAt pode estar levemente no futuro (relógio do aparelho):
  // trata como recém-entregue, não como expirado.
  if (elapsed >= cooldownMs) {
    return {
      novel: true,
      reason: "cooldown_expirado",
      lastAt: previous.row.at,
    };
  }
  if (isMentorMaterialWorsening(previous.ref, target)) {
    return {
      novel: true,
      reason: "mudanca_material",
      lastAt: previous.row.at,
    };
  }
  return {
    novel: false,
    reason: "cooldown",
    lastAt: previous.row.at,
    retryAt: previous.row.at + cooldownMs,
  };
}

/**
 * Compatibilidade da API antiga, com a semântica nova: compara
 * intent+assunto (não a string exata) dentro do cooldown de 72h, e libera
 * se a faixa piorou desde a entrega registrada.
 */
export function mentorFactIsNovel(
  fingerprint: string,
  history: MentorDeliveredFact[],
  now: number,
  windowMs: number = MENTOR_FACT_COOLDOWN_MS,
): boolean {
  const parsed = parseMentorFingerprint(fingerprint);
  return mentorSignalCooldown({
    signal: {
      intent: parsed.intent,
      subject: parsed.subject,
      severityBand: parsed.severityBand,
      fingerprint,
    },
    history,
    now,
    cooldownMs: windowMs,
  }).novel;
}

/** Margem exigida para trocar para este intent. */
export function mentorSwapMarginFor(candidateIntent: string): number {
  return candidateIntent === "revisao_vencida"
    ? MENTOR_SWAP_MARGIN_REVISAO_VENCIDA
    : MENTOR_SWAP_MARGIN;
}

/**
 * Swap só com margem material; para revisao_vencida, margem maior — ela é
 * forte demais para ganhar todo slot por pouco e famintar os outros.
 */
export function mentorSwapAllowed(
  current: Pick<MentorSignalV2, "intent" | "strength">,
  candidate: Pick<MentorSignalV2, "intent" | "strength">,
): boolean {
  if (candidate.intent === current.intent) return false;
  return (
    candidate.strength >=
    current.strength + mentorSwapMarginFor(candidate.intent)
  );
}

export interface MentorRankedSignal {
  signal: MentorSignalV2;
  /** Força + aging - penalidade de cota, para rotação entre intents. */
  score: number;
  /** Dias desde a última entrega deste intent; null = nunca entregue. */
  daysSinceIntent: number | null;
}

/**
 * Rotação com aging e cota, para quem monta o plano (mentorWeek/chamadores):
 * intent que não fala há dias ganha bônus crescente (teto +0.20) e intent
 * entregue dentro do cooldown perde 0.25 — assim revisao_vencida forte não
 * faminta tempo_materia/redacao/etc. para sempre. Determinístico.
 */
export function rankMentorSignalsWithAging(
  signals: MentorSignalV2[],
  history: MentorDeliveredFact[] = [],
  now: number = Date.now(),
): MentorRankedSignal[] {
  const lastByIntent = new Map<string, number>();
  for (const row of history ?? []) {
    if (!row || !Number.isFinite(row.at)) continue;
    const intent = resolveFactRef(row).intent;
    if (!intent) continue;
    const known = lastByIntent.get(intent);
    if (known == null || row.at > known) lastByIntent.set(intent, row.at);
  }
  return (signals ?? [])
    .map((row) => {
      const lastAt = lastByIntent.get(row.intent);
      const daysSinceIntent =
        lastAt == null ? null : Math.max(0, (now - lastAt) / 86_400_000);
      const agingBonus =
        daysSinceIntent == null
          ? 0.12
          : Math.min(0.2, Math.max(0, daysSinceIntent - 2) * 0.03);
      const quotaPenalty =
        lastAt != null && now - lastAt < MENTOR_FACT_COOLDOWN_MS ? 0.25 : 0;
      return {
        signal: row,
        score: row.strength + agingBonus - quotaPenalty,
        daysSinceIntent,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.signal.strength - a.signal.strength ||
        a.signal.intent.localeCompare(b.signal.intent),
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
 * - mesmo fato em cooldown sem piora material → cala por novidade;
 * - sinal bem mais forte surgiu → troca o recado pelo fato novo (margem
 *   maior quando o destino é revisao_vencida).
 * Follow-up explícito do aluno nunca passa por aqui.
 */
export function revalidateMentorRecado(input: {
  intent: MentorIntent;
  fingerprint?: string | null;
  data: MentorProactiveV2Data;
  history?: MentorDeliveredFact[];
  now: number;
  /** Cooldown aprendido por intent (learnMentorPreferences), quando houver. */
  cooldownMsByIntent?: Record<string, number>;
}): MentorFreshDecision {
  const signals = buildMentorSignalsV2(input.data);
  const current = signals.find((row) => row.intent === input.intent);
  if (!current) return { action: "skip", reason: "motivo_morto" };

  const cooldownFor = (intent: string) =>
    input.cooldownMsByIntent?.[intent] ?? MENTOR_FACT_COOLDOWN_MS;
  const isNovel = (row: MentorSignalV2) =>
    mentorSignalCooldown({
      signal: row,
      history: input.history ?? [],
      now: input.now,
      cooldownMs: cooldownFor(row.intent),
    }).novel;

  // Assunto mudou desde o agendamento: é fato novo, não repete o cooldown
  // do assunto antigo. Mesmo assunto: vale o cooldown de 72h.
  const scheduled = input.fingerprint
    ? parseMentorFingerprint(input.fingerprint)
    : null;
  const sameSubject =
    !scheduled ||
    (scheduled.intent === current.intent &&
      scheduled.subject === current.subject);
  if (sameSubject && !isNovel(current)) {
    return { action: "skip", reason: "sem_novidade_fato" };
  }

  const strongest = signals[0];
  if (
    strongest &&
    mentorSwapAllowed(current, strongest) &&
    isNovel(strongest)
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
  /** Tom: direto depois de avaliação negativa repetida; acolhedor depois de positiva. */
  tone: "direto" | "padrao" | "acolhedor";
  counts: Record<MentorFeedbackType, number>;
  /** Ignores líquidos por intent (rejeições menos boas recepções), 30 dias. */
  intentIgnoreCounts: Record<string, number>;
  /**
   * Cooldown aprendido por intent, só quando passa do padrão de 72h.
   * Quem decide novidade passa isto para mentorSignalCooldown/revalidate.
   */
  intentCooldownMs: Record<string, number>;
  /** Explicação auditável, em português, do que foi aprendido. */
  explanations: string[];
}

/**
 * Cooldown de um intent conforme os ignores líquidos dele: 0-1 mantém 72h;
 * daí cresce 1,5x por ignore a mais, com teto de 14 dias. Ignore aprende
 * por intent: calar um assunto não cala os outros.
 */
export function mentorIgnoreCooldownMs(netIgnores: number): number {
  const net = Math.floor(netIgnores ?? 0);
  if (net <= 1) return MENTOR_FACT_COOLDOWN_MS;
  return Math.min(
    MENTOR_IGNORE_COOLDOWN_MAX_MS,
    Math.round(MENTOR_FACT_COOLDOWN_MS * Math.pow(1.5, net - 1)),
  );
}

const FEEDBACK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function learnMentorPreferences(
  events: MentorFeedbackEvent[],
  now: number = Date.now(),
): MentorLearnedPreferences {
  const recent = (events ?? []).filter((event) => {
    const at = Date.parse(event?.at ?? "");
    return (
      Number.isFinite(at) && now - at >= 0 && now - at <= FEEDBACK_WINDOW_MS
    );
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
      `${counts.thumbs_down} avaliações negativas em recados: menos recados e tom mais direto.`,
    );
  }
  if (
    counts.accepted + counts.thumbs_up >= 4 &&
    counts.ignored + counts.dismissed + counts.thumbs_down === 0
  ) {
    capDelta = Math.min(1, capDelta + 1);
    explanations.push(
      "Recados bem recebidos (abertos/aceitos/avaliação positiva) sem rejeição: teto diário +1.",
    );
  }

  // Ignore aprende por intent: rejeição repetida do mesmo tipo alonga só o
  // cooldown dele; boa recepção do mesmo tipo abate a conta.
  const netByIntent = new Map<string, number>();
  for (const event of recent) {
    const intent = event.intent?.trim();
    if (!intent) continue;
    const delta =
      event.type === "ignored" ||
      event.type === "dismissed" ||
      event.type === "thumbs_down"
        ? 1
        : event.type === "opened" ||
            event.type === "accepted" ||
            event.type === "thumbs_up"
          ? -1
          : 0;
    if (delta !== 0)
      netByIntent.set(intent, (netByIntent.get(intent) ?? 0) + delta);
  }
  const intentIgnoreCounts: Record<string, number> = {};
  const intentCooldownMs: Record<string, number> = {};
  for (const [intent, net] of [...netByIntent.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (net <= 0) continue;
    intentIgnoreCounts[intent] = net;
    const cooldownMs = mentorIgnoreCooldownMs(net);
    if (cooldownMs > MENTOR_FACT_COOLDOWN_MS) {
      intentCooldownMs[intent] = cooldownMs;
      const days = Math.round(cooldownMs / 86_400_000);
      explanations.push(
        `Recados de ${MENTOR_INTENTS.includes(intent as MentorIntent) ? mentorIntentLabel(intent as MentorIntent) : intent} ignorados ${net} vezes em 30 dias: esse assunto só volta depois de ${plural(days, "dia", "dias")}, salvo piora material.`,
      );
    }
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
    explanations.push(
      "Adiamentos repetidos: recados empurrados 2h para depois.",
    );
  }

  const tone: MentorLearnedPreferences["tone"] =
    counts.thumbs_down >= 2
      ? "direto"
      : counts.thumbs_up >= 3
        ? "acolhedor"
        : "padrao";
  if (tone === "acolhedor")
    explanations.push(
      "Avaliações positivas repetidas: tom mais acolhedor nos recados.",
    );

  return {
    capDelta,
    preferredHour,
    tone,
    counts,
    intentIgnoreCounts,
    intentCooldownMs,
    explanations,
  };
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
  topics?: Array<{
    id: number;
    name?: string | null;
    disciplineId?: number | null;
  }>;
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
  topics?: Array<{
    id: number;
    name?: string | null;
    disciplineId?: number | null;
  }>;
  disciplines?: Array<{ id?: number; name?: string | null }>;
}): NonNullable<MentorPolicyData["errorPattern"]> {
  const byKey = new Map<
    string,
    {
      topic?: string;
      discipline?: string;
      topicId?: number;
      count: number;
      total: number;
    }
  >();
  for (const error of input.errors ?? []) {
    const topic = (input.topics ?? []).find((t) => t.id === error?.topicId);
    const discipline = (input.disciplines ?? []).find(
      (d) =>
        d.id != null && d.id === (topic?.disciplineId ?? error?.disciplineId),
    );
    const topicName = topic?.name ?? error?.topicName ?? undefined;
    const disciplineName =
      discipline?.name ?? error?.disciplineName ?? undefined;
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
  return [...byKey.values()].sort((a, b) => b.count - a.count).slice(0, 8);
}

export type MentorFadeLevel = 0 | 1 | 2;

export interface MentorIntentFade {
  intent: string;
  level: MentorFadeLevel;
  minIntervalDays: number;
  studiedLast7: number;
  studiedLast14: number;
  studiedLast21: number;
  routineBroken: boolean;
}

function fadeDaySet(studyDays: string[]): Set<string> {
  return new Set(
    (studyDays ?? []).filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day ?? "")),
  );
}

function fadeCountInWindow(
  days: Set<string>,
  today: string,
  windowDays: number,
): number {
  let count = 0;
  for (let offset = 0; offset < windowDays; offset += 1) {
    if (days.has(addLocalDays(today, -offset))) count += 1;
  }
  return count;
}

const FADE_EXEMPT_INTENTS = new Set([
  "prova_proxima",
  "edital_cobertura",
  "checkin_semanal",
]);

export function mentorIntentFade(input: {
  intent: string;
  studyDays: string[];
  today: string;
}): MentorIntentFade {
  const days = fadeDaySet(input.studyDays);
  const studiedLast7 = fadeCountInWindow(days, input.today, 7);
  const studiedLast14 = fadeCountInWindow(days, input.today, 14);
  const studiedLast21 = fadeCountInWindow(days, input.today, 21);
  const yesterday = addLocalDays(input.today, -1);
  const routineBroken =
    !days.has(input.today) && !days.has(yesterday) && studiedLast7 <= 4;
  let level: MentorFadeLevel = 0;
  if (!FADE_EXEMPT_INTENTS.has(input.intent) && !routineBroken) {
    if (studiedLast7 >= 6 && studiedLast14 >= 11 && studiedLast21 >= 16) {
      level = 2;
    } else if (studiedLast7 >= 5 && studiedLast14 >= 9) {
      level = 1;
    }
  }
  return {
    intent: input.intent,
    level,
    minIntervalDays: level === 2 ? 7 : level === 1 ? 3 : 0,
    studiedLast7,
    studiedLast14,
    studiedLast21,
    routineBroken,
  };
}

export function mentorFadeAllows(
  fade: MentorIntentFade | null | undefined,
  now: number,
  lastDeliveredAt?: number | null,
): boolean {
  if (!fade || fade.level === 0 || fade.routineBroken) return true;
  if (lastDeliveredAt == null || lastDeliveredAt <= 0) return true;
  return now - lastDeliveredAt >= fade.minIntervalDays * 86_400_000;
}

export interface MentorStudyWithoutNotificationDay {
  day: string;
  studied: boolean;
  notified: boolean;
  studiedWithoutNotification: boolean;
}

export function mentorStudyWithoutNotification(input: {
  studyDays: string[];
  notificationDays: string[];
  today: string;
  windowDays?: number;
}): {
  days: MentorStudyWithoutNotificationDay[];
  studiedDays: number;
  notifiedStudyDays: number;
  studiedWithoutNotificationDays: number;
  ratioWithoutNotification: number | null;
} {
  const windowDays = Math.max(1, Math.min(90, input.windowDays ?? 28));
  const study = fadeDaySet(input.studyDays);
  const notified = fadeDaySet(input.notificationDays);
  const days: MentorStudyWithoutNotificationDay[] = [];
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const day = addLocalDays(input.today, -offset);
    const studied = study.has(day);
    const wasNotified = notified.has(day);
    days.push({
      day,
      studied,
      notified: wasNotified,
      studiedWithoutNotification: studied && !wasNotified,
    });
  }
  const studiedDays = days.filter((row) => row.studied).length;
  const without = days.filter(
    (row) => row.studiedWithoutNotification,
  ).length;
  return {
    days,
    studiedDays,
    notifiedStudyDays: studiedDays - without,
    studiedWithoutNotificationDays: without,
    ratioWithoutNotification:
      studiedDays > 0 ? without / studiedDays : null,
  };
}

const MENTOR_INTENT_SOURCE: Record<string, string> = {
  revisao_vencida: "fila de revisões vencidas",
  revisao_vencendo: "revisões com vencimento próximo",
  sequencia_risco: "registro de estudo dos últimos dias",
  erro_recorrente: "caderno de erros",
  erro_reteste: "re-testes vencidos do caderno de erros",
  tempo_materia: "tempo de estudo e acerto por matéria",
  dias_parado: "último dia com estudo registrado",
  redacao: "redações entregues e data da prova",
  simulado: "último simulado concluído",
  discursiva: "treino de discursiva registrado",
  edital_cobertura: "cobertura do edital ativo",
  prova_proxima: "data da prova e acerto por matéria",
  checkin_semanal: "estudo registrado na semana e plano que você definiu",
  progresso: "registro de estudo da semana",
  meta_semanal: "minutos de estudo da semana",
  retorno_pausa: "registro de estudo após a pausa",
  vespera_prova: "data da prova",
  dia_prova: "data da prova",
  pos_simulado: "simulado concluído recentemente",
};

export function mentorWhyNow(input: {
  intent: string;
  fact?: string | null;
  windowLabel?: string | null;
  severityBand?: string | null;
}): { whyNow: string; source: string } {
  const source =
    MENTOR_INTENT_SOURCE[input.intent] ?? "dados de estudo registrados";
  const label = (() => {
    try {
      return mentorIntentLabel(input.intent as MentorIntent) ?? input.intent.replaceAll("_", " ");
    } catch {
      return input.intent.replaceAll("_", " ");
    }
  })();
  const windowPart = input.windowLabel
    ? ` na janela de ${input.windowLabel} que você escolheu`
    : " nesta janela";
  const factPart = input.fact?.trim()
    ? ` O fato atual é: ${input.fact.trim()}`
    : "";
  return {
    whyNow: `Sinal de ${label} passou no portão${windowPart}.${factPart}`,
    source,
  };
}
