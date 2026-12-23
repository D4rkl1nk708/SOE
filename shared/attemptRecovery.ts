/**
 * Recuperação de tentativas a partir dos eventos `answer` de
 * `settings.studyEvents`.
 *
 * Cada tentativa gravada no servidor também vira um evento de estudo
 * (`id: att-<attemptId>`, com tópico, disciplina, acerto e a confiança no
 * texto do detalhe). Se a coleção `questionAttempts` se perdeu num
 * merge/import antigo, os eventos continuam lá — e a calibração morria
 * junto porque só lia a coleção. Esta função reconstrói as tentativas que
 * faltam, sem inventar campo que o evento não carrega:
 *  - `confidencePhase` fica null (o evento não diz se a confiança foi
 *    declarada antes ou depois do gabarito; a calibração principal não
 *    depende da fase, o Brier legado continua sem esses registros);
 *  - `questionId`/assinatura não voltam (não estão no evento).
 *
 * Idempotente: tentativa cujo id já existe não duplica, e desfazer uma
 * tentativa remove também o evento dela (deleteQuestionAttempt), então a
 * recuperação nunca ressuscita o que o aluno desfez.
 */

export interface RecoveredAttempt {
  id: string;
  userId?: number;
  topicId: number | null;
  disciplineId?: number;
  banca?: string;
  answered: boolean;
  correct: boolean;
  confidence: "chute" | "acho" | "certeza" | null;
  confidencePhase: null;
  context: null;
  source?: "manual" | "browser" | "simulado" | "base";
  createdAt: string;
  /** Auditoria: veio da recuperação de studyEvents, não da gravação original. */
  recoveredFromStudyEvent: true;
}

function parseConfidence(detail: unknown): RecoveredAttempt["confidence"] {
  const match = /confian[çc]a\s+(certeza|d[úu]vida|acho|chute)/i.exec(
    String(detail ?? ""),
  );
  if (!match) return null;
  const value = match[1]
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (value === "certeza") return "certeza";
  if (value === "chute") return "chute";
  return "acho"; // "dúvida" e "acho" são o mesmo nível
}

function parseBanca(detail: unknown): string | undefined {
  const first = String(detail ?? "")
    .split("·")[0]
    ?.trim();
  if (!first) return undefined;
  if (/^confian[çc]a\b/i.test(first)) return undefined;
  if (/^\d+\s*s$/i.test(first)) return undefined;
  return first.slice(0, 60);
}

/**
 * Tentativas que faltam na coleção, reconstruídas dos eventos `answer`.
 * `existingIds` são os ids já presentes (de qualquer usuário: o id da
 * tentativa é global). Evento sem data válida ou sem resultado não vira
 * tentativa — sem dado real, nada é inventado.
 */
export function recoverAttemptsFromStudyEvents(input: {
  events: unknown;
  existingIds: Set<string>;
  userId?: number;
}): RecoveredAttempt[] {
  if (!Array.isArray(input.events)) return [];
  const recovered: RecoveredAttempt[] = [];
  const seen = new Set(input.existingIds);
  for (const raw of input.events) {
    const event = raw as Record<string, unknown> | null;
    if (!event || event.type !== "answer") continue;
    const eventId = String(event.id ?? "").trim();
    if (!eventId) continue;
    // O evento da tentativa tem id `att-<attemptId>`; eventos antigos sem
    // o prefixo ganham id derivado estável (mesma entrada, mesmo id).
    const attemptId = eventId.startsWith("att-")
      ? eventId.slice(4)
      : `event-${eventId}`;
    if (!attemptId || seen.has(attemptId)) continue;
    const occurredAt = String(event.occurredAt ?? "");
    if (!Number.isFinite(Date.parse(occurredAt))) continue;
    const hasCorrect = typeof event.correct === "boolean";
    const hasAnswered = typeof event.answered === "boolean";
    if (!hasCorrect && !hasAnswered) continue;
    seen.add(attemptId);
    const disciplineId = Number(event.disciplineId);
    const source = String(event.source ?? "");
    recovered.push({
      id: attemptId,
      ...(input.userId != null ? { userId: input.userId } : {}),
      topicId:
        typeof event.topicId === "number" && event.topicId > 0
          ? event.topicId
          : null,
      ...(Number.isFinite(disciplineId) && disciplineId > 0
        ? { disciplineId }
        : {}),
      ...(parseBanca(event.detail) ? { banca: parseBanca(event.detail) } : {}),
      answered: hasAnswered ? (event.answered as boolean) : true,
      correct: hasCorrect ? (event.correct as boolean) : false,
      confidence: parseConfidence(event.detail),
      confidencePhase: null,
      context: null,
      ...(source === "manual" ||
      source === "browser" ||
      source === "simulado" ||
      source === "base"
        ? { source }
        : {}),
      createdAt: occurredAt,
      recoveredFromStudyEvent: true,
    });
  }
  return recovered.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
