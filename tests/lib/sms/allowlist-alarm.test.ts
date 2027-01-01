import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
// The real allowlist runs here: the alarm is about a studio the list leaves out.
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/allowlist-alarm");

type Row = Record<string, unknown>;
type Table = "appointments" | "ops_alerts";
const db: { appointments: Row[]; ops_alerts: Row[]; refused: Partial<Record<Table, string>>; pause: "paused" | "not_paused" | "fails"; plan?: string } = {
  appointments: [], ops_alerts: [], refused: {}, pause: "not_paused",
};
const recorded: Row[] = [];
let clock = new Date("2026-12-16T15:00:00.000Z");

function column(row: Row, name: string): unknown {
  if (name.startsWith("safe_details->>")) return (row.safe_details as Row | undefined)?.[name.slice("safe_details->>".length)];
  return row[name];
}
function table(name: Table) {
  const filters: Array<(r: Row) => boolean> = [];
  let max = Infinity;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => column(r, c) === v), q),
    or: (list: string) => {
      const any = list.split(",").map((part) => /^(\w+)\.gte\."([^"]+)"$/.exec(part)!.slice(1) as [string, string]);
      filters.push((r) => any.some(([c, v]) => typeof r[c] === "string" && r[c] >= v));
      return q;
    },
    gte: (c: string, v: string) => (filters.push((r) => String(column(r, c)) >= v), q),
    limit: (n: number) => ((max = n), q),
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(
        db.refused[name] ? { data: null, error: { code: db.refused[name] } } : { data: db[name].filter((r) => filters.every((f) => f(r))).slice(0, max), error: null },
      ).then(resolve),
  };
  return q;
}
function rpc(fn: string) {
  if (fn === "studio_own_number_plan" && db.plan) return Promise.resolve({ data: db.plan, error: null });
  if (fn !== "studio_sms_pause_state") return Promise.reject(new Error(`the alarm must not call ${fn}`));
  if (db.pause === "fails") return Promise.resolve({ data: null, error: { code: "08006" } });
  return Promise.resolve({ data: { paused: db.pause === "paused" }, error: null });
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: table, rpc }) }));
// The claim mirrors 0513's unique index: one row per event, studio and UTC day; the loser records and emails nothing.
vi.mock("@/lib/ops/alerts", () => ({
  claimOpsAlertOnce: (input: Row) => {
    const day = clock.toISOString().slice(0, 10);
    const studioId = (input.safeDetails as Row).studio_id;
    const taken = db.ops_alerts.some(
      (r) => r.event === input.event && (r.safe_details as Row).studio_id === studioId && String(r.created_at).slice(0, 10) === day,
    );
    if (taken) return Promise.resolve("already_claimed");
    recorded.push(input);
    db.ops_alerts.push({ event: input.event, safe_details: input.safeDetails, created_at: clock.toISOString() });
    return Promise.resolve("claimed");
  },
}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));

import { SMS_STUDIO_ALLOWLIST_ENV } from "@/lib/sms/studio-allowlist";
import { send24hReminderSmsToClient, sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";

// Synthetic ids only. ACTIVE_CA is the active Canadian studio, OTHER the studio that stays on the list.
const ACTIVE_CA = "a1111111-1111-4111-8111-111111111111";
const OTHER = "b2222222-2222-4222-8222-222222222222";
const daysAgo = (d: number) => new Date(clock.getTime() - d * 86_400_000).toISOString();
const texted = (column: string, at: string | null, studio = ACTIVE_CA) => ({ studio_id: studio, [column]: at });

const studio = (toggles: boolean = true) => ({
  id: ACTIVE_CA,
  name: "Synthetic Studio",
  timezone: "America/Vancouver",
  send_confirmation_sms: toggles,
  send_24h_sms_reminders: toggles,
  send_2h_sms_reminders: toggles,
});
const client = { phone: "+16045550199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null };
// The send path asks for an approved own number (none) and for the rule of 0663 (texts not turned on) before it refuses.
const admin = {
  rpc: (fn: string) =>
    fn === "resolve_approved_studio_sms_sender"
      ? Promise.resolve({ data: [], error: null })
      : fn === "shared_texting_state"
      ? Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null })
      : Promise.reject(new Error(`the refused send must not call ${fn}`)),
  from: () => {
    throw new Error("the refused send must not read a table");
  },
} as unknown as SupabaseClient;
const confirm = (toggles = true) =>
  sendBookingConfirmationSmsToClient({
    admin,
    appointmentId: "00000000-0000-4000-8000-000000000001",
    startsAt: new Date("2026-12-18T17:00:00.000Z"),
    timezone: "America/Vancouver",
    studio: studio(toggles) as never,
    client,
    intakeUrl: null,
    manageUrl: null,
  });
