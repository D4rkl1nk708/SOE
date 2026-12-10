/**
 * Orquestrador do motor de proatividade no servidor (F1 + F2).
 *
 * Mesma sequência do espelho local: lê o storage, monta o retrato, detecta os
 * três gatilhos, prepara o trabalho e grava a decisão. Na F2 o melhor item,
 * se passar nos freios de novo, vira UMA mensagem na conversa. Zero IA, zero
 * rede: o texto é montado de regra.
 */
import type {
  MentorMessage,
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "../shared/types";
import type { MentorPolicyContext, MentorPolicyData } from "../shared/mentorPolicy";
import {
  assertRecado,
  decideMentorDelivery,
  mentorDailyCapForDay,
} from "../shared/mentorPolicy";
import { buildMentorStudentModel } from "../shared/mentorModel";
import { detectMentorEvents } from "../shared/mentorEvents";
import {
  mentorOpportunityLabel,
  prepareMentorOpportunity,
} from "../shared/mentorOpportunity";
import {
  decideMentorOpportunity,
} from "../shared/mentorDecision";
import {
  MENTOR_OPPORTUNITY_KIND,
  mentorDeliverySkipReason,
  mentorOfferedToIgnore,
  mentorOpportunityCitations,
  mentorOpportunityTextResult,
} from "../shared/mentorDelivery";
import { localDayFrom, localDayISO } from "../shared/localDay";
import * as storage from "./jsonStorage";

export type MentorProactiveOrigin = "abertura" | "fim_de_sessao" | "retorno";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: string }>;
  deliveredKeys: string[];
}

function questionsToday(
  messages: Array<{ role: string; content: string; createdAt?: string | null }>,
): boolean {
  const today = localDayISO();
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      localDayFrom(message.createdAt) === today &&
      String(message.content ?? "").includes("?"),
  );
}

