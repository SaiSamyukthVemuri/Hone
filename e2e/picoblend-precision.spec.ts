import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  getSavedBlockSetup,
  getSessionBlockCount,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

const FIXTURE = {
  energyLevel: "144",
  galvanicDurationSeconds: "9",
  galvanicMa: "0.74",
  thermolysisDurationSeconds: "0.733",
  thermolysisIntensityPercent: "7",
  pulseCount: "4",
  unitsOfLye: "67",
} as const;

type SavedBlock = Record<string, unknown> & {
  entry: Record<string, unknown> | null;
  entries: Array<Record<string, unknown>>;
};

type Scope = Page | Locator;

function num(scope: Scope, name: string): Locator {
  return scope.getByRole("spinbutton", { name, exact: true });
}

function pulseCountInput(scope: Scope): Locator {
  return scope
    .getByRole("button", { name: "Increase thermolysis pulse count" })
    .locator("xpath=preceding-sibling::input");
}

async function chartPicoBlendPrimary(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: /Add settings block/i })
    .click({ timeout: T });
  await expect(
    page.getByText(/Areas treated with these settings/i),
  ).toBeVisible({ timeout: T });

  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await expect(page.getByTestId("area-row-Chin")).toBeVisible();
  await page.getByTestId("laterality-Chin-left").click();

  await page.getByRole("button", { name: "Blend", exact: true }).click();

  const modality = page.getByRole("combobox", { name: "Modality", exact: true });
  await modality.selectOption({ label: "PicoBlend" });
  await expect(modality).toHaveValue("Picoblend");

  await num(page, "Energy level (EL)").fill(FIXTURE.energyLevel);
  await num(page, "Thermolysis duration (s)").fill(FIXTURE.thermolysisDurationSeconds);
  await num(page, "Thermolysis intensity %").fill(FIXTURE.thermolysisIntensityPercent);
  await pulseCountInput(page).fill(FIXTURE.pulseCount);
  await num(page, "Galvanic mA").fill(FIXTURE.galvanicMa);
  await num(page, "Galvanic duration (s)").fill(FIXTURE.galvanicDurationSeconds);
  await num(page, "Units of lye (UL)").fill(FIXTURE.unitsOfLye);

  const galvanicMaInput = num(page, "Galvanic mA");
  const thermoDurInput = num(page, "Thermolysis duration (s)");
  await expect(galvanicMaInput).toHaveValue("0.74");
  await expect(thermoDurInput).toHaveValue("0.733");
  await expect(pulseCountInput(page)).toHaveValue("4");
  expect(
    await galvanicMaInput.evaluate((el) => (el as HTMLInputElement).validity.valid),
    "Galvanic mA 0.74 must be a natively valid step",
  ).toBe(true);
  expect(
    await thermoDurInput.evaluate((el) => (el as HTMLInputElement).validity.valid),
    "Thermolysis duration 0.733 must be a natively valid step",
  ).toBe(true);

  await page.getByTestId("save-treatment-area").click();
}

async function runPrimaryFormRoundTrip(page: Page): Promise<void> {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);

  await chartPicoBlendPrimary(page);

  await expect.poll(async () => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);

  const saved = (await getSavedBlockSetup(sessionId)) as SavedBlock;
  expect(saved).not.toBeNull();
  expect(saved.entry).not.toBeNull();
  const entry = saved.entry as Record<string, unknown>;

  expect(saved.mode).toBe("blend");
  expect(saved.apilus_modality).toBe("Picoblend");
  expect(Number(saved.energy_level)).toBe(144);

  expect(Number(entry.galvanic_ma)).toBe(0.74);
  expect(Number(entry.galvanic_duration_seconds)).toBe(9);
  expect(Number(entry.thermolysis_duration_seconds)).toBe(0.733);
  expect(Number(entry.thermolysis_intensity_percent)).toBe(7);
  expect(Number(entry.pulse_count)).toBe(4);
  expect(Number(entry.units_of_lye)).toBe(67);

  expect(entry.galvanic_intensity_percent).toBeNull();

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);

  await expect(page.getByText(/Blend · PicoBlend · EL 144/)).toBeVisible({ timeout: T });

  const galvanicLine = page.getByText("Galvanic:", { exact: true }).locator("xpath=..");
  await expect(galvanicLine).toContainText("0.74 mA");
  await expect(galvanicLine).toContainText("9s");
  await expect(galvanicLine).toContainText("67 UL");
  await expect(galvanicLine).not.toContainText("%");

  const thermoLine = page.getByText("Thermolysis:", { exact: true }).locator("xpath=..");
  await expect(thermoLine).toContainText("7%");
  await expect(thermoLine).toContainText("0.733 seconds");
  await expect(thermoLine).not.toContainText("0.73 seconds");
  await expect(thermoLine).toContainText("4 pulses");
}

