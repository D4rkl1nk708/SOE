/**
 * Despacho da agenda do Mentor no celular (espelho do servidor).
 *
 * Follow-up com texto final pré-gerado (`body`, o mesmo da notificação com o
 * app fechado) entrega esse texto uma vez só; item antigo sem `body` calcula
 * no disparo com a fotografia fresca, pelo mesmo guardião. Recado planejado
 * para depois é revalidado e entra no fim da conversa com o horário em que
 * valeu.
 */
import type {
  MentorPolicyContext,
  MentorPolicyData,
} from "@shared/mentorPolicy";
import {
  assertRecado,
  extractNumbers,
  mentorPauseSkipReason,
} from "@shared/mentorPolicy";
import {
  MENTOR_FOLLOWUP_KIND,
  MENTOR_FOLLOWUP_VALIDITY_MS,
  buildMentorFollowUpText,
  mentorFollowUpUserText,
} from "@shared/mentorFollowUp";
import { mentorTimeZone } from "@shared/mentorClock";
import { nextExamInDays } from "@shared/mentorSignals";
import {
  revalidateMentorRecado,
  type MentorDeliveredFact,
} from "@shared/mentorProactiveV2";
import {
  mentorIntentFallback,
  mentorIntentsWithData,
  type MentorIntent,
} from "@shared/mentorWeek";
import {
  isMentorExtraIntent,
  revalidateMentorExtraRecado,
} from "@shared/mentorBeatV21";
import { localDayISO } from "@shared/localDay";
import {
  localMentorAgendaList,
  localMentorAgendaSetState,
  localMentorMessageAppend,
  localMentorMessagesDelete,
  localMentorMessagesForUser,
  localMentorPolicyDataFor,
  localMentorProactiveInputs,
  localMentorTurnRecord,
} from "./localDb";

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

let dispatchInFlight: Promise<MentorAgendaDispatchResult> | null = null;

/**
 * Despacha a agenda vencida uma vez só: timer exato, tick de 5 min, retorno
 * ao primeiro plano e evento do chat podem chamar juntos — sem esta trava o
 * mesmo follow-up entrava duas vezes na conversa.
 */
export function dispatchMentorAgendaLocal(input?: {
  now?: number;
  timeZone?: string;
}): Promise<MentorAgendaDispatchResult> {
  if (dispatchInFlight) return dispatchInFlight;
  dispatchInFlight = runDispatchMentorAgendaLocal(input).finally(() => {
    dispatchInFlight = null;
  });
  return dispatchInFlight;
}

