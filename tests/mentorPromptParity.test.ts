import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";

/**
 * O prompt do recado está duplicado de propósito: servidor (Express/tRPC) e
 * celular (IndexedDB) não compartilham módulo de execução. Este teste falha se
 * o bloco de histórico, o fallback com formato ou o corpo curto da notificação
 * entrarem em um caminho e ficarem de fora do outro.
 */

const root = path.resolve(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const serverSource = read("server/mentorRouter.ts");
const clientSource = read("client/src/lib/localDb.ts");

describe("mentorPromptParity: servidor e celular falam a mesma língua", () => {
  for (const marker of [
    "mentorHistoryBlock",
    "mentorIntentFallback",
    "mentorNotificationBody",
    "mentorConversaAllowed",
    "mentorFormatInstruction",
    "mentorQuestionsOnDay",
  ]) {
    it(`${marker} aparece nos dois caminhos`, () => {
      expect(serverSource).toContain(marker);
      expect(clientSource).toContain(marker);
    });
  }

  it("os dois ensinam o formato no prompt, inclusive sem intent", () => {
    expect(serverSource).toContain("mentorFormatInstruction(formato");
    expect(clientSource).toContain("mentorFormatInstruction(formato");
    expect(serverSource).toContain("Boolean(intent && historico?.trim())");
    expect(clientSource).toContain("Boolean(intent && historico?.trim())");
    expect(serverSource).toMatch(/formato,\s*\n\s*\}\)/);
    expect(clientSource).toMatch(/formato,\s*\n\s*\}\)/);
  });

  it("os dois passam o bloco de histórico para o prompt", () => {
    expect(serverSource).toContain(
      "const historico = mentorHistoryBlock(threadMessages)",
    );
    expect(clientSource).toContain(
      "const historico = mentorHistoryBlock(recentMessages)",
    );
    expect(serverSource).toMatch(/\n\s*historico,\n/);
    expect(clientSource).toMatch(/\n\s*historico,\n/);
  });

  it("os dois rebaixam a cadência antes do guard", () => {
    expect(serverSource).toContain("mentorConversaAllowed({");
    expect(clientSource).toContain("mentorConversaAllowed({");
    expect(serverSource).toContain('requestedFormato === "conversa"');
    expect(clientSource).toContain('requestedFormato === "conversa"');
    // O dia que conta é o do slot agendado, não o de criação da mensagem.
    expect(serverSource).toContain("now: targetAt");
    expect(clientSource).toContain("now: targetAt");
  });

  it("os dois tentam o fallback do assunto antes do template", () => {
    expect(serverSource).toContain("fallbacks.push({");
    expect(clientSource).toContain("fallbacks.push({");
    expect(serverSource).toContain("fallbacks,");
    expect(clientSource).toContain("fallbacks,");
  });

  it("os dois escondem recado pendente na leitura, vencido ou futuro", () => {
    expect(serverSource).toContain("visibleMentorMessages(");
    expect(clientSource).toContain("localMentorVisibleMessages(");
    for (const source of [serverSource, clientSource]) {
      expect(source).toContain("const pendingIds = new Set<number>();");
      expect(source).toContain(
        "return messages.filter((message) => !pendingIds.has(Number(message.id)));",
      );
      expect(source).not.toContain("return at == null || at <= now;");
    }
  });

  it("os dois guardam corpo curto na agenda e texto inteiro na conversa", () => {
    expect(serverSource).toMatch(
      /const notificationBody = mentorNotificationBody/,
    );
    expect(clientSource).toMatch(
      /const notificationBody = mentorNotificationBody/,
    );
    expect(serverSource).toContain("body: notificationBody");
    expect(clientSource).toContain("body: notificationBody");
  });

  it("os dois transformam a resposta do recado em fato", () => {
    expect(serverSource).toContain("factFromRecadoReply(");
    expect(clientSource).toContain("factFromRecadoReply(");
  });

  it("os dois ensinam e interpretam reações de emoji igual", () => {
    for (const source of [serverSource, clientSource]) {
      // Mesmo bloco de prompt (allowlist e regra do [REACT]) e mesmo
      // parse/strip compartilhado: o bloco nunca vaza para a tela.
      expect(source).toContain("${mentorReactionsPromptBlock()}");
      expect(source).toContain("parseMentorReactBlocks(finalReply)");
      // Histórico leva as reações da mensagem para o Mentor identificar.
      expect(source).toContain("m.reactions");
    }
  });
});
