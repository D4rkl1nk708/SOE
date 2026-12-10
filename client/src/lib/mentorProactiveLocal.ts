/**
 * Orquestrador local do motor de proatividade (F1, silencioso).
 *
 * Roda só quando o aluno abre o app, volta ao primeiro plano ou termina uma
 * sessão. Sem cron, sem serviço contínuo, sem rede e sem IA: lê o Dexie, pensa
 * e grava a decisão. Nada aparece na tela e nada entra na conversa ou agenda.
 */
import type { MentorOpportunityRecord } from "@shared/types";
import { mentorDailyCapForDay } from "@shared/mentorPolicy";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { detectMentorEvents } from "@shared/mentorEvents";
import { prepareMentorOpportunity } from "@shared/mentorOpportunity";
import {
  decideMentorOpportunity,
  type MentorDecisionReason,
} from "@shared/mentorDecision";
import { localDayFrom, localDayISO } from "@shared/localDay";
import {
  localMentorDecisionList,
  localMentorMessagesForUser,
  localMentorOpportunityList,
  localMentorOpportunityPrune,
  localMentorOpportunitySetState,
  localMentorOpportunityUpsert,
  localMentorProactiveInputs,
  localMentorTurnList,
} from "./localDb";

export type MentorProactiveOrigin = "abertura" | "fim_de_sessao" | "retorno";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: MentorDecisionReason }>;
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

  await localMentorOpportunityPrune(now);

  const turns = await localMentorTurnList({ limit: 200 });
  const messages = await localMentorMessagesForUser({ limit: 200 });
  const history: MentorOpportunityRecord[] =
    await localMentorDecisionList({ limit: 500 });
  const dailyCap = mentorDailyCapForDay(settings.mentorDailyCap, 3);
  let pushLeft = Math.max(0, dailyCap - turns.deliveredToday);
  const questionToday = questionsToday(messages);
  const quietHours = {
    enabled: settings.mentorQuietHoursEnabled !== false,
    fromHour: settings.mentorQuietFromHour ?? 22,
    toHour: settings.mentorQuietToHour ?? 7,
  };

  const events = detectMentorEvents(model, now).slice(0, 12);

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
    });

    const card = decideMentorOpportunity({
      opportunity,
      model,
      now,
      channel: "card",
      history,
      budget: { pushLeft, questionToday, lastPushAt: null },
      quietHours,
    });
    const push = decideMentorOpportunity({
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
    } else {
      result.deliveredKeys.push(opportunity.key);
    }
  }

  return result;
}
