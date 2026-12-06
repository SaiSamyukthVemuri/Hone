import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eMember, getOwnerPractitionerId, seedNoStudioAuthUser, sql, type E2eSeed } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

const SUMMARY = "/api/notifications/summary";
const SEEN_KEY = "hone:notifications-seen";
const label = (n: number) => (n > 0 ? `Notifications, ${n} unread` : "Notifications");

const ctxs: BrowserContext[] = [];

type Tracked = { page: Page; requests: () => number; responses: () => number; errors: string[] };

function track(page: Page): Tracked {
  let requests = 0;
  let responses = 0;
  const errors: string[] = [];
  page.on("request", (r) => { if (r.url().includes(SUMMARY)) requests++; });
  page.on("response", (r) => { if (r.url().includes(SUMMARY)) responses++; });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { page, requests: () => requests, responses: () => responses, errors };
}

async function openContext(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ viewport });
  ctxs.push(ctx);
  return ctx;
}

async function signedIn(browser: Browser, email: string, viewport = { width: 1440, height: 900 }): Promise<Tracked> {
  const ctx = await openContext(browser, viewport);
  const page = await ctx.newPage();
  const t = track(page);
  await loginByMagicLink(page, email);
  await expect.poll(t.responses, { timeout: 20_000 }).toBe(1);
  return t;
}

const bells = (page: Page) => page.locator('[data-testid="nav-notifications"]');
const labels = (page: Page) => bells(page).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));

async function expectBoth(page: Page, n: number) {
  await expect(bells(page)).toHaveCount(2);
  await expect.poll(() => labels(page), { timeout: 15_000 }).toEqual([label(n), label(n)]);
}

async function pollNow(t: Tracked) {
  const before = t.responses();
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(t.responses, { timeout: 15_000 }).toBe(before + 1);
  await t.page.waitForTimeout(150);
}

