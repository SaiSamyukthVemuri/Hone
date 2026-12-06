import { test, expect, type Page } from "@playwright/test";

import { seedE2eStudio, seedE2eClient, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function seedPortalMessage(page: Page): Promise<{ seed: E2eSeed; clientId: string; subject: string }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const practitioners = await sql<{ id: string }>(
    `select id from public.practitioners where studio_id = $1 order by created_at limit 1`,
    [seed.studioId],
  );
  const practitionerId = practitioners[0]?.id;
  expect(practitionerId, "fixture: the seeded studio must have a practitioner").toBeTruthy();

  const subject = `E2E portal subject ${seed.runId}`;
  await sql(
    `insert into public.client_portal_messages
       (studio_id, client_id, created_by_practitioner_id, subject, body)
     values ($1, $2, $3, $4, 'Seeded portal body for the UI-05 archive proof.')`,
    [seed.studioId, clientId, practitionerId, subject],
  );

  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?tab=messages`);
  return { seed, clientId, subject };
}

const archivedAtFor = async (clientId: string): Promise<string | null | undefined> => {
  const rows = await sql<{ archived_at: string | null }>(
    `select archived_at from public.client_portal_messages where client_id = $1`,
    [clientId],
  );
  return rows[0]?.archived_at;
};

test.describe("UI-05 archiving a portal message uses the shipped dialog", () => {
  test("an in-page alertdialog appears — not a native confirm", async ({ page }) => {
    const { subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });

    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Archive" }).first().click();

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await expect(dialog).toContainText("Archive this message?");
    await expect(dialog).toContainText("The client will no longer see it");
  });

  test("cancelling mutates NOTHING", async ({ page }) => {
    const { clientId, subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });
    expect(await archivedAtFor(clientId)).toBeNull();

    await page.getByRole("button", { name: "Archive" }).first().click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });

    await dialog.getByRole("button", { name: /^Cancel$/ }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    expect(await archivedAtFor(clientId)).toBeNull();
  });

  test("confirming performs the SAME archive the native path performed", async ({ page }) => {
    const { clientId, subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });

    await page.getByRole("button", { name: "Archive" }).first().click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Archive message" }).click();

    await expect
      .poll(async () => archivedAtFor(clientId), { timeout: T })
      .not.toBeNull();
  });

  test("a successful archive leaves focus on a surviving element, not on <body>", async ({
    page,
  }) => {
    const { clientId, subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });

    await page.getByRole("button", { name: "Archive" }).first().click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Archive message" }).click();

    await expect
      .poll(async () => archivedAtFor(clientId), { timeout: T })
      .not.toBeNull();
    await expect(dialog).toHaveCount(0, { timeout: T });

    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return { tag: "NULL", connected: false };
      return {
        tag: el.tagName,
        connected: el.isConnected,
        label: el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40) ?? "",
      };
    });

    expect(focus.tag, "focus must not fall to <body> after the row moves").not.toBe("BODY");
    expect(focus.connected, "focus must be on an element still in the document").toBe(true);
  });

  test("cancelling still returns focus to the Archive button that opened the dialog", async ({
    page,
  }) => {
    const { subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });

    await page.getByRole("button", { name: "Archive" }).first().click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0, { timeout: T });

    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? { tag: el.tagName, text: el.textContent?.trim() ?? "" } : null;
    });
    expect(focused?.tag).toBe("BUTTON");
    expect(focused?.text).toContain("Archive");
  });

  test("on a 390px viewport the dialog fits without horizontal scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { subject } = await seedPortalMessage(page);
    await expect(page.getByText(subject)).toBeVisible({ timeout: T });

    await page.getByRole("button", { name: "Archive" }).first().click();
    await expect(page.getByRole("alertdialog")).toBeVisible({ timeout: T });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

async function seedLegacyPlanWithStages(
  page: Page,
): Promise<{ seed: E2eSeed; clientId: string; planName: string }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const planName = `E2E legacy plan ${seed.runId}`;

  const [{ id: planId }] = await sql<{ id: string }>(
    `insert into public.treatment_plans
       (studio_id, client_id, name, status)
     values ($1, $2, $3, 'active') returning id`,
    [seed.studioId, clientId, planName],
  );

  for (const [i, name] of [`Upper lip ${seed.runId}`, `Chin ${seed.runId}`].entries()) {
    await sql(
      `insert into public.treatment_plan_stages
         (plan_id, studio_id, sort_order, name, how_often_unit,
          visit_length_minutes, stage_length_value, stage_length_unit)
       values ($1, $2, $3, $4, 'weekly', 30, 6, 'weeks')`,
      [planId, seed.studioId, i, name],
    );
  }

  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?tab=treatment`);
  return { seed, clientId, planName };
}

test.describe("UI-05 removing a plan stage uses the shipped dialog", () => {
  test("a successful stage removal leaves focus on a surviving element, not on <body>", async ({
    page,
  }) => {
    const { planName } = await seedLegacyPlanWithStages(page);
    await expect(page.getByText(planName)).toBeVisible({ timeout: T });

    const remove = page.getByRole("button", { name: "Remove" }).first();
    await expect(remove).toBeVisible({ timeout: T });
    await remove.click();

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Remove stage" }).click();
    await expect(dialog).toHaveCount(0, { timeout: T });

    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return { tag: "NULL", connected: false };
      return { tag: el.tagName, connected: el.isConnected };
    });
    expect(focus.tag, "focus must not fall to <body> after the row unmounts").not.toBe("BODY");
    expect(focus.connected, "focus must be on an element still in the document").toBe(true);
  });

  test("cancelling a stage removal still returns focus to its Remove button", async ({
    page,
  }) => {
    const { planName } = await seedLegacyPlanWithStages(page);
    await expect(page.getByText(planName)).toBeVisible({ timeout: T });

    const remove = page.getByRole("button", { name: "Remove" }).first();
    await remove.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0, { timeout: T });

    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? { tag: el.tagName, text: el.textContent?.trim() ?? "" } : null;
    });
    expect(focused?.tag).toBe("BUTTON");
    expect(focused?.text).toBe("Remove");
  });
});
