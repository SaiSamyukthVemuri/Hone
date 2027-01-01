import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const CALLS = ["sendBookingConfirmationSmsToClient(", "confirmationSmsWillPass(", "passesConsentGate("];
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
function callText(src: string, at: number): string {
  let depth = 0;
  for (let i = src.indexOf("(", at); i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")" && --depth === 0) return src.slice(at, i + 1);
  }
  return src.slice(at);
}
describe("every SMS gate call site passes sms_opt_out_source", () => {
  const sites: Array<{ path: string; text: string }> = [];
  for (const path of [...files("app"), ...files("lib")]) {
    if (path === "lib/sms/consent-gate.ts") continue;
    const src = readFileSync(path, "utf8");
    for (const call of CALLS) {
      for (let at = src.indexOf(call); at !== -1; at = src.indexOf(call, at + 1)) {
        if (/function\s+$/.test(src.slice(Math.max(0, at - 20), at))) continue;
        sites.push({ path: `${path}:${call}`, text: callText(src, at) });
      }
    }
  }
  it("finds the real call sites", () => {
    expect(sites.length).toBeGreaterThanOrEqual(6);
  });
  it("each one passes the source (or forwards a typed client that carries it)", () => {
    const missing = sites
      .filter((s) => !/sms_opt_out_source|client: (args\.client|currentClient)\b/.test(s.text))
      .map((s) => s.path);
    expect(missing).toEqual([]);
  });
  it("non-vacuity: a call without the source is caught", () => {
    const bad = `sendBookingConfirmationSmsToClient({ client: { phone, sms_consent_at, sms_opted_out_at } })`;
    expect(/sms_opt_out_source|client: (args\.client|currentClient)\b/.test(callText(bad, 0))).toBe(false);
  });
});
