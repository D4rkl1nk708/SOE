import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Link } from "wouter";
import { normalizeBankText } from "@shared/questionBank";
import type { EditalRowLike } from "@shared/editalCoverage";
import {
  bankScopeKey,
  bankScopeUrl,
  indexBankStudyScopes,
} from "./bankStudyScope";
import { useBankStudyCatalogue } from "./useBankStudyCatalogue";

const VISIBLE_ROWS = 20;
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-sm";

export function EditalBankCoverage({
  rows,
  examId,
}: {
  rows: EditalRowLike[];
  examId?: string | null;
}) {
  const utils = trpc.useUtils();
  const { data: stats } = trpc.dashboard.getStats.useQuery();
  const links = stats?.settings?.studyContinuity?.links;
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, select] = useState("");
  const saveLink = trpc.study.updateContinuity.useMutation({
    onSuccess: (next) => {
      utils.dashboard.getStats.setData(undefined, (old) =>
        old
          ? { ...old, settings: { ...old.settings, studyContinuity: next } }
          : old,
      );
      void utils.dashboard.getStats.invalidate();
      setEditing(null);
    },
    onError: (error) => toast.error(error.message),
  });
  const linkKey = (id: string) => JSON.stringify([examId ?? null, id]);
  const linkFor = (id: string) => links?.[linkKey(id)]?.value;

  const [open, setOpen] = useState(false);
  const [banca, setBanca] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(VISIBLE_ROWS);
  const catalogue = useBankStudyCatalogue(open);
  const filters = useMemo(
    () => ({
      banca,
      since: Number(since) || undefined,
      until: Number(until) || undefined,
    }),
    [banca, since, until],
  );
  const questions = catalogue.data?.questions;
  const index = useMemo(
    () => indexBankStudyScopes(questions ?? [], filters),
    [questions, filters],
  );
  const topics = useMemo(() => {
    const term = normalizeBankText(search);
    return rows.filter(
      (row) =>
        !row.isHeader &&
        row.topic.trim() &&
        normalizeBankText(row.discipline + " " + row.topic).includes(term),
    );
  }, [rows, search]);
  const bancas = useMemo(
    () =>
      [...new Set(questions?.map((q) => q.banca))]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "pt-BR")),
    [questions],
  );
  const available = useMemo(() => {
    const byKey = new Map<string, { discipline: string; topic: string }>();
    for (const q of questions ?? []) {
      if (!q.assunto || q.atualidade === "revisar") continue;
      byKey.set(bankScopeKey(q.disciplina, q.assunto), {
        discipline: q.disciplina,
        topic: q.assunto,
      });
    }
    return [...byKey].sort(([a], [b]) => a.localeCompare(b, "pt-BR"));
  }, [questions]);
  const covered = topics.filter((row) => {
    const link = linkFor(row.id);
    return index.has(
      bankScopeKey(
        link?.discipline ?? row.discipline,
        link?.topic ?? row.topic,
      ),
    );
  }).length;
  const invalid = !!(
    filters.since &&
    filters.until &&
    filters.since > filters.until
  );

  return (
    <details
      className="rounded-lg border border-border/70 p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-semibold">
        Questões da Base SOE por tema
      </summary>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted-foreground">
            Disponibilidade por tema. Questões marcadas para revisão de
            atualidade ficam fora da contagem.
          </p>
          {catalogue.isError ? (
            <button
              type="button"
              className={field}
              onClick={() => void catalogue.refetch()}
            >
              Tentar consultar a base novamente
            </button>
          ) : catalogue.isPending ? (
            <p role="status" className="text-sm">
              Consultando a Base SOE…
            </p>
          ) : !catalogue.data?.installed ? (
            <Link href="/questoes" className="text-sm text-primary underline">
              Abrir instalação da Base SOE
            </Link>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="grid gap-1 text-xs">
                  Buscar tema
                  <input
                    type="search"
                    value={search}
                    className={field}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setLimit(VISIBLE_ROWS);
                    }}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  Banca
                  <select
                    value={banca}
                    className={field}
                    onChange={(e) => setBanca(e.target.value)}
                  >
                    <option value="">Todas</option>
                    {bancas.map((name) => (
                      <option key={name} value={name}>
                        {name.toLocaleUpperCase("pt-BR")}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-xs">
                  Ano inicial
                  <input
                    type="number"
                    inputMode="numeric"
                    className={field}
                    value={since}
                    onChange={(e) => setSince(e.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  Ano final
                  <input
                    type="number"
                    inputMode="numeric"
                    className={field}
                    value={until}
                    onChange={(e) => setUntil(e.target.value)}
                  />
                </label>
              </div>
              {invalid ? (
                <p role="status" className="text-sm">
                  O ano final precisa ser igual ou posterior ao inicial.
                </p>
              ) : (
                <>
                  <p
                    role="status"
                    className="text-xs tabular-nums text-muted-foreground"
                  >
                    {covered} de {topics.length} linhas com questões
                    disponíveis.
                  </p>
                  <ul className="divide-y divide-border">
                    {topics.slice(0, limit).map((row) => {
                      const linked = linkFor(row.id);
                      const scope = {
                        ...filters,
                        discipline: linked?.discipline ?? row.discipline,
                        topic: linked?.topic ?? row.topic,
                      };
                      const count =
                        index.get(bankScopeKey(scope.discipline, scope.topic))
                          ?.length ?? 0;
                      return (
                        <li
                          key={row.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-2"
                        >
                          <div>
                            <p className="text-sm font-medium">{row.topic}</p>
                            <p className="text-xs text-muted-foreground">
                              {linked
                                ? linked.discipline + " · " + linked.topic
                                : row.discipline}{" "}
                              · {count} {count === 1 ? "questão" : "questões"}
                              {count > 0 && count < 5
                                ? " · amostra pequena"
                                : ""}
                            </p>
                          </div>
                          {count > 0 && (
                            <Link
                              href={bankScopeUrl(scope)}
                              aria-label={"Treinar " + row.topic}
                              className="inline-flex min-h-11 items-center px-2 text-sm font-medium text-primary"
                            >
                              Treinar
                            </Link>
                          )}
                          <button
                            type="button"
                            className="min-h-11 px-2 text-xs text-primary"
                            onClick={() => {
                              setEditing(editing === row.id ? null : row.id);
                              select(
                                linked
                                  ? bankScopeKey(
                                      linked.discipline,
                                      linked.topic,
                                    )
                                  : "",
                              );
                            }}
                          >
                            Ajustar vínculo
                          </button>
                          {editing === row.id && (
                            <div className="flex w-full flex-wrap items-end gap-2">
                              <label className="grid min-w-0 flex-1 gap-1 text-xs">
                                Tema para {row.topic}
                                <select
                                  className={field}
                                  value={selected}
                                  onChange={(e) => select(e.target.value)}
                                >
                                  <option value="">
                                    Recorte automático ou revisado
                                  </option>
                                  {available.map(([key, value]) => (
                                    <option key={key} value={key}>
                                      {value.discipline} · {value.topic} (
                                      {index.get(key)?.length ?? 0})
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                className={field}
                                disabled={saveLink.isPending}
                                onClick={() => {
                                  const value =
                                    available.find(
                                      ([key]) => selected === key,
                                    )?.[1] ?? null;
                                  saveLink.mutate({
                                    type: "link",
                                    key: linkKey(row.id),
                                    entry: {
                                      changed: new Date().toISOString(),
                                      value,
                                    },
                                  });
                                }}
                              >
                                Salvar vínculo
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {limit < topics.length && (
                    <button
                      type="button"
                      className={field}
                      onClick={() => setLimit(limit + VISIBLE_ROWS)}
                    >
                      Mostrar mais temas
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
