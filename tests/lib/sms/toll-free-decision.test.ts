import { describe, expect, it } from "vitest";
import type { TollfreeVerificationReading } from "@/lib/sms/provider/types";
import { verificationChange, type RecordedVerification } from "@/lib/sms/toll-free-decision";

const NOW = new Date("2026-12-22T12:00:00Z");
const BY = "2026-12-28T17:00:00.000Z";
const NEW_BY = "2027-01-05T17:00:00.000Z";
const HH = `HH${"c".repeat(32)}`;
const reading = (over: Partial<TollfreeVerificationReading> = {}): TollfreeVerificationReading => ({
  verificationSid: HH, status: "TWILIO_REJECTED", editAllowed: true, editExpiration: BY, errorCodes: [30498], numberOwned: true, ...over,
});
const NOTHING_FILED = reading({ verificationSid: null, status: null, editAllowed: false, editExpiration: null, errorCodes: [] });
const IN_REVIEW = reading({ status: "IN_REVIEW", editAllowed: false, editExpiration: null, errorCodes: [] });
const REFUSED: RecordedVerification = { status: "requires_information", missing_information: `Carrier codes: 30498. Correct by ${BY}.`, provider_reference: HH };
const WAITING: RecordedVerification = { status: "pending", missing_information: null, provider_reference: HH };
const NOT_FILED: RecordedVerification = { status: "pending", missing_information: null, provider_reference: null };
const APPROVED: RecordedVerification = { status: "approved", missing_information: null, provider_reference: HH };
const change = (read: TollfreeVerificationReading, recorded?: RecordedVerification, over: { now?: Date; formOpen?: boolean } = {}) =>
  verificationChange(read, recorded, { now: NOW, formOpen: true, ...over });
const refusedNews = (by: string, stopped = false) => ({ kind: "refused", correction: { kind: "open", by }, stopped });

describe("a request's way through Twilio, one piece of news for each step", () => {
  it.each([
    [APPROVED, true],
    [REFUSED, false],
    [{ status: "suspended" } as const, false],
  ] as const)("when the request is gone and the form is closed, leave the follow-up with Hone (%j)", (previous, stopped) => {
    const next = change(NOTHING_FILED, previous, { formOpen: false });
    expect(next).toMatchObject({
      kind: "record", status: "pending", missing: null, reference: null,
      news: { kind: "with_hone", stopped }, hone: { why: "form_closed", codes: [] },
    });
    expect(change(NOTHING_FILED, NOT_FILED, { formOpen: false })).toEqual({ kind: "none", skipped: "no_verification" });
  });

  it.each<[string, TollfreeVerificationReading, RecordedVerification | undefined, string, unknown]>([
    ["sent for the first time", IN_REVIEW, undefined, "pending", { kind: "submitted" }],
    ["sent after the form opened again", IN_REVIEW, NOT_FILED, "pending", { kind: "submitted" }],
    ["still in review", IN_REVIEW, WAITING, "pending", null],
    ["refused", reading(), WAITING, "requires_information", refusedNews(BY)],
    ["the same refusal read again", reading(), REFUSED, "requires_information", null],
    ["corrected and sent again", IN_REVIEW, REFUSED, "pending", { kind: "sent_again" }],
    ["refused again for another reason", reading({ errorCodes: [30499] }), REFUSED, "requires_information", refusedNews(BY)],
    ["refused again for the same reason with a new last day", reading({ editExpiration: NEW_BY }), REFUSED, "requires_information", refusedNews(NEW_BY)],
    ["approved", reading({ status: "TWILIO_APPROVED", errorCodes: [] }), WAITING, "approved", null],
    ["a working number refused", reading(), APPROVED, "requires_information", refusedNews(BY, true)],
    ["a working number in review again", IN_REVIEW, APPROVED, "pending", { kind: "stopped", next: "under_review" }],
    ["a working number whose request is gone", NOTHING_FILED, APPROVED, "pending", { kind: "stopped", next: "send_again" }],
    ["a refused request that is gone opens the form again", NOTHING_FILED, REFUSED, "pending", { kind: "send_again" }],
  ])("%s", (_name, read, recorded, status, news) => {
    expect(change(read, recorded)).toMatchObject({ kind: "record", status, news, hone: null });
  });
  it("the seven days running out is silent, and the last day is kept", () => {
    const after = new Date("2026-12-29T12:00:00Z");
    expect(change(reading({ editAllowed: false, editExpiration: null }), REFUSED, { now: after })).toEqual({
      kind: "record", status: "rejected", missing: REFUSED.missing_information, reference: HH, news: null, hone: null,
    });
  });
  it("an unfinished form (a draft) keeps the refusal, and nothing filed keeps a number that was never sent", () => {
    expect(change(reading({ status: "DRAFT" }), REFUSED)).toEqual({ kind: "none", skipped: "no_verification" });
    expect(change(NOTHING_FILED, NOT_FILED)).toEqual({ kind: "none", skipped: "no_verification" });
    expect(change(NOTHING_FILED)).toEqual({ kind: "none", skipped: "no_verification" });
  });
});

