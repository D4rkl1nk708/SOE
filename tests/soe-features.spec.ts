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
    test.setTimeout(90000);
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
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes("study.recordAttempt") && response.ok(),
    );
    await page.getByRole("button", { name: "Confirmar resposta" }).click();
    await expect(page.getByText("Resposta salva no histórico")).toBeVisible();
    const receipt = await (await saved).json();
    const questionId = (receipt[0] ?? receipt).result.data.json.questionId;
    const states = await page.request.get(
      "/api/trpc/study.listQuestionReviewDue?input=" +
        encodeURIComponent(
          JSON.stringify({ json: { nowIso: "2099-01-01T00:00:00.000Z" } }),
        ),
    );
    expect(
      (await states.json()).result.data.json.some(
        (state: { questionId: string }) => state.questionId === questionId,
      ),
    ).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("soe-base-review-pending-v1")),
      )
      .toBeNull();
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
    await expect(page.getByText("Resposta salva no histórico")).toBeVisible();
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
  const search = panel.getByRole("searchbox", {
    name: "Buscar disciplina ou tema",
  });
  await search.fill("interpretacao");
  await panel.getByLabel("Português · Interpretação").check();
  await expect(panel.getByLabel("Inglês · Interpretação")).not.toBeChecked();
  await search.fill("vocabulario");
  await panel.getByLabel("Inglês · Vocabulário").check();
  await search.clear();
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
    .getByRole("button", { name: "Remover filtro Inglês · Vocabulário" })
    .click();
  await expect(page.getByLabel("Tema do treino")).toHaveValue("interpretação");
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

test("Favorito e caderno por tema sobrevivem à recarga", async ({ page }) => {
  await page.goto("/questoes?no-splash&disciplina=TI");
  await page
    .getByLabel("Tema do treino")
    .selectOption("redes", { timeout: 60000 });
  const name = "Redes " + Date.now();
  await page.getByLabel("Salvar filtro atual como caderno próprio").fill(name);
  await page.getByRole("button", { name: "Salvar caderno" }).click();
  const remove = page.getByRole("button", { name: "Excluir caderno " + name });
  await expect(remove).toBeVisible();
  await page.getByRole("button", { name: "Iniciar treino" }).click();
  const add = page.getByRole("button", {
    name: "Favoritar questão",
    exact: true,
  });
  const undo = page.getByRole("button", {
    name: "Desfavoritar questão",
    exact: true,
  });
  await expect(add.or(undo)).toBeVisible();
  const alreadyFavorite = await undo.isVisible();
  const mutation = page.waitForResponse(
    (response) =>
      response.url().includes("study.toggleQuestionBookmark") && response.ok(),
  );
  await (alreadyFavorite ? undo : add).click();
  await mutation;
  await page.reload();
  await expect(remove).toBeVisible();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(alreadyFavorite ? add : undo).toBeVisible();
  await (alreadyFavorite ? add : undo).click();
  await page.getByRole("button", { name: "Voltar à lista" }).click();
  await remove.click();
  await page.getByRole("button", { name: "Excluir", exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test("Modo local Android mantém uma tentativa, revisão e favorito sem servidor", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.assign(window, { CapacitorCustomPlatform: { name: "android" } });
  });
  const rpc: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/trpc/")) rpc.push(r.url());
  });
  const failures: string[] = [];
  page.on("console", (msg) => {
    if (msg.text().includes("ConstraintError")) failures.push(msg.text());
  });
  await page.goto("/questoes?no-splash&disciplina=TI&assunto=redes");
  await page
    .getByRole("button", { name: "Iniciar treino" })
    .click({ timeout: 60000 });
  await page
    .getByRole("button", { name: "Favoritar questão", exact: true })
    .click();
  await page.getByRole("radio").first().click();
  await page.getByRole("button", { name: "Confirmar resposta" }).click();
  await expect(page.getByText("Resposta salva no histórico")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("soe-base-review-pending-v1")),
    )
    .toBeNull();
  await page.reload();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(page.getByText("Tentativas anteriores (1)")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Desfavoritar questão" }),
  ).toBeVisible();
  await page.goto("/sessions?no-splash");
  await expect(page.getByText("Base SOE · Treino · TI").first()).toBeVisible();
  await page.goto("/?no-splash");
  await expect(page.getByText(/acertos? em 1 questão/).first()).toBeVisible();
  expect(rpc).toEqual([]);
  expect(failures).toEqual([]);
});

