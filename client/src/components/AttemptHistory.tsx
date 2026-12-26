import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import type { QuestionAttempt } from "@shared/types";

export function AttemptHistory() {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState<QuestionAttempt | null>(null);
  const [topicId, setTopicId] = useState("");
  const [correct, setCorrect] = useState(false);
  const list = trpc.study.attemptsForHistory.useQuery(
    {
      offset: page * 20,
      limit: 20,
    },
    { enabled: open },
  );
  const { data: catalogue } = trpc.topic.list.useQuery({}, { enabled: open });
  const update = trpc.study.editAttempt.useMutation({
    onSuccess: async () => {
      setEdit(null);
      toast.success("Tentativa atualizada.");
      await Promise.all([
        invalidateStudyState(utils, "attempt"),
        utils.study.attemptsForHistory.invalidate(),
        utils.study.listBaseAttempts.invalidate(),
        utils.study.recentSessions.invalidate(),
        utils.study.ledger.invalidate(),
        utils.study.questionHistory.invalidate(),
      ]);
    },
    onError: (error) => toast.error(error.message),
  });
  const start = (attempt: QuestionAttempt) => {
    setEdit(attempt);
    setTopicId(String(attempt.topicId ?? ""));
    setCorrect(attempt.correct);
  };
  return (
    <details
      className="soe-card space-y-3 p-4"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Tentativas de questões
      </summary>
      {list.isError && (
        <Button variant="outline" onClick={() => void list.refetch()}>
          Recarregar tentativas
        </Button>
      )}
      {!list.data?.items.length && (
        <p className="text-sm text-muted-foreground">
          {list.isPending
            ? "Carregando tentativas…"
            : "Nenhuma tentativa disponível nesta página."}
        </p>
      )}
      <ul className="divide-y divide-border">
        {list.data?.items.map((attempt) => (
          <li
            key={attempt.id}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <div className="min-w-0 text-sm">
              <p>
                {catalogue?.topics.find((topic) => topic.id === attempt.topicId)
                  ?.name ??
                  attempt.bankAssunto ??
                  "Sem tópico"}{" "}
                · {attempt.correct ? "Acerto" : "Erro"}
              </p>
              <p className="text-xs text-muted-foreground">
                {new Date(attempt.createdAt).toLocaleString("pt-BR")}{" "}
                {attempt.questionId
                  ? "· " + attempt.questionId.replace(/^base:/, "#")
                  : ""}
                {attempt.correction && !attempt.correction.undone
                  ? " · Editada"
                  : ""}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => start(attempt)}>
              Editar tentativa
            </Button>
          </li>
        ))}
      </ul>
      {(page > 0 || (list.data?.total ?? 0) > 20) && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!page}
            onClick={() => setPage((p) => p - 1)}
          >
            Anteriores
          </Button>
          <Button
            variant="outline"
            disabled={(page + 1) * 20 >= (list.data?.total ?? 0)}
            onClick={() => setPage((p) => p + 1)}
          >
            Próximas
          </Button>
        </div>
      )}
      <Dialog
        open={Boolean(edit)}
        onOpenChange={(open) => {
          if (!open && !update.isPending) setEdit(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Editar tentativa</DialogTitle>
          <DialogDescription>
            A alteração entra no desempenho do perfil e no histórico da sessão
            vinculada.
          </DialogDescription>
          <label className="grid gap-1 text-sm">
            Resultado
            <select
              className="min-h-11 rounded-md border border-border bg-background px-2"
              value={correct ? "correct" : "wrong"}
              onChange={(event) => setCorrect(event.target.value === "correct")}
            >
              <option value="correct">Acerto</option>
              <option value="wrong">Erro</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Tópico
            <select
              className="min-h-11 rounded-md border border-border bg-background px-2"
              value={topicId}
              onChange={(event) => setTopicId(event.target.value)}
            >
              <option value="">Sem tópico</option>
              {catalogue?.topics.map((topic) => (
                <option key={topic.id} value={topic.id}>
                  {
                    catalogue.disciplines.find(
                      (d) => d.id === topic.disciplineId,
                    )?.name
                  }{" "}
                  · {topic.name}
                </option>
              ))}
            </select>
          </label>
          {edit && (
            <div className="flex flex-wrap justify-end gap-2">
              {edit.correction && !edit.correction.undone && (
                <Button
                  variant="outline"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({
                      id: edit.id,
                      topicId: edit.topicId,
                      correct: edit.correct,
                      undo: true,
                    })
                  }
                >
                  Desfazer correção
                </Button>
              )}
              <Button
                disabled={update.isPending}
                onClick={() =>
                  update.mutate({
                    id: edit.id,
                    topicId: topicId ? Number(topicId) : null,
                    correct,
                  })
                }
              >
                Salvar correção
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </details>
  );
}
