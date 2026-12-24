import { useState } from "react";
import { nanoid } from "nanoid";
import { CalendarPlus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import type { PersonalCalendarEvent } from "@shared/types";

function useSaveEvents() {
  const utils = trpc.useUtils();
  return trpc.auth.updateSettings.useMutation({
    onSuccess: () => utils.dashboard.getStats.invalidate(),
  });
}

export function CalendarEventEditor({
  date,
  events,
}: {
  date: string;
  events: PersonalCalendarEvent[];
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const save = useSaveEvents();
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button className="gap-2">
          <CalendarPlus size={16} /> Evento
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Novo evento</DialogTitle>
        <DialogDescription>
          Adicione um compromisso ao calendário de estudos.
        </DialogDescription>
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const values = new FormData(e.currentTarget);
            const title = String(values.get("title")).trim();
            if (!title) return;
            try {
              const next = {
                id: nanoid(),
                title,
                date: String(values.get("date")),
                time: String(values.get("time") || ""),
              };
              await save.mutateAsync({
                personalCalendarEvents: [...events, next],
              });
              setOpen(false);
            } catch {
              setError("Não foi possível salvar o evento.");
            }
          }}
        >
          <label className="grid gap-1 text-sm">
            Nome do evento
            <input
              name="title"
              className="soe-search"
              required
              maxLength={120}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid min-w-0 gap-1 text-sm">
              Data
              <input
                name="date"
                type="date"
                className="soe-search"
                required
                defaultValue={date}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-sm">
              Hora (opcional)
              <input name="time" type="time" className="soe-search" />
            </label>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={save.isPending}>
            Salvar evento
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CalendarPersonalEvents({
  date,
  events,
}: {
  date: string;
  events: PersonalCalendarEvent[];
}) {
  const save = useSaveEvents();
  const [removing, setRemoving] = useState<string | null>(null);
  const visible = events
    .filter((event) => event.date === date)
    .sort((a, b) => a.time.localeCompare(b.time));
  if (!visible.length) return null;
  return (
    <section
      className="space-y-2 border-b border-border px-4 py-3"
      aria-label="Eventos pessoais"
    >
      <h3 className="text-xs font-semibold">Eventos</h3>
      <ul className="divide-y divide-border">
        {visible.map((event) => (
          <li
            key={event.id}
            className="flex items-center gap-2 border-l-2 border-primary/50 py-2 pl-2 text-xs"
          >
            <time className="w-12 shrink-0 tabular-nums text-muted-foreground">
              {event.time || "Dia todo"}
            </time>
            <span className="min-w-0 flex-1 break-words">{event.title}</span>
            {removing === event.id ? (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={save.isPending}
                  onClick={async () => {
                    try {
                      await save.mutateAsync({
                        personalCalendarEvents: events.filter(
                          (row) => row.id !== event.id,
                        ),
                      });
                      setRemoving(null);
                    } catch {
                      toast.error("Não foi possível remover o evento.");
                    }
                  }}
                >
                  Remover
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRemoving(null)}
                >
                  Cancelar
                </Button>
              </>
            ) : (
              <button
                type="button"
                className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-secondary"
                aria-label={`Remover ${event.title}`}
                onClick={() => setRemoving(event.id)}
              >
                <Trash2 size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
