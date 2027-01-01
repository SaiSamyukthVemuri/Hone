import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { studioSmsDisplayName } from "@/lib/sms/studio-display-name";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import { StudioDetailsFields } from "@/app/(app)/settings/integrations/text-messaging/SetupFormFields";
import { studioLinkStopLine } from "@/lib/sms/appointment-sms-copy";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const header = (studio: { name?: string | null }, purpose: "appointment" | "intake" | "invitation") =>
  text(renderToString(createElement(StudioLinkHeader, { studioName: studioSmsDisplayName(studio), purpose })));
describe("the studio name a client sees", () => {
  it("is the studio's name, else a neutral fallback", () => {
    expect(studioSmsDisplayName({ name: "Northside Electrolysis" })).toBe("Northside Electrolysis");
    expect(studioSmsDisplayName({ name: "  Northside  " })).toBe("Northside");
    expect(studioSmsDisplayName({ name: "" })).toBe("your studio");
    expect(studioSmsDisplayName(null)).toBe("your studio");
  });
  it("no code selects a studios.sms_display_name column (it does not exist); the confirmed name is read only from studio_sms_identities", () => {
    const hits = execSync("git grep -l -e sms_display_name -- 'lib/**' 'app/**' 'components/**' || true", { encoding: "utf8" }).trim().split("\n").filter(Boolean).sort();
    expect(hits, "only the 0429 writer and the reader name sms_display_name").toEqual(["lib/sms/owner-consent.ts", "lib/sms/sms-identity.ts"]);
    expect(readFileSync("lib/sms/sms-identity.ts", "utf8")).toMatch(/\.from\("studio_sms_identities"\)\s*\.select\("sms_display_name, sms_help_contact"\)/);
    const mod = readFileSync("lib/sms/studio-display-name.ts", "utf8");
    expect(mod).not.toMatch(/\.from\(|\.select\(|\.rpc\(/);
    expect(mod).toContain('import { readStudioSmsIdentity } from "./sms-identity";');
  });
});
describe("the header on a page a text links to", () => {
  it("names the studio as a heading, says what the page is, and how to stop texts", () => {
    const t = header({ name: "Northside Electro" }, "appointment");
    expect(t.startsWith("Northside Electro")).toBe(true);
    expect(t).toContain("Your appointment with Northside Electro");
    expect(t).toContain(studioLinkStopLine("Northside Electro"));
    expect(studioLinkStopLine("Northside Electro")).toBe(
      "To stop texts from Northside Electro, reply STOP to any text from Northside Electro.",
    );
    expect(t).not.toContain("Northside Electrolysis");
    expect(header({ name: "Northside Electrolysis" }, "intake")).toContain("Your intake form for Northside Electrolysis");
    expect(header({ name: "Northside Electrolysis" }, "invitation")).toContain("Your waitlist invitation from Northside Electrolysis");
  });
  it("the studio is the heading, and Hone is never named as the sender", () => {
    const html = renderToString(createElement(StudioLinkHeader, { studioName: "Northside Electro", purpose: "appointment" }));
    expect(html).toMatch(/<h2[^>]*>Northside Electro<\/h2>/);
    expect(text(html).replace(studioLinkStopLine("Northside Electro"), "")).not.toMatch(/\bHone\b/);
    expect(text(html)).not.toMatch(/from Hone|by Hone|Hone sends/);
  });
});
describe("the pages take the name from studioTextingName", () => {
  // What each page shows with a name and without one: tests/app/older-account-pages.test.ts.
  it.each([
    ["app/manage/[token]/actions.ts", "const textingName = await studioTextingName(admin, studio);"],
    ["lib/intake/load-for-token.ts", "textingName: await studioTextingName(admin, { id: headerRow.studio_id, name: studio?.name ?? null }),"],
    ["app/invitation/[token]/actions.ts", "textingName: await studioTextingName(admin, { id: studioId, name: studio.name as string }),"],
  ])("%s", (path, line) => {
    expect(readFileSync(path, "utf8")).toContain(line);
  });
});
describe("one name everywhere: the texts, the opt-in box and the stored wording use the display name", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("shows the managed confirmation and HELP instructions in the dedicated number setup preview", () => {
    const preview = text(renderToString(createElement(StudioDetailsFields, {
      details: { name: "  Maple Studio  ", contact: "help@example.test" },
      errors: {}, clear: () => undefined, onChange: () => undefined,
    })));
    expect(preview).toContain("Maple Studio: confirmed for ");
    expect(preview).toContain("Reply STOP to opt out or HELP for help.");
    expect(preview).not.toContain("Do not reply here");
  });

  it("every text body is built with nameInText, never the raw studio name", () => {
    const send = read("lib/sms/send-appointment.ts");
    expect(send).toContain("buildBookingConfirmationSms({\n        studioName: smsStudioName,");
    expect(send).toContain("studioName: textName,");
    expect(send.match(/args\.buildBody\(.*\)/g)).toEqual([
      "args.buildBody(gate.normalizedPhone, textName, appointmentReplyPolicy(sender))",
    ]);
    expect(send).toContain("replyPolicy: appointmentReplyPolicy(sender),");
    expect(read("lib/waitlist/delivery/sms.ts")).toContain("studioName: textName,");
    expect(read("lib/waitlist/delivery/join-ack-sms.ts")).toContain("buildWaitlistJoinAckSms({ studioName: textName })");
    for (const f of ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      const names = read(f).match(/const textName = .*/g) ?? [];
      expect(names.length, f).toBeGreaterThan(0);
      for (const line of names) expect(line, f).toContain("await nameInText(args.admin, sender.account, args.studio)");
    }
    for (const f of ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      expect(read(f), f).not.toMatch(/studioName: (input|args)\.studio\.name/);
    }
  });
  it("the booking page passes the display name to the box, and the action stores the wording with the same name", () => {
    expect(read("app/book/[slug]/page.tsx")).toContain("smsWordingShown(admin, studio.id, resolveStudioSmsName(admin, studio))");
    expect(read("app/book/[slug]/page.tsx")).toContain("smsConsentText={smsWording.offered ? smsWording.consent : null}");
    const action = read("app/book/[slug]/actions.ts");
    expect(action).toContain("smsConsentTextSeen(formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await resolveStudioSmsName(admin, studio))");
    expect(action).toContain("wordingText: smsConsentWording(smsTextSeen),");
  });
});
describe("resolveStudioSmsName (#2012: the owner-confirmed name from studio_sms_identities)", () => {
  type Answer = { data: unknown; error: unknown } | "throw";
  const db = (answer: Answer) => {
    const reads: string[] = [];
    const chain = {
      select: () => chain,
      eq: (_c: string, v: string) => { reads.push(v); return chain; },
      maybeSingle: async () => { if (answer === "throw") throw new Error("down"); return answer; },
    };
    return { reads, client: { from: (t: string) => { reads.push(t); return chain; }, rpc: () => { throw new Error("no rpc"); } } };
  };
  it("is the confirmed texting name when the owner confirmed one, read for THAT studio", async () => {
    const { resolveStudioSmsName } = await import("@/lib/sms/studio-display-name");
    const d = db({ data: { sms_display_name: "  Maple Electro  ", sms_help_contact: "help@maple.example" }, error: null });
    expect(await resolveStudioSmsName(d.client, { id: "s1", name: "Maple Electrolysis and Laser Studio" })).toBe("Maple Electro");
    expect(d.reads).toEqual(["studio_sms_identities", "s1"]);
  });
  it("falls back to the studio's name, then to the neutral words, when none is confirmed or the read fails; never throws", async () => {
    const { resolveStudioSmsName } = await import("@/lib/sms/studio-display-name");
    expect(await resolveStudioSmsName(db({ data: null, error: null }).client, { id: "s", name: "Long Studio Name" })).toBe("Long Studio Name");
    expect(await resolveStudioSmsName(db({ data: null, error: { message: "x" } }).client, { id: "s", name: "Long Studio Name" })).toBe("Long Studio Name");
    expect(await resolveStudioSmsName(db("throw").client, { id: "s", name: "Long Studio Name" })).toBe("Long Studio Name");
    expect(await resolveStudioSmsName(db({ data: null, error: null }).client, { id: "s", name: null })).toBe("your studio");
    expect(await resolveStudioSmsName(null, { id: "s", name: "Long Studio Name" })).toBe("Long Studio Name");
  });
});
