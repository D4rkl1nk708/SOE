import { describe, expect, it } from "vitest";
import { detectMentorEvents } from "@shared/mentorEvents";
import { prepareMentorOpportunity } from "@shared/mentorOpportunity";
import {
  mentorProactiveErrors,
  mentorProactiveModel,
  mentorProactiveNow,
  mentorProactiveRevisions,
} from "./mentorProactiveFixture";

function opportunities() {
  const model = mentorProactiveModel();
  return detectMentorEvents(model, mentorProactiveNow)
    .map((event) =>
      prepareMentorOpportunity({
        event,
        model,
        revisions: mentorProactiveRevisions,
        errors: mentorProactiveErrors,
        now: mentorProactiveNow,
      }),
    )
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

describe("mentorOpportunity: trabalho pronto, sem texto", () => {
  it("revisão traz os ids reais e a rota da fila", () => {
    const item = opportunities().find(
      (row) => row.kind === "revisao_vencendo" && row.topicId === 1,
    )!;
    expect(item.prepared.type).toBe("revisao");
    if (item.prepared.type !== "revisao") throw new Error("tipo");
    expect(item.prepared.count).toBe(item.prepared.revisionIds.length);
    expect(item.prepared.count).toBeGreaterThan(0);
    expect(item.prepared.route).toBe("/revisions?topicId=1");
  });

  it("erro recorrente aponta as questões erradas sem copiar enunciado", () => {
    const item = opportunities().find(
      (row) => row.kind === "erro_recorrente",
    )!;
    expect(item.prepared.type).toBe("questoes");
    if (item.prepared.type !== "questoes") throw new Error("tipo");
    expect(item.prepared.count).toBe(7);
    expect(item.prepared.route).toContain("/question-session?topicId=2");
    expect(item.prepared.route).toContain("topicName=Crase");
    expect(JSON.stringify(item)).not.toContain("Questão de crase");
    expect(JSON.stringify(item)).not.toContain("alternatives");
  });

  it("janela ociosa monta bloco do tamanho da sessão típica", () => {
    const item = opportunities().find((row) => row.kind === "janela_ociosa")!;
    expect(item.prepared.type).toBe("bloco");
    if (item.prepared.type !== "bloco") throw new Error("tipo");
    expect(item.prepared.minutes).toBeGreaterThanOrEqual(5);
    expect(item.prepared.minutes).toBeLessThanOrEqual(30);
    expect(item.prepared.route).toBe("/guided");
  });

  it("sem material real a oportunidade morre", () => {
    const model = mentorProactiveModel();
    const event = detectMentorEvents(model, mentorProactiveNow)[0];
    const item = prepareMentorOpportunity({
      event,
      model,
      revisions: [],
      errors: [],
      now: mentorProactiveNow,
    });
    expect(item).toBeNull();
  });
});
