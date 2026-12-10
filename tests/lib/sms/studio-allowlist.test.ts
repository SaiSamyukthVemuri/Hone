import { describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
import {
  SMS_STUDIO_ALLOWLIST_ENV,
  STUDIO_NOT_ALLOWLISTED,
  parseSmsStudioAllowlist,
  studioMaySendSms,
  studioUsesSharedSender,
} from "@/lib/sms/studio-allowlist";
import { SMS_SKIP_REASONS } from "@/lib/sms/delivery-ledger";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
describe("parseSmsStudioAllowlist: strict, fail closed", () => {
  it("unset or blank is unset; a UUID list parses; any bad entry makes the whole value malformed", () => {
    expect(parseSmsStudioAllowlist(undefined)).toEqual({ ok: false, reason: "unset" });
    expect(parseSmsStudioAllowlist("  ")).toEqual({ ok: false, reason: "unset" });
    const ok = parseSmsStudioAllowlist(` ${A.toUpperCase()} , ${B}`);
    expect(ok.ok && [...ok.studioIds].sort()).toEqual([A, B]);
    for (const bad of ["*", "all", `${A},`, `${A},,${B}`, `${A};${B}`, "studio-1", `${A} ${B}`, `{${A}}`]) {
      expect(parseSmsStudioAllowlist(bad), bad).toEqual({ ok: false, reason: "malformed" });
    }
  });
  it("studioMaySendSms is false for anything but a listed string id", () => {
    const env = { [SMS_STUDIO_ALLOWLIST_ENV]: A };
    expect(studioMaySendSms(A, env)).toBe(true);
    expect(studioMaySendSms(A.toUpperCase(), env)).toBe(true);
    for (const id of [B, "", null, undefined, 7]) expect(studioMaySendSms(id, env), String(id)).toBe(false);
    expect(studioMaySendSms(A, {})).toBe(false);
  });
  it("the shared-sender read uses the same variable and the same strict parse", () => {
    for (const env of [{}, { [SMS_STUDIO_ALLOWLIST_ENV]: A }, { [SMS_STUDIO_ALLOWLIST_ENV]: `${A},` }, { [SMS_STUDIO_ALLOWLIST_ENV]: `${A},${B}` }]) {
      for (const id of [A, B, "", null]) expect(studioUsesSharedSender(id, env), `${JSON.stringify(env)} ${id}`).toBe(studioMaySendSms(id, env));
    }
  });
  it("the skip reason is in the ledger's closed vocabulary", () => {
    expect(SMS_SKIP_REASONS).toContain(STUDIO_NOT_ALLOWLISTED);
  });
});
