import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedConfirmedAppointment, seedE2eClient, seedE2eIntake, seedE2eOverdueDisinfectant, seedE2eStudio, seedE2eMember, getOwnerPractitionerId, seedNoStudioAuthUser, sql, type E2eSeed } from "./helpers/seed";
import { expectPathRefused, signInAsDesk } from "./helpers/desk";
import { loginByMagicLink } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

// HON-106 PR 1: the live bell count, proven with real sessions against the real summary route and real RLS.
//
// WHAT IS PROVEN (synthetic data only, a local stack):
//   * ONE poll per tab: the header renders the bell twice (both instances are in the DOM at 1440 and at 390), the provider is mounted once,
//     so a page load sends exactly one /api/notifications/summary request, and six focus events during a slow request still leave exactly
//     one in flight
//   * BOTH bell instances show the same number, and it changes ONCE per event id (never through intermediate values)
//   * role and studio isolation at the data: an owner's count includes studio-wide and owner-only rows; a non-owner's does not; a
//     per-recipient cancellation counts only for its recipient; another studio's rows count for nobody here
//   * failures: 503 keeps the last count and backs off; 403 stops polling; a repeated 401 stops it; a REAL signed-out (cookies gone)
//     request is the middleware redirect and the poller stops cleanly on it, without a page error
//   * a hidden tab sends nothing
//   * sign out, then sign in as someone ELSE in the same tab: the remembered seen set is not inherited
//
// HOW A POLL IS TRIGGERED: the machine's own "returned" rule (the tab regained focus) checks immediately, so a `focus` event stands in for
// waiting out the 30 s interval. The interval and back-off arithmetic are proved in tests/lib/notifications/live-poller.test.ts.
//
// NOT COVERED HERE: a receptionist session. A receptionist has no practitioner row, so the middleware refuses it exactly as it refuses the
// signed-in user with no studio used below; the receptionist role itself is not seeded by this lane.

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
  // the provider's first poll: one request, answered
  await expect.poll(t.responses, { timeout: 20_000 }).toBe(1);
  return t;
}

const bells = (page: Page) => page.locator('[data-testid="nav-notifications"]');
const labels = (page: Page) => bells(page).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));

async function openNotifications(page: Page) {
  await page.locator('[data-testid="nav-notifications"]:visible').click();
  await page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "View all notifications" }).click();
}

/** Both bell instances are in the DOM and show the same label. */
async function expectBoth(page: Page, n: number) {
  await expect(bells(page)).toHaveCount(2);
  await expect.poll(() => labels(page), { timeout: 15_000 }).toEqual([label(n), label(n)]);
}

/** One poll, the way the machine's own rule asks for one: the tab regained focus. Resolves when the answer arrived. */
async function pollNow(t: Tracked) {
  const before = t.responses();
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(t.responses, { timeout: 15_000 }).toBe(before + 1);
  await t.page.waitForTimeout(150); // let React apply the answer
}

