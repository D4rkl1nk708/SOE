/**
 * A/B interno do SOE (v6.9.15).
 *
 * Não existe estudo de "gabarito em bloco × imediato" em concurso público
 * brasileiro. Em vez de importar a conclusão de outro contexto, o app mede a
 * própria política: cada aluno cai numa variante determinística, cada tentativa
 * carrega `{ key, variant, override }` e o relatório se recusa a concluir com
 * amostra pequena ("amostra insuficiente (n=X)").
 *
 * Puro, sem I/O: o servidor e o modo offline (APK) usam esta mesma conta.
 */
import type { FeedbackMode } from "./feedbackMode";

export const EXPERIMENT_KEY = "feedback-block-vs-immediate";
export const EXPERIMENT_NAME = "Gabarito em bloco × imediato";
/** Abaixo disso a comparação não vale: a variância engole o efeito. */
export const EXPERIMENT_MIN_SAMPLE = 20;
/** Retenção é medida em questão NOVA, uma semana depois do bloco. */
export const EXPERIMENT_RETENTION_DAYS = 7;

export const EXPERIMENT_VARIANT_LABELS: Record<ExperimentVariant, string> = {
  A: "Gabarito em bloco",
  B: "Gabarito imediato",
};

export type ExperimentVariant = "A" | "B";

/** FNV-1a 32 bits: estável entre chamadas, plataformas e versões do app. */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Variante do aluno num experimento. Determinístico: a mesma pessoa no mesmo
 * experimento cai sempre na mesma variante — sem sorteio que muda a cada
 * abertura, senão não existe medição.
 */
export function assignVariant(
  userId: string | number | null | undefined,
  key: string = EXPERIMENT_KEY,
): ExperimentVariant {
  const seed = `${String(userId ?? "anon")}:${String(key || "")}`;
  return hashString(seed) % 2 === 0 ? "A" : "B";
}

/** A variante decide só o PADRÃO; o aluno pode trocar. */
export function variantDefaultFeedbackMode(
  variant: ExperimentVariant,
): FeedbackMode {
  return variant === "A" ? "block" : "immediate";
}

export interface ExperimentRecordLike {
  /** Nome do experimento (registros de outros experimentos são ignorados). */
  key?: string;
  variant?: string;
  override?: boolean;
  correct?: boolean;
  /** Questão nunca vista antes desta tentativa (sinal de retenção). */
  fresh?: boolean;
  /** Carimbo ISO da tentativa. */
  at?: string;
  createdAt?: string;
}

export interface ExperimentVariantSummary {
  variant: ExperimentVariant;
  label: string;
  n: number;
  correct: number;
  /** % de acerto no bloco (0–100). */
  accuracy: number;
  /** Tentativas em questão nova após o bloco (n) e acerto entre elas. */
  retentionN: number;
  retentionAccuracy: number;
  /** Quantas vezes o aluno trocou a política que a variante propôs. */
  overrides: number;
  overrideRate: number;
}

export interface ExperimentSummary {
  key: string;
  name: string;
  variants: ExperimentVariantSummary[];
  n: number;
  /** Menor amostra entre as variantes: é ela que limita a conclusão. */
  minN: number;
  minSample: number;
  retentionDays: number;
  /** Amostra pequena em QUALQUER variante impede a comparação. */
  insufficient: boolean;
  message: string;
}

function roundPct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}

