/** @vitest-environment node */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express from "express";
import axios from "axios";
import fs from "fs";
import os from "os";
import path from "path";
import {
  createRequireTokenIfRemote,
  isAllowedBrowserOrigin,
  isLoopbackAddress,
  isPrivateOrReservedIp,
} from "../server/_core/lanSecurity";
import browserProxy, { validateProxyTarget } from "../server/browserProxy";

vi.mock("axios");

const VALID_TOKEN = "token-valido-de-teste-123456";

function guardApp(remoteAddress: string) {
  const app = express();
  app.use((req: any, _res: any, next: any) => {
    Object.defineProperty(req, "socket", {
      value: { remoteAddress },
      configurable: true,
    });
    next();
  });
  app.use(
    "/api/trpc",
    createRequireTokenIfRemote(async (token) =>
      token === VALID_TOKEN ? { id: 1 } : undefined,
    ),
  );
  app.get("/api/trpc/auth.me", (_req, res) => res.json({ ok: true }));
  return app;
}

describe("guarda de token do tRPC", () => {
  it("recusa LAN sem token e com token inválido", async () => {
    const app = guardApp("192.168.1.50");
    expect((await request(app).get("/api/trpc/auth.me")).status).toBe(401);
    const bad = await request(app)
      .get("/api/trpc/auth.me")
      .set("x-soe-token", "token-errado-123456");
    expect(bad.status).toBe(401);
  });

  it("aceita LAN com token válido no header e na query", async () => {
    const app = guardApp("192.168.1.50");
    const byHeader = await request(app)
      .get("/api/trpc/auth.me")
      .set("x-soe-token", VALID_TOKEN);
    expect(byHeader.status).toBe(200);
    const byQuery = await request(app).get(
      `/api/trpc/auth.me?token=${VALID_TOKEN}`,
    );
    expect(byQuery.status).toBe(200);
  });

  it("loopback funciona sem token", async () => {
    for (const address of [
      "127.0.0.1",
      "127.0.0.2",
      "::1",
      "::ffff:127.0.0.1",
    ]) {
      const res = await request(guardApp(address)).get("/api/trpc/auth.me");
      expect(res.status, address).toBe(200);
    }
    expect(isLoopbackAddress("192.168.1.50")).toBe(false);
    expect(isLoopbackAddress("::ffff:192.168.1.50")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});

describe("origem do /api/browser", () => {
  it("recusa localhost.evil.com e truques de prefixo/userinfo", () => {
    for (const origin of [
      "http://localhost.evil.com",
      "https://localhost.evil.com",
      "http://127.0.0.1.evil.com",
      "http://localhost@evil.com",
      "https://www.tecconcursos.com.br.evil.com",
      "https://evil.com",
      "null",
      "não é url",
    ]) {
      expect(isAllowedBrowserOrigin(origin), origin).toBe(false);
    }
  });

  it("aceita origens locais exatas, extensão, Capacitor e Browser", () => {
    for (const origin of [
      "http://localhost:3000",
      "https://localhost",
      "http://127.0.0.1:5173",
      "http://[::1]:3000",
      "chrome-extension://abcdefghijklmnop",
      "moz-extension://abcdefghijklmnop",
      "capacitor://localhost",
      "https://www.tecconcursos.com.br",
      "https://tecconcursos.com.br",
    ]) {
      expect(isAllowedBrowserOrigin(origin), origin).toBe(true);
    }
  });
});

describe("SSRF do browser-proxy", () => {
  it("classifica IPs privados/loopback/link-local/reservados", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
    ]) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
  });

  it("só aceita o host do Browser como destino do proxy", () => {
    for (const url of [
      "http://127.0.0.1:3000/api/trpc/auth.me",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/admin",
      "http://[::1]:3000/",
      "http://localhost:3000/",
      "https://www.google.com/",
      "https://tecconcursos.com.br.evil.com/",
      "https://evil-tecconcursos.com.br/",
      "https://www.tecconcursos.com.br@evil.com/",
      "https://www.tecconcursos.com.br:8080/",
      "file:///etc/passwd",
    ]) {
      expect(validateProxyTarget(url), url).toBeNull();
    }
    expect(
      validateProxyTarget("https://www.tecconcursos.com.br/questoes"),
    ).not.toBeNull();
    expect(
      validateProxyTarget("https://cdn.tecconcursos.com.br/app.js"),
    ).not.toBeNull();
  });

  function proxyApp() {
    const app = express();
    app.use(express.json());
    app.use("/api/browser-proxy", browserProxy);
    return app;
  }

  it("recusa SSRF sem chamar o destino", async () => {
    vi.mocked(axios).mockReset();
    const app = proxyApp();
    for (const target of [
      "http://127.0.0.1:3000/api/trpc/auth.me",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3/",
    ]) {
      const res = await request(app).get(
        `/api/browser-proxy/proxy?url=${encodeURIComponent(target)}`,
      );
      expect(res.status, target).toBe(403);
    }
    expect(vi.mocked(axios)).not.toHaveBeenCalled();
  });

  it("recusa redirect para IP privado e mantém redirect do Browser no proxy", async () => {
    const app = proxyApp();
    vi.mocked(axios).mockReset();
    vi.mocked(axios).mockResolvedValueOnce({
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
      data: Buffer.from(""),
    });
    const blocked = await request(app).get("/api/browser-proxy/questoes");
    expect(blocked.status).toBe(403);

    vi.mocked(axios).mockResolvedValueOnce({
      status: 302,
      headers: { location: "https://www.tecconcursos.com.br/login" },
      data: Buffer.from(""),
    });
    const kept = await request(app).get("/api/browser-proxy/questoes");
    expect(kept.status).toBe(302);
    expect(kept.headers.location).toContain("/api/browser-proxy/proxy?url=");
  });

  it("CORS sem credenciais e sem refletir origem arbitrária", async () => {
    const app = proxyApp();
    vi.mocked(axios).mockReset();
    vi.mocked(axios).mockResolvedValue({
      status: 200,
      headers: { "content-type": "text/plain" },
      data: Buffer.from("ok"),
    });

    const evil = await request(app)
      .get("/api/browser-proxy/questoes")
      .set("Origin", "https://evil.com");
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    expect(evil.headers["access-control-allow-credentials"]).toBeUndefined();

    const mobile = await request(app)
      .get("/api/browser-proxy/health")
      .set("Origin", "capacitor://localhost");
    expect(mobile.headers["access-control-allow-origin"]).toBe(
      "capacitor://localhost",
    );
    expect(mobile.headers["access-control-allow-credentials"]).toBeUndefined();
  });
});

