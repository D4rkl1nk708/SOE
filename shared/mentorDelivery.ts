/**
 * Entrega da F2: o item do motor vira uma mensagem na conversa do Mentor.
 *
 * Regra pura: decide se o item pode aparecer, monta o texto determinístico e
 * converte a evidência em citações. Sem IA, sem rede, sem storage. O texto só
 * cita número que existe no MESMO contexto que o guard recebe.
 */
import type {
  MentorMessage,
  MentorOpportunityRecord,
} from "./types";
import type { MentorOpportunity } from "./mentorOpportunity";
import type { MentorPolicyData } from "./mentorPolicy";
import type { MentorDecisionReason, MentorQuietHours } from "./mentorDecision";
import { inQuietHours } from "./mentorDecision";

/** Mesma mensagem, mesmo kind: a tela usa isso para o balão especial. */
export const MENTOR_OPPORTUNITY_KIND = "oportunidade";

/** Depois de 24 h sem reação, o item mostrado vira `ignored` (conta dispensa). */
export const MENTOR_OFFERED_IGNORE_MS = 24 * 60 * 60 * 1000;

export type MentorOpportunityMessage = NonNullable<MentorMessage["opportunity"]>;

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function weakFor(data: MentorPolicyData, disciplineName?: string) {
  if (!disciplineName) return null;
  return (
    (data.weakDisciplines ?? []).find(
      (row) => row.name === disciplineName,
    ) ?? null
  );
}

/** Frase de apoio com números do próprio contexto (acerto e questões). */
function digitCount(value?: string): number {
  return (value?.match(/\d/g) ?? []).length;
}

/**
 * Nome com dígito ("Tópico 1", "Lei 8.112") também conta como número para o
 * guard. O texto reserva esse espaço antes de escolher quantas métricas cita.
 */
function nameDigits(topic?: string, discipline?: string): number {
  return digitCount(topic) + digitCount(discipline);
}

function weakAccuracy(weak: { name: string; accuracy?: number }): string {
  if (weak.accuracy == null) return "";
  return `${weak.name} está em ${Math.round(weak.accuracy)}% de acerto.`;
}

function weakMetrics(
  weak: { name: string; accuracy?: number; questionsResolved?: number },
): string {
  const accuracy =
    weak.accuracy != null ? `${Math.round(weak.accuracy)}% de acerto` : null;
  const questions =
    weak.questionsResolved != null && weak.questionsResolved > 0
      ? `${weak.questionsResolved} questões`
      : null;
  if (accuracy && questions) {
    return `${weak.name} está em ${accuracy} em ${questions}.`;
  }
  if (accuracy) return `${weak.name} está em ${accuracy}.`;
  if (questions) return `${weak.name} tem ${questions} resolvidas.`;
  return "";
}

/** Resultado do construtor: texto e, quando o silêncio tem causa própria, o motivo. */
export type MentorOpportunityTextResult = {
  text: string | null;
  reason: "nome_topico_com_digito" | null;
};

function weakAccuracyValue(weak: { accuracy?: number }): string {
  if (weak.accuracy == null) return "";
  return `${Math.round(weak.accuracy)}% de acerto`;
}

function weakMetricsValue(weak: {
  accuracy?: number;
  questionsResolved?: number;
}): string {
  const accuracy = weakAccuracyValue(weak);
  const questions =
    weak.questionsResolved != null && weak.questionsResolved > 0
      ? `${weak.questionsResolved} questões`
      : "";
  if (accuracy && questions) return `${accuracy} em ${questions}`;
  return accuracy || questions;
}

/**
 * Texto do card: determinístico, no máximo 2 números, todos tirados do
 * `MentorPolicyData` que o guard recebe. Sem "N dias de atraso": esse número
 * não existe no contexto.
 *
 * Decisão do CTO: quando o nome do tópico tem dígito, o nome sai do texto e
 * entra a disciplina. O nome exato continua nas fontes e no botão. Se a
 * disciplina também tiver dígito, sobra espaço para um número só; se nem isso
 * couber, o card silencia com o motivo `nome_topico_com_digito`.
 */
