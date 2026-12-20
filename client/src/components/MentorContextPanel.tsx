import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import type {
  MentorContextSource,
  MentorFullContext,
  MentorWeeklyPriority,
} from "@shared/mentorContext";
import { diasLabel, formatConcursoDate } from "@/components/ConcursosPlano";

export type MentorExamView = MentorFullContext["exam"];

/**
 * Painel "O que o Mentor vê": as fontes reais que alimentam o contexto do
 * chat e os sinais proativos, com contagem e última atualização. Fonte sem
 * dado aparece como sem dado, para o aluno saber o que falta registrar.
 * A prova é a mesma do contexto do Mentor, pela definição única de
 * `selectMentorExam` (ativo; sem ativo, a próxima futura; senão nenhuma).
 */
export function MentorContextSources({
  sources,
  weeklyPriorities,
  exam,
  totalConcursos,
  onOpenConcursos,
}: {
  sources: MentorContextSource[];
  weeklyPriorities?: MentorWeeklyPriority[];
  exam?: MentorExamView;
  totalConcursos?: number;
  onOpenConcursos?: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="rounded-md border border-primary/30 bg-primary/5 px-2.5 py-2">
        <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary">
          Concursos · prova que o Mentor vê
        </p>
        {exam ? (
          <>
            <p className="mt-1 break-words text-[12px] font-semibold leading-snug text-foreground">
              {exam.name}
            </p>
            <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
              {exam.date
                ? `${formatConcursoDate(exam.date)} · ${diasLabel(exam.daysRemaining)}`
                : "Sem data cadastrada"}
              {exam.targetScore != null
                ? ` · meta de ${exam.targetScore}%`
                : " · sem meta cadastrada"}
              {exam.selection === "next"
                ? " · próxima prova (nenhum concurso marcado como ativo)"
                : exam.selection === "active"
                  ? " · concurso ativo"
                  : ""}
            </p>
          </>
        ) : (
          <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
            {totalConcursos != null && totalConcursos > 0
              ? "Nenhum concurso ativo nem prova futura: o Mentor está sem prova-alvo. Marque um concurso como ativo em Plano · Concursos."
              : "Nenhum concurso cadastrado. Sem nome e data de prova, o Mentor não tem prova-alvo para usar no plano."}
          </p>
        )}
        {totalConcursos != null && totalConcursos > 1 && (
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
            {totalConcursos} concursos cadastrados; a prova acima é a que entra
            no contexto do Mentor.
          </p>
        )}
        {onOpenConcursos && (
          <button
            type="button"
            onClick={onOpenConcursos}
            className="mt-1 inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline"
          >
            {exam
              ? "Ver e trocar em Plano · Concursos"
              : "Cadastrar em Plano · Concursos"}
          </button>
        )}
      </div>
      {sources.map((source) => (
        <div
          key={source.id}
          className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2"
        >
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11.5px] font-semibold leading-snug text-foreground/90">
              {source.label}
            </p>
            <b className="text-[11.5px] text-foreground">
              {source.status === "error" ? "—" : source.count}
            </b>
          </div>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
            {source.detail}
          </p>
          {source.updatedAt && (
            <p className="mt-0.5 text-[9.5px] text-muted-foreground">
              atualizado em{" "}
              {new Date(source.updatedAt).toLocaleDateString("pt-BR")}
            </p>
          )}
        </div>
      ))}
      {weeklyPriorities && weeklyPriorities.length > 0 && (
        <div className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2">
          <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary/80">
            Prioridades da semana
          </p>
          <ul className="mt-1 space-y-1">
            {weeklyPriorities.map((priority) => (
              <li
                key={priority.discipline}
                className="text-[10.5px] leading-relaxed text-muted-foreground"
              >
                <b className="text-foreground/90">{priority.discipline}</b>{" "}
                (prioridade {priority.score}): {priority.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function MentorContextPanel() {
  const [, navigate] = useLocation();
  const overview = trpc.mentor.contextOverview.useQuery(undefined, {
    staleTime: 30_000,
  });
  const exams = trpc.exam.list.useQuery(undefined, { staleTime: 30_000 });
  if (overview.isLoading) {
    return <p className="text-[11px] text-muted-foreground">Carregando...</p>;
  }
  if (!overview.data) {
    return (
      <div className="space-y-1">
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Não consegui montar o contexto agora. Isso é falha de leitura, não
          quer dizer que seus dados estejam vazios. Suas conversas continuam
          guardadas.
        </p>
        <button
          type="button"
          onClick={() => void overview.refetch()}
          className="inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline"
        >
          Tentar de novo
        </button>
      </div>
    );
  }
  return (
    <MentorContextSources
      sources={overview.data.sources}
      weeklyPriorities={overview.data.plan.weeklyPriorities}
      exam={overview.data.exam}
      totalConcursos={exams.data?.length}
      onOpenConcursos={() => navigate("/plan#concursos")}
    />
  );
}
