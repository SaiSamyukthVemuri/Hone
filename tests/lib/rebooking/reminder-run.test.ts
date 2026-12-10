import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { runRebookingReminders } from "@/lib/rebooking/reminder-run";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const APPT = "33333333-3333-4333-8333-333333333333";

type Call = { op: string; args: unknown };

function fakeAdmin(opts: {
  studios: Array<Record<string, unknown>>;
  due?: Array<{ appointment_id: string; client_id: string }>;
  claim?: boolean;
  email?: string | null;
}) {
  const calls: Call[] = [];
  const filters: string[] = [];
  const admin = {
    from(table: string) {
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filters.push(`${table}.${c}=${String(v)}`);
          return q;
        },
        order: () => q,
        limit: async () => ({ data: table === "studios" ? opts.studios : [], error: null }),
        maybeSingle: async () => ({ data: { email: opts.email === undefined ? "success+c@harness.local" : opts.email }, error: null }),
      };
      return q;
    },
    async rpc(name: string, args: unknown) {
      calls.push({ op: name, args });
      if (name === "list_due_rebooking_reminders") return { data: opts.due ?? [], error: null };
      if (name === "claim_email_send") return { data: opts.claim ?? true, error: null };
      return { data: null, error: null };
    },
  };
  return { admin: admin as never, calls, filters };
}

const studioRow = { id: STUDIO, name: "Maple Electrolysis", slug: "maple", owner_email: "owner@example.test", postcare_contact_email: null };

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(40);
});

describe("runRebookingReminders", () => {
  it("reads only studios with the setting on, and sends nothing when none is on", async () => {
    const send = vi.fn();
    const f = fakeAdmin({ studios: [] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.filters).toContain("studios.send_rebooking_reminders=true");
    expect(send).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
    expect(out).toEqual({ ok: true, studios: 0, sent: 0, failed: 0, skipped: 0 });
  });

  it("does not send when another run holds the claim", async () => {
    const send = vi.fn();
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }], claim: false });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(send).not.toHaveBeenCalled();
    expect(f.calls.map((c) => c.op)).toEqual(["list_due_rebooking_reminders", "claim_email_send"]);
    expect(out.skipped).toBe(1);
  });

  it("claims on the last-visit appointment, sends the studio's reminder, and records success", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "m" });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls).toEqual([
      { op: "list_due_rebooking_reminders", args: { p_studio_id: STUDIO, p_limit: 100 } },
      { op: "claim_email_send", args: { p_appointment_id: APPT, p_email_type: "rebooking_reminder" } },
      { op: "record_email_result", args: { p_appointment_id: APPT, p_email_type: "rebooking_reminder", p_success: true } },
    ]);
    expect(f.filters).toEqual(expect.arrayContaining([`clients.id=${CLIENT}`, `clients.studio_id=${STUDIO}`]));
    const input = send.mock.calls[0][0];
    expect(input.to).toBe("success+c@harness.local");
    expect(input.subject).toBe("Time to book your next visit at Maple Electrolysis");
    expect(input.text).toContain("https://app.test/book/maple\n");
    expect(input.text).toMatch(/https:\/\/app\.test\/email-opt-out\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    expect(input.studioIdentity).toEqual({ displayName: "Maple Electrolysis", replyTo: "owner@example.test" });
    expect(out).toEqual({ ok: true, studios: 1, sent: 1, failed: 0, skipped: 0 });
  });

  it("records a failed send so the claim is released for a later retry", async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, error: "provider_unavailable", retryable: true });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls.at(-1)).toEqual({ op: "record_email_result", args: { p_appointment_id: APPT, p_email_type: "rebooking_reminder", p_success: false } });
    expect(out.failed).toBe(1);
  });

  it("skips a studio with no booking page slug before listing anyone", async () => {
    const send = vi.fn();
    const f = fakeAdmin({ studios: [{ ...studioRow, slug: null }], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
