import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const APP_SHELL_NAV = "Open account menu";

type ActionPost = { url: string; via: string; actionId: string };

type Phase = "before" | "teardown" | "after";

type ConsoleError = { text: string; url: string; phase: Phase };

type SignOutTraffic = {
  actionPosts: ActionPost[];
  consoleErrors: ConsoleError[];
  consoleWarnings: string[];
  pageErrors: string[];
  phase: Phase;
  logoutNavigated: boolean;
  openTeardownWindow: () => void;
  closeTeardownWindow: () => void;
  teardownOwned: Set<string>;
  settledIndependently: Set<string>;
  cancelledByNavigation: Set<string>;
  ambiguousOwnership: Set<string>;
  rscOutstanding: () => string[];
  rscIdleMs: () => number;
  documentsSeen: () => number;
};

const SENTRY_TUNNEL_ROUTE = "/monitoring";
const TELEMETRY_ORIGIN = new RegExp(
  `\\/_vercel\\/|\\/ingest(\\/|$|\\?)|posthog\\.com|${SENTRY_TUNNEL_ROUTE}(\\/|$|\\?)`,
  "i",
);

const TELEMETRY_EMITTER = [
  /^\[PostHog\.js\] /,
  /^Refused to execute script from '[^']*\/_vercel\/[^']*'/,
];

export function isLogoutTeardownNoise(
  e: ConsoleError,
  evidence: {
    logoutNavigated: boolean;
    teardownOwned: ReadonlySet<string>;
    settledIndependently: ReadonlySet<string>;
    cancelledByNavigation: ReadonlySet<string>;
    ambiguousOwnership: ReadonlySet<string>;
  },
): boolean {
  if (e.phase === "before") return false;

  if (!evidence.logoutNavigated) return false;

  const rsc = /^Failed to fetch RSC payload for (\S+?)\. Falling back/.exec(e.text);
  if (rsc) {
    const named = withoutQuery(rsc[1]!);
    if (evidence.settledIndependently.has(named)) return false;
    if (evidence.ambiguousOwnership.has(named)) return false;
    return evidence.cancelledByNavigation.has(named);
  }

  if (!e.text.startsWith("Failed to load resource: net::ERR_SSL_PROTOCOL_ERROR")) {
    return false;
  }
  try {
    const u = new URL(e.url);
    return u.protocol === "https:" && u.pathname === "/login";
  } catch {
    return false;
  }
}

