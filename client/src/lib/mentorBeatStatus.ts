/**
 * Estado persistente e diagnosticável da ignição proativa do Mentor.
 *
 * Antes, qualquer trava (sem chave, sem permissão, IA fora, fila nativa não
 * confirmada) virava o mesmo silêncio. Este registro guarda no aparelho a
 * última tentativa, o motivo do silêncio e a fila que o Android confirmou.
 * Nunca guarda a chave de IA — só se ela existe.
 */
export const MENTOR_BEAT_CYCLE_KEY = "soe_mentor_beat_cycle";
export const MENTOR_BEAT_STATUS_KEY = "soe_mentor_beat_status_v1";
export const MENTOR_BEAT_STATUS_EVENT = "soe:mentor-beat-status";
export const MENTOR_BEAT_RERUN_EVENT = "soe:mentor-beat-rerun";

export type MentorBeatState =
  | "idle"
  | "running"
  | "ok"
  | "blocked"
  | "skipped"
  | "partial"
  | "error"
  | "paused";

export interface MentorBeatQueueItem {
  id: number;
  messageId: number;
  at: number;
  title: string;
  body: string;
  kind?: string;
  /** Rota interna da ação do recado (v2), já validada; toque abre ela. */
  route?: string | null;
  /** Epoch ms em que o recado vence (disparo + 6h); vencido não notifica. */
  validUntil?: number | null;
  /** Intenção do sinal (v2), para o feedback de abertura. */
  intent?: string | null;
  /** Fingerprint estável do fato (intent|assunto|faixa), para novidade. */
  fingerprint?: string | null;
}

export interface MentorBeatSlotResult {
  outcome: "generated" | "skipped" | "failed";
  at: number;
  intent?: string;
  reason?: string;
  notificationId?: number;
}

/** Decisão registrada para o status: ação e motivo legíveis, sem código cru. */
export interface MentorBeatDecisionRecord {
  at: number;
  action: string;
  reason: string | null;
  intent?: string | null;
  /** Só true quando a entrega aconteceu de fato neste aparelho. */
  delivered?: boolean;
}

export interface MentorBeatStatus {
  version: 1;
  state: MentorBeatState;
  reason: string | null;
  detail: string | null;
  trigger: string | null;
  cycleKey: string | null;
  cycleComplete: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  updatedAt: number;
  keyPresent: boolean;
  canNotify: boolean | null;
  canScheduleExact: boolean | null;
  pausedUntil: string | null;
  scheduledCount: number;
  nextAt: number | null;
  /** Fila nativa de follow-ups pedidos no chat (separada da proativa). */
  followUpCount: number;
  followUpNextAt: number | null;
  generated: number;
  skipped: number;
  failed: number;
  skipReasons: Record<string, number>;
  slotResults: Record<string, MentorBeatSlotResult>;
  queue: MentorBeatQueueItem[];
  /** Limite diário explícito do aluno; null = sem limite. */
  dailyCap: number | null;
  /** Quando o snapshot enviado ao worker foi gerado; idade visível no status. */
  snapshotUpdatedAt: number | null;
  /** Últimas decisões (mais nova por último), com motivo traduzível. */
  decisions: MentorBeatDecisionRecord[];
}

export interface MentorBeatStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function mentorBeatStorage(
  storage?: MentorBeatStorage | null,
): MentorBeatStorage | null {
  if (storage) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function emptyMentorBeatStatus(now = Date.now()): MentorBeatStatus {
  return {
    version: 1,
    state: "idle",
    reason: null,
    detail: null,
    trigger: null,
    cycleKey: null,
    cycleComplete: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    updatedAt: now,
    keyPresent: false,
    canNotify: null,
    canScheduleExact: null,
    pausedUntil: null,
    scheduledCount: 0,
    nextAt: null,
    followUpCount: 0,
    followUpNextAt: null,
    generated: 0,
    skipped: 0,
    failed: 0,
    skipReasons: {},
    slotResults: {},
    queue: [],
    dailyCap: null,
    snapshotUpdatedAt: null,
    decisions: [],
  };
}

export function readMentorBeatStatus(
  storage?: MentorBeatStorage | null,
): MentorBeatStatus | null {
  const store = mentorBeatStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(MENTOR_BEAT_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return { ...emptyMentorBeatStatus(), ...parsed, version: 1 };
  } catch {
    return null;
  }
}

export function writeMentorBeatStatus(
  status: MentorBeatStatus,
  storage?: MentorBeatStorage | null,
): MentorBeatStatus {
  const store = mentorBeatStorage(storage);
  const next = { ...status, updatedAt: Date.now() };
  try {
    store?.setItem(MENTOR_BEAT_STATUS_KEY, JSON.stringify(next));
  } catch {
    // Sem storage o status ainda volta para quem chamou; a tela lê o evento.
  }
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(MENTOR_BEAT_STATUS_EVENT, { detail: next }),
      );
    }
  } catch {}
  return next;
}

