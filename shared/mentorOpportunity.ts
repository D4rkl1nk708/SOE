import { lastWrongAt } from "./errorNotebook";
/**
 * Oportunidade com trabalho pronto (F1).
 *
 * Seleciona o que já existe no aparelho: revisões do dia, questões erradas
 * reais e um bloco do tamanho da sessão típica. Não gera texto, não chama IA,
 * não copia enunciado para o registro: só ids e contagens.
 */
import type {
  MentorPreparedAction,
  QuestionError,
  Revision,
} from "./types";
import type { MentorEvent } from "./mentorEvents";
import type { MentorStudentModel } from "./mentorModel";
import { localDayISO } from "./localDay";

export interface MentorOpportunity {
  key: string;
  kind: MentorEvent["kind"];
  topicId?: number;
  disciplineId?: number;
  topicName?: string;
  disciplineName?: string;
  evidence: MentorEvent["evidence"];
  urgency: number;
  validUntil: number;
  prepared: MentorPreparedAction;
  createdAt: number;
}

/** Rótulo curto do item; a tela não inventa nome nem tradução. */
export function mentorOpportunityLabel(
  kind: MentorOpportunity["kind"] | "atividade",
): string {
  switch (kind) {
    case "revisao_vencendo":
      return "Revisão vencida";
    case "erro_recorrente":
      return "Erro que se repete";
    case "janela_ociosa":
      return "Janela livre";
    case "atividade":
      return "Atividade de estudo";
    default:
      return "Oportunidade";
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function typicalMinutes(model: MentorStudentModel, fallback = 15): number {
  const median = model.medianSessionMinutes;
  if (median == null || !Number.isFinite(median)) return fallback;
  return clamp(Math.round(median), 5, 60);
}

function openRevisions(revisions: Revision[], topicId: number, today: string) {
  return revisions
    .filter(
      (revision) =>
        revision.topicId === topicId &&
        !revision.completed &&
        !revision.ignored &&
        revision.scheduledDate <= today,
    )
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
}

function recentErrors(errors: QuestionError[], topicId: number, now: number) {
  const cutoff = new Date(now - 30 * 86_400_000).toISOString();
  return errors
    .filter(
      (error) =>
        error.topicId === topicId &&
        error.reviewState !== "superado" &&
        (!lastWrongAt(error) || lastWrongAt(error) >= cutoff),
    )
    .sort((a, b) => lastWrongAt(b).localeCompare(lastWrongAt(a)));
}

export function prepareMentorOpportunity(input: {
  event: MentorEvent;
  model: MentorStudentModel;
  revisions: Revision[];
  errors: QuestionError[];
  now: number;
}): MentorOpportunity | null {
  const { event, model, revisions, errors, now } = input;
  const today = localDayISO(new Date(now));
  const base = {
    key: event.key,
    kind: event.kind,
    topicId: event.topicId,
    disciplineId: event.disciplineId,
    topicName: event.topicName,
    disciplineName: event.disciplineName,
    evidence: event.evidence,
    urgency: event.urgency,
    validUntil: event.validUntil,
    createdAt: now,
  };

  if (event.topicId == null) return null;

  if (event.kind === "revisao_vencendo") {
    const open = openRevisions(revisions, event.topicId, today);
    if (open.length === 0) return null;
    return {
      ...base,
      prepared: {
        type: "revisao",
        revisionIds: open.map((revision) => revision.id),
        count: open.length,
        minutes: typicalMinutes(model),
        // O card leva o tópico junto: a tela de Revisões recorta a lista
        // quando recebe `topicId`. Sem filtro, ela continua a lista inteira.
        route: `/revisions?topicId=${event.topicId}`,
      },
    };
  }

  if (event.kind === "erro_recorrente") {
    const rows = recentErrors(errors, event.topicId, now);
    if (rows.length === 0) return null;
    const topicName = event.topicName ?? "";
    return {
      ...base,
      prepared: {
        type: "questoes",
        questionErrorIds: rows.map((error) => error.id),
        count: rows.length,
        minutes: typicalMinutes(model),
        route: `/question-session?topicId=${event.topicId}&topicName=${encodeURIComponent(topicName)}`,
      },
    };
  }

  // janela_ociosa: bloco curto com o que está aberto hoje.
  const pool = [
    ...openRevisions(revisions, event.topicId, today),
    ...revisions.filter(
      (revision) =>
        revision.topicId !== event.topicId &&
        !revision.completed &&
        !revision.ignored &&
        revision.scheduledDate <= today,
    ),
  ].slice(0, 3);
  if (pool.length === 0) return null;
  return {
    ...base,
    prepared: {
      type: "bloco",
      revisionIds: pool.map((revision) => revision.id),
      count: pool.length,
      minutes: clamp(typicalMinutes(model), 5, 30),
      route: "/guided",
    },
  };
}
