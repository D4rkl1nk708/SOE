/**
 * O concurso do Mentor: uma definição só para sidebar, painel, Plano e
 * prompt. Antes cada tela escolhia a sua (primeiro da lista, próxima data,
 * ativo) e nome e dias podiam ser de concursos diferentes.
 *
 * Regra: o concurso marcado como ativo; sem ativo, a próxima prova futura;
 * sem nenhum dos dois, nenhum concurso — prova passada ou sem data não vira
 * prova-alvo por estar na lista. O par legado `examName`/`examDate` só vale
 * quando não há concurso cadastrado, e só com nome e data.
 */
import { localDayFrom, localDayISO } from "./localDay";

export interface MentorExamSelection {
  id: string | null;
  name: string;
  date: string | null;
  daysRemaining: number | null;
  targetScore: number | null;
  selection: "active" | "next" | "legacy";
  exam: Record<string, any> | null;
}

function validTargetScore(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return Math.round(parsed);
}

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T12:00:00`) - Date.parse(`${fromDay}T12:00:00`)) /
      86_400_000,
  );
}

function toSelection(
  exam: Record<string, any>,
  selection: MentorExamSelection["selection"],
  today: string,
): MentorExamSelection {
  const date = localDayFrom(exam.date);
  return {
    id: exam.id != null ? String(exam.id) : null,
    name: String(exam.name).trim(),
    date,
    daysRemaining: date ? daysBetween(today, date) : null,
    targetScore: validTargetScore(exam.targetScore),
    selection,
    exam,
  };
}

export function selectMentorExam(
  settings: Record<string, any> | null | undefined,
  today: string = localDayISO(),
): MentorExamSelection | null {
  const exams: any[] = Array.isArray(settings?.exams) ? settings.exams : [];
  const named = exams.filter(
    (exam) => exam && String(exam.name ?? "").trim() !== "",
  );
  if (named.length === 0) {
    const name = String(settings?.examName ?? "").trim();
    const date = localDayFrom(settings?.examDate);
    if (!name || !date) return null;
    return toSelection({ name, date }, "legacy", today);
  }
  const active = named.find(
    (exam) =>
      settings?.activeExamId != null &&
      String(exam.id) === String(settings.activeExamId),
  );
  if (active) return toSelection(active, "active", today);
  const next = named
    .map((exam) => ({ exam, date: localDayFrom(exam.date) }))
    .filter(
      (row): row is { exam: any; date: string } =>
        row.date != null && row.date >= today,
    )
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        String(a.exam.name).localeCompare(String(b.exam.name), "pt-BR") ||
        String(a.exam.id ?? "").localeCompare(String(b.exam.id ?? "")),
    )[0];
  return next ? toSelection(next.exam, "next", today) : null;
}
