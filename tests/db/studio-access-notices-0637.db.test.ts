// 0637: the owner's emails about a closed and a reopened studio. Synthetic studios only; nothing here sends.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const OPERATOR = [randomUUID(), "operator@example.test"];
const MAIL = { from: "Hone <hello@example.test>", subject: "s", html: "h", text: "t" };
const call = async (sql: string, p: unknown[]) => (await adminTx(async (q) => { await q("set local role service_role"); return q("select " + sql + " as r", p); })).rows[0].r;
const close = async (s: string, kind = "suspended") => (await call("public.close_studio_access($1,$2,'none','Test reason',$3,$4)", [s, kind, ...OPERATOR])).closure as string;
const reopen = (closure: string) => call("public.reopen_studio_access($1,'Settled',$2,$3)", [closure, ...OPERATOR]);
const tell = (closure: string, kind: string) => call("public.queue_studio_access_notice($1,$2,$3,$4,$5)", [closure, kind, JSON.stringify(MAIL), ...OPERATOR]);
const claim = (message: string) => call("public.claim_studio_message($1)", [message]);
const messages = async (studio: string) => (await adminQuery("select kind, recipient, payload->>'to' as to, state, error_code from public.hone_studio_messages where studio_id=$1 order by created_at", [studio])).rows;
const confirmed = async (label: string) => {
  const s = await seedStudio(label);
  await verifyAuthUser(s.userId);
  const email = (await adminQuery("select email from auth.users where id=$1", [s.userId])).rows[0].email as string;
  return { ...s, email };
};

describe("0637", () => {
  it("each closing tells one owner once, and once more when it ends", async () => {
    const s = await confirmed("told");
    const member = await seedMember(s, "told-member");
    await verifyAuthUser(member.userId);
    const closure = await close(s.studioId);
    expect((await tell(closure, "access_reopened")).status).toBe("changed");
    const both = await Promise.all([tell(closure, "access_suspended"), tell(closure, "access_suspended")]);
    expect(both.map((a) => a.status).sort()).toEqual(["already", "queued"]);
    const message = both.find((a) => a.status === "queued")!.message_id;
    expect((await claim(message)).payload).toEqual({ ...MAIL, to: s.email });
    expect(await claim(message)).toBeNull();
    await reopen(closure);
    expect((await tell(closure, "access_suspended")).status).toBe("already");
    expect((await tell(closure, "access_reopened")).status).toBe("queued");
    expect((await tell(closure, "access_reopened")).status).toBe("already");
    expect((await messages(s.studioId)).map((m) => [m.kind, m.recipient, m.to])).toEqual([["access_suspended", s.email, s.email], ["access_reopened", s.email, s.email]]);
    expect((await tell(await close(s.studioId), "access_suspended")).status).toBe("queued");
    expect((await tell(closure, "access_reopened")).status).toBe("already");
  });

  it("an email that is no longer true never leaves", async () => {
    const s = await confirmed("late");
    const closure = await close(s.studioId);
    const first = (await tell(closure, "access_suspended")).message_id;
    await reopen(closure);
    expect(await claim(first)).toBeNull();
    const second = (await tell(closure, "access_reopened")).message_id;
    await close(s.studioId);
    expect(await claim(second)).toBeNull();
    expect((await messages(s.studioId)).map((m) => [m.state, m.error_code])).toEqual([["failed", "no_longer_valid"], ["failed", "no_longer_valid"]]);
    const closed = await confirmed("late-old");
    const old = await close(closed.studioId);
    await reopen(old);
    await reopen(await close(closed.studioId));
    expect((await tell(old, "access_reopened")).status).toBe("changed");
  });

  it("no confirmed owner means no email, and an archive has no suspension email", async () => {
    const s = await seedStudio("no-owner");
    await adminQuery("update auth.users set email_confirmed_at=null where id=$1", [s.userId]);
    expect((await tell(await close(s.studioId), "access_suspended")).status).toBe("no_owner");
    const archived = await confirmed("archived");
    expect((await tell(await close(archived.studioId, "archived"), "access_suspended")).status).toBe("changed");
    expect([...(await messages(s.studioId)), ...(await messages(archived.studioId))]).toEqual([]);
  });

  it("only the server may ask for one, with a known kind and an operator", async () => {
    const s = await confirmed("closed-door");
    const closure = await close(s.studioId);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.queue_studio_access_notice($1,'access_suspended',$2,$3,$4)", [closure, JSON.stringify(MAIL), ...OPERATOR]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(tell(closure, "invitation")).rejects.toMatchObject({ code: "22023" });
    await expect(call("public.queue_studio_access_notice($1,'access_suspended',$2,null,null)", [closure, JSON.stringify(MAIL)])).rejects.toThrow();
    expect(await messages(s.studioId)).toEqual([]);
  });
});
