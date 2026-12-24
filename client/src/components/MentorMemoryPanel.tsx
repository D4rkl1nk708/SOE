import { useState } from "react";
import { Brain, ChevronDown, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";

/**
 * Conteúdo de "O que eu lembro de você".
 *
 * Separado do invólucro para o mesmo cartão servir à barra lateral (xl) e ao
 * painel do celular aberto pelo botão do cabeçalho: um conteúdo, dois lugares.
 * Mostra tipo, valor, desde quando, vezes visto, confiança e apagar por fato.
 * Apagar aqui tira o fato do prompt: o servidor monta o prompt do storage.
 */
export function MentorMemoryList() {
  const [editing, setEditing] = useState<number | null>(null);
  const [value, setValue] = useState("");
  const save = trpc.mentor.memoryUpsert.useMutation({
    onSuccess: () => {
      setEditing(null);
      void memory.refetch();
      toast.success("Memória corrigida.");
    },
    onError: (error) => toast.error(error.message),
  });
  const memory = trpc.mentor.memoryList.useQuery(undefined, {
    staleTime: 30_000,
  });
  const remove = trpc.mentor.memoryDelete.useMutation({
    onSuccess: () => {
      toast.success("Fato esquecido.");
      void memory.refetch();
    },
    onError: (error) => toast.error(error.message),
  });

  const cards = memory.data?.cards ?? [];

  return (
    <div className="space-y-2">
      {memory.isLoading && (
        <p className="text-[11px] text-muted-foreground">Carregando...</p>
      )}

      {!memory.isLoading && cards.length === 0 && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Ainda não sei nada sobre você. Conforme você estuda e conversa comigo,
          eu guardo o que é útil (seu objetivo, sua rotina, o que você erra).
          Nada disso sai do seu aparelho.
        </p>
      )}

      {cards.map((card: any) => (
        <div
          key={`${card.kind}-${card.key}-${card.id}`}
          className="rounded-md border border-border/50 bg-background/40 px-2.5 py-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-primary/80">
                {card.label}
              </p>
              <p className="text-[11.5px] font-semibold leading-snug text-foreground/90">
                {card.value}
              </p>
              <p className="mt-1 text-[9.5px] text-muted-foreground">
                {card.source === "user"
                  ? "Corrigido por você"
                  : card.source === "chat"
                    ? "Da conversa"
                    : "Observado nos estudos"}
                {" · "}desde {new Date(card.since).toLocaleDateString("pt-BR")}{" "}
                · visto {card.timesSeen}x · confiança{" "}
                {Math.round((card.confidence ?? 0) * 100)}%
              </p>
            </div>
            <button
              type="button"
              aria-label={`Corrigir fato ${card.value}`}
              onClick={() => {
                setEditing(card.id);
                setValue(card.value);
              }}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary"
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              aria-label={`Apagar fato ${card.value}`}
              title="Apagar este fato"
              onClick={() => remove.mutate({ id: card.id })}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive sm:h-8 sm:w-8"
            >
              <Trash2 size={14} />
            </button>
          </div>
          {editing === card.id && (
            <form
              className="mt-3 space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (value.trim().length < 2 || save.isPending) return;
                save.mutate({
                  facts: [
                    {
                      kind: card.kind,
                      key: card.key,
                      value: value.trim(),
                      confidence: 1,
                      source: "user",
                    },
                  ],
                });
              }}
            >
              <label
                className="block text-xs"
                htmlFor={`mentor-memory-${card.id}`}
              >
                Correção
              </label>
              <input
                id={`mentor-memory-${card.id}`}
                value={value}
                maxLength={160}
                onChange={(event) => setValue(event.target.value)}
                className="h-11 w-full rounded-md border bg-background px-2 text-sm"
              />
              <div className="flex gap-2">
                <button
                  className="min-h-11 rounded-md bg-primary px-2 text-primary-foreground"
                  disabled={save.isPending || value.trim().length < 2}
                >
                  Salvar
                </button>
                <button
                  className="min-h-11 px-2 text-sm"
                  type="button"
                  onClick={() => setEditing(null)}
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Painel recolhido por padrão (memória é do aluno, não vitrine).
 */
export function MentorMemoryPanel() {
  const [open, setOpen] = useState(false);
  const memory = trpc.mentor.memoryList.useQuery(undefined, {
    staleTime: 30_000,
  });
  const total = memory.data?.cards?.length ?? 0;

  return (
    <div className="rounded-md border border-border/60 bg-card/40">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="Alternar o painel de memória do mentor"
        className="flex min-h-[48px] w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
      >
        <span className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
          <Brain size={13} className="text-primary" />O que eu lembro de você
          <span className="rounded border border-border px-1 text-[9px] text-muted-foreground">
            {total}
          </span>
        </span>
        <ChevronDown
          size={14}
          className={cn(
            "text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div className="border-t border-border/60 px-3 py-3">
          <MentorMemoryList />
        </div>
      )}
    </div>
  );
}

export default MentorMemoryPanel;
