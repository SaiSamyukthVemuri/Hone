import { expect, test, type CDPSession, type Page } from "@playwright/test";

// A section that grew while it opened moved what stood below it. A finger that came down on one control was lifted from another, so the
// press was lost or landed on the wrong button. The page here is made up, the stylesheet is the one the app serves.
const AFTER_OPENING = [30, 60, 120];
const HELD = 80;
const TARGETS = ["the inner line", "the button inside", "the button below"];
const line = (text: string) => `<p style="margin:0 0 8px;line-height:20px">${text}</p>`;
const MARKUP = `<main style="padding:24px"><details id="section"><summary style="min-height:44px;padding:12px">Section</summary><div style="padding:0 12px 12px">
${line("One").repeat(3)}<details><summary data-name="the inner line" style="min-height:44px;padding:12px">Inner</summary>${line("Two")}</details>
<button data-name="the button inside" style="min-height:44px;padding:0 16px">Inside</button>${line("Three").repeat(6)}</div></details>
<button data-name="the button below" style="min-height:44px;padding:0 16px;margin-top:12px">Below</button></main>`;

test.use({ hasTouch: true });

async function servedStyles(page: Page): Promise<string> {
  const html = await (await page.request.get("/login")).text();
  const files = [...new Set([...html.matchAll(/href="(\/_next\/static\/css\/[^"]+\.css[^"]*)"/g)].map((m) => m[1]!))];
  const css = (await Promise.all(files.map(async (f) => (await page.request.get(f)).text()))).join("\n");
  expect(css, "the shared motion rules for sections are in the served stylesheet").toContain("::details-content");
  return css;
}

async function press(page: Page, cdp: CDPSession, input: "mouse" | "touch", selector: string): Promise<void> {
  const at = await page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 };
  });
  if (input === "mouse") {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
  } else await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await page.waitForTimeout(HELD);
  if (input === "mouse") await page.mouse.up();
  else await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

for (const width of [1280, 390]) {
  for (const input of ["mouse", "touch"] as const) {
    test(`a press right after a section opens reaches its control (${width}, ${input})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const css = await servedStyles(page);
      const cdp = await page.context().newCDPSession(page);
      const reached: string[] = [];
      for (const target of TARGETS) {
        for (const delay of AFTER_OPENING) {
          await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>${css}</style>${MARKUP}`);
          await press(page, cdp, input, "#section > summary");
          await page.locator("#section[open]").waitFor({ state: "attached" });
          await page.evaluate(() => {
            addEventListener("click", (e) => { document.title = (e.target as Element).closest<HTMLElement>("[data-name]")?.dataset.name ?? "nothing"; }, true);
          });
          await page.waitForTimeout(delay);
          await press(page, cdp, input, `[data-name="${target}"]`);
          await expect(page).toHaveTitle(/./);
          reached.push(`${delay} ms, ${target}: ${await page.title()}`);
        }
      }
      expect(reached).toEqual(TARGETS.flatMap((t) => AFTER_OPENING.map((d) => `${d} ms, ${t}: ${t}`)));
    });
  }
}
