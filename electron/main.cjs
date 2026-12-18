const { app, BrowserWindow, shell, ipcMain, Tray, Menu, Notification, nativeImage, session, dialog } = require("electron");

// Em Linux o chrome-sandbox precisa do bit SUID de root, que nem sempre existe
// na máquina do usuário. Desligar o sandbox em TODAS as plataformas (como era
// antes) abria mão da principal barreira contra XSS no renderer.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("disable-setuid-sandbox");
  app.commandLine.appendSwitch("no-sandbox");
}

const path = require("path");
const { fork } = require("child_process");

// ── FIX: Handle EPIPE error ──────────────────────────────────────────────────
// On Linux, if stdout is closed, console.log throws EPIPE. We must ignore it.
process.stdout.on("error", (err) => { if (err.code === "EPIPE") return; });
process.stderr.on("error", (err) => { if (err.code === "EPIPE") return; });

const DEFAULT_PORT = 3000;
let serverPort = DEFAULT_PORT;
let apiProcess = null;
let mainWindow = null;
let tray = null;
let minimizeToTray = false;

// ── Single Instance Lock ──────────────────────────────────────────────────────
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", (event, commandLine, workingDirectory) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      // Se o app está rodando mas não tem janela, criamos uma nova
      createWindow("http://localhost:" + DEFAULT_PORT);
    }
  });

  // Somente inicializamos o app se tivermos o lock
  initApp();
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  try {
    const { autoUpdater } = require("electron-updater");
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = console;

    autoUpdater.on("update-available", (info) => {
      try {
        if (Notification.isSupported()) {
          new Notification({
            title: "SOE — atualização disponível",
            body: `A versão ${info.version} está sendo baixada em segundo plano.`,
          }).show();
        }
      } catch {}
    });

    autoUpdater.on("update-downloaded", async (info) => {
      try {
        const result = await dialog.showMessageBox({
          type: "info",
          title: "Atualização do SOE",
          message: `A versão ${info.version} foi baixada.`,
          detail:
            "Reinicie agora para aplicar a atualização. Seus dados locais serão preservados.",
          buttons: ["Reiniciar agora", "Depois"],
          defaultId: 0,
          cancelId: 1,
        });
        if (result.response === 0) {
          autoUpdater.quitAndInstall(false, true);
        }
      } catch (e) {
        console.warn("[AutoUpdate] Falha ao exibir diálogo:", e?.message);
      }
    });

    autoUpdater.on("error", (error) => {
      console.warn("[AutoUpdate] Erro:", error?.message || error);
    });

    setTimeout(() => {
      autoUpdater.checkForUpdates().catch((e) => {
        console.warn("[AutoUpdate] Check falhou:", e?.message);
      });
    }, 8000);
    setInterval(
      () => autoUpdater.checkForUpdates().catch(() => {}),
      6 * 60 * 60 * 1000,
    );
  } catch (e) {
    console.warn("[AutoUpdate] Indisponível:", e?.message);
  }
}

