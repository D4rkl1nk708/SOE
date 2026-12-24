/** @vitest-environment node */
/**
 * Ressalva do verificador (A9 no servidor): a entrega do ciclo gravava
 * `format: "relatorio"` fixo, então a memória de resposta aprendia que
 * toda entrega foi relatório. Agora a forma gravada é a da etapa 2 da
 * decisão (decisionAudit), no mesmo mapeamento do espelho local.
 * Tudo sintético, storage temporário, zero rede/IA real.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import {
  mentorOpportunityFormatForDeliveryForm,
  runMentorProactiveCycle,
} from "../server/mentorProactive";
import { addLocalDays, localDayISO } from "@shared/localDay";

let dir = "";
let userId = 0;

function atNoon(): number {
  const [year, month, day] = localDayISO().split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-ligar-ressalvas-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await storage.upsertUser({ openId: "aluno-ressalvas", name: "Aluno Sintético" });
  userId = (await storage.getUserByOpenId("aluno-ressalvas"))!.id;
});

afterEach(() => {
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("forma real da entrega gravada no servidor (A9)", () => {
  it("mapeamento forma da etapa 2 → format do registro", () => {
    expect(mentorOpportunityFormatForDeliveryForm("pergunta_curta")).toBe(
      "conversa",
    );
    expect(mentorOpportunityFormatForDeliveryForm("explicacao")).toBe(
      "conversa",
    );
    expect(mentorOpportunityFormatForDeliveryForm("status")).toBe(
      "relatorio",
    );
    expect(mentorOpportunityFormatForDeliveryForm("lote_viavel")).toBe(
      "relatorio",
    );
    expect(mentorOpportunityFormatForDeliveryForm("chamada")).toBe(
      "relatorio",
    );
    // Sem forma conhecida, relatório é o padrão declarado — nunca inventa.
    expect(mentorOpportunityFormatForDeliveryForm(null)).toBe("relatorio");
    expect(mentorOpportunityFormatForDeliveryForm(undefined)).toBe(
      "relatorio",
    );
  });

  it("ciclo real grava a forma da auditoria, não 'relatorio' fixo", async () => {
    const today = localDayISO();
    // "Menos disso" nos três tipos: preferência explícita reformata a
    // entrega para pergunta curta (sem calar) — forma real = conversa.
    await storage.updateUserSettings(userId, {
      mentorOpportunityDelivery: true,
      mentorIntentControls: {
        revisao_vencendo: { mode: "menos", updatedAt: atNoon() },
        erro_recorrente: { mode: "menos", updatedAt: atNoon() },
        janela_ociosa: { mode: "menos", updatedAt: atNoon() },
      },
    } as any);
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name: "Português",
      color: "#111111",
      weight: 1,
    });
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: "Crase",
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: 4,
      errorCount: 8,
    });
    await storage.createRevisions([
      {
        userId,
        topicId,
        revisionNumber: 1,
        scheduledDate: addLocalDays(today, -1),
        type: "revision",
      } as any,
    ]);
    for (let index = 0; index < 7; index += 1) {
      await storage.saveQuestionError({
        userId,
        topicId,
        disciplineId,
        statement: `Questão sintética ${index + 1}`,
        alternatives: [
          { letter: "A", text: "a" },
          { letter: "B", text: "à" },
        ],
        correctAnswer: "B",
      } as any);
    }

    const result = await runMentorProactiveCycle(userId, {
      policyData: {},
      now: atNoon(),
      origem: "abertura",
    });
    expect(result.delivered).toBeGreaterThan(0);
    expect(result.decisionAudit).toBeTruthy();

    const history = await storage.listMentorOpportunities(userId, {
      limit: 500,
    });
    const delivered = history.filter((row) => row.offeredAt != null);
    expect(delivered.length).toBe(result.delivered);
    for (const row of delivered) {
      const auditChoice = result.decisionAudit!.choices.find(
        (choice) => choice.candidateKey === (row.candidateKey ?? row.key),
      );
      expect(auditChoice, row.key).toBeTruthy();
      // O registro que o A9 lê depois carrega a forma decidida.
      expect(row.format).toBe(
        mentorOpportunityFormatForDeliveryForm(auditChoice!.delivery.form),
      );
    }
    // Com a preferência ativa, a forma real é pergunta curta → conversa.
    // Antes da correção isto era "relatorio" em toda entrega.
    expect(
      result.decisionAudit!.choices.some(
        (choice) => choice.delivery.form === "pergunta_curta",
      ),
    ).toBe(true);
    expect(delivered.some((row) => row.format === "conversa")).toBe(true);
  });
});