function stampOf(record: ExperimentRecordLike): number {
  const raw = record.at ?? record.createdAt ?? "";
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function summarizeVariant(
  variant: ExperimentVariant,
  records: ExperimentRecordLike[],
  retentionDays: number,
): ExperimentVariantSummary {
  const n = records.length;
  const correct = records.filter((record) => record.correct === true).length;
  const overrides = records.filter((record) => record.override === true).length;

  const times = records.map(stampOf).filter((time) => Number.isFinite(time));
  const firstAt = times.length > 0 ? Math.min(...times) : Number.NaN;
  // Retenção: acerto em questão NOVA, pelo menos `retentionDays` depois do
  // primeiro registro da variante (o bloco de origem).
  const retention = records.filter((record) => {
    if (record.fresh !== true) return false;
    const time = stampOf(record);
    if (!Number.isFinite(time) || !Number.isFinite(firstAt)) return false;
    return time - firstAt >= retentionDays * 86_400_000;
  });
  const retentionCorrect = retention.filter(
    (record) => record.correct === true,
  ).length;

  return {
    variant,
    label: EXPERIMENT_VARIANT_LABELS[variant],
    n,
    correct,
    accuracy: roundPct(correct, n),
    retentionN: retention.length,
    retentionAccuracy: roundPct(retentionCorrect, retention.length),
    overrides,
    overrideRate: roundPct(overrides, n),
  };
}

/**
 * Resume as tentativas de um experimento. `insufficient` usa a MENOR amostra:
 * comparar 40 contra 6 é pior que não comparar — a variante pequena é só ruído,
 * e o texto mostra o n que limita.
 */
export function summarizeExperiment(
  records: ExperimentRecordLike[],
  options: {
    key?: string;
    minSample?: number;
    retentionDays?: number;
  } = {},
): ExperimentSummary {
  const key = options.key ?? EXPERIMENT_KEY;
  const minSample = Math.max(
    1,
    Math.floor(options.minSample ?? EXPERIMENT_MIN_SAMPLE),
  );
  const retentionDays = Math.max(
    1,
    Math.floor(options.retentionDays ?? EXPERIMENT_RETENTION_DAYS),
  );

  const valid = (Array.isArray(records) ? records : []).filter(
    (record) =>
      record &&
      (record.key === undefined || record.key === key) &&
      (record.variant === "A" || record.variant === "B") &&
      typeof record.correct === "boolean",
  );

  const variants: ExperimentVariantSummary[] = (["A", "B"] as const).map(
    (variant) =>
      summarizeVariant(
        variant,
        valid.filter((record) => record.variant === variant),
        retentionDays,
      ),
  );

  const n = variants.reduce((sum, item) => sum + item.n, 0);
  const minN = Math.min(...variants.map((item) => item.n));
  const insufficient = minN < minSample;

  const [a, b] = variants;
  let message: string;
  if (insufficient) {
    message = `amostra insuficiente (n=${minN}) — o app só compara com ${minSample} tentativas em cada variante.`;
  } else if (a.retentionN === 0 || b.retentionN === 0) {
    message =
      "Amostra suficiente no bloco; ainda sem questão nova depois de 7 dias para medir retenção.";
  } else {
    const leader =
      a.retentionAccuracy === b.retentionAccuracy
        ? "empate"
        : a.retentionAccuracy > b.retentionAccuracy
          ? a.label
          : b.label;
    message =
      leader === "empate"
        ? `Retenção em questão nova empatada: ${a.retentionAccuracy}% nas duas (n=${a.retentionN}/${b.retentionN}).`
        : `Retenção em questão nova: ${leader} leva vantagem (${a.retentionAccuracy}% × ${b.retentionAccuracy}%, n=${a.retentionN}/${b.retentionN}).`;
  }

  return {
    key,
    name: EXPERIMENT_NAME,
    variants,
    n,
    minN,
    minSample,
    retentionDays,
    insufficient,
    message,
  };
}

/**
 * Experimentos n=1 opt-in (E1–E6 da leva científica).
 *
 * Regra que manda aqui: nada randomiza o comportamento do aluno sem ele
 * ligar. Todo experimento nasce desligado, o aluno liga/desliga no painel, e
 * desligado significa comportamento idêntico ao de hoje — a função de decisão
 * devolve `participates: false` e nenhum braço. Prazo crítico nunca entra em
 * shadow. Isto é registro/configuração e a conta de decisão; quem consome
 * (motor proativo, tutor) só age quando o aluno ligou.
 */
export type MentorExperimentId =
  | "enviar_vs_shadow"
  | "cooldown_baixa_urgencia"
  | "janela_fixa_vs_ocioso"
  | "dica_escalonada_vs_direta"
  | "gamificacao_dominio"
  | "formato_conteudo";

export interface MentorExperimentSpec {
  id: MentorExperimentId;
  code: string;
  name: string;
  /** O que muda entre os braços, em linguagem do aluno. */
  description: string;
  primaryMetric: string;
  arms: { controle: string; tratamento: string };
}

export const MENTOR_N1_EXPERIMENTS: MentorExperimentSpec[] = [
  {
    id: "enviar_vs_shadow",
    code: "E1",
    name: "Enviar × shadow mode",
    description:
      "Em dias elegíveis de recado não urgente, parte das oportunidades é só registrada (shadow) em vez de enviada, para medir se o recado causa o estudo.",
    primaryMetric: "sessão iniciada em 60min e concluída em 24h",
    arms: { controle: "shadow (não envia)", tratamento: "envia o recado" },
  },
  {
    id: "cooldown_baixa_urgencia",
    code: "E2",
    name: "Cooldown de 24h × 72h",
    description:
      "Alterna o intervalo mínimo entre recados do mesmo assunto de baixa urgência.",
    primaryMetric: "ação, descarte e opt-out por intenção",
    arms: { controle: "cooldown de 72h", tratamento: "cooldown de 24h" },
  },
  {
    id: "janela_fixa_vs_ocioso",
    code: "E3",
    name: "Janela fixa × momento ocioso",
    description:
      "Microações de até 10 minutos chegam na janela escolhida ou num momento ocioso detectado com sinais consentidos.",
    primaryMetric: "conclusão da microação",
    arms: { controle: "janela fixa escolhida", tratamento: "momento ocioso" },
  },
  {
    id: "dica_escalonada_vs_direta",
    code: "E4",
    name: "Dica escalonada × explicação direta",
    description:
      "Após um erro, alterna entre dica graduada e explicação direta, medindo a questão seguinte sem ajuda.",
    primaryMetric: "acerto isomórfico sem ajuda",
    arms: { controle: "explicação direta", tratamento: "dica escalonada" },
  },
  {
    id: "gamificacao_dominio",
    code: "E5",
    name: "Gamificação por domínio × sem gamificação",
    description:
      "Pontos atrelados a domínio sem ajuda em alguns períodos, nenhum ponto em outros.",
    primaryMetric: "retenção em 30 dias (não clique)",
    arms: { controle: "sem gamificação", tratamento: "pontos por domínio" },
  },
  {
    id: "formato_conteudo",
    code: "E6",
    name: "Formato do recado",
    description:
      "Mantém a intenção e rotaciona o formato: tarefa concreta, saliência curta ou progresso.",
    primaryMetric: "ação em 24h",
    arms: {
      controle: "tarefa concreta",
      tratamento: "saliência curta ou progresso",
    },
  },
];

export interface MentorExperimentConfig {
  experimentId: MentorExperimentId;
  enabled: boolean;
  /** ISO de quando o aluno ligou pela última vez. */
  enrolledAt?: string | null;
  /** ISO de quando desligou (histórico preservado, nada é apagado). */
  disabledAt?: string | null;
}

const EXPERIMENT_IDS = new Set<string>(
  MENTOR_N1_EXPERIMENTS.map((spec) => spec.id),
);

/** Configuração válida ou lista vazia; ausente = tudo desligado. */
export function sanitizeMentorExperimentConfigs(
  value: unknown,
): MentorExperimentConfig[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<MentorExperimentId, MentorExperimentConfig>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row.experimentId !== "string" ||
      !EXPERIMENT_IDS.has(row.experimentId)
    ) {
      continue;
    }
    const id = row.experimentId as MentorExperimentId;
    byId.set(id, {
      experimentId: id,
      enabled: row.enabled === true,
      enrolledAt:
        typeof row.enrolledAt === "string" &&
        Number.isFinite(Date.parse(row.enrolledAt))
          ? row.enrolledAt
          : null,
      disabledAt:
        typeof row.disabledAt === "string" &&
        Number.isFinite(Date.parse(row.disabledAt))
          ? row.disabledAt
          : null,
    });
  }
  return [...byId.values()];
}

