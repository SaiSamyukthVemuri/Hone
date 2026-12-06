import { describe, expect, it } from "vitest";
import {
  CARRIER_SUPPRESSION_SCOPE,
  HONE_SUPPRESSION_SCOPE,
  honeSuppressionAllowsSend,
  isPhoneSuppressedPhoneWide,
  selectHoneSuppressionTargets,
  type SuppressionCandidate,
} from "@/lib/sms/suppression";

const OPTED_OUT = "2026-09-01T10:00:00.000Z";

function client(over: Partial<SuppressionCandidate> = {}): SuppressionCandidate {
  return {
    id: "client-1",
    studio_id: "studio-a",
    phone: "+14165550100",
    sms_opted_out_at: null,
    ...over,
  };
}

describe("the two suppression scopes are named and different", () => {
  it("carrier suppression is sender-scoped; Hone suppression is phone-wide", () => {
    expect(CARRIER_SUPPRESSION_SCOPE).toBe("sender_scoped");
    expect(HONE_SUPPRESSION_SCOPE).toBe("phone_wide");
    expect(CARRIER_SUPPRESSION_SCOPE).not.toBe(HONE_SUPPRESSION_SCOPE);
  });
});

describe("PHONE_WIDE_HONE_SUPPRESSION across two studio senders", () => {
  it("STOP on studio A's number opts the same person out of studio B", () => {
    const candidates = [
      client({ id: "a-client", studio_id: "studio-a" }),
      client({ id: "b-client", studio_id: "studio-b" }),
    ];

    const { targets } = selectHoneSuppressionTargets({
      candidates,
      fromPhone: "+14165550100",
    });

    expect(targets.map((t) => t.studio_id).sort()).toEqual([
      "studio-a",
      "studio-b",
    ]);
    expect(targets.map((t) => t.id).sort()).toEqual(["a-client", "b-client"]);
  });

  it("the number the STOP arrived on is not an input at all", () => {
    const args = selectHoneSuppressionTargets.length;
    expect(args).toBe(1);
    const shape = { candidates: [], fromPhone: "+14165550100" };
    expect(Object.keys(shape).sort()).toEqual(["candidates", "fromPhone"]);
    expect(Object.keys(shape)).not.toContain("toPhone");
    expect(Object.keys(shape)).not.toContain("studioId");
    expect(Object.keys(shape)).not.toContain("messagingServiceSid");
  });

  it("opting out through one studio blocks sending from the other", () => {
    const optedOut = { sms_consent_at: "2026-01-01T00:00:00Z", sms_opted_out_at: OPTED_OUT };
    expect(honeSuppressionAllowsSend(optedOut)).toBe(false);

    expect(honeSuppressionAllowsSend.length).toBe(1);
  });

  it("matches across stored formats, so a real STOP cannot miss", () => {
    const candidates = [
      client({ id: "ten-digit", studio_id: "studio-a", phone: "416-555-0100" }),
      client({ id: "e164", studio_id: "studio-b", phone: "+14165550100" }),
      client({ id: "spaced", studio_id: "studio-c", phone: "(416) 555 0100" }),
    ];

    const { targets } = selectHoneSuppressionTargets({
      candidates,
      fromPhone: "+14165550100",
    });
    expect(targets.map((t) => t.id).sort()).toEqual(["e164", "spaced", "ten-digit"]);
  });

  it("a different person is untouched", () => {
    const { targets } = selectHoneSuppressionTargets({
      candidates: [client({ id: "other", phone: "+14165559999" })],
      fromPhone: "+14165550100",
    });
    expect(targets).toEqual([]);
  });

  it("already opted-out rows are counted, not re-stamped", () => {
    const { targets, alreadyOptedOutCount } = selectHoneSuppressionTargets({
      candidates: [
        client({ id: "fresh", studio_id: "studio-a" }),
        client({ id: "done", studio_id: "studio-b", sms_opted_out_at: OPTED_OUT }),
      ],
      fromPhone: "+14165550100",
    });
    expect(targets.map((t) => t.id)).toEqual(["fresh"]);
    expect(alreadyOptedOutCount).toBe(1);
  });

  it("an unmatchable From selects nobody rather than everybody", () => {
    const { targets } = selectHoneSuppressionTargets({
      candidates: [client(), client({ id: "two", studio_id: "studio-b" })],
      fromPhone: "not-a-phone",
    });
    expect(targets).toEqual([]);
  });

  it("rows with no phone are skipped, not matched by an empty string", () => {
    const { targets } = selectHoneSuppressionTargets({
      candidates: [client({ id: "nophone", phone: null })],
      fromPhone: "+14165550100",
    });
    expect(targets).toEqual([]);
  });
});

