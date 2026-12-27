import { expect, test, type Page } from "@playwright/test";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { PREVIOUS_POLICY, PREVIOUS_POLICY_PATHS } from "../lib/legal/policy-dates";
import { CONSENT_COOKIE, encodeChoice } from "../lib/tracking-consent/choice";

// The notice and what really leaves the browser before and after each answer.
// Vercel's scripts are requested by any production build. PostHog needs a project
// token at build time, so its own requests are checked when one is given.
test.use({ storageState: { cookies: [], origins: [] } });

// Sentry's error reports always run. Everything else it can send counts as optional.
const TOOLS = /\/(_vercel\/(insights|speed-insights)\/|ingest\/|monitoring(\?|$))/;
const sentryTypes = (body: string | null) =>
  (body ?? "").split("\n").flatMap((line) => /^\{"type":"(\w+)"/.exec(line)?.[1] ?? []).filter((type) => type !== "event");
const POSTHOG = Boolean(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN);
// The sign-up page answers 404 until paid sign-up is open, so it is checked when the run opens it.
const PAGES = process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED === "true" ? ["/", "/signup?plan=solo"] : ["/"];

async function watch(page: Page) {
  const sent: string[] = [];
  // PostHog drops every event of an automated browser. Without this, "nothing was sent" would prove nothing.
  await page.addInitScript(() => {
    const as = (key: string, value: unknown) => Object.defineProperty(navigator, key, { get: () => value });
    as("webdriver", false);
    as("userAgent", navigator.userAgent.replace("HeadlessChrome", "Chrome"));
    as("userAgentData", undefined);
  });
  await page.route(TOOLS, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname !== "/monitoring") sent.push(pathname);
    else sent.push(...sentryTypes(route.request().postData()).map((type) => `/monitoring:${type}`));
    return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
  });
  return sent;
}
const notice = (page: Page) => page.getByTestId("privacy-notice");
const answer = async (page: Page) => (await page.context().cookies()).find((c) => c.name === CONSENT_COOKIE);
const quiet = (page: Page) => page.waitForTimeout(1500);
const give = (page: Page, value: string) =>
  page.context().addCookies([{ name: CONSENT_COOKIE, value, url: E2E_APP_ORIGIN }]);

test("first visit: asked, and nothing optional is sent or stored", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/pricing");
  await expect(notice(page)).toBeVisible();
  await quiet(page);
  expect(sent).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await expect(page.getByRole("region", { name: "Your privacy matters" })).toBeVisible();
  await expect(notice(page).getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
});

test("Accept analytics: the tools start, one cookie for six months, not asked again", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/pricing");
  await notice(page).getByRole("button", { name: "Accept analytics" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => sent.some((p) => p.startsWith("/_vercel/insights"))).toBe(true);
  if (POSTHOG) await expect.poll(() => sent.some((p) => p.startsWith("/ingest/")), { timeout: 20_000 }).toBe(true);
  const cookies = await page.context().cookies();
  expect(cookies.map((c) => c.name)).toEqual([CONSENT_COOKIE]);
  const days = (cookies[0]!.expires - Date.now() / 1000) / 86_400;
  expect(days).toBeGreaterThan(179);
  expect(days).toBeLessThanOrEqual(180);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await page.goto("/");
  await quiet(page);
  await expect(notice(page)).toHaveCount(0);
});