async function insertRow(opts: { studioId: string; practitionerId: string | null; type: string; dedupe?: string; title?: string; href?: string | null; appointmentId?: string; clientId?: string }): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, dedupe_key, appointment_id, client_id)
     values ($1, $2, $3, $4, 'synthetic', $6, $5, $7, $8) returning id`,
    [opts.studioId, opts.practitionerId, opts.type, opts.title ?? `Synthetic ${opts.type}`, opts.dedupe ?? null, opts.href === undefined ? "/dashboard" : opts.href, opts.appointmentId ?? null, opts.clientId ?? null],
  );
  return row.id;
}

const storedSeen = (page: Page) =>
  page.evaluate((k) => {
    const raw = window.sessionStorage.getItem(k);
    return raw ? (JSON.parse(raw) as { viewer: string | null; seen: string[] }) : null;
  }, SEEN_KEY);

// Each case sets up its OWN state (studio, members, rows, sessions) and the cases are independent (no serial mode), so one failure can never
// hide another.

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
    for (let i = 0; i < 3; i++) await pollNow(t); // the same row returned again and again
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

  // (a) another studio's studio-wide row counts for nobody in studio A, and does count for studio B's own owner
  await insertRow({ studioId: b.studioId, practitionerId: null, type: "new_booking" });
  await pollNow(owner); await pollNow(member); await pollNow(ownerB);
  await expectBoth(owner.page, 2);
  await expectBoth(member.page, 2);
  await expectBoth(ownerB.page, 1);

  // (b) an OWNER-ONLY event (card on file, targeted at the owner) counts for the owner and not for a non-owner practitioner
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "card_added", title: "Synthetic card event" });
  await pollNow(owner); await pollNow(member);
  await expectBoth(owner.page, 3);
  await expectBoth(member.page, 2);

  // (c) a per-recipient cancellation counts only for its recipient
  await insertRow({ studioId: w.seed.studioId, practitionerId: w.memberId, type: "appointment_cancelled", dedupe: `appointment_cancelled:${randomUUID()}` });
  await pollNow(owner); await pollNow(member);
  await expectBoth(owner.page, 3); // another practitioner's recipient row never counts for the owner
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

  // 503: the last count stays; the machine waits (no request without a trigger inside 3 s), and a good answer later recovers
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

  // 403: stops for good
  await t.page.route(`**${SUMMARY}`, (route) => route.fulfill({ status: 403, contentType: "application/json", body: '{"error":"forbidden"}' }));
  await pollNow(t);
  const after403 = t.requests();
  for (let i = 0; i < 3; i++) await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.page.waitForTimeout(1_000);
  expect(t.requests(), "stopped: a focus sends nothing").toBe(after403);
  await expectBoth(t.page, 2); // the last count is kept, nothing is blanked
  expect(t.errors).toEqual([]);
});

test("6. a repeated 401 stops polling only after three; a fourth focus sends nothing", async ({ browser }) => {
  const w = await world();
  const t = await signedIn(browser, w.seed.ownerEmail);
  await t.page.route(`**${SUMMARY}`, (route) => route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"unauthenticated"}' }));
  await pollNow(t); await pollNow(t);
  const two = t.requests();
  await pollNow(t); // the third strike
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
  // signed out, no cookies: the route is refused before it runs
  const anon = await request.get(SUMMARY, { maxRedirects: 0 });
  expect([307, 401]).toContain(anon.status());
  expect(await anon.text()).not.toContain("unread");

  // a signed-in user with NO studio (a receptionist has no practitioner row either): the middleware redirect, not a count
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

  // the session vanishes under an open page (cookies cleared): the poller meets the real middleware redirect three times and stops
  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 2);
  await t.page.context().clearCookies();
  // WHY the poller asks with redirect:"manual": signed out, the middleware answers with a redirect. A manual fetch sees an opaque
  // redirect (a definite "not signed in" answer). A default fetch would FOLLOW it: it either fails at the network layer (a redirect to
  // another origin) or lands on the login page's HTML with status 200. Neither is a summary a poller could parse, so without "manual"
  // it could only ever call the answer a transient failure, and retry forever instead of stopping.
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
  // an opaque redirect may not surface as a `response` event, so wait on the REQUEST each strike sends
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
  await expectBoth(t.page, 2); // the last count stays; nothing was parsed from a redirect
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
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus"))); // a focus while hidden must not send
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
  await expectBoth(t.page, 4); // two studio-wide, the card event, the owner's own cancellation
  const ownerSeen = await storedSeen(t.page);
  expect(ownerSeen?.seen.length).toBe(4);
  await t.page.getByRole("button", { name: "Open account menu" }).first().click();
  await t.page.getByRole("button", { name: "Sign out" }).first().click();
  await t.page.waitForURL(/\/login/, { timeout: 20_000 });
  // the same tab still holds the first person's set
  expect((await storedSeen(t.page))?.seen).toEqual(ownerSeen!.seen);

  await loginByMagicLink(t.page, w.memberEmail);
  await expect.poll(t.responses, { timeout: 20_000 }).toBeGreaterThan(1);
  await expectBoth(t.page, 3); // two studio-wide and their own recipient cancellation
  const memberSeen = await storedSeen(t.page);
  expect(memberSeen?.viewer).toMatch(/^[0-9a-f]{16}$/);
  expect(memberSeen?.viewer).not.toBe(ownerSeen?.viewer);
  expect(memberSeen?.seen).toHaveLength(3);
  // rows only the owner can see are not in the new person's set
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
  await expectBoth(t.page, 3); // the POLL raised it above the server-rendered 1
  const polls = t.responses();
  await openNotifications(t.page);
  await t.page.waitForURL(/\/notifications/, { timeout: 20_000 });
  await expectBoth(t.page, 3);
  await t.page.route(`**${SUMMARY}`, (route) => route.abort());
  await t.page.getByRole("button", { name: "Mark all as read" }).click();
  await expectBoth(t.page, 0);
  expect(t.responses(), "the lower number did not need a poll").toBe(polls);
  await t.page.unroute(`**${SUMMARY}`);
  await pollNow(t);
  await expectBoth(t.page, 0);
  const left = await sql<{ n: string }>("select count(*)::text as n from public.practitioner_notifications where studio_id=$1 and read_at is null", [own.studioId]);
  expect(left[0].n).toBe("0");
});

test("12. a render that repeats the SAME number is still authoritative, and a request that read before the mark-read cannot restore the old count", async ({ browser }) => {
  // ZERO start: the shell renders with 0 unread, a poll raises it to 5, mark-all-read renders 0 AGAIN (the number did not change)
  const w = await world();
  const t = await signedIn(browser, w.seed.ownerEmail);
  await expectBoth(t.page, 0);
  for (let i = 0; i < 5; i++) await studioWide(w, `Synthetic booking ${i}`);
  await pollNow(t);
  await expectBoth(t.page, 5);
  await openNotifications(t.page);
  await t.page.waitForURL(/\/notifications/, { timeout: 20_000 });
  await t.page.getByRole("button", { name: "Mark all as read" }).click();
  await expectBoth(t.page, 0); // 0 -> 5 (poll) -> 0 (server render, same number as the first render)

  await pollNow(t); // the question that follows every save is answered before the next step counts answers

  // A PROBE IN FLIGHT ACROSS the mark-read: the request reads the database BEFORE the mark-read, and its answer arrives AFTER the fresh render.
  for (let i = 0; i < 3; i++) await studioWide(w, `Synthetic later booking ${i}`);
  const answered = t.responses();
  await t.page.reload(); // the page now lists the new rows (and the button); the shell renders with 3
  await expectBoth(t.page, 3);
  // the fresh provider's own first poll must have settled before the held one is armed, or it is the request still in flight
  await expect.poll(t.responses, { timeout: 15_000 }).toBe(answered + 1);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let readBeforeMarkRead = false;
  await t.page.route(`**${SUMMARY}`, async (route) => {
    const res = await route.fetch(); // reads NOW: unread = 3
    readBeforeMarkRead = true;
    await held; // ...and is delivered only after the mark-read has rendered
    await route.fulfill({ response: res });
  });
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => readBeforeMarkRead, { timeout: 15_000 }).toBe(true);
  await t.page.getByRole("button", { name: "Mark all as read" }).click();
  await expectBoth(t.page, 0);
  release();
  await t.page.waitForTimeout(1_500);
  await expectBoth(t.page, 0); // the stale answer (3) did not come back
  const left = await sql<{ n: string }>("select count(*)::text as n from public.practitioner_notifications where studio_id=$1 and read_at is null", [w.seed.studioId]);
  expect(left[0].n).toBe("0");
  await t.page.unroute(`**${SUMMARY}`);
});

test("15. opening ONE notification marks only that one read, for the whole studio, with no blanket clear", async ({ browser }) => {
  const w = await world();
  const tag = randomUUID().slice(0, 8);
  const opened = await studioWide(w, `Synthetic opened ${tag}`);
  const other = await studioWide(w, `Synthetic other ${tag}`);
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const member = await signedIn(browser, w.memberEmail);
  await expectBoth(owner.page, 2);

  await owner.page.goto("/notifications");
  await owner.page.getByRole("link", { name: new RegExp(`Unread\\. Synthetic opened ${tag}`) }).click();
  await expect(owner.page, "it has no record, so it opens its own details").toHaveURL(new RegExp(`/notifications/${opened}$`));
  await expect(owner.page.getByRole("heading", { name: `Synthetic opened ${tag}` })).toBeVisible();
  await expect(owner.page.getByRole("article")).toContainText("synthetic");
  await expectBoth(owner.page, 1);

  const rows = await sql<{ id: string; read: boolean }>(
    "select id, read_at is not null as read from public.practitioner_notifications where id = any($1::uuid[])",
    [[opened, other]],
  );
  expect(Object.fromEntries(rows.map((r) => [r.id, r.read]))).toEqual({ [opened]: true, [other]: false });

  await pollNow(member);
  await expectBoth(member.page, 1);

  await owner.page.goto("/notifications");
  await expect(owner.page.getByRole("link", { name: new RegExp(`Unread\\. Synthetic other ${tag}`) })).toHaveCount(1);
  await expect(owner.page.getByRole("link", { name: new RegExp(`Synthetic opened ${tag}`) })).toHaveCount(1);
  await expect(owner.page.getByRole("link", { name: new RegExp(`Unread\\. Synthetic opened ${tag}`) })).toHaveCount(0);
  for (const t of [owner, member]) expect(t.errors).toEqual([]);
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
  // exactly one of the two is the visible one
  await expect(t.page.locator('[data-testid="nav-notifications"]:visible')).toHaveCount(1);
});

test("13. a new event raises ONE dismissible toast per tab; it dismisses from the keyboard, stays gone across polls and a reload, and clears when the items are read elsewhere", async ({ browser }) => {
  const w = await world();
  const owner = await signedIn(browser, w.seed.ownerEmail);
  const member = await signedIn(browser, w.memberEmail);
  const toast = (p: Page) => p.getByTestId("notification-toast");
  const words = (p: Page) => toast(p).locator("p");
  for (const t of [owner, member]) await expect(toast(t.page)).toHaveCount(0);

  await studioWide(w, "Synthetic toast one");
  for (const t of [owner, member]) {
    await pollNow(t);
    await expect(t.page.getByTestId("notification-toast-region")).toHaveCount(1);
    await expect(words(t.page)).toHaveText("1 new notification");
    await pollNow(t);
    await expect(toast(t.page)).toHaveCount(1);
    await expect(words(t.page)).toHaveText("1 new notification");
  }

  await owner.page.getByRole("button", { name: "Dismiss new notifications" }).focus();
  await owner.page.keyboard.press("Enter");
  await expect(toast(owner.page)).toHaveCount(0);
  for (let i = 0; i < 2; i++) await pollNow(owner);
  await expect(toast(owner.page)).toHaveCount(0);
  const before = owner.responses();
  await owner.page.reload();
  await expect.poll(owner.responses, { timeout: 20_000 }).toBeGreaterThan(before);
  await pollNow(owner);
  await expect(toast(owner.page)).toHaveCount(0);

  await studioWide(w, "Synthetic toast two");
  await pollNow(owner);
  await expect(words(owner.page)).toHaveText("1 new notification");
  await pollNow(member);
  await expect(words(member.page)).toHaveText("2 new notifications");

  await openNotifications(owner.page);
  await expect(owner.page).toHaveURL(/\/notifications$/);
  await expect(toast(owner.page)).toHaveCount(0);
  await studioWide(w, "Synthetic toast three");
  await pollNow(owner);
  await expect(owner.page.getByText("Synthetic toast three"), "an event that arrives while the list is open appears in it").toBeVisible({ timeout: 15_000 });
  await expect(toast(owner.page)).toHaveCount(0);
  await owner.page.getByRole("button", { name: "Mark all as read" }).click();
  await expectBoth(owner.page, 0);
  await pollNow(member);
  await expect(toast(member.page)).toHaveCount(0);
  for (const t of [owner, member]) expect(t.errors).toEqual([]);
});

test("14. at 390 px a showing toast leaves the mobile calendar's add button clear and clickable", async ({ browser }) => {
  const w = await world();
  const owner = await signedIn(browser, w.seed.ownerEmail, { width: 390, height: 844 });
  const settled = owner.responses();
  await owner.page.goto("/calendar?view=week&layout=grid");
  await expect.poll(owner.responses, { timeout: 20_000 }).toBeGreaterThan(settled);
  const add = owner.page.getByRole("button", { name: "Add appointment or block time" });
  await expect(add).toBeVisible();

  await studioWide(w, "Synthetic phone toast");
  await pollNow(owner);
  const toast = owner.page.getByTestId("notification-toast");
  await expect(toast).toBeVisible();

  const a = await add.boundingBox();
  const t = await toast.boundingBox();
  expect(a && t, "both are laid out").toBeTruthy();
  const overlaps = a!.x < t!.x + t!.width && t!.x < a!.x + a!.width && a!.y < t!.y + t!.height && t!.y < a!.y + a!.height;
  expect(overlaps, "the toast does not cover the add button").toBe(false);

  await add.click();
  await expect(owner.page.getByRole("dialog", { name: "Choose action for selected time" })).toBeVisible();
  await expect(toast).toBeVisible();
  expect(owner.errors).toEqual([]);
});

const panelOf = (page: Page) => page.getByRole("dialog", { name: "Notifications" });
const rowLink = (scope: Page | ReturnType<typeof panelOf>, id: string) => scope.locator(`a[href="/notifications/${id}"]`);
const isRead = async (id: string) => (await sql<{ read: boolean }>("select read_at is not null as read from public.practitioner_notifications where id=$1", [id]))[0].read;
const day = 86_400_000;

async function visitOf(w: World, clientId: string, inDays: number): Promise<string> {
  const start = Date.now() + inDays * day;
  return seedConfirmedAppointment(w.seed.studioId, w.ownerId, clientId, new Date(start).toISOString(), new Date(start + 3_600_000).toISOString());
}
async function calendarUrl(appointmentId: string): Promise<string> {
  const [r] = await sql<{ d: string }>("select to_char(a.starts_at at time zone s.timezone, 'YYYY-MM-DD') as d from public.appointments a join public.studios s on s.id=a.studio_id where a.id=$1", [appointmentId]);
  return `/calendar/${appointmentId}?view=day&day=${r.d}`;
}
async function openPanel(page: Page) {
  await page.locator('[data-testid="nav-notifications"]:visible').click();
  await expect(panelOf(page)).toBeVisible();
}

type Case = { name: string; id: string; url: string; sees?: string };

async function everyType(w: World): Promise<Case[]> {
  const studioId = w.seed.studioId;
  const { clientId } = await seedE2eClient(w.seed);
  const [client] = await sql<{ name: string }>("select name from public.clients where id=$1", [clientId]);
  const booked = await visitOf(w, clientId, 5);
  const cancelled = await visitOf(w, clientId, 6);
  const before = await visitOf(w, clientId, 7);
  const after = await visitOf(w, clientId, 12);
  await sql("update public.appointments set status='cancelled', cancelled_at=now() where id=any($1::uuid[])", [[cancelled, before]]);
  await sql("update public.appointments set rescheduled_to_appointment_id=$2 where id=$1", [before, after]);
  const intakeId = await seedE2eIntake(studioId, clientId, "submitted");
  const entry = async (name: string) =>
    (await sql<{ id: string }>("insert into public.new_client_waitlist_entries (studio_id, name, email) values ($1,$2,$3) returning id", [studioId, name, `waiting-${randomUUID().slice(0, 8)}@harness.local`]))[0].id;
  const declined = await entry("Synthetic Declined");
  const leaving = await entry("Synthetic Leaving");
  const [invitation] = await sql<{ id: string }>(
    "insert into public.new_client_waitlist_invitations (studio_id, entry_id, token_hash, expires_at, issued_by_practitioner_id) values ($1,$2,$3, now() + interval '1 day', $4) returning id",
    [studioId, declined, (randomUUID() + randomUUID()).replace(/-/g, ""), w.ownerId],
  );
  await sql("insert into public.waitlist_followups (studio_id, entry_id, invitation_id, kind) values ($1,$2,$3,'decline')", [studioId, declined, invitation.id]);
  const [withdrawal] = await sql<{ id: string }>("insert into public.waitlist_followups (studio_id, entry_id, kind) values ($1,$2,'withdrawal') returning id", [studioId, leaving]);

  const row = (type: string, more: Partial<Parameters<typeof insertRow>[0]> = {}) => insertRow({ studioId, practitionerId: null, type, ...more });
  const billing = `/clients/${clientId}?tab=billing`;
  // Constraint: neighbours never share an address, so the address check waits for each row's own navigation.
  return [
    { name: "new booking", id: await row("new_booking", { appointmentId: booked, clientId, href: `/calendar/${booked}` }), url: await calendarUrl(booked), sees: client.name },
    { name: "cancelled", id: await row("appointment_cancelled", { practitionerId: w.ownerId, appointmentId: cancelled, clientId }), url: await calendarUrl(cancelled), sees: client.name },
    { name: "rescheduled, to where the visit is now", id: await row("appointment_rescheduled", { appointmentId: before, clientId }), url: await calendarUrl(after), sees: client.name },
    { name: "intake", id: await row("intake_submitted", { clientId, href: `/clients/${clientId}/intake` }), url: `/clients/${clientId}/intake?intake=${intakeId}` },
    { name: "card added", id: await row("card_added", { practitionerId: w.ownerId, clientId }), url: billing },
    { name: "new booking stored with the old client link", id: await row("new_booking", { appointmentId: booked, clientId, href: `/clients/${clientId}` }), url: await calendarUrl(booked), sees: client.name },
    { name: "card replaced", id: await row("card_replaced", { practitionerId: w.ownerId, clientId }), url: billing },
    { name: "waitlist offer declined", id: await row("waitlist_offer_declined", { dedupe: `waitlist-decline:${invitation.id}`, href: "/waitlist" }), url: `/waitlist?section=waiting#entry-${declined}`, sees: "Synthetic Declined" },
    { name: "waitlist withdrawal", id: await row("waitlist_withdrawal_requested", { dedupe: `waitlist-withdrawal:${withdrawal.id}`, href: "/waitlist" }), url: `/waitlist?section=waiting#entry-${leaving}`, sees: "Synthetic Leaving" },
    { name: "a type this page does not know", id: await row("synthetic_future_type", { href: "/calendar" }), url: "/calendar" },
  ];
}

