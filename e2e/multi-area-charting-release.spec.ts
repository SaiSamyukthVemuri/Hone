import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  seedE2eProbeInventoryItem,
  seedE2eLegacyBlock,
  getSessionBlockAreas,
  getSessionBlockProbeLots,
  bumpSessionBlockUpdatedAt,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });

const T = 20_000;

test("multi-area + probe lot: save, display everywhere, edit-down, conflict, legacy", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  await seedE2eProbeInventoryItem(seed, {
    lotNumber: "460941",
    description: "Sterex Gold F3 probe",
    probeKey: "sterex-gold-two-piece-f3-short",
    expiryDate: null,
  });
  await seedE2eProbeInventoryItem(seed, {
    lotNumber: "990099",
    description: "Old Sterex Gold F3 probe",
    probeKey: "sterex-gold-two-piece-f3-short",
    expiryDate: "2020-01-01",
  });
  await loginAsOwner(page, seed);

  const openCharting = async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
  };

  await test.step("open the compact CTA; add Cheeks + Sideburns", async () => {
    await openCharting();
    await page.getByTestId("add-settings-block-cta").click({ timeout: T });
    await expect(page.getByText(/Areas treated with these settings/i)).toBeVisible({
      timeout: T,
    });
    await page.getByRole("button", { name: "Cheeks", exact: true }).click();
    await page.getByRole("button", { name: "Sideburns", exact: true }).click();
    await expect(page.getByTestId("area-row-Cheeks")).toBeVisible();
    await expect(page.getByTestId("area-row-Sideburns")).toBeVisible();
  });

  await test.step("set Left cheeks + Right sideburns", async () => {
    await page.getByTestId("laterality-Cheeks-left").click();
    await page.getByTestId("laterality-Sideburns-right").click();
    await expect(page.getByTestId("laterality-Cheeks-left")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("laterality-Sideburns-right")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  await test.step("select the F3 probe → its sole ACTIVE inventory lot auto-fills (linked, unconfirmed)", async () => {
    await page.getByRole("button", { name: "Sterex", exact: true }).click();
    await page.getByRole("button", { name: "Gold", exact: true }).click();
    await page.getByRole("button", { name: "F3 Short", exact: true }).click();
    const input = page.getByTestId("probe-lot-input");
    await expect(input).toHaveValue("460941", { timeout: T });
    await expect(page.getByTestId("probe-lot-linked")).toBeVisible();
  });

  await test.step("save → atomic write: both areas + laterality + probe snapshot", async () => {
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|left,Sideburns|right");
    await expect
      .poll(async () => (await getSessionBlockProbeLots(sessionId)).join(","), {
        timeout: T,
      })
      .toBe("460941");
  });

  await test.step("reload charting → both areas + laterality + probe are shown", async () => {
    await openCharting();
    await expect(
      page.getByText("Left Cheeks", { exact: false }).first(),
    ).toBeVisible({ timeout: T });
    await expect(
      page.getByText("Right Sideburns", { exact: false }).first(),
    ).toBeVisible();
    await expect(page.getByText("460941", { exact: false }).first()).toBeVisible();
  });

  await test.step("client profile shows BOTH areas (last treatment + memory)", async () => {
    await page.goto(`/clients/${clientId}`);
    await expect(
      page.getByText("Left Cheeks", { exact: false }).first(),
    ).toBeVisible({ timeout: T });
    await expect(
      page.getByText("Right Sideburns", { exact: false }).first(),
    ).toBeVisible();
  });

  await test.step("edit → remove Sideburns → save → Sideburns gone everywhere", async () => {
    await openCharting();
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("area-row-Sideburns")).toBeVisible({ timeout: T });
    await page.getByRole("button", { name: /Remove Sideburns/i }).click();
    await expect(page.getByTestId("area-row-Sideburns")).toHaveCount(0);
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|left");
    await openCharting();
    await expect(page.getByText("Right Sideburns", { exact: false })).toHaveCount(0);
    await expect(
      page.getByText("Left Cheeks", { exact: false }).first(),
    ).toBeVisible();
  });

  await test.step("stale concurrent edit → visible conflict, NO data loss", async () => {
    await openCharting();
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("area-row-Cheeks")).toBeVisible({ timeout: T });
    await bumpSessionBlockUpdatedAt(sessionId);
    await page.getByTestId("laterality-Cheeks-right").click();
    await page.getByTestId("save-treatment-area").click();
    await expect(page.getByText(/changed elsewhere/i)).toBeVisible({ timeout: T });
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|left");
  });

  await test.step("a legacy single-area block still renders its one area", async () => {
    await seedE2eLegacyBlock(seed, sessionId, {
      primaryArea: "Neck",
      side: null,
      sortOrder: 5,
    });
    await openCharting();
    await expect(page.getByText("Neck", { exact: false }).first()).toBeVisible({
      timeout: T,
    });
    expect(await getSessionBlockAreas(sessionId)).toEqual(["Cheeks|left"]);
  });
});
