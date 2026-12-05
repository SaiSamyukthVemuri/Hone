import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvitationViewState } from "@/lib/waitlist/invitation-offer";
import { createHash, createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// WAIT-03 B3 — the recipient's server actions.
//
// The load-bearing claims:
//   * possession of the LINK alone never books or declines;
//   * no action return value can carry the proof code, the capability or the
//     proofChallengeId -- those are scanned for, not assumed absent;
//   * out-of-scope slots are never serialised to the browser at all.

const CODE = "c".repeat(64);
const CAPABILITY = "b".repeat(64);
const CHALLENGE_ID = "9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const TOKEN = "a".repeat(64);
const STUDIO = "22222222-2222-4222-8222-222222222222";
const SERVICE = "55555555-5555-4555-8555-555555555555";
const ENTRY = "44444444-4444-4444-8444-444444444444";

process.env.APPOINTMENT_SIGNING_SECRET =
  process.env.APPOINTMENT_SIGNING_SECRET ?? "test-signing-secret-at-least-32-bytes-long";

const cookieJar = new Map<string, string>();

/**
 * THE RENDER PHASE, in which cookies cannot be written.
 *
 * Next permits `cookies().set` only when the request store's phase is
 * `"action"`, and throws `ReadonlyRequestCookiesError` otherwise. `page.tsx`
 * renders through `loadInvitationAction`, so any recovery that clears a cookie
 * runs in BOTH phases and must survive the one that refuses. Flipping this
 * reproduces that refusal exactly.
 */
const cookiesReadonly = { on: false };

/** The cookie value the action itself would write: capability + its binding. */
function signedCapability(
  token: string,
  capability: string,
  // Default well inside the database's 30 minutes; tests that care pass their own.
  expiresAt: string = new Date(Date.now() + 20 * 60_000).toISOString(),
): string {
  // Epoch millis, matching the action: an ISO string carries its own dot.
  const ms = String(Date.parse(expiresAt));
  const bound = [
    createHash("sha256").update(token, "utf8").digest("hex"),
    capability,
    ms,
  ].join(".");
  const sig = createHmac("sha256", process.env.APPOINTMENT_SIGNING_SECRET as string)
    .update(bound)
    .digest("hex");
  return `${capability}.${ms}.${sig}`;
}
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (cookieJar.has(k) ? { value: cookieJar.get(k) } : undefined),
    set: (k: string, v: string) => {
      if (cookiesReadonly.on) {
        throw new Error(
          "Cookies can only be modified in a Server Action or Route Handler.",
        );
      }
      if (v === "") cookieJar.delete(k);
      else cookieJar.set(k, v);
    },
  }),
  headers: async () => new Headers(),
}));

const resolveInvitation = vi.fn();
const beginRecipientProof = vi.fn();
const completeRecipientProof = vi.fn();
const declineInvitation = vi.fn();
const declineWithAnswers = vi.fn();
const requestWithdrawal = vi.fn();
vi.mock("@/lib/booking/waitlist-invitation", async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    resolveInvitation: (...a: unknown[]) => resolveInvitation(...a),
    beginRecipientProof: (...a: unknown[]) => beginRecipientProof(...a),
    completeRecipientProof: (...a: unknown[]) => completeRecipientProof(...a),
    declineInvitation: (...a: unknown[]) => declineInvitation(...a),
    declineWithAnswers: (...a: unknown[]) => declineWithAnswers(...a),
    requestWithdrawal: (...a: unknown[]) => requestWithdrawal(...a),
  };
});

const fetchPublicSlotsAction = vi.fn();
const publicBookAppointmentAction = vi.fn();
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: (...a: unknown[]) => fetchPublicSlotsAction(...a),
  publicBookAppointmentAction: (...a: unknown[]) => publicBookAppointmentAction(...a),
}));

/**
 * The RANGE helper, which is what the offer walk calls now.
 *
 * It replaced per-date `fetchPublicSlotsAction` calls precisely because that
 * action rate-limits itself: a window wider than the allowance drained its own
 * quota and the remaining days came back refused and were silently skipped.
 *
 * The shim keeps every existing per-date expectation working — tests still set
 * `fetchPublicSlotsAction` per date and still read its calls to see WHICH dates
 * were asked for — while the code under test exercises the real one-throttle
 * path. `dates` is what the walk decided to ask about, which is the thing those
 * assertions actually care about.
 */
const fetchPublicSlotsForDates = vi.fn(
  async ({ dates }: { dates: readonly string[] }) => {
    const slots: Array<{ start: string; end: string }> = [];
    for (const date of dates) {
      const res = await fetchPublicSlotsAction({ date });
      if (res?.ok) slots.push(...res.slots);
    }
    return { ok: true as const, slots, scanned: [...dates], skippedOutsideHorizon: [] };
  },
);
vi.mock("@/lib/booking/public-slot-range", () => ({
  fetchPublicSlotsForDates: (...a: unknown[]) =>
    (fetchPublicSlotsForDates as (...x: unknown[]) => unknown)(...a),
}));

/** Which limiter slugs were gated, and whether the gate let them through. */
const rateLimitCalls: string[] = [];
const rateLimitAllows = { allowed: true };
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicSlots: async ({ slug }: { slug: string }) => {
    rateLimitCalls.push(slug);
    return { allowed: rateLimitAllows.allowed };
  },
  // WAIT INTEGRATION-01. Added by the assembly, not by #686.
  //
  // #680 ships `limitWaitlistProofRequest` and #686 owns the only call site;
  // they are siblings off production, so on #686 alone this export does not
  // exist and this partial mock was complete. Once the assembly wires the
  // limiter into `requestInvitationProofAction`, a mock without it throws
  // "No export is defined" before any assertion in this file can run.
  //
  // ALLOWED BY DEFAULT, deliberately not configurable here: this file proves
  // what crosses the ACTION BOUNDARY. The throttle's own behaviour — that a
  // refusal mints no challenge and sends no mail — is proved against the real
  // database in tests/db/waitlist-integration-seams.db.test.ts.
  limitWaitlistProofRequest: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));

/**
 * The invited entry's stored phone.
 *
 * A STRING BY DEFAULT, because that is the ordinary case and every pre-existing
 * test in this file assumes a booking can complete. `null` is the case the
 * public join form makes reachable — it labels the field "Phone (optional)" —
 * and it is exercised explicitly below.
 */
const entryFixture = { phone: "555 0100" as string | null };
// P2-D: the studio's zone is what the day filter must resolve against.
// `horizonMonths` is the studio's OWN configured public-booking horizon. It
// stays null for every test that does not care -- which is how the studios row
// actually arrives when nobody has set one -- so those tests keep reading the
// default. P2-B sets it explicitly, because a horizon the runtime is supposed
// to READ must not be the same number it would have FALLEN BACK to.
const studioFixture = {
  managed: false,
  /** HON-83 / 0412: studios.suspended_at; null = active. */
  suspendedAt: null as string | null,
  timezone: "America/Toronto",
  horizonMonths: null as number | null,
  /** The stored admission mode; undefined models a row that carries no admission columns. */
  admissionMode: undefined as string | undefined,
  /** 0323 marker: applied | absent (not yet applied) | error (any other failure). */
  closedInvitedRule: "absent" as "applied" | "absent" | "error",
};
/**
 * The service the invitation is scoped to.
 *
 * ELIGIBLE BY DEFAULT — an active consultation — because that is the journey
 * every other test in this file exercises. P2-A varies it: a waitlist
 * invite-to-book is the new-client CONSULTATION path, so an invitation naming
 * anything else is an offer the booking command can never accept.
 */
const serviceFixture = {
  name: "Consultation",
  modality: "consultation" as string | null,
  active: true as boolean | null,
};

/**
 * EVERY CALL TO THE IDENTITY COMMAND, with the secrets it was given.
 *
 * This is how the suite proves the booking seam reads identity through 0192's
 * capability-gated command rather than off the table — and proves WHICH token
 * and capability it presented, since passing the wrong pair would be a real
 * authorisation defect that a shape-only assertion would miss.
 */
const bookingStateFixture: { rows: Array<Record<string, unknown>> } = { rows: [] };
const identityRpcCalls: Array<{ fn: string; token: string; capability: string }> = [];

/**
 * What the identity command answers, beyond the capability check the mock does
 * for itself. `resolved` is the ordinary case; a test sets a refusal to model a
 * closed invitation, which the real command reports the same way.
 */
