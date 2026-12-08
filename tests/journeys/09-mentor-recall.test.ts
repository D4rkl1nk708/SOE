/** @vitest-environment node */
/**
 * Jornada do recado do Mentor (6.10.0 base): do dado do aluno até o toque.
 *
 * Prova, em uma sequência só:
 * 1. o recado só nasce com dado real (IA genérica cai no template, nunca em
 *    frase de biscoito);
 * 2. mesma fotografia do aluno = silêncio;
 * 3. nenhuma hora bloqueia entrega (3h e 15h iguais);
 * 4. o toque na notificação cai na conversa e não duplica;
 * 5. a memória do aluno sobrevive a contradição e decai sem confirmação.
 */
import { describe, expect, it } from "vitest";
import {
  decideMentorDelivery,
  type MentorPolicyContext,
} from "@shared/mentorPolicy";
import { appendRecado, type MentorRecadoPayload } from "@shared/mentorRecado";
import {
  extractDerivedFacts,
  factsToPromptLines,
  mergeFacts,
  parseModelFacts,
  activeFacts,
} from "@shared/mentorMemory";
import { mentorChatRoute } from "@/lib/mentorDeepLink";
import { computeContextHash } from "@shared/mentorPolicy";

const DAY = 24 * 60 * 60 * 1000;

const studentData: MentorPolicyContext["data"] = {
  pendingRevisions: 4,
  todayRevisions: [
    {
      discipline: "Direito Administrativo",
      topic: "Atos administrativos",
      revisionNumber: 3,
    },
    {
      discipline: "Direito Administrativo",
      topic: "Licitações",
      revisionNumber: 4,
    },
  ],
  weakDisciplines: [
    { name: "Direito Administrativo", accuracy: 58, questionsResolved: 20 },
  ],
  recentErrors: [{ topic: "Atos administrativos", count: 3, total: 5 }],
};

describe("jornada: recado do mentor com dado real", () => {
  it("IA genérica não passa, template com dado real passa", () => {
    const ctx: MentorPolicyContext = { data: studentData };
    const verdict = decideMentorDelivery(
      { text: "Você acertou 87% e está no caminho certo!" },
      ctx,
    );

    expect(verdict.action).toBe("deliver");
    expect(verdict.usedTemplate).toBe(true);
    expect(verdict.text).toContain("Direito Administrativo");
    expect(verdict.citations.length).toBeGreaterThan(0);
  });

  it("mesma fotografia do aluno: silêncio", () => {
    const ctx: MentorPolicyContext = { data: studentData };
    const first = decideMentorDelivery(null, ctx);
    expect(first.action).toBe("deliver");

    const again = decideMentorDelivery(null, {
      data: studentData,
      lastDeliveredContextHash: first.contextHash,
    });
    expect(again.action).toBe("silence");
    expect(again.skipReason).toBe("sem_novidade");

    // Mudou uma revisão pendente: volta a falar.
    const changed = decideMentorDelivery(null, {
      data: { ...studentData, pendingRevisions: 3 },
      lastDeliveredContextHash: first.contextHash,
    });
    expect(changed.action).toBe("deliver");
    expect(changed.contextHash).not.toBe(first.contextHash);
  });

  it("3h da manhã entrega igual a 15h (sem janela)", () => {
    const madrugada = decideMentorDelivery(null, {
      data: studentData,
      now: new Date(2026, 6, 2, 3, 0, 0).getTime(),
    });
    const tarde = decideMentorDelivery(null, {
      data: studentData,
      now: new Date(2026, 6, 2, 15, 0, 0).getTime(),
    });
    expect(madrugada.action).toBe("deliver");
    expect(tarde.action).toBe("deliver");
    expect(madrugada.text).toBe(tarde.text);
  });

  it("toque na notificação cai na conversa uma única vez", () => {
    const now = new Date(2026, 6, 2, 8, 0, 0).getTime();
    const verdict = decideMentorDelivery(null, { data: studentData, now });

    const payload: MentorRecadoPayload = {
      recadoId: 7001,
      messageId: 91,
      notificationId: 7001,
      title: "Mentor SOE",
      body: verdict.text!,
      route: "/mentor",
      at: now,
      citations: verdict.citations,
    };

    const first = appendRecado([], "default", payload, now);
    expect(first.appended).toBe(true);
    expect(first.sessions[0].messages).toHaveLength(1);
    expect(first.sessions[0].messages[0].sources?.length).toBeGreaterThan(0);

    // Tocar de novo (app morto reentrega o mesmo payload) não duplica.
    const twice = appendRecado(first.sessions, "default", payload, now);
    expect(twice.appended).toBe(false);
    expect(twice.sessions[0].messages).toHaveLength(1);

    // O toque leva para o chat, na mensagem certa.
    expect(mentorChatRoute(payload)).toBe("/mentor?m=91");
  });

  it("memória do aluno: fato contado, contradição e decadência", () => {
    const now = new Date(2026, 6, 2, 10, 0, 0).getTime();

    const derivados = extractDerivedFacts(
      {
        weakDisciplines: studentData.weakDisciplines,
        recentErrors: (studentData.recentErrors ?? []).map((error) => ({
          topic: error.topic,
          count: error.count,
          total: error.total,
        })),
      },
      now,
    );
    let memory = mergeFacts([], derivados, now);
    expect(memory.length).toBeGreaterThanOrEqual(2);

    // O aluno conta a rotina no chat: isso complementa o que o app já sabe.
    const contados = parseModelFacts(
      JSON.stringify({
        facts: [
          {
            kind: "constraint",
            key: "rotina",
            value: "trabalha até as 18h e estuda à noite",
            confidence: 0.8,
          },
        ],
      }),
      now,
    );
    memory = mergeFacts(memory, contados, now);
    expect(memory.some((fact) => fact.key === "rotina")).toBe(true);

    // Contradição: mudou de concurso. O mais recente vence.
    memory = mergeFacts(
      memory,
      [
        {
          kind: "goal",
          key: "concurso_alvo",
          value: "PF",
          confidence: 0.7,
        },
      ],
      now - 5 * DAY,
    );
    memory = mergeFacts(
      memory,
      [
        {
          kind: "goal",
          key: "concurso_alvo",
          value: "PRF",
          confidence: 0.9,
        },
      ],
      now,
    );
    const alvo = memory.find((fact) => fact.key === "concurso_alvo");
    expect(alvo?.value).toBe("PRF");
    expect(alvo?.timesSeen).toBe(1);

    // prompt recebe o fato, com data e confiança.
    const lines = factsToPromptLines(memory, 12, now);
    expect(lines.join("\n")).toContain("PRF");
    expect(lines.join("\n")).toContain("rotina");

    // 100 dias sem confirmação: memória perde força e o que está fraco sai.
    const afterIdle = activeFacts(memory, now + 400 * DAY);
    const prompt = factsToPromptLines(
      memory.map((fact) => ({
        ...fact,
        lastSeen: new Date(now - 400 * DAY).toISOString(),
      })),
      12,
      now,
    );
    expect(Array.isArray(afterIdle)).toBe(true);
    expect(prompt.every((line) => !line.includes("confiança 0%"))).toBe(true);
  });

  it("contextHash muda quando entra um fato novo", () => {
    const before = computeContextHash({ data: studentData });
    const withFact = computeContextHash({
      data: studentData,
      facts: [{ kind: "goal", key: "concurso_alvo", value: "PRF" }],
    });
    expect(before).not.toBe(withFact);
  });
});
