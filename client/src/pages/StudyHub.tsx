import { StudyResume } from "@/components/home/StudyResume";
import { useState } from "react";
import { Link } from "wouter";
import { format } from "date-fns";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  BookOpen,
  Globe,
  ListChecks,
  RefreshCw,
  ClipboardList,
  ChevronRight,
  ClipboardX,
  FileText,
  Layers,
  NotebookPen,
  Play,
  Sheet,
  SlidersHorizontal,
} from "lucide-react";
import { PageTitle, Card, SectionLabel } from "@/components/apple";
import { BrowserCadernoImport } from "@/components/BrowserCadernoImport";
import { QueryError } from "@/components/QueryState";
import { trpc } from "@/lib/trpc";
import { openBrowser } from "@/lib/openBrowser";
import { countDuePendingRevisions } from "@shared/pendingCounts";

function HubTile({
  to,
  icon: Icon,
  title,
  description,
  color,
  count,
  onClick,
}: {
  to?: string;
  icon: LucideIcon;
  title: string;
  description: string;
  color?: string;
  count?: string;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <div className="flex items-start justify-between">
        <span className="soe-hub-icon grid h-9 w-9 place-items-center rounded-[10px] bg-primary/10 text-primary"
          style={color ? { color, backgroundColor: `color-mix(in srgb, ${color} 14%, var(--card))` } : undefined}>
          <Icon size={17} />
        </span>
        {count && (
          <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
            {count}
          </span>
        )}
      </div>
      <div className="soe-hub-title mt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
            {title}
          </h3>
          <ChevronRight
            size={14}
            className="shrink-0 text-muted-foreground/60"
          />
        </div>
        <p className="soe-hub-description mt-0.5 text-[11.5px] leading-4 text-muted-foreground">
          {description}
        </p>
      </div>
    </>
  );

  const className =
    "soe-hub-tile apple-card flex flex-col p-4 text-left transition-colors hover:bg-secondary/30";

  if (to) {
    return (
      <Link href={to} className={className}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {inner}
    </button>
  );
}

export default function StudyHub() {
  const [importOpen, setImportOpen] = useState(false);
  const statsQuery = trpc.dashboard.getStats.useQuery();
  const revisionsQuery = trpc.revision.list.useQuery({ completed: false });
  const errorsQuery = trpc.questionError.list.useQuery({ limit: 200 });
  const examsQuery = trpc.mockExam.list.useQuery();
  const { data: pushTokenData } = trpc.import.getICalUrl.useQuery();
  const stats = statsQuery.data;
  const revisions = revisionsQuery.data;
  const errorsPage = errorsQuery.data;
  const exams = examsQuery.data;
  const countQueries = [statsQuery, revisionsQuery, errorsQuery, examsQuery];
  const countsError = countQueries.some((q) => q.isError && !q.data);

  const today = format(new Date(), "yyyy-MM-dd");
  // Contagem desconhecida (carregando ou erro sem cache) não é zero: os
  // selos mostram "—" em vez de "em dia"/"nenhuma" inventados.
  // Pendente = vencida ou de hoje, sem concluídas (definição única;
  // antes concluída de hoje também contava como "vencida").
  const revisionCount = revisions
    ? countDuePendingRevisions(revisions as any[], today)
    : null;
  const errorCount = errorsPage
    ? ((errorsPage as any)?.total ?? errorsPage?.items?.length ?? 0)
    : null;
  const disciplineCount = stats?.disciplineStats?.length ?? null;
  const examCount = exams?.length ?? null;

  const openBrowserPanel = () => {
    void openBrowser(pushTokenData?.token || "");
  };

  return (
    <div className="soe-study-hub mx-auto w-full max-w-[1160px] space-y-6 pb-12">
      <PageTitle
        title="Estudar"
        subtitle="Praticar, revisar e consultar o conteúdo do seu edital."
        actions={
          <>
            <Link
              href="/profile"
              className="flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-card px-4 text-[12.5px] font-medium text-foreground transition-colors hover:bg-secondary/60"
            >
              <SlidersHorizontal size={14} /> Personalizar
            </Link>
            <Link
              href="/questoes"
              className="flex h-9 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Play size={14} /> Questões
            </Link>
          </>
        }
      />

      <StudyResume />
      {countsError && (
        <QueryError
          message="Não foi possível carregar as contagens desta tela."
          onRetry={() => {
            for (const q of countQueries) void q.refetch();
          }}
        />
      )}

      {/* Ferramenta principal: o Browser continua sendo o centro do fluxo. */}
      <Card
        className="soe-browser-panel overflow-hidden"
        style={{
          background: "var(--primary-bg-subtle)",
          borderColor: "transparent",
        }}
      >
        <div className="flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[11px] bg-card text-primary">
              <BookOpen size={21} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                Treino Browser
              </h2>
              <p className="mt-0.5 max-w-2xl text-[12.5px] leading-5 text-muted-foreground">
                Abra o Browser pelo SOE; cada acerto e erro entra no histórico
                automaticamente, sem preencher nada.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 md:justify-end">
            <button
              type="button"
              onClick={openBrowserPanel}
              className="flex h-9 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Play size={14} /> Abrir Browser
            </button>
            <Link
              href="/question-session"
              className="flex h-9 items-center gap-1 rounded-[10px] px-2 text-[12.5px] font-medium text-primary hover:underline"
            >
              Ver sessão <ArrowRight size={13} />
            </Link>
          </div>
        </div>
      </Card>

      <section className="soe-practice-section space-y-2.5">
        <SectionLabel
          action={
            <span className="text-[11px] text-muted-foreground">
              6 ferramentas
            </span>
          }
        >
          Praticar
        </SectionLabel>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <HubTile
            to="/questoes"
            icon={ListChecks} color="#779fe6"
            title="Questões"
            description="Questões oficiais offline da base própria: filtrar por disciplina, banca e assunto, treinar e simular."
            count="base própria"
          />
          <HubTile
            to="/revisions"
            icon={RefreshCw} color="#33a99a"
            title="Revisões"
            description="O que está vencido ou vence hoje."
            count={
              revisionCount === null
                ? "—"
                : revisionCount
                  ? `${revisionCount.toLocaleString("pt-BR")} pendentes`
                  : "em dia"
            }
          />
          <HubTile
            to="/flashcards"
            icon={Layers} color="#ad8be9"
            title="Flashcards"
            description="Revisão ativa em sessões curtas."
          />
          <HubTile
            to="/mock-exams"
            icon={ClipboardList} color="#dd9855"
            title="Simulados"
            description="Provas completas, em papel ou na tela."
            count={
              examCount === null
                ? "—"
                : examCount
                  ? `${examCount} feitos`
                  : "novo"
            }
          />
          <HubTile
            to="/question-errors"
            icon={ClipboardX} color="#e37a91"
            title="Questões erradas"
            description="Erros que ainda precisam de atenção."
            count={
              errorCount === null
                ? "—"
                : errorCount
                  ? `${errorCount} abertas`
                  : "nenhuma"
            }
          />
          <HubTile
            to="/question-session"
            icon={Globe} color="#779fe6"
            title="Treino Browser"
            description="Captura automática da sessão no Browser."
            count="ativo"
          />
        </div>
      </section>

      <section className="space-y-2.5">
        <SectionLabel
          action={
            <span className="text-[11px] text-muted-foreground">4 áreas</span>
          }
        >
          Conteúdo
        </SectionLabel>
        <div className="soe-content-tiles grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <HubTile
            to="/ler"
            icon={FileText}
            title="Ler PDF"
            description="Continue a leitura e estude um trecho."
          />
          <HubTile
            to="/disciplines"
            icon={BookOpen} color="#33a99a"
            title="Disciplinas"
            description={`${disciplineCount || "Suas"} matérias e prioridades.`}
          />
          <HubTile
            to="/edital"
            icon={Sheet} color="#dd9855"
            title="Editais"
            description="Estrutura, cargos e pesos do concurso."
          />
          <HubTile
            to="/notes"
            icon={NotebookPen} color="#ad8be9"
            title="Anotações"
            description="Notas ligadas ao conteúdo estudado."
          />
        </div>
      </section>

      <details className="group rounded-[12px] border border-border bg-card/60 px-4 py-3">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[12px] font-medium text-muted-foreground">
          Mais ferramentas
          <span className="transition-transform group-open:rotate-90">
            <ChevronRight size={14} />
          </span>
        </summary>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="rounded-[9px] border border-border px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
          >
            Importar caderno do Browser
          </button>
          {[
            // v6.9.10: o modo leitura só existia na barra lateral do desktop;
            // no celular não havia como chegar nele (nem no importar PDF).
            { href: "/ler", label: "Ler PDF" },
            { href: "/history", label: "Histórico" },
            { href: "/statistics", label: "Estatísticas" },
            { href: "/simulado?legado=1", label: "Simulado rápido (legado)" },
            { href: "/lab", label: "Lab (legado)" },
            { href: "/profile", label: "Configurações" },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-[9px] border border-border px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </div>
      </details>

      <BrowserCadernoImport open={importOpen} onOpenChange={setImportOpen} />
    </div>
  );
}
