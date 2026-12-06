import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import {
  getOwnerPractitionerId,
  seedE2eMember,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";

test.describe.configure({ mode: "serial" });

const REBOOK = `Rebook Rita ${randomUUID().slice(0, 6)}`;
const CONSULT = `Consult Cara ${randomUUID().slice(0, 6)}`;
const BOOKED = `Booked Bella ${randomUUID().slice(0, 6)}`;
const NOPLAN = `Noplan Nadia ${randomUUID().slice(0, 6)}`;

let seed: E2eSeed;
let member: { email: string; displayName: string; practitionerId: string };
let rebookClientId: string;
let consultClientId: string;
let bookedClientId: string;
let noplanClientId: string;
let planless: E2eSeed;
let wide: E2eSeed;

const cardFor = (page: Page, label: string) =>
  page.getByRole("heading", { name: label, exact: true }).locator("..");

const figureIn = (card: Locator) => card.locator("p.tabular-nums");

const worklistOf = (page: Page) =>
  page.getByRole("heading", { name: "Who to rebook", exact: true }).locator("..");

const primaryNav = (page: Page) =>
  page.getByRole("navigation", { name: "Primary navigation" });

const mobileNav = (page: Page) =>
  page.getByRole("navigation", { name: "Mobile navigation" });

const mobileWorkingSurfaces = (page: Page) =>
  mobileNav(page).locator('xpath=./a | ./div[@role="group"]/a');

const PHONE = { width: 390, height: 844 };

const DESKTOP_FROM = 1024;

const WIDTHS = [375, 430, 767, 768, 810, 859, 912, 1023, 1024, 1100, 1280];

async function assertShellAt(
  page: Page,
  width: number,
  opts: { owner: boolean },
): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  const at = `${width}px`;
  const desktop = width >= DESKTOP_FROM;

  const nav = primaryNav(page);
  const menuButton = page.getByRole("button", { name: "Open navigation menu" });
  const bell = page.getByRole("link", { name: /^Notifications/ });
  const searchInput = page.getByRole("searchbox", { name: "Search Hone" });
  const searchButton = page.getByRole("button", { name: "Search Hone" });
  const accountButton = page.getByRole("button", { name: "Open account menu" });

  await expect(nav, `${at}: desktop primary nav`).toHaveCount(desktop ? 1 : 0);
  await expect(menuButton, `${at}: compact Menu button`).toHaveCount(
    desktop ? 0 : 1,
  );

  await expect(bell, `${at}: notifications bell`).toHaveCount(1);
  await expect(searchInput, `${at}: desktop search input`).toHaveCount(
    desktop ? 1 : 0,
  );
  await expect(searchButton, `${at}: compact search button`).toHaveCount(
    desktop ? 0 : 1,
  );
  await expect(accountButton, `${at}: desktop account button`).toHaveCount(
    desktop ? 1 : 0,
  );

  const doc = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(
    doc.scroll,
    `${at}: page must not scroll horizontally (scrollWidth ${doc.scroll} vs clientWidth ${doc.client})`,
  ).toBeLessThanOrEqual(doc.client);

  if (desktop) {
    const items = nav.getByRole("link");
    await expect(items, `${at}: the primary row`).toHaveText(["Dashboard", "Clients", "Calendar", "Records"]);
    await expect(
      nav.getByRole("button", { name: "Business", exact: true }),
      `${at}: Business menu is owner-only`,
    ).toHaveCount(opts.owner ? 1 : 0);
    const boxes = await items.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, height: r.height, right: r.right };
      }),
    );
    if (opts.owner) {
      const rb = await nav
        .getByRole("button", { name: "Business", exact: true })
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, height: r.height, right: r.right };
        });
      boxes.push(rb);
    }
    const first = boxes[0]!;
    for (const [i, b] of boxes.entries()) {
      expect(b.top, `${at}: item ${i} shares the row's top edge`).toBeCloseTo(
        first.top,
        1,
      );
      expect(b.height, `${at}: item ${i} shares the row's height`).toBeCloseTo(
        first.height,
        1,
      );
    }
    const rowEnd = Math.max(...boxes.map((b) => b.right));
    for (const [label, control] of [
      ["global search", searchInput],
      ["notifications bell", bell],
      ["account menu", accountButton],
    ] as const) {
      const box = (await control.boundingBox())!;
      expect(
        rowEnd,
        `${at}: the primary row must end before the ${label} begins`,
      ).toBeLessThanOrEqual(box.x + 0.5);
    }
    await expect(mobileNav(page), `${at}: no compact sheet`).toHaveCount(0);
    return;
  }

  for (const [label, control] of [
    ["Menu button", menuButton],
    ["search button", searchButton],
    ["notifications bell", bell],
  ] as const) {
    const box = (await control.boundingBox())!;
    expect(box.height, `${at}: ${label} keeps a 44px target`).toBeGreaterThanOrEqual(44);
  }

  await menuButton.click();
  const sheet = mobileNav(page);
  await expect(sheet, `${at}: the Menu opens`).toBeVisible();
  await expect(mobileWorkingSurfaces(page), `${at}: working surfaces`).toHaveText(
    opts.owner
      ? ["Dashboard", "Clients", "Calendar", "Records", "Capacity", "Statements", "Analytics"]
      : ["Dashboard", "Clients", "Calendar", "Records"],
  );
  await expect(
    sheet.getByTestId("mobile-nav-business-heading"),
    `${at}: the Business group is owner-only`,
  ).toHaveCount(opts.owner ? 1 : 0);
  await expect(sheet.locator('a[href="/dashboard/capacity"]')).toHaveCount(
    opts.owner ? 1 : 0,
  );
  await expect(sheet.locator('a[href="/financials/statement"]')).toHaveCount(
    opts.owner ? 1 : 0,
  );
  await expect(sheet.locator('a[href="/financials/analytics"]'), `${at}: Analytics is owner-only`).toHaveCount(
    opts.owner ? 1 : 0,
  );
  await expect(
    sheet.getByRole("link", { name: "Settings" }),
    `${at}: Settings still reachable`,
  ).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: "Sign out" }),
    `${at}: Sign out still reachable`,
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet, `${at}: the Menu closes again`).toHaveCount(0);
}

