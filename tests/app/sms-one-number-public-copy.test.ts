import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SmsConsentPage from "@/app/sms-consent/page";
import { sendSmsSafely } from "@/lib/sms/twilio";

vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: {} }) }));

const read = (p: string) =>
  readFileSync(join(process.cwd(), p), "utf8")
    .replace(/&rsquo;/g, "'")
    .replace(/<\/?strong>/g, "")
    .replace(/\{" "\}/g, " ")
    .replace(/\s+/g, " ");

const PAGES = ["app/sms-consent/page.tsx", "app/sms-terms/page.tsx", "app/privacy/page.tsx"] as const;
const POLICY_PAGES = ["app/sms-terms/page.tsx", "app/privacy/page.tsx"] as const;

const decode = (html: string) =>
  html
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\u2019/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
const renderedHtml = () => decode(renderToStaticMarkup(createElement(SmsConsentPage)));
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const TOLL_FREE = "+1 844 632 0010";

describe("the public SMS pages describe one Hone number for every studio", () => {
  it("each page says every studio's texts come from one Hone phone number and name the studio", () => {
    for (const f of POLICY_PAGES) {
      expect(read(f), f).toContain("from one Hone phone number that it uses for every studio");
    }
    for (const f of PAGES) expect(read(f), f).toMatch(/Each text names (that studio|the studio it is about)/);
  });

  it("each page says the opt-out is checked before every appointment and waitlist text, for every studio", () => {
    expect(read("app/sms-consent/page.tsx")).toContain(
      "Because every studio shares the same Hone numbers, Hone checks those opt-outs before every appointment text and every waitlist text, for every studio.",
    );
    for (const f of POLICY_PAGES) {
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


  it("privacy and SMS terms carry the no-sharing statement for mobile information and opt-in data", () => {
    for (const f of ["app/sms-terms/page.tsx", "app/privacy/page.tsx"]) {
      const t = read(f);
      expect(t, f).toContain("No mobile information is shared with third parties or affiliates for marketing or promotional purposes.");
      expect(t, f).toMatch(/opt-in data and consent are not shared with any third party, except the service providers/);
    }
  });
});

describe("the rendered /sms-consent page keeps waitlist texts off the toll-free number", () => {
  it("the Purpose bullet is appointment texts only, with no marketing", () => {
    expect(textOf(renderedHtml())).toContain("Purpose: appointment confirmations and reminders. No marketing or promotional texts.");
  });

  it("'waitlist updates' appears nowhere on the page", () => {
    expect(textOf(renderedHtml())).not.toMatch(/waitlist updates/i);
  });

  it("the toll-free number is described as sending appointment confirmations and reminders only, and never as sending waitlist texts", () => {
    const t = textOf(renderedHtml());
    expect(t).toContain(`Hone's toll-free number, ${TOLL_FREE}, sends appointment confirmations and reminders only.`);
    expect(t).toContain(`They are never sent from the toll-free number ${TOLL_FREE}, which sends appointment confirmations and reminders only.`);
    const blocks = [...renderedHtml().matchAll(/<(li|p|h2|h3)[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => textOf(m[2]));
    const tollFreeWaitlist = blocks.filter((b) => (b.includes(TOLL_FREE) || /toll-free/i.test(b)) && /waitlist/i.test(b));
    expect(tollFreeWaitlist.length).toBeGreaterThan(0);
    for (const b of tollFreeWaitlist) expect(b, b).toMatch(/never (sent )?from the toll-free number/i);
  });

  it("every waitlist heading and the waitlist program bullets are labelled as the local-number program", () => {
    const html = renderedHtml();
    const LOCAL = "Hone's local waitlist number";
    const h2 = html.match(/<h2[^>]*id="waitlist-opt-in"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
    expect(textOf(h2)).toBe(`Where and how a person opts in: waitlist texts, on ${LOCAL}`);
    const samples = html.match(/<h3[^>]*id="waitlist-samples"[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "";
    expect(textOf(samples)).toBe(`Waitlist texts, sent only from ${LOCAL}, never from the toll-free number`);
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]));
    const waitlistItems = items.filter((i) => /waitlist/i.test(i) && !i.startsWith("Help and opt-out:"));
    expect(waitlistItems.length).toBe(3);
    for (const i of waitlistItems) expect(i, i).toContain(LOCAL);
    expect(textOf(html)).toContain(
      "Waitlist texts are a separate program. Hone sends them only from its local waitlist number, a Hone local number that every studio shares and that is not the toll-free number.",
    );
  });

  it("the Name line no longer says the texts are for a studio the person joined the waitlist of", () => {
    const items = [...renderedHtml().matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]));
    const name = items.find((i) => i.startsWith("Name:"));
    expect(name).toBeDefined();
    expect(name).not.toMatch(/joined the waitlist of/i);
    expect(name).not.toMatch(/waitlist/i);
    expect(name).toContain("on behalf of the studio the person booked with.");
  });

  it("is last updated December 9, 2026", () => {
    expect(textOf(renderedHtml())).toContain("Last updated: December 9, 2026");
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
