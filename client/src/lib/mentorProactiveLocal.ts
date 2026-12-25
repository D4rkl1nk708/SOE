import { deliverMentorActivity } from "@shared/mentorActivities";
import { mentorEpisodeKey } from "@shared/mentorEpisode";
/**
 * Orquestrador local do motor de proatividade (P0).
 *
 * Mesma sequência do servidor: reconstrói fatos, avalia o catálogo, chama o
 * veredito puro e entrega a mensagem escolhida do ciclo
 * (sem teto, cooldown ou gap; só pausa/limite explícitos calam). Sem cron, sem rede e
 * sem IA: o texto é o molde do sinal, sempre pelo guardião.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "@shared/types";
import type { MentorPolicyContext } from "@shared/mentorPolicy";
import {
  assertRecado,
  decideMentorDelivery,
  mentorPauseSkipReason,
} from "@shared/mentorPolicy";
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
  type MentorDecisionAudit,
  type MentorStudentAsk,
} from "@shared/mentorCycle";
import {
  readMentorTimingLabels,
  recordMentorDecisionAudit,
} from "@shared/mentorDecision";
import { localDayFrom, localDayISO } from "@shared/localDay";
import {
  localMentorDecisionList,
  localDeliverMentorOpportunity,
  localMentorActivityInputs,
  localObserveMentorOpportunityProgress,
  localMentorMessagesForUser,
  localMentorOpportunityList,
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

export type MentorProactiveOrigin =
  | "abertura"
  | "fim_de_sessao"
  | "retorno"
  | "estudo";

export interface MentorProactiveCycleResult {
  prepared: number;
  decided: number;
  delivered: number;
  skipped: Array<{ key: string; reason: string }>;
  deliveredKeys: string[];
  progressUpdated?: number;
  notices?: Array<{ messageId: number; text: string; at: number }>;
  /** Trilha da decisão em duas etapas deste ciclo (A6/A8), quando houve ciclo. */
  decisionAudit?: MentorDecisionAudit;
}

function normalizeAskText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Pedidos recentes do aluno reduzidos a assunto + instante (B3): mensagem
 * dele que cita um tópico/matéria conhecido e pede algo (pergunta ou verbo
 * de pedido, em qualquer formulação). O texto do aluno não sai daqui —
 * só o assunto, para o recall de oportunidade perdida do ciclo.
 */
export function mentorStudentAsksFromMessages(input: {
  messages: Array<{ role: string; content: string; createdAt: string }>;
  subjects: Array<string | null | undefined>;
  now: number;
}): MentorStudentAsk[] {
  const subjects = [
    ...new Set(
      input.subjects
        .map((subject) => subject?.trim())
        .filter((subject): subject is string =>
          Boolean(subject && subject.length >= 4),
        ),
    ),
  ].sort((a, b) => b.length - a.length);
  const requestMarkers = [
    "como",
    "porque",
    "por que",
    "explica",
    "explique",
    "ajuda",
    "ajude",
    "duvida",
    "nao entendi",
    "revisa",
    "revisar",
    "monta",
    "monte",
    "quero estudar",
    "preciso estudar",
    "me ensina",
    "ensina",
  ];
  const asks: MentorStudentAsk[] = [];
  for (const message of input.messages) {
    if (message.role !== "user") continue;
    const at = Date.parse(message.createdAt);
    if (!Number.isFinite(at) || at > input.now) continue;
    if (input.now - at > 30 * 86_400_000) continue;
    const normalized = normalizeAskText(message.content ?? "");
    const isRequest =
      normalized.includes("?") ||
      requestMarkers.some((marker) => normalized.includes(marker));
    if (!isRequest) continue;
    const subject = subjects.find((name) =>
      normalized.includes(normalizeAskText(name)),
    );
    if (subject) asks.push({ at, subject });
  }
  return asks.slice(-50);
}

let activeCycle: Promise<unknown> = Promise.resolve();

export function runMentorProactiveLocalCycle(
  input?: Parameters<typeof runLocalCycle>[0],
) {
  const next = activeCycle.then(
    () => runLocalCycle(input),
    () => runLocalCycle(input),
  );
  activeCycle = next;
  return next;
}

