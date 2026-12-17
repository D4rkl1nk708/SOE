/**
 * Despacho da agenda do Mentor no servidor (Leva A e A+).
 *
 * - Follow-up com texto final pré-gerado (`body`, o mesmo da notificação com
 *   o app fechado) entrega esse texto uma vez só; item antigo sem `body`
 *   calcula o texto AQUI, no disparo, com a fotografia fresca e pelo mesmo
 *   guardião de números. Pausa, prova e validade valem: se não entregar,
 *   morre com motivo gravado.
 * - Recado planejado para depois: revalida o texto com a fotografia fresca e
 *   entra no fim da conversa com o horário em que valeu. Se não passar no
 *   guardião, morre com motivo e a mensagem escondida é apagada.
 */
import * as storage from "./jsonStorage";
import {
  assertRecado,
  extractNumbers,
  mentorPauseSkipReason,
  type MentorPolicyContext,
  type MentorPolicyData,
} from "../shared/mentorPolicy";
import {
  MENTOR_FOLLOWUP_KIND,
  MENTOR_FOLLOWUP_VALIDITY_MS,
  buildMentorFollowUpText,
  mentorFollowUpUserText,
} from "../shared/mentorFollowUp";
import { mentorTimeZone } from "../shared/mentorClock";

export interface MentorAgendaDispatchResult {
  delivered: number;
  cancelled: number;
  skipped: Array<{ id: number; key: string; reason: string }>;
  nextAt: number | null;
}

function policyNumbers(data: MentorPolicyData | undefined): number[] {
  try {
    return [...new Set(extractNumbers(JSON.stringify(data ?? {})))];
  } catch {
    return [];
  }
}