const identityFixture = {
  result: "resolved" as string,
  /**
   * Make a REFUSAL carry identity columns anyway.
   *
   * The shipped command never does this — every refusal returns all three
   * columns null, proved against real PostgreSQL. That is exactly why the
   * `result` check needs its own test: with a well-behaved database the check
   * is unreachable, so a mutation that deleted it would pass every other
   * assertion here. This models a database that stops honouring the contract
   * and pins that this layer trusts `result`, not the presence of fields.
   */
  leakOnRefusal: false,
  /** Model a driver/network failure rather than a refusal the command authored. */
  transportError: false,
};

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    // 0192's gated recipient-identity read. The mock reproduces the ONE rule
    // that matters at this seam: identity is returned for the CURRENT
    // capability and for nothing else, and every refusal carries all three
    // columns null. A bearer, a wrong, a stale or a cross-invitation capability
    // therefore yields no identity here exactly as it does in the database —
    // proved against real PostgreSQL in tests/db/waitlist-recipient-proof.
    rpc: async (fn: string, args: Record<string, unknown>) => {
      // HON-7 / 0313: the reopen lookup. Answered from a fixture, never recorded as
      // an identity call (it carries no capability).
      if (fn === "waitlist_closed_invited_booking_enabled") {
        if (studioFixture.closedInvitedRule === "applied") return { data: true, error: null };
        return {
          data: null,
          error: { code: studioFixture.closedInvitedRule === "absent" ? "PGRST202" : "XX000", message: "x" },
        };
      }
      if (fn === "waitlist_invitation_booking_state") {
        return { data: bookingStateFixture.rows, error: null };
      }
      identityRpcCalls.push({
        fn,
        token: String(args?.p_raw_token),
        capability: String(args?.p_raw_capability),
      });
      if (fn !== "resolve_waitlist_invitation_recipient_identity") {
        throw new Error(`unexpected service-role rpc: ${fn}`);
      }
      if (identityFixture.transportError) {
        return { data: null, error: { message: "connection reset" } };
      }
      const refusal =
        identityFixture.result !== "resolved"
          ? identityFixture.result
          : args?.p_raw_capability !== CAPABILITY
            ? "proof_invalid"
            : null;
      return refusal
        ? {
            data: [
              identityFixture.leakOnRefusal
                ? {
                    result: refusal,
                    name: "Chloe",
                    email: "chloe@example.test",
                    phone: entryFixture.phone,
                  }
                : { result: refusal, name: null, email: null, phone: null },
            ],
            error: null,
          }
        : {
            data: [
              {
                result: "resolved",
                name: "Chloe",
                email: "chloe@example.test",
                phone: entryFixture.phone,
              },
            ],
            error: null,
          };
    },
    from: (table: string) => {
      // THE TRIPWIRE. 0185 revokes every table privilege on
      // new_client_waitlist_entries from service_role by name, so a direct read
      // returns 42501 in production and strands the booking silently — which is
      // exactly the defect integration caught. Reintroducing one must be loud
      // here rather than quiet everywhere, so it throws instead of answering.
      if (table === "new_client_waitlist_entries") {
        throw new Error(
          "forbidden direct read of new_client_waitlist_entries: 0185 revokes it " +
            "from service_role; identity comes from " +
            "resolve_waitlist_invitation_recipient_identity",
        );
      }
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        select: self, eq: self,
        maybeSingle: async () =>
          table === "studios"
            ? {
                data: {
                  studio_managed_appointments: studioFixture.managed,
                  suspended_at: studioFixture.suspendedAt,
                  slug: "studio-a",
                  name: "Studio A",
                  timezone: studioFixture.timezone,
                  public_booking_horizon_months: studioFixture.horizonMonths,
                  ...(studioFixture.admissionMode
                    ? {
                        new_client_admission_mode: studioFixture.admissionMode,
                        new_client_admission_mode_set_at: "2026-09-01T00:00:00.000Z",
                      }
                    : {}),
                },
                error: null,
              }
            : {
                data: {
                  name: serviceFixture.name,
                  default_duration_minutes: 45,
                  modality: serviceFixture.modality,
                  active: serviceFixture.active,
                },
                error: null,
              },
      });
      return chain;
    },
  }),
}));

const {
  bookInvitationSlotAction,
  declineInvitationAction,
  noLongerNeedAction,
  noTimesWorkAction,
  loadInvitationAction,
  requestInvitationProofAction,
  submitInvitationProofAction,
} = await import("@/app/invitation/[token]/actions");

function liveResolve(weekdays: number[] | null = null) {
  return {
    kind: "live",
    invitation: {
      invitationId: "inv-1", studioId: STUDIO, entryId: ENTRY,
      expiresAt: "2026-10-31T12:00:00Z",
      recipientContactHash: "d".repeat(64),
      scope: {
        serviceId: SERVICE, startDate: "2026-10-01", endDate: "2026-10-31",
        allowedWeekdays: weekdays,
      },
    },
  };
}

/** Every string anywhere in the value, however deeply nested. */
function allStrings(v: unknown, acc: string[] = []): string[] {
  if (typeof v === "string") acc.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, acc));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => allStrings(x, acc));
  return acc;
}

// THE CLOCK IS PART OF THE FIXTURE. The invitation fixture is scoped to
// 2026-10-01..31 (and expires 2026-10-31T12:00Z), and the action resolves "today"
// against the clock, so a test run against the REAL clock goes red once October
// is over: P2-D failed on every branch from 26 Oct (Auckland) with no October
// Monday left, and the out-of-scope tests fail from 1 Nov. Only `Date` is
// faked (the action awaits real promises, and faking timers wholesale would
// stall them); the horizon block below sets its own instant on top of this.
const SUITE_NOW = new Date("2026-10-01T12:00:00.000Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SUITE_NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  studioFixture.timezone = "America/Toronto";
  cookieJar.clear();
  cookiesReadonly.on = false;
  for (const m of [resolveInvitation, beginRecipientProof, completeRecipientProof,
                   declineInvitation, declineWithAnswers, requestWithdrawal, fetchPublicSlotsAction, publicBookAppointmentAction]) m.mockReset();
  // Calls only — `mockReset` would discard the shim's implementation, and a
  // test reading `mock.calls[0]` must see THIS test's first call, not a
  // previous one's.
  fetchPublicSlotsForDates.mockClear();
  rateLimitCalls.length = 0;
  rateLimitAllows.allowed = true;
  identityRpcCalls.length = 0;
  identityFixture.result = "resolved";
  identityFixture.leakOnRefusal = false;
  identityFixture.transportError = false;
  resolveInvitation.mockResolvedValue(liveResolve());
  fetchPublicSlotsAction.mockResolvedValue({ ok: true, slots: [] });
  entryFixture.phone = "555 0100";
  studioFixture.timezone = "America/Toronto";
  studioFixture.horizonMonths = null;
  studioFixture.managed = false;
  studioFixture.suspendedAt = null;
  studioFixture.admissionMode = undefined;
  studioFixture.closedInvitedRule = "absent";
  serviceFixture.name = "Consultation";
  serviceFixture.modality = "consultation";
  serviceFixture.active = true;
});

// ===========================================================================
// THE PHONE — the field that made every booking impossible
// ===========================================================================
//
// `publicBookAppointmentAction` rejects a new-client submission with no phone
// at an UNCONDITIONAL gate, before invitation authorization or redemption. This
// action sent name and email and nothing else, so every recipient booking
// stopped at "Please enter a phone number" — with no field anywhere on the
// invitation surface to enter one. The offer, the proof and the scope were all
// correct and the journey still could not complete.

// ===========================================================================
// THE ROUTE MUST BE REACHABLE BY THE PEOPLE IT IS FOR
// ===========================================================================
//
// Every recipient is logged out and has never had an account. The auth
// middleware allowlists public routes EXPLICITLY, and `/invitation/` was
// missing — so every recipient was redirected to the practitioner `/login`
// before the page or any of its actions could run, making the whole feature
// unreachable by its only audience.
//
// It survived eight review rounds and every green CI run, because nothing
// exercised the route as an anonymous visitor: these tests call the server
// actions directly, which never touches middleware, and no browser spec opens
// the URL logged out. A source pin is the cheap guard that would have caught it.

describe("the invitation route clears the anonymous-visitor gate", () => {
  const MW = readFileSync(
    path.resolve(__dirname, "../../../lib/supabase/middleware.ts"),
    "utf8",
  );

  it("is allowlisted by prefix, so the [token] segment is honoured", () => {
    expect(MW).toMatch(/pathname\.startsWith\("\/invitation\/"\)/);
  });

  it("NON-VACUITY — the pin can tell a missing entry from a present one", () => {
    // A route nobody has allowlisted must NOT match, or the assertion above
    // would pass for any string at all.
    expect(MW).not.toMatch(/pathname\.startsWith\("\/not-a-real-route\/"\)/);
  });

  it("sits with the other token-authenticated public flows", () => {
    // Same shape as /cancel, /reschedule, /manage, /intake: possession of a
    // signed or bearer token is what the route itself verifies. Reaching the
    // page is not authorisation.
    for (const sibling of ["/cancel/", "/reschedule/", "/manage/", "/intake/"]) {
      expect(MW.includes(`pathname.startsWith("${sibling}")`), sibling).toBe(true);
    }
  });
});

describe("the booking carries a phone, because the engine requires one", () => {
  it("sends the entry's STORED phone", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });

    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");

    expect(publicBookAppointmentAction).toHaveBeenCalledTimes(1);
    const fd = publicBookAppointmentAction.mock.calls[0][0] as FormData;
    expect(fd.get("phone")).toBe("555 0100");
    // NON-VACUITY: the engine's own gate is what this satisfies.
    expect(fd.get("client_type")).toBe("new");
  });

  it("PREFERS THE STORED NUMBER over anything the client sends", async () => {
    // Whoever holds the link must not be able to write a phone onto the client
    // record this booking creates when the studio already holds the real one.
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });

    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z", "999 9999");

    const fd = publicBookAppointmentAction.mock.calls[0][0] as FormData;
    expect(fd.get("phone")).toBe("555 0100");
    expect(fd.get("phone")).not.toBe("999 9999");
  });

  it("uses a TYPED number only where the entry has none", async () => {
    // Joining a waitlist makes the phone optional, so this is an ordinary
    // entry rather than a broken one.
    entryFixture.phone = null;
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });

    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z", "  416 555 0000  ");

    const fd = publicBookAppointmentAction.mock.calls[0][0] as FormData;
    expect(fd.get("phone")).toBe("416 555 0000");
  });

  it("NEVER REACHES THE ENGINE with no phone at all", async () => {
    // The old behaviour: the attempt went through and came back with the public
    // form's error for a field this surface never showed. Failing before the
    // call keeps the recipient on the offer they are looking at.
    entryFixture.phone = null;
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));

    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");

    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("offer");
  });

  it("a whitespace-only typed number is not a number", async () => {
    entryFixture.phone = null;
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));

    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z", "   ");

    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("offer");
  });

  it("THE OFFER ASKS FOR IT — phoneRequired is set only where none is stored", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));

    entryFixture.phone = null;
    const needs = await loadInvitationAction(TOKEN);
    expect(needs.kind).toBe("offer");
    expect((needs as { phoneRequired?: boolean }).phoneRequired).toBe(true);

    // NON-VACUITY, and the rule that matters: an entry that HAS a phone is
    // never asked for one.
    entryFixture.phone = "555 0100";
    const hasIt = await loadInvitationAction(TOKEN);
    expect(hasIt.kind).toBe("offer");
    expect((hasIt as { phoneRequired?: boolean }).phoneRequired).toBeUndefined();
  });
});

