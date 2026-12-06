import { describe, expect, it } from "vitest";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { appointmentSmsHelpReply, APPOINTMENT_SMS_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";

// HON-93: a HELP to a studio's number names that studio and its published contact; anything uncertain names no studio.
const NUMBER = "+16045550100";
function fakeDb(opts: { senders: unknown[] | null; studio?: Record<string, unknown> | null; senderError?: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    from(table: string) {
      calls.push(table);
      return {
        select(cols: string) {
          calls.push(`${table}.select(${cols})`);
          const filters: Record<string, string> = {};
          const chain = {
            eq(col: string, v: string) {
              filters[col] = v;
              return chain;
            },
            limit: async () => {
              if (opts.senderError) return { data: null, error: { code: "XX000" } };
              const ok = filters.phone_number === NUMBER && filters.status === "active";
              return { data: ok ? opts.senders : [], error: null };
            },
            maybeSingle: async () => ({ data: opts.studio ?? null, error: null }),
          };
          return chain;
        },
      };
    },
  };
}

describe("which studio a HELP reply names", () => {
  it("the one live sender for the number texted: its display name and its published postcare contact", async () => {
    const db = fakeDb({ senders: [{ studio_id: "s1" }], studio: { name: "Glow Studio Electrolysis", sms_display_name: "Glow Studio", postcare_contact_email: "hello@glow.example", owner_email: "owner@glow.example" } });
    const r = await resolveHelpReplyStudio(db, NUMBER);
    expect(r).toEqual({ studioName: "Glow Studio", contactEmail: "hello@glow.example" });
    expect(appointmentSmsHelpReply(r!)).toContain("Glow Studio appointment texts");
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
