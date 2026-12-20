import { useMemo } from "react";
import {
  format,
  subDays,
  startOfToday,
  eachDayOfInterval,
  isSameDay,
} from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface SessionLog {
  date: string;
  durationMin: number;
  accuracy: number;
}

export interface StudyStreakView {
  current?: number;
  displayStreak?: number;
  totalActiveDays?: number;
  activeDaysLast7?: number;
  weeklyGoalDays?: number;
  canRepairToday?: boolean;
  message?: string;
}

interface StudyHeatmapProps {
  logs?: SessionLog[];
  compact?: boolean;
  showStreakCard?: boolean;
  streak?: StudyStreakView | null;
}

export function StudyHeatmap({
  logs = [],
  compact,
  showStreakCard,
  streak,
}: StudyHeatmapProps) {
  const days = useMemo(() => {
    const end = startOfToday();
    const start = subDays(end, 18 * 7 - 1); // 18 weeks
    const interval = eachDayOfInterval({ start, end });

    const logMap: Record<string, { minutes: number; count: number }> = {};
    logs.forEach((l) => {
      if (!l?.date) return;
      const mins = Number((l as any).minutes ?? l.durationMin ?? 0) || 0;
      const cnt = Number((l as any).count ?? 0) || (mins > 0 ? 1 : 0);
      const entry = logMap[l.date] ?? { minutes: 0, count: 0 };
      entry.minutes += mins;
      entry.count += cnt;
      logMap[l.date] = entry;
    });

    return interval.map((date) => {
      const dateStr = format(date, "yyyy-MM-dd");
      const { minutes: duration, count } = logMap[dateStr] ?? {
        minutes: 0,
        count: 0,
      };
      let level = 0;
      if (duration > 0) {
        if (duration < 60) level = 1;
        else if (duration < 180) level = 2;
        else if (duration < 300) level = 3;
        else level = 4;
      } else if (count > 0) {
        // Dias sem minutos medidos (ex.: revisões concluídas no Browser):
        // a intensidade passa a refletir o volume de atividades.
        if (count === 1) level = 1;
        else if (count <= 3) level = 2;
        else if (count <= 7) level = 3;
        else level = 4;
      }

      return {
        date,
        dateStr,
        duration,
        count,
        level,
      };
    });
  }, [logs]);

  const levelColors = [
    "var(--stat-bg)", // 0
    "color-mix(in srgb, var(--primary) 25%, var(--stat-bg))", // 1
    "color-mix(in srgb, var(--primary) 50%, var(--stat-bg))", // 2
    "color-mix(in srgb, var(--primary) 75%, var(--stat-bg))", // 3
    "var(--primary)", // 4
  ];

  const displayStreak = streak?.displayStreak ?? streak?.current ?? null;
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-2">
        {showStreakCard && streak && displayStreak !== null && (
          <div
            data-testid="study-streak-card"
            className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-md border border-border/50 bg-secondary/30 px-3 py-2"
          >
            <span className="text-sm font-bold text-foreground">
              {displayStreak} {displayStreak === 1 ? "dia" : "dias"} de
              sequência
              {streak.canRepairToday ? " (reparável hoje)" : ""}
            </span>
            {typeof streak.activeDaysLast7 === "number" && (
              <span className="text-[11px] font-medium text-muted-foreground">
                {streak.activeDaysLast7} de {streak.weeklyGoalDays ?? 5} dias
                da meta semanal
              </span>
            )}
            {typeof streak.totalActiveDays === "number" && (
              <span className="text-[11px] font-medium text-muted-foreground">
                {streak.totalActiveDays}{" "}
                {streak.totalActiveDays === 1 ? "dia" : "dias"} no total
                acumulado
              </span>
            )}
            {streak.message && (
              <span className="w-full text-[11px] leading-relaxed text-muted-foreground">
                {streak.message}
              </span>
            )}
          </div>
        )}
        <div className="flex justify-between items-center mb-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground opacity-60">
            Consistência (18 semanas)
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-[9px] font-bold uppercase opacity-30 tracking-tighter">
              Menos
            </span>
            {levelColors.map((c, i) => (
              <div
                key={i}
                className="w-2.5 h-2.5 rounded-sm border border-border/50"
                style={{ background: c }}
              />
            ))}
            <span className="text-[9px] font-bold uppercase opacity-30 tracking-tighter">
              Mais
            </span>
          </div>
        </div>

        <div className="grid grid-flow-col grid-rows-7 gap-1.5 overflow-x-auto pb-2 scrollbar-hide">
          {days.map((d, i) => (
            <Tooltip key={d.dateStr}>
              <TooltipTrigger asChild>
                <div
                  className="w-3.5 h-3.5 rounded-[3px] transition-all hover:scale-125 cursor-help"
                  style={{
                    background: levelColors[d.level],
                    border:
                      d.level === 0 ? "1px solid var(--card-border)" : "none",
                  }}
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="text-[10px] py-1 px-2">
                <p className="font-bold">
                  {format(d.date, "dd 'de' MMMM", { locale: ptBR })}
                </p>
                <p>
                  {d.duration === 0 && d.count === 0
                    ? "Nenhum estudo"
                    : d.duration === 0
                      ? `${d.count} ${d.count === 1 ? "atividade" : "atividades"}`
                      : `${d.duration} minutos de estudo`}
                </p>
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>
    </TooltipProvider>
  );
}
