import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc }),
}));

const getCurrentPractitionerWithStudio = vi.fn();
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: () => getCurrentPractitionerWithStudio(),
}));

const {
  authorizeInvitationForBooking,
  beginRecipientProof,
  completeRecipientProof,
  consumeInvitationForBooking,
  contactHash,
  declineInvitation,
  expireInvitation,
  issueScopedInvitation,
  resolveInvitation,
  revokeInvitation,
} = await import("@/lib/booking/waitlist-invitation");

const TOKEN = "a".repeat(64);
const CAP = "b".repeat(64);
const CHALLENGE = "c".repeat(64);
const CHALLENGE_ID = "9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const ISSUED_AT = "2026-09-10T12:05:00Z";
const EMAIL = "chloe@example.test";
const EMAIL_HASH = createHash("sha256").update(EMAIL, "utf8").digest("hex");

function liveRow(over: Record<string, unknown> = {}) {
  return [
    {
      result: "live",
      invitation_id: "inv-1",
      studio_id: "studio-1",
      entry_id: "entry-1",
      scope_service_id: "svc-1",
      scope_start_date: "2026-09-07",
      scope_end_date: "2026-09-20",
      scope_allowed_weekdays: null,
      expires_at: "2026-09-20T12:00:00Z",
      recipient_contact_hash: EMAIL_HASH,
      ...over,
    },
  ];
}

const AUTHORIZE_INPUT = {
  rawToken: TOKEN,
  studioId: "studio-1",
  studioTimezone: "America/Toronto",
  requestedServiceId: "svc-1",
  requestedStartsAt: new Date("2026-09-10T14:00:00Z"),
  submittedEmail: EMAIL,
};

beforeEach(() => {
  rpc.mockReset();
  getCurrentPractitionerWithStudio.mockReset();
});

describe("contact hashing matches the database's own derivation", () => {
  it("normalises case and surrounding whitespace before hashing", () => {
    expect(contactHash(`  ${EMAIL.toUpperCase()}  `)).toBe(EMAIL_HASH);
  });
  it("returns null for an absent or empty contact", () => {
    expect(contactHash(null)).toBeNull();
    expect(contactHash("   ")).toBeNull();
  });
});

