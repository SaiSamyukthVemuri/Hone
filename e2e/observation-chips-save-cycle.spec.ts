import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftSessionWithObservations,
  getSessionObservations,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const A = "Coarse hair";
// Canonical chip labels after the vocabulary cleanup (paired plain + medical
// term). The chip toggles + stored values use these canonical labels.
const B = "Slight swelling (edema)";
const C = "Lots of anagen";
const D = "Redness (erythema)";
// The LEGACY stored spelling of B (a pre-cleanup row). Seeded into `comments`
// to verify that the note keeps the original spelling.
const B_LEGACY = "Slight edema";
const MOBILE = { width: 390, height: 844 };
const T = 20_000;

// A chip toggle carries a stable testid regardless of its selected/"+ " label.
function chip(scope: Page | Locator, label: string): Locator {
  return scope.getByTestId(`obs-chip-${label}`);
}

async function showAdditionalFindings(scope: Page | Locator) {
  const summary = scope.getByText("More observations", { exact: true });
  await expect(summary).toBeVisible({ timeout: T });
  if (!(await chip(scope, B).isVisible())) await summary.click();
}

async function storedObservations(sessionId: string) {
  const rows = await getSessionObservations(sessionId);
  return rows.map(({ id, comments, observation_chips }) => ({
    id, comments, chips: [...observation_chips].sort(),
  }));
}

test("editing minutes, notes and findings independently survives mobile reloads", async ({
  page,
}) => {
  await page.setViewportSize(MOBILE);
  const seed = await seedE2eStudio();
  const original = `${A}, ${B_LEGACY}, tender near jaw, ${C}`;
  const revised = `  No ${D}.\n${original}  `;
  const { clientId, sessionId, blockId, entryId } =
    await seedE2eDraftSessionWithObservations(seed, original);
  await loginAsOwner(page, seed);

  const minutes = page.getByLabel("Minutes performed (optional)");
  const note = page.getByTestId("additional-notes");
  const openEditor = async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(`edit-area-${blockId}`).click();
    // The chip toggles only render once the editor has mounted.
    await expect(chip(page, A)).toBeVisible({ timeout: T });
  };
  const save = async () => {
    await page.getByTestId("save-treatment-area").click();
    await expect(page.getByTestId("save-treatment-area")).toHaveCount(0, { timeout: T });
    await expect(page.getByTestId(`edit-area-${blockId}`)).toBeVisible({ timeout: T });
  };

  const checkSaved = async (comments: string, chips: string[]) => {
    await expect.poll(() => storedObservations(sessionId), { timeout: T })
      .toEqual([{ id: entryId, comments, chips: [...chips].sort() }]);
  };

  const checkNote = async (text: string) => {
    await expect(note).toHaveValue(text);
    for (const c of [A, B, C, D]) await expect(chip(page, c)).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("selected-observations")).not.toContainText(B);
  };

  await test.step("saving an unchanged note creates no findings", async () => {
    await openEditor();
    await checkNote(original);
    await save();
    await checkSaved(original, []);
  });

  await test.step("changing only minutes leaves the original note intact", async () => {
    await openEditor();
    await checkNote(original);
    await minutes.fill("15");
    await save();
    await checkSaved(original, []);
  });

  await test.step("editing only the note creates no findings", async () => {
    await openEditor();
    await expect(minutes).toHaveValue("15");
    await checkNote(original);
    await note.fill(revised);
    await save();
    await checkSaved(revised, []);
  });

  await test.step("after reload explicitly select four findings and verify all four", async () => {
    await openEditor();
    await expect(minutes).toHaveValue("15");
    await checkNote(revised);
    await showAdditionalFindings(page);
    for (const c of [A, B, C]) await chip(page, c).click();
    await expect(page.getByTestId("selected-observations")).toContainText(B);
    await chip(page, D).click();
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "true");
    await save();
    await checkSaved(revised, [A, B, C, D]);
  });

  await test.step("reload → reopen → all four selected", async () => {
    await openEditor();
    await expect(note).toHaveValue(revised);
    for (const c of [A, B, C, D]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
  });

  await test.step("deselect one → save → only that one is removed; others remain, no dupes", async () => {
    await chip(page, D).click(); // D is selected → this deselects it
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "false");
    await save();
    await checkSaved(revised, [A, B, C]);
  });

  await test.step("reload again → final state is exactly A,B,C selected; D not", async () => {
    await openEditor();
    await expect(note).toHaveValue(revised);
    await expect(minutes).toHaveValue("15");
    for (const c of [A, B, C]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "false");
  });
  await test.step("changing grades and adding a custom finding keeps the existing note and older selections", async () => {
    await chip(page, "Mild redness").click();
    await chip(page, "Intense redness").click();
    const custom = page.getByRole("textbox", { name: "Custom finding", exact: true });
    await custom.fill("Dry skin");
    await custom.press("Enter");
    await expect(page.getByTestId("custom-finding")).toHaveText("Dry skin");
    await save();
    await checkSaved(revised, [A, B, C, "Intense redness", "Custom: Dry skin"]);
    await openEditor();
    await expect(note).toHaveValue(revised);
    await expect(chip(page, "Intense redness")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("custom-finding").click();
    await save();
    await checkSaved(revised, [A, B, C, "Intense redness"]);
  });
});

