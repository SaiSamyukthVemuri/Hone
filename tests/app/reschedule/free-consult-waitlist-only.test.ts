import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
const bulk = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/booking/public-slot-range", () => ({ loadPublicSlotsByDate: bulk.load }));
const WAITLISTED_SLUG = "e2e-waitlist-p0";
const OPEN_SLUG = "e2e-open-studio";
const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
const slotEngineCalls: Array<{ date: string }> = [];
const ORIGINAL = {
  id: "11111111-1111-4111-8111-111111111111",
  studio_id: "22222222-2222-4222-8222-222222222222",
  client_id: "33333333-3333-4333-8333-333333333333",
  practitioner_id: "44444444-4444-4444-8444-444444444444",
  service_id: "55555555-5555-4555-8555-555555555555",
  status: "confirmed",
  starts_at: new Date(Date.now() + 86_400_000).toISOString(),
  duration_minutes: 45,
  cancellation_token_hash: "a".repeat(64),
};
const FREE_CONSULT = {
  id: ORIGINAL.service_id,
  name: "New Client Consultation",
  default_duration_minutes: 45,
  modality: "consultation",
  price_cents: 0,
};
type ServiceShape = typeof FREE_CONSULT;
const PAID_CONSULT: ServiceShape = { ...FREE_CONSULT, price_cents: 5_000 };
const FREE_TREATMENT: ServiceShape = {
  ...FREE_CONSULT,
  name: "Complimentary Patch Test",
  modality: "electrolysis",
  price_cents: 0,
};
const freshScenario = () => ({
  tokenResolves: true,
  status: "confirmed" as string,
  startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  service: FREE_CONSULT as ServiceShape | null,
  studioSlug: WAITLISTED_SLUG as string | null,
  capacity: false,
  slotError: null as unknown,
  emptySlots: false,
});
const scenario = freshScenario();
function appointmentRow() {
  return {
    ...ORIGINAL,
    status: scenario.status,
    starts_at: scenario.startsAt,
    service: scenario.service,
    studio: {
      id: ORIGINAL.studio_id,
      name: "Test Studio",
      slug: scenario.studioSlug,
      timezone: "UTC",
      public_booking_horizon_months: 3,
      cancellation_policy_text: null,
      no_show_policy_text: null,
      default_appointment_duration_minutes: 45,
      buffer_minutes: 0,
      practitioner_capacity_enabled: scenario.capacity,
    },
  };
}
const TABLE_ROWS: Record<string, () => unknown> = {
  appointments: () => (scenario.tokenResolves ? appointmentRow() : null),
  studios: () => appointmentRow().studio,
  practitioners: () => ({ display_name: "Practitioner", email: "p@example.test" }),
  services: () => ({
    name: scenario.service?.name ?? "Service",
    default_duration_minutes: 45,
    pre_care_instructions: null,
  }),
  clients: () => ({
    name: "Test Client",
    email: "client@example.test",
    phone: null,
    sms_consent_at: null,
    sms_opted_out_at: null,
  }),
};
function makeQuery(table: string) {
  const chain = {
    select() {
      return chain;
    },
    eq() {
      return chain;
    },
    is() {
      return chain;
    },
    async maybeSingle() {
      return { data: TABLE_ROWS[table]?.() ?? null, error: null };
    },
    async single() {
      return chain.maybeSingle();
    },
  };
  return chain;
}
const plus45 = (start: Date) => new Date(start.getTime() + 45 * 60_000).toISOString();
const admin = {
  from(table: string) {
    return makeQuery(table);
  },
  async rpc(fn: string, args: Record<string, unknown>) {
    rpcCalls.push({ fn, args });
    const successorStart = new Date(Date.now() + 172_800_000);
    return {
      data: [
        {
          result: "success",
          original_appointment_id: ORIGINAL.id,
          new_appointment_id: "66666666-6666-4666-8666-666666666666",
          studio_id: ORIGINAL.studio_id,
          client_id: ORIGINAL.client_id,
          service_id: ORIGINAL.service_id,
          practitioner_id: ORIGINAL.practitioner_id,
          original_starts_at: ORIGINAL.starts_at,
          starts_at: successorStart.toISOString(),
          ends_at: plus45(successorStart),
          duration_minutes: 45,
          created_at: new Date().toISOString(),
          policy_acknowledgement_id: null,
        },
      ],
      error: null,
    };
  },
};
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => admin,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitTokenRoute: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/booking/appointment-token", () => ({
  generateAppointmentToken: () => "RAW-SUCCESSOR-TOKEN",
  hashAppointmentToken: () => "a".repeat(64),
}));
vi.mock("@/lib/booking/tokens", () => ({
  verifyCancellationToken: () => ({ ok: false, error: "invalid" }),
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://hone.test",
}));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: () => undefined,
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => null,
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => null,
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async () => ({ ok: true }),
  recordEmailAttempt: async () => undefined,
  logEmailFailure: () => undefined,
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async () => undefined,
}));
vi.mock("@/lib/booking/slots", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/booking/slots")>(
      "@/lib/booking/slots",
    );
  return {
    ...actual,
    async getAvailableSlots(
      _admin: unknown,
      _studio: unknown,
      date: string,
    ) {
      slotEngineCalls.push({ date });
      if (scenario.slotError !== null) throw scenario.slotError;
      if (scenario.emptySlots) return [];
      const start = new Date(Date.now() + 172_800_000);
      return [
        {
          start: start.toISOString(),
          end: plus45(start),
          startLabel: "10:00 AM",
        },
      ];
    },
  };
});
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; children?: ReactNode }) =>
      react.createElement("a", { href: props.href }, props.children),
  };
});
vi.mock("@/app/reschedule/[token]/RescheduleForm", async () => {
  const react = await import("react");
  return {
    RescheduleForm: () =>
      react.createElement("div", null, "SENTINEL-RESCHEDULE-FORM"),
  };
});
const {
  fetchAppointmentForRescheduleAction,
  fetchRescheduleSlotsAction,
  fetchNextAvailableDateForRescheduleAction,
  rescheduleAppointmentViaTokenAction,
} = await import("@/app/reschedule/[token]/actions");
const ReschedulePage = (await import("@/app/reschedule/[token]/page")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const {
  FREE_CONSULT_WAITLIST_ONLY_CODE,
  FREE_CONSULT_WAITLIST_ONLY_HEADLINE,
} = await import("@/lib/booking/free-consult-reschedule-policy");
const GENERIC = "This reschedule link can't be used right now.";
const TOKEN = "raw-url-token";
const inTwoDays = () => new Date(Date.now() + 172_800_000).toISOString().slice(0, 10);
function submitForm(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("token", TOKEN);
  fd.set("starts_at", new Date(Date.now() + 172_800_000).toISOString());
  fd.set("acknowledged_policy", "true");
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
}
function decode(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
async function renderPage(token = TOKEN): Promise<string> {
  const element = await ReschedulePage({ params: Promise.resolve({ token }) });
  return decode(renderToStaticMarkup(element));
}
beforeEach(() => {
  bulk.load.mockReset();
  bulk.load.mockImplementation(async (_admin: unknown, _ctx: unknown, dates: string[]) => ({
    ok: true, byDate: dates.length ? [{ date: dates[0], slots: [{ start: `${dates[0]}T10:00:00.000Z`, end: `${dates[0]}T10:45:00.000Z`, startLabel: "10:00 AM" }] }] : [], scanned: dates, skippedOutsideHorizon: [],
  }));
  rpcCalls.length = 0;
  slotEngineCalls.length = 0;
  Object.assign(scenario, freshScenario());
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = WAITLISTED_SLUG;
});
describe("A — the reschedule page offers no times for a free consultation", () => {
  it("renders the policy surface, offers Cancel on the SAME token and Keep, never links back to times, and touches no engine or command", async () => {
    const html = await renderPage();
    expect(html).not.toContain("SENTINEL-RESCHEDULE-FORM");
    expect(html).toContain(FREE_CONSULT_WAITLIST_ONLY_HEADLINE);
    expect(html).toContain(`href="/cancel/${TOKEN}"`);
    expect(html).toContain("Cancel appointment");
    expect(html).toContain("Keep my appointment");
    expect(html).not.toContain(`href="/reschedule/${TOKEN}"`);
    expect(slotEngineCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });
});
const READS = [
  ["summary fetch", "summary", () => fetchAppointmentForRescheduleAction(TOKEN)],
  ["slot fetch", "slots", () => fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() })],
  ["next available", "date", () => fetchNextAvailableDateForRescheduleAction({ token: TOKEN, fromDate: inTwoDays() })],
] as const;
describe("B + C — every read returns a BOUNDED machine code and nothing slot-bearing", () => {
  it.each(READS)("%s refuses without running the slot engine", async (_label, key, call) => {
    const r = (await call()) as { ok: boolean; code?: string };
    expect(r.ok).toBe(false);
    expect(r.code).toBe(FREE_CONSULT_WAITLIST_ONLY_CODE);
    expect(key in r).toBe(false);
    expect(slotEngineCalls).toEqual([]);
    expect(bulk.load).not.toHaveBeenCalled();
  });
});
describe("D — a FORGED submit refuses and mutates nothing; the browser is never the authority", () => {
  it.each<[string, Record<string, string>]>([
    ["the plain submit", {}],
    ["an unacknowledged policy", { acknowledged_policy: "false" }],
    ["a forged policy hash", { presented_policy_hash: "f".repeat(64) }],
    ["a different time", { starts_at: new Date(Date.now() + 604_800_000).toISOString() }],
    ["forged studio, price and modality fields", { slug: OPEN_SLUG, studio_slug: OPEN_SLUG, price_cents: "9900", modality: "electrolysis" }],
  ])("%s never reaches the command, the slot engine, or a successor token", async (_label, overrides) => {
    const r = await rescheduleAppointmentViaTokenAction(submitForm(overrides));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(FREE_CONSULT_WAITLIST_ONLY_CODE);
    expect(rpcCalls).toEqual([]);
    expect(slotEngineCalls).toEqual([]);
  });
});
describe("E + F + G — everything outside the policy keeps its existing reschedule behaviour", () => {
  it.each([
    ["a PAID consultation", () => (scenario.service = PAID_CONSULT)],
    ["a $0 NON-consultation", () => (scenario.service = FREE_TREATMENT)],
    ["a free consultation at an OPEN studio", () => (scenario.studioSlug = OPEN_SLUG)],
    ["DEFAULT OFF: the gate cleared", () => delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV]],
  ])("%s renders the picker, returns slots, and reaches the command", async (_label, arrange) => {
    arrange();
    const html = await renderPage();
    expect(html).toContain("SENTINEL-RESCHEDULE-FORM");
    expect(html).not.toContain(FREE_CONSULT_WAITLIST_ONLY_HEADLINE);
    const r = await fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() });
    expect(r.ok).toBe(true);
    expect(slotEngineCalls.length).toBeGreaterThan(0);
    await rescheduleAppointmentViaTokenAction(submitForm());
    expect(rpcCalls.map((c) => c.fn)).toContain("reschedule_appointment_v2");
  });
  it("an appointment with no resolvable service is not a free consultation", async () => {
    scenario.service = null;
    const r = await fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() });
    expect(r.ok).toBe(true);
  });
});
describe("H — an unknown token reveals nothing about the policy", () => {
  beforeEach(() => {
    scenario.tokenResolves = false;
  });
  it.each([
    ...READS,
    ["submit", "code", () => rescheduleAppointmentViaTokenAction(submitForm())],
  ] as const)("%s collapses to the existing generic copy", async (_label, _key, call) => {
    const r = (await call()) as { ok: boolean; error?: string; code?: string };
    expect(r.ok).toBe(false);
    expect(r.error).toBe(GENERIC);
    expect(r.code).toBeUndefined();
  });
  it("the page renders the existing collapsed surface", async () => {
    const html = await renderPage();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain(FREE_CONSULT_WAITLIST_ONLY_HEADLINE);
    expect(html).not.toContain("SENTINEL-RESCHEDULE-FORM");
  });
});
describe("I — a non-reschedulable appointment collapses first", () => {
  it.each<[string, string, number]>([
    ...["cancelled", "completed", "no_show"].map((st): [string, string, number] => [
      `status=${st}`,
      st,
      86_400_000,
    ]),
    ["a PAST appointment", "confirmed", -3_600_000],
  ])("%s never reaches the policy branch", async (_label, status, offsetMs) => {
    scenario.status = status;
    scenario.startsAt = new Date(Date.now() + offsetMs).toISOString();
    const r = await fetchAppointmentForRescheduleAction(TOKEN);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe(GENERIC);
      expect(r.code).toBeUndefined();
    }
    const html = await renderPage();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain(FREE_CONSULT_WAITLIST_ONLY_HEADLINE);
  });
});
describe("SCH-003 next reschedule date reuses one bounded range load", () => {
  beforeEach(() => { scenario.service = PAID_CONSULT; });
  it("passes original duration, practitioner and own-reservation exclusion without daily slot reads", async () => {
    scenario.capacity = true;
    scenario.service = { ...PAID_CONSULT, default_duration_minutes: 90 };
    const fromDate = inTwoDays();
    const out = await fetchNextAvailableDateForRescheduleAction({ token: TOKEN, fromDate });
    expect(out).toEqual({ ok: true, date: fromDate });
    expect(bulk.load).toHaveBeenCalledTimes(1);
    const [client, ctx, dates, now, opts] = bulk.load.mock.calls[0];
    expect(client).toBe(admin);
    expect(ctx).toEqual({ studioId: ORIGINAL.studio_id, timezone: "UTC", publicBookingHorizonMonths: 3, bufferMinutes: 0, serviceDurationMinutes: 45, practitionerCapacityEnabled: true, practitionerId: ORIGINAL.practitioner_id, excludeReservation: { sourceKind: "appointment", sourceId: ORIGINAL.id } });
    expect(dates[0]).toBe(fromDate);
    expect(dates.length).toBeGreaterThan(1);
    expect(dates.length).toBeLessThanOrEqual(386);
    expect(dates).toEqual([...dates].sort());
    expect(now).toBeInstanceOf(Date);
    expect(opts).toEqual({ stopAfterFirstMatch: true });
    expect(slotEngineCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });
  it.each([
    ["a range-read failure is a retryable refusal, not a false empty date", { ok: false, error: "PRIVATE_SENTINEL" }, { ok: false, error: GENERIC }],
    ["a genuinely empty successful range stays distinct from refusal", { ok: true, byDate: [], scanned: [], skippedOutsideHorizon: [] }, { ok: true, date: null }],
  ])("%s", async (_label, loaded, expected) => {
    bulk.load.mockResolvedValue(loaded);
    const r = await fetchNextAvailableDateForRescheduleAction({ token: TOKEN, fromDate: inTwoDays() });
    expect(r).toEqual(expected);
    expect(bulk.load).toHaveBeenCalledTimes(1);
    expect(slotEngineCalls).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });
});
describe("SCH-002 reschedule discovery returns classified read failures as refusals", () => {
  beforeEach(() => { scenario.service = PAID_CONSULT; });
  it.each(["blockouts", "window", "reservations"])("returns only sanitized failure for %s, with no invented free/empty offer", async (stage) => {
    scenario.slotError = new Error(`availability_read_failed:${stage}:PRIVATE_SENTINEL`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() })).toEqual({ ok: false, error: GENERIC });
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_SENTINEL"); expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
      expect(rpcCalls).toEqual([]);
    } finally { log.mockRestore(); }
  });
  it.each([new Error("unexpected discovery error"), "availability_read_failed:blockouts"])("does not absorb unrelated/non-Error discovery throws", async (failure) => {
    scenario.slotError = failure;
    await expect(fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() })).rejects.toBe(failure); expect(rpcCalls).toEqual([]);
  });
  it("keeps successful empty discovery distinct from read failure", async () => {
    scenario.emptySlots = true;
    expect(await fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() })).toEqual({ ok: true, slots: [] }); expect(rpcCalls).toEqual([]);
  });
  it("keeps invalid-token refusal before the failing slot read", async () => {
    scenario.tokenResolves = false; scenario.slotError = new Error("availability_read_failed:window");
    expect(await fetchRescheduleSlotsAction({ token: TOKEN, date: inTwoDays() })).toEqual({ ok: false, error: GENERIC });
    expect(slotEngineCalls).toEqual([]); expect(rpcCalls).toEqual([]);
  });
});