const REASON_LABELS: Record<string, string> = {
  sem_chave_ia: "Sem chave de IA salva",
  sem_permissao_notificacao: "Permissão de notificação não concedida",
  pausado_pelo_dono: "Mentor pausado pelo dono",
  sem_sinal_com_dado: "Nenhum sinal com dado para gerar recado",
  sem_dado_verificavel: "A IA não produziu recado verificável",
  sem_novidade: "Sem novidade desde o último recado",
  teto_atingido: "Limite diário que você definiu foi atingido",
  ja_agendado: "Já existe recado nesse horário",
  falha_geracao: "Falha ao gerar um ou mais recados",
  fila_nativa_nao_confirmada: "Android não confirmou toda a fila",
  falha_agendamento_nativo: "Falha ao agendar no Android",
  falha_limpar_futuro: "Falha ao limpar recados futuros obsoletos",
  fila_nativa_reparada: "Fila nativa reparada e confirmada",
  fila_ja_confirmada: "Fila nativa já estava confirmada",
  ciclo_concluido: "Ciclo concluído e fila confirmada",
  recado_anterior_preservado: "Recado anterior preservado",
  orcamento_esgotado: "Tempo da ignição esgotado; retoma na próxima tentativa",
  plano_indisponivel: "Plano do Mentor indisponível",
  motivo_morto: "O motivo do recado não existe mais nos dados atuais",
  motivo_vivo: "O motivo do recado continua nos dados atuais",
  sinal_mais_forte: "Um fato mais forte substituiu o recado planejado",
  fato_atualizado: "O fato mudou e o texto foi atualizado na entrega",
  sem_novidade_fato: "Esse fato já foi entregue recentemente",
  intervalo_minimo: "Espaçamento mínimo entre recados ainda não venceu",
  cooldown_intent: "Assunto em pausa porque recados dele foram ignorados",
  not_useful_now: "Dia da prova: recado comum não ajuda agora",
  fora_da_validade: "O recado venceu antes de ser entregue",
  mensagem_ausente: "A mensagem do recado não foi encontrada",
  pausado_ate: "Mentor pausado pelo dono",
  disjuntor: "Limite técnico de segurança de recados atingido",
  sem_fato: "Nenhum fato novo para recado",
  ausencia_declarada: "Ausência declarada pelo aluno",
  substituido_por_plano_novo: "Substituído por um plano mais novo",
  repetido_14d: "Texto parecido já foi entregue nos últimos dias",
  cliche: "Texto genérico demais para entregar",
  sem_ancora: "Texto sem dado concreto do aluno",
  promessa: "Texto prometia o que não dá para garantir",
  fato_colado: "Texto juntava fatos sem relação",
  duas_perguntas: "Texto tinha perguntas demais",
  muitos_numeros: "Texto tinha números demais",
  pergunta_em_relatorio: "Relatório não pode terminar em pergunta",
  total_sem_recorte: "Total grande sem o recorte do dia",
  vazio: "Texto vazio",
  desktop_sem_entrega:
    "No desktop a decisão foi registrada, mas nenhuma notificação foi entregue",
  sem_worker: "Sem worker neste aparelho: nada decide com o app encerrado",
  snapshot_velho: "Snapshot antigo demais para decidir com segurança",
  gerado: "Recado gerado e agendado",
  fora_da_janela: "Fora das janelas que você escolheu",
  janela_ja_usada: "Esta janela já teve o item principal",
  intencao_pausada: "Esse tipo de recado está pausado por você",
  menos_disso: "Você pediu menos desse tipo de recado",
  rotina_estabilizada:
    "Rotina estabilizada: lembrete espaçado para não criar dependência",
  expirado_suprimido: "Recado expirado suprimido, sem despejar a fila",
};

