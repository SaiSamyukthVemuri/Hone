// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
type Row = { mode: string; updated_by: string | null; updated_at: string | null; studio_id: string | null; studio_name: string | null; added_by: string | null; added_at: string | null };
const DB = vi.hoisted(() => ({ rows: {} as Record<string, unknown>, reads: [] as string[], admin: 0, studiosFail: false }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { DB.admin += 1; } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_key: string }) => {
      if (fn !== "list_platform_rollout") throw new Error(`unexpected ${fn}`);
      DB.reads.push(args.p_key);
      const r = DB.rows[args.p_key];
      if (r === "error") return { data: null, error: { message: "boom" } };
      if (r === "throw") throw new Error("network");
      return { data: r ?? [], error: null };
    },
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "op@example.invalid", user_metadata: { full_name: "Op" } } } }) } },
    from: () => ({ select: () => ({ order: () => ({ limit: async () => DB.studiosFail ? { data: null, error: { message: "boom" } } : ({ data: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Studio A" }, { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Studio B" }], error: null }) }) }) }),
  }),
}));
const { default: RolloutsPage } = await import("@/app/admin/rollouts/page");
const row = (mode: string, studio?: [string, string]): Row => ({ mode, updated_by: "11111111-1111-4111-8111-111111111111", updated_at: "2026-12-01T00:00:00Z", studio_id: studio?.[0] ?? null, studio_name: studio?.[1] ?? null, added_by: studio ? "11111111-1111-4111-8111-111111111111" : null, added_at: studio ? "2026-12-02T00:00:00Z" : null });
async function render(sp: Record<string, string> = {}): Promise<Document> {
  const html = renderToStaticMarkup(await RolloutsPage({ searchParams: Promise.resolve(sp) }));
  return new DOMParser().parseFromString(html, "text/html");
}
const section = (doc: Document, key: string) => doc.querySelector(`[data-rollout-key="${key}"]`);
const modeOptions = (el: Element | null) => [...(el?.querySelectorAll('select[name="mode"] option') ?? [])].map((o) => (o as HTMLOptionElement).value);
beforeEach(() => {
  DB.rows = { charting_new_view_xcell: [row("pilot", ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Studio A"])], machine_switches: [row("off")] };
  DB.reads = [];
  DB.admin = 0;
  DB.studiosFail = false;
});
describe("/admin/rollouts shows every allow-listed rollout", () => {
  it("checks the operator first, then reads exactly the allow-listed keys", async () => {
    await render();
    expect(DB.admin).toBe(1);
    expect(DB.reads).toEqual(["charting_new_view_xcell", "machine_switches", "studio_taxes", "intake_customization"]);
  });
  it("the charting rollout renders as before: its title, current mode, Off/Pilot/All with the confirm phrase, its pilot studios and the add list", async () => {
    const doc = await render();
    const el = section(doc, "charting_new_view_xcell");
    expect(el?.querySelector("h2")?.textContent).toBe("xCell MultiPlex and New view rollout");
    expect(el?.querySelector('[data-testid="rollout-mode"]')?.textContent).toBe("pilot");
    expect(modeOptions(el)).toEqual(["off", "pilot", "all"]);
    expect(el?.querySelector('input[name="confirm"]')).not.toBeNull();
    expect(el?.textContent).toContain("To choose All, type ALL STUDIOS");
    expect(el?.textContent).toContain("Studio A");
    expect([...(el?.querySelectorAll('select[name="studioId"] option') ?? [])].map((o) => o.textContent)).toEqual(["Choose a studio", "Studio B"]);
    for (const form of el?.querySelectorAll("form") ?? []) expect((form.querySelector('input[name="key"]') as HTMLInputElement | null)?.value).toBe("charting_new_view_xcell");
  });
  it("the Machines rollout offers only Off and Pilot, and no confirm phrase for All", async () => {
    const el = section(await render(), "machine_switches");
    expect(el?.querySelector('[data-testid="rollout-mode"]')?.textContent).toBe("off");
    expect(modeOptions(el)).toEqual(["off", "pilot"]);
    expect(el?.querySelector('input[name="confirm"]')).toBeNull();
    for (const form of el?.querySelectorAll("form") ?? []) expect((form.querySelector('input[name="key"]') as HTMLInputElement | null)?.value).toBe("machine_switches");
    expect(el?.querySelectorAll("form").length).toBe(2);
  });
  it("before 0435 is applied the Machines row does not exist: it says so, offers no controls, and the charting rollout still works", async () => {
    DB.rows.machine_switches = [];
    const doc = await render();
    const el = section(doc, "machine_switches");
    expect(el?.textContent).toContain("Not available yet (migration pending)");
    expect(el?.querySelectorAll("form, select, button, input").length).toBe(0);
    expect(modeOptions(section(doc, "charting_new_view_xcell"))).toEqual(["off", "pilot", "all"]);
  });
  it("a failed read of one rollout shows its error, nothing as on, and never fails the page", async () => {
    DB.rows.machine_switches = "throw";
    DB.rows.charting_new_view_xcell = "error";
    const doc = await render();
    for (const key of ["charting_new_view_xcell", "machine_switches"]) {
      const el = section(doc, key);
      expect(el?.querySelector('[role="alert"]')?.textContent, key).toContain("could not be read");
      expect(el?.querySelectorAll("form").length, key).toBe(0);
    }
  });
  it("a failed studio list says so instead of showing an empty list, and the rest of the page still renders", async () => {
    DB.studiosFail = true;
    const doc = await render();
    expect(doc.querySelector('[data-testid="rollout-studios-error"]')?.textContent).toContain("The studio list could not be read");
    expect(modeOptions(section(doc, "charting_new_view_xcell"))).toEqual(["off", "pilot", "all"]);
  });
});

it("offers tax availability and emergency Off without studio enrollment", async () => {
  DB.rows.studio_taxes = [row("off")];
  const el = section(await render(), "studio_taxes");
  expect(modeOptions(el)).toEqual(["off", "all"]);
  expect(el?.querySelector('[name="confirm"]')).toBeTruthy();
  expect(el?.querySelector('[name="studioId"]')).toBeNull();
});