test("SimplifiedEntryForm CREATE: select 3 → persist (no dupes); reload shows pills; deselect honored (mobile)", async ({
  page,
}) => {
  await page.setViewportSize(MOBILE);
  const seed = await seedE2eStudio();
  // The seeded block already exists; SimplifiedEntryForm is the "Add pass"
  // surface inside it. The seed's first entry has no chips (plain note).
  const { clientId, sessionId, blockId, entryId } =
    await seedE2eDraftSessionWithObservations(seed, "existing note");
  await loginAsOwner(page, seed);

  const checkPasses = async (...passes: string[][]) => {
    await expect.poll(() => storedObservations(sessionId), { timeout: T }).toEqual([
      { id: entryId, comments: "existing note", chips: [] },
      ...passes.map((chips) => expect.objectContaining({ chips: [...chips].sort() })),
    ]);
  };
  const openAddPass = async () => {
    await page.getByTestId(`add-pass-${blockId}`).click();
    const form = page.getByTestId("add-pass-form");
    await showAdditionalFindings(form);
    return form;
  };

  await test.step("add a pass with 3 chips → exactly those three persist (no dupes)", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    const form = await openAddPass();
    await expect(form.locator("[data-pass-area]"), "the pass takes the area of its treatment").toContainText("Chin");
    for (const c of [A, B, C]) {
      await chip(form, c).click();
      await expect(chip(form, c)).toHaveAttribute("aria-pressed", "true");
    }
    // Chip confidence: the selected-observations summary reflects all three
    // immediately, so the practitioner sees exactly what will be saved.
    for (const c of [A, B, C]) {
      await expect(form.getByTestId("selected-observations")).toContainText(c);
    }
    await form.getByTestId("add-pass-submit").click();
    await expect(form).toHaveCount(0, { timeout: T });
    await checkPasses([A, B, C]);
  });

  await test.step("reload → the created pass renders its three observation pills", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    // A hidden picker can have the same text. Require the exact saved pass.
    const saved = page.getByTestId(`area-section-${blockId}`).getByRole("listitem")
      .filter({ has: page.getByText("Pass 2", { exact: true }) });
    await expect(saved).toHaveCount(1, { timeout: T });
    for (const c of [A, B, C]) {
      await expect(saved.getByText(c, { exact: true })).toBeVisible({ timeout: T });
    }
    await checkPasses([A, B, C]);
  });

  await test.step("second pass: select A, deselect A, select B → only B persists (deselection + no dupes)", async () => {
    const form = await openAddPass();
    await chip(form, A).click(); // select A
    await chip(form, A).click(); // deselect A
    await expect(chip(form, A)).toHaveAttribute("aria-pressed", "false");
    await chip(form, B).click(); // select B
    await form.getByTestId("add-pass-submit").click();
    await expect(form).toHaveCount(0, { timeout: T });
    await checkPasses([A, B, C], [B]);
  });

  await test.step("a saved additional pass can lose just its custom chip after reload", async () => {
    const form = await openAddPass();
    const literal = "No swelling.\nCoarse hair, Slight edema, example";
    const custom = "Synthetic example";
    await chip(form, A).click();
    await form.getByTestId("additional-notes").fill(literal);
    await form.getByRole("textbox", { name: "Custom finding", exact: true }).fill(custom);
    await form.getByRole("button", { name: "+ Add", exact: true }).click();
    await expect(form.getByTestId("custom-finding")).toHaveText(custom);
    await form.getByTestId("add-pass-submit").click();
    await expect(form).toHaveCount(0, { timeout: T });
    await checkPasses([A, B, C], [B], [A, "Custom: " + custom]);
    const before = await storedObservations(sessionId);
    expect(before[3]?.comments).toBe(literal);
    await page.reload();
    const remove = page.getByRole("button", { name: "Remove Custom: Synthetic example from pass 4", exact: true });
    const dialog = page.getByRole("alertdialog", { name: "Remove this finding from pass 4?" });
    await remove.click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(await storedObservations(sessionId)).toEqual(before);
    await remove.click();
    await dialog.getByRole("button", { name: "Save removal" }).click();
    const expected = [...before.slice(0, 3), { ...before[3], chips: [A] }];
    await expect.poll(() => storedObservations(sessionId), { timeout: T }).toEqual(expected);
    await expect(remove).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(literal, { exact: true })).toBeVisible({ timeout: T });
    await expect(remove).toHaveCount(0);
    expect(await storedObservations(sessionId)).toEqual(expected);
  });
});
