import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseHelpContact, parseSmsDisplayName, readStudioSmsIdentity } from "@/lib/sms/sms-identity";

// Sam, 6 Dec (option A): during sender setup the owner EXPLICITLY confirms the short name texts carry and a texting support contact.
// HELP answers with the contact only once confirmed; until then, Hone support. Never a silent default from another studio field.

describe("the support contact: an email or a phone number, nothing else", () => {
  it.each([
    ["  Help@Willow.Example ", "help@willow.example"],
    ["support+sms@studio.co.uk", "support+sms@studio.co.uk"],
    ["+1 (416) 555-0100", "+14165550100"],
    ["416-555-0100", "+14165550100"],
    ["+442071838750", "+442071838750"],
  ])("%s -> %s", (raw, value) => {
    expect(parseHelpContact(raw)).toEqual({ ok: true, value });
  });
  it.each(["", "   ", "help", "help@", "@x.com", "a@b", "a b@c.com", "call 416", "+1", "x".repeat(250) + "@a.com", "help@willow.example\n"])(
    "%j is refused",
    (raw) => {
      expect(parseHelpContact(raw)).toEqual({ ok: false });
    },
  );
});

describe("the display name: 1 to 30 characters, trimmed, printable", () => {
  it("trims and accepts", () => {
    expect(parseSmsDisplayName("  Willow Studio ")).toEqual({ ok: true, value: "Willow Studio" });
    expect(parseSmsDisplayName("x".repeat(30))).toEqual({ ok: true, value: "x".repeat(30) });
  });
  it.each(["", "   ", "x".repeat(31), "Willow\nStudio", "Willow\u0007"])("%j is refused", (raw) => {
    expect(parseSmsDisplayName(raw)).toEqual({ ok: false });
  });
});

describe("the reader the HELP reply uses", () => {
  const admin = (result: { data: unknown; error: unknown }) =>
    ({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve(result) }) }) }),
    }) as unknown as SupabaseClient;
  it("returns the confirmed values, or null when there are none or the read failed", async () => {
    expect(
      await readStudioSmsIdentity(admin({ data: { sms_display_name: "Willow", sms_help_contact: "help@willow.example" }, error: null }), "s1"),
    ).toEqual({ displayName: "Willow", helpContact: "help@willow.example" });
    expect(await readStudioSmsIdentity(admin({ data: null, error: null }), "s1")).toBeNull();
    expect(await readStudioSmsIdentity(admin({ data: null, error: { message: "x" } }), "s1")).toBeNull();
  });
});