async function runLocalCycle(input?: {
  now?: number;
  origem?: MentorProactiveOrigin;
}): Promise<MentorProactiveCycleResult> {
  const now = input?.now ?? Date.now();
  const raw = await localMentorProactiveInputs();
  const activities = await localMentorActivityInputs();
  const settings = raw.settings ?? ({} as typeof raw.settings);
  const model = buildMentorStudentModel({ ...raw, now });
  const { policyData, facts } = await localMentorPolicyDataFor();

  await localMentorOpportunityPrune(now);
  await localMentorTurnPrune(now);

  const today = localDayISO(new Date(now));
  const turns = await localMentorTurnList({ limit: 200 });
  const messages = await localMentorMessagesForUser({ limit: 200 });
  const progressUpdated = await localObserveMentorOpportunityProgress(
    raw.revisions,
    settings.questionAttempts ?? [],
    now,
    raw.errors,
    settings,
    activities,
  );
  const history: MentorOpportunityRecord[] = await localMentorDecisionList({
    limit: 500,
  });
  let deliveredToday = turns.turns.filter(
    (turn) =>
      turn.delivered &&
      !String(turn.contextHash ?? "").startsWith("follow_up:"),
  ).length;
  // Sem teto aprendido, sem cooldown e sem gap: só o limite diário que o
  // aluno definiu explicitamente em settings pode segurar a entrega.
  // Ausente/0 = sem limite (o Mentor fala quando e quanto quiser).
  const explicitCapRaw = Number((settings as any)?.mentorDailyCap);
  const explicitCap =
    Number.isFinite(explicitCapRaw) && explicitCapRaw > 0
      ? Math.round(explicitCapRaw)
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
      progressUpdated,
    };
  }

  for (const id of mentorOfferedToIgnore(history.filter((row) => !row.candidateKey), now)) {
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
    cycleDelivered: 0,
    // Decisão em duas etapas (A6/A8): rótulos de timing do aparelho e
    // pedidos do aluno por assunto alimentam prematuridade (B1/B3) e o
    // recall de oportunidade perdida — só ordenam e formatam.
    timingHistory: readMentorTimingLabels(),
    studentAsks: mentorStudentAsksFromMessages({
      messages,
      subjects: [
        ...raw.topics.map((topic) => topic.name),
        ...raw.disciplines.map((discipline) => discipline.name),
      ],
      now,
    }),
  });
  // Trilha auditável no ledger do aparelho: seleção e entrega separadas.
  recordMentorDecisionAudit(plan.decisionAudit);
  await localStudentFactUpsert(plan.facts);
  const measurements = plan.measurements.length ? plan.measurements : null;
  const freshKeys = new Set(
    plan.candidates.flatMap((row) => [row.key, mentorEpisodeKey(row)]),
  );
  for (const row of history) {
    if (
      row.state === "prepared" &&
      row.prepared.type !== "atividade" &&
      !freshKeys.has(row.key)
    ) {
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
    decisionAudit: plan.decisionAudit,
    progressUpdated,
    notices: [],
  };
  const declaredSkip = result.skipped.find(
    (row) => row.reason === "ausencia_declarada",
  )?.reason;
  const skipReason =
    declaredSkip ?? result.skipped[0]?.reason ?? "sem_fato";

  const offerStudyActivity = async () => {
    if (
      !deliveryEnabled ||
      model.daysToExam === 0 ||
      (explicitCap != null && deliveredToday >= explicitCap)
    )
      return false;
    const notice = await deliverMentorActivity({
      data: activities,
      history,
      now,
      create: localMentorOpportunityUpsert,
      deliver: (row, message) =>
        localDeliverMentorOpportunity(row.id, message, "conversa"),
    });
    if (!notice) return false;
    await localMentorTurnRecord({
      kind: "proactive",
      contextHash: notice.key,
      breakerTripped: false,
      measurements,
      delivered: true,
      messageId: notice.messageId,
      at: new Date(now).toISOString(),
    });
    result.prepared++;
    result.decided++;
    result.delivered++;
    result.notices?.push(notice);
    result.deliveredKeys.push(notice.key);
    return true;
  };

  if (!plan.verdict.chosen) {
    if (await offerStudyActivity()) return result;
    await localMentorTurnRecord({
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
      await localMentorTurnRecord({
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
    const opportunity = await localMentorOpportunityUpsert({
      key: mentorEpisodeKey(candidate),
      candidateKey: candidate.key,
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
        breakerTripped: false,
        measurements,
        delivered: false,
        at: new Date(now).toISOString(),
      });
      continue;
    }

    const ctx: MentorPolicyContext = {
      now,
      data: catalogPolicyData(policyData, candidate),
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
      await localMentorTurnRecord({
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
    const auditChoice = plan.decisionAudit.choices.find(
      (row) => row.candidateKey === candidate.key,
    );
    const message = await localDeliverMentorOpportunity(
      opportunity.id,
      {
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
      },
      auditChoice?.delivery.form === "pergunta_curta" ||
        auditChoice?.delivery.form === "explicacao"
        ? "conversa"
        : "relatorio",
    );
    if (!message) continue;
    result.notices?.push({
      messageId: message.id,
      text: message.content,
      at: now,
    });
    await localMentorTurnRecord({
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
  if (!result.delivered) await offerStudyActivity();
  return result;
}
