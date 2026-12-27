import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const QUERIES_PATH = path.resolve(
  __dirname,
  "../../../lib/supabase/queries.ts",
);
const SOURCE = readFileSync(QUERIES_PATH, "utf8");
function helperBlock(): string {
  const match = SOURCE.match(
    /export async function getAppointmentsForClientProfile[\s\S]*?\n\}/,
  );
  if (!match) {
    throw new Error("getAppointmentsForClientProfile not found in queries.ts");
  }
  return match[0];
}
describe("getAppointmentsForClientProfile scope + shape", () => {
  it("queries appointments scoped to (studio_id, client_id)", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/\.eq\(\s*["']studio_id["']\s*,\s*studioId\s*\)/);
    expect(fn).toMatch(/\.eq\(\s*["']client_id["']\s*,\s*clientId\s*\)/);
  });
  it("returns all four statuses (no .eq on status)", () => {
    const fn = helperBlock();
    expect(fn).not.toMatch(/\.eq\(\s*["']status["']/);
  });
  it("orders results newest-first and caps the result set", () => {
    const fn = helperBlock();
    expect(fn).toMatch(
      /\.order\(\s*["']starts_at["']\s*,\s*\{\s*ascending:\s*false\s*\}\s*\)/,
    );
    expect(fn).toMatch(/CLIENT_APPOINTMENT_TIMELINE_LIMIT/);
    expect(SOURCE).toMatch(/CLIENT_APPOINTMENT_TIMELINE_LIMIT\s*=\s*100/);
  });
  it("loads linked sessions via the PR #156 appointment_id FK", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/\.in\(\s*["']appointment_id["']\s*,\s*apptIds\s*\)/);
    expect(fn).toMatch(
      /\.select\(\s*["']id, started_at, modality, appointment_id, session_blocks\(deleted_at\), electrolysis_entries\(deleted_at\), laser_entries\(deleted_at\)["']\s*\)/,
    );
  });
  it("filters out soft-deleted sessions when building the linked-session map", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/\.is\(\s*["']deleted_at["']\s*,\s*null\s*\)/);
  });
  it("keeps the newest chart as the linked one, lists the others, and counts the visit as charted when one of them is", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/latestByAppointment\s*=\s*new Map/);
    expect(fn).toMatch(/if \(latest\) \{\s*latest\.charted \|\|= charted;\s*otherCharts\.set\(s\.appointment_id,[\s\S]*?continue;/);
  });
  it("uses the authenticated RLS server client (no admin / service role)", () => {
    const fn = helperBlock();
    expect(fn).not.toMatch(/createAdminClient|admin-server/);
    expect(fn).toMatch(/await createClient\(\)/);
  });
});
