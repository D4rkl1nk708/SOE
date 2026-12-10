import { describe, expect, it } from "vitest";
import {
  activeFacts,
  decayFacts,
  extractDerivedFacts,
  factFromRecadoReply,
  factsSignature,
  factsToCards,
  factsToPromptLines,
  mergeFacts,
  normalizeFactKey,
  parseModelFacts,
  RECADO_REPLY_FACT_DAYS,
  upsertFact,
  type MentorFact,
} from "@shared/mentorMemory";

const NOW = new Date(2026, 6, 2, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function fact(over: Partial<MentorFact> = {}): MentorFact {
  return {
    kind: "goal",
    key: "target",
    value: "passar na PF",
    confidence: 0.6,
    source: "chat",
    firstSeen: new Date(NOW - 10 * DAY).toISOString(),
    lastSeen: new Date(NOW - DAY).toISOString(),
    timesSeen: 1,
    expiresAt: null,
    ...over,
  };
}

describe("mentorMemory: fatos", () => {
  it("cria, confirma e sobe confiança sem duplicar", () => {
    const created = upsertFact([], fact(), NOW);
    expect(created.action).toBe("created");
    expect(created.facts).toHaveLength(1);

    const confirmed = upsertFact(created.facts, fact(), NOW);
    expect(confirmed.action).toBe("confirmed");
    expect(confirmed.facts).toHaveLength(1);
    expect(confirmed.fact.timesSeen).toBe(2);
    expect(confirmed.fact.confidence).toBeGreaterThan(0.6);
  });

  it("contradição: o mais recente vence e o antigo é devolvido", () => {
    const state = [fact()];
    const result = upsertFact(
      state,
      fact({ value: "passar na PRF", lastSeen: new Date(NOW).toISOString() }),
      NOW,
    );
    expect(result.action).toBe("contradicted");
    expect(result.fact.value).toBe("passar na PRF");
    expect(result.fact.timesSeen).toBe(1);
    expect(result.previousValue).toBe("passar na PF");
    expect(result.facts).toHaveLength(1);
  });

  it("contradição antiga não sobrescreve o que é mais recente", () => {
    const state = [
      fact({ value: "passar na PRF", lastSeen: new Date(NOW).toISOString() }),
    ];
    const result = upsertFact(
      state,
      fact({
        value: "passar na PF",
        lastSeen: new Date(NOW - 5 * DAY).toISOString(),
      }),
      NOW,
    );
    expect(result.action).toBe("refreshed");
    expect(result.facts[0].value).toBe("passar na PRF");
  });

  it("decaimento: 30 dias sem confirmação derruba vezes visto e confiança", () => {
    const old = fact({
      lastSeen: new Date(NOW - 95 * DAY).toISOString(),
      timesSeen: 4,
      confidence: 0.9,
    });
    const decayed = decayFacts([old], NOW);
    expect(decayed).toHaveLength(1);
    expect(decayed[0].timesSeen).toBeLessThan(4);
    expect(decayed[0].confidence).toBeLessThan(0.9);

    const ancient = fact({
      lastSeen: new Date(NOW - 400 * DAY).toISOString(),
      timesSeen: 2,
      confidence: 0.3,
    });
    expect(decayFacts([ancient], NOW)).toHaveLength(0);
  });

  it("fato recente não decai e fato expirado sai da lista ativa", () => {
    const recent = fact({ lastSeen: new Date(NOW - 2 * DAY).toISOString() });
    expect(decayFacts([recent], NOW)).toHaveLength(1);

    const expired = fact({
      expiresAt: new Date(NOW - DAY).toISOString(),
      kind: "event",
    });
    expect(activeFacts([expired], NOW)).toHaveLength(0);
  });

  it("merge é idempotente (rodar de novo não duplica fato)", () => {
    const incoming = extractDerivedFacts(
      {
        weakDisciplines: [
          { name: "Português", accuracy: 52, questionsResolved: 30 },
        ],
        recentErrors: [{ topic: "Crase", count: 4, total: 9 }],
      },
      NOW,
    );
    const once = mergeFacts([], incoming, NOW);
    const twice = mergeFacts(once, incoming, NOW);
    expect(once).toHaveLength(2);
    expect(twice).toHaveLength(2);
    expect(twice.every((f) => f.timesSeen === 2)).toBe(true);
    expect(new Set(twice.map((f) => `${f.kind}:${f.key}`)).size).toBe(2);
  });

  it("extrai padrões dos dados do app, sem IA", () => {
    const derived = extractDerivedFacts(
      {
        weakDisciplines: [
          {
            name: "Direito Administrativo",
            accuracy: 58,
            questionsResolved: 20,
          },
          { name: "Raciocínio Lógico", accuracy: 80, questionsResolved: 40 },
        ],
        recentErrors: [
          { topic: "Negações", count: 3, total: 5 },
          { topic: "Crase", count: 1, total: 4 },
        ],
        daysWithoutStudy: 4,
        minutesByDiscipline: [
          { name: "Português", minutes: 320 },
          { name: "Matemática", minutes: 40 },
        ],
        daysToExam: 12,
        examName: "PF",
      },
      NOW,
    );
    const keys = derived.map((f) => f.key);
    expect(keys).toContain("weak_discipline:direito_administrativo");
    expect(keys).not.toContain("weak_discipline:raciocinio_logico");
    expect(keys).toContain("error_topic:negacoes");
    expect(keys).not.toContain("error_topic:crase");
    expect(keys).toContain("idle_days");
    expect(keys).toContain("most_studied_discipline");
    expect(keys).toContain("exam_soon");

    const exam = derived.find((f) => f.key === "exam_soon");
    expect(exam?.expiresAt).toBeTruthy();
  });

  it("modelo só complementa objetivo/preferência em JSON válido", () => {
    const parsed = parseModelFacts(
      '```json\n{"facts":[{"kind":"goal","key":"Concurso alvo","value":"PF 2026","confidence":0.9},{"kind":"pattern","key":"x","value":"y"},{"kind":"preference","key":"horario","value":"estuda de manhã"}]}\n```',
      NOW,
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0].key).toBe("concurso_alvo");
    expect(parsed.map((f) => f.kind)).not.toContain("pattern");
    expect(parseModelFacts("isso não é json", NOW)).toHaveLength(0);
    expect(parseModelFacts("[]", NOW)).toHaveLength(0);
  });

  it("prompt e painel mostram fato ativo com data e vezes visto", () => {
    const state = [fact({ timesSeen: 3, confidence: 0.8 })];
    const lines = factsToPromptLines(state, 12, NOW);
    expect(lines[0]).toContain("passar na PF");
    expect(lines[0]).toContain("3x");

    const cards = factsToCards(state, NOW);
    expect(cards[0].label).toBe("Objetivo");
    expect(cards[0].timesSeen).toBe(3);
    expect(cards[0].since).toBe(state[0].firstSeen);
    expect(factsSignature(state)).toContain("goal:target=passar na PF");
  });

  it("chave de fato é estável (acento, caixa e pontuação não contam)", () => {
    expect(normalizeFactKey("Concurso Alvo!")).toBe("concurso_alvo");
    expect(normalizeFactKey("Trabalha até às 18h")).toBe(
      normalizeFactKey("trabalha ate as 18h"),
    );
  });
});

