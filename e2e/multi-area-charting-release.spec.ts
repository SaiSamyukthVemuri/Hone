import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import JSZip from "jszip";
import {
  seedE2eStudio,
  seedE2eDraftElectrolysisSession,
  seedE2eProbeInventoryItem,
  seedE2eLegacyBlock,
  getSessionBlockAreas,
  getSessionBlockProbeLots,
  bumpSessionBlockUpdatedAt,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });
const T = 20_000;
test("multi-area + probe lot: save, display everywhere, edit-down, conflict, legacy", async ({
  page,
}) => {
  const seed = await seedE2eStudio(undefined, { chartingView: "current" });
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
  const pass = async () => (await sql<{ areas: string[]; comments: string | null }>(
    `select areas, comments from public.electrolysis_entries
     where session_id = $1 and deleted_at is null order by created_at, id limit 1`,
    [sessionId],
  ))[0];
  await test.step("save → atomic write: both areas + laterality + probe snapshot", async () => {
    await page.getByTestId("additional-notes").fill("Original multi-area note");
    await page.getByTestId("save-treatment-area").click();
    await expect
      .poll(async () => (await getSessionBlockAreas(sessionId)).join(","), { timeout: T })
      .toBe("Cheeks|left,Sideburns|right");
    await expect
      .poll(async () => (await getSessionBlockProbeLots(sessionId)).join(","), {
        timeout: T,
      })
      .toBe("460941");
    await expect.poll(pass, { timeout: T }).toEqual({
      areas: ["Cheeks", "Sideburns"],
      comments: "Original multi-area note",
    });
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
  await test.step("correct a note and reopen the saved pass without dropping an area", async () => {
    await openCharting();
    await page.getByTestId(/^edit-area-/).first().click();
    await page.getByTestId("additional-notes").fill("Corrected multi-area note");
    await page.getByTestId("save-treatment-area").click();
    await expect.poll(pass, { timeout: T }).toEqual({
      areas: ["Cheeks", "Sideburns"],
      comments: "Corrected multi-area note",
    });
    await page.reload();
    await expect(page.getByText("Left Cheeks", { exact: false }).first()).toBeVisible({ timeout: T });
    await expect(page.getByText("Right Sideburns", { exact: false }).first()).toBeVisible();
    await page.getByTestId(/^edit-area-/).first().click();
    await expect(page.getByTestId("additional-notes")).toHaveValue("Corrected multi-area note");
  });
  await test.step("download the studio export and verify the saved pass's own areas", async () => {
    await page.goto("/settings/data");
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: T }),
      page.getByRole("button", { name: "Export data", exact: true }).click(),
    ]);
    const archive = await JSZip.loadAsync(await readFile(await download.path()));
    const file = archive.file("electrolysis_entries.csv");
    expect(file).not.toBeNull();
    const csv = await file!.async("string");
    const [header, ...lines] = csv.trimEnd().split(/\r?\n/);
    const fields = header.split(",");
    const row = lines.map((line) => line.split(",")).find((cells) => cells[fields.indexOf("session_id")] === sessionId);
    expect(row?.[fields.indexOf("areas")]).toBe("Cheeks; Sideburns");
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
