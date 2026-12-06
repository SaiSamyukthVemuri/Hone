import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const ENTRY_ID = "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0";
const INVITATION_ID = "11111111-1111-4111-8111-111111111111";
const NEW_CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const EXISTING_CLIENT_ID = "44444444-4444-4444-8444-444444444444";
const RACE_WINNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SLUG = "waitlisted-studio";
const TOKEN = "a".repeat(64);
const CAP = "b".repeat(64);
const INVITED_EMAIL = "chloe@example.test";
const INVITED_HASH = createHash("sha256").update(INVITED_EMAIL, "utf8").digest("hex");
const START = new Date("2026-10-07T14:00:00.000Z");
const FROZEN_NOW = new Date("2026-10-01T12:00:00.000Z");
const START_ISO = START.toISOString();
type RpcCall = { fn: string; args: Record<string, unknown> };
const rpcCalls: RpcCall[] = [];
const logLines: string[] = [];
const freshQueue = () => ({
  status: "invited" as "invited" | "converted",
  convertedClientId: null as string | null,
  invitationRedeemed: false,
});
const queue = freshQueue();
function recordConversion(args: Record<string, unknown>): string {
  const studioId = args.p_studio_id;
  const entryId = args.p_entry_id;
  const clientId = args.p_client_id;
  if (!studioId || !entryId || !clientId) return "invalid_input";
  if (studioId !== STUDIO_ID) return "client_not_found";
  if (![NEW_CLIENT_ID, EXISTING_CLIENT_ID, RACE_WINNER_ID].includes(clientId as string)) {
    return "client_not_found";
  }
  if (entryId !== ENTRY_ID) return "not_invited";
  if (!queue.invitationRedeemed && queue.status === "invited") return "not_redeemed";
  if (queue.status !== "invited") return "not_invited";
  queue.status = "converted";
  queue.convertedClientId = clientId as string;
  return "converted";
}
const defaults = () => ({
  clientPath: "new" as "new" | "existing",
  redeemResult: "redeemed" as string,
  waitlistResult: "created_and_converted" as string,
  bookingError: null as { message: string; code?: string } | null,
  suppressAppointmentId: false,
  adminFactoryThrows: false,
  existingPreferred: null as string | null,
  commandClient: null as null | { id: string; name: string },
  clientsById: {} as Record<string, { name: string; preferred_name: string | null }>,
});
const scenario = defaults();
const loaderReads: string[] = [];
const notifications: Array<{ body: string; clientId: string | null }> = [];
function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  let archivedFiltered = false;
  let byId: string | null = null;
  Object.assign(chain, {
    select: self,
    eq: (col: string, val: unknown) => {
      if (col === "id" && typeof val === "string") byId = val;
      return chain as never;
    },
    is: () => {
      archivedFiltered = true;
      return chain as never;
    },
    insert: self,
    maybeSingle: async () => {
      if (table === "services") {
        return {
          data: {
            id: SERVICE_ID,
            studio_id: STUDIO_ID,
            name: "Consultation",
            modality: "consultation",
            default_duration_minutes: 45,
            active: true,
          },
          error: null,
        };
      }
      if (table !== "clients") return { data: null, error: null };
      if (byId !== null) {
        loaderReads.push(byId);
        return { data: scenario.clientsById[byId] ?? null, error: null };
      }
      if (!archivedFiltered || scenario.clientPath !== "existing") return { data: null, error: null };
      const existingRow = {
        id: EXISTING_CLIENT_ID,
        preferred_name: scenario.existingPreferred,
        name: "Chloe",
        email: INVITED_EMAIL,
        phone: null,
      };
      return { data: existingRow, error: null };
    },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, count: 0 }).then(resolve),
  });
  return chain;
}
function bookingRow(result: string, args: Record<string, unknown>, booked: boolean) {
  return {
    result,
    client_id: scenario.commandClient?.id ?? (args.p_client_id as string | null) ?? NEW_CLIENT_ID,
    ...(scenario.commandClient ? { client_name: scenario.commandClient.name } : {}),
    appointment_id: booked && !scenario.suppressAppointmentId ? APPT_ID : null,
    created_at: booked ? new Date().toISOString() : null,
    starts_at: booked ? START_ISO : null,
    ends_at: booked ? new Date(START.getTime() + 45 * 60_000).toISOString() : null,
    duration_minutes: booked ? 45 : null,
    practitioner_id: null,
  };
}
const admin = {
  from: (table: string) => makeChain(table),
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    rpcCalls.push({ fn, args });
    if (fn === "resolve_new_client_waitlist_invitation") {
      return {
        data: [
          {
            result: "live",
            invitation_id: INVITATION_ID,
            studio_id: STUDIO_ID,
            entry_id: ENTRY_ID,
            scope_service_id: SERVICE_ID,
            scope_start_date: "2026-10-01",
            scope_end_date: "2026-10-31",
            scope_allowed_weekdays: null,
            expires_at: "2026-10-31T12:00:00Z",
            recipient_contact_hash: INVITED_HASH,
          },
        ],
        error: null,
      };
    }
    if (fn === "redeem_new_client_waitlist_invitation_verified") {
      if (scenario.redeemResult === "redeemed") queue.invitationRedeemed = true;
      return {
        data: [{ result: scenario.redeemResult, studio_id: STUDIO_ID, entry_id: ENTRY_ID }],
        error: null,
      };
    }
    if (fn !== "create_public_appointment" && fn !== "create_public_appointment_for_new_client") {
      return { data: null, error: null };
    }
    if (scenario.bookingError) return { data: null, error: scenario.bookingError };
    if (fn === "create_public_appointment" || args.p_entry_id == null) {
      return { data: [bookingRow("created", args, true)], error: null };
    }
    if (scenario.waitlistResult !== "created_and_converted") {
      return { data: [bookingRow(scenario.waitlistResult, args, false)], error: null };
    }
    const conv = recordConversion({
      ...args,
      p_client_id: (args.p_client_id as string | null) ?? NEW_CLIENT_ID,
    });
    const row =
      conv === "converted"
        ? bookingRow("created_and_converted", args, true)
        : bookingRow(`conversion:${conv}`, args, false);
    return { data: [row], error: null };
  },
};
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (
      scenario.adminFactoryThrows &&
      rpcCalls.some((c) =>
        ["create_public_appointment", "create_waitlist_public_appointment"].includes(c.fn),
      )
    ) {
      throw new TypeError("admin client unavailable");
    }
    return admin;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://studio.example.test",
}));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({
    id: STUDIO_ID,
    slug: SLUG,
    name: "Waitlisted Studio",
    timezone: "America/Toronto",
    public_booking_horizon_months: 6,
    notify_practitioner_on_new_booking: false,
  }),
}));
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async () => [
    { start: START_ISO, end: new Date(START.getTime() + 45 * 60_000).toISOString() },
  ],
}));
vi.mock("@/lib/booking/readiness", () => ({
  isPubliclyBookable: () => true,
}));
vi.mock("@/lib/booking/horizon", () => ({
  isWithinPublicBookingHorizon: () => true,
  maxPublicBookingHorizonDays: () => 400,
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => ({
    id: "intake-1",
    url: "https://studio.example.test/intake/abc",
  }),
}));
vi.mock("@/lib/treatment-time/queries", () => ({}));
vi.mock("@/lib/email/send-appointment", () => ({}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async () => ({ ok: false, skipped: true }),
}));
vi.mock("@/lib/conversion/dispatch", () => ({ dispatchBookingConversion: async () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => {} }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (p: { body: string; clientId: string | null }) => {
    notifications.push({ body: p.body, clientId: p.clientId });
  },
}));
const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("slug", SLUG);
  fd.set("service_id", SERVICE_ID);
  fd.set("starts_at", START_ISO);
  fd.set("name", "Chloe");
  fd.set("email", INVITED_EMAIL);
  fd.set("phone", "+15550111");
  fd.set("client_type", "new");
  for (const [k, v] of Object.entries(over)) fd.set(k, v);
  return fd;
}
const invited = () => form({ invitation_token: TOKEN, invitation_capability: CAP });
const conversions = () => rpcCalls.filter((c) => c.fn === "record_new_client_waitlist_conversion");
const atomicBookings = () =>
  rpcCalls.filter(
    (c) => c.fn === "create_public_appointment_for_new_client" && c.args.p_entry_id != null,
  );
