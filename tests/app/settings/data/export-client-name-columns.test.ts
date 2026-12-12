import { describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
const CLIENTS = [
  { id: "client-mia", name: "Zachary Quill", preferred_name: "Mia Bern" },
  { id: "client-plain", name: "Robin Plain", preferred_name: null },
];
const ROWS: Record<string, unknown[]> = {
  clients: CLIENTS,
  appointments: [
    { id: "appt-1", client_id: "client-mia", practitioner_id: null, service_id: null, status: "scheduled" },
    { id: "appt-2", client_id: "client-plain", practitioner_id: null, service_id: null, status: "scheduled" },
  ],
  treatment_plans: [{ id: "plan-1", client_id: "client-mia", name: "Upper lip" }],
  treatment_plan_stages: [{ id: "stage-1", plan_id: "plan-1", name: "Stage one" }],
  client_clinical_notes: [{
    id: "note-1", client_id: "client-mia", practitioner_id: "prac-1", kind: "consultation", body: "Synthetic note",
    areas: [], occurred_at: "2026-12-01T10:00:00.000Z", supersedes_note_id: null, created_at: "2026-12-01T10:00:00.000Z",
  }],
  client_budget_context: [{ client_id: "client-mia", budget_level: null, budget_notes: "Synthetic", updated_by_practitioner_id: null }],
};
function builder(table: string, url: URL = new URL(`http://stub/${table}`)): unknown {
  const target = {
    url,
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: ROWS[table] ?? [], error: null, count: (ROWS[table] ?? []).length }).then(resolve),
  };
  return new Proxy(target, {
    get(t, prop) {
      if (prop === "then") return t.then;
      if (prop === "maybeSingle" && table === "practitioners") return async () => ({
        data: { id: "prac-1", user_id: "user-1", studio_id: "studio-1", active: true, role: "owner" }, error: null,
      });
      if (prop === "url") return t.url;
      if (prop === "select") {
        return (columns: unknown) => {
          url.searchParams.set("select", String(columns).replace(/\s+/g, ""));
          return builder(table, url);
        };
      }
      return () => builder(table, url);
    },
  });
}
function makeClient() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
    async rpc(name: string) {
      if (name === "export_waitlist_decline_answers") return { data: [], error: null };
      return { data: true, error: null };
    },
    from: (table: string) => builder(table),
  };
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => makeClient() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => makeClient() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", user_id: "user-1", role: "owner", active: true },
    studio: { id: "studio-1", name: "Willow Electrolysis" },
  }),
}));
async function csv(zip: JSZip, file: string): Promise<Record<string, string>[]> {
  const [header, ...rows] = (await zip.files[file].async("string")).trim().split("\n").map((l) => l.replace(/\r$/, "").split(","));
  return rows.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
}
async function archive(): Promise<JSZip> {
  const { exportStudioDataAction } = await import("@/app/(app)/settings/data/actions");
  const result = await exportStudioDataAction();
  if (!result.ok) throw new Error(`export refused: ${result.error}`);
  return JSZip.loadAsync(Buffer.from(result.base64, "base64"));
}
describe("the full data export carries the stored name and the preferred name as separate fields (D6)", () => {
  it("clients.csv has name and preferred_name side by side", async () => {
    const rows = await csv(await archive(), "clients.csv");
    const mia = rows.find((r) => r.id === "client-mia");
    expect(mia?.name).toBe("Zachary Quill");
    expect(mia?.preferred_name).toBe("Mia Bern");
    expect(rows.find((r) => r.id === "client-plain")?.preferred_name).toBe("");
  });
  it.each([
    ["appointments.csv", "appt-1"],
    ["treatment_plans.csv", "plan-1"],
    ["treatment_plan_stages.csv", "stage-1"],
    ["client_clinical_notes.csv", "note-1"],
    ["client_budget_context.csv", null],
  ] as const)("%s keeps client_name as the stored name and adds client_preferred_name beside it", async (file, id) => {
    const rows = await csv(await archive(), file);
    const row = id === null ? rows[0] : rows.find((r) => r.id === id);
    expect(row?.client_name).toBe("Zachary Quill");
    expect(row?.client_preferred_name).toBe("Mia Bern");
  });
  it("a client without a preferred name leaves client_preferred_name empty, never a copy of the stored name", async () => {
    const rows = await csv(await archive(), "appointments.csv");
    const plain = rows.find((r) => r.id === "appt-2");
    expect(plain?.client_name).toBe("Robin Plain");
    expect(plain?.client_preferred_name).toBe("");
  });
});
