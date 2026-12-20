/**
 * Orquestrador do motor de proatividade no servidor (P0).
 *
 * Mesma sequência do espelho local: lê o storage, reconstrói a tabela de fatos,
 * avalia o catálogo, chama o veredito puro e entrega a mensagem escolhida
 * do ciclo (sem teto, cooldown ou gap; só pausa/limite explícitos calam).
 * Zero IA, zero rede: o texto é o molde do sinal, sempre pelo guardião.
 */
import type {
  MentorMessage,
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "../shared/types";
import type {
  MentorPolicyContext,
  MentorPolicyData,
} from "../shared/mentorPolicy";
import {
  assertRecado,
  decideMentorDelivery,
  mentorPauseSkipReason,
} from "../shared/mentorPolicy";
import { buildMentorStudentModel } from "../shared/mentorModel";
import { mentorVerdictBreakdown } from "../shared/mentorVerdict";
import {
  MENTOR_OPPORTUNITY_KIND,
  mentorDeliverySkipReason,
  mentorOfferedToIgnore,
} from "../shared/mentorDelivery";
import { mentorOpportunityLabel } from "../shared/mentorOpportunity";
import {
  candidateFactLites,
  candidateNumbers,
  catalogPolicyData,
  catalogActionKind,
  deliveryHistory,
  planMentorCycle,
} from "../shared/mentorCycle";
import type { MentorCatalogCandidate } from "../shared/mentorCatalog";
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
  const [
    topics,
    disciplines,
    revisions,
    errors,
    settings,
    facts,
    flashcards,
    essays,
    attempts,
  ] = await Promise.all([
    storage.getTopicsByUser(userId),
    storage.getDisciplinesByUser(userId),
    storage.getRevisionsByUser(userId),
    storage
      .getQuestionErrorsByUser(userId, { limit: 200 })
      .then((page) => page.items),
    storage.getUserSettings(userId),
    storage.listMentorFacts(userId),
    storage.getFlashcardsByUser(userId),
    storage.getEssaysByUser(userId),
    storage.getQuestionAttempts(userId, 500),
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
  await storage.pruneMentorTurns(userId, now);

  const today = localDayISO(new Date(now));
  const turns = await storage.getMentorTurnsForLocalDay(userId, today);
  const messages = await storage.listMentorMessagesForUser(userId, 200);
  const history: MentorOpportunityRecord[] =
    await storage.listMentorOpportunities(userId, { limit: 500 });
  let deliveredToday = turns.filter(
    (turn) =>
      turn.delivered &&
      !String(turn.contextHash ?? "").startsWith("follow_up:"),
  ).length;
  // Sem teto aprendido, sem cooldown e sem gap: só o limite diário que o
  // aluno definiu explicitamente em settings pode segurar a entrega.
  // Ausente/0 = sem limite (o Mentor fala quando e quanto quiser).
  const explicitCapRaw = Number((userSettings as any)?.mentorDailyCap);
  const explicitCap =
    Number.isFinite(explicitCapRaw) && explicitCapRaw > 0
      ? Math.round(explicitCapRaw)
      : null;
  // Fase 0: quem cala é o dono. A pausa é lida da política única e vale para
  // o card e para o push; nenhum horário bloqueia nada.
  const pauseReason = mentorPauseSkipReason(userSettings, now);
  const deliveryEnabled = userSettings.mentorOpportunityDelivery !== false;

  if (pauseReason) {
    // Pausa ativa: nada é preparado, nada é entregue, e o motivo fica gravado
    // com a data de fim que o aluno escolheu nos settings.
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: `pausado_ate:${today}`,
      skipReason: pauseReason,
      breakerTripped: false,
      measurements: null,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    return {
      prepared: 0,
      decided: 0,
      delivered: 0,
      skipped: [{ key: pauseReason, reason: pauseReason }],
      deliveredKeys: [],
    };
  }

  // 24 h sem reação: o item mostrado vira dispensa automática.
  for (const id of mentorOfferedToIgnore(history, now)) {
    await storage.setMentorOpportunityState(userId, id, "ignored", {
      reactionAt: new Date(now).toISOString(),
    });
  }

  const fourteenDaysAgo = now - 14 * 86_400_000;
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

  const previousFacts = await storage.listStudentFacts(userId);
  const plan = planMentorCycle({
    topics,
    disciplines,
    revisions,
    errors,
    settings: userSettings,
    declaredFacts: facts,
    attempts,
    flashcards,
    essays,
    model,
    history,
    previousFacts,
    now,
    deliveriesToday: deliveredToday,
    cycleDelivered: 0,
  });
  await storage.upsertStudentFacts(userId, plan.facts);
  const measurements = plan.measurements.length ? plan.measurements : null;
  const freshKeys = new Set(plan.candidates.map((row) => row.key));
  for (const row of history) {
    if (row.state === "prepared" && !freshKeys.has(row.key)) {
      await storage.setMentorOpportunityState(userId, row.id, "moot");
    }
  }

  const result: MentorProactiveCycleResult = {
    prepared: plan.candidates.length,
    decided: plan.candidates.length,
    delivered: 0,
    skipped: plan.verdict.rejected.map((row) => ({
      key: row.candidateKey,
      reason: row.reason,
    })),
    deliveredKeys: [],
  };
  const declaredSkip = result.skipped.find(
    (row) => row.reason === "ausencia_declarada",
  )?.reason;
  const skipReason =
    declaredSkip ?? result.skipped[0]?.reason ?? "sem_fato";

  if (!plan.verdict.chosen) {
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: plan.verdict.contextHash,
      skipReason,
      breakerTripped: false,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    return result;
  }

  // Todos os grupos com fato falam neste ciclo (um por grupo); o teto
  // explícito do aluno, se houver, é a única conta que segura.
  const cycleTexts: string[] = [];
  for (const chosen of plan.verdict.choices) {
  const candidate = chosen.candidate;
  if (explicitCap != null && deliveredToday >= explicitCap) {
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: "teto_atingido",
      breakerTripped: false,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    result.skipped.push({ key: candidate.key, reason: "teto_atingido" });
    break;
  }
  const opportunity: MentorOpportunityRecord =
    await storage.upsertMentorOpportunity(userId, {
      key: candidate.key,
      kind: catalogActionKind(candidate),
      state: "prepared",
      topicId: candidate.topicId ?? null,
      disciplineId: candidate.disciplineId ?? null,
      topicName: candidate.topicName ?? null,
      disciplineName: candidate.disciplineName ?? null,
      signalId: candidate.signalId,
      groupKey: candidate.group,
      attribute: candidate.attribute,
      factKeys: candidate.factKeys,
      materialityValue: candidate.materialityValue,
      signalCount:
        candidate.form === "aggregated" ? candidate.numberValue : null,
      reasonCode: candidate.reason,
      createdAt: new Date(now).toISOString(),
      validUntil: new Date(candidate.validUntil).toISOString(),
      urgency: candidate.urgency,
      evidence: candidate.evidence,
      prepared: candidate.prepared,
      text: null,
      notificationBody: null,
      format: null,
      messageId: null,
      decision: null,
      pushDecision: null,
      reactionAt: null,
      offeredAt: null,
    });

  // Fase 0: o breakdown é o veredito real, o mesmo nos dois motores.
  const components = mentorVerdictBreakdown(
    candidate,
    deliveryHistory(history),
    now,
  );
  const decision: MentorOpportunityDecision = {
    action: "send",
    reason: chosen.reason,
    channel: "card",
    score: components.score,
    breakdown: {
      value: components.materiality,
      urgency: components.urgency,
      novelty: components.novelty,
      timing: components.reasonWeight,
      penalty: components.penalty,
      materiality: components.materiality,
      reasonWeight: components.reasonWeight,
    },
    at: now,
  };
  await storage.setMentorOpportunityState(
    userId,
    opportunity.id,
    opportunity.state,
    {
      decision,
      pushDecision: null,
    },
  );

  const skip = mentorDeliverySkipReason({
    enabled: deliveryEnabled,
    record: opportunity,
    decision,
    now,
    daysToExam: model.daysToExam,
  });
  if (skip) {
    result.skipped.push({ key: candidate.key, reason: skip });
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: skip,
      breakerTripped: false,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    continue;
  }

  const ctx: MentorPolicyContext = {
    now,
    data: catalogPolicyData(input.policyData, candidate),
    facts: candidateFactLites(candidate),
    // 0 = sem limite no veredito compartilhado.
    dailyCap: explicitCap ?? 0,
    deliveredToday,
    recentTexts,
    contextSalt: chosen.candidateKey,
    formato: "relatorio",
    allowedNumbers: candidateNumbers(candidate),
    intent: candidate.signalId,
    factNumbers: candidateNumbers(candidate),
    cycleTexts,
  };
  const specificity = assertRecado(chosen.text, ctx, "relatorio");
  const verdict = specificity.ok
    ? decideMentorDelivery({ text: chosen.text }, ctx)
    : null;
  if (
    !verdict ||
    verdict.action !== "deliver" ||
    verdict.usedTemplate ||
    verdict.text !== chosen.text.trim()
  ) {
    const reason =
      verdict && verdict.action !== "deliver"
        ? verdict.skipReason
        : (specificity.reason ?? "sem_dado_verificavel");
    result.skipped.push({ key: candidate.key, reason: String(reason) });
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: String(reason),
      breakerTripped: false,
      measurements,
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
    citations: candidate.evidence,
    opportunityId: opportunity.id,
    opportunity: {
      id: opportunity.id,
      label:
        candidate.topicName?.trim() ||
        mentorOpportunityLabel(catalogActionKind(candidate)),
      route: candidate.prepared.route,
      state: "offered",
    },
    createdAt: iso,
  });
  await storage.markMentorOpportunityOffered(userId, opportunity.id, {
    text: verdict.text,
    format: "relatorio",
    messageId: message.id,
    offeredAt: iso,
    signalCount: candidate.form === "aggregated" ? candidate.numberValue : null,
  });
  await storage.recordMentorTurn(userId, {
    kind: "proactive",
    contextHash: verdict.contextHash,
    breakerTripped: false,
    measurements,
    delivered: true,
    messageId: message.id,
    at: iso,
  });

  // O card não cancela mais a agenda do dia: sem teto, recado planejado
  // e card convivem; quem cala é só a pausa explícita do aluno.
  result.delivered += 1;
  deliveredToday += 1;
  cycleTexts.push(verdict.text);
  result.deliveredKeys.push(candidate.key);
  }
  return result;
}
