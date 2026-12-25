import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const ctx = vi.hoisted(() => ({ claims: [] as Record<string, unknown>[], parts: null as ReadonlyMap<string, unknown> | null }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/insurance/claims", notFound: () => { throw new Error("not found"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({}) }));
vi.mock("@/lib/insurance/page", () => ({ ownerInsurance: async () => ({ studio: { id: "s1", timezone: "America/Toronto" }, today: "2027-03-01" }), loadPractitionerNames: async () => new Map() }));
vi.mock("@/lib/insurance/names", () => ({ loadClientNames: async () => new Map([["k", "Ana Example"]]) }));
vi.mock("@/lib/insurance/server", () => ({ loadSettings: async () => null, loadVisits: async () => [], loadCountry: async () => ({ country: "US", currency: "usd" }) }));
vi.mock("@/lib/finance/statement-read", () => ({ loadStatementView: async () => ({ access: "granted", ok: true, label: "February 2027", statement: { visits: [] } }) }));
vi.mock("@/lib/insurance/clearinghouse/server", () => ({ simulatorOn: () => false }));
vi.mock("@/lib/insurance/client-part", () => ({ clientParts: async () => ctx.parts }));
vi.mock("@/lib/insurance/claims-server", () => ({
  loadClaims: async () => ctx.claims, loadUnclaimed: async () => [],
  loadClaim: async () => ({ claim: ctx.claims[0], versions: [ctx.claims[0]], others: [], events: [] }),
}));
vi.mock("@/app/(app)/insurance/actions", () => new Proxy({}, { get: () => vi.fn(), has: () => true }));

import ClaimPage from "@/app/(app)/insurance/claims/[id]/page";
import ClaimsPage from "@/app/(app)/insurance/claims/page";
import ReportPage from "@/app/(app)/insurance/report/page";

const claim = (status: string) => ({
  id: "11111111-1111-4111-8111-111111111111", appointment_id: "v1", client_id: "k", case_id: "i1", payer_id: "p", number: 1, version: 1, root_id: "c", replaces_id: null, status, service_on: "2027-02-10", practitioner_id: "d",
  lines: [], charge_minor: 20000, expected_minor: null, client_minor: null, money_currency: "usd", missing: [], submitted_on: "2027-02-12", submitted_by: "other", reference: null, reason: null, batch_id: null, revision: 1, payments: [],
  snapshot: { visit: { on: "2027-02-10", starts: "10:00", ends: "11:00", service: "Electrolysis" }, chart: null, client: { name: "Ana Example" }, payer: { name: "Fictional Health" }, insurance: {}, diagnoses: [], approval: null, practice: {}, practitioner: { name: "Dov" }, country: "US" },
  split: { total: 20000, client: 3000, insurer: 0, writtenOff: 0, open: 17000, credit: 0, clientOwes: 0, unassigned: 17000 },
});
const text = (page: ReactElement) => renderToStaticMarkup(page).replace(/<[^>]+>/g, " ");
const list = async () => text(await ClaimsPage({ searchParams: Promise.resolve({ show: "all" }) }));
const one = async () => text(await ClaimPage({ params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) }));
beforeEach(() => { ctx.claims = [claim("closed")]; ctx.parts = new Map([["v1", "waiting"]]); });

const report = async () => text(await ReportPage({ searchParams: Promise.resolve({ month: "2027-02" }) }));
const openRows = async () => /Clients owe\s+(\S+).*Not assigned to anyone\s+(\S+)/.exec(await report())?.slice(1);

describe("the open money of a closed claim in the insurance report", () => {
  it("is nobody's while the visit is insured, and when it can't be read who pays", async () => {
    expect(await openRows()).toEqual(["$0.00", "$170.00"]);
    ctx.parts = null;
    expect(await openRows()).toEqual(["$0.00", "$170.00"]);
  });
  it("is the client's once the visit is self-pay", async () => {
    ctx.parts = new Map();
    expect(await openRows()).toEqual(["$170.00", "$0.00"]);
  });
});
describe("money without an owner on a closed claim", () => {
  it("is named on the list and on the claim while the visit is insured", async () => {
    expect(await list()).toContain("isn&#x27;t assigned to anyone");
    expect(await one()).toContain("has no owner yet");
  });
  it("is the client's once the visit is self-pay, on the list and on the claim", async () => {
    ctx.parts = new Map();
    for (const page of [await list(), await one()]) expect(page).not.toMatch(/assigned to anyone|has no owner yet/);
    expect(await list()).toContain("The client owes $170.00 USD.");
    expect(await one()).toMatch(/Client owes\s+\$170\.00/);
  });
  it("is still named when it can't be read whether the visit is self-pay", async () => {
    ctx.parts = null;
    expect(await list()).toContain("isn&#x27;t assigned to anyone");
    expect(await one()).toContain("has no owner yet");
    expect(await one()).toMatch(/Not assigned to anyone\s+\$170\.00/);
  });
  it("is named on an answered claim, whatever the client's part is", async () => {
    ctx.claims = [claim("answered")]; ctx.parts = new Map();
    expect(await list()).toContain("isn&#x27;t assigned to anyone");
    expect(await one()).toContain("Set the client&#x27;s share");
  });
});
