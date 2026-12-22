/**
 * Persistência da reflexão do Mentor (A10, C2–C7, C10) sem tabela nova.
 *
 * O estado inteiro (notas de episódio, insights bi-temporais, pensamentos
 * candidatos, cache por hash) mora numa única linha da coleção existente
 * `extraCollections` do Dexie, sob a chave `mentorReflectionV1`. Essa
 * coleção já viaja no backup/restauração local
 * (`localImportExportBackup`/`localImportImportBackup` em `localDb.ts`
 * exportam `extraCollections` cru e restauram qualquer chave, inclusive
 * desconhecida) e no merge entre aparelhos (união por chave em
 * `shared/merge.ts`, lado atual vence). Nenhuma tabela Dexie nova, nenhuma
 * chamada de IA: a sincronização é ingestão determinística dos dados reais.
 *
 * O adaptador é injetado porque a instância Dexie (`db`) não é exportada de
 * `localDb.ts`: quem liga passa `db.extraCollections` (ou um adaptador
 * equivalente no servidor) para `createExtraCollectionsReflectionAdapter`.
 *
 * Escrita só com mudança: sincronizar a cada mensagem com os mesmos dados
 * (`ingested` 0, cache reaproveitado) não regrava o estado inteiro — a
 * comparação é canônica (ordem de chaves não conta como mudança) entre o
 * que está persistido e o estado final. Mudança real (evento novo,
 * pensamento resolvido, cache recomputado, retrato agregado compactado,
 * estado antigo normalizado na leitura) grava uma vez.
 */
import {
  buildReflectionContext,
  emptyReflectionState,
  ingestReflectionEvents,
  parseReflectionState,
  recordReflectionNoteAccess,
  reflectionEventsFromRealData,
  reflectionThoughtKey,
  refreshReflectionDigest,
  resolveReflectionThoughts,
  serializeReflectionState,
  type MentorReflectionState,
  type ReflectionContext,
  type ReflectionRealData,
} from "@shared/mentorMemory";

export const MENTOR_REFLECTION_EXTRA_KEY = "mentorReflectionV1";

export interface ReflectionExtraRow {
  key: string;
  data: unknown;
}

/** Porta mínima de leitura/escrita numa coleção chave→dado existente. */
export interface ReflectionExtraAdapter {
  get(key: string): Promise<ReflectionExtraRow | undefined | null>;
  put(row: ReflectionExtraRow): Promise<unknown>;
}

/**
 * Adaptador sobre a tabela Dexie existente `extraCollections`
 * (`Table<{ key: string; data: unknown }>`). Uso do coordenador:
 * `createExtraCollectionsReflectionAdapter(db.extraCollections)`.
 */
export function createExtraCollectionsReflectionAdapter(table: {
  get(key: string): Promise<ReflectionExtraRow | undefined>;
  put(row: ReflectionExtraRow): Promise<unknown>;
}): ReflectionExtraAdapter {
  return {
    get: (key) => table.get(key),
    put: (row) => table.put(row),
  };
}

/** Adaptador em memória, para teste e para superfícies sem Dexie. */
export function createMemoryReflectionAdapter(
  initial: ReflectionExtraRow[] = [],
): ReflectionExtraAdapter & { rows: Map<string, ReflectionExtraRow> } {
  const rows = new Map(initial.map((row) => [row.key, row]));
  return {
    rows,
    get: async (key) => rows.get(key),
    put: async (row) => {
      rows.set(row.key, row);
    },
  };
}

async function loadMentorReflectionRow(
  adapter: ReflectionExtraAdapter,
  now: number,
): Promise<{
  row: ReflectionExtraRow | undefined | null;
  state: MentorReflectionState;
}> {
  const row = await adapter.get(MENTOR_REFLECTION_EXTRA_KEY);
  return {
    row,
    state: row
      ? parseReflectionState(row.data, now)
      : emptyReflectionState(now),
  };
}

export async function loadMentorReflectionState(
  adapter: ReflectionExtraAdapter,
  now: number = Date.now(),
): Promise<MentorReflectionState> {
  return (await loadMentorReflectionRow(adapter, now)).state;
}

/**
 * Forma canônica para comparar estado persistido x estado final: chaves
 * ordenadas recursivamente, semântica JSON (undefined some de objeto e
 * vira null em lista). Ordem de chaves diferente — o parse reconstrói os
 * objetos noutra ordem — não é mudança e não pode disparar regravação.
 */
