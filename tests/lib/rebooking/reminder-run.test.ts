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
  recordFailures?: number;
  absentColumns?: string[];
}) {
  let recordFailures = opts.recordFailures ?? 0;
  const calls: Call[] = [];
  const filters: string[] = [];
  const ranges: Array<(r: Record<string, unknown>) => boolean> = [];
  const admin = {
    from(table: string) {
      let cols = "";
      const q = {
        select: (c: string) => { cols = c; return q; },
        eq: (c: string, v: unknown) => {
          filters.push(`${table}.${c}=${String(v)}`);
          return q;
        },
        gte: (c: string, v: string) => { ranges.push((r) => String(r[c]) >= v); return q; },
        gt: (c: string, v: string) => { ranges.push((r) => String(r[c]) > v); return q; },
        lt: (c: string, v: string) => { ranges.push((r) => String(r[c]) < v); return q; },
        order: () => q,
        limit: async (n: number) => {
          const kept = ranges.splice(0);
          if (table !== "studios") return { data: [], error: null };
          const absent = (opts.absentColumns ?? []).find((c) => cols.includes(c));
          if (absent) return { data: null, error: { code: "42703", message: `column studios.${absent} does not exist` } };
          const rows = opts.studios.filter((r) => kept.every((k) => k(r))).sort((a, b) => String(a.id).localeCompare(String(b.id)));
          return { data: rows.slice(0, n), error: null };
        },
        maybeSingle: async () => ({ data: { email: opts.email === undefined ? "success+c@harness.local" : opts.email }, error: null }),
      };
      return q;
    },
    async rpc(name: string, args: unknown) {
      calls.push({ op: name, args });
      if (name === "list_due_rebooking_reminders") return { data: opts.due ?? [], error: null };
      if (name === "claim_email_send") return { data: opts.claim ?? true, error: null };
      if (name === "record_email_result" && recordFailures > 0) {
        recordFailures -= 1;
        return { data: null, error: { message: "write failed" } };
      }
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

  it("a provider failure marks the run unhealthy, so the cron does not report success", async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, error: "provider_unavailable", retryable: true });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(out.ok).toBe(false);
  });

  it.each([
    ["a timeout", async () => ({ ok: false, error: "timeout", retryable: true })],
    ["an unknown outcome", async () => ({ ok: false, error: "unknown", retryable: true })],
    ["a thrown send", async () => { throw new Error("socket closed"); }],
  ])("%s may have been delivered, so it is recorded as sent and never retried", async (_label, impl) => {
    const send = vi.fn().mockImplementation(impl);
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls.at(-1)).toEqual({ op: "record_email_result", args: { p_appointment_id: APPT, p_email_type: "rebooking_reminder", p_success: true } });
    expect(out).toMatchObject({ ok: false, sent: 0, failed: 1 });
  });

  it("a missing signing secret fails the run before anything is claimed", async () => {
    delete process.env.APPOINTMENT_SIGNING_SECRET;
    const send = vi.fn();
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(send).not.toHaveBeenCalled();
    expect(f.calls.map((c) => c.op)).not.toContain("claim_email_send");
    expect(out.ok).toBe(false);
  });

  it("a sent reminder whose result cannot be written is written again", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "m" });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }], recordFailures: 1 });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    const records = f.calls.filter((c) => c.op === "record_email_result");
    expect(records).toHaveLength(2);
    expect(records.every((c) => (c.args as { p_success: boolean }).p_success)).toBe(true);
    expect(out).toMatchObject({ ok: true, sent: 1 });
  });

  it("a sent reminder that still cannot be written marks the run unhealthy", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "m" });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }], recordFailures: 2 });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls.filter((c) => c.op === "record_email_result")).toHaveLength(2);
    expect(out).toMatchObject({ ok: false, sent: 1 });
  });

  it("skips a studio with no booking page slug before listing anyone", async () => {
    const send = vi.fn();
    const f = fakeAdmin({ studios: [{ ...studioRow, slug: null }], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(f.calls).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("every studio is served, however many have reminders on", () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ ...studioRow, id: `s${String(i).padStart(3, "0")}`, slug: `studio-${i}` }));
  const listed = (calls: Call[]) => calls.filter((c) => c.op === "list_due_rebooking_reminders").map((c) => (c.args as { p_studio_id: string }).p_studio_id);

  it("reaches studios past the first page", async () => {
    const f = fakeAdmin({ studios: many });
    await runRebookingReminders({ admin: f.admin, send: vi.fn(), appOrigin: () => "https://app.test", startAt: "s000" });
    expect(new Set(listed(f.calls)).size).toBe(250);
  });

  it("starts where it is told and wraps around, so no studio is always last", async () => {
    const f = fakeAdmin({ studios: many });
    await runRebookingReminders({ admin: f.admin, send: vi.fn(), appOrigin: () => "https://app.test", startAt: "s230" });
    const order = listed(f.calls);
    expect(order[0]).toBe("s230");
    expect(order.at(-1)).toBe("s229");
    expect(new Set(order).size).toBe(250);
  });
});

describe("a studio that manages its own appointments", () => {
  it("is sent a reminder with no online booking link, asking the client to contact the studio", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "m" });
    const f = fakeAdmin({ studios: [{ ...studioRow, studio_managed_appointments: true }], due: [{ appointment_id: APPT, client_id: CLIENT }] });
    await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    const input = send.mock.calls[0][0];
    expect(input.text).not.toContain("/book/");
    expect(input.html).not.toContain("/book/");
    expect(input.text).toContain("contact Maple Electrolysis");
  });
});

describe("a database without the studio-managed setting", () => {
  it("still sends every due reminder, with the online booking link", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "m" });
    const f = fakeAdmin({ studios: [studioRow], due: [{ appointment_id: APPT, client_id: CLIENT }], absentColumns: ["studio_managed_appointments"] });
    const out = await runRebookingReminders({ admin: f.admin, send, appOrigin: () => "https://app.test" });
    expect(out).toMatchObject({ ok: true, sent: 1 });
    expect(send.mock.calls[0][0].text).toContain("https://app.test/book/maple\n");
  });
});