describe("mentorMemory: resposta do recado vira fato", () => {
  it("cria um Acontecimento com origem no chat e validade de 7 dias", () => {
    const fact = factFromRecadoReply({
      reply: "prefiro começar pela regra",
      recadoMessageId: 42,
      now: NOW,
    });
    expect(fact.kind).toBe("event");
    expect(fact.key).toBe("resposta_recado_42");
    expect(fact.value).toBe("prefiro começar pela regra");
    expect(fact.source).toBe("chat");
    expect(new Date(fact.expiresAt!).getTime()).toBe(
      NOW + RECADO_REPLY_FACT_DAYS * DAY,
    );
  });

  it("responder de novo ao mesmo recado contradiz e o mais recente vence", () => {
    const first = factFromRecadoReply({
      reply: "prefiro começar pela regra",
      recadoMessageId: 42,
      now: NOW,
    });
    const state = mergeFacts([], [first], NOW);
    const second = factFromRecadoReply({
      reply: "hoje prefiro questões",
      recadoMessageId: 42,
      now: NOW + 1000,
    });
    const after = mergeFacts(state, [second], NOW + 1000);
    expect(after).toHaveLength(1);
    expect(after[0].kind).toBe("event");
    expect(after[0].value).toBe("hoje prefiro questões");
    expect(after[0].timesSeen).toBe(1);
  });

  it("o fato sai da memória ativa depois de 7 dias", () => {
    const fact = factFromRecadoReply({
      reply: "prefiro questões",
      recadoMessageId: 7,
      now: NOW,
    });
    const state = mergeFacts([], [fact], NOW);
    expect(activeFacts(state as any, NOW + 1000)).toHaveLength(1);
    expect(
      activeFacts(state as any, NOW + (RECADO_REPLY_FACT_DAYS + 1) * DAY),
    ).toHaveLength(0);
  });
});
