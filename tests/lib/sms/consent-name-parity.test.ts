import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmSmsConsentRequest, loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { client, emailedLink, fakeAdmin, NOW, requestEnvironment, STUDIO as BASE_STUDIO } from "./consent-request-fixture";
import { appointmentSmsConsentWording, appointmentSmsHelpReply, smsConsentShown } from "@/lib/sms/appointment-sms-copy";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";

// The name and approved wording both depend on the account recorded for this studio.
vi.unmock("@/lib/sms/sender-account-read");

const STUDIO = { ...BASE_STUDIO, name: "Maple Electrolysis and Laser Studio" };
const CONFIRMED = "Maple Texts";
beforeEach(requestEnvironment);
afterEach(() => { vi.unstubAllEnvs(); });

async function everySurface(identityName: string | null) {
  const db = fakeAdmin({ client: client(), studio: STUDIO, identityName });
  const { token, emails } = await emailedLink(db);
  const page = await loadSmsConsentRequest(db, token, NOW);
  if (!page.ok) throw new Error("Expected a current link");
  expect(await confirmSmsConsentRequest(db, token, { ticked: true, shown: smsConsentShown(page.text) }, NOW)).toEqual({ ok: true });
  const recorded = db.writes.map((row) => ({ wordingText: row.p_wording_text }));
  const sends = await resolveStudioSmsName(db, STUDIO);
  const help = await resolveHelpReplyStudio(db, "+16045550100");
  return { emails, page, recorded, sends, help };
}
describe("one name from agreement to text", () => {
  it("a confirmed texting name different from studios.name: the request email, the consent page, the recorded wording, the texts and HELP all use it", async () => {
    const r = await everySurface(CONFIRMED);
    expect(r.emails).toHaveLength(1);
    expect(r.emails[0].studioIdentity?.displayName).toBe(CONFIRMED);
    expect(r.emails[0].text).toContain(`${CONFIRMED} would like to send you appointment confirmations`);
    expect(r.page).toMatchObject({ ok: true, studioDisplayName: CONFIRMED });
    expect(r.recorded).toEqual([expect.objectContaining({ wordingText: appointmentSmsConsentWording(CONFIRMED) })]);
    expect(r.sends).toBe(CONFIRMED);
    expect(r.help!.studioName).toBe(CONFIRMED);
    expect(appointmentSmsHelpReply(r.help!)).toContain(CONFIRMED);
    expect(JSON.stringify(r)).not.toContain(STUDIO.name);
  });
  it("no confirmed name: every surface keeps today's studios.name", async () => {
    const r = await everySurface(null);
    expect(r.emails[0].studioIdentity?.displayName).toBe(STUDIO.name);
    expect(r.page).toMatchObject({ ok: true, studioDisplayName: STUDIO.name });
    expect(r.recorded).toEqual([expect.objectContaining({ wordingText: appointmentSmsConsentWording(STUDIO.name) })]);
    expect(r.sends).toBe(STUDIO.name);
    expect(r.help!.studioName).toBe(STUDIO.name);
  });
});
describe("no consent path names the sender without the resolver (source guard)", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("only HELP's fallback calls studioSmsDisplayName directly; every consent path calls resolveStudioSmsName", () => {
    const callers = execSync("git grep -l -e 'studioSmsDisplayName(' -- 'app/**' 'lib/**' 'components/**' || true", { encoding: "utf8" })
      .trim().split("\n").filter(Boolean).filter((f) => f !== "lib/sms/studio-display-name.ts").sort();
    expect(callers).toEqual(["lib/sms/help-reply-studio.ts"]);
    for (const f of ["app/book/[slug]/page.tsx", "app/book/[slug]/actions.ts", "lib/sms/consent-request.ts", "lib/sms/shared-number-hold.ts"]) {
      expect(read(f), f).toMatch(/\bresolveStudioSmsName\(/);
    }
  });
  it("the booking box and the stored wording use the SAME resolved name", () => {
    const page = read("app/book/[slug]/page.tsx");
    expect(page).toContain("smsWordingShown(admin, studio.id, resolveStudioSmsName(admin, studio))");
    expect(page).toContain("readBookingSmsOffer(admin, studio.id, wording, scope)");
    expect(page).toContain("smsConsentText={smsWording.offered ? smsWording.consent : null}");
    const actions = read("app/book/[slug]/actions.ts");
    expect(actions).toContain("smsConsentTextSeen(formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await resolveStudioSmsName(admin, studio))");
    expect(actions).toContain("matchingScopedText(availability, formData.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD), await confirmedPilotName(admin, studio.id))");
    expect(actions).toContain("wordingText: smsConsentWording(smsTextSeen),");
  });
});