const ordinaryBookings = () =>
  rpcCalls.filter(
    (c) =>
      c.fn === "create_public_appointment" ||
      (c.fn === "create_public_appointment_for_new_client" && c.args.p_entry_id == null),
  );
const indexOfCall = (fn: string) => rpcCalls.findIndex((c) => c.fn === fn);
function expectNoSecretLogged(label: string) {
  for (const secret of [TOKEN, CAP, INVITED_EMAIL, INVITED_HASH]) {
    expect(logLines.join("\n"), `${label} logged a secret`).not.toContain(secret);
  }
}
function expectBookedOnceWithoutRetry(label: string) {
  expect(atomicBookings()).toHaveLength(1);
  expect(ordinaryBookings()).toHaveLength(0);
  expect(conversions()).toHaveLength(0);
  for (const fn of [
    "redeem_new_client_waitlist_invitation_verified",
    "issue_scoped_new_client_waitlist_invitation",
    "release_new_client_waitlist_entry",
  ]) {
    expect(
      rpcCalls.filter((c) => c.fn === fn).length,
      `${fn} was driven again after ${label}`,
    ).toBeLessThanOrEqual(fn.startsWith("redeem") ? 1 : 0);
  }
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
  rpcCalls.length = 0;
  logLines.length = 0;
  Object.assign(queue, freshQueue());
  Object.assign(scenario, defaults());
  loaderReads.length = 0;
  notifications.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logLines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});
