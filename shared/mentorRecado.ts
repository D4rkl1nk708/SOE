/**
 * Regras puras dos recados do Mentor que chegam por notificação.
 *
 * Nada de Capacitor, storage ou IA aqui: só a decisão de "como esse recado
 * entra na conversa sem duplicar". Testado em tests/mentorRecado.test.ts.
 */

export interface MentorCitation {
  /** Campo de origem, ex.: "weakDisciplines[0].accuracy". */
  field: string;
  label: string;
  value: string;
}

export interface MentorRecadoPayload {
  /** id do alarme que disparou (também é o id da notificação). */
  recadoId: number;
  /** id da mensagem já gravada na thread (idempotência do toque). */
  messageId?: number | string;
  /** id da notificação, para cancelar na gaveta. */
  notificationId?: number;
  title?: string;
  body: string;
  /** rota a abrir no toque (padrão /mentor). */
  route?: string;
  /** data de exibição, epoch ms. */
  at?: number;
  /** de onde o mentor tirou o recado (bloco "de onde eu tirei isso"). */
  citations?: MentorCitation[];
}

export interface MentorSessionLike {
  id: string;
  title: string;
  messages: any[];
  createdAt: number;
}

export interface MentorMessageLike {
  role: "assistant" | "user";
  content: string;
  recadoId?: number;
  messageId?: number | string;
  source?: "recado" | "chat";
  createdAt?: number;
  /** vira o bloco "Fontes/de onde eu tirei isso" no chat. */
  sources?: Array<{ id: string; label: string; detail: string }>;
}

/** Chave de idempotência do recado (mensagem é a identidade real). */
export function recadoIdentity(
  recado: Pick<MentorRecadoPayload, "recadoId" | "messageId">,
): string {
  const raw = recado?.messageId ?? recado?.recadoId;
  if (raw == null) return "";
  const identity = String(raw).trim();
  return identity === "0" ? "" : identity;
}

export function citationSources(
  citations?: MentorCitation[],
): Array<{ id: string; label: string; detail: string }> {
  if (!Array.isArray(citations) || citations.length === 0) return [];
  return citations.slice(0, 6).map((citation, index) => ({
    id: String(index + 1),
    label: citation.label,
    detail: `${citation.value} (${citation.field})`,
  }));
}

export function makeRecadoMessage(
  recado: MentorRecadoPayload,
  now = Date.now(),
): MentorMessageLike {
  return {
    role: "assistant",
    content: recado.body.trim(),
    recadoId: recado.recadoId,
    messageId: recado.messageId ?? recado.recadoId,
    source: "recado",
    createdAt: recado.at ?? now,
    sources: citationSources(recado.citations),
  };
}

/** Já entregue em qualquer conversa? (idempotência por messageId) */
export function hasRecado(
  sessions: MentorSessionLike[],
  identity: number | string,
): boolean {
  if (!Array.isArray(sessions) || identity === "" || identity == null)
    return false;
  const wanted = String(identity);
  return sessions.some((session) =>
    (session?.messages ?? []).some(
      (message: MentorMessageLike) =>
        String(message?.messageId ?? message?.recadoId ?? "") === wanted,
    ),
  );
}

/**
 * Devolve as conversas com o recado anexado como mensagem do mentor. Se o
 * recado já existe, devolve tudo igual e `appended: false`.
 */
export function appendRecado(
  sessions: MentorSessionLike[],
  activeSessionId: string,
  recado: MentorRecadoPayload,
  now = Date.now(),
): {
  sessions: MentorSessionLike[];
  activeSessionId: string;
  appended: boolean;
  messageId?: number | string;
} {
  const list = Array.isArray(sessions) ? sessions : [];
  const identity = recadoIdentity(recado);
  if (!recado?.body?.trim() || !identity) {
    return { sessions: list, activeSessionId, appended: false };
  }
  if (hasRecado(list, identity)) {
    return { sessions: list, activeSessionId, appended: false };
  }

  const message = makeRecadoMessage(recado, now);
  const existing = list.find((s) => s.id === activeSessionId) ?? list[0];

  if (!existing) {
    const created: MentorSessionLike = {
      id: activeSessionId || "default",
      title: "Mentor",
      messages: [message],
      createdAt: now,
    };
    return {
      sessions: [created],
      activeSessionId: created.id,
      appended: true,
      messageId: message.messageId,
    };
  }

  const next = list.map((session) =>
    session.id === existing.id
      ? { ...session, messages: [...(session.messages ?? []), message] }
      : session,
  );
  return {
    sessions: next,
    activeSessionId: existing.id,
    appended: true,
    messageId: message.messageId,
  };
}