// ===========================================================================
// RECIPIENT IDENTITY — across 0185's revoke, through 0192's gated command
// ===========================================================================
//
// THE DEFECT THIS BLOCK EXISTS FOR. This surface used to read
// new_client_waitlist_entries directly with the service-role client. 0185
// revoked every table privilege on that table from service_role BY NAME, so the
// read returned 42501, the identity was always null, and bookInvitationSlotAction
// stopped before the booking engine — everywhere, not just locally. No component
// suite could see it, because offerState tolerates a null identity by design.
//
// The repair is a capability-gated 0192 command, never a table grant. What
// follows pins the seam: that the command is used, WITH WHICH secrets, and that
// every way of not being the proven recipient yields no identity and no booking.
describe("recipient identity comes from the gated command, not the table", () => {
  const bookable = () =>
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });
  const prove = () =>
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
  const identityCall = () =>
    identityRpcCalls.find((c) => c.fn === "resolve_waitlist_invitation_recipient_identity");

  it("USES THE COMMAND, with this invitation's token and the CURRENT capability", async () => {
    prove();
    bookable();
    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    const call = identityCall();
    expect(call, "identity must be read through the 0192 command").toBeDefined();
    // WHICH secrets it presented, not merely that it called something. Handing
    // the command a different token or a stale capability would be a real
    // authorisation defect, and a shape-only assertion could not see it.
    expect(call?.token).toBe(TOKEN);
    expect(call?.capability).toBe(CAPABILITY);
  });

  it("hands the booking action the EXACT stored identity", async () => {
    prove();
    bookable();
    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    const fd = publicBookAppointmentAction.mock.calls[0][0] as FormData;
    expect(fd.get("name")).toBe("Chloe");
    expect(fd.get("email")).toBe("chloe@example.test");
    expect(fd.get("phone")).toBe("555 0100");
  });

  it("BEARER ONLY: it never even asks for an identity, and books nothing", async () => {
    // Possession of the link must not reach the command at all — asking would
    // hand the database a bearer request to refuse, when there is nothing here
    // to ask about.
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(identityRpcCalls, "a bearer must not reach the identity command").toHaveLength(0);
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  /**
   * THE LOOP THIS BLOCK EXISTS TO CLOSE.
   *
   * A capability the DATABASE has rejected still carries a valid HMAC and a
   * future signed expiry in the cookie, so this surface kept treating the
   * browser as proven: the offer rendered as proven, Book hit the same refusal,
   * and "try again" was the one instruction that could never work. Every proof
   * refusal must instead drop the cookie and return the recipient to proof —
   * the same recovery the booking authority's in-scope `invitation_refused`
   * already used, not a second proof model.
   */
  const expectProofRecovery = (out: InvitationViewState, why: string) => {
    expect(out.kind, `${why} — must return the proof state`).toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice, `${why} — must explain the lapse`).toBe("proof_lapsed");
    expect(out.stage.kind, `${why} — proof must restart`).toBe("required");
    expect(
      cookieJar.has("wl_proof_capability"),
      `${why} — the dead capability must be dropped`,
    ).toBe(false);
    // `kind: "proof"` carries no slots at all, so a refused recipient cannot be
    // shown selectable times — that is a type-level guarantee, not an assertion
    // this test has to make.
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
  };

  it("WRONG CAPABILITY: proof restarts and the booking engine is never reached", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, "e".repeat(64)));
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(identityCall()?.capability).toBe("e".repeat(64));
    expectProofRecovery(out, "a wrong capability");
  });

  it("CROSS-INVITATION: another invitation's capability restarts proof", async () => {
    // At this seam a capability minted for a different invitation is simply not
    // this invitation's current one, which is exactly how the database refuses
    // it — the cross-invitation and cross-studio cases are proved against real
    // PostgreSQL in tests/db/waitlist-recipient-proof.db.test.ts.
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, "f".repeat(64)));
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expectProofRecovery(out, "another invitation's capability");
  });

  for (const refusal of ["proof_invalid", "proof_expired", "proof_required"]) {
    it(`${refusal.toUpperCase()}: the cookie is cleared and proof restarts`, async () => {
      prove();
      bookable();
      identityFixture.result = refusal;
      const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
      expectProofRecovery(out, refusal);
    });
  }

  it("ONLY `resolved` yields an identity — a refusal carrying fields is still a refusal", async () => {
    // The shipped command returns all three columns null on every refusal, so
    // with a well-behaved database this rule is unreachable and a test that
    // relied on the nulls would prove nothing about it. The database is made to
    // break its contract here instead: the refusal arrives WITH a name and an
    // address, and this layer must still book nothing, because it reads
    // `result` rather than inferring authorisation from the presence of data.
    prove();
    bookable();
    identityFixture.result = "proof_expired";
    identityFixture.leakOnRefusal = true;
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expectProofRecovery(out, "a refusal carrying identity columns");
  });

  // ---------------------------------------------------------------------
  // NON-PROOF FAILURES ARE NOT PROOF FAILURES
  // ---------------------------------------------------------------------
  //
  // Telling a recipient whose proof is perfectly good to start over — and
  // dropping their live capability on the way — is its own defect. Only the
  // three results that actually speak about proof may reach that recovery.
  for (const other of ["not_live", "invalid_token", "invalid_input", "identity_unavailable"]) {
    it(`${other}: fails closed WITHOUT claiming the proof lapsed`, async () => {
      prove();
      bookable();
      identityFixture.result = other;
      const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
      expect(publicBookAppointmentAction).not.toHaveBeenCalled();
      expect(out.kind, `${other} must not be dressed up as a proof state`).toBe("error");
      expect(
        cookieJar.has("wl_proof_capability"),
        `${other} says nothing about proof, so a live capability must survive`,
      ).toBe(true);
    });
  }

  it("a TRANSPORT failure is not a lapsed proof either", async () => {
    prove();
    bookable();
    identityFixture.transportError = true;
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("error");
    if (out.kind !== "error") throw new Error("unreachable");
    expect(out.retryable, "a transport failure IS worth retrying").toBe(true);
    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });

  // ---------------------------------------------------------------------
  // THE RENDER PATH RECOVERS THE SAME WAY
  // ---------------------------------------------------------------------
  it("RELOAD with a still-signed cookie the DATABASE rejects does not render as proven", async () => {
    // The exact loop: HMAC valid, signed expiry in the future, capability dead.
    // Before this repair the offer rendered as proven and every Book failed.
    prove();
    identityFixture.result = "proof_invalid";
    const out = await loadInvitationAction(TOKEN);
    expect(out.kind, "a rejected capability must not paint a proven offer").toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice).toBe("proof_lapsed");
    expect(out.stage.kind).toBe("required");
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });

  it("and the RENDER recovery survives a phase that cannot write cookies", async () => {
    // `page.tsx` renders through `loadInvitationAction`, and Next only permits
    // `cookies().set` in the ACTION phase — it throws otherwise. The recovery
    // must degrade to a no-op clear rather than turning a stale capability into
    // a 500 on the invitation page, so the state is still proof-required and
    // still explains itself.
    prove();
    identityFixture.result = "proof_invalid";
    cookiesReadonly.on = true;
    try {
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("proof");
      if (out.kind !== "proof") throw new Error("unreachable");
      expect(out.notice).toBe("proof_lapsed");
      expect(out.stage.kind).toBe("required");
    } finally {
      cookiesReadonly.on = false;
    }
  });

  it("THE RENDER PATH is gated the same way — an unproven offer asks for nothing", async () => {
    await loadInvitationAction(TOKEN);
    expect(identityRpcCalls, "an unproven render must not read identity").toHaveLength(0);
  });

  it("and a PROVEN render reads it through the command", async () => {
    prove();
    await loadInvitationAction(TOKEN);
    expect(identityCall()?.capability).toBe(CAPABILITY);
  });
});