async function runDispatchMentorAgendaLocal(input?: {
  now?: number;
  timeZone?: string;
}): Promise<MentorAgendaDispatchResult> {
  const now = input?.now ?? Date.now();
  const iso = new Date(now).toISOString();
  const tz = mentorTimeZone(input?.timeZone);
  const result: MentorAgendaDispatchResult = {
    delivered: 0,
    cancelled: 0,
    skipped: [],
    nextAt: null,
  };
  const raw = await localMentorProactiveInputs();
  const settings = raw.settings ?? ({} as any);
  const { policyData, facts, progress } = await localMentorPolicyDataFor();
  const daysToExam = nextExamInDays(settings?.exams as any, now);
  const agenda = await localMentorAgendaList({ state: "pending" });
  const pauseReason = mentorPauseSkipReason(settings, now);

  const cancel = async (item: { id: number }, reason: string) => {
    await localMentorAgendaSetState({
      id: item.id,
      state: "cancelled",
      reason,
    });
    await localMentorTurnRecord({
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
    // Dia da prova cala recado comum, mas não follow-up nem o recado
    // do próprio dia da prova (espelho do servidor).
    if (
      daysToExam === 0 &&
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
      // Dedupe por id do item: se a mensagem já existe (despacho anterior
      // interrompido depois de gravar), só fecha o item, sem duplicar.
      if (item.messageId) {
        const existing = await localMentorMessagesForUser({ limit: 500 });
        if (existing.some((m) => Number(m.id) === Number(item.messageId))) {
          await localMentorAgendaSetState({
            id: item.id,
            state: "delivered",
            deliveredAt: iso,
            messageId: item.messageId,
          });
          result.delivered += 1;
          continue;
        }
      }
      // Texto final pré-gerado (o mesmo da notificação com app fechado):
      // entrega exatamente ele, sem recalcular nem passar de novo no
      // guardião — ele já foi gerado deterministicamente na sincronização.
      // Pausa/prova/validade acima já valeram.
      const preGenerated = item.body?.trim() ? item.body : null;
      if (preGenerated) {
        const saved = await localMentorMessageAppend({
          threadId: item.threadId,
          role: "assistant",
          content: preGenerated,
          kind: MENTOR_FOLLOWUP_KIND,
          createdAt: iso,
        });
        await localMentorAgendaSetState({
          id: item.id,
          state: "delivered",
          deliveredAt: iso,
          messageId: saved.id,
        });
        await localMentorTurnRecord({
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
        const saved = await localMentorMessageAppend({
          threadId: item.threadId,
          role: "assistant",
          content: userText,
          kind: MENTOR_FOLLOWUP_KIND,
          createdAt: iso,
        });
        await localMentorAgendaSetState({
          id: item.id,
          state: "delivered",
          deliveredAt: iso,
          messageId: saved.id,
        });
        await localMentorTurnRecord({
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
          pendingRevisions: policyData?.pendingRevisions ?? null,
          daysWithoutStudy: policyData?.daysWithoutStudy ?? null,
          accuracy: policyData?.accuracy ?? null,
        },
      });
      const ctx: MentorPolicyContext = {
        now,
        data: policyData ?? {},
        facts: (facts ?? []) as any,
        allowedNumbers: built.numbers,
        contextSalt: `follow_up:${item.id}`,
        formato: "relatorio",
      };
      const specificity = assertRecado(built.text, ctx, "relatorio");
      if (!specificity.ok) {
        await cancel(item, specificity.reason ?? "sem_dado_verificavel");
        continue;
      }
      const saved = await localMentorMessageAppend({
        threadId: item.threadId,
        role: "assistant",
        content: built.text,
        kind: MENTOR_FOLLOWUP_KIND,
        citations: specificity.citations,
        createdAt: iso,
      });
      await localMentorAgendaSetState({
        id: item.id,
        state: "delivered",
        deliveredAt: iso,
        messageId: saved.id,
      });
      await localMentorTurnRecord({
        kind: "proactive",
        contextHash: `follow_up:${item.id}`,
        delivered: true,
        messageId: saved.id,
        at: iso,
      });
      result.delivered += 1;
      continue;
    }

    let swapText: string | null = null;
    let swapProactive: any = null;
    let swapNumbers: number[] = [];
    let factText: string | null = null;
    if (item.intent && isMentorExtraIntent(item.intent)) {
      // Extra revalida com os sinais extras, nunca pelo núcleo v2:
      // check-in/progresso/meta/retorno/véspera/pós-simulado morriam
      // aqui com motivo_morto e a mensagem era apagada.
      const freshExtra = revalidateMentorExtraRecado({
        intent: item.intent,
        data: policyData ?? {},
        progress: { ...(progress ?? {}), today: localDayISO(new Date(now)) },
      });
      if (freshExtra.action === "skip") {
        if (item.messageId) await localMentorMessagesDelete([item.messageId]);
        await cancel(item, "motivo_morto");
        continue;
      }
      const signal = freshExtra.signal;
      factText = signal.fact;
      swapNumbers = signal.numbers;
      swapProactive = {
        intent: signal.intent,
        fingerprint: signal.fingerprint,
        actionRoute: signal.action.route,
        actionLabel: signal.action.label,
      };
      if (item.fingerprint !== signal.fingerprint) swapText = signal.fact;
    } else if (item.intent) {
      const delivered = await localMentorAgendaList({ state: "delivered" });
      const history: MentorDeliveredFact[] = delivered
        .filter((row) => row.fingerprint && row.id !== item.id)
        .map((row) => ({
          fingerprint: row.fingerprint!,
          at: Date.parse(row.deliveredAt ?? row.at),
        }));
      const fresh = revalidateMentorRecado({
        intent: item.intent as MentorIntent,
        fingerprint: item.fingerprint,
        data: policyData ?? {},
        history,
        now,
        // Sem cooldown de fato: 0 desliga o padrão de 72h do núcleo.
        cooldownMsByIntent: { [item.intent]: 0 },
      });
      if (fresh.action === "skip") {
        const stillHasData = mentorIntentsWithData(policyData ?? {}).includes(
          item.intent as MentorIntent,
        );
        if (fresh.reason === "motivo_morto" && stillHasData) {
          swapText = mentorIntentFallback(
            item.intent as MentorIntent,
            policyData ?? {},
          );
          factText = swapText;
          swapNumbers = swapText ? extractNumbers(swapText) : [];
        } else {
          if (item.messageId) await localMentorMessagesDelete([item.messageId]);
          await cancel(item, fresh.reason);
          continue;
        }
      } else if (fresh.action === "deliver") {
        factText = fresh.signal.fact;
        swapNumbers = extractNumbers(fresh.signal.fact);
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
        factText = fresh.signal.fact;
        swapNumbers = extractNumbers(fresh.signal.fact);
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
    const messages = await localMentorMessagesForUser({ limit: 500 });
    const stored = messages.find(
      (m) => Number(m.id) === Number(item.messageId),
    );
    if (!stored) {
      await cancel(item, "mensagem_ausente");
      continue;
    }
    const ctx: MentorPolicyContext = {
      now,
      data: policyData ?? {},
      facts: (facts ?? []) as any,
      allowedNumbers: [...policyNumbers(policyData), ...swapNumbers],
      contextSalt: `recado:${item.id}`,
      formato: "relatorio",
      intent: item.intent ?? undefined,
      factNumbers: swapNumbers,
    };
    let deliveredText = swapText ?? stored.content;
    let specificity = assertRecado(deliveredText, ctx, "relatorio");
    if (!specificity.ok && factText && factText !== deliveredText) {
      const retry = assertRecado(factText, ctx, "relatorio");
      if (retry.ok) {
        deliveredText = factText;
        specificity = retry;
      }
    }
    if (!specificity.ok) {
      await localMentorMessagesDelete([stored.id]);
      await cancel(item, specificity.reason ?? "sem_dado_verificavel");
      continue;
    }
    const fresh = await localMentorMessageAppend({
      threadId: stored.threadId,
      role: "assistant",
      content: deliveredText,
      kind: stored.kind,
      citations: specificity.citations ?? stored.citations,
      opportunityId: stored.opportunityId,
      opportunity: stored.opportunity,
      proactive: swapProactive ?? stored.proactive ?? null,
      createdAt: iso,
    });
    await localMentorMessagesDelete([stored.id]);
    await localMentorAgendaSetState({
      id: item.id,
      state: "delivered",
      deliveredAt: iso,
      messageId: fresh.id,
    });
    result.delivered += 1;
  }

  const remaining = await localMentorAgendaList({ state: "pending" });
  const next = remaining
    .map((item) => Date.parse(item.at))
    .filter((value) => Number.isFinite(value) && value > now)
    .sort((a, b) => a - b)[0];
  result.nextAt = next ?? null;
  return result;
}
