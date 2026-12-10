import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChangelogModal } from "@/components/ChangelogModal";
import { CHANGELOG_DATA } from "@/constants/changelog";

const latest = CHANGELOG_DATA[0];

beforeEach(() => {
  localStorage.clear();
  // Evita o timer de abertura automática; o teste abre pelo evento da tela.
  localStorage.setItem("soe_last_seen_version", latest.version);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("diálogo de novidades", () => {
  it("tem nome, descrição e devolve o foco ao fechar", async () => {
    const opener = document.createElement("button");
    opener.textContent = "abrir novidades";
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    render(<ChangelogModal />);
    act(() => {
      window.dispatchEvent(new Event("soe-open-changelog"));
    });

    const dialog = await screen.findByRole("dialog");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(labelledBy).toBeTruthy();
    expect(describedBy).toBeTruthy();

    const title = document.getElementById(labelledBy!);
    expect(title?.textContent).toContain(`Versão ${latest.version}`);
    const description = document.getElementById(describedBy!);
    expect(description?.textContent).toContain(`Lançado em ${latest.date}`);

    const closeButton = within(dialog).getByRole("button", {
      name: "Fechar novidades",
    });
    expect(document.activeElement).toBe(closeButton);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Explorar Novidades" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));

    expect(closeButton).toBeTruthy();
    opener.remove();
  });
  it("limita a altura ao viewport e rola o conteúdo por dentro", async () => {
    render(<ChangelogModal />);
    act(() => {
      window.dispatchEvent(new Event("soe-open-changelog"));
    });

    const dialog = await screen.findByRole("dialog");
    expect(dialog.className).toContain("max-h-[99dvh]");
    expect(dialog.className).toContain("overflow-hidden");

    const scroll = dialog.querySelector(".custom-scrollbar");
    expect(scroll).toBeTruthy();
    expect(scroll!.className).toContain("overflow-y-auto");
    expect(scroll!.className).toContain("max-h-[60vh]");

    const closeButton = within(dialog).getByRole("button", {
      name: "Fechar novidades",
    });
    expect(closeButton.className).toContain("z-20");
    const closeHitArea = closeButton.querySelector('span[aria-hidden="true"]');
    expect(closeHitArea).toBeTruthy();
    expect(closeHitArea!.className).toContain("absolute inset-0");
  });
});