for (const [device, width, height, touch] of [["desktop", 1440, 900, false], ["iPad", 820, 1180, true], ["iPhone", 390, 844, true]] as const) {
  test(`16. every notification type opens its own record from the bell: ${device}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const w = await world();
    const cases = await everyType(w);
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    ctxs.push(ctx);
    const page = await ctx.newPage();
    const { errors } = track(page);
    await loginByMagicLink(page, w.seed.ownerEmail);
    let left = cases.length;
    await expectBoth(page, left);
    for (const c of cases) {
      await openPanel(page);
      const link = rowLink(panelOf(page), c.id);
      await expect(link).toBeVisible();
      if (left === cases.length) {
        const tick = (await panelOf(page).getByRole("button", { name: /^Mark as read: / }).first().boundingBox())!;
        expect(Math.min(tick.width, tick.height), "a comfortable target").toBeGreaterThanOrEqual(44);
        await page.screenshot({ path: test.info().outputPath(`unread-${width}.png`) });
      }
      if (touch) await link.tap();
      else await link.click();
      await expect(page, c.name).toHaveURL(new RegExp(`${c.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), { timeout: 30_000 });
      await expect(panelOf(page), "the panel closed").toHaveCount(0);
      if (c.sees) await expect(page.locator("main").getByText(c.sees).filter({ visible: true }).first(), c.name).toBeVisible({ timeout: 20_000 });
      await expectBoth(page, --left);
      await expect.poll(() => isRead(c.id), { message: c.name }).toBe(true);
    }
    await openPanel(page);
    await expect(panelOf(page).getByText("You're all caught up.")).toBeVisible();
    await panelOf(page).getByRole("link", { name: "View all notifications" }).click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.locator('li a[href^="/notifications/"]'), "history keeps every one").toHaveCount(cases.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`history-${width}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("17. gone, another studio's and owner-only notifications explain themselves and show nothing they should not", async ({ browser }) => {
  const w = await world();
  const { clientId } = await seedE2eClient(w.seed);
  const visit = await visitOf(w, clientId, 5);
  const gone = await insertRow({ studioId: w.seed.studioId, practitionerId: null, type: "new_booking", title: "Synthetic gone", appointmentId: visit, clientId, href: `/calendar/${visit}` });
  await sql("delete from public.appointments where id=$1", [visit]);
  const card = await insertRow({ studioId: w.seed.studioId, practitionerId: w.ownerId, type: "card_added", title: "Synthetic card", clientId });
  const b = await seedE2eStudio();
  const { clientId: clientB } = await seedE2eClient(b);
  const visitB = await seedConfirmedAppointment(b.studioId, await getOwnerPractitionerId(b.studioId), clientB, new Date(Date.now() + 5 * day).toISOString(), new Date(Date.now() + 5 * day + 3_600_000).toISOString());
  const foreign = await insertRow({ studioId: b.studioId, practitionerId: null, type: "new_booking", title: "Synthetic foreign" });
  const crossed = await insertRow({ studioId: w.seed.studioId, practitionerId: null, type: "new_booking", title: "Synthetic crossed", href: "https://example.test/away" });
  await sql("update public.practitioner_notifications set href=$2, event_type='synthetic_future_type' where id=$1", [crossed, `/calendar/${visitB}`]);

  const owner = await signedIn(browser, w.seed.ownerEmail);
  await openPanel(owner.page);
  await rowLink(panelOf(owner.page), gone).click();
  await expect(owner.page).toHaveURL(new RegExp(`/notifications/${gone}$`));
  await expect(owner.page.getByRole("heading", { name: "Synthetic gone" })).toBeVisible();
  await expect(owner.page.getByText("The record this was about is not available any more.")).toBeVisible();
  await owner.page.goto(`/notifications/${crossed}`);
  await expect(owner.page.getByText("The record this was about is not available any more.")).toBeVisible();

  const refused = async (page: Page, id: string, title: string) => {
    await page.goto(`/notifications/${id}`);
    await expect(page.getByRole("heading", { name: "This notification is not available" })).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
  };
  await refused(owner.page, foreign, "Synthetic foreign");
  await refused(owner.page, randomUUID(), "Synthetic");
  expect(await isRead(foreign)).toBe(false);

  const member = await signedIn(browser, w.memberEmail);
  await refused(member.page, card, "Synthetic card");
  await openPanel(member.page);
  await expect(rowLink(panelOf(member.page), card)).toHaveCount(0);

  const deskPage = await (await openContext(browser, { width: 1440, height: 900 })).newPage();
  await signInAsDesk(deskPage, w.seed);
  await expectPathRefused(deskPage, `/notifications/${crossed}`);
  for (const t of [owner, member]) expect(t.errors).toEqual([]);
});

test("18. marking one read: no navigation, both tabs, a failed save, a dropped connection, a refresh and a new sign-in; a safety alert stays", async ({ browser }) => {
  test.setTimeout(180_000);
  const w = await world();
  await seedE2eOverdueDisinfectant(w.seed, { name: "Synthetic jar" });
  const { clientId } = await seedE2eClient(w.seed);
  const visit = await visitOf(w, clientId, 5);
  const ids: string[] = [];
  for (const n of [1, 2, 3, 4]) ids.push(await insertRow({ studioId: w.seed.studioId, practitionerId: null, type: "new_booking", title: `Synthetic item ${n}`, appointmentId: visit, clientId }));
  const a = await signedIn(browser, w.seed.ownerEmail);
  const other = track(await a.page.context().newPage());
  await a.page.goto("/clients");
  await other.page.goto("/notifications");
  await expectBoth(a.page, 5); // four unread and one overdue alert
  await expectBoth(other.page, 5);
  const tick = (page: Page, n: number) => page.getByRole("button", { name: `Mark as read: Synthetic item ${n}` });

  await openPanel(a.page);
  await expect(panelOf(a.page).locator('li a[href^="/notifications/"]').first(), "newest first").toContainText("Synthetic item 4");
  expect((await Promise.all(ids.map(isRead))).filter(Boolean), "opening the panel reads nothing").toHaveLength(0);
  await tick(a.page, 1).focus();
  await a.page.keyboard.press("Enter");
  await expect(rowLink(panelOf(a.page), ids[0])).toHaveCount(0);
  await expectBoth(a.page, 4);
  await expect(a.page).toHaveURL(/\/clients$/);
  await expectBoth(other.page, 4);
  await expect(other.page.locator("li").filter({ hasText: "Synthetic item 1" }), "history keeps it, as read").toBeVisible();
  await expect(tick(other.page, 1)).toHaveCount(0);

  await a.page.route("**/clients", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await tick(a.page, 2).click();
  await expect(panelOf(a.page).getByRole("alert")).toHaveText("Not marked as read. Try again.");
  await expect(rowLink(panelOf(a.page), ids[1])).toBeVisible();
  await expectBoth(a.page, 4);
  expect(await isRead(ids[1])).toBe(false);
  await a.page.unroute("**/clients");
  await tick(a.page, 2).click();
  await expectBoth(a.page, 3);
  await expect(panelOf(a.page).getByRole("alert")).toHaveCount(0);

  await a.page.context().setOffline(true);
  await sql("update public.practitioner_notifications set read_at=now() where id=$1", [ids[2]]);
  await a.page.context().setOffline(false);
  await expectBoth(a.page, 2);
  await expect(rowLink(panelOf(a.page), ids[2]), "the open panel follows what was read elsewhere").toHaveCount(0);

  const arrived = await insertRow({ studioId: w.seed.studioId, practitionerId: null, type: "new_booking", title: "Synthetic item 5", appointmentId: visit, clientId });
  await tick(other.page, 4).click();
  await expect(rowLink(panelOf(a.page), arrived), "one read on the full page of another tab while one arrives: the number stays, the list changes").toBeVisible();
  await expect(rowLink(panelOf(a.page), ids[3])).toHaveCount(0);
  await expectBoth(a.page, 2);
  await expect(tick(other.page, 5)).toBeVisible();
  await expect(tick(other.page, 3), "the full page follows what was read on another device").toHaveCount(0);

  await panelOf(a.page).getByRole("button", { name: "Mark all as read" }).click();
  await expect(panelOf(a.page).getByText("You're all caught up.")).toBeVisible();
  await expect(tick(other.page, 5)).toHaveCount(0);
  const alerts = panelOf(a.page).getByRole("region", { name: "Safety alerts" });
  await expect(alerts.getByRole("link", { name: /Synthetic jar/ })).toBeVisible();
  await expectBoth(a.page, 1);
  await a.page.screenshot({ path: test.info().outputPath("only-safety.png") });
  await a.page.reload();
  await expectBoth(a.page, 1);

  await a.page.context().clearCookies();
  await loginByMagicLink(a.page, w.seed.ownerEmail);
  await expectBoth(a.page, 1);
  await openPanel(a.page);
  await expect(panelOf(a.page).getByText("You're all caught up.")).toBeVisible();
  await alerts.getByRole("link", { name: /Synthetic jar/ }).click();
  await expect(a.page).toHaveURL(/\/records\?/);
  await expectBoth(a.page, 1);
  expect(a.errors).toEqual([]);
  expect(other.errors).toEqual([]);
});
