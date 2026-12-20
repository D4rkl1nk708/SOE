import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import {
  BookOpen,
  CalendarDays,
  Check,
  Pencil,
  Plus,
  Target,
  Trash2,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { selectMentorExam } from "@shared/mentorExam";
import { Button } from "@/components/ui/button";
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

export interface ConcursoExamLike {
  id: string;
  name: string;
  date?: string | null;
  targetScore?: number | null;
}

export interface ConcursoEditalLike {
  id: string;
  rows?: number | null;
  linkedRows?: number | null;
}

export interface ConcursoView {
  id: string;
  name: string;
  date: string | null;
  daysRemaining: number | null;
  targetScore: number | null;
  isActive: boolean;
  isTarget: boolean;
  editalRows: number;
  linkedRows: number;
  coveragePct: number | null;
}

function parseDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return null;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) {
    return null;
  }
  return `${year}-${month}-${day}`;
}

function localToday(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function diasRestantes(
  date: string | null | undefined,
  today: string = localToday(),
): number | null {
  const day = parseDay(date);
  const base = parseDay(today);
  if (!day || !base) return null;
  const toUtc = (value: string) =>
    Date.UTC(
      Number(value.slice(0, 4)),
      Number(value.slice(5, 7)) - 1,
      Number(value.slice(8, 10)),
    );
  return Math.round((toUtc(day) - toUtc(base)) / 86_400_000);
}

export function formatConcursoDate(date: string | null): string {
  const day = parseDay(date);
  if (!day) return "Sem data cadastrada";
  return new Date(`${day}T12:00:00`).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function diasLabel(days: number | null): string {
  if (days === null) return "Sem data";
  if (days === 0) return "É hoje";
  if (days === 1) return "Falta 1 dia";
  if (days > 1) return `Faltam ${days} dias`;
  if (days === -1) return "Passou ontem";
  return `Passou há ${Math.abs(days)} dias`;
}

export function buildConcursosView(input: {
  exams: ConcursoExamLike[];
  editalExams?: ConcursoEditalLike[];
  activeExamId?: string | null;
  coverageExamId?: string | null;
  activeCoveragePct?: number | null;
  today?: string;
}): ConcursoView[] {
  const today = input.today ?? localToday();
  const editalById = new Map(
    (input.editalExams ?? []).map((exam) => [exam.id, exam]),
  );
  const views = (input.exams ?? [])
    .filter((exam) => exam && exam.id && exam.name)
    .map((exam) => {
      const edital = editalById.get(exam.id);
      const rows = Math.max(0, Number(edital?.rows) || 0);
      const linkedRows = Math.max(0, Number(edital?.linkedRows) || 0);
      const coveragePct =
        rows === 0
          ? null
          : exam.id === input.coverageExamId && input.activeCoveragePct != null
            ? Math.round(input.activeCoveragePct)
            : Math.round((linkedRows / rows) * 100);
      const view: ConcursoView = {
        id: exam.id,
        name: exam.name,
        date: parseDay(exam.date),
        daysRemaining: diasRestantes(exam.date, today),
        targetScore:
          exam.targetScore != null && Number.isFinite(Number(exam.targetScore))
            ? Math.round(Number(exam.targetScore))
            : null,
        isActive: Boolean(input.activeExamId) && exam.id === input.activeExamId,
        isTarget: false,
        editalRows: rows,
        linkedRows,
        coveragePct,
      };
      return view;
    });

  const rank = (view: ConcursoView) =>
    view.daysRemaining === null ? 1 : view.daysRemaining >= 0 ? 0 : 2;
  views.sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (rank(a) === 0) return (a.daysRemaining ?? 0) - (b.daysRemaining ?? 0);
    if (rank(a) === 2) return (b.daysRemaining ?? 0) - (a.daysRemaining ?? 0);
    return a.name.localeCompare(b.name, "pt-BR");
  });

  const mentorExam = selectMentorExam(
    { exams: input.exams, activeExamId: input.activeExamId ?? undefined },
    today,
  );
  const target = views.find((view) => view.id === mentorExam?.id);
  if (target) target.isTarget = true;
  return views;
}

