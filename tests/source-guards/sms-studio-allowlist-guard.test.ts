import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// HON-93: every path that can reach the shared Hone sender passes the SMS studio allowlist (lib/sms/studio-allowlist.ts) first.
// A new sendSmsSafely caller fails here until it is gated and added to CALLERS with its gate.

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

describe("every sendSmsSafely caller is behind the studio allowlist", () => {
  it("the callers are exactly the known, gated set", () => {
    const callers = [...walk("app"), ...walk("lib"), ...walk("components")]
      .filter((f) => f !== path.join("lib", "sms", "twilio.ts"))
      .filter((f) => /\bsendSmsSafely\s*\(/.test(read(f)))
      .sort();
    expect(callers).toEqual([...CALLERS].sort());
  });

  it("passesConsentGate checks the allowlist before anything else", () => {
    const src = read("lib/sms/consent-gate.ts");
    const body = src.slice(src.indexOf("export function passesConsentGate"));
    const gate = body.indexOf("if (!studioMaySendSms(studio.id)) return { ok: false, reason: STUDIO_NOT_ALLOWLISTED };");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf("toggleOn"));
  });

  it("appointment texts: every send through the ledger is preceded, in its function, by passesConsentGate", () => {
    const src = read("lib/sms/send-appointment.ts");
    const calls = [...src.matchAll(/await sendWithLedgerRow\(/g)].map((m) => m.index ?? 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const at of calls) {
      const fnStart = src.lastIndexOf("async function ", at);
      expect(src.slice(fnStart, at), `call at ${at}`).toContain("passesConsentGate(");
    }
    // sendSmsSafely itself is called only inside sendWithLedgerRow.
    const direct = [...src.matchAll(/sendSmsSafely\(/g)].map((m) => m.index ?? 0);
    for (const at of direct) expect(src.lastIndexOf("async function ", at)).toBe(src.indexOf("async function sendWithLedgerRow"));
  });

  it("waitlist texts: the allowlist skip comes before the first provider call", () => {
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      const src = read(f);
      const gate = src.indexOf("(studioMaySendSms(args.studio.id) ? null : STUDIO_NOT_ALLOWLISTED)");
      expect(gate, f).toBeGreaterThan(-1);
      expect(gate, f).toBeLessThan(src.indexOf("await sendSmsSafely("));
    }
  });

  it("the test-only open gate is never imported by application code", () => {
    for (const f of [...walk("app"), ...walk("lib"), ...walk("components")]) {
      expect(read(f), f).not.toContain("sms-studio-allowlist-open");
    }
  });
});
