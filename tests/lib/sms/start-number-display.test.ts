import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { FREE_TEXT_STOP_REPLY, freeTextStopReply, PUBLIC_SMS_OPT_OUT_REPLY_LINES, PUBLIC_SMS_START_LINES } from "@/lib/sms/appointment-sms-copy";

vi.mock("@/app/text-consent/[token]/actions", () => ({ confirmTextConsentFormAction: vi.fn() }));
const { TextConsentDone } = await import("@/app/text-consent/[token]/TextConsentForm");

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const NUMBER_SHAPE = /\(\d{3}\) \d{3}-\d{4}/;

describe("owner decision, 7 Dec 2026: 'text START to' shows the studio's approved number as (NNN) NNN-NNNN", () => {
  it("formats a North American E.164 number, and refuses anything else rather than guess", () => {
    expect(formatSmsSenderNumber("+14165550123")).toBe("(416) 555-0123");
    expect(formatSmsSenderNumber("+447700900123")).toBeNull();
    expect(formatSmsSenderNumber("4165550123")).toBeNull();
    expect(formatSmsSenderNumber("+11165550123")).toBeNull();
  });
  it("the free-text STOP reply names the number when it is known, and keeps today's wording when not", () => {
    expect(freeTextStopReply("(416) 555-0123")).toBe("You won't get more texts from this number. Reply START to (416) 555-0123 to resubscribe.");
    expect(freeTextStopReply(null)).toBe(FREE_TEXT_STOP_REPLY);
  });
  it("the text-consent page names the approved number, and falls back to 'that studio's number' without one", () => {
    const withNumber = renderToStaticMarkup(createElement(TextConsentDone, { studioName: "Glow Studio", startHelps: true, startNumber: "(416) 555-0123" }));
    expect(withNumber).toContain("reply START to (416) 555-0123.");
    const without = renderToStaticMarkup(createElement(TextConsentDone, { studioName: "Glow Studio", startHelps: true, startNumber: null }));
    expect(without).toContain("reply START to that studio’s number.");
    expect(without).not.toMatch(NUMBER_SHAPE);
  });
  it("the page resolves the number through the send paths' sender resolution, never from the request", () => {
    expect(read("app/text-consent/[token]/page.tsx")).toContain("studioStartNumber(createAdminClient(), loaded.studioId)");
    expect(read("lib/sms/studio-start-number.ts")).toContain("resolveStudioSmsSender(admin, studioId)");
  });
  it("generic public pages name no studio's number: /privacy, /sms-terms, /sms-consent", () => {
    for (const f of ["app/privacy/page.tsx", "app/sms-terms/page.tsx", "app/sms-consent/page.tsx"]) expect(read(f), f).not.toMatch(NUMBER_SHAPE);
    for (const line of [...PUBLIC_SMS_START_LINES, ...PUBLIC_SMS_OPT_OUT_REPLY_LINES]) expect(line).not.toMatch(NUMBER_SHAPE);
    expect(PUBLIC_SMS_OPT_OUT_REPLY_LINES.join(" ")).toContain("Reply START to [studio number] to resubscribe.");
  });
});