/** Liga/desliga um experimento preservando os demais e o histórico. */
export function setMentorExperimentEnabled(
  configs: MentorExperimentConfig[] | null | undefined,
  experimentId: MentorExperimentId,
  enabled: boolean,
  now: number = Date.now(),
): MentorExperimentConfig[] {
  const current = sanitizeMentorExperimentConfigs(configs ?? []);
  const at = new Date(now).toISOString();
  const existing = current.find((row) => row.experimentId === experimentId);
  const next: MentorExperimentConfig = {
    experimentId,
    enabled,
    enrolledAt: enabled ? at : (existing?.enrolledAt ?? null),
    disabledAt: enabled ? null : at,
  };
  return [...current.filter((row) => row.experimentId !== experimentId), next];
}

export function mentorExperimentEnabled(
  configs: MentorExperimentConfig[] | null | undefined,
  experimentId: MentorExperimentId,
): boolean {
  return sanitizeMentorExperimentConfigs(configs ?? []).some(
    (row) => row.experimentId === experimentId && row.enabled,
  );
}

export type MentorExperimentArm = "controle" | "tratamento";

export interface MentorExperimentDecision {
  participates: boolean;
  arm: MentorExperimentArm | null;
  reason:
    | "desligado_pelo_aluno"
    | "prazo_critico_fora_do_experimento"
    | "nao_elegivel"
    | "sorteio_do_ponto_de_decisao";
}

