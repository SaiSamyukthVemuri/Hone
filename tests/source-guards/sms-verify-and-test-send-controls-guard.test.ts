import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// HON-93: the two outbound texts that do NOT go through sendSmsSafely -- the Twilio Verify challenge and the sender picker's
// provisioning test text -- pass the same controls as every other SMS on Hone's one Twilio account:
//   - the fail-closed studio allowlist (lib/sms/studio-allowlist.ts), before any provider call;
//   - the deployment fence (lib/sms/twilio.ts outboundSmsFence), inside the live adapter, before any request.
// A new caller of either path fails here until it is gated and added to the known set. That includes an owner-number verification
// in the picker: it must call the gated flow, or be gated itself and listed here.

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
const appCode = () => [...walk("app"), ...walk("lib"), ...walk("components")];

describe("Twilio Verify challenges", () => {
  it("only the flow and the state machine use the verification providers", () => {
    const users = appCode()
      .filter((f) => !f.startsWith(path.join("lib", "waitlist", "mobile-verification") + path.sep))
      .filter((f) => /from "(@\/lib\/waitlist\/mobile-verification|\.{1,2}\/mobile-verification)(\/[^"]*)?"/.test(read(f)))
      .sort();
    // HON-93 #2012: the sender picker's owner test-number code is gated itself (below) and listed.
    expect(users).toEqual(["lib/sms/test-phone-verification.ts", "lib/waitlist/mobile-verification-flow.ts", "lib/waitlist/mobile-verification-server.ts"]);
  });

  it("a challenge is started only by the state machine, and the state machine only by the flow", () => {
    const starters = appCode().filter((f) => /\.start\(\{\s*e164/.test(read(f))).sort();
    expect(starters).toEqual(["lib/sms/test-phone-verification.ts", "lib/waitlist/mobile-verification-server.ts"]);
    const callers = appCode().filter((f) => /\bstartMobileVerification\(/.test(read(f)) && !f.endsWith("mobile-verification-server.ts"));
    expect(callers).toEqual(["lib/waitlist/mobile-verification-flow.ts"]);
  });

  it("the flow checks the RESOLVED studio against the allowlist before the provider", () => {
    const src = read("lib/waitlist/mobile-verification-flow.ts");
    const body = src.slice(src.indexOf("export async function runStartMobileVerification"));
    const gate = body.indexOf("if (!studioMaySendSms(context.studioId)) return afterResolution(false);");
    expect(gate).toBeGreaterThan(body.indexOf("const context = await resolve(authorization);"));
    expect(gate).toBeLessThan(body.indexOf("startMobileVerification("));
  });

  it("the picker's owner test-number code: allowlist and pause before its record and the provider; only the fenced live adapter", () => {
    const src = read("lib/sms/test-phone-verification.ts");
    const body = src.slice(src.indexOf("export async function startOwnerTestVerification"));
    const gate = body.indexOf("if (!(await studioMay(a.studioMaySend, a.studioId))) return { ok: false, reason: \"not_allowlisted\" };");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf("await a.store.start("));
    expect(gate).toBeLessThan(body.indexOf("a.provider.start({ e164 })"));
    // The provider is the resolver's (fail-closed unless armed, live adapter fenced), and none at all while unarmed.
    const resolver = src.slice(src.indexOf("export function pickerVerificationProvider"));
    expect(resolver).toMatch(/^export function pickerVerificationProvider\(\): MobileVerificationProvider \| null \{\s*if \(!liveMobileVerificationArmed\(\)\) return null;\s*return resolveMobileVerificationProvider\(\);\s*\}/);
    expect(src).not.toMatch(/FakeMobileVerificationProvider|fakeMobileVerificationProvider|TwilioVerifyProvider\(/);
    // The only caller passes the allowlist AND the pause.
    const callers = appCode().filter((f) => /\bstartOwnerTestVerification\(/.test(read(f)) && f !== "lib/sms/test-phone-verification.ts");
    expect(callers).toEqual(["app/(app)/settings/integrations/text-messaging/actions.ts"]);
    const action = read(callers[0]);
    expect(action).toContain("studioMaySend: async (studioId: string) => studioMaySendSms(studioId) && !(await studioSmsPaused(studioId)),");
    expect(action).not.toMatch(/studioMaySend:\s*\(\)\s*=>/);
  });

  it("the live Verify adapter fences before its config read and request", () => {
    const src = read("lib/waitlist/mobile-verification/twilio-verify-provider.ts");
    const body = src.slice(src.indexOf("async start(destination"));
    const fence = body.indexOf('if (!outboundSmsFence().allowed) return "unavailable";');
    expect(fence).toBeGreaterThan(-1);
    expect(fence).toBeLessThan(body.indexOf("readConfig()"));
  });
});

describe("provisioning test texts", () => {
  it("only adoption and provisioning send one, each gated on the allowlist before its claim", () => {
    const callers = appCode()
      .filter((f) => !f.startsWith(path.join("lib", "sms", "provider") + path.sep))
      .filter((f) => /\bsendProvisioningTest\(/.test(read(f)))
      .sort();
    expect(callers).toEqual(["lib/sms/adoption.ts", "lib/sms/provisioning.ts"]);
    for (const f of callers) {
      const src = read(f);
      const gate = src.indexOf("if (!studioMaySendSms(input.studioId)) {");
      expect(gate, f).toBeGreaterThan(-1);
      expect(gate, f).toBeLessThan(src.indexOf("await input.store.claim("));
      expect(gate, f).toBeLessThan(src.indexOf("sendProvisioningTest("));
    }
  });

  it("the live Twilio adapter fences the test send before its credential read", () => {
    const src = read("lib/sms/provider/twilio-provider.ts");
    const body = src.slice(src.indexOf("async sendProvisioningTest("));
    const fence = body.indexOf('if (!outboundSmsFence().allowed) return providerError("provider_not_configured", false);');
    expect(fence).toBeGreaterThan(-1);
    expect(fence).toBeLessThan(body.indexOf("readCredentials()"));
  });
});
