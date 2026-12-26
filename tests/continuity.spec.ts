import { expect, test } from "@playwright/test";

test("Corrige uma tentativa e desfaz a correção no histórico", async ({
  page,
  request,
}) => {
  const id = "base-edicao-" + Date.now();
  const write = await request.post("/api/trpc/study.recordAttempt", {
    data: {
      json: {
        attemptId: id,
        topicId: null,
        answered: true,
        correct: true,
        source: "base",
        confidence: null,
        questionId: "base:" + id,
      },
    },
  });
  expect(write.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history?no-splash");
  await page.getByText("Tentativas de questões", { exact: true }).click();
  const row = page
    .getByText("#" + id, { exact: false })
    .locator("xpath=ancestor::li");
  await expect(row.getByText(/Acerto/)).toBeVisible();
  await row.getByRole("button", { name: "Editar tentativa" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar tentativa" });
  await dialog
    .getByRole("combobox", { name: "Resultado" })
    .selectOption("wrong");
  await dialog.getByRole("button", { name: "Salvar correção" }).click();
  await expect(row.getByText(/Erro/)).toBeVisible();
  await expect(row.getByText(/Editada/)).toBeVisible();
  await row.getByRole("button", { name: "Editar tentativa" }).click();
  await dialog.getByRole("button", { name: "Desfazer correção" }).click();
  await expect(row.getByText(/Acerto/)).toBeVisible();
});

test("A prévia de um backup pode ser cancelada sem alterar os dados", async ({
  page,
  request,
}) => {
  const snapshot = {
    users: [{ id: 1, settings: {} }],
    disciplines: [{ id: 42, userId: 1, name: "Importação sintética" }],
    topics: [],
    revisions: [],
    counters: {},
  };
  await page.goto("/sync?no-splash");
  await page.locator("input[type=file]").setInputFiles({
    name: "validacao-sintetica.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(snapshot)),
  });
  const preview = page.getByRole("dialog", { name: "Prévia da mescla" });
  await expect(
    preview.getByRole("row", { name: "Disciplinas 1 0 0" }),
  ).toBeVisible();
  await preview.getByRole("button", { name: "Cancelar" }).click();
  await expect(preview).toBeHidden();
  const list = await request.get("/api/trpc/discipline.list");
  expect(JSON.stringify(await list.json())).not.toContain(
    "Importação sintética",
  );
});

test("Ajusta o vínculo do edital e usa o recorte nas quotas do simulado", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const row = {
    id: "regra-personalizada",
    discipline: "TI",
    topic: "Tema personalizado do edital",
    completed: false,
    incidencia: 1,
  };
  const prepared = await request.post("/api/trpc/auth.updateSettings", {
    data: { json: { editalRows: [row] } },
  });
  expect(prepared.ok()).toBe(true);
  try {
    await page.goto("/edital?no-splash");
    await page
      .getByText("Questões da Base SOE por tema", { exact: true })
      .click();
    const item = page
      .getByText(row.topic, { exact: true })
      .locator("xpath=ancestor::li");
    await item
      .getByRole("button", { name: "Ajustar vínculo" })
      .click({ timeout: 60000 });
    await item
      .getByRole("combobox", { name: "Tema para " + row.topic })
      .selectOption("ti/redes");
    await item.getByRole("button", { name: "Salvar vínculo" }).click();
    await expect(
      item.getByRole("link", { name: "Treinar " + row.topic }),
    ).toBeVisible();
    await page.goto("/questoes?no-splash");
    await page.getByRole("tab", { name: "Simulado" }).click({ timeout: 60000 });
    await page.getByText("Montar pelo concurso ativo", { exact: true }).click();
    await page
      .getByRole("spinbutton", { name: "Total de questões", exact: true })
      .fill("3");
    await page
      .getByRole("button", { name: "Conferir disponibilidade" })
      .click();
    await expect(
      page.getByRole("row", { name: /TI · redes 3 [1-9]/i }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Usar estas quotas" }).click();
    await expect(
      page.getByRole("button", { name: "Montar simulado (3 questões)" }),
    ).toBeEnabled();
    await page
      .getByRole("button", { name: "Montar simulado (3 questões)" })
      .click();
    const firstAnswer = page.waitForResponse(
      (response) =>
        response.url().includes("study.updateContinuity") && response.ok(),
    );
    await page.getByRole("radio").nth(0).click();
    await firstAnswer;
    const secondAnswer = page.waitForResponse(
      (response) =>
        response.url().includes("study.updateContinuity") && response.ok(),
    );
    const replacement = page.getByRole("radio").nth(1);
    await replacement.click();
    await secondAnswer;
    await expect(replacement).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByRole("region", { name: "Rascunho sincronizado" }),
    ).toHaveCount(0);
  } finally {
    await request.post("/api/trpc/auth.updateSettings", {
      data: { json: { editalRows: [] } },
    });
  }
});