function canonicalReflectionJson(value: unknown): string {
  if (value == null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalReflectionJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map(
      (key) => `${JSON.stringify(key)}:${canonicalReflectionJson(record[key])}`,
    );
  return `{${entries.join(",")}}`;
}

/**
 * Grava o estado inteiro só se ele diferir do que já está persistido.
 * Devolve se gravou. `knownRow` evita reler a linha que o chamador acabou
 * de carregar; sem ela, lê antes de decidir.
 */
async function saveMentorReflectionStateIfChanged(
  adapter: ReflectionExtraAdapter,
  state: MentorReflectionState,
  knownRow?: ReflectionExtraRow | undefined | null,
): Promise<boolean> {
  // Objeto (não string) para o backup/merge enxergarem a estrutura;
  // a ida-e-volta passa pela mesma serialização validada do parse.
  const data = JSON.parse(serializeReflectionState(state)) as unknown;
  const row =
    knownRow === undefined
      ? await adapter.get(MENTOR_REFLECTION_EXTRA_KEY)
      : knownRow;
  if (
    row &&
    canonicalReflectionJson(row.data) === canonicalReflectionJson(data)
  ) {
    return false;
  }
  await adapter.put({ key: MENTOR_REFLECTION_EXTRA_KEY, data });
  return true;
}

export async function saveMentorReflectionState(
  adapter: ReflectionExtraAdapter,
  state: MentorReflectionState,
): Promise<boolean> {
  return saveMentorReflectionStateIfChanged(adapter, state);
}

export interface MentorReflectionSyncResult {
  state: MentorReflectionState;
  context: ReflectionContext;
  /** Eventos novos ingeridos nesta sincronização (0 = idempotente). */
  ingested: number;
  /** Cache de reflexão reaproveitado porque o snapshot não mudou (C7). */
  cacheHit: boolean;
  /** Pensamentos de revisão vencida resolvidos pela conclusão da revisão. */
  resolvedThoughtIds: string[];
  /** Retratos agregados anteriores compactados nesta sincronização. */
  compactedSnapshots: number;
  /**
   * Se o estado foi de fato gravado. Sync quente (mesmos dados, cache
   * reaproveitado) devolve false: nada é regravado sem mudança.
   */
  persisted: boolean;
}

/**
 * Caminho real da reflexão: carrega o estado persistido, ingere os eventos
 * dos dados atuais do app (erros, tentativas, revisões vencidas, simulados),
 * resolve pensamento de revisão que deixou de estar vencida, invalida ou
 * reaproveita o cache pelo hash do snapshot, persiste só se algo mudou e
 * devolve o contexto puro para o Mentor. Idempotente: sincronizar de novo
 * com os mesmos dados não ingere nada, reaproveita o cache e não regrava
 * o estado inteiro.
 *
 * Chamador esperado: o mesmo ponto que monta o contexto do Mentor
 * (boot/beat/contexto), passando as coleções reais já lidas.
 */
export async function syncMentorReflection(
  adapter: ReflectionExtraAdapter,
  realData: ReflectionRealData,
  now: number = Date.now(),
): Promise<MentorReflectionSyncResult> {
  const { row, state: loaded } = await loadMentorReflectionRow(adapter, now);
  const events = reflectionEventsFromRealData(realData, now);
  const ingest = ingestReflectionEvents(loaded, events, now);
  let state = ingest.state;

  // Tópico que saiu do backlog vencido (revisões concluídas/ignoradas)
  // resolve o pensamento pendente dele: sai da fila sem apagar o registro.
  // A comparação é pela chave do pensamento (tipo+tópico), não pelos ids
  // de evidência: o episódio agregado muda de id quando a contagem/atraso
  // muda, e o pensamento continua válido enquanto o tópico estiver vencido.
  const overdueThoughtKeys = new Set(
    events
      .filter((event) => event.kind === "revision_overdue")
      .map((event) => reflectionThoughtKey(event)),
  );
  const resolvedThoughtIds = state.thoughts
    .filter(
      (thought) =>
        thought.status === "pending" &&
        thought.id.startsWith("thought:revision_overdue:") &&
        !overdueThoughtKeys.has(
          thought.id.replace(/^thought:/, "").replace(/:v\d+$/, ""),
        ),
    )
    .map((thought) => thought.id);
  if (resolvedThoughtIds.length > 0) {
    state = resolveReflectionThoughts(
      state,
      resolvedThoughtIds,
      "dismissed_by_student",
      now,
    );
  }

  const refreshed = refreshReflectionDigest(state, now);
  state = refreshed.state;
  const persisted = await saveMentorReflectionStateIfChanged(
    adapter,
    state,
    row,
  );

  return {
    state,
    context: buildReflectionContext(state, now),
    ingested: ingest.ingested,
    cacheHit: refreshed.cacheHit,
    resolvedThoughtIds,
    compactedSnapshots: ingest.compactedSnapshots,
    persisted,
  };
}

/**
 * Marca pensamentos candidatos como entregues quando o Mentor de fato os
 * usou num recado/conversa. Sem isto eles continuam pendentes e ordenados
 * por motivação efetiva — nada expira sozinho (A10, sem freio).
 */
export async function markReflectionThoughtsDelivered(
  adapter: ReflectionExtraAdapter,
  thoughtIds: string[],
  now: number = Date.now(),
): Promise<MentorReflectionState> {
  const { row, state: loaded } = await loadMentorReflectionRow(adapter, now);
  const state = resolveReflectionThoughts(loaded, thoughtIds, "delivered", now);
  await saveMentorReflectionStateIfChanged(adapter, state, row);
  return state;
}

/**
 * Registra que as notas entraram de fato no contexto/prompt entregue:
 * accessCount/lastAccessedAt sobem no derivado e o heat (C4) passa a
 * ordenar essas notas mais alto nas próximas recuperações. O bruto da nota
 * não muda. Como o snapshot muda, o cache de reflexão invalida na próxima
 * sincronização (C7) e a pré-computação é refeita com a nova ordem.
 */
export async function recordReflectionContextAccess(
  adapter: ReflectionExtraAdapter,
  noteIds: string[],
  now: number = Date.now(),
): Promise<MentorReflectionState> {
  const { row, state: loaded } = await loadMentorReflectionRow(adapter, now);
  const state = recordReflectionNoteAccess(loaded, noteIds, now);
  await saveMentorReflectionStateIfChanged(adapter, state, row);
  return state;
}
