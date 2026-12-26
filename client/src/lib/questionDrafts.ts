import { bankKey } from "@/lib/bankOwner";
export const SESSION_KEY = "soe-bank-train-session";
const MOCK_DRAFT_KEY = "soe-bank-mock-draft";

export type SavedTrainSession = {
  sessionId?: string;
  ids: string[];
  index: number;
  kind: "treino" | "revisao" | "avulsa" | "caderno" | "recuperacao";
  score: { correct: number; answered: number };
  answeredCurrentId?: string | null;
  skippedIds?: string[];
  recoveryIds?: string[];
  /** Respostas já registradas na sessão (revisitar não duplica). */
  results?: Record<
    string,
    { chosen: string; correct: boolean; attemptId?: string }
  >;
};

export function readSavedTrainSession(
  userId = 1,
  draftKey = SESSION_KEY,
): SavedTrainSession | null {
  try {
    const raw = JSON.parse(
      localStorage.getItem(bankKey(draftKey, userId)) ?? "null",
    );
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

export function readMockDraftSummary(userId = 1): {
  total: number;
  answered: number;
  deadline?: number;
  title?: string;
} | null {
  try {
    const raw = JSON.parse(
      localStorage.getItem(bankKey(MOCK_DRAFT_KEY, userId)) ?? "null",
    );
    if (
      raw?.exam?.length &&
      raw.submissionId &&
      raw.startedAt &&
      !raw.submission
    )
      return {
        total: raw.exam.length,
        answered: Object.keys(raw.answers ?? {}).length,
        ...(Number.isFinite(raw.startedAt) &&
        Number.isFinite(raw.durationMinutes) &&
        raw.durationMinutes > 0
          ? { deadline: raw.startedAt + raw.durationMinutes * 60_000 }
          : {}),
        ...(typeof raw.recorte?.concurso === "string" &&
        raw.recorte.concurso.trim()
          ? { title: raw.recorte.concurso.trim() }
          : {}),
      };
  } catch {
    /* rascunho corrompido não trava a aba */
  }
  return null;
}
