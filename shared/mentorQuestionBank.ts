/**
 * Mentor com a base de questões (Fase 6): camada pura e determinística.
 *
 * Zero LLM aqui: contexto da base com fonte declarada, micro-sessão montada
 * por regra e pedido no chat virando ação preparada. Quem lê o Dexie é o cliente
 * (`client/src/lib/questionBankStore.ts`); este módulo só recebe o resumo
 * (`getBankMetaForMentor`) e a função de sorteio (`drawBank`) injetados,
 * então roda igual no servidor, no Android e nos testes.
 *
 * Sem brakes: nada aqui impõe cooldown, silêncio ou teto de proatividade.
 */
import {
  BANK_BANCAS,
  BANK_DISCIPLINES,
  extractBankFilterFromText,
  normalizeBankText,
  type BankFilter,
  type BankTaxonomy,
} from "./questionBank";

/** Resumo da base que o cliente injeta (`getBankMetaForMentor`). */
export interface MentorBankMeta {
  installed: boolean;
  version?: string | null;
  total?: number | null;
  counts?: {
    disciplina?: Record<string, number>;
    banca?: Record<string, number>;
    ano?: Record<string, number>;
    assunto?: Record<string, number>;
  } | null;
  /** Taxonomia real de assuntos da base (chaves de counts.assunto). */
  assuntos?: string[];
  ageDays?: number | null;
}

export interface MentorBankWeakTopic {
  discipline?: string;
  disciplina?: string;
  topic?: string;
  assunto?: string;
  name?: string;
}

/** Ação preparada da base: o clique leva à aba Questões já treinando a fatia. */
export interface MentorBankPreparedAction {
  type: "questoes";
  route: string;
  label: string;
  filter: BankFilter;
  n: number;
  /**
   * "simulado" quando o aluno pediu simulado: a aba Questões não aceita
   * parâmetro de modo pela URL (só filtro + n + auto), então a rota abre o
   * treino automático da fatia com n de simulado e o rótulo diz simulado.
   */
  kind?: "treino" | "simulado";
}

/**
 * Valida/clampa um resumo da base vindo de fora (request do cliente ou
 * settings persistido): só números finitos não-negativos, contagens com
 * chave curta e teto de entradas — o meta entra em prompt e em settings,
 * então nada arbitrário atravessa. `null`/inválido = ausência declarada.
 */
export function sanitizeMentorBankMeta(raw: unknown): MentorBankMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (row.installed !== true) return { installed: false };
  const count = (value: unknown): number | null => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0
      ? Math.min(10_000_000, Math.round(parsed))
      : null;
  };
  const table = (
    value: unknown,
    maxEntries = 64,
  ): Record<string, number> | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key.length > 0 && key.length <= 80)
      .map(([key, item]) => [key, count(item)] as const)
      .filter((entry): entry is readonly [string, number] => entry[1] != null)
      .slice(0, maxEntries);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };
  const countsRaw =
    row.counts && typeof row.counts === "object" && !Array.isArray(row.counts)
      ? (row.counts as Record<string, unknown>)
      : {};
  const counts = {
    disciplina: table(countsRaw.disciplina),
    banca: table(countsRaw.banca),
    ano: table(countsRaw.ano),
    // Assuntos são dezenas na base real; teto maior que o das outras
    // facetas para a taxonomia não chegar truncada ao Mentor.
    assunto: table(countsRaw.assunto, 256),
  };
  const assuntosRaw = Array.isArray(row.assuntos) ? row.assuntos : [];
  const assuntos = [
    ...new Set(
      assuntosRaw.filter(
        (item): item is string =>
          typeof item === "string" && item.length > 0 && item.length <= 80,
      ),
    ),
  ].slice(0, 256);
  const version =
    typeof row.version === "string" && row.version.length <= 40
      ? row.version
      : null;
  return {
    installed: true,
    version,
    total: count(row.total),
    counts: Object.values(counts).some(Boolean) ? counts : null,
    // Sem lista explícita, a taxonomia sai das chaves de counts.assunto.
    assuntos:
      assuntos.length > 0 ? assuntos : Object.keys(counts.assunto ?? {}),
    ageDays: count(row.ageDays),
  };
}

/**
 * Último resumo da base conhecido, persistido em settings pelo chat (o
 * pacote vive no aparelho; servidor e ciclo proativo não leem o Dexie).
 * É o canal pelo qual o ciclo do catálogo enxerga a base nos dois lados:
 * `planMentorCycle` recebe `settings` de servidor e celular. Sem registro,
 * `null` e a ausência é declarada como sempre.
 */
export function mentorBankMetaFromSettings(
  settings: unknown,
): MentorBankMeta | null {
  if (!settings || typeof settings !== "object") return null;
  return sanitizeMentorBankMeta(
    (settings as Record<string, unknown>).questionBankMeta,
  );
}

export const MENTOR_BANK_DEFAULT_TAXONOMY: BankTaxonomy = {
  disciplinas: [...BANK_DISCIPLINES],
  assuntos: [],
  bancas: [...BANK_BANCAS],
};

/**
 * Apelidos de vocabulário (não frases prontas): o extrator da base casa os
 * nomes oficiais da taxonomia; o aluno também escreve "d.adm", "RL", "cespe".
 * O casamento é por palavra inteira sobre o texto normalizado, componível
 * com qualquer ordem/quantidade/banca/ano ao redor.
 */
const DISCIPLINA_ALIASES: Record<string, string[]> = {
  "Direito Administrativo": ["d adm", "direito adm", "administrativo"],
  "Direito Constitucional": ["d const", "direito const", "constitucional"],
  "Raciocínio Lógico": ["rl", "raciocinio"],
  Português: ["lingua portuguesa"],
  Inglês: ["lingua inglesa"],
  TI: ["tecnologia da informacao", "informatica"],
};

const BANCA_ALIASES: Record<string, string[]> = {
  Cebraspe: ["cespe"],
};

/**
 * Apelidos canônicos de assunto: o nome que o aluno usa para o assunto
 * que a base guarda com outro nome ("interpretação de texto" é o
 * assunto "interpretação"; "gramática" solta é "gramática em
 * contexto"). Chave e apelido normalizados. Só vale quando o canônico
 * existe na taxonomia instalada e o apelido não é ambíguo nela: se
 * houver assunto próprio com o nome do apelido ("gramática") ou outro
 * assunto começando por ele ("gramática normativa" ao lado de
 * "gramática em contexto"), o apelido não redireciona nada — quem
 * casa é o nome exato, sem inventar fatia.
 */
const ASSUNTO_ALIASES: Record<string, string[]> = {
  interpretacao: ["interpretacao de texto", "interpretacao textual"],
  "gramatica em contexto": ["gramatica"],
};

/** Apelidos de assunto resolvidos contra a taxonomia, com o nome dela. */
function assuntoAliasPhrases(
  taxonomy: BankTaxonomy,
): Array<{ value: string; phrase: string[] }> {
  const result: Array<{ value: string; phrase: string[] }> = [];
  for (const [canonical, aliases] of Object.entries(ASSUNTO_ALIASES)) {
    const value = taxonomy.assuntos.find(
      (name) => normalizeBankText(name) === canonical,
    );
    if (!value) continue;
    for (const alias of aliases) {
      const ambiguous = taxonomy.assuntos.some((name) => {
        const normalized = normalizeBankText(name);
        return (
          normalized !== canonical &&
          (normalized === alias || normalized.startsWith(`${alias} `))
        );
      });
      if (!ambiguous) result.push({ value, phrase: alias.split(" ") });
    }
  }
  return result;
}

function containsWords(normalized: string, phrase: string): boolean {
  const haystack = ` ${normalized.replace(/[^a-z0-9]+/g, " ").trim()} `;
  return haystack.includes(` ${phrase} `);
}

function aliasMatch(
  normalized: string,
  aliases: Record<string, string[]>,
): string | null {
  let best: { value: string; length: number } | null = null;
  for (const [value, names] of Object.entries(aliases)) {
    for (const name of names) {
      if (!containsWords(normalized, name)) continue;
      if (!best || name.length > best.length) {
        best = { value, length: name.length };
      }
    }
  }
  return best?.value ?? null;
}

/** Taxonomia efetiva: a da base instalada quando houver, senão a oficial. */
export function mentorBankTaxonomy(
  taxonomy?: Partial<BankTaxonomy> | null,
): BankTaxonomy {
  return {
    disciplinas:
      taxonomy?.disciplinas && taxonomy.disciplinas.length > 0
        ? taxonomy.disciplinas
        : [...BANK_DISCIPLINES],
    assuntos: taxonomy?.assuntos ?? [],
    bancas:
      taxonomy?.bancas && taxonomy.bancas.length > 0
        ? taxonomy.bancas
        : [...BANK_BANCAS],
  };
}

/**
 * Mapeia tópico/disciplina do aluno para a fatia da base, deterministicamente:
 * nome normalizado contra a taxonomia (assunto exato/contido, disciplina
 * oficial ou apelido). Sem casamento, não inventa filtro: devolve só o que
 * casou (pode ser nada = fatia geral).
 */
export function mapTopicToBankSlice(input: {
  topicName?: string | null;
  disciplineName?: string | null;
  taxonomy?: Partial<BankTaxonomy> | null;
}): { disciplina?: string; assunto?: string } {
  const taxonomy = mentorBankTaxonomy(input.taxonomy);
  const topic = normalizeBankText(input.topicName ?? "");
  const discipline = normalizeBankText(input.disciplineName ?? "");

  let assunto: string | undefined;
  if (topic) {
    const exact = taxonomy.assuntos.find(
      (name) => normalizeBankText(name) === topic,
    );
    // Apelido canônico ("interpretação de texto", "gramática") resolve
    // antes do contido, e só quando seguro na taxonomia (ver
    // ASSUNTO_ALIASES); tópico que é cabeça de vários assuntos
    // ("gramática" com "gramática em contexto" e "gramática
    // normativa") não escolhe um deles pelo comprimento.
    const alias = assuntoAliasPhrases(taxonomy).find(
      (item) => item.phrase.join(" ") === topic,
    )?.value;
    const headAmbiguous =
      taxonomy.assuntos.filter((name) =>
        normalizeBankText(name).startsWith(`${topic} `),
      ).length > 1;
    const contained = headAmbiguous
      ? undefined
      : taxonomy.assuntos
          .filter((name) => {
            const normalized = normalizeBankText(name);
            return (
              normalized.length >= 4 &&
              (containsWords(topic, normalized) ||
                containsWords(normalized, topic))
            );
          })
          .sort((a, b) => b.length - a.length)[0];
    assunto = exact ?? alias ?? contained;
  }

  const disciplineText = discipline || topic;
  let disciplina = taxonomy.disciplinas.find(
    (name) => normalizeBankText(name) === disciplineText,
  );
  if (!disciplina && disciplineText) {
    disciplina =
      taxonomy.disciplinas.find((name) =>
        containsWords(disciplineText, normalizeBankText(name)),
      ) ??
      aliasMatch(disciplineText, DISCIPLINA_ALIASES) ??
      undefined;
  }
  // Tópico que é o próprio nome da disciplina não vira assunto.
  if (
    assunto &&
    disciplina &&
    normalizeBankText(assunto) === normalizeBankText(disciplina)
  ) {
    assunto = undefined;
  }
  return { disciplina, assunto };
}

/**
 * Contagem conhecida da fatia a partir do resumo da base. Exata só quando o
 * resumo sustenta (uma dimensão contada, ou a fatia geral = total); fatia
 * combinada ou só de assunto devolve `null` (desconhecida, não zero).
 */
export function bankSliceCount(
  meta: MentorBankMeta | null | undefined,
  filter: BankFilter,
): number | null {
  if (!meta?.installed) return null;
  const counts = meta.counts ?? {};
  const lookup = (
    table: Record<string, number> | undefined,
    value: string,
  ): number | null => {
    if (!table) return null;
    const wanted = normalizeBankText(value);
    for (const [key, count] of Object.entries(table)) {
      if (normalizeBankText(key) === wanted) return count;
    }
    return null;
  };
  const dims: Array<number | null> = [];
  if (filter.disciplinas?.length) {
    const parts = filter.disciplinas.map((name) =>
      lookup(counts.disciplina, name),
    );
    dims.push(
      parts.every((part) => part != null)
        ? parts.reduce((sum, part) => sum + (part ?? 0), 0)
        : null,
    );
  }
  if (filter.bancas?.length) {
    const parts = filter.bancas.map((name) => lookup(counts.banca, name));
    dims.push(
      parts.every((part) => part != null)
        ? parts.reduce((sum, part) => sum + (part ?? 0), 0)
        : null,
    );
  }
  if (filter.assuntos?.length) {
    const parts = filter.assuntos.map((name) => lookup(counts.assunto, name));
    dims.push(
      parts.every((part) => part != null)
        ? parts.reduce((sum, part) => sum + (part ?? 0), 0)
        : null,
    );
  }
  if (dims.length === 0) {
    return typeof meta.total === "number" ? meta.total : null;
  }
  // Qualquer dimensão zerada zera a fatia; combinada com contagens
  // positivas não é exata a partir do resumo.
  if (dims.some((dim) => dim === 0)) return 0;
  if (dims.length === 1) return dims[0];
  return null;
}

/** Rota da aba Questões com treino automático da fatia. */
export function buildQuestionBankRoute(filter: BankFilter, n: number): string {
  const params = new URLSearchParams();
  if (filter.disciplinas?.[0]) params.set("disciplina", filter.disciplinas[0]);
  if (filter.assuntos?.[0]) params.set("assunto", filter.assuntos[0]);
  if (filter.bancas?.[0]) params.set("banca", filter.bancas[0]);
  if (filter.anoMin != null) params.set("anoMin", String(filter.anoMin));
  if (filter.anoMax != null) params.set("anoMax", String(filter.anoMax));
  if (filter.formatos?.[0]) params.set("formato", filter.formatos[0]);
  if (filter.status && filter.status !== "todas") {
    params.set("status", filter.status);
  }
  params.set("n", String(n));
  params.set("auto", "1");
  return `/questoes?${params.toString()}`;
}

/** Rótulo humano da fatia: "5 questões da base · TI · FGV · 2023–2025". */
export function bankFilterLabel(
  filter: BankFilter,
  n: number,
  kind?: "treino" | "simulado",
): string {
  const parts = [
    kind === "simulado"
      ? `Simulado da base · ${n} ${n === 1 ? "questão" : "questões"}`
      : `${n} ${n === 1 ? "questão" : "questões"} da base`,
    ...(filter.disciplinas ?? []),
    ...(filter.assuntos ?? []),
    ...(filter.bancas ?? []),
  ];
  if (filter.anoMin != null || filter.anoMax != null) {
    parts.push(
      filter.anoMin != null && filter.anoMax != null
        ? filter.anoMin === filter.anoMax
          ? String(filter.anoMin)
          : `${filter.anoMin}–${filter.anoMax}`
        : filter.anoMin != null
          ? `desde ${filter.anoMin}`
          : `até ${filter.anoMax}`,
    );
  }
  if (filter.formatos?.[0] === "certo_errado") parts.push("certo/errado");
  if (filter.formatos?.[0] === "multipla_escolha") {
    parts.push("múltipla escolha");
  }
  const statusLabel: Record<string, string> = {
    erradas: "erradas",
    nao_respondidas: "não respondidas",
    favoritas: "favoritas",
    respondidas: "respondidas",
  };
  if (filter.status && statusLabel[filter.status]) {
    parts.push(statusLabel[filter.status]);
  }
  return parts.join(" · ");
}

function clampN(n: number | undefined, fallback: number): number {
  const value = Math.round(Number(n));
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(100, value);
}

/**
 * Micro-sessão da base para um tópico (fraco, de edital, o que for):
 * fatia determinística + rota de treino automático. `answeredIds` vira
 * exclusão do sorteio (a rota não carrega ids; quem sorteia é a aba/store).
 */
export function planBankMicroSession(input: {
  topicName?: string | null;
  disciplineName?: string | null;
  disciplina?: string | null;
  assunto?: string | null;
  banca?: string | null;
  n?: number;
  answeredIds?: string[];
  taxonomy?: Partial<BankTaxonomy> | null;
}): MentorBankPreparedAction {
  const mapped = mapTopicToBankSlice({
    topicName: input.topicName,
    disciplineName: input.disciplineName ?? input.disciplina,
    taxonomy: input.taxonomy,
  });
  const disciplina = input.disciplina ?? mapped.disciplina;
  const assunto = input.assunto ?? mapped.assunto;
  const filter: BankFilter = {
    ...(disciplina ? { disciplinas: [disciplina] } : {}),
    ...(assunto ? { assuntos: [assunto] } : {}),
    ...(input.banca ? { bancas: [input.banca] } : {}),
    ...(input.answeredIds?.length
      ? { excludeIds: [...input.answeredIds] }
      : {}),
  };
  const n = clampN(input.n, 5);
  return {
    type: "questoes",
    filter,
    n,
    route: buildQuestionBankRoute(filter, n),
    label: bankFilterLabel(filter, n),
  };
}

export interface MentorBankAttemptLike {
  source?: string | null;
  answered?: boolean;
  correct?: boolean;
  context?: string | null;
}

/**
 * Bloco `questionBank` do contexto completo. Instalada: total, versão,
 * idade, contagens e as fatias dos tópicos fracos que o resumo sustenta.
 * Ausente: ausência declarada, como as outras fontes. Desempenho por origem
 * (base × Browser) só entra quando as tentativas vêm no input — sem o dado,
 * nenhuma linha é inventada.
 */
export function buildQuestionBankContextBlock(
  meta: MentorBankMeta | null | undefined,
  weakTopics?: MentorBankWeakTopic[],
  options?: { attempts?: MentorBankAttemptLike[] | null },
): string {
  if (!meta?.installed) {
    return (
      "- Base de questões: base de questões não importada neste aparelho; " +
      "não afirme quantas questões a base tem nem ofereça treino da base " +
      "como se estivesse disponível. O treino pelo Browser continua " +
      "existindo e é outra fonte. [fonte: base_questoes]"
    );
  }
  const lines: string[] = [];
  const total = typeof meta.total === "number" ? meta.total : null;
  const age =
    typeof meta.ageDays === "number"
      ? meta.ageDays === 0
        ? "pacote publicado hoje"
        : `pacote com ${meta.ageDays} ${meta.ageDays === 1 ? "dia" : "dias"}`
      : "idade do pacote sem dado";
  lines.push(
    `- Base de questões própria instalada${meta.version ? ` (versão ${meta.version})` : ""}` +
      `${total != null ? `: ${total} questões` : ": total sem dado no resumo"}, ${age}. ` +
      `É fonte separada do Browser: questão da base se resolve offline na aba Questões, ` +
      `com gabarito da prova; não confunda contagem da base com desempenho do aluno. [fonte: base_questoes]`,
  );

  const disciplinaCounts = Object.entries(meta.counts?.disciplina ?? {})
    .filter(([, count]) => Number.isFinite(count))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (disciplinaCounts.length > 0) {
    lines.push(
      `  - Questões da base por disciplina: ${disciplinaCounts
        .map(([name, count]) => `${name} ${count}`)
        .join("; ")}. [fonte: base_questoes]`,
    );
  }
  const bancaCounts = Object.entries(meta.counts?.banca ?? {})
    .filter(([, count]) => Number.isFinite(count))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (bancaCounts.length > 0) {
    lines.push(
      `  - Questões da base por banca: ${bancaCounts
        .map(([name, count]) => `${name} ${count}`)
        .join("; ")}. [fonte: base_questoes]`,
    );
  }

  // Fatias relevantes: a disciplina de cada tópico fraco, com a contagem
  // que o resumo sustenta. Assunto sem contagem no resumo não ganha número.
  const seen = new Set<string>();
  for (const weak of weakTopics ?? []) {
    const disciplineName = weak.discipline ?? weak.disciplina;
    const topicName = weak.topic ?? weak.assunto ?? weak.name;
    const slice = mapTopicToBankSlice({ topicName, disciplineName });
    const disciplina = slice.disciplina ?? disciplineName;
    if (!disciplina) continue;
    const key = normalizeBankText(disciplina);
    if (seen.has(key)) continue;
    seen.add(key);
    const count = bankSliceCount(meta, { disciplinas: [disciplina] });
    if (count == null) continue;
    lines.push(
      `  - Fatia da base para o ponto fraco ${disciplina}${topicName ? ` > ${topicName}` : ""}: ` +
        `${count} ${count === 1 ? "questão" : "questões"} de ${disciplina} na base` +
        `${count === 0 ? " (sem material dessa disciplina na base; não ofereça treino dela)" : ""}. [fonte: base_questoes]`,
    );
    if (seen.size >= 4) break;
  }

  const attempts = options?.attempts;
  if (Array.isArray(attempts)) {
    const bySource = (source: string) => {
      const rows = attempts.filter(
        (attempt) =>
          attempt.source === source &&
          attempt.answered !== false &&
          attempt.context !== "pretest",
      );
      const correct = rows.filter((attempt) => attempt.correct).length;
      return { answered: rows.length, correct };
    };
    const base = bySource("base");
    const browser = bySource("browser");
    if (base.answered > 0 || browser.answered > 0) {
      const render = (
        label: string,
        row: { answered: number; correct: number },
      ) =>
        row.answered > 0
          ? `${label}: ${Math.round((row.correct / row.answered) * 100)}% em ${row.answered} ${row.answered === 1 ? "tentativa" : "tentativas"}`
          : `${label}: nenhuma tentativa registrada`;
      lines.push(
        `  - Desempenho por origem das questões: ${render("base própria", base)}; ` +
          `${render("Browser", browser)}. Acerto de uma origem não é acerto da outra; ` +
          `mudança de fonte não é regressão nem evolução sozinha. [fonte: base_questoes]`,
      );
    }
  }
  return lines.join("\n");
}

/*
 * Intenção de pedido de questões, por composição de sinais — não por frase
 * decorada: substantivo de questão/treino + verbo de obtenção/desejo/
 * prática, verbo de prática + fatia reconhecível, quantidade ("umas
 * quinze", "15 de português") + fatia, "umas/uns" + fatia com verbo de
 * pedido ou telegráfico ("umas de português aí"). Relato do passado
 * ("errei 5 questões"), explicação ("explica essa questão"), negação em
 * qualquer posição da oração ("questões de português eu não quero") e
 * pergunta informativa/opinião sem obtenção explícita ("você acha que
 * questões da fgv são mais difíceis?") não são pedido de treino e seguem
 * para a conversa normal.
 */
const QUESTION_NOUNS = [
  "questoes",
  "questao",
  "exercicios",
  "exercicio",
  "itens",
  "item",
  "treino",
  "treinos",
  "simulado",
  "simulados",
  // Diminutivo é o mesmo substantivo ("nenhuma questãozinha de redes",
  // "manda 5 perguntinhas de redes"): a morfologia não muda a âncora.
  "questaozinha",
  "questaozinhas",
  "questoeszinha",
  "questoeszinhas",
  "perguntinha",
  "perguntinhas",
  "exerciciozinho",
  "exerciciozinhos",
  "itemzinho",
  "itemzinhos",
  "treininho",
  "treininhos",
  "simuladinho",
  "simuladinhos",
];
/** Verbos de obtenção/entrega: o aluno pede que algo venha para ele. */
const OBTAIN_STEMS = [
  "manda",
  "mandar",
  "envia",
  "enviar",
  "passa",
  "passar",
  "monta",
  "montar",
  "prepara",
  "preparar",
  "gera",
  "gerar",
  "cria",
  "criar",
  "separa",
  "separar",
  "traz",
  "trazer",
  "solta",
  "soltar",
  "joga",
  "jogar",
  "arruma",
  "arrumar",
  "pega",
  "pegar",
  "busca",
  "buscar",
  "libera",
  "liberar",
  "bota",
  "botar",
  "arranja",
  "arranjar",
  "lanca",
  "lancar",
  "dispara",
  "disparar",
];
/** Imperativo de obtenção: pedido direto, mesmo em forma de pergunta. */
const OBTAIN_IMPERATIVES = [
  "manda",
  "envia",
  "passa",
  "monta",
  "prepara",
  "gera",
  "cria",
  "separa",
  "traz",
  "solta",
  "joga",
  "arruma",
  "arranja",
  "pega",
  "busca",
  "libera",
  "bota",
  "lanca",
  "dispara",
];
const DESIRE_WORDS = [
  "quero",
  "queria",
  "querendo",
  "preciso",
  "precisando",
  "gostaria",
];
/**
 * Preferência como pedido só com objeto de treino quantificado/ancorado:
 * "prefiro 7 de estatística", "prefiro umas de redes", "prefiro as
 * erradas" escolhem o treino; "prefiro português a matemática" e
 * "prefiro teoria" são opinião e seguem conversa.
 */
const PREFERENCE_WORDS = ["prefiro", "preferia", "preferindo"];
/**
 * Prática inclui repetir o já feito: refazer/revisar + âncora/fatia/status
 * é pedido ("refazer as que errei de sintaxe"); com outro objeto
 * ("revisar a teoria") continua conversa, pelo objeto.
 */
const PRACTICE_STEMS = [
  "treinar",
  "praticar",
  "resolver",
  "refazer",
  "refazendo",
  "refaca",
  "refaz",
  "revisa",
  // Fazer questões é prática como treinar/resolver: é o que faz
  // "prefiro não fazer questões de redes" ser recusa, não pedido.
  "fazer",
  "fazendo",
  "faca",
];
/**
 * Verbos de relato em primeira pessoa (pretérito perfeito e imperfeito):
 * a oração afirma o que já foi feito/estudado/marcado ou o que era
 * hábito ("eu errava muito em redes", "eu estudava redes todo dia",
 * "eu fazia muita questão de redes"), não pede treino. Casamento exato,
 * nunca por radical — "respondi" não pode casar o status
 * "respondidas", nem "favoritei" o status "favoritadas". A
 * fatia/quantidade/status/modo de uma oração de relato não vazam para o
 * pedido de outra oração ("errei 5 de português ontem, manda 8 de
 * nuvem" e "eu errava muito em redes, manda 6 de nuvem" treinam só
 * nuvem). Na relativa que especifica o pedido o imperfeito é status,
 * igual ao perfeito ("as que eu errava de redes" são as erradas).
 */
const PAST_REPORT_VERBS = [
  "errei",
  "acertei",
  "resolvi",
  "respondi",
  "fiz",
  "estudei",
  "favoritei",
  "marquei",
  "treinei",
  "pratiquei",
  "revisei",
  "refiz",
  "repeti",
  "vi",
  "revi",
  "li",
  "reli",
  "chutei",
  "gabaritei",
  "zerei",
  "fechei",
  "conclui",
  "completei",
  "terminei",
  "acabei",
  "comecei",
  "olhei",
  "assisti",
  "ouvi",
  "aprendi",
  "entendi",
  "decorei",
  "memorizei",
  "anotei",
  "salvei",
  "guardei",
  "dei",
  "peguei",
  "foquei",
  "gastei",
  "trabalhei",
  "encarei",
  "ataquei",
  "dominei",
  // Imperfeito do mesmo paradigma: relato de hábito passado.
  "errava",
  "acertava",
  "resolvia",
  "respondia",
  "fazia",
  "estudava",
  "favoritava",
  "marcava",
  "treinava",
  "praticava",
  "revisava",
  "refazia",
  "repetia",
  "via",
  "revia",
  "lia",
  "relia",
  "chutava",
  "gabaritava",
  "zerava",
  "fechava",
  "concluia",
  "completava",
  "terminava",
  "acabava",
  "comecava",
  "olhava",
  "assistia",
  "ouvia",
  "aprendia",
  "entendia",
  "decorava",
  "memorizava",
  "anotava",
  "salvava",
  "guardava",
  "dava",
  "pegava",
  "focava",
  "gastava",
  "trabalhava",
  "encarava",
  "atacava",
  "dominava",
  "costumava",
];
/** Gerúndio/particípio de relato com auxiliar ou fragmento temporal. */
const PAST_REPORT_FORMS = [
  "fazendo",
  "estudando",
  "treinando",
  "praticando",
  "revisando",
  "respondendo",
  "resolvendo",
  "lendo",
  "vendo",
  "marcando",
  "favoritando",
  "feito",
  "estudado",
  "respondido",
  "resolvido",
  "treinado",
  "revisado",
  "marcado",
  "favoritado",
  "concluido",
  "completado",
  "terminado",
  "acabado",
  "fechado",
  "zerado",
  "gabaritado",
];
/**
 * Presente de atividade em primeira pessoa também afirma relato, não
 * pedido: "estudo redes todo dia, manda 8 de nuvem" treina só nuvem.
 * "Treino" só é verbo sem preposição depois ("treino redes"); com
 * "de" é o substantivo do pedido ("treino de redes").
 */
const PRESENT_REPORT_VERBS = [
  "faco",
  "estudo",
  "pratico",
  "reviso",
  "respondo",
  "resolvo",
  "marco",
  "favorito",
  "leio",
  "vejo",
  "assisto",
  "erro",
  "acerto",
  "chuto",
  "costumo",
];
/** Marcador temporal de relato: fragmento com ele afirma o passado. */
const PAST_TIME_WORDS = ["ontem", "anteontem", "ultimamente", "recentemente"];
const EXPLAIN_STEMS = [
  "explica",
  "explicar",
  "explicacao",
  "significa",
  "duvida",
  "entendi",
  "entender",
];
/**
 * Interrogativo forte no início da oração: pergunta informativa (como/por
 * que/qual/quando/onde/quem/o que), mesmo com verbo de prática dentro dela
 * ("por que treinar questões?"). Quantitativo é a exceção: com imperativo
 * de obtenção ("manda quantas questões tiver") continua sendo pedido.
 */
const STRONG_INTERROGATIVES = [
  "como",
  "qual",
  "quais",
  "quando",
  "onde",
  "quem",
];
const QUANT_INTERROGATIVES = ["quantas", "quantos", "quanta", "quanto"];
/** Opinião/avaliação: com desejo/prática subordinados, é conversa, não pedido. */
const OPINION_WORDS = [
  "acha",
  "acho",
  "acham",
  "vale",
  "valem",
  "compensa",
  "adianta",
];
/** Cópula/opinião que transforma substantivo+fatia em frase, não fragmento. */
const STATEMENT_WORDS = [
  "sao",
  "era",
  "eram",
  "foi",
  "foram",
  "esta",
  "estao",
  "parece",
  "parecem",
  "prefiro",
  "prefere",
  "odeio",
  "amo",
  "gosto",
  "detesto",
  "adoro",
  "cai",
  "caem",
  "cobra",
  "cobram",
  "exige",
  "exigem",
  "diz",
  "conta",
  "fala",
  ...OPINION_WORDS,
];
/** Depois de "não", estes verbos negam passado/explicação, não o pedido. */
const NEGATED_NON_REQUEST_WORDS = [
  "errei",
  "acertei",
  "fiz",
  "resolvi",
  "respondi",
  "vi",
  "tinha",
  "estudei",
  "entendi",
  "sei",
  "conheco",
  "sao",
  "era",
  "parece",
  "parecem",
  "vale",
  "valem",
  "seja",
  "sejam",
  "for",
  "forem",
];
/** Filtro de status depois de "não": "questões não respondidas". */
const STATUS_AFTER_NAO = [
  "respondidas",
  "respondida",
  "respondidos",
  "respondido",
  "vistas",
  "vista",
  "feitas",
  "feita",
  "resolvidas",
  "resolvida",
  "conhecidas",
  "conhecida",
  "repetidas",
  "repetida",
];
/** Advérbios/pronomes que não são objeto de uma negação ("não quero hoje"). */
const NEGATION_FILLERS = new Set([
  "hoje",
  "agora",
  "por",
  "enquanto",
  "mais",
  "so",
  "obrigado",
  "obrigada",
  "valeu",
  "pra",
  "para",
  "mim",
  "ai",
  "depois",
  "amanha",
  "eu",
  "me",
  "te",
  "um",
  "uma",
  "de",
  "da",
  "do",
  "as",
  "os",
  "a",
  "o",
]);
/** Quantidade indefinida: "umas de português", "alguns itens de TI". */
const INDEFINITE_QUANTITY_WORDS = ["umas", "uns", "algumas", "alguns"];
/**
 * Status como âncora de pedido: "manda as erradas", "quero as favoritas",
 * "separa as não respondidas". A palavra de status carrega o substantivo
 * elidido, então vale como âncora igual a "questões".
 */
const STATUS_WORDS = [
  "erradas",
  "errada",
  "errados",
  "errado",
  "favoritas",
  "favorita",
  "favoritos",
  "favorito",
  // Favoritada/marcada é o mesmo status dito pelo particípio do aluno:
  // "minhas marcadas de redes", "manda as favoritadas da fgv".
  "favoritadas",
  "favoritada",
  "favoritados",
  "favoritado",
  "marcadas",
  "marcada",
  "marcados",
  "marcado",
  "respondidas",
  "respondida",
  "respondidos",
  "respondido",
  "ineditas",
  "inedita",
  "ineditos",
  "inedito",
];
/** Verbos de experiência depois de nunca/jamais: status, não negação. */
const NEVER_EXPERIENCE_WORDS = [
  "respondi",
  "respondidas",
  "respondidos",
  "vi",
  "vistas",
  "vistos",
  "visto",
  "fiz",
  "feitas",
  "feitos",
  "resolvi",
  "resolvidas",
  "acertei",
  "errei",
];

/**
 * Relativa de experiência: "que errei", "que eu já errei", "o que eu
 * chutei e errei", "que eu tinha respondido". Entre o "que" e o verbo só
 * cabem sujeito/advérbio/auxiliar ou outro verbo de experiência ligado
 * por "e" — é o que separa status ("as que eu errei de português") de
 * relato solto ("errei ontem").
 */
function relativeExperience(words: string[], verbs: string[]): boolean {
  const between = new Set([
    "eu",
    "ja",
    "tambem",
    "tinha",
    "tenho",
    "havia",
    "e",
    "chutei",
    "respondi",
    "errei",
    "acertei",
    "fiz",
    "resolvi",
    "favoritei",
    "marquei",
    // Imperfeito da mesma relativa: "que eu chutava e errava".
    "chutava",
    "respondia",
    "errava",
    "acertava",
    "fazia",
    "resolvia",
    "favoritava",
    "marcava",
  ]);
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== "que") continue;
    for (let j = i + 1; j <= Math.min(i + 5, words.length - 1); j++) {
      if (verbs.includes(words[j])) return true;
      if (!between.has(words[j])) break;
    }
  }
  return false;
}

/**
 * O verbo na posição `i` está dentro de relativa de experiência
 * ("questões que eu errei", "as que eu favoritei", "manda o que eu
 * chutei e errei")? Aí ele é status especificado, não relato afirmado:
 * entre o "que" e o verbo só sujeito/advérbio/auxiliar/outro verbo de
 * experiência, e antes do "que" uma âncora (substantivo/status/pronome)
 * ou um verbo de pedido/desejo/prática governando a relativa. Cópula
 * depois do verbo ("o que eu errei foi redes") volta a ser relato.
 */
function isRelativeExperienceVerb(words: string[], i: number): boolean {
  const between = new Set([
    "eu",
    "ja",
    "tambem",
    "tinha",
    "tenho",
    "havia",
    "nunca",
    "jamais",
    "e",
    "chutei",
    ...PAST_REPORT_VERBS,
  ]);
  for (let q = i - 1; q >= Math.max(0, i - 5); q--) {
    if (words[q] !== "que") {
      if (!between.has(words[q])) return false;
      continue;
    }
    const before = words[q - 1];
    const anchorBefore =
      QUESTION_NOUNS.includes(before) ||
      STATUS_WORDS.includes(before) ||
      ["as", "os", "a", "o", "delas", "deles", "isso"].includes(before) ||
      words
        .slice(0, q)
        .some(
          (word) =>
            stemAt(word, OBTAIN_STEMS) ||
            DESIRE_WORDS.includes(word) ||
            PREFERENCE_WORDS.includes(word) ||
            stemAt(word, PRACTICE_STEMS) ||
            ["bora", "vamos", "refazer", "revisar"].includes(word),
        );
    if (!anchorBefore) return false;
    // "o que eu errei foi/era redes": a relativa é sujeito de afirmação.
    if (
      words
        .slice(i + 1, i + 4)
        .some((word) => ["foi", "era", "eram", "foram"].includes(word))
    ) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Posições do verbo principal de relato na oração: pretérito de
 * experiência fora de relativa, auxiliar + gerúndio/particípio ("estava
 * estudando", "tenho feito", "venho fazendo"), "depois de/ao" +
 * infinitivo de prática/estudo ("depois de fazer 20 de redes") e
 * gerúndio/particípio solto com marcador temporal ("estudando redes
 * ontem", "feito 20 de redes ontem").
 */
function pastReportVerbIndices(words: string[]): number[] {
  const indices: number[] = [];
  const auxiliaries = [
    "estava",
    "tava",
    "estou",
    "to",
    "tenho",
    "tinha",
    "havia",
    "venho",
    "vinha",
    "ando",
    "andava",
    "estive",
  ];
  const infinitives = [
    "fazer",
    "estudar",
    "resolver",
    "treinar",
    "praticar",
    "revisar",
    "refazer",
    "responder",
    "errar",
    "acertar",
    "favoritar",
    "marcar",
    "ler",
    "ver",
  ];
  words.forEach((word, i) => {
    if (
      PAST_REPORT_VERBS.includes(word) ||
      PRESENT_REPORT_VERBS.includes(word) ||
      (word === "treino" && !["de", "da", "do"].includes(words[i + 1]))
    ) {
      if (!isRelativeExperienceVerb(words, i)) indices.push(i);
      return;
    }
    if (PAST_REPORT_FORMS.includes(word)) {
      const auxBefore = words
        .slice(Math.max(0, i - 2), i)
        .some((item) => auxiliaries.includes(item));
      const timeAround = words.some(
        (item) =>
          PAST_TIME_WORDS.includes(item) ||
          item === "passada" ||
          item === "passado",
      );
      if ((auxBefore || timeAround) && !isRelativeExperienceVerb(words, i)) {
        indices.push(i);
      }
      return;
    }
    if (
      infinitives.includes(word) &&
      ((words[i - 1] === "de" && words[i - 2] === "depois") ||
        words[i - 1] === "ao")
    ) {
      indices.push(i);
    }
  });
  return indices;
}

/** Marcador temporal de relato na oração ("ontem", "semana passada"). */
function hasPastTimeMarker(words: string[]): boolean {
  return words.some(
    (word, i) =>
      PAST_TIME_WORDS.includes(word) ||
      (["semana", "mes"].includes(word) &&
        ["passada", "passado"].includes(words[i + 1])) ||
      (word === "mais" && words[i + 1] === "cedo") ||
      (word === "manha" && ["de", "na", "pela", "da"].includes(words[i - 1])),
  );
}

/** Palavras sem a frase de formato: "certo ou errado" não é status. */
function wordsWithoutFormato(words: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (
      words[i] === "certo" &&
      ((words[i + 1] === "ou" && words[i + 2] === "errado") ||
        words[i + 1] === "errado")
    ) {
      result.push("certoerrado");
      i += words[i + 1] === "ou" ? 2 : 1;
      continue;
    }
    result.push(words[i]);
  }
  return result;
}

/** A oração carrega status ("que eu nunca respondi", "as erradas")? */
function hasStatusAnchor(words: string[]): boolean {
  if (wordsWithoutFormato(words).some((word) => STATUS_WORDS.includes(word))) {
    return true;
  }
  if (
    relativeExperience(words, [
      "errei",
      "acertei",
      "respondi",
      "fiz",
      "resolvi",
      // "as que eu favoritei/marquei de redes": relativa de favorito.
      "favoritei",
      "marquei",
      // Imperfeito da mesma relativa: "as que eu errava de redes".
      "errava",
      "acertava",
      "respondia",
      "fazia",
      "resolvia",
      "favoritava",
      "marcava",
    ])
  ) {
    return true;
  }
  for (let i = 0; i < words.length; i++) {
    if (
      ["nunca", "jamais"].includes(words[i]) &&
      NEVER_EXPERIENCE_WORDS.includes(words[i + 1])
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Status pedido no texto, por composição (complementa o extrator da base,
 * que não conhece "nunca respondi/visto" nem "respondidas"): nunca +
 * experiência e não/ainda não + respondidas são não respondidas, nunca
 * negação do pedido.
 */
function statusFromWords(
  words: string[],
): "erradas" | "nao_respondidas" | "favoritas" | "respondidas" | null {
  words = wordsWithoutFormato(words);
  const joined = ` ${words.join(" ")} `;
  const has = (phrase: string) => joined.includes(` ${phrase} `);
  if (
    has("nao respondidas") ||
    has("nao respondida") ||
    has("nao respondidos") ||
    has("nao respondido") ||
    has("ineditas") ||
    has("inedita") ||
    has("ineditos") ||
    has("inedito") ||
    words.some(
      (word, i) =>
        ["nunca", "jamais"].includes(word) &&
        NEVER_EXPERIENCE_WORDS.includes(words[i + 1]),
    ) ||
    has("ainda nao respondi") ||
    has("sem responder") ||
    has("novas")
  ) {
    return "nao_respondidas";
  }
  if (
    has("erradas") ||
    has("errada") ||
    has("errados") ||
    has("errado") ||
    relativeExperience(words, ["errei", "errava"]) ||
    has("meus erros")
  ) {
    return "erradas";
  }
  if (
    has("favoritas") ||
    has("favorita") ||
    has("favoritos") ||
    has("favorito") ||
    has("favoritadas") ||
    has("favoritada") ||
    has("favoritados") ||
    has("favoritado") ||
    has("marcadas") ||
    has("marcada") ||
    has("marcados") ||
    has("marcado") ||
    relativeExperience(words, ["favoritei", "marquei", "favoritava", "marcava"])
  ) {
    return "favoritas";
  }
  if (
    has("respondidas") ||
    has("respondida") ||
    has("respondidos") ||
    has("respondido") ||
    relativeExperience(words, [
      "respondi",
      "acertei",
      "respondia",
      "acertava",
      "fazia",
      "resolvia",
    ])
  ) {
    return "respondidas";
  }
  return null;
}

type StatusValue = "erradas" | "nao_respondidas" | "favoritas" | "respondidas";

interface StatusMention {
  status: StatusValue;
  /** Posição global da palavra onde o status é mencionado. */
  pos: number;
  /** Fim (exclusivo) da frase do status, na oração. */
  end: number;
}

/**
 * Status começando exatamente em `start`, com a mesma composição de
 * `statusFromWords` mas devolvendo o fim da frase: é o que permite o
 * status ser alvo de exclusão ("pula as erradas", "sem as que eu errei")
 * e ter polaridade por ocorrência, igual à fatia. "Certo ou errado" é
 * formato, não status.
 */
function matchStatusAt(
  words: string[],
  start: number,
): { status: StatusValue; end: number } | null {
  const word = words[start];
  if (!word) return null;
  if (
    word === "errado" &&
    (words[start - 1] === "certo" ||
      (words[start - 1] === "ou" && words[start - 2] === "certo"))
  ) {
    return null;
  }
  if (
    word === "nao" &&
    ["respondidas", "respondida", "respondidos", "respondido"].includes(
      words[start + 1],
    )
  ) {
    return { status: "nao_respondidas", end: start + 2 };
  }
  if (
    word === "ainda" &&
    words[start + 1] === "nao" &&
    ["respondi", "respondidas", "respondida"].includes(words[start + 2])
  ) {
    return { status: "nao_respondidas", end: start + 3 };
  }
  if (word === "sem" && words[start + 1] === "responder") {
    return { status: "nao_respondidas", end: start + 2 };
  }
  if (
    ["nunca", "jamais"].includes(word) &&
    NEVER_EXPERIENCE_WORDS.includes(words[start + 1])
  ) {
    return { status: "nao_respondidas", end: start + 2 };
  }
  if (["meus", "minhas"].includes(word) && words[start + 1] === "erros") {
    return { status: "erradas", end: start + 2 };
  }
  if (word === "que") {
    // Relativa de experiência: entre o "que" e o verbo só sujeito/
    // advérbio/auxiliar ou outro verbo de experiência ligado por "e".
    const between = new Set([
      "eu",
      "ja",
      "tambem",
      "tinha",
      "tenho",
      "havia",
      "e",
      "chutei",
      "chutava",
      "nunca",
      "jamais",
    ]);
    const verbStatus: Record<string, StatusValue> = {
      errei: "erradas",
      errado: "erradas",
      favoritei: "favoritas",
      favoritado: "favoritas",
      marquei: "favoritas",
      marcado: "favoritas",
      respondi: "respondidas",
      respondido: "respondidas",
      acertei: "respondidas",
      fiz: "respondidas",
      resolvi: "respondidas",
      // Imperfeito da mesma relativa de experiência.
      errava: "erradas",
      favoritava: "favoritas",
      marcava: "favoritas",
      respondia: "respondidas",
      acertava: "respondidas",
      fazia: "respondidas",
      resolvia: "respondidas",
    };
    let never = false;
    for (let j = start + 1; j <= Math.min(start + 5, words.length - 1); j++) {
      if (["nunca", "jamais"].includes(words[j])) never = true;
      const status = verbStatus[words[j]];
      if (status) {
        return {
          status: never ? "nao_respondidas" : status,
          end: j + 1,
        };
      }
      if (!between.has(words[j])) break;
    }
    return null;
  }
  const single: Record<string, StatusValue> = {
    erradas: "erradas",
    errada: "erradas",
    errados: "erradas",
    errado: "erradas",
    favoritas: "favoritas",
    favorita: "favoritas",
    favoritos: "favoritas",
    favorito: "favoritas",
    favoritadas: "favoritas",
    favoritada: "favoritas",
    favoritados: "favoritas",
    favoritado: "favoritas",
    marcadas: "favoritas",
    marcada: "favoritas",
    marcados: "favoritas",
    marcado: "favoritas",
    respondidas: "respondidas",
    respondida: "respondidas",
    respondidos: "respondidas",
    respondido: "respondidas",
    ineditas: "nao_respondidas",
    inedita: "nao_respondidas",
    ineditos: "nao_respondidas",
    inedito: "nao_respondidas",
    novas: "nao_respondidas",
    novos: "nao_respondidas",
  };
  const status = single[word];
  return status ? { status, end: start + 1 } : null;
}

/** Menções de status num trecho, por ocorrência e posição. */
function statusMentionsIn(
  words: string[],
  clauseOffset: number,
  spans: Array<{ start: number; end: number }> = [],
): StatusMention[] {
  const mentions: StatusMention[] = [];
  for (let i = 0; i < words.length; i++) {
    if (spans.some((span) => i >= span.start && i < span.end)) continue;
    const match = matchStatusAt(words, i);
    if (!match) continue;
    mentions.push({
      status: match.status,
      pos: clauseOffset + i,
      end: match.end,
    });
    i = match.end - 1;
  }
  return mentions;
}

const NUMBER_UNITS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  quatorze: 14,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  cem: 100,
  cento: 100,
};
const NUMBER_TENS: Record<string, number> = {
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
};

/** Número por extenso componível na posição i ("vinte e cinco" = 25). */
function spelledNumberAt(
  words: string[],
  i: number,
): { value: number; span: number } | null {
  if (NUMBER_TENS[words[i]] != null) {
    let value = NUMBER_TENS[words[i]];
    let span = 1;
    if (
      words[i + 1] === "e" &&
      NUMBER_UNITS[words[i + 2]] != null &&
      NUMBER_UNITS[words[i + 2]] < 10
    ) {
      value += NUMBER_UNITS[words[i + 2]];
      span = 3;
    }
    return { value, span };
  }
  if (NUMBER_UNITS[words[i]] != null) {
    return { value: NUMBER_UNITS[words[i]], span: 1 };
  }
  return null;
}

/**
 * Dúzia como unidade de quantidade: "uma dúzia" = 12, "meia dúzia" = 6,
 * "duas dúzias"/"2 dúzias" = 24, "dúzia de português" = 12.
 */
function duziaQuantityAt(
  words: string[],
  i: number,
): { value: number; span: number } | null {
  if (words[i] === "meia" && words[i + 1] === "duzia") {
    return { value: 6, span: 2 };
  }
  if ((words[i] === "um" || words[i] === "uma") && words[i + 1] === "duzia") {
    return { value: 12, span: 2 };
  }
  if (
    /^\d{1,2}$/.test(words[i] ?? "") &&
    ["duzia", "duzias"].includes(words[i + 1])
  ) {
    return { value: Number(words[i]) * 12, span: 2 };
  }
  const spelled = spelledNumberAt(words, i);
  if (
    spelled &&
    spelled.value > 1 &&
    ["duzia", "duzias"].includes(words[i + spelled.span])
  ) {
    return { value: spelled.value * 12, span: spelled.span + 1 };
  }
  if (words[i] === "duzia") return { value: 12, span: 1 };
  return null;
}

/** Dúzia só vira n em contexto de questões/fatia ("dúzia de ovos" não). */
function duziaQuantity(
  words: string[],
  hasSlice = false,
  taxonomy?: BankTaxonomy,
): number | null {
  for (let i = 0; i < words.length; i++) {
    const parsed = duziaQuantityAt(words, i);
    if (!parsed) continue;
    const next = words[i + parsed.span];
    const afterNext = words[i + parsed.span + 1];
    const deSlice =
      ["de", "da", "do"].includes(next) &&
      (QUESTION_NOUNS.includes(afterNext) ||
        (taxonomy
          ? clauseHasSlice(
              words.slice(i + parsed.span + 1, i + parsed.span + 4),
              taxonomy,
            )
          : hasSlice));
    const trailing =
      hasSlice && (next == null || ["ai", "so", "apenas"].includes(next));
    if (
      QUESTION_NOUNS.includes(next) ||
      QUESTION_NOUNS.includes(words[i - 1]) ||
      STATUS_WORDS.includes(next) ||
      // "uma dúzia não respondidas de redes": frase de status depois
      // da unidade é o objeto contado, igual ao status solto.
      matchStatusAt(words, i + parsed.span) != null ||
      (["de", "da", "do"].includes(next) &&
        matchStatusAt(words, i + parsed.span + 1) != null) ||
      deSlice ||
      trailing ||
      (taxonomy &&
        clauseHasSlice(
          words.slice(i + parsed.span, i + parsed.span + 2),
          taxonomy,
        ))
    ) {
      return parsed.value;
    }
  }
  return null;
}

/**
 * "4 das que eu favoritei" / "quatro das erradas" / "4 das de redes": o
 * das/dos depois do número carrega o substantivo elidido, igual ao
 * delas/deles, quando o que segue é relativa, status, substantivo de
 * questões ou fatia com preposição.
 */
function dasDosQuantityAt(words: string[], afterNumber: number): boolean {
  if (!["das", "dos"].includes(words[afterNumber])) return false;
  const next = words[afterNumber + 1];
  return (
    next === "que" ||
    ["de", "da", "do"].includes(next) ||
    STATUS_WORDS.includes(next) ||
    QUESTION_NOUNS.includes(next) ||
    matchStatusAt(words, afterNumber + 1) != null
  );
}

/**
 * Quantidade por extenso só quando o número está em contexto de questões:
 * colado no substantivo ("quinze questões", "questões: quinze") ou depois
 * de quantidade indefinida ("umas quinze de português"). "Uma sessão de
 * questões" e "tenho vinte minutos" não viram n.
 */
/** Unidade depois do número não é quantidade de questões. */
const QUANTITY_UNIT_WORDS = [
  "minutos",
  "minuto",
  "horas",
  "hora",
  "segundos",
  "segundo",
  "dias",
  "dia",
  "semanas",
  "semana",
  "meses",
  "mes",
  "anos",
  "ano",
  "paginas",
  "pagina",
];

function spelledQuantity(
  words: string[],
  hasSlice = false,
  clauses: RequestClause[] = [],
): number | null {
  // "N delas" depois de outra quantidade revisa o pedido: a última
  // forma com pronome vence ("manda quinze de português, cinco delas").
  let delasValue: number | null = null;
  for (let i = 0; i < words.length; i++) {
    const parsed = spelledNumberAt(words, i);
    if (parsed && ["delas", "deles"].includes(words[i + parsed.span])) {
      delasValue = parsed.value;
    }
  }
  if (delasValue != null) return delasValue;
  for (let i = 0; i < words.length; i++) {
    const parsed = spelledNumberAt(words, i);
    if (!parsed) continue;
    // Multiplicador de dúzia é da unidade ("uma dúzia" = 12, não 1).
    if (["duzia", "duzias"].includes(words[i + parsed.span])) continue;
    // "um/uma" sozinho é artigo, não quantidade, salvo colado no plural
    // do substantivo de forma explícita ("uma questão" = 1 é legítimo).
    const before = words.slice(Math.max(0, i - 3), i);
    const after = words.slice(i + parsed.span, i + parsed.span + 3);
    // "um simulado"/"um treino" é artigo, não n=1: só item contável conta.
    const countable = [
      "questoes",
      "questao",
      "itens",
      "item",
      "exercicios",
      "exercicio",
      // "uma perguntinha/questãozinha de redes" também é 1.
      "questaozinha",
      "perguntinha",
      "exerciciozinho",
      "itemzinho",
    ];
    const nearNoun =
      words[i] === "um" || words[i] === "uma"
        ? countable.includes(words[i + 1]) ||
          countable.includes(words[i - 1]) ||
          // "uma inédita de sintaxe" = 1: status singular é contável.
          STATUS_WORDS.includes(words[i + 1]) ||
          // "uma não respondida de redes" = 1: frase de status idem.
          matchStatusAt(words, i + 1) != null
        : [...before, ...after].some((word) => QUESTION_NOUNS.includes(word));
    const afterIndefinite = INDEFINITE_QUANTITY_WORDS.includes(words[i - 1]);
    // "quero quinze de português" / "separa oito da cebraspe": número +
    // de/da/do + fatia reconhecida, ou número colado em status.
    const beforeSlice =
      hasSlice &&
      ["de", "da", "do"].includes(words[i + parsed.span]) &&
      parsed.value > 1;
    // "cinco não respondidas de redes" / "cinco que eu errei": a frase
    // de status depois do número é o objeto contado.
    const beforeStatus =
      STATUS_WORDS.includes(words[i + parsed.span]) ||
      matchStatusAt(words, i + parsed.span) != null;
    // Número solto no fim com fatia/pedido no texto: "treino de português
    // da fgv, quinze" (oração só do número) ou "...da fgv quinze".
    // Unidade depois ("quinze minutos") nunca é n: aí o número não está
    // sozinho na oração nem é a última palavra.
    const soleClause =
      hasSlice &&
      parsed.value > 1 &&
      clauses.some(
        (clause) =>
          clause.words.length === parsed.span &&
          clause.words.every((word, j) => word === words[i + j]),
      );
    const trailing =
      hasSlice && parsed.value > 1 && i + parsed.span === words.length;
    // "cinco só" / "só cinco" no fim: o "só" fecha a quantidade.
    const soAdjacent =
      hasSlice &&
      parsed.value > 1 &&
      ((["so", "apenas"].includes(words[i + parsed.span]) &&
        (i + parsed.span + 1 === words.length ||
          ["de", "da", "do"].includes(words[i + parsed.span + 1]))) ||
        (["so", "apenas"].includes(words[i - 1]) &&
          i + parsed.span === words.length));
    // "cinco delas" / "uma delas de português": o pronome carrega o
    // substantivo elidido, então o número é quantidade sem fatia nova.
    // Idem "quatro das que eu favoritei de redes" / "uma das erradas".
    const beforeDelas =
      ["delas", "deles"].includes(words[i + parsed.span]) ||
      dasDosQuantityAt(words, i + parsed.span);
    // Número logo depois do verbo de pedido, com a fatia especificada
    // em outra oração: "manda sete, prefiro conjuntos em vez de
    // funções" é 7 de conjuntos. Unidade depois ("manda sete
    // minutos") não é quantidade de questões.
    const afterRequestVerb =
      hasSlice &&
      parsed.value > 1 &&
      (OBTAIN_IMPERATIVES.includes(words[i - 1]) ||
        DESIRE_WORDS.includes(words[i - 1]) ||
        PREFERENCE_WORDS.includes(words[i - 1])) &&
      !QUANTITY_UNIT_WORDS.includes(words[i + parsed.span]);
    if (
      nearNoun ||
      afterIndefinite ||
      beforeSlice ||
      beforeStatus ||
      beforeDelas ||
      soleClause ||
      trailing ||
      soAdjacent ||
      afterRequestVerb
    ) {
      return parsed.value;
    }
  }
  return null;
}

/**
 * Quantidade em dígitos fora do padrão do extrator da base: "manda 15 de
 * português", "umas 15 da fgv". Ano (20xx) nunca é quantidade.
 */
function digitQuantity(
  words: string[],
  hasSlice = false,
  clauses: RequestClause[] = [],
): number | null {
  // Idem dígito: "manda 10 de português, 5 delas" é 5.
  let delasValue: number | null = null;
  for (let i = 0; i < words.length; i++) {
    if (
      /^\d{1,3}$/.test(words[i]) &&
      Number(words[i]) > 0 &&
      Number(words[i]) <= 100 &&
      ["delas", "deles"].includes(words[i + 1])
    ) {
      delasValue = Number(words[i]);
    }
  }
  if (delasValue != null) return delasValue;
  for (let i = 0; i < words.length; i++) {
    if (!/^\d{1,3}$/.test(words[i])) continue;
    const value = Number(words[i]);
    if (value <= 0 || value > 100) continue;
    // Multiplicador de dúzia é da unidade ("2 dúzias" = 24, não 2).
    if (["duzia", "duzias"].includes(words[i + 1])) continue;
    if (
      INDEFINITE_QUANTITY_WORDS.includes(words[i - 1]) ||
      // "5 só" / "só 5" fechando o pedido.
      (hasSlice &&
        ["so", "apenas"].includes(words[i + 1]) &&
        (i + 2 === words.length ||
          ["de", "da", "do"].includes(words[i + 2]))) ||
      (hasSlice &&
        ["so", "apenas"].includes(words[i - 1]) &&
        i === words.length - 1) ||
      // "manda 15 de português" e "separa 8 da cebraspe".
      words[i + 1] === "de" ||
      (hasSlice && ["da", "do"].includes(words[i + 1])) ||
      QUESTION_NOUNS.includes(words[i + 1]) ||
      QUESTION_NOUNS.includes(words[i - 1]) ||
      STATUS_WORDS.includes(words[i + 1]) ||
      // "5 não respondidas de redes" / "5 que eu errei": frase de
      // status depois do número é o objeto contado, não negação.
      matchStatusAt(words, i + 1) != null ||
      // "5 delas" / "4 das que eu favoritei": pronome com o substantivo
      // elidido fecha a quantidade.
      ["delas", "deles"].includes(words[i + 1]) ||
      dasDosQuantityAt(words, i + 1) ||
      words[i + 1] === "perguntas" ||
      words[i - 1] === "perguntas" ||
      // Número solto com fatia/pedido: "treino de português da fgv, 15"
      // (oração só do número) ou no fim da frase. "15 minutos" não entra:
      // a unidade vem depois, então não é oração só do número nem fim.
      (hasSlice &&
        clauses.some(
          (clause) => clause.words.length === 1 && clause.words[0] === words[i],
        )) ||
      (hasSlice && i === words.length - 1) ||
      // "manda 7, prefiro conjuntos em vez de funções": número depois
      // do verbo de pedido, fatia especificada em outra oração.
      (hasSlice &&
        (OBTAIN_IMPERATIVES.includes(words[i - 1]) ||
          DESIRE_WORDS.includes(words[i - 1]) ||
          PREFERENCE_WORDS.includes(words[i - 1])) &&
        !QUANTITY_UNIT_WORDS.includes(words[i + 1]))
    ) {
      return value;
    }
  }
  return null;
}

function stemAt(word: string, stems: string[]): boolean {
  // Radical curto só casa a palavra inteira ("passa" não é "passada");
  // radical longo casa a família ("explica" em "explicação").
  return stems.some(
    (stem) => word === stem || (stem.length >= 6 && word.startsWith(stem)),
  );
}

function hasStem(words: string[], stems: string[]): boolean {
  return words.some((word) => stemAt(word, stems));
}

interface RequestClause {
  words: string[];
  terminator: string;
}

/**
 * Orações do pedido: pontuação e conjunções de contraste/alternativa
 * ("mas", "e não...", "e me manda...") separam escopos — é o que permite
 * negação pós-posta ("questões de português, hoje eu não quero"), pedido
 * explícito posterior vencendo negação anterior ("não quero teoria, me
 * manda questões") e cancelamento posterior ("manda questões, não quero").
 */
function splitRequestClauses(normalized: string): RequestClause[] {
  // Ponto de abreviação não é fim de oração: "d.adm"/"d.const" é uma
  // fatia só, senão o relato "errei 5 de d.adm ontem" quebra no meio e
  // o apelido vaza para o pedido seguinte.
  const text = normalized.replace(/\b([a-z])\.([a-z]{2,}\b)/g, "$1 $2");
  const parts = text.match(/[^,;.:!?]+[,;.:!?]?/g) ?? [];
  const clauses: RequestClause[] = [];
  for (const part of parts) {
    const terminator = /[,;.:!?]$/.test(part) ? part.slice(-1) : "";
    const words = part.split(/[^a-z0-9]+/).filter(Boolean);
    const groups: string[][] = [];
    let current: string[] = [];
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const next = words[i + 1];
      if (
        current.length > 0 &&
        (["mas", "porem", "contudo"].includes(word) ||
          (word === "e" &&
            // "não é para incluir redes" / "não é preciso incluir
            // redes": o "é" é cópula, não "e para/preciso" abrindo
            // oração nova.
            !(
              ["para", "preciso"].includes(next) &&
              ["nao", "nunca", "jamais"].includes(current[current.length - 1])
            ) &&
            [
              "nao",
              "me",
              "eu",
              "manda",
              "quero",
              "prefiro",
              "agora",
              "hoje",
              "dispenso",
              "deixa",
              "cancela",
              "esquece",
              "para",
              "chega",
              "poupa",
              "passo",
              // Obtenção/desejo depois do "e" abre oração nova: é o que
              // permite "cancela as de redes e separa umas de segurança".
              "separa",
              "joga",
              "arruma",
              "arranja",
              "pega",
              "busca",
              "libera",
              "bota",
              "traz",
              "solta",
              "passa",
              "monta",
              "prepara",
              "gera",
              "cria",
              "envia",
              "bora",
              "vamos",
              "preciso",
              "queria",
            ].includes(next)))
      ) {
        groups.push(current);
        current = [];
        continue;
      }
      current.push(word);
    }
    if (current.length > 0) groups.push(current);
    groups.forEach((group, index) => {
      clauses.push({
        words: group,
        terminator: index === groups.length - 1 ? terminator : "",
      });
    });
  }
  return clauses.filter((clause) => clause.words.length > 0);
}

/**
 * Afirmação de estado/opinião sobre uma fatia: autoavaliação ("sou
 * bom/fraco em redes", "em redes eu vou bem"), domínio ("redes eu já
 * domino/sei/entendo", "não conheço redes"), dificuldade nominal
 * ("minha maior dificuldade é probabilidade", "o problema é sintaxe",
 * "redes não é problema", "redes é meu ponto forte") e facilidade
 * opinada ("probabilidade tá tranquilo pra mim", "acho sintaxe
 * difícil"), cansaço/aversão ("cansei de redes", "tô cansado de
 * redes", "não aguento mais redes", "redes me cansa", "tô de saco
 * cheio de redes", "redes me dá sono/preguiça", "redes me enche o
 * saco", "sinto uma aversão enorme a redes", "tenho/tô com medo de
 * redes") e facilidade/domínio habitual ("redes é moleza
 * pra mim", "eu gabarito redes"). É escopo ignorado igual ao relato:
 * a fatia, quantidade,
 * status, ano, banca, formato e modo dela não vazam para o pedido de
 * outra oração, em qualquer ordem e sob subordinada ("porque/como/já
 * que sou fraco em redes, manda 6 de nuvem"). Pedido governando o
 * predicado não é estado ("quero ficar bom em redes", "manda questões
 * boas de redes" seguem pedido/meta); relativa que especifica o
 * pedido também não ("questões que eu já sei de redes, manda 6",
 * "questões em que sou bom de redes, manda 6").
 */
const STATE_ASSESSMENT_ADJECTIVES = [
  "bom",
  "boa",
  "bons",
  "boas",
  "fraco",
  "fraca",
  "fracos",
  "fracas",
  "forte",
  "fortes",
  "ruim",
  "ruins",
  "pessimo",
  "pessima",
  "otimo",
  "otima",
  "excelente",
  "excelentes",
  "horrivel",
  "terrivel",
  "mediano",
  "mediana",
  "regular",
  "razoavel",
  "seguro",
  "segura",
  "inseguro",
  "insegura",
  "confiante",
  "perdido",
  "perdida",
  "travado",
  "travada",
  "afiado",
  "afiada",
  "enferrujado",
  "enferrujada",
  "preparado",
  "preparada",
  "despreparado",
  "despreparada",
  "fera",
  "craque",
  "alto",
  "alta",
  "baixo",
  "baixa",
  "melhor",
  "pior",
  "bem",
  "mal",
];
const STATE_EASE_ADJECTIVES = [
  "facil",
  "faceis",
  "dificil",
  "dificeis",
  "tranquilo",
  "tranquila",
  "tranquilos",
  "tranquilas",
  "complicado",
  "complicada",
  "complexo",
  "complexa",
  "simples",
  "puxado",
  "puxada",
  "leve",
  "leves",
  "pesado",
  "pesada",
  "chato",
  "chata",
  // Facilidade dita pelo substantivo: "redes é moleza pra mim",
  // "sintaxe é fichinha/barbada" — predicado nominal da mesma classe.
  // "Saco" é o predicado nominal de aversão da mesma posição:
  // "probabilidade é saco", "probabilidade saco".
  "moleza",
  "fichinha",
  "barbada",
  "saco",
];
/**
 * Cansaço/aversão como predicado: "tô cansado/enjoado/farto de redes".
 * Desanimado/travado são o mesmo predicado de estado ("fico travado
 * quando aparece funções", "tô desanimado com pontuação", fragmento
 * "travado em funções"): entram aqui para valerem também no fragmento
 * sem cópula, no deixa + adjetivo e no predicado anafórico, não só na
 * autoavaliação com cópula.
 */
const STATE_FATIGUE_ADJECTIVES = [
  "cansado",
  "cansada",
  "enjoado",
  "enjoada",
  "farto",
  "farta",
  "cheio",
  "cheia",
  "saturado",
  "saturada",
  "exausto",
  "exausta",
  "esgotado",
  "esgotada",
  "desanimado",
  "desanimada",
  "travado",
  "travada",
];
const STATE_PREDICATE_ADJECTIVES = [
  ...STATE_ASSESSMENT_ADJECTIVES,
  ...STATE_EASE_ADJECTIVES,
  ...STATE_FATIGUE_ADJECTIVES,
];
/**
 * Cansaço/aversão/afeto e domínio habitual em primeira pessoa: "cansei
 * de redes", "enjoei de redes", "não aguento mais redes", "odeio/amo
 * redes", "eu gabarito redes". É afirmação de estado como "sou fraco
 * em redes": a fatia dela não vaza para o pedido de outra oração, em
 * qualquer ordem, colada ou sob subordinada. O infinitivo sob desejo
 * continua meta ("quero gabaritar redes" retoma redes), e a relativa
 * que especifica o pedido também ("questões que eu gabarito de
 * redes"). Tolerância negada com objeto direto é aversão ("não
 * suporto redes"); com "que venha/apareça" é recusa de aparecimento
 * e segue a lógica de exclusão, não esta.
 */
const STATE_FATIGUE_VERBS = [
  "cansei",
  "enjoei",
  "fartei",
  "enchi",
  "saturei",
  "esgotei",
  "canso",
  "enjoo",
  "cansando",
  "enjoando",
];
const STATE_AVERSION_VERBS = [
  "odeio",
  "detesto",
  "abomino",
  "amo",
  "adoro",
  "gosto",
  "curto",
  "odiando",
  "detestando",
  "amando",
  "adorando",
  "gostando",
  // Desanimar em primeira pessoa é a mesma cabeça: "desanimo com
  // pontuação", "quando aparece pontuação eu desanimo", imperfeito e
  // perfeito idem ("desanimava/desanimei com pontuação").
  "desanimo",
  "desanimando",
  "desanimava",
  "desanimei",
  // Imperfeito da mesma classe: "odiava/gostava de redes".
  "odiava",
  "detestava",
  "amava",
  "adorava",
  "gostava",
  "curtia",
  // Evitação em primeira pessoa, presente/imperfeito/perfeito: "eu
  // evito/evitava redes", "eu fujo/fugia de redes", "eu pulo/pulava
  // redes", "eu ignoro/ignorava redes". É afirmação de hábito/estado,
  // não o imperativo de exclusão ("evita/pula/ignora/foge de redes",
  // que segue a lógica de span): a fatia dela não vaza para o pedido
  // de outra oração, e a relativa que especifica o pedido ("questões
  // que eu evitava de redes") continua especificação.
  "evito",
  "evitava",
  "evitei",
  "fujo",
  "fugia",
  "fugi",
  "pulo",
  "pulava",
  "pulei",
  "ignoro",
  "ignorava",
  "ignorei",
];
const STATE_TOLERANCE_VERBS = [
  "aguento",
  "suporto",
  "tolero",
  "engulo",
  "aguentando",
  "suportando",
  "tolerando",
];
/** Domínio habitual no presente, como "domino": "eu gabarito redes". */
const STATE_HABITUAL_MASTERY_VERBS = ["gabarito"];
const STATE_EMOTION_VERBS = [
  ...STATE_FATIGUE_VERBS,
  ...STATE_AVERSION_VERBS,
  ...STATE_TOLERANCE_VERBS,
  ...STATE_HABITUAL_MASTERY_VERBS,
];
/**
 * Efeito da fatia sobre o aluno, sujeito topicalizado: "redes me
 * cansa/enjoa/irrita", "redes cansa", "redes me deixa cansado".
 * Desanimar/travar são cabeças da mesma classe ("pontuação me
 * desanima", "funções me travam"), e o imperfeito é o mesmo paradigma
 * ("atos me cansava/entediava/desanimava").
 */
const STATE_EFFECT_VERBS = [
  "cansa",
  "cansam",
  "enjoa",
  "enjoam",
  "irrita",
  "irritam",
  "estressa",
  "estressam",
  "entedia",
  "entediam",
  "aborrece",
  "aborrecem",
  "satura",
  "saturam",
  "desgasta",
  "desgastam",
  "esgota",
  "esgotam",
  "chateia",
  "chateiam",
  "apavora",
  "apavoram",
  "assusta",
  "assustam",
  "enoja",
  "enojam",
  "desanima",
  "desanimam",
  "desanimou",
  "desanimaram",
  "trava",
  "travam",
  "travou",
  "travaram",
  // Imperfeito do mesmo efeito.
  "cansava",
  "cansavam",
  "enjoava",
  "enjoavam",
  "irritava",
  "irritavam",
  "estressava",
  "estressavam",
  "entediava",
  "entediavam",
  "aborrecia",
  "aborreciam",
  "saturava",
  "saturavam",
  "desgastava",
  "desgastavam",
  "esgotava",
  "esgotavam",
  "chateava",
  "chateavam",
  "apavorava",
  "apavoravam",
  "assustava",
  "assustavam",
  "enojava",
  "enojavam",
  "desanimava",
  "desanimavam",
  "travava",
  "travavam",
];
const STATE_EFFECT_GERUNDS = [
  "cansando",
  "enjoando",
  "irritando",
  "estressando",
  "entediando",
  "aborrecendo",
  "saturando",
  "desgastando",
  "esgotando",
  "chateando",
  "apavorando",
  "assustando",
  "enojando",
  "desanimando",
  "travando",
];
/**
 * Aversão dita pelo substantivo, nas construções da mesma classe:
 * efeito da fatia ("redes me dá sono/preguiça/tédio/enjoo", "redes me
 * enche o saco", "redes me deixa com preguiça"), dá impessoal ("dá uma
 * preguiça de redes", "dá preguiça só de pensar em redes"), onset ("me
 * bate uma preguiça de redes", "bate um sono com redes"), nominal com
 * artigo/adjetivo ("sinto/tenho uma aversão enorme a redes", "um
 * cansaço/tédio enorme de redes", "que preguiça de redes", "meu maior
 * medo é redes", "a preguiça que eu tenho de redes é enorme") e
 * experienciador em qualquer tempo/aspecto ("tenho/sinto/tô com
 * pavor/medo/horror/nojo/preguiça de redes", "estou sentindo/tenho
 * sentido preguiça de redes", "eu tinha/sentia medo de redes", "sempre
 * tive pavor de redes", "venho tendo medo de redes", "criei/desenvolvi
 * aversão a redes") e o nominal idiomático "saco" nas mesmas posições
 * ("que saco de redes", "redes, que saco", "redes é um saco", "não
 * tenho saco pra redes"). O substantivo sozinho não afirma nada
 * ("manda questões de medo" segue pedido); quem afirma é a construção
 * com objeto — preposicional, sob "quando aparece/cai/vejo redes" ou
 * sujeito posposto sem preposição ("me deixa com tédio redes").
 */
const STATE_AVERSION_NOUNS = [
  "cansaco",
  "tedio",
  "aversao",
  "sono",
  "preguica",
  "enjoo",
  "pavor",
  "medo",
  "horror",
  "nojo",
  "receio",
  "temor",
  "repulsa",
  "asco",
  "antipatia",
  "fobia",
  "raiva",
  "irritacao",
  "estresse",
  "ansiedade",
  "vergonha",
  "panico",
  "odio",
  "desgosto",
  // "me dá um desânimo quando aparece licitações", "que desânimo de
  // pontuação", "tenho/tô com desânimo de pontuação": mesma cabeça
  // nominal, nas mesmas construções.
  "desanimo",
  "saco",
];
/** Intensificador do nominal, antes ou depois: "uma enorme aversão". */
const STATE_AVERSION_ADJECTIVES = [
  "enorme",
  "grande",
  "imenso",
  "imensa",
  "gigante",
  "absurdo",
  "absurda",
  "tremendo",
  "tremenda",
  "profundo",
  "profunda",
  "intenso",
  "intensa",
  "danado",
  "danada",
  "descomunal",
  "imensuravel",
  "terrivel",
  "horrivel",
  "monstro",
  "monstra",
  "baita",
  "maior",
  "pior",
  "desgracado",
  "desgracada",
  "maldito",
  "maldita",
  "insuportavel",
  "paralisante",
  "incontrolavel",
  "ridiculo",
  "ridicula",
];
/**
 * Experienciador direto do nominal, presente/passado/aquisição:
 * "tenho/tinha/tive medo", "sinto/sentia/senti aversão", "criei/
 * desenvolvi/peguei aversão". Auxiliar + gerúndio/particípio ("estou
 * sentindo", "tenho sentido", "venho tendo") e estar/ficar com
 * ("tô/ando/fiquei com preguiça") são o mesmo paradigma, em
 * experiencerAversionEnd.
 */
const STATE_EXPERIENCER_VERBS = [
  "tenho",
  "tinha",
  "tive",
  "sinto",
  "sentia",
  "senti",
  "criei",
  "desenvolvi",
  "peguei",
  "adquiri",
  "ter",
  "sentir",
  "sentindo",
  "tendo",
];
/** Onset do nominal: "me bate uma preguiça de redes", "vem um sono". */
const STATE_ONSET_VERBS = [
  "bate",
  "batem",
  "bateu",
  "bateram",
  "batendo",
  "vem",
  "veio",
  "vieram",
  // Imperfeito do mesmo onset: "me batia um tédio quando aparecia
  // redes", "vinha uma preguiça de redes".
  "batia",
  "batiam",
  "vinha",
  "vinham",
];
/**
 * "X me deixa com preguiça/sono": efeito com nominal sob "com". O
 * imperfeito é o mesmo paradigma: "atos me deixava com tédio",
 * "funções me deixavam com preguiça" — também no deixa + adjetivo
 * ("me deixava cansado/desanimado/travado").
 */
const STATE_LEAVE_WITH_VERBS = [
  "deixa",
  "deixam",
  "deixou",
  "deixaram",
  "deixando",
  "deixe",
  "deixem",
  "deixava",
  "deixavam",
];
/** "X me dá/causa/provoca/traz/gera sono": efeito com objeto nominal. */
const STATE_EFFECT_GIVE_VERBS = [
  "da",
  "dao",
  "deu",
  "deram",
  "causa",
  "causam",
  "causou",
  "provoca",
  "provocam",
  "provocou",
  "traz",
  "trazem",
  "trouxe",
  "gera",
  "geram",
  "gerou",
  "passa",
  "passam",
  "passou",
  "desperta",
  "despertam",
  "despertou",
  "dando",
  "causando",
  "provocando",
  "trazendo",
  "gerando",
  "passando",
  // Imperfeito do mesmo efeito: "atos me dava tédio", "redes me
  // causava/provocava/trazia preguiça".
  "dava",
  "davam",
  "causava",
  "causavam",
  "provocava",
  "provocavam",
  "trazia",
  "traziam",
  "gerava",
  "geravam",
  "passava",
  "passavam",
  "despertava",
  "despertavam",
];
/** "X me enche o saco" (e "me enche de tédio"). */
const STATE_FILL_SACO_VERBS = [
  "enche",
  "enchem",
  "encheu",
  "enchendo",
  "encher",
  "enchia",
  "enchiam",
];
/**
 * Conhecimento/domínio em primeira pessoa, presente e imperfeito do
 * mesmo paradigma: "eu sei/sabia redes", "eu conheço/conhecia redes",
 * "eu domino/dominava redes". O imperfeito afirma o estado passado e
 * a fatia dele não vaza para o pedido seguinte, igual ao presente.
 */
const STATE_KNOWLEDGE_VERBS = [
  "domino",
  "sei",
  "entendo",
  "conheco",
  "manjo",
  "dominava",
  "sabia",
  "entendia",
  "conhecia",
  "manjava",
];
/**
 * Desempenho adverbial, presente, imperfeito e perfeito: "eu vou/ia
 * bem/mal em redes", "eu andava/mandava/vinha bem em redes", "eu me
 * saía mal em redes" e o relato fechado do mesmo paradigma ("fui
 * mal/bem/ótimo/péssimo em redes", "andei/mandei bem em redes", "me
 * saí mal em redes"). Só com avaliação colada e preposição ao redor
 * é estado/relato; "fui pra redes" e "fui bem" (concordância) não são.
 */
const STATE_PERFORMANCE_VERBS = [
  "vou",
  "mando",
  "saio",
  "ando",
  "venho",
  "ia",
  "mandava",
  "saia",
  "andava",
  "vinha",
  "fui",
  "andei",
  "mandei",
  "sai",
  "vim",
];

/**
 * Fim do predicado de desempenho a partir de `from` (logo depois do
 * verbo, ou do "indo" do progressivo): intensificador opcional e a
 * avaliação ("muito mal", "super bem", "ótimo", "péssimo", "melhor").
 * -1 sem avaliação colada — é o que separa "fui mal em redes" de
 * "fui pra redes"/"fui direto pra nuvem".
 */
function performancePredicateEnd(words: string[], from: number): number {
  let i = from;
  for (;;) {
    if (["muito", "super", "meio", "bastante", "tao"].includes(words[i])) {
      i++;
      continue;
    }
    // "bem" intensifica a avaliação seguinte ("fui bem mal/ótimo");
    // sozinho ele é a própria avaliação ("fui bem em redes").
    if (
      words[i] === "bem" &&
      STATE_ASSESSMENT_ADJECTIVES.includes(words[i + 1]) &&
      words[i + 1] !== "bem"
    ) {
      i++;
      continue;
    }
    break;
  }
  return STATE_ASSESSMENT_ADJECTIVES.includes(words[i]) ? i + 1 : -1;
}
/**
 * Sofrimento/travar em primeira pessoa, presente, imperfeito e
 * perfeito: "eu sofro/sofria com redes", "eu travava/apanhava/
 * penava/patinava em redes" e o relato fechado ("travei em redes",
 * "sofri com redes", "apanhei em redes").
 */
const STATE_STRUGGLE_VERBS = [
  "travo",
  "sofro",
  "apanho",
  "peno",
  "patino",
  "travava",
  "sofria",
  "apanhava",
  "penava",
  "patinava",
  "travei",
  "sofri",
  "apanhei",
  "penei",
  "patinei",
];
/**
 * Confundir/misturar, presente, imperfeito e perfeito: "eu
 * confundo/confundia redes com segurança", "eu misturava/misturei
 * redes com segurança" — os dois argumentos são do relato/estado,
 * nenhum vaza para o pedido.
 */
const STATE_CONFUSE_VERBS = [
  "confundo",
  "misturo",
  "confundia",
  "misturava",
  "confundi",
  "misturei",
];
/** Reflexivo de enrolar/perder/confundir: "eu me perdia/perdi em redes". */
const STATE_REFLEXIVE_STRUGGLE_VERBS = [
  "enrolo",
  "perco",
  "confundo",
  "enrolava",
  "perdia",
  "confundia",
  "enrolei",
  "perdi",
  "confundi",
];
/**
 * Adiamento em primeira pessoa: "eu deixo/deixava redes pra depois",
 * "eu deixava pra depois as de redes". É hábito afirmado, não o
 * imperativo de adiamento ("deixa redes pra depois", recusa com alvo).
 */
const STATE_POSTPONE_VERBS = ["deixo", "deixava", "deixei"];
const STATE_DIFFICULTY_NOUNS = [
  "dificuldade",
  "dificuldades",
  "facilidade",
  "facilidades",
  "problema",
  "problemas",
  "fraqueza",
  "forca",
];
const STATE_FILLERS = new Set([
  "o",
  "a",
  "os",
  "as",
  "um",
  "uma",
  "uns",
  "umas",
  "que",
  "eu",
  "ja",
  "ainda",
  "nao",
  "nunca",
  "jamais",
  "tambem",
  "porque",
  "como",
  "pois",
  "e",
  "hoje",
  "agora",
  "isso",
  "esse",
  "essa",
  "este",
  "me",
  "pra",
  "para",
  "mim",
  "muito",
  "bem",
  "mais",
  "menos",
  "tao",
  "bastante",
  "meio",
]);

/**
 * Sintagma nominal de aversão a partir de `start`, devolvendo o índice
 * logo depois dele (ou -1): artigo/possessivo e quantificador/
 * intensificador opcionais dos dois lados do substantivo ("uma
 * aversão enorme", "um enorme tédio", "muita preguiça", "um pouco de
 * medo", "pavor").
 */
function aversionNounPhraseEnd(words: string[], start: number): number {
  let i = start;
  if (
    ["um", "uma"].includes(words[i]) &&
    ["pouco", "pouquinho", "tanto", "pingo", "tiquinho"].includes(
      words[i + 1],
    ) &&
    words[i + 2] === "de"
  ) {
    i += 3;
  } else if (
    [
      "um",
      "uma",
      "uns",
      "umas",
      "o",
      "a",
      "os",
      "as",
      "meu",
      "minha",
      "meus",
      "minhas",
    ].includes(words[i])
  ) {
    i++;
    // Artigo + possessivo empilhados: "o meu medo de redes".
    if (["meu", "minha", "meus", "minhas"].includes(words[i])) i++;
  }
  while (
    [
      "muito",
      "muita",
      "muitos",
      "muitas",
      "bastante",
      "tanto",
      "tanta",
      // Quantificador nulo/indefinido também governa o nominal:
      // "tenho zero/nenhuma/alguma preguiça de redes".
      "zero",
      "nenhum",
      "nenhuma",
      "pouco",
      "pouca",
      "algum",
      "alguma",
      "qualquer",
      // "com mais preguiça", "tenho mais desânimo de redes".
      "mais",
      "menos",
      ...STATE_AVERSION_ADJECTIVES,
    ].includes(words[i])
  ) {
    i++;
  }
  if (!STATE_AVERSION_NOUNS.includes(words[i])) return -1;
  i++;
  for (;;) {
    if (STATE_AVERSION_ADJECTIVES.includes(words[i]) || words[i] === "demais") {
      i++;
      continue;
    }
    // Intensificador posposto: "preguiça pra/do caramba de redes".
    if (
      ["pra", "para", "do"].includes(words[i]) &&
      words[i + 1] === "caramba"
    ) {
      i += 2;
      continue;
    }
    return i;
  }
}

/**
 * Advérbio entre o verbo de efeito e o predicado não quebra a
 * construção: "redes me deixa sempre/logo/até/já/muito com tédio",
 * "me dá sempre preguiça", "me enche sempre o saco", "me bate sempre
 * um tédio de redes". O progressivo é o mesmo slot: "funções me deixa
 * cada vez mais com preguiça/cansado", "me dá cada vez mais preguiça",
 * "me deixa mais e mais com tédio", "me deixa aos poucos com sono".
 * É um slot da construção, não frase decorada.
 */
const STATE_ADVERBS = [
  "sempre",
  "logo",
  "ja",
  "ate",
  "muito",
  "ainda",
  "tambem",
  "bem",
  "bastante",
  "demais",
  "meio",
  "tao",
  "super",
  "quase",
  "realmente",
  "simplesmente",
  "geralmente",
  "normalmente",
  "frequentemente",
  "raramente",
  "direto",
  "mais",
  "menos",
  "progressivamente",
];

function skipStateAdverbs(words: string[], from: number): number {
  let i = from;
  for (;;) {
    if (words[i] === "de" && words[i + 1] === "novo") {
      i += 2;
      continue;
    }
    // Progressivo composto: "cada vez (mais/menos)", "mais e mais",
    // "aos poucos", "pouco a pouco" moram no mesmo slot do advérbio.
    if (words[i] === "cada" && words[i + 1] === "vez") {
      i += 2;
      if (["mais", "menos"].includes(words[i])) i++;
      continue;
    }
    if (
      (words[i] === "mais" || words[i] === "menos") &&
      words[i + 1] === "e" &&
      words[i + 2] === words[i]
    ) {
      i += 3;
      continue;
    }
    if (words[i] === "aos" && words[i + 1] === "poucos") {
      i += 2;
      continue;
    }
    if (
      words[i] === "pouco" &&
      words[i + 1] === "a" &&
      words[i + 2] === "pouco"
    ) {
      i += 3;
      continue;
    }
    if (STATE_ADVERBS.includes(words[i])) {
      i++;
      continue;
    }
    return i;
  }
}

/** Nominal de aversão depois de advérbio(s): "me dá sempre preguiça". */
function aversionNounPhraseEndAfterAdverbs(
  words: string[],
  start: number,
): number {
  return aversionNounPhraseEnd(words, skipStateAdverbs(words, start));
}

/**
 * "X me deixa (sempre) com preguiça": fim do sintagma nominal, ou -1.
 * O advérbio mora entre o verbo e o "com", em qualquer tempo do verbo.
 */
function leaveWithAversionEnd(words: string[], i: number): number {
  if (!STATE_LEAVE_WITH_VERBS.includes(words[i])) return -1;
  const comAt = skipStateAdverbs(words, i + 1);
  if (words[comAt] !== "com") return -1;
  return aversionNounPhraseEnd(words, comAt + 1);
}

/**
 * "X me deixa (sempre) cansado/de saco cheio": fim do predicado, ou -1.
 * Mesma construção do deixa-com, com adjetivo de cansaço no lugar do
 * sintagma nominal.
 */
function leaveFatigueEnd(words: string[], i: number): number {
  if (!STATE_LEAVE_WITH_VERBS.includes(words[i])) return -1;
  const at = skipStateAdverbs(words, i + 1);
  if (STATE_FATIGUE_ADJECTIVES.includes(words[at])) return at + 1;
  if (
    words[at] === "de" &&
    words[at + 1] === "saco" &&
    words[at + 2] === "cheio"
  ) {
    return at + 3;
  }
  return -1;
}

/**
 * Conteúdo nu logo depois do predicado: sujeito posposto sem
 * preposição ("me deixa com tédio probabilidade", "me bate um tédio
 * probabilidade", "dá preguiça probabilidade", "que saco
 * probabilidade", "é um saco probabilidade"). Advérbio/tempo entre o
 * predicado e o sujeito não quebra ("com tédio sempre
 * probabilidade"); pedido, desejo, número, conector e preposição
 * (tratada à parte) não são sujeito — "que preguiça manda redes"
 * colado continua pedido de redes, e "me deixa com tédio hoje, manda
 * probabilidade" não afirma fatia nenhuma.
 */
function bareContentAfter(words: string[], from: number): boolean {
  let i = skipStateAdverbs(words, from);
  while (["hoje", "agora", "mesmo"].includes(words[i])) {
    i = skipStateAdverbs(words, i + 1);
  }
  const word = words[i];
  if (word == null || STATE_FILLERS.has(word)) return false;
  if (
    OBTAIN_IMPERATIVES.includes(word) ||
    DESIRE_WORDS.includes(word) ||
    PREFERENCE_WORDS.includes(word) ||
    /^\d{1,3}$/.test(word) ||
    [
      "e",
      "mas",
      "porque",
      "pois",
      "que",
      "quando",
      "se",
      "como",
      "ou",
      "nem",
      "de",
      "da",
      "do",
      "das",
      "dos",
      "a",
      "ao",
      "as",
      "aos",
      "por",
      "pelo",
      "pela",
      "com",
      "em",
      "no",
      "na",
      "nos",
      "nas",
      "pra",
      "para",
      "contra",
      "esta",
      "ta",
      "sao",
      "era",
      "eram",
      "parece",
      "parecem",
    ].includes(word)
  ) {
    return false;
  }
  return true;
}

/**
 * Cauda de predicado anafórico (sem objeto próprio; o sujeito é o
 * tópico topicalizado na oração anterior): só advérbio/tempo ou
 * subordinada temporal sem objeto ("redes, me bate um tédio quando
 * aparece, manda nuvem", "redes, que saco quando aparece"). Com
 * objeto próprio depois do verbo da subordinada ("quando aparece
 * sintaxe") o predicado afirma a fatia dele e o fragmento anterior
 * continua podendo especificar o pedido.
 */
function aversionTailAfter(words: string[], from: number): boolean {
  let i = skipStateAdverbs(words, from);
  while (
    ["hoje", "agora", "mesmo", "nisso", "disso", "isso"].includes(words[i]) ||
    (["pra", "para"].includes(words[i]) && words[i + 1] === "mim")
  ) {
    i = skipStateAdverbs(words, i + (words[i + 1] === "mim" ? 2 : 1));
  }
  if (i >= words.length) return true;
  if (["quando", "se"].includes(words[i])) {
    let j = i + 1;
    while (
      ["eu", "ele", "ela", "voce", "me", "te"].includes(words[j]) ||
      STATE_ADVERBS.includes(words[j])
    ) {
      j++;
    }
    const verb = words[j];
    if (
      verb == null ||
      STATE_FILLERS.has(verb) ||
      OBTAIN_IMPERATIVES.includes(verb) ||
      DESIRE_WORDS.includes(verb) ||
      PREFERENCE_WORDS.includes(verb) ||
      QUESTION_NOUNS.includes(verb) ||
      /^\d{1,3}$/.test(verb)
    ) {
      return false;
    }
    let k = skipStateAdverbs(words, j + 1);
    while (["hoje", "agora", "mesmo"].includes(words[k])) {
      k = skipStateAdverbs(words, k + 1);
    }
    return k >= words.length;
  }
  return words
    .slice(i)
    .every((word) =>
      [
        "mais",
        "muito",
        "demais",
        "ja",
        "sempre",
        "bem",
        "hoje",
        "agora",
        "nisso",
        "disso",
        "isso",
        "pra",
        "para",
        "mim",
        "tambem",
        "logo",
        "ainda",
        "ate",
      ].includes(word),
    );
}

/**
 * Objeto/complemento do nominal logo depois dele: preposicional
 * ("aversão enorme a/às redes", "medo de redes", "saco pra redes"),
 * oracional ("medo que caia redes", "a preguiça que eu tenho de
 * redes"), temporal/condicional ("dá preguiça quando aparece/cai/vejo
 * redes", "me bate um tédio quando surge redes"), de pensamento ("dá
 * preguiça só de pensar em redes", "preguiça pensando em redes"),
 * efeito sobre o aluno ("que preguiça me dá redes") e sujeito
 * posposto sem preposição ("me deixa com tédio redes", "que saco
 * redes"). Subordinada sem objeto ("dá preguiça quando aparece,
 * manda redes") e nominal sem objeto ("que saco, manda redes") não
 * afirmam fatia nenhuma.
 */
function aversionObjectAfter(words: string[], end: number): boolean {
  let i = skipStateAdverbs(words, end);
  while (["mesmo", "hoje", "agora"].includes(words[i])) {
    i = skipStateAdverbs(words, i + 1);
  }
  // Cabeça genérica com a fatia no complemento: "me desanima esse
  // negócio/coisa/assunto/tema/matéria de redes", "desanima muito
  // questão/treino de redes", "desanimam demais as questões de
  // redes", "desanima demais as de redes". A cabeça sozinha, sem
  // complemento ("me desanima esse negócio"), não afirma fatia.
  {
    let headAt = i;
    if (
      [
        "esse",
        "essa",
        "este",
        "esta",
        "esses",
        "essas",
        "aquele",
        "aquela",
        "o",
        "a",
        "os",
        "as",
        "um",
        "uma",
        "uns",
        "umas",
        "meu",
        "minha",
      ].includes(words[headAt])
    ) {
      headAt++;
    }
    if (
      [
        "negocio",
        "coisa",
        "assunto",
        "tema",
        "materia",
        "topico",
        "parte",
        "conteudo",
        "disciplina",
        "banca",
        "prova",
        ...QUESTION_NOUNS,
      ].includes(words[headAt])
    ) {
      let prepAt = headAt + 1;
      while (["ai", "mesmo"].includes(words[prepAt])) prepAt++;
      if (
        ["de", "da", "do", "das", "dos", "em", "no", "na"].includes(
          words[prepAt],
        ) &&
        words[prepAt + 1] != null &&
        !STATE_FILLERS.has(words[prepAt + 1]) &&
        !OBTAIN_IMPERATIVES.includes(words[prepAt + 1])
      ) {
        return true;
      }
    } else if (
      headAt > i &&
      ["de", "da", "do", "das", "dos"].includes(words[headAt]) &&
      words[headAt + 1] != null &&
      !STATE_FILLERS.has(words[headAt + 1])
    ) {
      // Substantivo elidido: "desanima demais as de redes".
      return true;
    }
  }
  // Subordinada temporal/condicional com objeto: "dá preguiça quando
  // aparece/cai/surge redes", "me bate um tédio quando vejo/olho pra
  // redes", "tenho preguiça se aparece questão de redes". O verbo da
  // subordinada é slot aberto (aparecer/cair/ver e família); pedido
  // dentro dela ("quando manda redes") não é objeto do nominal, e
  // subordinada sem conteúdo depois do verbo ("quando aparece, manda
  // redes") não afirma fatia.
  if (["quando", "se"].includes(words[i])) {
    let j = i + 1;
    while (
      ["eu", "ele", "ela", "voce", "me", "te"].includes(words[j]) ||
      STATE_ADVERBS.includes(words[j])
    ) {
      j++;
    }
    const verb = words[j];
    if (
      verb == null ||
      STATE_FILLERS.has(verb) ||
      OBTAIN_IMPERATIVES.includes(verb) ||
      DESIRE_WORDS.includes(verb) ||
      PREFERENCE_WORDS.includes(verb) ||
      QUESTION_NOUNS.includes(verb) ||
      /^\d{1,3}$/.test(verb)
    ) {
      return false;
    }
    let objectAt = skipStateAdverbs(words, j + 1);
    while (
      ["eu", "me", "te", "hoje", "agora", "mesmo"].includes(words[objectAt])
    ) {
      objectAt = skipStateAdverbs(words, objectAt + 1);
    }
    if (
      [
        "de",
        "da",
        "do",
        "em",
        "no",
        "na",
        "pra",
        "para",
        "a",
        "ao",
        "com",
      ].includes(words[objectAt])
    ) {
      objectAt++;
    }
    if (["o", "a", "os", "as", "um", "uma"].includes(words[objectAt])) {
      objectAt++;
    }
    const object = words[objectAt];
    return (
      object != null &&
      !STATE_FILLERS.has(object) &&
      !OBTAIN_IMPERATIVES.includes(object) &&
      !DESIRE_WORDS.includes(object) &&
      !PREFERENCE_WORDS.includes(object) &&
      !/^\d{1,3}$/.test(object)
    );
  }
  // "só de pensar/falar/ver em redes", "só pensando em redes".
  if (["so", "apenas"].includes(words[i])) {
    if (
      ["de", "da", "do", "em", "no", "na"].includes(words[i + 1]) &&
      words[i + 2] != null &&
      !STATE_FILLERS.has(words[i + 2])
    ) {
      return true;
    }
    i++;
  }
  if (
    [
      "pensando",
      "falando",
      "olhando",
      "lembrando",
      "vendo",
      "ouvindo",
      "estudando",
      "lendo",
      "revisando",
    ].includes(words[i]) &&
    ["em", "no", "na", "de", "da", "do", "a"].includes(words[i + 1]) &&
    words[i + 2] != null &&
    !STATE_FILLERS.has(words[i + 2])
  ) {
    return true;
  }
  // Complemento oracional: "medo que caia/apareça redes", relativa do
  // experienciador "a preguiça que eu tenho de redes". Pedido logo
  // depois do "que" não é complemento ("tenho medo que manda redes").
  if (words[i] === "que") {
    let j = i + 1;
    if (["eu", "ele", "ela", "voce"].includes(words[j])) j++;
    if (
      words[j] === "me" &&
      (STATE_EFFECT_GIVE_VERBS.includes(words[j + 1]) ||
        STATE_ONSET_VERBS.includes(words[j + 1]) ||
        STATE_LEAVE_WITH_VERBS.includes(words[j + 1]))
    ) {
      const leaveEnd = leaveWithAversionEnd(words, j + 1);
      return (
        bareContentAfter(words, j + 2) ||
        (leaveEnd > 0 && aversionObjectAfter(words, leaveEnd))
      );
    }
    return (
      words[j] != null &&
      !STATE_FILLERS.has(words[j]) &&
      !OBTAIN_IMPERATIVES.includes(words[j]) &&
      !DESIRE_WORDS.includes(words[j]) &&
      !PREFERENCE_WORDS.includes(words[j]) &&
      !QUESTION_NOUNS.includes(words[j])
    );
  }
  // Efeito colado no nominal exclamativo: "que preguiça me dá redes",
  // "que preguiça me deixa sempre com sono redes".
  if (
    words[i] === "me" &&
    (STATE_EFFECT_GIVE_VERBS.includes(words[i + 1]) ||
      STATE_ONSET_VERBS.includes(words[i + 1]) ||
      STATE_LEAVE_WITH_VERBS.includes(words[i + 1]))
  ) {
    const leaveEnd = leaveWithAversionEnd(words, i + 1);
    return (
      bareContentAfter(words, i + 2) ||
      (leaveEnd > 0 && aversionObjectAfter(words, leaveEnd))
    );
  }
  if (
    ![
      "de",
      "da",
      "do",
      "das",
      "dos",
      "a",
      "ao",
      "as",
      "aos",
      "por",
      "pelo",
      "pela",
      "com",
      "em",
      "no",
      "na",
      "nos",
      "nas",
      "pra",
      "para",
      "contra",
    ].includes(words[i])
  ) {
    // Sujeito posposto sem preposição: "me deixa com tédio redes",
    // "me bate um tédio redes", "dá preguiça redes", "que saco redes".
    return bareContentAfter(words, i);
  }
  let objectAt = i + 1;
  if (words[objectAt] === "que") objectAt++;
  if (["o", "a", "os", "as", "um", "uma"].includes(words[objectAt])) {
    objectAt++;
  }
  const object = words[objectAt];
  return object != null && !STATE_FILLERS.has(object);
}

/**
 * Experienciador + nominal a partir de `i`, devolvendo o fim do
 * sintagma (ou -1), em qualquer tempo/aspecto da mesma classe:
 * direto ("tenho/tinha/tive/sinto/sentia/senti/criei/desenvolvi (uma
 * aversão enorme)"), auxiliar + gerúndio ("estou/tô/ando/venho
 * sentindo/tendo preguiça"), perfeito ("tenho/tinha sentido
 * preguiça"), estar/ficar com ("tô/estou/ando/fiquei/ficando com (um
 * pavor enorme)", "estou ficando com preguiça") e inception ("comecei/
 * passei a ter/sentir medo").
 */
function experiencerAversionEnd(words: string[], i: number): number {
  const skipAdverbs = (from: number): number => {
    let start = skipStateAdverbs(words, from);
    while (["mesmo", "nunca", "nem"].includes(words[start])) {
      start = skipStateAdverbs(words, start + 1);
    }
    return start;
  };
  // Perfeito: "tenho/tinha sentido preguiça de redes".
  if (["tenho", "tinha"].includes(words[i]) && words[i + 1] === "sentido") {
    return aversionNounPhraseEnd(words, skipAdverbs(i + 2));
  }
  if (STATE_EXPERIENCER_VERBS.includes(words[i])) {
    let start = skipAdverbs(i + 1);
    if (words[start] === "com") start++;
    return aversionNounPhraseEnd(words, start);
  }
  if (
    ["comecei", "comecando", "passei", "passando"].includes(words[i]) &&
    words[i + 1] === "a" &&
    ["ter", "sentir"].includes(words[i + 2])
  ) {
    return aversionNounPhraseEnd(words, skipAdverbs(i + 3));
  }
  if (words[i] === "ficando" && words[i + 1] === "com") {
    return aversionNounPhraseEnd(words, i + 2);
  }
  if (
    [
      "estou",
      "to",
      "estava",
      "tava",
      "ando",
      "venho",
      "vinha",
      "fiquei",
      "fico",
    ].includes(words[i])
  ) {
    const next = skipAdverbs(i + 1);
    if (words[next] === "com") {
      return aversionNounPhraseEnd(words, next + 1);
    }
    if (["sentindo", "tendo"].includes(words[next])) {
      return aversionNounPhraseEnd(words, skipAdverbs(next + 1));
    }
    if (words[next] === "ficando" && words[next + 1] === "com") {
      return aversionNounPhraseEnd(words, next + 2);
    }
  }
  return -1;
}

/**
 * Verbo de dar/causar com objeto de aversão não é imperativo de
 * obtenção: "redes me dá/passa/traz preguiça" afirma estado, enquanto
 * "me dá/passa/traz questões/umas de redes" pede treino.
 */
function isAversionGiveAt(words: string[], i: number): boolean {
  return (
    STATE_EFFECT_GIVE_VERBS.includes(words[i]) &&
    aversionNounPhraseEndAfterAdverbs(words, i + 1) > 0
  );
}

/** Palavras do segmento sem a subordinada/conector que o abre. */
function stateSegmentWords(rawWords: string[]): string[] {
  let words = rawWords;
  for (;;) {
    if (
      (words[0] === "ja" || words[0] === "visto" || words[0] === "dado") &&
      words[1] === "que"
    ) {
      words = words.slice(2);
      continue;
    }
    if (words[0] === "uma" && words[1] === "vez" && words[2] === "que") {
      words = words.slice(3);
      continue;
    }
    // "e" não sai: normalizado, é também a cópula ("é difícil redes",
    // "é meu ponto forte redes", "é o problema sintaxe").
    if (
      [
        "porque",
        "pois",
        "como",
        "mas",
        "porem",
        "contudo",
        "entao",
        "hoje",
        "agora",
        "atualmente",
      ].includes(words[0])
    ) {
      words = words.slice(1);
      continue;
    }
    return words;
  }
}

/**
 * O predicado na posição `i` está em relativa que especifica um
 * substantivo/status de questões ("questões que eu já sei de redes",
 * "as que eu domino", "questões em que sou bom")? Aí é especificação
 * do pedido, não afirmação de estado solta.
 */
function stateInRelativeAnchor(words: string[], i: number): boolean {
  for (let q = i - 1; q >= Math.max(0, i - 6); q--) {
    if (words[q] !== "que") {
      if (
        ![
          "eu",
          "me",
          "ja",
          "ainda",
          "nao",
          "nunca",
          "jamais",
          "sempre",
          "tambem",
          "em",
          "mais",
          "menos",
          // "questões que são meu maior medo de redes": cópula e
          // possessivo/superlativo entre o "que" e o nominal.
          "sao",
          "e",
          "meu",
          "minha",
          "meus",
          "minhas",
          "maior",
          "menor",
          "principal",
          // "questões que são um saco de redes", "questões que sempre
          // me deixam com preguiça de redes": artigo, advérbio e "com"
          // entre o "que" e o predicado também são da relativa. Idem o
          // verbo de efeito dela: "questões que me deixam travado/
          // desanimado de funções", "questões que me desanimam...".
          "um",
          "uma",
          "uns",
          "umas",
          "com",
          // "questões que eu tinha/tenho dificuldade de redes": o
          // experienciador entre o "que" e o nominal é da relativa.
          ...STATE_EXPERIENCER_VERBS,
          ...STATE_ADVERBS,
          ...STATE_LEAVE_WITH_VERBS,
          ...STATE_EFFECT_VERBS,
          ...STATE_EFFECT_GERUNDS,
          ...STATE_EFFECT_GIVE_VERBS,
          ...STATE_ONSET_VERBS,
          ...STATE_FILL_SACO_VERBS,
        ].includes(words[q])
      ) {
        return false;
      }
      continue;
    }
    const beforeQue = words.slice(Math.max(0, q - 3), q);
    if (
      beforeQue.some(
        (word) =>
          QUESTION_NOUNS.includes(word) ||
          STATUS_WORDS.includes(word) ||
          INDEFINITE_QUANTITY_WORDS.includes(word) ||
          ["as", "os"].includes(word),
      )
    ) {
      return true;
    }
    // "a que eu domino de redes" é relativa do substantivo elidido;
    // "o que eu domino é redes" é cleft de estado (cópula depois do
    // verbo focaliza a fatia afirmada), não especificação do pedido.
    return (
      beforeQue.some((word) => ["a", "o"].includes(word)) &&
      !(words[i + 1] === "e" && words[i + 2] != null)
    );
  }
  return false;
}

/**
 * Comparativo pelado de desempenho, sem cópula/verbo: "melhor rl que
 * matemática", "melhor em rl do que em matemática", "rl melhor que
 * matemática", "muito pior em redes que em nuvem". É autoavaliação
 * igual a "sou melhor em rl que em matemática": os dois lados são do
 * relato e nenhum vaza para o pedido ("melhor rl que matemática,
 * manda 10 de rl" treina só rl). Sem o "que" com conteúdo depois não
 * é comparativo ("melhor manda 10 de rl", "o melhor de redes"), e
 * relativa que especifica o pedido também não ("as que eu acho
 * melhor de redes que de nuvem" especifica redes).
 */
function isBareComparativeSegment(rawWords: string[]): boolean {
  const words = stateSegmentWords(rawWords);
  const comparativeAt = words.findIndex((word) =>
    ["melhor", "pior"].includes(word),
  );
  if (comparativeAt < 0) return false;
  // Relativa de especificação antes do comparativo não é relato solto.
  for (let q = comparativeAt - 1; q >= Math.max(0, comparativeAt - 6); q--) {
    if (words[q] !== "que") continue;
    if (
      words
        .slice(Math.max(0, q - 3), q)
        .some(
          (word) =>
            QUESTION_NOUNS.includes(word) ||
            STATUS_WORDS.includes(word) ||
            ["as", "os"].includes(word),
        )
    ) {
      return false;
    }
    break;
  }
  for (
    let queAt = comparativeAt + 1;
    queAt <= Math.min(comparativeAt + 7, words.length - 1);
    queAt++
  ) {
    if (words[queAt] !== "que") continue;
    // Comparativo de atividade é opinião/recomendação, não
    // autoavaliação de fatia: "treinar questões de TI é melhor que
    // revisar teoria?", "é melhor estudar redes que nuvem" seguem a
    // lógica de opinião, não esta.
    if (
      words
        .slice(0, queAt + 2)
        .some((word) =>
          [
            "treinar",
            "praticar",
            "resolver",
            "revisar",
            "estudar",
            "fazer",
            "refazer",
            "responder",
          ].includes(word),
        )
    ) {
      return false;
    }
    // "do que" é o mesmo conectivo; o lado esquerdo é o que mora
    // entre o comparativo e ele (fatia, preposição+fatia ou nada,
    // no fragmento "melhor que matemática" do tópico anterior).
    return words
      .slice(queAt + 1)
      .some((word) => !STATE_FILLERS.has(word) && word !== "em");
  }
  return false;
}

function isStateAssertionSegment(rawWords: string[]): boolean {
  const words = stateSegmentWords(rawWords);
  if (words.length === 0) return false;
  // Pedido/desejo/preferência governando o predicado é pedido ou meta,
  // não estado: "quero ficar bom em redes", "manda questões boas de
  // redes", "prefiro redes difíceis". Depois do predicado, o desejo é
  // subordinado ("sou fraco em redes que quero treinar").
  const markerWords = [
    ...STATE_PREDICATE_ADJECTIVES,
    ...STATE_KNOWLEDGE_VERBS,
    ...STATE_DIFFICULTY_NOUNS,
    "ponto",
    "praia",
    "dominio",
    "nivel",
    "base",
    "desempenho",
    "acho",
    "considero",
    ...STATE_STRUGGLE_VERBS,
    ...STATE_CONFUSE_VERBS,
    ...STATE_REFLEXIVE_STRUGGLE_VERBS,
    ...STATE_PERFORMANCE_VERBS,
    ...STATE_POSTPONE_VERBS,
    ...STATE_EMOTION_VERBS,
    ...STATE_EFFECT_VERBS,
    "saco",
    ...STATE_AVERSION_NOUNS,
  ];
  const markerAt = words.findIndex((word) => markerWords.includes(word));
  if (markerAt < 0) return false;
  const requestAt = words.findIndex(
    (word, i) =>
      (OBTAIN_IMPERATIVES.includes(word) && !isAversionGiveAt(words, i)) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word),
  );
  if (requestAt >= 0 && requestAt < markerAt) return false;

  // Comparativo pelado ("melhor rl que matemática") é autoavaliação
  // sem cópula: os dois lados ficam no relato, nenhum vaza.
  if (isBareComparativeSegment(words)) return true;

  const prepAfter = (from: number, span = 4): boolean =>
    words
      .slice(from, from + span)
      .some((word) =>
        ["em", "no", "na", "nos", "nas", "de", "da", "do", "com"].includes(
          word,
        ),
      );
  const praMimAfter = (from: number): boolean =>
    words.some(
      (word, i) =>
        i >= from &&
        i < from + 4 &&
        ["pra", "para"].includes(word) &&
        words[i + 1] === "mim",
    );
  const contentBefore = (until: number): boolean =>
    words
      .slice(0, until)
      .some(
        (word) =>
          !STATE_FILLERS.has(word) &&
          !["em", "no", "na", "nos", "nas", "de", "da", "do", "com"].includes(
            word,
          ),
      );

  // Cópula + avaliação/facilidade: "sou bom/fraco em redes", "redes é
  // meu ponto forte" (nominal abaixo), "probabilidade tá tranquilo
  // pra mim", "redes é difícil", "é difícil redes", "estou bem em
  // redes", "fico travado/desanimado quando aparece funções" (ficar é
  // a cópula de estado do aluno, em qualquer tempo: fico/ficando/
  // ficava/fiquei). Cópula solta sem sujeito/prepósito ("é bom, manda
  // redes") é concordância, não estado de fatia.
  const copulas = [
    "sou",
    "estou",
    "to",
    "esta",
    "ta",
    "sao",
    "era",
    "eram",
    "e",
    "ser",
    "parece",
    "parecem",
    "fica",
    "ficou",
    "fico",
    "ficando",
    "ficava",
    "ando",
    "fiquei",
    "estava",
    "tava",
  ];
  for (let i = 0; i < words.length; i++) {
    if (!copulas.includes(words[i])) continue;
    if (
      [
        "sou",
        "estou",
        "to",
        "ando",
        "fiquei",
        "estava",
        "tava",
        "fico",
        "ficando",
        "ficava",
      ].includes(words[i]) &&
      stateInRelativeAnchor(words, i)
    ) {
      continue;
    }
    // Advérbio/progressivo entre cópula e predicado ("fico cada vez
    // mais travado", "estou sempre bem em redes"); "bem/muito/mais"
    // ficam para o laço, porque "bem" sozinho é o predicado ("estou
    // bem em redes") e os outros são intensificador dele.
    let predicateStart = i + 1;
    for (;;) {
      if (
        words[predicateStart] === "cada" &&
        words[predicateStart + 1] === "vez"
      ) {
        predicateStart += 2;
        if (["mais", "menos"].includes(words[predicateStart])) {
          predicateStart++;
        }
        continue;
      }
      if (
        ["mais", "menos"].includes(words[predicateStart]) &&
        words[predicateStart + 1] === "e" &&
        words[predicateStart + 2] === words[predicateStart]
      ) {
        predicateStart += 3;
        continue;
      }
      if (
        (words[predicateStart] === "aos" &&
          words[predicateStart + 1] === "poucos") ||
        (words[predicateStart] === "pouco" &&
          words[predicateStart + 1] === "a" &&
          words[predicateStart + 2] === "pouco")
      ) {
        predicateStart += words[predicateStart] === "aos" ? 2 : 3;
        continue;
      }
      if (
        [
          "sempre",
          "logo",
          "ja",
          "ate",
          "ainda",
          "tambem",
          "direto",
          "geralmente",
          "normalmente",
          "frequentemente",
          "raramente",
          "realmente",
          "simplesmente",
          "progressivamente",
        ].includes(words[predicateStart])
      ) {
        predicateStart++;
        continue;
      }
      break;
    }
    for (let j = predicateStart; j <= Math.min(i + 8, words.length - 1); j++) {
      const word = words[j];
      if (
        ["muito", "mais", "menos", "tao", "bastante", "meio", "super"].includes(
          word,
        ) ||
        (word === "bem" &&
          STATE_PREDICATE_ADJECTIVES.includes(words[j + 1]) &&
          words[j + 1] !== "bem")
      ) {
        continue;
      }
      if (!STATE_PREDICATE_ADJECTIVES.includes(word)) break;
      const selfCopula = [
        "sou",
        "estou",
        "to",
        "ando",
        "fiquei",
        "estava",
        "tava",
        "fico",
        "ficando",
        "ficava",
      ].includes(words[i]);
      const contentAfter =
        words[j + 1] != null &&
        !STATE_FILLERS.has(words[j + 1]) &&
        !["que", "em", "no", "na", "de", "da", "do", "com"].includes(
          words[j + 1],
        );
      if (
        selfCopula ||
        contentBefore(i) ||
        prepAfter(j + 1) ||
        praMimAfter(j + 1) ||
        contentAfter
      ) {
        return true;
      }
      break;
    }
  }

  // Opinião com adjetivo: "acho redes difícil", "considero
  // probabilidade tranquila", "me sinto/considero fraco em redes".
  for (let i = 0; i < words.length; i++) {
    if (
      ["acho", "considero"].includes(words[i]) &&
      words[i + 1] !== "que" &&
      words
        .slice(i + 1, i + 6)
        .some((word) => STATE_PREDICATE_ADJECTIVES.includes(word))
    ) {
      return true;
    }
    if (
      words[i] === "me" &&
      ["sinto", "considero", "acho"].includes(words[i + 1]) &&
      words
        .slice(i + 2, i + 6)
        .some((word) => STATE_PREDICATE_ADJECTIVES.includes(word))
    ) {
      return true;
    }
    if (
      words[i] === "sinto" &&
      (STATE_PREDICATE_ADJECTIVES.includes(words[i + 1]) ||
        STATE_DIFFICULTY_NOUNS.includes(words[i + 1]) ||
        (["muita", "pouca"].includes(words[i + 1]) &&
          STATE_DIFFICULTY_NOUNS.includes(words[i + 2])))
    ) {
      return true;
    }
  }

  // Desempenho adverbial: "em redes eu vou bem", "vou mal em redes",
  // "me saio bem em redes", "eu mando bem em redes", "tô indo mal em
  // redes", o imperfeito do mesmo paradigma ("eu ia mal em redes",
  // "eu andava/mandava bem em redes", "eu me saía mal em redes",
  // "eu estava indo mal em redes") e o perfeito fechado ("fui
  // mal/bem/ótimo/péssimo/melhor em redes", "fui muito mal nas
  // erradas de redes da fgv", "me saí mal em redes"). Sem preposição
  // ao redor é concordância ("vou bem", "fui ótimo").
  for (let i = 0; i < words.length; i++) {
    const predicateEnd = STATE_PERFORMANCE_VERBS.includes(words[i])
      ? performancePredicateEnd(words, i + 1)
      : ["estou", "to", "estava", "tava"].includes(words[i]) &&
          words[i + 1] === "indo"
        ? performancePredicateEnd(words, i + 2)
        : -1;
    if (predicateEnd < 0) continue;
    if (stateInRelativeAnchor(words, i)) continue;
    const prepBefore = words
      .slice(Math.max(0, i - 7), i)
      .some((word) => ["em", "no", "na", "nos", "nas", "de"].includes(word));
    // Fatia topicalizada ("redes eu ia mal") e temporal com objeto
    // ("eu ia mal quando aparecia redes") são a circunstância do
    // desempenho, igual à preposição.
    const quandoAt = predicateEnd;
    const temporalAfter =
      ["quando", "se"].includes(words[quandoAt]) &&
      aversionObjectAfter(words, quandoAt);
    if (
      prepBefore ||
      prepAfter(i + 1, 5) ||
      contentBefore(i) ||
      temporalAfter
    ) {
      return true;
    }
  }

  // Domínio/conhecimento: "redes eu já domino/sei/entendo", "eu já
  // domino redes", "não conheço redes", "entendo de redes", "o que eu
  // mais domino é redes" e o imperfeito ("eu sabia/conhecia redes",
  // "eu sabia as questões de redes" — artigo/status/substantivo de
  // questões é o objeto, igual ao direto). Subordinada ("sei que...")
  // não é domínio de fatia; relativa de pedido idem (guarda acima).
  for (let i = 0; i < words.length; i++) {
    if (!STATE_KNOWLEDGE_VERBS.includes(words[i])) continue;
    if (stateInRelativeAnchor(words, i)) continue;
    const next = words[i + 1];
    if (["que", "se", "como", "quando", "porque"].includes(next)) continue;
    const objectAfter =
      (next != null &&
        !STATE_FILLERS.has(next) &&
        !["em", "no", "na", "com"].includes(next)) ||
      (["de", "da", "do", "em", "no", "na", "com"].includes(next) &&
        words[i + 2] != null &&
        !STATE_FILLERS.has(words[i + 2])) ||
      (["bem", "muito", "bastante"].includes(next) &&
        words[i + 2] != null &&
        !STATE_FILLERS.has(words[i + 2])) ||
      ([
        "a",
        "o",
        "as",
        "os",
        "um",
        "uma",
        "essa",
        "esse",
        "essas",
        "esses",
      ].includes(next) &&
        words[i + 2] != null &&
        !STATE_FILLERS.has(words[i + 2]));
    const copulaAfter =
      words[i + 1] === "e" &&
      words[i + 2] != null &&
      !STATE_FILLERS.has(words[i + 2]);
    if (objectAfter || copulaAfter || contentBefore(i)) return true;
  }

  // Cansaço/aversão/afeto e domínio habitual: "cansei/enjoei de
  // redes", "não aguento mais redes", "odeio/amo redes", "gosto de
  // redes", "eu gabarito redes", topicalizado ("de redes eu cansei",
  // "redes eu odeio") e sem objeto ("cansei", "não aguento mais" —
  // estado sem fatia, que não bloqueia o pedido seguinte). Advérbio
  // entre verbo e objeto não quebra ("cansei demais de redes",
  // "gabarito sempre redes", "não aguento mais ver redes").
  // Subordinada ("odeio que venha redes", "não tolero que apareça
  // redes") é recusa de aparecimento, não estado; relativa de pedido
  // idem (guarda acima). Temporal com objeto é o estado dito pela
  // circunstância ("desanimo quando aparece pontuação", "gosto quando
  // cai redes") — sem negação governando o verbo, que aí volta a ser
  // recusa de aparecimento e segue a exclusão.
  for (let i = 0; i < words.length; i++) {
    if (!STATE_EMOTION_VERBS.includes(words[i])) continue;
    if (stateInRelativeAnchor(words, i)) continue;
    let objectAt = skipStateAdverbs(words, i + 1);
    while (
      ["muito", "demais", "ja", "sempre", "mais", "bem", "bastante"].includes(
        words[objectAt],
      ) ||
      (["pra", "para"].includes(words[objectAt]) &&
        words[objectAt + 1] === "caramba")
    ) {
      objectAt += words[objectAt + 1] === "caramba" ? 2 : 1;
    }
    if (["ver", "olhar", "enxergar"].includes(words[objectAt])) objectAt++;
    // Artigo/demonstrativo antes do objeto não quebra: "eu evitava as
    // questões de redes", "eu pulo as erradas de redes", "odeio essa
    // parte de redes" são o mesmo objeto direto.
    while (
      [
        "a",
        "o",
        "as",
        "os",
        "um",
        "uma",
        "essa",
        "esse",
        "essas",
        "esses",
        "esta",
        "este",
      ].includes(words[objectAt])
    ) {
      objectAt++;
    }
    const next = words[objectAt];
    if (["quando", "se"].includes(next)) {
      const negatedBefore = words
        .slice(Math.max(0, i - 3), i)
        .some((word) => ["nao", "nunca", "jamais", "nem"].includes(word));
      if (!negatedBefore && aversionObjectAfter(words, objectAt)) {
        return true;
      }
      continue;
    }
    if (["que", "como", "porque"].includes(next)) continue;
    const objectAfter =
      (next != null &&
        !STATE_FILLERS.has(next) &&
        !["em", "no", "na", "com"].includes(next)) ||
      (["de", "da", "do", "das", "dos", "em", "no", "na", "com", "a"].includes(
        next,
      ) &&
        words[objectAt + 1] != null &&
        !STATE_FILLERS.has(words[objectAt + 1]));
    const copulaAfter =
      words[i + 1] === "e" &&
      words[i + 2] != null &&
      !STATE_FILLERS.has(words[i + 2]);
    const bareVerb =
      words
        .slice(0, i)
        .every((word) =>
          [
            "eu",
            "me",
            "ja",
            "ainda",
            "nao",
            "nunca",
            "jamais",
            "tambem",
            "hoje",
            "agora",
            "porque",
            "como",
            "pois",
            "mas",
            "e",
          ].includes(word),
        ) &&
      words
        .slice(i + 1)
        .every((word) =>
          [
            "mais",
            "muito",
            "demais",
            "ja",
            "sempre",
            "bem",
            "hoje",
            "agora",
            "nisso",
            "disso",
            "isso",
          ].includes(word),
        );
    if (objectAfter || copulaAfter || contentBefore(i) || bareVerb) {
      return true;
    }
  }

  // Efeito da fatia sobre o aluno: "redes me cansa/enjoa/irrita",
  // "redes cansa", "redes está me cansando", "redes me deixa
  // (sempre) cansado/farto/de saco cheio", sujeito posposto com ou
  // sem clítico ("me deixa sempre cansado redes", "me cansa quando
  // aparece redes", "desanima demais redes", "desanima muito
  // questão de redes", "me desanima esse negócio de redes",
  // "cansa demais redes"). Sem sujeito nem objeto ("me cansa",
  // "desanima demais", "me deixa cansado") é predicado anafórico do
  // tópico anterior, tratado no parse; relativa de pedido
  // ("questões que me cansam de redes", "questões que me deixam
  // sempre cansado de redes") especifica o pedido.
  for (let i = 0; i < words.length; i++) {
    const effectVerb =
      STATE_EFFECT_VERBS.includes(words[i]) ||
      STATE_EFFECT_GERUNDS.includes(words[i]);
    if (effectVerb) {
      if (stateInRelativeAnchor(words, i)) continue;
      const cliticBefore = words[i - 1] === "me";
      const subjectBefore = contentBefore(cliticBefore ? i - 1 : i);
      if (subjectBefore || aversionObjectAfter(words, i + 1)) {
        return true;
      }
    }
    const fatigueEnd = leaveFatigueEnd(words, i);
    if (fatigueEnd > 0) {
      const cliticAt = words[i - 1] === "me" ? i - 1 : i;
      if (
        !stateInRelativeAnchor(words, cliticAt) &&
        (contentBefore(cliticAt) || aversionObjectAfter(words, fatigueEnd))
      ) {
        return true;
      }
    }
  }

  // Aversão nominal: experienciador em qualquer tempo/aspecto
  // ("tenho/sinto uma aversão enorme a redes", "estou sentindo/tenho
  // sentido preguiça de redes", "eu tinha/sentia medo de redes",
  // "sempre tive pavor de redes", "venho tendo medo de redes", "criei/
  // desenvolvi aversão a redes", "tenho zero preguiça de redes",
  // "tenho medo que caia redes", topicalizado "de redes eu tenho
  // medo"), efeito da fatia ("redes me dá sono/preguiça/tédio/enjoo",
  // "redes me enche o saco", "redes enche meu saco", "redes me deixa
  // com preguiça/sono"), dá impessoal e onset ("dá uma preguiça de
  // redes", "dá preguiça só de pensar em redes", "me bate uma
  // preguiça de redes", "bate um sono com redes") e fragmento nominal
  // na cabeça ("uma aversão enorme a redes", "medo de redes",
  // "preguiça desgraçada de redes", "que preguiça de redes", "a
  // preguiça que eu tenho de redes é enorme", topicalizado "redes que
  // preguiça"). Sem objeto nem sujeito ("tenho medo", "tô com
  // preguiça", "me dá sono", "dá preguiça", "me bate uma preguiça",
  // "que preguiça") não afirma fatia nenhuma e não bloqueia o pedido
  // seguinte; relativa de especificação ("questões que me dão sono de
  // redes", "questões que eu tenho medo de redes", "questões que me
  // deixam com preguiça de redes") especifica o pedido.
  const fragmentAt = words[0] === "e" ? 1 : 0;
  // Fragmento progressivo: "cada vez mais preguiça/desânimo de redes".
  const fragmentEnd = aversionNounPhraseEnd(
    words,
    skipStateAdverbs(words, fragmentAt),
  );
  if (fragmentEnd > 0 && aversionObjectAfter(words, fragmentEnd)) {
    return true;
  }
  // Exclamativo na cabeça: "que preguiça de redes", "que sono me dá
  // redes". Sem objeto ("que preguiça, manda redes") não afirma fatia.
  if (words[fragmentAt] === "que") {
    const exclamativeEnd = aversionNounPhraseEnd(words, fragmentAt + 1);
    if (exclamativeEnd > 0 && aversionObjectAfter(words, exclamativeEnd)) {
      return true;
    }
  }
  // Fatia topicalizada + exclamativo colado: "redes que preguiça",
  // "redes que preguiça de segurança". Substantivo de questões antes
  // do "que" é relativa de especificação, não exclamativo.
  for (let i = 1; i < words.length; i++) {
    if (words[i] !== "que" || !contentBefore(i)) continue;
    if (
      words
        .slice(Math.max(0, i - 3), i)
        .some(
          (word) =>
            QUESTION_NOUNS.includes(word) ||
            STATUS_WORDS.includes(word) ||
            INDEFINITE_QUANTITY_WORDS.includes(word),
        )
    ) {
      continue;
    }
    const exclamativeEnd = aversionNounPhraseEnd(words, i + 1);
    if (
      exclamativeEnd > 0 &&
      (aversionObjectAfter(words, exclamativeEnd) ||
        aversionTailAfter(words, exclamativeEnd))
    ) {
      return true;
    }
  }
  for (let i = 0; i < words.length; i++) {
    const experiencerEnd = experiencerAversionEnd(words, i);
    if (
      experiencerEnd > 0 &&
      !stateInRelativeAnchor(words, i) &&
      (aversionObjectAfter(words, experiencerEnd) || contentBefore(i))
    ) {
      return true;
    }
    if (words[i] === "me" && STATE_EFFECT_GIVE_VERBS.includes(words[i + 1])) {
      const end = aversionNounPhraseEndAfterAdverbs(words, i + 2);
      if (
        end > 0 &&
        !stateInRelativeAnchor(words, i) &&
        (contentBefore(i) || aversionObjectAfter(words, end))
      ) {
        return true;
      }
    }
    // Efeito com sujeito ("redes dá sono") e dá impessoal com objeto
    // ("dá uma preguiça de redes", "dá preguiça só de pensar em
    // redes"). Sem objeto nem sujeito ("dá preguiça, manda redes")
    // não afirma fatia.
    if (STATE_EFFECT_GIVE_VERBS.includes(words[i]) && words[i - 1] !== "me") {
      const end = aversionNounPhraseEndAfterAdverbs(words, i + 1);
      if (
        end > 0 &&
        !stateInRelativeAnchor(words, i) &&
        (contentBefore(i) || aversionObjectAfter(words, end))
      ) {
        return true;
      }
    }
    // Onset: "me bate uma preguiça de redes", "bate um sono com
    // redes", "vem uma preguiça de redes", com sujeito topicalizado
    // ("pensar em redes me bate uma preguiça"). Sem objeto nem
    // sujeito ("me bate uma preguiça, manda redes") não afirma fatia.
    if (STATE_ONSET_VERBS.includes(words[i])) {
      const cliticAt = words[i - 1] === "me" ? i - 1 : i;
      const end = aversionNounPhraseEndAfterAdverbs(words, i + 1);
      if (
        end > 0 &&
        !stateInRelativeAnchor(words, cliticAt) &&
        (contentBefore(cliticAt) || aversionObjectAfter(words, end))
      ) {
        return true;
      }
    }
    // "X me deixa (sempre/logo/até/já/muito) com preguiça/sono", "me
    // deixou com preguiça de redes", "redes está me deixando com
    // sono", sujeito posposto ("me deixa com tédio redes"). Sem
    // objeto nem sujeito ("me deixa sempre com preguiça, manda
    // redes") não afirma fatia.
    const leaveEnd = leaveWithAversionEnd(words, i);
    if (leaveEnd > 0) {
      const cliticAt = words[i - 1] === "me" ? i - 1 : i;
      if (
        !stateInRelativeAnchor(words, cliticAt) &&
        (contentBefore(cliticAt) || aversionObjectAfter(words, leaveEnd))
      ) {
        return true;
      }
    }
    if (STATE_FILL_SACO_VERBS.includes(words[i])) {
      const cliticAt = words[i - 1] === "me" ? i - 1 : i;
      const afterAdverbs = skipStateAdverbs(words, i + 1);
      const sacoAt = ["o", "meu"].includes(words[afterAdverbs])
        ? afterAdverbs + 1
        : afterAdverbs;
      const nominalEnd =
        words[afterAdverbs] === "de"
          ? aversionNounPhraseEnd(words, afterAdverbs + 1)
          : -1;
      if (
        !stateInRelativeAnchor(words, cliticAt) &&
        ((words[sacoAt] === "saco" &&
          (contentBefore(cliticAt) ||
            aversionObjectAfter(words, sacoAt + 1))) ||
          (nominalEnd > 0 &&
            (contentBefore(cliticAt) ||
              aversionObjectAfter(words, nominalEnd))))
      ) {
        return true;
      }
    }
  }

  // "De saco cheio" e fragmento de cansaço sem cópula: "tô/estou de
  // saco cheio de redes", "saco cheio de redes", "meu saco encheu de
  // redes", "cansado/enjoado/farto de redes, manda nuvem", sujeito
  // posposto ou sob quando ("saco cheio redes", "cansado quando
  // aparece redes"). Sem objeto ("tô de saco cheio, manda redes")
  // não afirma fatia nenhuma.
  for (let i = 0; i < words.length; i++) {
    if (
      words[i] === "saco" &&
      ["cheio", "encheu"].includes(words[i + 1]) &&
      aversionObjectAfter(words, i + 2)
    ) {
      return true;
    }
    if (
      STATE_FATIGUE_ADJECTIVES.includes(words[i]) &&
      aversionObjectAfter(words, i + 1) &&
      !QUESTION_NOUNS.includes(words[i - 1]) &&
      // Relativa que especifica o pedido ("questões que me deixam
      // travado/cansado de funções, manda 7") não é estado solto.
      !stateInRelativeAnchor(words, i)
    ) {
      return true;
    }
    // Facilidade nominal focalizada: "moleza pra mim é redes",
    // "moleza é redes" (a cópula acima cobre "redes é moleza").
    if (
      ["moleza", "fichinha", "barbada", "saco"].includes(words[i]) &&
      ((words[i + 1] === "e" &&
        words[i + 2] != null &&
        !STATE_FILLERS.has(words[i + 2])) ||
        (["pra", "para"].includes(words[i + 1]) && words[i + 2] === "mim"))
    ) {
      return true;
    }
  }

  // Predicado nominal com cópula: "probabilidade é um saco",
  // "probabilidade é uma preguiça", "é um saco probabilidade",
  // "é um saco quando aparece probabilidade", "probabilidade tá um
  // saco enorme". Sem sujeito nem objeto ("é um saco, manda redes")
  // não afirma fatia; relativa de especificação ("questões que são
  // um saco de redes, manda 6") especifica o pedido.
  for (let i = 0; i < words.length; i++) {
    if (
      ![
        "e",
        "ta",
        "esta",
        "sao",
        "era",
        "eram",
        "parece",
        "parecem",
        "virou",
        "fica",
        "ficou",
      ].includes(words[i]) ||
      stateInRelativeAnchor(words, i)
    ) {
      continue;
    }
    const at = skipStateAdverbs(words, i + 1);
    let end = aversionNounPhraseEnd(words, at);
    if (end < 0) {
      const nounAt = ["um", "uma", "o", "a"].includes(words[at]) ? at + 1 : at;
      if (["moleza", "fichinha", "barbada"].includes(words[nounAt])) {
        end = nounAt + 1;
      }
    }
    if (end > 0 && (contentBefore(i) || aversionObjectAfter(words, end))) {
      return true;
    }
  }

  // Nominal de aversão topicalizado sem cópula: "probabilidade
  // preguiça/saco/medo, manda aritmética", "probabilidade uma
  // preguiça enorme, manda aritmética" — mesma posição do adjetivo
  // topicalizado ("redes difícil"). Substantivo de questões antes do
  // nominal é especificação do pedido, não opinião solta.
  for (let i = 1; i < words.length; i++) {
    if (!STATE_AVERSION_NOUNS.includes(words[i])) continue;
    let start = i;
    while (
      start > 0 &&
      [
        "um",
        "uma",
        "uns",
        "umas",
        "o",
        "a",
        "os",
        "as",
        "meu",
        "minha",
        "meus",
        "minhas",
        "muito",
        "muita",
        "bastante",
        "zero",
        "nenhum",
        "nenhuma",
        "algum",
        "alguma",
        ...STATE_AVERSION_ADJECTIVES,
      ].includes(words[start - 1])
    ) {
      start--;
    }
    if (start === 0 || !contentBefore(start)) continue;
    if (
      [
        "de",
        "da",
        "do",
        "das",
        "dos",
        "com",
        "em",
        "no",
        "na",
        "pra",
        "para",
        "que",
        "quando",
        "se",
      ].includes(words[start - 1]) ||
      QUESTION_NOUNS.includes(words[start - 1]) ||
      STATUS_WORDS.includes(words[start - 1]) ||
      INDEFINITE_QUANTITY_WORDS.includes(words[start - 1]) ||
      OBTAIN_IMPERATIVES.includes(words[start - 1]) ||
      DESIRE_WORDS.includes(words[start - 1]) ||
      // Verbo antes do nominal é a construção dele, não tópico:
      // "me bate um tédio", "tenho preguiça", "me enche o saco" sem
      // objeto não afirmam fatia (o objeto pode vir sob "quando").
      STATE_ONSET_VERBS.includes(words[start - 1]) ||
      STATE_EFFECT_GIVE_VERBS.includes(words[start - 1]) ||
      STATE_LEAVE_WITH_VERBS.includes(words[start - 1]) ||
      STATE_FILL_SACO_VERBS.includes(words[start - 1]) ||
      STATE_EXPERIENCER_VERBS.includes(words[start - 1]) ||
      STATE_EMOTION_VERBS.includes(words[start - 1]) ||
      STATE_KNOWLEDGE_VERBS.includes(words[start - 1]) ||
      STATE_EFFECT_VERBS.includes(words[start - 1]) ||
      STATE_EFFECT_GERUNDS.includes(words[start - 1]) ||
      ["e", "ta", "esta", "sao", "era", "eram", "parece", "virou"].includes(
        words[start - 1],
      ) ||
      stateInRelativeAnchor(words, i)
    ) {
      continue;
    }
    const end = aversionNounPhraseEnd(words, i);
    if (
      end > 0 &&
      (aversionTailAfter(words, end) || aversionObjectAfter(words, end))
    ) {
      return true;
    }
  }

  // Dificuldade nominal e força: "minha maior dificuldade é
  // probabilidade", "o problema é sintaxe", "sintaxe é o problema",
  // "redes não é problema", "redes é meu ponto forte/fraco", "meu
  // forte é redes", "tenho dificuldade/facilidade/domínio com/em/de
  // redes" e o imperfeito do experienciador ("eu tinha/sentia muita
  // dificuldade em redes", "eu tinha facilidade em redes"),
  // "dificuldade em probabilidade" (fragmento). Nominal de
  // aversão possessivo/superlativo com cópula é a mesma construção:
  // "meu pavor é redes", "meu maior medo é redes", "redes é meu maior
  // medo". Sem cópula ("meu maior medo, manda redes") não afirma
  // fatia nenhuma.
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const isPonto =
      word === "ponto" && ["forte", "fraco"].includes(words[i + 1]);
    const isStrengthNoun =
      ["forte", "fraco"].includes(word) &&
      (["meu", "minha"].includes(words[i - 1]) || words[i - 1] === "ponto");
    const isAversionNominal = STATE_AVERSION_NOUNS.includes(word);
    if (
      !STATE_DIFFICULTY_NOUNS.includes(word) &&
      !isPonto &&
      !isStrengthNoun &&
      !isAversionNominal &&
      word !== "praia" &&
      word !== "dominio"
    ) {
      continue;
    }
    const possessiveBefore = words
      .slice(Math.max(0, i - 3), i)
      .some((item) => ["meu", "minha", "meus", "minhas"].includes(item));
    const superlativeBefore = words
      .slice(Math.max(0, i - 3), i)
      .some((item) =>
        ["maior", "menor", "principal", "unica", "unico"].includes(item),
      );
    const copulaAround = words
      .slice(Math.max(0, i - 4), i + 5)
      .some((item) =>
        ["e", "sao", "era", "eram", "esta", "ta", "fica", "ficou"].includes(
          item,
        ),
      );
    const tenhoBefore = words
      .slice(Math.max(0, i - 3), i)
      .some((item) =>
        ["tenho", "sinto", "tinha", "tive", "sentia", "senti"].includes(item),
      );
    const fragmentStart =
      i <= 1 && ["em", "com", "de", "da", "do"].includes(words[i + 1]);
    if (isAversionNominal) {
      // Relativa de especificação ("questões que são meu maior medo
      // de redes") especifica o pedido, não afirma estado solto.
      if (
        (possessiveBefore || superlativeBefore) &&
        copulaAround &&
        !stateInRelativeAnchor(words, i)
      ) {
        return true;
      }
      continue;
    }
    // Relativa de especificação ("questões que eu tinha dificuldade
    // de redes", "questões em que eu tinha dificuldade de redes")
    // especifica o pedido, não afirma estado solto.
    if (
      (possessiveBefore ||
        superlativeBefore ||
        copulaAround ||
        tenhoBefore ||
        fragmentStart) &&
      !stateInRelativeAnchor(words, i)
    ) {
      return true;
    }
  }

  // Nível/base/desempenho possessivo: "meu nível em redes é baixo",
  // "minha base em redes é fraca" (a cópula acima já cobre com
  // adjetivo; o fragmento sem adjetivo também é estado).
  for (let i = 0; i < words.length; i++) {
    if (
      ["nivel", "base", "desempenho", "acerto", "aproveitamento"].includes(
        words[i],
      ) &&
      words
        .slice(Math.max(0, i - 2), i)
        .some((item) => ["meu", "minha"].includes(item)) &&
      prepAfter(i + 1, 3)
    ) {
      return true;
    }
  }

  // Travar/sofrer/confundir: "travo em probabilidade", "sofro com
  // sintaxe", "me enrolo em redes", "confundo sintaxe com morfologia",
  // temporal com objeto ("travo quando aparece funções") e temporal
  // topicalizada ("quando aparece funções eu travo" — o conteúdo antes
  // do verbo é a circunstância, não especificação do pedido). O
  // imperfeito é o mesmo paradigma ("eu sofria com redes", "eu me
  // perdia em redes", "eu confundia redes com segurança" — os dois
  // argumentos do confundir são do estado e nenhum vaza), e o objeto
  // direto sem "com" também afirma ("eu confundia redes"). Relativa
  // que especifica o pedido ("questões que eu confundia de redes",
  // "questões que eu sofria de redes") não é estado solto.
  for (let i = 0; i < words.length; i++) {
    if (stateInRelativeAnchor(words, i)) continue;
    if (
      STATE_STRUGGLE_VERBS.includes(words[i]) &&
      (prepAfter(i + 1, 3) ||
        aversionObjectAfter(words, skipStateAdverbs(words, i + 1)) ||
        contentBefore(i) ||
        words
          .slice(Math.max(0, i - 6), i)
          .some((word) =>
            ["em", "no", "na", "com", "de", "quando", "se"].includes(word),
          ))
    ) {
      return true;
    }
    if (
      words[i] === "me" &&
      STATE_REFLEXIVE_STRUGGLE_VERBS.includes(words[i + 1]) &&
      (prepAfter(i + 2, 3) ||
        // Temporal com objeto ("eu me perdia quando aparecia redes",
        // "se caía redes eu me perdia") e fatia topicalizada
        // ("redes eu me perdia") são a circunstância do predicado.
        (["quando", "se"].includes(words[i + 2]) &&
          aversionObjectAfter(words, i + 2)) ||
        contentBefore(i))
    ) {
      return true;
    }
    if (STATE_CONFUSE_VERBS.includes(words[i])) {
      const objectAt = skipStateAdverbs(words, i + 1);
      const objectAfter =
        words.slice(i + 1, i + 7).includes("com") ||
        (words[objectAt] != null &&
          !STATE_FILLERS.has(words[objectAt]) &&
          !["que", "se", "como", "quando", "porque"].includes(
            words[objectAt],
          )) ||
        (["a", "o", "as", "os", "um", "uma"].includes(words[objectAt]) &&
          words[objectAt + 1] != null &&
          !STATE_FILLERS.has(words[objectAt + 1]));
      if (objectAfter || contentBefore(i)) return true;
    }
    // Adiamento em primeira pessoa com objeto: "eu deixo/deixava
    // redes pra depois", "eu deixava pra depois as de redes", "eu
    // sempre deixava as questões de redes para depois", topicalizado
    // ("redes eu deixo pra depois"). Sem objeto ("deixo pra depois,
    // manda redes") não afirma fatia nenhuma e não bloqueia o pedido.
    if (STATE_POSTPONE_VERBS.includes(words[i])) {
      const markerAt = words.findIndex(
        (word, j) =>
          j > i &&
          j <= i + 8 &&
          ["pra", "para"].includes(word) &&
          words[j + 1] === "depois",
      );
      if (markerAt > i) {
        const hasObject = words.some(
          (word, j) =>
            j !== i &&
            j !== markerAt &&
            j !== markerAt + 1 &&
            ![
              "eu",
              "ja",
              "ainda",
              "sempre",
              "tambem",
              "hoje",
              "agora",
              "porque",
              "como",
              "pois",
              "mas",
              "e",
            ].includes(word),
        );
        if (hasObject) return true;
      }
    }
  }

  // Facilidade topicalizada sem cópula: "redes difícil, manda nuvem",
  // "probabilidade tranquilo pra mim". Substantivo de questões antes
  // do adjetivo é especificação do pedido ("questões difíceis de
  // redes, manda aí"), não opinião solta.
  for (let i = 1; i < words.length; i++) {
    if (!STATE_EASE_ADJECTIVES.includes(words[i])) continue;
    if (
      words
        .slice(Math.max(0, i - 3), i)
        .some(
          (word) =>
            QUESTION_NOUNS.includes(word) || STATUS_WORDS.includes(word),
        )
    ) {
      continue;
    }
    if (contentBefore(i) && (praMimAfter(i + 1) || i >= words.length - 2)) {
      return true;
    }
  }
  return false;
}

/**
 * O segmento a partir de `start` abre com afirmação de estado (sujeito
 * ou predicado na cabeça), para separar pedido e estado colados sem
 * pontuação: "manda 6 de nuvem sou fraco em redes", "manda 6 de nuvem
 * redes é meu ponto forte", "manda 6 de nuvem em redes eu vou bem".
 * Fatia topicalizada usa a taxonomia para saber onde a fatia termina e
 * o predicado começa; composto do pedido ("manda 6 de redes e nuvem")
 * não abre estado porque depois da fatia não vem predicado.
 */
function stateAssertionStartsAt(
  words: string[],
  start: number,
  taxonomy?: BankTaxonomy,
): boolean {
  const segment = words.slice(start);
  if (!isStateAssertionSegment(segment)) return false;
  // "e sou fraco em redes" / "e redes é meu ponto forte" depois do
  // pedido: o "e" é conector e quem ancora é o predicado seguinte.
  // Com adjetivo logo depois ("é difícil redes") o "e" é a cópula e
  // ancora ele mesmo, abaixo.
  if (
    segment[0] === "e" &&
    segment[1] != null &&
    !STATE_PREDICATE_ADJECTIVES.includes(segment[1])
  ) {
    return stateAssertionStartsAt(words, start + 1, taxonomy);
  }
  const lead = stateSegmentWords(segment);
  const first = lead[0];
  const second = lead[1];
  // Fragmento nominal/de cansaço só abre estado depois de pedido
  // completo: governado pelo verbo anterior é objeto dele ("quero
  // vencer esse saco/medo de redes", "questões que me dão sono de
  // redes" seguem meta/especificação). Conector colado não governa:
  // "manda nuvem e medo de redes" separa no "e".
  const prevCompleteRequest = (): boolean => {
    if (start === 0) return true;
    const prevAt = words[start - 1] === "e" ? start - 2 : start - 1;
    const prev = words[prevAt];
    const sliceEndsHere =
      taxonomy != null &&
      [1, 2, 3, 4].some(
        (len) =>
          prevAt + 1 - len >= 0 &&
          matchSliceAt(words, prevAt + 1 - len, taxonomy)?.end === prevAt + 1,
      );
    return (
      sliceEndsHere ||
      /^\d{1,3}$/.test(prev) ||
      QUESTION_NOUNS.includes(prev) ||
      STATUS_WORDS.includes(prev) ||
      INDEFINITE_QUANTITY_WORDS.includes(prev) ||
      ["ai", "hoje", "agora", "tambem"].includes(prev)
    );
  };
  // Relativa que especifica o pedido não abre estado: "manda questões
  // que eu gabarito/domino de redes" é um pedido só (o corte, se
  // houver, é no predicado seguinte quando o "que" é causal: "manda
  // nuvem que eu cansei de redes" separa em "cansei"). Exclamativo de
  // aversão abre: "manda 6 de nuvem que preguiça de redes".
  if (first === "que") {
    const exclamativeEnd = aversionNounPhraseEnd(lead, 1);
    return exclamativeEnd > 0 && aversionObjectAfter(lead, exclamativeEnd);
  }
  const headVerbs = [
    "sou",
    "estou",
    "to",
    "acho",
    "considero",
    "tenho",
    "sinto",
    // Sofrimento/confusão/adiamento na cabeça, presente e imperfeito:
    // "manda 6 de nuvem eu sofria com redes", "manda nuvem confundia
    // redes com segurança", "manda nuvem deixo redes pra depois".
    ...STATE_STRUGGLE_VERBS,
    ...STATE_CONFUSE_VERBS,
    ...STATE_POSTPONE_VERBS,
    "fiquei",
    "estava",
    "tava",
    "ando",
    "fico",
    "ficava",
    "ficou",
    "venho",
    "vinha",
    "ficando",
    "comecei",
    "comecando",
    "passei",
    "passando",
    ...STATE_KNOWLEDGE_VERBS,
    // Cansaço/aversão/domínio habitual na cabeça: "manda 6 de nuvem
    // cansei de redes", "manda nuvem eu gabarito redes" (sujeito
    // abaixo), "manda nuvem odeio redes".
    ...STATE_EMOTION_VERBS,
    // Experienciador/onset/dá impessoal/deixa-com na cabeça: "manda
    // nuvem tinha/tive/sentia medo de redes", "manda nuvem criei
    // aversão a redes", "manda nuvem bate um sono com redes", "manda
    // nuvem dá uma preguiça de redes", "manda nuvem deixa com
    // preguiça de redes" (o segmento já é estado, então o nominal
    // tem objeto; "dá/passa questões de redes" não é estado).
    ...STATE_EXPERIENCER_VERBS,
    ...STATE_ONSET_VERBS,
    ...STATE_LEAVE_WITH_VERBS,
    ...STATE_EFFECT_GIVE_VERBS,
    // Efeito com sujeito posposto na cabeça: "manda 6 de nuvem
    // desanima demais redes" (o segmento já é estado, então o
    // sujeito/objeto depois do verbo existe).
    ...STATE_EFFECT_VERBS,
    ...STATE_EFFECT_GERUNDS,
  ];
  if (headVerbs.includes(first)) return true;
  // Fragmento de cansaço/facilidade na cabeça: "manda 6 de nuvem
  // cansado de redes", "manda nuvem saco cheio de redes", "manda
  // nuvem de saco cheio de redes", "manda nuvem moleza pra mim é
  // redes".
  if (
    (STATE_FATIGUE_ADJECTIVES.includes(first) ||
      ["moleza", "fichinha", "barbada", "saco"].includes(first) ||
      (first === "de" && second === "saco" && lead[2] === "cheio")) &&
    prevCompleteRequest()
  ) {
    return true;
  }
  // Fragmento nominal de aversão na cabeça: "manda 6 de nuvem uma
  // aversão enorme a redes", "manda nuvem medo de redes", "manda
  // nuvem que saco de redes" é exclamativo acima (o segmento já é
  // estado, então o nominal tem objeto).
  if (aversionNounPhraseEnd(lead, 0) > 0 && prevCompleteRequest()) {
    return true;
  }
  if (
    first === "me" &&
    [
      "saio",
      "saia",
      "sai",
      "sinto",
      "considero",
      "acho",
      ...STATE_REFLEXIVE_STRUGGLE_VERBS,
      ...STATE_FATIGUE_VERBS,
      ...STATE_EFFECT_VERBS,
      ...STATE_EFFECT_GERUNDS,
      ...STATE_EFFECT_GIVE_VERBS,
      ...STATE_FILL_SACO_VERBS,
      // "manda nuvem me bate uma preguiça de redes", "manda nuvem me
      // deixa/deixou com preguiça de redes".
      ...STATE_ONSET_VERBS,
      ...STATE_LEAVE_WITH_VERBS,
    ].includes(second)
  ) {
    return true;
  }
  if (
    STATE_PERFORMANCE_VERBS.includes(first) &&
    performancePredicateEnd(lead, 1) > 0
  ) {
    return true;
  }
  // Comparativo pelado na cabeça, colado depois do pedido: "manda 10
  // de rl melhor que matemática", "manda nuvem muito pior em redes
  // que em segurança" (o segmento já é estado, então o "que" tem
  // conteúdo; o corte é no comparativo, não na fatia pedida).
  if (
    ["melhor", "pior"].includes(first) ||
    (["muito", "bem", "super"].includes(first) &&
      ["melhor", "pior"].includes(second))
  ) {
    return true;
  }
  // Sujeito/advérbio/negação colados no predicado: "eu domino redes",
  // "já sei redes", "não domino redes", "ainda não sei redes", "eu vou
  // bem em redes", "eu sou fraco em redes", "sempre/já tive pavor de
  // redes", "eu sempre tive medo de redes".
  const subjectLead = [
    "eu",
    "ja",
    "ainda",
    "nao",
    "nunca",
    "jamais",
    "tambem",
    "sempre",
  ];
  if (subjectLead.includes(first)) {
    let restAt = 1;
    while (
      [
        "eu",
        "ja",
        "ainda",
        "nao",
        "nunca",
        "jamais",
        "tambem",
        "sempre",
      ].includes(lead[restAt])
    ) {
      restAt++;
    }
    const restFirst = lead[restAt];
    if (
      headVerbs.includes(restFirst) ||
      (STATE_PERFORMANCE_VERBS.includes(restFirst) &&
        performancePredicateEnd(lead, restAt + 1) > 0) ||
      (restFirst === "me" &&
        [
          "saio",
          "saia",
          "sai",
          "sinto",
          "considero",
          "acho",
          ...STATE_REFLEXIVE_STRUGGLE_VERBS,
          ...STATE_FATIGUE_VERBS,
          ...STATE_EFFECT_VERBS,
          ...STATE_EFFECT_GERUNDS,
          ...STATE_EFFECT_GIVE_VERBS,
          ...STATE_FILL_SACO_VERBS,
          ...STATE_ONSET_VERBS,
          ...STATE_LEAVE_WITH_VERBS,
        ].includes(lead[restAt + 1]))
    ) {
      return true;
    }
  }
  // Nominal na cabeça: "minha maior dificuldade é...", "meu ponto
  // forte é...", "o problema é...", "dificuldade em...", "meu pavor/
  // maior medo é redes". Nominal de aversão só depois de pedido
  // completo: governado por meta é objeto dela ("quero vencer meu
  // maior medo de redes", "quero perder a preguiça que eu tenho de
  // redes" seguem meta, como o fragmento nominal acima).
  if (["meu", "minha", "meus", "minhas", "o", "a"].includes(first)) {
    const nominalHead = lead.slice(1, 4);
    if (
      nominalHead.some(
        (word) =>
          STATE_DIFFICULTY_NOUNS.includes(word) ||
          ["ponto", "forte", "fraco", "praia", "nivel", "base"].includes(word),
      )
    ) {
      return true;
    }
    if (
      nominalHead.some((word) => STATE_AVERSION_NOUNS.includes(word)) &&
      prevCompleteRequest()
    ) {
      return true;
    }
  }
  if (
    STATE_DIFFICULTY_NOUNS.includes(first) ||
    (first === "ponto" && ["forte", "fraco"].includes(second))
  ) {
    // Nominal governado pelo experienciador logo antes ("manda as
    // que eu tinha dificuldade em redes", "manda nuvem eu tinha
    // muita dificuldade em redes") não abre estado: quem abre é o
    // sujeito/verbo, e na relativa nem isso (é especificação).
    const governedByExperiencer = words
      .slice(Math.max(0, start - 3), start)
      .some((word) =>
        ["tenho", "tinha", "tive", "sinto", "sentia", "senti"].includes(word),
      );
    return !governedByExperiencer;
  }
  // Preposição topicalizada: "em redes eu vou bem", "de redes eu
  // entendo", "em banco de dados sou fraco" — predicado logo depois
  // da fatia topicalizada e sem objeto próprio depois dele. Com
  // objeto próprio, a fatia depois da preposição é objeto do pedido
  // anterior, não sujeito do estado: em "manda 6 de nuvem sou fraco
  // em redes" o estado começa em "sou", não em "de nuvem"; em "manda
  // 6 em nuvem sou fraco em redes" idem.
  if (["em", "no", "na", "nos", "nas", "de"].includes(first)) {
    const topicalized = taxonomy ? matchSliceAt(lead, 1, taxonomy) : null;
    const rest = lead.slice(topicalized ? topicalized.end : 2);
    const tail = rest[0] === "eu" ? rest.slice(1) : rest;
    const fillerTail = (from: number): boolean =>
      aversionTailAfter(tail, from) ||
      tail
        .slice(from)
        .every((word) =>
          [
            "hoje",
            "agora",
            "tambem",
            "nisso",
            "bem",
            "muito",
            "tudo",
            "pra",
            "para",
            "mim",
          ].includes(word),
        );
    const tailPerformanceEnd = STATE_PERFORMANCE_VERBS.includes(tail[0])
      ? performancePredicateEnd(tail, 1)
      : tail[0] === "me" && STATE_PERFORMANCE_VERBS.includes(tail[1])
        ? performancePredicateEnd(tail, 2)
        : -1;
    if (tailPerformanceEnd > 0 && fillerTail(tailPerformanceEnd)) {
      return true;
    }
    // Comparativo depois da fatia topicalizada: "manda nuvem em
    // redes melhor que segurança" separa na preposição (redes é o
    // lado esquerdo do comparativo, e o pedido já tem fatia). Sem
    // fatia anterior ("manda 10 em rl melhor que matemática") ou em
    // composto ("manda redes e em nuvem melhor que segurança") a
    // fatia é objeto/item do pedido e o corte é no comparativo.
    if (["melhor", "pior"].includes(tail[0])) {
      return (
        words[start - 1] !== "e" &&
        taxonomy != null &&
        sliceMentionsIn(words.slice(0, start), taxonomy, 0).length > 0
      );
    }
    if (
      ["sou", "estou", "to"].includes(tail[0]) &&
      STATE_PREDICATE_ADJECTIVES.includes(tail[1]) &&
      fillerTail(2)
    ) {
      return true;
    }
    const knowledgeAt =
      ["ja", "ainda", "nao", "nunca"].includes(tail[0]) &&
      STATE_KNOWLEDGE_VERBS.includes(tail[1])
        ? 1
        : STATE_KNOWLEDGE_VERBS.includes(tail[0])
          ? 0
          : -1;
    if (knowledgeAt >= 0 && fillerTail(knowledgeAt + 1)) return true;
    if (STATE_STRUGGLE_VERBS.includes(tail[0]) && fillerTail(1)) {
      return true;
    }
    // Adiamento/confusão sem objeto próprio depois da fatia
    // topicalizada: "de redes eu deixo pra depois", "em redes eu me
    // perdia", "de redes eu confundia com segurança" (o "com" é o
    // segundo argumento, a fatia topicalizada é o primeiro).
    if (
      STATE_POSTPONE_VERBS.includes(tail[0]) &&
      ["pra", "para"].includes(tail[1]) &&
      tail[2] === "depois" &&
      fillerTail(3)
    ) {
      return true;
    }
    if (
      tail[0] === "me" &&
      STATE_REFLEXIVE_STRUGGLE_VERBS.includes(tail[1]) &&
      fillerTail(2)
    ) {
      return true;
    }
    if (STATE_CONFUSE_VERBS.includes(tail[0])) {
      // Com objeto direto próprio ("de nuvem eu confundia redes com
      // segurança") a fatia depois da preposição é do pedido anterior
      // e o estado começa no sujeito/verbo, não na preposição.
      return tail[1] == null || tail[1] === "com" || fillerTail(1);
    }
    // Dificuldade do experienciador sem objeto próprio: "em redes eu
    // tinha/tenho (muita) dificuldade". Com objeto próprio ("de nuvem
    // eu tinha dificuldade em redes") idem: o estado começa no
    // sujeito/verbo.
    if (
      ["tenho", "tinha", "tive", "sinto", "sentia", "senti"].includes(
        tail[0],
      ) &&
      (STATE_DIFFICULTY_NOUNS.includes(tail[1]) ||
        (["muita", "pouca", "uma"].includes(tail[1]) &&
          STATE_DIFFICULTY_NOUNS.includes(tail[2])))
    ) {
      const nounAt = STATE_DIFFICULTY_NOUNS.includes(tail[1]) ? 1 : 2;
      return fillerTail(nounAt + 1);
    }
    // Cansaço/aversão/domínio habitual sem objeto próprio: "de redes
    // eu cansei/enjoei/gabarito/odeio", "de redes já cansei", "de
    // redes não aguento mais", "de redes tô de saco cheio".
    const emotionAt =
      ["ja", "ainda", "nao", "nunca", "jamais"].includes(tail[0]) &&
      STATE_EMOTION_VERBS.includes(tail[1])
        ? 1
        : STATE_EMOTION_VERBS.includes(tail[0])
          ? 0
          : -1;
    if (
      emotionAt >= 0 &&
      tail
        .slice(emotionAt + 1)
        .every((word) =>
          [
            "mais",
            "muito",
            "demais",
            "ja",
            "sempre",
            "bem",
            "hoje",
            "agora",
            "nisso",
            "disso",
          ].includes(word),
        )
    ) {
      return true;
    }
    if (
      ["estou", "to", "ando", "fiquei"].includes(tail[0]) &&
      tail[1] === "de" &&
      tail[2] === "saco" &&
      tail[3] === "cheio" &&
      fillerTail(4)
    ) {
      return true;
    }
    // Aversão nominal sem objeto próprio: "de redes eu tenho/tinha
    // medo", "de redes sempre tive pavor", "de redes tô com
    // preguiça", "de redes estou sentindo preguiça", "de redes me dá
    // sono", "de redes me enche o saco", "de redes me bate uma
    // preguiça", "de redes me deixa com preguiça", "de redes que
    // preguiça".
    const experiencerAt = ["nunca", "nao"].includes(tail[0])
      ? 1
      : skipStateAdverbs(tail, 0);
    const experiencerEnd = experiencerAversionEnd(tail, experiencerAt);
    if (experiencerEnd > 0 && fillerTail(experiencerEnd)) return true;
    const effectBase = skipStateAdverbs(tail, 0);
    const effectAt = tail[effectBase] === "me" ? effectBase + 1 : effectBase;
    if (
      STATE_EFFECT_GIVE_VERBS.includes(tail[effectAt]) ||
      STATE_ONSET_VERBS.includes(tail[effectAt])
    ) {
      const end = aversionNounPhraseEndAfterAdverbs(tail, effectAt + 1);
      if (end > 0 && fillerTail(end)) return true;
    }
    const prepLeaveEnd = leaveWithAversionEnd(tail, effectAt);
    if (prepLeaveEnd > 0 && fillerTail(prepLeaveEnd)) return true;
    const prepFatigueEnd = leaveFatigueEnd(tail, effectAt);
    if (prepFatigueEnd > 0 && fillerTail(prepFatigueEnd)) return true;
    if (tail[effectBase] === "que") {
      const end = aversionNounPhraseEnd(tail, effectBase + 1);
      if (end > 0 && fillerTail(end)) return true;
    }
    if (STATE_FILL_SACO_VERBS.includes(tail[effectAt])) {
      const afterAdverbs = skipStateAdverbs(tail, effectAt + 1);
      const sacoAt = ["o", "meu"].includes(tail[afterAdverbs])
        ? afterAdverbs + 1
        : afterAdverbs;
      if (tail[sacoAt] === "saco" && fillerTail(sacoAt + 1)) return true;
    }
    // Cópula/nominal nu depois da fatia topicalizada: "de
    // probabilidade é um saco", "de probabilidade preguiça/saco".
    if (
      ["e", "ta", "esta", "sao", "era", "parece", "virou"].includes(tail[0])
    ) {
      const end = aversionNounPhraseEnd(tail, skipStateAdverbs(tail, 1));
      if (end > 0 && fillerTail(end)) return true;
    }
    const bareNominalEnd = aversionNounPhraseEnd(tail, effectBase);
    if (bareNominalEnd > 0 && fillerTail(bareNominalEnd)) return true;
    return false;
  }
  // Fatia topicalizada + predicado: "redes é meu ponto forte",
  // "probabilidade tá tranquilo pra mim", "redes eu já domino",
  // "redes não é problema", "sintaxe difícil".
  const slice = taxonomy ? matchSliceAt(lead, 0, taxonomy) : null;
  const predicateAt = slice ? slice.end : 1;
  const at = lead[predicateAt];
  const after = lead[predicateAt + 1];
  if (
    ["e", "ta", "esta", "sao", "era", "eram", "parece", "virou"].includes(at) &&
    (STATE_PREDICATE_ADJECTIVES.includes(after) ||
      ["meu", "minha", "o", "a"].includes(after) ||
      STATE_DIFFICULTY_NOUNS.includes(after) ||
      // "probabilidade é um saco/uma preguiça" colado depois do pedido.
      aversionNounPhraseEnd(lead, predicateAt + 1) > 0 ||
      (["muito", "mais", "menos", "bem"].includes(after) &&
        STATE_PREDICATE_ADJECTIVES.includes(lead[predicateAt + 2])))
  ) {
    return true;
  }
  if (at === "nao" && ["e", "sao", "era"].includes(after)) return true;
  // Fatia topicalizada + ficar + predicado do aluno: "manda conjuntos
  // funções fico travado/desanimado (quando aparece)" — o estado
  // começa na fatia topicalizada, não no "fico".
  if (
    ["fico", "fica", "ficou", "ficando", "ficava", "fiquei"].includes(at) &&
    (STATE_PREDICATE_ADJECTIVES.includes(
      lead[skipStateAdverbs(lead, predicateAt + 1)],
    ) ||
      (lead[predicateAt + 1] === "com" &&
        aversionNounPhraseEnd(lead, predicateAt + 2) > 0))
  ) {
    return true;
  }
  // Predicado verbal com objeto próprio depois da fatia topicalizada:
  // a fatia não é o sujeito dele, é item do pedido anterior e o
  // estado começa no verbo/sujeito seguinte ("manda 6 de redes e
  // nuvem cansei de segurança" treina redes e nuvem; "manda nuvem
  // redes eu cansei" separa em "redes", sem objeto depois do verbo).
  const verbHasOwnObject = (verbAt: number): boolean => {
    let i = verbAt + 1;
    while (
      ["mais", "muito", "demais", "ja", "sempre", "bem", "bastante"].includes(
        lead[i],
      )
    ) {
      i++;
    }
    if (lead[i] == null) return false;
    if (
      ["de", "da", "do", "das", "dos", "em", "no", "na", "com", "a"].includes(
        lead[i],
      )
    ) {
      return lead[i + 1] != null && !STATE_FILLERS.has(lead[i + 1]);
    }
    return !STATE_FILLERS.has(lead[i]) && lead[i] !== "tudo";
  };
  // Experienciador com objeto próprio depois da fatia: ela é item do
  // pedido anterior e o estado começa no sujeito/verbo seguinte
  // ("manda redes e nuvem eu sempre tive medo de segurança" treina
  // redes e nuvem; "manda nuvem redes eu sempre tive medo" separa em
  // "redes", sem objeto depois do nominal).
  const experiencerHasOwnObject = (verbAt: number): boolean => {
    const end = experiencerAversionEnd(lead, verbAt);
    return end > 0 && aversionObjectAfter(lead, end);
  };
  // Objeto próprio do predicado depois da fatia topicalizada: com ele,
  // a fatia é item do composto anterior e o estado começa no
  // sujeito/verbo ("manda redes e nuvem eu confundia segurança com
  // sintaxe" treina redes e nuvem); sem ele, a fatia é o tópico do
  // estado ("manda nuvem redes eu confundia com segurança" separa em
  // redes — o "com" é o segundo argumento do confundir, não objeto
  // direto; "redes eu tinha dificuldade em segurança" idem, o objeto
  // da dificuldade é segurança).
  const stateVerbHasOwnObject = (verbAt: number): boolean => {
    if (STATE_PERFORMANCE_VERBS.includes(lead[verbAt])) {
      // "manda redes e nuvem eu fui mal em segurança": o objeto do
      // desempenho é segurança, a fatia é item do composto e o
      // estado começa no sujeito/verbo. Sem objeto ("manda nuvem
      // redes eu fui mal") a fatia é o tópico do relato.
      const end = performancePredicateEnd(lead, verbAt + 1);
      return (
        end > 0 &&
        ["em", "no", "na", "nos", "nas", "com", "de"].includes(lead[end]) &&
        lead[end + 1] != null &&
        !STATE_FILLERS.has(lead[end + 1])
      );
    }
    if (STATE_CONFUSE_VERBS.includes(lead[verbAt])) {
      const objectAt = skipStateAdverbs(lead, verbAt + 1);
      return (
        lead[objectAt] != null &&
        lead[objectAt] !== "com" &&
        !STATE_FILLERS.has(lead[objectAt])
      );
    }
    if (
      ["tenho", "tinha", "tive", "sinto", "sentia", "senti"].includes(
        lead[verbAt],
      )
    ) {
      const nounAt = ["muita", "pouca", "uma"].includes(lead[verbAt + 1])
        ? verbAt + 2
        : verbAt + 1;
      if (STATE_DIFFICULTY_NOUNS.includes(lead[nounAt])) {
        return (
          ["em", "no", "na", "com", "de", "da", "do"].includes(
            lead[nounAt + 1],
          ) &&
          lead[nounAt + 2] != null &&
          !STATE_FILLERS.has(lead[nounAt + 2])
        );
      }
    }
    return verbHasOwnObject(verbAt);
  };
  if (at === "eu") {
    let verbAt = predicateAt + 1;
    while (
      ["ja", "ainda", "nao", "nunca", "jamais", "sempre", "tambem"].includes(
        lead[verbAt],
      )
    ) {
      verbAt++;
    }
    if (
      headVerbs.includes(lead[verbAt]) ||
      (STATE_PERFORMANCE_VERBS.includes(lead[verbAt]) &&
        performancePredicateEnd(lead, verbAt + 1) > 0) ||
      (lead[verbAt] === "me" &&
        (STATE_REFLEXIVE_STRUGGLE_VERBS.includes(lead[verbAt + 1]) ||
          (STATE_PERFORMANCE_VERBS.includes(lead[verbAt + 1]) &&
            performancePredicateEnd(lead, verbAt + 2) > 0)))
    ) {
      if (
        !(
          ((STATE_KNOWLEDGE_VERBS.includes(lead[verbAt]) ||
            STATE_EMOTION_VERBS.includes(lead[verbAt]) ||
            STATE_STRUGGLE_VERBS.includes(lead[verbAt]) ||
            STATE_CONFUSE_VERBS.includes(lead[verbAt]) ||
            STATE_POSTPONE_VERBS.includes(lead[verbAt]) ||
            STATE_PERFORMANCE_VERBS.includes(lead[verbAt]) ||
            STATE_EXPERIENCER_VERBS.includes(lead[verbAt])) &&
            stateVerbHasOwnObject(verbAt)) ||
          (lead[verbAt] === "me" && stateVerbHasOwnObject(verbAt + 1)) ||
          experiencerHasOwnObject(verbAt)
        )
      ) {
        return true;
      }
    }
  }
  // Advérbio + predicado depois da fatia: "redes sempre tive medo",
  // "redes já cansei" (emoção abaixo), "redes sempre me deixa com
  // preguiça", com a mesma guarda de objeto.
  if (
    (STATE_ADVERBS.includes(at) || ["nao", "nunca", "jamais"].includes(at)) &&
    (headVerbs.includes(after) ||
      (STATE_PERFORMANCE_VERBS.includes(after) &&
        performancePredicateEnd(lead, predicateAt + 2) > 0)) &&
    !STATE_EMOTION_VERBS.includes(after)
  ) {
    return !(
      experiencerHasOwnObject(predicateAt + 1) ||
      ((STATE_KNOWLEDGE_VERBS.includes(after) ||
        STATE_STRUGGLE_VERBS.includes(after) ||
        STATE_CONFUSE_VERBS.includes(after) ||
        STATE_POSTPONE_VERBS.includes(after) ||
        STATE_PERFORMANCE_VERBS.includes(after) ||
        STATE_EXPERIENCER_VERBS.includes(after)) &&
        stateVerbHasOwnObject(predicateAt + 1))
    );
  }
  if (
    STATE_ADVERBS.includes(at) &&
    after === "me" &&
    (STATE_REFLEXIVE_STRUGGLE_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_EFFECT_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_EFFECT_GERUNDS.includes(lead[predicateAt + 2]) ||
      STATE_EFFECT_GIVE_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_FILL_SACO_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_ONSET_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_LEAVE_WITH_VERBS.includes(lead[predicateAt + 2]))
  ) {
    return true;
  }
  // Nominal de aversão nu depois da fatia, sem objeto próprio:
  // "manda aritmética probabilidade preguiça/saco/medo". Com objeto
  // próprio ("manda redes e nuvem preguiça de segurança") a fatia é
  // item do composto e o estado começa no nominal.
  const bareNominalEnd = aversionNounPhraseEnd(lead, predicateAt);
  if (bareNominalEnd > 0 && aversionTailAfter(lead, bareNominalEnd)) {
    return true;
  }
  // Exclamativo depois da fatia topicalizada: "redes que preguiça".
  if (at === "que" && aversionNounPhraseEnd(lead, predicateAt + 1) > 0) {
    return true;
  }
  if (
    STATE_EASE_ADJECTIVES.includes(at) &&
    // Artigo na cabeça é sintagma nominal governado pelo verbo
    // anterior ("quero vencer o saco de redes"), não fatia
    // topicalizada + predicado; o fragmento nominal acima já
    // decide com a guarda de pedido completo.
    (slice != null ||
      !["o", "a", "os", "as", "um", "uma", "meu", "minha"].includes(first))
  ) {
    return true;
  }
  if (at === "pra" && after === "mim") return true;
  // Fatia topicalizada + cansaço/aversão/efeito: "redes me cansa",
  // "redes me deixa cansado/com preguiça", "redes cansa", "redes
  // cansei/odeio/gabarito", "redes já cansei", "redes não aguento
  // mais", "redes me dá sono", "redes me enche o saco", "redes me
  // bate uma preguiça", "redes tenho/tinha medo", "redes tô com
  // preguiça", "redes estou sentindo preguiça".
  if (
    at === "me" &&
    (STATE_EFFECT_VERBS.includes(after) ||
      STATE_EFFECT_GERUNDS.includes(after) ||
      STATE_EFFECT_GIVE_VERBS.includes(after) ||
      STATE_FILL_SACO_VERBS.includes(after) ||
      STATE_ONSET_VERBS.includes(after) ||
      STATE_LEAVE_WITH_VERBS.includes(after))
  ) {
    return true;
  }
  if (STATE_EFFECT_VERBS.includes(at)) return true;
  if (
    STATE_EFFECT_GIVE_VERBS.includes(at) ||
    STATE_FILL_SACO_VERBS.includes(at) ||
    STATE_ONSET_VERBS.includes(at) ||
    STATE_LEAVE_WITH_VERBS.includes(at)
  ) {
    return true;
  }
  // "redes está/tá me enchendo o saco/dando sono/deixando com
  // preguiça", "redes não me dá sono": cópula/negação entre a fatia e
  // o clítico do efeito.
  if (
    ["esta", "ta", "estava", "tava", "nao"].includes(at) &&
    after === "me" &&
    (STATE_EFFECT_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_EFFECT_GERUNDS.includes(lead[predicateAt + 2]) ||
      STATE_EFFECT_GIVE_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_FILL_SACO_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_ONSET_VERBS.includes(lead[predicateAt + 2]) ||
      STATE_LEAVE_WITH_VERBS.includes(lead[predicateAt + 2]))
  ) {
    return true;
  }
  // Experienciador depois da fatia: sem objeto próprio ela é o tópico
  // ("manda nuvem redes tenho medo"); com objeto próprio ela é item do
  // pedido composto e o estado começa no verbo ("manda redes e nuvem
  // tenho medo de segurança" treina redes e nuvem).
  const experiencerEnd = experiencerAversionEnd(lead, predicateAt);
  if (experiencerEnd > 0) {
    return !aversionObjectAfter(lead, experiencerEnd);
  }
  if (STATE_EMOTION_VERBS.includes(at)) {
    return !verbHasOwnObject(predicateAt);
  }
  if (
    ["ja", "ainda", "nao", "nunca", "jamais"].includes(at) &&
    STATE_EMOTION_VERBS.includes(after)
  ) {
    return !verbHasOwnObject(predicateAt + 1);
  }
  // Fatia topicalizada + sofrimento/confusão/adiamento/desempenho:
  // "redes sofria", "redes confundia com segurança", "redes deixo pra
  // depois", "redes ia mal", "redes me perdia", "redes fui mal",
  // "redes travei", "redes me saí mal". Com objeto próprio depois do
  // predicado ("manda redes e nuvem confundia segurança com
  // sintaxe", "manda redes e nuvem ia/fui mal em segurança") a fatia
  // é item do composto e o estado começa no verbo.
  if (
    at === "me" &&
    (STATE_REFLEXIVE_STRUGGLE_VERBS.includes(after) ||
      (STATE_PERFORMANCE_VERBS.includes(after) &&
        performancePredicateEnd(lead, predicateAt + 2) > 0))
  ) {
    return !stateVerbHasOwnObject(predicateAt + 1);
  }
  if (
    STATE_STRUGGLE_VERBS.includes(at) ||
    STATE_CONFUSE_VERBS.includes(at) ||
    STATE_POSTPONE_VERBS.includes(at)
  ) {
    return !stateVerbHasOwnObject(predicateAt);
  }
  if (
    STATE_PERFORMANCE_VERBS.includes(at) &&
    performancePredicateEnd(lead, predicateAt + 1) > 0
  ) {
    return !stateVerbHasOwnObject(predicateAt);
  }
  // Fatia topicalizada + comparativo pelado: "manda nuvem redes
  // melhor que segurança" separa em redes (lado esquerdo do
  // comparativo, e o pedido já tem fatia). Sem fatia anterior
  // ("manda 10 de rl melhor que matemática"), governada por
  // preposição ("manda nuvem de redes melhor que segurança") ou em
  // composto ("manda redes e nuvem melhor que segurança") a fatia é
  // objeto/item do pedido e o corte é no comparativo.
  if (
    ["melhor", "pior"].includes(at) ||
    (["muito", "bem", "super"].includes(at) &&
      ["melhor", "pior"].includes(after))
  ) {
    return (
      !["e", "de", "da", "do", "em", "no", "na", "nos", "nas"].includes(
        words[start - 1],
      ) &&
      taxonomy != null &&
      sliceMentionsIn(words.slice(0, start), taxonomy, 0).length > 0
    );
  }
  return false;
}

/**
 * Predicado de estado sem fatia própria, que só faz sentido com o
 * tópico topicalizado na oração anterior: "redes, eu domino, manda 6
 * de nuvem", "em redes, eu vou bem, manda 6 de nuvem", "sintaxe, o
 * problema, manda 5 de morfologia", "probabilidade, é difícil, manda
 * 6 de estatística". Sozinho não ignora nada (não há fatia para vazar);
 * quem o liga ao tópico é a passagem do tópico topicalizado no parse.
 */
function isAnaphoricStatePredicate(rawWords: string[]): boolean {
  const words = stateSegmentWords(rawWords);
  const tail = words[0] === "eu" ? words.slice(1) : words;
  const fillerTail = (from: number): boolean =>
    tail
      .slice(from)
      .every((word) =>
        [
          "hoje",
          "agora",
          "tambem",
          "nisso",
          "bem",
          "muito",
          "tudo",
          "pra",
          "para",
          "mim",
        ].includes(word),
      );
  const anaphoricPerformanceEnd = STATE_PERFORMANCE_VERBS.includes(tail[0])
    ? performancePredicateEnd(tail, 1)
    : tail[0] === "me" && STATE_PERFORMANCE_VERBS.includes(tail[1])
      ? performancePredicateEnd(tail, 2)
      : -1;
  if (anaphoricPerformanceEnd > 0 && fillerTail(anaphoricPerformanceEnd)) {
    return true;
  }
  // Comparativo sem lado esquerdo, com o tópico anterior: "redes,
  // melhor que segurança, manda nuvem" (o lado direito é o segundo
  // argumento; o primeiro é o tópico, como no confundir com "com").
  if (
    (["melhor", "pior"].includes(tail[0]) && tail[1] === "que") ||
    (["muito", "bem", "super"].includes(tail[0]) &&
      ["melhor", "pior"].includes(tail[1]) &&
      tail[2] === "que")
  ) {
    return tail.some(
      (word, i) => i > tail.indexOf("que") && !STATE_FILLERS.has(word),
    );
  }
  const knowledgeAt =
    ["ja", "ainda", "nao", "nunca"].includes(tail[0]) &&
    STATE_KNOWLEDGE_VERBS.includes(tail[1])
      ? 1
      : STATE_KNOWLEDGE_VERBS.includes(tail[0])
        ? 0
        : -1;
  if (knowledgeAt >= 0 && fillerTail(knowledgeAt + 1)) return true;
  if (STATE_STRUGGLE_VERBS.includes(tail[0]) && fillerTail(1)) {
    return true;
  }
  // Imperfeito/presente sem fatia própria, com o tópico anterior:
  // "redes, eu me perdia, manda nuvem", "redes, eu confundia (com
  // segurança), manda nuvem" (o "com" é o segundo argumento; o
  // primeiro é o tópico), "redes, eu deixo/deixava pra depois, manda
  // nuvem", "redes, eu tinha (muita) dificuldade, manda nuvem",
  // "redes, eu prefiro/preferia, manda nuvem".
  if (
    tail[0] === "me" &&
    STATE_REFLEXIVE_STRUGGLE_VERBS.includes(tail[1]) &&
    fillerTail(2)
  ) {
    return true;
  }
  if (STATE_CONFUSE_VERBS.includes(tail[0])) {
    return (
      fillerTail(1) ||
      (tail[1] === "com" &&
        tail.slice(2).some((word) => !STATE_FILLERS.has(word)))
    );
  }
  if (
    STATE_POSTPONE_VERBS.includes(tail[0]) &&
    ["pra", "para"].includes(tail[1]) &&
    tail[2] === "depois" &&
    fillerTail(3)
  ) {
    return true;
  }
  if (
    ["tenho", "tinha", "tive", "sinto", "sentia", "senti"].includes(tail[0]) &&
    (STATE_DIFFICULTY_NOUNS.includes(tail[1]) ||
      (["muita", "pouca", "uma"].includes(tail[1]) &&
        STATE_DIFFICULTY_NOUNS.includes(tail[2])))
  ) {
    const nounAt = STATE_DIFFICULTY_NOUNS.includes(tail[1]) ? 1 : 2;
    if (fillerTail(nounAt + 1)) return true;
  }
  if (PREFERENCE_WORDS.includes(tail[0]) && fillerTail(1)) {
    return true;
  }
  // Cópula + predicado sem sujeito próprio: "probabilidade, é
  // difícil/é um saco/é uma preguiça (quando aparece), manda
  // aritmética".
  if (["e", "ta", "esta", "sao", "era", "parece", "virou"].includes(words[0])) {
    const at = skipStateAdverbs(words, 1);
    let end = aversionNounPhraseEnd(words, at);
    if (end < 0) {
      const nounAt = ["um", "uma", "o", "a"].includes(words[at]) ? at + 1 : at;
      if (
        STATE_EASE_ADJECTIVES.includes(words[nounAt]) ||
        ["moleza", "fichinha", "barbada"].includes(words[nounAt])
      ) {
        end = nounAt + 1;
      }
    }
    if (end > 0 && aversionTailAfter(words, end)) return true;
  }
  // Cansaço/aversão/domínio habitual sem objeto próprio: "redes,
  // cansei/enjoei/odeio/eu gabarito, manda nuvem", "redes, não
  // aguento mais, manda nuvem", "redes, tô cansado/de saco cheio,
  // manda nuvem", "redes, me cansa/me deixa cansado, manda nuvem",
  // "redes, cansado/moleza, manda nuvem".
  const emotionTail = (from: number): boolean => aversionTailAfter(tail, from);
  const emotionAt =
    ["ja", "ainda", "nao", "nunca", "jamais"].includes(tail[0]) &&
    STATE_EMOTION_VERBS.includes(tail[1])
      ? 1
      : STATE_EMOTION_VERBS.includes(tail[0])
        ? 0
        : -1;
  if (emotionAt >= 0 && emotionTail(emotionAt + 1)) return true;
  if (
    tail[0] === "me" &&
    (STATE_FATIGUE_VERBS.includes(tail[1]) ||
      STATE_EFFECT_VERBS.includes(tail[1]) ||
      STATE_EFFECT_GERUNDS.includes(tail[1])) &&
    emotionTail(2)
  ) {
    return true;
  }
  // Efeito sem clítico e sem objeto próprio: "redes, desanima
  // demais/cansa muito, manda nuvem".
  if (
    (STATE_EFFECT_VERBS.includes(tail[0]) ||
      STATE_EFFECT_GERUNDS.includes(tail[0])) &&
    emotionTail(1)
  ) {
    return true;
  }
  // "redes, me deixa (sempre) cansado/de saco cheio (quando
  // aparece), manda nuvem".
  const anaphoricFatigueEnd =
    tail[0] === "me" ? leaveFatigueEnd(tail, 1) : leaveFatigueEnd(tail, 0);
  if (anaphoricFatigueEnd > 0 && emotionTail(anaphoricFatigueEnd)) {
    return true;
  }
  if (
    ["isso", "esse", "essa"].includes(words[0]) &&
    words[1] === "me" &&
    (STATE_EFFECT_VERBS.includes(words[2]) ||
      STATE_EFFECT_GERUNDS.includes(words[2]))
  ) {
    return true;
  }
  if (
    [
      "estou",
      "to",
      "ando",
      "fiquei",
      "estava",
      "tava",
      // "funções, fico travado/desanimado (quando aparece), manda
      // conjuntos": ficar é a cópula do predicado anafórico também.
      "fico",
      "fica",
      "ficando",
      "ficava",
      "ficou",
    ].includes(tail[0])
  ) {
    const at = skipStateAdverbs(tail, 1);
    if (
      (STATE_FATIGUE_ADJECTIVES.includes(tail[at]) && emotionTail(at + 1)) ||
      (tail[at] === "de" &&
        tail[at + 1] === "saco" &&
        tail[at + 2] === "cheio" &&
        emotionTail(at + 3))
    ) {
      return true;
    }
  }
  if (
    (STATE_FATIGUE_ADJECTIVES.includes(words[0]) ||
      ["moleza", "fichinha", "barbada", "saco"].includes(words[0])) &&
    aversionTailAfter(words, 1)
  ) {
    return true;
  }
  if (
    words[0] === "saco" &&
    words[1] === "cheio" &&
    aversionTailAfter(words, 2)
  ) {
    return true;
  }
  // Aversão nominal sem objeto próprio: "redes, tenho/tinha medo/tô
  // com preguiça/sinto uma aversão enorme/estou sentindo preguiça/
  // sempre tive pavor, manda nuvem", "redes, me dá sono/me enche o
  // saco/me bate uma preguiça/me deixa com preguiça/dá preguiça/bate
  // um sono, manda nuvem", "redes, uma aversão enorme/que preguiça/
  // meu maior medo, manda nuvem".
  const aversionAt = ["nao", "nunca"].includes(tail[0])
    ? 1
    : skipStateAdverbs(tail, 0);
  const experiencerEnd = experiencerAversionEnd(tail, aversionAt);
  if (experiencerEnd > 0 && emotionTail(experiencerEnd)) return true;
  if (tail[aversionAt] === "que") {
    const end = aversionNounPhraseEnd(tail, aversionAt + 1);
    if (end > 0 && emotionTail(end)) return true;
  }
  const effectAt =
    tail[aversionAt] === "me"
      ? aversionAt + 1
      : ["isso", "esse", "essa"].includes(words[0]) && words[1] === "me"
        ? 2
        : aversionAt;
  const effectWords =
    ["isso", "esse", "essa"].includes(words[0]) && words[1] === "me"
      ? words
      : tail;
  if (
    STATE_EFFECT_GIVE_VERBS.includes(effectWords[effectAt]) ||
    STATE_ONSET_VERBS.includes(effectWords[effectAt])
  ) {
    const end = aversionNounPhraseEndAfterAdverbs(effectWords, effectAt + 1);
    if (end > 0 && aversionTailAfter(effectWords, end)) {
      return true;
    }
  }
  const anaphoricLeaveEnd = leaveWithAversionEnd(effectWords, effectAt);
  if (
    anaphoricLeaveEnd > 0 &&
    aversionTailAfter(effectWords, anaphoricLeaveEnd)
  ) {
    return true;
  }
  if (STATE_FILL_SACO_VERBS.includes(effectWords[effectAt])) {
    const afterAdverbs = skipStateAdverbs(effectWords, effectAt + 1);
    const sacoAt = ["o", "meu"].includes(effectWords[afterAdverbs])
      ? afterAdverbs + 1
      : afterAdverbs;
    if (
      effectWords[sacoAt] === "saco" &&
      aversionTailAfter(effectWords, sacoAt + 1)
    ) {
      return true;
    }
  }
  const nominalEnd = aversionNounPhraseEnd(tail, aversionAt);
  if (nominalEnd > 0 && emotionTail(nominalEnd)) return true;
  return (
    ["o", "a"].includes(words[0]) &&
    STATE_DIFFICULTY_NOUNS.includes(words[1]) &&
    words.length <= 3
  );
}

/** Segmento afirma passado/explicação/estado, sem pedido governando. */
/**
 * Preferência pelada, sem âncora de treino: "prefiro redes",
 * "eu preferia redes a nuvem". É opinião/estado para fins de
 * segmentação (o pedido colado depois dela é escopo novo: "prefiro
 * redes 6 de nuvem aí", "prefiro redes quero nuvem"); com quantidade/
 * substantivo/status/umas/prática ela é o próprio pedido ("prefiro 7
 * de redes", "prefiro questões de redes") e não entra aqui. Quem
 * decide se a fatia dela especifica um pedido genérico ou vaza para
 * um pedido específico é a lógica de candidata no parse.
 */
function isBarePreferenceSegment(words: string[]): boolean {
  const preferenceAt = words.findIndex((word) =>
    PREFERENCE_WORDS.includes(word),
  );
  if (preferenceAt < 0) return false;
  const after = words.slice(preferenceAt + 1);
  // Objeto escolhido dito e segmento fechado: "prefiro" sozinho (a
  // quantidade seguinte é dele: "prefiro 7 de estatística") e
  // "prefiro descansar a" (a alternativa seguinte é o treino
  // recusado) não são preferência pelada completa.
  const hasChosenObject = after.some(
    (word) =>
      !NEGATION_FILLERS.has(word) &&
      !["a", "do", "que", "em", "de", "da", "das", "dos"].includes(word),
  );
  const closedSegment = !["a", "do", "que", "em", "de", "da"].includes(
    after[after.length - 1],
  );
  return (
    hasChosenObject &&
    closedSegment &&
    !after.some(
      (word, j) =>
        QUESTION_NOUNS.includes(word) ||
        STATUS_WORDS.includes(word) ||
        INDEFINITE_QUANTITY_WORDS.includes(word) ||
        /^\d{1,3}$/.test(word) ||
        spelledNumberAt(after, j) != null ||
        stemAt(word, PRACTICE_STEMS),
    )
  );
}

function isReportLikeSegment(words: string[]): boolean {
  if (isStateAssertionSegment(words)) return true;
  if (isBarePreferenceSegment(words)) return true;
  if (pastReportVerbIndices(words).length > 0) return true;
  if (
    words.some((word) => stemAt(word, EXPLAIN_STEMS)) &&
    !words.some(
      (word) => stemAt(word, OBTAIN_STEMS) || PREFERENCE_WORDS.includes(word),
    )
  ) {
    // Desejo de explicação ("quero entender redes") é escopo de
    // explicação, não pedido de treino da fatia explicada.
    return true;
  }
  // Fragmento temporal com objeto: "ontem redes", "ontem 20 de redes".
  return (
    hasPastTimeMarker(words) &&
    words.some(
      (word) =>
        QUESTION_NOUNS.includes(word) ||
        STATUS_WORDS.includes(word) ||
        /^\d{1,3}$/.test(word) ||
        ![
          "ontem",
          "anteontem",
          "semana",
          "mes",
          "passada",
          "passado",
          "ultimamente",
          "recentemente",
          "mais",
          "cedo",
          "hoje",
          "eu",
        ].includes(word),
    )
  );
}

/** Segmento pede treino: obtenção/desejo/preferência/bora ou telegráfico. */
function isRequestLikeSegment(words: string[]): boolean {
  if (
    words.some(
      (word) =>
        OBTAIN_IMPERATIVES.includes(word) ||
        DESIRE_WORDS.includes(word) ||
        PREFERENCE_WORDS.includes(word) ||
        ["bora", "vamos"].includes(word),
    )
  ) {
    return true;
  }
  // Telegráfico quantidade/umas + de/substantivo/status: "8 de nuvem".
  for (let i = 0; i < words.length; i++) {
    const spelled = spelledNumberAt(words, i);
    const span = /^\d{1,3}$/.test(words[i])
      ? 1
      : spelled && spelled.value > 1
        ? spelled.span
        : INDEFINITE_QUANTITY_WORDS.includes(words[i])
          ? 1
          : 0;
    if (
      span &&
      ["de", "da", "do"].includes(words[i + span]) &&
      words[i + span + 1]
    ) {
      return true;
    }
  }
  return (
    words.some((word) => QUESTION_NOUNS.includes(word)) &&
    words.some((word) => ["de", "da", "do"].includes(word))
  );
}

/**
 * Relato/estado e pedido colados sem pontuação são escopos separados:
 * "errei 5 de português ontem manda 8 de nuvem", "manda 8 de nuvem
 * errei 5 ontem", "ontem fiz redes 8 de nuvem aí", "manda nuvem porque
 * errei redes", "sou fraco em redes manda 6 de nuvem", "manda 6 de
 * nuvem sou fraco em redes", "manda 6 de nuvem já que domino redes".
 * Sem separar, a fatia/quantidade do relato/estado mora na mesma
 * oração do pedido e vaza para a ação. Relativa de status não separa
 * ("manda as que eu errei de redes" é um pedido só).
 */
function splitReportRequestSegments(
  clauses: RequestClause[],
  taxonomy?: BankTaxonomy,
): RequestClause[] {
  const result: RequestClause[] = [];
  for (const clause of clauses) {
    const { words } = clause;
    const boundaries = new Set<number>();
    let segmentStart = 0;
    const addBoundary = (at: number) => {
      if (at > segmentStart) {
        boundaries.add(at);
        segmentStart = at;
      }
    };
    for (let i = 1; i < words.length; i++) {
      const before = words.slice(segmentStart, i);
      const word = words[i];
      const prev = words[i - 1];
      // Pedido depois de outro escopo: imperativo de obtenção separa
      // sempre ("pula redes manda nuvem"); desejo/preferência/bora só
      // depois de relato/explicação ou de pedido/recusa completo
      // ("estudei redes ontem quero nuvem", "não quero redes quero
      // nuvem") — dentro de cleft/recusa ele é o verbo governado ("o
      // que eu menos quero é redes", "nem mesmo quero saber de redes",
      // "não é preciso incluir redes"). Prática no infinitivo só depois
      // de relato ("ontem fiz redes treinar nuvem"); subordinada a
      // desejo/meta/recusa ela não separa ("quero revisar a teoria",
      // "não vou treinar português", "minha meta é resolver questões").
      // "redes me dá/passa/traz sono/preguiça" é efeito sobre o aluno,
      // não pedido colado: o corte em "me" separaria o sujeito do
      // predicado de estado e a fatia vazaria como especificação.
      // Idem fragmento/exclamativo de aversão + efeito: "que preguiça
      // me dá redes" afirma estado, não pede redes.
      const aversionFragmentBefore =
        (before[0] === "que" &&
          aversionNounPhraseEnd(before, 1) > 0 &&
          aversionTailAfter(before, aversionNounPhraseEnd(before, 1))) ||
        (aversionNounPhraseEnd(before, 0) > 0 &&
          aversionTailAfter(before, aversionNounPhraseEnd(before, 0)));
      const giveVerbHere =
        STATE_EFFECT_GIVE_VERBS.includes(word) ||
        (word === "me" && STATE_EFFECT_GIVE_VERBS.includes(words[i + 1]));
      const obtainStart =
        ((OBTAIN_IMPERATIVES.includes(word) && !isAversionGiveAt(words, i)) ||
          word === "rola" ||
          (word === "me" &&
            (OBTAIN_IMPERATIVES.includes(words[i + 1]) ||
              words[i + 1] === "da") &&
            !isAversionGiveAt(words, i + 1))) &&
        !(aversionFragmentBefore && giveVerbHere);
      const desireStart =
        DESIRE_WORDS.includes(word) ||
        PREFERENCE_WORDS.includes(word) ||
        ["bora", "vamos"].includes(word);
      const practiceStart = [
        "treinar",
        "praticar",
        "resolver",
        "refazer",
        "revisar",
      ].includes(word);
      const beforeScope = ["nao", "nunca", "jamais", "nem"].includes(prev)
        ? before.slice(0, -1)
        : before;
      const relativeGuard = (() => {
        for (let q = i - 1; q >= Math.max(segmentStart, i - 5); q--) {
          if (words[q] !== "que") continue;
          return words.slice(q + 1, i).every((item) =>
            [
              "eu",
              "voce",
              // "questões que me dão/deixam com preguiça de redes":
              // clítico da relativa de especificação.
              "me",
              "te",
              "menos",
              "mais",
              "mesmo",
              "nem",
              "nao",
              "nunca",
              "jamais",
              "ja",
              "tambem",
              "estou",
              "to",
              "ando",
              "venho",
              "estava",
              "tava",
              // "questões que eu sempre tive medo de redes",
              // "questões que são meu maior medo de redes": o
              // predicado da relativa não abre escopo novo.
              "sempre",
              "ainda",
              "sao",
              "e",
              "meu",
              "minha",
              "meus",
              "minhas",
              "maior",
              "menor",
              "principal",
              "um",
              "uma",
              "uns",
              "umas",
              "com",
              ...STATE_ADVERBS,
            ].includes(item),
          );
        }
        return false;
      })();
      const segmentHasContent = beforeScope.some(
        (item) =>
          !NEGATION_FILLERS.has(item) &&
          ![
            "que",
            "porque",
            "como",
            "quando",
            "se",
            "menos",
            "mais",
            "nem",
            "mesmo",
            "nao",
            "nunca",
            "jamais",
            "e",
          ].includes(item),
      );
      const desireScopeBefore =
        isReportLikeSegment(beforeScope) ||
        (beforeScope.some(
          (item) =>
            OBTAIN_IMPERATIVES.includes(item) ||
            DESIRE_WORDS.includes(item) ||
            PREFERENCE_WORDS.includes(item),
        ) &&
          beforeScope.length > 1);
      // Marcador de futuro sozinho governa o imperativo seguinte:
      // "mais tarde me manda questões" é entrega depois, não escopo novo.
      const futureOnlyScope =
        beforeScope.length > 0 &&
        beforeScope.every((item) =>
          [
            "mais",
            "tarde",
            "amanha",
            "depois",
            "semana",
            "mes",
            "que",
            "vem",
            "futuramente",
            "no",
            "futuro",
            "eu",
            "me",
            "te",
            "por",
            "favor",
          ].includes(item),
        );
      const requestStart =
        (obtainStart && segmentHasContent && !futureOnlyScope) ||
        (desireStart &&
          desireScopeBefore &&
          ![
            "menos",
            "mais",
            "nem",
            "mesmo",
            "estou",
            "to",
            "ando",
            "venho",
          ].includes(prev)) ||
        (practiceStart && isReportLikeSegment(beforeScope));
      if (
        requestStart &&
        !relativeGuard &&
        !["porque", "pra", "para", "se", "como", "quando"].includes(prev)
      ) {
        // Negação colada no pedido abre o escopo dela: "fiz redes ontem
        // não quero nuvem manda sintaxe" recusa nuvem, não pede.
        addBoundary(
          ["nao", "nunca", "jamais", "nem"].includes(prev) ? i - 1 : i,
        );
        continue;
      }
      // Estado depois do pedido colado: "manda 6 de nuvem sou fraco em
      // redes", "manda nuvem redes é meu ponto forte", "manda 6 de
      // nuvem em redes eu vou bem". Só com o pedido já completo antes
      // (âncora/fatia/quantidade dita e sem preposição pendurada):
      // dentro do pedido, a fatia seguinte ainda é objeto dele.
      const beforeLast = before[before.length - 1];
      const beforeCompleteRequest =
        (isRequestLikeSegment(before) ||
          (hasStem(before, PRACTICE_STEMS) && before.length > 1)) &&
        ![
          "de",
          "da",
          "do",
          "em",
          "no",
          "na",
          "e",
          "que",
          "com",
          "pra",
          "para",
          "a",
          "o",
          "as",
          "os",
          "um",
          "uma",
          "umas",
          "uns",
        ].includes(beforeLast) &&
        !OBTAIN_IMPERATIVES.includes(beforeLast) &&
        !DESIRE_WORDS.includes(beforeLast) &&
        !PREFERENCE_WORDS.includes(beforeLast) &&
        (before.some(
          (item) =>
            QUESTION_NOUNS.includes(item) ||
            STATUS_WORDS.includes(item) ||
            INDEFINITE_QUANTITY_WORDS.includes(item) ||
            /^\d{1,3}$/.test(item) ||
            spelledNumberAt(before, before.indexOf(item)) != null,
        ) ||
          (taxonomy != null && clauseHasSlice(before, taxonomy)) ||
          before.length > 1);
      if (
        beforeCompleteRequest &&
        !relativeGuard &&
        stateAssertionStartsAt(words, i, taxonomy)
      ) {
        addBoundary(i);
        continue;
      }
      // Telegráfico depois do relato/estado: quantidade/umas + de +
      // fatia, com o objeto do relato/estado já dito (não é a
      // quantidade do próprio
      // relato, colada no verbo: "fiz 20 de redes 8 de nuvem aí").
      const spelled = spelledNumberAt(words, i);
      const quantitySpan = /^\d{1,3}$/.test(word)
        ? 1
        : spelled && spelled.value > 1
          ? spelled.span
          : INDEFINITE_QUANTITY_WORDS.includes(word)
            ? 1
            : 0;
      if (
        quantitySpan &&
        ["de", "da", "do"].includes(words[i + quantitySpan]) &&
        words[i + quantitySpan + 1] &&
        !["nao", "nunca", "jamais", "nem"].includes(prev) &&
        isReportLikeSegment(before) &&
        !PAST_REPORT_VERBS.includes(prev) &&
        (before.some(
          (item) =>
            hasPastTimeMarker([item]) ||
            QUESTION_NOUNS.includes(item) ||
            STATUS_WORDS.includes(item) ||
            /^\d{1,3}$/.test(item) ||
            // Objeto do relato já nomeado antes da quantidade nova:
            // palavra de conteúdo depois do verbo de relato.
            (pastReportVerbIndices(before).length > 0 &&
              before.indexOf(item) >
                Math.max(...pastReportVerbIndices(before)) &&
              !["eu", "ja", "tambem", "muito", "bem"].includes(item)),
        ) ||
          // Objeto do estado já nomeado: "sou fraco em redes 6 de
          // nuvem aí", "minha maior dificuldade é probabilidade 6 de
          // estatística aí", "prefiro redes 6 de nuvem aí" — a
          // quantidade nova é o pedido, não o objeto do estado (que
          // viria depois de preposição/cópula).
          ((isStateAssertionSegment(before) ||
            isBarePreferenceSegment(before)) &&
            ![
              "em",
              "no",
              "na",
              "de",
              "da",
              "do",
              "com",
              "e",
              "que",
              "pra",
              "para",
              "meu",
              "minha",
              "o",
              "a",
            ].includes(prev)))
      ) {
        addBoundary(i);
        continue;
      }
      // Relato depois do pedido: verbo principal de relato (fora de
      // relativa), com marcador temporal colado entrando no relato.
      if (
        PAST_REPORT_VERBS.includes(word) &&
        !isRelativeExperienceVerb(words, i) &&
        isRequestLikeSegment(before) &&
        prev !== "que"
      ) {
        let start = i;
        while (
          start > 1 &&
          [
            "ontem",
            "anteontem",
            "hoje",
            "eu",
            "ja",
            "tambem",
            "nao",
            "nunca",
            "jamais",
          ].includes(words[start - 1])
        ) {
          start--;
        }
        addBoundary(start);
        continue;
      }
      // Subordinada de relato/estado depois do pedido: "manda nuvem
      // porque errei redes", "quero nuvem depois que fiz redes",
      // "manda 6 de nuvem porque/como/já que sou fraco em redes". E
      // subordinada depois do relato/estado ("errei redes porque quero
      // melhorar manda nuvem"): o desejo subordinado não afirma a
      // fatia do relato/estado. "Quando" com objeto do nominal de
      // aversão logo antes não separa: "me bate um tédio quando
      // aparece redes", "tenho preguiça quando cai redes", "me enche
      // o saco quando vejo redes" são um estado só.
      const aversionPredicateEndsBefore =
        word === "quando" &&
        aversionObjectAfter(words, i) &&
        !before.some(
          (item) =>
            OBTAIN_IMPERATIVES.includes(item) ||
            DESIRE_WORDS.includes(item) ||
            PREFERENCE_WORDS.includes(item),
        ) &&
        ([1, 2, 3, 4].some(
          (len) =>
            before.length - len >= 0 &&
            aversionNounPhraseEnd(before, before.length - len) ===
              before.length,
        ) ||
          STATE_FATIGUE_ADJECTIVES.includes(before[before.length - 1]));
      if (
        !aversionPredicateEndsBefore &&
        (["porque", "como", "quando", "pois"].includes(word) ||
          ((word === "ja" || word === "visto") && words[i + 1] === "que") ||
          (word === "depois" && words[i + 1] === "que")) &&
        ((isRequestLikeSegment(before) &&
          (pastReportVerbIndices(words.slice(i)).length > 0 ||
            isStateAssertionSegment(words.slice(i)) ||
            isBarePreferenceSegment(words.slice(i)))) ||
          isReportLikeSegment(before))
      ) {
        addBoundary(i);
        continue;
      }
      // Explicação depois do pedido colada: "manda nuvem explica redes".
      if (
        ["explica", "explicar", "significa"].includes(word) &&
        isRequestLikeSegment(before)
      ) {
        addBoundary(i);
      }
    }
    if (boundaries.size === 0) {
      result.push(clause);
      continue;
    }
    const cuts = [...boundaries].sort((a, b) => a - b);
    let start = 0;
    for (const cut of cuts) {
      if (cut <= start) continue;
      result.push({ words: words.slice(start, cut), terminator: "" });
      start = cut;
    }
    result.push({ words: words.slice(start), terminator: clause.terminator });
  }
  return result.filter((clause) => clause.words.length > 0);
}

/** A oração menciona uma fatia reconhecível (disciplina/assunto/banca/ano/formato)? */
function clauseHasSlice(words: string[], taxonomy: BankTaxonomy): boolean {
  if (words.length === 0) return false;
  const joined = words.join(" ");
  const filter = extractBankFilterFromText(joined, taxonomy)?.filter;
  if (
    filter?.disciplinas?.length ||
    filter?.assuntos?.length ||
    filter?.bancas?.length ||
    filter?.anoMin != null ||
    filter?.anoMax != null ||
    filter?.formatos?.length
  ) {
    return true;
  }
  return Boolean(
    aliasMatch(joined, DISCIPLINA_ALIASES) ||
    aliasMatch(joined, BANCA_ALIASES) ||
    assuntoAliasPhrases(taxonomy).some(({ phrase }) =>
      containsWords(joined, phrase.join(" ")),
    ),
  );
}

/**
 * Quantidade indefinida como âncora de pedido: "umas de TI", "uns da fgv",
 * "algumas certo ou errado", "umas quinze...". "Umas páginas de português"
 * não é âncora: depois de "umas" vem outro substantivo, não fatia/número.
 */
function hasIndefiniteAnchor(words: string[], taxonomy: BankTaxonomy): boolean {
  for (let i = 0; i < words.length; i++) {
    if (!INDEFINITE_QUANTITY_WORDS.includes(words[i])) continue;
    const next = words[i + 1];
    if (!next) return true;
    if (
      ["de", "da", "do", "ai", "certo", "multipla", "delas", "deles"].includes(
        next,
      ) ||
      QUESTION_NOUNS.includes(next) ||
      /^\d{1,3}$/.test(next) ||
      spelledNumberAt(words, i + 1)
    ) {
      return true;
    }
    if (
      clauseHasSlice(words.slice(i + 1, i + 2), taxonomy) ||
      clauseHasSlice(words.slice(i + 1, i + 3), taxonomy)
    ) {
      return true;
    }
  }
  return false;
}

/** Quantidade colada em fatia/substantivo: "15 de português", "quinze questões". */
function hasQuantityPhrase(words: string[], taxonomy: BankTaxonomy): boolean {
  for (let i = 0; i < words.length; i++) {
    // "uma dúzia de português" / "meia dúzia de questões": unidade dúzia.
    const duzia = duziaQuantityAt(words, i);
    if (duzia) {
      const next = words[i + duzia.span];
      if (
        QUESTION_NOUNS.includes(next) ||
        STATUS_WORDS.includes(next) ||
        matchStatusAt(words, i + duzia.span) != null ||
        (["de", "da", "do"].includes(next) &&
          (QUESTION_NOUNS.includes(words[i + duzia.span + 1]) ||
            matchStatusAt(words, i + duzia.span + 1) != null ||
            matchSliceAt(words, i + duzia.span + 1, taxonomy))) ||
        matchSliceAt(words, i + duzia.span, taxonomy)
      ) {
        return true;
      }
      continue;
    }
    let span = 0;
    if (/^\d{1,3}$/.test(words[i]) && Number(words[i]) > 0) {
      span = 1;
    } else {
      const spelled = spelledNumberAt(words, i);
      if (
        spelled &&
        (spelled.value > 1 ||
          // "uma das erradas" / "uma delas": o pronome torna o 1 contável.
          dasDosQuantityAt(words, i + spelled.span) ||
          ["delas", "deles"].includes(words[i + spelled.span]))
      ) {
        span = spelled.span;
      }
    }
    if (!span) continue;
    if (["duzia", "duzias"].includes(words[i + span])) continue;
    const next = words[i + span];
    if (
      ["de", "da", "do"].includes(next) ||
      QUESTION_NOUNS.includes(next) ||
      STATUS_WORDS.includes(next) ||
      // "5 não respondidas de redes": frase de status contada.
      matchStatusAt(words, i + span) != null ||
      // "5 delas" / "4 das que eu favoritei": quantidade com pronome.
      ["delas", "deles"].includes(next) ||
      dasDosQuantityAt(words, i + span) ||
      INDEFINITE_QUANTITY_WORDS.includes(words[i - 1]) ||
      // "5 só de português": o "só" entre número e fatia.
      (["so", "apenas"].includes(next) &&
        ["de", "da", "do"].includes(words[i + span + 1])) ||
      clauseHasSlice(words.slice(i + span, i + span + 2), taxonomy)
    ) {
      return true;
    }
  }
  return false;
}

type SliceKey = "disciplinas" | "bancas" | "assuntos" | "formatos";

interface SliceMention {
  key: SliceKey;
  /** Nome canônico da taxonomia (ou código de formato). */
  value: string;
  /** Posição global da palavra onde a fatia é mencionada. */
  pos: number;
  /** Fim (exclusivo) da frase da fatia, na oração. */
  end: number;
}

interface SliceMatch {
  end: number;
  mentions: Array<{ key: SliceKey; value: string }>;
}

const sliceVariantCache = new Map<string, string[][]>();

/** Variantes casáveis de um nome: inteiro e partes por barra/parênteses. */
function sliceNameVariants(name: string): string[][] {
  const cached = sliceVariantCache.get(name);
  if (cached) return cached;
  const variants = new Map<string, string[]>();
  const add = (raw: string, allowShort: boolean) => {
    const words = normalizeBankText(raw)
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean);
    if (words.length === 0) return;
    // Sigla curta da taxonomia ("BI" em "dados/BI", "TI") casa; palavra
    // solta curta de nome composto, não.
    if (!allowShort && words.join(" ").length < 3) return;
    variants.set(words.join(" "), words);
  };
  add(name, true);
  for (const part of name.split(/[/()]/)) {
    add(part, /^[A-Z]{2,}$/.test(part.trim()));
  }
  const result = [...variants.values()];
  sliceVariantCache.set(name, result);
  return result;
}

/**
 * Fatia reconhecível começando exatamente em `start`, a frase mais longa
 * ("banco de dados" vence "dados"; "direito administrativo" vence o
 * apelido "administrativo"). Formato também é fatia ("certo ou errado").
 * Assunto genérico ("geral") não casa, como no extrator da base.
 */
function matchSliceAt(
  words: string[],
  start: number,
  taxonomy: BankTaxonomy,
): SliceMatch | null {
  if (start < 0 || start >= words.length) return null;
  const formato = (phrase: string[], value: string): SliceMatch | null =>
    phrase.every((word, j) => words[start + j] === word)
      ? { end: start + phrase.length, mentions: [{ key: "formatos", value }] }
      : null;
  const formatoMatch =
    formato(["certo", "ou", "errado"], "certo_errado") ??
    formato(["certo", "errado"], "certo_errado") ??
    formato(["multipla", "escolha"], "multipla_escolha") ??
    formato(["multiplas", "escolhas"], "multipla_escolha");
  let best: SliceMatch | null = formatoMatch;
  const consider = (key: SliceKey, value: string, phrase: string[]) => {
    if (!phrase.every((word, j) => words[start + j] === word)) return;
    const end = start + phrase.length;
    if (!best || end > best.end) {
      best = { end, mentions: [{ key, value }] };
    } else if (end === best.end) {
      if (
        !best.mentions.some(
          (mention) => mention.key === key && mention.value === value,
        )
      ) {
        best.mentions.push({ key, value });
      }
    }
  };
  for (const name of taxonomy.disciplinas) {
    for (const phrase of sliceNameVariants(name)) {
      consider("disciplinas", name, phrase);
    }
  }
  for (const name of taxonomy.bancas) {
    for (const phrase of sliceNameVariants(name)) {
      consider("bancas", name, phrase);
    }
  }
  for (const name of taxonomy.assuntos) {
    if (normalizeBankText(name) === "geral") continue;
    for (const phrase of sliceNameVariants(name)) {
      consider("assuntos", name, phrase);
    }
  }
  for (const [canonical, aliases] of Object.entries(DISCIPLINA_ALIASES)) {
    for (const alias of aliases) {
      consider("disciplinas", canonical, alias.split(" "));
    }
  }
  for (const [canonical, aliases] of Object.entries(BANCA_ALIASES)) {
    for (const alias of aliases) {
      consider("bancas", canonical, alias.split(" "));
    }
  }
  // Apelido canônico de assunto casa pelo nome da taxonomia, na frase
  // inteira do apelido ("interpretação de texto" consome os três
  // termos e vale "interpretação"; "gramática" vale "gramática em
  // contexto" só quando seguro — ver ASSUNTO_ALIASES).
  for (const { value, phrase } of assuntoAliasPhrases(taxonomy)) {
    consider("assuntos", value, phrase);
  }
  return best;
}

/**
 * Fatia depois de um marcador, aceitando preposição e substantivo
 * elidido: "de português", "questões de matemática", "treino de crase".
 */
function matchSliceAfterMarker(
  words: string[],
  start: number,
  taxonomy: BankTaxonomy,
): SliceMatch | null {
  let i = start;
  if (["de", "da", "do"].includes(words[i])) i++;
  if (
    QUESTION_NOUNS.includes(words[i]) &&
    ["de", "da", "do"].includes(words[i + 1])
  ) {
    return matchSliceAt(words, i + 2, taxonomy);
  }
  return matchSliceAt(words, i, taxonomy);
}

interface ExclusionSpan {
  start: number;
  end: number;
  /** Negação contrastiva ("não é matemática que eu quero"). */
  contrastive: boolean;
  /**
   * Cleft com desejo/aceitar negado ("é redes que eu não quero ver",
   * "o que eu não quero ver é redes", "não quero ver é redes"): o
   * focalizado é o alvo excluído, nunca a fatia afirmada do contraste.
   */
  cleft?: boolean;
  /**
   * Substituição ("em vez de X", "troca X por Y"): o alvo sai, mas a
   * oração não recusa o treino — a substituta fora do span especifica
   * o pedido, e fragmento seguinte não herda a exclusão como lista.
   */
  substitution?: boolean;
  mentions: Array<{ key: SliceKey; value: string; pos: number }>;
  /** Status excluídos no span ("pula as erradas"): não invertem o filtro. */
  statuses: StatusMention[];
  /** Anos excluídos no span ("sem ser de 2020"): não viram anoMin/Max. */
  anos: Array<{ ano: number; pos: number }>;
  /**
   * Modo simulado excluído no span ("o que eu menos quero é simulado",
   * "sem simulado"): posição global da palavra, para a polaridade do
   * modo ser a mesma da fatia — excluído depois do pedido vira treino
   * normal, pedido de novo depois volta a simulado.
   */
  simuladoPos?: number;
}

/**
 * Verbos comuns de exclusão: a mesma classe de "nada de/sem", dita pelo
 * verbo — "pula a parte de sintaxe", "evitando cebraspe", "tira sintaxe
 * disso". Só abre span com fatia reconhecível depois (com artigo, "a
 * parte de", "disso" e substantivo de questões no meio); sem fatia, é
 * conversa ("pula essa", "evita teoria", "tira uma dúvida").
 */
const EXCLUSION_VERBS = [
  "pula",
  "pule",
  "pulando",
  "pular",
  "evita",
  "evite",
  "evitando",
  "evitar",
  "tira",
  "tire",
  "tirando",
  "tirar",
  "retira",
  "retire",
  "retirando",
  "retirar",
  "exclui",
  "exclua",
  "excluindo",
  "excluir",
  "ignora",
  "ignore",
  "ignorando",
  "ignorar",
  "descarta",
  "descarte",
  "descartando",
  "descartar",
  "remove",
  "remova",
  "removendo",
  "remover",
  "corta",
  "corte",
  "cortando",
  "cortar",
  "desconsidera",
  "desconsidere",
  "desconsiderando",
  "desconsiderar",
  // "foge de redes" / "foge das erradas": a preposição é enchimento.
  "foge",
  "fuja",
  "fugindo",
  "fugir",
];
/** "deixa X de fora": o verbo só exclui com o "de fora" fechando. */
const LEAVE_OUT_VERBS = ["deixa", "deixe", "deixando", "deixar"];
/**
 * Substituição: a fatia substituída é alvo de exclusão, a substituta é
 * o pedido — "em vez de funções, manda 7 de conjuntos", "ao invés de
 * funções...", "no lugar de funções...", "quero/prefiro conjuntos no
 * lugar de/em vez de funções, manda 7", pós-posto ("manda 7 de
 * conjuntos em vez de funções") e pelo verbo ("troca/substitui/muda
 * funções por conjuntos, manda 7", invertido "troca por conjuntos as
 * funções"). O alvo é o mesmo de qualquer exclusão (fatia/status/ano/
 * modo, com coordenação); sem alvo reconhecível ("em vez disso, manda
 * conjuntos") não abre span e não bloqueia o pedido.
 */
const SUBSTITUTION_VERBS = [
  "troca",
  "troque",
  "trocar",
  "trocando",
  "troco",
  "substitui",
  "substitua",
  "substituir",
  "substituindo",
  "substituo",
  "muda",
  "mude",
  "mudar",
  "mudando",
  "mudo",
];
/**
 * Verbos de aparecimento: a fatia "vem/aparece/entra" no treino. Negados
 * excluem igual à inclusão ("que não venha redes", "sem que apareça
 * redes", "não deixa entrar redes"); sem negação são o pedido ("que
 * venha redes, manda nuvem" treina as duas).
 */
const APPEARANCE_VERBS = [
  "vir",
  "venha",
  "venham",
  "vem",
  "vindo",
  "vier",
  "vierem",
  "aparecer",
  "apareca",
  "aparecam",
  "aparece",
  "aparecem",
  "aparecendo",
  "aparecerem",
  "entrar",
  "entre",
  "entrem",
  "entra",
  "entram",
  "entrando",
  "entrarem",
];
/**
 * Negadores plenos da exclusão: "nunca/jamais" governam a mesma classe
 * que o "não" ("que nunca venha redes", "nunca mais apareça redes",
 * "jamais aceito redes", "redes nunca entra") — com "mais" opcional
 * reforçando ("nunca mais venha", "não quero mais ver redes").
 */
const NEGATOR_WORDS = ["nao", "nunca", "jamais"];
/**
 * Aceitar sob negação é recusa com alvo ("não aceito que venha redes",
 * "não vou aceitar morfologia", "sem aceitar as erradas"); sem negação
 * é permissão e não exclui ("aceito redes, manda nuvem").
 */
const ACCEPT_VERBS = [
  "aceito",
  "aceite",
  "aceitar",
  "aceitando",
  "aceitaria",
  "aceitarei",
  "aceitasse",
  "aceitava",
  // Sinônimos da mesma recusa: "não tolero/admito/suporto redes",
  // "não permite que venha redes".
  "tolero",
  "tolerar",
  "tolerando",
  "admito",
  "admitir",
  "admitindo",
  "suporto",
  "suportar",
  "suportando",
  "permite",
  "permita",
  "permitir",
  "permitindo",
];
/**
 * Ver/olhar sob negação é recusa com alvo ("não quero ver redes",
 * "não quero ver aparecer redes", "não aceito ver as erradas"); sem
 * negação é o pedido ("quero ver redes, manda nuvem").
 */
const SEE_VERBS = ["ver", "vendo", "olhar", "olhando", "enxergar"];
/**
 * Verbos de inclusão/colocação: negados, excluem ("sem incluir redes",
 * "não inclui redes", "não coloca/põe/mete redes"); sem negação são o
 * pedido ("inclui redes, manda nuvem" treina as duas). Os de
 * aparecimento entram na mesma classe: quem nega é o marcador ao redor
 * ("sem vir", "pra não aparecer", "não é pra entrar"), não o verbo.
 */
const INCLUSION_VERBS = [
  ...APPEARANCE_VERBS,
  "inclui",
  "inclua",
  "incluindo",
  "incluir",
  "coloca",
  "coloque",
  "colocando",
  "colocar",
  "poe",
  "ponha",
  "pondo",
  "mete",
  "meta",
  "metendo",
  "meter",
  "adiciona",
  "adicione",
  "adicionando",
  "adicionar",
];

/** Quantificador negativo: "nenhuma de redes", "sem nenhuma errada". */
const NONE_WORDS = ["nenhuma", "nenhum", "nenhumas", "nenhuns"];

interface ExclusionTarget {
  end: number;
  mentions: Array<{ key: SliceKey; value: string; pos: number }>;
  statuses: StatusMention[];
  anos: Array<{ ano: number; pos: number }>;
  /** Índice (na oração) do "simulado" alvo do span, quando o modo sai. */
  simuladoIndex?: number;
}

/** Modo simulado como alvo: a palavra e o diminutivo são o mesmo modo. */
const SIMULADO_WORDS = ["simulado", "simulados", "simuladinho", "simuladinhos"];

/**
 * Alvo de uma exclusão depois do marcador: fatia, status e/ou ano, com os
 * modificadores em qualquer ordem — "as erradas de redes", "redes
 * erradas", "questões erradas da fgv", "as de 2020", "redes de 2020",
 * "a parte de sintaxe", "da banca cebraspe", "as que eu errei". O
 * enchimento comum entre marcador e alvo (artigo, demonstrativo, "a
 * parte de", dimensão nomeada, verbo de prática/inclusão em "sem fazer
 * questões de redes" / "evita incluir redes") é pulado; sem alvo
 * reconhecível, não é exclusão ("sem teoria", "pula essa parte",
 * "sem responder", "nada de questões").
 */
function matchExclusionTarget(
  words: string[],
  start: number,
  taxonomy: BankTaxonomy,
  mentionPos: number,
  // Alvo de substituição é uma fatia só (coordenação com e/nem é do
  // chamador): segunda fatia justaposta é a substituta ("no lugar de
  // funções conjuntos, manda 7"), não lista excluída. Fatia de outra
  // dimensão sob preposição continua alvo ("redes da fgv").
  singleSlice = false,
): ExclusionTarget | null {
  const mentions: ExclusionTarget["mentions"] = [];
  const statuses: StatusMention[] = [];
  const anos: ExclusionTarget["anos"] = [];
  const FILLER = [
    "a",
    "o",
    "as",
    "os",
    "um",
    "uma",
    "uns",
    "umas",
    "esse",
    "essa",
    "este",
    "esta",
    "esses",
    "essas",
    "minhas",
    "minha",
    "meu",
    "disso",
    "disto",
    "tambem",
    // "não quero nenhuma de redes" / "sem nenhuma errada": o
    // quantificador negativo é enchimento entre marcador e alvo.
    ...NONE_WORDS,
    // "nenhuma sequer de redes" / "nenhuma questão sequer errada" /
    // "redes sequer": o intensificador reforça a negação, não é alvo.
    "sequer",
    // "sem que inclua redes" / "sem que eu inclua as erradas": a
    // subordinada é enchimento, o alvo é o que o verbo incluiria.
    "que",
    "eu",
    "se",
    // "tira daí redes" / "tira redes, segurança e dados daí".
    "dai",
    // Intensificador do cleft/alvo: "é redes mesmo que eu não quero",
    // "não quero mesmo redes", "é mesmo redes que eu menos quero" —
    // reforça a recusa, não é alvo nem pedido novo.
    "mesmo",
  ];
  const DIMENSIONS = [
    "parte",
    "assunto",
    "tema",
    "topico",
    "materia",
    "disciplina",
    "banca",
    "ano",
    // "sem a inclusão de redes": a dimensão é a inclusão, o alvo é redes.
    "inclusao",
    // "tira redes, segurança e dados da lista" / "tira da lista redes".
    "lista",
    // "nada de prova de 2020" / "sem prova da fgv": a prova é a
    // dimensão, o alvo é o ano/banca/fatia que vem depois dela.
    "prova",
    "provas",
    "exame",
    "exames",
  ];
  const PREPS = ["de", "da", "do", "das", "dos", "em"];
  const VERB_FILLER = [
    ...INCLUSION_VERBS,
    // "sem deixar vir redes" / "não quero deixar entrar redes": o
    // deixar governado pela negação é enchimento, o alvo é o que viria.
    ...LEAVE_OUT_VERBS,
    // Obtenção sob negação também é enchimento: "sem mandar questões
    // de redes" / "não quero passar redes" excluem redes.
    ...OBTAIN_STEMS,
    // Aceitar/ver sob negação: "não vou aceitar que venha redes",
    // "não quero ver aparecer redes", "não aceito ver as erradas" —
    // o verbo governado é enchimento, o alvo é o que viria/seria visto.
    ...ACCEPT_VERBS,
    ...SEE_VERBS,
    // Reforço entre governador e alvo: "não quero mais ver redes",
    // "não quero nunca mais aceitar redes", "não quero nem ver redes".
    "mais",
    "nem",
    ...NEGATOR_WORDS,
    "treinar",
    "praticar",
    "resolver",
    "refazer",
    "refazendo",
    "fazer",
    "fazendo",
    "revisar",
    // Estudar é verbo de prática como os demais: "não quero estudar
    // redes" exclui redes igual a "não quero treinar redes". Idem o
    // desejo finito/perífrase entre governador e alvo: "menos quero
    // ver redes", "não estou a fim de ver redes" (o "a" é artigo/
    // enchimento e "fim/afim" fecha a expressão, não é o alvo).
    "estudar",
    "estudando",
    // Percepção/comunicação sob negação é a mesma recusa com alvo:
    // "não quero nem saber de redes", "nem quero saber de redes",
    // "não quero ouvir/falar de redes", "não quero pensar em redes".
    "saber",
    "ouvir",
    "falar",
    "pensar",
    // Finito de fazer sob superlativo/negação: "menos faria estudar
    // redes", "não faria questões de redes".
    "faria",
    "farei",
    "quereria",
    "querer",
    "querendo",
    "quero",
    "queria",
    "fim",
    "afim",
    // Modal/cópula sob negação: "sem precisar incluir redes",
    // "sem que seja de redes", "não precisa de redes".
    "precisa",
    "precisam",
    "precisar",
    "precisando",
    "deve",
    "devem",
    "dever",
    "pode",
    "podem",
    "poder",
    "vai",
    "vou",
    "pretendo",
    "pretende",
    "consigo",
    "consegue",
    "ser",
    "seja",
    "sejam",
    "for",
    "forem",
  ];
  let i = start;
  let consumed = false;
  let simuladoIndex: number | undefined;
  let sliceViaPrep = false;
  for (let guard = 0; guard < 16 && i < words.length; guard++) {
    const word = words[i];
    const status = matchStatusAt(words, i);
    if (status) {
      statuses.push({
        status: status.status,
        pos: mentionPos,
        end: status.end,
      });
      i = status.end;
      consumed = true;
      continue;
    }
    if (/^20\d{2}$/.test(word)) {
      anos.push({ ano: Number(word), pos: mentionPos });
      i++;
      consumed = true;
      continue;
    }
    // Quantidade do alvo excluído é enchimento, não o n do pedido:
    // "pula 5 de redes, manda 8 de nuvem" treina 8 de nuvem.
    const numberSpan = /^\d{1,3}$/.test(word)
      ? 1
      : (spelledNumberAt(words, i)?.span ?? 0);
    if (numberSpan > 0) {
      const afterNumber = words[i + numberSpan];
      if (
        consumed ||
        ["de", "da", "do", "das", "dos", "delas", "deles"].includes(
          afterNumber,
        ) ||
        STATUS_WORDS.includes(afterNumber) ||
        QUESTION_NOUNS.includes(afterNumber)
      ) {
        i += numberSpan;
        continue;
      }
      break;
    }
    if (PREPS.includes(word)) {
      // Preposição só entra se o que segue é alvo/dimensão/substantivo
      // de questões com alvo ("de redes", "das erradas", "da banca
      // cebraspe"); "de teoria" e "de fora" fecham o alvo.
      let j = i + 1;
      while (FILLER.includes(words[j])) j++;
      if (
        matchStatusAt(words, j) ||
        /^20\d{2}$/.test(words[j] ?? "") ||
        matchSliceAt(words, j, taxonomy) ||
        DIMENSIONS.includes(words[j]) ||
        QUESTION_NOUNS.includes(words[j]) ||
        // "das de redes" (preposição encadeada) e "de incluir redes"
        // (verbo sob negação depois da preposição).
        PREPS.includes(words[j]) ||
        VERB_FILLER.includes(words[j])
      ) {
        sliceViaPrep = true;
        i = j;
        continue;
      }
      break;
    }
    if (SIMULADO_WORDS.includes(word)) {
      // O modo é alvo próprio, igual a fatia/status/ano: "sem
      // simulado", "menos simulado", "o que eu menos quero é
      // simulado", "fazer um simulado" sob recusa excluem o modo e o
      // treino segue normal. A fatia depois do "de" continua alvo
      // ("simulado de sintaxe" exclui modo e sintaxe).
      simuladoIndex = i;
      i++;
      consumed = true;
      continue;
    }
    if (QUESTION_NOUNS.includes(word)) {
      // Substantivo de questões só é enchimento com alvo depois
      // ("questões erradas", "questões de redes"); sozinho é o próprio
      // treino recusado ("nada de questões"), não alvo de exclusão. O
      // alvo pode vir depois do intensificador/quantificador:
      // "questão sequer de redes", "questãozinha nenhuma errada".
      const next = words[i + 1];
      if (
        PREPS.includes(next) ||
        next === "que" ||
        next === "sequer" ||
        NONE_WORDS.includes(next) ||
        /^20\d{2}$/.test(next ?? "") ||
        matchStatusAt(words, i + 1)
      ) {
        i++;
        continue;
      }
      break;
    }
    const slice = matchSliceAt(words, i, taxonomy);
    if (slice) {
      if (singleSlice && mentions.length > 0 && !sliceViaPrep) break;
      mentions.push(
        ...slice.mentions.map((mention) => ({ ...mention, pos: mentionPos })),
      );
      i = slice.end;
      consumed = true;
      sliceViaPrep = false;
      continue;
    }
    if (FILLER.includes(word)) {
      // Nenhuma depois do alvo é o fecho pós-posto ("redes nenhuma"),
      // não enchimento: para aqui para o fecho ser reconhecido.
      if (consumed && (NONE_WORDS.includes(word) || word === "se")) break;
      i++;
      continue;
    }
    if (DIMENSIONS.includes(word)) {
      i++;
      if (PREPS.includes(words[i])) i++;
      continue;
    }
    if (!consumed && word === "fora") {
      // "corta fora redes" / "tira fora as erradas".
      i++;
      continue;
    }
    if (!consumed && VERB_FILLER.includes(word)) {
      i++;
      continue;
    }
    break;
  }
  return consumed ? { end: i, mentions, statuses, anos, simuladoIndex } : null;
}

/**
 * Exclusão por marcador + alvo (fatia, status e/ou ano), em qualquer
 * ordem ao redor do pedido: "nada de X", "sem X", "sem ser da X", "que
 * não seja de X", "menos X" (inclusive "qualquer banca menos X"), "nem
 * X", "não de X", "exceto/fora X", "X fora/nada" no fim, verbo de
 * exclusão ("pula/evita/tira/corta/desconsidera/foge de X", "deixa X de
 * fora", "passa longe de X"), inclusão negada ("sem incluir X", "não
 * inclui/coloca/põe/mete X"), recusa com alvo ("não quero X", "dispenso
 * X", "cancela X", "chega de X"), substituição ("em vez de/ao invés
 * de/no lugar de X", "troca/substitui/muda X por Y" e invertido
 * "troca por Y X": X sai, Y é o pedido), a contrastiva "não é X que
 * eu quero" e o cleft negado "é X que eu não quero ver" / "o que eu
 * não quero ver é X" / "não quero ver é X" (o focalizado é o alvo
 * excluído).
 * O span termina no fim do alvo (mais "disso"/"de fora"/"pra depois"
 * quando fecham a exclusão) — o pedido de Y depois dele não é excluído
 * junto. Sem alvo reconhecível depois do marcador, não é exclusão ("sem
 * teoria", "menos difíceis", "sem responder", "pula essa parte",
 * "nada de questões").
 */
function findExclusionSpans(
  words: string[],
  taxonomy: BankTaxonomy,
  clauseOffset: number,
): ExclusionSpan[] {
  const spans: ExclusionSpan[] = [];
  const closingEnd = (end: number): number => {
    let e = end;
    if (words[e] === "disso" || words[e] === "disto") e++;
    // "tira redes, segurança e dados daí/da lista": o fecho é o lugar
    // de onde o alvo sai, não um item novo do pedido.
    if (words[e] === "dai") e++;
    if (
      ["da", "na", "dessa", "desta"].includes(words[e]) &&
      words[e + 1] === "lista"
    ) {
      e += 2;
    }
    if (words[e] === "de" && words[e + 1] === "fora") e += 2;
    else if (words[e] === "fora") e++;
    else if (
      ["pra", "para"].includes(words[e]) &&
      ["depois", "la", "amanha"].includes(words[e + 1])
    ) {
      e += 2;
    } else if (words[e] === "de" && words[e + 1] === "lado") e += 2;
    return e;
  };
  const hasClosing = (end: number): boolean => closingEnd(end) > end;
  /**
   * Cleft com desejo semanticamente negado: o focalizado é o alvo da
   * recusa, em qualquer das ordens da construção — focalizado na frente
   * ("é redes que eu não quero ver", "é morfologia que nunca quero
   * ver"), pseudo-cleft ("o que eu não quero ver é redes", "o que não
   * aceito é segurança") e reduzido sem o "o que" ("não quero ver é
   * redes"), além da relativa topicalizada ("redes que eu não quero
   * ver"). O predicado negado é uma classe só, componível nas três
   * formas: negação sobre quero/aceito com qualquer verbo de
   * percepção/prática como complemento ("não quero estudar/fazer/
   * treinar é morfologia" igual a "não quero ver"), perífrase sob
   * negação ("não estou/tô/ando querendo ver", "não estou a fim de
   * ver") e superlativo de recusa sem negador ("menos quero ver",
   * "a última coisa que eu quero ver/fazer é redes"). Sem essa
   * polaridade é o pedido afirmado ("é banco de dados que eu quero",
   * "o que eu mais quero ver é redes", "a primeira coisa que eu quero
   * ver é redes") e não abre span. O alvo é o mesmo de qualquer
   * exclusão (fatia/status/ano, com coordenação: "é redes e segurança
   * que eu não quero ver"); alvo desconhecido não abre span nem
   * bloqueia o pedido da outra fatia.
   */
  // Complemento do desejo: percepção e prática são a mesma classe —
  // estudar não é exceção ("não quero estudar é morfologia").
  const cleftComplementVerbs = [
    ...SEE_VERBS,
    "saber",
    "ouvir",
    "estudar",
    "fazer",
    "treinar",
    "praticar",
    "resolver",
    "revisar",
    "refazer",
    "encarar",
    "enfrentar",
    "pegar",
    "abrir",
    "aceitar",
    "aceitando",
  ];
  /**
   * Complemento do desejo: a classe conhecida ou qualquer infinitivo
   * ("não quero mexer/tocar/encarar é redes" focaliza redes igual a
   * "não quero ver/estudar"), desde que não seja o início de uma fatia.
   */
  const isCleftComplement = (index: number): boolean =>
    Boolean(words[index]) &&
    (cleftComplementVerbs.includes(words[index]) ||
      (/^[a-z]{3,}(ar|er|ir)$/.test(words[index]) &&
        !matchSliceAt(words, index, taxonomy)));
  /** Cauda do predicado: complemento(s), aparecimento e reforços. */
  const cleftPredicateTail = (start: number): number => {
    let j = start;
    // Intensificador/reforço entre núcleo, complemento e cópula:
    // "não quero mesmo é redes", "menos quero mesmo ver é redes",
    // "não quero ver mesmo é redes", "quero mesmo estudar é redes".
    while (["mais", "nem", "mesmo"].includes(words[j])) j++;
    for (let guard = 0; guard < 3; guard++) {
      if (words[j] === "de" && isCleftComplement(j + 1)) {
        j++;
      }
      if (!isCleftComplement(j)) break;
      j++;
      while (["mais", "mesmo"].includes(words[j])) j++;
    }
    // "não quero ver aparecer" / "não aceito que venha" fechando a
    // construção: o aparecimento é complemento, não pedido novo.
    if (APPEARANCE_VERBS.includes(words[j])) j++;
    else if (words[j] === "que" && APPEARANCE_VERBS.includes(words[j + 1])) {
      j += 2;
    }
    if (
      words[j] === "de" &&
      words[j + 1] === "jeito" &&
      words[j + 2] === "nenhum"
    ) {
      j += 3;
    } else if (
      words[j] === "de" &&
      words[j + 1] === "forma" &&
      words[j + 2] === "alguma"
    ) {
      j += 3;
    }
    while (["hoje", "agora", "ai", "sequer"].includes(words[j])) j++;
    if (words[j] === "por" && words[j + 1] === "enquanto") j += 2;
    return j;
  };
  /**
   * Perífrase de desejo: estar/tô/andar + querendo, estar a fim de
   * ("estou querendo ver", "tô a fim de estudar", "ando querendo").
   * Devolve o fim do núcleo (antes do complemento) ou -1.
   */
  const desirePeriphraseAt = (start: number): number => {
    let j = start;
    if (
      !["estou", "to", "estava", "tava", "ando", "venho"].includes(words[j])
    ) {
      return -1;
    }
    j++;
    if (words[j] === "mais") j++;
    if (words[j] === "querendo") return j + 1;
    if (words[j] === "afim") {
      j++;
      if (words[j] === "de") j++;
      return j;
    }
    if (words[j] === "a" && words[j + 1] === "fim") {
      j += 2;
      if (words[j] === "de") j++;
      return j;
    }
    return -1;
  };
  /**
   * Núcleo do desejo sem polaridade própria: quero/queria/aceito,
   * perífrase, ou o fragmento querendo/a fim de. Quem dá a polaridade
   * é o governador ao redor (negador, "menos", "última coisa que").
   */
  const desireCoreAt = (start: number): number => {
    const periphrase = desirePeriphraseAt(start);
    if (periphrase > 0) return periphrase;
    if (
      [
        "quero",
        "queria",
        "querer",
        "preciso",
        "gostaria",
        "querendo",
        ...ACCEPT_VERBS,
      ].includes(words[start])
    ) {
      return start + 1;
    }
    if (words[start] === "afim") {
      return words[start + 1] === "de" ? start + 2 : start + 1;
    }
    if (words[start] === "a" && words[start + 1] === "fim") {
      return words[start + 2] === "de" ? start + 3 : start + 2;
    }
    return -1;
  };
  /**
   * Núcleo do predicado focalizado, sem polaridade: desejo
   * (quero/queria/quereria/aceito/perífrase), intenção futura
   * ("vou/pretendo fazer/estudar/ver", "vou querer ver") e o finito de
   * fazer ("faria/farei"). Quem dá a polaridade é o governador ao
   * redor — negador, "menos" ou a cabeça "última coisa que": "a
   * última coisa que eu vou fazer é estudar redes" e "o que eu menos
   * faria é estudar redes" recusam igual a "menos quero". Auxiliar sem
   * complemento não é núcleo ("última coisa que eu vou é redes" não
   * casa); "primeira coisa que eu vou fazer" e "mais vou fazer" são o
   * pedido afirmado e não passam por aqui.
   */
  const predicateCoreAt = (start: number): number => {
    const desire = desireCoreAt(start);
    if (desire > 0) return desire;
    if (["faria", "farei", "quereria"].includes(words[start])) {
      return start + 1;
    }
    if (
      ["vou", "vai", "pretendo", "pretende"].includes(words[start]) &&
      (isCleftComplement(start + 1) || desireCoreAt(start + 1) > 0)
    ) {
      return start + 1;
    }
    return -1;
  };
  /**
   * Predicado de desejo semanticamente negado começando em `start`:
   * negador + desejo/perífrase ("não quero estudar", "nunca estou
   * querendo ver", "não tô a fim de ver", "não vou estudar") ou o
   * superlativo "menos" + desejo/perífrase ("menos quero ver",
   * "menos estou querendo estudar"). Devolve o fim do predicado
   * (complemento e cauda inclusos) ou -1.
   */
  const negatedWantAcceptAt = (start: number): number => {
    let j = start;
    if (words[j] === "menos") {
      j++;
      while (words[j] === "mesmo") j++;
      const core = predicateCoreAt(j);
      return core > 0 ? cleftPredicateTail(core) : -1;
    }
    // "nem" governa o cleft igual ao negador pleno: "o que eu nem
    // quero é redes", "é redes que eu nem quero ver".
    if (!NEGATOR_WORDS.includes(words[j]) && words[j] !== "nem") return -1;
    j++;
    while (["mais", "mesmo"].includes(words[j])) j++;
    const core = predicateCoreAt(j);
    if (core > 0) return cleftPredicateTail(core);
    // Auxiliar + desejo/complemento: "não vou ver/estudar é redes",
    // "não pretendo estudar é morfologia", "não consigo ver é redes".
    if (
      ["vou", "vai", "pretendo", "pretende", "consigo", "consegue"].includes(
        words[j],
      )
    ) {
      const auxCore = desireCoreAt(j + 1);
      if (auxCore > 0) return cleftPredicateTail(auxCore);
      if (isCleftComplement(j + 1)) {
        return cleftPredicateTail(j + 1);
      }
    }
    return -1;
  };
  /**
   * Cabeça superlativa "(a) última coisa/assunto/matéria que (eu)
   * quero/estou querendo/a fim de (ver/fazer/estudar)": o desejo é
   * positivo na forma e recusa no sentido — o que fecha a construção
   * ("é X") é o menos desejado. "Primeira coisa"/"mais quero" são o
   * pedido afirmado e não casam aqui. Devolve o fim do predicado
   * (antes da cópula) ou -1.
   */
  const lastThingPredicateAt = (start: number): number => {
    let j = start;
    if (["a", "o", "as", "os"].includes(words[j])) j++;
    if (!["ultima", "ultimo", "ultimas", "ultimos"].includes(words[j])) {
      return -1;
    }
    j++;
    if (
      ![
        "coisa",
        "coisas",
        "assunto",
        "assuntos",
        "materia",
        "materias",
        "tema",
        "temas",
        "topico",
        "topicos",
        "disciplina",
        "disciplinas",
      ].includes(words[j])
    ) {
      return -1;
    }
    j++;
    // "a última coisa mesmo que eu quero é redes": o intensificador
    // pode fechar a cabeça, antes do "que".
    while (words[j] === "mesmo") j++;
    if (words[j] !== "que") return -1;
    j++;
    if (words[j] === "eu") j++;
    while (words[j] === "mesmo") j++;
    // Dentro da cabeça, "menos quero/vou fazer/faria" reforça e desejo
    // negado inverte o sentido ("última coisa que eu não quero ver"
    // não é recusa do focalizado), então só núcleo positivo
    // (quero/vou fazer/faria) ou superlativo entram.
    if (words[j] === "menos") {
      j++;
      while (words[j] === "mesmo") j++;
      const core = predicateCoreAt(j);
      return core > 0 ? cleftPredicateTail(core) : -1;
    }
    const core = predicateCoreAt(j);
    return core > 0 ? cleftPredicateTail(core) : -1;
  };
  const cleftTargetAt = (start: number): ExclusionTarget | null => {
    const head = words[start];
    // Focalizado como frase infinitiva: "é fazer/treinar/resolver
    // redes que eu menos quero", "o que eu menos quero é fazer um
    // simulado", "fazer simulado é a última coisa que eu quero" — o
    // infinitivo é enchimento da ação focalizada, o alvo é o que vem
    // depois dele (fatia/status/ano/modo). Sem alvo depois, não casa.
    if (
      head &&
      isCleftComplement(start) &&
      !stemAt(head, OBTAIN_STEMS) &&
      !DESIRE_WORDS.includes(head) &&
      !PREFERENCE_WORDS.includes(head)
    ) {
      const inner = cleftTargetAt(start + 1);
      if (inner) return inner;
    }
    // Fora da frase infinitiva, alvo não começa por verbo finito: o
    // enchimento verbal do alvo genérico ("manda redes") aqui seria
    // outra construção, não o focalizado.
    if (
      !head ||
      DESIRE_WORDS.includes(head) ||
      PREFERENCE_WORDS.includes(head) ||
      ACCEPT_VERBS.includes(head) ||
      SEE_VERBS.includes(head) ||
      EXCLUSION_VERBS.includes(head) ||
      INCLUSION_VERBS.includes(head) ||
      LEAVE_OUT_VERBS.includes(head) ||
      NEGATOR_WORDS.includes(head) ||
      stemAt(head, OBTAIN_STEMS) ||
      stemAt(head, PRACTICE_STEMS) ||
      // Governador do predicado não é alvo: "menos/última coisa/estou
      // querendo" abrem a construção, quem é excluído vem depois.
      [
        "menos",
        "ultima",
        "ultimo",
        "ultimas",
        "ultimos",
        "estou",
        "to",
        "ando",
      ].includes(head)
    ) {
      return null;
    }
    const first = matchExclusionTarget(
      words,
      start,
      taxonomy,
      clauseOffset + start,
    );
    if (!first) return null;
    let end = first.end;
    const mentions = [...first.mentions];
    const statuses = [...first.statuses];
    const anos = [...first.anos];
    let simuladoIndex = first.simuladoIndex;
    // Coordenação sob o mesmo cleft: "é redes e segurança que eu não
    // quero ver" / "o que eu não quero é redes nem segurança". Verbo
    // depois do conector abre outra oração ("...é redes e aceito
    // sintaxe"), não item coordenado.
    for (;;) {
      if (!["e", "nem", "tambem"].includes(words[end])) break;
      const coordinated = cleftTargetAt(end + 1);
      if (!coordinated) break;
      mentions.push(...coordinated.mentions);
      statuses.push(...coordinated.statuses);
      anos.push(...coordinated.anos);
      if (coordinated.simuladoIndex != null) {
        simuladoIndex = Math.max(
          simuladoIndex ?? -1,
          coordinated.simuladoIndex,
        );
      }
      end = coordinated.end;
    }
    // O alvo genérico consome o "que eu" da relativa como enchimento
    // ("redes que eu não aceito ver" pararia no "não"): o fim do
    // focalizado é antes do "que" que abre o desejo negado.
    while (
      end > start &&
      ["que", "eu", "se", "sequer", "tambem", "disso", "disto", "dai"].includes(
        words[end - 1],
      )
    ) {
      end--;
    }
    return { end, mentions, statuses, anos, simuladoIndex };
  };
  const negatedCleftSpanAt = (start: number): ExclusionSpan | null => {
    const span = (end: number, target: ExclusionTarget): ExclusionSpan => ({
      start,
      end,
      contrastive: false,
      cleft: true,
      mentions: target.mentions,
      statuses: target.statuses,
      anos: target.anos,
      simuladoPos:
        target.simuladoIndex != null
          ? clauseOffset + target.simuladoIndex
          : undefined,
    });
    // Focalizado: "é/são/era X que (eu) não quero (ver)" e a forma
    // superlativa com o focalizado na frente: "é redes (que é) a
    // última coisa que eu quero ver".
    if (["e", "sao", "era", "foi"].includes(words[start])) {
      const target = cleftTargetAt(start + 1);
      if (target && words[target.end] === "que") {
        let j = target.end + 1;
        if (words[j] === "eu") j++;
        while (words[j] === "mesmo") j++;
        const end = negatedWantAcceptAt(j);
        if (end > 0) return span(end, target);
        const lastEnd =
          lastThingPredicateAt(target.end + 1) > 0
            ? lastThingPredicateAt(target.end + 1)
            : ["e", "sao", "era", "foi"].includes(words[target.end + 1])
              ? lastThingPredicateAt(target.end + 2)
              : -1;
        if (lastEnd > 0) return span(lastEnd, target);
      } else if (target) {
        // O alvo genérico consome o artigo da cabeça como enchimento
        // ("é redes a última coisa..." para em "última").
        const lastEnd = lastThingPredicateAt(target.end);
        if (lastEnd > 0) return span(lastEnd, target);
      }
    }
    // Pseudo-cleft superlativo: "(a) última coisa que (eu) quero
    // ver/fazer/estudar é X" (sem artigo é a forma reduzida da cabeça).
    {
      const verbEnd = lastThingPredicateAt(start);
      if (verbEnd > 0 && ["e", "sao", "era", "foi"].includes(words[verbEnd])) {
        const target = cleftTargetAt(verbEnd + 1);
        if (target) return span(target.end, target);
      } else if (verbEnd > 0) {
        // Sem cópula, o alvo é objeto direto do complemento: "a
        // última coisa que eu quero ver redes, manda nuvem".
        const target = cleftTargetAt(verbEnd);
        if (target) return span(target.end, target);
      }
    }
    // Pseudo-cleft: "o/aquilo/isso que (eu) não quero (ver) é X" e a
    // relativa solta "que eu não quero ver é X".
    const pseudoHead =
      ["o", "aquilo", "isso"].includes(words[start]) &&
      words[start + 1] === "que"
        ? start + 2
        : words[start] === "que" &&
            (start === 0 || ["e", "mas", "tambem"].includes(words[start - 1]))
          ? start + 1
          : -1;
    if (pseudoHead > 0) {
      let j = pseudoHead;
      if (words[j] === "eu") j++;
      while (words[j] === "mesmo") j++;
      const verbEnd = negatedWantAcceptAt(j);
      if (verbEnd > 0 && ["e", "sao", "era", "foi"].includes(words[verbEnd])) {
        const target = cleftTargetAt(verbEnd + 1);
        if (target) return span(target.end, target);
      }
    }
    // Reduzido: "(eu) não quero (ver) é X" / "não aceito é X".
    {
      let j = start;
      if (words[j] === "eu") j++;
      while (words[j] === "mesmo") j++;
      const verbEnd = negatedWantAcceptAt(j);
      if (verbEnd > 0 && ["e", "sao", "era", "foi"].includes(words[verbEnd])) {
        const target = cleftTargetAt(verbEnd + 1);
        if (target) return span(target.end, target);
      }
    }
    // Relativa topicalizada: "X que (eu) não quero (ver)". Objeto de
    // verbo de pedido/desejo antes ("manda redes que eu não quero
    // ver") não é topicalizado: quem governa é o verbo anterior.
    const previous = words[start - 1];
    if (
      start === 0 ||
      !(
        previous == null ||
        DESIRE_WORDS.includes(previous) ||
        PREFERENCE_WORDS.includes(previous) ||
        ACCEPT_VERBS.includes(previous) ||
        SEE_VERBS.includes(previous) ||
        EXCLUSION_VERBS.includes(previous) ||
        INCLUSION_VERBS.includes(previous) ||
        LEAVE_OUT_VERBS.includes(previous) ||
        NEGATOR_WORDS.includes(previous) ||
        stemAt(previous, OBTAIN_STEMS) ||
        stemAt(previous, PRACTICE_STEMS) ||
        [
          "de",
          "da",
          "do",
          "das",
          "dos",
          "sem",
          "nada",
          "menos",
          "nem",
          "exceto",
          "fora",
          "que",
        ].includes(previous)
      )
    ) {
      const target = cleftTargetAt(start);
      // Relativa no meio da oração com alvo múltiplo engoliria a fatia
      // pedida junto ("manda 8 de nuvem é redes que eu não quero ver"
      // leria nuvem+redes como sujeito da relativa): aí quem exclui é
      // o focalizado no "é", não a relativa. Lista topicalizada de
      // verdade abre a oração ou vem depois de conjunção.
      const multipleTarget =
        target != null &&
        target.mentions.length +
          target.statuses.length +
          target.anos.length +
          (target.simuladoIndex != null ? 1 : 0) >
          1;
      const multipleMidClause =
        multipleTarget &&
        start > 0 &&
        !["e", "mas", "tambem"].includes(previous ?? "");
      // "manda 8 de nuvem o que eu menos quero ver é redes": o "o
      // que" depois da fatia pedida é a cabeça do pseudo-cleft (quem
      // exclui redes), não relativa topicalizada da nuvem — o alvo
      // genérico consome "o" como enchimento e pararia no "que".
      const pseudoHeadInside =
        target != null &&
        ["o", "aquilo", "isso"].includes(words[target.end - 1]);
      if (
        target &&
        words[target.end] === "que" &&
        !multipleMidClause &&
        !pseudoHeadInside
      ) {
        let j = target.end + 1;
        if (words[j] === "eu") j++;
        while (words[j] === "mesmo") j++;
        const end = negatedWantAcceptAt(j);
        if (end > 0) return span(end, target);
        // "redes que é a última coisa que eu quero ver".
        const lastEnd =
          lastThingPredicateAt(target.end + 1) > 0
            ? lastThingPredicateAt(target.end + 1)
            : ["e", "sao", "era", "foi"].includes(words[target.end + 1])
              ? lastThingPredicateAt(target.end + 2)
              : -1;
        if (lastEnd > 0) return span(lastEnd, target);
      }
      // Topicalizado pseudo-cleft: "estudar redes é o que eu menos
      // quero/vou fazer/faria", "redes é o que eu não quero ver",
      // "simulado mesmo é o que eu menos quero" — o alvo vem antes da
      // cópula e o predicado negado/superlativo fecha a construção.
      // Sem cópula, a cabeça "o que" encosta no alvo ("estudar redes
      // o que eu menos quero"): aí o alvo genérico consumiu o "o"
      // como enchimento e parou no "que". Positivo ("estudar redes é
      // o que eu mais quero") não casa: o predicado não tem polaridade.
      if (
        target &&
        !multipleMidClause &&
        // Alvo com preposição no meio da oração é especificação do
        // pedido anterior ("manda um simulado de sintaxe o que eu
        // menos quero é simulado" exclui o modo, não a sintaxe).
        !(
          start > 0 &&
          ["de", "da", "do", "das", "dos", "em"].includes(words[start])
        )
      ) {
        const copulaAt = ["e", "sao", "era", "foi"].includes(words[target.end])
          ? target.end + 1
          : pseudoHeadInside && words[target.end] === "que"
            ? target.end - 1
            : -1;
        if (
          copulaAt > 0 &&
          ["o", "aquilo", "isso"].includes(words[copulaAt]) &&
          words[copulaAt + 1] === "que"
        ) {
          let j = copulaAt + 2;
          if (words[j] === "eu") j++;
          while (words[j] === "mesmo") j++;
          const end = negatedWantAcceptAt(j);
          if (end > 0) return span(end, target);
        }
      }
      // Topicalizado superlativo: "redes (é) a última coisa que eu
      // quero ver" — o alvo vem antes da cabeça, sem "que" ligando.
      // Alvo com preposição no meio da oração é especificação do
      // pedido anterior ("manda 8 de nuvem a última coisa que eu
      // quero ver é redes" exclui redes, não nuvem): aí quem exclui
      // é a cabeça pseudo-cleft, não o topicalizado.
      if (
        target &&
        !multipleMidClause &&
        !(start > 0 && ["de", "da", "do", "das", "dos"].includes(words[start]))
      ) {
        const lastEnd =
          lastThingPredicateAt(target.end) > 0
            ? lastThingPredicateAt(target.end)
            : ["e", "sao", "era", "foi"].includes(words[target.end])
              ? lastThingPredicateAt(target.end + 1)
              : -1;
        if (lastEnd > 0) return span(lastEnd, target);
      }
    }
    return null;
  };
  /**
   * Sujeito topicalizado do aparecimento negado: a fatia vem antes do
   * negador+verbo — "contratos não entra", "segurança não vem", "que
   * redes não apareça", "interpretação não entra" no simulado, "redes e
   * segurança não entram", "questões de redes não vêm", "erradas nunca
   * entram", "prova de 2020 não entra", "redes não vai aparecer". Sem
   * negação é o pedido ("redes entra, manda nuvem" treina as duas) e
   * sujeito desconhecido não abre span ("teoria não entra, manda
   * nuvem" treina nuvem). Coordenação com verbo no singular depois de
   * pedido na mesma oração ("manda redes e segurança não entra") só
   * topicaliza o último item; sem pedido antes, a lista inteira é o
   * sujeito mesmo com singular coloquial ("redes e segurança não
   * entra, manda nuvem").
   */
  const topicalizedAppearanceSpanAt = (start: number): ExclusionSpan | null => {
    if (
      [
        "de",
        "da",
        "do",
        "das",
        "dos",
        "sem",
        "nada",
        "menos",
        "nem",
        "exceto",
        "fora",
        ...NEGATOR_WORDS,
      ].includes(words[start - 1])
    ) {
      return null;
    }
    const subjectStartBlocked = (word: string | undefined): boolean =>
      !word ||
      INCLUSION_VERBS.includes(word) ||
      EXCLUSION_VERBS.includes(word) ||
      LEAVE_OUT_VERBS.includes(word) ||
      ACCEPT_VERBS.includes(word) ||
      SEE_VERBS.includes(word) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word) ||
      stemAt(word, OBTAIN_STEMS) ||
      stemAt(word, PRACTICE_STEMS) ||
      [
        "que",
        "e",
        "mas",
        "tambem",
        "hoje",
        "agora",
        "ai",
        "eu",
        "me",
        "voce",
        "isso",
        "disso",
        "sem",
        "nada",
        "menos",
        "nem",
        ...NEGATOR_WORDS,
      ].includes(word);
    if (subjectStartBlocked(words[start])) return null;
    interface SubjectItem {
      start: number;
      end: number;
      mentions: ExclusionTarget["mentions"];
      statuses: StatusMention[];
      anos: ExclusionTarget["anos"];
      simuladoIndex?: number;
    }
    const items: SubjectItem[] = [];
    let pos = start;
    for (let guard = 0; guard < 6; guard++) {
      if (subjectStartBlocked(words[pos])) break;
      const target = matchExclusionTarget(
        words,
        pos,
        taxonomy,
        clauseOffset + pos,
      );
      if (!target) break;
      items.push({
        start: pos,
        end: target.end,
        mentions: target.mentions,
        statuses: target.statuses,
        anos: target.anos,
        simuladoIndex: target.simuladoIndex,
      });
      pos = target.end;
      if (!["e", "nem", "tambem"].includes(words[pos])) break;
      const coordinated = matchExclusionTarget(
        words,
        pos + 1,
        taxonomy,
        clauseOffset + pos + 1,
      );
      if (coordinated && !subjectStartBlocked(words[pos + 1])) {
        pos++;
        continue;
      }
      // Item coordenado desconhecido ("redes e astrofísica não entra")
      // não bloqueia o conhecido: pula até o negador logo depois dele.
      let skipped = -1;
      for (let k = pos + 2; k <= Math.min(pos + 4, words.length - 1); k++) {
        if (NEGATOR_WORDS.includes(words[k])) {
          skipped = k;
          break;
        }
        if (subjectStartBlocked(words[k]) || /^\d{1,3}$/.test(words[k])) break;
      }
      if (skipped < 0) return null;
      pos = skipped;
      break;
    }
    if (items.length === 0) return null;
    if (!NEGATOR_WORDS.includes(words[pos])) {
      // Cauda curta entre sujeito e negador: advérbio ("redes hoje não
      // entra"), relativa ("redes que não entra"), modificador
      // desconhecido ("redes avançadas não entra"). Fatia/status/ano na
      // cauda é outro item, não modificador ("prefiro nuvem a redes
      // não entra" só exclui redes, pelo span que começa nela).
      let found = -1;
      for (let k = pos + 1; k <= Math.min(pos + 3, words.length - 1); k++) {
        if (NEGATOR_WORDS.includes(words[k])) {
          found = k;
          break;
        }
        const tail = words[k];
        if (
          subjectStartBlocked(tail) ||
          ["a", "as", "o", "os", "e"].includes(tail) ||
          /^\d{1,3}$/.test(tail) ||
          matchSliceAt(words, k, taxonomy) ||
          matchStatusAt(words, k)
        ) {
          break;
        }
      }
      if (found < 0) return null;
      pos = found;
    }
    let j = pos + 1;
    if (words[j] === "mais") j++;
    let verbWord = "";
    let auxWord = "";
    if (APPEARANCE_VERBS.includes(words[j])) {
      verbWord = words[j];
      j++;
    } else if (
      [
        "vai",
        "vao",
        "pode",
        "podem",
        "deve",
        "devem",
        "precisa",
        "precisam",
        "quer",
        "querem",
      ].includes(words[j])
    ) {
      auxWord = words[j];
      j++;
      if (words[j] === "mais") j++;
      if (!APPEARANCE_VERBS.includes(words[j])) return null;
      verbWord = words[j];
      j++;
    } else if (
      words[j] === "e" &&
      ["pra", "para"].includes(words[j + 1]) &&
      APPEARANCE_VERBS.includes(words[j + 2])
    ) {
      verbWord = words[j + 2];
      j += 3;
    } else if (
      words[j] === "tem" &&
      words[j + 1] === "que" &&
      APPEARANCE_VERBS.includes(words[j + 2])
    ) {
      verbWord = words[j + 2];
      j += 3;
    } else {
      return null;
    }
    const verbEnd = j;
    while (
      ["mais", "aqui", "ai", "hoje", "agora", "sequer"].includes(words[j])
    ) {
      j++;
    }
    if (
      words[j] === "de" &&
      words[j + 1] === "jeito" &&
      words[j + 2] === "nenhum"
    ) {
      j += 3;
    } else if (
      words[j] === "de" &&
      words[j + 1] === "forma" &&
      words[j + 2] === "alguma"
    ) {
      j += 3;
    }
    const pluralVerb =
      [
        "entram",
        "entrem",
        "aparecem",
        "aparecam",
        "venham",
        "vierem",
        "aparecerem",
        "entrarem",
      ].includes(verbWord) ||
      ["vao", "podem", "devem", "precisam", "querem"].includes(auxWord);
    const requestBefore = words
      .slice(0, start)
      .some(
        (word, k) =>
          stemAt(word, OBTAIN_STEMS) ||
          DESIRE_WORDS.includes(word) ||
          PREFERENCE_WORDS.includes(word) ||
          stemAt(word, PRACTICE_STEMS) ||
          /^\d{1,3}$/.test(word) ||
          (spelledNumberAt(words, k)?.value ?? 0) > 1,
      );
    // O alvo genérico consome fatias seguidas ("manda 8 de nuvem redes
    // não entra" leria nuvem+redes como um sujeito só). Com pedido
    // antes, duas fatias da mesma dimensão no item são objeto pedido +
    // sujeito topicalizado: rejeita aqui e o span nasce na última
    // fatia, preservando a pedida. Sem pedido antes, é lista-sujeito
    // ("redes segurança não entram, manda nuvem").
    if (
      requestBefore &&
      items.some((item) => {
        const keys = item.mentions.map((mention) => mention.key);
        return keys.some((key, k) => keys.indexOf(key) !== k);
      })
    ) {
      return null;
    }
    // Relativa com sujeito pós-verbal ("manda 8 de nuvem que não venha
    // redes"): quem não vem é redes, depois do verbo — o marcador
    // negador+verbo exclui redes e nuvem continua pedida. Sem alvo
    // depois do verbo, a relativa é do próprio sujeito ("redes que
    // não entra, manda nuvem").
    const postverbalAt = words[verbEnd] === "com" ? verbEnd + 1 : verbEnd;
    if (
      items.some((item) => words.slice(item.start, item.end).includes("que")) &&
      matchExclusionTarget(
        words,
        postverbalAt,
        taxonomy,
        clauseOffset + postverbalAt,
      )
    ) {
      return null;
    }
    const effectiveItems =
      items.length > 1 && !pluralVerb && requestBefore
        ? items.slice(-1)
        : items;
    return {
      start: effectiveItems[0].start,
      end: j,
      contrastive: false,
      mentions: effectiveItems.flatMap((item) => item.mentions),
      statuses: effectiveItems.flatMap((item) => item.statuses),
      anos: effectiveItems.flatMap((item) => item.anos),
      simuladoPos: (() => {
        const indices = effectiveItems
          .map((item) => item.simuladoIndex)
          .filter((index): index is number => index != null);
        return indices.length > 0
          ? clauseOffset + Math.max(...indices)
          : undefined;
      })(),
    };
  };
  for (let i = 0; i < words.length; i++) {
    const cleft = negatedCleftSpanAt(i);
    if (cleft) {
      spans.push(cleft);
      i = cleft.end - 1;
      continue;
    }
    const topicalized = topicalizedAppearanceSpanAt(i);
    if (topicalized) {
      spans.push(topicalized);
      i = topicalized.end - 1;
      continue;
    }
    // Pós-posta: "redes fora", "erradas fora", "2020 fora", "crase
    // nada", "de matemática nada", "redes nenhuma" fechando a oração
    // (só advérbio depois); "redes fora da base" é outra construção.
    // Alvo frontalizado com nenhuma no fim também exclui: "de redes eu
    // não quero nenhuma", "erradas eu não quero nenhuma", "de 2020 eu
    // não quero nenhuma", "redes nenhuma eu quero".
    if (
      ![
        ...INCLUSION_VERBS,
        "treinar",
        "praticar",
        "resolver",
        "refazer",
        "fazer",
        "fazendo",
        "revisar",
        "querer",
      ].includes(words[i])
    ) {
      const target = matchExclusionTarget(words, i, taxonomy, clauseOffset + i);
      if (target) {
        const closeAt = target.end;
        // Depois do quantificador, o substantivo/intensificador é só o
        // fecho: "nenhuma questão sequer", "nenhuma perguntinha",
        // "nenhuma outra questãozinha sequer".
        const noneCloseSuffix = (start: number): number => {
          let j = start;
          while (
            j < words.length &&
            (["outra", "outro", "mais", "sequer"].includes(words[j]) ||
              QUESTION_NOUNS.includes(words[j]))
          ) {
            j++;
          }
          return j;
        };
        // Cauda nenhuma depois do alvo frontalizado: "(eu) não
        // quero/queria nenhuma (outra)" ou "nenhuma (eu) quero".
        const noneTailEnd = ((): number => {
          let j = closeAt;
          if (words[j] === "eu") j++;
          if (["nao", "nunca", "jamais"].includes(words[j])) {
            j++;
            if (["quero", "queria", "preciso", "gostaria"].includes(words[j])) {
              j++;
            } else if (
              ["vou", "pretendo"].includes(words[j]) &&
              ["querer", "fazer", "treinar"].includes(words[j + 1])
            ) {
              j += 2;
            } else {
              return -1;
            }
            if (!NONE_WORDS.includes(words[j])) return -1;
            j++;
          } else if (NONE_WORDS.includes(words[j])) {
            j++;
            if (words[j] === "eu") j++;
            if (["quero", "queria"].includes(words[j])) j++;
          } else {
            return -1;
          }
          return noneCloseSuffix(j);
        })();
        // Fecho direto pós-posto: "redes nada/fora (sequer)", "redes
        // nenhuma questão sequer", "redes questãozinha nenhuma sequer"
        // — a sequência só fecha se o quantificador negativo estiver
        // nela; substantivo sozinho depois da fatia não exclui.
        const directCloseEnd = ((): number => {
          if (["nada", "fora"].includes(words[closeAt])) {
            return words[closeAt + 1] === "sequer" ? closeAt + 2 : closeAt + 1;
          }
          if (words[closeAt] === "de" && words[closeAt + 1] === "fora") {
            return closeAt + 2;
          }
          if (
            !NONE_WORDS.includes(words[closeAt]) &&
            !QUESTION_NOUNS.includes(words[closeAt]) &&
            words[closeAt] !== "sequer"
          ) {
            return closeAt;
          }
          let j = closeAt;
          let seenNone = false;
          while (
            j < words.length &&
            j < closeAt + 4 &&
            (NONE_WORDS.includes(words[j]) ||
              QUESTION_NOUNS.includes(words[j]) ||
              ["sequer", "outra", "outro", "mais"].includes(words[j]))
          ) {
            if (NONE_WORDS.includes(words[j])) seenNone = true;
            j++;
          }
          return seenNone ? j : closeAt;
        })();
        const closeLen = Math.max(directCloseEnd, noneTailEnd) - closeAt;
        const before = words.slice(0, i);
        const afterRequest =
          i === 0 ||
          ["e", "tambem"].includes(words[i - 1]) ||
          before.some(
            (word) =>
              stemAt(word, OBTAIN_STEMS) ||
              DESIRE_WORDS.includes(word) ||
              /^\d{1,3}$/.test(word),
          );
        if (
          closeLen > 0 &&
          afterRequest &&
          ![
            "de",
            "da",
            "do",
            "das",
            "dos",
            "sem",
            "nada",
            "menos",
            "nao",
          ].includes(words[i - 1]) &&
          words
            .slice(closeAt + closeLen)
            .every((word) => ["hoje", "agora", "ai"].includes(word))
        ) {
          spans.push({
            start: i,
            end: closeAt + closeLen,
            contrastive: false,
            mentions: target.mentions,
            statuses: target.statuses,
            anos: target.anos,
            simuladoPos:
              target.simuladoIndex != null
                ? clauseOffset + target.simuladoIndex
                : undefined,
          });
          i = closeAt + closeLen - 1;
          continue;
        }
      }
    }
    let markerEnd = -1;
    let contrastive = false;
    // Comparativo da preferência: em "prefiro 7 de estatística a
    // probabilidade" / "prefiro estatística do que probabilidade", o
    // alvo depois do "a/do que" é a alternativa recusada, não pedida.
    // Sem objeto de treino escolhido antes do "a", não há comparativo:
    // "prefiro a fgv" escolhe a fgv e "prefiro descansar a fazer
    // questões" recusa as questões pela oração inteira, não pelo span.
    const preferenceAt = words.findIndex((word) =>
      PREFERENCE_WORDS.includes(word),
    );
    if (
      preferenceAt >= 0 &&
      preferenceAt < i &&
      (words[i] === "a" || (words[i] === "do" && words[i + 1] === "que"))
    ) {
      const before = words.slice(preferenceAt + 1, i);
      const anchoredBefore =
        clauseHasSlice(before, taxonomy) ||
        before.some(
          (word, j) =>
            QUESTION_NOUNS.includes(word) ||
            STATUS_WORDS.includes(word) ||
            INDEFINITE_QUANTITY_WORDS.includes(word) ||
            /^\d{1,3}$/.test(word) ||
            (spelledNumberAt(before, j)?.value ?? 0) > 1 ||
            stemAt(word, PRACTICE_STEMS),
        );
      if (anchoredBefore) {
        const target = matchExclusionTarget(
          words,
          words[i] === "a" ? i + 1 : i + 2,
          taxonomy,
          clauseOffset + i,
        );
        if (target) {
          spans.push({
            start: i,
            end: target.end,
            contrastive: false,
            mentions: target.mentions,
            statuses: target.statuses,
            anos: target.anos,
            simuladoPos:
              target.simuladoIndex != null
                ? clauseOffset + target.simuladoIndex
                : undefined,
          });
          i = target.end - 1;
          continue;
        }
      }
    }
    // Substituição invertida: "troca por conjuntos as funções" — a
    // substituta vem depois do "por" e fica fora do span (é o pedido);
    // a substituída, depois dela, é o alvo excluído, com coordenação
    // ("troca por conjuntos funções e redes"). Sem substituída
    // reconhecível ("troca por conjuntos, manda 7") não abre span.
    if (
      SUBSTITUTION_VERBS.includes(words[i]) &&
      ["por", "pelo", "pela", "para", "pra"].includes(words[i + 1])
    ) {
      // Substituta é um alvo só ("conjuntos", "as erradas", "questões
      // de conjuntos", "simulado de conjuntos"): o alvo genérico é
      // guloso e consumiria a substituída seguinte como lista.
      const chosenEnd = ((): number => {
        let at = i + 2;
        while (
          ["a", "o", "as", "os", "um", "uma", "de", "da", "do"].includes(
            words[at],
          )
        ) {
          at++;
        }
        if (
          QUESTION_NOUNS.includes(words[at]) &&
          ["de", "da", "do"].includes(words[at + 1])
        ) {
          at += 2;
        }
        if (SIMULADO_WORDS.includes(words[at])) {
          at++;
          if (["de", "da", "do"].includes(words[at])) {
            const slice = matchSliceAt(words, at + 1, taxonomy);
            if (slice) at = slice.end;
          }
          return at;
        }
        const status = matchStatusAt(words, at);
        if (status) return status.end;
        if (/^20\d{2}$/.test(words[at] ?? "")) return at + 1;
        return matchSliceAt(words, at, taxonomy)?.end ?? -1;
      })();
      const chosen = chosenEnd > 0 ? { end: chosenEnd } : null;
      const substituted = chosen
        ? matchExclusionTarget(
            words,
            chosen.end,
            taxonomy,
            clauseOffset + chosen.end,
          )
        : null;
      if (chosen && substituted) {
        const mentions = [...substituted.mentions];
        const statuses = [...substituted.statuses];
        const anos = [...substituted.anos];
        let simuladoIndex = substituted.simuladoIndex;
        let end = closingEnd(substituted.end);
        // Coordenação da substituída, inclusive com a preposição
        // repetida: "troca por nuvem redes e de segurança", "ou de
        // segurança", "e também de segurança" excluem todos.
        for (;;) {
          let coordStart = -1;
          if (words[end] === "e" || words[end] === "ou") {
            coordStart = end + 1;
            if (words[coordStart] === "tambem") coordStart++;
          } else if (words[end] === "tambem" || words[end] === "nem") {
            coordStart = end + 1;
          }
          if (coordStart < 0) break;
          if (
            stemAt(words[coordStart] ?? "", OBTAIN_STEMS) ||
            DESIRE_WORDS.includes(words[coordStart]) ||
            PREFERENCE_WORDS.includes(words[coordStart]) ||
            /^\d{1,3}$/.test(words[coordStart] ?? "")
          ) {
            break;
          }
          const coordinated = matchExclusionTarget(
            words,
            coordStart,
            taxonomy,
            clauseOffset + i,
          );
          if (!coordinated) break;
          mentions.push(...coordinated.mentions);
          statuses.push(...coordinated.statuses);
          anos.push(...coordinated.anos);
          if (coordinated.simuladoIndex != null) {
            simuladoIndex = Math.max(
              simuladoIndex ?? -1,
              coordinated.simuladoIndex,
            );
          }
          end = closingEnd(coordinated.end);
        }
        spans.push({
          start: chosen.end,
          end,
          contrastive: false,
          substitution: true,
          mentions,
          statuses,
          anos,
          simuladoPos:
            simuladoIndex != null ? clauseOffset + simuladoIndex : undefined,
        });
        i = end - 1;
        continue;
      }
    }
    // "deixa X de fora" / "deixa de fora X" / "deixa X pra depois": sem
    // o fecho, "deixa X" é outra construção.
    let leaveOut = false;
    let substitutionMarker = false;
    const word = words[i];
    const next = words[i + 1];
    if (
      // Marcador de substituição: "em vez de X", "ao invés de X", "no
      // lugar de X", "em lugar de X" (a preposição do alvo pode vir
      // contraída: "em vez das erradas", "no lugar do simulado") e o
      // verbo ("troca/substitui/muda X por Y": o span fecha no X, o
      // "por Y" fica fora e Y é o pedido).
      (word === "em" && next === "vez") ||
      (word === "ao" && next === "inves") ||
      ((word === "no" || word === "em") && next === "lugar") ||
      SUBSTITUTION_VERBS.includes(word)
    ) {
      substitutionMarker = true;
      markerEnd = SUBSTITUTION_VERBS.includes(word)
        ? i + 1
        : ["de", "da", "do", "das", "dos"].includes(words[i + 2])
          ? i + 3
          : i + 2;
    } else if (NONE_WORDS.includes(word)) {
      // "nenhuma de redes, manda 8 de nuvem" / "nenhum item de 2020" /
      // "nenhuma errada": o quantificador negativo abre a exclusão e
      // o alvo (fatia/status/ano) vem depois dele. Sem alvo ("não
      // errei nenhuma questão ontem") não abre span.
      markerEnd = i + 1;
    } else if (word === "nada" && next === "de") {
      markerEnd = i + 2;
    } else if (word === "sem" && next === "ser") {
      // "sem ser da cebraspe" / "sem ser de 2020" / "sem ser erradas".
      markerEnd = i + 2;
    } else if (
      word === "sem" &&
      (INCLUSION_VERBS.includes(next) || next === "por")
    ) {
      // "sem incluir redes" / "sem colocar as erradas" / "sem pôr
      // redes" / "sem vir/aparecer/entrar redes".
      markerEnd = i + 2;
    } else if (word === "sem" && next === "chance") {
      markerEnd = i + 2;
    } else if (
      word === "sem" &&
      !["responder", "vontade", "saco"].includes(next)
    ) {
      markerEnd = i + 1;
    } else if (["menos", "nem", "exceto", "fora"].includes(word)) {
      // "nem pensar em redes" / "nem a pau em erradas".
      markerEnd =
        word === "nem" && next === "pensar"
          ? i + (words[i + 2] === "em" ? 3 : 2)
          : word === "nem" && next === "a" && words[i + 2] === "pau"
            ? i + (words[i + 3] === "em" ? 4 : 3)
            : i + 1;
    } else if (EXCLUSION_VERBS.includes(word)) {
      markerEnd = i + 1;
    } else if (
      LEAVE_OUT_VERBS.includes(word) &&
      // "deixa vir/aparecer/entrar redes" e "deixa incluir redes" são
      // permissão, não deixar de fora: quem exclui é o "não" antes
      // ("não deixa vir redes"), tratado na recusa com alvo abaixo.
      !INCLUSION_VERBS.includes(next)
    ) {
      leaveOut = true;
      markerEnd =
        next === "de" && words[i + 2] === "fora"
          ? i + 3
          : next === "fora"
            ? i + 2
            : i + 1;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      ["seja", "sejam", "for", "forem"].includes(next)
    ) {
      // "que não seja da cebraspe" / "que nunca seja de 2020".
      markerEnd = i + 2;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      (INCLUSION_VERBS.includes(next) ||
        next === "inclusao" ||
        // "que nunca mais venha redes" / "nunca mais apareça redes" /
        // "jamais mais entre redes": o "mais" reforça o negador.
        (next === "mais" && INCLUSION_VERBS.includes(words[i + 2])))
    ) {
      // "não inclui redes" / "não coloca/põe/mete as erradas" /
      // "que não venha/apareça/entre redes" / "que nunca venha redes" /
      // "que jamais apareça redes".
      markerEnd = next === "mais" ? i + 3 : i + 2;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      [
        "vai",
        "vou",
        "quero",
        "queria",
        "pretendo",
        "pode",
        "deve",
        "precisa",
      ].includes(next) &&
      INCLUSION_VERBS.includes(words[i + 2])
    ) {
      markerEnd = i + 3;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      ["e", "era", "foi"].includes(next) &&
      (["pra", "para"].includes(words[i + 2]) ||
        ["preciso", "necessario"].includes(words[i + 2])) &&
      ([
        ...INCLUSION_VERBS,
        ...ACCEPT_VERBS,
        ...SEE_VERBS,
        "fazer",
        "treinar",
        "praticar",
        "resolver",
        "refazer",
        "revisar",
        "mandar",
        "passar",
      ].includes(words[i + 3]) ||
        (["de", "que"].includes(words[i + 3]) &&
          [...INCLUSION_VERBS, ...ACCEPT_VERBS, ...SEE_VERBS].includes(
            words[i + 4],
          )))
    ) {
      // "não é pra/para incluir redes" / "não é preciso incluir as
      // erradas" / "não é necessário incluir prova de 2020" / "não é
      // pra fazer questões de redes" / "não é pra aparecer redes" /
      // "não é pra que venha redes" / "não é pra ver redes": inclusão/
      // aparecimento/prática negados, não contrastiva — o alvo depois
      // do verbo sai.
      markerEnd =
        ["de", "que"].includes(words[i + 3]) &&
        [...INCLUSION_VERBS, ...ACCEPT_VERBS, ...SEE_VERBS].includes(
          words[i + 4],
        )
          ? i + 5
          : i + 4;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      ["pra", "para"].includes(next) &&
      ([...INCLUSION_VERBS, ...ACCEPT_VERBS, ...SEE_VERBS].includes(
        words[i + 2],
      ) ||
        (words[i + 2] === "que" &&
          [...INCLUSION_VERBS, ...ACCEPT_VERBS, ...SEE_VERBS].includes(
            words[i + 3],
          )))
    ) {
      // "não pra incluir redes, manda nuvem" / "não pra que venha
      // redes" / "pra nunca ver redes" (o negador abre o span).
      markerEnd = words[i + 2] === "que" ? i + 4 : i + 3;
    } else if (
      NEGATOR_WORDS.includes(word) &&
      ["de", "da", "do", "das", "dos"].includes(next)
    ) {
      // "mas não de 2020" / "não das erradas" / "nunca de redes".
      markerEnd = i + 1;
    } else if (word === "nao" && ["e", "era", "foi"].includes(next)) {
      markerEnd = i + 2;
      contrastive = true;
    } else if (NEGATOR_WORDS.includes(word)) {
      // Recusa com alvo: "não quero redes/as erradas/de 2020", "não vou
      // fazer questões de redes", "não manda de TI", "não deixa
      // vir/aparecer/entrar redes", "não quero que venha redes" (o
      // alvo depois do que+aparecimento), "não quero ver redes" /
      // "não quero ver aparecer redes", "não aceito que venha redes" /
      // "não vou aceitar morfologia", "nunca mais quero ver redes",
      // "jamais aceito redes". Sem alvo depois do verbo ("não quero
      // teoria/questões", "não aceito teoria"), não abre span.
      let verbAt = i + 1;
      if (["eu", "me", "te"].includes(words[verbAt])) verbAt++;
      if (words[verbAt] === "mais") verbAt++;
      if (["eu", "me", "te"].includes(words[verbAt])) verbAt++;
      const verb = words[verbAt];
      if (
        DESIRE_WORDS.includes(verb) ||
        LEAVE_OUT_VERBS.includes(verb) ||
        ACCEPT_VERBS.includes(verb) ||
        SEE_VERBS.includes(verb) ||
        [
          "vou",
          "vai",
          "pretendo",
          "pretende",
          "consigo",
          "consegue",
          // Modal negado com alvo: "não precisa incluir redes",
          // "não precisa de redes", "não deve/pode incluir as
          // erradas" excluem o alvo depois do modal/inclusão.
          "precisa",
          "precisam",
          "deve",
          "devem",
          "pode",
          "podem",
          "posso",
          // Perífrase de desejo sob negação com alvo direto: "não
          // estou/tô/ando querendo ver redes", "não estou a fim de
          // ver redes" — o alvo depois de querendo/a fim de sai igual
          // ao de "não quero ver redes" (sem alvo reconhecível, como
          // "não estou a fim de teoria", não abre span).
          "estou",
          "to",
          "estava",
          "tava",
          "ando",
          "venho",
          "estudar",
          "estudando",
        ].includes(verb) ||
        stemAt(verb ?? "", OBTAIN_STEMS) ||
        stemAt(verb ?? "", PRACTICE_STEMS)
      ) {
        markerEnd = verbAt + 1;
      }
    } else if (
      [
        "cancela",
        "cancele",
        "cancelar",
        "cancelando",
        "esquece",
        "esqueca",
        "esquecer",
        "esquecendo",
        "dispensa",
        "dispense",
        "dispensar",
        "dispenso",
        "dispensando",
        "poupa",
        "poupar",
        "poupando",
        "passo",
      ].includes(word)
    ) {
      // Recusa com alvo: "cancela/dispenso/esquece redes", "eu passo as
      // erradas". "Passo a passo" não tem alvo e não abre span.
      markerEnd = i + 1;
    } else if (
      ["para", "pare", "parar", "chega", "basta"].includes(word) &&
      ["de", "com"].includes(next)
    ) {
      // "chega de redes" / "para de mandar questões de redes".
      markerEnd = i + 2;
      if (stemAt(words[markerEnd] ?? "", OBTAIN_STEMS)) markerEnd++;
    } else if (
      ["passa", "passo", "passando"].includes(word) &&
      next === "longe"
    ) {
      // "passa longe de redes" / "passando longe das erradas".
      markerEnd = i + 2;
    } else if (word === "longe" && ["de", "das", "dos"].includes(next)) {
      markerEnd = i + 1;
    } else if (word === "folga") {
      // "de folga de redes": alvo depois do "de".
      markerEnd = i + 1;
    }
    if (markerEnd < 0) continue;
    // "menos questões de matemática" é comparativo de quantidade, não
    // exclusão da fatia; exclusão é "menos matemática/as erradas" direto.
    // "menos simulado" é exclusão do modo, não quantidade.
    if (
      word === "menos" &&
      QUESTION_NOUNS.includes(words[markerEnd]) &&
      !SIMULADO_WORDS.includes(words[markerEnd])
    ) {
      continue;
    }
    const target = matchExclusionTarget(
      words,
      markerEnd,
      taxonomy,
      clauseOffset + i,
      substitutionMarker,
    );
    if (!target) continue;
    let end = target.end;
    // Sujeito entre ver e o infinitivo de aparecimento: "não quero ver
    // redes aparecer/entrar/vir" — o infinitivo fecha a exclusão, não
    // abre pedido novo.
    if (
      words.slice(i, target.end).some((item) => SEE_VERBS.includes(item)) &&
      APPEARANCE_VERBS.includes(words[end])
    ) {
      end++;
    }
    // "deixa redes, segurança e nuvem de fora": o fecho pode estar no
    // fim da lista com vírgulas, então alvo pelado (fatia/status/ano sem
    // substantivo de questões nem quantidade) depois do deixa já abre a
    // exclusão e a lista herda. Com substantivo ("deixa questões de
    // redes aí") é pedido coloquial e o fecho continua obrigatório.
    const bareLeaveOutTarget =
      leaveOut &&
      !words
        .slice(markerEnd, target.end)
        .some(
          (item) =>
            QUESTION_NOUNS.includes(item) ||
            INDEFINITE_QUANTITY_WORDS.includes(item) ||
            /^\d{1,3}$/.test(item),
        );
    if (
      leaveOut &&
      markerEnd === i + 1 &&
      !hasClosing(end) &&
      !bareLeaveOutTarget
    ) {
      continue;
    }
    end = closingEnd(end);
    const mentions = [...target.mentions];
    const statuses = [...target.statuses];
    const anos = [...target.anos];
    let simuladoIndex = target.simuladoIndex;
    // Coordenação sob a mesma exclusão: "pulando matemática e inglês",
    // "pula redes e também segurança", "pula erradas e favoritas",
    // "sem 2020 e 2021" excluem todos. Fatia com preposição depois do
    // "e" é especificação positiva ("sem sintaxe e da fgv" treina da
    // fgv), e verbo depois do "e" abre pedido novo; status/ano com
    // preposição continua excluído ("sem ser de 2020 e de 2021"). Na
    // substituição quem governa a lista é o marcador, então a
    // preposição repetida é item da lista substituída, em qualquer
    // dimensão e conector: "em vez de redes e de segurança", "em vez
    // de português e de matemática", "em vez da fgv e da cebraspe",
    // "e também de segurança", "ou de segurança", "troca redes e de
    // segurança por nuvem" excluem todos; a substituta vem depois do
    // "por"/do pedido, fora do span.
    for (;;) {
      let coordStart = -1;
      if (words[end] === "e" || (substitutionMarker && words[end] === "ou")) {
        coordStart = end + 1;
        if (words[coordStart] === "tambem") coordStart++;
      } else if (words[end] === "tambem" || words[end] === "nem") {
        coordStart = end + 1;
      }
      if (coordStart < 0) break;
      // Verbo de pedido/desejo/prática ou quantidade depois do "e"
      // abre pedido novo: "pular a parte de sintaxe e mandar 9 de
      // morfologia" treina morfologia, não exclui junto.
      if (
        stemAt(words[coordStart] ?? "", OBTAIN_STEMS) ||
        stemAt(words[coordStart] ?? "", PRACTICE_STEMS) ||
        DESIRE_WORDS.includes(words[coordStart]) ||
        PREFERENCE_WORDS.includes(words[coordStart]) ||
        (/^\d{1,3}$/.test(words[coordStart] ?? "") &&
          Number(words[coordStart]) > 0) ||
        (spelledNumberAt(words, coordStart)?.value ?? 0) > 1
      ) {
        break;
      }
      const coordinated = matchExclusionTarget(
        words,
        coordStart,
        taxonomy,
        clauseOffset + i,
      );
      if (!coordinated) break;
      if (
        !substitutionMarker &&
        ["de", "da", "do", "das", "dos"].includes(words[coordStart]) &&
        coordinated.mentions.length > 0 &&
        coordinated.statuses.length === 0 &&
        coordinated.anos.length === 0
      ) {
        break;
      }
      mentions.push(...coordinated.mentions);
      statuses.push(...coordinated.statuses);
      anos.push(...coordinated.anos);
      if (coordinated.simuladoIndex != null) {
        simuladoIndex = Math.max(
          simuladoIndex ?? -1,
          coordinated.simuladoIndex,
        );
      }
      end = closingEnd(coordinated.end);
    }
    if (
      words.slice(i, end).some((item) => SEE_VERBS.includes(item)) &&
      APPEARANCE_VERBS.includes(words[end])
    ) {
      end++;
    }
    spans.push({
      start: i,
      end,
      contrastive,
      ...(substitutionMarker ? { substitution: true } : {}),
      mentions,
      statuses,
      anos,
      simuladoPos:
        simuladoIndex != null ? clauseOffset + simuladoIndex : undefined,
    });
    i = end - 1;
  }
  return spans;
}

/** Palavras da oração sem os spans de exclusão (o que sobra é o pedido). */
function wordsOutsideSpans(words: string[], spans: ExclusionSpan[]): string[] {
  if (spans.length === 0) return words;
  return words.filter(
    (_, i) => !spans.some((span) => i >= span.start && i < span.end),
  );
}

/**
 * Menções de fatia num trecho, por ocorrência e posição: a frase mais
 * longa consome o trecho ("banco de dados" não menciona "dados" dentro
 * dele). É a base da polaridade: última menção decide (excluída depois
 * do pedido sai; pedida depois da exclusão entra).
 */
function sliceMentionsIn(
  words: string[],
  taxonomy: BankTaxonomy,
  clauseOffset: number,
  spans: ExclusionSpan[] = [],
): SliceMention[] {
  const mentions: SliceMention[] = [];
  for (let i = 0; i < words.length; i++) {
    if (spans.some((span) => i >= span.start && i < span.end)) continue;
    const match = matchSliceAt(words, i, taxonomy);
    if (!match) continue;
    for (const mention of match.mentions) {
      mentions.push({
        ...mention,
        pos: clauseOffset + i,
        end: match.end,
      });
    }
    i = match.end - 1;
  }
  return mentions;
}

/**
 * Menções contidas num trecho excluído/recusado, sem consumo da frase
 * maior: excluir "banco de dados" também exclui o "dados/BI" cuja
 * variante "dados" só aparece dentro da frase excluída.
 */
function containedSliceMentions(
  words: string[],
  start: number,
  end: number,
  taxonomy: BankTaxonomy,
  pos: number,
): SliceMention[] {
  const mentions: SliceMention[] = [];
  const dimensions: Array<[SliceKey, string[]]> = [
    ["disciplinas", taxonomy.disciplinas],
    ["bancas", taxonomy.bancas],
    [
      "assuntos",
      taxonomy.assuntos.filter((name) => normalizeBankText(name) !== "geral"),
    ],
  ];
  for (const [key, names] of dimensions) {
    for (const name of names) {
      for (const phrase of sliceNameVariants(name)) {
        for (let j = start; j + phrase.length <= end; j++) {
          if (phrase.every((word, k) => words[j + k] === word)) {
            mentions.push({ key, value: name, pos, end: j + phrase.length });
            break;
          }
        }
      }
    }
  }
  return mentions;
}

/**
 * Obtenção na oração, incluindo formas contextuais: "me dá umas..." (o "da"
 * sozinho é preposição em "questões da fgv"), "rola/topa umas de TI?" e
 * "pode/consegue mandar...?" como imperativo equivalente.
 */
function obtainKind(
  words: string[],
  anchorOrSlice: boolean,
): { any: boolean; imperative: boolean; verbIndices: number[] } {
  const verbIndices: number[] = [];
  let imperative = false;
  words.forEach((word, i) => {
    if (stemAt(word, OBTAIN_STEMS) && !isAversionGiveAt(words, i)) {
      verbIndices.push(i);
      if (OBTAIN_IMPERATIVES.includes(word)) imperative = true;
    }
    if (word === "da" && !isAversionGiveAt(words, i)) {
      const prev = words[i - 1];
      const next = words[i + 1];
      if (
        ["me", "te"].includes(prev) ||
        INDEFINITE_QUANTITY_WORDS.includes(next) ||
        QUESTION_NOUNS.includes(next) ||
        next === "ai" ||
        /^\d{1,3}$/.test(next ?? "") ||
        spelledNumberAt(words, i + 1) ||
        (next === "de" && words.includes("ai"))
      ) {
        verbIndices.push(i);
        imperative = true;
      }
    }
    if (
      (word === "rola" || word === "topa") &&
      (anchorOrSlice || words.length <= 3)
    ) {
      verbIndices.push(i);
      imperative = true;
    }
  });
  if (
    words.some((word) => ["pode", "consegue", "rola"].includes(word)) &&
    hasStem(words, [...OBTAIN_STEMS, ...PRACTICE_STEMS])
  ) {
    imperative = true;
  }
  return { any: verbIndices.length > 0, imperative, verbIndices };
}

/** O objeto logo depois do verbo é âncora/fatia ("quero de português")? */
function verbObjectIsAnchorOrSlice(
  words: string[],
  verbIndices: number[],
  taxonomy: BankTaxonomy,
): boolean {
  for (const verbIndex of verbIndices) {
    let i = verbIndex + 1;
    // Artigo + relativa é o objeto ("manda as que eu gabarito de
    // redes", "manda as que eu confundia/evitava de redes", "manda as
    // em que eu ia mal/tinha dificuldade de redes", "manda as que eu
    // prefiro/deixo pra depois de redes"); o artigo sozinho é filler
    // e seria pulado abaixo.
    if (
      ["as", "os", "a", "o"].includes(words[i]) &&
      (words[i + 1] === "que" ||
        (words[i + 1] === "em" && words[i + 2] === "que")) &&
      words
        .slice(i + 2, i + 9)
        .some(
          (item) =>
            PAST_REPORT_VERBS.includes(item) ||
            PRESENT_REPORT_VERBS.includes(item) ||
            STATE_KNOWLEDGE_VERBS.includes(item) ||
            STATE_EMOTION_VERBS.includes(item) ||
            STATE_STRUGGLE_VERBS.includes(item) ||
            STATE_CONFUSE_VERBS.includes(item) ||
            STATE_REFLEXIVE_STRUGGLE_VERBS.includes(item) ||
            STATE_PERFORMANCE_VERBS.includes(item) ||
            STATE_POSTPONE_VERBS.includes(item) ||
            STATE_EXPERIENCER_VERBS.includes(item) ||
            PREFERENCE_WORDS.includes(item) ||
            DESIRE_WORDS.includes(item) ||
            stemAt(item, PRACTICE_STEMS),
        )
    ) {
      return true;
    }
    while (i < words.length && NEGATION_FILLERS.has(words[i])) i++;
    const word = words[i];
    if (!word) continue;
    if (
      QUESTION_NOUNS.includes(word) ||
      STATUS_WORDS.includes(word) ||
      // "manda uma delas" / "quero delas": pronome do substantivo elidido.
      ["delas", "deles"].includes(word) ||
      // "umas" só é objeto de questões se for âncora ("umas de TI");
      // "quero umas páginas de português" é outro objeto.
      (INDEFINITE_QUANTITY_WORDS.includes(word) &&
        hasIndefiniteAnchor(words.slice(i), taxonomy)) ||
      // Verbo de prática como objeto não basta ("quero revisar teoria"):
      // quem decide é o objeto da prática, checado à parte.
      ["certo", "multipla"].includes(word) ||
      // Fatia composta como objeto: "quero banco de dados",
      // "refazer sintaxe" (assunto), "quero direito administrativo".
      matchSliceAt(words, i, taxonomy) != null ||
      (["de", "da", "do"].includes(word) &&
        matchSliceAt(words, i + 1, taxonomy) != null)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Pergunta informativa/opinião desconta desejo/prática subordinados:
 * interrogativo forte inicial, quantitativo sem imperativo de obtenção,
 * "acha/vale/compensa", "quero saber...". Imperativo de obtenção direto
 * ("pode me mandar questões?", "rola umas de TI?") continua sendo pedido.
 */
function isInfoDiscounted(
  clause: RequestClause,
  imperativeObtain: boolean,
  obtainAny: boolean,
): boolean {
  const { words } = clause;
  const [first, second] = words;
  const strongInitial =
    STRONG_INTERROGATIVES.includes(first) ||
    (first === "por" && second === "que") ||
    (first === "o" && second === "que") ||
    (first === "sera" && second === "que");
  if (strongInitial) return true;
  if (QUANT_INTERROGATIVES.includes(first)) return !imperativeObtain;
  if (imperativeObtain) return false;
  if (words.some((word) => OPINION_WORDS.includes(word))) return true;
  if (
    words.some((word) => DESIRE_WORDS.includes(word)) &&
    words.includes("saber")
  ) {
    return true;
  }
  if (
    words.some((word) => ["diz", "conta", "fala"].includes(word)) &&
    words.some((word) =>
      [...QUANT_INTERROGATIVES, "como", "qual", "quais", "se"].includes(word),
    )
  ) {
    return true;
  }
  if (
    clause.terminator === "?" &&
    words.some((word) => ["melhor", "pior", "devo", "deveria"].includes(word))
  ) {
    return true;
  }
  if (
    clause.terminator === "?" &&
    words.includes("tem") &&
    words.some((word) => QUESTION_NOUNS.includes(word)) &&
    !obtainAny
  ) {
    return true;
  }
  return false;
}

/**
 * Alvo da negação numa oração: "questoes" quando ela recusa o treino
 * (âncora na oração com negação em qualquer posição, forma de recusa como
 * dispenso/deixa pra depois/não tô afim, ou recusa anafórica sem objeto),
 * "outro" quando nega outra coisa ("não quero teoria", "não de TI" depois
 * de pedido, passado/status), `null` sem negação relevante.
 */
function negationTarget(
  clause: RequestClause,
  taxonomy: BankTaxonomy,
): "questoes" | "outro" | null {
  const { words } = clause;
  // Pedido com exclusão de fatia na mesma oração ("manda português sem
  // matemática nem inglês", "quero português nada de crase"): a negação
  // mora dentro do span de exclusão e o verbo de pedido fora dele —
  // exclui a fatia, não recusa o treino. Recusa de verdade tem a negação
  // fora do span ("não quero questões de TI sem crase").
  const exclusionSpans = findExclusionSpans(words, taxonomy, 0);
  if (exclusionSpans.length > 0) {
    const outside = wordsOutsideSpans(words, exclusionSpans);
    const requestOutside =
      hasStem(outside, OBTAIN_STEMS) ||
      outside.some(
        (word) =>
          DESIRE_WORDS.includes(word) || PREFERENCE_WORDS.includes(word),
      ) ||
      hasStem(outside, PRACTICE_STEMS);
    const cueOutside = outside.some(
      (word, i) =>
        ["nao", "nem", "nunca", "jamais"].includes(word) &&
        !(word === "nao" && STATUS_AFTER_NAO.includes(outside[i + 1])),
    );
    // O pedido fora do span precisa de âncora própria: em "prefiro não
    // fazer questões de redes" o que sobra é "prefiro hoje" e a negação
    // governa o treino inteiro — é recusa, não exclusão de fatia.
    const anchorOutsideEarly =
      outside.some((word) => QUESTION_NOUNS.includes(word)) ||
      hasStatusAnchor(outside) ||
      hasIndefiniteAnchor(outside, taxonomy) ||
      hasQuantityPhrase(outside, taxonomy) ||
      clauseHasSlice(outside, taxonomy) ||
      outside.some(
        (word, i) =>
          /^\d{1,3}$/.test(word) ||
          spelledNumberAt(outside, i) != null ||
          ["delas", "deles", "duzia", "duzias"].includes(word),
      );
    if (requestOutside && anchorOutsideEarly && !cueOutside) return "outro";
    // Fragmento âncora com exclusão ("questões de português sem
    // matemática nem inglês", "erradas de português sem crase"): o que
    // sobra fora do span é a fatia pedida, sem verbo de recusa.
    const refusalOutside = outside.some(
      (word, i) =>
        [
          "cancela",
          "cancele",
          "cancelar",
          "esquece",
          "esqueca",
          "esquecer",
          "dispensa",
          "dispense",
          "dispensar",
          "dispenso",
          "pare",
          "chega",
          "basta",
          "passo",
          "poupa",
          "deixa",
          "deixar",
        ].includes(word) ||
        // "para" só é recusa em "para de/com X"; como preposição da
        // substituta ("muda funções para conjuntos") é o pedido.
        (word === "para" && ["de", "com"].includes(outside[i + 1])),
    );
    const anchorOutside =
      outside.some((word) => QUESTION_NOUNS.includes(word)) ||
      hasStatusAnchor(outside) ||
      hasIndefiniteAnchor(outside, taxonomy) ||
      hasQuantityPhrase(outside, taxonomy);
    if (!cueOutside && !refusalOutside && anchorOutside) {
      return "outro";
    }
    // Substituição com substituta fora do span ("troca funções por
    // conjuntos", "conjuntos em vez de funções"): a fatia fora do span
    // é a escolhida e especifica o pedido de outra oração — não é
    // recusa do treino nem lista excluída.
    if (
      !cueOutside &&
      !refusalOutside &&
      exclusionSpans.some((span) => span.substitution) &&
      (anchorOutside || clauseHasSlice(outside, taxonomy))
    ) {
      return "outro";
    }
    // Cleft negado sem pedido ancorado fora do span é recusa do
    // focalizado ("é redes que eu não quero ver" sozinho não treina;
    // depois de "manda redes", cancela o que foi pedido). Com pedido
    // ancorado na mesma oração ("é redes que eu não quero ver manda
    // sintaxe"), o retorno "outro" acima já decidiu.
    if (exclusionSpans.some((span) => span.cleft)) {
      return "questoes";
    }
    // Span com alvo (fatia/status/ano/modo) sem pedido ancorado fora
    // dele é recusa desse alvo, qualquer que seja o marcador: "não
    // quero nem saber de redes" sozinho não treina e depois de "manda
    // redes" cancela o pedido; "menos redes"/"pula redes" idem. Com
    // pedido ancorado fora ("manda nuvem sem redes"), o "outro" acima
    // já decidiu e só a fatia sai.
    if (
      exclusionSpans.some(
        (span) =>
          span.mentions.length > 0 ||
          span.statuses.length > 0 ||
          span.anos.length > 0 ||
          span.simuladoPos != null,
      )
    ) {
      return "questoes";
    }
  }
  const noun = words.some((word) => QUESTION_NOUNS.includes(word));
  const indefinite = hasIndefiniteAnchor(words, taxonomy);
  const practice = hasStem(words, PRACTICE_STEMS);
  const anchor =
    noun ||
    indefinite ||
    practice ||
    hasStatusAnchor(words) ||
    // "não prefiro 7 de estatística": quantidade+fatia é âncora do treino.
    hasQuantityPhrase(words, taxonomy);

  const objectTargetAt = (start: number): "questoes" | "outro" => {
    let i = start;
    while (i < words.length && NEGATION_FILLERS.has(words[i])) i++;
    const word = words[i];
    if (!word || ["isso", "disilo", "nisso"].includes(word)) return "questoes";
    // Demonstrativo decide pelo substantivo seguinte: "esse treino" é
    // recusa do treino, "essa teoria" é outro objeto, "esse" sozinho é
    // anafórico.
    if (
      [
        "esse",
        "essa",
        "este",
        "esta",
        "esses",
        "essas",
        "estes",
        "estas",
      ].includes(word)
    ) {
      return objectTargetAt(i + 1);
    }
    if (
      QUESTION_NOUNS.includes(word) ||
      STATUS_WORDS.includes(word) ||
      INDEFINITE_QUANTITY_WORDS.includes(word) ||
      ["delas", "deles"].includes(word) ||
      // "não quero 7 de estatística" / "não prefiro cinco delas".
      ((/^\d{1,3}$/.test(word) || spelledNumberAt(words, i)) &&
        (["de", "da", "do", "delas", "deles"].includes(
          words[i + (spelledNumberAt(words, i)?.span ?? 1)],
        ) ||
          QUESTION_NOUNS.includes(
            words[i + (spelledNumberAt(words, i)?.span ?? 1)],
          ) ||
          STATUS_WORDS.includes(
            words[i + (spelledNumberAt(words, i)?.span ?? 1)],
          ))) ||
      stemAt(word, PRACTICE_STEMS) ||
      ["certo", "multipla"].includes(word) ||
      clauseHasSlice(words.slice(i, i + 1), taxonomy) ||
      (["direito", "lingua", "raciocinio"].includes(word) &&
        clauseHasSlice(words.slice(i, i + 2), taxonomy))
    ) {
      return "questoes";
    }
    return "outro";
  };

  /*
   * Recusa idiomática por classe, não por frase decorada: verbo/expressão
   * de cancelamento/recusa (para de, chega de, cancela, esquece, dispensa,
   * deixa pra lá, eu passo/passo longe, me poupa, sem chance, de folga de,
   * nem pensar...) ligado a questões/treino/simulado/fatia/status bloqueia;
   * ligado a outro objeto ("para de teoria", "esquece a conversa") não
   * bloqueia o pedido que vem depois. Sem objeto, é anafórico e cancela o
   * pedido anterior. O objeto decide: cabeça conhecida de outro tema
   * (teoria/texto/aula...) é "outro" mesmo com fatia depois; âncora/fatia
   * no complemento ("para de mandar questões", "cancela o envio das
   * questões") é recusa do treino.
   */
  const OTHER_TOPIC_HEADS = [
    "teoria",
    "conversa",
    "explicacao",
    "texto",
    "leitura",
    "resumo",
    "video",
    "aula",
    "material",
    "conteudo",
    "enrolacao",
  ];
  const refusalTargetAt = (objectStart: number): "questoes" | "outro" => {
    let i = objectStart;
    while (
      i < words.length &&
      (NEGATION_FILLERS.has(words[i]) ||
        ["me", "te", "eu", "voce", "longe"].includes(words[i]))
    ) {
      i++;
    }
    const word = words[i];
    if (!word || ["isso", "disilo", "nisso"].includes(word)) return "questoes";
    if (OTHER_TOPIC_HEADS.includes(word)) return "outro";
    // Contraste com "só" depois de outro objeto: "esquece teoria só
    // questões de crase" recusa a teoria e pede as questões.
    const rest = words.slice(i);
    const soIndex = rest.findIndex((item) => ["so", "apenas"].includes(item));
    const complement = soIndex > 0 ? rest.slice(0, soIndex) : rest;
    if (
      complement.some(
        (item) => QUESTION_NOUNS.includes(item) || STATUS_WORDS.includes(item),
      ) ||
      hasIndefiniteAnchor(complement, taxonomy) ||
      hasStem(complement, PRACTICE_STEMS) ||
      clauseHasSlice(complement, taxonomy)
    ) {
      return "questoes";
    }
    return objectTargetAt(i);
  };
  let otherRefusal = false;
  const noteRefusal = (target: "questoes" | "outro"): boolean => {
    if (target === "questoes") return true;
    otherRefusal = true;
    return false;
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const next = words[i + 1];
    // para de/com, chega de/com, basta de: objeto depois da preposição.
    if (
      ["para", "pare", "parar", "chega", "basta"].includes(word) &&
      ["de", "com", "disso", "disilo"].includes(next)
    ) {
      if (noteRefusal(refusalTargetAt(i + 2))) return "questoes";
      continue;
    }
    // "chega" sozinho/fechando a oração: "questões de TI, chega".
    if (
      word === "chega" &&
      (i === words.length - 1 || words.length <= 3) &&
      !clauseHasSlice(words.slice(i + 1), taxonomy)
    ) {
      if (noteRefusal("questoes")) return "questoes";
      continue;
    }
    // cancela/cancelar, esquece/esquecer, dispensa/dispensar, poupa.
    if (
      [
        "cancela",
        "cancele",
        "cancelar",
        "cancelando",
        "cancelado",
        "cancelada",
        "esquece",
        "esqueca",
        "esquecer",
        "esquecendo",
        "dispensa",
        "dispense",
        "dispensar",
        "dispenso",
        "dispensando",
        "dispensado",
        "dispensada",
        "poupa",
        "poupar",
        "poupando",
      ].includes(word)
    ) {
      if (noteRefusal(refusalTargetAt(i + 1))) return "questoes";
      continue;
    }
    // deixa/fica pra lá, pra depois, de lado: objeto entre o verbo e o
    // marcador ("deixa as questões pra lá"); sem objeto, anafórico.
    if (["deixa", "deixar", "deixemos", "fica", "ficar"].includes(word)) {
      let marker = -1;
      for (let j = i + 1; j < words.length; j++) {
        if (
          (["pra", "para"].includes(words[j]) &&
            ["la", "depois", "amanha", "outra", "tarde"].includes(
              words[j + 1],
            )) ||
          (words[j] === "de" && words[j + 1] === "lado")
        ) {
          marker = j;
          break;
        }
      }
      if (marker > i) {
        const between = words
          .slice(i + 1, marker)
          .filter((item) => !NEGATION_FILLERS.has(item));
        const target =
          between.length > 0
            ? refusalTargetAt(i + 1)
            : word === "fica" || word === "ficar"
              ? // "questões fica pra depois": objeto é o que veio antes.
                anchor || clauseHasSlice(words.slice(0, i), taxonomy)
                ? "questoes"
                : words.slice(0, i).some((item) => !NEGATION_FILLERS.has(item))
                  ? "outro"
                  : "questoes"
              : "questoes";
        if (noteRefusal(target)) return "questoes";
        continue;
      }
    }
    // eu passo / passo longe de / passo essa: primeira pessoa recusa;
    // "passa" (imperativo) continua sendo obtenção.
    if (word === "passo") {
      const target = refusalTargetAt(i + 1);
      if (noteRefusal(target)) return "questoes";
      continue;
    }
    // sem chance (de questões / de teoria / sozinho anafórico).
    if (word === "sem" && next === "chance") {
      if (noteRefusal(refusalTargetAt(i + 2))) return "questoes";
      continue;
    }
    // de folga de questões / tô de folga (anafórico).
    if (word === "folga") {
      if (noteRefusal(refusalTargetAt(i + 1))) return "questoes";
      continue;
    }
    // nem pensar / nem a pau em questões; em teoria é outro objeto.
    if (
      word === "nem" &&
      (next === "pensar" ||
        next === "ferrando" ||
        next === "sonhando" ||
        (next === "a" && words[i + 2] === "pau"))
    ) {
      const objectStart = next === "a" ? i + 3 : i + 2;
      const target =
        objectStart < words.length ? refusalTargetAt(objectStart) : "questoes";
      if (noteRefusal(target)) return "questoes";
      continue;
    }
  }

  // Não tô afim / sem vontade: objeto depois de "de" decide.
  const afimIndex = words.findIndex(
    (word, i) => word === "afim" || (word === "fim" && words[i - 1] === "a"),
  );
  const vontadeIndex = words.findIndex((word) =>
    ["vontade", "saco"].includes(word),
  );
  const refusalIndex = afimIndex >= 0 ? afimIndex : vontadeIndex;
  if (
    refusalIndex >= 0 &&
    words.slice(0, refusalIndex).some((word) => ["nao", "sem"].includes(word))
  ) {
    if (anchor) return "questoes";
    const deIndex = words.findIndex(
      (word, i) => i > refusalIndex && word === "de",
    );
    return deIndex > refusalIndex ? objectTargetAt(deIndex + 1) : "questoes";
  }

  let otherNegation = otherRefusal;
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "sem") {
      // "sem questões/treino/crase" recusa a fatia; "sem teoria agora,
      // só questões de crase" recusa outro objeto e o pedido segue.
      // "sem responder" é status (não respondidas), não recusa.
      const semSlice =
        STATUS_WORDS.includes(words[i + 1]) ||
        clauseHasSlice(words.slice(i + 1, i + 2), taxonomy) ||
        (["direito", "lingua", "raciocinio"].includes(words[i + 1]) &&
          clauseHasSlice(words.slice(i + 1, i + 3), taxonomy));
      // Pedido antes do "sem" + fatia depois é exclusão da fatia
      // ("manda questões de português sem crase"), não recusa do treino.
      const requestBeforeSem = words
        .slice(0, i)
        .some(
          (item) =>
            QUESTION_NOUNS.includes(item) ||
            DESIRE_WORDS.includes(item) ||
            PREFERENCE_WORDS.includes(item) ||
            stemAt(item, OBTAIN_STEMS),
        );
      if (
        QUESTION_NOUNS.includes(words[i + 1]) ||
        INDEFINITE_QUANTITY_WORDS.includes(words[i + 1]) ||
        (semSlice && !requestBeforeSem)
      ) {
        return "questoes";
      }
      if (words[i + 1] !== "responder") otherNegation = true;
    }
    if (words[i] === "nada" && words[i + 1] === "de") {
      if (
        QUESTION_NOUNS.includes(words[i + 2]) ||
        INDEFINITE_QUANTITY_WORDS.includes(words[i + 2])
      ) {
        return "questoes";
      }
      otherNegation = true;
    }
    // Adiamento sem "deixa": "questões de português outra hora".
    if (
      (words[i] === "outra" && words[i + 1] === "hora") ||
      (words[i] === "mais" && words[i + 1] === "tarde") ||
      (words[i] === "outro" && words[i + 1] === "dia")
    ) {
      if (anchor) return "questoes";
      const rest = words.filter(
        (item) =>
          !NEGATION_FILLERS.has(item) &&
          !["outra", "hora", "mais", "tarde", "outro", "dia"].includes(item),
      );
      return rest.length > 0 ? objectTargetAt(0) : "questoes";
    }
    if (
      (words[i] === "jeito" && words[i + 1] === "nenhum") ||
      (words[i] === "forma" && words[i + 1] === "alguma")
    ) {
      if (anchor) return "questoes";
      const rest = words.filter(
        (item) =>
          !NEGATION_FILLERS.has(item) &&
          ![
            "nem",
            "pensar",
            "de",
            "jeito",
            "nenhum",
            "forma",
            "alguma",
          ].includes(item),
      );
      return rest.length > 0 ? objectTargetAt(0) : "questoes";
    }
  }

  const cues = words
    .map((word, i) => ({ word, i }))
    .filter(({ word, i }) => {
      if (!["nao", "nunca", "jamais", "nem"].includes(word)) return false;
      const next = words[i + 1];
      if (word === "nem" && next === "que") return false;
      // "questões que eu nunca respondi/visto": status não respondidas,
      // não negação do pedido.
      if (
        ["nunca", "jamais"].includes(word) &&
        NEVER_EXPERIENCE_WORDS.includes(next)
      ) {
        return false;
      }
      if (word !== "nao") return true;
      return !(
        ["so", "apenas"].includes(next) ||
        STATUS_AFTER_NAO.includes(next) ||
        NEGATED_NON_REQUEST_WORDS.includes(next)
      );
    })
    .map(({ i }) => i);
  if (cues.length === 0) return otherNegation ? "outro" : null;

  if (anchor) {
    // Exceção: toda negação é do objeto/fatia alternativa depois de um
    // pedido ("quero questões, não teoria" / "manda questões não de TI").
    const allAlternative = cues.every((index) => {
      const before = words.slice(0, index);
      const hasRequestBefore =
        hasStem(before, OBTAIN_STEMS) ||
        before.some(
          (word) =>
            DESIRE_WORDS.includes(word) || PREFERENCE_WORDS.includes(word),
        ) ||
        hasStem(before, PRACTICE_STEMS);
      if (!hasRequestBefore || words[index] !== "nao") return false;
      const next = words[index + 1];
      if (["de", "da", "do"].includes(next)) {
        return objectTargetAt(index + 1) === "questoes";
      }
      // Auxiliar/verbo depois do "não" ("não vou", "não estou") é recusa
      // do próprio pedido, não objeto alternativo.
      const nextIsVerb =
        DESIRE_WORDS.includes(next) ||
        [
          "vou",
          "vai",
          "estou",
          "to",
          "pretendo",
          "precisa",
          "rola",
          "da",
        ].includes(next) ||
        stemAt(next ?? "", OBTAIN_STEMS) ||
        stemAt(next ?? "", PRACTICE_STEMS);
      return (
        Boolean(next) &&
        !nextIsVerb &&
        !NEGATION_FILLERS.has(next) &&
        objectTargetAt(index + 1) === "outro"
      );
    });
    return allAlternative ? "outro" : "questoes";
  }

  for (const index of cues) {
    const next = words[index + 1];
    // "não de TI" / "não da fgv": exclusão de fatia, não recusa do treino.
    if (["de", "da", "do"].includes(next)) {
      if (objectTargetAt(index + 1) === "questoes") {
        otherNegation = true;
        continue;
      }
      return "outro";
    }
    // Verbo governado logo depois da negação: o objeto decide o alvo.
    let verbIndex = -1;
    for (let j = index + 1; j <= Math.min(index + 4, words.length - 1); j++) {
      const word = words[j];
      if (
        DESIRE_WORDS.includes(word) ||
        PREFERENCE_WORDS.includes(word) ||
        ["vou", "pretendo", "precisa", "rola", "da"].includes(word) ||
        stemAt(word, OBTAIN_STEMS) ||
        stemAt(word, PRACTICE_STEMS)
      ) {
        verbIndex = j;
        break;
      }
      if (!NEGATION_FILLERS.has(word) && word !== "eu") break;
    }
    if (verbIndex >= 0) return objectTargetAt(verbIndex + 1);
    return objectTargetAt(index + 1);
  }
  return otherNegation ? "outro" : null;
}

/**
 * Meta/futuro sem pedido imediato não intercepta agora: "quero melhorar
 * em questões de inglês" é objetivo, "amanhã eu quero questões de TI" é
 * plano — nenhum dos dois pede treino neste momento. Pedido imediato na
 * mesma oração vence: obtenção antes da meta ("manda questões pra eu
 * melhorar"), marcador de agora/hoje/já, ou futuro como finalidade depois
 * da obtenção ("manda questões pra amanhã"). Oração separada de pedido
 * ("quero melhorar em inglês, manda questões agora") é avaliada por si.
 */
function isMetaOrFutureClause(words: string[]): boolean {
  const immediate = words.some((word) =>
    ["agora", "hoje", "ja"].includes(word),
  );
  const obtainIndex = words.findIndex((word) => stemAt(word, OBTAIN_STEMS));
  const goalIndex = words.findIndex((word) =>
    [
      "melhorar",
      "evoluir",
      "aprender",
      "dominar",
      "aperfeicoar",
      "meta",
      "objetivo",
    ].includes(word),
  );
  const ficarBom =
    words.some((word) => ["ficar", "ser"].includes(word)) &&
    words.some((word) => ["bom", "boa", "melhor"].includes(word));
  if (
    (goalIndex >= 0 || ficarBom) &&
    !immediate &&
    (obtainIndex < 0 || (goalIndex >= 0 && goalIndex < obtainIndex))
  ) {
    return true;
  }
  let futureIndex = -1;
  for (let i = 0; i < words.length; i++) {
    if (
      ["amanha", "futuramente"].includes(words[i]) ||
      (words[i] === "semana" &&
        words[i + 1] === "que" &&
        words[i + 2] === "vem") ||
      (words[i] === "mes" &&
        words[i + 1] === "que" &&
        words[i + 2] === "vem") ||
      (words[i] === "mais" && words[i + 1] === "tarde") ||
      (words[i] === "no" && words[i + 1] === "futuro") ||
      (words[i] === "depois" &&
        words.slice(0, i).every((item) => NEGATION_FILLERS.has(item)))
    ) {
      futureIndex = i;
      break;
    }
  }
  if (futureIndex < 0 || immediate) return false;
  // Futuro como finalidade depois da obtenção é entrega agora:
  // "manda questões pra amanhã" prepara já; "amanhã me manda" e
  // "me manda questões mais tarde" são entrega depois.
  const purposeFuture =
    obtainIndex >= 0 &&
    obtainIndex < futureIndex &&
    ["pra", "para"].includes(words[futureIndex - 1]);
  return !purposeFuture;
}

/**
 * Oração de pedido positivo: obtenção/desejo/prática + âncora ou fatia,
 * ou fragmento telegráfico (substantivo/umas/quantidade + fatia, sem
 * cópula/opinião/pergunta). Negação da própria oração e pergunta
 * informativa descontam.
 */
function isPositiveRequestClause(
  clause: RequestClause,
  taxonomy: BankTaxonomy,
  globalAnchorOrSlice: boolean,
): boolean {
  const { words } = clause;
  if (negationTarget(clause, taxonomy) === "questoes") return false;
  if (isMetaOrFutureClause(words)) return false;
  // Âncora/fatia dentro de span de exclusão não é pedido: "pula questões
  // de português" e "fora questões de português" sozinhos não treinam
  // português nem genérico. A quantidade fica na oração inteira porque
  // "manda 10 sem sintaxe" quantifica o pedido, não a fatia excluída.
  const exclusionSpans = findExclusionSpans(words, taxonomy, 0);
  const outside = wordsOutsideSpans(words, exclusionSpans);
  // Oração inteira dentro do span ("passa longe de redes", "não coloca
  // redes") não é pedido, mesmo com verbo de obtenção no marcador.
  if (
    outside.every(
      (word) =>
        NEGATION_FILLERS.has(word) ||
        ["hoje", "agora", "ai", "tambem"].includes(word),
    )
  ) {
    return false;
  }
  const noun = outside.some((word) => QUESTION_NOUNS.includes(word));
  const statusAnchor = hasStatusAnchor(outside);
  const indefinite = hasIndefiniteAnchor(outside, taxonomy);
  const practice = hasStem(words, PRACTICE_STEMS);
  const slice = clauseHasSlice(outside, taxonomy);
  const quantity = hasQuantityPhrase(words, taxonomy);
  const anchorOrSlice = noun || indefinite || slice || quantity || statusAnchor;
  const obtain = obtainKind(words, anchorOrSlice);
  const desireIndices = words
    .map((word, i) => (DESIRE_WORDS.includes(word) ? i : -1))
    .filter((i) => i >= 0);
  const practiceIndices = words
    .map((word, i) => (stemAt(word, PRACTICE_STEMS) ? i : -1))
    .filter((i) => i >= 0);
  const preferenceIndices = words
    .map((word, i) => (PREFERENCE_WORDS.includes(word) ? i : -1))
    .filter((i) => i >= 0);
  // Preferência por outra coisa contra o treino não é pedido: em
  // "prefiro descansar a fazer questões de TI" / "prefiro teoria a
  // treinar TI" o objeto escolhido não é treino e a alternativa depois
  // do "a/do que" é justamente o treino recusado. Com objeto de treino
  // escolhido ("prefiro fazer questões de redes a descansar", "prefiro
  // 7 de redes a probabilidade") o pedido segue e a alternativa sai
  // pelo span comparativo.
  if (preferenceIndices.length > 0) {
    const anchoredSegment = (segment: string[]): boolean =>
      segment.some(
        (word, j) =>
          QUESTION_NOUNS.includes(word) ||
          STATUS_WORDS.includes(word) ||
          INDEFINITE_QUANTITY_WORDS.includes(word) ||
          (stemAt(word, PRACTICE_STEMS) &&
            segment
              .slice(j + 1)
              .some(
                (item) =>
                  QUESTION_NOUNS.includes(item) || STATUS_WORDS.includes(item),
              )),
      ) ||
      hasQuantityPhrase(segment, taxonomy) ||
      hasStatusAnchor(segment) ||
      (hasStem(segment, PRACTICE_STEMS) && clauseHasSlice(segment, taxonomy));
    for (const preferenceAt of preferenceIndices) {
      for (let i = preferenceAt + 1; i < words.length; i++) {
        const markerLen =
          words[i] === "a" || words[i] === "as"
            ? 1
            : words[i] === "do" && words[i + 1] === "que"
              ? 2
              : 0;
        if (markerLen === 0) continue;
        const chosen = words.slice(preferenceAt + 1, i);
        if (chosen.length === 0) continue;
        const alternative = words.slice(i + markerLen);
        if (anchoredSegment(alternative) && !anchoredSegment(chosen)) {
          return false;
        }
      }
    }
  }
  const boraVamos = words.some(
    (word, i) =>
      ["bora", "vamos"].includes(word) &&
      !["ver", "olhar", "conversar"].includes(words[i + 1]) &&
      (noun ||
        indefinite ||
        statusAnchor ||
        // "bora refazer as que errei" sim; "bora revisar teoria" não:
        // prática depois do bora precisa de objeto de questões/fatia.
        (practice &&
          verbObjectIsAnchorOrSlice(words, practiceIndices, taxonomy))),
  );
  // Oração só de verbo ("me manda aí", "treinar") ou verbo + quantidade
  // ("manda 11", "quero cinco só") herda a âncora/fatia de outra oração;
  // oração com outro objeto ("quero teoria", "manda teoria") não herda.
  // Fora do span de exclusão: "manda 7 em vez de funções" é o verbo
  // pelado com quantidade, a substituída mora no span e a substituta
  // pode vir na oração seguinte ("..., de conjuntos").
  const bareVerbClause = outside.every(
    (word, i) =>
      NEGATION_FILLERS.has(word) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word) ||
      stemAt(word, OBTAIN_STEMS) ||
      stemAt(word, PRACTICE_STEMS) ||
      /^\d{1,3}$/.test(word) ||
      spelledNumberAt(outside, i) != null ||
      [
        "bora",
        "vamos",
        "favor",
        "so",
        "apenas",
        "duzia",
        "duzias",
        "meia",
        "delas",
        "deles",
        "e",
      ].includes(word),
  );
  const explicitObtain =
    obtain.any &&
    (noun ||
      indefinite ||
      quantity ||
      statusAnchor ||
      verbObjectIsAnchorOrSlice(words, obtain.verbIndices, taxonomy) ||
      (bareVerbClause && globalAnchorOrSlice));
  const explicitDesirePractice =
    (desireIndices.length > 0 &&
      (noun ||
        indefinite ||
        // Desejo + prática só com objeto de questões/fatia/status:
        // "quero refazer as que errei" sim, "quero revisar teoria" não.
        (practice &&
          verbObjectIsAnchorOrSlice(words, practiceIndices, taxonomy)) ||
        quantity ||
        statusAnchor ||
        verbObjectIsAnchorOrSlice(words, desireIndices, taxonomy) ||
        (bareVerbClause && globalAnchorOrSlice))) ||
    boraVamos ||
    (practice &&
      (noun ||
        indefinite ||
        statusAnchor ||
        verbObjectIsAnchorOrSlice(words, practiceIndices, taxonomy) ||
        (bareVerbClause && globalAnchorOrSlice))) ||
    (words.includes("fazer") && (noun || indefinite || statusAnchor));
  // "prefiro 7 de estatística" escolhe o treino; preferência sem
  // quantidade/âncora ("prefiro português a matemática") é opinião, e o
  // objeto logo depois do verbo decide ("prefiro teoria a questões de
  // português" prefere a teoria, não treina português).
  const preferenceObject = preferenceIndices.some((verbIndex) => {
    let i = verbIndex + 1;
    while (i < words.length && NEGATION_FILLERS.has(words[i])) i++;
    const word = words[i];
    return (
      Boolean(word) &&
      (/^\d{1,3}$/.test(word) ||
        spelledNumberAt(words, i) != null ||
        QUESTION_NOUNS.includes(word) ||
        STATUS_WORDS.includes(word) ||
        INDEFINITE_QUANTITY_WORDS.includes(word) ||
        ["delas", "deles"].includes(word))
    );
  });
  const explicitPreference =
    preferenceObject &&
    (quantity ||
      indefinite ||
      statusAnchor ||
      (noun && slice) ||
      (bareVerbClause && globalAnchorOrSlice));
  if (explicitObtain || explicitDesirePractice || explicitPreference) {
    if (!isInfoDiscounted(clause, obtain.imperative, obtain.any)) return true;
    // Pseudo-cleft negado na mesma oração do pedido ("o que eu não
    // quero ver é redes manda sintaxe"): o "o que" inicial não é
    // pergunta informativa quando fora do span sobra imperativo de
    // obtenção com âncora/fatia própria.
    return (
      exclusionSpans.some((span) => span.cleft) &&
      obtain.imperative &&
      anchorOrSlice
    );
  }
  const telegraphic =
    (noun && slice) ||
    (indefinite && slice) ||
    (quantity && slice) ||
    (noun && quantity) ||
    (statusAnchor && slice) ||
    (noun && statusAnchor) ||
    (statusAnchor && words.length <= 3) ||
    // "5 delas" / "cinco delas aí": quantidade com pronome é o pedido.
    (quantity && words.some((word) => ["delas", "deles"].includes(word))) ||
    // "sem teoria, só questões": fragmento com só/apenas é pedido.
    (noun && words.some((word) => ["so", "apenas"].includes(word)));
  if (!telegraphic) return false;
  if (clause.terminator === "?") return false;
  const [first, second] = words;
  if (
    STRONG_INTERROGATIVES.includes(first) ||
    QUANT_INTERROGATIVES.includes(first) ||
    (first === "por" && second === "que") ||
    (first === "o" && second === "que")
  ) {
    return false;
  }
  if (words.some((word) => STATEMENT_WORDS.includes(word))) return false;
  // Relato afirmado não é telegráfico ("errei 5 de português ontem",
  // "favoritei as erradas de redes ontem", "20 de redes ontem"); relativa
  // de status é especificação do pedido ("questões que eu errei de
  // redes", "questões respondidas de redes").
  if (
    pastReportVerbIndices(words).length > 0 ||
    hasPastTimeMarker(words) ||
    hasStem(words, EXPLAIN_STEMS)
  ) {
    return false;
  }
  // Percepção + relativa de experiência é conversa, não fragmento de
  // pedido: "vamos ver as questões que eu errei" (sem verbo de pedido
  // governando a âncora; "questões que eu errei de redes" é pedido).
  if (
    relativeExperience(words, PAST_REPORT_VERBS) &&
    words.some((word) => ["ver", "olhar", "vendo", "olhando"].includes(word)) &&
    !words.some(
      (word) =>
        stemAt(word, OBTAIN_STEMS) ||
        DESIRE_WORDS.includes(word) ||
        stemAt(word, PRACTICE_STEMS),
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Fatia especificada com de/da/do que a taxonomia real não conhece
 * ("manda 10 de astrofísica", "questões de crase" com crase fora da base):
 * o pedido nomeou uma fatia que não existe aqui, então não vira treino
 * genérico silencioso — volta para a conversa. Cabeças genéricas
 * (de hoje, da prova, de revisão, de novo), formato, status, ano e fatia
 * conhecida (inclusive assunto composto, "de banco de dados") passam.
 */
function hasUnknownSlicePhrase(
  words: string[],
  taxonomy: BankTaxonomy,
): boolean {
  const GENERIC_HEADS = [
    "hoje",
    "ontem",
    "amanha",
    "agora",
    "revisao",
    "treino",
    "prova",
    "base",
    "concurso",
    "cada",
    "novo",
    "nova",
    "novas",
    "manha",
    "tarde",
    "noite",
    "verdade",
    "graca",
    "volta",
    "frente",
    "tras",
    "cima",
    "baixo",
    "dentro",
    "fora",
    "longe",
    "perto",
    "vez",
    "jeito",
    "forma",
    "modo",
    "geral",
    "mim",
    "voce",
    "ele",
    "ela",
    "nos",
    "voces",
    "isso",
    "disilo",
    // Dimensão nomeada sem fatia específica: "de qualquer banca menos
    // cebraspe", "de outra disciplina", "da banca cebraspe" — a fatia é
    // a que vem depois (ou a excluída), não a palavra da dimensão.
    "qualquer",
    "quaisquer",
    "outra",
    "outro",
    "outras",
    "outros",
    "banca",
    "disciplina",
    "assunto",
    "materia",
  ];
  // "De" interno de fatia composta conhecida ("é banco de dados que eu
  // quero") não abre fatia nova: quem cobre a posição é a menção da
  // frase inteira.
  const coveredMentions = sliceMentionsIn(words, taxonomy, 0);
  for (let i = 0; i < words.length; i++) {
    if (!["de", "da", "do"].includes(words[i])) continue;
    if (coveredMentions.some((mention) => mention.pos < i && i < mention.end)) {
      continue;
    }
    // Fatia excluída desconhecida não bloqueia o pedido da outra:
    // "manda português nada de astrofísica" treina português. O marcador
    // pode estar a algumas palavras ("pula a parte de astrofísica",
    // "sem ser da astrofísica", "que não seja da astrofísica"), inclusive
    // o de substituição ("manda conjuntos em vez de astrofísica",
    // "prefiro conjuntos no lugar de astrofísica").
    if (
      words
        .slice(Math.max(0, i - 4), i)
        .some((word) =>
          [
            "nada",
            "sem",
            "menos",
            "nem",
            "exceto",
            "fora",
            "nao",
            "vez",
            "inves",
            "lugar",
            ...EXCLUSION_VERBS,
            ...LEAVE_OUT_VERBS,
            ...SUBSTITUTION_VERBS,
          ].includes(word),
        )
    ) {
      continue;
    }
    const head = words[i + 1];
    if (!head) continue;
    if (
      // Abreviação de uma letra ("de d.adm", "de d.const"): a fatia é
      // reconhecida pelo apelido no texto inteiro, não pela cabeça solta.
      head.length === 1 ||
      GENERIC_HEADS.includes(head) ||
      QUESTION_NOUNS.includes(head) ||
      STATUS_WORDS.includes(head) ||
      // "uma dúzia de não respondidas de redes": depois do "de" vem
      // frase de status, não fatia desconhecida.
      matchStatusAt(words, i + 1) != null ||
      INDEFINITE_QUANTITY_WORDS.includes(head) ||
      ["certo", "multipla"].includes(head) ||
      /^\d+$/.test(head) ||
      spelledNumberAt(words, i + 1) ||
      stemAt(head, PRACTICE_STEMS) ||
      stemAt(head, OBTAIN_STEMS)
    ) {
      continue;
    }
    // Fatia conhecida começando aqui, do nome mais longo ao mais curto;
    // consome o nome inteiro para o "de" interno de assunto composto
    // ("banco de dados") não ser lido como fatia nova desconhecida. O
    // casamento é do nome exato (ou variante/apelido), não "alguma fatia
    // dentro da frase": "de português de astrofísica" não pode consumir
    // a frase inteira só porque português é conhecido.
    const exactSlicePhrase = (phrase: string[]): boolean => {
      const joined = phrase.join(" ");
      const names = [
        ...taxonomy.disciplinas,
        ...taxonomy.assuntos,
        ...taxonomy.bancas,
      ];
      for (const name of names) {
        // Nome inteiro e variantes por barra/parênteses
        // ("concordância/regência/crase" casa "crase", "dados/BI" casa
        // "BI"); palavra solta de nome composto ("lógico") não é fatia.
        if (
          sliceNameVariants(name).some((phrase) => phrase.join(" ") === joined)
        ) {
          return true;
        }
      }
      for (const aliases of [DISCIPLINA_ALIASES, BANCA_ALIASES]) {
        for (const aliasList of Object.values(aliases)) {
          if (aliasList.includes(joined)) return true;
        }
      }
      // Apelido canônico de assunto é fatia conhecida na frase inteira
      // ("de interpretação de texto", "de gramática"), não fatia
      // desconhecida que bloqueia o pedido.
      if (
        assuntoAliasPhrases(taxonomy).some(
          ({ phrase }) => phrase.join(" ") === joined,
        )
      ) {
        return true;
      }
      return false;
    };
    let consumed = 0;
    for (let len = Math.min(4, words.length - i - 1); len >= 1; len--) {
      if (exactSlicePhrase(words.slice(i + 1, i + 1 + len))) {
        consumed = len;
        break;
      }
    }
    if (consumed > 0) {
      i += consumed;
      continue;
    }
    return true;
  }
  return false;
}

interface ListFragmentParse {
  mentions: ExclusionSpan["mentions"];
  statuses: StatusMention[];
  anos: ExclusionSpan["anos"];
  simuladoPos?: number;
  hasTarget: boolean;
}

/**
 * Fragmento só de itens de lista (fatia/status/ano + conectores, com
 * substantivo de questões como cabeça do item: "questões de
 * interpretação"), sem verbo de pedido/quantidade/afirmação. Item
 * desconhecido ("astrofísica") é pulado sem inventar fatia; quem decide
 * a polaridade é o contexto (exclusão antes ou negação depois).
 */
function parseListFragment(
  words: string[],
  offset: number,
  taxonomy: BankTaxonomy,
): ListFragmentParse | null {
  if (words.length === 0) return null;
  // Quantidade no fragmento é pedido ("5 de redes, segurança eu não
  // quero"), não item de lista; ano (20xx) continua item.
  if (
    words.some(
      (word, i) =>
        (/^\d{1,3}$/.test(word) && Number(word) > 0) ||
        (spelledNumberAt(words, i)?.value ?? 0) > 1,
    )
  ) {
    return null;
  }
  const mentions: ExclusionSpan["mentions"] = [];
  const statuses: StatusMention[] = [];
  const anos: ExclusionSpan["anos"] = [];
  let simuladoPos: number | undefined;
  let pos = 0;
  while (pos < words.length) {
    const word = words[pos];
    if (["e", "nem", "tambem", "hoje", "agora", "ai"].includes(word)) {
      pos++;
      continue;
    }
    if (["fora", "disso", "disto", "dai"].includes(word)) {
      pos++;
      continue;
    }
    if (
      (word === "de" && ["fora", "lado"].includes(words[pos + 1])) ||
      (["da", "na", "dessa", "desta"].includes(word) &&
        words[pos + 1] === "lista") ||
      (["pra", "para"].includes(word) &&
        ["depois", "la", "amanha"].includes(words[pos + 1]))
    ) {
      pos += 2;
      continue;
    }
    // Verbo de pedido/desejo/prática no início do fragmento é oração
    // de pedido ("manda redes, segurança, nuvem eu não quero"), não
    // item da lista — mesmo que o alvo de exclusão pule esse verbo.
    if (
      stemAt(word, OBTAIN_STEMS) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word) ||
      EXCLUSION_VERBS.includes(word) ||
      INCLUSION_VERBS.includes(word) ||
      [
        "nao",
        "sem",
        "nada",
        "menos",
        "dispenso",
        "cancela",
        "esquece",
        "chega",
        "para",
        "pra",
      ].includes(word)
    ) {
      return null;
    }
    const target = matchExclusionTarget(words, pos, taxonomy, offset + pos);
    if (target) {
      mentions.push(...target.mentions);
      statuses.push(...target.statuses);
      anos.push(...target.anos);
      if (target.simuladoIndex != null) {
        simuladoPos = Math.max(
          simuladoPos ?? -1,
          offset + target.simuladoIndex,
        );
      }
      pos = target.end;
      continue;
    }
    const spelled = spelledNumberAt(words, pos);
    if (
      stemAt(word, OBTAIN_STEMS) ||
      stemAt(word, PRACTICE_STEMS) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word) ||
      EXCLUSION_VERBS.includes(word) ||
      INCLUSION_VERBS.includes(word) ||
      STATEMENT_WORDS.includes(word) ||
      STRONG_INTERROGATIVES.includes(word) ||
      QUANT_INTERROGATIVES.includes(word) ||
      INDEFINITE_QUANTITY_WORDS.includes(word) ||
      [
        "nao",
        "sem",
        "nada",
        "menos",
        "dispenso",
        "cancela",
        "esquece",
        "chega",
        "para",
        "pra",
        "delas",
        "deles",
        "duzia",
        "duzias",
        "amanha",
        "depois",
        "ontem",
      ].includes(word) ||
      (/^\d{1,3}$/.test(word) && Number(word) > 0) ||
      (spelled != null && spelled.value > 1)
    ) {
      return null;
    }
    // Item desconhecido da lista: pula a palavra, sem inventar fatia.
    pos++;
  }
  return {
    mentions,
    statuses,
    anos,
    simuladoPos,
    hasTarget:
      mentions.length > 0 ||
      statuses.length > 0 ||
      anos.length > 0 ||
      simuladoPos != null,
  };
}

/** Cauda de negação/recusa fechando a oração, consumindo até o fim. */
function matchNegationTail(words: string[]): boolean {
  let i = 0;
  const suffix = (): boolean => {
    while (i < words.length) {
      if (
        [
          "hoje",
          "agora",
          "ai",
          "obrigado",
          "obrigada",
          "valeu",
          "nao",
          "sequer",
          "mesmo",
        ].includes(words[i])
      ) {
        i++;
        continue;
      }
      if (words[i] === "por" && words[i + 1] === "enquanto") {
        i += 2;
        continue;
      }
      break;
    }
    return i === words.length;
  };
  if (words[i] === "eu") i++;
  while (words[i] === "mesmo") i++;
  const word = words[i];
  // Complemento da cauda: percepção/prática/saber são a mesma classe
  // ("redes eu não quero nem saber", "redes eu menos vou estudar").
  const tailComplement = [
    "querer",
    "fazer",
    "treinar",
    "resolver",
    "praticar",
    "revisar",
    "refazer",
    "estudar",
    "saber",
    "ouvir",
    "falar",
    "pensar",
    ...ACCEPT_VERBS,
    ...SEE_VERBS,
  ];
  if (["nao", "nunca", "jamais"].includes(word)) {
    i++;
    while (["mais", "mesmo"].includes(words[i])) i++;
    if (APPEARANCE_VERBS.includes(words[i])) {
      // Cauda de aparecimento negado fechando a lista: "interpretação,
      // vocabulário e pontuação não entram" / "redes, segurança, nunca
      // mais entra" — a negação governa os fragmentos anteriores.
      i++;
    } else if (
      [
        "vai",
        "vao",
        "pode",
        "podem",
        "deve",
        "devem",
        "precisa",
        "precisam",
      ].includes(words[i]) &&
      APPEARANCE_VERBS.includes(words[i + 1])
    ) {
      i += 2;
    } else if (
      [
        "quero",
        "queria",
        "preciso",
        "gostaria",
        "precisa",
        "vou",
        "pretendo",
        "faria",
        "farei",
        "quereria",
        ...ACCEPT_VERBS,
        ...SEE_VERBS,
      ].includes(words[i])
    ) {
      i++;
      while (["mais", "mesmo", "nem"].includes(words[i])) i++;
      // "não quero ver/aceitar/saber" fechando a lista, sem alvo
      // depois: o alvo é a lista que veio antes.
      if (tailComplement.includes(words[i])) i++;
      if (words[i] === "que") {
        // "não aceito que venha" / "não quero que apareça" fechando a
        // lista: o sujeito do aparecimento é a lista anterior.
        if (APPEARANCE_VERBS.includes(words[i + 1])) i += 2;
      }
    } else if (["to", "estou"].includes(words[i])) {
      i++;
      if (words[i] === "a") i++;
      if (words[i] !== "fim" && words[i] !== "afim") return false;
      i++;
    } else if (words[i] === "afim") {
      i++;
    }
    if (NONE_WORDS.includes(words[i])) i++;
    // "eu não quero nenhuma questãozinha sequer" fechando a lista.
    while (
      ["outra", "outro", "mais", "sequer"].includes(words[i]) ||
      QUESTION_NOUNS.includes(words[i])
    ) {
      i++;
    }
    return suffix();
  }
  if (
    [
      "dispenso",
      "descarto",
      "evito",
      "pulo",
      "tiro",
      "excluo",
      "ignoro",
      "removo",
      "corto",
      "desconsidero",
      "cancelo",
      "chega",
    ].includes(word)
  ) {
    i++;
    return suffix();
  }
  if (NONE_WORDS.includes(word)) {
    i++;
    if (words[i] === "eu") i++;
    if (["quero", "queria"].includes(words[i])) i++;
    // "nenhuma questão sequer" / "nenhuma perguntinha" fechando a lista.
    while (
      ["outra", "outro", "mais", "sequer"].includes(words[i]) ||
      QUESTION_NOUNS.includes(words[i])
    ) {
      i++;
    }
    return suffix();
  }
  if (["fora", "nada"].includes(word)) {
    i++;
    return suffix();
  }
  if (word === "de" && ["fora", "lado"].includes(words[i + 1])) {
    i += 2;
    return suffix();
  }
  if (
    word === "nem" &&
    (words[i + 1] === "pensar" ||
      (words[i + 1] === "a" && words[i + 2] === "pau"))
  ) {
    i += words[i + 1] === "a" ? 3 : 2;
    return suffix();
  }
  // Cauda com "nem"/superlativo governando o desejo: "redes eu nem
  // quero saber/ver", "redes, nem quero saber", "estudar redes eu
  // menos quero", "redes eu menos vou estudar/faria", "simulado eu
  // menos quero" — a lista antes da cauda é o alvo recusado.
  if (word === "nem" || word === "menos") {
    i++;
    while (words[i] === "mesmo") i++;
    if (
      [
        "quero",
        "queria",
        "quereria",
        "preciso",
        "gostaria",
        "vou",
        "pretendo",
        "faria",
        "farei",
      ].includes(words[i])
    ) {
      i++;
      while (["mais", "mesmo", "nem"].includes(words[i])) i++;
      if (tailComplement.includes(words[i])) i++;
      return suffix();
    }
    if (word === "nem" && tailComplement.includes(words[i])) {
      i++;
      return suffix();
    }
    return false;
  }
  return false;
}

/**
 * Oração de lista com negação pós-posta: itens + cauda ("vocabulário e
 * pontuação eu não quero", "vocabulário e pontuação não") ou cauda pura
 * depois dos fragmentos ("interpretação, vocabulário, pontuação, eu
 * não quero"). A negação governa a lista inteira, inclusive o primeiro
 * item, que mora na oração anterior.
 */
function parsePostposedNegationTail(
  words: string[],
  offset: number,
  taxonomy: BankTaxonomy,
): { items: ListFragmentParse | null; pure: boolean } | null {
  for (let t = 0; t < words.length; t++) {
    if (!matchNegationTail(words.slice(t))) continue;
    if (t === 0) return { items: null, pure: true };
    const items = parseListFragment(words.slice(0, t), offset, taxonomy);
    if (items) return { items, pure: false };
  }
  return null;
}

/**
 * Oração de explicação: o objeto é entender, não treinar a fatia
 * explicada ("explica redes, manda 8 de nuvem" treina só nuvem).
 * Desejo de explicação idem ("quero entender redes, manda nuvem");
 * desejo com âncora de questões antes do verbo de explicação é pedido
 * ("quero questões de redes e entender sintaxe" treina redes).
 */
function isExplainClause(words: string[]): boolean {
  const explainIndex = words.findIndex((word) => stemAt(word, EXPLAIN_STEMS));
  if (explainIndex < 0) return false;
  if (
    ["explica", "explicar", "explicacao", "significa", "duvida"].some((stem) =>
      words.some((word) => stemAt(word, [stem])),
    )
  ) {
    return !words.some((word) => OBTAIN_IMPERATIVES.includes(word));
  }
  const anchorBefore = words
    .slice(0, explainIndex)
    .some(
      (word) =>
        QUESTION_NOUNS.includes(word) ||
        STATUS_WORDS.includes(word) ||
        /^\d{1,3}$/.test(word),
    );
  return !anchorBefore;
}

/**
 * Oração de relato afirmado: verbo principal de passado/experiência,
 * fragmento temporal com objeto ("ontem redes", "20 de redes ontem") ou
 * gerúndio/particípio solto ("estudando redes, manda nuvem"). Relativa
 * de status não é relato ("questões que eu errei de redes" especifica o
 * pedido), e pedido explícito na mesma oração já foi segmentado.
 */
function isPastReportClause(words: string[], taxonomy: BankTaxonomy): boolean {
  if (pastReportVerbIndices(words).length > 0) return true;
  const requestVerb = words.some(
    (word) =>
      OBTAIN_IMPERATIVES.includes(word) ||
      DESIRE_WORDS.includes(word) ||
      PREFERENCE_WORDS.includes(word) ||
      ["bora", "vamos"].includes(word) ||
      stemAt(word, PRACTICE_STEMS),
  );
  if (requestVerb) return false;
  const firstContent = words.find(
    (word) => !["eu", "ja", "tambem", "ontem", "anteontem"].includes(word),
  );
  if (firstContent && PAST_REPORT_FORMS.includes(firstContent)) return true;
  // Particípio depois da fatia afirma o feito: "redes feito/concluído,
  // manda nuvem". Depois de substantivo é status especificado do
  // pedido ("item marcado de redes" continua favoritas).
  if (
    words.some(
      (word, i) =>
        PAST_REPORT_FORMS.includes(word) &&
        i > 0 &&
        !QUESTION_NOUNS.includes(words[i - 1]) &&
        !STATUS_WORDS.includes(words[i - 1]) &&
        !["de", "da", "do", "as", "os", "a", "o", "um", "uma"].includes(
          words[i - 1],
        ),
    ) &&
    clauseHasSlice(words, taxonomy)
  ) {
    return true;
  }
  if (!hasPastTimeMarker(words)) return false;
  const temporalOnly = words.every((word) =>
    [
      "ontem",
      "anteontem",
      "semana",
      "mes",
      "passada",
      "passado",
      "ultimamente",
      "recentemente",
      "mais",
      "cedo",
      "hoje",
      "de",
      "manha",
      "eu",
    ].includes(word),
  );
  return (
    temporalOnly ||
    // Cópula/evento temporal sem objeto na oração: "ontem foram 20 de
    // redes" (o objeto pode vir no fragmento seguinte).
    words.some((word) =>
      ["foi", "foram", "era", "eram", "rolou", "teve", "houve"].includes(word),
    ) ||
    clauseHasSlice(words, taxonomy) ||
    words.some(
      (word) =>
        QUESTION_NOUNS.includes(word) ||
        STATUS_WORDS.includes(word) ||
        /^\d{1,3}$/.test(word) ||
        SIMULADO_WORDS.includes(word),
    )
  );
}

/** Escopo ignorado para a ação: relato, explicação ou estado/opinião. */
function isIgnoredScopeClause(
  words: string[],
  taxonomy: BankTaxonomy,
): boolean {
  return (
    isPastReportClause(words, taxonomy) ||
    isExplainClause(words) ||
    isStateAssertionSegment(words)
  );
}

/**
 * Fragmento só de itens (fatia/status/ano/quantidade + conectores), sem
 * verbo: depois de um relato e antes do pedido, é continuação da lista
 * do relato ("ontem estudei redes, segurança, manda 8 de nuvem";
 * "ontem fiz 20 de redes, 10 de segurança, manda 8 de nuvem"), não
 * especificação do pedido.
 */
function isReportListFragment(
  words: string[],
  taxonomy: BankTaxonomy,
): boolean {
  // "quando cai/vejo probabilidade" é fragmento temporal: cai/vejo
  // são o verbo da subordinada, não afirmação/relato soltos.
  const temporalFragment = ["quando", "se"].includes(words[0]);
  if (
    words.some(
      (word) =>
        OBTAIN_IMPERATIVES.includes(word) ||
        DESIRE_WORDS.includes(word) ||
        PREFERENCE_WORDS.includes(word) ||
        ["bora", "vamos"].includes(word) ||
        stemAt(word, PRACTICE_STEMS) ||
        stemAt(word, EXPLAIN_STEMS) ||
        (STATEMENT_WORDS.includes(word) &&
          !(temporalFragment && ["cai", "caem"].includes(word))) ||
        (STRONG_INTERROGATIVES.includes(word) &&
          !(temporalFragment && word === "quando")) ||
        (QUANT_INTERROGATIVES.includes(word) && !temporalFragment),
    ) ||
    (!temporalFragment && pastReportVerbIndices(words).length > 0)
  ) {
    return false;
  }
  const covered = new Set<number>();
  for (const mention of sliceMentionsIn(words, taxonomy, 0)) {
    for (let i = mention.pos; i < mention.end; i++) covered.add(i);
  }
  for (const mention of statusMentionsIn(words, 0)) {
    for (let i = mention.pos; i < mention.end; i++) covered.add(i);
  }
  let hasTarget = covered.size > 0;
  words.forEach((word, i) => {
    if (/^20\d{2}$/.test(word)) {
      covered.add(i);
      hasTarget = true;
    }
    if (/^\d{1,3}$/.test(word) || spelledNumberAt(words, i)) {
      covered.add(i);
      if (hasQuantityPhrase(words, taxonomy)) hasTarget = true;
    }
    if (SIMULADO_WORDS.includes(word)) hasTarget = true;
  });
  if (!hasTarget) return false;
  const allowed = new Set([
    "e",
    "nem",
    "tambem",
    "de",
    "da",
    "do",
    "das",
    "dos",
    "em",
    "na",
    "no",
    "as",
    "os",
    "a",
    "o",
    "um",
    "uma",
    "ai",
    "hoje",
    "agora",
    "so",
    "apenas",
    "certo",
    "ou",
    "errado",
    "multipla",
    "escolha",
    "ontem",
    "anteontem",
    "semana",
    "mes",
    "passada",
    "passado",
    // Subordinada temporal topicalizada/continuação do estado:
    // "quando aparece probabilidade, me bate um tédio, manda
    // aritmética" e "sou fraco em redes, quando aparece
    // probabilidade, manda aritmética" — o fragmento é o sujeito/
    // circunstância do estado, não especificação do pedido.
    "quando",
    "se",
    "eu",
    "me",
    "aparece",
    "aparecem",
    "apareceu",
    // Imperfeito do mesmo verbo da subordinada: "eu evitava quando
    // aparecia redes", "se caía redes eu me perdia".
    "aparecia",
    "apareciam",
    "cai",
    "caem",
    "caiu",
    "caia",
    "caiam",
    "vejo",
    "via",
    "olho",
    "olhava",
    "surge",
    "surgem",
    "surgia",
    "surgiam",
    "chega",
    "chegam",
    "chegava",
    "chegavam",
    "entra",
    "entram",
    "entrava",
    "entravam",
    "encontro",
    "encontrava",
    "encaro",
    "encarava",
    "vem",
    "veio",
    "vinha",
    "vinham",
    ...QUESTION_NOUNS,
    ...STATUS_WORDS,
    ...INDEFINITE_QUANTITY_WORDS,
    ...SIMULADO_WORDS,
    "duzia",
    "duzias",
    "meia",
    "delas",
    "deles",
  ]);
  return words.every((word, i) => covered.has(i) || allowed.has(word));
}

/**
 * Pedido no chat ("me manda questões de X", "quero umas de TI da fgv",
 * "umas de português aí") → ação preparada da base, zero LLM. A extração
 * do filtro é a da base (`extractBankFilterFromText`) sobre a taxonomia
 * real, completada pelos apelidos de vocabulário; a intenção é decidida
 * por oração, para relato/explicação/negação/pergunta informativa não
 * virarem treino. Negação só bloqueia se nenhuma oração de pedido positivo
 * vier depois dela; cancelamento depois do pedido bloqueia. Sem pedido
 * positivo, `null` e a conversa segue normal.
 */
export function parseMentorQuestionRequest(
  text: string,
  taxonomy?: Partial<BankTaxonomy> | null,
): MentorBankPreparedAction | null {
  const normalized = normalizeBankText(text ?? "");
  if (!normalized) return null;
  const effectiveTaxonomy = mentorBankTaxonomy(taxonomy);
  const clauses = splitReportRequestSegments(
    splitRequestClauses(normalized),
    effectiveTaxonomy,
  );
  const words = clauses.flatMap((clause) => clause.words);
  // Orações de relato afirmado/explicação/estado: a fatia, quantidade,
  // status, ano, banca, formato e modo delas não vazam para a ação do
  // pedido, em qualquer ordem ("errei 5 de português ontem, manda 8 de
  // nuvem", "manda 8 de nuvem, ontem errei 5 de português" e "sou
  // fraco em redes, manda 6 de nuvem" treinam só nuvem; pedido
  // genérico depois do estado também não herda a fatia dele, igual ao
  // relato). Também não são exclusão: relato/estado depois do pedido
  // não cancela a fatia pedida ("manda 8 de redes, ontem fiz redes" e
  // "manda 6 de probabilidade, sou fraco em probabilidade" treinam a
  // fatia pedida).
  const ignoredScopeClauses = new Set<number>(
    clauses
      .map((clause, i) =>
        isIgnoredScopeClause(clause.words, effectiveTaxonomy) ? i : -1,
      )
      .filter((i) => i >= 0),
  );
  // Tópico topicalizado antes do estado sem fatia própria é o sujeito
  // dele, não especificação do pedido: "redes, é meu ponto forte,
  // manda 6 de nuvem", "probabilidade, minha maior dificuldade, manda
  // 6 de estatística", "em redes, eu vou bem, manda 6 de nuvem". Em
  // cadeia ("redes, segurança, é meu ponto forte, manda nuvem"). Com
  // fatia própria diferente no estado, o fragmento anterior continua
  // podendo ser especificação do pedido e não é puxado.
  for (let i = 1; i < clauses.length; i++) {
    const anaphoric = isAnaphoricStatePredicate(clauses[i].words);
    if (
      (!ignoredScopeClauses.has(i) ||
        !isStateAssertionSegment(clauses[i].words)) &&
      !anaphoric
    ) {
      continue;
    }
    const chain: number[] = [];
    for (let j = i - 1; j >= 0; j--) {
      if (
        ignoredScopeClauses.has(j) ||
        !isReportListFragment(clauses[j].words, effectiveTaxonomy)
      ) {
        break;
      }
      chain.push(j);
    }
    if (chain.length === 0) continue;
    const fragmentMentions = chain.flatMap((j) =>
      sliceMentionsIn(clauses[j].words, effectiveTaxonomy, 0),
    );
    const stateMentions = sliceMentionsIn(
      clauses[i].words,
      effectiveTaxonomy,
      0,
    );
    // "redes, eu confundia com segurança, manda nuvem": a menção do
    // estado é o segundo argumento do confundir e o fragmento é o
    // primeiro — a fatia diferente não desliga o tópico.
    const confuseWithTopic =
      anaphoric &&
      clauses[i].words.some((word) => STATE_CONFUSE_VERBS.includes(word)) &&
      clauses[i].words.includes("com");
    // "redes, melhor que segurança, manda nuvem": idem no comparativo
    // sem lado esquerdo — a menção do estado é o lado direito e o
    // fragmento é o esquerdo.
    const comparativeWithTopic =
      anaphoric &&
      clauses[i].words.some((word) => ["melhor", "pior"].includes(word)) &&
      clauses[i].words.includes("que");
    if (
      confuseWithTopic ||
      comparativeWithTopic ||
      stateMentions.every((mention) =>
        fragmentMentions.some(
          (fragment) =>
            fragment.key === mention.key &&
            normalizeBankText(fragment.value) ===
              normalizeBankText(mention.value),
        ),
      )
    ) {
      for (const j of chain) ignoredScopeClauses.add(j);
      // Predicado anafórico ("eu vou bem", "eu domino", "o problema")
      // só é estado com o tópico anterior; ligado a ele, ignora junto.
      if (anaphoric) ignoredScopeClauses.add(i);
    }
  }
  const clauseOffsets: number[] = [];
  clauses.reduce((offset, clause) => {
    clauseOffsets.push(offset);
    return offset + clause.words.length;
  }, 0);
  const spansByClause = clauses.map((clause, i) =>
    findExclusionSpans(clause.words, effectiveTaxonomy, clauseOffsets[i]),
  );

  // Lista com vírgulas sob a mesma exclusão: em "pula redes, segurança e
  // nuvem, manda 8 de banco de dados" a oração do meio é fragmento só de
  // alvo (fatia/status/ano + conectores) logo depois de uma exclusão que
  // fecha a oração anterior — herda a exclusão, em cadeia ("pula redes,
  // segurança, nuvem, manda..."). Fragmento com substantivo/verbo de
  // pedido é pedido novo ("pula redes, questões de nuvem, manda 8"), e a
  // afirmada do contraste nunca herda ("não é matemática, é estatística").
  const inheritedExclusionClauses = new Set<number>();
  for (let i = 1; i < clauses.length; i++) {
    if (ignoredScopeClauses.has(i)) continue;
    const previousSpans = spansByClause[i - 1];
    if (previousSpans.length === 0) continue;
    const lastSpan = previousSpans.reduce((a, b) => (b.end > a.end ? b : a));
    if (lastSpan.contrastive) continue;
    // Fragmento depois de substituição é a substituta quando ela
    // ainda não foi especificada ("em vez de funções, conjuntos,
    // manda 7", "manda 7 em vez de funções, de conjuntos"). Quando o
    // pedido já especifica a substituta em outra oração (ou na mesma,
    // pós-posto), o fragmento é continuação da lista substituída,
    // com a preposição repetida ou não: "em vez de redes, segurança
    // e de banco de dados, manda 6 de nuvem", "em vez de redes, de
    // segurança, de banco de dados, manda 6 de nuvem", "manda 6 de
    // nuvem em vez de redes, de segurança e de banco de dados"
    // excluem a lista inteira e treinam só nuvem.
    let substitutionList = false;
    if (lastSpan.substitution) {
      const requestSpecifiesSubstitute = clauses.some((clause, j) => {
        if (j === i || ignoredScopeClauses.has(j)) return false;
        const outside = wordsOutsideSpans(clause.words, spansByClause[j]);
        const hasRequestVerb = outside.some(
          (word) =>
            OBTAIN_IMPERATIVES.includes(word) ||
            DESIRE_WORDS.includes(word) ||
            PREFERENCE_WORDS.includes(word) ||
            ["bora", "vamos"].includes(word) ||
            stemAt(word, PRACTICE_STEMS),
        );
        if (!hasRequestVerb) return false;
        return (
          sliceMentionsIn(clause.words, effectiveTaxonomy, 0, spansByClause[j])
            .length > 0 ||
          statusMentionsIn(
            clause.words,
            0,
            spansByClause[j].map((span) => ({
              start: span.start,
              end: span.end,
            })),
          ).length > 0
        );
      });
      if (!requestSpecifiesSubstitute) continue;
      substitutionList = true;
    }
    const trailing = clauses[i - 1].words.slice(lastSpan.end);
    if (
      !trailing.every((word) =>
        ["hoje", "agora", "ai", "tambem", "por", "enquanto"].includes(word),
      )
    ) {
      continue;
    }
    const clauseWords = clauses[i].words;
    if (
      // Fragmento com quantidade é pedido novo ("de qualquer banca
      // menos cebraspe, 10 de português aí"), não item da lista.
      hasQuantityPhrase(clauseWords, effectiveTaxonomy) ||
      clauseWords.some(
        (word) =>
          (QUESTION_NOUNS.includes(word) && !SIMULADO_WORDS.includes(word)) ||
          DESIRE_WORDS.includes(word) ||
          PREFERENCE_WORDS.includes(word) ||
          INDEFINITE_QUANTITY_WORDS.includes(word) ||
          INCLUSION_VERBS.includes(word) ||
          EXCLUSION_VERBS.includes(word) ||
          stemAt(word, OBTAIN_STEMS) ||
          stemAt(word, PRACTICE_STEMS) ||
          [
            "nao",
            "sem",
            "nada",
            "menos",
            "dispenso",
            "cancela",
            "esquece",
          ].includes(word),
      )
    ) {
      continue;
    }
    const mentions: ExclusionSpan["mentions"] = [];
    const statuses: StatusMention[] = [];
    const anos: ExclusionSpan["anos"] = [];
    let simuladoPos: number | undefined;
    let pos = 0;
    let isList = true;
    while (pos < clauseWords.length) {
      const word = clauseWords[pos];
      if (["e", "ou", "nem", "tambem"].includes(word)) {
        pos++;
        continue;
      }
      if (["hoje", "agora", "ai"].includes(word)) {
        pos++;
        continue;
      }
      // Fecho da exclusão no fim da lista: "deixa redes, segurança e
      // nuvem de fora" / "tira redes, segurança disso" / "tira
      // interpretação, vocabulário e pontuação daí/da lista".
      if (["fora", "disso", "disto", "dai"].includes(word)) {
        pos++;
        continue;
      }
      if (
        (word === "de" && ["fora", "lado"].includes(clauseWords[pos + 1])) ||
        (["da", "na", "dessa", "desta"].includes(word) &&
          clauseWords[pos + 1] === "lista") ||
        (["pra", "para"].includes(word) &&
          ["depois", "la", "amanha"].includes(clauseWords[pos + 1]))
      ) {
        pos += 2;
        continue;
      }
      const target = matchExclusionTarget(
        clauseWords,
        pos,
        effectiveTaxonomy,
        clauseOffsets[i] + pos,
      );
      if (!target) {
        // Item desconhecido da lista ("tira redes, astrofísica e
        // segurança daí") não bloqueia os itens conhecidos depois do
        // conector; segmento desconhecido com alvo dentro dele
        // ("teoria de nuvem") é fragmento de pedido, não item.
        let scan = pos;
        let unknownSegment = true;
        while (scan < clauseWords.length) {
          const scanned = clauseWords[scan];
          if (["e", "ou", "nem", "tambem"].includes(scanned)) break;
          if (
            matchExclusionTarget(
              clauseWords,
              scan,
              effectiveTaxonomy,
              clauseOffsets[i] + scan,
            )
          ) {
            unknownSegment = false;
            break;
          }
          scan++;
        }
        if (!unknownSegment || scan === pos) {
          isList = false;
          break;
        }
        pos = scan;
        continue;
      }
      mentions.push(...target.mentions);
      statuses.push(...target.statuses);
      anos.push(...target.anos);
      if (target.simuladoIndex != null) {
        simuladoPos = Math.max(
          simuladoPos ?? -1,
          clauseOffsets[i] + target.simuladoIndex,
        );
      }
      pos = target.end;
    }
    if (
      !isList ||
      (mentions.length === 0 &&
        statuses.length === 0 &&
        anos.length === 0 &&
        simuladoPos == null) ||
      // Fragmento de fatia com preposição é especificação do pedido,
      // não item da lista: "manda questões que não sejam de sintaxe, de
      // português" treina português. Status/ano com preposição ("das
      // erradas", "de 2021") continua item da lista excluída, e na
      // lista da substituição a preposição repetida é o item
      // ("em vez de redes, de segurança, manda 6 de nuvem").
      (!substitutionList &&
        ["de", "da", "do", "das", "dos"].includes(clauseWords[0]) &&
        mentions.length > 0 &&
        statuses.length === 0 &&
        anos.length === 0)
    ) {
      continue;
    }
    spansByClause[i].push({
      start: 0,
      end: clauseWords.length,
      contrastive: false,
      ...(substitutionList ? { substitution: true } : {}),
      mentions,
      statuses,
      anos,
      simuladoPos,
    });
    inheritedExclusionClauses.add(i);
  }

  // Fatia afirmada no contraste: "não é matemática que eu quero, é
  // estatística" / "é estatística que eu quero". A afirmada é o objeto do
  // desejo; a negada é span de exclusão. Afirmada desconhecida
  // ("é astrofísica que eu quero, manda 11") não vira treino genérico.
  const affirmedMentions: SliceMention[] = [];
  const affirmedClauses = new Set<number>();
  const affirmedDesireClauses = new Set<number>();
  let affirmedUnknown = false;
  clauses.forEach((clause, i) => {
    if (ignoredScopeClauses.has(i)) return;
    const contrastSpan = spansByClause[i].find((span) => span.contrastive);
    const contrastBefore =
      Boolean(contrastSpan) ||
      (i > 0 && spansByClause[i - 1].some((span) => span.contrastive));
    const desireHere =
      clause.words.some((word) => DESIRE_WORDS.includes(word)) ||
      (i > 0 &&
        spansByClause[i - 1].some((span) => span.contrastive) &&
        clauses[i - 1].words.some((word) => DESIRE_WORDS.includes(word)));
    const startsWithE = clause.words[0] === "e";
    // Mesma oração: "não é matemática é estatística, manda 11".
    let start = startsWithE ? 1 : -1;
    if (start < 0 && contrastSpan) {
      for (let j = contrastSpan.end; j < clause.words.length; j++) {
        if (clause.words[j] === "e") {
          start = j + 1;
          break;
        }
      }
    }
    if (start < 0) return;
    // Cleft negado não afirma o focalizado: em "é redes que eu não
    // quero ver" o desejo está sob negação e redes é o alvo excluído
    // (span cleft), não a afirmada do contraste — nem afirmada
    // desconhecida quando o focalizado não existe na base ("é
    // astrofísica que eu não quero ver, manda sintaxe" treina sintaxe).
    if (
      spansByClause[i].some(
        (span) => span.cleft && start >= span.start && start < span.end,
      )
    ) {
      return;
    }
    // Focalizado afirmado com intensificador/frase infinitiva: "é
    // mesmo redes que eu quero", "é fazer/estudar redes que eu quero"
    // afirmam redes igual a "é redes que eu quero"; "é simulado mesmo
    // que eu quero" afirma o modo (substantivo conhecido, não fatia
    // desconhecida).
    let affirmedStart = start;
    while (
      clause.words[affirmedStart] === "mesmo" ||
      (/^[a-z]{3,}(ar|er|ir)$/.test(clause.words[affirmedStart] ?? "") &&
        !matchSliceAt(clause.words, affirmedStart, effectiveTaxonomy) &&
        !stemAt(clause.words[affirmedStart] ?? "", OBTAIN_STEMS))
    ) {
      affirmedStart++;
    }
    const match = matchSliceAfterMarker(
      clause.words,
      affirmedStart,
      effectiveTaxonomy,
    );
    const rest = match
      ? clause.words.slice(match.end)
      : clause.words.slice(start);
    // Superlativo com focalizado desconhecido também não afirma:
    // "é astrofísica a última coisa que eu quero ver, manda sintaxe"
    // treina sintaxe, igual ao cleft negado conhecido.
    const lastThingAt = rest.findIndex(
      (word, j) =>
        ["ultima", "ultimo", "ultimas", "ultimos"].includes(word) &&
        [
          "coisa",
          "coisas",
          "assunto",
          "assuntos",
          "materia",
          "materias",
          "tema",
          "temas",
          "topico",
          "topicos",
          "disciplina",
          "disciplinas",
        ].includes(rest[j + 1]) &&
        (rest[j + 2] === "que" ||
          (rest[j + 2] === "mesmo" && rest[j + 3] === "que")),
    );
    if (lastThingAt >= 0) {
      let j = lastThingAt + 2;
      while (rest[j] === "mesmo") j++;
      j++; // o "que" da cabeça
      if (rest[j] === "eu") j++;
      while (rest[j] === "mesmo") j++;
      if (
        [
          "quero",
          "queria",
          "querer",
          "preciso",
          "gostaria",
          "querendo",
          "estou",
          "to",
          "estava",
          "tava",
          "ando",
          "venho",
          "menos",
          "afim",
          "vou",
          "vai",
          "pretendo",
          "pretende",
          "faria",
          "farei",
          "quereria",
          ...ACCEPT_VERBS,
        ].includes(rest[j]) ||
        (rest[j] === "a" && rest[j + 1] === "fim")
      ) {
        return;
      }
    }
    const firstQue = rest.indexOf("que");
    if (firstQue >= 0) {
      let j = firstQue + 1;
      if (rest[j] === "eu") j++;
      while (rest[j] === "mesmo") j++;
      // "é astrofísica que eu menos quero/vou fazer/faria":
      // superlativo sem negador é a mesma recusa, não afirmada
      // desconhecida.
      if (rest[j] === "menos") {
        let k = j + 1;
        while (rest[k] === "mesmo") k++;
        if (
          [
            "quero",
            "queria",
            "querer",
            "preciso",
            "gostaria",
            "querendo",
            "estou",
            "to",
            "estava",
            "tava",
            "ando",
            "venho",
            "vou",
            "vai",
            "pretendo",
            "pretende",
            "faria",
            "farei",
            "quereria",
            ...ACCEPT_VERBS,
          ].includes(rest[k])
        ) {
          return;
        }
      }
      if (NEGATOR_WORDS.includes(rest[j]) || rest[j] === "nem") {
        j++;
        while (["mais", "mesmo"].includes(rest[j])) j++;
        if (
          [
            "vou",
            "vai",
            "pretendo",
            "pretende",
            "consigo",
            "consegue",
            // Perífrase sob negação: "que eu não estou/tô/ando
            // querendo/a fim de ver" recusa igual a "não quero ver".
            "estou",
            "to",
            "estava",
            "tava",
            "ando",
            "venho",
          ].includes(rest[j])
        ) {
          j++;
          if (rest[j] === "mais") j++;
        }
        if (
          [
            "quero",
            "queria",
            "querer",
            "preciso",
            "gostaria",
            "querendo",
            "afim",
            "estudar",
            "fazer",
            "treinar",
            "praticar",
            "resolver",
            "revisar",
            "refazer",
            "saber",
            "ouvir",
            "falar",
            "pensar",
            "faria",
            "farei",
            "quereria",
            ...ACCEPT_VERBS,
            ...SEE_VERBS,
          ].includes(rest[j]) ||
          (rest[j] === "a" && rest[j + 1] === "fim")
        ) {
          return;
        }
      }
    }
    const cleftDesire =
      rest.some(
        (word, j) =>
          word === "que" &&
          rest
            .slice(j + 1, j + 5)
            .some(
              (item) =>
                DESIRE_WORDS.includes(item) ||
                ["vou", "pretendo", "faria", "farei", "quereria"].includes(
                  item,
                ),
            ),
      ) || desireHere;
    if (!contrastBefore && !cleftDesire) return;
    if (!match) {
      const head =
        clause.words[affirmedStart] === "de"
          ? clause.words[affirmedStart + 1]
          : clause.words[affirmedStart];
      if (
        head &&
        !NEGATION_FILLERS.has(head) &&
        !QUESTION_NOUNS.includes(head) &&
        !stemAt(head, OBTAIN_STEMS) &&
        !stemAt(head, PRACTICE_STEMS) &&
        !DESIRE_WORDS.includes(head) &&
        (contrastBefore || cleftDesire)
      ) {
        affirmedUnknown = true;
      }
      return;
    }
    if (!contrastBefore && !cleftDesire) return;
    affirmedClauses.add(i);
    if (desireHere || cleftDesire) affirmedDesireClauses.add(i);
    for (const mention of match.mentions) {
      affirmedMentions.push({
        ...mention,
        pos: clauseOffsets[i] + start,
        end: clauseOffsets[i] + match.end,
      });
    }
  });

  // Relato/explicação sozinhos continuam conversa ("errei ontem",
  // "explica essa questão", "vamos ver as que eu errei"): nenhuma
  // oração de pedido positivo fora desse escopo, nenhum treino. Com
  // pedido em outra oração — explícito ou telegráfico ("ontem fiz
  // redes, 8 de nuvem aí") — o pedido vale e o relato não contamina.
  const extracted = extractBankFilterFromText(text, effectiveTaxonomy);
  const filter: BankFilter = { ...(extracted?.filter ?? {}) };
  if (!filter.disciplinas?.length) {
    const disciplina = aliasMatch(normalized, DISCIPLINA_ALIASES);
    if (disciplina) filter.disciplinas = [disciplina];
  }
  if (!filter.bancas?.length) {
    const banca = aliasMatch(normalized, BANCA_ALIASES);
    if (banca) filter.bancas = [banca];
  }
  if (!filter.assuntos?.length) {
    // Apelido canônico que o extrator não conhece ("gramática" →
    // "gramática em contexto") ancora o pedido pelado/fragmento
    // ("gramática, manda 6"); a poda por escopo/exclusão abaixo tira
    // o apelido que só aparece no estado/recusa, igual às outras
    // fatias lidas do texto inteiro.
    const alias = assuntoAliasPhrases(effectiveTaxonomy)
      .filter(({ phrase }) => containsWords(normalized, phrase.join(" ")))
      .sort((a, b) => b.phrase.length - a.phrase.length)[0];
    if (alias) filter.assuntos = [alias.value];
  }
  const hasSlice = Boolean(
    filter.disciplinas?.length ||
    filter.assuntos?.length ||
    filter.bancas?.length ||
    filter.anoMin != null ||
    filter.anoMax != null ||
    filter.formatos?.length,
  );
  const globalAnchorOrSlice =
    hasSlice ||
    words.some((word) => QUESTION_NOUNS.includes(word)) ||
    hasStatusAnchor(words) ||
    hasIndefiniteAnchor(words, effectiveTaxonomy);

  // Lista com vírgulas + negação pós-posta: em "interpretação,
  // vocabulário e pontuação eu não quero, manda 9 de sintaxe" e "manda
  // 9 de sintaxe, mas interpretação, vocabulário e pontuação não" a
  // negação no fim governa a lista inteira, inclusive o primeiro item,
  // que mora na oração anterior como fragmento solto. Os fragmentos
  // imediatamente antes da cauda herdam a exclusão em cadeia; a
  // afirmada do contraste nunca herda, e fragmento que é lista do
  // pedido anterior pelado ("manda redes, segurança, nuvem eu não
  // quero" — segurança continua pedida) não é puxado.
  clauses.forEach((clause, i) => {
    if (affirmedClauses.has(i) || ignoredScopeClauses.has(i)) return;
    const tail = parsePostposedNegationTail(
      clause.words,
      clauseOffsets[i],
      effectiveTaxonomy,
    );
    if (!tail) return;
    const chain: Array<{ index: number; fragment: ListFragmentParse }> = [];
    for (let j = i - 1; j >= 0; j--) {
      if (affirmedClauses.has(j) || ignoredScopeClauses.has(j)) break;
      const fragment = parseListFragment(
        clauses[j].words,
        clauseOffsets[j],
        effectiveTaxonomy,
      );
      if (!fragment) break;
      chain.push({ index: j, fragment });
    }
    if (tail.pure && chain.length === 0) return;
    const governingIndex = i - 1 - chain.length;
    let bareGoverning = false;
    if (chain.length > 0 && governingIndex >= 0) {
      const governing = clauses[governingIndex];
      const governingWords = wordsOutsideSpans(
        governing.words,
        spansByClause[governingIndex],
      );
      const rest = governingWords.filter(
        (word) =>
          !stemAt(word, OBTAIN_STEMS) &&
          !DESIRE_WORDS.includes(word) &&
          !PREFERENCE_WORDS.includes(word) &&
          !["me", "eu", "ai", "por", "favor", "so", "apenas"].includes(word),
      );
      bareGoverning =
        isPositiveRequestClause(
          governing,
          effectiveTaxonomy,
          globalAnchorOrSlice,
        ) &&
        governingWords.some(
          (word) =>
            stemAt(word, OBTAIN_STEMS) ||
            DESIRE_WORDS.includes(word) ||
            PREFERENCE_WORDS.includes(word),
        ) &&
        !hasQuantityPhrase(governingWords, effectiveTaxonomy) &&
        !governingWords.some((word) => QUESTION_NOUNS.includes(word)) &&
        !hasIndefiniteAnchor(governingWords, effectiveTaxonomy) &&
        (parseListFragment(rest, 0, effectiveTaxonomy)?.hasTarget ?? false);
    }
    const addSpan = (index: number, parsed: ListFragmentParse | null): void => {
      const clauseWords = clauses[index].words;
      if (
        !spansByClause[index].some(
          (span) => span.start === 0 && span.end === clauseWords.length,
        )
      ) {
        spansByClause[index].push({
          start: 0,
          end: clauseWords.length,
          contrastive: false,
          mentions: parsed?.mentions ?? [],
          statuses: parsed?.statuses ?? [],
          anos: parsed?.anos ?? [],
          simuladoPos: parsed?.simuladoPos,
        });
      }
      inheritedExclusionClauses.add(index);
    };
    if (!bareGoverning) {
      for (const { index, fragment } of chain) addSpan(index, fragment);
    }
    // Cauda pura sob pedido pelado é cancelamento ("manda redes,
    // segurança, não"), não exclusão de lista: não marca nada. Oração
    // do cleft negado já tem o span do focalizado; marcá-la herdada
    // esconderia o cancelamento quando ela recusa tudo que foi pedido
    // ("manda redes, é redes que eu não quero ver").
    if (
      (!tail.pure || !bareGoverning) &&
      !spansByClause[i].some((span) => span.cleft)
    ) {
      addSpan(i, tail.items);
    }
  });

  let positiveIndices = clauses
    .map((clause, i) =>
      !inheritedExclusionClauses.has(i) &&
      !ignoredScopeClauses.has(i) &&
      isPositiveRequestClause(clause, effectiveTaxonomy, globalAnchorOrSlice)
        ? i
        : -1,
    )
    .filter((i) => i >= 0);
  // Afirmada com desejo no contraste é o próprio pedido, mesmo sem
  // "manda" depois ("não é matemática que eu quero, é estatística").
  for (const i of affirmedDesireClauses) {
    if (!ignoredScopeClauses.has(i) && !positiveIndices.includes(i)) {
      positiveIndices.push(i);
    }
  }
  positiveIndices.sort((a, b) => a - b);
  // Continuação da lista do relato: fragmento só de itens logo depois
  // do relato e antes do pedido herda o escopo do relato, em cadeia
  // ("ontem estudei redes, segurança, manda 8 de nuvem"; "ontem fiz 20
  // de redes, 10 de segurança, manda 8 de nuvem"). Fragmento com
  // quantidade só herda com pedido explícito depois — sem ele, o
  // telegráfico é o próprio pedido ("ontem fiz redes, 8 de nuvem aí").
  const explicitPositive = (i: number): boolean =>
    clauses[i].words.some(
      (word) =>
        OBTAIN_IMPERATIVES.includes(word) ||
        DESIRE_WORDS.includes(word) ||
        PREFERENCE_WORDS.includes(word) ||
        ["bora", "vamos"].includes(word) ||
        stemAt(word, PRACTICE_STEMS),
    );
  for (let i = 1; i < clauses.length; i++) {
    if (
      !ignoredScopeClauses.has(i - 1) ||
      ignoredScopeClauses.has(i) ||
      affirmedClauses.has(i) ||
      inheritedExclusionClauses.has(i) ||
      !isReportListFragment(clauses[i].words, effectiveTaxonomy)
    ) {
      continue;
    }
    const laterPositive = positiveIndices.filter((j) => j > i);
    const quantityFragment = hasQuantityPhrase(
      clauses[i].words,
      effectiveTaxonomy,
    );
    // Relato incompleto sem objeto ("ontem foram, 20 de redes",
    // "ontem, 20 de redes"): o fragmento é o objeto do relato, mesmo
    // sem pedido depois — relato solo continua conversa.
    const previousWords = clauses[i - 1].words;
    const previousHasObject =
      clauseHasSlice(previousWords, effectiveTaxonomy) ||
      previousWords.some(
        (word) =>
          QUESTION_NOUNS.includes(word) ||
          STATUS_WORDS.includes(word) ||
          /^\d{1,3}$/.test(word) ||
          SIMULADO_WORDS.includes(word),
      );
    if (laterPositive.length === 0 && previousHasObject) continue;
    if (
      quantityFragment &&
      previousHasObject &&
      !laterPositive.some(explicitPositive)
    ) {
      continue;
    }
    ignoredScopeClauses.add(i);
    positiveIndices = positiveIndices.filter((j) => j !== i);
  }
  if (positiveIndices.length === 0) return null;
  if (affirmedUnknown) return null;
  const lastPositive = positiveIndices[positiveIndices.length - 1];

  // Orações candidatas a carregar fatia/status/quantidade do pedido: as
  // positivas e fragmentos de âncora/fatia que o pedido retoma
  // ("questões que eu errei de português, manda aí", "de português,
  // manda 10"). Recusa, meta/futuro, afirmação e pergunta não vazam
  // status/fatia para o pedido positivo seguinte.
  // Pedido específico de outra fatia da mesma dimensão tópica
  // (disciplina/assunto) ou da mesma banca/formato, em oração
  // positiva/afirmada/fragmento: a preferência pelada ("prefiro
  // redes", "eu preferia redes") só especifica pedido genérico
  // ("prefiro redes, manda 6/questões", "prefiro redes a nuvem,
  // manda 7"); com pedido específico ("prefiro redes, manda 6 de
  // nuvem", "manda 6 de nuvem, prefiro redes") ela é opinião e a
  // fatia dela não entra no composto. Outra dimensão compõe
  // ("prefiro redes, manda 6 da fgv" treina redes da fgv).
  const specificMentionKeys = (exclude: number): Set<SliceKey> => {
    const keys = new Set<SliceKey>();
    for (const mention of affirmedMentions) keys.add(mention.key);
    clauses.forEach((clause, j) => {
      if (
        j === exclude ||
        ignoredScopeClauses.has(j) ||
        inheritedExclusionClauses.has(j)
      ) {
        return;
      }
      const outside = wordsOutsideSpans(clause.words, spansByClause[j]);
      const fragment =
        j <= lastPositive &&
        outside.length > 0 &&
        outside.length <= 5 &&
        !outside.some(
          (word) =>
            stemAt(word, OBTAIN_STEMS) ||
            DESIRE_WORDS.includes(word) ||
            PREFERENCE_WORDS.includes(word) ||
            stemAt(word, PRACTICE_STEMS),
        );
      if (!positiveIndices.includes(j) && !fragment) return;
      for (const mention of sliceMentionsIn(
        clause.words,
        effectiveTaxonomy,
        0,
        spansByClause[j],
      )) {
        keys.add(mention.key);
      }
    });
    return keys;
  };
  const candidateIndices = clauses
    .map((clause, i) => {
      if (inheritedExclusionClauses.has(i) || ignoredScopeClauses.has(i)) {
        return -1;
      }
      if (positiveIndices.includes(i)) return i;
      if (affirmedClauses.has(i) && i <= lastPositive) return i;
      const outside = wordsOutsideSpans(clause.words, spansByClause[i]);
      // Preferência que escolhe a fatia, com o pedido ancorado em outra
      // oração: "prefiro conjuntos em vez de funções, manda 7" e pós-
      // posto "manda 7, prefiro conjuntos em vez de funções" treinam
      // conjuntos — a substituída já saiu pelo span, e a escolhida é
      // especificação do pedido, não opinião solta. Sozinha, a
      // preferência sem quantidade/âncora continua opinião (não há
      // oração positiva e o parse já voltou null antes daqui).
      const preferenceAt = outside.findIndex((word) =>
        PREFERENCE_WORDS.includes(word),
      );
      // Preferência em relativa que especifica o substantivo
      // ("questões que eu preferia de redes, manda 6") é especificação
      // do pedido, não opinião pelada: segue pela âncora abaixo.
      if (preferenceAt >= 0 && !stateInRelativeAnchor(outside, preferenceAt)) {
        // A fatia escolhida mora logo depois do verbo ("prefiro
        // conjuntos/7 de conjuntos/questões de conjuntos..."), antes
        // do comparativo. Alternativa depois do "a/do que" com objeto
        // escolhido sem âncora é o treino recusado ("prefiro descansar
        // a fazer questões de TI, mas manda 8 de nuvem" treina só
        // nuvem), não especificação.
        const afterPreference = outside.slice(preferenceAt + 1);
        let comparativeAt = -1;
        for (let j = 1; j < afterPreference.length; j++) {
          if (
            afterPreference[j] === "a" ||
            (afterPreference[j] === "do" && afterPreference[j + 1] === "que")
          ) {
            comparativeAt = j;
            break;
          }
        }
        const chosenSegment =
          comparativeAt >= 0
            ? afterPreference.slice(0, comparativeAt)
            : afterPreference.slice(0, 6);
        const chosenAnchored =
          sliceMentionsIn(chosenSegment, effectiveTaxonomy, 0).length > 0 ||
          chosenSegment.some(
            (word) =>
              QUESTION_NOUNS.includes(word) ||
              STATUS_WORDS.includes(word) ||
              INDEFINITE_QUANTITY_WORDS.includes(word) ||
              /^\d{1,3}$/.test(word),
          ) ||
          hasQuantityPhrase(chosenSegment, effectiveTaxonomy);
        const chosenMentions = sliceMentionsIn(
          comparativeAt >= 0 ? chosenSegment : afterPreference.slice(0, 6),
          effectiveTaxonomy,
          0,
        );
        const topical = (key: SliceKey): boolean =>
          key === "disciplinas" || key === "assuntos";
        const otherSpecific = [...specificMentionKeys(i)].some((key) =>
          chosenMentions.some(
            (mention) =>
              mention.key === key || (topical(mention.key) && topical(key)),
          ),
        );
        if (
          chosenAnchored &&
          chosenMentions.length > 0 &&
          !otherSpecific &&
          negationTarget(clause, effectiveTaxonomy) !== "questoes" &&
          !isMetaOrFutureClause(clause.words) &&
          clause.terminator !== "?"
        ) {
          return i;
        }
        // Preferência pelada com pedido específico de outra fatia não
        // é candidata nem pelo fragmento/âncora abaixo: a fatia dela
        // sai pela poda de afirmação (prefiro é STATEMENT_WORD).
        if (chosenMentions.length > 0 && otherSpecific) return -1;
      }
      // Fragmento de exclusão aberto por nenhuma ("nenhuma questão
      // sequer de astrofísica") não é candidato: fatia excluída
      // desconhecida não bloqueia o pedido da outra fatia.
      if (NONE_WORDS.includes(outside[0])) return -1;
      const anchorClause =
        clause.words.some((word) => QUESTION_NOUNS.includes(word)) ||
        hasStatusAnchor(clause.words) ||
        hasIndefiniteAnchor(clause.words, effectiveTaxonomy) ||
        // Fragmento só de fatia: "de português", "banco de dados".
        (outside.length > 0 &&
          outside.length <= 5 &&
          sliceMentionsIn(outside, effectiveTaxonomy, 0).length > 0 &&
          !outside.some(
            (word) =>
              stemAt(word, OBTAIN_STEMS) ||
              DESIRE_WORDS.includes(word) ||
              PREFERENCE_WORDS.includes(word) ||
              stemAt(word, PRACTICE_STEMS),
          ));
      if (!anchorClause || i > lastPositive) return -1;
      if (negationTarget(clause, effectiveTaxonomy) === "questoes") return -1;
      if (isMetaOrFutureClause(clause.words)) return -1;
      if (clause.terminator === "?") return -1;
      if (clause.words.some((word) => STATEMENT_WORDS.includes(word))) {
        return -1;
      }
      return i;
    })
    .filter((i) => i >= 0);
  // Fatia nomeada que não existe na base não vira treino genérico. O que
  // está dentro de span de exclusão não conta ("nada de matemática").
  if (
    candidateIndices.some((i) =>
      hasUnknownSlicePhrase(
        wordsOutsideSpans(clauses[i].words, spansByClause[i]),
        effectiveTaxonomy,
      ),
    )
  ) {
    return null;
  }

  // Polaridade da fatia por ocorrência, em qualquer ordem: o extrator da
  // base lê o texto inteiro e traria também a fatia recusada ("nada de
  // matemática hoje, mas manda 10 de português" treinava matemática).
  // Menção positiva = oração positiva/candidata/afirmada fora dos spans
  // de exclusão; menção excluída = span de exclusão ou oração de recusa.
  // A última menção decide: excluída depois do pedido sai do
  // filtro/rótulo/rota; pedida de novo depois da exclusão entra.
  const positiveMentions: SliceMention[] = [...affirmedMentions];
  for (const i of candidateIndices) {
    positiveMentions.push(
      ...sliceMentionsIn(
        clauses[i].words,
        effectiveTaxonomy,
        clauseOffsets[i],
        spansByClause[i],
      ),
    );
  }
  const excludedMentions: SliceMention[] = [];
  const excludedStatuses: StatusMention[] = [];
  const excludedAnos: Array<{ ano: number; pos: number }> = [];
  spansByClause.forEach((spans, clauseIndex) => {
    // Exclusão dentro do relato não é recusa do pedido: "manda
    // segurança, ontem fiz redes sem segurança" treina segurança.
    if (ignoredScopeClauses.has(clauseIndex)) return;
    for (const span of spans) {
      for (const mention of span.mentions) {
        excludedMentions.push({ ...mention, end: span.end });
      }
      excludedStatuses.push(...span.statuses);
      excludedAnos.push(...span.anos);
      excludedMentions.push(
        ...containedSliceMentions(
          clauses[clauseIndex].words,
          span.start,
          span.end,
          effectiveTaxonomy,
          clauseOffsets[clauseIndex] + span.start,
        ),
      );
    }
  });
  // Status/ano pedidos, por ocorrência fora dos spans: a polaridade é a
  // mesma da fatia (excluído depois do pedido sai; pedido de novo depois
  // da exclusão entra). Ano também conta em fragmento só de ano depois
  // do pedido ("manda português, de 2021, sem ser de 2020").
  const positiveStatusMentions: StatusMention[] = [];
  const positiveYearMentions: Array<{
    ano: number;
    pos: number;
    openMin: boolean;
    openMax: boolean;
  }> = [];
  clauses.forEach((clause, i) => {
    if (inheritedExclusionClauses.has(i) || ignoredScopeClauses.has(i)) return;
    const bareYearFragment =
      clause.words.length > 0 &&
      clause.words.length <= 5 &&
      clause.words.some((word) => /^20\d{2}$/.test(word)) &&
      clause.words.every(
        (word) =>
          [
            "de",
            "da",
            "do",
            "e",
            "a",
            "desde",
            "ate",
            "pra",
            "para",
            "ca",
            "em",
            "diante",
            "frente",
            "ai",
            "hoje",
            "agora",
          ].includes(word) || /^20\d{2}$/.test(word),
      );
    if (!candidateIndices.includes(i) && !bareYearFragment) return;
    if (candidateIndices.includes(i)) {
      positiveStatusMentions.push(
        ...statusMentionsIn(clause.words, clauseOffsets[i], spansByClause[i]),
      );
    }
    clause.words.forEach((word, j) => {
      if (!/^20\d{2}$/.test(word)) return;
      if (spansByClause[i].some((span) => j >= span.start && j < span.end)) {
        return;
      }
      const before = clause.words.slice(Math.max(0, j - 3), j).join(" ");
      const after = clause.words.slice(j + 1, j + 3).join(" ");
      positiveYearMentions.push({
        ano: Number(word),
        pos: clauseOffsets[i] + j,
        openMin:
          /(^| )(desde|a partir de|depois de|apos)$/.test(before) ||
          /^(pra ca|para ca|em diante|pra frente|para frente|em frente)/.test(
            after,
          ),
        openMax: /(^| )(ate|antes de|anterior a)$/.test(before),
      });
    });
  });
  // Recusa de fatia/status/ano depois do pedido exclui só aquilo, não
  // cancela o treino do resto ("manda português, não quero matemática",
  // "manda 10 de português, sem as erradas", "manda português de 2020,
  // não quero de 2020"). Cancelamento genérico sem alvo ("manda
  // português, cancela") ou recusa de tudo que foi pedido ("manda
  // português, não quero português", "manda as erradas, não quero
  // erradas") bloqueia.
  // Polaridade do modo, igual à da fatia: simulado pedido fora dos
  // spans contra simulado excluído no span/recusa — a última menção
  // decide ("manda um simulado de sintaxe, o que eu menos quero é
  // simulado" vira treino normal; "o que eu menos quero é simulado,
  // manda um simulado de sintaxe" volta a simulado).
  let positiveSimuladoPos = -1;
  for (const i of candidateIndices) {
    clauses[i].words.forEach((word, j) => {
      if (
        SIMULADO_WORDS.includes(word) &&
        !spansByClause[i].some((span) => j >= span.start && j < span.end)
      ) {
        positiveSimuladoPos = Math.max(
          positiveSimuladoPos,
          clauseOffsets[i] + j,
        );
      }
    });
  }
  const excludedSimuladoPositions: number[] = spansByClause.flatMap(
    (spans, clauseIndex) =>
      ignoredScopeClauses.has(clauseIndex)
        ? []
        : spans
            .map((span) => span.simuladoPos)
            .filter((pos): pos is number => pos != null),
  );
  let cancelledAfter = false;
  clauses.forEach((clause, i) => {
    if (
      positiveIndices.includes(i) ||
      inheritedExclusionClauses.has(i) ||
      ignoredScopeClauses.has(i)
    ) {
      return;
    }
    if (negationTarget(clause, effectiveTaxonomy) !== "questoes") return;
    const refused = [
      ...sliceMentionsIn(
        clause.words,
        effectiveTaxonomy,
        clauseOffsets[i],
        spansByClause[i],
      ),
      ...containedSliceMentions(
        clause.words,
        0,
        clause.words.length,
        effectiveTaxonomy,
        clauseOffsets[i],
      ),
    ];
    const refusedStatuses = statusMentionsIn(clause.words, clauseOffsets[i]);
    const refusedAnos = clause.words
      .map((word, j) =>
        /^20\d{2}$/.test(word)
          ? { ano: Number(word), pos: clauseOffsets[i] + j }
          : null,
      )
      .filter((item): item is { ano: number; pos: number } => item != null);
    // Modo recusado sem span próprio ("manda sintaxe, não simulado",
    // "manda um simulado de sintaxe, não quero simulado"): a palavra
    // na oração de recusa é a menção excluída do modo.
    const refusedSimulado = clause.words
      .map((word, j) =>
        SIMULADO_WORDS.includes(word) ? clauseOffsets[i] + j : -1,
      )
      .filter((pos) => pos >= 0);
    if (i < lastPositive) {
      excludedMentions.push(...refused);
      excludedStatuses.push(...refusedStatuses);
      excludedAnos.push(...refusedAnos);
      excludedSimuladoPositions.push(...refusedSimulado);
      return;
    }
    if (i > lastPositive) {
      const refusedKeys = new Set([
        ...refused.map(
          (mention) => `${mention.key}:${normalizeBankText(mention.value)}`,
        ),
        ...spansByClause[i].flatMap((span) =>
          span.mentions.map(
            (mention) => `${mention.key}:${normalizeBankText(mention.value)}`,
          ),
        ),
        ...refusedStatuses.map((mention) => `status:${mention.status}`),
        ...refusedAnos.map((mention) => `ano:${mention.ano}`),
        ...(refusedSimulado.length > 0 ||
        spansByClause[i].some((span) => span.simuladoPos != null)
          ? ["modo:simulado"]
          : []),
      ]);
      const positiveKeys = new Set([
        ...positiveMentions.map(
          (mention) => `${mention.key}:${normalizeBankText(mention.value)}`,
        ),
        ...positiveStatusMentions.map((mention) => `status:${mention.status}`),
        ...positiveYearMentions.map((mention) => `ano:${mention.ano}`),
        ...(positiveSimuladoPos >= 0 ? ["modo:simulado"] : []),
      ]);
      const genericAnchor = candidateIndices.some((candidate) =>
        clauses[candidate].words.some((word) => QUESTION_NOUNS.includes(word)),
      );
      const remainingPositive =
        [...positiveKeys].some((key) => !refusedKeys.has(key)) ||
        (genericAnchor && refusedKeys.size > 0);
      const refusedOnlyOther =
        refusedKeys.size > 0 &&
        [...refusedKeys].some((key) => !positiveKeys.has(key));
      if (refusedKeys.size > 0 && (remainingPositive || refusedOnlyOther)) {
        excludedMentions.push(...refused);
        excludedStatuses.push(...refusedStatuses);
        excludedAnos.push(...refusedAnos);
        excludedSimuladoPositions.push(...refusedSimulado);
      } else {
        cancelledAfter = true;
      }
    }
  });
  if (cancelledAfter) return null;

  // Fatia mencionada só em afirmação/meta/pergunta não vaza para o
  // pedido: "prefiro descansar a fazer questões de TI, mas manda nuvem"
  // e "odeio TI, manda nuvem" treinam só nuvem, embora o extrator da
  // base leia o texto inteiro. Fragmento telegráfico depois do pedido
  // ("manda 8, de nuvem") não é afirmação e continua valendo.
  clauses.forEach((clause, i) => {
    if (
      candidateIndices.includes(i) ||
      positiveIndices.includes(i) ||
      inheritedExclusionClauses.has(i) ||
      // Relato/explicação têm poda própria abaixo, sem polaridade de
      // exclusão (relato depois do pedido não cancela a fatia pedida).
      ignoredScopeClauses.has(i)
    ) {
      return;
    }
    const nonRequest =
      clause.words.some((word) => STATEMENT_WORDS.includes(word)) ||
      // Preferência pelada fora das candidatas ("eu preferia redes,
      // manda 6 de nuvem"): opinião, igual ao "prefiro" de
      // STATEMENT_WORDS, nos dois tempos.
      isBarePreferenceSegment(clause.words) ||
      isMetaOrFutureClause(clause.words) ||
      clause.terminator === "?" ||
      hasStem(clause.words, EXPLAIN_STEMS) ||
      pastReportVerbIndices(clause.words).length > 0;
    if (!nonRequest) return;
    // Pedido genérico sem fatia/status/ano próprios retoma o tópico da
    // meta ("quero melhorar em inglês, manda questões agora"); com
    // pedido específico de outra fatia, a menção da afirmação não entra.
    // Na preferência contra o treino, a alternativa nunca é retomada.
    const specificRequest =
      positiveMentions.length > 0 ||
      positiveStatusMentions.length > 0 ||
      positiveYearMentions.length > 0 ||
      clause.words.some((word) => PREFERENCE_WORDS.includes(word));
    if (!specificRequest) return;
    for (const mention of sliceMentionsIn(
      clause.words,
      effectiveTaxonomy,
      clauseOffsets[i],
      spansByClause[i],
    )) {
      const requested = positiveMentions.some(
        (positive) =>
          positive.key === mention.key &&
          normalizeBankText(positive.value) ===
            normalizeBankText(mention.value),
      );
      if (!requested) excludedMentions.push(mention);
    }
  });

  const lastMentionPos = (
    mentions: SliceMention[],
    key: SliceKey,
    value: string,
  ): number => {
    const wanted = normalizeBankText(value);
    let last = -1;
    for (const mention of mentions) {
      if (mention.key === key && normalizeBankText(mention.value) === wanted) {
        last = Math.max(last, mention.pos);
      }
    }
    return last;
  };
  for (const key of [
    "disciplinas",
    "bancas",
    "assuntos",
    "formatos",
  ] as const) {
    const current = filter[key];
    if (!current?.length) continue;
    const kept = current.filter((value) => {
      const excludedAt = lastMentionPos(excludedMentions, key, value);
      if (excludedAt < 0) return true;
      return lastMentionPos(positiveMentions, key, value) >= excludedAt;
    });
    if (kept.length > 0) filter[key] = kept as typeof current;
    else delete filter[key];
  }
  // Fatia que só aparece no relato/explicação sai do filtro que o
  // extrator leu do texto inteiro, mesmo com pedido genérico ("errei 5
  // de português ontem, manda questões" treina genérico, não português).
  // Menção fora do relato — pedido, afirmada, meta retomada — mantém a
  // fatia pela lógica de sempre, em qualquer ordem.
  if (ignoredScopeClauses.size > 0) {
    const ignoredMentions: SliceMention[] = [];
    const outsideIgnoredMentions: SliceMention[] = [];
    clauses.forEach((clause, i) => {
      const mentions = [
        ...sliceMentionsIn(clause.words, effectiveTaxonomy, clauseOffsets[i]),
        ...containedSliceMentions(
          clause.words,
          0,
          clause.words.length,
          effectiveTaxonomy,
          clauseOffsets[i],
        ),
      ];
      if (ignoredScopeClauses.has(i)) ignoredMentions.push(...mentions);
      else outsideIgnoredMentions.push(...mentions);
    });
    for (const key of [
      "disciplinas",
      "bancas",
      "assuntos",
      "formatos",
    ] as const) {
      const current = filter[key];
      if (!current?.length) continue;
      const kept = current.filter((value) => {
        const inIgnored = ignoredMentions.some(
          (mention) =>
            mention.key === key &&
            normalizeBankText(mention.value) === normalizeBankText(value),
        );
        if (!inIgnored) return true;
        return outsideIgnoredMentions.some(
          (mention) =>
            mention.key === key &&
            normalizeBankText(mention.value) === normalizeBankText(value),
        );
      });
      if (kept.length > 0) filter[key] = kept as typeof current;
      else delete filter[key];
    }
  }
  // Fatia pedida que o extrator não trouxe (variante sigla "BI" de
  // "dados/BI", afirmada do contraste) entra pelo nome canônico — sem
  // duplicar quando outra fatia da mesma dimensão já ocupa a ocorrência
  // ("crase" não lista o assunto simples junto do composto).
  const additions = [...positiveMentions].sort((a, b) => a.pos - b.pos);
  for (const mention of additions) {
    const current = filter[mention.key] ?? [];
    if (
      current.some(
        (value) =>
          normalizeBankText(value) === normalizeBankText(mention.value),
      )
    ) {
      continue;
    }
    const excludedAt = lastMentionPos(
      excludedMentions,
      mention.key,
      mention.value,
    );
    if (excludedAt > mention.pos) continue;
    const occupied = positiveMentions.some(
      (other) =>
        other.key === mention.key &&
        other.pos === mention.pos &&
        normalizeBankText(other.value) !== normalizeBankText(mention.value) &&
        current.some(
          (value) =>
            normalizeBankText(value) === normalizeBankText(other.value),
        ),
    );
    if (occupied) continue;
    filter[mention.key] = [...current, mention.value] as typeof current;
  }
  // Rótulo não anuncia assunto contido em outro: em "banco de dados", a
  // variante "dados" de "dados/BI" só aparece dentro da frase maior.
  // Pedido explícito dos dois ("banco de dados e dados") mantém os dois,
  // porque aí há ocorrência fora da frase maior.
  if (filter.assuntos && filter.assuntos.length > 1) {
    const occurrencesOf = (value: string) => {
      const occurrences: Array<{ pos: number; end: number }> = [];
      for (const i of candidateIndices) {
        const clauseWords = clauses[i].words;
        for (const phrase of sliceNameVariants(value)) {
          for (let j = 0; j + phrase.length <= clauseWords.length; j++) {
            if (
              phrase.every((word, k) => clauseWords[j + k] === word) &&
              !spansByClause[i].some((span) => j >= span.start && j < span.end)
            ) {
              occurrences.push({
                pos: clauseOffsets[i] + j,
                end: clauseOffsets[i] + j + phrase.length,
              });
            }
          }
        }
      }
      return occurrences;
    };
    const byAssunto = new Map(
      filter.assuntos.map((value) => [value, occurrencesOf(value)]),
    );
    const kept = filter.assuntos.filter((value) => {
      const occurrences = byAssunto.get(value) ?? [];
      if (occurrences.length === 0) return true;
      return occurrences.some(
        (occurrence) =>
          !filter.assuntos!.some((other) => {
            if (other === value) return false;
            return (byAssunto.get(other) ?? []).some(
              (otherOccurrence) =>
                otherOccurrence.pos <= occurrence.pos &&
                otherOccurrence.end >= occurrence.end &&
                otherOccurrence.end - otherOccurrence.pos >
                  occurrence.end - occurrence.pos,
            );
          }),
      );
    });
    if (kept.length > 0) filter.assuntos = kept;
    else delete filter.assuntos;
  }

  // Status só das orações candidatas: "não quero erradas, manda português"
  // não herda erradas; "manda as que eu nunca respondi" ganha
  // nao_respondidas mesmo sem o extrator da base conhecer a forma.
  // Exclusão de status não inverte: "manda as favoritas, pula as
  // erradas" mantém favoritas e "manda as erradas, pula as erradas"
  // fica sem status (a última menção decide, igual à fatia).
  const candidateWords = candidateIndices.flatMap((i) =>
    wordsOutsideSpans(clauses[i].words, spansByClause[i]),
  );
  const lastStatusPos = (
    mentions: StatusMention[],
    wanted: StatusValue,
  ): number =>
    mentions
      .filter((mention) => mention.status === wanted)
      .reduce((last, mention) => Math.max(last, mention.pos), -1);
  const statusEligible = (wanted: StatusValue): boolean =>
    lastStatusPos(positiveStatusMentions, wanted) >=
    lastStatusPos(excludedStatuses, wanted);
  let status = statusFromWords(candidateWords);
  if (status && !statusEligible(status)) {
    status =
      (
        [
          "nao_respondidas",
          "erradas",
          "favoritas",
          "respondidas",
        ] as StatusValue[]
      ).find(
        (wanted) =>
          positiveStatusMentions.some((mention) => mention.status === wanted) &&
          statusEligible(wanted),
      ) ?? null;
  }
  if (status) filter.status = status;
  else delete filter.status;

  // Ano excluído não vira filtro: "manda português sem ser de 2020" fica
  // sem ano, "manda de 2021 sem ser de 2020" fica 2021 e "de 2020 a
  // 2022, mas não de 2020" estreita para 2021–2022. Os limites são
  // reconstruídos dos anos pedidos fora dos spans, porque o extrator da
  // base lê o texto inteiro e traria o ano excluído como ponta do
  // intervalo. Buraco no meio do intervalo não é representável no
  // filtro: fica sem ano, nunca só o ano excluído. Ano só do relato
  // idem, sem polaridade: "ontem fiz redes de 2020, manda 8 de nuvem de
  // 2021" fica 2021, e relato depois do pedido não apaga o ano pedido.
  const ignoredYears = new Set<number>();
  const outsideIgnoredYearMentions: typeof positiveYearMentions = [];
  clauses.forEach((clause, i) => {
    clause.words.forEach((word, j) => {
      if (!/^20\d{2}$/.test(word)) return;
      if (ignoredScopeClauses.has(i)) {
        ignoredYears.add(Number(word));
        return;
      }
      if (
        inheritedExclusionClauses.has(i) ||
        spansByClause[i].some((span) => j >= span.start && j < span.end) ||
        negationTarget(clause, effectiveTaxonomy) === "questoes"
      ) {
        return;
      }
      const before = clause.words.slice(Math.max(0, j - 3), j).join(" ");
      const after = clause.words.slice(j + 1, j + 3).join(" ");
      outsideIgnoredYearMentions.push({
        ano: Number(word),
        pos: clauseOffsets[i] + j,
        openMin:
          /(^| )(desde|a partir de|depois de|apos)$/.test(before) ||
          /^(pra ca|para ca|em diante|pra frente|para frente|em frente)/.test(
            after,
          ),
        openMax: /(^| )(ate|antes de|anterior a)$/.test(before),
      });
    });
  });
  const ignoredYearLeak = [...ignoredYears].some(
    (ano) =>
      !outsideIgnoredYearMentions.some((mention) => mention.ano === ano) &&
      (filter.anoMin == null || ano >= filter.anoMin) &&
      (filter.anoMax == null || ano <= filter.anoMax) &&
      (filter.anoMin != null || filter.anoMax != null),
  );
  if (excludedAnos.length > 0 || ignoredYearLeak) {
    const lastYearPos = (
      mentions: Array<{ ano: number; pos: number }>,
      wanted: number,
    ): number =>
      mentions
        .filter((mention) => mention.ano === wanted)
        .reduce((last, mention) => Math.max(last, mention.pos), -1);
    const effectiveExcluded = [
      ...new Set(excludedAnos.map((mention) => mention.ano)),
    ].filter(
      (ano) =>
        lastYearPos(excludedAnos, ano) > lastYearPos(positiveYearMentions, ano),
    );
    if (effectiveExcluded.length > 0 || ignoredYearLeak) {
      const rebuildMentions =
        positiveYearMentions.length > 0
          ? positiveYearMentions
          : ignoredYearLeak
            ? outsideIgnoredYearMentions
            : [];
      if (rebuildMentions.length === 0) {
        delete filter.anoMin;
        delete filter.anoMax;
      } else {
        const years = [
          ...new Set(rebuildMentions.map((mention) => mention.ano)),
        ];
        if (
          years.length === 1 &&
          rebuildMentions.some((mention) => mention.openMin) &&
          !rebuildMentions.some((mention) => mention.openMax)
        ) {
          filter.anoMin = years[0];
          delete filter.anoMax;
        } else if (
          years.length === 1 &&
          rebuildMentions.some((mention) => mention.openMax)
        ) {
          filter.anoMax = years[0];
          delete filter.anoMin;
        } else {
          filter.anoMin = Math.min(...years);
          filter.anoMax = Math.max(...years);
        }
        for (const ano of effectiveExcluded.sort((a, b) => a - b)) {
          if (
            filter.anoMin != null &&
            filter.anoMax != null &&
            filter.anoMin === ano &&
            filter.anoMax === ano
          ) {
            delete filter.anoMin;
            delete filter.anoMax;
          } else if (filter.anoMin === ano) {
            filter.anoMin = ano + 1;
          } else if (filter.anoMax === ano) {
            filter.anoMax = ano - 1;
          } else if (
            filter.anoMin != null &&
            filter.anoMax != null &&
            filter.anoMin < ano &&
            ano < filter.anoMax
          ) {
            delete filter.anoMin;
            delete filter.anoMax;
          } else if (
            filter.anoMin != null &&
            filter.anoMax == null &&
            ano > filter.anoMin
          ) {
            delete filter.anoMin;
          } else if (
            filter.anoMax != null &&
            filter.anoMin == null &&
            ano < filter.anoMax
          ) {
            delete filter.anoMax;
          }
        }
        if (
          filter.anoMin != null &&
          filter.anoMax != null &&
          filter.anoMin > filter.anoMax
        ) {
          delete filter.anoMin;
          delete filter.anoMax;
        }
      }
    }
  }

  const quantityClauses = clauses.filter((clause, i) => {
    if (ignoredScopeClauses.has(i)) return false;
    if (candidateIndices.includes(i)) return true;
    if (clause.words.length === 0) return false;
    if (clause.words.length === 1 && /^\d{1,3}$/.test(clause.words[0])) {
      return true;
    }
    if (spelledNumberAt(clause.words, 0)?.span === clause.words.length) {
      return true;
    }
    // Fragmento só de quantidade depois do pedido: "umas doze",
    // "uns 15 aí", "5 só", "só cinco", "uma dúzia", "5 delas".
    return clause.words.every(
      (word, j) =>
        INDEFINITE_QUANTITY_WORDS.includes(word) ||
        /^\d{1,3}$/.test(word) ||
        spelledNumberAt(clause.words, j) != null ||
        [
          "e",
          "ai",
          "so",
          "apenas",
          "duzia",
          "duzias",
          "meia",
          "delas",
          "deles",
        ].includes(word),
    );
  });
  const quantityWords = quantityClauses.flatMap((clause, index) => {
    const clauseIndex = clauses.indexOf(clause);
    return clauseIndex >= 0 && candidateIndices.includes(clauseIndex)
      ? wordsOutsideSpans(clause.words, spansByClause[clauseIndex])
      : clause.words;
  });
  const quantityHasSlice = hasSlice || hasStatusAnchor(candidateWords);
  const duzia = duziaQuantity(
    quantityWords,
    quantityHasSlice,
    effectiveTaxonomy,
  );
  const spelled = spelledQuantity(
    quantityWords,
    quantityHasSlice,
    quantityClauses,
  );
  const digit = digitQuantity(quantityWords, quantityHasSlice, quantityClauses);
  const isSimulado =
    positiveSimuladoPos >
    excludedSimuladoPositions.reduce((last, pos) => Math.max(last, pos), -1);
  const kind = isSimulado ? ("simulado" as const) : ("treino" as const);
  // Simulado sem quantidade explícita: n razoável de simulado (20), na
  // rota de treino automático da fatia — a aba não aceita modo pela URL.
  // O n do extrator da base não entra: ele lê artigo ("um simulado" = 1) e
  // duração ("vinte minutos" perto de treinar = 20) como quantidade. A
  // quantidade aqui só vem das regras acima, em contexto de questões;
  // "umas de português" sem número cai no padrão 10.
  const n = clampN(
    duzia ?? spelled ?? digit ?? undefined,
    isSimulado ? 20 : 10,
  );
  return {
    type: "questoes",
    filter,
    n,
    kind,
    route: buildQuestionBankRoute(filter, n),
    label: bankFilterLabel(filter, n, kind),
  };
}
