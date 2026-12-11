import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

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
    expect(screen).toContain("md:h-[calc(100dvh-145px)]");
    expect(screen).toContain("md:-mb-6");
    expect(tab).toContain(
      'className="relative flex min-w-0 flex-1 flex-col overflow-hidden"',
    );
    expect(tab).toContain("xl:flex");
    expect(tab).toContain("overflow-y-auto");
  });

  test("janela baixa esconde o título e usa a altura toda", () => {
    expect(css).toContain("@media (min-width: 768px) and (max-height: 699px)");
    expect(css).toContain("@media (min-width: 768px) and (max-height: 639px)");
    expect(css).toContain("height: calc(100dvh - 57px)");
    expect(css).toContain("padding-top: 6px");
    expect(tab).toContain("mentor-page-head");
    expect(tab).toContain("mentor-composer");
    expect(tab).toContain(
      "flex h-[calc(100vh-8.5rem)] md:h-[calc(100vh-4rem)]",
    );
  });
});
