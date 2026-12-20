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
  intent?: string;
  whyNow?: string;
  source?: string;
}

export type MentorRecadoAction =
  | "fazer"
  | "adiar"
  | "menos_disso"
  | "pausar_intencao";

export const MENTOR_RECADO_ACTIONS: Array<{
  id: MentorRecadoAction;
  label: string;
}> = [
  { id: "fazer", label: "Fazer agora" },
  { id: "adiar", label: "Adiar" },
  { id: "menos_disso", label: "Menos disso" },
  { id: "pausar_intencao", label: "Pausar intenção" },
];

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

export const MENTOR_NOTIFICATION_MAX_CHARS = 180;

/**
 * Números com milhar/decimal e unidade colada. Serve para o corte nunca cair
 * no meio de "8.970", "32%", "250 min" ou "5 dias".
 */
const NUMBER_SPAN =
  /\d+(?:[.,]\d+)*\s*(?:%|min(?:utos?)?|h|horas?|dias?|semanas?|meses?|quest(?:ões|oes)?|revis(?:ões|oes)?|erros?)?/gi;

/** Corta o texto sem partir número pela metade. */
function cutSafely(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const max = Math.max(0, Math.min(limit, text.length));
  let cut = max;
  for (const match of text.matchAll(NUMBER_SPAN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (start < cut && cut < end) {
      cut = start;
      break;
    }
  }
  return text
    .slice(0, cut)
    .replace(/[\s,;:\-–—]+$/, "")
    .trimEnd();
}

/**
 * Corpo curto da notificação: preserva o gancho (primeira frase) e a última
 * frase inteira (convite ou pergunta), corta o meio e nunca parte número.
 * O chat guarda o texto completo.
 */
export function mentorNotificationBody(
  text: string,
  limit = MENTOR_NOTIFICATION_MAX_CHARS,
): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  const max = Math.max(40, Math.round(limit));
  if (clean.length <= max) return clean;

  // Ponto de milhar/decimal não é fim de frase: "8.970" fica inteiro.
  const protectedText = clean.replace(/(\d)\.(\d)/g, "$1\uE000$2");
  const sentences =
    protectedText
      .match(/[^.!?]+[.!?]+|[^.!?]+$/g)
      ?.map((part) => part.replace(/\uE000/g, ".").trim()) ?? [];
  // Uma frase só: ainda assim o fim (a pergunta) é intocável. Corta o miolo:
  // começo seguro + reticências + fim preservado.
  if (sentences.length <= 1) {
    const tailTarget = Math.max(20, Math.floor((max - 3) * 0.55));
    const spaceAt = clean.indexOf(" ", clean.length - tailTarget);
    const tail = spaceAt > 0 ? clean.slice(spaceAt + 1) : clean;
    if (tail.length >= max - 2) {
      return `… ${clean.slice(-(max - 2))}`.trim();
    }
    const headRoom = Math.max(0, max - tail.length - 3);
    const head = headRoom > 12 ? cutSafely(clean, headRoom) : "";
    return `${head}${head ? " " : ""}… ${tail}`.trim();
  }

  const last = sentences[sentences.length - 1];
  // A última frase é intocável: se nem ela cabe, entrega ela (cortada com
  // segurança) em vez de perder a pergunta.
  if (last.length >= max - 1) {
    return last.length <= max ? last : `${cutSafely(last, max - 1)}…`;
  }

  const tailBudget = last.length + 1;
  const headBudget = max - tailBudget;
  const headParts: string[] = [];
  if (headBudget > 0) {
    headParts.push(sentences[0]);
    for (let index = 1; index < sentences.length - 1; index += 1) {
      const candidate = [...headParts, sentences[index]].join(" ");
      if (candidate.length <= headBudget) headParts.push(sentences[index]);
      else break;
    }
  }

  let head = headParts.join(" ");
  if (head.length > headBudget) {
    const room = Math.max(1, headBudget - 1);
    head = `${cutSafely(head, room)}…`;
  }
  const body = `${head} ${last}`.trim();
  if (body.length <= max) return body;
  return last.length <= max ? last : `${cutSafely(last, max - 1)}…`;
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
    sources: [
      ...citationSources(recado.citations),
      ...(recado.source
        ? [{ id: "fonte", label: "Fonte", detail: recado.source }]
        : []),
      ...(recado.whyNow
        ? [
            {
              id: "por-que-agora",
              label: "Por que agora?",
              detail: recado.whyNow,
            },
          ]
        : []),
    ],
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
