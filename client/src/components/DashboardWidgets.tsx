import { trpc } from "@/lib/trpc";
import { useState } from "react";
import { Target, CheckCircle2, Clock, ArrowRight, Edit2 } from "lucide-react";
import { Link } from "wouter";
import { format } from "date-fns";
import {
  DEFAULT_DAILY_REVIEW_CAP,
  examPriorityFromSettings,
  prioritizeReviews,
} from "@shared/reviewQueue";
import { localDayFrom } from "@shared/localDay";

export function DailyGoalWidget() {
  const todayQuery = trpc.dashboard.getTodayMinutes.useQuery();
  const todayData = todayQuery.data;
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  const utils = trpc.useUtils();
  const updateSettings = trpc.auth.updateSettings.useMutation({
    onSuccess: () => {
      utils.dashboard.getStats.invalidate();
    },
  });

  const [editing, setEditing] = useState(false);
  const [goalInput, setGoalInput] = useState("");

  const todayMinutes = todayData?.minutes ?? 0;
  const goalMinutes = (stats as any)?.settings?.dailyGoalMinutes ?? 240; // default 4h
  const progress = Math.min(
    100,
    Math.round((todayMinutes / goalMinutes) * 100),
  );
  const done = todayData !== undefined && todayMinutes >= goalMinutes;

  const formatMin = (m: number) => {
    const h = Math.floor(m / 60);
    const min = m % 60;
    return h > 0 ? `${h}h${min > 0 ? ` ${min}min` : ""}` : `${min}min`;
  };

  const handleSaveGoal = async () => {
    const val = parseInt(goalInput);
    if (isNaN(val) || val < 1) return;
    await updateSettings.mutateAsync({ dailyGoalMinutes: val });
    setEditing(false);
  };

  return (
    <div
      className="rounded-lg p-4 space-y-3 h-full flex flex-col justify-center bg-card border border-border"
      style={{
        border: done
          ? "1px solid color-mix(in srgb, var(--accent-green) 40%, var(--border))"
          : "1px solid var(--border)",
      }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Target
            className="h-3.5 w-3.5"
            style={{ color: done ? "var(--accent-green)" : "var(--primary)" }}
          />
          <span className="font-bold text-[10px] uppercase tracking-wider text-muted-foreground opacity-60">
            Meta Diária
          </span>
          {done && (
            <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-500 font-bold uppercase">
              Atingida
            </span>
          )}
        </div>
        <button
          onClick={() => {
            setGoalInput(String(goalMinutes));
            setEditing((e) => !e);
          }}
          className="p-1 rounded-md transition-all hover:bg-secondary text-muted-foreground opacity-40 hover:opacity-100"
        >
          <Edit2 className="h-3 w-3" />
        </button>
      </div>

      {editing ? (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            type="number"
            min={1}
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSaveGoal()}
            placeholder="Minutos"
            className="flex-1 px-3 py-1.5 rounded-md text-xs outline-none bg-secondary border border-border text-foreground"
          />
          <button
            onClick={handleSaveGoal}
            className="px-3 py-1.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-primary text-primary-foreground"
          >
            Salvar
          </button>
        </div>
      ) : todayQuery.isError && !todayData ? (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => void todayQuery.refetch()}
        >
          Não foi possível carregar o tempo. Tentar de novo
        </button>
      ) : todayQuery.isLoading ? (
        <p role="status" className="text-xs">
          Carregando o tempo de hoje…
        </p>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-foreground">
              {formatMin(todayMinutes)}
            </span>
            <span className="text-[10px] font-bold text-muted-foreground opacity-30">
              / {formatMin(goalMinutes)}
            </span>
          </div>
          <div className="space-y-1.5">
            <div className="h-1 rounded-full bg-secondary overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{
                  width: `${progress}%`,
                  background: done ? "var(--accent-green)" : "var(--primary)",
                }}
              />
            </div>
            <p className="text-[9px] font-semibold text-muted-foreground opacity-60">
              {done
                ? `Objetivo alcançado (+${formatMin(todayMinutes - goalMinutes)})`
                : `Faltam ${formatMin(goalMinutes - todayMinutes)} para concluir`}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export function TodayRevisions() {
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  // Mesma leitura da tela de Revisões: lista completa, sem filtro. As
  // concluídas com `recallRating` são a retenção medida (F3) e o histórico
  // do tipo de conhecimento (F1); só as vencidas, a dose nunca ajustava
  // aqui. `prioritizeReviews` separa vencidas/concluídas/futuras sozinho.
  const { data: revisions } = trpc.revision.list.useQuery();

  const topicMap = new Map<
    number,
    { name: string; disciplineName: string; disciplineColor: string }
  >();
  for (const d of stats?.disciplineStats ?? []) {
    for (const t of d.topics ?? []) {
      topicMap.set(t.id, {
        name: t.name,
        disciplineName: d.name,
        disciplineColor: d.color,
      });
    }
  }

  // Item 1 (v6.9.4): mesma fila priorizada da tela de Revisões — top N do dia,
  // o resto só conta em "em espera". Nada é apagado.
  const capSetting = Number((stats as any)?.settings?.dailyReviewCap);
  const cap = Number.isFinite(capSetting)
    ? capSetting
    : DEFAULT_DAILY_REVIEW_CAP;
  // Nome real de tópico/disciplina (já vem no stats): sem ele o tipo de
  // conhecimento (F1/F4) caía sempre em factual e a lane da sessão era um
  // id, divergindo da fila da tela de Revisões.
  const trackedTopics = (stats?.disciplineStats ?? []).flatMap(
    (discipline: any) =>
      (discipline.topics ?? []).map((topic: any) => ({
        id: topic.id,
        disciplineId: discipline.disciplineId ?? discipline.id,
        name: topic.name,
        performance: topic.performance,
      })),
  );
  // Peso real da disciplina (vem no disciplineStats): fixo em 1, a fila do
  // widget ordenava diferente da tela de Revisões para o mesmo aluno.
  const trackedDisciplines = (stats?.disciplineStats ?? []).map(
    (discipline: any) => ({
      id: discipline.disciplineId ?? discipline.id,
      name: discipline.name,
      weight: discipline.weight,
    }),
  );
  // Mesma prioridade de prova da tela de Revisões: proximidade da prova e
  // peso no edital do concurso ativo, do mesmo helper compartilhado.
  const examPriority = examPriorityFromSettings((stats as any)?.settings);

  // Igual Revisões: tópico já revisado hoje sai da fila do dia (segue em
  // espera) — com a lista completa dá para saber, sem esconder nada.
  const todayKey = format(new Date(), "yyyy-MM-dd");
  const topicsDoneToday = new Set<number>();
  for (const revision of (revisions ?? []) as any[]) {
    if (!revision?.completed) continue;
    if (localDayFrom(revision.completedAt) === todayKey) {
      topicsDoneToday.add(revision.topicId);
    }
  }

  const queue = prioritizeReviews(
    (revisions ?? []) as any,
    trackedTopics as any,
    trackedDisciplines as any,
    new Date(),
    cap,
    {
      topicsDoneToday,
      daysUntilExam: examPriority.daysUntilExam,
      editalWeightByTopic: examPriority.editalWeightByTopic,
    },
  );

  const todayRevisions = queue.queue
    .map((item) => item.revision)
    .filter((r) => topicMap.has(r.topicId))
    .map((r) => {
      const info = topicMap.get(r.topicId)!;
      return {
        id: r.id,
        name: info.name,
        disciplineName: info.disciplineName,
        disciplineColor: info.disciplineColor,
      };
    });
  const waitingCount = queue.waiting.length;

  if (todayRevisions.length === 0) return null;

  return (
    <div
      className="rounded-lg p-4 space-y-4 bg-card border border-border"
      style={{
        background:
          "color-mix(in srgb, var(--accent-amber) 4%, var(--card-bg))",
        border:
          "1px solid color-mix(in srgb, var(--accent-amber) 20%, var(--border))",
      }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CheckCircle2 size={14} className="text-[var(--accent-amber)]" />
          <span className="font-bold text-[10px] uppercase tracking-wider text-muted-foreground opacity-60">
            Revisar Hoje
          </span>
          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-700 text-white">
            {todayRevisions.length}
          </span>
        </div>
        <Link
          href="/revisions"
          className="text-[9px] font-bold uppercase tracking-wider text-[var(--accent-amber)] hover:opacity-70 transition-opacity flex items-center gap-1"
        >
          Ver todas <ArrowRight size={10} />
        </Link>
      </div>
      <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
        {todayRevisions.slice(0, 5).map((t: any) => (
          <div
            key={t.id}
            className="flex items-center gap-3 px-3 py-2 rounded-md bg-secondary/30 border border-border/50"
          >
            <div
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: t.disciplineColor }}
            />
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold text-foreground truncate">
                {t.name}
              </p>
              <p className="text-[9px] font-medium text-muted-foreground opacity-60 truncate">
                {t.disciplineName}
              </p>
            </div>
            <Clock size={10} className="text-[var(--accent-amber)]" />
          </div>
        ))}
        {(waitingCount > 0 || todayRevisions.length > 5) && (
          <p className="text-[9px] text-center font-bold text-muted-foreground opacity-40 pt-1">
            {waitingCount > 0 ? `EM ESPERA (${waitingCount}) · ` : ""}
            {todayRevisions.length > 5
              ? `+ ${todayRevisions.length - 5} OUTROS TEMAS`
              : "VER FILA COMPLETA"}
          </p>
        )}
      </div>
    </div>
  );
}
