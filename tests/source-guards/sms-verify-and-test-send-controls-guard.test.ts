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
const appCode = () => [...walk("app"), ...walk("lib"), ...walk("components")];
describe("Twilio Verify challenges", () => {
  it("only the flow and the state machine use the verification providers", () => {
    const users = appCode()
      .filter((f) => !f.startsWith(path.join("lib", "waitlist", "mobile-verification") + path.sep))
      .filter((f) => /from "(@\/lib\/waitlist\/mobile-verification|\.{1,2}\/mobile-verification)(\/[^"]*)?"/.test(read(f)))
      .sort();
    expect(users).toEqual(["lib/sms/test-phone-verification.ts", "lib/waitlist/mobile-verification-flow.ts", "lib/waitlist/mobile-verification-server.ts"]);
  });
  it("a challenge is started only by the state machine, and the state machine only by the flow", () => {
    const starters = appCode().filter((f) => /\.start\(\{\s*e164/.test(read(f))).sort();
    expect(starters).toEqual(["lib/sms/test-phone-verification.ts", "lib/waitlist/mobile-verification-server.ts"]);
    const callers = appCode().filter((f) => /\bstartMobileVerification\(/.test(read(f)) && !f.endsWith("mobile-verification-server.ts"));
    expect(callers).toEqual(["lib/waitlist/mobile-verification-flow.ts"]);
  });
  it("the flow checks the RESOLVED studio against the allowlist, its own approved number (Sam, 11 Dec), or Hone's approval of its shared-number request, before the provider", () => {
    const src = read("lib/waitlist/mobile-verification-flow.ts");
    const body = src.slice(src.indexOf("export async function runStartMobileVerification"));
    const gate = body.indexOf("if (!(await studioMayText(context.studioId))) return afterResolution(false);");
    expect(src).toContain('if (permission === "allowed" || (await studioHasApprovedOwnSender(studioId))) return true;');
    expect(src).toContain('return permission !== "malformed" && (await studioHasApprovedSharedNumber(studioId));');
    expect(gate).toBeGreaterThan(body.indexOf("const context = await resolve(authorization);"));
    expect(gate).toBeLessThan(body.indexOf("startMobileVerification("));
    const destination = body.indexOf("if (!(await studioMayTextDestination(context.studioId, context.storedPhone))) return afterResolution(false);");
    expect(src).toContain("return isSmsDestinationInScope(destination, smsDestinationScope({ source }));");
    expect(destination).toBeGreaterThan(gate);
    expect(destination).toBeLessThan(body.indexOf("startMobileVerification("));
  });
  it("the picker's owner test-number code: allowlist and pause before its record and the provider; only the fenced live adapter", () => {
    const src = read("lib/sms/test-phone-verification.ts");
    const body = src.slice(src.indexOf("export async function startOwnerTestVerification"));
    const gate = body.indexOf("if (!(await studioMay(a.studioMaySend, a.studioId))) return { ok: false, reason: \"not_allowlisted\" };");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf("await a.store.start("));
    expect(gate).toBeLessThan(body.indexOf("a.provider.start({ e164, studioId: a.studioId })"));
    const resolver = src.slice(src.indexOf("export function pickerVerificationProvider"));
    expect(resolver).toMatch(/^export function pickerVerificationProvider\(provisioning: "live" \| "fake" \| null, account: TwilioAccount \| null\): MobileVerificationProvider \| null \{\s*if \(account !== "ca"\) return null;\s*if \(provisioning === "fake"\) return syntheticMobileVerificationProvider\(\);\s*if \(provisioning !== "live"\) return null;\s*if \(!liveMobileVerificationArmed\(\)\) return null;\s*return resolveMobileVerificationProvider\(\);\s*\}/);
    expect(src).not.toMatch(/FakeMobileVerificationProvider|fakeMobileVerificationProvider|TwilioVerifyProvider\(/);
    const callers = appCode().filter((f) => /\bstartOwnerTestVerification\(/.test(read(f)) && f !== "lib/sms/test-phone-verification.ts");
    expect(callers).toEqual(["app/(app)/settings/integrations/text-messaging/actions.ts"]);
    const action = read(callers[0]);
    expect(action).toContain("studioMaySend: async (studioId: string) => studioMaySetUpTexts(ctx.actor) && !(await studioSmsPaused(studioId)),");
    expect(action).not.toMatch(/studioMaySend:\s*\(\)\s*=>/);
    expect(action.match(/pickerVerificationProvider\([^)]*\)/g)).toEqual([
      "pickerVerificationProvider(pickerProviderKind(ctx.env, account)",
    ]);
  });
  it("the synthetic code provider answers only on Kappa's own build flag, texts nobody, and only the picker takes it", () => {
    const src = read("lib/waitlist/mobile-verification/synthetic-provider.ts");
    expect(src).toMatch(/function onSyntheticKappa\(\): boolean \{\s*return process\.env\.KAPPA_OWNER_ACCEPTANCE === "true";\s*\}/);
    expect(src).toContain('return onSyntheticKappa() ? "started" : "unavailable";');
    expect(src).toContain('if (!onSyntheticKappa()) return "unavailable";');
    expect(src).toContain("return onSyntheticKappa() ? synthetic : null;");
    expect(src).not.toMatch(/fetch\(|TWILIO|console\./);
    const users = appCode().filter((f) => /\bsyntheticMobileVerificationProvider\b/.test(read(f))).sort();
    expect(users).toEqual([
      "lib/sms/test-phone-verification.ts",
      "lib/waitlist/mobile-verification/index.ts",
      "lib/waitlist/mobile-verification/synthetic-provider.ts",
    ]);
  });
  it("the live Verify adapter fences before its config read and request", () => {
    const src = read("lib/waitlist/mobile-verification/twilio-verify-provider.ts");
    const body = src.slice(src.indexOf("async start(destination"));
    const fence = body.indexOf('if (!outboundSmsFence().allowed) return "unavailable";');
    expect(fence).toBeGreaterThan(-1);
    expect(fence).toBeLessThan(body.indexOf("await readConfig(destination.studioId)"));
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
      const gate = src.indexOf("if (!studioMaySetUpTexts(input)) {");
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
    expect(fence).toBeLessThan(body.indexOf("sendingCredentials(account)"));
  });
});
