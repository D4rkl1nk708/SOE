import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { QueryError, QueryLoading } from "@/components/QueryState";
import { PageShell } from "@/components/layout/PageShell";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useSpacingGuard } from "@/lib/useSpacingGuard";
import {
  EyeOff,
  CheckCircle2,
  Clock,
  AlertCircle,
  Eye,
  Settings2,
  CalendarClock,
  Brain,
  Star,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useMemo, useState, useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { RecallRatingDialog } from "@/components/RecallRatingDialog";
import { PreExamBanner } from "@/components/PreExamBanner";
import { SleepWarning } from "@/components/SleepWarning";
import { TeachYourselfMode } from "@/components/TeachYourselfMode";
import { REVISION_PAGE_SIZE, type RevisionPages } from "@shared/revisionScreen";
import { sanitizeRetentionTarget } from "@shared/scheduling";

const initialPages: RevisionPages = {
  scheduled: 0,
  overdue: 0,
  ignored: 0,
  completed: 0,
  queue: 0,
  waiting: 0,
};

// Rótulos da dose de revisão (F1/F4): o tipo e as atividades vêm prontos de
// prioritizeReviews; aqui é só apresentação.
const KNOWLEDGE_TYPE_LABEL: Record<string, string> = {
  factual: "factual",
  procedural: "procedural",
  transferencia: "transferência",
};
const REVIEW_ACTIVITY_LABEL: Record<string, string> = {
  recuperacao: "recuperação",
  questao_variada: "questão variada",
  explicacao_do_erro: "explicação do erro",
  questao_nova: "questão nova",
  discursiva: "discursiva",
};

function RecallStars({ rating }: { rating?: number }) {
  if (!rating) return null;
  const color =
    rating <= 2
      ? "var(--accent-red)"
      : rating === 3
        ? "#eab308"
        : "var(--accent-green)";
  return (
    <span
      title={`Dificuldade de evocação: ${rating}/5`}
      className="flex items-center gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className="h-3 w-3"
          style={{ fill: n <= rating ? color : "transparent", color }}
        />
      ))}
    </span>
  );
}

