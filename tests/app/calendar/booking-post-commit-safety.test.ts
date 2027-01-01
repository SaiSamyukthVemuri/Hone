const cardGate = vi.hoisted(() => ({ mode: null as "test" | null, verify: vi.fn() }));
vi.mock("@/lib/booking/verify-saved-card", () => ({ verifySavedBookingCard: cardGate.verify }));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// PR B Part 4 Item 8 — regression guard for the three defects the adversarial
// review confirmed in the booking action: a post-commit dispatch that could
// falsely fail a committed booking, and two raw-DB-message leaks to the browser.

const ACTIONS = readFileSync(
  join(process.cwd(), "app/(app)/calendar/actions.ts"),
  "utf8",
);

const booking = vi.hoisted(() => ({
  managed: false,
  assignedId: "B",
  assigned: { id: "B", studio_id: "studio", active: true, display_name: "Assigned B", email: "b@example.test" },
  lookupError: false,
  slotError: null as unknown,
  capacityEnabled: true as boolean | null | undefined,
  emptySlots: false,
  onSlotsRead: null as null | (() => void),
  rpcResult: "created",
  rpcError: null as null | { code: string; message?: string },
  role: "owner",
  client: {} as Record<string, unknown>,
  confirmationsOn: true,
  recovered: null as unknown,
  sms: vi.fn(),
  clientEmail: vi.fn(async () => ({ ok: true })),
  practitionerEmail: vi.fn(async () => ({ ok: true })),
  rpc: vi.fn(async () => ({ data: [{ result: booking.rpcResult, appointment_id: "appointment" }], error: booking.rpcError })),
  event: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  practitioner: { id: "A", role: booking.role, active: true, display_name: "Owner A", email: "a@example.test" },
  studio: { booking_all_card_mode: cardGate.mode, studio_managed_appointments: booking.managed, id: "studio", timezone: "America/Toronto", practitioner_capacity_enabled: booking.capacityEnabled,
    default_appointment_duration_minutes: 60, buffer_minutes: 0, send_confirmation_emails: booking.confirmationsOn },
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: booking.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (table: string) => {
  const filters: Record<string, unknown> = {};
  const query: Record<string, unknown> = {
    select: () => query,
    eq: (key: string, value: unknown) => { filters[key] = value; return query; },
    maybeSingle: async () => {
      if (table === "services") return { data: { id: "service", default_duration_minutes: 60 }, error: null };
      if (table === "clients") return { data: booking.client, error: null };
      if (table === "appointments") return { data: { id: "appointment", client_id: "client", practitioner_id: booking.assignedId, starts_at: "2099-01-01T15:00:00.000Z" }, error: null };
      if (booking.lookupError) return { data: null, error: { message: "synthetic private lookup detail" } };
      const assigned = booking.assigned as Record<string, unknown>;
      return { data: Object.entries(filters).every(([k, v]) => assigned[k] === v) ? assigned : null, error: null };
    },
  };
  return query;
} }) }));
vi.mock("@/lib/booking/slots", () => ({ INTERNAL_SLOT_PACKING: {}, getAvailableSlots: async () => { booking.onSlotsRead?.(); if (booking.slotError !== null) throw booking.slotError; return booking.emptySlots ? [] : [{ start: "2099-01-01T15:00:00.000Z", end: "2099-01-01T16:00:00.000Z" }]; } }));
vi.mock("@/lib/booking/appointment-token", () => ({ generateAppointmentToken: () => "synthetic", hashAppointmentToken: () => "hash" }));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "synthetic" }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: booking.event }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://synthetic.example.test" }));
vi.mock("@/lib/intake/queries", () => ({ ensureIntakeForClient: async () => null }));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: booking.clientEmail,
  sendBookingNotificationToPractitioner: booking.practitionerEmail,
  recordEmailAttempt: vi.fn(), logEmailFailure: vi.fn(),
  sendCancellationEmail: vi.fn(), sendPostcareToClient: vi.fn(),
}));
vi.mock("@/lib/email/client-notice", () => ({ clientNotice: () => ({
  recover: async (_proof: unknown, report?: (result: unknown) => void) => {
    if (!booking.recovered) return false;
    report?.(booking.recovered);
    return (booking.recovered as { ok: boolean }).ok;
  },
}) }));
vi.mock("@/lib/sms/send-appointment", () => ({ sendBookingConfirmationSmsToClient: booking.sms }));

import { bookAppointmentForClientAction } from "@/app/(app)/calendar/actions";
import { fetchSlotsForClientBookingAction } from "@/app/(app)/clients/[id]/booking-actions";
import { CLIENT_FALLBACK, LEAKY_CALL_SITE, PRACTITIONER_EMAIL, expectNoPractitionerEmail, renderClientConfirmation } from "../../lib/email/practitioner-name-leak-helpers";