afterEach(() => {
  vi.useRealTimers();
});
describe("A — a successful invitation booking converts the entry, atomically", () => {
  it("JOURNEY — redeemed, then booked and converted by ONE call to 0195 with authoritative ids, ignoring smuggled ones", async () => {
    const forged = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const res = await publicBookAppointmentAction(
      form({
        invitation_token: TOKEN,
        invitation_capability: CAP,
        entry_id: forged,
        p_entry_id: forged,
        studio_id: forged,
      }),
    );
    expect(res.ok).toBe(true);
    expect(queue.status).toBe("converted");
    expect(queue.convertedClientId).toBe(NEW_CLIENT_ID);
    expectBookedOnceWithoutRetry("the journey");
    const redeem = indexOfCall("redeem_new_client_waitlist_invitation_verified");
    expect(redeem).toBeGreaterThan(-1);
    expect(indexOfCall("create_public_appointment_for_new_client")).toBeGreaterThan(redeem);
    const call = atomicBookings()[0];
    expect(call.args.p_studio_id).toBe(STUDIO_ID);
    expect(call.args.p_client_id).toBeNull();
    expect(call.args.p_client_email).toBe(INVITED_EMAIL);
    expect(call.args.p_service_id).toBe(SERVICE_ID);
    expect(call.args.p_starts_at).toBe(START_ISO);
    expect(call.args.p_entry_id).toBe(ENTRY_ID);
  });
});
describe("B — 0195 refusals are refusals, and nothing is retried", () => {
  const INVITATION_REFUSALS = [
    "not_redeemed",
    "recipient_mismatch",
    "scope_ambiguous",
    "scope_service_not_offered",
    "scope_date_out_of_range",
    "scope_weekday_not_allowed",
    "entry_not_found",
    "client_not_found",
    "invalid_input",
    "conversion:not_redeemed",
  ];
  it.each(INVITATION_REFUSALS)("%s is never rendered as a booking, and stays consumed-without-booking", async (refusal) => {
    scenario.waitlistResult = refusal;
    const res = await publicBookAppointmentAction(invited());
    if (res.ok) throw new Error(`${refusal} read as success`);
    expect(res.code, refusal).toBe("invitation_consumed");
    expectBookedOnceWithoutRetry(refusal);
    expect(queue.status).toBe("invited");
    const joined = logLines.join("\n");
    expect(joined).toContain("waitlist_invitation_consumed_without_booking");
    expect(joined).toContain(INVITATION_ID);
    expectNoSecretLogged(refusal);
  });
  it.each(["newly_invented_refusal", "created", "", "converted"])("an UNRECOGNISED result %j fails closed rather than being waved through", async (unknown) => {
    scenario.waitlistResult = unknown;
    const res = await publicBookAppointmentAction(invited());
    expect(res.ok, `${JSON.stringify(unknown)} read as success`).toBe(false);
    expect(queue.status).toBe("invited");
  });
  it("`created_and_converted` with no appointment id fails closed", async () => {
    scenario.suppressAppointmentId = true;
    const res = await publicBookAppointmentAction(invited());
    expect(res.ok).toBe(false);
  });
});
describe("A — a transport failure on the atomic path is INDETERMINATE", () => {
  it.each([{ message: "connection reset", code: "PGRST000" }, { message: "connection reset" }])(
    "%o is attempted once, never falls back, and is never reported, logged or worded as either outcome",
    async (bookingError) => {
      scenario.bookingError = bookingError;
      const out = await publicBookAppointmentAction(invited());
      if (out.ok) throw new Error("unreachable");
      expect(out.code).toBe("invitation_booking_indeterminate");
      expectBookedOnceWithoutRetry("a transport failure");
      const joined = logLines.join("\n");
      expect(joined).toContain("waitlist_invitation_booking_outcome_indeterminate");
      expect(joined).not.toContain("waitlist_invitation_consumed_without_booking");
      expect(joined).toContain("verify_appointment_exists_before_manual_booking");
      expectNoSecretLogged("a transport failure");
      const copy = out.error.toLowerCase();
      for (const forbidden of [
        "nothing is booked",
        "book the time for you",
        "rebook",
        "try another time",
        "choose another time",
        "try again",
      ]) {
        expect(copy, `indeterminate copy must not say "${forbidden}"`).not.toContain(forbidden);
      }
      expect(copy).toContain("couldn't confirm");
      expect(copy).toContain("contact the studio");
    },
  );
});
describe("G/H — the atomic command is reachable ONLY by a proven invitation", () => {
  it("an ordinary visitor never reaches 0195, issues ZERO conversions, and a post-commit throw never un-books it", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
    scenario.adminFactoryThrows = true;
    const res = await publicBookAppointmentAction(form());
    expect(res.ok, "a post-commit throw flipped a durable booking to a failure").toBe(true);
    expect(ordinaryBookings()).toHaveLength(1);
    expect(indexOfCall("create_public_appointment_for_new_client")).toBeGreaterThanOrEqual(0);
    expect(atomicBookings()).toHaveLength(0);
    expect(conversions()).toHaveLength(0);
    expect(queue.status).toBe("invited");
  });
  const UNPROVEN: ReadonlyArray<[string, Record<string, string>, string]> = [
    ["a token WITHOUT a capability", { invitation_token: TOKEN }, "redeemed"],
    ["a refused redemption", { invitation_token: TOKEN, invitation_capability: CAP }, "already_redeemed"],
  ];
  it.each(UNPROVEN)("%s cannot reach 0195", async (_label, over, redeemResult) => {
    scenario.redeemResult = redeemResult;
    const res = await publicBookAppointmentAction(form(over));
    expect(res.ok).toBe(false);
    expect(atomicBookings()).toHaveLength(0);
    expect(ordinaryBookings()).toHaveLength(0);
    expect(queue.status).toBe("invited");
  });
  it("an EXISTING client booking without an invitation issues ZERO conversions", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
    scenario.clientPath = "existing";
    const out = await publicBookAppointmentAction(form({ client_type: "existing" }));
    expect(out.ok).toBe(false);
    expect(indexOfCall("create_public_appointment")).toBe(-1);
    expect(conversions()).toHaveLength(0);
  });
  it("a SELF-DECLARED existing client never reaches an invitation booking", async () => {
    scenario.clientPath = "existing";
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, client_type: "existing" }),
    );
    expect(out.ok).toBe(false);
    expect(indexOfCall("redeem_new_client_waitlist_invitation_verified")).toBe(-1);
    expect(conversions()).toHaveLength(0);
    expect(queue.invitationRedeemed).toBe(false);
    expect(queue.status).toBe("invited");
  });
});
describe("the fixture enforces 0192's preconditions (so the controls above can bite)", () => {
  const conv = (clientId: string, entryId: string | null = ENTRY_ID) =>
    recordConversion({ p_studio_id: STUDIO_ID, p_entry_id: entryId, p_client_id: clientId });
  it("refuses an unredeemed entry, a foreign client, a null argument and a second conversion", () => {
    expect(conv(NEW_CLIENT_ID)).toBe("not_redeemed");
    queue.invitationRedeemed = true;
    expect(conv("99999999-9999-4999-8999-999999999999")).toBe("client_not_found");
    expect(conv(NEW_CLIENT_ID, null)).toBe("invalid_input");
    expect(queue.status).toBe("invited");
    expect(conv(NEW_CLIENT_ID)).toBe("converted");
    expect(conv(EXISTING_CLIENT_ID)).toBe("not_invited");
    expect(queue.convertedClientId, "the first client wins").toBe(NEW_CLIENT_ID);
  });
});
describe("the practitioner notification names the client by display name (invitation booking of an existing client)", () => {
  it("uses the preferred name from the lookup row, with NO extra client read, when the command reports the same client", async () => {
    scenario.clientPath = "existing";
    scenario.existingPreferred = "Lookup Pref";
    const res = await publicBookAppointmentAction(invited());
    expect(res.ok, res.ok ? "" : res.error).toBe(true);
    expect(queue.convertedClientId).toBe(EXISTING_CLIENT_ID);
    expect(atomicBookings()[0]?.args.p_client_id).toBe(EXISTING_CLIENT_ID);
    expect(conversions()).toHaveLength(0);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body).toMatch(/^Lookup Pref booked /);
    expect(loaderReads).toEqual([]);
  });
  it("an ADOPTED row (the command reports a different client id and name): the lookup row's preferred name is NOT used; the loader reads the command's id", async () => {
    scenario.clientPath = "existing";
    scenario.existingPreferred = "Lookup Pref";
    scenario.commandClient = { id: RACE_WINNER_ID, name: "Adopted Stored" };
    scenario.clientsById = { [RACE_WINNER_ID]: { name: "Adopted Stored", preferred_name: "Adopted Pref" } };
    const res = await publicBookAppointmentAction(invited());
    expect(res.ok, res.ok ? "" : res.error).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body).toMatch(/^Adopted Pref booked /);
    expect(notifications[0].body).not.toContain("Lookup Pref");
    expect(loaderReads).toEqual([RACE_WINNER_ID]);
  });
});
