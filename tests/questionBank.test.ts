/** @vitest-environment node */
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  bankQuestionLabel,
  compareVersions,
  crc32,
  drawQuestions,
  extractBankFilterFromText,
  facetCounts,
  filterQuestions,
  isCorrectAnswer,
  parseQuestionPackage,
  sha256Hex,
  validateManifest,
  type BankManifest,
  type BankQuestion,
} from "../shared/questionBank";

function makeQuestion(overrides: Partial<BankQuestion>): BankQuestion {
  return {
    id: "q1",
    banca: "fgv",
    ano: 2024,
    orgao: "Tribunal de Justiça",
    cargo: "Analista Judiciário",
    concurso: "TJ 24",
    numeroNaProva: 1,
    disciplina: "Português",
    assunto: "interpretação",
    formato: "multipla_escolha",
    enunciado: "Assinale a opção correta sobre concordância verbal.",
    textoApoio: null,
    alternativas: [
      { letra: "A", texto: "primeira" },
      { letra: "B", texto: "segunda" },
    ],
    gabarito: "A",
    imagem: null,
    atualidade: "ok",
    hashTexto: "a".repeat(64),
    ...overrides,
  };
}

const QUESTIONS: BankQuestion[] = [
  makeQuestion({ id: "pt-fgv-24", banca: "fgv", ano: 2024 }),
  makeQuestion({
    id: "pt-ceb-23",
    banca: "cebraspe",
    ano: 2023,
    formato: "certo_errado",
    alternativas: [],
    gabarito: "Certo",
    enunciado: "Julgue o item a respeito de regência nominal.",
  }),
  makeQuestion({
    id: "ti-ceb-24",
    banca: "cebraspe",
    ano: 2024,
    disciplina: "TI",
    assunto: "redes",
    formato: "certo_errado",
    alternativas: [],
    gabarito: "Errado",
    enunciado: "O protocolo TCP garante entrega ordenada dos segmentos.",
    textoApoio: "Texto de apoio sobre redes de computadores e protocolos.",
  }),
  makeQuestion({
    id: "ti-fgv-22",
    banca: "fgv",
    ano: 2022,
    disciplina: "TI",
    assunto: "banco de dados",
    enunciado: "Sobre normalização de tabelas relacionais, assinale a correta.",
    imagem: "imagens/ti-fgv-22.png",
  }),
  makeQuestion({
    id: "pt-fgv-24-apoio",
    banca: "fgv",
    ano: 2024,
    enunciado: "De acordo com o texto, o autor defende que",
    textoApoio: "Era uma vez uma crônica sobre o açúcar e o café.",
  }),
  makeQuestion({
    id: "pt-fgv-24-apoio2",
    banca: "fgv",
    ano: 2024,
    enunciado: "Ainda segundo o texto, conclui-se que",
    textoApoio: "Era uma vez uma crônica sobre o açúcar e o café.",
  }),
  makeQuestion({
    id: "ti-ceb-20-revisar",
    banca: "cebraspe",
    ano: 2020,
    disciplina: "TI",
    assunto: "segurança",
    formato: "certo_errado",
    alternativas: [],
    gabarito: "Certo",
    atualidade: "revisar",
    enunciado: "Item antigo sobre criptografia simétrica.",
  }),
];

