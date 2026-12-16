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
  await expect(page.getByRole("heading", { name: "Первоначальная настройка" })).toBeVisible();

  await expect(page.getByLabel("Логин")).toBeVisible();
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль").fill(password);
  await page.getByLabel("Код первоначальной настройки").fill(setupToken!);
  await page.getByRole("button", { name: "Создать администратора" }).click();

  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Заявки", exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "Заявки", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Заявки/ })).toBeVisible();
  await page.getByRole("button", { name: "Новая заявка" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Новая заявка" })).toBeVisible();
  await dialog.getByLabel("Краткое описание").fill(ticketTitle);
  await dialog.getByLabel("Описание").fill("Создано автоматическим браузерным тестом.");
  await dialog.getByLabel("Приоритет").selectOption("high");
  await dialog.getByRole("button", { name: "Сохранить" }).click();

  await expect(page.getByText("Заявка создана")).toBeVisible();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Новая заявка" }).click();
  const mobileDialog = page.getByRole("dialog");
  const inputFontSize = await mobileDialog.getByLabel("Краткое описание").evaluate(
    element => getComputedStyle(element).fontSize
  );
  expect(inputFontSize).toBe("16px");

  await mobileDialog.getByRole("button", { name: "Закрыть окно" }).click();
  await page.getByRole("button", { name: "Открыть меню" }).click();
  await expect(page.getByRole("button", { name: "Заявки", exact: true })).toBeVisible();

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
