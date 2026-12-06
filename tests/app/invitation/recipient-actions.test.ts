import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvitationViewState } from "@/lib/waitlist/invitation-offer";
import { createHash, createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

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

const cookiesReadonly = { on: false };

function signedCapability(
  token: string,
  capability: string,
  expiresAt: string = new Date(Date.now() + 20 * 60_000).toISOString(),
): string {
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

const rateLimitCalls: string[] = [];
const rateLimitAllows = { allowed: true };
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicSlots: async ({ slug }: { slug: string }) => {
    rateLimitCalls.push(slug);
    return { allowed: rateLimitAllows.allowed };
  },
  limitWaitlistProofRequest: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));

const entryFixture = { phone: "555 0100" as string | null };
const studioFixture = {
  managed: false,
  timezone: "America/Toronto",
  horizonMonths: null as number | null,
  admissionMode: undefined as string | undefined,
  closedInvitedRule: "absent" as "applied" | "absent" | "error",
};
const serviceFixture = {
  name: "Consultation",
  modality: "consultation" as string | null,
  active: true as boolean | null,
};

const bookingStateFixture: { rows: Array<Record<string, unknown>> } = { rows: [] };
const identityRpcCalls: Array<{ fn: string; token: string; capability: string }> = [];

const identityFixture = {
  result: "resolved" as string,
  leakOnRefusal: false,
  transportError: false,
};

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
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

function allStrings(v: unknown, acc: string[] = []): string[] {
  if (typeof v === "string") acc.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, acc));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => allStrings(x, acc));
  return acc;
}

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
  studioFixture.admissionMode = undefined;
  studioFixture.closedInvitedRule = "absent";
  serviceFixture.name = "Consultation";
  serviceFixture.modality = "consultation";
  serviceFixture.active = true;
});

