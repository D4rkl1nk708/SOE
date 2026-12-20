/**
 * Trilha de "medir a seguir" (P1).
 *
 * Quando o motor descarta um achado, a razão do descarte deixa de morrer na
 * memória do ciclo. O descarte é uma demanda de medição, e são duas listas com
 * causas e consertos diferentes:
 *
 * - `sem_fato`: o campo não existe ou não tem dado -> falta MEDIÇÃO;
 * - `sem_acao`: o dado existe, mas falta ação pronta -> falta CONSTRUTOR.
 *
 * É auditoria silenciosa: nunca vira tela, card ou mensagem para o aluno, e não
 * muda nenhuma decisão do veredito. Só acrescenta o motivo do descarte.
 */
import type {
  MentorActionKind,
  MentorCatalogCandidate,
  MentorSignalSpec,
} from "./mentorCatalog";
import type { MentorCandidateSubject, MentorTurnRecord } from "./types";
import { localDayISO } from "./localDay";

export type MentorMeasureList = "sem_fato" | "sem_acao";

/** Uma linha mínima de descarte: sem texto de aluno, sem transcrito. */
export interface MentorMeasureDemand {
  list: MentorMeasureList;
  signalId: string;
  family: string;
  /** Leitura entre colunas; entra na chave de deduplicação. */
  relation?: string | null;
  /** Matéria(s) envolvidas: `topic:3+discipline:1` ou `scope:student`. */
  subjectKey: string;
  subjectName?: string | null;
  /** Campo que faltou medir (sem_fato) ou construtor que faltou (sem_acao). */
  missingField: string;
  /** Frase curta do que o aluno ganharia, derivada da ação do sinal. */
  benefit: string;
  /** Dia local em que a intenção apareceu (YYYY-MM-DD). */
  day: string;
}

/** Item agregado: o mesmo buraco pedido em vários dias é uma linha só. */
export interface MentorMeasureItem {
  list: MentorMeasureList;
  key: string;
  signalId: string;
  family: string;
  relation: string | null;
  subjectKey: string;
  subjectName: string | null;
  missingField: string;
  benefit: string;
  days: string[];
  /** O critério de ordem: dias distintos, nunca contagem bruta. */
  distinctDays: number;
}

export interface MentorMeasureTrail {
  sem_fato: MentorMeasureItem[];
  sem_acao: MentorMeasureItem[];
}

const FIELD_BENEFIT: Record<MentorActionKind, string> = {
  revisao: "avisar sobre revisão vencida com número medido",
  questoes: "puxar treino dos erros repetidos com número medido",
  bloco: "montar bloco de estudo para o assunto parado",
};

const ACTION_BENEFIT: Record<MentorActionKind, string> = {
  revisao: "a revisão vencida chegar na hora certa",
  questoes: "o erro repetido virar treino de questões",
  bloco: "o assunto parado virar bloco de estudo guiado",
};

/** Frase curta e determinística: o ganho vem da ação que o sinal já declara. */
export function measureBenefit(
  list: MentorMeasureList,
  action: MentorActionKind,
): string {
  return list === "sem_fato"
    ? `Com o campo medido, dá para ${FIELD_BENEFIT[action]}.`
    : `O dado existe; falta o construtor que faz ${ACTION_BENEFIT[action]}.`;
}

