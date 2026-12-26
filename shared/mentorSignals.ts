import { lastWrongAt } from "./errorNotebook";
/**
 * Sinais que alimentam a memória durável do Mentor (6.10.0).
 *
 * Existe para o caminho local (Dexie, Android) e o do servidor (node:sqlite)
 * calcularem os MESMOS fatos derivados a partir dos mesmos dados. Nada aqui lê
 * arquivo, rede ou IA: só transforma registros em números.
 *
 * Dia é sempre dia local (`localDayFrom`/`localDayISO`), nunca recorte de UTC.
 */
import { localDayFrom, localDayISO } from "./localDay";
import {
  rankCandidates,
  type MentorExplicitPreference,
  type MentorInterventionCandidate,
  type MentorInterventionRecord,
  type MentorResponseRecord,
  type MentorTaskBoundary,
} from "./mentorIntervention";
import {
  estimateLoad,
  orderSignalsByLoad,
  type LoadEstimate,
} from "./mentorEvidence";

/** Janela de "erros recentes": as N últimas questões erradas. */
export const MENTOR_RECENT_ERROR_WINDOW = 30;

export interface MentorSignalError {
  topicId?: number | null;
  disciplineId?: number | null;
  createdAt?: string | null;
  reviewState?: string;
  lastWrongAt?: string;
}

export interface MentorSignalTopic {
  id: number;
  name?: string | null;
  disciplineId?: number | null;
}

export interface MentorSignalDiscipline {
  id?: number;
  name?: string | null;
  accuracy?: number | null;
  questionsResolved?: number | null;
  studyMinutes?: number | null;
}

export interface MentorSignalsInput {
  /** Erros registrados (o que vier; a janela é aplicada aqui). */
  errors?: MentorSignalError[];
  topics?: MentorSignalTopic[];
  disciplines?: MentorSignalDiscipline[];
  /** Candidatos a "último dia de estudo" (data de estudo, revisão feita, erro). */
  studyDays?: Array<string | null | undefined>;
  exams?: Array<{ date?: string | null }>;
}

export interface MentorSignals {
  weakDisciplines: Array<{
    name: string;
    accuracy: number;
    questionsResolved: number;
  }>;
  recentErrors: Array<{ topic: string; count: number; total: number }>;
  daysWithoutStudy?: number;
  minutesByDiscipline: Array<{ name: string; minutes: number }>;
  daysToExam?: number;
}

/** Normaliza um dia qualquer para o dia local do app. */
export function normalizeSignalDay(
  day: string | null | undefined,
): string | null {
  if (!day) return null;
  return localDayFrom(String(day)) ?? null;
}

/**
 * O dia de estudo mais recente entre as evidências (em dia local).
 * Evidência futura não conta como estudo de hoje — mesma regra da
 * sequência derivada (`deriveStudyStreak`): sem isso, um evento datado
 * à frente zerava "dias sem estudar".
 */
export function latestStudyDay(
  candidates: Array<string | null | undefined>,
  now: number = Date.now(),
): string | null {
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const days = (candidates ?? [])
    .map((candidate) => normalizeSignalDay(candidate))
    .filter((day): day is string => Boolean(day) && (day as string) <= today)
    .sort();
  return days.length > 0 ? days[days.length - 1] : null;
}

/** Dias inteiros entre o último estudo e hoje, no fuso local. */
export function daysSinceLocalDay(
  day: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const normalized = normalizeSignalDay(day);
  if (!normalized) return undefined;
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const diff =
    (Date.parse(`${today}T12:00:00`) - Date.parse(`${normalized}T12:00:00`)) /
    86_400_000;
  if (!Number.isFinite(diff)) return undefined;
  return Math.max(0, Math.round(diff));
}

/** Dias até a prova mais próxima que ainda não passou. */
export function nextExamInDays(
  exams: Array<{ date?: string | null }> | undefined,
  now: number = Date.now(),
): number | undefined {
  if (!Array.isArray(exams) || exams.length === 0) return undefined;
  const today = localDayFrom(new Date(now).toISOString()) ?? localDayISO();
  const upcoming = exams
    .map((exam) => exam?.date)
    .filter((date): date is string => Boolean(date) && String(date) >= today)
    .map((date) => normalizeSignalDay(date))
    .filter((date): date is string => Boolean(date))
    .sort();
  if (upcoming.length === 0) return undefined;
  return Math.max(
    0,
    Math.round(
      (Date.parse(`${upcoming[0]}T12:00:00`) -
        Date.parse(`${today}T12:00:00`)) /
        86_400_000,
    ),
  );
}

