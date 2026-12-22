/**
 * Filtro do motor (F1): gates de conteúdo, score auditável e motivo por item.
 *
 * Nada aqui entrega. A decisão é gravada e consultada só pelo time. Regra pura:
 * sem storage, sem rede, sem IA. Sem portão de tempo/quantidade: ignore ou
 * dispensa repetida, tópico dispensado, ritmo de push e fora da janela de
 * estudo são medição no breakdown, nunca motivo para calar — o Mentor fala
 * a hora que quiser e quanto quiser. Só calam validade vencida, item sem
 * preparo, o mesmo item já resolvido pelo aluno, dia da prova e falta de
 * evidência verificável.
 */
import type {
  MentorOpportunityDecision,
  MentorOpportunityRecord,
} from "./types";
import type { MentorOpportunity } from "./mentorOpportunity";
import type { MentorStudentModel } from "./mentorModel";
import { localDayISO } from "./localDay";
import { mentorValidityExpired } from "./mentorPolicy";
import {
  MENTOR_TIMING_LABELS,
  type MentorInterventionRecord,
} from "./mentorIntervention";

export const MENTOR_DECISION_REASONS = [
  "time_sensitive",
  "changed",
  "ready_for_decision",
  "new_opportunity",
  "moot",
  "already_handled",
  "not_useful_now",
  "preferences",
  "stale",
  "ritmo",
  "low_confidence",
  "nome_topico_com_digito",
  "repeat_ignored",
] as const;

export type MentorDecisionReason = (typeof MENTOR_DECISION_REASONS)[number];

export type MentorDecision = MentorOpportunityDecision & {
  reason: MentorDecisionReason;
};

export const MENTOR_PUSH_THRESHOLD = 0.62;
export const MENTOR_CARD_THRESHOLD = 0.35;

export const MENTOR_MIN_EVIDENCE = 2;
/** Legado de medição: dispensa repetida não bloqueia mais tipo nenhum. */
export const MENTOR_REPEAT_DISMISSALS = 2;
export const MENTOR_REPEAT_WINDOW_DAYS = 30;
export const MENTOR_REPEAT_BLOCK_DAYS = 14;
export const MENTOR_SAME_KEY_ACCEPTED_DAYS = 7;
export const MENTOR_SAME_KEY_DISMISSED_DAYS = 30;
/** Um push só pode ser agendado até 3 h à frente do momento da decisão. */
export const MENTOR_PUSH_HORIZON_MS = 3 * 60 * 60 * 1000;

export interface MentorPushRhythm {
  pushesLeft: number;
  questionToday: boolean;
  lastPushAt: number | null;
}

export interface MentorScoreBreakdown {
  value: number;
  urgency: number;
  novelty: number;
  timing: number;
  confidence: number;
  penalty: number;
}

const DAY = 86_400_000;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function daysAgo(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return (now - at) / DAY;
}

/**
 * O MESMO item (mesma chave) já foi aceito ou dispensado pelo aluno?
 * Sem janela temporal: não é cooldown, é o item já resolvido — entregar
 * de novo seria repetir o que ele já decidiu. Item novo (outra chave),
 * mesmo do mesmo tópico/tipo, nunca herda isto.
 */
function sameKeyState(
  opportunity: MentorOpportunity,
  history: MentorOpportunityRecord[],
  _now: number,
): "accepted" | "dismissed" | "ignored" | null {
  for (const row of history) {
    if (row.key !== opportunity.key) continue;
    if (row.state === "accepted") return "accepted";
    if (row.state === "dismissed") return "dismissed";
  }
  return null;
}

/** Dispensa explícita ou automática (24 h sem ação) contam igual. */
function isDismissal(row: MentorOpportunityRecord): boolean {
  return row.state === "dismissed" || row.state === "ignored";
}

/** Medição: o tópico foi dispensado nos últimos 30 dias? Não cala. */
export function mentorTopicDismissedRecently(
  opportunity: MentorOpportunity,
  history: MentorOpportunityRecord[],
  now: number,
): boolean {
  if (opportunity.topicId == null) return false;
  return (history ?? []).some((row) => {
    if (row.topicId !== opportunity.topicId) return false;
    if (row.state !== "dismissed") return false;
    const age = daysAgo(row.reactionAt ?? row.createdAt, now);
    return age != null && age <= MENTOR_SAME_KEY_DISMISSED_DAYS;
  });
}

