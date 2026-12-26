import { bankScopeKey } from "./bankScopeKey";
import {
  filterQuestionErrorRecords,
  lastWrongAt,
  type QuestionErrorListFilters,
  variantRetestQueue,
} from "./errorNotebook";
import type { QuestionError } from "./types";

type Discipline = { id: number; name: string };
type Topic = Discipline & { disciplineId: number };
type Option = { id: string; name: string };
type Subject = Option & { topics: Map<string, Option> };

function uniqueIndex<T extends Option>(
  options: Iterable<T>,
  key: (value: string) => string,
) {
  const index = new Map<string, T | null>();
  for (const option of options) {
    const label = key(option.name);
    index.set(label, index.has(label) ? null : option);
  }
  return index;
}

/** Um nome ambíguo fica separado até o aluno escolher o vínculo no plano. */
function notebookCatalogue(disciplines: Discipline[], topics: Topic[]) {
  const subjects = new Map<string, Subject>();
  for (const d of disciplines) {
    subjects.set(String(d.id), {
      id: String(d.id),
      name: d.name,
      topics: new Map(),
    });
  }
  for (const t of topics) {
    subjects
      .get(String(t.disciplineId))
      ?.topics.set(String(t.id), { id: String(t.id), name: t.name });
  }
  const subjectKey = (name: string) => bankScopeKey(name, "");
  const topicKey = (name: string) => bankScopeKey("", name);
  const byName = uniqueIndex(subjects.values(), subjectKey);
  const topicNames = new Map(
    [...subjects].map(([id, d]) => [
      id,
      uniqueIndex(d.topics.values(), topicKey),
    ]),
  );
  function resolve(error: QuestionError) {
    const name = error.bankDisciplina?.trim() || "Sem disciplina";
    const key = subjectKey(name);
    let subject = subjects.get(String(error.disciplineId)) ?? byName.get(key);
    if (!subject) {
      const id = "base:" + key;
      subject = { id, name, topics: new Map() };
      subjects.set(id, subject);
      byName.set(key, subject);
    }
    let topic = subject.topics.get(String(error.topicId));
    const label = error.bankAssunto?.trim();
    if (!topic && label) {
      const alias = topicKey(label);
      const id = "base:" + alias;
      topic = topicNames.get(subject.id)?.get(alias) ?? subject.topics.get(id);
      if (!topic) {
        topic = { id, name: label };
        subject.topics.set(id, topic);
      }
    }
    return { subject, topic };
  }
  return { subjects, resolve };
}

export function summarizeCauses(
  errors: QuestionError[],
  disciplines: Discipline[],
) {
  const catalogue = notebookCatalogue(disciplines, []);
  type Cause = NonNullable<QuestionError["cause"]>;
  const rows = new Map<
    string,
    {
      disciplineId: number;
      disciplineName: string;
      total: number;
      classified: number;
      dominant: Cause | null;
      counts: Record<Cause, number>;
    }
  >();
  for (const error of errors) {
    const { subject } = catalogue.resolve(error);
    const row = rows.get(subject.id) ?? {
      disciplineId: Number(subject.id) || 0,
      disciplineName: subject.name,
      total: 0,
      classified: 0,
      dominant: null,
      counts: {
        conceito: 0,
        literalidade: 0,
        leitura: 0,
        desatencao: 0,
        banca: 0,
        tempo: 0,
        chute: 0,
      },
    };
    row.total++;
    if (error.cause && Object.hasOwn(row.counts, error.cause)) {
      row.classified++;
      row.counts[error.cause]++;
      if (!row.dominant || row.counts[error.cause] > row.counts[row.dominant])
        row.dominant = error.cause;
    }
    rows.set(subject.id, row);
  }
  return { rows: [...rows.values()].sort((a, b) => b.total - a.total) };
}

export function notebookPage<T extends QuestionError>(
  records: T[],
  filters: QuestionErrorListFilters = {},
  disciplines: Discipline[] = [],
  topics: Topic[] = [],
) {
  const catalogue = notebookCatalogue(disciplines, topics);
  const scoped =
    filters.includeSummary || filters.disciplineKey || filters.topicKey
      ? records.filter((error) => {
          const { subject, topic } = catalogue.resolve(error);
          return (
            (!filters.disciplineKey || filters.disciplineKey === subject.id) &&
            (!filters.topicKey || filters.topicKey === topic?.id)
          );
        })
      : records;
  const rows = filterQuestionErrorRecords(scoped, filters)
    .slice()
    .sort(
      (a, b) => lastWrongAt(b).localeCompare(lastWrongAt(a)) || b.id - a.id,
    );
  const limit = filters.allForAnalysis
    ? rows.length
    : Math.min(200, filters.limit ?? 50);
  const offset = filters.offset ?? 0;
  const nextOffset = offset + limit;
  const page = {
    items: rows.slice(offset, nextOffset),
    total: rows.length,
    nextOffset,
    hasMore: nextOffset < rows.length,
    bankIds: filters.includeBankIds
      ? [
          ...new Set(
            rows.flatMap((row) =>
              row.questionId?.startsWith("base:")
                ? [row.questionId.slice(5)]
                : [],
            ),
          ),
        ]
      : undefined,
  };
  if (!filters.includeSummary) return { ...page, summary: undefined };
  const queue = variantRetestQueue(rows);
  const scopes = new Map<string, number>();
  if (filters.cause) {
    for (const error of rows) {
      const { subject, topic } = catalogue.resolve(error);
      if (!topic || (!error.disciplineId && !error.bankDisciplina)) continue;
      const key = bankScopeKey(subject.name, topic.name);
      scopes.set(key, (scopes.get(key) ?? 0) + 1);
    }
  }
  const summary = {
    disciplines: [...catalogue.subjects.values()].map(
      ({ id, name, topics }) => ({ id, name, topics: [...topics.values()] }),
    ),
    scopes: [...scopes]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([key]) => key),
    due: queue.length,
    overcome: rows.filter((error) => error.reviewState === "superado").length,
    queue: queue.slice(0, 5).map(({ error, highConfidence, reason }) => {
      const { subject, topic } = catalogue.resolve(error);
      return {
        id: error.id,
        label: topic?.name || subject.name,
        highConfidence,
        reason,
        offset: Math.floor(rows.indexOf(error) / limit) * limit,
      };
    }),
  };
  return { ...page, summary };
}