describe("the link alone is not authorisation", () => {
  it("cannot book without a proven capability, and never reaches the booking engine", async () => {
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  it("cannot decline without a proven capability, and never reaches the command", async () => {
    const out = await declineInvitationAction(TOKEN);
    expect(declineInvitation).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  it("with the decline-answers flag ON, a plain decline is refused even with a proven capability: no command, no mutation (a direct POST cannot reach it)", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    declineInvitation.mockResolvedValue({ kind: "declined" });
    vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
    try {
      const out = await declineInvitationAction(TOKEN);
      expect(declineInvitation).not.toHaveBeenCalled();
      expect(out.kind).not.toBe("declined");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("with the flag OFF a proven plain decline still goes through unchanged", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    declineInvitation.mockResolvedValue({ kind: "declined" });
    delete process.env.WAITLIST_DECLINE_ANSWERS;
    const out = await declineInvitationAction(TOKEN);
    expect(declineInvitation).toHaveBeenCalledTimes(1);
    expect(out.kind).toBe("declined");
  });

  it("books once a capability exists, through the SHARED booking engine", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(publicBookAppointmentAction).toHaveBeenCalledTimes(1);
    const fd = publicBookAppointmentAction.mock.calls[0][0] as FormData;
    expect(fd.get("invitation_token")).toBe(TOKEN);
    expect(fd.get("invitation_capability")).toBe(CAPABILITY);
    // The invited identity is read server-side; the recipient types no address.
    expect(fd.get("email")).toBe("chloe@example.test");
    expect(fd.get("name")).toBe("Chloe");
    expect(out.kind).toBe("booked");
  });

  it("clears the capability once it has been spent", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });
    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });
});

describe("secrets never cross the action boundary", () => {
  it("a verified proof returns no capability, code or challenge id", async () => {
    completeRecipientProof.mockResolvedValue({
      kind: "verified", rawCapability: CAPABILITY, expiresAt: "2026-10-07T12:30:00Z",
    });
    const out = await submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" });
    const strings = allStrings(out);
    expect(strings).not.toContain(CAPABILITY);
    expect(strings).not.toContain(CODE);
    expect(strings).not.toContain(CHALLENGE_ID);
    // The capability went to an httpOnly cookie instead -- signed and bound to
    // this invitation, so the stored value is not the bare credential either.
    expect(cookieJar.get("wl_proof_capability")).toBe(
      // Signed over the DATABASE's expiry, which is what the command returned.
      signedCapability(TOKEN, CAPABILITY, "2026-10-07T12:30:00Z"),
    );
  });

  it("a requested code returns neither the code nor its challenge id", async () => {
    beginRecipientProof.mockResolvedValue({
      kind: "challenge_issued", proofChallengeId: CHALLENGE_ID, rawChallenge: CODE,
      expiresAt: "2026-10-07T12:20:00Z", deliveryContact: "chloe@example.test",
      maskedContact: "c•••@example.test",
    });
    const out = await requestInvitationProofAction(TOKEN);
    const strings = allStrings(out);
    expect(strings).not.toContain(CODE);
    expect(strings).not.toContain(CHALLENGE_ID);
    expect(strings).not.toContain("chloe@example.test");
  });

  it("REQUESTING A NEW CODE DROPS THE OLD COOKIE", async () => {
    // `begin_waitlist_invitation_proof` clears the database capability when it
    // mints a replacement, but the signed cookie is independent of that: its
    // HMAC binds a capability to a token and its expiry is the COOKIE's, not
    // the database's. Leaving it meant a later reload verified the signature,
    // saw a still-future expiry, and rendered `proven` against a capability the
    // database would already reject.
    //
    // Reachable without anything exotic: a second tab still on the proof form,
    // or the `decline_unavailable` path that returns the proof screen without
    // clearing its cookie. Asking for a fresh code is the ordinary move from
    // either.
    cookieJar.set(
      "wl_proof_capability",
      signedCapability(TOKEN, CAPABILITY, "2026-10-07T12:30:00Z"),
    );
    beginRecipientProof.mockResolvedValue({
      kind: "challenge_issued", proofChallengeId: CHALLENGE_ID, rawChallenge: CODE,
      expiresAt: "2026-10-07T12:20:00Z", deliveryContact: "chloe@example.test",
      maskedContact: "c•••@example.test",
    });

    await requestInvitationProofAction(TOKEN);

    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });

  it("NON-VACUITY — a failed begin leaves the cookie alone", async () => {
    // Only a REPLACEMENT invalidates the old capability. Clearing on every
    // outcome would log out a recipient whose request merely failed to send.
    cookieJar.set(
      "wl_proof_capability",
      signedCapability(TOKEN, CAPABILITY, "2026-10-07T12:30:00Z"),
    );
    beginRecipientProof.mockResolvedValue({ kind: "unavailable" });

    await requestInvitationProofAction(TOKEN);

    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });

  it("PROOF SUBMISSION IS THROTTLED BEFORE THE FIRST DATABASE READ", async () => {
    // 0192 bounds a challenge to five wrong GUESSES; it does not bound REQUEST
    // VOLUME, and the two are different protections. Unlimited submissions drove
    // indexed lookups on a public endpoint for an invalid token — and, with a
    // VALID one, kept taking the invitation row's lock past the fifth attempt
    // merely to be told `too_many_attempts`, contending with the real
    // recipient's verification or redemption. The counter cannot stop that: it
    // is consulted only once the row has been reached.
    rateLimitAllows.allowed = false;

    const out = await submitInvitationProofAction(TOKEN, CODE, {
      maskedContact: "c•••@example.test",
      expiresAt: "2026-10-07T12:20:00Z",
    });

    expect(rateLimitCalls).toContain("invitation-proof-submit");
    // Refused BEFORE any read: the resolve never ran, so a refusal is free.
    expect(resolveInvitation).not.toHaveBeenCalled();
    expect(completeRecipientProof).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  it("NON-VACUITY — an allowed submission still reaches the command", async () => {
    // Without this the assertions above would pass against an action that never
    // worked at all.
    completeRecipientProof.mockResolvedValue({ kind: "invalid", remainingAttempts: 4 });

    await submitInvitationProofAction(TOKEN, CODE, {
      maskedContact: "c•••@example.test",
      expiresAt: "2026-10-07T12:20:00Z",
    });

    expect(rateLimitCalls).toContain("invitation-proof-submit");
    expect(completeRecipientProof).toHaveBeenCalledTimes(1);
  });

  it("the first paint carries no invitation identifiers at all", async () => {
    const strings = allStrings(await loadInvitationAction(TOKEN));
    for (const secret of ["d".repeat(64), ENTRY, STUDIO, "inv-1"]) {
      expect(strings, `${secret} must not reach the browser`).not.toContain(secret);
    }
  });
});

describe("out-of-scope slots are never serialised", () => {
  beforeEach(() => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    // Two candidate instants: a Wednesday and a Sunday, in Toronto.
    fetchPublicSlotsAction.mockResolvedValue({
      ok: true,
      slots: [
        { start: "2026-10-07T14:00:00.000Z", end: "2026-10-07T14:45:00.000Z" },
        { start: "2026-10-04T14:00:00.000Z", end: "2026-10-04T14:45:00.000Z" },
      ],
    });
  });

  it("drops days the offer does not permit", async () => {
    resolveInvitation.mockResolvedValue(liveResolve([3])); // Wednesdays only
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error(`expected offer, got ${out.kind}`);
    const dates = out.days.map((d) => d.date);
    expect(dates).toContain("2026-10-07");
    expect(dates, "a Sunday must not survive a Wednesdays-only offer").not.toContain("2026-10-04");
  });

  it("keeps both when the offer allows every day", async () => {
    resolveInvitation.mockResolvedValue(liveResolve(null));
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error(`expected offer, got ${out.kind}`);
    expect(out.days.length).toBeGreaterThanOrEqual(2);
  });
});

describe("terminal states are explicit", () => {
  it.each([
    ["expired", "expired"],
    ["released", "revoked"],
    // P1 4007891164. `loadInvitationAction` IS the reload path: all it can see
    // is that the invitation was spent, and that is not appointment evidence.
    // `already_redeemed` would assert a booking exists and send the recipient
    // after a confirmation that may never arrive.
    ["already_redeemed", "already_used"],
    ["declined", "declined"],
  ])("a %s invitation closes with reason %s", async (resolved, reason) => {
    resolveInvitation.mockResolvedValue({ kind: resolved });
    const out = await loadInvitationAction(TOKEN);
    expect(out.kind).toBe("closed");
    if (out.kind !== "closed") throw new Error("unreachable");
    expect(out.reason).toBe(reason);
  });

  it("an unreadable link is an error, not a silent empty page", async () => {
    resolveInvitation.mockResolvedValue({ kind: "invalid_token" });
    expect((await loadInvitationAction(TOKEN)).kind).toBe("error");
  });
});

// P2-A. Every booking failure used to re-render the offer with no message and
// leave the capability in place, so a spent invitation showed live selectable
// times and an ordinary retry looked like the tap had done nothing.
describe("P2-A — a refused booking says what happened", () => {
  beforeEach(() => { cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY)); });

  it("a CONSUMED invitation becomes terminal, not a live offer", async () => {
    publicBookAppointmentAction.mockResolvedValue({
      ok: false, code: "invitation_consumed",
      error: "Your invitation has been used, but we couldn't finish the booking.",
    });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("closed");
    if (out.kind !== "closed") throw new Error("unreachable");
    expect(out.reason).toBe("consumed_without_booking");
    // The capability authorises nothing now and must not survive.
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });

  it("a slot_taken refusal keeps the offer AND states the reason", async () => {
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "slot_taken", error: "x" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("offer");
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.refusal).toBe("slot_taken");
    // Still usable: the capability survives so the recipient can pick again.
    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });

  it("an unrecognised refusal is IN DOUBT, never a confident slot_taken", async () => {
    publicBookAppointmentAction.mockResolvedValue({ ok: false, error: "boom" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.refusal).toBe("unavailable");
  });

  it("a SUCCESSFUL booking carries no refusal", async () => {
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("booked");
  });
});