describe("resolve — closed codes map, everything else is IN DOUBT", () => {
  it.each([
    "invalid_token",
    "already_redeemed",
    "declined",
    "released",
    "expired",
    "unscoped",
  ])("maps %s", async (code) => {
    rpc.mockResolvedValue({ data: [{ result: code }], error: null });
    expect((await resolveInvitation(TOKEN)).kind).toBe(code);
  });

  it("maps live to a fully-typed invitation", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    const out = await resolveInvitation(TOKEN);
    expect(out.kind).toBe("live");
    if (out.kind !== "live") throw new Error("unreachable");
    expect(out.invitation.studioId).toBe("studio-1");
    expect(out.invitation.scope.serviceId).toBe("svc-1");
    expect(out.invitation.scope.allowedWeekdays).toBeNull();
  });

  it("reads a weekday array back as numbers", async () => {
    rpc.mockResolvedValue({ data: liveRow({ scope_allowed_weekdays: ["1", "3"] }), error: null });
    const out = await resolveInvitation(TOKEN);
    if (out.kind !== "live") throw new Error("unreachable");
    expect(out.invitation.scope.allowedWeekdays).toEqual([1, 3]);
  });

  it("treats an unrecognised code as unavailable", async () => {
    rpc.mockResolvedValue({ data: [{ result: "something_new" }], error: null });
    expect((await resolveInvitation(TOKEN)).kind).toBe("unavailable");
  });

  it("treats a transport error as unavailable, not as invalid", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await resolveInvitation(TOKEN)).kind).toBe("unavailable");
  });

  it("refuses a malformed token without calling the database at all", async () => {
    expect((await resolveInvitation("nope")).kind).toBe("invalid_token");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("resolve — a missing weekday authority is not an absent restriction", () => {
  it("explicit SQL NULL is accepted, and still means unrestricted", async () => {
    rpc.mockResolvedValue({ data: liveRow({ scope_allowed_weekdays: null }), error: null });
    const out = await resolveInvitation(TOKEN);
    if (out.kind !== "live") throw new Error(`expected live, got ${out.kind}`);
    expect(out.invitation.scope.allowedWeekdays).toBeNull();
  });

  it("a valid weekday array is accepted exactly", async () => {
    rpc.mockResolvedValue({ data: liveRow({ scope_allowed_weekdays: [1, 3] }), error: null });
    const out = await resolveInvitation(TOKEN);
    if (out.kind !== "live") throw new Error("unreachable");
    expect(out.invitation.scope.allowedWeekdays).toEqual([1, 3]);
  });

  it("an OMITTED scope_allowed_weekdays is unavailable, not unrestricted", async () => {
    const row = liveRow()[0] as Record<string, unknown>;
    delete row.scope_allowed_weekdays;
    expect("scope_allowed_weekdays" in row).toBe(false);
    rpc.mockResolvedValue({ data: [row], error: null });
    expect((await resolveInvitation(TOKEN)).kind).toBe("unavailable");
  });

  it("an explicit undefined is unavailable — absence is not SQL NULL", async () => {
    rpc.mockResolvedValue({
      data: liveRow({ scope_allowed_weekdays: undefined }),
      error: null,
    });
    expect((await resolveInvitation(TOKEN)).kind).toBe("unavailable");
  });

  it.each([
    ["a Postgres array literal string", "{1,3}"],
    ["a comma string", "1,3"],
    ["a bare number", 1],
    ["an object", { 0: 1 }],
    ["an array with a NULL element", [1, null]],
    ["an array with a boolean", [true]],
  ])("a malformed weekday authority (%s) is unavailable", async (_l, bad) => {
    rpc.mockResolvedValue({ data: liveRow({ scope_allowed_weekdays: bad }), error: null });
    expect((await resolveInvitation(TOKEN)).kind).toBe("unavailable");
  });

  it("a RESTRICTED invitation cannot become unrestricted because the field vanished", async () => {
    rpc.mockResolvedValue({ data: liveRow({ scope_allowed_weekdays: [1] }), error: null });
    const restricted = await resolveInvitation(TOKEN);
    if (restricted.kind !== "live") throw new Error("unreachable");
    expect(restricted.invitation.scope.allowedWeekdays).toEqual([1]);

    const row = liveRow()[0] as Record<string, unknown>;
    delete row.scope_allowed_weekdays;
    rpc.mockResolvedValue({ data: [row], error: null });
    const drifted = await resolveInvitation(TOKEN);

    expect(drifted.kind).not.toBe("live");
    expect(JSON.stringify(drifted)).not.toContain("allowedWeekdays");
  });
});

describe("booking authorisation — the bindings B2 owns", () => {
  it("authorises an in-scope request from the invited recipient", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    expect((await authorizeInvitationForBooking(AUTHORIZE_INPUT)).kind).toBe("authorized");
  });

  it("refuses an invitation belonging to another studio", async () => {
    rpc.mockResolvedValue({ data: liveRow({ studio_id: "studio-2" }), error: null });
    expect((await authorizeInvitationForBooking(AUTHORIZE_INPUT)).kind).toBe("wrong_studio");
  });

  it("refuses a substituted email on an otherwise valid invitation", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    const out = await authorizeInvitationForBooking({
      ...AUTHORIZE_INPUT,
      submittedEmail: "someone.else@example.test",
    });
    expect(out.kind).toBe("recipient_mismatch");
  });

  it("accepts the invited address in a different case or with whitespace", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    const out = await authorizeInvitationForBooking({
      ...AUTHORIZE_INPUT,
      submittedEmail: `  ${EMAIL.toUpperCase()} `,
    });
    expect(out.kind).toBe("authorized");
  });

  it("refuses a service the offer does not cover", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    const out = await authorizeInvitationForBooking({
      ...AUTHORIZE_INPUT,
      requestedServiceId: "svc-2",
    });
    expect(out).toEqual({ kind: "scope_refused", reason: "service_not_in_scope" });
  });

  it("refuses a date outside the offer", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    const out = await authorizeInvitationForBooking({
      ...AUTHORIZE_INPUT,
      requestedStartsAt: new Date("2026-10-01T14:00:00Z"),
    });
    expect(out).toEqual({ kind: "scope_refused", reason: "date_after_scope" });
  });

  it.each(["already_redeemed", "declined", "released", "expired"])(
    "refuses a %s invitation and reports which lifecycle state it was in",
    async (code) => {
      rpc.mockResolvedValue({ data: [{ result: code }], error: null });
      expect(await authorizeInvitationForBooking(AUTHORIZE_INPUT)).toEqual({
        kind: "not_live",
        detail: code,
      });
    },
  );

  it("propagates in-doubt rather than converting it to a refusal", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await authorizeInvitationForBooking(AUTHORIZE_INPUT)).kind).toBe("unavailable");
  });

  it("consumes nothing — it calls only the read-only resolver", async () => {
    rpc.mockResolvedValue({ data: liveRow(), error: null });
    await authorizeInvitationForBooking(AUTHORIZE_INPUT);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe("resolve_new_client_waitlist_invitation");
  });
});

