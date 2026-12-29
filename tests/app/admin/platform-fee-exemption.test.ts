// @vitest-environment jsdom
import { replayPair } from "../../helpers/replay";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only.
const STUDIO = "11111111-1111-4111-8111-111111111111";
const h = vi.hoisted(() => ({
  admin: true, answer: "ok" as string | null, rpcError: null as null | { code: string }, readError: null as null | { code: string }, rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>, logs: [] as Array<Record<string, unknown>>, refreshed: 0,
  history: [] as Array<Record<string, unknown>>, setting: null as null | { enabled: boolean; fee_bps: number }, totals: [] as Array<Record<string, unknown>>,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => { h.refreshed++; } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { if (!h.admin) throw new Error("not found"); } }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (e: Record<string, unknown>) => { h.logs.push(e); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "op-1", email: "operator@example.test" } } }) } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const answer = () => ({ data: h.readError ? null : table === "studio_platform_fee_exemptions" ? h.history : h.setting, error: h.readError });
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) q[m] = () => q;
      q.order = async () => answer(); q.maybeSingle = async () => answer();
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "platform_fee_totals") return { data: h.readError ? null : h.totals, error: h.readError };
      if (h.rpcs.some(row => row.name === name && JSON.stringify(row.args) === JSON.stringify(args))) h.answer = "unchanged";
      h.rpcs.push({ name, args });
      return { data: h.rpcError ? null : h.answer, error: h.rpcError };
    },
  }),
}));
const { setPlatformFeeExemptionAction } = await import("@/app/admin/studios/[id]/platform-fee-exemption-actions");
const { PlatformFeeSection } = await import("@/app/admin/studios/[id]/platform-fee-section");
const { PlatformFeeExemptionControl } = await import("@/app/admin/studios/[id]/platform-fee-exemption-control");
const entry = (id: string, exempt: boolean, reason: string) => ({ id, exempt, reason, actor: "operator@example.test", recorded_at: "2026-12-24T00:00:00Z" });
const section = async () => renderToStaticMarkup(createElement("div", null, await PlatformFeeSection({ studioId: STUDIO })));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => { Object.assign(h, { admin: true, answer: "ok", rpcError: null, readError: null, rpcs: [], logs: [], refreshed: 0, history: [], setting: null, totals: [] }); });
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.replaceChildren(); });

describe("the command behind the button", () => {
  it("records the operator's own address and the reason, and logs it", async () => {
    expect(await setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: true, reason: "  agreement 7 " })).toEqual({ ok: true });
    expect(h.rpcs).toEqual([{ name: "set_studio_platform_fee_exemption", args: { p_studio_id: STUDIO, p_exempt: true, p_actor: "operator@example.test", p_reason: "agreement 7" } }]);
    expect(h.logs).toMatchObject([{ action: "platform_fee_exemption_recorded", outcome: "succeeded", studioId: STUDIO }]);
  });
  it("anybody but Hone's administrator is refused before the database, and it is logged", async () => {
    h.admin = false;
    expect(await setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: true, reason: "x" })).toEqual({ ok: false, error: "Not authorized." });
    expect(h.rpcs).toEqual([]);
    expect(h.logs).toMatchObject([{ outcome: "blocked" }]);
  });
  it("no reason, a changed state and a failure each say so, and nothing claims success", async () => {
    expect(await setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: false, reason: "  " })).toMatchObject({ ok: false, error: expect.stringContaining("reason") });
    expect(h.rpcs).toEqual([]);
    h.answer = "unchanged";
    expect(await setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: false, reason: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("already changed") });
    h.rpcError = { code: "57014" };
    expect(await setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: false, reason: "x" })).toMatchObject({ ok: false });
    expect(h.logs.map((l) => l.outcome)).toEqual(["failed", "failed"]);
  });
});