describe("filterQuestions", () => {
  it("filtra por disciplina/banca/ano/formato com normalização", () => {
    expect(
      filterQuestions(QUESTIONS, {
        disciplinas: ["portugues"],
        bancas: ["FGV"],
      }).map((q) => q.id),
    ).toEqual(["pt-fgv-24", "pt-fgv-24-apoio", "pt-fgv-24-apoio2"]);
    expect(
      filterQuestions(QUESTIONS, {
        anoMin: 2023,
        anoMax: 2024,
        formatos: ["certo_errado"],
      }).map((q) => q.id),
    ).toEqual(["pt-ceb-23", "ti-ceb-24"]);
  });

  it("somenteAtualizadas é o padrão e pode ser desligado", () => {
    expect(filterQuestions(QUESTIONS, {}).map((q) => q.id)).not.toContain(
      "ti-ceb-20-revisar",
    );
    expect(
      filterQuestions(QUESTIONS, { somenteAtualizadas: false }).map(
        (q) => q.id,
      ),
    ).toContain("ti-ceb-20-revisar");
  });

  it("busca textual sem acento em enunciado/apoio/alternativas/órgão", () => {
    expect(
      filterQuestions(QUESTIONS, { busca: "concordancia" }).map((q) => q.id),
    ).toEqual(["pt-fgv-24"]);
    expect(
      filterQuestions(QUESTIONS, { busca: "acucar cafe" }).map((q) => q.id),
    ).toEqual(["pt-fgv-24-apoio", "pt-fgv-24-apoio2"]);
    expect(
      filterQuestions(QUESTIONS, { busca: "segunda" }).length,
    ).toBeGreaterThan(0);
    expect(
      filterQuestions(QUESTIONS, { orgao: "tribunal de justica" }).length,
    ).toBe(QUESTIONS.length - 1);
  });

  it("status cruza com o estado do usuário", () => {
    const userState = {
      answeredIds: ["pt-fgv-24", "ti-ceb-24"],
      wrongIds: new Set(["ti-ceb-24"]),
      favoriteIds: ["ti-fgv-22"],
    };
    expect(
      filterQuestions(QUESTIONS, { status: "nao_respondidas" }, userState).map(
        (q) => q.id,
      ),
    ).not.toContain("pt-fgv-24");
    expect(
      filterQuestions(QUESTIONS, { status: "respondidas" }, userState).map(
        (q) => q.id,
      ),
    ).toEqual(["pt-fgv-24", "ti-ceb-24"]);
    expect(
      filterQuestions(QUESTIONS, { status: "erradas" }, userState).map(
        (q) => q.id,
      ),
    ).toEqual(["ti-ceb-24"]);
    expect(
      filterQuestions(QUESTIONS, { status: "favoritas" }, userState).map(
        (q) => q.id,
      ),
    ).toEqual(["ti-fgv-22"]);
  });

  it("comImagem/comApoio só filtram quando true; excludeIds/onlyIds", () => {
    expect(
      filterQuestions(QUESTIONS, { comImagem: true }).map((q) => q.id),
    ).toEqual(["ti-fgv-22"]);
    expect(filterQuestions(QUESTIONS, { comImagem: false }).length).toBe(6);
    expect(
      filterQuestions(QUESTIONS, { comApoio: true }).map((q) => q.id),
    ).toEqual(["ti-ceb-24", "pt-fgv-24-apoio", "pt-fgv-24-apoio2"]);
    expect(
      filterQuestions(QUESTIONS, {
        onlyIds: ["pt-fgv-24", "ti-ceb-24"],
        excludeIds: ["ti-ceb-24"],
      }).map((q) => q.id),
    ).toEqual(["pt-fgv-24"]);
  });
});

