import { test, expect } from "@playwright/test";

const setupToken = process.env.SERVICEFLOW_SETUP_TOKEN;
const login = "browser-test-admin";
const password = "browser-test-password";
const ticketTitle = "E2E: проверка создания заявки";

test("первый запуск, вход, создание заявки и адаптивность", async ({ page }) => {
  expect(setupToken, "SERVICEFLOW_SETUP_TOKEN must be provided by the test environment").toBeTruthy();

  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  // Wait until the asynchronous setup-status request has selected the auth screen.
  await expect(page.getByLabel("Логин")).toBeVisible();
  const setupHeading = page.getByRole("heading", { name: "Первоначальная настройка" });
  if (await setupHeading.isVisible().catch(() => false)) {
    await expect(page.getByLabel("Логин")).toBeVisible();
    await page.getByLabel("Логин").fill(login);
    await page.getByLabel("Пароль").fill(password);
    await page.getByLabel("Код первоначальной настройки").fill(setupToken!);
    await page.getByRole("button", { name: "Создать администратора" }).click();
  } else {
    // Playwright retries reuse the isolated CI database; log in if the first attempt
    // created the admin before failing a later UI assertion.
    await expect(page.getByRole("heading", { name: "Вход в ServiceFlow" })).toBeVisible();
    await page.getByLabel("Логин").fill(login);
    await page.getByLabel("Пароль").fill(password);
    await page.getByRole("button", { name: "Войти" }).click();
  }

  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  await expect(page.getByRole("heading", { name: "Заявки", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Новая заявка" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Новая заявка" })).toBeVisible();
  await dialog.getByLabel("Краткое описание", { exact: true }).fill(ticketTitle);
  await dialog.getByLabel("Описание", { exact: true }).fill("Создано автоматическим браузерным тестом.");
  await dialog.getByLabel("Приоритет").selectOption("high");
  await dialog.getByRole("button", { name: "Сохранить" }).click();

  await expect(page.getByText("Заявка создана")).toBeVisible();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  // A normal page reload must restore the authenticated session and preserve the created ticket.
  await page.reload();
  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  // Exercise the ticket detail and comment flow, not only ticket creation.
  await page.getByRole("button", { name: new RegExp(`^Открыть заявку №.*${ticketTitle}import { test, expect } from "@playwright/test";

const setupToken = process.env.SERVICEFLOW_SETUP_TOKEN;
const login = "browser-test-admin";
const password = "browser-test-password";
const ticketTitle = "E2E: проверка создания заявки";

test("первый запуск, вход, создание заявки и адаптивность", async ({ page }) => {
  expect(setupToken, "SERVICEFLOW_SETUP_TOKEN must be provided by the test environment").toBeTruthy();

  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  // Wait until the asynchronous setup-status request has selected the auth screen.
  await expect(page.getByLabel("Логин")).toBeVisible();
  const setupHeading = page.getByRole("heading", { name: "Первоначальная настройка" });
  if (await setupHeading.isVisible().catch(() => false)) {
    await expect(page.getByLabel("Логин")).toBeVisible();
    await page.getByLabel("Логин").fill(login);
    await page.getByLabel("Пароль").fill(password);
    await page.getByLabel("Код первоначальной настройки").fill(setupToken!);
    await page.getByRole("button", { name: "Создать администратора" }).click();
  } else {
    // Playwright retries reuse the isolated CI database; log in if the first attempt
    // created the admin before failing a later UI assertion.
    await expect(page.getByRole("heading", { name: "Вход в ServiceFlow" })).toBeVisible();
    await page.getByLabel("Логин").fill(login);
    await page.getByLabel("Пароль").fill(password);
    await page.getByRole("button", { name: "Войти" }).click();
  }

  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  await expect(page.getByRole("heading", { name: "Заявки", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Новая заявка" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Новая заявка" })).toBeVisible();
  await dialog.getByLabel("Краткое описание", { exact: true }).fill(ticketTitle);
  await dialog.getByLabel("Описание", { exact: true }).fill("Создано автоматическим браузерным тестом.");
  await dialog.getByLabel("Приоритет").selectOption("high");
  await dialog.getByRole("button", { name: "Сохранить" }).click();

  await expect(page.getByText("Заявка создана")).toBeVisible();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  // A normal page reload must restore the authenticated session and preserve the created ticket.
  await page.reload();
  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
) }).last().click();
  const ticketDialog = page.getByRole("dialog");
  await expect(ticketDialog.getByRole("heading", { name: /^Заявка #/ })).toBeVisible();
  const comment = "E2E: комментарий сохраняется в истории заявки";
  await ticketDialog.getByPlaceholder("Сообщение, уточнение или вопрос по заявке").fill(comment);
  await ticketDialog.getByRole("button", { name: "Отправить комментарий" }).click();
  await expect(ticketDialog.getByText(comment, { exact: true })).toBeVisible();
  await ticketDialog.getByRole("button", { name: "Закрыть окно" }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Новая заявка" }).click();
  const mobileDialog = page.getByRole("dialog");
  const inputFontSize = await mobileDialog.getByLabel("Краткое описание", { exact: true }).evaluate(
    element => getComputedStyle(element).fontSize
  );
  expect(inputFontSize).toBe("16px");

  await mobileDialog.getByRole("button", { name: "Закрыть окно" }).click();
  await page.getByRole("button", { name: "Открыть меню" }).click();
  await expect(page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ })).toBeVisible();

  for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(100);
    const dimensions = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth
    }));
    expect(
      dimensions.document,
      `document overflows horizontally at ${width}px: ${JSON.stringify(dimensions)}`
    ).toBeLessThanOrEqual(dimensions.viewport + 1);
    expect(
      dimensions.body,
      `body overflows horizontally at ${width}px: ${JSON.stringify(dimensions)}`
    ).toBeLessThanOrEqual(dimensions.viewport + 1);
  }

  expect(pageErrors, "browser page errors").toEqual([]);
});
