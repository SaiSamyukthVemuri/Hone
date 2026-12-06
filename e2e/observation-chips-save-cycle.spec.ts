import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDraftSessionWithLegacyChipEntry,
  getEntryObservationChips,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const A = "Coarse hair";
const B = "Slight swelling (edema)";
const C = "Lots of anagen";
const D = "Redness (erythema)";
const B_LEGACY = "Slight edema";
const MOBILE = { width: 390, height: 844 };
const T = 20_000;

function chip(scope: Page | Locator, label: string): Locator {
  return scope.getByTestId(`obs-chip-${label}`);
}

function sortedKey(values: string[]): string {
  return [...values].sort().join("|");
}

async function pollStoredChips(
  sessionId: string,
  which: "first" | "last",
  expected: string[],
): Promise<void> {
  await expect
    .poll(async () => sortedKey(await getEntryObservationChips(sessionId, which)), {
      timeout: T,
    })
    .toBe(sortedKey(expected));
  const stored = await getEntryObservationChips(sessionId, which);
  expect(new Set(stored).size).toBe(stored.length);
}

test("block-setup-form EDIT: legacy chips preload SELECTED; add + remove persist across reloads (mobile)", async ({
  page,
}) => {
  await page.setViewportSize(MOBILE);
  const seed = await seedE2eStudio();
  const { clientId, sessionId, blockId } =
    await seedE2eDraftSessionWithLegacyChipEntry(
      seed,
      `${A}, ${B_LEGACY}, tender near jaw, ${C}`,
    );
  await loginAsOwner(page, seed);

  const openEditor = async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    await page.getByTestId(`edit-area-${blockId}`).click();
    await expect(chip(page, A)).toBeVisible({ timeout: T });
  };
  const save = async () => {
    await page.getByTestId("save-treatment-area").click();
    await expect(page.getByTestId(`edit-area-${blockId}`)).toBeVisible({ timeout: T });
  };

  await test.step("open editor → the 3 legacy chips preload as SELECTED; free text preserved", async () => {
    await openEditor();
    for (const c of [A, B, C]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
    await expect(
      page.getByPlaceholder("Add any details not covered by the findings above"),
    ).toHaveValue(/tender near jaw/);
    await expect(page.getByTestId("selected-observations")).toContainText(B);
  });

  await test.step("save (migrates comments→observation_chips) → DB holds exactly A,B,C", async () => {
    await save();
    await pollStoredChips(sessionId, "first", [A, B, C]);
  });

  await test.step("reload → reopen → all three still selected (now from the structured column)", async () => {
    await openEditor();
    for (const c of [A, B, C]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
  });

  await test.step("add a 4th chip → save → DB holds all four", async () => {
    await chip(page, D).click();
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "true");
    await save();
    await pollStoredChips(sessionId, "first", [A, B, C, D]);
  });

  await test.step("reload → reopen → all four selected", async () => {
    await openEditor();
    for (const c of [A, B, C, D]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
  });

  await test.step("deselect one → save → only that one is removed; others remain, no dupes", async () => {
    await chip(page, D).click();
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "false");
    await save();
    await pollStoredChips(sessionId, "first", [A, B, C]);
  });

  await test.step("reload again → final state is exactly A,B,C selected; D not", async () => {
    await openEditor();
    for (const c of [A, B, C]) {
      await expect(chip(page, c)).toHaveAttribute("aria-pressed", "true", { timeout: T });
    }
    await expect(chip(page, D)).toHaveAttribute("aria-pressed", "false");
  });
});

test("SimplifiedEntryForm CREATE: select 3 → persist (no dupes); reload shows pills; deselect honored (mobile)", async ({
  page,
}) => {
  await page.setViewportSize(MOBILE);
  const seed = await seedE2eStudio();
  const { clientId, sessionId, blockId } =
    await seedE2eDraftSessionWithLegacyChipEntry(seed, "existing note");
  await loginAsOwner(page, seed);

  const openAddPass = async () => {
    await page.getByTestId(`add-pass-${blockId}`).click();
    return page.getByTestId("add-pass-form");
  };

  await test.step("add a pass with 3 chips → exactly those three persist (no dupes)", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    const form = await openAddPass();
    await form.getByRole("button", { name: "Chin", exact: true }).first().click();
    for (const c of [A, B, C]) {
      await chip(form, c).click();
      await expect(chip(form, c)).toHaveAttribute("aria-pressed", "true");
    }
    for (const c of [A, B, C]) {
      await expect(form.getByTestId("selected-observations")).toContainText(c);
    }
    await form.getByTestId("add-pass-submit").click();
    await pollStoredChips(sessionId, "last", [A, B, C]);
  });

  await test.step("reload → the created pass renders its three observation pills", async () => {
    await page.goto(`/clients/${clientId}/sessions/${sessionId}`);
    for (const c of [A, B, C]) {
      await expect(page.getByText(c, { exact: true }).first()).toBeVisible({ timeout: T });
    }
  });

  await test.step("second pass: select A, deselect A, select B → only B persists (deselection + no dupes)", async () => {
    const form = await openAddPass();
    await form.getByRole("button", { name: "Chin", exact: true }).first().click();
    await chip(form, A).click();
    await chip(form, A).click();
    await expect(chip(form, A)).toHaveAttribute("aria-pressed", "false");
    await chip(form, B).click();
    await form.getByTestId("add-pass-submit").click();
    await pollStoredChips(sessionId, "last", [B]);
  });
});