/**
 * Contexto opcional da ordenação final (big release 2026-12-22, P3/P4+A7).
 * Fronteira de tarefa, carga estimada, histórico de rótulos de timing,
 * memória de resposta e preferência explícita só ORDENAM os sinais — nenhum
 * sinal sai da lista, qualquer que seja o contexto (anti-supressão). Sem
 * contexto, a ordenação usa fronteira neutra e carga baixa, e o resultado
 * continua determinístico e igual no servidor e no aparelho.
 */
export interface MentorSignalsOrdering {
  /** Onde o aluno está no fluxo; padrão neutro "fora_de_sessao". */
  boundary?: MentorTaskBoundary;
  /**
   * Matéria da fronteira: só o sinal dessa matéria recebe o ajuste de
   * fronteira; os demais ficam neutros (não são penalizados).
   */
  boundarySubject?: string | null;
  /** Proxy de carga (A7); padrão: carga baixa (sem proxy medido). */
  load?: LoadEstimate;
  /** Rótulos B1 anteriores por tipo de sinal; prematuridade só reordena. */
  timingHistory?: readonly MentorInterventionRecord[];
  responseMemory?: readonly MentorResponseRecord[];
  explicitPreferences?: readonly MentorExplicitPreference[];
}

interface OrderableSignalRow<T> {
  row: T;
  candidate: MentorInterventionCandidate;
  /** Demanda cognitiva geral do sinal, para a ordenação por carga (A7). */
  cognitiveDemand: "baixa" | "alta";
}

/**
 * Ordenação final de uma lista de sinais pelo caminho real: primeiro
 * `rankCandidates` (necessidade, ganho marginal, fronteira, prontidão,
 * prematuridade histórica, preferência — ajustes limitados), depois
 * `orderSignalsByLoad` (com carga alta, sinal leve vem antes do denso).
 * As duas etapas devolvem todos os itens: ordenar nunca é suprimir.
 */
function orderSignalRows<T>(
  rows: OrderableSignalRow<T>[],
  ordering: MentorSignalsOrdering,
): T[] {
  if (rows.length <= 1) return rows.map((entry) => entry.row);
  const ranked = rankCandidates(
    rows.map((entry) => entry.candidate),
    {
      timingHistory: ordering.timingHistory,
      responseMemory: ordering.responseMemory,
      explicitPreferences: ordering.explicitPreferences,
    },
  );
  const byId = new Map(rows.map((entry) => [entry.candidate.id, entry]));
  const load =
    ordering.load ??
    estimateLoad({
      recentSubjects: 0,
      subjectSwitches: 0,
      consecutiveErrors: 0,
      secondsOnQuestion: 0,
    });
  const byLoad = orderSignalsByLoad(
    ranked.map((entry) => ({
      id: entry.candidate.id,
      label: entry.candidate.signalType,
      cognitiveDemand: byId.get(entry.candidate.id)!.cognitiveDemand,
      // Força = escore do ranking: a carga só troca leve/denso sob carga
      // alta, sem desfazer a ordem de necessidade dentro de cada grupo.
      strength: Math.min(1, entry.score),
    })),
    load,
  );
  return byLoad.map((entry) => byId.get(entry.signal.id)!.row);
}

function boundaryFor(
  subject: string,
  ordering: MentorSignalsOrdering,
): MentorTaskBoundary {
  const boundary = ordering.boundary ?? "fora_de_sessao";
  const boundarySubject = ordering.boundarySubject?.trim().toLowerCase();
  if (!boundarySubject) return boundary;
  return subject.trim().toLowerCase() === boundarySubject
    ? boundary
    : "fora_de_sessao";
}

/**
 * Monta os sinais do extrator determinístico.
 *
 * - `recentErrors`: as últimas N questões erradas, agrupadas por tópico (ou
 *   disciplina quando o tópico não existe mais), com contagem.
 * - `daysWithoutStudy`: dias desde a evidência de estudo mais recente.
 * - `minutesByDiscipline`: minutos estudados por matéria.
 * - `daysToExam`: dias até a próxima prova.
 *
 * A ordenação final de `weakDisciplines` e `recentErrors` passa por
 * `rankCandidates` + `orderSignalsByLoad` (ver `MentorSignalsOrdering`):
 * fronteira e carga só ordenam, todos os sinais permanecem. O terceiro
 * parâmetro é opcional para manter compatível quem já chama com dois.
 */
