import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { seedE2eStudio, seedE2eClient, seedE2eClientWithPreviousAreas, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { E2E_SUPABASE_URL } from "./helpers/local-env";
test.use({ bypassCSP: true });
const CELL = 'main button[aria-label="View larger treatment photo"] img';
const CLIENT_REFUSAL = "Only JPEG, PNG, or WebP images are allowed.";
const SERVER_REFUSAL = "Upload a valid JPEG, PNG, or WebP image.";
test.beforeAll(async () => {
  const up = await fetch(`${E2E_SUPABASE_URL}/storage/v1/version`).then(
    (r) => r.ok,
    () => false,
  );
  test.skip(!up, "storage-api is not running on this stack (CI browser lanes exclude it)");
});
function raster() {
  const w = 320;
  const h = 240;
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7) & 0xff;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } });
}
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#888"/></svg>',
);
function heicHeader(): Buffer {
  const ftyp = Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypheic", "ascii"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("mif1heic", "ascii"),
  ]);
  return Buffer.concat([ftyp, Buffer.alloc(512, 0x11)]);
}
async function counts(clientId: string) {
  const [row] = await sql<{ rows: number; objects: number }>(
    `select (select count(*)::int from public.treatment_images where client_id = $1) as rows,
            (select count(*)::int from storage.objects
              where bucket_id = 'treatment-images' and name like '%/' || $1 || '/%') as objects`,
    [clientId],
  );
  return row;
}
async function attach(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.locator('input[type="file"][name="file"]').setInputFiles(files);
  await page.getByRole("button", { name: /^Attach/ }).click();
  for (const f of files) {
    await expect(page.locator("form li", { hasText: f.name })).not.toContainText(/Waiting|Uploading/, {
      timeout: 60_000,
    });
  }
}
const status = (page: Page, name: string) => page.locator("form li", { hasText: name });
test("JPEG, PNG and WebP upload; SVG and HEIF are refused and store nothing", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/images`);
  const avif = await raster().heif({ compression: "av1" }).toBuffer();
  expect(avif.toString("ascii", 4, 8)).toBe("ftyp");
  await attach(page, [
    { name: "honest.svg", mimeType: "image/svg+xml", buffer: SVG },
    { name: "honest.heic", mimeType: "image/heic", buffer: heicHeader() },
    { name: "honest.heif", mimeType: "image/heif", buffer: avif },
    { name: "svg-as.png", mimeType: "image/png", buffer: SVG },
    { name: "heic-as.jpg", mimeType: "image/jpeg", buffer: heicHeader() },
    { name: "heif-as.webp", mimeType: "image/webp", buffer: avif },
  ]);
  for (const n of ["honest.svg", "honest.heic", "honest.heif"]) {
    await expect(status(page, n)).toContainText(`✗ ${CLIENT_REFUSAL}`);
  }
  for (const n of ["svg-as.png", "heic-as.jpg", "heif-as.webp"]) {
    await expect(status(page, n)).toContainText(`✗ ${SERVER_REFUSAL}`);
  }
  expect(await counts(clientId)).toEqual({ rows: 0, objects: 0 });
  await expect(page.locator(CELL)).toHaveCount(0);
  await attach(page, [
    { name: "photo.jpg", mimeType: "image/jpeg", buffer: await raster().jpeg().toBuffer() },
    { name: "photo.png", mimeType: "image/png", buffer: await raster().png().toBuffer() },
    { name: "photo.webp", mimeType: "image/webp", buffer: await raster().webp().toBuffer() },
  ]);
  for (const n of ["photo.jpg", "photo.png", "photo.webp"]) {
    await expect(status(page, n)).toContainText("✓ Uploaded");
  }
  await expect(page.locator(CELL)).toHaveCount(3, { timeout: 60_000 });
  const rows = await sql<{ content_type: string; original_filename: string }>(
    `select content_type, original_filename from public.treatment_images
      where client_id = $1 order by original_filename`,
    [clientId],
  );
  expect(rows).toEqual([
    { content_type: "image/jpeg", original_filename: "photo.jpg" },
    { content_type: "image/png", original_filename: "photo.png" },
    { content_type: "image/webp", original_filename: "photo.webp" },
  ]);
  const after = await counts(clientId);
  expect(after.rows).toBe(3);
  expect(after.objects).toBeGreaterThanOrEqual(3);
});

test("uploads from the profile, filters, opens, compares side by side and clears", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClientWithPreviousAreas(seed);
  await loginAsOwner(page, seed);
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 110, b: 100 } } }).png().toBuffer();
  await page.goto(`/clients/${clientId}?tab=photos`);
  await page.getByTestId("profile-tab-top").getByRole("button", { name: "Add photo" }).click();
  const upload = page.getByRole("dialog", { name: "Add photo" });
  await expect(upload).toBeVisible();
  await upload.getByLabel("Choose treatment images").setInputFiles(
    [0, 1, 2].map((i) => ({ name: `synthetic-${i}.png`, mimeType: "image/png", buffer: png })),
  );
  await upload.getByRole("button", { name: "Attach 3 images" }).click();
  await expect(upload.getByText(/^✓ Uploaded/)).toHaveCount(3, { timeout: 90_000 });
  await upload.getByRole("button", { name: "Close" }).click();
  await expect(upload).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=photos$`));
  const cards = page.getByTestId("photo-card");
  await expect(cards).toHaveCount(3, { timeout: 20_000 });
  // No consent record for this synthetic client: like the images page, no consent line is shown.
  await expect(page.getByTestId("photos-consent")).toHaveCount(0);

  const chips = page.getByRole("group", { name: "Show photos" });
  await chips.getByRole("button", { name: "Before" }).click();
  await expect(chips.getByRole("button", { name: "Before" })).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(0);
  await chips.getByRole("button", { name: "All" }).click();
  await expect(cards).toHaveCount(3);

  await cards.nth(0).getByRole("button", { name: /^Open client photo from/ }).click();
  const preview = page.getByRole("dialog", { name: /^Client photo ·/ });
  await expect(preview.locator("img")).toBeVisible();
  await page.keyboard.press("Escape");

  const compare = page.getByTestId("photos-compare");
  await expect(compare).toHaveText("Compare photos (0/2)");
  await expect(compare).toBeDisabled();
  await cards.nth(0).getByRole("button", { name: "Select for compare" }).click();
  await cards.nth(1).getByRole("button", { name: "Select for compare" }).click();
  await expect(compare).toHaveText("Compare photos (2/2)");
  await expect(cards.nth(2).getByRole("button", { name: "Select for compare" })).toBeDisabled();
  await compare.click();
  const dialog = page.getByTestId("photos-compare-dialog");
  await expect(dialog.locator("img")).toHaveCount(2);
  await expect(dialog).toContainText("Display only. Nothing is saved.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(compare).toHaveText("Compare photos (0/2)");
});