describe("tRPC no servidor real (appFactory)", () => {
  const TEST_DATA_DIR = path.join(process.cwd(), "test-data-lan-security");
  let server: any;
  let baseLoopback = "";
  let baseLan = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.HOST = "0.0.0.0";
    process.env.PORT = "0";
    const storage = await import("../server/jsonStorage");
    storage.setDataDir(TEST_DATA_DIR);
    storage.resetCache();
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

    const { createApp } = await import("../server/_core/index");
    const created = await createApp();
    server = created.server;
    await new Promise<void>((resolve) => {
      if (server.listening) return resolve();
      server.once("listening", resolve);
    });
    const port = server.address().port;
    baseLoopback = `http://127.0.0.1:${port}`;

    const user = await storage.getUserByOpenId("local-user");
    await storage.updateUserSettings(user!.id, { pushToken: VALID_TOKEN });

    const lanAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((addr) => addr && addr.family === "IPv4" && !addr.internal);
    if (lanAddress) baseLan = `http://${lanAddress.address}:${port}`;
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  it("loopback acessa o tRPC sem token", async () => {
    const res = await fetch(`${baseLoopback}/api/trpc/auth.me`);
    expect(res.status).toBe(200);
  });

  it("LAN sem token é recusada e com token válido acessa", async () => {
    if (!baseLan) return;
    let refused: Response;
    try {
      refused = await fetch(`${baseLan}/api/trpc/auth.me`);
    } catch {
      // Ambiente sem TCP não-loopback (sandbox): a recusa LAN fica provada
      // no teste do guarda com remoteAddress simulado, acima.
      return;
    }
    expect(refused.status).toBe(401);
    const refusedBody = await refused.text();
    expect(refusedBody).not.toContain(VALID_TOKEN);

    const allowed = await fetch(`${baseLan}/api/trpc/auth.me`, {
      headers: { "x-soe-token": VALID_TOKEN },
    });
    expect(allowed.status).toBe(200);
  });

  it("origem localhost.evil.com é recusada no /api/browser", async () => {
    const res = await fetch(`${baseLoopback}/api/browser/ping`, {
      headers: { Origin: "http://localhost.evil.com" },
    });
    expect(res.status).toBe(403);
  });
});