function bookFor(target = "B") {
  const form = new FormData();
  for (const [key, value] of Object.entries({ client_id: "client", service_id: "service", starts_at: "2099-01-01T15:00:00.000Z", practitioner_id: target })) form.set(key, value);
  return bookAppointmentForClientAction(form);
}

beforeEach(() => {
  cardGate.mode = null;
  booking.client = { id: "client", name: "Synthetic Client", email: "client@example.test", phone: null };
  booking.confirmationsOn = true;
  booking.sms.mockReset();
  booking.recovered = null;
  cardGate.verify.mockReset();
  booking.managed = false;
  booking.onSlotsRead = null;
  booking.capacityEnabled = true;
  booking.slotError = null; booking.emptySlots = false; booking.rpcResult = "created"; booking.rpcError = null;
  vi.clearAllMocks(); booking.assignedId = "B"; booking.lookupError = false; booking.role = "owner";
  booking.assigned = { id: "B", studio_id: "studio", active: true, display_name: "Assigned B", email: "b@example.test" };
});

describe("SCH-001 assigned notification context preserves booking actor", () => {
  it("owner A books B: client context and practitioner recipient name B, but audit/authorization actor stays A", async () => {
    expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
    expect(booking.rpc).toHaveBeenCalledWith("create_internal_appointment_v2", expect.objectContaining({ p_actor_practitioner_id: "A", p_target_practitioner_id: "B" }));
    expect(booking.clientEmail).toHaveBeenCalledWith(expect.objectContaining({ practitionerDisplayName: "Assigned B" }));
    expect(booking.practitionerEmail).toHaveBeenCalledWith(expect.objectContaining({ practitionerName: "Assigned B", practitionerEmail: "b@example.test" }));
    expect(booking.event).toHaveBeenCalledWith("appointment_booked");
  });

  it("uses the committed assignment rather than trusting a submitted target for notification", async () => {
    await bookFor("submitted-target");
    expect(booking.practitionerEmail).toHaveBeenCalledWith(expect.objectContaining({ practitionerEmail: "b@example.test" }));
  });

  it.each(["foreign", "inactive", "lookup error", "blank email"])("never falls back to notifying the actor when assigned contact is %s", async (mode) => {
    if (mode === "foreign") booking.assigned.studio_id = "other-studio";
    if (mode === "blank email") booking.assigned.email = "   ";
    if (mode === "inactive") booking.assigned.active = false;
    if (mode === "lookup error") booking.lookupError = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
      expect(booking.clientEmail).not.toHaveBeenCalled();
      expect(booking.practitionerEmail).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic private lookup detail");
    } finally { log.mockRestore(); }
  });

  it.each([["unavailable", "not_sent"], ["closed", "closed"]])("tells staff when the confirmation notice is %s", async (notice, clientEmail) => {
    booking.clientEmail.mockResolvedValueOnce({ ok: false, error: "unknown", retryable: false, notice } as never);
    expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment", clientEmail });
  });

  describe("a client without a confirmed address", () => {
    beforeEach(() => { booking.client = { ...booking.client, email: null, pending_email: "pending@example.test" }; });
    it("keeps the booking and says why no email went out", async () => {
      expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment", clientEmail: "no_address" });
      expect(booking.clientEmail).not.toHaveBeenCalled();
    });
    it("says nothing when the confirmation text went out", async () => {
      booking.sms.mockResolvedValueOnce({ ok: true, messageSid: "synthetic" });
      expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
    });
    it("says nothing when the studio sends no confirmation emails", async () => {
      booking.confirmationsOn = false;
      expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
    });
  });

  it.each([["timed out", { ok: false, error: "timeout", retryable: true }, "unconfirmed"], ["went out", { ok: true }, null]])(
    "tells staff the truth when the fallback confirmation %s", async (_what, delivered, clientEmail) => {
      booking.clientEmail.mockResolvedValueOnce({ ok: false, error: "unknown", retryable: false, notice: "unavailable" } as never);
      booking.recovered = delivered;
      expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment", ...(clientEmail ? { clientEmail } : {}) });
    });

  it("retains self-assigned owner notifications", async () => {
    booking.assignedId = "A";
    booking.assigned = { ...booking.assigned, id: "A", display_name: "Owner A", email: "a@example.test" };
    await bookFor("A");
    expect(booking.practitionerEmail).toHaveBeenCalledWith(expect.objectContaining({ practitionerEmail: "a@example.test" }));
  });
});

