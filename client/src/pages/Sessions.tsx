import { Dialog, DialogTrigger, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ManualSessionForm } from "@/components/ManualSessionForm";
import { useAppearanceLayout } from "@/contexts/ThemeContext";
import { useIsMobile } from "@/hooks/useMobile";
import { useMemo, useState } from "react";
import { localDayISO } from "@shared/localDay";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Clock,
  ListChecks,
  Target,
} from "lucide-react";

type SessionRow = {
  date: string;
  hourStart: number;
  durationMin: number;
  accuracy: number;
  disciplineId?: number;
  startedAt?: string;
  endedAt?: string;
  topicId?: number;
  topicName?: string;
  blockId?: string;
  questions?: number;
  correct?: number;
  revisionCompleted?: boolean;
};

const WINDOW_DAYS = 7;

/** Data de início da sessão, local, ou null quando o registro é inválido. */
function sessionDate(session: SessionRow): Date | null {
  const raw = session.startedAt ? new Date(session.startedAt) : null;
  if (raw && !Number.isNaN(raw.getTime())) return raw;
  const fromDate =
    session.date && /^\d{4}-\d{2}-\d{2}$/.test(session.date)
      ? new Date(`${session.date}T00:00:00`)
      : null;
  return fromDate && !Number.isNaN(fromDate.getTime()) ? fromDate : null;
}

/** "2026-11-15" + 14 -> "15/11 · 14h" — sem depender de locale do ambiente. */
function formatWhen(session: SessionRow): string {
  const parsed = sessionDate(session);
  const day = parsed
    ? `${String(parsed.getDate()).padStart(2, "0")}/${String(parsed.getMonth() + 1).padStart(2, "0")}`
    : session.date;
  const hour = Number.isFinite(session.hourStart)
    ? `${String(session.hourStart).padStart(2, "0")}h`
    : "";
  return hour ? `${day} · ${hour}` : day;
}

function accuracyPct(accuracy: number): number {
  return Math.round(Math.max(0, Math.min(1, accuracy)) * 100);
}

