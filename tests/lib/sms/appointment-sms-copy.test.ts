import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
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
  appointmentSmsConsentWording,
  appointmentSmsConsentText,
  FREE_TEXT_STOP_EMAIL_REPLY,
  freeTextStopReply,
  PUBLIC_SMS_OPT_OUT_REPLY_LINES,
  PUBLIC_SMS_START_LINES,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
} from "@/lib/sms/appointment-sms-copy";
import { SMS_CONSENT_PURPOSES } from "@/lib/sms/consent-ledger";
import { GSM7_SEGMENT_UNITS, gsm7Units } from "@/lib/sms/gsm7";
import { isHelpKeyword, isStopKeyword } from "@/lib/sms/twilio";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
describe("the opt-in disclosure carries every required element", () => {
  it("is the owner's wording, with the server-resolved studio name as the sender and Hone only as the way", () => {
    expect(appointmentSmsConsentWording("Glow Studio")).toBe(
      "I agree to receive appointment confirmations, changes, reminders and requested waitlist notifications from Glow Studio through Hone.\n" +
        "Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.\n" +
        "Consent is optional and is not required to book.\n" +
        "Waitlist texts go only to people who also ask for them on the studio's waitlist.",
    );
    expect(appointmentSmsConsentLabel("  ")).toContain("from your studio through Hone.");
  });
  it("promises no marketing and names no treatment", () => {
    expect(appointmentSmsConsentWording("Glow Studio")).not.toMatch(/offer|promo|marketing|news|treatment|electrolysis|laser/i);
  });
  it("this tick stores the two appointment purposes and never one for the waitlist", () => {
    expect(SMS_CONSENT_PURPOSES).toEqual(["appointment_confirmations", "appointment_reminders"]);
  });
  it("has a new version (v4) and keeps the earlier versions named", () => {
    expect(APPOINTMENT_SMS_CONSENT_VERSION).toBe("appointment_sms_consent_v4");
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
    expect(n).toContain("A STOP stops texts from the number you send it to, waitlist texts included. Text START to that same number to request texts again. Other STOPs may still apply.");
    expect(n).toContain("one text when you join and one for each invitation to book");
    expect(n).toContain("Msg & data rates may apply");
    expect(n).toContain("Reply HELP for help, STOP to opt out");
    expect(n).toContain("Your Yes covers this studio's waitlist only.");
    expect(n).toContain("Consent isn't a condition of joining");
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
  it("keeps French support to one segment and never shortens a contact", () => {
    for (const studioName of ["", "Atelier", "Salon d’Été", "x".repeat(90)]) {
      for (const contact of [null, "help@example.com", "not a contact", "+16045550100", "x".repeat(80) + "@example.test"]) {
        const reply = appointmentSmsHelpReply({ studioName, contact }, "fr");
        expect(reply).toContain("Aide : ");
        expect(reply).toContain("STOP pour vous désabonner.");
        expect(reply).not.toContain("not a contact");
        if (!studioName || !contact || contact.length > 40 || contact.includes(" ")) expect(reply).toContain("support@hone.care");
        oneSegment(reply);
      }
    }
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
    expect(route).not.toMatch(/APPOINTMENT_SMS_STOP_REPLY/);
    expect(route).toContain('const freeText = word === "plain_stop";');
    expect(route).toContain('choice === "start_can_lift" ? freeTextStopReply(formatSmsSenderNumber(normalizePhoneForSms(to) ?? "")) : FREE_TEXT_STOP_EMAIL_REPLY');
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
  it("STOP's scope is the one sentence on every page: appointment texts never claimed to stop at every studio", () => {
    for (const f of ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/terms/page.tsx", "app/privacy/page.tsx"]) {
      const t = read(f);
      expect(t, f).not.toMatch(/(?:stops?|applies to)[^.]{0,40}appointment texts from every studio/i);
      expect(t, f).not.toMatch(/honou?red across all studios/i);
    }
    for (const f of files.slice(0, 2)) expect(read(f), f).toMatch(/PUBLIC_SMS_STOP_SCOPE|PUBLIC_SMS_OPT_OUT_LINES/);
    for (const f of files.slice(2)) expect(flat(f).replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), f).toContain("The SMS Terms say which texts a STOP stops");
  });
  it("waitlist texts are described as sent only to people who agreed themselves, never on a studio-recorded consent", () => {
    expect(WAITLIST_SMS_AUDIENCE).toContain("only to people who agreed themselves, on the studio's waitlist form or, where a studio's waitlist emails offer it, on the page they link to");
    expect(WAITLIST_SMS_AUDIENCE).toContain("A consent a studio records on someone's behalf is not enough on its own");
    expect(flat("app/privacy/page.tsx")).toContain("only to people who agreed themselves, on the studio's waitlist form or, where a studio's waitlist emails offer it, on the page they link to");
    expect(flat("app/terms/page.tsx")).toContain("Waitlist texts are sent only to people who agreed to them.");
    for (const f of ["app/privacy/page.tsx", "app/terms/page.tsx"]) {
      expect(flat(f), f).not.toMatch(/telling the studio they agree/);
    }
    expect(flat("app/sms-consent/page.tsx")).toContain("Such a note is <strong>not</strong> a basis for texts");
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
      try { offenders((type as (p: unknown) => El)(props), out); } catch {}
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
    expect(offenders(AppointmentSmsConsent({ text: appointmentSmsConsentText("Example Studio"), checked: false, preview: true }) as El)).toEqual([]);
  });
  it("WaitlistSmsConsentFieldset preview=true", async () => {
    const { WaitlistSmsConsentFieldset } = await import("@/components/sms/WaitlistSmsConsentFieldset");
    expect(offenders(WaitlistSmsConsentFieldset({ questionId: "q", answer: null, preview: true }) as El)).toEqual([]);
  });
  it("the walker does see a handler (non-vacuity)", () => {
    expect(offenders({ type: "input", props: { onChange: () => {} } })).toEqual(["<input> onChange"]);
  });
});
describe("the public opt-in page describes the STOP and START replies this branch sends", () => {
  const page = readFileSync("app/sms-consent/page.tsx", "utf8");
  it("free-text opt-outs get the studio number's own reply, through the shared reply lines", () => {
    expect(page).toContain("...PUBLIC_SMS_OPT_OUT_REPLY_LINES");
    expect(PUBLIC_SMS_OPT_OUT_REPLY_LINES.join(" ")).toContain(freeTextStopReply("[studio number]"));
    expect(PUBLIC_SMS_OPT_OUT_REPLY_LINES.join(" ")).toContain(FREE_TEXT_STOP_EMAIL_REPLY);
    expect(page).not.toMatch(/Hone does not send its own\./);
  });
  it("START is documented once: only the number it was sent to, with both replies", () => {
    expect(page.match(/<H3 id="reply-start">/g)).toHaveLength(1);
    expect(page).toContain("...PUBLIC_SMS_START_LINES");
    const start = PUBLIC_SMS_START_LINES.join(" ");
    expect(start).toContain(START_RESUMED_REPLY);
    expect(start).toContain(START_STILL_BLOCKED_REPLY);
    expect(page).not.toMatch(/After STOP, no further texts are sent to that number\./);
  });
});
