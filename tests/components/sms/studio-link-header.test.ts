import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { studioSmsDisplayName } from "@/lib/sms/studio-display-name";
import { StudioLinkHeader } from "@/components/sms/StudioLinkHeader";
import { studioLinkStopLine } from "@/lib/sms/appointment-sms-copy";

// HON-93 (Sam, 6 Dec; Privacy addendum B.2): a studio's texts carry Hone-hosted links (/manage, /intake, /invitation). Each page a text
// opens shows, above the fold, the studio's name as the SAME string the texts and the opt-in use, what the page is, and how to stop texts.
// On #1997 that string is studios.name: the owner-confirmed display name lives in #2012's studio_sms_identities, which repoints
// resolveStudioSmsName. Nothing reads a studios.sms_display_name column (it does not exist). A token that does not resolve shows no studio at all.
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
  it("no code selects a studios.sms_display_name column (it does not exist; the identity table arrives with #2012)", () => {
    const hits = execSync("git grep -n -e sms_display_name -- 'lib/**' 'app/**' 'components/**' || true", { encoding: "utf8" }).trim();
    expect(hits, "no product code names sms_display_name").toBe("");
    const mod = readFileSync("lib/sms/studio-display-name.ts", "utf8");
    expect(mod).not.toMatch(/\.from\(|\.select\(|\.rpc\(/);
    expect(mod).not.toContain("readStudioSmsDisplayName");
  });
});

describe("the header on a page a text links to", () => {
  it("names the studio as a heading, says what the page is, and how to stop texts", () => {
    const t = header({ name: "Northside Electro" }, "appointment");
    expect(t.startsWith("Northside Electro")).toBe(true);
    expect(t).toContain("Your appointment with Northside Electro");
    expect(t).toContain(studioLinkStopLine("Northside Electro"));
    // the exact enforced scope (stop-scope-behaviours.test.ts 1, 2 and 4): the studio's texts, and waitlist texts at every studio
    expect(studioLinkStopLine("Northside Electro")).toBe(
      "To stop texts from Northside Electro, reply STOP to any text from Northside Electro. A STOP also stops waitlist texts from every studio that uses Hone.",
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

describe("each page renders it only where the token resolved to a studio", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("/manage: in the manageable and the studio-managed states, from the summary's display name; never in the generic unavailable state", () => {
    const src = read("app/manage/[token]/page.tsx");
    expect((src.match(/<StudioLinkHeader studioName=\{result\.summary\.studioDisplayName\} purpose="appointment" \/>/g) ?? []).length).toBe(1);
    expect(src).toMatch(/<StudioLinkHeader studioName=\{result\.studioDisplayName\} purpose="appointment" \/>/);
    const generic = src.slice(src.indexOf("Generic collapsed surface"));
    expect(generic).not.toContain("StudioLinkHeader");
    const action = read("app/manage/[token]/actions.ts");
    expect(action).toContain(
      "const studioDisplayName = studio ? await resolveStudioSmsName(admin, { id: studio.id, name: studio.name }) : studioSmsDisplayName(null);",
    );
    expect((action.match(/^\s+studioDisplayName,$/gm) ?? []).length).toBe(2);
  });
  it("/intake: only when the intake loaded", () => {
    const src = read("app/intake/[token]/page.tsx");
    expect(src).toMatch(/\{result\.ok && <StudioLinkHeader studioName=\{result\.studioDisplayName\} purpose="intake" \/>\}/);
    expect(src).toContain("studioDisplayName: await resolveStudioSmsName(admin, { id: headerRow.studio_id, name: studio?.name ?? null }),");
  });
  it("/invitation: only when the offer carries the studio's display name (never the rate-limit placeholder)", () => {
    const src = read("app/invitation/[token]/page.tsx");
    expect(src).toMatch(/studioDisplayNameOf\(initial\)/);
    expect(read("app/invitation/[token]/actions.ts")).toMatch(/studioDisplayName: studioSmsDisplayName\(studio\)/);
  });
});

describe("one name everywhere: the texts, the opt-in box and the stored wording use the display name", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("every text body is built with resolveStudioSmsName, never the raw studio name", () => {
    const send = read("lib/sms/send-appointment.ts");
    expect(send).toContain("buildBookingConfirmationSms({\n        studioName: smsStudioName,");
    expect(send).toContain("studioName: await resolveStudioSmsName(args.admin, args.studio),");
    expect(send).toContain("args.buildBody(gate.normalizedPhone, await resolveStudioSmsName(args.admin, args.studio))");
    expect(read("lib/waitlist/delivery/sms.ts")).toContain("studioName: await resolveStudioSmsName(args.admin, args.studio)");
    expect(read("lib/waitlist/delivery/join-ack-sms.ts")).toContain("buildWaitlistJoinAckSms({ studioName: await resolveStudioSmsName(args.admin, args.studio) })");
    for (const f of ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      expect(read(f), f).not.toMatch(/studioName: (input|args)\.studio\.name/);
    }
  });
  it("the booking page passes the display name to the box, and the action stores the wording with the same name", () => {
    expect(read("app/book/[slug]/page.tsx")).toContain("smsStudioName={studioSmsDisplayName(studio)}");
    expect(read("app/book/[slug]/PublicBookForm.tsx")).toContain("studioName={smsStudioName ?? studioName}");
    expect(read("app/book/[slug]/actions.ts")).toContain("wordingText: appointmentSmsConsentWording(studioSmsDisplayName(studio)),");
  });
});

describe("resolveStudioSmsName (the seam #2012 repoints to studio_sms_identities)", () => {
  it("is the studio's name and makes NO database read", async () => {
    const { resolveStudioSmsName } = await import("@/lib/sms/studio-display-name");
    const db = { from: () => { throw new Error("no read on #1997"); }, rpc: () => { throw new Error("no read on #1997"); } };
    expect(await resolveStudioSmsName(db, { id: "s", name: "Long Studio Name" })).toBe("Long Studio Name");
    expect(await resolveStudioSmsName(db, { id: "s", name: null })).toBe("your studio");
  });
});
