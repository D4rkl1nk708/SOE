import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { QueryError, QueryLoading } from "@/components/QueryState";
import { MentorReactionBar } from "@/components/mentor/MentorReactionBar";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("estados de query: carregando/erro nao sao vazio", () => {
  test("loading anuncia carregamento", () => {
    render(<QueryLoading label="Carregando revisões..." />);
    expect(screen.getByRole("status").textContent).toContain(
      "Carregando revisões...",
    );
  });

  test("erro oferece retry e nao fala em vazio", () => {
    const onRetry = vi.fn();
    render(
      <QueryError message="Não foi possível carregar." onRetry={onRetry} />,
    );
    expect(screen.getByRole("alert").textContent).toContain("a busca falhou");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("Hoje, Questões, Calendário e Revisões usam os estados", () => {
    for (const file of [
      "client/src/components/home/HomeV2.tsx",
      "client/src/pages/QuestionSession.tsx",
      "client/src/pages/Calendar.tsx",
      "client/src/pages/Revisions.tsx",
    ]) {
      const source = read(file);
      expect(source, file).toContain("QueryLoading");
      expect(source, file).toContain("QueryError");
      expect(source, file).toContain("refetch");
    }
  });
});

describe("picker de reação", () => {
  test("abre fixo e clampado dentro da viewport, mesmo na borda direita", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 900,
      y: 200,
      left: 900,
      top: 200,
      right: window.innerWidth,
      bottom: 240,
      width: window.innerWidth - 900,
      height: 40,
      toJSON: () => ({}),
    } as DOMRect);
    render(
      <MentorReactionBar align="right" onReact={() => {}}>
        <p>mensagem</p>
      </MentorReactionBar>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reagir a esta mensagem" }),
    );
    const menu = screen.getByRole("menu", { name: "Escolher reação" });
    expect(menu.className).toContain("fixed");
    const left = Number.parseFloat(menu.style.left);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 286).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
  });

  test("gatilho visível sem hover e chip com área de toque", () => {
    const source = read("client/src/components/mentor/MentorReactionBar.tsx");
    expect(source).toContain("[@media(hover:none)]:opacity-70");
    expect(source).toContain("createPortal");
    expect(source).toContain("after:-inset-y-2");
  });
});

describe("estrutura de UI/UX", () => {
  test("zoom liberado no viewport", () => {
    expect(read("client/index.html")).not.toContain("maximum-scale");
  });

  test("Mentor na barra inferior focada e rótulo legível", () => {
    const layout = read("client/src/components/Layout.tsx");
    const primary = layout.slice(
      layout.indexOf("FOCUSED_MOBILE_PRIMARY"),
      layout.indexOf("FOCUSED_MOBILE_SECONDARY"),
    );
    expect(primary).toContain('"/mentor"');
    expect(layout).toContain("text-[11px] leading-none tracking-tight");
    expect(layout).not.toContain(
      "text-[9px] leading-none tracking-tight font-bold",
    );
  });

  test("overlays fullscreen respeitam safe-area", () => {
    expect(read("client/src/index.css")).toContain(".soe-overlay-safe");
    for (const file of [
      "client/src/components/ShareProgress.tsx",
      "client/src/components/learning/SandboxFrame.tsx",
      "client/src/components/question-session/EssaysTab.tsx",
      "client/src/components/question-session/MobileBrowser.tsx",
      "client/src/pages/Lab.tsx",
      "client/src/pages/MinedResolutionPanel.tsx",
      "client/src/pages/Notes.tsx",
      "client/src/pages/SOEAnalytics.tsx",
      "client/src/pages/SimuladoInteligente.tsx",
      "client/src/pages/Sync.tsx",
      "client/src/components/ui/dialog.tsx",
      "client/src/components/ui/sheet.tsx",
      "client/src/components/ui/drawer.tsx",
    ]) {
      expect(read(file), file).toMatch(
        /safe-area-inset|soe-(overlay-safe|safe-y)/,
      );
    }
  });

  test("alvos de toque principais com 44px", () => {
    expect(read("client/src/components/ui/button.tsx")).toContain(
      "max-md:min-h-11",
    );
    expect(read("client/src/components/ui/checkbox.tsx")).toContain(
      "after:-inset-[14px]",
    );
    expect(read("client/src/components/ui/dialog.tsx")).toContain("h-11 w-11");
  });

  test("contraste: âmbar, Perfil claro e bolha/header do Mentor", () => {
    expect(read("client/src/index.css")).toContain("--accent-amber: #b45309");
    const profile = read("client/src/pages/Profile.tsx");
    expect(profile).toContain(
      '${theme === m ? "text-primary" : "text-muted-foreground"}',
    );
    const mentorTab = read("client/src/pages/MentorTab.tsx");
    expect(mentorTab).toContain("[overflow-wrap:anywhere]");
    expect(mentorTab).toContain("min-[1280px]:inline");
  });
});
