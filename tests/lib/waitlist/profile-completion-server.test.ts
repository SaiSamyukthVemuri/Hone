import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProfileCompletionPatch } from "@/lib/waitlist/join-profile";

type Call = { fn: string; args: Record<string, unknown> };

const h: {
  calls: Call[];
  reply:
    | { kind: "data"; data: unknown }
    | { kind: "error" }
    | { kind: "throw" }
    | { kind: "construct_throw" };
} = { calls: [], reply: { kind: "data", data: "accepted" } };

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (h.reply.kind === "construct_throw") {
      throw new Error("service-role key missing");
    }
    return {
      async rpc(fn: string, args: Record<string, unknown>) {
        h.calls.push({ fn, args });
        if (h.reply.kind === "throw") throw new Error("transport exploded");
        if (h.reply.kind !== "data") {
          return { data: null, error: { message: "boom" } };
        }
        return { data: h.reply.data, error: null };
      },
    };
  },
}));

const { completeWaitlistProfile, WAIT_04B_CAPABILITIES } = await import(
  "@/lib/waitlist/profile-completion-server"
);

const TOKEN = "tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const CORE = {
  firstName: "Ada",
  lastName: "Lovelace",
  treatmentAreaIds: ["chin", "neck"] as const,
  availabilityPreference: "weekdays" as const,
};

const PATCH_UNCHANGED: ProfileCompletionPatch = {
  ...CORE,
  treatmentAreaIds: [...CORE.treatmentAreaIds],
  mobileDisposition: "unchanged",
};

const PATCH_CANDIDATE: ProfileCompletionPatch = {
  ...CORE,
  treatmentAreaIds: [...CORE.treatmentAreaIds],
  mobileDisposition: "candidate_supplied",
  mobileCandidate: "647-555-1234",
};

const run = (over: Partial<Parameters<typeof completeWaitlistProfile>[0]> = {}) =>
  completeWaitlistProfile({
    capabilityToken: TOKEN,
    patch: PATCH_UNCHANGED,
    smsOperationalConsent: false,
    consentSource: "prospect_link",
    ...over,
  });

beforeEach(() => {
  h.calls = [];
  h.reply = { kind: "data", data: "accepted" };
});

describe("the capabilities this binding declares", () => {
  it("records SMS consent, because a STOP now reaches a waitlist entry", () => {
    expect(WAIT_04B_CAPABILITIES.recordsSmsConsent).toBe(true);
  });

  it("still refuses to VERIFY a mobile, so sending stays closed", () => {
    expect(WAIT_04B_CAPABILITIES.verifiesMobile).toBe(false);
  });

  it("verifies no mobile, so a candidate can never read as a destination", () => {
    expect(WAIT_04B_CAPABILITIES.verifiesMobile).toBe(false);
  });

  it("stores profile fields and supports the completion capability", () => {
    expect(WAIT_04B_CAPABILITIES.storesProfileFields).toBe(true);
    expect(WAIT_04B_CAPABILITIES.supportsCompletionCapability).toBe(true);
  });
});

describe("consent is forced, not forwarded", () => {
  it("forwards a true consent now that it can be honoured", async () => {
    await run({ smsOperationalConsent: true });
    expect(h.calls[0].args.p_sms_consent).toBe(true);
  });

  it("forwards a false consent as false", async () => {
    await run({ smsOperationalConsent: false });
    expect(h.calls[0].args.p_sms_consent).toBe(false);
  });

  it("is still GATED ON THE CAPABILITY, not hardcoded to forward", async () => {
    const src = readFileSync(
      path.join(__dirname, "../../../lib/waitlist/profile-completion-server.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /p_sms_consent:\s*WAIT_04B_CAPABILITIES\.recordsSmsConsent\s*\n?\s*\?\s*input\.smsOperationalConsent\s*\n?\s*:\s*false/,
    );
  });
});

describe("what reaches the command", () => {
  it("passes the token through and nothing derived from it", async () => {
    await run();
    const args = h.calls[0].args;
    expect(h.calls[0].fn).toBe("complete_waitlist_profile_by_grant");
    expect(args.p_raw_token).toBe(TOKEN);
    for (const forbidden of ["p_entry_id", "p_email", "p_joined_at", "p_studio_id"]) {
      expect(args, forbidden).not.toHaveProperty(forbidden);
    }
  });

  it("sends a null candidate when the entry already holds a mobile", async () => {
    await run({ patch: PATCH_UNCHANGED });
    expect(h.calls[0].args.p_mobile_candidate).toBeNull();
  });

  it("sends the candidate only on the arm that carries one", async () => {
    await run({ patch: PATCH_CANDIDATE });
    expect(h.calls[0].args.p_mobile_candidate).toBe("647-555-1234");
  });

  it("sends NO verification parameter at all", async () => {
    await run({ patch: PATCH_CANDIDATE });
    expect(Object.keys(h.calls[0].args).sort()).toEqual([
      "p_first_name",
      "p_last_name",
      "p_mobile_candidate",
      "p_preference",
      "p_raw_token",
      "p_sms_consent",
      "p_treatment_area_ids",
    ]);
  });
});

describe("result translation is closed and coarse", () => {
  it("accepted is the only success", async () => {
    h.reply = { kind: "data", data: "accepted" };
    expect(await run()).toEqual({ ok: true });
  });

  it("refused reports not_authorized, saying nothing about which failure it was", async () => {
    h.reply = { kind: "data", data: "refused" };
    expect(await run()).toEqual({ ok: false, code: "not_authorized" });
  });

  it("invalid_submission is distinct, because the person can fix it", async () => {
    h.reply = { kind: "data", data: "invalid_submission" };
    expect(await run()).toEqual({ ok: false, code: "invalid_submission" });
  });

  it("an UNRECOGNISED code is unavailable, never a refusal", async () => {
    h.reply = { kind: "data", data: "some_new_code" };
    expect(await run()).toEqual({ ok: false, code: "unavailable" });
  });

  it("a transport error is IN DOUBT, not a refusal", async () => {
    h.reply = { kind: "error" };
    expect(await run()).toEqual({ ok: false, code: "unavailable" });
  });

  it("a thrown transport failure does not cross the boundary", async () => {
    h.reply = { kind: "throw" };
    await expect(run()).resolves.toEqual({ ok: false, code: "unavailable" });
  });

  it("a client that FAILS TO CONSTRUCT does not cross it either", async () => {
    h.reply = { kind: "construct_throw" };
    await expect(run()).resolves.toEqual({ ok: false, code: "unavailable" });
  });
});

describe("the capability token does not leak into the outcome", () => {
  it("no refusal or success value contains the token", async () => {
    for (const reply of [
      { kind: "data", data: "refused" },
      { kind: "data", data: "invalid_submission" },
      { kind: "data", data: "accepted" },
      { kind: "error" },
      { kind: "throw" },
    ] as const) {
      h.reply = reply;
      const out = await run();
      expect(JSON.stringify(out), JSON.stringify(reply)).not.toContain(TOKEN);
    }
  });
});
