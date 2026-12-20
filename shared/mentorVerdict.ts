/**
 * Veredito do catálogo: função pura, sem storage, rede ou IA.
 *
 * Ordem do dono vigente: sem cooldown, sem silêncio, sem teto/janela
 * calando. Todo candidato com fato real e ação preparada fala no ciclo —
 * um por grupo, todos os grupos. sem_delta/repetido/descanso/persistência
 * viraram SCORE (ordenação), não portão: fato que não mudou continua
 * fato. Só calam: sem fato, sem ação, razão inválida, sem materialidade
 * e ausência declarada pelo aluno. Dia da prova não cala ninguém aqui
 * (quem decide é o despacho, e só para recado comum planejado).
 */
import type { StudentFactRecord } from "./types";
import type { MentorCatalogCandidate, MentorReasonCode } from "./mentorCatalog";
import { MENTOR_REASONS, renderCatalogTemplate } from "./mentorCatalog";
import { rejectionDemand, type MentorMeasureDemand } from "./mentorMeasurement";
import { localDayISO } from "./localDay";

export const MENTOR_REFUSALS = [
  "sem_fato",
  "sem_acao",
  "razao_invalida",
  "sem_materialidade",
  "sem_persistencia",
  "sem_delta",
  "repetido",
  "silencioso",
  "ritmo",
  "disjuntor",
  "nome_topico_com_digito",
  "topico_recente",
  "atributo_ausente",
  "ausencia_declarada",
] as const;

export type MentorRefusal = (typeof MENTOR_REFUSALS)[number];

/** Persistência ratificada pelo CTO: dias locais, acumulados, com frescor. */
export const MENTOR_PERSISTENCE: Record<
  MentorReasonCode,
  { days: number; windowDays: number }
> = {
  prazo: { days: 1, windowDays: 0 },
  padrao: { days: 3, windowDays: 30 },
  delta: { days: 2, windowDays: 14 },
  compromisso: { days: 2, windowDays: 7 },
  esforco_sem_retorno: { days: 2, windowDays: 14 },
  oportunidade: { days: 3, windowDays: 21 },
  lacuna: { days: 3, windowDays: 21 },
};

export interface MentorDeliveryHistory {
  group: string;
  attribute: string;
  value: number;
  at: string;
  /** Par (agrupamento, razão); ausente em histórico antigo, que ainda casa. */
  reason?: string;
  /** Agregado: contagem de sujeitos entregue naquela vez. */
  count?: number | null;
}

export interface MentorReactionHistory {
  group: string;
  kind: "accepted" | "dismissed" | "snoozed";
  at: string;
}

export interface MentorVerdictInput {
  cycleId: string;
  now: number;
  daysToExam?: number;
  candidates: MentorCatalogCandidate[];
  facts: StudentFactRecord[];
  deliveries: MentorDeliveryHistory[];
  reactions?: MentorReactionHistory[];
  /** Disjuntor técnico: 24/dia, nunca um teto de produto. */
  disjuntor: { deliveriesToday: number; maxPerDay: number };
  /** 1 mensagem por ciclo; o ciclo não roda mais de uma vez a cada 15 min. */
  cycleDelivered?: number;
}

export interface MentorVerdictChoice {
  candidateKey: string;
  group: string;
  reason: MentorReasonCode;
  factKeys: string[];
  text: string;
  source: "template";
  /** Preservados para o P4; não mudam nenhuma decisão do P0. */
  relation?: MentorCatalogCandidate["relation"];
  subjects?: MentorCatalogCandidate["subjects"];
  score: number;
  candidate: MentorCatalogCandidate;
}

export interface MentorVerdictRejection {
  candidateKey: string;
  reason: MentorRefusal;
  /** Trilha de "medir a seguir"; só sem_fato e sem_acao carregam. */
  measurement?: MentorMeasureDemand;
}

export interface MentorVerdict {
  action: "speak" | "silence";
  /** Primeiro da ordem (compatibilidade); `choices` traz todos. */
  chosen?: MentorVerdictChoice;
  /** Todos os grupos com fato, um por grupo, em ordem de score. */
  choices: MentorVerdictChoice[];
  rejected: MentorVerdictRejection[];
  contextHash: string;
  cycleId: string;
}

