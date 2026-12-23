/** @vitest-environment node */
/**
 * Frente E (Mentor com a base): bloco de contexto com fonte declarada,
 * micro-sessão determinística, pedido no chat por compreensão geral
 * (variantes não roteirizadas: ordem trocada, sinônimo, número por
 * extenso composto, banca+ano+formato) e prepareAction destravado pela
 * base só quando não há material do tópico. Zero LLM, zero brake novo.
 */
import { describe, expect, it } from "vitest";
import {
  bankSliceCount,
  buildQuestionBankContextBlock,
  buildQuestionBankRoute,
  mapTopicToBankSlice,
  mentorBankMetaFromSettings,
  parseMentorQuestionRequest,
  planBankMicroSession,
  sanitizeMentorBankMeta,
  type MentorBankMeta,
} from "@shared/mentorQuestionBank";
import { planMentorCycle } from "@shared/mentorCycle";
import { buildMentorStudentModel } from "@shared/mentorModel";
import { buildMentorFullContext } from "@shared/mentorContext";
import { buildCatalogCandidates } from "@shared/mentorCatalog";
import { validateManifest } from "@shared/questionBank";
import type { StudentFactDraft } from "@shared/mentorFacts";
import type { MentorStudentModel } from "@shared/mentorModel";

const META: MentorBankMeta = {
  installed: true,
  version: "1.5.5",
  total: 12863,
  ageDays: 12,
  counts: {
    disciplina: {
      TI: 4970,
      Português: 2417,
      "Direito Administrativo": 1690,
      "Direito Constitucional": 1326,
      Inglês: 984,
      Matemática: 932,
      "Raciocínio Lógico": 544,
    },
    banca: { cebraspe: 6000, fgv: 3000, quadrix: 800 },
    ano: { "2024": 2000 },
  },
};

describe("bloco de contexto da base", () => {
  it("instalada: total, versão, idade, contagens e fatia do tópico fraco", () => {
    const block = buildQuestionBankContextBlock(META, [
      { discipline: "Raciocínio Lógico", topic: "Análise Combinatória" },
    ]);
    expect(block).toContain("[fonte: base_questoes]");
    expect(block).toContain("12863 questões");
    expect(block).toContain("versão 1.5.5");
    expect(block).toContain("pacote com 12 dias");
    expect(block).toContain("TI 4970");
    expect(block).toContain("544 questões de Raciocínio Lógico na base");
    expect(block).not.toContain("não importada");
  });

  it("ausente: ausência declarada, sem número inventado", () => {
    for (const meta of [null, undefined, { installed: false }]) {
      const block = buildQuestionBankContextBlock(meta as any);
      expect(block).toContain("base de questões não importada");
      expect(block).toContain("[fonte: base_questoes]");
      expect(block).not.toMatch(/\d+ questões/);
    }
  });

  it("desempenho por origem só com tentativas no input", () => {
    const semDado = buildQuestionBankContextBlock(META);
    expect(semDado).not.toContain("Desempenho por origem");
    const comDado = buildQuestionBankContextBlock(META, [], {
      attempts: [
        { source: "base", answered: true, correct: true },
        { source: "base", answered: true, correct: false },
        { source: "browser", answered: true, correct: true },
        { source: "browser", answered: true, correct: true },
        { source: "browser", answered: true, correct: true },
        { source: "browser", answered: true, correct: false },
        // Pré-teste é diagnóstico, não entra em acurácia.
        { source: "base", answered: true, correct: true, context: "pretest" },
      ],
    });
    expect(comDado).toContain("base própria: 50% em 2 tentativas");
    expect(comDado).toContain("Browser: 75% em 4 tentativas");
  });

  it("contexto completo carrega o bloco e a fonte; sem meta, declara", () => {
    const now = new Date(2026, 11, 22, 12).getTime();
    const comBase = buildMentorFullContext({ now, questionBank: META });
    expect(comBase.questionBank).toMatchObject({
      installed: true,
      version: "1.5.5",
      total: 12863,
    });
    expect(comBase.promptBlock).toContain("[fonte: base_questoes]");
    expect(comBase.promptBlock).toContain("12863 questões");
    expect(
      comBase.sources.find((source) => source.id === "base_questoes"),
    ).toMatchObject({ count: 12863 });

    const semBase = buildMentorFullContext({ now });
    expect(semBase.questionBank?.installed).toBe(false);
    expect(semBase.promptBlock).toContain("base de questões não importada");
    expect(
      semBase.sources.find((source) => source.id === "base_questoes")?.count,
    ).toBe(0);
  });
});

describe("micro-sessão e mapeamento de fatia", () => {
  it("tópico fraco vira rota de treino automático da disciplina", () => {
    const session = planBankMicroSession({
      topicName: "Análise Combinatória",
      disciplineName: "Raciocínio Lógico",
    });
    expect(session.type).toBe("questoes");
    expect(session.n).toBe(5);
    expect(session.filter.disciplinas).toEqual(["Raciocínio Lógico"]);
    expect(session.route).toContain("/questoes?");
    expect(session.route).toContain("disciplina=Racioc%C3%ADnio+L%C3%B3gico");
    expect(session.route).toContain("n=5");
    expect(session.route).toContain("auto=1");
  });

  it("assunto da taxonomia casa por nome normalizado; apelido casa disciplina", () => {
    expect(
      mapTopicToBankSlice({
        topicName: "crase",
        disciplineName: "Português",
        taxonomy: { assuntos: ["Crase", "Regência verbal"] },
      }),
    ).toEqual({ disciplina: "Português", assunto: "Crase" });
    expect(mapTopicToBankSlice({ disciplineName: "D. Adm" })).toEqual({
      disciplina: "Direito Administrativo",
      assunto: undefined,
    });
    // Sem casamento não inventa filtro.
    expect(mapTopicToBankSlice({ topicName: "Astrofísica" })).toEqual({
      disciplina: undefined,
      assunto: undefined,
    });
  });

  it("contagem da fatia: exata numa dimensão, desconhecida combinada", () => {
    expect(bankSliceCount(META, { disciplinas: ["TI"] })).toBe(4970);
    expect(bankSliceCount(META, { bancas: ["FGV"] })).toBe(3000);
    expect(bankSliceCount(META, {})).toBe(12863);
    expect(
      bankSliceCount(META, { disciplinas: ["TI"], bancas: ["FGV"] }),
    ).toBeNull();
    expect(bankSliceCount(META, { assuntos: ["Crase"] })).toBeNull();
    expect(bankSliceCount(null, { disciplinas: ["TI"] })).toBeNull();
    expect(
      bankSliceCount(
        { ...META, counts: { disciplina: { TI: 0 } } },
        { disciplinas: ["TI"], bancas: ["FGV"] },
      ),
    ).toBe(0);
  });
});

describe("pedido no chat (variantes não roteirizadas)", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("ordem trocada: banca e disciplina antes da quantidade por extenso", () => {
    const action = parseMentorQuestionRequest(
      "FGV, português, umas quinze questões pra mim treinar agora",
      taxonomy,
    );
    expect(action?.n).toBe(15);
    expect(action?.filter.disciplinas).toEqual(["Português"]);
    expect(action?.filter.bancas).toEqual(["FGV"]);
    expect(action?.route).toContain("banca=FGV");
    expect(action?.route).toContain("auto=1");
  });

  it("número por extenso composto e sinônimo de questão", () => {
    const action = parseMentorQuestionRequest(
      "quero resolver vinte e cinco itens de direito administrativo da cesgranrio",
      taxonomy,
    );
    expect(action?.n).toBe(25);
    expect(action?.filter.disciplinas).toEqual(["Direito Administrativo"]);
    expect(action?.filter.bancas).toEqual(["Cesgranrio"]);
  });

  it("banca + ano + formato + disciplina, tudo junto", () => {
    const action = parseMentorQuestionRequest(
      "separa 8 questões da quadrix de 2024 de raciocínio lógico, certo ou errado",
      taxonomy,
    );
    expect(action?.n).toBe(8);
    expect(action?.filter).toMatchObject({
      disciplinas: ["Raciocínio Lógico"],
      bancas: ["Quadrix"],
      anoMin: 2024,
      anoMax: 2024,
      formatos: ["certo_errado"],
    });
    expect(action?.route).toContain("anoMin=2024");
    expect(action?.route).toContain("formato=certo_errado");
  });

  it("assunto na frente, apelidos de disciplina e de banca", () => {
    const crase = parseMentorQuestionRequest(
      "crase: manda dez questões aí",
      taxonomy,
    );
    expect(crase?.n).toBe(10);
    expect(crase?.filter.assuntos).toEqual(["Crase"]);

    const adm = parseMentorQuestionRequest(
      "bora fazer questões de d.adm da cespe",
      taxonomy,
    );
    expect(adm?.filter.disciplinas).toEqual(["Direito Administrativo"]);
    expect(adm?.filter.bancas).toEqual(["Cebraspe"]);

    const rl = parseMentorQuestionRequest("me joga um treino de rl", taxonomy);
    expect(rl?.filter.disciplinas).toEqual(["Raciocínio Lógico"]);
  });

  it("intervalo de anos e pedido das erradas", () => {
    const anos = parseMentorQuestionRequest(
      "monta um simulado com questões de TI de 2022 a 2025",
      taxonomy,
    );
    expect(anos?.filter).toMatchObject({
      disciplinas: ["TI"],
      anoMin: 2022,
      anoMax: 2025,
    });

    const erradas = parseMentorQuestionRequest(
      "me manda as questões que eu errei de português",
      taxonomy,
    );
    expect(erradas?.filter.status).toBe("erradas");
    expect(erradas?.filter.disciplinas).toEqual(["Português"]);
  });

  it("relato, explicação e pergunta de desempenho não viram treino", () => {
    expect(
      parseMentorQuestionRequest(
        "errei cinco questões de português ontem",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "explica essa questão de crase pra mim",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "quantas questões de português eu já fiz?",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest("como tá meu acerto em português?", taxonomy),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "vamos ver as questões que eu errei",
        taxonomy,
      ),
    ).toBeNull();
  });
});

describe("prepareAction com e sem base (catálogo)", () => {
  const now = new Date(2026, 11, 22, 12).getTime();
  const model = {
    topics: [
      {
        topicId: 1,
        topicName: "Análise Combinatória",
        disciplineId: 1,
        disciplineName: "Raciocínio Lógico",
        accuracy: 32,
        questionsResolved: 12,
        trend: "caindo",
        overdueRevisions: 0,
        maxOverdueDays: 0,
        errorsLast30: 0,
      },
    ],
    studyWindow: null,
    medianSessionMinutes: null,
    dailyGoalMinutes: 60,
    streak: 0,
    facts: [],
    signals: {},
  } as unknown as MentorStudentModel;
  const fact = (
    attribute: string,
    value: number,
    unit: StudentFactDraft["unit"],
  ): StudentFactDraft => ({
    key: `topic:1|${attribute}|7d`,
    scope: "topic",
    subjectId: 1,
    subjectName: "Análise Combinatória",
    attribute,
    window: "7d",
    value,
    unit,
    samples: 12,
    confidence: 1,
    observedAt: "2026-12-22",
    computedAt: "2026-12-22T12:00:00.000Z",
    source: "topics.performance",
    provenanceIds: [1],
    kind: "raw",
    history: [{ day: "2026-12-22", value }],
    previous: null,
  });
  const facts = [
    fact("accuracy", 32, "pct"),
    fact("questions_resolved", 12, "count"),
  ];
  const topics = [
    {
      id: 1,
      disciplineId: 1,
      name: "Análise Combinatória",
      createdAt: "2026-11-01T10:00:00.000Z",
    },
  ] as any[];

  const accuracyCandidate = (input: { questionBank?: any; errors?: any[] }) =>
    buildCatalogCandidates({
      facts,
      model,
      revisions: [],
      errors: input.errors ?? [],
      attempts: [],
      topics,
      now,
      questionBank: input.questionBank,
    }).find((candidate) => candidate.signalId === "limiar.accuracy.topic.7d");

  it("sem material e sem base, o sinal morre como sempre", () => {
    expect(accuracyCandidate({})).toBeUndefined();
    expect(accuracyCandidate({ questionBank: null })).toBeUndefined();
    expect(
      accuracyCandidate({ questionBank: { installed: false } }),
    ).toBeUndefined();
  });

  it("sem material e com base instalada, ganha micro-sessão da fatia", () => {
    const candidate = accuracyCandidate({ questionBank: META });
    expect(candidate?.prepared.type).toBe("questoes");
    expect(candidate?.prepared.route).toContain("/questoes?");
    expect(candidate?.prepared.route).toContain(
      "disciplina=Racioc%C3%ADnio+L%C3%B3gico",
    );
    expect(candidate?.prepared.route).toContain("auto=1");
    expect(candidate?.prepared.count).toBe(5);
  });

  it("fatia com contagem zero não gera ação da base", () => {
    const empty: MentorBankMeta = {
      ...META,
      counts: { disciplina: { "Raciocínio Lógico": 0 } },
    };
    expect(accuracyCandidate({ questionBank: empty })).toBeUndefined();
  });

  it("com erro no caderno, o material de sempre vem primeiro", () => {
    const candidate = accuracyCandidate({
      questionBank: META,
      errors: [
        {
          id: 77,
          topicId: 1,
          disciplineId: 1,
          createdAt: "2026-12-20T12:00:00.000Z",
        },
      ],
    });
    expect(candidate?.prepared.route).toContain("/question-session");
    expect(
      candidate?.prepared.type === "questoes" &&
        candidate.prepared.questionErrorIds,
    ).toEqual([77]);
  });
});

