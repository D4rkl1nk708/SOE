import { describe, expect, test } from "vitest";
import {
  MENTOR_CHANNEL_FOLLOWUP,
  MENTOR_CHANNEL_PROACTIVE,
  MENTOR_FOLLOWUP_GENERIC_TEXT,
  buildFollowUpNativeQueue,
  composeNativeQueues,
  dedupeNativeQueue,
  mentorChannelForKind,
  mentorFollowUpNativeText,
  mentorRecadoExpired,
  nextNativeDeliveryAt,
  validateMentorActionRoute,
  type MentorNativeQueueItem,
} from "@/lib/mentorNativeQueue";

/**
 * Follow-up com app fechado: composição das filas nativas, dedupe por id,
 * canal por tipo e texto final pré-gerado.
 */
const NOW = Date.UTC(2026, 11, 17, 15, 0, 0);
const MIN = 60_000;

function item(
  overrides: Partial<MentorNativeQueueItem> = {},
): MentorNativeQueueItem {
  return {
    id: 7001,
    messageId: 0,
    at: NOW + 10 * MIN,
    title: "Mentor SOE",
    body: "aloha",
    kind: "follow_up",
    ...overrides,
  };
}

describe("composição das filas nativas", () => {
  test("semana proativa e follow-ups coexistem sem um apagar o outro", () => {
    const proactive = [
      item({
        id: 1,
        kind: "recado",
        body: "recado da semana",
        at: NOW + 60 * MIN,
      }),
    ];
    const followUps = [item({ id: 2, body: "aloha", at: NOW + 10 * MIN })];

    const composed = composeNativeQueues(proactive, followUps);
    expect(composed.map((row) => row.id)).toEqual([2, 1]);

    // Reagendar a semana (fila nova) mantém o follow-up pendente.
    const rescheduledWeek = [
      item({ id: 3, kind: "recado", body: "recado novo", at: NOW + 120 * MIN }),
    ];
    expect(
      composeNativeQueues(rescheduledWeek, followUps).map((row) => row.id),
    ).toEqual([2, 3]);

    // Cancelar o follow-up (fila vazia) mantém a semana.
    expect(composeNativeQueues(proactive, []).map((row) => row.id)).toEqual([
      1,
    ]);
    expect(nextNativeDeliveryAt(composed, NOW)).toBe(NOW + 10 * MIN);
  });

  test("follow-up em segundos não arredonda para minuto na fila nativa", () => {
    const followUps = [
      item({ id: 7, body: "headset", at: NOW + 20_000 }),
      item({ id: 8, body: "depois", at: NOW + 10 * MIN }),
    ];
    const composed = composeNativeQueues([], followUps);
    expect(composed.map((row) => row.at)).toEqual([
      NOW + 20_000,
      NOW + 10 * MIN,
    ]);
    expect(nextNativeDeliveryAt(composed, NOW)).toBe(NOW + 20_000);
  });

  test("dedupe por id: follow-up explícito vence recado em colisão", () => {
    const deduped = dedupeNativeQueue([
      item({ id: 5, kind: "recado", body: "recado" }),
      item({ id: 5, kind: "follow_up", body: "aloha" }),
      item({ id: 5, kind: "recado", body: "recado repetido" }),
      item({ id: 6, body: "  " }),
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].body).toBe("aloha");
    expect(deduped[0].kind).toBe("follow_up");
  });

  test("canal: follow-up audível em canal novo, recado no silencioso histórico", () => {
    expect(mentorChannelForKind("follow_up")).toBe(MENTOR_CHANNEL_FOLLOWUP);
    expect(mentorChannelForKind("recado")).toBe(MENTOR_CHANNEL_PROACTIVE);
    expect(mentorChannelForKind(undefined)).toBe(MENTOR_CHANNEL_PROACTIVE);
    expect(MENTOR_CHANNEL_FOLLOWUP).not.toBe(MENTOR_CHANNEL_PROACTIVE);
  });
});