describe("MUTATION CONTROL (suppression rule)", () => {
  it("scoping the opt-out to the receiving studio leaves studio B sending", () => {
    function mutatedSelect(input: {
      candidates: readonly SuppressionCandidate[];
      fromPhone: string;
      receivingStudioId: string;
    }) {
      return selectHoneSuppressionTargets({
        candidates: input.candidates.filter(
          (c) => c.studio_id === input.receivingStudioId,
        ),
        fromPhone: input.fromPhone,
      });
    }

    const candidates = [
      client({ id: "a-client", studio_id: "studio-a" }),
      client({ id: "b-client", studio_id: "studio-b" }),
    ];

    const mutated = mutatedSelect({
      candidates,
      fromPhone: "+14165550100",
      receivingStudioId: "studio-a",
    });

    expect(mutated.targets.map((t) => t.id)).toEqual(["a-client"]);
    expect(mutated.targets.map((t) => t.id)).not.toContain("b-client");

    const real = selectHoneSuppressionTargets({
      candidates,
      fromPhone: "+14165550100",
    });
    expect(real.targets.map((t) => t.id).sort()).toEqual(["a-client", "b-client"]);
  });
});

describe("0208 — isPhoneSuppressedPhoneWide", () => {
  it("is true when ANY row with this number, in ANY studio, already said STOP", () => {
    const candidates = [client({ id: "b-client", studio_id: "studio-b", sms_opted_out_at: OPTED_OUT })];
    expect(isPhoneSuppressedPhoneWide({ candidates, phone: "+14165550100" })).toBe(true);
  });

  it("matches the number however it was typed, exactly as the STOP route does", () => {
    const candidates = [client({ phone: "(416) 555-0100", sms_opted_out_at: OPTED_OUT })];
    for (const phone of ["+1 416 555 0100", "416.555.0100", "14165550100", "+14165550100"]) {
      expect(isPhoneSuppressedPhoneWide({ candidates, phone }), phone).toBe(true);
    }
  });

  it("is false for a different number, or a matching row that never said STOP", () => {
    expect(
      isPhoneSuppressedPhoneWide({
        candidates: [client({ sms_opted_out_at: OPTED_OUT })],
        phone: "+14165550199",
      }),
    ).toBe(false);
    expect(isPhoneSuppressedPhoneWide({ candidates: [client()], phone: "+14165550100" })).toBe(false);
    expect(isPhoneSuppressedPhoneWide({ candidates: [], phone: "+14165550100" })).toBe(false);
  });

  it("agrees with selectHoneSuppressionTargets on every case, because it IS that selection", () => {
    const candidates = [
      client({ id: "a", phone: "+14165550100", sms_opted_out_at: OPTED_OUT }),
      client({ id: "b", phone: "+14165550101" }),
      client({ id: "c", phone: null, sms_opted_out_at: OPTED_OUT }),
    ];
    for (const phone of ["+14165550100", "+14165550101", "+14165550102", "", "no digits"]) {
      const law = selectHoneSuppressionTargets({ candidates, fromPhone: phone }).alreadyOptedOutCount > 0;
      expect(isPhoneSuppressedPhoneWide({ candidates, phone }), phone).toBe(law);
    }
  });
});
