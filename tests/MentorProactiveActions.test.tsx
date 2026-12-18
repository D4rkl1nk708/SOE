import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { MentorProactiveActions } from "@/components/mentor/MentorProactiveActions";

const proactive = {
  intent: "revisao_vencida",
  fingerprint: "revisao_vencida|direito|4|2",
  actionRoute: "/revisions?topicId=4",
  actionLabel: "Abrir revisões",
};

describe("MentorProactiveActions", () => {
  test("botão de ação navega para a rota e polegares reagem, alvos de 44px", () => {
    const onNavigate = vi.fn();
    const onReact = vi.fn();
    render(
      <MentorProactiveActions
        proactive={proactive}
        onNavigate={onNavigate}
        onReact={onReact}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button.className).toMatch(/h-11/);

    fireEvent.click(screen.getByRole("button", { name: "Abrir revisões" }));
    expect(onNavigate).toHaveBeenCalledWith("/revisions?topicId=4");

    fireEvent.click(
      screen.getByRole("button", { name: "Gostei deste recado" }),
    );
    expect(onReact).toHaveBeenCalledWith("👍");
    fireEvent.click(
      screen.getByRole("button", { name: "Não gostei deste recado" }),
    );
    expect(onReact).toHaveBeenCalledWith("👎");
  });

  test("polegar já marcado aparece pressionado e tocar remove a reação", () => {
    const onReact = vi.fn();
    render(
      <MentorProactiveActions
        proactive={proactive}
        userEmoji="👎"
        onNavigate={vi.fn()}
        onReact={onReact}
      />,
    );

    const down = screen.getByRole("button", { name: /Remover reação/ });
    expect(down.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(down);
    expect(onReact).toHaveBeenCalledWith(null);
  });

  test("rota inválida não vira botão, mas os polegares ficam", () => {
    render(
      <MentorProactiveActions
        proactive={{
          ...proactive,
          actionRoute: "https://evil.example/revisions",
        }}
        onNavigate={vi.fn()}
        onReact={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Abrir revisões" })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});
