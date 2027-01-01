// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
const TITLE = "Earlier readings before the switch";
const NATIVE = {
  id: "new-1", session_id: "s1", sort_order: 2, primary_area: "Chin", side: "left", custom_area_detail: "left jaw corner", deleted_at: null, areas: [], electrolysis_entries: [],
  structured_areas: [{ area: "Chin", laterality: "left" }], machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex", studio_machine_id: "u1", updated_at: "2026-12-06T10:00:00Z",
};
const LEGACY_LIVE = { ...NATIVE, id: "old-1", sort_order: 1, machine_profile_id: null, machine_mode_key: null, studio_machine_id: null, mode: "thermo" };
const EARLIER = {
  block: { mode: "thermo", apilus_modality: "Picoflash", energy_level: 10, machine_frequency: "13.56 MHz", minutes_performed: 14, probe_label: "Sterex F3 gold" },
  passes: [
    { id: "p1", deleted_at: "2026-12-06T10:00:00Z", thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 0.5, pulse_count: 3, pulse_delay_seconds: 1.5, hairs_treated: 12, comments: "First pass note", observation_chips: ["Fine hair"] },
    { id: "p2", deleted_at: "2026-12-06T10:00:00Z", mode: "galvanic", galvanic_ma: 0.8, galvanic_duration_seconds: 12, units_of_lye: 30, comments: "Second pass note" },
    { id: "p3", deleted_at: "2026-12-06T10:00:00Z", energy_level: 12, intensity: 55, duration_seconds: 2, comments: "Third pass note" },
  ],
};
const CLAIMS = [{ oldId: "old-1", newId: "new-1", generation: 0 }];
const html = (blocks: unknown[], extra: Record<string, unknown> = {}) =>
  renderToString(createElement(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, orphanEntries: [], convertClaims: CLAIMS, convertClaimsOk: true, ...extra } as never));
const section = (h: string, id = "new-1") => {
  const start = h.indexOf(`data-testid="earlier-readings-${id}"`);
  if (start < 0) return null;
  const open = h.lastIndexOf("<section", start);
  let depth = 0;
  const re = /<section\b|<\/section>/g;
  re.lastIndex = open;
  for (let m = re.exec(h); m; m = re.exec(h)) {
    depth += m[0] === "</section>" ? -1 : 1;
    if (depth === 0) return h.slice(open, m.index + m[0].length);
  }
  return null;
};
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
describe("Earlier readings before the switch (HON-8 option A)", () => {
  it("a switched MultiPlex area shows the earlier setup and EVERY prior pass with machine, mode, units, values and notes, exactly as recorded", () => {
    const s = section(html([NATIVE], { earlierReadings: { ok: true, byNewId: { "new-1": EARLIER } } }));
    expect(s, "the section is on the MultiPlex area").not.toBeNull();
    const t = text(s!);
    expect(t).toContain(TITLE);
    for (const part of [
      "Mode Thermolysis", "Modality Picoflash", "Energy level 10", "Frequency 13.56 MHz", "Minutes 14", "Probe Sterex F3 gold",
      "Pass 1 of 3", "Thermolysis intensity 40%", "Thermolysis duration 0.5 s", "Pulse count 3", "Pulse delay 1.5 s", "Hairs treated 12", "Notes First pass note", "Observations Fine hair",
      "Pass 2 of 3", "Mode (this pass) Galvanic", "Galvanic current 0.8 mA", "Galvanic duration 12 s", "Units of lye 30", "Notes Second pass note",
      "Pass 3 of 3", "Energy level (this pass) 12", "Intensity (earlier record) 55%", "Duration (earlier record) 2 s", "Notes Third pass note",
    ]) expect(t, part).toContain(part);
  });
  it("is READ-ONLY: no button, input, select, textarea or link inside it", () => {
    const s = section(html([NATIVE], { earlierReadings: { ok: true, byNewId: { "new-1": EARLIER } } }))!;
    expect(s).not.toBeNull();
    expect(s).not.toMatch(/<(button|input|select|textarea|a)\b/);
  });
  it("is ABSENT on an area that was never switched (no conversion names it), and on a legacy area", () => {
    const never = { ...NATIVE, id: "other-9" };
    const h = html([LEGACY_LIVE, never], { convertClaims: [], earlierReadings: { ok: true, byNewId: {} } });
    expect(h).not.toContain(TITLE);
    expect(section(h, "other-9")).toBeNull();
    expect(section(h, "old-1")).toBeNull();
  });
  it("is ABSENT while the switch is unfinished (the earlier area is still live): the finish offer handles that", () => {
    const h = html([LEGACY_LIVE, NATIVE], { earlierReadings: { ok: true, byNewId: {} } });
    expect(section(h)).toBeNull();
  });
  it("SURVIVES reopen: still shown with the area's editor open, and on a fresh render after a reload", () => {
    const props = { earlierReadings: { ok: true, byNewId: { "new-1": EARLIER } } };
    const editing = html([NATIVE], { ...props, autoEditBlockId: "new-1" });
    expect(editing, "the editor is open").toContain('data-editing="true"');
    expect(text(section(editing) ?? ""), "the section stays while editing").toContain("Pass 3 of 3");
    expect(text(section(html([NATIVE], props)) ?? "")).toContain("Notes First pass note");
  });
  it("a FAILED read says so on the switched area, never an empty history", () => {
    const s = section(html([NATIVE], { earlierReadings: { ok: false, byNewId: {} } }));
    expect(text(s ?? "")).toContain("could not be loaded");
  });
  it("a FAILED check of which areas were switched is said once, not shown as an area with no earlier readings", () => {
    const h = html([NATIVE], { convertClaims: [], convertClaimsOk: false, convertCheckFailed: true });
    expect(section(h)).toBeNull();
    expect(text(h)).toContain("Could not check for earlier readings on the MultiPlex areas. Reload to try again.");
    expect(html([LEGACY_LIVE], { convertClaims: [], convertClaimsOk: false, convertCheckFailed: true }), "no MultiPlex area, nothing to say").not.toContain("Could not check for earlier readings");
    expect(html([NATIVE], { convertClaims: [] })).not.toContain("Could not check for earlier readings");
  });
});