// P3-A. The first render used to treat the PRESENCE of any 64-hex cookie as
// proof, so a hand-set value rendered the slot list without proving. The cookie
// is now signed and bound to one invitation, and verified before anything
// renders.
describe("P3-A — the render gate is the authority gate", () => {
  it("an unsigned bare capability does not unlock the times", async () => {
    cookieJar.set("wl_proof_capability", CAPABILITY);
    const out = await loadInvitationAction(TOKEN);
    expect(out.kind, "a bare value must not read as proven").toBe("proof");
  });

  it("a forged signature does not unlock the times", async () => {
    cookieJar.set("wl_proof_capability", `${CAPABILITY}.${"f".repeat(64)}`);
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("a capability signed for a DIFFERENT invitation does not unlock this one", async () => {
    cookieJar.set("wl_proof_capability", signedCapability("z".repeat(64), CAPABILITY));
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("the properly signed cookie this action writes does unlock them", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    expect((await loadInvitationAction(TOKEN)).kind).toBe("offer");
  });

  it("a forged cookie cannot book either", async () => {
    cookieJar.set("wl_proof_capability", CAPABILITY);
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });
});

// P3-B. A failed decline used to return the proof screen with no explanation.
describe("0325 — an answers command that says the invitation is not live says so neutrally, never 'proof lapsed'", () => {
  beforeEach(() => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["not_live", "invalid_token"])("noTimesWorkAction: %s is a closed 'no longer active' screen, with the capability dropped", async (kind) => {
    declineWithAnswers.mockResolvedValue({ kind });
    const out = await noTimesWorkAction(TOKEN, "Mornings are impossible for me", "Thursday afternoons");
    expect(out.kind).toBe("closed");
    if (out.kind !== "closed") throw new Error("unreachable");
    expect(out.reason).toBe("no_longer_active");
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });
  it("noLongerNeedAction: invalid_token is the same neutral closed screen", async () => {
    requestWithdrawal.mockResolvedValue({ kind: "invalid_token" });
    const out = await noLongerNeedAction(TOKEN);
    expect(out.kind).toBe("closed");
    if (out.kind !== "closed") throw new Error("unreachable");
    expect(out.reason).toBe("no_longer_active");
  });
  it("a real proof problem is still the proof screen", async () => {
    declineWithAnswers.mockResolvedValue({ kind: "proof_expired" });
    const out = await noTimesWorkAction(TOKEN, "Mornings are impossible for me", "Thursday afternoons");
    expect(out.kind).toBe("proof");
  });
});

describe("P3-B — a failed decline says why", () => {
  beforeEach(() => { cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY)); });

  it.each(["proof_expired", "proof_invalid", "proof_required"])(
    "a %s decline explains the lapse and drops the dead capability",
    async (kind) => {
      declineInvitation.mockResolvedValue({ kind });
      const out = await declineInvitationAction(TOKEN);
      expect(out.kind).toBe("proof");
      if (out.kind !== "proof") throw new Error("unreachable");
      expect(out.notice).toBe("proof_lapsed");
      expect(cookieJar.has("wl_proof_capability")).toBe(false);
    },
  );

  it("an in-doubt decline says so, and KEEPS the capability", async () => {
    declineInvitation.mockResolvedValue({ kind: "unavailable" });
    const out = await declineInvitationAction(TOKEN);
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice).toBe("decline_unavailable");
    // The request may still have landed; discarding the credential would strand
    // a recipient who is about to retry.
    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });

  it("a decline against a DEAD invitation shows the terminal state, not a notice", async () => {
    declineInvitation.mockResolvedValue({ kind: "not_live" });
    resolveInvitation.mockResolvedValue({ kind: "already_redeemed" });
    const out = await declineInvitationAction(TOKEN);
    expect(out.kind).toBe("closed");
  });

  it("a successful decline is still terminal", async () => {
    declineInvitation.mockResolvedValue({ kind: "declined", entryId: ENTRY });
    expect((await declineInvitationAction(TOKEN)).kind).toBe("declined");
  });
});

// P2-A. `invitation_refused` is ambiguous at this layer: the booking action
// emits it both for an out-of-scope slot and for a capability that failed the
// gate. Treating them alike told a recipient whose proof had lapsed to "choose
// one of the times shown" and left the dead cookie in place.
describe("P2-A — a lapsed capability restarts proof; a bad slot does not", () => {
  beforeEach(() => { cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY)); });

  it("an IN-SCOPE slot refused means the proof lapsed: clear and re-prove", async () => {
    resolveInvitation.mockResolvedValue(liveResolve(null)); // every day offered
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "invitation_refused", error: "x" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice).toBe("proof_lapsed");
    expect(cookieJar.has("wl_proof_capability"), "a dead capability must not survive").toBe(false);
  });

  it("an OUT-OF-SCOPE slot refused keeps the offer and the capability", async () => {
    resolveInvitation.mockResolvedValue(liveResolve([1])); // Mondays only
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "invitation_refused", error: "x" });
    // 2026-10-07 is a Wednesday in Toronto.
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("offer");
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.refusal).toBe("not_permitted");
    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });
});

