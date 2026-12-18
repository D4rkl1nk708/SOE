import { Capacitor } from "@capacitor/core";

const BROWSER_HOME = "https://www.tecconcursos.com.br/";

/**
 * Abre o Browser no canal correto:
 * - Electron: janela nativa via IPC (token + url opcional);
 * - Android/iOS: plugin Browser (aceita `url`);
 * - Web: fallback iframe (MobileBrowser).
 *
 * `url` é opcional: sem ela abre a home do Browser. Quem só tem o token continua
 * podendo chamar `openBrowser(token)`.
 */
export async function openBrowser(
  pushToken = "",
  url?: string,
): Promise<void> {
  const targetUrl = typeof url === "string" ? url.trim() : "";

  if ((window as any).electron?.ipcRenderer) {
    (window as any).electron.ipcRenderer.send(
      "open-browser",
      pushToken,
      targetUrl,
    );
    return;
  }

  if (Capacitor.isNativePlatform()) {
    try {
      const { Browser } = await import("@/lib/browser");
      await Browser.open({ url: targetUrl || BROWSER_HOME });
      return;
    } catch (e) {
      console.warn("Browser fallback to iframe:", e);
    }
  }

  (window as any).showBrowserMobile = true;
  document.dispatchEvent(
    new CustomEvent("soe-open-mobile-browser", {
      detail: targetUrl ? { url: targetUrl } : undefined,
    }),
  );
}
