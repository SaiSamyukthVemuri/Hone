import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-48 (Sam, 5 Dec): a practitioner sees the studio's weekly hours, read
// only, on My availability in BOTH modes. With individual hours off, those are
// the hours that apply to them; with them on, they are the reference their own
// uncustomized days follow. Renders the real page with the session and the
// loaders replaced, and asserts on the markup.

const session = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
const loaders = vi.hoisted(() => ({ studioWideDefaults: vi.fn(), loadScopedAvailability: vi.fn() }));
// The page's own client. `{}` (the default) makes every direct read fail, which
// the "saved hours are kept" line must survive by staying hidden.
const db = vi.hoisted(() => ({
  client: {} as unknown,
  counts: {} as Record<string, number>,
  calls: [] as Array<{ table: string; filters: string[] }>,
}));
function countingClient() {
  return {
    from(table: string) {
      const filters: string[] = [];
      db.calls.push({ table, filters });
      const q = {
        select: () => q,
        eq: (c: string, v: string) => (filters.push(`${c}=${v}`), q),
        not: (c: string, o: string, v: null) => (filters.push(`${c} not ${o} ${v}`), q),
        gte: (c: string, v: string) => (filters.push(`${c}>=${v}`), q),
        then: (ok: (r: unknown) => unknown, bad: (e: unknown) => unknown) =>
          Promise.resolve({ count: db.counts[table] ?? 0, error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: session.requirePractitionerWithStudio }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => db.client) }));
vi.mock("@/lib/booking/practitioner-availability", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  studioWideDefaults: loaders.studioWideDefaults,
  loadScopedAvailability: loaders.loadScopedAvailability,
}));
vi.mock("@/lib/booking/scoped-unavailability", () => ({
  getScopedRecurringBreakRulesSafe: vi.fn(async () => []),
  getPractitionerDirectory: vi.fn(async () => ({ practitionerDirectory: [], selectablePractitioners: [], byId: new Map() })),
}));
vi.mock("@/app/(app)/settings/availability/actions", () => ({}));

import MyAvailabilityPage from "@/app/(app)/settings/my-availability/page";
import { computeEffectiveWeek } from "@/lib/booking/practitioner-availability";

const row = (dow: number, open: string | null, close: string | null) => ({
  id: `d${dow}`,
  studio_id: "s1",
  day_of_week: dow,
  is_open: open !== null,
  open_time: open,
  close_time: close,
  created_at: "",
  updated_at: "",
});
// Monday 09:00-17:00 and Saturday 10:00-14:00. Every other day has no row, which reads as closed.
const STUDIO_ROWS = [row(1, "09:00:00", "17:00:00"), row(6, "10:00:00", "14:00:00")];
// Pat's own Monday is 10:00-14:00, so the editor no longer shows the studio's Monday.
const PAT_ROWS = [row(1, "10:00:00", "14:00:00")];

function setup(opts: { capacity: boolean; hoursSwitch?: boolean; role?: "owner" | "practitioner" }) {
  session.requirePractitionerWithStudio.mockResolvedValue({
    practitioner: { id: "p1", role: opts.role ?? "practitioner", display_name: "Pat", color: "blue" },
    studio: {
      id: "s1",
      timezone: "UTC",
      practitioner_capacity_enabled: opts.capacity,
      practitioner_hours_enabled: opts.hoursSwitch ?? false,
    },
  });
  loaders.studioWideDefaults.mockResolvedValue(STUDIO_ROWS);
  loaders.loadScopedAvailability.mockResolvedValue({ week: computeEffectiveWeek(STUDIO_ROWS, PAT_ROWS), overrides: [] });
}

async function render(): Promise<string> {
  const el = await MyAvailabilityPage();
  expect(isValidElement(el)).toBe(true);
  return renderToStaticMarkup(el as ReactElement);
}

// The read-only studio-hours block, cut out of the page markup.
function studioHours(html: string): string {
  const start = html.indexOf('data-testid="studio-hours"');
  expect(start).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<section", start);
  return html.slice(open, html.indexOf("</section>", start) + "</section>".length);
}

describe("My availability: the studio's weekly hours, read only", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.client = {};
    db.counts = {};
    db.calls = [];
  });

  it("with individual hours off, lists the shared studio hours that apply", async () => {
    setup({ capacity: false });
    const html = await render();
    const block = studioHours(html);
    expect(block).toContain("These shared hours apply to everyone, you included.");
    expect(block).toMatch(/Monday<\/dt><dd[^>]*>9:00 AM – 5:00 PM</);
    expect(block).toMatch(/Saturday<\/dt><dd[^>]*>10:00 AM – 2:00 PM</);
    expect(block).toMatch(/Sunday<\/dt><dd[^>]*>Closed</);
    expect(block).not.toMatch(/<(button|input|select|form)\b/);
    // Still no editor while the hours are shared.
    expect(html).not.toContain("weekly hours");
  });

  it("with individual hours on, shows the studio hours beside the practitioner's own editor", async () => {
    setup({ capacity: true });
    const html = await render();
    expect(html).toContain("Pat’s weekly hours");
    const block = studioHours(html);
    // The studio's Monday, not Pat's customized one.
    expect(block).toMatch(/Monday<\/dt><dd[^>]*>9:00 AM – 5:00 PM</);
    expect(block).toContain("Days you have not customized use these hours.");
    expect(block).not.toMatch(/<(button|input|select|form)\b/);
  });

  it("with the owner's hours switch on and capacity off (0417), shows the editor and the studio hours", async () => {
    setup({ capacity: false, hoursSwitch: true });
    const html = await render();
    expect(html).toContain("Pat’s weekly hours");
    expect(html).toContain('data-testid="hours-only-blocks-note"');
    const block = studioHours(html);
    expect(block).toMatch(/Monday<\/dt><dd[^>]*>9:00 AM – 5:00 PM</);
    expect(block).toContain("Days you have not customized use these hours.");
    expect(block).not.toMatch(/<(button|input|select|form)\b/);
  });

  it("with individual hours off and own hours saved, says they are kept and come back (5 Dec)", async () => {
    setup({ capacity: false });
    db.client = countingClient();
    db.counts = { studio_availability_default: 1 };
    const html = await render();
    expect(html).toContain('data-testid="saved-hours-kept"');
    expect(html).toContain("Your saved hours are kept and return when individual hours are turned on.");
    // Only Pat's own rows are counted, and only today's or later date changes.
    expect(db.calls.map((c) => [c.table, c.filters])).toEqual([
      ["studio_availability_default", ["studio_id=s1", "practitioner_id=p1"]],
      ["studio_availability_overrides", ["studio_id=s1", "practitioner_id=p1", expect.stringMatching(/^effective_date>=\d{4}-\d{2}-\d{2}$/)]],
    ]);
  });

  it("with individual hours off and nothing saved, or a failed read, says nothing about saved hours", async () => {
    setup({ capacity: false });
    db.client = countingClient();
    expect(await render()).not.toContain("saved-hours-kept");
    db.client = {};
    expect(await render()).not.toContain("saved-hours-kept");
  });

  it("loads the studio-wide rows only, never another practitioner's", async () => {
    setup({ capacity: true });
    await render();
    expect(loaders.studioWideDefaults).toHaveBeenCalledWith(expect.anything(), "s1");
  });
});