/** Medição: duas dispensas do mesmo tipo em 30 dias. Não bloqueia. */
export function mentorRepeatIgnored(
  kind: MentorOpportunity["kind"],
  history: MentorOpportunityRecord[],
  now: number,
): boolean {
  const dismissals = (history ?? [])
    .filter((row) => row.kind === kind && isDismissal(row))
    .map((row) => daysAgo(row.reactionAt ?? row.createdAt, now))
    .filter(
      (age): age is number => age != null && age <= MENTOR_REPEAT_WINDOW_DAYS,
    );
  if (dismissals.length < MENTOR_REPEAT_DISMISSALS) return false;
  const last = Math.min(...dismissals);
  return last <= MENTOR_REPEAT_BLOCK_DAYS;
}

function numericEvidence(opportunity: MentorOpportunity): number {
  return (opportunity.evidence ?? []).filter((row) =>
    /\d/.test(String(row.value ?? "")),
  ).length;
}

function scoreOpportunity(input: {
  opportunity: MentorOpportunity;
  model: MentorStudentModel;
  now: number;
  history: MentorOpportunityRecord[];
}): MentorScoreBreakdown {
  const { opportunity, model, now, history } = input;
  // quando o aprendizado existir.
  const value = 1;
  const urgency = clamp01(opportunity.urgency);

  const sameTopic = (history ?? []).filter((row) => {
    if (row.topicId !== opportunity.topicId) return false;
    const age = daysAgo(row.createdAt, now);
    return age != null && age <= 14;
  }).length;
  const novelty = clamp01(1 - Math.min(0.75, sameTopic * 0.25));

  const hour = new Date(now).getHours();
  const inWindow =
    model.studyWindow != null &&
    hour >= model.studyWindow.fromHour &&
    hour < model.studyWindow.toHour;
  const timing = inWindow ? 1 : model.studyWindow == null ? 0.6 : 0.2;

  const confidence = clamp01(
    numericEvidence(opportunity) / MENTOR_MIN_EVIDENCE,
  );
  const penalty = mentorRepeatIgnored(opportunity.kind, history, now) ? 0.3 : 0;

  return { value, urgency, novelty, timing, confidence, penalty };
}

function scoreOf(breakdown: MentorScoreBreakdown): number {
  // Score é conteúdo: valor, urgência e confiança. Novidade, janela de
  // estudo (timing) e dispensa repetida (penalty) ficam no breakdown como
  // medição — fora da janela ou fato repetido não derruba o score a ponto
  // de calar.
  const raw =
    0.4 * breakdown.value +
    0.3 * breakdown.urgency +
    0.3 * breakdown.confidence;
  return Math.round(clamp01(raw) * 1000) / 1000;
}

function decision(
  input: {
    action: "send" | "skip";
    reason: MentorDecisionReason;
    channel: "card" | "push";
    now: number;
  },
  breakdown: MentorScoreBreakdown,
): MentorDecision {
  return {
    action: input.action,
    reason: input.reason,
    channel: input.channel,
    score: scoreOf(breakdown),
    breakdown,
    at: input.now,
  };
}

/**
 * Decide um item. Gates de conteúdo na ordem do desenho; só quem passa pontua.
 * Ritmo de push, teto, dispensa de tópico/tipo e janela de estudo não
 * calam: são medição. A F1 grava a decisão de card e a de push, mas não
 * entrega nenhuma das duas.
 */