function withoutQuery(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

function isTelemetryNoise(e: ConsoleError, traffic?: SignOutTraffic): boolean {
  return (
    TELEMETRY_ORIGIN.test(e.url) ||
    TELEMETRY_EMITTER.some((pattern) => pattern.test(e.text)) ||
    (traffic !== undefined && isLogoutTeardownNoise(e, traffic))
  );
}

function render(e: ConsoleError): string {
  return `[${e.phase}] ${e.text} @ ${e.url || "(no origin)"}`;
}

function applicationConsoleErrors(
  errors: ConsoleError[],
  traffic?: SignOutTraffic,
): string[] {
  return errors.filter((e) => !isTelemetryNoise(e, traffic)).map(render);
}

function suppressedTelemetryErrors(
  errors: ConsoleError[],
  traffic?: SignOutTraffic,
): string[] {
  return errors.filter((e) => isTelemetryNoise(e, traffic)).map(render);
}

function isRscRequest(request: Request): boolean {
  if (/[?&]_rsc=/.test(request.url())) return true;
  const headers = request.headers();
  return headers["rsc"] === "1" || headers["next-router-prefetch"] === "1";
}

async function awaitRscQuiescence(
  traffic: SignOutTraffic,
  { timeout = 20_000, stableFor = 750 }: { timeout?: number; stableFor?: number } = {},
): Promise<void> {
  try {
    await expect
      .poll(
        () => traffic.rscOutstanding().length === 0 && traffic.rscIdleMs() >= stableFor,
        { timeout, intervals: [50, 100, 250] },
      )
      .toBe(true);
  } catch {
    const outstanding = traffic.rscOutstanding();
    throw new Error(
      outstanding.length > 0
        ? `RSC traffic never quiesced within ${timeout}ms: ${outstanding.length} request(s) still outstanding — ${outstanding.join(", ")}. The logout boundary was not opened.`
        : `RSC traffic never quiesced within ${timeout}ms: nothing was outstanding, but new RSC requests kept arriving and reset the ${stableFor}ms idle window. The page generates continuous RSC traffic, so a quiescent boundary cannot be established this way.`,
    );
  }
}

function recordSignOutTraffic(page: Page): SignOutTraffic {
  const inFlight = new Map<string, number>();

  const rscInFlight = new Map<string, number>();
  let rscLastActivityAt = Date.now();
  let documentsSeen = 0;

  const rscBump = (url: string, by: number) => {
    const key = withoutQuery(url);
    const next = (rscInFlight.get(key) ?? 0) + by;
    if (next > 0) rscInFlight.set(key, next);
    else rscInFlight.delete(key);
    rscLastActivityAt = Date.now();
  };

  const traffic: SignOutTraffic = {
    actionPosts: [],
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    phase: "before",
    logoutNavigated: false,
    teardownOwned: new Set<string>(),
    settledIndependently: new Set<string>(),
    cancelledByNavigation: new Set<string>(),
    ambiguousOwnership: new Set<string>(),
    rscOutstanding: () => [...rscInFlight.keys()],
    rscIdleMs: () => Date.now() - rscLastActivityAt,
    documentsSeen: () => documentsSeen,
    openTeardownWindow() {
      for (const [url, concurrent] of inFlight.entries()) {
        traffic.teardownOwned.add(url);
        ownRequest(url, concurrent);
      }
      traffic.phase = "teardown";
    },
    closeTeardownWindow() {
      traffic.phase = "after";
    },
  };

  const ownedInstances = new Map<string, number>();
  const ownRequest = (url: string, by = 1) => {
    const key = withoutQuery(url);
    const next = (ownedInstances.get(key) ?? 0) + by;
    ownedInstances.set(key, next);
    if (next > 1) traffic.ambiguousOwnership.add(key);
  };

  const bump = (url: string, by: number) => {
    const key = withoutQuery(url);
    const next = (inFlight.get(key) ?? 0) + by;
    if (next > 0) inFlight.set(key, next);
    else inFlight.delete(key);
  };
  page.on("request", (request) => {
    if (request.resourceType() === "document") documentsSeen += 1;
    bump(request.url(), 1);
    if (isRscRequest(request)) rscBump(request.url(), 1);
    if (traffic.phase === "teardown") {
      traffic.teardownOwned.add(withoutQuery(request.url()));
      ownRequest(request.url());
    }
  });
  page.on("requestfinished", (request) => {
    bump(request.url(), -1);
    if (isRscRequest(request)) rscBump(request.url(), -1);
  });

  page.on("response", (response) => {
    const key = withoutQuery(response.url());
    if (traffic.teardownOwned.has(key) && response.status() >= 400) {
      traffic.settledIndependently.add(key);
    }
  });
  page.on("requestfailed", (request) => {
    bump(request.url(), -1);
    if (isRscRequest(request)) rscBump(request.url(), -1);
    if (!traffic.teardownOwned.has(withoutQuery(request.url()))) return;
    const reason = request.failure()?.errorText ?? "";
    if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(reason)) {
      traffic.cancelledByNavigation.add(withoutQuery(request.url()));
    } else {
      traffic.settledIndependently.add(withoutQuery(request.url()));
    }
  });

  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const headers = request.headers();
    const header = headers["next-action"];
    if (header) {
      traffic.actionPosts.push({
        url: request.url(),
        via: "next-action header",
        actionId: header,
      });
      return;
    }
    let body = "";
    try {
      body = request.postData() ?? "";
    } catch {
      body = "";
    }
    const match = body.match(/\$ACTION_ID_([0-9a-f]+)/);
    if (match) {
      traffic.actionPosts.push({
        url: request.url(),
        via: "progressive-enhancement form body",
        actionId: match[1]!,
      });
    }
  });

  page.on("console", (message) => {
    const type = message.type();
    if (type === "error") {
      traffic.consoleErrors.push({
        text: message.text(),
        url: message.location()?.url ?? "",
        phase: traffic.phase,
      });
    }
    if (type === "warning") traffic.consoleWarnings.push(message.text());
  });
  page.on("pageerror", (error) => {
    traffic.pageErrors.push(`${error.name}: ${error.message}`);
  });

  return traffic;
}

async function authUserId(email: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id::text as id from auth.users where email = $1`,
    [email],
  );
  expect(rows, `exactly one local auth user for ${email}`).toHaveLength(1);
  return rows[0]!.id;
}

async function liveSessionCount(userId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from auth.sessions where user_id = $1::uuid`,
    [userId],
  );
  return Number(rows[0]!.n);
}

