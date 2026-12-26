import { AttemptEvolution } from "@/components/AttemptEvolution";
import { useState } from "react";
import { motion } from "framer-motion";
import { BarChart3, PieChart, FlaskConical, CalendarDays } from "lucide-react";
import StatisticsContent from "./Statistics";
import TopicStatsContent from "./TopicStats";
import SOEAnalytics from "./SOEAnalytics";

import { useAppearanceLayout } from "@/contexts/ThemeContext";
import { ModernOverview } from "@/components/statistics/ModernOverview";
import { trpc } from "@/lib/trpc";
import { QueryError, QueryLoading } from "@/components/QueryState";
import type { QuestionAttempt } from "@shared/types";

function Overview({ days }: { days: number }) {
  const stats = trpc.dashboard.getStats.useQuery();
  if (stats.isLoading) return <QueryLoading label="Carregando estatísticas…" />;
  if (stats.isError && !stats.data)
    return (
      <QueryError
        message="Não foi possível carregar as estatísticas."
        onRetry={() => void stats.refetch()}
      />
    );
  const attempts = stats.data?.settings?.questionAttempts;
  return (
    <ModernOverview
      days={days}
      attempts={Array.isArray(attempts) ? (attempts as QuestionAttempt[]) : []}
      disciplines={stats.data?.disciplineStats ?? []}
    />
  );
}

type Tab = "overview" | "topics" | "analytics";

export default function StatisticsPage() {
  const modern = useAppearanceLayout() !== "previous";
  const [days, setDays] = useState(7);
  const hash = window.location.hash.replace("#", "") as Tab;
  const [tab, setTab] = useState<Tab>(
    hash === "topics"
      ? "topics"
      : hash === "analytics"
        ? "analytics"
        : "overview",
  );

  const TABS = [
    { id: "overview" as Tab, label: "Visão Geral", icon: BarChart3 },
    { id: "topics" as Tab, label: "Por Tema", icon: PieChart },
    { id: "analytics" as Tab, label: "Análise", icon: FlaskConical },
  ];

  return (
    <div
      className={
        modern ? "mx-auto max-w-[1160px] space-y-3 pb-10" : "space-y-8"
      }
    >
      {modern && (
        <header className="flex flex-wrap items-center justify-between gap-2 py-2">
          <h1 className="apple-title">Estatísticas</h1>
          {tab === "overview" && (
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-sm">
              <CalendarDays size={15} aria-hidden />
              <select
                aria-label="Período das estatísticas"
                className="bg-card text-foreground"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                <option value={7}>7 dias</option>
                <option value={30}>30 dias</option>
                <option value={90}>90 dias</option>
              </select>
            </label>
          )}
        </header>
      )}

      <div
        className="soe-stat-tabs flex border-b border-border w-full overflow-x-auto no-scrollbar gap-8"
        role="group"
        aria-label="Visões de Estatísticas"
      >
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              aria-pressed={active}
              onClick={() => setTab(t.id)}
              className={`pb-4 flex items-center gap-2 transition-all relative outline-none ${
                active
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon
                aria-hidden
                className={modern ? "hidden md:block h-4 w-4" : "h-4 w-4"}
              />
              <span
                className={
                  modern
                    ? "whitespace-nowrap text-xs font-medium"
                    : "text-[11px] font-bold uppercase tracking-wider whitespace-nowrap"
                }
              >
                {t.label}
              </span>
              {active && (
                <motion.div
                  layoutId="activeTab"
                  className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary"
                />
              )}
            </button>
          );
        })}
      </div>

      {tab === "overview" &&
        (modern ? (
          <>
            <Overview days={days} />
            <details className="soe-card p-4">
              <summary className="cursor-pointer text-sm font-semibold">
                Relatórios e ferramentas
              </summary>
              <div className="pt-4">
                <><AttemptEvolution /><StatisticsContent /></>
              </div>
            </details>
          </>
        ) : (
          <><AttemptEvolution /><StatisticsContent /></>
        ))}
      {tab === "topics" && <TopicStatsContent />}
      {tab === "analytics" && <SOEAnalytics />}
    </div>
  );
}
