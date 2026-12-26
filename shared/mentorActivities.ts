import { localDayISO } from "./localDay";
import { isFlashcardDue } from "./pendingCounts";
import type {
  Essay,
  Flashcard,
  MentorOpportunityRecord,
  MentorPreparedAction,
  Topic,
  UserSettings,
} from "./types";

type Activity = Extract<MentorPreparedAction, { type: "atividade" }>;

export interface MentorActivityData {
  topics: Topic[];
  flashcards: Flashcard[];
  essays: Pick<
    Essay,
    | "id"
    | "topicId"
    | "disciplineId"
    | "title"
    | "createdAt"
    | "status"
    | "submittedAt"
  >[];
  documents: { id: string; title: string; sections: number }[];
  settings: Pick<UserSettings, "studySessionLog" | "sectionRecalls">;
}

export function resolveMentorActivity(
  action: Activity,
  data: MentorActivityData,
  now: number,
): Activity | null {
  const target = action.target;
  switch (target.kind) {
    case "guiada":
      return data.topics.some(({ id }) => id === target.topicId)
        ? action
        : null;
    case "flashcard":
      return data.flashcards.some(
        (card) =>
          card.id === target.cardId &&
          isFlashcardDue(card, localDayISO(new Date(now))),
      )
        ? action
        : null;
    case "leitura": {
      const exists = data.documents.some(
        (doc) =>
          doc.id === target.docId &&
          target.sectionIndex >= 0 &&
          target.sectionIndex < doc.sections,
      );
      const recall = data.settings.sectionRecalls?.find(
        (row) =>
          row.docId === target.docId &&
          row.sectionIndex === target.sectionIndex,
      );
      return exists &&
        (!recall ||
          (recall.selfRated === "nao_soube" &&
            recall.createdAt === target.retryAfter))
        ? action
        : null;
    }
    case "redacao":
      return data.essays.some(
        (essay) => essay.id === target.essayId && essay.status === "draft",
      )
        ? action
        : null;
  }
}

export function prepareMentorActivities(
  data: MentorActivityData,
  history: MentorOpportunityRecord[],
  now: number,
) {
  const today = localDayISO(new Date(now));
  const options: Array<{
    key: string;
    label: string;
    reason: string;
    action: Activity;
    topicId?: number;
  }> = [];
  const last = (data.settings.studySessionLog ?? [])
    .filter(
      (session) =>
        session.topicId &&
        session.endedAt &&
        Date.parse(session.endedAt) <= now,
    )
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
  const topic = data.topics.find((item) => item.id === last?.topicId);
  if (
    topic &&
    last &&
    (last.questions ?? 0) >= 5 &&
    last.accuracy < 0.7 &&
    !last.blockId?.startsWith("mentor-atividade-") &&
    now - Date.parse(last.endedAt!) <= 7 * 86_400_000
  ) {
    options.push({
      key: `guiada:${topic.id}:${last.startedAt ?? last.endedAt}`,
      label: topic.name,
      reason:
        "A última sessão neste tópico mostrou espaço para praticar. Você pode retomar em uma sessão guiada.",
      topicId: topic.id,
      action: {
        type: "atividade",
        count: 1,
        minutes: 15,
        route: "/guided",
        target: { kind: "guiada", topicId: topic.id },
      },
    });
  }
  for (const card of data.flashcards
    .filter((item) => isFlashcardDue(item, today))
    .sort((a, b) =>
      (a.nextReviewDate ?? "").localeCompare(b.nextReviewDate ?? ""),
    )) {
    options.push({
      key: `flashcard:${card.id}:${card.nextReviewDate || card.createdAt}`,
      label: "Flashcard para revisar",
      reason:
        "Um cartão do seu acervo está na hora de revisar. Abra o cartão e registre como foi a recuperação.",
      topicId: card.topicId ?? card.sourceTopicId,
      action: {
        type: "atividade",
        count: 1,
        route: `/flashcards?cartao=${card.id}`,
        target: { kind: "flashcard", cardId: card.id },
      },
    });
  }
  for (const essay of data.essays.filter(({ status }) => status === "draft")) {
    options.push({
      key: `redacao:${essay.id}:${essay.createdAt}`,
      label: "Retomar redação",
      reason:
        "Você tem um rascunho de redação. Retome o texto e registre a entrega quando ele estiver pronto.",
      topicId: essay.topicId,
      action: {
        type: "atividade",
        count: 1,
        route: `/question-session?redacao=${essay.id}`,
        target: { kind: "redacao", essayId: essay.id },
      },
    });
  }
  for (const doc of data.documents) {
    const done = new Set(
      (data.settings.sectionRecalls ?? [])
        .filter((row) => row.docId === doc.id)
        .map((row) => row.sectionIndex),
    );
    let sectionIndex = 0;
    while (sectionIndex < doc.sections && done.has(sectionIndex))
      sectionIndex++;
    if (sectionIndex >= doc.sections) continue;
    options.push({
      key: `leitura:${doc.id}:${sectionIndex}`,
      label: "Continuar leitura",
      reason:
        "Há uma seção no seu Caderno Vivo sem recuperação registrada. Leia a seção e registre o que conseguiu lembrar.",
      action: {
        type: "atividade",
        count: 1,
        route: `/ler?${new URLSearchParams({ doc: doc.id, secao: String(sectionIndex) })}`,
        target: { kind: "leitura", docId: doc.id, sectionIndex },
      },
    });
  }
  for (const recall of data.settings.sectionRecalls ?? []) {
    if (
      recall.selfRated !== "nao_soube" ||
      !data.documents.some(
        (doc) => doc.id === recall.docId && recall.sectionIndex < doc.sections,
      )
    )
      continue;
    const key = `leitura:${recall.docId}:${recall.sectionIndex}:${recall.createdAt}`;
    options.unshift({
      key,
      label: "Rever uma seção",
      reason:
        "Você registrou que não conseguiu lembrar desta seção. Releia o trecho e tente recuperar de memória novamente.",
      action: {
        type: "atividade",
        count: 1,
        route: `/ler?${new URLSearchParams({ doc: recall.docId, secao: String(recall.sectionIndex), retomar: recall.createdAt })}`,
        target: {
          kind: "leitura",
          docId: recall.docId,
          sectionIndex: recall.sectionIndex,
          retryAfter: recall.createdAt,
        },
      },
    });
  }
  const used = new Set(
    history.filter((row) => row.state !== "prepared").map((row) => row.key),
  );
  const pending = new Set(
    history.flatMap((row) =>
      row.prepared.type === "atividade" &&
      ["offered", "snoozed"].includes(row.state)
        ? [row.prepared.target.kind]
        : [],
    ),
  );
  const lastDone = history
    .filter(
      (row) => row.prepared.type === "atividade" && row.progress?.completedAt,
    )
    .sort((a, b) =>
      b.progress!.completedAt!.localeCompare(a.progress!.completedAt!),
    )[0];
  const lastKind =
    lastDone?.prepared.type === "atividade"
      ? lastDone.prepared.target.kind
      : undefined;
  return options
    .filter(
      (item) => !used.has(item.key) && !pending.has(item.action.target.kind),
    )
    .sort(
      (a, b) =>
        Number(a.action.target.kind === lastKind) -
        Number(b.action.target.kind === lastKind),
    )[0];
}

