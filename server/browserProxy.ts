import { Router } from "express";
import axios from "axios";
import fs from "fs";
import path from "path";
import {
  isAllowedBrowserOrigin,
  isPrivateOrLocalHostname,
} from "./_core/lanSecurity";

// O uso real do proxy é um só: embutir o Browser (páginas e CDN) no app.
// Allowlist de host fecha o SSRF — sem ela, ?url=http://127.0.0.1:<porta>
// fazia o servidor buscar a própria máquina e a LAN para quem pedisse.
const PROXY_ALLOWED_HOST_SUFFIX = ".tecconcursos.com.br";
const PROXY_ALLOWED_HOST = "tecconcursos.com.br";

export function validateProxyTarget(targetUrl: string): URL | null {
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "80" && url.port !== "443") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    host !== PROXY_ALLOWED_HOST &&
    !host.endsWith(PROXY_ALLOWED_HOST_SUFFIX)
  ) {
    return null;
  }
  if (isPrivateOrLocalHostname(host)) return null;
  return url;
}

function escapeHtmlText(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) =>
    ch === "&"
      ? "&amp;"
      : ch === "<"
        ? "&lt;"
        : ch === ">"
          ? "&gt;"
          : ch === '"'
            ? "&quot;"
            : "&#39;",
  );
}

const router = Router();

// ── Headers de segurança que DEVEM ser removidos para o proxy funcionar ──────
// O Browser envia esses headers que impedem a exibição em iframe e bloqueiam scripts.
const BLOCKED_RESPONSE_HEADERS = [
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "x-xss-protection",
  "strict-transport-security",
  "x-content-type-options",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "permissions-policy",
  "report-to",
  "nel",
];

// ── Cache do script de rastreio para performance ──────────────────────────────
let cachedScript: string | null = null;
const getBrowserScript = (): string => {
  if (cachedScript) return cachedScript;
  try {
    const candidatePaths = [
      path.join(process.cwd(), "electron", "browser-content.js"),
      path.join(__dirname, "..", "electron", "browser-content.js"),
      path.join(__dirname, "electron", "browser-content.js"),
      path.join(process.cwd(), "dist", "electron", "browser-content.js"),
    ];

    let content = "";
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        content = fs.readFileSync(p, "utf8");
        break;
      }
    }

    if (!content) return "";

    // Wrapper que propaga postMessage para o frame pai (necessário para o SOE capturar eventos)
    cachedScript =
      "(function() {\n" +
      "const _postMessage = window.postMessage;\n" +
      "window.postMessage = function(data, targetOrigin) {\n" +
      "    if (data && data._soe_internal) {\n" +
      "        if (window.parent && window.parent !== window) {\n" +
      "            try { window.parent.postMessage(data, '*'); } catch(e) {}\n" +
      "        }\n" +
      "        if (window.top && window.top !== window) {\n" +
      "            try { window.top.postMessage(data, '*'); } catch(e) {}\n" +
      "        }\n" +
      "    }\n" +
      "    return _postMessage.apply(this, arguments);\n" +
      "};\n" +
      content +
      "\n})();";
    return cachedScript;
  } catch (e) {
    return "";
  }
};

// ── Sanitiza cookies recebidos do Browser para funcionar no contexto do proxy ─────
// Remove flags Secure/SameSite que bloqueiam cookies via HTTP local
const sanitizeCookies = (cookies: string[]): string[] => {
  return cookies.map(
    (cookie) =>
      cookie
        .replace(/;\s*Secure/gi, "")
        .replace(/;\s*SameSite=(Strict|Lax|None)/gi, "; SameSite=Lax")
        .replace(/;\s*Domain=[^;]*/gi, ""), // Remove Domain para não conflitar com localhost
  );
};

