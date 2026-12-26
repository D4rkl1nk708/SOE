import { z } from "zod";
import { addLocalDays, localDayFrom, localDayISO } from "./localDay";
import type { QuestionAttempt } from "./types";

export const evolutionFilters = z.object({
  days: z.union([z.literal(28), z.literal(56), z.literal(84)]),
  source: z.enum(["all", "base", "browser", "manual", "simulado"]),
});

export function attemptEvolution(
  attempts: QuestionAttempt[],
  filter: z.infer<typeof evolutionFilters>,
  today = localDayISO(),
) {
  const start = addLocalDays(today, 1 - filter.days);
  const ordered = attempts
    .filter((a) => a.answered && a.context !== "pretest")
    .sort(
      (a, b) =>
        String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
        String(a.id).localeCompare(String(b.id)),
    );
  const history = new Set<string>();
  const buckets = new Map<
    string,
    {
      date: string;
      kind: "Primeiras" | "Refeitas" | "Simulado";
      correct: number;
      total: number;
    }
  >();
  const gaps = new Map<
    string,
    { discipline: string; topic: string; misses: number }
  >();
  for (const attempt of ordered) {
    const source = attempt.source ?? "manual";
    const key =
      attempt.statementSignature ??
      (attempt.questionId ? source + ":" + attempt.questionId : attempt.id);
    const simulado =
      source === "simulado" ||
      attempt.studyMode === "simulado" ||
      attempt.context === "simulado";
    const kind = simulado
      ? "Simulado"
      : history.has(key) || attempt.fresh === false
        ? "Refeitas"
        : "Primeiras";
    history.add(key);
    const day = localDayFrom(attempt.createdAt);
    if (
      !day ||
      day < start ||
      day > today ||
      (filter.source !== "all" && source !== filter.source)
    )
      continue;
    const anchor = new Date(day + "T12:00:00");
    const week = addLocalDays(day, -((anchor.getDay() + 6) % 7));
    const item = buckets.get(week + kind) ?? {
      date: week,
      kind,
      correct: 0,
      total: 0,
    };
    item.total++;
    if (attempt.correct) item.correct++;
    buckets.set(week + kind, item);
    if (!attempt.correct && attempt.bankDisciplina && attempt.bankAssunto) {
      const k = JSON.stringify([attempt.bankDisciplina, attempt.bankAssunto]);
      const gap = gaps.get(k) ?? {
        discipline: attempt.bankDisciplina,
        topic: attempt.bankAssunto,
        misses: 0,
      };
      gap.misses++;
      gaps.set(k, gap);
    }
  }
  return {
    rows: [...buckets.values()]
      .reverse()
      .sort((a, b) => b.date.localeCompare(a.date)),
    focus: [...gaps.values()].sort((a, b) => b.misses - a.misses)[0] ?? null,
  };
}