test("keeps independent photo details, edits a stored photo and compares by capture date", async ({ page }) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}?tab=photos`);
  await page.getByRole("button", { name: "Add photo" }).click();
  const upload = page.getByRole("dialog", { name: "Add photo" });
  await upload.getByLabel("Title", { exact: true }).fill("Baseline cheek");
  await upload.getByLabel("Internal notes").fill("Initial view\nCompare swelling");
  const png = await raster().png().toBuffer();
  await upload.getByLabel("Choose treatment images").setInputFiles([
    { name: "baseline.png", mimeType: "image/png", buffer: png },
    { name: "follow-up.png", mimeType: "image/png", buffer: png },
  ]);
  await expect(upload.locator('img[src^="blob:"]')).toHaveCount(2);
  const baseline = upload.getByRole("listitem").filter({ hasText: "baseline.png" });
  const followup = upload.getByRole("listitem").filter({ hasText: "follow-up.png" });
  await expect(baseline.getByLabel("Title", { exact: true })).toHaveValue("Baseline cheek");
  await expect(baseline.getByLabel("Internal notes")).toHaveValue("Initial view\nCompare swelling");
  await baseline.getByLabel("Area", { exact: true }).fill("Cheek");
  await baseline.getByLabel("Side", { exact: true }).selectOption("left");
  await baseline.getByLabel("Photo type").selectOption("before");
  await baseline.getByLabel("Capture date").fill("2026-11-03");
  await expect(followup.getByLabel("Internal notes")).toHaveValue("");
  await followup.getByLabel("Internal notes").fill("Follow-up note");
  await followup.getByLabel("Title", { exact: true }).fill("Two-week cheek");
  await followup.getByLabel("Area", { exact: true }).fill("Cheek");
  await followup.getByLabel("Side", { exact: true }).selectOption("left");
  await followup.getByLabel("Photo type").selectOption("after");
  await followup.getByLabel("Capture date").fill("2026-11-17");
  await upload.getByRole("button", { name: "Attach 2 images" }).click();
  await expect(upload.getByText(/^✓ Uploaded/)).toHaveCount(2, { timeout: 90_000 });
  await upload.getByRole("button", { name: "Close" }).click();

  const cards = page.getByTestId("photo-card");
  const newer = cards.filter({ hasText: "Two-week cheek" });
  await expect(newer).toContainText("Follow-up note");
  await newer.getByRole("button", { name: "Edit Two-week cheek from Nov 17, 2026" }).click();
  const editor = page.getByRole("dialog", { name: "Edit photo details" });
  await expect(editor.locator("img")).toHaveCount(0);
  await editor.getByLabel("Title", { exact: true }).fill("Updated cheek");
  await editor.getByLabel("Internal notes").fill("Updated note");
  await editor.getByRole("button", { name: "Save details" }).click();
  const updated = cards.filter({ hasText: "Updated cheek" });
  await expect(updated).toContainText("Updated note");
  await page.reload();
  await expect(updated).toContainText("Updated note");
  await updated.getByRole("button", { name: "Open Updated cheek from Nov 17, 2026" }).click();
  const detail = page.getByRole("dialog", { name: /^(Updated|Follow-up) cheek · Nov 17, 2026$/ });
  await detail.getByText("Manage photo", { exact: true }).click();
  await detail.getByRole("button", { name: "Edit photo details" }).click();
  await detail.getByLabel("Title", { exact: true }).fill("Follow-up cheek");
  await detail.getByRole("button", { name: "Save details" }).click();
  await expect(detail.getByRole("heading", { name: "Follow-up cheek" })).toBeVisible();
  await detail.getByRole("button", { name: "Close" }).click();

  await cards.filter({ hasText: "Follow-up cheek" }).getByRole("button", { name: "Select for compare" }).click();
  await cards.filter({ hasText: "Baseline cheek" }).getByRole("button", { name: "Select for compare" }).click();
  await page.getByTestId("photos-compare").click();
  const comparison = page.getByTestId("photos-compare-dialog");
  await expect(comparison).toContainText("14 days apart");
  await expect(comparison.locator("figure").first()).toContainText("Baseline cheek");
  await expect(comparison.locator("figure").first()).toContainText("Compare swelling");
  await expect(comparison.locator("figure").last()).toContainText("Follow-up cheek");
  await expect(comparison.getByText("Cheek · Left", { exact: false })).toHaveCount(2);
  await comparison.getByRole("button", { name: "Close" }).click();
  const remove = page.getByRole("button", { name: "Delete Follow-up cheek from Nov 17, 2026" });
  await remove.click();
  const confirmation = page.getByRole("dialog", { name: "Delete photo" });
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(remove).toBeVisible();
  await remove.click();
  await confirmation.getByRole("button", { name: "Delete photo", exact: true }).click();
  await expect(cards.filter({ hasText: "Follow-up cheek" })).toHaveCount(0);
  await expect(page.getByTestId("photos-compare")).toContainText("1/2");
  await page.reload();
  await expect(cards.filter({ hasText: "Baseline cheek" })).toBeVisible();
  await expect(cards.filter({ hasText: "Follow-up cheek" })).toHaveCount(0);
});
