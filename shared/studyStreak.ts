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
import {
  addLocalDays,
  localDayFrom,
  localDaysBetween,
  localDayISO,
} from "./localDay";

/** Meta semanal: 5 dias de estudo em 7, não perfeição diária. */
export const WEEKLY_STUDY_GOAL_DAYS = 5;
export const WEEKLY_STUDY_WINDOW_DAYS = 7;
/** Uma falta isolada pode ser reparada estudando no dia seguinte a ela. */
export const STREAK_REPAIR_MISSED_DAYS = 1;

export type StudyStreakState =
  | "sem_registro"
  | "estudou_hoje"
  | "hoje_aberto"
  | "reparavel"
  | "pausa";

export interface DerivedStudyStreak {
  current: number;
  best: number;
  lastStudyDate: string | null;
  studiedToday: boolean;
  /** Dias locais distintos com atividade real, em ordem. */
  activeDays: string[];
  /** Total acumulado de dias com estudo; nunca volta a zero. */
  totalActiveDays: number;
  /** Dias com estudo nos últimos 7 dias, incluindo hoje. */
  activeDaysLast7: number;
  weeklyGoalDays: number;
  weeklyGoalMet: boolean;
  /** Dias que faltam para a meta semanal (0 quando cumprida). */
  weeklyGoalRemaining: number;
  state: StudyStreakState;
  /**
   * Sequência a exibir: a atual quando viva, a anterior quando reparável ou
   * em pausa. Nunca é um zero punitivo depois de já ter havido estudo.
   */
  displayStreak: number;
  /** Cadeia atual contando só dias estudados, com faltas isoladas reparadas. */
  repairedCurrent: number;
  /** Faltas isoladas já reparadas dentro da cadeia atual. */
  repairsUsed: number;
  /** Verdadeiro quando estudar hoje reconecta a sequência anterior. */
  canRepairToday: boolean;
  /** Recado neutro pronto para a UI, sem culpa nem sermão. */
  message: string;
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
  const alive =
    lastStudyDate != null &&
    (studiedToday || addLocalDays(lastStudyDate, 1) === today);
  const set = new Set(days);
  const runEndingAt = (end: string | null): number => {
    let count = 0;
    let cursor = end;
    while (cursor && set.has(cursor)) {
      count += 1;
      cursor = addLocalDays(cursor, -1);
    }
    return count;
  };
  const current = alive ? runEndingAt(lastStudyDate) : 0;
  const lastRun = runEndingAt(lastStudyDate);

  const missedDays = lastStudyDate
    ? Math.max(0, localDaysBetween(lastStudyDate, today) - 1)
    : 0;
  const canRepairToday =
    lastStudyDate != null &&
    !studiedToday &&
    missedDays === STREAK_REPAIR_MISSED_DAYS;
  const state: StudyStreakState =
    lastStudyDate == null
      ? "sem_registro"
      : studiedToday
        ? "estudou_hoje"
        : alive
          ? "hoje_aberto"
          : canRepairToday
            ? "reparavel"
            : "pausa";

  let repairedCurrent = 0;
  let repairsUsed = 0;
  if (lastStudyDate && state !== "pausa") {
    let cursor: string | null = lastStudyDate;
    while (cursor && set.has(cursor)) {
      repairedCurrent += 1;
      const previousDay = addLocalDays(cursor, -1);
      if (set.has(previousDay)) {
        cursor = previousDay;
      } else if (set.has(addLocalDays(cursor, -2))) {
        repairsUsed += 1;
        cursor = addLocalDays(cursor, -2);
      } else {
        cursor = null;
      }
    }
  }

  const windowStart = addLocalDays(today, -(WEEKLY_STUDY_WINDOW_DAYS - 1));
  const activeDaysLast7 = days.filter((day) => day >= windowStart).length;
  const weeklyGoalRemaining = Math.max(
    0,
    WEEKLY_STUDY_GOAL_DAYS - activeDaysLast7,
  );
  const totalActiveDays = days.length;
  const displayStreak =
    state === "pausa" ? lastRun : Math.max(repairedCurrent, lastRun);

  return {
    current,
    best: Math.max(best, Math.max(0, Math.round(Number(storedBest) || 0))),
    lastStudyDate,
    studiedToday,
    activeDays: days,
    totalActiveDays,
    activeDaysLast7,
    weeklyGoalDays: WEEKLY_STUDY_GOAL_DAYS,
    weeklyGoalMet: weeklyGoalRemaining === 0,
    weeklyGoalRemaining,
    state,
    displayStreak,
    repairedCurrent,
    repairsUsed,
    canRepairToday,
    message: studyStreakMessage({
      state,
      displayStreak,
      totalActiveDays,
      activeDaysLast7,
      weeklyGoalRemaining,
    }),
  };
}

export function studyStreakMessage(input: {
  state: StudyStreakState;
  displayStreak: number;
  totalActiveDays: number;
  activeDaysLast7: number;
  weeklyGoalRemaining: number;
}): string {
  const semana =
    input.weeklyGoalRemaining === 0
      ? `Meta da semana cumprida: ${input.activeDaysLast7} de ${WEEKLY_STUDY_WINDOW_DAYS} dias com estudo.`
      : `${input.activeDaysLast7} de ${WEEKLY_STUDY_GOAL_DAYS} dias da meta semanal nos últimos ${WEEKLY_STUDY_WINDOW_DAYS} dias.`;
  switch (input.state) {
    case "sem_registro":
      return `A meta é estudar ${WEEKLY_STUDY_GOAL_DAYS} de ${WEEKLY_STUDY_WINDOW_DAYS} dias; uma sessão curta já conta como o primeiro dia.`;
    case "estudou_hoje":
      return `Hoje já contou. ${semana} Total acumulado: ${input.totalActiveDays} ${input.totalActiveDays === 1 ? "dia" : "dias"} de estudo.`;
    case "hoje_aberto":
      return `${semana} Estudar hoje mantém a sequência de ${input.displayStreak} ${input.displayStreak === 1 ? "dia" : "dias"}; se hoje não der, ela pode ser reparada amanhã.`;
    case "reparavel":
      return `Um dia ficou em branco, e isso faz parte do plano de ${WEEKLY_STUDY_GOAL_DAYS} em ${WEEKLY_STUDY_WINDOW_DAYS}. Estudar hoje reconecta a sequência de ${input.displayStreak} ${input.displayStreak === 1 ? "dia" : "dias"}; o total acumulado segue em ${input.totalActiveDays} dias.`;
    case "pausa":
      return `Total acumulado: ${input.totalActiveDays} ${input.totalActiveDays === 1 ? "dia" : "dias"} de estudo, e ele continua valendo. Uma sessão curta hoje retoma o ritmo rumo aos ${WEEKLY_STUDY_GOAL_DAYS} de ${WEEKLY_STUDY_WINDOW_DAYS} da semana.`;
  }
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
