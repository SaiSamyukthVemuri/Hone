import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";

import { NOW, studio, studioClient } from "./helpers-synthetic-studio";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({}));
vi.mock("@/lib/finance/statement-money-read", async (original) => {
  const real = await original<typeof import("@/lib/finance/statement-money-read")>();
  return { ...real, readMoneyForAppointments: vi.fn(real.readMoneyForAppointments) };
});

const money = vi.mocked(readMoneyForAppointments);
const unavailable = { available: false, reason: "read_failed" };

function loadClients(appointmentReads: "shared" | "separate", currentClient: string | null) {
  function visit(id: string, date: string, clientId: string | null) {
    const startsAt = date + "T15:00:00Z";
    return { id, studio_id: studio.id, client_id: clientId, starts_at: startsAt, __t: Date.parse(startsAt), status: "completed", practitioner_id: "pr-1" };
  }
  const { client } = studioClient({
    appointments: [
      visit("earlier", "2026-09-10", "returning"),
      visit("comparison", "2026-10-12", "other"),
      visit("current", "2026-11-10", currentClient),
    ],
    settlements: [],
    clients: [],
  });
  return loadOverview({ role: "owner" }, studio, "cad", {}, {
    strict: false, appointmentReads, clients: { sort: "lifetime", chip: "all", page: 1 },
  }, NOW, client);
}

describe("Clients lifetime money when a read fails", () => {
  beforeEach(() => { money.mockReset(); });

  it.each(["shared", "separate"] as const)("keeps only comparison money when a current visit has no client (%s)", async (strategy) => {
    const result = await loadClients(strategy, null);
    expect(result).toMatchObject({
      access: "granted", ok: true, view: { clientsTable: unavailable, clientsReconciliation: unavailable },
    });
    expect(money.mock.calls.flatMap(([, , ids]) => ids)).toEqual(["comparison"]);
  });

  it("still reads the returning client's earlier visits when only current money fails", async () => {
    const real = await vi.importActual<typeof import("@/lib/finance/statement-money-read")>("@/lib/finance/statement-money-read");
    money.mockImplementation((client, studioId, ids) => ids.includes("current")
      ? Promise.resolve({ ok: false })
      : real.readMoneyForAppointments(client, studioId, ids));

    const result = await loadClients("shared", "returning");
    expect(result).toMatchObject({
      ok: true, view: { clientsTable: { available: true, value: { periodMoney: unavailable, lifetime: unavailable } } },
    });
    expect(money.mock.calls.flatMap(([, , ids]) => ids).sort()).toEqual(["comparison", "current", "earlier"]);
  });
});
