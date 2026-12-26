import { normalizeBankText } from "./questionBank";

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
