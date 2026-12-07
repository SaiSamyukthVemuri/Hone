import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  seedE2eProbeInventoryItem,
  getSessionBlockInventoryLinks,
  getSessionBlockAreas,
  getSavedBlockSetup,
  updateProbeInventoryLotNumber,
  updateProbeInventoryProbeKey,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

// Inventory-backed probe-lot linkage (Chloe item #9, migration 0155) — real
// browser, real stack, 390px iPhone width. Proves the practitioner journey:
//   * charting offers ACTIVE inventory lots for the EXACT selected probe;
//   * a sole active lot auto-fills but is never auto-confirmed;
//   * confirming + saving stores BOTH the durable inventory link and the
//     immutable lot-number snapshot;
//   * edit + reload preserves the linkage (test point #16);
//   * switching the probe re-resolves to that probe's lot (probe-specific, #7);
//   * manual entry stays available and is NEVER inventory-linked (#6/#11).
// DB rows are ground truth.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const T = 20_000;
const F3_KEY = "sterex-gold-two-piece-f3-short";
const F2_KEY = "sterex-stainless-steel-two-piece-f2-short";

async function selectF3Probe(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Sterex", exact: true }).click();
  await page.getByRole("button", { name: "Gold", exact: true }).click();
  await page.getByRole("button", { name: "F3 Short", exact: true }).click();
}