test("Essential only: nothing is sent, here or on the next visit", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/pricing");
  await notice(page).getByRole("button", { name: "Essential only" }).click();
  await expect(notice(page)).toHaveCount(0);
  await page.goto("/demo");
  await quiet(page);
  await expect(notice(page)).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("by keyboard: preferences, a yes, then withdrawn through the footer", async ({ page }) => {
  const sent = await watch(page);
  await page.goto("/pricing");
  await notice(page).getByRole("button", { name: "Manage preferences" }).focus();
  await page.keyboard.press("Enter");
  const analytics = notice(page).getByRole("switch", { name: /Analytics/ });
  await expect(analytics).not.toBeChecked();
  await expect(notice(page).getByRole("switch", { name: /Essential/ })).toBeDisabled();
  await analytics.focus();
  await page.keyboard.press("Space");
  await notice(page).getByRole("button", { name: "Save choice" }).press("Enter");
  await expect.poll(() => sent.length).toBeGreaterThan(0);

  await page.getByRole("contentinfo").getByRole("button", { name: "Cookie preferences" }).click();
  await expect(analytics).toBeChecked();
  await analytics.press("Space");
  await notice(page).getByRole("button", { name: "Save choice" }).click();
  await quiet(page);
  sent.length = 0;
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.goto("/");
  await quiet(page);
  expect(sent).toEqual([]);
  expect((await answer(page))!.value).toMatch(/\.none$/);
});

for (const [name, value] of [
  ["expired", encodeChoice(["analytics"], new Date(Date.now() - 181 * 86_400_000))],
  ["invalid", "yes-please"],
  ["for older wording", encodeChoice(["analytics"], new Date()).replace(/^\d+/, "0")],
] as const) {
  test(`an answer that is ${name} is asked again and sends nothing`, async ({ page }) => {
    await give(page, value);
    const sent = await watch(page);
    await page.goto("/pricing");
    await expect(notice(page)).toBeVisible();
    await quiet(page);
    expect(sent).toEqual([]);
  });
}

test("Global Privacy Control: a stored yes does not count, and the preferences say why", async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ "Sec-GPC": "1" });
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true }));
  await give(page, encodeChoice(["analytics"], new Date()));
  const sent = await watch(page);
  await page.goto("/pricing");
  await quiet(page);
  await expect(notice(page)).toHaveCount(0);
  expect(sent).toEqual([]);
  await page.getByRole("contentinfo").getByRole("button", { name: "Cookie preferences" }).click();
  await expect(notice(page)).toContainText("Global Privacy Control");
});

test("the relay forwards nothing without a yes in the request's own cookie", async ({ request }) => {
  const res = await request.post("/ingest/e/", { data: { consent: "analytics" } });
  expect(res.status()).toBe(204);
});

for (const path of ["/login", "/portal/login"]) {
  test(`${path} never shows the notice`, async ({ page }) => {
    const sent = await watch(page);
    await page.goto(path);
    await quiet(page);
    await expect(notice(page)).toHaveCount(0);
    expect(sent).toEqual([]);
  });
}

for (const [size, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["tablet", { width: 810, height: 1080 }],
  ["phone", { width: 390, height: 844 }],
  ["small-phone", { width: 320, height: 568 }],
] as const) {
  test(`${size}: compact, inside the screen, equal choices`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(notice(page)).toBeVisible();
      const box = (await notice(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const yes = (await notice(page).getByRole("button", { name: "Accept analytics" }).boundingBox())!;
      const no = (await notice(page).getByRole("button", { name: "Essential only" }).boundingBox())!;
      expect(Math.abs(yes.width - no.width)).toBeLessThanOrEqual(1);
      expect([yes.y, yes.height]).toEqual([no.y, no.height]);
      await page.screenshot({ path: info.outputPath(`${size}-${path === "/" ? "home" : "signup"}.png`) });
    }
    await notice(page).getByRole("button", { name: "Manage preferences" }).click();
    await page.screenshot({ path: info.outputPath(`${size}-preferences.png`) });
  });
}

for (const [path, before] of [["/privacy", PREVIOUS_POLICY_PATHS.privacy], ["/terms", PREVIOUS_POLICY_PATHS.terms]] as const) {
  test(`${path}: signed out, both versions before and every other link on the page open`, async ({ page, request }) => {
    await page.goto(path);
    await page.getByRole("link", { name: PREVIOUS_POLICY, exact: true }).first().click();
    await expect(page).toHaveURL(E2E_APP_ORIGIN + before);
    await page.getByRole("link", { name: "here", exact: true }).click();
    await expect(page).toHaveURL(`${E2E_APP_ORIGIN}${path}/2026-11-22`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    for (const from of [path, before, `${path}/2026-11-22`]) {
      await page.goto(from);
      const links = await page.locator("a[href]").evaluateAll((all) => [...new Set(all.map((a) => (a as HTMLAnchorElement).href))]);
      const own = links.map((href) => new URL(href)).filter((url) => url.origin === new URL(E2E_APP_ORIGIN).origin);
      const pages = new Map<string, string>();
      for (const { pathname } of own.filter((url) => !pages.has(url.pathname))) {
        const answer = await request.get(pathname, { maxRedirects: 0 });
        expect(answer.status(), `${from} links to ${pathname}`).toBe(200);
        pages.set(pathname, await answer.text());
      }
      expect(pages.size).toBeGreaterThan(5);
      expect(own.filter((url) => url.hash && !pages.get(url.pathname)!.includes(`id="${url.hash.slice(1)}"`)).map(String)).toEqual([]);
    }
  });

  test(`${path}/anything still asks a signed-out visitor to sign in`, async ({ page }) => {
    await page.goto(`${path}/anything`);
    await expect(page).toHaveURL(`${E2E_APP_ORIGIN}/login`);
  });
}
