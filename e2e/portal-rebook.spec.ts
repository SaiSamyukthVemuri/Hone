import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { defaultPortalPresentation } from "@/lib/portal/presentation";
import { seedE2eStudio, sql } from "./helpers/seed";
const COOKIE_NAME = "hone_portal_session";
async function seedClient(studioId: string, label: string): Promise<string> {
  const clientId = randomUUID();
  await sql(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, studioId, `E2E ${label}`, `rebook-${clientId.slice(0, 8)}@harness.local`],
  );
  return clientId;
}
async function seedSubmittedIntake(studioId: string, clientId: string) {
  await sql(
    `insert into public.client_intake_forms
       (studio_id, client_id, status, submitted_at)
     values ($1,$2,'submitted', now())`,
    [studioId, clientId],
  );
}
async function chooseClassicPortal(studioId: string) {
  await sql(
    `insert into public.studio_portal_presentations (studio_id, revision, draft, published, classic)
     values ($1, 1, $2, null, true) on conflict (studio_id) do nothing`,
    [studioId, JSON.stringify(defaultPortalPresentation())],
  );
}
async function establishPortalSession(
  page: Page,
  studioId: string,
  clientId: string,
) {
  await chooseClassicPortal(studioId);
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions
       (studio_id, client_id, session_token_hash, expires_at)
     values ($1,$2,$3, now() + interval '7 days')`,
    [studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([
    {
      name: COOKIE_NAME,
      value: raw,
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}
async function appointmentsFor(studioId: string, clientId: string) {
  return sql<{ id: string; status: string; notes: string | null; service_id: string }>(
    `select id, status, notes, service_id
       from public.appointments
      where studio_id = $1 and client_id = $2
      order by starts_at`,
    [studioId, clientId],
  );
}
async function serviceIdFor(studioId: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id from public.services where studio_id = $1 and active = true limit 1`,
    [studioId],
  );
  return rows[0].id;
}
test.describe("portal rebooking", () => {
  test("an all-caught-up returning client books, and it lands in their upcoming list", async ({
    page,
  }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    const clientId = await seedClient(seed.studioId, "Returning");
    await seedSubmittedIntake(seed.studioId, clientId);
    await establishPortalSession(page, seed.studioId, clientId);
    await page.goto("/portal");
    await expect(page.getByText("You’re all caught up.")).toBeVisible();
    const card = page.getByTestId("portal-rebook");
    await expect(card).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Book another appointment" }),
    ).toBeVisible();
    const service = page.getByTestId("portal-rebook-service");
    await expect(service.locator("option")).toHaveCount(1);
    await expect(service.locator("option")).toContainText(seed.serviceName);
    const slots = page.getByTestId("portal-rebook-slot");
    await expect(slots.first()).toBeVisible();
    const chosenStart = await slots.first().getAttribute("data-slot-start");
    expect(chosenStart).toBeTruthy();
    const offered = await slots.evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).dataset.slotStart as string),
    );
    for (const iso of offered) {
      expect(new Date(iso).getTime(), `offered a past start: ${iso}`).toBeGreaterThan(
        Date.now(),
      );
    }
    await slots.first().click();
    await page.getByTestId("portal-rebook-notes").fill("Please allow extra time.");
    await page.getByTestId("portal-rebook-submit").dblclick();
    await expect(page.getByTestId("portal-rebook-confirmed")).toBeVisible();
    const rows = await appointmentsFor(seed.studioId, clientId);
    expect(rows, "one press, one appointment").toHaveLength(1);
    expect(rows[0].status).toBe("confirmed");
    expect(rows[0].notes).toBe("Please allow extra time.");
    expect(rows[0].service_id).toBe(await serviceIdFor(seed.studioId));
    const stored = await sql<{ starts_at: string }>(
      `select starts_at from public.appointments where id = $1`,
      [rows[0].id],
    );
    expect(new Date(stored[0].starts_at).toISOString()).toBe(
      new Date(chosenStart as string).toISOString(),
    );
    const audit = await sql<{ action: string }>(
      `select action from public.appointment_audit where appointment_id = $1`,
      [rows[0].id],
    );
    expect(audit.map((a) => a.action)).toContain("created");
    await expect(page.getByTestId("portal-rebook-manage-link")).toBeVisible();
    await expect(page.getByTestId("portal-rebook-confirmed")).toBeVisible();
    const appointments = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Next appointment" }) })
      .last();
    await expect(appointments.getByText("You’re booked.")).toHaveCount(0);
    await expect(appointments.getByTestId("portal-rebook-confirmed")).toHaveCount(0);
    await expect(appointments.getByText("No upcoming appointments")).toHaveCount(0);
    await expect(appointments.getByText(seed.serviceName).first()).toBeVisible();
  });
  test("a client WITH pending tasks also sees the booking card", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    const clientId = await seedClient(seed.studioId, "Busy");
    await establishPortalSession(page, seed.studioId, clientId);
    await page.goto("/portal");
    await expect(page.getByText("Complete intake")).toBeVisible();
    await expect(page.getByTestId("portal-rebook")).toBeVisible();
  });
  test("cross-studio isolation: a portal client of studio B is never offered studio A", async ({
    page,
  }) => {
    const studioA = await seedE2eStudio(undefined, { booking: "legacy" });
    const studioB = await seedE2eStudio(undefined, { booking: "legacy" });
    const clientB = await seedClient(studioB.studioId, "Studio B Client");
    const serviceA = await serviceIdFor(studioA.studioId);
    await establishPortalSession(page, studioB.studioId, clientB);
    await page.goto("/portal");
    const service = page.getByTestId("portal-rebook-service");
    const values = await service.locator("option").evaluateAll((els) =>
      els.map((e) => (e as HTMLOptionElement).value),
    );
    expect(values).not.toContain(serviceA);
    expect(values).toHaveLength(1);
    expect(values[0]).toBe(await serviceIdFor(studioB.studioId));
    await expect(page.getByTestId("portal-rebook-slot").first()).toBeVisible();
    await page.evaluate((sid) => {
      const sel = document.querySelector(
        '[data-testid="portal-rebook-service"]',
      ) as HTMLSelectElement;
      const opt = document.createElement("option");
      opt.value = sid;
      opt.textContent = "forged";
      sel.appendChild(opt);
      sel.value = sid;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }, serviceA);
    await expect(page.getByTestId("portal-rebook-error")).toBeVisible();
    await expect(page.getByTestId("portal-rebook-slot")).toHaveCount(0);
    const inA = await sql<{ n: number }>(
      `select count(*)::int as n from public.appointments where studio_id = $1`,
      [studioA.studioId],
    );
    expect(inA[0].n).toBe(0);
    expect(await appointmentsFor(studioB.studioId, clientB)).toHaveLength(0);
  });
  test("a logged-out visitor is sent to the portal login, not to a booking form", async ({
    page,
  }) => {
    await page.goto("/portal");
    await expect(page).toHaveURL(/\/portal\/login/);
    await expect(page.getByTestId("portal-rebook")).toHaveCount(0);
  });
  test("an archived client cannot reach the booking card", async ({ page }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    const clientId = await seedClient(seed.studioId, "Archived");
    await establishPortalSession(page, seed.studioId, clientId);
    await page.goto("/portal");
    await expect(page.getByTestId("portal-rebook")).toBeVisible();
    await sql(`update public.clients set archived_at = now() where id = $1`, [clientId]);
    const refused = await page.request.get("/portal", { maxRedirects: 0 });
    expect(refused.status(), "archived client must be redirected away").toBeGreaterThanOrEqual(300);
    expect(refused.status()).toBeLessThan(400);
    expect(refused.headers()["location"]).toContain("/portal/login");
    expect(await refused.text()).not.toContain("portal-rebook");
    await page.goto("/portal");
    await expect(page).toHaveURL(/\/portal\/login$/);
    await expect(page.getByRole("heading", { name: "Sign in to your secure portal" })).toBeVisible();
    expect(await appointmentsFor(seed.studioId, clientId)).toHaveLength(0);
  });
});
