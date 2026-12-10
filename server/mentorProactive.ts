/**
 * Orquestrador do motor de proatividade no servidor (F1, silencioso).
 *
 * Mesma sequência do espelho local: lê o storage, monta o retrato, detecta os
 * três gatilhos, prepara o trabalho e grava a decisão. Zero linha em
 * mentorMessage/mentorAgenda/thread, zero IA, zero rede.
 */
import type { MentorOpportunityRecord } from "../shared/types";
import { mentorDailyCapForDay } from "../shared/mentorPolicy";
import { buildMentorStudentModel } from "../shared/mentorModel";
import { detectMentorEvents } from "../shared/mentorEvents";
import { prepareMentorOpportunity } from "../shared/mentorOpportunity";
import {
  decideMentorOpportunity,
  type MentorDecisionReason,
} from "../shared/mentorDecision";
import { localDayFrom, localDayISO } from "../shared/localDay";
import * as storage from "./jsonStorage";

export type MentorProactiveOrigin = "abertura" | "fim_de_sessao" | "retorno";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: MentorDecisionReason }>;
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
  input?: {
    now?: number;
    origem?: MentorProactiveOrigin;
    channel?: "card" | "push";
  },
): Promise<MentorProactiveCycleResult> {
  const now = input?.now ?? Date.now();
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

  const today = localDayISO();
  const turns = await storage.getMentorTurnsForLocalDay(userId, today);
  const messages = await storage.listMentorMessagesForUser(userId, 200);
  const history: MentorOpportunityRecord[] =
    await storage.listMentorOpportunities(userId, { limit: 500 });
  const dailyCap = mentorDailyCapForDay(userSettings.mentorDailyCap, 3);
  const deliveredToday = turns.filter((turn) => turn.delivered).length;
  let pushLeft = Math.max(0, dailyCap - deliveredToday);
  const questionToday = questionsToday(messages);
  const quietHours = {
    enabled: userSettings.mentorQuietHoursEnabled !== false,
    fromHour: userSettings.mentorQuietFromHour ?? 22,
    toHour: userSettings.mentorQuietToHour ?? 7,
  };

  const events = detectMentorEvents(model, now).slice(0, 12);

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

    await storage.setMentorOpportunityState(userId, record.id, record.state, {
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
