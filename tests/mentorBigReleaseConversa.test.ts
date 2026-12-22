import { describe, expect, it } from "vitest";
import { buildLearnerState, buildMemoryLayers } from "../shared/mentorLearnerState";
import { rankCandidates } from "../shared/mentorIntervention";
import { scoreTutorResponse, evaluateMemoryClaim } from "../shared/mentorRubric";
import { buildPresenceStatus } from "../shared/mentorPresence";
import { buildReviewSession } from "../shared/reviewDose";

// Conversa real simulada com variantes não escritas por Patrick + distribuição:
// o Mentor cita o estado estruturado, não inventa fato, a rubrica barra
// entrega de resposta e nenhum sinal morre de fome nem domina a fila.
describe("big release: conversa e distribuição", () => {
  it("estado fora do LLM sustenta a fala e a abstenção é só sobre o fato", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    const attempts = Array.from({ length: 12 }, (_, i) => ({
      topic: "Atos administrativos",
      correct: i % 3 !== 0,
      at: now - (12 - i) * 86_400_000,
      difficulty: 0.6,
      confidence: 0.8,
    }));
    const state = buildLearnerState(attempts, { now });
    const topic = state.topics.find((t) => t.topic === "Atos administrativos");
    expect(topic?.mastery).not.toBeNull();
    const layers = buildMemoryLayers({ attempts, state });
    expect(layers.semantic.length).toBeGreaterThan(0);
    const claim = evaluateMemoryClaim(
      { campo: "fato", chave: "nota_simulado", valor: "82" },
      { dominio: {}, plano: [], fatos: {} },
    );
    expect(claim.podeFalar).toBe(true);
    expect(claim.decisao).toBe("abster_fato");
    const presence = buildPresenceStatus({
      mode: "revisando",
      watching: {
        id: "atos",
        label: "Atos administrativos",
        reason: "erros recentes com certeza alta",
      },
    });
    expect(presence.text).toContain("Atos administrativos");
  });

  it("rubrica penaliza entregar a resposta em redação variante", () => {
    const contexto = {
      erro: "confundiu revogação com anulação",
      gabarito: "anulação",
      alternativaMarcada: "revogação",
      topico: "Atos administrativos",
    };
    const entrega = scoreTutorResponse(
      "A resposta é anulação. Revogação é outra coisa.",
      contexto,
    );
    const guia = scoreTutorResponse(
      "Você marcou revogação: o que diferencia desfazer por conveniência de desfazer por ilegalidade? Pense em quem pode desfazer cada um e tente de novo.",
      contexto,
    );
    expect(guia.total).toBeGreaterThan(entrega.total);
  });

  it("distribuição: backlog gigante não domina e nenhum candidato some", () => {
    const items = [
      ...Array.from({ length: 900 }, (_, i) => ({
        id: `rev-${i}`,
        subject: "Revisões",
        type: "factual" as const,
        overdueDays: 30,
      })),
      ...["Português", "Direito Constitucional", "TI", "Contabilidade"].map(
        (subject, i) => ({
          id: `outro-${i}`,
          subject,
          type: "procedural" as const,
          overdueDays: 5,
        }),
      ),
    ];
    const session = buildReviewSession(items, 8);
    expect(session.maxSubjectShare).toBeLessThan(0.6);
    const ranked = rankCandidates(
      items.slice(0, 30).map((item, i) => ({
        id: item.id,
        signalType: item.subject,
        needSignals: { daysOverdue: i, lossRisk: i / 30 },
        readiness: { evidenceStrength: i / 30, daysSinceSignal: i },
        boundary: "meio" as const,
        gain: { expectedGain: i / 30, baselineGain: 0.1, attentionMinutes: 5 },
      })),
    );
    expect(ranked).toHaveLength(30);
    expect(ranked.every((row) => row.speakable)).toBe(true);
  });
});