const DAY = 86_400_000;
/** Descanso do agregado por par (agrupamento, razão), ratificado pelo CTO. */
const AGGREGATE_REST_DAYS = 14;
const REASON_WEIGHT: Record<MentorReasonCode, number> = {
  prazo: 0.9,
  compromisso: 0.85,
  padrao: 0.7,
  delta: 0.65,
  esforco_sem_retorno: 0.6,
  lacuna: 0.55,
  oportunidade: 0.5,
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function windowMs(window: StudentFactRecord["window"]): number {
  if (window === "day") return DAY;
  if (window === "7d") return 7 * DAY;
  if (window === "30d") return 30 * DAY;
  if (window === "90d") return 90 * DAY;
  return 365 * DAY;
}

function ageMs(iso: string, now: number): number {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(0, now - at) : Number.POSITIVE_INFINITY;
}

function persistedDays(
  candidate: MentorCatalogCandidate,
  reason: MentorReasonCode,
  now: number,
): number {
  const rule = MENTOR_PERSISTENCE[reason];
  if (!rule || rule.days <= 1) return candidate.observedDays.length;
  const floor = localDayISO(new Date(now - rule.windowDays * DAY));
  return new Set(candidate.observedDays.filter((day) => day >= floor)).size;
}

function sameDelivery(
  candidate: MentorCatalogCandidate,
  row: MentorDeliveryHistory,
): boolean {
  if (row.group !== candidate.group) return false;
  if (candidate.form === "aggregated") {
    return !row.reason || row.reason === candidate.reason;
  }
  return (
    row.attribute === candidate.attribute &&
    (!row.reason || row.reason === candidate.reason)
  );
}

function lastDelivery(
  candidate: MentorCatalogCandidate,
  deliveries: MentorDeliveryHistory[],
): MentorDeliveryHistory | undefined {
  return deliveries
    .filter((row) => sameDelivery(candidate, row))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
}

/** Descanso do agregado por par (agrupamento, razão), da última entrega. */
function aggregateResting(
  candidate: MentorCatalogCandidate,
  previous: MentorDeliveryHistory | undefined,
  now: number,
): boolean {
  return Boolean(
    candidate.form === "aggregated" &&
    previous &&
    ageMs(previous.at, now) < AGGREGATE_REST_DAYS * DAY,
  );
}

function alreadySpoken(
  candidate: MentorCatalogCandidate,
  deliveries: MentorDeliveryHistory[],
  reactions: MentorReactionHistory[],
  now: number,
): boolean {
  if (candidate.form === "individual") {
    if (
      deliveries.some(
        (row) =>
          row.group === candidate.group &&
          ageMs(row.at, now) <= windowMs(candidate.window),
      )
    ) {
      return true;
    }
  }
  const recent = reactions.filter((row) => row.group === candidate.group);
  if (
    recent.some(
      (row) => row.kind === "accepted" && ageMs(row.at, now) <= 7 * DAY,
    )
  ) {
    return true;
  }
  return recent.some(
    (row) => row.kind === "dismissed" && ageMs(row.at, now) <= 30 * DAY,
  );
}

function novelty01(
  candidate: MentorCatalogCandidate,
  deliveries: MentorDeliveryHistory[],
): number {
  const previous = lastDelivery(candidate, deliveries);
  if (!previous) return 1;
  if (candidate.form === "aggregated") {
    if (previous.count == null) return 1;
    return candidate.numberValue === previous.count ? 0 : 1;
  }
  const difference = Math.abs(candidate.value - Number(previous.value || 0));
  return difference >= Math.max(1, candidate.materialityThreshold) ? 1 : 0;
}

/** Componentes do score do veredito, os mesmos que o app grava e audita. */
export interface MentorVerdictBreakdown {
  /** Peso da razão no score (0,45). */
  reasonWeight: number;
  /** Materialidade sobre o limiar do sinal (0,25). */
  materiality: number;
  /** Urgência do sinal (0,2). */
  urgency: number;
  /** Mudou desde a última entrega (0,1). */
  novelty: number;
  /** Entrega recente no mesmo agrupamento (subtrai). */
  penalty: number;
  score: number;
}

/**
 * O score nasce dos componentes, nunca de um número solto: o app grava este
 * objeto para o aluno ver por que o Mentor falou. Os dois motores leem aqui.
 */
export function mentorVerdictBreakdown(
  candidate: MentorCatalogCandidate,
  deliveries: MentorDeliveryHistory[],
  now: number = 0,
): MentorVerdictBreakdown {
  const reasonWeight = REASON_WEIGHT[candidate.reason] ?? 0;
  const materiality = clamp01(
    candidate.materialityValue / Math.max(1, candidate.materialityThreshold),
  );
  const urgency = Number(candidate.urgency) || 0;
  const novelty = novelty01(candidate, deliveries);
  const penalty =
    deliveries.filter(
      (row) => row.group === candidate.group && ageMs(row.at, now) <= 14 * DAY,
    ).length > 0
      ? 0.1
      : 0;
  const score =
    Math.round(
      clamp01(
        0.45 * reasonWeight +
          0.25 * materiality +
          0.2 * urgency +
          0.1 * novelty -
          penalty,
      ) * 1000,
    ) / 1000;
  return { reasonWeight, materiality, urgency, novelty, penalty, score };
}

export function mentorVerdictScore(
  candidate: MentorCatalogCandidate,
  deliveries: MentorDeliveryHistory[],
  now: number = 0,
): number {
  return mentorVerdictBreakdown(candidate, deliveries, now).score;
}

function contextHash(
  input: MentorVerdictInput,
  chosen?: MentorCatalogCandidate,
): string {
  const keys = (chosen?.factKeys ?? input.candidates.map((row) => row.key))
    .slice()
    .sort()
    .join(",");
  return `${input.cycleId}|${input.now}|${keys}`.slice(0, 120);
}

/**
 * Ordem: sem_fato, sem_acao, razao_invalida, sem_materialidade — só
 * fato/ação/materialidade calam. Persistência, delta, repetição e
 * descanso de agregado entram no score (novidade/penalidade do
 * breakdown), nunca como portão. Todos os grupos válidos falam no
 * ciclo, um por grupo; `cycleDelivered`/`disjuntor` legados são
 * ignorados (sem ritmo de um por ciclo, sem disjuntor de quantidade).
 */
export function decideMentorVerdict(input: MentorVerdictInput): MentorVerdict {
  const rejected: MentorVerdictRejection[] = [];
  const valid: Array<{ candidate: MentorCatalogCandidate; score: number }> = [];
  const knownFacts = new Set(input.facts.map((fact) => fact.key));
  const factsByKey = new Map(input.facts.map((fact) => [fact.key, fact]));
  const day = localDayISO(new Date(input.now));
  void input.daysToExam;
  void input.cycleDelivered;
  void input.disjuntor;

  for (const candidate of input.candidates) {
    const reject = (
      reason: MentorRefusal,
      measurement?: MentorMeasureDemand,
    ) => {
      rejected.push(
        measurement
          ? { candidateKey: candidate.key, reason, measurement }
          : { candidateKey: candidate.key, reason },
      );
    };
    if (candidate.precheckRefusal) {
      reject(candidate.precheckRefusal);
      continue;
    }
    if (
      candidate.factKeys.length === 0 ||
      candidate.factKeys.some((key) => !knownFacts.has(key))
    ) {
      reject("sem_fato", rejectionDemand(candidate, "sem_fato", day));
      continue;
    }
    if (!candidate.prepared || candidate.prepared.count <= 0) {
      reject("sem_acao", rejectionDemand(candidate, "sem_acao", day));
      continue;
    }
    if (!MENTOR_REASONS.includes(candidate.reason)) {
      reject("razao_invalida");
      continue;
    }
    if (
      !Number.isFinite(candidate.materialityValue) ||
      candidate.materialityValue < candidate.materialityThreshold
    ) {
      reject("sem_materialidade");
      continue;
    }
    // A citação tem que apontar para linha real, não para chave inventada.
    if (
      candidate.factKeys.some((key) => {
        const fact = factsByKey.get(key);
        return !fact || fact.value == null;
      })
    ) {
      reject("sem_fato", rejectionDemand(candidate, "sem_fato", day));
      continue;
    }
    // Reação explícita do aluno (aceitou/dispensou) é ordem dele, não
    // freio imposto: esse grupo espera a janela da reação.
    if (
      (input.reactions ?? []).some(
        (row) =>
          row.group === candidate.group &&
          ((row.kind === "accepted" && ageMs(row.at, input.now) <= 7 * DAY) ||
            (row.kind === "dismissed" && ageMs(row.at, input.now) <= 30 * DAY)),
      )
    ) {
      reject("repetido");
      continue;
    }
    valid.push({
      candidate,
      score: mentorVerdictScore(candidate, input.deliveries, input.now),
    });
  }

  if (valid.length === 0) {
    return {
      action: "silence",
      choices: [],
      rejected,
      contextHash: contextHash(input),
      cycleId: input.cycleId,
    };
  }

  const lastAt = (candidate: MentorCatalogCandidate) => {
    const previous = lastDelivery(candidate, input.deliveries);
    return previous ? Date.parse(previous.at) : 0;
  };
  // Ordem: quem falou há mais tempo primeiro (rodízio), score desempata.
  valid.sort(
    (a, b) =>
      lastAt(a.candidate) - lastAt(b.candidate) ||
      b.score - a.score ||
      a.candidate.key.localeCompare(b.candidate.key),
  );
  // Um por grupo: o segundo do mesmo grupo é o mesmo assunto no ciclo.
  const seenGroups = new Set<string>();
  const choices: MentorVerdictChoice[] = [];
  for (const row of valid) {
    if (seenGroups.has(row.candidate.group)) {
      rejected.push({ candidateKey: row.candidate.key, reason: "ritmo" });
      continue;
    }
    seenGroups.add(row.candidate.group);
    choices.push({
      candidateKey: row.candidate.key,
      group: row.candidate.group,
      reason: row.candidate.reason,
      factKeys: row.candidate.factKeys,
      text: renderCatalogTemplate(row.candidate),
      source: "template",
      relation: row.candidate.relation,
      subjects: row.candidate.subjects,
      score: row.score,
      candidate: row.candidate,
    });
  }

  return {
    action: "speak",
    chosen: choices[0],
    choices,
    rejected,
    contextHash: contextHash(input, choices[0]?.candidate),
    cycleId: input.cycleId,
  };
}
