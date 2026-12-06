import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { seedE2eClientWithPreviousAreas, seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { E2E_SUPABASE_URL } from "./helpers/local-env";

test.use({ bypassCSP: true });

const T = 30_000;
const SHOTS = process.env.HON43_SHOT_DIR;

test.beforeAll(async () => {
  const up = await fetch(`${E2E_SUPABASE_URL}/storage/v1/version`).then(
    (r) => r.ok,
    () => false,
  );
  test.skip(!up, "storage-api is not running on this stack (CI browser lanes exclude it)");
});

async function syntheticPng(): Promise<Buffer> {
  return sharp(Buffer.alloc(800 * 600 * 3, 140), { raw: { width: 800, height: 600, channels: 3 } }).png().toBuffer();
}

async function storedForSession(sessionId: string): Promise<number> {
  const rows = await sql<{ n: number }>(
    `select count(*)::int as n from public.treatment_images where session_id = $1 and deleted_at is null`,
    [sessionId],
  );
  return rows[0].n;
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

for (const device of [
  { name: "phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  { name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
] as const) {
  test.describe(device.name, () => {
    test.use(device.use);

    test("a dropped upload stays selected and Retry stores it once, on the chosen visit", async ({ page }) => {
      test.setTimeout(240_000);
      const seed = await seedE2eStudio();
      const { clientId, previousSessionId } = await seedE2eClientWithPreviousAreas(seed);
      await loginAsOwner(page, seed);

      await page.goto(`/clients/${clientId}/images`);
      await page.getByRole("radio", { name: "Session photo" }).check();
      await page.locator("main select").first().selectOption(previousSessionId);
      await page
        .getByLabel("Choose treatment images", { exact: true })
        .setInputFiles({ name: "synthetic-visit.png", mimeType: "image/png", buffer: await syntheticPng() });

      let dropped = 0;
      await page.route(`**/clients/${clientId}/images`, async (route) => {
        const req = route.request();
        if (req.method() === "POST" && req.headers()["next-action"] && dropped === 0) {
          dropped += 1;
          await route.abort("internetdisconnected");
          return;
        }
        await route.fallback();
      });

      await page.getByRole("button", { name: "Attach image" }).click();
      await expect(page.getByText("✗ Upload failed. Please try again.")).toBeVisible({ timeout: T });
      expect(dropped).toBe(1);
      expect(await storedForSession(previousSessionId)).toBe(0);
      await expect(page.getByText("1 image not uploaded yet")).toBeVisible();
      await expect(page.getByTestId("upload-attach-summary")).toHaveText(/Session photo: Session on /);
      const retry = page.getByRole("button", { name: "Retry failed upload" });
      await expect(retry).toBeEnabled();
      if (device.name === "phone") {
        expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      }
      await shot(page, `${device.name}-1-failed-kept`);

      await retry.click();
      await expect(page.getByText("✓ Uploaded")).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText("No images chosen yet.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry failed upload" })).toHaveCount(0);
      await expect.poll(() => storedForSession(previousSessionId), { timeout: T }).toBe(1);

      const img = page.locator("main img").first();
      await expect(img).toBeVisible({ timeout: T });
      const src = (await img.getAttribute("src")) ?? "";
      expect(src).toMatch(/\/storage\/v1\/(object|render\/image)\/sign\//);
      expect(src).not.toMatch(/\/public\//);
      await shot(page, `${device.name}-2-retried`);

      await expect(page.getByRole("button", { name: "Attach image" })).toBeDisabled();
      expect(await storedForSession(previousSessionId)).toBe(1);
    });

    test("a response lost after the server stored the photo: Retry still leaves exactly one photo", async ({ page }) => {
      test.setTimeout(240_000);
      const seed = await seedE2eStudio();
      const { clientId, previousSessionId } = await seedE2eClientWithPreviousAreas(seed);
      await loginAsOwner(page, seed);

      await page.goto(`/clients/${clientId}/images`);
      await page.getByRole("radio", { name: "Session photo" }).check();
      await page.locator("main select").first().selectOption(previousSessionId);
      await page
        .getByLabel("Choose treatment images", { exact: true })
        .setInputFiles({ name: "synthetic-lost-response.png", mimeType: "image/png", buffer: await syntheticPng() });

      let delivered = 0;
      await page.route(`**/clients/${clientId}/images`, async (route) => {
        const req = route.request();
        if (req.method() === "POST" && req.headers()["next-action"] && delivered === 0) {
          delivered += 1;
          await route.fetch();
          await route.abort("internetdisconnected");
          return;
        }
        await route.fallback();
      });

      await page.getByRole("button", { name: "Attach image" }).click();
      await expect(page.getByText("✗ Upload failed. Please try again.")).toBeVisible({ timeout: 120_000 });
      expect(delivered).toBe(1);
      await expect.poll(() => storedForSession(previousSessionId), { timeout: T }).toBe(1);
      await shot(page, `${device.name}-3-response-lost`);

      await page.getByRole("button", { name: "Retry failed upload" }).click();
      await expect(page.getByText("✓ Uploaded")).toBeVisible({ timeout: 120_000 });
      expect(await storedForSession(previousSessionId)).toBe(1);
      const objects = await sql<{ n: number }>(
        `select count(*)::int as n from storage.objects o
           join public.treatment_images i on o.name = i.storage_path
          where i.session_id = $1`,
        [previousSessionId],
      );
      expect(objects[0].n).toBe(1);
      await expect(page.locator("main img")).toHaveCount(1, { timeout: T });
      await shot(page, `${device.name}-4-retried-once`);
    });
  });
}
