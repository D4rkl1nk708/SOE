/**
 * Coleções canônicas do `Database` (shared/types.ts).
 *
 * Uma lista só para export/import local, merge, export por usuário e motor
 * SQLite não divergirem: coleção nova entra aqui e passa a viajar no backup,
 * sobreviver ao merge e ser persistida. `cadernosBrowser` (record por
 * usuário) e `counters` são os únicos campos não-array do banco.
 */
export const DATABASE_ARRAY_COLLECTIONS = [
  "users",
  "disciplines",
  "topics",
  "revisions",
  "mockExams",
  "notes",
  "flashcards",
  "questionErrors",
  "essays",
  "browserSnapshots",
  "questionAttempts",
  "questionBookmarks",
  "questionReviewState",
  "questionSets",
  "mentorThread",
  "mentorMessage",
  "mentorFact",
  "mentorAgenda",
  "mentorTurn",
  "mentorOpportunity",
  "studentFact",
  "mentorFinding",
  "aiKeyStat",
  "mentorSessions",
  "subjectiveAnswers",
  "conceptConfusions",
  "extraCollections",
] as const;

export type DatabaseArrayCollection =
  (typeof DATABASE_ARRAY_COLLECTIONS)[number];

export const DATABASE_ARRAY_COLLECTION_SET: ReadonlySet<string> = new Set(
  DATABASE_ARRAY_COLLECTIONS,
);

/** Maior id numérico das linhas (ids string, ex. aiKeyStat, não contam). */
export function maxNumericId(rows: unknown): number {
  if (!Array.isArray(rows)) return 0;
  let max = 0;
  for (const row of rows) {
    const id = Number((row as { id?: unknown } | null)?.id);
    if (Number.isFinite(id) && id > max) max = id;
  }
  return max;
}

/**
 * Piso seguro de um contador: nunca abaixo do contador já gravado em
 * nenhum dos lados, do maior id presente nem da quantidade de linhas.
 * Contador menor que o maior id faz o próximo insert colidir e
 * sobrescrever linha existente (era o caso de `mentorMessage`, que
 * virava só o comprimento da coleção no merge).
 */
export function counterFloor(
  rows: unknown,
  ...counters: Array<number | undefined | null>
): number {
  let floor = Array.isArray(rows) ? rows.length : 0;
  floor = Math.max(floor, maxNumericId(rows));
  for (const counter of counters) {
    const value = Number(counter);
    if (Number.isFinite(value) && value > floor) floor = value;
  }
  return floor;
}

/**
 * Teto de segurança do histórico de tentativas. Era 3000 e apagava
 * tentativa antiga em silêncio no merge/Android — com a base própria,
 * prática diária estouraria isso e perderia histórico (inclusive do
 * Browser). 100 mil é teto alto o bastante para nunca evictar em uso
 * real; se um dia encostar, o caminho é rollup agregado, não evicção
 * silenciosa.
 */
export const MAX_QUESTION_ATTEMPTS = 100_000;
