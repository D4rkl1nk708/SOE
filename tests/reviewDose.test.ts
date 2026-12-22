import { describe, expect, it } from "vitest";
import {
  adjustDoseByRetention,
  buildReviewSession,
  doseForType,
  exportDoseRationale,
  type ReviewQueueItem,
} from "../shared/reviewDose";

describe("P11/F1+F4 dose por tipo de conhecimento", () => {
  it("fato → recuperação; procedural → questão variada + explicação do erro; transferência → questão nova + discursiva", () => {
    expect(doseForType("factual").activities).toEqual(["recuperacao"]);
    expect(doseForType("procedural").activities).toEqual([
      "questao_variada",
      "explicacao_do_erro",
    ]);
    expect(doseForType("transferencia").activities).toEqual([
      "questao_nova",
      "discursiva",
    ]);
  });

  it("F2: poucas reexposições com espaçamento crescente, não fila infinita", () => {
    for (const type of ["factual", "procedural", "transferencia"] as const) {
      const dose = doseForType(type);
      expect(dose.reexposures).toBeLessThanOrEqual(4);
      expect(dose.spacingDays).toHaveLength(dose.reexposures);
      const sorted = [...dose.spacingDays].sort((a, b) => a - b);
      expect(dose.spacingDays).toEqual(sorted);
    }
  });

  it("dose devolvida é cópia: mutar não contamina a próxima chamada", () => {
    const dose = doseForType("factual");
    dose.spacingDays.push(999);
    expect(doseForType("factual").spacingDays).not.toContain(999);
  });
});

describe("P11/F3 retenção medida ajusta a dose, sem vender garantia", () => {
  it("retenção baixa soma reexposição e encurta; alta tira e alonga", () => {
    const low = adjustDoseByRetention(doseForType("factual"), {
      subject: "Direito Administrativo",
      retentionPct: 45,
      sampleSize: 60,
    });
    expect(low.adjusted).toBe(true);
    expect(low.dose.reexposures).toBe(5);
    expect(low.dose.spacingDays[0]).toBeLessThan(doseForType("factual").spacingDays[0] + 1);
    expect(low.reason).toMatch(/45%/);

    const high = adjustDoseByRetention(doseForType("factual"), {
      subject: "Português",
      retentionPct: 92,
      sampleSize: 80,
    });
    expect(high.adjusted).toBe(true);
    expect(high.dose.reexposures).toBe(3);
    expect(high.dose.spacingDays).toHaveLength(3);
  });

  it("amostra pequena não ajusta e declara a incerteza", () => {
    const small = adjustDoseByRetention(doseForType("procedural"), {
      subject: "Contabilidade",
      retentionPct: 30,
      sampleSize: 4,
    });
    expect(small.adjusted).toBe(false);
    expect(small.dose.reexposures).toBe(3);
    expect(small.reason).toMatch(/incerta/);
  });

  it("export da dose declara base e nega garantia explicitamente", () => {
    const text = exportDoseRationale(doseForType("factual"), {
      subject: "Direito Administrativo",
      retentionPct: 45,
      sampleSize: 60,
    });
    expect(text).toMatch(/Retenção medida em Direito Administrativo: 45%/);
    expect(text).toMatch(/não garantia de retenção/);
    expect(text).not.toMatch(/garante|assegura|você vai reter/i);

    const noBase = exportDoseRationale(doseForType("transferencia"));
    expect(noBase).toMatch(/Sem retenção medida ainda/);
    expect(noBase).toMatch(/não garantia/);
  });
});

describe("P11 fila de sessão com backlog grande sintético, sem dominância", () => {
  it("backlog gigante de uma matéria não monopoliza a sessão e nada some", () => {
    const items: ReviewQueueItem[] = [];
    // 9.000 itens vencidos de uma matéria só + 300 de outras cinco.
    for (let i = 0; i < 9000; i += 1) {
      items.push({
        id: `da-${i}`,
        subject: "Direito Administrativo",
        type: "factual",
        overdueDays: 90,
      });
    }
    const others = ["Português", "Contabilidade", "TI", "Raciocínio Lógico", "Constitucional"];
    for (const subject of others) {
      for (let i = 0; i < 60; i += 1) {
        items.push({
          id: `${subject}-${i}`,
          subject,
          type: "procedural",
          overdueDays: 10,
        });
      }
    }

    const session = buildReviewSession(items, 60);
    expect(session.queue).toHaveLength(60);
    expect(session.totalBacklog).toBe(9300);
    expect(session.remainingBacklog).toBe(9300 - 60);
    // Round-robin entre 6 matérias: nenhuma passa de ~1/6 da sessão.
    expect(session.maxSubjectShare).toBeLessThanOrEqual(0.25);
    expect(Object.keys(session.distributionBySubject)).toHaveLength(6);
    for (const count of Object.values(session.distributionBySubject)) {
      expect(count).toBe(10);
    }
    // Intercalação real: os 6 primeiros são de matérias distintas.
    const firstSubjects = new Set(session.queue.slice(0, 6).map((i) => i.subject));
    expect(firstSubjects.size).toBe(6);
  });

  it("dentro da matéria, mais atrasado vem primeiro; sessão vazia é honesta", () => {
    const session = buildReviewSession(
      [
        { id: "novo", subject: "TI", type: "procedural", overdueDays: 1 },
        { id: "velho", subject: "TI", type: "procedural", overdueDays: 40 },
      ],
      2,
    );
    expect(session.queue.map((i) => i.id)).toEqual(["velho", "novo"]);

    const empty = buildReviewSession([], 10);
    expect(empty.queue).toHaveLength(0);
    expect(empty.maxSubjectShare).toBe(0);
    expect(empty.remainingBacklog).toBe(0);
  });
});