test("Velona inventory registration, chart save and next-visit recall keep the confirmed lot", async ({ page }) => {
  const studio = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(studio);
  const key = "velona-insulated-one-piece-f4-na";
  const lot = "VELONA-TEST-F4";
  await loginAsOwner(page, studio);
  await page.goto("/records?section=sterile&view=add");
  await page.getByLabel("Date purchased").fill("2025-01-01");
  await page.getByLabel("Item description").fill("Synthetic Velona F4 insulated stock");
  await page.getByTestId("sterile-probe-key").selectOption(key);
  await page.getByLabel("Manufacturer (optional)").selectOption("Velona");
  await page.getByLabel("Lot #").fill(lot);
  await page.getByRole("button", { name: "Add sterile item record" }).click();
  await expect(page.getByText("Record saved.", { exact: true })).toBeVisible({ timeout: T });
  const [item] = await sql<{ id: string; manufacturer_name: string }>(
    "select id, manufacturer_name from public.record_keeping_sterile_items where studio_id = $1 and probe_key = $2 and lot_number = $3",
    [studio.studioId, key, lot],
  );
  expect(item?.manufacturer_name).toBe("Velona");

  const pickForVisit = async (visitId: string) => {
    await page.goto(`/clients/${clientId}/sessions/${visitId}`);
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    for (const name of ["Velona", "Insulated", "F4"]) {
      await page.getByRole("button", { name, exact: true }).click();
    }
    await expect(page.getByTestId("probe-lot-input")).toHaveValue(lot, { timeout: T });
    await expect(page.getByTestId("probe-lot-linked")).toBeVisible();
  };
  await pickForVisit(sessionId);
  await page.getByRole("button", { name: "Confirm lot/batch" }).click();
  await page.getByTestId("save-treatment-area").click();
  await expect.poll(() => getSavedBlockSetup(sessionId), { timeout: T })
    .toMatchObject({ probe_key: key, probe_lot_number: lot, probe_lot_confirmed: true });
  expect(await getSessionBlockInventoryLinks(sessionId)).toEqual([{ lot, itemId: item.id }]);
  await page.reload();
  await page.getByTestId(/^edit-area-/).first().click();
  await expect(page.getByTestId("probe-lot-input")).toHaveValue(lot);
  await expect(page.getByText("Velona · Insulated · One-piece · F4", { exact: true }).first()).toBeVisible();

  // Two eligible lots on the next visit distinguish history recall from a single-stock default.
  const alternative = await seedE2eProbeInventoryItem(studio, { probeKey: key, lotNumber: "DIFFERENT-F4" });
  const [nextVisit] = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, client_id, practitioner_id, modality)
     select studio_id, client_id, practitioner_id, modality from public.sessions where id = $1 returning id`,
    [sessionId],
  );
  await pickForVisit(nextVisit.id);
  // WHICH lot is recalled: the one confirmed last visit, not the other eligible lot (and not blank).
  const recalled = page.getByTestId("probe-lot-input");
  await expect(recalled).toHaveValue(lot);
  await expect(recalled).not.toHaveValue("DIFFERENT-F4");
  // Recalled is not confirmed: the practitioner still confirms it on this visit.
  await expect(page.getByRole("button", { name: "Confirm lot/batch" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmed ✓" })).toHaveCount(0);

  // Reopen the unsaved visit and take the one-tap path with no probe re-entry.
  await page.reload();
  await page.getByTestId("add-settings-block-cta").click();
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  const repeat = page.getByTestId("confirm-last-visit-probe");
  await expect(repeat).toContainText(lot);
  await expect(repeat).toContainText("Velona");
  await expect(page.getByTestId("probe-lot-input")).toHaveValue("");
  await repeat.click();
  await expect(page.getByRole("button", { name: "Confirmed ✓" })).toBeVisible();
  await page.getByTestId("save-treatment-area").click();
  await expect.poll(() => getSessionBlockInventoryLinks(nextVisit.id), { timeout: T })
    .toEqual([{ lot, itemId: item.id }]);
  await page.reload();
  await page.getByTestId(/^edit-area-/).first().click();
  await expect(page.getByTestId("probe-lot-input")).toHaveValue(lot);
  await expect(page.getByText("Velona · Insulated · One-piece · F4", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmed ✓" })).toBeVisible();

  // A different package must get its own confirmation and inventory link.
  await page.getByTestId("probe-lot-input").click();
  await page.getByTestId(`probe-lot-option-${alternative.itemId}`).click();
  await expect(page.getByRole("button", { name: "Confirmed ✓" })).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm lot/batch" }).click();
  await page.getByTestId("save-treatment-area").click();
  await expect.poll(() => getSessionBlockInventoryLinks(nextVisit.id), { timeout: T })
    .toEqual([{ lot: "DIFFERENT-F4", itemId: alternative.itemId }]);
  expect(await getSessionBlockInventoryLinks(sessionId)).toEqual([{ lot, itemId: item.id }]);
});

test("inventory-backed probe lot: auto-fill active, confirm, save, edit+reload preserves link, probe switch re-resolves", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  // One ACTIVE lot for the F3 probe, and a DIFFERENT probe's active lot that
  // must never appear under F3.
  const { itemId: f3Id } = await seedE2eProbeInventoryItem(seed, {
    lotNumber: "F3-ACTIVE",
    description: "Sterex Gold F3 probe",
    probeKey: F3_KEY,
    expiryDate: null,
  });
  const { itemId: f2Id } = await seedE2eProbeInventoryItem(seed, {
    lotNumber: "F2-OTHER",
    description: "Sterex Stainless F2 probe",
    probeKey: F2_KEY,
    expiryDate: null,
  });
  await loginAsOwner(page, seed);

  // Plain navigation. The Add form only auto-opens on the FIRST load (no blocks
  // yet); after a block is saved, a reload shows the saved block and the edit
  // control instead — so callers assert the right surface for their step.
  const openCharting = async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  };

  await test.step("add an area + select the F3 probe → its sole ACTIVE lot auto-fills, linked, UNconfirmed", async () => {
    await openCharting();
    // Charting polish: explicit open (form no longer auto-renders).
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await expect(
      page.getByText(/Areas treated with these settings/i),
    ).toBeVisible({ timeout: T });
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await expect(page.getByTestId("area-row-Chin")).toBeVisible();
    const frequency = page.getByRole("button", { name: "27.12 MHz", exact: true });
    const thermo = page.getByRole("button", { name: "Thermolysis", exact: true });
    if (await frequency.getAttribute("aria-pressed") !== "true") await frequency.click();
    if (await thermo.getAttribute("aria-pressed") !== "true") await thermo.click();
    const modality = page.getByTestId("modality-select");
    await modality.selectOption("Meloflash");
    const probe = page.getByRole("button", { name: "Sterex", exact: true });
    const lotInput = page.getByTestId("probe-lot-input");
    const controls = [frequency, thermo, modality, probe, lotInput];
    const positions = await Promise.all(controls.map(control => control.evaluate(el => el.getBoundingClientRect().top)));
    for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    await selectF3Probe(page);
    // Auto-filled from the one active lot for THIS probe, linked but not confirmed.
    await expect(page.getByTestId("probe-lot-input")).toHaveValue("F3-ACTIVE", {
      timeout: T,
    });
    await expect(page.getByTestId("probe-lot-linked")).toBeVisible();
    await expect(page.getByTestId("probe-lot-source")).toHaveText(
      /Only active inventory lot for this probe/i,
    );
    // The other probe's lot is NOT auto-filled and NOT the linked value.
    await expect(page.getByTestId("probe-lot-input")).not.toHaveValue("F2-OTHER");
  });

  await test.step("confirm the package + save → durable link AND snapshot AND confirmation persist", async () => {
    await page.getByRole("button", { name: "Confirm lot/batch" }).click();
    await expect(
      page.getByRole("button", { name: "Confirmed ✓" }),
    ).toBeVisible();
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "F3-ACTIVE", itemId: f3Id }]));
    const saved = await getSavedBlockSetup(sessionId);
    expect(saved).toMatchObject({
      machine_frequency: "27.12 MHz", mode: "thermo", apilus_modality: "Meloflash",
    });
    expect(saved?.probe_lot_confirmed).toBe(true);
    expect(saved?.probe_key).toBe(F3_KEY);
  });

  await test.step("#16 reload + edit → the saved inventory link is preserved (not re-resolved away)", async () => {
    await openCharting();
    // The saved block (not the auto-open add form) renders after a reload.
    await expect(page.getByText("F3-ACTIVE", { exact: false }).first()).toBeVisible({
      timeout: T,
    });
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByRole("button", { name: "27.12 MHz", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("modality-select")).toHaveValue("Meloflash");
    await expect(page.getByTestId("probe-lot-input")).toHaveValue("F3-ACTIVE", {
      timeout: T,
    });
    await expect(page.getByTestId("probe-lot-linked")).toBeVisible();
  });

  await test.step("#7 switch the probe to F2 → the F3 link is dropped and the F2 lot re-resolves", async () => {
    await page.getByRole("button", { name: "Change" }).click();
    await page.getByRole("button", { name: "Stainless steel", exact: true }).click();
    await page.getByRole("button", { name: "F2 Short", exact: true }).click();
    await expect(page.getByTestId("probe-lot-input")).toHaveValue("F2-OTHER", {
      timeout: T,
    });
    await expect(page.getByTestId("probe-lot-linked")).toBeVisible();
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "F2-OTHER", itemId: f2Id }]));
  });
});

test("#7/#18 a later inventory lot correction never rewrites a charted block's frozen snapshot", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const { itemId } = await seedE2eProbeInventoryItem(seed, {
    lotNumber: "ORIG-LOT",
    probeKey: F3_KEY,
    expiryDate: null,
  });
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await selectF3Probe(page);
  await expect(page.getByTestId("probe-lot-input")).toHaveValue("ORIG-LOT", {
    timeout: T,
  });

  await test.step("confirm + save the linked block", async () => {
    await page.getByRole("button", { name: "Confirm lot/batch" }).click();
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "ORIG-LOT", itemId }]));
  });

  await test.step("inventory lot is later corrected, then an UNRELATED edit is saved → snapshot stays ORIG-LOT", async () => {
    // Someone corrects/reuses the inventory lot number in Records.
    await updateProbeInventoryLotNumber(itemId, "CORRECTED-LOT");
    // Reopen the charted block and change an unrelated field (minutes).
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("probe-lot-input")).toHaveValue("ORIG-LOT", {
      timeout: T,
    });
    await page
      .getByRole("spinbutton", { name: /minutes performed/i })
      .fill("12");
    await page.getByTestId("save-treatment-area").click();
    // The frozen snapshot is preserved (NOT re-derived to CORRECTED-LOT); the
    // link still points at the same item.
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "ORIG-LOT", itemId }]));
  });
});

test("#3 inventory probe RECLASSIFICATION never blocks an unrelated historical edit (stored probe + link unchanged)", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const { itemId } = await seedE2eProbeInventoryItem(seed, {
    lotNumber: "RC-LOT",
    probeKey: F3_KEY,
    expiryDate: null,
  });
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
  // Cheeks + an explicit laterality gives a reliable, independently-observable
  // signal (session_block_areas) that a later edit actually persisted.
  await page.getByRole("button", { name: "Cheeks", exact: true }).click();
  await page.getByTestId("laterality-Cheeks-left").click();
  await selectF3Probe(page);
  await expect(page.getByTestId("probe-lot-input")).toHaveValue("RC-LOT", {
    timeout: T,
  });

  await test.step("confirm + save the F3-linked block", async () => {
    await page.getByRole("button", { name: "Confirm lot/batch" }).click();
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|left");
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "RC-LOT", itemId }]));
  });

  await test.step("inventory item is later reclassified to a DIFFERENT probe, then an unrelated edit saves without a 'different probe' error", async () => {
    // Records reclassifies the sterile item F3 → F2 after the fact.
    await updateProbeInventoryProbeKey(itemId, F2_KEY);
    // Reopen the historical block; keep the (stored) F3 probe + link untouched,
    // change only the laterality (an unrelated edit).
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("probe-lot-input")).toHaveValue("RC-LOT", {
      timeout: T,
    });
    await page.getByTestId("laterality-Cheeks-right").click();
    await page.getByTestId("save-treatment-area").click();
    // The unrelated edit PERSISTED (laterality flipped) → the save was NOT
    // blocked by the reclassification...
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|right");
    // ...and no "different probe" error surfaced...
    await expect(page.getByText(/different probe/i)).toHaveCount(0);
    // ...and the frozen link + snapshot are preserved, with the stored probe
    // unchanged (F3) despite the inventory now being classified F2.
    expect(JSON.stringify(await getSessionBlockInventoryLinks(sessionId))).toBe(
      JSON.stringify([{ lot: "RC-LOT", itemId }]),
    );
    const saved = await getSavedBlockSetup(sessionId);
    expect(saved?.probe_key).toBe(F3_KEY);
  });
});

test("manual probe-lot entry stays available and is never inventory-linked (#6/#11)", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await seedE2eProbeInventoryItem(seed, {
    lotNumber: "F3-ACTIVE",
    probeKey: F3_KEY,
    expiryDate: null,
  });
  await loginAsOwner(page, seed);

  await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  await page.getByTestId("add-settings-block-cta").click({ timeout: T });
  await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
    timeout: T,
  });
  await page.getByRole("button", { name: "Chin", exact: true }).click();
  await selectF3Probe(page);
  // The active lot auto-fills first...
  await expect(page.getByTestId("probe-lot-input")).toHaveValue("F3-ACTIVE", {
    timeout: T,
  });

  await test.step("typing a manual lot breaks the link and flags it as manual", async () => {
    await page.getByTestId("probe-lot-input").fill("HAND-WRITTEN-42");
    await expect(page.getByTestId("probe-lot-manual")).toBeVisible();
    await expect(page.getByTestId("probe-lot-linked")).toHaveCount(0);
  });

  await test.step("save → the snapshot is the typed text with NO inventory link", async () => {
    await page.getByRole("button", { name: "Confirm lot/batch" }).click();
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => JSON.stringify(await getSessionBlockInventoryLinks(sessionId)), {
        timeout: T,
      })
      .toBe(JSON.stringify([{ lot: "HAND-WRITTEN-42", itemId: null }]));
  });
});