async function newClient(studioId: string, name: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `insert into public.clients (id, studio_id, name)
     values (gen_random_uuid(), $1, $2) returning id`,
    [studioId, name],
  );
  return rows[0]!.id;
}

async function openPlan(studioId: string, clientId: string): Promise<void> {
  await sql(
    `insert into public.treatment_plans
       (studio_id, client_id, name, suggested_visit_count, status)
     values ($1, $2, 'E2E plan', 6, 'active')`,
    [studioId, clientId],
  );
}

async function newService(
  studioId: string,
  name: string,
  modality: "laser" | "consultation",
): Promise<string> {
  const rows = await sql<{ id: string }>(
    `insert into public.services
       (id, studio_id, name, modality, default_duration_minutes, price_cents, active)
     values (gen_random_uuid(), $1, $2, $3, 60, 0, true) returning id`,
    [studioId, name, modality],
  );
  return rows[0]!.id;
}

async function seedFutureWithService(
  studioId: string,
  practitionerId: string,
  clientId: string,
  serviceId: string,
  daysOut: number,
): Promise<void> {
  await sql(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, service_id, starts_at, ends_at,
        duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     values (gen_random_uuid(), $1, $2, $3, $4,
             now() + ($5 || ' days')::interval,
             now() + ($5 || ' days')::interval + interval '60 min',
             60, 0, now() + ($5 || ' days')::interval + interval '60 min', 'confirmed')`,
    [studioId, clientId, practitionerId, serviceId, String(daysOut)],
  );
}

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  member = await seedE2eMember(seed);
  const ownerPractitionerId = await getOwnerPractitionerId(seed.studioId);

  const treatment = await newService(seed.studioId, `E2E Laser ${seed.runId}`, "laser");
  const consultation = await newService(
    seed.studioId,
    `E2E Consult ${seed.runId}`,
    "consultation",
  );

  rebookClientId = await newClient(seed.studioId, REBOOK);
  await openPlan(seed.studioId, rebookClientId);

  consultClientId = await newClient(seed.studioId, CONSULT);
  await openPlan(seed.studioId, consultClientId);
  await seedFutureWithService(
    seed.studioId,
    ownerPractitionerId,
    consultClientId,
    consultation,
    7,
  );

  bookedClientId = await newClient(seed.studioId, BOOKED);
  await openPlan(seed.studioId, bookedClientId);
  await seedFutureWithService(
    seed.studioId,
    ownerPractitionerId,
    bookedClientId,
    treatment,
    9,
  );

  noplanClientId = await newClient(seed.studioId, NOPLAN);

  planless = await seedE2eStudio();

  wide = await seedE2eStudio();
  await sql(
    `update public.practitioners set display_name = $1
      where studio_id = $2 and role = 'owner'`,
    ["Wilhelmina-Konstantina", wide.studioId],
  );
});

test("an owner reaches the capacity briefing", async ({ page }) => {
  expect(E2E_APP_ORIGIN).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)/);
  await loginAsOwner(page, seed);
  await page.goto("/dashboard/capacity");

  await expect(page.getByRole("heading", { name: "Practice capacity" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Clients", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Future treatment booking depth" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Current clients’ upcoming treatment time" }),
  ).toBeVisible();
});

test("an ordinary practitioner is refused the owner aggregate", async ({ page }) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/dashboard/capacity");

  await expect(
    page.getByText("Only studio owners can see practice capacity."),
  ).toBeVisible();

  for (const section of [
    "Clients",
    "Future treatment booking depth",
    "Current clients’ upcoming treatment time",
  ]) {
    await expect(
      page.getByRole("heading", { name: section, exact: true }),
      `the ${section} section must not reach a practitioner`,
    ).toHaveCount(0);
  }

  await expect(page.locator("p.tabular-nums")).toHaveCount(0);

  await expect(page.getByText("Who to rebook")).toHaveCount(0);
  for (const name of [REBOOK, CONSULT, BOOKED, NOPLAN]) {
    await expect(page.getByText(name), `${name} must not reach a practitioner`).toHaveCount(0);
  }
  await expect(page.locator('a[href^="/clients/"]')).toHaveCount(0);
});

test("the worklist names who to rebook, and the name opens that client", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard/capacity");

  await expect(page.getByRole("heading", { name: "Who to rebook" })).toBeVisible();
  const link = worklistOf(page).getByRole("link", { name: REBOOK });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `/clients/${rebookClientId}`);

  await link.click();
  await page.waitForURL(`**/clients/${rebookClientId}**`);
  await expect(page.getByRole("heading", { name: REBOOK })).toBeVisible();
});

test("a CONSULTATION-only client is still on the rebooking list", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard/capacity");

  const consultLink = worklistOf(page).getByRole("link", { name: CONSULT });
  await expect(consultLink).toBeVisible();
  await expect(consultLink).toHaveAttribute("href", `/clients/${consultClientId}`);

  await expect(page.getByText(/nothing booked/i)).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "No treatment booked", exact: true }),
  ).toBeVisible();
});

test("a client with a future TREATMENT is not on the rebooking list", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard/capacity");

  await expect(page.getByRole("heading", { name: "Who to rebook" })).toBeVisible();
  await expect(worklistOf(page).getByRole("link", { name: BOOKED })).toHaveCount(0);
  await expect(page.getByRole("link", { name: BOOKED })).toHaveCount(0);
  await expect(page.getByText(BOOKED)).toHaveCount(0);

  await page.goto(`/clients/${bookedClientId}`);
  await expect(page.getByRole("heading", { name: BOOKED })).toBeVisible();
});

test("the worklist holds exactly the qualifying clients, and matches its own count", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard/capacity");

  const worklist = page.getByRole("heading", { name: "Who to rebook" }).locator("..");

  await expect(worklist.getByRole("link", { name: REBOOK })).toHaveAttribute(
    "href",
    `/clients/${rebookClientId}`,
  );
  await expect(worklist.getByRole("link", { name: CONSULT })).toHaveAttribute(
    "href",
    `/clients/${consultClientId}`,
  );

  await expect(worklist.getByRole("link", { name: BOOKED })).toHaveCount(0);
  await expect(worklist.getByRole("link", { name: NOPLAN })).toHaveCount(0);
  await page.goto(`/clients/${noplanClientId}`);
  await expect(page.getByRole("heading", { name: NOPLAN })).toBeVisible();

  await page.goto("/dashboard/capacity");
  const rendered = await page.locator('a[href^="/clients/"]').count();
  expect(rendered).toBe(2);

  const countCard = cardFor(page, "No future treatment booked");
  await expect(countCard).toContainText(
    "Active treatment clients with no upcoming treatment appointment",
  );
  await expect(figureIn(countCard)).toHaveText(String(rendered));
});

test("a studio with no treatment plans suppresses the six plan-dependent figures, and offers no list", async ({
  page,
}) => {
  await loginAsOwner(page, planless);
  await page.goto("/dashboard/capacity");

  await expect(page.getByRole("heading", { name: "Practice capacity" })).toBeVisible();

  const SUPPRESSED = [
    "Active treatment clients",
    "No future treatment booked",
    "No treatment booked",
    "1 or more treatments",
    "2 or more treatments",
    "3 or more treatments",
  ];
  for (const label of SUPPRESSED) {
    const card = cardFor(page, label);
    await expect(card, `${label} must refuse to answer`).toContainText(
      "Not enough evidence yet",
    );
    await expect(card, `${label} must say WHY it cannot answer`).toContainText(
      "No open treatment plan for a current client is on file, so who is in active treatment cannot be established. It is not zero.",
    );
    await expect(figureIn(card), `${label} must render no number`).toHaveCount(0);
  }
  await expect(page.getByText("Not enough evidence yet")).toHaveCount(
    SUPPRESSED.length,
  );
  await expect(
    page.getByText(/No open treatment plan for a current client is on file/),
  ).toHaveCount(SUPPRESSED.length);

  for (const known of ["Client records", "Treatment time booked"]) {
    const card = cardFor(page, known);
    await expect(card).not.toContainText("Not enough evidence yet");
    await expect(figureIn(card)).toHaveCount(1);
  }

  await expect(page.getByRole("heading", { name: "Who to rebook" })).toHaveCount(0);
  await expect(page.locator('a[href^="/clients/"]')).toHaveCount(0);
});

test("an owner can find the capacity page from search", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/clients");
  const searchBox = page.getByPlaceholder("Search clients, appointments, notes...");
  await searchBox.fill("capacity");
  const searchWidget = searchBox.locator("..");
  const result = searchWidget.getByRole("link", { name: /Practice capacity/ });
  await expect(result).toHaveCount(1);
  await expect(result).toBeVisible();
  await expect(result).toHaveAttribute("href", "/dashboard/capacity");
  await result.click();
  await page.waitForURL("**/dashboard/capacity");
  await expect(page.getByRole("heading", { name: "Practice capacity" })).toBeVisible();
});

test("the dashboard offers the owner a capacity CTA that reaches the page", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");

  const main = page.getByRole("main");
  const cta = main.getByRole("link", { name: /Practice capacity/ });
  await expect(cta).toHaveCount(1);
  await expect(cta).toHaveAttribute("href", "/dashboard/capacity");
  await expect(main.locator('a[href="/dashboard/capacity"]')).toHaveCount(1);

  await cta.click();
  await page.waitForURL("**/dashboard/capacity");
  await expect(page.getByRole("heading", { name: "Practice capacity" })).toBeVisible();
});

test("an ordinary practitioner is offered the capacity entry neither in search nor on the dashboard", async ({
  page,
}) => {
  await loginByMagicLink(page, member.email);

  await page.goto("/clients");
  await page
    .getByPlaceholder("Search clients, appointments, notes...")
    .fill("capacity");
  await expect(page.getByRole("link", { name: /Practice capacity/ })).toHaveCount(0);
  await expect(page.getByText("No results found.")).toBeVisible();

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Today" }).first()).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: /Practice capacity/ })).toHaveCount(0);
  await expect(main.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Practice capacity/ })).toHaveCount(0);
  await expect(page.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
});

test("an owner's desktop navigation carries the Business menu, once, and it reaches Capacity and the Statements", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");

  const nav = primaryNav(page);
  await expect(nav).toBeVisible();
  const business = nav.getByRole("button", { name: "Business", exact: true });
  await expect(business).toHaveCount(1);
  await expect(business).toHaveAttribute("aria-expanded", "false");
  await expect(nav.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  await expect(nav.locator('a[href="/financials/statement"]')).toHaveCount(0);
  await expect(nav.locator('a[href="/financials/analytics"]')).toHaveCount(0);

  await expect(nav.getByRole("link")).toHaveText(["Dashboard", "Clients", "Calendar", "Records"]);

  await business.click();
  await expect(business).toHaveAttribute("aria-expanded", "true");
  const panel = nav.getByRole("group", { name: "Business" });
  await expect(panel.getByRole("link")).toHaveText(["Capacity", "Statements", "Analytics"]);
  await expect(nav.locator('a[href="/dashboard/capacity"]')).toHaveCount(1);
  await expect(nav.locator('a[href="/financials/statement"]')).toHaveCount(1);
  await expect(nav.locator('a[href="/financials/analytics"]')).toHaveCount(1);
  await expect(panel.getByRole("link", { name: "Analytics", exact: true })).toHaveAttribute("href", "/financials/analytics");

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(business).toBeFocused();

  await business.focus();
  await page.keyboard.press("Enter");
  await expect(business).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(business).toBeFocused();
  await business.click();
  await panel.getByRole("link").last().focus();
  await page.keyboard.press("Tab");
  await expect(panel).toHaveCount(0);
  await business.click();
  await expect(panel).toBeVisible();
  await page.getByRole("main").click({ position: { x: 5, y: 5 } });
  await expect(panel).toHaveCount(0);

  await business.click();
  await panel.getByRole("link", { name: "Capacity", exact: true }).click();
  await page.waitForURL("**/dashboard/capacity");
  await page.goBack();
  await page.waitForURL("**/dashboard");
  await expect(business).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toHaveCount(0);

  await expect(
    page.getByRole("main").locator('a[href="/dashboard/capacity"]'),
  ).toHaveCount(1);
  await expect(nav.getByRole("link", { name: /Practice capacity/ })).toHaveCount(0);

  await business.click();
  await panel.getByRole("link", { name: "Capacity", exact: true }).click();
  await page.waitForURL("**/dashboard/capacity");
  await expect(page.getByRole("heading", { name: "Practice capacity" })).toBeVisible();
  await expect(primaryNav(page).getByRole("button", { name: "Business", exact: true })).toHaveAttribute("aria-current", "page");

  await primaryNav(page).getByRole("button", { name: "Business", exact: true }).click();
  await primaryNav(page).getByRole("link", { name: "Statements", exact: true }).click();
  await page.waitForURL("**/financials/statement");
});

test("an owner starts on the dashboard, opens Business, then Statements, and chooses a month", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");

  const nav = primaryNav(page);
  await nav.getByRole("button", { name: "Business", exact: true }).click();
  await nav.getByRole("link", { name: "Statements", exact: true }).click();
  await page.waitForURL("**/financials/statement");
  await expect(page.getByText("This studio's payment currency is not set, so money cannot be totalled. Nothing is shown.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monthly statements" })).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "Business", exact: true })).toHaveAttribute("aria-current", "page");

  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','e2e business menu statement')
     on conflict (studio_id) do nothing`,
    [seed.studioId],
  );
  try {
    await page.goto("/financials/statement");
    await expect(page.getByRole("heading", { name: "Monthly statements" })).toBeVisible();
    await nav.getByRole("button", { name: "Business", exact: true }).click();
    await expect(nav.getByRole("link", { name: "Statements", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Capacity", exact: true })).not.toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");

    const picker = page.getByRole("form", { name: "Choose a month" });
    await picker.getByLabel("Month").fill("2026-01");
    await page.waitForURL("**/financials/statement?month=2026-01");
    await expect(page.getByRole("heading", { name: "Monthly statements" })).toBeVisible();
    await expect(page.getByText("January 2026 · Total collected")).toBeVisible();
    await expect(picker.getByLabel("Month")).toHaveValue("2026-01");
  } finally {
    await sql(`delete from public.studio_payment_jurisdictions where studio_id = $1 and verification_reference = 'e2e business menu statement'`, [seed.studioId]);
  }
});

test("a slow navigation from the Business menu keeps its pending mark visible, then the menu closes", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  await page.route("**/financials/statement**", async (route) => {
    const h = route.request().headers();
    if (h["rsc"] && !h["next-router-prefetch"]) await new Promise((r) => setTimeout(r, 4000));
    await route.continue();
  });
  const nav = primaryNav(page);
  await nav.getByRole("button", { name: "Business", exact: true }).click();
  const statements = nav.locator('a[href="/financials/statement"]');
  await statements.click();
  await expect(nav.getByRole("group", { name: "Business" })).toBeVisible();
  await expect(statements.locator('[data-link-pending="true"]')).toBeVisible();
  await expect(statements.getByRole("status")).toHaveText("Opening Statements…");
  await page.screenshot({ path: process.env.HONE_SHOT_DIR ? `${process.env.HONE_SHOT_DIR}/05-pending-mark-1440.png` : undefined });
  await page.waitForURL("**/financials/statement");
  await expect(nav.getByRole("group", { name: "Business" })).toHaveCount(0);
});

