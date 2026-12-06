import { expect, type BrowserContext, type Page, type Route } from "@playwright/test";
import { E2E_APP_ORIGIN } from "./local-env";

const APP_ORIGIN = new URL(E2E_APP_ORIGIN).origin;

async function withoutHttpsUpgrade(route: Route) {
  const request = route.request();
  if (request.resourceType() !== "document" || request.method() !== "GET") return route.fallback();
  const url = new URL(request.url());
  if (url.origin !== APP_ORIGIN || url.pathname.startsWith("/auth/")) return route.fallback();
  const response = await route.fetch({ maxRedirects: 0 });
  if (response.status() >= 300 && response.status() < 400) return route.continue();
  const headers = { ...response.headers() };
  delete headers["strict-transport-security"];
  const csp = headers["content-security-policy"];
  if (csp !== undefined) {
    headers["content-security-policy"] = csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d !== "" && d !== "upgrade-insecure-requests")
      .join("; ");
  }
  return route.fulfill({ response, headers });
}

const installed = new WeakSet<BrowserContext>();

export function isWebKit(page: Page): boolean {
  return page.context().browser()?.browserType().name() === "webkit";
}

export async function installWebkitLocalhostFix(context: BrowserContext): Promise<void> {
  if (installed.has(context)) return;
  installed.add(context);
  await context.route("**/*", withoutHttpsUpgrade);
}

export async function followMagicLinkWebkit(page: Page, link: string): Promise<void> {
  const landed = await page.context().request.get(link);
  expect(new URL(landed.url()).pathname, "the magic link signs in and lands on /dashboard").toBe("/dashboard");
  await page.goto("/dashboard");
}
