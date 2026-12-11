/** @vitest-environment node */
/**
 * Memória durável do Mentor no storage (6.10.0, item 3).
 *
 * Prova o que o QA exige: thread e fatos sobrevivem a reabrir o app
 * (resetCache + nova leitura do disco) e ao export/import com remapeamento,
 * e fato apagado sai do prompt.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import * as engine from "../server/storage/engine";
import { factsToPromptLines } from "@shared/mentorMemory";
import { localDayISO } from "@shared/localDay";

let dir = "";

function makeDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "soe-mentor-"));
}

async function seed(): Promise<number> {
  await storage.upsertUser({ openId: "mentor-user", name: "Aluno" });
  const user = (await storage.getUserByOpenId("mentor-user"))!;
  const { id: disciplineId } = await storage.createDiscipline({
    userId: user.id,
    name: "Direito Administrativo",
    color: "#123456",
    weight: 2,
  });
  await storage.createTopic({
    userId: user.id,
    disciplineId,
    name: "Atos administrativos",
    studyDate: "2026-07-02",
    notes: null,
  });
  return user.id;
}

beforeEach(() => {
  dir = makeDir();
  storage.setDataDir(dir);
  storage.resetCache();
});

afterEach(() => {
  if (dir && fs.existsSync(dir))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("mentor storage: thread, mensagem e fato", () => {
  it("sobrevive a reabrir o app (leitura nova do disco)", async () => {
    const userId = await seed();

    const thread = await storage.getOrCreateMentorThread(userId);
    const recado = await storage.appendMentorMessage(userId, {
      role: "assistant",
      content: "São 4 revisões hoje. Comece por Direito Administrativo, 58%.",
      recadoId: 9001,
      notificationId: 9001,
      kind: "briefing",
      citations: [
        { field: "pendingRevisions", label: "Revisões pendentes", value: "4" },
      ],
    });
    await storage.appendMentorMessage(userId, {
      role: "user",
      content: "Vou estudar agora",
    });
    await storage.upsertMentorFacts(userId, [
      {
        kind: "goal",
        key: "concurso_alvo",
        value: "PF 2026",
        confidence: 0.9,
        source: "chat",
      },
      {
        kind: "pattern",
        key: "weak_discipline:direito_administrativo",
        value: "Direito Administrativo: 58% de acerto em 20 questões",
        confidence: 0.7,
        source: "derived",
      },
    ]);

    // Simula fechar e abrir o app: cache fora, leitura do arquivo.
    engine.resetCache();
    storage.resetCache();

    const threads = await storage.getOrCreateMentorThread(userId);
    expect(threads.id).toBe(thread.id);

    const messages = await storage.listMentorMessages(userId, thread.id, 40);
    expect(messages.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(messages[0].id).toBe(recado.id);
    expect(messages[0].citations?.[0].value).toBe("4");
    expect(messages[0].read).toBe(false);
    expect(messages[1].read).toBe(true);

    const facts = await storage.listMentorFacts(userId);
    expect(facts).toHaveLength(2);
    expect(facts.some((f) => f.value === "PF 2026")).toBe(true);
  });

  it("fato apagado sai do prompt", async () => {
    const userId = await seed();
    await storage.upsertMentorFacts(userId, [
      { kind: "goal", key: "concurso_alvo", value: "PF 2026", confidence: 0.9 },
      { kind: "constraint", key: "rotina", value: "trabalha até as 18h" },
    ]);

    const before = factsToPromptLines(
      await storage.listMentorFacts(userId),
      12,
    );
    expect(before.join("\n")).toContain("trabalha até as 18h");

    const target = (await storage.listMentorFacts(userId)).find(
      (fact) => fact.key === "rotina",
    )!;
    expect(await storage.deleteMentorFact(userId, target.id)).toBe(true);

    const after = await storage.listMentorFacts(userId);
    expect(after.some((fact) => fact.key === "rotina")).toBe(false);
    expect(factsToPromptLines(after, 12).join("\n")).not.toContain(
      "trabalha até as 18h",
    );
    // Apagar fato de outro aluno não apaga o meu.
    expect(await storage.deleteMentorFact(userId + 99, target.id)).toBe(false);
  });

  it("agenda aponta para mensagem gravada e turno audita o silêncio", async () => {
    const userId = await seed();
    const thread = await storage.getOrCreateMentorThread(userId);
    const message = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "Você errou 3 de 5 em Atos administrativos.",
      kind: "padrao_de_erro",
    });

    const [agenda] = await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(Date.now() + 60_000).toISOString(),
        messageId: message.id,
        title: "Mentor SOE",
        body: message.content,
      },
    ]);
    expect(agenda.messageId).toBe(message.id);
    expect(agenda.state).toBe("pending");

    expect(
      await storage.updateMentorAgendaState(userId, agenda.id, "delivered"),
    ).toBe(true);
    const delivered = await storage.listMentorAgenda(userId, {
      state: "delivered",
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0].deliveredAt).toBeTruthy();

    const turn = await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "abc123",
      skipReason: "sem_novidade",
      delivered: false,
    });
    expect(turn.skipReason).toBe("sem_novidade");

    const day = "2026-07-02";
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "abc123",
      delivered: true,
      at: `${day}T15:00:00.000Z`,
    });
    const doDia = await storage.getMentorTurnsForLocalDay(userId, day);
    expect(doDia.length).toBeGreaterThanOrEqual(1);
    expect(doDia.every((t) => t.kind === "proactive")).toBe(true);
  });
});

describe("mentor storage: export/import", () => {
  it("leva thread, mensagem e fato com ids remapeados e sem órfão", async () => {
    const userId = await seed();
    const thread = await storage.getOrCreateMentorThread(userId);
    const message = await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "assistant",
      content: "São 4 revisões hoje, comece por Atos administrativos.",
      recadoId: 9100,
      notificationId: 9100,
    });
    await storage.appendMentorMessage(userId, {
      threadId: thread.id,
      role: "user",
      content: "feito",
    });
    await storage.upsertMentorFacts(userId, [
      { kind: "goal", key: "concurso_alvo", value: "PRF" },
    ]);
    await storage.scheduleMentorAgenda(userId, [
      {
        at: new Date(Date.now() + 3_600_000).toISOString(),
        messageId: message.id,
        body: message.content,
      },
    ]);
    await storage.recordMentorTurn(userId, {
      kind: "proactive",
      contextHash: "hash-1",
      delivered: true,
      messageId: message.id,
    });

    const exported = await storage.exportDatabaseForUser(userId);
    const payload = JSON.parse(exported);
    expect(payload.mentorThread).toHaveLength(1);
    expect(payload.mentorMessage).toHaveLength(2);
    expect(payload.mentorFact).toHaveLength(1);
    expect(payload.mentorAgenda).toHaveLength(1);
    expect(payload.mentorTurn).toHaveLength(1);

    // Outra máquina: base nova, usuário novo, mesmo JSON.
    const otherDir = makeDir();
    storage.setDataDir(otherDir);
    storage.resetCache();
    try {
      await storage.upsertUser({ openId: "outro-aluno", name: "Outro" });
      const other = (await storage.getUserByOpenId("outro-aluno"))!;
      await storage.importDatabaseForUser(exported, other.id);

      const threads = await storage.getOrCreateMentorThread(other.id);
      const messages = await storage.listMentorMessages(
        other.id,
        threads.id,
        40,
      );
      expect(messages).toHaveLength(2);
      const facts = await storage.listMentorFacts(other.id);
      expect(facts.map((f) => f.value)).toContain("PRF");
      const agenda = await storage.listMentorAgenda(other.id);
      expect(agenda).toHaveLength(1);
      // Sem órfão: a agenda aponta para uma mensagem que existe.
      expect(messages.some((m) => m.id === agenda[0].messageId)).toBe(true);
      const turns = await storage.getMentorTurnsForLocalDay(
        other.id,
        localDayISO(),
      );
      expect(turns.some((t) => t.messageId === messages[0].id)).toBe(true);
    } finally {
      storage.setDataDir(dir);
      storage.resetCache();
      if (fs.existsSync(otherDir))
        fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });
});
