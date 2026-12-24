import { useId, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { normalizeBankText } from "@shared/questionBank";
import { cn } from "@/lib/utils";
import type { BankFilterState, FacetValue } from "./bankApi";

export type TopicGroups = Record<string, FacetValue[]>;

export function topicLabel(name: string) {
  return name === "geral"
    ? "Geral / não classificado"
    : name.charAt(0).toLocaleUpperCase("pt-BR") + name.slice(1);
}

export function selectTopics(
  filter: BankFilterState,
  discipline: string,
  names: string[] | null,
) {
  const selected = new Set(filter.disciplinas);
  const groups = { ...filter.assuntosPorDisciplina };
  // Converte os links de versões anteriores na primeira edição da árvore.
  if (filter.assuntos.length)
    for (const d of selected) groups[d] = filter.assuntos;
  if (names === null) selected.delete(discipline);
  else selected.add(discipline);
  if (names?.length) groups[discipline] = names;
  else delete groups[discipline];
  return {
    disciplinas: [...selected],
    assuntos: [],
    assuntosPorDisciplina: groups,
  };
}

export function TopicFilter({
  filter,
  groups,
  onChange,
}: {
  filter: BankFilterState;
  groups: TopicGroups;
  onChange: (patch: Partial<BankFilterState>) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const term = normalizeBankText(search);
  const rows = Object.entries(groups)
    .map(([discipline, topics]) => {
      const matches = normalizeBankText(discipline).includes(term);
      const visible = matches
        ? topics
        : topics.filter((t) =>
            normalizeBankText(topicLabel(t.value)).includes(term),
          );
      return { discipline, topics, visible };
    })
    .filter((row) => row.visible.length || !term);
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-semibold">Disciplinas e temas</legend>
      <label className="relative my-2 block">
        <Search
          size={15}
          aria-hidden
          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="search"
          aria-label="Buscar disciplina ou tema"
          placeholder="Buscar disciplina ou tema"
          className="h-11 w-full rounded-lg border border-border bg-background pl-9 pr-2 text-xs"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <div className="divide-y divide-border rounded-lg border border-border">
        {!rows.length && (
          <p className="p-3 text-xs text-muted-foreground">
            Nenhuma disciplina ou tema encontrado.
          </p>
        )}
        {rows.map(({ discipline, topics, visible }) => {
          const selected = filter.disciplinas.includes(discipline);
          const names = selected
            ? (filter.assuntosPorDisciplina?.[discipline] ?? filter.assuntos)
            : [];
          const open = term ? true : (expanded[discipline] ?? selected);
          const total = topics.reduce((n, t) => n + t.count, 0);
          const regionId = id + "-" + encodeURIComponent(discipline);
          const change = (names: string[] | null) =>
            onChange(selectTopics(filter, discipline, names));
          return (
            <div key={discipline} className={cn(selected && "bg-primary/5")}>
              <div className="flex items-center">
                <label className="grid min-h-11 w-10 shrink-0 cursor-pointer place-items-center">
                  <input
                    type="checkbox"
                    aria-label={`Todos os temas de ${discipline}`}
                    className="h-4 w-4 accent-primary"
                    checked={selected && !names.length}
                    ref={(node) => {
                      if (node) node.indeterminate = !!names.length;
                    }}
                    onChange={(e) => change(e.target.checked ? [] : null)}
                  />
                </label>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={regionId}
                  aria-label={`Temas de ${discipline}`}
                  onClick={() => {
                    if (term) setSearch("");
                    setExpanded((prev) => ({ ...prev, [discipline]: !open }));
                  }}
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-1.5 py-2 pr-2 text-left text-xs hover:text-primary"
                >
                  <span className="min-w-0 flex-1 font-semibold">
                    {discipline}
                    <span
                      className={cn(
                        "mt-0.5 block text-[11px] font-normal",
                        selected ? "text-primary" : "text-muted-foreground",
                      )}
                    >
                      {names.length
                        ? `${names.length} de ${topics.length} temas`
                        : selected
                          ? "Todos os temas"
                          : `${topics.length} temas`}
                    </span>
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {total.toLocaleString("pt-BR")}
                  </span>
                  <ChevronDown
                    size={15}
                    aria-hidden
                    className={cn("shrink-0", open && "rotate-180")}
                  />
                </button>
              </div>
              <fieldset
                hidden={!open}
                id={regionId}
                className="min-w-0 bg-secondary/25 pl-3"
              >
                <legend className="sr-only">Assuntos de {discipline}</legend>
                {visible.map(({ value, count }) => {
                  const active = names.includes(value);
                  return (
                    <label
                      key={value}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-2 px-2 text-xs hover:bg-secondary/70 md:min-h-9",
                        active && "font-semibold text-primary",
                      )}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 shrink-0 accent-primary"
                        checked={active}
                        aria-label={`${discipline} · ${topicLabel(value)}`}
                        onChange={() => {
                          setExpanded((prev) => ({
                            ...prev,
                            [discipline]: true,
                          }));
                          change(
                            active
                              ? names.length === 1
                                ? null
                                : names.filter((t) => t !== value)
                              : [...names, value],
                          );
                        }}
                      />
                      <span className="min-w-0 flex-1 break-words">
                        {topicLabel(value)}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {count.toLocaleString("pt-BR")}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[11.5px] leading-4 text-muted-foreground">
        Abra a disciplina para escolher temas ou marque a caixa ao lado para
        incluir todos. A classificação é aproximada.
      </p>
    </fieldset>
  );
}
