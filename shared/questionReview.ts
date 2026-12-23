/**
 * Revisão espaçada POR QUESTÃO da base (SM-2, mesmo algoritmo do flashcard
 * em server/jsonStorage.reviewFlashcard / localDb). Determinístico e sem
 * I/O: servidor e Android calculam igual a partir do mesmo estado.
 *
 * Estado chaveado pelo qid namespaced (`base:<id>`): sobrevive à troca de
 * versão do pacote de questões; questão expurgada suspende a revisão na
 * leitura (não apaga o estado).
 */
import { localDayFrom } from "./localDay";
import type { QuestionReviewState } from "./types";

export interface QuestionReviewFields {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  dueAt: string;
  lastResult: "correct" | "wrong" | null;
  updatedAt: string;
}

const DAY_MS = 86_400_000;

export function initialQuestionReviewFields(
  nowIso: string,
): QuestionReviewFields {
  return {
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    dueAt: nowIso,
    lastResult: null,
    updatedAt: nowIso,
  };
}

/**
 * Próximo estado SM-2. `quality` 0–5 (padrão: acerto=4, erro=2 — acerto
 * mantém o ease, erro derruba sem zerar o fator de uma vez). Acerto:
 * intervalos 1d, 6d, depois `intervalo × ease`. Erro: repetições zeram e
 * volta em 1 dia.
 */
export function nextQuestionReviewFields(
  previous:
    | Partial<
        Pick<QuestionReviewState, "easeFactor" | "intervalDays" | "repetitions">
      >
    | null
    | undefined,
  result: { correct: boolean; quality?: number },
  nowIso: string,
): QuestionReviewFields {
  const quality = Math.min(
    5,
    Math.max(
      0,
      Math.round(
        typeof result.quality === "number" && Number.isFinite(result.quality)
          ? result.quality
          : result.correct
            ? 4
            : 2,
      ),
    ),
  );
  const prevEase =
    typeof previous?.easeFactor === "number" &&
    Number.isFinite(previous.easeFactor)
      ? previous.easeFactor
      : 2.5;
  const prevInterval =
    typeof previous?.intervalDays === "number" &&
    Number.isFinite(previous.intervalDays)
      ? Math.max(0, previous.intervalDays)
      : 0;
  const prevRepetitions =
    typeof previous?.repetitions === "number" &&
    Number.isFinite(previous.repetitions)
      ? Math.max(0, Math.floor(previous.repetitions))
      : 0;

  let intervalDays: number;
  let repetitions: number;
  if (quality >= 3) {
    if (prevRepetitions === 0) intervalDays = 1;
    else if (prevRepetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(prevInterval * prevEase));
    repetitions = prevRepetitions + 1;
  } else {
    repetitions = 0;
    intervalDays = 1;
  }

  const easeFactor = Math.max(
    1.3,
    prevEase + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02),
  );

  const nowMs = Date.parse(nowIso);
  const baseMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  return {
    easeFactor,
    intervalDays,
    repetitions,
    dueAt: new Date(baseMs + intervalDays * DAY_MS).toISOString(),
    lastResult: quality >= 3 ? "correct" : "wrong",
    updatedAt: nowIso,
  };
}

/** Vencida? Aceita dueAt ISO completo ou dia `YYYY-MM-DD` legado. */
export function isQuestionReviewDue(
  state: Pick<QuestionReviewState, "dueAt">,
  nowIso: string,
): boolean {
  const due = String(state.dueAt || "");
  if (!due) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    // Dia legado é dia LOCAL do aluno: compara com o dia local de agora,
    // não com o recorte UTC do ISO (depois das 21h em Brasília o UTC já
    // virou amanhã e a revisão de amanhã apareceria vencida hoje).
    const today = localDayFrom(nowIso);
    return today ? due <= today : due <= nowIso;
  }
  const dueMs = Date.parse(due);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return due <= nowIso;
  return dueMs <= nowMs;
}
