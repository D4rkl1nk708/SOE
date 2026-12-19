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
import {
  revalidateMentorRecado,
  type MentorDeliveredFact,
} from "../shared/mentorProactiveV2";
import {
  mentorIntentFallback,
  mentorIntentsWithData,
  type MentorIntent,
} from "../shared/mentorWeek";
import { localDayFrom, localDayISO } from "../shared/localDay";
import {
  MENTOR_BEAT_MIN_GAP_MS,
  buildMentorExtraSignals,
  isMentorExtraIntent,
  type MentorProgressData,
} from "./mentorBeatV21";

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
    /** Teto efetivo do dia (com aprendizado); despacho também respeita. */
    dailyCap?: number;
    progress?: MentorProgressData;
    /** Cooldown por intent ignorado: intent -> epoch ms até quando cala. */
    intentCooldownUntil?: Record<string, number>;
    /** Cooldown aprendido do núcleo, repassado à revalidação. */
    cooldownMsByIntent?: Record<string, number>;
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
  const dailyCap = Math.max(1, Math.round(input.dailyCap ?? 3));
  const today = localDayISO(new Date(now));
  // Carga real do dia: agenda entregue + turnos entregues (card), sem
  // follow-up e sem contar a mesma mensagem duas vezes.
  const deliveredAgenda = await storage.listMentorAgenda(userId, {
    state: "delivered",
  });
  const turnsToday = await storage.getMentorTurnsForLocalDay(userId, today);
  const deliveredMessageIds = new Set<number>();
  const deliveredTimes: number[] = [];
  for (const row of deliveredAgenda) {
    if (row.kind === "follow_up") continue;
    const at = Date.parse(row.deliveredAt ?? row.at);
    if (!Number.isFinite(at) || localDayFrom(new Date(at)) !== today) continue;
    if (row.messageId != null) deliveredMessageIds.add(Number(row.messageId));
    deliveredTimes.push(at);
  }
  const pendingMessageIds = new Set(
    agenda
      .map((item) => item.messageId)
      .filter((id) => id != null)
      .map(Number),
  );
  for (const turn of turnsToday) {
    if (!turn.delivered) continue;
    // Turno de geração do próprio item pendente não é entrega anterior:
    // contá-lo faria o gap barrar o despacho do recado que ele gerou.
    if (turn.messageId != null && pendingMessageIds.has(Number(turn.messageId)))
      continue;
    if (String(turn.contextHash ?? "").startsWith("follow_up:")) continue;
    if (
      turn.messageId != null &&
      deliveredMessageIds.has(Number(turn.messageId))
    )
      continue;
    if (turn.messageId != null) deliveredMessageIds.add(Number(turn.messageId));
    const at = Date.parse(turn.at);
    if (Number.isFinite(at)) deliveredTimes.push(at);
  }
  let deliveredToday = deliveredTimes.length;
  let deferredUntil: number | null = null;
  const extraSignals = buildMentorExtraSignals(input.policyData ?? {}, {
    ...(input.progress ?? {}),
    today,
  });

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
    // Dia da prova cala recado comum, mas não o lembrete que o aluno pediu
    // nem o recado do próprio dia da prova.
    if (
      input.daysToExam === 0 &&
      item.kind !== "follow_up" &&
      item.intent !== "dia_prova"
    ) {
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
        if (
          existing.some((m: any) => Number(m.id) === Number(item.messageId))
        ) {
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

    // Teto, gap e cooldown valem no despacho também: item agendado por
    // caminho antigo não fura o dia. Gap adia (fica pendente); teto e
    // cooldown cancelam com motivo.
    const cooldownUntil = item.intent
      ? input.intentCooldownUntil?.[item.intent]
      : undefined;
    if (cooldownUntil != null && cooldownUntil > now) {
      if (item.messageId)
        await storage.deleteMentorMessages(userId, [item.messageId]);
      await cancel(item, "cooldown_intent");
      continue;
    }
    if (deliveredToday >= dailyCap) {
      if (item.messageId)
        await storage.deleteMentorMessages(userId, [item.messageId]);
      await cancel(item, "teto_atingido");
      continue;
    }
    const lastDeliveredAt = deliveredTimes.length
      ? Math.max(...deliveredTimes)
      : null;
    if (
      lastDeliveredAt != null &&
      now - lastDeliveredAt < MENTOR_BEAT_MIN_GAP_MS
    ) {
      deferredUntil = lastDeliveredAt + MENTOR_BEAT_MIN_GAP_MS;
      result.skipped.push({
        id: item.id,
        key: `agenda:${item.id}`,
        reason: "intervalo_minimo",
      });
      continue;
    }

    // Recado planejado: decisão fresca com a fotografia de agora. Motivo
    // morto ou fato repetido cala com motivo; fato que mudou atualiza o
    // texto na entrega em vez de entregar o texto velho.
    let swapText: string | null = null;
    let swapProactive: any = null;
    let swapNumbers: number[] = [];
    if (item.intent && isMentorExtraIntent(item.intent)) {
      const signal = extraSignals.find((row) => row.intent === item.intent);
      if (!signal) {
        if (item.messageId)
          await storage.deleteMentorMessages(userId, [item.messageId]);
        await cancel(item, "motivo_morto");
        continue;
      }
      if (item.fingerprint !== signal.fingerprint) {
        swapText = signal.fact;
        swapNumbers = signal.numbers;
        swapProactive = {
          intent: signal.intent,
          fingerprint: signal.fingerprint,
          actionRoute: signal.action.route,
          actionLabel: signal.action.label,
        };
      }
    } else if (item.intent) {
      const delivered = await storage.listMentorAgenda(userId, {
        state: "delivered",
      });
      const history: MentorDeliveredFact[] = delivered
        .filter((row) => row.fingerprint && row.id !== item.id)
        .map((row) => ({
          fingerprint: row.fingerprint!,
          at: Date.parse(row.deliveredAt ?? row.at),
        }));
      const fresh = revalidateMentorRecado({
        intent: item.intent as MentorIntent,
        fingerprint: item.fingerprint,
        data: input.policyData ?? {},
        history,
        now,
        cooldownMsByIntent: input.cooldownMsByIntent,
      });
      if (fresh.action === "skip") {
        // Motivo só morreu se o dado sumiu de verdade: intent sem sinal v2
        // (tempo_materia, redacao) continua vivo enquanto tem dado.
        const stillHasData = mentorIntentsWithData(
          input.policyData ?? {},
        ).includes(item.intent as MentorIntent);
        if (fresh.reason === "motivo_morto" && stillHasData) {
          swapText = mentorIntentFallback(
            item.intent as MentorIntent,
            input.policyData ?? {},
          );
        } else {
          if (item.messageId)
            await storage.deleteMentorMessages(userId, [item.messageId]);
          await cancel(item, fresh.reason);
          continue;
        }
      } else if (fresh.action === "deliver") {
        // Fato mudou desde o planejamento: entrega o fato atual, não o
        // texto velho que só passava porque o fingerprint era diferente.
        if (item.fingerprint && item.fingerprint !== fresh.signal.fingerprint) {
          swapText = fresh.signal.fact;
          swapProactive = {
            intent: fresh.signal.intent,
            fingerprint: fresh.signal.fingerprint,
            actionRoute: fresh.signal.action.route,
            actionLabel: fresh.signal.action.label,
          };
        }
      }
      if (fresh.action === "swap") {
        swapText = fresh.signal.fact;
        swapProactive = {
          intent: fresh.signal.intent,
          fingerprint: fresh.signal.fingerprint,
          actionRoute: fresh.signal.action.route,
          actionLabel: fresh.signal.action.label,
        };
      }
    }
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
      allowedNumbers: [...policyNumbers(input.policyData), ...swapNumbers],
      contextSalt: `recado:${item.id}`,
      formato: "relatorio",
    };
    const specificity = assertRecado(
      swapText ?? stored.content,
      ctx,
      "relatorio",
    );
    if (!specificity.ok) {
      await storage.deleteMentorMessages(userId, [stored.id]);
      await cancel(item, specificity.reason ?? "sem_dado_verificavel");
      continue;
    }
    const fresh = await storage.appendMentorMessage(userId, {
      threadId: stored.threadId,
      role: "assistant",
      content: swapText ?? stored.content,
      kind: stored.kind,
      citations: specificity.citations ?? stored.citations,
      opportunityId: stored.opportunityId,
      opportunity: stored.opportunity,
      proactive: swapProactive ?? stored.proactive ?? null,
      createdAt: iso,
    });
    await storage.deleteMentorMessages(userId, [stored.id]);
    await storage.updateMentorAgendaState(userId, item.id, "delivered", {
      deliveredAt: iso,
      messageId: fresh.id,
    });
    // Turno entregue: é ele que faz teto/status/eficácia enxergarem a
    // entrega planejada. Gerado e entregue no mesmo dia já tem turno de
    // geração entregue; registrar outro duplicaria a conta do dia.
    if (localDayFrom(stored.createdAt) !== today)
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `agenda:${item.id}`,
        delivered: true,
        messageId: fresh.id,
        at: iso,
      });
    deliveredToday += 1;
    deliveredTimes.push(now);
    result.delivered += 1;
  }

  const remaining = await storage.listMentorAgenda(userId, {
    state: "pending",
  });
  const next = remaining
    .map((item) => Date.parse(item.at))
    .filter((value) => Number.isFinite(value) && value > now)
    .sort((a, b) => a - b)[0];
  result.nextAt =
    deferredUntil != null && (next == null || deferredUntil < next)
      ? deferredUntil
      : (next ?? null);
  return result;
}