async function authorized() {
  rpc.mockResolvedValueOnce({ data: liveRow(), error: null });
  const out = await authorizeInvitationForBooking(AUTHORIZE_INPUT);
  if (out.kind !== "authorized") throw new Error("fixture: authorisation failed");
  return out;
}

describe("redeem — reachable only through authorisation", () => {
  it("carries the token AUTHORISATION validated, not a second caller-supplied one", async () => {
    const auth = await authorized();
    rpc.mockResolvedValue({
      data: [{ result: "redeemed", studio_id: "studio-1", entry_id: "entry-1" }],
      error: null,
    });
    await consumeInvitationForBooking(auth, CAP);
    const redeemCall = rpc.mock.calls.find(
      (c) => c[0] === "redeem_new_client_waitlist_invitation_verified",
    );
    expect(redeemCall?.[1]).toEqual({ p_raw_token: TOKEN, p_raw_capability: CAP });
  });

  it("refuses a missing capability without calling the redeem command", async () => {
    const auth = await authorized();
    rpc.mockClear();
    expect((await consumeInvitationForBooking(auth, "")).kind).toBe("proof_invalid");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a malformed capability without calling the redeem command", async () => {
    const auth = await authorized();
    rpc.mockClear();
    expect((await consumeInvitationForBooking(auth, "short")).kind).toBe("proof_invalid");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["proof_required", "proof_expired", "proof_invalid", "not_live", "invalid_token"])(
    "passes the database's %s through unchanged",
    async (code) => {
      const auth = await authorized();
      rpc.mockResolvedValue({ data: [{ result: code }], error: null });
      expect((await consumeInvitationForBooking(auth, CAP)).kind).toBe(code);
    },
  );

  it("maps a successful redemption", async () => {
    const auth = await authorized();
    rpc.mockResolvedValue({
      data: [{ result: "redeemed", studio_id: "studio-1", entry_id: "entry-1" }],
      error: null,
    });
    expect(await consumeInvitationForBooking(auth, CAP)).toEqual({
      kind: "redeemed",
      studioId: "studio-1",
      entryId: "entry-1",
    });
  });

  it("never reports a redemption for an unrecognised code", async () => {
    const auth = await authorized();
    rpc.mockResolvedValue({ data: [{ result: "surprise" }], error: null });
    expect((await consumeInvitationForBooking(auth, CAP)).kind).toBe("unavailable");
  });

  it("never reports a redemption when the row is missing its identifiers", async () => {
    const auth = await authorized();
    rpc.mockResolvedValue({ data: [{ result: "redeemed" }], error: null });
    expect((await consumeInvitationForBooking(auth, CAP)).kind).toBe("unavailable");
  });
});

describe("redeem — the ordering is enforced by the COMPILER, not by convention", () => {
  it("rejects loose token/capability inputs at compile time", async () => {
    const auth = await authorized();
    rpc.mockResolvedValue({ data: [{ result: "not_live" }], error: null });

    // @ts-expect-error consume must not accept the old loose-object shape
    await consumeInvitationForBooking({ rawToken: TOKEN, rawCapability: CAP });

    // @ts-expect-error consume must not accept a hand-built "authorized" object
    await consumeInvitationForBooking({ kind: "authorized", invitation: null, rawToken: TOKEN }, CAP);

    // @ts-expect-error the capability is required, not optional
    await consumeInvitationForBooking(auth);

    expect((await consumeInvitationForBooking(auth, CAP)).kind).toBe("not_live");
  });
});

describe("decline — the same gate as redeem", () => {
  it("refuses without a capability, without calling the database", async () => {
    expect((await declineInvitation({ rawToken: TOKEN, rawCapability: "" })).kind).toBe(
      "proof_invalid",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends the capability to the two-argument command", async () => {
    rpc.mockResolvedValue({ data: [{ result: "declined", entry_id: "entry-1" }], error: null });
    await declineInvitation({ rawToken: TOKEN, rawCapability: CAP });
    expect(rpc).toHaveBeenCalledWith("decline_new_client_waitlist_invitation", {
      p_raw_token: TOKEN,
      p_raw_capability: CAP,
    });
  });
});

describe("begin proof — the code the delivery layer has to send", () => {
  function challengeRow(over: Record<string, unknown> = {}) {
    return [
      {
        result: "challenge_issued",
        raw_challenge: CHALLENGE,
        challenge_id: CHALLENGE_ID,
        issued_at: ISSUED_AT,
        delivery_contact: EMAIL,
        expires_at: "2026-09-10T12:20:00Z",
        ...over,
      },
    ];
  }

  it("surfaces the raw challenge to the caller", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    expect(out.kind).toBe("challenge_issued");
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.rawChallenge).toBe(CHALLENGE);
  });

  it("carries the DB-owned expiry through untouched, never a recomputed one", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.expiresAt).toBe("2026-09-10T12:20:00Z");
  });

  it("returns the code EXACTLY ONCE — it is not copied into another field", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    const occurrences = Object.entries(out).filter(([, v]) => v === CHALLENGE);
    expect(occurrences.map(([k]) => k)).toEqual(["rawChallenge"]);
    expect(out.maskedContact).not.toContain(CHALLENGE);
  });

  it("never writes the code, or anything derived from it, to a log", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((lvl) =>
      vi.spyOn(console, lvl).mockImplementation((...a: unknown[]) => {
        lines.push(a.map(String).join(" "));
      }),
    );
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    await beginRecipientProof(TOKEN);
    for (const sp of spies) sp.mockRestore();
    const joined = lines.join("\n");
    expect(joined).not.toContain(CHALLENGE);
    expect(joined).not.toContain(createHash("sha256").update(CHALLENGE).digest("hex"));
    expect(joined).not.toContain(CHALLENGE.slice(0, 8));
  });

  it("surfaces the challenge's own non-secret id", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.proofChallengeId).toBe(CHALLENGE_ID);
  });

  it("keeps the id and the code as independent values", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.proofChallengeId).not.toBe(out.rawChallenge);
    expect(out.proofChallengeId).not.toContain(out.rawChallenge.slice(0, 8));
    const digest = createHash("sha256").update(out.rawChallenge).digest("hex");
    expect(out.proofChallengeId).not.toBe(digest);
    expect(digest).not.toContain(out.proofChallengeId);
  });

  it("never leaks the id into the browser-facing projection", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.maskedContact).not.toContain(out.proofChallengeId);
    expect(out.maskedContact).not.toContain(out.rawChallenge);
  });

  it("maps the database's issued_at onto issuedAt", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.issuedAt).toBe(ISSUED_AT);
  });

  it("takes it from the ROW, never derived from expiresAt", async () => {
    rpc.mockResolvedValue({
      data: challengeRow({ issued_at: "2020-01-01T00:00:00Z" }),
      error: null,
    });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.issuedAt).toBe("2020-01-01T00:00:00Z");
    expect(out.expiresAt).toBe("2026-09-10T12:20:00Z");
  });

  it("uses no application clock — a frozen system time changes nothing", async () => {
    const realNow = Date.now;
    Date.now = () => 0;
    try {
      rpc.mockResolvedValue({ data: challengeRow(), error: null });
      const out = await beginRecipientProof(TOKEN);
      if (out.kind !== "challenge_issued") throw new Error("unreachable");
      expect(out.issuedAt).toBe(ISSUED_AT);
    } finally {
      Date.now = realNow;
    }
  });

  it.each([null, undefined, 12345])(
    "is unavailable when issued_at is %s — never half-issued",
    async (bad) => {
      rpc.mockResolvedValue({
        data: challengeRow({ issued_at: bad }),
        error: null,
      });
      expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
    },
  );

  it("the new field is server-only: it is not the code and not the id", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.maskedContact).not.toContain(out.issuedAt);
    expect(out.maskedContact).not.toContain(out.rawChallenge);
    expect(out.maskedContact).not.toContain(out.proofChallengeId);
    expect(out.rawChallenge).not.toBe(out.proofChallengeId);
    expect(out.issuedAt).not.toBe(out.rawChallenge);
  });

  it("returns a valid instant EXACTLY as the database spelled it", async () => {
    for (const raw of [
      "2026-09-08T17:28:32.375192+00:00",
      "2026-09-10T12:05:00+00:00",
      "2026-09-10T08:05:00-04:00",
      "2026-09-10T12:05:00Z",
      "2026-09-10T12:05:00.1+00:00",
      "2026-09-10T12:05:00.12+00:00",
      "2026-09-10T12:05:00.123+00:00",
      "2026-09-10T12:05:00.1234+00:00",
      "2026-09-10T12:05:00.12345+00:00",
      "2026-09-10T12:05:00.123456+00:00",
    ]) {
      rpc.mockResolvedValue({ data: challengeRow({ issued_at: raw }), error: null });
      const out = await beginRecipientProof(TOKEN);
      if (out.kind !== "challenge_issued") throw new Error(`rejected a valid instant: ${raw}`);
      expect(out.issuedAt).toBe(raw);
    }
  });

  it.each([
    ["the first reported case", "not-a-date"],
    ["empty string", ""],
    ["whitespace only", "   "],
    ["a bare word", "yesterday"],
    ["a lone number as text", "0"],
    ["truncated", "2026-09-"],
    ["Feb 30 — a date that does not exist", "2026-02-30T12:00:00Z"],
    ["Feb 30 with a real offset", "2026-02-30T12:00:00+00:00"],
    ["Nov 31", "2026-11-31T12:00:00+00:00"],
    ["Feb 29 in a non-leap year", "2026-02-29T12:00:00+00:00"],
    ["month 13", "2026-13-01T12:00:00+00:00"],
    ["month 00", "2026-00-10T12:00:00+00:00"],
    ["day 00", "2026-09-00T12:00:00+00:00"],
    ["hour 99", "2026-09-10T99:05:00+00:00"],
    ["hour 24", "2026-09-10T24:00:00+00:00"],
    ["minute 60", "2026-09-10T12:60:00+00:00"],
    ["second 60", "2026-09-10T12:05:60+00:00"],
    ["no seconds", "2026-09-10T12:05"],
    ["no seconds, with offset", "2026-09-10T12:05+00:00"],
    ["no timezone", "2026-09-10T12:05:00"],
    ["date only", "2026-09-10"],
    ["space separator instead of T", "2026-09-10 12:05:00+00:00"],
    ["bare +00 offset, not +00:00", "2026-09-10T12:05:00+00"],
    ["two-digit year", "26-09-10T12:05:00+00:00"],
    ["7 fractional digits", "2026-09-08T17:28:32.1234567+00:00"],
    ["9 fractional digits", "2026-09-08T17:28:32.123456789+00:00"],
    ["7 fractional digits with Z", "2026-09-08T17:28:32.1234567Z"],
    ["a trailing dot with no digits", "2026-09-08T17:28:32.+00:00"],
  ])("refuses a malformed issued_at (%s) as unavailable", async (_label, bad) => {
    rpc.mockResolvedValue({ data: challengeRow({ issued_at: bad }), error: null });
    expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
  });

  it("ACCEPTS Feb 29 in a real leap year — the calendar check is not a blanket ban", async () => {
    rpc.mockResolvedValue({
      data: challengeRow({ issued_at: "2028-02-29T12:00:00+00:00" }),
      error: null,
    });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("a real leap day was rejected");
    expect(out.issuedAt).toBe("2028-02-29T12:00:00+00:00");
  });

  it("refuses a missing or non-string issued_at", async () => {
    for (const bad of [null, undefined, 12345, {}, []]) {
      rpc.mockResolvedValue({ data: challengeRow({ issued_at: bad }), error: null });
      expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
    }
  });

  it("does NOT substitute a clock when the value is malformed", async () => {
    rpc.mockResolvedValue({ data: challengeRow({ issued_at: "not-a-date" }), error: null });
    const out = await beginRecipientProof(TOKEN);
    expect(out.kind).toBe("unavailable");
    expect(JSON.stringify(out)).not.toContain("20");
  });

  it("the validation left rawChallenge and proofChallengeId untouched", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.rawChallenge).toBe(CHALLENGE);
    expect(out.proofChallengeId).toBe(CHALLENGE_ID);
    expect(out.maskedContact).not.toContain(out.issuedAt);
  });

  it("is unavailable when the row carries no challenge id", async () => {
    rpc.mockResolvedValue({ data: challengeRow({ challenge_id: null }), error: null });
    expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
  });

  it.each([
    ["too short", "c".repeat(63)],
    ["too long", "c".repeat(65)],
    ["uppercase", "C".repeat(64)],
    ["mixed case", "cD".repeat(32)],
    ["non-hex", "z".repeat(64)],
    ["empty", ""],
  ])("refuses a challenge_issued row whose raw_challenge is %s", async (_l, bad) => {
    rpc.mockResolvedValue({ data: challengeRow({ raw_challenge: bad }), error: null });
    expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
  });

  it("a VALID 64-char lowercase hex challenge is issued unchanged", async () => {
    rpc.mockResolvedValue({ data: challengeRow(), error: null });
    const out = await beginRecipientProof(TOKEN);
    if (out.kind !== "challenge_issued") throw new Error("unreachable");
    expect(out.rawChallenge).toBe(CHALLENGE);
    expect(out.proofChallengeId).toBe(CHALLENGE_ID);
    expect(out.issuedAt).toBe(ISSUED_AT);
    expect(out.expiresAt).toBe("2026-09-10T12:20:00Z");
    expect(out.deliveryContact).toBe(EMAIL);
    expect(out.maskedContact).not.toContain(CHALLENGE);
  });

  it("is unavailable rather than half-issued when the row carries no code", async () => {
    rpc.mockResolvedValue({ data: challengeRow({ raw_challenge: null }), error: null });
    expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
  });

  it("is unavailable when the row carries no DB expiry", async () => {
    rpc.mockResolvedValue({ data: challengeRow({ expires_at: null }), error: null });
    expect((await beginRecipientProof(TOKEN)).kind).toBe("unavailable");
  });
});

