/**
 * Recuperação de chunk lazy que não baixou.
 *
 * Cenário real: PWA/APK/Electron com os chunks em cache antigo depois de uma
 * atualização, ou aluno offline abrindo uma tela que ainda não tinha sido
 * baixada. Sem tratamento, o `import()` rejeita e a tela quebra.
 *
 * O Vite dispara `vite:preloadError` nesse caso. Aqui recarregamos o app **uma
 * vez por minuto** (guarda em sessionStorage) para buscar o bundle novo. Se
 * falhar de novo, não insiste em loop: o ErrorBoundary mostra a mensagem de
 * conexão com o botão "Tentar de novo".
 *
 * Um clique do aluno ignora a guarda (`respectGuard: false`): o mapa de módulos
 * só é descartado com um documento novo, então re-renderizar não recupera.
 */
const RELOAD_GUARD_KEY = "soe:chunk-reload-at";
const RELOAD_GUARD_WINDOW_MS = 60_000;

function readLastReload(): number {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0);
    return Number.isFinite(last) && last > 0 ? last : 0;
  } catch {
    // sessionStorage bloqueado (modo privado): segue sem guarda.
    return 0;
  }
}

function markReload(now: number): void {
  try {
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
  } catch {
    // sem sessionStorage: recarrega mesmo assim.
  }
}

/**
 * Recarrega o documento para buscar o bundle novo.
 * Devolve `true` quando o reload foi disparado e `false` quando a guarda de
 * laço automático barrou a tentativa.
 */
export function reloadForChunkError({
  respectGuard = true,
  now = Date.now(),
}: { respectGuard?: boolean; now?: number } = {}): boolean {
  if (typeof window === "undefined") return false;
  const last = readLastReload();
  if (respectGuard && last > 0 && now - last < RELOAD_GUARD_WINDOW_MS) {
    return false;
  }
  markReload(now);
  window.location.reload();
  return true;
}

export function installChunkRecovery(): void {
  if (typeof window === "undefined") return;

  window.addEventListener("vite:preloadError", (event) => {
    const preloadEvent = event as Event & { preventDefault?: () => void };
    preloadEvent.preventDefault?.();
    // Automático respeita a guarda: uma tentativa por minuto, sem laço.
    reloadForChunkError();
  });
}