describe("the invitation route clears the anonymous-visitor gate", () => {
  const MW = readFileSync(
    path.resolve(__dirname, "../../../lib/supabase/middleware.ts"),
    "utf8",
  );

  it("is allowlisted by prefix, so the [token] segment is honoured", () => {
    expect(MW).toMatch(/pathname\.startsWith\("\/invitation\/"\)/);
  });

  it("NON-VACUITY — the pin can tell a missing entry from a present one", () => {
    expect(MW).not.toMatch(/pathname\.startsWith\("\/not-a-real-route\/"\)/);
  });

  it("sits with the other token-authenticated public flows", () => {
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
    expect(fd.get("client_type")).toBe("new");
  });

  it("PREFERS THE STORED NUMBER over anything the client sends", async () => {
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

    entryFixture.phone = "555 0100";
    const hasIt = await loadInvitationAction(TOKEN);
    expect(hasIt.kind).toBe("offer");
    expect((hasIt as { phoneRequired?: boolean }).phoneRequired).toBeUndefined();
  });
});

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
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(identityRpcCalls, "a bearer must not reach the identity command").toHaveLength(0);
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  const expectProofRecovery = (out: InvitationViewState, why: string) => {
    expect(out.kind, `${why} — must return the proof state`).toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice, `${why} — must explain the lapse`).toBe("proof_lapsed");
    expect(out.stage.kind, `${why} — proof must restart`).toBe("required");
    expect(
      cookieJar.has("wl_proof_capability"),
      `${why} — the dead capability must be dropped`,
    ).toBe(false);
    expect(publicBookAppointmentAction).not.toHaveBeenCalled();
  };

  it("WRONG CAPABILITY: proof restarts and the booking engine is never reached", async () => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, "e".repeat(64)));
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(identityCall()?.capability).toBe("e".repeat(64));
    expectProofRecovery(out, "a wrong capability");
  });

  it("CROSS-INVITATION: another invitation's capability restarts proof", async () => {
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
    prove();
    bookable();
    identityFixture.result = "proof_expired";
    identityFixture.leakOnRefusal = true;
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expectProofRecovery(out, "a refusal carrying identity columns");
  });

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

  it("RELOAD with a still-signed cookie the DATABASE rejects does not render as proven", async () => {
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
    expect(cookieJar.get("wl_proof_capability")).toBe(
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
    cookieJar.set(
      "wl_proof_capability",
      signedCapability(TOKEN, CAPABILITY, "2026-10-07T12:30:00Z"),
    );
    beginRecipientProof.mockResolvedValue({ kind: "unavailable" });

    await requestInvitationProofAction(TOKEN);

    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });

  it("PROOF SUBMISSION IS THROTTLED BEFORE THE FIRST DATABASE READ", async () => {
    rateLimitAllows.allowed = false;

    const out = await submitInvitationProofAction(TOKEN, CODE, {
      maskedContact: "c•••@example.test",
      expiresAt: "2026-10-07T12:20:00Z",
    });

    expect(rateLimitCalls).toContain("invitation-proof-submit");
    expect(resolveInvitation).not.toHaveBeenCalled();
    expect(completeRecipientProof).not.toHaveBeenCalled();
    expect(out.kind).toBe("proof");
  });

  it("NON-VACUITY — an allowed submission still reaches the command", async () => {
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
    fetchPublicSlotsAction.mockResolvedValue({
      ok: true,
      slots: [
        { start: "2026-10-07T14:00:00.000Z", end: "2026-10-07T14:45:00.000Z" },
        { start: "2026-10-04T14:00:00.000Z", end: "2026-10-04T14:45:00.000Z" },
      ],
    });
  });

  it("drops days the offer does not permit", async () => {
    resolveInvitation.mockResolvedValue(liveResolve([3]));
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
    expect(cookieJar.has("wl_proof_capability")).toBe(false);
  });

  it("a slot_taken refusal keeps the offer AND states the reason", async () => {
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "slot_taken", error: "x" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("offer");
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.refusal).toBe("slot_taken");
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

describe("P2-A — a lapsed capability restarts proof; a bad slot does not", () => {
  beforeEach(() => { cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY)); });

  it("an IN-SCOPE slot refused means the proof lapsed: clear and re-prove", async () => {
    resolveInvitation.mockResolvedValue(liveResolve(null));
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "invitation_refused", error: "x" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("proof");
    if (out.kind !== "proof") throw new Error("unreachable");
    expect(out.notice).toBe("proof_lapsed");
    expect(cookieJar.has("wl_proof_capability"), "a dead capability must not survive").toBe(false);
  });

  it("an OUT-OF-SCOPE slot refused keeps the offer and the capability", async () => {
    resolveInvitation.mockResolvedValue(liveResolve([1]));
    publicBookAppointmentAction.mockResolvedValue({ ok: false, code: "invitation_refused", error: "x" });
    const out = await bookInvitationSlotAction(TOKEN, "2026-10-07T14:00:00.000Z");
    expect(out.kind).toBe("offer");
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.refusal).toBe("not_permitted");
    expect(cookieJar.has("wl_proof_capability")).toBe(true);
  });
});

