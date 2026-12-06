import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedSecondStudioForSameUser,
  seedClientInStudio,
  getOwnerPractitionerIdForStudio,
  getSessionsForClient,
  type E2eSeed,
  type SecondStudio,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.describe.configure({ mode: "serial" });

let seed: E2eSeed;
let studioB: SecondStudio;
let clientInA: { clientId: string; clientName: string };
let practInA: string;

function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("response", (res) => {
    if (res.status() >= 500) errors.push(`HTTP ${res.status()} ${new URL(res.url()).pathname}`);
  });
  return errors;
}

async function chooseStudio(page: Page, studioName: string): Promise<void> {
  await page.goto("/dashboard");
  await page.waitForURL(/no-access|dashboard/);
  if (page.url().includes("no-access")) {
    await page.getByRole("button", { name: new RegExp(studioName, "i") }).click();
    await page.waitForURL(/dashboard/);
  }
}

test("a two-studio practitioner can start a session in EITHER studio", async ({
  page,
}) => {
  const errors = trackPageErrors(page);

  await test.step("seed the first studio and sign in with the real magic-link flow", async () => {
    seed = await seedE2eStudio();
    clientInA = await seedClientInStudio(seed.studioId, "Client A");
    practInA = await getOwnerPractitionerIdForStudio(seed.studioId);
    await loginAsOwner(page, seed);
  });

  await test.step("the SAME human gains a second active studio membership", async () => {
    studioB = await seedSecondStudioForSameUser(seed);
    expect(studioB.practitionerId).not.toBe(practInA);
  });

  await test.step("select Studio B through the real chooser", async () => {
    await chooseStudio(page, studioB.studioName);
  });

  await test.step("profile → + Log session → Electrolysis lands on the chart", async () => {
    await page.goto(`/clients/${studioB.clientId}`);
    await expect(
      page.getByRole("heading", { name: studioB.clientName }),
    ).toBeVisible();

    await page.getByRole("link", { name: "+ Log session" }).click();
    await page.waitForURL(new RegExp(`/clients/${studioB.clientId}/sessions/new`));
    await expect(page.getByRole("heading", { name: "New session" })).toBeVisible();

    await page.getByRole("button", { name: "Electrolysis" }).click();

    await page.waitForURL(
      new RegExp(
        `/clients/${studioB.clientId}/sessions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`,
      ),
    );
  });

  await test.step("no 500, no client-side exception screen", async () => {
    await expect(
      page.getByText(/Application error|client-side exception/i),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  await test.step("the session belongs to Studio B and B's practitioner row", async () => {
    const rows = await getSessionsForClient(studioB.clientId);
    expect(rows).toHaveLength(1);
    expect(rows[0].studio_id).toBe(studioB.studioId);
    expect(rows[0].practitioner_id).toBe(studioB.practitionerId);
    expect(rows[0].modality).toBe("electrolysis");
  });

  await test.step("switch to Studio A and chart there as well", async () => {
    await page.goto("/no-access?reason=multiple-studios");
    await page
      .getByRole("button", { name: new RegExp(seed.studioName, "i") })
      .click();
    await page.waitForURL(/dashboard/);

    await page.goto(`/clients/${clientInA.clientId}`);
    await page.getByRole("link", { name: "+ Log session" }).click();
    await page.waitForURL(new RegExp(`/clients/${clientInA.clientId}/sessions/new`));
    await page.getByRole("button", { name: "Electrolysis" }).click();
    await page.waitForURL(
      new RegExp(
        `/clients/${clientInA.clientId}/sessions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`,
      ),
    );
  });

  await test.step("the Studio A session belongs to A and A's practitioner row", async () => {
    const rows = await getSessionsForClient(clientInA.clientId);
    expect(rows).toHaveLength(1);
    expect(rows[0].studio_id).toBe(seed.studioId);
    expect(rows[0].practitioner_id).toBe(practInA);
    expect(rows[0].studio_id).not.toBe(studioB.studioId);
    expect(rows[0].practitioner_id).not.toBe(studioB.practitionerId);
  });

  await test.step("still no 500 and no error screen across the whole journey", async () => {
    await expect(
      page.getByText(/Application error|client-side exception/i),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
