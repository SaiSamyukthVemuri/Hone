import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendSmsSafely } from "@/lib/sms/twilio";

const read = (p: string) =>
  readFileSync(join(process.cwd(), p), "utf8")
    .replace(/&rsquo;/g, "'")
    .replace(/<\/?strong>/g, "")
    .replace(/\{" "\}/g, " ")
    .replace(/\s+/g, " ");

const PAGES = ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/privacy/page.tsx"] as const;

describe("the public SMS pages describe one Hone number for every studio", () => {
  it("each page says every studio's texts come from one Hone phone number and name the studio", () => {
    expect(read("app/sms-consent/page.tsx")).toContain("Hone sends every studio's texts from one Hone phone number");
    for (const f of ["app/sms-terms/page.tsx", "app/privacy/page.tsx"]) {
      expect(read(f), f).toContain("from one Hone phone number that it uses for every studio");
    }
    for (const f of PAGES) expect(read(f), f).toMatch(/Each text names (that studio|the studio it is about)/);
  });

  it("each page says the opt-out is checked before every appointment and waitlist text, for every studio", () => {
    for (const f of PAGES) {
      expect(read(f), f).toContain(
        "Because every studio uses the same Hone number, Hone checks those opt-outs before every appointment and waitlist text, for every studio.",
      );
    }
  });

  it("each page says START does not turn Hone's texts back on, and none says it does", () => {
    for (const f of PAGES) {
      const t = read(f);
      expect(t, f).toContain("does not turn Hone's texts back on");
      expect(t, f).toContain("Hone keeps the opt-out and sends that number no further appointment or waitlist texts");
      expect(t, f).not.toMatch(/START[^.]{0,80}\b(resumes|restores|turns (Hone's )?texts back on)\b/);
    }
  });

  it("the consent page lists appointment texts as the purpose, matching the toll-free verification scope", () => {
    const t = read("app/sms-consent/page.tsx");
    expect(t).toContain("Purpose: appointment confirmations and reminders. No marketing or promotional texts.");
    expect(t).not.toMatch(/Purpose:[^.]*waitlist/i);
  });

  it("privacy and SMS terms carry the no-sharing statement for mobile information and opt-in data", () => {
    for (const f of ["app/sms-terms/page.tsx", "app/privacy/page.tsx"]) {
      const t = read(f);
      expect(t, f).toContain("No mobile information is shared with third parties or affiliates for marketing or promotional purposes.");
      expect(t, f).toMatch(/opt-in data and consent are not shared with any third party, except the service providers/);
    }
  });
});

describe("the code behind 'one Hone phone number for every studio'", () => {
  const KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID"] as const;
  const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    for (const k of KEYS) delete process.env[k];
    process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
    process.env.TWILIO_AUTH_TOKEN = "token";
    process.env.TWILIO_FROM_NUMBER = "+15550001111";
    fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("every send leaves from the one configured sender; a send carries no studio to choose another", async () => {
    await sendSmsSafely({ to: "+16475550123", body: "Studio A: confirmed" });
    await sendSmsSafely({ to: "+16475550124", body: "Studio B: confirmed" });
    const froms = fetchMock.mock.calls.map((c) => new URLSearchParams(String(c[1]!.body)).get("From"));
    expect(froms).toEqual(["+15550001111", "+15550001111"]);
  });
});
