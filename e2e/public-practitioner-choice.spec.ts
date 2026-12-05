import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import {
  sql,
  seedE2eStudio,
  seedE2eMember,
  getE2eServiceId,
  getStudioTimezone,
  type E2eSeed,
} from "./helpers/seed";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";

// HON-48 -- the public "choose a practitioner" step, driven through the
// RENDERED booking page against a synthetic studio that has NOT enabled
// practitioner capacity (the default), and checked against the DATABASE.
//
// What it proves:
//   * the owner's switch is the gate: off shows no picker, on shows one;
//   * the list is "No preference" plus practitioners who offer the service AND
//     have a public name -- a blank-name practitioner and one who does not
//     offer the service are absent, and no email address is in the page;
//   * a named booking is attributed to that practitioner on a studio-wide
//     calendar, and the same time then disappears for a colleague (one shared
//     studio: attribution, not parallelism);
//   * No preference books someone who offers the service and can take it
//     (HON-146, 0421: the any-available resolver's pick; the exact pick is
//     proved in tests/db/no-preference-availability.db.test.ts), with ONE
//     in-app new_booking row and one new-booking email each to the owner and
//     to the assigned practitioner (one in total when that is the owner), read
//     back from the database and the fake Resend ledger.
//
// Synthetic studio, never production; one studio per run.

test.describe.configure({ mode: "serial" });

let seed: E2eSeed;
let serviceId: string;
let bookDate: string;
let ownerPractitionerId: string;
let A: { email: string; displayName: string; practitionerId: string };
let B: { email: string; displayName: string; practitionerId: string };
let blank: { email: string; displayName: string; practitionerId: string };
let notOffering: { email: string; displayName: string; practitionerId: string };

const setSwitch = (on: boolean) =>
  sql(`update public.studios set public_practitioner_choice_enabled = $2 where id = $1`, [seed.studioId, on]);

function newClient(label: string) {
  const uniq = randomUUID().slice(0, 8);
  return { name: `H48 ${label} ${seed.runId}-${uniq}`, email: `h48-${label}-${seed.runId}-${uniq}@harness.local` };
}

async function openForm(page: Page) {
  await page.goto(`/book/${seed.slug}`);
  await page.getByRole("button", { name: /new client/i }).first().click();
  // Date first, so the first grid ever rendered is the target date's.
  await page.getByLabel("Date").fill(bookDate);
  await page.getByLabel("Service").selectOption(serviceId);
}

async function waitForGrid(page: Page) {
  await expect(page.getByText(/loading slots/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*(AM|PM)$/i }).first()).toBeVisible({ timeout: 20_000 });
}

async function submitFirstSlot(page: Page, client: { name: string; email: string }) {
  const slot = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*(AM|PM)$/i }).first();
  const label = (await slot.textContent())?.trim() ?? "";
  await slot.click();
  await page.getByLabel("Your name").fill(client.name);
  await page.locator('input[type="email"]').fill(client.email);
  await page.locator('input[type="tel"]').fill("+15555550123");
  await page.getByRole("button", { name: /^book appointment$/i }).click();
  return label;
}

const bookedPractitioners = async () =>
  (
    await sql<{ practitioner_id: string | null }>(
      `select practitioner_id::text from public.appointments where studio_id = $1 order by created_at`,
      [seed.studioId],
    )
  ).map((r) => r.practitioner_id);

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  serviceId = await getE2eServiceId(seed.studioId);
  const tz = await getStudioTimezone(seed.studioId);
  bookDate = (await sql<{ d: string }>(`select ((now() at time zone $1)::date + 7)::text as d`, [tz]))[0].d;
  ownerPractitionerId = (
    await sql<{ id: string }>(`select id::text from public.practitioners where studio_id = $1 and role = 'owner' and active`, [seed.studioId])
  )[0].id;

  A = await seedE2eMember(seed);
  B = await seedE2eMember(seed);
  blank = await seedE2eMember(seed);
  notOffering = await seedE2eMember(seed);
  await sql(`update public.practitioners set display_name = '  ' where id = $1`, [blank.practitionerId]);
  // 0134 pins every practitioner to every service on insert. Pin the list to
  // exactly the practitioners who offer it, so "not offering" is a real state
  // and the list is non-empty (an empty list means everyone is eligible).
  await sql(
    `delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`,
    [serviceId, notOffering.practitionerId],
  );
  const pinned = await sql<{ n: string }>(
    `select count(*)::text n from public.service_practitioners where service_id = $1`,
    [serviceId],
  );
  expect(Number(pinned[0].n), "precondition: the service has a non-empty eligibility list").toBeGreaterThan(0);
});

