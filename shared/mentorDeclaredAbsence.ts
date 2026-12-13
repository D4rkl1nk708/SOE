/**
 * Fato declarado de "já fiz por fora".
 *
 * O aluno corrige uma acusação de ausência. O fato só suprime o sinal de
 * dias sem estudo, por no máximo 14 dias. Esse sinal é do aluno, então a
 * declaração derruba o sinal inteiro: "N dias sem estudar" fica falso se ele
 * estudou qualquer coisa fora do app. Nenhum outro sinal cai. O fato não mede
 * nada, não vira `studentFact`, não conta ação concluída e não alimenta número
 * exibido.
 */
import type { MentorCatalogCandidate } from "./mentorCatalog";
import type {
  MentorDeclaredAbsence,
  MentorDeclaredAbsenceSubject,
  MentorFactRecord,
} from "./types";

const DAY = 86_400_000;

/**
 * Lista branca com um item só: o sinal de dias sem estudo, que é do aluno.
 * "Estudou e não voltou" fica de fora porque "já fiz por fora" não significa
 * "eu voltei por fora".
 */
export const DECLARED_ABSENCE_SIGNALS = [
  "limiar.days_without_study.student.day",
] as const;

export type DeclaredAbsenceSignal = (typeof DECLARED_ABSENCE_SIGNALS)[number];

export const DECLARED_ABSENCE_DAYS = 14;
export const DECLARED_ABSENCE_VALUE = "ja_fiz_por_fora";
export const DECLARED_ABSENCE_SOURCE = "aluno";

export function isDeclaredAbsenceSignal(
  value: unknown,
): value is DeclaredAbsenceSignal {
  return (DECLARED_ABSENCE_SIGNALS as readonly string[]).includes(
    String(value),
  );
}

function sameSubject(
  a: MentorDeclaredAbsenceSubject,
  b: MentorDeclaredAbsenceSubject,
): boolean {
  return a.kind === b.kind && String(a.id) === String(b.id);
}

function subjectOf(
  fact: MentorFactRecord,
): MentorDeclaredAbsenceSubject | null {
  const subject = fact.declaredAbsence?.subject;
  if (!subject) return null;
  if (
    subject.kind !== "topic" &&
    subject.kind !== "discipline" &&
    subject.kind !== "student"
  ) {
    return null;
  }
  if (subject.id == null || String(subject.id).trim() === "") return null;
  return subject;
}

/** O fato só entra na lista branca se foi gravado pelo toque do aluno. */
export function isDeclaredAbsenceFact(fact: MentorFactRecord): boolean {
  const declared = fact.declaredAbsence;
  return Boolean(
    fact.kind === "event" &&
    fact.source === DECLARED_ABSENCE_SOURCE &&
    declared &&
    isDeclaredAbsenceSignal(declared.signalId) &&
    subjectOf(fact),
  );
}

export function declaredAbsenceKey(
  signalId: string,
  subject: MentorDeclaredAbsenceSubject,
): string {
  return `ausencia_declarada|${signalId}|${subject.kind}:${subject.id}`;
}

/** Payload exato gravado em `mentorFact`; a validade é sempre 14 dias. */
export function buildDeclaredAbsenceFact(input: {
  signalId: string;
  subject: MentorDeclaredAbsenceSubject;
  now: number;
}): Partial<MentorFactRecord> & {
  kind: MentorFactRecord["kind"];
  key: string;
  value: string;
} {
  if (!isDeclaredAbsenceSignal(input.signalId)) {
    throw new Error(`sinal não declaravel: ${input.signalId}`);
  }
  if (!Number.isFinite(input.now)) {
    throw new Error("now inválido para o fato declarado");
  }
  const subject = subjectOf({
    declaredAbsence: { signalId: input.signalId, subject: input.subject },
  } as MentorFactRecord);
  if (!subject) throw new Error("assunto inválido para o fato declarado");
  const at = new Date(input.now).toISOString();
  const expiresAt = new Date(
    input.now + DECLARED_ABSENCE_DAYS * DAY,
  ).toISOString();
  return {
    kind: "event",
    key: declaredAbsenceKey(input.signalId, subject),
    value: DECLARED_ABSENCE_VALUE,
    confidence: 1,
    source: DECLARED_ABSENCE_SOURCE,
    firstSeen: at,
    lastSeen: at,
    timesSeen: 1,
    expiresAt,
    declaredAbsence: { signalId: input.signalId, subject },
  };
}

/**
 * Fatos vivos agora. A leitura também aplica o teto de 14 dias, para um fato
 * adulterado no backup não virar silêncio eterno.
 */
export function activeDeclaredAbsences(
  facts: MentorFactRecord[],
  now: number,
): MentorDeclaredAbsence[] {
  if (!Number.isFinite(now)) return [];
  const byKey = new Map<string, MentorDeclaredAbsence>();
  for (const fact of facts ?? []) {
    if (!isDeclaredAbsenceFact(fact)) continue;
    const subject = subjectOf(fact)!;
    const lastSeen = Date.parse(String(fact.lastSeen ?? fact.firstSeen ?? ""));
    const storedExpiry = Date.parse(String(fact.expiresAt ?? ""));
    if (!Number.isFinite(lastSeen) || !Number.isFinite(storedExpiry)) continue;
    const expiry = Math.min(
      storedExpiry,
      lastSeen + DECLARED_ABSENCE_DAYS * DAY,
    );
    if (expiry <= now) continue;
    const declared: MentorDeclaredAbsence = {
      signalId: fact.declaredAbsence!.signalId,
      subject,
    };
    byKey.set(declaredAbsenceKey(declared.signalId, subject), declared);
  }
  return [...byKey.values()];
}

/**
 * Casamento puro de assunto para um sinal futuro por matéria. Hoje não há
 * sinal por matéria na lista branca, então o catálogo não chama esta função
 * em produção; ela fica pronta e testada com candidato sintético para quando
 * existir um sinal de ausência por matéria.
 */
export function matchesDeclaredAbsenceSubject(
  signalId: string,
  subjects: ReadonlyArray<
    Pick<MentorDeclaredAbsenceSubject, "kind" | "id" | "name">
  >,
  absences: MentorDeclaredAbsence[],
): boolean {
  return absences.some(
    (absence) =>
      absence.signalId === signalId &&
      subjects.some((subject) =>
        sameSubject(absence.subject, {
          kind: subject.kind,
          id: subject.id,
          name: subject.name,
        }),
      ),
  );
}

/** O sinal global ("N dias sem estudar") cai com qualquer declaração viva. */
export function suppressesAbsenceCandidate(
  candidate: Pick<MentorCatalogCandidate, "signalId" | "subjects">,
  absences: MentorDeclaredAbsence[],
): boolean {
  if (!isDeclaredAbsenceSignal(candidate.signalId)) return false;
  if (candidate.signalId === "limiar.days_without_study.student.day") {
    return absences.length > 0;
  }
  return matchesDeclaredAbsenceSubject(
    candidate.signalId,
    candidate.subjects ?? [],
    absences,
  );
}
