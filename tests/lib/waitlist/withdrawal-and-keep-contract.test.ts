import {  describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: h.rpc, from: h.from }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
import { requestWithdrawal } from "@/lib/booking/waitlist-invitation";
const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const MIGRATIONS = readdirSync(join(ROOT, "supabase", "migrations")).filter((f) => f.endsWith(".sql")).sort();
function lastBody(name: string): string {
  let found = "";
  const head = new RegExp(`create (?:or replace )?function public\\.${name}\\(`, "g");
  for (const f of MIGRATIONS) {
    const sql = read(`supabase/migrations/${f}`);
    for (const m of sql.matchAll(head)) {
      const end = sql.indexOf("\n$$;", m.index);
      found = sql.slice(m.index, end === -1 ? undefined : end);
    }
  }
  return found;
}
const strip = (sql: string) => sql.replace(/--[^\n]*/g, "");
const RAW = "a".repeat(64);
describe("a withdrawal sends no owner email", () => {
  it("the withdrawal command writes the follow-up and the bell, and never the owner-email outbox", () => {
    const body = strip(lastBody("request_waitlist_withdrawal"));
    expect(body.length).toBeGreaterThan(500);
    expect(body).toMatch(/insert into public\.waitlist_followups/);
    expect(body).toMatch(/insert into public\.practitioner_notifications/);
    expect(body).not.toMatch(/waitlist_decline_owner_emails/);
  });
  it("the outbox is written in exactly one place in the whole chain: the decline-with-answers command", () => {
    const hits: string[] = [];
    for (const f of MIGRATIONS) {
      const sql = strip(read(`supabase/migrations/${f}`));
      let at = sql.indexOf("insert into public.waitlist_decline_owner_emails");
      while (at !== -1) {
        const fn = [...sql.slice(0, at).matchAll(/create (?:or replace )?function public\.(\w+)\(/g)].pop()?.[1] ?? "(none)";
        hits.push(`${f}:${fn}`);
        at = sql.indexOf("insert into public.waitlist_decline_owner_emails", at + 10);
      }
    }
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.split(":")[1]).toBe("decline_waitlist_invitation_with_answers");
  });
  it("the withdrawal wrapper makes one command call and touches no table, so it cannot enqueue or send anything", async () => {
    h.rpc.mockReset();
    h.from.mockReset();
    h.rpc.mockResolvedValue({ data: [{ result: "recorded" }], error: null });
    expect(await requestWithdrawal({ rawToken: RAW, rawCapability: RAW })).toEqual({ kind: "recorded" });
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc.mock.calls[0]![0]).toBe("request_waitlist_withdrawal");
    expect(h.from).not.toHaveBeenCalled();
  });
});
describe("Keep on the waitlist changes the follow-up row and nothing about the entry", () => {
  it("the Keep command only closes the follow-up row: it takes a lock on the entry but writes nothing to it", () => {
    const body = strip(lastBody("keep_waitlist_withdrawal"));
    expect(body.length).toBeGreaterThan(300);
    expect(body).toMatch(/update public\.waitlist_followups\s+set status = 'kept'/);
    expect(body).not.toMatch(/update public\.new_client_waitlist_entries/);
    expect(body).not.toMatch(/insert into|delete from/);
    expect(body).toMatch(/already_resolved/);
  });
});
