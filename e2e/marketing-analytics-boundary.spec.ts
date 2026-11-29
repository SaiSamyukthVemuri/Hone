import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { seedOperatorAuthUser } from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

// HON-124 item 6. PostHog starts only from the marketing surface. The signed-in app, /book, a token route and the portal must
// not even LOAD the posthog-js code, must not request /ingest, and must hold no `ph_*` cookie or storage after load.
//
// Why the check is on the loaded code and not only on storage: the lane builds WITHOUT a PostHog project token, so the SDK never
// initialises here and a storage-only assertion would pass vacuously on the old code too. posthog-js's own bundle carries the
// marker below; on the old code it was in every route's JS, now only marketing pages fetch it (positive control: "/"). When a
// token IS present (a production-like local build), the storage assertions are real as well.
// Run against the old instrumentation-client.ts init, the non-marketing cases here fail on the marker.
//
// Vercel's two scripts (Web Analytics and Speed Insights) are checked the same way, by the requests the page makes for them (they 404 outside Vercel,
// the request is what matters): none on the app, /admin, /book, the portal or a token route, and the positive control is the marketing home page.
// The SOFT-NAVIGATION test starts on "/" and moves into the signed-in app with no page load: afterwards the scripts are gone from the document, nothing
// is requested from /ingest or /_vercel/*, and no ph_* entry holds the id the marketing page created. Without a token the SDK never starts in this lane,
// so the id half is only real on a build that has one; the script and request halves are real everywhere. Run with the teardown removed, it fails.

const MARKER = "primary_window_exists";
/** Vercel Web Analytics and Speed Insights requests (script and beacons). */
const VERCEL_SCRIPT = /^\/_vercel\/(insights|speed-insights)(\/|$)/;

async function observe(page: Page, url: string) {
  const loadedMarker: string[] = [];
  const ingest: string[] = [];
  const vercel: string[] = [];
  // A production-like local run may carry a synthetic token: never let a PostHog request leave the machine.
  await page.route(/\/ingest(\/|$)/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (/\/ingest(\/|$)/.test(path)) ingest.push(r.method());
    if (VERCEL_SCRIPT.test(path)) vercel.push(path);
  });
  page.on("response", async (res) => {
    if (res.request().resourceType() !== "script" || !res.ok()) return;
    try {
      if ((await res.text()).includes(MARKER)) loadedMarker.push(new URL(res.url()).pathname);
    } catch {
      /* body not available (redirect/aborted): not the bundle */
    }
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(3000);
  const stored = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => /^ph_|posthog/i.test(k)));
  const cookies = (await page.context().cookies()).map((c) => c.name).filter((n) => /^ph_|posthog/i.test(n));
  return { loadedMarker, ingest, vercel, stored, cookies };
}

