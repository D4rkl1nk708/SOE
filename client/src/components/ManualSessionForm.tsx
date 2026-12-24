import { useRef, useState, type FormEvent } from "react";
import { localDayISO } from "@shared/localDay";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { Button } from "./ui/button";

export function ManualSessionForm({ onSaved }: { onSaved: () => void }) {
  const utils = trpc.useUtils();
  const save = trpc.study.recordSession.useMutation({
    onSuccess: () => { void invalidateStudyState(utils, "session"); },
  });
  const [error, setError] = useState("");
  const sending = useRef(false);
  const defaultDate = localDayISO();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) return;
    const data = new FormData(event.currentTarget);
    const started = new Date(`${data.get("date")}T${data.get("time")}`);
    const minutes = Number(data.get("minutes"));
    const questions = Number(data.get("questions"));
    const correct = Number(data.get("correct"));
    if (
      !Number.isFinite(started.getTime()) ||
      started > new Date() ||
      correct > questions
    ) {
      setError("Confira a data da sessão e a quantidade de acertos.");
      return;
    }
    setError("");
    sending.current = true;
    try {
      await save.mutateAsync({
        topicName: String(data.get("topic") || "").trim() || "Sessão livre",
        startedAt: started.toISOString(),
        endedAt: new Date(started.getTime() + minutes * 60_000).toISOString(),
        minutes,
        questions,
        correct,
        accuracy: questions ? (correct / questions) * 100 : 0,
      });
      onSaved();
    } catch {
      setError("Não foi possível salvar a sessão. Tente novamente.");
    } finally {
      sending.current = false;
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium">
        Tópico
        <input
          className="soe-search mt-1 w-full"
          name="topic"
          maxLength={160}
          placeholder="Ex.: Concordância verbal"
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="min-w-0 text-sm">
          Data{" "}
          <input
            className="soe-search mt-1 w-full"
            name="date"
            type="date"
            required
            defaultValue={defaultDate}
            max={defaultDate}
          />
        </label>
        <label className="min-w-0 text-sm">
          Hora{" "}
          <input
            className="soe-search mt-1 w-full"
            name="time"
            type="time"
            required
            defaultValue={new Date().toTimeString().slice(0, 5)}
          />
        </label>
        <label className="min-w-0 text-sm">
          Duração em minutos{" "}
          <input
            className="soe-search mt-1 w-full"
            name="minutes"
            type="number"
            required
            min={1}
            max={1440}
            defaultValue={30}
          />
        </label>
        <label className="min-w-0 text-sm">
          Questões{" "}
          <input
            className="soe-search mt-1 w-full"
            name="questions"
            type="number"
            required
            min={0}
            max={10000}
            defaultValue={0}
          />
        </label>
        <label className="min-w-0 text-sm">
          Acertos{" "}
          <input
            className="soe-search mt-1 w-full"
            name="correct"
            type="number"
            required
            min={0}
            max={10000}
            defaultValue={0}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? "Salvando…" : "Salvar sessão"}
      </Button>
    </form>
  );
}
