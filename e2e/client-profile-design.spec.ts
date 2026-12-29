import { expect, test } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { seedClientPersonalNotes, seedE2eClientWithPreviousAreas, seedE2eMember, seedE2eStudio, seedPinnedNote } from "./helpers/seed";

// HON-69 profile design correction: the shared layout (stats above the tabs on every tab, one tab row), the Overview actions, and the role rules
// (only the owner sees Billing; private warnings start collapsed, apart from clinical cautions). Synthetic studio, client and notes only.
const T = 20_000;
const TABS = ["Overview", "Sessions", "Photos", "Health & Forms", "Messages", "Notes"];

test.describe("client profile design", () => {
  test("owner: stats sit above the tab row on every tab, pinned notes add in place, private warnings start collapsed", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClientWithPreviousAreas(seed);
    await seedPinnedNote(seed.studioId, clientId, `Synthetic pinned ${seed.runId}`);
    await seedClientPersonalNotes(clientId, `Synthetic personal ${seed.runId}`);
    await loginAsOwner(page, seed);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/clients/${clientId}`);
    const stats = page.getByTestId("profile-visit-stats");
    // The reference's 1200px profile column with 32px gutters: 1136px of content, starting at x=152 on a 1440 screen.
    const statsBox = await stats.boundingBox();
    expect(Math.round(statsBox!.width)).toBe(1136);
    expect(Math.round(statsBox!.x)).toBe(152);
    const row = page.getByTestId("profile-tab-row");
    await expect(stats).toBeVisible({ timeout: T });
    for (const label of [...TABS, "Billing"]) {
      await row.getByRole("tab", { name: label, exact: true }).click();
      await expect(row.getByRole("tab", { name: label, exact: true })).toHaveAttribute("aria-selected", "true", { timeout: T });
      await expect(stats).toBeVisible();
      const [s, r] = [await stats.boundingBox(), await row.boundingBox()];
      expect(s!.y + s!.height, `${label}: stats above the tabs`).toBeLessThanOrEqual(r!.y + 1);
    }

    // The tab row stays pinned under the app header while a long profile scrolls (Codex P2 on #2242: a wrapper had broken the sticky).
    await page.setViewportSize({ width: 1440, height: 600 });
    await row.getByRole("tab", { name: "Notes", exact: true }).click();
    await expect(row.getByRole("tab", { name: "Notes", exact: true })).toHaveAttribute("aria-selected", "true", { timeout: T });
    const pinnedTop = await row.evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
    const after = await row.evaluate((el) => el.getBoundingClientRect().top);
    expect(after, "the tab row is still on screen after scrolling").toBeGreaterThanOrEqual(0);
    expect(after, "the tab row sits just under the app header").toBeLessThan(Math.min(pinnedTop, 120));
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(`/clients/${clientId}`);
    const pinned = page.getByTestId("pinned-notes-card");
    await expect(pinned).toContainText(`Synthetic pinned ${seed.runId}`, { timeout: T });
    await expect(pinned.getByRole("textbox")).toHaveCount(0);
    await pinned.getByRole("button", { name: /Add note/ }).click();
    await pinned.getByRole("textbox").fill(`Synthetic added ${seed.runId}`);
    await pinned.getByRole("button", { name: "Add", exact: true }).click();
    await expect(pinned).toContainText(`Synthetic added ${seed.runId}`, { timeout: T });
    await expect(page.getByText("Remember for today").first()).toBeVisible();
    await expect(page.getByTestId("profile-last-charted-treatment-detail")).toBeVisible();
    await expect(page.getByTestId("last-visit-fields").first()).toContainText("Probe");
    await expect(page.getByRole("link", { name: /Open treatment record/ })).toBeVisible();
    await expect(page.getByTestId("intelligence-area").first()).not.toHaveAttribute("open", "");
    await expect(stats.getByRole("heading")).toHaveCount(3);
    await expect(stats).not.toContainText("Last charted treatment");
    const header = page.getByTestId("client-profile-header");
    await expect(header.getByRole("button", { name: "Book appointment" })).toHaveCount(0);
    await expect(header.getByText(/Log session is for walk-ins/)).toHaveClass(/sr-only/);
    await expect(page.getByTestId("profile-treatment-intelligence")).toBeVisible();
    await expect(page.getByText("Name on file")).toHaveCount(0);

    await page.goto(`/clients/${clientId}?tab=notes`);
    const warnings = page.getByTestId("private-warnings");
    await expect(warnings).toBeVisible({ timeout: T });
    await expect(warnings).not.toHaveAttribute("open", "");
    await expect(page.getByText(`Synthetic personal ${seed.runId}`)).toBeVisible();

    // Notes reads like the reference: text first, editors behind Edit; the header opens a consultation note.
    await expect(page.locator('textarea[name="personal_notes"]')).toHaveCount(0);
    await page.getByRole("button", { name: "Edit personal notes" }).click();
    await expect(page.locator('textarea[name="personal_notes"]')).toHaveValue(`Synthetic personal ${seed.runId}`);
    await expect(page.getByTestId("budget-summary")).toContainText("Not recorded");
    await expect(page.locator("#client-budget-notes")).toHaveCount(0);
    await page.getByRole("button", { name: "Edit budget" }).click();
    await expect(page.locator("#client-budget-notes")).toBeVisible();
    // Cancel puts back the saved budget (Codex P2 on #2242).
    await page.getByRole("button", { name: "Somewhat limited", exact: true }).click();
    await page.locator("#client-budget-notes").fill(`Synthetic unsaved ${seed.runId}`);
    await page.locator('form[aria-labelledby="client-budget-heading"]').getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByTestId("budget-summary")).toContainText("Not recorded");
    await expect(page.getByTestId("budget-summary")).not.toContainText(`Synthetic unsaved ${seed.runId}`);
    await expect(page.getByTestId("private-warnings-lock")).toBeVisible();
    await expect(page.getByTestId("notes-skin-hair")).toContainText("Fitzpatrick · confirmed");
    await expect(page.getByRole("button", { name: "Create plan", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "+ Add consultation note" }).click();
    await expect(page.locator("#clinical-notes-consultation textarea[name=body]")).toBeVisible({ timeout: T });
    await expect(page.getByTestId("profile-notes-footer").getByRole("link", { name: "Print / export" })).toBeVisible();

    await page.goto("/clients");
    await expect(page.getByTestId("directory-count-active")).toHaveText(/^\d+$/, { timeout: T });
    await expect(page.getByTestId("directory-count-archived")).toHaveText(/^\d+$/);
    await expect(page.getByTestId("directory-filter-icon")).toHaveCount(2);
  });

  test("a practitioner sees no Billing tab, and a Billing address shows them Overview", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClientWithPreviousAreas(seed);
    const member = await seedE2eMember(seed);
    await loginByMagicLink(page, member.email);
    await page.goto(`/clients/${clientId}?tab=billing`);
    const row = page.getByTestId("profile-tab-row");
    await expect(row).toBeVisible({ timeout: T });
    await expect(row.getByRole("tab", { name: "Billing", exact: true })).toHaveCount(0);
    await expect(row.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("link", { name: /View statement/ })).toHaveCount(0);
  });

  test.describe("phone tab row at 390", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
    test("the active tab scrolls into view, every tab is reachable by touch and keyboard, and the page never scrolls sideways", async ({ page }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eClientWithPreviousAreas(seed);
      await loginAsOwner(page, seed);
      const row = page.getByRole("tablist", { name: "Client profile sections" });
      const tabs = row.getByRole("tab");
      const fullyInRow = async (name: string) => {
        const [r, t] = [await row.boundingBox(), await row.getByRole("tab", { name, exact: true }).boundingBox()];
        return t!.x >= r!.x - 1 && t!.x + t!.width <= r!.x + r!.width + 1;
      };
      const noSideways = async (label: string) =>
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBeLessThanOrEqual(0);

      // Loaded on the last tab: it is selected and scrolled into view.
      await page.goto(`/clients/${clientId}?tab=billing`);
      await expect(row.getByRole("tab", { name: "Billing", exact: true })).toHaveAttribute("aria-selected", "true", { timeout: T });
      await expect.poll(() => fullyInRow("Billing")).toBe(true);
      await expect(tabs).toHaveCount(7);
      await noSideways("billing at 390");

      // Touch: every tab opens by tap, and the newly active tab is in view.
      for (const name of [...TABS, "Billing"]) {
        const tab = row.getByRole("tab", { name, exact: true });
        await tab.scrollIntoViewIfNeeded();
        await tab.tap();
        await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: T });
        await expect.poll(() => fullyInRow(name)).toBe(true);
        await expect(row.locator('[aria-selected="true"]')).toHaveCount(1);
        await noSideways(`${name} at 390`);
      }

      // Keyboard: arrow keys walk every tab from Overview to Billing, Enter opens it, and Tab reaches every tab in order.
      await page.goto(`/clients/${clientId}`);
      await row.getByRole("tab", { name: "Overview", exact: true }).focus();
      for (const name of TABS.slice(1).concat("Billing")) {
        await page.keyboard.press("ArrowRight");
        await expect(row.getByRole("tab", { name, exact: true })).toBeFocused();
      }
      await page.keyboard.press("Enter");
      await expect(row.getByRole("tab", { name: "Billing", exact: true })).toHaveAttribute("aria-selected", "true", { timeout: T });
      await expect.poll(() => fullyInRow("Billing")).toBe(true);
      await page.keyboard.press("Home");
      await expect(row.getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
      for (const name of TABS.slice(1).concat("Billing")) {
        await page.keyboard.press("Tab");
        await expect(row.getByRole("tab", { name, exact: true })).toBeFocused();
      }
      await noSideways("after keyboard walk");
    });
  });
});
