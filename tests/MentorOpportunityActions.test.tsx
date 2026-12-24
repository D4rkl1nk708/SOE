import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, test, expect, vi } from "vitest";
import { MentorOpportunityActions } from "@/components/mentor/MentorOpportunityActions";

const opportunity = {
  id: 1,
  label: "3 revisões de Direito Constitucional",
  route: "/revisions?topicId=4",
};

describe("MentorOpportunityActions", () => {
  test("três ações, todas com alvo de 44 px e a primária nomeada", () => {
    render(
      <MentorOpportunityActions opportunity={opportunity} onReact={vi.fn()} />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button.className).toMatch(/h-11/);

    // O leitor de tela precisa do material, não só de "Começar".
    const primary = screen.getByRole("button", {
      name: /Começar 3 revisões de Direito Constitucional/,
    });
    expect(primary).toBeTruthy();
    expect(primary.className).toMatch(/bg-primary/);
  });

  test("Dispensar avisa uma vez e troca os botões pela linha de estado", () => {
    const onReact = vi.fn();
    render(<MentorOpportunityActions opportunity={opportunity} onReact={onReact} />);

    fireEvent.click(screen.getByRole("button", { name: /Dispensar/ }));

    expect(onReact).toHaveBeenCalledTimes(1);
    expect(onReact).toHaveBeenCalledWith("dismiss");
    // O card não some: vira uma linha, para o histórico não mentir.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toMatch(/Dispensado/);
  });

  test("Depois adia sem abrir nada", () => {
    const onReact = vi.fn();
    render(<MentorOpportunityActions opportunity={opportunity} onReact={onReact} />);

    fireEvent.click(screen.getByRole("button", { name: /Depois/ }));

    expect(onReact).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "1 hora" }));
    expect(onReact).toHaveBeenCalledWith("snooze", 1);
    expect(screen.getByRole("status").textContent).toMatch(/Adiada/);
  });

  test("falha de persistência não confirma a reação e permite tentar de novo", async () => {
    const onReact = vi.fn().mockResolvedValue(false);
    render(<MentorOpportunityActions opportunity={opportunity} onReact={onReact} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Começar/ })); });
    expect(onReact).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Começar/ })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("aguarda confirmação e bloqueia clique duplo", async () => {
    let finish!: (value: boolean) => void;
    const onReact = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<MentorOpportunityActions opportunity={opportunity} onReact={onReact} />);
    const button = screen.getByRole("button", { name: /Começar/ });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onReact).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      finish(true);
    });
    expect(screen.getByRole("status").textContent).toMatch(/Ação aceita/);
  });

  test("item que já veio decidido do storage não mostra botões", () => {
    render(
      <MentorOpportunityActions
        opportunity={{ ...opportunity, state: "dismissed" }}
        onReact={vi.fn()}
      />,
    );

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toMatch(/Dispensado/);
  });
});
