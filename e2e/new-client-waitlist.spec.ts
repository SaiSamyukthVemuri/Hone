import { test, expect } from "@playwright/test";
import { getOwnerPractitionerId, seedE2eStudio, seedE2eMember, sql } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import {
  PRACTITIONER_SMS_CONSENT_SCOPE,
  SMS_JOIN_CONSENT_QUESTION,
  SMS_JOIN_CONSENT_TEXT_VERSION,
  SMS_OPERATIONAL_CONSENT_DECLINED_NOTE,
  SMS_OPERATIONAL_CONSENT_LABEL,
} from "@/lib/waitlist/prospect-sms-consent";
import {
  WAITLIST_PHONE_HELP,
  WAITLIST_PHONE_INVALID,
  WAITLIST_PHONE_REQUIRED,
} from "@/lib/waitlist/signup-contact";

const WAITLIST_SLUG = "e2e-waitlist-p0";

async function seedWaitlistStudio() {
  const seed = await seedE2eStudio();
  await sql(
    `update public.studios set slug = 'e2e-waitlist-released-' || id where slug = $1`,
    [WAITLIST_SLUG],
  );
  await sql(`update public.studios set slug = $2 where id = $1`, [seed.studioId, WAITLIST_SLUG]);

  await sql(`update public.studios set owner_email = $2 where id = $1`, [
    seed.studioId,
    `reject+waitlist-owner-${seed.runId}@harness.local`,
  ]);

  await sql(
    `do $do$
     begin
       perform set_config(
         'hone.admission_mode_studio_id', '${seed.studioId}'::uuid::text, true);
       update public.studios
          set new_client_admission_mode        = 'open',
              new_client_admission_mode_set_at = null,
              new_client_admission_mode_set_by = null
        where id = '${seed.studioId}'::uuid;
     end
     $do$;`,
  );

  const [shape] = await sql<{ unstamped: boolean }>(
    `select new_client_admission_mode_set_at is null as unstamped
       from public.studios where id = $1`,
    [seed.studioId],
  );
  if (!shape?.unstamped) {
    throw new Error(
      "seedWaitlistStudio: the studio is still STAMPED, so the legacy env bridge " +
        "cannot make it waitlisted. The admission permit or the guard changed.",
    );
  }

  return { ...seed, slug: WAITLIST_SLUG };
}

function canaryEmail(runId: string) {
  return `reject+waitlist-canary-${runId}@harness.local`;
}

async function countsFor(studioId: string, email: string) {
  const [clients] = await sql<{ n: string }>(
    `select count(*)::text as n from public.clients where studio_id = $1`, [studioId],
  );
  const [appointments] = await sql<{ n: string }>(
    `select count(*)::text as n from public.appointments where studio_id = $1`, [studioId],
  );
  const [intakes] = await sql<{ n: string }>(
    `select count(*)::text as n from public.client_intake_forms where studio_id = $1`, [studioId],
  );
  const [marketing] = await sql<{ n: string }>(
    `select count(*)::text as n from public.waitlist where lower(email) = lower($1)`, [email],
  );
  return {
    clients: Number(clients.n),
    appointments: Number(appointments.n),
    intakes: Number(intakes.n),
    marketingWaitlist: Number(marketing.n),
  };
}

async function waitlistRows(studioId: string) {
  return sql<{ id: string; name: string; email: string; phone: string | null; status: string }>(
    `select id, name, email, phone, status
       from public.new_client_waitlist_entries
      where studio_id = $1
      order by joined_at asc, id asc`,
    [studioId],
  );
}

async function consentRows(studioId: string) {
  return sql<{
    id: string;
    name: string;
    phone: string | null;
    status: string;
    sms_consent_at: string | null;
    sms_consent_source: string | null;
    sms_consent_text_version: string | null;
    sms_consent_recorded_by_practitioner_id: string | null;
    sms_consent_scope: string | null;
    sms_consent_evidence_ref: string | null;
    sms_consent_given_on: string | null;
    sms_opted_out_at: string | null;
  }>(
    `select id, name, phone, status, sms_consent_at, sms_consent_source,
            sms_consent_text_version, sms_consent_recorded_by_practitioner_id,
            sms_consent_scope, sms_consent_evidence_ref,
            sms_consent_given_on::text as sms_consent_given_on, sms_opted_out_at
       from public.new_client_waitlist_entries
      where studio_id = $1
      order by joined_at asc, id asc`,
    [studioId],
  );
}

