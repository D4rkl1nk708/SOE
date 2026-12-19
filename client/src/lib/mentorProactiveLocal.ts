/**
 * Orquestrador local do motor de proatividade (P0).
 *
 * Mesma sequência do servidor: reconstrói fatos, avalia o catálogo, chama o
 * veredito puro e entrega uma única mensagem por ciclo. Sem cron, sem rede e
 * sem IA: o texto é o molde do sinal, sempre pelo guardião.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "@shared/types";
import type { MentorPolicyContext } from "@shared/mentorPolicy";
import {
  MENTOR_DAILY_CAP_HARD,
  assertRecado,
  decideMentorDelivery,
  mentorDailyCapForDay,
  mentorPauseSkipReason,
} from "@shared/mentorPolicy";
import {
  learnMentorPreferences,
  mentorEffectiveDailyCap,
  sanitizeMentorFeedbackEvents,
} from "@shared/mentorProactiveV2";
import {
  MENTOR_BEAT_MIN_GAP_MS,
  mentorIntentCooldowns,
} from "@shared/mentorBeatV21";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { mentorVerdictBreakdown } from "@shared/mentorVerdict";
import {
  MENTOR_OPPORTUNITY_KIND,
  mentorDeliverySkipReason,
  mentorOfferedToIgnore,
} from "@shared/mentorDelivery";
import { mentorOpportunityLabel } from "@shared/mentorOpportunity";
import {
  candidateFactLites,
  candidateNumbers,
  catalogPolicyData,
  catalogActionKind,
  deliveryHistory,
  planMentorCycle,
} from "@shared/mentorCycle";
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
  localMentorTurnPrune,
  localMentorTurnRecord,
  localStudentFactList,
  localStudentFactUpsert,
} from "./localDb";

export type MentorProactiveOrigin = "abertura" | "fim_de_sessao" | "retorno";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: string }>;
  deliveredKeys: string[];
}

export async function runMentorProactiveLocalCycle(input?: {
  now?: number;
  origem?: MentorProactiveOrigin;
}): Promise<MentorProactiveCycleResult> {
  const now = input?.now ?? Date.now();
  const raw = await localMentorProactiveInputs();
  const settings = raw.settings ?? ({} as typeof raw.settings);
  const model = buildMentorStudentModel({ ...raw, now });
  const { policyData, facts } = await localMentorPolicyDataFor();

  await localMentorOpportunityPrune(now);
  await localMentorTurnPrune(now);

  const today = localDayISO(new Date(now));
  const turns = await localMentorTurnList({ limit: 200 });
  const messages = await localMentorMessagesForUser({ limit: 200 });
  const history: MentorOpportunityRecord[] = await localMentorDecisionList({
    limit: 500,
  });
  const deliveredToday = turns.turns.filter(
    (turn) =>
      turn.delivered &&
      !String(turn.contextHash ?? "").startsWith("follow_up:"),
  ).length;
  const breakerTripped = deliveredToday >= MENTOR_DAILY_CAP_HARD;
  const lastDeliveredAt = turns.turns
    .filter((turn) => turn.delivered)
    .map((turn) => Date.parse(turn.at))
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  const cycleDelivered =
    lastDeliveredAt != null && now - lastDeliveredAt < 15 * 60_000 ? 1 : 0;
  // Teto aprendido, cooldown por intent e gap: mesma conta do servidor,
  // aplicada depois do plano (retorno antecipado apagava fatos/prepared).
  const feedbackEvents = sanitizeMentorFeedbackEvents(
    (settings as any)?.mentorProactiveFeedback,
  );
  const learned = learnMentorPreferences(feedbackEvents, now);
  const effectiveCap = mentorEffectiveDailyCap(
    mentorDailyCapForDay((settings as any)?.mentorDailyCap, 3),
    learned,
  );
  const intentCooldowns = mentorIntentCooldowns(feedbackEvents, now);
  const lastDeliveredMs = turns.turns
    .filter(
      (turn) =>
        turn.delivered &&
        !String(turn.contextHash ?? "").startsWith("follow_up:"),
    )
    .map((turn) => Date.parse(turn.at))
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  const capOrGapReason =
    deliveredToday >= effectiveCap
      ? "teto_atingido"
      : lastDeliveredMs != null &&
          now - lastDeliveredMs < MENTOR_BEAT_MIN_GAP_MS
        ? "intervalo_minimo"
        : null;
  // Fase 0: quem cala é o dono; a pausa vem da política única.
  const pauseReason = mentorPauseSkipReason(settings, now);
  const deliveryEnabled = settings.mentorOpportunityDelivery !== false;

  if (pauseReason) {
    // Pausa ativa: o espelho do celular cala igual ao servidor, com o mesmo
    // motivo gravado e sem preparar candidato.
    await localMentorTurnRecord({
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

  for (const id of mentorOfferedToIgnore(history, now)) {
    await localMentorOpportunitySetState(id, "ignored", {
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

  const previousFacts = await localStudentFactList();
  const plan = planMentorCycle({
    topics: raw.topics,
    disciplines: raw.disciplines,
    revisions: raw.revisions,
    errors: raw.errors,
    settings,
    declaredFacts: raw.facts,
    attempts: settings.questionAttempts ?? [],
    flashcards: raw.flashcards,
    essays: raw.essays as any,
    model,
    history,
    previousFacts,
    now,
    deliveriesToday: deliveredToday,
    cycleDelivered,
  });
  await localStudentFactUpsert(plan.facts);
  const measurements = plan.measurements.length ? plan.measurements : null;
  const freshKeys = new Set(plan.candidates.map((row) => row.key));
  for (const row of history) {
    if (row.state === "prepared" && !freshKeys.has(row.key)) {
      await localMentorOpportunitySetState(row.id, "moot");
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
  const breakerSkip = result.skipped.find(
    (row) => row.reason === "disjuntor",
  )?.reason;
  const skipReason =
    breakerSkip ??
    (breakerTripped && declaredSkip ? "disjuntor" : undefined) ??
    declaredSkip ??
    result.skipped[0]?.reason ??
    "sem_fato";

  if (!plan.verdict.chosen) {
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: plan.verdict.contextHash,
      skipReason,
      breakerTripped,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    return result;
  }

  const chosen = plan.verdict.chosen;
  const candidate = chosen.candidate;
  if (capOrGapReason) {
    const reason =
      capOrGapReason === "teto_atingido" && breakerTripped
        ? "disjuntor"
        : capOrGapReason;
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: reason,
      breakerTripped,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    result.skipped.push({ key: candidate.key, reason });
    return result;
  }
  if (
    intentCooldowns.has(candidate.signalId) ||
    intentCooldowns.has(candidate.group)
  ) {
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: "cooldown_intent",
      breakerTripped,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    result.skipped.push({ key: candidate.key, reason: "cooldown_intent" });
    return result;
  }
  const opportunity = await localMentorOpportunityUpsert({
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
    signalCount: candidate.form === "aggregated" ? candidate.numberValue : null,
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
  await localMentorOpportunitySetState(opportunity.id, opportunity.state, {
    decision,
    pushDecision: null,
  });

  const skip = mentorDeliverySkipReason({
    enabled: deliveryEnabled,
    record: opportunity,
    decision,
    now,
    daysToExam: model.daysToExam,
  });
  if (skip) {
    result.skipped.push({ key: candidate.key, reason: skip });
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: skip,
      breakerTripped,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    return result;
  }

  const ctx: MentorPolicyContext = {
    now,
    data: catalogPolicyData(policyData, candidate),
    facts: candidateFactLites(candidate),
    dailyCap: effectiveCap,
    deliveredToday,
    recentTexts,
    contextSalt: chosen.candidateKey,
    formato: "relatorio",
    allowedNumbers: candidateNumbers(candidate),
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
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: chosen.candidateKey,
      skipReason: String(reason),
      breakerTripped,
      measurements,
      delivered: false,
      at: new Date(now).toISOString(),
    });
    return result;
  }

  const iso = new Date(now).toISOString();
  const message = await localMentorMessageAppend({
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
  await localMentorOpportunityMarkOffered(opportunity.id, {
    text: verdict.text,
    format: "relatorio",
    messageId: message.id,
    offeredAt: iso,
    signalCount: candidate.form === "aggregated" ? candidate.numberValue : null,
  });
  await localMentorTurnRecord({
    kind: "proactive",
    contextHash: verdict.contextHash,
    breakerTripped,
    measurements,
    delivered: true,
    messageId: message.id,
    at: iso,
  });

  // P0 mantém o card ocupando o slot do recado do dia; o P1 muda isso.
  const agenda = await localMentorAgendaList({ state: "pending" });
  // Follow-up não é recado de plano: o card não cancela compromisso do aluno.
  const todayAgenda = agenda.filter(
    (item) => localDayFrom(item.at) === today && item.kind !== "follow_up",
  );
  for (const item of todayAgenda) {
    await localMentorAgendaSetState({ id: item.id, state: "cancelled" });
  }
  await localMentorMessagesDelete(todayAgenda.map((item) => item.messageId));

  result.delivered = 1;
  result.deliveredKeys.push(candidate.key);
  return result;
}
