// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { CASES, freezeNow, instant, onServer, actAsBrowser, actAsServer } from "../../helpers/browser-clock";
import { inStudio } from "../../helpers/studio-shell";
import type { StudioTimedBlock } from "@/lib/types/database";

type Act = (...args: never[]) => Promise<unknown>;
const server = vi.hoisted(() => ({
  studio: { id: "studio", timezone: "", practitioner_capacity_enabled: false },
  block: null as Record<string, unknown> | null,
  blockWrites: [] as Record<string, unknown>[],
  chartWrites: [] as Record<string, unknown>[],
  actions: {} as Record<string, (...args: never[]) => Promise<unknown>>,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: "owner", active: true }, studio: server.studio }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (_name: string, args: Record<string, unknown>) => {
      server.chartWrites.push(args);
      return { data: null, error: null };
    },
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = q.eq = () => q;
      q.update = (payload: Record<string, unknown>) => { server.blockWrites.push({ ...server.block, ...payload }); return q; };
      q.maybeSingle = async () => ({ data: server.block, error: null });
      q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "block" }], error: null }).then(done);
      return q;
    },
  }),
}));
vi.mock("@/app/(app)/settings/availability/actions", () => ({
  updateTimedBlockAction: (...args: never[]) => onServer(() => server.actions.block(...args)),
  createTimedBlockAction: vi.fn(),
  deleteTimedBlockAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({
  editSessionStartedAtAction: (...args: never[]) => onServer(() => server.actions.chart(...args)),
}));

const { TimedBlockEditDrawer } = await import("@/app/(app)/calendar/TimedBlockEditDrawer");
const { TimedBlocksSection } = await import("@/app/(app)/settings/availability/TimedBlocksSection");
const { EditSessionStartedAt } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/EditSessionStartedAt");
vi.resetModules();
server.actions.block = (await vi.importActual<{ updateTimedBlockAction: Act }>("@/app/(app)/settings/availability/actions")).updateTimedBlockAction;
server.actions.chart = (await vi.importActual<{ editSessionStartedAtAction: Act }>("@/app/(app)/clients/[id]/sessions/[sessionId]/actions")).editSessionStartedAtAction;

let host: HTMLDivElement;
let root: Root;
// The "Saved" mark goes away 1.5 real seconds after a save (freezeNow holds only the date). The test may be over by then, and its window gone.
let timers: MockInstance<typeof window.setTimeout>;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const click = (el: HTMLElement) => act(async () => el.click());
async function type(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

type Studio = { tz: string; day: string; offset: number; believed: string };
async function open(studio: Studio, now: string, page: ReactElement) {
  freezeNow(now);
  server.studio.timezone = studio.tz;
  const shown = inStudio(studio.tz, page);
  actAsBrowser(studio.tz, studio.believed);
  await act(async () => root.render(shown));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  server.blockWrites = [];
  server.chartWrites = [];
  timers = vi.spyOn(window, "setTimeout");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  for (const { value } of timers.mock.results) window.clearTimeout(value);
  timers.mockRestore();
  host.remove();
  actAsServer();
  vi.useRealTimers();
});

describe.each(CASES)("$tz on $day in a browser whose clock rules are $browser", (studio) => {
  const at = (time: string) => instant(studio.day, time, studio.offset);
  const block = (from: string, to: string) => {
    const row = {
      id: "block", studio_id: "studio", practitioner_id: null, category: "lunch", private_note: null,
      starts_at: at(from), ends_at: at(to), updated_at: "2026-12-01T10:00:00.123456+00:00",
    };
    server.block = row;
    return row as unknown as StudioTimedBlock;
  };
  const calendarBlock = (b: StudioTimedBlock) =>
    open(studio, "2026-12-22T17:00:00.000Z", h(TimedBlockEditDrawer, { block: b, isOwner: true, studioTimezone: studio.tz, timeFormat: "12h", onClose: vi.fn() }));
  const settingsBlock = (b: StudioTimedBlock) =>
    open(studio, "2026-12-22T17:00:00.000Z", h(TimedBlocksSection, { blocks: [b], studioTimezone: studio.tz, timeFormat: "12h", todayLocal: "2026-12-22" }));
  const stored = () => server.blockWrites.map((w) => [w.starts_at, w.ends_at, w.private_note]);

  it("keeps blocked time where it is when only its note changes, from the calendar", async () => {
    await calendarBlock(block("12:00", "13:00"));
    await type("textarea", "Bank");
    await click(button("Save"));
    expect(stored()).toEqual([[at("12:00"), at("13:00"), "Bank"]]);
  });

  it("keeps blocked time where it is when only its note changes, from settings", async () => {
    await settingsBlock(block("12:00", "13:00"));
    await click(button("Edit"));
    await type('textarea, input[type="text"]', "Bank");
    await click(button("Save changes"));
    expect(stored()).toEqual([[at("12:00"), at("13:00"), "Bank"]]);
  });

  it("moves blocked time to the typed times", async () => {
    await calendarBlock(block("12:00", "13:00"));
    const [from, to] = host.querySelectorAll<HTMLInputElement>('input[type="time"]');
    from.id = "from";
    to.id = "to";
    await type("#from", "14:00");
    await type("#to", "15:30");
    await click(button("Save"));
    expect(stored()).toEqual([[at("14:00"), at("15:30"), null]]);
  });

  it("shows a chart's start in studio time, saves a typed one, and sends nothing when it was not changed", async () => {
    await open(studio, "2027-12-20T17:00:00.000Z", h(EditSessionStartedAt, { sessionId: "s", clientId: "c", startedAtIso: at("10:20") }));
    expect(host.textContent).toContain("10:20 AM");
    await click(button("Edit time"));
    expect(host.querySelector("input")!.value).toBe(`${studio.day}T10:20`);
    await click(button("Save"));
    expect(server.chartWrites).toEqual([]);
    if (!host.querySelector("input")) await click(button("Edit time"));
    await type("input", `${studio.day}T09:05`);
    await click(button("Save"));
    expect(server.chartWrites.map((w) => [w.p_started_at, w.p_expected_started_at])).toEqual([[at("09:05"), at("10:20")]]);
  });
});
