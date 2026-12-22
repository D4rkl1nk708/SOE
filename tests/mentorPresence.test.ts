import { describe, expect, it } from "vitest";
import {
  buildActionPreview,
  buildPresenceStatus,
  orderAtBoundary,
  previewDepthForMode,
  type PresenceSignal,
} from "../shared/mentorPresence";

const signal = (extra: Partial<PresenceSignal> = {}): PresenceSignal => ({
  id: "s1",
  label: "Direito Administrativo: 12 questões, 33% de acerto",
  reason: "acerto caiu de 61% para 33% na semana",
  subject: "Direito Administrativo",
  strength: 0.8,
  actionLabel: "bloco de 10 questões de atos administrativos",
  estimatedMinutes: 25,
  expectedBenefit: 0.5,
  benefitBasis: "12 questões do tópico",
  alternatives: ["revisar o caderno de erros do tópico"],
  ...extra,
});

describe("P7/A1 preview acionável", () => {
  it("mostra sinal, ação e custo/benefício antes de executar; nunca executa sozinho", () => {
    const preview = buildActionPreview(signal(), "revisando");
    expect(preview.signalLabel).toContain("Direito Administrativo");
    expect(preview.actionLabel).toContain("atos administrativos");
    expect(preview.costMinutes).toBe(25);
    expect(preview.expectedBenefit).toBe(0.5);
    expect(preview.benefitPerMinute).toBeCloseTo(0.02);
    expect(preview.executesAutomatically).toBe(false);
    expect(preview.requiresStudentConfirmation).toBe(true);
    const text = preview.lines.join("\n");
    expect(text).toMatch(/Sinal:/);
    expect(text).toMatch(/Ação proposta:/);
    expect(text).toMatch(/custo estimado de 25 min/);
    expect(text).toMatch(/benefício esperado 50%/);
  });

  it("profundidade muda por modo: executando questão é curta, explorando/revisando é profunda", () => {
    expect(previewDepthForMode("executando_questao")).toBe("curta");
    expect(previewDepthForMode("simulado")).toBe("curta");
    expect(previewDepthForMode("discursiva")).toBe("media");
    expect(previewDepthForMode("explorando")).toBe("profunda");
    expect(previewDepthForMode("revisando")).toBe("profunda");

    const short = buildActionPreview(signal(), "executando_questao");
    const deep = buildActionPreview(signal(), "explorando");
    // Curta não é supressão: sinal, ação e custo/benefício continuam lá.
    expect(short.lines.join("\n")).toMatch(/Custo\/benefício:/);
    expect(short.lines.length).toBeLessThan(deep.lines.length);
    expect(deep.lines.join("\n")).toMatch(/Alternativa:/);
    expect(short.lines.join("\n")).not.toMatch(/Alternativa:/);
  });

  it("custo/benefício desconhecidos são declarados, não inventados", () => {
    const preview = buildActionPreview(
      signal({ estimatedMinutes: undefined, expectedBenefit: undefined }),
      "livre",
    );
    expect(preview.costMinutes).toBeNull();
    expect(preview.expectedBenefit).toBeNull();
    expect(preview.benefitPerMinute).toBeNull();
    expect(preview.lines.join("\n")).toMatch(/custo não estimado/);
    expect(preview.lines.join("\n")).toMatch(/benefício não estimado/);
  });
});

describe("P7/A2 status de presença ligado ao sinal concreto", () => {
  it("diz em que presta atenção e por que falou, com o sinal concreto", () => {
    const status = buildPresenceStatus({
      mode: "revisando",
      watching: signal(),
      lastSpokeSignal: signal(),
    });
    expect(status.text).toMatch(/Prestando atenção em Direito Administrativo/);
    expect(status.text).toMatch(/Falei porque Direito Administrativo/);
    expect(status.text).toContain("acerto caiu de 61% para 33%");
    expect(status.spokeBecause).toContain("33%");
  });

  it("sem sinal concreto, declara isso em vez de inventar motivo", () => {
    const status = buildPresenceStatus({ mode: "livre" });
    expect(status.watchingLabel).toBeNull();
    expect(status.spokeBecause).toBeNull();
    expect(status.text).toMatch(/Sem sinal concreto/);
  });
});

describe("P7/A3 fronteira ordena, não suprime", () => {
  const signals: PresenceSignal[] = [
    signal({ id: "a", subject: "Português", strength: 0.95 }),
    signal({ id: "b", subject: "Direito Administrativo", strength: 0.4 }),
    signal({ id: "c", subject: "Contabilidade", strength: 0.6 }),
    signal({ id: "d", subject: "Direito Administrativo", strength: 0.7 }),
  ];

  it("matéria da fronteira vem primeiro e todos os sinais permanecem", () => {
    const ranked = orderAtBoundary(signals, {
      boundary: "fim_bloco",
      subject: "Direito Administrativo",
    });
    expect(ranked).toHaveLength(signals.length);
    expect(ranked.map((r) => r.signal.id)).toEqual(["d", "b", "a", "c"]);
    expect(ranked[0].rankReason).toMatch(/fronteira/);
    expect(ranked.map((r) => r.rank)).toEqual([0, 1, 2, 3]);
  });

  it("troca de matéria também só ordena; sem fronteira, força manda", () => {
    const swapped = orderAtBoundary(signals, {
      boundary: "troca_materia",
      subject: "Contabilidade",
    });
    expect(swapped[0].signal.id).toBe("c");
    expect(swapped).toHaveLength(4);

    const plain = orderAtBoundary(signals, { boundary: "nenhuma" });
    expect(plain.map((r) => r.signal.id)).toEqual(["a", "d", "c", "b"]);
    expect(plain).toHaveLength(4);
  });
});
