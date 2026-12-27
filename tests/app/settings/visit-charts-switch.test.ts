// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const S = vi.hoisted(() => ({ role: "owner", column: false as boolean | undefined, rows: [{ id: "studio" }] as unknown[], error: null as unknown, writes: [] as unknown[] }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: S.role }, studio: { id: "studio", separate_chart_per_treatment: S.column } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      update: (values: unknown) => ({ eq: (column: string, id: string) => ({ select: async () => { S.writes.push([table, values, column, id]); return { data: S.error ? null : S.rows, error: S.error }; } }) }),
    }),
  }),
}));
const { setSeparateChartsAction } = await import("@/app/(app)/settings/studio/details/visit-charts-actions");
const { VisitChartsSwitch } = await import("@/app/(app)/settings/studio/details/VisitChartsSwitch");
const form = (value: string) => { const f = new FormData(); f.set("separate_charts", value); return f; };
beforeEach(() => Object.assign(S, { role: "owner", column: false, rows: [{ id: "studio" }], error: null, writes: [] }));

describe("saving the choice", () => {
  it("an owner changes only the studio they are signed in to", async () => {
    expect(await setSeparateChartsAction(form("true"))).toEqual({ ok: true });
    expect(S.writes).toEqual([["studios", { separate_chart_per_treatment: true }, "id", "studio"]]);
  });
  it.each([
    ["somebody who is not an owner", { role: "practitioner" }, "true"],
    ["a studio without the column", { column: undefined }, "true"],
    ["an unknown value", {}, "yes"],
  ])("refuses %s and writes nothing", async (_, state, value) => {
    Object.assign(S, state);
    expect((await setSeparateChartsAction(form(value))).ok).toBe(false);
    expect(S.writes).toEqual([]);
  });
  it("does not say saved when the database refused or changed no row", async () => {
    S.rows = [];
    expect((await setSeparateChartsAction(form("true"))).ok).toBe(false);
    Object.assign(S, { error: { code: "42501" } });
    expect((await setSeparateChartsAction(form("true"))).ok).toBe(false);
  });
});

describe("the switch", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
  beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const mount = async (initial: boolean, available = true) => {
    await act(async () => root.render(createElement(VisitChartsSwitch, { initial, available })));
    return host.querySelector<HTMLInputElement>('input[role="switch"]')!;
  };
  const OFF = "Each appointment has one chart for the whole visit.";
  const ON = "Each appointment can have two charts: one for electrolysis and one for laser.";
  const ALWAYS = "The appointment still has one price. A second chart does not add a second charge. Charts you already have stay as they are.";

  it("says what the choice means in both positions, and that price and old charts stay", async () => {
    const control = await mount(false);
    expect(host.textContent).toContain(OFF);
    expect(host.textContent).toContain(ALWAYS);
    await act(async () => control.click());
    expect(control.checked).toBe(true);
    expect(host.textContent).toContain(ON);
    expect(host.textContent).not.toContain(OFF);
    expect(host.textContent).toContain(ALWAYS);
  });
  it("goes back when the save fails, and says so", async () => {
    S.error = { code: "42501" };
    const control = await mount(true);
    await act(async () => control.click());
    expect(control.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
  it("is off and cannot be used while the column is missing", async () => {
    const control = await mount(false, false);
    expect(control.disabled).toBe(true);
    expect(host.textContent).toContain("not available yet");
  });
});
