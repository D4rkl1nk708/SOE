import { useState } from "react";
import type { PortableDraft } from "@shared/studyContinuity";

export function PortableDraftResume({
  draft,
  onResume,
}: {
  draft: PortableDraft;
  onResume: (draft: PortableDraft) => Promise<void> | void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const conflicts = Object.entries(draft.conflicts ?? {});
  return (
    <section
      className="apple-card space-y-3 p-4"
      aria-label="Rascunho sincronizado"
    >
      <h2 className="font-semibold">
        Retomar {draft.mode === "train" ? "treino" : "simulado"} sincronizado
      </h2>
      <p className="text-sm text-muted-foreground">
        Questão {draft.index + 1} de {draft.ids.length} ·{" "}
        {Object.keys(draft.answers).length} respondidas
      </p>
      {conflicts.map(([id, variants]) => (
        <label key={id} className="grid gap-1 text-xs">
          Questão {draft.ids.indexOf(id) + 1} · Escolha qual resposta usar
          <select
            className="min-h-11 rounded-md border border-border bg-background px-2"
            value={choices[id] ?? ""}
            onChange={(event) =>
              setChoices((prev) => ({ ...prev, [id]: event.target.value }))
            }
          >
            <option value="">Selecionar resposta</option>
            {variants.map((variant) => (
              <option key={variant.chosen}>{variant.chosen}</option>
            ))}
          </select>
        </label>
      ))}
      <button
        type="button"
        onClick={async () => {
          setBusy(true);
          const answers = { ...draft.answers };
          const resolutions = { ...draft.resolutions };
          for (const [id, variants] of conflicts) {
            const picked = variants.find((item) => item.chosen === choices[id]);
            if (picked) {
              answers[id] = picked;
              resolutions[id] = {
                answer: picked,
                at: new Date().toISOString(),
              };
            }
          }
          try {
            await onResume({ ...draft, answers, conflicts: {}, resolutions });
          } finally {
            setBusy(false);
          }
        }}
        disabled={busy || conflicts.some(([id]) => !choices[id])}
        className="min-h-11 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
      >
        {busy ? "Abrindo…" : "Continuar rascunho sincronizado"}
      </button>
    </section>
  );
}
