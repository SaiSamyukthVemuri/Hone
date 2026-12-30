import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  WAITLIST_SMS_RECONSENT_VERSION,
  waitlistEmailOnlyWording,
  waitlistSmsReconsentEmailLine,
  waitlistSmsReconsentWording,
} from "@/lib/waitlist/sms-reconsent-copy";
const FINGERPRINTS: Record<string, string> = {
  waitlist_sms_reconsent_v1: "3ab7627cf211480055ff6d3c5e1854404173efd3ccd3bf8ce0d8a71800bba4be",
  waitlist_sms_reconsent_v2: "c5db1d683d21a2e330bd558102f0374321377e9b1fdc229ceb730de65be44b94",
  waitlist_sms_reconsent_v3: "680628b8bac1dbda9bf9fdcdd757d429a8859338de33532c3702638b57148624",
  waitlist_sms_reconsent_v4: "90f7558722a19fc225bd40b27a756683f8694bc946390c8f9ebfaa006b2b525e",
  waitlist_sms_reconsent_v5: "8b0db88266f63b917e7cb2726c6ce155c20350ffb8a4a9b1f8c7e7c26bd64f7f",
};
const version: string = WAITLIST_SMS_RECONSENT_VERSION;
const fingerprint = () =>
  createHash("sha256")
    .update(
      version === "waitlist_sms_reconsent_v1" || version === "waitlist_sms_reconsent_v2"
        ? `${waitlistSmsReconsentWording("{studio}", "{number}")}\n--\n${waitlistSmsReconsentEmailLine("{studio}")}`
        : `${waitlistSmsReconsentWording("{studio}", "{number}")}\n--\n${waitlistSmsReconsentEmailLine("{studio}")}\n--\n${waitlistEmailOnlyWording("{studio}")}`,
    )
    .digest("hex");
describe("the re-consent wording cannot change under the same version", () => {
  it("the current version has a recorded fingerprint, and the wording still matches it", () => {
    expect(FINGERPRINTS[WAITLIST_SMS_RECONSENT_VERSION], `record a fingerprint for ${WAITLIST_SMS_RECONSENT_VERSION}`).toBeDefined();
    expect(fingerprint(), `the wording changed: bump WAITLIST_SMS_RECONSENT_VERSION and record the new fingerprint`).toBe(
      FINGERPRINTS[WAITLIST_SMS_RECONSENT_VERSION],
    );
  });
  it("every recorded version is distinct (a bumped version never reuses an old fingerprint)", () => {
    const values = Object.values(FINGERPRINTS);
    expect(new Set(values).size).toBe(values.length);
  });
});
