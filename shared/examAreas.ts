/**
 * v6.9.17 — Áreas de conhecimento do caderno impresso.
 *
 * A banca organiza o caderno em duas grandes áreas: CONHECIMENTOS GERAIS
 * (as disciplinas básicas, comuns a quase todo concurso) e CONHECIMENTOS
 * ESPECÍFICOS (as do cargo). O SOE não tem esse campo no blueprint, então a
 * separação é heurística por nome de disciplina — de propósito conservadora:
 * só cai em Gerais o que é reconhecidamente básico. Tudo o mais vai para
 * Específicos, que é o erro menos grave (uma disciplina específica aparecendo
 * em Gerais é o que o candidato estranharia).
 */

export type ExamArea = "geral" | "especifico";

export const EXAM_AREA_LABELS: Record<ExamArea, string> = {
  geral: "CONHECIMENTOS GERAIS",
  especifico: "CONHECIMENTOS ESPECÍFICOS",
};

/** Gerais primeiro, específicos depois: é a ordem da banca. */
export const EXAM_AREA_ORDER: ExamArea[] = ["geral", "especifico"];

export function normalizeDisciplineName(value: string): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Famílias básicas: Português, Raciocínio Lógico, Inglês e Informática. */
const BASIC_DISCIPLINE_PATTERNS: RegExp[] = [
  /\bportugues\b|\blingua portuguesa\b/,
  /\braciocinio logico\b|\blogica\b/,
  /\bingles\b|\blingua inglesa\b/,
  /\binformatica\b/,
];

export function examAreaForDiscipline(name: string): ExamArea {
  const normalized = normalizeDisciplineName(name);
  if (!normalized) return "especifico";
  return BASIC_DISCIPLINE_PATTERNS.some((pattern) => pattern.test(normalized))
    ? "geral"
    : "especifico";
}

export type ExamDisciplineGroup<T> = { name: string; items: T[] };

export type ExamAreaGroup<T> = {
  area: ExamArea;
  label: string;
  disciplines: ExamDisciplineGroup<T>[];
};

/**
 * Agrupa na ordem de impressão: área (gerais → específicos) e, dentro dela,
 * disciplinas na ordem em que apareceram no simulado. Áreas vazias são
 * omitidas — simulado de uma área só imprime uma área só.
 */
export function groupByExamArea<
  T extends { disciplineId: number; disciplineName: string },
>(items: T[]): ExamAreaGroup<T>[] {
  const groups: ExamAreaGroup<T>[] = [];

  for (const area of EXAM_AREA_ORDER) {
    const disciplines: ExamDisciplineGroup<T>[] = [];

    for (const item of items) {
      if (examAreaForDiscipline(item.disciplineName) !== area) continue;
      const key = normalizeDisciplineName(item.disciplineName);
      const existing = disciplines.find(
        (discipline) => normalizeDisciplineName(discipline.name) === key,
      );
      if (existing) existing.items.push(item);
      else disciplines.push({ name: item.disciplineName, items: [item] });
    }

    if (disciplines.length > 0) {
      groups.push({ area, label: EXAM_AREA_LABELS[area], disciplines });
    }
  }

  return groups;
}

/** Ordena o blueprint impresso igual ao caderno: básicas antes das específicas. */
export function orderExamBluePrint<T extends { disciplineName: string }>(
  items: T[],
): T[] {
  return [...items].sort(
    (left, right) =>
      EXAM_AREA_ORDER.indexOf(examAreaForDiscipline(left.disciplineName)) -
      EXAM_AREA_ORDER.indexOf(examAreaForDiscipline(right.disciplineName)),
  );
}