describe("facetCounts", () => {
  it("separa temas homônimos na lista, nas contagens e no sorteio", () => {
    const questions = [
      makeQuestion({ id: "pt" }),
      makeQuestion({ id: "en", disciplina: "Inglês" }),
      makeQuestion({ id: "v", disciplina: "Inglês", assunto: "vocabulário" }),
      makeQuestion({ id: "s", assunto: "sintaxe", banca: "fcc" }),
    ];
    const filter = {
      disciplinas: ["Português", "Inglês"],
      assuntosPorDisciplina: {
        Portugues: ["interpretacao"],
        Inglês: ["vocabulário"],
      },
      bancas: ["fgv"],
    };
    expect(filterQuestions(questions, filter).map((q) => q.id)).toEqual([
      "pt",
      "v",
    ]);
    expect(
      drawQuestions(questions, filter, 20)
        .map((q) => q.id)
        .sort(),
    ).toEqual(["pt", "v"]);
    const facets = facetCounts(questions, filter);
    expect(facets.total).toBe(2);
    expect(facets.assuntosPorDisciplina).toEqual({
      Português: { interpretação: 1, sintaxe: 0 },
      Inglês: { interpretação: 1, vocabulário: 1 },
    });
    expect(
      filterQuestions(questions, {
        ...filter,
        assuntosPorDisciplina: { Inglês: ["interpretação"] },
        bancas: [],
      }).map((q) => q.id),
    ).toEqual(["pt", "en", "s"]);
  });

  it("cada faceta ignora o próprio filtro", () => {
    const facets = facetCounts(QUESTIONS, {
      disciplinas: ["Português"],
      bancas: ["fgv"],
    });
    expect(facets.total).toBe(3);
    // Disciplina ignora o filtro de disciplina, mas respeita banca=fgv.
    expect(facets.disciplina).toEqual({ Português: 3, TI: 1 });
    // Banca ignora o filtro de banca, mas respeita disciplina=Português.
    expect(facets.banca).toEqual({ fgv: 3, cebraspe: 1 });
    expect(facets.ano).toEqual({ "2024": 3 });
    expect(facets.formato).toEqual({ multipla_escolha: 3 });
    expect(facets.assunto).toEqual({ interpretação: 3 });
  });
});