function addDaysUtc(dateStr: string, days: number): string {
  return new Date(Date.parse(`${dateStr}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
function daysInclusive(fromStr: string, toStr: string): number {
  return (Date.parse(`${toStr}T00:00:00.000Z`) - Date.parse(`${fromStr}T00:00:00.000Z`))
    / 86_400_000 + 1;
}

describe("P2-B — the whole authorised window is reachable", () => {
  const FROZEN_NOW = new Date("2026-08-05T12:00:00.000Z");
  const FROZEN_TODAY = "2026-08-05";
  const HORIZON_MONTHS = 4;
  const DAYS_PER_HORIZON_MONTH = 31;
  const SCOPE_START = "2026-10-01";
  const SCOPE_END = "2026-12-15";

  const EXPECTED_SCAN_END = addDaysUtc(FROZEN_TODAY, HORIZON_MONTHS * DAYS_PER_HORIZON_MONTH);
  const EXPECTED_DAYS = daysInclusive(SCOPE_START, EXPECTED_SCAN_END);
  const RETIRED_CAP_DAYS = 21;

  beforeEach(() => {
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
    longOffer(null);
    await loadInvitationAction(TOKEN);

    expect(fetchPublicSlotsForDates).toHaveBeenCalledTimes(1);
    const asked = (fetchPublicSlotsForDates.mock.calls[0]![0] as { dates: string[] }).dates;

    expect(asked.length).toBeGreaterThan(RETIRED_CAP_DAYS * 2);
    expect(asked).toContain(addDaysUtc(SCOPE_START, RETIRED_CAP_DAYS + 1));

    expect(asked[asked.length - 1]).toBe(EXPECTED_SCAN_END);
    expect(asked.length).toBe(EXPECTED_DAYS);
    expect(EXPECTED_SCAN_END < SCOPE_END).toBe(true);
    for (const d of asked) expect(d <= EXPECTED_SCAN_END, d).toBe(true);
  });

  it("A THROTTLED READ IS AN ERROR, never an empty diary", async () => {
    fetchPublicSlotsForDates.mockResolvedValueOnce({
      ok: false as const,
      error: "rate limited",
    } as never);
    longOffer(null);

    const out = await loadInvitationAction(TOKEN);
    expect(out.kind).not.toBe("offer");
  });

  it("a FAR-FUTURE endDate cannot explode the scan", async () => {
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
    longOffer([1]);
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");
    for (const d of out.days) {
      expect(new Date(`${d.date}T12:00:00Z`).getUTCDay()).toBe(1);
    }
    expect(fetchPublicSlotsAction.mock.calls.length).toBeLessThan(20);
  });
});

describe("P2-D — the day filter resolves against the studio's zone", () => {
  beforeEach(() => {
    cookieJar.set("wl_proof_capability", signedCapability(TOKEN, CAPABILITY));
    fetchPublicSlotsAction.mockImplementation(async ({ date }: { date: string }) => ({
      ok: true,
      slots: [{ start: `${date}T01:00:00.000Z`, end: `${date}T01:45:00.000Z` }],
    }));
  });

  it("renders Mondays for a UTC+13 studio", async () => {
    studioFixture.timezone = "Pacific/Auckland";
    const r = liveResolve([1]);
    r.invitation.scope.startDate = "2026-10-01";
    r.invitation.scope.endDate = "2026-10-31";
    resolveInvitation.mockResolvedValue(r);

    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error(`expected offer, got ${out.kind}`);
    expect(out.days.length, "a Mondays-only Auckland offer must not render empty").toBeGreaterThan(0);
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
    fetchPublicSlotsAction.mockImplementation(async ({ date }: { date: string }) => ({
      ok: true,
      slots: [{ start: `${date}T14:00:00.000Z`, end: `${date}T14:45:00.000Z` }],
    }));
    const out = await loadInvitationAction(TOKEN);
    if (out.kind !== "offer") throw new Error("unreachable");
    expect(out.days.length).toBeGreaterThan(0);
  });
});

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
    cookieJar.set("wl_proof_capability", `${cap}.${future}.${sig}`);
    expect((await loadInvitationAction(TOKEN)).kind).toBe("proof");
  });

  it("an unreadable expiry is treated as lapsed, not as permission", async () => {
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
    expect(cookieJar.get("wl_proof_capability")).toContain(String(Date.parse(dbExpiry)));
  });
});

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

describe("P2-A — an offer the booking path cannot accept is closed", () => {
  const SLOT = "2026-10-07T14:00:00.000Z";

  const everyAction: Array<[string, () => Promise<InvitationViewState>]> = [
    ["load", () => loadInvitationAction(TOKEN)],
    ["request proof", () => requestInvitationProofAction(TOKEN)],
    ["submit proof", () =>
      submitInvitationProofAction(TOKEN, CODE, { maskedContact: "c•••@e.test", expiresAt: "x" })],
    ["decline", () => declineInvitationAction(TOKEN)],
    ["book", () => bookInvitationSlotAction(TOKEN, SLOT)],
  ];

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
      expect(out.reason).toBe("admission_unreadable");
    });

    it("a commit-time refusal that re-reads as closed says closed", async () => {
      studioFixture.admissionMode = "waitlist";
      publicBookAppointmentAction.mockImplementation(async () => {
        studioFixture.admissionMode = "closed";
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
      expect(out.presentation?.serviceName).toBe("Laser — full leg");
    });

    it("is NOT the retryable error state — retrying cannot help", async () => {
      const out = await loadInvitationAction(TOKEN);
      expect(out.kind).not.toBe("error");
    });

    it("does not claim the studio withdrew the offer", async () => {
      const out = await loadInvitationAction(TOKEN);
      if (out.kind !== "closed") throw new Error("unreachable");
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
