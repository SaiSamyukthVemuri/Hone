import { expect, test, type Route } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getClinicalNoteCount, getLatestClinicalNoteBody, seedE2eClient, seedE2eStudio } from "./helpers/seed";

const T = 20_000;

test("a save pressed while a page change is loading still reaches the server, once, and nothing else is lost", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const first = `First note, saved before the tab was pressed ${seed.runId}`;
  const second = `Second note, saved while the tab was loading ${seed.runId}`;
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?tab=notes`);
  const card = (name: RegExp) => page.locator("section").filter({ has: page.getByRole("heading", { name }) });
  const consultation = card(/consultation notes/i);
  const skin = card(/skin & hair analysis/i);
  await consultation.getByRole("button", { name: /add note/i }).click();
  await consultation.getByPlaceholder(/goals set|plan discussed|next steps/i).fill(first);
  await skin.getByRole("button", { name: /add note/i }).click();
  await skin.getByPlaceholder(/hair type|growth pattern|area-specific/i).fill(second);

  const saves: Route[] = [];
  const pageChanges: Route[] = [];
  let released = false;
  await page.route("**/clients/**", async (route) => {
    const request = route.request();
    const headers = request.headers();
    if (released) return route.continue();
    if (request.method() === "POST" && headers["next-action"]) return void saves.push(route);
    if (headers.rsc === "1" && !headers["next-router-prefetch"]) return void pageChanges.push(route);
    return route.continue();
  });

  await consultation.getByRole("button", { name: /save note/i }).click();
  await expect.poll(() => saves.length, { timeout: T }).toBe(1);
  await page.getByRole("tab", { name: "Billing" }).click();
  const leave = page.getByRole("button", { name: "Leave", exact: true });
  await expect.poll(async () => {
    if (await leave.isVisible()) await leave.click();
    return pageChanges.length;
  }, { timeout: T }).toBeGreaterThan(0);
  await skin.getByRole("button", { name: /save note/i }).click();

  released = true;
  for (const route of [...saves, ...pageChanges]) await route.continue();

  await expect.poll(() => getClinicalNoteCount(clientId, "skin_hair_analysis"), { timeout: T, message: "the second save reached the server" }).toBe(1);
  expect(await getLatestClinicalNoteBody(clientId, "skin_hair_analysis")).toBe(second);
  expect(await getClinicalNoteCount(clientId, "consultation")).toBe(1);
  expect(await getLatestClinicalNoteBody(clientId, "consultation")).toBe(first);
  await expect(page.getByRole("tab", { name: "Billing" })).toHaveAttribute("aria-selected", "true", { timeout: T });
});
