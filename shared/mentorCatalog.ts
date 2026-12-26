import { lastWrongAt } from "./errorNotebook";
/**
 * Catálogo de sinais como dado (P0).
 *
 * Uma linha descreve *o que olhar*; o avaliador do padrão sabe ler. O 251º
 * sinal é uma linha nesta lista, não uma função nova. Todo texto termina em um
 * dos três construtores de ação que já existem no app.
 */
import {
  MENTOR_RELATIONS,
  type MentorCandidateSubject,
  type MentorPreparedAction,
  type MentorRelation,
  type QuestionAttempt,
  type QuestionError,
  type Revision,
  type StudentFactRecord,
  type Topic,
} from "./types";
import type { StudentFactDraft } from "./mentorFacts";
import type { MentorStudentModel } from "./mentorModel";
import {
  catalogMissingActionDemand,
  catalogSkipDemand,
  type MentorMeasureDemand,
} from "./mentorMeasurement";
import { addLocalDays, localDayISO } from "./localDay";
import { suppressesAbsenceCandidate } from "./mentorDeclaredAbsence";
import { buildMentorRevisionBatch } from "./mentorProactiveV2";
import type { MentorDeclaredAbsence } from "./types";
import {
  bankSliceCount,
  planBankMicroSession,
  type MentorBankMeta,
} from "./mentorQuestionBank";
import type { BankTaxonomy } from "./questionBank";

/**
 * Base de questões injetada pelo chamador (o pacote vive no aparelho; o
 * ciclo recebe o resumo de `getBankMetaForMentor`). Sem base, o catálogo
 * se comporta exatamente como antes — nenhum sinal novo, nenhum brake novo.
 */
export type MentorCatalogQuestionBank =
  | MentorBankMeta
  | {
      meta: MentorBankMeta | null;
      taxonomy?: Partial<BankTaxonomy> | null;
      n?: number;
    }
  | null
  | undefined;

function normalizeCatalogQuestionBank(
  input: MentorCatalogQuestionBank,
): {
  meta: MentorBankMeta;
  taxonomy?: Partial<BankTaxonomy> | null;
  n?: number;
} | null {
  if (!input) return null;
  if ("meta" in input) {
    return input.meta?.installed
      ? { meta: input.meta, taxonomy: input.taxonomy, n: input.n }
      : null;
  }
  return input.installed ? { meta: input } : null;
}

export type MentorPattern =
  | "limiar"
  | "delta"
  | "tendencia"
  | "ausencia"
  | "prazo"
  | "contradicao"
  | "razao"
  | "decaimento";

export const MENTOR_REASONS = [
  "prazo",
  "delta",
  "padrao",
  "lacuna",
  "esforco_sem_retorno",
  "oportunidade",
  "compromisso",
] as const;

export type MentorReasonCode = (typeof MENTOR_REASONS)[number];

/** Vocabulário fechado: forma nova de leitura é código, não dado. */
export function isMentorRelation(value: unknown): value is MentorRelation {
  return (MENTOR_RELATIONS as readonly string[]).includes(String(value));
}

export function candidateSubjectKey(subject: MentorCandidateSubject): string {
  return `${subject.kind}:${subject.id}${subject.attribute ? `|${subject.attribute}` : ""}`;
}

export type MentorActionKind = "revisao" | "questoes" | "bloco";

export interface MentorRequirement {
  attribute: string;
  window?: StudentFactRecord["window"];
  test: "gte" | "lte" | "eq" | "present" | "absent";
  value?: number | string | boolean;
}

export interface MentorSignalSpec {
  id: string;
  family:
    | "A"
    | "B"
    | "C"
    | "D"
    | "E"
    | "F"
    | "G"
    | "H"
    | "I"
    | "J"
    | "K"
    | "L"
    | "M"
    | "N";
  pattern: MentorPattern;
  scope: "topic" | "discipline" | "student";
  /** individual: o assunto é um sujeito; agregado: é o padrão em vários. */
  form: "individual" | "aggregated";
  attribute: string;
  window: StudentFactRecord["window"];
  reason: MentorReasonCode;
  materiality: {
    test: "gte" | "lte" | "change" | "absent" | "present";
    value: number;
    unit: string;
  };
  requirements?: MentorRequirement[];
  /** Atributo que fornece o número citado, quando não é o atributo avaliado. */
  numberAttribute?: string;
  /** Janela real do atributo citado, quando difere da janela do sinal. */
  numberWindow?: StudentFactRecord["window"];
  group: "topic" | "discipline" | "student";
  action: MentorActionKind;
  template: string;
  validForMinutes: number;
  enabled: boolean;
  needsField?: string;
}

export interface MentorCandidateExample {
  key: string;
  name: string;
  value: number;
  unit: string;
  attribute: string;
}