export function mentorOpportunityTextResult(input: {
  opportunity: MentorOpportunity;
  data: MentorPolicyData;
}): MentorOpportunityTextResult {
  const { opportunity, data } = input;
  const topic = opportunity.topicName?.trim();
  if (!topic) return { text: null, reason: null };
  const topicHasDigit = digitCount(topic) > 0;
  const digitReason = topicHasDigit
    ? ("nome_topico_com_digito" as const)
    : null;
  const discipline = opportunity.disciplineName?.trim();
  const name = topicHasDigit ? discipline : topic;
  if (!name) return { text: null, reason: digitReason };
  // Nome impresso + disciplina (quando o nome do tópico saiu) contam dígitos.
  const nameBudget = topicHasDigit
    ? digitCount(discipline)
    : digitCount(topic) + digitCount(discipline ?? "");
  const weak = weakFor(data, opportunity.disciplineName);

  if (opportunity.kind === "revisao_vencendo") {
    if (nameBudget > 2) return { text: null, reason: digitReason };
    const metrics =
      weak && nameBudget < 2
        ? topicHasDigit
          ? (() => {
              const value =
                nameBudget === 1
                  ? weakAccuracyValue(weak)
                  : weakMetricsValue(weak);
              return value ? `${value}.` : "";
            })()
          : nameBudget === 1
            ? weakAccuracy(weak)
            : weakMetrics(weak)
        : "";
    const lead = metrics
      ? `${metrics} As revisões de ${name} estão abertas hoje.`
      : `As revisões de ${name} estão abertas hoje.`;
    return { text: `${lead} Comece por elas.`, reason: null };
  }

  if (opportunity.kind === "erro_recorrente") {
    if (nameBudget > 2) return { text: null, reason: digitReason };
    const metrics =
      weak && nameBudget < 2
        ? topicHasDigit
          ? (() => {
              const value =
                nameBudget === 1
                  ? weakAccuracyValue(weak)
                  : weakMetricsValue(weak);
              return value ? `${value}.` : "";
            })()
          : nameBudget === 1
            ? weakAccuracy(weak)
            : weakMetrics(weak)
        : "";
    const lead = metrics
      ? `Os erros de ${name} se repetem. ${metrics}`
      : `Os erros de ${name} se repetem.`;
    return {
      text: `${lead} Comece pelas questões que você errou.`,
      reason: null,
    };
  }

  if (opportunity.kind === "janela_ociosa") {
    const days = Math.max(0, Math.round(data.daysWithoutStudy ?? 0));
    if (days <= 0) return { text: null, reason: null };
    // O número de dias já ocupa 1; o nome pode ocupar outro. Acima disso o
    // guard contaria 3 números e o card silenciava por um detalhe do nome.
    if (nameBudget > 1) return { text: null, reason: digitReason };
    const metrics =
      weak && nameBudget === 0
        ? ` ${topicHasDigit ? weakAccuracyValue(weak) : weakAccuracy(weak)}`
        : "";
    return {
      text: `${plural(days, "dia", "dias")} sem estudar.${metrics} ${name} está aberto: comece por ele.`,
      reason: null,
    };
  }

  return { text: null, reason: null };
}

/** Compatibilidade: quem só quer o texto continua chamando assim. */
export function mentorOpportunityText(input: {
  opportunity: MentorOpportunity;
  data: MentorPolicyData;
}): string | null {
  return mentorOpportunityTextResult(input).text;
}

/** Evidência do item vira o bloco de fontes que a tela já renderiza. */
export function mentorOpportunityCitations(
  opportunity: Pick<MentorOpportunity, "evidence" | "topicName">,
): Array<{ field: string; label: string; value: string }> {
  const rows = (opportunity.evidence ?? []).slice(0, 6).map((row) => ({
    field: row.field,
    label: row.label,
    value: row.value,
  }));
  // Nome com dígito sai do texto, mas continua visível nas fontes.
  const topic = opportunity.topicName?.trim();
  if (topic && digitCount(topic) > 0) {
    rows.unshift({ field: "opportunity.topic", label: "Tópico", value: topic });
  }
  return rows;
}

/** Itens mostrados há 24 h ou mais, sem reação: viram `ignored`. */
export function mentorOfferedToIgnore(
  history: MentorOpportunityRecord[],
  now: number,
): number[] {
  return (history ?? [])
    .filter((row) => row.state === "offered" && row.messageId != null)
    .filter((row) => {
      const at = Date.parse(row.offeredAt ?? row.createdAt);
      return Number.isFinite(at) && now - at >= MENTOR_OFFERED_IGNORE_MS;
    })
    .map((row) => row.id);
}

/**
 * Freios rechecados na hora de mostrar (o item pode ter sido preparado ontem).
 * Devolve o motivo do silêncio, ou null quando pode aparecer.
 */
export function mentorDeliverySkipReason(input: {
  enabled: boolean;
  record: Pick<MentorOpportunityRecord, "state" | "messageId" | "validUntil">;
  decision: { action: "send" | "skip"; reason: string };
  now: number;
  daysToExam?: number;
  hour: number;
  quietHours: MentorQuietHours;
  deliveredToday: number;
  dailyCap: number;
  cardDeliveredToday: boolean;
}): string | null {
  if (!input.enabled) return "preferences";
  if (input.daysToExam === 0) return "not_useful_now";
  if (input.record.messageId != null) return "already_handled";
  if (input.record.state !== "prepared") return "already_handled";
  if (Date.parse(input.record.validUntil) <= input.now) return "stale";
  if (inQuietHours(input.hour, input.quietHours)) return "quiet_hours";
  if (input.cardDeliveredToday) return "budget";
  if (input.deliveredToday >= input.dailyCap) return "budget";
  if (input.decision.action !== "send") return input.decision.reason;
  return null;
}