// ── CORS só para origens conhecidas (WebView/Mobile, desktop local) ─────────
// Antes era "*" com Allow-Credentials: qualquer site lia respostas do proxy
// com as credenciais que ele mesmo fornecesse. A navegação em iframe do
// MobileBrowser não usa CORS; quem usa é o health check do app.
router.use((req: any, res: any, next: any) => {
  const origin = req.headers.origin as string | undefined;
  if (origin && isAllowedBrowserOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, DELETE, OPTIONS, HEAD, PATCH",
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, X-SOE-Token",
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

// ── Endpoint rápido de saúde para verificar conectividade do proxy ────────────
router.get("/health", (req: any, res: any) => {
  res.json({ ok: true, proxy: "browser", timestamp: Date.now() });
});

router.all("*", async (req: any, res: any) => {
  let targetUrl = req.query.url as string;

  // ── Resolução da URL de destino ────────────────────────────────────────────
  // Se não há ?url=, trata o path como caminho relativo no Browser
  if (!targetUrl) {
    const relativePath = req.path;

    if (relativePath.startsWith("/cdn/")) {
      targetUrl = "https://cdn.tecconcursos.com.br" + relativePath.substring(4);
    } else {
      targetUrl = "https://www.tecconcursos.com.br" + (relativePath || "/");
    }

    // Repassa todos os query params exceto 'url'
    const query = { ...req.query };
    delete query.url;
    const qs = new URLSearchParams(query as any).toString();
    if (qs) targetUrl += "?" + qs;
  }

  // Garante protocolo correto
  if (!targetUrl.startsWith("http")) {
    targetUrl =
      "https://www.tecconcursos.com.br" +
      (targetUrl.startsWith("/") ? "" : "/") +
      targetUrl;
  }

  // Evita loops circulares
  if (targetUrl.includes("/api/browser-proxy")) {
    targetUrl = "https://www.tecconcursos.com.br/questoes";
  }

  // SSRF: só o host do Browser (e subdomínios) pode ser buscado pelo servidor.
  const validatedTarget = validateProxyTarget(targetUrl);
  if (!validatedTarget) {
    return res.status(403).json({ error: "Destino não autorizado." });
  }
  targetUrl = validatedTarget.href;

  // console.log(`[Browser Proxy] [${req.method}] -> ${targetUrl}`);

  try {
    const clientCookies = req.headers.cookie || "";

    const headers: any = {
      "User-Agent":
        req.headers["user-agent"] ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      Accept: req.headers.accept || "text/html,*/*",
      "Accept-Language": req.headers["accept-language"] || "pt-BR,pt;q=0.9",
      Referer: targetUrl, // Dinâmico para não quebrar login
      Cookie: clientCookies,
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "same-origin",
    };

    // Adiciona Origin para POST/PUT/DELETE
    if (req.method !== "GET" && req.method !== "HEAD") {
      headers["Origin"] = "https://www.tecconcursos.com.br";
    }

    // Sem compressão: simplifica o processamento do corpo HTML
    delete headers["accept-encoding"];

    const axiosConfig: any = {
      method: req.method,
      url: targetUrl,
      headers,
      timeout: 35000,
      responseType: "arraybuffer",
      maxRedirects: 0, // CRITICAL: let the browser handle redirects to save cookies
      validateStatus: () => true,
    };

    if (req.method !== "GET" && req.method !== "HEAD") {
      axiosConfig.data = req.body;
      if (req.headers["content-type"]) {
        axiosConfig.headers["Content-Type"] = req.headers["content-type"];
      }
    }

    const response = await axios(axiosConfig);

    // ── Remove headers que bloqueiam iframe/scripts ────────────────────────
    for (const h of BLOCKED_RESPONSE_HEADERS) {
      res.removeHeader(h);
    }
    // Garante que o Express não adicione automaticamente
    response.headers["content-security-policy"] = undefined;
    response.headers["x-frame-options"] = undefined;

    // ── Tratamento da Resposta ──────────────────────────────────────────────
    res.status(response.status);

    // Repassamos cabeçalhos permitidos
    Object.keys(response.headers).forEach((key) => {
      if (!BLOCKED_RESPONSE_HEADERS.includes(key.toLowerCase())) {
        res.setHeader(key, response.headers[key]);
      }
    });

    const requestOrigin = req.headers.origin as string | undefined;
    if (requestOrigin && isAllowedBrowserOrigin(requestOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", requestOrigin);
      res.setHeader("Vary", "Origin");
    } else {
      res.removeHeader("Access-Control-Allow-Origin");
    }
    res.removeHeader("Access-Control-Allow-Credentials");

    // ── Tratamento de Cookies ──────────────────────────────────────────────
    let browserCookies = response.headers["set-cookie"];
    if (browserCookies) {
      if (typeof browserCookies === "string") browserCookies = [browserCookies];
      const modifiedCookies = browserCookies.map((c) =>
        c
          .replace(/Domain=[^;]+/gi, "") // Remove domínio original
          .replace(/Secure/gi, "") // Remove Secure
          .replace(/SameSite=[^;]+/gi, "SameSite=Lax"),
      );
      res.setHeader("set-cookie", modifiedCookies);
    }

    // ── Redirecionamento ────────────────────────────────────────────────────
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.location
    ) {
      let redirectUrl: string;
      try {
        const rawLocation = String(response.headers.location);
        redirectUrl = /^https?:\/\//i.test(rawLocation)
          ? rawLocation
          : new URL(rawLocation, targetUrl).href;
      } catch {
        return res.status(502).json({ error: "Redirect inválido." });
      }
      const redirectTarget = new URL(redirectUrl);
      // Redirect para dentro da rede não sai daqui nem como ordem ao cliente.
      if (
        (redirectTarget.protocol !== "http:" &&
          redirectTarget.protocol !== "https:") ||
        isPrivateOrLocalHostname(redirectTarget.hostname)
      ) {
        return res.status(403).json({ error: "Destino não autorizado." });
      }
      if (validateProxyTarget(redirectUrl)) {
        // Mantém no proxy; a nova requisição revalida o destino.
        redirectUrl = `/api/browser-proxy/proxy?url=${encodeURIComponent(redirectUrl)}`;
      }
      return res.redirect(redirectUrl);
    }

    let body = Buffer.from(response.data);
    const contentType = String(
      response.headers["content-type"] || "",
    ).toLowerCase();

    // ── Injeção e Reescrita (HTML e CSS) ───────────────────────────────────
    if (contentType.includes("text/html")) {
      let html = body.toString("utf8");

      // Script de ponte SOE
      const browserScript = getBrowserScript();
      const bridgeScript =
        "<script>" +
        "(function(){" +
        "window.__SOE_PROXY__=true;" +
        "var opm=window.postMessage;" +
        "window.postMessage=function(d,t){" +
        "if(d&&d._soe_internal){" +
        "if(window.parent!==window){try{window.parent.postMessage(d,'*');}catch(e){}}" +
        "if(window.top!==window){try{window.top.postMessage(d,'*');}catch(e){}}" +
        "}" +
        "return opm.apply(window,arguments);" +
        "};" +
        "})();" +
        "</script>" +
        (browserScript ? "<script>" + browserScript + "</script>" : "");

      // Injeta logo após abertura do <head>
      if (/<head[\s>]/i.test(html)) {
        html = html.replace(/<head([\s>])/i, "<head$1" + bridgeScript);
      } else if (/<body[\s>]/i.test(html)) {
        html = html.replace(/<body([\s>])/i, "<body$1" + bridgeScript);
      } else {
        html = bridgeScript + html;
      }

      // Reescrita de links para manter no proxy
      // 1. URLs absolutas do Browser e do CDN
      html = html.replace(
        /https?:\/\/(?:www\.|m\.)?tecconcursos\.com\.br/g,
        "/api/browser-proxy",
      );
      html = html.replace(
        /https?:\/\/cdn\.tecconcursos\.com\.br/g,
        "/api/browser-proxy/cdn",
      );

      // 2. URLs relativas em atributos HTML — evita duplicar prefixo
      html = html.replace(
        /((?:href|src|action|data-url)=")\/(?!api\/browser|\/)/g,
        "$1/api/browser-proxy/",
      );

      // 3. Meta refresh redirects
      html = html.replace(
        /(<meta[^>]+content=["'][^"']*url=)https?:\/\/www\.tecconcursos\.com\.br/gi,
        "$1/api/browser-proxy",
      );

      res.send(html);
    } else if (contentType.includes("text/css")) {
      let css = body.toString("utf8");
      // Reescrita de fontes no CSS para passar pelo proxy de CDN
      css = css.replace(
        /https?:\/\/cdn\.tecconcursos\.com\.br/g,
        "/api/browser-proxy/cdn",
      );
      res.send(css);
    } else {
      res.send(body);
    }
  } catch (e: any) {
    console.error("[Browser Proxy] Erro Critico:", e.message);

    const isHtmlRequest =
      req.path === "/" ||
      req.path === "/proxy" ||
      (req.headers.accept && req.headers.accept.includes("text/html"));

    if (isHtmlRequest) {
      res
        .status(500)
        .send(
          "<html><body style='padding:40px;font-family:system-ui;text-align:center;background:#0f172a;color:white;height:100vh;box-sizing:border-box;'>" +
            "<h1 style='color:#f87171;'>Falha na Conexao</h1>" +
            "<p style='opacity:0.7;'>Nao foi possivel carregar o Browser atraves do tunel SOE.</p>" +
            "<code style='display:block;padding:15px;background:#1e293b;border-radius:8px;margin:20px 0;word-break:break-all;'>" +
            escapeHtmlText(e.message) +
            "</code>" +
            "<button onclick='window.location.reload()' style='padding:12px 24px;background:#3b82f6;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;'>Tentar Novamente</button>" +
            "<p style='margin-top:40px;font-size:12px;opacity:0.4;'>URL: " +
            escapeHtmlText(targetUrl) +
            "</p>" +
            "</body></html>",
        );
    } else {
      res.status(500).send(e.message);
    }
  }
});

export default router;
