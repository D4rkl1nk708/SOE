/**
 * E6 — decisões e reescritas por item de redação, compartilhadas entre o
 * detalhe da redação (EssaysTab) e o painel da página (QuestionSession).
 *
 * As duas superfícies podem estar montadas ao mesmo tempo sobre as mesmas
 * chaves; por isso toda gravação é leitura-modificação-escrita de UM item:
 * relê o persistido na hora, troca só a chave do item e grava o mesclado.
 * Nenhuma superfície grava o objeto inteiro do seu estado — estado antigo
 * de uma nunca apaga decisão/reescrita feita na outra. Depois de gravar,
 * um evento avisa a outra superfície para reler (exibição, não escrita).
 */

export const ESSAY_ITEM_DECISIONS_KEY = "soe_essay_item_decisions_v1";
export const ESSAY_REWRITES_KEY = "soe_essay_rewrites_v1";
export const ESSAY_ITEMS_CHANGED_EVENT = "soe:essay-items-changed";

export type EssayItemDecision = "aprovado" | "contestado";

type EssayStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): EssayStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readRecord<T>(
  key: string,
  storage?: EssayStorage | null,
): Record<string, T> {
  try {
    const raw = (storage ?? defaultStorage())?.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function patchRecord<T>(
  key: string,
  itemId: string,
  value: T,
  storage?: EssayStorage | null,
): Record<string, T> {
  const merged = { ...readRecord<T>(key, storage), [itemId]: value };
  try {
    (storage ?? defaultStorage())?.setItem(key, JSON.stringify(merged));
  } catch {
    // Persistência local é best-effort; a tela continua com o mesclado.
  }
  if (storage === undefined && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ESSAY_ITEMS_CHANGED_EVENT));
  }
  return merged;
}

export function readEssayItemDecisions(
  storage?: EssayStorage | null,
): Record<string, EssayItemDecision> {
  return readRecord<EssayItemDecision>(ESSAY_ITEM_DECISIONS_KEY, storage);
}

export function readEssayRewrites(
  storage?: EssayStorage | null,
): Record<string, string> {
  return readRecord<string>(ESSAY_REWRITES_KEY, storage);
}

/** Aprovar/contestar um item sem apagar o que a outra superfície gravou. */
export function updateEssayItemDecision(
  itemId: string,
  decision: EssayItemDecision,
  storage?: EssayStorage | null,
): Record<string, EssayItemDecision> {
  return patchRecord(ESSAY_ITEM_DECISIONS_KEY, itemId, decision, storage);
}

/** Reescrever um item sem apagar o que a outra superfície gravou. */
export function updateEssayRewrite(
  itemId: string,
  text: string,
  storage?: EssayStorage | null,
): Record<string, string> {
  return patchRecord(ESSAY_REWRITES_KEY, itemId, text, storage);
}

/**
 * Avisa quando qualquer superfície grava decisão/reescrita, para a outra
 * reler o persistido em vez de exibir estado antigo. Devolve o unsubscribe.
 */
export function onEssayItemsChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ESSAY_ITEMS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(ESSAY_ITEMS_CHANGED_EVENT, listener);
}
