import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enrollCanadianTexting, readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { CANADIAN_ENROLLMENT } from "@/lib/sms/canadian-enrollment-copy";

vi.unmock("@/lib/sms/studio-allowlist");

const studioId = "22222222-2222-4222-8222-222222222222";
const ownerUserId = "33333333-3333-4333-8333-333333333333";
const revision = "44444444-4444-4444-8444-444444444444";
const selected = { confirmation: false, day: false, hours: true, waitlist: false };
const offer = { studioId, ownerUserId, revision, settings: selected, version: CANADIAN_ENROLLMENT.version };
const row = { studio_id: studioId, mode: "controlled", state: "off", revision };

function fixture(data: unknown, error: unknown = null) {
  const rpc = vi.fn().mockResolvedValue({ data, error });
  return { rpc, db: { rpc } as unknown as SupabaseClient };
}

beforeEach(() => {
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "11111111-1111-4111-8111-111111111111");
});
afterEach(() => vi.unstubAllEnvs());

describe("Canadian owner enrollment", () => {
  it.each(["legacy", "controlled", "general"])("distinguishes a closed master switch in %s mode from a failed read", async (mode) => {
    const { rpc, db } = fixture({ ...row, state: "not_open", mode });
    expect(await readCanadianEnrollment(db, studioId)).toEqual({ mode, revision, state: "not_open" });
    expect(rpc.mock.calls).toEqual([["canadian_enrollment_state", { p_studio_id: studioId }]]);
  });

  it.each(["on", "off", "no_plan", "paused", "studio_closed", "own_number", "not_canadian"])("returns only the studio's %s answer", async (state) => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
    const { db } = fixture({ ...row, state, extra: "omitted" });
    expect(await readCanadianEnrollment(db, studioId)).toEqual({ mode: "controlled", revision, state });
  });

  it("holds for a missing migration, partial response, unknown state, stale scope or failed read", async () => {
    for (const data of [null, [], [row], {}, { ...row, state: "maybe" }, { ...row, mode: "pilot" },
      { ...row, studio_id: ownerUserId }, { ...row, revision: "" }, { ...row, revision: null }]) {
      expect(await readCanadianEnrollment(fixture(data).db, studioId)).toBeNull();
    }
    const { db, rpc } = fixture(row, { code: "PGRST202" });
    expect(await readCanadianEnrollment(db, studioId)).toBeNull();
    rpc.mockRejectedValueOnce(new Error("unavailable"));
    expect(await readCanadianEnrollment(db, studioId)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it.each([studioId, "bad list"])("keeps listed studios and malformed lists out of both metered operations", async (list) => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", list);
    const { db, rpc } = fixture(row);
    expect(await readCanadianEnrollment(db, studioId)).toBeNull();
    expect(await enrollCanadianTexting(db, offer)).toBe("invalid_input");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a stale agreement and missing or malformed offer bindings before writing", async () => {
    const { db, rpc } = fixture("turned_on");
    expect(await readCanadianEnrollment(db, "invalid")).toBeNull();
    for (const key of ["ownerUserId", "studioId", "revision"]) {
      expect(await enrollCanadianTexting(db, { ...offer, [key]: "" })).toBe("invalid_input");
    }
    expect(await enrollCanadianTexting(db, { ...offer, version: "shared_texting_agreement_v1" })).toBe("changed");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects incomplete or mistyped expected settings before asking to enroll", async () => {
    const { db, rpc } = fixture("turned_on");
    for (const settings of [null, {}, { ...selected, hours: "true" }, { ...selected, unreviewed: true }]) {
      expect(await enrollCanadianTexting(db, { ...offer, settings: settings as unknown as typeof selected })).toBe("invalid_input");
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records the displayed agreement without accepting message flags, contact data or replacement words", async () => {
    const { db, rpc } = fixture("turned_on");
    const submitted = { ...offer, words: "other", send_confirmation_sms: true };
    expect(await enrollCanadianTexting(db, submitted)).toBe("turned_on");
    const words = [...CANADIAN_ENROLLMENT.lines, CANADIAN_ENROLLMENT.agreement].join(" ");
    expect(words).toContain("STOP to this number stops texts from every studio");
    expect(words).toContain("separate personal choice");
    expect(rpc.mock.calls).toEqual([["enroll_canadian_texting", {
      p_studio_id: studioId,
      p_owner_user_id: ownerUserId,
      p_expected_revision: revision,
      p_expected_settings: selected,
      p_version: "shared_texting_agreement_v2",
      p_words: words,
    }]]);
  });

  it.each(["changed", "not_owner", "invalid_input", "on", "not_open", "no_plan", "paused", "own_number", "not_canadian", "studio_closed"])(
    "passes through %s without a second attempt", async (result) => {
      const { db, rpc } = fixture(result);
      expect(await enrollCanadianTexting(db, offer)).toBe(result);
      expect(rpc).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed on ambiguous writes without falling back or exposing the failure", async () => {
    for (const data of [null, {}, "unknown", ["turned_on"]]) {
      expect(await enrollCanadianTexting(fixture(data).db, offer)).toBe("failed");
    }
    const { db, rpc } = fixture("turned_on", { message: "unavailable" });
    expect(await enrollCanadianTexting(db, offer)).toBe("failed");
    rpc.mockRejectedValueOnce(new Error("interrupted"));
    expect(await enrollCanadianTexting(db, offer)).toBe("failed");
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