interface FormState {
  id: string | null;
  name: string;
  date: string;
  targetScore: string;
  makeActive: boolean;
}

const EMPTY_FORM: FormState = {
  id: null,
  name: "",
  date: "",
  targetScore: "",
  makeActive: false,
};

export function ConcursosPlano() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const examsQuery = trpc.exam.list.useQuery();
  const coverageQuery = trpc.edital.coverage.useQuery();
  const statsQuery = trpc.dashboard.getStats.useQuery(undefined, {
    staleTime: 30_000,
  });
  const [form, setForm] = useState<FormState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const invalidate = () => {
    void utils.exam.list.invalidate();
    void utils.edital.coverage.invalidate();
    void utils.edital.overview.invalidate();
    void utils.dashboard.getStats.invalidate();
    void utils.study.overview.invalidate();
    void utils.mentor.contextOverview.invalidate();
  };

  const setActive = trpc.edital.setActiveExam.useMutation({
    onSuccess: () => {
      invalidate();
      toast.success("Concurso ativo atualizado.");
    },
    onError: (error) => toast.error(error.message),
  });

  const save = trpc.exam.upsert.useMutation({
    onError: (error) => toast.error(error.message),
  });

  const remove = trpc.exam.delete.useMutation({
    onSuccess: () => {
      setConfirmDeleteId(null);
      invalidate();
      toast.success("Concurso removido.");
    },
    onError: (error) => toast.error(error.message),
  });

  const rawActiveExamId = (statsQuery.data?.settings as any)?.activeExamId as
    | string
    | undefined;
  const exams = useMemo(
    () => (examsQuery.data ?? []) as ConcursoExamLike[],
    [examsQuery.data],
  );
  const views = useMemo(
    () =>
      buildConcursosView({
        exams,
        editalExams: (coverageQuery.data?.exams ?? []) as ConcursoEditalLike[],
        activeExamId:
          rawActiveExamId && exams.some((exam) => exam.id === rawActiveExamId)
            ? rawActiveExamId
            : null,
        coverageExamId: coverageQuery.data?.activeExamId ?? null,
        activeCoveragePct: coverageQuery.data?.totals?.coveragePercent ?? null,
      }),
    [exams, coverageQuery.data, rawActiveExamId],
  );
  const upcoming = views.filter(
    (view) => view.daysRemaining === null || view.daysRemaining >= 0,
  );
  const past = views.filter(
    (view) => view.daysRemaining !== null && view.daysRemaining < 0,
  );
  const hasActive = views.some((view) => view.isActive);
  const legacyEditalRows = coverageQuery.data?.rows?.length ?? 0;

  const openCreate = () =>
    setForm({ ...EMPTY_FORM, makeActive: views.length === 0 });
  const openEdit = (view: ConcursoView) =>
    setForm({
      id: view.id,
      name: view.name,
      date: view.date ?? "",
      targetScore: view.targetScore != null ? String(view.targetScore) : "",
      makeActive: view.isActive,
    });

  const submit = async () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name || !form.date) {
      toast.error("Preencha nome e data do concurso.");
      return;
    }
    const targetScore =
      form.targetScore.trim() === ""
        ? null
        : Math.max(0, Math.min(100, Number(form.targetScore)));
    if (targetScore !== null && !Number.isFinite(targetScore)) {
      toast.error("Meta inválida. Use um número de 0 a 100.");
      return;
    }
    try {
      const result = await save.mutateAsync({
        id: form.id ?? undefined,
        name,
        date: form.date,
        targetScore,
      });
      const savedId = (result as { id?: string })?.id ?? form.id;
      if (form.makeActive && savedId) {
        await setActive.mutateAsync({ examId: savedId });
      }
      setForm(null);
      invalidate();
      toast.success(form.id ? "Concurso atualizado." : "Concurso cadastrado.");
    } catch {
      return;
    }
  };

  const openEdital = async (view: ConcursoView) => {
    if (!view.isActive) {
      try {
        await setActive.mutateAsync({ examId: view.id });
      } catch {
        return;
      }
    }
    navigate("/edital");
  };

  const renderCard = (view: ConcursoView) => (
    <article
      key={view.id}
      className={`min-w-0 rounded-lg border p-4 ${
        view.isActive
          ? "border-primary/40 bg-primary/5"
          : "border-border/70 bg-secondary/10"
      } ${view.daysRemaining !== null && view.daysRemaining < 0 ? "opacity-75" : ""}`}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-bold leading-snug">
            {view.name}
          </h3>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden />
              {formatConcursoDate(view.date)}
            </span>
            <span aria-hidden>·</span>
            <span className="font-semibold text-foreground">
              {diasLabel(view.daysRemaining)}
            </span>
            {view.targetScore != null && (
              <>
                <span aria-hidden>·</span>
                <span>Meta de {view.targetScore}%</span>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-shrink-0 flex-wrap gap-1.5">
          {view.isTarget && (
            <span className="inline-flex min-h-6 items-center gap-1 rounded-full bg-primary/10 px-2 text-[9px] font-bold uppercase tracking-wider text-primary">
              <Target className="h-3 w-3" aria-hidden />
              Prova do Mentor
            </span>
          )}
          {view.isActive && (
            <span className="inline-flex min-h-6 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--accent-green)_14%,transparent)] px-2 text-[9px] font-bold uppercase tracking-wider text-[var(--accent-green)]">
              <Check className="h-3 w-3" aria-hidden />
              Ativo
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 min-w-0">
        {view.editalRows > 0 ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[11px]">
              <span className="font-semibold">
                Edital vinculado: {view.linkedRows} de {view.editalRows} linhas
                ligadas
              </span>
              {view.coveragePct != null && (
                <span className="font-bold tabular-nums">
                  {view.coveragePct}% de cobertura
                </span>
              )}
            </div>
            <div
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary"
              role="progressbar"
              aria-label={`Cobertura do edital de ${view.name}`}
              aria-valuenow={view.coveragePct ?? 0}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{
                  width: `${Math.min(100, Math.max(0, view.coveragePct ?? 0))}%`,
                }}
              />
            </div>
          </>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            Sem edital vinculado a este concurso.
          </p>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {!view.isActive && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11 px-3 text-[11px]"
            disabled={setActive.isPending}
            onClick={() => setActive.mutate({ examId: view.id })}
          >
            Tornar ativo
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11 px-3 text-[11px]"
          disabled={setActive.isPending}
          onClick={() => void openEdital(view)}
        >
          <BookOpen className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {view.editalRows > 0 ? "Ver edital" : "Vincular edital"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11 px-3 text-[11px]"
          onClick={() => openEdit(view)}
        >
          <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Editar
        </Button>
        {confirmDeleteId === view.id ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="min-h-11 px-3 text-[11px]"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ id: view.id })}
            >
              Confirmar exclusão
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11 px-3 text-[11px]"
              onClick={() => setConfirmDeleteId(null)}
            >
              Cancelar
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="min-h-11 px-3 text-[11px] text-destructive"
            onClick={() => setConfirmDeleteId(view.id)}
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            Excluir
          </Button>
        )}
      </div>
    </article>
  );

  return (
    <section
      id="concursos"
      aria-labelledby="concursos-titulo"
      className="soe-card scroll-mt-24 p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Target
              className="h-4 w-4 flex-shrink-0 text-primary"
              aria-hidden
            />
            <h2
              id="concursos-titulo"
              className="text-[11px] font-bold uppercase tracking-[0.2em]"
            >
              Concursos
            </h2>
          </div>
          <p className="mt-1.5 max-w-2xl text-[11px] leading-relaxed text-muted-foreground">
            Os concursos que você está fazendo e os que ainda vai fazer. A prova
            do Mentor é o concurso ativo; sem ativo, é a próxima prova futura. É
            essa prova que entra no contexto dele.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          className="min-h-11 px-3 text-[11px]"
          onClick={openCreate}
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          Cadastrar concurso
        </Button>
      </div>

      {examsQuery.isLoading ? (
        <p className="mt-4 text-[11px] text-muted-foreground">
          Carregando concursos…
        </p>
      ) : examsQuery.isError ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-[11px] text-muted-foreground">
            Não foi possível carregar os concursos agora.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11 px-3 text-[11px]"
            onClick={() => void examsQuery.refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      ) : views.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-border p-4">
          <p className="text-sm font-bold">Nenhum concurso cadastrado.</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {legacyEditalRows > 0
              ? `Há um edital com ${legacyEditalRows} linhas sem concurso vinculado. Cadastre o concurso para ligar esse edital a uma prova e a uma data.`
              : "Cadastre nome e data da prova para o plano contar os dias restantes, ligar o edital certo e o Mentor saber qual é a sua prova-alvo."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11 px-3 text-[11px]"
              onClick={openCreate}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden />
              Cadastrar concurso
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11 px-3 text-[11px]"
              onClick={() => navigate("/edital")}
            >
              Abrir editais
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {!hasActive && (
            <p className="rounded-lg bg-secondary/30 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              Nenhum concurso está marcado como ativo. Sem essa marca, o Mentor
              usa a próxima prova futura como referência; se não houver prova
              futura, ele fica sem prova-alvo. Use “Tornar ativo” para fixar
              qual edital e qual prova ele deve enxergar.
            </p>
          )}
          {coverageQuery.isError && (
            <p className="text-[11px] text-muted-foreground">
              Os concursos carregaram, mas a cobertura do edital não pôde ser
              lida agora.
            </p>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
            {upcoming.map(renderCard)}
          </div>
          {past.length > 0 && (
            <div>
              <h3 className="mb-2 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                Já passaram
              </h3>
              <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
                {past.map(renderCard)}
              </div>
            </div>
          )}
        </div>
      )}

      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
      >
        <DialogContent className="max-w-[calc(100vw-2rem)] rounded-lg border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {form?.id ? "Editar concurso" : "Cadastrar concurso"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Nome e data da prova. O concurso ativo define o edital em uso e a
              prova que o Mentor enxerga.
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="concurso-nome">Nome do concurso</Label>
                <Input
                  id="concurso-nome"
                  className="min-h-11"
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                  placeholder="Ex: Receita Federal — Analista"
                  autoComplete="off"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="concurso-data">Data da prova</Label>
                  <Input
                    id="concurso-data"
                    type="date"
                    className="min-h-11"
                    value={form.date}
                    onChange={(event) =>
                      setForm({ ...form, date: event.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="concurso-meta">Meta (%) — opcional</Label>
                  <Input
                    id="concurso-meta"
                    type="number"
                    min={0}
                    max={100}
                    className="min-h-11"
                    value={form.targetScore}
                    onChange={(event) =>
                      setForm({ ...form, targetScore: event.target.value })
                    }
                    placeholder="Ex: 70"
                  />
                </div>
              </div>
              <label
                htmlFor="concurso-ativo"
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-[12px]"
              >
                <input
                  id="concurso-ativo"
                  type="checkbox"
                  className="h-5 w-5 flex-shrink-0 accent-[var(--primary)]"
                  checked={form.makeActive}
                  onChange={(event) =>
                    setForm({ ...form, makeActive: event.target.checked })
                  }
                />
                <span>
                  <span className="font-semibold">Concurso ativo</span>
                  <span className="block text-[11px] text-muted-foreground">
                    Edital em uso e prova que o Mentor enxerga.
                  </span>
                </span>
              </label>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 px-4 text-[11px]"
              onClick={() => setForm(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-11 px-4 text-[11px]"
              disabled={save.isPending || setActive.isPending}
              onClick={() => void submit()}
            >
              {save.isPending || setActive.isPending
                ? "Salvando…"
                : form?.id
                  ? "Salvar alterações"
                  : "Cadastrar concurso"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
