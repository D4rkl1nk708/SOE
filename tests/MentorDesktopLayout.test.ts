import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const root = process.cwd();
const tab = readFileSync(
  path.join(root, "client/src/pages/MentorTab.tsx"),
  "utf8",
);
const layout = readFileSync(
  path.join(root, "client/src/components/Layout.tsx"),
  "utf8",
);
const css = readFileSync(path.join(root, "client/src/index.css"), "utf8");
const reactionBar = readFileSync(
  path.join(root, "client/src/components/mentor/MentorReactionBar.tsx"),
  "utf8",
);

/*
 * Intenções do layout novo, não fotografia de classes: tela cheia na área de
 * conteúdo, trilho de conversas em tela larga, memória em drawer, coluna de
 * leitura centrada, assistente sem bolha e altura por cadeia flex (sem
 * medição em JS nem calc de cabeçalho).
 */
describe("layout do chat do Mentor", () => {
  test("sem título de página duplicado nem painel com largura travada", () => {
    expect(tab).not.toContain("mentor-page-head");
    expect(tab).not.toContain("max-w-[1160px]");
    expect(tab).not.toContain("-mx-3");
    expect(tab).toContain("mentor-screen flex h-full min-h-0 w-full");
  });

  test("altura vem da cadeia flex da rota, não de medição em JS", () => {
    expect(tab).not.toContain("mentorScreenHeight");
    expect(tab).not.toContain("--mentor-height");
    expect(css).not.toContain("--mentor-height");
    expect(css).not.toContain("100dvh - 145px");
    // Só a rota do Mentor fecha a cadeia; as outras mantêm rolagem e respiro.
    expect(layout).toContain("isMentorRoute");
    expect(layout).toContain('"h-full min-h-0 w-full"');
    expect(layout).toContain("overflow-y-auto");
    // Teclado do Android: visualViewport, não altura de painel medida.
    expect(tab).toContain("visualViewport");
    expect(tab).toContain("--mentor-keyboard-offset");
  });

  test("trilho de conversas à esquerda em tela larga, modal abaixo disso", () => {
    expect(tab).toContain("w-[260px]");
    expect(tab).toContain("min-[1280px]:flex");
    expect(tab).toContain('aria-label="Suas conversas"');
    // Painel direito fixo antigo não existe mais.
    expect(tab).not.toContain("w-72 shrink-0 flex-col gap-4");
  });

  test("memória vira drawer togglável, fechado por padrão", () => {
    expect(tab).toContain(
      "const [memoryOpen, setMemoryOpen] = useState(false)",
    );
    expect(tab).toContain('aria-label="O que eu lembro de você"');
    expect(tab).toContain("w-[min(92vw,380px)]");
    expect(tab).toContain("MentorMemoryList");
  });

  test("coluna de leitura centrada e bolhas estilo mensageiro moderno", () => {
    expect(tab).toContain("max-w-[50rem]");
    // Usuário em bolha arredondada à direita, sem avatar.
    expect(tab).toContain("max-w-[88%] md:max-w-[75%]");
    expect(tab).toContain("rounded-3xl rounded-br-lg");
    // Assistente sem bolha: texto direto com avatar só no início do bloco.
    expect(tab).toContain("sameAuthor ? (");
    expect(tab).not.toContain(
      "rounded-tl-md border border-border bg-secondary",
    );
    // Fontes como linha discreta, não caixa.
    expect(tab).toContain("Fontes:");
  });

  test("compositor flutuante arredondado, sem dica permanente", () => {
    expect(tab).toContain("rounded-3xl border border-border bg-card");
    expect(tab).toContain("rounded-full bg-primary");
    expect(tab).not.toContain("Enter envia · Shift + Enter quebra linha");
    expect(tab).not.toContain("Toque na seta para enviar");
  });

  test("cabeçalho enxuto no celular com menu de opções", () => {
    expect(tab).toContain('aria-label="Mais opções do Mentor"');
    expect(tab).toContain("MoreVertical");
    expect(tab).toContain('role="menu"');
  });

  test("reações: picker por hover/toque longo, chip e alvos de 44px", () => {
    expect(tab).toContain("MentorReactionBar");
    expect(tab).toContain("messageReact");
    expect(tab).toContain("reactions:");
    expect(reactionBar).toContain("MENTOR_REACTION_EMOJIS");
    expect(reactionBar).toContain("group-hover/reaction:opacity-100");
    expect(reactionBar).toContain("450");
    expect(reactionBar).toContain("h-11 w-11");
    expect(reactionBar).toContain("Sua reação:");
    expect(reactionBar).toContain("Reação do Mentor:");
  });

  /*
   * Regressão visual observada em captura de tela (Android): o composer ficava cortado
   * atrás da barra inferior, só a borda superior aparecia. Causa: barra
   * fixed com safe-area-inset-bottom somado, mas o conteúdo reservava só
   * pb-16 (64px) — com safe-area > 0 a barra passava da reserva.
   */
  test("mobile: barra inferior no fluxo, sem reserva fixa que o safe-area fura", () => {
    // Barra no fluxo flex: reserva a própria altura, safe-area inclusa.
    expect(layout).toContain('className="md:hidden relative z-50 shrink-0"');
    expect(layout).not.toContain("fixed bottom-0 left-0 right-0 z-50");
    expect(layout).not.toContain("pb-16");
    expect(layout).toContain("env(safe-area-inset-bottom, 0px)");
    // Altura dinâmica do shell, não 100vh fixo.
    expect(layout).toContain("soe-app-shell");
    expect(layout).not.toContain("flex h-screen");
    expect(css).toContain(".soe-app-shell");
    expect(css).toContain("height: 100dvh");
  });

  test("mobile: /mentor sem cabeçalho global duplicado, composer inteiro acima da barra", () => {
    // Só o cabeçalho enxuto do chat no mobile; desktop mantém a top bar.
    expect(layout).toContain('navMode === "focused" && !isMentorRoute');
    expect(layout).toContain('navMode !== "focused" && !isMentorRoute');
    expect(tab).toContain("min-h-[52px]");
    expect(tab).toContain("env(safe-area-inset-top, 0px)");
    // Composer flutuante com margem própria, placeholder e enviar visíveis.
    expect(tab).toContain("mentor-composer");
    expect(tab).toContain("px-3 pb-3 pt-3");
    expect(tab).toContain('placeholder="Pergunte ao mentor…"');
    expect(tab).toContain("placeholder:text-muted-foreground");
    expect(tab).toContain("min-h-[48px]");
    expect(tab).toContain('aria-label="Enviar mensagem"');
    expect(tab).toContain("h-12 w-12");
  });

  test("mobile: teclado sobe o composer até a borda do visualViewport", () => {
    // Offset contra a borda real da tela (acima da barra inferior), não
    // contra innerHeight: sem vão da barra e sem dobrar quando o WebView
    // já encolheu o layout.
    expect(tab).toContain("getBoundingClientRect().bottom");
    expect(tab).toContain("viewport.offsetTop + viewport.height");
    expect(tab).not.toContain("window.innerHeight - viewport.height");
  });

  test("mantém separadores de dia, ir para o fim e deep link", () => {
    expect(tab).toContain('role="separator"');
    expect(tab).toContain("Ir para o fim");
    expect(tab).toContain("readFocusedMessageId");
    expect(tab).toContain("mentor-prose");
  });
});
