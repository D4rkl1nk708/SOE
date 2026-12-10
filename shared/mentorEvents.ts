/**
 * Os três gatilhos aprovados pelo CTO para a F1. Só eles.
 *
 * Regra pura: recebe o retrato do aluno e devolve evento com evidência,
 * urgência e validade. Sem rede, sem IA, sem storage. Nada de quarto gatilho.
 */
import type { MentorOpportunityKind } from "./types";
import type { MentorStudentModel, MentorTopicState } from "./mentorModel";
import { addLocalDays, localDayISO } from "./localDay";

export type MentorEventKind = MentorOpportunityKind;

export interface MentorEvent {
  kind: MentorEventKind;
  /** Dedupe determinístico: kind|topicId|localDay. */
  key: string;
  topicId?: number;
  disciplineId?: number;
  topicName?: string;
  disciplineName?: string;
  evidence: Array<{ field: string; label: string; value: string }>;
  /** 0..1, calculada de dado real, nunca sentida. */
  urgency: number;
  /** epoch ms; depois disso a oportunidade morre. */
  validUntil: number;
}

function startOfLocalDay(now: number): number {
  const date = new Date(now);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function endOfLocalDay(now: number): number {
  const date = new Date(now);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
  ).getTime();
}

/** Meia-noite do dia da prova (ou do próximo dia, quando ela é hoje). */
function examStart(now: number, daysToExam?: number): number | null {
  if (daysToExam == null || !Number.isFinite(daysToExam)) return null;
  const date = new Date(now);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + Math.max(0, Math.round(daysToExam)),
  ).getTime();
}

