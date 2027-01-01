import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseMarketingConsent } from "@/lib/booking/marketing-consent";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const FORM = read("app/book/[slug]/PublicBookForm.tsx");
const FINISH = read("app/book/[slug]/visit/finish/FinishSign.tsx");
const CHOICE = read("components/booking/BookingMarketingConsent.tsx");
const ACTION = read("app/book/[slug]/actions.ts");
const HELPER = read("lib/booking/marketing-consent.ts");
describe("default + booking-not-blocked (unchanged)", () => {
  it("checkbox defaults UNCHECKED (controlled by useState(false); never prechecked)", () => {
    expect(FORM).toMatch(/const \[marketingConsent, setMarketingConsent\] = useState\(false\)/);
    for (const screen of [FORM, FINISH]) {
      expect(screen).toMatch(/<BookingMarketingConsent checked=\{marketingConsent\} onChange=\{setMarketingConsent\}/);
      expect(screen).toMatch(/const \[marketingConsent, setMarketingConsent\] = useState\(false\)/);
    }
    expect(CHOICE).toMatch(/checked=\{checked\}/);
    expect(CHOICE).not.toContain("defaultChecked");
    expect(FORM).not.toMatch(/marketingConsent[\s\S]{0,80}defaultChecked/);
    expect(FORM).not.toMatch(/type="checkbox"[\s\S]{0,140}checked=\{true\}/);
  });
  it("consent is optional — the marketing checkbox is not `required`, so declining still books", () => {
    expect(CHOICE).not.toMatch(/<input\b[^>]*\brequired\b/);
  });
  it("parseMarketingConsent: only explicit 'true' is consent — both false and true paths book", () => {
    expect(parseMarketingConsent("true")).toBe(true);
    expect(parseMarketingConsent("false")).toBe(false);
    expect(parseMarketingConsent(null)).toBe(false);
  });
});
describe("compact UI: short visible label + collapsed, secondary detail", () => {
  it("visible label is the compact optional copy", () => {
    expect(CHOICE).toMatch(/Optional: help this studio measure ad performance\./);
  });
  it("detailed explanation is present but collapsed (no `open`) behind 'What does this mean?'", () => {
    expect(CHOICE).toMatch(/<details[\s\S]*?<summary[^>]*>[\s\S]*?What does this mean\?/);
    expect(CHOICE).not.toMatch(/<details[^>]*\bopen\b/);
    expect(CHOICE).toMatch(/text-\[12px\]/);
  });
  it("privacy / legal meaning preserved in the detail", () => {
    expect(CHOICE).toMatch(/privacy-safe marketing and analytics tools/);
    expect(CHOICE).toMatch(/does not send clinical or treatment details/);
    expect(CHOICE).toMatch(/You can book even if you leave this unchecked\./);
  });
});
describe("tracking send + consent capture logic UNCHANGED", () => {
  it("the marketing-consent helper is intact (field, parser, row builder)", () => {
    expect(HELPER).toMatch(/marketing_analytics_consent/);
    expect(HELPER).toMatch(/export function parseMarketingConsent/);
    expect(HELPER).toMatch(/export function buildBookingMarketingConsentRow/);
  });
  it("the booking action still parses + records consent the same way (no send from the form)", () => {
    expect(ACTION).toMatch(/parseMarketingConsent\(/);
    expect(ACTION).toMatch(/buildBookingMarketingConsentRow\(/);
    expect(ACTION).toMatch(/booking_tracking_consents/);
  });
  it("no payment/email/SMS introduced by the consent-block change", () => {
    expect(CHOICE).not.toMatch(/stripe|sendEmail|twilio|sms/i);
  });
});
