/**
 * Compatibilidade silenciosa com bancos gravados antes da renomeação para
 * "Browser": lê as chaves antigas, grava só nas novas e apaga as antigas.
 * Este é o único módulo que conhece os nomes antigos de campos persistidos;
 * nada daqui é exibido ao usuário.
 */

type Raw = Record<string, any>;

const SETTINGS_RENAMES: Array<[string, string]> = [
  ["tecSmartDisciplineMatching", "browserSmartDisciplineMatching"],
  ["tecAskBeforeCreatingDiscipline", "browserAskBeforeCreatingDiscipline"],
  ["tecDisciplineAliases", "browserDisciplineAliases"],
  ["tecTopicAliases", "browserTopicAliases"],
  ["tecLabelAiCache", "browserLabelAiCache"],
  ["tecAiClassifyPerHour", "browserAiClassifyPerHour"],
  ["tecCaptureMode", "browserCaptureMode"],
  ["pendingTecDisciplines", "pendingBrowserDisciplines"],
];

function renameKey(obj: Raw, from: string, to: string): boolean {
  if (!obj || typeof obj !== "object" || !(from in obj)) return false;
  if (!(to in obj) || obj[to] == null) obj[to] = obj[from];
  delete obj[from];
  return true;
}

function migrateAttempt(attempt: Raw): boolean {
  if (!attempt || typeof attempt !== "object") return false;
  let changed = false;
  changed = renameKey(attempt, "tecLabel", "browserLabel") || changed;
  changed = renameKey(attempt, "tecDiscipline", "browserDiscipline") || changed;
  if (attempt.source === "tec") {
    attempt.source = "browser";
    changed = true;
  }
  if (attempt.context === "tec") {
    attempt.context = "browser";
    changed = true;
  }
  if (attempt.pendingClassification) {
    changed =
      renameKey(attempt.pendingClassification, "tecLabel", "browserLabel") ||
      changed;
    changed =
      renameKey(
        attempt.pendingClassification,
        "tecDiscipline",
        "browserDiscipline",
      ) || changed;
  }
  return changed;
}

function migrateSettings(settings: Raw): boolean {
  if (!settings || typeof settings !== "object") return false;
  let changed = false;
  for (const [from, to] of SETTINGS_RENAMES) {
    changed = renameKey(settings, from, to) || changed;
  }
  if (Array.isArray(settings.questionAttempts)) {
    for (const attempt of settings.questionAttempts) {
      changed = migrateAttempt(attempt) || changed;
    }
  }
  if (Array.isArray(settings.studyEvents)) {
    for (const event of settings.studyEvents) {
      if (event && event.type === "tec") {
        event.type = "browser";
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Migra um banco (servidor, export/import ou merge) das chaves antigas para
 * as novas, no lugar. Retorna true se algo mudou.
 */
export function migrateLegacyBrowserData(db: unknown): boolean {
  if (!db || typeof db !== "object") return false;
  const raw = db as Raw;
  let changed = false;

  changed = renameKey(raw, "tecSnapshots", "browserSnapshots") || changed;
  changed = renameKey(raw, "cadernosTec", "cadernosBrowser") || changed;
  if (raw.counters && typeof raw.counters === "object") {
    changed =
      renameKey(raw.counters, "tecSnapshots", "browserSnapshots") || changed;
  }

  if (Array.isArray(raw.disciplines)) {
    for (const discipline of raw.disciplines) {
      if (discipline && discipline.name === "TEC Concursos") {
        discipline.name = "Browser";
        changed = true;
      }
    }
  }

  if (Array.isArray(raw.users)) {
    for (const user of raw.users) {
      if (user) changed = migrateSettings(user.settings) || changed;
    }
  }

  if (Array.isArray(raw.questionAttempts)) {
    for (const attempt of raw.questionAttempts) {
      changed = migrateAttempt(attempt) || changed;
    }
  }

  for (const collection of ["questionErrors", "flashcards"]) {
    if (!Array.isArray(raw[collection])) continue;
    for (const record of raw[collection]) {
      if (!record || typeof record !== "object") continue;
      if (record.source === "tec") {
        record.source = "browser";
        changed = true;
      }
      if (typeof record.contest === "string" && record.contest.includes("TEC")) {
        record.contest = record.contest.replace(/TEC Concursos|TEC/g, "Browser");
        changed = true;
      }
    }
  }

  // Coleções extras do IndexedDB/export: [{ key, data }]
  if (Array.isArray(raw.extraCollections)) {
    for (const extra of raw.extraCollections) {
      if (!extra || typeof extra !== "object") continue;
      if (extra.key === "cadernosTec") {
        extra.key = "cadernosBrowser";
        changed = true;
      }
      if (extra.key === "tecSnapshots") {
        extra.key = "browserSnapshots";
        changed = true;
      }
    }
  }

  return changed;
}
