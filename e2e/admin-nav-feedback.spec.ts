import { expect, test, type Locator, type Page } from "@playwright/test";
import { insertBareStudio, seedOperatorAuthUser, sql } from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { settled } from "./helpers/settled";
const NAMES = ["Overview", "Studios", "Onboarding", "Subscriptions", "Revenue", "Taxes", "Operations", "Texting", "Terms notice", "Leads", "Support access", "Feature rollouts", "Audit history", "Exit to Hone", "Sign out"] as const;
const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const ring = (l: Locator) => l.evaluate((e) => getComputedStyle(e).boxShadow);
async function loginOperator(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  await page.goto(await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen }));
}
function control(page: Page, name: (typeof NAMES)[number]): Locator {
  const bar = page.locator("#admin-nav");
  if (name === "Sign out") return bar.getByRole("button", { name });
  return name === "Operations" ? bar.getByRole("link", { name: /^Operations/ }) : bar.getByRole("link", { name, exact: true });
}
async function openGroups(page: Page): Promise<void> {
  for (const group of await page.locator("#admin-nav summary").all()) await group.click();
}
async function threeStates(page: Page, row: Locator, label: string) {
  await page.mouse.move(1, 1);
  await settled(row);
  const rest = await bg(row);
  await row.hover();
  await settled(row);
  const hover = await bg(row);
  expect(hover, `${label}: hover differs from rest`).not.toBe(rest);
  await page.mouse.down();
  await settled(row);
  const pressed = await bg(row);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  expect(pressed, `${label}: pressed differs from hover`).not.toBe(hover);
  expect(pressed, `${label}: pressed differs from rest`).not.toBe(rest);
  await page.mouse.move(1, 1);
}
type Rgb = [number, number, number];
async function toSrgb(page: Page, css: string): Promise<[number, number, number, number]> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    ctx.canvas.width = ctx.canvas.height = 1;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3]] as [number, number, number, number];
  }, css);
}
async function firstVisibleColour(page: Page, value: string): Promise<Rgb> {
  for (const m of value.matchAll(/(?:rgba?|oklch|oklab|lab|lch|hsla?|hwb|color)\([^)]*\)/g)) {
    const [r, g, b, a] = await toSrgb(page, m[0]);
    if (a > 0) return [r, g, b];
  }
  return [NaN, NaN, NaN];
}
const luminance = ([r, g, b]: Rgb) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const barColour = (l: Locator) =>
  l.evaluate((e) => {
    for (let n = e.parentElement; n; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor;
      if (c !== "rgba(0, 0, 0, 0)" && c !== "transparent") return c;
    }
    return "rgb(255, 255, 255)";
  });
