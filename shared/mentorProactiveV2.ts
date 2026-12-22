/**
 * Mentor proativo v2: sinais ricos, novidade por fato estável, decisão
 * fresca na entrega e aprendizado por feedback — determinístico e auditável.
 *
 * Nada aqui lê storage, rede ou IA: recebe a fotografia (`MentorPolicyData`)
 * que servidor e celular já montam igual, e devolve decisão com motivo.
 * Regra de ouro continua valendo: sem dado real, sem recado.
 *
 * Fingerprint NÃO carrega relógio nem valor cru: é
 * `intent|assunto|faixa-de-severidade`, estável para registro, medição e
 * dedupe de texto idêntico no mesmo ciclo. NÃO é portão: sem cooldown —
 * o mesmo fato pode voltar a qualquer hora, quantas vezes houver ciclo
 * novo (ordem do dono). Mudança material continua detectável para
 * ordenação/swap, mas nada precisa "liberar" para falar.
 */
import {
  mentorEditalSignalApplies,
  mentorEssaySignalApplies,
  mentorMockSignalApplies,
  mentorSemProvaEditalApplies,
  type MentorPolicyData,
} from "./mentorPolicy";
import { DEFAULT_DAILY_REVIEW_CAP, prioritizeReviews } from "./reviewQueue";
import {
  MENTOR_INTENTS,
  mentorIntentLabel,
  type MentorIntent,
} from "./mentorWeek";
import { addLocalDays } from "./localDay";

/**
 * Legado: era o cooldown de 72h do mesmo fato. Sem cooldown — zero, para
 * quem ainda soma/compara a constante herdar "libera sempre".
 */
export const MENTOR_FACT_COOLDOWN_MS = 0;
/** Legado: era a janela de novidade. Novidade é registro, não portão. */
export const MENTOR_NOVELTY_WINDOW_MS = 0;
/** Recado nativo pré-gerado expira: aparelho desligado além disso não recebe aviso vencido. */
export const MENTOR_RECADO_VALIDITY_MS = 6 * 60 * 60 * 1000;
/** Ignore só conta depois disto sem abertura/reação. */
export const MENTOR_IGNORE_AFTER_MS = 24 * 60 * 60 * 1000;
/** Margem mínima de força para trocar o recado agendado por outro sinal. */
export const MENTOR_SWAP_MARGIN = 0.25;
/**
 * Legado: margem para trocar PARA revisao_vencida. Não basta margem:
 * dívida crônica é força estática e não rouba slot de ninguém — swap
 * para revisao_vencida só com piora material comprovada contra a última
 * entrega dela (ver revalidateMentorRecado). A constante fica para quem
 * ainda a lê herdar um número conservador.
 */
export const MENTOR_SWAP_MARGIN_REVISAO_VENCIDA = 0.4;
/** dias_parado só a partir de 2 dias: 1 dia é rotina, não abandono. */
export const MENTOR_DIAS_PARADO_MIN = 2;
/** prova_proxima só dentro de 60 dias: a 300 dias não é "próxima". */
export const MENTOR_PROVA_PROXIMA_MAX_DAYS = 60;
/** erro_recorrente exige repetição de verdade: pelo menos 2 erros. */
export const MENTOR_ERRO_RECORRENTE_MIN = 2;
/** Legado: ignore não vira mais cooldown aprendido. */
export const MENTOR_IGNORE_COOLDOWN_MAX_MS = 0;
/**
 * Orçamento compartilhado do caminho fechado (worker + fila agendada + JS):
 * constantes únicas daqui; snapshot nativo importa e o Java espelha os
 * mesmos valores (paridade travada em teste que lê o fonte Java).
 */
/** Worker periódico acorda neste período. */
export const MENTOR_WORKER_PERIOD_MS = 30 * 60 * 1000;
/** Sem espaçamento mínimo entre notificações do worker periódico. */
export const MENTOR_WORKER_MIN_GAP_MS = 0;
/** Sem espaçamento mínimo do recado agendado contra a última entrega. */
export const MENTOR_SCHEDULED_MIN_GAP_MS = 0;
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

