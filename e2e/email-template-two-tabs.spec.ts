import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const EDITOR = "/settings/messages/email-templates?template=appointment_reminder";
const STALE = "This email was changed in another tab. Reload the page to see the latest version.";

async function open(page: Page) {
  await page.goto(EDITOR);
  await expect(page.getByRole("button", { name: "Save draft" })).toBeVisible();
}

async function saveSubject(page: Page, subject: string) {
  await page.getByLabel("Subject").fill(subject);
  await page.getByRole("button", { name: "Save draft" }).click();
}

const status = (page: Page) => page.locator('main p[role="status"]');

async function discardButton(page: Page) {
  const history = page.locator("details", { has: page.getByRole("heading", { name: "Version history" }) });
  if (!(await history.evaluate((d) => (d as HTMLDetailsElement).open))) await history.locator("summary").click();
  return history.getByRole("button", { name: "Discard unpublished changes" });
}

test("a stale tab cannot save, publish or discard over another tab's draft, including after discard and recreate", async ({ page, context }) => {
  const s = await seedE2eStudio();
  await loginAsOwner(page, s);
  const tabB = await context.newPage();
  await open(page);
  await open(tabB);

  await saveSubject(page, "Tab A first");
  await expect(status(page)).toHaveText("Draft saved.");
  await saveSubject(tabB, "Tab B, never saw a draft");
  await expect(status(tabB)).toHaveText(STALE);

  await open(tabB);
  await expect(await discardButton(tabB)).toBeVisible();

  await (await discardButton(page)).click();
  await expect(status(page)).toHaveText("Draft discarded.");
  await saveSubject(page, "Tab A recreated");
  await expect(status(page)).toHaveText("Draft saved.");

  await tabB.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(status(tabB)).toHaveText(STALE);
  await (await discardButton(tabB)).click();
  await expect(status(tabB)).toHaveText(STALE);
  await saveSubject(tabB, "Tab B, stale after recreate");
  await expect(status(tabB)).toHaveText(STALE);

  await open(tabB);
  await expect(tabB.getByLabel("Subject")).toHaveValue("Tab A recreated");
});
