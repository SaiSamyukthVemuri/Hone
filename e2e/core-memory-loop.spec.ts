import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  getIntakeTokenForClient,
  getClientIdByEmail,
  getAppointmentsForClient,
  getOwnerPractitionerId,
  getStudioTimezone,
  getAppointmentAuditActions,
  seedFutureAppointmentAt,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";
test.describe.configure({ mode: "serial" });
let seed: E2eSeed;
let clientId: string;
let firstAppointmentId: string;
let sessionPath: string;
test("core memory loop: booking to next-appointment memory", async ({
  page,
  browser,
}) => {
  await test.step("seed studio, owner, service, availability", async () => {
    seed = await seedE2eStudio();
  });
  await test.step("public booking succeeds", async () => {
    await bookAppointment(page, seed);
    clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appointments.length).toBe(1);
    expect(appointments[0].status).toBe("confirmed");
    firstAppointmentId = appointments[0].id;
  });
  await test.step("intake completes via the token link", async () => {
    const token = await getIntakeTokenForClient(seed.studioId, seed.clientEmail);
    expect(token).toBeTruthy();
    await page.goto(`/intake/${token}`);
    await expect(page.getByText(/intake/i).first()).toBeVisible();
    for (let stepAttempt = 0; stepAttempt < 40; stepAttempt += 1) {
      if (page.url().includes("thank-you")) break;
      for (const input of await page
        .locator("input[type=text]:visible, input:not([type]):visible, textarea:visible")
        .all()) {
        if ((await input.inputValue()) === "") {
          const id = (await input.getAttribute("id")) ?? "";
          await input.fill(id.includes("email") ? seed.clientEmail : "E2E answer");
        }
      }
      for (const input of await page.locator("input[type=date]:visible").all()) {
        if ((await input.inputValue()) === "") await input.fill("1990-01-01");
      }
      const advance = page.getByRole("button", {
        name: /submit intake|next|continue/i,
      });
      await advance.first().click();
      await page.waitForTimeout(400);
      const alerts = await page.getByRole("alert").all();
      for (const alert of alerts) {
        const container = alert.locator("..");
        const no = container.getByRole("button", { name: /^No$/ });
        const checkbox = container.locator("input[type=checkbox]");
        const anyOption = container.getByRole("button").first();
        if ((await no.count()) > 0) {
          await no.first().click();
        } else if ((await checkbox.count()) > 0) {
          await checkbox.first().check();
        } else if ((await anyOption.count()) > 0) {
          await anyOption.click();
        }
      }
    }
    await expect(page).toHaveURL(/thank-you/, { timeout: 20_000 });
  });
  await test.step("practitioner logs in via REAL magic link", async () => {
    await loginAsOwner(page, seed);
  });
  await test.step("dashboard renders snapshot + charted-24h card", async () => {
    await expect(page.getByText("Charted within 24h").first()).toBeVisible();
    await expect(
      page.getByText("No recent completed sessions yet.").first(),
    ).toBeVisible();
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/compliance|ranking|monitoring|\bscore\b/i);
  });
  await test.step("client page shows understandable pre-charting states", async () => {
    await page.goto(`/clients/${clientId}`);
    await expect(page.getByText(seed.clientName).first()).toBeVisible();
  });
  await test.step("chart the appointment with clinical memory fields", async () => {
    await page.goto(
      `/clients/${clientId}/sessions/new?appointment_id=${firstAppointmentId}`,
    );
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/sessions\//, { timeout: 20_000 });
    await page.getByTestId("add-settings-block-cta").click({ timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: /add settings block/i }),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByRole("button", { name: "13.56 MHz" }).click();
    await page.getByRole("button", { name: "Sterex" }).click();
    await page.getByPlaceholder("e.g. 460941").fill(`E2E-LOT-${seed.runId}`);
    await page
      .getByRole("spinbutton", { name: /minutes performed/i })
      .fill("15");
    await page.getByRole("button", { name: "Mild discomfort" }).click();
    await page.getByRole("button", { name: "+ Mild redness" }).click();
    await page.getByRole("button", { name: /save settings block/i }).click();
    await expect(page.getByText(`E2E-LOT-${seed.runId}`).first()).toBeVisible({
      timeout: 20_000,
    });
    await page
      .getByPlaceholder(/start lower and check sensitivity/i)
      .fill("E2E caution: shorter intervals next visit");
    await page.getByRole("button", { name: /save note/i }).click();
    await expect(
      page.getByText("E2E caution: shorter intervals next visit").first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("finish-appointment")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Done, back to client/ }),
    ).toBeVisible();
    await expect(page.getByTestId("finish-completion-status")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Review appointment & billing" }),
    ).toHaveCount(0);
    await expect(page.getByTestId("finish-completion-status")).toHaveText(
      "Available once the appointment has started",
    );
    await expect(page.getByTestId("mark-appointment-complete")).toBeDisabled();
    sessionPath = new URL(page.url()).pathname;
  });
  await test.step("dashboard Today row knows the appointment is charted (PR #236)", async () => {
    await page.goto("/dashboard");
    await expect(
      page.locator(`#appointment-${firstAppointmentId}`).getByRole("link", { name: "Chart", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Charted", { exact: true }).first(),
    ).toBeVisible();
  });
  await test.step("the charted appointment is completed from Finish appointment", async () => {
    await sql(
      `update public.appointments a
          set starts_at = greatest(date_trunc('minute', now()) - interval '1 minute',
                                   (date_trunc('day', now() at time zone s.timezone)) at time zone s.timezone),
              ends_at   = greatest(date_trunc('minute', now()) - interval '1 minute',
                                   (date_trunc('day', now() at time zone s.timezone)) at time zone s.timezone)
                          + make_interval(mins => a.duration_minutes)
         from public.studios s
        where a.id = $1 and s.id = a.studio_id and a.status = 'confirmed'`,
      [firstAppointmentId],
    );
    await page.goto(sessionPath);
    await expect(page.getByTestId("finish-completion-status")).toHaveText(
      "Ready to mark completed",
      { timeout: 20_000 },
    );
    await page.getByTestId("mark-appointment-complete").click();
    await page.getByTestId("confirm-dialog-confirm").click();
    await expect(page.getByTestId("finish-completion-status")).toHaveText(
      "Completed",
      { timeout: 20_000 },
    );
    await expect(page.getByTestId("mark-appointment-complete")).toHaveCount(0);
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    expect(
      appointments.find((a) => a.id === firstAppointmentId)?.status,
    ).toBe("completed");
    expect(
      (await getAppointmentAuditActions(firstAppointmentId)).filter(
        (a) => a === "marked_complete",
      ),
    ).toHaveLength(1);
  });
  await test.step("book a second appointment for the same client", async () => {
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
  await test.step("Before Today shows the recorded memory", async () => {
    await page.goto(`/clients/${clientId}`);
    await expect(
      page.getByText(/E2E caution: shorter intervals next visit/).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Remember for today").first()).toBeVisible();
    await expect(
      page.getByText(`Lot E2E-LOT-${seed.runId}`).first(),
    ).toBeVisible();
    await expect(page.getByTestId("profile-last-charted-treatment-detail")).toContainText("4/5");
    await expect(page.getByText("Mild redness").first()).toBeVisible();
  });
  await test.step("the Today card surfaces the recorded next-visit memory", async () => {
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Today", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByTestId("dashboard-prep-remember"),
    ).toHaveText("From last visit, for today E2E caution: shorter intervals next visit");
    await expect(
      page.getByRole("heading", { name: "Daily prep brief" }),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Follow-up assistant" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Pilot learning" }),
    ).toHaveCount(0);
    await expect(page.getByText("Send it to Sam")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Know another electrologist?" }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Send feedback" })).toHaveCount(0);
    await expect(page.getByText("Was this useful?")).toHaveCount(0);
    await expect(
      page.locator('a[href^="mailto:hello@hone.care"]'),
    ).toHaveCount(0);
  });
  await test.step("Record Keeping shows the procedure record, filtered print works", async () => {
    await page.goto(`/records?section=procedures&clientId=${clientId}`);
    await expect(
      page.getByText(
        new RegExp(`Showing 1 recorded session for\\s+${seed.clientName}`),
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "Procedure records" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Session register" }),
    ).toBeVisible();
    await expect(page.getByLabel("Choose a client")).toHaveValue(clientId);
    const row = page.locator("details").filter({ has: page.getByText("View record", { exact: true }) }).first();
    const lotInItemsUsed = row.getByText(`E2E-LOT-${seed.runId}`, { exact: true });
    await expect(lotInItemsUsed).toBeHidden();
    await row.locator("summary").first().click();
    await expect(row.getByRole("heading", { name: "Client details" })).toBeVisible();
    await expect(lotInItemsUsed).toBeVisible();
    await page
      .getByRole("button", { name: /mark risks explained|risks explained/i })
      .first()
      .click();
    await expect(
      page.getByText(/✓ Risks explained and aftercare provided/).first(),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole("link", { name: "Print / Export" }).click();
    await expect(page).toHaveURL(new RegExp(`/records/print.*clientId=${clientId}`));
    await expect(page.getByText(seed.studioName).first()).toBeVisible();
    await expect(
      page.getByText(new RegExp(`Filtered: client\\s+${seed.clientName}`)),
    ).toBeVisible();
    await expect(
      page.getByText(/Client Records for Invasive Procedures/i).first(),
    ).toBeVisible();
    await expect(page.getByText(`E2E-LOT-${seed.runId}`).first()).toBeVisible();
    await expect(
      page.getByText(/Risks explained and aftercare information provided/i),
    ).toBeVisible();
    await page.getByRole("link", { name: "Include history" }).click();
    await expect(page.getByRole("link", { name: "Hide history" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`history=1.*clientId=${clientId}`));
    await page.getByRole("link", { name: /← Record Keeping/ }).click();
    await expect(page.getByLabel("Choose a client")).toHaveValue(clientId);
  });
  await test.step("anonymous access to Records and print redirects to login", async () => {
    const anonContext = await browser.newContext();
    const anonPage = await anonContext.newPage();
    for (const path of [
      "/records",
      `/records/print?section=procedures&clientId=${clientId}`,
      "/dashboard",
    ]) {
      await anonPage.goto(path);
      await anonPage.waitForURL(/login/, { timeout: 15_000 });
    }
    await anonContext.close();
  });
});
