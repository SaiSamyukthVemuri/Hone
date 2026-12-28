import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  getIntakeTokenForClient,
  getClientIdByEmail,
  getAppointmentsForClient,
  getOwnerPractitionerId,
  getStudioTimezone,
  seedFutureAppointmentAt,
  getSessionBlockProbeLots,
  getSessionBlockAreas,
  getSessionRecordState,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";
test.describe.configure({ mode: "serial" });
let seed: E2eSeed;
let clientId: string;
let firstAppointmentId: string;
let sessionId: string;
test("SAFE-WILLOW: treatment-memory activation loop (synthetic Studio A)", async ({
  page,
}) => {
  await test.step("seed a synthetic studio (never Willow/production)", async () => {
    seed = await seedE2eStudio(undefined, { booking: "legacy", chartingView: "current" });
    expect(seed.studioId).toBeTruthy();
    expect(seed.clientEmail).toMatch(/@harness\.local$/);
  });
  await test.step("book first visit — browser + DB (tenant scoping, linkage)", async () => {
    await bookAppointment(page, seed);
    clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
    const appts = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appts.length).toBe(1);
    expect(appts[0].status).toBe("confirmed");
    firstAppointmentId = appts[0].id;
    expect(appts.every((a) => a.id)).toBe(true);
  });
  await test.step("complete intake + consent via token — browser", async () => {
    const token = await getIntakeTokenForClient(seed.studioId, seed.clientEmail);
    expect(token).toBeTruthy();
    await page.goto(`/intake/${token}`);
    await expect(page.getByText(/intake/i).first()).toBeVisible();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (page.url().includes("thank-you")) break;
      for (const input of await page
        .locator("input[type=text]:visible, input:not([type]):visible, textarea:visible")
        .all()) {
        if ((await input.inputValue()) === "") {
          const id = (await input.getAttribute("id")) ?? "";
          await input.fill(id.includes("email") ? seed.clientEmail : "SAFE-WILLOW answer");
        }
      }
      for (const input of await page.locator("input[type=date]:visible").all()) {
        if ((await input.inputValue()) === "") await input.fill("1990-01-01");
      }
      const advance = page.getByRole("button", { name: /submit intake|next|continue/i }).first();
      // The address changes a moment after the last press, and the form has no such button until then.
      await expect.poll(async () => page.url().includes("thank-you") || (await advance.isVisible()), { timeout: 0 }).toBe(true);
      if (page.url().includes("thank-you")) break;
      await advance.click();
      await page.waitForTimeout(400);
      for (const alert of await page.getByRole("alert").all()) {
        const c = alert.locator("..");
        const no = c.getByRole("button", { name: /^No$/ });
        const cb = c.locator("input[type=checkbox]");
        const any = c.getByRole("button").first();
        if ((await no.count()) > 0) await no.first().click();
        else if ((await cb.count()) > 0) await cb.first().check();
        else if ((await any.count()) > 0) await any.click();
      }
    }
    await expect(page).toHaveURL(/thank-you/, { timeout: 20_000 });
  });
  await test.step("practitioner logs in via REAL magic link", async () => {
    await loginAsOwner(page, seed);
  });
  await test.step("record a session: chips + narrative — browser then DB", async () => {
    await page.goto(
      `/clients/${clientId}/sessions/new?appointment_id=${firstAppointmentId}`,
    );
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}(\?|#|$|\/)/, {
      timeout: 20_000,
    });
    sessionId = page.url().match(/\/sessions\/([0-9a-f-]{36})/)?.[1] ?? "";
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    await page.getByTestId("add-settings-block-cta").click({ timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: /add settings block/i }),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByRole("button", { name: "13.56 MHz" }).click();
    await page.getByRole("button", { name: "Sterex" }).click();
    await page.getByPlaceholder("e.g. 460941").fill(`SW-LOT-${seed.runId}`);
    await page.getByRole("spinbutton", { name: /minutes performed/i }).fill("15");
    await page.getByRole("button", { name: "Mild discomfort" }).click();
    await page.getByRole("button", { name: "+ Mild redness" }).click();
    await page.getByRole("button", { name: /^save block$/i }).click();
    await expect(page.getByText(`SW-LOT-${seed.runId}`).first()).toBeVisible({
      timeout: 20_000,
    });
    await page
      .getByPlaceholder(/start lower and check sensitivity/i)
      .fill("SAFE-WILLOW watch: shorter intervals next visit");
    await page.getByRole("button", { name: /save note/i }).click();
    await expect(
      page.getByText("SAFE-WILLOW watch: shorter intervals next visit").first(),
    ).toBeVisible({ timeout: 20_000 });
    const lots = await getSessionBlockProbeLots(sessionId);
    expect(lots).toContain(`SW-LOT-${seed.runId}`);
    const areas = await getSessionBlockAreas(sessionId);
    expect(areas.some((a) => a.includes("Chin"))).toBe(true);
    const state = await getSessionRecordState(sessionId);
    expect(typeof state.record_version).toBe("number");
    expect(state.current_snapshot_id).toBeNull();
  });
  await test.step("reload — persistence holds at DB + browser", async () => {
    expect(await getSessionBlockProbeLots(sessionId)).toContain(`SW-LOT-${seed.runId}`);
    await page.reload();
    await expect(page.getByText(`SW-LOT-${seed.runId}`).first()).toBeVisible({
      timeout: 20_000,
    });
  });
  await test.step("book a second visit — DB confirms returning client", async () => {
    await seedFutureAppointmentAt(
      seed.studioId,
      await getOwnerPractitionerId(seed.studioId),
      clientId,
      await getStudioTimezone(seed.studioId),
      "23:00",
    );
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appointments.length).toBeGreaterThanOrEqual(2);
  });
  await test.step("activation: Before Today surfaces the prior memory — browser", async () => {
    await page.goto(`/clients/${clientId}`);
    await expect(page.getByText("Remember for today").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(`Lot SW-LOT-${seed.runId}`).first()).toBeVisible();
    await expect(page.getByTestId("profile-last-charted-treatment-detail")).toContainText("4/5");
    await expect(page.getByText("Mild redness").first()).toBeVisible();
    await expect(
      page.getByText(/SAFE-WILLOW watch: shorter intervals next visit/).first(),
    ).toBeVisible();
  });
});