function initApp() {
  const fs = require("fs");

  // Token local do processo: substitui a string pública "ELECTRON_MODE".
  // Fica em userData (fora do asar) e só o processo do servidor o conhece.
  function getLocalToken() {
    const tokenFile = path.join(app.getPath("userData"), "soe-local-token");
    try {
      const existing = fs.readFileSync(tokenFile, "utf8").trim();
      if (existing.length >= 32) return existing;
    } catch {
      /* ainda não existe */
    }
    const fresh = require("crypto").randomBytes(24).toString("hex");
    try {
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
      fs.writeFileSync(tokenFile, fresh, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      console.warn("[SOE] Não foi possível persistir o token local:", error?.message);
    }
    return fresh;
  }

  const localToken = getLocalToken();

  ipcMain.handle("soe-save-exam-pdf", async (_event, { html, fileName }) => {
    let win = null;
    try {
      win = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true },
      });
      // v6.9.17: o caderno traz o CSS de impressão dentro do próprio HTML
      // (ExamPrintView), inclusive a @page A4 com margem de 12mm. O rodapé com
      // "Página X de Y" vem do printToPDF nativo: o Chromium não implementa as
      // caixas de margem do @page, então o contador de páginas não sai por CSS.
      const printCss = `
        <style>
          @page { size: A4; margin: 12mm; }
          * { box-sizing: border-box; }
          body { margin: 0; }
          .exam-print { display: block !important; position: static !important; }
        </style>`;
      await win.loadURL(
        "data:text/html;charset=utf-8," +
          encodeURIComponent(`<!doctype html><html><head>${printCss}</head><body>${html}</body></html>`),
      );
      const pdf = await win.webContents.printToPDF({
        printBackground: true,
        pageSize: "A4",
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: "<div></div>",
        footerTemplate: `<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:7pt;color:#333;text-align:center;">Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>`,
      });
      const result = await dialog.showSaveDialog({
        title: "Salvar prova em PDF",
        defaultPath: fileName || "simulado-soe.pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, pdf);
      return { success: true, filePath: result.filePath };
    } catch (error) {
      return { success: false, message: error?.message || String(error) };
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
    }
  });

  ipcMain.handle("soe-check-updates", async () => {
    if (!app.isPackaged) {
      return {
        status: "dev",
        currentVersion: app.getVersion(),
        message: "Modo desenvolvimento: o updater só roda no app empacotado.",
      };
    }
    try {
      const { autoUpdater } = require("electron-updater");
      const result = await autoUpdater.checkForUpdates();
      const latestVersion = result?.updateInfo?.version || null;
      return {
        status: "ok",
        currentVersion: app.getVersion(),
        latestVersion,
        updateAvailable:
          latestVersion !== null && latestVersion !== app.getVersion(),
      };
    } catch (error) {
      return {
        status: "error",
        currentVersion: app.getVersion(),
        message: error?.message || "Falha ao verificar atualização.",
      };
    }
  });

  ipcMain.handle("get-tray-preference", () => minimizeToTray);
  ipcMain.handle("set-tray-preference", (_, value) => {
    minimizeToTray = Boolean(value);
    updateTrayMenu();
  });

  function updateTrayMenu(port) {
    if (!tray) return;
    const menu = Menu.buildFromTemplate([
      { label: "SOE - Sistema de Organizacao de Estudos", enabled: false },
      { type: "separator" },
      { label: "Abrir SOE", click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show(); mainWindow.focus();
          } else {
            createWindow("http://localhost:" + (port || DEFAULT_PORT));
          }
        }
      },
      { type: "separator" },
      { label: minimizeToTray ? "✓ Minimizar para bandeja" : "  Minimizar para bandeja", click: () => {
          minimizeToTray = true; updateTrayMenu(port);
        }
      },
      { label: !minimizeToTray ? "✓ Fechar ao clicar X" : "  Fechar ao clicar X", click: () => {
          minimizeToTray = false; updateTrayMenu(port);
        }
      },
      { type: "separator" },
      { label: "Sair", click: () => { app.isQuiting = true; app.quit(); } },
    ]);
    tray.setContextMenu(menu);
  }

  /**
   * Só http/https podem sair para o navegador do sistema. Sem isso, um link
   * `file://` ou de esquema registrado herdava o preload e virava execução local.
   */
  function openExternalSafely(target) {
    try {
      const parsed = new URL(target);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        shell.openExternal(target);
      } else {
        console.warn("[SOE] Bloqueado openExternal para esquema não permitido:", parsed.protocol);
      }
    } catch {
      console.warn("[SOE] URL inválida em openExternal:", String(target).slice(0, 120));
    }
  }

  function createWindow(url) {
    mainWindow = new BrowserWindow({
      width: 1400,
      height: 900,
      minWidth: 1000,
      minHeight: 700,
      icon: resolveAsset("assets", "icons", "icon.png") || undefined,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });

    mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
      openExternalSafely(target);
      return { action: "deny" };
    });

    // A janela principal só deve navegar para o próprio servidor local.
    mainWindow.webContents.on("will-navigate", (event, target) => {
      const isLocal =
        target.startsWith("http://localhost:") ||
        target.startsWith("http://127.0.0.1:");
      if (!isLocal) {
        event.preventDefault();
        openExternalSafely(target);
      }
    });

    mainWindow.on("closed", () => { mainWindow = null; });
    
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === "F12" && input.type === "keyDown") {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    });

    mainWindow.loadURL(url);
  }

/**
 * Ícone da bandeja. Antes era `nativeImage.createEmpty()`, ou seja, um quadrado
 * invisível na área de notificação do Windows.
 */
function resolveAsset(...parts) {
  const candidates = [
    path.join(__dirname, "..", ...parts), // dev
    path.join(process.resourcesPath || "", "app.asar", ...parts), // empacotado
    path.join(process.resourcesPath || "", ...parts),
    path.join(__dirname, "..", "build", ...parts),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      /* segue */
    }
  }
  return null;
}

