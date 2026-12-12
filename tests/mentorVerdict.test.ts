/** @vitest-environment node */
/**
 * As sete razões, as cinco condições e os freios do P0. Função pura:
 * mesma entrada, mesma saída, sem storage e sem IA.
 */
import { describe, expect, it, vi } from "vitest";
import {
  buildCatalogCandidates,
  type MentorCatalogCandidate,
} from "@shared/mentorCatalog";
import { buildStudentFacts } from "@shared/mentorFacts";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  decideMentorVerdict,
  mentorVerdictScore,
  type MentorVerdictInput,
} from "@shared/mentorVerdict";
import { deliveryHistory } from "@shared/mentorCycle";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

function fixture() {
  const model = buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
  const facts = buildStudentFacts({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    declaredFacts: [],
    model,
    now: mentorProactiveNow,
  });
  const candidates = buildCatalogCandidates({
    facts,
    model,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    now: mentorProactiveNow,
  });
  return { facts, candidates };
}

function base(overrides: Partial<MentorVerdictInput> = {}): MentorVerdictInput {
  const { facts, candidates } = fixture();
  return {
    cycleId: "cycle-test",
    now: mentorProactiveNow,
    hour: 12,
    quietHours: { enabled: true, fromHour: 22, toHour: 7 },
    daysToExam: 5,
    candidates,
    facts: facts as any,
    deliveries: [],
    reactions: [],
    disjuntor: { deliveriesToday: 0, maxPerDay: 24 },
    ...overrides,
  };
}

function one(overrides: Partial<MentorVerdictInput> = {}) {
  const { candidates, facts } = fixture();
  return base({
    candidates: [candidates[0]],
    facts: facts as any,
    ...overrides,
  });
}

