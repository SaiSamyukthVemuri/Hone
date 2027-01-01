import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINK_CHART_CODES, linkChartOutcome } from "@/lib/sessions/link-chart-to-visit";

// #2326 follow-up (a): every code link_chart_to_appointment (0516) can return becomes a plain sentence. LAW 7: a
// refusal names the condition, never the code.
const migration = readFileSync(join(process.cwd(), "supabase/migrations/0516_link_chart_to_appointment.sql"), "utf8");
const returned = [...new Set([...migration.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))].filter((c) =>
  /^(linked|already_linked|not_owner|not_found|linked_elsewhere|chart_finalized|different_client|different_practitioner|not_checkout_eligible|appointment_has_chart|chart_has_card_attempt)$/.test(c),
);

describe("link chart outcomes", () => {
  it("covers every code the command returns", () => {
    const fromSql = [...migration.matchAll(/return (?:case when [^']*'([a-z_]+)' else '([a-z_]+)' end|'([a-z_]+)')/g)]
      .flatMap((m) => [m[1], m[2], m[3]])
      .filter(Boolean);
    expect(new Set(fromSql)).toEqual(new Set(LINK_CHART_CODES));
    expect(returned.length).toBeGreaterThan(0);
  });

  it("linked and already_linked are success", () => {
    expect(linkChartOutcome("linked")).toEqual({ ok: true });
    expect(linkChartOutcome("already_linked")).toEqual({ ok: true });
  });

  it.each(LINK_CHART_CODES.filter((c) => c !== "linked" && c !== "already_linked"))("%s is a plain sentence", (code) => {
    const r = linkChartOutcome(code);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).not.toContain(code);
    expect(r.error).not.toMatch(/_|—/);
    expect(r.error).toMatch(/\.$/);
  });

  it("a card attempt that never charged is not called a charge", () => {
    const r = linkChartOutcome("chart_has_card_attempt");
    if (r.ok) throw new Error("expected a refusal");
    expect(r.error).not.toMatch(/already charged/);
    expect(r.error).toMatch(/card payment was already started/);
  });

  it("an unexpected answer is a refusal, never success", () => {
    const r = linkChartOutcome("something_new");
    expect(r.ok).toBe(false);
    expect(linkChartOutcome(null).ok).toBe(false);
  });
});