async function focusRing(page: Page, row: Locator, label: string) {
  await row.evaluate((e) => (e as HTMLElement).blur());
  const rest = await ring(row);
  await row.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(row, `${label}: reached by keyboard`).toBeFocused();
  const drawn = await ring(row);
  expect(drawn, `${label}: keyboard focus draws a ring`).not.toBe(rest);
  const ringColour = await firstVisibleColour(page, drawn);
  const bar = await firstVisibleColour(page, await barColour(row));
  expect(ringColour.every(Number.isFinite) && bar.every(Number.isFinite), `${label}: the ring and bar colours parse (${drawn})`).toBe(true);
  expect(ringColour, `${label}: the ring colour differs from the bar`).not.toEqual(bar);
  expect(contrast(ringColour, bar), `${label}: the ring contrasts with the bar (>= 3:1)`).toBeGreaterThanOrEqual(3);
}
async function checkAll(page: Page) {
  await loginOperator(page);
  await page.goto("/admin");
  const menu = page.getByRole("button", { name: "Menu" });
  if (await menu.isVisible()) await menu.click();
  await expect(page.getByTestId("admin-nav")).toBeVisible();
  await openGroups(page);
  for (const name of NAMES) {
    const row = control(page, name);
    await expect(row, `${name} is present`).toBeVisible();
    const box = await row.boundingBox();
    expect(box?.height ?? 0, `${name}: at least 36px tall with a mouse`).toBeGreaterThanOrEqual(36);
    await threeStates(page, row, name);
    await focusRing(page, row, name);
  }
}
async function expectNoSidewaysScroll(page: Page, label: string) {
  const { overflow, culprits } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll<HTMLElement>("body *")].filter((el) => el.getBoundingClientRect().right > width + 0.5);
    // Positioned offenders first (an absolute or fixed box can escape a scroll container's clip and widen the page), then the outermost others.
    const positioned = wide.filter((el) => /^(absolute|fixed)$/.test(getComputedStyle(el).position));
    const outermost = [...positioned, ...wide.filter((el) => !positioned.includes(el) && !wide.includes(el.parentElement as HTMLElement))];
    const name = (el: HTMLElement) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${[...el.classList].slice(0, 4).join(".")} right=${Math.round(el.getBoundingClientRect().right)}`;
    return { overflow: document.documentElement.scrollWidth - width, culprits: outermost.slice(0, 5).map(name) };
  });
  expect.soft(overflow, `${label}: no horizontal scroll at 390 px; widest offenders: ${culprits.join(" | ") || "none found"}`).toBeLessThanOrEqual(0);
}
test("desktop: every admin navigation row shows hover, pressed and focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await checkAll(page);
});
test("390 px: every admin navigation row shows hover, pressed and focus, and the page does not scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAll(page);
  await expectNoSidewaysScroll(page, "/admin");
});
test("390 px: long alert names, routes and studio names do not make the admin pages scroll sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const event = "charge_refunded_cumulative_evidence_refused";
  const route = "lib/billing/" + "session-payment-charge/".repeat(4) + "run";
  const studio = await insertBareStudio("studio-with-quite-a-long-name-for-a-phone-screen");
  const rows = await sql<{ id: string }>(
    `insert into public.ops_alerts (severity, event, message, studio_id, route, resolved_at)
     values ('critical', $1, 'Made-up alert', $2, $3, null), ('critical', $1, 'Made-up alert', $2, $3, now()) returning id`,
    [event, studio.studioId, route],
  );
  try {
    await loginOperator(page);
    for (const path of ["/admin/ops-alerts?issue=refunds", "/admin/payments/manual-review"]) {
      await page.goto(path);
      const details = page.locator("summary", { hasText: "Technical details" });
      if (path.includes("ops-alerts")) await details.click();
      await expect(page.getByText(event).first()).toBeVisible();
      await expectNoSidewaysScroll(page, path);
    }
    await page.goto("/admin/rollouts");
    await expect(page.getByRole("option", { name: studio.name }).first()).toBeAttached();
    await expectNoSidewaysScroll(page, "/admin/rollouts");
  } finally {
    await sql("delete from public.ops_alerts where id = any($1::uuid[])", [rows.map((r) => r.id)]);
    await sql("delete from public.studios where id = $1", [studio.studioId]);
  }
});
test("a suspended studio whose owner has no email says so, and the button answers", async ({ page }) => {
  const studio = await insertBareStudio("no-access-email");
  try {
    await loginOperator(page);
    await sql(
      "select public.close_studio_access($1, 'suspended', 'none', 'Browser check', u.id, u.email) from auth.users u where u.email = 'e2e-operator@harness.local'",
      [studio.studioId],
    );
    await page.goto(`/admin/studios/${studio.studioId}?do=suspend`);
    const panel = page.locator("#review");
    await expect(panel.getByText("The owner has no email about the suspension.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Studio controls" }).getByText("The owner has no email about the suspension.")).toBeVisible();
    await expectNoSidewaysScroll(page, "the panel for a missing email");
    await page.screenshot({ path: test.info().outputPath("missing-owner-email.png"), fullPage: true });
    await panel.getByRole("button", { name: "Send the email" }).click();
    await expect(panel.getByText("No owner has joined yet, so no email went out.")).toBeVisible();
    const mails = await sql<{ n: number }>("select count(*)::int as n from public.hone_studio_messages where studio_id = $1", [studio.studioId]);
    expect(mails[0]!.n).toBe(0);
  } finally {
    await sql("delete from public.studios where id = $1", [studio.studioId]).catch(() => undefined);
  }
});
test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("every admin navigation row is 44px tall, and the menu closes on the next page", async ({ page }) => {
    await loginOperator(page);
    await page.goto("/admin");
    await page.getByRole("button", { name: "Menu" }).tap();
    await openGroups(page);
    for (const name of NAMES) expect((await control(page, name).boundingBox())?.height ?? 0, name).toBeGreaterThanOrEqual(44);
    await control(page, "Onboarding").tap();
    await expect(page.getByRole("heading", { name: "Onboarding", level: 1 })).toBeVisible();
    await expect(page.getByTestId("admin-nav")).toBeHidden();
  });
});
