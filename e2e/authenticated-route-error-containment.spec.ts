import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import {
  errorEvents,
  eventTexts,
  markSentryEgress,
  readSentryEgress,
  waitForSentryEgress,
  type EgressRecord,
} from "./helpers/sentry-egress";

const CANARY = "HONE-LEAK-CANARY-9f3c1d";
const CANARY_CONTEXT = 'relation "clients" does not exist';

const REACT_ELISION = "The specific message is omitted in production builds";

const UNMARKED = "Failed to load fault fixture: unmarked harness failure";

const SENTRY_TUNNEL = "/monitoring";
const CLIENT_DSN = (() => {
  const src = readFileSync(join(process.cwd(), "instrumentation-client.ts"), "utf8");
  const m = src.match(/dsn:\s*"([^"]+)"/);
  if (!m) throw new Error("instrumentation-client.ts declares no Sentry dsn");
  return m[1];
})();

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: E2E_APP_ORIGIN });
  try {
    const since = markSentryEgress();
    const envelope = [
      JSON.stringify({ sent_at: new Date().toISOString(), dsn: CLIENT_DSN }),
      JSON.stringify({ type: "client_report" }),
      JSON.stringify({ timestamp: Date.now() / 1000, discarded_events: [] }),
    ].join("\n");
    const res = await api.post(SENTRY_TUNNEL, {
      data: envelope,
      headers: { "content-type": "text/plain;charset=UTF-8" },
    });
    expect(res.status(), "the /monitoring tunnel must answer").toBe(200);
    await waitForSentryEgress(
      (records) =>
        records.find(
          (r) =>
            r.kind === "envelope" &&
            r.via === "fetch" &&
            r.items?.length === 1 &&
            r.items[0]?.type === "client_report",
        ),
      { since, timeoutMs: 15_000 },
    );
  } finally {
    await api.dispose();
  }
});

const directSentryRequests: string[] = [];
test.beforeEach(async ({ context }) => {
  directSentryRequests.length = 0;
  await context.route(/^https?:\/\/([^/]+\.)?sentry\.io(\/|$)/i, (route) => {
    directSentryRequests.push(route.request().url());
    return route.abort();
  });
});
test.afterEach(() => {
  expect(directSentryRequests, "the browser contacted sentry.io directly").toEqual([]);
});

function serverEventsCarrying(records: EgressRecord[], text: string) {
  return errorEvents(records).filter(
    (e) => e.item.platform === "node" && eventTexts(e.item).some((t) => t.includes(text)),
  );
}

function boundary(page: Page) {
  return page.getByTestId("route-error-boundary");
}

async function expectContainedErrorUi(page: Page): Promise<void> {
  await expect(boundary(page)).toBeVisible({ timeout: 20_000 });
  await expect(
    boundary(page).getByRole("heading", {
      name: "Something went wrong",
      level: 1,
    }),
  ).toBeVisible();
  await expect(
    boundary(page).getByRole("button", { name: "Try again" }),
  ).toBeVisible();
  await expect(
    boundary(page).getByRole("link", { name: "Go to Dashboard" }),
  ).toBeVisible();
}

async function expectContainedInsideAppShell(page: Page): Promise<void> {
  await expect(page.getByLabel("Go to Dashboard")).toBeVisible();
  await expect(
    page.getByRole("navigation").getByRole("link", { name: "Clients" }),
  ).toBeVisible();
}

async function expectNoRawErrorDetail(page: Page): Promise<void> {
  const body = await page.locator("body").innerText();
  expect(body).not.toContain(CANARY);
  expect(body).not.toContain(CANARY_CONTEXT);
  expect(body).not.toContain("Failed to load fault fixture");
  expect(body).not.toContain(REACT_ELISION);
  expect(body).not.toMatch(/\bat\s+\w+\s+\(/);
  expect(body).not.toContain(".tsx:");
  expect(body).not.toContain("webpack");
  expect(body).not.toContain("node_modules");

  const contained = await boundary(page).innerText();
  expect(contained).not.toContain("undefined");
  expect(contained).not.toContain("null");
  expect(contained).not.toContain("NaN");
}

test.describe("authenticated route error containment", () => {
  test("a server-side route throw is contained, leaks nothing, and offers a reference", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/server-throw");

    await expectContainedErrorUi(page);
    await expectContainedInsideAppShell(page);
    await expectNoRawErrorDetail(page);

    const reference = boundary(page).getByTestId("route-error-reference");
    await expect(reference).toBeVisible();
    const text = (await reference.innerText()).trim();
    expect(text).toMatch(/^Reference: [0-9]{1,20}(@E[A-Za-z0-9]{1,16})?$/);
  });

  test("a browser-side throw is contained with the real message withheld and NO reference", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/client-throw");

    await expect(page.getByTestId("client-fault-arming")).toHaveCount(0, {
      timeout: 20_000,
    });
    await expectContainedErrorUi(page);
    await expectContainedInsideAppShell(page);

    await expectNoRawErrorDetail(page);

    await expect(
      boundary(page).getByTestId("route-error-reference"),
    ).toHaveCount(0);
    await expect(boundary(page).getByText(/Reference:/)).toHaveCount(0);
  });

  test("Try again recovers the segment once the underlying failure clears", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const token = `retry-${seed.runId}-${process.pid}`;
    await page.goto(`/e2e-fault/once?token=${token}`);

    await expectContainedErrorUi(page);

    await boundary(page).getByRole("button", { name: "Try again" }).click();

    await expect(page.getByTestId("fault-fixture-ok")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
  });

  test("Go to Dashboard leaves the failed area for a working one", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/server-throw");
    await expectContainedErrorUi(page);

    await boundary(page).getByRole("link", { name: "Go to Dashboard" }).click();

    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
  });

  test("the same fault route renders normally when it does not throw", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/ok");

    await expect(page.getByTestId("fault-fixture-ok")).toBeVisible();
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
    await expect(page.getByText(/Something went wrong/)).toHaveCount(0);
  });

  test("a normal authenticated route still renders", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/clients");

    await expect(
      page.getByRole("heading", { name: "Clients", level: 1 }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
  });
});

