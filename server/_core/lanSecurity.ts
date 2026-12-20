import net from "net";
import type { NextFunction, Request, Response } from "express";

/**
 * Fronteira de confiança da LAN.
 *
 * O servidor escuta em 0.0.0.0 para o sync por QR com o celular, então
 * qualquer dispositivo no mesmo Wi-Fi alcança as rotas. Loopback (desktop,
 * Electron, userscript no próprio PC) é confiável; o resto precisa do push
 * token do usuário. Sem isso, /api/trpc entregava o banco inteiro — chave
 * de IA incluída — para a rede, porque o contexto tRPC é sempre o admin
 * local.
 */

export function isLoopbackAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  let host = address.trim().toLowerCase();
  if (host.startsWith("::ffff:")) host = host.slice("::ffff:".length);
  if (host === "localhost" || host === "::1") return true;
  if (net.isIPv4(host)) return host.split(".")[0] === "127";
  return false;
}

export function isLoopbackRequest(req: {
  socket?: { remoteAddress?: string };
}): boolean {
  return isLoopbackAddress(req.socket?.remoteAddress);
}

export type PushTokenLookup = (token: string) => Promise<unknown>;

/**
 * Guarda de acesso remoto: loopback livre, rede só com push token válido
 * (header X-SOE-Token ou ?token=, como o sync por QR já usa). OPTIONS passa
 * para o preflight CORS das rotas que o têm; não devolve dado nenhum.
 */
export function createRequireTokenIfRemote(lookup: PushTokenLookup) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.method === "OPTIONS" || isLoopbackRequest(req)) return next();
      const rawToken =
        (req.headers["x-soe-token"] as string) || (req.query.token as string);
      if (rawToken) {
        const user = await lookup(String(rawToken));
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
}

const BROWSER_ALLOWED_ORIGINS = new Set([
  "https://www.tecconcursos.com.br",
  "https://tecconcursos.com.br",
]);

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Origens que podem chamar /api/browser (userscript, extensão, app mobile,
 * desktop local). Comparação por URL parseada e hostname exato: o prefixo
 * antigo ("http://localhost") aceitava http://localhost.evil.com.
 */
export function isAllowedBrowserOrigin(origin: string): boolean {
  if (BROWSER_ALLOWED_ORIGINS.has(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (
    url.protocol === "chrome-extension:" ||
    url.protocol === "moz-extension:" ||
    url.protocol === "capacitor:" ||
    url.protocol === "ionic:"
  ) {
    return true;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return LOCAL_HOSTNAMES.has(host);
}

/**
 * IP privado, loopback, link-local ou reservado — destino que um proxy do
 * servidor nunca deve alcançar (SSRF contra a própria máquina e a LAN).
 * Aceita IPv4, IPv6 e IPv4-mapeado em IPv6 (::ffff:127.0.0.1, que a URL
 * normaliza para ::ffff:7f00:1).
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const host = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (net.isIPv4(host)) {
    const [a, b, c] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(host)) {
    if (host === "::" || host === "::1") return true;
    const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mapped) {
      const hi = parseInt(mapped[1], 16);
      const lo = parseInt(mapped[2], 16);
      return isPrivateOrReservedIp(
        `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`,
      );
    }
    if (host.startsWith("::ffff:")) {
      const rest = host.slice("::ffff:".length);
      if (net.isIPv4(rest)) return isPrivateOrReservedIp(rest);
      return true;
    }
    const first = parseInt(host.split(":")[0] || "0", 16);
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xff00) === 0xff00) return true;
    if (host.startsWith("2001:db8:") || host === "2001:db8::") return true;
    return false;
  }
  return false;
}

/** Hostname que aponta para a própria máquina ou para IP interno. */
export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  const bare = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return isPrivateOrReservedIp(bare);
  return false;
}
