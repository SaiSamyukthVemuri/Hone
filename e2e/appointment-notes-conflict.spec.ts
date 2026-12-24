import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { getOwnerPractitionerId, getStudioTimezone, seedE2eClient, seedE2eStudio, seedFutureAppointmentAt, sql } from "./helpers/seed";

test("keeps a stale appointment notes draft until the owner reviews the latest saved notes", async ({ page, context }) => {
  const studio = await seedE2eStudio();
  const { clientId } = await seedE2eClient(studio);
  const practitionerId = await getOwnerPractitionerId(studio.studioId);
  const timezone = await getStudioTimezone(studio.studioId);
  const appointmentId = await seedFutureAppointmentAt(studio.studioId, practitionerId, clientId, timezone, "14:00");
  await sql("update public.appointments set notes=$2 where id=$1", [appointmentId, "Opening appointment notes"]);
  await loginAsOwner(page, studio);

  const otherTab = await context.newPage();
  const path = `/calendar/${appointmentId}`;
  await Promise.all([page.goto(path), otherTab.goto(path)]);
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Appointment notes", exact: true }) });
  const otherEditor = otherTab.locator("section").filter({ has: otherTab.getByRole("heading", { name: "Appointment notes", exact: true }) });
  await editor.getByRole("button", { name: "Edit", exact: true }).click();
  await otherEditor.getByRole("button", { name: "Edit", exact: true }).click();
  const draft = editor.getByRole("textbox", { name: "Appointment notes" });
  const otherDraft = otherEditor.getByRole("textbox", { name: "Appointment notes" });
  await expect(draft).toHaveValue("Opening appointment notes");
  await expect(otherDraft).toHaveValue("Opening appointment notes");
  await draft.fill("Second tab’s pending changes");
  await otherDraft.fill("First saved changes");
  await otherEditor.getByRole("button", { name: "Save notes" }).click();
  await expect(otherEditor.getByText("First saved changes", { exact: true })).toBeVisible();

  const save = editor.getByRole("button", { name: "Save notes" });
  await save.click();
  await expect(editor.getByRole("alert")).toContainText("Your draft was kept");
  await expect(draft).toHaveValue("Second tab’s pending changes");
  await expect(save).toBeDisabled();
  await editor.getByRole("button", { name: "Load latest saved notes" }).click();
  await expect(editor.getByText("First saved changes", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await editor.getByRole("button", { name: "Use latest notes as base" }).click();
  await draft.fill("First saved changes plus second tab’s reviewed changes");
  await save.click();
  await expect(editor.getByText("First saved changes plus second tab’s reviewed changes", { exact: true })).toBeVisible();
});