export interface MentorCatalogCandidate {
  key: string;
  signalId: string;
  family: MentorSignalSpec["family"];
  pattern: MentorPattern;
  reason: MentorReasonCode;
  group: string;
  topicId?: number;
  disciplineId?: number;
  topicName?: string;
  disciplineName?: string;
  /** Nome que entra no texto; em tópico com dígito, a disciplina. */
  displayTopicName?: string;
  /** Silêncio decidido antes de montar texto (ex.: nome com dígito). */
  precheckRefusal?:
    | "nome_topico_com_digito"
    | "topico_recente"
    | "atributo_ausente"
    | "ausencia_declarada";
  /** Procedência da linha: catálogo curado ou achado promovido (P4). */
  source?: "catalog" | "discovery";
  form: MentorSignalSpec["form"];
  /** Leitura entre duas colunas; ausente em todo sinal unário do P0. */
  relation?: MentorRelation;
  /** Segunda coluna da relação; a primeira continua em `attribute`. */
  attributeB?: string;
  /** Sujeitos citados; unário tem um, relação tem dois ou mais. */
  subjects?: MentorCandidateSubject[];
  attribute: string;
  window: StudentFactRecord["window"];
  /** Valor que representa a materialidade para novidade e score. */
  value: number;
  unit: string;
  factKeys: string[];
  /** Dias locais em que a condição deste candidato foi verdadeira. */
  observedDays: string[];
  facts: StudentFactDraft[];
  evidence: Array<{ field: string; label: string; value: string }>;
  template: string;
  action: MentorActionKind;
  prepared: Exclude<MentorPreparedAction, { type: "atividade" }>;
  urgency: number;
  validUntil: number;
  materialityValue: number;
  materialityThreshold: number;
  numberValue: number;
  /** Atributo real do número que entrou no texto, não o atributo pedido. */
  numberAttribute: string;
  /** Contagem escrita por extenso no agregado, para não estourar números. */
  numberText?: string;
  /** Até três sujeitos do agregado, já na ordem determinística. */
  examples?: MentorCandidateExample[];
  secondNumberValue?: number;
  extra: Record<string, string>;
}

/**
 * 15 linhas do P0, todas com campo que já existe. Os 26 que precisam de campo
 * novo ficam fora, com `needsField` e `enabled: false`, para o teste de catálogo
 * não deixar nenhum deles falar por engano.
 *
 * P1: `razao.minutes_per_hit.discipline.7d` volta quando houver
 * `minutos_por_acerto` por disciplina; sem esse campo, "retorno baixo" é
 * afirmação sem dado e fica fora do P0.
 */
