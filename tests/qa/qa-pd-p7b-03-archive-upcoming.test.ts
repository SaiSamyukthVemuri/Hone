import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  upcoming: [] as Array<{ id: string; starts_at: string }>,
  readError: null as { message: string } | null,
  appointmentFilters: {} as Record<string, unknown>,
  writes: [] as Array<{ table: string; patch: Record<string, unknown> }>,
  auditCalls: 0,
}));

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "actor-A", role: "owner", active: true },
    studio: { id: "studio-A", timezone: "America/Toronto" },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit/governed-writes", () => ({
  recordClientArchiveAudit: async () => {
    state.auditCalls++;
    return { error: null };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: () => {
        const filters: Record<string, unknown> = { table };
        const chain = {
          eq: (k: string, v: unknown) => { filters[k] = v; return chain; },
          in: (k: string, v: unknown) => { filters[`in:${k}`] = v; return chain; },
          gt: (k: string, v: unknown) => { filters[`gt:${k}`] = v; return chain; },
          order: () => chain,
          limit: async () => {
            state.appointmentFilters = filters;
            return { data: state.readError ? null : state.upcoming, error: state.readError };
          },
          maybeSingle: async () => ({ data: { id: "client-A" }, error: null }),
        };
        return chain;
      },
      update: (patch: Record<string, unknown>) => {
        state.writes.push({ table, patch });
        const chain = { eq: () => chain, is: () => chain, then: (r: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(r) };
        return chain;
      },
    }),
  }),
}));

async function archive() {
  const { archiveClientAction } = await import("@/app/(app)/clients/[id]/actions");
  const form = new FormData();
  form.set("client_id", "client-A");
  return archiveClientAction(form);
}

describe("PD-P7B-03: archiving waits until upcoming appointments are resolved", () => {
  beforeEach(() => {
    state.upcoming = [];
    state.readError = null;
    state.appointmentFilters = {};
    state.writes = [];
    state.auditCalls = 0;
  });

  it("refuses to archive while a future confirmed appointment exists, and sends the owner back to see it", async () => {
    state.upcoming = [{ id: "appt-1", starts_at: "2027-01-05T15:00:00.000Z" }];
    await expect(archive()).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: expect.stringContaining(";/clients/client-A/edit?archive=blocked;"),
    });
    expect(state.writes).toEqual([]);
    expect(state.auditCalls).toBe(0);
  });

  it("never cancels the appointment or touches reminders when it refuses", async () => {
    state.upcoming = [{ id: "appt-1", starts_at: "2027-01-05T15:00:00.000Z" }];
    await expect(archive()).rejects.toThrow();
    expect(state.writes.filter((w) => w.table !== "clients")).toEqual([]);
  });

  it("checks only this client's future confirmed appointments in this studio", async () => {
    const before = Date.now();
    await expect(archive()).rejects.toMatchObject({ digest: expect.stringContaining(";/clients;") });
    const f = state.appointmentFilters;
    expect(f.table).toBe("appointments");
    expect(f.studio_id).toBe("studio-A");
    expect(f.client_id).toBe("client-A");
    expect(f["in:status"]).toEqual(["confirmed"]);
    expect(Date.parse(f["gt:starts_at"] as string)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("archives as before when nothing is upcoming", async () => {
    await expect(archive()).rejects.toMatchObject({ digest: expect.stringContaining(";/clients;") });
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].table).toBe("clients");
    expect(state.writes[0].patch.archived_by).toBe("actor-A");
    expect(state.auditCalls).toBe(1);
  });

  it("fails closed when the appointment check cannot run", async () => {
    state.readError = { message: "boom" };
    await expect(archive()).rejects.toThrow(/Nothing was archived/);
    expect(state.writes).toEqual([]);
  });

  it("shows the upcoming appointments in place of the archive button", async () => {
    const { ArchiveClientControl } = await import("@/app/(app)/clients/[id]/edit/ArchiveClientControl");
    const html = renderToStaticMarkup(
      createElement(ArchiveClientControl, {
        clientId: "client-A",
        clientName: "Avery",
        upcomingAppointments: [
          { id: "a1", label: "Jan 5, 2027, 10:00 AM" },
          { id: "a2", label: "Jan 19, 2027, 10:00 AM" },
        ],
        blockedNotice: true,
      }),
    );
    expect(html).toContain('data-testid="archive-blocked-upcoming"');
    expect(html).toContain("Nothing was archived.");
    expect(html).toContain("Avery has 2 upcoming appointments");
    expect(html).toContain("Jan 5, 2027, 10:00 AM");
    expect(html).toContain("Jan 19, 2027, 10:00 AM");
    expect(html).not.toContain("Archive client");
  });

  it("offers archiving as before when nothing is upcoming, and hides it when the check failed", async () => {
    const { ArchiveClientControl } = await import("@/app/(app)/clients/[id]/edit/ArchiveClientControl");
    expect(renderToStaticMarkup(createElement(ArchiveClientControl, { clientId: "c", clientName: "Avery" }))).toContain("Archive client");
    const failed = renderToStaticMarkup(createElement(ArchiveClientControl, { clientId: "c", clientName: "Avery", upcomingCheckFailed: true }));
    expect(failed).toContain('data-testid="archive-upcoming-unavailable"');
    expect(failed).not.toContain("Archive client");
  });

  it("the edit page loads the same check and passes it to the control", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/clients/[id]/edit/page.tsx"), "utf8");
    expect(page).toMatch(/futureAppointmentsBlockingArchive\(supabase, studio\.id, id, new Date\(\)\.toISOString\(\)\)/);
    expect(page).toMatch(/blockedNotice=\{archiveBlocked\}/);
  });
});

describe("PD-P7B-03: a long list of upcoming appointments", () => {
  it("says there are more than the listed ones instead of a wrong count", async () => {
    const { ArchiveClientControl } = await import("@/app/(app)/clients/[id]/edit/ArchiveClientControl");
    const upcomingAppointments = Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, label: `Visit ${i}` }));
    const html = renderToStaticMarkup(createElement(ArchiveClientControl, { clientId: "c", clientName: "Avery", upcomingAppointments, upcomingMore: true }));
    expect(html).toContain("Avery has more than 20 upcoming appointments");
    expect(html).toContain("The next 20 are listed.");
    expect(html).not.toContain("Archive client");
  });

  it("the guard reads one row past the list limit to know there are more", async () => {
    const { futureAppointmentsBlockingArchive, ARCHIVE_BLOCKING_LIST_LIMIT } = await import("@/lib/clients/archive-guard");
    const rows = Array.from({ length: ARCHIVE_BLOCKING_LIST_LIMIT + 1 }, (_, i) => ({ id: `a${i}`, starts_at: "2027-01-01T00:00:00Z" }));
    let limit = 0;
    const chain = { select: () => chain, eq: () => chain, in: () => chain, gt: () => chain, order: () => chain, limit: async (n: number) => { limit = n; return { data: rows.slice(0, n), error: null }; } };
    const r = await futureAppointmentsBlockingArchive({ from: () => chain } as never, "s", "c", "2026-12-17T00:00:00Z");
    expect(limit).toBe(ARCHIVE_BLOCKING_LIST_LIMIT + 1);
    expect(r).toMatchObject({ ok: true, more: true });
    expect(r.ok && r.appointments).toHaveLength(ARCHIVE_BLOCKING_LIST_LIMIT);
  });
});
