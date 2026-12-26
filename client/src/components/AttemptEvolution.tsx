import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { bankScopeUrl } from "./question-bank/bankStudyScope";

export function AttemptEvolution({ base = false }: { base?: boolean }) {
  const [days, setDays] = useState<28 | 56 | 84>(28);
  const [source, setSource] = useState<
    "all" | "base" | "browser" | "manual" | "simulado"
  >(base ? "base" : "all");
  const { data, isPending, isError } = trpc.study.attemptEvolution.useQuery({
    days,
    source,
  });
  return (
    <section
      className="soe-card space-y-3 p-4 lg:col-span-2"
      aria-label="Evolução semanal das tentativas"
    >
      <h2 className="font-semibold">Evolução semanal</h2>
      <div className="flex flex-wrap gap-3 text-sm">
        <label className="grid gap-1">
          Período{" "}
          <select
            className="min-h-11 rounded-md border border-border bg-background px-2"
            value={days}
            onChange={(e) => setDays(Number(e.target.value) as typeof days)}
          >
            <option value={28}>4 semanas</option>
            <option value={56}>8 semanas</option>
            <option value={84}>12 semanas</option>
          </select>
        </label>
        <label className="grid gap-1">
          Origem{" "}
          <select
            className="min-h-11 rounded-md border border-border bg-background px-2"
            value={source}
            onChange={(e) => setSource(e.target.value as typeof source)}
          >
            <option value="all">Todas</option>
            <option value="base">Base SOE</option>
            <option value="browser">Browser</option>
            <option value="manual">Manual</option>
            <option value="simulado">Simulado externo ou manual</option>
          </select>
        </label>
      </div>
      {isPending && (
        <p role="status" className="text-sm">
          Carregando tentativas…
        </p>
      )}
      {isError && (
        <p role="status" className="text-sm">
          Não foi possível consultar as tentativas.
        </p>
      )}
      {data?.rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nenhuma tentativa nesse período.
        </p>
      )}
      <ul className="divide-y divide-border">
        {data?.rows.map((row) => (
          <li
            key={row.date + row.kind}
            className="grid gap-1 py-2 text-sm sm:grid-cols-[1fr_1fr_auto] sm:items-center"
          >
            <span>
              Semana de{" "}
              {new Date(row.date + "T12:00:00").toLocaleDateString("pt-BR")} ·{" "}
              {row.kind}
            </span>
            <progress
              value={row.correct}
              max={row.total}
              aria-label={row.kind + " na semana de " + row.date}
              className="w-full accent-primary"
            />
            <span className="tabular-nums">
              {row.correct}/{row.total} acertos{" "}
              {row.total < 10 && "· amostra pequena"}
            </span>
          </li>
        ))}
      </ul>
      {data?.focus && (
        <Link
          href={bankScopeUrl(data.focus)}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary"
        >
          Treinar {data.focus.topic} · {data.focus.misses} erros em{" "}
          {data.focus.total} respostas
        </Link>
      )}
    </section>
  );
}