describe("veredito P0", () => {
  it("o score usa o now de entrada, não o relógio do sistema", () => {
    const candidate = fixture().candidates[0];
    const at = new Date(mentorProactiveNow).toISOString();
    const deliveries = [
      {
        group: candidate.group,
        attribute: candidate.attribute,
        value: candidate.value,
        at,
      },
    ];
    const spy = vi.spyOn(Date, "now").mockReturnValue(0);
    const near = mentorVerdictScore(candidate, deliveries, mentorProactiveNow);
    const far = mentorVerdictScore(
      candidate,
      deliveries,
      mentorProactiveNow + 20 * 86_400_000,
    );
    spy.mockRestore();
    expect(near).toBeLessThan(far);
  });
  it("sem fato é sem_fato", () => {
    const verdict = decideMentorVerdict(one({ facts: [] as any }));
    expect(verdict.action).toBe("silence");
    expect(verdict.rejected[0].reason).toBe("sem_fato");
  });

  it("sem ação é sem_acao", () => {
    const { candidates, facts } = fixture();
    const candidate = {
      ...candidates[0],
      prepared: { ...candidates[0].prepared, count: 0 },
    };
    const verdict = decideMentorVerdict(
      base({ candidates: [candidate], facts: facts as any }),
    );
    expect(verdict.rejected[0].reason).toBe("sem_acao");
  });

  it("razão fora das sete é razao_invalida", () => {
    const candidate = {
      ...fixture().candidates[0],
      reason: "importante",
    } as unknown as MentorCatalogCandidate;
    const verdict = decideMentorVerdict(one({ candidates: [candidate] }));
    expect(verdict.rejected[0].reason).toBe("razao_invalida");
  });

  it("materialidade abaixo do corte é sem_materialidade", () => {
    const { candidates, facts } = fixture();
    const candidate = {
      ...candidates[0],
      materialityValue: candidates[0].materialityThreshold - 1,
    };
    const verdict = decideMentorVerdict(
      base({ candidates: [candidate], facts: facts as any }),
    );
    expect(verdict.rejected[0].reason).toBe("sem_materialidade");
  });

  it("mesmo valor entregue é sem_delta", () => {
    const candidate = fixture().candidates[0];
    const verdict = decideMentorVerdict(
      one({
        deliveries: [
          {
            group: candidate.group,
            attribute: candidate.attribute,
            value: candidate.value,
            at: new Date(mentorProactiveNow - 60_000).toISOString(),
          },
        ],
      }),
    );
    expect(verdict.rejected[0].reason).toBe("sem_delta");
  });

  it("grupo já falou na janela é repetido", () => {
    const candidate = fixture().candidates[0];
    const verdict = decideMentorVerdict(
      one({
        deliveries: [
          {
            group: candidate.group,
            attribute: candidate.attribute,
            value: candidate.value - 100,
            at: new Date(mentorProactiveNow - 60_000).toISOString(),
          },
        ],
      }),
    );
    expect(verdict.rejected[0].reason).toBe("repetido");
  });

  it("22h é quiet_hours e dia de prova é silencioso", () => {
    expect(decideMentorVerdict(one({ hour: 23 })).rejected[0].reason).toBe(
      "quiet_hours",
    );
    expect(decideMentorVerdict(one({ daysToExam: 0 })).rejected[0].reason).toBe(
      "silencioso",
    );
  });

  it("25 entregas no dia acionam o disjuntor", () => {
    const verdict = decideMentorVerdict(
      one({ disjuntor: { deliveriesToday: 25, maxPerDay: 24 } }),
    );
    expect(verdict.action).toBe("silence");
    expect(verdict.rejected[0].reason).toBe("disjuntor");
  });

  it("com muitos aprovados fala 1 e grava ritmo/disjuntor nos outros", () => {
    const { candidates, facts } = fixture();
    const validCandidate = candidates.find(
      (candidate) => !candidate.precheckRefusal && candidate.prepared.count > 0,
    )!;
    const approved = Array.from({ length: 7 }, (_, index) => ({
      ...validCandidate,
      key: `${validCandidate.key}#${index}`,
      group: `${validCandidate.group}#${index}`,
      observedDays: ["2026-12-01", "2026-12-03", "2026-12-05"],
    }));
    const verdict = decideMentorVerdict(
      base({ candidates: approved, facts: facts as any }),
    );
    expect(verdict.action).toBe("speak");
    expect(verdict.chosen?.candidateKey).toBeTruthy();
    expect(verdict.rejected.length).toBe(6);
    expect(verdict.rejected.every((row) => row.reason === "disjuntor")).toBe(
      true,
    );
  });

  it("agregado entregue volta só depois de 14 dias", () => {
    const candidate = fixture().candidates.find(
      (row) =>
        row.form === "aggregated" &&
        !row.precheckRefusal &&
        row.reason !== "prazo",
    )!;
    const observedDays = ["2026-12-01", "2026-12-03", "2026-12-05"];
    const at = (days: number) =>
      new Date(mentorProactiveNow - days * 86_400_000).toISOString();
    const verdict = (days: number) =>
      decideMentorVerdict(
        one({
          candidates: [{ ...candidate, observedDays }],
          deliveries: [
            {
              group: candidate.group,
              attribute: candidate.attribute,
              value: candidate.value - 100,
              at: at(days),
            },
          ],
        }),
      );
    expect(verdict(13).rejected[0]?.reason).toBe("repetido");
    expect(verdict(14).action).toBe("speak");
  });

  it("agregado usa o descanso antes da novidade pela contagem", () => {
    const candidate = fixture().candidates.find(
      (row) =>
        row.form === "aggregated" &&
        !row.precheckRefusal &&
        row.reason !== "prazo",
    )!;
    const observedDays = ["2026-12-01", "2026-12-03", "2026-12-05"];
    const at = (days: number) =>
      new Date(mentorProactiveNow - days * 86_400_000).toISOString();
    const run = (nextCount: number, days?: number) =>
      decideMentorVerdict(
        one({
          candidates: [{ ...candidate, numberValue: nextCount, observedDays }],
          deliveries:
            days == null
              ? []
              : [
                  {
                    group: candidate.group,
                    attribute: candidate.attribute,
                    value: candidate.value,
                    at: at(days),
                    reason: candidate.reason,
                    count: 20,
                  },
                ],
        }),
      );

    expect(run(40, 13).rejected[0]?.reason).toBe("repetido");
    expect(run(40, 14).action).toBe("speak");
    expect(run(20, 14).rejected[0]?.reason).toBe("sem_delta");
    expect(run(40).action).toBe("speak");
  });

  it("entrega antiga sem contagem conta como mudou", () => {
    const candidate = fixture().candidates.find(
      (row) => row.form === "aggregated" && !row.precheckRefusal,
    )!;
    const verdict = decideMentorVerdict(
      one({
        candidates: [
          {
            ...candidate,
            numberValue: candidate.numberValue + 20,
            observedDays: ["2026-12-01", "2026-12-03", "2026-12-05"],
          },
        ],
        deliveries: [
          {
            group: candidate.group,
            attribute: candidate.attribute,
            value: candidate.value,
            at: new Date(mentorProactiveNow - 15 * 86_400_000).toISOString(),
            reason: candidate.reason,
            count: null,
          },
        ],
      }),
    );
    expect(verdict.action).toBe("speak");
  });

  it("individual mantém a janela antiga da fila e do delta", () => {
    const candidates = fixture().candidates;
    const queue = candidates.find(
      (row) => row.signalId === "prazo.overdue_queue.student.day",
    )!;
    const delta = candidates.find(
      (row) => row.signalId === "delta.accuracy.topic.7d",
    )!;
    const at = (days: number) =>
      new Date(mentorProactiveNow - days * 86_400_000).toISOString();
    const delivered = (candidate: MentorCatalogCandidate, days: number) =>
      decideMentorVerdict(
        one({
          candidates: [candidate],
          deliveries: [
            {
              group: candidate.group,
              attribute: candidate.attribute,
              value: candidate.value + 100,
              at: at(days),
              reason: candidate.reason,
              count: null,
            },
          ],
        }),
      );

    expect(delivered(queue, 23 / 24).rejected[0]?.reason).toBe("repetido");
    expect(delivered(queue, 25 / 24).action).toBe("speak");
    expect(delivered(delta, 3).rejected[0]?.reason).toBe("repetido");
    expect(delivered(delta, 8).action).toBe("speak");
  });

  it("histórico lê a contagem e a razão gravadas na oportunidade", () => {
    const history = deliveryHistory([
      {
        id: 1,
        userId: 1,
        key: "k",
        kind: "mentor_opportunity",
        state: "offered",
        groupKey: "signal:teste",
        attribute: "errors_30d",
        materialityValue: 80,
        signalCount: 20,
        reasonCode: "padrao",
        messageId: 9,
        offeredAt: new Date(mentorProactiveNow).toISOString(),
      } as any,
    ]);
    expect(history[0]).toMatchObject({
      group: "signal:teste",
      attribute: "errors_30d",
      value: 80,
      count: 20,
      reason: "padrao",
    });
  });

  it("fato visto em um dia só não fala, exceto prazo", () => {
    const candidate = fixture().candidates.find(
      (row) => row.reason !== "prazo",
    )!;
    const verdict = decideMentorVerdict(
      one({
        candidates: [{ ...candidate, observedDays: ["2026-12-01"] }],
      }),
    );
    expect(verdict.action).toBe("silence");
    expect(verdict.rejected[0].reason).toBe("sem_persistencia");
  });
  it("duas dispensas não são necessárias: uma dispensa já bloqueia 30 dias", () => {
    const candidate = fixture().candidates[0];
    const verdict = decideMentorVerdict(
      one({
        reactions: [
          {
            group: candidate.group,
            kind: "dismissed",
            at: new Date(mentorProactiveNow - 86_400_000).toISOString(),
          },
        ],
      }),
    );
    expect(verdict.rejected[0].reason).toBe("repetido");
  });

  it("mesma entrada duas vezes devolve a mesma saída", () => {
    const input = one();
    expect(decideMentorVerdict(input)).toEqual(decideMentorVerdict(input));
  });
});
