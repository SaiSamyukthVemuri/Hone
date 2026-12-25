import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextingFacts } from "@/lib/sms/texting-overview";

type Asked = { session: { from: (t: string) => { select: () => { maybeSingle: () => Promise<{ data: unknown }> } } }; studio: { id: string } };
const h = vi.hoisted(() => ({ gate: vi.fn(async () => ({})), records: { data: null as unknown, error: null as unknown }, studios: [] as { id: string; name: string }[], seen: {} as Record<string, unknown>, facts: {} as Record<string, unknown>, listed: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: h.gate }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySendSms: (id: string) => h.listed.includes(id) }));
vi.mock("@/lib/sms/texting-overview-read", () => ({
  readTextingFacts: async ({ session, studio }: Asked) => {
    h.seen[studio.id] = (await session.from("studio_sms_senders").select().maybeSingle()).data;
    return h.facts[studio.id];
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const chain = { select: () => chain, order: () => chain, range: async () => ({ data: h.studios, error: null }) };
    return { rpc: async () => h.records, from: () => chain };
  },
}));

import { TextingRecordsView } from "@/app/admin/texting-requests/texting-records";
import { loadTextingRecords } from "@/lib/admin/texting-reads";

const facts = (more: Partial<TextingFacts>): TextingFacts => ({
  country: "CA", sender: null, approval: "not_filed", carrierReason: null, shared: { kind: "approved" }, route: { kind: "shared", phone: "+16045550123" }, pause: "not_paused", limit: null, delivery: "live",
  switches: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true }, ...more,
});
const sender = { studio_id: "b", status: "active", country: "US", phone_number: "+12125550142" };

describe("texting over all studios", () => {
  beforeEach(() => {
    h.listed = [];
    h.studios = [{ id: "a", name: "Alder" }, { id: "b", name: "Birch" }, { id: "c", name: "Cedar" }, { id: "never", name: "Never Started" }];
    h.records = { error: null, data: { senders: [sender], requests: [
      { id: "1", studio_id: "a", status: "approved", requested_at: "2026-12-01T00:00:00Z", decided_at: "2026-12-02T00:00:00Z", decline_reason: null },
      { id: "2", studio_id: "c", status: "awaiting_approval", requested_at: "2026-12-03T00:00:00Z", decided_at: null, decline_reason: null },
    ] } };
    h.facts = {
      a: facts({}),
      b: facts({ country: "US", sender: { status: "active", phoneNumber: "+12125550142" }, approval: "needs_changes", carrierReason: "Show the opt-in text.", shared: { kind: "not_requested" }, route: { kind: "none" } }),
      c: facts({ route: { kind: "none" }, shared: { kind: "awaiting_approval", requestedAt: "2026-12-03T00:00:00Z" } }),
      never: facts({}),
    };
  });
  it("shows only who started, with the owner's own state, problems first, and gives each reader its own number", async () => {
    const records = (await loadTextingRecords())!;
    expect(records.rows.map((row) => [row.studio, row.label, row.country])).toEqual([["Birch", "Carrier asked for changes", "US"], ["Cedar", "Waiting for approval", "CA"], ["Alder", "Sending", "CA"]]);
    expect(h.seen).toMatchObject({ a: null, b: sender, c: null });
    expect(records.answered.map((row) => row.studio)).toEqual(["Alder"]);
    const html = renderToStaticMarkup(TextingRecordsView({ records }));
    for (const text of ["Ready in Canada", "Of 2 studios that started", "Show the opt-in text.", "Hone&#x27;s shared number", "Its own number", "Approved"]) expect(html, text).toContain(text);
  });
  it("a studio stopped at a texting limit is a problem, not a sending one", async () => {
    h.facts.a = facts({ limit: "month" });
    expect((await loadTextingRecords())!.rows.find((row) => row.studio === "Alder")).toMatchObject({ group: "trouble", label: "Stopped at this month's limit" });
  });
  it("also shows a studio that Hone's own list lets send", async () => {
    h.listed = ["never"];
    expect((await loadTextingRecords())!.rows.map((row) => row.studio)).toContain("Never Started");
  });
  it("says so when it cannot be read, and never shows an empty list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.records = { data: null, error: { code: "42883" } };
    const records = await loadTextingRecords();
    expect(records).toBeNull();
    const html = renderToStaticMarkup(TextingRecordsView({ records }));
    expect(html).toContain("could not be read");
    expect(html).not.toContain("No studio has started");
  });
  it("reads nothing for a person who is no operator", async () => {
    h.gate.mockRejectedValueOnce(new Error("NOT_FOUND"));
    await expect(loadTextingRecords()).rejects.toThrow("NOT_FOUND");
  });
});
