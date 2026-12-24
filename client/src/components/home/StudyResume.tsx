import { trpc } from "@/lib/trpc";
import { Play, ClipboardCheck } from "lucide-react";
import { Link } from "wouter";
import { readSavedTrainSession, readMockDraftSummary } from "@/lib/questionDrafts";

export function StudyResume({ examOnly = false }: { examOnly?: boolean }) {
  const userId = trpc.auth.me.useQuery().data?.id;
  if (!userId) return null;
  const training = examOnly ? null : readSavedTrainSession(userId);
  const exam = readMockDraftSummary(userId);
  if (!training && !exam) return null;

  return (
    <section className="modern-only soe-resume" aria-label="Estudos em andamento">
      {training && (
        <div className="soe-resume-row">
          <Play size={20} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2>Treino em andamento</h2>
            <p>Questão {training.index + 1} de {training.ids.length}</p>
          </div>
          <Link className="soe-resume-action" href="/questoes?retomar=treino">Continuar treino</Link>
        </div>
      )}
      {exam && (
        <div className="soe-resume-row">
          <ClipboardCheck size={20} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2>Simulado em andamento</h2>
            <p>{exam.answered} de {exam.total} respondidas</p>
          </div>
          <Link className="soe-resume-action" href="/questoes?retomar=simulado">Continuar simulado</Link>
        </div>
      )}
    </section>
  );
}
