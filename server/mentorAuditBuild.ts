/**
 * Leitura de auditoria dos turnos do Mentor.
 *
 * Responde, sem abrir o banco na mão, "por que o Mentor calou neste dia?".
 * Lê o que já foi gravado em `mentorTurn`: o histograma de `skipReason` e as
 * duas listas da trilha de medição (`sem_fato`, `sem_acao`) por sinal.
 *
 * É leitura local e somente leitura: não cria tela, não entrega recado e não
 * altera decisão nenhuma. O script `scripts/mentor-audit.ts` imprime o JSON.
 */
import type { MentorTurnRecord } from "../shared/types";
import {
  rankMentorMeasureDemands,
  type MentorMeasureDemand,
  type MentorMeasureTrail,
} from "../shared/mentorMeasurement";

export interface MentorAuditSignalCount {
  signalId: string;
  count: number;
}

export interface MentorAuditDemandList {
  total: number;
  bySignal: MentorAuditSignalCount[];
}

export interface MentorAuditDay {
  day: string;
  turns: number;
  delivered: number;
  silent: number;
  /** Turnos que trazem a trilha de medição gravada. */
  measurementsTurns: number;
  /** `skipReason` por turno; turno sem motivo usa `sem_motivo`. */
  skipReasons: Record<string, number>;
  sem_fato: MentorAuditDemandList;
  sem_acao: MentorAuditDemandList;
  /** Itens agregados por dias distintos, na mesma ordem do motor. */
  trail: MentorMeasureTrail;
}

function countBySignal(
  turns: MentorTurnRecord[],
  list: MentorMeasureDemand["list"],
): MentorAuditDemandList {
  const counts = new Map<string, number>();
  let total = 0;
  for (const turn of turns) {
    for (const demand of turn.measurements ?? []) {
      if (demand.list !== list) continue;
      total += 1;
      counts.set(demand.signalId, (counts.get(demand.signalId) ?? 0) + 1);
    }
  }
  const bySignal = [...counts.entries()]
    .map(([signalId, count]) => ({ signalId, count }))
    .sort((a, b) => b.count - a.count || a.signalId.localeCompare(b.signalId));
  return { total, bySignal };
}

/** Monta o retrato de um dia local a partir dos turnos já lidos. */
export function buildMentorAuditDay(
  turns: MentorTurnRecord[],
  day: string,
): MentorAuditDay {
  const skipCounts = new Map<string, number>();
  for (const turn of turns) {
    const reason = turn.skipReason?.trim() || "sem_motivo";
    skipCounts.set(reason, (skipCounts.get(reason) ?? 0) + 1);
  }
  const skipReasons = Object.fromEntries(
    [...skipCounts.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
  const delivered = turns.filter((turn) => turn.delivered).length;

  return {
    day,
    turns: turns.length,
    delivered,
    silent: turns.length - delivered,
    measurementsTurns: turns.filter(
      (turn) =>
        Array.isArray(turn.measurements) && turn.measurements.length > 0,
    ).length,
    skipReasons,
    sem_fato: countBySignal(turns, "sem_fato"),
    sem_acao: countBySignal(turns, "sem_acao"),
    trail: rankMentorMeasureDemands(turns),
  };
}