export function decideMentorOpportunity(input: {
  opportunity: MentorOpportunity;
  model: MentorStudentModel;
  now: number;
  channel: "card" | "push";
  history: MentorOpportunityRecord[];
  rhythm: MentorPushRhythm;
  dailyCap?: number;
}): MentorDecision {
  const { opportunity, model, now, channel, history = [], rhythm } = input;
  const breakdown = scoreOpportunity({ opportunity, model, now, history });
  const skip = (reason: MentorDecisionReason) =>
    decision({ action: "skip", reason, channel, now }, breakdown);

  if (mentorValidityExpired(opportunity.validUntil, now)) return skip("stale");
  if (opportunity.prepared.count === 0) return skip("moot");

  const previous = sameKeyState(opportunity, history, now);
  if (previous === "accepted") return skip("already_handled");
  if (previous === "dismissed") return skip("already_handled");
  // Tópico dispensado / tipo ignorado repetido: medição no breakdown,
  // nunca cala item novo. Ritmo de push e teto idem (sem limite padrão;
  // teto explícito do aluno é conferido por quem entrega).
  void rhythm;
  void input.dailyCap;

  // Dia da prova: nenhum push e nenhum texto de fila, atraso ou comparação.
  if (model.daysToExam === 0) return skip("not_useful_now");

  if (numericEvidence(opportunity) < MENTOR_MIN_EVIDENCE) {
    return skip("low_confidence");
  }

  const score = scoreOf(breakdown);
  const threshold =
    channel === "push" ? MENTOR_PUSH_THRESHOLD : MENTOR_CARD_THRESHOLD;
  if (score < threshold) return skip("not_useful_now");

  const reason: MentorDecisionReason =
    opportunity.urgency >= 0.6 ? "time_sensitive" : "new_opportunity";
  return {
    action: "send",
    reason,
    channel,
    score,
    breakdown,
    at: now,
  };
}

/** Fim do horizonte de push: a validade do item ou agora + 3 h, o que vier antes. */
export function mentorPushHorizonEnd(
  opportunity: MentorOpportunity,
  now: number,
): number {
  return Math.min(opportunity.validUntil, now + MENTOR_PUSH_HORIZON_MS);
}

/** A hora local do "agora" que o agendamento usa; exportado para os testes. */
export function mentorDecisionHour(now: number): number {
  return new Date(now).getHours();
}

/** Dia local da decisão, no fuso do aparelho. */
export function mentorDecisionDay(now: number): string {
  return localDayISO(new Date(now));
}

// ---------------------------------------------------------------------------
// A6/A8 — Vocabulário traduzido da decisão em duas etapas (seleção ≠ entrega)
// ---------------------------------------------------------------------------
//
// Os códigos internos da decisão (necessidade, forma, ação pedagógica,
// prontidão, fronteira) nunca aparecem crus no status: a trilha auditável
// do ciclo (`planMentorCycle` → `decisionAudit.trail`) usa estes rótulos.

export const MENTOR_NEED_LABELS: Record<string, string> = {
  dependencia: "o próximo passo depende disso",
  bloqueio: "aluno travado neste ponto",
  risco: "risco de perder o que já foi estudado",
  oportunidade: "oportunidade de avançar",
};

export const MENTOR_INTENSITY_LABELS: Record<string, string> = {
  leve: "intensidade leve",
  media: "intensidade média",
  forte: "intensidade forte",
};

export const MENTOR_DELIVERY_FORM_LABELS: Record<string, string> = {
  pergunta_curta: "pergunta curta",
  lote_viavel: "lote viável do dia",
  explicacao: "explicação do conceito",
  status: "status direto",
  chamada: "chamada direta",
};

export const MENTOR_PEDAGOGICAL_ACTION_LABELS: Record<string, string> = {
  avancar: "avançar para o próximo conteúdo",
  reparar_conceito: "reparar o conceito por trás do erro",
  pedir_justificativa: "pedir que o aluno justifique",
  refocalizar: "refocalizar no ponto que importa",
  propor_revisao: "propor revisão do que está vencendo",
};

export const MENTOR_READINESS_LABELS: Record<string, string> = {
  nao_pronto: "evidência ainda fraca",
  emergindo: "evidência crescendo",
  pronto: "pronto para falar",
  janela_aceitavel: "dentro da janela aceitável",
  passou_da_janela: "ponto ideal já passou; fala vira recuperação",
};

