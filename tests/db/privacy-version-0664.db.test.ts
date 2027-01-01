import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { CURRENT_POLICY_HEADERS, PRIVACY_VERSION_HEADER } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { CHARGE_CONSENT_VERSION } from "@/lib/subscriptions/charge-consent";
import { inRolledBackTx } from "./helpers/deploy-first";
import { adminQuery, adminTx, closePool, enableFrontDesk, seedStudio, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { created, person } from "./helpers/studio-offers";

// 0664: a save names the Privacy Policy that was on the page. The page says so in a header, and only two days exist.
afterAll(closePool);
const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const body = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
const UP = body("supabase/migrations/0664_privacy_version_of_the_texting_release.sql");
const DOWN = body("supabase/rollbacks/0664_privacy_version_of_the_texting_release.down.sql");

type Headers_ = Record<string, string> | null;
const asRequest = (q: UserQuery, headers: Headers_) => q("select set_config('request.headers', $1, true)", [headers === null ? "" : JSON.stringify(headers)]);
const answer = async (q: UserQuery) => (await q("select public.current_privacy_version() as v")).rows[0].v as string;
const SHOWN: [string, Headers_, string][] = [
  ["no request at all", null, POLICY_PUBLISHED_ON],
  ["a request of the older application, without the header", { "x-client-info": "supabase-js" }, POLICY_PUBLISHED_ON],
  ["the day of the Terms release", { [PRIVACY_VERSION_HEADER]: POLICY_PUBLISHED_ON }, POLICY_PUBLISHED_ON],
  ["the header of this application", { ...CURRENT_POLICY_HEADERS }, PRIVACY_PUBLISHED_ON],
];
const WRONG = ["2099-01-01", "", "2026-05-22", "'; select 1; --", POLICY_PUBLISHED_ON + " "];

describe("the version by itself", () => {
  it("is worked out again for each request on one connection", () => inRolledBackTx(async (q) => {
    for (const [, headers, day] of [...SHOWN, ...[...SHOWN].reverse()]) {
      await asRequest(q, headers);
      expect(await answer(q)).toBe(day);
    }
  }));

  it.each(WRONG)("refuses '%s'", (shown) => inRolledBackTx(async (q) => {
    await asRequest(q, { [PRIVACY_VERSION_HEADER]: shown });
    await expect(answer(q)).rejects.toThrow("this Privacy Policy version is not published");
  }));

  it("the Terms version does not look at the header", () => inRolledBackTx(async (q) => {
    await asRequest(q, { ...CURRENT_POLICY_HEADERS });
    expect((await q("select public.current_terms_version() as v")).rows[0].v).toBe(POLICY_PUBLISHED_ON);
  }));
});

type Path = { ready: () => Promise<unknown[]>; save: string; read: string };
const one = async (sql: string, p: unknown[]) => (await adminQuery(sql, p)).rows[0];
const PATHS: Record<string, Path> = {
  "a first purchase": {
    ready: async () => [await person(randomUUID() + "@example.test")],
    save: "select public.claim_hone_signup($1,'solo','Example studio','Test owner','US') as r",
    read: "select terms_version, privacy_version from public.hone_signup_attempts where user_id=$1",
  },
  "the consent before a Checkout": {
    ready: async () => {
      const user = await person(randomUUID() + "@example.test");
      return [user, (await one("select public.claim_hone_signup($1,'solo','Example studio','Test owner','US') as a", [user])).a.id];
    },
    save: `select public.record_hone_checkout_consents($2,$1,null,'solo',4900,'usd','${CHARGE_CONSENT_VERSION}','words') as r`,
    read: `select max(text_version) filter (where kind='terms') as terms_version, max(text_version) filter (where kind='privacy') as privacy_version
           from public.hone_checkout_consents where user_id=$1 and attempt_id=$2 having count(*) > 0`,
  },
  "joining a studio": {
    ready: async () => {
      const s = await seedStudio("privacy-0664"), email = randomUUID() + "@example.test", user = await person(email);
      const i = await one("insert into public.pending_invitations(studio_id,email,role,display_name) values($1,$2,'practitioner','Example person') returning id", [s.studioId, email]);
      return [user, i.id];
    },
    save: "select public.admin_accept_pending_invitation($1,$2) as r",
    read: "select terms_version, privacy_version from public.practitioners where user_id=$1 and exists(select from public.pending_invitations where id=$2 and status='accepted')",
  },
  "a studio agreement": {
    ready: async () => {
      const s = await created();
      await enableFrontDesk(s.studio);
      return [await person(s.owner), s.agreement];
    },
    save: "select public.accept_studio_offer($1,$2) as r",
    read: "select terms_version, privacy_version from public.hone_studio_agreements where accepted_by=$1 and id=$2",
  },
};

describe.each(Object.entries(PATHS))("%s", (_name, path) => {
  const save = (p: unknown[], headers: Headers_) => adminTx(async (q) => { await asRequest(q, headers); return (await q(path.save, p)).rows[0].r; });
  const saved = async (p: unknown[]) => (await adminQuery(path.read, p)).rows;

  it.each(SHOWN)("with %s saves the day that was shown", async (_case, headers, day) => {
    const p = await path.ready();
    await save(p, headers);
    expect(await saved(p)).toEqual([{ terms_version: POLICY_PUBLISHED_ON, privacy_version: day }]);
  });

  it("with an unknown day saves nothing", async () => {
    const p = await path.ready();
    const before = await saved(p);
    await expect(save(p, { [PRIVACY_VERSION_HEADER]: "2099-01-01" })).rejects.toThrow("this Privacy Policy version is not published");
    expect(await saved(p)).toEqual(before);
  });
});

describe("a forged header from a browser with a normal login", () => {
  const call = (name: string, args: object, token: string, key: string, shown: string) => fetch(`${E2E_SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST", headers: { apikey: key, Authorization: "Bearer " + token, "Content-Type": "application/json", [PRIVACY_VERSION_HEADER]: shown }, body: JSON.stringify(args),
  });
  const login = async () => {
    const email = randomUUID() + "@example.test", password = randomUUID();
    const made = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST", headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: "Bearer " + E2E_SERVICE_ROLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    const user = (await made.json()).id as string;
    await verifyAuthUser(user);
    const session = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    return { user, email, token: (await session.json()).access_token as string };
  };

  it("reaches none of the commands that save a day, for themselves or for anybody else", async () => {
    const me = await login();
    const joining = await PATHS["joining a studio"].ready(), offer = await PATHS["a studio agreement"].ready(), buying = await PATHS["the consent before a Checkout"].ready();
    const everything = async () => (await adminQuery(`select (select count(*)::int from public.hone_checkout_consents where user_id = any($1::uuid[])) as consents,
      (select count(*)::int from public.practitioners where user_id = any($1::uuid[])) as members,
      (select count(*)::int from public.hone_studio_agreements where accepted_by = any($1::uuid[])) as agreements,
      (select count(*)::int from public.hone_signup_attempts where user_id = $2) as purchases`, [[me.user, joining[0], offer[0], buying[0]], me.user])).rows[0];
    const before = await everything();
    for (const shown of [POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON, "2099-01-01"]) {
      for (const [name, args] of [
        ["current_privacy_version", {}], ["current_terms_version", {}],
        ["claim_hone_signup", { p_user: me.user, p_plan: "solo", p_studio: "x", p_owner: "x", p_country: "US" }],
        ["admin_accept_pending_invitation", { p_user_id: joining[0], p_invitation_id: joining[1] }],
        ["accept_studio_offer", { p_user: offer[0], p_agreement: offer[1] }],
        ["record_hone_checkout_consents", { p_attempt: buying[1], p_user: buying[0], p_restart: null, p_plan: "solo", p_price_minor: 4900, p_price_currency: "usd", p_charge_version: "x", p_charge_text: "x" }],
      ] as const) {
        const refused = await call(name, args, me.token, ANON, shown);
        expect([name, refused.status, (await refused.json()).code]).toEqual([name, 403, "42501"]);
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("changes nothing that a person may read", async () => {
    const me = await login();
    const answers = await Promise.all([POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON, "2099-01-01"].map(async (shown) => {
      const r = await call("my_pending_invitations", {}, me.token, ANON, shown);
      return [r.status, await r.json()];
    }));
    expect(answers).toEqual([[200, []], [200, []], [200, []]]);
  });

  it("the server's own key gets the day it names, and no third one", async () => {
    const ask = async (shown: string) => {
      const r = await call("current_privacy_version", {}, E2E_SERVICE_ROLE_KEY, E2E_SERVICE_ROLE_KEY, shown);
      return [r.status, r.ok ? await r.json() : (await r.json()).code];
    };
    expect(await ask(POLICY_PUBLISHED_ON)).toEqual([200, POLICY_PUBLISHED_ON]);
    expect(await ask(PRIVACY_PUBLISHED_ON)).toEqual([200, PRIVACY_PUBLISHED_ON]);
    expect(await ask("2099-01-01")).toEqual([400, "23514"]);
  });
});

describe("the function in the catalog", () => {
  const shape = (q: UserQuery) => q(`select pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.proconfig, p.provolatile, p.proparallel, l.lanname, p.proacl::text[] as acl,
      has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
      has_function_privilege('service_role', p.oid, 'execute') as service_role
    from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.current_privacy_version()'::regprocedure`).then((r) => r.rows[0]);

  it("keeps its owner, its grants and its search_path; only immutable becomes stable, and the way back restores everything", () => inRolledBackTx(async (q) => {
    const now = await shape(q);
    await q(DOWN);
    const before = await shape(q);
    expect(before).toMatchObject({ provolatile: "i", lanname: "sql", anon: false, authenticated: false, service_role: true, prosecdef: false });
    expect(now).toEqual({ ...before, provolatile: "s", lanname: "plpgsql" });
    await q(UP);
    expect(await shape(q)).toEqual(now);
  }));

  it("is used by these functions only, none of them immutable, and by no index, default, check, generated column, view or policy", async () => {
    const users = await adminQuery(`select p.oid::regprocedure::text as f, p.provolatile as v from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prokind in ('f','p') and n.nspname not in ('pg_catalog','information_schema') and p.oid <> 'public.current_privacy_version()'::regprocedure
        and p.prosrc ~ 'current_privacy_version' order by 1`);
    expect(users.rows).toEqual([
      { f: "accept_studio_offer(uuid,uuid)", v: "v" }, { f: "admin_accept_pending_invitation(uuid,uuid)", v: "v" },
      { f: "hone_stamp_signup_consent(uuid)", v: "v" }, { f: "record_hone_checkout_consents(uuid,uuid,uuid,text,integer,text,text,text)", v: "v" },
    ]);
    const callers = "hone_stamp_signup_consent|record_hone_checkout_consents|accept_studio_offer|admin_accept_pending_invitation";
    expect((await adminQuery(`select p.oid::regprocedure::text as f, p.provolatile as v from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.provolatile <> 'v' and p.prosrc ~ '${callers}'`)).rows).toEqual([]);
    expect((await adminQuery(`select 'index' as kind, indexdef as what from pg_indexes where indexdef ~ 'current_privacy_version'
      union all select 'default or generated', pg_get_expr(adbin, adrelid) from pg_attrdef where pg_get_expr(adbin, adrelid) ~ 'current_privacy_version'
      union all select 'constraint', pg_get_constraintdef(oid) from pg_constraint where pg_get_constraintdef(oid) ~ 'current_privacy_version'
      union all select 'view', viewname from pg_views where definition ~ 'current_privacy_version'
      union all select 'policy', policyname from pg_policies where coalesce(qual,'') || coalesce(with_check,'') ~ 'current_privacy_version'`)).rows).toEqual([]);
  });
});

describe("when it may run", () => {
  const terms = (day: string) => `create or replace function public.current_terms_version() returns text language sql immutable set search_path=pg_catalog, pg_temp as $$ select '${day}'::text $$;
    create or replace function public.current_privacy_version() returns text language sql immutable set search_path=pg_catalog, pg_temp as $$ select '${day}'::text $$;`;
  const days = (first: string, second: string) => UP.replaceAll(`'${POLICY_PUBLISHED_ON}'`, `'${first}'`).replaceAll(`'${PRIVACY_PUBLISHED_ON}'`, `'${second}'`);

  it.each([
    ["without 0596", "2026-05-22", "2027-03-01", "2027-03-05", "0664 expects 0596"],
    ["while its own day is a draft and the Terms are published", "2027-03-01", "2027-03-01", "draft-2027-03-05", "one of the two days is a draft"],
    ["with the day of the Terms", "2027-03-01", "2027-03-01", "2027-03-01", "a later day than the Terms"],
    ["with an earlier day", "2027-03-01", "2027-03-01", "2027-02-01", "a later day than the Terms"],
  ])("refuses %s", (_name, live, first, second, why) => inRolledBackTx(async (q) => {
    await q(terms(live));
    await expect(q(days(first, second))).rejects.toThrow(why);
  }));

  it("runs with two published days, and a second run is refused only when the days differ", () => inRolledBackTx(async (q) => {
    await q(terms("2027-03-01"));
    await q(days("2027-03-01", "2027-03-05"));
    await asRequest(q, { [PRIVACY_VERSION_HEADER]: "2027-03-05" });
    expect(await answer(q)).toBe("2027-03-05");
  }));
});
