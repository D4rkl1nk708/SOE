/**
 * Contador de desempenho do tópico POR FONTE (banco de questões, Fase 3/4).
 *
 * Problema (plano §2.3): `topic.performance` era um contador único e a
 * importação absoluta do Browser usava `Math.max(prev, row)`. Quando o
 * total absoluto do Browser superava o acumulado (que já incluía respostas
 * da base própria/manual/simulado), o `Math.max` engolia os incrementos
 * das outras fontes e o total final ficava menor que a soma verdadeira.
 *
 * Desenho: `performance.bySource` guarda um balde por fonte e os campos
 * legados (`correctCount`/`errorCount`/`questionsResolved`/`accuracy`)
 * continuam sendo o TOTAL derivado (soma dos baldes) — leitura antiga não
 * muda. Regras por fonte:
 * - `browser`: total absoluto importado (caderno) e incrementos da captura
 *   vivem no mesmo balde; importação absoluta faz `max` POR CAMPO só neste
 *   balde (a captura já contada não dobra quando o absoluto a alcança).
 * - `base`/`simulado`: só incrementos de fonte distinta; importação do
 *   Browser nunca os toca e eles somam por cima do absoluto.
 * - `manual`: incrementos e edição de total DEPOIS da primeira importação
 *   absoluta (extra além das fontes já conhecidas, soma por cima). Antes
 *   dela, uma edição de total é histórico NÃO atribuído — o aluno declarou
 *   o total que já tinha, que o caderno também conta — então semeia no
 *   balde `browser` (mesma regra do legado abaixo), e qualquer resíduo
 *   manual pré-importação é reconciliado dentro do `browser` no primeiro
 *   absoluto, nunca somado por cima dele. Sem isso, total manual 2/1 +
 *   caderno 10/3 virava 12/4: o absoluto somava sobre a base existente.
 * - Legado sem `bySource`: o total antigo é semeado no balde `browser`
 *   (é de onde vinha quase todo o volume e é o balde do absoluto). Sem
 *   isso, a primeira importação somaria o absoluto por cima do legado e
 *   dobraria a contagem. Incremento manual antigo embutido no legado fica
 *   atribuído ao Browser — total preservado, atribuição aproximada.
 */
import type {
  PerformanceBySource,
  PerformanceSource,
  SourcePerformance,
} from "./types";

export const PERFORMANCE_SOURCES: PerformanceSource[] = [
  "browser",
  "base",
  "manual",
  "simulado",
];

export function isPerformanceSource(
  value: unknown,
): value is PerformanceSource {
  return (
    value === "browser" ||
    value === "base" ||
    value === "manual" ||
    value === "simulado"
  );
}

export interface PerformanceTotals {
  correctCount: number;
  errorCount: number;
  questionsResolved: number;
  accuracy: number;
}

export interface PerformanceLike {
  questionsResolved?: number;
  accuracy?: number;
  correctCount?: number;
  errorCount?: number;
  bySource?: PerformanceBySource;
  browserAbsolute?: {
    correctCount: number;
    errorCount: number;
    importedAt?: string;
  };
}

const nonNeg = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

function bucket(correct: unknown, error: unknown): SourcePerformance {
  const correctCount = nonNeg(correct);
  const errorCount = nonNeg(error);
  return {
    correct: correctCount,
    error: errorCount,
    resolved: correctCount + errorCount,
  };
}

/**
 * Baldes normalizados de um performance qualquer. Com `bySource`, usa os
 * baldes (resolved sempre derivado de correct+error). Sem, semeia o total
 * legado no balde `browser`.
 */
export function ensureBySource(
  performance: PerformanceLike | null | undefined,
): PerformanceBySource {
  const bySource: PerformanceBySource = {};
  const raw = performance?.bySource;
  if (raw && typeof raw === "object") {
    for (const source of PERFORMANCE_SOURCES) {
      const entry = raw[source];
      if (entry) bySource[source] = bucket(entry.correct, entry.error);
    }
    if (Object.keys(bySource).length > 0) return bySource;
  }
  const correct = nonNeg(performance?.correctCount);
  const error = nonNeg(performance?.errorCount);
  if (correct + error > 0) bySource.browser = bucket(correct, error);
  return bySource;
}

export function totalsFromBySource(
  bySource: PerformanceBySource,
): PerformanceTotals {
  let correctCount = 0;
  let errorCount = 0;
  for (const source of PERFORMANCE_SOURCES) {
    const entry = bySource[source];
    if (!entry) continue;
    correctCount += nonNeg(entry.correct);
    errorCount += nonNeg(entry.error);
  }
  const questionsResolved = correctCount + errorCount;
  return {
    correctCount,
    errorCount,
    questionsResolved,
    accuracy:
      questionsResolved > 0
        ? Math.round((correctCount / questionsResolved) * 100)
        : 0,
  };
}

export interface AppliedPerformance extends PerformanceTotals {
  bySource: PerformanceBySource;
  browserAbsolute?: PerformanceLike["browserAbsolute"];
}

/** Incremento (ou decremento, no desfazer) exato num balde só. */
export function applyPerformanceDelta(
  performance: PerformanceLike | null | undefined,
  source: PerformanceSource,
  deltaCorrect: number,
  deltaError: number,
): AppliedPerformance {
  const bySource = ensureBySource(performance);
  const current = bySource[source] ?? bucket(0, 0);
  bySource[source] = bucket(
    Math.max(0, current.correct + (Number(deltaCorrect) || 0)),
    Math.max(0, current.error + (Number(deltaError) || 0)),
  );
  return {
    bySource,
    browserAbsolute: performance?.browserAbsolute,
    ...totalsFromBySource(bySource),
  };
}

