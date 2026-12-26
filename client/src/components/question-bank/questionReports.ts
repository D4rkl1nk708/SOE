import { bankKey } from "@/lib/bankOwner";
/**
 * Reportes de questões da base: lista LOCAL deste aparelho (localStorage),
 * sem servidor. O aluno marca questão quebrada / gabarito errado / outro
 * problema durante o treino ou a prova e exporta a lista em JSON na aba
 * Questões para a curadoria da base corrigir na próxima versão do pacote.
 */
import { localDayISO } from "@shared/localDay";
import type { BankQuestion } from "./bankApi";

export type QuestionReportReason = "quebrada" | "gabarito" | "outro";

export const QUESTION_REPORT_REASONS: {
  id: QuestionReportReason;
  label: string;
}[] = [
  { id: "quebrada", label: "Questão quebrada" },
  { id: "gabarito", label: "Gabarito errado" },
  { id: "outro", label: "Outro problema" },
];

export interface QuestionReport {
  questionId: string;
  reason: QuestionReportReason;
  note?: string;
  disciplina?: string;
  assunto?: string;
  banca?: string;
  ano?: number;
  concurso?: string;
  numeroNaProva?: number | null;
  enunciadoTrecho?: string;
  reportedAt: string;
  bankVersion?: string;
  fonteProvaUrl?: string | null;
  fonteGabaritoUrl?: string | null;
}

const STORAGE_KEY = "soe-bank-question-reports";
export const QUESTION_REPORTS_CHANGED_EVENT =
  "soe-bank-question-reports-changed";

export function readQuestionReports(userId = 1): QuestionReport[] {
  try {
    const raw = localStorage.getItem(bankKey(STORAGE_KEY, userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QuestionReport =>
        item &&
        typeof item.questionId === "string" &&
        QUESTION_REPORT_REASONS.some((r) => r.id === item.reason),
    );
  } catch {
    return [];
  }
}

/**
 * Grava e CONFERE a gravação. Retorna false se o localStorage recusou
 * (cheio/indisponível) ou não reteve o valor — quem chama não pode
 * dizer "salvo" nesse caso. O evento de mudança só sai com gravação
 * confirmada, para a lista exibida nunca divergir da guardada.
 */
function writeQuestionReports(
  reports: QuestionReport[],
  userId: number,
): boolean {
  try {
    const serialized = JSON.stringify(reports);
    localStorage.setItem(bankKey(STORAGE_KEY, userId), serialized);
    if (localStorage.getItem(bankKey(STORAGE_KEY, userId)) !== serialized)
      return false;
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(QUESTION_REPORTS_CHANGED_EVENT));
  return true;
}

/**
 * Um reporte por questão: reportar de novo atualiza motivo/observação.
 * Retorna true só se a gravação local foi confirmada.
 */
export function addQuestionReport(
  question: BankQuestion,
  reason: QuestionReportReason,
  note?: string,
  userId = 1,
  bankVersion?: string,
): boolean {
  const report: QuestionReport = {
    questionId: question.id,
    reason,
    bankVersion,
    fonteProvaUrl: safeSource(question.fonteProvaUrl),
    fonteGabaritoUrl: safeSource(question.fonteGabaritoUrl),
    ...(note?.trim() ? { note: note.trim() } : {}),
    disciplina: question.disciplina,
    assunto: question.assunto,
    banca: question.banca,
    ano: question.ano,
    concurso: question.concurso,
    numeroNaProva: question.numeroNaProva ?? null,
    enunciadoTrecho: question.enunciado.slice(0, 300),
    reportedAt: new Date().toISOString(),
  };
  const next = [
    ...readQuestionReports(userId).filter((r) => r.questionId !== question.id),
    report,
  ];
  return writeQuestionReports(next, userId);
}

export function hasQuestionReport(questionId: string, userId = 1): boolean {
  return readQuestionReports(userId).some((r) => r.questionId === questionId);
}

/** Retorna true só se a limpeza foi confirmada no localStorage. */
export function clearQuestionReports(userId = 1): boolean {
  return writeQuestionReports([], userId);
}

function safeSource(url?: string | null) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

export function questionReportExport(
  reports: QuestionReport[],
  includeNotes = false,
) {
  return {
    format: "soe-question-maintenance",
    version: 1,
    exportadoEm: new Date().toISOString(),
    total: reports.length,
    reports: reports.map((report) => ({
      questionId: report.questionId,
      bankVersion: report.bankVersion ?? null,
      reason: report.reason,
      disciplina: report.disciplina,
      assunto: report.assunto,
      banca: report.banca,
      ano: report.ano,
      concurso: report.concurso,
      numeroNaProva: report.numeroNaProva,
      fonteProvaUrl: safeSource(report.fonteProvaUrl),
      fonteGabaritoUrl: safeSource(report.fonteGabaritoUrl),
      ...(includeNotes && report.note ? { note: report.note } : {}),
    })),
  };
}

export function downloadQuestionReports(
  userId = 1,
  includeNotes = false,
): number {
  const payload = questionReportExport(
    readQuestionReports(userId),
    includeNotes,
  );
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `questoes-reportadas-${localDayISO()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return payload.total;
}