test.describe("PicoBlend precision — primary form (desktop)", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("Chloe's exact PicoBlend values submit, round-trip to the DB, and re-display (desktop)", async ({
    page,
  }) => {
    await runPrimaryFormRoundTrip(page);
  });
});

test.describe("PicoBlend precision — primary form (390px mobile)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Chloe's exact PicoBlend values submit, round-trip to the DB, and re-display (390px)", async ({
    page,
  }) => {
    await runPrimaryFormRoundTrip(page);
  });
});

test.describe("PicoBlend precision — add another pass (390px mobile)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a second pass through the SimplifiedEntryForm round-trips the exact PicoBlend values (390px)", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);

    await page
      .getByRole("button", { name: /Add settings block/i })
      .click({ timeout: T });
    await expect(
      page.getByText(/Areas treated with these settings/i),
    ).toBeVisible({ timeout: T });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await expect(page.getByTestId("area-row-Chin")).toBeVisible();
    await page.getByTestId("laterality-Chin-left").click();
    await page.getByRole("button", { name: "Blend", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Modality", exact: true })
      .selectOption({ label: "PicoBlend" });
    await num(page, "Energy level (EL)").fill("144");
    await num(page, "Galvanic mA").fill("0.50");
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(async () => getSessionBlockCount(sessionId), { timeout: T }).toBe(1);

    await page.getByRole("button", { name: /Add another pass/i }).click();
    const form = page.getByTestId("add-pass-form");
    await expect(form).toBeVisible({ timeout: T });

    await form.getByRole("button", { name: "Chin", exact: true }).click();
    await num(form, "Thermolysis intensity %").fill(FIXTURE.thermolysisIntensityPercent);
    await num(form, "Thermolysis duration (s)").fill(FIXTURE.thermolysisDurationSeconds);
    await pulseCountInput(form).fill(FIXTURE.pulseCount);
    await num(form, "Galvanic mA").fill(FIXTURE.galvanicMa);
    await num(form, "Galvanic duration (s)").fill(FIXTURE.galvanicDurationSeconds);
    await num(form, "Units of lye (UL)").fill(FIXTURE.unitsOfLye);

    await expect(num(form, "Galvanic mA")).toHaveValue("0.74");
    await expect(num(form, "Thermolysis duration (s)")).toHaveValue("0.733");
    await expect(pulseCountInput(form)).toHaveValue("4");

    await form.getByTestId("add-pass-submit").click();

    await expect
      .poll(async () => ((await getSavedBlockSetup(sessionId)) as SavedBlock).entries.length, {
        timeout: T,
      })
      .toBe(2);

    const saved = (await getSavedBlockSetup(sessionId)) as SavedBlock;
    const first = saved.entries[0];
    const added = saved.entries[saved.entries.length - 1];

    expect(Number(first.galvanic_ma)).toBe(0.5);
    expect(Number(added.galvanic_ma)).toBe(0.74);
    expect(Number(added.galvanic_duration_seconds)).toBe(9);
    expect(Number(added.thermolysis_duration_seconds)).toBe(0.733);
    expect(Number(added.thermolysis_intensity_percent)).toBe(7);
    expect(Number(added.pulse_count)).toBe(4);
    expect(Number(added.units_of_lye)).toBe(67);
    expect(added.galvanic_intensity_percent).toBeNull();
  });
});
