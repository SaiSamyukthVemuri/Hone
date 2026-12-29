import { replayPair } from "../../helpers/replay";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
type Row = Record<string, unknown>;
const st = vi.hoisted(() => ({ studio: {} as Record<string, unknown>, updates: [] as unknown[] }));
vi.mock("@/lib/supabase/queries", () => {
  const session = async () => ({ practitioner: { role: "owner" }, studio: st.studio });
  return { getCurrentPractitionerWithStudio: session, requirePractitionerWithStudio: session };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ update: (patch: Row) => ({ eq: async () => (st.updates.push(patch), { error: null }) }) }) }),
}));
vi.mock("@/components/pending-link", () => ({ PendingLink: ({ children }: { children: ReactNode }) => createElement("a", null, children) }));
import { setStudioSmsSettingsAction } from "@/app/(app)/settings/studio/sms-settings-actions";
import { setWaitlistTextsAction } from "@/app/(app)/settings/waitlist/texts-actions";
import StudioTextMessagesPage from "@/app/(app)/settings/studio/text-messages/page";
import { showTextsBeingPrepared } from "@/lib/sms/new-studio-texts";

const OFF = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false, send_waitlist_invitation_sms: false };
const studio = (created_at: unknown, over: Row = {}) => ({ id: "studio", created_at, ...OFF, ...over });
const EXISTING = "2026-12-22T23:59:59.999Z";
const NEW = "2026-12-23T00:00:00Z";
const REMINDERS = ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders"] as const;
const form = (values: Row) => {
  const f = new FormData();
  for (const [key, value] of Object.entries(values)) f.set(key, String(value));
  return f;
};
const reminders = (over: Row = {}) => form({ send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false, ...over });
const waitlist = (on: boolean) => form({ send_waitlist_invitation_sms: on });
const page = async () => renderToStaticMarkup(await StudioTextMessagesPage());
const REFUSED = { ok: false, error: "Text messages are being prepared for your studio. They can't be turned on yet." };

beforeEach(() => {
  st.updates.length = 0;
});

describe("a studio that exists today keeps its text switches exactly as they are", () => {
  it.each([EXISTING, "2026-05-01T09:30:00.123456+00:00"])("created %s: all four switch on and off, and the page shows them", async (created) => {
    st.studio = studio(created);
    for (const key of REMINDERS) expect(await setStudioSmsSettingsAction(reminders({ [key]: true }))).toEqual({ ok: true });
    expect(await setWaitlistTextsAction(waitlist(true))).toEqual({ ok: true });
    expect(await setStudioSmsSettingsAction(reminders())).toEqual({ ok: true });
    expect(await setWaitlistTextsAction(waitlist(false))).toEqual({ ok: true });
    expect(st.updates).toHaveLength(6);
    const html = await page();
    expect(html.match(/aria-pressed/g)).toHaveLength(3);
    expect(html).not.toContain("being prepared");
    expect(showTextsBeingPrepared(st.studio as never)).toBe(false);
  });
});

describe("a studio created after that waits for the texting release", () => {
  it("the page says so calmly and has no switch", async () => {
    st.studio = studio(NEW);
    const html = await page();
    expect(html).toContain("Text messages are being prepared for your studio. They can&#x27;t be turned on yet.");
    expect(html).toContain("Emails to your clients are not affected.");
    expect(html).not.toMatch(/aria-pressed|<button/);
  });
  it.each(REMINDERS)("the server refuses to turn on %s and writes nothing", async (key) => {
    st.studio = studio(NEW);
    expect(await setStudioSmsSettingsAction(reminders({ [key]: true }))).toEqual(REFUSED);
    expect(st.updates).toEqual([]);
  });
  it("the server refuses to turn on waitlist texts and writes nothing", async () => {
    st.studio = studio(NEW);
    expect(await setWaitlistTextsAction(waitlist(true))).toEqual(REFUSED);
    expect(st.updates).toEqual([]);
  });
  it.each([undefined, null, "", "soon"])("a creation time of %j counts as new", async (created) => {
    st.studio = studio(created);
    expect(await setWaitlistTextsAction(waitlist(true))).toEqual(REFUSED);
  });
  it("a switch that is already on stays visible and can be turned off, and no other can be turned on", async () => {
    st.studio = studio(NEW, { send_24h_sms_reminders: true });
    expect(await page()).toContain('aria-pressed="true"');
    expect(await setStudioSmsSettingsAction(reminders({ send_24h_sms_reminders: true, send_2h_sms_reminders: true }))).toEqual(REFUSED);
    expect(await setStudioSmsSettingsAction(reminders())).toEqual({ ok: true });
    expect(st.updates).toHaveLength(1);
  });
});

it("[seed 6713] repeated waitlist opt-in leaves the reminder switches untouched", async () => {
  st.studio = studio(EXISTING);
  expect(await replayPair(() => setWaitlistTextsAction(waitlist(true)))).toEqual([{ ok: true }, { ok: true }]);
  expect(st.updates.length).toBeGreaterThan(0);
  expect(Object.assign({}, st.studio, ...st.updates)).toEqual(studio(EXISTING, { send_waitlist_invitation_sms: true }));
});
