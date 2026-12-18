/**
 * Leitura de chaves do Browser no localStorage com migração silenciosa:
 * valor gravado antes da renomeação (prefixo antigo) é copiado para a chave
 * nova e a antiga é apagada. Escrita é sempre na chave nova.
 */
export function readBrowserStorage(key: string): string | null {
  try {
    const current = localStorage.getItem(key);
    if (current !== null) return current;
    const legacyKey = key.replace("soe_browser_", "soe_tec_");
    if (legacyKey !== key) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy !== null) {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(legacyKey);
        return legacy;
      }
    }
  } catch {}
  return null;
}
