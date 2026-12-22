import { describe, expect, it } from "vitest";
import {
  ablateAllContextFields,
  ablateContextField,
  activeTemporalFacts,
  assertTemporalFact,
  buildExplicitContext,
  buildLearnerState,
  buildMemoryLayers,
  contextCompleteness,
  decideFromContext,
  EXPLICIT_CONTEXT_FIELDS,
  learnerStateForTopic,
  normalizeDifficulty,
  retrieveFromLayer,
  temporalFactHistory,
  temporalFactsAsOf,
  temporalFactsKnownAt,
  temporalFactsValidAt,
  type AttemptEvidence,
} from "@shared/mentorLearnerState";

const NOW = new Date(2026, 11, 22, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function attempt(over: Partial<AttemptEvidence> = {}): AttemptEvidence {
  return {
    topic: "atos administrativos",
    correct: true,
    at: NOW - DAY,
    difficulty: 0.5,
    confidence: 0.6,
    ...over,
  };
}

describe("mentorLearnerState D1: estado por tópico fora do LLM", () => {
  it("deriva domínio de tentativas com EMA, recência e trilha auditável", () => {
    const attempts = [
      attempt({
        id: "a1",
        at: NOW - 20 * DAY,
        correct: false,
        difficulty: 0.2,
      }),
      attempt({ id: "a2", at: NOW - 10 * DAY, correct: true, difficulty: 0.8 }),
      attempt({ id: "a3", at: NOW - DAY, correct: true, difficulty: 0.9 }),
    ];
    const state = buildLearnerState(attempts, { now: NOW });
    const topic = learnerStateForTopic(state, "atos administrativos");
    expect(topic).not.toBeNull();
    expect(topic!.attempts).toBe(3);
    expect(topic!.correct).toBe(2);
    expect(topic!.accuracy).toBeCloseTo(2 / 3);
    // EMA sobe com os acertos recentes e difíceis; trilha refaz a conta.
    expect(topic!.audit.map((entry) => entry.id)).toEqual(["a1", "a2", "a3"]);
    expect(topic!.audit[0].emaAfter).toBe(0);
    expect(topic!.emaAccuracy).toBe(topic!.audit[2].emaAfter);
    expect(topic!.emaAccuracy!).toBeGreaterThan(0.6);
    expect(topic!.mastery!).toBeGreaterThan(0.6);
    expect(topic!.mastery!).toBeLessThanOrEqual(1);
    // Tentativa recente pesa mais que a antiga na média ponderada.
    expect(topic!.audit[2].weight).toBeGreaterThan(topic!.audit[0].weight);
    expect(topic!.daysSinceLastAttempt).toBeCloseTo(1);
    expect(topic!.freshness).toBeGreaterThan(0.9);
  });

  it("erro recente derruba mais que erro antigo (recência de verdade)", () => {
    const base = [
      attempt({ at: NOW - 30 * DAY, correct: true }),
      attempt({ at: NOW - 29 * DAY, correct: true }),
    ];
    const erroAntigo = buildLearnerState(
      [...base, attempt({ at: NOW - 28 * DAY, correct: false })],
      { now: NOW },
    ).topics[0];
    const erroRecente = buildLearnerState(
      [...base, attempt({ at: NOW - DAY, correct: false })],
      { now: NOW },
    ).topics[0];
    expect(erroRecente.mastery!).toBeLessThan(erroAntigo.mastery!);
    expect(erroRecente.recencyWeightedAccuracy!).toBeLessThan(
      erroAntigo.recencyWeightedAccuracy!,
    );
  });

  it("tópico sem tentativa declara sem-dado, nunca zero disfarçado", () => {
    const state = buildLearnerState([], {
      now: NOW,
      topics: ["licitações"],
    });
    const topic = state.topics[0];
    expect(topic.attempts).toBe(0);
    expect(topic.mastery).toBeNull();
    expect(topic.accuracy).toBeNull();
    expect(topic.lastAttemptAt).toBeNull();
  });

  it("mede calibração e erro com certeza; ordena do menor domínio", () => {
    const state = buildLearnerState(
      [
        attempt({ topic: "fraco", correct: false, confidence: 0.95 }),
        attempt({ topic: "fraco", correct: false, confidence: 0.9 }),
        attempt({ topic: "forte", correct: true, confidence: 0.7 }),
        attempt({ topic: "forte", correct: true, confidence: 0.7 }),
      ],
      { now: NOW },
    );
    expect(state.topics.map((topic) => topic.topic)).toEqual([
      "fraco",
      "forte",
    ]);
    const fraco = state.topics[0];
    expect(fraco.confidentErrors).toBe(2);
    expect(fraco.calibrationGap!).toBeGreaterThan(0.9);
    expect(normalizeDifficulty(5)).toBe(1);
    expect(normalizeDifficulty(2)).toBe(0.25);
    // 1 é o topo da escala 0..1 (conversão 1..5 só acima de 1).
    expect(normalizeDifficulty(1)).toBe(1);
    expect(normalizeDifficulty(undefined)).toBe(0.5);
  });
});

describe("mentorLearnerState D2: contexto explícito + ablation", () => {
  function fullContext() {
    const state = buildLearnerState(
      [
        attempt({ correct: false, confidence: 0.9, difficulty: 0.8 }),
        attempt({ correct: true, confidence: 0.6, difficulty: 0.7 }),
        attempt({ correct: false, confidence: 0.85, difficulty: 0.6 }),
      ],
      { now: NOW },
    );
    return buildExplicitContext({
      state: state.topics[0],
      editalTopic: "Direito Administrativo > Atos",
      markedAlternative: "B",
      correctAlternative: "D",
      errorCause: "confundiu revogação com anulação",
      history: ["errou atos em simulado", "revisou atos ontem"],
    });
  }

  it("contexto completo declara todos os campos, sem omissão", () => {
    const context = fullContext();
    for (const field of EXPLICIT_CONTEXT_FIELDS) {
      expect(field in context).toBe(true);
      expect(context[field]).not.toBeNull();
    }
    expect(contextCompleteness(context).missing).toEqual([]);
    const decision = decideFromContext(context);
    expect(decision.action).toBe("repair_concept");
    expect(decision.basedOn).toEqual(
      expect.arrayContaining([...EXPLICIT_CONTEXT_FIELDS]),
    );
  });

  it("campo ausente é null declarado e aparece como faltante", () => {
    const state = buildLearnerState([], { now: NOW, topics: ["vazio"] });
    const context = buildExplicitContext({ state: state.topics[0] });
    expect(context.mastery).toBeNull();
    expect(context.markedAlternative).toBeNull();
    expect(contextCompleteness(context).missing).toContain("mastery");
    expect(decideFromContext(context).action).toBe("gather_evidence");
  });

  it("ablation: remover qualquer campo muda a decisão detectavelmente", () => {
    const context = fullContext();
    const results = ablateAllContextFields(context);
    expect(results).toHaveLength(EXPLICIT_CONTEXT_FIELDS.length);
    for (const result of results) {
      expect(result.changed, `campo ${result.field}`).toBe(true);
      expect(result.ablated[result.field]).toBeNull();
      // O contexto original não é tocado pela ablation.
      expect(context[result.field]).not.toBeNull();
    }
    const semErro = ablateContextField(context, "confidentErrors");
    expect(semErro.priorityDelta).toBeLessThan(0);
    const semDominio = ablateContextField(context, "mastery");
    expect(semDominio.after.action).toBe("gather_evidence");
  });
});

describe("mentorLearnerState C1: camadas CoALA separadas", () => {
  it("episódica, semântica e procedural não se misturam", () => {
    const attempts = [
      attempt({ id: "e1", at: NOW - 2 * DAY, correct: false }),
      attempt({ id: "e2", at: NOW - DAY, correct: true }),
    ];
    const state = buildLearnerState(attempts, { now: NOW });
    const layers = buildMemoryLayers({
      attempts,
      state,
      strategies: [
        {
          id: "s1",
          topic: "atos administrativos",
          strategy: "questão-primeiro",
          worked: true,
          evidenceIds: ["e2"],
        },
        { id: "s2", strategy: "leitura passiva", worked: false },
      ],
    });

    expect(layers.episodic).toHaveLength(2);
    expect(layers.episodic.every((entry) => entry.layer === "episodic")).toBe(
      true,
    );
    expect(layers.episodic[0].kind).toBe("error");
    expect(layers.semantic).toHaveLength(1);
    expect(layers.semantic[0].layer).toBe("semantic");
    expect(layers.semantic[0].mastery).toBe(state.topics[0].mastery);
    expect(layers.procedural.map((entry) => entry.outcome)).toEqual([
      "worked",
      "failed",
    ]);

    // Recuperação por camada devolve só aquela camada.
    const episodic = retrieveFromLayer(layers, "episodic");
    expect(episodic.every((entry) => entry.layer === "episodic")).toBe(true);
    const procedural = retrieveFromLayer(
      layers,
      "procedural",
      "atos administrativos",
    );
    expect(procedural).toHaveLength(1);
    expect(procedural[0].layer).toBe("procedural");
  });
});

describe("mentorLearnerState C3/C10: validade bi-temporal", () => {
  it("fato substituído sai do ativo sem apagar o histórico", () => {
    const t0 = NOW - 30 * DAY;
    const t1 = NOW - 10 * DAY;
    const first = assertTemporalFact(
      [],
      { id: "f1", key: "plano", value: "plano v1", validFrom: t0 },
      t0,
    );
    const second = assertTemporalFact(
      first.facts,
      { id: "f2", key: "plano", value: "plano v2", validFrom: t1 },
      t1,
    );

    // Ativo agora: só o v2. Histórico: os dois, v1 fechado e apontando o v2.
    expect(activeTemporalFacts(second.facts, NOW).map((f) => f.id)).toEqual([
      "f2",
    ]);
    const history = temporalFactHistory(second.facts, "plano");
    expect(history.map((fact) => fact.id)).toEqual(["f1", "f2"]);
    expect(history[0].validTo).toBe(t1);
    expect(history[0].supersededAt).toBe(t1);
    expect(history[0].supersededBy).toBe("f2");
    expect(second.superseded?.id).toBe("f1");

    // As-of: antes da troca valia o v1; o sistema só soube do v2 em t1.
    expect(
      temporalFactsValidAt(second.facts, NOW - 20 * DAY).map((f) => f.id),
    ).toEqual(["f1"]);
    expect(
      temporalFactsKnownAt(second.facts, NOW - 20 * DAY).map((f) => f.id),
    ).toEqual(["f1"]);
    expect(
      temporalFactsAsOf(second.facts, {
        validAt: NOW - 20 * DAY,
        recordedAt: NOW,
      }).map((f) => f.id),
    ).toEqual(["f1"]);
    // Em t1-1 o sistema ainda acreditava no v1 como vigente dali em diante.
    expect(
      temporalFactsAsOf(second.facts, {
        validAt: NOW,
        recordedAt: t1 - 1,
      }).map((f) => f.id),
    ).toEqual(["f1"]);
    expect(
      temporalFactsAsOf(second.facts, { validAt: NOW, recordedAt: NOW }).map(
        (f) => f.id,
      ),
    ).toEqual(["f2"]);
  });

  it("chaves diferentes coexistem ativas; substituição é por chave", () => {
    const first = assertTemporalFact(
      [],
      { id: "a", key: "edital", value: "edital X" },
      NOW - DAY,
    );
    const second = assertTemporalFact(
      first.facts,
      { id: "b", key: "meta", value: "meta Y" },
      NOW - DAY,
    );
    const third = assertTemporalFact(
      second.facts,
      { id: "c", key: "edital", value: "edital Z" },
      NOW,
    );
    expect(
      activeTemporalFacts(third.facts, NOW)
        .map((fact) => fact.id)
        .sort(),
    ).toEqual(["b", "c"]);
    expect(temporalFactHistory(third.facts, "edital")).toHaveLength(2);
    expect(temporalFactHistory(third.facts, "meta")).toHaveLength(1);
  });
});
