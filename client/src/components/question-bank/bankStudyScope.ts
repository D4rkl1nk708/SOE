import { normalizeBankText, isCorrectAnswer } from "@shared/questionBank";
import { statementSignatureOf } from "@shared/officialExamImport";
import {
  isCertoErrado,
  type BankQuestion,
  type BankUserState,
} from "./bankApi";

export type BankStudyScope = {
  discipline: string;
  topic: string;
  banca?: string;
  since?: number;
  until?: number;
};

const disciplineAliases: Record<string, string> = {
  "desenvolvimento de sistemas": "ti",
  "engenharia de software": "ti",
  "tecnologia da informacao": "ti",
  "tecnologia da informacao ti": "ti",
  "lingua portuguesa": "portugues",
  "lingua inglesa": "ingles",
  "direito administrativo doutrina e leis federais": "direito administrativo",
};

const topicAliases: Record<string, string> = {
  "programacao orientada a objetos": "orientacao a objetos",
  "paradigma orientado a objetos": "orientacao a objetos",
  "organizacao administrativa": "organizacao",
  "administracao publica indireta": "administracao indireta",
  "atos administrativos": "atos",
  "poderes administrativos": "poderes",
  "responsabilidade civil do estado": "responsabilidade",
  "licitacoes publicas": "licitacoes",
};

// Recortes revisados da v1.5.5. A taxonomia original fica disponível nos
// filtros e na fonte da questão. Texto parecido não vira cobertura sozinho.
const objectQuestions = new Set([
  "cebraspe-2021-petrobras-21-ns-cargo6-q90",
  "cebraspe-2022-banrisul-22-cargo3-q89",
  "cebraspe-2023-dataprev-23-cargo3-q89",
  "cebraspe-2023-dataprev-23-cargo3-q90",
  "cebraspe-2023-emprel-23-cargo4-q42",
  "cebraspe-2023-emprel-23-cargo4-q44",
  "cebraspe-2023-mpe-ro-23-cargo3-q32",
  "cebraspe-2023-sefin-fortaleza-ce-23-cargo2-q66",
  "cebraspe-2023-sefin-fortaleza-ce-23-cargo2-q67",
  "cebraspe-2024-cagepa-24-cargo3-q60",
  "cebraspe-2024-pc-df-24-adm-cargo2-q58",
  "cebraspe-2025-telebras-25-cargo2-q59",
  "cebraspe-2026-infrasa-26-analista-cargo2-q53",
  "cebraspe-2026-une-al-26-cargo1-q89",
  "cebraspe-2026-une-al-26-cargo1-q92",
  "fgv-2026-tjsc-2026-analista-de-sistemas-tipo2-q35",
]);
const indirectAdministrationQuestions = new Set([
  "cebraspe-2020-tj-rj-20-analista-cargo7-q24",
  "cebraspe-2021-coren-se-21-cg2-q15",
  "cebraspe-2021-sefaz-ce-21-cargo3-q63",
  "cebraspe-2022-anp-22-pss-cg1-q31",
  "cebraspe-2022-fub-22-cargo1-q73",
  "cebraspe-2022-pref-maringa-22-ns-cargo2-q21",
  "cebraspe-2022-see-pe-22-educacao-basica-cg1-q32",
  "cebraspe-2023-anac-23-cb1-q12",
  "cebraspe-2025-cd-25-ns-gerais-q49",
  "cebraspe-2025-cd-25-ns-gerais-q51",
  "cebraspe-2025-ibama-25-cb2-q47",
  "cebraspe-2025-ipaam-25-cargo6-q42",
  "cebraspe-2025-sema-am-25-basico-q14",
  "cebraspe-2026-arsal-26-basico-q42",
]);
const curated = new Map([
  ["ti/orientacao a objetos", objectQuestions],
  [
    "direito administrativo/administracao indireta",
    indirectAdministrationQuestions,
  ],
]);

function canonical(value: string, aliases: Record<string, string>) {
  const normalized = normalizeBankText(value.replace(/[^\p{L}\p{N}]+/gu, " "));
  return Object.hasOwn(aliases, normalized) ? aliases[normalized] : normalized;
}

export function bankScopeKey(discipline: string, topic: string) {
  return [
    canonical(discipline, disciplineAliases),
    canonical(topic, topicAliases),
  ].join("/");
}

