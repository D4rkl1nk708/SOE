export const SESSION_KEY = "soe-bank-train-session";
const MOCK_DRAFT_KEY = "soe-bank-mock-draft";

export type SavedTrainSession = {
  ids: string[];
  index: number;
  kind: "treino" | "revisao" | "avulsa" | "caderno";
  score: { correct: number; answered: number };
  answeredCurrentId?: string | null;
  skippedIds?: string[];
  /** Respostas já registradas na sessão (revisitar não duplica). */
  results?: Record<string, { chosen: string; correct: boolean }>;
};

export function readSavedTrainSession(): SavedTrainSession | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
    if (
      raw &&
      Array.isArray(raw.ids) &&
      raw.ids.length > 0 &&
      Number.isInteger(raw.index) &&
      raw.index >= 0 &&
      raw.index < raw.ids.length
    )
      return raw as SavedTrainSession;
  } catch {
    /* sessão corrompida não trava a aba */
  }
  return null;
}

export function readMockDraftSummary(): {
  total: number;
  answered: number;
} | null {
  try {
    const raw = JSON.parse(localStorage.getItem(MOCK_DRAFT_KEY) ?? "null");
    if (
      raw?.exam?.length &&
      raw.submissionId &&
      raw.startedAt &&
      !raw.submission
    )
      return {
        total: raw.exam.length,
        answered: Object.keys(raw.answers ?? {}).length,
      };
  } catch {
    /* rascunho corrompido não trava a aba */
  }
  return null;
}

