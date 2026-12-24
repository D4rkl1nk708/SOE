import { useId, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CalendarDays, Clock, ListChecks, Target } from "lucide-react";
import { addLocalDays, localDayFrom, localDayISO } from "@shared/localDay";
import type { QuestionAttempt, UserSettings } from "@shared/types";
import { trpc } from "@/lib/trpc";

type Session = NonNullable<UserSettings["studySessionLog"]>[number];
type Discipline = { disciplineId: number; name: string; color?: string };
const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });
const dateLabel = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "short",
});

export function ModernOverview({
  attempts,
  disciplines,
  days,
}: {
  attempts: QuestionAttempt[];
  disciplines: Discipline[];
  days: number;
}) {
  const gradient = useId();
  const [goal, setGoal] = useState<number | null>(() => {
    let saved = 0;
    try {
      saved = Number(localStorage.getItem("soe_accuracy_goal"));
    } catch {
      /* Preferência indisponível. */
    }
    return saved >= 1 && saved <= 100 ? saved : null;
  });
  const [goalDraft, setGoalDraft] = useState(() =>
    goal == null ? "" : String(goal),
  );
  const until = localDayISO();
  const since = addLocalDays(until, 1 - days);
  const previousSince = addLocalDays(since, -days);
  const sessions = trpc.study.recentSessions.useQuery({
    since: previousSince,
    until,
    limit: 500,
  });
  const log = (sessions.data ?? []) as Session[];
  const counts = new Map<string, { answered: number; correct: number }>();
  const byDiscipline = new Map<string, { answered: number; correct: number }>();
  const byId = new Map(disciplines.map((d) => [d.disciplineId, d.name]));
  const tally = (
    map: Map<string, { answered: number; correct: number }>,
    key: string,
    answered: number,
    correct: number,
  ) => {
    const old = map.get(key) ?? { answered: 0, correct: 0 };
    map.set(key, {
      answered: old.answered + answered,
      correct: old.correct + correct,
    });
  };
  for (const attempt of attempts) {
    if (!attempt.answered || attempt.context === "pretest") continue;
    const day = localDayFrom(attempt.createdAt);
    if (!day || day < previousSince || day > until) continue;
    const correct = Number(attempt.correct);
    tally(counts, day, 1, correct);
    if (day < since) continue;
    const discipline =
      attempt.bankDisciplina ||
      byId.get(attempt.disciplineId ?? 0) ||
      "Sem disciplina";
    tally(byDiscipline, discipline, 1, correct);
  }
  const recordedDays = new Set(counts.keys());
  // Sessões antigas têm totais e podem não ter tentativas individuais.
  // Quando já há tentativas no dia, elas têm precedência para evitar duplicação.
  for (const session of log) {
    if (
      !recordedDays.has(session.date) &&
      (session.questions ?? 0) > 0 &&
      typeof session.correct === "number"
    )
      tally(counts, session.date, session.questions!, session.correct);
  }
  const points = Array.from({ length: days }, (_, index) => {
    const day = addLocalDays(since, index);
    const date = new Date(day + "T12:00:00");
    const count = counts.get(day);
    return {
      day: dateLabel.format(date),
      tick:
        days === 7
          ? weekday.format(date).replace(".", "")
          : String(date.getDate()),
      pct: count ? Math.round((100 * count.correct) / count.answered) : null,
      answered: count?.answered ?? 0,
      correct: count?.correct ?? 0,
    };
  });
  const answered = points.reduce((sum, point) => sum + point.answered, 0);
  const correct = points.reduce((sum, point) => sum + point.correct, 0);
  const currentSessions = log.filter((session) => session.date >= since);
  const previousSessions = log.filter((session) => session.date < since);
  const minutes = currentSessions.reduce(
    (sum, session) => sum + session.durationMin,
    0,
  );
  let previousAnswered = 0;
  let previousCorrect = 0;
  for (const [day, count] of counts) {
    if (day >= since) continue;
    previousAnswered += count.answered;
    previousCorrect += count.correct;
  }
  const previousMinutes = previousSessions.reduce(
    (sum, session) => sum + session.durationMin,
    0,
  );
  const accuracy = answered > 0 ? (100 * correct) / answered : null;
  const previousAccuracy =
    previousAnswered > 0 ? (100 * previousCorrect) / previousAnswered : null;
  const deltas = [
    accuracy == null || previousAccuracy == null
      ? null
      : Math.round(accuracy - previousAccuracy),
    previousAnswered ? answered - previousAnswered : null,
    previousSessions.length ? minutes - previousMinutes : null,
    previousSessions.length
      ? currentSessions.length - previousSessions.length
      : null,
  ];
  const unit = [" pp", "", " min", ""];
  const sessionDays = new Map<string, { minutes: number; sessions: number }>();
  for (const row of currentSessions) {
    const day = sessionDays.get(row.date) ?? { minutes: 0, sessions: 0 };
    sessionDays.set(row.date, {
      minutes: day.minutes + row.durationMin,
      sessions: day.sessions + 1,
    });
  }
  const mini = points.map((point, index) => ({
    acerto: point.pct,
    questoes: point.answered,
    tempo: sessionDays.get(addLocalDays(since, index))?.minutes ?? 0,
    sessoes: sessionDays.get(addLocalDays(since, index))?.sessions ?? 0,
  }));
  const duration =
    minutes < 60
      ? `${minutes} min`
      : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
  const rows = [...byDiscipline]
    .map(([name, value]) => ({
      name,
      resolved: value.answered,
      accuracy: Math.round((100 * value.correct) / value.answered),
      color: disciplines.find((d) => d.name === name)?.color,
    }))
    .sort((a, b) => b.resolved - a.resolved);

  return (
    <div className="soe-stats-overview grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="grid grid-cols-2 gap-2 lg:col-span-2 lg:grid-cols-4">
        {[
          {
            label: "Acertos",
            value: answered
              ? `${Math.round((100 * correct) / answered)}%`
              : "—",
            icon: Target,
            color: "var(--accent-green)",
          },
          {
            label: "Questões",
            value: answered,
            icon: ListChecks,
            color: "var(--primary)",
          },
          {
            label: "Tempo de estudo",
            value: sessions.data ? duration : "—",
            icon: Clock,
            color: "#b6a1ff",
          },
          {
            label: "Sessões",
            value: sessions.data ? currentSessions.length : "—",
            icon: CalendarDays,
            color: "var(--accent-amber)",
          },
        ].map(({ label, value, icon: Icon, color }, index) => (
          <div className="soe-card px-3 py-3" key={label}>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <Icon size={14} style={{ color }} aria-hidden />
              {label}
            </div>
            <div className="flex items-end justify-between gap-1.5">
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {value}
              </p>
              <div
                className="hidden h-8 w-16 shrink-0 lg:block pointer-events-none"
                aria-hidden="true"
              >
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={mini}>
                    <Area
                      dataKey={
                        ["acerto", "questoes", "tempo", "sessoes"][index]
                      }
                      stroke={color}
                      fill={color}
                      fillOpacity={0.1}
                      isAnimationActive={false}
                      type="monotone"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
            {deltas[index] != null && (
              <p
                className="mt-1 text-[10px] text-muted-foreground"
                title="Em relação ao período anterior"
              >
                {deltas[index]! > 0 ? "+" : ""}
                {deltas[index]}
                {unit[index]}{" "}
                <span className="sr-only">em relação ao período anterior</span>
              </p>
            )}
          </div>
        ))}
      </div>
      <section className="soe-card p-4" aria-labelledby={gradient + "-title"}>
        <div className="flex items-center justify-between gap-2">
          <h2 id={gradient + "-title"} className="text-sm font-semibold">
            Taxa de acertos
          </h2>
          <span className="text-[11px] text-muted-foreground">{days} dias</span>
          {goal != null && (
            <span className="rounded-full bg-primary/10 px-2 py-1 text-[11px] text-primary">
              Meta {goal}%
            </span>
          )}
        </div>
        {answered ? (
          <div className="mt-3 h-44 md:h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={points}
                margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
              >
                <defs>
                  <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor="var(--primary)"
                      stopOpacity={0.28}
                    />
                    <stop
                      offset="100%"
                      stopColor="var(--primary)"
                      stopOpacity={0.01}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="3 4"
                />
                <XAxis
                  dataKey="tick"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                  minTickGap={12}
                />
                <YAxis
                  width={38}
                  domain={[0, 100]}
                  tickFormatter={(n) => n + "%"}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
                />
                {goal != null && (
                  <ReferenceLine
                    y={goal}
                    stroke="var(--accent-green)"
                    strokeDasharray="5 4"
                  />
                )}
                <Tooltip
                  contentStyle={{
                    background: "var(--card)",
                    borderColor: "var(--border)",
                    borderRadius: 12,
                  }}
                  formatter={(value) => [value + "%", "Acertos"]}
                  labelFormatter={(_, items) => items[0]?.payload.day ?? ""}
                />
                <Area
                  type="monotone"
                  dataKey="pct"
                  stroke="var(--primary)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--card)", strokeWidth: 2 }}
                  fill={`url(#${gradient})`}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="py-6 text-xs text-muted-foreground">
            Sem respostas registradas neste período.
          </p>
        )}
        {answered > 0 && (
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">Ver valores por dia</summary>
            <ul className="mt-2 space-y-1">
              {points
                .filter((p) => p.answered > 0)
                .map((p) => (
                  <li key={p.day}>
                    {p.day} · {p.correct}/{p.answered} acertos ({p.pct}%)
                  </li>
                ))}
            </ul>
          </details>
        )}
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            {goal == null ? "Definir meta de acertos" : "Ajustar meta"}
          </summary>
          <form
            className="mt-2 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = goalDraft ? Number(goalDraft) : null;
              setGoal(value);
              try {
                if (value == null) localStorage.removeItem("soe_accuracy_goal");
                else localStorage.setItem("soe_accuracy_goal", String(value));
              } catch {
                /* A meta continua disponível na sessão. */
              }
            }}
          >
            <label className="grid gap-1">
              Meta de acertos (%)
              <input
                className="soe-search"
                type="number"
                min={1}
                max={100}
                value={goalDraft}
                onChange={(e) => setGoalDraft(e.target.value)}
              />
            </label>
            <button className="min-h-10 rounded-lg bg-primary px-3 font-semibold text-primary-foreground">
              Salvar meta
            </button>
          </form>
        </details>
      </section>
      <section className="soe-card space-y-3 p-4" aria-label="Por disciplina">
        <h2 className="text-sm font-semibold">Por disciplina</h2>
        {rows.length ? (
          rows.map(({ name, resolved, accuracy, color }) => (
            <div key={name}>
              <div className="mb-1.5 flex justify-between gap-2 text-xs">
                <span>{name}</span>
                <span className="shrink-0 tabular-nums">
                  {accuracy}%{" "}
                  <span className="text-muted-foreground">
                    · {resolved} questões
                  </span>
                </span>
              </div>
              <progress
                className="soe-stat-progress"
                value={accuracy}
                max={100}
                aria-label={`Taxa de acertos em ${name}`}
                style={{ color: color || "var(--primary)" }}
              />
            </div>
          ))
        ) : (
          <p className="text-xs text-muted-foreground">
            O desempenho por disciplina aparece conforme você responde.
          </p>
        )}
      </section>
    </div>
  );
}