function trayImage() {
  // `tray.png` é desenhado para 16px (livro grosso, fundo chapado); o ícone
  // completo tem traços finos e virava mancha na bandeja.
  const file =
    resolveAsset("assets", "icons", "tray.png") ||
    resolveAsset("assets", "icons", "icon.png");
  if (!file) return nativeImage.createEmpty();
  try {
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) return nativeImage.createEmpty();
    // Windows usa 16px (32 em telas 2x); macOS prefere 18px de altura.
    if (process.platform === "darwin") return image.resize({ height: 18 });
    return image.resize({ width: 16, height: 16 });
  } catch {
    return nativeImage.createEmpty();
  }
}

  function createTray(port) {
    tray = new Tray(trayImage());
    tray.setToolTip("SOE - Sistema de Organizacao de Estudos");
    updateTrayMenu(port);

    tray.on("double-click", () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show(); mainWindow.focus();
      } else {
        createWindow("http://localhost:" + (port || DEFAULT_PORT));
      }
    });
  }

  // ── Browser Interno ──────────────────────────────────────────────────────
  global.SOE_PUSH_TOKEN = null;
  let browserWindow = null;
  let webRequestHooked = false;

  // Só aceita URLs https do próprio Browser: bloqueia file:, javascript:, data: e
  // domínios parecidos. Qualquer entrada inválida cai na home do Browser.
  const browserSafeUrl = (value) => {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed || /\s/.test(trimmed)) return "";
    return /^https:\/\/www\.tecconcursos\.com\.br\//.test(trimmed)
      ? trimmed
      : "";
  };

  ipcMain.on("open-browser", (event, token, url) => {
    if (token) global.SOE_PUSH_TOKEN = token;

    const browserTargetUrl = browserSafeUrl(url);
    
    if (!webRequestHooked) {
      webRequestHooked = true;
      session.defaultSession.webRequest.onBeforeSendHeaders(
        { urls: ["http://localhost:*/*"] },
        (details, callback) => {
          if (global.SOE_PUSH_TOKEN) {
            details.requestHeaders['X-SOE-Token'] = global.SOE_PUSH_TOKEN;
          }
          callback({ requestHeaders: details.requestHeaders });
        }
      );
    }

    if (browserWindow && !browserWindow.isDestroyed()) {
      if (
        browserTargetUrl &&
        browserWindow.webContents &&
        !browserWindow.webContents.isDestroyed() &&
        browserWindow.webContents.getURL() !== browserTargetUrl
      ) {
        browserWindow.loadURL(browserTargetUrl).catch((err) => {
          console.warn(
            "[SOE] Falha ao abrir caderno no Browser:",
            (err && err.message) || err,
          );
        });
      }
      browserWindow.show();
      browserWindow.focus();
      return;
    }

    const browserPreloadPath = app.isPackaged 
      ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "browser-preload.cjs")
      : path.join(__dirname, "browser-preload.cjs");

    browserWindow = new BrowserWindow({
      width: 1400,
      height: 900,
      webPreferences: {
        preload: browserPreloadPath,
        // contextIsolation impede que o JS da página do Browser (conteúdo remoto)
        // alcance o preload/ipcRenderer. Antes era false: qualquer XSS no site
        // conseguia forjar mensagens e disparar POSTs autenticados no SOE.
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webviewTag: false,
      },
    });
    browserWindow.setMenu(null);

    browserWindow.webContents.setWindowOpenHandler(({ url: target }) => {
      openExternalSafely(target);
      return { action: "deny" };
    });

    // Navegação restrita a https (bloqueia file:, javascript:, data:, etc.).
    browserWindow.webContents.on("will-navigate", (event, target) => {
      let protocol = "";
      try {
        protocol = new URL(target).protocol;
      } catch {
        event.preventDefault();
        return;
      }
      if (protocol !== "https:" && protocol !== "http:") {
        event.preventDefault();
        console.warn("[SOE] Navegação bloqueada na janela Browser:", protocol);
      }
    });
    
    browserWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === "F12" && input.type === "keyDown") {
        browserWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
      if ((input.control || input.meta) && input.key.toLowerCase() === "f" && input.type === "keyDown") {
        browserWindow.webContents.send("soe-open-search");
        event.preventDefault();
      }
    });

    browserWindow.webContents.on('found-in-page', (event, result) => {
      if (browserWindow && !browserWindow.isDestroyed()) {
        browserWindow.webContents.send('soe-found-in-page-results', result);
      }
    });
    
    browserWindow.loadURL(browserTargetUrl || "https://www.tecconcursos.com.br/");
  });

  ipcMain.on("soe-find-in-page", (event, text, options) => {
    const webContents = event.sender;
    if (webContents && !webContents.isDestroyed()) {
      webContents.findInPage(text, options);
    }
  });

  ipcMain.on("soe-stop-find-in-page", (event, action) => {
    const webContents = event.sender;
    if (webContents && !webContents.isDestroyed()) {
      webContents.stopFindInPage(action);
    }
  });

  ipcMain.on("soe-browser-message", async (event, data) => {
    const token = global.SOE_PUSH_TOKEN || localToken;
    const soeUrl = `http://localhost:${serverPort}`;
    let endpoint = "";
    if (data.type === "SOE_BROWSER_DATA") endpoint = "/api/browser/caderno-push";
    else if (data.type === "SOE_BROWSER_INCREMENT_STATS") endpoint = "/api/browser/increment";
    else if (data.type === "SOE_BROWSER_WRONG_QUESTION") endpoint = "/api/browser/wrong-question";
    else if (data.type === "SOE_BROWSER_AI_MENTOR") endpoint = "/api/browser/ai-mentor";
    else if (data.type === "SOE_GENERATE_FLASHCARD") endpoint = "/api/browser/generate-flashcard";
    else if (data.type === "SOE_BROWSER_CADERNOS_LIST") endpoint = "/api/browser/cadernos-list";
    else if (data.type === "SOE_BROWSER_BANCA_INCREMENT") endpoint = "/api/browser/banca-increment";
    else return;

    try {
      console.log(`[ELECTRON] Proxying ${endpoint} (Token: ${token ? token.slice(0, 8) + "..." : "NULL"})`);
    } catch (e) { /* Ignore EPIPE */ }

    try {
      // Add a 30s timeout to fetch
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      const resp = await fetch(soeUrl + endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SOE-Token": token },
        body: JSON.stringify(data.payload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const result = await resp.json();
      try {
        console.log(`[ELECTRON] Proxy result for ${endpoint}:`, result ? "OK" : "ERROR");
      } catch (e) { /* Ignore EPIPE */ }

      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send("soe-browser-reply", { type: data.type, messageId: data.messageId, response: { data: result } });
      }
    } catch (error) {
      try {
        console.error(`[ELECTRON] Proxy failed for ${endpoint}:`, error.message);
      } catch (e) { /* Ignore EPIPE */ }

      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send("soe-browser-reply", { type: data.type, messageId: data.messageId, error: error.message });
      }
    }
  });

  // ── Server ────────────────────────────────────────────────────────────────────
  function resolveServerEntrypoint() {
    if (app.isPackaged) return path.join(process.resourcesPath, "app.asar.unpacked", "dist", "index.cjs");
    return path.join(__dirname, "..", "dist", "index.cjs");
  }

  function startBundledServer() {
    const serverEntrypoint = resolveServerEntrypoint();
    const dataDir = path.join(app.getPath("userData"), "data");

    return new Promise((resolve) => {
      apiProcess = fork(serverEntrypoint, {
        env: {
          ...process.env,
          NODE_ENV: "production",
          PORT: String(DEFAULT_PORT),
          DATA_DIR: dataDir,
          // Sync por QR: sem HOST=0.0.0.0 o servidor fica preso em 127.0.0.1
          // e nenhum celular da rede alcanca o PC (regressao da v6.9.0).
          HOST: "0.0.0.0",
          SOE_LOCAL_TOKEN: localToken,
        },
        stdio: ["pipe", "pipe", "pipe", "ipc"],
      });

      let loaded = false;
      const finish = (port) => { if (loaded) return; loaded = true; resolve(port); };

      apiProcess.stdout && apiProcess.stdout.on("data", (chunk) => {
        const output = String(chunk);
        const match = output.match(
          /Server running on http:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)\//,
        );
        if (match) {
          serverPort = Number(match[1]);
          finish(serverPort);
        }
      });
      apiProcess.on("exit", () => { if (!loaded) finish(DEFAULT_PORT); });
      setTimeout(() => finish(DEFAULT_PORT), 6000);
    });
  }

  // ── App lifecycle ─────────────────────────────────────────────────────────────
  app.whenReady().then(async () => {
    if (process.env.ELECTRON_START_URL) {
      createWindow(process.env.ELECTRON_START_URL);
      createTray(DEFAULT_PORT);
      return;
    }
    const port = await startBundledServer();
    createWindow("http://localhost:" + port);
    createTray(port);
    setupAutoUpdater();
  });

  app.on("window-all-closed", () => {
    if (process.platform === "darwin") return;
    if (app.isQuiting || !minimizeToTray) {
      if (apiProcess && !apiProcess.killed) apiProcess.kill();
      app.quit();
    }
  });

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length > 0) return;
    createWindow("http://localhost:" + DEFAULT_PORT);
  });

  app.on("before-quit", () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app-closing");
  });

  process.on("exit", () => {
    if (apiProcess && !apiProcess.killed) apiProcess.kill();
  });
}
