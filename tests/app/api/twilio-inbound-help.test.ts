import { beforeEach, describe, expect, it, vi } from "vitest";

const h: { validSignature: boolean; adminCreated: number } = { validSignature: true, adminCreated: 0 };

vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature };
});

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminCreated += 1;
    throw new Error("the admin client must not be created for HELP, INFO, START or UNSTOP");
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
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
});

describe("HELP and INFO are answered with the program description", () => {
  for (const word of ["HELP", "help", "  Help  ", "INFO", "info"]) {
    it(`"${word.trim()}" gets a TwiML message that names the program, the rates, STOP and a contact`, async () => {
      const res = await say(word);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toContain("<Message>");
      expect(xml).toContain("Hone appointment and waitlist texts");
      expect(xml).toContain("sent by Hone on behalf of your studio");
      expect(xml).toContain("Msg &amp; data rates may apply");
      expect(xml).toContain("Reply STOP to opt out");
      expect(xml).toContain("support@hone.care");
    });
  }

  it("answers without reading or writing any data and without logging the body", async () => {
    const res = await say("HELP");
    expect(res.status).toBe(200);
    expect(h.adminCreated).toBe(0);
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
  for (const word of ["START", "UNSTOP", "YES", "help me", "thanks", ""]) {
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
    expect(xml).not.toContain("Hone appointment and waitlist texts: confirmations");
  });
});