export const MENTOR_SIGNAL_CATALOG: MentorSignalSpec[] = [
  {
    id: "prazo.overdue_queue.student.day",
    family: "A",
    pattern: "limiar",
    scope: "student",
    form: "individual",
    attribute: "overdue_revisions",
    window: "day",
    reason: "prazo",
    materiality: { test: "gte", value: 1, unit: "count" },
    group: "student",
    action: "revisao",
    template:
      "Lote de hoje: {n} {plural:revisão|revisões} de {m} {plural2:tópico vencido|tópicos vencidos}. Comece por {topico}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.errors_30d.topic.30d",
    family: "B",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "errors_30d",
    window: "30d",
    reason: "padrao",
    materiality: { test: "gte", value: 3, unit: "count" },
    group: "topic",
    action: "questoes",
    template:
      "Há erros repetidos em {n} {plural:tópico|tópicos}. Os mais afetados são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.error_cause_dominant.topic.30d",
    family: "B",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "error_cause_dominant",
    window: "30d",
    reason: "padrao",
    materiality: { test: "gte", value: 3, unit: "count" },
    group: "topic",
    action: "questoes",
    template:
      "O erro dominante em {n} {plural:tópico|tópicos} é {causa}. Os mais afetados são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.confidence_errors.topic.30d",
    family: "B",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "confidence_errors",
    window: "30d",
    reason: "padrao",
    materiality: { test: "gte", value: 1, unit: "count" },
    group: "topic",
    action: "questoes",
    template:
      "Você marcou com certeza e errou em {n} {plural:tópico|tópicos}. Os mais afetados são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.accuracy.topic.7d",
    family: "D",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "accuracy",
    window: "7d",
    reason: "lacuna",
    materiality: { test: "lte", value: 40, unit: "pct" },
    requirements: [{ attribute: "questions_resolved", test: "gte", value: 5 }],
    group: "topic",
    action: "questoes",
    template:
      "O acerto está baixo em {n} {plural:tópico|tópicos}. Os mais caros são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "delta.accuracy.topic.7d",
    family: "D",
    pattern: "delta",
    scope: "topic",
    form: "individual",
    attribute: "accuracy_delta",
    window: "7d",
    reason: "delta",
    materiality: { test: "change", value: 5, unit: "pct" },
    requirements: [{ attribute: "questions_resolved", test: "gte", value: 5 }],
    group: "topic",
    action: "questoes",
    template:
      "O acerto em {topico} caiu {n} {plural:ponto|pontos} nesta semana. Separei as questões que você errou.",
    validForMinutes: 7 * 24 * 60,
    enabled: true,
  },
  {
    id: "tendencia.accuracy.topic.30d",
    family: "D",
    pattern: "tendencia",
    scope: "topic",
    form: "individual",
    attribute: "trend",
    window: "30d",
    reason: "delta",
    materiality: { test: "gte", value: 3, unit: "count" },
    requirements: [{ attribute: "trend", test: "eq", value: "caindo" }],
    group: "topic",
    action: "questoes",
    template:
      "{topico} caiu nas últimas {n} {plural:leitura|leituras}. Vale parar e revisar o ponto.",
    validForMinutes: 7 * 24 * 60,
    enabled: true,
  },
  {
    id: "oportunidade.accuracy.topic.7d",
    family: "D",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "accuracy",
    window: "7d",
    reason: "oportunidade",
    materiality: { test: "lte", value: 60, unit: "pct" },
    requirements: [
      { attribute: "accuracy", test: "gte", value: 40 },
      { attribute: "questions_resolved", test: "lte", value: 14 },
    ],
    group: "topic",
    action: "questoes",
    template:
      "{n} {plural:tópico|tópicos} {plural:está|estão} perto de virar. Os mais próximos são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.incidencia.topic.all",
    family: "D",
    pattern: "limiar",
    scope: "topic",
    form: "aggregated",
    attribute: "incidencia",
    window: "all",
    reason: "lacuna",
    materiality: { test: "gte", value: 60, unit: "pct" },
    requirements: [{ attribute: "accuracy", test: "lte", value: 55 }],
    numberAttribute: "accuracy",
    numberWindow: "7d",
    group: "topic",
    action: "questoes",
    template:
      "A incidência é alta e o acerto está baixo em {n} {plural:tópico|tópicos}. Os mais caros são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.days_without_study.student.day",
    family: "E",
    pattern: "limiar",
    scope: "student",
    form: "individual",
    attribute: "days_without_study",
    window: "day",
    reason: "lacuna",
    materiality: { test: "gte", value: 2, unit: "days" },
    group: "student",
    action: "bloco",
    template:
      "Faz {n} {plural:dia|dias} sem estudar. Uma revisão curta hoje já recoloca o ritmo.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "contradicao.daily_goal_minutes.student.day",
    family: "E",
    pattern: "contradicao",
    scope: "student",
    form: "individual",
    attribute: "declared_fact",
    window: "all",
    reason: "compromisso",
    materiality: { test: "gte", value: 10, unit: "minutes" },
    requirements: [
      { attribute: "daily_goal_minutes", test: "present" },
      { attribute: "declared_fact", test: "present" },
    ],
    group: "student",
    action: "bloco",
    template:
      "Você disse que queria {n} {plural:minuto|minutos} por dia; sua meta está em {m}. Vale ajustar o plano.",
    validForMinutes: 7 * 24 * 60,
    enabled: true,
  },
  {
    id: "prazo.days_to_exam.student.day",
    family: "E",
    pattern: "prazo",
    scope: "student",
    form: "individual",
    attribute: "days_to_exam",
    window: "day",
    reason: "prazo",
    materiality: { test: "lte", value: 7, unit: "days" },
    group: "student",
    action: "bloco",
    template:
      "{plural:Falta|Faltam} {n} {plural:dia|dias} para a prova. O bloco de hoje já conta.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "decaimento.recall_rating_recent.topic.all",
    family: "A",
    pattern: "decaimento",
    scope: "topic",
    form: "aggregated",
    attribute: "recall_rating_recent",
    window: "all",
    reason: "lacuna",
    materiality: { test: "lte", value: 2, unit: "count" },
    group: "topic",
    action: "revisao",
    template:
      "No recall, {n} {plural:tópico|tópicos} {plural:pede|pedem} revisão. Os mais afetados são {exemplos}.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
  {
    id: "ausencia.revisions.topic.all",
    family: "A",
    pattern: "ausencia",
    scope: "topic",
    form: "aggregated",
    attribute: "revisions_count",
    window: "all",
    reason: "lacuna",
    materiality: { test: "absent", value: 0, unit: "count" },
    requirements: [{ attribute: "studied", test: "present", value: true }],
    group: "topic",
    action: "bloco",
    template:
      "{n} {plural:tópico|tópicos} {plural:foi|foram} {plural:estudado|estudados} e nunca {plural:voltou|voltaram}. Os mais antigos são {exemplos}.",
    validForMinutes: 7 * 24 * 60,
    enabled: true,
  },
  {
    id: "limiar.streak.student.day",
    family: "E",
    pattern: "limiar",
    scope: "student",
    form: "individual",
    attribute: "streak",
    window: "day",
    reason: "compromisso",
    materiality: { test: "gte", value: 3, unit: "count" },
    group: "student",
    action: "bloco",
    template: "Sua sequência está em {n}. Um bloco curto hoje mantém o ritmo.",
    validForMinutes: 24 * 60,
    enabled: true,
  },
];

export type MentorPatternEvaluator = (
  value: number,
  samples: number,
  spec: MentorSignalSpec,
) => boolean;

/** Oito avaliadores, um por padrão. O catálogo só declara qual deles usar. */
export const MENTOR_PATTERN_EVALUATORS: Record<
  MentorPattern,
  MentorPatternEvaluator
> = {
  limiar: (value, _samples, spec) =>
    spec.materiality.test === "gte"
      ? value >= spec.materiality.value
      : value <= spec.materiality.value,
  delta: (value, _samples, spec) => Math.abs(value) >= spec.materiality.value,
  tendencia: (_value, samples, spec) => samples >= spec.materiality.value,
  ausencia: (value) => value === 0,
  prazo: (value, _samples, spec) =>
    spec.materiality.test === "lte"
      ? value <= spec.materiality.value
      : value >= spec.materiality.value,
  contradicao: () => true,
  razao: (value, _samples, spec) => value >= spec.materiality.value,
  decaimento: (value, _samples, spec) => value <= spec.materiality.value,
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function endOfLocalDay(now: number): number {
  const date = new Date(now);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
  ).getTime();
}

function factFor(
  facts: StudentFactDraft[],
  attribute: string,
  window?: StudentFactRecord["window"],
  scope?: StudentFactRecord["scope"],
  subjectId?: number | null,
): StudentFactDraft | undefined {
  return facts.find(
    (fact) =>
      fact.attribute === attribute &&
      (!window || fact.window === window) &&
      (!scope || fact.scope === scope) &&
      (subjectId == null || fact.subjectId === subjectId) &&
      fact.value != null,
  );
}

function requirementMet(
  facts: StudentFactDraft[],
  requirement: MentorRequirement,
  scope: StudentFactRecord["scope"],
  subjectId: number | null,
): boolean {
  const fact = factFor(
    facts,
    requirement.attribute,
    requirement.window,
    scope,
    subjectId,
  );
  if (!fact) return false;
  if (requirement.test === "present")
    return fact.value != null && fact.value !== false;
  if (requirement.test === "absent")
    return fact.value == null || Number(fact.value) === 0;
  if (requirement.test === "eq")
    return String(fact.value) === String(requirement.value);
  const value = Number(fact.value);
  const target = Number(requirement.value);
  if (!Number.isFinite(value) || !Number.isFinite(target)) return false;
  return requirement.test === "gte" ? value >= target : value <= target;
}

function materialityMet(
  spec: MentorSignalSpec,
  value: unknown,
  samples: number,
): boolean {
  if (value == null && spec.pattern !== "ausencia") return false;
  if (spec.pattern === "contradicao") return true;
  if (spec.attribute === "error_cause_dominant") {
    return samples >= spec.materiality.value;
  }
  const numeric = Number(value);
  if (spec.materiality.test === "present") return true;
  if (spec.materiality.test === "absent")
    return numeric === 0 || String(value).trim() === "";
  if (!Number.isFinite(numeric)) return false;
  return MENTOR_PATTERN_EVALUATORS[spec.pattern](numeric, samples, spec);
}

function displayValue(fact: StudentFactDraft): string {
  const value = fact.value;
  if (value == null) return "";
  if (fact.unit === "pct") return `${Math.round(Number(value))}%`;
  if (fact.unit === "days") return `${Math.round(Number(value))} dias`;
  if (fact.unit === "minutes") return `${Math.round(Number(value))} minutos`;
  return String(value);
}

function candidateFor(
  spec: MentorSignalSpec,
  primary: StudentFactDraft,
  facts: StudentFactDraft[],
  model: MentorStudentModel,
  raw: {
    revisions: Revision[];
    errors: QuestionError[];
    attempts?: QuestionAttempt[];
    topics?: Topic[];
    now: number;
    measurements?: MentorMeasureDemand[];
    questionBank?: MentorCatalogQuestionBank;
  },
): MentorCatalogCandidate | null {
  const numberFact = spec.numberAttribute
    ? factFor(
        facts,
        spec.numberAttribute,
        spec.numberWindow ?? spec.window,
        primary.scope,
        primary.subjectId,
      )
    : primary;
  const numberAttributeMissing = Boolean(spec.numberAttribute && !numberFact);
  const supported = (spec.requirements ?? []).every((requirement) =>
    requirementMet(facts, requirement, primary.scope, primary.subjectId),
  );
  if (!supported && !numberAttributeMissing) return null;
  if (!materialityMet(spec, primary.value, primary.samples)) return null;

  const today = localDayISO(new Date(raw.now));
  // Lote viável de hoje (prioritizeReviews): o catálogo fala o lote e o
  // tópico prioritário, nunca o total bruto nem o tópico mais antigo.
  const queueBatch =
    spec.id === "prazo.overdue_queue.student.day"
      ? buildMentorRevisionBatch({
          revisions: raw.revisions,
          topics: (raw.topics ?? []).map((topic) => ({
            id: topic.id,
            name: topic.name,
            disciplineId: topic.disciplineId,
            performance: (topic as any).performance,
          })),
          disciplines: [],
          today,
        })
      : undefined;
  const queueRevision =
    spec.id === "prazo.overdue_queue.student.day"
      ? (raw.revisions.find(
          (revision) => revision.topicId === queueBatch?.topTopicId,
        ) ??
        raw.revisions
          .filter(
            (revision) =>
              !revision.completed &&
              !revision.ignored &&
              revision.scheduledDate <= today,
          )
          .sort(
            (a, b) =>
              a.scheduledDate.localeCompare(b.scheduledDate) ||
              a.topicId - b.topicId ||
              a.id - b.id,
          )[0])
      : undefined;
  if (spec.id === "prazo.overdue_queue.student.day" && !queueRevision) {
    return null;
  }
  const queueCount = queueBatch?.batchToday ?? 0;
  const queueTopic = queueRevision
    ? model.topics.find((item) => item.topicId === queueRevision.topicId)
    : undefined;
  const topic =
    primary.scope === "topic"
      ? model.topics.find((item) => item.topicId === primary.subjectId)
      : queueTopic;
  const discipline =
    primary.scope === "discipline"
      ? model.topics.find((item) => item.disciplineId === primary.subjectId)
      : topic;
  const group =
    spec.group === "topic" && topic
      ? `topic:${topic.topicId}`
      : spec.group === "discipline" && discipline
        ? `discipline:${discipline.disciplineId}`
        : "student";
  const subjects: MentorCandidateSubject[] = [
    topic
      ? {
          kind: "topic",
          id: topic.topicId,
          name: topic.topicName,
          attribute: spec.attribute,
        }
      : discipline
        ? {
            kind: "discipline",
            id: discipline.disciplineId,
            name: discipline.disciplineName,
            attribute: spec.attribute,
          }
        : { kind: "student", id: "student", attribute: spec.attribute },
  ];
  const prepared = prepareAction({
    action: spec.action,
    topicId: topic?.topicId,
    topicName: topic?.topicName,
    disciplineName: discipline?.disciplineName,
    questionBank: raw.questionBank,
    topicIds:
      topic && spec.group === "discipline"
        ? model.topics
            .filter((item) => item.disciplineId === topic.disciplineId)
            .map((item) => item.topicId)
        : undefined,
    revisions: raw.revisions,
    errors: raw.errors,
    attempts: raw.attempts,
    window: spec.window,
    now: raw.now,
    today,
  });
  if (!prepared) {
    // O achado morre aqui, antes de virar candidato: registra a falta de ação.
    raw.measurements?.push(catalogMissingActionDemand(spec, subjects, today));
    return null;
  }

  let numberValue = spec.numberAttribute
    ? numberFact
      ? Number(numberFact.value)
      : 0
    : Number(primary.value);
  let numberAttribute =
    spec.numberAttribute ?? numberFact?.attribute ?? primary.attribute;
  let secondNumberValue: number | undefined;
  if (spec.pattern === "contradicao") {
    const goal = factFor(facts, "daily_goal_minutes", "day");
    const declared = Number(String(primary.value).match(/\d+/)?.[0]);
    if (!goal || !Number.isFinite(declared)) return null;
    const goalValue = Number(goal.value);
    if (!Number.isFinite(goalValue)) return null;
    const difference = declared - goalValue;
    if (difference < spec.materiality.value) return null;
    numberValue = declared;
    secondNumberValue = goalValue;
  } else if (spec.pattern === "tendencia") {
    numberValue = Math.max(1, primary.samples);
  } else if (spec.attribute === "error_cause_dominant") {
    const errors = factFor(
      facts,
      "errors_30d",
      "30d",
      primary.scope,
      primary.subjectId,
    );
    numberValue = Number(errors?.value ?? primary.samples);
    numberAttribute = "errors_30d";
  } else if (spec.pattern === "ausencia") {
    numberValue = 0;
  }
  if (spec.id === "prazo.overdue_queue.student.day") {
    numberValue = queueCount;
    secondNumberValue = queueBatch?.dueTopics ?? queueCount;
  }
  if (!Number.isFinite(numberValue)) return null;

  const factKeys = [
    primary.key,
    ...(queueTopic
      ? facts
          .filter(
            (fact) =>
              fact.attribute === "overdue_revisions" &&
              fact.scope === "topic" &&
              fact.subjectId === queueTopic.topicId,
          )
          .slice(0, 1)
          .map((fact) => fact.key)
      : []),
    ...(spec.numberAttribute && numberFact ? [numberFact.key] : []),
    ...(spec.pattern === "contradicao"
      ? facts
          .filter(
            (fact) =>
              fact.attribute === "daily_goal_minutes" &&
              fact.scope === "student",
          )
          .map((fact) => fact.key)
      : []),
  ];
  const support = facts.find(
    (fact) =>
      fact.key !== primary.key &&
      fact.scope === primary.scope &&
      fact.subjectId === primary.subjectId &&
      fact.attribute === "accuracy" &&
      fact.value != null,
  );
  const uniqueFactKeys = [
    ...new Set([...factKeys, ...(support ? [support.key] : [])]),
  ];
  const citations = uniqueFactKeys
    .map((key) => facts.find((fact) => fact.key === key))
    .filter((fact): fact is StudentFactDraft => Boolean(fact))
    .map((fact) => ({
      field: fact.source,
      label:
        fact.attribute === "declared_fact"
          ? "O que você contou"
          : fact.attribute.replaceAll("_", " "),
      value:
        fact.attribute === "declared_fact"
          ? String(fact.value)
          : `${displayValue(fact)}${topic ? ` em ${topic.topicName}` : ""}`,
    }));

  const extra: Record<string, string> = {};
  if (primary.attribute === "error_cause_dominant") {
    extra.causa = String(primary.value);
  }

  const topicHasDigit = /\d/.test(topic?.topicName ?? "");
  const disciplineHasDigit = /\d/.test(discipline?.disciplineName ?? "");
  const displayTopicName = topicHasDigit
    ? discipline?.disciplineName
    : topic?.topicName;
  const rawTopic = topic
    ? raw.topics?.find((item) => item.id === topic.topicId)
    : undefined;
  const topicAgeDays =
    rawTopic?.createdAt != null
      ? (raw.now - Date.parse(rawTopic.createdAt)) / 86_400_000
      : Number.POSITIVE_INFINITY;
  const precheckRefusal = numberAttributeMissing
    ? ("atributo_ausente" as const)
    : spec.reason === "lacuna" && topic && topicAgeDays < 3
      ? ("topico_recente" as const)
      : topicHasDigit && disciplineHasDigit
        ? ("nome_topico_com_digito" as const)
        : undefined;

  const urgencyBase =
    spec.reason === "prazo"
      ? 0.9
      : spec.reason === "compromisso"
        ? 0.82
        : spec.reason === "padrao"
          ? 0.7
          : spec.reason === "delta"
            ? 0.65
            : spec.reason === "esforco_sem_retorno"
              ? 0.6
              : spec.reason === "lacuna"
                ? 0.55
                : 0.5;
  const urgency = clamp01(
    urgencyBase +
      (primary.attribute === "overdue_revisions" && numberValue >= 7
        ? 0.1
        : 0) +
      (model.daysToExam != null && model.daysToExam <= 7 ? 0.08 : 0),
  );
  const observedDays = [
    ...new Set([
      ...(primary.history ?? [])
        .filter((entry) => materialityMet(spec, entry.value, primary.samples))
        .map((entry) => entry.day),
      ...(materialityMet(spec, primary.value, primary.samples) ? [today] : []),
    ]),
  ].sort();

  return {
    key: `${spec.id}#${group}`,
    signalId: spec.id,
    family: spec.family,
    pattern: spec.pattern,
    reason: spec.reason,
    group,
    topicId: topic?.topicId,
    disciplineId: discipline?.disciplineId,
    topicName: topic?.topicName,
    disciplineName: discipline?.disciplineName,
    displayTopicName,
    precheckRefusal,
    source: "catalog",
    form: spec.form,
    subjects,
    attribute: spec.attribute,
    window: spec.window,
    value: Math.abs(numberValue),
    unit: spec.materiality.unit,
    factKeys: uniqueFactKeys,
    observedDays,
    facts: facts.filter((fact) => uniqueFactKeys.includes(fact.key)),
    evidence: citations,
    template: spec.template,
    action: spec.action,
    prepared:
      spec.id === "prazo.overdue_queue.student.day" && queueBatch
        ? {
            ...prepared,
            count: queueBatch.batchToday,
            ...("revisionIds" in prepared
              ? {
                  revisionIds: prepared.revisionIds.slice(
                    0,
                    queueBatch.batchToday,
                  ),
                }
              : {}),
          }
        : prepared,
    urgency,
    validUntil: Math.min(
      endOfLocalDay(raw.now),
      raw.now + Math.max(1, spec.validForMinutes) * 60_000,
    ),
    materialityValue: Math.abs(
      spec.pattern === "contradicao"
        ? numberValue - (secondNumberValue ?? 0)
        : spec.numberAttribute
          ? Number(primary.value)
          : numberValue,
    ),
    materialityThreshold: spec.materiality.value,
    numberValue: Math.abs(numberValue),
    numberAttribute,
    secondNumberValue,
    extra,
  };
}

function exampleName(candidate: MentorCatalogCandidate): string {
  return (
    candidate.displayTopicName ??
    candidate.topicName ??
    candidate.disciplineName ??
    "seu ponto"
  );
}

function exampleText(
  spec: MentorSignalSpec,
  candidate: MentorCatalogCandidate,
  index: number,
  allowNumbers: boolean,
): string {
  const name = exampleName(candidate);
  if (!allowNumbers || index >= 1) return name;
  if (spec.attribute === "minutes_by_discipline_7d") {
    return `${name} com ${Math.round(candidate.numberValue)} minutos`;
  }
  if (spec.materiality.unit === "pct") {
    return `${name} com ${Math.round(candidate.numberValue)}%`;
  }
  return name;
}

function joinExamples(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "seu ponto";
  if (parts.length === 2) return `${parts[0]} e ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`;
}

function worstFirst(
  spec: MentorSignalSpec,
  a: MentorCatalogCandidate,
  b: MentorCatalogCandidate,
): number {
  const lowerIsWorse =
    spec.materiality.test === "lte" ||
    spec.materiality.test === "absent" ||
    spec.attribute === "incidencia";
  const aRatio = a.materialityValue / Math.max(1, a.materialityThreshold);
  const bRatio = b.materialityValue / Math.max(1, b.materialityThreshold);
  if (aRatio !== bRatio) {
    return lowerIsWorse ? aRatio - bRatio : bRatio - aRatio;
  }
  return a.key.localeCompare(b.key);
}

/**
 * Um padrão que cai em muitos sujeitos é uma observação sobre o aluno.
 * O grupo é o sinal; o texto leva a contagem e até três exemplos; a ação
 * aponta o pior sujeito. Nada aqui conta ciclo nem dia.
 */
function aggregateCandidateFor(
  spec: MentorSignalSpec,
  facts: StudentFactDraft[],
  model: MentorStudentModel,
  raw: {
    revisions: Revision[];
    errors: QuestionError[];
    attempts?: QuestionAttempt[];
    topics?: Topic[];
    now: number;
    measurements?: MentorMeasureDemand[];
    questionBank?: MentorCatalogQuestionBank;
  },
): MentorCatalogCandidate | null {
  const built = facts
    .filter(
      (fact) =>
        fact.attribute === spec.attribute &&
        fact.window === spec.window &&
        fact.scope === spec.scope,
    )
    .map((fact) => candidateFor(spec, fact, facts, model, raw))
    .filter((candidate): candidate is MentorCatalogCandidate =>
      Boolean(candidate),
    );
  const missing = built.filter(
    (candidate) => candidate.precheckRefusal === "atributo_ausente",
  );
  const items = built
    .filter((candidate) => !candidate.precheckRefusal)
    .sort((a, b) => worstFirst(spec, a, b));
  if (items.length === 0) {
    if (missing.length === 0) return null;
    return {
      ...missing[0],
      key: `${spec.id}#signal:${spec.id}`,
      group: `signal:${spec.id}`,
      precheckRefusal: "atributo_ausente",
    };
  }

  const worst = items[0];
  const examples: MentorCatalogCandidate[] = [];
  const exampleNames = new Set<string>();
  for (const item of items) {
    const name = exampleName(item);
    if (exampleNames.has(name)) continue;
    exampleNames.add(name);
    examples.push(item);
    if (examples.length === 3) break;
  }
  const count = items.length;
  const numberText = String(count);
  const allowExampleNumbers = true;
  const renderedExamples = joinExamples(
    examples.map((candidate, index) =>
      exampleText(spec, candidate, index, allowExampleNumbers),
    ),
  );
  const factKeys = [...new Set(items.flatMap((item) => item.factKeys))];
  const allFacts = [
    ...new Map(
      items.flatMap((item) => item.facts).map((fact) => [fact.key, fact]),
    ).values(),
  ];
  const observedDays = [
    ...new Set(items.flatMap((item) => item.observedDays)),
  ].sort();
  const subjects = [
    ...new Map(
      items
        .flatMap((item) => item.subjects ?? [])
        .map((subject) => [candidateSubjectKey(subject), subject]),
    ).values(),
  ];
  const group = `signal:${spec.id}`;

  return {
    ...worst,
    key: `${spec.id}#${group}`,
    group,
    form: "aggregated",
    subjects,
    factKeys,
    facts: allFacts,
    observedDays,
    template: spec.template,
    prepared: worst.prepared,
    numberValue: count,
    numberText,
    examples: examples.map((candidate) => ({
      key: candidate.key,
      name: exampleName(candidate),
      value: candidate.numberValue,
      unit: candidate.unit,
      attribute: candidate.numberAttribute,
    })),
    extra: { ...worst.extra, exemplos: renderedExamples },
  };
}

function prepareAction(input: {
  action: MentorActionKind;
  topicId?: number;
  topicIds?: number[];
  topicName?: string;
  disciplineName?: string;
  questionBank?: MentorCatalogQuestionBank;
  revisions: Revision[];
  errors: QuestionError[];
  attempts?: QuestionAttempt[];
  /** Janela do próprio sinal; a ação não pode oferecer material de 30 num sinal de 7. */
  window: StudentFactRecord["window"];
  now: number;
  today: string;
}): Exclude<MentorPreparedAction, { type: "atividade" }> | null {
  const open = input.revisions
    .filter(
      (revision) =>
        !revision.completed &&
        !revision.ignored &&
        revision.scheduledDate <= input.today &&
        (input.topicId == null || revision.topicId === input.topicId) &&
        (!input.topicIds || input.topicIds.includes(revision.topicId)),
    )
    .sort(
      (a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate) ||
        a.topicId - b.topicId ||
        a.id - b.id,
    );

  const errors = input.errors
    .filter(
      (error) =>
        error.reviewState !== "superado" &&
        (!input.topicIds || input.topicIds.includes(error.topicId)) &&
        (!lastWrongAt(error) ||
          lastWrongAt(error) >=
            new Date(input.now - 30 * 86_400_000).toISOString()) &&
        (input.topicId == null || error.topicId === input.topicId),
    )
    .sort((a, b) => lastWrongAt(b).localeCompare(lastWrongAt(a)));

  if (input.action === "revisao") {
    if (open.length === 0) return null;
    return {
      type: "revisao",
      revisionIds: open.map((revision) => revision.id),
      count: open.length,
      route:
        input.topicId != null
          ? `/revisions?topicId=${input.topicId}`
          : "/revisions",
    };
  }
  if (input.action === "questoes") {
    const route =
      input.topicId != null
        ? `/question-session?topicId=${input.topicId}`
        : "/question-session";
    // Caderno primeiro: erro daquele assunto mantém o comportamento de sempre.
    if (errors.length > 0) {
      return {
        type: "questoes",
        questionErrorIds: errors.map((error) => error.id),
        count: errors.length,
        route,
      };
    }
    // Sem linha de caderno no assunto, as tentativas viram o material. Sem id
    // de questão não há o que separar, e `pretest` é diagnóstico, não acurácia.
    // Janela do próprio sinal. `all` não tem corte; `14d`, `90d` e afins
    // valem o número que carregam, nunca um 30 fixo.
    const windowDays =
      input.window === "all"
        ? null
        : input.window === "day"
          ? 1
          : Number(String(input.window).replace("d", "")) || 30;
    const windowStart =
      windowDays == null
        ? null
        : new Date(input.now - windowDays * 86_400_000).toISOString();
    const resolved = new Set(
      input.errors
        .filter((e) => e.reviewState === "superado" && e.questionId)
        .map((e) => e.questionId),
    );
    const wrong = (input.attempts ?? []).filter(
      (attempt) =>
        attempt.answered === true &&
        attempt.correct === false &&
        attempt.context !== "pretest" &&
        typeof attempt.questionId === "string" &&
        attempt.questionId.trim() !== "" &&
        !resolved.has(attempt.questionId) &&
        (input.topicId == null || attempt.topicId === input.topicId) &&
        (!input.topicIds || input.topicIds.includes(attempt.topicId ?? -1)) &&
        (windowStart == null ||
          !attempt.createdAt ||
          attempt.createdAt >= windowStart),
    );
    if (wrong.length > 0) {
      return {
        type: "questoes",
        questionErrorIds: [],
        count: wrong.length,
        route,
      };
    }
    // Sem material do tópico (nem caderno, nem tentativa errada): a base
    // própria destrava o sinal com uma micro-sessão da fatia, quando
    // instalada e com contagem conhecida positiva. Fatia de assunto sem
    // contagem no resumo relaxa para a disciplina antes de desistir.
    // Sem base, o sinal morre como sempre morreu — nada muda.
    const bank = normalizeCatalogQuestionBank(input.questionBank);
    if (!bank) return null;
    const session = planBankMicroSession({
      topicName: input.topicName,
      disciplineName: input.disciplineName,
      n: bank.n,
      taxonomy: bank.taxonomy,
    });
    const sliceCount = bankSliceCount(bank.meta, session.filter);
    if (sliceCount != null && sliceCount > 0) {
      return {
        type: "questoes",
        questionErrorIds: [],
        count: Math.min(session.n, sliceCount),
        route: session.route,
      };
    }
    if (sliceCount == null && session.filter.assuntos?.length) {
      const relaxed = planBankMicroSession({
        disciplineName: input.disciplineName,
        disciplina: session.filter.disciplinas?.[0],
        n: bank.n,
        taxonomy: bank.taxonomy,
      });
      const relaxedCount = bankSliceCount(bank.meta, relaxed.filter);
      if (relaxedCount != null && relaxedCount > 0) {
        return {
          type: "questoes",
          questionErrorIds: [],
          count: Math.min(relaxed.n, relaxedCount),
          route: session.route,
        };
      }
      return null;
    }
    return null;
  }
  if (open.length === 0) return null;
  return {
    type: "bloco",
    revisionIds: open.slice(0, 3).map((revision) => revision.id),
    count: Math.min(3, open.length),
    minutes: 25,
    route: "/guided",
  };
}

/**
 * Demanda de campo no pulo do catálogo: só linha viva que pede campo novo.
 * Linha desligada (`enabled: false`) não vira demanda, mesmo com `needsField`.
 */
export function skippedFieldDemand(
  spec: MentorSignalSpec,
  now: number,
): MentorMeasureDemand | null {
  if (!spec.enabled || !spec.needsField) return null;
  return catalogSkipDemand(spec, spec.needsField, localDayISO(new Date(now)));
}

/** Avalia o catálogo inteiro. A ordem é determinística. */
export function buildCatalogCandidates(input: {
  facts: StudentFactDraft[];
  model: MentorStudentModel;
  revisions: Revision[];
  errors: QuestionError[];
  attempts?: QuestionAttempt[];
  topics?: Topic[];
  now: number;
  /** Fatos declarados vivos; nenhum vira fato observado. */
  declaredAbsences?: MentorDeclaredAbsence[];
  /** Trilha de "medir a seguir": descartes do ciclo (sem campo, sem ação). */
  measurements?: MentorMeasureDemand[];
  /**
   * Resumo da base de questões injetado pelo chamador. Com base instalada,
   * sinal de questões sem material do tópico ganha micro-sessão da fatia;
   * sem base, comportamento idêntico ao anterior.
   */
  questionBank?: MentorCatalogQuestionBank;
}): MentorCatalogCandidate[] {
  const candidates: MentorCatalogCandidate[] = [];
  for (const spec of MENTOR_SIGNAL_CATALOG) {
    if (!spec.enabled || spec.needsField) {
      const demand = skippedFieldDemand(spec, input.now);
      if (demand) input.measurements?.push(demand);
      continue;
    }
    if (spec.form === "aggregated") {
      const aggregate = aggregateCandidateFor(
        spec,
        input.facts,
        input.model,
        input,
      );
      if (aggregate) candidates.push(aggregate);
      continue;
    }
    const subjects = new Set<string>();
    for (const fact of input.facts) {
      if (fact.attribute !== spec.attribute) continue;
      if (fact.window !== spec.window) continue;
      if (spec.scope !== fact.scope) continue;
      if (subjects.has(fact.key)) continue;
      subjects.add(fact.key);
      let candidate = candidateFor(spec, fact, input.facts, input.model, input);
      if (
        candidate &&
        suppressesAbsenceCandidate(candidate, input.declaredAbsences ?? [])
      ) {
        candidate = { ...candidate, precheckRefusal: "ausencia_declarada" };
      }
      if (candidate) candidates.push(candidate);
    }
  }
  return candidates.sort(
    (a, b) =>
      b.materialityValue / Math.max(1, b.materialityThreshold) -
        a.materialityValue / Math.max(1, a.materialityThreshold) ||
      a.key.localeCompare(b.key),
  );
}

/** Renderiza o molde com os valores que vieram dos fatos citados. */
export function renderCatalogTemplate(
  candidate: MentorCatalogCandidate,
): string {
  const template = candidate.template
    .replace(
      /\{plural2:([^|}]+)\|([^}]+)\}/g,
      (_match, one: string, many: string) =>
        candidate.secondNumberValue === 1 ? one : many,
    )
    .replace(
      /\{plural:([^|}]+)\|([^}]+)\}/g,
      (_match, one: string, many: string) =>
        candidate.numberValue === 1 ? one : many,
    );
  return template
    .replaceAll("{n}", candidate.numberText ?? String(candidate.numberValue))
    .replaceAll("{m}", String(candidate.secondNumberValue ?? 0))
    .replaceAll(
      "{topico}",
      candidate.displayTopicName ?? candidate.topicName ?? "esse ponto",
    )
    .replaceAll("{materia}", candidate.disciplineName ?? "sua matéria")
    .replaceAll("{causa}", candidate.extra.causa ?? "um padrão")
    .replaceAll("{exemplos}", candidate.extra.exemplos ?? "seus pontos");
}

/** Teste de catálogo: molde não pode ter dígito decorativo fora de {n}/{m}. */
export function catalogTemplateIssue(template: string): string | null {
  const stripped = template
    .replaceAll("{n}", "")
    .replaceAll("{m}", "")
    .replaceAll("{exemplos}", "")
    .replace(/\{plural2?:[^}]+\}/g, "");
  return /\d/.test(stripped) ? "dígito fora de {n}/{m}" : null;
}

/** Validade usada pelo teste de prazo. */
export function catalogNextDay(now: number): string {
  return addLocalDays(localDayISO(new Date(now)), 1);
}
