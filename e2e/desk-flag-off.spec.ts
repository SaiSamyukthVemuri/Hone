import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { test, expect, type Browser } from "@playwright/test";
import { E2E_WEB_SERVER_ENV } from "./helpers/local-env";
import { prepareDeskPage, signInWithMagicLink } from "./helpers/desk";
import { loginByMagicLink } from "./helpers/flows";
import { createLocalAuthUser, enableFrontDeskForE2e, seedE2eStudio, sql } from "./helpers/seed";

// The Front Desk has TWO independent "on" switches: the platform rollout and seats in the database, and the deployment's HONE_RECEPTIONIST_DESK_ENABLED.
// The browser harness runs its one app server with the flag ON, so this spec starts a SECOND app server on a free port from the SAME build with the flag
// OFF, against the same local stack, and proves what an owner and a receptionist see there:
//   1. the owner's Team page does not offer the Receptionist role (the database switch and a seat are both ON, so only the flag is saying no), and no
//      receptionist invitation exists afterwards;
//   2. a receptionist already on the studio's books, signing in, is told "Front Desk isn't available yet" and is never shown the paid-signup page.
// Unit tests cover the same rules in isolation (tests/app/settings/team-desk-flag-copy.test.ts); this proves them through the real server and session.

const T = 60_000;

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

let server: ChildProcess | null = null;
let origin = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const port = await freePort();
  origin = `http://localhost:${port}`;
  server = spawn("node_modules/.bin/next", ["start", "-p", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...E2E_WEB_SERVER_ENV,
      PORT: String(port),
      NEXT_PUBLIC_APP_ORIGIN: origin,
      HONE_RECEPTIONIST_DESK_ENABLED: "false",
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`the flag-off app server exited with ${server.exitCode} (is there a build? run it after the ordinary web server has built)`);
    try {
      const r = await fetch(`${origin}/login`, { redirect: "manual" });
      if (r.status < 500) break;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error("the flag-off app server did not start in time");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
  }
});

async function flagOffContext(browser: Browser) {
  return await browser.newContext({ baseURL: origin });
}

test.describe("Front Desk flag OFF on this deployment (database switch and seat ON)", () => {
  test.setTimeout(T * 3);

  test("the owner is not offered the Receptionist role, and no receptionist invitation exists", async ({ browser }) => {
    const seed = await seedE2eStudio();
    await enableFrontDeskForE2e(seed.studioId, 3);
    const ctx = await flagOffContext(browser);
    const page = await ctx.newPage();
    await loginByMagicLink(page, seed.ownerEmail);
    await page.goto("/settings/team");
    await expect(page.getByRole("heading", { name: /^Practitioners$/ })).toBeVisible({ timeout: T });
    // The invite form is there (a practitioner can still be invited), with no Receptionist role.
    await expect(page.getByLabel(/email/i).first()).toBeVisible({ timeout: T });
    await expect(page.locator("select").filter({ has: page.locator('option[value="practitioner"]') })).toHaveCount(1);
    await expect(page.locator('option[value="receptionist"]')).toHaveCount(0);
    expect((await sql(`select 1 from public.pending_invitations where studio_id = $1 and role = 'receptionist'`, [seed.studioId])).length).toBe(0);
    await ctx.close();
  });

  test("a receptionist already on the books is told the Front Desk isn't available yet, never Start your studio", async ({ browser }) => {
    const seed = await seedE2eStudio();
    await enableFrontDeskForE2e(seed.studioId, 3);
    const deskEmail = `desk-off-${seed.runId}@harness.local`;
    const userId = await createLocalAuthUser(deskEmail);
    await sql("insert into public.studio_receptionists (studio_id,user_id,display_name,active) values ($1,$2,'Front desk',true)", [seed.studioId, userId]);
    const ctx = await flagOffContext(browser);
    const page = await ctx.newPage();
    await prepareDeskPage(page);
    await signInWithMagicLink(page, deskEmail);
    await page.goto("/no-access");
    await expect(page.getByRole("heading", { name: "Front Desk isn't available yet" })).toBeVisible({ timeout: T });
    await expect(page.getByText("Start your studio")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open the front desk" })).toHaveCount(0);
    // The desk itself does not exist on this deployment.
    const desk = await page.goto("/desk");
    expect(desk?.status() === 404 || /\/no-access/.test(page.url())).toBe(true);
    await ctx.close();
  });
});