describe("capability acquisition — the TTL is the database's, not the caller's", () => {
  it("sends exactly two arguments to complete_, with no TTL among them", async () => {
    rpc.mockResolvedValue({
      data: [{ result: "verified", raw_capability: CAP, expires_at: "2026-09-10T12:30:00Z" }],
      error: null,
    });
    await completeRecipientProof(TOKEN, CHALLENGE);
    const [name, args] = rpc.mock.calls[0];
    expect(name).toBe("complete_waitlist_invitation_proof");
    expect(Object.keys(args as object).sort()).toEqual(["p_raw_challenge", "p_raw_token"]);
  });

  it.each(["wrong_challenge", "no_challenge", "challenge_expired", "too_many_attempts", "recipient_changed"])(
    "passes %s through",
    async (code) => {
      rpc.mockResolvedValue({ data: [{ result: code }], error: null });
      expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe(code);
    },
  );

  it("refuses a malformed challenge without calling the database", async () => {
    expect((await completeRecipientProof(TOKEN, "nope")).kind).toBe("invalid_input");
    expect(rpc).not.toHaveBeenCalled();
  });
});

const verifiedRow = (over: Record<string, unknown> = {}) => [
  { result: "verified", raw_capability: CAP, expires_at: "2026-09-10T12:30:00Z", ...over },
];

