import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { otherClientsHoldReservations } from "@/lib/booking/holds";

const rows = [
  { id: "named-a", starts_at: "2027-01-05T15:00:00Z", ends_at: "2027-01-05T16:00:00Z", practitioner_id: "a" },
  { id: "named-b", starts_at: "2027-01-05T15:00:00Z", ends_at: "2027-01-05T16:00:00Z", practitioner_id: "b" },
  { id: "unassigned", starts_at: "2027-01-05T17:00:00Z", ends_at: "2027-01-05T18:00:00Z", practitioner_id: null },
];

function admin() {
  const q: Record<string, unknown> = {};
  for (const k of ["from", "select", "eq", "neq", "is", "gt", "lt"]) q[k] = () => q;
  (q as { then: unknown }).then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
  return q as never;
}

const base = { studioId: "s", viewerClientId: "me", fromIso: "2027-01-05T00:00:00Z", toIso: "2027-01-06T12:00:00Z", bufferMinutes: 0 };

describe("otherClientsHoldReservations practitioner scope", () => {
  it("blocks with every hold when no practitioner is chosen", async () => {
    const r = await otherClientsHoldReservations(admin(), base);
    expect(r.ok && r.rows.map((x) => x.source_id)).toEqual(["named-a", "named-b", "unassigned"]);
  });
  it("blocks practitioner B only with B's holds and unassigned holds", async () => {
    const r = await otherClientsHoldReservations(admin(), { ...base, practitionerId: "b" });
    expect(r.ok && r.rows.map((x) => x.source_id)).toEqual(["named-b", "unassigned"]);
  });
});
