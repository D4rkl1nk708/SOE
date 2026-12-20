/**
 * Intercalação por contraste (v6.9.11, item A3 / 4.3).
 *
 * Evidência: intercalar só ajuda quando os materiais são confundíveis
 * (Brunmair & Richter, 2019); com material dissimilar o efeito desaparece.
 * Em matemática o ganho aparece no teste de 30 dias (Rohrer et al., 2015).
 *
 * Portanto: nunca embaralhar "para variar". Só pares da MESMA disciplina,
 * com similaridade real de nome (Jaccard de tokens normalizados) e um bônus
 * quando ambos tocam o mesmo termo jurídico/técnico que a banca troca.
 */

const STOPWORDS = new Set([
  "a",
  "o",
  "as",
  "os",
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "para",
  "por",
  "com",
  "sem",
  "ao",
  "aos",
  "um",
  "uma",
  "sobre",
  "entre",
  "seu",
  "sua",
  "seus",
  "suas",
  "que",
]);

/** Termos que a banca troca entre si (bônus de contraste). */
const LEGAL_TERMS = [
  "anulacao",
  "revogacao",
  "competencia",
  "atribuicao",
  "principio",
  "prazo",
  "crime",
  "licitacao",
  "contrato",
  "controle",
  "orcamento",
  "conceito",
  "requisito",
  "efeito",
  "prescricao",
  "decadencia",
];

export function normalizeTerm(value: string): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokensOf(value: string): string[] {
  return (
    normalizeTerm(value)
      .split(" ")
      .filter((token) => token.length > 2 && !STOPWORDS.has(token))
      // Radical leve: plural não pode separar "ato" de "atos" nem
      // "administrativo" de "administrativos".
      .map((token) =>
        token.length > 3 && token.endsWith("s") && !token.endsWith("ss")
          ? token.slice(0, -1)
          : token,
      )
  );
}

/** Similaridade 0..1 entre dois nomes de tópico. */
export function topicSimilarity(a: string, b: string): number {
  const left = new Set(tokensOf(a));
  const right = new Set(tokensOf(b));
  if (left.size === 0 || right.size === 0) return 0;

  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  const union = left.size + right.size - intersection;
  if (union <= 0) return 0;

  let score = intersection / union;
  const sharesLegalTerm = LEGAL_TERMS.some(
    (term) => left.has(term) && right.has(term),
  );
  if (sharesLegalTerm) score += 0.15;
  return Math.min(1, Math.round(score * 1000) / 1000);
}

export interface ContrastTopic {
  id: number;
  name: string;
  disciplineId: number;
}

export interface ContrastPair {
  a: number;
  b: number;
  score: number;
}

export interface ContrastOptions {
  /** Similaridade mínima (padrão 0.34, conforme a tarefa). */
  minScore?: number;
  /** Máximo de pares por disciplina (padrão 3). */
  perDiscipline?: number;
}

/**
 * Pares confundíveis por disciplina. Guloso: ordena por score desc e só usa
 * cada tópico uma vez, para o bloco de contraste não repetir tema.
 */
export function buildContrastPairs(
  topics: ContrastTopic[],
  opts: ContrastOptions = {},
): ContrastPair[] {
  const minScore = Number.isFinite(opts.minScore as number)
    ? (opts.minScore as number)
    : 0.34;
  const perDiscipline = Math.max(
    1,
    Math.trunc(
      Number.isFinite(opts.perDiscipline as number)
        ? (opts.perDiscipline as number)
        : 3,
    ),
  );

  const byDiscipline = new Map<number, ContrastTopic[]>();
  for (const topic of topics) {
    if (!topic || !Number.isFinite(topic.id)) continue;
    const list = byDiscipline.get(topic.disciplineId) || [];
    list.push(topic);
    byDiscipline.set(topic.disciplineId, list);
  }

  const pairs: ContrastPair[] = [];

  for (const list of byDiscipline.values()) {
    const candidates: ContrastPair[] = [];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const score = topicSimilarity(list[i].name, list[j].name);
        if (score >= minScore) {
          candidates.push({ a: list[i].id, b: list[j].id, score });
        }
      }
    }
    candidates.sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      return x.a - y.a || x.b - y.b;
    });

    const used = new Set<number>();
    let taken = 0;
    for (const pair of candidates) {
      if (taken >= perDiscipline) break;
      if (used.has(pair.a) || used.has(pair.b)) continue;
      used.add(pair.a);
      used.add(pair.b);
      pairs.push(pair);
      taken += 1;
    }
  }

  return pairs.sort((x, y) => y.score - x.score);
}

/**
 * Intercalação seletiva (M3): misturar só onde há confusão discriminável.
 *
 * A evidência (Brunmair & Richter, 2019) é condicional: intercalar ajuda
 * quando o aluno precisa decidir QUAL instituto/estratégia/tipo de questão
 * se aplica; para vocabulário e definição isolada, bloquear pode vencer
 * (efeito negativo para palavras), e primeiro contato precisa de bloco
 * para formar a base antes de contrastar. Por isso o plano abaixo separa
 * elegíveis de bloqueados e explica a mistura — nunca embaralha tudo.
 */

export type InterleaveKind =
  | "concept"
  | "question-type"
  | "vocabulary"
  | "definition"
  | "unknown";

export interface InterleaveCandidate extends ContrastTopic {
  kind?: InterleaveKind;
  /** Tipo de questão dominante do tópico (ex.: "certo/errado", "caso"). */
  questionType?: string | null;
  /** Questões já respondidas no tópico; 0 = primeiro contato. */
  attempts?: number;
  firstContact?: boolean;
}

