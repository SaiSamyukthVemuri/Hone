import { describe, expect, it } from "vitest";
import { readResourceInventory, RESOURCES_BY_DIVERGENT_MIGRATION } from "@/lib/export/resource-inventory";

type Answer = "present" | "private" | "missing" | "broken" | "throws";
const missing = (t: string) => ({ code: "PGRST205", message: `Could not find the table 'public.${t}' in the schema cache` });
function database(answers: Record<string, Answer>) {
  const asked: string[] = [];
  return {
    asked,
    from: (table: string) => ({
      select: () => ({
        limit: async (n: number) => {
          asked.push(`${table}:${n}`);
          const answer = answers[table] ?? "present";
          if (answer === "throws") throw new Error("network");
          return { error: answer === "present" ? null : answer === "private" ? { code: "42501", message: "permission denied" } : answer === "missing" ? missing(table) : { code: "57014", message: "timeout" } };
        },
      }),
    }),
  };
}
const names = (i: Awaited<ReturnType<typeof readResourceInventory>>) => [...(i?.pending ?? []), ...(i?.excluded ?? [])].map((e) => e.resource);

describe("what the export says it leaves out follows the connected database", () => {
  it("production's history: lists the permission records and none of the record types it does not have", async () => {
    const listed = names(await readResourceInventory(database({ permission_catalog: "private", waitlist_times_feedback: "missing", client_id_photos: "missing", payment_refund_failure_reviews: "missing" })));
    expect(listed).toEqual(expect.arrayContaining([...RESOURCES_BY_DIVERGENT_MIGRATION["0287"]]));
    for (const m of ["0319", "0375", "0443"] as const) for (const r of RESOURCES_BY_DIVERGENT_MIGRATION[m]) expect(listed).not.toContain(r);
  });
  it("the repository history: the reverse", async () => {
    const listed = names(await readResourceInventory(database({ permission_catalog: "missing" })));
    for (const r of RESOURCES_BY_DIVERGENT_MIGRATION["0287"]) expect(listed).not.toContain(r);
    for (const m of ["0319", "0375", "0443"] as const) expect(listed).toEqual(expect.arrayContaining([...RESOURCES_BY_DIVERGENT_MIGRATION[m]]));
  });
  it.each(["broken", "throws"] as const)("answers null, never a guess, when a table's presence is unknown (%s)", async (answer) => {
    expect(await readResourceInventory(database({ client_id_photos: answer }))).toBeNull();
  });
  it("asks once per migration and reads no row", async () => {
    const db = database({});
    await readResourceInventory(db);
    expect(db.asked.sort()).toEqual(Object.values(RESOURCES_BY_DIVERGENT_MIGRATION).map((r) => `${r[0]}:0`).sort());
  });
});
