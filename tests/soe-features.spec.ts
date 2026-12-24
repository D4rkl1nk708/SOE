import { test, expect } from "@playwright/test";

test.describe("SOE Core Features", () => {
  test.beforeEach(async ({ page }) => {
    // Acessa a página inicial com no-splash para agilizar os testes
    await page.goto("/?no-splash");
    await page.waitForLoadState("domcontentloaded");
  });

  test("Deve acessar o Perfil e abrir a aba do Sentinela", async ({ page }) => {
    await page.goto("/profile?no-splash#dou");
    await expect(
      page.getByRole("heading", {
        name: /Monitoramento DOU|Configuração de Busca/i,
      }),
    ).toBeVisible();
  });

  test("Deve acessar as Anotações", async ({ page }) => {
    await page.goto("/notes?no-splash");
    await expect(
      page.getByRole("heading", { name: /Anotações|Notas/i }).first(),
    ).toBeVisible();
  });

  test("Deve acessar o Analytics", async ({ page }) => {
    await page.goto("/statistics?no-splash#analytics");
    await expect(
      page
        .getByRole("heading", { name: "Análise IA" })
        .or(
          page.getByText("Dados insuficientes para análise", { exact: true }),
        ),
    ).toBeVisible();
  });

  test("Link antigo do Simulado redireciona para a aba Questões", async ({
    page,
  }) => {
    // D7 (6.13.0): o simulado de autorrelato virou legado rotulado e
    // /simulado redireciona para a aba Questões (base própria).
    await page.goto("/simulado?no-splash");
    await expect(page).toHaveURL(/\/questoes/);
    await expect(
      page.getByRole("heading", { name: /^Questões$/i }).first(),
    ).toBeVisible();
    await expect(
      page.getByText(/Base SOE de questões oficiais|Base própria/i).first(),
    ).toBeVisible();
  });

  test("Simulado legado continua acessível e rotulado", async ({ page }) => {
    await page.goto("/simulado?no-splash&legado=1");
    await expect(page.getByText(/é legado/i)).toBeVisible();
    await expect(page.getByText(/Simulado Cronometrado/i)).toBeVisible();
  });
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Resolve e retoma um treino em ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto("/questoes?no-splash&n=7");
    await expect(
      page.getByLabel("Quantidade de questões no treino"),
    ).toHaveValue("7", { timeout: 60_000 });
    await page.getByRole("button", { name: "Iniciar treino" }).click();
    const progress = page.getByRole("progressbar", {
      name: "Progresso da sessão",
    });
    await expect(progress).toHaveAttribute("value", "1");
    const choices = page.getByRole("radio");
    await choices.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(choices.nth(1)).toBeChecked();
    await expect(progress).toHaveAttribute("value", "1");
    await page.getByRole("button", { name: "Confirmar resposta" }).click();
    await page.getByRole("button", { name: "Próxima questão" }).click();
    await page.getByRole("button", { name: "Pular", exact: true }).click();
    await expect(progress).toHaveAttribute("value", "3");
    if (viewport.width < 1024) {
      await page.getByRole("button", { name: /Mapa/ }).click();
    }
    await page.getByRole("button", { name: "Questão 2, Pulada" }).click();
    await page.getByRole("button", { name: "Voltar à lista" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(progress).toHaveAttribute("value", "2");
    await page.getByRole("button", { name: "Anterior", exact: true }).click();
    await expect(page.getByText(/Você acertou|Você errou/)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(viewport.width);
  });
}

test("Ajusta filtros no celular e mostra o recorte antes de treinar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/questoes?no-splash&disciplina=Portugu%C3%AAs");
  const filterButton = page.getByRole("button", { name: /^Filtros/ });
  await filterButton.click({ timeout: 60_000 });
  const panel = page.getByRole("dialog", { name: "Filtrar questões" });
  await expect(panel.getByRole("group", { name: "Disciplina" })).toBeVisible();
  await expect(panel.getByRole("group", { name: "Assunto" })).toBeVisible();
  await panel.getByRole("button", { name: /^CEBRASPE/ }).click();
  await panel.getByText("Mais filtros", { exact: true }).click();
  await panel.getByLabel("Ano de", { exact: true }).fill("2022");
  await panel.getByRole("button", { name: /^Ver [0-9.]+ quest/ }).click();
  await expect(panel).toBeHidden();
  await expect(filterButton).toBeFocused();
  const summary = page.getByRole("region", { name: "Recorte do treino" });
  await expect(
    summary.getByRole("button", { name: "Remover filtro Desde 2022" }),
  ).toBeVisible();
  await summary
    .getByRole("button", { name: "Remover filtro CEBRASPE" })
    .click();
  await expect(
    summary.getByRole("button", { name: "Remover filtro CEBRASPE" }),
  ).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
