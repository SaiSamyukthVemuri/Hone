import { setImmediate } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RecordsPage from "@/app/(app)/records/page";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: vi.fn(async () => ({
    practitioner: { role: "practitioner" },
    studio: { id: "studio-1", timezone: "UTC" },
  })),
}));
vi.mock("next/navigation", async (orig) => {
  const navigation = await orig<typeof import("next/navigation")>();
  return { ...navigation, useRouter: () => ({}), unstable_rethrow: vi.fn(navigation.unstable_rethrow) };
});

const client = { id: "0b9f3c64-1111-4222-8333-444455556666", name: "Alex Gray" };
const audit = "record_keeping_audit_events";
const rows: Record<string, unknown[]> = {
  sessions: [{ id: "visit", client_id: client.id, clients: client, modality: "laser" }],
  session_blocks: [{ id: "block", session_id: "visit", block_name: "Treatment area" }],
  [audit]: [{ id: "event", record_type: "session_aftercare", record_id: "visit", action: "aftercare_marked" }],
};
const requests: string[] = [];
const failures = new Set<string>();
let sessionQuery: URLSearchParams;
const supabase = createClient("https://fixture.invalid", "fixture", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      const table = pathname.split("/").at(-1)!;
      requests.push(table);
      if (table === "sessions") sessionQuery = searchParams;
      if (table === "clients") {
        await setImmediate();
        requests.push("roster reply");
      }
      if (failures.has(table)) return Response.json({ code: "57014" }, { status: 400 });
      const data = rows[table] ?? [];
      return Response.json(data, { headers: { "content-range": data.length ? "0-0/1" : "*/0" } });
    },
  },
});

async function render(clientId?: string) {
  return renderToStaticMarkup(await RecordsPage({ searchParams: Promise.resolve({ section: "procedures", clientId }) }));
}

beforeEach(() => {
  rows.clients = [client];
  sessionQuery = new URLSearchParams();
  requests.length = 0;
  failures.clear();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe("procedure register reads", () => {
  it.each([undefined, client.id])("loads treatment details during the roster read and waits to read history (%s)", async (id) => {
    const html = await render(id);
    expect(requests.slice(0, requests.indexOf("roster reply"))).toContain("session_block_areas");
    expect(requests.slice(-2)).toEqual(["roster reply", audit]);
    expect(sessionQuery.get("studio_id")).toBe("eq.studio-1");
    expect(sessionQuery.get("client_id")).toBe(id ? `eq.${id}` : null);
    expect(html).toContain("Marked: risks explained and aftercare provided");
    expect(html).toContain(client.name);
  });

  it("keeps the session filter if the selected client has left the active roster", async () => {
    rows.clients = [];
    const html = await render(client.id);
    expect(sessionQuery.get("client_id")).toBe(`eq.${client.id}`);
    expect(html).toContain("the selected client");
    expect(html).toContain(client.name);
    expect(html).not.toContain(`<option value="${client.id}"`);
  });

  it("does not start either read without a practitioner", async () => {
    vi.mocked(requirePractitionerWithStudio).mockRejectedValueOnce(new Error("denied"));
    await expect(render()).rejects.toThrow("denied");
    expect(requests).toEqual([]);
  });

  it("gives a roster failure priority even when the session read fails first", async () => {
    failures.add("clients");
    failures.add("sessions");
    expect(await render()).toContain("Try again");
    expect(requests).toContain("sessions");
    expect(unstable_rethrow).toHaveBeenCalledWith(new Error("Failed to load clients"));
    expect(requests).not.toContain(audit);
  });

  it("reports an early session failure once the roster succeeds", async () => {
    failures.add("sessions");
    expect(await render()).toContain("Try again");
    expect(unstable_rethrow).toHaveBeenCalledWith(new Error("Failed to load procedure records"));
    expect(requests).not.toContain(audit);
  });

  it("withholds history on roster failure and reads both sources afresh on retry", async () => {
    failures.add("clients");
    const html = await render(client.id);
    expect(html).toContain("Try again");
    expect(html).not.toContain(client.name);
    expect(requests).not.toContain(audit);
    failures.clear();
    requests.length = 0;
    expect(await render(client.id)).toContain("Session register");
    expect(requests).toEqual(expect.arrayContaining(["clients", "sessions", audit]));
  });
});
