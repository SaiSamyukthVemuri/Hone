import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { getOwnerPractitionerId, seedClientInStudio, seedConfirmedAppointment, sql, type E2eSeed } from "./seed";
import { askForSharedNumber, expectTextKinds, getOwnNumber, liveSenders, TEXTING_SETUP } from "./texting";

type Picture = (name: string) => Promise<void>;
const noPicture: Picture = async () => undefined;

const switches = (studioId: string) =>
  sql("select send_confirmation_sms as confirmation, send_24h_sms_reminders as day, send_2h_sms_reminders as hours from public.studios where id = $1", [studioId]);

const CHOSEN_KINDS = { "Booking confirmations": true, "24-hour reminders": true, "2-hour reminders": false } as const;

/** With a folder in KAPPA_WALK_STATE, a walk that stopped goes on with the same studio instead of a new one. */
export async function keptStudio(name: string, make: () => Promise<E2eSeed>): Promise<E2eSeed> {
  const folder = process.env.KAPPA_WALK_STATE;
  if (!folder) return make();
  const kept = join(folder, `${name}.json`);
  if (existsSync(kept)) return JSON.parse(readFileSync(kept, "utf8")) as E2eSeed;
  const studio = await make();
  mkdirSync(folder, { recursive: true });
  writeFileSync(kept, JSON.stringify(studio));
  return studio;
}

async function expectApproved(page: Page, studioId: string, chosen: string): Promise<void> {
  const settings = page.getByTestId("texting-settings");
  await expect(settings.getByText(displayTextNumber(chosen)).first(), "the approval turns texting on by itself").toBeVisible({ timeout: 100_000 });
  expect(await liveSenders(studioId), "one number from the first step to the last").toEqual([expect.objectContaining({ phone_number: chosen, status: "active" })]);
  expect(await switches(studioId), "exactly the chosen texts are on").toEqual([{ confirmation: true, day: true, hours: false }]);
  for (const [label, on] of Object.entries(CHOSEN_KINDS)) await expect(settings.getByRole("button", { name: label }), label).toHaveAttribute("aria-pressed", String(on));
}

/** From wherever a stopped walk left the number: sends what is still to be sent, and waits for the approval. */
async function finishApproval(page: Page, studioId: string, chosen: string): Promise<void> {
  await page.goto(TEXTING_SETUP);
  const approved = page.getByTestId("texting-settings");
  const verification = page.getByTestId("toll-free-verification");
  const open = verification.getByRole("button", { name: /^(Open the approval form|Review and resubmit)$/ });
  await expect(async () => {
    if (await open.isVisible()) {
      const alone = verification.getByLabel("I work for myself");
      if (await alone.isVisible()) await alone.check();
      await open.click();
      await page.getByTestId("carrier-simulation").getByRole("button", { name: "Send request" }).click();
    }
    await expect(approved).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 200_000 });
  await expectApproved(page, studioId, chosen);
}

/** The owner's own steps on the test site, from no number to an approved one. The made-up carrier answers by itself. */
export async function walkToApprovedNumber(page: Page, studioId: string, picture: Picture = noPicture): Promise<string> {
  const [begun] = await liveSenders(studioId);
  if (begun?.phone_number) {
    await finishApproval(page, studioId, begun.phone_number);
    return begun.phone_number;
  }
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
  await expectTextKinds(kinds, CHOSEN_KINDS);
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

  await expectApproved(page, studioId, chosen);
  await picture("texting-approved");
  return chosen;
}

/** A Canadian owner's steps on the test site. The made-up review stands in for Hone's approval in Admin. */
export async function walkToSharedNumber(page: Page, studioId: string, picture: Picture = noPicture): Promise<void> {
  await page.goto(TEXTING_SETUP);
  const settings = page.getByTestId("texting-settings");
  const review = page.getByTestId("shared-number-review");
  await expect(settings.or(review).or(page.getByTestId("shared-number-setup"))).toBeVisible();
  if (!(await settings.isVisible())) {
    if (!(await review.isVisible())) await askForSharedNumber(page);
    await expect(settings, "no texting before the approval").toHaveCount(0);
    expect(await switches(studioId), "nothing is on before the approval").toEqual([{ confirmation: false, day: false, hours: false }]);
    await picture("texting-canada-request");
    await page.goto(TEXTING_SETUP);
    await review.getByRole("button", { name: "Simulate Hone's approval" }).click();
  }
  await expect(settings).toBeVisible({ timeout: 20_000 });
  expect(await switches(studioId), "exactly the chosen texts are on").toEqual([{ confirmation: true, day: true, hours: false }]);
  expect(await liveSenders(studioId), "no number of its own").toEqual([]);
  await picture("texting-canada-approved");
}

/** The first text to a client who agreed on Hone's own page, then STOP and START, each through the real checks and records. */
export async function walkFirstTextStopAndStart(page: Page, studioId: string, picture: Picture = noPicture, number: "own" | "shared" = "own"): Promise<void> {
  const { clientId, clientName } = await seedClientInStudio(studioId, "Texting client");
  const phone = `+1604555${String(Math.floor(Math.random() * 100)).padStart(2, "0")}${String(Math.floor(Math.random() * 100)).padStart(2, "0")}`;
  await sql("update public.clients set phone = $2 where id = $1", [clientId, phone]);
  const startsAt = Date.now() + 3 * 86_400_000;
  await seedConfirmedAppointment(studioId, await getOwnerPractitionerId(studioId), clientId, new Date(startsAt).toISOString(), new Date(startsAt + 3_600_000).toISOString());

  await page.goto(TEXTING_SETUP);
  await useTextSimulator(page, clientName, picture, number);
}

/** The test site's own tools on the open texting page, for one client's appointment. */
export async function useTextSimulator(page: Page, clientName: string, picture: Picture = noPicture, number: "own" | "shared" = "own"): Promise<void> {
  await page.getByTestId("test-site-tools").getByText("Test site tools", { exact: true }).click();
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
  await expect(said, "the account that holds the number").toContainText(number === "own" ? "this studio's own" : "the older one, which holds the shared number");
  await picture("texting-first-text");
  await simulator.getByRole("button", { name: "Reply STOP", exact: true }).click();
  await expect(said).toContainText("Recorded: the client replied STOP.");
  const kind = simulator.locator("select", { has: page.locator('option[value="reminder_24h"]') });
  await kind.selectOption("reminder_24h");
  await send.click();
  await expect(said).toContainText("Not sent. This client replied STOP.");
  await simulator.getByRole("button", { name: "Reply START", exact: true }).click();
  await expect(said).toContainText("Recorded: the client replied START.");
  await send.click();
  await expect(said).toContainText(number === "own" ? "Simulated. No real text was sent." : "Not sent. This client replied STOP.");
  await picture("texting-after-start");
}

/** Read from the database: no person at Hone did anything to this studio, and no request waits for one. */
export async function expectNoAdministratorActed(studioId: string): Promise<void> {
  expect(await sql("select action, actor_role from public.admin_action_events where studio_id = $1 and actor_user_id is not null", [studioId]), "no administrator action").toEqual([]);
  expect(await sql("select status from public.studio_sms_shared_number_requests where studio_id = $1", [studioId]), "no request a person had to answer").toEqual([]);
}
