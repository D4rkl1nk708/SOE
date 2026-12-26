import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateStudyState } from "@/lib/studyState";
import { addLocalDays, localDayISO } from "@shared/localDay";
import { previewWeekReplan } from "@shared/weekReplan";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export function WeekReplan({
  minutes,
  examDate,
}: {
  minutes: number;
  examDate?: string;
}) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [budgets, setBudgets] = useState<number[] | null>(null);
  const [cutoff, setCutoff] = useState<string | undefined>(undefined);
  const [fixed, setFixed] = useState<Set<number>>(new Set());
  const [show, setShow] = useState(false);
  const { data: revisions } = trpc.revision.list.useQuery(undefined, {
    enabled: open,
  });
  const { data: topics } = trpc.topic.list.useQuery({}, { enabled: open });
  const today = localDayISO();
  const week = budgets ?? Array<number>(7).fill(minutes);
  const titles = useMemo(
    () => new Map(topics?.topics.map((topic) => [topic.id, topic.name]) ?? []),
    [topics],
  );
  const preview = previewWeekReplan(
    revisions ?? [],
    today,
    week,
    fixed,
    cutoff ?? examDate,
  );
  const changed = preview.plan
    .filter((row) => row.from !== row.to)
    .map(({ id, from, to }) => ({ id, from, to }));
  const apply = trpc.study.applyWeekReplan.useMutation({
    onSuccess: async (result) => {
      toast.success(result.moved + " revisões reagendadas.");
      setShow(false);
      await invalidateStudyState(utils, "revision");
    },
    onError: (error) => {
      toast.error(error.message);
      void utils.revision.list.invalidate();
    },
  });
  const label = (date: string) =>
    new Date(date + "T12:00:00").toLocaleDateString("pt-BR", {
      weekday: "short",
      day: "numeric",
      month: "numeric",
    });
  return (
    <details
      className="soe-card space-y-3 p-4"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Replanejar revisões da semana
      </summary>
      {open && (
        <>
          <label className="grid max-w-xs gap-1 text-sm">
            Limite da prova{" "}
            <input
              type="date"
              value={cutoff ?? examDate ?? ""}
              className="min-h-11 rounded border border-border bg-background px-2"
              onChange={(event) => {
                setCutoff(event.target.value);
                setShow(false);
              }}
            />
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {week.map((budget, day) => (
              <label key={day} className="grid min-w-0 gap-1 text-xs">
                {label(addLocalDays(today, day))} (min)
                <input
                  type="number"
                  min={0}
                  max={720}
                  value={budget}
                  onChange={(event) => {
                    const value = Math.max(
                      0,
                      Math.min(720, Number(event.target.value)),
                    );
                    setBudgets(
                      week.map((prev, index) => (index === day ? value : prev)),
                    );
                    setShow(false);
                  }}
                  className="min-h-11 min-w-0 rounded border border-border bg-background px-2"
                />
              </label>
            ))}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer">
              Fixar revisões na data atual
            </summary>
            <div className="max-h-48 space-y-1 overflow-auto">
              {(revisions ?? [])
                .filter(
                  (row) =>
                    !row.completed &&
                    !row.ignored &&
                    row.scheduledDate >= today &&
                    row.scheduledDate <= addLocalDays(today, 6),
                )
                .map((row) => (
                  <label
                    className="flex min-h-9 items-center gap-2"
                    key={row.id}
                  >
                    <input
                      type="checkbox"
                      checked={fixed.has(row.id)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setFixed(
                          (prev) =>
                            new Set(
                              checked
                                ? [...prev, row.id]
                                : [...prev].filter((id) => id !== row.id),
                            ),
                        );
                        setShow(false);
                      }}
                    />{" "}
                    {titles.get(row.topicId) ?? "Revisão"} ·{" "}
                    {label(row.scheduledDate)}
                  </label>
                ))}
            </div>
          </details>
          <Button
            variant="outline"
            onClick={() => setShow(true)}
            disabled={!revisions}
          >
            Ver prévia
          </Button>
          {show && (
            <div className="space-y-3">
              <ul
                className="space-y-1 text-sm"
                aria-label="Tempo planejado por dia"
              >
                {preview.dates.map((day) => (
                  <li key={day.date}>
                    {label(day.date)} · {day.used}/{day.budget} min
                    {day.used > day.budget && " · itens fixos excedem o tempo"}
                  </li>
                ))}
              </ul>
              <ul
                className="max-h-32 overflow-auto text-sm"
                aria-label="Revisões que mudam de data"
              >
                {preview.plan
                  .filter((row) => row.from !== row.to)
                  .map((row) => (
                    <li key={row.id}>
                      {titles.get(row.topicId) ?? "Revisão"} · {label(row.from)}{" "}
                      → {label(row.to)}
                    </li>
                  ))}
              </ul>
              <p role="status" className="text-sm">
                {changed.length} mudanças de data · {preview.missing.length}{" "}
                revisões ficaram fora do tempo disponível na semana.
              </p>
              {!!preview.missing.length && (
                <details className="text-sm">
                  <summary>Ver revisões que ficaram fora</summary>
                  <ul className="max-h-32 overflow-auto">
                    {preview.missing.map((row) => (
                      <li key={row.id}>
                        {titles.get(row.topicId) ?? "Revisão"} ·{" "}
                        {label(row.scheduledDate)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <Button
                disabled={
                  changed.length === 0 ||
                  changed.length > 200 ||
                  apply.isPending
                }
                onClick={() => apply.mutate(changed)}
              >
                Aplicar replanejamento
              </Button>
            </div>
          )}
        </>
      )}
    </details>
  );
}