/**
 * Braço de um ponto de decisão. Só sorteia (determinístico pela chave do
 * ponto, para reprocessar não trocar o braço) quando o aluno ligou o
 * experimento, o ponto é elegível e não é prazo crítico. Fora disso não
 * participa e o comportamento é o padrão de sempre.
 */
export function mentorExperimentDecision(
  configs: MentorExperimentConfig[] | null | undefined,
  experimentId: MentorExperimentId,
  context: {
    /** Identidade estável do ponto de decisão (intent|sujeito|dia). */
    decisionKey: string;
    eligible: boolean;
    critical?: boolean;
  },
): MentorExperimentDecision {
  if (!mentorExperimentEnabled(configs, experimentId)) {
    return {
      participates: false,
      arm: null,
      reason: "desligado_pelo_aluno",
    };
  }
  if (context.critical) {
    return {
      participates: false,
      arm: null,
      reason: "prazo_critico_fora_do_experimento",
    };
  }
  if (!context.eligible) {
    return { participates: false, arm: null, reason: "nao_elegivel" };
  }
  const arm =
    hashString(`${experimentId}:${context.decisionKey}`) % 2 === 0
      ? "controle"
      : "tratamento";
  return { participates: true, arm, reason: "sorteio_do_ponto_de_decisao" };
}

/** Desfecho registrado de um ponto de decisão que participou. */
export interface MentorExperimentOutcome {
  experimentId: MentorExperimentId;
  arm: MentorExperimentArm;
  at: string;
  acted60?: boolean;
  completed24?: boolean;
  dismissed?: boolean;
}

export interface MentorExperimentArmSummary {
  arm: MentorExperimentArm;
  label: string;
  n: number;
  acted60Rate: number;
  completed24Rate: number;
  dismissedRate: number;
}

export interface MentorExperimentSummary {
  experimentId: MentorExperimentId;
  code: string;
  name: string;
  primaryMetric: string;
  enabled: boolean;
  arms: MentorExperimentArmSummary[];
  /** Menor n entre os braços: é ele que limita qualquer leitura. */
  minN: number;
  insufficient: boolean;
}

/** Resume os desfechos de um experimento sem concluir com amostra pequena. */
export function summarizeMentorExperiment(
  configs: MentorExperimentConfig[] | null | undefined,
  experimentId: MentorExperimentId,
  outcomes: MentorExperimentOutcome[] | null | undefined,
  minSample: number = EXPERIMENT_MIN_SAMPLE,
): MentorExperimentSummary {
  const spec = MENTOR_N1_EXPERIMENTS.find((row) => row.id === experimentId)!;
  const rows = (outcomes ?? []).filter(
    (row) =>
      row &&
      row.experimentId === experimentId &&
      (row.arm === "controle" || row.arm === "tratamento"),
  );
  const arms = (["controle", "tratamento"] as const).map((arm) => {
    const armRows = rows.filter((row) => row.arm === arm);
    const rate = (pick: (row: MentorExperimentOutcome) => boolean) =>
      armRows.length > 0 ? armRows.filter(pick).length / armRows.length : 0;
    return {
      arm,
      label: spec.arms[arm],
      n: armRows.length,
      acted60Rate: rate((row) => row.acted60 === true),
      completed24Rate: rate((row) => row.completed24 === true),
      dismissedRate: rate((row) => row.dismissed === true),
    };
  });
  const minN = Math.min(...arms.map((row) => row.n));
  return {
    experimentId,
    code: spec.code,
    name: spec.name,
    primaryMetric: spec.primaryMetric,
    enabled: mentorExperimentEnabled(configs, experimentId),
    arms,
    minN,
    insufficient: minN < Math.max(1, Math.floor(minSample)),
  };
}
