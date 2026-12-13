/**
 * Leitura de auditoria dos turnos do Mentor.
 *
 * Responde, sem abrir o banco na mão, "por que o Mentor calou neste dia?".
 * Lê o que já foi gravado em `mentorTurn`: o histograma de `skipReason` e as
 * duas listas da trilha de medição (`sem_fato`, `sem_acao`) por sinal.
 *
 * É leitura local e somente leitura: não cria tela, não entrega recado e não
 * altera decisão nenhuma. O script `scripts/mentor-audit.ts` lê a base direto.
 */
import type { MentorTurnRecord } from "../shared/types";
import * as storage from "./jsonStorage";
import { buildMentorAuditDay, type MentorAuditDay } from "./mentorAuditBuild";

export type {
  MentorAuditDay,
  MentorAuditDemandList,
  MentorAuditSignalCount,
} from "./mentorAuditBuild";
export { buildMentorAuditDay } from "./mentorAuditBuild";

/** Caminho usado pelo teste de contrato: lê o dia pelo storage normal. */
export async function readMentorAuditDay(
  userId: number,
  day: string,
): Promise<MentorAuditDay> {
  const turns: MentorTurnRecord[] = await storage.getMentorTurnsForLocalDay(
    userId,
    day,
  );
  return buildMentorAuditDay(turns, day);
}
