const fs = require('fs');
const path = require('path');

// Read the browser-content.js script
const content = fs.readFileSync('electron/browser-content.js', 'utf8');

// 1. Build electron/browser-preload.cjs
const preloadBody = `const { ipcRenderer } = require("electron");

// Prevent third-party web libraries (like jQuery on Browser) from detecting CommonJS module exports
if (typeof window !== "undefined") {
  try {
    delete window.module;
    delete window.exports;
  } catch (e) {}
}

window.__SOE_ELECTRON__ = true;

// Só aceita mensagens da própria página do Browser (mesma origem): um iframe ou
// anúncio injetado não pode acionar o IPC autenticado do app.
function isTrustedRelayMessage(event) {
  if (!event.data || !event.data._soe_internal) return false;
  if (event.source !== window) return false;
  const origin = event.origin || "";
  return /^https:\\/\\/([a-z0-9-]+\\.)*tecconcursos\\.com\\.br$/.test(origin);
}

// Relay from content.js (isolated window) -> React host
window.addEventListener("message", (e) => {
  if (!isTrustedRelayMessage(e)) return;
  if (e.data.type && !e.data.type.endsWith("_RESPONSE")) {
    ipcRenderer.send("soe-browser-message", e.data);
  }
});

// Relay from React host -> content.js (isolated window)
ipcRenderer.on("soe-browser-reply", (_, { type, messageId, response, error }) => {
  window.postMessage({
    type: type + "_RESPONSE",
    messageId,
    response,
    error,
    _soe_internal: true
  }, "*");
});

// ── INJECT CONTENT SCRIPT NATIVELY IN ISOLATED WORLD ──
// Isto evita falhas de CSP (Content Security Policy) da página.
${content}
`;

fs.writeFileSync('electron/browser-preload.cjs', preloadBody);
console.log('[build.cjs] electron/browser-preload.cjs gerado.');

// 2. Always copy browser-content.js to android assets (create directory if needed)
// This is tracked in git so the APK build on CI also gets the script.
const assetsDir = path.join('android', 'app', 'src', 'main', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
const targetAsset = path.join(assetsDir, 'browser-content.js');
fs.writeFileSync(targetAsset, content, 'utf8');
console.log('[build.cjs] android/app/src/main/assets/browser-content.js atualizado (' + content.length + ' bytes).');

console.log('[build.cjs] Preload built.');
