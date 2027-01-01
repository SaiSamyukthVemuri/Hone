import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rebookingReminderAllowed } from "@/lib/portal/reminder-preferences";

// Owner decision 13 Dec: a client's portal opt-out also stops rebooking reminders. The sender
// lives in #2200; whichever of #2200 and #2249 merges second must wire this call in.
const SENDER = "lib/rebooking/reminder-run.ts";

function rebookingSenderViolations(source: string | null): string[] {
  if (source === null) return [];
  const faults: string[] = [];
  if (!/import\s*\{[^}]*\brebookingReminderAllowed\b[^}]*\}\s*from\s*"@\/lib\/portal\/reminder-preferences"/.test(source)) {
    faults.push(`${SENDER} does not import rebookingReminderAllowed`);
  }
  const sends = [...source.matchAll(/await send\(/g)].map((m) => m.index ?? 0);
  if (sends.length === 0) faults.push(`${SENDER} has no recognisable send call`);
  for (const at of sends) {
    const before = source.slice(0, at);
    const loop = before.lastIndexOf("for (");
    const check = before.lastIndexOf("rebookingReminderAllowed(");
    if (check < loop) faults.push(`${SENDER} sends without checking rebookingReminderAllowed first in the same loop`);
  }
  return faults;
}

function admin(result: { data: unknown; error: unknown }) {
  const query = { select: () => query, eq: () => query, then: (r: (v: unknown) => unknown) => Promise.resolve(result).then(r) };
  return { from: () => query } as unknown as SupabaseClient;
}

describe("rebooking reminders honour the portal choice", () => {
  it("the rebooking sender, when present, checks the choice before every send", () => {
    expect(rebookingSenderViolations(existsSync(SENDER) ? readFileSync(SENDER, "utf8") : null)).toEqual([]);
  });

  it("the guard catches a sender that skips the check", () => {
    const unchecked = `for (const c of due) {\n  result = await send({ to });\n}`;
    expect(rebookingSenderViolations(unchecked)).toHaveLength(2);
    const checked = `import { rebookingReminderAllowed } from "@/lib/portal/reminder-preferences";\n` +
      `for (const c of due) {\n  if (!(await rebookingReminderAllowed(admin, s, c))) continue;\n  result = await send({ to });\n}`;
    expect(rebookingSenderViolations(checked)).toEqual([]);
    const outside = `import { rebookingReminderAllowed } from "@/lib/portal/reminder-preferences";\n` +
      `await rebookingReminderAllowed(admin, s, c);\nfor (const c of due) {\n  result = await send({ to });\n}`;
    expect(rebookingSenderViolations(outside)).toHaveLength(1);
  });

  it("allows a send only when the client has not turned rebooking emails off", async () => {
    expect(await rebookingReminderAllowed(admin({ data: [], error: null }), "s", "c")).toBe(true);
    expect(await rebookingReminderAllowed(admin({ data: [{ reminder: "email_rebooking", enabled: false }], error: null }), "s", "c")).toBe(false);
    expect(await rebookingReminderAllowed(admin({ data: null, error: { code: "57014", message: "timeout" } }), "s", "c")).toBe(false);
  });
});
