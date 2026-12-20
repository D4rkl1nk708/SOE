/**
 * Plano puro de um ciclo: fatos -> candidatos do catálogo -> veredito.
 *
 * Servidor e celular chamam esta função com a mesma fixture e recebem as
 * mesmas chaves, razões, textos e ações. O storage só grava o que saiu daqui.
 */
import type {
  Discipline,
  Essay,
  Flashcard,
  MentorFactRecord,
  MentorOpportunityRecord,
  QuestionAttempt,
  QuestionError,
  Revision,
  StudentFactRecord,
  Topic,
  UserSettings,
} from "./types";
import type { MentorPolicyData } from "./mentorPolicy";
import { MENTOR_DAILY_CAP_HARD } from "./mentorPolicy";
import type { MentorStudentModel } from "./mentorModel";
import {
  buildStudentFacts,
  mergeObservedFactHistory,
  type StudentFactDraft,
} from "./mentorFacts";
import {
  buildCatalogCandidates,
  type MentorCatalogCandidate,
} from "./mentorCatalog";
import {
  dedupeMeasureDemands,
  type MentorMeasureDemand,
} from "./mentorMeasurement";
import {
  decideMentorVerdict,
  type MentorDeliveryHistory,
  type MentorReactionHistory,
  type MentorVerdict,
} from "./mentorVerdict";
import {
  activeDeclaredAbsences,
  isDeclaredAbsenceFact,
} from "./mentorDeclaredAbsence";

export interface MentorCyclePlan {
  facts: StudentFactDraft[];
  candidates: MentorCatalogCandidate[];
  verdict: MentorVerdict;
  /** P1 "medir a seguir": descartes do ciclo, mínimos e sem texto. */
  measurements: MentorMeasureDemand[];
}

export function recordGroup(record: MentorOpportunityRecord): string {
  if (record.groupKey) return record.groupKey;
  if (record.topicId != null) return `topic:${record.topicId}`;
  if (record.disciplineId != null) return `discipline:${record.disciplineId}`;
  return "student";
}

export function deliveryHistory(
  records: MentorOpportunityRecord[],
): MentorDeliveryHistory[] {
  return (records ?? [])
    .filter(
      (record) =>
        record.messageId != null &&
        record.offeredAt != null &&
        record.attribute != null &&
        (record.materialityValue != null || record.signalCount != null),
    )
    .map((record) => ({
      group: recordGroup(record),
      attribute: String(record.attribute),
      value: Number(record.materialityValue ?? 0),
      at: String(record.offeredAt),
      reason: record.reasonCode ?? undefined,
      count: record.signalCount ?? null,
    }));
}

export function reactionHistory(
  records: MentorOpportunityRecord[],
): MentorReactionHistory[] {
  return (records ?? [])
    .filter(
      (record) =>
        record.reactionAt != null &&
        (record.state === "accepted" ||
          record.state === "dismissed" ||
          record.state === "snoozed"),
    )
    .map((record) => ({
      group: recordGroup(record),
      kind: record.state as "accepted" | "dismissed" | "snoozed",
      at: String(record.reactionAt),
    }));
}

export function planMentorCycle(input: {
  topics: Topic[];
  disciplines: Discipline[];
  revisions: Revision[];
  errors: QuestionError[];
  settings: UserSettings;
  declaredFacts: MentorFactRecord[];
  attempts?: QuestionAttempt[];
  flashcards?: Flashcard[];
  essays?: Essay[];
  model: MentorStudentModel;
  history: MentorOpportunityRecord[];
  /** Linhas já gravadas: a história é a memória da persistência. */
  previousFacts?: StudentFactRecord[];
  now: number;
  deliveriesToday: number;
  cycleDelivered?: number;
}): MentorCyclePlan {
  const declaredAbsences = activeDeclaredAbsences(
    input.declaredFacts,
    input.now,
  );
  // O fato declarado só suprime: nunca entra na tabela de fatos observados.
  const observedDeclaredFacts = input.declaredFacts.filter(
    (fact) => !isDeclaredAbsenceFact(fact),
  );
  const builtFacts = buildStudentFacts({
    topics: input.topics,
    disciplines: input.disciplines,
    revisions: input.revisions,
    errors: input.errors,
    settings: input.settings,
    declaredFacts: observedDeclaredFacts,
    attempts: input.attempts ?? input.settings.questionAttempts ?? [],
    flashcards: input.flashcards ?? [],
    essays: input.essays ?? [],
    model: input.model,
    now: input.now,
  });
  const facts = mergeObservedFactHistory(
    builtFacts,
    input.previousFacts ?? [],
    input.now,
  );
  const measurements: MentorMeasureDemand[] = [];
  const candidates = buildCatalogCandidates({
    facts,
    model: input.model,
    revisions: input.revisions,
    errors: input.errors,
    attempts: input.attempts ?? input.settings.questionAttempts ?? [],
    topics: input.topics,
    now: input.now,
    declaredAbsences,
    measurements,
  });
  const verdict = decideMentorVerdict({
    cycleId: `cycle:${new Date(input.now).toISOString()}`,
    now: input.now,
    daysToExam: input.model.daysToExam,
    candidates,
    // O ciclo só tem as linhas gravadas depois do upsert; a validação de
    // proveniência é feita de novo pelo chamador com as linhas persistidas.
    facts: facts as unknown as StudentFactRecord[],
    deliveries: deliveryHistory(input.history),
    reactions: reactionHistory(input.history),
    disjuntor: {
      deliveriesToday: input.deliveriesToday,
      maxPerDay: MENTOR_DAILY_CAP_HARD,
    },
    cycleDelivered: input.cycleDelivered ?? 0,
  });
  const turnMeasurements = dedupeMeasureDemands([
    ...measurements,
    ...verdict.rejected.flatMap((row) =>
      row.measurement ? [row.measurement] : [],
    ),
  ]);
  return { facts, candidates, verdict, measurements: turnMeasurements };
}

