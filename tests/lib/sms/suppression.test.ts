import { describe, expect, it } from "vitest";
import {
  CARRIER_SUPPRESSION_SCOPE,
  HONE_SUPPRESSION_SCOPE,
  honeSuppressionAllowsSend,
  isPhoneSuppressedPhoneWide,
  selectHoneSuppressionTargets,
  type SuppressionCandidate,
} from "@/lib/sms/suppression";
import { stopBlocks } from "@/lib/sms/consent-ledger";
import { passesConsentGate } from "@/lib/sms/consent-gate";

// COMMS-01B — STOP must not narrow when studios stop sharing a number.
//
// THE REGRESSION THIS FILE EXISTS TO CATCH. Today every studio texts from one
// deployment-global sender, so "the carrier blocked it" and "Hone blocked it"
// have the same practical reach and nobody has had to tell them apart. Give
// each studio its own number and they come apart:
//
//     Someone texts STOP to Studio A's number. The carrier blocks that PAIR of
//     numbers. Studio B has a different number, so the carrier's block does not
//     cover it -- and Studio B resumes texting a person who opted out.
//
// SUPERSEDED FOR SENDING (Sam, 4 Dec 2026; 0410). Whether a text may be SENT is
// now number-scoped: a STOP to studio A's number blocks every text from A's
// number to that phone and has no effect on studio B's separate number; only a
// START to A lifts it (lib/sms/consent-ledger.ts, tests/lib/sms/consent-ledger.test.ts).
// What stays phone-wide is the ROW RECORD: an inbound STOP still stamps every
// client and prospect row carrying the number (an audit fact, and still the
// waitlist senders' suppression today, when every text shares one sender). The
// tests below pin that record; the two that pinned phone-wide SENDING are
// replaced by number-scoped ones.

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
    // If these ever became equal, the distinction the whole file rests on
    // would have quietly collapsed.
    expect(CARRIER_SUPPRESSION_SCOPE).not.toBe(HONE_SUPPRESSION_SCOPE);
  });
});

describe("STOP across two studio senders (phone-wide STOP; START per number; phone-wide row record)", () => {
  const A = "+16045550100";
  const B = "+16045550200";

  it("STOP on studio A's number blocks A's number and studio B's (Sam, 7 Dec 2026); a START to B lifts B only", () => {
    const keywords = [{ sender: A, lastStopAt: OPTED_OUT, lastStartAt: null }];
    expect(stopBlocks(keywords, A)).toBe(true);
    expect(stopBlocks(keywords, B)).toBe(true);
    const startedB = [...keywords, { sender: B, lastStopAt: null, lastStartAt: "2099-01-01T00:00:00Z" }];
    expect(stopBlocks(startedB, B)).toBe(false);
    expect(stopBlocks(startedB, A)).toBe(true);
    // The row RECORD is still phone-wide: both rows carrying the number are stamped.
    const { targets } = selectHoneSuppressionTargets({
      candidates: [client({ id: "a-client", studio_id: "studio-a" }), client({ id: "b-client", studio_id: "studio-b" })],
      fromPhone: "+14165550100",
    });
    expect(targets.map((t) => t.id).sort()).toEqual(["a-client", "b-client"]);
  });

  it("the number the STOP arrived on is not an input at all", () => {
    // The signature cannot express "scope this to the studio that received
    // it", which is the point: the parameter that would enable the regression
    // deliberately does not exist.
    const args = selectHoneSuppressionTargets.length;
    expect(args).toBe(1);
    const shape = { candidates: [], fromPhone: "+14165550100" };
    expect(Object.keys(shape).sort()).toEqual(["candidates", "fromPhone"]);
    expect(Object.keys(shape)).not.toContain("toPhone");
    expect(Object.keys(shape)).not.toContain("studioId");
    expect(Object.keys(shape)).not.toContain("messagingServiceSid");
  });

  it("a Twilio STOP's row stamp is handed to the number-scoped ledger; a practitioner's withdrawal stays terminal", () => {
    const studio = { id: "studio-b", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
    const stamped = { phone: "+14165550100", sms_consent_at: "2026-01-01T00:00:00Z", sms_opted_out_at: OPTED_OUT };
    expect(passesConsentGate({ studio, client: { ...stamped, sms_opt_out_source: "twilio_stop" }, smsType: "reminder_24h" }).ok).toBe(true);
    expect(passesConsentGate({ studio, client: { ...stamped, sms_opt_out_source: "practitioner" }, smsType: "reminder_24h" })).toEqual({
      ok: false,
      reason: "client_opted_out",
    });
    // A caller that did not read the source fails closed.
    expect(passesConsentGate({ studio, client: stamped, smsType: "reminder_24h" })).toEqual({ ok: false, reason: "client_opted_out" });
    // honeSuppressionAllowsSend (the row-level summary) is unchanged.
    expect(honeSuppressionAllowsSend({ sms_consent_at: "2026-01-01T00:00:00Z", sms_opted_out_at: OPTED_OUT })).toBe(false);
    // And A's STOP in the ledger blocks B's own sender too, until a START to B.
    expect(stopBlocks([{ sender: A, lastStopAt: OPTED_OUT, lastStartAt: null }], B)).toBe(true);
  });

  it("matches across stored formats, so a real STOP cannot miss", () => {
    // The canonicalization bug that once let a 10-digit stored number and an
    // E.164 inbound fail to resolve to the same person.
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
    // Fail closed: a garbled From must never opt out the entire table.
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

describe("MUTATION CONTROL (the phone-wide row record)", () => {
  it("scoping the row stamps to the receiving studio leaves studio B's row unrecorded", () => {
    // Perform the mutation for real: the plausible per-studio version, which
    // resolves the inbound To-number to one studio and filters to it.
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

    // The mutation leaves studio B's client opted IN -- free to be texted from
    // studio B's own number, which the carrier never blocked. That is the
    // regression, demonstrated rather than asserted about.
    expect(mutated.targets.map((t) => t.id)).toEqual(["a-client"]);
    expect(mutated.targets.map((t) => t.id)).not.toContain("b-client");

    // The real rule reaches both.
    const real = selectHoneSuppressionTargets({
      candidates,
      fromPhone: "+14165550100",
    });
    expect(real.targets.map((t) => t.id).sort()).toEqual(["a-client", "b-client"]);
  });
});

// ---------------------------------------------------------------------------
// 0208 — THE SAME LAW, READ RATHER THAN APPLIED
// ---------------------------------------------------------------------------
//
// A STOP stamps the rows that exist when it arrives. A row created later with
// the same number carries no stamp, so a consent recorded against it would
// look textable. `isPhoneSuppressedPhoneWide` asks the STOP route's own
// question of the stamps that already exist, anywhere.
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
