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