export default function Revisions() {
  const utils = trpc.useUtils();
  const search = useSearch();
  const [, navigate] = useLocation();
  // O card do Mentor abre `/revisions?topicId=<id>`. O parâmetro é só um
  // recorte de leitura: sem ele a tela é exatamente a de sempre.
  const requestedTopicId = useMemo(() => {
    const raw = new URLSearchParams(search).get("topicId");
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [search]);
  const requestedRevisions = useMemo(() => {
    const raw = new URLSearchParams(search).get("revisoes");
    return raw
      ?.split(",")
      .map(Number)
      .filter((id) => Number.isSafeInteger(id) && id > 0)
      .slice(0, 1000);
  }, [search]);
  // v6.9.11 (A1/4.2): entrar em /revisions reaplica o intervalo de 3 dias.
  useSpacingGuard(true);
  const [pages, setPages] = useState(initialPages);
  const revisionsQuery = trpc.study.revisionScreen.useQuery({
    topicId: requestedTopicId ?? undefined,
    revisionIds: requestedRevisions,
    pages,
  });
  const { data: screen } = revisionsQuery;
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  // Coalescer dívida antiga (6.10.25): prévia explícita, aplicar só no
  // clique, Desfazer pelo lote. Nada automático.
  const coalescePreview = trpc.study.coalesceReviewDebtPreview.useQuery();
  const [coalesceBatch, setCoalesceBatch] = useState<string | null>(null);
  const [coalesceConfirm, setCoalesceConfirm] = useState(false);
  const coalesceApply = trpc.study.coalesceReviewDebt.useMutation({
    onSuccess: (result) => {
      setCoalesceConfirm(false);
      if (result.batchId) setCoalesceBatch(result.batchId);
      toast.success(
        `${result.coalesced} revisões antigas arquivadas; um representante por tópico ficou na fila.`,
      );
      void invalidateStudyState(utils, "revision");
      void coalescePreview.refetch();
    },
    onError: () => toast.error("Não consegui coalescer a dívida antiga."),
  });
  const coalesceUndo = trpc.study.undoCoalesceReviewDebt.useMutation({
    onSuccess: (result) => {
      setCoalesceBatch(null);
      toast.success(`${result.restored} revisões restauradas.`);
      void invalidateStudyState(utils, "revision");
      void coalescePreview.refetch();
    },
    onError: () => toast.error("Não consegui desfazer."),
  });

  // Item 1 (v6.9.4): a fila mostra o top N e o resto fica em "Em espera".
  // Nada é apagado nem reagendado — a geração 25/50 não é tocada.
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [capInput, setCapInput] = useState("");
  const [retentionTarget, setRetentionTarget] = useState(0.9);
  const [recallDialog, setRecallDialog] = useState<{
    open: boolean;
    revisionId: number;
    topicName: string;
  } | null>(null);
  const [teachDialog, setTeachDialog] = useState<{
    open: boolean;
    topicName: string;
    disciplineName?: string;
  } | null>(null);

  const markCompleted = trpc.revision.markCompleted.useMutation({
    onMutate: async (vars) => {
      await utils.revision.list.cancel();
      const prevList = utils.revision.list.getData();
      if (prevList) {
        utils.revision.list.setData(undefined, (old) =>
          old
            ? old.map((r) =>
                r.id === vars.id ? { ...r, completed: vars.completed } : r,
              )
            : [],
        );
      }
      return { prevList, vars };
    },
    onError: (err, vars, ctx) => {
      if (ctx?.prevList) {
        utils.revision.list.setData(undefined, ctx.prevList);
      }
      toast.error("Erro ao atualizar status da revisão.");
    },
    onSuccess: (_, vars) => {
      // v6.9.8 (item 2.1): conjunto completo de caches, sempre pelo helper.
      void invalidateStudyState(utils, "revision");
      if (vars.completed) {
        const rev =
          screen &&
          Object.values({ ...screen.groups, ...screen.queue })
            .flatMap((rows) => (Array.isArray(rows) ? rows : []))
            .find((r) => r.id === vars.id);
        if (rev) {
          setRecallDialog({
            open: true,
            revisionId: vars.id,
            topicName: rev.topicName,
          });
          return;
        }
      }
      toast.success(
        vars.completed ? "Revisão concluída!" : "Revisão reaberta!",
      );
    },
    onSettled: () => {
      utils.revision.list.invalidate();
      void utils.study.revisionScreen.invalidate();
    },
  });

  const saveCap = trpc.v10.updateV10Settings.useMutation({
    onSuccess: () => {
      utils.dashboard.getStats.invalidate();
      void utils.study.revisionScreen.invalidate();
      toast.success("Limite diário da fila atualizado.");
    },
    onError: () => toast.error("Não foi possível salvar o limite."),
  });

  const saveRetentionTarget = trpc.v10.updateV10Settings.useMutation({
    onSuccess: () => utils.dashboard.getStats.invalidate(),
    onError: () => toast.error("Não foi possível salvar a retenção-alvo."),
  });

  const markIgnored = trpc.revision.markIgnored.useMutation({
    onSuccess: () => {
      utils.revision.list.invalidate();
      void utils.study.revisionScreen.invalidate();
      toast.success("Revisão atualizada!");
    },
  });

  const dailyReviewCap = screen?.cap;
  useEffect(() => setPages(initialPages), [requestedTopicId]);

  useEffect(() => {
    const saved = sanitizeRetentionTarget(
      (stats?.settings as any)?.retentionTarget,
    );
    if (saved !== null) setRetentionTarget(saved);
  }, [stats]);

  useEffect(() => {
    if (dailyReviewCap !== undefined) setCapInput(String(dailyReviewCap));
  }, [dailyReviewCap]);

  if (revisionsQuery.isLoading)
    return <QueryLoading label="Carregando revisões…" />;
  if (!screen || revisionsQuery.isError) {
    return (
      <QueryError
        message="Não foi possível carregar suas revisões."
        onRetry={() => void revisionsQuery.refetch()}
      />
    );
  }
  const { groups, totals, queue, retentionLoad, focusedTopic } = screen;

  const RevisionList = ({
    list,
    tab,
    emptyMessage,
  }: {
    list: any[];
    tab: keyof RevisionPages;
    emptyMessage: string;
  }) => {
    const lastPage = Math.max(
      0,
      Math.ceil(totals[tab] / REVISION_PAGE_SIZE) - 1,
    );
    const page = Math.min(pages[tab], lastPage);
    return (
      <div className="space-y-3 mt-4">
        {list.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground border-2 border-dashed rounded-xl">
            <CheckCircle2 className="h-12 w-12 mx-auto mb-4 opacity-20" />
            <p>{emptyMessage}</p>
          </div>
        ) : (
          <>
            {list.map((rev) => (
              <Card
                key={rev.id}
                className={`transition-all hover:border-primary ${rev.completed ? "opacity-60 bg-muted/30" : "border-2 shadow-sm"}`}
              >
                <CardContent className="p-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-4 flex-1 min-w-0">
                    <Checkbox
                      checked={rev.completed}
                      onCheckedChange={() =>
                        markCompleted.mutate({
                          id: rev.id,
                          completed: !rev.completed,
                        })
                      }
                      className="h-5 w-5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <Badge
                          variant={
                            rev.type === "test" ? "secondary" : "default"
                          }
                          className="text-[10px] uppercase"
                        >
                          {rev.type === "test"
                            ? "Teste"
                            : `Revisão ${rev.revisionNumber}`}
                        </Badge>
                        <span
                          className="text-xs font-bold"
                          style={{ color: rev.disciplineColor }}
                        >
                          {rev.disciplineName}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {format(parseISO(rev.scheduledDate), "dd/MM/yyyy", {
                            locale: ptBR,
                          })}
                        </span>
                        {(rev as any).recallRating && (
                          <RecallStars rating={(rev as any).recallRating} />
                        )}
                      </div>
                      <p
                        className={`font-bold truncate text-lg ${rev.completed ? "line-through text-muted-foreground" : "text-foreground"}`}
                      >
                        {rev.topicName}
                      </p>
                      {(rev as any).priorityReason && !rev.completed && (
                        <p className="text-[11px] text-muted-foreground">
                          Prioridade: {(rev as any).priorityReason}
                        </p>
                      )}
                      {(rev as any).dose && !rev.completed && (
                        <p
                          className="text-[11px] text-muted-foreground"
                          title={(rev as any).doseRationale || undefined}
                        >
                          Dose{" "}
                          {KNOWLEDGE_TYPE_LABEL[(rev as any).knowledgeType] ||
                            (rev as any).knowledgeType}
                          :{" "}
                          {(rev as any).dose.activities
                            .map(
                              (activity: string) =>
                                REVIEW_ACTIVITY_LABEL[activity] || activity,
                            )
                            .join(" + ")}{" "}
                          · {(rev as any).dose.reexposures} reexposições
                          espaçadas em{" "}
                          {(rev as any).dose.spacingDays.join(", ")} dias · ~
                          {(rev as any).dose.minutesPerReexposure} min cada
                          {(rev as any).knowledgeTypeSource
                            ? ` (${(rev as any).knowledgeTypeSource})`
                            : ""}
                        </p>
                      )}
                      {(rev as any).doseReason && !rev.completed && (
                        <p className="text-[11px] text-muted-foreground">
                          {(rev as any).doseAdjusted
                            ? "Dose ajustada pela sua retenção medida: "
                            : "Retenção medida: "}
                          {(rev as any).doseReason}. Espaçamento é estimativa de
                          dose, não garantia de retenção.
                        </p>
                      )}
                      {rev.completed && !(rev as any).recallRating && (
                        <button
                          onClick={() =>
                            setRecallDialog({
                              open: true,
                              revisionId: rev.id,
                              topicName: rev.topicName,
                            })
                          }
                          className="text-xs mt-1 flex items-center gap-1 opacity-60 hover:opacity-100 transition-opacity"
                          style={{ color: "var(--primary)" }}
                        >
                          <Brain className="h-3 w-3" /> Avaliar dificuldade de
                          evocação
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {!rev.completed && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:text-primary"
                        title="Ensinar para si mesmo"
                        onClick={() =>
                          setTeachDialog({
                            open: true,
                            topicName: rev.topicName,
                            disciplineName: rev.disciplineName,
                          })
                        }
                      >
                        <Brain className="h-5 w-5" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground hover:text-primary"
                      onClick={() =>
                        markIgnored.mutate({
                          id: rev.id,
                          ignored: !rev.ignored,
                        })
                      }
                    >
                      {rev.ignored ? (
                        <Eye className="h-5 w-5" />
                      ) : (
                        <EyeOff className="h-5 w-5" />
                      )}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            {lastPage > 0 && (
              <div className="flex items-center justify-between gap-2 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page === 0}
                  onClick={() =>
                    setPages((prev) => ({ ...prev, [tab]: page - 1 }))
                  }
                >
                  Anterior
                </Button>
                <span role="status">
                  Página {page + 1} de {lastPage + 1}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page === lastPage}
                  onClick={() =>
                    setPages((prev) => ({ ...prev, [tab]: page + 1 }))
                  }
                >
                  Próxima
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <PageShell
      eyebrow="Retenção"
      title="Revisões"
      description="O que vence hoje, o que atrasou e o que já foi consolidado."
      metrics={[
        {
          label: "Hoje",
          value: totals.today,
          icon: CalendarClock,
        },
        {
          label: "Atrasadas",
          value: totals.overdue,
          icon: AlertCircle,
          color: "var(--accent-red)",
        },
        {
          label: "Concluídas",
          value: totals.completed,
          icon: CheckCircle2,
          color: "var(--accent-green)",
        },
        {
          label: "Ignoradas",
          value: totals.ignored,
          icon: EyeOff,
          color: "var(--muted-foreground)",
        },
      ]}
      actions={
        <div className="flex items-center gap-2 text-sm">
          {totals.overdue > 0 ? (
            <span className="flex items-center gap-1.5 rounded-md bg-rose-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-rose-500">
              <AlertCircle className="h-3 w-3" />
              {totals.overdue} atrasadas
            </span>
          ) : (
            <span className="flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-emerald-500">
              <CheckCircle2 className="h-3 w-3" />
              Em dia
            </span>
          )}
          <span className="text-[10px] font-semibold text-muted-foreground">
            {totals.scheduled} atividades
          </span>
        </div>
      }
    >
      {recallDialog && (
        <RecallRatingDialog
          open={recallDialog.open}
          onClose={() => setRecallDialog(null)}
          revisionId={recallDialog.revisionId}
          topicName={recallDialog.topicName}
        />
      )}
      {teachDialog && (
        <TeachYourselfMode
          open={teachDialog.open}
          onClose={() => setTeachDialog(null)}
          topicName={teachDialog.topicName}
          disciplineName={teachDialog.disciplineName}
        />
      )}
      <PreExamBanner />
      <SleepWarning />

      {coalescePreview.data && coalescePreview.data.coalesceIds.length > 0 && (
        <Card className="mb-4">
          <CardContent className="space-y-2 p-4">
            <h2 className="text-sm font-semibold">Dívida antiga de revisões</h2>
            <p className="text-sm text-muted-foreground">
              {coalescePreview.data.coalesceIds.length} revisões vencidas há
              mais de {coalescePreview.data.minOverdueDays} dias, de{" "}
              {coalescePreview.data.topicIds.length} tópicos, podem ser
              arquivadas mantendo 1 representante por tópico na fila. A fila
              vencida cai de {coalescePreview.data.duePendingBefore} para{" "}
              {coalescePreview.data.duePendingAfter}. Nada é apagado: dá para
              desfazer.
            </p>
            {!coalesceConfirm ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCoalesceConfirm(true)}
              >
                Arquivar dívida antiga…
              </Button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={coalesceApply.isPending}
                  onClick={() => coalesceApply.mutate(undefined)}
                >
                  Confirmar arquivamento
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setCoalesceConfirm(false)}
                >
                  Cancelar
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {coalesceBatch && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3"
        >
          <p className="text-sm">Dívida antiga arquivada neste lote.</p>
          <Button
            variant="outline"
            size="sm"
            disabled={coalesceUndo.isPending}
            onClick={() => coalesceUndo.mutate({ batchId: coalesceBatch })}
          >
            Desfazer
          </Button>
        </div>
      )}

      {focusedTopic && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--primary-border)] bg-[var(--primary-bg-subtle)] px-4 py-3"
        >
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
              Filtro do Mentor
            </p>
            <p className="truncate text-sm font-semibold text-foreground">
              Mostrando só {focusedTopic.name}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-11 shrink-0 px-4"
            onClick={() => navigate("/revisions")}
          >
            Ver todas as revisões
          </Button>
        </div>
      )}

      <section className="mb-2 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5 text-muted-foreground" />
            <h2 className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
              Fila do dia
            </h2>
            <span className="rounded bg-secondary/50 px-1.5 py-0.5 text-[9px] font-bold text-muted-foreground">
              {totals.queue}
              {totals.waiting > 0 ? ` de ${queue.dueTotal}` : ""} ·{" "}
              {totals.dueTopics} tópicos
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="daily-review-cap"
              className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground"
            >
              Limite/dia
            </label>
            <Input
              id="daily-review-cap"
              type="number"
              min={0}
              max={500}
              value={capInput}
              onChange={(event) => setCapInput(event.target.value)}
              className="h-7 w-16 rounded-md text-center text-[11px]"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-[9px] font-bold uppercase tracking-widest"
              disabled={
                saveCap.isPending || Number(capInput) === dailyReviewCap
              }
              onClick={() => {
                const next = Number(capInput);
                if (!Number.isFinite(next) || next < 0) {
                  toast.error(
                    "Informe um número a partir de 0 (0 = sem limite).",
                  );
                  return;
                }
                saveCap.mutate({ dailyReviewCap: Math.floor(next) });
              }}
            >
              Salvar
            </Button>
            <span className="text-[9px] text-muted-foreground">
              {dailyReviewCap === 0 ? "sem limite" : "0 = sem limite"}
            </span>
          </div>
        </div>

        {queue.doseComposition && totals.queue > 0 && (
          <p className="text-[11px] text-muted-foreground">
            Composição da dose de hoje:{" "}
            {Object.entries(queue.doseComposition.byType)
              .filter(([, count]) => count > 0)
              .map(
                ([type, count]) =>
                  `${count} ${KNOWLEDGE_TYPE_LABEL[type] || type}`,
              )
              .join(" · ")}{" "}
            (
            {Object.entries(queue.doseComposition.byActivity)
              .filter(([, count]) => (count ?? 0) > 0)
              .map(
                ([activity, count]) =>
                  `${count} ${REVIEW_ACTIVITY_LABEL[activity] || activity}`,
              )
              .join(" · ")}
            ) · ~{queue.doseComposition.totalMinutes} min de dose
            {queue.doseComposition.adjustedCount > 0
              ? ` · ${queue.doseComposition.adjustedCount} ${queue.doseComposition.adjustedCount === 1 ? "dose ajustada" : "doses ajustadas"} pela sua retenção medida`
              : ""}
            . A dose ordena e compõe a fila; o que não entra hoje continua em
            espera, nada é descartado.
          </p>
        )}

        <div className="rounded-xl border border-border/70 bg-secondary/20 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
              Retenção-alvo
            </span>
            {[0.85, 0.9].map((target) => (
              <Button
                key={target}
                size="sm"
                variant={retentionTarget === target ? "default" : "outline"}
                className="h-7 px-2 text-[11px] font-bold"
                onClick={() => {
                  setRetentionTarget(target);
                  saveRetentionTarget.mutate({ retentionTarget: target });
                }}
              >
                {Math.round(target * 100)}%
              </Button>
            ))}
            <span className="text-[11px] text-muted-foreground">
              Alvo maior revisa mais cedo e custa mais revisões por dia.
            </span>
          </div>
          <div className="mt-2 grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-2">
            {retentionLoad.map((load) => (
              <p
                key={load.retentionTarget}
                className={
                  retentionTarget === load.retentionTarget
                    ? "font-semibold text-foreground"
                    : undefined
                }
              >
                {Math.round(load.retentionTarget * 100)}%: ~{load.reviewsPerDay}{" "}
                revisões/dia (~{load.minutesPerDay} min/dia) em {load.topics}{" "}
                tópicos com histórico
                {load.overCap
                  ? ` — acima do teto de ${load.dailyCap}/dia, a fila atrasaria`
                  : ""}
                {load.backlogDays
                  ? `; backlog atual levaria ~${load.backlogDays} dias no teto`
                  : ""}
                .
              </p>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Estimativa pelo seu histórico, não garantia de retenção. Trocar o
            alvo salva a preferência e simula o custo: nenhum agendamento
            existente é apagado ou movido, e o teto diário continua valendo.
          </p>
        </div>

        {queue.dueTotal === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            Nada vencendo agora. A fila se enche conforme as revisões vencem.
          </div>
        ) : (
          <RevisionList
            list={queue.queue}
            tab="queue"
            emptyMessage="Nada vencendo agora."
          />
        )}

        {totals.waiting > 0 && (
          <div className="rounded-xl border border-border/70 bg-secondary/20">
            <button
              type="button"
              onClick={() => setWaitingOpen((open) => !open)}
              className="flex w-full items-center justify-between px-4 py-3 text-left"
            >
              <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                Em espera ({totals.waiting})
              </span>
              <span className="text-[10px] text-muted-foreground">
                {waitingOpen ? "Recolher" : "Ver revisões fora do topo"}
              </span>
            </button>
            {waitingOpen && (
              <div className="px-1 pb-2">
                <RevisionList
                  list={queue.waiting}
                  tab="waiting"
                  emptyMessage="Nada em espera."
                />
              </div>
            )}
          </div>
        )}
      </section>

      <Tabs
        defaultValue="scheduled"
        className="w-full"
        onValueChange={() => setPages(initialPages)}
      >
        <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4 h-auto p-1 rounded-2xl bg-secondary/20 border border-border/70">
          <TabsTrigger
            value="scheduled"
            className="flex flex-col items-center gap-1.5 py-3 rounded-xl data-[state=active]:bg-[var(--primary)] data-[state=active]:text-[var(--primary-foreground)]"
          >
            <Clock className="h-3.5 w-3.5" />
            <span className="text-[9px] font-black uppercase tracking-widest">
              Agendadas ({totals.scheduled})
            </span>
          </TabsTrigger>
          <TabsTrigger
            value="overdue"
            className="flex flex-col items-center gap-1.5 py-3 rounded-xl data-[state=active]:bg-rose-500 data-[state=active]:text-white"
          >
            <AlertCircle className="h-3.5 w-3.5" />
            <span className="text-[9px] font-black uppercase tracking-widest">
              Atrasadas ({totals.overdue})
            </span>
          </TabsTrigger>
          <TabsTrigger
            value="ignored"
            className="flex flex-col items-center gap-1.5 py-3 rounded-xl data-[state=active]:bg-secondary/60"
          >
            <EyeOff className="h-3.5 w-3.5" />
            <span className="text-[9px] font-black uppercase tracking-widest">
              Ignoradas ({totals.ignored})
            </span>
          </TabsTrigger>
          <TabsTrigger
            value="completed"
            className="flex flex-col items-center gap-1.5 py-3 rounded-xl data-[state=active]:bg-emerald-500 data-[state=active]:text-white"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span className="text-[9px] font-black uppercase tracking-widest">
              Concluídas ({totals.completed})
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="scheduled">
          <RevisionList
            list={groups.scheduled}
            tab="scheduled"
            emptyMessage="Nenhuma revisão programada para hoje ou futuro."
          />
        </TabsContent>
        <TabsContent value="overdue">
          <RevisionList
            list={groups.overdue}
            tab="overdue"
            emptyMessage="Parabéns! Você não tem revisões atrasadas."
          />
        </TabsContent>
        <TabsContent value="ignored">
          <RevisionList
            list={groups.ignored}
            tab="ignored"
            emptyMessage="Nenhuma revisão na lista de ignoradas."
          />
        </TabsContent>
        <TabsContent value="completed">
          <RevisionList
            list={groups.completed}
            tab="completed"
            emptyMessage="Você ainda não concluiu nenhuma revisão."
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
