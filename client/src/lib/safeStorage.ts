/**
 * Leitura tolerante de `localStorage` (v6.9.16).
 *
 * Antes, `JSON.parse(localStorage.getItem(...))` direto na renderização
 * derrubava a página inteira (tela branca) quando o valor estava corrompido —
 * escrita interrompida, versão antiga do app ou extensão do navegador. Agora o
 * dado inválido volta como fallback e o app continua de pé.
 */

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw === "") return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Cota cheia ou storage bloqueado: quem chamou decide o que fazer.
    return false;
  }
}
