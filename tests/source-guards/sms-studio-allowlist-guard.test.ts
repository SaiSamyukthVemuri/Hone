import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}
const CALLERS = ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/join-ack-sms.ts", "lib/waitlist/delivery/sms.ts"];
describe("every sendSmsSafely caller sends only from the sender the resolver approved", () => {
  it("the callers are exactly the known set", () => {
    const callers = [...walk("app"), ...walk("lib"), ...walk("components")]
      .filter((f) => f !== path.join("lib", "sms", "twilio.ts"))
      .filter((f) => /\bsendSmsSafely\s*\(/.test(read(f)))
      .sort();
    expect(callers).toEqual([...CALLERS].sort());
  });
  it("appointment texts: every send through the ledger is preceded, in its function, by the consent gate and the sender resolver", () => {
    const src = read("lib/sms/send-appointment.ts");
    const calls = [...src.matchAll(/await sendWithLedgerRow\(/g)].map((m) => m.index ?? 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const at of calls) {
      const fn = src.slice(src.lastIndexOf("async function ", at), at);
      expect(fn, `call at ${at}`).toContain("passesConsentGate(");
      expect(fn, `call at ${at}`).toContain("await resolveSenderWithinLimits(");
      expect(fn.indexOf("await resolveSenderWithinLimits("), `call at ${at}`).toBeLessThan(fn.indexOf("await claimReminderSmsSend(") === -1 ? fn.length : fn.indexOf("await claimReminderSmsSend("));
    }
    const direct = [...src.matchAll(/sendSmsSafely\(/g)].map((m) => m.index ?? 0);
    for (const at of direct) expect(src.lastIndexOf("async function ", at)).toBe(src.indexOf("async function sendWithLedgerRow"));
  });
  it("waitlist texts: the sender is resolved, and a refusal settled, before the first provider call", () => {
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      const src = read(f);
      const resolve = src.indexOf("await resolveSenderWithinLimits(args.admin, args.studio.id)");
      const retry = src.indexOf("await sendWithOneRetry({");
      expect(resolve, f).toBeGreaterThan(-1);
      expect(resolve, f).toBeLessThan(retry);
      // One provider call per file, and only inside the helper that reads the studio's permission again before a second try.
      const calls = [...src.matchAll(/\bsendSmsSafely\(/g)].map((m) => m.index ?? 0);
      expect(calls, f).toHaveLength(1);
      expect(calls[0], f).toBeGreaterThan(retry);
      expect(calls[0], f).toBeLessThan(src.indexOf("\n  });", retry));
    }
  });
  it("the allowlist and the shared From number are read only by the resolver's fallback, never by a send path", () => {
    const readers = (pattern: RegExp) =>
      [...walk("app"), ...walk("lib"), ...walk("components")].filter((f) => pattern.test(read(f))).sort();
    // The hold reads which number is the shared one, to record a STOP for it and to choose the consent words. It chooses no sender.
    expect(readers(/\bcurrentSmsSender\s*\(/)).toEqual([path.join("lib", "sms", "consent-ledger.ts"), path.join("lib", "sms", "shared-number-hold.ts"), path.join("lib", "sms", "studio-sender.ts")]);
    expect(read("lib/sms/shared-number-hold.ts")).not.toMatch(/sendSmsSafely|resolveStudioSmsSender|SMS_STUDIO_ALLOWLIST/);
    // The account module reads it only to know that the shared number is always the Canadian account's.
    expect(readers(/TWILIO_FROM_NUMBER/)).toEqual([path.join("lib", "sms", "consent-ledger.ts"), path.join("lib", "sms", "studio-sender.ts"), path.join("lib", "sms", "twilio-account.ts")]);
    expect(read("lib/sms/twilio-account.ts")).not.toMatch(/sendSmsSafely|resolveStudioSmsSender|SMS_STUDIO_ALLOWLIST/);
    for (const f of [...CALLERS, "lib/sms/consent-gate.ts"]) {
      expect(read(f), f).not.toContain("studioMaySendSms");
      expect(read(f), f).not.toContain("sharedSenderPermission");
    }
    expect(readers(/\bsharedSenderPermission\s*\(/)).toEqual(
      [path.join("lib", "sms", "allowlist-alarm.ts"), path.join("lib", "sms", "shared-number-hold.ts"), path.join("lib", "sms", "studio-allowlist.ts"), path.join("lib", "sms", "studio-sender.ts"), path.join("lib", "waitlist", "mobile-verification-flow.ts")].sort(),
    );
    expect(read("tests/setup/sms-studio-allowlist-open.ts")).not.toContain("sharedSenderPermission");
    const resolver = read("lib/sms/studio-sender.ts");
    expect(resolver).toContain("if (data.length === 0) return sharedSenderFor(admin, studioId, env);");
    expect(resolver).toMatch(/if \(pause === "paused"\) return \{ ok: false, reason: "no_active_sender" \};/);
    expect(resolver).toContain("if (!approved.ok && approved.notApplied) return sharedSenderFor(admin, studioId, env);");
    expect(resolver.match(/sharedSenderFor\(/g)).toHaveLength(3);
  });
  it("HON-93: every provider call carries the destination scope of the sender the resolver approved", () => {
    for (const f of CALLERS) {
      const src = read(f);
      const calls = [...src.matchAll(/sendSmsSafely\(\{[^}]*\}\)/g)].map((m) => m[0]);
      expect(calls.length, f).toBeGreaterThan(0);
      for (const call of calls) expect(call, f).toMatch(/destinations: smsDestinationScope\((args\.)?sender\)/);
    }
  });
  it("the test-only open gate is never imported by application code", () => {
    for (const f of [...walk("app"), ...walk("lib"), ...walk("components")]) {
      expect(read(f), f).not.toContain("sms-studio-allowlist-open");
      expect(read(f), f).not.toContain("sms-studio-country-canada");
    }
  });
});