async function fillAndSubmitWaitlist(
  page: import("@playwright/test").Page,
  opts: { name: string; email: string; phone?: string | null; sms?: "yes" | "no" | null },
) {
  await page.getByLabel(/^name/i).fill(opts.name);
  await page.getByLabel(/^email/i).fill(opts.email);
  const phone = opts.phone === undefined ? "416 555 0100" : opts.phone;
  if (phone !== null) await page.getByLabel(/^phone/i).fill(phone);
  const sms = opts.sms === undefined ? "no" : opts.sms;
  if (sms) await page.getByRole("radio", { name: sms === "yes" ? /^yes$/i : /^no$/i }).check();
  await page.getByRole("button", { name: /^join waitlist$/i }).click();
}

async function openWaitlistForm(page: import("@playwright/test").Page) {
  await page.goto(`/book/${WAITLIST_SLUG}`);
  await page.getByRole("button", { name: /new client/i }).click();
  await expect(
    page.getByRole("heading", { name: /join the new-client waitlist/i }),
  ).toBeVisible({ timeout: 20_000 });
}

test.describe("new client at a waitlisted studio", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true });

  test("joins durably, is told so, and no business record is created", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);
    const before = await countsFor(seed.studioId, email);
    expect(before.clients).toBe(0);
    expect(before.appointments).toBe(0);
    expect(await waitlistRows(seed.studioId)).toHaveLength(0);

    await page.goto(`/book/${WAITLIST_SLUG}`);
    await expect(page.getByText(seed.studioName).first()).toBeVisible();

    await page.getByRole("button", { name: /new client/i }).click();
    await expect(
      page.getByRole("heading", { name: /join the new-client waitlist/i }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("select")).toHaveCount(0);
    await expect(page.locator('input[type="date"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^book appointment$/i })).toHaveCount(0);

    await expect(
      page.getByRole("button", { name: /already a client\? continue booking\./i }),
    ).toBeVisible();
    await expect(page.getByText(/fully booked|no appointments available/i)).toHaveCount(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "the waitlist form must not overflow 390px").toBeLessThanOrEqual(0);

    const cta = page.getByRole("button", { name: /^join waitlist$/i });
    await expect(cta).toBeVisible();
    const box = await cta.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);

    const collectionNotice = page.getByText(
      /use the name, email and phone number you enter here/i,
    );
    await expect(collectionNotice).toBeVisible();
    const privacyLink = collectionNotice.getByRole("link", { name: /privacy policy/i });
    await expect(privacyLink).toBeVisible();
    await expect(privacyLink).toHaveAttribute("href", "/privacy");

    const policy = await page.request.get("/privacy");
    expect(policy.status()).toBe(200);
    const policyBody = await policy.text();
    expect(policyBody).toContain("Prospective clients");
    expect(policyBody).toContain("From prospective clients directly");

    await fillAndSubmitWaitlist(page, {
      name: "E2E Waitlist Canary",
      email,
      phone: "+1 555 555 0199",
    });

    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      page.getByText(/couldn[\u2019']t confirm the notification to the studio/i),
    ).toHaveCount(0);
    await expect(
      page.getByText(/couldn't record your waitlist request|couldn't confirm your waitlist request/i),
    ).toHaveCount(0);

    const rows = await waitlistRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("E2E Waitlist Canary");
    expect(rows[0].email).toBe(email);
    expect(rows[0].phone).toBe("+1 555 555 0199");
    expect(rows[0].status).toBe("waiting");

    const after = await countsFor(seed.studioId, email);
    expect(after.clients, "no client may be created").toBe(0);
    expect(after.appointments, "no appointment may be created").toBe(0);
    expect(after.intakes, "no intake may be created").toBe(0);
    expect(
      after.marketingWaitlist,
      "the marketing public.waitlist table must never receive a booking lead",
    ).toBe(0);
  });

  test("a duplicate submission is visually indistinguishable from the first", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);
    const panels: string[] = [];

    for (const attempt of [1, 2]) {
      await page.goto(`/book/${WAITLIST_SLUG}`);
      await page.getByRole("button", { name: /new client/i }).click();
      await expect(
        page.getByRole("heading", { name: /join the new-client waitlist/i }),
      ).toBeVisible({ timeout: 20_000 });
      await fillAndSubmitWaitlist(page, { name: "Repeat Submitter", email });

      const panel = page.getByRole("status").filter({
        has: page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
      });
      await expect(panel, `attempt ${attempt}`).toBeVisible({ timeout: 60_000 });
      panels.push((await panel.innerText()).replace(/\s+/g, " ").trim());

      await expect(
        page.getByText(
          /couldn[\u2019']t record your waitlist request|couldn[\u2019']t confirm your waitlist request|too many requests/i,
        ),
      ).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^join waitlist$/i })).toHaveCount(0);
      await expect(page.getByText(/already on this studio/i)).toHaveCount(0);
      await expect(
        page.getByText(/couldn[\u2019']t confirm the notification to the studio/i),
      ).toHaveCount(0);
    }

    expect(panels[1], "a duplicate must read exactly like a fresh join").toBe(panels[0]);
    expect(panels[0]).toContain("You\u2019re on the waitlist.");

    const rows = await waitlistRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("waiting");
  });

  test("a submission the SERVER refuses shows no success and writes no row", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);

    await page.goto(`/book/${WAITLIST_SLUG}`);
    await page.getByRole("button", { name: /new client/i }).click();
    await expect(
      page.getByRole("heading", { name: /join the new-client waitlist/i }),
    ).toBeVisible({ timeout: 20_000 });

    await sql(`update public.studios set slug = 'e2e-waitlist-moved-' || id where id = $1`, [
      seed.studioId,
    ]);

    await fillAndSubmitWaitlist(page, { name: "Stale Tab", email });

    await expect(
      page.getByText(/couldn't record your waitlist request/i),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toHaveCount(0);
    expect(await waitlistRows(seed.studioId)).toHaveLength(0);
  });

  test("the SMS question has no default, refuses no answer, and records a Yes as the person's own", async ({
    page,
  }) => {
    const seed = await seedWaitlistStudio();
    await openWaitlistForm(page);

    await expect(page.getByText(SMS_JOIN_CONSENT_QUESTION)).toBeVisible();
    await expect(page.getByText(SMS_OPERATIONAL_CONSENT_LABEL)).toHaveCount(0);
    const yes = page.getByRole("radio", { name: /^yes$/i });
    const no = page.getByRole("radio", { name: /^no$/i });
    await expect(yes).not.toBeChecked();
    await expect(no).not.toBeChecked();

    await fillAndSubmitWaitlist(page, {
      name: "Unanswered Person",
      email: canaryEmail(seed.runId),
      phone: "416 555 0161",
      sms: null,
    });
    await expect(page.getByText("Please choose Yes or No for text messages.")).toBeVisible({
      timeout: 60_000,
    });
    expect(await waitlistRows(seed.studioId)).toHaveLength(0);

    await yes.check();
    await page.getByRole("button", { name: /^join waitlist$/i }).click();
    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toBeVisible({ timeout: 60_000 });

    const rows = await consentRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      phone: "416 555 0161",
      sms_consent_source: "public_form",
      sms_consent_text_version: SMS_JOIN_CONSENT_TEXT_VERSION,
      sms_consent_recorded_by_practitioner_id: null,
      sms_consent_scope: null,
      sms_consent_evidence_ref: null,
      sms_consent_given_on: null,
      sms_opted_out_at: null,
    });
    expect(rows[0].sms_consent_at).not.toBeNull();
  });

  test("No keeps the place and the email, and records no consent", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    await openWaitlistForm(page);

    await page.getByRole("radio", { name: /^no$/i }).check();
    await expect(page.getByText(SMS_OPERATIONAL_CONSENT_DECLINED_NOTE)).toBeVisible();

    await fillAndSubmitWaitlist(page, {
      name: "Declining Person",
      email: canaryEmail(seed.runId),
      phone: "416 555 0162",
      sms: "no",
    });
    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toBeVisible({ timeout: 60_000 });

    const rows = await consentRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "waiting",
      phone: "416 555 0162",
      sms_consent_at: null,
      sms_consent_source: null,
      sms_consent_text_version: null,
    });
  });

  test("SMS-04: a blank or unusable phone is refused in the form for a Yes and a No, and nothing is written", async ({
    page,
  }) => {
    const seed = await seedWaitlistStudio();
    await openWaitlistForm(page);

    const phone = page.getByLabel(/^phone number/i);
    await expect(phone).toHaveAttribute("required", "");
    await expect(phone).toHaveAttribute("aria-required", "true");
    await expect(page.getByText(WAITLIST_PHONE_HELP)).toBeVisible();

    for (const sms of ["no", "yes"] as const) {
      for (const [typed, message] of [
        ["", WAITLIST_PHONE_REQUIRED],
        ["   ", WAITLIST_PHONE_REQUIRED],
        ["555-12", WAITLIST_PHONE_INVALID],
      ] as const) {
        await fillAndSubmitWaitlist(page, {
          name: "Phone Check",
          email: canaryEmail(`${seed.runId}-${sms}`),
          phone: typed,
          sms,
        });
        await expect(page.getByText(message)).toBeVisible();
        await expect(phone).toHaveAttribute("aria-invalid", "true");
        await expect(phone).toBeFocused();
        await expect(
          page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
        ).toHaveCount(0);
      }
    }
    expect(await waitlistRows(seed.studioId)).toHaveLength(0);

    await fillAndSubmitWaitlist(page, {
      name: "Phone Check",
      email: canaryEmail(`${seed.runId}-ok`),
      phone: "416 555 0163",
      sms: "no",
    });
    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toBeVisible({ timeout: 60_000 });
    const rows = await consentRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "waiting", phone: "416 555 0163", sms_consent_at: null });

    const ledger = await sql<{ n: number }>(
      `select count(*)::int as n from public.sms_outbound_messages where waitlist_entry_id = $1`,
      [rows[0].id],
    );
    expect(ledger[0].n).toBe(0);
  });
});

