import { expect, type Page } from "@playwright/test";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { getOwnerPractitionerId, seedClientInStudio, seedConfirmedAppointment, sql } from "./seed";
import { expectTextKinds, getOwnNumber, liveSenders, TEXTING_SETUP } from "./texting";

type Picture = (name: string) => Promise<void>;
const noPicture: Picture = async () => undefined;

const switches = (studioId: string) =>
  sql("select send_confirmation_sms as confirmation, send_24h_sms_reminders as day, send_2h_sms_reminders as hours from public.studios where id = $1", [studioId]);

/** The owner's own steps on the test site, from no number to an approved one. The made-up carrier answers by itself. */
export async function walkToApprovedNumber(page: Page, studioId: string, picture: Picture = noPicture): Promise<string> {
  const chosen = await getOwnNumber(page, studioId);
  await page.goto(TEXTING_SETUP);
  await expect(page.getByRole("heading", { name: "Request approval" })).toBeVisible();
  const verification = page.getByTestId("toll-free-verification");
  await verification.getByLabel("I work for myself").check();
  await verification.getByRole("button", { name: "Open the approval form" }).click();
  const simulation = page.getByTestId("carrier-simulation");
  await expect(simulation.getByText("Test site only. Nothing goes to a carrier.")).toBeVisible();
  await simulation.getByRole("button", { name: "Send with a missing detail" }).click();

  const reviewed = page.getByRole("heading", { name: "Your request is being reviewed" });
  await expect(reviewed).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);
  const kinds = page.getByTestId("text-kinds-card");
  const chosenKinds = { "Booking confirmations": true, "24-hour reminders": true, "2-hour reminders": false } as const;
  await expectTextKinds(kinds, chosenKinds);
  await kinds.getByLabel("2-hour reminders").check();
  await kinds.getByRole("button", { name: "Save" }).click();
  await expect(kinds.getByRole("status")).toHaveText("Saved.");
  await kinds.getByLabel("2-hour reminders").uncheck();
  await kinds.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => sql("select confirmations, reminder_24h, reminder_2h from public.studio_text_choices where studio_id = $1", [studioId]), "the owner may change it before the approval")
    .toEqual([{ confirmations: true, reminder_24h: true, reminder_2h: false }]);
  expect(await switches(studioId), "nothing is on before the approval").toEqual([{ confirmation: false, day: false, hours: false }]);
  await picture("texting-in-review");
  await expect(verification.getByText("Changes needed"), "the made-up carrier answers by itself").toBeVisible({ timeout: 100_000 });
  await expect(verification.getByText(/30498/).first()).toBeVisible();
  await picture("texting-changes-needed");
  await verification.getByRole("button", { name: "Review and resubmit" }).click();
  await simulation.getByRole("button", { name: "Send request" }).click();
  await expect(reviewed).toBeVisible({ timeout: 20_000 });

  await expect(page.getByTestId("texting-settings").getByText(displayTextNumber(chosen)).first(), "the approval turns texting on by itself").toBeVisible({ timeout: 100_000 });
  expect(await liveSenders(studioId), "one number from the first step to the last").toEqual([expect.objectContaining({ phone_number: chosen, status: "active" })]);
  expect(await switches(studioId), "exactly the chosen texts are on").toEqual([{ confirmation: true, day: true, hours: false }]);
  const settings = page.getByTestId("texting-settings");
  for (const [label, on] of Object.entries(chosenKinds)) await expect(settings.getByRole("button", { name: label }), label).toHaveAttribute("aria-pressed", String(on));
  await picture("texting-approved");
  return chosen;
}

/** The first text to a client who agreed on Hone's own page, then STOP and START, each through the real checks and records. */
export async function walkFirstTextStopAndStart(page: Page, studioId: string, picture: Picture = noPicture): Promise<void> {
  const { clientId, clientName } = await seedClientInStudio(studioId, "Texting client");
  const phone = `+1604555${String(Math.floor(Math.random() * 100)).padStart(2, "0")}${String(Math.floor(Math.random() * 100)).padStart(2, "0")}`;
  await sql("update public.clients set phone = $2 where id = $1", [clientId, phone]);
  const startsAt = Date.now() + 3 * 86_400_000;
  await seedConfirmedAppointment(studioId, await getOwnerPractitionerId(studioId), clientId, new Date(startsAt).toISOString(), new Date(startsAt + 3_600_000).toISOString());

  await page.goto(TEXTING_SETUP);
  const simulator = page.getByTestId("text-simulator");
  const said = simulator.getByRole("status");
  const visit = simulator.getByLabel("Appointment").locator("option", { hasText: clientName });
  await simulator.getByLabel("Appointment").selectOption((await visit.getAttribute("value"))!);
  const send = simulator.getByRole("button", { name: "Send simulated text" });
  await send.click();
  await expect(said, "nobody is texted without an agreement").toContainText("Not sent.");

  await simulator.getByRole("button", { name: "Get the client's agreement page" }).click();
  const client = await page.context().newPage();
  await client.goto((await said.getByRole("link").getAttribute("href"))!);
  await client.getByRole("checkbox").check();
  await client.getByRole("button", { name: "Save my choice" }).click();
  await expect(client.getByTestId("text-consent-done")).toBeVisible();
  await client.close();

  await send.click();
  await expect(said).toContainText("Simulated. No real text was sent.");
  await expect(said, "from the studio's own account").toContainText("this studio's own");
  await picture("texting-first-text");
  await simulator.getByRole("button", { name: "Reply STOP", exact: true }).click();
  await expect(said).toContainText("Recorded: the client replied STOP.");
  const kind = simulator.getByLabel("Text", { exact: true });
  await kind.selectOption("reminder_24h");
  await send.click();
  await expect(said).toContainText("Not sent. This client replied STOP.");
  await simulator.getByRole("button", { name: "Reply START", exact: true }).click();
  await expect(said).toContainText("Recorded: the client replied START.");
  await send.click();
  await expect(said).toContainText("Simulated. No real text was sent.");
  await picture("texting-after-start");
}

/** Read from the database: no person at Hone did anything to this studio, and no request waits for one. */
export async function expectNoAdministratorActed(studioId: string): Promise<void> {
  expect(await sql("select action, actor_role from public.admin_action_events where studio_id = $1 and actor_user_id is not null", [studioId]), "no administrator action").toEqual([]);
  expect(await sql("select status from public.studio_sms_shared_number_requests where studio_id = $1", [studioId]), "no request a person had to answer").toEqual([]);
}