test("O menu móvel Novo abre o painel Mais e indica a seção ativa", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/study?no-splash");
  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Estudar" })).toHaveAttribute(
    "data-active",
    "true",
  );
  await expect(page.getByRole("link", { name: "Início do SOE" })).toBeVisible();
  const more = nav.getByRole("button", { name: "Mais" });
  await more.click();
  const sheet = page.getByRole("dialog", { name: "Mais" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Fechar" }).click();
  await expect(more).toBeFocused();
  await more.click();
  await sheet.getByRole("link", { name: "Sessões" }).click();
  await expect(page).toHaveURL(/\/sessions/);
  await expect(more).toHaveAttribute("data-active", "true");
  await page.goto("/questoes?no-splash");
  await expect(nav.getByRole("link", { name: "Estudar" })).toHaveAttribute(
    "data-active",
    "true",
  );
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(360);
});

test("Estatísticas usa resultados reais no gráfico e muda o período", async ({
  page,
  request,
}) => {
  const body = {
    json: {
      topicId: null,
      questionId: "base:amostra-grafico",
      source: "base",
      bankDisciplina: "TI",
      answered: true,
      correct: true,
      confidence: null,
      attemptId: "base-grafico-" + Date.now(),
      answeredAt: new Date().toISOString(),
    },
  };
  const saved = await request.post("/api/trpc/study.recordAttempt", {
    data: body,
  });
  expect(saved.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/statistics?no-splash");
  const chart = page.getByRole("region", { name: "Taxa de acertos" });
  await expect(chart).toBeVisible();
  await chart.getByText("Ver valores por dia").click();
  await expect(chart.getByRole("listitem").last()).toContainText(/acertos/);
  await page.getByLabel("Período das estatísticas").selectOption("30");
  await expect(chart.getByText("30 dias")).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "Taxa de acertos em TI" }),
  ).toBeVisible();
});

test("O sino mostra recados novos e preserva a leitura após reabrir", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    if (localStorage.getItem("soe-local-notifications-v1")) return;
    localStorage.setItem(
      "soe-local-notifications-v1",
      JSON.stringify([
        {
          id: "mentor-teste",
          source: "mentor",
          title: "Recado de teste",
          body: "Revise o que estudou.",
          at: Date.now(),
        },
      ]),
    );
  });
  await page.goto("/?no-splash");
  await page.getByRole("button", { name: "Notificações, 1 não lidas" }).click();
  const inbox = page.getByRole("dialog", { name: "Notificações" });
  await expect(inbox.getByText("Recado de teste")).toBeVisible();
  await inbox.getByRole("button", { name: "Marcar todas como lidas" }).click();
  await inbox.getByRole("button", { name: "Fechar" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Notificações", exact: true }).click();
  await expect(inbox.getByText("Recado de teste")).toBeVisible();
  await expect(
    inbox.getByRole("button", { name: "Marcar todas como lidas" }),
  ).toHaveCount(0);
});

test("Calendário e Sessões gravam os novos formulários", async ({ page }) => {
  await page.goto("/calendar?no-splash");
  await page.getByRole("button", { name: "Evento", exact: true }).click();
  const calendar = page.getByRole("dialog", { name: "Novo evento" });
  const event = "Revisão de teste " + Date.now();
  await calendar.getByLabel("Nome do evento").fill(event);
  await calendar.getByRole("button", { name: "Salvar evento" }).click();
  await expect(calendar.and(page.locator('[data-state="open"]'))).toHaveCount(
    0,
  );
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Eventos pessoais" }).getByText(event),
  ).toBeVisible();
  await page.goto("/sessions?no-splash");
  await page.getByRole("button", { name: "Registrar sessão" }).click();
  const session = page.getByRole("dialog", { name: "Registrar sessão" });
  await session.getByLabel("Tópico").fill("Sessão manual de teste");
  await session.getByRole("button", { name: "Salvar sessão" }).click();
  await expect(session.and(page.locator('[data-state="open"]'))).toHaveCount(0);
  await expect(
    page.getByText("Sessão manual de teste", { exact: true }).first(),
  ).toBeVisible();
});

