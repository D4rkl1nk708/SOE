import { describe, expect, it } from "vitest";
import {
  buildEssayActionItems,
  decideEssayItem,
  decideTeachingEntry,
  estimateLoad,
  exportEvidenceWithCost,
  extractChatEvidence,
  measureRewrite,
  orderSignalsByLoad,
  reviewChatEvidence,
  type ChatEvidence,
} from "../shared/mentorEvidence";

const classification = {
  topic: "atos administrativos",
  subject: "Direito Administrativo",
  correct: false,
  errorType: "conceito",
  confidence: 0.82,
};

describe("P9/D3 evidência da conversa como hipótese revisável", () => {
  it("só turno-resposta vira evidência estruturada, com custo declarado", () => {
    const { evidence, reason } = extractChatEvidence({
      id: "ev1",
      turnKind: "resposta_a_pergunta",
      classification,
      createdAtIso: "2026-12-22T08:00:00-03:00",
    });
    expect(evidence).not.toBeNull();
    expect(evidence?.topic).toBe("atos administrativos");
    expect(evidence?.outcome).toBe("erro");
    expect(evidence?.errorType).toBe("conceito");
    expect(evidence?.status).toBe("hipotese");
    expect(evidence?.llmCalls).toBe(1);
    expect(reason).toMatch(/hipótese revisável/);

    for (const turnKind of ["pergunta_do_aluno", "comentario", "comando"] as const) {
      const skipped = extractChatEvidence({
        id: "evX",
        turnKind,
        classification,
        createdAtIso: "2026-12-22T08:00:00-03:00",
      });
      expect(skipped.evidence).toBeNull();
      expect(skipped.reason).toMatch(/não gera evidência/);
    }
  });

  it("aluno confirma/contesta/descarta com histórico; export declara o custo", () => {
    const { evidence } = extractChatEvidence({
      id: "ev1",
      turnKind: "resposta_a_pergunta",
      classification,
      createdAtIso: "2026-12-22T08:00:00-03:00",
    });
    const base = evidence as ChatEvidence;
    const contested = reviewChatEvidence(base, {
      status: "contestada",
      atIso: "2026-12-22T08:05:00-03:00",
      note: "eu tinha entendido outra coisa da pergunta",
    });
    expect(contested.status).toBe("contestada");
    expect(contested.reviewHistory).toHaveLength(1);
    expect(base.status).toBe("hipotese"); // original intacta

    const exported = exportEvidenceWithCost([base, contested]);
    expect(exported.total).toBe(2);
    expect(exported.totalLlmCalls).toBe(2);
    expect(exported.llmCallsPerEvidence).toBe(1);
    expect(exported.costDeclaration).toMatch(/2 chamadas de LLM/);
    expect(exported.byStatus.hipotese).toBe(1);
    expect(exported.byStatus.contestada).toBe(1);
  });
});

describe("P9/A7 proxies de carga ordenam sinal compatível sem suprimir", () => {
  it("carga alta põe sinal leve primeiro e mantém todos os sinais", () => {
    const load = estimateLoad({
      recentSubjects: 6,
      subjectSwitches: 8,
      consecutiveErrors: 5,
      secondsOnQuestion: 600,
    });
    expect(load.level).toBe("alta");
    expect(load.components).toHaveLength(4);

    const signals = [
      { id: "denso", label: "discursiva nova", cognitiveDemand: "alta" as const, strength: 0.99 },
      { id: "leve", label: "revisão rápida de lei seca", cognitiveDemand: "baixa" as const, strength: 0.3 },
      { id: "denso2", label: "simulado parcial", cognitiveDemand: "alta" as const, strength: 0.8 },
    ];
    const ranked = orderSignalsByLoad(signals, load);
    expect(ranked).toHaveLength(3); // nada suprimido
    expect(ranked[0].signal.id).toBe("leve");
    expect(ranked.map((r) => r.signal.id)).toContain("denso");
    expect(ranked[1].rankReason).toMatch(/sem ser suprimido/);
  });

  it("carga baixa ordena por força, também sem suprimir", () => {
    const load = estimateLoad({
      recentSubjects: 1,
      subjectSwitches: 0,
      consecutiveErrors: 0,
      secondsOnQuestion: 30,
    });
    expect(load.level).toBe("baixa");
    const ranked = orderSignalsByLoad(
      [
        { id: "a", label: "x", cognitiveDemand: "baixa", strength: 0.2 },
        { id: "b", label: "y", cognitiveDemand: "alta", strength: 0.9 },
      ],
      load,
    );
    expect(ranked.map((r) => r.signal.id)).toEqual(["b", "a"]);
  });
});

describe("P9/E5 questão-primeiro conforme base medida", () => {
  it("tópico zerado ganha mini-explicação; com base, questão primeiro", () => {
    const zeroed = decideTeachingEntry({ topic: "licitações", base: null });
    expect(zeroed.entry).toBe("mini_explicacao_primeiro");
    expect(zeroed.reason).toMatch(/zerado/);

    const zeroAttempts = decideTeachingEntry({
      topic: "licitações",
      base: { attempts: 0, accuracyPct: 0 },
    });
    expect(zeroAttempts.entry).toBe("mini_explicacao_primeiro");

    const withBase = decideTeachingEntry({
      topic: "licitações",
      base: { attempts: 40, accuracyPct: 55 },
    });
    expect(withBase.entry).toBe("questao_primeiro");
    expect(withBase.reason).toMatch(/40 questões, 55%/);
  });

  it("base pequena e fraca também recebe mini-explicação antes", () => {
    const weak = decideTeachingEntry({
      topic: "probabilidade",
      base: { attempts: 3, accuracyPct: 0 },
    });
    expect(weak.entry).toBe("mini_explicacao_primeiro");
  });
});

describe("P9/E6 discursiva: itens acionáveis e reescrita medida", () => {
  const items = buildEssayActionItems([
    {
      id: "i1",
      excerpt: "O ato é válido porque a administração quis.",
      issue: "não cita o fundamento legal da validade",
      suggestedAction: "reescrever citando legalidade e motivação do ato",
    },
    {
      id: "i2",
      excerpt: "Portanto, conclui-se.",
      issue: "conclusão sem retomar a tese",
      suggestedAction: "retomar a tese na conclusão",
    },
  ]);

  it("itens nascem pendentes e o aluno aprova/contesta um a um", () => {
    expect(items.every((i) => i.status === "pendente")).toBe(true);
    expect(decideEssayItem(items[0], "aprovado").status).toBe("aprovado");
    expect(decideEssayItem(items[1], "contestado").status).toBe("contestado");
    expect(items[0].status).toBe("pendente"); // original intacto
  });

  it("reescrita é medida: termos adotados e mudança textual, sem nota inventada", () => {
    const measured = measureRewrite({
      item: items[0],
      before: "O ato é válido porque a administração quis.",
      after:
        "O ato é válido porque respeita a legalidade e apresenta motivação expressa.",
    });
    expect(measured.changed).toBe(true);
    expect(measured.adoptedTerms).toContain("legalidade");
    expect(measured.adoptedTerms).toContain("motivacao");
    expect(measured.adoptionRatio).toBeGreaterThan(0);
    expect(measured.text).toMatch(/incorporou/);

    const unchanged = measureRewrite({
      item: items[0],
      before: "mesmo texto",
      after: "mesmo texto",
    });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.text).toMatch(/sem mudança/);
  });
});
