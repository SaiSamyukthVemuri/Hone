import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";

const SUMMARY = "/api/notifications/summary";
type Win = Window & { __starts: string[]; __playing: number };
const contexts: BrowserContext[] = [];
test.afterEach(async () => { for (const c of contexts.splice(0)) await c.close(); });

async function listen(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as Win;
    w.__starts = [];
    w.__playing = 0;
    const start = AudioBufferSourceNode.prototype.start;
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...args) {
      w.__starts.push((this.buffer?.duration ?? 0).toFixed(2));
      w.__playing++;
      this.addEventListener("ended", () => { w.__playing--; });
      return start.apply(this, args as []);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) { return stop.apply(this, args as []); };
  });
}
async function open(browser: import("@playwright/test").Browser, email: string, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  contexts.push(context);
  await listen(context);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginByMagicLink(page, email);
  return { context, page, errors };
}
const starts = (page: Page) => page.evaluate(() => (window as unknown as Win).__starts.length);
const playing = (page: Page) => page.evaluate(() => (window as unknown as Win).__playing);
const booking = (studioId: string, age = "0 seconds") => sql(
  `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, created_at)
   values ($1, null, 'new_booking', 'Synthetic booking', 'synthetic', '/dashboard', now() - $2::interval)`, [studioId, age]);
async function poll(page: Page) {
  const answered = page.waitForResponse((r) => r.url().includes(SUMMARY));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await answered;
  await page.waitForTimeout(700);
}
async function visit(page: Page, path: string) {
  const answered = page.waitForResponse((r) => r.url().includes(SUMMARY));
  await page.goto(path);
  await answered;
}
const master = (page: Page) => page.getByRole("switch", { name: "Play sounds" });

test("off by default, saved per person, one sound across two tabs, and one shared mute", async ({ browser }) => {
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed);
  const owner = await open(browser, seed.ownerEmail);
  const other = await open(browser, member.email);
  const a = owner.page;

  await visit(a, "/settings/sounds");
  await expect(master(a)).not.toBeChecked();
  await booking(seed.studioId);
  await poll(a);
  expect(await starts(a), "nothing plays while sounds are off").toBe(0);
  await a.getByRole("button", { name: "Play Chime" }).click();
  await expect.poll(() => starts(a), "a preview works while sounds are off").toBe(1);

  await a.getByLabel("Sound for New booking").selectOption("knock");
  await master(a).check();
  await expect(a.getByText("Saved", { exact: true })).toBeVisible();
  expect(await starts(a), "enabling is silent").toBe(1);
  await a.reload();
  await expect(master(a)).toBeChecked();
  await expect(a.getByLabel("Sound for New booking")).toHaveValue("knock");

  const b = await owner.context.newPage();
  await visit(b, "/notifications");
  await b.locator("body").click({ position: { x: 5, y: 5 } });
  await visit(a, "/notifications");
  await a.locator("body").click({ position: { x: 5, y: 5 } });
  await visit(other.page, "/notifications");
  await other.page.locator("body").click({ position: { x: 5, y: 5 } });
  await poll(a);
  await poll(b);
  expect((await starts(a)) + (await starts(b)), "old notifications stay silent after a load").toBe(0);

  await booking(seed.studioId, "10 minutes");
  await poll(a);
  expect(await starts(a), "a late arriving old event stays silent").toBe(0);
  await booking(seed.studioId);
  await Promise.all([poll(a), poll(b), poll(other.page)]);
  expect((await starts(a)) + (await starts(b)), "two tabs, one sound").toBe(1);
  expect(await starts(other.page), "another practitioner is not affected").toBe(0);
  await poll(a);
  await poll(b);
  expect((await starts(a)) + (await starts(b)), "the same event never sounds twice").toBe(1);

  await expect(b.getByRole("button", { name: "Mute sounds" })).toBeVisible();
  const unread = await a.locator('[data-testid="nav-notifications"]:visible').getAttribute("aria-label");
  await a.getByRole("button", { name: "Mute sounds" }).focus();
  await a.keyboard.press("Enter");
  await expect(a.getByRole("button", { name: "Enable sounds" })).toBeFocused();
  await expect(b.getByRole("button", { name: "Enable sounds" })).toBeVisible();
  await expect(a.locator('[data-testid="nav-notifications"]:visible')).toHaveAttribute("aria-label", unread!);
  const before = (await starts(a)) + (await starts(b));
  await booking(seed.studioId);
  await Promise.all([poll(a), poll(b)]);
  await a.getByRole("button", { name: "Enable sounds" }).click();
  await expect(b.getByRole("button", { name: "Mute sounds" })).toBeVisible();
  await Promise.all([poll(a), poll(b)]);
  expect((await starts(a)) + (await starts(b)), "unmuting is silent and replays nothing").toBe(before);

  await a.getByRole("link", { name: "Sound settings" }).click();
  await expect(a).toHaveURL(/\/settings\/sounds$/);
  await expect(master(a)).toBeChecked();
  await expect(a.getByLabel("Sound for New booking"), "the personal choice survived the mute").toHaveValue("knock");
  expect(owner.errors).toEqual([]);
});

test("muting stops the sound that is playing; a failed save says so; phone and tablet fit", async ({ browser }) => {
  const seed = await seedE2eStudio();
  const { page, errors } = await open(browser, seed.ownerEmail);
  await visit(page, "/settings/sounds");
  await master(page).check();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play Bloom" }).first().click();
  await expect.poll(() => playing(page)).toBe(1);
  await master(page).uncheck();
  await expect.poll(() => playing(page), { timeout: 400 }).toBe(0);

  await visit(page, "/notifications");
  await page.route("**/notifications", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.getByRole("button", { name: "Enable sounds" }).click();
  await expect(page.getByText("Sound choice not saved. Try again.")).toBeVisible();
  await page.unroute("**/notifications");

  for (const [width, height] of [[1440, 900], [820, 1180], [390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ["/settings/sounds", "/notifications"]) {
      await visit(page, path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`${path.split("/").pop()}-${width}.png`), fullPage: true });
    }
    const box = await page.locator("main").getByRole("button", { name: /^(Mute|Enable) sounds$/ }).boundingBox();
    expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
  }
  expect(errors).toEqual([]);
});
