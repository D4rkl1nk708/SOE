import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Estado de uma tela cuja query principal ainda não trouxe dado: carregando
 * não é vazio e erro não é zero. Só renderizar quando não há dado em cache;
 * com dado, a tela segue mostrando o que tem.
 */
export function QueryLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[40vh] flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <div
        aria-hidden="true"
        className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent"
      />
      <p className="text-sm text-muted-foreground">{label}</p>
    </div>
  );
}

export function QueryError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="soe-card mx-auto max-w-md space-y-3 p-8 text-center"
    >
      <AlertTriangle
        className="mx-auto h-6 w-6 text-[var(--accent-amber)]"
        aria-hidden="true"
      />
      <p className="text-sm font-semibold text-foreground">{message}</p>
      <p className="text-[13px] text-muted-foreground">
        Isso não quer dizer que está vazio: a busca falhou.
      </p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={onRetry}
      >
        Tentar novamente
      </Button>
    </div>
  );
}
