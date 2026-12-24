import { StudyResume } from "@/components/home/StudyResume";
import { useEffect, useMemo, useState } from "react";
import { RetentionCard } from "@/components/apple/RetentionCard";
import { formatDateForDb } from "@shared/scheduling";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { openBrowser } from "@/lib/openBrowser";
import {
  Card,
  EmptyState,
  GroupedList,
  ListRow,
  MetricRow,
  PageTitle,
  Pill,
  ProgressBar,
  SectionLabel,
  StatTile,
} from "@/components/apple";
import { Button } from "@/components/ui/button";
import { QueryError, QueryLoading } from "@/components/QueryState";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useExams } from "@/hooks/useDashboard";
import { toast } from "sonner";
import {
  ArrowRight,
  Brain,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  ClipboardX,
  Clock,
  Flame,
  Globe,
  Layers,
  Play,
  Sparkles,
  Star,
  Target,
  TrendingUp,
} from "lucide-react";

function Bar({
  value,
  color = "var(--primary)",
}: {
  value: number;
  color?: string;
}) {
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
      <div
        className="h-full rounded-full transition-all"
        style={{
          width: `${Math.min(100, Math.max(0, value))}%`,
          background: color,
        }}
      />
    </div>
  );
}

export function HomeV2() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const statsQuery = trpc.dashboard.getStats.useQuery();
  const { data: stats } = statsQuery;
  const { data: me } = trpc.auth.me.useQuery();
  const examState = useExams();
  const [examsOpen, setExamsOpen] = useState(false);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<any>(() => {
    try {
      return JSON.parse(
        localStorage.getItem("soe_last_session_receipt") || "null",
      );
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const refresh = () => {
      try {
        setLastReceipt(
          JSON.parse(
            localStorage.getItem("soe_last_session_receipt") || "null",
          ),
        );
      } catch {}
    };
    window.addEventListener("soe-guided-finished", refresh);
    return () => window.removeEventListener("soe-guided-finished", refresh);
  }, []);
  const missionQuery = trpc.mentor.currentMission.useQuery();
  const opportunity = missionQuery.data;
  const reactOpportunity = trpc.mentor.reactOpportunity.useMutation();
  const startOpportunity = async () => {
    if (!opportunity || reactOpportunity.isPending) return;
    try {
      const result = await reactOpportunity.mutateAsync({
        opportunityId: opportunity.id,
        reaction: "accepted",
      });
      if (result.opportunity?.prepared.route)
        navigate(result.opportunity.prepared.route);
      else toast.error("A sugestão perdeu a validade ou o material mudou.");
      void missionQuery.refetch();
      void utils.mentor.threadMessages.invalidate();
    } catch {
      toast.error("Não consegui abrir a sugestão agora.");
    }
  };
  const overviewQuery = trpc.study.overview.useQuery({
    minutes: Number((stats?.settings as any)?.dailyGoalMinutes) || 240,
  });
  const { data: overview } = overviewQuery;
  const { data: weekly } = trpc.study.weeklyReview.useQuery();
  const { data: pushTokenData } = trpc.import.getICalUrl.useQuery();
  const updateSettings = trpc.v10.updateV10Settings.useMutation({
    onSuccess: () => utils.dashboard.getStats.invalidate(),
    onError: (error) => toast.error(error.message),
  });

  const settings = (stats?.settings || {}) as any;
  const isFocus = (settings.uiMode ?? "focused") !== "complete";
  const baseIds: number[] = Array.isArray(settings.baseDisciplineIds)
    ? settings.baseDisciplineIds
    : [];
  const focusBlock = overview?.plan?.blocks?.[0];
  const coverage = overview?.coverage;
  const base = overview?.base;
  const calibration = overview?.calibration;


  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
  const dateLabel = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  const sortedExams = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return (examState.exams || [])
      .filter((item) => item.date)
      .map((item) => ({
        ...item,
        days: Math.ceil(
          (new Date(`${item.date}T00:00:00`).getTime() - today.getTime()) /
            86400000,
        ),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [examState.exams]);
  const exam =
    sortedExams.find((item) => item.id === selectedExamId) ||
    sortedExams.find((item) => item.days >= 0) ||
    sortedExams[0];

  const week = useMemo(() => {
    const log = (settings.studySessionLog || []) as Array<{
      date: string;
      durationMin?: number;
    }>;
    const byDate = new Map<string, number>();
    for (const session of log) {
      if (!session.date) continue;
      byDate.set(
        session.date,
        (byDate.get(session.date) || 0) + (Number(session.durationMin) || 0),
      );
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(today);
      date.setDate(today.getDate() - (6 - index));
      const iso = formatDateForDb(date);
      const minutes = byDate.get(iso) || 0;
      return {
        iso,
        label: new Intl.DateTimeFormat("pt-BR", { weekday: "short" })
          .format(date)
          .replace(".", ""),
        day: date.getDate(),
        minutes,
        today: index === 6,
      };
    });
  }, [settings.studySessionLog]);

  const disciplines = ((stats?.disciplineStats || []) as any[])
    .slice()
    .sort((a, b) => {
      const aBase = baseIds.includes(a.disciplineId) ? 0 : 1;
      const bBase = baseIds.includes(b.disciplineId) ? 0 : 1;
      return aBase - bBase;
    });
  const baseSubjects = disciplines.slice(0, 6);

  const toggleBase = (disciplineId: number) => {
    const next = baseIds.includes(disciplineId)
      ? baseIds.filter((id) => id !== disciplineId)
      : [...baseIds, disciplineId];
    updateSettings.mutate({ baseDisciplineIds: next });
  };

  const startGuided = () => {
    if (!focusBlock) {
      navigate("/plan");
      return;
    }
    if (focusBlock.kind === "mapear") {
      navigate("/edital");
      return;
    }
    sessionStorage.setItem("soe_guided_block", JSON.stringify(focusBlock));
    navigate("/guided");
  };

  const startMission = opportunity ? () => void startOpportunity() : startGuided;
  const missionMinutes = opportunity ? opportunity.minutes : focusBlock?.minutes;
  const missionDiscipline = opportunity ? opportunity.disciplineName : focusBlock?.disciplineName;
  const missionLabel = opportunity ? "Sugestão do Mentor" : "Próxima missão";
  const explain = () => {
    const title = focusBlock?.title || "meu próximo passo";
    sessionStorage.setItem(
      "soe_mentor_prefill",
      `Me explique o tema "${title}" e por que ele é prioridade agora. Quais são as pegadinhas da banca e o que devo estudar primeiro?`,
    );
    navigate("/mentor");
  };

  const title = opportunity
    ? opportunity.title
    : focusBlock?.title || "Defina sua próxima missão";
  const subtitle =
    opportunity?.reason ||
    focusBlock?.reason ||
    "Ainda não há um bloco de estudo preparado. Abra o plano para definir o próximo passo.";
  const editalPct = coverage?.weightedCoveragePct ?? 0;
  const basePct = base?.coveragePct ?? 0;
  const readiness = coverage?.studiedRows ? `${coverage.readiness}%` : "—";
  const todayMinutes = week[6]?.minutes || 0;
  const goalMinutes = Number(settings.dailyGoalMinutes) || 240;
  const weeklyGoalMinutes = goalMinutes * (Number(settings.studyStreak?.weeklyGoalDays) || 5);
  const pending = stats?.pendingRevisions || 0;
  const totalQuestions = ((stats?.disciplineStats || []) as any[]).reduce(
    (sum, discipline) => sum + (discipline.performance?.questionsResolved || 0),
    stats?.bankOutsideTopics?.questionsResolved ?? 0,
  );
  const totalCorrect = ((stats?.disciplineStats || []) as any[]).reduce(
    (sum, discipline) => sum + (discipline.performance?.correctCount || 0),
    stats?.bankOutsideTopics?.correctCount ?? 0,
  );
  const questionSummary = `${totalCorrect} ${totalCorrect === 1 ? "acerto" : "acertos"} em ${totalQuestions} ${totalQuestions === 1 ? "questão" : "questões"}`;
  const overallAccuracy =
    totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0;
  const accuracyLabel = totalQuestions > 0 ? `${overallAccuracy}%` : "—";

  if (
    (statsQuery.isLoading && !stats) ||
    (overviewQuery.isLoading && !overview)
  ) {
    return <QueryLoading label="Carregando seu dia..." />;
  }
  if ((statsQuery.isError && !stats) || (overviewQuery.isError && !overview)) {
    return (
      <QueryError
        message="Não foi possível carregar a tela Hoje."
        onRetry={() => {
          void statsQuery.refetch();
          void overviewQuery.refetch();
        }}
      />
    );
  }

  if (isFocus) {
    const todayBlocks = (overview?.plan?.blocks || []).slice(0, 3);
    const blocksDone = (overview?.plan?.blocks || []).filter(
      (block: any) => block?.completed === true,
    ).length;
    const weekMinutes = week.reduce((sum, day) => sum + day.minutes, 0);
    const w = weekly as any;
    const revisionsDone = Number(w?.revisionsCompleted ?? 0);
    const activeDays = week.filter((day) => day.minutes > 0).length;
    const timeLabel = `${Math.floor(weekMinutes / 60)}h${String(
      weekMinutes % 60,
    ).padStart(2, "0")}`;
    // Agenda sugerida: os blocos do plano não têm hora fixa, então o horário
    // é derivado do relógio no momento da leitura, encadeando a duração de
    // cada bloco. É sugestão de sequência, não um agendamento salvo.
    const suggestedSlots = (() => {
      const cursor = new Date();
      cursor.setMinutes(Math.ceil(cursor.getMinutes() / 5) * 5, 0, 0);
      return todayBlocks.map((block: any) => {
        const label = cursor.toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        });
        cursor.setTime(
          cursor.getTime() + (Number(block.minutes) || 25) * 60000,
        );
        return label;
      });
    })();

    const examLine = exam
      ? ` · ${exam.name} em ${Math.max(0, exam.days)} ${Math.max(0, exam.days) === 1 ? "dia" : "dias"}`
      : "";

    return (
      <div className="mx-auto w-full max-w-[1160px] space-y-5 pb-12">
        <PageTitle
          title={me?.name && me.name !== "Usuário Local" ? `${greeting}, ${me.name.split(" ")[0]}!` : "Hoje"}
          subtitle={`${dateLabel}${examLine}`}
          actions={
            <>
              <button
                type="button"
                onClick={() => navigate("/plan")}
                className="min-h-11 rounded-[10px] border border-border bg-card px-4 text-[12.5px] font-medium text-foreground transition-colors hover:bg-secondary/60"
              >
                Ver plano
              </button>
              <button
                type="button"
                onClick={startMission}
                className="flex min-h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                <Play size={14} /> Começar sessão
              </button>
            </>
          }
        />

        <StudyResume />
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_356px]">
          <div className="min-w-0 space-y-4">
            {weekly && (
              <Card className="p-3 lg:hidden">
                <div className="flex justify-between gap-2 text-xs">
                  <h2 className="font-semibold">Meta semanal</h2>
                  <span className="text-muted-foreground">
                    {Math.round((weekly.minutes ?? 0) / 60)}h de{" "}
                    {Math.round(weeklyGoalMinutes / 60)}h
                  </span>
                </div>
                <progress
                  className="soe-stat-progress mt-2"
                  aria-label="Progresso da meta semanal"
                  value={Math.min(weekly.minutes ?? 0, weeklyGoalMinutes)}
                  max={weeklyGoalMinutes}
                />
              </Card>
            )}
            <Card className="soe-mission p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <SectionLabel>
                    {missionLabel}
                  </SectionLabel>
                  <h2 className="mt-2 text-[19px] font-semibold leading-6 tracking-[-0.02em] text-foreground">
                    {title}
                  </h2>
                  <p className="mt-1 max-w-xl text-[12.5px] leading-5 text-muted-foreground">
                    {subtitle}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="apple-num text-[26px] font-semibold leading-8 text-foreground">
                    {readiness}
                  </p>
                  <p className="apple-label mt-0.5">Prontidão</p>
                </div>
              </div>

              <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                {missionMinutes && <Pill>{missionMinutes} min</Pill>}
                {missionDiscipline && <Pill>{missionDiscipline}</Pill>}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={reactOpportunity.isPending}
                  onClick={startMission}
                  className="flex min-h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <Play size={14} />{" "}
                  {opportunity || focusBlock ? "Começar" : "Montar plano"}
                </button>
                <button
                  type="button"
                  onClick={
                    opportunity
                      ? () => navigate(`/mentor?m=${opportunity.messageId}`)
                      : focusBlock
                        ? explain
                        : () => navigate("/edital")
                  }
                  className="text-[12.5px] font-medium text-primary hover:underline"
                >
                  {opportunity
                    ? "Ver recado"
                    : focusBlock
                      ? "Conversar com Mentor"
                      : "Configurar edital"}{" "}
                  ›
                </button>
              </div>

              <div className="mt-4 border-t border-border pt-3">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Ritmo do dia</span>
                  <span className="tabular-nums">
                    {Math.min(blocksDone, todayBlocks.length)} de{" "}
                    {todayBlocks.length} blocos
                  </span>
                </div>
                <ProgressBar
                  className="mt-2"
                  value={
                    (Math.min(blocksDone, todayBlocks.length) /
                      Math.max(todayBlocks.length, 1)) *
                    100
                  }
                />
              </div>
            </Card>

            <Card className="overflow-hidden">
              <div className="flex items-center justify-between px-4 pb-1.5 pt-3.5">
                <SectionLabel>Para hoje</SectionLabel>
                <button
                  type="button"
                  onClick={() => navigate("/calendar")}
                  className="text-[12px] font-medium text-primary hover:underline"
                >
                  Calendário
                </button>
              </div>
              {(overview?.plan?.overdueRevisions || 0) > 30 && (
                <div className="mx-4 mb-2 rounded-[10px] border border-amber-500/25 bg-amber-500/10 px-3 py-2">
                  <p className="text-[11px] leading-snug text-[var(--accent-amber)]">
                    <b>{overview?.plan?.overdueRevisions}</b> revisões vencidas
                    acumuladas. Fila desse tamanho faz o plano começar sempre
                    por dívida — vale uma triagem.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate("/revisions")}
                    className="mt-1 inline-flex min-h-11 items-center text-[11px] font-medium text-[var(--accent-amber)] underline-offset-2 hover:underline"
                  >
                    Abrir revisões
                  </button>
                </div>
              )}
              {todayBlocks.length > 0 ? (
                <GroupedList>
                  {todayBlocks.map((block: any, index: number) => (
                    <ListRow
                      key={block.id}
                      icon={ClipboardList}
                      title={block.title}
                      subtitle={[
                        suggestedSlots[index],
                        `${block.minutes || 25} min`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      right={
                        index === 0 ? <Pill tone="warn">agora</Pill> : undefined
                      }
                      onClick={() => {
                        sessionStorage.setItem(
                          "soe_guided_block",
                          JSON.stringify(block),
                        );
                        navigate("/guided");
                      }}
                    />
                  ))}
                </GroupedList>
              ) : (
                <EmptyState
                  title="Nada agendado para hoje"
                  description="Abra o plano para montar o dia ou comece uma sessão livre."
                />
              )}
            </Card>

            <Card className="overflow-hidden">
              <div className="flex items-center justify-between px-4 pb-1 pt-3.5">
                <SectionLabel>Matérias</SectionLabel>
                <button
                  type="button"
                  onClick={() => navigate("/disciplines")}
                  className="text-[12px] font-medium text-primary hover:underline"
                >
                  Ver todas
                </button>
              </div>
              <div className="space-y-3 px-4 py-3">
                {baseSubjects.slice(0, 3).map((discipline: any) => {
                  const pct = Math.round(discipline.performance?.accuracy || 0);
                  return (
                    <div
                      key={discipline.disciplineId}
                      className="flex items-center gap-3"
                    >
                      <span className="w-32 truncate text-[12.5px] text-foreground">
                        {discipline.name}
                      </span>
                      <span className="flex-1">
                        <ProgressBar value={pct} />
                      </span>
                      <span className="w-9 text-right text-[11.5px] tabular-nums text-muted-foreground">
                        {pct}%
                      </span>
                    </div>
                  );
                })}
                {baseSubjects.length === 0 && (
                  <p className="py-2 text-[12px] text-muted-foreground">
                    Nenhuma matéria cadastrada.
                  </p>
                )}
              </div>
            </Card>

            <Card className="p-4 lg:hidden">
              <SectionLabel
                action={
                  <button
                    type="button"
                    onClick={() => navigate("/statistics")}
                    className="text-[12px] font-medium text-primary"
                  >
                    Ver tudo
                  </button>
                }
              >
                Resumo
              </SectionLabel>
              <div className="mt-3 grid grid-cols-3 text-center">
                <div>
                  <p className="apple-num text-[19px] font-semibold leading-6">
                    {activeDays}
                  </p>
                  <p className="text-[10.5px] text-muted-foreground">
                    dias de ritmo
                  </p>
                </div>
                <div className="border-x border-border">
                  <p className="apple-num text-[19px] font-semibold leading-6">
                    {accuracyLabel}
                  </p>
                  <p className="text-[10.5px] text-muted-foreground">acerto</p>
                </div>
                <div>
                  <p className="apple-num text-[19px] font-semibold leading-6">
                    {revisionsDone}
                  </p>
                  <p className="text-[10.5px] text-muted-foreground">
                    revisões
                  </p>
                </div>
              </div>
              {totalQuestions > 0 && (
                <p className="mt-3 text-center text-xs text-muted-foreground">{questionSummary}</p>
              )}
            </Card>
          </div>

          <aside className="hidden space-y-4 lg:block">
            <Card className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <SectionLabel>Seu estado</SectionLabel>
                  <p className="apple-num mt-1 text-[28px] font-semibold leading-8 text-foreground">
                    {accuracyLabel}
                  </p>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-muted-foreground">
                    {totalQuestions > 0
                      ? questionSummary
                      : "Sem questões registradas"}
                  </p>
                </div>
                <svg
                  width="58"
                  height="58"
                  viewBox="0 0 58 58"
                  className="shrink-0"
                >
                  <circle
                    cx="29"
                    cy="29"
                    r="24"
                    fill="none"
                    stroke="var(--border)"
                    strokeWidth="5"
                  />
                  <circle
                    cx="29"
                    cy="29"
                    r="24"
                    fill="none"
                    stroke="var(--primary)"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={`${(Math.min(100, overallAccuracy) / 100) * 150.8} 150.8`}
                    transform="rotate(-90 29 29)"
                  />
                </svg>
              </div>

              <div className="mt-3 divide-y divide-border border-t border-border">
                <MetricRow label="Rotina base" value={`${basePct}%`} />
                <MetricRow label="Edital" value={`${editalPct}%`} />
                <MetricRow label="Acerto geral" value={accuracyLabel} />
              </div>

              <div className="mt-3 grid grid-cols-7 gap-1">
                {week.map((day) => (
                  <div
                    key={day.iso}
                    className="rounded-[9px] py-1.5 text-center"
                    style={{
                      background: day.today
                        ? "var(--primary)"
                        : "var(--secondary)",
                      color: day.today
                        ? "var(--primary-foreground)"
                        : "var(--muted-foreground)",
                    }}
                  >
                    <span className="block text-[8.5px] font-semibold uppercase tracking-wide">
                      {day.label}
                    </span>
                    <span className="block text-[11.5px] font-semibold tabular-nums">
                      {day.day}
                    </span>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-4">
              <SectionLabel
                action={
                  <span className="text-[11px] text-muted-foreground">
                    {activeDays} de 7 dias
                  </span>
                }
              >
                Semana
              </SectionLabel>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <StatTile label="Questões" value={w?.answered ?? 0} />
                <StatTile label="Acertos" value={`${w?.accuracy ?? 0}%`} />
                <StatTile label="Tempo" value={timeLabel} />
                <StatTile label="Revisões" value={revisionsDone} />
              </div>
              <button
                type="button"
                onClick={() => navigate("/statistics")}
                className="mt-3 min-h-11 w-full rounded-[10px] border border-border bg-card text-[12.5px] font-medium text-foreground transition-colors hover:bg-secondary/60"
              >
                Ver estatísticas
              </button>
            </Card>
          </aside>
        </div>

        {/* v6.9.11 (C4/6): retenção medida, não atividade (modo focado). */}
        <RetentionCard />
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-10">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1
            className={
              isFocus
                ? "text-3xl font-semibold tracking-[-0.04em] text-foreground md:text-4xl"
                : "text-lg font-semibold tracking-tight"
            }
          >
            {isFocus
              ? "Hoje"
              : `${greeting}, ${me?.name?.split(" ")[0] || "Estudante"}`}
          </h1>
          <p className="mt-1 text-[11px] first-letter:uppercase text-muted-foreground md:text-xs">
            {isFocus
              ? `${greeting}, ${me?.name?.split(" ")[0] || "Estudante"} · ${dateLabel}`
              : dateLabel}
          </p>
        </div>
        <div className="hidden flex-wrap items-center gap-1.5 md:flex">
          <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-[9px] font-semibold text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-green)]" />
            Base <b className="text-foreground">{basePct}%</b>
          </span>
          <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-[9px] font-semibold text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-amber)]" />
            Edital <b className="text-foreground">{editalPct}%</b>
          </span>
          {exam && (
            <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-[9px] font-semibold text-muted-foreground">
              Prova em <b className="text-foreground">{exam.days}d</b>
            </span>
          )}
        </div>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[1fr_280px]">
        <section className="rounded-lg border border-[color-mix(in_srgb,var(--primary)_28%,var(--border))] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--primary)_7%,var(--card)),var(--card))] p-5">
          <div className="flex items-center gap-2 text-[9px] font-bold uppercase tracking-[0.14em] text-primary">
            <Sparkles size={13} /> {missionLabel}
          </div>
          <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
              <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-muted-foreground">
                {subtitle}
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {missionMinutes && <Pill>{missionMinutes} min</Pill>}
                {!opportunity && focusBlock?.lens && (
                  <span className="rounded border border-border bg-secondary/40 px-2 py-1 text-[9px] capitalize text-muted-foreground">
                    {focusBlock.lens === "base"
                      ? "rotina base"
                      : focusBlock.lens}
                  </span>
                )}
                {missionDiscipline && (
                  <span className="rounded border border-border bg-secondary/40 px-2 py-1 text-[9px] text-muted-foreground">
                    {missionDiscipline}
                  </span>
                )}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={reactOpportunity.isPending}
                  onClick={startMission}
                  className="min-h-11 text-[11px]"
                >
                  <Play size={12} className="mr-1.5" /> Começar sessão
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={opportunity ? () => navigate(`/mentor?m=${opportunity.messageId}`) : explain}
                  className="min-h-11 text-[11px]"
                >
                  <Sparkles size={12} className="mr-1.5" /> {opportunity ? "Ver recado" : "Me explicar"}
                </Button>
                <button
                  onClick={() => navigate("/plan")}
                  className="inline-flex min-h-11 items-center text-[11px] text-muted-foreground underline-offset-2 hover:underline"
                >
                  ver plano completo
                </button>
              </div>
            </div>
            <div className="flex flex-shrink-0 flex-col items-center rounded-lg border border-border bg-card/70 px-3 py-3">
              <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                Prontidão
              </span>
              <span className="mt-1 text-2xl font-semibold tabular-nums text-primary">
                {readiness}
              </span>
              <span className="text-[8px] uppercase tracking-wider text-muted-foreground">
                no edital
              </span>
            </div>
          </div>
        </section>

        <aside className="hidden rounded-lg border border-border bg-card p-4 md:block">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              Seu estado
            </span>
            <span className="text-[9px] text-muted-foreground">hoje</span>
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--primary)_30%,var(--border))] bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))] text-xs font-bold text-primary">
              {accuracyLabel}
            </div>
            <div>
              <p className="text-xs font-semibold">Desempenho geral</p>
              <p className="text-[9.5px] leading-snug text-muted-foreground">
                {totalQuestions > 0
                  ? questionSummary
                  : "Registre questões para medir seu desempenho."}
              </p>
            </div>
          </div>
          <div className="mt-3 space-y-2.5">
            <div>
              <div className="mb-1 flex justify-between text-[9.5px] text-muted-foreground">
                <span>Rotina base</span>
                <b className="text-foreground">{basePct}%</b>
              </div>
              <Bar value={basePct} />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[9.5px] text-muted-foreground">
                <span>Edital</span>
                <b className="text-foreground">{editalPct}%</b>
              </div>
              <Bar value={editalPct} color="var(--accent-blue, #60a5fa)" />
            </div>
            <div className="flex items-center justify-between text-[9px] text-muted-foreground">
              <span className="truncate">{exam?.name || "Concurso alvo"}</span>
              <b className="text-foreground">{editalPct}%</b>
            </div>
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                Esta semana
              </span>
              <span className="text-[9px] text-muted-foreground">
                {week.filter((day) => day.minutes > 0).length} de 7 dias
              </span>
            </div>
            <div className="mt-2 grid grid-cols-7 gap-1">
              {week.map((day) => (
                <div
                  key={day.iso}
                  className={`rounded border py-1 text-center ${
                    day.today
                      ? "border-[color-mix(in_srgb,var(--primary)_40%,var(--border))] bg-[color-mix(in_srgb,var(--primary)_8%,var(--card))]"
                      : "border-border bg-secondary/30"
                  }`}
                  title={`${day.minutes} min`}
                >
                  <span className="block text-[7px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {day.label}
                  </span>
                  <span className="block text-[10px] font-semibold">
                    {day.day}
                  </span>
                  <span
                    className="mx-auto mt-1 block h-0.5 w-3 rounded-full"
                    style={{
                      background:
                        day.minutes > 0 ? "var(--primary)" : "var(--border)",
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[8.5px] font-bold uppercase tracking-wider text-muted-foreground">
                Provas
              </span>
              <button
                onClick={() => setExamsOpen(true)}
                className="text-[9px] font-semibold text-primary hover:underline"
              >
                Gerenciar ({sortedExams.length})
              </button>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <select
                value={exam?.id || ""}
                onChange={(event) => setSelectedExamId(event.target.value)}
                className="min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-[11px] font-semibold text-foreground outline-none"
              >
                {sortedExams.length === 0 && (
                  <option value="">Adicionar prova</option>
                )}
                {sortedExams.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <span className="text-right">
                <span className="block text-xl font-semibold tabular-nums">
                  {exam?.days ?? "—"}
                </span>
                <span className="text-[8px] uppercase tracking-wider text-muted-foreground">
                  dias
                </span>
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[9px] text-muted-foreground">
                {exam
                  ? new Date(`${exam.date}T00:00:00`).toLocaleDateString(
                      "pt-BR",
                    )
                  : "nenhuma prova futura cadastrada"}
              </span>
              <button
                onClick={() =>
                  exam ? examState.openEdit(exam) : examState.openCreate()
                }
                className="text-[9px] font-semibold text-primary hover:underline"
              >
                {exam ? "Editar" : "Adicionar"}
              </button>
            </div>
          </div>
        </aside>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_280px]">
        <section className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              Roteiro de hoje
            </span>
            <span className="text-[9px] text-muted-foreground">
              {overview?.plan?.plannedMinutes || 0} min
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {[
              {
                label: "Treino Browser",
                icon: Globe,
                action: () => void openBrowser(pushTokenData?.token || ""),
              },
              {
                label: "Simulado 10q",
                icon: ClipboardX,
                action: () => navigate("/simulado-inteligente"),
              },
              { label: "Tirar dúvida", icon: Brain, action: explain },
              {
                label: "Revisar erros",
                icon: Target,
                action: () => navigate("/question-errors"),
              },
            ].map((item) => (
              <button
                key={item.label}
                onClick={item.action}
                className="flex items-center gap-2 rounded border border-border bg-secondary/30 px-2.5 py-2 text-left text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <item.icon size={12} /> {item.label}
              </button>
            ))}
          </div>
          <div className="mt-2 divide-y divide-border">
            {(overview?.plan?.blocks || [])
              .slice(0, 3)
              .map((block: any, index: number) => (
                <button
                  key={block.id}
                  onClick={() => {
                    sessionStorage.setItem(
                      "soe_guided_block",
                      JSON.stringify(block),
                    );
                    navigate("/guided");
                  }}
                  className="flex w-full items-center gap-3 py-2 text-left"
                >
                  <span
                    className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-[9px] font-bold ${
                      index === 0
                        ? "bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))] text-primary"
                        : "bg-secondary text-muted-foreground"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium">
                      {block.title}
                    </span>
                    <span className="block truncate text-[9px] text-muted-foreground">
                      {block.subtitle || block.reason}
                    </span>
                  </span>
                  {index === 0 && (
                    <span className="rounded border border-[color-mix(in_srgb,var(--primary)_25%,var(--border))] px-1.5 py-0.5 text-[7.5px] font-bold uppercase tracking-wider text-primary">
                      agora
                    </span>
                  )}
                  <span className="text-[9px] tabular-nums text-muted-foreground">
                    {block.minutes} min
                  </span>
                </button>
              ))}
            {!overview?.plan?.blocks?.length && (
              <p className="py-4 text-[11px] text-muted-foreground">
                Sem tarefas para hoje. Abra o plano para montar.
              </p>
            )}
          </div>
        </section>

        <section className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              Esta semana
            </span>
            <span className="text-[9px] text-muted-foreground">recibo</span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {[
              { label: "Questões", value: weekly?.answered ?? 0 },
              { label: "Acurácia", value: `${weekly?.accuracy ?? 0}%` },
              {
                label: "Tempo",
                value: `${Math.round((weekly?.minutes || 0) / 60)}h`,
              },
              { label: "Revisões", value: weekly?.revisionsCompleted ?? 0 },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded border border-border bg-secondary/20 px-2 py-1.5"
              >
                <span className="block text-[7.5px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {item.label}
                </span>
                <b className="text-[12px] font-semibold">{item.value}</b>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[9.5px] leading-relaxed text-muted-foreground">
            {weekly?.risks?.[0] || "Manteve a base. Continue no ritmo atual."}
          </p>
          <div className="mt-2 border-t border-border pt-2">
            <div className="flex items-center justify-between">
              <span className="text-[8.5px] font-bold uppercase tracking-wider text-muted-foreground">
                Calibração
              </span>
              <span className="text-[8.5px] text-muted-foreground">
                {calibration?.calibrated || 0} tentativas
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-[9px]">
              <span className="text-muted-foreground">
                Excesso de confiança
              </span>
              <b>{calibration?.overconfidence || 0}</b>
            </div>
          </div>
          {lastReceipt && (
            <div className="mt-2 border-t border-border pt-2">
              <div className="flex items-center justify-between">
                <span className="text-[8.5px] font-bold uppercase tracking-wider text-muted-foreground">
                  Último recibo
                </span>
                <span className="text-[8px] text-muted-foreground">
                  {new Date(lastReceipt.date).toLocaleDateString("pt-BR")}
                </span>
              </div>
              <p className="mt-1 text-[9.5px] text-foreground">
                {lastReceipt.questions} questões · {lastReceipt.minutes} min ·{" "}
                <b>{lastReceipt.accuracy}%</b>{" "}
                <span
                  className={
                    lastReceipt.delta >= 0
                      ? "text-[var(--accent-green)]"
                      : "text-[var(--accent-amber)]"
                  }
                >
                  ({lastReceipt.delta >= 0 ? "+" : ""}
                  {lastReceipt.delta}pp)
                </span>
              </p>
              <p className="mt-0.5 truncate text-[8.5px] text-muted-foreground">
                Próximo: {lastReceipt.nextBlock?.title || "plano recalculado"}
              </p>
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-3 lg:grid-cols-[1fr_280px]">
        <section className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              Matérias base
            </span>
            <button
              onClick={() => navigate("/profile#settings")}
              className="text-[9px] font-semibold text-primary hover:underline"
            >
              Gerenciar →
            </button>
          </div>
          <div className="mt-1 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {baseSubjects.map((discipline) => {
              const pct = Math.round(discipline.performance?.accuracy || 0);
              const isBase = baseIds.includes(discipline.disciplineId);
              return (
                <div
                  key={discipline.disciplineId}
                  className="flex items-center gap-2 border-b border-border py-2 last:border-b-0"
                >
                  <button
                    onClick={() => toggleBase(discipline.disciplineId)}
                    title={
                      isBase ? "Remover da rotina base" : "Marcar como base"
                    }
                    className={
                      isBase
                        ? "text-[var(--accent-amber)]"
                        : "text-muted-foreground/40"
                    }
                  >
                    <Star size={12} fill={isBase ? "currentColor" : "none"} />
                  </button>
                  <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium">
                    {discipline.name}
                  </span>
                  <span className="text-[9px] tabular-nums text-muted-foreground">
                    {pct}%
                  </span>
                  <span className="w-11">
                    <Bar
                      value={pct}
                      color={
                        pct >= 70
                          ? "var(--accent-green)"
                          : "var(--accent-amber)"
                      }
                    />
                  </span>
                </div>
              );
            })}
            {!baseSubjects.length && (
              <p className="py-3 text-[11px] text-muted-foreground">
                Cadastre disciplinas para começar.
              </p>
            )}
          </div>
        </section>

        <section className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              Mapa do edital
            </span>
            <button
              onClick={() => navigate("/edital")}
              className="text-[9px] font-semibold text-primary hover:underline"
            >
              Abrir →
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
            {(coverage?.disciplines || [])
              .slice(0, 4)
              .map((discipline: any, index: number) => (
                <div key={`${discipline.name}-${index}`}>
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[9.5px] font-medium">
                      {discipline.name}
                    </span>
                    <span className="text-[8px] tabular-nums text-muted-foreground">
                      {Math.round(discipline.weightedCoverage)}%
                    </span>
                  </div>
                  <div className="mt-1">
                    <Bar
                      value={discipline.weightedCoverage}
                      color={
                        discipline.weightedCoverage >= 70
                          ? "var(--accent-green)"
                          : "var(--accent-amber)"
                      }
                    />
                  </div>
                </div>
              ))}
          </div>
          <div className="mt-2 rounded border border-border bg-secondary/20 px-2 py-1.5 text-[8.5px] leading-relaxed text-muted-foreground">
            <b className="text-foreground">Onde você ganha mais nota:</b>{" "}
            concentre nas lacunas de maior peso.
          </div>
        </section>
      </div>

      {/* v6.9.11 (C4/6): retenção medida, não atividade. */}
      <RetentionCard />

      <Dialog open={examsOpen} onOpenChange={setExamsOpen}>
        <DialogContent className="rounded-lg border-border bg-card sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              Minhas provas
            </DialogTitle>
            <DialogDescription className="text-xs">
              Você pode manter quantas provas quiser. O Início mostra a que você
              escolher.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 space-y-1 overflow-y-auto py-2">
            {sortedExams.length === 0 ? (
              <p className="py-3 text-[11px] text-muted-foreground">
                Nenhuma prova cadastrada.
              </p>
            ) : (
              sortedExams.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded border border-border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-semibold">
                      {item.name}
                    </p>
                    <p className="text-[9px] text-muted-foreground">
                      {new Date(`${item.date}T00:00:00`).toLocaleDateString(
                        "pt-BR",
                      )}{" "}
                      · {item.days >= 0 ? `${item.days} dias` : "passada"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => examState.openEdit(item)}
                      className="text-[9px] font-semibold text-primary hover:underline"
                    >
                      Editar
                    </button>
                    <button
                      onClick={() => examState.handleRemove(item.id)}
                      className="text-[9px] font-semibold text-destructive hover:underline"
                    >
                      Excluir
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExamsOpen(false)}>
              Fechar
            </Button>
            <Button
              onClick={() => {
                setExamsOpen(false);
                examState.openCreate();
              }}
            >
              Adicionar prova
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={examState.dialogOpen}
        onOpenChange={examState.setDialogOpen}
      >
        <DialogContent className="rounded-lg border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              {examState.editingId ? "Editar prova" : "Adicionar prova"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Nome e data da prova. O Início usa isso para calcular os dias
              restantes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-3">
            <div className="space-y-1.5">
              <Label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Nome
              </Label>
              <Input
                value={examState.examNameInput}
                onChange={(event) =>
                  examState.setExamNameInput(event.target.value)
                }
                placeholder="Ex: TCE/MS — Auditor"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Data
                </Label>
                <Input
                  type="date"
                  value={examState.examDateInput}
                  onChange={(event) =>
                    examState.setExamDateInput(event.target.value)
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Meta (%)
                </Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={examState.examTargetInput}
                  onChange={(event) =>
                    examState.setExamTargetInput(event.target.value)
                  }
                />
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            {examState.editingId && (
              <Button
                variant="outline"
                className="text-destructive"
                onClick={() => examState.handleRemove(examState.editingId!)}
              >
                Excluir
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => examState.setDialogOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              onClick={examState.handleSave}
              disabled={examState.isSaving}
            >
              {examState.isSaving ? "Salvando..." : "Salvar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