/** Identidade da matéria para deduplicar: sem atributo, só sujeito. */
export function measureSubject(subjects?: MentorCandidateSubject[] | null): {
  key: string;
  name: string | null;
} {
  const rows = [...(subjects ?? [])].sort((a, b) =>
    `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
  );
  if (rows.length === 0) return { key: "student", name: null };
  const names = rows
    .map((subject) => subject.name?.trim())
    .filter((name): name is string => Boolean(name));
  return {
    key: rows.map((subject) => `${subject.kind}:${subject.id}`).join("+"),
    name: names.length > 0 ? names.join(" / ") : null,
  };
}

/** Pulo do catálogo por necessidade de campo: não há sujeito ainda, só escopo. */
export function catalogSkipDemand(
  spec: MentorSignalSpec,
  missingField: string,
  day: string,
): MentorMeasureDemand {
  return {
    list: "sem_fato",
    signalId: spec.id,
    family: spec.family,
    relation: null,
    subjectKey: `scope:${spec.scope}`,
    subjectName: null,
    missingField,
    benefit: measureBenefit("sem_fato", spec.action),
    day,
  };
}

/** Rejeição `sem_fato`/`sem_acao` do veredito, com `factKeys` já calculado. */
export function rejectionDemand(
  candidate: MentorCatalogCandidate,
  list: MentorMeasureList,
  day: string,
): MentorMeasureDemand {
  const subject = measureSubject(candidate.subjects);
  return {
    list,
    signalId: candidate.signalId,
    family: candidate.family,
    relation: candidate.relation ?? null,
    subjectKey: subject.key,
    subjectName: subject.name,
    missingField:
      list === "sem_fato" ? candidate.attribute : `acao:${candidate.action}`,
    benefit: measureBenefit(list, candidate.action),
    day,
  };
}

/**
 * O catálogo descartou o achado por não haver ação pronta. O candidato continua
 * fora; só o motivo passa a ficar gravado, com o mesmo `missingField` que o
 * veredito usaria (`acao:<tipo>`) e a matéria do item descartado.
 */
export function catalogMissingActionDemand(
  spec: MentorSignalSpec,
  subjects: MentorCandidateSubject[] | undefined,
  day: string,
): MentorMeasureDemand {
  const subject = measureSubject(subjects);
  return {
    list: "sem_acao",
    signalId: spec.id,
    family: spec.family,
    relation: null,
    subjectKey: subject.key,
    subjectName: subject.name,
    missingField: `acao:${spec.action}`,
    benefit: measureBenefit("sem_acao", spec.action),
    day,
  };
}

/** Chave de deduplicação: relação, matéria e campo que faltou. */
export function measureKey(demand: MentorMeasureDemand): string {
  return [
    demand.list,
    demand.relation ?? "",
    demand.subjectKey,
    demand.missingField,
  ].join("|");
}

/** Um ciclo pode repetir o mesmo buraco em vários candidatos: grava uma vez. */
export function dedupeMeasureDemands(
  demands: MentorMeasureDemand[],
): MentorMeasureDemand[] {
  const seen = new Map<string, MentorMeasureDemand>();
  for (const demand of demands) {
    const key = measureKey(demand);
    if (!seen.has(key)) seen.set(key, demand);
  }
  return [...seen.values()];
}

/**
 * Lê a trilha dos turnos gravados e devolve as duas listas ordenadas.
 *
 * Ordem: mais dias distintos primeiro. Empate desempata por `signalId` e pela
 * chave, para a leitura ser a mesma em qualquer máquina.
 */
export function rankMentorMeasureDemands(
  records: Array<Pick<MentorTurnRecord, "measurements">>,
): MentorMeasureTrail {
  const groups = new Map<
    string,
    { demand: MentorMeasureDemand; days: Set<string> }
  >();
  for (const record of records) {
    for (const demand of record.measurements ?? []) {
      const key = measureKey(demand);
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { demand, days: new Set([demand.day]) });
        continue;
      }
      group.days.add(demand.day);
      // Representante determinístico: o menor sinal manda na família e na frase.
      if (demand.signalId.localeCompare(group.demand.signalId) < 0) {
        group.demand = demand;
      }
    }
  }
  const items: MentorMeasureItem[] = [...groups.entries()].map(
    ([key, { demand, days }]) => ({
      list: demand.list,
      key,
      signalId: demand.signalId,
      family: demand.family,
      relation: demand.relation ?? null,
      subjectKey: demand.subjectKey,
      subjectName: demand.subjectName ?? null,
      missingField: demand.missingField,
      benefit: demand.benefit,
      days: [...days].sort(),
      distinctDays: days.size,
    }),
  );
  items.sort(
    (a, b) =>
      b.distinctDays - a.distinctDays ||
      a.signalId.localeCompare(b.signalId) ||
      a.key.localeCompare(b.key),
  );
  return {
    sem_fato: items.filter((item) => item.list === "sem_fato"),
    sem_acao: items.filter((item) => item.list === "sem_acao"),
  };
}

/** Dia local do ciclo, para o registro não depender do relógio do teste. */
export function measureDay(now: number): string {
  return localDayISO(new Date(now));
}

/**
 * Shadow mode (E1/E7): oportunidade elegível que NÃO foi enviada.
 *
 * Registrar o que poderia ter sido enviado — sem enviar — é o que permite
 * comparar "enviou e estudou" com "não enviou e estudou mesmo assim". Sem
 * esse contrafactual, o painel só aprende a enviar cada vez mais. O registro
 * é barato (intent, instante, motivo de não envio), não muda nenhuma decisão
 * de envio e fica consultável no painel de eficácia.
 */
export type MentorShadowReason =
  | "teto_diario"
  | "cooldown"
  | "silencio"
  | "pontuacao_baixa"
  | "experimento_shadow"
  | "pausado"
  | "expirado_sem_envio"
  | "outro";

export const MENTOR_SHADOW_REASON_LABELS: Record<MentorShadowReason, string> = {
  teto_diario: "teto do dia já atingido",
  cooldown: "cooldown do assunto",
  silencio: "janela de silêncio",
  pontuacao_baixa: "relevância abaixo do corte",
  experimento_shadow: "experimento em shadow (opt-in)",
  pausado: "Mentor pausado pelo aluno",
  expirado_sem_envio: "expirou sem ser enviado",
  outro: "outro motivo registrado",
};

/** Teto do registro em settings: shadow é medição, não arquivo morto. */
export const MENTOR_SHADOW_MAX_RECORDS = 500;
/** Registros mais velhos que isso saem na próxima escrita. */
export const MENTOR_SHADOW_RETENTION_DAYS = 180;

export interface MentorShadowOpportunity {
  /** Dedupe: intent|sujeito|dia local (ou chave do registro de origem). */
  key: string;
  intent: string;
  /** ISO do instante em que era elegível e não foi enviado. */
  at: string;
  reason: MentorShadowReason;
  /** Motivo cru do motor, quando existe (auditoria, nunca texto de aluno). */
  reasonDetail?: string | null;
  subjectKey?: string | null;
}

const SHADOW_REASONS = new Set<string>(
  Object.keys(MENTOR_SHADOW_REASON_LABELS),
);

/** Classifica o motivo cru do motor sem inventar: desconhecido vira "outro". */
export function mentorShadowReason(
  raw: string | null | undefined,
): MentorShadowReason {
  const value = String(raw ?? "").toLowerCase();
  if (!value) return "outro";
  if (SHADOW_REASONS.has(value)) return value as MentorShadowReason;
  if (/cooldown|novidade/.test(value)) return "cooldown";
  if (/teto|cap|limite_diario|maximo/.test(value)) return "teto_diario";
  if (/silencio|quiet|noite|madrugada/.test(value)) return "silencio";
  if (/pausa|paused/.test(value)) return "pausado";
  if (/shadow|experimento/.test(value)) return "experimento_shadow";
  if (/expir|moot|vencid/.test(value)) return "expirado_sem_envio";
  if (/score|pontu|relevan|fraco|baixo/.test(value)) return "pontuacao_baixa";
  return "outro";
}

function sanitizeShadowRow(value: unknown): MentorShadowOpportunity | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const intent = typeof row.intent === "string" ? row.intent.trim() : "";
  const atMs = Date.parse(String(row.at ?? ""));
  if (!intent || !Number.isFinite(atMs)) return null;
  const at = new Date(atMs).toISOString();
  const subjectKey =
    typeof row.subjectKey === "string" && row.subjectKey.trim()
      ? row.subjectKey.trim()
      : null;
  const key =
    typeof row.key === "string" && row.key.trim()
      ? row.key.trim()
      : `${intent}|${subjectKey ?? "student"}|${localDayISO(new Date(atMs))}`;
  return {
    key,
    intent,
    at,
    reason: mentorShadowReason(
      typeof row.reason === "string" ? row.reason : null,
    ),
    reasonDetail:
      typeof row.reasonDetail === "string" && row.reasonDetail.trim()
        ? row.reasonDetail.trim().slice(0, 80)
        : null,
    subjectKey,
  };
}

/** Lê o registro vindo de settings/import sem confiar no formato. */
export function sanitizeMentorShadowOpportunities(
  value: unknown,
): MentorShadowOpportunity[] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, MentorShadowOpportunity>();
  for (const item of value) {
    const row = sanitizeShadowRow(item);
    if (row && !byKey.has(row.key)) byKey.set(row.key, row);
  }
  return [...byKey.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-MENTOR_SHADOW_MAX_RECORDS);
}

/**
 * Acrescenta uma oportunidade shadow sem duplicar o mesmo intent/sujeito/dia
 * e podando o que passou da retenção. Puro: quem chama grava em settings.
 * Não envia nada e não altera decisão nenhuma — só registra.
 */
export function recordMentorShadowOpportunity(
  current: MentorShadowOpportunity[] | null | undefined,
  entry: {
    intent: string;
    at?: number | string;
    reason: MentorShadowReason | string;
    reasonDetail?: string | null;
    subjectKey?: string | null;
    key?: string | null;
  },
  now: number = Date.now(),
): MentorShadowOpportunity[] {
  const atMs =
    entry.at == null
      ? now
      : typeof entry.at === "number"
        ? entry.at
        : Date.parse(entry.at);
  const row = sanitizeShadowRow({
    ...entry,
    at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : "",
  });
  const existing = sanitizeMentorShadowOpportunities(current ?? []);
  const cutoff = now - MENTOR_SHADOW_RETENTION_DAYS * 86_400_000;
  const kept = existing.filter((item) => Date.parse(item.at) >= cutoff);
  if (!row || kept.some((item) => item.key === row.key)) return kept;
  return [...kept, row]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-MENTOR_SHADOW_MAX_RECORDS);
}

/** Registro de oportunidade já existente (motor), na forma mínima consumida. */
export interface MentorOpportunityShadowSource {
  key?: string | null;
  kind?: string | null;
  signalId?: string | null;
  state?: string | null;
  createdAt?: string | null;
  offeredAt?: string | null;
  messageId?: number | null;
  decision?: { action?: string | null; reason?: string | null } | null;
  pushDecision?: { action?: string | null; reason?: string | null } | null;
}

/**
 * Deriva shadow do que o motor já gravou: decisão "skip" ou item que expirou
 * / ficou preparado sem nunca ser oferecido. Item oferecido/enviado não é
 * shadow. Assim o painel enxerga contrafactual sem exigir escrita nova do
 * motor; quando o motor passar a gravar shadow explicitamente, os dois
 * registros se fundem pela chave.
 */
export function shadowOpportunitiesFromRecords(
  records: MentorOpportunityShadowSource[] | null | undefined,
): MentorShadowOpportunity[] {
  const rows: MentorShadowOpportunity[] = [];
  for (const record of records ?? []) {
    if (!record) continue;
    const skip =
      record.decision?.action === "skip"
        ? record.decision
        : record.pushDecision?.action === "skip"
          ? record.pushDecision
          : null;
    const neverOffered =
      !record.offeredAt &&
      record.messageId == null &&
      (record.state === "prepared" ||
        record.state === "expired" ||
        record.state === "moot");
    if (!skip && !neverOffered) continue;
    const intent = record.signalId || record.kind || "sem_intent";
    const at = record.createdAt ?? "";
    const row = sanitizeShadowRow({
      key: record.key ? `opp:${record.key}` : null,
      intent,
      at,
      reason: skip ? mentorShadowReason(skip.reason) : "expirado_sem_envio",
      reasonDetail: skip?.reason ?? record.state ?? null,
    });
    if (row) rows.push(row);
  }
  return sanitizeMentorShadowOpportunities(rows);
}

export interface MentorShadowSummary {
  total: number;
  byIntent: Array<{ key: string; total: number }>;
  byReason: Array<{ key: MentorShadowReason; label: string; total: number }>;
  /** Estudou em até 60min mesmo sem recado: linha de base do contrafactual. */
  studied60: number;
  studied60Rate: number;
  studied24: number;
  studied24Rate: number;
}

/** Resume o shadow na janela e cruza com estudo posterior (sem envio). */
export function summarizeMentorShadow(
  records: MentorShadowOpportunity[] | null | undefined,
  input: {
    now?: number;
    windowDays?: number;
    studyAt?: Array<number | string | null | undefined>;
  } = {},
): MentorShadowSummary {
  const now = input.now ?? Date.now();
  const windowDays = input.windowDays ?? 30;
  const cutoff = now - windowDays * 86_400_000;
  const rows = sanitizeMentorShadowOpportunities(records ?? []).filter(
    (row) => {
      const at = Date.parse(row.at);
      return at >= cutoff && at <= now;
    },
  );
  const studyTimes = (input.studyAt ?? [])
    .map((value) =>
      typeof value === "number" ? value : Date.parse(String(value ?? "")),
    )
    .filter((at) => Number.isFinite(at))
    .sort((a, b) => a - b);
  const studiedWithin = (from: number, windowMs: number): boolean => {
    let low = 0;
    let high = studyTimes.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (studyTimes[middle] <= from) low = middle + 1;
      else high = middle;
    }
    const first = studyTimes[low];
    return first != null && first - from <= windowMs;
  };

  const intentCounts = new Map<string, number>();
  const reasonCounts = new Map<MentorShadowReason, number>();
  let studied60 = 0;
  let studied24 = 0;
  for (const row of rows) {
    intentCounts.set(row.intent, (intentCounts.get(row.intent) ?? 0) + 1);
    reasonCounts.set(row.reason, (reasonCounts.get(row.reason) ?? 0) + 1);
    const at = Date.parse(row.at);
    if (studiedWithin(at, 60 * 60 * 1000)) studied60 += 1;
    if (studiedWithin(at, 24 * 60 * 60 * 1000)) studied24 += 1;
  }
  const total = rows.length;
  return {
    total,
    byIntent: [...intentCounts.entries()]
      .map(([key, count]) => ({ key, total: count }))
      .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key)),
    byReason: [...reasonCounts.entries()]
      .map(([key, count]) => ({
        key,
        label: MENTOR_SHADOW_REASON_LABELS[key],
        total: count,
      }))
      .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key)),
    studied60,
    studied60Rate: total > 0 ? studied60 / total : 0,
    studied24,
    studied24Rate: total > 0 ? studied24 / total : 0,
  };
}
