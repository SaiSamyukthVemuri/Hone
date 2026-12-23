import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  sent: [] as { subject: string; html: string; text: string }[],
  built: [] as { subject: string; html: string; text: string }[],
  failRender: false,
  resolverCalls: 0,
  missing: null as "column" | "tables" | null,
}));
const MISSING_COLUMN = { code: "42703", message: "column studios.email_templates_activated_at does not exist" };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: [string, unknown][] = [];
      let columns = "";
      const failure = () => {
        if (state.missing === "column" && table === "studios" && columns.includes("email_templates_activated_at")) return MISSING_COLUMN;
        if (state.missing === "tables" && table.startsWith("studio_email_")) return { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` };
        return null;
      };
      const q = {
        select: (c: string) => ((columns = c), q),
        eq: (col: string, val: unknown) => (filters.push([col, val]), q),
        maybeSingle: async () => failure() ? { data: null, error: failure() } : ({ data: (state.tables[table] ?? []).find((r) => filters.every(([c, v]) => r[c] === v)) ?? null, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/email/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/client")>()),
  getResendTransport: () => ({
    emails: {
      send: async (p: { subject: string; html: string; text: string }) => {
        state.sent.push({ subject: p.subject, html: p.html, text: p.text });
        return { data: { id: "msg_1" }, error: null };
      },
    },
  }),
}));
vi.mock("@/lib/email/render/render", async (orig) => {
  const real = await orig<typeof import("@/lib/email/render/render")>();
  return { ...real, renderEmail: (...a: Parameters<typeof real.renderEmail>) => { if (state.failRender) throw new Error("render broke"); return real.renderEmail(...a); } };
});
vi.mock("@/lib/email/render/send-resolver", async (orig) => {
  const real = await orig<typeof import("@/lib/email/render/send-resolver")>();
  return { ...real, resolveClientEmail: (input: Parameters<typeof real.resolveClientEmail>[0]) => { state.resolverCalls += 1; state.built.push(input.fallback); return real.resolveClientEmail(input); } };
});

const appt = await import("@/lib/email/send-appointment");
const { sendWaitlistInvitationEmail, sendWaitlistRecipientProofEmail } = await import("@/lib/waitlist/delivery/send");
const { portalMessageEmail } = await import("@/lib/email/render/send-paths");
const { notifyAppointmentMoved } = await import("@/lib/email/notify-appointment-moved");
const { createAdminClient } = await import("@/lib/supabase/admin-server");
const { TEMPLATES } = await import("@/lib/email/render/registry");
const { resolveTheme } = await import("@/lib/email/render/designs");
const { sendStudioContact } = await import("@/lib/email/render/send-data");
type Key = import("@/lib/email/render/registry").TemplateKey;

const STUDIO_ID = "11111111-1111-4111-8111-111111111111";
const APPT_ID = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://app.example";
const studio = {
  id: STUDIO_ID, name: "Sample Studio", slug: "sample-studio", timezone: "America/Toronto", address: "1 Sample Street, Toronto, ON",
  address_visibility: "always", owner_email: "owner@sample.example", postcare_contact_email: null, client_portal_enabled: true,
  client_cancellation_enabled: true, client_reschedule_enabled: true, studio_managed_appointments: false,
} as never;
const start = new Date("2026-12-20T15:00:00Z");
const appointment = { id: APPT_ID, client_id: "c-1", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3_600_000).toISOString(), duration_minutes: 60 } as never;
const CANCEL = `${ORIGIN}/cancel/tok_cancel`;
const RESCHEDULE = `${ORIGIN}/reschedule/tok_resched`;
const INTAKE = `${ORIGIN}/intake/tok_intake`;
const CLAIM = `${ORIGIN}/invitation/tok_claim`;
const PORTAL = `${ORIGIN}/portal/login?studio=sample-studio`;
const reminder = { appointment, service: { name: "Electrolysis", default_duration_minutes: 60, pre_care_instructions: null }, studio, practitionerDisplayName: "Avery", clientName: "Jordan Sample", clientEmail: "client@harness.local", cancellationUrl: CANCEL, rescheduleUrl: RESCHEDULE, treatmentTimeLine: null, intakeUrl: INTAKE };

type Path = { key: Key; link: string | null; run: () => Promise<{ subject: string; html: string; text: string }> };
const last = () => state.sent.at(-1)!;
const bytes = ({ subject, html, text }: { subject: string; html: string; text: string }) => ({ subject, html, text });
const PATHS: Record<string, Path> = {
  "booking confirmation": { key: "booking_confirmation", link: RESCHEDULE, run: async () => (await appt.sendBookingConfirmationToClient({ ...reminder, appBaseUrl: ORIGIN }), last()) },
  "24-hour reminder": { key: "appointment_reminder", link: RESCHEDULE, run: async () => (await appt.send24hReminderToClient(reminder), last()) },
  "2-hour reminder": { key: "appointment_reminder", link: RESCHEDULE, run: async () => (await appt.send2hReminderToClient(reminder), last()) },
  "studio cancel": { key: "appointment_cancelled", link: null, run: async () => (await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan", clientName: "Jordan Sample", studio, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: null, isClient: true, appointmentId: APPT_ID }), last()) },
  "intake reminder": { key: "intake_reminder", link: INTAKE, run: async () => (await appt.sendIntakeReminderToClient({ studioId: STUDIO_ID, kind: "24h", clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery", timezone: "America/Toronto", intakeUrl: INTAKE, appointmentId: APPT_ID }), last()) },
  "intake request": { key: "intake_request", link: INTAKE, run: async () => (await appt.sendIntakeUpdateRequestToClient({ studioId: STUDIO_ID, clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), intakeUrl: INTAKE, intakeId: "33333333-3333-4333-8333-333333333333" }), last()) },
  "missed appointment": { key: "appointment_missed", link: null, run: async () => (await appt.sendNoShowFollowupToClient({ clientName: "Jordan Sample", clientEmail: "client@harness.local", studio, rebookUrl: `${ORIGIN}/book/sample-studio`, appointmentId: APPT_ID }), last()) },
  "staff move": { key: "appointment_rescheduled", link: null, run: async () => (expect(await notifyAppointmentMoved(createAdminClient() as never, { appointmentId: APPT_ID, studioId: STUDIO_ID, appOrigin: ORIGIN, resultKind: "moved" })).toBe("sent"), last()) },
  "waitlist invitation": {
    key: "waitlist_invitation", link: CLAIM,
    run: async () => {
      await sendWaitlistInvitationEmail({
        studio: { id: STUDIO_ID, name: "Sample Studio", timezone: "America/Toronto" }, invitationId: "44444444-4444-4444-8444-444444444444", recipientEmail: "client@harness.local",
        invitationUrl: CLAIM, issuedAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 48 * 3_600_000),
        transport: { emails: { send: async (p: { subject: string; html: string; text: string }) => (state.sent.push({ subject: p.subject, html: p.html, text: p.text }), { data: { id: "msg_2" }, error: null }) } } as never,
      });
      return last();
    },
  },
  "portal message": { key: "portal_message", link: PORTAL, run: async () => bytes(await portalMessageEmail({ id: STUDIO_ID, name: "Sample Studio", timezone: "America/Toronto" }, PORTAL)) },
};

function publish(key: Key, subject: string, activated = true) {
  state.tables.studios = [{ id: STUDIO_ID, email_templates_activated_at: activated ? "2026-12-17T00:00:00Z" : null }];
  state.tables.studio_email_template_versions = [{ studio_id: STUDIO_ID, template_key: key, state: "published", version: 3, content: { ...TEMPLATES[key].defaultContent(), subject: [{ type: "text", text: subject }] }, branding_override: null }];
  state.tables.studio_email_branding = [{ studio_id: STUDIO_ID, settings: { designKey: "botanical" }, logo_path: null }];
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", ORIGIN);
  vi.stubEnv("RESEND_API_KEY", "re_test_capture_only");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "capture-test-signing-secret-0123456789abcdef");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  state.sent.length = 0;
  state.built.length = 0;
  state.failRender = false;
  state.resolverCalls = 0;
  state.missing = null;
  state.tables = {
    appointments: [{ id: APPT_ID, studio_id: STUDIO_ID, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3_600_000).toISOString(), duration_minutes: 60, client: { name: "Jordan Sample", email: "client@harness.local" }, service: { name: "Electrolysis" }, studio: { name: "Sample Studio", timezone: "America/Toronto", address: null, owner_email: "owner@sample.example", postcare_contact_email: null }, practitioner: { display_name: "Avery" } }],
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(Object.entries(PATHS))("%s", (_name, path) => {
  it("sends the code email byte for byte while the studio is not activated", async () => {
    publish(path.key, "Owner wording", false);
    const sent = await path.run();
    expect(state.resolverCalls).toBe(1);
    expect(sent).toEqual(state.built.at(-1));
  });

  it("sends the owner's published wording once activated, with the secure link exact", async () => {
    publish(path.key, "Owner wording for this email");
    const sent = await path.run();
    expect(sent.subject.startsWith("Owner wording for this email")).toBe(true);
    expect(sent.html).not.toBe(state.built.at(-1)!.html);
    if (path.link) {
      expect(sent.html).toContain(`href="${path.link.replace(/&/g, "&amp;")}"`);
      expect(sent.text).toContain(path.link);
    }
  });

  it("sends the code email byte for byte before the migration adds the switch or the tables", async () => {
    for (const missing of ["column", "tables"] as const) {
      publish(path.key, "Owner wording");
      state.missing = missing;
      const sent = await path.run();
      expect(sent, missing).toEqual(state.built.at(-1));
      expect(sent.subject, missing).not.toContain("Owner wording");
    }
  });

  it("falls back to the code email when the published version fails to render", async () => {
    publish(path.key, "Owner wording");
    state.failRender = true;
    expect(await path.run()).toEqual(state.built.at(-1));
  });
});

describe("emails Hone owns stay off the resolver", () => {
  it("the waitlist confirmation code never reads a studio template", async () => {
    publish("waitlist_invitation", "Owner wording");
    await sendWaitlistRecipientProofEmail({
      studio: { id: STUDIO_ID, name: "Sample Studio", timezone: "America/Toronto" }, invitationId: "44444444-4444-4444-8444-444444444444", recipientEmail: "client@harness.local",
      challengeId: "55555555-5555-4555-8555-555555555555", code: "123456", issuedAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 600_000), action: "book",
      transport: { emails: { send: async () => ({ data: { id: "m" }, error: null }) } } as never,
    });
    expect(state.resolverCalls).toBe(0);
  });

  it("no locked or system email module imports the resolver", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["lib/email/render/locked.ts", "lib/email/render/system.ts", "lib/email/templates/portal-magic-link.ts", "lib/email/templates/waitlist-recipient-proof.ts", "lib/email/templates/invitation.ts", "lib/email/templates/studio-welcome.ts", "app/portal/login/actions.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/send-resolver|send-paths/);
    }
  });
});

describe("a first visit booked with an existing client's email", () => {
  const ASK = "Already a client of Sample Studio? Sign in to your client portal with this email and this visit moves to your account";
  const confirm = (returningClientMatch: boolean) => appt.sendBookingConfirmationToClient({ ...reminder, appBaseUrl: ORIGIN, returningClientMatch });

  it("a published confirmation keeps the sign-in line that moves the visit to their account", async () => {
    publish("booking_confirmation", "Owner wording");
    await confirm(true);
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain(`${ASK}:\n${PORTAL}`);
    expect(last().html).toContain("with this email and this visit moves to your account.");
    expect(last().text.split(PORTAL)).toHaveLength(2);
  });

  it("keeps it even when the owner hid or removed the portal section, before the sign-off", async () => {
    const sections = TEMPLATES.booking_confirmation.defaultContent().sections;
    for (const kept of [sections.map((s) => (s.kind === "portal" ? { ...s, hidden: true } : s)), sections.filter((s) => s.kind !== "portal")]) {
      publish("booking_confirmation", "Owner wording");
      state.tables.studio_email_template_versions[0].content = { ...TEMPLATES.booking_confirmation.defaultContent(), sections: kept, subject: [{ type: "text", text: "Owner wording" }] };
      await confirm(true);
      expect(last().subject.startsWith("Owner wording")).toBe(true);
      expect(last().text).toContain(ASK);
    }
  });

  it("every other published confirmation keeps the owner's portal wording", async () => {
    publish("booking_confirmation", "Owner wording");
    await confirm(false);
    expect(last().text).not.toContain("Already a client of");
    expect(last().text).toContain("Your appointments, forms and care instructions are in your secure client portal.");
  });
});

describe("published templates carry the real facts of each path", () => {
  const ADDRESS = "1 Sample Street, Toronto, ON";
  function publishWith(key: Key, body: string, fields: string[]) {
    publish(key, "Owner wording");
    const content = { ...TEMPLATES[key].defaultContent(), subject: [{ type: "text" as const, text: "Owner wording" }] };
    const [hero, ...rest] = content.sections;
    content.sections = [hero, { id: "facts", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: body }, ...fields.map((f) => ({ type: "field" as const, key: f as never }))] }] }, ...rest];
    state.tables.studio_email_template_versions[0].content = content;
  }

  it("keeps a booking-page-only address out of cancellation and portal emails", async () => {
    const hidden = { ...(studio as object), address_visibility: "booking_page" } as never;
    publishWith("appointment_cancelled", "Address: ", ["studio.address"]);
    await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan", clientName: "Jordan Sample", studio: hidden, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: null, isClient: true, appointmentId: APPT_ID });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).not.toContain(ADDRESS);
    publishWith("portal_message", "Address: ", ["studio.address"]);
    const portal = await portalMessageEmail({ ...(hidden as object), id: STUDIO_ID } as never, PORTAL);
    expect(portal.subject.startsWith("Owner wording")).toBe(true);
    expect(portal.text).not.toContain(ADDRESS);
  });

  it("an intake reminder states the real end time and length", async () => {
    publishWith("intake_reminder", "Length: ", ["appointment.duration"]);
    await appt.sendIntakeReminderToClient({ studioId: STUDIO_ID, kind: "24h", clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery", timezone: "America/Toronto", intakeUrl: INTAKE, appointmentId: APPT_ID });
    expect(last().text).toMatch(/Length: (60 minutes|1 hour)/);
    expect(last().text).not.toContain("0 minutes");
  });

  it("intake request and reminder emails can give the studio's contact email and email-visible address", async () => {
    publishWith("intake_request", "Help: ", ["studio.email"]);
    await appt.sendIntakeUpdateRequestToClient({ studioId: STUDIO_ID, clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), intakeUrl: INTAKE, intakeId: APPT_ID });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Help: owner@sample.example");
    const reminder = { studioId: STUDIO_ID, kind: "24h" as const, clientEmail: "client@harness.local", studioName: "Sample Studio", startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery", timezone: "America/Toronto", intakeUrl: INTAKE, appointmentId: APPT_ID };
    publishWith("intake_reminder", "Where: ", ["studio.address"]);
    await appt.sendIntakeReminderToClient({ ...reminder, studioContact: sendStudioContact(studio) });
    expect(last().text).toContain(`Where: ${ADDRESS}`);
    await appt.sendIntakeReminderToClient({ ...reminder, studioContact: sendStudioContact({ ...(studio as object), address_visibility: "booking_page" }) });
    expect(last().text).not.toContain(ADDRESS);
  });

  it("a published cancellation greets the client by their preferred name", async () => {
    publishWith("appointment_cancelled", "Hello ", ["client.firstName"]);
    const row = { id: APPT_ID, studio_id: STUDIO_ID, client: { name: "Jordan Sample", preferred_name: "Fern" } };
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: row, error: null });
    const res = await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan Sample", clientName: "Jordan Sample", studio: studio as never, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: null, isClient: true, appointmentId: APPT_ID, nameReader: { from: () => q } });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(res).toMatchObject({ ok: true });
    expect(last().text).toContain("Hello Fern");
    expect(last().text).not.toContain("Hello Jordan");
  });

  it("a published cancellation carries the reason staff gave, escaped", async () => {
    publishWith("appointment_cancelled", "Hello ", ["client.firstName"]);
    await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan Sample", clientName: "Jordan Sample", studio: studio as never, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: "Closed for <snow>", isClient: true, appointmentId: APPT_ID });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Reason: Closed for <snow>");
    expect(last().html).toContain("Reason: Closed for &lt;snow&gt;");
  });

  it("a published cancellation names the appointment's practitioner", async () => {
    publishWith("appointment_cancelled", "Hello ", ["client.firstName"]);
    await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan Sample", clientName: "Jordan Sample", studio: studio as never, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: null, isClient: true, appointmentId: APPT_ID, practitionerName: "Robin" });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("with Robin");
  });

  it("a published waitlist invitation greets the waitlist entry by name", async () => {
    publishWith("waitlist_invitation", "Hello ", ["client.firstName"]);
    await sendWaitlistInvitationEmail({
      studio: { id: STUDIO_ID, name: "Sample Studio", timezone: "America/Toronto" }, invitationId: "44444444-4444-4444-8444-444444444444", recipientEmail: "client@harness.local", recipientName: "Jordan Sample",
      invitationUrl: CLAIM, issuedAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 48 * 3_600_000),
      transport: { emails: { send: async (p: { subject: string; html: string; text: string }) => (state.sent.push({ subject: p.subject, html: p.html, text: p.text }), { data: { id: "msg_3" }, error: null }) } } as never,
    });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Hello Jordan");
  });

  it("a published cancellation with no reason shows no reason line", async () => {
    publishWith("appointment_cancelled", "Hello ", ["client.firstName"]);
    await appt.sendCancellationEmail({ to: "client@harness.local", recipientName: "Jordan Sample", clientName: "Jordan Sample", studio: studio as never, serviceName: "Electrolysis", durationMinutes: 60, startsAt: start, actorName: "Avery", actorRole: "owner", reason: "   ", isClient: true, appointmentId: APPT_ID });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).not.toContain("Reason:");
  });

  it.each([["24h", "send24hReminderToClient"], ["2h", "send2hReminderToClient"]] as const)("a published %s reminder greets the client by their preferred name", async (_kind, fn) => {
    publishWith("appointment_reminder", "Hello ", ["client.firstName"]);
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: { id: "client-1", studio_id: STUDIO_ID, name: "Jordan Sample", preferred_name: "Fern" }, error: null });
    const appointment = { id: APPT_ID, client_id: "client-1", studio_id: STUDIO_ID, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3_600_000).toISOString(), duration_minutes: 60 };
    await appt[fn]({ appointment, service: null, studio, practitionerDisplayName: null, clientName: "Jordan Sample", clientEmail: "client@harness.local", cancellationUrl: `${ORIGIN}/cancel/t`, rescheduleUrl: null, treatmentTimeLine: null, nameReader: { from: () => q } } as never);
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Hello Fern");
    expect(last().text).not.toContain("Hello Jordan");
  });

  function fernReader() {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: { id: "client-1", studio_id: STUDIO_ID, name: "Jordan Sample", preferred_name: "Fern" }, error: null });
    return { from: () => q };
  }
  const recipient = () => ({ clientId: "client-1", storedName: "Jordan Sample", nameReader: fernReader() });

  it("a published intake request greets the client by their preferred name", async () => {
    publishWith("intake_request", "Hello ", ["client.firstName"]);
    await appt.sendIntakeUpdateRequestToClient({ studioId: STUDIO_ID, clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), intakeUrl: INTAKE, intakeId: "33333333-3333-4333-8333-333333333333", recipient: recipient() });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Hello Fern");
  });

  it("a published intake reminder greets the client by their preferred name", async () => {
    publishWith("intake_reminder", "Hello ", ["client.firstName"]);
    await appt.sendIntakeReminderToClient({ studioId: STUDIO_ID, kind: "24h", clientEmail: "client@harness.local", studioName: "Sample Studio", studioContact: sendStudioContact(studio), startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery", timezone: "America/Toronto", intakeUrl: INTAKE, appointmentId: APPT_ID, recipient: recipient() });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain("Hello Fern");
  });

  it("a published portal message greets the client by their preferred name", async () => {
    publishWith("portal_message", "Hello ", ["client.firstName"]);
    const email = await portalMessageEmail({ id: STUDIO_ID, name: "Sample Studio", timezone: "America/Toronto" }, PORTAL, undefined, recipient());
    expect(email.subject.startsWith("Owner wording")).toBe(true);
    expect(email.text).toContain("Hello Fern");
  });

  const TT = "Treatment time so far: 45m · This will be session 2.";
  it("a published booking confirmation keeps the studio's treatment-time line", async () => {
    publish("booking_confirmation", "Owner wording");
    await appt.sendBookingConfirmationToClient({ ...reminder, treatmentTimeLine: TT, appBaseUrl: ORIGIN });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain(TT);
    expect(last().html).toContain(`font-family:Georgia, serif; font-style:italic; color:${resolveTheme({ studioName: "Sample Studio", global: { designKey: "botanical" } }).heroText};">${TT}</p>`);
  });

  it.each([["24h", "send24hReminderToClient"], ["2h", "send2hReminderToClient"]] as const)("a published %s reminder keeps the studio's treatment-time line", async (_kind, fn) => {
    publish("appointment_reminder", "Owner wording");
    await appt[fn]({ ...reminder, treatmentTimeLine: TT });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).toContain(TT);
  });

  it("a published confirmation or reminder has no treatment-time line when the studio has it off", async () => {
    publish("booking_confirmation", "Owner wording");
    await appt.sendBookingConfirmationToClient({ ...reminder, treatmentTimeLine: null, appBaseUrl: ORIGIN });
    expect(last().text).not.toContain("Treatment time");
    publish("appointment_reminder", "Owner wording");
    await appt.send24hReminderToClient({ ...reminder, treatmentTimeLine: null });
    expect(last().subject.startsWith("Owner wording")).toBe(true);
    expect(last().text).not.toContain("Treatment time");
  });

  it("a missed-appointment email can name the appointment it is about", async () => {
    publishWith("appointment_missed", "You missed: ", ["appointment.service"]);
    await appt.sendNoShowFollowupToClient({ clientName: "Jordan Sample", clientEmail: "client@harness.local", studio, rebookUrl: `${ORIGIN}/book/sample-studio`, appointmentId: APPT_ID, appointment: { startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), durationMinutes: 60, serviceName: "Electrolysis", practitionerName: "Avery" } });
    expect(last().text).toContain("You missed: Electrolysis");
  });
});
