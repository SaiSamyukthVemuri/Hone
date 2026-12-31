import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getOwnerPractitionerId, getTimedBlocksByNote, seedConfirmedAppointment, seedE2eClient, seedE2eDraftElectrolysisSession, seedE2eStudio, setStudioTimezone, sql, type E2eSeed } from "./helpers/seed";

// British Columbia stays at UTC-7 all year since March 2026. A browser that has not learned this shows its winter hours one hour early.
// Here the browser gets the rules of Los Angeles, which are the old rules of Vancouver. Every hour below is worked out by hand from UTC-7.
const TZ = "America/Vancouver";
const HOUR = 3_600_000;
const winterDay = () => {
  const now = new Date();
  return `${now.getUTCFullYear() + (now.getUTCMonth() === 0 && now.getUTCDate() < 5 ? 0 : 1)}-01-20`;
};
const at = (day: string, time: string) => new Date(Date.parse(`${day}T${time}:00.000Z`) + 7 * HOUR).toISOString();
const clock = (iso: string) => {
  const local = new Date(Date.parse(iso) - 7 * HOUR);
  const h = local.getUTCHours();
  return `${h % 12 || 12}:${String(local.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const same = async (text: Promise<string | null>) => ((await text) ?? "").replace(/\s/g, " ");

test.use({ timezoneId: "America/Los_Angeles", viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript((zone) => {
    const Native = Intl.DateTimeFormat;
    const old = (o?: Intl.DateTimeFormatOptions) => (o?.timeZone === zone ? { ...o, timeZone: "America/Los_Angeles" } : o);
    Intl.DateTimeFormat = new Proxy(Native, {
      construct: (_t, [l, o]) => new Native(l, old(o)),
      apply: (_t, _s, [l, o]) => new Native(l, old(o)),
    });
    for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
      const native = Date.prototype[name];
      Date.prototype[name] = function (this: Date, l?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) {
        return native.call(this, l, old(o));
      };
    }
  }, TZ);
});

async function studio(): Promise<E2eSeed> {
  const seed = await seedE2eStudio();
  await setStudioTimezone(seed.studioId, TZ);
  return seed;
}

async function hasOldRules(page: Page, day: string) {
  const shown = await page.evaluate(([iso, zone]) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date(iso)), [at(day, "10:15"), TZ] as const);
  expect(shown.replace(/\s/g, " "), "this browser itself has the old rules").toBe("9:15 AM");
}

test("the calendar shows a visit at the studio's hour, and a typed time moves it to that hour", async ({ page }) => {
  const day = winterDay();
  const seed = await studio();
  const { clientId } = await seedE2eClient(seed);
  const id = await seedConfirmedAppointment(seed.studioId, await getOwnerPractitionerId(seed.studioId), clientId, at(day, "10:15"), at(day, "11:15"));
  await loginAsOwner(page, seed);
  await page.goto(`/calendar?view=day&day=${day}`);
  await hasOldRules(page, day);
  await expect(page.locator('button[title*="10:15"]').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('button[title*="09:15"], button[title*="9:15"]')).toHaveCount(0);

  await page.goto(`/calendar/${id}`);
  await expect(page.getByRole("main")).toContainText(/10:15\sAM/);
  await page.getByRole("button", { name: "Move appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "Move appointment" });
  await dialog.getByRole("button", { name: "Custom time" }).click();
  await dialog.locator('input[type="date"]').fill(day);
  await dialog.locator('input[type="time"]').fill("14:20");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: /^Move appointment$/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  const [moved] = await sql<{ starts_at: string }>("select starts_at from public.appointments where id = $1", [id]);
  expect(new Date(moved.starts_at).toISOString()).toBe(at(day, "14:20"));
  await page.goto(`/calendar/${id}`);
  await expect(page.getByRole("main")).toContainText(/2:20\sPM/);
});

test("a new note leaves blocked time where it is, and a typed start is the studio's hour", async ({ page }) => {
  const day = winterDay();
  const seed = await studio();
  const note = `clock-${randomUUID().slice(0, 8)}`;
  await sql("insert into public.studio_timed_blocks (studio_id, starts_at, ends_at, category, private_note) values ($1, $2, $3, 'lunch', $4)",
    [seed.studioId, at(day, "13:00"), at(day, "14:00"), note]);
  const stored = async (n: string) => (await getTimedBlocksByNote(seed.studioId, n)).map((b) => [new Date(b.starts_at).toISOString(), new Date(b.ends_at).toISOString()]);
  await loginAsOwner(page, seed);
  const open = async () => {
    await page.goto(`/calendar?view=day&day=${day}`);
    await page.getByRole("button", { name: /lunch/i }).first().click();
    return page.getByRole("dialog", { name: "Blocked time" });
  };
  let drawer = await open();
  await hasOldRules(page, day);
  await expect(drawer.getByLabel("Start", { exact: true })).toHaveValue("13:00");
  await expect(drawer.getByLabel("End", { exact: true })).toHaveValue("14:00");
  await drawer.getByLabel(/Private note/).fill(`${note}-new`);
  await drawer.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => stored(`${note}-new`)).toEqual([[at(day, "13:00"), at(day, "14:00")]]);
  drawer = await open();
  await drawer.getByLabel("Start", { exact: true }).fill("13:30");
  await drawer.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => stored(`${note}-new`)).toEqual([[at(day, "13:30"), at(day, "14:00")]]);
});

test("a chart shows and saves its start at the studio's hour", async ({ page }) => {
  const seed = await studio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const day = new Date(Date.now() - 31 * HOUR).toISOString().slice(0, 10);
  await sql("update public.sessions set started_at = $2 where id = $1", [sessionId, at(day, "10:15")]);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  const line = page.locator("[data-recorded-start-line]");
  await expect(line).toContainText(/10:15\sAM/, { timeout: 20_000 });
  await line.getByRole("button", { name: "Edit time" }).click();
  const field = page.getByLabel("Session start", { exact: true });
  await expect(field).toHaveValue(`${day}T10:15`);
  await field.fill(`${day}T08:40`);
  await page.locator("div").filter({ has: field }).getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(line).toContainText(/8:40\sAM/, { timeout: 20_000 });
  const [saved] = await sql<{ started_at: string }>("select started_at from public.sessions where id = $1", [sessionId]);
  expect(new Date(saved.started_at).toISOString()).toBe(at(day, "08:40"));
});

test("the last public booking step names both visits of one day at the studio's hours", async ({ page }) => {
  const seed = await studio();
  await sql("update public.studios set booking_steps_v6_enabled = true where id = $1", [seed.studioId]);
  const clientId = randomUUID();
  await sql("insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E Clock Client',$3)", [clientId, seed.studioId, `clock-${clientId.slice(0, 8)}@harness.local`]);
  await sql("insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) values ($1,$2,'submitted', now())", [seed.studioId, clientId]);
  const raw = randomBytes(32).toString("base64url");
  await sql("insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')",
    [seed.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")]);
  await page.context().addCookies([{ name: "hone_portal_session", value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);

  await page.goto(`/book/${seed.slug}/visit`);
  // Constraint: today has no noon slot once the studio's noon has passed, so the visit is on the next day.
  await page.getByRole("button", { name: /^[A-Z][a-z]+day, [A-Z][a-z]+ \d+$/ }).nth(1).click();
  const noon = page.locator("button[aria-pressed]").filter({ hasText: /^12:00/ }).first();
  await expect(noon).toBeVisible({ timeout: 20_000 });
  await noon.click();
  await page.getByRole("button", { name: "Reserve this time" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
  const [held] = await sql<{ starts_at: string }>("select starts_at from public.public_booking_holds where client_id = $1 and released_at is null", [clientId]);
  const start = new Date(held.starts_at).toISOString();
  const day = new Date(Date.parse(start) - 7 * HOUR).toISOString().slice(0, 10);
  await seedConfirmedAppointment(seed.studioId, await getOwnerPractitionerId(seed.studioId), clientId, at(day, "22:30"), at(day, "23:30"));

  await page.getByLabel(/My health information is accurate/).check();
  const policy = page.getByLabel(/booking policy/);
  if (await policy.count()) await policy.check();
  await page.getByRole("button", { name: "Confirm booking" }).click();
  const lines = page.getByTestId("same-day-warning").getByRole("listitem");
  await expect(lines).toHaveCount(2, { timeout: 20_000 });
  expect(await same(lines.nth(0).textContent())).toContain(clock(start));
  expect(await same(lines.nth(1).textContent())).toContain("10:30 PM");
});
