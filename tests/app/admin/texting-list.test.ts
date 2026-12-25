import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextingFacts } from "@/lib/sms/texting-overview";

type Asked = { session: { from: (t: string) => { select: () => { maybeSingle: () => Promise<{ data: unknown }> } } }; studio: { id: string } };
const h = vi.hoisted(() => ({ gate: vi.fn(async () => ({})), records: { data: null as unknown, error: null as unknown }, costs: { data: [] as unknown, error: null as unknown }, studios: [] as { id: string; name: string }[], seen: {} as Record<string, unknown>, facts: {} as Record<string, unknown>, listed: [] as string[] }));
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
    return { rpc: async (fn: string) => (fn === "texting_cost_overview" ? h.costs : h.records), from: () => chain };
  },
}));

import { TextingRecordsView } from "@/app/admin/texting/texting-records";
import { loadTextingRecords, type SharedTextingOverview } from "@/lib/admin/texting-reads";

const facts = (more: Partial<TextingFacts>): TextingFacts => ({
  country: "CA", sender: null, approval: "not_filed", carrierReason: null, shared: "on", route: { kind: "shared", phone: "+16045550123" }, pause: "not_paused", limit: null, delivery: "live",
  switches: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true }, ...more,
});
const used = (month: number) => ({ today: 1, month, usd: month / 50 });
const shared: SharedTextingOverview = { isOpen: true, changedAt: null, studiosIfOpen: 2, use: new Map([["a", used(100)], ["c", used(5)]]), failed: new Map([["a", 2]]) };
const load = () => loadTextingRecords(shared);
const sender = { studio_id: "b", status: "active", country: "US", phone_number: "+12125550142" };

describe("texting over all studios", () => {
  beforeEach(() => {
    h.listed = [];
    h.studios = [{ id: "a", name: "Alder" }, { id: "b", name: "Birch" }, { id: "c", name: "Cedar" }, { id: "never", name: "Never Started" }];
    h.records = { error: null, data: { senders: [sender], requests: [] } };
    h.costs = { error: null, data: [{ studio_id: "b", parts_today: 2, parts: 30, estimated_usd: "0.60" }, { studio_id: "a", parts_today: 0, parts: 50, estimated_usd: 1 }] };
    h.facts = {
      a: facts({}),
      b: facts({ country: "US", sender: { status: "active", phoneNumber: "+12125550142" }, approval: "needs_changes", carrierReason: "Show the opt-in text.", shared: "not_canadian", route: { kind: "none" } }),
      c: facts({ route: { kind: "none" }, pause: "paused" }),
      never: facts({}),
    };
  });
  it("shows only who started, with the owner's own state, problems first, and gives each reader its own number", async () => {
    const records = (await load())!;
    expect(records.rows.map((row) => [row.studio, row.label, row.country])).toEqual([["Birch", "Carrier asked for changes", "US"], ["Cedar", "Paused by Hone", "CA"], ["Alder", "Sending", "CA"]]);
    expect(h.seen).toMatchObject({ a: null, b: sender, c: null });
    expect(Object.fromEntries(records.rows.map((row) => [row.studio, row.use])), "own and shared use are added, and failures are the carrier's").toEqual({
      Alder: { today: 1, month: 150, usd: 3, failed: 2 }, Birch: { today: 2, month: 30, usd: 0.6, failed: 0 }, Cedar: { today: 1, month: 5, usd: 0.1, failed: 0 },
    });
    const html = renderToStaticMarkup(TextingRecordsView({ records }));
    for (const text of ["Ready in Canada", "Of 2 studios that started", "Show the opt-in text.", "Hone&#x27;s shared number", "Its own number", "150 parts", "about $3.00 USD", "Pause texts of Alder", "Resume texts of Cedar"]) expect(html, text).toContain(text);
  });
  it("a studio stopped at a texting limit is a problem, not a sending one", async () => {
    h.facts.a = facts({ limit: "month" });
    expect((await load())!.rows.find((row) => row.studio === "Alder")).toMatchObject({ group: "trouble", label: "Stopped at this month's limit" });
  });
  it("also shows a studio that Hone's own list lets send", async () => {
    h.listed = ["never"];
    const records = (await load())!;
    expect(records.rows.map((row) => row.studio)).toContain("Never Started");
    const html = renderToStaticMarkup(TextingRecordsView({ records: { ...records, rows: records.rows.filter((row) => row.listed) } }));
    expect(html).toContain("With the runbook");
    expect(html, "no button touches that studio").not.toContain("<button");
  });
  it("says so when it cannot be read, and never shows an empty list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await loadTextingRecords(null)).toBeNull();
    h.costs = { data: null, error: { code: "57014" } };
    expect(await load()).toBeNull();
    h.records = { data: null, error: { code: "42883" } };
    const records = await load();
    expect(records).toBeNull();
    const html = renderToStaticMarkup(TextingRecordsView({ records }));
    expect(html).toContain("could not be read");
    expect(html).not.toContain("No studio has started");
  });
  it("reads nothing for a person who is no operator", async () => {
    h.gate.mockRejectedValueOnce(new Error("NOT_FOUND"));
    await expect(load()).rejects.toThrow("NOT_FOUND");
  });
});
