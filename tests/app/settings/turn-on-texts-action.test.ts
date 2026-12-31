import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ current: vi.fn(), policy: vi.fn(), admin: vi.fn(), rpc: vi.fn(), offered: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current, requirePractitionerWithStudio: m.current }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { rpc: m.rpc }; } }));
vi.mock("@/lib/sms/texting-overview-read", () => ({ ownerCanTurnOnTexts: m.offered }));
vi.mock("@/lib/sms/canadian-enrollment", async (load) => ({ ...(await load<object>()), readCanadianEnrollment: m.policy }));
import { CANADIAN_ENROLLMENT } from "@/lib/sms/canadian-enrollment-copy";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { canadianOffer } from "@/app/(app)/settings/integrations/text-messaging/canadian-offer";
import { TextsToTurnOn } from "@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn";
import { turnOnTextsAction } from "@/app/(app)/settings/integrations/text-messaging/turn-on-actions";
import { CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";

const studio = { id: "11111111-1111-4111-8111-111111111111", send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: true };
const owner = "22222222-2222-4222-8222-222222222222";
const practitioner = { role: "owner", user_id: owner, studio_id: studio.id, active: true };
const legacy = { mode: "legacy", revision: "33333333-3333-4333-8333-333333333333", state: "off" } as const;
const managed = { ...legacy, mode: "controlled" } as const;
const issued = canadianOffer(studio, owner, legacy);
const fresh = canadianOffer(studio, owner, managed);
vi.unmock("@/lib/sms/studio-allowlist");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "");
  m.policy.mockResolvedValue(legacy);
  m.current.mockResolvedValue({ practitioner, studio });
  m.offered.mockResolvedValue(true);
  m.rpc.mockResolvedValue({ data: "turned_on", error: null });
});

afterEach(() => vi.unstubAllEnvs());