test("Monocromático persiste sem modificar a paleta da aparência Novo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    if (!localStorage.getItem("soe_color"))
      localStorage.setItem("soe_color", "teal");
  });
  await page.goto("/profile?no-splash");
  await page.getByRole("button", { name: /^Monocromático/ }).click();
  const shell = page.locator(".soe-app-shell");
  await expect(shell).toHaveAttribute("data-soe-layout", "monochrome");
  await page.getByRole("button", { name: /^Sistema/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(shell).toHaveAttribute("data-soe-layout", "monochrome");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: /^Anterior/ }).click();
  await expect(shell).toHaveAttribute("data-soe-layout", "previous");
  await page.getByRole("button", { name: /^Novo/ }).click();
  await expect(shell).toHaveAttribute("data-soe-layout", "modern");
  expect(await page.evaluate(() => localStorage.getItem("soe_color"))).toBe(
    "teal",
  );
});

test("Hoje abre o cartão preparado e o Mentor mostra a revisão registrada depois de reabrir", async ({
  page,
  request,
}) => {
  const front = "Pergunta sintética do Mentor " + Date.now();
  const created = await request.post("/api/trpc/flashcard.create", {
    data: { json: { disciplineId: 1, front, back: "Resposta fictícia" } },
  });
  expect(created.ok()).toBe(true);
  const {
    result: {
      data: { json: card },
    },
  } = await created.json();
  try {
    await page.goto("/?no-splash");
    const mission = page.getByRole("heading", {
      name: "Flashcard para revisar",
    });
    await expect(mission).toBeVisible({ timeout: 20_000 });
    const panel = mission.locator("xpath=../../..");
    await panel.getByRole("button", { name: "Começar", exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/flashcards\\?cartao=${card.id}$`),
    );
    await expect(page.getByText(front)).toBeVisible();
    await page.getByRole("button", { name: "Revelar Resposta" }).click();
    await page.getByRole("button", { name: "Bom", exact: true }).click();
    await expect(page.getByText("Sessão Finalizada!")).toBeVisible();
    const decisions = await request.get("/api/trpc/mentor.decisionList", {
      params: { input: JSON.stringify({ json: { limit: 50 } }) },
    });
    const {
      result: {
        data: {
          json: { items },
        },
      },
    } = await decisions.json();
    const entry = items.find(
      (item: any) => item.prepared?.target?.cardId === card.id,
    );
    expect(entry?.messageId).toBeGreaterThan(0);
    await page.goto(`/mentor?m=${entry.messageId}&no-splash`);
    await expect(page.getByText("Atividade concluída")).toBeVisible({
      timeout: 20_000,
    });
    await page.reload();
    await expect(page.getByText("Atividade concluída")).toBeVisible();
  } finally {
    await request.post("/api/trpc/flashcard.delete", {
      data: { json: { id: card.id } },
    });
  }
});

test("Abre o recorte do edital com a banca e os anos selecionados", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const seeded = await request.post("/api/trpc/auth.updateSettings", {
    data: {
      json: {
        editalRows: [
          {
            id: "scope-e2e",
            discipline: "Desenvolvimento de Sistemas",
            topic: "Orientação a Objetos",
            completed: false,
          },
        ],
      },
    },
  });
  expect(seeded.ok()).toBe(true);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/edital?no-splash");
    await page
      .getByText("Questões da Base SOE por tema", { exact: true })
      .click();
    const train = page.getByRole("link", {
      name: "Treinar Orientação a Objetos",
    });
    await expect(train).toBeVisible({ timeout: 60000 });
    const coverage = train.locator("xpath=ancestor::details");
    await coverage
      .getByRole("combobox", { name: "Banca", exact: true })
      .selectOption("fgv");
    await coverage.getByLabel("Ano inicial").fill("2026");
    await coverage.getByLabel("Ano final").fill("2026");
    await expect(
      coverage.getByText(/1 questão · amostra pequena/),
    ).toBeVisible();
    await train.click();
    await expect(
      page.getByText("Desenvolvimento de Sistemas · Orientação a Objetos", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Iniciar treino", exact: true })
      .click({ timeout: 60000 });
    await expect(
      page.getByRole("progressbar", { name: "Progresso da sessão" }),
    ).toHaveAttribute("max", "1");
    await expect(page.getByRole("radio").first()).toBeVisible();
  } finally {
    await request.post("/api/trpc/auth.updateSettings", {
      data: { json: { editalRows: [] } },
    });
  }
});

test("Retoma o treino guiado e conta uma única resposta no recibo", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const disciplineResult = await request.post("/api/trpc/discipline.create", {
    data: { json: { name: "Português" } },
  });
  expect(disciplineResult.ok()).toBe(true);
  const disciplineId = (await disciplineResult.json()).result.data.json.id;
  const created = await request.post("/api/trpc/topic.create", {
    data: { json: { disciplineId, name: "Interpretação" } },
  });
  expect(created.ok()).toBe(true);
  const topicId = (await created.json()).result.data.json.id;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `/guided?no-splash&blocoMentor=base-e2e-${topicId}&topicId=${topicId}`,
    );
    await page
      .getByRole("button", { name: /Treinar na Base SOE/ })
      .click({ timeout: 60000 });
    await page.getByRole("radio").first().check();
    await page.getByRole("button", { name: "Confirmar resposta" }).click();
    await expect(page.getByText("Resposta salva no histórico")).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Você acertou|Você errou/)).toBeVisible();
    await page.getByRole("button", { name: "Voltar à sessão" }).click();
    const recorded = page.waitForRequest((req) =>
      req.url().includes("study.recordSession"),
    );
    await page.getByRole("button", { name: /Encerrar sem/ }).click();
    expect(JSON.stringify((await recorded).postDataJSON())).toMatch(
      /"questions":1[,}]/,
    );
    await expect(page.getByText(/1 questão · [01] acertos?/)).toBeVisible();
  } finally {
    await request.post("/api/trpc/discipline.delete", {
      data: { json: { id: disciplineId } },
    });
  }
});

test("O resultado do simulado abre treino de recuperação com inéditas", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto("/questoes?no-splash");
  await page.getByRole("tab", { name: "Simulado" }).click({ timeout: 60000 });
  await page
    .getByRole("combobox", { name: "Disciplina", exact: true })
    .selectOption("Português");
  await page
    .getByRole("combobox", { name: "Tema", exact: true })
    .selectOption("interpretação");
  await page.getByLabel("Quantidade", { exact: true }).fill("1");
  await page
    .getByRole("button", { name: "Montar simulado (1 questões)" })
    .click();
  await page.getByRole("button", { name: "Entregar (0/1)" }).click();
  await page.getByRole("button", { name: "Entregar mesmo assim" }).click();
  await page
    .getByRole("button", { name: "Iniciar treino de recuperação" })
    .click();
  await expect(
    page.getByText("Questão inédita", { exact: true }),
  ).toBeVisible();
  await page.getByRole("radio").first().check();
  await page.getByRole("button", { name: "Confirmar resposta" }).click();
  await expect(page.getByText("Resposta salva no histórico")).toBeVisible();
  await page.getByText("Encerrar treino", { exact: true }).click();
  await page.getByRole("button", { name: "Confirmar encerramento" }).click();
  const result = page.getByRole("region", { name: "Resultado da recuperação" });
  await expect(result.getByText(/Inéditas: [01]\/1 acertos/)).toBeVisible();
  await expect(result.getByText("Refeitas: nenhuma respondida")).toBeVisible();
});