test.describe("the boundary does not change authorization semantics", () => {
  test("an anonymous visitor is still sent to /login, never to the error UI", async ({
    page,
  }) => {
    await page.goto("/e2e-fault/server-throw");

    await page.waitForURL(/\/login/, { timeout: 20_000 });
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Sign in to Hone", level: 1 }),
    ).toBeVisible();
  });

  test("redirect() is not converted into an error screen", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/redirect");

    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
  });

  test("notFound() stays a 404 and is still distinct from an error", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const response = await page.goto("/e2e-fault/not-found");

    expect(response?.status()).toBe(404);
    await expect(page.getByTestId("route-error-boundary")).toHaveCount(0);
    await expect(page.getByText(/Something went wrong/)).toHaveCount(0);
  });

  test("the contained error screen renders no studio or client data", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/e2e-fault/server-throw");
    await expectContainedErrorUi(page);

    const contained = await boundary(page).innerText();
    expect(contained).not.toContain(seed.clientName);
    expect(contained).not.toContain(seed.clientEmail);
    expect(contained).not.toContain(seed.studioName);
    expect(contained).not.toContain(seed.ownerEmail);
    expect(contained).not.toContain(seed.studioId);
  });
});

test.describe("deliberate faults never reach the operational Sentry project", () => {
  test("the server drops the marked fault at runtime, and still delivers an unmarked one", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const start = markSentryEgress();
    await page.goto("/e2e-fault/unmarked-throw");
    await expectContainedErrorUi(page);
    const delivered = await waitForSentryEgress(
      (records) => serverEventsCarrying(records, UNMARKED)[0],
      { since: start },
    );
    expect(delivered.item.exceptions?.[0]?.mechanism?.handled).toBe(false);

    const marked = markSentryEgress();
    await page.goto("/e2e-fault/server-throw");
    await expectContainedErrorUi(page);
    await page.goto(`/e2e-fault/once?token=noise02-${seed.runId}-${process.pid}`);
    await expectContainedErrorUi(page);
    await boundary(page).getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("fault-fixture-ok")).toBeVisible({ timeout: 20_000 });

    const barrier = markSentryEgress();
    await page.goto("/e2e-fault/unmarked-throw");
    await expectContainedErrorUi(page);
    await waitForSentryEgress((records) => serverEventsCarrying(records, UNMARKED)[0], {
      since: barrier,
    });
    await page.waitForTimeout(2_000);

    const markedSent = errorEvents(readSentryEgress(marked)).filter((e) =>
      eventTexts(e.item).some((t) => t.includes(CANARY)),
    );
    expect(markedSent).toEqual([]);
  });

  test("a browser-raised fault leaves only through the tunnel, where the guard holds it", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const start = markSentryEgress();
    await page.goto("/e2e-fault/client-throw");
    await expect(page.getByTestId("client-fault-arming")).toHaveCount(0, {
      timeout: 20_000,
    });
    await expectContainedErrorUi(page);

    const { record, item } = await waitForSentryEgress(
      (records) =>
        errorEvents(records).find(
          (e) =>
            e.item.platform === "javascript" &&
            eventTexts(e.item).some((t) => t.includes(CANARY)),
        ),
      { since: start },
    );
    expect(record.via).toBe("fetch");
    expect(record.forwardedHost).toBeNull();
    expect(record.userAgent ?? "").not.toMatch(/Mozilla|Chrome|HeadlessChrome/);
    expect(record.path).toContain("/envelope/");
    expect(item.exceptions?.[0]?.mechanism).toEqual({ type: "generic", handled: true });
  });

  test("redirect() and notFound() raise nothing that would be sent", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const start = markSentryEgress();
    await page.goto("/e2e-fault/redirect");
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    const response = await page.goto("/e2e-fault/not-found");
    expect(response?.status()).toBe(404);

    const barrier = markSentryEgress();
    await page.goto("/e2e-fault/unmarked-throw");
    await expectContainedErrorUi(page);
    await waitForSentryEgress((records) => serverEventsCarrying(records, UNMARKED)[0], {
      since: barrier,
    });
    await page.waitForTimeout(2_000);

    const navigationEvents = errorEvents(readSentryEgress(start)).filter(
      (e) => !eventTexts(e.item).some((t) => t.includes(UNMARKED)),
    );
    expect(navigationEvents).toEqual([]);
  });
});
