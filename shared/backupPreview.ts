import { smartMergeDatabases, type MergeReport } from "./merge";

const collections = [
  ["disciplines", "Disciplinas"],
  ["topics", "Tópicos"],
  ["revisions", "Revisões"],
  ["questionErrors", "Caderno de erros"],
  ["questionAttempts", "Tentativas"],
  ["flashcards", "Flashcards"],
  ["notes", "Anotações"],
  ["essays", "Redações"],
  ["mockExams", "Simulados"],
] as const;

export function previewBackupMerge(localJson: string, incomingJson: string) {
  const local = JSON.parse(localJson);
  const incoming = JSON.parse(incomingJson);
  if (
    !incoming ||
    Array.isArray(incoming) ||
    typeof incoming !== "object" ||
    ![...collections.map(([key]) => key), "users", "mockExams"].some((key) =>
      Array.isArray(incoming[key]),
    )
  ) {
    throw new Error("O arquivo não é um backup reconhecido do SOE.");
  }
  const userId = local.users?.[0]?.id;
  const before = smartMergeDatabases(local, undefined, userId);
  const merged = smartMergeDatabases(local, incoming, userId);
  const incomingOnly = smartMergeDatabases(undefined, incoming);
  const rows = collections.map(([key, label]) => {
    const beforeRows = (before[key] ?? []) as (Record<string, unknown> & {
      id: string | number;
    })[];
    const after = (merged[key] ?? []) as typeof beforeRows;
    const previous = new Map(
      beforeRows.map((item) => [item.id, comparable(item)]),
    );
    const added = after.filter((item) => !previous.has(item.id)).length;
    const changed = after.filter(
      (item) =>
        previous.has(item.id) && previous.get(item.id) !== comparable(item),
    ).length;
    return {
      key,
      label,
      added,
      changed,
      existing: Math.max(0, (incomingOnly[key]?.length ?? 0) - added - changed),
    };
  });
  return {
    rows,
    overlap: (merged._mergeReport as MergeReport).overlapDetails,
    version: typeof incoming.version === "string" ? incoming.version : null,
    pdfReferences: Array.isArray(incoming.users?.[0]?.settings?.learningDocs)
      ? incoming.users[0].settings.learningDocs.length
      : 0,
  };
}

function comparable(item: Record<string, unknown>) {
  const { updatedAt, ...value } = item;
  void updatedAt;
  return JSON.stringify(value, (_key, field) =>
    field && typeof field === "object" && !Array.isArray(field)
      ? Object.fromEntries(
          Object.entries(field).sort(([a], [b]) => a.localeCompare(b)),
        )
      : field,
  );
}
