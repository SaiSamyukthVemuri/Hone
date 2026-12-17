import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}
const CARD = read("app/(app)/clients/[id]/intake/IntakeResendCard.tsx");
const CARD_CODE = codeOnly(CARD);
const PAGE = read("app/(app)/clients/[id]/intake/page.tsx");
const REISSUE = read("app/(app)/clients/[id]/intake/IntakeReissueCard.tsx");
const REISSUE_CODE = codeOnly(REISSUE);
const OVERVIEW = read("app/(app)/clients/[id]/page.tsx");
describe("Resend intake link CTA wiring (PR #293)", () => {
  it("the card exposes a 'Resend intake link' control", () => {
    expect(CARD).toMatch(/Resend intake link/);
  });
  it("the primary CTA calls the existing resendIntakeEmailAction (same row → keeps answers)", () => {
    expect(CARD).toMatch(/resendIntakeEmailAction/);
    expect(CARD).toMatch(/intakeId/);
    expect(CARD).toMatch(/fd\.set\("intake_id", intakeId\)/);
  });
  it("does NOT call requestIntakeUpdateAction (would start a new blank intake)", () => {
    expect(CARD_CODE).not.toMatch(/requestIntakeUpdateAction/);
  });
  it("provides a Copy link fallback via the existing getIntakeLinkAction", () => {
    expect(CARD).toMatch(/getIntakeLinkAction/);
    expect(CARD).toMatch(/Copy link/);
  });
  it("copy says saved answers are kept and links expire after 14 days", () => {
    expect(CARD).toMatch(/keeps any answers they/);
    expect(CARD).toMatch(/Links expire after 14 days/);
  });
  it("uses the approved generic success and error copy", () => {
    expect(CARD).toMatch(/Intake link sent\./);
    expect(CARD).toMatch(/Could not send the intake link\. Please try again\./);
  });
  it("no-email state disables resend and points to Copy link", () => {
    expect(CARD).toMatch(/disabled=\{isPending \|\| !clientHasEmail\}/);
    expect(CARD).toMatch(/No email on file\. Use Copy link to share it manually\./);
  });
  it("shows the best-effort 'previous link may have expired' hint", () => {
    expect(CARD).toMatch(/The previous link may have expired\./);
  });
  it("adds no token/PII logging (no console / ops-alert in the card)", () => {
    expect(CARD).not.toMatch(/console\./);
    expect(CARD).not.toMatch(/recordOpsAlert/);
  });
});
describe("Health & Forms tab renders the resend CTA for in-progress intakes (PR #293)", () => {
  it("imports and renders IntakeResendCard", () => {
    expect(PAGE).toMatch(/import \{ IntakeResendCard \} from "\.\/IntakeResendCard"/);
    expect(PAGE).toMatch(/<IntakeResendCard/);
  });
  it("only renders it when the intake is in_progress, on the same row", () => {
    expect(PAGE).toMatch(/intake\.status === "in_progress" &&\s*\(\s*<IntakeResendCard/);
    expect(PAGE).toMatch(/intakeId=\{intake\.id\}/);
  });
  it("computes the may-have-expired hint from the shared 14-day TTL constant", () => {
    expect(PAGE).toMatch(/INTAKE_LINK_TTL_DAYS/);
    expect(PAGE).toMatch(/linkMaybeExpired=/);
  });
});
describe("overview Health & Forms card renders the resend CTA for in-progress intake (PR #293 follow-up)", () => {
  // The Health & Forms block moved from page.tsx into the HealthTab component; page.tsx mounts it.
  const HEALTH = read("app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx");
  it("the Health tab imports IntakeResendCard + INTAKE_LINK_TTL_DAYS", () => {
    expect(HEALTH).toMatch(
      /import \{ IntakeResendCard \} from "\.\.\/\.\.\/intake\/IntakeResendCard"/,
    );
    expect(HEALTH).toMatch(/import \{ INTAKE_LINK_TTL_DAYS \} from "@\/lib\/intake\/queries"/);
    expect(OVERVIEW).toMatch(/import \{ HealthTab \} from "\.\/_profile\/tabs\/HealthTab"/);
  });
  it("renders <IntakeResendCard> inside the in_progress Health intake branch", () => {
    const inProg = HEALTH.indexOf('{intake?.status === "in_progress" && (');
    expect(inProg).toBeGreaterThan(-1);
    const end = HEALTH.indexOf("</ProfilePanel>", inProg);
    expect(end).toBeGreaterThan(inProg);
    expect(HEALTH.slice(inProg, end)).toMatch(/<IntakeResendCard/);
    expect(HEALTH.slice(0, inProg)).not.toMatch(/<IntakeResendCard/);
  });
  it("wires the card to the same intake (intake.id) and the client's email", () => {
    expect(HEALTH).toMatch(/intakeId=\{intake\.id\}/);
    expect(HEALTH).toMatch(/clientHasEmail=\{clientHasEmail\}/);
    expect(OVERVIEW).toMatch(/<HealthTab[\s\S]*?clientHasEmail=\{!!client\.email\}[\s\S]*?intake=\{intake\}/);
  });
  it("computes linkMaybeExpired from INTAKE_LINK_TTL_DAYS + intake.started_at", () => {
    expect(HEALTH).toMatch(/linkMaybeExpired=\{nowMs - new Date\(intake\.started_at\)\.getTime\(\) > INTAKE_LINK_TTL_DAYS \* 24/);
    expect(OVERVIEW).toMatch(/const visitNowMs = Date\.now\(\);/);
    expect(OVERVIEW).toMatch(/<HealthTab[\s\S]*?nowMs=\{visitNowMs\}/);
  });
  it("surfaces the CTA on the overview tab, not ONLY the dedicated /intake page", () => {
    expect(HEALTH).toMatch(/<IntakeResendCard/);
    expect(OVERVIEW).toMatch(/<HealthTab/);
    expect(PAGE).toMatch(/<IntakeResendCard/);
  });
});
describe("the new-form card is relabeled as clearly secondary (PR #293)", () => {
  it("is titled 'Send a new intake form', no longer 'Request intake update'", () => {
    expect(REISSUE).toMatch(/Send a new intake form/);
    expect(REISSUE_CODE).not.toMatch(/Request intake update/);
  });
  it("its helper points back to Resend intake link for an already-started form", () => {
    expect(REISSUE).toMatch(/Use Resend intake link if the\s+client already started this form\./);
  });
  it("still creates a new intake via requestIntakeUpdateAction (unchanged backend)", () => {
    expect(REISSUE).toMatch(/requestIntakeUpdateAction/);
  });
});