describe("booking action — post-commit + safe-error hardening (Item 8)", () => {
  it("the post-commit notification dispatch is fail-open (a throw never fails a committed booking)", () => {
    // dispatchBookingEmails must be wrapped so a throwing helper cannot reject
    // the already-committed booking.
    expect(ACTIONS).toMatch(/try \{\s*\n\s*await dispatchBookingEmails\(/);
    expect(ACTIONS).toMatch(/booking_action_post_commit_error:dispatch:/);
  });

  it("no server action returns a raw Postgres/PostgREST message to the browser", () => {
    // No `error: <x>.message`, no `err.message` returned, no `${...message}` copy.
    expect(ACTIONS.match(/error:\s*[\w?.]*\.message/g) ?? []).toEqual([]);
    expect(ACTIONS.match(/err instanceof Error \? err\.message/g) ?? []).toEqual([]);
    expect(ACTIONS.match(/\$\{[^}]*\.message\}/g) ?? []).toEqual([]);
  });

});

// A booking refused by the billing pause returns its message as text. The owner is told why and where to fix it; staff get
// the neutral wording. The role comes from the server's practitioner, never from the form.
describe("a booking refused while the studio is paused", () => {
  const OWNER_UNPAID = "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";
  const OWNER_CANCELED = "New bookings and chart entries are paused because your Hone subscription was canceled. Open Settings, Subscription to restart it.";
  const STAFF = "Hone can't add new records right now. Please ask the studio owner.";
  it.each([
    ["owner", "subscription_payment_required", OWNER_UNPAID],
    ["owner", "ERROR: subscription_payment_required (P0001)", OWNER_UNPAID],
    ["owner", "subscription_canceled", OWNER_CANCELED],
    ["practitioner", "subscription_payment_required", STAFF],
    ["practitioner", "subscription_canceled", STAFF],
  ])("the %s refused with %s gets the pause message, never a generic error", async (role, message, text) => {
    booking.role = role;
    booking.rpcError = { code: "P0001", message };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await bookFor("A")).toEqual({ ok: false, error: text });
      expect(JSON.stringify(log.mock.calls)).not.toContain(message);
    } finally { log.mockRestore(); }
  });
});

describe("SCH-002 internal submit advisory availability failures", () => {
  it.each(["blockouts", "reservations", "window", "defaults"])("refuses a failed %s preflight even when the ON pre-read command would accept", async (stage) => {
    booking.slotError = new Error(`availability_read_failed:${stage}:PRIVATE_SENTINEL`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await bookFor()).toEqual({ ok: false, error: "Could not create the appointment. Please try again." });
      expect(booking.rpc).not.toHaveBeenCalled();
      expect(booking.clientEmail).not.toHaveBeenCalled(); expect(booking.practitionerEmail).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_SENTINEL");
    } finally { log.mockRestore(); }
  });
  it("preserves authoritative refusal after a successful offered-slot read", async () => {
    booking.rpcResult = "time_unavailable";
    expect(await bookFor()).toMatchObject({ ok: false }); expect(booking.rpc).toHaveBeenCalledTimes(1);
    expect(booking.clientEmail).not.toHaveBeenCalled();
  });
  it.each(["23514", "42501"])("preserves command error %s after a successful offered-slot read", async (code) => {
    booking.rpcError = { code };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try { expect(await bookFor()).toMatchObject({ ok: false }); expect(booking.rpc).toHaveBeenCalledTimes(1); expect(booking.clientEmail).not.toHaveBeenCalled(); }
    finally { log.mockRestore(); }
  });
  it("tells the user a 23P01 refusal overlaps another appointment or a block", async () => {
    booking.rpcError = { code: "23P01" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await bookFor()).toEqual({ ok: false, code: "slot_taken", error: "This time overlaps another appointment or a block. Choose a different time." });
      expect(JSON.stringify(log.mock.calls)).toContain("booking_slot_collision");
    } finally { log.mockRestore(); }
  });
  it("keeps the generic copy for a command error that is not 23P01", async () => {
    booking.rpcError = { code: "23514" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try { expect(await bookFor()).toEqual({ ok: false, error: "Could not create the appointment. Please try again." }); }
    finally { log.mockRestore(); }
  });
  it("refuses successfully read empty slots without calling the command", async () => {
    booking.emptySlots = true;
    expect(await bookFor()).toMatchObject({ ok: false }); expect(booking.rpc).not.toHaveBeenCalled();
  });
  it.each([new Error("unexpected programming error"), "availability_read_failed:blockouts"])("propagates unclassified/non-Error throws without command", async (failure) => {
    booking.slotError = failure;
    await expect(bookFor()).rejects.toBe(failure); expect(booking.rpc).not.toHaveBeenCalled();
  });
});

