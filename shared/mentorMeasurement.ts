/**
 * Trilha de "medir a seguir" (P1).
 *
 * Quando o motor descarta um achado, a razão do descarte deixa de morrer na
 * memória do ciclo. O descarte é uma demanda de medição, e são duas listas com
 * causas e consertos diferentes:
 *
 * - `sem_fato`: o campo não existe ou não tem dado -> falta MEDIÇÃO;
 * - `sem_acao`: o dado existe, mas falta ação pronta -> falta CONSTRUTOR.
 *
 * É auditoria silenciosa: nunca vira tela, card ou mensagem para o aluno, e não
 * muda nenhuma decisão do veredito. Só acrescenta o motivo do descarte.
 */
import type {
  MentorActionKind,
  MentorCatalogCandidate,
  MentorSignalSpec,
} from "./mentorCatalog";
import type { MentorCandidateSubject, MentorTurnRecord } from "./types";
import { localDayISO } from "./localDay";

export type MentorMeasureList = "sem_fato" | "sem_acao";

/** Uma linha mínima de descarte: sem texto de aluno, sem transcrito. */
export interface MentorMeasureDemand {
  list: MentorMeasureList;
  signalId: string;
  family: string;
  /** Leitura entre colunas; entra na chave de deduplicação. */
  relation?: string | null;
  /** Matéria(s) envolvidas: `topic:3+discipline:1` ou `scope:student`. */
  subjectKey: string;
  subjectName?: string | null;
  /** Campo que faltou medir (sem_fato) ou construtor que faltou (sem_acao). */
  missingField: string;
  /** Frase curta do que o aluno ganharia, derivada da ação do sinal. */
  benefit: string;
  /** Dia local em que a intenção apareceu (YYYY-MM-DD). */
  day: string;
}

/** Item agregado: o mesmo buraco pedido em vários dias é uma linha só. */
export interface MentorMeasureItem {
  list: MentorMeasureList;
  key: string;
  signalId: string;
  family: string;
  relation: string | null;
  subjectKey: string;
  subjectName: string | null;
  missingField: string;
  benefit: string;
  days: string[];
  /** O critério de ordem: dias distintos, nunca contagem bruta. */
  distinctDays: number;
}

export interface MentorMeasureTrail {
  sem_fato: MentorMeasureItem[];
  sem_acao: MentorMeasureItem[];
}

const FIELD_BENEFIT: Record<MentorActionKind, string> = {
  revisao: "avisar sobre revisão vencida com número medido",
  questoes: "puxar treino dos erros repetidos com número medido",
  bloco: "montar bloco de estudo para o assunto parado",
};

const ACTION_BENEFIT: Record<MentorActionKind, string> = {
  revisao: "a revisão vencida chegar na hora certa",
  questoes: "o erro repetido virar treino de questões",
  bloco: "o assunto parado virar bloco de estudo guiado",
};

/** Frase curta e determinística: o ganho vem da ação que o sinal já declara. */
export function measureBenefit(
  list: MentorMeasureList,
  action: MentorActionKind,
): string {
  return list === "sem_fato"
    ? `Com o campo medido, dá para ${FIELD_BENEFIT[action]}.`
    : `O dado existe; falta o construtor que faz ${ACTION_BENEFIT[action]}.`;
}

