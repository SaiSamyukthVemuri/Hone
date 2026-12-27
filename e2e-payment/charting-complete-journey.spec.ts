import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { chartingRolloutEnabledFor, sql } from "../e2e/helpers/seed";
import { publishMachineContractFixture } from "../e2e/helpers/machine-contracts";
import { MACHINE_CATALOGUE } from "../lib/machines/catalogue";
import { planContractPublication } from "../lib/machines/contract-publication";
import { cleanupPaymentScenario, closePool, seedEligiblePaymentWithLogin, type PaymentSeed } from "./helpers/payment-fixture";
import { showMachinePanel } from "../e2e/helpers/machine-panel";

// One whole visit, from the appointment to the payment history, at the three widths a practitioner uses. Synthetic rows, fake Stripe, paid in cash.
const T = 30_000;
const XCELL = "dectro-apilus:xcell-pur";
const SENIOR = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:senior-3g" && p.availability === "active")!;
const NOTE = "Synthetic note: settled quickly today";
const LIP_NOTE = "Synthetic unsaved note: start lower next time";
const READINGS = [["displayed_el", "12"], ["slow_thermolysis_duration", "1.85"], ["slow_thermolysis_intensity", "30"], ["snap_duration", "0.033"], ["snap_intensity", "60"], ["snap_count", "3"]] as const;
const WIDTHS = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 810, height: 1080, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
] as const;

const chart = (page: Page) => page.getByTestId("charting-view-root");
const modality = (page: Page) => page.getByTestId("modality-select");
const notes = (page: Page) => page.getByTestId("additional-notes");
const kept = (page: Page) => page.getByTestId("kept-block-draft");
const readings = (page: Page) => page.getByTestId("machine-setting-draft").locator("input");
const save = (page: Page) => page.getByTestId("save-treatment-area");
const intensity = (page: Page) => page.locator("label", { hasText: "Thermolysis intensity" }).locator("input").first();

type Area = { id: string; primary_area: string; apilus_modality: string | null; machine_mode_key: string | null; comments: string | null };
const areasOf = (sessionId: string) => sql<Area>(
  `select b.id, b.primary_area, b.apilus_modality, b.machine_mode_key, e.comments from public.session_blocks b
     left join lateral (select comments from public.electrolysis_entries where block_id = b.id and deleted_at is null order by created_at limit 1) e on true
    where b.session_id = $1 and b.deleted_at is null order by b.sort_order, b.created_at`, [sessionId]);

async function shot(page: Page, name: string) {
  const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(content, `${name}: nothing runs off the side`).toBeLessThanOrEqual(screen);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
}

async function seedVisit(label: string) {
  const seed = await seedEligiblePaymentWithLogin({ label, appointmentStatus: "confirmed", bookedService: { name: `Synthetic ${label}`, priceCents: 9000 } });
  expect(await chartingRolloutEnabledFor(seed.studioId)).toBe(true);
  for (const c of planContractPublication().publish.filter((p) => p.p_machine_profile_id === XCELL || p.p_machine_profile_id === SENIOR.profileId)) await publishMachineContractFixture(c);
  await sql(`insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,1,'xCell (synthetic studio)'), ($1,$3,$4,'Senior (synthetic studio)')`, [seed.studioId, XCELL, SENIOR.profileId, SENIOR.version]);
  // The fixture's chart is put away: this visit starts from the appointment.
  await sql(`update public.sessions set deleted_at = now() where id = $1`, [seed.sessionId]);
  const before = randomUUID(), block = randomUUID();
  await sql(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
    select $1, studio_id, client_id, practitioner_id, 'electrolysis', now() - interval '30 days' from public.sessions where id = $2`, [before, seed.sessionId]);
  await sql(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality, energy_level, machine_frequency)
    values ($1,$2,$3,1,'Chin','left','thermo','Picoflash',10,'13.56 MHz')`, [block, seed.studioId, before]);
  await sql(`insert into public.session_block_areas (studio_id, session_block_id, area, laterality, display_order) values ($1,$2,'Chin','left',0)`, [seed.studioId, block]);
  await sql(`insert into public.electrolysis_entries (session_id, block_id, area, areas, mode, apilus_modality, energy_level, machine_frequency, thermolysis_intensity_percent, thermolysis_duration_seconds, pulse_count)
    values ($1,$2,'Chin',array['Chin']::text[],'thermo','Picoflash',10,'13.56 MHz',40,3,2)`, [before, block]);
  return seed;
}