describe("a first request Twilio refused to open (HTTP 409) and never showed", () => {
  const CLOSED: RecordedVerification = { status: "rejected", missing_information: "Carrier codes: none given. Closed.", provider_reference: null, updated_at: "2026-12-21T13:00:00Z" };
  const DAY_LATER = new Date("2026-12-22T13:00:00Z");
  it.each([NOTHING_FILED, reading({ status: "DRAFT" })])("stays with Hone for a day, then the owner may try again without an email", (read) => {
    expect(change(read, CLOSED)).toEqual({ kind: "none", skipped: "no_verification" });
    expect(change(read, CLOSED, { now: DAY_LATER })).toEqual({ kind: "record", status: "pending", missing: null, reference: null, news: null, hone: null });
    expect(change(read, { ...CLOSED, updated_at: null }, { now: DAY_LATER })).toEqual({ kind: "none", skipped: "no_verification" });
  });
  it("a refusal Twilio shows later is news, also without a reason or a day", () => {
    expect(change(reading({ errorCodes: [], editExpiration: null }), CLOSED)).toMatchObject({
      status: "requires_information", news: { kind: "refused", correction: { kind: "open", by: null } }, hone: { why: "reason_unclear" },
    });
  });
});

describe("what goes to a person at Hone, once", () => {
  it.each<[string, TollfreeVerificationReading, boolean, string]>([
    ["Twilio takes no correction", reading({ editAllowed: false, editExpiration: null }), true, "not_correctable"],
    ["only Hone can correct it", reading({ errorCodes: [30447] }), true, "not_correctable"],
    ["a code Hone does not know", reading({ errorCodes: [30498, 30999] }), true, "reason_unclear"],
    ["no code at all", reading({ errorCodes: [] }), true, "reason_unclear"],
    ["one part for the owner and one for Hone", reading({ errorCodes: [30446, 30478] }), true, "hone_part"],
    ["wording on Hone's own pages", reading({ errorCodes: [30513] }), true, "hone_pages"],
    ["Hone cannot open the form", reading(), false, "form_closed"],
  ])("%s", (_name, read, formOpen, why) => {
    const first = change(read, WAITING, { formOpen });
    expect(first).toMatchObject({ kind: "record", hone: { why, codes: read.errorCodes } });
    if (first.kind !== "record") throw new Error("not recorded");
    const recorded = { status: first.status, missing_information: first.missing, provider_reference: first.reference };
    expect(change(read, recorded, { formOpen })).toMatchObject({ news: null, hone: null });
  });
  it("a correction Twilio stops taking before its last day is told again, because the owner's next step changed", () => {
    expect(change(reading({ editAllowed: false }), REFUSED)).toMatchObject({ status: "rejected", news: { kind: "refused", correction: { kind: "with_hone" } }, hone: { why: "not_correctable" } });
  });
  it("a request Hone had to look at, which Twilio opens for changes, is news with its last day", () => {
    const closedToOwner: RecordedVerification = { status: "rejected", missing_information: "Carrier codes: 30498.", provider_reference: HH };
    expect(change(reading(), closedToOwner)).toMatchObject({ status: "requires_information", news: refusedNews(BY), hone: null });
    expect(change(reading({ editAllowed: false, editExpiration: null }), closedToOwner)).toMatchObject({ news: null, hone: null });
  });
  it("a request Twilio closed before showing it stays closed until Twilio shows it", () => {
    const neverShown: RecordedVerification = { status: "rejected", missing_information: "Carrier codes: none given. Closed.", provider_reference: null };
    expect(change(NOTHING_FILED, neverShown)).toEqual({ kind: "none", skipped: "no_verification" });
    expect(change(IN_REVIEW, neverShown)).toMatchObject({ status: "pending", news: { kind: "submitted" }, hone: null });
  });
  it("a number no longer on Hone's account is suspended and told once", () => {
    const gone: TollfreeVerificationReading = { ...NOTHING_FILED, numberOwned: false };
    expect(change(gone, APPROVED)).toMatchObject({ status: "suspended", missing: null, news: { kind: "with_hone", stopped: true }, hone: { why: "number_not_owned" } });
    expect(change(gone, { status: "suspended" })).toEqual({ kind: "none", skipped: "number_not_owned" });
  });
  it("a status Hone does not know stops an approved number and is never guessed for another", () => {
    const strange = reading({ status: "SOMETHING_NEW", errorCodes: [] });
    expect(change(strange, APPROVED)).toMatchObject({ status: "suspended", reference: HH, news: { kind: "with_hone", stopped: true }, hone: { why: "unknown_status" } });
    expect(change(strange, WAITING)).toEqual({ kind: "none", skipped: "unknown_status" });
  });
});
