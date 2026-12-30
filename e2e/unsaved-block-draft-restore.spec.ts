import { test, expect, type Page } from "@playwright/test";
import type { StoredBlockDraft } from "@/lib/sessions/block-draft-store";
import { getSessionBlockCount, getSessionBlocksWithFacts, seedE2eDraftElectrolysisSession, seedE2eMember, seedE2eStudio } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

const T = 20_000;
const NOTE = "Synthetic unsaved note: start lower next time";
const kept = (page: Page) => page.getByTestId("kept-block-draft");
const notes = (page: Page) => page.getByTestId("additional-notes");
const storedText = (page: Page) => page.evaluate(() => JSON.stringify({ ...window.sessionStorage }));

test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

test("unsaved settings-block text is offered after a reload, restored without saving, and never reaches the next practitioner on the same tab", async ({ page }) => {
  test.setTimeout(180_000);
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed);
  const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
  const url = `/clients/${clientId}/sessions/${sessionId}`;
  await loginAsOwner(page, seed);

  await test.step("the text comes back only when asked for, and nothing is saved by restoring it", async () => {
    await page.goto(url);
    await notes(page).fill(NOTE);
    await expect.poll(() => storedText(page), { timeout: T }).toContain(NOTE);
    await page.reload();
    await expect(kept(page)).toHaveAttribute("data-restorable", "true", { timeout: T });
    await expect(notes(page)).toHaveValue("");
    for (const id of ["kept-block-draft-restore", "kept-block-draft-discard"]) {
      expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId("kept-block-draft-restore").click();
    await expect(notes(page)).toHaveValue(NOTE);
    await expect(kept(page)).toHaveCount(0);
    expect(await getSessionBlockCount(sessionId)).toBe(0);
    expect(page.url()).not.toContain("Synthetic");
  });

  await test.step("a different practitioner signing in on this tab gets neither the offer nor the text", async () => {
    await page.context().clearCookies();
    await loginByMagicLink(page, member.email);
    await expect.poll(() => storedText(page), { timeout: T }).not.toContain(NOTE);
    await page.goto(url);
    await expect(notes(page)).toBeVisible({ timeout: T });
    await expect(notes(page)).toHaveValue("");
    await expect(kept(page)).toHaveCount(0);
  });

  await test.step("saving clears the kept text", async () => {
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await notes(page).fill(NOTE);
    await page.getByTestId("save-treatment-area").click();
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    expect(await getSessionBlockCount(sessionId)).toBe(1);
    expect(await storedText(page)).not.toContain(NOTE);
    await page.reload();
    await expect(page.getByTestId("add-settings-block-cta")).toBeVisible({ timeout: T });
    await expect(kept(page)).toHaveCount(0);
  });
});

// In one owner tab an older reader can see a draft from a different
// editor version. Keep the actual tab key, fields and version list. Only
// reproduce the writer's format tag, never an identity or a chart revision.
const visitDraft = (page: Page, sessionId: string, format?: "legacy" | "literal") =>
  page.evaluate(({ sessionId, format }) => {
    const key = Object.keys(window.sessionStorage).find((key) =>
      key.startsWith("hone:block-draft:") && key.endsWith(`|${sessionId}|new`));
    if (!key) return null;
    const draft = JSON.parse(window.sessionStorage.getItem(key)!) as StoredBlockDraft;
    if (format) {
      if (format === "literal") draft.noteFormat = format;
      else delete draft.noteFormat;
      window.sessionStorage.setItem(key, JSON.stringify(draft));
    }
    return { text: draft.fields.comments, machineKind: draft.machineKind, noteFormat: draft.noteFormat };
  }, { sessionId, format });

for (const example of [
  { width: 390, height: 844, format: "legacy", text: "001" },
  { width: 820, height: 1180, format: "literal", text: "1" },
] as const) {
  test(`a competing save cannot erase the ${example.format} note on reload at ${example.width}px`, async ({ page }) => {
    test.setTimeout(180_000);
    const seed = await seedE2eStudio();
    const { clientId, sessionId } = await seedE2eDraftElectrolysisSession(seed);
    const url = `/clients/${clientId}/sessions/${sessionId}`;
    await page.setViewportSize({ width: example.width, height: example.height });
    await loginAsOwner(page, seed);
    await page.goto(url);

    const other = await page.context().newPage();
    try {
      await other.goto(url);
      await other.getByRole("button", { name: "Chin", exact: true }).click();
      await notes(other).fill("1");
      await expect.poll(() => visitDraft(other, sessionId), { timeout: T }).toMatchObject({ text: "1" });

      await page.getByRole("button", { name: "Chin", exact: true }).click();
      await notes(page).fill(example.text);
      await expect.poll(() => visitDraft(page, sessionId), { timeout: T }).toMatchObject({ text: example.text });
      await page.reload();
      await expect(kept(page)).toHaveAttribute("data-restorable", "true", { timeout: T });
      await expect(notes(page)).toHaveValue("");
      await page.getByTestId("kept-block-draft-restore").click();
      await expect(notes(page)).toHaveValue(example.text);
      await expect(kept(page)).toHaveCount(0);
      expect(await getSessionBlockCount(sessionId)).toBe(0);
      // The seeded studio's machine setup rewrites the restored draft, dropping a newer writer's tag.
      await expect.poll(() => visitDraft(page, sessionId), { timeout: T }).toMatchObject({
        text: example.text,
        machineKind: "legacy",
      });
      expect(await visitDraft(page, sessionId, example.format)).toMatchObject({ text: example.text });

      await other.getByTestId("save-treatment-area").click();
      await expect(other.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    } finally {
      await other.close();
    }

    const saved = await getSessionBlocksWithFacts(sessionId);
    expect(saved).toMatchObject([{ comments: "1" }]);
    expect(await visitDraft(page, sessionId)).toMatchObject({
      text: example.text,
      noteFormat: example.format === "literal" ? "literal" : undefined,
    });
    await page.reload();
    await expect(kept(page)).toHaveAttribute("data-restorable", "false", { timeout: T });
    await expect(page.getByTestId("kept-block-draft-restore")).toHaveCount(0);
    await expect(page.getByTestId("kept-block-draft-text").getByText(example.text, { exact: true })).toBeVisible();
    expect(await visitDraft(page, sessionId)).toMatchObject({ text: example.text });
    expect(await getSessionBlocksWithFacts(sessionId)).toEqual(saved);

    if (example.format === "legacy") {
      await page.getByTestId("kept-block-draft-discard").click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Discard", exact: true }).click();
      await expect(kept(page)).toHaveCount(0);
      await page.reload();
      await expect(page.getByTestId("add-settings-block-cta")).toBeVisible({ timeout: T });
      await expect(kept(page)).toHaveCount(0);
    } else {
      await page.goto("/dashboard");
      await page.getByRole("button", { name: /^Open (account|navigation) menu$/ }).first().click();
      expect(await visitDraft(page, sessionId)).toMatchObject({ text: example.text });
      await page.getByRole("button", { name: "Sign out" }).first().click();
      await page.waitForURL(/\/login/, { timeout: T });
    }
    expect(await visitDraft(page, sessionId)).toBeNull();
    expect(await getSessionBlocksWithFacts(sessionId)).toEqual(saved);
  });
}
