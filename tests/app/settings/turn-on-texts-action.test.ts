import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ current: vi.fn(), admin: vi.fn(), rpc: vi.fn(), offered: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { rpc: m.rpc }; } }));
vi.mock("@/lib/sms/texting-overview-read", () => ({ ownerCanTurnOnTexts: m.offered }));
import { TextsToTurnOn } from "@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn";
import { turnOnTextsAction } from "@/app/(app)/settings/integrations/text-messaging/turn-on-actions";
import { TURN_ON_TEXTS } from "@/lib/sms/shared-texting";

beforeEach(() => {
  vi.clearAllMocks();
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: { id: "studio-1" } });
  m.offered.mockResolvedValue(true);
  m.rpc.mockResolvedValue({ data: "turned_on", error: null });
});

it("records the session's own studio and owner with exactly the words the page shows", async () => {
  expect(await turnOnTextsAction()).toEqual({ message: null });
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith("turn_on_shared_texting", {
    p_studio_id: "studio-1", p_owner_user_id: "user-1", p_version: TURN_ON_TEXTS.version, p_words: [...TURN_ON_TEXTS.lines, TURN_ON_TEXTS.agreement].join(" "),
  });
});
it.each([[{ role: "practitioner", user_id: "user-2" }], [{ role: "owner", user_id: null }]])("%j is refused before any service-role client exists", async (practitioner) => {
  m.current.mockResolvedValue({ practitioner, studio: { id: "studio-1" } });
  expect((await turnOnTextsAction()).message).toBe("Only the studio owner can turn on texts.");
  expect(m.admin).not.toHaveBeenCalled();
});
it("a studio that is offered nothing, such as the one on Hone's list, writes nothing", async () => {
  m.offered.mockResolvedValue(false);
  expect((await turnOnTextsAction()).message).toContain("Nothing changed");
  expect(m.rpc).not.toHaveBeenCalled();
});
it("a second press is no error, and every refusal says that emails go on or what to do", async () => {
  m.rpc.mockResolvedValue({ data: "on", error: null });
  expect(await turnOnTextsAction()).toEqual({ message: null });
  for (const [data, said] of [["no_plan", /emails still go out/], ["not_open", /emails still go out/], ["paused", /Contact Hone support/], ["own_number", /its own number/], ["surprise", /Try again/]] as const) {
    m.rpc.mockResolvedValue({ data, error: null });
    expect((await turnOnTextsAction()).message, data).toMatch(said);
  }
});
it("the line on the setup and Settings pages shows only while the owner can use its button", async () => {
  expect(await TextsToTurnOn({ studioId: "studio-1" })).not.toBeNull();
  m.offered.mockResolvedValue(false);
  expect(await TextsToTurnOn({ studioId: "studio-1" })).toBeNull();
  m.offered.mockRejectedValue(new Error("down"));
  expect(await TextsToTurnOn({ studioId: "studio-1" })).toBeNull();
});

it("a missing client configuration leaves the Settings and setup pages usable with no texting offer", async () => {
  m.admin.mockImplementationOnce(() => { throw new Error("unavailable"); });
  expect(await TextsToTurnOn({ studioId: "studio-1" })).toBeNull();
  expect(m.offered).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
});
