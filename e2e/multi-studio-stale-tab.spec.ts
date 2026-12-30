import { test, expect, type Page } from "@playwright/test";
import { seedE2eDraftElectrolysisSession, seedE2eLaserSessionWithEntry, seedE2eStudio, seedSecondStudioForSameUser, sql, type E2eSeed, type SecondStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// HON-185: the selected studio is one cookie for the whole browser. A tab rendered for studio A must
// not save into studio B after another tab switched to B: the stale tab is blocked at once, and the
// server refuses a save that still gets through.
test.describe.configure({ mode: "serial" });

let seed: E2eSeed;
let studioB: SecondStudio;

async function chooseStudio(page: Page, studioName: string): Promise<void> {
  await page.goto("/no-access?reason=multiple-studios");
  await page.getByRole("button", { name: new RegExp(studioName, "i") }).click();
  await page.waitForURL(/dashboard/);
}

async function clientsNamed(name: string): Promise<Array<{ studio_id: string }>> {
  return sql<{ studio_id: string }>("select studio_id from public.clients where name = $1", [name]);
}

async function fillNewClient(page: Page, name: string): Promise<void> {
  await page.goto("/clients/new");
  await page.getByRole("textbox", { name: /^Name\s*\*$/ }).fill(name);
}

test("a tab opened for studio A cannot save into studio B after another tab switches", async ({ page, context }) => {
  const staleName = `Stale Tab Client ${Date.now()}`;
  const freshName = `${staleName} after reload`;

  await test.step("one person, two studios, working in A", async () => {
    seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    studioB = await seedSecondStudioForSameUser(seed);
    await chooseStudio(page, seed.studioName);
    await fillNewClient(page, staleName);
  });

  const other = await context.newPage();
  await test.step("a second tab switches the browser to B", async () => {
    await chooseStudio(other, studioB.studioName);
  });

  await test.step("the tab still showing A is blocked at once, naming B", async () => {
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`You switched to ${studioB.studioName} in another tab, so nothing was saved here.`);
    await expect(dialog.getByRole("button", { name: `Reload in ${studioB.studioName}` })).toBeVisible();
    await expect(dialog.getByRole("button", { name: `Switch back to ${seed.studioName}` })).toBeVisible();
  });

  await test.step("even with the block removed, the server refuses the save and writes nothing", async () => {
    await page.evaluate(() => document.querySelector('[data-testid="page-studio-switched"]')?.remove());
    const refused = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined && r.status() >= 500,
    );
    await page.getByRole("button", { name: "Save client" }).click();
    await refused;
    expect(await clientsNamed(staleName)).toEqual([]);
  });

  await test.step("control: after a reload the tab works in B, and the same save lands in B", async () => {
    await page.reload();
    await fillNewClient(page, freshName);
    await page.getByRole("button", { name: "Save client" }).click();
    await page.waitForURL(/\/clients\/[0-9a-f-]{36}/);
    expect(await clientsNamed(freshName)).toEqual([{ studio_id: studioB.studioId }]);
    expect(await clientsNamed(staleName)).toEqual([]);
  });

  await test.step("Switch back returns this tab to its own studio", async () => {
    await chooseStudio(other, seed.studioName);
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: `Switch back to ${studioB.studioName}` }).click();
    await page.waitForURL(/dashboard/);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
});

test("record counts follow the selected owner studio across a switch and exceed one API page", async ({ page }) => {
  const first = await seedE2eStudio();
  await loginAsOwner(page, first);
  const second = await seedSecondStudioForSameUser(first);
  const electrolysis = await seedE2eDraftElectrolysisSession(first);
  const laser = await seedE2eLaserSessionWithEntry(first, { deleted: false });
  await sql(
    `insert into public.electrolysis_entries (session_id, area, mode, hairs_treated)
     select $1, 'Chin', 'thermo', 2 from generate_series(1, 2)`,
    [electrolysis.sessionId],
  );
  await sql(
    `insert into public.laser_entries (session_id, zone)
     select $1, 'Chin' from generate_series(1, 1000)`,
    [laser.sessionId],
  );

  for (const [studio, counts] of [
    [first, "2 clients, 2 sessions, and 1,003 entries"],
    [second, "1 client, 0 sessions, and 0 entries"],
    [first, "2 clients, 2 sessions, and 1,003 entries"],
  ] as const) {
    await chooseStudio(page, studio.studioName);
    await page.goto("/settings/data");
    await expect(page.getByText(`${studio.studioName} has ${counts} in Hone.`, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry counts" })).toHaveCount(0);
  }
});