test("the owner's switch is the gate: off shows no picker", async ({ page }) => {
  await setSwitch(false);
  await openForm(page);
  await waitForGrid(page);
  await expect(page.getByTestId("practitioner-picker")).toHaveCount(0);
});

test("on: No preference plus named, offering practitioners; no blank names, no emails", async ({ page }) => {
  await setSwitch(true);
  await openForm(page);
  const picker = page.getByTestId("practitioner-picker");
  await expect(picker).toBeVisible();
  const options = (await picker.locator("option").allTextContents()).map((t) => t.trim());
  expect(options[0]).toBe("No preference");
  expect(options).toContain(A.displayName);
  expect(options).toContain(B.displayName);
  expect(options).not.toContain(notOffering.displayName);
  expect(options.filter((t) => t === "")).toHaveLength(0);
  const html = await page.content();
  for (const who of [A, B, blank, notOffering]) expect(html).not.toContain(who.email);
  expect(html).not.toContain("@harness.local");
});

test("a named booking is attributed to that practitioner and removes the time for a colleague", async ({ page }) => {
  await setSwitch(true);
  await openForm(page);
  await page.getByTestId("practitioner-picker").selectOption({ label: A.displayName });
  await waitForGrid(page);
  const label = await submitFirstSlot(page, newClient("named"));
  await expect(page.getByText(/you.re booked|booking confirmed|confirmed/i).first()).toBeVisible({ timeout: 20_000 });
  expect(await bookedPractitioners()).toEqual([A.practitionerId]);

  // One shared studio: the same time is gone for B (attribution, not parallelism).
  const other = await page.context().newPage();
  await openForm(other);
  await other.getByTestId("practitioner-picker").selectOption({ label: B.displayName });
  await waitForGrid(other);
  await expect(other.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  await other.close();
});

test("No preference books someone who offers the service, and stamps them for the rotation (HON-146)", async ({ page }) => {
  await setSwitch(true);
  await openForm(page);
  await waitForGrid(page);
  const mark = markResendLedger();
  await submitFirstSlot(page, newClient("nopref"));
  await expect(page.getByText(/you.re booked|booking confirmed|confirmed/i).first()).toBeVisible({ timeout: 20_000 });
  const booked = await bookedPractitioners();
  const assigned = booked[booked.length - 1];
  expect([ownerPractitionerId, A.practitionerId, B.practitionerId, blank.practitionerId]).toContain(assigned);
  expect(assigned).not.toBe(notOffering.practitionerId);
  const stamped = await sql<{ ok: boolean }>(
    `select pr.last_public_assignment_at = a.created_at as ok
       from public.appointments a join public.practitioners pr on pr.id = a.practitioner_id
      where a.studio_id = $1 order by a.created_at desc limit 1`,
    [seed.studioId],
  );
  expect(stamped[0]?.ok, "the resolver's rotation records this assignment").toBe(true);

  // Sam, 5 Dec: the owner keeps the notification and the email; the assigned
  // practitioner gets them too; nobody gets two.
  const appt = (
    await sql<{ id: string }>(`select id::text from public.appointments where studio_id = $1 order by created_at desc limit 1`, [
      seed.studioId,
    ])
  )[0]!.id;
  const rows = await sql<{ n: string }>(
    `select count(*)::text n from public.practitioner_notifications where appointment_id = $1 and event_type = 'new_booking'`,
    [appt],
  );
  expect(rows[0]!.n, "one in-app new_booking row, seen by the owner and the assigned practitioner alike").toBe("1");
  const emailOf: Record<string, string> = {
    [ownerPractitionerId]: seed.ownerEmail,
    [A.practitionerId]: A.email,
    [B.practitionerId]: B.email,
    [blank.practitionerId]: blank.email,
  };
  const expected = [...new Set([emailOf[assigned!]!, seed.ownerEmail].map((e) => e.toLowerCase()))].sort();
  let staffMail: string[] = [];
  await expect
    .poll(
      () => {
        staffMail = readResendLedger(mark)
          .filter((r) => r.subject.startsWith("New booking at"))
          .map((r) => r.to.toLowerCase())
          .sort();
        return staffMail.length;
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(expected.length);
  expect(staffMail, "one new-booking email per person: the owner and the assigned practitioner").toEqual(expected);
});
