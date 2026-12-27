import { describe, expect, it } from "vitest";
import { correctByLabel, correctionFor, nextCarrierAnswer, readCarrierAnswer, writeCarrierAnswer, type CarrierAnswer } from "@/lib/sms/carrier-answer";

const NOW = new Date("2026-12-22T12:00:00Z");
const LATER = "2026-12-28T17:00:00.000Z";
const EARLIER = "2026-12-20T17:00:00.000Z";
const answer = (over: Partial<CarrierAnswer> = {}): CarrierAnswer => ({ codes: [30498], correctBy: null, closed: false, ...over });

describe("the stored answer", () => {
  it.each<[CarrierAnswer, string]>([
    [answer(), "Carrier codes: 30498"],
    [answer({ codes: [] }), "Carrier codes: none given"],
    [answer({ codes: [30498, 30513], correctBy: LATER }), `Carrier codes: 30498, 30513. Correct by ${LATER}.`],
    [answer({ closed: true }), "Carrier codes: 30498. Closed."],
    [answer({ correctBy: LATER, closed: true }), `Carrier codes: 30498. Correct by ${LATER}. Closed.`],
  ])("%j is written as %j and read back the same", (value, text) => {
    expect(writeCarrierAnswer(value)).toBe(text);
    expect(readCarrierAnswer(text)).toEqual(value);
  });
  it("stays inside the database's 300 characters with any number of codes", () => {
    const many = answer({ codes: Array.from({ length: 200 }, (_, i) => 30400 + i), correctBy: LATER, closed: true });
    const text = writeCarrierAnswer(many);
    expect(text.length).toBeLessThanOrEqual(300);
    expect(readCarrierAnswer(text)).toMatchObject({ correctBy: LATER, closed: true });
  });
  it.each([null, undefined, "", "Carrier codes: none given", "something else"])("%j holds no code and no last day", (text) => {
    expect(readCarrierAnswer(text)).toEqual({ codes: [], correctBy: null, closed: false });
  });
});

describe("what the owner can do with a refusal", () => {
  it.each<[string, string, CarrierAnswer, string]>([
    ["Twilio takes changes until a day", "requires_information", answer({ correctBy: LATER }), "open"],
    ["Twilio takes changes and names no day", "requires_information", answer(), "open"],
    ["the seven days are over", "rejected", answer({ correctBy: EARLIER }), "late"],
    ["the day passed since the last check", "requires_information", answer({ correctBy: EARLIER }), "late"],
    ["Twilio takes no changes", "rejected", answer(), "with_hone"],
    ["Twilio refused to open it again", "requires_information", answer({ correctBy: LATER, closed: true }), "with_hone"],
    ["only Hone can correct it", "requires_information", answer({ codes: [30447], correctBy: LATER }), "with_hone"],
    ["an unknown reason Twilio lets the owner correct", "requires_information", answer({ codes: [30999] }), "open"],
  ])("%s", (_name, status, value, kind) => {
    expect(correctionFor(status, value, NOW).kind).toBe(kind);
  });
});

describe("carrying Twilio's answer from one check to the next", () => {
  const read = (editAllowed: boolean, editExpiration: string | null, codes = [30498]) => ({ editAllowed, editExpiration, codes });
  it("keeps the last day after Twilio stops sending it, so a request that ran out is still told from a closed one", () => {
    expect(nextCarrierAnswer(read(false, null), answer({ correctBy: EARLIER }), NOW)).toEqual(answer({ correctBy: EARLIER }));
    expect(nextCarrierAnswer(read(false, null), null, NOW)).toEqual(answer());
  });
  it("a day still ahead does not count once Twilio takes no more changes", () => {
    expect(nextCarrierAnswer(read(false, LATER), answer({ correctBy: LATER }), NOW)).toEqual(answer());
  });
  it("a request Twilio closed stays closed for the same answer only", () => {
    expect(nextCarrierAnswer(read(true, LATER), answer({ correctBy: LATER, closed: true }), NOW).closed).toBe(true);
    expect(nextCarrierAnswer(read(true, LATER, [30513]), answer({ correctBy: LATER, closed: true }), NOW).closed).toBe(false);
  });
  it("a request Twilio closed opens again when Twilio names a day it did not name before", () => {
    expect(nextCarrierAnswer(read(true, LATER), answer({ closed: true }), NOW)).toEqual(answer({ correctBy: LATER }));
  });
  it("a day that has passed is kept when Twilio adds a reason afterwards", () => {
    expect(nextCarrierAnswer(read(false, null, [30498, 30437]), answer({ correctBy: EARLIER }), NOW)).toEqual(answer({ codes: [30498, 30437], correctBy: EARLIER }));
  });
  it("a day Twilio still sends for a request it takes no changes to never turns into a chance to correct once it passes", () => {
    const next = nextCarrierAnswer(read(false, EARLIER), answer(), NOW);
    expect(next).toEqual(answer());
    expect(correctionFor("rejected", next, NOW).kind).toBe("with_hone");
  });
  it("a request Twilio closed stays closed when it later sends another day but takes no changes", () => {
    const closed = answer({ correctBy: EARLIER, closed: true });
    expect(nextCarrierAnswer(read(false, "2026-12-21T17:00:00.000Z"), closed, NOW)).toEqual(closed);
    expect(nextCarrierAnswer(read(false, LATER), closed, NOW)).toEqual(closed);
  });
  it("a list too long to store is not a new answer at every check", () => {
    const codes = Array.from({ length: 200 }, (_, i) => 30400 + i);
    const first = nextCarrierAnswer(read(true, null, codes), null, NOW);
    const second = nextCarrierAnswer(read(true, null, codes), readCarrierAnswer(writeCarrierAnswer({ ...first, closed: true })), NOW);
    expect(second.closed).toBe(true);
  });
});

describe("the last day in the studio's own time", () => {
  it("names day and time in the studio's zone", () => {
    expect(correctByLabel("2026-12-29T03:30:00.000Z", "America/New_York")).toBe("December 28 at 10:30 PM");
  });
  it.each([null, "Not/AZone"])("zone %j: the zone where the day falls earliest, never a day too late", (zone) => {
    expect(correctByLabel("2026-12-29T03:30:00.000Z", zone)).toBe("December 28 at 5:30 PM");
  });
});
