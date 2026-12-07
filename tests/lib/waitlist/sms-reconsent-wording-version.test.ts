import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  WAITLIST_SMS_RECONSENT_VERSION,
  waitlistSmsReconsentEmailLine,
  waitlistSmsReconsentWording,
} from "@/lib/waitlist/sms-reconsent-copy";

// HON-93 / 0428 (Privacy addendum F.4). 0428 stores the exact wording with its version, and the page refuses a submit whose rendered
// version is not the current one. A wording change under an unchanged version would let two different texts share one version in the
// evidence. Change the text -> bump WAITLIST_SMS_RECONSENT_VERSION -> add its fingerprint here. Never edit an existing row.
const FINGERPRINTS: Record<string, string> = {
  // PLACEHOLDER wording (D.3.1), NOT FINAL, pending copy approval.
  waitlist_sms_reconsent_v1: "3ab7627cf211480055ff6d3c5e1854404173efd3ccd3bf8ce0d8a71800bba4be",
  // v2 (Sam, 7 Dec 2026): names the studio AND its sending number. Still PLACEHOLDER wording, pending copy approval.
  waitlist_sms_reconsent_v2: "c5db1d683d21a2e330bd558102f0374321377e9b1fdc229ceb730de65be44b94",
};

const fingerprint = () =>
  createHash("sha256")
    .update(`${waitlistSmsReconsentWording("{studio}", "{number}")}\n--\n${waitlistSmsReconsentEmailLine("{studio}")}`)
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
