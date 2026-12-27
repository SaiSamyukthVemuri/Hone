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
  DB.rows = { front_desk: [row("pilot", ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Studio A"])] };
  DB.reads = [];
  DB.admin = 0;
  DB.studiosFail = false;
});
describe("/admin/rollouts shows every allow-listed rollout", () => {
  it("checks the operator first, then reads exactly the allow-listed key", async () => {
    await render();
    expect(DB.admin).toBe(1);
    expect(DB.reads).toEqual(["front_desk"]);
  });
  it("shows no switch for what every studio has since 0575", async () => {
    const doc = await render();
    for (const key of ["charting_new_view_xcell", "machine_switches", "studio_taxes"]) expect(section(doc, key), key).toBeNull();
  });
  it("Front Desk shows its mode, Off and Pilot, no phrase for All, its pilot studios and the add list", async () => {
    const el = section(await render(), "front_desk");
    expect(el?.querySelector("h2")?.textContent).toBe("Front Desk");
    expect(el?.querySelector('[data-testid="rollout-mode"]')?.textContent).toBe("pilot");
    expect(modeOptions(el)).toEqual(["off", "pilot"]);
    expect(el?.querySelector('input[name="confirm"]')).toBeNull();
    expect(el?.textContent).toContain("Studio A");
    expect([...(el?.querySelectorAll('select[name="studioId"] option') ?? [])].map((o) => o.textContent)).toEqual(["Choose a studio", "Studio B"]);
    expect(el?.querySelectorAll("form").length).toBe(3);
    for (const form of el?.querySelectorAll("form") ?? []) expect((form.querySelector('input[name="key"]') as HTMLInputElement | null)?.value).toBe("front_desk");
  });
  it("while its row does not exist it says so and offers no controls", async () => {
    DB.rows.front_desk = [];
    const el = section(await render(), "front_desk");
    expect(el?.textContent).toContain("Not available yet (migration pending)");
    expect(el?.querySelectorAll("form, select, button, input").length).toBe(0);
  });
  it.each(["throw", "error"])("a failed read (%s) shows its error, nothing as on, and never fails the page", async (how) => {
    DB.rows.front_desk = how;
    const el = section(await render(), "front_desk");
    expect(el?.querySelector('[role="alert"]')?.textContent).toContain("could not be read");
    expect(el?.querySelectorAll("form").length).toBe(0);
  });
  it("a failed studio list says so instead of showing an empty list, and the rest of the page still renders", async () => {
    DB.studiosFail = true;
    const doc = await render();
    expect(doc.querySelector('[data-testid="rollout-studios-error"]')?.textContent).toContain("The studio list could not be read");
    expect(modeOptions(section(doc, "front_desk"))).toEqual(["off", "pilot"]);
  });
});
