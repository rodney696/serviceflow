import { test, expect } from "@playwright/test";

const setupToken = process.env.SERVICEFLOW_SETUP_TOKEN;
const login = "browser-test-admin";
const password = "browser-test-password";
const ticketTitle = `E2E: проверка создания заявки ${Date.now()}`;
const employeeLogin = `browser-test-employee-${Date.now()}`;

test("первый запуск, вход, создание заявки, комментарий, принятие, смена статуса и адаптивность", async ({ page, browser }) => {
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

  // Switch to the desktop workspace before asserting the administrator dashboard.
  // At phone widths the app intentionally renders the simplified "Мой день" workspace.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();

  // The employee directory must show account controls and workload in one row per person.
  await page.getByRole("button", { name: "Сотрудники", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Сотрудники", exact: true })).toBeVisible();
  const adminTeamRow = page.locator(".team-member-row").filter({ hasText: login });
  await expect(adminTeamRow).toHaveCount(1);
  await expect(adminTeamRow).toContainText("Заявки: в работе");
  await expect(adminTeamRow).toContainText(/выполнено за период/i);

  // Employee controls live in one settings dialog with collapsed functional groups.
  await adminTeamRow.getByRole("button", { name: "Настройки", exact: true }).click();
  const employeeSettings = page.getByRole("dialog", { name: "Настройки сотрудника" });
  await expect(employeeSettings).toBeVisible();
  await expect(employeeSettings.getByText("Личные данные и доступ", { exact: true })).toBeVisible();
  await expect(employeeSettings.getByText("Рабочее состояние и занятость", { exact: true })).toBeVisible();
  await expect(employeeSettings.getByText("Отпуск, больничный и отгул", { exact: true })).toBeVisible();
  await expect(employeeSettings.getByText("Завершение работы", { exact: true })).toBeVisible();
  await employeeSettings.getByText("Рабочее состояние и занятость", { exact: true }).click();
  await expect(employeeSettings.getByRole("button", { name: "Сохранить занятость" })).toBeVisible();
  await employeeSettings.getByRole("button", { name: "Закрыть окно" }).click();



  // Brigade creation and settings are grouped in one dialog; membership periods remain visible in history.
  const brigadeName = `E2E: бригада ${Date.now()}`;
  await page.getByRole("button", { name: "Создать бригаду", exact: true }).click();
  let brigadeDialog = page.getByRole("dialog", { name: "Создать бригаду" });
  await expect(brigadeDialog).toBeVisible();
  await brigadeDialog.getByLabel("Название бригады").fill(brigadeName);
  await brigadeDialog.getByLabel("Комментарий").fill("Проверка настроек и истории состава");
  const brigadeMember = brigadeDialog.locator(".team-member-picker-list input[type=checkbox]").first();
  await expect(brigadeMember).toBeVisible();
  await brigadeMember.check();
  await brigadeDialog.getByRole("button", { name: "Создать бригаду", exact: true }).last().click();
  let brigadeCard = page.locator(".team-editor-card").filter({ hasText: brigadeName });
  await expect(brigadeCard).toContainText("1 участников");
  await brigadeCard.getByRole("button", { name: "Настройки", exact: true }).click();
  brigadeDialog = page.getByRole("dialog", { name: "Настройки бригады" });
  await expect(brigadeDialog).toBeVisible();
  await brigadeDialog.locator(".team-member-picker-list input[type=checkbox]").first().uncheck();
  await brigadeDialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await brigadeCard.getByRole("button", { name: "Настройки", exact: true }).click();
  brigadeDialog = page.getByRole("dialog", { name: "Настройки бригады" });
  await expect(brigadeDialog.getByText("История состава", { exact: true })).toBeVisible();
  await brigadeDialog.locator(".team-member-picker-list input[type=checkbox]").first().check();
  await brigadeDialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  brigadeCard = page.locator(".team-editor-card").filter({ hasText: brigadeName });
  await expect(brigadeCard).toContainText("1 участников");

  // Regress the customer-folder disclosure handler that previously caused a blank screen.
  const customerFolderName = `E2E: папка контрагентов ${Date.now()}`;
  const renamedCustomerFolderName = `${customerFolderName} переименована`;
  await page.getByRole("button", { name: "Контрагенты", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Контрагенты", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Новая папка" }).click();
  const customerFolderDialog = page.getByRole("dialog");
  await customerFolderDialog.getByLabel("Название папки").fill(customerFolderName);
  await customerFolderDialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Папка создана")).toBeVisible();

  let customerFolder = page.locator("details.customer-group-folder").filter({ hasText: customerFolderName });
  await expect(customerFolder).toBeVisible();
  const customerFolderSummary = customerFolder.locator("summary").first();
  await customerFolderSummary.click();
  await expect(customerFolder).toHaveJSProperty("open", false);
  await customerFolderSummary.click();
  await expect(customerFolder).toHaveJSProperty("open", true);

  const customerFolderSettings = customerFolder.locator("details.customer-folder-settings");
  await customerFolderSettings.locator("summary").click();
  await customerFolder.getByRole("button", { name: "Переименовать папку" }).click();
  const renameCustomerFolderDialog = page.getByRole("dialog");
  await expect(renameCustomerFolderDialog.getByRole("heading", { name: "Переименование папки" })).toBeVisible();
  await renameCustomerFolderDialog.getByLabel("Название папки").fill(renamedCustomerFolderName);
  await renameCustomerFolderDialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Папка переименована")).toBeVisible();

  customerFolder = page.locator("details.customer-group-folder").filter({ hasText: renamedCustomerFolderName });
  await expect(customerFolder).toBeVisible();
  // Renaming may preserve or reset the parent disclosure depending on the render path.
  // Open it only when needed; clicking an already-open summary would collapse it.
  if (!(await customerFolder.evaluate(element => element.open))) {
    await customerFolder.locator("summary").first().click();
  }
  await expect(customerFolder).toHaveJSProperty("open", true);
  const folderSettings = customerFolder.locator("details.customer-folder-settings");
  // The nested settings disclosure can remain open after the folder rename.
  // Toggle it only when closed so the test is stable across both render paths.
  if (!(await folderSettings.evaluate(element => element.open))) {
    await folderSettings.locator("summary").click();
  }
  await expect(folderSettings).toHaveJSProperty("open", true);
  const deleteFolderButton = folderSettings.locator(".customer-folder-settings-actions button.danger-action");
  await expect(deleteFolderButton).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await deleteFolderButton.click();
  await expect(page.getByText("Папка удалена, организации сохранены")).toBeVisible();
  await expect(page.getByText(renamedCustomerFolderName, { exact: true })).toHaveCount(0);

  await expect(page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  await expect(page.getByRole("heading", { name: "Заявки", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Новая заявка" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Новая заявка" })).toBeVisible();
  await dialog.getByLabel("Краткое описание", { exact: true }).fill(ticketTitle);
  await dialog.getByLabel("ФИО заявителя", { exact: true }).fill("E2E Заявитель");
  await dialog.getByLabel("Телефон заявителя", { exact: true }).fill("+7 900 123-45-67");
  // The autocomplete list is rendered inside the label, so its options can
  // become part of the computed accessible name. Locate the textarea structurally.
  const descriptionField = dialog.locator("label").filter({ hasText: "Описание" }).locator("textarea");
  await descriptionField.fill("Требуется плановое");
  await expect(dialog.getByRole("listbox")).toBeVisible();
  await descriptionField.press("ArrowDown");
  await expect(descriptionField).toHaveAttribute("aria-activedescendant", /.+/);
  await descriptionField.press("Enter");
  await expect(descriptionField).toHaveValue("Требуется плановое техническое обслуживание.");
  await dialog.getByLabel("Приоритет").selectOption("high");
  await dialog.getByRole("button", { name: "Сохранить" }).click();

  await expect(page.getByText("Заявка создана")).toBeVisible();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  // A normal page reload must restore the authenticated session and preserve the created ticket.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Заявки", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  await expect(page.getByText(ticketTitle, { exact: true })).toBeVisible();

  // Exercise the ticket detail and comment flow, not only ticket creation.
  const ticketOpenName = new RegExp("^Открыть заявку №.*" + ticketTitle + "$");
  await page.getByRole("button", { name: ticketOpenName }).last().click();
  const ticketDialog = page.getByRole("dialog");
  await expect(ticketDialog.getByRole("heading", { name: /^Заявка #/ })).toBeVisible();
  await expect(ticketDialog.getByText("E2E Заявитель", { exact: true })).toBeVisible();
  await expect(ticketDialog.getByText("+7 900 123-45-67", { exact: true })).toBeVisible();
  const comment = "E2E: комментарий сохраняется в истории заявки";
  await ticketDialog.getByPlaceholder("Сообщение, уточнение или вопрос по заявке").fill(comment);
  await ticketDialog.getByRole("button", { name: "Отправить комментарий" }).click();
  await expect(ticketDialog.getByText(comment, { exact: true })).toBeVisible();
  await ticketDialog.getByRole("button", { name: "Закрыть окно" }).click();

  // Reopen the ticket to verify the comment was persisted and loaded from the API.
  await page.getByRole("button", { name: ticketOpenName }).last().click();
  const reopenedTicketDialog = page.getByRole("dialog");
  await expect(reopenedTicketDialog.getByText(comment, { exact: true })).toBeVisible();
  await reopenedTicketDialog.getByRole("button", { name: "Закрыть окно" }).click();

  // Create a real employee through the invitation UI and accept the invitation in a separate browser context.
  await page.getByRole("button", { name: "Сотрудники" }).click();
  await page.getByRole("button", { name: "Добавить сотрудника" }).click();
  const employeeInviteDialog = page.getByRole("dialog");
  await employeeInviteDialog.getByLabel("ФИО сотрудника").fill("E2E Исполнитель");
  await employeeInviteDialog.getByRole("button", { name: "Создать приглашение" }).click();
  const inviteDialog = page.getByRole("dialog");
  const inviteUrl = await inviteDialog.locator('input[readonly]').inputValue();
  expect(inviteUrl).toContain("token=");
  // Close the invitation modal before navigating the administrator to another section.
  await inviteDialog.getByRole("button", { name: "Закрыть окно" }).click();
  const employeeContext = await browser.newContext();
  const employeePage = await employeeContext.newPage();
  await employeePage.goto(inviteUrl);
  await employeePage.getByLabel("Логин").fill(employeeLogin);
  await employeePage.getByLabel("Пароль").fill("browser-test-employee-password");
  await employeePage.getByRole("button", { name: "Принять приглашение" }).click();
  await expect(employeePage.getByRole("heading", { name: /Добро пожаловать,/ })).toBeVisible();
  // Object ownership is a separate, time-bounded assignment from ticket execution.
  const assignmentFixture = await page.evaluate(async (expectedUsername) => {
    const token = sessionStorage.getItem("sf-token") || "";
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + token };
    const [meResponse, usersResponse] = await Promise.all([
      fetch("/api/auth/me", { headers }),
      fetch("/api/users", { headers })
    ]);
    if (!meResponse.ok || !usersResponse.ok) throw new Error("Unable to load users for object assignment test");
    const me = await meResponse.json();
    const users = await usersResponse.json();
    const employee = (users.items || []).find((user: any) => user.username === expectedUsername);
    if (!employee) throw new Error("Invited employee was not found");
    const customerName = "E2E заказчик " + Date.now();
    const customerResponse = await fetch("/api/customers", {
      method: "POST", headers, body: JSON.stringify({ name: customerName })
    });
    if (!customerResponse.ok) throw new Error("Unable to create assignment test customer: " + await customerResponse.text());
    const customer = await customerResponse.json();
    const objectName = "E2E объект " + Date.now();
    const objectResponse = await fetch("/api/objects", {
      method: "POST", headers,
      body: JSON.stringify({ name: objectName, address: "Тестовый адрес", customerId: customer.id, staffUserIds: [employee.id] })
    });
    if (!objectResponse.ok) throw new Error("Unable to create assignment test object: " + await objectResponse.text());
    return { customerName, objectName, adminName: me.fullName, employeeName: employee.full_name };
  }, employeeLogin);
  await page.reload();
  await page.getByRole("button", { name: "Контрагенты", exact: true }).click();
  const assignmentCustomer = page.locator(".customer-card").filter({ hasText: assignmentFixture.customerName });
  await expect(assignmentCustomer).toBeVisible();
  // Object actions are intentionally inside the collapsed customer settings disclosure.
  const assignmentCustomerSettings = assignmentCustomer.locator("details.customer-card-settings");
  if (!(await assignmentCustomerSettings.evaluate(element => element.open))) {
    await assignmentCustomerSettings.locator("summary").click();
  }
  await expect(assignmentCustomerSettings).toHaveJSProperty("open", true);
  await assignmentCustomer.getByRole("button", { name: "Открыть объект" }).click();
  const assignmentObjectDialog = page.getByRole("dialog");
  await expect(assignmentObjectDialog.getByRole("heading", { name: assignmentFixture.objectName })).toBeVisible();
  await expect(assignmentObjectDialog.locator(".object-staff-current")).toContainText(assignmentFixture.employeeName);
  const assignmentEditor = assignmentObjectDialog.locator(".object-staff-editor");
  await assignmentEditor.locator("summary").click();
  const assignedEmployeeOption = assignmentEditor.locator(".object-staff-options label.permission-option").filter({ hasText: assignmentFixture.employeeName }).filter({ has: assignmentEditor.locator('input[type="checkbox"]:checked') }).first();
  await assignedEmployeeOption.locator('input[type="checkbox"]').uncheck();
  const adminEmployeeOption = assignmentEditor.locator(".object-staff-options label.permission-option").filter({ hasText: assignmentFixture.adminName }).filter({ has: assignmentEditor.locator('input[type="checkbox"]:not(:checked)') }).first();
  await adminEmployeeOption.locator('input[type="checkbox"]').check();
  await assignmentEditor.getByRole("button", { name: "Сохранить закрепление" }).click();
  await expect(assignmentObjectDialog.locator(".object-staff-current")).toContainText(assignmentFixture.adminName);
  const assignmentHistory = assignmentObjectDialog.locator(".object-staff-history");
  await assignmentHistory.locator("summary").click();
  await expect(assignmentHistory).toContainText(assignmentFixture.employeeName);
  await expect(assignmentHistory).toContainText("Закрепление завершено");
  await expect(assignmentHistory).toContainText(assignmentFixture.adminName);
  await assignmentObjectDialog.getByRole("button", { name: "Закрыть окно" }).click();


  // The invited employee claims the unassigned ticket and starts the work.
  await employeePage.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
  const claimButton = employeePage.getByRole("button", { name: new RegExp("^Принять заявку №.*" + ticketTitle + "$") });
  await expect(claimButton).toBeVisible();
  await claimButton.click();
  await expect(employeePage.getByText("Заявка принята в работу")).toBeVisible();
  const employeeTicketButton = employeePage.getByRole("button", { name: new RegExp("^Открыть заявку №.*" + ticketTitle + "$") }).last();
  await employeeTicketButton.click();
  const employeeTicketDialog = employeePage.getByRole("dialog");
  await expect(employeeTicketDialog.getByText("Принята", { exact: true })).toBeVisible();
  await employeeTicketDialog.getByRole("button", { name: "Начать работу" }).click();
  await expect(employeePage.getByText("Статус заявки обновлён")).toBeVisible();
  await expect(employeeTicketDialog.getByText("В работе", { exact: true })).toBeVisible();
  await employeeTicketDialog.getByRole("button", { name: "Закрыть окно" }).click();

  // The manager's dashboard must reflect the employee's latest ticket status.
  await page.reload();
  await page.getByRole("button", { name: "Главная" }).click();
  const dashboardTicket = page.locator("button.ticket-open").filter({ hasText: ticketTitle });
  await expect(dashboardTicket).toBeVisible();
  await expect(dashboardTicket.locator("xpath=ancestor::tr")).toContainText("В работе");

  // A shared notification remains unread until its linked ticket has actually opened.
  await page.getByRole("button", { name: "Уведомления" }).click();
  const claimNotification = page.locator(".notification-row").filter({ hasText: "Исполнитель принял заявку в работу" }).first();
  await expect(claimNotification).toBeVisible();
  await expect(claimNotification).toContainText("Непрочитано");
  await claimNotification.click();
  const openedNotificationTicket = page.getByRole("dialog");
  await expect(openedNotificationTicket.getByRole("heading", { name: /^Заявка #/ })).toBeVisible();
  await expect(openedNotificationTicket.getByText(ticketTitle, { exact: true })).toBeVisible();
  await expect(claimNotification).toContainText("Прочитано");

  // An employee can request vacation; a manager can approve it and the result is visible to the employee.
  await employeePage.getByRole("button", { name: "Сотрудники" }).click();
  const absenceStart = new Date();
  absenceStart.setDate(absenceStart.getDate() + 7);
  const absenceEnd = new Date(absenceStart);
  absenceEnd.setDate(absenceEnd.getDate() + 1);
  const dateInputValue = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  await employeePage.getByLabel("Тип отсутствия").selectOption("vacation");
  await employeePage.getByLabel("С даты").fill(dateInputValue(absenceStart));
  await employeePage.getByLabel("По дату включительно").fill(dateInputValue(absenceEnd));
  await employeePage.getByRole("button", { name: "Отправить запрос" }).click();
  await expect(employeePage.getByText("Запрос отправлен руководителю на согласование")).toBeVisible();
  await expect(employeePage.getByText("Ожидает согласования")).toBeVisible();

  // Refresh the manager's data after the employee submits the request in a separate session.
  await page.reload();
  await page.getByRole("button", { name: "Сотрудники" }).click();
  await expect(page.getByText("E2E Исполнитель · Отпуск")).toBeVisible();
  await page.getByRole("button", { name: "Согласовать" }).click();
  await expect(page.getByText("Отсутствие согласовано")).toBeVisible();

  await employeePage.reload();
  await expect(employeePage.getByRole("heading", { name: "Моя занятость" })).toBeVisible();
  await expect(employeePage.getByText("Согласовано").last()).toBeVisible();

  // On a phone, the employee gets a separate, simplified workspace and bottom navigation.
  await employeePage.setViewportSize({ width: 390, height: 844 });
  await employeePage.reload();
  await expect(employeePage.locator(".mobile-workspace h2")).toHaveText("Мой день");
  await expect(employeePage.getByRole("navigation", { name: "Мобильная навигация" })).toBeVisible();
  await employeePage.getByRole("button", { name: "Занятость" }).click();
  await expect(employeePage.getByRole("heading", { name: "Моя занятость" })).toBeVisible();
  await employeeContext.close();

  // Return the administrator to the tickets page before checking the mobile request form.
  await page.getByRole("button", { name: /^Заявки( [0-9]+)?$/ }).click();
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