export function mentorActivityReceipt(
  action: Activity,
  data: MentorActivityData,
  after: number,
  until: number,
): { at: string; startedAt?: string; needsPractice?: boolean } | null {
  const target = action.target;
  const inWindow = (date?: string) => {
    const time = Date.parse(date ?? "");
    return time >= after && time <= until;
  };
  if (target.kind === "guiada") {
    const session = (data.settings.studySessionLog ?? []).find(
      (item) =>
        target.blockId &&
        item.blockId === target.blockId &&
        (item.topicId == null || item.topicId === target.topicId) &&
        inWindow(item.startedAt) &&
        inWindow(item.endedAt) &&
        (item.questions ?? 0) > 0,
    );
    return session?.endedAt
      ? { at: session.endedAt, startedAt: session.startedAt }
      : null;
  }
  if (target.kind === "flashcard") {
    const card = data.flashcards.find((item) => item.id === target.cardId);
    const at = card?.lastReviewedAt;
    return at && inWindow(at)
      ? {
          at,
          ...(card?.lastReviewQuality != null && card.lastReviewQuality < 3
            ? { needsPractice: true }
            : {}),
        }
      : null;
  }
  if (target.kind === "redacao") {
    const essay = data.essays.find(
      (item) => item.id === target.essayId && item.status !== "draft",
    );
    return essay?.submittedAt && inWindow(essay.submittedAt)
      ? { at: essay.submittedAt }
      : null;
  }
  const recall = data.settings.sectionRecalls?.find(
    (item) =>
      item.docId === target.docId &&
      item.sectionIndex === target.sectionIndex &&
      item.selfRated &&
      item.createdAt !== target.retryAfter &&
      inWindow(item.createdAt),
  );
  return recall
    ? { at: recall.createdAt, needsPractice: recall.selfRated === "nao_soube" }
    : null;
}

export async function deliverMentorActivity(options: {
  data: MentorActivityData;
  history: MentorOpportunityRecord[];
  now: number;
  create: (
    draft: Omit<MentorOpportunityRecord, "id" | "userId">,
  ) => Promise<MentorOpportunityRecord>;
  deliver: (
    row: MentorOpportunityRecord,
    message: {
      role: "assistant";
      content: string;
      kind: string;
      opportunityId: number;
      opportunity: NonNullable<import("./types").MentorMessage["opportunity"]>;
      createdAt: string;
    },
  ) => Promise<{ id: number } | null>;
}) {
  const selected = prepareMentorActivities(
    options.data,
    options.history,
    options.now,
  );
  if (!selected) return null;
  const at = new Date(options.now).toISOString();
  const row = await options.create({
    key: selected.key,
    kind: "atividade",
    state: "prepared",
    topicId: selected.topicId,
    topicName: selected.label,
    createdAt: at,
    validUntil: new Date(options.now + 86_400_000).toISOString(),
    urgency: 0.5,
    evidence: [],
    prepared: selected.action,
    text: null,
  });
  const message = await options.deliver(row, {
    role: "assistant",
    content: selected.reason,
    kind: "oportunidade",
    opportunityId: row.id,
    opportunity: {
      id: row.id,
      label: selected.label,
      route: selected.action.route,
      state: "offered",
    },
    createdAt: at,
  });
  return message
    ? {
        key: selected.key,
        messageId: message.id,
        text: selected.reason,
        at: options.now,
      }
    : null;
}
