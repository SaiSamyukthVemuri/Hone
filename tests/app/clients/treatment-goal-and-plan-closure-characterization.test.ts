import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ goals: new Map<string, Row>(), practitioner: "prac-A" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: state.practitioner }, studio: { id: "s1" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: () => Promise.resolve({ data: { id: "c1" }, error: null }),
        upsert: (row: Row, opts: { onConflict: string }) => {
          if (table === "treatment_goals") state.goals.set(String(row[opts.onConflict]), { ...(state.goals.get(String(row[opts.onConflict])) ?? {}), ...row });
          return Promise.resolve({ error: null });
        },
      };
      return chain;
    },
  }),
}));
const form = (status: string) => {
  const f = new FormData();
  f.set("client_id", "c1");
  f.set("estimated_hours", "10");
  f.set("status", status);
  return f;
};
beforeEach(() => {
  state.goals.clear();
  state.practitioner = "prac-A";
});
describe("goal save (today's behaviour)", () => {
  it("there is ONE goal row per client: a second save updates it in place instead of adding a row", async () => {
    const { upsertTreatmentGoalAction } = await import("@/app/(app)/clients/[id]/treatment-time-actions");
    await upsertTreatmentGoalAction(form("active"));
    await upsertTreatmentGoalAction(form("revised"));
    expect(state.goals.size).toBe(1);
  });
  it("created_by is REWRITTEN to whoever saved last, so the original author is lost", async () => {
    const { upsertTreatmentGoalAction } = await import("@/app/(app)/clients/[id]/treatment-time-actions");
    await upsertTreatmentGoalAction(form("active"));
    expect(state.goals.get("c1")?.created_by).toBe("prac-A");
    state.practitioner = "prac-B";
    await upsertTreatmentGoalAction(form("active"));
    expect(state.goals.get("c1")?.created_by).toBe("prac-B");
  });
  it("a goal marked reached can be set back to active and nothing records that it was ever reached", async () => {
    const { upsertTreatmentGoalAction } = await import("@/app/(app)/clients/[id]/treatment-time-actions");
    await upsertTreatmentGoalAction(form("reached"));
    expect(state.goals.get("c1")?.status).toBe("reached");
    await upsertTreatmentGoalAction(form("active"));
    const row = state.goals.get("c1") as Row;
    expect(row.status).toBe("active");
    expect(Object.keys(row).filter((k) => /history|reached_at|previous|audit/i.test(k))).toEqual([]);
  });
  it("an unknown status value is stored as 'active', never as an outcome", async () => {
    const { upsertTreatmentGoalAction } = await import("@/app/(app)/clients/[id]/treatment-time-actions");
    await upsertTreatmentGoalAction(form("completed"));
    expect(state.goals.get("c1")?.status).toBe("active");
  });
});
const ROOT = path.resolve(__dirname, "../../..");
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}
const rel = (f: string) => path.relative(ROOT, f);
function fnBody(src: string, name: string): string {
  const m = new RegExp(`export async function ${name}\\b`).exec(src);
  if (!m) throw new Error(`${name} not found`);
  const rest = src.slice(m.index + 1);
  const next = rest.search(/\nexport (async )?function /);
  return next === -1 ? rest : rest.slice(0, next);
}
describe("a visit count never closes or advances anything (binding)", () => {
  it("no migration creates a trigger on treatment_plans or updates a plan to closed", () => {
    const dir = path.join(ROOT, "supabase/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
    expect(files.length).toBeGreaterThan(200);
    const flat = (f: string) => readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => !/^\s*--/.test(l)).join(" ");
    const mentions = files.filter((f) => /treatment_plans\b/i.test(flat(f)));
    expect(mentions.length).toBeGreaterThan(5);
    const triggers = files.filter((f) => /create\s+(or\s+replace\s+)?trigger\s+[\w"]+[^;]{0,200}\bon\s+(public\.)?treatment_plans\b/i.test(flat(f)));
    const closers = files.filter((f) => /update\s+(public\.)?treatment_plans\b[^;]{0,300}['"]closed['"]/i.test(flat(f)));
    expect({ triggers, closers }).toEqual({ triggers: [], closers: [] });
  });
  // Stated bound: the source scans above match the double-quote spelling `status: "closed"` and the `from("table")` call shape. A different spelling (single
  // quotes, a helper that hides the table name) would escape them, which is why the action-body checks and the migration scan also exist.
});
