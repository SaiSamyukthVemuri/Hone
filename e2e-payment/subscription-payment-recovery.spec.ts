import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { test, expect, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedE2eStudio, sql, type E2eSeed } from "../e2e/helpers/seed";
import { PAYMENT_WEB_SERVER_ENV } from "./helpers/payment-env";

// An owner whose Hone payment failed finds the way back, in a real browser. Renewals are recorded with the same database
// command the billing webhook uses. The lane's own server keeps Hone billing off, as every other payment test needs it. This
// file starts a second server from the same build with billing on, which is read at run time. It has no Stripe key for
// billing, so the page is seen as an owner sees it while Stripe does not answer. The amount due and Stripe's own payment
// page are not covered here.

const DAY = 24 * 60 * 60 * 1000;

let billingOn = "";
let server: ChildProcess | undefined;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test.beforeAll(async () => {
  const port = await freePort();
  billingOn = `http://localhost:${port}`;
  const child = spawn("npm", ["run", "start"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, ...PAYMENT_WEB_SERVER_ENV, PORT: String(port), HONE_BILLING_RUNTIME_ENABLED: "true" },
  });
  server = child;
  await expect(async () => {
    expect(child.exitCode, "the billing server is still running").toBeNull();
    expect((await fetch(`${billingOn}/robots.txt`)).status).toBe(200);
  }).toPass({ timeout: 120_000 });
});

test.afterAll(() => {
  // The whole group: npm does not always pass the signal on to the server it started.
  if (server?.pid && server.exitCode === null) process.kill(-server.pid, "SIGTERM");
});

async function subscribe(seed: E2eSeed) {
  const [attempt] = await sql<{ id: string; user_id: string }>(
    `insert into public.hone_signup_attempts
       (user_id, plan, studio_name, owner_name, owner_email, state, customer_id, subscription_id, studio_id, payment_country)
     select p.user_id, 'solo', $2, p.display_name, p.email, 'paid', $3, $4, p.studio_id, 'US'
       from public.practitioners p where p.studio_id = $1 and p.role = 'owner'
     returning id, user_id`,
    [seed.studioId, seed.studioName, `cus_e2e_${seed.runId}`, `sub_e2e_${seed.runId}`],
  );
  return async (kind: "renewal_failed" | "renewal_paid", daysAgo: number) => {
    const [row] = await sql<{ result: string }>(
      "select public.apply_hone_billing_invoice($1, $2, $3, 'solo', $4, $5, $6, $7, $8::timestamptz) as result",
      [`evt_e2e_${randomUUID()}`, attempt.id, attempt.user_id, `cus_e2e_${seed.runId}`, `sub_e2e_${seed.runId}`,
        `in_e2e_${seed.runId}`, kind, new Date(Date.now() - daysAgo * DAY).toISOString()],
    );
    expect(row.result).toBe("recorded");
  };
}

const plan = (page: Page) => page.getByRole("region", { name: "Current plan" });

test("an owner with a failed Hone payment sees the deadline and one way to pay, until it is paid", async ({ page }) => {
  const seed = await seedE2eStudio();
  const renewal = await subscribe(seed);
  await renewal("renewal_failed", 1);
  await loginAsOwner(page, seed);

  await page.goto("/settings/subscription");
  await expect(page.getByText("This page could not be found.")).toBeVisible();
  await expect(page.getByText(/Your Hone renewal payment failed/)).toHaveCount(0);

  await page.goto(`${billingOn}/dashboard`);
  await expect(page.getByText(/Your Hone renewal payment failed\. Pay before .+ to keep new bookings/)).toBeVisible();
  await page.getByRole("link", { name: "Update payment" }).click();
  await page.waitForURL(/\/settings\/subscription$/);

  const due = page.getByRole("region", { name: "We couldn’t collect your Hone payment" });
  await expect(due.getByText(/^Pay before .+ to keep new bookings and chart entries available\.$/)).toBeVisible();
  await expect(due.getByText("We can’t check the amount or the next attempt with Stripe right now.")).toBeVisible();
  await expect(due.getByText("Amount due")).toHaveCount(0);
  await expect(plan(page).getByText("Payment overdue")).toBeVisible();
  const pay = due.getByRole("button", { name: "Pay outstanding invoice" });
  await expect(pay).toBeInViewport();

  await pay.click();
  await expect(page.getByText("We couldn’t open that invoice for payment. Check your invoice history or try again.")).toBeVisible();
  await expect(pay).toBeEnabled();
  await due.getByRole("link", { name: "Go to Payment method" }).click();
  await expect(page.getByRole("heading", { name: "Payment method" })).toBeInViewport();

  await renewal("renewal_failed", 8);
  await page.goto(`${billingOn}/settings/subscription`);
  const paused = page.getByRole("region", { name: "New bookings and new charts are paused" });
  await expect(paused.getByRole("button", { name: "Pay outstanding invoice" })).toBeVisible();
  await expect(plan(page).getByText("Paused", { exact: true })).toBeVisible();
  await expect(plan(page).getByText("Payment overdue", { exact: true })).toHaveCount(0);
  await expect(plan(page).getByText("Active", { exact: true })).toHaveCount(0);

  await renewal("renewal_paid", 0);
  await page.goto(`${billingOn}/settings/subscription`);
  await expect(plan(page).getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay outstanding invoice" })).toHaveCount(0);
  await expect(page.getByText(/New bookings and charts are paused/)).toHaveCount(0);
});