describe("SCH-002 legacy internal submission retains the app availability boundary", () => {
  it.each([false, null, undefined])("does not defer a failed preflight when capacity is %s, even if the command would accept", async (capacity) => {
    booking.capacityEnabled = capacity;
    const failure = new Error("availability_read_failed:window"); booking.slotError = failure;
    expect(await bookFor()).toEqual({ ok: false, error: "Could not create the appointment. Please try again." });
    expect(booking.rpc).not.toHaveBeenCalled();
    expect(booking.clientEmail).not.toHaveBeenCalled();
    expect(booking.practitionerEmail).not.toHaveBeenCalled();
  });
  it("does not use an ON pre-read as authority if capacity flips OFF before the command", async () => {
    booking.capacityEnabled = true;
    booking.onSlotsRead = () => { booking.capacityEnabled = false; };
    const failure = new Error("availability_read_failed:window"); booking.slotError = failure;
    expect(await bookFor()).toEqual({ ok: false, error: "Could not create the appointment. Please try again." });
    expect(booking.capacityEnabled).toBe(false);
    expect(booking.rpc).not.toHaveBeenCalled();
    expect(booking.clientEmail).not.toHaveBeenCalled();
  });
  it("retains ordinary legacy submission after a successful offered-slot read", async () => {
    booking.capacityEnabled = false;
    expect(await bookFor("A")).toEqual({ ok: true, appointmentId: "appointment" });
    expect(booking.rpc).toHaveBeenCalledWith("create_internal_appointment_v2", expect.objectContaining({ p_actor_practitioner_id: "A", p_target_practitioner_id: "A", p_allow_outside_availability: false }));
  });
});

describe("SCH-002 internal client discovery uses its typed retryable refusal", () => {
  const discover = () => fetchSlotsForClientBookingAction({ serviceId: "service", date: "2099-01-01" });
  it.each(["blockouts", "window", "reservations"])("returns only sanitized failure for unread %s, never available/empty slots", async (stage) => {
    booking.slotError = new Error(`availability_read_failed:${stage}:PRIVATE_SENTINEL`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await discover()).toEqual({ ok: false, error: "Could not load times. Please try again.", code: "could_not_load_times" });
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_SENTINEL"); expect(booking.rpc).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it("retains genuinely empty discovery as successful empty", async () => {
    booking.emptySlots = true;
    expect(await discover()).toEqual({ ok: true, slots: [] }); expect(booking.rpc).not.toHaveBeenCalled();
  });
  it("retains invalid-target refusal before any failing slot read", async () => {
    booking.slotError = new Error("availability_read_failed:window"); booking.onSlotsRead = vi.fn();
    expect(await fetchSlotsForClientBookingAction({ serviceId: "service", date: "2099-01-01", practitionerId: "FOREIGN" })).toEqual({ ok: false, error: "That practitioner isn't available.", code: "invalid_practitioner" });
    expect(booking.onSlotsRead).not.toHaveBeenCalled(); expect(booking.rpc).not.toHaveBeenCalled();
  });
});

describe("staff booking remains available while studio-managed mode is on",()=>{
  it("the authenticated owner still books through the internal command and sends confirmation",async()=>{
    booking.managed=true;
    expect(await bookFor()).toEqual({ok:true,appointmentId:"appointment"});
    expect(booking.rpc).toHaveBeenCalledWith("create_internal_appointment_v2",expect.objectContaining({p_actor_practitioner_id:"A"}));
    expect(booking.clientEmail).toHaveBeenCalledOnce();
  });
});

// HON-48. A blank (or email-shaped) display name never sends the practitioner's
// email address to the client; the client sees "your practitioner" instead. The
// practitioner's OWN notification still reaches their address.
describe("HON-48 internal booking: the client confirmation never names the practitioner by email", () => {
  it.each(LEAKY_CALL_SITE)("display name %s", async (_label, displayName) => {
    booking.assigned = { ...booking.assigned, display_name: displayName as string, email: PRACTITIONER_EMAIL };
    expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
    const payload = (booking.clientEmail.mock.calls as unknown as Array<[Record<string, unknown>]>)[0][0];
    expect(payload.practitionerDisplayName).toBe(CLIENT_FALLBACK);
    expectNoPractitionerEmail(renderClientConfirmation(payload.practitionerDisplayName as string));
    expect(booking.practitionerEmail).toHaveBeenCalledWith(expect.objectContaining({ practitionerEmail: PRACTITIONER_EMAIL }));
  });
});

it("checks a staff booking before any appointment or confirmation and allows a verified retry", async () => {
  cardGate.mode = "test";
  cardGate.verify.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await bookFor()).toMatchObject({ ok: false, error: expect.stringMatching(/authorized card/) });
  expect(booking.rpc).not.toHaveBeenCalled();
  expect(booking.clientEmail).not.toHaveBeenCalled();
  expect(booking.practitionerEmail).not.toHaveBeenCalled();
  expect(await bookFor()).toEqual({ ok: true, appointmentId: "appointment" });
  expect(cardGate.verify.mock.calls).toEqual(Array(2).fill(["studio", "client", "test"]));
  expect(booking.rpc).toHaveBeenCalledTimes(1);
});