it("records the session's own studio and owner with exactly the words the page shows", async () => {
  expect(await turnOnTextsAction(issued.proof)).toEqual({ message: null });
  expect(issued.selected).toEqual(["2-hour reminders"]);
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith("enroll_canadian_texting", {
    p_studio_id: studio.id, p_owner_user_id: owner, p_expected_revision: legacy.revision,
    p_expected_settings: { confirmation: false, day: false, hours: true, waitlist: false },
    p_version: "shared_texting_agreement_v3", p_words: [...CANADIAN_OPENING.lines, CANADIAN_OPENING.agreement].join(" "),
  });
});
it.each([[{ role: "practitioner", user_id: "user-2" }], [{ role: "owner", user_id: null }]])("%j is refused before any service-role client exists", async (practitioner) => {
  m.current.mockResolvedValue({ practitioner: { ...practitioner, active: true, studio_id: studio.id }, studio });
  expect((await turnOnTextsAction(issued.proof)).message).toBe("Only the studio owner can turn on texts.");
  expect(m.admin).not.toHaveBeenCalled();
});
it("a studio that is offered nothing, such as the one on Hone's list, writes nothing", async () => {
  m.offered.mockResolvedValue(false);
  expect((await turnOnTextsAction(issued.proof)).message).toContain("Nothing changed");
  expect(m.rpc).not.toHaveBeenCalled();
});
it("a second press is no error, and each refusal explains unchanged settings or what to do", async () => {
  m.rpc.mockResolvedValue({ data: "on", error: null });
  expect(await turnOnTextsAction(issued.proof)).toEqual({ message: null });
  for (const [data, said] of [
    ["no_plan", /Texts come with a Hone plan\. Nothing changed in your text or email settings\./],
    ["not_open", /Texts aren't open for your studio right now\. Nothing changed in your text or email settings\./],
    ["paused", /Contact Hone support/], ["own_number", /its own number/], ["surprise", /Try again/],
  ] as const) {
    m.rpc.mockResolvedValue({ data, error: null });
    const { message } = await turnOnTextsAction(issued.proof);
    expect(message, data).toMatch(said);
    expect(message, data).not.toContain("emails still go out");
  }
});

it.each(["no_plan", "not_open"])("a managed %s refusal never promises a disabled email reminder", async (state) => {
  m.current.mockResolvedValue({ practitioner, studio: { ...studio, send_24h_reminders: false, send_2h_reminders: false } });
  m.policy.mockResolvedValue({ ...managed, state });
  const { message } = await turnOnTextsAction(fresh.proof);
  expect(message).toContain("Nothing changed in your text or email settings.");
  expect(message).not.toContain("emails still go out");
  expect(m.rpc).not.toHaveBeenCalled();
});
it("the line on the setup and Settings pages shows only while the owner can use its button", async () => {
  expect(await TextsToTurnOn({ studioId: studio.id })).not.toBeNull();
  m.offered.mockResolvedValue(false);
  expect(await TextsToTurnOn({ studioId: studio.id })).toBeNull();
  m.offered.mockRejectedValue(new Error("down"));
  expect(await TextsToTurnOn({ studioId: studio.id })).toBeNull();
});

it("a missing client configuration leaves the Settings and setup pages usable with no texting offer", async () => {
  m.admin.mockImplementationOnce(() => { throw new Error("unavailable"); });
  expect(await TextsToTurnOn({ studioId: studio.id })).toBeNull();
  expect(m.offered).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
});

it.each(["controlled", "general"] as const)("records the exact %s offer for the current active owner", async (mode) => {
  const policy = { ...managed, mode };
  m.policy.mockResolvedValue(policy);
  const offer = canadianOffer(studio, owner, policy);
  expect(offer.selected).toEqual(["2-hour reminders"]);
  expect(JSON.stringify(offer)).not.toContain(owner);
  expect(JSON.stringify(offer)).not.toContain(studio.id);
  expect(await turnOnTextsAction(offer.proof)).toEqual({ message: null });
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith("enroll_canadian_texting", {
    p_owner_user_id: owner, p_studio_id: studio.id, p_expected_revision: policy.revision,
    p_expected_settings: { confirmation: false, day: false, hours: true, waitlist: false },
    p_version: CANADIAN_ENROLLMENT.version, p_words: [...CANADIAN_ENROLLMENT.lines, CANADIAN_ENROLLMENT.agreement].join(" "),
  });
});

it.each(["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders", "send_waitlist_invitation_sms"] as const)(
  "a legacy invitation must be reviewed again after changing %s", async key => {
    const changed = { ...studio, [key]: key !== "send_2h_sms_reminders" };
    expect((await turnOnTextsAction(canadianOffer(changed, owner, legacy).proof)).message).toContain("offer has changed");
    expect(m.rpc).not.toHaveBeenCalled();
  },
);

it("refuses a switched owner, studio, revision, mode, selection or missing proof before writing", async () => {
  m.policy.mockResolvedValue(managed);
  const other = "44444444-4444-4444-8444-444444444444";
  for (const proof of [
    "", "0".repeat(64), issued.proof, canadianOffer(studio, other, managed).proof,
    canadianOffer({ ...studio, id: other }, owner, managed).proof,
    canadianOffer(studio, owner, { ...managed, revision: other }).proof,
    canadianOffer({ ...studio, send_confirmation_sms: true }, owner, managed).proof,
  ]) expect((await turnOnTextsAction(proof)).message).toContain("offer has changed");
  m.current.mockResolvedValueOnce({ practitioner: { ...practitioner, active: false }, studio });
  expect((await turnOnTextsAction(fresh.proof)).message).toContain("Only the studio owner");
  m.current.mockRejectedValueOnce(new IdentityRefusalError("studio-switched", "internal", "Hidden studio"));
  expect((await turnOnTextsAction(fresh.proof)).message).toContain("offer has changed");
  expect(m.rpc).not.toHaveBeenCalled();
});

it("never guesses legacy after a failed read or sends twice after an interrupted receipt", async () => {
  m.policy.mockResolvedValue(null);
  expect(await TextsToTurnOn({ studioId: studio.id })).toBeNull();
  expect((await turnOnTextsAction(fresh.proof)).message).toContain("Reload");
  expect(m.rpc).not.toHaveBeenCalled();
  m.policy.mockResolvedValue(managed);
  m.rpc.mockRejectedValueOnce(new Error("internal details"));
  expect((await turnOnTextsAction(fresh.proof)).message).toContain("Reload");
  m.policy.mockResolvedValue({ ...managed, state: "on" });
  expect(await turnOnTextsAction(fresh.proof)).toEqual({ message: null });
  expect(m.rpc).toHaveBeenCalledTimes(1);
});

it("the command's late change refusal never retries on the legacy route", async () => {
  m.policy.mockResolvedValue(managed);
  m.rpc.mockResolvedValue({ data: "changed", error: null });
  expect((await turnOnTextsAction(fresh.proof)).message).toContain("offer has changed");
  expect(m.rpc).toHaveBeenCalledTimes(1);
  expect(m.rpc.mock.calls[0][0]).toBe("enroll_canadian_texting");
});
