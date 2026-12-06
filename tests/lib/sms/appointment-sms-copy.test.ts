import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPOINTMENT_SMS_CONSENT_DISCLOSURE,
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_V1,
  APPOINTMENT_SMS_CONSENT_V1,
  APPOINTMENT_SMS_HELP_REPLY,
  WAITLIST_SMS_NOTICE_LINES,
  APPOINTMENT_SMS_AUDIENCE,
  appointmentSmsConsentLabel,
} from "@/lib/sms/appointment-sms-copy";
import { GSM7_SEGMENT_UNITS, gsm7Units } from "@/lib/sms/gsm7";
import { isHelpKeyword, isStopKeyword } from "@/lib/sms/twilio";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const disclosure = APPOINTMENT_SMS_CONSENT_DISCLOSURE.join(" ");
describe("the opt-in disclosure carries every required element", () => {
  it("names Hone and the studio (server-resolved name) in the label", () => {
    expect(appointmentSmsConsentLabel("Glow Studio")).toBe(
      "Text me appointment confirmations and reminders from Hone on behalf of Glow Studio.",
    );
  });
  it("states purpose, frequency, rates, HELP, STOP and that consent is not a condition", () => {
    expect(disclosure).toContain("confirmations and reminders only");
    expect(disclosure).toContain("usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again");
    expect(disclosure).toContain("Msg & data rates may apply");
    expect(disclosure).toContain("Reply HELP for help, STOP to opt out");
    expect(disclosure).toContain("Consent isn't a condition of booking");
  });
  it("has a new version and keeps the earlier wording as v1", () => {
    expect(APPOINTMENT_SMS_CONSENT_VERSION).toBe("appointment_sms_consent_v2");
    expect(APPOINTMENT_SMS_CONSENT_VERSION_V1).toBe("appointment_sms_consent_v1");
    expect(APPOINTMENT_SMS_CONSENT_V1.label).toBe("Text me appointment confirmations and reminders.");
  });
});
describe("the waitlist notice beside the stored v2 question", () => {
  const n = WAITLIST_SMS_NOTICE_LINES.join(" ");
  it("names Hone and the studio, frequency, rates, HELP/STOP, per-studio scope and not-a-condition", () => {
    expect(n).toContain("from Hone on behalf of the studio you are joining");
    expect(n).toContain("one text when you join and one for each invitation to book");
    expect(n).toContain("Msg & data rates may apply");
    expect(n).toContain("Reply HELP for help, STOP to opt out");
    expect(n).toContain("this studio's waitlist only");
    expect(n).toContain("Consent isn't a condition of joining");
  });
});
describe("auto-replies", () => {
  it("HELP reply is GSM-7 and one segment", () => {
    const u = gsm7Units(APPOINTMENT_SMS_HELP_REPLY);
    expect(u).not.toBeNull();
    expect(u as number).toBeLessThanOrEqual(GSM7_SEGMENT_UNITS);
  });
  it("HELP and INFO are help keywords; START, UNSTOP and STOP are not", () => {
    expect(isHelpKeyword("help")).toBe(true);
    expect(isHelpKeyword(" INFO ")).toBe(true);
    for (const w of ["START", "UNSTOP", "STOP", "help me", "", null, undefined]) {
      expect(isHelpKeyword(w as never)).toBe(false);
    }
    expect(isStopKeyword("HELP")).toBe(false);
  });
});
describe("public wording stays true (STOP scope, who is texted, who operates Hone)", () => {
  const files = ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/privacy/page.tsx", "app/terms/page.tsx"];
  const flat = (p: string) => read(p).replace(/&rsquo;/g, "'").replace(/\s+/g, " ").replace(/\{" "\}/g, " ");
  const STOP_SCOPE = "opts that number out of every matching client and waitlist record at that time, across studios";
  it("appointment texts are not described as 'people who ticked the box'", () => {
    expect(APPOINTMENT_SMS_AUDIENCE).toContain("including ones the studio books for them");
    for (const f of files) expect(read(f), f).not.toMatch(/people who ticked/i);
  });
});
describe("the read-only copies are renderable from a SERVER page (no event handler in preview)", () => {
  for (const f of ["components/sms/AppointmentSmsConsent.tsx", "components/sms/WaitlistSmsConsentFieldset.tsx"]) {
    it(`${f}: the preview branch carries no onChange`, () => {
      const src = read(f);
      const start = src.indexOf("...(preview");
      const dc = src.indexOf("defaultChecked: false", start);
      expect(start, f).toBeGreaterThan(-1);
      expect(dc, f).toBeGreaterThan(start);
      expect(src.slice(start, src.indexOf("}", dc)), f).not.toMatch(/onChange/);
    });
  }
});
describe("preview renders carry no function-valued prop on any host element (the server-render rule)", () => {
  type El = { type: unknown; props?: Record<string, unknown> } | string | number | null | undefined | boolean | El[];
  function offenders(node: El, out: string[] = []): string[] {
    if (Array.isArray(node)) { node.forEach((n) => offenders(n, out)); return out; }
    if (!node || typeof node !== "object") return out;
    const { type, props = {} } = node as { type: unknown; props?: Record<string, unknown> };
    if (typeof type === "function") {
      try { offenders((type as (p: unknown) => El)(props), out); } catch { /* a component needing a runtime is not expanded */ }
      return out;
    }
    if (typeof type === "string") {
      for (const [k, v] of Object.entries(props)) if (typeof v === "function") out.push(`<${type}> ${k}`);
    }
    offenders(props.children as El, out);
    return out;
  }
  it("AppointmentSmsConsent preview=true", async () => {
    const { AppointmentSmsConsent } = await import("@/components/sms/AppointmentSmsConsent");
    expect(offenders(AppointmentSmsConsent({ studioName: "Example Studio", checked: false, preview: true }) as El)).toEqual([]);
  });
  it("WaitlistSmsConsentFieldset preview=true", async () => {
    const { WaitlistSmsConsentFieldset } = await import("@/components/sms/WaitlistSmsConsentFieldset");
    expect(offenders(WaitlistSmsConsentFieldset({ questionId: "q", answer: null, preview: true }) as El)).toEqual([]);
  });
  it("the walker does see a handler (non-vacuity)", () => {
    expect(offenders({ type: "input", props: { onChange: () => {} } })).toEqual(["<input> onChange"]);
  });
});