test("a practitioner typing the statement URL is refused, with no money shown", async ({ page }) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/clients");
  await page.getByPlaceholder("Search clients, appointments, notes...").fill("monthly statement");
  await expect(page.getByText("No results found.")).toBeVisible();
  await expect(page.locator('a[href="/financials/statement"]')).toHaveCount(0);
  await page.goto("/financials/statement");
  await expect(page.getByText("Only the studio owner can see the money statement.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monthly statements" })).toHaveCount(0);
});

test("a practitioner gets no Business entry on the desktop nav, and the route still refuses them", async ({
  page,
}) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/dashboard");

  const nav = primaryNav(page);
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link")).toHaveText([
    "Dashboard",
    "Clients",
    "Calendar",
    "Records",
  ]);
  await expect(
    nav.getByRole("link", { name: "Business", exact: true }),
  ).toHaveCount(0);
  await expect(nav.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  await expect(nav.locator('a[href="/financials/statement"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Business", exact: true })).toHaveCount(0);

  await expect(
    page.getByRole("link", { name: "Business", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  await expect(page.locator('a[href="/financials/statement"]')).toHaveCount(0);

  await page.goto("/dashboard/capacity");
  await expect(
    page.getByText("Only studio owners can see practice capacity."),
  ).toBeVisible();
  await expect(page.locator("p.tabular-nums")).toHaveCount(0);
  await expect(page.getByText("Who to rebook")).toHaveCount(0);
  await expect(page.locator('a[href^="/clients/"]')).toHaveCount(0);
  for (const name of [REBOOK, CONSULT, BOOKED, NOPLAN]) {
    await expect(page.getByText(name)).toHaveCount(0);
  }
});

test("an owner's mobile menu carries the Business group, and tapping an item closes the menu and lands", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard");

  await expect(primaryNav(page)).toHaveCount(0);

  const menuButton = page.getByRole("button", { name: "Open navigation menu" });
  await menuButton.click();
  const nav = mobileNav(page);
  await expect(nav).toBeVisible();

  await expect(nav.getByTestId("mobile-nav-business-heading")).toHaveText("Business");
  await expect(nav.getByRole("group", { name: "Business" })).toHaveCount(1);
  expect(await nav.ariaSnapshot()).toContain('group "Business"');
  const business = nav.getByRole("link", { name: "Capacity", exact: true });
  await expect(business).toHaveCount(1);
  await expect(business).toHaveAttribute("href", "/dashboard/capacity");
  const statement = nav.getByRole("link", { name: "Statements", exact: true });
  await expect(statement).toHaveCount(1);
  await expect(statement).toHaveAttribute("href", "/financials/statement");
  expect((await statement.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const analytics = nav.getByRole("link", { name: "Analytics", exact: true });
  await expect(analytics).toHaveCount(1);
  await expect(analytics).toHaveAttribute("href", "/financials/analytics");
  expect((await analytics.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(nav.locator('a[href="/dashboard/capacity"]')).toHaveCount(1);

  await expect(mobileWorkingSurfaces(page)).toHaveText([
    "Dashboard",
    "Clients",
    "Calendar",
    "Records",
    "Capacity",
    "Statements",
    "Analytics",
  ]);
  await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();

  const box = (await business.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);

  await business.click();
  await page.waitForURL("**/dashboard/capacity");
  await expect(nav).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Practice capacity" }),
  ).toBeVisible();
});

test("a practitioner's mobile menu has no Business entry", async ({ page }) => {
  await loginByMagicLink(page, member.email);
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard");

  await expect(primaryNav(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  const nav = mobileNav(page);
  await expect(nav).toBeVisible();

  await expect(mobileWorkingSurfaces(page)).toHaveText([
    "Dashboard",
    "Clients",
    "Calendar",
    "Records",
  ]);
  await expect(
    nav.getByRole("link", { name: "Business", exact: true }),
  ).toHaveCount(0);
  await expect(nav.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  await expect(nav.locator('a[href="/financials/statement"]')).toHaveCount(0);
  await expect(nav.getByTestId("mobile-nav-business-heading")).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
});

test("the shell is compact below 1024 and full desktop from 1024 — ordinary identity", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  for (const width of WIDTHS) {
    await assertShellAt(page, width, { owner: true });
  }
});

test("the shell is compact below 1024 and full desktop from 1024 — long identity, the worst case", async ({
  page,
}) => {
  await loginAsOwner(page, wide);
  await page.goto("/dashboard");
  for (const width of WIDTHS) {
    await assertShellAt(page, width, { owner: true });
  }
});

test("a practitioner gets no Business at any width, in either shell mode", async ({
  page,
}) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/dashboard");
  for (const width of WIDTHS) {
    await assertShellAt(page, width, { owner: false });
    await expect(
      page.getByRole("link", { name: "Business", exact: true }),
      `${width}px: Business must not reach a practitioner`,
    ).toHaveCount(0);
    await expect(page.locator('a[href="/dashboard/capacity"]')).toHaveCount(0);
  }
});

for (const viewport of [{ width: 1440, height: 900 }, PHONE]) {
  test(`an owner reaches Waitlist analytics and changes capacity at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await loginAsOwner(page, seed);
    await page.goto("/financials/analytics");
    const tabs = page.getByRole("list", { name: "Analytics sections" });
    const waitlist = tabs.getByRole("link", { name: "Waitlist", exact: true });
    await expect(waitlist).toBeVisible();
    expect((await waitlist.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await waitlist.click();
    await page.waitForURL("**/financials/analytics/waitlist");
    await expect(page.getByRole("heading", { name: "Waitlist", exact: true })).toBeVisible();
    await expect(tabs.locator('[aria-current="page"]')).toHaveText("Waitlist");
    await expect(page.getByRole("heading", { name: "From invitation to booking" })).toBeVisible();
    const engagement = page.getByRole("heading", { name: "Delivery and engagement" }).locator("..");
    await expect(engagement.getByText("Invitation-page views", { exact: true }).locator("..").getByText("Not tracked", { exact: true })).toBeVisible();
    await expect(engagement.getByText("Email opens", { exact: true }).locator("..").getByText("Not tracked", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review waitlist", exact: true })).toHaveAttribute("href", "/waitlist");
    const planner = page.getByRole("form", { name: "Consultation capacity" });
    await planner.getByLabel("Look ahead").selectOption("14");
    await planner.getByRole("button", { name: "Show capacity", exact: true }).click();
    await expect(page).toHaveURL(/\/financials\/analytics\/waitlist\?.*days=14/);
    await expect(planner.getByLabel("Look ahead")).toHaveValue("14");
    await expect(page.getByText("Invitations issued in the last 30 days", { exact: false })).toBeVisible();
    const geometry = await page.locator("main").evaluate((main) => ({ width: main.clientWidth, scrollWidth: main.scrollWidth }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
    await tabs.getByRole("link", { name: "Clients", exact: true }).click();
    await page.waitForURL("**/financials/analytics/clients");
    await expect(tabs.locator('[aria-current="page"]')).toHaveText("Clients");
  });
}

test("a practitioner cannot read Waitlist analytics by navigating directly", async ({ page }) => {
  await loginByMagicLink(page, member.email);
  await page.goto("/financials/analytics/waitlist");
  await expect(page.getByText(/Only the studio owner can (see|open) [Aa]nalytics\./)).toBeVisible();
  await expect(page.getByRole("heading", { name: "From invitation to booking" })).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Consultation capacity" })).toHaveCount(0);
});