test("an existing client at a waitlisted studio keeps the normal booking path", async ({ page }) => {
  const seed = await seedWaitlistStudio();

  await page.goto(`/book/${WAITLIST_SLUG}`);
  await page.getByRole("button", { name: /existing client/i }).click();

  await expect(
    page.getByRole("heading", { name: new RegExp(`already a ${seed.studioName} client`, "i") }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("link", { name: /sign in to client portal/i })).toBeVisible();

  await expect(
    page.getByRole("heading", { name: /join the new-client waitlist/i }),
  ).toHaveCount(0);
  await expect(page.getByText(/waitlist/i)).toHaveCount(0);

  expect(await waitlistRows(seed.studioId)).toHaveLength(0);
});

test.describe("the studio's waitlist queue", () => {
  test("the owner sees who is waiting and can remove them", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);

    await page.goto(`/book/${WAITLIST_SLUG}`);
    await page.getByRole("button", { name: /new client/i }).click();
    await expect(
      page.getByRole("heading", { name: /join the new-client waitlist/i }),
    ).toBeVisible({ timeout: 20_000 });
    await fillAndSubmitWaitlist(page, {
      name: "Queue Person",
      email,
      phone: "416 555 0142",
    });
    await expect(
      page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
    ).toBeVisible({ timeout: 60_000 });

    await loginAsOwner(page, seed);

    await page.goto("/settings/booking");
    await expect(
      page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("link", { name: /^waitlist$/i }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Primary navigation" })
        .getByRole("link", { name: /^waitlist$/i }),
    ).toBeVisible();

    await page.goto("/settings/waitlist");
    await expect(page.getByRole("heading", { name: /^waitlist$/i })).toBeVisible();
    await expect(page.getByText(/^Waitlist entries:\s*1$/)).toBeVisible();
    await expect(page.getByTestId("waitlist-entry-details").getByText("Queue Person", { exact: true })).toBeVisible();
    const personDetails = page.getByTestId("waitlist-entry-details").filter({ has: page.getByText("Queue Person", { exact: true }) });
    await expect(personDetails).not.toHaveAttribute("open", "");
    await personDetails.locator("> summary").click();
    await expect(personDetails.getByText(email, { exact: true })).toBeVisible();
    await expect(personDetails.getByText("416 555 0142")).toBeVisible();

    const summary = page.getByTestId("invitation-booking-summary");
    await page.locator("summary").filter({ hasText: "Invitation results" }).click();
    await expect(summary).toBeVisible();
    await expect(summary.getByTestId("invitation-booking-period")).toContainText("Invitations sent in the last 30 days");
    await expect(summary.locator('[data-row="email-opens"] td')).toHaveText("Not tracked");
    await expect(summary.locator('[data-row="page-visits"] td')).toHaveText("Not tracked");
    await expect(summary).not.toContainText("Queue Person");
    await expect(summary).not.toContainText(email);

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "the queue must not overflow 390px").toBeLessThanOrEqual(0);

    const confirm = personDetails.getByRole("button", { name: /confirm removal/i });
    await expect(confirm).toBeHidden();
    await personDetails.getByText("Remove", { exact: true }).click();
    await expect(confirm).toBeVisible();
    await confirm.click();

    await expect(page.getByText(/nobody is waiting right now/i)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Queue Person", { exact: true })).toHaveCount(0);

    const rows = await waitlistRows(seed.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("removed");
    const [evidence] = await sql<{ removed_at: string | null; removed_by: string | null }>(
      `select removed_at, removed_by_practitioner_id as removed_by
         from public.new_client_waitlist_entries where id = $1`,
      [rows[0].id],
    );
    expect(evidence.removed_at).not.toBeNull();
    expect(evidence.removed_by).not.toBeNull();
  });

  test("the owner records SMS consent given outside Hone, and a STOP elsewhere refuses it", async ({
    page,
  }) => {
    const seed = await seedWaitlistStudio();

    for (const [name, phone] of [
      ["Recorded Person", "416 555 0171"],
      ["Stopped Person", "416 555 0172"],
    ] as const) {
      await openWaitlistForm(page);
      await fillAndSubmitWaitlist(page, {
        name,
        email: canaryEmail(`${seed.runId}-${phone.slice(-4)}`),
        phone,
        sms: "no",
      });
      await expect(
        page.getByRole("heading", { name: /you[\u2019']re on the waitlist/i }),
      ).toBeVisible({ timeout: 60_000 });
    }
    const joined = await consentRows(seed.studioId);
    const recordedId = joined.find((r) => r.name === "Recorded Person")!.id;
    const stoppedId = joined.find((r) => r.name === "Stopped Person")!.id;

    const other = await seedE2eStudio();
    await sql(
      `insert into public.clients (id, studio_id, name, email, phone, sms_opted_out_at, sms_opt_out_source)
       values (gen_random_uuid(), $1, $2, $3, '+1 (416) 555-0172', now(), 'twilio_stop')`,
      [other.studioId, `Stopped Elsewhere ${other.runId}`, `e2e-stopped-${other.runId}@harness.local`],
    );

    await loginAsOwner(page, seed);
    await page.goto("/settings/waitlist");

    const recorded = page.locator(`li[data-entry-id="${recordedId}"]`);
    await expect(recorded.getByTestId("sms-consent-status")).toHaveText("Texts: no consent on record");
    await recorded.getByTestId("waitlist-entry-details").locator("> summary").click();
    await recorded.getByText("Record SMS consent for Recorded Person").click();

    await recorded.getByRole("button", { name: /^record consent$/i }).click();
    await expect(recorded.getByRole("alert")).toContainText("Confirm the person agreed", {
      timeout: 20_000,
    });

    const EVIDENCE = "Agreed by phone with the owner; noted in the intake binder";
    await recorded.getByRole("checkbox", { name: /agreed to texts about this waitlist/i }).check();
    await recorded.getByLabel(/where is the evidence/i).fill(EVIDENCE);
    await recorded.getByRole("radio", { name: /^day not known$/i }).check();
    await recorded.getByRole("button", { name: /^record consent$/i }).click();

    await expect(recorded.getByTestId("sms-consent-status")).toContainText(
      "Texts: consent recorded by the studio on",
      { timeout: 20_000 },
    );
    await expect(recorded.getByTestId("sms-consent-status")).toContainText(
      "they agreed on a day not known",
    );
    await expect(recorded.getByTestId("sms-consent-form")).toHaveCount(0);

    const ownerPractitionerId = await getOwnerPractitionerId(seed.studioId);
    const after = await consentRows(seed.studioId);
    expect(after.find((r) => r.id === recordedId)).toMatchObject({
      phone: "416 555 0171",
      sms_consent_source: "practitioner",
      sms_consent_text_version: null,
      sms_consent_recorded_by_practitioner_id: ownerPractitionerId,
      sms_consent_scope: PRACTITIONER_SMS_CONSENT_SCOPE,
      sms_consent_evidence_ref: EVIDENCE,
      sms_consent_given_on: null,
    });
    expect(after.find((r) => r.id === recordedId)!.sms_consent_at).not.toBeNull();

    const stopped = page.locator(`li[data-entry-id="${stoppedId}"]`);
    await stopped.getByTestId("waitlist-entry-details").locator("> summary").click();
    await stopped.getByText("Record SMS consent for Stopped Person").click();
    await stopped.getByRole("checkbox", { name: /agreed to texts about this waitlist/i }).check();
    await stopped.getByLabel(/where is the evidence/i).fill(EVIDENCE);
    await stopped.getByRole("radio", { name: /^i know the day$/i }).check();
    await stopped.getByLabel(/^day they agreed$/i).fill("2026-03-01");
    await stopped.getByRole("button", { name: /^record consent$/i }).click();
    await expect(stopped.getByRole("alert")).toHaveText(
      "This number replied STOP to Hone texts. Consent can't be recorded for it.",
      { timeout: 20_000 },
    );
    const stoppedRow = (await consentRows(seed.studioId)).find((r) => r.id === stoppedId)!;
    expect(stoppedRow.sms_consent_at).toBeNull();
    expect(stoppedRow.phone).toBe("416 555 0172");
  });

  test("a non-owner practitioner of the same studio is refused", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);
    await sql(
      `insert into public.new_client_waitlist_entries (studio_id, name, email)
       values ($1, 'Hidden Person', $2)`,
      [seed.studioId, email],
    );

    const member = await seedE2eMember(seed);
    await loginByMagicLink(page, member.email);

    await page.goto("/settings/waitlist");
    await expect(
      page.getByText(/only studio owners can see the new-client waitlist/i),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Hidden Person", { exact: true })).toHaveCount(0);
    await expect(page.getByText(email, { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("invitation-booking-summary")).toHaveCount(0);
  });

  test("another studio's owner sees their OWN queue, never this one's", async ({ page }) => {
    const seed = await seedWaitlistStudio();
    const email = canaryEmail(seed.runId);
    await sql(
      `insert into public.new_client_waitlist_entries (studio_id, name, email)
       values ($1, 'Studio A Person', $2)`,
      [seed.studioId, email],
    );

    const other = await seedE2eStudio();
    await sql(
      `insert into public.new_client_waitlist_entries (studio_id, name, email)
       values ($1, 'Studio B Person', $2)`,
      [other.studioId, email],
    );

    await loginAsOwner(page, other);
    await page.goto("/settings/waitlist");

    await expect(page.getByTestId("waitlist-entry-details").getByText("Studio B Person", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Studio A Person", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^Waitlist entries:\s*1$/)).toBeVisible();
  });
});
