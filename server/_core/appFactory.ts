import { registerOAuthRoutes } from "./oauth";
import express from "express";
import { createServer, Server } from "http";
import net from "net";
import path from "path";
import os from "os";
import fs from "fs";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createContext } from "./context";
import * as storage from "../jsonStorage";
import { syncCors } from "./syncCors";
import { gzipResponses } from "./compress";
import { handleBrowserAnswer } from "../browserCaptureService";
import {
  findBestDisciplineMatch,
  findBestTopicMatch,
  analyzeDisciplineOrTopicWithAI,
} from "../browserDisciplineMatcher";
import browserProxy from "../browserProxy";
import { setFallbackApiKeyResolver } from "../aiProviders";
import { readDatabase as readDatabaseSync } from "../jsonStorage";
import { normalizeString, isFuzzyMatch } from "../../shared/utils";
import { formatDateForDb } from "../../shared/scheduling";
import { localDayISO } from "../../shared/localDay";

export function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(port, "0.0.0.0", () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

export async function findAvailablePort(
  startPort: number = 3000,
): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

/**
 * Reserva de chave de IA: quando uma tela chama a IA sem mandar a chave (outra
 * máquina, localStorage limpo), usamos a chave salva nas configurações.
 */
function installAiKeyFallback(): void {
  setFallbackApiKeyResolver(() => {
    try {
      const db = readDatabaseSync();
      const user = db.users?.[0];
      return String(user?.settings?.aiApiKey || "").trim() || null;
    } catch {
      return null;
    }
  });
}

export async function configureApp(): Promise<{
  app: express.Express;
  server: Server;
}> {
  installAiKeyFallback();
  // Garante que existe pelo menos um usuário no banco (necessário para Browser no Electron)
  try {
    await storage.upsertUser({
      openId: "local-user",
      name: "Usuário Local",
      email: "local@estudos.local",
      loginMethod: "local",
      role: "admin",
    });
  } catch (e) {
    console.error("Error ensuring local user:", e);
  }

  const app = express();
  const server = createServer(app);

  // Compressão primeiro: todo o resto se beneficia.
  app.use(gzipResponses());
  // Limite alto para backups/PDFs, mas não 1 GB por requisição (DoS local).
  app.get("/api/health", (_req: any, res: any) => {
    let version = process.env.npm_package_version || "dev";
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
      );
      version = pkg.version || version;
    } catch {}
    res.json({
      status: "ok",
      version,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.use(express.json({ limit: "128mb" }));
  app.use(express.urlencoded({ limit: "128mb", extended: true }));
  app.use(express.text({ limit: "128mb" }));

  // ── CORS restrito para /api/sync/* e /api/backup/* ────────────────────
  app.use("/api/sync", syncCors);
  app.use("/api/backup", syncCors);

  // ── Guarda de acesso remoto ───────────────────────────────────────────
  // Loopback (desktop, Electron, userscript no próprio PC) é confiável.
  // Qualquer acesso vindo da rede precisa apresentar o push token do usuário,
  // senão /api/sync/export entregava o banco inteiro (com chaves de IA) para
  // qualquer dispositivo no mesmo Wi-Fi.
  const LOOPBACK_ADDRESSES = new Set([
    "127.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "localhost",
  ]);

  const isLoopbackRequest = (req: any): boolean => {
    const address = req.socket?.remoteAddress || "";
    return LOOPBACK_ADDRESSES.has(address);
  };

  const requireTokenIfRemote = async (req: any, res: any, next: any) => {
    try {
      if (req.method === "OPTIONS" || isLoopbackRequest(req)) return next();
      const rawToken =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (rawToken) {
        const user = await storage.getUserByPushToken(String(rawToken));
        if (user) return next();
      }
      return res.status(401).json({
        error:
          "Acesso remoto exige o token de sincronização (header X-SOE-Token).",
      });
    } catch (error) {
      next(error);
    }
  };

  // Compatibilidade silenciosa: extensão antiga instalada ainda chama as
  // rotas anteriores à renomeação para "Browser"; reescreve para as novas.
  app.use((req: any, _res: any, next: any) => {
    if (
      req.url.startsWith("/api/tec-browser/") ||
      req.url === "/api/tec-browser"
    ) {
      req.url = "/api/browser-proxy" + req.url.slice("/api/tec-browser".length);
    } else if (req.url.startsWith("/api/tec/") || req.url === "/api/tec") {
      req.url = "/api/browser" + req.url.slice("/api/tec".length);
    }
    next();
  });

  app.use("/api/sync", requireTokenIfRemote);
  app.use("/api/backup", requireTokenIfRemote);
  app.use("/api/browser", requireTokenIfRemote);

  // CSRF: um <form> de site malicioso consegue POSTar text/plain mesmo sem
  // CORS. Exigimos JSON (ou o header X-SOE-Sync, que dispara preflight).
  app.use("/api/sync", (req: any, res: any, next: any) => {
    if (
      req.method === "POST" &&
      !req.is("application/json") &&
      req.headers["x-soe-sync"] !== "1"
    ) {
      return res.status(415).json({
        error: "Envie o payload como application/json.",
      });
    }
    next();
  });

  // CORS for Browser real-time push (userscript Tampermonkey / extensão).
  // Antes era "*", o que deixava qualquer site disparar /api/browser/ai-mentor
  // (gasto de créditos de IA) e gravar dados. Agora só origens conhecidas.
  const BROWSER_ALLOWED_ORIGINS = new Set([
    "https://www.tecconcursos.com.br",
    "https://tecconcursos.com.br",
  ]);

  const isAllowedBrowserOrigin = (origin: string): boolean => {
    if (BROWSER_ALLOWED_ORIGINS.has(origin)) return true;
    return (
      origin.startsWith("chrome-extension://") ||
      origin.startsWith("moz-extension://") ||
      origin.startsWith("capacitor://") ||
      origin.startsWith("http://localhost") ||
      origin.startsWith("http://127.0.0.1") ||
      origin.startsWith("https://localhost")
    );
  };

  app.use("/api/browser", (req: any, res: any, next: any) => {
    const origin = req.headers.origin as string | undefined;
    if (origin) {
      if (!isAllowedBrowserOrigin(origin)) {
        return res.status(403).json({ error: "Origem não autorizada." });
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Accept, X-SOE-Token",
    );
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // OAuth callback under /api/oauth/callback
  // ── Proxy Diário Oficial da União (evita CORS no browser) ─────────────────
  // Route for capturing debug logs from the Browser content script
  app.post("/api/_debug_log", (req: any, res: any) => {
    // Log opcional (SOE_DEBUG_BROWSER=1). Sem isso, não grava nada em disco.
    if (process.env.SOE_DEBUG_BROWSER === "1") {
      try {
        fs.appendFileSync(
          path.join(os.tmpdir(), "soe_webview.log"),
          JSON.stringify(req.body) + "\n",
        );
      } catch {}
    }
    res.json({ ok: true });
  });

  app.use("/api/dou-proxy", async (req: any, res: any) => {
    try {
      const name = req.query.name as string;
      if (!name || name.trim().length < 3) {
        return res.status(400).json({ error: "Nome inválido" });
      }

      const trimmed = name.trim();

      // O DOU expõe uma API JSON interna usada pelo portal.
      // Endpoint descoberto inspecionando as requisições XHR do site.
      const apiURL = "https://www.in.gov.br/consulta/-/buscar/dou";
      const params = new URLSearchParams({
        q: `"${trimmed}"`,
        s: "todos",
        exactDate: "all",
        sortType: "0",
        delta: "20",
        currentPage: "1",
      });

      const response = await fetch(`${apiURL}?${params.toString()}`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          Accept: "application/json, text/html, */*",
          "Accept-Language": "pt-BR,pt;q=0.9",
          Referer: "https://www.in.gov.br/",
          "X-Requested-With": "XMLHttpRequest",
        },
        signal: AbortSignal.timeout(25000),
      });

      const contentType = response.headers.get("content-type") ?? "";

      // Se retornou JSON direto, ótimo
      if (contentType.includes("application/json")) {
        const json = await response.json();
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.json(json);
      }

      // Senão, tenta a API de busca interna (endpoint AJAX do Liferay que o DOU usa)
      const ajaxURL = `https://www.in.gov.br/consulta/-/buscar/dou`;
      const ajaxParams = new URLSearchParams({
        q: `"${trimmed}"`,
        s: "todos",
        exactDate: "all",
        sortType: "0",
      });

      const ajaxResp = await fetch(`${ajaxURL}?${ajaxParams}`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "pt-BR,pt;q=0.9",
        },
        signal: AbortSignal.timeout(25000),
      });

      if (!ajaxResp.ok) {
        return res
          .status(ajaxResp.status)
          .json({ error: `DOU retornou ${ajaxResp.status}` });
      }

      const html = await ajaxResp.text();
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(html);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e) });
    }
  });

  // ── Proxy Browser para Mobile (Navegador Integrado) ───────────────────────────
  app.use("/api/browser-proxy", browserProxy);

  // ── Proxy DOU via API de pesquisa JSON ─────────────────────────────────────
  // O portal in.gov.br usa uma API REST interna. Este endpoint a chama
  // diretamente e devolve JSON estruturado pro cliente.
  app.get("/api/dou-search", async (req: any, res: any) => {
    try {
      const name = req.query.name as string;
      if (!name || name.trim().length < 3) {
        return res.status(400).json({ error: "Nome inválido" });
      }

      const trimmed = name.trim();

      // API de busca JSON do DOU (endpoint interno do Liferay/portal)
      // Descoberto via DevTools no portal in.gov.br
      const endpoints = [
        // Endpoint 1: API REST do DOU (delta=100 para pegar mais ocorrências)
        `https://www.in.gov.br/consulta/-/buscar/dou?q=${encodeURIComponent(`"${trimmed}"`)}&s=todos&exactDate=all&sortType=0&delta=100&currentPage=1`,
        // Endpoint 2: versão alternativa
        `https://in.gov.br/web/guest/consulta/-/buscar/dou?q=${encodeURIComponent(`"${trimmed}"`)}&s=todos`,
      ];

      let lastError = "";
      for (const url of endpoints) {
        try {
          const r = await fetch(url, {
            headers: {
              "User-Agent": "Mozilla/5.0 (compatible)",
              Accept: "application/json,text/html,*/*",
              "Accept-Language": "pt-BR",
            },
            signal: AbortSignal.timeout(20000),
          });

          const ct = r.headers.get("content-type") ?? "";
          if (ct.includes("json")) {
            const json = await r.json();
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Access-Control-Allow-Origin", "*");
            return res.json({ source: "json", data: json });
          }

          const html = await r.text();

          // Extrai dados do HTML usando regex (mais robusto que DOMParser no Node)
          const results: any[] = [];

          // Padrão 1: data-id nos elementos
          const dataIdPattern =
            /data-id="([^"]+)"[^>]*>[\s\S]*?<[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/[^>]*>/gi;
          let m;
          while ((m = dataIdPattern.exec(html)) !== null) {
            results.push({
              id: m[1],
              title: m[2].replace(/<[^>]+>/g, "").trim(),
            });
          }

          // Padrão 2: links de resultados /web/dou/-/...
          const linkPattern =
            /href="(\/web\/dou\/-\/[^"]+)"[^>]*>\s*<[^>]*>([\s\S]*?)<\/[^>]*>/gi;
          while ((m = linkPattern.exec(html)) !== null) {
            const title = m[2].replace(/<[^>]+>/g, "").trim();
            if (title.length > 5) {
              results.push({
                id: m[1],
                title,
                url: `https://www.in.gov.br${m[1]}`,
              });
            }
          }

          // Padrão 3: contar total de resultados
          const totalMatch =
            html.match(/(\d+)\s+resultado[s]?\s+encontrado/i) ||
            html.match(/"total"\s*:\s*(\d+)/i) ||
            html.match(/totalHits["']?\s*:\s*(\d+)/i) ||
            html.match(/(\d+)\s+publicaç/i);
          const total = totalMatch ? parseInt(totalMatch[1]) : results.length;

          // Padrão 4: extrair JSON embutido no HTML (scripts com dados)
          const jsonScriptMatch =
            html.match(
              /window\.__INITIAL_STATE__\s*=\s*({[\s\S]*?});\s*<\/script>/i,
            ) || html.match(/var\s+resultados\s*=\s*(\[[\s\S]*?\]);\s*</i);
          if (jsonScriptMatch) {
            try {
              const parsed = JSON.parse(jsonScriptMatch[1]);
              const items =
                parsed.results ||
                parsed.items ||
                (Array.isArray(parsed) ? parsed : []);
              items.forEach((item: any, i: number) => {
                results.push({
                  id: item.id || item.urlTitle || `json-${i}`,
                  title: item.title || item.titulo || item.name || "",
                  date: item.pubDate || item.data || "",
                  url: item.url || item.urlTitle || "",
                });
              });
            } catch {
              /* ignora */
            }
          }

          // Deduplica resultados pelo ID ou Título
          const uniqueResults = [];
          const seen = new Set();
          for (const r of results) {
            const key = r.id || r.title;
            if (!seen.has(key)) {
              seen.add(key);
              uniqueResults.push(r);
            }
          }

          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Access-Control-Allow-Origin", "*");
          return res.json({
            source: "html-parsed",
            results: uniqueResults,
            total: Math.max(total, uniqueResults.length),
            rawLength: html.length,
          });
        } catch (err: any) {
          lastError = String(err?.message ?? err);
          continue;
        }
      }

      return res
        .status(502)
        .json({ error: `Todos os endpoints falharam: ${lastError}` });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e) });
    }
  });

  registerOAuthRoutes(app);

  /**
   * POST /api/browser/caderno-push
   * Recebe estatísticas de um caderno Browser enviadas pelo userscript.
   * Autenticado via header X-SOE-Token (gerado em import.generatePushToken).
   *
   * Body: { cadernoId, cadernoUrl, disciplina, rows: [{ disciplina, assunto, acertos, erros }] }
   */
  app.post("/api/browser/caderno-push", async (req: any, res: any) => {
    try {
      // Só a importação explícita pode escrever totais absolutos por tópico.
      // A captura automática (assistida) conta uma resposta por incremento.
      if (req.body?.mode !== "import") {
        return res.status(409).json({
          error:
            "Sincronização automática de caderno desativada. Use a importação de caderno no app.",
        });
      }
      const token =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (!token)
        return res.status(401).json({
          error: "Header X-SOE-Token ausente ou query ?token= não informado",
        });

      const user = await storage.getUserByPushToken(token);
      if (!user)
        return res.status(401).json({
          error:
            "Token inválido. Gere um novo token em: Mentor → Cadernos Tempo Real → Gerar Token.",
        });

      const {
        cadernoId,
        cadernoUrl,
        disciplina: disciplinaHint,
        rows,
      } = req.body as {
        cadernoId: string;
        cadernoUrl: string;
        disciplina: string;
        rows: Array<{
          disciplina: string;
          assunto: string;
          acertos: number;
          erros: number;
          total?: number;
          incidencia?: number; // 0–100 ou 0.0–1.0 do Browser
          totalQuestoesBanca?: number;
          bancaDominante?: string;
          dificuldade?: number;
        }>;
      };

      if (!rows || !Array.isArray(rows) || rows.length === 0) {
        return res
          .status(400)
          .json({ error: "Nenhum dado recebido no campo 'rows'" });
      }

      const fmtDate = (d: Date) => {
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
      };

      // Helpers reusados do fluxo XLSX
      function getScheduleParamsLocal(settings: any) {
        return {
          testIntervalDays: settings?.testIntervalDays ?? 3,
          revisionIntervalDays: settings?.revisionIntervalDays ?? 25,
          revisionSecondPhaseDays: settings?.revisionSecondPhaseDays ?? 50,
        };
      }

      function calculateRevisionDatesLocal(studyDate: Date, p: any) {
        const revisions: any[] = [];
        let cur = new Date(studyDate);
        const ms = (d: number) => d * 86400000;
        for (let i = 1; i <= 5; i++) {
          cur = new Date(cur.getTime() + ms(p.revisionIntervalDays));
          revisions.push({
            date: new Date(cur),
            revisionNumber: i,
            type: "revision",
          });
        }
        for (let i = 6; i <= 15; i++) {
          cur = new Date(cur.getTime() + ms(p.revisionSecondPhaseDays));
          revisions.push({
            date: new Date(cur),
            revisionNumber: i,
            type: "revision",
          });
        }
        return revisions;
      }

      function generateTestsLocal(
        studyDate: Date,
        revisions: any[],
        intervalDays: number,
      ) {
        // 0 = simulados desativados; sem a guarda o while não avança.
        if (!Number.isFinite(intervalDays) || intervalDays <= 0) return [];
        const tests: any[] = [];
        let prev = new Date(studyDate);
        let n = 1;
        const ms = (d: number) => d * 86400000;
        for (const rev of revisions) {
          let cur = new Date(prev.getTime() + intervalDays * ms(1));
          while (cur.getTime() < rev.date.getTime() - 2 * ms(1)) {
            tests.push({
              date: new Date(cur),
              revisionNumber: n++,
              type: "test",
            });
            cur = new Date(
              cur.getTime() +
                (intervalDays +
                  Math.floor(Math.random() * Math.max(1, intervalDays))) *
                  ms(1),
            );
          }
          prev = rev.date;
        }
        return tests;
      }

      let disciplines = await storage.getDisciplinesByUser(user.id);
      let topics = await storage.getTopicsByUser(user.id);
      let updated = 0,
        created = 0;
      const topicsWithNewErrors: {
        topicId: number;
        topicName: string;
        newErrors: number;
      }[] = [];

      for (const row of rows) {
        const discName = (row.disciplina || disciplinaHint || "Browser").trim();
        const assuntoName = (row.assunto || "").trim();
        if (!assuntoName) continue;

        // Skip rows with no performance data (e.g. from scrapeQuestionHeader which
        // only captures topic/discipline names, not per-topic stats)
        if ((row.acertos || 0) + (row.erros || 0) === 0) continue;

        // Match or create discipline with intelligence
        const userSettings = await storage.getUserSettings(user.id);
        const discMatch = findBestDisciplineMatch(
          disciplines,
          discName,
          assuntoName,
          userSettings?.browserDisciplineAliases,
          topics,
        );
        let disc = discMatch.discipline;

        if (!disc && storage.isDisciplineNameBlocked(user.id, discName)) {
          continue;
        }

        if (!disc) {
          const aiAnalysis = await analyzeDisciplineOrTopicWithAI({
            incomingDiscipline: discName,
            incomingTopic: assuntoName,
            existingDisciplines: disciplines,
            existingTopics: topics,
            userSettings,
          });
          if (aiAnalysis.matchedDisciplineId) {
            disc =
              disciplines.find(
                (d) => d.id === aiAnalysis.matchedDisciplineId,
              ) || null;
          }

          // Only create new discipline if AI explicitly says it should be created
          if (!disc && aiAnalysis.shouldCreateNew) {
            console.log(
              `[Browser Push] Creating new discipline: "${discName}" (AI explicitly approved)`,
            );
            const { id } = await storage.createDiscipline({
              userId: user.id,
              name: discName,
              color: "#6366f1",
              weight: 1,
            });
            disciplines = await storage.getDisciplinesByUser(user.id);
            disc = disciplines.find((d) => d.id === id)!;
          } else if (!disc) {
            console.log(
              `[Browser Push] Skipping discipline creation for "${discName}" - AI did not approve new discipline creation`,
            );
            continue; // Skip this row if we can't match and can't create
          }
        }

        // Match or create topic with intelligence
        const topicMatch = findBestTopicMatch(topics, assuntoName, disc!.id);
        let topic = topicMatch.topic;

        if (topic) {
          const prevCorrect = topic.performance?.correctCount ?? 0;
          const prevErrors = topic.performance?.errorCount ?? 0;
          const prevTotal = prevCorrect + prevErrors;

          if (row.acertos === prevCorrect && row.erros === prevErrors) {
            // Nada mudou no desempenho comparado ao salvo no sistema.
            continue;
          }

          // Sanity check: if this is a single-row push and the new total is
          // suspiciously larger than the existing count, it's likely caderno-level
          // totals being incorrectly assigned to a single topic. Skip it.
          const incomingTotal = (row.acertos || 0) + (row.erros || 0);
          if (
            rows.length === 1 &&
            prevTotal > 0 &&
            incomingTotal > prevTotal * 10 &&
            incomingTotal - prevTotal > 50
          ) {
            console.warn(
              `[Browser Push] Rejecting suspicious single-row update for "${topic.name}": ` +
                `${prevTotal} → ${incomingTotal} (+${incomingTotal - prevTotal}). ` +
                `Likely caderno-level totals, not per-topic stats.`,
            );
            continue;
          }

          const newErrors = row.erros - prevErrors;
          await storage.setTopicPerformance(topic.id, user.id, {
            correctCount: row.acertos,
            errorCount: row.erros,
            ...(row.incidencia !== undefined
              ? {
                  incidencia:
                    row.incidencia > 1 ? row.incidencia / 100 : row.incidencia,
                }
              : {}),
            ...(row.totalQuestoesBanca !== undefined
              ? { totalQuestoesBanca: row.totalQuestoesBanca }
              : {}),
            ...(row.bancaDominante
              ? { bancaDominante: row.bancaDominante }
              : {}),
            ...(row.dificuldade !== undefined
              ? { dificuldade: row.dificuldade }
              : {}),
          });
          if (newErrors > 0)
            topicsWithNewErrors.push({
              topicId: topic.id,
              topicName: topic.name,
              newErrors,
            });
          updated++;
        } else {
          const studyDate = fmtDate(new Date());
          const { id: topicId } = await storage.createTopic({
            userId: user.id,
            disciplineId: disc!.id,
            name: assuntoName,
            studyDate,
            notes: null,
          });
          const settings = await storage.getUserSettings(user.id);
          const params = getScheduleParamsLocal(settings);
          const studyDateObj = new Date(studyDate);
          const revisions = calculateRevisionDatesLocal(studyDateObj, params);
          const tests = generateTestsLocal(
            studyDateObj,
            revisions,
            params.testIntervalDays,
          );
          const allActs = [...revisions, ...tests].sort(
            (a, b) => a.date.getTime() - b.date.getTime(),
          );
          await storage.createRevisions(
            allActs.map((a) => ({
              userId: user.id,
              topicId,
              scheduledDate: fmtDate(a.date),
              type: a.type as "revision" | "test",
              revisionNumber: a.revisionNumber,
              completed: false,
            })),
          );
          await storage.setTopicPerformance(topicId, user.id, {
            correctCount: row.acertos,
            errorCount: row.erros,
          });
          topics = await storage.getTopicsByUser(user.id);
          created++;
        }
      }

      // Salva snapshot Browser (igual ao fluxo XLSX)
      const allTopicsNow = await storage.getTopicsByUser(user.id);
      const allDiscsNow = await storage.getDisciplinesByUser(user.id);
      const snapshotTopics = allTopicsNow
        .filter((t) => t.performance && t.performance.questionsResolved > 0)
        .map((t) => ({
          topicName: t.name,
          disciplineName:
            allDiscsNow.find((d) => d.id === t.disciplineId)?.name ??
            "Desconhecida",
          questionsResolved: t.performance!.questionsResolved,
          correctCount: t.performance!.correctCount,
          errorCount: t.performance!.errorCount,
          accuracy: t.performance!.accuracy,
        }));
      await storage.saveBrowserSnapshot(user.id, snapshotTopics);

      // Registra caderno como conhecido
      await storage.saveCadernoBrowser(user.id, {
        cadernoId: cadernoId || "unknown",
        cadernoUrl: cadernoUrl || "",
        disciplina: disciplinaHint || rows[0]?.disciplina || "Desconhecida",
        lastSync: new Date().toISOString(),
        topicsCount: rows.length,
      });

      res.json({
        success: true,
        updated,
        created,
        topicsWithNewErrors,
        message: `✓ ${updated} assunto(s) atualizado(s), ${created} criado(s). Snapshot salvo.`,
      });
    } catch (e: any) {
      console.error("[Browser Push]", e);
      res.status(500).json({ error: e.message ?? "Erro interno" });
    }
  });

  // Tracker de alertas (User -> Topic -> Timestamps de erros)
  const userErrorTracker = new Map<number, Map<number, number[]>>();

  // Cache de deduplicação em memória (Key -> Timestamp)
  const browserDedupCache = new Map<string, number>();
  // Assinatura da questão -> timestamp: a MESMA questão nunca conta duas vezes,
  // mesmo que o cliente mude a URL entre a resposta e o comentário.
  const browserSignatureCache = new Map<string, number>();
  const BROWSER_SIGNATURE_TTL_MS = 10 * 60 * 1000;

  app.post(
    "/api/browser/increment",
    express.json({ limit: "2mb" }),
    async (req: any, res: any) => {
      try {
        const token =
          (req.headers["x-soe-token"] as string) || (req.query.token as string);
        if (!token) return res.status(401).json({ error: "Token ausente" });

        const user = await storage.getUserByPushToken(token);
        if (!user)
          return res.status(401).json({ error: "Push Token inválido" });

        const {
          cadernoId,
          cadernoUrl,
          disciplina: rawDisciplina,
          assunto: assuntoName,
          correctAdd,
          errorAdd,
          timeSpentSeconds,
          dedupKey,
          questionSignature,
        } = req.body;

        const disciplinaName = rawDisciplina || "Browser";

        // Cada resposta é registrada uma vez: +1 acerto OU +1 erro.
        const deltaQuestoes =
          Math.abs(Number(correctAdd) || 0) + Math.abs(Number(errorAdd) || 0);
        if (deltaQuestoes > 1) {
          return res.status(400).json({
            error:
              "Incremento inválido: cada resposta registra no máximo uma questão.",
            received: { correctAdd, errorAdd },
          });
        }

        // Deduplicação por identidade da questão: vale 10 minutos e é o que
        // impede a mesma resposta de contar duas vezes.
        if (questionSignature) {
          const signatureKey = `${user.id}:${String(questionSignature).slice(0, 120)}`;
          const now = Date.now();
          const seenAt = browserSignatureCache.get(signatureKey);
          if (seenAt && now - seenAt < BROWSER_SIGNATURE_TTL_MS) {
            console.log(
              `[Browser SERVER] Questão já contabilizada (${signatureKey}) — ignorando`,
            );
            return res.json({ ok: true, duplicated: true });
          }
          browserSignatureCache.set(signatureKey, now);
          if (browserSignatureCache.size > 2000) {
            for (const [key, stamp] of browserSignatureCache) {
              if (now - stamp > BROWSER_SIGNATURE_TTL_MS) {
                browserSignatureCache.delete(key);
              }
            }
          }
        }

        // Deduplicação básica: se a mesma questão for enviada em menos de 15s, ignora
        if (dedupKey) {
          const now = Date.now();
          const lastSeen = browserDedupCache.get(dedupKey);
          if (lastSeen && now - lastSeen < 15000) {
            console.log(
              `[Browser SERVER] Deduplicando requisição para ${dedupKey}`,
            );
            return res.json({ ok: true, duplicated: true });
          }
          browserDedupCache.set(dedupKey, now);
          if (browserDedupCache.size > 1000) browserDedupCache.clear();
        }

        console.log(
          `[Browser SERVER] Incremento: ${assuntoName} [${disciplinaName}] (+${correctAdd}a, +${errorAdd}e, ${timeSpentSeconds}s)`,
        );

        // v6.9.5: classificação local-primeiro (IA só como último recurso),
        // tentativa com horário, pendência quando não dá para classificar,
        // evento "estudou hoje" e conclusão de no máximo UMA revisão de teste
        // por bloco de N questões. Tudo isso em server/browserCaptureService.ts.
        const result = await handleBrowserAnswer(user.id, {
          cadernoId,
          cadernoUrl,
          disciplina: rawDisciplina,
          assunto: assuntoName,
          questionLabel: req.body.questionLabel,
          questionStatement: req.body.questionStatement,
          correctAdd,
          errorAdd,
          timeSpentSeconds,
          dedupKey,
          questionSignature,
          questionId: req.body.questionId,
        });

        // Feature 3: Sirene de Ilusão de Competência (só quando a questão foi
        // classificada: sem tópico não há padrão de erro a apontar).
        let blockPage = false;
        let alertMessage = "";
        const alertTopicId = result.topicId;
        if (errorAdd && errorAdd > 0 && alertTopicId) {
          let topicsMap = userErrorTracker.get(user.id);
          if (!topicsMap) {
            topicsMap = new Map();
            userErrorTracker.set(user.id, topicsMap);
          }
          let times = topicsMap.get(alertTopicId) || [];
          const now = Date.now();
          // Keep only errors from the last 3 minutes
          times = times.filter((t) => now - t < 3 * 60 * 1000);
          times.push(now);
          topicsMap.set(alertTopicId, times);

          if (times.length >= 3) {
            blockPage = true;
            alertMessage = `⚠️ SOE Mentor: Sinto uma deficiência teórica de base aguda no assunto '${assuntoName}'. Você errou ${times.length} vezes em um curto espaço de tempo. Sugiro estancar o cansaço. Por favor, vá ler seu resumo / Grife a teoria novamente!`;
            topicsMap.set(alertTopicId, []); // reseta
          }
        } else if (correctAdd && correctAdd > 0 && alertTopicId) {
          // Se acertou, pode limpar o contador daquele assunto
          const topicsMap = userErrorTracker.get(user.id);
          if (topicsMap && topicsMap.has(alertTopicId)) {
            topicsMap.set(alertTopicId, []);
          }
        }

        res.json({
          success: true,
          message: result.pending
            ? "Resposta registrada — classificação pendente"
            : "Estatística incrementada com sucesso",
          blockPage,
          alertMessage,
          pending: result.pending,
          topicId: result.topicId,
          topicName: result.topicName,
          attemptedId: result.attemptId,
          autoCompleted: result.autoCompleted,
          theorySuggestion: result.theorySuggestion,
          classification: {
            source: result.matchedBy,
            reason: result.reason,
          },
        });
      } catch (e: any) {
        console.error("[Browser Increment]", e);
        res
          .status(e?.status === 400 ? 400 : 500)
          .json({ error: e.message ?? "Erro interno" });
      }
    },
  );

  /**
   * POST /api/browser/wrong-question
   * Recebe dados de uma questão que o usuário errou diretamente da extensão.
   */
  app.post(
    "/api/browser/wrong-question",
    express.json({ limit: "2mb" }),
    async (req: any, res: any) => {
      try {
        const token =
          (req.headers["x-soe-token"] as string) || (req.query.token as string);
        if (!token) return res.status(401).json({ error: "Token ausente" });

        const user = await storage.getUserByPushToken(token);
        if (!user)
          return res.status(401).json({ error: "Push Token inválido" });

        const {
          questionId,
          banca,
          year,
          contest,
          statement,
          alternatives,
          correctAnswer,
          userAnswer,
          resolution,
          disciplina: disciplinaName,
          assunto: assuntoName,
        } = req.body;

        // v6.9.5: quando o enunciado não é capturado, guarda o #id de verdade e
        // marca `statementPending` — sem texto de mentira e sem perder o erro.
        const statementText = String(statement || "").trim();
        const statementPending =
          req.body.statementPending === true || statementText.length < 15;
        if (!statementText && !questionId)
          return res.status(400).json({ error: "Statement is required" });

        let disciplines = await storage.getDisciplinesByUser(user.id);
        let discId = disciplines[0]?.id; // fallback
        let topId: number | undefined = undefined;

        // Match or create discipline and topic based on the names provided by the extension
        if (disciplinaName) {
          const userSettings = await storage.getUserSettings(user.id);
          let topics = await storage.getTopicsByUser(user.id);

          const discMatch = findBestDisciplineMatch(
            disciplines,
            disciplinaName,
            assuntoName,
            userSettings?.browserDisciplineAliases,
            topics,
          );
          let disc = discMatch.discipline;

          if (!disc) {
            const aiAnalysis = await analyzeDisciplineOrTopicWithAI({
              incomingDiscipline: disciplinaName,
              incomingTopic: assuntoName || "",
              existingDisciplines: disciplines,
              existingTopics: topics,
              userSettings,
            });
            if (aiAnalysis.matchedDisciplineId) {
              disc =
                disciplines.find(
                  (d) => d.id === aiAnalysis.matchedDisciplineId,
                ) || null;
            }
          }

          if (
            !disc &&
            storage.isDisciplineNameBlocked(user.id, disciplinaName)
          ) {
            return res.status(400).json({
              error:
                "Disciplina excluída pelo usuário; recriação automática bloqueada.",
            });
          }

          if (!disc) {
            const created = await storage.createDiscipline({
              userId: user.id,
              name: disciplinaName,
              color: "#e74c3c",
              weight: 1,
            });
            discId = created.id;
            disciplines = await storage.getDisciplinesByUser(user.id);
          } else {
            discId = disc.id;
          }

          if (assuntoName && discId) {
            topics = await storage.getTopicsByUser(user.id);
            const topicMatch = findBestTopicMatch(topics, assuntoName, discId);
            let topic = topicMatch.topic;
            if (!topic) {
              const created = await storage.createTopic({
                userId: user.id,
                disciplineId: discId,
                name: assuntoName,
                // v6.9.15 (C4): `studyDate` é DIA do aluno. ISO completo aqui
                // fazia o tópico criado às 22h nascer no dia seguinte.
                studyDate: localDayISO(),
                notes: null,
              });
              topId = created.id;
            } else {
              topId = topic.id;
            }
          }
        }

        // Garantir que o topicId e disciplineId sejam passados corretamente para o storage
        await storage.saveQuestionError({
          userId: user.id,
          disciplineId: discId || 0,
          topicId: topId || 0,
          questionId,
          banca,
          year:
            typeof year === "number" ? year : parseInt(year, 10) || undefined,
          contest,
          statementPending,
          statement:
            statementText ||
            `Questão #${questionId || "?"} — enunciado não capturado`,
          alternatives: alternatives || [],
          correctAnswer,
          userAnswer,
          resolution,
        });

        res.json({
          success: true,
          message: "Questão salva em Questões Erradas!",
        });
      } catch (e: any) {
        console.error("[Browser Wrong Question]", e);
        res.status(500).json({ error: e.message ?? "Erro interno" });
      }
    },
  );

  /**
   * POST /api/browser/ai-mentor
   * Consulta a IA do Mentor diretamente do Widget do Browser
   */
  app.post(
    "/api/browser/generate-flashcard",
    express.json({ limit: "2mb" }),
    async (req: any, res: any) => {
      try {
        const token =
          (req.headers["x-soe-token"] as string) || (req.query.token as string);
        if (!token) return res.status(401).json({ error: "Token ausente" });
        const user = await storage.getUserByPushToken(token);
        if (!user) return res.status(401).json({ error: "Token inválido" });

        const { questionId } = req.body;
        if (!questionId)
          return res.status(400).json({ error: "ID da questão ausente" });

        const errors = await storage.getQuestionErrorsByUser(user.id);
        const e = errors.items.find(
          (err: any) => err.questionId === questionId,
        );
        if (!e)
          return res
            .status(404)
            .json({ error: "Questão não encontrada no banco de erros." });

        const userKey = user?.settings?.aiApiKey;
        const userProv = user?.settings?.aiProvider || "gemini";
        const apiKey =
          userKey || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY;
        const finalProvider = userKey
          ? userProv
          : process.env.GEMINI_API_KEY
            ? "gemini"
            : "openai";

        if (!apiKey)
          return res
            .status(500)
            .json({ error: "Chave de API não configurada." });

        const correctText =
          e.alternatives?.find((a: any) => a.letter === e.correctAnswer)
            ?.text || "";
        const prompt = `Você é um professor de concursos públicos especialista em memorização ativa. 
Com base na questão abaixo que o aluno errou, crie UM flashcard (pergunta e resposta) para ajudar na memorização do conceito chave.

Questão: ${e.statement}
Gabarito: ${e.correctAnswer}${correctText ? ` — "${correctText}"` : ""}
${e.resolution ? `Resolução técnica: ${e.resolution.substring(0, 1000)}` : ""}

Retorne APENAS um JSON válido, sem blocos de código markdown, sem explicações extras, seguindo este formato:
{"front": "pergunta direta e objetiva (máx 2 linhas)", "back": "resposta clara com a regra fundamental (máx 3 linhas)"}`;

        let raw = "";
        if (finalProvider === "gemini") {
          const GEMINI_MODELS = [
            "gemini-3-flash-preview",
            "gemini-2.5-flash",
            "gemini-2.0-flash",
            "gemini-1.5-flash",
          ];
          for (const model of GEMINI_MODELS) {
            try {
              const r = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                      maxOutputTokens: 512,
                      temperature: 0.4,
                    },
                  }),
                  signal: AbortSignal.timeout(30000),
                },
              );
              const d = (await r.json()) as any;
              if (d.candidates?.[0]?.content?.parts?.[0]?.text) {
                raw = d.candidates[0].content.parts[0].text;
                break;
              }
            } catch (e) {
              console.warn(`Flashcard: falha no modelo ${model}`, e);
            }
          }
        } else if (finalProvider === "openai") {
          const r = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: "gpt-4o-mini",
              messages: [{ role: "user", content: prompt }],
              max_tokens: 512,
              temperature: 0.4,
            }),
            signal: AbortSignal.timeout(30000),
          });
          const d = await r.json();
          raw = d.choices?.[0]?.message?.content || "";
        }

        if (!raw) throw new Error("IA falhou ao gerar flashcard.");
        const clean = raw.replace(/```json|```/g, "").trim();
        const parsed = JSON.parse(clean);

        await storage.createFlashcard({
          userId: user.id,
          disciplineId: e.disciplineId,
          topicId: e.topicId || undefined,
          front: parsed.front,
          back: parsed.back,
        });
        await storage.markQuestionErrorFlashcardGenerated(e.id, user.id);

        res.json({ success: true, front: parsed.front, back: parsed.back });
      } catch (e: any) {
        res.status(500).json({ error: e.message });
      }
    },
  );

  app.post(
    "/api/browser/ai-mentor",
    express.json({ limit: "2mb" }),
    async (req: any, res: any) => {
      try {
        const token =
          (req.headers["x-soe-token"] as string) || (req.query.token as string);
        let user = null;
        if (token) user = await storage.getUserByPushToken(token);

        const { questionText, subject, fatigue, discipline, questionId } =
          req.body;
        if (!questionText)
          return res.status(400).json({ error: "Texto da questão ausente" });

        // Fallback para API configurada pelo usuário, ou env
        const userKey = user?.settings?.aiApiKey;
        const userProv = user?.settings?.aiProvider || "gemini";

        const apiKey =
          userKey || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY;
        const finalProvider = userKey
          ? userProv
          : process.env.GEMINI_API_KEY
            ? "gemini"
            : "openai";

        if (!apiKey) {
          return res.status(500).json({
            error:
              "❌ Chave de API da IA não configurada. Por favor, adicione sua chave Gemini ou OpenAI na aba Perfil > Configurações de IA no SOE Desktop.",
          });
        }

        // Memory fetch (procurar notas de sobrevivência)
        let survivalNotes = "";
        let topicObj = null;
        if (user && subject && discipline) {
          const discs = await storage.getDisciplinesByUser(user.id);
          const disc = discs.find((d) => isFuzzyMatch(d.name, discipline));
          if (disc) {
            const topics = await storage.getTopicsByUser(user.id);
            topicObj = topics.find(
              (t) =>
                t.disciplineId === disc.id && isFuzzyMatch(t.name, subject),
            );
            if (topicObj && topicObj.notes) {
              survivalNotes = topicObj.notes;
              const mentorTipIdx = survivalNotes.indexOf("💡 Dica do Mentor:");
              if (mentorTipIdx !== -1) {
                survivalNotes = survivalNotes.substring(0, mentorTipIdx);
              }
            }
          }
        }

        let fatiguePrompt = "";
        if (fatigue && fatigue >= 2) {
          fatiguePrompt = `\n[ALERTA DE FADIGA: O aluno errou VÁRIAS opções recentemente] Ele está frustrado. Seja mais direto, acalme o aluno e foque apenas no pilar principal da teoria.`;
        }

        const prompt = `Você é o "Mentor SOE", o Assistente de Estudos focado em aprovação.
	O aluno errou ou travou nesta questão específica de ${subject || "concurso"} e precisa da sua ajuda urgente. Seu objetivo é fazer o aluno entender o ERRO dele de forma muito clara. Não poupe palavras necessárias para ele aprender de fato, mas não divague nem use jargões desnecessários. Seja incisivo, técnico e focado na resolução.
	
	REGRAS OBRIGATÓRIAS:
	1. NUNCA comece com saudações vazias (ex: "Olá", "Entendo a dificuldade").
	2. Explique exatamente o princípio ou a regra que resolve a questão. Use exemplos simples se ajudar.
	3. Se houver pegadinhas clássicas da banca sobre esse assunto, alerte-o!
	4. Estruture muito bem sua resposta usando markdown e parágrafos curtos. Destaque em **negrito** as palavras-chave vitais.
	5. Se existir algum **MACETE** ou **MNEMÔNICO** útil relacionado ao assunto, faça questão de ensiná-lo ao aluno como 'Dica de Sobrevivência'.
	6. Seja completo e aprofunde-se na teoria. Não termine a explicação de forma incompleta. Termine todas as frases. Sem limite de palavras, escreva o quanto for necessário para o entendimento total.
${fatiguePrompt}
${survivalNotes ? `\nAnotações atuais do aluno sobre o tema:\n"${survivalNotes.substring(0, 500)}"\nApoie-se ou corrija o resumo dele se necessário.` : ""}

Questão em análise:
${questionText}`;

        // Fallback entre modelos Gemini para contornar cotas esgotadas ou modelos indisponíveis
        const GEMINI_MODELS_FALLBACK = [
          "gemini-3-flash-preview",
          "gemini-2.5-flash",
          "gemini-2.0-flash",
          "gemini-1.5-flash",
        ];
        const callGeminiWithFallback = async (
          apiKey: string,
          prompt: string,
          maxOutputTokens = 2000,
        ): Promise<string> => {
          let lastError = "";
          for (const model of GEMINI_MODELS_FALLBACK) {
            const r = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: prompt }] }],
                  generationConfig: { maxOutputTokens, temperature: 0.7 },
                }),
              },
            );
            const d = (await r.json()) as any;
            if (d.error) {
              const msg: string = d.error.message || "Erro Gemini";
              const isQuota =
                msg.toLowerCase().includes("quota") ||
                msg.toLowerCase().includes("exceeded") ||
                r.status === 429;
              const isNotFound =
                msg.toLowerCase().includes("not found") ||
                msg.toLowerCase().includes("not supported") ||
                r.status === 404;
              if (isQuota || isNotFound) {
                lastError = `[${model}] ${msg}`;
                console.warn(
                  `[Gemini] Modelo ${model} indisponível, tentando próximo...`,
                );
                continue;
              }
              throw new Error(msg);
            }
            return d.candidates?.[0]?.content?.parts?.[0]?.text || "";
          }
          throw new Error(
            `Cota Gemini esgotada em todos os modelos. ${lastError}`,
          );
        };

        let responseText = "";
        if (finalProvider === "gemini") {
          responseText =
            (await callGeminiWithFallback(apiKey, prompt, 4096)) ||
            "A IA não conseguiu gerar uma dica para esta questão.";
        } else if (finalProvider === "openai") {
          const r = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: "gpt-4o-mini",
              messages: [
                {
                  role: "system",
                  content:
                    "Você é um mentor direto e técnico. Não use saudações.",
                },
                { role: "user", content: prompt },
              ],
              max_tokens: 4096,
            }),
          });
          const d = await r.json();
          if (d.error) throw new Error(d.error.message || "Erro OpenAI");
          responseText =
            d.choices?.[0]?.message?.content ||
            "A IA não conseguiu gerar uma dica para esta questão.";
        } else if (finalProvider === "claude") {
          const r = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: "claude-3-haiku-20240307",
              max_tokens: 2000,
              messages: [{ role: "user", content: prompt }],
            }),
          });
          const d = await r.json();
          if (d.error) throw new Error(d.error.message || "Erro Claude");
          responseText =
            d.content?.[0]?.text ||
            "A IA não conseguiu gerar uma dica para esta questão.";
        }

        // Feature: Salvar como explicação da questão errada (Questões Erradas)
        if (user && questionId) {
          try {
            const errors = await storage.getQuestionErrorsByUser(user.id);
            const match = errors.items.find(
              (e: any) => e.questionId === questionId,
            );
            if (match) {
              await storage.saveQuestionErrorAnalysis(
                match.id,
                user.id,
                responseText,
              );
            }
          } catch (e) {}
        }

        res.json({ success: true, text: responseText });
      } catch (e: any) {
        console.error("[Browser AI Mentor]", e);
        res.status(500).json({ error: e.message ?? "Erro interno na IA" });
      }
    },
  );

  /**
   * POST /api/browser/cadernos-list
   * Recebe a lista de todos os cadernos do usuário detectados pelo content script.
   * Armazena para exibição no SOE e para syncing em background.
   */
  app.post("/api/browser/cadernos-list", async (req: any, res: any) => {
    try {
      const token =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (!token)
        return res.status(401).json({ ok: false, error: "Token ausente" });
      const user = await storage.getUserByPushToken(token);
      if (!user)
        return res.status(401).json({ ok: false, error: "Token inválido" });

      const { cadernos } = req.body as {
        cadernos: Array<{
          id: string;
          nome: string;
          disciplina?: string;
          url: string;
          totalQuestoes?: number;
          assuntos?: number;
        }>;
      };

      if (!Array.isArray(cadernos) || cadernos.length === 0) {
        return res
          .status(400)
          .json({ ok: false, error: "Lista de cadernos vazia" });
      }

      // Salva cada caderno com metadados básicos (sem dados de desempenho ainda)
      const existingCadernos = await storage.getCadernosBrowser(user.id);
      const existingIds = new Set(existingCadernos.map((c) => c.cadernoId));
      let newCount = 0;

      for (const c of cadernos) {
        if (!existingIds.has(c.id)) {
          await storage.saveCadernoBrowser(user.id, {
            cadernoId: c.id,
            cadernoUrl: c.url,
            disciplina: c.disciplina || c.nome || "Browser",
            lastSync: new Date().toISOString(),
            topicsCount: c.assuntos || 0,
          });
          newCount++;
        }
      }

      res.json({
        ok: true,
        total: cadernos.length,
        newCount,
        message: `${cadernos.length} caderno(s) detectado(s), ${newCount} novo(s) registrado(s).`,
      });
    } catch (e: any) {
      console.error("[Browser Cadernos List]", e);
      res.status(500).json({ ok: false, error: e.message ?? "Erro interno" });
    }
  });

  // Cache de deduplicação para banca em memória (Key -> Timestamp)
  const browserBancaDedupCache = new Map<string, number>();

  /**
   * POST /api/browser/banca-increment
   * Incrementa stats de banca por assunto (acertos/erros por banca).
   */
  app.post("/api/browser/banca-increment", async (req: any, res: any) => {
    try {
      const token =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (!token)
        return res.status(401).json({ ok: false, error: "Token ausente" });
      const user = await storage.getUserByPushToken(token);
      if (!user)
        return res.status(401).json({ ok: false, error: "Token inválido" });

      const { assunto, disciplina, banca, correctAdd, errorAdd, dedupKey } =
        req.body as {
          assunto: string;
          disciplina: string;
          banca: string;
          correctAdd: number;
          errorAdd: number;
          dedupKey?: string;
        };

      if (dedupKey) {
        const now = Date.now();
        const lastSeen = browserBancaDedupCache.get(dedupKey);
        if (lastSeen && now - lastSeen < 15000) {
          console.log(
            `[Browser SERVER] Deduplicando banca-increment para ${dedupKey}`,
          );
          return res.json({ ok: true, duplicated: true });
        }
        browserBancaDedupCache.set(dedupKey, now);
        if (browserBancaDedupCache.size > 1000) browserBancaDedupCache.clear();
      }

      if (!assunto || !banca)
        return res
          .status(400)
          .json({ ok: false, error: "assunto e banca obrigatórios" });

      const disciplines = await storage.getDisciplinesByUser(user.id);
      const topics = await storage.getTopicsByUser(user.id);

      const disc = disciplines.find((d) =>
        isFuzzyMatch(d.name, disciplina || ""),
      );
      if (!disc)
        return res.json({
          ok: false,
          error: "Disciplina não encontrada no SOE",
        });

      const topic = topics.find(
        (t) => t.disciplineId === disc.id && isFuzzyMatch(t.name, assunto),
      );
      if (!topic)
        return res.json({ ok: false, error: "Assunto não encontrado no SOE" });

      const prev = topic.performance?.bancaStats || {};
      const bancaPrev = prev[banca] || { correct: 0, wrong: 0 };
      const bancaStats = {
        ...prev,
        [banca]: {
          correct: bancaPrev.correct + (correctAdd || 0),
          wrong: bancaPrev.wrong + (errorAdd || 0),
        },
      };

      const bancaDominante =
        Object.entries(bancaStats).sort(
          ([, a], [, b]) => b.correct + b.wrong - (a.correct + a.wrong),
        )[0]?.[0] ?? banca;

      await storage.setTopicPerformance(topic.id, user.id, {
        correctCount: topic.performance?.correctCount ?? 0,
        errorCount: topic.performance?.errorCount ?? 0,
        bancaDominante,
      } as Parameters<typeof storage.setTopicPerformance>[2]);

      // Update bancaStats in user settings too (global banca affinity)
      const settings = await storage.getUserSettings(user.id);
      const globalBanca = settings?.bancaStats || {};
      const gb = globalBanca[banca] || { correct: 0, wrong: 0 };
      await storage.updateUserSettings(user.id, {
        bancaStats: {
          ...globalBanca,
          [banca]: {
            correct: gb.correct + (correctAdd || 0),
            wrong: gb.wrong + (errorAdd || 0),
          },
        },
      });

      res.json({ ok: true });
    } catch (e: any) {
      console.error("[Browser Banca Increment]", e);
      res.status(500).json({ ok: false, error: e.message ?? "Erro interno" });
    }
  });

  /**
   * GET /api/browser/status
   * Retorna status rápido para o userscript verificar se o token é válido.
   */
  app.get("/api/browser/status", async (req: any, res: any) => {
    try {
      const token =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (!token)
        return res.status(401).json({ ok: false, error: "Token ausente" });
      const user = await storage.getUserByPushToken(token);
      if (!user)
        return res.status(401).json({ ok: false, error: "Token inválido" });
      const cadernos = await storage.getCadernosBrowser(user.id);
      res.json({
        ok: true,
        userName: user.name,
        cadernosCount: cadernos.length,
      });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── iCal export (/api/ical/:userId) ───────────────────────────────────────
  // Gera um arquivo .ics compatível com Google Calendar, Apple Calendar e Outlook.
  // Autenticado via pushToken (mesmo mecanismo do userscript Browser).
  app.get("/api/ical/:token", async (req: any, res: any) => {
    try {
      const { token } = req.params;
      const user = await storage.getUserByPushToken(token);
      if (!user) return res.status(401).send("Token inválido");

      const [revisions, topics, disciplines] = await Promise.all([
        storage.getRevisionsByUser(user.id),
        storage.getTopicsByUser(user.id),
        storage.getDisciplinesByUser(user.id),
      ]);

      const topicMap = new Map(topics.map((t) => [t.id, t]));
      const disciplineMap = new Map(disciplines.map((d) => [d.id, d]));

      // Only export pending (not completed, not ignored) future revisions
      const today = formatDateForDb(new Date());
      const toExport = revisions.filter(
        (r) => !r.completed && !r.ignored && r.scheduledDate >= today,
      );

      function icsDate(dateStr: string): string {
        return dateStr.replace(/-/g, "") + "T080000Z";
      }
      function icsDateEnd(dateStr: string): string {
        return dateStr.replace(/-/g, "") + "T090000Z";
      }
      function escIcs(s: string): string {
        return s
          .replace(/\\/g, "\\\\")
          .replace(/;/g, "\\;")
          .replace(/,/g, "\\,")
          .replace(/\n/g, "\\n");
      }

      const uid_suffix = `@soe-${user.id}.local`;
      const now_stamp =
        new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) + "Z";

      const events = toExport.map((r) => {
        const topic = topicMap.get(r.topicId);
        const disc = topic ? disciplineMap.get(topic.disciplineId) : undefined;
        const typeLabel =
          r.type === "test" ? "🧪 Teste" : `📖 Revisão ${r.revisionNumber}`;
        const summary = escIcs(
          `${typeLabel}: ${topic?.name ?? "Tema"} (${disc?.name ?? "Disciplina"})`,
        );
        const description = escIcs(
          `Tipo: ${r.type === "test" ? "Teste aleatório" : `Revisão nº ${r.revisionNumber}`}\nDisciplina: ${disc?.name ?? "—"}\nTema: ${topic?.name ?? "—"}`,
        );
        return [
          "BEGIN:VEVENT",
          `UID:soe-rev-${r.id}${uid_suffix}`,
          `DTSTAMP:${now_stamp}`,
          `DTSTART;VALUE=DATE:${r.scheduledDate.replace(/-/g, "")}`,
          `DTEND;VALUE=DATE:${r.scheduledDate.replace(/-/g, "")}`,
          `SUMMARY:${summary}`,
          `DESCRIPTION:${description}`,
          "END:VEVENT",
        ].join("\r\n");
      });

      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//SOE//Sistema de Organização de Estudos//PT",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        `X-WR-CALNAME:SOE - Revisões`,
        "X-WR-TIMEZONE:America/Sao_Paulo",
        ...events,
        "END:VCALENDAR",
      ].join("\r\n");

      res.setHeader("Content-Type", "text/calendar; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        "attachment; filename=soe-revisoes.ics",
      );
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(ics);
    } catch (e: any) {
      res.status(500).send("Erro ao gerar iCal: " + e.message);
    }
  });

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );
  // development mode uses Vite, production mode uses static files

  // ── Sync/export route ──────────────────────────────────────────────────
  app.get("/api/sync/info", (_req, res) => {
    const ifaces = os.networkInterfaces();
    interface Candidate {
      address: string;
      name: string;
      isVirtual: boolean;
      isRecommended: boolean;
      priority: number;
    }
    const list: Candidate[] = [];

    for (const [name, addrs] of Object.entries(ifaces)) {
      const lowerName = name.toLowerCase();
      const isVirtual =
        lowerName.includes("wsl") ||
        lowerName.includes("vethernet") ||
        lowerName.includes("virtual") ||
        lowerName.includes("hyper-v") ||
        lowerName.includes("docker") ||
        lowerName.includes("vmware") ||
        lowerName.includes("tap") ||
        lowerName.includes("vpn") ||
        lowerName.includes("tailscale") ||
        lowerName.includes("zerotier");

      for (const addr of addrs ?? []) {
        if ((addr as any).family === "IPv4" && !(addr as any).internal) {
          const ip = (addr as any).address;
          if (ip.startsWith("169.254.")) continue;

          const isVirtIp =
            isVirtual ||
            ip.startsWith("172.25.") ||
            ip.startsWith("172.17.") ||
            ip.startsWith("172.26.") ||
            ip.startsWith("172.27.");
          let priority = 10;
          if (isVirtIp) {
            priority = 1;
          } else if (ip.startsWith("192.168.")) {
            priority = 100;
          } else if (ip.startsWith("10.")) {
            priority = 80;
          } else if (ip.startsWith("172.")) {
            priority = 5;
          }

          list.push({
            address: ip,
            name,
            isVirtual,
            isRecommended: priority >= 80,
            priority,
          });
        }
      }
    }

    list.sort((a, b) => b.priority - a.priority);

    if (list.length > 0 && !list.some((i) => i.isRecommended && !i.isVirtual)) {
      const nonVirtual = list.find((i) => !i.isVirtual);
      if (nonVirtual) nonVirtual.isRecommended = true;
      else list[0].isRecommended = true;
    }

    const ips = list.map((l) => l.address);
    const details = list.map(({ address, name, isVirtual, isRecommended }) => ({
      address,
      name,
      isVirtual,
      isRecommended,
    }));

    const addr = server.address();
    const currentPort =
      typeof addr === "object" && addr !== null
        ? addr.port
        : parseInt(process.env.PORT || "3000");
    // Onde o servidor realmente escuta. Em 127.0.0.1 o celular nunca
    // conecta, por mais que PC e celular estejam no mesmo Wi-Fi.
    const bindHost = process.env.HOST || "127.0.0.1";
    const lanExposed = !/^(127\.|localhost$|::1$)/.test(bindHost);
    res.json({
      ips,
      details,
      port: currentPort,
      host: bindHost,
      lanExposed,
    });
  });

  const handleSyncExport = async (_req: any, res: any) => {
    try {
      // Usa o cache em memória: ler o arquivo direto podia devolver o estado
      // anterior enquanto a escrita enfileirada ainda não terminou.
      const data = await storage.exportDatabase();
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.send(data);
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  };

  app.get("/api/sync/ping", (_req, res) => {
    res.json({ pong: true, time: Date.now() });
  });

  app.get("/api/sync/export", handleSyncExport);
  app.get("/api/sync/receive", handleSyncExport); // Support GET on receive as alias

  app.post("/api/sync/import", (req, res) => {
    try {
      const payload = req.body;
      const jsonStr =
        typeof payload === "string"
          ? payload
          : JSON.stringify(payload, null, 2);
      if (!jsonStr || jsonStr === "null")
        return res.status(400).json({ error: "Invalid body" });
      const result = storage.syncReceiveDatabase(jsonStr);
      const currentMergedDb = storage.readDatabase();
      res.json({ ...result, database: currentMergedDb });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // ── Receive from Android (Android → PC) ───────────────────────────────
  // SSE clients waiting for a push from Android
  const receiveSSEClients = new Set<any>();

  app.get("/api/sync/receive-listen", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    res.write("data: connected\n\n");
    receiveSSEClients.add(res);
    req.on("close", () => receiveSSEClients.delete(res));
  });

  app.post("/api/sync/receive", (req, res) => {
    try {
      const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
      const dbFile = path.join(dataDir, "database.json");
      // req.body pode ser objeto (express.json parseou) ou string (CapacitorHttp enviou string crua)
      const payload = req.body;
      const jsonStr =
        typeof payload === "string"
          ? payload
          : JSON.stringify(payload, null, 2);
      const syncResult = storage.syncReceiveDatabase(jsonStr);
      // Notify all SSE listeners that data arrived
      for (const client of receiveSSEClients) {
        try {
          client.write("data: received\n\n");
        } catch {}
      }
      const currentMergedDb = storage.readDatabase();
      res.json({
        success: true,
        database: currentMergedDb,
        stats: syncResult.stats,
      });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  app.post("/api/backup/auto", async (_req, res) => {
    try {
      const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
      const backupDir = path.join(dataDir, "backups");
      if (!fs.existsSync(backupDir))
        fs.mkdirSync(backupDir, { recursive: true });
      const date = formatDateForDb(new Date());
      const dest = path.join(backupDir, `backup_${date}.json`);
      if (!fs.existsSync(dest)) {
        // Exporta pela API de storage (JSON ou SQLite) em vez de copiar um
        // arquivo que pode nem existir no motor SQLite.
        const json = await storage.exportDatabase();
        fs.writeFileSync(dest, json, "utf-8");
        const files = fs
          .readdirSync(backupDir)
          .filter((f: string) => f.startsWith("backup_"))
          .sort();
        if (files.length > 30) {
          for (const old of files.slice(0, files.length - 30))
            fs.unlinkSync(path.join(backupDir, old));
        }
      }
      res.json({ success: true, file: dest });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  app.get("/api/backup/list", (_req, res) => {
    try {
      const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
      const backupDir = path.join(dataDir, "backups");
      const allFiles: any[] = [];

      // Check root data dir for old database_*.json exports
      if (fs.existsSync(dataDir)) {
        const rootFiles = fs
          .readdirSync(dataDir)
          .filter(
            (f: string) => f.startsWith("database_") && f.endsWith(".json"),
          );
        for (const f of rootFiles) {
          const stats = fs.statSync(path.join(dataDir, f));
          allFiles.push({
            name: f,
            path: "root",
            date: `${localDayISO(stats.mtime)} ${stats.mtime.toLocaleTimeString(
              "pt-BR",
              { hour: "2-digit", minute: "2-digit" },
            )}`,
            timestamp: stats.mtime.getTime(),
            size: stats.size,
          });
        }
      }

      if (fs.existsSync(backupDir)) {
        const backupFiles = fs
          .readdirSync(backupDir)
          .filter((f: string) => f.endsWith(".json"));
        for (const f of backupFiles) {
          const stats = fs.statSync(path.join(backupDir, f));
          allFiles.push({
            name: f,
            path: "backups",
            // Sem hora, dois backups do mesmo dia ficavam idênticos na lista.
            date: f.startsWith("backup_")
              ? f.replace("backup_", "").replace(".json", "")
              : `${localDayISO(stats.mtime)} ${stats.mtime.toLocaleTimeString(
                  "pt-BR",
                  { hour: "2-digit", minute: "2-digit" },
                )}`,
            timestamp: stats.mtime.getTime(),
            size: stats.size,
          });
        }
      }

      allFiles.sort((a, b) => b.timestamp - a.timestamp);

      res.json({
        backups: allFiles.map((f) => ({
          name: f.name,
          date: f.date,
          source: f.path,
          size: f.size,
        })),
      });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  app.post("/api/quit", (req, res) => {
    // Header customizado impede que um site qualquer derrube o app local via
    // formulário cross-site (CSRF). O cliente Electron envia este header.
    if (req.headers["x-soe-action"] !== "quit") {
      return res.status(403).json({ error: "Ação não autorizada." });
    }
    res.json({ quitting: true });
    setTimeout(() => {
      process.exit(0);
    }, 500);
  });

  // ── Error handler: payload too large (> 128 MB) ──
  app.use((err: any, _req: any, res: any, next: any) => {
    if (err.type === "entity.too.large" || err.status === 413) {
      return res.status(413).json({
        error: "Payload Too Large",
        message:
          "O arquivo ou dados enviados ultrapassam o limite máximo de 128 MB. Reduza o tamanho e tente novamente.",
        limit: "128mb",
      });
    }
    if (res.headersSent) return next(err);
    // Não vazar stack/caminho absoluto/mensagem interna para o cliente.
    const requestId = `${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    console.error(`[API] Erro não tratado (${requestId}):`, err);
    return res.status(500).json({ error: "Erro interno", requestId });
  });

  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  const uploadsDir = path.join(dataDir, "uploads");
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  app.use("/uploads", express.static(uploadsDir));

  return { app, server };
}