export function buildMentorSignals(
  input: MentorSignalsInput,
  now: number = Date.now(),
  ordering: MentorSignalsOrdering = {},
): MentorSignals {
  const topics = input?.topics ?? [];
  const disciplines = input?.disciplines ?? [];

  const recent = (input?.errors ?? [])
    .filter((error) => !!error && error.reviewState !== "superado")
    .sort((a, b) => lastWrongAt(b).localeCompare(lastWrongAt(a)))
    .slice(0, MENTOR_RECENT_ERROR_WINDOW);

  const byTopic = new Map<string, number>();
  for (const error of recent) {
    const topic = topics.find((item) => item.id === error?.topicId);
    const discipline = disciplines.find(
      (item) =>
        item.id != null &&
        item.id === (topic?.disciplineId ?? error?.disciplineId),
    );
    const label =
      (topic?.name && String(topic.name).trim()) ||
      (discipline?.name && String(discipline.name).trim()) ||
      (error?.topicId != null ? `Tópico ${error.topicId}` : "") ||
      "";
    if (!label) continue;
    byTopic.set(label, (byTopic.get(label) ?? 0) + 1);
  }

  const recentErrorRows = Array.from(byTopic.entries()).map(
    ([topic, count]) => ({ topic, count, total: count }),
  );
  // Ordenação final pelo caminho real (rankCandidates + carga). Ganho
  // monotônico na contagem: mais erros do mesmo tópico nunca desce atrás
  // de menos erros só por empate de intensidade.
  const recentErrors = orderSignalRows(
    recentErrorRows.map((row) => ({
      row,
      cognitiveDemand: (row.count >= 4 ? "alta" : "baixa") as "baixa" | "alta",
      candidate: {
        id: `erro_recente:${row.topic}`,
        signalType: "erro_recente",
        needSignals: {
          errorStreak: row.count,
          opportunityGain: row.count / (row.count + 5),
        },
        readiness: {
          evidenceStrength: Math.min(1, row.count / 5),
          daysSinceSignal: 0,
        },
        boundary: boundaryFor(row.topic, ordering),
        gain: {
          expectedGain: row.count / (row.count + 5),
          baselineGain: 0.1,
          attentionMinutes: 15,
        },
      },
    })),
    ordering,
  );

  const weakRows = disciplines
    .filter(
      (discipline) =>
        Boolean(discipline?.name) &&
        discipline.accuracy != null &&
        (discipline.questionsResolved ?? 0) > 0,
    )
    .map((discipline) => ({
      name: String(discipline.name),
      accuracy: Math.round(Number(discipline.accuracy)),
      questionsResolved: Math.round(Number(discipline.questionsResolved)),
    }));
  const weakDisciplines = orderSignalRows(
    weakRows.map((row) => {
      const weakness = Math.min(1, Math.max(0, (100 - row.accuracy) / 100));
      return {
        row,
        // Lacuna grande pede trabalho denso; lacuna pequena, revisão leve.
        cognitiveDemand: (row.accuracy < 40 ? "alta" : "baixa") as
          | "baixa"
          | "alta",
        candidate: {
          id: `disciplina_fraca:${row.name}`,
          signalType: "disciplina_fraca",
          needSignals: {
            errorStreak: Math.round(row.questionsResolved * weakness),
            lossRisk: weakness * Math.min(1, row.questionsResolved / 30),
            opportunityGain: weakness,
            mastery: row.accuracy / 100,
          },
          readiness: {
            evidenceStrength: Math.min(1, row.questionsResolved / 30),
            daysSinceSignal: 0,
          },
          boundary: boundaryFor(row.name, ordering),
          gain: {
            expectedGain: weakness * 0.8,
            baselineGain: 0.2,
            attentionMinutes: 25,
          },
        },
      };
    }),
    ordering,
  );

  const minutesByDiscipline = disciplines
    .filter(
      (discipline) =>
        Boolean(discipline?.name) && (discipline.studyMinutes ?? 0) > 0,
    )
    .map((discipline) => ({
      name: String(discipline.name),
      minutes: Math.round(Number(discipline.studyMinutes)),
    }));

  const lastStudy = latestStudyDay(input?.studyDays ?? [], now);

  return {
    weakDisciplines,
    recentErrors,
    daysWithoutStudy: daysSinceLocalDay(lastStudy, now),
    minutesByDiscipline,
    daysToExam: nextExamInDays(input?.exams, now),
  };
}
