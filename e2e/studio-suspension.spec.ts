import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, seedOperatorAuthUser, sql, type E2eSeed } from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

// HON-83. Suspend and Restore from the admin studio page, then what a suspended studio's
// staff (with a session opened BEFORE the suspension), its portal clients and the public see.
// Desktop and phone width. The database proof is tests/db/studio-suspension.db.test.ts.

const PORTAL_COOKIE = "hone_portal_session";

async function loginOperator(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  await page.goto(link);
}

async function openPortalSession(page: Page, s: E2eSeed): Promise<void> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`, [
    clientId, s.studioId, "E2E Suspension Client", `susp-${clientId.slice(0, 8)}@harness.local`,
  ]);
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at)
     values ($1,$2,$3, now() + interval '7 days')`,
    [s.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  await page.context().addCookies([
    { name: PORTAL_COOKIE, value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" },
  ]);
}

async function changeState(page: Page, studioId: string, verb: "Suspend" | "Restore", studioName: string, reason: string) {
  await page.goto(`/admin/studios/${studioId}`);
  const section = page.getByTestId("studio-state");
  await section.getByRole("button", { name: `${verb} studio…` }).click();
  await expect(section.getByTestId("suspension-confirm-name")).toHaveText(studioName);
  const confirm = section.getByRole("button", { name: `${verb} ${studioName}` });
  await expect(confirm).toBeDisabled();
  await section.getByLabel(/Reason/).fill(reason);
  await confirm.click();
  await expect(section.getByTestId("studio-suspension-result")).toContainText(verb === "Suspend" ? "Suspended." : "Restored.");
  await expect(section.getByTestId("studio-state-badge")).toHaveText(verb === "Suspend" ? "Suspended" : "Active");
  await expect(section.getByTestId("studio-state-history")).toContainText(reason);
}

for (const viewport of [
  { label: "desktop", size: { width: 1280, height: 900 } },
  { label: "phone", size: { width: 390, height: 844 } },
]) {
  test.describe(`studio suspension (${viewport.label})`, () => {
    test.use({ viewport: viewport.size });

    test("suspend refuses staff, portal and public booking; restore brings them back", async ({ browser }, testInfo) => {
      const s = await seedE2eStudio();
      const shot = async (p: Page, name: string) => {
        await p.screenshot({ path: testInfo.outputPath(`${viewport.label}-${name}.png`), fullPage: true });
      };

      // Staff session opened BEFORE the suspension.
      const staff = await browser.newPage({ viewport: viewport.size });
      await loginByMagicLink(staff, s.ownerEmail);
      await expect(staff).toHaveURL(/dashboard/);

      // A client portal session, also opened before.
      const client = await browser.newPage({ viewport: viewport.size });
      await openPortalSession(client, s);
      await client.goto("/portal");
      // Positive control: the session works before the suspension (no bounce to sign-in).
      await expect(client).toHaveURL(/\/portal(\?.*)?$/);
      await shot(client, "portal-before");

      const operator = await browser.newPage({ viewport: viewport.size });
      await loginOperator(operator);
      await operator.goto(`/admin/studios/${s.studioId}`);
      await expect(operator.getByTestId("studio-state-badge")).toHaveText("Active");
      await changeState(operator, s.studioId, "Suspend", s.studioName, "E2E: unpaid invoice");
      await shot(operator, "admin-suspended");
      const width = await operator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(width).toBe(true);

      // The staff member's next request is refused, with the reason.
      await staff.goto("/dashboard");
      await expect(staff).toHaveURL(/no-access/);
      await expect(staff.getByRole("heading", { name: "Studio suspended" })).toBeVisible();
      await expect(staff.getByText(`${s.studioName} is suspended on Hone`)).toBeVisible();
      await shot(staff, "staff-suspended");

      // The portal client's open session is refused (sent to sign-in, as for a studio that turned
      // the portal off), and the studio's sign-in page says online access isn't available. The
      // reason is not disclosed to clients.
      await client.goto("/portal");
      await expect(client).toHaveURL(/\/portal\/login/);
      await client.goto(`/portal/login?studio=${s.slug}`);
      await expect(client.getByRole("heading", { name: "Online access isn\u2019t available" })).toBeVisible();
      await shot(client, "portal-suspended");

      // Public booking shows no form.
      await client.goto(`/book/${s.slug}`);
      await expect(client.getByTestId("booking-unavailable")).toBeVisible();
      await shot(client, "book-suspended");

      await changeState(operator, s.studioId, "Restore", s.studioName, "E2E: invoice paid");
      await shot(operator, "admin-restored");

      await staff.goto("/dashboard");
      await expect(staff).toHaveURL(/dashboard/);
      await client.goto("/portal");
      await expect(client).toHaveURL(/\/portal(\?.*)?$/);
      await client.goto(`/book/${s.slug}`);
      await expect(client.getByRole("heading", { level: 1, name: s.studioName })).toBeVisible();
      await expect(client.getByTestId("booking-unavailable")).toHaveCount(0);

      const events = await sql<{ action: string; reason: string }>(
        `select action, reason from public.studio_lifecycle_events where studio_id = $1 order by created_at`,
        [s.studioId],
      );
      expect(events).toEqual([
        { action: "suspended", reason: "E2E: unpaid invoice" },
        { action: "restored", reason: "E2E: invoice paid" },
      ]);
    });
  });
}
