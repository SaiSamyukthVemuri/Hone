import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { isProviderEmailLimit, providerEmailLimitKind } from "@/lib/auth/provider-email-limit";
import { adminQuery, closePool } from "@/tests/db/helpers/harness";

// What the local Supabase Auth really does with the codes that /signup and /login rely on. Codes come from the admin API; made-up
// addresses only, and no mailbox is read.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const quiet = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, quiet);
const visitor = () => createClient(E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY, quiet);
const made: string[] = [];

async function account(): Promise<string> {
  const email = `code-${randomUUID().slice(0, 8)}@harness.local`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error || !data.user) throw new Error("local createUser failed");
  made.push(data.user.id);
  return email;
}
async function newCode(email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw new Error("local generateLink failed");
  return data.properties.email_otp;
}
const enter = (email: string, token: string) => visitor().auth.verifyOtp({ email, token, type: "email" });
const refused = (r: Awaited<ReturnType<typeof enter>>) => r.error !== null && r.data.session === null;

afterAll(async () => {
  for (const id of made) await admin.auth.admin.deleteUser(id);
  await closePool();
});

describe("a sign-in code", () => {
  it("signs in once and is refused the second time", async () => {
    const email = await account();
    const code = await newCode(email);
    expect((await enter(email, code)).data.session).not.toBeNull();
    expect(refused(await enter(email, code))).toBe(true);
  });

  it("entered twice at the same moment gives exactly one session or the same person twice, never an error for both", async () => {
    const email = await account();
    const code = await newCode(email);
    const both = await Promise.all([enter(email, code), enter(email, code)]);
    const people = both.flatMap((r) => (r.data.user ? [r.data.user.email] : []));
    expect(people.length).toBeGreaterThanOrEqual(1);
    expect(new Set(people)).toEqual(new Set([email]));
  });

  it("stops working when a newer one is made", async () => {
    const email = await account();
    const old = await newCode(email);
    const fresh = await newCode(email);
    if (old !== fresh) expect(refused(await enter(email, old))).toBe(true);
    expect((await enter(email, fresh)).data.session).not.toBeNull();
  });

  it("stops working after an hour", async () => {
    const email = await account();
    const code = await newCode(email);
    await adminQuery("update auth.users set recovery_sent_at = now() - interval '61 minutes', confirmation_sent_at = now() - interval '61 minutes' where email = $1", [email]);
    await adminQuery("update auth.one_time_tokens set created_at = now() - interval '61 minutes', updated_at = now() - interval '61 minutes' where user_id = (select id from auth.users where email = $1)", [email]);
    expect(refused(await enter(email, code))).toBe(true);
  });

  it("belongs to its own address", async () => {
    const [mine, other] = [await account(), await account()];
    const code = await newCode(mine);
    expect(refused(await enter(other, code))).toBe(true);
  });
});

describe("asking for a code", () => {
  it("twice at once sends one, and Hone reads the refusal as the wait for this address", async () => {
    const email = await account();
    const ask = () => visitor().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    const first = await ask();
    expect(first.error).toBeNull();
    const second = await ask();
    if (!second.error) throw new Error("the local wait between two emails did not apply");
    expect(isProviderEmailLimit(second.error)).toBe(true);
    expect(providerEmailLimitKind(second.error)).toBe("address_cooldown");
  });

  it("for an unknown address, without making accounts, is refused by the text Hone looks for and leaves nothing", async () => {
    const email = `nobody-${randomUUID().slice(0, 8)}@harness.local`;
    const { error } = await visitor().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    expect(error?.message).toMatch(/signups not allowed/i);
    expect((await adminQuery("select 1 from auth.users where email = $1", [email])).rows).toEqual([]);
  });
});
