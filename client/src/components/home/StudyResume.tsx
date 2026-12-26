import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Play, ClipboardCheck } from "lucide-react";
import { Link } from "wouter";
import {
  readSavedTrainSession,
  readMockDraftSummary,
} from "@/lib/questionDrafts";

function MockClock({ deadline }: { deadline: number }) {
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  if (!seconds) return <span className="text-xs text-muted-foreground">Tempo encerrado</span>;
  const face = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
  return <span className="text-xs tabular-nums text-primary" aria-label={`Tempo restante ${face}`}>{face}</span>;
}

export function StudyResume({ examOnly = false }: { examOnly?: boolean }) {
  const userId = trpc.auth.me.useQuery().data?.id;
  const { data } = trpc.dashboard.getStats.useQuery();
  const synced = data?.settings?.studyContinuity?.drafts;
  if (!userId) return null;
  const training = examOnly ? null : readSavedTrainSession(userId);
  const exam = readMockDraftSummary(userId);
  if (!training && !exam && !synced?.train?.value && !synced?.mock?.value) return null;

  return (
    <section
      className="modern-only soe-resume"
      aria-label="Estudos em andamento"
    >
      {!training && !examOnly && synced?.train?.value && <Link className="soe-resume-action" href="/questoes">Retomar treino sincronizado</Link>}
      {!exam && synced?.mock?.value && <Link className="soe-resume-action" href="/questoes?retomar=simulado-sinc">Retomar simulado sincronizado</Link>}
      {training && (
        <div className="soe-resume-row">
          <Play size={20} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2>Treino em andamento</h2>
            <p>
              {training.score.answered} de {training.ids.length} respondidas
            </p>
            <progress
              className="soe-stat-progress mt-2"
              value={training.score.answered}
              max={training.ids.length}
              aria-label="Progresso do treino"
            />
          </div>
          <Link className="soe-resume-action" href="/questoes?retomar=treino">
            Continuar treino
          </Link>
        </div>
      )}
      {exam && (
        <div className="soe-resume-row">
          <ClipboardCheck size={20} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex justify-between gap-2">
              <h2>{exam.title || "Simulado em andamento"}</h2>
              {exam.deadline && <MockClock deadline={exam.deadline}/>}
            </div>
            <p>
              {exam.answered} de {exam.total} respondidas
            </p>
            <progress
              className="soe-stat-progress mt-2"
              value={exam.answered}
              max={exam.total}
              aria-label="Progresso do simulado"
            />
          </div>
          <Link className="soe-resume-action" href="/questoes?retomar=simulado">
            Continuar simulado
          </Link>
        </div>
      )}
    </section>
  );
}
