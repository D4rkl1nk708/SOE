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
    {
      discipline: string;
      topic: string;
      misses: number;
      total: number;
      sample: number;
      weightedMisses: number;
    }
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
    const repeated = history.has(key) || attempt.fresh === false;
    const kind = simulado ? "Simulado" : repeated ? "Refeitas" : "Primeiras";
    history.add(key);
    const day = localDayFrom(attempt.createdAt);
    if (
      !day ||
      day < start ||
      day > today ||
      (filter.source !== "all" &&
        source !== filter.source &&
        !(filter.source === "simulado" && simulado))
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
    if (attempt.bankDisciplina && attempt.bankAssunto) {
      const k = JSON.stringify([attempt.bankDisciplina, attempt.bankAssunto]);
      const gap = gaps.get(k) ?? {
        discipline: attempt.bankDisciplina,
        topic: attempt.bankAssunto,
        misses: 0,
        total: 0,
        sample: 0,
        weightedMisses: 0,
      };
      gap.total++;
      const weight = repeated ? 0.5 : 1;
      gap.sample += weight;
      if (!attempt.correct) {
        gap.misses++;
        gap.weightedMisses += weight;
      }
      gaps.set(k, gap);
    }
  }
  // Limite inferior de Wilson como heurística conservadora. Uma repetição
  // pesa metade na ordenação, mas segue inteira nos totais visíveis.
  const score = ({
    sample: n,
    weightedMisses,
  }: {
    sample: number;
    weightedMisses: number;
  }) => {
    const p = weightedMisses / n;
    const z = 1.96;
    return (
      (p +
        (z * z) / (2 * n) -
        z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) /
      (1 + (z * z) / n)
    );
  };
  const best = [...gaps.values()]
    .filter((gap) => gap.misses > 0)
    .sort((a, b) => score(b) - score(a) || b.total - a.total)[0];
  return {
    rows: [...buckets.values()]
      .reverse()
      .sort((a, b) => b.date.localeCompare(a.date)),
    focus: best
      ? {
          discipline: best.discipline,
          topic: best.topic,
          misses: best.misses,
          total: best.total,
        }
      : null,
  };
}