describe("drawQuestions", () => {
  const pool = Array.from({ length: 30 }, (_, i) =>
    makeQuestion({ id: `q${i}`, enunciado: `Questão sintética ${i}` }),
  );

  it("é determinístico com semente e sem repetição", () => {
    const a = drawQuestions(pool, {}, 10, { seed: 42 }).map((q) => q.id);
    const b = drawQuestions(pool, {}, 10, { seed: 42 }).map((q) => q.id);
    const c = drawQuestions(pool, {}, 10, { seed: 7 }).map((q) => q.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(10);
    expect(c).not.toEqual(a);
  });

  it("respeita filtro, excludeIds e o tamanho da fatia", () => {
    const drawn = drawQuestions(QUESTIONS, { disciplinas: ["TI"] }, 10, {
      seed: 1,
      excludeIds: ["ti-ceb-24"],
    });
    expect(drawn.map((q) => q.id)).toEqual(["ti-fgv-22"]);
  });

  it("preferFresh põe não respondidas primeiro", () => {
    const answered = pool.slice(0, 25).map((q) => q.id);
    const drawn = drawQuestions(pool, {}, 5, {
      seed: 3,
      preferFresh: true,
      userState: { answeredIds: answered },
    });
    expect(drawn.every((q) => !answered.includes(q.id))).toBe(true);
  });

  it("agrupa questões do mesmo texto de apoio", () => {
    const drawn = drawQuestions(QUESTIONS, { disciplinas: ["Português"] }, 4, {
      seed: 5,
    });
    const ids = drawn.map((q) => q.id);
    const first = ids.indexOf("pt-fgv-24-apoio");
    const second = ids.indexOf("pt-fgv-24-apoio2");
    expect(Math.abs(first - second)).toBe(1);
  });
});

describe("validateManifest e compareVersions", () => {
  const valid: BankManifest = {
    formatVersion: 1,
    packageVersion: "1.5.5",
    schemaVersion: 1,
    minAppVersion: "6.12.0",
    publishedAt: "2026-12-22T00:00:00.000Z",
    total: 2,
    counts: { disciplina: { TI: 2 }, banca: { fgv: 2 }, ano: { "2024": 2 } },
    parts: [{ name: "questoes.ndjson", sha256: "b".repeat(64), size: 10 }],
  };

  it("aceita manifesto válido e rejeita inválidos com erro claro", () => {
    expect(validateManifest(valid).ok).toBe(true);
    expect(validateManifest(null).ok).toBe(false);
    expect(validateManifest({ ...valid, formatVersion: 2 }).ok).toBe(false);
    const future = validateManifest({ ...valid, schemaVersion: 99 });
    expect(future.ok).toBe(false);
    if (!future.ok) expect(future.error).toContain("atualize o app");
    expect(validateManifest({ ...valid, parts: [] }).ok).toBe(false);
    expect(
      validateManifest({
        ...valid,
        parts: [{ name: "x", sha256: "não-hex", size: 1 }],
      }).ok,
    ).toBe(false);
    expect(
      validateManifest({
        ...valid,
        tombstones: [{ id: "a", status: "sumiu", retiredIn: "1.0" }],
      }).ok,
    ).toBe(false);
  });

  it("compareVersions compara numericamente", () => {
    expect(compareVersions("6.12.0", "6.9.9")).toBe(1);
    expect(compareVersions("6.12", "6.12.0")).toBe(0);
    expect(compareVersions("v1.5.5", "1.5.10")).toBe(-1);
  });

  it("bankQuestionLabel e sha256Hex", async () => {
    expect(bankQuestionLabel({ banca: "fgv", ano: 2024 })).toBe(
      "Base SOE · FGV 2024",
    );
    const data = new TextEncoder().encode("abc");
    expect(await sha256Hex(data)).toBe(
      createHash("sha256").update(data).digest("hex"),
    );
  });
});

// --- pacote sintético -------------------------------------------------------

interface ZipTestEntry {
  name: string;
  data: Buffer;
  method?: 0 | 8;
}

function buildZip(entries: ZipTestEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const method = entry.method ?? 0;
    const stored = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const crc = crc32(new Uint8Array(entry.data));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + stored.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

function syntheticPackage(
  mutate?: (manifest: BankManifest) => void,
  extraEntries: ZipTestEntry[] = [],
  method: 0 | 8 = 0,
): ArrayBuffer {
  const questions = [QUESTIONS[0], QUESTIONS[3]]; // pt-fgv-24 + ti-fgv-22 (com imagem)
  const ndjson = Buffer.from(
    questions.map((q) => JSON.stringify(q)).join("\n") + "\n",
    "utf8",
  );
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const manifest: BankManifest = {
    formatVersion: 1,
    packageVersion: "9.9.9",
    schemaVersion: 1,
    minAppVersion: "6.12.0",
    publishedAt: "2026-12-22T00:00:00.000Z",
    total: questions.length,
    counts: {
      disciplina: { Português: 1, TI: 1 },
      banca: { fgv: 2 },
      ano: { "2024": 1, "2022": 1 },
    },
    parts: [
      {
        name: "questoes.ndjson",
        sha256: createHash("sha256").update(ndjson).digest("hex"),
        size: ndjson.length,
      },
      {
        name: "imagens/ti-fgv-22.png",
        sha256: createHash("sha256").update(image).digest("hex"),
        size: image.length,
      },
    ],
    tombstones: [{ id: "velha-1", status: "expurgada", retiredIn: "9.9.9" }],
  };
  mutate?.(manifest);
  return toArrayBuffer(
    buildZip([
      {
        name: "manifest.json",
        data: Buffer.from(JSON.stringify(manifest), "utf8"),
        method,
      },
      { name: "questoes.ndjson", data: ndjson, method },
      { name: "imagens/ti-fgv-22.png", data: image },
      ...extraEntries,
    ]),
  );
}

describe("parseQuestionPackage", () => {
  it("lê pacote store com imagens e tombstones", async () => {
    const parsed = await parseQuestionPackage(syntheticPackage());
    expect(parsed.manifest.packageVersion).toBe("9.9.9");
    expect(parsed.questions.map((q) => q.id)).toEqual([
      "pt-fgv-24",
      "ti-fgv-22",
    ]);
    expect(parsed.images.get("imagens/ti-fgv-22.png")?.type).toBe("image/png");
    expect(parsed.tombstones).toEqual([
      { id: "velha-1", status: "expurgada", retiredIn: "9.9.9" },
    ]);
  });

  it("lê pacote deflate", async () => {
    const parsed = await parseQuestionPackage(
      syntheticPackage(undefined, [], 8),
    );
    expect(parsed.questions).toHaveLength(2);
  });

  it("rejeita sha256 errado, contagem divergente e arquivo fora do manifesto", async () => {
    await expect(
      parseQuestionPackage(
        syntheticPackage((m) => {
          m.parts[0].sha256 = "0".repeat(64);
        }),
      ),
    ).rejects.toThrow(/sha256/);
    await expect(
      parseQuestionPackage(
        syntheticPackage((m) => {
          m.total = 99;
        }),
      ),
    ).rejects.toThrow(/total diverge/);
    await expect(
      parseQuestionPackage(
        syntheticPackage((m) => {
          m.counts.disciplina = { TI: 2 };
        }),
      ),
    ).rejects.toThrow(/contagem de disciplina/);
    await expect(
      parseQuestionPackage(
        syntheticPackage(undefined, [
          { name: "extra.txt", data: Buffer.from("x") },
        ]),
      ),
    ).rejects.toThrow(/fora do manifesto/);
  });

  it("rejeita zip-slip e caminho absoluto", async () => {
    await expect(
      parseQuestionPackage(
        syntheticPackage(undefined, [
          { name: "../evil.txt", data: Buffer.from("x") },
        ]),
      ),
    ).rejects.toThrow(/zip-slip/);
    await expect(
      parseQuestionPackage(
        syntheticPackage(undefined, [
          { name: "/etc/passwd", data: Buffer.from("x") },
        ]),
      ),
    ).rejects.toThrow(/caminho absoluto/);
  });

  it("rejeita não-zip e manifesto ausente", async () => {
    await expect(
      parseQuestionPackage(toArrayBuffer(Buffer.from("não é zip"))),
    ).rejects.toThrow(/não é um arquivo zip/);
    await expect(
      parseQuestionPackage(
        toArrayBuffer(
          buildZip([{ name: "questoes.ndjson", data: Buffer.from("") }]),
        ),
      ),
    ).rejects.toThrow(/manifest\.json ausente/);
  });
});

describe("extractBankFilterFromText", () => {
  const taxonomy = {
    disciplinas: [
      "TI",
      "Português",
      "Matemática",
      "Raciocínio Lógico",
      "Direito Administrativo",
      "Direito Constitucional",
      "Inglês",
    ],
    assuntos: [
      "interpretação",
      "redes",
      "banco de dados",
      "segurança",
      "licitações",
      "organização",
      "organização do Estado",
      "geral",
    ],
    bancas: [
      "Cebraspe",
      "Cesgranrio",
      "FCC",
      "FGV",
      "IBFC",
      "Quadrix",
      "Vunesp",
    ],
  };

  it("extrai disciplina, banca, ano e quantidade", () => {
    const result = extractBankFilterFromText(
      "me manda 10 questões de português da FGV de 2024",
      taxonomy,
    );
    expect(result?.n).toBe(10);
    expect(result?.filter.disciplinas).toEqual(["Português"]);
    expect(result?.filter.bancas).toEqual(["FGV"]);
    expect(result?.filter.anoMin).toBe(2024);
    expect(result?.filter.anoMax).toBe(2024);
  });

  it("entende variantes: por extenso, intervalo, formato, apelidos", () => {
    const a = extractBankFilterFromText(
      "quero cinco questões de redes do Cespe, certo ou errado, de 2022 a 2025",
      taxonomy,
    );
    expect(a?.n).toBe(5);
    expect(a?.filter.assuntos).toEqual(["redes"]);
    expect(a?.filter.bancas).toEqual(["Cebraspe"]);
    expect(a?.filter.formatos).toEqual(["certo_errado"]);
    expect(a?.filter.anoMin).toBe(2022);
    expect(a?.filter.anoMax).toBe(2025);

    const b = extractBankFilterFromText(
      "treino de informática, múltipla escolha, 20 questões inéditas",
      taxonomy,
    );
    expect(b?.filter.disciplinas).toEqual(["TI"]);
    expect(b?.filter.formatos).toEqual(["multipla_escolha"]);
    expect(b?.filter.status).toBe("nao_respondidas");
    expect(b?.n).toBe(20);

    const c = extractBankFilterFromText(
      "questões de licitações em direito administrativo a partir de 2023",
      taxonomy,
    );
    expect(c?.filter.disciplinas).toEqual(["Direito Administrativo"]);
    expect(c?.filter.assuntos).toEqual(["licitações"]);
    expect(c?.filter.anoMin).toBe(2023);
    expect(c?.filter.anoMax).toBeUndefined();
    expect(c?.n).toBe(10);
  });

  it("assunto específico não arrasta o genérico contido", () => {
    const result = extractBankFilterFromText(
      "15 questões de organização do Estado",
      taxonomy,
    );
    expect(result?.filter.assuntos).toEqual(["organização do Estado"]);
  });

  it("retorna null quando nada é reconhecido", () => {
    expect(
      extractBankFilterFromText("bom dia, tudo bem?", taxonomy),
    ).toBeNull();
    expect(extractBankFilterFromText("", taxonomy)).toBeNull();
  });
});

describe('isCorrectAnswer (B1: gabarito C/E é "Certo"/"Errado")', () => {
  const certo = makeQuestion({
    formato: "certo_errado",
    alternativas: [],
    gabarito: "Certo",
  });
  const errado = makeQuestion({
    formato: "certo_errado",
    alternativas: [],
    gabarito: "Errado",
  });

  it("casa a letra marcada na UI com o gabarito por extenso", () => {
    expect(isCorrectAnswer(certo, "C")).toBe(true);
    expect(isCorrectAnswer(certo, "E")).toBe(false);
    expect(isCorrectAnswer(errado, "E")).toBe(true);
    expect(isCorrectAnswer(errado, "C")).toBe(false);
  });

  it("aceita caixa livre e a forma por extenso dos dois lados", () => {
    expect(isCorrectAnswer(certo, "c")).toBe(true);
    expect(isCorrectAnswer(certo, "Certo")).toBe(true);
    expect(isCorrectAnswer(errado, "errado")).toBe(true);
    // Gabarito legado em letra também casa com a marcação por extenso.
    expect(isCorrectAnswer("C", "Certo")).toBe(true);
    expect(isCorrectAnswer("E", "Errado")).toBe(true);
  });

  it("múltipla escolha compara a letra, sem confundir C/E de alternativa", () => {
    const me = makeQuestion({ gabarito: "B" });
    expect(isCorrectAnswer(me, "B")).toBe(true);
    expect(isCorrectAnswer(me, "b")).toBe(true);
    expect(isCorrectAnswer(me, "C")).toBe(false);
    const meC = makeQuestion({ gabarito: "C" });
    expect(isCorrectAnswer(meC, "C")).toBe(true);
    expect(isCorrectAnswer(meC, "E")).toBe(false);
  });

  it("aceita questão de simulado (correctAnswer) e rejeita vazio", () => {
    expect(isCorrectAnswer({ correctAnswer: "Certo" }, "C")).toBe(true);
    expect(isCorrectAnswer({ correctAnswer: "Errado" }, "C")).toBe(false);
    expect(isCorrectAnswer(certo, "")).toBe(false);
    expect(isCorrectAnswer(certo, null)).toBe(false);
    expect(isCorrectAnswer(certo, undefined)).toBe(false);
    expect(isCorrectAnswer("", "C")).toBe(false);
    expect(isCorrectAnswer(null, "C")).toBe(false);
  });
});
