import { beforeEach, describe, expect, it, vi } from "vitest";

// ===========================================================================
// HELP / INFO auto-reply on the inbound SMS route (appointment-SMS opt-in)
// ===========================================================================
//
// The booking checkbox says "Reply HELP for help, STOP to opt out", so the route
// must answer HELP. The reply is a TwiML <Message> to the person who wrote in:
// it sends nothing proactive, it is sent from the same number STOP is answered
// from, and it must touch NO client data: no client lookup, no consent write, no
// opt-out, no audit. HON-93: its only read is the studio configuration behind the
// number texted (tests/lib/sms/help-reply-studio.test.ts), so it can name that
// studio; with no database it still answers, naming no studio. START / UNSTOP lift a STOP in the keyword ledger (0410) and are
// tested in twilio-inbound-stop-start.test.ts; YES is not honoured (open ruling).
//
// WHAT IS REAL: the keyword matcher and the reply text. WHAT IS SUBSTITUTED: the
// signature validator and the admin client, which throws if it is ever created,
// so "no database access" is proven by the route not creating it at all.

const h: { validSignature: boolean; adminCreated: number; studio: { senders: unknown[]; row: Record<string, unknown> } | null; tables: string[]; writes: number } = {
  validSignature: true,
  adminCreated: 0,
  studio: null,
  tables: [],
  writes: 0,
};

vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature };
});

// With `h.studio` unset the admin client throws if created (no database). With it set, a read-only fake that records every table read
// and counts any write attempt.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminCreated += 1;
    if (!h.studio) throw new Error("no database in this test");
    const studio = h.studio;
    const write = () => {
      h.writes += 1;
      throw new Error("HELP must write nothing");
    };
    return {
      // The ONLY rpc HELP may call: 0426's read-only studio lookup (0191 revoked the senders table from service_role). Any other rpc is a write.
      rpc: async (fn: string) => {
        if (fn !== "studio_for_sms_sender_number") return write();
        h.tables.push(`rpc:${fn}`);
        return { data: studio.senders.length === 1 ? (studio.senders[0] as { studio_id: string }).studio_id : null, error: null };
      },
      from(table: string) {
        h.tables.push(table);
        const chain = {
          select: () => chain,
          eq: () => chain,
          limit: async () => ({ data: studio.senders, error: null }),
          maybeSingle: async () => ({ data: studio.row, error: null }),
          insert: write,
          update: write,
          upsert: write,
          delete: write,
        };
        return chain;
      },
    };
  },
}));

const { POST } = await import("@/app/api/twilio/inbound-sms/route");

function post(body: Record<string, string>) {
  return POST(
    new Request("https://hone.care/api/twilio/inbound-sms", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": "sig",
      },
      body: new URLSearchParams(body).toString(),
    }) as never,
  );
}

const say = (text: string) => post({ From: "+16475551234", To: "+15550001111", Body: text, MessageSid: "SM1" });

let logged: string[] = [];

beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = "token";
  h.validSignature = true;
  h.adminCreated = 0;
  h.studio = null;
  h.tables = [];
  h.writes = 0;
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
});

describe("HELP and INFO are answered with the program description", () => {
  for (const word of ["HELP", "help", "  Help  ", "INFO", "info"]) {
    it(`"${word.trim()}" to a studio's number names that studio, the rates, STOP and the studio's owner-confirmed texting contact (never the post-care address)`, async () => {
      h.studio = { senders: [{ studio_id: "s1" }], row: { name: "Glow Studio", postcare_contact_email: "hello@glow.example", sms_help_contact_email: "texts@glow.example", sms_help_contact_confirmed_at: "2026-12-06T10:00:00Z" } };
      const res = await say(word);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toBe(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Message>Glow Studio appointment texts. Msg &amp; data rates may apply. ' +
          "Reply STOP to opt out. Help: texts@glow.example</Message></Response>",
      );
      expect(h.tables).toEqual(["rpc:studio_for_sms_sender_number", "studios"]);
      expect(h.writes).toBe(0);
    });
    it(`"${word.trim()}" with no database still gets the reply that names no studio, with Hone support`, async () => {
      const res = await say(word);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toContain("<Message>Appointment texts.");
      expect(xml).toContain("Msg &amp; data rates may apply");
      expect(xml).toContain("Reply STOP to opt out");
      expect(xml).toContain("support@hone.care (Hone, booking software)");
    });
  }

  it("reads no client data, writes nothing, and does not log the body or the number", async () => {
    h.studio = { senders: [{ studio_id: "s1" }], row: { name: "Glow Studio" } };
    const res = await say("HELP");
    expect(res.status).toBe(200);
    expect(h.tables.every((t) => t === "rpc:studio_for_sms_sender_number" || t === "studios")).toBe(true);
    expect(h.writes).toBe(0);
    expect(logged.join("\n")).not.toMatch(/HELP/);
    expect(logged.join("\n")).not.toContain("+16475551234");
  });

  it("an invalid signature is refused BEFORE any keyword is looked at", async () => {
    h.validSignature = false;
    const res = await say("HELP");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("<Message>");
  });
});

describe("nothing else changes", () => {
  // START / UNSTOP now reach the keyword ledger (0410): tests/app/api/twilio-inbound-stop-start.test.ts. YES is not honoured (open ruling).
  for (const word of ["YES", "help me", "thanks", ""]) {
    it(`"${word}" still gets an EMPTY response and touches no data`, async () => {
      const res = await say(word);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).not.toContain("<Message>");
      expect(h.adminCreated).toBe(0);
    });
  }

  it("STOP still reaches the opt-out path (it needs the database), not the HELP reply", async () => {
    // The admin client throws in this file, so reaching the STOP path surfaces
    // as an error response or a thrown error, never as the HELP text.
    let xml = "";
    try {
      const res = await say("STOP");
      xml = await res.text();
    } catch {
      xml = "";
    }
    expect(h.adminCreated).toBeGreaterThan(0);
    expect(xml).not.toContain("appointment texts. Msg");
  });
});