describe("pedido no chat: negação e pergunta informativa não interceptam", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("negação antes do substantivo/verbo, em ordens variadas", () => {
    for (const text of [
      "não quero questões agora, só conversa",
      "sem treino hoje, me conta outra coisa",
      "nada de questões por enquanto",
      "questões hoje não, obrigado",
      "não vou treinar português agora",
      "nunca me manda simulado sem eu pedir",
      "dispenso questões de TI hoje",
      "não precisa separar itens de crase",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("negação de outra coisa e filtro de status não bloqueiam o pedido", () => {
    const depois = parseMentorQuestionRequest(
      "não errei nenhuma questão ontem, manda umas dez de português",
      taxonomy,
    );
    expect(depois?.n).toBe(10);
    expect(depois?.filter.disciplinas).toEqual(["Português"]);

    const ineditas = parseMentorQuestionRequest(
      "separa questões não respondidas de português",
      taxonomy,
    );
    expect(ineditas?.filter.status).toBe("nao_respondidas");
  });

  it("pergunta quantitativa/de existência sobre a base vai para a conversa", () => {
    for (const text of [
      "quantas questões de TI tem na base?",
      "quantos itens da fgv existem aí?",
      "quero saber quantas questões de português a base tem",
      "tem questões de crase na base?",
      "existe treino de raciocínio lógico aí?",
      "qual o total de questões de direito administrativo?",
      "quanto de português tem importado?",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("quantitativo com verbo de obtenção continua sendo pedido", () => {
    const action = parseMentorQuestionRequest(
      "me manda quantas questões de português tiver, umas doze",
      taxonomy,
    );
    expect(action?.n).toBe(12);
    expect(action?.filter.disciplinas).toEqual(["Português"]);
  });
});

describe("pedido no chat: quantidade e fatia sem substantivo", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("umas/uns + número por extenso ou dígito, com fatia", () => {
    const quinze = parseMentorQuestionRequest(
      "manda aí umas quinze de português da fgv",
      taxonomy,
    );
    expect(quinze?.n).toBe(15);
    expect(quinze?.filter).toMatchObject({
      disciplinas: ["Português"],
      bancas: ["FGV"],
    });

    const doze = parseMentorQuestionRequest(
      "me arruma umas doze de raciocínio lógico",
      taxonomy,
    );
    expect(doze?.n).toBe(12);
    expect(doze?.filter.disciplinas).toEqual(["Raciocínio Lógico"]);

    const digito = parseMentorQuestionRequest(
      "libera uns 18 de TI da quadrix pra mim",
      taxonomy,
    );
    expect(digito?.n).toBe(18);
    expect(digito?.filter.bancas).toEqual(["Quadrix"]);

    const semIndefinida = parseMentorQuestionRequest(
      "quero quinze de português",
      taxonomy,
    );
    expect(semIndefinida?.n).toBe(15);

    const composto = parseMentorQuestionRequest(
      "bota umas trinta e cinco de direito constitucional aí",
      taxonomy,
    );
    expect(composto?.n).toBe(35);
  });

  it("indefinida sem número + fatia + verbo de obtenção, com anos", () => {
    const action = parseMentorQuestionRequest(
      "me arruma umas de português de 2020 a 2022",
      taxonomy,
    );
    expect(action?.filter).toMatchObject({
      disciplinas: ["Português"],
      anoMin: 2020,
      anoMax: 2022,
    });
    expect(action?.n).toBe(10);

    const outra = parseMentorQuestionRequest(
      "pega umas de crase pra eu praticar",
      taxonomy,
    );
    expect(outra?.filter.assuntos).toEqual(["Crase"]);
  });

  it("número solto sem contexto de questões não vira n", () => {
    const action = parseMentorQuestionRequest(
      "quero treinar português por vinte minutos",
      taxonomy,
    );
    expect(action?.n).toBe(10);
  });
});

describe("pedido de simulado", () => {
  const taxonomy = { assuntos: ["Crase"] };

  it("sem quantidade: n=20 rotulado simulado, rota de treino da fatia", () => {
    const action = parseMentorQuestionRequest(
      "me manda um simulado de português",
      taxonomy,
    );
    expect(action?.kind).toBe("simulado");
    expect(action?.n).toBe(20);
    expect(action?.label).toContain("Simulado da base");
    expect(action?.label).toContain("Português");
    expect(action?.route).toContain("n=20");
    expect(action?.route).toContain("auto=1");
  });

  it("com quantidade explícita e banca, respeita o número pedido", () => {
    const action = parseMentorQuestionRequest(
      "monta um simulado de trinta questões de TI da cesgranrio",
      taxonomy,
    );
    expect(action?.kind).toBe("simulado");
    expect(action?.n).toBe(30);
    expect(action?.filter.bancas).toEqual(["Cesgranrio"]);
  });
});

describe("meta da base: sanitização e canal settings -> contexto/ciclo", () => {
  it("sanitize clampa e descarta lixo; ausência continua ausência", () => {
    expect(sanitizeMentorBankMeta(null)).toBeNull();
    expect(sanitizeMentorBankMeta("base")).toBeNull();
    expect(sanitizeMentorBankMeta({ installed: false })).toEqual({
      installed: false,
    });
    const clean = sanitizeMentorBankMeta({
      installed: true,
      version: "1.5.5",
      total: 12863.6,
      ageDays: -3,
      counts: {
        disciplina: { TI: 4970, Ruim: "x", Negativo: -1 },
        banca: { fgv: 3000 },
      },
      extra: "descarta",
    });
    expect(clean?.total).toBe(12864);
    expect(clean?.ageDays).toBeNull();
    expect(clean?.counts?.disciplina).toEqual({ TI: 4970 });
    expect((clean as any)?.extra).toBeUndefined();
    expect(
      mentorBankMetaFromSettings({ questionBankMeta: META }),
    ).toMatchObject({ installed: true, total: 12863 });
    expect(mentorBankMetaFromSettings({})).toBeNull();
    expect(mentorBankMetaFromSettings(null)).toBeNull();
  });

  it("contexto sem injeção explícita lê o meta persistido em settings", () => {
    const now = new Date(2026, 11, 22, 12).getTime();
    const viaSettings = buildMentorFullContext({
      now,
      settings: {
        questionBankMeta: {
          ...META,
          readAt: new Date(now - 3_600_000).toISOString(),
        },
      },
    });
    expect(viaSettings.questionBank?.installed).toBe(true);
    expect(viaSettings.questionBank?.meta?.counts?.disciplina?.TI).toBe(4970);
    expect(viaSettings.promptBlock).toContain("12863 questões");

    // Null explícito (aparelho sem base) não é sobrescrito pelo settings.
    const ausente = buildMentorFullContext({
      now,
      settings: { questionBankMeta: META },
      questionBank: null,
    });
    expect(ausente.questionBank?.installed).toBe(false);
    expect(ausente.promptBlock).toContain("base de questões não importada");
  });

  it("ciclo do catálogo enxerga a base via settings e prepara a micro-sessão", () => {
    const now = new Date(2026, 11, 22, 12).getTime();
    const disciplines = [
      {
        id: 1,
        userId: 1,
        name: "Raciocínio Lógico",
        color: "#f00",
        weight: 1,
        order: 1,
        studyTimeSeconds: 0,
        createdAt: "2026-11-01T10:00:00.000Z",
        updatedAt: "2026-11-01T10:00:00.000Z",
      },
    ] as any[];
    const topics = [
      {
        id: 7,
        userId: 1,
        disciplineId: 1,
        name: "Análise Combinatória",
        order: 7,
        studyDate: "2026-11-01",
        notes: null,
        studyTimeSeconds: 0,
        createdAt: "2026-11-01T10:00:00.000Z",
        updatedAt: "2026-11-01T10:00:00.000Z",
        performance: {
          questionsResolved: 12,
          accuracy: 32,
          incidencia: 0.6,
          correctCount: 4,
          errorCount: 8,
          history: [
            { date: "2026-11-20", accuracy: 32, questionsResolved: 12 },
            { date: "2026-12-07", accuracy: 32, questionsResolved: 12 },
          ],
        },
      },
    ] as any[];
    const run = (settings: any, questionBank?: any) => {
      const model = buildMentorStudentModel({
        topics,
        disciplines,
        revisions: [],
        errors: [],
        settings,
        facts: [],
        now,
      });
      return planMentorCycle({
        topics,
        disciplines,
        revisions: [],
        errors: [],
        settings,
        declaredFacts: [],
        attempts: [],
        model,
        history: [],
        now,
        deliveriesToday: 0,
        questionBank,
      }).candidates.find(
        (candidate) => candidate.signalId === "limiar.accuracy.topic.7d",
      );
    };

    // Sem base em lugar nenhum: sinal sem material morre como sempre.
    expect(run({ theme: "dark" })).toBeUndefined();
    // Meta persistido em settings com readAt fresco (caminho real
    // servidor/celular); velho/sem readAt não confirma (rodada 3).
    const viaSettings = run({
      theme: "dark",
      questionBankMeta: {
        ...META,
        readAt: new Date(now - 3_600_000).toISOString(),
      },
    });
    expect(viaSettings?.prepared.type).toBe("questoes");
    expect(viaSettings?.prepared.route).toContain("/questoes?");
    expect(viaSettings?.prepared.route).toContain("auto=1");
    // Injeção explícita do chamador também funciona e vence o settings.
    expect(run({ theme: "dark" }, META)?.prepared.route).toContain(
      "/questoes?",
    );
    expect(
      run({ theme: "dark", questionBankMeta: META }, null),
    ).toBeUndefined();
  });
});

describe("pedido no chat: negação pós-posta e recusa em qualquer posição", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("exemplos do verificador: substantivo na frente, negação depois", () => {
    for (const text of [
      "questões de português eu não quero, prefiro revisar a teoria",
      "questões de TI não, obrigado",
      "questões de português hoje eu não quero não",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes: dispenso, deixa pra depois, não tô afim, sem, nunca", () => {
    for (const text of [
      "treino de inglês hoje eu dispenso, vou descansar",
      "simulado da fgv agora eu não tô afim",
      "questões de matemática, deixa pra depois",
      "deixa as questões de português pra depois",
      "não estou a fim de questões de português",
      "umas de TI hoje não, prefiro teoria",
      "questões de direito constitucional? nunca",
      "sem questões de inglês por hoje",
      "questões de português, hoje eu não quero",
      "treino de raciocínio lógico agora não",
      "itens da quadrix eu jamais quero hoje",
      "não tô afim de umas de inglês agora",
      "treinar TI hoje eu não vou",
      "quero questões de português não vou fazer agora",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("pedido explícito posterior vence negação de outro objeto", () => {
    const teoria = parseMentorQuestionRequest(
      "não quero teoria, me manda questões de português",
      taxonomy,
    );
    expect(teoria?.filter.disciplinas).toEqual(["Português"]);

    const troca = parseMentorQuestionRequest(
      "não quero questões de TI, quero umas de português",
      taxonomy,
    );
    expect(troca?.n).toBe(10);
    // A fatia negada não entra no filtro/rótulo do pedido positivo.
    expect(troca?.filter.disciplinas).toEqual(["Português"]);
    expect(troca?.label).not.toContain("TI");

    const exclusao = parseMentorQuestionRequest(
      "manda questões de português, não de TI",
      taxonomy,
    );
    expect(exclusao?.filter.disciplinas).toEqual(["Português"]);

    const depois = parseMentorQuestionRequest(
      "manda questões de português, não quero teoria agora",
      taxonomy,
    );
    expect(depois?.filter.disciplinas).toEqual(["Português"]);

    const ineditas = parseMentorQuestionRequest(
      "separa questões não respondidas de inglês",
      taxonomy,
    );
    expect(ineditas?.filter.status).toBe("nao_respondidas");
    expect(ineditas?.filter.disciplinas).toEqual(["Inglês"]);
  });

  it("cancelamento depois do pedido bloqueia", () => {
    expect(
      parseMentorQuestionRequest(
        "manda questões de português, não, deixa pra depois",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest("umas de TI aí, agora não", taxonomy),
    ).toBeNull();
    // Pedido posterior de outro objeto não herda a âncora negada.
    expect(
      parseMentorQuestionRequest(
        "não quero umas de português, quero teoria",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "não quero questões de TI, manda teoria",
        taxonomy,
      ),
    ).toBeNull();
  });
});

describe("pedido no chat: pergunta informativa/opinião não intercepta", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("exemplos do verificador: substantivo+fatia sem verbo de pedido", () => {
    for (const text of [
      "você acha que questões da fgv são mais difíceis que da fcc?",
      "por que as questões da fgv são tão difíceis?",
      "como são as questões de português da quadrix?",
      "as questões de TI da base são de quais anos?",
      "questões certo ou errado valem menos?",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes: qual/quando/vale a pena/devo, mesmo com prática dentro", () => {
    for (const text of [
      "qual banca tem questões de português mais difíceis?",
      "vale a pena treinar questões da quadrix?",
      "você acha que devo resolver questões de TI todo dia?",
      "quando as questões de português da fgv ficam disponíveis?",
      "questões de inglês da cebraspe são de quais anos?",
      "por que questões certo ou errado valem menos?",
      "como faço pra treinar questões de português?",
      "treinar questões de TI é melhor que revisar teoria?",
      "questões da fgv são mais difíceis que as da fcc",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("pergunta com obtenção explícita continua sendo pedido", () => {
    const pode = parseMentorQuestionRequest(
      "pode me mandar questões de português?",
      taxonomy,
    );
    expect(pode?.filter.disciplinas).toEqual(["Português"]);

    const consegue = parseMentorQuestionRequest(
      "consegue separar umas de TI da fgv?",
      taxonomy,
    );
    expect(consegue?.filter).toMatchObject({
      disciplinas: ["TI"],
      bancas: ["FGV"],
    });
    expect(consegue?.n).toBe(10);

    const rola = parseMentorQuestionRequest(
      "rola umas de inglês aí?",
      taxonomy,
    );
    expect(rola?.filter.disciplinas).toEqual(["Inglês"]);
    expect(rola?.n).toBe(10);
  });
});

describe("pedido no chat: umas/uns + fatia", () => {
  const taxonomy = { assuntos: ["Crase", "Regência verbal", "Probabilidade"] };

  it("exemplos do verificador: quero/dá/telegráfico, n padrão 10", () => {
    const ti = parseMentorQuestionRequest("quero umas de TI da fgv", taxonomy);
    expect(ti?.n).toBe(10);
    expect(ti?.filter).toMatchObject({ disciplinas: ["TI"], bancas: ["FGV"] });

    const adm = parseMentorQuestionRequest(
      "quero umas de direito administrativo, certo ou errado, da cebraspe",
      taxonomy,
    );
    expect(adm?.n).toBe(10);
    expect(adm?.filter).toMatchObject({
      disciplinas: ["Direito Administrativo"],
      bancas: ["Cebraspe"],
      formatos: ["certo_errado"],
    });

    const telegrafico = parseMentorQuestionRequest(
      "umas de português aí",
      taxonomy,
    );
    expect(telegrafico?.n).toBe(10);
    expect(telegrafico?.filter.disciplinas).toEqual(["Português"]);

    const da = parseMentorQuestionRequest("me dá umas de inglês", taxonomy);
    expect(da?.n).toBe(10);
    expect(da?.filter.disciplinas).toEqual(["Inglês"]);
  });

  it("variantes: queria/arruma/algumas/telegráfico só de banca ou formato", () => {
    const queria = parseMentorQuestionRequest(
      "queria umas de matemática da quadrix",
      taxonomy,
    );
    expect(queria?.n).toBe(10);
    expect(queria?.filter).toMatchObject({
      disciplinas: ["Matemática"],
      bancas: ["Quadrix"],
    });

    const arruma = parseMentorQuestionRequest(
      "arruma uns de raciocínio lógico aí",
      taxonomy,
    );
    expect(arruma?.filter.disciplinas).toEqual(["Raciocínio Lógico"]);

    const algumas = parseMentorQuestionRequest(
      "algumas de direito constitucional, por favor",
      taxonomy,
    );
    expect(algumas?.n).toBe(10);
    expect(algumas?.filter.disciplinas).toEqual(["Direito Constitucional"]);

    const formato = parseMentorQuestionRequest(
      "me passa umas certo ou errado da cebraspe",
      taxonomy,
    );
    expect(formato?.filter).toMatchObject({
      bancas: ["Cebraspe"],
      formatos: ["certo_errado"],
    });

    const banca = parseMentorQuestionRequest("umas da fgv aí", taxonomy);
    expect(banca?.n).toBe(10);
    expect(banca?.filter.bancas).toEqual(["FGV"]);

    // "Umas" + outro substantivo não é âncora de questões.
    expect(
      parseMentorQuestionRequest(
        "quero umas páginas de português pra ler",
        taxonomy,
      ),
    ).toBeNull();
  });
});

describe("rodada 3: recusa idiomática por classe", () => {
  const taxonomy = {
    assuntos: ["Crase", "Regência verbal", "Probabilidade"],
  };

  it("verbos/expressões de cancelamento ligados a questões bloqueiam", () => {
    for (const text of [
      "para de mandar questões de português",
      "chega de questões de TI",
      "cancela esse treino de português",
      "cancelar o simulado de inglês",
      "esquece as questões de TI",
      "dispensa as questões de matemática",
      "dispensar questões hoje",
      "deixa pra lá as questões de português",
      "eu passo as questões de inglês",
      "passo longe de questões de TI",
      "me poupa de questões de português hoje",
      "sem chance de treino de TI agora",
      "tô de folga de questões hoje",
      "não quero questões",
      "não vou fazer questões de TI",
      "nem pensar em questões de português",
      "esquece isso",
      // Variantes novas da mesma classe:
      "para com isso, nada de simulado",
      "questões de inglês, chega",
      "cancela o envio das questões de português",
      "deixa as questões de TI de lado",
      "nem a pau treino de matemática hoje",
      "estou de folga de simulado essa semana",
      "basta de itens da quadrix por hoje",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("cancelamento depois do pedido bloqueia; troca de fatia treina a nova", () => {
    expect(
      parseMentorQuestionRequest(
        "manda questões de português e cancela",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest("manda questões de TI, chega", taxonomy),
    ).toBeNull();

    const troca = parseMentorQuestionRequest(
      "não manda de TI, manda de português",
      taxonomy,
    );
    expect(troca?.filter.disciplinas).toEqual(["Português"]);
    expect(troca?.label).not.toContain("TI");

    const cancelaTroca = parseMentorQuestionRequest(
      "cancela questões de TI e manda de português",
      taxonomy,
    );
    expect(cancelaTroca?.filter.disciplinas).toEqual(["Português"]);

    const separaTroca = parseMentorQuestionRequest(
      "cancela as de TI e separa umas de português",
      taxonomy,
    );
    expect(separaTroca?.filter.disciplinas).toEqual(["Português"]);
  });

  it("recusa de outro objeto não bloqueia o pedido seguinte", () => {
    for (const [text, disciplina] of [
      ["para de teoria e manda questões de português", "Português"],
      ["chega de teoria, quero questões de inglês", "Inglês"],
      ["esquece a teoria, manda umas de português", "Português"],
      ["me poupa da teoria, manda questões de TI", "TI"],
      ["eu passo a teoria, manda questões de matemática", "Matemática"],
      ["dispensa a teoria e separa questões de inglês", "Inglês"],
      ["deixa a teoria pra lá e manda questões de português", "Português"],
      ["sem chance de teoria agora, só questões de português", "Português"],
      ["nem pensar em teoria, manda questões de TI", "TI"],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.disciplinas, text).toEqual([disciplina]);
    }
    const crase = parseMentorQuestionRequest(
      "sem teoria agora, só questões de crase",
      taxonomy,
    );
    expect(crase?.filter.assuntos).toEqual(["Crase"]);
  });
});

describe("rodada 3: assunto real, status na rota, n solto, meta/futuro", () => {
  // Taxonomia como a da base real: crase vive dentro do assunto composto.
  const taxonomy = {
    assuntos: [
      "concordância/regência/crase",
      "banco de dados",
      "Probabilidade",
      "geral",
    ],
  };

  it("pedido só de assunto gera filtro e rota com assunto", () => {
    const crase = parseMentorQuestionRequest("manda 10 de crase", taxonomy);
    expect(crase?.n).toBe(10);
    expect(crase?.filter.assuntos).toEqual(["concordância/regência/crase"]);
    expect(crase?.filter.disciplinas).toBeUndefined();
    expect(crase?.route).toContain("assunto=concord%C3%A2ncia");
    expect(crase?.route).toContain("n=10");

    const banco = parseMentorQuestionRequest(
      "manda 10 de banco de dados",
      taxonomy,
    );
    expect(banco?.filter.assuntos).toEqual(["banco de dados"]);
    expect(banco?.route).toContain("assunto=banco+de+dados");
  });

  it("assunto/fatia que não existe na base não vira treino genérico", () => {
    for (const text of [
      "manda 10 de astrofísica",
      "quero questões de história",
      "quero umas de botânica",
      "manda questões da caixa",
      "manda 10 de português de astrofísica",
      "questões de astrofísica, manda aí",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Recusar a fatia inexistente e pedir outra continua valendo.
    const troca = parseMentorQuestionRequest(
      "não quero questões de astrofísica, manda português",
      taxonomy,
    );
    expect(troca?.filter.disciplinas).toEqual(["Português"]);
  });

  it("status entra no filtro, no rótulo e na rota", () => {
    const erradas = parseMentorQuestionRequest(
      "manda as erradas de português",
      taxonomy,
    );
    expect(erradas?.filter.status).toBe("erradas");
    expect(erradas?.route).toContain("status=erradas");
    expect(erradas?.label).toContain("erradas");

    const favoritas = parseMentorQuestionRequest(
      "manda questões favoritas de TI",
      taxonomy,
    );
    expect(favoritas?.filter.status).toBe("favoritas");
    expect(favoritas?.route).toContain("status=favoritas");

    const respondidas = parseMentorQuestionRequest(
      "quero as respondidas de português",
      taxonomy,
    );
    expect(respondidas?.filter.status).toBe("respondidas");
    expect(respondidas?.route).toContain("status=respondidas");

    // Nunca + experiência é status, não negação.
    for (const text of [
      "manda questões que eu nunca respondi de português",
      "manda questões que eu nunca vi",
      "questões que eu nunca respondi, manda aí",
      "separa questões não respondidas de inglês",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.status, text).toBe("nao_respondidas");
      expect(action?.route, text).toContain("status=nao_respondidas");
    }

    expect(
      buildQuestionBankRoute({ disciplinas: ["TI"], status: "erradas" }, 5),
    ).toContain("status=erradas");
    expect(buildQuestionBankRoute({ status: "todas" }, 5)).not.toContain(
      "status=",
    );
  });

  it("n solto com fatia/pedido é reconhecido; duração não é n", () => {
    const cebraspe = parseMentorQuestionRequest(
      "separa 8 da cebraspe",
      taxonomy,
    );
    expect(cebraspe?.n).toBe(8);
    expect(cebraspe?.filter.bancas).toEqual(["Cebraspe"]);

    const fgv = parseMentorQuestionRequest(
      "treino de português da fgv, 15",
      taxonomy,
    );
    expect(fgv?.n).toBe(15);
    expect(fgv?.filter).toMatchObject({
      disciplinas: ["Português"],
      bancas: ["FGV"],
    });

    expect(
      parseMentorQuestionRequest("treino de português da fgv, quinze", taxonomy)
        ?.n,
    ).toBe(15);
    expect(
      parseMentorQuestionRequest("separa oito da cebraspe", taxonomy)?.n,
    ).toBe(8);
    expect(parseMentorQuestionRequest("erradas, 15", taxonomy)?.n).toBe(15);
    expect(
      parseMentorQuestionRequest(
        "manda questões de português, 15 minutos",
        taxonomy,
      )?.n,
    ).toBe(10);
  });

  it("meta e futuro sem pedido imediato não interceptam agora", () => {
    for (const text of [
      "quero melhorar em questões de inglês",
      "amanhã eu quero questões de TI",
      "quero ficar bom em questões de inglês",
      "minha meta é resolver questões de TI todo dia",
      "semana que vem eu quero questões de português",
      "mais tarde me manda questões de TI",
      "depois eu quero umas de inglês",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Pedido imediato na mesma conversa vence meta/futuro.
    expect(
      parseMentorQuestionRequest(
        "quero melhorar em inglês, manda questões agora",
        taxonomy,
      )?.filter.disciplinas,
    ).toEqual(["Inglês"]);
    expect(
      parseMentorQuestionRequest(
        "amanhã eu quero questões, mas manda umas de TI agora",
        taxonomy,
      )?.filter.disciplinas,
    ).toEqual(["TI"]);
    expect(
      parseMentorQuestionRequest(
        "manda questões pra eu melhorar em inglês",
        taxonomy,
      )?.filter.disciplinas,
    ).toEqual(["Inglês"]);
  });

  it("meta da base carrega assuntos; manifesto aceita counts.assunto opcional", () => {
    const clean = sanitizeMentorBankMeta({
      installed: true,
      version: "1.5.5",
      total: 12863,
      counts: {
        disciplina: { Português: 2417 },
        assunto: { "concordância/regência/crase": 125, geral: 1793 },
      },
    });
    expect(clean?.counts?.assunto).toEqual({
      "concordância/regência/crase": 125,
      geral: 1793,
    });
    expect(clean?.assuntos).toContain("concordância/regência/crase");

    const manifest = {
      formatVersion: 1,
      packageVersion: "1.5.5",
      schemaVersion: 1,
      minAppVersion: "6.13.0",
      publishedAt: "2026-12-22T00:00:00.000Z",
      total: 2,
      counts: {
        disciplina: { TI: 2 },
        banca: { fgv: 2 },
        ano: { "2024": 2 },
      },
      parts: [{ name: "questoes.ndjson", sha256: "a".repeat(64), size: 10 }],
    };
    // Pacote antigo sem counts.assunto continua válido.
    expect(validateManifest(manifest).ok).toBe(true);
    expect(
      validateManifest({
        ...manifest,
        counts: { ...manifest.counts, assunto: { geral: 2 } },
      }).ok,
    ).toBe(true);
    expect(
      validateManifest({
        ...manifest,
        counts: { ...manifest.counts, assunto: { geral: "dois" } },
      }).ok,
    ).toBe(false);
  });
});

describe("rodada 4: exclusão de fatia e status por composição", () => {
  const taxonomy = {
    assuntos: [
      "concordância/regência/crase",
      "Sintaxe",
      "Estatística",
      "Redes",
      "Nuvem",
      "banco de dados",
      "dados/BI",
      "Probabilidade",
    ],
  };

  it("nada de/sem/menos X + pedido de Y exclui X, em qualquer ordem", () => {
    // Exemplo do verificador: a recusada não treina, não rotula, não roteia.
    const exemplo = parseMentorQuestionRequest(
      "nada de matemática hoje, mas manda 10 de português",
      taxonomy,
    );
    expect(exemplo?.filter.disciplinas).toEqual(["Português"]);
    expect(exemplo?.n).toBe(10);
    expect(exemplo?.label).not.toContain("Matemática");
    expect(exemplo?.route).not.toContain("Matem");

    for (const [text, disciplinas, n] of [
      ["manda 10 de português, nada de matemática", ["Português"], 10],
      ["sem matemática hoje, manda 10 de português", ["Português"], 10],
      ["manda 10 de português sem matemática", ["Português"], 10],
      ["menos matemática, manda 10 de português", ["Português"], 10],
      ["manda 10 de português, menos matemática", ["Português"], 10],
      ["sem inglês hoje, separa 9 de matemática", ["Matemática"], 9],
      ["separa 9 de matemática, sem inglês", ["Matemática"], 9],
      [
        "nada de direito constitucional hoje, manda 10 de direito administrativo",
        ["Direito Administrativo"],
        10,
      ],
      [
        "manda 10 de direito administrativo, nada de direito constitucional",
        ["Direito Administrativo"],
        10,
      ],
      ["quero português sem crase nem sintaxe, manda 10", ["Português"], 10],
      [
        "questões de português sem matemática nem inglês, manda aí",
        ["Português"],
        10,
      ],
      ["manda português, não quero matemática", ["Português"], 10],
      ["manda português e matemática, nada de matemática", ["Português"], 10],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.disciplinas, text).toEqual([...disciplinas]);
      expect(action?.n, text).toBe(n);
    }

    // Banca e assunto negados idem.
    for (const text of [
      "nada de fgv hoje, manda 10 de português da cebraspe",
      "manda 10 de português da cebraspe, nada de fgv",
      "nada de quadrix, quero 12 de inglês da fgv",
      "quero 12 de inglês da fgv, nada de quadrix",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.bancas, text).toHaveLength(1);
      expect(action?.label, text).not.toContain(
        text.includes("quadrix") ? "Quadrix" : "FGV",
      );
    }
    for (const [text, assunto, n] of [
      ["menos crase hoje, quero 8 de sintaxe", "Sintaxe", 8],
      ["quero 8 de sintaxe, menos crase", "Sintaxe", 8],
      ["menos probabilidade, manda 7 de estatística", "Estatística", 7],
      ["manda 7 de estatística menos probabilidade", "Estatística", 7],
      ["sem banco de dados, manda 6 de redes", "Redes", 6],
      ["manda 6 de redes sem banco de dados", "Redes", 6],
      ["de crase nada, manda 8 de sintaxe", "Sintaxe", 8],
      ["manda 8 de sintaxe, crase nada", "Sintaxe", 8],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([assunto]);
      expect(action?.n, text).toBe(n);
    }

    // Exclusão sozinha, sem pedido de outra fatia, não vira treino.
    for (const text of [
      "nada de matemática hoje",
      "menos matemática hoje",
      "sem inglês por hoje",
      "questões de português, cancela",
      "manda português, não quero português",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("refazer/revisar/traz/pega + relativa 'que eu errei' é status erradas", () => {
    for (const [text, filter, n] of [
      [
        "traz as que eu já errei de português, umas 10",
        { disciplinas: ["Português"], status: "erradas" },
        10,
      ],
      [
        "quero refazer as que errei de sintaxe",
        { assuntos: ["Sintaxe"], status: "erradas" },
        10,
      ],
      [
        "bora refazer o que eu errei de português",
        { disciplinas: ["Português"], status: "erradas" },
        10,
      ],
      [
        "pega as que eu chutei e errei de sintaxe",
        { assuntos: ["Sintaxe"], status: "erradas" },
        10,
      ],
      [
        "separa as que eu já errei de matemática, umas 9",
        { disciplinas: ["Matemática"], status: "erradas" },
        9,
      ],
      [
        "quero refazer o que errei de probabilidade",
        { assuntos: ["Probabilidade"], status: "erradas" },
        10,
      ],
      [
        "bora revisar as que eu chutei e errei de inglês",
        { disciplinas: ["Inglês"], status: "erradas" },
        10,
      ],
      [
        "traz as que errei da fgv, 7",
        { bancas: ["FGV"], status: "erradas" },
        7,
      ],
      [
        "pega o que eu já errei de redes e manda 5",
        { assuntos: ["Redes"], status: "erradas" },
        5,
      ],
      [
        "refazer as que eu errei de português, 8 só",
        { disciplinas: ["Português"], status: "erradas" },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toMatchObject(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.route, text).toContain("status=erradas");
    }

    // Relato/explicação/teoria com os mesmos verbos não intercepta.
    for (const text of [
      "errei as de português ontem",
      "explica as que eu errei de sintaxe",
      "quero revisar a teoria de sintaxe",
      "bora revisar teoria",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("'inédita' singular mantém status nao_respondidas", () => {
    for (const [text, assunto, n] of [
      ["quero só questão inédita de redes, umas 7", "Redes", 7],
      ["manda questão inédita de nuvem, 6", "Nuvem", 6],
      ["manda só questão inédita de probabilidade, umas 9", "Probabilidade", 9],
      ["separa uma inédita de redes", "Redes", 1],
      ["quero item inédito de nuvem, 3", "Nuvem", 3],
      ["manda questões inéditas de sintaxe, 6", "Sintaxe", 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([assunto]);
      expect(action?.filter.status, text).toBe("nao_respondidas");
      expect(action?.route, text).toContain("status=nao_respondidas");
      expect(action?.n, text).toBe(n);
    }
  });

  it("negação contrastiva treina só a fatia afirmada", () => {
    const exemplo = parseMentorQuestionRequest(
      "não é matemática que eu quero, é estatística: manda 11",
      taxonomy,
    );
    expect(exemplo?.filter).toEqual({ assuntos: ["Estatística"] });
    expect(exemplo?.n).toBe(11);
    expect(exemplo?.label).not.toContain("Matemática");

    for (const [text, filter, n] of [
      [
        "não é inglês que eu quero, é português: manda 13",
        { disciplinas: ["Português"] },
        13,
      ],
      [
        "não é quadrix que eu quero, é fgv, manda 10 de TI",
        { disciplinas: ["TI"], bancas: ["FGV"] },
        10,
      ],
      [
        "é sintaxe que eu quero, não crase: manda 9",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "não é de matemática que eu quero, é de estatística, manda 11",
        { assuntos: ["Estatística"] },
        11,
      ],
      [
        "não é matemática, é estatística: manda 11 questões",
        { assuntos: ["Estatística"] },
        11,
      ],
      [
        "não é matemática que eu quero, é estatística",
        { assuntos: ["Estatística"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toMatchObject(filter);
      expect(action?.n, text).toBe(n);
    }
    // Correção sem desejo nem pedido, e afirmada fora da base: conversa.
    expect(
      parseMentorQuestionRequest("não é matemática, é estatística", taxonomy),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "não é matemática que eu quero, é astrofísica: manda 11",
        taxonomy,
      ),
    ).toBeNull();
  });

  it("menores: dúzia, 'só' junto ao número, assunto contido fora do rótulo", () => {
    for (const [text, n] of [
      ["manda uma dúzia de português", 12],
      ["quero uma dúzia de questões de TI", 12],
      ["separa uma dúzia de inglês", 12],
      ["quero meia dúzia de questões de matemática", 6],
      ["manda duas dúzias de português", 24],
      ["manda questões de TI, uma dúzia", 12],
      ["uma dúzia de sintaxe aí", 12],
      ["manda questões de português, 5 só", 5],
      ["manda questões de português só 5", 5],
      ["manda questões de inglês, 7 só", 7],
      ["manda questões de inglês só sete", 7],
      ["manda questões de inglês, sete só", 7],
    ] as const) {
      expect(parseMentorQuestionRequest(text, taxonomy)?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest("manda uma dúzia de ovos", taxonomy),
    ).toBeNull();

    // "banco de dados" não lista dados/BI junto; pedir os dois mantém.
    const banco = parseMentorQuestionRequest(
      "manda 10 de banco de dados",
      taxonomy,
    );
    expect(banco?.filter.assuntos).toEqual(["banco de dados"]);
    expect(banco?.label).not.toContain("dados/BI");
    expect(
      parseMentorQuestionRequest("manda 10 de banco de dados e dados", taxonomy)
        ?.filter.assuntos,
    ).toEqual(["banco de dados", "dados/BI"]);
    expect(
      parseMentorQuestionRequest("manda 10 de BI", taxonomy)?.filter.assuntos,
    ).toEqual(["dados/BI"]);

    // Formato certo/errado não vira status erradas pelo singular.
    const formato = parseMentorQuestionRequest(
      "manda questões certo ou errado de português",
      taxonomy,
    );
    expect(formato?.filter.formatos).toEqual(["certo_errado"]);
    expect(formato?.filter.status).toBeUndefined();
  });
});

describe("rodada 5: exclusão por verbo comum, favoritei/marcadas, prefiro, delas", () => {
  const taxonomy = {
    assuntos: [
      "concordância/regência/crase",
      "Sintaxe",
      "Morfologia",
      "Estatística",
      "Redes",
      "Nuvem",
      "banco de dados",
      "Probabilidade",
    ],
  };

  it("pula/evita/tira/deixa de fora abrem span de exclusão igual nada de/sem", () => {
    // Exemplos do verificador.
    const exemplo = parseMentorQuestionRequest(
      "manda 9 de português mas pula a parte de sintaxe",
      taxonomy,
    );
    expect(exemplo?.n).toBe(9);
    expect(exemplo?.filter).toEqual({ disciplinas: ["Português"] });
    expect(exemplo?.label).not.toContain("Sintaxe");
    expect(exemplo?.route).not.toContain("Sintaxe");

    const soMorfologia = parseMentorQuestionRequest(
      "pula sintaxe e manda 9 de morfologia",
      taxonomy,
    );
    expect(soMorfologia?.n).toBe(9);
    expect(soMorfologia?.filter).toEqual({ assuntos: ["Morfologia"] });

    for (const [text, filter, n] of [
      // Formas do verbo e ordens ao redor do pedido.
      [
        "manda 9 de português pulando sintaxe",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "manda 9 de português, pular sintaxe",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "pular a parte de sintaxe e mandar 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "pulando a parte de sintaxe, manda 9 de português",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "pula esse assunto de sintaxe e manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "pula as questões de sintaxe, manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "manda 9 de português e pula sintaxe",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "manda 9 de português mas pula matemática",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "evita sintaxe e manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "manda 9 de português evitando sintaxe",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "manda 9 de português, evita a sintaxe",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "evitando a parte de sintaxe, manda 9 de português",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "evita cebraspe, manda 10 de português da fgv",
        { disciplinas: ["Português"], bancas: ["FGV"] },
        10,
      ],
      ["manda 10 da fgv evitando cebraspe", { bancas: ["FGV"] }, 10],
      [
        "tira sintaxe disso e manda 9 de português",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "manda 9 de português tirando sintaxe disso",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "tira disso sintaxe, manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "tira a fgv disso, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "deixa sintaxe de fora e manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "manda 9 de português, deixa sintaxe de fora",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "deixa de fora a sintaxe, manda 9 de morfologia",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "manda 9 de morfologia deixando sintaxe de fora",
        { assuntos: ["Morfologia"] },
        9,
      ],
      [
        "deixa a fgv de fora, manda 10 de português da cebraspe",
        { disciplinas: ["Português"], bancas: ["Cebraspe"] },
        10,
      ],
      ["manda 9 de português fora sintaxe", { disciplinas: ["Português"] }, 9],
      // Coordenação sob a mesma exclusão exclui as duas fatias.
      [
        "quero 9 de português pulando matemática e inglês",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "manda 9 de português, pula sintaxe e matemática",
        { disciplinas: ["Português"] },
        9,
      ],
      [
        "pula sintaxe, evita matemática, manda 9 de português",
        { disciplinas: ["Português"] },
        9,
      ],
      // Fatia excluída fora da base não bloqueia o pedido da outra.
      [
        "manda 9 de português pula a parte de astrofísica",
        { disciplinas: ["Português"] },
        9,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }

    // Exclusão sozinha, sem pedido de outra fatia, não vira treino.
    for (const text of [
      "pula a parte de sintaxe",
      "pula questões de português",
      "evita sintaxe",
      "evita questões de português hoje",
      "tira sintaxe disso",
      "deixa sintaxe de fora",
      "deixa questões de português de fora",
      "tira uma dúvida de sintaxe pra mim",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Verbo de exclusão com outro objeto não bloqueia o pedido seguinte.
    expect(
      parseMentorQuestionRequest(
        "pula essa parte, manda 9 de português",
        taxonomy,
      )?.filter.disciplinas,
    ).toEqual(["Português"]);
    expect(
      parseMentorQuestionRequest("evita teoria, manda 9 de português", taxonomy)
        ?.filter.disciplinas,
    ).toEqual(["Português"]);
  });

  it("sem ser da/de, que não seja da/de e qualquer banca menos X", () => {
    const exemplo = parseMentorQuestionRequest(
      "quero questões de português sem ser da cebraspe, manda 10",
      taxonomy,
    );
    expect(exemplo?.n).toBe(10);
    expect(exemplo?.filter).toEqual({ disciplinas: ["Português"] });
    expect(exemplo?.label).not.toContain("Cebraspe");

    for (const [text, filter, n] of [
      [
        "manda 10 de português sem ser de sintaxe",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "sem ser cebraspe, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "sem ser da banca cebraspe, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português que não seja da cebraspe",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 questões que não sejam de sintaxe, de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "que não seja cebraspe, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "desde que não seja cebraspe, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, que não seja sintaxe",
        { disciplinas: ["Português"] },
        10,
      ],
      // Qualquer banca/disciplina/assunto menos X não vira null.
      [
        "quero 10 de português de qualquer banca menos cebraspe",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, qualquer banca menos fgv",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "qualquer banca menos cebraspe, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      ["manda questões de qualquer banca menos cebraspe", {}, 10],
      ["manda 10 de qualquer banca menos cebraspe", {}, 10],
      ["manda 10 de qualquer disciplina menos matemática", {}, 10],
      ["quero questões de qualquer disciplina menos matemática", {}, 10],
      [
        "de qualquer banca menos cebraspe, 10 de português aí",
        { disciplinas: ["Português"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest("sem ser da cebraspe", taxonomy),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest("qualquer banca menos cebraspe", taxonomy),
    ).toBeNull();
  });

  it("'que eu favoritei' e marcadas são status favoritas", () => {
    const exemplo = parseMentorQuestionRequest(
      "manda as que eu favoritei de redes",
      taxonomy,
    );
    expect(exemplo?.filter).toEqual({
      assuntos: ["Redes"],
      status: "favoritas",
    });
    expect(exemplo?.route).toContain("status=favoritas");
    expect(exemplo?.label).toContain("favoritas");

    for (const [text, filter, n] of [
      [
        "manda as que eu favoritei de redes, 6",
        { assuntos: ["Redes"], status: "favoritas" },
        6,
      ],
      [
        "separa as que favoritei de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "manda as que eu favoritei da fgv, 6",
        { bancas: ["FGV"], status: "favoritas" },
        6,
      ],
      [
        "manda as que eu marquei de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "minhas marcadas de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "manda minhas marcadas de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "quero as marcadas de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "manda 5 marcadas de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        5,
      ],
      [
        "marcadas de redes, manda 5",
        { assuntos: ["Redes"], status: "favoritas" },
        5,
      ],
      [
        "manda minhas favoritadas de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "minhas marcadas da fgv, manda 6",
        { bancas: ["FGV"], status: "favoritas" },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.route, text).toContain("status=favoritas");
    }
    // Relato/explicação com os mesmos verbos não intercepta.
    for (const text of [
      "explica as que eu favoritei de redes",
      "favoritei questões de redes ontem",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("'prefiro 7 de estatística' é pedido; preferência sem âncora é opinião", () => {
    const exemplo = parseMentorQuestionRequest(
      "prefiro 7 de estatística",
      taxonomy,
    );
    expect(exemplo?.n).toBe(7);
    expect(exemplo?.filter).toEqual({ assuntos: ["Estatística"] });

    for (const [text, filter, n] of [
      ["prefiro sete de estatística", { assuntos: ["Estatística"] }, 7],
      ["eu prefiro 7 de estatística hoje", { assuntos: ["Estatística"] }, 7],
      ["prefiro 7 questões de estatística", { assuntos: ["Estatística"] }, 7],
      ["prefiro questões de estatística", { assuntos: ["Estatística"] }, 10],
      ["prefiro umas de redes aí", { assuntos: ["Redes"] }, 10],
      [
        "prefiro as erradas de redes",
        { assuntos: ["Redes"], status: "erradas" },
        10,
      ],
      [
        "prefiro as marcadas de redes, 6",
        { assuntos: ["Redes"], status: "favoritas" },
        6,
      ],
      // Comparativo: a alternativa depois do "a" fica fora.
      [
        "prefiro 7 de estatística a probabilidade",
        { assuntos: ["Estatística"] },
        7,
      ],
      [
        "prefiro 7 de estatística sem probabilidade",
        { assuntos: ["Estatística"] },
        7,
      ],
      [
        "evita probabilidade, prefiro 7 de estatística",
        { assuntos: ["Estatística"] },
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    for (const text of [
      "prefiro português a matemática",
      "prefiro teoria a questões de português",
      "prefiro teoria",
      "prefiro revisar a teoria de sintaxe",
      "não prefiro 7 de estatística, manda matemática",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      if (text.startsWith("não")) {
        // A fatia recusada não vaza para o pedido seguinte.
        expect(action?.filter.disciplinas, text).toEqual(["Matemática"]);
      } else {
        expect(action, text).toBeNull();
      }
    }
  });

  it("'5 delas' é quantidade, com ou sem fatia nova", () => {
    for (const [text, filter, n] of [
      [
        "manda questões de português, 5 delas",
        { disciplinas: ["Português"] },
        5,
      ],
      [
        "manda questões de português, cinco delas",
        { disciplinas: ["Português"] },
        5,
      ],
      ["quero questões de redes, 5 delas só", { assuntos: ["Redes"] }, 5],
      ["5 delas", {}, 5],
      ["5 delas aí", {}, 5],
      ["manda 5 delas", {}, 5],
      ["quero cinco delas", {}, 5],
      ["separa 5 delas de português", { disciplinas: ["Português"] }, 5],
      ["5 delas de redes aí", { assuntos: ["Redes"] }, 5],
      ["manda uma delas de português", { disciplinas: ["Português"] }, 1],
      ["prefiro 5 delas de redes", { assuntos: ["Redes"] }, 5],
      // Depois de outra quantidade, revisa o pedido.
      [
        "manda 10 de português, pula sintaxe, 5 delas",
        { disciplinas: ["Português"] },
        5,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    for (const text of ["5 delas são difíceis", "errei 5 delas ontem"]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });
});

describe("rodada 6: inversões restantes (lista, status, ano, incluir, prefiro)", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "banco de dados",
      "dados/BI",
      "Sintaxe",
      "Morfologia",
      "Estatística",
      "Probabilidade",
    ],
  };

  it("lista com vírgulas sob exclusão exclui todos os itens", () => {
    // Exemplos do verificador.
    const exemplo = parseMentorQuestionRequest(
      "pula redes, segurança e nuvem, manda 8 de banco de dados",
      taxonomy,
    );
    expect(exemplo?.n).toBe(8);
    expect(exemplo?.filter).toEqual({ assuntos: ["banco de dados"] });
    expect(exemplo?.label).not.toContain("Redes");
    expect(exemplo?.label).not.toContain("Segurança");
    expect(exemplo?.label).not.toContain("Nuvem");
    expect(exemplo?.route).not.toContain("Redes");

    const tambem = parseMentorQuestionRequest(
      "pula redes e também segurança, manda 6 de nuvem",
      taxonomy,
    );
    expect(tambem?.n).toBe(6);
    expect(tambem?.filter).toEqual({ assuntos: ["Nuvem"] });

    for (const [text, filter, n] of [
      [
        "pula redes, segurança, nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "manda 8 de banco de dados, pula redes, segurança e nuvem",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "sem redes, segurança e nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "nada de redes, segurança e nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "menos redes, segurança e nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "evita redes, segurança, nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "deixa redes, segurança e nuvem de fora, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "não quero redes, segurança e nuvem, manda 8 de banco de dados",
        { assuntos: ["banco de dados"] },
        8,
      ],
      [
        "dispenso redes, segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "pula matemática, inglês e português, manda 8 de TI",
        { disciplinas: ["TI"] },
        8,
      ],
      [
        "pula fgv, cebraspe e quadrix, manda 8 de português da cesgranrio",
        { disciplinas: ["Português"], bancas: ["Cesgranrio"] },
        8,
      ],
      // Lista de status/ano sob a mesma exclusão também exclui todos.
      [
        "pula as erradas, as favoritas, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "sem 2020, 2021, manda 10 de português de 2022",
        { disciplinas: ["Português"], anoMin: 2022, anoMax: 2022 },
        10,
      ],
      [
        "pula redes, também segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Fragmento com substantivo/quantidade depois da exclusão é
      // pedido novo, não item da lista.
      ["pula redes, questões de nuvem, manda 8", { assuntos: ["Nuvem"] }, 8],
      [
        "de qualquer banca menos cebraspe, 10 de português aí",
        { disciplinas: ["Português"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }

    // Lista excluída sozinha não vira treino; lista pedida treina tudo.
    expect(
      parseMentorQuestionRequest("pula redes, segurança e nuvem", taxonomy),
    ).toBeNull();
    const pedida = parseMentorQuestionRequest(
      "manda redes, segurança e nuvem, 8",
      taxonomy,
    );
    expect(pedida?.n).toBe(8);
    expect(pedida?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Segurança", "Nuvem"]),
    );
  });

  it("exclusão de status não inverte: treina sem esse status", () => {
    // Exemplos do verificador.
    for (const text of [
      "manda 10 de português, pula as erradas",
      "manda 10 de português, sem as erradas",
      "manda 10 de português, evitando as que eu errei",
      "manda 10 de português, pula as favoritas",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.n, text).toBe(10);
      expect(action?.filter, text).toEqual({ disciplinas: ["Português"] });
      expect(action?.route, text).not.toContain("status=");
    }

    for (const [text, filter, n] of [
      [
        "manda 10 de português sem as erradas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "sem as erradas, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, sem favoritas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, nada de erradas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, menos as favoritas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, exceto as marcadas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, fora as respondidas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, não quero as erradas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, dispenso as favoritas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, nem erradas nem favoritas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, pula as que eu errei e as favoritas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, evitando as que eu nunca respondi",
        { disciplinas: ["Português"] },
        10,
      ],
      // Outro status pedido permanece; o excluído não entra junto.
      [
        "manda as favoritas de português, pula as erradas",
        { disciplinas: ["Português"], status: "favoritas" },
        10,
      ],
      [
        "manda as não respondidas de português, pula as erradas",
        { disciplinas: ["Português"], status: "nao_respondidas" },
        10,
      ],
      [
        "pula as erradas, manda as favoritas de português",
        { disciplinas: ["Português"], status: "favoritas" },
        10,
      ],
      // Mesmo status excluído depois do pedido sai do filtro; pedido de
      // novo depois da exclusão entra (última menção decide).
      [
        "manda as erradas de português, pula as erradas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "pula as erradas, manda as erradas de português",
        { disciplinas: ["Português"], status: "erradas" },
        10,
      ],
      // Status excluído com fatia não vaza a fatia dele.
      [
        "manda 10 de nuvem, pula as erradas de redes",
        { assuntos: ["Nuvem"] },
        10,
      ],
      [
        "sem as erradas de português, manda 10 de nuvem",
        { assuntos: ["Nuvem"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });

  it("exclusão de ano não inverte: não filtra o ano excluído", () => {
    // Exemplos do verificador.
    for (const text of [
      "manda 10 de português sem ser de 2020",
      "manda 10 de português que não seja de 2020",
      "manda 10 de português, mas não de 2020",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.n, text).toBe(10);
      expect(action?.filter, text).toEqual({ disciplinas: ["Português"] });
      expect(action?.route, text).not.toContain("2020");
      expect(action?.label, text).not.toContain("2020");
    }

    for (const [text, filter, n] of [
      [
        "sem ser de 2020, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      ["manda 10 de português, sem 2020", { disciplinas: ["Português"] }, 10],
      [
        "manda 10 de português, nada de 2020",
        { disciplinas: ["Português"] },
        10,
      ],
      ["manda 10 de português, evita 2020", { disciplinas: ["Português"] }, 10],
      [
        "manda 10 de português, não quero de 2020",
        { disciplinas: ["Português"] },
        10,
      ],
      // Outro ano pedido permanece, nas duas ordens.
      [
        "manda 10 de português de 2021, sem ser de 2020",
        { disciplinas: ["Português"], anoMin: 2021, anoMax: 2021 },
        10,
      ],
      [
        "sem ser de 2020, manda 10 de português de 2021",
        { disciplinas: ["Português"], anoMin: 2021, anoMax: 2021 },
        10,
      ],
      [
        "manda 10 de português de 2022, mas não de 2020 nem de 2021",
        { disciplinas: ["Português"], anoMin: 2022, anoMax: 2022 },
        10,
      ],
      // Intervalo estreita na ponta excluída; buraco no meio fica sem ano.
      [
        "manda 10 de português de 2020 a 2022, mas não de 2020",
        { disciplinas: ["Português"], anoMin: 2021, anoMax: 2022 },
        10,
      ],
      [
        "manda 10 de português de 2020 a 2022, sem ser de 2022",
        { disciplinas: ["Português"], anoMin: 2020, anoMax: 2021 },
        10,
      ],
      [
        "manda 10 de português de 2020 a 2022, mas não de 2021",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português desde 2020, sem ser de 2020",
        { disciplinas: ["Português"], anoMin: 2021 },
        10,
      ],
      [
        "manda 10 de português até 2022, sem ser de 2022",
        { disciplinas: ["Português"], anoMax: 2021 },
        10,
      ],
      // Ano pedido de novo depois da exclusão entra.
      [
        "sem ser de 2020, manda 10 de português de 2020",
        { disciplinas: ["Português"], anoMin: 2020, anoMax: 2020 },
        10,
      ],
      [
        "pula redes de 2020, manda 10 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });

  it("sem incluir / não inclui exclui; incluir sem negação treina junto", () => {
    // Exemplos do verificador.
    for (const text of [
      "sem incluir redes, manda 8 de nuvem",
      "não inclui redes, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.n, text).toBe(8);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.label, text).not.toContain("Redes");
    }

    for (const [text, filter, n] of [
      ["não inclua redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem inclusão de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["evita incluir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não quero incluir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "manda 8 de nuvem sem incluir redes nem segurança",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 10 de português sem incluir sintaxe",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, não inclui as erradas",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "manda 10 de português, não inclua 2020",
        { disciplinas: ["Português"] },
        10,
      ],
      [
        "sem incluir 2020, manda 10 de português de 2021",
        { disciplinas: ["Português"], anoMin: 2021, anoMax: 2021 },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }

    const inclui = parseMentorQuestionRequest(
      "inclui redes, manda 8 de nuvem",
      taxonomy,
    );
    expect(inclui?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Nuvem"]),
    );
    const incluindo = parseMentorQuestionRequest(
      "manda 8 de nuvem incluindo redes",
      taxonomy,
    );
    expect(incluindo?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Nuvem"]),
    );
  });

  it("prefiro + negação/alternativa não é pedido; prefiro treino é", () => {
    // Exemplos do verificador.
    for (const text of [
      "prefiro não fazer questões de redes hoje",
      "prefiro descansar a fazer questões de TI",
      // Variantes da mesma classe.
      "prefiro não treinar redes hoje",
      "prefiro não resolver questões de redes",
      "prefiro não praticar questões de redes hoje",
      "prefiro descansar do que fazer questões de TI",
      "prefiro descansar a treinar questões de TI",
      "prefiro teoria a treinar TI",
      "prefiro dormir a resolver questões de redes",
      "prefiro ler teoria do que treinar redes",
      "prefiro descansar a umas de TI",
      "prefiro descansar às erradas",
      "prefiro evitar questões de redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }

    // Pedido específico depois da preferência recusada treina só ele.
    const depois = parseMentorQuestionRequest(
      "prefiro descansar a fazer questões de TI, mas manda 8 de nuvem",
      taxonomy,
    );
    expect(depois?.n).toBe(8);
    expect(depois?.filter).toEqual({ assuntos: ["Nuvem"] });
    const antes = parseMentorQuestionRequest(
      "manda 8 de nuvem, prefiro descansar a fazer questões de TI",
      taxonomy,
    );
    expect(antes?.filter).toEqual({ assuntos: ["Nuvem"] });

    // Objeto de treino escolhido continua sendo pedido.
    for (const [text, filter, n] of [
      ["prefiro fazer questões de redes", { assuntos: ["Redes"] }, 10],
      [
        "prefiro fazer questões de redes a descansar",
        { assuntos: ["Redes"] },
        10,
      ],
      ["prefiro treinar redes a descansar", { assuntos: ["Redes"] }, 10],
      ["prefiro questões de redes a descansar", { assuntos: ["Redes"] }, 10],
      ["prefiro 7 de redes a descansar", { assuntos: ["Redes"] }, 7],
      // Alternativa de treino depois do "a" fica fora do pedido escolhido.
      ["prefiro 7 de redes a fazer questões de TI", { assuntos: ["Redes"] }, 7],
      ["prefiro erradas a favoritas", { status: "erradas" }, 10],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });

  it("menores: corta, não coloca/põe/mete, passa longe, foge, desconsidera, X fora, N das que favoritei", () => {
    for (const [text, filter, n] of [
      ["corta redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, corta redes", { assuntos: ["Nuvem"] }, 8],
      ["cortando redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["corta fora redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, não coloca redes", { assuntos: ["Nuvem"] }, 8],
      ["não coloque redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, não põe redes", { assuntos: ["Nuvem"] }, 8],
      ["não ponha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, não mete redes", { assuntos: ["Nuvem"] }, 8],
      ["não meta redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["passa longe de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["passando longe de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["passo longe de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "passa longe das erradas, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      ["foge de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["fugindo de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "foge das erradas, manda 10 de português",
        { disciplinas: ["Português"] },
        10,
      ],
      ["desconsidera redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["desconsiderando redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      // "X fora" no fim (e no começo) exclui X.
      ["manda 8 de nuvem, redes fora", { assuntos: ["Nuvem"] }, 8],
      ["redes fora, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem e redes fora", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, erradas fora", { assuntos: ["Nuvem"] }, 8],
      ["manda 10 de português, 2020 fora", { disciplinas: ["Português"] }, 10],
      // Quantidade com das/dos + relativa/status é o n pedido.
      [
        "separa 4 das que eu favoritei de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        4,
      ],
      [
        "separa quatro das que eu favoritei de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        4,
      ],
      [
        "separa 4 das que eu marquei de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        4,
      ],
      [
        "manda 4 das que eu errei de redes",
        { assuntos: ["Redes"], status: "erradas" },
        4,
      ],
      [
        "separa 4 das erradas de redes",
        { assuntos: ["Redes"], status: "erradas" },
        4,
      ],
      [
        "separa uma das que eu favoritei de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        1,
      ],
      [
        "separa 4 das que eu favoritei de redes, pula segurança",
        { assuntos: ["Redes"], status: "favoritas" },
        4,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }

    // Exclusão menor sozinha, sem pedido de outra fatia, não vira treino.
    for (const text of [
      "corta redes",
      "corta questões de redes",
      "não coloca redes",
      "passa longe de redes",
      "foge de redes",
      "desconsidera redes",
      "redes fora",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });
});

describe("rodada 7: inversões (nenhuma, lista pós-posta, tira daí, prova, incluir negado)", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "banco de dados",
      "dados/BI",
      "Sintaxe",
      "Interpretação",
      "Vocabulário",
      "Pontuação",
      "Estatística",
      "Probabilidade",
    ],
  };

  it("nenhuma/nenhum exclui fatia, status e ano em qualquer posição", () => {
    // Exemplos do verificador.
    const exemplo = parseMentorQuestionRequest(
      "nenhuma de redes, manda 8 de nuvem",
      taxonomy,
    );
    expect(exemplo?.n).toBe(8);
    expect(exemplo?.filter).toEqual({ assuntos: ["Nuvem"] });
    expect(exemplo?.label).not.toContain("Redes");
    expect(exemplo?.route).not.toContain("Redes");

    for (const [text, filter, n] of [
      [
        "não quero nenhuma de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, nenhuma de redes", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem sem nenhuma errada", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, sem nenhuma favorita", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, sem nenhuma de 2020", { assuntos: ["Nuvem"] }, 8],
      ["sem nenhuma de 2020, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "de redes eu não quero nenhuma, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, de redes não quero nenhuma",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Variantes da mesma classe: nenhum, item, status/ano frontalizados.
      ["nenhum de redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero nenhum item de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, nenhum item de 2020", { assuntos: ["Nuvem"] }, 8],
      ["sem nenhum item errado, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "nenhuma questão de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["nenhuma das erradas, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "redes eu não quero nenhuma, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "erradas eu não quero nenhuma, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "favoritas eu não quero nenhuma, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "de 2020 eu não quero nenhuma, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, redes nenhuma", { assuntos: ["Nuvem"] }, 8],
      [
        "nenhuma de redes nem de segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, nenhuma errada nem favorita",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "sem nenhuma questão de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "nenhuma de prova de 2020, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Outro ano/status pedido permanece.
      [
        "manda 8 de nuvem de 2021, nenhuma de 2020",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "manda as favoritas de nuvem, nenhuma errada",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.route, text).not.toContain("status=erradas");
    }

    // Nenhuma sozinha não vira treino; relato com nenhuma não bloqueia.
    for (const text of [
      "nenhuma de redes",
      "não quero nenhuma de redes",
      "sem nenhuma errada hoje",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const relato = parseMentorQuestionRequest(
      "não errei nenhuma questão ontem, manda umas dez de português",
      taxonomy,
    );
    expect(relato?.n).toBe(10);
    expect(relato?.filter).toEqual({ disciplinas: ["Português"] });
  });

  it("lista com vírgulas + negação pós-posta exclui todos, inclusive o 1º", () => {
    // Exemplos do verificador.
    for (const text of [
      "interpretação, vocabulário e pontuação eu não quero, manda 9 de sintaxe",
      "manda 9 de sintaxe, mas interpretação, vocabulário e pontuação não",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.n, text).toBe(9);
      expect(action?.filter, text).toEqual({ assuntos: ["Sintaxe"] });
      expect(action?.label, text).not.toContain("Interpretação");
      expect(action?.label, text).not.toContain("Vocabulário");
      expect(action?.label, text).not.toContain("Pontuação");
    }

    for (const [text, filter, n] of [
      [
        "interpretação, vocabulário, pontuação eu não quero, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "manda 9 de sintaxe, interpretação, vocabulário e pontuação eu não quero",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "interpretação, vocabulário, pontuação, eu não quero, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "manda 9 de sintaxe, mas interpretação, vocabulário, pontuação, não",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "interpretação, vocabulário e pontuação fora, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "interpretação, vocabulário e pontuação eu dispenso, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "questões de interpretação, vocabulário e pontuação eu não quero, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "de interpretação, de vocabulário e de pontuação eu não quero, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Lista de status/ano sob a mesma negação pós-posta.
      [
        "erradas, favoritas e respondidas eu não quero, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "manda 9 de sintaxe, mas erradas, favoritas e respondidas não",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "2020, 2021 e 2022 eu não quero, manda 9 de sintaxe de 2023",
        { assuntos: ["Sintaxe"], anoMin: 2023, anoMax: 2023 },
        9,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.route, text).not.toContain("status=");
    }

    // Lista pedida treina tudo; lista do pedido pelado não é puxada
    // pela negação do item seguinte; cancelamento puro continua null.
    const pedida = parseMentorQuestionRequest(
      "manda interpretação, vocabulário e pontuação, 9",
      taxonomy,
    );
    expect(pedida?.n).toBe(9);
    expect(pedida?.filter.assuntos).toEqual(
      expect.arrayContaining(["Interpretação", "Vocabulário", "Pontuação"]),
    );
    const pelado = parseMentorQuestionRequest(
      "manda redes, segurança, nuvem eu não quero",
      taxonomy,
    );
    expect(pelado?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Segurança"]),
    );
    expect(pelado?.filter.assuntos).not.toContain("Nuvem");
    expect(
      parseMentorQuestionRequest("manda 9 de sintaxe, não", taxonomy),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "interpretação, vocabulário e pontuação eu não quero",
        taxonomy,
      ),
    ).toBeNull();
  });

  it("tira X, Y e Z daí/da lista exclui todos, sem inventar dados/BI", () => {
    for (const [text, filter, n] of [
      [
        "tira interpretação, vocabulário e pontuação daí, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "tira redes, segurança e dados da lista, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "tira redes, segurança e dados/BI daí, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 9 de sintaxe, tira interpretação, vocabulário e pontuação da lista",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Variantes: vírgulas em cadeia, da lista/daí antes, outro verbo,
      // item desconhecido no meio da lista.
      [
        "tira interpretação, vocabulário, pontuação da lista, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "tira da lista interpretação, vocabulário e pontuação, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "tira daí redes, segurança e dados, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "remove redes, segurança e dados da lista, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, tira redes, segurança e dados daí",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "tira banco de dados, redes e segurança daí, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "tira redes, astrofísica e segurança daí, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("dados/BI");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("dados");
    }
    expect(
      parseMentorQuestionRequest("tira redes, segurança e dados daí", taxonomy),
    ).toBeNull();
  });

  it("nada de prova de ano / sem prova de ano exclui o ano", () => {
    for (const [text, filter, n] of [
      ["nada de prova de 2020, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem prova de 2020, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, nada de prova de 2020", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem sem prova de 2020", { assuntos: ["Nuvem"] }, 8],
      [
        "manda 8 de nuvem de 2021, nada de prova de 2020",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      // Variantes: provas no plural, dois anos, prova da banca.
      [
        "nada de provas de 2020 e 2021, manda 8 de nuvem de 2022",
        { assuntos: ["Nuvem"], anoMin: 2022, anoMax: 2022 },
        8,
      ],
      [
        "sem prova da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      ["pula prova de 2020, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("2020");
      expect(action?.route, text).not.toContain("2020");
    }
    // Prova de ano pedida continua filtrando o ano.
    const positiva = parseMentorQuestionRequest(
      "manda 8 de nuvem de prova de 2020",
      taxonomy,
    );
    expect(positiva?.filter).toEqual({
      assuntos: ["Nuvem"],
      anoMin: 2020,
      anoMax: 2020,
    });
  });

  it("incluir negado exclui: sem que inclua, não é pra incluir, não precisa incluir", () => {
    for (const [text, filter, n] of [
      ["sem que inclua redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem sem que inclua redes", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, sem que inclua redes", { assuntos: ["Nuvem"] }, 8],
      ["não é pra incluir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não é para incluir redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, não é pra incluir redes", { assuntos: ["Nuvem"] }, 8],
      [
        "não precisa incluir redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, não precisa incluir redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Variantes: status/ano como alvo, outro verbo de inclusão,
      // modal/cópula negados da mesma classe.
      [
        "sem que inclua as erradas, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não é pra incluir prova de 2020, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["sem que eu inclua redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem que se inclua redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não é pra colocar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não é para colocar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não é preciso incluir redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não é necessário incluir redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "sem precisar incluir redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não deve incluir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não pode incluir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não precisa incluir prova de 2020, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, sem que inclua segurança nem redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }

    // Incluir sem negação treina junto; incluir negado sozinho é null.
    const inclui = parseMentorQuestionRequest(
      "inclui redes, manda 8 de nuvem",
      taxonomy,
    );
    expect(inclui?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Nuvem"]),
    );
    for (const text of [
      "sem que inclua redes",
      "não é pra incluir redes",
      "não precisa incluir redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });
});

describe("rodada 8: nenhuma + sequer/diminutivo e aparecimento negado", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Licitações",
      "Atos",
      "Sintaxe",
      "Interpretação",
      "Vocabulário",
      "Pontuação",
    ],
  };

  it("nenhuma + sequer/diminutivo exclui fatia/status, pré e pós-posto", () => {
    // Exemplo do verificador.
    const exemplo = parseMentorQuestionRequest(
      "nenhuma questão sequer de licitações, separa 7 de atos",
      taxonomy,
    );
    expect(exemplo?.n).toBe(7);
    expect(exemplo?.filter).toEqual({ assuntos: ["Atos"] });
    expect(exemplo?.label).not.toContain("Licitações");
    expect(exemplo?.route).not.toContain("Licita");

    for (const [text, filter, n] of [
      // Pré-posto: sequer antes/depois do substantivo, diminutivos,
      // status, banca e ano como alvo.
      [
        "nenhuma sequer de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhuma questãozinha de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhuma perguntinha de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhum exerciciozinho de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhum itemzinho sequer de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhumas questãozinhas de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhuma questãozinha errada, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhuma perguntinha errada sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "nenhum exerciciozinho errado, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      ["nenhuma sequer errada, separa 7 de atos", { assuntos: ["Atos"] }, 7],
      [
        "nenhuma perguntinha da fgv, manda 7 de atos da cebraspe",
        { assuntos: ["Atos"], bancas: ["Cebraspe"] },
        7,
      ],
      [
        "separa 7 de atos, nenhuma questão sequer de licitações",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "separa 7 de atos sem nenhuma questãozinha de licitações",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "não quero nenhuma perguntinha de licitações, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      // Pós-posto: alvo frontalizado com nenhuma (+ substantivo/sequer)
      // fechando, com ou sem "eu não quero".
      [
        "licitações nenhuma questão sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "de licitações nenhuma questão sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "questões de licitações nenhuma sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "questãozinha de licitações nenhuma, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "licitações questão nenhuma sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "licitações eu não quero nenhuma questãozinha, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "erradas eu não quero nenhuma perguntinha sequer, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "erradas nenhuma questãozinha, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "separa 7 de atos, licitações nenhuma sequer",
        { assuntos: ["Atos"] },
        7,
      ],
      [
        "interpretação, vocabulário e pontuação nenhuma questão sequer, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "interpretação, vocabulário e pontuação eu não quero nenhuma perguntinha sequer, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Status/ano pedidos permanecem; fatia excluída desconhecida não
      // bloqueia o pedido da outra.
      [
        "manda as favoritas de atos, nenhuma questãozinha errada sequer",
        { assuntos: ["Atos"], status: "favoritas" },
        10,
      ],
      [
        "manda 7 de atos de 2021, nenhuma perguntinha de 2020",
        { assuntos: ["Atos"], anoMin: 2021, anoMax: 2021 },
        7,
      ],
      [
        "nenhuma questão sequer de astrofísica, separa 7 de atos",
        { assuntos: ["Atos"] },
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Licitações");
      expect(action?.route, text).not.toContain("status=erradas");
    }

    // Diminutivo pedido treina; nenhuma sozinha não vira treino; relato
    // com nenhuma + sequer/diminutivo não bloqueia o pedido seguinte.
    expect(
      parseMentorQuestionRequest("manda 5 perguntinhas de redes", taxonomy)
        ?.filter,
    ).toEqual({ assuntos: ["Redes"] });
    expect(
      parseMentorQuestionRequest("manda uma questãozinha de redes", taxonomy)
        ?.n,
    ).toBe(1);
    for (const text of [
      "nenhuma questão sequer de licitações",
      "nenhuma perguntinha errada",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const relato = parseMentorQuestionRequest(
      "não errei nenhuma questão sequer ontem, manda 7 de atos",
      taxonomy,
    );
    expect(relato?.filter).toEqual({ assuntos: ["Atos"] });
    expect(relato?.n).toBe(7);
  });

  it("vir/aparecer/entrar negados excluem fatia, status e ano", () => {
    // Exemplos do verificador.
    for (const text of [
      "que não venha redes, manda 8 de nuvem",
      "não quero que venha redes, manda 8 de nuvem",
      "sem vir redes, manda 8 de nuvem",
      "pra não vir redes, manda 8 de nuvem",
      "não deixa vir redes, manda 8 de nuvem",
      "sem que apareça redes, manda 8 de nuvem",
      "sem que entre redes, manda 8 de nuvem",
      "não é pra aparecer redes, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(8);
      expect(action?.label, text).not.toContain("Redes");
    }

    for (const [text, filter, n] of [
      // Variantes da mesma classe: outro verbo, outra posição, outro
      // governador da negação (quero que, deixa, modal, precisar).
      [
        "não quero que apareça redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero que entre redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["sem aparecer redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem entrar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem que venha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["pra não aparecer redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["para não entrar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não deixa aparecer redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não deixe entrar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não é pra vir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não é para entrar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que não apareça redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que não entre redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, que não venha redes", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem sem vir redes", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, pra não vir redes", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem que não apareça redes", { assuntos: ["Nuvem"] }, 8],
      ["sem deixar vir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero deixar entrar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["evita que apareça redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não pode aparecer redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não precisa vir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "sem precisar entrar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não vai vir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "para que não entre redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não é pra que venha redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Alvo com substantivo (inclusive diminutivo), coordenação,
      // status/ano/banca.
      [
        "que não venha questão de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que não venham questões de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero que venha questãozinha de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que não venha nenhuma questão sequer de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que não venha redes nem segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "sem vir redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["sem vir errada, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não deixa entrar as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "sem que entre prova de 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "que não venha da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }

    // Sem negação, vir/aparecer/entrar treinam junto; negado sozinho e
    // alvo desconhecido não viram/bloqueiam treino.
    for (const text of [
      "que venha redes, manda 8 de nuvem",
      "deixa vir redes, manda 8 de nuvem",
      "deixa aparecer redes, manda 8 de nuvem",
      "deixa entrar redes, manda 8 de nuvem",
      "quero que venha redes, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
    }
    for (const text of [
      "que não venha redes",
      "sem vir redes",
      "não deixa entrar redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    expect(
      parseMentorQuestionRequest(
        "que não venha teoria, manda 8 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
  });

  it("sujeito topicalizado, ver/aceitar negados e nunca/jamais excluem", () => {
    const taxonomy9 = {
      assuntos: [...taxonomy.assuntos, "Contratos", "Morfologia"],
    };
    // Exemplos do verificador: sujeito topicalizado antes do
    // negador+aparecimento, inclusive no simulado.
    for (const [text, filter, n] of [
      ["separa 4 de atos, contratos não entra", { assuntos: ["Atos"] }, 4],
      ["segurança não vem, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que redes não apareça, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      // Ver negado: alvo pelado e com aparecimento depois do ver.
      ["não quero ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero ver aparecer redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero ver entrar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não quero ver vir redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      // Aceitar negado, com e sem subordinada de aparecimento.
      [
        "não aceito que venha redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não vou aceitar redes, quero 5 de sintaxe",
        { assuntos: ["Sintaxe"] },
        5,
      ],
      [
        "não vou aceitar que venha morfologia, quero 5 de sintaxe",
        { assuntos: ["Sintaxe"] },
        5,
      ],
      // Nunca/jamais governando o aparecimento.
      ["que nunca venha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["nunca mais venha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "que jamais apareça redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy9);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Contratos");
      expect(action?.label, text).not.toContain("Morfologia");
    }
    const simulado = parseMentorQuestionRequest(
      "monta um simulado de português, interpretação não entra",
      taxonomy9,
    );
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
    expect(simulado?.filter).toEqual({ disciplinas: ["Português"] });
    expect(simulado?.label).not.toContain("Interpretação");

    for (const [text, filter, n] of [
      // Topicalizado: outro verbo/forma, auxiliar, posição depois do
      // pedido, sem vírgula na mesma oração, coordenação e lista com
      // vírgulas sob a mesma cauda.
      ["redes não entra, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes não aparece, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que redes não entre, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que redes não venha, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, redes não entra", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem redes não entra", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem que redes não apareça", { assuntos: ["Nuvem"] }, 8],
      ["separa 4 de atos contratos não entra", { assuntos: ["Atos"] }, 4],
      ["redes não vai entrar, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes não pode aparecer, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes nunca entra, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes jamais aparece, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes nunca mais entra, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["redes não entra mais, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "redes e segurança não entram, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "redes nem segurança não vem, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "interpretação, vocabulário e pontuação não entram, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "questões de redes não entram, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "questãozinha de redes não aparece, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "erradas não entram, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "prova de 2020 não entra, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "fgv não aparece, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      ["português não entra, manda 8 de sintaxe", { assuntos: ["Sintaxe"] }, 8],
      // Ver negado: sujeito entre ver e infinitivo, reforço, outro
      // governador, coordenação, status/ano/banca, lista com vírgulas.
      [
        "não quero ver redes aparecer, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero ver redes entrar, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero mais ver redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não quero nem ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não vou ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["pra não ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não é pra ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, não quero ver redes", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero ver redes nem segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero ver questão de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero ver as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "não quero ver prova de 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "não quero ver da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      [
        "interpretação, vocabulário, não quero ver, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Aceitar negado: outra forma/governador, sinônimo da recusa,
      // coordenação, status/ano/banca, lista com vírgulas.
      ["não aceito redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não aceito que apareça redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não aceito que entre redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não aceitaria redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não pretendo aceitar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não quero aceitar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["sem aceitar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não aceito ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não tolero redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não admito que venha redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, não aceito redes", { assuntos: ["Nuvem"] }, 8],
      [
        "não aceito redes nem segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não aceito as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "não aceito prova de 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "interpretação, vocabulário, não aceito, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Nunca/jamais: outro verbo, "mais" em outra posição, alvo com
      // substantivo/coordenação/status/banca, depois do pedido e
      // combinados com ver/aceitar.
      ["que nunca apareça redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["que nunca entre redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["nunca venha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["jamais venha redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "nunca mais apareça redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que nunca mais venha redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["que jamais entre redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["manda 8 de nuvem, que nunca venha redes", { assuntos: ["Nuvem"] }, 8],
      [
        "que nunca venha redes nem segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que nunca venha questão de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que nunca venha da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      ["nunca quero ver redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["jamais aceito redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "nunca aceito que venha redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy9);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }

    // Sem negação, topicalizado/ver/aceitar treinam junto; negado
    // sozinho não vira treino e alvo desconhecido não bloqueia o
    // pedido da outra fatia.
    for (const text of [
      "redes entra, manda 8 de nuvem",
      "redes vem, manda 8 de nuvem",
      "que redes apareça, manda 8 de nuvem",
      "quero ver redes, manda 8 de nuvem",
      "aceito redes, manda 8 de nuvem",
      "aceito que venha redes, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy9);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
    }
    for (const text of [
      "contratos não entra",
      "segurança não vem",
      "não quero ver redes",
      "não aceito redes",
      "não vou aceitar que venha morfologia",
      "que nunca venha redes",
      "nunca mais venha redes",
      "que jamais apareça redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy9), text).toBeNull();
    }
    for (const text of [
      "teoria não entra, manda 8 de nuvem",
      "não quero ver teoria, manda 8 de nuvem",
      "não aceito teoria, manda 8 de nuvem",
      "que nunca venha teoria, manda 8 de nuvem",
      "não quero ver o gabarito, manda 8 de redes",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy9);
      expect(action?.n, text).toBe(8);
      expect(action?.filter.assuntos, text).toHaveLength(1);
    }
  });
});

describe("rodada 10: cleft negado (quero ver/aceito) exclui o focalizado", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos do verificador: focal, pseudo e reduzido; solo vira null", () => {
    for (const [text, filter, n] of [
      [
        "é morfologia que nunca quero ver, manda sintaxe",
        { assuntos: ["Sintaxe"] },
        10,
      ],
      ["é inglês que eu não quero ver, manda TI", { disciplinas: ["TI"] }, 10],
      [
        "o que eu não quero ver é redes, manda banco de dados",
        { assuntos: ["banco de dados"] },
        10,
      ],
      [
        "o que não aceito é segurança, manda nuvem",
        { assuntos: ["Nuvem"] },
        10,
      ],
      [
        "não quero ver é redes, manda banco de dados",
        { assuntos: ["banco de dados"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Segurança");
      expect(action?.label, text).not.toContain("Morfologia");
      expect(action?.label, text).not.toContain("Inglês");
    }
    for (const text of [
      "é redes que eu não quero ver",
      "é redes que eu não quero",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }

    // Positivo continua afirmando o focalizado.
    const positivo = parseMentorQuestionRequest(
      "é banco de dados que eu quero, manda 10",
      taxonomy,
    );
    expect(positivo?.filter).toEqual({ assuntos: ["banco de dados"] });
    expect(positivo?.n).toBe(10);
    expect(positivo?.route).toContain("assunto=banco+de+dados");
  });

  it("variantes focais: negador, eu, ver, aceitar, posição e alvo", () => {
    for (const [text, filter, n] of [
      ["é redes que não quero, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "é redes que eu nunca quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu jamais aceito, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não aceito ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não quero mais ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu nunca mais quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não quero nem ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não quero saber, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é de redes que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é questões de redes que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes e segurança que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, é redes que eu não quero ver",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem é redes que eu não quero ver",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não quero ver manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "redes que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é as erradas que eu não quero ver, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "é da fgv que eu não quero, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      [
        "é 2020 que eu não quero, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "é certo ou errado que eu não quero, manda múltipla escolha de TI",
        { disciplinas: ["TI"], formatos: ["multipla_escolha"] },
        10,
      ],
      // Focalizado desconhecido/fora da base não bloqueia a outra fatia.
      [
        "é astrofísica que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é teoria que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }
  });

  it("variantes pseudo-cleft e reduzidas excluem o focalizado", () => {
    for (const [text, filter, n] of [
      [
        "o que eu não quero é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu nunca quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não aceito ver é segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não quero mais ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "aquilo que eu não quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "que eu não quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não quero ver é redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, o que eu não quero é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não quero ver é redes manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não quero ver são as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "o que eu não quero ver é astrofísica, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não quero é redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      ["não aceito é redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "eu não quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero mais ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero ver é redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["manda 8 de nuvem, não quero ver é redes", { assuntos: ["Nuvem"] }, 8],
      ["não quero ver é redes manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero ver são as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Segurança");
      expect(action?.route, text).not.toContain("status=erradas");
    }
  });

  it("solo e recusa de tudo que foi pedido viram null; genérico segue", () => {
    for (const text of [
      "é redes que eu não aceito ver",
      "o que eu não quero ver é redes",
      "o que não aceito é segurança",
      "não quero ver é redes",
      "não aceito é redes",
      "redes que eu não quero ver",
      "manda redes, é redes que eu não quero ver",
      "manda redes, o que eu não quero é redes",
      "manda redes, não quero ver é redes",
      "manda as erradas, é as erradas que eu não quero ver",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const generico = parseMentorQuestionRequest(
      "manda questões, é redes que eu não quero ver",
      taxonomy,
    );
    expect(generico?.filter).toEqual({});
    expect(generico?.n).toBe(10);
    expect(generico?.label).not.toContain("Redes");
  });

  it("sem negação, cleft treina junto; contraste continua afirmando", () => {
    for (const text of [
      "é redes que eu quero ver, manda 8 de nuvem",
      "é redes que eu aceito, manda 8 de nuvem",
      "o que eu quero ver é redes, manda 8 de nuvem",
      "o que eu aceito é redes, manda 8 de nuvem",
      "quero ver é redes, manda 8 de nuvem",
      "aceito é redes, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
      expect(action?.n, text).toBe(8);
    }
    for (const text of [
      "não é redes que eu quero, é sintaxe, manda 9",
      "é sintaxe que eu quero, é redes que eu não quero ver, manda 9",
      "é redes que eu não quero ver, é sintaxe que eu quero, manda 9",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Sintaxe"] });
      expect(action?.n, text).toBe(9);
      expect(action?.label, text).not.toContain("Redes");
    }
  });
});

describe("rodada 11: cleft generalizado (estudar, perífrase, superlativo)", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos do verificador: estudar, querendo/a fim, menos/última coisa", () => {
    for (const [text, filter, n] of [
      // a) estudar sob "não quero", igual aos demais verbos.
      [
        "o que eu não quero estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // b) perífrase estar/tô/andar + querendo e estar a fim de.
      [
        "é redes que eu não estou querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não tô querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não ando querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não estou a fim de ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // c) superlativo de recusa sem negador.
      [
        "o que eu menos quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero fazer é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Morfologia");
    }
    expect(
      parseMentorQuestionRequest(
        "manda redes, o que eu menos quero ver é redes",
        taxonomy,
      ),
    ).toBeNull();
  });

  it("variantes de estudar nas três formas e com outros infinitivos", () => {
    for (const [text, filter, n] of [
      [
        "é morfologia que eu não quero estudar, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "não quero estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "eu não quero estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "o que eu nunca quero estudar é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não quero estudar manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, o que eu não quero estudar é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem o que eu não quero estudar é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não vou estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      // Infinitivo qualquer é o mesmo complemento do desejo negado.
      [
        "o que eu não quero mexer é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["não quero tocar é redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      // Direto, sem cleft, estudar exclui igual a treinar/ver.
      ["não quero estudar redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "não quero estudar morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    for (const text of [
      "o que eu não quero estudar é morfologia",
      "manda redes, o que eu não quero estudar é redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes de perífrase nas três formas (querendo e a fim de)", () => {
    for (const [text, filter, n] of [
      [
        "o que eu não estou querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não tô querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não ando querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não estou querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não tô querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não ando querendo ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não estou querendo, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não estou querendo estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "não tô querendo estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "é redes que eu nunca estou querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não estou mais querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não estava querendo ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não estou a fim de ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que eu não tô a fim de ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não estou a fim de ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não tô afim de ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu não tô afim de ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é morfologia que eu não tô afim de estudar, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "o que eu não estou mais a fim de ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Direto, sem cleft, a perífrase negada exclui o alvo.
      [
        "não estou querendo ver redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não estou a fim de ver redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não estou a fim de estudar morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "é as erradas que eu não estou querendo ver, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "o que eu não estou querendo ver é redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }
    for (const text of [
      "não estou querendo ver é redes",
      "é redes que eu não tô a fim de ver",
      "manda redes, não estou querendo ver é redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Perífrase de outro objeto não bloqueia o pedido seguinte.
    for (const text of [
      "não estou a fim de teoria, manda 8 de nuvem",
      "não estou querendo teoria, manda 8 de nuvem",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy)?.filter, text).toEqual({
        assuntos: ["Nuvem"],
      });
    }
  });

  it("variantes de 'menos quero' nas três formas, alvo e posição", () => {
    for (const [text, filter, n] of [
      [
        "é redes que eu menos quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["menos quero ver é redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "eu menos quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos quero estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "é morfologia que eu menos quero estudar, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "o que eu menos queria ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos quero fazer é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que menos quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes que menos quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      ["menos quero é redes, manda 8 de nuvem", { assuntos: ["Nuvem"] }, 8],
      [
        "o que eu menos quero é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos quero ver é redes manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem o que eu menos quero ver é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, o que eu menos quero ver é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "redes que eu menos quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes e segurança que eu menos quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos quero ver são as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "o que eu menos quero é 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "é certo ou errado que eu menos quero, manda múltipla escolha de TI",
        { disciplinas: ["TI"], formatos: ["multipla_escolha"] },
        10,
      ],
      [
        "é inglês que eu menos quero estudar, manda TI",
        { disciplinas: ["TI"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
    }
    for (const text of [
      "o que eu menos quero ver é redes",
      "é redes que eu menos quero ver",
      "menos quero ver é redes",
      "manda redes, é redes que eu menos quero ver",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const generico = parseMentorQuestionRequest(
      "manda questões, o que eu menos quero ver é redes",
      taxonomy,
    );
    expect(generico?.filter).toEqual({});
    expect(generico?.label).not.toContain("Redes");
  });

  it("variantes de 'última coisa que eu quero' nas ordens da construção", () => {
    for (const [text, filter, n] of [
      [
        "a última coisa que eu quero estudar é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "última coisa que eu quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a ultima coisa que quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu queria ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Focalizado na frente e topicalizado, com a cabeça depois.
      [
        "é redes a última coisa que eu quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "redes é a última coisa que eu quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Cabeça com outro substantivo da mesma classe.
      [
        "a última matéria que eu quero estudar é inglês, manda 7 de português",
        { disciplinas: ["Português"] },
        7,
      ],
      [
        "o último assunto que eu quero ver é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, a última coisa que eu quero ver é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem a última coisa que eu quero ver é redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero ver é redes manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero ver são as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "a última coisa que eu quero é redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero ver é da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("status=erradas");
    }
    for (const text of [
      "a última coisa que eu quero ver é redes",
      "manda redes, a última coisa que eu quero ver é redes",
      "manda redes, é redes a última coisa que eu quero ver",
      "manda redes, redes é a última coisa que eu quero ver",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const generico = parseMentorQuestionRequest(
      "manda questões, a última coisa que eu quero ver é redes",
      taxonomy,
    );
    expect(generico?.filter).toEqual({});
    expect(generico?.label).not.toContain("Redes");
  });

  it("focalizado desconhecido não bloqueia; positivo continua afirmando", () => {
    for (const text of [
      "é astrofísica que eu não estou querendo ver, manda 8 de nuvem",
      "é astrofísica que eu menos quero ver, manda 8 de nuvem",
      "é astrofísica a última coisa que eu quero ver, manda 8 de nuvem",
      "o que eu menos quero ver é astrofísica, manda 8 de nuvem",
      "a última coisa que eu quero ver é teoria, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(8);
    }
    // Sem polaridade negativa, o focalizado treina junto: perífrase
    // positiva, "mais quero", "primeira coisa" e "quero estudar".
    for (const text of [
      "é redes que eu estou querendo ver, manda 8 de nuvem",
      "o que eu estou querendo ver é redes, manda 8 de nuvem",
      "estou querendo ver é redes, manda 8 de nuvem",
      "é redes que eu estou a fim de ver, manda 8 de nuvem",
      "o que eu mais quero ver é redes, manda 8 de nuvem",
      "é redes que eu mais quero ver, manda 8 de nuvem",
      "a primeira coisa que eu quero ver é redes, manda 8 de nuvem",
      "é redes a primeira coisa que eu quero ver, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
      expect(action?.n, text).toBe(8);
    }
    const estudar = parseMentorQuestionRequest(
      "o que eu quero estudar é morfologia, manda 9 de sintaxe",
      taxonomy,
    );
    expect(estudar?.filter.assuntos).toEqual(
      expect.arrayContaining(["Morfologia", "Sintaxe"]),
    );
    // Contraste continua afirmando a fatia escolhida.
    for (const text of [
      "não é redes que eu menos quero, é sintaxe, manda 9",
      "é sintaxe que eu quero, o que eu menos quero ver é redes, manda 9",
      "o que eu menos quero ver é redes, é sintaxe que eu quero, manda 9",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Sintaxe"] });
      expect(action?.n, text).toBe(9);
      expect(action?.label, text).not.toContain("Redes");
    }
  });
});

describe("rodada 12: superlativo com vou/faria, modo, mesmo e nem saber", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos do verificador: última coisa/menos com vou/faria e topicalizado", () => {
    for (const [text, filter, n] of [
      [
        "a última coisa que eu vou fazer é estudar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos vou fazer é estudar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "estudar redes é o que eu menos quero, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Variantes novas da mesma classe: faria, pretendo, focalizado,
      // topicalizado com a cabeça depois e alvo status/ano.
      [
        "a última coisa que eu faria é estudar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos faria é estudar morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "a última coisa que eu pretendo fazer é estudar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é estudar redes que eu menos vou fazer, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "estudar redes é a última coisa que eu vou fazer, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "fazer redes é o que eu menos quero, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, a última coisa que eu vou fazer é estudar redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu vou fazer é as erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "o que eu menos vou fazer é 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
    }
    for (const text of [
      "a última coisa que eu vou fazer é estudar redes",
      "manda redes, a última coisa que eu vou fazer é estudar redes",
      "manda redes, estudar redes é o que eu menos quero",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Positivo continua afirmando: primeira coisa/mais com vou/faria.
    for (const text of [
      "a primeira coisa que eu vou fazer é estudar redes, manda 8 de nuvem",
      "o que eu mais vou fazer é estudar redes, manda 8 de nuvem",
      "estudar redes é o que eu mais quero, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
    }
    // Focalizado desconhecido sob vou não bloqueia o pedido.
    for (const text of [
      "a última coisa que eu vou fazer é dormir, manda 8 de nuvem",
      "é astrofísica a última coisa que eu vou fazer, manda 8 de nuvem",
      "o que eu menos vou fazer é astrofísica, manda 8 de nuvem",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy)?.filter, text).toEqual({
        assuntos: ["Nuvem"],
      });
    }
  });

  it("simulado focalizado sob menos/última coisa é exclusão de modo", () => {
    for (const [text, filter, n] of [
      [
        "o que eu menos quero é simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "a última coisa que eu quero é simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      // Variantes novas: ordem, artigo, frase infinitiva, vou/faria,
      // coordenação com fatia e modo recusado depois do pedido.
      [
        "é simulado que eu menos quero, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "simulado é o que eu menos quero, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "fazer simulado é a última coisa que eu quero, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "o que eu menos quero é fazer um simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "a última coisa que eu vou fazer é simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "o que eu menos faria é simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "o que eu menos quero é redes e simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
      [
        "manda um simulado de sintaxe, o que eu menos quero é simulado",
        { assuntos: ["Sintaxe"] },
        10,
      ],
      ["manda 8 de sintaxe sem simulado", { assuntos: ["Sintaxe"] }, 8],
      ["menos simulado, manda 8 de sintaxe", { assuntos: ["Sintaxe"] }, 8],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      // Treino normal: nem o modo nem o rótulo dizem simulado.
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Simulado");
    }
    expect(
      parseMentorQuestionRequest("o que eu menos quero é simulado", taxonomy),
    ).toBeNull();
    // Pedido de simulado depois da exclusão volta a ser simulado, e o
    // focalizado positivo afirma o modo.
    for (const [text, n] of [
      ["o que eu menos quero é simulado, manda um simulado de sintaxe", 20],
      ["o que eu mais quero é simulado, manda 8 de sintaxe", 8],
      ["é simulado mesmo que eu quero, manda 8 de sintaxe", 8],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.kind, text).toBe("simulado");
      expect(action?.n, text).toBe(n);
      expect(action?.filter, text).toEqual({ assuntos: ["Sintaxe"] });
    }
  });

  it("intensificador mesmo em qualquer ponto do cleft", () => {
    for (const [text, filter, n] of [
      [
        "o que eu não quero mesmo é estudar redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes mesmo que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "menos quero mesmo é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Variantes novas: mesmo depois do complemento, na cabeça, antes
      // do focalizado e com superlativo/vou.
      [
        "o que eu não quero estudar mesmo é morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "é morfologia mesmo que eu menos quero estudar, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "a última coisa mesmo que eu quero é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "a última coisa que eu quero mesmo é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é mesmo redes que eu não quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "redes mesmo é a última coisa que eu quero ver, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos mesmo quero é redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "é redes mesmo que eu menos vou fazer, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "o que eu menos quero mesmo é simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
    }
    // Mesmo sem polaridade negativa continua afirmando.
    for (const text of [
      "é redes mesmo que eu quero ver, manda 8 de nuvem",
      "o que eu quero mesmo é redes, manda 8 de nuvem",
      "é mesmo redes que eu quero ver, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(
        expect.arrayContaining(["Redes", "Nuvem"]),
      );
    }
  });

  it("não quero nem saber / nem quero saber exclui o alvo", () => {
    for (const [text, filter, n] of [
      [
        "não quero nem saber de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "nem quero saber de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      // Variantes novas: alvo status/banca/ano/modo, coordenação,
      // mesmo no meio, alvo frontalizado e pedido depois.
      [
        "não quero nem saber de morfologia, manda 9 de sintaxe",
        { assuntos: ["Sintaxe"] },
        9,
      ],
      [
        "nem quero saber das erradas, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      [
        "nem quero saber da fgv, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
      ],
      [
        "não quero nem saber de 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
      ],
      [
        "nem quero saber de redes e segurança, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "nem mesmo quero saber de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero saber mesmo de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "de redes eu nem quero saber, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "manda 8 de nuvem, não quero nem saber de redes",
        { assuntos: ["Nuvem"] },
        8,
      ],
      [
        "não quero nem saber de simulado, manda 8 de sintaxe",
        { assuntos: ["Sintaxe"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
    }
    for (const text of [
      "não quero nem saber de redes",
      "manda redes, não quero nem saber de redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    // Sem negação, saber afirma; alvo desconhecido não bloqueia.
    const saber = parseMentorQuestionRequest(
      "quero saber de redes, manda 8 de nuvem",
      taxonomy,
    );
    expect(saber?.filter.assuntos).toEqual(
      expect.arrayContaining(["Redes", "Nuvem"]),
    );
    expect(
      parseMentorQuestionRequest(
        "não quero nem saber de astrofísica, manda 8 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
    // Saber recusado não contamina o modo pedido depois.
    const simulado = parseMentorQuestionRequest(
      "não quero nem saber de redes, manda um simulado de nuvem",
      taxonomy,
    );
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.filter).toEqual({ assuntos: ["Nuvem"] });
  });
});

describe("rodada 13: relato afirmado não contamina o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
      "Estatística",
    ],
  };

  it("exemplos do verificador: n=8 só nuvem; relato solo null; pedido intacto", () => {
    for (const text of [
      "errei 5 questões de português ontem, manda 8 de nuvem",
      "ontem fiz 20 de redes, hoje manda 8 de nuvem",
      "estudei redes ontem, manda 8 de nuvem",
      "favoritei redes ontem, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(8);
      expect(action?.kind, text).toBe("treino");
      expect(action?.route, text).toContain("assunto=Nuvem");
      expect(action?.route, text).toContain("n=8");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Português");
    }
    for (const text of [
      "errei 5 questões de português ontem",
      "ontem fiz 20 de redes",
      "estudei redes ontem",
      "favoritei redes ontem",
      "ontem foram 20 de redes",
      "ontem, 20 de redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    const semRelato = parseMentorQuestionRequest("manda 8 de nuvem", taxonomy);
    expect(semRelato?.filter).toEqual({ assuntos: ["Nuvem"] });
    expect(semRelato?.n).toBe(8);
  });

  it("fatia, quantidade, status, ano, banca, formato e modo do relato não vazam", () => {
    for (const [text, filter, n, kind] of [
      [
        "acertei 9 de sintaxe ontem, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "respondi 12 questões da fgv ontem, manda 8 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        8,
        "treino",
      ],
      [
        "ontem resolvi um simulado de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "marquei as erradas de redes ontem, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "ontem revisei as favoritas de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "semana passada fiz questões de redes de 2020, manda 8 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        8,
        "treino",
      ],
      [
        "errei questões certo ou errado ontem, manda 8 de nuvem múltipla escolha",
        { assuntos: ["Nuvem"], formatos: ["multipla_escolha"] },
        8,
        "treino",
      ],
      [
        "ontem favoritei 15 de redes, hoje quero 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "errei cinco de português ontem, manda oito de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "ontem fiz uma dúzia de redes, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "errei 5 de d.adm ontem, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      [
        "ontem fiz banco de dados, manda 8 de nuvem",
        { assuntos: ["Nuvem"] },
        8,
        "treino",
      ],
      // Pedido genérico não herda fatia nem quantidade do relato.
      ["errei 5 de português ontem, manda questões", {}, 10, "treino"],
      ["favoritei redes ontem, manda questões", {}, 10, "treino"],
      [
        "ontem fiz um simulado de redes, manda questões de nuvem",
        { assuntos: ["Nuvem"] },
        10,
        "treino",
      ],
      // Modo/ano pedidos depois do relato valem os do pedido.
      [
        "ontem fiz um simulado de redes, manda um simulado de nuvem",
        { assuntos: ["Nuvem"] },
        20,
        "simulado",
      ],
      [
        "ontem fiz redes de 2020, manda nuvem desde 2021",
        { assuntos: ["Nuvem"], anoMin: 2021 },
        10,
        "treino",
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe(kind);
    }
  });

  it("verbos, ordens e segmentação do relato por classe", () => {
    for (const text of [
      "ontem vi redes, manda 8 de nuvem",
      "ontem li redes, manda 8 de nuvem",
      "treinei redes ontem, manda 8 de nuvem",
      "ontem chutei várias de redes, manda 8 de nuvem",
      "ontem gabaritei redes, manda 8 de nuvem",
      "ontem fechei redes, manda 8 de nuvem",
      "já fiz 20 de redes, manda 8 de nuvem",
      "acabei de fazer 20 de redes, manda 8 de nuvem",
      "acabei de estudar redes, manda 8 de nuvem",
      "ontem eu estava estudando redes, manda 8 de nuvem",
      "tenho estudado redes, manda 8 de nuvem",
      "venho fazendo questões de redes, manda 8 de nuvem",
      "estudando redes ontem, manda 8 de nuvem",
      "depois de estudar redes, manda 8 de nuvem",
      "como errei 5 de português ontem, manda 8 de nuvem",
      "porque errei 5 de português ontem, manda 8 de nuvem",
      "mês passado estudei redes, manda 8 de nuvem",
      "hoje mais cedo fiz 20 de redes, manda 8 de nuvem",
      "estudo redes todo dia, manda 8 de nuvem",
      "faço 20 de redes, manda 8 de nuvem",
      "redes feito, manda 8 de nuvem",
      "redes ontem, manda 8 de nuvem",
      "ontem redes, manda 8 de nuvem",
      "ontem: 20 de redes. hoje: manda 8 de nuvem",
      // Sem pontuação entre relato e pedido, nas duas ordens.
      "errei 5 de português ontem manda 8 de nuvem",
      "estudei redes ontem quero 8 de nuvem",
      "manda 8 de nuvem errei 5 de português ontem",
      "manda nuvem porque errei redes",
      // Telegráfico depois do relato é o pedido.
      "ontem fiz redes, 8 de nuvem aí",
      "ontem fiz redes 8 de nuvem aí",
      // Lista do relato antes do pedido não entra.
      "ontem estudei redes, segurança, manda 8 de nuvem",
      "ontem fiz 20 de redes, 10 de segurança, manda 8 de nuvem",
      "ontem fiz redes, as erradas de segurança, manda 8 de nuvem",
      "ontem fiz redes, segurança, 8 de nuvem aí",
      // Relato negado também não vaza.
      "ontem não fiz redes, manda 8 de nuvem",
      "nunca respondi redes, manda 8 de nuvem",
      // Explicação em oração separada não bloqueia nem contamina.
      "explica essa questão de redes, manda 8 de nuvem",
      "não entendi redes ontem, manda 8 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(
        text.includes("manda nuvem porque") ? 10 : 8,
      );
      expect(action?.kind, text).toBe("treino");
    }
  });

  it("relato não cancela o pedido; retomada explícita e relativa intactas", () => {
    // Mesmo valor no relato depois do pedido não apaga o pedido.
    for (const [text, filter, n] of [
      ["manda 8 de redes, ontem fiz redes", { assuntos: ["Redes"] }, 8],
      [
        "manda as favoritas de redes, ontem favoritei redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "manda 8 de redes de 2020, ontem fiz redes de 2020",
        { assuntos: ["Redes"], anoMin: 2020, anoMax: 2020 },
        8,
      ],
      [
        "manda segurança, ontem fiz redes sem segurança",
        { assuntos: ["Segurança"] },
        10,
      ],
      // Pedido que retoma fatia/status do relato treina o retomado.
      ["ontem fiz redes, manda redes de novo", { assuntos: ["Redes"] }, 10],
      ["ontem errei redes, manda as erradas", { status: "erradas" }, 10],
      [
        "ontem favoritei redes, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
      ],
      // Relativa de status é especificação do pedido, não relato.
      [
        "questões que eu errei de português, manda aí",
        { disciplinas: ["Português"], status: "erradas" },
        10,
      ],
      [
        "as que eu favoritei de redes, manda 8",
        { assuntos: ["Redes"], status: "favoritas" },
        8,
      ],
      [
        "manda as que eu errei de português",
        { disciplinas: ["Português"], status: "erradas" },
        10,
      ],
      [
        "quero refazer as que errei de sintaxe",
        { assuntos: ["Sintaxe"], status: "erradas" },
        10,
      ],
      [
        "questões respondidas de redes",
        { assuntos: ["Redes"], status: "respondidas" },
        10,
      ],
      // Meta retomada por pedido genérico continua como antes.
      [
        "quero melhorar em inglês, manda questões agora",
        { disciplinas: ["Inglês"] },
        10,
      ],
      // Afirmada do contraste continua afirmando.
      [
        "o que eu mais quero é redes, manda 8 de nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        8,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest("vamos ver as que eu errei", taxonomy),
    ).toBeNull();
    // Fatia desconhecida só no relato não bloqueia o pedido da outra.
    expect(
      parseMentorQuestionRequest(
        "errei questões de astrofísica ontem, manda 8 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
    expect(
      parseMentorQuestionRequest(
        "estudei redes ontem, manda 8 de astrofísica",
        taxonomy,
      ),
    ).toBeNull();
  });
});

describe("rodada 14: afirmação de estado/opinião não contamina o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Nuvem",
      "Segurança",
      "Probabilidade",
      "Estatística",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos do verificador: estado antes/depois e sob subordinada", () => {
    for (const [text, filter, n] of [
      ["redes é meu ponto forte, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["sou bom em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["sou fraco em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem, sou bom em redes", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem, sou fraco em redes", { assuntos: ["Nuvem"] }, 6],
      ["redes eu já domino, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes eu já sei, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes eu já entendo, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "minha maior dificuldade é probabilidade, manda 6 de estatística",
        { assuntos: ["Estatística"] },
        6,
      ],
      [
        "o problema é sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "probabilidade tá tranquilo pra mim, manda 6 de estatística",
        { assuntos: ["Estatística"] },
        6,
      ],
      ["em redes eu vou bem, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes não é problema, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "porque sou fraco em redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "como redes é meu ponto forte, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["já que eu domino redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "manda 6 de nuvem porque sou fraco em redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem como redes é meu ponto forte",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem já que eu vou bem em redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.label, text).not.toContain("Probabilidade");
      expect(action?.label, text).not.toContain("Sintaxe");
    }
    // Estado solo é conversa; pedido genérico não herda a fatia do
    // estado, igual ao relato.
    for (const text of [
      "sou bom em redes",
      "redes é meu ponto forte",
      "minha maior dificuldade é probabilidade",
      "em redes eu vou bem",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    for (const text of [
      "sou fraco em redes, manda questões",
      "manda questões, sou fraco em redes",
      "minha maior dificuldade é probabilidade, manda questões",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({});
      expect(action?.n, text).toBe(10);
    }
  });

  it("mesmo assunto retomado e composto do pedido preservados", () => {
    for (const [text, filter, n] of [
      [
        "sou fraco em probabilidade, manda 6 de probabilidade",
        { assuntos: ["Probabilidade"] },
        6,
      ],
      [
        "manda 6 de probabilidade, sou fraco em probabilidade",
        { assuntos: ["Probabilidade"] },
        6,
      ],
      [
        "sou fraco em probabilidade, manda 6 de probabilidade e estatística",
        { assuntos: ["Probabilidade", "Estatística"] },
        6,
      ],
      [
        "manda 6 de redes e nuvem, sou fraco em segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    const composto = parseMentorQuestionRequest(
      "manda 6 de redes e nuvem",
      taxonomy,
    );
    expect(composto?.filter.assuntos).toEqual(["Redes", "Nuvem"]);
    expect(composto?.n).toBe(6);
    expect(composto?.route).toContain("assunto=Redes");
  });

  it("'manda 5 não respondidas de redes' tem n=5 (frase de status contada)", () => {
    for (const [text, filter, n] of [
      [
        "manda 5 não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
      [
        "manda seis não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        6,
      ],
      [
        "quero 5 não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
      ["separa 5 não respondidas", { status: "nao_respondidas" }, 5],
      [
        "5 não respondidas de redes aí",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
      [
        "manda cinco ainda não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
      [
        "manda uma não respondida de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        1,
      ],
      [
        "manda uma dúzia não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        12,
      ],
      [
        "manda uma dúzia de não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        12,
      ],
      [
        "manda 5 que eu errei de redes",
        { assuntos: ["Redes"], status: "erradas" },
        5,
      ],
      [
        "sou fraco em nuvem, manda 5 não respondidas de redes",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
      [
        "manda 5 não respondidas de redes, sou fraco em nuvem",
        { assuntos: ["Redes"], status: "nao_respondidas" },
        5,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.route, text).toContain(`status=${filter.status}`);
    }
  });

  it("variantes novas por classe: autoavaliação, domínio, nominal, opinião", () => {
    for (const text of [
      // Autoavaliação e desempenho.
      "estou bem em redes, manda 6 de nuvem",
      "tô mal em redes, manda 6 de nuvem",
      "ando fraco em redes, manda 6 de nuvem",
      "sou péssimo em redes, manda 6 de nuvem",
      "não sou bom em redes, manda 6 de nuvem",
      "em redes sou fraco, manda 6 de nuvem",
      "em banco de dados eu vou mal, manda 6 de nuvem",
      "vou mal em redes, manda 6 de nuvem",
      "me saio mal em redes, manda 6 de nuvem",
      "eu mando bem em redes, manda 6 de nuvem",
      "tô indo mal em redes, manda 6 de nuvem",
      "meu nível em redes é baixo, manda 6 de nuvem",
      "minha base em redes é fraca, manda 6 de nuvem",
      // Domínio/conhecimento, negado e topicalizado.
      "eu já domino redes, manda 6 de nuvem",
      "eu não domino redes, manda 6 de nuvem",
      "ainda não sei redes, manda 6 de nuvem",
      "não conheço redes, manda 6 de nuvem",
      "conheço bem redes, manda 6 de nuvem",
      "entendo de redes, manda 6 de nuvem",
      "de redes eu entendo, manda 6 de nuvem",
      "manjo de redes, manda 6 de nuvem",
      "o que eu mais domino é redes, manda 6 de nuvem",
      "tenho domínio de redes, manda 6 de nuvem",
      // Dificuldade/força nominal.
      "redes é meu ponto fraco, manda 6 de nuvem",
      "meu ponto forte é redes, manda 6 de nuvem",
      "meu forte é redes, manda 6 de nuvem",
      "meu fraco é redes, manda 6 de nuvem",
      "probabilidade é minha maior dificuldade, manda 6 de estatística",
      "tenho facilidade com redes, manda 6 de nuvem",
      "tenho muita dificuldade em probabilidade, manda 6 de estatística",
      "não tenho dificuldade em redes, manda 6 de nuvem",
      "meu problema é com sintaxe, manda 5 de morfologia",
      "sintaxe é o problema, manda 5 de morfologia",
      "dificuldade em probabilidade, manda 6 de estatística",
      // Facilidade opinada e travar/confundir.
      "probabilidade é fácil pra mim, manda 6 de estatística",
      "sintaxe é difícil, manda 5 de morfologia",
      "acho sintaxe difícil, manda 5 de morfologia",
      "considero probabilidade tranquila, manda 6 de estatística",
      "redes pra mim é tranquilo, manda 6 de nuvem",
      "é difícil redes, manda 6 de nuvem",
      "travo em probabilidade, manda 6 de estatística",
      "sofro com sintaxe, manda 5 de morfologia",
      // Tópico topicalizado com predicado anafórico.
      "redes, é meu ponto forte, manda 6 de nuvem",
      "probabilidade, minha maior dificuldade, manda 6 de estatística",
      "em redes, eu vou bem, manda 6 de nuvem",
      "redes, eu domino, manda 6 de nuvem",
      "sintaxe, o problema, manda 5 de morfologia",
      "probabilidade, é difícil, manda 6 de estatística",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      const expected = text.includes("estatística")
        ? "Estatística"
        : text.includes("morfologia")
          ? "Morfologia"
          : "Nuvem";
      expect(action?.filter.assuntos, text).toEqual([expected]);
      expect(action?.n, text).toBe(expected === "Morfologia" ? 5 : 6);
    }
    const confunde = parseMentorQuestionRequest(
      "confundo sintaxe com morfologia, manda 6 de redes",
      taxonomy,
    );
    expect(confunde?.filter).toEqual({ assuntos: ["Redes"] });
    expect(confunde?.n).toBe(6);
  });

  it("segmentação colada e subordinada, nas duas ordens", () => {
    for (const [text, n] of [
      ["sou fraco em redes manda 6 de nuvem", 6],
      ["sou fraco em redes quero 6 de nuvem", 6],
      ["sou fraco em redes umas de nuvem aí", 10],
      ["sou fraco em redes 6 de nuvem aí", 6],
      ["minha maior dificuldade é probabilidade 6 de estatística aí", 6],
      ["manda 6 de nuvem sou fraco em redes", 6],
      ["manda nuvem sou fraco em redes", 10],
      ["manda 6 de nuvem redes é meu ponto forte", 6],
      ["manda 6 de nuvem eu domino redes", 6],
      ["manda 6 de nuvem em redes eu vou bem", 6],
      ["manda 6 de nuvem minha maior dificuldade é redes", 6],
      ["manda 6 de nuvem probabilidade tá tranquilo pra mim", 6],
      ["manda 6 de nuvem e sou fraco em redes", 6],
      ["manda 6 de nuvem pois sou fraco em redes", 6],
      ["manda 6 de nuvem visto que domino redes", 6],
      ["como sou fraco em redes manda 6 de nuvem", 6],
      ["já que sou fraco em redes manda 6 de nuvem", 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([
        text.includes("estatística") ? "Estatística" : "Nuvem",
      ]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("fatia, banca, ano, formato, status, modo e quantidade do estado não vazam", () => {
    for (const [text, filter, n, kind] of [
      [
        "sou fraco em português, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
        "treino",
      ],
      [
        "sou fraco na fgv, manda 6 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        6,
        "treino",
      ],
      [
        "sou fraco em redes de 2020, manda 6 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        6,
        "treino",
      ],
      [
        "sou bom em questões certo ou errado, manda 6 de nuvem múltipla escolha",
        { assuntos: ["Nuvem"], formatos: ["multipla_escolha"] },
        6,
        "treino",
      ],
      [
        "sou bom nas erradas de redes, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
        "treino",
      ],
      [
        "simulado de redes é meu ponto forte, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
        "treino",
      ],
      [
        "meu ponto forte são 20 questões de redes, manda nuvem",
        { assuntos: ["Nuvem"] },
        10,
        "treino",
      ],
      [
        "sou fraco em redes, segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
        "treino",
      ],
      [
        "sou bom em redes e nuvem, manda 6 de segurança",
        { assuntos: ["Segurança"] },
        6,
        "treino",
      ],
      [
        "sou fraco em redes, manda um simulado de nuvem",
        { assuntos: ["Nuvem"] },
        20,
        "simulado",
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe(kind);
    }
    // Fatia desconhecida só no estado não bloqueia; no pedido, bloqueia.
    expect(
      parseMentorQuestionRequest(
        "sou fraco em astrofísica, manda 6 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
    expect(
      parseMentorQuestionRequest(
        "sou fraco em redes, manda 6 de astrofísica",
        taxonomy,
      ),
    ).toBeNull();
    // Negação/exclusão ao redor do estado seguem valendo.
    expect(
      parseMentorQuestionRequest(
        "sou fraco em redes, não manda nuvem",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "sou fraco em redes, nada de nuvem, manda 6 de segurança",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Segurança"] });
  });

  it("meta, relativa de especificação e contraste não viram estado", () => {
    for (const [text, filter, n] of [
      [
        "quero ficar bom em inglês, manda questões agora",
        { disciplinas: ["Inglês"] },
        10,
      ],
      [
        "quero melhorar em redes, manda questões agora",
        { assuntos: ["Redes"] },
        10,
      ],
      ["questões que eu já sei de redes, manda 6", { assuntos: ["Redes"] }, 6],
      ["as que eu domino de redes, manda 6", { assuntos: ["Redes"] }, 6],
      ["questões em que sou bom de redes, manda 6", { assuntos: ["Redes"] }, 6],
      ["questões difíceis de redes, manda aí", { assuntos: ["Redes"] }, 10],
      ["manda questões boas de redes", { assuntos: ["Redes"] }, 10],
      [
        "o que eu mais quero é redes, manda 8 de nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        8,
      ],
      [
        "não é matemática que eu quero, é estatística: manda 11",
        { assuntos: ["Estatística"] },
        11,
      ],
      ["é bom, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["eu sei, manda 6 de redes", { assuntos: ["Redes"] }, 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 15: cansaço/aversão e domínio habitual não contaminam o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Nuvem",
      "Segurança",
      "Probabilidade",
      "Estatística",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
      "Interpretação",
      "Gramática em contexto",
      "Vocabulário",
      "Pontuação",
    ],
  };

  it("exemplos do verificador: antes, depois, colado e sob subordinada", () => {
    for (const text of [
      // Antes do pedido.
      "cansei de redes, manda 6 de nuvem",
      "tô cansado de redes, manda 6 de nuvem",
      "estou cansado de redes, manda 6 de nuvem",
      "enjoei de redes, manda 6 de nuvem",
      "não aguento mais redes, manda 6 de nuvem",
      "redes me cansa, manda 6 de nuvem",
      "tô de saco cheio de redes, manda 6 de nuvem",
      "redes é moleza pra mim, manda 6 de nuvem",
      "eu gabarito redes, manda 6 de nuvem",
      // Depois do pedido.
      "manda 6 de nuvem, cansei de redes",
      "manda 6 de nuvem, tô cansado de redes",
      "manda 6 de nuvem, estou cansado de redes",
      "manda 6 de nuvem, enjoei de redes",
      "manda 6 de nuvem, não aguento mais redes",
      "manda 6 de nuvem, redes me cansa",
      "manda 6 de nuvem, tô de saco cheio de redes",
      "manda 6 de nuvem, redes é moleza pra mim",
      "manda 6 de nuvem, eu gabarito redes",
      // Colado, nas duas ordens.
      "cansei de redes manda 6 de nuvem",
      "tô cansado de redes manda 6 de nuvem",
      "enjoei de redes manda 6 de nuvem",
      "não aguento mais redes manda 6 de nuvem",
      "redes me cansa manda 6 de nuvem",
      "tô de saco cheio de redes manda 6 de nuvem",
      "redes é moleza pra mim manda 6 de nuvem",
      "eu gabarito redes manda 6 de nuvem",
      "manda 6 de nuvem cansei de redes",
      "manda 6 de nuvem tô cansado de redes",
      "manda 6 de nuvem enjoei de redes",
      "manda 6 de nuvem não aguento mais redes",
      "manda 6 de nuvem redes me cansa",
      "manda 6 de nuvem tô de saco cheio de redes",
      "manda 6 de nuvem redes é moleza pra mim",
      "manda 6 de nuvem eu gabarito redes",
      // Sob subordinada, nas duas ordens.
      "porque cansei de redes, manda 6 de nuvem",
      "como enjoei de redes, manda 6 de nuvem",
      "já que tô cansado de redes, manda 6 de nuvem",
      "manda 6 de nuvem porque cansei de redes",
      "manda 6 de nuvem como redes me cansa",
      "manda 6 de nuvem já que eu gabarito redes",
      "porque cansei de redes manda 6 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(6);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("Redes");
    }
    // Estado solo é conversa; pedido genérico não herda a fatia dele.
    for (const text of [
      "cansei de redes",
      "tô cansado de redes",
      "não aguento mais redes",
      "redes me cansa",
      "redes é moleza pra mim",
      "eu gabarito redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
    for (const text of [
      "cansei de redes, manda questões",
      "manda questões, cansei de redes",
      "enjoei de redes, manda questões",
      "redes é moleza pra mim, manda questões",
      "eu gabarito redes, manda questões",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({});
      expect(action?.n, text).toBe(10);
    }
  });

  it("variantes novas por classe: verbo, predicado, efeito, habitual", () => {
    for (const text of [
      // Verbo de cansaço/aversão com advérbio, reflexivo e gerúndio.
      "já cansei de redes, manda 6 de nuvem",
      "cansei demais de redes, manda 6 de nuvem",
      "eu me fartei de redes, manda 6 de nuvem",
      "me enchi de redes, manda 6 de nuvem",
      "tô enjoando de redes, manda 6 de nuvem",
      "não tô aguentando redes, manda 6 de nuvem",
      "não aguento ver redes, manda 6 de nuvem",
      "não suporto mais redes, manda 6 de nuvem",
      "odeio redes, manda 6 de nuvem",
      "detesto redes, manda 6 de nuvem",
      "amo redes, manda 6 de nuvem",
      "gosto de redes, manda 6 de nuvem",
      "não cansei de redes, manda 6 de nuvem",
      // Predicado de cansaço com cópula e fragmento sem cópula.
      "estou farto de redes, manda 6 de nuvem",
      "tô cheio de redes, manda 6 de nuvem",
      "estou exausto de redes, manda 6 de nuvem",
      "ando saturado de redes, manda 6 de nuvem",
      "fiquei enjoado de redes, manda 6 de nuvem",
      "cansado de redes, manda 6 de nuvem",
      "enjoado de redes, manda 6 de nuvem",
      "farto de redes, manda 6 de nuvem",
      "saco cheio de redes, manda 6 de nuvem",
      "meu saco encheu de redes, manda 6 de nuvem",
      "tenho aversão a redes, manda 6 de nuvem",
      "sinto cansaço de redes, manda 6 de nuvem",
      // Efeito da fatia e topicalização do objeto.
      "redes me enjoa, manda 6 de nuvem",
      "redes me irrita, manda 6 de nuvem",
      "redes me deixa cansado, manda 6 de nuvem",
      "redes está me cansando, manda 6 de nuvem",
      "redes cansa demais, manda 6 de nuvem",
      "de redes eu cansei, manda 6 de nuvem",
      "de redes não aguento mais, manda 6 de nuvem",
      "redes eu odeio, manda 6 de nuvem",
      // Facilidade nominal e domínio habitual, negado e com advérbio.
      "redes é moleza, manda 6 de nuvem",
      "redes pra mim é moleza, manda 6 de nuvem",
      "moleza pra mim é redes, manda 6 de nuvem",
      "acho redes moleza, manda 6 de nuvem",
      "gabarito redes, manda 6 de nuvem",
      "sempre gabarito redes, manda 6 de nuvem",
      "gabarito sempre redes, manda 6 de nuvem",
      "eu sempre gabarito em redes, manda 6 de nuvem",
      "não gabarito redes, manda 6 de nuvem",
      "nunca gabarito redes, manda 6 de nuvem",
      "de redes eu gabarito, manda 6 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(["Nuvem"]);
      expect(action?.n, text).toBe(6);
    }
    const fichinha = parseMentorQuestionRequest(
      "sintaxe é fichinha, manda 5 de morfologia",
      taxonomy,
    );
    expect(fichinha?.filter).toEqual({ assuntos: ["Morfologia"] });
    expect(fichinha?.n).toBe(5);
  });

  it("colado, anafórico, lista, composto e mesmo assunto retomado", () => {
    for (const [text, assuntos, n] of [
      ["manda 6 de nuvem e cansei de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem pois enjoei de redes", ["Nuvem"], 6],
      ["manda nuvem cansei de redes", ["Nuvem"], 10],
      ["manda 6 de nuvem cansado de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem saco cheio de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem de saco cheio de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem de redes eu cansei", ["Nuvem"], 6],
      ["manda 6 de nuvem já cansei de redes", ["Nuvem"], 6],
      ["manda questões cansei de redes", [], 10],
      ["cansei de redes 6 de nuvem aí", ["Nuvem"], 6],
      ["cansei de redes umas de nuvem aí", ["Nuvem"], 10],
      ["eu gabarito redes 6 de nuvem aí", ["Nuvem"], 6],
      // Tópico topicalizado com predicado anafórico.
      ["redes, cansei, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, tô cansado, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, não aguento mais, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, me cansa, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, eu gabarito, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, é moleza, manda 6 de nuvem", ["Nuvem"], 6],
      // Lista e composto do estado; composto do pedido preservado.
      ["cansei de redes e segurança, manda 6 de nuvem", ["Nuvem"], 6],
      ["cansei de redes, segurança, manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de redes e nuvem cansei de segurança", ["Redes", "Nuvem"], 6],
      ["manda 6 de redes e nuvem, cansei de segurança", ["Redes", "Nuvem"], 6],
      // Mesmo assunto explicitamente pedido de novo entra.
      ["cansei de redes, manda 6 de redes", ["Redes"], 6],
      ["manda 6 de redes, cansei de redes", ["Redes"], 6],
      ["eu gabarito redes, manda 6 de redes", ["Redes"], 6],
      ["manda 6 de redes, eu gabarito redes", ["Redes"], 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos ?? [], text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("fatia, banca, ano, formato, status, modo e quantidade do estado não vazam", () => {
    for (const [text, filter, n, kind] of [
      [
        "cansei de português, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
        "treino",
      ],
      [
        "cansei de redes da fgv, manda 6 de nuvem da cebraspe",
        { assuntos: ["Nuvem"], bancas: ["Cebraspe"] },
        6,
        "treino",
      ],
      [
        "cansei de redes de 2020, manda 6 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        6,
        "treino",
      ],
      [
        "cansei de redes certo ou errado, manda 6 de nuvem múltipla escolha",
        { assuntos: ["Nuvem"], formatos: ["multipla_escolha"] },
        6,
        "treino",
      ],
      [
        "cansei das erradas de redes, manda as favoritas de nuvem",
        { assuntos: ["Nuvem"], status: "favoritas" },
        10,
        "treino",
      ],
      [
        "cansei de simulado de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
        "treino",
      ],
      [
        "meu saco encheu com 20 questões de redes, manda nuvem",
        { assuntos: ["Nuvem"] },
        10,
        "treino",
      ],
      [
        "cansei de redes, manda um simulado de nuvem",
        { assuntos: ["Nuvem"] },
        20,
        "simulado",
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe(kind);
    }
    // Fatia desconhecida só no estado não bloqueia; no pedido, bloqueia.
    expect(
      parseMentorQuestionRequest(
        "cansei de astrofísica, manda 6 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
    expect(
      parseMentorQuestionRequest(
        "cansei de redes, manda 6 de astrofísica",
        taxonomy,
      ),
    ).toBeNull();
    // Negação/exclusão ao redor do estado seguem valendo.
    expect(
      parseMentorQuestionRequest("cansei de redes, não manda nuvem", taxonomy),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "cansei de redes, nada de nuvem, manda 6 de segurança",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Segurança"] });
  });

  it("meta, relativa de especificação e cansaço sem objeto não viram estado", () => {
    for (const [text, filter, n] of [
      ["quero gabaritar redes, manda questões", { assuntos: ["Redes"] }, 10],
      [
        "manda questões que eu gabarito de redes, 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que eu gabarito de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      ["manda as que eu gabarito de redes, 6", { assuntos: ["Redes"] }, 6],
      ["manda as que eu odeio de redes, 6", { assuntos: ["Redes"] }, 6],
      ["questões que me cansam de redes, manda 6", { assuntos: ["Redes"] }, 6],
      ["manda questões moleza de redes", { assuntos: ["Redes"] }, 10],
      ["é moleza, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["cansei, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["tô cansado, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["não aguento mais, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["tô de saco cheio, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      // Tolerância negada com "que venha" é recusa, não estado: depois
      // do pedido, cancela a fatia pedida.
      [
        "não tolero que venha redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest(
        "manda 6 de redes, não tolero que venha redes",
        taxonomy,
      ),
    ).toBeNull();
  });

  it("apelido canônico: interpretação de texto e gramática", () => {
    for (const [text, filter, n] of [
      ["manda 6 de interpretação de texto", { assuntos: ["Interpretação"] }, 6],
      [
        "quero questões de interpretação de texto, 8",
        { assuntos: ["Interpretação"] },
        8,
      ],
      ["manda 6 de interpretação textual", { assuntos: ["Interpretação"] }, 6],
      ["interpretação de texto, manda 6", { assuntos: ["Interpretação"] }, 6],
      [
        "interpretação de texto e sintaxe, manda 6",
        { assuntos: ["Interpretação", "Sintaxe"] },
        6,
      ],
      [
        "quero umas de interpretação de texto aí",
        { assuntos: ["Interpretação"] },
        10,
      ],
      ["manda 6 de gramática", { assuntos: ["Gramática em contexto"] }, 6],
      [
        "quero 8 de gramática em contexto",
        { assuntos: ["Gramática em contexto"] },
        8,
      ],
      ["gramática, manda 6", { assuntos: ["Gramática em contexto"] }, 6],
      ["manda 6, gramática", { assuntos: ["Gramática em contexto"] }, 6],
      ["de gramática, manda 6", { assuntos: ["Gramática em contexto"] }, 6],
      ["umas de gramática aí", { assuntos: ["Gramática em contexto"] }, 10],
      [
        "manda 6 de gramática da fgv",
        { assuntos: ["Gramática em contexto"], bancas: ["FGV"] },
        6,
      ],
      // Apelido sob exclusão e dentro do estado não vaza.
      [
        "não quero interpretação de texto, manda 6 de sintaxe",
        { assuntos: ["Sintaxe"] },
        6,
      ],
      ["não quero gramática, manda 6 de sintaxe", { assuntos: ["Sintaxe"] }, 6],
      ["manda 6 de sintaxe sem gramática", { assuntos: ["Sintaxe"] }, 6],
      [
        "cansei de interpretação de texto, manda 6 de sintaxe",
        { assuntos: ["Sintaxe"] },
        6,
      ],
      [
        "manda 6 de sintaxe, cansei de interpretação de texto",
        { assuntos: ["Sintaxe"] },
        6,
      ],
      ["cansei de gramática, manda 6 de sintaxe", { assuntos: ["Sintaxe"] }, 6],
      ["manda 6 de sintaxe, cansei de gramática", { assuntos: ["Sintaxe"] }, 6],
      [
        "eu gabarito interpretação de texto, manda 6 de sintaxe",
        { assuntos: ["Sintaxe"] },
        6,
      ],
      [
        "cansei de redes, manda 6 de gramática",
        { assuntos: ["Gramática em contexto"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    const composto = parseMentorQuestionRequest(
      "manda 6 de gramática e sintaxe",
      taxonomy,
    );
    expect(composto?.filter.assuntos).toEqual(
      expect.arrayContaining(["Gramática em contexto", "Sintaxe"]),
    );
    expect(composto?.filter.assuntos).toHaveLength(2);
    // Nome canônico sai com a grafia da taxonomia instalada.
    expect(
      parseMentorQuestionRequest("manda 6 de interpretação de texto", {
        assuntos: ["interpretação", "sintaxe"],
      })?.filter,
    ).toEqual({ assuntos: ["interpretação"] });
    // Mapeamento de tópico usa o mesmo apelido.
    expect(
      mapTopicToBankSlice({
        topicName: "interpretação de texto",
        disciplineName: "Português",
        taxonomy,
      }),
    ).toEqual({ disciplina: "Português", assunto: "Interpretação" });
    expect(
      mapTopicToBankSlice({
        topicName: "gramática",
        disciplineName: "Português",
        taxonomy,
      }),
    ).toEqual({ disciplina: "Português", assunto: "Gramática em contexto" });
  });

  it("apelido só quando seguro: ambíguo, próprio ou sem canônico não redireciona", () => {
    // Outro assunto começando pelo apelido torna "gramática" ambíguo.
    expect(
      parseMentorQuestionRequest("manda 6 de gramática", {
        assuntos: ["Gramática em contexto", "Gramática normativa", "Sintaxe"],
      }),
    ).toBeNull();
    expect(
      mapTopicToBankSlice({
        topicName: "gramática",
        taxonomy: {
          assuntos: ["Gramática em contexto", "Gramática normativa"],
        },
      }).assunto,
    ).toBeUndefined();
    // Assunto próprio com o nome do apelido casa pelo nome exato.
    expect(
      parseMentorQuestionRequest("manda 6 de gramática", {
        assuntos: ["Gramática", "Gramática em contexto"],
      })?.filter,
    ).toEqual({ assuntos: ["Gramática"] });
    // Sem o canônico na taxonomia, apelido não inventa fatia.
    expect(
      parseMentorQuestionRequest("manda 6 de gramática", {
        assuntos: ["Sintaxe"],
      }),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest("manda 6 de interpretação de texto", {
        assuntos: ["Sintaxe"],
      }),
    ).toBeNull();
  });
});

describe("rodada 16: aversão residual não contamina o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Nuvem",
      "Segurança",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos: efeito, nominal com artigo/adjetivo e experienciador, antes/depois/genérico", () => {
    for (const state of [
      // Efeito da fatia sobre o aluno.
      "redes me dá sono",
      "redes me dá preguiça",
      "redes me dá tédio",
      "redes me dá enjoo",
      "redes me enche o saco",
      // Nominal com artigo + adjetivo.
      "sinto uma aversão enorme a redes",
      "tenho uma aversão enorme a redes",
      "sinto um cansaço enorme de redes",
      "tenho um cansaço enorme de redes",
      "sinto um tédio enorme de redes",
      "tenho um tédio enorme de redes",
      // Experienciador.
      "tenho pavor de redes",
      "sinto pavor de redes",
      "tô com pavor de redes",
      "tenho medo de redes",
      "sinto medo de redes",
      "tô com medo de redes",
      "tenho horror de redes",
      "sinto horror de redes",
      "tô com horror de redes",
      "tenho nojo de redes",
      "sinto nojo de redes",
      "tô com nojo de redes",
      "tenho preguiça de redes",
      "sinto preguiça de redes",
      "tô com preguiça de redes",
    ]) {
      for (const text of [
        `${state}, manda 6 de nuvem`,
        `manda 6 de nuvem, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
        expect(action?.n, text).toBe(6);
        expect(action?.kind, text).toBe("treino");
        expect(action?.label, text).not.toContain("Redes");
        expect(action?.route, text).not.toContain("Redes");
      }
      // Pedido genérico não herda a fatia do estado, em qualquer ordem.
      for (const text of [
        `${state}, manda questões`,
        `manda questões, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(10);
      }
      // Estado solo é conversa.
      expect(parseMentorQuestionRequest(state, taxonomy), state).toBeNull();
    }
  });

  it("variantes novas por classe: quantificador, adjetivo, verbo e fatia", () => {
    for (const text of [
      // Efeito com quantificador/artigo e verbos da mesma classe.
      "redes me dá muito sono, manda 6 de nuvem",
      "redes me dá um sono enorme, manda 6 de nuvem",
      "sintaxe me dá preguiça, manda 6 de nuvem",
      "banco de dados me dá sono, manda 6 de nuvem",
      "redes me causa preguiça, manda 6 de nuvem",
      "redes me provoca tédio, manda 6 de nuvem",
      "redes me traz enjoo, manda 6 de nuvem",
      "redes me gera sono, manda 6 de nuvem",
      "redes me passa preguiça, manda 6 de nuvem",
      "redes tá me dando sono, manda 6 de nuvem",
      "redes não me dá sono, manda 6 de nuvem",
      "redes enche meu saco, manda 6 de nuvem",
      "redes me encheu o saco, manda 6 de nuvem",
      "redes está me enchendo o saco, manda 6 de nuvem",
      "redes e segurança me dão preguiça, manda 6 de nuvem",
      // Nominal com outro adjetivo, quantificador e adjetivo antes.
      "tenho um medo gigante de redes, manda 6 de nuvem",
      "sinto uma preguiça imensa de redes, manda 6 de nuvem",
      "tô com um pavor absurdo de redes, manda 6 de nuvem",
      "tenho muita preguiça de redes, manda 6 de nuvem",
      "sinto um enorme tédio de redes, manda 6 de nuvem",
      "tenho uma enorme aversão a redes, manda 6 de nuvem",
      "tenho um pouco de medo de redes, manda 6 de nuvem",
      // Experienciador com sujeito, negação e cópula variada.
      "eu tenho medo de redes, manda 6 de nuvem",
      "eu sinto medo de redes, manda 6 de nuvem",
      "não tenho medo de redes, manda 6 de nuvem",
      "estou com medo de redes, manda 6 de nuvem",
      "ando com preguiça de redes, manda 6 de nuvem",
      "fiquei com medo de redes, manda 6 de nuvem",
      "sinto até nojo de redes, manda 6 de nuvem",
      // Fragmento nominal e topicalização do objeto.
      "uma aversão enorme a redes, manda 6 de nuvem",
      "um tédio enorme de redes, manda 6 de nuvem",
      "medo de redes, manda 6 de nuvem",
      "minha aversão a redes, manda 6 de nuvem",
      "de redes eu tenho medo, manda 6 de nuvem",
      "redes eu tenho medo, manda 6 de nuvem",
      "redes tenho medo, manda 6 de nuvem",
      "redes tô com preguiça, manda 6 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(["Nuvem"]);
      expect(action?.n, text).toBe(6);
    }
    const sintaxe = parseMentorQuestionRequest(
      "sintaxe me dá preguiça, manda 5 de morfologia",
      taxonomy,
    );
    expect(sintaxe?.filter).toEqual({ assuntos: ["Morfologia"] });
    expect(sintaxe?.n).toBe(5);
  });

  it("colado, subordinada, anafórico, composto e mesmo assunto retomado", () => {
    for (const [text, assuntos, n] of [
      // Colado nas duas ordens, uma por família.
      ["redes me dá sono manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem redes me dá sono", ["Nuvem"], 6],
      ["redes me enche o saco manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem redes me enche o saco", ["Nuvem"], 6],
      ["sinto uma aversão enorme a redes manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem sinto uma aversão enorme a redes", ["Nuvem"], 6],
      ["tenho um cansaço enorme de redes manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem tenho um cansaço enorme de redes", ["Nuvem"], 6],
      ["tenho medo de redes manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem tenho medo de redes", ["Nuvem"], 6],
      ["tô com preguiça de redes manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem tô com preguiça de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem ando com preguiça de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem eu sinto medo de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem redes está me enchendo o saco", ["Nuvem"], 6],
      ["manda 6 de nuvem redes não me dá sono", ["Nuvem"], 6],
      ["manda 6 de nuvem uma aversão enorme a redes", ["Nuvem"], 6],
      ["manda 6 de nuvem medo de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem e medo de redes", ["Nuvem"], 6],
      ["manda questões medo de redes", [], 10],
      // Sob subordinada, nas duas ordens.
      ["porque redes me dá sono, manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem porque redes me enche o saco", ["Nuvem"], 6],
      ["já que tenho medo de redes manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem como sinto uma aversão enorme a redes", ["Nuvem"], 6],
      // Tópico topicalizado com predicado anafórico.
      ["redes, me dá sono, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, me enche o saco, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, tenho medo, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, tô com preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, sinto uma aversão enorme, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, uma aversão enorme, manda questões", [], 10],
      // Composto do pedido preservado; estado com objeto próprio depois.
      [
        "manda 6 de redes e nuvem, tenho medo de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      [
        "manda 6 de redes e nuvem tenho medo de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      [
        "manda 6 de redes e nuvem tô com preguiça de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      // Mesmo assunto explicitamente pedido de novo entra.
      ["redes me dá sono, manda 6 de redes", ["Redes"], 6],
      ["tenho medo de redes, manda 6 de redes", ["Redes"], 6],
      ["manda 6 de redes, tenho medo de redes", ["Redes"], 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos ?? [], text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
    // Fatia desconhecida só no estado não bloqueia; no pedido, bloqueia.
    expect(
      parseMentorQuestionRequest(
        "tenho medo de astrofísica, manda 6 de nuvem",
        taxonomy,
      )?.filter,
    ).toEqual({ assuntos: ["Nuvem"] });
    expect(
      parseMentorQuestionRequest(
        "tenho medo de redes, manda 6 de astrofísica",
        taxonomy,
      ),
    ).toBeNull();
    expect(
      parseMentorQuestionRequest(
        "tenho medo de redes, não manda nuvem",
        taxonomy,
      ),
    ).toBeNull();
  });

  it("relativa de especificação, meta e aversão sem objeto não viram estado", () => {
    for (const [text, filter, n] of [
      [
        "questões que me dão sono de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "manda questões que me enchem o saco de redes, 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que eu tenho medo de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões de redes que me dão sono, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "quero questões que me dão sono de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      // Nominal governado por meta é objeto dela, não fragmento de estado.
      [
        "quero vencer o medo de redes, manda questões",
        { assuntos: ["Redes"] },
        10,
      ],
      [
        "quero superar o cansaço de redes, manda questões",
        { assuntos: ["Redes"] },
        10,
      ],
      // "Me dá/passa" com objeto de treino continua pedido.
      ["me dá questões de redes", { assuntos: ["Redes"] }, 10],
      ["me passa questões de redes", { assuntos: ["Redes"] }, 10],
      ["me dá umas de redes", { assuntos: ["Redes"] }, 10],
      // Sem objeto, a aversão não afirma fatia e não bloqueia o pedido.
      ["tenho medo, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["tô com preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["me dá sono, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["me enche o saco, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      [
        "sinto uma aversão enorme, manda 6 de redes",
        { assuntos: ["Redes"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 17: aversão residual 2 não contamina o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Licitações",
      "Atos",
      "Redes",
      "Nuvem",
      "Segurança",
      "Sintaxe",
      "Morfologia",
      "banco de dados",
    ],
  };

  it("exemplos: deixa-com, dá impessoal, paradigma, possessivo, exclamativo e onset, antes/depois/genérico", () => {
    for (const state of [
      // Efeito deixa-com.
      "licitações me deixa com preguiça",
      "licitações me deixa com sono",
      // Dá impessoal.
      "dá preguiça só de pensar em licitações",
      "dá uma preguiça de licitações",
      // Experienciador em outro tempo/aspecto.
      "estou sentindo preguiça de licitações",
      "tô sentindo preguiça de licitações",
      "tenho sentido preguiça de licitações",
      "eu tinha medo de licitações",
      "eu sentia uma aversão enorme a licitações",
      "sempre tive pavor de licitações",
      "já tive pavor de licitações",
      "venho tendo medo de licitações",
      // Possessivo/superlativo com cópula.
      "meu pavor é licitações",
      "meu maior medo é licitações",
      // Exclamativo, com objeto e topicalizado.
      "que preguiça de licitações",
      "licitações, que preguiça",
      // Complemento oracional, contração, aquisição, quantificador
      // nulo, adjetivo, relativa do experienciador e onset.
      "tenho medo que caia licitações",
      "tenho aversão às licitações",
      "criei aversão a licitações",
      "desenvolvi aversão a licitações",
      "tenho zero preguiça de licitações",
      "preguiça desgraçada de licitações",
      "tenho uma preguiça desgraçada de licitações",
      "a preguiça que eu tenho de licitações é enorme",
      "me bate uma preguiça de licitações",
      "bate um sono com licitações",
    ]) {
      for (const text of [
        `${state}, manda 6 de atos`,
        `manda 6 de atos, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({ assuntos: ["Atos"] });
        expect(action?.n, text).toBe(6);
        expect(action?.kind, text).toBe("treino");
        expect(action?.label, text).not.toContain("Licitações");
        expect(action?.route, text).not.toContain("Licitações");
      }
      // Pedido genérico não herda a fatia do estado, em qualquer ordem.
      for (const text of [
        `${state}, manda questões`,
        `manda questões, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(10);
      }
      // Estado solo é conversa.
      expect(parseMentorQuestionRequest(state, taxonomy), state).toBeNull();
    }
  });

  it("variantes novas por classe: verbo, tempo, quantificador, adjetivo e fatia", () => {
    for (const text of [
      // Deixa-com com outra fatia, número, tempo e sem sujeito.
      "sintaxe me deixa com preguiça, manda 6 de nuvem",
      "banco de dados me deixa com sono, manda 6 de nuvem",
      "redes me deixam com preguiça, manda 6 de nuvem",
      "redes me deixou com preguiça, manda 6 de nuvem",
      "redes está me deixando com sono, manda 6 de nuvem",
      "me deixa com preguiça de redes, manda 6 de nuvem",
      "me deixou com um sono enorme de redes, manda 6 de nuvem",
      // Dá impessoal com outro complemento e tempo.
      "dá preguiça de redes, manda 6 de nuvem",
      "dá um sono enorme só de pensar em redes, manda 6 de nuvem",
      "dá preguiça só de falar em redes, manda 6 de nuvem",
      "dá preguiça pensando em redes, manda 6 de nuvem",
      "deu uma preguiça de redes, manda 6 de nuvem",
      // Paradigma do experienciador: auxiliar, perfeito, passado,
      // advérbio empilhado, inception e ficar-com.
      "estava sentindo preguiça de redes, manda 6 de nuvem",
      "ando sentindo medo de redes, manda 6 de nuvem",
      "venho sentindo preguiça de redes, manda 6 de nuvem",
      "estou tendo medo de redes, manda 6 de nuvem",
      "tinha sentido preguiça de redes, manda 6 de nuvem",
      "eu senti medo de redes, manda 6 de nuvem",
      "nunca tive medo de redes, manda 6 de nuvem",
      "eu sempre tive pavor de redes, manda 6 de nuvem",
      "comecei a ter medo de redes, manda 6 de nuvem",
      "passei a sentir aversão a redes, manda 6 de nuvem",
      "estou ficando com preguiça de redes, manda 6 de nuvem",
      "ficando com medo de redes, manda 6 de nuvem",
      "sentindo preguiça de redes, manda 6 de nuvem",
      // Possessivo/superlativo com cópula, nas duas ordens.
      "meu maior pavor é redes, manda 6 de nuvem",
      "minha maior preguiça é redes, manda 6 de nuvem",
      "o meu medo é redes, manda 6 de nuvem",
      "redes é meu maior medo, manda 6 de nuvem",
      // Exclamativo com outro nominal/adjetivo/efeito e topicalizado.
      "que sono de redes, manda 6 de nuvem",
      "que preguiça enorme de redes, manda 6 de nuvem",
      "que preguiça me dá redes, manda 6 de nuvem",
      "redes, que sono, manda 6 de nuvem",
      // Complemento oracional, contração, aquisição e quantificador.
      "tenho medo que apareça redes, manda 6 de nuvem",
      "tenho receio que caia redes, manda 6 de nuvem",
      "tenho aversão aos atos, manda 6 de nuvem",
      "criei um pavor de redes, manda 6 de nuvem",
      "peguei nojo de redes, manda 6 de nuvem",
      "tenho nenhuma preguiça de redes, manda 6 de nuvem",
      "não tenho nenhuma preguiça de redes, manda 6 de nuvem",
      "tenho alguma preguiça de redes, manda 6 de nuvem",
      "preguiça maldita de redes, manda 6 de nuvem",
      "tenho uma preguiça pra caramba de redes, manda 6 de nuvem",
      "o medo que eu tinha de redes era enorme, manda 6 de nuvem",
      "a aversão que sinto por redes é enorme, manda 6 de nuvem",
      // Onset com outro verbo/tempo.
      "me bateu um medo de redes, manda 6 de nuvem",
      "bate uma preguiça de redes, manda 6 de nuvem",
      "vem uma preguiça de redes, manda 6 de nuvem",
      "me vem um sono com redes, manda 6 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual(["Nuvem"]);
      expect(action?.n, text).toBe(6);
    }
    const sintaxe = parseMentorQuestionRequest(
      "sintaxe me deixa com preguiça, manda 5 de morfologia",
      taxonomy,
    );
    expect(sintaxe?.filter).toEqual({ assuntos: ["Morfologia"] });
    expect(sintaxe?.n).toBe(5);
  });

  it("colado, subordinada, anafórico, composto e mesmo assunto retomado", () => {
    for (const [text, assuntos, n] of [
      // Colado depois do pedido, uma por família.
      ["manda 6 de nuvem redes me deixa com preguiça", ["Nuvem"], 6],
      ["manda 6 de nuvem dá preguiça só de pensar em redes", ["Nuvem"], 6],
      ["manda 6 de nuvem estou sentindo preguiça de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem sempre tive pavor de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem eu sempre tive pavor de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem meu maior medo é redes", ["Nuvem"], 6],
      ["manda 6 de nuvem que preguiça de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem redes que preguiça", ["Nuvem"], 6],
      ["manda 6 de nuvem tenho medo que caia redes", ["Nuvem"], 6],
      [
        "manda 6 de nuvem a preguiça que eu tenho de redes é enorme",
        ["Nuvem"],
        6,
      ],
      ["manda 6 de nuvem me bate uma preguiça de redes", ["Nuvem"], 6],
      ["manda 6 de nuvem bate um sono com redes", ["Nuvem"], 6],
      // Sob subordinada, nas duas ordens.
      ["porque redes me deixa com preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["manda 6 de nuvem porque dá preguiça de redes", ["Nuvem"], 6],
      ["já que sempre tive pavor de redes manda 6 de nuvem", ["Nuvem"], 6],
      // Tópico topicalizado com predicado anafórico.
      ["redes, me deixa com preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, dá preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, me bate uma preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, bate um sono, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, estou sentindo preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, sempre tive pavor, manda 6 de nuvem", ["Nuvem"], 6],
      ["redes, meu maior medo, manda 6 de nuvem", ["Nuvem"], 6],
      ["de redes eu tinha medo, manda 6 de nuvem", ["Nuvem"], 6],
      ["de redes sempre tive pavor, manda 6 de nuvem", ["Nuvem"], 6],
      ["de redes que preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      // Composto do pedido preservado; estado com objeto próprio depois.
      [
        "manda 6 de redes e nuvem, sempre tive pavor de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      [
        "manda 6 de redes e nuvem sempre tive pavor de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      [
        "manda 6 de redes e nuvem eu sempre tive medo de segurança",
        ["Redes", "Nuvem"],
        6,
      ],
      // Mesmo assunto explicitamente pedido de novo entra.
      ["que preguiça de redes, manda 6 de redes", ["Redes"], 6],
      ["meu maior medo é redes, manda 6 de redes", ["Redes"], 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos ?? [], text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("relativa de especificação, meta e aversão sem objeto não viram estado", () => {
    for (const [text, filter, n] of [
      [
        "questões que me deixam com preguiça de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que dão preguiça de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que eu tinha medo de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que eu sempre tive medo de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "manda questões que eu sempre tive medo de redes, 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "questões que são meu maior medo de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "manda questões que são meu maior medo de redes, 6",
        { assuntos: ["Redes"] },
        6,
      ],
      // Nominal governado por meta é objeto dela, não estado solto.
      [
        "quero vencer meu maior medo de redes, manda questões",
        { assuntos: ["Redes"] },
        10,
      ],
      [
        "quero perder a preguiça que eu tenho de redes, manda questões",
        { assuntos: ["Redes"] },
        10,
      ],
      // Sem objeto, a aversão não afirma fatia e não bloqueia o pedido.
      ["dá preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["me bate uma preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["bate um sono, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["me deixa com preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["que preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["estou sentindo preguiça, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["eu tinha medo, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["meu maior medo, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      // "Dá" com objeto de treino continua pedido.
      ["me dá questões de redes", { assuntos: ["Redes"] }, 10],
      ["dá questões de redes", { assuntos: ["Redes"] }, 10],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 18: aversão residual 3 não contamina o pedido", () => {
  const taxonomy = {
    assuntos: [
      "Probabilidade",
      "Aritmética",
      "Redes",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
    ],
  };

  it("exemplos: advérbio no deixa-com, saco, quando aparece/cai/vejo e sujeito posposto", () => {
    for (const state of [
      // 1) Advérbio entre o verbo e o "com".
      "probabilidade me deixa sempre com tédio",
      "probabilidade me deixa logo com tédio",
      "probabilidade me deixa até com tédio",
      "probabilidade me deixa já com tédio",
      "probabilidade me deixa muito com tédio",
      // 2) Nominal idiomático "saco": exclamativo, topicalizado e
      // predicado com cópula.
      "que saco de probabilidade",
      "probabilidade, que saco",
      "probabilidade que saco",
      "probabilidade é um saco",
      // 3) Objeto sob subordinada temporal.
      "me bate um tédio quando aparece probabilidade",
      "dá preguiça quando aparece probabilidade",
      "me bate um tédio quando cai probabilidade",
      "dá preguiça quando cai probabilidade",
      "me bate um tédio quando vejo probabilidade",
      "dá preguiça quando vejo probabilidade",
      // 4) Sujeito posposto sem preposição.
      "me deixa com tédio probabilidade",
    ]) {
      for (const text of [
        `${state}, manda 7 de aritmética`,
        `manda 7 de aritmética, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action, text).not.toBeNull();
        expect(action?.filter, text).toEqual({ assuntos: ["Aritmética"] });
        expect(action?.n, text).toBe(7);
        expect(action?.kind, text).toBe("treino");
        expect(action?.label, text).not.toContain("Probabilidade");
        expect(action?.route, text).not.toContain("Probabilidade");
      }
      // Pedido genérico não herda a fatia do estado, em qualquer ordem.
      for (const text of [
        `${state}, manda questões`,
        `manda questões, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(10);
      }
      // Simulado genérico também não ganha o assunto do estado.
      for (const text of [
        `${state}, manda um simulado`,
        `manda um simulado, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(20);
        expect(action?.kind, text).toBe("simulado");
        expect(action?.label, text).not.toContain("Probabilidade");
      }
      // Estado solo é conversa.
      expect(parseMentorQuestionRequest(state, taxonomy), state).toBeNull();
    }
  });

  it("variantes novas: advérbio em outro verbo/nominal/fatia e deixa-cansado", () => {
    for (const [text, assuntos, n] of [
      [
        "sintaxe me deixa logo com sono, manda 5 de morfologia",
        ["Morfologia"],
        5,
      ],
      ["redes me deixam até com preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      [
        "probabilidade me deixou já com tédio, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade está me deixando sempre com tédio, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa sempre com tédio de probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade, me deixa sempre com tédio, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "de probabilidade me deixa sempre com tédio, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      // Mesmo slot de advérbio nos outros verbos de efeito/onset.
      [
        "probabilidade me dá sempre preguiça, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade me enche sempre o saco, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me bate sempre um tédio de probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      // Deixa + adjetivo de cansaço, com advérbio e sujeito posposto.
      [
        "probabilidade me deixa sempre cansado, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa sempre cansado probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa cansado probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("variantes novas: saco em outra posição, adjetivo, cópula e anafórico", () => {
    for (const [text, assuntos, n] of [
      ["que saco enorme de sintaxe, manda 5 de morfologia", ["Morfologia"], 5],
      ["que saco probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      ["um saco de probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      ["saco de probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "probabilidade, que saco enorme, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["probabilidade é saco, manda 7 de aritmética", ["Aritmética"], 7],
      ["é um saco probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "probabilidade é um saco enorme, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["probabilidade tá um saco, manda 7 de aritmética", ["Aritmética"], 7],
      ["probabilidade virou um saco, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "probabilidade é uma preguiça, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["probabilidade preguiça, manda 7 de aritmética", ["Aritmética"], 7],
      ["probabilidade saco, manda 7 de aritmética", ["Aritmética"], 7],
      // Anafórico depois do tópico topicalizado.
      ["probabilidade, é um saco, manda 7 de aritmética", ["Aritmética"], 7],
      ["probabilidade, um saco, manda 7 de aritmética", ["Aritmética"], 7],
      ["probabilidade, saco, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "probabilidade, é uma preguiça, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "não tenho saco pra probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "tenho preguiça pra probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("variantes novas: quando com outro verbo/cabeça, topicalizado e anafórico", () => {
    for (const [text, assuntos, n] of [
      [
        "me bate um tédio quando surge probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "dá preguiça quando olho probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "tenho preguiça quando encontro probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "sinto tédio quando chega probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "que preguiça quando entra probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "dá preguiça se aparece probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "dá preguiça quando eu vejo probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "dá preguiça quando olho pra probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "dá preguiça quando aparece questão de probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me enche o saco quando aparece probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa cansado quando aparece probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      // Subordinada topicalizada antes do predicado anafórico.
      [
        "quando aparece probabilidade, me bate um tédio, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "quando cai probabilidade, dá preguiça, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "quando vejo probabilidade, que saco, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      // Tópico topicalizado + predicado com quando sem objeto.
      [
        "probabilidade, me bate um tédio quando aparece, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade, dá preguiça quando aparece, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade, que saco quando aparece, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "probabilidade, é um saco quando aparece, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action, text).not.toBeNull();
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("variantes novas: sujeito posposto na família inteira e colado", () => {
    for (const [text, assuntos, n] of [
      [
        "me deixou com tédio probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa com um tédio enorme probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa sempre com tédio probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa com tédio sempre probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me dá preguiça probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["dá preguiça probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "me bate um tédio probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["bate um tédio probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "vem uma preguiça probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "me enche o saco probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      ["enche o saco probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      ["me cansa probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      ["me irrita probabilidade, manda 7 de aritmética", ["Aritmética"], 7],
      [
        "me deixa com tédio questões de probabilidade, manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      // Colado sem pontuação, uma por família, nas duas ordens.
      [
        "probabilidade me deixa sempre com tédio manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "manda 7 de aritmética probabilidade me deixa sempre com tédio",
        ["Aritmética"],
        7,
      ],
      ["que saco de probabilidade manda 7 de aritmética", ["Aritmética"], 7],
      ["manda 7 de aritmética que saco de probabilidade", ["Aritmética"], 7],
      ["probabilidade é um saco manda 7 de aritmética", ["Aritmética"], 7],
      ["manda 7 de aritmética probabilidade é um saco", ["Aritmética"], 7],
      [
        "me bate um tédio quando aparece probabilidade manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "manda 7 de aritmética me bate um tédio quando aparece probabilidade",
        ["Aritmética"],
        7,
      ],
      [
        "manda 7 de aritmética dá preguiça quando aparece probabilidade",
        ["Aritmética"],
        7,
      ],
      [
        "me deixa com tédio probabilidade manda 7 de aritmética",
        ["Aritmética"],
        7,
      ],
      [
        "manda 7 de aritmética me deixa com tédio probabilidade",
        ["Aritmética"],
        7,
      ],
      ["manda 7 de aritmética probabilidade preguiça", ["Aritmética"], 7],
      // Composto do pedido preservado; estado com objeto próprio depois.
      [
        "manda 6 de redes e nuvem sempre tive pavor de sintaxe",
        ["Redes", "Nuvem"],
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("relativa de especificação, meta e aversão sem objeto não viram estado", () => {
    for (const [text, filter, n] of [
      [
        "questões que me deixam sempre com preguiça de probabilidade, manda 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "questões que sempre me deixam com preguiça de probabilidade, manda 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "questões que são um saco de probabilidade, manda 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "manda questões que são um saco de probabilidade, 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "questões que me dão preguiça quando aparece probabilidade, manda 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "manda questões que dão sempre preguiça quando aparece probabilidade, 7",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      // Nominal governado por meta é objeto dela, não estado solto.
      [
        "quero vencer esse saco de probabilidade, manda questões",
        { assuntos: ["Probabilidade"] },
        10,
      ],
      [
        "quero vencer o saco de probabilidade, manda questões",
        { assuntos: ["Probabilidade"] },
        10,
      ],
      [
        "quero vencer a preguiça quando aparece probabilidade, manda questões",
        { assuntos: ["Probabilidade"] },
        10,
      ],
      // Sem objeto, a aversão não afirma fatia e não bloqueia o pedido.
      [
        "que saco, manda 7 de probabilidade",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "é um saco, manda 7 de probabilidade",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "me deixa sempre com tédio, manda 7 de probabilidade",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "dá preguiça quando aparece, manda 7 de probabilidade",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "me bate um tédio quando aparece, manda 7 de probabilidade",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      // Estado sem objeto depois do pedido não cancela a fatia pedida.
      [
        "manda 7 de probabilidade, que saco",
        { assuntos: ["Probabilidade"] },
        7,
      ],
      [
        "manda 7 de probabilidade, é um saco",
        { assuntos: ["Probabilidade"] },
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 19: substituição exclui a substituída; desânimo não contamina", () => {
  const taxonomy = {
    assuntos: [
      "Funções",
      "Conjuntos",
      "Atos",
      "Princípios",
      "Pontuação",
      "Vocabulário",
      "Licitações",
      "Redes",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "Probabilidade",
      "Aritmética",
    ],
  };

  it("exemplos: em vez de/ao invés de/no lugar de/troca/quero/prefiro treina a substituta", () => {
    for (const text of [
      "em vez de funções, manda 7 de conjuntos",
      "ao invés de funções, manda 7 de conjuntos",
      "no lugar de funções, manda 7 de conjuntos",
      "troca funções por conjuntos, manda 7",
      // Pós-posto: substituição depois do pedido.
      "manda 7 de conjuntos em vez de funções",
      "manda 7 de conjuntos ao invés de funções",
      "manda 7 de conjuntos no lugar de funções",
      "quero conjuntos no lugar de funções, manda 7",
      "prefiro conjuntos em vez de funções, manda 7",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action, text).not.toBeNull();
      expect(action?.filter, text).toEqual({ assuntos: ["Conjuntos"] });
      expect(action?.n, text).toBe(7);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Funções");
      expect(action?.route, text).toContain("assunto=Conjuntos");
      expect(action?.route, text).not.toContain("Fun%C3%A7%C3%B5es");
    }
  });

  it("variantes novas: outra fatia/dimensão, invertido, colado, status/modo/ano", () => {
    for (const [text, filter, n] of [
      ["em vez de redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "ao invés de sintaxe, separa 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "troca sintaxe por morfologia, manda 5",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "substitui funções por conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      ["muda funções para conjuntos, manda 7", { assuntos: ["Conjuntos"] }, 7],
      [
        "muda de funções para conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      // Invertido: substituta depois do "por", substituída depois dela.
      [
        "troca por conjuntos as funções, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      ["troca por conjuntos funções, manda 7", { assuntos: ["Conjuntos"] }, 7],
      // Escolhida como fragmento, antes ou depois do marcador.
      ["conjuntos em vez de funções, manda 7", { assuntos: ["Conjuntos"] }, 7],
      ["em vez de funções, conjuntos, manda 7", { assuntos: ["Conjuntos"] }, 7],
      [
        "no lugar de funções conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      // Substituição entre a quantidade e a substituta.
      [
        "manda 7 em vez de funções, de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      // Preferência pós-posta especificando a fatia do pedido.
      [
        "manda 7, prefiro conjuntos em vez de funções",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "manda sete, prefiro conjuntos em vez de funções",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      ["prefiro conjuntos a funções, manda 7", { assuntos: ["Conjuntos"] }, 7],
      // Colado sem pontuação, nas duas ordens.
      [
        "em vez de funções manda 7 de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      ["troca funções por conjuntos manda 7", { assuntos: ["Conjuntos"] }, 7],
      ["manda 7 troca funções por conjuntos", { assuntos: ["Conjuntos"] }, 7],
      // Outra dimensão: disciplina, banca, formato, status, modo, ano.
      [
        "em vez de matemática, manda 7 de português",
        { disciplinas: ["Português"] },
        7,
      ],
      [
        "no lugar da fgv, manda 7 de conjuntos da cebraspe",
        { assuntos: ["Conjuntos"], bancas: ["Cebraspe"] },
        7,
      ],
      [
        "em vez de certo ou errado, manda 7 de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "em vez das erradas, manda 7 de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "troca as erradas por conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "em vez de simulado, manda 7 de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "em vez de 2020, manda 7 de conjuntos de 2021",
        { assuntos: ["Conjuntos"], anoMin: 2021, anoMax: 2021 },
        7,
      ],
      // Coordenação dos dois lados.
      [
        "em vez de funções e redes, manda 7 de conjuntos e nuvem",
        { assuntos: ["Conjuntos", "Nuvem"] },
        7,
      ],
      [
        "troca funções e redes por conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      // Substituída desconhecida não bloqueia a substituta conhecida.
      [
        "em vez de astrofísica, manda 7 de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "manda 7 de conjuntos em vez de astrofísica",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "prefiro conjuntos em vez de astrofísica, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
    }
    // Simulado da substituta continua simulado; genérico não herda a
    // substituída; substituição/preferência sozinhas são conversa.
    const simulado = parseMentorQuestionRequest(
      "em vez de funções, manda um simulado de conjuntos",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({ assuntos: ["Conjuntos"] });
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
    expect(
      parseMentorQuestionRequest("em vez de funções, manda questões", taxonomy)
        ?.filter,
    ).toEqual({});
    expect(
      parseMentorQuestionRequest(
        "em vez de funções, manda um simulado",
        taxonomy,
      )?.filter,
    ).toEqual({});
    for (const text of [
      "prefiro conjuntos em vez de funções",
      "troca funções por conjuntos",
      "em vez de funções, manda 7 de astrofísica",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("exemplos: imperfeito deixava e progressivo cada vez mais não vazam", () => {
    for (const [text, assuntos, n] of [
      ["atos me deixava com tédio, manda 6 de princípios", ["Princípios"], 6],
      [
        "funções me deixa cada vez mais com preguiça, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      // Nas duas ordens e colado.
      ["manda 6 de princípios, atos me deixava com tédio", ["Princípios"], 6],
      ["atos me deixava com tédio manda 6 de princípios", ["Princípios"], 6],
      ["manda 6 de princípios atos me deixava com tédio", ["Princípios"], 6],
      [
        "manda 7 de conjuntos funções me deixa cada vez mais com preguiça",
        ["Conjuntos"],
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
    // Genérico não herda a fatia do estado; estado solo é conversa.
    expect(
      parseMentorQuestionRequest(
        "atos me deixava com tédio, manda questões",
        taxonomy,
      )?.filter,
    ).toEqual({});
    expect(
      parseMentorQuestionRequest("atos me deixava com tédio", taxonomy),
    ).toBeNull();
  });

  it("variantes novas: imperfeito/progressivo em outro verbo, nominal e fatia", () => {
    for (const [text, assuntos, n] of [
      ["redes me deixava com preguiça, manda 6 de nuvem", ["Nuvem"], 6],
      ["me deixava com tédio atos, manda 6 de princípios", ["Princípios"], 6],
      ["atos me deixava cansado, manda 6 de princípios", ["Princípios"], 6],
      [
        "atos me deixava com desânimo, manda 6 de princípios",
        ["Princípios"],
        6,
      ],
      [
        "licitações me deixavam com desânimo, manda 6 de princípios",
        ["Princípios"],
        6,
      ],
      ["atos me batia um tédio, manda 6 de princípios", ["Princípios"], 6],
      ["atos me enchia o saco, manda 6 de princípios", ["Princípios"], 6],
      ["atos me dava tédio, manda 6 de princípios", ["Princípios"], 6],
      ["atos me cansava, manda 6 de princípios", ["Princípios"], 6],
      ["atos me entediava, manda 6 de princípios", ["Princípios"], 6],
      [
        "funções me deixa cada vez mais cansado, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me deixa cada vez mais desanimado, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me deixa cada vez mais travado, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me deixava cada vez mais com preguiça, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me deixa mais e mais com preguiça, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me deixa cada vez com mais preguiça, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "funções me dá cada vez mais preguiça, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "fico cada vez mais travado em funções, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "fico cada vez mais desanimado com pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "cada vez mais preguiça de funções, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("exemplos: cabeça desanima/desânimo/travado não contamina o pedido", () => {
    for (const [state, assuntos, n] of [
      ["pontuação me desanima", ["Vocabulário"], 9],
      ["me dá um desânimo quando aparece licitações", ["Princípios"], 6],
      ["fico travado quando aparece funções", ["Conjuntos"], 7],
      ["quando aparece pontuação eu desanimo", ["Vocabulário"], 9],
    ] as const) {
      const pedido = `manda ${n} de ${assuntos[0].toLowerCase()}`;
      for (const text of [`${state}, ${pedido}`, `${pedido}, ${state}`]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action, text).not.toBeNull();
        expect(action?.filter, text).toEqual({ assuntos: [...assuntos] });
        expect(action?.n, text).toBe(n);
        expect(action?.kind, text).toBe("treino");
      }
      // Pedido genérico/simulado não herda a fatia do estado.
      for (const text of [
        `${state}, manda questões`,
        `manda questões, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(10);
      }
      for (const text of [
        `${state}, manda um simulado`,
        `manda um simulado, ${state}`,
      ]) {
        const action = parseMentorQuestionRequest(text, taxonomy);
        expect(action?.filter, text).toEqual({});
        expect(action?.n, text).toBe(20);
        expect(action?.kind, text).toBe("simulado");
      }
      // Estado solo é conversa.
      expect(parseMentorQuestionRequest(state, taxonomy), state).toBeNull();
    }
    // Genérico sem objeto não herda nada e não bloqueia o pedido.
    for (const [text, assuntos, n] of [
      ["me desanima, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["desânimo, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["tô travado, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["fico travado, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["desanimo, manda 9 de vocabulário", ["Vocabulário"], 9],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest("me desanima, manda questões", taxonomy)
        ?.filter,
    ).toEqual({});
  });

  it("variantes novas: desânimo/travado em outra posição, tempo e fatia", () => {
    for (const [text, assuntos, n] of [
      ["licitações me desanimam, manda 6 de princípios", ["Princípios"], 6],
      ["eu desanimo com pontuação, manda 9 de vocabulário", ["Vocabulário"], 9],
      [
        "desanimo quando aparece pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "me desanima quando aparece pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      ["pontuação desanima, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["pontuação me desanimava, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["desanimei com pontuação, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["desanimado com pontuação, manda 9 de vocabulário", ["Vocabulário"], 9],
      [
        "tô desanimado com pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "fico desanimado quando aparece pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "quando aparece pontuação fico desanimado, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      ["um desânimo de pontuação, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["que desânimo de licitações, manda 6 de princípios", ["Princípios"], 6],
      [
        "que desânimo quando aparece pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      ["pontuação, que desânimo, manda 9 de vocabulário", ["Vocabulário"], 9],
      ["pontuação é um desânimo, manda 9 de vocabulário", ["Vocabulário"], 9],
      [
        "tenho um desânimo enorme de pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "tô com um desânimo de pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "me bate um desânimo quando aparece pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "dá um desânimo de pontuação, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "pontuação me dá um desânimo, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "pontuação me deixa desanimado, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      [
        "pontuação me deixa com desânimo, manda 9 de vocabulário",
        ["Vocabulário"],
        9,
      ],
      ["me dá desânimo licitações, manda 6 de princípios", ["Princípios"], 6],
      // Travado: cópula, fragmento, efeito, temporal e anafórico.
      ["fico travado em funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["travado em funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["travada em funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["fico travado com funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      [
        "travado quando aparece funções, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      ["travo quando aparece funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      [
        "quando aparece funções eu travo, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      ["funções me travam, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["me trava funções, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["funções, fico travado, manda 7 de conjuntos", ["Conjuntos"], 7],
      ["funções, travado, manda 7 de conjuntos", ["Conjuntos"], 7],
      [
        "quando aparece funções, fico travado, manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      // Colado sem pontuação, nas duas ordens.
      ["pontuação me desanima manda 9 de vocabulário", ["Vocabulário"], 9],
      ["manda 9 de vocabulário pontuação me desanima", ["Vocabulário"], 9],
      [
        "fico travado quando aparece funções manda 7 de conjuntos",
        ["Conjuntos"],
        7,
      ],
      [
        "manda 7 de conjuntos fico travado quando aparece funções",
        ["Conjuntos"],
        7,
      ],
      [
        "me dá um desânimo quando aparece licitações manda 6 de princípios",
        ["Princípios"],
        6,
      ],
      [
        "manda 6 de princípios me dá um desânimo quando aparece licitações",
        ["Princípios"],
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter.assuntos, text).toEqual([...assuntos]);
      expect(action?.n, text).toBe(n);
    }
  });

  it("relativa de especificação, meta e desânimo sem objeto não viram estado", () => {
    for (const [text, filter, n] of [
      [
        "questões que me desanimam de pontuação, manda 9",
        { assuntos: ["Pontuação"] },
        9,
      ],
      [
        "questões que me desanimam quando aparece pontuação, manda 9",
        { assuntos: ["Pontuação"] },
        9,
      ],
      [
        "questões que me deixam travado de funções, manda 7",
        { assuntos: ["Funções"] },
        7,
      ],
      [
        "manda questões que me desanimam de pontuação, 9",
        { assuntos: ["Pontuação"] },
        9,
      ],
      // Nominal governado por meta é objeto dela, não estado solto.
      [
        "quero vencer o desânimo de pontuação, manda questões",
        { assuntos: ["Pontuação"] },
        10,
      ],
      [
        "quero vencer o desânimo quando aparece pontuação, manda questões",
        { assuntos: ["Pontuação"] },
        10,
      ],
      // Sem objeto, o desânimo não afirma fatia e não bloqueia o pedido.
      [
        "que desânimo, manda 9 de vocabulário",
        { assuntos: ["Vocabulário"] },
        9,
      ],
      [
        "tô com desânimo, manda 9 de vocabulário",
        { assuntos: ["Vocabulário"] },
        9,
      ],
      [
        "manda 9 de vocabulário, que desânimo",
        { assuntos: ["Vocabulário"] },
        9,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 20: coordenação com preposição repetida, imperfeito de relato, desânimo posposto", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "Funções",
      "Conjuntos",
      "Banco de dados",
      "Probabilidade",
      "Estatística",
    ],
  };

  it("exemplo: em vez de redes e de segurança treina só nuvem", () => {
    const action = parseMentorQuestionRequest(
      "em vez de redes e de segurança, manda 6 de nuvem",
      taxonomy,
    );
    expect(action?.filter).toEqual({ assuntos: ["Nuvem"] });
    expect(action?.n).toBe(6);
    expect(action?.kind).toBe("treino");
    expect(action?.label).not.toContain("Redes");
    expect(action?.label).not.toContain("Segurança");
    expect(action?.route).toContain("assunto=Nuvem");
    expect(action?.route).not.toContain("Redes");
    expect(action?.route).not.toContain("Seguran");
  });

  it("variantes novas: disciplina, banca, lista, pós-posto, e também de, ou de", () => {
    for (const [text, filter, n] of [
      // Outra dimensão com a preposição repetida.
      [
        "em vez de português e de matemática, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      [
        "em vez da fgv e da cebraspe, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      [
        "em vez de redes e da fgv, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      // Lista com vírgulas, com e sem preposição em cada item.
      [
        "em vez de redes, segurança e de banco de dados, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes, de segurança e de banco de dados, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes, de segurança, de banco de dados, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de português, de matemática e de inglês, manda 6 de TI",
        { disciplinas: ["TI"] },
        6,
      ],
      [
        "em vez da fgv, da cebraspe e da quadrix, manda 6 de nuvem da cesgranrio",
        { assuntos: ["Nuvem"], bancas: ["Cesgranrio"] },
        6,
      ],
      [
        "em vez de redes e de segurança e de banco de dados, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Pós-posto, colado e com lista depois do pedido.
      [
        "manda 6 de nuvem em vez de redes e de segurança",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem em vez de redes, segurança e de banco de dados",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem em vez de redes, de segurança, de banco de dados",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "no lugar de redes e de segurança manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "ao invés de redes e de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Conectores da mesma coordenação.
      [
        "em vez de redes e também de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes também de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes ou de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes ou também de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de redes nem de segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Verbo de substituição, direto e invertido; escolhida antes.
      [
        "troca redes e de segurança por nuvem, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "troca por nuvem redes e de segurança, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "muda de redes e de segurança para nuvem, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "substitui redes e também de segurança por nuvem, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "prefiro nuvem em vez de redes e de segurança, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "quero nuvem em vez de redes e de segurança, manda 6",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Status e ano na mesma lista substituída.
      [
        "em vez das erradas e das favoritas, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez das erradas, das favoritas e das respondidas, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "em vez de 2020 e de 2021, manda 6 de nuvem de 2022",
        { assuntos: ["Nuvem"], anoMin: 2022, anoMax: 2022 },
        6,
      ],
      [
        "em vez de 2020, de 2021 e de 2022, manda 6 de nuvem de 2023",
        { assuntos: ["Nuvem"], anoMin: 2023, anoMax: 2023 },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
    }
    // Simulado da substituta continua simulado; genérico não herda a
    // lista substituída; substituição sozinha é conversa.
    const simulado = parseMentorQuestionRequest(
      "em vez de redes e de segurança, manda um simulado de nuvem",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({ assuntos: ["Nuvem"] });
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
    expect(
      parseMentorQuestionRequest(
        "em vez de redes e de segurança, manda questões",
        taxonomy,
      )?.filter,
    ).toEqual({});
    expect(
      parseMentorQuestionRequest("em vez de redes e de segurança", taxonomy),
    ).toBeNull();
  });

  it("exemplos: imperfeito de relato é relato ignorado", () => {
    for (const [text, filter, n] of [
      [
        "eu errava muito em redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu acertava tudo em redes, manda 6 questões", {}, 6],
      [
        "eu fazia muita questão de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu estudava redes todo dia, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu revisava sintaxe sempre, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
    }
    for (const text of [
      "eu errava muito em redes",
      "eu estudava redes todo dia",
      "eu fazia muita questão de redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes novas: imperfeito em outro verbo, ordem, quantidade e dimensão", () => {
    for (const [text, filter, n] of [
      ["errava redes demais, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu treinava redes todo dia, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu resolvia questão de redes direto, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu respondia tudo de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu praticava redes sempre, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu lia sintaxe sempre, separa 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu via questão de redes direto, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu gabaritava redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu costumava estudar redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu cansava de redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Colado e pós-posto.
      ["eu errava muito em redes manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem eu errava muito em redes", { assuntos: ["Nuvem"] }, 6],
      [
        "manda 6 de nuvem, eu errava muito em redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Quantidade/status/modo do relato não vazam para o pedido.
      [
        "eu errava 5 questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu fazia 20 questões de redes todo dia, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu revisava as erradas de sintaxe sempre, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Genérico/simulado não herda a fatia do relato.
      ["eu errava muito em redes, manda questões", {}, 10],
      ["eu estudava redes, quero questões", {}, 10],
      // Outra dimensão e lista no relato.
      [
        "eu errava em português e matemática, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      [
        "eu acertava tudo em redes, manda 6 de nuvem da fgv",
        { assuntos: ["Nuvem"], bancas: ["FGV"] },
        6,
      ],
      [
        "eu treinava redes e segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "antes eu estudava redes todo dia, agora manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    const simulado = parseMentorQuestionRequest(
      "eu estudava redes, manda um simulado",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({});
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
  });

  it("exemplos: desanima com intensificador/cabeça genérica não contamina", () => {
    for (const text of [
      "desanima demais redes, manda 6 de nuvem",
      "desanima muito questão de redes, manda 6 de nuvem",
      "me desanima esse negócio de redes, manda 6 de nuvem",
    ]) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual({ assuntos: ["Nuvem"] });
      expect(action?.n, text).toBe(6);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
    }
    for (const text of [
      "desanima demais redes",
      "desanima muito questão de redes",
      "me desanima esse negócio de redes",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes novas: desânimo em outro verbo, cabeça, ordem e dimensão", () => {
    for (const [text, filter, n] of [
      ["desanima redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["cansa demais redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["enjoa demais redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "irrita muito questão de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me cansa esse negócio de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me irrita esse negócio de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me desanima essa coisa de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me desanima esse assunto de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me desanima esse treino de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "desanima demais esse negócio de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "desanima muito as questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "desanimam demais as questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "desanima demais as de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Outra dimensão.
      [
        "desanima demais português, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      [
        "desanima muito a fgv, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      // Pós-posto e colado, nas duas ordens.
      ["manda 6 de nuvem, desanima demais redes", { assuntos: ["Nuvem"] }, 6],
      [
        "manda 6 de nuvem, me desanima esse negócio de redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["manda 6 de nuvem desanima demais redes", { assuntos: ["Nuvem"] }, 6],
      [
        "manda 6 de nuvem me desanima esse negócio de redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["desanima demais redes manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "desanima muito questão de redes manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "me desanima esse negócio de redes manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Tópico topicalizado + predicado sem objeto próprio.
      ["redes, desanima demais, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Genérico não herda a fatia do desânimo.
      ["desanima demais redes, manda questões", {}, 10],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    const simulado = parseMentorQuestionRequest(
      "desanima demais redes, manda um simulado",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({});
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
  });

  it("fronteiras: substituta, coordenação positiva, relativa e meta não viram exclusão/estado", () => {
    for (const [text, filter, n] of [
      // Fragmento substituta com pedido genérico continua substituta.
      ["em vez de funções, conjuntos, manda 7", { assuntos: ["Conjuntos"] }, 7],
      [
        "em vez de funções, de conjuntos, manda 7",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "manda 7 em vez de funções, de conjuntos",
        { assuntos: ["Conjuntos"] },
        7,
      ],
      [
        "em vez de redes, conjuntos, nuvem, manda 7",
        { assuntos: ["Conjuntos", "Nuvem"] },
        7,
      ],
      // Coordenação com preposição repetida no pedido é positiva.
      [
        "em vez de redes, manda 6 de nuvem e de segurança",
        { assuntos: ["Segurança", "Nuvem"] },
        6,
      ],
      [
        "troca redes por nuvem e de segurança, manda 6",
        { assuntos: ["Segurança", "Nuvem"] },
        6,
      ],
      ["em vez de redes e manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Relativa no imperfeito especifica status, não é relato solto.
      [
        "manda as que eu errava de redes",
        { assuntos: ["Redes"], status: "erradas" },
        10,
      ],
      [
        "questões que eu errava de redes, manda 6",
        { assuntos: ["Redes"], status: "erradas" },
        6,
      ],
      [
        "manda as que eu favoritava de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      [
        "manda as que eu chutava e errava de redes, 6",
        { assuntos: ["Redes"], status: "erradas" },
        6,
      ],
      // Relativa de desânimo especifica o pedido.
      [
        "manda questões que me desanimam de redes, 6",
        { assuntos: ["Redes"] },
        6,
      ],
      ["questões que desanimam de redes, manda 6", { assuntos: ["Redes"] }, 6],
      // Desânimo sem objeto não bloqueia nem afirma fatia.
      ["desanima demais, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "me desanima esse negócio, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Cabeça genérica governada por meta/pedido é objeto dele.
      [
        "quero vencer esse negócio de redes, manda questões",
        { assuntos: ["Redes"] },
        10,
      ],
      ["manda questões desse negócio de redes, 6", { assuntos: ["Redes"] }, 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    expect(
      parseMentorQuestionRequest("desanima demais, manda questões", taxonomy)
        ?.filter,
    ).toEqual({});
  });
});

describe("rodada 21: imperfeito de relato/estado e evitação/preferência no presente", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "Estatística",
      "Probabilidade",
      "Banco de dados",
    ],
  };

  it("exemplos: confundia/ia/tinha/sofria/evitava/deixava/sabia/preferia/perdia não vazam", () => {
    for (const [text, filter, n] of [
      [
        "eu confundia redes com segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu ia mal em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu ia bem em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu tinha dificuldade em redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu sofria com redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu evitava redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu fugia de redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu deixava redes pra depois, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu sabia redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu conhecia redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu preferia redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu me perdia em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Presente da mesma classe de evitação/preferência.
      ["eu evito redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu fujo de redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu deixo redes pra depois, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu pulo redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu ignoro redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["eu prefiro redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).toContain("assunto=Nuvem");
    }
    // Genérico/simulado não herda a fatia do relato/estado; solo é conversa.
    expect(
      parseMentorQuestionRequest(
        "eu confundia redes com segurança, manda questões",
        taxonomy,
      )?.filter,
    ).toEqual({});
    const simulado = parseMentorQuestionRequest(
      "eu confundia redes com segurança, manda um simulado",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({});
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
    for (const text of [
      "eu confundia redes com segurança",
      "eu ia mal em redes",
      "eu tinha dificuldade em redes",
      "eu evitava redes",
      "eu evito redes",
      "eu prefiro redes",
      "eu deixo redes pra depois",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes novas: outro verbo, ordem, colado, subordinada, dimensão e lista", () => {
    for (const [text, filter, n] of [
      // Outro verbo do mesmo paradigma.
      [
        "eu misturava sintaxe com morfologia, manda 5 de estatística",
        { assuntos: ["Estatística"] },
        5,
      ],
      [
        "eu andava bem em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu me saía mal em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu sentia muita dificuldade em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu tinha facilidade em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu apanhava em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu me enrolava em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu pulava sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu ignorava sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "eu manjava sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      ["me perco em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["confundo redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Objeto com artigo/substantivo/status; quantidade/ano/modo do estado.
      [
        "eu evitava as questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu pulo as erradas de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu sabia as questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu evitava 20 questões de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu ia mal nas questões de redes de 2020, manda 6 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        6,
      ],
      [
        "eu evitava simulado de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Outra dimensão e lista no estado.
      [
        "eu confundia português com matemática, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      [
        "eu evitava a fgv, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      [
        "eu evitava redes, segurança e banco de dados, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu evito redes e segurança, manda questões", {}, 10],
      // Negação e fatia desconhecida no estado não bloqueiam o pedido.
      ["eu não evitava redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu nunca confundia redes com segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["não conhecia redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "eu confundia astrofísica com redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Pós-posto, colado e telegráfico, nas duas ordens.
      [
        "manda 6 de nuvem, eu confundia redes com segurança",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem eu confundia redes com segurança",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu confundia redes com segurança manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "manda 6 de nuvem eu tinha dificuldade em redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["eu evitava redes 6 de nuvem aí", { assuntos: ["Nuvem"] }, 6],
      ["prefiro redes 6 de nuvem aí", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem prefiro redes", { assuntos: ["Nuvem"] }, 6],
      // Subordinada causal/temporal, nos dois tempos do verbo dela.
      ["porque eu evitava redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "manda 6 de nuvem porque eu ia mal em redes",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "como eu tinha dificuldade em redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "já que eu preferia redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu evitava quando aparecia redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "quando aparecia redes eu evitava, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "se caía redes eu me perdia, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "eu me perdia quando aparecia redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Tópico topicalizado, com vírgula e colado depois do pedido.
      ["redes, eu evitava, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes, eu ia mal, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "redes, eu tinha dificuldade, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "redes, eu confundia com segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["redes, prefiro, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem redes eu ia mal", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem em redes eu ia mal", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem de redes eu fugia", { assuntos: ["Nuvem"] }, 6],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });

  it("fronteiras: relativa status/especificação, retomada explícita e composto positivo", () => {
    for (const [text, filter, n] of [
      // Relativa de status continua status, não relato solto.
      [
        "manda as que eu errava de redes",
        { assuntos: ["Redes"], status: "erradas" },
        10,
      ],
      [
        "manda as que eu favoritava de redes",
        { assuntos: ["Redes"], status: "favoritas" },
        10,
      ],
      // Relativa com o verbo do estado especifica o pedido.
      ["manda as que eu confundia de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu evitava de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu pulo de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu sabia de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu preferia de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu sofria de redes", { assuntos: ["Redes"] }, 10],
      ["manda as que eu me perdia de redes", { assuntos: ["Redes"] }, 10],
      [
        "manda as que eu deixo pra depois de redes",
        { assuntos: ["Redes"] },
        10,
      ],
      ["manda as em que eu ia mal de redes", { assuntos: ["Redes"] }, 10],
      [
        "manda as que eu tinha dificuldade em redes",
        { assuntos: ["Redes"] },
        10,
      ],
      ["questões que eu evitava de redes, manda 6", { assuntos: ["Redes"] }, 6],
      [
        "questões em que eu tinha dificuldade de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      // Retomada explícita da fatia do estado treina só a retomada.
      [
        "eu confundia redes com segurança, manda 6 de redes",
        { assuntos: ["Redes"] },
        6,
      ],
      [
        "eu confundia redes com segurança, manda 6 de segurança",
        { assuntos: ["Segurança"] },
        6,
      ],
      [
        "eu evitava redes, mas manda 6 de redes agora",
        { assuntos: ["Redes"] },
        6,
      ],
      ["eu evito redes, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["prefiro redes, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      // Composto positivo do pedido preservado, antes e depois do estado.
      [
        "eu confundia redes com segurança, manda 6 de redes e nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "manda 6 de redes e nuvem, eu confundia redes com segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "manda 6 de redes e nuvem eu evitava segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "manda 6 de redes e nuvem eu tinha dificuldade em segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "eu evitava redes manda 6 de redes e nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      // Preferência ancorada é pedido; pelada especifica o genérico e
      // compõe com outra dimensão, sem vazar para pedido específico.
      ["prefiro 7 de redes", { assuntos: ["Redes"] }, 7],
      ["preferia umas de redes", { assuntos: ["Redes"] }, 10],
      [
        "prefiro questões de redes, manda 6 de nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      ["prefiro redes, manda 6", { assuntos: ["Redes"] }, 6],
      ["prefiro redes a nuvem, manda 6", { assuntos: ["Redes"] }, 6],
      ["eu preferia redes a nuvem, manda 6", { assuntos: ["Redes"] }, 6],
      [
        "prefiro redes, manda 6 da fgv",
        { assuntos: ["Redes"], bancas: ["FGV"] },
        6,
      ],
      [
        "prefiro a fgv, manda 6 de nuvem",
        { assuntos: ["Nuvem"], bancas: ["FGV"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
  });
});

describe("rodada 22: perfeito de desempenho/travar e comparativo pelado são relato ignorado", () => {
  const taxonomy = {
    assuntos: [
      "Redes",
      "Segurança",
      "Nuvem",
      "Sintaxe",
      "Morfologia",
      "Estatística",
      "Probabilidade",
      "Banco de dados",
    ],
  };

  it("exemplos: fui mal/bem/ótimo/péssimo, travei e melhor rl que matemática não vazam", () => {
    for (const [text, filter, n] of [
      ["fui mal em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui bem em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui ótimo em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui péssimo em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["travei em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Disciplina do relato não vaza para o pedido de outra disciplina.
      [
        "fui mal em português, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      [
        "travei em português, manda 6 de inglês",
        { disciplinas: ["Inglês"] },
        6,
      ],
      // Banca/status do relato não vazam; valem os do pedido.
      [
        "eu travei nas erradas de redes da fgv, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      [
        "fui mal nas erradas de redes da fgv, manda 6 de nuvem da quadrix",
        { assuntos: ["Nuvem"], bancas: ["Quadrix"] },
        6,
      ],
      // Comparativo pelado: nenhum dos dois lados contamina o pedido.
      [
        "melhor rl que matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
      expect(action?.label, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("Redes");
      expect(action?.route, text).not.toContain("erradas");
    }
    const comparativo = parseMentorQuestionRequest(
      "melhor rl que matematica, manda 10 de rl",
      taxonomy,
    );
    expect(comparativo?.label).not.toContain("Matemática");
    expect(comparativo?.route).toContain(
      "disciplina=Racioc%C3%ADnio+L%C3%B3gico",
    );
    expect(comparativo?.route).not.toContain("Matem");
    // Genérico/simulado não herda a fatia do relato; solo é conversa.
    expect(
      parseMentorQuestionRequest("fui mal em redes, manda questões", taxonomy)
        ?.filter,
    ).toEqual({});
    const simulado = parseMentorQuestionRequest(
      "travei em redes, manda um simulado",
      taxonomy,
    );
    expect(simulado?.filter).toEqual({});
    expect(simulado?.kind).toBe("simulado");
    expect(simulado?.n).toBe(20);
    expect(
      parseMentorQuestionRequest(
        "melhor rl que matematica, manda questões",
        taxonomy,
      )?.filter,
    ).toEqual({});
    for (const text of [
      "fui mal em redes",
      "fui ótimo em redes",
      "travei em redes",
      "melhor rl que matematica",
      "pior redes que nuvem",
    ]) {
      expect(parseMentorQuestionRequest(text, taxonomy), text).toBeNull();
    }
  });

  it("variantes novas: outro verbo, intensificador, ordem, colado, topicalizado e dimensão", () => {
    for (const [text, filter, n] of [
      // Outro verbo do mesmo paradigma perfeito.
      [
        "me saí mal em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "andei mal em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      [
        "mandei bem em sintaxe, manda 5 de morfologia",
        { assuntos: ["Morfologia"] },
        5,
      ],
      ["sofri com redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["apanhei em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      [
        "confundi redes com segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["me perdi em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Intensificador entre verbo e avaliação.
      ["fui muito mal em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui super bem em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Lista, ano/modo do relato e outra dimensão no pedido.
      [
        "fui mal em redes e segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["travei em redes e segurança, manda questões", {}, 10],
      [
        "fui mal nas questões de redes de 2020, manda 6 de nuvem de 2021",
        { assuntos: ["Nuvem"], anoMin: 2021, anoMax: 2021 },
        6,
      ],
      [
        "travei no simulado de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "fui mal no simulado de redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      ["fui mal em redes, manda 6 da fgv", { bancas: ["FGV"] }, 6],
      // Negação e fatia desconhecida no relato não bloqueiam o pedido.
      ["não fui bem em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["nunca fui bem em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui mal em astrofísica, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["travei em astrofísica, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Pós-posto, colado, telegráfico e subordinada, nas duas ordens.
      ["manda 6 de nuvem, fui mal em redes", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem travei em redes", { assuntos: ["Nuvem"] }, 6],
      ["fui mal em redes manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["travei em redes manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui mal em redes 6 de nuvem aí", { assuntos: ["Nuvem"] }, 6],
      ["travei em redes 6 de nuvem aí", { assuntos: ["Nuvem"] }, 6],
      ["porque fui mal em redes, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem porque travei em redes", { assuntos: ["Nuvem"] }, 6],
      [
        "fui mal quando aparecia redes, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "quando aparecia redes travei, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      // Tópico topicalizado, com vírgula, colado e com preposição.
      ["redes, fui mal, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes, travei, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["redes fui mal, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["em redes eu fui mal, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem redes fui mal", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem redes travei", { assuntos: ["Nuvem"] }, 6],
      ["manda 6 de nuvem em redes fui mal", { assuntos: ["Nuvem"] }, 6],
      // Comparativo: pior, do que, lado esquerdo topicalizado,
      // intensificador, com verbo de desempenho e status/banca.
      [
        "pior rl que matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "melhor em rl do que em matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "rl melhor que matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "muito melhor rl que matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "fui melhor em rl que em matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "vou melhor em rl que em matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "to indo melhor em rl que em matematica, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      [
        "melhor em redes que em nuvem, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "redes, melhor que segurança, manda 6 de nuvem",
        { assuntos: ["Nuvem"] },
        6,
      ],
      [
        "melhor nas erradas de redes da fgv que nas de nuvem, manda 6 de sintaxe da quadrix",
        { assuntos: ["Sintaxe"], bancas: ["Quadrix"] },
        6,
      ],
      // Comparativo colado depois do pedido: a fatia pedida fica.
      [
        "manda 10 de rl melhor que matematica",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      ["manda nuvem redes melhor que segurança", { assuntos: ["Nuvem"] }, 10],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
      expect(action?.kind, text).toBe("treino");
    }
  });

  it("fronteiras: relativa especifica, retomada treina, composto e concordância intactos", () => {
    for (const [text, filter, n] of [
      // Relativa que especifica o pedido não é relato solto.
      ["manda as que eu travei de redes", { assuntos: ["Redes"] }, 10],
      ["manda as em que eu fui mal de redes", { assuntos: ["Redes"] }, 10],
      ["questões que eu travei de redes, manda 6", { assuntos: ["Redes"] }, 6],
      [
        "questões em que eu fui péssimo de redes, manda 6",
        { assuntos: ["Redes"] },
        6,
      ],
      // Retomada explícita da fatia do relato/comparativo treina ela.
      ["fui mal em redes, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      ["travei em redes, manda 6 de redes", { assuntos: ["Redes"] }, 6],
      [
        "melhor rl que matematica, manda 10 de matematica",
        { disciplinas: ["Matemática"] },
        10,
      ],
      [
        "melhor matematica que rl, manda 10 de rl",
        { disciplinas: ["Raciocínio Lógico"] },
        10,
      ],
      // Composto positivo do pedido preservado, relato depois dele.
      [
        "manda 6 de redes e nuvem eu fui mal em segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "manda 6 de redes e nuvem eu travei em segurança",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
      [
        "manda redes e nuvem melhor que segurança",
        { assuntos: ["Redes", "Nuvem"] },
        10,
      ],
      // Concordância sem fatia não ignora o pedido seguinte.
      ["fui bem, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["fui ótimo, manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      ["melhor manda 6 de nuvem", { assuntos: ["Nuvem"] }, 6],
      // Meta governando o desempenho retoma a fatia dela.
      [
        "quero ir bem em redes, manda 6 de nuvem",
        { assuntos: ["Redes", "Nuvem"] },
        6,
      ],
    ] as const) {
      const action = parseMentorQuestionRequest(text, taxonomy);
      expect(action?.filter, text).toEqual(filter);
      expect(action?.n, text).toBe(n);
    }
    // Comparativo de atividade é opinião, não relato de fatia.
    expect(
      parseMentorQuestionRequest(
        "treinar questões de TI é melhor que revisar teoria?",
        taxonomy,
      ),
    ).toBeNull();
  });
});