/** Calendar arithmetic on plain YYYY-MM-DD, independent of anything under test. */
function addDaysUtc(dateStr: string, days: number): string {
  return new Date(Date.parse(`${dateStr}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
function daysInclusive(fromStr: string, toStr: string): number {
  return (Date.parse(`${toStr}T00:00:00.000Z`) - Date.parse(`${fromStr}T00:00:00.000Z`))
    / 86_400_000 + 1;
}

// P2-B. The day list used to stop after 21 days with no pagination and no
// signal, so a longer offer silently lost its tail.
describe("P2-B — the whole authorised window is reachable", () => {
  // WHY THE CLOCK IS FROZEN HERE.
  //
  // The stop is `min(scope end, studio public-booking horizon)`, and the
  // horizon is `today + months * 31` — a function of WHEN THE SUITE RUNS. On
  // the real clock this block's boundary drifted a day per day until, on
  // 2026-09-13, `today + 93` reached the scope's own end: the horizon stopped
  // binding, the walk covered the entire 76-day scope, and the bound assertion
  // went red. No runtime behaviour changed on that day, and none is asserted
  // differently now. Freezing `now` turns the horizon into a fixture fact, so
  // the boundary is derivable instead of drifting.
  const FROZEN_NOW = new Date("2026-08-05T12:00:00.000Z");
  const FROZEN_TODAY = "2026-08-05"; // that instant's America/Toronto calendar date
  // FOUR, deliberately NOT the default three: the runtime is supposed to read
  // the STUDIO's configured horizon, and a fixture sitting on the default
  // cannot tell "read the studio" apart from "fell back".
  const HORIZON_MONTHS = 4;
  const DAYS_PER_HORIZON_MONTH = 31; // lib/booking/horizon's conservative month
  const SCOPE_START = "2026-10-01";
  const SCOPE_END = "2026-12-15"; // 76 days — deliberately reaching PAST the horizon

  // Derived by plain calendar arithmetic, NOT by calling `horizonRangeInStudioTz`.
  // That function is part of the chain under test, so computing the expected
  // boundary with it would assert only that the code agrees with itself.
  const EXPECTED_SCAN_END = addDaysUtc(FROZEN_TODAY, HORIZON_MONTHS * DAYS_PER_HORIZON_MONTH);
  const EXPECTED_DAYS = daysInclusive(SCOPE_START, EXPECTED_SCAN_END);
  const RETIRED_CAP_DAYS = 21; // the arbitrary constant this replaced

  beforeEach(() => {
    // Only `Date` is faked. The action awaits real promises, and faking timers
    // wholesale would stall them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FROZEN_NOW);
    studioFixture.horizonMonths = HORIZON_MONTHS;
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    fetchPublicSlotsAction.mockImplementation(async ({ date }: { date: string }) => ({
      ok: true,
      slots: [{ start: `${date}T14:00:00.000Z`, end: `${date}T14:45:00.000Z` }],
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // THE FIXTURE MUST ACTUALLY POSE THE QUESTION. If the horizon ever landed on
  // or past the scope's end, every assertion below would still pass while
  // proving only that the walk respects `endDate` — which is the precise way
  // this block went vacuous before. Fail loudly instead.
  it("poses a scope that genuinely OUTRUNS the horizon", () => {
    expect(EXPECTED_SCAN_END < SCOPE_END).toBe(true);
    expect(EXPECTED_DAYS).toBeGreaterThan(RETIRED_CAP_DAYS);
    expect(EXPECTED_DAYS).toBeLessThan(daysInclusive(SCOPE_START, SCOPE_END));
  });

  function longOffer(weekdays: number[] | null) {
    const r = liveResolve(weekdays);
    r.invitation.scope.startDate = SCOPE_START;
    r.invitation.scope.endDate = SCOPE_END;
    resolveInvitation.mockResolvedValue(r);
  }

  it("renders days far beyond the old 21-day cap", async () => {
    longOffer(null);
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error(`expected offer, got ${out.kind}`);
    expect(out.days.length).toBeGreaterThan(RETIRED_CAP_DAYS);
  });

  it("reaches the final day the studio can actually be BOOKED on", async () => {
    // NOT blindly `scope.endDate`. The scan is intersected with the studio's
    // own public booking horizon, because `fetchPublicSlotsAction` refuses a
    // date beyond it — so a scope reaching past the horizon names dates that
    // are unbookable by ANY route, and walking them would spend the whole
    // budget discovering that one refusal at a time.
    //
    // The fixture studio configures FOUR months, so the walk stops at that
    // horizon rather than at the scope's later end — and the last day is
    // derived from the frozen clock, not day 21 and not a magic date.
    longOffer(null);
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");

    const dates = out.days.map((d) => d.date);
    expect(dates.length).toBe(EXPECTED_DAYS);
    expect(dates.length).toBeGreaterThan(RETIRED_CAP_DAYS * 2);
    const last = dates[dates.length - 1]!;
    expect(last).toBe(EXPECTED_SCAN_END);
    expect(last < SCOPE_END).toBe(true);
  });

  it("STOPS AT THE HORIZON, and does not query past it", async () => {
    // The bound that makes a mistyped `9999-12-31` finite. Without it the walk
    // allocated every date in the range before the first fetch.
    longOffer(null);
    await loadInvitationAction(TOKEN);

    // The loader is REACHED, once, for a real range — so none of what follows
    // can be satisfied by an offer that was never bookable in the first place.
    expect(fetchPublicSlotsForDates).toHaveBeenCalledTimes(1);
    const asked = (fetchPublicSlotsForDates.mock.calls[0]![0] as { dates: string[] }).dates;

    // A. MATERIALLY PAST THE RETIRED CAP — not "one more than 21".
    expect(asked.length).toBeGreaterThan(RETIRED_CAP_DAYS * 2);
    expect(asked).toContain(addDaysUtc(SCOPE_START, RETIRED_CAP_DAYS + 1));

    // B. AND IT STOPS AT THE STUDIO'S OWN HORIZON — the exact derived date,
    // strictly short of the scope it was given. An off-by-one either way, or a
    // fall back to the default three months, moves this and fails.
    expect(asked[asked.length - 1]).toBe(EXPECTED_SCAN_END);
    expect(asked.length).toBe(EXPECTED_DAYS);
    expect(EXPECTED_SCAN_END < SCOPE_END).toBe(true);
    for (const d of asked) expect(d <= EXPECTED_SCAN_END, d).toBe(true);
  });

  it("A THROTTLED READ IS AN ERROR, never an empty diary", async () => {
    // The rate limiter used to be applied PER DATE inside the action, so a wide
    // window drained its own quota and the refused days were silently skipped —
    // truncation again, this time environment-dependent and invisible to any
    // test without a configured limiter. The surface now gates once, and a
    // refusal is reported rather than rendered as "nothing is open".
    fetchPublicSlotsForDates.mockResolvedValueOnce({
      ok: false as const,
      error: "rate limited",
    } as never);
    longOffer(null);

    const out = await loadInvitationAction(TOKEN);
    expect(out.kind).not.toBe("offer");
  });

  it("a FAR-FUTURE endDate cannot explode the scan", async () => {
    // `0192` constrains the scope only to `start <= end`, so this is a legal
    // invitation. It used to allocate tens of thousands of dates before the
    // first fetch; `9999-12-31` could exhaust the invocation outright.
    const r = liveResolve(null);
    r.invitation.scope.startDate = SCOPE_START;
    r.invitation.scope.endDate = "9999-12-31";
    resolveInvitation.mockResolvedValue(r);

    const out = await loadInvitationAction(TOKEN);
    expect(out.kind).toBe("offer");
    const asked = (fetchPublicSlotsForDates.mock.calls[0]![0] as { dates: string[] }).dates;
    expect(asked.length).toBeLessThan(400);
  });

  it("returns nothing after endDate", async () => {
    longOffer(null);
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");
    for (const d of out.days) expect(d.date <= SCOPE_END).toBe(true);
  });

  it("queries only the days the offer permits", async () => {
    longOffer([1]); // Mondays only
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");
    // Every rendered day is a Monday, and the reads were not spent on the rest.
    for (const d of out.days) {
      expect(new Date(`${d.date}T12:00:00Z`).getUTCDay()).toBe(1);
    }
    expect(fetchPublicSlotsAction.mock.calls.length).toBeLessThan(20);
  });
});

// P2-D. The day filter used to build noon UTC and call it "noon in the studio's
// zone". For a studio at UTC+13/+14 that lands on the NEXT local day, so a
// Mondays-only offer queried Sundays, skipped Mondays, and rendered empty --
// silent unavailability, in the very loop rewritten to end silent truncation.
describe("P2-D — the day filter resolves against the studio's zone", () => {
  beforeEach(() => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    // 01:00Z on a given date is EARLY AFTERNOON the same day in Auckland, so a
    // slot returned for date D is genuinely on D in the studio's zone.
    fetchPublicSlotsAction.mockImplementation(async ({ date }: { date: string }) => ({
      ok: true,
      slots: [{ start: `${date}T01:00:00.000Z`, end: `${date}T01:45:00.000Z` }],
    }));
  });

  it("renders Mondays for a UTC+13 studio", async () => {
    studioFixture.timezone = "Pacific/Auckland";
    const r = liveResolve([1]); // Mondays only
    r.invitation.scope.startDate = "2026-10-01";
    r.invitation.scope.endDate = "2026-10-31";
    resolveInvitation.mockResolvedValue(r);

    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error(`expected offer, got ${out.kind}`);
    expect(out.days.length, "a Mondays-only Auckland offer must not render empty").toBeGreaterThan(0);
    // Every rendered day is a Monday IN AUCKLAND.
    for (const d of out.days) {
      const noonLocal = new Date(`${d.date}T01:00:00.000Z`);
      expect(
        noonLocal.toLocaleDateString("en-CA", { timeZone: "Pacific/Auckland", weekday: "short" }),
      ).toContain("Mon");
    }
  });

  it("still renders Mondays for a UTC-4 studio", async () => {
    studioFixture.timezone = "America/Toronto";
    const r = liveResolve([1]);
    r.invitation.scope.startDate = "2026-10-01";
    r.invitation.scope.endDate = "2026-10-31";
    resolveInvitation.mockResolvedValue(r);
    // Toronto: 14:00Z is mid-morning the same day.
    fetchPublicSlotsAction.mockImplementation(async ({ date }: { date: string }) => ({
      ok: true,
      slots: [{ start: `${date}T14:00:00.000Z`, end: `${date}T14:45:00.000Z` }],
    }));
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.days.length).toBeGreaterThan(0);
  });
});

// P3-A. A valid signature proves only that WE minted the cookie for THIS
// invitation. It said nothing about whether the capability was still live, so a
// reload inside the cookie's max-age rendered the slot list as proven after the
// capability had lapsed at the database.
describe("P3-A — a lapsed capability stops reading as proven", () => {
  it("an EXPIRED capability does not unlock the times", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY, past));
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("an expired capability cannot book either", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY, past));
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  it("a live capability still works", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    expect((await loadInvitationAction(TOKEN)).kind).toBe("offer");
  });

  it("the expiry is covered by the signature — editing it buys no time", async () => {
    const live = new Date(Date.now() + 20 * 60_000).toISOString();
    const future = new Date(Date.now() + 9_000_000).toISOString();
    const [cap, , sig] = signedCapability(TOKEN, CAPABILITY, live).split(".");
    // Same capability, same signature, a later expiry pasted in.
    cookieJar.set("wl_proof_capability", `${cap}.${future}.${sig}`);
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("an unreadable expiry is treated as lapsed, not as permission", async () => {
    // A signature over an unparseable expiry, assembled by hand.
    const badMs = "not-a-date";
    const bound = [createHash("sha256").update(TOKEN, "utf8").digest("hex"), CAPABILITY, badMs].join(".");
    const sig = createHmac("sha256", process.env.APPOINTMENT_SIGNING_SECRET as string).update(bound).digest("hex");
    cookieJar.set("wl_proof_capability", `${CAPABILITY}.${badMs}.${sig}`);
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("stores the database's own expiry, not one invented here", async () => {
    const dbExpiry = "2099-01-01T00:00:00.000Z";
    completeRecipientProof.mockResolvedValue({
      kind: "verified", rawCapability: CAPABILITY, expiresAt: dbExpiry,
    });
    await submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" });
    // Stored as epoch millis, but it is the DATABASE's instant, not a local one.
    expect(cookieJar.get("wl_proof_capability")).toContain(String(Date.parse(dbExpiry)));
  });
});

// P3-B. Proof succeeded but the capability could not be kept; the action used to
// claim `proven` anyway and then refuse every Book for want of a cookie it had
// never written.
describe("P3-B — proof is not claimed when it cannot be retained", () => {
  const REAL = process.env.APPOINTMENT_SIGNING_SECRET;
  afterEach(() => { process.env.APPOINTMENT_SIGNING_SECRET = REAL; });

  it("says so instead of painting an unusable slot list", async () => {
    delete process.env.APPOINTMENT_SIGNING_SECRET;
    completeRecipientProof.mockResolvedValue({
      kind: "verified", rawCapability: CAPABILITY, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    const out = await submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" });
    expect(out.kind, "an unusable offer must not be rendered as proven").toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice).toBe("proof_not_retained");
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });

  // P3-C. A cookie already in the jar must not survive the failure: `complete_`
  // has just overwritten the invitation's capability hash, so the old one is
  // dead at the database -- but its signature is still valid and its expiry has
  // not passed, so a reload would render it as proven and contradict the message
  // the recipient was just given.
  it("clears a cookie already in the jar rather than leaving a live-looking one", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    delete process.env.APPOINTMENT_SIGNING_SECRET;
    completeRecipientProof.mockResolvedValue({
      kind: "verified", rawCapability: CAPABILITY, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    const out = await submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" });
    expect(out.kind).toBe("proof");
    expect(cookieJar.has("wl_proof_capability"), "a stale cookie must not survive").toBe(false);
  });

  it("with the secret present, proof still lands normally", async () => {
    completeRecipientProof.mockResolvedValue({
      kind: "verified", rawCapability: CAPABILITY, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    const out = await submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" });
    expect(out.kind).toBe("offer");
  });
});

// ===========================================================================
// P2-A — THE INVITATION SERVICE MUST BE ONE THE BOOKING PATH CAN ACCEPT
// ===========================================================================
//
// A waitlist invite-to-book is the NEW-CLIENT CONSULTATION path. B2's scope
// evaluation honours `scope_service_id` and answers a different question -- is
// this slot inside the offered window -- so an invitation naming an ordinary
// treatment, or a service since deactivated, passed every check this surface
// made and rendered selectable times the booking command would refuse.
//
// The refusal now happens at the START of the journey. These tests assert the
// ABSENCE of the downstream calls, not just the returned state: a screen that
// says "closed" while still querying availability, minting proof codes or
// posting to the booking action would satisfy a state-only assertion.

describe("P2-A — an offer the booking path cannot accept is closed", () => {
  const SLOT = "2026-10-07T14:00:00.000Z";

  /** Every recipient action, so a surface added later cannot skip the check. */
  const everyAction: Array<[string, () => Promise<InvitationViewState>]> = [
    ["load", () => loadInvitationAction(TOKEN)],
    ["request proof", () => requestInvitationProofAction(TOKEN)],
    ["submit proof", () =>
      submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" })],
    ["decline", () => declineInvitationAction(TOKEN)],
    ["book", () => bookInvitationSlotAction(TOKEN, SLOT)],
  ];

  // 0204 `invited_book` refuses even a valid invitation while admission is closed, so the
  // screen must not list times it cannot book, and a late refusal must not read as "try again".
  describe("new-client admission is CLOSED", () => {
    beforeEach(() => {
      studioFixture.admissionMode = "closed";
      cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    });

    it.each(everyAction)("closes %s as admission_closed", async (_label, run) => {
      const out = await run();
      expect(out.kind).toBe("closed");
      if (out.kind !== "closed") throw new Error("unreachable");
      expect(out.reason).toBe("admission_closed");
    });

    it("lists NO times and never reaches the booking action or the proof email", async () => {
      const out = await loadInvitationAction(TOKEN);
      expect(out).not.toHaveProperty("days");
      expect(fetchPublicSlotsForDates).not.toHaveBeenCalled();
      await bookInvitationSlotAction(TOKEN, SLOT);
      await requestInvitationProofAction(TOKEN);
      expect(publicBookAppointmentAction).not.toHaveBeenCalled();
      expect(beginRecipientProof).not.toHaveBeenCalled();
    });

    it("an UNREADABLE mode fails closed with wording that does not claim the studio is closed", async () => {
      studioFixture.admissionMode = "not-a-mode";
      for (const [, run] of everyAction) {
        const out = await run();
        expect(out.kind).toBe("closed");
        if (out.kind !== "closed") throw new Error("unreachable");
        expect(out.reason).toBe("admission_unreadable");
      }
      expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    });

    it("once 0323 is applied (marker answers true) a CLOSED studio leaves the offer open", async () => {
      studioFixture.closedInvitedRule = "applied";
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).not.toBe("closed");
      expect(out).toHaveProperty("days");
    });

    it("a marker failure other than 'absent' fails closed with the non-asserting wording", async () => {
      studioFixture.closedInvitedRule = "error";
      for (const [, run] of everyAction) {
        const out = await run();
        if (out.kind !== "closed") throw new Error("unreachable");
        expect(out.reason).toBe("admission_unreadable");
      }
      expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    });

    it("the marker is never consulted for a studio that is not closed", async () => {
      studioFixture.admissionMode = "waitlist";
      studioFixture.closedInvitedRule = "error";
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).not.toBe("closed");
    });

    it.each(["waitlist", "open"])("%s admission leaves the offer open", async (mode) => {
      studioFixture.admissionMode = mode;
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).not.toBe("closed");
    });

    it("a refusal at commit that the re-read cannot confirm as closed uses the non-asserting wording, never 'try again'", async () => {
      studioFixture.admissionMode = "waitlist";
      publicBookAppointmentAction.mockResolvedValue({
        ok: false,
        error: "This studio is not accepting new-client bookings right now.",
        code: "new_client_admission_closed",
      });
      const out = await bookInvitationSlotAction(TOKEN, SLOT);
      expect(out.kind).toBe("closed");
      if (out.kind !== "closed") throw new Error("unreachable");
      // still waitlist on the re-read: not provably closed, so the non-asserting wording
      expect(out.reason).toBe("admission_unreadable");
    });

    it("a commit-time refusal that re-reads as closed says closed", async () => {
      studioFixture.admissionMode = "waitlist";
      publicBookAppointmentAction.mockImplementation(async () => {
        studioFixture.admissionMode = "closed"; // the owner closed it between load and commit
        return { ok: false, error: "x", code: "new_client_admission_closed" };
      });
      const out = await bookInvitationSlotAction(TOKEN, SLOT);
      if (out.kind !== "closed") throw new Error("unreachable");
      expect(out.reason).toBe("admission_closed");
    });
  });

  describe("an ACTIVE, same-studio, NON-CONSULTATION service", () => {
    beforeEach(() => {
      serviceFixture.name = "Laser — full leg";
      serviceFixture.modality = "laser";
      serviceFixture.active = true;
      // Proven, so nothing below can be explained away as "they never proved".
      cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    });

    it.each(everyAction)("closes %s as an unsupported offer", async (_label, run) => {
      const out = await run();
      expect(out.kind).toBe("closed");
      if (out.kind !== "closed") throw new Error("unreachable");
      expect(out.reason).toBe("unsupported_offer");
    });

    it("presents NO slots as bookable — the availability engine is never asked", async () => {
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("closed");
      // The state carries no `days` at all, and nothing walked the window.
      expect(out).not.toHaveProperty("days");
      expect(fetchPublicSlotsForDates).not.toHaveBeenCalled();
      expect(fetchPublicSlotsAction).not.toHaveBeenCalled();
    });

    it("writes NO appointment — the booking action is never reached", async () => {
      await bookInvitationSlotAction(TOKEN, SLOT);
      expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    });

    it("sends NO proof code for an offer that can never be booked", async () => {
      await requestInvitationProofAction(TOKEN);
      expect(beginRecipientProof).not.toHaveBeenCalled();
    });

    it("does not decline it either — the authority is never called", async () => {
      await declineInvitationAction(TOKEN);
      expect(declineInvitation).not.toHaveBeenCalled();
    });

    it("SUBSTITUTES NOTHING — the service named is the one refused", async () => {
      const out = await loadInvitationAction(TOKEN);
      if (out.kind !== "closed") throw new Error("unreachable");
      // The recipient sees what they were actually offered. A studio's real
      // consultation service is never quietly swapped in behind the name.
      expect(out.presentation?.serviceName).toBe("Laser — full leg");
    });

    it("is NOT the retryable error state — retrying cannot help", async () => {
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).not.toBe("error");
    });

    it("does not claim the studio withdrew the offer", async () => {
      const out = await loadInvitationAction(TOKEN);
      if (out.kind !== "closed") throw new Error("unreachable");
      // `revoked` is a factual claim about the operator's actions. Nothing here
      // knows it to be true, and the invitation is in fact still live.
      expect(out.reason).not.toBe("revoked");
    });
  });

  describe("a DEACTIVATED consultation service", () => {
    beforeEach(() => {
      serviceFixture.name = "Consultation";
      serviceFixture.modality = "consultation";
      serviceFixture.active = false;
      cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    });

    it("closes rather than offering times the booking path would refuse", async () => {
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("closed");
      if (out.kind !== "closed") throw new Error("unreachable");
      expect(out.reason).toBe("unsupported_offer");
      expect(fetchPublicSlotsForDates).not.toHaveBeenCalled();
    });

    it("a NULL active column fails closed rather than reading as permission", async () => {
      serviceFixture.active = null;
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("closed");
    });
  });

  describe("POSITIVE CONTROLS — the eligible journey is untouched", () => {
    beforeEach(() => {
      cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    });

    it("an explicit consultation modality still renders the offer", async () => {
      serviceFixture.modality = "consultation";
      serviceFixture.name = "First visit";
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("offer");
    });

    // The name fallback is part of the SHARED rule, not a second one: studios
    // that never set `modality` are recognised by the booking path the same way.
    it("an unset modality named like a consultation still renders the offer", async () => {
      serviceFixture.modality = null;
      serviceFixture.name = "New Client Consultation";
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).toBe("offer");
    });

    it("an eligible booking still reaches the booking action", async () => {
      publicBookAppointmentAction.mockResolvedValue({
        ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
      });
      const out = await bookInvitationSlotAction(TOKEN, SLOT);
      expect(publicBookAppointmentAction).toHaveBeenCalled();
      expect(out.kind).toBe("booked");
    });

    // NON-VACUITY. Without this the suite above could pass because the fixture
    // never produces a bookable offer at all.
    it("an eligible offer DOES walk the availability window", async () => {
      await loadInvitationAction(TOKEN);
      expect(fetchPublicSlotsForDates).toHaveBeenCalled();
    });
  });
});


describe("HON-7: reopening a spent invitation", () => {
  const BOOKED_ROW = {
    state: "booked",
    starts_at: "2026-10-15T14:00:00.000Z",
    studio_id: STUDIO,
    service_id: SERVICE,
  };
  const prove = () => cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
  const ALREADY_USED = { kind: "closed", reason: "already_used", presentation: null };
  const CONTACT = { kind: "closed", reason: "used_contact_studio", presentation: null };

  beforeEach(() => {
    resolveInvitation.mockResolvedValue({ kind: "already_redeemed" });
  });
  afterEach(() => {
    bookingStateFixture.rows = [];
  });

  it("a PROVEN holder sees the booked service, date and time", async () => {
    prove();
    bookingStateFixture.rows = [BOOKED_ROW];
    const view = await loadInvitationAction(TOKEN);
    expect(view.kind).toBe("booked");
    if (view.kind === "booked") {
      expect(view.startLabel).toBe("10:00 AM");
      expect(view.dateLabel).toBe("2026-10-15");
    }
  });

  it.each([
    ["a live booking", [BOOKED_ROW]],
    ["a booking with no link", [{ ...BOOKED_ROW, starts_at: null }]],
    ["a cancelled appointment", [{ ...BOOKED_ROW, state: "booked_cancelled", starts_at: null }]],
  ])("an UNPROVEN holder gets only the neutral 'already used' view, no detail: %s", async (_l, rows) => {
    // No capability cookie: a link alone proves nothing about who holds it.
    bookingStateFixture.rows = rows as Array<Record<string, unknown>>;
    const view = await loadInvitationAction(TOKEN);
    expect(view).toEqual(ALREADY_USED);
  });

  it.each([
    ["a cancelled appointment", { ...BOOKED_ROW, state: "booked_cancelled", starts_at: null }],
    ["no link (old path, or predates the link)", { ...BOOKED_ROW, starts_at: null }],
  ])("a PROVEN holder gets 'contact the studio', with no booked or appointment claim: %s", async (_l, row) => {
    prove();
    bookingStateFixture.rows = [row];
    expect(await loadInvitationAction(TOKEN)).toEqual(CONTACT);
  });

  it.each([
    ["spent but not booked", [{ state: "redeemed_unbooked", starts_at: null, studio_id: STUDIO, service_id: SERVICE }]],
    ["no answer (function missing or unreadable)", []],
  ])("a PROVEN holder keeps the honest 'couldn't confirm' screen when the entry is not converted: %s", async (_l, rows) => {
    prove();
    bookingStateFixture.rows = rows as Array<Record<string, unknown>>;
    expect(await loadInvitationAction(TOKEN)).toMatchObject({ kind: "closed", reason: "booking_outcome_unknown" });
  });

  it.each([
    ["spent but not booked", [{ state: "redeemed_unbooked", starts_at: null, studio_id: STUDIO, service_id: SERVICE }]],
    ["no answer (function missing or unreadable)", []],
    ["a live booking", [BOOKED_ROW]],
  ])("R5: an UNPROVEN holder gets the SAME neutral sentence whether or not anything was booked: %s", async (_l, rows) => {
    bookingStateFixture.rows = rows as Array<Record<string, unknown>>;
    expect(await loadInvitationAction(TOKEN)).toEqual(ALREADY_USED);
  });

  // HOW LONG THE PROOF LIVES. The cookie carries the DATABASE's own expiry (30
  // minutes from the proof), so a proven reopen exists only inside that window,
  // and only while the cookie survives. A successful booking CLEARS it.
  it("a successful booking clears the capability, so the very next reload of the spent link is UNPROVEN", async () => {
    resolveInvitation.mockResolvedValue({ kind: "live", invitation: { studioId: STUDIO, scope: { serviceId: SERVICE } } });
    prove();
    publicBookAppointmentAction.mockResolvedValue({
      ok: true, appointmentId: "a1", manageUrl: "https://x/m", confirmationEmailStatus: "sent",
    });
    await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
    resolveInvitation.mockResolvedValue({ kind: "already_redeemed" });
    bookingStateFixture.rows = [BOOKED_ROW];
    expect(await loadInvitationAction(TOKEN)).toEqual(ALREADY_USED);
  });

  it("a proof older than its signed expiry is NOT proof: the reopen is the neutral view", async () => {
    cookieJar.set(
      "wl_proof_capability",
      signedCapability(TOKEN, CAPABILITY, new Date(Date.now() - 1000).toISOString()),
    );
    bookingStateFixture.rows = [BOOKED_ROW];
    expect(await loadInvitationAction(TOKEN)).toEqual(ALREADY_USED);
  });

  it("a proof inside its 30-minute window is proof", async () => {
    cookieJar.set(
      "wl_proof_capability",
      signedCapability(TOKEN, CAPABILITY, new Date(Date.now() + 29 * 60_000).toISOString()),
    );
    bookingStateFixture.rows = [BOOKED_ROW];
    expect((await loadInvitationAction(TOKEN)).kind).toBe("booked");
  });

  it("the cookie lifetime equals the TTL the LATEST migration setting it gives the capability", () => {
    const root = path.join(__dirname, "../../..");
    const dir = path.join(root, "supabase/migrations");
    const ASSIGN = /proof_capability_expires_at\s*=\s*[\w.]+\s*\+\s*interval\s*'(\d+)\s*(second|minute|hour)s?'/gi;
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => ({ f, found: [...readFileSync(path.join(dir, f), "utf8").matchAll(ASSIGN)] }))
      .filter((h) => h.found.length > 0);
    // NONE is a failure (the source moved), and so is more than one assignment in
    // the latest file (which one is the TTL?).
    expect(hits.length, "no migration sets the capability expiry").toBeGreaterThan(0);
    const latest = hits[hits.length - 1];
    expect(latest.found.length, `${latest.f} sets the expiry more than once`).toBe(1);
    const [, n, unit] = latest.found[0];
    const seconds = Number(n) * ({ second: 1, minute: 60, hour: 3600 } as Record<string, number>)[unit.toLowerCase()];
    const src = readFileSync(path.join(root, "app/invitation/[token]/actions.ts"), "utf8");
    const m = src.match(/CAPABILITY_COOKIE_MAX_AGE_SECONDS = (\d+) \* (\d+);/);
    expect(m, "cookie max-age constant not found").not.toBeNull();
    expect(Number((m as RegExpMatchArray)[1]) * Number((m as RegExpMatchArray)[2])).toBe(seconds);
  });

  it("OLD (flag-OFF) PATH, appointment since CANCELLED: no link row exists, so nobody is ever told 'You're booked'", async () => {
    delete process.env.WAITLIST_BOOKING_COMMAND;
    // The old path never writes a link, so the database answers 'booked' with no
    // time whether or not the appointment was cancelled afterwards.
    bookingStateFixture.rows = [{ ...BOOKED_ROW, starts_at: null }];
    const unproven = await loadInvitationAction(TOKEN);
    expect(unproven).toEqual(ALREADY_USED);
    prove();
    const proven = await loadInvitationAction(TOKEN);
    expect(proven).toEqual(CONTACT);
    for (const v of [unproven, proven]) expect(v.kind).not.toBe("booked");
  });

  it("the flag does not matter: the old path's booking gets the same answers", async () => {
    delete process.env.WAITLIST_BOOKING_COMMAND;
    bookingStateFixture.rows = [{ ...BOOKED_ROW, starts_at: null }];
    expect(await loadInvitationAction(TOKEN)).toEqual(ALREADY_USED);
    prove();
    expect(await loadInvitationAction(TOKEN)).toEqual(CONTACT);
  });

  it("the other paths over a redeemed token behave as before, whatever the booking row says", async () => {
    bookingStateFixture.rows = [BOOKED_ROW];
    prove();
    const asBefore = { kind: "closed", reason: "booking_outcome_unknown" };
    declineInvitation.mockResolvedValue({ kind: "not_live" });
    expect(await declineInvitationAction(TOKEN)).toMatchObject(asBefore);
    beginRecipientProof.mockClear();
    expect(await requestInvitationProofAction(TOKEN)).toMatchObject(asBefore);
    expect(beginRecipientProof).not.toHaveBeenCalled();
    expect(await bookInvitationSlotAction(TOKEN, "2026-10-15T14:00:00.000Z")).toMatchObject(asBefore);
  });
});


describe("studio-managed appointments override invitation authority",()=>{
  it("an old invitation neither lists times, sends proof nor commits a booking while managed",async()=>{
    studioFixture.managed=true;
    const actions=await import("@/app/invitation/[token]/actions");
    for(const run of [()=>actions.loadInvitationAction(TOKEN),()=>actions.requestInvitationProofAction(TOKEN),()=>actions.bookInvitationSlotAction(TOKEN,"2031-01-01T10:00:00Z")]) {
      const result=await run(); expect(result).toMatchObject({kind:"closed",reason:"studio_managed"});
    }
    expect(fetchPublicSlotsForDates).not.toHaveBeenCalled();
    expect(beginRecipientProof).not.toHaveBeenCalled();
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
  });
});

describe("a suspended studio's invitation links (HON-83, Codex P2 on #1963)", () => {
  const prove = () => cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
  const UNAVAILABLE = { kind: "closed", reason: "studio_unavailable" };

  it("every recipient action is refused with the neutral state, and nothing is sent, declined, withdrawn or booked", async () => {
    studioFixture.suspendedAt = "2026-12-05T10:00:00.000Z";
    prove();
    declineInvitation.mockResolvedValue({ kind: "declined" });
    declineWithAnswers.mockResolvedValue({ kind: "declined" });
    requestWithdrawal.mockResolvedValue({ kind: "withdrawn" });
    const actions = await import("@/app/invitation/[token]/actions");
    for (const run of [
      () => actions.loadInvitationAction(TOKEN),
      () => actions.requestInvitationProofAction(TOKEN),
      () => actions.submitInvitationProofAction(TOKEN, "123456", { maskedContact: "c•••@e.test", expiresAt: "x" }),
      () => actions.declineInvitationAction(TOKEN),
      () => actions.noTimesWorkAction(TOKEN, "times", "mornings"),
      () => actions.noLongerNeedAction(TOKEN),
      () => actions.timesDontWorkAction(TOKEN, "mornings please"),
      () => actions.bookInvitationSlotAction(TOKEN, "2031-01-01T10:00:00Z"),
    ]) {
      expect(await run()).toMatchObject(UNAVAILABLE);
    }
    expect(fetchPublicSlotsForDates).not.toHaveBeenCalled();
    expect(beginRecipientProof).not.toHaveBeenCalled();
    expect(completeRecipientProof).not.toHaveBeenCalled();
    expect(declineInvitation).not.toHaveBeenCalled();
    expect(declineWithAnswers).not.toHaveBeenCalled();
    expect(requestWithdrawal).not.toHaveBeenCalled();
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
  });

  it("after restore the same invitation offers times again (nothing was consumed)", async () => {
    studioFixture.suspendedAt = null;
    const actions = await import("@/app/invitation/[token]/actions");
    expect(await actions.loadInvitationAction(TOKEN)).not.toMatchObject(UNAVAILABLE);
  });

  // Codex P2 on #1963: the reopen of a REDEEMED invitation returned the booked view before the
  // suspension check ran. While suspended a proven holder gets the honest "already used, contact
  // the studio" state with no studio or appointment detail (studio_unavailable would wrongly say
  // the invitation is unused); restore brings the booked view back.
  describe("reopening a redeemed invitation", () => {
    const BOOKED_ROW = { state: "booked", starts_at: "2026-10-15T14:00:00.000Z", studio_id: STUDIO, service_id: SERVICE };
    beforeEach(() => {
      resolveInvitation.mockResolvedValue({ kind: "already_redeemed" });
      bookingStateFixture.rows = [BOOKED_ROW];
      prove();
    });
    afterEach(() => {
      bookingStateFixture.rows = [];
      studioFixture.suspendedAt = null;
    });

    it("while suspended, a proven holder sees no booked view, time or studio detail", async () => {
      studioFixture.suspendedAt = "2026-12-05T10:00:00.000Z";
      const view = await loadInvitationAction(TOKEN);
      expect(view).toEqual({ kind: "closed", reason: "used_contact_studio", presentation: null });
      expect(JSON.stringify(view)).not.toMatch(/10:00 AM|2026-10-15/);
    });

    it("after restore, the same proven holder sees the booked view again", async () => {
      studioFixture.suspendedAt = null;
      const view = await loadInvitationAction(TOKEN);
      expect(view.kind).toBe("booked");
      if (view.kind === "booked") {
        expect(view.startLabel).toBe("10:00 AM");
        expect(view.dateLabel).toBe("2026-10-15");
      }
    });
  });
});