async function visit(page: Page, seed: PaymentSeed) {
  let sessionId = "";
  await test.step("1 to 3. open the appointment, start the treatment, resume it", async () => {
    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${seed.appointmentId}`);
    await page.locator(`a[href*="/sessions/new?appointment_id=${seed.appointmentId}"]`).first().click({ timeout: T });
    await page.locator('[data-modality="electrolysis"]').click({ timeout: T });
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/, { timeout: T });
    sessionId = page.url().match(/sessions\/([0-9a-f-]{36})/)![1]!;
    await expect(chart(page)).toHaveAttribute("data-charting-view", "new", { timeout: T });
    await page.goto(`/calendar/${seed.appointmentId}`);
    await page.locator(`a[href*="/sessions/${sessionId}"]`).first().click({ timeout: T });
    await expect(chart(page)).toBeVisible({ timeout: T });
    expect(await sql(`select id from public.sessions where appointment_id = $1 and deleted_at is null`, [seed.appointmentId])).toHaveLength(1);
    await shot(page, "1-resumed");
  });

  await test.step("5 to 7. copy the previous session, then enter today's note", async () => {
    await page.getByTestId("copy-last-visit").click({ timeout: T });
    await expect(modality(page)).toHaveValue("Picoflash", { timeout: T });
    await expect(intensity(page)).toHaveValue("40");
    expect(await areasOf(sessionId), "a copy is not saved by itself").toEqual([]);
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByTestId("laterality-Chin-left").click();
    await save(page).click();
    await expect.poll(() => areasOf(sessionId), { timeout: T }).toMatchObject([{ primary_area: "Chin", apilus_modality: "Picoflash", comments: null }]);
    const [copied] = await areasOf(sessionId);
    await page.getByTestId(`edit-area-${copied.id}`).click({ timeout: T });
    await notes(page).fill(NOTE);
    await shot(page, "2-copied");
  });

  await test.step("8 and 9. MultiPlex and back: its readings go, the note and the area's own settings stay", async () => {
    await modality(page).selectOption("Multiplex");
    await expect(readings(page)).toHaveCount(7, { timeout: T });
    await page.getByTestId("reading-displayed_el").fill("12");
    await modality(page).selectOption("Picoflash");
    await expect(page.getByTestId("machine-setting-draft")).toHaveCount(0);
    await expect(intensity(page)).toHaveValue("40");
    await expect(notes(page)).toHaveValue(NOTE);
    await modality(page).selectOption("Multiplex");
    await expect(readings(page)).toHaveCount(7, { timeout: T });
    for (const [key, v] of READINGS) await page.getByTestId(`reading-${key}`).fill(v);
    await shot(page, "3-multiplex");
    expect(await areasOf(sessionId), "nothing is written before Save").toMatchObject([{ apilus_modality: "Picoflash", comments: null }]);
  });

  await test.step("11. refresh with unsaved readings: they are offered, put back, and still not saved", async () => {
    await page.reload();
    await expect(kept(page)).toHaveAttribute("data-restorable", "true", { timeout: T });
    await modality(page).selectOption("Multiplex");
    await expect(page.getByTestId("kept-block-draft-readings")).toHaveAttribute("data-fit", "fits", { timeout: T });
    await shot(page, "4-offered-after-refresh");
    await page.getByTestId("kept-block-draft-restore").click();
    await expect(kept(page)).toHaveCount(0);
    await expect(notes(page)).toHaveValue(NOTE);
    for (const [key, v] of READINGS) await expect(page.getByTestId(`reading-${key}`)).toHaveValue(v);
  });

  await test.step("10. save and reopen: one MultiPlex area with the readings and the note", async () => {
    await save(page).click();
    await expect.poll(() => areasOf(sessionId), { timeout: T }).toMatchObject([{ primary_area: "Chin", apilus_modality: null, machine_mode_key: "multiplex", comments: NOTE }]);
    const [area] = await areasOf(sessionId);
    await page.reload();
    const card = page.getByTestId(`area-section-${area.id}`);
    await expect(card).toContainText("1.85", { timeout: T });
    await expect(card).toContainText(NOTE);
    await shot(page, "5-saved-and-reopened");
  });

  await test.step("4, 5 and 12. a second area with a chosen machine: leaving asks first, and it is there on return", async () => {
    const url = page.url();
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await page.getByRole("button", { name: "Upper lip", exact: true }).click();
    await showMachinePanel(page, T);
    await expect(page.getByTestId("machine-select")).toContainText("Senior (synthetic studio)", { timeout: T });
    await page.getByTestId("machine-select").selectOption("legacy:xcell");
    await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: "Thermolysis", exact: true }).click();
    await intensity(page).fill("42");
    await notes(page).fill(LIP_NOTE);
    await page.locator(`a[href^="/clients/${seed.clientId}"]`).filter({ visible: true }).first().click();
    const ask = page.getByRole("alertdialog", { name: "Leave without saving?" }).or(page.getByRole("dialog", { name: "Leave without saving?" }));
    await expect(ask).toContainText("This tab keeps them until you come back", { timeout: T });
    await shot(page, "6-leaving-asks");
    await ask.getByRole("button", { name: "Stay" }).click();
    await expect(notes(page)).toHaveValue(LIP_NOTE);
    await page.locator(`a[href^="/clients/${seed.clientId}"]`).filter({ visible: true }).first().click();
    await ask.getByRole("button", { name: "Leave" }).click();
    await expect(chart(page)).toHaveCount(0, { timeout: T });
    await page.goto(url);
    await expect(kept(page)).toHaveAttribute("data-restorable", "true", { timeout: T });
    await page.getByTestId("kept-block-draft-restore").click();
    await expect(notes(page)).toHaveValue(LIP_NOTE);
    await expect(intensity(page)).toHaveValue("42");
    await save(page).click();
    await expect.poll(async () => (await areasOf(sessionId)).map((a) => [a.primary_area, a.comments]), { timeout: T }).toEqual([["Chin", NOTE], ["Upper lip", LIP_NOTE]]);
  });

  await test.step("13. finish the chart", async () => {
    await page.reload();
    await page.getByRole("button", { name: "Finish chart", exact: true }).first().click({ timeout: T });
    await page.getByRole("button", { name: "Mark aftercare explained" }).click({ timeout: T });
    await page.waitForURL(new RegExp(`/clients/${seed.clientId}\\?tab=sessions`), { timeout: T });
    await page.goto(`/clients/${seed.clientId}/sessions/${sessionId}`);
    await expect(page.getByTestId("header-state-chart")).toContainText("Chart complete · 2 blocks", { timeout: T });
    await shot(page, "7-finished");
  });

  await test.step("14. check out once, in cash", async () => {
    await page.getByRole("button", { name: "Checkout", exact: true }).first().click({ timeout: T });
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Cash", exact: true }).click({ timeout: T });
    await dialog.getByRole("button", { name: "Record $90.00 CAD", exact: true }).dblclick();
    const paid = () => sql(`select method, amount_cents from public.appointment_settlements where appointment_id = $1 and superseded_at is null`, [seed.appointmentId]);
    await expect.poll(paid, { timeout: T }).toEqual([{ method: "paid_cash", amount_cents: 9000 }]);
    await page.reload();
    await expect(page.getByTestId("header-state-payment")).toContainText("Paid", { timeout: T });
    await shot(page, "8-paid");
  });

  await test.step("15. the treatment and the payment are in the client's history", async () => {
    await page.goto(`/clients/${seed.clientId}?tab=overview`);
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
    await expect(page.locator("body")).toContainText("Chin", { timeout: T });
    await shot(page, "9-treatment-history");
    await page.goto(`/clients/${seed.clientId}?tab=billing`);
    await expect(page.getByTestId("billing-payment-history")).toContainText("$90.00", { timeout: T });
    await shot(page, "10-payment-history");
  });
}

test.afterAll(async () => { await closePool(); });

for (const w of WIDTHS) {
  test.describe(`${w.name} ${w.width}px`, () => {
    test.use({ viewport: { width: w.width, height: w.height }, hasTouch: w.touch });
    test("a whole visit, from the appointment to the payment history", async ({ page }) => {
      test.setTimeout(420_000);
      const seed = await seedVisit(`journey-${w.name}`);
      try {
        await visit(page, seed);
      } finally {
        await cleanupPaymentScenario(seed.studioId);
      }
    });
  });
}