export function mentorBeatReasonLabel(reason: string | null | undefined) {
  if (!reason) return "—";
  return REASON_LABELS[reason] ?? reason.replaceAll("_", " ");
}

const STATE_LABELS: Record<MentorBeatState, string> = {
  idle: "aguardando",
  running: "executando",
  ok: "funcionando",
  blocked: "bloqueado",
  skipped: "calou com motivo",
  partial: "parcial",
  error: "erro",
  paused: "pausado",
};

export function mentorBeatStateLabel(state: string | null | undefined) {
  return STATE_LABELS[state as MentorBeatState] ?? "desconhecido";
}

const INTENT_LABELS: Record<string, string> = {
  revisao_vencida: "Revisão vencida",
  revisao_vencendo: "Revisão vencendo",
  sequencia_risco: "Sequência em risco",
  erro_recorrente: "Erro recorrente",
  erro_reteste: "Re-teste de erro",
  tempo_materia: "Tempo por matéria",
  dias_parado: "Dias parado",
  redacao: "Redação",
  simulado: "Simulado",
  discursiva: "Discursiva",
  edital_cobertura: "Cobertura do edital",
  prova_proxima: "Prova próxima",
  progresso: "Progresso",
  retorno_pausa: "Retorno após pausa",
  vespera_prova: "Véspera da prova",
  dia_prova: "Dia da prova",
  pos_simulado: "Pós-simulado",
  meta_semanal: "Meta semanal",
  checkin_semanal: "Check-in semanal",
  sem_prova_edital: "Prova e edital não cadastrados",
};

export function mentorBeatIntentLabel(intent: string | null | undefined) {
  if (!intent) return "sem assunto registrado";
  return INTENT_LABELS[intent] ?? intent.replaceAll("_", " ");
}

/**
 * Frase honesta de uma decisão: "notificou" só quando `delivered` é true.
 * Decisão de desktop/worker sem entrega registrada vira "decidiu, sem
 * entregar", nunca notificação imaginada.
 */
export function mentorBeatDecisionLabel(
  decision: MentorBeatDecisionRecord | null | undefined,
): string {
  if (!decision) return "Nenhuma decisão registrada ainda";
  const reason = mentorBeatReasonLabel(decision.reason);
  const intent = decision.intent
    ? ` (${mentorBeatIntentLabel(decision.intent)})`
    : "";
  switch (decision.action) {
    case "notify":
    case "deliver":
      return decision.delivered
        ? `Entregou o recado${intent} — ${reason}`
        : `Decidiu entregar${intent}, mas a entrega não foi confirmada — ${reason}`;
    case "swap":
      return decision.delivered
        ? `Trocou pelo fato atual e entregou${intent} — ${reason}`
        : `Trocou pelo fato atual${intent}, sem entrega confirmada — ${reason}`;
    case "generated":
      return `Gerou e agendou${intent} — ${reason}`;
    case "failed":
      return `Falhou ao gerar${intent} — ${reason}`;
    default:
      return `Calou${intent} — ${reason}`;
  }
}

/** Idade do snapshot em texto curto; sem snapshot, diz que não há. */
export function mentorSnapshotAgeLabel(
  snapshotUpdatedAt: number | null | undefined,
  now: number = Date.now(),
): string {
  if (!snapshotUpdatedAt || !Number.isFinite(snapshotUpdatedAt))
    return "sem snapshot registrado";
  const ageMs = Math.max(0, now - snapshotUpdatedAt);
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return "snapshot de agora há pouco";
  if (minutes < 60)
    return `snapshot de ${minutes} ${minutes === 1 ? "minuto" : "minutos"} atrás`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48)
    return `snapshot de ${hours} ${hours === 1 ? "hora" : "horas"} atrás`;
  const days = Math.floor(hours / 24);
  return `snapshot de ${days} ${days === 1 ? "dia" : "dias"} atrás`;
}