export async function dispatchMentorAgendaServer(
  userId: number,
  input: {
    now: number;
    settings: any;
    daysToExam?: number | null;
    policyData: MentorPolicyData;
    facts?: any[];
    timeZone?: string;
  },
): Promise<MentorAgendaDispatchResult> {
  const now = input.now;
  const iso = new Date(now).toISOString();
  const tz = mentorTimeZone(input.timeZone);
  const result: MentorAgendaDispatchResult = {
    delivered: 0,
    cancelled: 0,
    skipped: [],
    nextAt: null,
  };
  const agenda = await storage.listMentorAgenda(userId, { state: "pending" });
  const pauseReason = mentorPauseSkipReason(input.settings ?? {}, now);

  const cancel = async (
    item: { id: number },
    reason: string,
  ): Promise<void> => {
    await storage.updateMentorAgendaState(userId, item.id, "cancelled", {
      reason,
    });
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: `agenda:${item.id}`,
      skipReason: reason,
      delivered: false,
      at: iso,
    });
    result.cancelled += 1;
    result.skipped.push({ id: item.id, key: `agenda:${item.id}`, reason });
  };

  for (const item of agenda) {
    const at = Date.parse(item.at);
    if (!Number.isFinite(at) || at > now) continue;

    if (pauseReason) {
      await cancel(item, pauseReason);
      continue;
    }
    if (input.daysToExam === 0) {
      await cancel(item, "not_useful_now");
      continue;
    }

    if (item.kind === "follow_up") {
      if (now - at > MENTOR_FOLLOWUP_VALIDITY_MS) {
        await cancel(item, "fora_da_validade");
        continue;
      }
      // Dedupe por id do item: mensagem já gravada não duplica.
      if (item.messageId) {
        const existing = await storage.listMentorMessagesForUser(userId, 500);
        if (existing.some((m: any) => Number(m.id) === Number(item.messageId))) {
          await storage.updateMentorAgendaState(userId, item.id, "delivered", {
            deliveredAt: iso,
            messageId: item.messageId,
          });
          result.delivered += 1;
          continue;
        }
      }
      // Texto final pré-gerado (notificação com app fechado): entrega ele.
      const preGenerated = item.body?.trim() ? item.body : null;
      if (preGenerated) {
        const saved = await storage.appendMentorMessage(userId, {
          threadId: item.threadId,
          role: "assistant",
          content: preGenerated,
          kind: MENTOR_FOLLOWUP_KIND,
          createdAt: iso,
        });
        await storage.updateMentorAgendaState(userId, item.id, "delivered", {
          deliveredAt: iso,
          messageId: saved.id,
        });
        await storage.recordMentorTurn(userId, {
          kind: "proactive",
          contextHash: `follow_up:${item.id}`,
          delivered: true,
          messageId: saved.id,
          at: iso,
        });
        result.delivered += 1;
        continue;
      }
      // Conteúdo ditado pelo aluno (literal/lembrete): entrega exatamente
      // isso, sem template, sem IA e sem guardião de números — número no
      // texto dele não é alegação do Mentor. Pausa/prova/validade já valeram.
      const userText = mentorFollowUpUserText(item);
      if (userText) {
        const saved = await storage.appendMentorMessage(userId, {
          threadId: item.threadId,
          role: "assistant",
          content: userText,
          kind: MENTOR_FOLLOWUP_KIND,
          createdAt: iso,
        });
        await storage.updateMentorAgendaState(userId, item.id, "delivered", {
          deliveredAt: iso,
          messageId: saved.id,
        });
        await storage.recordMentorTurn(userId, {
          kind: "proactive",
          contextHash: `follow_up:${item.id}`,
          delivered: true,
          messageId: saved.id,
          at: iso,
        });
        result.delivered += 1;
        continue;
      }
      const built = buildMentorFollowUpText({
        at,
        now,
        timeZone: tz,
        snapshot: {
          pendingRevisions: input.policyData?.pendingRevisions ?? null,
          daysWithoutStudy: input.policyData?.daysWithoutStudy ?? null,
          accuracy: input.policyData?.accuracy ?? null,
        },
      });
      const ctx: MentorPolicyContext = {
        now,
        data: input.policyData ?? {},
        facts: (input.facts ?? []) as any,
        allowedNumbers: built.numbers,
        contextSalt: `follow_up:${item.id}`,
        formato: "relatorio",
      };
      const specificity = assertRecado(built.text, ctx, "relatorio");
      if (!specificity.ok) {
        await cancel(item, specificity.reason ?? "sem_dado_verificavel");
        continue;
      }
      const saved = await storage.appendMentorMessage(userId, {
        threadId: item.threadId,
        role: "assistant",
        content: built.text,
        kind: MENTOR_FOLLOWUP_KIND,
        citations: specificity.citations,
        createdAt: iso,
      });
      await storage.updateMentorAgendaState(userId, item.id, "delivered", {
        deliveredAt: iso,
        messageId: saved.id,
      });
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `follow_up:${item.id}`,
        delivered: true,
        messageId: saved.id,
        at: iso,
      });
      result.delivered += 1;
      continue;
    }

    // Recado planejado para depois: entrega viva no fim da conversa.
    if (!item.messageId) {
      await cancel(item, "mensagem_ausente");
      continue;
    }
    const messages = await storage.listMentorMessagesForUser(userId, 500);
    const stored = messages.find(
      (m) => Number(m.id) === Number(item.messageId),
    );
    if (!stored) {
      await cancel(item, "mensagem_ausente");
      continue;
    }
    const ctx: MentorPolicyContext = {
      now,
      data: input.policyData ?? {},
      facts: (input.facts ?? []) as any,
      allowedNumbers: policyNumbers(input.policyData),
      contextSalt: `recado:${item.id}`,
      formato: "relatorio",
    };
    const specificity = assertRecado(stored.content, ctx, "relatorio");
    if (!specificity.ok) {
      await storage.deleteMentorMessages(userId, [stored.id]);
      await cancel(item, specificity.reason ?? "sem_dado_verificavel");
      continue;
    }
    const fresh = await storage.appendMentorMessage(userId, {
      threadId: stored.threadId,
      role: "assistant",
      content: stored.content,
      kind: stored.kind,
      citations: stored.citations,
      opportunityId: stored.opportunityId,
      opportunity: stored.opportunity,
      createdAt: iso,
    });
    await storage.deleteMentorMessages(userId, [stored.id]);
    await storage.updateMentorAgendaState(userId, item.id, "delivered", {
      deliveredAt: iso,
      messageId: fresh.id,
    });
    result.delivered += 1;
  }

  const remaining = await storage.listMentorAgenda(userId, {
    state: "pending",
  });
  const next = remaining
    .map((item) => Date.parse(item.at))
    .filter((value) => Number.isFinite(value) && value > now)
    .sort((a, b) => a - b)[0];
  result.nextAt = next ?? null;
  return result;
}
