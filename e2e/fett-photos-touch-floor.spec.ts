import { test, expect, type Page, type Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClientWithPreviousAreas,
  getOwnerPractitionerId,
  setPractitionerActive,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

async function focusOutsideDialog(dialog: Locator) {
  const moved = await dialog.evaluate((dlg) => {
    const outside = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).find((el) => !dlg.contains(el) && el.offsetParent !== null);
    outside?.focus();
    return outside !== undefined && document.activeElement === outside && !dlg.contains(document.activeElement);
  });
  expect(moved, "focus moved to a control outside the dialog").toBe(true);
}

const T = 20_000;
const FLOOR = 44;

async function seedPhotoRow(seed: E2eSeed, clientId: string): Promise<string> {
  const id = randomUUID();
  const owner = await getOwnerPractitionerId(seed.studioId);
  await sql(
    `insert into public.treatment_images
       (id, studio_id, client_id, storage_bucket, storage_path, original_filename,
        content_type, size_bytes, uploaded_by)
     values ($1, $2, $3, 'treatment-images', $4, 'synthetic.png', 'image/png', 1024, $5)`,
    [id, seed.studioId, clientId, `${seed.studioId}/${clientId}/${id}.png`, owner],
  );
  return id;
}

async function controlHeights(page: Page) {
  return page.evaluate(() => {
    const sel = [
      "main button",
      "main select",
      "main textarea",
      'main label:has(> input[type="file"])',
      'main label:has(> input[type="radio"])',
      '[aria-label="Treatment photo preview"] button',
    ].join(", ");
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && style.visibility !== "hidden";
      })
      .map((el) => ({
        what: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`,
        height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      }));
  });
}

test.describe("FETT photos: touch floor, mounted at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("every photo control measures at least 44px, upload panel through preview", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId, previousSessionId } = await seedE2eClientWithPreviousAreas(seed);
    await seedPhotoRow(seed, clientId);
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/images`);
    await expect(page.getByText("Choose images")).toBeVisible({ timeout: T });

    await page.getByLabel("Treatment area photo").check();
    await page.locator("main select").first().selectOption(previousSessionId);
    await expect(page.locator("main select")).toHaveCount(2, { timeout: T });
    const areaPanel = await controlHeights(page);
    await page.getByLabel("Client photo").check();
    const panel = await controlHeights(page);
    for (const name of ["Take a treatment photo", "Choose treatment images"]) {
      const input = page.getByLabel(name, { exact: true });
      for (const target of [input, input.locator("..")]) {
        const box = await target.boundingBox();
        expect(box, `${name} mounted target`).not.toBeNull();
        expect(box!.height, `${name} computed touch height`).toBeGreaterThanOrEqual(FLOOR);
        await expect(target).toHaveCSS("min-height", "44px");
      }
    }
    await page.getByRole("button", { name: "Add note", exact: true }).first().click();
    const noteInput = page.getByPlaceholder("Add a note for this photo…");
    await expect(noteInput).toBeVisible();
    await expect(noteInput).toHaveCSS("min-height", "44px");
    const noteBox = await noteInput.boundingBox();
    expect(noteBox, "opened note editor mounted").not.toBeNull();
    expect(noteBox!.height, "opened note editor computed touch height").toBeGreaterThanOrEqual(FLOOR);
    const editor = await controlHeights(page);
    expect(editor.some((c) => c.what.startsWith("textarea")), "opened note textarea measured").toBe(true);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    const tile = page.getByRole("button", { name: "View larger", exact: true }).first();
    await expect(tile).toBeVisible({ timeout: T });
    const tiles = await controlHeights(page);

    await tile.click();
    await expect(page.getByRole("button", { name: "Close preview" })).toBeVisible({ timeout: T });
    const dialog = page.getByRole("dialog", { name: "Treatment photo preview" });
    await expect(dialog.getByText("Image not available", { exact: true })).toBeVisible({ timeout: T });
    await expect(dialog.getByText("Loading preview…", { exact: true })).toHaveCount(0);
    const preview = await controlHeights(page);

    const firstPreviewControl = dialog.getByRole("button").first();
    const lastPreviewControl = dialog.getByRole("button").last();
    await expect(page.getByTestId("photo-preview-panel")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(lastPreviewControl).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(firstPreviewControl).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(lastPreviewControl).toBeFocused();
    await focusOutsideDialog(dialog);
    await page.keyboard.press("Tab");
    await expect(firstPreviewControl).toBeFocused();
    await focusOutsideDialog(dialog);
    await page.keyboard.press("Shift+Tab");
    await expect(lastPreviewControl).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(tile).toBeFocused();

    const all = [...areaPanel, ...panel, ...editor, ...tiles, ...preview];
    const under = all.filter((c) => c.height < FLOOR);
    for (const must of [/Take photo/, /Choose images/, /Client photo/, /Treatment area photo/, /Attach/, /View larger/, /Archive/, /Close preview/]) {
      expect(all.some((c) => must.test(c.what)), `measured ${must}`).toBe(true);
    }
    expect(all.filter((c) => c.what.startsWith("select")).length, "both selects measured").toBeGreaterThanOrEqual(2);
    expect(under, `controls under ${FLOOR}px: ${JSON.stringify(under)}`).toEqual([]);
  });
});

test.describe("FETT photos: a deactivated practitioner loses the photo page", () => {
  test("a fresh load is redirected off the photo surface", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClientWithPreviousAreas(seed);
    await seedPhotoRow(seed, clientId);
    const member = await seedE2eMember(seed);

    await loginByMagicLink(page, member.email);
    await page.goto(`/clients/${clientId}/images`);
    await expect(page.getByText("Choose images")).toBeVisible({ timeout: T });

    await setPractitionerActive(member.practitionerId, false);

    await page.goto(`/clients/${clientId}/images`);
    await expect(page).not.toHaveURL(new RegExp(`/clients/${clientId}/images`), { timeout: T });
    await expect(page.getByText("Choose images")).toHaveCount(0);
  });
});
