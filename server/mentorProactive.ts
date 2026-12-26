import { listDocuments } from "./learningService";
import { deliverMentorActivity } from "../shared/mentorActivities";
import { mentorEpisodeKey } from "../shared/mentorEpisode";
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
  UserSettings,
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
  type MentorDecisionAudit,
  type MentorStudentAsk,
} from "../shared/mentorCycle";
import { readMentorTimingLabels } from "../shared/mentorDecision";
import type { MentorInterventionRecord } from "../shared/mentorIntervention";
import type { MentorCatalogCandidate } from "../shared/mentorCatalog";
import { localDayFrom, localDayISO } from "../shared/localDay";
import * as storage from "./jsonStorage";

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
 * Pedidos recentes do aluno reduzidos a assunto + instante (B3), espelho
 * do ciclo local sobre as mensagens que o servidor já guarda: mensagem
 * dele que cita um tópico/matéria conhecido e pede algo (pergunta ou
 * verbo de pedido, em qualquer formulação). O texto do aluno não sai
 * daqui — só o assunto, para o recall de oportunidade perdida do ciclo.
 */
export function mentorStudentAsksFromServerMessages(input: {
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

/**
 * Histórico de timing (B1) do servidor, só de dado real:
 *  - rótulos do aluno quando sincronizados em `settings.mentorTimingLabels`
 *    (validados pelo leitor compartilhado; hoje o rótulo nasce no aparelho
 *    e pode não ter chegado — ausência declarada, não reprovação);
 *  - intervenções realmente entregues (oportunidade com `offeredAt`),
 *    SEM rótulo: feedback (abriu/ignorou/👎) não é rótulo de timing e
 *    nenhum "cedo" é inventado a partir dele. A necessidade entra como
 *    "oportunidade" só para satisfazer o registro (mesma convenção da
 *    tela de status); a faixa sai da urgência gravada na oportunidade.
 * Só a prematuridade rotulada reordena; entrega sem rótulo não pesa.
 */
export function mentorTimingHistoryFromServer(input: {
  settings: unknown;
  history: MentorOpportunityRecord[];
}): MentorInterventionRecord[] {
  const labeled = readMentorTimingLabels({
    getItem: () =>
      JSON.stringify(
        (input.settings as Partial<UserSettings> | null | undefined)
          ?.mentorTimingLabels ?? null,
      ),
    setItem: () => {},
  });
  const labeledKeys = new Set(
    labeled.map((row) => `${row.signalType}@${row.deliveredAt}`),
  );
  const delivered: MentorInterventionRecord[] = [];
  for (const row of input.history) {
    if (!row.offeredAt || !row.signalId) continue;
    const deliveredAt = Date.parse(row.offeredAt);
    if (!Number.isFinite(deliveredAt)) continue;
    if (labeledKeys.has(`${row.signalId}@${deliveredAt}`)) continue;
    const urgency = Number(row.urgency);
    delivered.push({
      id: `oportunidade:${row.id}`,
      signalType: row.signalId,
      need: "oportunidade",
      intensityBand:
        Number.isFinite(urgency) && urgency >= 0.66
          ? "forte"
          : Number.isFinite(urgency) && urgency <= 0.33
            ? "leve"
            : "media",
      deliveredAt,
      timingLabel: null,
    });
  }
  return [...labeled, ...delivered].sort(
    (a, b) => a.deliveredAt - b.deliveredAt,
  );
}

/**
 * Trilha da decisão (A6/A8) no ledger do servidor: últimas 20 em
 * `settings.mentorDecisionAudits`, espelho da chave do aparelho
 * (`soe_mentor_decision_audit_v1`). Sem texto do aluno — a auditoria só
 * carrega assunto, escores, formas e a trilha traduzida. Melhor esforço:
 * falhar ao auditar não pode calar a entrega do ciclo.
 */
async function persistMentorDecisionAudit(
  userId: number,
  settings: unknown,
  audit: MentorDecisionAudit,
): Promise<void> {
  try {
    const previous = (settings as Partial<UserSettings> | null | undefined)
      ?.mentorDecisionAudits;
    const rows = (Array.isArray(previous) ? previous : []).filter(
      (row) =>
        Boolean(row) &&
        typeof row === "object" &&
        typeof row.at === "number" &&
        Array.isArray(row.trail),
    );
    await storage.updateUserSettings(userId, {
      mentorDecisionAudits: [...rows, audit].slice(-20),
    });
  } catch {
    // Auditoria é registro, não portão: o ciclo segue e entrega igual.
  }
}

/**
 * Forma gravada na entrega (A9): a etapa 2 da decisão escolhe a forma real
 * (pergunta curta, explicação, status, lote, chamada) e é ela que a
 * memória de resposta lê depois para aprender o formato preferido. O
 * registro da oportunidade guarda o vocabulário de dois valores que o
 * leitor compartilhado já entende — pergunta/explicação é conversa,
 * status/lote/chamada é relatório — mesmo mapeamento do espelho local.
 * Gravar "relatorio" fixo ensinaria ao A9 que toda entrega foi relatório.
 */
export function mentorOpportunityFormatForDeliveryForm(
  form: string | null | undefined,
): "relatorio" | "conversa" {
  return form === "pergunta_curta" || form === "explicacao"
    ? "conversa"
    : "relatorio";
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

const activeCycles = new Map<number, Promise<unknown>>();

export function runMentorProactiveCycle(
  userId: number,
  input: Parameters<typeof runCycle>[1],
) {
  const prior = activeCycles.get(userId);
  const next = (prior ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => runCycle(userId, input));
  activeCycles.set(userId, next);
  const clear = () => {
    if (activeCycles.get(userId) === next) activeCycles.delete(userId);
  };
  void next.then(clear, clear);
  return next;
}

async function runCycle(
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
      .getQuestionErrorsByUser(userId, { allForAnalysis: true })
      .then((page) => page.items),
    storage.getUserSettings(userId),
    storage.listMentorFacts(userId),
    storage.getFlashcardsByUser(userId),
    storage.getEssaysByUser(userId),
    storage.getAllQuestionAttempts(userId),
  ]);
  const documents = await listDocuments(userId);
  const activities = {
    topics,
    flashcards,
    essays,
    documents,
    settings: settings ?? {},
  };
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
  const progressUpdated = await storage.observeMentorOpportunityProgress(
    userId,
    now,
  );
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
      progressUpdated,
    };
  }

  // 24 h sem reação: o item mostrado vira dispensa automática.
  for (const id of mentorOfferedToIgnore(
    history.filter((row) => !row.candidateKey),
    now,
  )) {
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
    // Decisão em duas etapas (A6/A8) com o dado real do servidor:
    // rótulos B1 sincronizados + entregas reais sem rótulo inventado, e
    // pedidos do aluno por assunto (sem o texto dele) das mensagens
    // guardadas — só ordenam e formatam, nunca calam.
    timingHistory: mentorTimingHistoryFromServer({
      settings: userSettings,
      history,
    }),
    studentAsks: mentorStudentAsksFromServerMessages({
      messages,
      subjects: [
        ...topics.map((topic) => topic.name),
        ...disciplines.map((discipline) => discipline.name),
      ],
      now,
    }),
  });
  // Trilha auditável no ledger do servidor: seleção e entrega separadas.
  await persistMentorDecisionAudit(userId, userSettings, plan.decisionAudit);
  await storage.upsertStudentFacts(userId, plan.facts);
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
    decisionAudit: plan.decisionAudit,
    progressUpdated,
    notices: [],
  };
  const declaredSkip = result.skipped.find(
    (row) => row.reason === "ausencia_declarada",
  )?.reason;
  const skipReason = declaredSkip ?? result.skipped[0]?.reason ?? "sem_fato";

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
      create: (draft) => storage.upsertMentorOpportunity(userId, draft),
      deliver: (row, message) =>
        storage.deliverMentorOpportunity(userId, row.id, message, "conversa"),
    });
    if (!notice) return false;
    await storage.recordMentorTurn(userId, {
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
    const auditChoice = plan.decisionAudit.choices.find(
      (row) => row.candidateKey === candidate.key,
    );
    const message = await storage.deliverMentorOpportunity(
      userId,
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
      mentorOpportunityFormatForDeliveryForm(auditChoice?.delivery.form),
    );
    if (!message) continue;
    result.notices?.push({
      messageId: message.id,
      text: message.content,
      at: now,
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
  if (!result.delivered) await offerStudyActivity();
  return result;
}