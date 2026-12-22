import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import type {
  MentorContextSource,
  MentorFullContext,
  MentorWeeklyPriority,
} from "@shared/mentorContext";
import { diasLabel, formatConcursoDate } from "@/components/ConcursosPlano";
import {
  buildActionPreview,
  buildPresenceStatus,
  orderAtBoundary,
  type BoundaryContext,
  type PresenceSignal,
} from "@shared/mentorPresence";
import { MentorAgendaPanel } from "@/components/MentorAgendaPanel";

/**
 * Minutos sugeridos a partir da prioridade (score 0..100): bloco de estudo
 * de 15 a 45 min, maior onde a prioridade é maior. É sugestão derivada da
 * prioridade, não custo medido — o preview declara isso na base.
 */
export function suggestedMinutesForPriority(score: number): number {
  const normalized = Math.min(100, Math.max(0, score)) / 100;
  return Math.round(15 + 30 * normalized);
}

/**
 * Sinal de presença/preview de uma prioridade da semana. Benefício só é
 * estimado com base medida (acerto em pelo menos 5 questões): fraqueza
 * medida × incidência relativa entre as prioridades exibidas. Sem base,
 * `expectedBenefit` fica ausente e o preview declara "sem estimativa" em
 * vez de inventar número.
 */
export function priorityPresenceSignal(
  priority: MentorWeeklyPriority,
  priorities: MentorWeeklyPriority[],
): PresenceSignal {
  const maxScore = Math.max(1, ...priorities.map((row) => row.score));
  const hasMeasuredBase = priority.accuracy != null && priority.questions >= 5;
  const maxIncidencia = Math.max(
    0,
    ...priorities.map((row) => row.incidenciaPct ?? 0),
  );
  const incidenciaRelative =
    priority.incidenciaPct != null && maxIncidencia > 0
      ? priority.incidenciaPct / maxIncidencia
      : null;
  const weakness =
    priority.accuracy == null
      ? null
      : Math.min(1, Math.max(0, (100 - priority.accuracy) / 100));
  const expectedBenefit =
    hasMeasuredBase && weakness != null
      ? weakness * (incidenciaRelative ?? 0.5)
      : undefined;
  return {
    id: `prioridade-${priority.discipline}`,
    label: priority.discipline,
    reason: priority.reason,
    subject: priority.discipline,
    strength: priority.score / maxScore,
    actionLabel: `Estudar ${priority.discipline}`,
    estimatedMinutes: suggestedMinutesForPriority(priority.score),
    expectedBenefit,
    benefitBasis:
      expectedBenefit != null
        ? `acerto de ${priority.accuracy}% em ${priority.questions} questões` +
          (priority.incidenciaPct != null
            ? `, incidência de ${priority.incidenciaPct}%`
            : ", sem incidência registrada (peso neutro)") +
          "; custo é sugestão pela prioridade, não medição"
        : undefined,
  };
}

/**
 * Prioridades exibidas ordenadas pela fronteira de atividade (A3): a
 * matéria da fronteira vem primeiro, depois a força (score). Fronteira só
 * ordena — todas as prioridades continuam na lista.
 */
export function orderWeeklyPriorities(
  priorities: MentorWeeklyPriority[],
  boundary: BoundaryContext = { boundary: "nenhuma" },
): MentorWeeklyPriority[] {
  const byId = new Map(priorities.map((row) => [row.discipline, row]));
  return orderAtBoundary(
    priorities.map((priority) => priorityPresenceSignal(priority, priorities)),
    boundary,
  ).map((ranked) => byId.get(ranked.signal.subject!)!);
}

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
  onOpenPlan,
  boundary,
}: {
  sources: MentorContextSource[];
  weeklyPriorities?: MentorWeeklyPriority[];
  exam?: MentorExamView;
  totalConcursos?: number;
  onOpenConcursos?: () => void;
  /** Navegação real para o Plano, onde a ação proposta é executada. */
  onOpenPlan?: () => void;
  /** Fronteira de atividade atual; só ordena as prioridades exibidas. */
  boundary?: BoundaryContext;
}) {
  const orderedPriorities = weeklyPriorities
    ? orderWeeklyPriorities(weeklyPriorities, boundary)
    : undefined;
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
      {(() => {
        const top = orderedPriorities?.[0];
        const signal = top
          ? priorityPresenceSignal(top, orderedPriorities!)
          : null;
        const presence = buildPresenceStatus({
          mode: "livre",
          watching: signal,
        });
        const preview = signal ? buildActionPreview(signal, "livre") : null;
        return (
          <div className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2">
            <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary/80">
              Presença do Mentor
            </p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
              {presence.text}
            </p>
            {preview && (
              <>
                <ul className="mt-0.5 space-y-0.5">
                  {preview.lines.map((line) => (
                    <li
                      key={line}
                      className="text-[10.5px] leading-relaxed text-muted-foreground"
                    >
                      {line}
                    </li>
                  ))}
                </ul>
                <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
                  Os minutos são sugestão derivada da prioridade (bloco de 15–45
                  min), não custo medido.
                </p>
                {preview.expectedBenefit == null && (
                  <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
                    Benefício sem estimativa: ainda não há base medida
                    suficiente nesta matéria para prometer ganho.
                  </p>
                )}
                {onOpenPlan && (
                  <button
                    type="button"
                    onClick={onOpenPlan}
                    className="mt-1 inline-flex min-h-11 items-center text-[11px] font-semibold text-primary underline-offset-2 hover:underline"
                  >
                    Ir para o Plano
                  </button>
                )}
              </>
            )}
          </div>
        );
      })()}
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
      {orderedPriorities && orderedPriorities.length > 0 && (
        <div className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2">
          <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary/80">
            Prioridades da semana
          </p>
          <ul className="mt-1 space-y-1">
            {orderedPriorities.map((priority) => (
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
    <div className="space-y-2">
      <MentorContextSources
        sources={overview.data.sources}
        weeklyPriorities={overview.data.plan.weeklyPriorities}
        exam={overview.data.exam}
        totalConcursos={exams.data?.length}
        onOpenConcursos={() => navigate("/plan#concursos")}
        onOpenPlan={() => navigate("/plan")}
      />
      {/* Agenda negociável + plano/propostas/decisão SRL + provocação. */}
      <MentorAgendaPanel />
    </div>
  );
}
