import { beforeEach, describe, expect, it, vi } from "vitest";
import { HONE_OPEN_ENV } from "@/tests/fixtures/twilio-accounts";
const h: { newAccount: boolean; validSignature: boolean; adminCreated: number; studio: { senders: unknown[]; row: Record<string, unknown> } | null; tables: string[]; writes: number } = {
  newAccount: true,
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
      rpc: async (fn: string) => {
        if (fn !== "sms_help_studio_for_number") return write();
        h.tables.push(`rpc:${fn}`);
        return { data: studio.senders.length === 1 ? [studio.row] : [], error: null };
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
const HONE = { owner: "hone", accountSid: `AC${"5".repeat(32)}` } as const;
vi.mock("@/lib/sms/webhook-account", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/webhook-account")>();
  const webhookSigner: typeof real.webhookSigner = async (post) => {
    const signer = await real.webhookSigner(post);
    return signer.ok && h.newAccount ? { ...signer, account: HONE } : signer;
  };
  return { ...real, webhookSigner, webhookNumberOwner: async () => "same" as const };
});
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
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  h.newAccount = true;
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
    it(`"${word.trim()}" to a studio's number names that studio, the rates, STOP and the studio's owner-confirmed texting contact (never the post-care address); from the definer only`, async () => {
      h.studio = { senders: [{ studio_id: "s1" }], row: { studio_name: "Glow Studio", display_name: null, help_contact: "texts@glow.example" } };
      const res = await say(word);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toBe(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Message>Glow Studio appointment texts. Msg &amp; data rates may apply. ' +
          "Reply STOP to opt out. Help: texts@glow.example</Message></Response>",
      );
      expect(h.tables).toEqual(["rpc:sms_help_studio_for_number"]);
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
  it("on the older account the reply is word for word the one it sends today, and nothing is read", async () => {
    h.newAccount = false;
    h.studio = { senders: [{ studio_id: "s1" }], row: { studio_name: "Glow Studio", display_name: null, help_contact: "texts@glow.example" } };
    expect(await (await say("HELP")).text()).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response><Message>Hone appointment and waitlist texts: sent by Hone on behalf of your studio. ' +
        "Msg &amp; data rates may apply. Reply STOP to opt out. Help: support@hone.care</Message></Response>",
    );
    expect(h.tables).toEqual([]);
  });
  it("uses only Hone support for AIDE on the older account", async () => {
    h.newAccount = false;
    const xml = await (await say(" aide ")).text();
    expect(xml).toContain("Hone");
    expect(xml).toContain("Frais de messagerie et de données possibles.");
    expect(xml).toContain("STOP pour vous désabonner.");
    expect(xml).toContain("Aide : support@hone.care");
    expect([h.writes, h.tables]).toEqual([0, []]);
  });
  it("uses the owner-confirmed contact for a named AIDE response", async () => {
    h.studio = { senders: [{ studio_id: "s1" }], row: { studio_name: "Atelier", display_name: null, help_contact: "help@example.test" } };
    const xml = await (await say("AIDE?")).text();
    expect(xml).toContain("Atelier");
    expect(xml).toContain("Aide : help@example.test");
    expect(xml).toContain("STOP pour vous désabonner.");
    expect([h.writes, h.tables]).toEqual([0, ["rpc:sms_help_studio_for_number"]]);
  });
  it("reads no client data, writes nothing, and does not log the body or the number", async () => {
    h.studio = { senders: [{ studio_id: "s1" }], row: { studio_name: "Glow Studio", display_name: null, help_contact: null } };
    const res = await say("HELP");
    expect(res.status).toBe(200);
    expect(h.tables.every((t) => t === "rpc:sms_help_studio_for_number")).toBe(true);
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