describe("the section on the studio's page", () => {
  it("exempt: who, why and since when, the history, and the fees taken and returned", async () => {
    h.history = [entry("3", true, "agreement 8"), entry("2", false, "ended"), entry("1", true, "agreement 7")];
    h.totals = [{ currency: "usd", payments: 3, fee_cents: 300, returned_cents: 110, returned_for_disputes_cents: 50, unchecked_payments: 0, unchecked_fee_cents: 0 }];
    const html = await section();
    for (const part of ["Exempt", "Recorded by operator@example.test", "agreement 8", "Exemption history (3)", "agreement 7", "End exemption", "Returned after lost disputes"]) expect(html).toContain(part);
    expect([...html.matchAll(/tabular-nums">([^<]+)</g)].map((m) => m[1].replace(/[^0-9.]/g, ""))).toEqual(["3.00", "0.60", "0.50", "1.90"]);
  });
  it("payments whose returns are unknown are named and stay out of the fees kept", async () => {
    h.totals = [{ currency: "usd", payments: 3, fee_cents: 300, returned_cents: 60, returned_for_disputes_cents: 0, unchecked_payments: 1, unchecked_fee_cents: 100 }];
    const some = await section();
    expect(some).toContain("On 1 payment whose returns are not known yet");
    expect(some).toContain("Fees kept on the other payments");
    const amounts = (html: string) => [...html.matchAll(/tabular-nums">([^<]+)</g)].map((m) => m[1].replace(/[^0-9.]/g, ""));
    expect(amounts(some)).toEqual(["3.00", "1.00", "0.60", "0.00", "1.40"]);
    h.totals = [{ currency: "usd", payments: 2, fee_cents: 200, returned_cents: 0, returned_for_disputes_cents: 0, unchecked_payments: 2, unchecked_fee_cents: 200 }];
    const none = await section();
    expect(amounts(none)).toEqual(["2.00", "2.00"]);
    expect(none).not.toContain("Fees kept");
  });
  it("says what is true: the stored rate, and that nothing is charged while Hone's switch is off", async () => {
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    h.setting = { enabled: true, fee_bps: 25 };
    expect(await section()).toContain("The fee is set up at 0.25% and not charged");
    vi.stubEnv("HONE_PLATFORM_FEE", "on");
    expect(await section()).toContain("The fee is on: 0.25% of each");
    h.setting = { enabled: false, fee_bps: 50 };
    expect(await section()).toContain("set up at 0.5% and not switched on for this studio");
    vi.unstubAllEnvs();
  });
  it("not exempt: the state of the fee and the button to record one", async () => {
    h.setting = { enabled: true, fee_bps: 50 };
    const html = await section();
    expect(html).toContain("The fee is set up at 0.5%");
    expect(html).toContain("Record exemption");
    expect(html).not.toContain("history");
  });
  it("a failed read never looks like no exemption; before the migration there is no section", async () => {
    h.readError = { code: "57014" };
    const html = await section();
    expect(html).toContain("could not be read");
    expect(html).not.toMatch(/Record exemption|End exemption|not set up/);
    h.readError = { code: "PGRST205" };
    expect(await section()).toBe("<div></div>");
  });
  it("is for Hone's administrator only", async () => {
    h.admin = false;
    await expect(PlatformFeeSection({ studioId: STUDIO })).rejects.toThrow();
  });
});

describe("the dialog", () => {
  const mount = async (exempt: boolean) => {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root?.render(createElement(PlatformFeeExemptionControl, { studioId: STUDIO, exempt })));
    await act(async () => host.querySelector("button")?.click());
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]') as HTMLElement;
    const type = async (text: string) => act(async () => {
      const input = dialog.querySelector("input") as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirm = async (label: string) => act(async () => { [...dialog.querySelectorAll("button")].find((b) => b.textContent === label)?.click(); });
    return { host, dialog, type, confirm };
  };
  it("record: says what happens, asks for the reason, then says it is recorded", async () => {
    const d = await mount(false);
    expect(d.dialog.textContent).toContain("without Hone's fee");
    await d.confirm("Record exemption");
    expect(d.dialog.textContent).toContain("Write down the reason");
    await d.type("agreement 7");
    await d.confirm("Record exemption");
    expect(h.rpcs[0].args).toMatchObject({ p_exempt: true, p_reason: "agreement 7" });
    expect(document.querySelector('[role="status"]')?.textContent).toBe("The exemption is recorded.");
    expect(h.refreshed).toBe(1);
  });
  it("end: says that no fee starts by itself", async () => {
    const d = await mount(true);
    expect(d.dialog.textContent).toContain("No fee starts");
    await d.type("ended"); await d.confirm("End exemption");
    expect(h.rpcs[0].args).toMatchObject({ p_exempt: false });
  });
});

it("[seed 6729] a second exemption write cannot create another successful audit", async () => {
  const pair = await replayPair(() => setPlatformFeeExemptionAction({ studioId: STUDIO, exempt: true, reason: "agreement" }));
  expect(pair.filter(result => result.ok)).toHaveLength(1);
  expect(h.logs.filter(line => line.outcome === "succeeded")).toHaveLength(1);
  expect(h.rpcs[0]).toEqual(h.rpcs[1]);
});