export interface InterleaveBlock {
  id: number;
  name: string;
  reason: string;
}

export interface SelectiveInterleavePair extends ContrastPair {
  aName: string;
  bName: string;
  /** Por que estes dois se confundem e o que a mistura treina. */
  reason: string;
}

export interface SelectiveInterleavePlan {
  mode: "interleaved" | "blocked" | "mixed";
  pairs: SelectiveInterleavePair[];
  blocked: InterleaveBlock[];
  eligible: number;
  /** Explicação da mistura para mostrar ao aluno antes da bateria. */
  explanation: string;
}

const VOCABULARY_HINTS = ["vocabulario", "definicao", "glossario", "termos"];

export function interleaveBlockReason(
  candidate: InterleaveCandidate,
): string | null {
  if (candidate.kind === "vocabulary" || candidate.kind === "definition") {
    return "Vocabulário/definição isolada rende mais em bloco: intercalar aqui tende a atrapalhar.";
  }
  const normalized = normalizeTerm(candidate.name);
  if (VOCABULARY_HINTS.some((hint) => normalized.split(" ").includes(hint))) {
    return "Vocabulário/definição isolada rende mais em bloco: intercalar aqui tende a atrapalhar.";
  }
  const attempts = Number(candidate.attempts);
  if (candidate.firstContact === true || attempts === 0) {
    return "Primeiro contato: estudar em bloco para formar a base antes de contrastar com tópico parecido.";
  }
  return null;
}

function sharedTerms(a: string, b: string): string[] {
  const right = new Set(tokensOf(b));
  return [...new Set(tokensOf(a))].filter((token) => right.has(token));
}

export function planSelectiveInterleave(
  candidates: InterleaveCandidate[],
  opts: ContrastOptions = {},
): SelectiveInterleavePlan {
  const blocked: InterleaveBlock[] = [];
  const eligible: InterleaveCandidate[] = [];
  for (const candidate of candidates || []) {
    if (!candidate || !Number.isFinite(candidate.id)) continue;
    const reason = interleaveBlockReason(candidate);
    if (reason)
      blocked.push({ id: candidate.id, name: candidate.name, reason });
    else eligible.push(candidate);
  }

  const byId = new Map(eligible.map((candidate) => [candidate.id, candidate]));
  const pairs: SelectiveInterleavePair[] = buildContrastPairs(
    eligible,
    opts,
  ).map((pair) => {
    const a = byId.get(pair.a)!;
    const b = byId.get(pair.b)!;
    const shared = sharedTerms(a.name, b.name);
    const base =
      shared.length > 0
        ? `Compartilham "${shared.slice(0, 3).join(", ")}": a mistura treina decidir qual dos dois se aplica, que é onde a banca troca.`
        : "Tópicos parecidos da mesma disciplina: a mistura treina discriminar um do outro.";
    const formatContrast =
      a.questionType && b.questionType && a.questionType !== b.questionType
        ? ` Também contrasta formatos diferentes (${a.questionType} x ${b.questionType}).`
        : "";
    return {
      ...pair,
      aName: a.name,
      bName: b.name,
      reason: base + formatContrast,
    };
  });

  // Contraste de tipo de questão: mesmo tema, formatos diferentes. Só entra
  // para tópico ainda não pareado, com similaridade menor que a de instituto.
  const paired = new Set(pairs.flatMap((pair) => [pair.a, pair.b]));
  const typeCandidates = eligible.filter(
    (candidate) => candidate.questionType && !paired.has(candidate.id),
  );
  for (let i = 0; i < typeCandidates.length; i += 1) {
    for (let j = i + 1; j < typeCandidates.length; j += 1) {
      const a = typeCandidates[i];
      const b = typeCandidates[j];
      if (a.disciplineId !== b.disciplineId) continue;
      if (a.questionType === b.questionType) continue;
      if (paired.has(a.id) || paired.has(b.id)) continue;
      const score = topicSimilarity(a.name, b.name);
      if (score < 0.2) continue;
      paired.add(a.id);
      paired.add(b.id);
      pairs.push({
        a: a.id,
        b: b.id,
        score,
        aName: a.name,
        bName: b.name,
        reason: `Mesmo tema em formatos diferentes (${a.questionType} x ${b.questionType}): a mistura treina reconhecer o tipo antes de responder.`,
      });
    }
  }
  pairs.sort((x, y) => y.score - x.score);

  const mode: SelectiveInterleavePlan["mode"] =
    pairs.length === 0
      ? "blocked"
      : blocked.length > 0
        ? "mixed"
        : "interleaved";

  const explanation =
    pairs.length === 0
      ? blocked.length > 0
        ? "Nada para intercalar agora: o que há é primeiro contato ou vocabulário/definição, que rende mais em bloco. A intercalação entra quando houver tópicos parecidos já estudados para contrastar."
        : "Nada para intercalar agora: não há par de tópicos parecidos o bastante para o contraste valer. Misturar assuntos sem confusão entre si não ajuda."
      : `Esta bateria mistura ${pairs.length} ${pairs.length === 1 ? "par" : "pares"} de tópicos que se confundem (${pairs
          .map((pair) => `${pair.aName} x ${pair.bName}`)
          .join(
            "; ",
          )}). O objetivo não é variar: é treinar a decisão de qual instituto se aplica em cada questão.${
          blocked.length > 0
            ? ` ${blocked.length} ${blocked.length === 1 ? "tópico fica" : "tópicos ficam"} em bloco, fora da mistura (primeiro contato ou vocabulário/definição).`
            : ""
        }`;

  return { mode, pairs, blocked, eligible: eligible.length, explanation };
}
