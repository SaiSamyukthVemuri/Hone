import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIGURE_UNAVAILABLE_COPY, figureFrom, unavailableText, type FigureRead } from "@/lib/business-analytics/figure";
describe("a window over the cap makes only that figure unavailable", () => {
  type Overview = { collected: number; lifetime: number; visits: number };
  const reads: { collected: FigureRead<number>; lifetime: FigureRead<number>; visits: FigureRead<number> } = {
    collected: { ok: true, value: 21500 },
    lifetime: { ok: false, reason: "too_many_appointments" },
    visits: { ok: true, value: 4 },
  };
  it("the failing figure says why; the others are untouched; nothing is zero", () => {
    const o = { collected: figureFrom(reads.collected, (x) => x), lifetime: figureFrom(reads.lifetime, (x) => x), visits: figureFrom(reads.visits, (x) => x) };
    expect(o.collected).toEqual({ available: true, value: 21500 });
    expect(o.visits).toEqual({ available: true, value: 4 });
    expect(o.lifetime).toEqual({ available: false, reason: "too_many_appointments" });
    expect(unavailableText("too_many_appointments")).toBe("Unavailable: Too many appointments to summarise this at once.");
    const _typed: Overview | null = null;
    expect(_typed).toBeNull();
  });
  it("every failure reason has words", () => {
    for (const r of ["too_many_appointments", "read_failed", "currency_unknown", "not_reconciled", "no_evidence_read"] as const) expect(FIGURE_UNAVAILABLE_COPY[r].length).toBeGreaterThan(10);
  });
});
const MODULES = ["chart-geometry.ts", "clients-csv.ts", "clients-params.ts", "clients-table.ts", "copy.ts", "figure.ts", "money-format.ts", "money-metrics.ts", "named-clients.ts", "overview-csv.ts", "overview-model.ts", "overview-params.ts", "period.ts", "reconcile.ts", "reconciliation-line.ts", "service-scenarios.ts", "service-value.ts", "sources-csv.ts", "sources-model.ts", "visit-metrics.ts", "waitlist-model.ts"];
describe("the analytics server folder is the only place that reads", () => {
  it("allows only known readers and checks the overview owner gate", () => {
    const dir = path.resolve(__dirname, "../../../lib/business-analytics/server");
    expect(readdirSync(dir).sort()).toEqual(["client-names-read.ts", "monthly-review.ts", "overview-read.ts", "referral-sources-read.ts", "service-forecast.ts", "waitlist-read.ts"]);
    const code = readFileSync(path.join(dir, "overview-read.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).toMatch(/if \(practitioner\.role !== "owner"\) return \{ access: "refused" \};\n  const supabase/);
    expect(code).not.toMatch(/service_role|createServiceClient|admin|\.(insert|update|upsert|delete|rpc)\(|appointment_payments|price_cents/);
  });
});
describe("monthly review boundaries", () => {
  const dir = path.resolve(__dirname, "../../../lib/business-analytics");
  it("reads through the owner session without a privileged client or writes", () => {
    const code = readFileSync(path.join(dir, "server/monthly-review.ts"), "utf8");
    expect(code).not.toMatch(/service_role|createServiceClient|admin|\.(insert|update|upsert|delete|rpc)\(/);
  });
  it("keeps service scenarios behind the studio owner check with no write access", () => {
    const code = readFileSync(path.join(dir, "server/service-forecast.ts"), "utf8");
    expect(code).toMatch(/if \(!practitioner\.active \|\| practitioner\.role !== "owner" \|\| !studio\.id \|\| practitioner\.studio_id !== studio\.id\) return \{ ok: false \};/);
    expect(code).not.toMatch(/service_role|createServiceClient|admin|\.(insert|update|upsert|delete|rpc)\(/);
  });
  it("keeps review calculations separate from application and database code", () => {
    const review = path.join(dir, "review");
    const files = readdirSync(review).sort();
    expect(files).toEqual(["anomalies.ts", "cohorts.ts", "forecast.ts", "history.ts", "report.ts"]);
    for (const file of files) {
      expect(readFileSync(path.join(review, file), "utf8")).not.toMatch(/server-only|@\/lib\/supabase|from "next|from "react|createClient|fetch\(|process\.env|Date\.now|new Date\(\)/);
    }
  });
});
describe("the analytics modules stay pure (no I/O, no routes, no UI, no studio ids)", () => {
  const dir = path.resolve(__dirname, "../../../lib/business-analytics");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  it("has the modules and nothing else", () => {
    expect(files.sort()).toEqual(MODULES);
  });
  for (const f of MODULES) {
    it(`${f} imports no server code, database client, framework or clock`, () => {
      const src = readFileSync(path.join(dir, f), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code).not.toMatch(/server-only|@\/lib\/supabase|from "next|from "react|createClient|\.from\(|fetch\(|process\.env|Date\.now|new Date\(\)/);
      expect(code).not.toMatch(/services\.price_cents|price_cents/);
      expect(src).not.toMatch(/revenue|by payment date/i);
      expect(code).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    });
  }
});