/**
 * Importação absoluta do Browser (caderno): `max` por campo SÓ no balde
 * browser; base/simulado (e manual pós-primeira-importação) somam por
 * cima no total derivado. É o conserto do §2.3: absoluto 105 com base 10
 * já contada => total 115, não `max(110, 105) = 110`.
 *
 * Primeira importação (sem `browserAbsolute`): resíduo no balde manual é
 * histórico pré-existente não atribuído (edição de total anterior ao
 * caderno, gravada antes desta regra) — reconcilia DENTRO do browser
 * (`max(absoluto, browser + manual)` por campo) e o balde manual zera,
 * em vez de o absoluto somar por cima da base existente e dobrar a
 * contagem. Base/simulado não entram nessa reconciliação: são fontes
 * distintas e continuam somando.
 */
export function applyBrowserAbsolute(
  performance: PerformanceLike | null | undefined,
  correctCount: number,
  errorCount: number,
  importedAt?: string,
): AppliedPerformance {
  const bySource = ensureBySource(performance);
  const current = bySource.browser ?? bucket(0, 0);
  const unattributed = performance?.browserAbsolute
    ? bucket(0, 0)
    : (bySource.manual ?? bucket(0, 0));
  const nextCorrect = Math.max(
    current.correct + unattributed.correct,
    nonNeg(correctCount),
  );
  const nextError = Math.max(
    current.error + unattributed.error,
    nonNeg(errorCount),
  );
  if (!performance?.browserAbsolute) delete bySource.manual;
  bySource.browser = bucket(nextCorrect, nextError);
  return {
    bySource,
    browserAbsolute: {
      correctCount: nextCorrect,
      errorCount: nextError,
      ...(importedAt ? { importedAt } : {}),
    },
    ...totalsFromBySource(bySource),
  };
}

/**
 * Edição manual do TOTAL (dialogo de questões/sessão manual): o total
 * pedido vence exatamente. Para onde vai a diferença depende de já ter
 * havido importação absoluta do Browser:
 * - Com `browserAbsolute`: crescimento é extra além das fontes conhecidas
 *   e entra no balde `manual` (soma por cima dos próximos absolutos).
 * - Sem: o total declarado é histórico não atribuído que o caderno
 *   também conta; crescimento semeia no balde `browser` (como o legado
 *   sem `bySource`), para o primeiro absoluto fazer `max` contra ele em
 *   vez de somar por cima e dobrar a base existente.
 * Redução drena `manual` primeiro e `base` por último, para a edição não
 * apagar o histórico da base própria.
 */
export function applyManualTotal(
  performance: PerformanceLike | null | undefined,
  correctCount: number,
  errorCount: number,
): AppliedPerformance {
  const bySource = ensureBySource(performance);
  const totals = totalsFromBySource(bySource);
  const growthBucket: PerformanceSource = performance?.browserAbsolute
    ? "manual"
    : "browser";
  const applyField = (field: "correct" | "error", delta: number): void => {
    const order: PerformanceSource[] =
      delta > 0
        ? [
            ...new Set<PerformanceSource>([
              growthBucket,
              "manual",
              "browser",
              "simulado",
              "base",
            ]),
          ]
        : ["manual", "browser", "simulado", "base"];
    let remaining = delta;
    for (const source of order) {
      if (remaining === 0) break;
      const current = bySource[source] ?? bucket(0, 0);
      const next = Math.max(0, current[field] + remaining);
      remaining -= next - current[field];
      bySource[source] =
        field === "correct"
          ? bucket(next, current.error)
          : bucket(current.correct, next);
    }
    // Total pedido abaixo de zero já foi clampado por nonNeg, então o
    // dreno sempre cabe nos baldes existentes.
  };
  applyField("correct", nonNeg(correctCount) - totals.correctCount);
  applyField("error", nonNeg(errorCount) - totals.errorCount);
  return {
    bySource,
    browserAbsolute: performance?.browserAbsolute,
    ...totalsFromBySource(bySource),
  };
}

/**
 * Merge de baldes entre aparelhos: `max` por campo em cada balde (mesma
 * semântica do absoluto; somar dobraria o histórico compartilhado).
 */
export function mergeBySource(
  a: PerformanceLike | null | undefined,
  b: PerformanceLike | null | undefined,
): PerformanceBySource {
  const byA = ensureBySource(a);
  const byB = ensureBySource(b);
  const merged: PerformanceBySource = {};
  for (const source of PERFORMANCE_SOURCES) {
    const entryA = byA[source];
    const entryB = byB[source];
    if (!entryA && !entryB) continue;
    merged[source] = bucket(
      Math.max(entryA?.correct ?? 0, entryB?.correct ?? 0),
      Math.max(entryA?.error ?? 0, entryB?.error ?? 0),
    );
  }
  return merged;
}

export function hasBySource(
  performance: PerformanceLike | null | undefined,
): boolean {
  const raw = performance?.bySource;
  return Boolean(
    raw &&
    typeof raw === "object" &&
    PERFORMANCE_SOURCES.some((source) => raw[source]),
  );
}

/** Soma de baldes (mescla de tópicos/disciplinas distintos: volumes somam). */
export function sumBySource(
  performances: Array<PerformanceLike | null | undefined>,
): PerformanceBySource {
  const summed: PerformanceBySource = {};
  for (const performance of performances) {
    for (const [source, entry] of Object.entries(ensureBySource(performance))) {
      const key = source as PerformanceSource;
      const current = summed[key] ?? bucket(0, 0);
      summed[key] = bucket(
        current.correct + (entry?.correct ?? 0),
        current.error + (entry?.error ?? 0),
      );
    }
  }
  return summed;
}