describe("texto final pré-gerado do follow-up", () => {
  const agendaItem = (overrides: any = {}) => ({
    id: 1,
    notificationId: 7001,
    at: new Date(NOW + 10 * MIN).toISOString(),
    kind: "follow_up",
    state: "pending",
    question: "me responde em 10 minutos",
    ...overrides,
  });

  test("literal e lembrete entregam o texto do aluno", () => {
    expect(
      mentorFollowUpNativeText(agendaItem({ literalText: "aloha" }), {
        now: NOW,
      }),
    ).toBe("aloha");
    expect(
      mentorFollowUpNativeText(agendaItem({ reminderText: "revisar Crase" }), {
        now: NOW,
      }),
    ).toBe("Lembrete: revisar Crase");
    // Item antigo só com question deriva do pedido.
    expect(
      mentorFollowUpNativeText(
        agendaItem({ question: "me mande em 1 minuto falando 'aloha'" }),
        { now: NOW },
      ),
    ).toBe("aloha");
  });

  test("genérico perto do disparo usa snapshot; longe, texto sem número", () => {
    const snapshot = { pendingRevisions: 3, daysWithoutStudy: 2, accuracy: 70 };
    expect(
      mentorFollowUpNativeText(agendaItem(), { now: NOW, snapshot }),
    ).toContain("3 revisões pendentes");
    const far = agendaItem({
      at: new Date(NOW + 2 * 24 * 60 * MIN).toISOString(),
    });
    expect(mentorFollowUpNativeText(far, { now: NOW, snapshot })).toBe(
      MENTOR_FOLLOWUP_GENERIC_TEXT,
    );
  });

  test("fila exclui cancelado, vencido, recado, pausa vigente e dia de prova", () => {
    const agenda = [
      agendaItem({ id: 1, notificationId: 7001, literalText: "aloha" }),
      agendaItem({ id: 2, notificationId: 7002, state: "cancelled" }),
      agendaItem({
        id: 3,
        notificationId: 7003,
        at: new Date(NOW - MIN).toISOString(),
      }),
      agendaItem({ id: 4, notificationId: 7004, kind: "recado" }),
    ];
    expect(
      buildFollowUpNativeQueue(agenda, { now: NOW }).map((row) => row.id),
    ).toEqual([7001]);
    // Pausa cobrindo o disparo cala; pausa que termina antes, não.
    expect(
      buildFollowUpNativeQueue(agenda, {
        now: NOW,
        pausedUntil: NOW + 30 * MIN,
      }),
    ).toEqual([]);
    expect(
      buildFollowUpNativeQueue(agenda, {
        now: NOW,
        pausedUntil: NOW + 5 * MIN,
      }).map((row) => row.id),
    ).toEqual([7001]);
    expect(
      buildFollowUpNativeQueue(agenda, { now: NOW, isExamDay: () => true }),
    ).toEqual([]);
  });
});

describe("rota de ação e validade do recado (v2)", () => {
  test("rota interna conhecida passa, com query e subcaminho", () => {
    expect(validateMentorActionRoute("/revisions?topicId=4")).toBe(
      "/revisions?topicId=4",
    );
    expect(
      validateMentorActionRoute(
        "/question-session?topicId=9&topicName=Direito%20Penal",
      ),
    ).toBe("/question-session?topicId=9&topicName=Direito%20Penal");
    expect(validateMentorActionRoute("/question-errors")).toBe(
      "/question-errors",
    );
    expect(validateMentorActionRoute("/mentor?m=91")).toBe("/mentor?m=91");
    expect(validateMentorActionRoute("/")).toBe("/");
  });

  test("rota externa, esquema ou prefixo parecido não passa", () => {
    for (const route of [
      "https://evil.example/revisions",
      "//evil.example/revisions",
      "revisions",
      "/revisionsx",
      "/admin",
      "/revisions/../profile",
      "/revisions\\@evil.example",
      "/revisions topicId=4",
      "",
      null,
      undefined,
    ]) {
      expect(validateMentorActionRoute(route as any)).toBeNull();
    }
  });

  test("recado vence depois do validUntil; sem validade nunca vence", () => {
    const at = NOW + 60 * MIN;
    const validUntil = at + 6 * 60 * MIN;
    expect(mentorRecadoExpired(validUntil, at)).toBe(false);
    expect(mentorRecadoExpired(validUntil, validUntil)).toBe(false);
    expect(mentorRecadoExpired(validUntil, validUntil + 1)).toBe(true);
    expect(
      mentorRecadoExpired(new Date(validUntil).toISOString(), validUntil + 1),
    ).toBe(true);
    expect(mentorRecadoExpired(null, validUntil + 1)).toBe(false);
    expect(mentorRecadoExpired(undefined, validUntil + 1)).toBe(false);
  });
});