export default function Sessions() {
  const [, navigate] = useLocation();
  const appearance = useAppearanceLayout();
  const mobile = useIsMobile();
  const showTable = appearance !== "previous" && !mobile;
  const [manualOpen, setManualOpen] = useState(false);
  const [range, setRange] = useState<{since: string; until: string} | null>(null);
  const [days, setDays] = useState(WINDOW_DAYS);
  const [search, setSearch] = useState("");
  const now = new Date();
  const from = new Date(now);
  from.setDate(from.getDate() - days + 1);
  const { data, isLoading, isError, refetch } = trpc.study.recentSessions.useQuery({
    limit: 500,
    since: range?.since || localDayISO(from),
    until: range?.until || localDayISO(now),
  });

  const sessions = useMemo<SessionRow[]>(
    () => (Array.isArray(data) ? (data as SessionRow[]) : []).filter(
      (session) => (session.topicName || "Sessão livre").toLocaleLowerCase("pt-BR")
        .includes(search.trim().toLocaleLowerCase("pt-BR")),
    ).sort((left, right) => right.date.localeCompare(left.date) || right.hourStart - left.hourStart),
    [data, search],
  );

  const summary = useMemo(() => {
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - (days - 1));

    const recent = sessions.filter((session) => {
      const parsed = sessionDate(session);
      if (range) return session.date >= range.since && session.date <= range.until;
      return parsed ? parsed.getTime() >= since.getTime() : false;
    });

    const withAccuracy = recent.filter(
      (session) =>
        typeof session.accuracy === "number" &&
        Number.isFinite(session.accuracy),
    );
    const questionSessions = recent.filter(
      (session) => Number(session.questions) > 0 && Number.isFinite(session.correct),
    );
    const answered = questionSessions.reduce((sum, session) => sum + (session.questions || 0), 0);
    const correct = questionSessions.reduce((sum, session) => sum + (session.correct || 0), 0);
    const accuracySum = withAccuracy.reduce((sum, session) => sum + session.accuracy, 0);

    return {
      count: recent.length,
      minutes: Math.round(
        recent.reduce((sum, session) => sum + (session.durationMin || 0), 0),
      ),
      accuracy: answered > 0
        ? Math.round((correct / answered) * 100)
        : withAccuracy.length
          ? Math.round((accuracySum / withAccuracy.length) * 100)
          : null,
      accuracySource: answered > 0 ? "por questão" : "média das sessões",
      questions: recent.reduce(
        (sum, session) => sum + (session.questions || 0),
        0,
      ),
    };
  }, [sessions, days, range]);

  const stats = [
    {
      label: "Sessões",
      value: String(summary.count),
      icon: CalendarDays,
      hint: range ? "período selecionado" : `últimos ${days} dias`,
    },
    {
      label: "Tempo total",
      value: summary.minutes < 60 ? `${summary.minutes} min` : `${Math.floor(summary.minutes / 60)}h${String(summary.minutes % 60).padStart(2, "0")}`,
      icon: Clock,
      hint: "tempo estudado",
    },
    {
      label: "Acurácia",
      value: summary.accuracy === null ? "—" : `${summary.accuracy}%`,
      icon: Target,
      hint: summary.accuracySource,
    },
    {
      label: "Questões",
      value: String(summary.questions),
      icon: ListChecks,
      hint: "respondidas",
    },
  ];

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 pb-20">
      <PageHeader
        eyebrow="Histórico"
        title="Sessões"
        description="O que você já executou, com tempo, acertos e revisão — mais recente primeiro."
        actions={
          <>
            <Dialog open={manualOpen} onOpenChange={setManualOpen}>
              <DialogTrigger asChild><Button className="modern-only">Registrar sessão</Button></DialogTrigger>
              <DialogContent>
                <DialogTitle>Registrar sessão</DialogTitle>
                <DialogDescription>Adicione uma sessão de estudo já realizada.</DialogDescription>
                <ManualSessionForm onSaved={() => { setManualOpen(false); void refetch(); }} />
              </DialogContent>
            </Dialog>
          <Button
            variant="outline"
            className="previous-only h-9 rounded-md bg-secondary/50 border-border text-[10px] font-bold uppercase tracking-wider"
            onClick={() => navigate("/plan")}
          >
            Abrir plano
            <ArrowRight size={13} className="ml-2 opacity-60" />
          </Button>
          </>
        }
      />

      <div className="modern-only soe-filterbar">
        <div className="flex gap-2" role="group" aria-label="Período das sessões">
          {[7, 30, 90].map((period) => (
            <Button key={period} type="button" variant={!range && days === period ? "default" : "outline"}
              aria-pressed={!range && days === period} onClick={() => { setDays(period); setRange(null); }}>
              {period} dias
            </Button>
          ))}
          <Dialog>
            <DialogTrigger asChild><Button variant={range ? "default" : "outline"}>Período</Button></DialogTrigger>
            <DialogContent>
              <DialogTitle>Período personalizado</DialogTitle>
              <DialogDescription>Escolha o primeiro e o último dia para consultar.</DialogDescription>
              <form className="grid gap-3" onSubmit={(event) => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                const since = String(values.get("since"));
                const until = String(values.get("until"));
                if (since <= until) { setRange({since, until}); }
              }}>
                <label>De <input className="soe-search" name="since" type="date" required defaultValue={range?.since ?? localDayISO(from)} max={localDayISO(now)}/></label>
                <label>Até <input className="soe-search" name="until" type="date" required defaultValue={range?.until ?? localDayISO(now)} max={localDayISO(now)}/></label>
                <Button type="submit">Aplicar período</Button>
                {range && <output className="text-xs text-muted-foreground">Período aplicado · {range.since.split("-").reverse().join("/")} a {range.until.split("-").reverse().join("/")}</output>}
              </form>
            </DialogContent>
          </Dialog>
        </div>
        <input className="soe-search" type="search" aria-label="Buscar sessões"
          placeholder="Buscar por tópico" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>

      <div className="soe-session-stat-strip grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="soe-card p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                {stat.label}
              </p>
              <stat.icon
                size={13}
                className="shrink-0 text-muted-foreground/60"
              />
            </div>
            <p className="mt-1 text-[19px] font-semibold leading-none tracking-tight text-foreground">
              {stat.value}
            </p>
            <p className="mt-1.5 text-[10px] text-muted-foreground">
              {stat.hint}
            </p>
          </div>
        ))}
      </div>

      <section className="space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            Últimas sessões
          </h2>
          {sessions.length > 0 && (
            <span className="text-[10px] text-muted-foreground/70">
              {sessions.length} registro{sessions.length === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="flex min-h-[160px] items-center justify-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : isError ? (
          <div className="soe-card p-5" role="alert">
            <p>Não foi possível carregar as sessões.</p>
            <Button variant="outline" onClick={() => void refetch()}>Tentar de novo</Button>
          </div>
        ) : sessions.length === 0 ? (
          <div className="soe-card p-6">
            <div className="flex flex-col items-start gap-3">
              <div className="rounded-md bg-primary/10 p-2 text-primary">
                <CalendarDays className="h-4 w-4" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {search.trim() ? "Nenhuma sessão corresponde à busca" : "Nenhuma sessão registrada ainda"}
                </p>
                <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                  A sessão guiada grava o histórico automaticamente quando você
                  encerra o bloco. Comece pelo plano: o tempo, os acertos e a
                  revisão aparecem aqui depois.
                </p>
              </div>
            </div>
          </div>
        ) : showTable ? (
          <div className="soe-card soe-session-table overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th scope="col">Tópico</th>
                  <th scope="col">Data e hora</th>
                  <th scope="col">Duração</th>
                  <th scope="col">Questões</th>
                  <th scope="col">Acurácia</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((session, index) => (
                  <tr key={session.startedAt ?? `${session.date}-${index}`}>
                    <td>
                      <div className="font-medium">{session.topicName || "Sessão livre"}</div>
                      {session.revisionCompleted && <span className="text-xs text-primary">Revisão concluída</span>}
                    </td>
                    <td>{formatWhen(session)}</td>
                    <td>{session.durationMin || 0} min</td>
                    <td>{Number(session.questions) > 0 && Number.isFinite(session.correct)
                      ? `${session.correct}/${session.questions} acertos`
                      : "—"}</td>
                    <td>{Number.isFinite(session.accuracy)
                      ? `${accuracyPct(session.accuracy)}%`
                      : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="soe-session-list space-y-2">
            {sessions.map((session, index) => {
              const pct = typeof session.accuracy === "number"
                ? accuracyPct(session.accuracy)
                : null;
              const hasQuestions =
                typeof session.questions === "number" &&
                typeof session.correct === "number";
              const firstOfDay = index === 0 || sessions[index - 1].date !== session.date;
              return (
                <li
                  key={`${session.date}-${session.hourStart}-${session.blockId ?? index}`}
                  className="soe-session-row"
                >
                  {firstOfDay && <p className="modern-only soe-session-day">
                    {sessionDate(session)?.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }) ?? session.date}
                  </p>}
                  <div className="soe-card soe-session-item p-4">
                  <div className="soe-session-details flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="modern-only soe-session-icon" aria-hidden><BookOpen size={16} /></span>
                      <div className="min-w-0">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        {formatWhen(session)}
                      </p>
                      <p className="mt-0.5 truncate text-sm font-medium text-foreground">
                        {session.topicName || "Sessão livre"}
                      </p>
                      </div>
                    </div>

                    <div className="soe-session-data flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                      {session.revisionCompleted && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/5 px-1.5 py-0.5 font-semibold uppercase tracking-wider text-primary">
                          <CheckCircle2 size={10} />
                          Revisão
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-md border border-border/60 px-1.5 py-0.5">
                        <Clock size={10} className="opacity-60" />
                        {session.durationMin || 0} min
                      </span>
                      {hasQuestions && (
                        <span className="rounded-md border border-border/60 px-1.5 py-0.5">
                          {session.correct}/{session.questions} acertos
                        </span>
                      )}
                      {pct !== null && <span
                        className={
                          pct >= 70
                            ? "rounded-md border border-border/60 px-1.5 py-0.5 font-semibold text-[var(--accent-green)]"
                            : pct >= 50
                              ? "rounded-md border border-border/60 px-1.5 py-0.5 font-semibold text-[var(--accent-amber)]"
                              : "rounded-md border border-border/60 px-1.5 py-0.5 font-semibold text-muted-foreground"
                        }
                      >
                        {pct}%
                      </span>}
                    </div>
                  </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
