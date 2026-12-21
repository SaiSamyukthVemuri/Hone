import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { outboundSmsDeliveryAuthorized } from "@/lib/sms/twilio";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const creds = { TWILIO_ACCOUNT_SID: `AC${"1".repeat(32)}`, TWILIO_AUTH_TOKEN: "synthetic" };

describe("Codex P2: the owner card's live-texting gate is the delivery gate, not provisioning", () => {
  it("production with provider credentials may deliver, whatever the provisioning switch says", () => {
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "production" }))).toBe(true);
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "production", HONE_SMS_PROVISIONING_LIVE: "false" }))).toBe(true);
  });
  it("a preview is fenced unless non-production sends are allowed, even with provisioning armed", () => {
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "preview", HONE_SMS_PROVISIONING_LIVE: "true" }))).toBe(false);
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "preview", HONE_SMS_NON_PRODUCTION_SENDS: "allow" }))).toBe(true);
  });
  it("no provider credentials means nothing is delivered", () => {
    expect(outboundSmsDeliveryAuthorized(env({ VERCEL_ENV: "production" }))).toBe(false);
  });
  it("the setup page derives productionAuthorized from the delivery gate", () => {
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/productionAuthorized: simulated \|\| outboundSmsDeliveryAuthorized\(\),/);
    expect(page).toMatch(/const simulated = onSyntheticKappa\(\) && isSyntheticSender\(sender\?\.phone_number \?\? null\);/);
    expect(page).not.toMatch(/productionAuthorized: provider === "live"/);
  });
});
