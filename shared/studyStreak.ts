/**
 * Sequência de estudo derivada dos dias reais de atividade.
 *
 * `settings.studyStreak` não tinha escritor confiável: o contador podia ficar
 * parado em zero (ou velho) enquanto o aluno estudava. Aqui a sequência é
 * recalculada na leitura a partir de sessões, questões, revisões concluídas e
 * erros registrados — mesma conta no servidor e no Dexie. O `best` guardado
 * continua valendo como piso, porque atividade antiga pode ter sido podada
 * das listas; `current` e `lastStudyDate` são sempre derivados.
 */
import { addLocalDays, localDayFrom, localDayISO } from "./localDay";

export interface DerivedStudyStreak {
  current: number;
  best: number;
  lastStudyDate: string | null;
  studiedToday: boolean;
  /** Dias locais distintos com atividade real, em ordem. */
  activeDays: string[];
}

export function deriveStudyStreak(
  activity: Array<string | Date | null | undefined>,
  now: number = Date.now(),
  storedBest = 0,
): DerivedStudyStreak {
  const today = localDayISO(new Date(now));
  const days = [
    ...new Set(
      (activity ?? [])
        .map((value) => localDayFrom(value as string | Date | null))
        .filter((day): day is string => Boolean(day) && (day as string) <= today),
    ),
  ].sort();

  let best = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of days) {
    run = previous && addLocalDays(previous, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }

  const lastStudyDate = days.length > 0 ? days[days.length - 1] : null;
  const studiedToday = lastStudyDate === today;
  // Sequência viva: terminou hoje ou ontem. Terminou antes, já quebrou.
  const alive =
    lastStudyDate != null &&
    (studiedToday || addLocalDays(lastStudyDate, 1) === today);
  let current = 0;
  if (alive && lastStudyDate) {
    const set = new Set(days);
    let cursor = lastStudyDate;
    while (set.has(cursor)) {
      current += 1;
      cursor = addLocalDays(cursor, -1);
    }
  }

  return {
    current,
    best: Math.max(best, Math.max(0, Math.round(Number(storedBest) || 0))),
    lastStudyDate,
    studiedToday,
    activeDays: days,
  };
}

interface ActivitySettingsLike {
  studySessionLog?: Array<{
    date?: string | null;
    startedAt?: string | null;
    endedAt?: string | null;
  }> | null;
  studyEvents?: Array<StudyEventLike> | null;
  questionAttempts?: Array<{ createdAt?: string | null }> | null;
  studyStreak?: { best?: number | null } | null;
}

export interface StudyEventLike {
  id?: string | null;
  type?: string | null;
  occurredAt?: string | null;
  title?: string | null;
  detail?: string | null;
}

/**
 * O ledger `studyEvents` registra tudo que aconteceu nos dados, não só
 * estudo: agendar/ignorar/reabrir revisão, mesclar ou consolidar
 * disciplinas, montar cartões de lei seca e corrigir espaçamento são
 * administração. Contar isso como estudo zerava "dias sem estudar" e
 * mantinha sequência viva sem o aluno ter estudado — e, nos seeds que
 * criam disciplina/tópico/revisão hoje, matava o sinal de dias parado.
 * Só entra aqui o que é estudo de verdade: resposta, erro registrado,
 * sessão, aula estudada, Browser e revisão concluída.
 */
export function isStudyActivityEvent(
  event: StudyEventLike | null | undefined,
): boolean {
  if (!event) return false;
  const id = String(event.id ?? "");
  if (
    id.startsWith("mescla-disciplinas-") ||
    id.startsWith("consolidacao-") ||
    id.startsWith("lei-seca-") ||
    id.startsWith("spacing-guard-")
  ) {
    return false;
  }
  const title = String(event.title ?? "");
  switch (event.type) {
    case "spacing":
      return false;
    case "revision":
      // O mesmo id é reescrito a cada mudança de estado (agendada →
      // concluída/ignorada/reaberta): o título atual diz o estado final.
      return (
        title.startsWith("Revisão concluída") ||
        title.startsWith("Revisões concluídas") ||
        String(event.detail ?? "") === "Concluída"
      );
    case "session":
      return (
        !title.startsWith("Disciplinas mescladas") &&
        !title.startsWith("Consolidação")
      );
    case "lesson":
      return !title.startsWith("Lei seca:");
    default:
      // answer/browser/error e legado sem tipo conhecido: estudo.
      return true;
  }
}

/**
 * Junta as evidências de estudo que os dois lados já têm. Tentativas podem
 * vir em settings (Dexie) ou na coleção própria (servidor): quem chama passa
 * a lista que tiver em `attempts`.
 */
export function collectStudyActivity(input: {
  settings?: ActivitySettingsLike | null;
  revisions?: Array<{
    completed?: boolean | null;
    completedAt?: string | null;
  }> | null;
  errors?: Array<{ createdAt?: string | null }> | null;
  topics?: Array<{ studyDate?: string | null }> | null;
  attempts?: Array<{ createdAt?: string | null }> | null;
}): Array<string | null | undefined> {
  const settings = input?.settings ?? {};
  return [
    ...(settings.studySessionLog ?? []).map(
      (session) => session?.startedAt ?? session?.date ?? session?.endedAt,
    ),
    ...(settings.studyEvents ?? [])
      .filter((event) => isStudyActivityEvent(event))
      .map((event) => event?.occurredAt),
    ...(settings.questionAttempts ?? []).map((attempt) => attempt?.createdAt),
    ...(input?.attempts ?? []).map((attempt) => attempt?.createdAt),
    ...(input?.revisions ?? [])
      .filter((revision) => revision?.completed)
      .map((revision) => revision?.completedAt),
    ...(input?.errors ?? []).map((error) => error?.createdAt),
    ...(input?.topics ?? []).map((topic) => topic?.studyDate),
  ];
}

export function deriveStudyStreakFromData(
  input: Parameters<typeof collectStudyActivity>[0],
  now: number = Date.now(),
): DerivedStudyStreak {
  return deriveStudyStreak(
    collectStudyActivity(input),
    now,
    input?.settings?.studyStreak?.best ?? 0,
  );
}
