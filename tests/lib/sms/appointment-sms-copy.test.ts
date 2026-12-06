import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPOINTMENT_SMS_CONSENT_DISCLOSURE,
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_V1,
  APPOINTMENT_SMS_CONSENT_V1,
  APPOINTMENT_SMS_CONSENT_VERSION_V2,
  APPOINTMENT_SMS_HELP_REPLY,
  APPOINTMENT_SMS_SUPPORT_EMAIL,
  appointmentSmsHelpReply,
  appointmentSmsProgramName,
  WAITLIST_SMS_NOTICE_LINES,
  WAITLIST_SMS_AUDIENCE,
  APPOINTMENT_SMS_AUDIENCE,
  appointmentSmsConsentLabel,
} from "@/lib/sms/appointment-sms-copy";
import { GSM7_SEGMENT_UNITS, gsm7Units } from "@/lib/sms/gsm7";
import { isHelpKeyword, isStopKeyword } from "@/lib/sms/twilio";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const disclosure = APPOINTMENT_SMS_CONSENT_DISCLOSURE.join(" ");

describe("the opt-in disclosure carries every required element", () => {
  // HON-93 v3 (Privacy review 1.3): the studio is the sender; Hone is named only as the software the studio uses.
  it("names the studio (server-resolved name) as the sender in the label, and not Hone", () => {
    expect(appointmentSmsConsentLabel("Glow Studio")).toBe("Text me appointment confirmations and reminders from Glow Studio.");
    expect(appointmentSmsConsentLabel("Glow Studio")).not.toContain("Hone");
  });
  it("names Hone only as the studio's booking software", () => {
    expect(disclosure).toContain("Sent using Hone, the studio's booking software.");
    expect(disclosure).not.toMatch(/from Hone|by Hone on behalf/);
  });
  it("states purpose, frequency, rates, HELP, STOP and that consent is not a condition", () => {
    expect(disclosure).toContain("confirmations and reminders only");
    expect(disclosure).toContain("usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again");
    expect(disclosure).toContain("Msg & data rates may apply");
    expect(disclosure).toContain("Reply HELP for help, STOP to opt out");
    expect(disclosure).toContain("Consent isn't a condition of booking");
  });
  it("has a new version (v3) and keeps the earlier versions named", () => {
    expect(APPOINTMENT_SMS_CONSENT_VERSION).toBe("appointment_sms_consent_v3");
    expect(APPOINTMENT_SMS_CONSENT_VERSION_V2).toBe("appointment_sms_consent_v2");
    expect(APPOINTMENT_SMS_CONSENT_VERSION_V1).toBe("appointment_sms_consent_v1");
    expect(APPOINTMENT_SMS_CONSENT_V1.label).toBe("Text me appointment confirmations and reminders.");
  });
});

describe("the waitlist notice beside the stored v2 question", () => {
  const n = WAITLIST_SMS_NOTICE_LINES.join(" ");
  it("names the studio as sender, frequency, rates, HELP/STOP, consent scope, the broader STOP scope and not-a-condition", () => {
    expect(n).toContain("Texts come from the studio you are joining, about this waitlist only");
    expect(n).not.toMatch(/from Hone|Hone on behalf/);
    // Sam's decision 5: any STOP stops waitlist texts at EVERY studio (stop-scope-behaviours.test.ts #4), so the notice says so.
    expect(n).toContain("A STOP sent to any studio that uses Hone also stops waitlist texts from every studio that uses Hone.");
    expect(n).toContain("one text when you join and one for each invitation to book");
    expect(n).toContain("Msg & data rates may apply");
    expect(n).toContain("Reply HELP for help, STOP to opt out");
    expect(n).toContain("Your Yes covers this studio's waitlist only.");
    expect(n).toContain("Consent isn't a condition of joining");
  });
  it("the form renders the shared fieldset and the stored version stays v2", () => {
    const form = read("app/book/[slug]/NewClientWaitlistForm.tsx");
    expect(form).toContain("<WaitlistSmsConsentFieldset");
    expect(form).toMatch(/useState<\s*typeof SMS_CONSENT_ANSWER_YES \| typeof SMS_CONSENT_ANSWER_NO \| null\s*>\(null\)/);
    expect(read("lib/waitlist/prospect-sms-consent.ts")).toContain('SMS_JOIN_CONSENT_TEXT_VERSION = "waitlist_sms_operational_v2"');
  });
});

