// HON-311 email 1 wiring: the public cancel action asks for the client confirmation exactly once, only on a real
// cancellation, and nothing about it changes the owner email or its "unconfirmed" outcome. The action is real; the
// database, rate limiter, token helpers and both email senders are faked. Synthetic data only.

import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "raw-url-token";
const APPT = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const SERVICE = "44444444-4444-4444-8444-444444444444";
// 2026-11-09 19:30 UTC is 2:30 PM in New York (EST).
const STARTS_AT = "2026-11-09T19:30:00.000Z";
const OWNER_A = "bbbbbbbb-0000-4000-8000-00000000000a";

type Insert = Record<string, unknown>;
const inserts: Insert[] = [];
const rpcCalls: string[] = [];
const alerts: unknown[] = [];

const scenario = {
  cancelResult: "cancelled" as string,
  rpcStudioId: STUDIO as string | null,
  // The old joined read (appointments + studios(*) + clients(name)) returns nothing.
  joinedReadNull: false,
  // The new minimal reads return nothing.
  appointmentReadNull: false,
  clientReadNull: false,
  serviceReadNull: false,
  studioReadNull: false,
  seenKeys: new Set<string>(),
  // the appointment's committed cancelled_at (a restore clears it; the next cancel stamps a new one)
  cancelledAt: "2026-11-08T15:00:00.123456+00:00" as string | null,
  // active owners of the studio (ids), and the active actor's display name for staff cancels
  owners: [OWNER_A] as string[],
  // emails of the studio's active owners, as the owner-email read sees them
  ownerEmails: ["owner-a@example.invalid"] as string[],
  ownerEmailReadError: false,
  ownersError: false,
  // the staff member has no display name, only an email
  actorNoName: false,
  // the insert completes only after this many ms (proves the writer waits for it)
  insertDelayMs: 0,
};

function studioRow() {
  return { id: STUDIO, name: "Test Studio", slug: "test-studio", timezone: "America/New_York", cancellation_policy_text: null, no_show_policy_text: null, send_confirmation_emails: false };
}

function makeQuery(table: string) {
  let columns = "";
  let pending: Insert | null = null;
  const chain = {
    select(value: string) { columns = value; return chain; },
    eq() { return chain; },
    insert(row: Insert) {
      pending = row;
      return chain;
    },
    then(resolve: (v: { error: { code: string } | null }) => void) {
      if (table === "practitioners" && columns === "id") {
        return resolve(
          (scenario.ownersError ? { data: null, error: { code: "XX000", message: "PRIVATE owner read" } } : { data: scenario.owners.map((id) => ({ id })), error: null }) as never,
        );
      }
      if (table === "practitioners" && columns === "display_name, email") {
        // The plural read: every active owner's row, or a read error when the scenario says so.
        return resolve(
          (scenario.ownerEmailReadError
            ? { data: null, error: { code: "XX000", message: "PRIVATE owner read" } }
            : { data: scenario.ownerEmails.map((email) => ({ display_name: "Synthetic owner", email })), error: null }) as never,
        );
      }
      if (table !== "practitioner_notifications" || !pending) return resolve({ error: null });
      if (scenario.insertDelayMs > 0) {
        const row = pending;
        return void setTimeout(() => {
          inserts.push(row);
          resolve({ error: null });
        }, scenario.insertDelayMs);
      }
      const key = typeof pending.dedupe_key === "string" ? pending.dedupe_key : null;
      if (key && scenario.seenKeys.has(key)) return resolve({ error: { code: "23505" } });
      if (key) scenario.seenKeys.add(key);
      inserts.push(pending);
      return resolve({ error: null });
    },
    async maybeSingle() {
      if (table === "appointments") {
        if (columns.includes("studio:studios")) {
          return scenario.joinedReadNull
            ? { data: null, error: null }
            : { data: { studio_id: STUDIO, client_id: CLIENT, practitioner_id: null, starts_at: STARTS_AT, duration_minutes: 45, cancelled_at: scenario.cancelledAt, service: { name: "Full Face" }, studio: studioRow(), client: { name: "Test Client" } }, error: null };
        }
        if (columns.startsWith("studio_id, client_id")) {
          return scenario.appointmentReadNull
            ? { data: null, error: null }
            : { data: { studio_id: STUDIO, client_id: CLIENT, practitioner_id: null, starts_at: STARTS_AT, service_id: SERVICE, cancelled_at: scenario.cancelledAt }, error: null };
        }
        return { data: { id: APPT, studio_id: STUDIO, client_id: CLIENT, practitioner_id: null, status: "confirmed", starts_at: STARTS_AT, duration_minutes: 45, cancellation_token_hash: "a".repeat(64), studio: studioRow(), service: { name: "Full Face", modality: "electrolysis", price_cents: 9000 }, client: { name: "Test Client" } }, error: null };
      }
      if (table === "clients") return { data: scenario.clientReadNull ? null : { name: "Test Client" }, error: null };
      if (table === "services") return { data: scenario.serviceReadNull ? null : { name: "Full Face" }, error: null };
      // Only the bell's own timezone read is emptied; the self-service gate reads the full studio row.
      if (table === "studios") return { data: scenario.studioReadNull && columns === "timezone" ? null : studioRow(), error: null };
      if (table === "practitioners" && columns === "display_name") return { data: { display_name: scenario.actorNoName ? null : "Syn Staff" }, error: null };
      return { data: null, error: null };
    },
    async single() { return chain.maybeSingle(); },
  };
  return chain;
}

