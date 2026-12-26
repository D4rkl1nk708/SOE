import { AttemptHistory } from "@/components/AttemptHistory";
import { useState, useMemo, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { notify } from "@/lib/notify";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  History as HistoryIcon,
  Search,
  Filter,
  Download,
  BookOpen,
  ClipboardCheck,
  Calendar,
  CheckCircle2,
  Circle,
  X,
  FileText,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { escapeHtml } from "@/lib/sanitize";
import { PageShell } from "@/components/layout/PageShell";
import { ptBR } from "date-fns/locale";

export default function History() {
  const [filters, setFilters] = useState({
    disciplineId: undefined as number | undefined,
    search: "",
    type: undefined as "revision" | "test" | undefined,
    completed: undefined as boolean | undefined,
    startDate: "",
    endDate: "",
  });
  const [activeTab, setActiveTab] = useState<"all" | "completed" | "pending">(
    "all",
  );

  const utils = trpc.useUtils();
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const { data: disciplines } = trpc.discipline.list.useQuery();

  const queryFilters = useMemo(() => {
    const f: typeof filters = { ...filters };
    if (activeTab === "completed") f.completed = true;
    if (activeTab === "pending") f.completed = false;
    return f;
  }, [filters, activeTab]);

  const historyQuery = trpc.history.get.useQuery({
    ...queryFilters,
    offset: page * pageSize,
    limit: pageSize,
  });
  const { data: historyData, isLoading } = historyQuery;
  const { data: ledger } = trpc.study.ledger.useQuery({ limit: 24 });
  const loadExport = () =>
    utils.export.getSchedule
      .fetch({
        disciplineId: filters.disciplineId,
        startDate: filters.startDate || undefined,
        endDate: filters.endDate || undefined,
      })
      .catch(() => {
        toast.error("Não foi possível carregar os dados da exportação.");
        return null;
      });
  useEffect(() => setPage(0), [queryFilters]);

  const markCompletedMutation = trpc.revision.markCompleted.useMutation({
    onSuccess: () => {
      void invalidateStudyState(utils, "revision");
      notify.once("revision-status", "Status atualizado!");
    },
    onError: (error) => {
      toast.error("Erro: " + error.message);
    },
  });

  const getDiscipline = (disciplineId: number) => {
    return disciplines?.find((d) => d.id === disciplineId);
  };

  const getTopic = (topicId: number) => {
    return historyData?.topics.find((t: any) => t.id === topicId);
  };

  const clearFilters = () => {
    setFilters({
      disciplineId: undefined,
      search: "",
      type: undefined,
      completed: undefined,
      startDate: "",
      endDate: "",
    });
  };

  const hasFilters =
    filters.disciplineId ||
    filters.search ||
    filters.type ||
    filters.startDate ||
    filters.endDate;

  const handleExport = async () => {
    const exportData = await loadExport();
    if (!exportData) return;
    if (!exportData?.schedule.length) {
      toast.error("Nenhum dado para exportar");
      return;
    }

    const headers = ["Data", "Tipo", "Número", "Tema", "Disciplina", "Status"];
    const rows = exportData.schedule.map((item: any) => [
      item.date,
      item.type === "revision" ? "Revisão" : "Teste",
      item.revisionNumber.toString(),
      item.topicName,
      item.disciplineName,
      item.completed ? "Concluído" : "Pendente",
    ]);

    const csvContent = [
      headers.join(","),
      ...rows.map((row: any) => row.map((cell: any) => `"${cell}"`).join(",")),
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `cronograma-estudos-${format(new Date(), "yyyy-MM-dd")}.csv`;
    link.click();

    toast.success("Cronograma exportado com sucesso!");
  };

  const handleExportPrintable = async () => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      toast.info("Permita abrir uma janela para imprimir.");
      return;
    }
    printWindow.opener = null;
    const exportData = await loadExport();
    if (!exportData?.schedule.length) {
      printWindow.close();
      if (exportData) toast.error("Nenhum dado para exportar");
      return;
    }

    const groupedByDate = exportData.schedule.reduce(
      (acc: any, item: any) => {
        if (!acc[item.date]) acc[item.date] = [];
        acc[item.date].push(item);
        return acc;
      },
      {} as Record<string, typeof exportData.schedule>,
    );

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Cronograma de Estudos - SOE</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 20px; max-width: 800px; margin: 0 auto; }
          h1 { color: #333; border-bottom: 2px solid #333; padding-bottom: 10px; }
          h2 { color: #666; margin-top: 30px; }
          .date-group { margin-bottom: 20px; page-break-inside: avoid; }
          .date-header { background: #f5f5f5; padding: 8px 12px; font-weight: bold; border-radius: 4px; }
          .activity { padding: 8px 12px; border-left: 3px solid; margin: 4px 0; }
          .revision { border-color: #3B82F6; background: #EFF6FF; }
          .test { border-color: #F59E0B; background: #FFFBEB; }
          .completed { opacity: 0.6; text-decoration: line-through; }
          .badge { display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: 12px; margin-right: 8px; }
          .badge-revision { background: #DBEAFE; color: #1E40AF; }
          .badge-test { background: #FEF3C7; color: #92400E; }
          .legend { margin-bottom: 20px; padding: 10px; background: #f9f9f9; border-radius: 4px; }
          @media print { body { padding: 0; } }
        </style>
      </head>
      <body>
        <h1>Cronograma de Estudos</h1>
        <p>SOE — Sistema de Otimização de Estudos</p>
        <p><strong>Gerado em:</strong> ${format(new Date(), "dd 'de' MMMM 'de' yyyy 'às' HH:mm", { locale: ptBR })}</p>
        
        <div class="legend">
          <span class="badge badge-revision">Revisão</span> Revisão programada (SOE)
          &nbsp;&nbsp;
          <span class="badge badge-test">Teste</span> Teste aleatório (a cada 3+ dias)
        </div>

        ${Object.entries(groupedByDate)
          .map(
            ([date, activities]: any) => `
          <div class="date-group">
            <div class="date-header">${escapeHtml(format(parseISO(date), "EEEE, dd 'de' MMMM 'de' yyyy", { locale: ptBR }))}</div>
            ${activities
              .map((a: any) => {
                const type = a.type === "revision" ? "revision" : "test";
                const color = /^#[0-9a-fA-F]{3,8}$/.test(
                  String(a.disciplineColor ?? ""),
                )
                  ? a.disciplineColor
                  : "#666666";
                return `
              <div class="activity ${type} ${a.completed ? "completed" : ""}">
                <span class="badge badge-${type}">${type === "revision" ? "Revisão" : "Teste"} #${Number(a.revisionNumber) || 0}</span>
                <strong>${escapeHtml(a.topicName)}</strong>
                <span style="color: ${color}; margin-left: 8px;">● ${escapeHtml(a.disciplineName)}</span>
                ${a.completed ? " (feito)" : ""}
              </div>
            `;
              })
              .join("")}
          </div>
        `,
          )
          .join("")}
      </body>
      </html>
    `;

    if (printWindow && !printWindow.closed) {
      printWindow.document.write(htmlContent);
      printWindow.document.close();
      printWindow.focus();
      setTimeout(() => printWindow.print(), 500);
    }
  };

  const totals = historyData?.totals ?? {
    total: 0,
    completed: 0,
    pending: 0,
    overdue: 0,
  };

  return (
    <PageShell
      eyebrow="Linha do tempo"
      title="Histórico"
      description="Tudo o que foi agendado, concluído e atrasado."
      metrics={[
        { label: "Atividades", value: totals.total },
        { label: "Concluídas", value: totals.completed },
        { label: "Pendentes", value: totals.pending },
        { label: "Atrasadas", value: totals.overdue },
      ]}
      actions={
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={handleExport}
            className="h-9 text-[10px]"
          >
            <Download className="mr-2 h-3.5 w-3.5" /> CSV
          </Button>
          <Button
            variant="outline"
            onClick={handleExportPrintable}
            className="h-9 text-[10px]"
          >
            <FileText className="mr-2 h-3.5 w-3.5" /> PDF
          </Button>
        </div>
      }
    >
      <div className="soe-card grid grid-cols-2 gap-3 p-3 lg:grid-cols-5">
        <div className="col-span-2 lg:col-span-1 relative">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 opacity-30" />
          <Input
            placeholder="Buscar..."
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value })}
            className="pl-11 h-11 rounded-2xl bg-secondary/40 border-border/70"
          />
        </div>

        <Select
          value={filters.disciplineId ? String(filters.disciplineId) : "all"}
          onValueChange={(value) =>
            setFilters({
              ...filters,
              disciplineId: value === "all" ? undefined : Number(value),
            })
          }
        >
          <SelectTrigger className="h-11 rounded-2xl bg-secondary/40 border-border/70">
            <SelectValue placeholder="Matéria" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas</SelectItem>
            {disciplines?.map((d) => (
              <SelectItem key={d.id} value={String(d.id)}>
                <div className="flex items-center gap-2">
                  <div
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: d.color }}
                  />
                  {d.name}
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.type || "all"}
          onValueChange={(value) =>
            setFilters({
              ...filters,
              type:
                value === "all" ? undefined : (value as "revision" | "test"),
            })
          }
        >
          <SelectTrigger className="h-11 rounded-2xl bg-secondary/40 border-border/70">
            <SelectValue placeholder="Tipo" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos</SelectItem>
            <SelectItem value="revision">Revisões</SelectItem>
            <SelectItem value="test">Testes</SelectItem>
          </SelectContent>
        </Select>

        <Input
          type="date"
          value={filters.startDate}
          onChange={(e) =>
            setFilters({ ...filters, startDate: e.target.value })
          }
          className="h-11 rounded-2xl bg-secondary/40 border-border/70 text-[10px]"
        />

        <div className="flex gap-2">
          <Input
            type="date"
            value={filters.endDate}
            onChange={(e) =>
              setFilters({ ...filters, endDate: e.target.value })
            }
            className="flex-1 h-11 rounded-2xl bg-secondary/40 border-border/70 text-[10px]"
          />
          {hasFilters && (
            <Button
              variant="ghost"
              size="icon"
              onClick={clearFilters}
              className="h-11 w-11 rounded-2xl bg-secondary/40 border border-border/70"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <AttemptHistory />
      {ledger?.events?.length ? (
        <section className="soe-card p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
              Linha do tempo unificada
            </h2>
            <span className="text-[9px] text-muted-foreground">
              {ledger.total} eventos
            </span>
          </div>
          <div className="mt-2 divide-y divide-border">
            {ledger.events.slice(0, 8).map((event) => (
              <div key={event.id} className="flex items-start gap-3 py-2">
                <span
                  className="mt-1 h-1.5 w-1.5 flex-shrink-0 rounded-full"
                  style={{
                    background:
                      event.type === "answer"
                        ? event.correct
                          ? "var(--accent-green)"
                          : "var(--accent-red)"
                        : event.type === "error"
                          ? "var(--accent-amber)"
                          : "var(--primary)",
                  }}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[10.5px] font-medium">
                    {event.title}
                  </p>
                  <p className="truncate text-[9px] text-muted-foreground">
                    {event.detail || event.disciplineName || event.type}
                  </p>
                </div>
                <span className="flex-shrink-0 text-[8.5px] text-muted-foreground">
                  {format(new Date(event.occurredAt), "dd/MM HH:mm")}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as typeof activeTab)}
      >
        <TabsList>
          <TabsTrigger value="all">
            Todas
            {historyData?.revisions && (
              <Badge variant="secondary" className="ml-2">
                {totals.total}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="completed">
            <CheckCircle2 className="h-4 w-4 mr-1" />
            Concluídas
          </TabsTrigger>
          <TabsTrigger value="pending">
            <Circle className="h-4 w-4 mr-1" />
            Pendentes
          </TabsTrigger>
        </TabsList>

        <TabsContent value={activeTab} className="mt-4">
          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3, 4, 5].map((i) => (
                <Card key={i} className="animate-pulse">
                  <CardContent className="p-4">
                    <div className="h-6 bg-muted rounded w-3/4" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : historyQuery.isError ? (
            <div role="alert" className="space-y-2">
              <p>Não foi possível carregar o histórico.</p>
              <Button onClick={() => void historyQuery.refetch()}>
                Tentar de novo
              </Button>
            </div>
          ) : !historyData?.revisions.length ? (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12">
                <HistoryIcon className="h-12 w-12 text-muted-foreground mb-4" />
                <h3 className="text-lg font-medium mb-2">
                  Nenhuma atividade encontrada
                </h3>
                <p className="text-muted-foreground text-center">
                  {hasFilters
                    ? "Tente ajustar os filtros de busca"
                    : "Registre temas de estudo para ver o histórico de atividades"}
                </p>
                {hasFilters && (
                  <Button
                    variant="outline"
                    className="mt-4"
                    onClick={clearFilters}
                  >
                    Limpar Filtros
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {historyData.revisions.map((revision: any) => {
                const topic = getTopic(revision.topicId);
                const discipline = topic
                  ? getDiscipline(topic.disciplineId)
                  : null;

                return (
                  <Card
                    key={revision.id}
                    className={revision.completed ? "opacity-70" : ""}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <Checkbox
                          checked={revision.completed}
                          onCheckedChange={() =>
                            markCompletedMutation.mutate({
                              id: revision.id,
                              completed: !revision.completed,
                            })
                          }
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 mb-1">
                            <Badge
                              variant="outline"
                              className={
                                revision.type === "test"
                                  ? "badge-test"
                                  : "badge-revision"
                              }
                            >
                              {revision.type === "test" ? (
                                <>
                                  <ClipboardCheck className="h-3 w-3 mr-1" />
                                  Teste #{revision.revisionNumber}
                                </>
                              ) : (
                                <>
                                  <BookOpen className="h-3 w-3 mr-1" />
                                  Revisão #{revision.revisionNumber}
                                </>
                              )}
                            </Badge>
                            <span className="text-sm text-muted-foreground flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              {format(
                                parseISO(revision.scheduledDate),
                                "dd/MM/yyyy",
                              )}
                            </span>
                            {revision.completed && (
                              <Badge
                                variant="secondary"
                                className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
                              >
                                <CheckCircle2 className="h-3 w-3 mr-1" />
                                Concluído
                              </Badge>
                            )}
                          </div>
                          <p
                            className={`font-medium ${revision.completed ? "line-through" : ""}`}
                          >
                            {topic?.name || "Tema desconhecido"}
                          </p>
                          {discipline && (
                            <div className="flex items-center gap-1 mt-1">
                              <div
                                className="w-2 h-2 rounded-full"
                                style={{ backgroundColor: discipline.color }}
                              />
                              <span className="text-sm text-muted-foreground">
                                {discipline.name}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
              {(page > 0 || historyData.hasMore) && (
                <div className="flex items-center justify-between gap-2 pt-3">
                  <Button
                    variant="outline"
                    disabled={!page}
                    onClick={() => setPage(page - 1)}
                  >
                    Anterior
                  </Button>
                  <span role="status">Página {page + 1}</span>
                  <Button
                    variant="outline"
                    disabled={!historyData.hasMore}
                    onClick={() => setPage(page + 1)}
                  >
                    Próxima
                  </Button>
                </div>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
