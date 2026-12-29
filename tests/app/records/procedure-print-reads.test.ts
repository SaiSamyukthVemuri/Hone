import { setImmediate } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import RecordKeepingPrintPage from "@/app/(app)/records/print/page";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: vi.fn(async () => ({
    practitioner: { role: "practitioner" },
    studio: { id: "studio-1", name: "Studio", timezone: "UTC" },
  })),
}));
vi.mock("@/app/(app)/records/refresh-retry-button", () => ({ RefreshRetryButton: () => "Try again" }));

const client = { id: "0b9f3c64-1111-4222-8333-444455556666", name: "Stored name" };
const audit = "record_keeping_audit_events";
const photos = "treatment_images";
const legal = "client_legal_identities";
const rows: Record<string, unknown[]> = {
  clients: [{ ...client, preferred_name: "Alex" }],
  sessions: [{ id: "visit", client_id: client.id, clients: client, started_at: "2026-01-01T10:00:00Z" }],
  session_blocks: [{ id: "block", session_id: "visit", block_name: "Upper lip" }],
  [audit]: [{ id: "event", record_type: "session_aftercare", record_id: "visit", action: "created",
    actor_display_name: "Recorder", created_at: "2026-01-01T11:00:00Z" }],
  [legal]: [{ client_id: client.id, legal_given_name: "Alexis", legal_family_name: "Gray" }],
  [photos]: [{ id: "photo", session_id: "visit" }],
};
const fetchRows = vi.fn<typeof fetch>();
const supabase = createClient("https://fixture.invalid", "fixture", {
  global: { fetch: fetchRows },
  auth: { persistSession: false, autoRefreshToken: false },
});

async function print(params: { clientId?: string; history?: string }, failures: string[] = []) {
  const reads: string[] = [];
  const pending = new Set<string>();
  let peak: string[] = [];
  fetchRows.mockImplementation(async (url) => {
    const { pathname, searchParams } = new URL(String(url));
    const table = pathname.split("/").at(-1)!;
    reads.push(table);
    pending.add(table);
    if (pending.size > peak.length) peak = [...pending];
    await setImmediate();
    pending.delete(table);
    if (failures.includes(table)) return Response.json({ code: "57014" }, { status: 400 });
    const data = table === photos && searchParams.get("offset") !== "0" ? [] : rows[table] ?? [];
    return Response.json(data, { headers: { "content-range": data.length ? "0-0/1" : "*/0" } });
  });
  const page = await RecordKeepingPrintPage({ searchParams: Promise.resolve({ section: "procedures", ...params }) });
  return { html: renderToStaticMarkup(page), reads, peak };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("procedure print reads", () => {
  const filtered = { clientId: client.id, history: "1" };

  it("overlaps history, names and filtered photo counts for the loaded visits", async () => {
    const { html, peak } = await print(filtered);
    expect(peak.sort()).toEqual([audit, "clients", photos].sort());
    const photoReads = fetchRows.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith("/treatment_images"));
    expect(photoReads).toHaveLength(2);
    for (const [url] of photoReads) {
      expect(Object.fromEntries(new URL(String(url)).searchParams)).toMatchObject({
        studio_id: "eq.studio-1", client_id: `eq.${client.id}`, session_id: "in.(visit)", deleted_at: "is.null",
      });
    }
    expect(fetchRows.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    expect(html).toContain("Alexis Gray (Alex)");
    expect(html).toContain("Recorder");
    expect(html).toContain("1 photo is linked to this visit.");
  });

  it("only requests history on opt-in and photos for a selected client", async () => {
    const unfiltered = await print({ history: "1" });
    expect(unfiltered.reads).not.toContain(photos);
    expect(unfiltered.html).toContain("Recorder");
    expect(unfiltered.html).not.toContain("View photos");
    const noHistory = await print({ clientId: client.id });
    expect(noHistory.reads).not.toContain(audit);
    expect(noHistory.html).toContain("1 photo is linked to this visit.");
    expect(noHistory.html).not.toContain("Recorder");
  });

  it("makes no requests when practitioner access is denied", async () => {
    vi.mocked(requirePractitionerWithStudio).mockRejectedValueOnce(new Error("denied"));
    await expect(print(filtered)).rejects.toThrow("denied");
    expect(fetchRows).not.toHaveBeenCalled();
  });

  it("withholds the log and skips all three reads if the last procedure detail fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { html, reads } = await print(filtered, ["session_block_areas"]);
    expect(html).toContain("No log was generated.");
    expect(reads).toContain("session_block_areas");
    expect(reads.filter((table) => [audit, "clients", legal, photos].includes(table))).toEqual(["clients"]);
  });

  it("keeps the record and shows each warning when all three optional reads fail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { html } = await print(filtered, [audit, legal, photos]);
    expect(html).toContain("Stored name (Alex)");
    expect(html).toContain("History could not be loaded");
    expect(html).toContain("Legal names could not be loaded");
    expect(html).toContain("Linked photos could not be checked.");
    expect(html).not.toContain("No photos linked");
  });
});
