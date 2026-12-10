/**
 * Orquestrador local do motor de proatividade (F1 + F2).
 *
 * Roda só quando o aluno abre o app, volta ao primeiro plano ou termina uma
 * sessão. Sem cron, sem serviço contínuo, sem rede e sem IA: lê o Dexie, pensa
 * e, na F2, entrega no máximo um item por dia dentro da conversa.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "@shared/types";
import type { MentorPolicyContext } from "@shared/mentorPolicy";
import {
  assertRecado,
  decideMentorDelivery,
  mentorDailyCapForDay,
} from "@shared/mentorPolicy";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { detectMentorEvents } from "@shared/mentorEvents";
import {
  mentorOpportunityLabel,
  prepareMentorOpportunity,
} from "@shared/mentorOpportunity";
import { decideMentorOpportunity } from "@shared/mentorDecision";
import {
  MENTOR_OPPORTUNITY_KIND,
  mentorDeliverySkipReason,
  mentorOfferedToIgnore,
  mentorOpportunityCitations,
  mentorOpportunityTextResult,
} from "@shared/mentorDelivery";
import { localDayFrom, localDayISO } from "@shared/localDay";
import {
  localMentorAgendaList,
  localMentorAgendaSetState,
  localMentorDecisionList,
  localMentorMessageAppend,
  localMentorMessagesDelete,
  localMentorMessagesForUser,
  localMentorOpportunityList,
  localMentorOpportunityMarkOffered,
  localMentorOpportunityPrune,
  localMentorOpportunitySetState,
  localMentorOpportunityUpsert,
  localMentorPolicyDataFor,
  localMentorProactiveInputs,
  localMentorTurnList,
  localMentorTurnRecord,
} from "./localDb";

export type MentorProactiveOrigin = "abertura" | "fim_de_sessao" | "retorno";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: string }>;
  deliveredKeys: string[];
}

/** Quantas perguntas o mentor já fez hoje (1 por dia é regra dura). */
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

export async function runMentorProactiveLocalCycle(input?: {
  now?: number;
  origem?: MentorProactiveOrigin;
}): Promise<MentorProactiveCycleResult> {
  const now = input?.now ?? Date.now();
  const raw = await localMentorProactiveInputs();
  const settings = raw.settings ?? ({} as typeof raw.settings);
  const model = buildMentorStudentModel({ ...raw, now });
  // Mesma fotografia do recado semanal: é ela que o guard e o texto usam.
  const { policyData, facts, capChoice } = await localMentorPolicyDataFor();

  await localMentorOpportunityPrune(now);

  const today = localDayISO(new Date(now));
  const turns = await localMentorTurnList({ limit: 200 });
  const messages = await localMentorMessagesForUser({ limit: 200 });
  const history: MentorOpportunityRecord[] =
    await localMentorDecisionList({ limit: 500 });
  const dailyCap = mentorDailyCapForDay(
    capChoice ?? settings.mentorDailyCap,
    3,
  );
  let deliveredToday = turns.deliveredToday;
  let pushLeft = Math.max(0, dailyCap - deliveredToday);
  const questionToday = questionsToday(messages);
  const quietHours = {
    enabled: settings.mentorQuietHoursEnabled !== false,
    fromHour: settings.mentorQuietFromHour ?? 22,
    toHour: settings.mentorQuietToHour ?? 7,
  };
  const deliveryEnabled = settings.mentorOpportunityDelivery !== false;
  let cardDeliveredToday = history.some(
    (row) =>
      row.messageId != null &&
      row.offeredAt != null &&
      localDayFrom(row.offeredAt) === today,
  );

  // 24 h sem reação: o item mostrado vira dispensa automática.
  for (const id of mentorOfferedToIgnore(history, now)) {
    await localMentorOpportunitySetState(id, "ignored", {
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

  // Reavaliação na abertura: item que não é mais gerado é cancelado.
  const freshKeys = new Set(events.map((event) => event.key));
  for (const row of history) {
    if (row.state === "prepared" && !freshKeys.has(row.key)) {
      await localMentorOpportunitySetState(row.id, "moot");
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
      revisions: raw.revisions,
      errors: raw.errors,
      now,
    });
    if (!opportunity) continue;
    result.prepared += 1;

    const record = await localMentorOpportunityUpsert({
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

    await localMentorOpportunitySetState(record.id, record.state, {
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
      data: policyData,
    });
    const text = textResult.text;
    if (!text) {
      // Tópico com número no nome tem motivo próprio, nunca low_confidence.
      const reason = textResult.reason ?? "low_confidence";
      result.skipped.push({ key: opportunity.key, reason });
      await localMentorOpportunitySetState(record.id, record.state, {
        decision: { ...card, action: "skip", reason },
        pushDecision: push,
      });
      await localMentorTurnRecord({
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
      data: policyData,
      facts: factsLite,
      dailyCap,
      deliveredToday,
      recentTexts,
      contextSalt: `motor|${opportunity.key}`,
      formato: "relatorio",
    };
    // O guard roda no texto do card; template genérico não entra.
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
      await localMentorTurnRecord({
        kind: "proactive",
        contextHash: `motor|${opportunity.key}`,
        skipReason: String(reason),
        delivered: false,
        at: new Date(now).toISOString(),
      });
      continue;
    }

    const iso = new Date(now).toISOString();
    const message = await localMentorMessageAppend({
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
    // Depois de a mensagem existir: um put marca offered + texto + formato
    // + messageId. É essa marca que impede o próximo ciclo de duplicar.
    await localMentorOpportunityMarkOffered(record.id, {
      text: verdict.text,
      format: "relatorio",
      messageId: message.id,
      offeredAt: iso,
    });
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: verdict.contextHash,
      delivered: true,
      messageId: message.id,
      at: iso,
    });

    // O card ocupa o slot do dia: o recado pendente só cai agora.
    const agenda = await localMentorAgendaList({ state: "pending" });
    const todayAgenda = agenda.filter(
      (item) => localDayFrom(item.at) === today,
    );
    for (const item of todayAgenda) {
      await localMentorAgendaSetState({ id: item.id, state: "cancelled" });
    }
    await localMentorMessagesDelete(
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
