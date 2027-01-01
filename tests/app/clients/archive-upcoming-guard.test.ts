// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  reply: { data: [], count: 0, error: null } as { data: unknown; count: number | null; error: unknown },
  filters: {} as Record<string, unknown>,
  writes: [] as string[],
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit/governed-writes", () => ({ recordClientArchiveAudit: async () => ({ error: null }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "actor-A", role: "owner", active: true }, studio: { id: "studio-A" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: () => {
        const filters: Record<string, unknown> = { table };
        const q = {
          eq: (k: string, v: unknown) => { filters[k] = v; return q; },
          gt: (k: string, v: unknown) => { filters[`after:${k}`] = v; return q; },
          order: () => q,
          limit: async () => { s.filters = filters; return s.reply; },
          maybeSingle: async () => ({ data: { id: "client-A" }, error: null }),
        };
        return q;
      },
      update: () => {
        s.writes.push(table);
        const q = { eq: () => q, is: async () => ({ error: null }) };
        return q;
      },
    }),
  }),
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { archiveClientAction } = await import("@/app/(app)/clients/[id]/actions");
const { ArchiveClientControl } = await import("@/app/(app)/clients/[id]/edit/ArchiveClientControl");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function archive() {
  const data = new FormData();
  data.set("client_id", "client-A");
  return archiveClientAction(data);
}
async function mount(upcoming: Parameters<typeof ArchiveClientControl>[0]["upcoming"]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => createRoot(host).render(createElement(ArchiveClientControl, { clientId: "client-A", clientName: "Synthetic", upcoming })));
  return host;
}
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")];
const visits = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `v${i}`, label: `Visit ${i}` }));

beforeEach(() => {
  s.reply = { data: [], count: 0, error: null };
  s.writes = [];
});

describe("the archive action", () => {
  it("reads only this client's confirmed visits that start later, in this studio", async () => {
    await expect(archive()).rejects.toMatchObject({ digest: expect.stringContaining(";/clients;") });
    expect(s.filters).toMatchObject({ table: "appointments", studio_id: "studio-A", client_id: "client-A", status: "confirmed" });
    expect(Math.abs(Date.parse(s.filters["after:starts_at"] as string) - Date.now())).toBeLessThan(60_000);
    expect(s.writes).toEqual(["clients"]);
  });

  it("refuses one upcoming visit in the singular and writes nothing", async () => {
    s.reply = { data: [{ id: "v", starts_at: "2099-01-01T15:00:00Z" }], count: 1, error: null };
    expect(await archive()).toEqual({ ok: false, error: "Not archived. This client has 1 upcoming appointment. Cancel it, or wait until it is over, before archiving." });
    expect(s.writes).toEqual([]);
  });

  it.each([
    ["an error", { data: null, count: null, error: { message: "private detail" } }],
    ["no count", { data: [], count: null, error: null }],
  ])("refuses when the check returns %s", async (_label, reply) => {
    s.reply = reply;
    expect(await archive()).toEqual({ ok: false, error: "Could not check this client's upcoming appointments, so nothing was archived. Try again." });
    expect(s.writes).toEqual([]);
  });
});

describe("the archive control", () => {
  it("names the count and links the next visits instead of offering the archive", async () => {
    const host = await mount({ count: 7, next: visits(5) });
    expect(host.textContent).toContain("This client has 7 upcoming appointments. Cancel them, or wait until they are over, before archiving.");
    expect(host.textContent).toContain("The next 5 are listed.");
    expect([...host.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/calendar/v0", "/calendar/v1", "/calendar/v2", "/calendar/v3", "/calendar/v4"]);
    expect(buttons(host)).toHaveLength(0);
  });

  it("offers no archive when the page could not check", async () => {
    const host = await mount(null);
    expect(host.textContent).toContain("Could not check this client’s upcoming appointments");
    expect(buttons(host)).toHaveLength(0);
  });

  it("shows the action's refusal when a visit was booked after the page loaded", async () => {
    const host = await mount({ count: 0, next: [] });
    await act(async () => buttons(host)[0].click());
    s.reply = { data: [{ id: "v", starts_at: "2099-01-01T15:00:00Z" }], count: 1, error: null };
    await act(async () => buttons(host).find((b) => b.type === "submit")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not archived. This client has 1 upcoming appointment. Cancel it, or wait until it is over, before archiving.");
    expect(s.writes).toEqual([]);
  });
});
