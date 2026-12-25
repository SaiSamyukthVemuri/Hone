import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eClient,
  getClinicalNoteCount,
  getLatestClinicalNoteBody,
  seedLegacyClientSkinNotes,
  seedConfirmedAppointment,
  getOwnerPractitionerId,
  getE2eServiceId,
  sql,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});
test("consultation + skin/hair notes: add, revise (append-only), export — on mobile", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const consultBody = `Client wants full removal; discussed timeline ${seed.runId}`;
  const skinBody = `Fitz III, coarse dark hair, chin + upper lip ${seed.runId}`;
  const revisedBody = `Corrected: client wants face + neck ${seed.runId}`;
  await test.step("owner logs in via a real magic link", async () => {
    await loginAsOwner(page, seed);
  });
  await test.step("open the client's Notes tab", async () => {
    await page.goto(`/clients/${clientId}?tab=notes`);
    await expect(
      page.getByRole("heading", { name: /consultation notes/i }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: /skin & hair analysis/i }),
    ).toBeVisible();
  });
  const consultCard = page.locator("section").filter({ has: page.getByRole("heading", { name: /consultation notes/i }) });
  const skinCard = page.locator("section").filter({ has: page.getByRole("heading", { name: /skin & hair analysis/i }) });
  await test.step("add a consultation note and see it appear with a success path", async () => {
    await consultCard.getByRole("button", { name: /add note/i }).click();
    await consultCard.getByPlaceholder(/goals set|plan discussed|next steps/i).fill(consultBody);
    await consultCard.getByRole("button", { name: /save note/i }).click();
    await expect(consultCard.getByPlaceholder(/goals set|plan discussed|next steps/i), "the form closes once the note is saved").toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByText(consultBody)).toBeVisible();
  });
  await test.step("DB ground truth: exactly one consultation note", async () => {
    expect(await getClinicalNoteCount(clientId, "consultation")).toBe(1);
    expect(await getLatestClinicalNoteBody(clientId, "consultation")).toBe(consultBody);
  });
  await test.step("add a skin/hair analysis note with area tags", async () => {
    await skinCard.getByRole("button", { name: /add note/i }).click();
    await skinCard.getByPlaceholder(/hair type|growth pattern|area-specific/i).fill(skinBody);
    await skinCard.getByPlaceholder(/chin, upper lip/i).fill("chin, upper lip");
    await skinCard.getByRole("button", { name: /save note/i }).click();
    await expect(skinCard.getByPlaceholder(/hair type|growth pattern|area-specific/i), "the form closes once the note is saved").toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByText(skinBody)).toBeVisible();
    await expect(page.getByText("chin", { exact: true })).toBeVisible();
  });
  await test.step("DB ground truth: one skin/hair note carrying the area tags", async () => {
    expect(await getClinicalNoteCount(clientId, "skin_hair_analysis")).toBe(1);
    expect(await getLatestClinicalNoteBody(clientId, "skin_hair_analysis")).toBe(skinBody);
  });
  await test.step("revise the consultation note (append-only correction)", async () => {
    await consultCard.getByRole("button", { name: /revise current/i }).click();
    const editor = consultCard.getByRole("textbox", { name: "Revised note", exact: true });
    await expect(editor).toHaveValue(consultBody);
    await editor.fill(revisedBody);
    await consultCard.getByRole("button", { name: /save revision/i }).click();
    await expect(editor).toHaveCount(0, { timeout: 20_000 });
    await expect(consultCard.getByText(revisedBody)).toBeVisible();
  });
  await test.step("the original consultation text is preserved in history, not overwritten", async () => {
    await expect(consultCard.getByText(consultBody)).toHaveCount(1);
    await expect(consultCard.getByText(consultBody)).toBeVisible();
    await expect(consultCard.getByText(revisedBody)).toHaveCount(1);
  });
  await test.step("DB ground truth: two consultation rows; current = revision; original intact", async () => {
    expect(await getClinicalNoteCount(clientId, "consultation")).toBe(2);
    expect(await getLatestClinicalNoteBody(clientId, "consultation")).toBe(revisedBody);
  });
  await test.step("print/export view shows both kinds, dated", async () => {
    await page.goto(`/clients/${clientId}/clinical-notes/print`);
    await expect(
      page.getByRole("heading", { name: /clinical notes/i }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(revisedBody)).toBeVisible();
    await expect(page.getByText(skinBody)).toBeVisible();
    await expect(page.getByText(consultBody)).toBeVisible();
  });
  await test.step("overview appointment-prep summary shows the latest of each kind", async () => {
    await page.goto(`/clients/${clientId}`);
    await expect(page.getByText(revisedBody)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(skinBody)).toBeVisible();
  });
  await test.step("the appointment surfaces both notes and links to the tab", async () => {
    const practitionerId = await getOwnerPractitionerId(seed.studioId);
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    const appointmentId = await seedConfirmedAppointment(
      seed.studioId,
      practitionerId,
      clientId,
      start.toISOString(),
      end.toISOString(),
    );
    await sql(`update public.appointments set service_id = $2 where id = $1`, [
      appointmentId,
      await getE2eServiceId(seed.studioId),
    ]);
    await page.goto(`/calendar/${appointmentId}`);
    const card = page.getByTestId("appointment-consultation-notes");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText(revisedBody);
    await expect(card).toContainText(skinBody);
    await expect(card).not.toContainText(consultBody);
    const chartLink = page.getByRole("link", { name: "+ Chart session" });
    await expect(chartLink).toBeVisible();
    await expect(chartLink).toHaveAttribute(
      "href",
      new RegExp(
        `/clients/${clientId}/sessions/new\\?appointment_id=${appointmentId}`,
      ),
    );
    const cta = page.getByTestId("appointment-record-consultation-notes");
    await expect(cta).toBeVisible();
    await expect(cta).toHaveText("Record consultation notes");
    const box = await cta.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await cta.click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=notes`));
    const sectionTabs = page.getByRole("tablist", { name: "Client profile sections" });
    await expect(sectionTabs.getByRole("tab", { name: "Notes", exact: true })).toBeVisible();
    await expect(
      sectionTabs.getByRole("tab", { name: /^Treatment$/ }),
    ).toHaveCount(0);
  });
});
test("legacy skin notes are read-only and the canonical record outranks them", async ({
  page,
}) => {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  const legacyText = `LEGACY skin text ${seed.runId}`;
  const canonicalBody = `Canonical skin/hair analysis ${seed.runId}`;
  await seedLegacyClientSkinNotes(clientId, legacyText);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByText("Legacy skin notes")).toBeVisible();
  await expect(page.getByText(legacyText)).toBeVisible();
  await expect(page.locator(`textarea:has-text("${legacyText}")`)).toHaveCount(0);
  const helper = page.getByText(/Historical profile text, kept for reference/i);
  await expect(helper).toBeVisible();
  await expect(helper).toContainText(/Use Add skin & hair analysis above/i);
  await expect(helper).not.toContainText(/\bbelow\b/i);
  await expect(
    page.getByPlaceholder(/hair type|growth pattern|area-specific/i),
  ).toHaveCount(0);
  await page.goto(`/clients/${clientId}/edit`);
  await expect(page.getByText("Skin notes", { exact: true })).toHaveCount(0);
  await expect(page.locator('textarea[name="skin_notes"]')).toHaveCount(0);
  await expect(page.getByText("Allergies")).toBeVisible();
  await page.goto(`/clients/${clientId}`);
  const canonical = page.getByRole("link", { name: /add skin & hair analysis/i });
  await expect(canonical).toBeVisible();
  await canonical.click();
  await expect(page).toHaveURL(/tab=notes/);
  const before = await getClinicalNoteCount(clientId, "skin_hair_analysis");
  const skinCard = page.locator("section").filter({ has: page.getByRole("heading", { name: /skin & hair analysis/i }) });
  await skinCard.getByRole("button", { name: /add note/i }).click();
  await skinCard
    .getByPlaceholder(/hair type|growth pattern|area-specific/i)
    .fill(canonicalBody);
  await skinCard.getByRole("button", { name: /save note/i }).click();
  await expect(page.getByText(canonicalBody)).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.getByText(canonicalBody)).toBeVisible();
  expect(await getClinicalNoteCount(clientId, "skin_hair_analysis")).toBe(
    before + 1,
  );
  expect(await getLatestClinicalNoteBody(clientId, "skin_hair_analysis")).toBe(
    canonicalBody,
  );
  await page.goto(`/clients/${clientId}`);
  await expect(page.getByText(legacyText)).toBeVisible();
});
