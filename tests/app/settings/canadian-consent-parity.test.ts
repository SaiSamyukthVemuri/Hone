import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextsToTurnOn } from "@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn";
import { TextingSettingsCard } from "@/app/(app)/settings/integrations/text-messaging/TextingSettingsCard";
import { canadianOffer } from "@/app/(app)/settings/integrations/text-messaging/canadian-offer";
import { turnOnTextsAction } from "@/app/(app)/settings/integrations/text-messaging/turn-on-actions";
import { textingSetupView } from "@/lib/sms/texting-setup-view";

const m = vi.hoisted(() => ({ current: vi.fn(), rpc: vi.fn(), write: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: m.current, getCurrentPractitionerWithStudio: m.current }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => "CA" }));
vi.mock("@/app/(app)/settings/studio/sms-settings-actions", () => ({ setStudioSmsSettingsAction: vi.fn() }));
vi.mock("@/app/(app)/settings/waitlist/texts-actions", () => ({ setWaitlistTextsAction: vi.fn() }));
vi.unmock("@/lib/sms/studio-allowlist");

const studioId = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const revision = "33333333-3333-4333-8333-333333333333";
const practitioner = { role: "owner", active: true, user_id: owner, studio_id: studioId };
const emails = { send_confirmation_emails: false, send_24h_reminders: false, send_2h_reminders: false };
const texts = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false, send_waitlist_invitation_sms: true };
const studio = { id: studioId, ...emails, ...texts };

function offer(mode: "legacy" | "controlled" | "general") {
  const policy = { mode, revision, state: "off" } as const;
  m.rpc.mockImplementation(async (name: string, args: unknown) => {
    if (name === "shared_texting_state") return { data: [{ state: "off", by_itself: false }], error: null };
    if (name === "canadian_enrollment_state") return { data: { studio_id: studioId, ...policy }, error: null };
    return m.write(name, args);
  });
  return policy;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "44444444-4444-4444-8444-444444444444");
  m.current.mockResolvedValue({ practitioner, studio });
  m.write.mockResolvedValue({ data: "turned_on", error: null });
});
afterEach(() => vi.unstubAllEnvs());

it.each(["controlled", "general"] as const)("the %s offer shows only the existing waitlist choice and records v2", async mode => {
  const policy = offer(mode);
  const html = renderToStaticMarkup(await TextsToTurnOn({ studioId }));
  expect(html).toContain("Your current choices are Waitlist notifications.");
  expect(html).toContain("Your current text and email settings stay the same.");
  expect(html).not.toContain("Everyone else keeps getting email.");
  expect(m.write).not.toHaveBeenCalled();
  expect(await turnOnTextsAction(canadianOffer(studio, owner, policy).proof)).toEqual({ message: null });
  expect(m.write).toHaveBeenCalledExactlyOnceWith("enroll_canadian_texting", expect.objectContaining({
    p_studio_id: studioId, p_expected_revision: revision, p_version: "shared_texting_agreement_v2",
    p_words: expect.stringContaining("Waitlist texts require a separate personal choice."),
  }));
});

it("an existing unlisted studio with email off never gets a promise of email on a fresh legacy offer", async () => {
  offer("legacy");
  const html = renderToStaticMarkup(await TextsToTurnOn({ studioId }));
  expect(m.rpc).toHaveBeenCalledWith("canadian_enrollment_state", { p_studio_id: studioId });
  expect(html).not.toContain("Everyone else keeps getting email.");
  expect(m.write).not.toHaveBeenCalled();
});

it("an earlier legacy review cannot restore a 24-hour reminder the owner subsequently turned off", async () => {
  const policy = offer("legacy");
  const original = { ...studio, send_24h_sms_reminders: true };
  const reviewed = canadianOffer(original, owner, policy);
  const reply = await turnOnTextsAction(reviewed.proof);
  expect(m.write).not.toHaveBeenCalled();
  expect(reply.message).toBeTruthy();
});

it("the listed shared sender never receives an enrollment prompt or a new agreement", async () => {
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", studioId);
  offer("legacy");
  expect(await TextsToTurnOn({ studioId })).toBeNull();
  expect(m.rpc).not.toHaveBeenCalled();
});

it.each(["day", "month"] as const)("a metered waitlist-only studio at its %s limit cannot rely on disabled appointment email", limit => {
  const view = textingSetupView({
    country: "CA", shared: "on", sender: null, route: { kind: "none" }, delivery: "live", approval: "pending",
    pause: "not_paused", carrierReason: null, switches: texts, limit,
  }, { ownNumberOpen: false, carrierFormOpen: false, resume: null });
  if (view.kind !== "ready") throw new Error("Missing shared limit view");
  const html = renderToStaticMarkup(createElement(TextingSettingsCard, {
    studioId, status: view.texting, number: view.number, initial: texts, emails, shared: true, offOnly: true,
  }));
  expect(html).toContain('data-texting-status="limit_' + limit + '"');
  expect(html).toContain("You can turn off saved text settings");
  expect(html).not.toContain("Emails still go out.");
});
