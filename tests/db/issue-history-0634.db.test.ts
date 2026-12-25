// 0634: closing a group of alerts and opening it again. Synthetic alerts only.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool } from "./helpers/harness";

afterAll(closePool);

const by = [randomUUID(), "operator@example.test"];
const call = async (sql: string, p: unknown[]) => (await adminTx(async (q) => { await q("set local role service_role"); return q("select " + sql + " as r", p); })).rows[0].r;
const resolve = (alerts: string[], note = "Handled") => call("public.resolve_hone_issue('receipts',$1::uuid[],$2,$3,$4)", [alerts, note, ...by]);
const reopen = (action: string) => call("public.reopen_hone_issue($1,'Came back',$2,$3)", [action, ...by]);
const alert = async (event = "test_" + randomUUID().slice(0, 8)) => (await adminQuery("insert into public.ops_alerts(severity,event,message) values('warning',$1,'Test') returning id", [event])).rows[0].id as string;
const state = async (id: string) => (await adminQuery("select resolved_at, resolution_note from public.ops_alerts where id=$1", [id])).rows[0];
const last = async (id: string) => (await adminQuery("select id, action, note, alert_ids from public.hone_issue_actions where $1 = any(alert_ids) order by acted_at desc, action limit 1", [id])).rows[0];

describe("0634", () => {
  it("closes only open alerts that were named, keeps the note and who did it, and opens the same ones again", async () => {
    const [a, b, old, other] = [await alert(), await alert(), await alert(), await alert()];
    await adminQuery("update public.ops_alerts set resolved_at = now() - interval '1 day', resolution_note = 'Earlier' where id=$1", [old]);
    expect(await resolve([a, b, old])).toEqual({ status: "resolved", alerts: 2 });
    expect(await state(a)).toMatchObject({ resolution_note: "Handled", resolved_at: expect.any(Date) });
    expect((await state(other)).resolved_at).toBeNull();
    const closing = await last(a);
    expect(closing.alert_ids.sort()).toEqual([a, b].sort());
    expect(await resolve([a, b])).toEqual({ status: "changed" });
    expect(await reopen(closing.id)).toEqual({ status: "reopened", alerts: 2 });
    expect((await state(a)).resolved_at).toBeNull();
    expect((await state(old)).resolution_note).toBe("Earlier");
    expect(await reopen(closing.id)).toEqual({ status: "changed" });
    expect((await adminQuery("select action from public.admin_action_events where actor_user_id=$1 order by created_at, action", [by[0]])).rows.map((r) => r.action).sort()).toEqual(["issue_reopened", "issue_resolved"]);
  });
  it("does not open an alert that somebody closed later for another reason", async () => {
    const a = await alert();
    await resolve([a]);
    const closing = await last(a);
    await adminQuery("update public.ops_alerts set resolved_at = now() + interval '1 second', resolution_note = 'Other' where id=$1", [a]);
    expect(await reopen(closing.id)).toEqual({ status: "changed" });
  });
  it("needs a note, never changes its history, and answers nobody but the server", async () => {
    const a = await alert();
    await expect(resolve([a], " ")).rejects.toThrow("note_required");
    await expect(resolve([])).rejects.toThrow("alerts_required");
    await resolve([a]);
    await expect(adminQuery("update public.hone_issue_actions set note='x' where $1 = any(alert_ids)", [a])).rejects.toThrow("hone_issue_action_is_final");
    await expect(adminQuery("delete from public.hone_issue_actions where $1 = any(alert_ids)", [a])).rejects.toThrow("hone_issue_action_is_final");
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select * from public.hone_issue_actions"))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q("select public.resolve_hone_issue('x','{}','x',gen_random_uuid(),'x')"))).rejects.toMatchObject({ code: "42501" });
    }
  });
});
