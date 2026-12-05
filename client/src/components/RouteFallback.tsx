import { Skeleton } from "@/components/ui/skeleton";

/**
 * Fallback de carregamento das rotas lazy.
 *
 * Antes: um spinner solto centralizado em `h-[60vh]`, sem texto — o aluno via a
 * tela "vazia" e o layout dava salto quando o chunk chegava.
 * Agora: esqueleto com a mesma estrutura do conteúdo (cabeçalho + cartões), com
 * altura estável e anúncio para leitor de tela.
 */
export function RouteFallback() {
  return (
    <div
      className="px-4 py-6 md:px-6 md:py-8"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="route-fallback"
    >
      <span className="sr-only">Carregando a tela…</span>

      {/* Cabeçalho */}
      <div className="mb-6 space-y-3">
        <Skeleton className="h-7 w-48 rounded-lg" />
        <Skeleton className="h-3.5 w-72 max-w-full rounded-md" />
      </div>

      {/* Cartões de resumo */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-28 rounded-2xl" />
        <Skeleton className="h-28 rounded-2xl" />
        <Skeleton className="hidden h-28 rounded-2xl sm:block" />
      </div>

      {/* Bloco de conteúdo principal */}
      <div className="space-y-3">
        <Skeleton className="h-4 w-40 rounded-md" />
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-4 w-2/3 max-w-sm rounded-md" />
      </div>
    </div>
  );
}

export default RouteFallback;