test.describe("PostHog is marketing-only", () => {
  test("positive control: a marketing page fetches the PostHog code", async ({ page }) => {
    const r = await observe(page, "/");
    expect(r.loadedMarker.length, "the marker probe must find the posthog-js bundle on a marketing page").toBeGreaterThan(0);
    // Positive control for the Vercel probes below: a marketing page does request both scripts.
    expect(r.vercel.some((p) => p.startsWith("/_vercel/insights")), "Web Analytics script requested on a marketing page").toBe(true);
    expect(r.vercel.some((p) => p.startsWith("/_vercel/speed-insights")), "Speed Insights script requested on a marketing page").toBe(true);
  });

  test("/book/<slug> loads no PostHog code and stores nothing", async ({ page }) => {
    const seed = await seedE2eStudio();
    const r = await observe(page, `/book/${seed.slug}`);
    expect(r).toEqual({ loadedMarker: [], ingest: [], vercel: [], stored: [], cookies: [] });
  });

  test("a token route loads no PostHog code and stores nothing", async ({ page }) => {
    const r = await observe(page, "/cancel/syntheticfaketoken0123456789abcdef");
    expect(r).toEqual({ loadedMarker: [], ingest: [], vercel: [], stored: [], cookies: [] });
  });

  test("the signed-in app loads no PostHog code and stores no ph_* entry", async ({ page }) => {
    const seed = await seedE2eStudio();
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'Synthetic Analytics Client','an-${seed.studioId.slice(0, 8)}@harness.local')`, [clientId, seed.studioId]);
    await loginAsOwner(page, seed);
    const r = await observe(page, `/clients/${clientId}`);
    expect(r).toEqual({ loadedMarker: [], ingest: [], vercel: [], stored: [], cookies: [] });
  });

  test("the portal loads no PostHog code and stores no ph_* entry", async ({ page }) => {
    const seed = await seedE2eStudio();
    const clientId = randomUUID();
    await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'Synthetic Portal Client','pt-${seed.studioId.slice(0, 8)}@harness.local')`, [clientId, seed.studioId]);
    const raw = randomBytes(32).toString("base64url");
    await sql(`insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`, [seed.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")]);
    await page.context().addCookies([{ name: "hone_portal_session", value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
    const r = await observe(page, "/portal");
    expect(r).toEqual({ loadedMarker: [], ingest: [], vercel: [], stored: [], cookies: [] });
  });

  test("/admin loads no PostHog code, no Vercel script, and stores no ph_* entry", async ({ page }) => {
    const { email } = await seedOperatorAuthUser();
    await page.goto("/login");
    await page.getByLabel("I am using my invited email address").check();
    await page.locator("#login-email").fill(email);
    const seen = await listMessageIds(email);
    await page.getByRole("button", { name: /send magic link/i }).click();
    await page.goto(await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen }));
    const r = await observe(page, "/admin");
    await expect(page.getByTestId("admin-nav"), "the operator really is on /admin").toBeVisible();
    expect(r).toEqual({ loadedMarker: [], ingest: [], vercel: [], stored: [], cookies: [] });
  });

  test("soft navigation: from '/' through the Sign in link out of the marketing surface, analytics is torn down", async ({ page }, testInfo) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.route(/\/ingest(\/|$)/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    const requests: { at: number; path: string }[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (/\/ingest(\/|$)/.test(path) || VERCEL_SCRIPT.test(path)) requests.push({ at: Date.now(), path });
    });
    const ph = () => page.evaluate(() => ({
      local: Object.entries(localStorage).filter(([k]) => /^ph_|posthog/i.test(k)),
      session: Object.entries(sessionStorage).filter(([k]) => /^ph_|posthog/i.test(k)),
      cookie: document.cookie.split("; ").filter((c) => /^ph_|posthog/i.test(c)),
    }));
    const vercelScripts = () => page.evaluate(() => document.head.querySelectorAll('script[src*="/_vercel/"]').length);

    await page.goto("/", { waitUntil: "load" });
    // On the marketing page the scripts are injected: the positive control for everything below.
    await expect.poll(vercelScripts, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const before = await ph();
    await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });

    const mark = Date.now();
    await page.getByRole("link", { name: "Sign in" }).first().click();
    await page.waitForURL(/\/login/, { timeout: 30_000 }); // the Sign in link is the soft-navigation entry into the app: /login is a non-marketing page
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload), "a client-side navigation, not a page load").toBe(true);
    await page.waitForTimeout(3000);

    expect(await vercelScripts(), "the Vercel scripts are removed once the visitor is in the app").toBe(0);
    const late = requests.filter((r) => r.at > mark + 500);
    expect(late, "no /ingest or /_vercel request after the move into the app").toEqual([]);
    // The identifier the marketing page created is gone (vacuous when this build has no token: then `before` is empty).
    const after = await ph();
    // Key names only (never values): shows whether this build had a token, i.e. whether the id check above was real.
    await testInfo.attach("ph-keys", { contentType: "application/json", body: JSON.stringify({ before: { local: before.local.map(([k]) => k), session: before.session.map(([k]) => k), cookie: before.cookie.map((c) => c.split("=")[0]) }, after: { local: after.local.map(([k]) => k), session: after.session.map(([k]) => k), cookie: after.cookie.map((c) => c.split("=")[0]) } }) });
    const idValues = [...before.local, ...before.session].map(([, v]) => v).concat(before.cookie.map((c) => c.split("=").slice(1).join("=")));
    const afterBlob = JSON.stringify(after);
    for (const v of idValues) {
      const id = /"distinct_id":"([^"]+)"/.exec(decodeURIComponent(v))?.[1];
      if (id) expect(afterBlob, "the pre-navigation distinct id is not held after the move").not.toContain(id);
    }
    // Quiet from here on: nothing new is written for PostHog while the visitor stays out of the marketing surface.
    const settled = JSON.stringify(await ph());
    await page.waitForTimeout(2500);
    expect(JSON.stringify(await ph()), "no new ph_* writes after the teardown has settled").toBe(settled);
    // Nothing of PostHog's is left at all: not the id, not the device id, not its flags.
    expect(JSON.parse(settled), "no ph_* cookie or storage entry remains after the teardown").toEqual({ local: [], session: [], cookie: [] });
  });

  test("re-entry: '/' to /login and back to '/' re-injects Vercel analytics and a page view reaches the real queue", async ({ page }) => {
    const scriptRequests: string[] = [];
    page.on("request", (r) => { if (VERCEL_SCRIPT.test(new URL(r.url()).pathname)) scriptRequests.push(new URL(r.url()).pathname); });
    const vercelScripts = () => page.evaluate(() => document.head.querySelectorAll('script[src*="/_vercel/"]').length);
    // The globals the packages queue into: they have no real script behind them in this lane (it 404s), so what lands in the queue is what the
    // page tried to send. A page view in vaq proves @vercel/analytics set its queue up again and tracked the return.
    const queue = () => page.evaluate(() => {
      const w = window as unknown as { va?: unknown; vaq?: unknown[][]; si?: unknown };
      return { hasVa: typeof w.va === "function", hasSi: typeof w.si === "function", events: (w.vaq ?? []).map((e) => String(e[0])) };
    });

    await page.goto("/", { waitUntil: "load" });
    await expect.poll(vercelScripts, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });

    await page.getByRole("link", { name: "Sign in" }).first().click();
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await expect.poll(vercelScripts, { timeout: 15_000, message: "torn down on /login" }).toBe(0);
    expect(await queue(), "the queues are deleted, not stubbed, once off marketing").toEqual({ hasVa: false, hasSi: false, events: [] });
    const before = scriptRequests.length;

    await page.locator('a[href="/"]').first().click();
    await page.waitForURL((u) => u.pathname === "/", { timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload), "returned by a client-side navigation").toBe(true);
    await expect.poll(vercelScripts, { timeout: 15_000, message: "scripts re-injected on return" }).toBeGreaterThan(0);
    await expect.poll(async () => (await queue()).events, { timeout: 15_000, message: "a page view reached the real queue" }).toContain("pageview");
    const q = await queue();
    expect(q.hasVa && q.hasSi, "both queues exist again").toBe(true);
    expect(scriptRequests.length, "the scripts were requested again").toBeGreaterThan(before);
  });

  test("full reload back onto '/' after the teardown turns capture back on (token build)", async ({ page }) => {
    test.skip(!process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN, "needs a build with a PostHog token (CI and the plain local lane have none)");
    await page.route(/\/ingest(\/|$)/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    // posthog-js keeps consent in __ph_opt_in_out_<token>: "1" in, "0" out.
    const consent = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => /opt_in_out/i.test(k)).map(([, v]) => v));
    const optedOut = async () => (await consent()).includes("0");

    await page.goto("/", { waitUntil: "load" });
    await expect.poll(async () => (await page.evaluate(() => Object.keys(localStorage).some((k) => /^ph_/i.test(k)))), { timeout: 20_000, message: "PostHog started at '/' (its ph_* storage exists)" }).toBe(true);
    expect(await optedOut(), "capture is on at '/'").toBe(false);
    await page.getByRole("link", { name: "Sign in" }).first().click();
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await expect.poll(optedOut, { timeout: 15_000, message: "capture is off on /login (opt-out stored)" }).toBe(true);

    await page.goto("/", { waitUntil: "load" }); // a FULL page load back onto a marketing route
    await expect.poll(async () => !(await optedOut()), { timeout: 20_000, message: "the stored opt-out is cleared on the marketing page" }).toBe(true);
    expect(await page.evaluate(() => Object.keys(localStorage).some((k) => /^ph_/i.test(k))), "PostHog is running again (ph_* storage re-created)").toBe(true);
  });
});