export async function runMentorProactiveCycle(
  userId: number,
  input: {
    now?: number;
    origem?: MentorProactiveOrigin;
    channel?: "card" | "push";
    /**
     * Fotografia canônica do dia, a mesma do recado semanal (o router monta).
     * É o contexto que o guard e o texto do card usam: número fora daqui cala.
     */
    policyData: MentorPolicyData;
  },
): Promise<MentorProactiveCycleResult> {
  const now = input.now ?? Date.now();
  const [topics, disciplines, revisions, errors, settings, facts] =
    await Promise.all([
      storage.getTopicsByUser(userId),
      storage.getDisciplinesByUser(userId),
      storage.getRevisionsByUser(userId),
      storage.getQuestionErrorsByUser(userId, { limit: 200 }).then(
        (page) => page.items,
      ),
      storage.getUserSettings(userId),
      storage.listMentorFacts(userId),
    ]);
  const userSettings = settings ?? ({} as NonNullable<typeof settings>);
  const model = buildMentorStudentModel({
    topics,
    disciplines,
    revisions,
    errors,
    settings: userSettings,
    facts: facts.map((fact) => ({
      kind: fact.kind,
      key: fact.key,
      value: fact.value,
      confidence: fact.confidence,
    })),
    now,
  });

  await storage.pruneMentorOpportunities(userId, now);

  const today = localDayISO(new Date(now));
  const turns = await storage.getMentorTurnsForLocalDay(userId, today);
  const messages = await storage.listMentorMessagesForUser(userId, 200);
  const history: MentorOpportunityRecord[] =
    await storage.listMentorOpportunities(userId, { limit: 500 });
  const dailyCap = mentorDailyCapForDay(userSettings.mentorDailyCap, 3);
  let deliveredToday = turns.filter((turn) => turn.delivered).length;
  let pushLeft = Math.max(0, dailyCap - deliveredToday);
  const questionToday = questionsToday(messages);
  const quietHours = {
    enabled: userSettings.mentorQuietHoursEnabled !== false,
    fromHour: userSettings.mentorQuietFromHour ?? 22,
    toHour: userSettings.mentorQuietToHour ?? 7,
  };
  const deliveryEnabled = userSettings.mentorOpportunityDelivery !== false;
  // "1 card por dia" olha o que foi mostrado, não o que foi decidido.
  let cardDeliveredToday = history.some(
    (row) =>
      row.messageId != null &&
      row.offeredAt != null &&
      localDayFrom(row.offeredAt) === today,
  );

  // 24 h sem reação: o item mostrado vira dispensa automática.
  for (const id of mentorOfferedToIgnore(history, now)) {
    await storage.setMentorOpportunityState(userId, id, "ignored", {
      reactionAt: new Date(now).toISOString(),
    });
  }

  const events = detectMentorEvents(model, now).slice(0, 12);
  const factsLite = facts.map((fact) => ({
    kind: fact.kind,
    key: fact.key,
    value: fact.value,
    confidence: fact.confidence,
  }));
  const fourteenDaysAgo = now - 14 * 86_400_000;
  // "Depois" é um pedido explícito de voltar em 24 h: o texto daquele item
  // não conta como repetição, senão o guard mataria a própria promessa.
  const snoozedMessageIds = new Set(
    history
      .filter((row) => row.state === "snoozed" && row.messageId != null)
      .map((row) => Number(row.messageId)),
  );
  const recentTexts = messages
    .filter(
      (message) =>
        message.role === "assistant" &&
        Date.parse(message.createdAt) >= fourteenDaysAgo &&
        !snoozedMessageIds.has(message.id),
    )
    .map((message) => message.content);

  // Reavaliação na abertura: item que não é mais gerado (material mudou,
  // revisão concluída, janela fechou) é cancelado, não fica pendurado.
  const freshKeys = new Set(events.map((event) => event.key));
  for (const row of history) {
    if (row.state === "prepared" && !freshKeys.has(row.key)) {
      await storage.setMentorOpportunityState(userId, row.id, "moot");
    }
  }

  const result: MentorProactiveCycleResult = {
    prepared: 0,
    decided: 0,
    delivered: 0,
    skipped: [],
    deliveredKeys: [],
  };

  for (const event of events) {
    const opportunity = prepareMentorOpportunity({
      event,
      model,
      revisions,
      errors,
      now,
    });
    if (!opportunity) continue;
    result.prepared += 1;

    const record = await storage.upsertMentorOpportunity(userId, {
      ...opportunity,
      createdAt: new Date(opportunity.createdAt).toISOString(),
      validUntil: new Date(opportunity.validUntil).toISOString(),
      state: "prepared",
      text: null,
      notificationBody: null,
      format: null,
      messageId: null,
      decision: null,
      pushDecision: null,
      reactionAt: null,
      offeredAt: null,
    });

    const card: MentorOpportunityDecision = decideMentorOpportunity({
      opportunity,
      model,
      now,
      channel: "card",
      history,
      budget: { pushLeft, questionToday, lastPushAt: null },
      quietHours,
    });
    const push: MentorOpportunityDecision = decideMentorOpportunity({
      opportunity,
      model,
      now,
      channel: "push",
      history,
      budget: { pushLeft, questionToday, lastPushAt: null },
      quietHours,
    });

    await storage.setMentorOpportunityState(userId, record.id, record.state, {
      decision: card,
      pushDecision: push,
    });
    // O teto é do dia e do ciclo: cada push enviado desconta do próximo item.
    if (push.action === "send") pushLeft = Math.max(0, pushLeft - 1);
    result.decided += 1;

    if (card.action === "skip") {
      result.skipped.push({ key: opportunity.key, reason: card.reason });
      continue;
    }

    const skip = mentorDeliverySkipReason({
      enabled: deliveryEnabled,
      record,
      decision: card,
      now,
      daysToExam: model.daysToExam,
      hour: new Date(now).getHours(),
      quietHours,
      deliveredToday,
      dailyCap,
      cardDeliveredToday,
    });
    if (skip) {
      result.skipped.push({ key: opportunity.key, reason: skip });
      continue;
    }

    const textResult = mentorOpportunityTextResult({
      opportunity,
      data: input.policyData,
    });
    const text = textResult.text;
    if (!text) {
      // Tópico com número no nome tem motivo próprio, nunca low_confidence:
      // é esse número que o F3 vai medir para decidir o conserto do guardião.
      const reason = textResult.reason ?? "low_confidence";
      result.skipped.push({ key: opportunity.key, reason });
      await storage.setMentorOpportunityState(userId, record.id, record.state, {
        decision: { ...card, action: "skip", reason },
        pushDecision: push,
      });
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `motor|${opportunity.key}`,
        skipReason: reason,
        delivered: false,
        at: new Date(now).toISOString(),
      });
      continue;
    }

    const ctx: MentorPolicyContext = {
      now,
      data: input.policyData,
      facts: factsLite,
      dailyCap,
      deliveredToday,
      recentTexts,
      contextSalt: `motor|${opportunity.key}`,
      formato: "relatorio",
    };
    // O guard roda no texto do card. O template genérico NÃO entra: se o texto
    // do item não passar, o card silencia em vez de voltar ao número solto.
    const specificity = assertRecado(text, ctx, "relatorio");
    const verdict = specificity.ok
      ? decideMentorDelivery({ text }, ctx)
      : null;
    if (
      !verdict ||
      verdict.action !== "deliver" ||
      verdict.usedTemplate ||
      verdict.text !== text.trim()
    ) {
      const reason =
        verdict && verdict.action !== "deliver"
          ? verdict.skipReason
          : (specificity.reason ?? "sem_dado_verificavel");
      result.skipped.push({ key: opportunity.key, reason: String(reason) });
      await storage.recordMentorTurn(userId, {
        kind: "proactive",
        contextHash: `motor|${opportunity.key}`,
        skipReason: String(reason),
        delivered: false,
        at: new Date(now).toISOString(),
      });
      continue;
    }

    const iso = new Date(now).toISOString();
    const message: MentorMessage = await storage.appendMentorMessage(userId, {
      role: "assistant",
      content: verdict.text,
      kind: MENTOR_OPPORTUNITY_KIND,
      citations: mentorOpportunityCitations(opportunity),
      opportunityId: record.id,
      opportunity: {
        id: record.id,
        // Nome exato no botão; o rótulo genérico é só o último recurso.
        label: opportunity.topicName?.trim() || mentorOpportunityLabel(opportunity.kind),
        route: opportunity.prepared.route,
        state: "offered",
      },
      createdAt: iso,
    });
    // Depois de a mensagem existir: um write marca offered + texto + formato
    // + messageId. É essa marca que impede o próximo ciclo de duplicar.
    await storage.markMentorOpportunityOffered(userId, record.id, {
      text: verdict.text,
      format: "relatorio",
      messageId: message.id,
      offeredAt: iso,
    });
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: verdict.contextHash,
      delivered: true,
      messageId: message.id,
      at: iso,
    });

    // O card ocupa o slot do dia: o recado pendente só cai agora.
    const pending = await storage.listMentorAgenda(userId, { state: "pending" });
    const todayAgenda = pending.filter(
      (item) => localDayFrom(item.at) === today,
    );
    for (const item of todayAgenda) {
      await storage.updateMentorAgendaState(userId, item.id, "cancelled");
    }
    await storage.deleteMentorMessages(
      userId,
      todayAgenda.map((item) => item.messageId),
    );

    result.delivered += 1;
    deliveredToday += 1;
    cardDeliveredToday = true;
    result.deliveredKeys.push(opportunity.key);
    // Sem break: os outros itens continuam preparados e decididos para a
    // auditoria; o portão de 1 card por dia os barra em seguida.
  }

  return result;
}
