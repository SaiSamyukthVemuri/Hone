import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as clientsGET } from "@/app/(app)/financials/analytics/clients/export.csv/route";
import { GET as sourcesGET } from "@/app/(app)/financials/analytics/sources/export.csv/route";
import { clientsCsv } from "@/lib/business-analytics/clients-csv";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { sourcesCsv } from "@/lib/business-analytics/sources-csv";
import { NOW, STUDIO, id, studio, studioClient, type Row } from "../../lib/business-analytics/helpers-synthetic-studio";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: () => ({ practitioner: { role: "owner" }, studio }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: () => ({ ok: true, jurisdiction: { currency: "cad" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => client }));

const visit = (n: number, person: number, day: string, status = "completed") => {
  const starts_at = day + "T16:00:00Z";
  return { id: id(n), client_id: id(person), studio_id: STUDIO, starts_at, __t: Date.parse(starts_at), status, referral_source: "other", practitioner_id: "pr-1", service_id: null, duration_minutes: 30 };
};
const appointments = [
  visit(1, 11, "2026-06-05"), visit(2, 11, "2026-10-05"),
  visit(3, 11, "2026-11-02"), visit(4, 12, "2026-11-03"), visit(5, 13, "2026-11-04"),
  visit(6, 11, "2026-11-27", "confirmed"),
];
const settlements = appointments.slice(0, 4).map((a, i) => ({
  appointment_id: a.id, studio_id: STUDIO, superseded_at: null, method: "paid_cash", amount_cents: 1000 + i, currency: "cad", quoted_amount_cents: 1000 + i,
}));
const clients: Row[] = [
  { id: id(11), name: "Listed", preferred_name: "Preferred", archived_at: null, studio_id: STUDIO },
  { id: id(12), name: "Archived", archived_at: "2026-11-05", studio_id: STUDIO },
  { id: id(13), name: "  ", archived_at: null, studio_id: STUDIO },
];
let client: ReturnType<typeof studioClient>["client"];
const getClients = (query = "") => clientsGET(new NextRequest("https://example.invalid/financials/analytics/clients/export.csv" + query));
const getSources = () => sourcesGET(new NextRequest("https://example.invalid/financials/analytics/sources/export.csv"));

beforeEach(() => {
  client = studioClient({ appointments, settlements, clients }).client;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Clients CSV with the real report loader", () => {
  it("keeps all period totals and name suppression while reading only the period's ledger", async () => {
    const from = vi.spyOn(client, "from");
    const options = { sort: "lifetime", chip: "no_next_booking", page: 2 } as const;
    const page = await loadOverview({ role: "owner" }, studio, "cad", {}, { strict: false, clients: options }, NOW, client);
    if (page.access !== "granted" || !page.ok) throw new Error("expected a Clients page");
    expect(page.view.clientsTable).toMatchObject({ available: true, value: { lifetime: { available: true } } });
    const paymentReads = () => from.mock.calls.filter(([table]) => table === "appointment_settlements");
    expect(paymentReads()).toHaveLength(3);
    from.mockClear();

    const response = await getClients("?sort=lifetime&chip=no_next_booking&page=2");
    expect(response.status).toBe(200);
    const csv = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect(csv).toBe(clientsCsv(page.view, { preparedOn: "2026-11-19" }));
    expect(csv).toContain("Clients seen in this period,3,");
    expect(csv).toContain("Clients that can be listed,1,");
    expect(csv).toContain("Seen clients not listed,2,");
    expect(csv).toContain("No next booking,0,");
    expect(csv).toContain("Seen clients with no confirmed payment,1,");
    expect(csv).toContain("Paid in period across every client seen,20.05,CAD");
    expect(csv).not.toContain("Preferred");
    expect(paymentReads()).toHaveLength(1);
  });

  it.each(["clients", "appointment_settlements"])("keeps failed %s reads visible and suppresses payment totals", async (failed) => {
    client = studioClient({
      appointments,
      settlements: failed === "appointment_settlements" ? null : settlements,
      clients: failed === "clients" ? null : clients,
    }).client;
    const csv = await (await getClients()).text();
    expect(csv).toContain("Clients seen in this period,3,");
    expect(csv).toContain("Paid in period across every client seen,Unavailable:");
    expect(csv.includes("Client table,Unavailable:")).toBe(failed === "clients");
  });
});

describe("Sources CSV with the real report loader", () => {
  it("uses the current ledger and referral rows and skips comparison payments", async () => {
    const from = vi.spyOn(client, "from");
    const page = await loadOverview({ role: "owner" }, studio, "cad", {}, { strict: false, names: false, sources: true }, NOW, client);
    if (page.access !== "granted" || !page.ok) throw new Error("expected a Sources page");
    const paymentReads = () => from.mock.calls.filter(([table]) => table === "appointment_settlements");
    expect(paymentReads()).toHaveLength(2);
    from.mockClear();

    const response = await getSources();
    expect(response.status).toBe(200);
    const csv = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect(csv).toBe(sourcesCsv(page.view, { preparedOn: "2026-11-19" }));
    expect(csv).toContain("Total,2,3,20.05,CAD");
    expect(from).not.toHaveBeenCalledWith("clients");
    expect(paymentReads()).toHaveLength(1);
  });

  it("keeps the booking counts when current money is unavailable", async () => {
    client = studioClient({ appointments, settlements: null, clients }).client;
    const response = await getSources();
    expect(response.status).toBe(200);
    const csv = await response.text();
    expect(csv).toContain("Collected,Unavailable:");
    expect(csv).toContain("Total,2,3,Not available,");
  });
});