export const MENTOR_BOUNDARY_LABELS: Record<string, string> = {
  inicio: "começo de sessão",
  meio: "meio da tarefa",
  fronteira: "fronteira entre blocos",
  fim: "fim de sessão",
  fora_de_sessao: "fora de sessão",
};

export const MENTOR_LOAD_LABELS: Record<string, string> = {
  baixa: "carga baixa",
  media: "carga média",
  alta: "carga alta",
};

/** Rótulo traduzido de um código da decisão; código desconhecido vira texto legível. */
export function mentorDecisionLabel(
  labels: Record<string, string>,
  code: string | null | undefined,
): string {
  if (!code) return "—";
  return labels[code] ?? code.replaceAll("_", " ");
}

// ---------------------------------------------------------------------------
// Persistência no aparelho: rótulos de timing (B1) e trilha da decisão (A8)
// ---------------------------------------------------------------------------
//
// Storage entra injetado (localStorage no aparelho, mapa nos testes): este
// módulo continua sem I/O próprio e o ciclo local não puxa a ponte nativa
// só para ler rótulo. Nenhuma tabela nova — são as chaves do ledger que o
// aparelho já usa.

export interface MentorDecisionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function decisionStore(
  storage?: MentorDecisionStorage | null,
): MentorDecisionStorage | null {
  if (storage) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Rótulos de timing do aluno (B1), mesma chave que a tela de status grava.
 * O ciclo local lê daqui para a prematuridade histórica reordenar (nunca
 * calar) os próximos recados — antes o rótulo só aparecia no painel.
 */
export const MENTOR_TIMING_LABELS_KEY = "soe_mentor_timing_labels_v1";

const TIMING_NEEDS = ["dependencia", "bloqueio", "risco", "oportunidade"];
const TIMING_BANDS = ["leve", "media", "forte"];

export function readMentorTimingLabels(
  storage?: MentorDecisionStorage | null,
): MentorInterventionRecord[] {
  try {
    const raw = decisionStore(storage)?.getItem(MENTOR_TIMING_LABELS_KEY);
    const rows = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is MentorInterventionRecord => {
      if (!row || typeof row !== "object") return false;
      const record = row as Record<string, unknown>;
      return (
        typeof record.id === "string" &&
        record.id.length > 0 &&
        typeof record.signalType === "string" &&
        record.signalType.length > 0 &&
        TIMING_NEEDS.includes(String(record.need)) &&
        TIMING_BANDS.includes(String(record.intensityBand)) &&
        typeof record.deliveredAt === "number" &&
        Number.isFinite(record.deliveredAt) &&
        (MENTOR_TIMING_LABELS as readonly string[]).includes(
          String(record.timingLabel),
        )
      );
    });
  } catch {
    return [];
  }
}

/**
 * Trilha da decisão em duas etapas (A6/A8) no ledger do aparelho: seleção
 * e entrega registradas separadas, com rótulos traduzidos, para o status
 * mostrar por que o Mentor falou daquele jeito. Guarda só as últimas
 * trilhas e nenhum texto do aluno.
 */
export const MENTOR_DECISION_AUDIT_KEY = "soe_mentor_decision_audit_v1";

export interface MentorDecisionAuditLike {
  at: number;
  trail: string[];
}

export function recordMentorDecisionAudit(
  audit: MentorDecisionAuditLike,
  storage?: MentorDecisionStorage | null,
): boolean {
  try {
    const store = decisionStore(storage);
    if (!store) return false;
    const previous = readMentorDecisionAudits(store);
    const next = [...previous, audit].slice(-20);
    store.setItem(MENTOR_DECISION_AUDIT_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function readMentorDecisionAudits(
  storage?: MentorDecisionStorage | null,
): MentorDecisionAuditLike[] {
  try {
    const raw = decisionStore(storage)?.getItem(MENTOR_DECISION_AUDIT_KEY);
    const rows = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (row): row is MentorDecisionAuditLike =>
        Boolean(row) &&
        typeof row === "object" &&
        typeof (row as MentorDecisionAuditLike).at === "number" &&
        Array.isArray((row as MentorDecisionAuditLike).trail),
    );
  } catch {
    return [];
  }
}