/** Mapeia a decisão da P0 para o formato de auditoria que a tela já lê. */
export function catalogActionKind(
  candidate: MentorCatalogCandidate,
): "revisao_vencendo" | "erro_recorrente" | "janela_ociosa" {
  if (candidate.action === "revisao") return "revisao_vencendo";
  if (candidate.action === "questoes") return "erro_recorrente";
  return "janela_ociosa";
}

/** Números que o guardião pode conferir: só os fatos citados pelo candidato. */
export function candidateNumbers(candidate: MentorCatalogCandidate): number[] {
  const values = new Set<number>();
  for (const fact of candidate.facts) {
    const numeric = Number(fact.value);
    if (Number.isFinite(numeric)) values.add(Math.abs(Math.round(numeric)));
  }
  values.add(Math.abs(Math.round(candidate.numberValue)));
  if (candidate.secondNumberValue != null) {
    values.add(Math.abs(Math.round(candidate.secondNumberValue)));
  }
  return [...values];
}

/** Linhas mínimas que dão evidência ao guard sem vazar texto de aluno. */
export function candidateFactLites(candidate: MentorCatalogCandidate): Array<{
  kind: string;
  key: string;
  value: string;
}> {
  const values: Array<{ kind: string; key: string; value: string }> = [];
  for (const fact of candidate.facts) {
    if (fact.value != null) {
      values.push({
        kind: "student_fact",
        key: fact.key,
        value: `${fact.value}${fact.unit === "pct" ? "%" : ""}`,
      });
    }
  }
  const displayTopic = candidate.displayTopicName ?? candidate.topicName;
  if (displayTopic) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|topic`,
      value: displayTopic,
    });
  }
  for (const example of candidate.examples ?? []) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|example:${example.key}`,
      value: `${example.name} ${example.value}${example.unit === "pct" ? "%" : ""}`,
    });
  }
  values.push({
    kind: "student_fact",
    key: `${candidate.key}|number`,
    value: String(candidate.numberValue),
  });
  if (candidate.secondNumberValue != null) {
    values.push({
      kind: "student_fact",
      key: `${candidate.key}|number2`,
      value: String(candidate.secondNumberValue),
    });
  }
  return values;
}

/**
 * Fotografia do recado acrescentada com o fato citado.
 *
 * O guardião confere número **por unidade** contra o contexto. Em vez de
 * afrouxar essa checagem, o ciclo entrega ao guardião a linha de fato que o
 * candidato está citando: "2 revisões" só passa com uma linha de 2 revisões,
 * "32%" só com um acerto de 32. Nada é inventado; a origem é o studentFacts.
 */
export function catalogPolicyData(
  base: MentorPolicyData,
  candidate: MentorCatalogCandidate,
): MentorPolicyData {
  const data: MentorPolicyData = {
    ...base,
    weakDisciplines: [...(base.weakDisciplines ?? [])],
    todayRevisions: [...(base.todayRevisions ?? [])],
    recentErrors: [...(base.recentErrors ?? [])],
    minutesByDiscipline: [...(base.minutesByDiscipline ?? [])],
  };
  const name = candidate.topicName ?? candidate.disciplineName;
  if (candidate.signalId === "prazo.overdue_queue.student.day") {
    // numberValue é o LOTE de hoje, não o total bruto da dívida.
    data.revisionBatch = {
      batchToday: candidate.numberValue,
      dueTopics: candidate.secondNumberValue ?? candidate.numberValue,
      topTopics: candidate.displayTopicName
        ? [candidate.displayTopicName]
        : candidate.topicName
          ? [candidate.topicName]
          : [],
      topTopic: candidate.displayTopicName ?? candidate.topicName,
      topTopicId: candidate.topicId,
    };
  }
  if (candidate.attribute === "days_without_study") {
    data.daysWithoutStudy = candidate.numberValue;
  }
  if (candidate.attribute === "days_to_exam") {
    data.daysToExam = candidate.numberValue;
  }
  if (candidate.attribute === "streak") {
    data.streak = { current: candidate.numberValue, studiedToday: false };
  }
  const examples = candidate.examples ?? [];
  if (candidate.unit === "pct") {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            name: example.name,
            accuracy: example.value,
          }))
        : [
            {
              name: name ?? "seu ponto",
              accuracy: candidate.numberValue,
              questionsResolved:
                Number(
                  candidate.facts.find(
                    (fact) => fact.attribute === "questions_resolved",
                  )?.value,
                ) || undefined,
            },
          ];
    data.weakDisciplines!.push(...rows);
  }
  if (candidate.unit === "minutes") {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            name: example.name,
            minutes: example.value,
          }))
        : [{ name: name ?? "sua matéria", minutes: candidate.numberValue }];
    data.minutesByDiscipline!.push(...rows);
  }
  if (/erros?/i.test(candidate.template)) {
    const rows =
      candidate.form === "aggregated" && examples.length > 0
        ? examples.map((example) => ({
            topic: example.name,
            count: example.value,
            total: example.value,
          }))
        : [
            {
              topic: candidate.topicName ?? undefined,
              discipline: candidate.disciplineName ?? undefined,
              count: candidate.numberValue,
              total: candidate.numberValue,
            },
          ];
    data.recentErrors!.push(...rows);
  }
  return data;
}