const admin = {
  from(table: string) { return makeQuery(table); },
  async rpc(fn: string) {
    rpcCalls.push(fn);
    return { data: [{ result: scenario.cancelResult, appointment_id: APPT, studio_id: scenario.rpcStudioId }], error: null };
  },
};

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }), RATE_LIMIT_MESSAGE: "rate limited" }));
vi.mock("@/lib/booking/appointment-token", () => ({ hashAppointmentToken: () => "a".repeat(64) }));
vi.mock("@/lib/booking/tokens", () => ({ verifyCancellationToken: () => ({ ok: false, error: "invalid" }) }));
const emails: Array<{ to: string }> = [];
const failFor = new Set<string>();
vi.mock("@/lib/email/send-appointment", () => ({ sendCancellationEmail: async (p: { to: string }) => { emails.push({ to: p.to }); return failFor.has(p.to) ? { ok: false, error: "x", retryable: true } : { ok: true }; } }));
const confirmations: Array<Record<string, unknown>> = [];
const confirm = { mode: "sent" as "sent" | "throw" | "refused" | "unconfirmed" | "disabled" | "no_email" };
vi.mock("@/lib/email/client-cancel-confirmation", () => ({
  sendClientSelfCancelConfirmation: async (a: Record<string, unknown>) => {
    confirmations.push(a);
    if (confirm.mode === "throw") throw new Error("PRIVATE transport failure");
    return confirm.mode;
  },
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: unknown) => { alerts.push(a); } }));

const { publicCancelAppointmentAction } = await import("@/app/cancel/[token]/actions");

function cancelForm(): FormData {
  const fd = new FormData();
  fd.set("token", TOKEN);
  fd.set("presented_policy_hash", "b".repeat(64));
  return fd;
}

beforeEach(() => {
  inserts.length = 0;
  rpcCalls.length = 0;
  alerts.length = 0;
  emails.length = 0;
  failFor.clear();
  confirmations.length = 0;
  confirm.mode = "sent";
  Object.assign(scenario, { cancelResult: "cancelled", owners: [OWNER_A], ownerEmails: ["owner-a@example.invalid"], ownerEmailReadError: false, seenKeys: new Set<string>() });
});

describe("client self-cancel confirmation: wiring in the public cancel action", () => {
  it("a real cancellation asks for exactly one client confirmation, for this appointment, client and cancellation", async () => {
    const r = await publicCancelAppointmentAction(cancelForm());
    expect(r).toEqual({ ok: true });
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({ appointmentId: APPT, clientId: CLIENT, cancelledAt: scenario.cancelledAt, serviceName: "Full Face", durationMinutes: 45 });
    expect((confirmations[0].studio as { id: string }).id).toBe(STUDIO);
    expect(emails.map((e) => e.to)).toEqual(["owner-a@example.invalid"]);
  });

  it("a replayed link (already cancelled), a refusal or a policy change asks for nothing", async () => {
    for (const result of ["already_cancelled", "not_cancelable", "policy_changed", "ack_required", "cancellation_disabled", "invalid_token"]) {
      scenario.cancelResult = result;
      await publicCancelAppointmentAction(cancelForm());
    }
    expect(confirmations).toEqual([]);
  });

  it("a client send that throws does not fail the cancel or change the owner outcome, and logs nothing private", async () => {
    confirm.mode = "throw";
    const r = await publicCancelAppointmentAction(cancelForm());
    expect(r).toEqual({ ok: true });
    expect(emails).toHaveLength(1);
    expect(JSON.stringify(alerts)).not.toMatch(/PRIVATE/);
  });

  it.each([["refused", "refused"], ["unconfirmed", "unconfirmed"], ["throw", "exception"]] as const)("a client confirmation that is %s raises one alert naming the appointment, and the cancel still succeeds", async (mode, outcome) => {
    confirm.mode = mode;
    expect(await publicCancelAppointmentAction(cancelForm())).toEqual({ ok: true });
    expect(alerts).toEqual([expect.objectContaining({
      severity: "warning", event: "client_cancel_confirmation_unconfirmed", studioId: STUDIO, appointmentId: APPT,
      safeDetails: { channel: "email", recipient_role: "client", outcome },
    })]);
  });

  it.each(["sent", "disabled", "no_email"] as const)("a client confirmation that is %s raises no alert", async (mode) => {
    confirm.mode = mode;
    await publicCancelAppointmentAction(cancelForm());
    expect(alerts).toEqual([]);
  });

  it("the owner email failing does not stop the client confirmation", async () => {
    failFor.add("owner-a@example.invalid");
    const r = await publicCancelAppointmentAction(cancelForm());
    expect(r).toEqual({ ok: true, notification: "unconfirmed" });
    expect(confirmations).toHaveLength(1);
  });

  it("an unreadable appointment read sends no client confirmation", async () => {
    scenario.joinedReadNull = true;
    await publicCancelAppointmentAction(cancelForm());
    expect(confirmations).toEqual([]);
    scenario.joinedReadNull = false;
  });
});