describe("auto-replies", () => {
  const oneSegment = (t: string) => {
    const u = gsm7Units(t);
    expect(u, t).not.toBeNull();
    expect(u as number, t).toBeLessThanOrEqual(GSM7_SEGMENT_UNITS);
  };
  it("the unknown-sender HELP reply is GSM-7 and one segment, and names no studio", () => {
    oneSegment(APPOINTMENT_SMS_HELP_REPLY);
    expect(APPOINTMENT_SMS_HELP_REPLY).toBe(
      "Appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: support@hone.care (Hone, booking software)",
    );
  });
  it("a studio's HELP reply names the studio and its published contact, in one segment", () => {
    const r = appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "hello@glow.example" });
    expect(r).toBe("Glow Studio appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: hello@glow.example");
    oneSegment(r);
    expect(appointmentSmsProgramName("Glow Studio")).toBe("Glow Studio appointment texts");
  });
  it("with no published contact, a studio's HELP reply points to Hone support and says what Hone is", () => {
    const r = appointmentSmsHelpReply({ studioName: "Glow Studio", contact: null });
    expect(r).toBe(
      `Glow Studio appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL} (Hone, booking software)`,
    );
    oneSegment(r);
  });
  it("stays one GSM-7 segment for every name and contact: a long contact falls back to Hone support, a long or non-GSM name to no name", () => {
    const longMail = `${"a".repeat(60)}@${"b".repeat(30)}.example`;
    expect(appointmentSmsHelpReply({ studioName: "Glow Studio", contact: longMail })).toContain("Help: support@hone.care (Hone, booking software)");
    // the longest display name the column allows (30) still fits with the Hone fallback, so the studio is still named
    expect(appointmentSmsHelpReply({ studioName: "x".repeat(30), contact: longMail })).toContain("x".repeat(30));
    expect(appointmentSmsHelpReply({ studioName: "x".repeat(30), contact: longMail })).not.toContain(longMail);
    expect(appointmentSmsHelpReply({ studioName: "Zoë’s Café Électrolyse", contact: null })).toBe(APPOINTMENT_SMS_HELP_REPLY);
    for (const studioName of ["", "A", "x".repeat(30), "x".repeat(80), "Zoë’s Café"]) {
      for (const contact of [null, "a@b.co", longMail, "bad address", "+16045550100", "+447700900123", "+123456789012345"]) oneSegment(appointmentSmsHelpReply({ studioName, contact }));
    }
    expect(appointmentSmsHelpReply({ studioName: "Glow", contact: "bad address" }), "an unusable contact is never printed").not.toContain("bad address");
  });
  it("a CONFIRMED E.164 phone contact is printed, formatted for reading (North American numbers grouped, others as confirmed)", () => {
    expect(appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "+16045550100" })).toBe(
      "Glow Studio appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: +1 604-555-0100",
    );
    expect(appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "+447700900123" })).toBe(
      "Glow Studio appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: +447700900123",
    );
    oneSegment(appointmentSmsHelpReply({ studioName: "x".repeat(30), contact: "+123456789012345" }));
    expect(appointmentSmsHelpReply({ studioName: "x".repeat(30), contact: "+123456789012345" })).toContain("Help: +123456789012345");
  });
  it("a malformed phone value is never printed: Hone support instead", () => {
    for (const bad of ["604-555-0100", "+1 604 555 0100", "+0123456789", "+1604", "+1234567890123456", "16045550100", "+1604555010x"]) {
      const r = appointmentSmsHelpReply({ studioName: "Glow Studio", contact: bad });
      expect(r, bad).toContain(`Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL} (Hone, booking software)`);
      expect(r, bad).not.toContain(bad);
    }
  });
  it("a phone contact that would overflow the one segment falls back, never truncated", () => {
    const longName = "x".repeat(100);
    const r = appointmentSmsHelpReply({ studioName: longName, contact: "+16045550100" });
    oneSegment(r);
    expect(r).not.toContain("604-555-0100");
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

describe("one source: the form, the route and the evidence page use it", () => {
  it("the booking form renders the shared consent component with the server studio name", () => {
    const form = read("app/book/[slug]/PublicBookForm.tsx");
    expect(form).toContain("<AppointmentSmsConsent");
    expect(form).toContain("studioName={studioName}");
    expect(form).not.toContain("Text me appointment confirmations and reminders.");
    expect(form).toContain("const [smsConsent, setSmsConsent] = useState(false);");
    const usage = form.slice(form.indexOf("<AppointmentSmsConsent"), form.indexOf("/>", form.indexOf("<AppointmentSmsConsent")));
    expect(usage).not.toMatch(/required|defaultChecked|checked=\{true\}/);
  });
  it("the route sends the studio's HELP reply (resolved from the number texted) and the shared STOP replies", () => {
    const route = read("app/api/twilio/inbound-sms/route.ts");
    expect(route).toContain("appointmentSmsHelpReply(");
    expect(route).toContain("resolveHelpReplyStudio(");
    // A STOP keyword gets no Hone reply (the carrier / Twilio confirms it); only a free-text opt-out, which Twilio does not act on, gets
    // Hone's one-line confirmation (Sam / Willow, 4 Dec 2026).
    expect(route).not.toMatch(/APPOINTMENT_SMS_STOP_REPLY/);
    expect(route).toContain("const freeText = !isOptOutKeyword(body);");
    expect(route).toContain('messageTwiml(choice === "start_can_lift" ? FREE_TEXT_STOP_REPLY : FREE_TEXT_STOP_EMAIL_REPLY)');
  });
  it("the page builds its samples with the real template functions and renders the real component", () => {
    const page = read("app/sms-consent/page.tsx");
    for (const f of ["buildBookingConfirmationSms", "build24hReminderSms", "build2hReminderSms", "AppointmentSmsConsent"]) {
      expect(page).toContain(f);
    }
    expect(page).toContain("waitlist texts");
    expect(page).not.toMatch(/\+?1?\d{3}[-. ]?\d{3}[-. ]?\d{4}/);
  });
  it("the page is public (exact middleware match) and the policies carry the anchored SMS section", () => {
    for (const r of ["/sms-consent", "/sms-terms"]) expect(read("lib/supabase/middleware.ts")).toContain(`pathname === "${r}"`);
    for (const p of ["app/privacy/page.tsx", "app/terms/page.tsx"]) {
      const s = read(p);
      expect(s).toContain('id="appointment-text-messages"');
      expect(s).toMatch(/Reply HELP|reply <strong>HELP/);
      expect(s).toMatch(/waitlist/i);
    }
  });
});

describe("public wording stays true (STOP scope, who is texted, who operates Hone)", () => {
  const files = ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/privacy/page.tsx", "app/terms/page.tsx"];
  const flat = (p: string) => read(p).replace(/&rsquo;/g, "'").replace(/\s+/g, " ").replace(/\{" "\}/g, " ");
  // HON-93: the scope sentence is Privacy's reviewed 4c wording, printed from one constant (tests/lib/sms/public-sms-reply-copy.test.ts).
  it("STOP's scope is the one sentence on every page: appointment texts never claimed to stop at every studio", () => {
    for (const f of ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/terms/page.tsx", "app/privacy/page.tsx"]) {
      const t = read(f);
      expect(t, f).not.toMatch(/(?:stops?|applies to)[^.]{0,40}appointment texts from every studio/i);
      expect(t, f).not.toMatch(/honou?red across all studios/i);
    }
    for (const f of files) expect(read(f), f).toMatch(/PUBLIC_SMS_STOP_SCOPE|PUBLIC_SMS_STOP_SUMMARY|PUBLIC_SMS_OPT_OUT_LINES/);
  });
  it("waitlist texts are described as sent to people who agreed, by the form or recorded by the studio", () => {
    expect(WAITLIST_SMS_AUDIENCE).toContain("either by answering Yes on the studio's waitlist form, or by telling the studio they agree");
    for (const f of ["app/privacy/page.tsx", "app/terms/page.tsx"]) {
      expect(flat(f), f).toContain("only to people who agreed");
      expect(flat(f), f).toMatch(/telling the studio they agree/);
    }
    for (const f of ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx"]) expect(read(f), f).toContain("WAITLIST_SMS_AUDIENCE");
  });
  it("appointment texts are not described as 'people who ticked the box'", () => {
    expect(APPOINTMENT_SMS_AUDIENCE).toContain("including ones the studio books for them");
    for (const f of files) expect(read(f), f).not.toMatch(/people who ticked/i);
  });
  it("the operator is the corporation: the previous individual-operator wording is gone, and no file number is labelled as an EIN", () => {
    for (const f of [...files, "lib/sms/appointment-sms-copy.ts"]) {
      const t = read(f);
      expect(t, f).not.toMatch(/pending\s+incorporation|an individual/i);
      expect(t, f).not.toMatch(/\bEIN\b/);
    }
    for (const f of ["app/privacy/page.tsx", "app/terms/page.tsx"]) expect(read(f), f).toContain("Hone Care, Inc.");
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
      // Everything from the spread's opening to the preview object's end must carry no handler.
      expect(src.slice(start, src.indexOf("}", dc)), f).not.toMatch(/onChange/);
    });
  }
});

describe("the evidence page's screenshots", () => {
  it("every screenshot the page references exists under public/ as a real PNG, with the right dimensions", () => {
    const page = read("app/sms-consent/page.tsx");
    const files = [...page.matchAll(/file: "([^"]+\.png)"[^}]*?width: (\d+), height: (\d+)/g)];
    expect(files.length).toBe(5);
    for (const [, file, w, h] of files) {
      const bytes = readFileSync(join(process.cwd(), "public/sms-consent", file));
      expect(bytes.subarray(1, 4).toString("latin1"), file).toBe("PNG");
      expect(bytes.readUInt32BE(16), file).toBe(Number(w));
      expect(bytes.readUInt32BE(20), file).toBe(Number(h));
    }
  });
  it("the middleware matcher lets .png through without a login", () => {
    expect(read("middleware.ts")).toMatch(/\.\*\\\\\.\(\?:svg\|png/);
  });
});

describe("preview renders carry no function-valued prop on any host element (the server-render rule)", () => {
  type El = { type: unknown; props?: Record<string, unknown> } | string | number | null | undefined | boolean | El[];
  function offenders(node: El, out: string[] = []): string[] {
    if (Array.isArray(node)) { node.forEach((n) => offenders(n, out)); return out; }
    if (!node || typeof node !== "object") return out;
    const { type, props = {} } = node as { type: unknown; props?: Record<string, unknown> };
    if (typeof type === "function") {
      // A component element: expand it so its host output is checked too.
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
