import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { getOwnerPractitionerId, seedConfirmedAppointment, seedE2eClient, seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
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
const bell = (page: Page) => page.locator('[data-testid="nav-notifications"]:visible');
const panel = (page: Page) => page.getByRole("dialog", { name: "Notifications" });
async function openPanel(page: Page) {
  await bell(page).click();
  await expect(panel(page)).toBeFocused();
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

  await openPanel(a);
  await openPanel(b);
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

  await panel(a).getByRole("link", { name: "Sound settings" }).click();
  await expect(a).toHaveURL(/\/settings\/sounds$/);
  await expect(master(a)).toBeChecked();
  await expect(a.getByLabel("Sound for New booking"), "the personal choice survived the mute").toHaveValue("knock");
  await expect(panel(a), "the panel closes on the new page").toHaveCount(0);

  await owner.context.clearCookies();
  await loginByMagicLink(a, seed.ownerEmail);
  await visit(a, "/settings/sounds");
  await expect(master(a), "the choice survives signing out and in").toBeChecked();
  await expect(a.getByLabel("Sound for New booking")).toHaveValue("knock");
  expect(owner.errors).toEqual([]);
});

test("during treatment nothing sounds, nothing is played later, and the notification still shows", async ({ browser }) => {
  const seed = await seedE2eStudio();
  const { page, errors } = await open(browser, seed.ownerEmail);
  let asked = 0;
  page.on("request", (r) => { if (r.url().includes("/api/sounds/treating")) asked++; });
  await visit(page, "/settings/sounds");
  const quiet = page.getByRole("switch", { name: "Mute notifications during treatment" });
  await expect(quiet).toBeChecked();
  await master(page).check();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const { clientId } = await seedE2eClient(seed);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const visitId = await seedConfirmedAppointment(seed.studioId, ownerId, clientId, new Date(Date.now() - 600_000).toISOString(), new Date(Date.now() + 3_000_000).toISOString());
  await booking(seed.studioId);
  await poll(page);
  expect(await starts(page), "a visit on the calendar alone is not treatment").toBe(1);

  await sql("insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) values ($1,$2,$3,$3,'electrolysis',$4)", [seed.studioId, clientId, ownerId, visitId]);
  await booking(seed.studioId);
  await poll(page);
  expect(await starts(page), "quiet while the chart is open").toBe(1);
  await expect(bell(page)).toHaveAttribute("aria-label", "Notifications, 2 unread");
  expect(asked, "one question for each sound").toBe(2);

  await sql("update public.sessions set chart_completed_at = now(), chart_completed_by = practitioner_id where appointment_id = $1", [visitId]);
  await poll(page);
  expect(await starts(page), "not played afterwards").toBe(1);
  await booking(seed.studioId);
  await poll(page);
  expect(await starts(page), "sounds again once the chart is finished").toBe(2);

  await sql("update public.sessions set chart_completed_at = null, chart_completed_by = null where appointment_id = $1", [visitId]);
  await page.route("**/api/sounds/treating", (route) => route.abort());
  await booking(seed.studioId);
  await poll(page);
  expect(await starts(page), "an unknown answer plays as normal").toBe(3);
  await page.unroute("**/api/sounds/treating");

  await quiet.uncheck();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await booking(seed.studioId);
  await poll(page);
  expect(await starts(page), "the person's own choice").toBe(4);
  await page.reload();
  await expect(quiet).not.toBeChecked();
  expect(errors).toEqual([]);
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
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await visit(page, "/clients");
  await openPanel(page);
  await page.route("**/clients", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.getByRole("button", { name: "Enable sounds" }).click();
  await expect(page.getByText("Sound choice not saved. Try again.")).toBeVisible();
  await page.unroute("**/clients");

  for (const [width, height] of [[1440, 900], [820, 1180], [390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    await visit(page, "/settings/sounds");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sound settings at ${width}`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`sounds-${width}.png`), fullPage: true });
  }
  expect(errors).toEqual([]);
});

test("the bell panel: newest first, nothing read by opening, keyboard, touch and four sizes", async ({ browser }) => {
  const seed = await seedE2eStudio();
  const { page, errors } = await open(browser, seed.ownerEmail);
  const unreadRows = async () => Number((await sql<{ n: string }>("select count(*)::text as n from public.practitioner_notifications where studio_id=$1 and read_at is null", [seed.studioId]))[0].n);
  await visit(page, "/clients");
  await openPanel(page);
  await expect(panel(page).getByText("You're all caught up.")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("panel-empty.png") });
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(bell(page)).toBeFocused();

  for (let i = 1; i <= 10; i++) {
    await sql(`insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, created_at)
      values ($1, null, 'new_booking', $2, 'Synthetic client, Friday at 2:30 PM', '/calendar', now() - $3::interval)`, [seed.studioId, `New booking ${i}`, `${i} hours`]);
  }
  await visit(page, "/clients");
  await page.keyboard.press("Tab");
  await bell(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("listitem")).toHaveCount(10);
  await expect(panel(page).getByRole("listitem").first()).toContainText("New booking 1");
  expect(await unreadRows(), "opening reads nothing").toBe(10);
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: "Mark all as read" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: /^(Mute|Enable) sounds$/ })).toBeFocused();

  for (const [width, height] of [[1440, 900], [820, 1180], [390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    await visit(page, "/clients");
    await openPanel(page);
    await expect(panel(page).getByRole("listitem")).toHaveCount(10);
    await page.waitForTimeout(300);
    const box = (await panel(page).boundingBox())!;
    expect(box.x, `left edge at ${width}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `right edge at ${width}`).toBeLessThanOrEqual(width);
    expect(box.y + box.height, `bottom edge at ${width}`).toBeLessThanOrEqual(height);
    await expect(panel(page).getByRole("link", { name: "View all notifications" })).toBeInViewport();
    const speaker = (await panel(page).getByRole("button", { name: /^(Mute|Enable) sounds$/ }).boundingBox())!;
    expect(Math.min(speaker.width, speaker.height)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath(`panel-${width}.png`) });
    await page.mouse.click(5, height - 5);
    await expect(panel(page), "a press outside closes it").toHaveCount(0);
  }

  await openPanel(page);
  await panel(page).getByRole("button", { name: "Mark all as read" }).click();
  await expect(bell(page)).toHaveAccessibleName("Notifications");
  await expect.poll(unreadRows, "the badge falls at once, the save follows").toBe(0);
  await expect(panel(page).getByText("You're all caught up.")).toBeVisible();
  await panel(page).getByRole("link", { name: "View all notifications" }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(panel(page)).toHaveCount(0);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  contexts.push(phone);
  const touch = await phone.newPage();
  await touch.goto("/clients");
  await bell(touch).tap();
  await expect(panel(touch)).toBeVisible();
  await panel(touch).getByRole("button", { name: /^(Mute|Enable) sounds$/ }).tap();
  await expect(panel(touch)).toBeVisible();
  await bell(touch).tap();
  await expect(panel(touch)).toHaveCount(0);
  expect(errors).toEqual([]);
});
