/** @vitest-environment node */
/**
 * O card abre a sessão pelo `route` da ação. Aqui fica a prova de fonte de que
 * a rota existe, aponta para a tela de questões e leva o `topicId` até a
 * seleção inicial. A montagem real da tela é medida pelo QA no navegador.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const app = readFileSync(path.join(root, "client/src/App.tsx"), "utf8");
const session = readFileSync(
  path.join(root, "client/src/pages/QuestionSession.tsx"),
  "utf8",
);
const tab = readFileSync(
  path.join(root, "client/src/pages/MentorTab.tsx"),
  "utf8",
);

describe("rota da ação de questões", () => {
  it("o card navega pelo route e a rota monta a tela de questões", () => {
    expect(tab).toContain('if (reaction === "start" && opportunity.route)');
    expect(tab).toContain("navigate(opportunity.route)");
    expect(app).toContain('<Route path="/question-session"');
    expect(app).toContain("component={QuestionSession}");
  });

  it("a tela lê topicId da URL e usa como seleção inicial", () => {
    expect(session).toContain('urlParams.get("topicId")');
    expect(session).toContain("prefillTopicId");
    expect(session).toContain("useState<number | null>(\n    prefillTopicId");
    // Sem disciplina, o select de tema fica desabilitado e o INICIAR travado.
    expect(session).toContain("urlTopicId != null && prefillDiscId == null");
    expect(session).toContain("setSelectedDisc(found.disciplineId)");
  });
});