/** Validade nunca atravessa a meia-noite do dia da prova. */
function capToExam(
  validUntil: number,
  now: number,
  daysToExam?: number,
): number {
  const cap = examStart(now, daysToExam);
  return cap == null ? validUntil : Math.min(validUntil, cap);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function revisionEvidence(topic: MentorTopicState) {
  return [
    {
      field: "revisions.overdueRevisions",
      label: "Revisões vencidas",
      value: `${topic.overdueRevisions} revisões de hoje`,
    },
    {
      field: "revisions.oldestScheduledDate",
      label: "Atraso",
      value: `${topic.maxOverdueDays} dias de atraso`,
    },
    {
      field: "topics.performance.accuracy",
      label: "Acerto no tópico",
      value: `${topic.accuracy}% de acerto em ${topic.questionsResolved} questões`,
    },
  ];
}

export function detectOverdueRevision(
  model: MentorStudentModel,
  now: number,
): MentorEvent[] {
  const today = localDayISO(new Date(now));
  const expected = endOfLocalDay(now);
  return model.topics
    .filter(
      (topic) =>
        topic.overdueRevisions > 0 &&
        (topic.accuracy < 65 || topic.maxOverdueDays >= 1),
    )
    .map((topic) => {
      let urgency = 0.4;
      if (topic.maxOverdueDays >= 3) urgency += 0.2;
      if ((model.daysToExam ?? 99) <= 7) urgency += 0.2;
      if (topic.accuracy < 50) urgency += 0.2;
      return {
        kind: "revisao_vencendo" as const,
        key: `revisao_vencendo|${topic.topicId}|${today}`,
        topicId: topic.topicId,
        disciplineId: topic.disciplineId,
        topicName: topic.topicName,
        disciplineName: topic.disciplineName,
        evidence: revisionEvidence(topic),
        urgency: clamp01(urgency),
        validUntil: capToExam(expected, now, model.daysToExam),
      };
    });
}

function lastErrorLabel(iso?: string): string {
  if (!iso) return "sem data";
  const day = localDayISO(new Date(iso));
  const [, month, date] = day.split("-");
  return `${date}/${month}`;
}

export function detectRecurringError(
  model: MentorStudentModel,
  now: number,
): MentorEvent[] {
  const today = localDayISO(new Date(now));
  const sevenDays = now + 7 * 86_400_000;
  return model.topics
    .filter((topic) => {
      if (topic.errorsLast30 < 3) return false;
      // Nenhuma revisão feita depois do último erro: o ponto ainda está aberto.
      if (!topic.lastErrorAt) return true;
      return (
        !topic.lastRevisionAt || topic.lastRevisionAt <= topic.lastErrorAt
      );
    })
    .map((topic) => {
      let urgency = 0.3;
      if (topic.errorsLast30 >= 5) urgency += 0.2;
      if ((model.daysToExam ?? 99) <= 7) urgency += 0.2;
      // O filtro acima já garante: sem revisão depois do erro.
      urgency += 0.3;
      return {
        kind: "erro_recorrente" as const,
        key: `erro_recorrente|${topic.topicId}|${today}`,
        topicId: topic.topicId,
        disciplineId: topic.disciplineId,
        topicName: topic.topicName,
        disciplineName: topic.disciplineName,
        evidence: [
          {
            field: "questionErrors.last30",
            label: "Erros recentes",
            value: `${topic.errorsLast30} erros em ${topic.questionsResolved} questões`,
          },
          {
            field: "questionErrors.lastErrorAt",
            label: "Último erro",
            value: `último em ${lastErrorLabel(topic.lastErrorAt)}`,
          },
        ],
        urgency: clamp01(urgency),
        validUntil: capToExam(sevenDays, now, model.daysToExam),
      };
    });
}

export function detectIdleWindow(
  model: MentorStudentModel,
  now: number,
): MentorEvent[] {
  const window = model.studyWindow;
  if (!window || window.sessions < 5) return [];
  const hour = new Date(now).getHours();
  if (hour < window.fromHour || hour >= window.toHour) return [];
  // A janela abre pelo que está pronto, nunca pela ausência: só entra quando
  // existe dia sem estudar (ou streak em risco), não por adivinhação.
  if ((model.daysWithoutStudy ?? 0) <= 0) return [];
  const topic =
    model.topics.find((row) => row.overdueRevisions > 0) ?? model.topics[0];
  if (!topic) return [];
  let urgency = model.streak >= 3 ? 0.5 : 0.3;
  if ((model.daysWithoutStudy ?? 0) >= 2) urgency += 0.2;
  const validUntil = Math.min(
    now + 90 * 60_000,
    endOfLocalDay(now),
    capToExam(now + 90 * 60_000, now, model.daysToExam),
  );
  return [
    {
      kind: "janela_ociosa",
      key: `janela_ociosa|${topic.topicId}|${localDayISO(new Date(now))}`,
      topicId: topic.topicId,
      disciplineId: topic.disciplineId,
      topicName: topic.topicName,
      disciplineName: topic.disciplineName,
      evidence: [
        {
          field: "mentorModel.daysWithoutStudy",
          label: "Dias sem estudar",
          value: `${model.daysWithoutStudy} dias sem estudar`,
        },
        {
          field: "settings.studySessionLog.hourStart",
          label: "Hora típica",
          value: `${window.fromHour}h é seu horário típico`,
        },
        {
          field: "settings.studySessionLog.sessions",
          label: "Sessões nesse horário",
          value: `${window.sessions} sessões nesse horário`,
        },
      ],
      urgency: clamp01(urgency),
      validUntil,
    },
  ];
}

/**
 * Detecta os três gatilhos e devolve por urgência decrescente.
 *
 * Dia de prova (`daysToExam === 0`) não gera item: nenhum texto de fila,
 * atraso ou comparação naquele dia, e nenhuma validade atravessa a meia-noite.
 */
export function detectMentorEvents(
  model: MentorStudentModel,
  now: number,
): MentorEvent[] {
  if (model.daysToExam === 0) return [];
  // Chaves são kind|topic|dia: dois gatilhos no mesmo tópico são dois itens
  // diferentes (revisão x questão). O card da F2 ordena e corta em 3.
  return [
    ...detectOverdueRevision(model, now),
    ...detectRecurringError(model, now),
    ...detectIdleWindow(model, now),
  ]
    .filter((event) => event.validUntil > now)
    .sort((a, b) => b.urgency - a.urgency);
}

/** Próximo dia local, exposto para os testes de validade. */
export function mentorNextLocalDay(now: number): string {
  return addLocalDays(localDayISO(new Date(now)), 1);
}
