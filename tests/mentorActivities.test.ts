/** @vitest-environment node */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appRouter } from "../server/routers";
import * as storage from "../server/jsonStorage";
import { getUploadsDir } from "../server/mediaStorage";
import { localDayISO } from "@shared/localDay";

let dir: string;
let userId: number;
let disciplineId: number;
let topicId: number;

const caller = () => appRouter.createCaller({ user: { id: userId } } as any);
const cycle = () => caller().mentor.proactiveCycle({ origem: "estudo" });
const session = (
  blockId: string,
  accuracy = 40,
  startedAt = new Date(Date.now() - 90_000).toISOString(),
) => ({
  startedAt,
  endedAt: new Date().toISOString(),
  minutes: 2,
  accuracy,
  questions: 5,
  correct: accuracy / 20,
  topicId,
  disciplineId,
  blockId,
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "soe-atividades-mentor-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({
    openId: "aluno-sintetico",
    name: "Aluno de teste",
  });
  userId = (await storage.getUserByOpenId("aluno-sintetico"))!.id;
  disciplineId = (
    await storage.createDiscipline({
      userId,
      name: "Português",
      color: "#556677",
      weight: 1,
    })
  ).id;
  topicId = (
    await storage.createTopic({
      userId,
      disciplineId,
      name: "Pontuação",
      studyDate: localDayISO(),
      notes: null,
    })
  ).id;
});

afterEach(() => {
  storage.resetCache();
  rmSync(dir, { recursive: true, force: true });
});

async function accept(kind: "guiada" | "flashcard" | "leitura" | "redacao") {
  await cycle();
  const api = caller();
  const mission = await api.mentor.currentMission();
  expect(mission).toBeTruthy();
  const react = () =>
    api.mentor.reactOpportunity({
      opportunityId: mission!.id,
      reaction: "accepted",
    });
  const [first, duplicate] = await Promise.all([react(), react()]);
  expect(first.updated).toBe(true);
  expect(duplicate.updated).toBe(false);
  expect(first.opportunity?.prepared).toMatchObject({
    type: "atividade",
    target: { kind },
  });
  expect(first.opportunity?.progress?.completedAt).toBeUndefined();
  return first.opportunity!;
}

async function observed(id: number) {
  await cycle();
  const rows = await storage.listMentorOpportunities(userId);
  const row = rows.find((item) => item.id === id)!;
  const chat = await caller().mentor.messageForNotice({
    id: String(row.messageId),
  });
  expect(chat?.opportunity?.progress).toEqual(row.progress);
  return row.progress;
}

describe("Mentor acompanha trabalho registrado", () => {
  it("liga a sessão ao bloco aceito, ignora outra sessão no mesmo tópico e é idempotente", async () => {
    await caller().study.recordSession(session("pratica-anterior"));
    const offer = await accept("guiada");
    const block = new URLSearchParams(offer.prepared.route.split("?")[1]).get(
      "blocoMentor",
    )!;
    const started = new Date(Date.now() + 1).toISOString();
    const record = {
      ...session("outra", 80, started),
      endedAt: new Date(Date.now() + 2).toISOString(),
    };
    await caller().study.recordSession(record);
    expect((await observed(offer.id))?.completedAt).toBeUndefined();
    const exact = {
      ...record,
      blockId: block,
      startedAt: new Date(Date.now()).toISOString(),
      endedAt: new Date(Date.now()).toISOString(),
    };
    await Promise.all([
      caller().study.recordSession(exact),
      caller().study.recordSession(exact),
    ]);
    storage.resetCache();
    expect((await observed(offer.id))?.completedCount).toBe(1);
    const settings = await storage.getUserSettings(userId);
    expect(
      settings?.studySessionLog?.filter((item) => item.blockId === block),
    ).toHaveLength(1);
  });

  it("editar cartão não conclui a atividade, avaliar o cartão certo conclui", async () => {
    const card = await caller().flashcard.create({
      disciplineId,
      front: "Qual é a regra?",
      back: "Resposta sintética",
    });
    const offer = await accept("flashcard");
    expect(offer.prepared.route).toBe(`/flashcards?cartao=${card.id}`);
    await caller().flashcard.update({ id: card.id, front: "Frente editada" });
    expect((await observed(offer.id))?.completedAt).toBeUndefined();
    await caller().flashcard.review({ id: card.id, quality: 4 });
    expect((await observed(offer.id))?.completedAt).toBeTruthy();
  });

  it("recuperação marcada como não lembrada prepara a releitura da mesma seção", async () => {
    const docId = "pdf-sintetico";
    const doc = {
      id: docId,
      sections: 1,
      title: "Apostila fictícia",
      pages: 1,
      createdAt: new Date().toISOString(),
    };
    const folder = join(getUploadsDir(), "learning");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${docId}.json`),
      JSON.stringify({
        ...doc,
        sectionsData: [{ title: "Seção", text: "Trecho sintético", page: 1 }],
      }),
    );
    await storage.updateUserSettings(userId, { learningDocs: [doc] });
    const offer = await accept("leitura");
    await caller().learning.get({ docId });
    expect((await observed(offer.id))?.completedAt).toBeUndefined();
    await caller().learning.saveSectionRecall({
      docId,
      sectionIndex: 0,
      question: "O que você lembrou?",
      selfRated: "nao_soube",
    });
    expect((await observed(offer.id))?.observation).toBe("precisa_praticar");
    expect(await caller().mentor.currentMission()).toMatchObject({
      title: "Rever uma seção",
    });
  });

  it("o rascunho só conta ao registrar entrega do texto, sem chave de IA", async () => {
    const essay = await caller().essay.save({
      disciplineId,
      banca: "FCC",
      title: "Tema sintético",
    });
    const offer = await accept("redacao");
    await caller().essay.update({
      id: essay.id,
      transcription: "Texto de teste da redação.",
    });
    expect((await observed(offer.id))?.completedAt).toBeUndefined();
    await caller().essay.update({ id: essay.id, status: "pending" });
    expect((await observed(offer.id))?.completedAt).toBeTruthy();
  });
});
