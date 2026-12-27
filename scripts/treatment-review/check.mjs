import { chromium, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (!request.url().startsWith("file:")) errors.push("Unexpected external request");
    });
    await page.goto(pathToFileURL(process.argv[2]).href);
    const click = name => page.getByRole("button", { name, exact: true }).click({ timeout: 2500 });
    const checkWidth = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await click("Intelligence");
    await click("Changes only");
    await expect(page.getByText("4 → 3")).toBeVisible();
    await checkWidth();
    await click("Capture");
    await click("Confirm transcription");
    await expect(page.getByRole("status")).toContainText("Reviewed locally");
    const input = page.getByRole("textbox");
    await input.fill((await input.inputValue()).replace("32%", "132%"));
    await expect(page.getByRole("button", { name: "Confirm transcription" })).toBeDisabled();
    await expect(page.getByRole("status")).toContainText("Resolve");
    await checkWidth();
    await click("Claims");
    await expect(page.getByText("Authorization")).toBeVisible();
    await click("Denial example");
    await expect(page.getByRole("heading", { name: "Review denial" })).toBeVisible();
    await checkWidth();
    await click("Metrics");
    await expect(page.getByText("USD $148")).toBeVisible();
    await checkWidth();
    expect(errors).toEqual([]);
    await page.close();
    console.log("Passed at", width);
  }
} finally {
  await browser.close();
}
