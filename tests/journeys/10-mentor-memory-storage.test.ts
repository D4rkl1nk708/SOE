/** @vitest-environment node */
/**
 * Jornada 10 (6.10.0): memória durável no motor SQLite, no fuso do aluno.
 *
 * Prova que thread, mensagem e fato ficam no banco (não em localStorage),
 * sobrevivem a fechar/abrir o app (handle fechado e reaberto) e viajam no
 * export/import com ids remapeados e vínculo preservado.
 */
import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { bootstrapJourney, JOURNEY_USER_ID } from "./setup";

describe("jornada: memória do mentor no SQLite", () => {
  it("sobrevive a reabrir o app e ao export/import", async () => {
    const jour = await bootstrapJourney("2026-07-02");
    const storage = jour.storage;

    try {
      const thread = await storage.getOrCreateMentorThread(JOURNEY_USER_ID);
      const recado = await storage.appendMentorMessage(JOURNEY_USER_ID, {
        threadId: thread.id,
        role: "assistant",
        content: "São 4 revisões hoje. Comece por Atos administrativos, 58%.",
        recadoId: 5501,
        notificationId: 5501,
        kind: "briefing",
        citations: [
          { field: "weakDisciplines[0]", label: "Acerto baixo", value: "58%" },
        ],
      });
      await storage.upsertMentorFacts(JOURNEY_USER_ID, [
        {
          kind: "goal",
          key: "concurso_alvo",
          value: "PF 2026",
          confidence: 0.9,
          source: "chat",
        },
      ]);
      await storage.scheduleMentorAgenda(JOURNEY_USER_ID, [
        {
          at: "2026-07-02T03:00:00.000Z",
          messageId: recado.id,
          body: recado.content,
        },
      ]);

      // Fecha o banco e abre de novo: é o que acontece ao matar o app.
      storage.closeDatabase();
      storage.resetCache();

      const reopenedThread =
        await storage.getOrCreateMentorThread(JOURNEY_USER_ID);
      expect(reopenedThread.id).toBe(thread.id);
      const messages = await storage.listMentorMessages(
        JOURNEY_USER_ID,
        reopenedThread.id,
        20,
      );
      expect(messages).toHaveLength(1);
      expect(messages[0].citations?.[0].value).toBe("58%");
      const facts = await storage.listMentorFacts(JOURNEY_USER_ID);
      expect(facts.map((fact) => fact.value)).toContain("PF 2026");

      // Export/import em base nova.
      const exported = await storage.exportDatabaseForUser(JOURNEY_USER_ID);
      const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-journey-b-"));
      storage.closeDatabase();
      storage.setDataDir(otherDir);
      storage.resetCache();
      try {
        await storage.upsertUser({ openId: "outro-aluno", name: "Outro" });
        const other = (await storage.getUserByOpenId("outro-aluno"))!;
        await storage.importDatabaseForUser(exported, other.id);

        const otherThread = await storage.getOrCreateMentorThread(other.id);
        const otherMessages = await storage.listMentorMessages(
          other.id,
          otherThread.id,
          20,
        );
        expect(otherMessages).toHaveLength(1);
        const otherAgenda = await storage.listMentorAgenda(other.id);
        expect(otherAgenda).toHaveLength(1);
        expect(otherMessages[0].id).toBe(otherAgenda[0].messageId);
        const otherFacts = await storage.listMentorFacts(other.id);
        expect(otherFacts.map((fact) => fact.value)).toContain("PF 2026");
      } finally {
        storage.closeDatabase();
        try {
          fs.rmSync(otherDir, { recursive: true, force: true });
        } catch {
          /* Windows pode manter o handle: o SO limpa o temp */
        }
      }
    } finally {
      jour.cleanup();
    }
  });
});
