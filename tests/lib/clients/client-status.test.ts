import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { CLIENT_STATUS_LABEL, clientStatus } from "@/lib/clients/status";
import { CLIENT_LIST_VIEWS, clientListViewSummary, parseClientListView } from "@/lib/clients/list-view";
import { readDirectoryClients, readDirectoryCount } from "@/lib/clients/directory-read";
import { getOwnerCapacityBriefing } from "@/lib/dashboard/owner-capacity";
import type { Studio } from "@/lib/types/database";

// Sam, 18 Dec 2026: the standard client statuses are Active, Paused and Archived, with no custom groups.
// Status is derived from two timestamps, never stored as a separate value.
describe("client status is derived from archived_at and paused_at", () => {
  it("archived wins, then paused, otherwise active", () => {
    expect(clientStatus({ archived_at: null, paused_at: null })).toBe("active");
    expect(clientStatus({ archived_at: null, paused_at: "2026-12-18T10:00:00.000Z" })).toBe("paused");
    expect(clientStatus({ archived_at: "2026-12-18T10:00:00.000Z", paused_at: null })).toBe("archived");
    expect(clientStatus({ archived_at: "2026-12-18T10:00:00.000Z", paused_at: "2026-12-17T10:00:00.000Z" })).toBe("archived");
  });
  it("labels are the three standard words", () => {
    expect(CLIENT_STATUS_LABEL).toEqual({ active: "Active", paused: "Paused", archived: "Archived" });
  });
});

describe("the client list has exactly the three standard views", () => {
  it("Active, Paused, Archived, in that order", () => {
    expect(CLIENT_LIST_VIEWS.map((v) => v.value)).toEqual(["active", "paused", "archived"]);
    expect(parseClientListView("paused")).toBe("paused");
    expect(parseClientListView(["paused"])).toBe("paused");
    expect(parseClientListView("anything")).toBe("active");
    expect(clientListViewSummary("paused", 0)).toBe("No paused clients.");
    expect(clientListViewSummary("paused", 2)).toBe("2 paused");
  });
});

type Call = [string, ...unknown[]];
function fakeDb(rows: unknown[] = []) {
  const calls: Call[] = [];
  const q: Record<string, (...a: unknown[]) => unknown> = {};
  for (const m of ["eq", "gt", "is", "in", "not", "order"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
  q.range = () => Promise.resolve({ data: rows, error: null });
  const count = { ...q, then: (r: (v: unknown) => unknown) => r({ count: 3, error: null }) };
  for (const m of ["eq", "is", "not"]) (count as Record<string, unknown>)[m] = (...a: unknown[]) => (calls.push([m, ...a]), count);
  return {
    calls,
    db: { from: () => ({ select: () => q }) } as never,
    countDb: { from: () => ({ select: () => count }) } as never,
  };
}

describe("each view reads only its own clients", () => {
  const filters = (calls: Call[]) => calls.filter(([m]) => m === "is" || m === "not").map((c) => c.slice(0, 2).join(" "));
  it.each([
    ["active", ["is archived_at", "is paused_at"]],
    ["paused", ["is archived_at", "not paused_at"]],
    ["archived", ["not archived_at"]],
  ] as const)("%s", async (view, expected) => {
    const list = fakeDb();
    await readDirectoryClients(list.db, "studio-1", view);
    expect(filters(list.calls).sort()).toEqual([...expected].sort());
    const counted = fakeDb();
    await readDirectoryCount(counted.countDb, "studio-1", view);
    expect(filters(counted.calls).sort()).toEqual([...expected].sort());
  });
});

describe("Pause and Resume", () => {
  const actions = readFileSync("app/(app)/clients/[id]/actions.ts", "utf8");
  const body = (name: string) => {
    const at = actions.indexOf(`export async function ${name}(`);
    expect(at).toBeGreaterThan(-1);
    const next = actions.indexOf("\nexport async function ", at + 1);
    return actions.slice(at, next === -1 ? undefined : next);
  };
  it("pause is a conditional, studio-scoped update of an active client that writes paused_at and paused_by", () => {
    const src = body("pauseClientAction");
    expect(src).toMatch(/paused_at: nowIso,\s*paused_by: practitioner\.id/);
    expect(src).toContain('.eq("studio_id", studio.id)');
    expect(src).toContain('.is("paused_at", null)');
    expect(src).toContain('.is("archived_at", null)');
    expect(src).toContain("assertClientVisible(studio.id, clientId)");
    expect(src).not.toMatch(/archived_at:|appointments/);
  });
  it("resume clears only the pause", () => {
    const src = body("resumeClientAction");
    expect(src).toMatch(/paused_at: null,\s*paused_by: null/);
    expect(src).toContain('.eq("studio_id", studio.id)');
    expect(src).toContain('.not("paused_at", "is", null)');
    expect(src).not.toMatch(/archived_at:|appointments/);
  });
  it("archive and restore leave the pause alone, so a restored client returns to Paused", () => {
    for (const name of ["archiveClientAction", "unarchiveClientAction"]) expect(body(name)).not.toMatch(/paused_/);
  });
});

describe("a paused client stays bookable but leaves the follow-up and rebooking lists", () => {
  it("Practice capacity keeps a paused client's record and booked time, but not their treatment or rebooking place", async () => {
    const plan = [{ count: 1 }];
    const booking = {
      id: "a1",
      starts_at: "2099-01-05T15:00:00.000Z",
      ends_at: "2099-01-05T16:00:00.000Z",
      status: "confirmed",
      service: { modality: "laser", name: "Synthetic session" },
    };
    const row = (id: string, pausedAt: string | null, bookings: unknown[]) => ({
      id, name: id, preferred_name: null, paused_at: pausedAt, archived_at: null, plan_count: plan, bookings, booking_count: [{ count: bookings.length }],
    });
    let rows: Record<string, unknown>[] = [
      row("active-quiet", null, []),
      row("paused-quiet", "2026-12-18T10:00:00.000Z", []),
      row("paused-booked", "2026-12-18T10:00:00.000Z", [booking]),
    ];
    const q: Record<string, unknown> = {};
    for (const m of ["eq", "in", "gte", "order"]) q[m] = () => q;
    q.is = (column: string, value: null) => ((rows = rows.filter((r) => r[column] === value)), q);
    q.range = () => Promise.resolve({ data: rows, error: null, count: rows.length });
    const db = { from: () => ({ select: () => q }) } as unknown as SupabaseClient;

    const briefing = await getOwnerCapacityBriefing({ id: "studio-1", timezone: "UTC" } as Studio, db);
    expect(briefing.clients.totalRecords).toEqual({ known: true, value: 3 });
    expect(briefing.futureTreatmentMinutes).toEqual({ known: true, value: 60 });
    expect(briefing.clients.activeTreatment).toEqual({ known: true, value: 1 });
    expect(briefing.rebookingWorklist).toEqual({ known: true, value: [{ clientId: "active-quiet", name: "active-quiet" }] });
  });
  it("the follow-up list skips paused clients", () => {
    const src = readFileSync("lib/dashboard/clients-needing-attention.ts", "utf8");
    expect(src).toMatch(/c && !c\.archived_at && !c\.paused_at/);
  });
  it("booking pickers do not filter on the pause", () => {
    for (const f of ["app/book/[slug]/actions.ts", "app/(app)/global-search-actions.ts", "app/api/cron/appointment-reminders/route.ts"]) {
      expect(readFileSync(f, "utf8")).not.toContain("paused_at");
    }
  });
});
