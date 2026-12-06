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
    expect(users).toEqual(["lib/waitlist/mobile-verification-flow.ts", "lib/waitlist/mobile-verification-server.ts"]);
  });

  it("a challenge is started only by the state machine, and the state machine only by the flow", () => {
    const starters = appCode().filter((f) => /\.start\(\{\s*e164/.test(read(f)));
    expect(starters).toEqual(["lib/waitlist/mobile-verification-server.ts"]);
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