async function insertRow(opts: { studioId: string; practitionerId: string | null; type: string; dedupe?: string; title?: string }): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, dedupe_key)
     values ($1, $2, $3, $4, 'synthetic', '/dashboard', $5) returning id`,
    [opts.studioId, opts.practitionerId, opts.type, opts.title ?? `Synthetic ${opts.type}`, opts.dedupe ?? null],
  );
  return row.id;
}

const storedSeen = (page: Page) =>
  page.evaluate((k) => {
    const raw = window.sessionStorage.getItem(k);
    return raw ? (JSON.parse(raw) as { viewer: string | null; seen: string[] }) : null;
  }, SEEN_KEY);

test.afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.close();
});

type World = { seed: E2eSeed; ownerId: string; memberId: string; memberEmail: string };

async function world(): Promise<World> {
  const seed = await seedE2eStudio();
  const m = await seedE2eMember(seed);
  return { seed, ownerId: await getOwnerPractitionerId(seed.studioId), memberId: m.practitionerId, memberEmail: m.email };
}

const studioWide = (w: World, title?: string) => insertRow({ studioId: w.seed.studioId, practitionerId: null, type: "new_booking", title });

test("1. ONE poll per tab at 1440: both bell instances are in the DOM, one request on load, none more without a trigger", async ({ browser }) => {
  const w = await world();
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const member = await signedIn(browser, w.memberEmail);
  for (const t of [owner, member]) {
    await expect(bells(t.page)).toHaveCount(2);
    await expectBoth(t.page, 0);
    await t.page.waitForTimeout(2_500);
    expect(t.requests(), "requests on load plus 2.5 s idle").toBe(1);
  }
});

test("2. exactly ONE poll in flight per tab: six focus events during a slow request leave one request", async ({ browser }) => {
  const w = await world();
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const page = owner.page;
  let inFlight = 0;
  let maxInFlight = 0;
  await page.route(`**${SUMMARY}`, async (route) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 900));
    await route.continue();
    inFlight--;
  });
  const before = owner.requests();
  await page.evaluate(() => { for (let i = 0; i < 6; i++) window.dispatchEvent(new Event("focus")); });
  await expect.poll(owner.responses, { timeout: 15_000 }).toBe(before + 1);
  await page.waitForTimeout(600);
  await page.unroute(`**${SUMMARY}`);
  expect(maxInFlight).toBe(1);
  expect(owner.requests() - before).toBe(1);
});

test("3. the count changes ONCE per event id on BOTH bell instances, with no intermediate value, and the seen set holds each id once", async ({ browser }) => {
  const w = await world();
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const member = await signedIn(browser, w.memberEmail);
  for (const t of [owner, member]) {
    await t.page.evaluate(() => {
      const win = window as unknown as { __log: string[][] };
      win.__log = [[], []];
      document.querySelectorAll('[data-testid="nav-notifications"]').forEach((el, i) => {
        new MutationObserver(() => win.__log[i].push(el.getAttribute("aria-label") ?? "")).observe(el, { attributes: true, attributeFilter: ["aria-label"] });
      });
    });
  }
  const first = await studioWide(w, "Synthetic booking one");
  for (const t of [owner, member]) {
    await pollNow(t);
    await expectBoth(t.page, 1);
    for (let i = 0; i < 3; i++) await pollNow(t);
    await expectBoth(t.page, 1);
  }
  const second = await studioWide(w, "Synthetic booking two");
  for (const t of [owner, member]) {
    await pollNow(t);
    await pollNow(t);
    await expectBoth(t.page, 2);
    const log = await t.page.evaluate(() => (window as unknown as { __log: string[][] }).__log);
    expect(log, "each instance changes exactly once per event, in order").toEqual([[label(1), label(2)], [label(1), label(2)]]);
    const stored = await storedSeen(t.page);
    expect(stored?.viewer).toMatch(/^[0-9a-f]{16}$/);
    expect(stored?.seen.filter((id) => id === first)).toHaveLength(1);
    expect(stored?.seen.filter((id) => id === second)).toHaveLength(1);
  }
});

test("4. role isolation at the data: owner-only and per-recipient rows, and another studio's rows", async ({ browser }) => {
  const w = await world();
  const b = await seedE2eStudio();
  await studioWide(w); await studioWide(w);
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const member = await signedIn(browser, w.memberEmail);
  const ownerB = await signedIn(browser, b.ownerEmail);
  await expectBoth(owner.page, 2); await expectBoth(member.page, 2);

  await insertRow({ studioId: b.studioId, practitionerId: null, type: "new_booking" });
  await pollNow(owner); await pollNow(member); await pollNow(ownerB);
  await expectBoth(owner.page, 2);
  await expectBoth(member.page, 2);
  await expectBoth(ownerB.page, 1);

  await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "card_added", title: "Synthetic card event" });
  await pollNow(owner); await pollNow(member);
  await expectBoth(owner.page, 3);
  await expectBoth(member.page, 2);

  await insertRow({ studioId: w.seed.studioId, practitionerId: w.memberId, type: "appointment_cancelled", dedupe: `appointment_cancelled:${randomUUID()}` });
  await pollNow(owner); await pollNow(member);
  await expectBoth(owner.page, 3);
  await expectBoth(member.page, 3);
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "appointment_cancelled", dedupe: `appointment_cancelled:${randomUUID()}` });
  await pollNow(owner); await pollNow(member);
  await expectBoth(owner.page, 4);
  await expectBoth(member.page, 3);
});

test("5. 503 keeps the last count and backs off; 403 stops polling", async ({ browser }) => {
  const w = await world();
  await studioWide(w);
  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 1);

  await t.page.route(`**${SUMMARY}`, (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"unavailable"}' }));
  await pollNow(t);
  await expectBoth(t.page, 1);
  const after503 = t.requests();
  await t.page.waitForTimeout(3_000);
  expect(t.requests(), "back-off: no further request without a trigger").toBe(after503);
  await t.page.unroute(`**${SUMMARY}`);
  await studioWide(w, "Synthetic after outage");
  await pollNow(t);
  await expectBoth(t.page, 2);

  await t.page.route(`**${SUMMARY}`, (route) => route.fulfill({ status: 403, contentType: "application/json", body: '{"error":"forbidden"}' }));
  await pollNow(t);
  const after403 = t.requests();
  for (let i = 0; i < 3; i++) await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.page.waitForTimeout(1_000);
  expect(t.requests(), "stopped: a focus sends nothing").toBe(after403);
  await expectBoth(t.page, 2);
  expect(t.errors).toEqual([]);
});

test("6. a repeated 401 stops polling only after three; a fourth focus sends nothing", async ({ browser }) => {
  const w = await world();
  const t = await signedIn(browser, w.seed.ownerEmail);
  await t.page.route(`**${SUMMARY}`, (route) => route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"unauthenticated"}' }));
  await pollNow(t); await pollNow(t);
  const two = t.requests();
  await pollNow(t);
  expect(t.requests()).toBe(two + 1);
  const stopped = t.requests();
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.page.waitForTimeout(1_000);
  expect(t.requests()).toBe(stopped);
  expect(t.errors).toEqual([]);
});

test("7. a REAL signed-out request is the middleware redirect: no count is served and the poller stops cleanly instead of parsing it", async ({ browser, request }) => {
  const w = await world();
  await studioWide(w); await studioWide(w);
  const anon = await request.get(SUMMARY, { maxRedirects: 0 });
  expect([307, 401]).toContain(anon.status());
  expect(await anon.text()).not.toContain("unread");

  const nostudio = await seedNoStudioAuthUser();
  const ctx = await openContext(browser, { width: 1440, height: 900 });
  const npage = await ctx.newPage();
  const seenIds = await listMessageIds(nostudio.email);
  await npage.goto("/login");
  await npage.getByLabel("I am using my invited email address").check();
  await npage.locator("#login-email").fill(nostudio.email);
  await npage.getByRole("button", { name: /send magic link/i }).click();
  await npage.goto(await waitForMagicLink(nostudio.email, E2E_APP_ORIGIN, { excludeIds: seenIds }));
  await npage.waitForURL(/no-access|dashboard/, { timeout: 30_000 });
  const res = await ctx.request.get(SUMMARY, { maxRedirects: 0 });
  expect([307, 401, 403]).toContain(res.status());
  expect(await res.text()).not.toContain("unread");

  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 2);
  await t.page.context().clearCookies();
  const seen = await t.page.evaluate(async (url) => {
    const manual = await fetch(url, { cache: "no-store", credentials: "same-origin", redirect: "manual" });
    let followed: { failed: boolean; status: number; contentType: string } = { failed: false, status: 0, contentType: "" };
    try {
      const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
      followed = { failed: false, status: res.status, contentType: res.headers.get("content-type") ?? "" };
    } catch {
      followed = { failed: true, status: 0, contentType: "" };
    }
    return { manualType: manual.type, followed };
  }, SUMMARY);
  expect(seen.manualType).toBe("opaqueredirect");
  expect(seen.followed.failed || /text\/html/.test(seen.followed.contentType), "a followed redirect is never JSON").toBe(true);
  const baseline = t.requests();
  for (let i = 1; i <= 3; i++) {
    await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(t.requests, { timeout: 15_000 }).toBe(baseline + i);
    await t.page.waitForTimeout(300);
  }
  expect(t.requests() - baseline, "three strikes, one request each").toBe(3);
  const stopped = t.requests();
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.page.waitForTimeout(1_000);
  expect(t.requests(), "stopped after the third repeated refusal").toBe(stopped);
  await expectBoth(t.page, 2);
  expect(t.errors).toEqual([]);
});

test("8. a hidden tab sends nothing, and returning to it checks at once", async ({ browser }) => {
  const w = await world();
  const t = await signedIn(browser, w.seed.ownerEmail);
  await t.page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const before = t.requests();
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.page.waitForTimeout(1_500);
  expect(t.requests()).toBe(before);
  await t.page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(t.requests, { timeout: 10_000 }).toBe(before + 1);
});

test("9. sign out, then sign in as someone ELSE in the same tab: the first person's remembered ids are not inherited", async ({ browser }) => {
  const w = await world();
  await studioWide(w); await studioWide(w);
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "card_added" });
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "appointment_cancelled", dedupe: `appointment_cancelled:${randomUUID()}` });
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.memberId, type: "appointment_cancelled", dedupe: `appointment_cancelled:${randomUUID()}` });
  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 4);
  const ownerSeen = await storedSeen(t.page);
  expect(ownerSeen?.seen.length).toBe(4);
  await t.page.getByRole("button", { name: "Open account menu" }).first().click();
  await t.page.getByRole("button", { name: "Sign out" }).first().click();
  await t.page.waitForURL(/\/login/, { timeout: 20_000 });
  expect((await storedSeen(t.page))?.seen).toEqual(ownerSeen!.seen);

  await loginByMagicLink(t.page, w.memberEmail);
  await expect.poll(t.responses, { timeout: 20_000 }).toBeGreaterThan(1);
  await expectBoth(t.page, 3);
  const memberSeen = await storedSeen(t.page);
  expect(memberSeen?.viewer).toMatch(/^[0-9a-f]{16}$/);
  expect(memberSeen?.viewer).not.toBe(ownerSeen?.viewer);
  expect(memberSeen?.seen).toHaveLength(3);
  const ownerOnlyRows = await sql<{ id: string }>(
    `select id from public.practitioner_notifications where studio_id=$1 and (event_type='card_added' or practitioner_id=$2)`,
    [w.seed.studioId, w.ownerId],
  );
  for (const r of ownerOnlyRows) expect(memberSeen?.seen).not.toContain(r.id);
});

test("10. the SERVER number wins: a mark-all-read that LOWERS the count after a poll had raised it shows the lower number at once", async ({ browser }) => {
  const own = await seedE2eStudio();
  const ownOwner = await getOwnerPractitionerId(own.studioId);
  await insertRow({ studioId: own.studioId, practitionerId: null, type: "new_booking" });
  const t = await signedIn(browser, own.ownerEmail);
  await expectBoth(t.page, 1);
  await insertRow({ studioId: own.studioId, practitionerId: null, type: "new_booking" });
  await insertRow({ studioId: own.studioId, practitionerId: ownOwner, type: "card_added" });
  await pollNow(t);
  await expectBoth(t.page, 3);
  const polls = t.responses();
  await t.page.locator('[data-testid="nav-notifications"]:visible').click();
  await t.page.waitForURL(/\/notifications/, { timeout: 20_000 });
  await expectBoth(t.page, 3);
  await t.page.getByRole("button", { name: "Mark all read" }).click();
  await expectBoth(t.page, 0);
  expect(t.responses(), "the lower number came from the server render, not a poll").toBe(polls);
  await pollNow(t);
  await expectBoth(t.page, 0);
  const left = await sql<{ n: string }>("select count(*)::text as n from public.practitioner_notifications where studio_id=$1 and read_at is null", [own.studioId]);
  expect(left[0].n).toBe("0");
});

test("12. a render that repeats the SAME number is still authoritative, and a request that read before the mark-read cannot restore the old count", async ({ browser }) => {
  const w = await world();
  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 0);
  for (let i = 0; i < 5; i++) await studioWide(w, `Synthetic booking ${i}`);
  await pollNow(t);
  await expectBoth(t.page, 5);
  await t.page.locator('[data-testid="nav-notifications"]:visible').click();
  await t.page.waitForURL(/\/notifications/, { timeout: 20_000 });
  await t.page.getByRole("button", { name: "Mark all read" }).click();
  await expectBoth(t.page, 0);

  for (let i = 0; i < 3; i++) await studioWide(w, `Synthetic later booking ${i}`);
  const answered = t.responses();
  await t.page.reload();
  await expectBoth(t.page, 3);
  await expect.poll(t.responses, { timeout: 15_000 }).toBe(answered + 1);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let readBeforeMarkRead = false;
  await t.page.route(`**${SUMMARY}`, async (route) => {
    const res = await route.fetch();
    readBeforeMarkRead = true;
    await held;
    await route.fulfill({ response: res });
  });
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => readBeforeMarkRead, { timeout: 15_000 }).toBe(true);
  await t.page.getByRole("button", { name: "Mark all read" }).click();
  await expectBoth(t.page, 0);
  release();
  await t.page.waitForTimeout(1_500);
  await expectBoth(t.page, 0);
  const left = await sql<{ n: string }>("select count(*)::text as n from public.practitioner_notifications where studio_id=$1 and read_at is null", [w.seed.studioId]);
  expect(left[0].n).toBe("0");
  await t.page.unroute(`**${SUMMARY}`);
});

test("11. at 390 px both bell instances are in the DOM, one request on load, and the count updates once on both", async ({ browser }) => {
  const w = await world();
  await studioWide(w);
  const t = await signedIn(browser, w.seed.ownerEmail, { width: 390, height: 844 });
  await expect(bells(t.page)).toHaveCount(2);
  await t.page.waitForTimeout(2_000);
  expect(t.requests()).toBe(1);
  const before = (await labels(t.page))[0];
  expect((await labels(t.page))[1]).toBe(before);
  await studioWide(w, "Synthetic phone booking");
  await pollNow(t);
  const after = await labels(t.page);
  expect(before).toBe(label(1));
  expect(after).toEqual([label(2), label(2)]);
  await expect(t.page.locator('[data-testid="nav-notifications"]:visible')).toHaveCount(1);
});
