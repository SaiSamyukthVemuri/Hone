import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const h: { adminCreated: number } = { adminCreated: 0 };
vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => true };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminCreated += 1;
    throw new Error("opt-out path reached");
  },
}));
const { POST } = await import("@/app/api/twilio/inbound-sms/route");
const { isStopKeyword } = await import("@/lib/sms/twilio");
const { PUBLIC_SMS_OPT_OUT_LINES } = await import("@/lib/sms/appointment-sms-copy");

function say(text: string) {
  return POST(
    new Request("https://hone.care/api/twilio/inbound-sms", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
      body: new URLSearchParams({ From: "+16475550188", To: "+16475550100", Body: text, MessageSid: "SM1" }).toString(),
    }) as never,
  );
}

beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = "token";
  h.adminCreated = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("every word Twilio treats as an opt-out also opts the number out in Hone", () => {
  for (const word of ["REVOKE", "revoke", " OptOut ", "OPTOUT"]) {
    it(`"${word.trim()}" is an opt-out keyword`, () => {
      expect(isStopKeyword(word)).toBe(true);
    });
    it(`"${word.trim()}" reaches the opt-out path instead of the empty reply`, async () => {
      try {
        await say(word);
      } catch {
        void 0;
      }
      expect(h.adminCreated).toBeGreaterThan(0);
    });
  }

  it("the public SMS terms tell people they can reply REVOKE or OPTOUT", () => {
    expect(readFileSync("app/sms-terms/page.tsx", "utf8")).toContain("...PUBLIC_SMS_OPT_OUT_LINES");
    const printed = PUBLIC_SMS_OPT_OUT_LINES.join(" ");
    expect(printed).toContain("REVOKE");
    expect(printed).toContain("OPTOUT");
  });

  it("START and YES still opt nobody out", () => {
    for (const word of ["START", "YES", "UNSTOP", "revoke my booking"]) expect(isStopKeyword(word)).toBe(false);
  });
});