describe("capability acquisition — a malformed capability is IN DOUBT, never verified", () => {
  it("a VALID 64-char lowercase hex capability still verifies, unchanged", async () => {
    rpc.mockResolvedValue({ data: verifiedRow(), error: null });
    const out = await completeRecipientProof(TOKEN, CHALLENGE);
    if (out.kind !== "verified") throw new Error("unreachable");
    expect(out.rawCapability).toBe(CAP);
    expect(out.expiresAt).toBe("2026-09-10T12:30:00Z");
  });

  it.each([
    ["too short (63)", "b".repeat(63)],
    ["too long (65)", "b".repeat(65)],
    ["uppercase", "B".repeat(64)],
    ["mixed case", "bD".repeat(32)],
    ["non-hex", "z".repeat(64)],
    ["empty", ""],
    ["whitespace-padded", ` ${"b".repeat(64)} `],
  ])("refuses a verified row whose raw_capability is %s", async (_l, bad) => {
    rpc.mockResolvedValue({ data: verifiedRow({ raw_capability: bad }), error: null });
    expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe("unavailable");
  });

  it("is unavailable when the verified row carries NO capability at all", async () => {
    rpc.mockResolvedValue({ data: verifiedRow({ raw_capability: null }), error: null });
    expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe("unavailable");
  });

  it("is unavailable when the verified row carries no expiry — that check survives", async () => {
    rpc.mockResolvedValue({ data: verifiedRow({ expires_at: null }), error: null });
    expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe("unavailable");
  });

  it("a malformed capability NEVER yields verified, whatever else the row says", async () => {
    for (const bad of ["", " ", "short", "B".repeat(64), "z".repeat(64), "b".repeat(65)]) {
      rpc.mockResolvedValue({ data: verifiedRow({ raw_capability: bad }), error: null });
      const out = await completeRecipientProof(TOKEN, CHALLENGE);
      expect(out.kind, `raw_capability=${JSON.stringify(bad)}`).not.toBe("verified");
      expect(out).not.toHaveProperty("rawCapability");
    }
  });

  it("REPORTS IN DOUBT, NOT A REFUSAL — and never retries or re-mints", async () => {
    rpc.mockResolvedValue({ data: verifiedRow({ raw_capability: "nope" }), error: null });
    const out = await completeRecipientProof(TOKEN, CHALLENGE);
    expect(out.kind).toBe("unavailable");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe("complete_waitlist_invitation_proof");
    for (const refusal of [
      "wrong_challenge",
      "no_challenge",
      "challenge_expired",
      "too_many_attempts",
      "recipient_changed",
      "proof_invalid",
      "invalid_input",
      "invalid_token",
      "not_live",
    ]) {
      expect(out.kind).not.toBe(refusal);
    }
  });

  it("NO OTHER CompleteProofOutcome MAPPING MOVED", async () => {
    for (const code of [
      "wrong_challenge",
      "no_challenge",
      "challenge_expired",
      "too_many_attempts",
      "recipient_changed",
      "invalid_token",
      "not_live",
      "invalid_input",
    ]) {
      rpc.mockResolvedValue({ data: [{ result: code }], error: null });
      expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe(code);
    }
    rpc.mockResolvedValue({ data: [{ result: "something_new" }], error: null });
    expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe("unavailable");
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await completeRecipientProof(TOKEN, CHALLENGE)).kind).toBe("unavailable");
  });

  it("DOWNSTREAM IS UNCHANGED: the consumers keep their own RAW_SECRET gate", async () => {
    const auth = await authorized();

    rpc.mockResolvedValue({
      data: [{ result: "redeemed", studio_id: "studio-1", entry_id: "entry-1" }],
      error: null,
    });
    expect((await consumeInvitationForBooking(auth, CAP)).kind).not.toBe("proof_invalid");

    rpc.mockClear();
    expect((await consumeInvitationForBooking(auth, "nope")).kind).toBe("proof_invalid");
    expect(
      rpc.mock.calls.find((c) => c[0] === "redeem_new_client_waitlist_invitation_verified"),
      "a malformed capability must not reach the redeem command",
    ).toBeUndefined();

    rpc.mockClear();
    expect(
      (await declineInvitation({ rawToken: TOKEN, rawCapability: "nope" })).kind,
    ).toBe("proof_invalid");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("issue / revoke / expire — studio and actor come from the session", () => {
  const session = {
    studio: { id: "studio-1" },
    practitioner: { user_id: "user-1" },
  };

  it("refuses to issue with no practitioner session, without calling the database", async () => {
    getCurrentPractitionerWithStudio.mockRejectedValue(new Error("no session"));
    expect(
      (
        await issueScopedInvitation({
          entryId: "entry-1",
          serviceId: "svc-1",
          startDate: "2026-09-07",
          endDate: "2026-09-20",
        })
      ).kind,
    ).toBe("not_authorized");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the SESSION's studio and actor, which no caller can override", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({
      data: [{ result: "issued", raw_token: TOKEN, invitation_id: "inv-1" }],
      error: null,
    });
    await issueScopedInvitation({
      entryId: "entry-1",
      serviceId: "svc-1",
      startDate: "2026-09-07",
      endDate: "2026-09-20",
      allowedWeekdays: [1, 3],
    });
    const args = rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args.p_studio_id).toBe("studio-1");
    expect(args.p_actor_user_id).toBe("user-1");
    expect(args.p_allowed_weekdays).toEqual([1, 3]);
  });

  it.each([
    "already_declined_offer",
    "already_invited",
    "invalid_ttl",
    "not_claimed",
    "not_found",
  ])("preserves the documented refusal %s as its own kind", async (code) => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: [{ result: code }], error: null });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind).toBe(code);
    expect(out.kind, `${code} must not be reported as in-doubt`).not.toBe("unavailable");
  });

  it("preserves the documented refusal invalid_input as its own kind", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: [{ result: "invalid_input" }], error: null });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind).toBe("invalid_input");
    expect(out.kind).not.toBe("unavailable");
  });

  it.each([
    ["too short", "a".repeat(63)],
    ["too long", "a".repeat(65)],
    ["uppercase", "A".repeat(64)],
    ["mixed case", "aB".repeat(32)],
    ["non-hex", "z".repeat(64)],
    ["hex with a space", " " + "a".repeat(63)],
    ["empty", ""],
  ])("refuses an issued row whose raw_token is %s", async (_l, bad) => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({
      data: [{ result: "issued", raw_token: bad, invitation_id: "inv-1" }],
      error: null,
    });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind, "a malformed secret must never be reported as issued").toBe("unavailable");
  });

  it("refuses an issued row with no raw_token at all", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: [{ result: "issued", invitation_id: "inv-1" }], error: null });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind).toBe("unavailable");
  });

  it("a VALID 64-char lowercase hex token still issues unchanged", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({
      data: [{ result: "issued", raw_token: TOKEN, invitation_id: "inv-1" }],
      error: null,
    });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out).toEqual({ kind: "issued", invitationId: "inv-1", rawToken: TOKEN });
  });

  it("an UNRECOGNISED result is still unavailable", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: [{ result: "something_new_entirely" }], error: null });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind).toBe("unavailable");
  });

  it("a transport error is still unavailable", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out.kind).toBe("unavailable");
  });

  it("a successful issuance is unchanged", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({
      data: [{ result: "issued", raw_token: TOKEN, invitation_id: "inv-1" }],
      error: null,
    });
    const out = await issueScopedInvitation({
      entryId: "entry-1", serviceId: "svc-1",
      startDate: "2026-10-01", endDate: "2026-10-31",
    });
    expect(out).toEqual({ kind: "issued", invitationId: "inv-1", rawToken: TOKEN });
  });

  it.each(["no_round_open", "round_full", "invalid_service", "invalid_weekdays", "invalid_scope_dates"])(
    "maps the issue refusal %s",
    async (code) => {
      getCurrentPractitionerWithStudio.mockResolvedValue(session);
      rpc.mockResolvedValue({ data: [{ result: code }], error: null });
      expect(
        (
          await issueScopedInvitation({
            entryId: "entry-1",
            serviceId: "svc-1",
            startDate: "2026-09-07",
            endDate: "2026-09-20",
          })
        ).kind,
      ).toBe(code);
    },
  );

  it.each([
    ["released", "released"],
    ["already_redeemed", "already_redeemed"],
    ["not_releasable", "not_releasable"],
  ])("maps the scalar revoke code %s", async (code, expected) => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: code, error: null });
    expect((await revokeInvitation({ entryId: "entry-1" })).kind).toBe(expected);
  });

  it("routes revoke to release_new_client_waitlist_entry — there is no revoke command", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: "released", error: null });
    await revokeInvitation({ entryId: "entry-1" });
    expect(rpc.mock.calls[0][0]).toBe("release_new_client_waitlist_entry");
  });

  it("preserves not_expired rather than treating it as a failure", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: "not_expired", error: null });
    expect((await expireInvitation({ entryId: "entry-1" })).kind).toBe("not_expired");
  });

  it("treats an unrecognised lifecycle code as unavailable", async () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(session);
    rpc.mockResolvedValue({ data: "who_knows", error: null });
    expect((await expireInvitation({ entryId: "entry-1" })).kind).toBe("unavailable");
  });
});