/** Identidade da matéria para deduplicar: sem atributo, só sujeito. */
export function measureSubject(subjects?: MentorCandidateSubject[] | null): {
  key: string;
  name: string | null;
} {
  const rows = [...(subjects ?? [])].sort((a, b) =>
    `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
  );
  if (rows.length === 0) return { key: "student", name: null };
  const names = rows
    .map((subject) => subject.name?.trim())
    .filter((name): name is string => Boolean(name));
  return {
    key: rows.map((subject) => `${subject.kind}:${subject.id}`).join("+"),
    name: names.length > 0 ? names.join(" / ") : null,
  };
}

/** Pulo do catálogo por necessidade de campo: não há sujeito ainda, só escopo. */
export function catalogSkipDemand(
  spec: MentorSignalSpec,
  missingField: string,
  day: string,
): MentorMeasureDemand {
  return {
    list: "sem_fato",
    signalId: spec.id,
    family: spec.family,
    relation: null,
    subjectKey: `scope:${spec.scope}`,
    subjectName: null,
    missingField,
    benefit: measureBenefit("sem_fato", spec.action),
    day,
  };
}

/** Rejeição `sem_fato`/`sem_acao` do veredito, com `factKeys` já calculado. */
export function rejectionDemand(
  candidate: MentorCatalogCandidate,
  list: MentorMeasureList,
  day: string,
): MentorMeasureDemand {
  const subject = measureSubject(candidate.subjects);
  return {
    list,
    signalId: candidate.signalId,
    family: candidate.family,
    relation: candidate.relation ?? null,
    subjectKey: subject.key,
    subjectName: subject.name,
    missingField:
      list === "sem_fato" ? candidate.attribute : `acao:${candidate.action}`,
    benefit: measureBenefit(list, candidate.action),
    day,
  };
}

/**
 * O catálogo descartou o achado por não haver ação pronta. O candidato continua
 * fora; só o motivo passa a ficar gravado, com o mesmo `missingField` que o
 * veredito usaria (`acao:<tipo>`) e a matéria do item descartado.
 */
export function catalogMissingActionDemand(
  spec: MentorSignalSpec,
  subjects: MentorCandidateSubject[] | undefined,
  day: string,
): MentorMeasureDemand {
  const subject = measureSubject(subjects);
  return {
    list: "sem_acao",
    signalId: spec.id,
    family: spec.family,
    relation: null,
    subjectKey: subject.key,
    subjectName: subject.name,
    missingField: `acao:${spec.action}`,
    benefit: measureBenefit("sem_acao", spec.action),
    day,
  };
}

/** Chave de deduplicação: relação, matéria e campo que faltou. */
export function measureKey(demand: MentorMeasureDemand): string {
  return [
    demand.list,
    demand.relation ?? "",
    demand.subjectKey,
    demand.missingField,
  ].join("|");
}

/** Um ciclo pode repetir o mesmo buraco em vários candidatos: grava uma vez. */
export function dedupeMeasureDemands(
  demands: MentorMeasureDemand[],
): MentorMeasureDemand[] {
  const seen = new Map<string, MentorMeasureDemand>();
  for (const demand of demands) {
    const key = measureKey(demand);
    if (!seen.has(key)) seen.set(key, demand);
  }
  return [...seen.values()];
}

/**
 * Lê a trilha dos turnos gravados e devolve as duas listas ordenadas.
 *
 * Ordem: mais dias distintos primeiro. Empate desempata por `signalId` e pela
 * chave, para a leitura ser a mesma em qualquer máquina.
 */
export function rankMentorMeasureDemands(
  records: Array<Pick<MentorTurnRecord, "measurements">>,
): MentorMeasureTrail {
  const groups = new Map<
    string,
    { demand: MentorMeasureDemand; days: Set<string> }
  >();
  for (const record of records) {
    for (const demand of record.measurements ?? []) {
      const key = measureKey(demand);
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { demand, days: new Set([demand.day]) });
        continue;
      }
      group.days.add(demand.day);
      // Representante determinístico: o menor sinal manda na família e na frase.
      if (demand.signalId.localeCompare(group.demand.signalId) < 0) {
        group.demand = demand;
      }
    }
  }
  const items: MentorMeasureItem[] = [...groups.entries()].map(
    ([key, { demand, days }]) => ({
      list: demand.list,
      key,
      signalId: demand.signalId,
      family: demand.family,
      relation: demand.relation ?? null,
      subjectKey: demand.subjectKey,
      subjectName: demand.subjectName ?? null,
      missingField: demand.missingField,
      benefit: demand.benefit,
      days: [...days].sort(),
      distinctDays: days.size,
    }),
  );
  items.sort(
    (a, b) =>
      b.distinctDays - a.distinctDays ||
      a.signalId.localeCompare(b.signalId) ||
      a.key.localeCompare(b.key),
  );
  return {
    sem_fato: items.filter((item) => item.list === "sem_fato"),
    sem_acao: items.filter((item) => item.list === "sem_acao"),
  };
}

/** Dia local do ciclo, para o registro não depender do relógio do teste. */
export function measureDay(now: number): string {
  return localDayISO(new Date(now));
}