export function indexBankStudyScopes(
  questions: BankQuestion[],
  filters: Pick<BankStudyScope, "banca" | "since" | "until"> = {},
) {
  const index = new Map<string, BankQuestion[]>();
  function add(key: string, question: BankQuestion) {
    const entries = index.get(key);
    if (entries) entries.push(question);
    else index.set(key, [question]);
  }
  for (const question of questions) {
    if (
      question.atualidade === "revisar" ||
      (filters.banca &&
        normalizeBankText(question.banca) !==
          normalizeBankText(filters.banca)) ||
      (filters.since != null && question.ano < filters.since) ||
      (filters.until != null && question.ano > filters.until)
    )
      continue;
    const key = bankScopeKey(question.disciplina, question.assunto ?? "");
    add(key, question);
    for (const [scope, ids] of curated) {
      if (
        scope !== key &&
        ids.has(question.id) &&
        scope.split("/")[0] === key.split("/")[0]
      )
        add(scope, question);
    }
  }
  return index;
}

export function bankScopeFromUrl(
  params: URLSearchParams,
): BankStudyScope | null {
  const discipline = params.get("disciplinaEdital")?.trim();
  const topic = params.get("temaEdital")?.trim();
  if (!discipline || !topic) return null;
  return {
    discipline,
    topic,
    banca: params.get("banca") || undefined,
    since: Number(params.get("anoMin")) || undefined,
    until: Number(params.get("anoMax")) || undefined,
  };
}

export function bankScopeUrl(scope: BankStudyScope) {
  const params = new URLSearchParams({
    disciplinaEdital: scope.discipline,
    temaEdital: scope.topic,
  });
  if (scope.banca) params.set("banca", scope.banca);
  if (scope.since) params.set("anoMin", String(scope.since));
  if (scope.until) params.set("anoMax", String(scope.until));
  return "/questoes?" + params;
}

const recoveryKey = (question: BankQuestion) =>
  [question.disciplina, question.assunto]
    .map((part) => normalizeBankText(part ?? ""))
    .join("/");

export function buildBankRecovery(
  exam: BankQuestion[],
  answers: Record<string, string>,
  available: BankQuestion[],
  user: BankUserState,
  negativeMarking = false,
) {
  const missed = exam.filter(
    (q) => !answers[q.id] || !isCorrectAnswer(q, answers[q.id]),
  );
  const availableIds = new Set(
    available.filter((q) => q.atualidade !== "revisar").map((q) => q.id),
  );
  const examIds = new Set(exam.map((q) => q.id));
  const answeredIds = new Set(user.answeredIds);
  const seenSignatures = new Set([
    ...(user.answeredSignatures ?? []),
    ...exam.map((q) => statementSignatureOf(q.enunciado)),
    ...available
      .filter((q) => answeredIds.has(q.id))
      .map((q) => statementSignatureOf(q.enunciado)),
  ]);
  const groups = new Map<
    string,
    { lost: number; fresh: BankQuestion[]; retry: BankQuestion[] }
  >();
  for (const question of missed) {
    const key = recoveryKey(question);
    const group = groups.get(key) ?? { lost: 0, fresh: [], retry: [] };
    group.lost +=
      answers[question.id] && negativeMarking && isCertoErrado(question)
        ? 2
        : 1;
    if (answers[question.id] && availableIds.has(question.id))
      group.retry.push(question);
    groups.set(key, group);
  }
  for (const question of available) {
    const group = groups.get(recoveryKey(question));
    if (
      !group ||
      !question.assunto ||
      normalizeBankText(question.assunto) === "geral" ||
      !availableIds.has(question.id) ||
      examIds.has(question.id) ||
      answeredIds.has(question.id)
    )
      continue;
    const signature = statementSignatureOf(question.enunciado);
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);
    group.fresh.push(question);
  }
  const ordered = [...groups.values()].sort((a, b) => b.lost - a.lost);
  const take = (key: "fresh" | "retry", max: number) => {
    const questions: BankQuestion[] = [];
    for (let round = 0; questions.length < max; round++) {
      const previous = questions.length;
      for (const group of ordered) {
        const q = group[key][round];
        if (q && questions.length < max) questions.push(q);
      }
      if (questions.length === previous) break;
    }
    return questions;
  };
  const fresh = take("fresh", 8);
  const retry = take("retry", 4);
  return { questions: [...fresh, ...retry], retryIds: retry.map((q) => q.id) };
}