const remind = () =>
  send24hReminderSmsToClient({
    admin,
    appointmentId: "00000000-0000-4000-8000-000000000002",
    clientId: "00000000-0000-4000-8000-000000000003",
    window: { startIso: "2026-12-17T00:00:00.000Z", endIso: "2026-12-18T00:00:00.000Z" },
    timezone: "America/Vancouver",
    studio: studio() as never,
    client,
    manageUrlFor: () => null,
  } as never);
const REFUSED = { ok: false, skipped: true, reason: "no_approved_sender" };

const ENV_KEYS = [SMS_STUDIO_ALLOWLIST_ENV, "VERCEL_ENV", "HONE_SMS_NON_PRODUCTION_SENDS", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clock = new Date("2026-12-16T15:00:00.000Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  db.appointments = [texted("sms_reminder_24h_sent_at", daysAgo(10))];
  db.ops_alerts = [];
  db.refused = {};
  db.pause = "not_paused";
  db.plan = undefined;
  recorded.length = 0;
  process.env[SMS_STUDIO_ALLOWLIST_ENV] = OTHER;
  process.env.VERCEL_ENV = "production";
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "synthetic-token";
  process.env.TWILIO_FROM_NUMBER = "+16045550100";
  fetchMock = vi.fn(() => Promise.reject(new Error("no provider call is expected")));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const advanceTo = (iso: string) => {
  clock = new Date(iso);
  vi.setSystemTime(clock);
};

describe("a texting studio refused only because the allowlist leaves it out raises one operator alert per UTC day", () => {
  it("the refusal is unchanged, nothing reaches Twilio, and one alert carries only the studio id and the reason", async () => {
    expect(await confirm()).toEqual(REFUSED);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded).toEqual([
      {
        severity: "critical",
        event: "sms_active_studio_not_allowlisted",
        message:
          "A studio that sent texts in the last 30 days is refused only because it is missing from HONE_SMS_STUDIO_ALLOWLIST, so its texts are not sending. " +
          "Add the studio named in this alert's details back to the allowlist, or confirm it should stop texting.",
        studioId: null,
        route: "lib/sms/allowlist-alarm",
        safeDetails: { studio_id: ACTIVE_CA, reason: "studio_not_allowlisted" },
      },
    ]);
    expect(JSON.stringify(recorded)).not.toMatch(/\+?1?604|555/);
  });

  it("many refusals the same UTC day, across a cold start, raise one alert; the next UTC day raises one more", async () => {
    expect(await confirm()).toEqual(REFUSED);
    expect(await remind()).toEqual(REFUSED);
    vi.resetModules();
    const fresh = await import("@/lib/sms/send-appointment");
    advanceTo("2026-12-16T23:59:59.000Z");
    expect(await fresh.sendBookingConfirmationSmsToClient({
      admin, appointmentId: "00000000-0000-4000-8000-000000000003", startsAt: new Date("2026-12-18T17:00:00.000Z"),
      timezone: "America/Vancouver", studio: studio() as never, client, intakeUrl: null, manageUrl: null,
    })).toEqual(REFUSED);
    expect(recorded).toHaveLength(1);
    advanceTo("2026-12-17T00:00:01.000Z");
    expect(await remind()).toEqual(REFUSED);
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toHaveLength(2);
  });

  it("concurrent refusals that all read no prior alert still raise exactly one; the losers send nothing", async () => {
    const outcomes = await Promise.all([confirm(), remind(), confirm(), remind(), confirm()]);
    expect(outcomes).toEqual(Array(5).fill(REFUSED));
    expect(recorded).toHaveLength(1);
    expect(db.ops_alerts).toHaveLength(1);
  });

  it("no alert when the studio has not reached the provider in the last 30 days (old texts, or an appointment never texted)", async () => {
    db.appointments = [
      texted("sms_reminder_24h_sent_at", daysAgo(31)),
      texted("sms_confirmation_sent_at", null),
      texted("sms_reminder_24h_sent_at", daysAgo(1), OTHER),
    ];
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toEqual([]);
  });

  it.each(["sms_confirmation_sent_at", "sms_reminder_24h_sent_at", "sms_reminder_2h_sent_at"])("control: a text 29 days ago counts (%s)", async (column_) => {
    db.appointments = [texted(column_, daysAgo(29))];
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toHaveLength(1);
  });

  it("no alert when the studio has texting turned off", async () => {
    expect(await confirm(false)).toEqual({ ok: false, skipped: true, reason: "studio_toggle_off" });
    expect(recorded).toEqual([]);
  });

  it("no alert when an operator paused the studio's texting; the pause, not the allowlist, stopped it", async () => {
    db.pause = "paused";
    expect(await confirm()).toEqual(REFUSED);
    expect(await remind()).toEqual(REFUSED);
    expect(recorded).toEqual([]);
  });
  it.each([["no_plan", 0], ["runs", 1], ["no_number", 1]] as const)("a studio with a number of its own and the answer %s about its plan raises %i alerts", async (plan, alerts) => {
    db.plan = plan;
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toHaveLength(alerts);
  });
  it("an unreadable pause state still raises the alert (a missed outage is worse than a spare alert)", async () => {
    db.pause = "fails";
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toHaveLength(1);
  });
  it("no alert outside production (previews share the production database)", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.HONE_SMS_NON_PRODUCTION_SENDS = "allow";
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded).toEqual([]);
  });

  it.each([
    ["the database role may not read the table", "42501"],
    ["the database cannot be reached", "08006"],
  ])("a refused read is told, once that day, and never counts as nothing to report: %s", async (_name, code) => {
    db.refused = { appointments: code, ops_alerts: code };
    db.appointments = [];
    expect(await confirm()).toEqual(REFUSED);
    expect(await remind()).toEqual(REFUSED);
    expect(recorded).toEqual([
      expect.objectContaining({
        severity: "critical",
        event: "sms_active_studio_not_allowlisted",
        message: expect.stringMatching(/^Hone could not check whether a studio .* sent texts in the last 30 days/),
        studioId: null,
        safeDetails: { studio_id: ACTIVE_CA, reason: "recent_texts_unreadable", code },
      }),
    ]);
  });
  it("when only today's earlier alerts cannot be read, the alert still goes out, and once", async () => {
    db.refused = { ops_alerts: "42501" };
    expect(await confirm()).toEqual(REFUSED);
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded.map((r) => r.safeDetails)).toEqual([{ studio_id: ACTIVE_CA, reason: "studio_not_allowlisted" }]);
  });

  it("an unset allowlist refuses every studio, and the texting studio still raises its alert", async () => {
    delete process.env[SMS_STUDIO_ALLOWLIST_ENV];
    expect(await confirm()).toEqual(REFUSED);
    expect(recorded.filter((r) => r.event === "sms_active_studio_not_allowlisted")).toHaveLength(1);
  });
});
