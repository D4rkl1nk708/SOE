import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { bankKey } from "@/lib/bankOwner";
import { Button } from "@/components/ui/button";
import {
  BANK_QUEUE_CHANGED,
  BANK_LAST_SAVED,
  acknowledgePendingAttempt,
  mapQuestionToTopic,
  readPendingAttempts,
  readPendingReviews,
  writePendingReviewsAfterFlush,
} from "./bankApi";

export function BankSaveStatus() {
  const utils = trpc.useUtils();
  const { data: user } = trpc.auth.me.useQuery();
  const userId = user?.id;
  const [, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState("");
  useEffect(() => {
    const update = () => refresh((n) => n + 1);
    window.addEventListener(BANK_QUEUE_CHANGED, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(BANK_QUEUE_CHANGED, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  if (!userId) return null;

  const attempts = readPendingAttempts(userId);
  const reviews = readPendingReviews(userId);
  let last = "";
  try {
    last = localStorage.getItem(bankKey(BANK_LAST_SAVED, userId)) ?? "";
  } catch {}
  const retry = async () => {
    setBusy(true);
    setDetail("");
    try {
      const { topics, disciplines } = await utils.client.topic.list.query();
      let failed = 0;
      for (const entry of attempts) {
        const {
          _disciplina,
          _assunto,
          _at,
          _guidedTopic,
          _fixedMapping,
          ...payload
        } = entry;
        const selected = topics.find((t) => t.id === _guidedTopic);
        const mapping =
          _guidedTopic == null
            ? mapQuestionToTopic(
                {
                  disciplina: payload.bankDisciplina ?? _disciplina ?? "",
                  assunto: payload.bankAssunto ?? _assunto,
                },
                disciplines,
                topics,
              )
            : selected;
        try {
          await utils.client.study.recordAttempt.mutate({
            ...payload,
            questionId: payload.questionId,
            answered: payload.answered,
            correct: payload.correct,
            confidence: payload.confidence ?? null,
            source: payload.source === "simulado" ? "simulado" : "base",
            topicId: _fixedMapping
              ? (payload.topicId ?? null)
              : ((mapping &&
                  ("topicId" in mapping ? mapping.topicId : mapping.id)) ??
                null),
            disciplineId: _fixedMapping
              ? payload.disciplineId
              : mapping?.disciplineId,
          });
          acknowledgePendingAttempt(entry.attemptId, userId);
        } catch {
          failed++;
        }
      }
      const remaining: typeof reviews = [];
      for (const review of reviews) {
        const { queuedAt, ...payload } = review;
        void queuedAt;
        try {
          await utils.client.study.upsertQuestionReview.mutate(payload);
        } catch {
          failed++;
          remaining.push(review);
        }
      }
      writePendingReviewsAfterFlush(reviews, remaining, userId);
      setDetail(
        failed
          ? "Alguns registros aguardam confirmação. Confira a conexão com o banco do perfil e tente novamente."
          : "Todos os registros foram confirmados.",
      );
      void invalidateStudyState(utils, "attempt");
      void utils.study.listBaseAttempts.invalidate();
    } catch {
      setDetail(
        "O banco do perfil está indisponível. A fila permanece neste aparelho.",
      );
    } finally {
      setBusy(false);
      refresh((n) => n + 1);
    }
  };
  return (
    <section
      className="soe-card space-y-2 p-4"
      id="respostas-pendentes"
      aria-label="Gravação de respostas"
    >
      <h2 className="font-semibold">Gravação de respostas</h2>
      <p className="text-sm text-muted-foreground">
        {attempts.length} respostas e {reviews.length} revisões aguardam
        confirmação neste aparelho.
      </p>
      <p className="text-xs text-muted-foreground">
        {last
          ? "Última confirmação em " + new Date(last).toLocaleString("pt-BR")
          : "Nenhuma confirmação registrada neste aparelho."}
      </p>
      {(attempts.length > 0 || reviews.length > 0) && (
        <Button onClick={() => void retry()} disabled={busy}>
          {busy ? "Reenviando…" : "Reenviar pendências"}
        </Button>
      )}
      {detail && (
        <p role="status" className="text-sm">
          {detail}
        </p>
      )}
    </section>
  );
}
