import { trpc } from "@/lib/trpc";
import type { MentorContextSource, MentorWeeklyPriority } from "@shared/mentorContext";

/**
 * Painel "O que o Mentor vê": as fontes reais que alimentam o contexto do
 * chat e os sinais proativos, com contagem e última atualização. Fonte sem
 * dado aparece como sem dado, para o aluno saber o que falta registrar.
 */
export function MentorContextSources({
  sources,
  weeklyPriorities,
}: {
  sources: MentorContextSource[];
  weeklyPriorities?: MentorWeeklyPriority[];
}) {
  return (
    <div className="space-y-2">
      {sources.map((source) => (
        <div
          key={source.id}
          className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2"
        >
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11.5px] font-semibold leading-snug text-foreground/90">
              {source.label}
            </p>
            <b className="text-[11.5px] text-foreground">{source.count}</b>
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
  const overview = trpc.mentor.contextOverview.useQuery(undefined, {
    staleTime: 30_000,
  });
  if (overview.isLoading) {
    return <p className="text-[11px] text-muted-foreground">Carregando...</p>;
  }
  if (!overview.data) {
    return (
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Não consegui montar o contexto agora. Suas conversas continuam
        guardadas.
      </p>
    );
  }
  return (
    <MentorContextSources
      sources={overview.data.sources}
      weeklyPriorities={overview.data.plan.weeklyPriorities}
    />
  );
}
