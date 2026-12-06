import { describe, expect, it } from "vitest";
import { helpReplyStudioFrom, resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { appointmentSmsHelpReply } from "@/lib/sms/appointment-sms-copy";

// HON-93: a HELP to a studio's number names that studio; anything uncertain names no studio. The studio comes from 0426's service_role-only
// definer sms_help_studio_for_number (0191 revoked studio_sms_senders from service_role, so a direct read always failed). The contact is
// Hone support until the owner confirms a texting contact (Sam, option A): #2012's identity plugs into helpReplyStudioFrom.
const NUMBER = "+16045550100";
type Row = { studio_name: string | null; display_name: string | null; help_contact: string | null };
function fakeDb(opts: { rows: Row[] | null; error?: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push(`rpc:${fn}`);
      if (opts.error) return { data: null, error: { code: "XX000" } };
      return { data: args.p_phone_number === NUMBER ? (opts.rows ?? []) : [], error: null };
    },
    from(table: string) {
      calls.push(table);
      throw new Error(`HELP must read no table directly (${table})`);
    },
  };
}
const row = (over: Partial<Row> = {}): Row => ({ studio_name: "Glow Studio Electrolysis", display_name: null, help_contact: null, ...over });
const HONE_ONLY = "Help: support@hone.care (Hone, booking software)";

describe("which studio a HELP reply names", () => {
  it("the studio for the number texted, through the definer only, with Hone support while no texting contact is confirmed", async () => {
    const db = fakeDb({ rows: [row()] });
    const r = await resolveHelpReplyStudio(db, NUMBER);
    expect(r).toEqual({ studioName: "Glow Studio Electrolysis", contactEmail: null });
    expect(appointmentSmsHelpReply(r!)).toContain(HONE_ONLY);
    expect(db.calls).toEqual(["rpc:sms_help_studio_for_number"]);
  });
  it("THE SEAM: a confirmed identity supplies the display name and the contact (#2012's readStudioSmsIdentity plugs in here)", async () => {
    expect(helpReplyStudioFrom("Glow Studio Electrolysis", { displayName: "Glow Studio", helpContact: "texts@glow.example" })).toEqual({
      studioName: "Glow Studio",
      contactEmail: "texts@glow.example",
    });
    // and the definer's own columns flow through the same seam once #2012 redefines its body
    const r = await resolveHelpReplyStudio(fakeDb({ rows: [row({ display_name: "Glow Studio", help_contact: "texts@glow.example" })] }), NUMBER);
    expect(appointmentSmsHelpReply(r!)).toContain("Help: texts@glow.example");
  });
  it("no identity, or one without a contact or with a malformed one: the studio's name and Hone support", () => {
    expect(helpReplyStudioFrom("Glow Studio", null)).toEqual({ studioName: "Glow Studio", contactEmail: null });
    expect(helpReplyStudioFrom("Glow Studio", undefined)).toEqual({ studioName: "Glow Studio", contactEmail: null });
    expect(helpReplyStudioFrom("Glow Studio", { displayName: null, helpContact: null })).toEqual({ studioName: "Glow Studio", contactEmail: null });
    expect(helpReplyStudioFrom("Glow Studio", { displayName: "", helpContact: "not an address" })).toEqual({ studioName: "Glow Studio", contactEmail: null });
  });
  it("no studio, an ambiguous answer, a read error or an unusable number: no studio is named", async () => {
    expect(await resolveHelpReplyStudio(fakeDb({ rows: [] }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ rows: [row(), row()] }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ rows: null, error: true }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ rows: [row({ studio_name: " " })] }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ rows: [row()] }), "not-a-number")).toBeNull();
  });
  it("the route builds the reply from the number texted and falls back to the reply naming no studio", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("app/api/twilio/inbound-sms/route.ts", "utf8");
    const help = route.slice(route.indexOf("if (isHelpKeyword(body))"), route.indexOf("if (isStartKeyword(body))"));
    expect(help).toContain("studio = await resolveHelpReplyStudio(createAdminClient(), to);");
  });
});