/** Chave intent+assunto (registro/dedupe do ciclo; nada esfria). */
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
 * mesmo assim dá para recuperar intent+assunto para registro/medição.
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
 * Mudança material que PIORA o fato (medição/ordenação/swap). Não fura
 * nada: sem cooldown, falar nunca depende de piora.
 */
export function isMentorMaterialWorsening(
  previous: MentorFactRef,
  next: MentorFactRef,
): boolean {
  const a = resolveFactRef(previous);
  const b = resolveFactRef(next);
  if (a.intent !== b.intent || a.subject !== b.subject) return true;
  // dias_parado piora só pelo relógio: para fins de "piora material" é a
  // mesma ausência envelhecendo. Isso é só classificação — o recado sai
  // igual, sem esperar prazo nenhum.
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

// Condições de disparo (fonte única; outros módulos devem adotar)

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

// Força é comparável entre sinais, não um medidor de culpa: dívida
// crônica satura cedo e fica ABAIXO de urgência real (prova em 7 dias =
// 0,95). 100 vs 9.376 vencidas são quase o mesmo sinal — o que muda é o
// lote de hoje, não a força. Curvas limitadas, espelhadas no Java
// (paridade travada em teste que lê o fonte e compara os coeficientes).

function saturating(base: number, gain: number, value: number, scale: number): number {
  const safe = Math.max(0, Number.isFinite(value) ? value : 0);
  return base + gain * (1 - Math.exp(-safe / scale));
}

/** Teto 0,80: nunca passa prova próxima (0,95) nem edital crítico. */
export function mentorRevisaoVencidaStrength(
  pending: number,
  overdueDays: number,
): number {
  return Math.min(
    0.8,
    saturating(0.52, 0.18, pending, 25) +
      0.1 * (1 - Math.exp(-Math.max(0, overdueDays) / 21)),
  );
}

/** Teto 0,76. */
export function mentorErroRetesteStrength(
  due: number,
  overdueDays: number,
): number {
  return Math.min(
    0.76,
    saturating(0.52, 0.16, due, 6) +
      0.08 * (1 - Math.exp(-Math.max(0, overdueDays) / 21)),
  );
}

/** Teto 0,70: ausência longa não vira o sinal mais forte do sistema. */
export function mentorDiasParadoStrength(days: number): number {
  return Math.min(0.7, saturating(0.42, 0.28, days, 10));
}

/** Teto 0,80. */
export function mentorErroRecorrenteStrength(count: number): number {
  return Math.min(0.8, saturating(0.45, 0.35, count, 5));
}

/** Teto 0,80. */
export function mentorSequenciaRiscoStrength(current: number): number {
  return Math.min(0.8, saturating(0.5, 0.3, current, 20));
}

/**
 * Lote de hoje a partir das revisões cruas, com a MESMA priorização da
 * tela de Revisões (prioritizeReviews, cap do aluno). Servidor, celular
 * e snapshot usam esta conta — uma só.
 */
export function buildMentorRevisionBatch(input: {
  revisions: Array<{
    id?: number;
    topicId?: number | null;
    type?: string;
    scheduledDate?: string | null;
    completed?: boolean | null;
    ignored?: boolean | null;
    /** Nota de evocação real (1–5) das concluídas: alimenta a retenção F3. */
    recallRating?: number | null;
  }>;
  topics?: Array<{
    id: number;
    name?: string | null;
    disciplineId?: number | null;
    performance?: any;
  }>;
  disciplines?: Array<{
    id?: number;
    name?: string | null;
    weight?: number;
    performance?: any;
  }>;
  today: string;
  cap?: number;
}): NonNullable<MentorPolicyData["revisionBatch"]> | undefined {
  const result = prioritizeReviews(
    (input.revisions ?? [])
      .filter((row) => row && row.topicId != null && row.scheduledDate)
      .map((row, index) => ({
        id: row.id ?? index + 1,
        topicId: row.topicId!,
        type: (row.type === "test" ? "test" : "revision") as "revision" | "test",
        scheduledDate: String(row.scheduledDate).slice(0, 10), // sweep-ok: dia já gravado como YYYY-MM-DD local; recorte é leitura, não conversão
        completed: Boolean(row.completed),
        ignored: Boolean(row.ignored),
        // F3: sem a nota real, a retenção medida nunca existia no sinal
        // do Mentor (só na tela de Revisões) e a dose não se ajustava.
        recallRating:
          typeof row.recallRating === "number" &&
          Number.isFinite(row.recallRating)
            ? row.recallRating
            : null,
      })),
    (input.topics ?? []).map((topic) => ({
      id: topic.id,
      disciplineId: topic.disciplineId ?? 0,
      // F1: o nome real do tópico entra na inferência do tipo de
      // conhecimento; sem ele, tópico procedural/factual da mesma
      // disciplina recebia a dose errada no sinal do Mentor.
      name: topic.name ?? null,
      performance: topic.performance ?? null,
    })),
    (input.disciplines ?? [])
      .filter((row) => row.id != null)
      .map((row) => ({
        id: row.id!,
        // Nome real da disciplina: tipo de conhecimento (F1) e lane de
        // retenção (F3) são derivados dele, igual à tela de Revisões.
        name: row.name ?? null,
        weight: row.weight,
        performance: row.performance ?? null,
      })),
    input.today,
    input.cap ?? DEFAULT_DAILY_REVIEW_CAP,
  );
  if (result.dueTotal === 0) return undefined;
  const topicName = (id: number) =>
    (input.topics ?? []).find((row) => row.id === id)?.name ?? undefined;
  const topTopics: string[] = [];
  for (const item of result.queue) {
    const name = topicName(item.revision.topicId);
    if (name && !topTopics.includes(name)) topTopics.push(name);
    if (topTopics.length >= 3) break;
  }
  return {
    batchToday: result.queue.length,
    dueTopics: new Set(
      [...result.queue, ...result.waiting].map((item) => item.revision.topicId),
    ).size,
    topTopics,
    topTopic: topTopics[0],
    topTopicId: result.queue[0]?.revision.topicId,
    cap: result.cap,
  };
}

export interface MentorRevisionBatchFact {
  batchToday: number;
  dueTopics: number;
  topTopics: string[];
  topTopic?: string;
  topTopicId?: number;
  fact: string;
}

/**
 * Fato de revisão acionável: lote viável de hoje (cap existente da fila)
 * + tópicos prioritários + "comece por X". O total bruto da dívida não
 * entra na manchete — ele não é ação, é culpa. Sem plumbing de lote,
 * deriva da fila: lote = min(pendentes, cap), tópicos distintos da fila.
 * No máximo 2 números (lote e tópicos), para o guard do relatório.
 */
export function mentorRevisionBatchFact(
  data: MentorProactiveV2Data,
  pending: number,
): MentorRevisionBatchFact {
  const cap =
    data.revisionBatch?.cap ??
    data.revisionDailyCap ??
    DEFAULT_DAILY_REVIEW_CAP;
  const effectiveCap =
    Number.isFinite(cap) && cap > 0 ? Math.round(cap) : DEFAULT_DAILY_REVIEW_CAP;
  const overdue = [...(data.revisionQueue ?? [])].filter(
    (row) => (row.overdueDays ?? 0) >= 0 && (row.dueInDays ?? 1) <= 0,
  );
  const queueTopics: string[] = [];
  for (const row of overdue) {
    const name = row.topic ?? row.discipline;
    if (name && !queueTopics.includes(name)) queueTopics.push(name);
  }
  const batchToday = Math.max(
    1,
    Math.min(
      pending,
      Math.round(data.revisionBatch?.batchToday ?? Math.min(pending, effectiveCap)),
    ),
  );
  const dueTopics = Math.max(
    batchToday > 0 ? 1 : 0,
    Math.round(
      data.revisionBatch?.dueTopics ?? (queueTopics.length || Math.min(pending, 1)),
    ),
  );
  const topTopics = (
    data.revisionBatch?.topTopics?.filter(Boolean).length
      ? data.revisionBatch.topTopics.filter(Boolean)
      : queueTopics
  ).slice(0, 3);
  const topTopic = data.revisionBatch?.topTopic ?? topTopics[0];
  const rest = topTopics.filter((name) => name !== topTopic).slice(0, 2);
  const head =
    dueTopics > batchToday
      ? `Lote de hoje: ${plural(batchToday, "revisão", "revisões")} de ${plural(dueTopics, "tópico vencido", "tópicos vencidos")}.`
      : `Lote de hoje: ${plural(batchToday, "revisão vencida", "revisões vencidas")}.`;
  const tail = topTopic
    ? ` Comece por ${topTopic}${rest.length ? `; depois ${rest.join(" e ")}` : ""}.`
    : " Comece pela primeira da fila.";
  return {
    batchToday,
    dueTopics,
    topTopics,
    topTopic,
    topTopicId: data.revisionBatch?.topTopicId,
    fact: `${head}${tail}`,
  };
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
    const overdueDays = top?.overdueDays ?? 0;
    // Fato = lote viável de hoje com tópicos prioritários. O tópico mais
    // antigo e o total bruto saíram da manchete: um é arqueologia, o
    // outro é culpa — nenhum dos dois é a ação de hoje.
    const batch = mentorRevisionBatchFact(d, pending);
    const topic = batch.topTopic ?? d.todayRevisions?.[0]?.topic;
    const discipline = top?.discipline ?? d.todayRevisions?.[0]?.discipline;
    const topicId = batch.topTopicId ?? top?.topicId;
    signals.push(
      signal({
        intent: "revisao_vencida",
        subjectRaw: topic ?? discipline ?? "fila",
        severityBand: mentorRevisaoVencidaBand(pending, overdueDays),
        value: pending,
        strength: mentorRevisaoVencidaStrength(pending, overdueDays),
        fact: batch.fact,
        action: {
          route: topicId ? `/revisions?topicId=${topicId}` : "/revisions",
          label: "Abrir revisões",
        },
        topic,
        discipline,
        topicId,
      }),
    );
  }

  // Revisão vencendo (curva de esquecimento): vence amanhã, ainda não venceu.
  const dueSoon = [...(d.revisionQueue ?? [])]
    .filter((row) => (row.dueInDays ?? -1) >= 1 && (row.dueInDays ?? 99) <= 1)
    .sort((a, b) => (a.dueInDays ?? 0) - (b.dueInDays ?? 0));
  // A fila é cortada por cota; o total real vem de revisionDueTomorrow.
  const dueSoonTotal = Math.max(dueSoon.length, d.revisionDueTomorrow ?? 0);
  if (dueSoon.length > 0 && dueSoonTotal > 0) {
    const top = dueSoon[0];
    signals.push(
      signal({
        intent: "revisao_vencendo",
        subjectRaw: top.topic ?? top.discipline ?? "fila",
        severityBand: mentorRevisaoVencendoBand(dueSoonTotal),
        value: dueSoonTotal,
        strength: 0.5,
        fact: top.topic
          ? `${top.topic} vence amanhã (${plural(dueSoonTotal, "revisão", "revisões")} no total). Revisar hoje segura a retenção.`
          : `${plural(dueSoonTotal, "revisão vence", "revisões vencem")} amanhã.`,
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
        strength: mentorErroRecorrenteStrength(pattern.count ?? 0),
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
        severityBand: mentorErroRetesteBand(
          retest.due,
          retest.overdueDays ?? 0,
        ),
        value: retest.due,
        strength: mentorErroRetesteStrength(retest.due, retest.overdueDays ?? 0),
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
        strength: mentorSequenciaRiscoStrength(streak.current),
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
        strength: mentorDiasParadoStrength(days),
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

  // Simulado abaixo da meta/corte, bloco fraco, ou em branco/abandonado.
  if (mentorMockSignalApplies(d)) {
    const mock = d.mockExam;
    const below =
      mock != null && mock.cutoffPct != null && mock.scorePct < mock.cutoffPct;
    const weakBlock = Boolean(
      mock?.weakestDiscipline &&
        mock.weakestAccuracy != null &&
        mock.weakestAccuracy <= 50,
    );
    if (mock && (below || weakBlock)) {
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
    } else if (d.mockAbandoned) {
      // Em branco/abandonado é o fato: não vira nota 0% nem some.
      const abandoned = d.mockAbandoned;
      const name = abandoned.name?.trim();
      const days = abandoned.daysSince;
      signals.push(
        signal({
          intent: "simulado",
          subjectRaw: name ?? "simulado",
          severityBand: "alta",
          value: days ?? abandoned.blank ?? 0,
          strength: 0.66,
          fact: abandoned.abandoned
            ? `O simulado${name ? ` ${name}` : ""} ficou aberto sem conclusão${days != null && days > 0 ? ` há ${plural(days, "dia", "dias")}` : ""}. Retome ele ou feche com o que já respondeu.`
            : `O último simulado${name ? ` (${name})` : ""} foi entregue em branco${days != null && days > 0 ? ` há ${plural(days, "dia", "dias")}` : ""}. Um simulado curto respondido vale mais que esse registro vazio.`,
          action: { route: "/mock-exams", label: "Abrir simulados" },
        }),
      );
    }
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

  // Redação: histórico parado fala sem exigir prova cadastrada; prova
  // perto só aumenta a força. Não é excluída pela discursiva — são
  // assuntos distintos e o rodízio dá a vez de cada um.
  void discursivaApplies;
  const redacaoCount = d.redacaoTraining?.count ?? d.essays ?? 0;
  const redacaoStale = d.redacaoTraining?.daysSinceLast;
  if (
    redacaoCount > 0 &&
    (mentorProvaProximaApplies(d) || (redacaoStale != null && redacaoStale >= 14))
  ) {
    const days = d.daysToExam;
    signals.push(
      signal({
        intent: "redacao",
        subjectRaw: d.redacaoTraining?.weakestCriterion ?? "redacao",
        severityBand: mentorRedacaoBand(days ?? 90),
        value: redacaoCount,
        strength:
          days != null && days <= 14
            ? 0.66
            : days != null && days <= 30
              ? 0.56
              : 0.52,
        fact:
          redacaoStale != null && redacaoStale >= 14
            ? `Faz ${plural(redacaoStale, "dia", "dias")} sem redação${days != null && days >= 0 ? ` e faltam ${plural(days, "dia", "dias")} para a prova` : ""}. Reescrever a última ensina mais que uma nova.`
            : `${plural(redacaoCount, "redação entregue", "redações entregues")}${days != null && days >= 0 ? ` e faltam ${plural(days, "dia", "dias")} para a prova` : ""}. A reescrita da última ensina mais que uma nova.`,
        action: { route: "/question-session", label: "Reescrever a última" },
        topic: d.redacaoTraining?.weakestCriterion,
      }),
    );
  }

  // Cobertura do edital baixa; a data da prova modula a força, não a
  // existência do fato.
  if (mentorEditalSignalApplies(d)) {
    const edital = d.editalCoverage!;
    const where = edital.emptyBlock ?? edital.topPriority;
    const days = d.daysToExam;
    signals.push(
      signal({
        intent: "edital_cobertura",
        subjectRaw: where ?? "edital",
        severityBand: mentorEditalCoberturaBand(edital.coveragePercent),
        value: edital.coveragePercent,
        strength:
          days != null && days <= 14
            ? 0.9
            : days != null && days <= 30
              ? 0.78
              : 0.62,
        fact: `Cobertura do edital em ${edital.coveragePercent}%${days != null && days >= 0 ? ` a ${plural(days, "dia", "dias")} da prova` : ""}.${where ? ` Comece por ${where}.` : ""}`,
        action: { route: "/edital", label: "Abrir o edital" },
        discipline: where,
      }),
    );
  }

  // Ausência de prova/edital cadastrados: recado próprio e acionável,
  // em vez de silêncio de todos os sinais que dependem de data/edital.
  if (mentorSemProvaEditalApplies(d)) {
    const missingExam = d.examRegistered === false;
    const missingEdital = d.editalRegistered === false;
    signals.push(
      signal({
        intent: "sem_prova_edital",
        subjectRaw: missingExam && missingEdital ? "prova-edital" : missingExam ? "prova" : "edital",
        severityBand: "media",
        value: (missingExam ? 1 : 0) + (missingEdital ? 1 : 0),
        strength: 0.54,
        fact:
          missingExam && missingEdital
            ? "Você já tem estudo registrado, mas nenhuma prova futura nem edital cadastrados. Sem isso eu não consigo medir cobertura nem proximidade: cadastre o concurso e o edital."
            : missingExam
              ? "Você já tem estudo registrado, mas nenhuma prova futura cadastrada. Sem a data eu não consigo medir proximidade: cadastre o concurso."
              : "Você já tem estudo registrado, mas nenhum edital cadastrado. Sem ele eu não consigo medir cobertura: cadastre o edital do concurso.",
        action: { route: "/profile", label: "Cadastrar prova e edital" },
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
  /** Última entrega do mesmo intent+assunto, quando houve (registro). */
  lastAt?: number;
  /** Legado: nunca mais há espera; sempre ausente. */
  retryAt?: number;
}

/**
 * Sem cooldown: o mesmo fato (intent+assunto) sempre pode voltar, a
 * qualquer hora, tenha sido entregue há um minuto ou nunca. A função
 * fica por compatibilidade e como registro: diz se houve entrega
 * anterior do mesmo fato e se ele piorou materialmente — `novel` é
 * sempre true e nenhum chamador deve calar por isto. `cooldownMs`
 * gravado por versão antiga é ignorado.
 */
export function mentorSignalCooldown(input: {
  signal: MentorFactRef & { intent: string };
  history?: MentorDeliveredFact[];
  now: number;
  cooldownMs?: number;
}): MentorCooldownDecision {
  void input.now;
  void input.cooldownMs;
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
  if (isMentorMaterialWorsening(previous.ref, target)) {
    return {
      novel: true,
      reason: "mudanca_material",
      lastAt: previous.row.at,
    };
  }
  return { novel: true, reason: "cooldown_expirado", lastAt: previous.row.at };
}

/**
 * Compatibilidade da API antiga: sem janela de novidade, todo fato pode
 * falar — sempre true. Fingerprint/histórico são registro e medição.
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
 * Swap só com margem material. Para revisao_vencida, margem NUNCA basta:
 * dívida crônica é força estática (o mesmo backlog de ontem) e não rouba
 * slot planejado de discursiva/simulado/redação/tempo. Ela só entra por
 * swap com piora material comprovada contra a última entrega dela
 * (`materialWorsening`, calculado por quem tem o histórico) — fato
 * crítico novo, não o mesmo fato de sempre. Slot planejado entrega o
 * próprio intent.
 */
export function mentorSwapAllowed(
  current: Pick<MentorSignalV2, "intent" | "strength">,
  candidate: Pick<MentorSignalV2, "intent" | "strength">,
  options?: { materialWorsening?: boolean },
): boolean {
  if (candidate.intent === current.intent) return false;
  if (candidate.intent === "revisao_vencida" && !options?.materialWorsening)
    return false;
  return (
    candidate.strength >=
    current.strength + mentorSwapMarginFor(candidate.intent)
  );
}

/**
 * Seleção periódica com memória (rodízio): entre os sinais vivos, fala
 * quem está há mais tempo sem falar — nunca entregue vem primeiro,
 * força desempata. Com N vivos, cada um fala antes de qualquer um
 * repetir; com 1 vivo, ele repete todo ciclo. Não é cooldown nem teto:
 * todo ciclo com sinal vivo entrega alguém, a qualquer hora. O
 * histórico é o ledger único (worker + agendado + JS contam igual).
 */
export function pickMentorSignalByRecency<T extends { intent: string; strength: number }>(
  signals: T[],
  history: Array<{ intent?: string | null; fingerprint?: string | null; at: number }> = [],
): T | null {
  if (!signals?.length) return null;
  const lastByIntent = new Map<string, number>();
  for (const row of history ?? []) {
    if (!row || !Number.isFinite(row.at)) continue;
    const intent =
      row.intent ?? (row.fingerprint ? parseMentorFingerprint(row.fingerprint).intent : "");
    if (!intent) continue;
    const known = lastByIntent.get(intent);
    if (known == null || row.at > known) lastByIntent.set(intent, row.at);
  }
  return [...signals].sort((a, b) => {
    const lastA = lastByIntent.get(a.intent);
    const lastB = lastByIntent.get(b.intent);
    if (lastA == null && lastB != null) return -1;
    if (lastA != null && lastB == null) return 1;
    if (lastA != null && lastB != null && lastA !== lastB) return lastA - lastB;
    return b.strength - a.strength || a.intent.localeCompare(b.intent);
  })[0];
}

export interface MentorRankedSignal {
  signal: MentorSignalV2;
  /** Força + aging - penalidade de cota, para rotação entre intents. */
  score: number;
  /** Dias desde a última entrega deste intent; null = nunca entregue. */
  daysSinceIntent: number | null;
}

/**
 * Rotação com aging, para quem monta o plano (mentorWeek/chamadores):
 * intent que não fala há dias ganha bônus crescente (teto +0.20) na
 * ORDEM. Ordenar não é calar: sem penalidade por entrega recente e sem
 * cooldown — quem monta o plano inclui todos os intents com dado.
 * Determinístico.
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
      return {
        signal: row,
        score: row.strength + agingBonus,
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
 * - mesmo fato já entregue antes → entrega igual (sem cooldown/novidade
 *   como portão);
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
  /** Legado: cooldown aprendido gravado é ignorado (não cala). */
  cooldownMsByIntent?: Record<string, number>;
}): MentorFreshDecision {
  void input.now;
  void input.cooldownMsByIntent;
  void input.fingerprint;
  const signals = buildMentorSignalsV2(input.data);
  const current = signals.find((row) => row.intent === input.intent);
  if (!current) return { action: "skip", reason: "motivo_morto" };

  const strongest = signals.find((row) => row.intent !== current.intent);
  if (strongest) {
    // Slot planejado entrega o próprio intent: swap só com piora
    // material comprovada contra a última entrega do candidato, ou
    // fato crítico nunca entregue (novo). Força estática não rouba —
    // era assim que discursiva/simulado fraco perdiam todo slot.
    const previous = [...(input.history ?? [])]
      .filter((row) => row && Number.isFinite(row.at))
      .map((row) => ({ row, ref: resolveFactRef(row) }))
      .filter(({ ref }) => ref.intent === strongest.intent)
      .sort((a, b) => b.row.at - a.row.at)[0];
    const materialWorsening = Boolean(
      previous && isMentorMaterialWorsening(previous.ref, strongest),
    );
    const criticalNew =
      !previous && strongest.severityBand === "critica";
    if (
      (materialWorsening || criticalNew) &&
      mentorSwapAllowed(current, strongest, { materialWorsening: true })
    ) {
      return {
        action: "swap",
        reason: "sinal_mais_forte",
        signal: strongest,
        fromIntent: input.intent,
      };
    }
  }

  return { action: "deliver", reason: "motivo_vivo", signal: current };
}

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
  /** Legado: aprendizado não ajusta teto nenhum; sempre 0. */
  capDelta: number;
  /** Hora local preferida aprendida (aberturas), ou null. */
  preferredHour: number | null;
  /** Tom: direto depois de avaliação negativa repetida; acolhedor depois de positiva. */
  tone: "direto" | "padrao" | "acolhedor";
  counts: Record<MentorFeedbackType, number>;
  /** Ignores líquidos por intent (rejeições menos boas recepções), 30 dias. */
  intentIgnoreCounts: Record<string, number>;
  /**
   * Legado: ignore não vira cooldown; sempre vazio. Quem gravava isto no
   * snapshot passa a gravar vazio e o worker não cala por ignore.
   */
  intentCooldownMs: Record<string, number>;
  /** Explicação auditável, em português, do que foi aprendido. */
  explanations: string[];
}

/**
 * Legado: ignore repetido já alongou cooldown por intent. Não alonga
 * mais nada — sempre 0. Ignore é registro/medição (e tom), nunca prazo.
 */
export function mentorIgnoreCooldownMs(_netIgnores: number): number {
  return 0;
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
  // Sem teto padrão e sem cooldown aprendido: ignore/dispensa/avaliação
  // são registro e tom, nunca reduzem quantidade nem espaçam recado.
  // Quem quer menos pausa a intenção ou tudo, explicitamente.
  const capDelta = 0;
  if (counts.ignored + counts.dismissed >= 3) {
    explanations.push(
      `${counts.ignored + counts.dismissed} recados ignorados/dispensados em 30 dias: registrado, sem reduzir nem espaçar recados (pausa continua sua).`,
    );
  }

  // Ignore por intent é só contagem (medição): rejeição repetida do mesmo
  // tipo não alonga prazo nem cala o assunto; boa recepção abate a conta.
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
    if (net >= 2) {
      explanations.push(
        `Recados de ${MENTOR_INTENTS.includes(intent as MentorIntent) ? mentorIntentLabel(intent as MentorIntent) : intent} ignorados ${net} vezes em 30 dias: registrado, sem espaçar nem calar esse assunto.`,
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
      `Você costuma abrir os recados por volta das ${preferredHour}h: o plano de dias futuros puxa para perto disso, sem segurar recado de agora.`,
    );
  }
  // Adiamento (snooze) não empurra horário nem vira janela: é registro.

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

/**
 * Teto efetivo = teto que veio: aprendizado não ajusta quantidade.
 * Sem limite (infinito/0) continua sem limite; número explícito do aluno
 * continua valendo como ele configurou.
 */
export function mentorEffectiveDailyCap(
  baseCap: number,
  _learned: MentorLearnedPreferences,
): number {
  return baseCap;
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
  // Cotas separadas: cortar as 30 mais atrasadas expulsava tudo que vence
  // amanhã quando o backlog passa de 30 (na base real, milhares) e o
  // sinal revisao_vencendo morria. Vencidas/de hoje têm a cota delas e o
  // amanhã tem a dele — a contagem real do amanhã vai em
  // `revisionDueTomorrow`, porque a cota também subcontaria o total.
  const dueOrOverdue = rows.filter((row) => (row.dueInDays ?? 0) <= 0);
  const dueTomorrow = rows.filter((row) => row.dueInDays === 1);
  return [...dueOrOverdue.slice(0, 30), ...dueTomorrow.slice(0, 30)];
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

/**
 * Fade-out acabou: rotina estabilizada não espaça recado (era intervalo
 * mínimo de 3/7 dias por intent). As contagens de estudo continuam como
 * medição; nível e intervalo são sempre 0, inclusive para fade gravado
 * por versão antiga (mentorFadeAllows ignora o que vier).
 */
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
  return {
    intent: input.intent,
    level: 0,
    minIntervalDays: 0,
    studiedLast7,
    studiedLast14,
    studiedLast21,
    routineBroken,
  };
}

export function mentorFadeAllows(
  _fade: MentorIntentFade | null | undefined,
  _now: number,
  _lastDeliveredAt?: number | null,
): boolean {
  return true;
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
  const without = days.filter((row) => row.studiedWithoutNotification).length;
  return {
    days,
    studiedDays,
    notifiedStudyDays: studiedDays - without,
    studiedWithoutNotificationDays: without,
    ratioWithoutNotification: studiedDays > 0 ? without / studiedDays : null,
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
  sem_prova_edital: "cadastro de prova e edital",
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
      return (
        mentorIntentLabel(input.intent as MentorIntent) ??
        input.intent.replaceAll("_", " ")
      );
    } catch {
      return input.intent.replaceAll("_", " ");
    }
  })();
  void input.windowLabel;
  const factPart = input.fact?.trim()
    ? ` O fato atual é: ${input.fact.trim()}`
    : "";
  return {
    whyNow: `Sinal de ${label} com dado real agora.${factPart}`,
    source,
  };
}
