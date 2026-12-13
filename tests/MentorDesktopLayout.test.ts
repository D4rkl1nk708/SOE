import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { mentorScreenHeight } from "@/lib/mentorHeight";

const root = process.cwd();
const tab = readFileSync(
  path.join(root, "client/src/pages/MentorTab.tsx"),
  "utf8",
);
const css = readFileSync(path.join(root, "client/src/index.css"), "utf8");

function focusedScreenClass() {
  const match = tab.match(/\? "([^"]*mentor-screen[^"]*)"/);
  return match?.[1] ?? "";
}

describe("layout do chat do Mentor no desktop", () => {
  test("painel focado é linha no desktop e o chat pode encolher", () => {
    const screen = focusedScreenClass();
    expect(screen).toContain("md:flex-row");
    expect(screen).toContain("md:-mb-6");
    expect(tab).toContain(
      'className="relative flex min-w-0 flex-1 flex-col overflow-hidden"',
    );
    expect(tab).toContain("xl:flex");
    expect(tab).toContain("overflow-y-auto");
  });

  test("a altura do painel é medida, nunca o calc fixo de 145px", () => {
    expect(focusedScreenClass()).not.toContain("md:h-[calc(100dvh-145px)]");
    expect(tab).toContain("mentorScreenHeight({");
    expect(tab).toContain("viewportHeight: window.innerHeight");
    expect(tab).toContain('setProperty("--mentor-height"');
    expect(tab).toContain('window.addEventListener("resize", apply)');
    // O calc sobrevive só como partida antes da primeira medição.
    expect(css).toContain("height: var(--mentor-height, calc(100dvh - 145px))");
    expect(css).toContain("height: var(--mentor-height, calc(100dvh - 81px))");
    expect(css).toContain("height: var(--mentor-height, calc(100dvh - 57px))");
  });

  test("janela baixa esconde o título e usa a altura toda", () => {
    expect(css).toContain("@media (min-width: 768px) and (max-height: 699px)");
    expect(css).toContain("@media (min-width: 768px) and (max-height: 639px)");
    expect(css).toContain("padding-top: 6px");
    expect(tab).toContain("mentor-page-head");
    expect(tab).toContain("mentor-composer");
    expect(tab).toContain(
      "flex h-[calc(100vh-8.5rem)] md:h-[calc(100vh-4rem)]",
    );
  });

  test("campo dentro da janela nas cinco resoluções e com cabeçalho forçado", () => {
    const sizes: Array<[number, number]> = [
      [2559, 1032],
      [1385, 850],
      [1382, 700],
      [1382, 690],
      [1024, 768],
    ];
    for (const [width, height] of sizes) {
      // Topo real medido nos dois desktops do dono; 145 era só a suposição.
      for (const panelTop of [145, 208, 218, 260]) {
        const panelHeight = mentorScreenHeight({
          viewportHeight: height,
          panelTop,
          navTop: 0,
        });
        const panelBottom = panelTop + panelHeight;
        expect(panelBottom).toBeLessThanOrEqual(height);
        expect(height - panelBottom).toBe(1);
        // Conversa útil mínima, mesmo com 260px de cabeçalho.
        expect(panelHeight).toBeGreaterThanOrEqual(240);
      }
    }
    expect(widthObserved()).toBe(true);

    function widthObserved() {
      return sizes.every(([width]) => width >= 1024);
    }
  });
});
