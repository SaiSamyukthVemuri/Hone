import { describe, expect, it } from "vitest";
import { confirmedSmsHelpContact, resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { appointmentSmsHelpReply, APPOINTMENT_SMS_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";

// HON-93: a HELP to a studio's number names that studio and its published contact; anything uncertain names no studio.
const NUMBER = "+16045550100";
function fakeDb(opts: { senders: unknown[] | null; studio?: Record<string, unknown> | null; senderError?: boolean }) {
  // The studio for a number comes from 0426's service_role-only definer (studio_for_sms_sender_number): 0191 revoked the table from
  // service_role, so a direct read of studio_sms_senders would always fail and every HELP would name no studio.
  const calls: string[] = [];
  return {
    calls,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push(`rpc:${fn}`);
      if (opts.senderError) return { data: null, error: { code: "XX000" } };
      const rows = args.p_phone_number === NUMBER ? (opts.senders ?? []) : [];
      return { data: rows.length === 1 ? (rows[0] as { studio_id: string }).studio_id : null, error: null };
    },
    from(table: string) {
      calls.push(table);
      if (table === "studio_sms_senders") throw new Error("permission denied for table studio_sms_senders (0191)");
      return {
        select(cols: string) {
          calls.push(`${table}.select(${cols})`);
          const chain = {
            eq: () => chain,
            maybeSingle: async () => ({ data: opts.studio ?? null, error: null }),
          };
          return chain;
        },
      };
    },
  };
}

describe("which studio a HELP reply names", () => {
  it("the one active sender for the number texted: its display name, and Hone support while no texting contact is confirmed", async () => {
    // Sam's option A (6 Dec 2026): the post-care address is never a HELP contact, even when set.
    const db = fakeDb({ senders: [{ studio_id: "s1" }], studio: { name: "Glow Studio Electrolysis", sms_display_name: "Glow Studio", postcare_contact_email: "hello@glow.example", owner_email: "owner@glow.example" } });
    const r = await resolveHelpReplyStudio(db, NUMBER);
    expect(r).toEqual({ studioName: "Glow Studio", contactEmail: null });
    expect(appointmentSmsHelpReply(r!)).toBe("Glow Studio appointment texts. Msg & data rates may apply. Reply STOP to opt out. Help: support@hone.care (Hone, booking software)");
    expect(db.calls).toContain("rpc:studio_for_sms_sender_number");
    expect(db.calls).not.toContain("studio_sms_senders");
    expect(appointmentSmsHelpReply(r!)).toContain("Glow Studio appointment texts");
  });
  it("an owner-CONFIRMED texting contact is used (the seam studio-senders' field plugs into)", async () => {
    const db = fakeDb({ senders: [{ studio_id: "s1" }], studio: { name: "Glow Studio", sms_help_contact_email: "texts@glow.example", sms_help_contact_confirmed_at: "2026-12-06T10:00:00Z" } });
    const r = await resolveHelpReplyStudio(db, NUMBER);
    expect(r).toEqual({ studioName: "Glow Studio", contactEmail: "texts@glow.example" });
    expect(appointmentSmsHelpReply(r!)).toContain("Help: texts@glow.example");
  });
  it("an unconfirmed, absent or malformed texting contact falls back to Hone support; post-care and owner addresses never count", () => {
    expect(confirmedSmsHelpContact({ sms_help_contact_email: "texts@glow.example" })).toBeNull();
    expect(confirmedSmsHelpContact({ sms_help_contact_email: "texts@glow.example", sms_help_contact_confirmed_at: null })).toBeNull();
    expect(confirmedSmsHelpContact({ sms_help_contact_email: "not an address", sms_help_contact_confirmed_at: "2026-12-06T10:00:00Z" })).toBeNull();
    expect(confirmedSmsHelpContact({ postcare_contact_email: "hello@glow.example", owner_email: "owner@glow.example" })).toBeNull();
    expect(confirmedSmsHelpContact(null)).toBeNull();
  });
  it("never uses the owner's account address as the published contact", async () => {
    const db = fakeDb({ senders: [{ studio_id: "s1" }], studio: { name: "Glow Studio", postcare_contact_email: null, owner_email: "owner@glow.example" } });
    const r = await resolveHelpReplyStudio(db, NUMBER);
    expect(r).toEqual({ studioName: "Glow Studio", contactEmail: null });
    expect(appointmentSmsHelpReply(r!)).not.toContain("owner@glow.example");
  });
  it("no sender, two senders, a read error or an unusable number: no studio is named", async () => {
    expect(await resolveHelpReplyStudio(fakeDb({ senders: [] }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ senders: [{ studio_id: "s1" }, { studio_id: "s2" }] }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ senders: null, senderError: true }), NUMBER)).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ senders: [{ studio_id: "s1" }], studio: { name: "X" } }), "not-a-number")).toBeNull();
    expect(await resolveHelpReplyStudio(fakeDb({ senders: [{ studio_id: "s1" }], studio: null }), NUMBER)).toBeNull();
  });
  it("the route builds the reply from the number texted and falls back to the reply naming no studio", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("app/api/twilio/inbound-sms/route.ts", "utf8");
    const help = route.slice(route.indexOf("if (isHelpKeyword(body))"), route.indexOf("if (isStartKeyword(body))"));
    expect(help).toContain("studio = await resolveHelpReplyStudio(createAdminClient(), to);");
    expect(help).toContain("appointmentSmsHelpReply(studio)");
    expect(help).toContain("APPOINTMENT_SMS_HELP_REPLY");
    expect(APPOINTMENT_SMS_HELP_REPLY).not.toMatch(/Glow/);
  });
});