async function liveRefreshTokenCount(userId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n
       from auth.refresh_tokens
      where user_id = $1 and revoked = false`,
    [userId],
  );
  return Number(rows[0]!.n);
}

async function authCookieNames(page: Page): Promise<string[]> {
  const cookies = await page.context().cookies();
  return cookies
    .filter((c) => /^sb-.*-auth-token/.test(c.name) && c.value !== "")
    .map((c) => c.name)
    .sort();
}

async function settle<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  budgetMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + budgetMs;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    value = await read();
  }
  return value;
}

type SignOutObservation = {
  activatedVia: string;
  menuPresentImmediatelyAfterActivation: boolean;
  actionPosts: ActionPost[];
  urlAfter: string;
  sessionsAfter: number;
  refreshTokensAfter: number;
  authCookiesAfter: string[];
  dashboardUrlAfterwards: string;
  shellPresentAfterwards: boolean;
  traffic: SignOutTraffic;
};

async function observeSignOut(
  page: Page,
  userId: string,
  traffic: SignOutTraffic,
  openMenu: () => Promise<Locator>,
  activate: (panel: Locator) => Promise<string>,
): Promise<SignOutObservation> {

  expect(
    traffic.documentsSeen(),
    "the recorder saw no document navigation, so it was installed after the page loaded and an RSC request already in flight is invisible to the quiescence wait",
  ).toBeGreaterThan(0);

  traffic.actionPosts.length = 0;

  const panel = await openMenu();
  await expect(panel, "the menu panel is open before the press").toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Sign out" }),
    "Sign out is reachable in the open menu",
  ).toBeVisible();

  await awaitRscQuiescence(traffic);
  expect(
    traffic.rscOutstanding(),
    "precondition: no RSC request is outstanding when the logout is activated",
  ).toEqual([]);

  traffic.openTeardownWindow();
  const activatedVia = await activate(panel);

  const menuPresentImmediatelyAfterActivation = (await panel.count()) > 0;

  traffic.logoutNavigated = await page
    .waitForURL(/\/login/, { timeout: 15_000 })
    .then(() => true)
    .catch(() => false);

  traffic.closeTeardownWindow();

  const urlAfter = page.url();
  const sessionsAfter = await settle(
    () => liveSessionCount(userId),
    (n) => n === 0,
  );
  const refreshTokensAfter = await liveRefreshTokenCount(userId);
  const authCookiesAfter = await authCookieNames(page);

  await page.goto("/dashboard");
  await page.waitForLoadState("domcontentloaded");
  const dashboardUrlAfterwards = page.url();
  const shellPresentAfterwards =
    (await page.getByRole("button", { name: APP_SHELL_NAV }).count()) > 0 ||
    (await page.getByRole("button", { name: "Open navigation menu" }).count()) >
      0;

  return {
    activatedVia,
    menuPresentImmediatelyAfterActivation,
    actionPosts: traffic.actionPosts,
    urlAfter,
    sessionsAfter,
    refreshTokensAfter,
    authCookiesAfter,
    dashboardUrlAfterwards,
    shellPresentAfterwards,
    traffic,
  };
}

function describeObservation(o: SignOutObservation): string {
  return [
    `activated via ${o.activatedVia}`,
    `menu still mounted immediately after the press: ${o.menuPresentImmediatelyAfterActivation}`,
    `Server Action POSTs: ${o.actionPosts.length} ${JSON.stringify(
      o.actionPosts.map((p) => p.via),
    )}`,
    `auth.sessions rows surviving: ${o.sessionsAfter}`,
    `live auth.refresh_tokens surviving: ${o.refreshTokensAfter}`,
    `auth cookies surviving: ${JSON.stringify(o.authCookiesAfter)}`,
    `url after the press: ${o.urlAfter}`,
    `url after a direct /dashboard navigation: ${o.dashboardUrlAfterwards}`,
    `authenticated shell served afterwards: ${o.shellPresentAfterwards}`,
    `console warnings: ${JSON.stringify(o.traffic.consoleWarnings)}`,
    `teardown-owned: ${JSON.stringify([...o.traffic.teardownOwned])}`,
    `settled independently: ${JSON.stringify([...o.traffic.settledIndependently])}`,
    `application console errors: ${JSON.stringify(
      applicationConsoleErrors(o.traffic.consoleErrors, o.traffic),
    )}`,
    `suppressed third-party telemetry: ${JSON.stringify(
      suppressedTelemetryErrors(o.traffic.consoleErrors, o.traffic),
    )}`,
    `page errors: ${JSON.stringify(o.traffic.pageErrors)}`,
  ].join(" | ");
}

function assertRealLogout(o: SignOutObservation, surface: string) {
  const measured = describeObservation(o);
  const claim = (text: string) => `${surface}: ${text}\n    MEASURED — ${measured}`;

  expect(
    o.actionPosts.length,
    claim("the Sign out Server Action DISPATCHED at all"),
  ).toBeGreaterThan(0);

  expect(
    o.actionPosts.length,
    claim("EXACTLY ONE logout submission, no double submit"),
  ).toBe(1);

  expect(
    o.sessionsAfter,
    claim("every auth.sessions row for this practitioner is gone"),
  ).toBe(0);

  expect(
    o.refreshTokensAfter,
    claim("no live auth.refresh_tokens row survives the logout"),
  ).toBe(0);

  expect(
    o.authCookiesAfter,
    claim("the Supabase auth cookie was cleared from the browser"),
  ).toEqual([]);

  expect(o.urlAfter, claim("the practitioner arrived at /login")).toMatch(
    /\/login/,
  );

  expect(
    o.dashboardUrlAfterwards,
    claim("a direct /dashboard navigation afterwards is refused"),
  ).toMatch(/\/login/);

  expect(
    o.shellPresentAfterwards,
    claim("no authenticated shell is served afterwards"),
  ).toBe(false);

  expect(
    o.traffic.pageErrors,
    claim("ordinary logout raises no runtime error"),
  ).toEqual([]);

  expect(
    applicationConsoleErrors(o.traffic.consoleErrors, o.traffic),
    claim("ordinary logout logs no console error from the application"),
  ).toEqual([]);
}

let seed: E2eSeed;
let ownerUserId: string;

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  ownerUserId = await authUserId(seed.ownerEmail);
});

async function loginFresh(page: Page): Promise<SignOutTraffic> {
  const traffic = recordSignOutTraffic(page);
  await loginAsOwner(page, seed);
  expect(
    await liveSessionCount(ownerUserId),
    "precondition: the practitioner holds a live session before signing out",
  ).toBeGreaterThan(0);
  expect(
    await authCookieNames(page),
    "precondition: the browser holds a Supabase auth cookie",
  ).not.toEqual([]);
  return traffic;
}

test.describe("SIGNOUT-01 · desktop AccountMenu", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  async function openAccountMenu(page: Page): Promise<Locator> {
    await page.getByRole("button", { name: APP_SHELL_NAV }).click();
    return page.getByRole("navigation", { name: "Account menu" });
  }

  test("pressing Sign out destroys the session, not just the menu", async ({
    page,
  }) => {
    const traffic = await loginFresh(page);
    const observation = await observeSignOut(
      page,
      ownerUserId,
      traffic,
      () => openAccountMenu(page),
      async (panel) => {
        await panel.getByRole("button", { name: "Sign out" }).click();
        return "pointer";
      },
    );
    assertRealLogout(observation, "desktop AccountMenu");
  });

  test("keyboard activation signs out too", async ({ page }) => {
    const traffic = await loginFresh(page);
    const observation = await observeSignOut(
      page,
      ownerUserId,
      traffic,
      () => openAccountMenu(page),
      async (panel) => {
        const button = panel.getByRole("button", { name: "Sign out" });
        await button.focus();
        await button.press("Enter");
        return "keyboard (Enter)";
      },
    );
    assertRealLogout(observation, "desktop AccountMenu (keyboard)");
  });

  test("ordinary account links still navigate and still close the menu", async ({
    page,
  }) => {
    await loginFresh(page);
    const panel = await openAccountMenu(page);
    await expect(panel).toBeVisible();
    await panel.getByRole("link", { name: "Settings" }).click();
    await page.waitForURL(/\/settings\/?(?:[?#].*)?$/, { timeout: 20_000 });
    await expect(panel, "the menu closed on an ordinary link").toHaveCount(0);

    const reopened = await openAccountMenu(page);
    await expect(reopened).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened, "Escape still dismisses").toHaveCount(0);

    const reopenedAgain = await openAccountMenu(page);
    await expect(reopenedAgain).toBeVisible();
    await page.mouse.click(5, 400);
    await expect(reopenedAgain, "an outside click still dismisses").toHaveCount(
      0,
    );
  });
});

test.describe("SIGNOUT-01 · phone-width MobileMenu", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });

  async function openMobileMenu(page: Page): Promise<Locator> {
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    return page.getByRole("navigation", { name: "Mobile navigation" });
  }

  test("tapping Sign out destroys the session, not just the sheet", async ({
    page,
  }) => {
    const traffic = await loginFresh(page);
    const observation = await observeSignOut(
      page,
      ownerUserId,
      traffic,
      () => openMobileMenu(page),
      async (panel) => {
        await panel.getByRole("button", { name: "Sign out" }).click();
        return "touch";
      },
    );
    assertRealLogout(observation, "mobile MobileMenu");
  });

  test("keyboard activation signs out too", async ({ page }) => {
    const traffic = await loginFresh(page);
    const observation = await observeSignOut(
      page,
      ownerUserId,
      traffic,
      () => openMobileMenu(page),
      async (panel) => {
        const button = panel.getByRole("button", { name: "Sign out" });
        await button.focus();
        await button.press("Enter");
        return "keyboard (Enter)";
      },
    );
    assertRealLogout(observation, "mobile MobileMenu (keyboard)");
  });

  test("ordinary sheet links still navigate and still close the sheet", async ({
    page,
  }) => {
    await loginFresh(page);
    const panel = await openMobileMenu(page);
    await expect(panel).toBeVisible();
    await panel.getByRole("link", { name: "Records" }).click();
    await page.waitForURL(/\/records/, { timeout: 20_000 });
    await expect(panel, "the sheet closed on an ordinary link").toHaveCount(0);

    const reopened = await openMobileMenu(page);
    await expect(reopened).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened, "Escape still dismisses").toHaveCount(0);

    const reopenedAgain = await openMobileMenu(page);
    await expect(reopenedAgain).toBeVisible();
    await page.mouse.click(5, 700);
    await expect(reopenedAgain, "an outside tap still dismisses").toHaveCount(0);
  });
});

test.describe("SIGNOUT-01 · after logout", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("refresh and back navigation do not resurrect the session", async ({
    page,
  }) => {
    const traffic = await loginFresh(page);
    const observation = await observeSignOut(
      page,
      ownerUserId,
      traffic,
      async () => {
        await page.getByRole("button", { name: APP_SHELL_NAV }).click();
        return page.getByRole("navigation", { name: "Account menu" });
      },
      async (panel) => {
        await panel.getByRole("button", { name: "Sign out" }).click();
        return "pointer";
      },
    );
    assertRealLogout(observation, "desktop AccountMenu (post-logout nav)");

    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    expect(page.url(), "a refresh stays unauthenticated").toMatch(/\/login/);

    await page.goBack();
    await page.waitForLoadState("domcontentloaded");
    expect(
      page.url(),
      "going back does not restore an authenticated route",
    ).toMatch(/\/login/);
    expect(
      await page.getByRole("button", { name: APP_SHELL_NAV }).count(),
      "no authenticated shell after going back",
    ).toBe(0);
    expect(
      await liveSessionCount(ownerUserId),
      "no session was resurrected",
    ).toBe(0);
  });

  test("an already-unauthenticated visitor is still routed to /login", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/, { timeout: 20_000 });
    await page.goto("/settings/profile");
    await page.waitForURL(/\/login/, { timeout: 20_000 });
  });
});

test.describe("SIGNOUT-01 · the form the server sends can be submitted without JavaScript", () => {
  for (const shell of [
    { name: "desktop AccountMenu", id: "signout-account" },
    { name: "phone-width MobileMenu", id: "signout-mobile" },
  ] as const) {
    test(`${shell.name}: the served markup carries a POST target and the action id`, async ({
      page,
      context,
    }) => {
      await loginFresh(page);
      await page.goto("/dashboard");

      const response = await context.request.get(
        new URL("/dashboard", page.url()).toString(),
      );
      expect(response.status()).toBe(200);
      const html = await response.text();

      const at = html.indexOf(`id="${shell.id}"`);
      expect(at, `${shell.name}: the sign-out form is in the served HTML`).toBeGreaterThan(
        -1,
      );
      const open = html.lastIndexOf("<form", at);
      const close = html.indexOf("</form>", at);
      expect(close, `${shell.name}: the form is closed`).toBeGreaterThan(open);
      const form = html.slice(open, close);

      expect(
        /\bmethod="POST"/i.test(form),
        `${shell.name}: the served form does not POST: ${form.slice(0, 200)}`,
      ).toBe(true);
      expect(
        /action="javascript:/.test(form),
        `${shell.name}: the action is a javascript: URL, so a browser cannot submit it`,
      ).toBe(false);

      expect(
        /name="\$ACTION_ID_[0-9a-f]+"/.test(form),
        `${shell.name}: no $ACTION_ID_ field; a native submission has nothing to dispatch: ${form.slice(0, 240)}`,
      ).toBe(true);
    });
  }

  test("the control in the panel submits that form by id, not one of its own", () => {
    const source = readFileSync(
      join(process.cwd(), "app/(app)/SignOutMenuItem.tsx"),
      "utf8",
    );
    const leaf = source
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");

    expect(leaf, "the stripper kept real code").toContain("form={formId}");
    expect(leaf).toContain('type="submit"');
    expect(leaf).not.toMatch(/<form[\s>]/);
  });
});

test.describe("SIGNOUT-01 · the teardown exception is scoped, not a blanket", () => {
  const RSC = (url: string) =>
    `Failed to fetch RSC payload for ${url}. Falling back to browser navigation. TypeError: Failed to fetch`;
  const OWNED = "http://localhost:3111/settings/profile";
  const NOT_OWNED = "http://localhost:3111/dashboard";
  const evidence = {
    logoutNavigated: true,
    teardownOwned: new Set<string>([OWNED]),
    settledIndependently: new Set<string>(),
    cancelledByNavigation: new Set<string>([OWNED]),
    ambiguousOwnership: new Set<string>(),
  };

  test("1. an RSC failure BEFORE the logout is real", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "before" }, evidence),
      "a failure before the logout was forgiven",
    ).toBe(false);
  });

  test("2. an EXPLICITLY CANCELLED owned request during the logout is forgiven", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "teardown" }, evidence),
    ).toBe(true);
  });

  test("OWNERSHIP ALONE NO LONGER FORGIVES ANYTHING", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "teardown" }, {
        logoutNavigated: true,
        teardownOwned: new Set<string>([OWNED]),
        settledIndependently: new Set<string>(),
        cancelledByNavigation: new Set<string>(),
        ambiguousOwnership: new Set<string>(),
      }),
      "a message was forgiven on ownership alone, with no evidence the navigation cancelled anything",
    ).toBe(false);
  });

  test("3. an UNRELATED RSC failure during the flow is real", () => {
    expect(
      isLogoutTeardownNoise(
        { text: RSC(NOT_OWNED), url: NOT_OWNED, phase: "teardown" },
        evidence,
      ),
      "a message was forgiven for a request the navigation never owned",
    ).toBe(false);
  });

  test("4. an RSC failure on the dashboard probe is real", () => {
    expect(
      isLogoutTeardownNoise(
        { text: RSC(NOT_OWNED), url: NOT_OWNED, phase: "after" },
        evidence,
      ),
      "a dashboard-probe failure inherited the teardown exception",
    ).toBe(false);
  });

  test("late reporting of an OWNED request is still the same teardown", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "after" }, evidence),
    ).toBe(true);
  });

  test("an OWNED request that failed on its own account is real", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "teardown" }, {
        logoutNavigated: true,
        teardownOwned: new Set<string>([OWNED]),
        settledIndependently: new Set<string>([OWNED]),
        cancelledByNavigation: new Set<string>([OWNED]),
        ambiguousOwnership: new Set<string>(),
      }),
      "a request that failed independently was forgiven as teardown",
    ).toBe(false);
  });

  test("the RULE (given the record) rejects a late independent failure", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "after" }, {
        logoutNavigated: true,
        teardownOwned: new Set<string>([OWNED]),
        settledIndependently: new Set<string>([OWNED]),
        cancelledByNavigation: new Set<string>([OWNED]),
        ambiguousOwnership: new Set<string>(),
      }),
      "a late-reported independent failure was forgiven as teardown",
    ).toBe(false);
  });

  test("the RESPONSE recorder captures an owned 500 that arrives after the window shuts", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/__late_owned_probe", async (route) => {
      await held;
      await route.fulfill({ status: 500, contentType: "text/plain", body: "boom" });
    });

    const key = new URL("/__late_owned_probe", page.url()).origin + "/__late_owned_probe";

    traffic.openTeardownWindow();
    const started = page.evaluate(() =>
      fetch("/__late_owned_probe").catch(() => undefined),
    );
    await expect
      .poll(() => traffic.teardownOwned.has(key), {
        timeout: 15_000,
        message: "the probe request was never recorded as teardown-owned",
      })
      .toBe(true);

    traffic.closeTeardownWindow();
    expect(traffic.phase, "precondition: the window is shut before the 500 lands").toBe(
      "after",
    );

    deliver();
    await started;

    await expect
      .poll(() => traffic.settledIndependently.has(key), {
        timeout: 10_000,
        message:
          "an owned request's 500 was not recorded because it arrived after the window shut",
      })
      .toBe(true);

    expect(
      isLogoutTeardownNoise(
        { text: RSC(key), url: key, phase: "after" },
        traffic,
      ),
      "the recorded independent failure was still forgiven",
    ).toBe(false);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("5. an ordinary console error is real, wherever it lands", () => {
    for (const phase of ["before", "teardown", "after"] as const) {
      for (const text of [
        "Failed to load resource: the server responded with a status of 500 (Internal Server Error)",
        "Uncaught TypeError: cannot read properties of null",
        "Failed to load resource: net::ERR_CONNECTION_REFUSED",
      ]) {
        expect(
          isLogoutTeardownNoise({ text, url: NOT_OWNED, phase }, evidence),
          `forgiven in ${phase}: ${text}`,
        ).toBe(false);
      }
    }
  });

  test("with NO logout navigation, the window forgives nothing", () => {
    expect(
      isLogoutTeardownNoise({ text: RSC(OWNED), url: OWNED, phase: "teardown" }, {
        logoutNavigated: false,
        teardownOwned: new Set<string>([OWNED]),
        settledIndependently: new Set<string>(),
        cancelledByNavigation: new Set<string>([OWNED]),
        ambiguousOwnership: new Set<string>(),
      }),
      "noise was forgiven for a logout that never navigated",
    ).toBe(false);
  });

  test("the HTTPS-First attempt is forgiven only for the logout's destination", () => {
    const ssl = "Failed to load resource: net::ERR_SSL_PROTOCOL_ERROR";
    expect(
      isLogoutTeardownNoise(
        { text: ssl, url: "https://localhost:3111/login", phase: "teardown" },
        evidence,
      ),
    ).toBe(true);
    expect(
      isLogoutTeardownNoise(
        { text: ssl, url: "https://localhost:3111/dashboard", phase: "teardown" },
        evidence,
      ),
      "forgiven for a document the logout never navigated to",
    ).toBe(false);
    expect(
      isLogoutTeardownNoise(
        { text: ssl, url: "http://localhost:3111/login", phase: "teardown" },
        evidence,
      ),
      "forgiven for a plain http URL this lane really does serve",
    ).toBe(false);
  });

  test("the REQUESTFAILED recorder captures an owned non-abort failure that arrives late", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/__late_failed_probe", async (route) => {
      await held;
      await route.abort("connectionrefused");
    });

    const key =
      new URL("/__late_failed_probe", page.url()).origin + "/__late_failed_probe";

    traffic.openTeardownWindow();
    const started = page.evaluate(() =>
      fetch("/__late_failed_probe").catch(() => undefined),
    );
    await expect
      .poll(() => traffic.teardownOwned.has(key), {
        timeout: 15_000,
        message: "the probe request was never recorded as teardown-owned",
      })
      .toBe(true);

    traffic.closeTeardownWindow();
    expect(
      traffic.phase,
      "precondition: the window is shut before the failure lands",
    ).toBe("after");

    deliver();
    await started;

    await expect
      .poll(() => traffic.settledIndependently.has(key), {
        timeout: 15_000,
        message:
          "an owned request's non-abort failure was not recorded because it arrived after the window shut",
      })
      .toBe(true);

    traffic.logoutNavigated = true;
    expect(
      isLogoutTeardownNoise({ text: RSC(key), url: key, phase: "after" }, traffic),
      "the recorded non-abort failure was still forgiven",
    ).toBe(false);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("an ABORTED owned request is NOT recorded as an independent settlement", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/__late_aborted_probe", async (route) => {
      await held;
      await route.abort("aborted");
    });

    const key =
      new URL("/__late_aborted_probe", page.url()).origin + "/__late_aborted_probe";

    traffic.openTeardownWindow();
    const started = page.evaluate(() =>
      fetch("/__late_aborted_probe").catch(() => undefined),
    );
    await expect
      .poll(() => traffic.teardownOwned.has(key), { timeout: 15_000 })
      .toBe(true);

    deliver();
    await started;
    await page.waitForTimeout(500);

    expect(
      traffic.settledIndependently.has(key),
      "an aborted request counted as settling independently, which would make the teardown exception forgive nothing",
    ).toBe(false);
    expect(
      traffic.cancelledByNavigation.has(key),
      "an explicit abort was not recorded as cancelled by the navigation, so genuine teardown noise would now read as a failure",
    ).toBe(true);
    traffic.logoutNavigated = true;
    expect(
      isLogoutTeardownNoise({ text: RSC(key), url: key, phase: "teardown" }, traffic),
      "an aborted, owned request was not forgiven as teardown",
    ).toBe(true);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("a COMPLETED owned 200 whose RSC payload is unusable stays RED", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/__late_badrsc_probe", async (route) => {
      await held;
      await route.fulfill({
        status: 200,
        contentType: "text/x-component",
        body: "<!doctype html><p>not a flight payload</p>",
      });
    });

    const key =
      new URL("/__late_badrsc_probe", page.url()).origin + "/__late_badrsc_probe";

    traffic.openTeardownWindow();
    const started = page.evaluate(() =>
      fetch("/__late_badrsc_probe").then(
        (r) => r.text(),
        () => undefined,
      ),
    );
    await expect
      .poll(() => traffic.teardownOwned.has(key), {
        timeout: 15_000,
        message: "the probe request was never recorded as teardown-owned",
      })
      .toBe(true);

    traffic.closeTeardownWindow();
    expect(
      traffic.phase,
      "precondition: the window is shut before the response completes",
    ).toBe("after");

    deliver();
    await started;

    expect(
      traffic.cancelledByNavigation.has(key),
      "a request nobody aborted was recorded as cancelled by the navigation",
    ).toBe(false);
    expect(
      traffic.teardownOwned.has(key),
      "precondition: the request IS owned, so this proves ownership does not forgive",
    ).toBe(true);

    traffic.logoutNavigated = true;
    expect(
      isLogoutTeardownNoise({ text: RSC(key), url: key, phase: "after" }, traffic),
      "a completed 200 with an unusable RSC payload was forgiven as logout teardown noise",
    ).toBe(false);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("an abort on ONE _rsc request does not forgive another on the same path", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliverAbort!: () => void;
    let deliverBody!: () => void;
    const abortHeld = new Promise<void>((r) => (deliverAbort = r));
    const bodyHeld = new Promise<void>((r) => (deliverBody = r));

    await page.route("**/__collision_probe*", async (route) => {
      if (route.request().url().includes("_rsc=doomed")) {
        await abortHeld;
        await route.abort("aborted");
        return;
      }
      await bodyHeld;
      await route.fulfill({
        status: 200,
        contentType: "text/x-component",
        body: "<!doctype html><p>not a flight payload</p>",
      });
    });

    const key =
      new URL("/__collision_probe", page.url()).origin + "/__collision_probe";

    traffic.openTeardownWindow();
    const both = page.evaluate(() =>
      Promise.all([
        fetch("/__collision_probe?_rsc=doomed").catch(() => undefined),
        fetch("/__collision_probe?_rsc=intact").then(
          (r) => r.text(),
          () => undefined,
        ),
      ]),
    );

    await expect
      .poll(() => traffic.teardownOwned.has(key), { timeout: 15_000 })
      .toBe(true);

    deliverAbort();
    deliverBody();
    await both;
    await page.waitForTimeout(500);

    expect(
      traffic.cancelledByNavigation.has(key),
      "precondition: the aborted request was recorded, so without the ambiguity guard it would forgive the other one",
    ).toBe(true);
    expect(
      traffic.ambiguousOwnership.has(key),
      "two owned requests on one path were not marked ambiguous",
    ).toBe(true);

    traffic.logoutNavigated = true;
    expect(
      isLogoutTeardownNoise({ text: RSC(key), url: key, phase: "after" }, traffic),
      "an abort on one _rsc request forgave a decoding failure on another request to the same path",
    ).toBe(false);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

test.describe("SIGNOUT-01 · the logout boundary is quiescent by construction", () => {
  test("7. the boundary WAITS for an outstanding RSC request, then proceeds", async ({
    page,
  }) => {
    await page.goto("/login");
    const traffic = recordSignOutTraffic(page);

    let deliver!: () => void;
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/__rsc_quiescence_probe*", async (route) => {
      await held;
      await route.fulfill({ status: 200, contentType: "text/x-component", body: "0:null\n" });
    });

    const key =
      new URL("/__rsc_quiescence_probe", page.url()).origin +
      "/__rsc_quiescence_probe";

    const started = page.evaluate(() =>
      fetch("/__rsc_quiescence_probe?_rsc=probe", {
        headers: { RSC: "1", "Next-Router-Prefetch": "1" },
      }).then(
        (r) => r.text(),
        () => undefined,
      ),
    );

    await expect
      .poll(() => traffic.rscOutstanding().includes(key), {
        timeout: 15_000,
        message: "the RSC probe was never tracked as outstanding",
      })
      .toBe(true);

    let blocked: Error | null = null;
    await awaitRscQuiescence(traffic, { timeout: 2_000, stableFor: 250 }).catch(
      (e: Error) => {
        blocked = e;
      },
    );
    expect(
      blocked,
      "quiescence was declared while an RSC request was still outstanding — the logout boundary would open mid-prefetch",
    ).not.toBeNull();
    expect(
      String(blocked),
      "the diagnostic does not name the outstanding request",
    ).toContain("__rsc_quiescence_probe");
    expect(
      String(blocked),
      "the diagnostic does not distinguish outstanding work from a resetting idle window",
    ).toContain("still outstanding");

    deliver();
    await started;
    await awaitRscQuiescence(traffic, { timeout: 15_000, stableFor: 250 });
    expect(
      traffic.rscOutstanding(),
      "quiescence returned with RSC work still outstanding",
    ).toEqual([]);

    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});
test.describe("SIGNOUT-01 · the telemetry exception names a real tunnel", () => {
  test("the Sentry tunnel route this spec forgives is the one the app configures", () => {
    const client = readFileSync(join(process.cwd(), "instrumentation-client.ts"), "utf8");
    expect(
      client,
      `instrumentation-client.ts no longer routes Sentry through ${SENTRY_TUNNEL_ROUTE}, so forgiving that path is no longer justified`,
    ).toContain(`tunnel: "${SENTRY_TUNNEL_ROUTE}"`);
    const route = readFileSync(join(process.cwd(), `app${SENTRY_TUNNEL_ROUTE}/route.ts`), "utf8");
    expect(route, `app${SENTRY_TUNNEL_ROUTE}/route.ts is no longer the Sentry tunnel`).toContain("sentryEnvelopeUpstreamUrl");
  });
});
